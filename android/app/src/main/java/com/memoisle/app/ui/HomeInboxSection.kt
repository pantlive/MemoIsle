package com.memoisle.app.ui

import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Inbox
import androidx.compose.ui.res.stringResource
import com.memoisle.app.R
import com.memoisle.app.data.Memo

internal fun LazyListScope.homeInboxSection(
    inboxMemos: List<Memo>,
    hasQuery: Boolean,
    isSaving: Boolean,
    onOpen: (Memo) -> Unit,
    onOrganize: (Memo) -> Unit,
    onArchive: (Memo) -> Unit,
) {
    if (inboxMemos.isEmpty()) {
        item {
            EmptyState(
                icon = Icons.Outlined.Inbox,
                title = if (hasQuery) stringResource(R.string.home_inbox_no_match) else stringResource(R.string.home_inbox_empty),
                message = stringResource(R.string.home_inbox_empty_hint),
            )
        }
    } else {
        items(items = inboxMemos, key = Memo::clientId) { memo ->
            InboxMemoRow(
                memo = memo,
                isSaving = isSaving,
                onOpen = { onOpen(memo) },
                onOrganize = { onOrganize(memo) },
                onArchive = { onArchive(memo) },
            )
        }
    }
}
