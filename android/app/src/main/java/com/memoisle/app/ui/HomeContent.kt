package com.memoisle.app.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.memoisle.app.MemoViewModel
import com.memoisle.app.data.Memo
import com.memoisle.app.network.WordLookupResponse
import com.memoisle.app.network.WordLookupSense
import kotlinx.coroutines.CoroutineScope

@Composable
internal fun HomeScrollContent(
    innerPadding: PaddingValues,
    listState: LazyListState,
    viewModel: MemoViewModel,
    showInbox: Boolean,
    showTrash: Boolean,
    showReview: Boolean,
    showAllMemos: Boolean,
    showCreateDialog: Boolean,
    searchQuery: String,
    onSearchQueryChange: (String) -> Unit,
    onShowAllMemosChange: (Boolean) -> Unit,
    inboxMemos: List<Memo>,
    trashMemos: List<Memo>,
    visibleMemos: List<Memo>,
    normalizedSearchQuery: String,
    isSaving: Boolean,
    isUploadingImage: Boolean,
    isLookingUpWord: Boolean,
    wordLookup: WordLookupResponse?,
    onOpenMemo: (Memo) -> Unit,
    onRestoreMemo: (Memo) -> Unit,
    onPermanentDelete: (Memo) -> Unit,
    currentReview: Memo?,
    reviewWordCount: Int,
    reviewResourceCount: Int,
    reviewIdeaCount: Int,
    remainingReviewCount: Int,
    reviewLimit: Int,
    reviewFilter: String,
    onReviewFilterChange: (String) -> Unit,
    onOpenReviewSettings: () -> Unit,
    showReviewAnswer: Boolean,
    onShowReviewAnswerChange: (Boolean) -> Unit,
    activeType: String,
    onActiveTypeChange: (String) -> Unit,
    libraryTypeFilter: String,
    onLibraryTypeFilterChange: (String) -> Unit,
    resourceCategoryFilter: String,
    onResourceCategoryFilterChange: (String) -> Unit,
    onStartReview: () -> Unit,
    onShowCreateDialogChange: (Boolean) -> Unit,
    onShowVoiceDialog: () -> Unit,
    onPickImage: () -> Unit,
    onFillWordFromClipboard: (Boolean) -> Unit,
    draft: String,
    onDraftChange: (String) -> Unit,
    wordLemma: String,
    wordPhonetic: String,
    wordMeaning: String,
    wordExample: String,
    onWordLemmaChange: (String) -> Unit,
    onWordPhoneticChange: (String) -> Unit,
    onWordMeaningChange: (String) -> Unit,
    onWordExampleChange: (String) -> Unit,
    onApplyWordLookup: (List<WordLookupSense>) -> Unit,
    snackbarHostState: SnackbarHostState,
    coroutineScope: CoroutineScope,
) {
    LazyColumn(
        state = listState,
        modifier = Modifier
            .fillMaxSize()
            .padding(innerPadding)
            .imePadding(),
        contentPadding = PaddingValues(
            start = 16.dp,
            top = 4.dp,
            end = 16.dp,
            bottom = 104.dp,
        ),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        if (!showReview) item {
            MemoSearchField(
                value = searchQuery,
                onValueChange = { value ->
                    onSearchQueryChange(value)
                    if (value.isNotBlank() && !showTrash && !showInbox) {
                        onShowAllMemosChange(true)
                    }
                },
                onClear = { onSearchQueryChange("") },
            )
        }
        when {
            showInbox -> homeInboxSection(
                inboxMemos = inboxMemos,
                hasQuery = normalizedSearchQuery.isNotEmpty(),
                isSaving = isSaving,
                onOpen = onOpenMemo,
                onOrganize = { memo -> viewModel.organizeIdea(memo, memo.title, memo.body) {} },
                onArchive = { memo -> viewModel.archiveIdea(memo) {} },
            )
            showTrash -> homeTrashSection(
                trashMemos = trashMemos,
                hasQuery = normalizedSearchQuery.isNotEmpty(),
                isSaving = isSaving,
                onRestore = onRestoreMemo,
                onPermanentDelete = onPermanentDelete,
            )
            showReview -> homeReviewSection(
                viewModel = viewModel,
                current = currentReview,
                wordCount = reviewWordCount,
                resourceCount = reviewResourceCount,
                ideaCount = reviewIdeaCount,
                remainingCount = remainingReviewCount,
                dailyLimit = reviewLimit,
                filter = reviewFilter,
                onFilterChange = onReviewFilterChange,
                onOpenSettings = onOpenReviewSettings,
                showAnswer = showReviewAnswer,
                isSaving = isSaving,
                onShowAnswer = { onShowReviewAnswerChange(true) },
                onHideAnswer = { onShowReviewAnswerChange(false) },
            )
            else -> {
                if (!showAllMemos && normalizedSearchQuery.isEmpty()) {
                    homeDashboardSection(
                        viewModel = viewModel,
                        activeType = activeType,
                        onActiveTypeChange = onActiveTypeChange,
                        onShowAllMemosChange = onShowAllMemosChange,
                        onShowCreateDialogChange = onShowCreateDialogChange,
                        showCreateDialog = showCreateDialog,
                        onShowVoiceDialog = onShowVoiceDialog,
                        onPickImage = onPickImage,
                        onStartReview = onStartReview,
                        reviewWordCount = reviewWordCount,
                        reviewResourceCount = reviewResourceCount,
                        reviewIdeaCount = reviewIdeaCount,
                        isSaving = isSaving,
                        isUploadingImage = isUploadingImage,
                        isLookingUpWord = isLookingUpWord,
                        wordLookup = wordLookup,
                        draft = draft,
                        onDraftChange = onDraftChange,
                        wordLemma = wordLemma,
                        wordPhonetic = wordPhonetic,
                        wordMeaning = wordMeaning,
                        wordExample = wordExample,
                        onWordLemmaChange = onWordLemmaChange,
                        onWordPhoneticChange = onWordPhoneticChange,
                        onWordMeaningChange = onWordMeaningChange,
                        onWordExampleChange = onWordExampleChange,
                        onFillWordFromClipboard = onFillWordFromClipboard,
                        onApplyWordLookup = onApplyWordLookup,
                        resourceCategoryFilter = resourceCategoryFilter,
                        onResourceCategoryFilterChange = onResourceCategoryFilterChange,
                        normalizedSearchQuery = normalizedSearchQuery,
                        snackbarHostState = snackbarHostState,
                        coroutineScope = coroutineScope,
                    )
                }
                homeLibrarySection(
                    showAllMemos = showAllMemos,
                    libraryTypeFilter = libraryTypeFilter,
                    onLibraryTypeFilterChange = { value ->
                        onLibraryTypeFilterChange(value)
                        if (value.isNotEmpty()) {
                            onShowAllMemosChange(true)
                        }
                    },
                    activeType = activeType,
                    normalizedSearchQuery = normalizedSearchQuery,
                    visibleMemos = visibleMemos,
                    onOpenMemo = onOpenMemo,
                    imageThumbnail = viewModel::imageThumbnail,
                    isImageLoading = { memo -> viewModel.isImageLoading(memo, thumbnail = true) },
                    onRequestThumbnail = viewModel::requestImageThumbnail,
                )
            }
        }
    }
}
