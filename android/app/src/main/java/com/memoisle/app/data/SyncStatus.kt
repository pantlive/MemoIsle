package com.memoisle.app.data

import com.memoisle.app.R
import com.memoisle.app.network.ApiException
import com.memoisle.app.ui.UiText
import com.memoisle.app.ui.UiTextStateException

/** 顶栏同步入口展示的总体状态，优先级：冲突 > 失败 > 同步中 > 等待上传 > 已同步。 */
enum class SyncOverallState {
    SYNCED,
    SYNCING,
    PENDING,
    FAILED,
    CONFLICT,
}

/** 仓库层记录的同步过程信息；最近成功时间持久化在本机数据库里。 */
data class SyncActivity(
    val isSyncing: Boolean = false,
    val lastSuccessAt: String? = null,
    val lastErrorCode: String? = null,
)

data class SyncStatusSummary(
    val pendingCount: Int,
    val failedCount: Int,
    val conflictCount: Int,
    val isSyncing: Boolean,
    val lastSuccessAt: String?,
    val lastErrorCode: String?,
) {
    val state: SyncOverallState
        get() = when {
            conflictCount > 0 -> SyncOverallState.CONFLICT
            failedCount > 0 -> SyncOverallState.FAILED
            isSyncing -> SyncOverallState.SYNCING
            pendingCount > 0 -> SyncOverallState.PENDING
            else -> SyncOverallState.SYNCED
        }

    /** 角标数字：所有还没和服务端一致的条目。 */
    val badgeCount: Int get() = pendingCount + failedCount + conflictCount

    /** 需要用户处理（失败或冲突）时角标用醒目颜色。 */
    val needsAttention: Boolean get() = failedCount > 0 || conflictCount > 0
}

fun List<Memo>.syncStatusSummary(activity: SyncActivity = SyncActivity()): SyncStatusSummary =
    SyncStatusSummary(
        pendingCount = count { it.syncState == SyncState.PENDING },
        failedCount = count { it.syncState == SyncState.FAILED },
        conflictCount = count { it.syncState == SyncState.CONFLICT },
        isSyncing = activity.isSyncing,
        lastSuccessAt = activity.lastSuccessAt,
        lastErrorCode = activity.lastErrorCode,
    )

/** 失败任务按要上传的内容分类，面板里分别显示图标与说明。 */
enum class UploadKind {
    IMAGE,
    AUDIO,
    CONTENT,
}

fun Memo.uploadKind(): UploadKind = when {
    // 与同步逻辑一致：新建的图片条目、或服务端还没有图片的条目都要上传原图。
    type == TYPE_IMAGE && (id == null || imageMimeType == null) -> UploadKind.IMAGE
    // 本机录音还没确认上传：没有远端 id，或服务端还没返回录音大小。
    localAudioPath != null && (id == null || audioSizeBytes == null) -> UploadKind.AUDIO
    else -> UploadKind.CONTENT
}

data class FailedUpload(
    val memo: Memo,
    val kind: UploadKind,
    val reasonCode: String,
) {
    /** 原图或录音已丢失时重试没有意义，界面只提供取消。 */
    val canRetry: Boolean get() = isRetryableFailureCode(reasonCode)
}

/** 失败任务列表：图片、录音在前，同类按更新时间倒序。 */
fun List<Memo>.failedUploads(): List<FailedUpload> =
    filter { it.syncState == SyncState.FAILED }
        .map { memo -> FailedUpload(memo, memo.uploadKind(), memo.syncError ?: SyncFailureCode.UNKNOWN) }
        .sortedWith(compareBy<FailedUpload> { it.kind.ordinal }.thenByDescending { it.memo.updatedAt })

/** 只保留仍在失败状态的选中项，避免对已经成功或已删除的条目做批量操作。 */
fun List<FailedUpload>.selectedClientIds(selected: Set<String>): List<String> =
    map { it.memo.clientId }.filter { it in selected }

object SyncFailureCode {
    const val NETWORK = "network"
    const val SERVER = "server"
    const val AUTH = "auth"
    const val REJECTED = "rejected"
    const val TOO_LARGE = "too_large"
    const val IMAGE_MISSING = "image_missing"
    const val AUDIO_MISSING = "audio_missing"
    const val UNKNOWN = "unknown"
}

/**
 * 把失败归成少量原因代码写进本机数据库，不保存服务端原始响应，避免把内部信息留在设备上。
 *
 * [statusCode] 为 null 表示没有拿到 HTTP 响应（断网、超时等）。
 */
fun syncFailureCode(
    statusCode: Int?,
    imageMissing: Boolean = false,
    audioMissing: Boolean = false,
): String = when {
    imageMissing -> SyncFailureCode.IMAGE_MISSING
    audioMissing -> SyncFailureCode.AUDIO_MISSING
    statusCode == null -> SyncFailureCode.NETWORK
    statusCode == 401 || statusCode == 403 -> SyncFailureCode.AUTH
    statusCode == 413 -> SyncFailureCode.TOO_LARGE
    statusCode == 408 || statusCode == 429 || statusCode >= 500 -> SyncFailureCode.SERVER
    statusCode in 400..499 -> SyncFailureCode.REJECTED
    else -> SyncFailureCode.UNKNOWN
}

/** 把同步过程中的异常映射成原因代码；仓库与同步处理器共用。 */
internal fun syncFailureCodeFor(error: Throwable): String = when (error) {
    is PendingImageMissingException -> syncFailureCode(null, imageMissing = true)
    is java.nio.file.NoSuchFileException -> syncFailureCode(null, audioMissing = true)
    is ApiException -> syncFailureCode(error.statusCode)
    is UiTextStateException -> SyncFailureCode.SERVER
    else -> syncFailureCode(null)
}

fun isRetryableFailureCode(code: String?): Boolean =
    code != SyncFailureCode.IMAGE_MISSING && code != SyncFailureCode.AUDIO_MISSING

fun syncFailureLabel(code: String?): UiText = UiText.res(
    when (code) {
        SyncFailureCode.NETWORK -> R.string.sync_failure_network
        SyncFailureCode.SERVER -> R.string.sync_failure_server
        SyncFailureCode.AUTH -> R.string.sync_failure_auth
        SyncFailureCode.REJECTED -> R.string.sync_failure_rejected
        SyncFailureCode.TOO_LARGE -> R.string.sync_failure_too_large
        SyncFailureCode.IMAGE_MISSING -> R.string.sync_failure_image_missing
        SyncFailureCode.AUDIO_MISSING -> R.string.sync_failure_audio_missing
        else -> R.string.sync_failure_unknown
    },
)

fun syncOverallStateLabel(state: SyncOverallState): UiText = UiText.res(
    when (state) {
        SyncOverallState.SYNCED -> R.string.sync_state_synced
        SyncOverallState.SYNCING -> R.string.sync_state_syncing
        SyncOverallState.PENDING -> R.string.sync_state_pending
        SyncOverallState.FAILED -> R.string.sync_state_failed
        SyncOverallState.CONFLICT -> R.string.sync_state_conflict
    },
)

fun uploadKindLabel(kind: UploadKind): UiText = UiText.res(
    when (kind) {
        UploadKind.IMAGE -> R.string.upload_kind_image
        UploadKind.AUDIO -> R.string.upload_kind_audio
        UploadKind.CONTENT -> R.string.upload_kind_content
    },
)
