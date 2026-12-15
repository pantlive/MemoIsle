package com.memoisle.app.ui

import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.ui.res.stringResource
import com.memoisle.app.R
import com.memoisle.app.data.Memo

internal fun LazyListScope.homeTrashSection(
    trashMemos: List<Memo>,
    hasQuery: Boolean,
    isSaving: Boolean,
    onRestore: (Memo) -> Unit,
    onPermanentDelete: (Memo) -> Unit,
) {
    if (trashMemos.isEmpty()) {
        item {
            EmptyState(
                icon = Icons.Outlined.DeleteOutline,
                title = if (hasQuery) stringResource(R.string.home_trash_no_match) else stringResource(R.string.home_trash_empty),
                message = stringResource(R.string.home_trash_empty_hint),
            )
        }
    } else {
        items(items = trashMemos, key = Memo::clientId) { memo ->
            TrashMemoRow(
                memo = memo,
                isSaving = isSaving,
                onRestore = { onRestore(memo) },
                onPermanentDelete = { onPermanentDelete(memo) },
            )
        }
    }
}
