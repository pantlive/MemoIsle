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

// 一眼可辨的闭合单引号：后面不是路径字符，或紧跟 HTML 属性名。
private val closingSingleQuote = Regex("'(?=/?$|[^A-Za-z0-9/_~%-]|[A-Za-z_:-]+=)")

// 紧挨着前文的下一个链接；写在路径或参数里的网址（如 ?u=https://）不算。
private val nextUrl = Regex("(?<![=/?&#:])https?://", RegexOption.IGNORE_CASE)

// 链接由单引号包裹时，在闭合引号处截断，同时尽量保留路径里的撇号。
private fun cutAtClosingQuote(candidate: String): String {
    var quoted = candidate
    // 后面还粘着另一个链接时，只在它之前找闭合引号。
    val next = nextUrl.find(candidate, 1)?.range?.first
    if (next != null && '\'' in candidate.substring(0, next)) {
        quoted = candidate.substring(0, next)
        // 末尾的引号是下一个链接的开引号；只有这一个引号时它才是闭合引号。
        if (quoted.indexOf('\'') < quoted.length - 1 && quoted.endsWith('\'')) {
            quoted = quoted.dropLast(1)
        }
    }
    // 引号后面直接跟英文时无法按字符区分，取最后一个单引号。
    val end = closingSingleQuote.find(quoted)?.range?.first ?: quoted.lastIndexOf('\'')
    return if (end < 0) quoted else quoted.substring(0, end)
}

internal fun findSharedUrl(value: String): String? {
    val urlPattern = Regex("https?://[^\\s\"`<>]+", RegexOption.IGNORE_CASE)
    val match = urlPattern.find(value)
    val candidate = match?.let {
        if (value.getOrNull(it.range.first - 1) == '\'') cutAtClosingQuote(it.value) else it.value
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
