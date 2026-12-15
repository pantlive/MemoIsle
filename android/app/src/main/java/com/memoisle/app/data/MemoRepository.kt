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
import kotlinx.coroutines.CancellationException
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

private const val SYNC_PAGE_SIZE = 100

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
    // 同步中、最近成功时间与最近一次整体失败原因；最近成功时间跨重启保留。
    private val mutableSyncActivity = MutableStateFlow(
        SyncActivity(lastSuccessAt = database.loadSyncMeta(META_LAST_SYNC_SUCCESS_AT)),
    )
    val syncActivity: StateFlow<SyncActivity> = mutableSyncActivity.asStateFlow()
    @Volatile
    private var activeUserId: String? = initialActiveUserId
    private val syncMutex = Mutex()
    // 图片字节按需拉取：内存缓存保证滚动列表不重复请求，原图同时落到应用缓存目录。
    private val imageCacheLock = Any()
    // 按字节计的 LRU：以前是无上限 map，浏览越多占用越大。
    // 被淘汰的图片下次会从磁盘缓存或网络重新读取。
    private val imageBytesCache = ByteBoundedLruCache(IMAGE_MEMORY_CACHE_MAX_BYTES)

    @Synchronized
    fun activateUser(userId: String): Unit {
        if (activeUserId == userId) {
            return
        }
        // 切换账号时清空本机缓存，避免不同用户的数据混在同一个资料库。
        val previousUserId = activeUserId
        activeUserId = userId
        clearImageCache()
        pendingImages.clearUser(previousUserId)
        database.clearAll()
        mutableMemos.value = emptyList()
        mutableSyncActivity.value = SyncActivity()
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
        clearImageCache()
        pendingImages.clearUser(previousUserId)
        database.clearAll()
        mutableMemos.value = emptyList()
        mutableSyncActivity.value = SyncActivity()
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
                mutableSyncActivity.value = mutableSyncActivity.value.copy(isSyncing = true)
                try {
                    val result = refreshLocked(expectedUserId)
                    if (!result.wasCancelledForUserSwitch) {
                        recordSyncFinished(errorCode = null)
                    }
                    result
                } catch (error: CancellationException) {
                    throw error
                } catch (error: Exception) {
                    recordSyncFinished(errorCode = failureCodeFor(error))
                    throw error
                } finally {
                    mutableSyncActivity.value = mutableSyncActivity.value.copy(isSyncing = false)
                }
            }
        }
    }

    /**
     * 一次刷新跑完（拉取成功）就记为最近成功同步；个别条目上传失败单独记在条目上，
     * 不影响“最近成功时间”，这样用户能区分“连不上服务器”和“某几条没传上去”。
     */
    private fun recordSyncFinished(errorCode: String?) {
        if (errorCode != null) {
            mutableSyncActivity.value = mutableSyncActivity.value.copy(lastErrorCode = errorCode)
            return
        }
        val now = Instant.now().toString()
        writeIfActive(null) { database.saveSyncMeta(META_LAST_SYNC_SUCCESS_AT, now) }
        mutableSyncActivity.value = mutableSyncActivity.value.copy(lastSuccessAt = now, lastErrorCode = null)
    }

    /** 把失败条目改回等待上传并立即同步；[clientIds] 为 null 时重试全部失败项。 */
    suspend fun retryFailed(clientIds: Collection<String>?, expectedUserId: String? = null): SyncResult {
        withContext(Dispatchers.IO) {
            writeIfActive(expectedUserId) { database.markFailedAsPending(clientIds) }
            publishLocalSnapshot()
        }
        return refresh(expectedUserId)
    }

    /**
     * 取消失败的上传任务：
     * - 从未上传成功（没有远端 id）的条目连同待上传原图、录音一起删除；
     * - 已有远端 id 的条目恢复成服务端版本，丢弃本机未上传的修改和文件。
     *
     * 返回实际取消的条数；联网恢复失败的条目保持原状，由调用方提示。
     */
    suspend fun cancelFailed(clientIds: Collection<String>): Int {
        return withContext(Dispatchers.IO) {
            syncMutex.withLock {
                val targets = database.findByClientIds(clientIds)
                    .filter { it.syncState == SyncState.FAILED }
                var cancelled = 0
                var firstError: Exception? = null
                targets.forEach { memo ->
                    val remoteId = memo.id
                    if (remoteId == null) {
                        removeLocalMemo(memo)
                        cancelled += 1
                        return@forEach
                    }
                    try {
                        val server = api.getMemo(remoteId)
                        pendingImageFile(memo)?.let(pendingImages::delete)
                        val keepAudio = memo.localAudioPath?.takeIf { server.audioMimeType != null }
                        if (keepAudio == null) {
                            memo.localAudioPath?.let { removeFileQuietly(Paths.get(it)) }
                        }
                        database.upsert(server.copy(localAudioPath = keepAudio))
                        cancelled += 1
                    } catch (error: ApiException) {
                        if (error.statusCode == 404 || error.statusCode == 410) {
                            removeLocalMemo(memo)
                            cancelled += 1
                        } else if (firstError == null) {
                            firstError = error
                        }
                    } catch (error: CancellationException) {
                        throw error
                    } catch (error: Exception) {
                        if (firstError == null) {
                            firstError = error
                        }
                    }
                }
                publishLocalSnapshot()
                if (cancelled == 0) {
                    firstError?.let { throw it }
                }
                cancelled
            }
        }
    }

    private fun refreshLocked(expectedUserId: String?): SyncResult {
        // 先上传本地失败或等待中的内容，再拉取服务端最新版本。
        val pendingResult = syncPendingInternal(expectedUserId)
        if (!isActiveFor(expectedUserId) || !pullRemoteChanges(expectedUserId)) {
            return SyncResult(
                hasRetryableFailure = pendingResult.hasRetryableFailure,
                wasCancelledForUserSwitch = true,
            )
        }
        publishLocalSnapshot()
        return pendingResult
    }

    private fun pullRemoteChanges(expectedUserId: String?): Boolean {
        // 没有游标时通过增量接口完整遍历一次，建立后续刷新使用的本地游标。
        val initialCursor = database.loadSyncCursor()
        val isFullSync = initialCursor == null
        var cursor = initialCursor
        val remoteIds = if (isFullSync) mutableSetOf<String>() else null
        var hasMore: Boolean
        do {
            if (!isActiveFor(expectedUserId)) {
                return false
            }
            val response = api.syncChanges(cursor = cursor, limit = SYNC_PAGE_SIZE)
            response.items.forEach { memo -> memo.id?.let { remoteIds?.add(it) } }
            var staleImageMemos: List<Memo> = emptyList()
            var removedMemos: List<Memo> = emptyList()
            // 每页一个事务：写入条目、批量删除，增量模式同时推进游标。
            // 中途中断时只丢未提交的这一页，下次从最后提交的游标继续。
            val applied = writeIfActive(expectedUserId) {
                database.inTransaction {
                    staleImageMemos = applyRemoteItems(response.items)
                    removedMemos = applyRemoteDeletions(response.deletedItems)
                    if (!isFullSync) {
                        database.saveSyncCursor(response.cursor)
                    }
                }
            }
            if (!applied) {
                return false
            }
            // 文件清理放在提交之后：事务失败时附件仍在，不会出现记录在、文件没了。
            staleImageMemos.forEach(::evictStaleImages)
            removeLocalAttachments(removedMemos)
            cursor = response.cursor
            hasMore = response.hasMore ?: (response.items.size + response.deletedItems.size == SYNC_PAGE_SIZE)
        } while (hasMore)

        val finalCursor = requireNotNull(cursor)
        if (remoteIds == null) {
            return writeIfActive(expectedUserId) { database.saveSyncCursor(finalCursor) }
        }
        // 首次全量同步：游标只在收尾清理后保存，中断后会重新全量拉取，保证能完整校准。
        // 仅清理已经同步过的远端条目，避免误删离线新建、失败待重试或冲突草稿。
        var staleMemos: List<Memo> = emptyList()
        val saved = writeIfActive(expectedUserId) {
            database.inTransaction {
                staleMemos = database.loadSyncedWithRemoteId().syncedMissingFromRemote(remoteIds)
                database.deleteByClientIds(staleMemos.map { it.clientId })
                database.saveSyncCursor(finalCursor)
            }
        }
        if (saved) {
            removeLocalAttachments(staleMemos)
        }
        return saved
    }

    /**
     * 写入一页服务端条目，返回图片令牌变化、需要清理旧缓存的条目。
     * 必须在 [MemoDatabaseHelper.inTransaction] 内调用。
     */
    private fun applyRemoteItems(items: List<Memo>): List<Memo> {
        val imageClientIds = items.filter { it.type == TYPE_IMAGE }.map { it.clientId }
        val previousImages = if (imageClientIds.isEmpty()) {
            emptyMap()
        } else {
            database.findByClientIds(imageClientIds).associateBy { it.clientId }
        }
        val staleImageMemos = mutableListOf<Memo>()
        items.forEach { memo ->
            database.upsertRemote(memo)
            if (memo.type != TYPE_IMAGE) {
                return@forEach
            }
            // Web 替换图片后哈希会变：清掉旧版本的内存和磁盘缓存。
            // 纯文字修改哈希不变，缓存原样保留，不会重新下载。
            val previous = previousImages[memo.clientId] ?: return@forEach
            val stored = database.findByClientId(memo.clientId) ?: memo
            if (imageCacheToken(previous) != imageCacheToken(stored)) {
                staleImageMemos += stored
            }
        }
        return staleImageMemos
    }

    /**
     * 一次查出本页删除通知命中的本地行（remote_id 或 client_id 命中，同 [matchesDeletion]），
     * 再一次批量删除，返回被删的行用于提交后清理附件。必须在事务内调用。
     */
    private fun applyRemoteDeletions(deletions: List<MemoDeletion>): List<Memo> {
        if (deletions.isEmpty()) {
            return emptyList()
        }
        val matched = database.findByRemoteIdsOrClientIds(
            remoteIds = deletions.map { it.memoId },
            clientIds = deletions.map { it.clientId },
        )
        database.deleteByClientIds(matched.map { it.clientId })
        return matched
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
                database.updateSyncState(localMemo.clientId, SyncState.FAILED, failureCodeFor(error))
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
                database.updateSyncState(localMemo.clientId, SyncState.FAILED, failureCodeFor(error))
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
                database.updateSyncState(localMemo.clientId, SyncState.FAILED, failureCodeFor(error))
                publishLocalSnapshot()
                requestBackgroundSync()
                throw error
            } catch (error: Exception) {
                database.updateSyncState(localMemo.clientId, SyncState.FAILED, failureCodeFor(error))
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

    suspend fun getWeeklySummary(): WeeklySummary = withContext(Dispatchers.IO) { api.getWeeklySummary() }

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
                database.upsert(latestMemo.copy(syncState = SyncState.FAILED, syncError = failureCodeFor(error)))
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
                    database.updateSyncState(pendingMemo.clientId, SyncState.FAILED, failureCodeFor(error))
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
                database.updateSyncState(pendingMemo.clientId, SyncState.FAILED, failureCodeFor(error))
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
                database.updateSyncState(pendingMemo.clientId, SyncState.FAILED, failureCodeFor(error))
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
            val key = imageCacheKey(memo, thumbnail)
            synchronized(imageCacheLock) { imageBytesCache[key] }?.let { return@withContext it }
            // 尚未同步的图片优先用本机待上传原图（包括已建条目但原图还没传上去的情况）。
            val pending = if (memo.syncState != SyncState.SYNCED) pendingImageFile(memo) else null
            if (pending != null) {
                val bytes = Files.readAllBytes(pending)
                synchronized(imageCacheLock) { imageBytesCache[key] = bytes }
                return@withContext bytes
            }
            if (memo.id == null) {
                // 离线草稿找不到原图，说明文件已经丢失，不能再补传。
                throw PendingImageMissingException()
            }
            val cachedFile = imageCacheFile(memo, thumbnail)
            val cached = if (Files.isRegularFile(cachedFile)) {
                runCatching { Files.readAllBytes(cachedFile) }.getOrNull()
            } else {
                null
            }
            if (cached != null) {
                synchronized(imageCacheLock) { imageBytesCache[key] = cached }
                return@withContext cached
            }
            val download = downloadMemoImage(memo, thumbnail)
            // 请求期间同步可能已经换了图片：只有令牌仍是当前值才写缓存，
            // 避免迟到的旧请求把内容写进缓存或清掉新图片的缓存。
            val current = mutableMemos.value.firstOrNull { it.clientId == memo.clientId }
            if (current == null || imageCacheToken(current) == imageCacheToken(memo)) {
                storeDownloadedImage(memo, thumbnail, download)
                evictStaleImages(memo)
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
            synchronized(imageCacheLock) {
                imageBytesCache[imageCacheKey(localMemo, thumbnail = false)] = bytes
                imageBytesCache[imageCacheKey(localMemo, thumbnail = true)] = bytes
            }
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
                cacheUploadedImage(uploaded, bytes)
                // 服务端确认、本地写库完成之后才删除待上传原图。
                pendingImages.delete(pendingFile)
                publishLocalSnapshot()
                uploaded
            } catch (error: Exception) {
                database.updateSyncState(localMemo.clientId, SyncState.FAILED, failureCodeFor(error))
                publishLocalSnapshot()
                requestBackgroundSync()
                throw error
            }
        }
    }

    private fun cacheUploadedImage(memo: Memo, bytes: ByteArray, localClientId: String = memo.clientId) {
        val target = imageCacheFile(memo, thumbnail = false)
        runCatching {
            Files.createDirectories(target.parent)
            Files.write(target, bytes)
        }
        synchronized(imageCacheLock) {
            // 上传前以 clientId + local 令牌缓存，上传后改用服务端 id 与图片哈希。
            imageBytesCache.removeByPrefix("$localClientId:")
            imageBytesCache[imageCacheKey(memo, thumbnail = false)] = bytes
            imageBytesCache[imageCacheKey(memo, thumbnail = true)] = bytes
        }
        evictStaleImages(memo)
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

    /**
     * 下载结果按当前令牌写入内存和磁盘：缩略图与原图都落盘，重启后同一版本直接命中。
     * 缩略图接口回退到原图时，两个槽位写同一份字节，保证列表与详情内容一致。
     */
    private fun storeDownloadedImage(memo: Memo, thumbnail: Boolean, download: DownloadedImage) {
        val slots = if (thumbnail && download.isOriginal) listOf(false, true) else listOf(thumbnail)
        slots.forEach { slotIsThumbnail ->
            val target = imageCacheFile(memo, slotIsThumbnail)
            runCatching {
                Files.createDirectories(target.parent)
                Files.write(target, download.bytes)
            }
        }
        synchronized(imageCacheLock) {
            slots.forEach { slotIsThumbnail ->
                imageBytesCache[imageCacheKey(memo, slotIsThumbnail)] = download.bytes
            }
        }
    }

    private fun imageCacheFile(memo: Memo, thumbnail: Boolean): Path {
        return cacheDirectory.resolve(imageCacheFileName(memo.id ?: memo.clientId, imageCacheToken(memo), thumbnail))
    }

    private fun imageCacheKey(memo: Memo, thumbnail: Boolean): String {
        val key = memo.id ?: memo.clientId
        return "$key:${imageCacheToken(memo)}:${if (thumbnail) "t" else "f"}"
    }

    /** 清掉该条目不是当前令牌的内存与磁盘图片缓存，保留待上传原图和录音。 */
    private fun evictStaleImages(memo: Memo) {
        val key = memo.id ?: memo.clientId
        synchronized(imageCacheLock) {
            imageBytesCache.removeByPrefix(
                "$key:",
                keep = setOf(imageCacheKey(memo, thumbnail = false), imageCacheKey(memo, thumbnail = true)),
            )
        }
        removeImageCacheFiles(cacheDirectory, key, keepToken = imageCacheToken(memo))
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
        synchronized(imageCacheLock) {
            imageBytesCache.removeByOwners(keys)
        }
        removeImageCacheFilesForKeys(
            cacheDirectory,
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

    private fun clearImageCache() {
        synchronized(imageCacheLock) { imageBytesCache.clear() }
    }

    private fun removeFileQuietly(path: Path) {
        runCatching { Files.deleteIfExists(path) }
    }

    private fun syncPendingInternal(expectedUserId: String?): SyncResult {
        var hasRetryableFailure = false
        database.loadPending().forEach { memo ->
            if (!isActiveFor(expectedUserId)) {
                return SyncResult(
                    hasRetryableFailure = hasRetryableFailure,
                    wasCancelledForUserSwitch = true,
                )
            }
            runCatching {
                val isCreate = memo.id == null
                // 在任何网络请求之前先找原图：找不到时不能创建远端空条目，也不能标成已同步。
                val pendingImage = if (memo.type == TYPE_IMAGE) pendingImageFile(memo) else null
                val needsImageUpload = memo.type == TYPE_IMAGE && (isCreate || memo.imageMimeType == null)
                if (needsImageUpload && pendingImage == null) {
                    val remoteId = memo.id ?: throw PendingImageMissingException()
                    // 已建远端条目时看看服务端是否已经有图（例如上次上传成功但本地没来得及写库）。
                    if (api.getMemo(remoteId).imageMimeType == null) {
                        throw PendingImageMissingException()
                    }
                }
                var remoteMemo = if (isCreate) {
                    api.createMemo(memo)
                } else {
                    api.updateMemo(memo)
                }
                val localAudioPath = memo.localAudioPath
                var uploadedImageBytes: ByteArray? = null
                if (localAudioPath != null && remoteMemo.audioMimeType == null) {
                    val durationMs = memo.audioDurationMs ?: 0
                    remoteMemo = api.uploadAudio(
                        remoteMemo,
                        Paths.get(localAudioPath),
                        durationMs,
                    )
                }
                if (remoteMemo.type == TYPE_IMAGE && remoteMemo.imageMimeType == null) {
                    // 原图保存在持久化目录，联网后补传，避免离线收藏丢失图片。
                    val imageFile = pendingImage ?: throw PendingImageMissingException()
                    val imageMimeType = imageMimeTypeFromFileName(imageFile.fileName.toString())
                        ?: memo.imageMimeType
                        ?: throw PendingImageMissingException()
                    val imageBytes = try {
                        Files.readAllBytes(imageFile)
                    } catch (error: java.io.IOException) {
                        throw PendingImageMissingException()
                    }
                    if (isCreate) {
                        // 先记下远端标识，补传失败时下次走更新而不是重复创建。
                        writeIfActive(expectedUserId) {
                            database.reconcileCreatedMemo(
                                memo.clientId,
                                remoteMemo.copy(localAudioPath = localAudioPath, syncState = SyncState.PENDING),
                            )
                        }
                    }
                    remoteMemo = api.uploadMemoImage(
                        remoteMemo,
                        imageBytes,
                        imageMimeType,
                        remoteMemo.version,
                    )
                    if (remoteMemo.imageMimeType == null) {
                        // 服务端没确认图片就绝不写成已同步，保留原图等待下次重试。
                        throw UiTextStateException(UiText.res(R.string.error_image_upload_unconfirmed))
                    }
                    uploadedImageBytes = imageBytes
                }
                val reconciledMemo = remoteMemo.copy(localAudioPath = localAudioPath)
                val written = writeIfActive(expectedUserId) {
                    if (isCreate) {
                        database.reconcileCreatedMemo(memo.clientId, reconciledMemo)
                    } else {
                        database.upsert(reconciledMemo)
                    }
                    // 补传成功后按新图片哈希写缓存，替换掉 clientId 名下的本地副本。
                    uploadedImageBytes?.let { bytes -> cacheUploadedImage(reconciledMemo, bytes, memo.clientId) }
                }
                // 服务端确认上传成功、本地状态写库完成之后才删除待上传原图。
                if (written && pendingImage != null && reconciledMemo.imageMimeType != null) {
                    pendingImages.delete(pendingImage)
                }
            }.onFailure { error ->
                if (error is ApiException && (error.statusCode == 410 || (error.statusCode == 404 && memo.id != null))) {
                    // 远端已经删除的记录不能无限重试，也不能用旧标识重新创建。
                    writeIfActive(expectedUserId) { removeLocalMemo(memo) }
                } else if (error is ApiException && error.statusCode == 409 && error.current != null) {
                    writeIfActive(expectedUserId) {
                        // 后台同步遇到冲突时暂停自动覆盖，交给前台展示冲突选择。
                        database.upsert(buildConflictMemo(memo, error.current))
                    }
                } else if (writeIfActive(expectedUserId) {
                    database.updateSyncState(memo.clientId, SyncState.FAILED, failureCodeFor(error))
                }) {
                    // 原图丢失无法靠重试恢复，不让后台任务无限重试。
                    hasRetryableFailure = hasRetryableFailure ||
                        (error !is PendingImageMissingException && isRetryable(error))
                }
            }
        }
        return SyncResult(hasRetryableFailure = hasRetryableFailure)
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

    private fun failureCodeFor(error: Throwable): String = when (error) {
        is PendingImageMissingException -> syncFailureCode(null, imageMissing = true)
        is java.nio.file.NoSuchFileException -> syncFailureCode(null, audioMissing = true)
        is ApiException -> syncFailureCode(error.statusCode)
        is UiTextStateException -> SyncFailureCode.SERVER
        else -> syncFailureCode(null)
    }

    private fun isRetryable(error: Throwable): Boolean {
        return when (error) {
            is ApiException -> error.statusCode == 408 ||
                error.statusCode == 429 ||
                error.statusCode >= 500
            else -> true
        }
    }

    private fun requestBackgroundSync(): Unit {
        runCatching { onSyncNeeded() }
    }

    private fun publishLocalSnapshot() {
        mutableMemos.value = database.loadMemos()
    }
}


private const val IMAGE_CACHE_FILE_PREFIX = "memoisle-"
private const val IMAGE_ORIGINAL_SUFFIX = "image"
private const val IMAGE_THUMBNAIL_SUFFIX = "thumbnail.webp"

/**
 * 图片版本令牌：用于内存键、磁盘文件名和 ViewModel 缓存键。
 *
 * - 尚无服务端 id 的本地条目固定为 `local`；
 * - 有图片哈希时取前 16 位十六进制字符，只有替换图片才会变化；
 * - 没有哈希时回退为 `v{version}`。
 */
internal fun imageCacheToken(memo: Memo): String {
    if (memo.id == null) {
        return "local"
    }
    val hash = memo.imageHash
        ?.lowercase()
        ?.filter { it in '0'..'9' || it in 'a'..'f' }
        ?.take(16)
    return if (hash.isNullOrEmpty()) "v${memo.version}" else hash
}

internal fun imageCacheFileName(memoKey: String, token: String, thumbnail: Boolean): String {
    val suffix = if (thumbnail) IMAGE_THUMBNAIL_SUFFIX else IMAGE_ORIGINAL_SUFFIX
    return "$IMAGE_CACHE_FILE_PREFIX$memoKey.$token.$suffix"
}

/**
 * 删除 [directory] 中属于 [memoKey] 的图片缓存文件。
 *
 * [keepToken] 为 null 时删除全部令牌；否则只保留该令牌的原图与缩略图。
 * 旧格式 `memoisle-{id}.image` / `.thumbnail.webp` 总会删除；
 * 待上传原图（文件名含 `.pending.`）和录音缓存不受影响。
 */
internal fun removeImageCacheFiles(directory: Path, memoKey: String, keepToken: String?) {
    if (!Files.isDirectory(directory)) {
        return
    }
    val prefix = "$IMAGE_CACHE_FILE_PREFIX$memoKey."
    val targets = runCatching {
        Files.list(directory).use { stream ->
            stream.filter { path ->
                val name = path.fileName.toString()
                if (!name.startsWith(prefix) || ".pending." in name) {
                    return@filter false
                }
                val rest = name.removePrefix(prefix)
                val token = when {
                    rest == IMAGE_ORIGINAL_SUFFIX || rest == IMAGE_THUMBNAIL_SUFFIX -> return@filter true
                    rest.endsWith(".$IMAGE_ORIGINAL_SUFFIX") -> rest.removeSuffix(".$IMAGE_ORIGINAL_SUFFIX")
                    rest.endsWith(".$IMAGE_THUMBNAIL_SUFFIX") -> rest.removeSuffix(".$IMAGE_THUMBNAIL_SUFFIX")
                    else -> return@filter false
                }
                // 令牌不含点号；带点号的说明是别的文件，不碰。
                '.' !in token && token != keepToken
            }.toList()
        }
    }.getOrDefault(emptyList())
    targets.forEach { path -> runCatching { Files.deleteIfExists(path) } }
}

/**
 * 一次列目录，删除 [keys] 中任一条目的全部图片缓存文件（所有令牌及旧格式文件名）。
 *
 * 文件名规则与 [removeImageCacheFiles] 一致：默认不碰待上传原图（含 `.pending.`）和录音；
 * 只有 clientId 在 [pendingClientIds] 中时，才删除对应的 `memoisle-{clientId}.pending.*`。
 */
internal fun removeImageCacheFilesForKeys(
    directory: Path,
    keys: Set<String>,
    pendingClientIds: Set<String> = emptySet(),
) {
    if ((keys.isEmpty() && pendingClientIds.isEmpty()) || !Files.isDirectory(directory)) {
        return
    }
    val targets = runCatching {
        Files.list(directory).use { stream ->
            stream.filter { path ->
                val name = path.fileName.toString()
                if (!name.startsWith(IMAGE_CACHE_FILE_PREFIX)) {
                    return@filter false
                }
                val rest = name.removePrefix(IMAGE_CACHE_FILE_PREFIX)
                if (".pending." in rest) {
                    return@filter rest.substringBefore(".pending.") in pendingClientIds
                }
                val stem = when {
                    rest.endsWith(".$IMAGE_ORIGINAL_SUFFIX") -> rest.removeSuffix(".$IMAGE_ORIGINAL_SUFFIX")
                    rest.endsWith(".$IMAGE_THUMBNAIL_SUFFIX") -> rest.removeSuffix(".$IMAGE_THUMBNAIL_SUFFIX")
                    else -> return@filter false
                }
                // 旧格式：stem 就是 key；新格式：stem 为 `{key}.{token}`，令牌不含点号。
                stem in keys || ('.' in stem && stem.substringBeforeLast('.') in keys)
            }.toList()
        }
    }.getOrDefault(emptyList())
    targets.forEach { path -> runCatching { Files.deleteIfExists(path) } }
}

/** 仓库内存缓存上限：约 48 MB，覆盖一屏多的原图与大量缩略图。 */
private const val IMAGE_MEMORY_CACHE_MAX_BYTES = 48L * 1024 * 1024

/**
 * 按值字节数淘汰最久未访问条目的 LRU。
 *
 * 不用 android.util.LruCache，是为了让仓库保持可在纯 JVM 单测里运行。
 * 调用方已经在 imageCacheLock 下访问，这里不再加锁。
 */
internal class ByteBoundedLruCache(private val maxBytes: Long) {
    private val entries = LinkedHashMap<String, ByteArray>(16, 0.75f, true)
    private var totalBytes = 0L

    operator fun get(key: String): ByteArray? = entries[key]

    operator fun set(key: String, value: ByteArray) {
        entries.put(key, value)?.let { totalBytes -= it.size }
        totalBytes += value.size
        val iterator = entries.entries.iterator()
        while (totalBytes > maxBytes && entries.size > 1 && iterator.hasNext()) {
            val eldest = iterator.next()
            if (eldest.key == key) {
                continue
            }
            totalBytes -= eldest.value.size
            iterator.remove()
        }
    }

    fun remove(key: String) {
        entries.remove(key)?.let { totalBytes -= it.size }
    }

    /** 删除以 [prefix] 开头、且不在 [keep] 中的条目，同时扣减字节计数。 */
    fun removeByPrefix(prefix: String, keep: Set<String> = emptySet()) {
        val iterator = entries.entries.iterator()
        while (iterator.hasNext()) {
            val entry = iterator.next()
            if (entry.key.startsWith(prefix) && entry.key !in keep) {
                totalBytes -= entry.value.size
                iterator.remove()
            }
        }
    }

    /** 删除属于 [owners] 的条目：键形如 `{owner}:{token}:{slot}`，等价于对每个 owner 调 removeByPrefix("$owner:")。 */
    fun removeByOwners(owners: Set<String>) {
        if (owners.isEmpty()) {
            return
        }
        val iterator = entries.entries.iterator()
        while (iterator.hasNext()) {
            val entry = iterator.next()
            if (ownedByAny(entry.key, owners)) {
                totalBytes -= entry.value.size
                iterator.remove()
            }
        }
    }

    private fun ownedByAny(key: String, owners: Set<String>): Boolean {
        var index = key.indexOf(':')
        while (index >= 0) {
            if (key.substring(0, index) in owners) {
                return true
            }
            index = key.indexOf(':', index + 1)
        }
        return false
    }

    fun size(): Int = entries.size

    fun totalBytes(): Long = totalBytes

    fun clear() {
        entries.clear()
        totalBytes = 0
    }
}
