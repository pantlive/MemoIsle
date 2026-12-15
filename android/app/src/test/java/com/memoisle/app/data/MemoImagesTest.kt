package com.memoisle.app.data

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MemoImagesTest {
    private fun serverImages(): JSONArray = JSONArray()
        .put(
            JSONObject()
                .put("id", "img-2")
                .put("position", 1)
                .put("is_cover", false)
                .put("mime_type", "image/png")
                .put("size_bytes", 2048)
                .put("ocr_text", "第二张文字")
                .put("ocr_status", "ready"),
        )
        .put(
            JSONObject()
                .put("id", "img-1")
                .put("position", 0)
                .put("is_cover", true)
                .put("mime_type", "image/jpeg")
                .put("size_bytes", 1024)
                .put("width", 640)
                .put("height", 480)
                .put("ocr_text", JSONObject.NULL)
                .put("ocr_status", "pending"),
        )
        // 缺 id 的坏数据直接跳过。
        .put(JSONObject().put("mime_type", "image/png"))

    @Test
    fun parsesAndSortsServerImages() {
        val images = parseMemoImages(serverImages())
        assertEquals(listOf("img-1", "img-2"), images.map { it.id })
        assertTrue(images[0].isCover)
        assertEquals(640, images[0].width)
        assertEquals(null, images[0].ocrText)
        assertEquals("第二张文字", images[1].ocrText)
        assertEquals(2048L, images[1].sizeBytes)
    }

    @Test
    fun localJsonRoundTripKeepsAllFields() {
        val images = parseMemoImages(serverImages())
        assertEquals(images, memoImagesFromJson(memoImagesToJson(images)))
        assertEquals(emptyList<MemoImageInfo>(), memoImagesFromJson(null))
        assertEquals(emptyList<MemoImageInfo>(), memoImagesFromJson("not json"))
        assertEquals(emptyList<MemoImageInfo>(), parseMemoImages(null))
    }

    @Test
    fun imageCountFallsBackToLegacySingleImage() {
        val legacy = newLocalImage("旧图", "", "image/png", 10)
        assertEquals(1, legacy.imageCount())
        assertEquals(0, newLocalIdea("文字").imageCount())
        val multi = legacy.copy(images = parseMemoImages(serverImages()))
        assertEquals(2, multi.imageCount())
    }

    @Test
    fun perImageOcrOnlyForMultipleImagesWithText() {
        val images = parseMemoImages(serverImages())
        val memo = newLocalImage("多图", "", "image/png", 10).copy(images = images)
        assertEquals(listOf(2 to images[1]), memo.imagesWithOcr())
        assertEquals(emptyList<Pair<Int, MemoImageInfo>>(), memo.copy(images = images.take(1)).imagesWithOcr())
    }
}
