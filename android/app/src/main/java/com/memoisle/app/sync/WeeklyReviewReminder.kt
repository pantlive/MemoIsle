package com.memoisle.app.sync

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
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.memoisle.app.MainActivity
import com.memoisle.app.MemoIsleApplication
import com.memoisle.app.R
import com.memoisle.app.data.WeeklyReminderFrequency
import com.memoisle.app.data.WeeklyReminderSettings
import com.memoisle.app.data.isWeeklyReminderDue
import com.memoisle.app.data.weeklyReminderDelay
import java.time.DayOfWeek
import java.time.Instant
import java.time.ZonedDateTime
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException

/** 每周回顾提醒的本机设置；只存时间偏好，不存任何收藏内容。 */
class WeeklyReminderStore(context: Context) {
    private val preferences = context.applicationContext
        .getSharedPreferences(PREFERENCES_NAME, Context.MODE_PRIVATE)

    fun load(): WeeklyReminderSettings {
        val defaults = WeeklyReminderSettings()
        return WeeklyReminderSettings(
            enabled = preferences.getBoolean(KEY_ENABLED, defaults.enabled),
            dayOfWeek = runCatching { DayOfWeek.of(preferences.getInt(KEY_DAY, defaults.dayOfWeek.value)) }
                .getOrDefault(defaults.dayOfWeek),
            hour = preferences.getInt(KEY_HOUR, defaults.hour),
            minute = preferences.getInt(KEY_MINUTE, defaults.minute),
            frequency = runCatching {
                WeeklyReminderFrequency.valueOf(preferences.getString(KEY_FREQUENCY, null) ?: defaults.frequency.name)
            }.getOrDefault(defaults.frequency),
        ).normalized()
    }

    fun save(settings: WeeklyReminderSettings) {
        val normalized = settings.normalized()
        preferences.edit()
            .putBoolean(KEY_ENABLED, normalized.enabled)
            .putInt(KEY_DAY, normalized.dayOfWeek.value)
            .putInt(KEY_HOUR, normalized.hour)
            .putInt(KEY_MINUTE, normalized.minute)
            .putString(KEY_FREQUENCY, normalized.frequency.name)
            .apply()
    }

    fun lastShownAt(): Instant? =
        preferences.getLong(KEY_LAST_SHOWN, 0L).takeIf { it > 0L }?.let(Instant::ofEpochMilli)

    fun markShown(at: Instant) {
        preferences.edit().putLong(KEY_LAST_SHOWN, at.toEpochMilli()).apply()
    }

    fun clear() {
        preferences.edit().clear().apply()
    }

    private companion object {
        const val PREFERENCES_NAME = "weekly_review_reminder"
        const val KEY_ENABLED = "enabled"
        const val KEY_DAY = "day_of_week"
        const val KEY_HOUR = "hour"
        const val KEY_MINUTE = "minute"
        const val KEY_FREQUENCY = "frequency"
        const val KEY_LAST_SHOWN = "last_shown_at"
    }
}

object WeeklyReviewReminderScheduler {
    private const val WORK_NAME = "memoisle-weekly-review-reminder"
    const val CHANNEL_ID = "weekly_review"
    const val EXTRA_OPEN_WEEKLY_REVIEW = "com.memoisle.app.OPEN_WEEKLY_REVIEW"
    private const val NOTIFICATION_ID = 4107

    /** 按当前设置排下一次提醒；关闭时取消已排的任务。 */
    fun schedule(context: Context, store: WeeklyReminderStore = WeeklyReminderStore(context)) {
        val workManager = WorkManager.getInstance(context.applicationContext)
        val settings = store.load()
        if (!settings.enabled) {
            workManager.cancelUniqueWork(WORK_NAME)
            return
        }
        val delay = weeklyReminderDelay(ZonedDateTime.now(), settings, store.lastShownAt())
        val request = OneTimeWorkRequestBuilder<WeeklyReviewReminderWorker>()
            .setInitialDelay(delay.toMillis(), TimeUnit.MILLISECONDS)
            .build()
        workManager.enqueueUniqueWork(WORK_NAME, ExistingWorkPolicy.REPLACE, request)
    }

    fun cancel(context: Context) {
        WorkManager.getInstance(context.applicationContext).cancelUniqueWork(WORK_NAME)
    }

    fun canPostNotifications(context: Context): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            return false
        }
        return NotificationManagerCompat.from(context).areNotificationsEnabled()
    }

    internal fun postReminder(context: Context, text: String) {
        if (!canPostNotifications(context)) {
            return
        }
        ensureChannel(context)
        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(EXTRA_OPEN_WEEKLY_REVIEW, true)
        }
        val pendingIntent = PendingIntent.getActivity(
            context,
            NOTIFICATION_ID,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_popup_reminder)
            .setContentTitle(context.getString(R.string.weekly_reminder_notification_title))
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setContentIntent(pendingIntent)
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .build()
        try {
            NotificationManagerCompat.from(context).notify(NOTIFICATION_ID, notification)
        } catch (error: SecurityException) {
            // 用户在检查之后撤销了通知权限：静默跳过，下周再试。
        }
    }

    private fun ensureChannel(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return
        }
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        if (manager.getNotificationChannel(CHANNEL_ID) != null) {
            return
        }
        manager.createNotificationChannel(
            NotificationChannel(
                CHANNEL_ID,
                context.getString(R.string.weekly_reminder_channel_name),
                NotificationManager.IMPORTANCE_DEFAULT,
            ).apply {
                description = context.getString(R.string.weekly_reminder_channel_description)
            },
        )
    }
}

/**
 * 到点后发一条每周回顾提醒，然后排下一次。
 *
 * 能联网时带上本周新增与待整理数量；取不到汇总也照常提醒，只是文案更简单。
 * 汇总内容只出现在本机通知里，不写日志、不进 WorkManager 数据。
 */
class WeeklyReviewReminderWorker(
    context: Context,
    workerParameters: WorkerParameters,
) : CoroutineWorker(context, workerParameters) {
    override suspend fun doWork(): Result {
        val store = WeeklyReminderStore(applicationContext)
        val settings = store.load()
        if (!settings.enabled) {
            return Result.success()
        }
        val now = ZonedDateTime.now()
        if (isWeeklyReminderDue(now, settings, store.lastShownAt())) {
            WeeklyReviewReminderScheduler.postReminder(applicationContext, reminderText())
            store.markShown(now.toInstant())
        }
        WeeklyReviewReminderScheduler.schedule(applicationContext, store)
        return Result.success()
    }

    private suspend fun reminderText(): String {
        val fallback = applicationContext.getString(R.string.weekly_reminder_notification_text)
        val application = applicationContext as? MemoIsleApplication ?: return fallback
        val token = application.tokenStore.loadToken()
        if (token.isNullOrBlank() || application.tokenStore.loadUserId().isNullOrBlank()) {
            return fallback
        }
        application.api.accessToken = token
        return try {
            val summary = application.repository.getWeeklySummary()
            applicationContext.getString(
                R.string.weekly_reminder_notification_summary,
                summary.createdTotal,
                summary.inboxRemaining,
                summary.staleRecommendations.size,
            )
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            fallback
        }
    }
}
