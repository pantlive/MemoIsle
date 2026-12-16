package com.memoisle.app.update

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.workDataOf
import com.memoisle.app.BuildConfig
import com.memoisle.app.MainActivity
import com.memoisle.app.R
import com.memoisle.app.UpdatePreferences
import com.memoisle.app.data.updateApkFileName
import java.io.File
import java.util.concurrent.TimeUnit

/** 后台检查 / 下载更新，以及退到后台后的静默安装。 */
object AppUpdateScheduler {
    const val EXTRA_INSTALL_UPDATE = "com.memoisle.app.INSTALL_UPDATE"
    const val EXTRA_UPDATE_VERSION_CODE = "com.memoisle.app.UPDATE_VERSION_CODE"

    internal const val PERIODIC_WORK_NAME = "app_update_check"
    internal const val IMMEDIATE_WORK_NAME = "app_update_check_now"
    internal const val INSTALL_WORK_NAME = "app_update_install"

    private const val CHANNEL_ID = "app_updates"
    private const val NOTIFICATION_ID_READY = 4108
    private const val NOTIFICATION_ID_INSTALLED = 4109
    private const val PERIODIC_INTERVAL_HOURS = 24L
    private const val RETRY_DELAY_SECONDS = 30L

    fun setEnabled(context: Context, enabled: Boolean) {
        val preferences = UpdatePreferences(context)
        preferences.autoUpdateEnabled = enabled
        if (enabled) {
            schedule(context)
        } else {
            preferences.clearPendingSilent()
            cancel(context)
        }
    }

    fun schedule(context: Context) {
        if (BuildConfig.DEBUG) return
        val appContext = context.applicationContext
        if (!UpdatePreferences(appContext).autoUpdateEnabled) {
            cancel(appContext)
            return
        }
        val workManager = WorkManager.getInstance(appContext)
        val periodic = PeriodicWorkRequestBuilder<AppUpdateWorker>(
            PERIODIC_INTERVAL_HOURS,
            TimeUnit.HOURS,
        )
            .setConstraints(downloadConstraints())
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, RETRY_DELAY_SECONDS, TimeUnit.SECONDS)
            .setInputData(workDataOf(AppUpdateWorker.KEY_ACTION to AppUpdateWorker.ACTION_CHECK))
            .build()
        workManager.enqueueUniquePeriodicWork(
            PERIODIC_WORK_NAME,
            ExistingPeriodicWorkPolicy.UPDATE,
            periodic,
        )
        val immediate = OneTimeWorkRequestBuilder<AppUpdateWorker>()
            .setConstraints(downloadConstraints())
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, RETRY_DELAY_SECONDS, TimeUnit.SECONDS)
            .setInputData(workDataOf(AppUpdateWorker.KEY_ACTION to AppUpdateWorker.ACTION_CHECK))
            .build()
        workManager.enqueueUniqueWork(
            IMMEDIATE_WORK_NAME,
            ExistingWorkPolicy.KEEP,
            immediate,
        )
    }

    fun cancel(context: Context) {
        val workManager = WorkManager.getInstance(context.applicationContext)
        workManager.cancelUniqueWork(PERIODIC_WORK_NAME)
        workManager.cancelUniqueWork(IMMEDIATE_WORK_NAME)
        workManager.cancelUniqueWork(INSTALL_WORK_NAME)
    }

    /** 应用退到后台时：若有已校验、待静默安装的版本，入队一次性安装任务。 */
    fun enqueueSilentInstallIfPending(context: Context) {
        if (BuildConfig.DEBUG) return
        val appContext = context.applicationContext
        val preferences = UpdatePreferences(appContext)
        if (!preferences.autoUpdateEnabled) return
        val versionCode = preferences.pendingSilentVersionCode ?: return
        if (preferences.failedSilentVersionCode == versionCode) return
        if (preferences.ignoredVersionCode == versionCode) {
            preferences.clearPendingSilent()
            return
        }
        val apk = File(appContext.cacheDir, "${AppUpdater.UPDATE_DIRECTORY}/${updateApkFileName(versionCode)}")
        if (!apk.isFile) {
            preferences.clearPendingSilent()
            return
        }
        val request = OneTimeWorkRequestBuilder<AppUpdateWorker>()
            .setInputData(
                workDataOf(
                    AppUpdateWorker.KEY_ACTION to AppUpdateWorker.ACTION_INSTALL,
                    AppUpdateWorker.KEY_VERSION_CODE to versionCode,
                ),
            )
            .build()
        WorkManager.getInstance(appContext).enqueueUniqueWork(
            INSTALL_WORK_NAME,
            ExistingWorkPolicy.KEEP,
            request,
        )
    }

    /** @return 通知是否真正发出。没有 POST_NOTIFICATIONS 或系统拒绝时返回 false。 */
    fun notifyInstallReady(
        context: Context,
        versionCode: Int,
        versionName: String,
        confirmIntent: Intent? = null,
    ): Boolean {
        if (!canPostNotifications(context)) return false
        ensureChannel(context)
        val label = versionName.ifBlank { versionCode.takeIf { it > 0 }?.let { "v$it" }.orEmpty() }
        val contentIntent = confirmIntent?.apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        } ?: Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(EXTRA_INSTALL_UPDATE, true)
            putExtra(EXTRA_UPDATE_VERSION_CODE, versionCode)
        }
        val pending = PendingIntent.getActivity(
            context,
            NOTIFICATION_ID_READY,
            contentIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val text = if (label.isBlank()) {
            context.getString(R.string.update_ready_notification_text_generic)
        } else {
            context.getString(R.string.update_ready_notification_text, label)
        }
        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_download_done)
            .setContentTitle(context.getString(R.string.update_ready_notification_title))
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setContentIntent(pending)
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .build()
        return try {
            NotificationManagerCompat.from(context).notify(NOTIFICATION_ID_READY, notification)
            true
        } catch (_: SecurityException) {
            false
        }
    }

    fun notifyUpdated(context: Context, versionName: String) {
        if (!canPostNotifications(context)) return
        ensureChannel(context)
        val text = context.getString(R.string.update_installed_notification_text, versionName)
        val pending = PendingIntent.getActivity(
            context,
            NOTIFICATION_ID_INSTALLED,
            Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_download_done)
            .setContentTitle(context.getString(R.string.update_installed_notification_title))
            .setContentText(text)
            .setContentIntent(pending)
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .build()
        try {
            NotificationManagerCompat.from(context).notify(NOTIFICATION_ID_INSTALLED, notification)
        } catch (_: SecurityException) {
        }
    }

    private fun downloadConstraints(): Constraints = Constraints.Builder()
        .setRequiredNetworkType(NetworkType.UNMETERED)
        .setRequiresStorageNotLow(true)
        .build()

    private fun canPostNotifications(context: Context): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            return false
        }
        return NotificationManagerCompat.from(context).areNotificationsEnabled()
    }

    private fun ensureChannel(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        if (manager.getNotificationChannel(CHANNEL_ID) != null) return
        manager.createNotificationChannel(
            NotificationChannel(
                CHANNEL_ID,
                context.getString(R.string.update_channel_name),
                NotificationManager.IMPORTANCE_DEFAULT,
            ).apply {
                description = context.getString(R.string.update_channel_description)
            },
        )
    }

}
