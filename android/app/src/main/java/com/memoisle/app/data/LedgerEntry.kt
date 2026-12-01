package com.memoisle.app.data

import java.net.URLEncoder
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.YearMonth
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale
import org.json.JSONArray
import org.json.JSONObject
import com.memoisle.app.R
import com.memoisle.app.ui.UiText

const val LEDGER_MAX_AMOUNT_CENTS = 100_000_000_000L
const val LEDGER_TAG_MAX_LENGTH = 20
const val LEDGER_MAX_TAGS = 10
/** 预置分类（字符串资源 id）：按当前界面语言显示，分类是自由文本，选中后按显示的文字保存。 */
val ledgerExpenseCategories = listOf(
    R.string.ledger_category_food,
    R.string.ledger_category_transport,
    R.string.ledger_category_shopping,
    R.string.ledger_category_subscription,
    R.string.ledger_category_housing,
    R.string.ledger_category_entertainment,
    R.string.ledger_category_medical,
    R.string.common_other,
)
val ledgerIncomeCategories = listOf(R.string.ledger_category_salary, R.string.common_other)

/** 记账金额统一用 Long 保存分，不经浮点数换算。 */
data class LedgerEntryInput(
    val kind: String = "expense",
    val amountCents: Long,
    val currency: String = "CNY",
    val occurredOn: String,
    val category: String,
    val account: String? = null,
    val note: String? = null,
    val tags: List<String> = emptyList(),
) {
    fun toJson(): JSONObject {
        val tagList = JSONArray()
        tags.forEach { tagList.put(it) }
        return JSONObject()
            .put("kind", kind).put("amount_cents", amountCents)
            .put("currency", currency).put("occurred_on", occurredOn)
            .put("category", category).put("account", account ?: JSONObject.NULL)
            .put("note", note ?: JSONObject.NULL)
            .put("tags", tagList)
    }

    companion object {
        fun fromJson(json: JSONObject): LedgerEntryInput = LedgerEntryInput(
            kind = json.getString("kind"), amountCents = json.getLong("amount_cents"),
            currency = json.getString("currency"), occurredOn = json.getString("occurred_on"),
            category = json.getString("category"),
            account = if (json.isNull("account")) null else json.getString("account"),
            note = if (json.isNull("note")) null else json.getString("note"),
            tags = tagsFromJson(json),
        )
    }
}

/** 旧响应没有 tags 时按空列表处理，避免新客户端读旧数据失败。 */
private fun tagsFromJson(json: JSONObject): List<String> {
    if (!json.has("tags") || json.isNull("tags")) return emptyList()
    val array = json.optJSONArray("tags") ?: return emptyList()
    return List(array.length()) { index -> array.optString(index) }.filter { it.isNotBlank() }
}

data class LedgerEntry(
    val id: String,
    val version: Int,
    val data: LedgerEntryInput,
    val createdAt: String,
    val updatedAt: String,
) {
    fun toJson(): JSONObject = data.toJson().put("id", id).put("version", version)
        .put("created_at", createdAt).put("updated_at", updatedAt)

    companion object {
        fun fromJson(json: JSONObject): LedgerEntry = LedgerEntry(
            id = json.getString("id"), version = json.getInt("version"),
            data = LedgerEntryInput.fromJson(json),
            createdAt = json.getString("created_at"), updatedAt = json.getString("updated_at"),
        )
    }
}

/**
 * 图片识别出的草稿，尚未写入。
 * parsedBy 为 "vision"（本地视觉模型）、"llm"（OCR 后的本地文本模型）或 "rule"（规则）。
 */
data class LedgerImageDraft(val data: LedgerEntryInput, val parsedBy: String) {
    companion object {
        fun fromJson(json: JSONObject): LedgerImageDraft = LedgerImageDraft(
            data = LedgerEntryInput.fromJson(json),
            parsedBy = json.getString("parsed_by"),
        )
    }
}

/** 一句话记下的一笔；parsedBy 为 "llm"（服务端配置的本地大模型）或 "rule"（固定规则）。 */
data class LedgerQuickResult(val entry: LedgerEntry, val parsedBy: String) {
    val byLocalModel: Boolean get() = parsedBy == "llm"

    companion object {
        fun fromJson(json: JSONObject): LedgerQuickResult = LedgerQuickResult(
            entry = LedgerEntry.fromJson(json),
            // 旧版服务端不返回 parsed_by，按规则识别处理。
            parsedBy = if (json.isNull("parsed_by")) "rule" else json.getString("parsed_by"),
        )
    }
}

data class LedgerCurrencyTotal(
    val currency: String, val incomeCents: Long, val expenseCents: Long,
    val balanceCents: Long, val entryCount: Int,
) {
    companion object {
        fun fromJson(json: JSONObject): LedgerCurrencyTotal = LedgerCurrencyTotal(
            json.getString("currency"), json.getLong("income_cents"),
            json.getLong("expense_cents"), json.getLong("balance_cents"), json.getInt("entry_count"),
        )
    }
}

/** 某一天、某一币种的收入、支出和结余。date 为 YYYY-MM-DD。 */
data class LedgerDailyTotal(
    val date: String,
    val currency: String,
    val incomeCents: Long,
    val expenseCents: Long,
    val balanceCents: Long,
    val entryCount: Int,
) {
    companion object {
        fun fromJson(json: JSONObject): LedgerDailyTotal = LedgerDailyTotal(
            json.getString("date"), json.getString("currency"), json.getLong("income_cents"),
            json.getLong("expense_cents"), json.getLong("balance_cents"), json.getInt("entry_count"),
        )

        fun listFromJson(rows: JSONArray): List<LedgerDailyTotal> =
            List(rows.length()) { index -> fromJson(rows.getJSONObject(index)) }
    }
}

/** 已按日期倒序的相邻流水。只合并相邻的同一天，不重新排序。 */
data class LedgerDateGroup(val date: String, val entries: List<LedgerEntry>)

data class LedgerCategoryTotal(
    val currency: String, val kind: String, val category: String,
    val amountCents: Long, val entryCount: Int,
)

/** 一个标签跨月份的使用情况和各币种收支。日期为 YYYY-MM-DD。 */
data class LedgerTagUsage(
    val tag: String,
    val entryCount: Int,
    val firstOn: String,
    val lastOn: String,
    val totals: List<LedgerCurrencyTotal>,
) {
    companion object {
        fun fromJson(json: JSONObject): LedgerTagUsage {
            val totals = json.getJSONArray("totals")
            return LedgerTagUsage(
                json.getString("tag"), json.getInt("entry_count"),
                json.getString("first_on"), json.getString("last_on"),
                List(totals.length()) { index -> LedgerCurrencyTotal.fromJson(totals.getJSONObject(index)) },
            )
        }
    }
}

data class LedgerCategoryUsage(val kind: String, val category: String, val entryCount: Int) {
    companion object {
        fun fromJson(json: JSONObject): LedgerCategoryUsage = LedgerCategoryUsage(
            json.getString("kind"), json.getString("category"), json.getInt("entry_count"),
        )
    }
}

data class LedgerSummary(
    val month: String,
    val totals: List<LedgerCurrencyTotal>,
    val categories: List<LedgerCategoryTotal>,
) {
    companion object {
        fun fromJson(json: JSONObject): LedgerSummary {
            val totals = json.getJSONArray("totals")
            val categories = json.getJSONArray("categories")
            return LedgerSummary(
                month = json.getString("month"),
                totals = List(totals.length()) { index ->
                    LedgerCurrencyTotal.fromJson(totals.getJSONObject(index))
                },
                categories = List(categories.length()) { index ->
                    val row = categories.getJSONObject(index)
                    LedgerCategoryTotal(row.getString("currency"), row.getString("kind"),
                        row.getString("category"), row.getLong("amount_cents"), row.getInt("entry_count"))
                },
            )
        }
    }
}

/** 与 Web 使用同一套输入规则，允许千分位、货币符号和全角数字。 */
fun parseAmountToCents(input: String): Long? {
    val normalized = input.map { char ->
        when (char) {
            in '０'..'９' -> '0' + (char - '０')
            '．' -> '.'
            else -> char
        }
    }.filterNot { it.isWhitespace() || it in ",，¥￥$" }.joinToString("")
    val text = if (normalized.startsWith('.')) "0$normalized" else normalized
    val match = Regex("^(\\d{1,9}|1000000000)(?:\\.(\\d{0,2}))?$").matchEntire(text) ?: return null
    val whole = match.groupValues[1].toLong()
    val fraction = match.groupValues[2].padEnd(2, '0').toLong()
    return (whole * 100 + fraction).takeIf { it in 1..LEDGER_MAX_AMOUNT_CENTS }
}

fun formatCents(cents: Long): String {
    val absolute = kotlin.math.abs(cents)
    val whole = (absolute / 100).toString().reversed().chunked(3).joinToString(",").reversed()
    return "${if (cents < 0) "-" else ""}$whole.${(absolute % 100).toString().padStart(2, '0')}"
}

fun centsToAmountInput(cents: Long): String {
    val absolute = kotlin.math.abs(cents)
    val fraction = absolute % 100
    return if (fraction == 0L) (absolute / 100).toString()
    else "${absolute / 100}.${fraction.toString().padStart(2, '0')}"
}

fun formatLedgerMoney(cents: Long, currency: String): String = "$currency ${formatCents(cents)}"

/** 列表金额：按收支带正负号，不重复写币种。 */
fun formatLedgerSigned(kind: String, cents: Long): String {
    val amount = formatCents(kotlin.math.abs(cents))
    return if (kind == "income") "+$amount" else "-$amount"
}

/** 流水副标题：日期 · 账户 · 标签 · 备注，空值跳过，换行压成空格。 */
fun ledgerEntrySubtitle(data: LedgerEntryInput): String {
    val tagText = data.tags.map { it.trim() }.filter { it.isNotBlank() }
        .takeIf { it.isNotEmpty() }?.joinToString(" ") { "#$it" }
    return listOfNotNull(
        data.occurredOn.takeIf { it.isNotBlank() },
        data.account?.trim()?.takeIf { it.isNotBlank() },
        tagText,
        data.note?.replace(Regex("\\s+"), " ")?.trim()?.takeIf { it.isNotBlank() },
    ).joinToString(" · ")
}

/**
 * 把输入拆成标签。逗号、顿号和空白都是分隔符。
 * 去掉首尾空白和开头的 #，丢掉空标签，并按输入顺序去重。
 */
fun parseLedgerTags(input: String): List<String> {
    if (input.isBlank()) return emptyList()
    val seen = LinkedHashSet<String>()
    for (part in input.split(Regex("[,，、\\s]+"))) {
        var text = part.trim()
        while (text.startsWith("#")) text = text.removePrefix("#").trim()
        if (text.isNotEmpty()) seen.add(text)
    }
    return seen.toList()
}

/** 编辑框回填：用顿号接上，再解析一次得到原来的列表。 */
fun formatLedgerTags(tags: List<String>): String = tags.joinToString("、")

fun ledgerKindLabel(kind: String): Int = if (kind == "income") R.string.ledger_kind_income else R.string.ledger_kind_expense
fun currentLedgerMonth(): String = YearMonth.now().toString()
fun shiftLedgerMonth(month: String, delta: Long): String = YearMonth.parse(month).plusMonths(delta).toString()

/** 客户端先校验，服务端仍负责最终校验与账号隔离。 */
fun ledgerValidationError(data: LedgerEntryInput): UiText? {
    if (data.kind !in listOf("income", "expense")) return UiText.res(R.string.ledger_error_kind)
    if (data.amountCents !in 1..LEDGER_MAX_AMOUNT_CENTS) return UiText.res(R.string.ledger_error_amount)
    if (!Regex("[A-Z]{3}").matches(data.currency)) return UiText.res(R.string.ledger_error_currency)
    val date = runCatching { LocalDate.parse(data.occurredOn) }.getOrNull()
    if (date == null || date.year !in 1900..2100) return UiText.res(R.string.ledger_error_date)
    if (data.category.isBlank() || data.category.codePointCount(0, data.category.length) > 30) {
        return UiText.res(R.string.ledger_error_category)
    }
    if ((data.account?.codePointCount(0, data.account.length) ?: 0) > 30) return UiText.res(R.string.ledger_error_account)
    if ((data.note?.codePointCount(0, data.note.length) ?: 0) > 500) return UiText.res(R.string.ledger_error_note)
    if (data.tags.size > LEDGER_MAX_TAGS) return UiText.res(R.string.ledger_error_tags_count)
    if (data.tags.any { it.codePointCount(0, it.length) > LEDGER_TAG_MAX_LENGTH }) {
        return UiText.res(R.string.ledger_error_tag_length)
    }
    return null
}

fun normalizeLedgerCurrency(currency: String): String = currency.trim().uppercase(Locale.ROOT)

/** 列表接口查询串。有关键词或标签时不限月份，由服务端跨月查询。 */
fun ledgerEntriesQuery(
    month: String,
    kind: String = "",
    category: String = "",
    query: String = "",
    offset: Int = 0,
    limit: Int = 500,
    tag: String = "",
): String {
    val params = linkedMapOf<String, String>()
    if (query.isBlank() && tag.isBlank()) params["month"] = month
    params["limit"] = limit.toString()
    params["offset"] = offset.toString()
    if (kind.isNotBlank()) params["kind"] = kind
    if (category.isNotBlank()) params["category"] = category
    if (tag.isNotBlank()) params["tag"] = tag
    if (query.isNotBlank()) params["q"] = query
    return params.entries.joinToString("&") { (key, value) ->
        "$key=${URLEncoder.encode(value, "UTF-8")}"
    }
}

/** 筛选合计接口查询串。有关键词或标签时不限月份；不带分页参数。 */
fun ledgerTotalsQuery(
    month: String,
    kind: String = "",
    category: String = "",
    query: String = "",
    tag: String = "",
): String {
    val params = linkedMapOf<String, String>()
    if (query.isBlank() && tag.isBlank()) params["month"] = month
    if (kind.isNotBlank()) params["kind"] = kind
    if (category.isNotBlank()) params["category"] = category
    if (tag.isNotBlank()) params["tag"] = tag
    if (query.isNotBlank()) params["q"] = query
    return params.entries.joinToString("&") { (key, value) ->
        "$key=${URLEncoder.encode(value, "UTF-8")}"
    }
}

/** 每日统计接口查询串。有关键词或标签时不限月份；不带分页参数。 */
fun ledgerDailyQuery(
    month: String,
    kind: String = "",
    category: String = "",
    query: String = "",
    tag: String = "",
): String {
    val params = linkedMapOf<String, String>()
    if (query.isBlank() && tag.isBlank()) params["month"] = month
    if (kind.isNotBlank()) params["kind"] = kind
    if (category.isNotBlank()) params["category"] = category
    if (tag.isNotBlank()) params["tag"] = tag
    if (query.isNotBlank()) params["q"] = query
    return params.entries.joinToString("&") { (key, value) ->
        "$key=${URLEncoder.encode(value, "UTF-8")}"
    }
}

/** 把已按日期倒序的流水分组。加载更多后同一天仍只有一组。 */
fun groupLedgerEntriesByDate(entries: List<LedgerEntry>): List<LedgerDateGroup> {
    if (entries.isEmpty()) return emptyList()
    val groups = mutableListOf<LedgerDateGroup>()
    val bucket = mutableListOf<LedgerEntry>()
    var current = entries.first().data.occurredOn
    for (entry in entries) {
        if (entry.data.occurredOn != current) {
            groups += LedgerDateGroup(current, bucket.toList())
            bucket.clear()
            current = entry.data.occurredOn
        }
        bucket += entry
    }
    groups += LedgerDateGroup(current, bucket.toList())
    return groups
}

/**
 * 日期标题跟随界面语言：中文「11月26日 周四」，英文「Thu, Nov 26」。
 * 中文星期写死，避免不同 JDK 把 EEE 格式化成「星期四」。
 */
fun formatLedgerDayHeader(isoDate: String, locale: Locale): String {
    val date = runCatching { LocalDate.parse(isoDate) }.getOrNull() ?: return isoDate
    if (locale.language.equals("zh", ignoreCase = true)) {
        val weekday = when (date.dayOfWeek) {
            DayOfWeek.MONDAY -> "周一"
            DayOfWeek.TUESDAY -> "周二"
            DayOfWeek.WEDNESDAY -> "周三"
            DayOfWeek.THURSDAY -> "周四"
            DayOfWeek.FRIDAY -> "周五"
            DayOfWeek.SATURDAY -> "周六"
            DayOfWeek.SUNDAY -> "周日"
        }
        return "${date.monthValue}月${date.dayOfMonth}日 $weekday"
    }
    return date.format(DateTimeFormatter.ofPattern("EEE, MMM d", locale))
}

/**
 * 记账列表里每个日期标题的 LazyColumn 下标。
 * 前面的项必须和 LedgerScreen 的 LazyColumn 顺序一致：
 * 一句话、月份、加载中、提示、错误、月度卡片、标签统计、每日统计、搜索、搜索范围、标签范围、筛选、筛选合计、空状态。
 */
fun ledgerDayHeaderIndexes(
    loading: Boolean,
    hasMessage: Boolean,
    hasError: Boolean,
    summaryCount: Int,
    hasDaily: Boolean,
    hasSearchScope: Boolean,
    hasFilteredTotals: Boolean,
    showEmpty: Boolean,
    groups: List<LedgerDateGroup>,
    hasTagStats: Boolean = false,
    hasTagScope: Boolean = false,
): Map<String, Int> {
    var index = 2
    if (loading) index += 1
    if (hasMessage) index += 1
    if (hasError) index += 1
    index += summaryCount
    if (hasTagStats) index += 1
    if (hasDaily) index += 1
    index += 1
    if (hasSearchScope) index += 1
    if (hasTagScope) index += 1
    index += 1
    if (hasFilteredTotals) index += 1
    if (showEmpty) index += 1
    val indexes = LinkedHashMap<String, Int>(groups.size)
    for (group in groups) {
        indexes[group.date] = index
        index += 1 + group.entries.size
    }
    return indexes
}

/** 同一天连成一张卡：首条圆上角、末条圆下角，只有一条则四角都圆，中间不圆。 */
data class LedgerEntryCardCorners(val topRadius: Int, val bottomRadius: Int)

fun ledgerEntryCardCorners(isFirst: Boolean, isLast: Boolean, radius: Int = 16) = LedgerEntryCardCorners(
    topRadius = if (isFirst) radius else 0,
    bottomRadius = if (isLast) radius else 0,
)

/** DatePicker 给出的是 UTC 零点毫秒，按本地时区转日期会差一天。 */
fun ledgerUtcMillisToIsoDate(millis: Long): String =
    Instant.ofEpochMilli(millis).atZone(ZoneOffset.UTC).toLocalDate().toString()

fun ledgerIsoDateToUtcMillis(isoDate: String): Long? = runCatching {
    LocalDate.parse(isoDate).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()
}.getOrNull()
