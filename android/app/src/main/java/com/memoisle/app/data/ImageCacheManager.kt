package com.memoisle.app.data

import java.nio.file.Files
import java.nio.file.Path

private const val IMAGE_CACHE_FILE_PREFIX = "memoisle-"
private const val IMAGE_ORIGINAL_SUFFIX = "image"
private const val IMAGE_THUMBNAIL_SUFFIX = "thumbnail.webp"

/** 仓库内存缓存上限：约 48 MB，覆盖一屏多的原图与大量缩略图。 */
private const val IMAGE_MEMORY_CACHE_MAX_BYTES = 48L * 1024 * 1024

internal class ImageCacheManager(
    private val cacheDirectory: Path,
) {
    private val imageCacheLock = Any()
    // 按字节计的 LRU：以前是无上限 map，浏览越多占用越大。
    // 被淘汰的图片下次会从磁盘缓存或网络重新读取。
    private val imageBytesCache = ByteBoundedLruCache(IMAGE_MEMORY_CACHE_MAX_BYTES)

    fun get(key: String): ByteArray? = synchronized(imageCacheLock) { imageBytesCache[key] }

    fun put(key: String, bytes: ByteArray) {
        synchronized(imageCacheLock) { imageBytesCache[key] = bytes }
    }

    fun putOriginalAndThumbnail(memo: Memo, bytes: ByteArray) {
        synchronized(imageCacheLock) {
            imageBytesCache[imageCacheKey(memo, thumbnail = false)] = bytes
            imageBytesCache[imageCacheKey(memo, thumbnail = true)] = bytes
        }
    }

    fun imageCacheFile(memo: Memo, thumbnail: Boolean): Path {
        return cacheDirectory.resolve(
            imageCacheFileName(memo.id ?: memo.clientId, imageCacheToken(memo), thumbnail),
        )
    }

    fun imageCacheKey(memo: Memo, thumbnail: Boolean): String {
        val key = memo.id ?: memo.clientId
        return "$key:${imageCacheToken(memo)}:${if (thumbnail) "t" else "f"}"
    }

    /**
     * 下载结果按当前令牌写入内存和磁盘：缩略图与原图都落盘，重启后同一版本直接命中。
     * 缩略图接口回退到原图时，两个槽位写同一份字节，保证列表与详情内容一致。
     */
    fun storeDownloadedImage(memo: Memo, thumbnail: Boolean, bytes: ByteArray, isOriginal: Boolean) {
        val slots = if (thumbnail && isOriginal) listOf(false, true) else listOf(thumbnail)
        slots.forEach { slotIsThumbnail ->
            val target = imageCacheFile(memo, slotIsThumbnail)
            runCatching {
                Files.createDirectories(target.parent)
                Files.write(target, bytes)
            }
        }
        synchronized(imageCacheLock) {
            slots.forEach { slotIsThumbnail ->
                imageBytesCache[imageCacheKey(memo, slotIsThumbnail)] = bytes
            }
        }
    }

    fun cacheUploadedImage(memo: Memo, bytes: ByteArray, localClientId: String = memo.clientId) {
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

    /** 清掉该条目不是当前令牌的内存与磁盘图片缓存，保留待上传原图和录音。 */
    fun evictStaleImages(memo: Memo) {
        val key = memo.id ?: memo.clientId
        synchronized(imageCacheLock) {
            imageBytesCache.removeByPrefix(
                "$key:",
                keep = setOf(imageCacheKey(memo, thumbnail = false), imageCacheKey(memo, thumbnail = true)),
            )
        }
        removeImageCacheFiles(cacheDirectory, key, keepToken = imageCacheToken(memo))
    }

    /**
     * 批量清理已删除条目的内存与磁盘图片缓存（所有令牌及旧格式文件名）。
     * 只有 clientId 在 [pendingClientIds] 中时，才删除对应的待上传原图缓存文件。
     */
    fun removeCachedImages(keys: Set<String>, pendingClientIds: Set<String> = emptySet()) {
        synchronized(imageCacheLock) {
            imageBytesCache.removeByOwners(keys)
        }
        removeImageCacheFilesForKeys(cacheDirectory, keys, pendingClientIds)
    }

    fun clear() {
        synchronized(imageCacheLock) { imageBytesCache.clear() }
    }
}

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
