package com.memoisle.app.ui

import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.LocalUriHandler
import com.memoisle.app.MemoViewModel
import com.memoisle.app.R
import com.memoisle.app.data.TYPE_IDEA
import com.memoisle.app.data.TYPE_IMAGE
import com.memoisle.app.data.TYPE_RESOURCE
import com.memoisle.app.data.TYPE_WORD
import com.memoisle.app.network.WordLookupResponse
import com.memoisle.app.network.WordLookupSense
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

internal fun LazyListScope.homeDashboardSection(
    viewModel: MemoViewModel,
    activeType: String,
    onActiveTypeChange: (String) -> Unit,
    onShowAllMemosChange: (Boolean) -> Unit,
    onShowCreateDialogChange: (Boolean) -> Unit,
    showCreateDialog: Boolean,
    onShowVoiceDialog: () -> Unit,
    onPickImage: () -> Unit,
    onStartReview: () -> Unit,
    reviewWordCount: Int,
    reviewResourceCount: Int,
    reviewIdeaCount: Int,
    isSaving: Boolean,
    isUploadingImage: Boolean,
    isLookingUpWord: Boolean,
    wordLookup: WordLookupResponse?,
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
    onFillWordFromClipboard: (Boolean) -> Unit,
    onApplyWordLookup: (List<WordLookupSense>) -> Unit,
    resourceCategoryFilter: String,
    onResourceCategoryFilterChange: (String) -> Unit,
    normalizedSearchQuery: String,
    snackbarHostState: SnackbarHostState,
    coroutineScope: CoroutineScope,
) {
    item {
        ReviewCard(
            wordCount = reviewWordCount,
            resourceCount = reviewResourceCount,
            ideaCount = reviewIdeaCount,
            onStart = onStartReview,
        )
    }
    item {
        QuickActions(
            activeType = activeType,
            isUploadingImage = isUploadingImage,
            onSelectWord = {
                onFillWordFromClipboard(wordLemma.isBlank())
                onActiveTypeChange(TYPE_WORD)
                onShowAllMemosChange(false)
                onShowCreateDialogChange(true)
            },
            onSelectIdea = {
                onActiveTypeChange(TYPE_IDEA)
                onShowAllMemosChange(false)
                onShowCreateDialogChange(true)
            },
            onBrowseResource = {
                viewModel.clearWordLookup()
                onActiveTypeChange(TYPE_RESOURCE)
                onShowAllMemosChange(false)
                onShowCreateDialogChange(false)
            },
            onSelectVoice = onShowVoiceDialog,
            onSelectImage = {
                onActiveTypeChange(TYPE_IMAGE)
                onShowAllMemosChange(false)
                onShowCreateDialogChange(false)
                onPickImage()
            },
        )
    }
    item {
        if (activeType == TYPE_IDEA) {
            IdeaComposer(
                value = draft,
                isSaving = isSaving,
                onValueChange = onDraftChange,
                onSave = {
                    viewModel.createIdea(draft) {
                        onDraftChange("")
                    }
                },
            )
        } else if (activeType == TYPE_RESOURCE) {
            ResourceReadOnlyCard()
        } else if (activeType == TYPE_IMAGE) {
            ImageComposerCard(
                isUploading = isUploadingImage,
                onPickImage = onPickImage,
            )
        } else {
            WordComposer(
                lemma = wordLemma,
                phonetic = wordPhonetic,
                meaning = wordMeaning,
                example = wordExample,
                isSaving = isSaving,
                isLookingUp = isLookingUpWord,
                lookup = wordLookup,
                showLookupPreview = !showCreateDialog,
                onLemmaChange = {
                    onWordLemmaChange(it)
                    viewModel.clearWordLookup()
                },
                onPhoneticChange = onWordPhoneticChange,
                onMeaningChange = onWordMeaningChange,
                onExampleChange = onWordExampleChange,
                onFillClipboard = { onFillWordFromClipboard(true) },
                onLookup = { viewModel.lookupWord(wordLemma) },
                onClearLookup = viewModel::clearWordLookup,
                onApplyLookup = onApplyWordLookup,
                onSave = {
                    viewModel.createWord(
                        wordLemma,
                        wordPhonetic,
                        wordMeaning,
                        wordExample,
                    ) {
                        viewModel.clearWordLookup()
                        onWordLemmaChange("")
                        onWordPhoneticChange("")
                        onWordMeaningChange("")
                        onWordExampleChange("")
                    }
                },
            )
        }
    }
    if (activeType == TYPE_RESOURCE) {
        if (normalizedSearchQuery.isEmpty() && viewModel.quickAccessLoaded) {
            item {
                val uriHandler = LocalUriHandler.current
                val resources = LocalResources.current
                QuickAccessSection(
                    entries = viewModel.quickAccess,
                    onOpen = { memo ->
                        memo.sourceUrl?.let(uriHandler::openUri)
                        viewModel.recordResourceOpen(memo)
                    },
                    onRemove = { memo ->
                        viewModel.setQuickAccessHidden(memo, true) { succeeded ->
                            coroutineScope.launch {
                                if (!succeeded) {
                                    snackbarHostState.showSnackbar(resources.getString(R.string.home_quick_access_remove_failed))
                                    return@launch
                                }
                                val result = snackbarHostState.showSnackbar(
                                    message = resources.getString(R.string.home_quick_access_removed, memo.title),
                                    actionLabel = resources.getString(R.string.home_undo),
                                )
                                if (result == SnackbarResult.ActionPerformed) {
                                    viewModel.setQuickAccessHidden(memo, false)
                                }
                            }
                        }
                    },
                )
            }
        }
        item {
            ResourceCategoryFilter(
                selected = resourceCategoryFilter,
                onSelect = onResourceCategoryFilterChange,
            )
        }
    }
}
