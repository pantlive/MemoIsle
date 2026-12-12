package com.memoisle.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ThemeControllerTest {
    private class MemoryStore : ThemePreferenceStore {
        val values = mutableMapOf<String, String>()

        override fun read(key: String): String? = values[key]

        override fun write(key: String, value: String?) {
            if (value == null) values.remove(key) else values[key] = value
        }
    }

    private class BrokenStore : ThemePreferenceStore {
        override fun read(key: String): String? = throw IllegalStateException("denied")

        override fun write(key: String, value: String?) = throw IllegalStateException("denied")
    }

    @Test
    fun parsesModeTags() {
        assertEquals(AppThemeMode.SYSTEM, AppThemeMode.fromTag(null))
        assertEquals(AppThemeMode.SYSTEM, AppThemeMode.fromTag(""))
        assertEquals(AppThemeMode.SYSTEM, AppThemeMode.fromTag("system"))
        assertEquals(AppThemeMode.LIGHT, AppThemeMode.fromTag("light"))
        assertEquals(AppThemeMode.DARK, AppThemeMode.fromTag(" DARK "))
        assertEquals(AppThemeMode.SYSTEM, AppThemeMode.fromTag("neon"))
    }

    @Test
    fun parsesAccentTags() {
        assertEquals(AppAccent.TEAL, AppAccent.fromTag(null))
        assertEquals(AppAccent.TEAL, AppAccent.fromTag(""))
        assertEquals(AppAccent.OCEAN, AppAccent.fromTag("ocean"))
        assertEquals(AppAccent.AMBER, AppAccent.fromTag("Amber"))
        assertEquals(AppAccent.ROSE, AppAccent.fromTag("rose"))
        assertEquals(AppAccent.VIOLET, AppAccent.fromTag("violet"))
        assertEquals(AppAccent.TEAL, AppAccent.fromTag("neon"))
    }

    @Test
    fun resolvesDarkMode() {
        assertTrue(AppThemeMode.SYSTEM.isDark(systemDark = true))
        assertFalse(AppThemeMode.SYSTEM.isDark(systemDark = false))
        assertFalse(AppThemeMode.LIGHT.isDark(systemDark = true))
        assertTrue(AppThemeMode.DARK.isDark(systemDark = false))
    }

    @Test
    fun readsAndWritesPreference() {
        val store = MemoryStore()
        assertEquals(ThemePreference(), ThemeController.readPreference(store))

        ThemeController.writePreference(store, ThemePreference(AppThemeMode.DARK, AppAccent.ROSE))
        assertEquals("dark", store.values[ThemeController.KEY_MODE])
        assertEquals("rose", store.values[ThemeController.KEY_ACCENT])
        assertEquals(ThemePreference(AppThemeMode.DARK, AppAccent.ROSE), ThemeController.readPreference(store))

        // 回到默认值时清掉保存的值。
        ThemeController.writePreference(store, ThemePreference())
        assertNull(store.values[ThemeController.KEY_MODE])
        assertNull(store.values[ThemeController.KEY_ACCENT])
        assertEquals(ThemePreference(), ThemeController.readPreference(store))
    }

    @Test
    fun unknownStoredValuesFallBackToDefaults() {
        val store = MemoryStore()
        store.values[ThemeController.KEY_MODE] = "sepia"
        store.values[ThemeController.KEY_ACCENT] = "neon"
        assertEquals(ThemePreference(), ThemeController.readPreference(store))
    }

    @Test
    fun brokenStorageFallsBackToDefaults() {
        val store = BrokenStore()
        assertEquals(ThemePreference(), ThemeController.readPreference(store))
        // 写入失败不抛出。
        ThemeController.writePreference(store, ThemePreference(AppThemeMode.LIGHT, AppAccent.OCEAN))
    }
}
