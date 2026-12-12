package com.memoisle.app.ui

import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.RadioButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.memoisle.app.AppAccent
import com.memoisle.app.AppThemeMode
import com.memoisle.app.R
import com.memoisle.app.ThemePreference

@StringRes
private fun themeModeLabel(mode: AppThemeMode): Int = when (mode) {
    AppThemeMode.SYSTEM -> R.string.theme_mode_system
    AppThemeMode.LIGHT -> R.string.theme_mode_light
    AppThemeMode.DARK -> R.string.theme_mode_dark
}

@StringRes
private fun accentLabel(accent: AppAccent): Int = when (accent) {
    AppAccent.TEAL -> R.string.theme_accent_teal
    AppAccent.OCEAN -> R.string.theme_accent_ocean
    AppAccent.AMBER -> R.string.theme_accent_amber
    AppAccent.ROSE -> R.string.theme_accent_rose
    AppAccent.VIOLET -> R.string.theme_accent_violet
}

/** 主题设置：上面是明暗模式单选，下面一行是主题色色块。选中后立即生效。 */
@Composable
fun ThemeDialog(
    current: ThemePreference,
    onSelect: (ThemePreference) -> Unit,
    onDismiss: () -> Unit,
) {
    val dark = LocalMemoIsleColors.current.isDark
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = SurfaceWhite,
        title = { Text(stringResource(R.string.theme_dialog_title)) },
        text = {
            Column {
                Text(
                    stringResource(R.string.theme_mode_title),
                    style = MaterialTheme.typography.labelLarge,
                    color = TextMuted,
                )
                Column(Modifier.selectableGroup()) {
                    AppThemeMode.entries.forEach { mode ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .selectable(
                                    selected = mode == current.mode,
                                    onClick = { onSelect(current.copy(mode = mode)) },
                                    role = Role.RadioButton,
                                )
                                .padding(vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            RadioButton(
                                selected = mode == current.mode,
                                onClick = null,
                                colors = RadioButtonDefaults.colors(selectedColor = DeepTeal),
                            )
                            Text(stringResource(themeModeLabel(mode)), modifier = Modifier.padding(start = 12.dp))
                        }
                    }
                }
                Text(
                    stringResource(R.string.theme_accent_title),
                    style = MaterialTheme.typography.labelLarge,
                    color = TextMuted,
                    modifier = Modifier.padding(top = 12.dp, bottom = 8.dp),
                )
                Row(
                    modifier = Modifier.fillMaxWidth().selectableGroup(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    AppAccent.entries.forEach { accent ->
                        // 色块显示该主题色在当前明暗模式下的主色，所见即所得。
                        val tones = memoIsleColors(dark, accent)
                        val selected = accent == current.accent
                        Column(
                            modifier = Modifier
                                .clip(MaterialTheme.shapes.small)
                                .selectable(
                                    selected = selected,
                                    onClick = { onSelect(current.copy(accent = accent)) },
                                    role = Role.RadioButton,
                                )
                                .padding(4.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(40.dp)
                                    .border(2.dp, if (selected) TextStrong else Border, CircleShape)
                                    .padding(4.dp)
                                    .background(tones.primary, CircleShape),
                                contentAlignment = Alignment.Center,
                            ) {
                                if (selected) {
                                    Icon(
                                        Icons.Outlined.Check,
                                        contentDescription = null,
                                        tint = tones.onPrimary,
                                        modifier = Modifier.size(18.dp),
                                    )
                                }
                            }
                            Text(
                                stringResource(accentLabel(accent)),
                                style = MaterialTheme.typography.labelSmall,
                                color = if (selected) TextStrong else TextMuted,
                                textAlign = TextAlign.Center,
                                maxLines = 1,
                                modifier = Modifier.padding(top = 4.dp),
                            )
                        }
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.common_close)) }
        },
    )
}
