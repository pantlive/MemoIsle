package com.memoisle.app.ui

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import com.memoisle.app.AppAccent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ThemePaletteTest {
    private val combinations = listOf(false, true).flatMap { dark -> AppAccent.entries.map { dark to it } }

    /** WCAG 对比度。 */
    private fun contrast(a: Color, b: Color): Float {
        val high = maxOf(a.luminance(), b.luminance())
        val low = minOf(a.luminance(), b.luminance())
        return (high + 0.05f) / (low + 0.05f)
    }

    @Test
    fun everyCombinationHasDistinctPrimary() {
        val primaries = combinations.map { (dark, accent) -> memoIsleColors(dark, accent).primary }
        assertEquals(10, primaries.size)
        assertEquals(primaries.size, primaries.toSet().size)
    }

    @Test
    fun accentOnlyChangesPrimaryTones() {
        listOf(false, true).forEach { dark ->
            val base = memoIsleColors(dark, AppAccent.TEAL)
            AppAccent.entries.forEach { accent ->
                val colors = memoIsleColors(dark, accent)
                assertEquals(base.background, colors.background)
                assertEquals(base.textStrong, colors.textStrong)
                assertEquals(base.resourceAccent, colors.resourceAccent)
            }
        }
    }

    @Test
    fun darkPaletteIsDarkAndReadable() {
        AppAccent.entries.forEach { accent ->
            val colors = memoIsleColors(dark = true, accent = accent)
            assertTrue(colors.isDark)
            assertTrue(colors.background.luminance() < colors.textStrong.luminance())
            assertTrue(colors.surface.luminance() < colors.textMuted.luminance())
        }
        assertFalse(memoIsleColors(dark = false, accent = AppAccent.TEAL).isDark)
    }

    @Test
    fun textAndPrimaryContrastInEveryCombination() {
        combinations.forEach { (dark, accent) ->
            val colors = memoIsleColors(dark, accent)
            val label = "dark=$dark accent=$accent"
            assertTrue("正文 $label", contrast(colors.textStrong, colors.surface) >= 7f)
            assertTrue("弱文字 $label", contrast(colors.textMuted, colors.surface) >= 4.5f)
            assertTrue("主色按钮文字 $label", contrast(colors.onPrimary, colors.primary) >= 4.5f)
            assertTrue("主色文字 $label", contrast(colors.primary, colors.surface) >= 4.5f)
            assertTrue("危险按钮文字 $label", contrast(colors.onAccent, colors.danger) >= 4.5f)
        }
    }

    @Test
    fun lightTealMatchesOriginalPalette() {
        val colors = memoIsleColors(dark = false, accent = AppAccent.TEAL)
        assertEquals(Color(0xFF177A72), colors.primary)
        assertEquals(Color(0xFF0F625C), colors.primaryHover)
        assertEquals(Color(0xFFE2F2EE), colors.primarySoft)
        assertEquals(Color.White, colors.onPrimary)
        assertEquals(Color(0xFFF6F7F2), colors.background)
        assertEquals(Color(0xFFFFFFFF), colors.surface)
        assertEquals(Color(0xFF1E2B29), colors.textStrong)
        assertEquals(Color(0xFF687673), colors.textMuted)
        assertEquals(Color(0xFFDCE4E0), colors.border)
        assertEquals(colors, MemoIsleLightColors)
    }
}
