package com.memoisle.app.data

import java.nio.file.Files
import java.nio.file.Path
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ImageCacheTest {
    private val hashA = "a".repeat(8) + "0123456789abcdef" + "0".repeat(40)
    private val hashB = "b".repeat(64)

    private fun syncedImage(hash: String?, version: Int = 3): Memo =
        newLocalImage("图片", "", "image/png", 4).copy(
            id = "remote-1",
            imageHash = hash,
            version = version,
            syncState = SyncState.SYNCED,
        )

    @Test
    fun localImageUsesLocalToken() {
        val memo = newLocalImage("图片", "", "image/png", 4)
        assertEquals("local", imageCacheToken(memo))
    }

    @Test
    fun tokenUsesFirstSixteenHexCharsOfHash() {
        assertEquals("aaaaaaaa01234567", imageCacheToken(syncedImage(hashA)))
        assertEquals("bbbbbbbbbbbbbbbb", imageCacheToken(syncedImage(hashB.uppercase())))
    }

    @Test
    fun tokenFallsBackToVersionWithoutHash() {
        assertEquals("v7", imageCacheToken(syncedImage(null, version = 7)))
        assertEquals("v7", imageCacheToken(syncedImage("", version = 7)))
        // 非十六进制内容不能进入文件名，过滤后为空时同样回退版本号。
        assertEquals("v7", imageCacheToken(syncedImage("../..", version = 7)))
    }

    @Test
    fun textOnlyEditKeepsTokenButImageReplacementChangesIt() {
        val original = syncedImage(hashA, version = 3)
        val textEdited = original.copy(title = "新标题", body = "新正文", version = 4)
        val replaced = textEdited.copy(imageHash = hashB, version = 5)
        assertEquals(imageCacheToken(original), imageCacheToken(textEdited))
        assertNotEquals(imageCacheToken(original), imageCacheToken(replaced))
    }

    @Test
    fun removeByPrefixKeepsByteCountInSync() {
        val cache = ByteBoundedLruCache(1024)
        cache["remote-1:old:f"] = ByteArray(100)
        cache["remote-1:old:t"] = ByteArray(10)
        cache["remote-1:new:f"] = ByteArray(200)
        cache["remote-10:old:f"] = ByteArray(50)
        cache["remote-2:x:t"] = ByteArray(20)

        cache.removeByPrefix("remote-1:", keep = setOf("remote-1:new:f"))

        assertNull(cache["remote-1:old:f"])
        assertNull(cache["remote-1:old:t"])
        assertEquals(200, cache["remote-1:new:f"]?.size)
        // 前缀带冒号，不会误删 remote-10。
        assertEquals(50, cache["remote-10:old:f"]?.size)
        assertEquals(3, cache.size())
        assertEquals(270L, cache.totalBytes())

        cache.removeByPrefix("remote-1:")
        assertEquals(2, cache.size())
        assertEquals(70L, cache.totalBytes())
    }

    @Test
    fun removeImageCacheFilesDropsStaleTokensAndLegacyNames() {
        val dir = Files.createTempDirectory("memoisle-image-cache")
        try {
            val current = imageCacheFileName("remote-1", "newtoken", thumbnail = false)
            val currentThumb = imageCacheFileName("remote-1", "newtoken", thumbnail = true)
            val keep = listOf(
                current,
                currentThumb,
                "memoisle-remote-1.pending.png",
                "memoisle-remote-1.audio",
                imageCacheFileName("remote-10", "oldtoken", thumbnail = false),
            )
            val stale = listOf(
                imageCacheFileName("remote-1", "oldtoken", thumbnail = false),
                imageCacheFileName("remote-1", "oldtoken", thumbnail = true),
                "memoisle-remote-1.image",
                "memoisle-remote-1.thumbnail.webp",
            )
            (keep + stale).forEach { name -> touch(dir, name) }

            removeImageCacheFiles(dir, "remote-1", keepToken = "newtoken")

            keep.forEach { name -> assertTrue(name, Files.exists(dir.resolve(name))) }
            stale.forEach { name -> assertFalse(name, Files.exists(dir.resolve(name))) }

            removeImageCacheFiles(dir, "remote-1", keepToken = null)
            assertFalse(Files.exists(dir.resolve(current)))
            assertFalse(Files.exists(dir.resolve(currentThumb)))
            assertTrue(Files.exists(dir.resolve("memoisle-remote-1.pending.png")))
            assertTrue(Files.exists(dir.resolve("memoisle-remote-1.audio")))
        } finally {
            dir.toFile().deleteRecursively()
        }
    }

    @Test
    fun removeImageCacheFilesIgnoresMissingDirectory() {
        val dir = Files.createTempDirectory("memoisle-image-cache")
        Files.delete(dir)
        removeImageCacheFiles(dir, "remote-1", keepToken = null)
    }

    @Test
    fun removeImageCacheFilesForKeysClearsSeveralKeysInOnePass() {
        val dir = Files.createTempDirectory("memoisle-image-cache")
        try {
            val stale = listOf(
                imageCacheFileName("remote-1", "token1", thumbnail = false),
                imageCacheFileName("remote-1", "token2", thumbnail = true),
                imageCacheFileName("client-2", "local", thumbnail = false),
                imageCacheFileName("remote-3", "v4", thumbnail = true),
                "memoisle-remote-1.image",
                "memoisle-remote-3.thumbnail.webp",
            )
            val keep = listOf(
                "memoisle-remote-1.pending.png",
                "memoisle-client-2.pending.jpg",
                "memoisle-remote-1.audio",
                imageCacheFileName("remote-10", "token1", thumbnail = false),
                imageCacheFileName("other", "token1", thumbnail = true),
                "memoisle-other.image",
                "unrelated.image",
            )
            (keep + stale).forEach { name -> touch(dir, name) }

            removeImageCacheFilesForKeys(dir, setOf("remote-1", "client-2", "remote-3"))

            keep.forEach { name -> assertTrue(name, Files.exists(dir.resolve(name))) }
            stale.forEach { name -> assertFalse(name, Files.exists(dir.resolve(name))) }
        } finally {
            dir.toFile().deleteRecursively()
        }
    }

    @Test
    fun removeImageCacheFilesForKeysDeletesPendingOnlyForListedClientIds() {
        val dir = Files.createTempDirectory("memoisle-image-cache")
        try {
            touch(dir, "memoisle-client-a.pending.png")
            touch(dir, "memoisle-client-b.pending.jpg")
            touch(dir, imageCacheFileName("client-a", "local", thumbnail = false))

            removeImageCacheFilesForKeys(dir, setOf("client-a"), pendingClientIds = setOf("client-a"))

            assertFalse(Files.exists(dir.resolve("memoisle-client-a.pending.png")))
            assertFalse(Files.exists(dir.resolve(imageCacheFileName("client-a", "local", thumbnail = false))))
            assertTrue(Files.exists(dir.resolve("memoisle-client-b.pending.jpg")))
        } finally {
            dir.toFile().deleteRecursively()
        }
    }

    @Test
    fun removeImageCacheFilesForKeysIgnoresMissingDirectoryAndEmptyKeys() {
        val dir = Files.createTempDirectory("memoisle-image-cache")
        try {
            touch(dir, "memoisle-remote-1.image")
            removeImageCacheFilesForKeys(dir, emptySet())
            assertTrue(Files.exists(dir.resolve("memoisle-remote-1.image")))
        } finally {
            dir.toFile().deleteRecursively()
        }
        removeImageCacheFilesForKeys(dir, setOf("remote-1"))
    }

    @Test
    fun removeByOwnersMatchesRemoveByPrefixSemantics() {
        val cache = ByteBoundedLruCache(1024)
        cache["remote-1:a:f"] = ByteArray(100)
        cache["remote-1:a:t"] = ByteArray(10)
        cache["client-2:local:f"] = ByteArray(30)
        cache["remote-10:a:f"] = ByteArray(50)
        cache["remote-2:x:t"] = ByteArray(20)

        cache.removeByOwners(setOf("remote-1", "client-2"))

        assertNull(cache["remote-1:a:f"])
        assertNull(cache["remote-1:a:t"])
        assertNull(cache["client-2:local:f"])
        assertEquals(50, cache["remote-10:a:f"]?.size)
        assertEquals(20, cache["remote-2:x:t"]?.size)
        assertEquals(2, cache.size())
        assertEquals(70L, cache.totalBytes())
    }

    private fun touch(dir: Path, name: String) {
        Files.write(dir.resolve(name), byteArrayOf(1))
    }
}
