package com.memoisle.app.ui

import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.ui.platform.LocalUriHandler
import com.memoisle.app.MemoViewModel
import com.memoisle.app.data.Memo

internal fun LazyListScope.homeReviewSection(
    viewModel: MemoViewModel,
    current: Memo?,
    wordCount: Int,
    resourceCount: Int,
    ideaCount: Int,
    remainingCount: Int,
    dailyLimit: Int,
    filter: String,
    onFilterChange: (String) -> Unit,
    onOpenSettings: () -> Unit,
    showAnswer: Boolean,
    isSaving: Boolean,
    onShowAnswer: () -> Unit,
    onHideAnswer: () -> Unit,
) {
    item {
        val uriHandler = LocalUriHandler.current
        ReviewSession(
            current = current,
            wordCount = wordCount,
            resourceCount = resourceCount,
            ideaCount = ideaCount,
            remainingCount = remainingCount,
            dailyLimit = dailyLimit,
            filter = filter,
            onFilterChange = onFilterChange,
            onOpenSettings = onOpenSettings,
            showAnswer = showAnswer,
            isSaving = isSaving,
            onShowAnswer = onShowAnswer,
            onSkip = {
                current?.let { memo ->
                    viewModel.skipReview(memo) { onHideAnswer() }
                }
            },
            onReviewWord = { feedback ->
                current?.let { memo ->
                    viewModel.reviewWord(memo, feedback) { onHideAnswer() }
                }
            },
            onOpenResource = {
                current?.sourceUrl?.let(uriHandler::openUri)
                current?.let { memo ->
                    viewModel.recordResourceOpen(memo)
                    viewModel.markResourceOpened(memo) { onHideAnswer() }
                }
            },
            onStarResource = {
                current?.let(viewModel::toggleStar)
            },
            onOrganizeIdea = {
                current?.let { memo ->
                    viewModel.organizeIdea(memo, memo.title, memo.body) {
                        onHideAnswer()
                    }
                }
            },
            onArchiveIdea = {
                current?.let { memo ->
                    viewModel.archiveIdea(memo) { onHideAnswer() }
                }
            },
        )
    }
}
