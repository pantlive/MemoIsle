package com.memoisle.app.data

import java.time.DayOfWeek
import java.time.Duration
import java.time.Instant
import java.time.ZonedDateTime
import java.time.temporal.ChronoUnit
import java.time.temporal.TemporalAdjusters
import org.json.JSONObject

/** `review/weekly-summary` 的 Android 侧模型，与 Web 每周回顾用同一个接口。 */
data class WeeklySummary(
    val since: String,
    val until: String,
    val createdTotal: Int,
    val createdByType: Map<String, Int>,
    val reviewedWords: Int,
    val openedResources: Int,
    val inboxRemaining: Int,
    val topTags: List<Pair<String, Int>>,
    val highlights: List<Memo>,
    val staleDays: Int,
    val staleRecommendations: List<Memo>,
) {
    companion object {
        /** [parseMemo] 由网络层传入，复用同一套收藏解析逻辑。 */
        fun fromJson(json: JSONObject, parseMemo: (JSONObject) -> Memo): WeeklySummary {
            val byType = json.optJSONObject("created_by_type")
            val createdByType = buildMap {
                byType?.keys()?.forEach { key -> put(key, byType.optInt(key, 0)) }
            }
            val tagsArray = json.optJSONArray("top_tags")
            val topTags = buildList {
                if (tagsArray != null) {
                    for (index in 0 until tagsArray.length()) {
                        val item = tagsArray.optJSONObject(index) ?: continue
                        val tag = item.optString("tag").ifBlank { null } ?: continue
                        add(tag to item.optInt("count", 0))
                    }
                }
            }
            return WeeklySummary(
                since = json.optString("since"),
                until = json.optString("until"),
                createdTotal = json.optInt("created_total", 0),
                createdByType = createdByType,
                reviewedWords = json.optInt("reviewed_words", 0),
                openedResources = json.optInt("opened_resources", 0),
                inboxRemaining = json.optInt("inbox_remaining", 0),
                topTags = topTags,
                highlights = json.memoList("highlights", parseMemo),
                // 旧服务端没有长期未查看推荐，按空列表处理。
                staleDays = json.optInt("stale_days", DEFAULT_STALE_DAYS),
                staleRecommendations = json.memoList("stale_recommendations", parseMemo),
            )
        }
    }
}

const val DEFAULT_STALE_DAYS = 60

private fun JSONObject.memoList(name: String, parseMemo: (JSONObject) -> Memo): List<Memo> {
    val array = optJSONArray(name) ?: return emptyList()
    return buildList {
        for (index in 0 until array.length()) {
            val item = array.optJSONObject(index) ?: continue
            runCatching { parseMemo(item) }.getOrNull()?.let(::add)
        }
    }
}

/** 提醒频率：每周或每两周一次。 */
enum class WeeklyReminderFrequency(val intervalDays: Long) {
    WEEKLY(7),
    BIWEEKLY(14),
}

data class WeeklyReminderSettings(
    val enabled: Boolean = false,
    val dayOfWeek: DayOfWeek = DayOfWeek.SUNDAY,
    val hour: Int = 20,
    val minute: Int = 0,
    val frequency: WeeklyReminderFrequency = WeeklyReminderFrequency.WEEKLY,
) {
    fun normalized(): WeeklyReminderSettings = copy(
        hour = hour.coerceIn(0, 23),
        minute = minute.coerceIn(0, 59),
    )
}

/**
 * 下一次提醒时间：设置的星期几和时刻里严格晚于 [now] 的最近一次。
 *
 * 每两周提醒时，如果距离上次提醒 [lastShownAt] 不足一个周期（留 1 天余量），顺延一周。
 */
fun nextWeeklyReminderAt(
    now: ZonedDateTime,
    settings: WeeklyReminderSettings,
    lastShownAt: Instant? = null,
): ZonedDateTime {
    val normalized = settings.normalized()
    var candidate = now
        .with(TemporalAdjusters.nextOrSame(normalized.dayOfWeek))
        .withHour(normalized.hour)
        .withMinute(normalized.minute)
        .truncatedTo(ChronoUnit.MINUTES)
    if (!candidate.isAfter(now)) {
        candidate = candidate.plusWeeks(1)
    }
    if (lastShownAt != null) {
        val minimumGap = Duration.ofDays(normalized.frequency.intervalDays - 1)
        while (Duration.between(lastShownAt, candidate.toInstant()) < minimumGap) {
            candidate = candidate.plusWeeks(1)
        }
    }
    return candidate
}

/** WorkManager 用的延迟；时钟回拨等情况下不返回负数。 */
fun weeklyReminderDelay(
    now: ZonedDateTime,
    settings: WeeklyReminderSettings,
    lastShownAt: Instant? = null,
): Duration {
    val delay = Duration.between(now, nextWeeklyReminderAt(now, settings, lastShownAt))
    return if (delay.isNegative) Duration.ZERO else delay
}

/**
 * Worker 被提前或延后唤起时判断这次是否该真正发通知：
 * 已到设定时刻附近（允许系统调度误差）且距上次提醒满一个周期。
 */
fun isWeeklyReminderDue(
    now: ZonedDateTime,
    settings: WeeklyReminderSettings,
    lastShownAt: Instant?,
): Boolean {
    if (!settings.enabled) {
        return false
    }
    if (lastShownAt != null) {
        val minimumGap = Duration.ofDays(settings.frequency.intervalDays - 1)
        if (Duration.between(lastShownAt, now.toInstant()) < minimumGap) {
            return false
        }
    }
    // 下一次提醒还要等超过 6 天，说明刚刚错过或正好到了本周的提醒时刻。
    val untilNext = Duration.between(now, nextWeeklyReminderAt(now, settings.copy(frequency = WeeklyReminderFrequency.WEEKLY)))
    return untilNext >= Duration.ofDays(6)
}
