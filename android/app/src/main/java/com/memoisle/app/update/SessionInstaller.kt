package com.memoisle.app.update

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.os.Build
import java.io.File
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/**
 * 通过 PackageInstaller 会话安装已校验的 APK。
 * 进程内同一时刻只允许一个会话；状态回调用 [InstallResultReceiver]。
 */
class SessionInstaller(context: Context) {
    private val appContext = context.applicationContext
    private val packageInstaller = appContext.packageManager.packageInstaller

    /** Android 11 起才能读安装来源；更低版本或读失败时返回 null，调用方按「不能静默」处理。 */
    fun installingPackageName(): String? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return null
        return try {
            appContext.packageManager.getInstallSourceInfo(appContext.packageName).installingPackageName
        } catch (_: PackageManager.NameNotFoundException) {
            null
        }
    }

    /**
     * 以全量安装会话写入 [apk] 并 commit。
     * Android 12 起请求免确认；系统仍可能回 [PackageInstaller.STATUS_PENDING_USER_ACTION]。
     */
    suspend fun install(apk: File, sessionTag: String, versionCode: Int, versionName: String) {
        if (!apk.isFile) {
            throw IOException("apk missing: ${apk.path}")
        }
        sessionMutex.withLock {
            withContext(Dispatchers.IO) {
                abandonActiveSession()
                val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
                params.setAppPackageName(appContext.packageName)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
                }
                val sessionId = packageInstaller.createSession(params)
                var committed = false
                try {
                    packageInstaller.openSession(sessionId).use { session ->
                        session.openWrite(sessionTag, 0, apk.length()).use { out ->
                            apk.inputStream().use { input ->
                                val buffer = ByteArray(64 * 1024)
                                while (true) {
                                    val read = input.read(buffer)
                                    if (read < 0) break
                                    out.write(buffer, 0, read)
                                }
                            }
                            session.fsync(out)
                        }
                        val statusIntent = Intent(appContext, InstallResultReceiver::class.java).apply {
                            putExtra(EXTRA_VERSION_CODE, versionCode)
                            putExtra(EXTRA_VERSION_NAME, versionName)
                            putExtra(EXTRA_SESSION_TAG, sessionTag)
                        }
                        val pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT or (
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                                PendingIntent.FLAG_MUTABLE
                            } else {
                                0
                            }
                        )
                        val pending = PendingIntent.getBroadcast(
                            appContext,
                            sessionId,
                            statusIntent,
                            pendingFlags,
                        )
                        session.commit(pending.intentSender)
                        committed = true
                        activeSessionId = sessionId
                    }
                } catch (error: Exception) {
                    if (!committed) {
                        runCatching { packageInstaller.abandonSession(sessionId) }
                        activeSessionId = null
                    }
                    throw error
                }
            }
        }
    }

    private fun abandonActiveSession() {
        val previous = activeSessionId ?: return
        runCatching { packageInstaller.abandonSession(previous) }
        activeSessionId = null
    }

    companion object {
        const val EXTRA_VERSION_CODE = "com.memoisle.app.UPDATE_SESSION_VERSION_CODE"
        const val EXTRA_VERSION_NAME = "com.memoisle.app.UPDATE_SESSION_VERSION_NAME"
        const val EXTRA_SESSION_TAG = "com.memoisle.app.UPDATE_SESSION_TAG"

        private val sessionMutex = Mutex()
        @Volatile
        private var activeSessionId: Int? = null
    }
}
