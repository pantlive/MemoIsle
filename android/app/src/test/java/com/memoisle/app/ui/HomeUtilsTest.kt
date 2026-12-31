package com.memoisle.app.ui

import org.junit.Assert.assertEquals
import org.junit.Test

class HomeUtilsTest {
    @Test
    fun findSharedUrlStopsAtQuotesAroundTheLink() {
        val cases = listOf(
            "<a href='https://example.com/a' title='说明'>",
            "<a href='https://example.com/a'title='说明'>",
            "<a href='https://example.com/a'/>",
            "<a href=\"https://example.com/a\">链接</a>",
            "看'https://example.com/a'很好",
            "'https://example.com/a'",
            "https://example.com/a'",
        )
        cases.forEach { text ->
            assertEquals(text, "https://example.com/a", findSharedUrl(text))
        }
    }

    @Test
    fun findSharedUrlTakesOnlyTheFirstLinkFromGluedText() {
        val cases = listOf(
            "'https://example.com/a'and'https://example.com/b'",
            "'https://example.com/a'and https://example.com/b",
            "'https://example.com/a'andhttps://example.com/b",
            "'https://example.com/a'https://example.com/b",
            "'https://example.com/a''https://example.com/b'",
            "'https://example.com/a','https://example.com/b'",
            "'https://example.com/a'and more",
        )
        cases.forEach { text ->
            assertEquals(text, "https://example.com/a", findSharedUrl(text))
        }
        val kept = listOf(
            "'https://example.com/it's-here'and'https://example.com/b'" to
                "https://example.com/it's-here",
            "'https://example.com/it's-here'and" to
                "https://example.com/it's-here",
            "'https://example.com/r?u=https://example.com/b'" to
                "https://example.com/r?u=https://example.com/b",
        )
        kept.forEach { (text, url) -> assertEquals(text, url, findSharedUrl(text)) }
    }

    @Test
    fun findSharedUrlKeepsApostropheInsidePath() {
        assertEquals("https://example.com/it's-here", findSharedUrl("https://example.com/it's-here"))
        assertEquals("https://example.com/it's-here", findSharedUrl("'https://example.com/it's-here'"))
    }
}
