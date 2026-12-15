package com.memoisle.app.ui

import android.Manifest
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.memoisle.app.R
import com.memoisle.app.data.Memo
import com.memoisle.app.data.WeeklyReminderFrequency
import com.memoisle.app.data.WeeklyReminderSettings
import com.memoisle.app.data.WeeklySummary
import com.memoisle.app.sync.WeeklyReviewReminderScheduler
import java.time.DayOfWeek
import java.time.format.TextStyle
import java.util.Locale

/**
 * 每周回顾：本周新增、复习、待整理数量，本周精选与长期未查看推荐，以及提醒设置。
 */
@Composable
internal fun WeeklyReviewDialog(
    summary: WeeklySummary?,
    isLoading: Boolean,
    error: UiText?,
    reminder: WeeklyReminderSettings,
    onReload: () -> Unit,
    onOpenMemo: (Memo) -> Unit,
    onOpenInbox: () -> Unit,
    onSaveReminder: (WeeklyReminderSettings) -> Unit,
    onDismiss: () -> Unit,
) {
    var editingReminder by remember { mutableStateOf(false) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.weekly_title), fontWeight = FontWeight.SemiBold) },
        text = {
            LazyColumn(
                modifier = Modifier.heightIn(max = 500.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                when {
                    summary == null && isLoading -> item {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            CircularProgressIndicator(color = DeepTeal, strokeWidth = 2.dp)
                            Text(stringResource(R.string.weekly_loading), color = TextMuted)
                        }
                    }
                    summary == null -> item {
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text(
                                error?.asString() ?: stringResource(R.string.weekly_unavailable),
                                color = DangerRed,
                            )
                            OutlinedButton(onClick = onReload) { Text(stringResource(R.string.weekly_reload)) }
                        }
                    }
                    else -> weeklySummaryItems(summary, onOpenMemo, onOpenInbox)
                }
                item {
                    HorizontalDivider(color = Border)
                    ReminderSummaryRow(reminder = reminder, onEdit = { editingReminder = true })
                }
            }
        },
        confirmButton = {
            Button(
                onClick = onDismiss,
                colors = ButtonDefaults.buttonColors(containerColor = DeepTeal),
            ) { Text(stringResource(R.string.weekly_done)) }
        },
        dismissButton = {
            TextButton(onClick = onReload, enabled = !isLoading) { Text(stringResource(R.string.weekly_reload)) }
        },
        containerColor = SurfaceWhite,
        shape = RoundedCornerShape(14.dp),
    )
    if (editingReminder) {
        WeeklyReminderSettingsDialog(
            initial = reminder,
            onDismiss = { editingReminder = false },
            onSave = { settings ->
                onSaveReminder(settings)
                editingReminder = false
            },
        )
    }
}

private fun androidx.compose.foundation.lazy.LazyListScope.weeklySummaryItems(
    summary: WeeklySummary,
    onOpenMemo: (Memo) -> Unit,
    onOpenInbox: () -> Unit,
) {
    item {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
            WeeklyStat(stringResource(R.string.weekly_stat_created), summary.createdTotal, Modifier.weight(1f))
            WeeklyStat(stringResource(R.string.weekly_stat_reviewed), summary.reviewedWords, Modifier.weight(1f))
            WeeklyStat(
                stringResource(R.string.weekly_stat_inbox),
                summary.inboxRemaining,
                Modifier.weight(1f).clickable(enabled = summary.inboxRemaining > 0, onClick = onOpenInbox),
            )
        }
    }
    item {
        Text(
            stringResource(R.string.weekly_opened_resources, summary.openedResources),
            color = TextMuted,
            fontSize = 13.sp,
        )
    }
    if (summary.topTags.isNotEmpty()) {
        item {
            Text(
                stringResource(
                    R.string.weekly_top_tags,
                    summary.topTags.joinToString(" · ") { (tag, count) -> "$tag ×$count" },
                ),
                color = TextMuted,
                fontSize = 13.sp,
            )
        }
    }
    if (summary.highlights.isNotEmpty()) {
        item { WeeklySectionTitle(stringResource(R.string.weekly_highlights)) }
        items(summary.highlights, key = { "highlight-${it.clientId}" }) { memo ->
            WeeklyMemoLine(memo, onOpenMemo)
        }
    }
    item { WeeklySectionTitle(stringResource(R.string.weekly_stale_title, summary.staleDays)) }
    if (summary.staleRecommendations.isEmpty()) {
        item { Text(stringResource(R.string.weekly_stale_empty), color = TextMuted, fontSize = 13.sp) }
    } else {
        items(summary.staleRecommendations, key = { "stale-${it.clientId}" }) { memo ->
            WeeklyMemoLine(memo, onOpenMemo)
        }
    }
}

@Composable
private fun WeeklyStat(label: String, value: Int, modifier: Modifier = Modifier) {
    Column(
        modifier = modifier.padding(vertical = 4.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text("$value", fontSize = 22.sp, fontWeight = FontWeight.SemiBold, color = DeepTeal)
        Text(label, fontSize = 12.sp, color = TextMuted)
    }
}

@Composable
private fun WeeklySectionTitle(text: String) {
    Text(text, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 6.dp))
}

@Composable
private fun WeeklyMemoLine(memo: Memo, onOpenMemo: (Memo) -> Unit) {
    Text(
        memo.title.ifBlank { memo.body },
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        color = TextStrong,
        modifier = Modifier
            .fillMaxWidth()
            .clickable { onOpenMemo(memo) }
            .padding(vertical = 4.dp),
    )
}

@Composable
private fun ReminderSummaryRow(reminder: WeeklyReminderSettings, onEdit: () -> Unit) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth().padding(top = 6.dp),
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(stringResource(R.string.weekly_reminder_title), fontWeight = FontWeight.SemiBold)
            Text(
                if (reminder.enabled) reminderDescription(reminder) else stringResource(R.string.weekly_reminder_off),
                color = TextMuted,
                fontSize = 13.sp,
            )
        }
        TextButton(onClick = onEdit) { Text(stringResource(R.string.weekly_reminder_edit)) }
    }
}

@Composable
private fun reminderDescription(reminder: WeeklyReminderSettings): String {
    val day = reminder.dayOfWeek.getDisplayName(TextStyle.FULL, Locale.getDefault())
    val time = "%02d:%02d".format(Locale.ROOT, reminder.hour, reminder.minute)
    return when (reminder.frequency) {
        WeeklyReminderFrequency.WEEKLY -> stringResource(R.string.weekly_reminder_desc_weekly, day, time)
        WeeklyReminderFrequency.BIWEEKLY -> stringResource(R.string.weekly_reminder_desc_biweekly, day, time)
    }
}

/** 提醒设置：开关、星期几、时刻（小时与 15 分钟步进）和频率。 */
@Composable
private fun WeeklyReminderSettingsDialog(
    initial: WeeklyReminderSettings,
    onDismiss: () -> Unit,
    onSave: (WeeklyReminderSettings) -> Unit,
) {
    val context = LocalContext.current
    var settings by remember { mutableStateOf(initial) }
    var permissionDenied by remember {
        mutableStateOf(initial.enabled && !WeeklyReviewReminderScheduler.canPostNotifications(context))
    }
    val permissionLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        permissionDenied = !granted
    }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.weekly_reminder_title)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(stringResource(R.string.weekly_reminder_enable), modifier = Modifier.weight(1f))
                    Switch(
                        checked = settings.enabled,
                        onCheckedChange = { enabled ->
                            settings = settings.copy(enabled = enabled)
                            if (enabled && !WeeklyReviewReminderScheduler.canPostNotifications(context)) {
                                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                                    permissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                                } else {
                                    permissionDenied = true
                                }
                            }
                        },
                        colors = SwitchDefaults.colors(checkedTrackColor = DeepTeal),
                    )
                }
                if (settings.enabled && permissionDenied) {
                    Text(stringResource(R.string.weekly_reminder_permission_denied), color = DangerRed, fontSize = 12.sp)
                }
                Text(stringResource(R.string.weekly_reminder_day), color = TextMuted, fontSize = 13.sp)
                LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    items(DayOfWeek.entries.toList()) { day ->
                        FilterChip(
                            selected = settings.dayOfWeek == day,
                            onClick = { settings = settings.copy(dayOfWeek = day) },
                            label = { Text(day.getDisplayName(TextStyle.SHORT, Locale.getDefault())) },
                            enabled = settings.enabled,
                            colors = FilterChipDefaults.filterChipColors(selectedContainerColor = TealSoft),
                        )
                    }
                }
                Text(stringResource(R.string.weekly_reminder_time), color = TextMuted, fontSize = 13.sp)
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    OutlinedButton(
                        onClick = { settings = settings.copy(hour = (settings.hour + 23) % 24) },
                        enabled = settings.enabled,
                    ) { Text("−1h") }
                    Text(
                        "%02d:%02d".format(Locale.ROOT, settings.hour, settings.minute),
                        fontWeight = FontWeight.SemiBold,
                        fontSize = 18.sp,
                    )
                    OutlinedButton(
                        onClick = { settings = settings.copy(hour = (settings.hour + 1) % 24) },
                        enabled = settings.enabled,
                    ) { Text("+1h") }
                    OutlinedButton(
                        onClick = { settings = settings.copy(minute = (settings.minute / 15 * 15 + 15) % 60) },
                        enabled = settings.enabled,
                    ) { Text("+15m") }
                }
                Text(stringResource(R.string.weekly_reminder_frequency), color = TextMuted, fontSize = 13.sp)
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    WeeklyReminderFrequency.entries.forEach { frequency ->
                        FilterChip(
                            selected = settings.frequency == frequency,
                            onClick = { settings = settings.copy(frequency = frequency) },
                            label = {
                                Text(
                                    when (frequency) {
                                        WeeklyReminderFrequency.WEEKLY -> stringResource(R.string.weekly_reminder_every_week)
                                        WeeklyReminderFrequency.BIWEEKLY -> stringResource(R.string.weekly_reminder_every_two_weeks)
                                    },
                                )
                            },
                            enabled = settings.enabled,
                            colors = FilterChipDefaults.filterChipColors(selectedContainerColor = TealSoft),
                        )
                    }
                }
            }
        },
        confirmButton = {
            Button(
                onClick = { onSave(settings.normalized()) },
                colors = ButtonDefaults.buttonColors(containerColor = DeepTeal),
            ) { Text(stringResource(R.string.weekly_reminder_save)) }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.sync_panel_close)) }
        },
        containerColor = SurfaceWhite,
        shape = RoundedCornerShape(14.dp),
    )
}
