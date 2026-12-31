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
    fun findSharedUrlKeepsApostropheInsidePath() {
        assertEquals("https://example.com/it's-here", findSharedUrl("https://example.com/it's-here"))
        assertEquals("https://example.com/it's-here", findSharedUrl("'https://example.com/it's-here'"))
    }
}
