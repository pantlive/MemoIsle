package com.memoisle.app.ui

import android.text.format.DateFormat
import com.memoisle.app.data.normalizeResourceUrl
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/** 列表里的时间按当前界面语言显示，如中文「11月21日 09:30」、英文「Nov 21, 09:30」。 */
internal fun formatTime(value: String): String {
    return runCatching {
        val dateTime = Instant.parse(value).atZone(ZoneId.systemDefault())
        val locale = Locale.getDefault()
        val pattern = DateFormat.getBestDateTimePattern(locale, "MMMdHHmm")
        DateTimeFormatter.ofPattern(pattern, locale).format(dateTime)
    }.getOrDefault(value)
}

// 单引号包裹时的闭合引号：后面是路径字符的视为撇号，紧跟 HTML 属性名的除外。
private val closingSingleQuote = Regex("'(?=/?$|[^A-Za-z0-9/_~%-]|[A-Za-z_:-]+=)")

internal fun findSharedUrl(value: String): String? {
    val urlPattern = Regex("https?://[^\\s\"`<>]+", RegexOption.IGNORE_CASE)
    val match = urlPattern.find(value)
    var candidate = match?.value
    if (match != null && value.getOrNull(match.range.first - 1) == '\'') {
        val quoteEnd = closingSingleQuote.find(match.value)?.range?.first
        if (quoteEnd != null) {
            candidate = match.value.substring(0, quoteEnd)
        }
    }
    val matchedUrl = candidate?.trimEnd('.', ',', '，', '。', ')', '\'')
    return matchedUrl?.let(::normalizeResourceUrl)
        ?: value.lineSequence().mapNotNull(::normalizeResourceUrl).firstOrNull()
}

internal fun sharedTitle(value: String, url: String): String {
    return value.lineSequence()
        .map(String::trim)
        .firstOrNull { line -> line.isNotEmpty() && !line.contains(url) }
        ?.take(200)
        .orEmpty()
}
