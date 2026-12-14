package com.memoisle.app.data

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SyncCursorTest {
    @Test
    fun firstSyncRequestsChangeSeqZero() {
        assertEquals("sync/changes?limit=100&change_seq=0", syncChangesQuery(null, 100))
    }

    @Test
    fun seqCursorSendsSeqAndIdOnly() {
        val cursor = MemoSyncCursor(
            timestamp = "2026-12-14T00:00:00+00:00",
            memoId = "00000000-0000-0000-0000-00000000000a",
            changeSeq = 42,
        )
        assertEquals(
            "sync/changes?limit=50&change_seq=42" +
                "&change_seq_id=00000000-0000-0000-0000-00000000000a",
            syncChangesQuery(cursor, 50),
        )
    }

    @Test
    fun timeOnlyCursorKeepsLegacyParameters() {
        val cursor = MemoSyncCursor(timestamp = "2026-12-14T00:00:00+00:00", memoId = "m1")
        assertEquals(
            "sync/changes?limit=10&cursor=2026-12-14T00%3A00%3A00%2B00%3A00&cursor_id=m1",
            syncChangesQuery(cursor, 10),
        )
    }

    @Test
    fun responseWithChangeSeqBuildsSeqCursor() {
        val response = JSONObject(
            """
            {"items":[],"cursor":"2026-12-14T00:00:00Z","cursor_id":null,
             "change_seq":7,"change_seq_id":"m7","has_more":false}
            """.trimIndent(),
        )
        assertEquals(
            MemoSyncCursor(timestamp = "2026-12-14T00:00:00Z", memoId = "m7", changeSeq = 7),
            syncCursorFromResponse(response, lastItemId = "other"),
        )
    }

    @Test
    fun emptySeqPageKeepsSeqWithoutId() {
        val response = JSONObject(
            """{"items":[],"cursor":"2026-12-14T00:00:00Z","change_seq":0,"change_seq_id":null}""",
        )
        val cursor = syncCursorFromResponse(response, lastItemId = null)
        assertEquals(0L, cursor.changeSeq)
        assertNull(cursor.memoId)
    }

    @Test
    fun legacyServerResponseFallsBackToTimeCursor() {
        val withId = JSONObject("""{"items":[],"cursor":"2026-12-14T00:00:00Z","cursor_id":"c1"}""")
        assertEquals(
            MemoSyncCursor(timestamp = "2026-12-14T00:00:00Z", memoId = "c1"),
            syncCursorFromResponse(withId, lastItemId = "last"),
        )
        // 更早的服务端连 cursor_id 都没有：退回本页最后一条的 id。
        val withoutId = JSONObject("""{"items":[],"cursor":"2026-12-14T00:00:00Z"}""")
        val cursor = syncCursorFromResponse(withoutId, lastItemId = "last")
        assertNull(cursor.changeSeq)
        assertEquals("last", cursor.memoId)
        // 新服务端的旧模式响应 change_seq 为 null，也按时间游标处理。
        val nullSeq = JSONObject("""{"items":[],"cursor":"2026-12-14T00:00:00Z","change_seq":null}""")
        assertNull(syncCursorFromResponse(nullSeq, lastItemId = null).changeSeq)
    }
}
