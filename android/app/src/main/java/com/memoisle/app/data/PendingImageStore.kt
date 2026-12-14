package com.memoisle.app.data

import com.memoisle.app.R
import com.memoisle.app.ui.UiText
import com.memoisle.app.ui.UiTextException
import com.memoisle.app.ui.UiTextStateException
import java.io.IOException
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption

/** 写入待上传图片时，在图片大小之外至少要保留的剩余空间。 */
internal const val PENDING_IMAGE_SPACE_MARGIN_BYTES = 8L * 1024 * 1024

private const val ANONYMOUS_USER_DIRECTORY = "_anonymous"
private const val TEMP_SUFFIX = ".tmp"

/**
 * 离线收藏图片的原图存放处。
 *
 * 以前放在 cacheDir，系统空间紧张时会被清理，补传时找不到原图。
 * 现在放在持久化目录（由调用方传入 noBackupFilesDir 下的子目录），按账号分目录存放，
 * 服务端确认上传并写库后才删除。只依赖 java.nio，可以直接在 JVM 单测里使用。
 *
 * @param root 持久化根目录，文件存放在 `root/<userId>/<clientId>.<扩展名>`。
 * @param legacyDir 升级前存放待上传图片的旧缓存目录，只用于查找和删除旧文件。
 * @param usableSpace 读取目录所在分区的可用字节数；测试可替换。
 */
class PendingImageStore(
    private val root: Path,
    private val legacyDir: Path? = null,
    private val usableSpace: (Path) -> Long = { path -> path.toFile().usableSpace },
) {
    fun fileFor(userId: String?, clientId: String, mimeType: String?): Path {
        val extension = imageFileExtensionForMimeType(mimeType) ?: "image"
        return userDirectory(userId).resolve("${safeSegment(clientId)}.$extension")
    }

    /**
     * 写入待上传原图：先检查剩余空间，再写临时文件并移动到正式位置。
     * 空间不足或写入失败时删除临时文件，抛出带「存储空间不足」文案的异常。
     */
    fun write(userId: String?, clientId: String, mimeType: String?, bytes: ByteArray): Path {
        val target = fileFor(userId, clientId, mimeType)
        val temp = target.resolveSibling(target.fileName.toString() + TEMP_SUFFIX)
        try {
            Files.createDirectories(target.parent)
            val available = runCatching { usableSpace(target.parent) }.getOrDefault(Long.MAX_VALUE)
            // File.getUsableSpace 取不到时返回 0，此时不拦截，交给实际写入判断。
            if (available > 0 && available < bytes.size + PENDING_IMAGE_SPACE_MARGIN_BYTES) {
                throw storageFull(null)
            }
            Files.write(temp, bytes)
            try {
                Files.move(temp, target, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
            } catch (_: AtomicMoveNotSupportedException) {
                Files.move(temp, target, StandardCopyOption.REPLACE_EXISTING)
            }
            return target
        } catch (error: IOException) {
            runCatching { Files.deleteIfExists(temp) }
            throw storageFull(error)
        } catch (error: UiTextException) {
            runCatching { Files.deleteIfExists(temp) }
            throw error
        }
    }

    /** 先查当前账号的持久化目录，找不到再查升级前留在旧缓存目录里的文件。 */
    fun find(userId: String?, clientId: String): Path? {
        val prefix = "${safeSegment(clientId)}."
        listFiles(userDirectory(userId))
            .firstOrNull { path ->
                val name = path.fileName.toString()
                name.startsWith(prefix) && !name.endsWith(TEMP_SUFFIX) && Files.isRegularFile(path)
            }
            ?.let { return it }
        val legacy = legacyDir ?: return null
        val legacyPrefix = "memoisle-$clientId.pending."
        return listFiles(legacy).firstOrNull { path ->
            path.fileName.toString().startsWith(legacyPrefix) && Files.isRegularFile(path)
        }
    }

    fun delete(path: Path) {
        runCatching { Files.deleteIfExists(path) }
    }

    /** 删除某个账号的全部待上传图片，账号切换或退出登录时与本地数据库一起清理。 */
    fun clearUser(userId: String?) {
        val directory = userDirectory(userId)
        if (!Files.isDirectory(directory)) {
            return
        }
        runCatching {
            Files.walk(directory).use { stream ->
                stream.sorted(Comparator.reverseOrder()).forEach { path ->
                    runCatching { Files.deleteIfExists(path) }
                }
            }
        }
    }

    private fun userDirectory(userId: String?): Path {
        val segment = userId?.takeIf { it.isNotBlank() }?.let(::safeSegment) ?: ANONYMOUS_USER_DIRECTORY
        return root.resolve(segment)
    }

    private fun listFiles(directory: Path): List<Path> {
        if (!Files.isDirectory(directory)) {
            return emptyList()
        }
        return runCatching {
            Files.newDirectoryStream(directory).use { stream -> stream.toList() }
        }.getOrDefault(emptyList())
    }

    private fun storageFull(cause: Throwable?): UiTextException {
        return UiTextException(UiText.res(R.string.error_image_storage_full), cause)
    }
}

/** 路径段只保留字母、数字、`-`、`_`，避免账号或条目标识里出现 `/`、`..`。 */
internal fun safeSegment(value: String): String {
    val cleaned = value.map { char ->
        if (char.isLetterOrDigit() && char.code < 128 || char == '-' || char == '_') char else '_'
    }.joinToString("")
    return cleaned.ifEmpty { "_" }.take(128)
}

/** 本机待上传原图不见了：不能补传，也不能当成已同步。 */
class PendingImageMissingException :
    UiTextStateException(UiText.res(R.string.error_image_pending_missing))
