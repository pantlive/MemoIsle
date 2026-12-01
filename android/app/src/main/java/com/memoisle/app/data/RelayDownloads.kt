package com.memoisle.app.data

import android.content.ContentResolver
import android.content.ContentValues
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore

/**
 * 把中转文件写进公共「下载」目录（API 29+，不需要存储权限）。
 * 写入期间标记为待处理，失败或取消时删除这条记录，避免留下空文件。
 * API 26–28 返回 null，由调用方走系统「另存为」。
 */
fun insertPendingDownload(resolver: ContentResolver, displayName: String, mimeType: String): Uri? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return null
    val values = ContentValues().apply {
        put(MediaStore.Downloads.DISPLAY_NAME, displayName)
        put(MediaStore.Downloads.MIME_TYPE, mimeType)
        put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
        put(MediaStore.Downloads.IS_PENDING, 1)
    }
    return runCatching { resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) }.getOrNull()
}

fun finishPendingDownload(resolver: ContentResolver, uri: Uri) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
    val done = ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }
    resolver.update(uri, done, null, null)
}

fun discardPendingDownload(resolver: ContentResolver, uri: Uri) {
    runCatching { resolver.delete(uri, null, null) }
}
