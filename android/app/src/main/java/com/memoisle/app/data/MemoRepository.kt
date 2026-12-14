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
    }

    fun unsyncedCount(): Int {
        return database.loadMemos().count { memo -> memo.syncState != SyncState.SYNCED }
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
                val pendingResult = syncPendingInternal(expectedUserId)
                if (!isActiveFor(expectedUserId)) {
                    return@withLock SyncResult(
                        hasRetryableFailure = pendingResult.hasRetryableFailure,
                        wasCancelledForUserSwitch = true,
                    )
                }
                if (!pullRemoteChanges(expectedUserId)) {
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

    private fun pullRemoteChanges(expectedUserId: String?): Boolean {
        // 没有游标时通过增量接口完整遍历一次，建立后续刷新使用的本地游标。
        val initialCursor = database.loadSyncCursor()
        var cursor = initialCursor
        val remoteIds = if (initialCursor == null) mutableSetOf<String>() else null
        var hasMore: Boolean
        do {
            if (!isActiveFor(expectedUserId)) {
                return false
            }
            val response = api.syncChanges(cursor = cursor, limit = SYNC_PAGE_SIZE)
            response.items.forEach { memo ->
                memo.id?.let { remoteIds?.add(it) }
                writeIfActive(expectedUserId) { database.upsertRemote(memo) }
            }
            response.deletedItems.forEach { deletion ->
                database.loadMemos().filter { it.matchesDeletion(deletion) }.forEach { memo ->
                    writeIfActive(expectedUserId) { removeLocalMemo(memo) }
                }
            }
            cursor = response.cursor
            hasMore = response.hasMore ?: (response.items.size + response.deletedItems.size == SYNC_PAGE_SIZE)
        } while (hasMore)

        if (!isActiveFor(expectedUserId)) {
            return false
        }
        if (remoteIds != null) {
            // 仅清理已经同步过的远端条目，避免误删离线新建或失败待重试内容。
            database.loadMemos()
                .filter { memo -> memo.syncState == SyncState.SYNCED }
                .missingFromRemote(remoteIds)
                .forEach { memo ->
                    writeIfActive(expectedUserId) { removeLocalMemo(memo) }
                }
        }
        return writeIfActive(expectedUserId) { database.saveSyncCursor(requireNotNull(cursor)) }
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
                memo.localAudioPath?.let { path ->
                    runCatching { java.io.File(path).delete() }
                }
                deleteCachedImages(memo)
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
            memo.localAudioPath?.let { path ->
                runCatching { java.io.File(path).delete() }
            }
            deleteCachedImages(memo)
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
     * 缩略图接口不可用时回退到原图，避免旧条目在列表里一直显示占位图。
     */
    suspend fun loadMemoImage(memo: Memo, thumbnail: Boolean): ByteArray {
        return withContext(Dispatchers.IO) {
            val key = imageCacheKey(memo, thumbnail)
            synchronized(imageCacheLock) { imageBytesCache[key] }?.let { return@withContext it }
            // 尚未同步的图片优先用本机待上传原图（包括已建条目但原图还没传上去的情况）。
            val pending = if (memo.syncState != SyncState.SYNCED) pendingImageFile(memo) else null
            val bytes = if (pending != null) {
                Files.readAllBytes(pending)
            } else if (memo.id == null) {
                // 离线草稿找不到原图，说明文件已经丢失，不能再补传。
                throw PendingImageMissingException()
            } else {
                val cachedFile = imageCacheFile(memo, thumbnail)
                val cached = if (Files.isRegularFile(cachedFile)) {
                    runCatching { Files.readAllBytes(cachedFile) }.getOrNull()
                } else {
                    null
                }
                cached ?: downloadMemoImage(memo, thumbnail)
            }
            synchronized(imageCacheLock) { imageBytesCache[key] = bytes }
            bytes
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
                imageBytesCache["${localMemo.clientId}:f"] = bytes
                imageBytesCache["${localMemo.clientId}:t"] = bytes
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
                database.updateSyncState(localMemo.clientId, SyncState.FAILED)
                publishLocalSnapshot()
                requestBackgroundSync()
                throw error
            }
        }
    }

    private fun cacheUploadedImage(memo: Memo, bytes: ByteArray) {
        val target = imageCacheFile(memo, thumbnail = false)
        runCatching {
            Files.createDirectories(target.parent)
            Files.write(target, bytes)
        }
        synchronized(imageCacheLock) {
            imageBytesCache.remove("${memo.clientId}:f")
            imageBytesCache.remove("${memo.clientId}:t")
            imageBytesCache["${memo.id ?: memo.clientId}:f"] = bytes
            imageBytesCache["${memo.id ?: memo.clientId}:t"] = bytes
        }
    }

    private fun downloadMemoImage(memo: Memo, thumbnail: Boolean): ByteArray {
        val remoteId = (memo.id ?: throw UiTextException(UiText.res(R.string.error_image_view_needs_sync)))
        val bytes = try {
            api.fetchMemoImage(remoteId, thumbnail)
        } catch (error: ApiException) {
            if (thumbnail && error.statusCode == 404) {
                api.fetchMemoImage(remoteId, thumbnail = false)
            } else {
                throw error
            }
        }
        if (!thumbnail) {
            val target = imageCacheFile(memo, thumbnail = false)
            runCatching {
                Files.createDirectories(target.parent)
                Files.write(target, bytes)
            }
        }
        return bytes
    }

    private fun imageCacheFile(memo: Memo, thumbnail: Boolean): Path {
        val key = memo.id ?: memo.clientId
        val suffix = if (thumbnail) "thumbnail.webp" else "image"
        return cacheDirectory.resolve("memoisle-$key.$suffix")
    }

    private fun imageCacheKey(memo: Memo, thumbnail: Boolean): String {
        val key = memo.id ?: memo.clientId
        return "$key:${if (thumbnail) "t" else "f"}"
    }

    /** 上传失败后保留的原图，客户端重新联网时继续补传；按当前账号隔离。 */
    private fun pendingImageFile(memo: Memo): Path? = pendingImages.find(activeUserId, memo.clientId)

    private fun deleteCachedImages(memo: Memo) {
        val key = memo.id ?: memo.clientId
        synchronized(imageCacheLock) {
            imageBytesCache.remove("$key:f")
            imageBytesCache.remove("$key:t")
            imageBytesCache.remove("${memo.clientId}:f")
            imageBytesCache.remove("${memo.clientId}:t")
        }
        removeFileQuietly(imageCacheFile(memo, thumbnail = false))
        removeFileQuietly(imageCacheFile(memo, thumbnail = true))
        pendingImageFile(memo)?.let(pendingImages::delete)
    }

    /** 跨设备永久删除同时清理记录、录音、原图、缩略图及上传失败缓存。 */
    private fun removeLocalMemo(memo: Memo) {
        database.deleteByClientId(memo.clientId)
        memo.localAudioPath?.let { removeFileQuietly(Paths.get(it)) }
        deleteCachedImages(memo)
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
                }
                val reconciledMemo = remoteMemo.copy(localAudioPath = localAudioPath)
                val written = writeIfActive(expectedUserId) {
                    if (isCreate) {
                        database.reconcileCreatedMemo(memo.clientId, reconciledMemo)
                    } else {
                        database.upsert(reconciledMemo)
                    }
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
                    database.updateSyncState(memo.clientId, SyncState.FAILED)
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

    fun clear() {
        entries.clear()
        totalBytes = 0
    }
}
