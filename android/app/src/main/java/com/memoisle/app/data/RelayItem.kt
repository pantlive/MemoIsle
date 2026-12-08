package com.memoisle.app.data

import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import org.json.JSONObject
import com.memoisle.app.R
import com.memoisle.app.ui.UiText

/** 与服务端一致：文本 100 KB（UTF-8 字节），文件 20 MB，长轮询每次最多 25 秒。 */
const val RELAY_MAX_TEXT_BYTES = 100 * 1024
const val RELAY_MAX_FILE_BYTES = 20L * 1024 * 1024
const val RELAY_WAIT_SECONDS = 25
const val RELAY_DEVICE_WEB = "web"
const val RELAY_DEVICE_ANDROID = "android"

/**
 * 一条待接收的中转内容。服务端只在内存里暂放，10 分钟内可重复获取。
 * 文本直接带上 [text]，文件需要再调下载接口；到期或主动忽略后删除。
 */
data class RelayItem(
    val id: String,
    val kind: String,
    val source: String,
    val target: String,
    val filename: String?,
    val mimeType: String?,
    val size: Long,
    val createdAt: String,
    val expiresAt: String,
    /** 剩余有效秒数，倒计时以它为准，不受两端时钟偏差影响。 */
    val expiresIn: Int,
    val text: String?,
) {
    val isText: Boolean get() = kind == "text"
    val isImage: Boolean get() = kind == "file" && mimeType.orEmpty().substringBefore(';')
        .trim().startsWith("image/", ignoreCase = true)

    companion object {
        fun fromJson(json: JSONObject): RelayItem = RelayItem(
            id = json.getString("id"),
            kind = json.getString("kind"),
            source = json.getString("source"),
            target = json.getString("target"),
            filename = json.optNullableString("filename"),
            mimeType = json.optNullableString("mime_type"),
            size = json.getLong("size"),
            createdAt = json.getString("created_at"),
            expiresAt = json.getString("expires_at"),
            expiresIn = json.optInt("expires_in", 0).coerceAtLeast(0),
            text = json.optNullableString("text"),
        )
    }
}

private fun JSONObject.optNullableString(name: String): String? =
    if (!has(name) || isNull(name)) null else getString(name)

/** 找出本轮新出现的条目，移除和重新排序都不会触发提醒。 */
fun newRelayIds(prev: Collection<String>, next: Collection<String>): Set<String> =
    next.toSet() - prev.toSet()

fun relayDeviceLabel(device: String): UiText = when (device) {
    RELAY_DEVICE_WEB -> UiText.res(R.string.relay_device_web)
    RELAY_DEVICE_ANDROID -> UiText.res(R.string.relay_device_android)
    else -> UiText.plain(device)
}

/** 发送前在本地挡住超限文本，返回提示；可以发送时返回 null。 */
fun relayTextError(text: String): UiText? = when {
    text.isBlank() -> UiText.res(R.string.relay_error_text_empty)
    text.toByteArray(Charsets.UTF_8).size > RELAY_MAX_TEXT_BYTES -> UiText.res(R.string.relay_error_text_too_large)
    else -> null
}

/** size 未知时传 null，读取时再按 [RELAY_MAX_FILE_BYTES] 截断检查。 */
fun relayFileError(name: String, size: Long?): UiText? = when {
    size == null -> null
    size <= 0 -> UiText.res(R.string.relay_error_file_empty, name)
    size > RELAY_MAX_FILE_BYTES -> UiText.res(R.string.relay_error_file_too_large, name, formatRelayBytes(size))
    else -> null
}

fun formatRelayBytes(size: Long): String = when {
    size < 1024 -> "$size B"
    size < 1024 * 1024 -> String.format(Locale.ROOT, if (size < 10 * 1024) "%.1f KB" else "%.0f KB", size / 1024.0)
    else -> String.format(Locale.ROOT, "%.1f MB", size / 1024.0 / 1024.0)
}

/** 剩余有效时间，如「9:58」；到期返回「已过期」。 */
fun formatRelayRemaining(seconds: Long): UiText {
    if (seconds <= 0) return UiText.res(R.string.common_expired)
    return UiText.plain("${seconds / 60}:${(seconds % 60).toString().padStart(2, '0')}")
}

fun relayImageExtension(mime: String?): String = when (
    mime.orEmpty().substringBefore(';').trim().lowercase(Locale.ROOT)
) {
    "image/png" -> "png"
    "image/jpeg", "image/jpg" -> "jpg"
    "image/gif" -> "gif"
    "image/webp" -> "webp"
    "image/bmp" -> "bmp"
    "image/svg+xml" -> "svg"
    "image/heic" -> "heic"
    "image/heif" -> "heif"
    else -> "png"
}

private const val RELAY_DOWNLOAD_NAME_MAX = 120
private const val RELAY_DOWNLOAD_NAME_DEFAULT = "memoisle-relay"
private val RELAY_UNSAFE_FILENAME = Regex("""[/\\:*?"<>|\p{Cntrl}]""")

/** 写入「下载」文件夹用的安全文件名：去掉非法字符，过长时截断并保留扩展名。 */
fun relayDownloadFileName(filename: String?, mimeType: String?): String {
    var name = filename.orEmpty().replace(RELAY_UNSAFE_FILENAME, "_").trim().trim('.')
    if (name.isEmpty()) name = RELAY_DOWNLOAD_NAME_DEFAULT
    val mime = mimeType.orEmpty().substringBefore(';').trim()
    val isImage = mime.startsWith("image/", ignoreCase = true)
    val extension = name.substringAfterLast('.', missingDelimiterValue = "")
    if (isImage && extension.isEmpty()) {
        name = "$name.${relayImageExtension(mimeType)}"
    }
    if (name.length <= RELAY_DOWNLOAD_NAME_MAX) return name
    val dot = name.lastIndexOf('.')
    if (dot <= 0 || dot == name.lastIndex) return name.take(RELAY_DOWNLOAD_NAME_MAX)
    val ext = name.substring(dot)
    val maxStem = (RELAY_DOWNLOAD_NAME_MAX - ext.length).coerceAtLeast(1)
    val stem = name.take(maxStem).trimEnd('.', ' ').ifEmpty { RELAY_DOWNLOAD_NAME_DEFAULT }
    val combined = stem + ext
    return if (combined.length <= RELAY_DOWNLOAD_NAME_MAX) combined else combined.take(RELAY_DOWNLOAD_NAME_MAX)
}

/** MediaStore 只要主类型，空值按通用二进制处理。 */
fun relayDownloadMimeType(mimeType: String?): String {
    val trimmed = mimeType.orEmpty().substringBefore(';').trim()
    return trimmed.ifEmpty { "application/octet-stream" }
}

fun relayClipboardImageName(mimeType: String?, timeMillis: Long): String {
    val stamp = Instant.ofEpochMilli(timeMillis)
        .atZone(ZoneId.systemDefault())
        .format(CLIPBOARD_IMAGE_TIME)
    return "clipboard-$stamp.${relayImageExtension(mimeType)}"
}

private val CLIPBOARD_IMAGE_TIME: DateTimeFormatter =
    DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss", Locale.ROOT)
