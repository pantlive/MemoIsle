package com.memoisle.app.data

import org.json.JSONArray
import org.json.JSONObject

/**
 * 一条收藏下的一张图片（服务端 memo_image 表的只读缓存）。
 *
 * Android 端只展示数量、封面和逐张 OCR，排序与增删在 Web 端完成；
 * 每次同步整体替换，不在本机单独维护。
 */
data class MemoImageInfo(
    val id: String,
    val position: Int,
    val isCover: Boolean,
    val mimeType: String,
    val sizeBytes: Long,
    val width: Int? = null,
    val height: Int? = null,
    val ocrText: String? = null,
    val ocrStatus: String = "none",
)

/** 解析服务端 `images` 数组；缺字段或格式不对的项直接跳过，不影响整条收藏。 */
fun parseMemoImages(array: JSONArray?): List<MemoImageInfo> {
    if (array == null) {
        return emptyList()
    }
    return buildList {
        for (index in 0 until array.length()) {
            val item = array.optJSONObject(index) ?: continue
            parseMemoImage(item)?.let(::add)
        }
    }.sortedBy { it.position }
}

private fun parseMemoImage(item: JSONObject): MemoImageInfo? {
    val id = item.optNullable("id") ?: return null
    val mimeType = item.optNullable("mime_type") ?: return null
    return MemoImageInfo(
        id = id,
        position = item.optInt("position", 0),
        isCover = item.optBoolean("is_cover", false),
        mimeType = mimeType,
        sizeBytes = item.optLong("size_bytes", 0L),
        width = if (item.has("width") && !item.isNull("width")) item.optInt("width") else null,
        height = if (item.has("height") && !item.isNull("height")) item.optInt("height") else null,
        ocrText = item.optNullable("ocr_text"),
        ocrStatus = item.optNullable("ocr_status") ?: "none",
    )
}

private fun JSONObject.optNullable(name: String): String? =
    if (!has(name) || isNull(name)) null else optString(name).ifBlank { null }

/** 本地缓存用服务端同样的字段名，便于读回时复用 [parseMemoImages]。 */
fun memoImagesToJson(images: List<MemoImageInfo>): String {
    val array = JSONArray()
    images.forEach { image ->
        array.put(
            JSONObject().apply {
                put("id", image.id)
                put("position", image.position)
                put("is_cover", image.isCover)
                put("mime_type", image.mimeType)
                put("size_bytes", image.sizeBytes)
                image.width?.let { put("width", it) }
                image.height?.let { put("height", it) }
                image.ocrText?.let { put("ocr_text", it) }
                put("ocr_status", image.ocrStatus)
            },
        )
    }
    return array.toString()
}

fun memoImagesFromJson(raw: String?): List<MemoImageInfo> {
    if (raw.isNullOrBlank()) {
        return emptyList()
    }
    return runCatching { parseMemoImages(JSONArray(raw)) }.getOrDefault(emptyList())
}

/** 图片张数：新服务端看列表，旧数据只有单图元数据时按 1 张计。 */
fun Memo.imageCount(): Int = when {
    images.isNotEmpty() -> images.size
    imageMimeType != null -> 1
    else -> 0
}

/** 有识别文字的图片，按顺序给详情页逐张展示；只有一张时详情页已显示合并结果，不再重复。 */
fun Memo.imagesWithOcr(): List<Pair<Int, MemoImageInfo>> {
    if (images.size < 2) {
        return emptyList()
    }
    return images.mapIndexedNotNull { index, image ->
        if (image.ocrText.isNullOrBlank()) null else (index + 1) to image
    }
}
