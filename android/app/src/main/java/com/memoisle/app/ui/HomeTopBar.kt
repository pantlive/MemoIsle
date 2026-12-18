package com.memoisle.app.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Logout
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.DateRange
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.DirectionsCar
import androidx.compose.material.icons.outlined.FileDownload
import androidx.compose.material.icons.outlined.Inbox
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.Palette
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.SwapHoriz
import androidx.compose.material.icons.outlined.CloudDownload
import androidx.compose.material.icons.outlined.SystemUpdate
import androidx.compose.material.icons.outlined.Translate
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.memoisle.app.R
import com.memoisle.app.data.SyncStatusSummary

/** 顶栏右侧：收件箱（带待整理数）、同步，以及收纳回收站、检查更新、自动更新、导出和退出的菜单。 */
@Composable
internal fun TopBarActions(
    inboxCount: Int,
    relayUnreadCount: Int,
    vehicleReminderCount: Int,
    showInboxAction: Boolean,
    showTrashAction: Boolean,
    isRefreshing: Boolean,
    isSaving: Boolean,
    isExporting: Boolean,
    isCheckingUpdate: Boolean,
    syncSummary: SyncStatusSummary,
    onShowSyncStatus: () -> Unit,
    onShowWeeklyReview: () -> Unit,
    onShowInbox: () -> Unit,
    onShowTrash: () -> Unit,
    onShowRelay: () -> Unit,
    onShowVehicle: () -> Unit,
    onCheckUpdate: () -> Unit,
    autoUpdateEnabled: Boolean,
    onAutoUpdateChange: (Boolean) -> Unit,
    onShowLanguage: () -> Unit,
    onShowTheme: () -> Unit,
    onExport: () -> Unit,
    onLogout: () -> Unit,
) {
    if (showInboxAction) {
        IconButton(onClick = onShowInbox) {
            BadgedBox(
                badge = {
                    if (inboxCount > 0) {
                        Badge(containerColor = WarmAmberText, contentColor = OnAccent) { Text(if (inboxCount > 99) "99+" else "$inboxCount") }
                    }
                },
            ) {
                Icon(
                    Icons.Outlined.Inbox,
                    contentDescription = pluralStringResource(R.plurals.home_inbox_cd, inboxCount, inboxCount),
                )
            }
        }
    }
    if (vehicleReminderCount > 0) {
        IconButton(onClick = onShowVehicle) {
            BadgedBox(
                badge = { Badge { Text(vehicleReminderCount.toString()) } },
            ) {
                Icon(
                    Icons.Outlined.DirectionsCar,
                    contentDescription = stringResource(R.string.vehicle_reminder_cd, vehicleReminderCount),
                )
            }
        }
    }
    RelayTopBarAction(relayUnreadCount, onShowRelay)
    SyncStatusAction(summary = syncSummary, onClick = onShowSyncStatus)
    var menuOpen by remember { mutableStateOf(false) }
    Box {
        IconButton(onClick = { menuOpen = true }) {
            if (isExporting) {
                CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp, color = DeepTeal)
            } else {
                Icon(Icons.Outlined.MoreVert, contentDescription = stringResource(R.string.home_more_actions))
            }
        }
        DropdownMenu(
            expanded = menuOpen,
            onDismissRequest = { menuOpen = false },
            containerColor = SurfaceWhite,
            shape = RoundedCornerShape(14.dp),
        ) {
            if (showTrashAction) {
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.home_title_trash)) },
                    leadingIcon = { Icon(Icons.Outlined.DeleteOutline, contentDescription = null) },
                    onClick = {
                        menuOpen = false
                        onShowTrash()
                    },
                )
            }
            DropdownMenuItem(
                text = { Text(stringResource(R.string.vehicle_title)) },
                leadingIcon = { Icon(Icons.Outlined.DirectionsCar, contentDescription = null) },
                onClick = {
                    menuOpen = false
                    onShowVehicle()
                },
            )
            DropdownMenuItem(
                text = { Text(stringResource(R.string.weekly_title)) },
                leadingIcon = { Icon(Icons.Outlined.DateRange, contentDescription = null) },
                onClick = {
                    menuOpen = false
                    onShowWeeklyReview()
                },
            )
            DropdownMenuItem(
                text = { Text(stringResource(R.string.language_menu)) },
                leadingIcon = { Icon(Icons.Outlined.Translate, contentDescription = null) },
                onClick = {
                    menuOpen = false
                    onShowLanguage()
                },
            )
            DropdownMenuItem(
                text = { Text(stringResource(R.string.theme_menu)) },
                leadingIcon = { Icon(Icons.Outlined.Palette, contentDescription = null) },
                onClick = {
                    menuOpen = false
                    onShowTheme()
                },
            )
            DropdownMenuItem(
                text = { Text(if (isCheckingUpdate) stringResource(R.string.home_checking) else stringResource(R.string.home_check_update)) },
                leadingIcon = { Icon(Icons.Outlined.SystemUpdate, contentDescription = null) },
                enabled = !isCheckingUpdate,
                onClick = {
                    menuOpen = false
                    onCheckUpdate()
                },
            )
            DropdownMenuItem(
                text = { Text(stringResource(R.string.home_auto_update)) },
                leadingIcon = { Icon(Icons.Outlined.CloudDownload, contentDescription = null) },
                trailingIcon = {
                    Switch(
                        checked = autoUpdateEnabled,
                        onCheckedChange = null,
                        colors = SwitchDefaults.colors(checkedTrackColor = DeepTeal),
                    )
                },
                onClick = { onAutoUpdateChange(!autoUpdateEnabled) },
            )
            DropdownMenuItem(
                text = { Text(if (isExporting) stringResource(R.string.home_exporting) else stringResource(R.string.home_export)) },
                leadingIcon = { Icon(Icons.Outlined.FileDownload, contentDescription = null) },
                enabled = !isRefreshing && !isSaving && !isExporting,
                onClick = {
                    menuOpen = false
                    onExport()
                },
            )
            HorizontalDivider(color = Border)
            DropdownMenuItem(
                text = { Text(stringResource(R.string.home_logout)) },
                leadingIcon = { Icon(Icons.AutoMirrored.Outlined.Logout, contentDescription = null) },
                onClick = {
                    menuOpen = false
                    onLogout()
                },
            )
        }
    }
}

@Composable
internal fun RelayTopBarAction(unreadCount: Int, onClick: () -> Unit) {
    IconButton(onClick = onClick) {
        BadgedBox(
            badge = {
                if (unreadCount > 0) {
                    Badge(containerColor = WarmAmberText, contentColor = OnAccent) { Text(if (unreadCount > 99) "99+" else "$unreadCount") }
                }
            },
        ) {
            Icon(
                Icons.Outlined.SwapHoriz,
                contentDescription = if (unreadCount > 0) {
                    pluralStringResource(R.plurals.relay_unread_cd, unreadCount, unreadCount)
                } else {
                    stringResource(R.string.home_relay_cd)
                },
            )
        }
    }
}

@Composable
internal fun MemoSearchField(
    value: String,
    onValueChange: (String) -> Unit,
    onClear: () -> Unit,
) {
    OutlinedTextField(
        value = value,
        onValueChange = onValueChange,
        modifier = Modifier.fillMaxWidth(),
        singleLine = true,
        placeholder = { Text(stringResource(R.string.home_search_placeholder)) },
        leadingIcon = { Icon(Icons.Outlined.Search, contentDescription = null, tint = TextMuted) },
        trailingIcon = if (value.isNotEmpty()) {
            {
                IconButton(onClick = onClear) {
                    Icon(Icons.Outlined.Close, contentDescription = stringResource(R.string.home_clear_search))
                }
            }
        } else {
            null
        },
        shape = RoundedCornerShape(14.dp),
        colors = OutlinedTextFieldDefaults.colors(
            unfocusedContainerColor = SurfaceWhite,
            focusedContainerColor = SurfaceWhite,
            unfocusedBorderColor = Border,
            focusedBorderColor = DeepTeal,
        ),
    )
}
