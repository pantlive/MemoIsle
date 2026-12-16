package com.memoisle.app.update

import android.content.Context
import android.os.Build
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import com.memoisle.app.BuildConfig
import com.memoisle.app.MemoIsleApplication
import com.memoisle.app.UpdatePreferences
import com.memoisle.app.data.AndroidRelease
import com.memoisle.app.data.InstallMode
import com.memoisle.app.data.decideInstallMode
import com.memoisle.app.data.shouldBackgroundDownload
import com.memoisle.app.data.shouldRequestForegroundPrompt
import com.memoisle.app.data.shouldSuppressForegroundAutoCheck
import com.memoisle.app.data.updateApkFileName
import java.io.File
import kotlinx.coroutines.CancellationException

/**
 * 后台检查并在非计费网络下载新版 APK；满足条件且进程不在前台时走 PackageInstaller 静默安装。
 */
class AppUpdateWorker(
    context: Context,
    workerParameters: WorkerParameters,
) : CoroutineWorker(context, workerParameters) {
    override suspend fun doWork(): Result {
        if (BuildConfig.DEBUG) return Result.success()
        val application = applicationContext as? MemoIsleApplication ?: return Result.failure()
        val preferences = UpdatePreferences(applicationContext)
        val updater = AppUpdater(applicationContext, application.api)
        return when (inputData.getString(KEY_ACTION)) {
            ACTION_INSTALL -> installPending(updater, preferences)
            else -> checkAndDownload(updater, preferences)
        }
    }

    private suspend fun checkAndDownload(
        updater: AppUpdater,
        preferences: UpdatePreferences,
    ): Result {
        if (!preferences.autoUpdateEnabled) return Result.success()
        runCatching { updater.cleanup() }
        val release = try {
            updater.fetchLatest()
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            return Result.retry()
        }
        if (release == null) return Result.success()
        if (!shouldBackgroundDownload(
                release = release,
                currentVersionCode = updater.currentVersionCode,
                ignoredVersionCode = preferences.ignoredVersionCode,
                autoUpdateEnabled = preferences.autoUpdateEnabled,
                unmeteredNetwork = true,
            )
        ) {
            return Result.success()
        }
        val file = try {
            updater.download(release) { _, _ -> }
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            return Result.retry()
        }
        return handleDownloaded(file, release, updater, preferences)
    }

    private suspend fun installPending(
        updater: AppUpdater,
        preferences: UpdatePreferences,
    ): Result {
        if (!preferences.autoUpdateEnabled) return Result.success()
        val versionCode = inputData.getInt(KEY_VERSION_CODE, 0)
            .takeIf { it > 0 }
            ?: preferences.pendingSilentVersionCode
            ?: return Result.success()
        if (preferences.ignoredVersionCode == versionCode) {
            preferences.clearPendingSilent()
            return Result.success()
        }
        val apk = updater.downloadedApk(versionCode) ?: File(
            applicationContext.cacheDir,
            "${AppUpdater.UPDATE_DIRECTORY}/${updateApkFileName(versionCode)}",
        ).takeIf { it.isFile }
        if (apk == null) {
            preferences.clearPendingSilent()
            return Result.success()
        }
        val versionName = preferences.pendingSilentVersionName.orEmpty()
        val stubRelease = AndroidRelease(
            versionCode = versionCode,
            versionName = versionName,
            sha256 = "0".repeat(64),
            size = apk.length().coerceAtLeast(1L),
            releaseNotes = "",
            downloadUrl = "android/download",
        )
        return handleDownloaded(apk, stubRelease, updater, preferences)
    }

    private suspend fun handleDownloaded(
        file: File,
        release: AndroidRelease,
        updater: AppUpdater,
        preferences: UpdatePreferences,
    ): Result {
        if (!file.isFile) return Result.success()
        val installer = SessionInstaller(applicationContext)
        val mode = resolveInstallMode(installer, updater, preferences, release.versionCode)
        when (mode) {
            InstallMode.SILENT -> {
                preferences.pendingSilentVersionCode = release.versionCode
                preferences.pendingSilentVersionName = release.versionName
                try {
                    installer.install(
                        apk = file,
                        sessionTag = "memoisle-${release.versionCode}",
                        versionCode = release.versionCode,
                        versionName = release.versionName,
                    )
                    // 会话已提交，避免退到后台时再入队一次把等待确认的会话 abandon 掉。
                    preferences.clearPendingSilent()
                    if (shouldSuppressForegroundAutoCheck(mode)) {
                        preferences.lastCheckedAtMs = System.currentTimeMillis()
                    }
                } catch (_: Exception) {
                    preferences.recordSilentInstallFailure(release.versionCode, "commit_failed")
                    rememberNotifyOutcome(preferences, release, InstallMode.NOTIFY)
                }
            }
            InstallMode.DEFER_UNTIL_BACKGROUND -> {
                preferences.pendingSilentVersionCode = release.versionCode
                preferences.pendingSilentVersionName = release.versionName
                rememberNotifyOutcome(preferences, release, mode, notificationPosted = false)
            }
            InstallMode.NOTIFY -> {
                preferences.clearPendingSilent()
                rememberNotifyOutcome(preferences, release, mode)
            }
        }
        return Result.success()
    }

    private fun rememberNotifyOutcome(
        preferences: UpdatePreferences,
        release: AndroidRelease,
        mode: InstallMode,
        notificationPosted: Boolean? = null,
    ) {
        val posted = notificationPosted ?: AppUpdateScheduler.notifyInstallReady(
            applicationContext,
            release.versionCode,
            release.versionName,
        )
        if (shouldRequestForegroundPrompt(
                mode = mode,
                notificationPosted = posted,
                alreadyPromptedVersionCode = preferences.foregroundPromptedVersionCode,
                releaseVersionCode = release.versionCode,
            )
        ) {
            preferences.markForegroundPromptNeeded(release.versionCode)
        }
    }

    private fun resolveInstallMode(
        installer: SessionInstaller,
        updater: AppUpdater,
        preferences: UpdatePreferences,
        versionCode: Int,
    ): InstallMode {
        val mode = decideInstallMode(
            sdkInt = Build.VERSION.SDK_INT,
            installerPackage = installer.installingPackageName(),
            ownPackage = applicationContext.packageName,
            canRequestInstalls = updater.canRequestPackageInstalls(),
            autoUpdateEnabled = preferences.autoUpdateEnabled,
            appInForeground = isAppInForeground(),
        )
        if (mode != InstallMode.NOTIFY && preferences.failedSilentVersionCode == versionCode) {
            return InstallMode.NOTIFY
        }
        return mode
    }

    private fun isAppInForeground(): Boolean =
        ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)

    companion object {
        const val KEY_ACTION = "action"
        const val KEY_VERSION_CODE = "version_code"
        const val ACTION_CHECK = "check"
        const val ACTION_INSTALL = "install"
    }
}
