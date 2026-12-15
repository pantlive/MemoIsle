package com.memoisle.app.data

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.DatabaseUtils
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONArray

class MemoDatabaseHelper(context: Context) :
    SQLiteOpenHelper(context, DATABASE_NAME, null, DATABASE_VERSION) {

    override fun onCreate(database: SQLiteDatabase) {
        database.execSQL(
            """
            CREATE TABLE memo (
                client_id TEXT PRIMARY KEY,
                remote_id TEXT,
                type TEXT NOT NULL,
                title TEXT NOT NULL,
                body TEXT NOT NULL,
                source_url TEXT,
                source_title TEXT,
                resource_description TEXT,
                resource_ai_summary TEXT,
                resource_site_name TEXT,
                resource_image_url TEXT,
                resource_category TEXT,
                resource_category_label TEXT,
                resource_categories_json TEXT NOT NULL DEFAULT '[]',
                resource_kind TEXT,
                resource_reading_status TEXT,
                resource_category_status TEXT NOT NULL DEFAULT 'none',
                resource_auto_tags_json TEXT NOT NULL DEFAULT '[]',
                resource_import_folder TEXT,
                link_health_status TEXT NOT NULL DEFAULT 'unchecked',
                link_health_http_status INTEGER,
                link_health_error TEXT,
                link_last_checked_at TEXT,
                link_last_success_at TEXT,
                link_effective_url TEXT,
                word_phonetic TEXT,
                word_meaning TEXT,
                word_example TEXT,
                familiarity INTEGER NOT NULL,
                review_count INTEGER NOT NULL,
                last_review_at TEXT,
                next_review_at TEXT,
                audio_mime_type TEXT,
                audio_size_bytes INTEGER,
                audio_duration_ms INTEGER,
                transcript TEXT,
                transcript_status TEXT NOT NULL,
                local_audio_path TEXT,
                image_mime_type TEXT,
                image_size_bytes INTEGER,
                image_width INTEGER,
                image_height INTEGER,
                image_hash TEXT,
                image_ocr_text TEXT,
                image_ocr_status TEXT NOT NULL DEFAULT 'none',
                image_ocr_error TEXT,
                image_ocr_source TEXT,
                image_auto_tags_json TEXT NOT NULL DEFAULT '[]',
                image_ocr_updated_at TEXT,
                tags_json TEXT NOT NULL,
                collections_json TEXT NOT NULL DEFAULT '[]',
                starred INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL,
                version INTEGER NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                sync_state TEXT NOT NULL,
                deleted_at TEXT,
                sync_error TEXT,
                images_json TEXT NOT NULL DEFAULT '[]'
            )
            """.trimIndent(),
        )
        database.execSQL("CREATE INDEX index_memo_updated ON memo(updated_at DESC)")
        database.execSQL(CREATE_REMOTE_ID_INDEX_SQL)
        database.execSQL(CREATE_SYNC_STATE_SQL)
        database.execSQL(CREATE_SYNC_META_SQL)
    }

    override fun onUpgrade(database: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        if (oldVersion < 2) {
            // 保留已有灵感，并为资料类型补充来源字段。
            database.execSQL(
                "ALTER TABLE memo ADD COLUMN type TEXT NOT NULL DEFAULT 'idea'",
            )
            database.execSQL("ALTER TABLE memo ADD COLUMN source_url TEXT")
            database.execSQL("ALTER TABLE memo ADD COLUMN source_title TEXT")
        }
        if (oldVersion < 3) {
            // 单词字段均为可空或带默认值，迁移不会影响已有资料与灵感。
            database.execSQL("ALTER TABLE memo ADD COLUMN word_phonetic TEXT")
            database.execSQL("ALTER TABLE memo ADD COLUMN word_meaning TEXT")
            database.execSQL("ALTER TABLE memo ADD COLUMN word_example TEXT")
            database.execSQL(
                "ALTER TABLE memo ADD COLUMN familiarity INTEGER NOT NULL DEFAULT 0",
            )
            database.execSQL(
                "ALTER TABLE memo ADD COLUMN review_count INTEGER NOT NULL DEFAULT 0",
            )
            database.execSQL("ALTER TABLE memo ADD COLUMN last_review_at TEXT")
            database.execSQL("ALTER TABLE memo ADD COLUMN next_review_at TEXT")
        }
        if (oldVersion < 4) {
            // 录音文件路径只保存在本机，服务端仅同步音频元数据。
            database.execSQL("ALTER TABLE memo ADD COLUMN audio_mime_type TEXT")
            database.execSQL("ALTER TABLE memo ADD COLUMN audio_size_bytes INTEGER")
            database.execSQL("ALTER TABLE memo ADD COLUMN audio_duration_ms INTEGER")
            database.execSQL("ALTER TABLE memo ADD COLUMN transcript TEXT")
            database.execSQL(
                "ALTER TABLE memo ADD COLUMN transcript_status TEXT NOT NULL DEFAULT 'none'",
            )
            database.execSQL("ALTER TABLE memo ADD COLUMN local_audio_path TEXT")
        }
        if (oldVersion < 5) {
            // Android 只读展示 Web 自动整理和巡检后的资料字段。
            database.execSQL("ALTER TABLE memo ADD COLUMN resource_description TEXT")
            database.execSQL("ALTER TABLE memo ADD COLUMN resource_site_name TEXT")
            database.execSQL("ALTER TABLE memo ADD COLUMN resource_category TEXT")
            database.execSQL(
                "ALTER TABLE memo ADD COLUMN resource_category_status TEXT " +
                    "NOT NULL DEFAULT 'none'",
            )
            database.execSQL(
                "ALTER TABLE memo ADD COLUMN resource_auto_tags_json TEXT " +
                    "NOT NULL DEFAULT '[]'",
            )
            database.execSQL("ALTER TABLE memo ADD COLUMN resource_import_folder TEXT")
            database.execSQL(
                "ALTER TABLE memo ADD COLUMN link_health_status TEXT " +
                    "NOT NULL DEFAULT 'unchecked'",
            )
            database.execSQL("ALTER TABLE memo ADD COLUMN link_health_http_status INTEGER")
            database.execSQL("ALTER TABLE memo ADD COLUMN link_health_error TEXT")
            database.execSQL("ALTER TABLE memo ADD COLUMN link_last_checked_at TEXT")
            database.execSQL("ALTER TABLE memo ADD COLUMN link_last_success_at TEXT")
            database.execSQL("ALTER TABLE memo ADD COLUMN link_effective_url TEXT")
        }
        if (oldVersion < 6) {
            // 为已有资料补充网页封面地址。
            database.execSQL("ALTER TABLE memo ADD COLUMN resource_image_url TEXT")
        }
        if (oldVersion < 7) {
            // 为已有资料补充资源形态、阅读进度、收藏夹和星标字段。
            database.execSQL("ALTER TABLE memo ADD COLUMN resource_kind TEXT")
            database.execSQL("ALTER TABLE memo ADD COLUMN resource_reading_status TEXT")
            database.execSQL(
                "ALTER TABLE memo ADD COLUMN collections_json TEXT " +
                    "NOT NULL DEFAULT '[]'",
            )
            database.execSQL(
                "ALTER TABLE memo ADD COLUMN starred INTEGER NOT NULL DEFAULT 0",
            )
        }
        if (oldVersion < 8) {
            // 自定义分类需要同步显示名称，旧资料保持系统分类兼容显示。
            database.execSQL("ALTER TABLE memo ADD COLUMN resource_category_label TEXT")
        }
        if (oldVersion < 9) {
            database.execSQL("ALTER TABLE memo ADD COLUMN deleted_at TEXT")
        }
        if (oldVersion < 10) {
            // 游标单独存储，旧版本升级后会自动执行一次全量同步建立游标。
            database.execSQL(
                """
                CREATE TABLE sync_state (
                    state_id INTEGER PRIMARY KEY CHECK (state_id = 1),
                    cursor TEXT NOT NULL,
                    cursor_id TEXT
                )
                """.trimIndent(),
            )
        }
        if (oldVersion < 11) {
            // 图片收藏只缓存元数据，原图和缩略图按需从服务端拉取或落到应用缓存目录。
            database.execSQL("ALTER TABLE memo ADD COLUMN image_mime_type TEXT")
            database.execSQL("ALTER TABLE memo ADD COLUMN image_size_bytes INTEGER")
            database.execSQL("ALTER TABLE memo ADD COLUMN image_width INTEGER")
            database.execSQL("ALTER TABLE memo ADD COLUMN image_height INTEGER")
            database.execSQL("ALTER TABLE memo ADD COLUMN image_hash TEXT")
        }
        if (oldVersion < 12) {
            // 图片 OCR 结果由服务端识别，Android 只读缓存；旧图片保持未识别状态。
            database.execSQL("ALTER TABLE memo ADD COLUMN image_ocr_text TEXT")
            database.execSQL(
                "ALTER TABLE memo ADD COLUMN image_ocr_status TEXT " +
                    "NOT NULL DEFAULT 'none'",
            )
            database.execSQL("ALTER TABLE memo ADD COLUMN image_ocr_error TEXT")
            database.execSQL("ALTER TABLE memo ADD COLUMN image_ocr_source TEXT")
            database.execSQL(
                "ALTER TABLE memo ADD COLUMN image_auto_tags_json TEXT " +
                    "NOT NULL DEFAULT '[]'",
            )
            database.execSQL("ALTER TABLE memo ADD COLUMN image_ocr_updated_at TEXT")
        }
        if (oldVersion < 13) {
            // 首次支持删除通知时完整同步，清理旧服务端已经永久删除的缓存。
            database.delete(TABLE_SYNC_STATE, null, null)
        }
        if (oldVersion < 14) {
            // 多分类只缓存在内存时，重载后 extra-only 成员会消失。
            database.execSQL(
                "ALTER TABLE memo ADD COLUMN resource_categories_json TEXT " +
                    "NOT NULL DEFAULT '[]'",
            )
        }
        if (oldVersion < 15) {
            database.execSQL("ALTER TABLE memo ADD COLUMN resource_ai_summary TEXT")
            // 升级前服务端已写好的简介不会再出现在增量同步里，重新完整同步一次。
            database.delete(TABLE_SYNC_STATE, null, null)
        }
        if (oldVersion < 16) {
            // 删除通知按 remote_id 批量匹配；只加索引，不清游标、不动已有数据。
            database.execSQL(CREATE_REMOTE_ID_INDEX_SQL)
        }
        if (oldVersion < 17) {
            // 增量同步改用服务端变更序号；时间游标可能已越过未提交的写入而漏数据。
            // 重建游标表即清空旧游标，下次同步走一次全量校准；本地 PENDING/FAILED/
            // CONFLICT 草稿由 upsertRemote 和全量清理规则保留。
            database.execSQL("DROP TABLE IF EXISTS sync_state")
            database.execSQL(CREATE_SYNC_STATE_SQL)
        }
        if (oldVersion < 18) {
            // 失败原因与多图列表都是本机缓存，旧数据保持空值即可，下次同步会补齐图片列表。
            database.execSQL("ALTER TABLE memo ADD COLUMN sync_error TEXT")
            database.execSQL("ALTER TABLE memo ADD COLUMN images_json TEXT NOT NULL DEFAULT '[]'")
            database.execSQL(CREATE_SYNC_META_SQL)
        }
    }

    @Synchronized
    fun upsert(memo: Memo) {
        insertMemo(writableDatabase, memo)
    }

    @Synchronized
    fun deleteByClientId(clientId: String) {
        writableDatabase.delete(TABLE_MEMO, "$COLUMN_CLIENT_ID = ?", arrayOf(clientId))
    }

    /** 按 clientId 分批删除，每批参数数不超过 SQLite 上限。 */
    @Synchronized
    fun deleteByClientIds(clientIds: Collection<String>) {
        val database = writableDatabase
        sqlInChunks(clientIds.distinct()).forEach { chunk ->
            database.delete(
                TABLE_MEMO,
                "$COLUMN_CLIENT_ID IN (${chunk.placeholders})",
                chunk.arguments,
            )
        }
    }

    /**
     * 在一个事务中执行 [block]。本类方法都在同一把对象锁上同步，
     * 因此 [block] 内可以继续调用 upsertRemote、saveSyncCursor 等方法（锁可重入）。
     */
    @Synchronized
    fun <T> inTransaction(block: () -> T): T {
        val database = writableDatabase
        database.beginTransaction()
        try {
            val result = block()
            database.setTransactionSuccessful()
            return result
        } finally {
            database.endTransaction()
        }
    }

    @Synchronized
    fun reconcileCreatedMemo(localClientId: String, remoteMemo: Memo) {
        val database = writableDatabase
        database.beginTransaction()
        try {
            if (localClientId != remoteMemo.clientId) {
                // URL 去重可能返回服务端已有资料，先移除本地临时行以免重复。
                database.delete(
                    TABLE_MEMO,
                    "$COLUMN_CLIENT_ID = ?",
                    arrayOf(localClientId),
                )
            }
            insertMemo(database, remoteMemo)
            database.setTransactionSuccessful()
        } finally {
            database.endTransaction()
        }
    }

    private fun insertMemo(database: SQLiteDatabase, memo: Memo) {
        database.insertWithOnConflict(
            TABLE_MEMO,
            null,
            memoContentValues(memo),
            SQLiteDatabase.CONFLICT_REPLACE,
        )
    }

    private fun memoContentValues(memo: Memo): ContentValues =
        ContentValues().apply {
            put(COLUMN_CLIENT_ID, memo.clientId)
            put(COLUMN_REMOTE_ID, memo.id)
            put(COLUMN_TYPE, memo.type)
            put(COLUMN_TITLE, memo.title)
            put(COLUMN_BODY, memo.body)
            put(COLUMN_SOURCE_URL, memo.sourceUrl)
            put(COLUMN_SOURCE_TITLE, memo.sourceTitle)
            put(COLUMN_RESOURCE_DESCRIPTION, memo.resourceDescription)
            put(COLUMN_RESOURCE_AI_SUMMARY, memo.resourceAiSummary)
            put(COLUMN_RESOURCE_SITE_NAME, memo.resourceSiteName)
            put(COLUMN_RESOURCE_IMAGE_URL, memo.resourceImageUrl)
            put(COLUMN_RESOURCE_CATEGORY, memo.resourceCategory)
            put(COLUMN_RESOURCE_CATEGORY_LABEL, memo.resourceCategoryLabel)
            put(
                COLUMN_RESOURCE_CATEGORIES,
                JSONArray(memo.resourceCategories).toString(),
            )
            put(COLUMN_RESOURCE_KIND, memo.resourceKind)
            put(COLUMN_RESOURCE_READING_STATUS, memo.resourceReadingStatus)
            put(COLUMN_RESOURCE_CATEGORY_STATUS, memo.resourceCategoryStatus)
            put(COLUMN_RESOURCE_AUTO_TAGS, JSONArray(memo.resourceAutoTags).toString())
            put(COLUMN_RESOURCE_IMPORT_FOLDER, memo.resourceImportFolder)
            put(COLUMN_LINK_HEALTH_STATUS, memo.linkHealthStatus)
            put(COLUMN_LINK_HEALTH_HTTP_STATUS, memo.linkHealthHttpStatus)
            put(COLUMN_LINK_HEALTH_ERROR, memo.linkHealthError)
            put(COLUMN_LINK_LAST_CHECKED_AT, memo.linkLastCheckedAt)
            put(COLUMN_LINK_LAST_SUCCESS_AT, memo.linkLastSuccessAt)
            put(COLUMN_LINK_EFFECTIVE_URL, memo.linkEffectiveUrl)
            put(COLUMN_WORD_PHONETIC, memo.wordPhonetic)
            put(COLUMN_WORD_MEANING, memo.wordMeaning)
            put(COLUMN_WORD_EXAMPLE, memo.wordExample)
            put(COLUMN_FAMILIARITY, memo.familiarity)
            put(COLUMN_REVIEW_COUNT, memo.reviewCount)
            put(COLUMN_LAST_REVIEW_AT, memo.lastReviewAt)
            put(COLUMN_NEXT_REVIEW_AT, memo.nextReviewAt)
            put(COLUMN_AUDIO_MIME_TYPE, memo.audioMimeType)
            put(COLUMN_AUDIO_SIZE_BYTES, memo.audioSizeBytes)
            put(COLUMN_AUDIO_DURATION_MS, memo.audioDurationMs)
            put(COLUMN_TRANSCRIPT, memo.transcript)
            put(COLUMN_TRANSCRIPT_STATUS, memo.transcriptStatus)
            put(COLUMN_LOCAL_AUDIO_PATH, memo.localAudioPath)
            put(COLUMN_IMAGE_MIME_TYPE, memo.imageMimeType)
            put(COLUMN_IMAGE_SIZE_BYTES, memo.imageSizeBytes)
            put(COLUMN_IMAGE_WIDTH, memo.imageWidth)
            put(COLUMN_IMAGE_HEIGHT, memo.imageHeight)
            put(COLUMN_IMAGE_HASH, memo.imageHash)
            put(COLUMN_IMAGE_OCR_TEXT, memo.imageOcrText)
            put(COLUMN_IMAGE_OCR_STATUS, memo.imageOcrStatus)
            put(COLUMN_IMAGE_OCR_ERROR, memo.imageOcrError)
            put(COLUMN_IMAGE_OCR_SOURCE, memo.imageOcrSource)
            put(COLUMN_IMAGE_AUTO_TAGS, JSONArray(memo.imageAutoTags).toString())
            put(COLUMN_IMAGE_OCR_UPDATED_AT, memo.imageOcrUpdatedAt)
            put(COLUMN_TAGS, JSONArray(memo.tags).toString())
            put(COLUMN_COLLECTIONS, JSONArray(memo.collections).toString())
            put(COLUMN_STARRED, if (memo.starred) 1 else 0)
            put(COLUMN_STATUS, memo.status)
            put(COLUMN_VERSION, memo.version)
            put(COLUMN_CREATED_AT, memo.createdAt)
            put(COLUMN_UPDATED_AT, memo.updatedAt)
            put(COLUMN_SYNC_STATE, memo.syncState.name)
            put(COLUMN_DELETED_AT, memo.deletedAt)
            put(COLUMN_SYNC_ERROR, memo.syncError)
            put(COLUMN_IMAGES, memoImagesToJson(memo.images))
        }

    @Synchronized
    fun updateSyncState(clientId: String, syncState: SyncState, syncError: String? = null) {
        val values = ContentValues().apply {
            put(COLUMN_SYNC_STATE, syncState.name)
            // 只有失败才保留原因；改回等待或已同步时一并清掉旧原因。
            put(COLUMN_SYNC_ERROR, if (syncState == SyncState.FAILED) syncError else null)
        }
        writableDatabase.update(
            TABLE_MEMO,
            values,
            "$COLUMN_CLIENT_ID = ?",
            arrayOf(clientId),
        )
    }

    @Synchronized
    fun loadMemos(): List<Memo> = queryMemos(selection = null, arguments = null)

    @Synchronized
    fun findByClientId(clientId: String): Memo? {
        return queryMemos(
            selection = "$COLUMN_CLIENT_ID = ?",
            arguments = arrayOf(clientId),
        ).firstOrNull()
    }

    /** 批量按 clientId 读取，结果顺序不保证。 */
    @Synchronized
    fun findByClientIds(clientIds: Collection<String>): List<Memo> {
        return sqlInChunks(clientIds.distinct()).flatMap { chunk ->
            queryMemos(
                selection = "$COLUMN_CLIENT_ID IN (${chunk.placeholders})",
                arguments = chunk.arguments,
            )
        }
    }

    /**
     * 查出 remote_id 命中 [remoteIds] 或 client_id 命中 [clientIds] 的行，按 clientId 去重。
     *
     * 匹配规则与 [matchesDeletion] 一致；两组参数各按一半上限分批，
     * 单条语句的参数总数仍不超过 [SQL_IN_MAX_ARGUMENTS]。
     */
    @Synchronized
    fun findByRemoteIdsOrClientIds(
        remoteIds: Collection<String>,
        clientIds: Collection<String>,
    ): List<Memo> {
        val half = SQL_IN_MAX_ARGUMENTS / 2
        val remoteChunks = sqlInChunks(remoteIds.distinct(), half)
        val clientChunks = sqlInChunks(clientIds.distinct(), half)
        val found = LinkedHashMap<String, Memo>()
        for (index in 0 until maxOf(remoteChunks.size, clientChunks.size)) {
            val remote = remoteChunks.getOrNull(index)
            val client = clientChunks.getOrNull(index)
            val clauses = listOfNotNull(
                remote?.let { "$COLUMN_REMOTE_ID IN (${it.placeholders})" },
                client?.let { "$COLUMN_CLIENT_ID IN (${it.placeholders})" },
            )
            val arguments = buildList {
                remote?.let { addAll(it.arguments) }
                client?.let { addAll(it.arguments) }
            }.toTypedArray()
            queryMemos(
                selection = clauses.joinToString(" OR "),
                arguments = arguments,
            ).forEach { memo -> found.putIfAbsent(memo.clientId, memo) }
        }
        return found.values.toList()
    }

    /** 全量同步收尾只需要已同步且有服务端 id 的行，离线草稿、失败和冲突行不会被读出。 */
    @Synchronized
    fun loadSyncedWithRemoteId(): List<Memo> = queryMemos(
        selection = "$COLUMN_SYNC_STATE = ? AND $COLUMN_REMOTE_ID IS NOT NULL",
        arguments = arrayOf(SyncState.SYNCED.name),
    )

    @Synchronized
    fun countUnsynced(): Int {
        return DatabaseUtils.queryNumEntries(
            readableDatabase,
            TABLE_MEMO,
            "$COLUMN_SYNC_STATE != ?",
            arrayOf(SyncState.SYNCED.name),
        ).toInt()
    }

    /**
     * 写入服务端快照时保留本地冲突草稿，等待用户明确选择处理方式。
     */
    @Synchronized
    fun upsertRemote(memo: Memo): Unit {
        val existing = findByClientId(memo.clientId)
        if (existing?.syncState in setOf(
                SyncState.PENDING,
                SyncState.FAILED,
                SyncState.CONFLICT,
            )
        ) {
            return
        }
        // 服务端只返回音频元数据，本机录音路径必须跨增量刷新保留。
        insertMemo(
            writableDatabase,
            memo.copy(localAudioPath = memo.localAudioPath ?: existing?.localAudioPath),
        )
    }

    @Synchronized
    fun clearAll(): Unit {
        writableDatabase.delete(TABLE_MEMO, null, null)
        writableDatabase.delete(TABLE_SYNC_STATE, null, null)
        writableDatabase.delete(TABLE_SYNC_META, null, null)
    }

    /** 失败的条目一次改回等待上传；返回实际改动的条数。 */
    @Synchronized
    fun markFailedAsPending(clientIds: Collection<String>?): Int {
        val values = ContentValues().apply {
            put(COLUMN_SYNC_STATE, SyncState.PENDING.name)
            putNull(COLUMN_SYNC_ERROR)
        }
        val database = writableDatabase
        if (clientIds == null) {
            return database.update(TABLE_MEMO, values, "$COLUMN_SYNC_STATE = ?", arrayOf(SyncState.FAILED.name))
        }
        return sqlInChunks(clientIds.distinct()).sumOf { chunk ->
            database.update(
                TABLE_MEMO,
                values,
                "$COLUMN_SYNC_STATE = ? AND $COLUMN_CLIENT_ID IN (${chunk.placeholders})",
                arrayOf(SyncState.FAILED.name, *chunk.arguments),
            )
        }
    }

    @Synchronized
    fun loadSyncMeta(key: String): String? {
        return readableDatabase.query(
            TABLE_SYNC_META,
            arrayOf(COLUMN_META_VALUE),
            "$COLUMN_META_KEY = ?",
            arrayOf(key),
            null,
            null,
            null,
        ).use { cursor ->
            if (cursor.moveToFirst() && !cursor.isNull(0)) cursor.getString(0) else null
        }
    }

    @Synchronized
    fun saveSyncMeta(key: String, value: String?) {
        if (value == null) {
            writableDatabase.delete(TABLE_SYNC_META, "$COLUMN_META_KEY = ?", arrayOf(key))
            return
        }
        val values = ContentValues().apply {
            put(COLUMN_META_KEY, key)
            put(COLUMN_META_VALUE, value)
        }
        writableDatabase.insertWithOnConflict(TABLE_SYNC_META, null, values, SQLiteDatabase.CONFLICT_REPLACE)
    }

    @Synchronized
    fun loadSyncCursor(): MemoSyncCursor? {
        return readableDatabase.query(
            TABLE_SYNC_STATE,
            arrayOf(COLUMN_CURSOR, COLUMN_CURSOR_ID, COLUMN_CHANGE_SEQ),
            "$COLUMN_STATE_ID = ?",
            arrayOf(SYNC_STATE_ID.toString()),
            null,
            null,
            null,
        ).use { cursor ->
            if (!cursor.moveToFirst()) {
                return null
            }
            val timestampIndex = cursor.getColumnIndexOrThrow(COLUMN_CURSOR)
            val cursorIdIndex = cursor.getColumnIndexOrThrow(COLUMN_CURSOR_ID)
            val changeSeqIndex = cursor.getColumnIndexOrThrow(COLUMN_CHANGE_SEQ)
            val syncCursor = MemoSyncCursor(
                timestamp = cursor.getString(timestampIndex).takeUnless { cursor.isNull(timestampIndex) },
                memoId = cursor.getString(cursorIdIndex).takeUnless { cursor.isNull(cursorIdIndex) },
                changeSeq = cursor.getLong(changeSeqIndex).takeUnless { cursor.isNull(changeSeqIndex) },
            )
            // 既没有序号也没有时间的行不可用，当作没有游标重新全量同步。
            syncCursor.takeIf { it.changeSeq != null || it.timestamp != null }
        }
    }

    @Synchronized
    fun saveSyncCursor(syncCursor: MemoSyncCursor): Unit {
        val values = ContentValues().apply {
            put(COLUMN_STATE_ID, SYNC_STATE_ID)
            syncCursor.timestamp?.let { put(COLUMN_CURSOR, it) } ?: putNull(COLUMN_CURSOR)
            syncCursor.memoId?.let { put(COLUMN_CURSOR_ID, it) } ?: putNull(COLUMN_CURSOR_ID)
            syncCursor.changeSeq?.let { put(COLUMN_CHANGE_SEQ, it) } ?: putNull(COLUMN_CHANGE_SEQ)
        }
        writableDatabase.insertWithOnConflict(
            TABLE_SYNC_STATE,
            null,
            values,
            SQLiteDatabase.CONFLICT_REPLACE,
        )
    }

    @Synchronized
    fun loadPending(): List<Memo> = queryMemos(
        selection = "$COLUMN_SYNC_STATE IN (?, ?)",
        arguments = arrayOf(SyncState.PENDING.name, SyncState.FAILED.name),
    )

    private fun queryMemos(selection: String?, arguments: Array<String>?): List<Memo> {
        return readableDatabase.query(
            TABLE_MEMO,
            ALL_COLUMNS,
            selection,
            arguments,
            null,
            null,
            "$COLUMN_UPDATED_AT DESC",
        ).use { cursor ->
            buildList {
                while (cursor.moveToNext()) {
                    add(cursor.toMemo())
                }
            }
        }
    }

    private fun Cursor.toMemo(): Memo {
        val tagsJson = getString(getColumnIndexOrThrow(COLUMN_TAGS))
        val tagsArray = JSONArray(tagsJson)
        val tags = buildList {
            for (index in 0 until tagsArray.length()) {
                add(tagsArray.getString(index))
            }
        }
        val remoteIdIndex = getColumnIndexOrThrow(COLUMN_REMOTE_ID)
        val sourceUrlIndex = getColumnIndexOrThrow(COLUMN_SOURCE_URL)
        val sourceTitleIndex = getColumnIndexOrThrow(COLUMN_SOURCE_TITLE)
        val resourceDescriptionIndex = getColumnIndexOrThrow(COLUMN_RESOURCE_DESCRIPTION)
        val resourceAiSummaryIndex = getColumnIndexOrThrow(COLUMN_RESOURCE_AI_SUMMARY)
        val resourceSiteNameIndex = getColumnIndexOrThrow(COLUMN_RESOURCE_SITE_NAME)
        val resourceImageUrlIndex = getColumnIndexOrThrow(COLUMN_RESOURCE_IMAGE_URL)
        val resourceCategoryIndex = getColumnIndexOrThrow(COLUMN_RESOURCE_CATEGORY)
        val resourceCategoryLabelIndex = getColumnIndexOrThrow(COLUMN_RESOURCE_CATEGORY_LABEL)
        val resourceKindIndex = getColumnIndexOrThrow(COLUMN_RESOURCE_KIND)
        val resourceReadingStatusIndex = getColumnIndexOrThrow(COLUMN_RESOURCE_READING_STATUS)
        val resourceImportFolderIndex = getColumnIndexOrThrow(COLUMN_RESOURCE_IMPORT_FOLDER)
        val linkHealthHttpStatusIndex = getColumnIndexOrThrow(COLUMN_LINK_HEALTH_HTTP_STATUS)
        val linkHealthErrorIndex = getColumnIndexOrThrow(COLUMN_LINK_HEALTH_ERROR)
        val linkLastCheckedIndex = getColumnIndexOrThrow(COLUMN_LINK_LAST_CHECKED_AT)
        val linkLastSuccessIndex = getColumnIndexOrThrow(COLUMN_LINK_LAST_SUCCESS_AT)
        val linkEffectiveUrlIndex = getColumnIndexOrThrow(COLUMN_LINK_EFFECTIVE_URL)
        val resourceAutoTags = JSONArray(
            getString(getColumnIndexOrThrow(COLUMN_RESOURCE_AUTO_TAGS)),
        ).let { values ->
            buildList {
                for (index in 0 until values.length()) {
                    add(values.getString(index))
                }
            }
        }
        val resourceCategories = JSONArray(
            getString(getColumnIndexOrThrow(COLUMN_RESOURCE_CATEGORIES)),
        ).let { values ->
            buildList {
                for (index in 0 until values.length()) {
                    add(values.getString(index))
                }
            }
        }
        val wordPhoneticIndex = getColumnIndexOrThrow(COLUMN_WORD_PHONETIC)
        val wordMeaningIndex = getColumnIndexOrThrow(COLUMN_WORD_MEANING)
        val wordExampleIndex = getColumnIndexOrThrow(COLUMN_WORD_EXAMPLE)
        val lastReviewIndex = getColumnIndexOrThrow(COLUMN_LAST_REVIEW_AT)
        val nextReviewIndex = getColumnIndexOrThrow(COLUMN_NEXT_REVIEW_AT)
        val audioMimeTypeIndex = getColumnIndexOrThrow(COLUMN_AUDIO_MIME_TYPE)
        val audioSizeIndex = getColumnIndexOrThrow(COLUMN_AUDIO_SIZE_BYTES)
        val audioDurationIndex = getColumnIndexOrThrow(COLUMN_AUDIO_DURATION_MS)
        val transcriptIndex = getColumnIndexOrThrow(COLUMN_TRANSCRIPT)
        val localAudioPathIndex = getColumnIndexOrThrow(COLUMN_LOCAL_AUDIO_PATH)
        val imageMimeTypeIndex = getColumnIndexOrThrow(COLUMN_IMAGE_MIME_TYPE)
        val imageSizeIndex = getColumnIndexOrThrow(COLUMN_IMAGE_SIZE_BYTES)
        val imageWidthIndex = getColumnIndexOrThrow(COLUMN_IMAGE_WIDTH)
        val imageHeightIndex = getColumnIndexOrThrow(COLUMN_IMAGE_HEIGHT)
        val imageHashIndex = getColumnIndexOrThrow(COLUMN_IMAGE_HASH)
        val imageOcrTextIndex = getColumnIndexOrThrow(COLUMN_IMAGE_OCR_TEXT)
        val imageOcrErrorIndex = getColumnIndexOrThrow(COLUMN_IMAGE_OCR_ERROR)
        val imageOcrSourceIndex = getColumnIndexOrThrow(COLUMN_IMAGE_OCR_SOURCE)
        val imageOcrUpdatedAtIndex = getColumnIndexOrThrow(COLUMN_IMAGE_OCR_UPDATED_AT)
        val imageAutoTags = JSONArray(
            getString(getColumnIndexOrThrow(COLUMN_IMAGE_AUTO_TAGS)),
        ).let { values ->
            buildList {
                for (index in 0 until values.length()) {
                    add(values.getString(index))
                }
            }
        }
        val deletedAtIndex = getColumnIndex(COLUMN_DELETED_AT)
        val syncErrorIndex = getColumnIndex(COLUMN_SYNC_ERROR)
        val imagesIndex = getColumnIndex(COLUMN_IMAGES)
        val syncStateName = getString(getColumnIndexOrThrow(COLUMN_SYNC_STATE))
        val collectionsArray = JSONArray(
            getString(getColumnIndexOrThrow(COLUMN_COLLECTIONS)),
        )
        val collections = buildList {
            for (index in 0 until collectionsArray.length()) {
                add(collectionsArray.getString(index))
            }
        }
        return Memo(
            id = if (isNull(remoteIdIndex)) null else getString(remoteIdIndex),
            clientId = getString(getColumnIndexOrThrow(COLUMN_CLIENT_ID)),
            type = getString(getColumnIndexOrThrow(COLUMN_TYPE)),
            title = getString(getColumnIndexOrThrow(COLUMN_TITLE)),
            body = getString(getColumnIndexOrThrow(COLUMN_BODY)),
            sourceUrl = if (isNull(sourceUrlIndex)) null else getString(sourceUrlIndex),
            sourceTitle = if (isNull(sourceTitleIndex)) null else getString(sourceTitleIndex),
            resourceDescription = if (isNull(resourceDescriptionIndex)) {
                null
            } else {
                getString(resourceDescriptionIndex)
            },
            resourceAiSummary = if (isNull(resourceAiSummaryIndex)) {
                null
            } else {
                getString(resourceAiSummaryIndex)
            },
            resourceSiteName = if (isNull(resourceSiteNameIndex)) {
                null
            } else {
                getString(resourceSiteNameIndex)
            },
            resourceImageUrl = if (isNull(resourceImageUrlIndex)) {
                null
            } else {
                getString(resourceImageUrlIndex)
            },
            resourceCategory = if (isNull(resourceCategoryIndex)) {
                null
            } else {
                getString(resourceCategoryIndex)
            },
            resourceCategoryLabel = if (isNull(resourceCategoryLabelIndex)) {
                null
            } else {
                getString(resourceCategoryLabelIndex)
            },
            resourceCategories = resourceCategories,
            resourceKind = if (isNull(resourceKindIndex)) null else getString(resourceKindIndex),
            resourceReadingStatus = if (isNull(resourceReadingStatusIndex)) {
                null
            } else {
                getString(resourceReadingStatusIndex)
            },
            resourceCategoryStatus = getString(
                getColumnIndexOrThrow(COLUMN_RESOURCE_CATEGORY_STATUS),
            ),
            resourceAutoTags = resourceAutoTags,
            resourceImportFolder = if (isNull(resourceImportFolderIndex)) {
                null
            } else {
                getString(resourceImportFolderIndex)
            },
            linkHealthStatus = getString(getColumnIndexOrThrow(COLUMN_LINK_HEALTH_STATUS)),
            linkHealthHttpStatus = if (isNull(linkHealthHttpStatusIndex)) {
                null
            } else {
                getInt(linkHealthHttpStatusIndex)
            },
            linkHealthError = if (isNull(linkHealthErrorIndex)) {
                null
            } else {
                getString(linkHealthErrorIndex)
            },
            linkLastCheckedAt = if (isNull(linkLastCheckedIndex)) {
                null
            } else {
                getString(linkLastCheckedIndex)
            },
            linkLastSuccessAt = if (isNull(linkLastSuccessIndex)) {
                null
            } else {
                getString(linkLastSuccessIndex)
            },
            linkEffectiveUrl = if (isNull(linkEffectiveUrlIndex)) {
                null
            } else {
                getString(linkEffectiveUrlIndex)
            },
            wordPhonetic = if (isNull(wordPhoneticIndex)) null else getString(wordPhoneticIndex),
            wordMeaning = if (isNull(wordMeaningIndex)) null else getString(wordMeaningIndex),
            wordExample = if (isNull(wordExampleIndex)) null else getString(wordExampleIndex),
            familiarity = getInt(getColumnIndexOrThrow(COLUMN_FAMILIARITY)),
            reviewCount = getInt(getColumnIndexOrThrow(COLUMN_REVIEW_COUNT)),
            lastReviewAt = if (isNull(lastReviewIndex)) null else getString(lastReviewIndex),
            nextReviewAt = if (isNull(nextReviewIndex)) null else getString(nextReviewIndex),
            audioMimeType = if (isNull(audioMimeTypeIndex)) null else getString(audioMimeTypeIndex),
            audioSizeBytes = if (isNull(audioSizeIndex)) null else getInt(audioSizeIndex),
            audioDurationMs = if (isNull(audioDurationIndex)) null else getInt(audioDurationIndex),
            transcript = if (isNull(transcriptIndex)) null else getString(transcriptIndex),
            transcriptStatus = getString(getColumnIndexOrThrow(COLUMN_TRANSCRIPT_STATUS)),
            localAudioPath = if (isNull(localAudioPathIndex)) {
                null
            } else {
                getString(localAudioPathIndex)
            },
            imageMimeType = if (isNull(imageMimeTypeIndex)) null else getString(imageMimeTypeIndex),
            imageSizeBytes = if (isNull(imageSizeIndex)) null else getInt(imageSizeIndex),
            imageWidth = if (isNull(imageWidthIndex)) null else getInt(imageWidthIndex),
            imageHeight = if (isNull(imageHeightIndex)) null else getInt(imageHeightIndex),
            imageHash = if (isNull(imageHashIndex)) null else getString(imageHashIndex),
            imageOcrText = if (isNull(imageOcrTextIndex)) null else getString(imageOcrTextIndex),
            imageOcrStatus = getString(getColumnIndexOrThrow(COLUMN_IMAGE_OCR_STATUS)),
            imageOcrError = if (isNull(imageOcrErrorIndex)) null else getString(imageOcrErrorIndex),
            imageOcrSource = if (isNull(imageOcrSourceIndex)) {
                null
            } else {
                getString(imageOcrSourceIndex)
            },
            imageAutoTags = imageAutoTags,
            imageOcrUpdatedAt = if (isNull(imageOcrUpdatedAtIndex)) {
                null
            } else {
                getString(imageOcrUpdatedAtIndex)
            },
            tags = tags,
            collections = collections,
            starred = getInt(getColumnIndexOrThrow(COLUMN_STARRED)) != 0,
            status = getString(getColumnIndexOrThrow(COLUMN_STATUS)),
            version = getInt(getColumnIndexOrThrow(COLUMN_VERSION)),
            createdAt = getString(getColumnIndexOrThrow(COLUMN_CREATED_AT)),
            updatedAt = getString(getColumnIndexOrThrow(COLUMN_UPDATED_AT)),
            syncState = runCatching { SyncState.valueOf(syncStateName) }
                .getOrDefault(SyncState.FAILED),
            deletedAt = deletedAtIndex.takeIf { it >= 0 && !isNull(it) }?.let(::getString),
            syncError = syncErrorIndex.takeIf { it >= 0 && !isNull(it) }?.let(::getString),
            images = imagesIndex.takeIf { it >= 0 && !isNull(it) }
                ?.let { memoImagesFromJson(getString(it)) }
                .orEmpty(),
        )
    }

    private companion object {
        const val DATABASE_NAME = "memoisle.db"
        const val DATABASE_VERSION = 18
        const val CREATE_SYNC_STATE_SQL = """
            CREATE TABLE sync_state (
                state_id INTEGER PRIMARY KEY CHECK (state_id = 1),
                cursor TEXT,
                cursor_id TEXT,
                change_seq INTEGER
            )
        """
        const val CREATE_SYNC_META_SQL = """
            CREATE TABLE IF NOT EXISTS sync_meta (
                meta_key TEXT PRIMARY KEY,
                meta_value TEXT
            )
        """
        const val TABLE_SYNC_META = "sync_meta"
        const val COLUMN_META_KEY = "meta_key"
        const val COLUMN_META_VALUE = "meta_value"
        const val COLUMN_SYNC_ERROR = "sync_error"
        const val COLUMN_IMAGES = "images_json"
        const val CREATE_REMOTE_ID_INDEX_SQL =
            "CREATE INDEX IF NOT EXISTS index_memo_remote_id ON memo(remote_id)"
        const val TABLE_MEMO = "memo"
        const val TABLE_SYNC_STATE = "sync_state"
        const val COLUMN_STATE_ID = "state_id"
        const val COLUMN_CURSOR = "cursor"
        const val COLUMN_CURSOR_ID = "cursor_id"
        const val COLUMN_CHANGE_SEQ = "change_seq"
        const val SYNC_STATE_ID = 1
        const val COLUMN_CLIENT_ID = "client_id"
        const val COLUMN_REMOTE_ID = "remote_id"
        const val COLUMN_TYPE = "type"
        const val COLUMN_TITLE = "title"
        const val COLUMN_BODY = "body"
        const val COLUMN_SOURCE_URL = "source_url"
        const val COLUMN_SOURCE_TITLE = "source_title"
        const val COLUMN_RESOURCE_DESCRIPTION = "resource_description"
        const val COLUMN_RESOURCE_AI_SUMMARY = "resource_ai_summary"
        const val COLUMN_RESOURCE_SITE_NAME = "resource_site_name"
        const val COLUMN_RESOURCE_IMAGE_URL = "resource_image_url"
        const val COLUMN_RESOURCE_CATEGORY = "resource_category"
        const val COLUMN_RESOURCE_CATEGORY_LABEL = "resource_category_label"
        const val COLUMN_RESOURCE_CATEGORIES = "resource_categories_json"
        const val COLUMN_RESOURCE_KIND = "resource_kind"
        const val COLUMN_RESOURCE_READING_STATUS = "resource_reading_status"
        const val COLUMN_RESOURCE_CATEGORY_STATUS = "resource_category_status"
        const val COLUMN_RESOURCE_AUTO_TAGS = "resource_auto_tags_json"
        const val COLUMN_RESOURCE_IMPORT_FOLDER = "resource_import_folder"
        const val COLUMN_LINK_HEALTH_STATUS = "link_health_status"
        const val COLUMN_LINK_HEALTH_HTTP_STATUS = "link_health_http_status"
        const val COLUMN_LINK_HEALTH_ERROR = "link_health_error"
        const val COLUMN_LINK_LAST_CHECKED_AT = "link_last_checked_at"
        const val COLUMN_LINK_LAST_SUCCESS_AT = "link_last_success_at"
        const val COLUMN_LINK_EFFECTIVE_URL = "link_effective_url"
        const val COLUMN_WORD_PHONETIC = "word_phonetic"
        const val COLUMN_WORD_MEANING = "word_meaning"
        const val COLUMN_WORD_EXAMPLE = "word_example"
        const val COLUMN_FAMILIARITY = "familiarity"
        const val COLUMN_REVIEW_COUNT = "review_count"
        const val COLUMN_LAST_REVIEW_AT = "last_review_at"
        const val COLUMN_NEXT_REVIEW_AT = "next_review_at"
        const val COLUMN_AUDIO_MIME_TYPE = "audio_mime_type"
        const val COLUMN_AUDIO_SIZE_BYTES = "audio_size_bytes"
        const val COLUMN_AUDIO_DURATION_MS = "audio_duration_ms"
        const val COLUMN_TRANSCRIPT = "transcript"
        const val COLUMN_TRANSCRIPT_STATUS = "transcript_status"
        const val COLUMN_LOCAL_AUDIO_PATH = "local_audio_path"
        const val COLUMN_IMAGE_MIME_TYPE = "image_mime_type"
        const val COLUMN_IMAGE_SIZE_BYTES = "image_size_bytes"
        const val COLUMN_IMAGE_WIDTH = "image_width"
        const val COLUMN_IMAGE_HEIGHT = "image_height"
        const val COLUMN_IMAGE_HASH = "image_hash"
        const val COLUMN_IMAGE_OCR_TEXT = "image_ocr_text"
        const val COLUMN_IMAGE_OCR_STATUS = "image_ocr_status"
        const val COLUMN_IMAGE_OCR_ERROR = "image_ocr_error"
        const val COLUMN_IMAGE_OCR_SOURCE = "image_ocr_source"
        const val COLUMN_IMAGE_AUTO_TAGS = "image_auto_tags_json"
        const val COLUMN_IMAGE_OCR_UPDATED_AT = "image_ocr_updated_at"
        const val COLUMN_TAGS = "tags_json"
        const val COLUMN_COLLECTIONS = "collections_json"
        const val COLUMN_STARRED = "starred"
        const val COLUMN_STATUS = "status"
        const val COLUMN_VERSION = "version"
        const val COLUMN_CREATED_AT = "created_at"
        const val COLUMN_UPDATED_AT = "updated_at"
        const val COLUMN_SYNC_STATE = "sync_state"
        const val COLUMN_DELETED_AT = "deleted_at"
        val ALL_COLUMNS = arrayOf(
            COLUMN_CLIENT_ID,
            COLUMN_REMOTE_ID,
            COLUMN_TYPE,
            COLUMN_TITLE,
            COLUMN_BODY,
            COLUMN_SOURCE_URL,
            COLUMN_SOURCE_TITLE,
            COLUMN_RESOURCE_DESCRIPTION,
            COLUMN_RESOURCE_AI_SUMMARY,
            COLUMN_RESOURCE_SITE_NAME,
            COLUMN_RESOURCE_IMAGE_URL,
            COLUMN_RESOURCE_CATEGORY,
            COLUMN_RESOURCE_CATEGORY_LABEL,
            COLUMN_RESOURCE_CATEGORIES,
            COLUMN_RESOURCE_KIND,
            COLUMN_RESOURCE_READING_STATUS,
            COLUMN_RESOURCE_CATEGORY_STATUS,
            COLUMN_RESOURCE_AUTO_TAGS,
            COLUMN_RESOURCE_IMPORT_FOLDER,
            COLUMN_LINK_HEALTH_STATUS,
            COLUMN_LINK_HEALTH_HTTP_STATUS,
            COLUMN_LINK_HEALTH_ERROR,
            COLUMN_LINK_LAST_CHECKED_AT,
            COLUMN_LINK_LAST_SUCCESS_AT,
            COLUMN_LINK_EFFECTIVE_URL,
            COLUMN_WORD_PHONETIC,
            COLUMN_WORD_MEANING,
            COLUMN_WORD_EXAMPLE,
            COLUMN_FAMILIARITY,
            COLUMN_REVIEW_COUNT,
            COLUMN_LAST_REVIEW_AT,
            COLUMN_NEXT_REVIEW_AT,
            COLUMN_AUDIO_MIME_TYPE,
            COLUMN_AUDIO_SIZE_BYTES,
            COLUMN_AUDIO_DURATION_MS,
            COLUMN_TRANSCRIPT,
            COLUMN_TRANSCRIPT_STATUS,
            COLUMN_LOCAL_AUDIO_PATH,
            COLUMN_IMAGE_MIME_TYPE,
            COLUMN_IMAGE_SIZE_BYTES,
            COLUMN_IMAGE_WIDTH,
            COLUMN_IMAGE_HEIGHT,
            COLUMN_IMAGE_HASH,
            COLUMN_IMAGE_OCR_TEXT,
            COLUMN_IMAGE_OCR_STATUS,
            COLUMN_IMAGE_OCR_ERROR,
            COLUMN_IMAGE_OCR_SOURCE,
            COLUMN_IMAGE_AUTO_TAGS,
            COLUMN_IMAGE_OCR_UPDATED_AT,
            COLUMN_TAGS,
            COLUMN_COLLECTIONS,
            COLUMN_STARRED,
            COLUMN_STATUS,
            COLUMN_VERSION,
            COLUMN_CREATED_AT,
            COLUMN_UPDATED_AT,
            COLUMN_SYNC_STATE,
            COLUMN_DELETED_AT,
            COLUMN_SYNC_ERROR,
            COLUMN_IMAGES,
        )
    }
}

/** 同步元数据键：最近一次完整同步成功的时间（ISO-8601）。 */
internal const val META_LAST_SYNC_SUCCESS_AT = "last_sync_success_at"

/** SQLite 旧版本默认单条语句最多 999 个参数，这里留足余量。 */
internal const val SQL_IN_MAX_ARGUMENTS = 400

/** 一批 IN 查询：[placeholders] 形如 `?, ?, ?`，与 [arguments] 一一对应。 */
internal class SqlInChunk(val placeholders: String, val arguments: Array<String>)

/** 把参数切成每批不超过 [chunkSize] 个的 IN 子句；空集合返回空列表，调用方无需执行查询。 */
internal fun sqlInChunks(values: List<String>, chunkSize: Int = SQL_IN_MAX_ARGUMENTS): List<SqlInChunk> {
    require(chunkSize > 0) { "chunkSize must be positive" }
    return values.chunked(chunkSize).map { chunk ->
        SqlInChunk(
            placeholders = chunk.joinToString(", ") { "?" },
            arguments = chunk.toTypedArray(),
        )
    }
}
