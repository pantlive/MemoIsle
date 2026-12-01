package com.memoisle.app.data

import java.net.URLEncoder
import java.util.Locale
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LedgerTest {
    @Test
    fun amountsMatchWebCases() {
        // 与 Web ledger.test.ts 保持同一组输入，金额不经浮点数换算。
        listOf(
            "25" to 2500L, "25.5" to 2550L, "25.50" to 2550L,
            "0.01" to 1L, ".5" to 50L, "12." to 1200L,
            "1,234.56" to 123456L, " ¥1 234.5 " to 123450L,
            "１２．３" to 1230L, "1000000000" to 100_000_000_000L,
        ).forEach { (text, cents) -> assertEquals(text, cents, parseAmountToCents(text)) }
        listOf("", "0", "0.00", ".", "-5", "1.234", "abc", "1e3", "9999999999", "1000000000.01", "12.3.4")
            .forEach { assertNull(it, parseAmountToCents(it)) }
        assertEquals(30L, parseAmountToCents("0.1")!! + parseAmountToCents("0.2")!!)
        assertEquals(1999L, parseAmountToCents("19.99"))
    }

    @Test
    fun formattingAndEditorRoundTripMatchWeb() {
        listOf(0L to "0.00", 1L to "0.01", 2550L to "25.50", 123456L to "1,234.56",
            100_000_000_000L to "1,000,000,000.00", -1500L to "-15.00").forEach { (cents, text) ->
            assertEquals(text, formatCents(cents))
        }
        listOf(2500L to "25", 2550L to "25.50", 1L to "0.01", 5L to "0.05", 123456L to "1234.56")
            .forEach { (cents, text) ->
                assertEquals(text, centsToAmountInput(cents))
                assertEquals(cents, parseAmountToCents(text))
            }
    }

    @Test
    fun listQueryOmitsMonthWhenSearching() {
        assertEquals("month=2026-11&limit=500&offset=0", ledgerEntriesQuery("2026-11"))
        assertEquals(
            "limit=500&offset=10&kind=expense&q=35.5",
            ledgerEntriesQuery("2026-11", kind = "expense", query = "35.5", offset = 10),
        )
        val encoded = ledgerEntriesQuery("2026-11", category = "餐饮", query = "午饭")
        assertFalse(encoded.contains("month="))
        assertTrue(encoded.contains("q="))
        assertTrue(encoded.contains("category="))
    }

    @Test
    fun totalsQueryEncodesCategoryWithoutPaging() {
        val encoded = ledgerTotalsQuery("2026-11", kind = "expense", category = "餐饮")
        assertEquals(
            "month=2026-11&kind=expense&category=${URLEncoder.encode("餐饮", "UTF-8")}",
            encoded,
        )
        assertFalse(encoded.contains("limit="))
        assertFalse(encoded.contains("offset="))
        val searched = ledgerTotalsQuery("2026-11", category = "餐饮", query = "午饭")
        assertFalse(searched.contains("month="))
        assertFalse(searched.contains("limit="))
        assertFalse(searched.contains("offset="))
        assertTrue(searched.contains("category=${URLEncoder.encode("餐饮", "UTF-8")}"))
        assertTrue(searched.contains("q=${URLEncoder.encode("午饭", "UTF-8")}"))
    }

    @Test
    fun monthsCrossYearBoundaries() {
        assertEquals("2025-12", shiftLedgerMonth("2026-01", -1))
        assertEquals("2027-01", shiftLedgerMonth("2026-12", 1))
        assertEquals("2025-01", shiftLedgerMonth("2026-03", -14))
        assertEquals("2028-04", shiftLedgerMonth("2026-03", 25))
    }

    @Test
    fun entryJsonRoundTripKeepsLongAmountsAndNulls() {
        val entry = LedgerEntry("11111111-1111-4111-8111-111111111111", 2,
            LedgerEntryInput("income", 100_000_000_000L, "USD", "2026-11-03", "工资", null, "备注"),
            "2026-11-03T00:00:00Z", "2026-11-03T01:00:00Z")
        assertEquals(entry, LedgerEntry.fromJson(JSONObject(entry.toJson().toString())))
        assertEquals(entry.data, LedgerEntryInput.fromJson(JSONObject(entry.data.toJson().toString())))
        assertNull(LedgerEntryInput.fromJson(entry.data.copy(note = null).toJson()).note)
    }

    @Test
    fun quickResultReadsParsedByAndDefaultsToRule() {
        val entry = LedgerEntry("22222222-2222-4222-8222-222222222222", 1,
            LedgerEntryInput("expense", 1000L, "CNY", "2026-11-16", "餐饮", null, "今天早饭花了10元"),
            "2026-11-16T00:00:00Z", "2026-11-16T00:00:00Z")
        val byModel = LedgerQuickResult.fromJson(entry.toJson().put("parsed_by", "llm"))
        assertEquals(entry, byModel.entry)
        assertTrue(byModel.byLocalModel)
        assertFalse(LedgerQuickResult.fromJson(entry.toJson().put("parsed_by", "rule")).byLocalModel)
        // 旧版服务端没有这个字段，或返回 null，都按规则识别处理。
        assertEquals("rule", LedgerQuickResult.fromJson(entry.toJson()).parsedBy)
        assertEquals("rule", LedgerQuickResult.fromJson(entry.toJson().put("parsed_by", JSONObject.NULL)).parsedBy)
    }

    @Test
    fun imageDraftReadsRecognizedFieldsWithoutAnId() {
        val json = JSONObject(
            """
            {"kind":"expense","amount_cents":6000,"currency":"CNY","occurred_on":"2026-11-16",
             "category":"餐饮","account":"微信","note":"图片：星巴克","parsed_by":"vision"}
            """.trimIndent(),
        )
        val draft = LedgerImageDraft.fromJson(json)
        assertEquals(6000L, draft.data.amountCents)
        assertEquals("CNY", draft.data.currency)
        assertEquals("2026-11-16", draft.data.occurredOn)
        assertEquals("餐饮", draft.data.category)
        assertEquals("微信", draft.data.account)
        assertEquals("图片：星巴克", draft.data.note)
        assertEquals("vision", draft.parsedBy)
        assertNull(
            LedgerImageDraft.fromJson(json.put("account", JSONObject.NULL).put("parsed_by", "rule")).data.account,
        )
        assertEquals(
            "llm",
            LedgerImageDraft.fromJson(json.put("parsed_by", "llm")).parsedBy,
        )
    }

    @Test
    fun summaryKeepsCurrenciesSeparateAndSupportsLargeTotals() {
        val summary = LedgerSummary.fromJson(JSONObject("""
            {"month":"2026-11","totals":[
              {"currency":"CNY","income_cents":5000000000000000,"expense_cents":100,"balance_cents":4999999999999900,"entry_count":2},
              {"currency":"USD","income_cents":0,"expense_cents":200,"balance_cents":-200,"entry_count":1}
            ],"categories":[{"currency":"USD","kind":"expense","category":"订阅","amount_cents":200,"entry_count":1}]}
        """))
        assertEquals(5_000_000_000_000_000L, summary.totals[0].incomeCents)
        assertEquals(-200L, summary.totals[1].balanceCents)
        assertEquals("订阅", summary.categories.single().category)
        assertEquals(LedgerCategoryUsage("expense", "餐饮", 2),
            LedgerCategoryUsage.fromJson(JSONObject("""{"kind":"expense","category":"餐饮","entry_count":2}""")))
    }

    @Test
    fun rejectsInvalidFieldsBeforeRequest() {
        val valid = LedgerEntryInput(amountCents = 1, occurredOn = "2026-11-03", category = "餐饮")
        assertNull(ledgerValidationError(valid))
        listOf(valid.copy(amountCents = 0), valid.copy(amountCents = LEDGER_MAX_AMOUNT_CENTS + 1),
            valid.copy(kind = "transfer"), valid.copy(currency = "12A"), valid.copy(category = " "),
            valid.copy(category = "类".repeat(31)), valid.copy(occurredOn = "2026-02-30"),
            valid.copy(occurredOn = "1899-12-31"), valid.copy(account = "户".repeat(31)),
            valid.copy(note = "注".repeat(501))).forEach { assertNotNull(ledgerValidationError(it)) }
        assertEquals("USD", normalizeLedgerCurrency(" usd "))
    }

    @Test
    fun signedAmountUsesKindSignWithoutCurrency() {
        assertEquals("+0.00", formatLedgerSigned("income", 0))
        assertEquals("-0.00", formatLedgerSigned("expense", 0))
        assertEquals("+25.50", formatLedgerSigned("income", 2550))
        assertEquals("-25.50", formatLedgerSigned("expense", 2550))
        assertEquals("+1,234.56", formatLedgerSigned("income", 123456))
        assertEquals("-1,234.56", formatLedgerSigned("expense", 123456))
        assertEquals("+1,000,000,000.00", formatLedgerSigned("income", 100_000_000_000L))
        assertEquals("-15.00", formatLedgerSigned("expense", -1500))
    }

    @Test
    fun entrySubtitleSkipsBlanksAndFlattensNotes() {
        val base = LedgerEntryInput(
            kind = "expense",
            amountCents = 14890,
            occurredOn = "2026-11-21",
            category = "打车",
            account = "微信",
            note = "早饭",
        )
        assertEquals("2026-11-21 · 微信 · 早饭", ledgerEntrySubtitle(base))
        assertEquals("2026-11-21 · 早饭", ledgerEntrySubtitle(base.copy(account = null)))
        assertEquals("2026-11-21 · 早饭", ledgerEntrySubtitle(base.copy(account = "  ")))
        assertEquals("2026-11-21 · 微信", ledgerEntrySubtitle(base.copy(note = null)))
        assertEquals("2026-11-21", ledgerEntrySubtitle(base.copy(account = null, note = null)))
        assertEquals("2026-11-21 · 微信 · 星巴克 拿铁", ledgerEntrySubtitle(base.copy(note = "星巴克\n拿铁")))
        assertEquals("2026-11-21 · 微信 · 星巴克 拿铁", ledgerEntrySubtitle(base.copy(note = "星巴克\n\n 拿铁")))
    }

    @Test
    fun dailyTotalsParseGroupAndFormat() {
        val rows = LedgerDailyTotal.listFromJson(JSONArray("""
            [{"date":"2026-11-26","currency":"CNY","income_cents":10000,"expense_cents":2850,"balance_cents":7150,"entry_count":3},
             {"date":"2026-11-26","currency":"USD","income_cents":800,"expense_cents":200,"balance_cents":600,"entry_count":2}]
        """.trimIndent()))
        assertEquals(2, rows.size)
        assertEquals(LedgerDailyTotal("2026-11-26", "CNY", 10_000L, 2_850L, 7_150L, 3), rows[0])
        assertEquals(600L, rows[1].balanceCents)
        assertEquals("USD", rows[1].currency)

        val newer = sampleEntry("a", "2026-11-26")
        val sameDay = sampleEntry("b", "2026-11-26")
        val older = sampleEntry("c", "2026-11-03")
        val groups = groupLedgerEntriesByDate(listOf(newer, sameDay, older))
        assertEquals(listOf("2026-11-26", "2026-11-03"), groups.map { it.date })
        assertEquals(listOf(newer, sameDay), groups[0].entries)
        assertEquals(listOf(older), groups[1].entries)
        assertTrue(groupLedgerEntriesByDate(emptyList()).isEmpty())
        val reversed = groupLedgerEntriesByDate(listOf(older, newer))
        assertEquals(listOf("2026-11-03", "2026-11-26"), reversed.map { it.date })

        assertEquals("11月26日 周四", formatLedgerDayHeader("2026-11-26", Locale.CHINA))
        assertEquals("11月3日 周二", formatLedgerDayHeader("2026-11-03", Locale.CHINA))
        assertEquals("Thu, Nov 26", formatLedgerDayHeader("2026-11-26", Locale.US))
        assertEquals("not-a-date", formatLedgerDayHeader("not-a-date", Locale.US))
    }

    @Test
    fun dailyQueryOmitsMonthWhenSearchingAndSkipsPaging() {
        assertEquals(
            ledgerTotalsQuery("2026-11", kind = "expense", category = "餐饮", query = "午饭"),
            ledgerDailyQuery("2026-11", kind = "expense", category = "餐饮", query = "午饭"),
        )
        val encoded = ledgerDailyQuery("2026-11", kind = "expense", category = "餐饮")
        assertEquals(
            "month=2026-11&kind=expense&category=${URLEncoder.encode("餐饮", "UTF-8")}",
            encoded,
        )
        assertFalse(encoded.contains("limit="))
        assertFalse(encoded.contains("offset="))
        val searched = ledgerDailyQuery("2026-11", query = "午饭")
        assertFalse(searched.contains("month="))
        assertTrue(searched.contains("q=${URLEncoder.encode("午饭", "UTF-8")}"))
    }

    @Test
    fun queriesOmitMonthWhenFilteringByTag() {
        val entries = ledgerEntriesQuery("2026-11", tag = "纽约旅游")
        assertFalse(entries.contains("month="))
        assertTrue(entries.contains("tag=${URLEncoder.encode("纽约旅游", "UTF-8")}"))
        assertTrue(entries.contains("limit=500"))
        val both = ledgerEntriesQuery("2026-11", query = "午饭", tag = "买车")
        assertFalse(both.contains("month="))
        assertTrue(both.contains("q=${URLEncoder.encode("午饭", "UTF-8")}"))
        assertTrue(both.contains("tag=${URLEncoder.encode("买车", "UTF-8")}"))
        val totals = ledgerTotalsQuery("2026-11", kind = "expense", tag = "周末度假")
        assertFalse(totals.contains("month="))
        assertFalse(totals.contains("limit="))
        assertTrue(totals.contains("kind=expense"))
        assertTrue(totals.contains("tag=${URLEncoder.encode("周末度假", "UTF-8")}"))
        assertEquals(totals, ledgerDailyQuery("2026-11", kind = "expense", tag = "周末度假"))
    }

    @Test
    fun tagsJsonRoundTripsAndMissingFieldStaysEmpty() {
        val input = LedgerEntryInput(
            "expense", 3500L, "CNY", "2026-11-20", "交通", "现金", "机票",
            listOf("纽约旅游", "买车"),
        )
        assertEquals(listOf("纽约旅游", "买车"), LedgerEntryInput.fromJson(JSONObject(input.toJson().toString())).tags)
        val entry = LedgerEntry(
            "33333333-3333-4333-8333-333333333333", 1, input,
            "2026-11-20T00:00:00Z", "2026-11-20T00:00:00Z",
        )
        assertEquals(entry, LedgerEntry.fromJson(JSONObject(entry.toJson().toString())))
        val without = JSONObject(input.toJson().toString())
        without.remove("tags")
        assertEquals(emptyList<String>(), LedgerEntryInput.fromJson(without).tags)
        val nulled = JSONObject(input.toJson().toString()).put("tags", JSONObject.NULL)
        assertEquals(emptyList<String>(), LedgerEntryInput.fromJson(nulled).tags)
        val notArray = JSONObject(input.toJson().toString()).put("tags", "纽约旅游")
        assertEquals(emptyList<String>(), LedgerEntryInput.fromJson(notArray).tags)
    }

    @Test
    fun parseLedgerTagsStripsHashesDedupesAndKeepsOrder() {
        assertEquals(listOf("纽约旅游", "买车"), parseLedgerTags(" #纽约旅游，买车、买车 "))
        assertEquals(listOf("纽约旅游"), parseLedgerTags("# #纽约旅游"))
        assertEquals(emptyList<String>(), parseLedgerTags("  #  ， "))
        assertEquals(listOf("A", "a"), parseLedgerTags("A a"))
        assertEquals("纽约旅游、买车", formatLedgerTags(listOf("纽约旅游", "买车")))
        assertEquals(listOf("纽约旅游", "买车"), parseLedgerTags(formatLedgerTags(listOf("纽约旅游", "买车"))))
        val tooMany = List(LEDGER_MAX_TAGS + 1) { index -> "t$index" }
        val valid = LedgerEntryInput(amountCents = 1, occurredOn = "2026-11-03", category = "餐饮")
        assertNotNull(ledgerValidationError(valid.copy(tags = tooMany)))
        assertNotNull(ledgerValidationError(valid.copy(tags = listOf("标".repeat(LEDGER_TAG_MAX_LENGTH + 1)))))
        assertNull(ledgerValidationError(valid.copy(tags = List(LEDGER_MAX_TAGS) { "标".repeat(LEDGER_TAG_MAX_LENGTH) })))
    }

    @Test
    fun subtitleIncludesTagsBetweenAccountAndNote() {
        val base = LedgerEntryInput(
            kind = "expense",
            amountCents = 14890,
            occurredOn = "2026-11-21",
            category = "打车",
            account = "微信",
            note = "早饭",
            tags = listOf("纽约旅游", "  ", "买车"),
        )
        assertEquals("2026-11-21 · 微信 · #纽约旅游 #买车 · 早饭", ledgerEntrySubtitle(base))
        assertEquals("2026-11-21 · #纽约旅游 · 早饭", ledgerEntrySubtitle(base.copy(account = null, tags = listOf("纽约旅游"))))
    }

    @Test
    fun dayHeaderIndexSkipsChromeBeforeTheFirstEntry() {
        val groups = groupLedgerEntriesByDate(listOf(sampleEntry("a", "2026-11-26"), sampleEntry("b", "2026-11-03")))
        val indexes = ledgerDayHeaderIndexes(
            loading = false,
            hasMessage = false,
            hasError = false,
            summaryCount = 1,
            hasDaily = true,
            hasSearchScope = false,
            hasFilteredTotals = false,
            showEmpty = false,
            groups = groups,
        )
        assertEquals(6, indexes["2026-11-26"])
        assertEquals(8, indexes["2026-11-03"])
        val withTags = ledgerDayHeaderIndexes(
            loading = false,
            hasMessage = false,
            hasError = false,
            summaryCount = 1,
            hasDaily = true,
            hasSearchScope = false,
            hasFilteredTotals = false,
            showEmpty = false,
            groups = groups,
            hasTagStats = true,
            hasTagScope = true,
        )
        assertEquals(8, withTags["2026-11-26"])
        assertEquals(10, withTags["2026-11-03"])
    }

    @Test
    fun entryCardCornersRoundOnlyTheExposedEdges() {
        assertEquals(LedgerEntryCardCorners(16, 16), ledgerEntryCardCorners(isFirst = true, isLast = true))
        assertEquals(LedgerEntryCardCorners(16, 0), ledgerEntryCardCorners(isFirst = true, isLast = false))
        assertEquals(LedgerEntryCardCorners(0, 16), ledgerEntryCardCorners(isFirst = false, isLast = true))
        assertEquals(LedgerEntryCardCorners(0, 0), ledgerEntryCardCorners(isFirst = false, isLast = false))
        assertEquals(LedgerEntryCardCorners(12, 12), ledgerEntryCardCorners(isFirst = true, isLast = true, radius = 12))
    }

    @Test
    fun utcMillisRoundTripKeepsTheCalendarDay() {
        val millis = ledgerIsoDateToUtcMillis("2026-11-27")!!
        assertEquals("2026-11-27", ledgerUtcMillisToIsoDate(millis))
        assertEquals("2026-11-26", ledgerUtcMillisToIsoDate(millis - 1))
        assertEquals("2026-11-27", ledgerUtcMillisToIsoDate(millis + 1))
        assertNull(ledgerIsoDateToUtcMillis("not-a-date"))
        assertNull(ledgerIsoDateToUtcMillis("2026-02-30"))
    }

    private fun sampleEntry(id: String, day: String) = LedgerEntry(
        id, 1,
        LedgerEntryInput("expense", 100L, "CNY", day, "餐饮", null, null),
        "2026-11-26T00:00:00Z", "2026-11-26T00:00:00Z",
    )
}
