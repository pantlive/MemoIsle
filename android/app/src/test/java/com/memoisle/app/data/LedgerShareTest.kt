package com.memoisle.app.data

import com.memoisle.app.R
import com.memoisle.app.TestStrings
import com.memoisle.app.ui.UiText
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LedgerShareTest {
    private fun labels(qualifier: String) = LedgerShareLabels(
        income = TestStrings.resolve(UiText.res(R.string.ledger_kind_income), qualifier),
        expense = TestStrings.resolve(UiText.res(R.string.ledger_kind_expense), qualifier),
        balance = TestStrings.resolve(UiText.res(R.string.ledger_balance), qualifier),
        kindAll = TestStrings.resolve(UiText.res(R.string.ledger_filter_all), qualifier),
        categoryAll = TestStrings.resolve(UiText.res(R.string.ledger_filter_all), qualifier),
        monthEntries = { TestStrings.resolve(UiText.plural(R.plurals.ledger_share_entry_count, it, it.toString()), qualifier) },
        categoryFilter = { TestStrings.resolve(UiText.res(R.string.ledger_filter_category, it), qualifier) },
        filter = { TestStrings.resolve(UiText.res(R.string.ledger_share_filter, it), qualifier) },
        hidden = { count, atLeast ->
            TestStrings.resolve(
                UiText.plural(R.plurals.ledger_share_hidden_count, count, if (atLeast) "$count+" else "$count"),
                qualifier,
            )
        },
        watermark = TestStrings.resolve(UiText.res(R.string.ledger_share_watermark), qualifier),
    )

    private fun entry(
        index: Int, kind: String = "expense", cents: Long = 1250, currency: String = "CNY",
        category: String = "Food", account: String? = "Card", note: String? = null,
    ) = LedgerEntry(
        id = "id-$index", version = 1,
        data = LedgerEntryInput(kind, cents, currency, "2026-11-%02d".format(index % 28 + 1), category, account, note),
        createdAt = "2026-11-01T00:00:00Z", updatedAt = "2026-11-01T00:00:00Z",
    )

    private fun summary(
        totals: List<LedgerCurrencyTotal> = listOf(LedgerCurrencyTotal("CNY", 10000, 2500, 7500, 4)),
        categories: List<LedgerCategoryTotal> = emptyList(),
    ) = LedgerSummary("2026-11", totals, categories)

    private fun build(
        entries: List<LedgerEntry> = emptyList(), summary: LedgerSummary? = summary(),
        hasMore: Boolean = false, kind: String = "", category: String = "", qualifier: String = TestStrings.DEFAULT,
    ) = buildLedgerShareContent("November 2026", kind, category, entries, summary, hasMore, labels(qualifier))

    @Test
    fun rowsAreCappedAndHiddenCountIncludesTruncatedRows() {
        val content = build(entries = List(75) { entry(it) })
        assertEquals(LEDGER_SHARE_MAX_ROWS, content.rows.size)
        assertEquals(15, content.hiddenCount)
        assertEquals("15 more entries not shown", content.hiddenText)
        assertEquals("2026-11-01", content.rows.first().date)
        assertEquals("-12.50", content.rows.first().amount)
    }

    @Test
    fun noHiddenTextWhenEverythingFits() {
        val content = build(entries = List(60) { entry(it) })
        assertEquals(60, content.rows.size)
        assertEquals(0, content.hiddenCount)
        assertNull(content.hiddenText)
    }

    @Test
    fun unloadedPagesAreCountedFromSummaryWhenUnfiltered() {
        val total = LedgerCurrencyTotal("CNY", 0, 60000, -60000, 600)
        val content = build(entries = List(500) { entry(it) }, summary = summary(listOf(total)), hasMore = true)
        // 超出 60 行的 440 笔，加上还没加载的 100 笔。
        assertEquals(540, content.hiddenCount)
        assertEquals("540 more entries not shown", content.hiddenText)
    }

    @Test
    fun unloadedPagesWithFilterAreALowerBound() {
        val content = build(entries = List(500) { entry(it) }, hasMore = true, kind = "expense")
        assertEquals(441, content.hiddenCount)
        assertEquals("441+ more entries not shown", content.hiddenText)
        assertEquals("另有 441+ 笔未显示", build(entries = List(500) { entry(it) }, hasMore = true, kind = "expense", qualifier = TestStrings.CHINESE).hiddenText)
    }

    @Test
    fun hasMoreWithFewRowsStillReportsHidden() {
        val content = build(entries = List(3) { entry(it) }, summary = null, hasMore = true)
        assertEquals(1, content.hiddenCount)
        assertEquals("1+ more entry not shown", content.hiddenText)
    }

    @Test
    fun currencyTotalsAndCategorySubtotalsAreSortedAndCapped() {
        val categories = (1..10).map { LedgerCategoryTotal("CNY", "expense", "C$it", it * 100L, 1) } +
            LedgerCategoryTotal("CNY", "income", "Salary", 5000, 1) +
            LedgerCategoryTotal("USD", "expense", "Food", 999, 1)
        val totals = listOf(
            LedgerCurrencyTotal("CNY", 5000, 5500, -500, 11),
            LedgerCurrencyTotal("USD", 0, 999, -999, 1),
        )
        val content = build(summary = summary(totals, categories))
        assertEquals(listOf("CNY", "USD"), content.currencies.map { it.currency })
        val cny = content.currencies[0]
        assertEquals("50.00", cny.income)
        assertEquals("55.00", cny.expense)
        assertEquals("-5.00", cny.balance)
        assertTrue(cny.balanceNegative)
        assertEquals("11 entries", cny.countText)
        assertEquals(LEDGER_SHARE_MAX_CATEGORIES, cny.categories.size)
        assertEquals("Salary · Income", cny.categories.first().label)
        assertEquals("50.00", cny.categories.first().amount)
        assertEquals("C10 · Expense", cny.categories[1].label)
        assertEquals(
            listOf("50.00", "10.00", "9.00", "8.00", "7.00", "6.00", "5.00", "4.00"),
            cny.categories.map { it.amount },
        )
        val usd = content.currencies[1]
        assertEquals("1 entry", usd.countText)
        assertEquals(listOf("Food · Expense"), usd.categories.map { it.label })
    }

    @Test
    fun filterTextDescribesKindAndCategory() {
        assertEquals("Filter: All · Category: All", build().filterText)
        assertEquals("Filter: Expense · Category: Food", build(kind = "expense", category = "Food").filterText)
        assertEquals("Filter: Income · Category: All", build(kind = "income").filterText)
        assertEquals("筛选：收入 · 分类：工资", build(kind = "income", category = "工资", qualifier = TestStrings.CHINESE).filterText)
        assertEquals("心藏 MemoIsle", build(qualifier = TestStrings.CHINESE).watermark)
    }

    @Test
    fun notesNeverAppearInTheContent() {
        val secret = "private-note-text"
        val content = build(entries = listOf(entry(1, note = secret), entry(2, kind = "income", note = secret)))
        assertFalse(content.toString().contains(secret))
        assertEquals("+12.50", content.rows[1].amount)
        assertTrue(content.rows[1].income)
        assertEquals("Card", content.rows[0].account)
    }

    @Test
    fun blankAccountBecomesNull() {
        val content = build(entries = listOf(entry(1, account = "  ")))
        assertNull(content.rows.single().account)
    }

    @Test
    fun emptyMonthHasNoCardsOrRows() {
        val content = build(summary = null)
        assertTrue(content.isEmpty)
        assertEquals(0, content.hiddenCount)
        assertNull(content.hiddenText)
        assertTrue(build(summary = summary(emptyList())).isEmpty)
        assertFalse(build(entries = listOf(entry(1))).isEmpty)
    }

    @Test
    fun fileNameIsAscii() {
        val name = ledgerShareFileName("2026-11", 1_700_000_000_000)
        assertEquals("memoisle-ledger-2026-11-1700000000000.png", name)
        assertTrue(name.all { it.code in 32..126 })
        val weird = ledgerShareFileName("月份/../x", 5)
        assertEquals("memoisle-ledger-unknown-5.png", weird)
        assertNotNull(Regex("memoisle-ledger-(\\d{4}-\\d{2}|unknown)-\\d+\\.png").matchEntire(weird))
    }
}
