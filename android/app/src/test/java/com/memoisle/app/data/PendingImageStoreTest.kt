package com.memoisle.app.data

import com.memoisle.app.R
import com.memoisle.app.ui.UiText
import com.memoisle.app.ui.UiTextException
import java.nio.file.Files
import java.nio.file.Path
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test

class PendingImageStoreTest {
    private lateinit var base: Path
    private lateinit var root: Path
    private lateinit var legacy: Path

    @Before
    fun setUp() {
        base = Files.createTempDirectory("pending-image-store")
        root = base.resolve("files/pending-images")
        legacy = base.resolve("cache")
        Files.createDirectories(legacy)
    }

    @After
    fun tearDown() {
        Files.walk(base).use { stream ->
            stream.sorted(Comparator.reverseOrder()).forEach { Files.deleteIfExists(it) }
        }
    }

    @Test
    fun writtenImageSurvivesClearingLegacyCache() {
        val store = PendingImageStore(root, legacy)
        val bytes = byteArrayOf(1, 2, 3)
        val written = store.write("user-a", "client-1", "image/png", bytes)

        assertTrue(written.startsWith(root.resolve("user-a")))
        assertEquals("client-1.png", written.fileName.toString())
        // 模拟系统清理缓存目录。
        Files.walk(legacy).use { stream ->
            stream.sorted(Comparator.reverseOrder()).forEach { Files.deleteIfExists(it) }
        }

        val found = store.find("user-a", "client-1")
        assertNotNull(found)
        assertArrayEquals(bytes, Files.readAllBytes(found!!))
        assertEquals("image/png", imageMimeTypeFromFileName(found.fileName.toString()))
    }

    @Test
    fun usersCannotSeeEachOthersFiles() {
        val store = PendingImageStore(root, legacy)
        store.write("user-a", "client-1", "image/jpeg", byteArrayOf(1))

        assertNotNull(store.find("user-a", "client-1"))
        assertNull(store.find("user-b", "client-1"))
        assertNull(store.find(null, "client-1"))
    }

    @Test
    fun fallsBackToLegacyCacheFile() {
        val store = PendingImageStore(root, legacy)
        val legacyFile = legacy.resolve("memoisle-client-old.pending.webp")
        Files.write(legacyFile, byteArrayOf(9))

        assertEquals(legacyFile, store.find("user-a", "client-old"))
        assertNull(store.find("user-a", "client-other"))
        store.delete(legacyFile)
        assertNull(store.find("user-a", "client-old"))
    }

    @Test
    fun clearUserOnlyRemovesThatUsersFiles() {
        val store = PendingImageStore(root, legacy)
        store.write("user-a", "client-1", "image/png", byteArrayOf(1))
        store.write("user-b", "client-2", "image/png", byteArrayOf(2))

        store.clearUser("user-a")

        assertNull(store.find("user-a", "client-1"))
        assertNotNull(store.find("user-b", "client-2"))
    }

    @Test
    fun insufficientSpaceFailsWithClearMessageAndLeavesNoFiles() {
        val store = PendingImageStore(root, legacy, usableSpace = { 1024L })

        try {
            store.write("user-a", "client-1", "image/png", ByteArray(10))
            fail("expected storage full")
        } catch (error: UiTextException) {
            assertEquals(UiText.res(R.string.error_image_storage_full), error.text)
        }
        assertNull(store.find("user-a", "client-1"))
        assertNoTempFiles()
    }

    @Test
    fun writeFailureLeavesNoTempFile() {
        val store = PendingImageStore(root, legacy)
        // 让目标路径变成非空目录，移动临时文件时必然失败。
        val target = store.fileFor("user-a", "client-1", "image/png")
        Files.createDirectories(target.resolve("blocker"))

        try {
            store.write("user-a", "client-1", "image/png", byteArrayOf(1, 2))
            fail("expected write failure")
        } catch (error: UiTextException) {
            assertEquals(UiText.res(R.string.error_image_storage_full), error.text)
        }
        assertNoTempFiles()
    }

    @Test
    fun pathSegmentsAreSanitized() {
        val store = PendingImageStore(root, legacy)
        val path = store.fileFor("../evil", "a/b", "image/gif")

        assertTrue(path.normalize().startsWith(root))
        assertEquals("a_b.gif", path.fileName.toString())
        assertEquals(root.resolve("_anonymous"), store.fileFor("", "c", null).parent)
    }

    private fun assertNoTempFiles() {
        if (!Files.exists(root)) return
        Files.walk(root).use { stream ->
            assertFalse(stream.anyMatch { it.fileName.toString().endsWith(".tmp") })
        }
    }
}
