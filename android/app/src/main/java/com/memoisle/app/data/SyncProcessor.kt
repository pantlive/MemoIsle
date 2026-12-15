package com.memoisle.app.data

import com.memoisle.app.R
import com.memoisle.app.network.ApiException
import com.memoisle.app.network.MemoApiClient
import com.memoisle.app.ui.UiText
import com.memoisle.app.ui.UiTextStateException
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.Paths

private const val SYNC_PAGE_SIZE = 100

internal class SyncProcessor(
    private val database: MemoDatabaseHelper,
    private val api: MemoApiClient,
    private val pendingImages: PendingImageStore,
    private val imageCache: ImageCacheManager,
    private val isActiveFor: (String?) -> Boolean,
    private val writeIfActive: (String?, () -> Unit) -> Boolean,
    private val removeLocalMemo: (Memo) -> Unit,
    private val removeLocalAttachments: (Collection<Memo>) -> Unit,
    private val pendingImageFile: (Memo) -> Path?,
    private val buildConflictMemo: (Memo, Memo) -> Memo,
) {
    fun syncPendingInternal(expectedUserId: String?): SyncResult {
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
                    uploadedImageBytes?.let { bytes ->
                        imageCache.cacheUploadedImage(reconciledMemo, bytes, memo.clientId)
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
                    database.updateSyncState(memo.clientId, SyncState.FAILED, syncFailureCodeFor(error))
                }) {
                    // 原图丢失无法靠重试恢复，不让后台任务无限重试。
                    hasRetryableFailure = hasRetryableFailure ||
                        (error !is PendingImageMissingException && isRetryable(error))
                }
            }
        }
        return SyncResult(hasRetryableFailure = hasRetryableFailure)
    }

    fun pullRemoteChanges(expectedUserId: String?): Boolean {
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
            staleImageMemos.forEach(imageCache::evictStaleImages)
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

    private fun isRetryable(error: Throwable): Boolean {
        return when (error) {
            is ApiException -> error.statusCode == 408 ||
                error.statusCode == 429 ||
                error.statusCode >= 500
            else -> true
        }
    }
}
