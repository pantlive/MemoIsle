package com.memoisle.app.ui

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.StickyNote2
import androidx.compose.material.icons.filled.CollectionsBookmark
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.outlined.AccountBalanceWallet
import androidx.compose.material.icons.outlined.Autorenew
import androidx.compose.material.icons.outlined.CollectionsBookmark
import androidx.compose.material.icons.outlined.Home
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.memoisle.app.R

@Composable
internal fun MemoBottomNavigation(
    showAllMemos: Boolean,
    showReview: Boolean,
    showTrash: Boolean,
    showInbox: Boolean,
    onShowHome: () -> Unit,
    onShowLibrary: () -> Unit,
    onShowReview: () -> Unit,
    vaultReminderCount: Int,
    onShowVault: () -> Unit,
    onShowLedger: () -> Unit,
    onShowForget: () -> Unit,
) {
    val homeSelected = !showAllMemos && !showReview && !showTrash && !showInbox
    val librarySelected = showAllMemos && !showReview && !showTrash && !showInbox
    NavigationBar(containerColor = SurfaceWhite, tonalElevation = 0.dp) {
        NavigationBarItem(
            selected = homeSelected,
            onClick = onShowHome,
            icon = { Icon(if (homeSelected) Icons.Filled.Home else Icons.Outlined.Home, contentDescription = null) },
            label = { Text(stringResource(R.string.home_nav_home)) },
            colors = memoNavigationColors(),
        )
        NavigationBarItem(
            selected = librarySelected,
            onClick = onShowLibrary,
            icon = {
                Icon(
                    if (librarySelected) Icons.Filled.CollectionsBookmark else Icons.Outlined.CollectionsBookmark,
                    contentDescription = null,
                )
            },
            label = { Text(stringResource(R.string.home_title_library)) },
            colors = memoNavigationColors(),
        )
        NavigationBarItem(
            selected = showReview,
            onClick = onShowReview,
            icon = { Icon(Icons.Outlined.Autorenew, contentDescription = null) },
            label = { Text(stringResource(R.string.home_nav_review)) },
            colors = memoNavigationColors(),
        )
        NavigationBarItem(
            selected = false,
            onClick = onShowLedger,
            icon = { Icon(Icons.Outlined.AccountBalanceWallet, contentDescription = null) },
            label = { Text(stringResource(R.string.ledger_title)) },
            colors = memoNavigationColors(),
        )
        NavigationBarItem(
            selected = false,
            onClick = onShowForget,
            icon = { Icon(Icons.AutoMirrored.Outlined.StickyNote2, contentDescription = null) },
            label = { Text(stringResource(R.string.home_nav_forget)) },
            colors = memoNavigationColors(),
        )
        NavigationBarItem(
            selected = false,
            onClick = onShowVault,
            icon = {
                // 角标是上次解锁时需要处理的提醒数，锁定后仍然显示。
                BadgedBox(badge = { if (vaultReminderCount > 0) Badge { Text("$vaultReminderCount") } }) {
                    Icon(Icons.Outlined.Lock, contentDescription = null)
                }
            },
            label = { Text(stringResource(R.string.home_nav_vault)) },
            colors = memoNavigationColors(),
        )
    }
}

@Composable
internal fun memoNavigationColors() = NavigationBarItemDefaults.colors(
    selectedIconColor = DeepTealHover,
    selectedTextColor = DeepTealHover,
    unselectedIconColor = TextMuted,
    unselectedTextColor = TextMuted,
    indicatorColor = TealSoft,
    disabledIconColor = TextMuted.copy(alpha = 0.42f),
    disabledTextColor = TextMuted.copy(alpha = 0.42f),
)
