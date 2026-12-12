package com.memoisle.app

import android.content.Context
import androidx.core.content.edit
import java.util.Locale

/** 明暗模式：跟随系统 / 浅色 / 深色。标签与 Web 端一致。 */
enum class AppThemeMode(val tag: String) {
    SYSTEM("system"),
    LIGHT("light"),
    DARK("dark"),
    ;

    /** 结合系统当前是否为深色，算出界面实际用深色还是浅色。 */
    fun isDark(systemDark: Boolean): Boolean = when (this) {
        SYSTEM -> systemDark
        LIGHT -> false
        DARK -> true
    }

    companion object {
        /** 解析保存的模式标签；空值或无法识别时跟随系统。 */
        fun fromTag(tag: String?): AppThemeMode {
            val normalized = tag?.trim()?.lowercase(Locale.ROOT).orEmpty()
            return entries.firstOrNull { it.tag == normalized } ?: SYSTEM
        }
    }
}

/** 主题色：只替换主色，明暗模式各有一组取值。标签与 Web 端一致。 */
enum class AppAccent(val tag: String) {
    TEAL("teal"),
    OCEAN("ocean"),
    AMBER("amber"),
    ROSE("rose"),
    VIOLET("violet"),
    ;

    companion object {
        /** 解析保存的主题色标签；空值或无法识别时用默认的青绿。 */
        fun fromTag(tag: String?): AppAccent {
            val normalized = tag?.trim()?.lowercase(Locale.ROOT).orEmpty()
            return entries.firstOrNull { it.tag == normalized } ?: TEAL
        }
    }
}

/** 本机保存的主题偏好；不与服务端同步。 */
data class ThemePreference(
    val mode: AppThemeMode = AppThemeMode.SYSTEM,
    val accent: AppAccent = AppAccent.TEAL,
)

/** 保存主题偏好的地方；抽出来便于在 JVM 单元测试里替换。 */
interface ThemePreferenceStore {
    fun read(key: String): String?

    fun write(key: String, value: String?)
}

private class SharedPreferencesThemeStore(context: Context) : ThemePreferenceStore {
    private val preferences = context.getSharedPreferences(ThemeController.PREFERENCES_NAME, Context.MODE_PRIVATE)

    override fun read(key: String): String? = preferences.getString(key, null)

    override fun write(key: String, value: String?) {
        preferences.edit {
            if (value.isNullOrEmpty()) remove(key) else putString(key, value)
        }
    }
}

/** 主题偏好的读写。切换主题只改 Compose 状态，不重建 Activity。 */
object ThemeController {
    const val PREFERENCES_NAME = "memoisle_theme"
    const val KEY_MODE = "mode"
    const val KEY_ACCENT = "accent"

    fun readPreference(store: ThemePreferenceStore): ThemePreference = ThemePreference(
        mode = runCatching { AppThemeMode.fromTag(store.read(KEY_MODE)) }.getOrDefault(AppThemeMode.SYSTEM),
        accent = runCatching { AppAccent.fromTag(store.read(KEY_ACCENT)) }.getOrDefault(AppAccent.TEAL),
    )

    fun writePreference(store: ThemePreferenceStore, preference: ThemePreference) {
        // 写入失败只影响下次启动，本次仍按选择切换；默认值不落盘。
        runCatching {
            store.write(KEY_MODE, preference.mode.takeIf { it != AppThemeMode.SYSTEM }?.tag)
        }
        runCatching {
            store.write(KEY_ACCENT, preference.accent.takeIf { it != AppAccent.TEAL }?.tag)
        }
    }

    fun load(context: Context): ThemePreference = readPreference(SharedPreferencesThemeStore(context))

    fun save(context: Context, preference: ThemePreference) {
        writePreference(SharedPreferencesThemeStore(context), preference)
    }
}
