package com.memoisle.app.data

/** 分享图里最多画的流水行数，超出的在底部提示「另有 N 笔未显示」。 */
const val LEDGER_SHARE_MAX_ROWS = 60

/** 每个币种最多列出的分类小计条数。 */
const val LEDGER_SHARE_MAX_CATEGORIES = 8

/**
 * 分享图里的文案，已经按当前界面语言解析好；数据层不依赖 Android 资源，方便 JVM 测试。
 * [hidden] 的第二个参数为 true 表示数量只是下限（还有没加载的分页），文案应写成「N+」。
 */
data class LedgerShareLabels(
    val income: String,
    val expense: String,
    val balance: String,
    val kindAll: String,
    val categoryAll: String,
    val monthEntries: (Int) -> String,
    val categoryFilter: (String) -> String,
    val filter: (String) -> String,
    val hidden: (count: Int, atLeast: Boolean) -> String,
    val watermark: String,
)

data class LedgerShareCurrency(
    val currency: String,
    val countText: String,
    val income: String,
    val expense: String,
    val balance: String,
    val balanceNegative: Boolean,
    val categories: List<LedgerShareCategory>,
)

data class LedgerShareCategory(val label: String, val amount: String)

data class LedgerShareRow(
    val date: String,
    val category: String,
    val account: String?,
    /** 带正负号的金额，不含币种。 */
    val amount: String,
    val currency: String,
    val income: Boolean,
)

/** 分享长图的全部内容；不含备注，避免把私人说明带出去。 */
data class LedgerShareContent(
    val monthTitle: String,
    val filterText: String,
    val incomeLabel: String,
    val expenseLabel: String,
    val balanceLabel: String,
    val currencies: List<LedgerShareCurrency>,
    val rows: List<LedgerShareRow>,
    val hiddenCount: Int,
    val hiddenText: String?,
    val watermark: String,
) {
    val isEmpty: Boolean get() = currencies.isEmpty() && rows.isEmpty()
}

fun buildLedgerShareContent(
    monthTitle: String,
    kind: String,
    category: String,
    entries: List<LedgerEntry>,
    summary: LedgerSummary?,
    hasMore: Boolean,
    labels: LedgerShareLabels,
): LedgerShareContent {
    val kindLabel = when (kind) {
        "income" -> labels.income
        "expense" -> labels.expense
        else -> labels.kindAll
    }
    val categoryText = category.trim().ifBlank { null }
    val filterParts = listOf(kindLabel, labels.categoryFilter(categoryText ?: labels.categoryAll))
    val filterText = labels.filter(filterParts.joinToString(" · "))

    val currencies = summary?.totals.orEmpty().map { total ->
        val categories = summary?.categories.orEmpty()
            .filter { it.currency == total.currency }
            .sortedWith(compareByDescending<LedgerCategoryTotal> { it.amountCents }.thenBy { it.category })
            .take(LEDGER_SHARE_MAX_CATEGORIES)
            .map { row ->
                val rowKind = if (row.kind == "income") labels.income else labels.expense
                LedgerShareCategory("${row.category} · $rowKind", formatCents(row.amountCents))
            }
        LedgerShareCurrency(
            currency = total.currency,
            countText = labels.monthEntries(total.entryCount),
            income = formatCents(total.incomeCents),
            expense = formatCents(total.expenseCents),
            balance = formatCents(total.balanceCents),
            balanceNegative = total.balanceCents < 0,
            categories = categories,
        )
    }

    val rows = entries.take(LEDGER_SHARE_MAX_ROWS).map { entry ->
        LedgerShareRow(
            date = entry.data.occurredOn,
            category = entry.data.category.trim(),
            account = entry.data.account?.trim()?.takeIf { it.isNotBlank() },
            amount = formatLedgerSigned(entry.data.kind, entry.data.amountCents),
            currency = entry.data.currency,
            income = entry.data.kind == "income",
        )
    }

    // 超出 60 行的部分一定未显示；还有没加载的分页时再加上它们。
    // 没有筛选时可以用月度汇总的笔数算准，有筛选时只知道至少还有一笔。
    val truncated = (entries.size - LEDGER_SHARE_MAX_ROWS).coerceAtLeast(0)
    val unfiltered = kind.isBlank() && categoryText == null
    val exactUnloaded = hasMore && unfiltered && summary != null
    val unloaded = when {
        !hasMore -> 0
        exactUnloaded -> (summary.totals.sumOf { it.entryCount } - entries.size).coerceAtLeast(1)
        else -> 1
    }
    val hidden = truncated + unloaded
    return LedgerShareContent(
        monthTitle = monthTitle,
        filterText = filterText,
        incomeLabel = labels.income,
        expenseLabel = labels.expense,
        balanceLabel = labels.balance,
        currencies = currencies,
        rows = rows,
        hiddenCount = hidden,
        hiddenText = if (hidden > 0) labels.hidden(hidden, hasMore && !exactUnloaded) else null,
        watermark = labels.watermark,
    )
}

/** 文件名只用 ASCII：`memoisle-ledger-<yyyy-MM>-<毫秒时间戳>.png`。 */
fun ledgerShareFileName(month: String, epochMillis: Long): String {
    val safeMonth = if (Regex("\\d{4}-\\d{2}").matches(month)) month else "unknown"
    return "memoisle-ledger-$safeMonth-$epochMillis.png"
}
