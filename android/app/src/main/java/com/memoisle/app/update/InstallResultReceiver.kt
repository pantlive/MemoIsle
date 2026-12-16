package com.memoisle.app.update

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import com.memoisle.app.UpdatePreferences

/**
 * PackageInstaller 会话状态回调。
 * 成功时系统通常会直接杀掉进程，这里不依赖 [PackageInstaller.STATUS_SUCCESS]。
 */
class InstallResultReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val appContext = context.applicationContext
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        if (status == PackageInstaller.STATUS_SUCCESS) {
            return
        }
        val sessionId = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1)
        val preferences = UpdatePreferences(appContext)
        val versionCode = intent.getIntExtra(SessionInstaller.EXTRA_VERSION_CODE, 0)
            .takeIf { it > 0 }
            ?: preferences.pendingSilentVersionCode
            ?: 0
        val versionName = intent.getStringExtra(SessionInstaller.EXTRA_VERSION_NAME)
            ?.ifBlank { null }
            ?: preferences.pendingSilentVersionName
            ?: ""
        val reason = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)
            ?.ifBlank { null }
            ?: "status_$status"

        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            // 同一版本不再尝试静默安装，避免 ROM 拦截时反复弹会话。
            if (versionCode > 0) {
                preferences.recordSilentInstallFailure(versionCode, "pending_user_action")
            }
            val confirm = confirmIntent(intent)
            val inForeground = ProcessLifecycleOwner.get().lifecycle.currentState
                .isAtLeast(Lifecycle.State.STARTED)
            if (confirm != null && inForeground) {
                confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                runCatching { appContext.startActivity(confirm) }
                return
            }
            if (confirm != null) {
                // 后台不能直接拉起确认界面：把系统确认 Intent 放进通知，由用户点开。
                // 不能 abandon：会话还要等用户确认，完成后才会把本应用登记为安装来源。
                notifyOrPrompt(preferences, appContext, versionCode, versionName, confirm)
                return
            }
            abandonSession(appContext, sessionId)
            notifyOrPrompt(preferences, appContext, versionCode, versionName)
            return
        }

        abandonSession(appContext, sessionId)
        if (versionCode > 0) {
            preferences.recordSilentInstallFailure(versionCode, reason)
        }
        notifyOrPrompt(preferences, appContext, versionCode, versionName)
    }

    private fun notifyOrPrompt(
        preferences: UpdatePreferences,
        context: Context,
        versionCode: Int,
        versionName: String,
        confirmIntent: Intent? = null,
    ) {
        val posted = AppUpdateScheduler.notifyInstallReady(
            context = context,
            versionCode = versionCode,
            versionName = versionName,
            confirmIntent = confirmIntent,
        )
        if (!posted && versionCode > 0) {
            preferences.markForegroundPromptNeeded(versionCode)
        }
    }

    private fun confirmIntent(intent: Intent): Intent? {
        val raw = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
        }
        return raw?.let { Intent(it) }
    }

    private fun abandonSession(context: Context, sessionId: Int) {
        if (sessionId < 0) return
        runCatching { context.packageManager.packageInstaller.abandonSession(sessionId) }
    }
}
