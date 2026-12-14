package com.memoisle.app.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SqlInChunksTest {
    private fun ids(count: Int): List<String> = (1..count).map { "id-$it" }

    private fun placeholderCount(chunk: SqlInChunk): Int =
        chunk.placeholders.count { it == '?' }

    @Test
    fun emptyInputProducesNoChunks() {
        assertTrue(sqlInChunks(emptyList()).isEmpty())
    }

    @Test
    fun exactlyMaxArgumentsFitsInOneChunk() {
        val chunks = sqlInChunks(ids(SQL_IN_MAX_ARGUMENTS))
        assertEquals(1, chunks.size)
        assertEquals(SQL_IN_MAX_ARGUMENTS, chunks[0].arguments.size)
        assertEquals(SQL_IN_MAX_ARGUMENTS, placeholderCount(chunks[0]))
    }

    @Test
    fun oneOverMaxSplitsIntoTwoChunks() {
        val values = ids(SQL_IN_MAX_ARGUMENTS + 1)
        val chunks = sqlInChunks(values)
        assertEquals(2, chunks.size)
        assertEquals(SQL_IN_MAX_ARGUMENTS, chunks[0].arguments.size)
        assertEquals(1, chunks[1].arguments.size)
        assertEquals("?", chunks[1].placeholders)
        chunks.forEach { chunk -> assertEquals(chunk.arguments.size, placeholderCount(chunk)) }
        // 参数顺序与数量完整保留，不丢不重。
        assertEquals(values, chunks.flatMap { it.arguments.toList() })
    }

    @Test
    fun placeholdersAreCommaSeparated() {
        val chunks = sqlInChunks(listOf("a", "b", "c"), chunkSize = 2)
        assertEquals(listOf("?, ?", "?"), chunks.map { it.placeholders })
        assertEquals(listOf("a", "b"), chunks[0].arguments.toList())
    }

    @Test
    fun maxArgumentsStaysBelowSqliteDefaultLimit() {
        assertTrue(SQL_IN_MAX_ARGUMENTS <= 999)
    }
}
