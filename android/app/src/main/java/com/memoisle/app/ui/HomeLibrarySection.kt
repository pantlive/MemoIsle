package com.memoisle.app.ui

import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import com.memoisle.app.R
import com.memoisle.app.data.Memo
import com.memoisle.app.data.TYPE_IDEA
import com.memoisle.app.data.TYPE_IMAGE
import com.memoisle.app.data.TYPE_RESOURCE
import com.memoisle.app.data.TYPE_WORD

internal fun LazyListScope.homeLibrarySection(
    showAllMemos: Boolean,
    libraryTypeFilter: String,
    onLibraryTypeFilterChange: (String) -> Unit,
    activeType: String,
    normalizedSearchQuery: String,
    visibleMemos: List<Memo>,
    onOpenMemo: (Memo) -> Unit,
    imageThumbnail: (Memo) -> ByteArray?,
    isImageLoading: (Memo) -> Boolean,
    onRequestThumbnail: (Memo) -> Unit,
) {
    if (showAllMemos) {
        item {
            LibraryTypeFilter(
                selected = libraryTypeFilter,
                onSelect = { value ->
                    onLibraryTypeFilterChange(value)
                },
            )
        }
    }
    item {
        SectionHeader(
            title = when {
                normalizedSearchQuery.isNotEmpty() -> stringResource(R.string.home_section_search)
                showAllMemos -> stringResource(R.string.home_section_all)
                activeType == TYPE_RESOURCE -> stringResource(R.string.kind_resource)
                activeType == TYPE_WORD -> stringResource(R.string.kind_word)
                activeType == TYPE_IMAGE -> stringResource(R.string.kind_image)
                else -> stringResource(R.string.home_section_recent_ideas)
            },
            trailing = when {
                normalizedSearchQuery.isNotEmpty() ->
                    pluralStringResource(R.plurals.home_count_items, visibleMemos.size, visibleMemos.size)
                showAllMemos && libraryTypeFilter == TYPE_IMAGE ->
                    pluralStringResource(R.plurals.home_count_images, visibleMemos.size, visibleMemos.size)
                showAllMemos ->
                    pluralStringResource(R.plurals.home_count_items, visibleMemos.size, visibleMemos.size)
                activeType == TYPE_IDEA ->
                    pluralStringResource(R.plurals.home_count_ideas, visibleMemos.size, visibleMemos.size)
                activeType == TYPE_RESOURCE ->
                    pluralStringResource(R.plurals.home_count_resources, visibleMemos.size, visibleMemos.size)
                activeType == TYPE_IMAGE ->
                    pluralStringResource(R.plurals.home_count_images, visibleMemos.size, visibleMemos.size)
                else -> pluralStringResource(R.plurals.home_count_words, visibleMemos.size, visibleMemos.size)
            },
        )
    }
    if (visibleMemos.isEmpty()) {
        item {
            EmptyMemos(
                activeType = activeType,
                isLibrary = showAllMemos,
                hasQuery = normalizedSearchQuery.isNotEmpty(),
            )
        }
    } else {
        items(items = visibleMemos, key = Memo::clientId) { memo ->
            MemoRow(
                memo = memo,
                onClick = { onOpenMemo(memo) },
                imageThumbnail = imageThumbnail(memo),
                imageLoading = isImageLoading(memo),
                onRequestThumbnail = { onRequestThumbnail(memo) },
            )
        }
    }
}
