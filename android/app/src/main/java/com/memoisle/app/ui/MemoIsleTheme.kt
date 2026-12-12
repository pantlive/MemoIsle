package com.memoisle.app.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.memoisle.app.AppAccent
import com.memoisle.app.AppThemeMode

/**
 * 一套界面配色，按用途列出。浅色 / 深色 × 5 种主题色由 [memoIsleColors] 生成，
 * 取值对应 web/src/styles.css 里的浅色、深色和 data-accent 块；浅色青绿保持 Android 原有取值。
 */
@Immutable
data class MemoIsleColors(
    val isDark: Boolean,
    val primary: Color,
    val primaryHover: Color,
    val primarySoft: Color,
    /** 主色底上的文字和图标。浅色模式是白色，深色模式主色变亮，改用深色。 */
    val onPrimary: Color,
    val background: Color,
    val surface: Color,
    val surfaceSubtle: Color,
    val surfaceLow: Color,
    val textStrong: Color,
    val textMuted: Color,
    val border: Color,
    val warningSoft: Color,
    val warningText: Color,
    val danger: Color,
    val dangerSoft: Color,
    /** 提醒卡片这类大面积的警示底色和描边，比 [dangerSoft] 更淡。 */
    val dangerTint: Color,
    val dangerBorder: Color,
    /** 内容强调色（危险、单词等）实心底上的文字和图标。 */
    val onAccent: Color,
    val wordAccent: Color,
    val wordSoft: Color,
    val resourceAccent: Color,
    val resourceSoft: Color,
    val imageAccent: Color,
    val imageSoft: Color,
    val violetAccent: Color,
    val violetSoft: Color,
)

private data class AccentTones(val primary: Color, val hover: Color, val soft: Color, val onPrimary: Color)

private fun accentTones(accent: AppAccent, dark: Boolean): AccentTones = if (dark) {
    when (accent) {
        AppAccent.TEAL -> AccentTones(Color(0xFF70C9BB), Color(0xFF9BDFD3), Color(0xFF1B3632), Color(0xFF102622))
        AppAccent.OCEAN -> AccentTones(Color(0xFF7DB8EE), Color(0xFFA5D0F6), Color(0xFF1B2E42), Color(0xFF0E2237))
        AppAccent.AMBER -> AccentTones(Color(0xFFE8B062), Color(0xFFF2C887), Color(0xFF3A2E1A), Color(0xFF2C1B04))
        AppAccent.ROSE -> AccentTones(Color(0xFFF09AB5), Color(0xFFF7BCD0), Color(0xFF43222F), Color(0xFF3A0F20))
        AppAccent.VIOLET -> AccentTones(Color(0xFFC3A6EE), Color(0xFFD6C1F6), Color(0xFF33264A), Color(0xFF22103D))
    }
} else {
    when (accent) {
        AppAccent.TEAL -> AccentTones(Color(0xFF177A72), Color(0xFF0F625C), Color(0xFFE2F2EE), Color.White)
        AppAccent.OCEAN -> AccentTones(Color(0xFF1C68AA), Color(0xFF15538A), Color(0xFFE3EDF8), Color.White)
        AppAccent.AMBER -> AccentTones(Color(0xFF9A560B), Color(0xFF7D4508), Color(0xFFF8ECD8), Color.White)
        AppAccent.ROSE -> AccentTones(Color(0xFFB8365F), Color(0xFF962A4C), Color(0xFFF9E6EC), Color.White)
        AppAccent.VIOLET -> AccentTones(Color(0xFF7248B0), Color(0xFF5C3893), Color(0xFFEEE8F7), Color.White)
    }
}

/** 生成一套配色；主题色只替换主色那几项，其余颜色只随明暗变化。 */
fun memoIsleColors(dark: Boolean, accent: AppAccent): MemoIsleColors {
    val tones = accentTones(accent, dark)
    return if (dark) {
        MemoIsleColors(
            isDark = true,
            primary = tones.primary,
            primaryHover = tones.hover,
            primarySoft = tones.soft,
            onPrimary = tones.onPrimary,
            background = Color(0xFF0D100F),
            surface = Color(0xFF161A19),
            surfaceSubtle = Color(0xFF1C2120),
            surfaceLow = Color(0xFF121514),
            textStrong = Color(0xFFE8ECEA),
            textMuted = Color(0xFFA1AAA6),
            border = Color(0xFF2A302E),
            warningSoft = Color(0xFF3B3225),
            warningText = Color(0xFFE5BB79),
            danger = Color(0xFFF19B9F),
            dangerSoft = Color(0xFF442A30),
            dangerTint = Color(0xFF241A1C),
            dangerBorder = Color(0xFF5C3A40),
            onAccent = Color(0xFF0D100F),
            wordAccent = Color(0xFFAABCF2),
            wordSoft = Color(0xFF2B344D),
            resourceAccent = Color(0xFF70C9BB),
            resourceSoft = Color(0xFF1B3632),
            imageAccent = Color(0xFFF09AB5),
            imageSoft = Color(0xFF43222F),
            violetAccent = Color(0xFFC5ACEB),
            violetSoft = Color(0xFF372C48),
        )
    } else {
        MemoIsleColors(
            isDark = false,
            primary = tones.primary,
            primaryHover = tones.hover,
            primarySoft = tones.soft,
            onPrimary = tones.onPrimary,
            background = Color(0xFFF6F7F2),
            surface = Color(0xFFFFFFFF),
            surfaceSubtle = Color(0xFFEEF2EF),
            surfaceLow = Color(0xFFFAFBF8),
            textStrong = Color(0xFF1E2B29),
            textMuted = Color(0xFF687673),
            border = Color(0xFFDCE4E0),
            warningSoft = Color(0xFFFFF2DF),
            warningText = Color(0xFF9C5D17),
            danger = Color(0xFFB84A4A),
            dangerSoft = Color(0xFFF8E7E7),
            dangerTint = Color(0xFFFCF6F6),
            dangerBorder = Color(0xFFEBCFCF),
            onAccent = Color.White,
            wordAccent = Color(0xFF4A55A2),
            wordSoft = Color(0xFFECEEF8),
            resourceAccent = Color(0xFF177A72),
            resourceSoft = Color(0xFFE2F2EE),
            imageAccent = Color(0xFFA8476A),
            imageSoft = Color(0xFFFAEAF0),
            violetAccent = Color(0xFF5B4B8A),
            violetSoft = Color(0xFFEEEAF6),
        )
    }
}

/** 固定的浅色青绿配色，给不在 Compose 里的地方用（例如记账分享长图始终是浅色）。 */
val MemoIsleLightColors: MemoIsleColors = memoIsleColors(dark = false, accent = AppAccent.TEAL)

val LocalMemoIsleColors = staticCompositionLocalOf { MemoIsleLightColors }

// 以下名字沿用最初的浅色常量，界面代码直接引用；现在都从当前配色里取值。
val DeepTeal: Color @Composable @ReadOnlyComposable get() = LocalMemoIsleColors.current.primary
val DeepTealHover: Color @Composable @ReadOnlyComposable get() = LocalMemoIsleColors.current.primaryHover
val TealSoft: Color @Composable @ReadOnlyComposable get() = LocalMemoIsleColors.current.primarySoft
val OnPrimary: Color @Composable @ReadOnlyComposable get() = LocalMemoIsleColors.current.onPrimary
val WarmMist: Color @Composable @ReadOnlyComposable get() = LocalMemoIsleColors.current.background
val SurfaceWhite: Color @Composable @ReadOnlyComposable get() = LocalMemoIsleColors.current.surface
val SurfaceSubtle: Color @Composable @ReadOnlyComposable get() = LocalMemoIsleColors.current.surfaceSubtle
val TextStrong: Color @Composable @ReadOnlyComposable get() = LocalMemoIsleColors.current.textStrong
val TextMuted: Color @Composable @ReadOnlyComposable get() = LocalMemoIsleColors.current.textMuted
val Border: Color @Composable @ReadOnlyComposable get() = LocalMemoIsleColors.current.border
val WarmAmberSoft: Color @Composable @ReadOnlyComposable get() = LocalMemoIsleColors.current.warningSoft
val WarmAmberText: Color @Composable @ReadOnlyComposable get() = LocalMemoIsleColors.current.warningText
val DangerRed: Color @Composable @ReadOnlyComposable get() = LocalMemoIsleColors.current.danger
val DangerSoft: Color @Composable @ReadOnlyComposable get() = LocalMemoIsleColors.current.dangerSoft
val DangerTint: Color @Composable @ReadOnlyComposable get() = LocalMemoIsleColors.current.dangerTint
val DangerBorder: Color @Composable @ReadOnlyComposable get() = LocalMemoIsleColors.current.dangerBorder
val OnAccent: Color @Composable @ReadOnlyComposable get() = LocalMemoIsleColors.current.onAccent

// 四类内容各有一个强调色，列表、快捷入口和详情里用同一套，扫一眼就能分出类型。
// 内容类型的颜色不随主题色变化，只随明暗变化。
val IdeaAccent: Color @Composable @ReadOnlyComposable get() = LocalMemoIsleColors.current.warningText
val IdeaSoft: Color @Composable @ReadOnlyComposable get() = LocalMemoIsleColors.current.warningSoft
val WordAccent: Color @Composable @ReadOnlyComposable get() = LocalMemoIsleColors.current.wordAccent
val WordSoft: Color @Composable @ReadOnlyComposable get() = LocalMemoIsleColors.current.wordSoft
val ResourceAccent: Color @Composable @ReadOnlyComposable get() = LocalMemoIsleColors.current.resourceAccent
val ResourceSoft: Color @Composable @ReadOnlyComposable get() = LocalMemoIsleColors.current.resourceSoft
val ImageAccent: Color @Composable @ReadOnlyComposable get() = LocalMemoIsleColors.current.imageAccent
val ImageSoft: Color @Composable @ReadOnlyComposable get() = LocalMemoIsleColors.current.imageSoft
val VioletAccent: Color @Composable @ReadOnlyComposable get() = LocalMemoIsleColors.current.violetAccent
val VioletSoft: Color @Composable @ReadOnlyComposable get() = LocalMemoIsleColors.current.violetSoft

private fun materialColorScheme(colors: MemoIsleColors): ColorScheme = if (colors.isDark) {
    darkColorScheme(
        primary = colors.primary,
        onPrimary = colors.onPrimary,
        primaryContainer = colors.primarySoft,
        onPrimaryContainer = colors.primaryHover,
        inversePrimary = colors.primaryHover,
        secondary = colors.warningText,
        onSecondary = colors.onAccent,
        secondaryContainer = colors.primarySoft,
        onSecondaryContainer = colors.primaryHover,
        tertiary = colors.wordAccent,
        onTertiary = colors.onAccent,
        background = colors.background,
        onBackground = colors.textStrong,
        surface = colors.surface,
        onSurface = colors.textStrong,
        surfaceVariant = colors.surfaceSubtle,
        onSurfaceVariant = colors.textMuted,
        surfaceTint = colors.primary,
        surfaceContainerLowest = colors.background,
        surfaceContainerLow = colors.surfaceLow,
        surfaceContainer = colors.surface,
        surfaceContainerHigh = colors.surfaceSubtle,
        surfaceContainerHighest = colors.surfaceSubtle,
        outline = colors.border,
        outlineVariant = colors.border,
        error = colors.danger,
        onError = colors.onAccent,
        errorContainer = colors.dangerSoft,
        onErrorContainer = colors.danger,
    )
} else {
    lightColorScheme(
        primary = colors.primary,
        onPrimary = colors.onPrimary,
        primaryContainer = colors.primarySoft,
        onPrimaryContainer = colors.primaryHover,
        secondary = Color(0xFFE69A45),
        onSecondary = colors.textStrong,
        secondaryContainer = colors.primarySoft,
        onSecondaryContainer = colors.primaryHover,
        background = colors.background,
        onBackground = colors.textStrong,
        surface = colors.surface,
        onSurface = colors.textStrong,
        surfaceVariant = colors.surfaceSubtle,
        onSurfaceVariant = colors.textMuted,
        surfaceContainerLowest = colors.surface,
        surfaceContainerLow = colors.surfaceLow,
        surfaceContainer = colors.surface,
        surfaceContainerHigh = colors.surface,
        surfaceContainerHighest = colors.surfaceSubtle,
        outline = colors.border,
        outlineVariant = colors.border,
        error = colors.danger,
    )
}

// 中文为主的界面行高放宽一些，标题统一用 SemiBold。
private val MemoIsleTypography = Typography(
    headlineSmall = TextStyle(fontSize = 24.sp, lineHeight = 32.sp, fontWeight = FontWeight.SemiBold),
    titleLarge = TextStyle(fontSize = 20.sp, lineHeight = 28.sp, fontWeight = FontWeight.SemiBold),
    titleMedium = TextStyle(fontSize = 16.sp, lineHeight = 24.sp, fontWeight = FontWeight.SemiBold),
    titleSmall = TextStyle(fontSize = 14.sp, lineHeight = 20.sp, fontWeight = FontWeight.SemiBold),
    bodyLarge = TextStyle(fontSize = 16.sp, lineHeight = 25.sp),
    bodyMedium = TextStyle(fontSize = 14.sp, lineHeight = 22.sp),
    bodySmall = TextStyle(fontSize = 12.sp, lineHeight = 18.sp),
    labelLarge = TextStyle(fontSize = 14.sp, lineHeight = 20.sp, fontWeight = FontWeight.Medium),
    labelMedium = TextStyle(fontSize = 12.sp, lineHeight = 16.sp, fontWeight = FontWeight.Medium),
    labelSmall = TextStyle(fontSize = 11.sp, lineHeight = 16.sp, fontWeight = FontWeight.Medium),
)

private val MemoIsleShapes = Shapes(
    extraSmall = RoundedCornerShape(8.dp),
    small = RoundedCornerShape(10.dp),
    medium = RoundedCornerShape(14.dp),
    large = RoundedCornerShape(18.dp),
    extraLarge = RoundedCornerShape(24.dp),
)

/**
 * 应用主题。[mode] 为跟随系统时随系统深浅变化；[accent] 只替换主色。
 * 切换时只是重组，不重建 Activity。
 */
@Composable
fun MemoIsleTheme(
    mode: AppThemeMode = AppThemeMode.SYSTEM,
    accent: AppAccent = AppAccent.TEAL,
    content: @Composable () -> Unit,
) {
    val dark = mode.isDark(isSystemInDarkTheme())
    val colors = remember(dark, accent) { memoIsleColors(dark, accent) }
    val colorScheme = remember(colors) { materialColorScheme(colors) }
    CompositionLocalProvider(LocalMemoIsleColors provides colors) {
        MaterialTheme(
            colorScheme = colorScheme,
            typography = MemoIsleTypography,
            shapes = MemoIsleShapes,
        ) {
            // 没有包在 Surface 里的文字默认是黑色，深色模式下会看不清，这里统一给正文颜色。
            CompositionLocalProvider(LocalContentColor provides colors.textStrong, content = content)
        }
    }
}
