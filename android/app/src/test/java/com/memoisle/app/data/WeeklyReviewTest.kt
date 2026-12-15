package com.memoisle.app.data

import java.time.DayOfWeek
import java.time.Duration
import java.time.ZoneId
import java.time.ZonedDateTime
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WeeklyReviewTest {
    private val zone = ZoneId.of("Asia/Shanghai")

    // 2026-12-09 是星期三。
    private fun at(day: Int, hour: Int, minute: Int = 0): ZonedDateTime =
        ZonedDateTime.of(2026, 12, day, hour, minute, 0, 0, zone)

    private val sundayEvening = WeeklyReminderSettings(
        enabled = true,
        dayOfWeek = DayOfWeek.SUNDAY,
        hour = 20,
        minute = 0,
    )

    @Test
    fun nextReminderIsUpcomingConfiguredDay() {
        assertEquals(at(13, 20), nextWeeklyReminderAt(at(9, 10), sundayEvening))
        // 当天还没到点：就是今天。
        assertEquals(at(13, 20), nextWeeklyReminderAt(at(13, 19, 59), sundayEvening))
        // 正好到点或已过：顺延一周。
        assertEquals(at(20, 20), nextWeeklyReminderAt(at(13, 20), sundayEvening))
        assertEquals(Duration.ofHours(1), weeklyReminderDelay(at(13, 19), sundayEvening))
    }

    @Test
    fun biweeklySkipsWeekAfterLastReminder() {
        val biweekly = sundayEvening.copy(frequency = WeeklyReminderFrequency.BIWEEKLY)
        val lastShown = at(13, 20).toInstant()
        assertEquals(at(27, 20), nextWeeklyReminderAt(at(14, 9), biweekly, lastShown))
        // 每周提醒不受影响。
        assertEquals(at(20, 20), nextWeeklyReminderAt(at(14, 9), sundayEvening, lastShown))
    }

    @Test
    fun dueOnlyAfterConfiguredTimeAndFullPeriod() {
        assertTrue(isWeeklyReminderDue(at(13, 20, 5), sundayEvening, null))
        assertFalse(isWeeklyReminderDue(at(13, 19, 30), sundayEvening, null))
        assertFalse(isWeeklyReminderDue(at(13, 20, 5), sundayEvening.copy(enabled = false), null))
        assertFalse(isWeeklyReminderDue(at(13, 20, 5), sundayEvening, at(13, 20).toInstant()))
        val biweekly = sundayEvening.copy(frequency = WeeklyReminderFrequency.BIWEEKLY)
        assertFalse(isWeeklyReminderDue(at(20, 20, 5), biweekly, at(13, 20).toInstant()))
        assertTrue(isWeeklyReminderDue(at(27, 20, 5), biweekly, at(13, 20).toInstant()))
    }

    @Test
    fun settingsAreClamped() {
        val settings = WeeklyReminderSettings(hour = 30, minute = -5).normalized()
        assertEquals(23, settings.hour)
        assertEquals(0, settings.minute)
    }

    @Test
    fun parsesWeeklySummaryIncludingStaleRecommendations() {
        val json = JSONObject()
            .put("since", "2026-12-07T00:00:00Z")
            .put("until", "2026-12-14T00:00:00Z")
            .put("created_total", 5)
            .put("created_by_type", JSONObject().put("idea", 3).put("word", 2))
            .put("reviewed_words", 4)
            .put("opened_resources", 1)
            .put("inbox_remaining", 2)
            .put("top_tags", JSONArray().put(JSONObject().put("tag", "读书").put("count", 3)))
            .put("highlights", JSONArray().put(JSONObject().put("title", "精选")))
            .put("stale_days", 60)
            .put("stale_recommendations", JSONArray().put(JSONObject().put("title", "旧收藏")))
        val summary = WeeklySummary.fromJson(json) { item -> newLocalIdea(item.getString("title")) }
        assertEquals(5, summary.createdTotal)
        assertEquals(mapOf("idea" to 3, "word" to 2), summary.createdByType)
        assertEquals(2, summary.inboxRemaining)
        assertEquals(listOf("读书" to 3), summary.topTags)
        assertEquals(listOf("精选"), summary.highlights.map { it.title })
        assertEquals(listOf("旧收藏"), summary.staleRecommendations.map { it.title })
    }

    @Test
    fun oldServerWithoutStaleFieldsStillParses() {
        val summary = WeeklySummary.fromJson(JSONObject().put("created_total", 1)) { newLocalIdea("x") }
        assertEquals(DEFAULT_STALE_DAYS, summary.staleDays)
        assertEquals(emptyList<Memo>(), summary.staleRecommendations)
        assertEquals(emptyList<Memo>(), summary.highlights)
    }
}
