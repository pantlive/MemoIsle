package com.memoisle.app.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SyncStatusTest {
    private fun idea(clientId: String, state: SyncState, updatedAt: String = "2026-01-01T00:00:00Z") =
        newLocalIdea("同步状态 $clientId").copy(clientId = clientId, syncState = state, updatedAt = updatedAt)

    @Test
    fun summaryCountsEachStateAndPrefersConflict() {
        val memos = listOf(
            idea("a", SyncState.SYNCED),
            idea("b", SyncState.PENDING),
            idea("c", SyncState.FAILED),
            idea("d", SyncState.CONFLICT),
        )
        val summary = memos.syncStatusSummary(SyncActivity(lastSuccessAt = "2026-01-02T00:00:00Z"))
        assertEquals(1, summary.pendingCount)
        assertEquals(1, summary.failedCount)
        assertEquals(1, summary.conflictCount)
        assertEquals(3, summary.badgeCount)
        assertEquals(SyncOverallState.CONFLICT, summary.state)
        assertTrue(summary.needsAttention)
        assertEquals("2026-01-02T00:00:00Z", summary.lastSuccessAt)
    }

    @Test
    fun summaryStatePriority() {
        assertEquals(SyncOverallState.SYNCED, listOf(idea("a", SyncState.SYNCED)).syncStatusSummary().state)
        assertEquals(SyncOverallState.PENDING, listOf(idea("a", SyncState.PENDING)).syncStatusSummary().state)
        assertEquals(
            SyncOverallState.SYNCING,
            listOf(idea("a", SyncState.PENDING)).syncStatusSummary(SyncActivity(isSyncing = true)).state,
        )
        assertEquals(
            SyncOverallState.FAILED,
            listOf(idea("a", SyncState.FAILED)).syncStatusSummary(SyncActivity(isSyncing = true)).state,
        )
        assertFalse(listOf(idea("a", SyncState.PENDING)).syncStatusSummary().needsAttention)
    }

    @Test
    fun failureCodesCoverNetworkServerAndMissingFiles() {
        assertEquals(SyncFailureCode.NETWORK, syncFailureCode(null))
        assertEquals(SyncFailureCode.SERVER, syncFailureCode(503))
        assertEquals(SyncFailureCode.SERVER, syncFailureCode(429))
        assertEquals(SyncFailureCode.AUTH, syncFailureCode(401))
        assertEquals(SyncFailureCode.TOO_LARGE, syncFailureCode(413))
        assertEquals(SyncFailureCode.REJECTED, syncFailureCode(422))
        assertEquals(SyncFailureCode.IMAGE_MISSING, syncFailureCode(500, imageMissing = true))
        assertEquals(SyncFailureCode.AUDIO_MISSING, syncFailureCode(null, audioMissing = true))
        assertFalse(isRetryableFailureCode(SyncFailureCode.IMAGE_MISSING))
        assertFalse(isRetryableFailureCode(SyncFailureCode.AUDIO_MISSING))
        assertTrue(isRetryableFailureCode(SyncFailureCode.NETWORK))
        assertTrue(isRetryableFailureCode(null))
    }

    @Test
    fun failedUploadsListImagesAndAudioFirstWithReasons() {
        val image = newLocalImage(
            title = "图",
            body = "",
            mimeType = "image/png",
            sizeBytes = 10,
        ).copy(clientId = "img", syncState = SyncState.FAILED, syncError = SyncFailureCode.IMAGE_MISSING)
        val audio = newLocalVoiceIdea("语音", "/tmp/voice.m4a", 1000)
            .copy(clientId = "voice", syncState = SyncState.FAILED, syncError = SyncFailureCode.NETWORK)
        val text = idea("text", SyncState.FAILED, updatedAt = "2026-03-01T00:00:00Z")
        val synced = idea("ok", SyncState.SYNCED)

        val uploads = listOf(text, synced, audio, image).failedUploads()
        assertEquals(listOf("img", "voice", "text"), uploads.map { it.memo.clientId })
        assertEquals(listOf(UploadKind.IMAGE, UploadKind.AUDIO, UploadKind.CONTENT), uploads.map { it.kind })
        assertFalse(uploads[0].canRetry)
        assertTrue(uploads[1].canRetry)
        assertEquals(SyncFailureCode.UNKNOWN, uploads[2].reasonCode)
        // 选中但已不在失败列表里的条目不会被批量操作带上。
        assertEquals(listOf("voice"), uploads.selectedClientIds(setOf("voice", "ok", "gone")))
    }
}
