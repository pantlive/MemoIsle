package com.memoisle.app.data

import com.memoisle.app.R
import com.memoisle.app.network.ApiException
import com.memoisle.app.network.DuplicateLemmaException
import com.memoisle.app.network.DuplicateResourceException
import com.memoisle.app.network.MemoApiClient
import com.memoisle.app.network.QuickAccessEntry
import com.memoisle.app.network.ReviewSettings
import com.memoisle.app.network.WordLookupResponse
import com.memoisle.app.ui.UiText
import com.memoisle.app.ui.UiTextException
import com.memoisle.app.ui.UiTextStateException
import java.io.OutputStream
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.Paths
import java.time.Instant
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

data class SyncResult(
    val hasRetryableFailure: Boolean = false,
    val wasCancelledForUserSwitch: Boolean = false,
)

class MemoRepository(
    private val database: MemoDatabaseHelper,
    private val api: MemoApiClient,
    private val cacheDirectory: Path,
    // 待上传原图放在持久化目录，系统清理缓存时不会丢失。
    private val pendingImages: PendingImageStore,
    initialActiveUserId: String? = null,
    private val onSyncNeeded: () -> Unit = {},
) {
    private val mutableMemos = MutableStateFlow(database.loadMemos())
    val memos: StateFlow<List<Memo>> = mutableMemos.asStateFlow()
    @Volatile
    private var activeUserId: String? = initialActiveUserId
    private val syncMutex = Mutex()
    // 图片字节按需拉取：内存缓存保证滚动列表不重复请求，原图同时落到应用缓存目录。
    private val imageCache = ImageCacheManager(cacheDirectory)
    private val syncProcessor = SyncProcessor(
        database = database,
        api = api,
        pendingImages = pendingImages,
        imageCache = imageCache,
        isActiveFor = ::isActiveFor,
        writeIfActive = ::writeIfActive,
        removeLocalMemo = ::removeLocalMemo,
        removeLocalAttachments = ::removeLocalAttachments,
        pendingImageFile = ::pendingImageFile,
        buildConflictMemo = ::buildConflictMemo,
    )

    @Synchronized
    fun activateUser(userId: String): Unit {
        if (activeUserId == userId) {
            return
        }
        // 切换账号时清空本机缓存，避免不同用户的数据混在同一个资料库。
        val previousUserId = activeUserId
        activeUserId = userId
        imageCache.clear()
        pendingImages.clearUser(previousUserId)
        database.clearAll()
        mutableMemos.value = emptyList()
    }

    fun activeUserId(): String? = activeUserId

    // 快速访问只在线读取，不进本地缓存：打开次数由服务器统一累计。
    fun recordResourceOpen(remoteId: String) = api.recordResourceOpen(remoteId)

    fun listQuickAccess(limit: Int = 8): List<QuickAccessEntry> = api.listQuickAccess(limit)

    fun setQuickAccessHidden(remoteId: String, hidden: Boolean) = api.setQuickAccessHidden(remoteId, hidden)

    @Synchronized
    fun clearForLogout(): Unit {
        val previousUserId = activeUserId
        activeUserId = null
        imageCache.clear()
        pendingImages.clearUser(previousUserId)
        database.clearAll()
        mutableMemos.value = emptyList()
    }

    fun unsyncedCount(): Int {
        return database.countUnsynced()
    }

    fun exportUserData(output: OutputStream): Unit {
        // 导出由系统文件选择器提供输出流，网络内容不落到应用缓存目录。
        api.downloadUserData(output)
    }

    fun resolveConflictWithServer(memo: Memo): Unit {
        database.upsert(memo.copy(syncState = SyncState.SYNCED))
        publishLocalSnapshot()
    }

    suspend fun loadConflictServer(memo: Memo): Memo {
        return withContext(Dispatchers.IO) {
            api.getMemo((memo.id ?: throw UiTextException(UiText.res(R.string.error_conflict_needs_server_id))))
        }
    }

    suspend fun refresh(expectedUserId: String? = null): SyncResult {
        return withContext(Dispatchers.IO) {
            syncMutex.withLock {
                if (!isActiveFor(expectedUserId)) {
                    return@withLock SyncResult(wasCancelledForUserSwitch = true)
                }
                // 先上传本地失败或等待中的内容，再拉取服务端最新版本。
                val pendingResult = syncProcessor.syncPendingInternal(expectedUserId)
                if (!isActiveFor(expectedUserId)) {
                    return@withLock SyncResult(
                        hasRetryableFailure = pendingResult.hasRetryableFailure,
                        wasCancelledForUserSwitch = true,
                    )
                }
                if (!syncProcessor.pullRemoteChanges(expectedUserId)) {
                    return@withLock SyncResult(
                        hasRetryableFailure = pendingResult.hasRetryableFailure,
                        wasCancelledForUserSwitch = true,
                    )
                }
                publishLocalSnapshot()
                pendingResult
            }
        }
    }

    suspend fun createIdea(body: String): Memo {
        return withContext(Dispatchers.IO) {
            val localMemo = newLocalIdea(body)
            database.upsert(localMemo)
            publishLocalSnapshot()
            try {
                val created = api.createMemo(localMemo)
                database.reconcileCreatedMemo(
                    localMemo.clientId,
                    created,
                )
                publishLocalSnapshot()
                created
            } catch (error: Exception) {
                database.updateSyncState(localMemo.clientId, SyncState.FAILED)
                publishLocalSnapshot()
                requestBackgroundSync()
                throw error
            }
        }
    }

    suspend fun createSharedResource(
        url: String,
        title: String,
        note: String,
        allowDuplicate: Boolean = false,
    ): Memo {
        return withContext(Dispatchers.IO) {
            val localMemo = newLocalResource(url, title, note)
            database.upsert(localMemo)
            publishLocalSnapshot()
            try {
                val created = api.createMemo(
                    localMemo,
                    allowDuplicate = allowDuplicate,
                )
                database.reconcileCreatedMemo(
                    localMemo.clientId,
                    created,
                )
                publishLocalSnapshot()
                created
            } catch (error: Exception) {
                if (error is ApiException &&
                    error.statusCode == 409 &&
                    error.code == "duplicate_resource" &&
                    error.current != null
                ) {
                    database.deleteByClientId(localMemo.clientId)
                    database.upsert(error.current)
                    publishLocalSnapshot()
                    throw DuplicateResourceException(error.current)
                }
                database.updateSyncState(localMemo.clientId, SyncState.FAILED)
                publishLocalSnapshot()
                requestBackgroundSync()
                throw error
            }
        }
    }

    suspend fun createWord(
        lemma: String,
        phonetic: String,
        meaning: String,
        example: String,
        sourceUrl: String? = null,
        allowDuplicate: Boolean = false,
    ): Memo {
        return withContext(Dispatchers.IO) {
            val localMemo = newLocalWord(lemma, phonetic, meaning, example)
                .copy(sourceUrl = sourceUrl)
            val duplicate = memos.value.findDuplicateWord(lemma, localMemo.clientId)
            if (duplicate != null && !allowDuplicate) {
                throw DuplicateLemmaException(duplicate)
            }
            database.upsert(localMemo)
            publishLocalSnapshot()
            try {
                val created = api.createMemo(localMemo, allowDuplicate = allowDuplicate)
                database.reconcileCreatedMemo(localMemo.clientId, created)
                publishLocalSnapshot()
                created
            } catch (error: ApiException) {
                if (error.statusCode == 409 && error.code == "duplicate_lemma" && error.current != null) {
                    database.deleteByClientId(localMemo.clientId)
                    database.upsert(error.current)
                    publishLocalSnapshot()
                    throw DuplicateLemmaException(error.current)
                }
                database.updateSyncState(localMemo.clientId, SyncState.FAILED)
                publishLocalSnapshot()
                requestBackgroundSync()
                throw error
            } catch (error: Exception) {
                database.updateSyncState(localMemo.clientId, SyncState.FAILED)
                publishLocalSnapshot()
                requestBackgroundSync()
                throw error
            }
        }
    }

    suspend fun lookupWord(word: String): WordLookupResponse {
        return withContext(Dispatchers.IO) {
            api.lookupWord(word)
        }
    }

    suspend fun getReviewSettings(): ReviewSettings {
        return withContext(Dispatchers.IO) {
            api.getReviewSettings()
        }
    }

    suspend fun updateReviewSettings(
        dailyLimit: Int,
        intervalsDays: List<Int>,
    ): ReviewSettings {
        return withContext(Dispatchers.IO) {
            api.updateReviewSettings(dailyLimit, intervalsDays)
        }
    }

    suspend fun mergeWord(existing: Memo, incoming: Memo): Memo {
        return withContext(Dispatchers.IO) {
            val merged = if (existing.id != null) {
                api.mergeWord(existing, incoming)
            } else {
                existing.copy(
                    wordPhonetic = existing.wordPhonetic ?: incoming.wordPhonetic,
                    wordMeaning = listOfNotNull(existing.wordMeaning, incoming.wordMeaning)
                        .distinct()
                        .joinToString("\n"),
                    wordExample = listOfNotNull(existing.wordExample, incoming.wordExample)
                        .distinct()
                        .joinToString("\n"),
                    sourceUrl = existing.sourceUrl ?: incoming.sourceUrl,
                    updatedAt = Instant.now().toString(),
                    syncState = SyncState.PENDING,
                )
            }
            database.upsert(merged)
            publishLocalSnapshot()
            if (existing.id == null) {
                requestBackgroundSync()
            }
            merged
        }
    }

    suspend fun trashMemo(memo: Memo) {
        updateMemo(memo.copy(status = "trashed"), memo.title, memo.body.ifBlank { memo.title })
    }

    suspend fun restoreMemo(memo: Memo) {
        withContext(Dispatchers.IO) {
            try {
                val restored = api.restoreMemo(memo).copy(
                    localAudioPath = memo.localAudioPath,
                    syncState = SyncState.SYNCED,
                )
                database.upsert(restored)
            } catch (error: ApiException) {
                if (error.statusCode != 404) {
                    throw error
                }
                database.deleteByClientId(memo.clientId)
                removeLocalAttachments(listOf(memo))
            }
            publishLocalSnapshot()
        }
    }

    suspend fun permanentlyDeleteMemo(memo: Memo) {
        withContext(Dispatchers.IO) {
            try {
                api.permanentlyDeleteMemo(memo)
            } catch (error: ApiException) {
                if (error.statusCode != 404) {
                    throw error
                }
            }
            database.deleteByClientId(memo.clientId)
            removeLocalAttachments(listOf(memo))
            publishLocalSnapshot()
        }
    }

    suspend fun createVoiceIdea(body: String, audioPath: String, durationMs: Int): Memo {
        return withContext(Dispatchers.IO) {
            val localMemo = newLocalVoiceIdea(body, audioPath, durationMs)
            database.upsert(localMemo)
            publishLocalSnapshot()
            var latestMemo = localMemo
            try {
                val created = api.createMemo(localMemo)
                latestMemo = created.copy(
                    audioMimeType = localMemo.audioMimeType,
                    audioDurationMs = localMemo.audioDurationMs,
                    transcript = localMemo.transcript,
                    transcriptStatus = localMemo.transcriptStatus,
                    localAudioPath = audioPath,
                    syncState = SyncState.PENDING,
                )
                database.reconcileCreatedMemo(localMemo.clientId, latestMemo)
                val uploaded = api.uploadAudio(
                    created,
                    Paths.get(audioPath),
                    durationMs,
                ).copy(localAudioPath = audioPath)
                database.upsert(uploaded)
                publishLocalSnapshot()
                uploaded
            } catch (error: Exception) {
                database.upsert(latestMemo.copy(syncState = SyncState.FAILED))
                publishLocalSnapshot()
                requestBackgroundSync()
                throw error
            }
        }
    }

    suspend fun updateMemo(memo: Memo, title: String, body: String) {
        withContext(Dispatchers.IO) {
            val pendingMemo = memo.copy(
                title = title.trim(),
                body = body.trim(),
                updatedAt = Instant.now().toString(),
                syncState = SyncState.PENDING,
            )
            database.upsert(pendingMemo)
            publishLocalSnapshot()
            try {
                database.upsert(api.updateMemo(pendingMemo))
                publishLocalSnapshot()
            } catch (error: Exception) {
                if (error is ApiException && error.statusCode == 409 && error.current != null) {
                    // 冲突草稿使用服务端版本号作为新基线，但保留本地正文等待用户选择。
                    database.upsert(buildConflictMemo(pendingMemo, error.current))
                } else {
                    database.updateSyncState(pendingMemo.clientId, SyncState.FAILED)
                    requestBackgroundSync()
                }
                publishLocalSnapshot()
                throw error
            }
        }
    }

    suspend fun reviewWord(memo: Memo, feedback: String) {
        withContext(Dispatchers.IO) {
            database.upsert(api.reviewWord(memo, feedback))
            publishLocalSnapshot()
        }
    }

    suspend fun skipReview(memo: Memo) {
        withContext(Dispatchers.IO) {
            if (memo.id != null) {
                database.upsert(api.skipReview(memo))
            } else {
                database.upsert(
                    memo.copy(
                        lastReviewAt = Instant.now().toString(),
                        updatedAt = Instant.now().toString(),
                    ),
                )
            }
            publishLocalSnapshot()
        }
    }

    suspend fun markResourceOpened(memo: Memo) {
        withContext(Dispatchers.IO) {
            val pendingMemo = memo.copy(
                resourceReadingStatus = "reading",
                lastReviewAt = Instant.now().toString(),
                updatedAt = Instant.now().toString(),
                syncState = SyncState.PENDING,
            )
            database.upsert(pendingMemo)
            publishLocalSnapshot()
            try {
                database.upsert(api.updateMemo(pendingMemo))
                publishLocalSnapshot()
            } catch (error: Exception) {
                database.updateSyncState(pendingMemo.clientId, SyncState.FAILED)
                publishLocalSnapshot()
                requestBackgroundSync()
                throw error
            }
        }
    }

    suspend fun organizeIdea(memo: Memo, title: String, body: String) {
        updateMemo(
            memo.copy(status = "active", lastReviewAt = Instant.now().toString()),
            title,
            body,
        )
    }

    suspend fun archiveMemo(memo: Memo) {
        updateMemo(memo.copy(status = "archived"), memo.title, memo.body)
    }

    suspend fun archiveIdea(memo: Memo) {
        archiveMemo(memo)
    }

    suspend fun toggleStar(memo: Memo) {
        withContext(Dispatchers.IO) {
            val pendingMemo = memo.copy(
                starred = !memo.starred,
                updatedAt = Instant.now().toString(),
                syncState = SyncState.PENDING,
            )
            database.upsert(pendingMemo)
            publishLocalSnapshot()
            try {
                database.upsert(api.updateMemo(pendingMemo))
                publishLocalSnapshot()
            } catch (error: Exception) {
                database.updateSyncState(pendingMemo.clientId, SyncState.FAILED)
                publishLocalSnapshot()
                requestBackgroundSync()
                throw error
            }
        }
    }

    fun audioFile(memo: Memo): Path {
        memo.localAudioPath
            ?.let(Paths::get)
            ?.takeIf(Files::exists)
            ?.let { return it }
        val memoId = (memo.id ?: throw UiTextException(UiText.res(R.string.error_audio_play_needs_sync)))
        val target = cacheDirectory.resolve("memoisle-$memoId.audio")
        return api.downloadAudio(memoId, target)
    }

    /**
     * 按需读取图片字节：优先内存缓存，其次是应用缓存目录里的本地副本，最后才请求服务端。
     * 缓存键包含图片哈希（缺失时用版本号），Web 替换图片后旧缓存不会再被命中。
     * 缩略图接口不可用时回退到原图，避免旧条目在列表里一直显示占位图。
     */
    suspend fun loadMemoImage(memo: Memo, thumbnail: Boolean): ByteArray {
        return withContext(Dispatchers.IO) {
            val key = imageCache.imageCacheKey(memo, thumbnail)
            imageCache.get(key)?.let { return@withContext it }
            // 尚未同步的图片优先用本机待上传原图（包括已建条目但原图还没传上去的情况）。
            val pending = if (memo.syncState != SyncState.SYNCED) pendingImageFile(memo) else null
            if (pending != null) {
                val bytes = Files.readAllBytes(pending)
                imageCache.put(key, bytes)
                return@withContext bytes
            }
            if (memo.id == null) {
                // 离线草稿找不到原图，说明文件已经丢失，不能再补传。
                throw PendingImageMissingException()
            }
            val cachedFile = imageCache.imageCacheFile(memo, thumbnail)
            val cached = if (Files.isRegularFile(cachedFile)) {
                runCatching { Files.readAllBytes(cachedFile) }.getOrNull()
            } else {
                null
            }
            if (cached != null) {
                imageCache.put(key, cached)
                return@withContext cached
            }
            val download = downloadMemoImage(memo, thumbnail)
            // 请求期间同步可能已经换了图片：只有令牌仍是当前值才写缓存，
            // 避免迟到的旧请求把内容写进缓存或清掉新图片的缓存。
            val current = mutableMemos.value.firstOrNull { it.clientId == memo.clientId }
            if (current == null || imageCacheToken(current) == imageCacheToken(memo)) {
                imageCache.storeDownloadedImage(memo, thumbnail, download.bytes, download.isOriginal)
                imageCache.evictStaleImages(memo)
            }
            download.bytes
        }
    }

    /**
     * 从相册选中的图片创建图片收藏：先把原图写入持久化目录，写入成功后才创建本地条目并上传。
     * 写入失败（例如存储空间不足）时直接抛出，不留下没有图片的条目。
     */
    suspend fun createImageMemo(
        title: String,
        body: String,
        bytes: ByteArray,
        mimeType: String,
    ): Memo {
        return withContext(Dispatchers.IO) {
            val localMemo = newLocalImage(title, body, mimeType, bytes.size)
            val pendingFile = pendingImages.write(activeUserId, localMemo.clientId, mimeType, bytes)
            imageCache.putOriginalAndThumbnail(localMemo, bytes)
            database.upsert(localMemo)
            publishLocalSnapshot()
            try {
                val created = api.createImageMemo(localMemo)
                database.reconcileCreatedMemo(localMemo.clientId, created)
                publishLocalSnapshot()
                val uploaded = api.uploadMemoImage(
                    created,
                    bytes,
                    mimeType,
                    created.version,
                )
                if (uploaded.imageMimeType == null) {
                    throw UiTextStateException(UiText.res(R.string.error_image_upload_unconfirmed))
                }
                database.upsert(uploaded)
                imageCache.cacheUploadedImage(uploaded, bytes)
                // 服务端确认、本地写库完成之后才删除待上传原图。
                pendingImages.delete(pendingFile)
                publishLocalSnapshot()
                uploaded
            } catch (error: Exception) {
                database.updateSyncState(localMemo.clientId, SyncState.FAILED)
                publishLocalSnapshot()
                requestBackgroundSync()
                throw error
            }
        }
    }

    private class DownloadedImage(val bytes: ByteArray, val isOriginal: Boolean)

    private fun downloadMemoImage(memo: Memo, thumbnail: Boolean): DownloadedImage {
        val remoteId = (memo.id ?: throw UiTextException(UiText.res(R.string.error_image_view_needs_sync)))
        if (!thumbnail) {
            return DownloadedImage(api.fetchMemoImage(remoteId, thumbnail = false), isOriginal = true)
        }
        return try {
            DownloadedImage(api.fetchMemoImage(remoteId, thumbnail = true), isOriginal = false)
        } catch (error: ApiException) {
            if (error.statusCode == 404) {
                DownloadedImage(api.fetchMemoImage(remoteId, thumbnail = false), isOriginal = true)
            } else {
                throw error
            }
        }
    }

    /** 上传失败后保留的原图，客户端重新联网时继续补传；按当前账号隔离。 */
    private fun pendingImageFile(memo: Memo): Path? = pendingImages.find(activeUserId, memo.clientId)

    /**
     * 批量清理已删除条目的本地附件：录音、内存与磁盘图片缓存（所有令牌及旧格式文件名）
     * 和上传失败保留的待上传原图。缓存目录只列一次。
     */
    private fun removeLocalAttachments(memos: Collection<Memo>) {
        if (memos.isEmpty()) {
            return
        }
        memos.forEach { memo -> memo.localAudioPath?.let { removeFileQuietly(Paths.get(it)) } }
        val keys = memos.flatMapTo(mutableSetOf()) { memo -> listOfNotNull(memo.id, memo.clientId) }
        imageCache.removeCachedImages(
            keys,
            pendingClientIds = memos.mapTo(mutableSetOf()) { it.clientId },
        )
        // 持久化目录里的待上传原图按账号存放，逐条删除。
        memos.forEach { memo -> pendingImageFile(memo)?.let(pendingImages::delete) }
    }

    /** 跨设备永久删除同时清理记录、录音、原图、缩略图及上传失败缓存。 */
    private fun removeLocalMemo(memo: Memo) {
        database.deleteByClientId(memo.clientId)
        removeLocalAttachments(listOf(memo))
    }

    private fun removeFileQuietly(path: Path) {
        runCatching { Files.deleteIfExists(path) }
    }

    private fun buildConflictMemo(local: Memo, server: Memo): Memo {
        return server.copy(
            title = local.title,
            body = local.body,
            sourceUrl = local.sourceUrl ?: server.sourceUrl,
            sourceTitle = local.sourceTitle ?: server.sourceTitle,
            wordPhonetic = local.wordPhonetic ?: server.wordPhonetic,
            wordMeaning = local.wordMeaning ?: server.wordMeaning,
            wordExample = local.wordExample ?: server.wordExample,
            localAudioPath = local.localAudioPath ?: server.localAudioPath,
            updatedAt = local.updatedAt,
            syncState = SyncState.CONFLICT,
        )
    }

    private fun writeIfActive(expectedUserId: String?, operation: () -> Unit): Boolean {
        return synchronized(this) {
            if (!isActiveFor(expectedUserId)) {
                false
            } else {
                operation()
                true
            }
        }
    }

    private fun isActiveFor(expectedUserId: String?): Boolean {
        return expectedUserId == null || activeUserId == expectedUserId
    }

    private fun requestBackgroundSync(): Unit {
        runCatching { onSyncNeeded() }
    }

    private fun publishLocalSnapshot() {
        mutableMemos.value = database.loadMemos()
    }
}
