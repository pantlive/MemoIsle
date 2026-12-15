package com.memoisle.app.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CloudDone
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.CloudUpload
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Sync
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.memoisle.app.R
import com.memoisle.app.data.FailedUpload
import com.memoisle.app.data.Memo
import com.memoisle.app.data.SyncOverallState
import com.memoisle.app.data.SyncStatusSummary
import com.memoisle.app.data.selectedClientIds
import com.memoisle.app.data.syncFailureLabel
import com.memoisle.app.data.syncOverallStateLabel
import com.memoisle.app.data.uploadKindLabel

/** 顶栏同步入口：图标反映总体状态，角标是尚未同步的条数，点开状态面板。 */
@Composable
internal fun SyncStatusAction(summary: SyncStatusSummary, onClick: () -> Unit) {
    val state = summary.state
    val label = syncOverallStateLabel(state).asString()
    IconButton(onClick = onClick) {
        BadgedBox(
            badge = {
                if (summary.badgeCount > 0) {
                    Badge(
                        containerColor = if (summary.needsAttention) DangerRed else WarmAmberText,
                        contentColor = OnAccent,
                    ) {
                        Text(if (summary.badgeCount > 99) "99+" else "${summary.badgeCount}")
                    }
                }
            },
        ) {
            if (state == SyncOverallState.SYNCING) {
                CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp, color = DeepTeal)
            } else {
                Icon(
                    imageVector = when (state) {
                        SyncOverallState.SYNCED -> Icons.Outlined.CloudDone
                        SyncOverallState.PENDING -> Icons.Outlined.CloudUpload
                        SyncOverallState.FAILED -> Icons.Outlined.CloudOff
                        SyncOverallState.CONFLICT -> Icons.Outlined.ErrorOutline
                        SyncOverallState.SYNCING -> Icons.Outlined.Sync
                    },
                    contentDescription = stringResource(R.string.sync_status_cd, label),
                    tint = if (summary.needsAttention) DangerRed else TextStrong,
                )
            }
        }
    }
}

/**
 * 同步状态面板：总体状态、最近成功时间、各类数量，以及失败上传任务的集中管理。
 *
 * 失败任务可以勾选后批量重试或取消；原图、录音已经丢失的任务只能取消。
 */
@Composable
internal fun SyncStatusDialog(
    summary: SyncStatusSummary,
    failedUploads: List<FailedUpload>,
    conflicts: List<Memo>,
    isCancelling: Boolean,
    onSyncNow: () -> Unit,
    onRetry: (List<String>?) -> Unit,
    onCancel: (List<String>) -> Unit,
    onOpenConflict: (Memo) -> Unit,
    onDismiss: () -> Unit,
) {
    var selected by remember { mutableStateOf(emptySet<String>()) }
    var confirmCancel by remember { mutableStateOf<List<String>?>(null) }
    val busy = summary.isSyncing || isCancelling
    val selectedIds = failedUploads.selectedClientIds(selected)
    val retryableSelected = failedUploads.filter { it.memo.clientId in selectedIds && it.canRetry }
        .map { it.memo.clientId }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.sync_panel_title), fontWeight = FontWeight.SemiBold) },
        text = {
            LazyColumn(
                modifier = Modifier.heightIn(max = 460.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                item {
                    Text(
                        syncOverallStateLabel(summary.state).asString(),
                        fontWeight = FontWeight.SemiBold,
                        color = if (summary.needsAttention) DangerRed else DeepTeal,
                    )
                }
                item {
                    Text(
                        summary.lastSuccessAt?.let { stringResource(R.string.sync_panel_last_success, formatTime(it)) }
                            ?: stringResource(R.string.sync_panel_never_synced),
                        color = TextMuted,
                        fontSize = 13.sp,
                    )
                }
                summary.lastErrorCode?.let { code ->
                    item {
                        Text(
                            stringResource(R.string.sync_panel_last_error, syncFailureLabel(code).asString()),
                            color = DangerRed,
                            fontSize = 13.sp,
                        )
                    }
                }
                item {
                    Text(
                        stringResource(
                            R.string.sync_panel_counts,
                            summary.pendingCount,
                            summary.failedCount,
                            summary.conflictCount,
                        ),
                        color = TextStrong,
                        fontSize = 13.sp,
                    )
                }
                if (conflicts.isNotEmpty()) {
                    item {
                        HorizontalDivider(color = Border)
                        Text(
                            stringResource(R.string.sync_panel_conflicts),
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.padding(top = 6.dp),
                        )
                    }
                    items(conflicts, key = { "conflict-${it.clientId}" }) { memo ->
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                memo.title.ifBlank { memo.body },
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                            TextButton(onClick = { onOpenConflict(memo) }) {
                                Text(stringResource(R.string.sync_panel_resolve_conflict))
                            }
                        }
                    }
                }
                if (failedUploads.isNotEmpty()) {
                    item {
                        HorizontalDivider(color = Border)
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier.fillMaxWidth().padding(top = 6.dp),
                        ) {
                            Text(
                                stringResource(R.string.sync_panel_failed_uploads),
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier.weight(1f),
                            )
                            val allSelected = selectedIds.size == failedUploads.size
                            TextButton(
                                onClick = {
                                    selected = if (allSelected) emptySet() else failedUploads.map { it.memo.clientId }.toSet()
                                },
                            ) {
                                Text(
                                    if (allSelected) {
                                        stringResource(R.string.sync_panel_select_none)
                                    } else {
                                        stringResource(R.string.sync_panel_select_all)
                                    },
                                )
                            }
                        }
                    }
                    items(failedUploads, key = { "failed-${it.memo.clientId}" }) { upload ->
                        FailedUploadRow(
                            upload = upload,
                            checked = upload.memo.clientId in selected,
                            enabled = !busy,
                            onCheckedChange = { checked ->
                                selected = if (checked) selected + upload.memo.clientId else selected - upload.memo.clientId
                            },
                            onRetry = { onRetry(listOf(upload.memo.clientId)) },
                            onCancel = { confirmCancel = listOf(upload.memo.clientId) },
                        )
                    }
                    if (selectedIds.isNotEmpty()) {
                        item {
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                OutlinedButton(
                                    onClick = { onRetry(retryableSelected) },
                                    enabled = !busy && retryableSelected.isNotEmpty(),
                                ) {
                                    Text(pluralStringResource(R.plurals.sync_panel_retry_selected, retryableSelected.size, retryableSelected.size))
                                }
                                OutlinedButton(
                                    onClick = { confirmCancel = selectedIds },
                                    enabled = !busy,
                                ) {
                                    Text(pluralStringResource(R.plurals.sync_panel_cancel_selected, selectedIds.size, selectedIds.size))
                                }
                            }
                        }
                    }
                }
            }
        },
        confirmButton = {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (summary.failedCount > 0) {
                    TextButton(onClick = { onRetry(null) }, enabled = !busy) {
                        Text(stringResource(R.string.sync_panel_retry_all))
                    }
                }
                Button(
                    onClick = onSyncNow,
                    enabled = !busy,
                    colors = ButtonDefaults.buttonColors(containerColor = DeepTeal),
                ) {
                    Text(
                        if (summary.isSyncing) {
                            stringResource(R.string.home_syncing)
                        } else {
                            stringResource(R.string.sync_panel_sync_now)
                        },
                    )
                }
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.sync_panel_close)) }
        },
        containerColor = SurfaceWhite,
        shape = RoundedCornerShape(14.dp),
    )

    confirmCancel?.let { ids ->
        AlertDialog(
            onDismissRequest = { confirmCancel = null },
            title = { Text(stringResource(R.string.sync_cancel_confirm_title)) },
            text = { Text(pluralStringResource(R.plurals.sync_cancel_confirm_text, ids.size, ids.size)) },
            confirmButton = {
                Button(
                    onClick = {
                        onCancel(ids)
                        selected = selected - ids.toSet()
                        confirmCancel = null
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = DangerRed),
                ) {
                    Text(stringResource(R.string.sync_cancel_confirm_action))
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmCancel = null }) { Text(stringResource(R.string.sync_cancel_keep)) }
            },
            containerColor = SurfaceWhite,
            shape = RoundedCornerShape(14.dp),
        )
    }
}

@Composable
private fun FailedUploadRow(
    upload: FailedUpload,
    checked: Boolean,
    enabled: Boolean,
    onCheckedChange: (Boolean) -> Unit,
    onRetry: () -> Unit,
    onCancel: () -> Unit,
) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Checkbox(
            checked = checked,
            onCheckedChange = onCheckedChange,
            enabled = enabled,
            colors = CheckboxDefaults.colors(checkedColor = DeepTeal),
        )
        Column(modifier = Modifier.weight(1f)) {
            Text(
                upload.memo.title.ifBlank { upload.memo.body }.ifBlank { uploadKindLabel(upload.kind).asString() },
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                fontWeight = FontWeight.Medium,
            )
            Text(
                stringResource(
                    R.string.sync_failed_row_detail,
                    uploadKindLabel(upload.kind).asString(),
                    syncFailureLabel(upload.reasonCode).asString(),
                ),
                color = TextMuted,
                fontSize = 12.sp,
            )
        }
        if (upload.canRetry) {
            TextButton(onClick = onRetry, enabled = enabled) { Text(stringResource(R.string.sync_failed_retry)) }
        }
        TextButton(onClick = onCancel, enabled = enabled) {
            Text(stringResource(R.string.sync_failed_cancel), color = DangerRed)
        }
    }
}
