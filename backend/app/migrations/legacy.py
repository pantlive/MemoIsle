"""引入 Alembic 之前的 SQLite 手写迁移。

旧版本每次启动都会先 ``create_all`` 再执行这里的补列与回填。现在它们只在
基线迁移 ``0001`` 中执行一次：既用于把旧库升级到基线结构，也让新库走同一条
路径（新库所有列都已存在，补列全部跳过，回填语句没有可更新的行）。

所有步骤保持幂等：中断后重跑，或对已经是最新结构的库执行，都不会出错。
以后的结构变更请写新的迁移脚本，不要再往这里追加。
"""

from __future__ import annotations

from typing import Any

from sqlalchemy import inspect, text
from sqlalchemy.engine import Connection

# 补列语句全部来自下面的固定映射（表名、列名、列定义），不拼接外部输入。
USER_COLUMNS = {
    "email_verified": "BOOLEAN NOT NULL DEFAULT 0",
    "link_health_enabled": "BOOLEAN NOT NULL DEFAULT 1",
    "link_health_interval_hours": "INTEGER NOT NULL DEFAULT 720",
    "review_daily_limit": "INTEGER NOT NULL DEFAULT 10",
    "review_intervals_days": "JSON NOT NULL DEFAULT '[1,3,7,14,30,60]'",
    "browser_history_extended_search": "BOOLEAN NOT NULL DEFAULT 0",
}

MEMO_COLUMNS = {
    # 可空字段不修改旧分类与完成标记，支持原库直接升级。
    "resource_text_excerpt": "TEXT",
    "resource_ai_assessment": "JSON",
    "source_url": "VARCHAR(2048)",
    "canonical_url": "VARCHAR(2048)",
    "source_title": "VARCHAR(200)",
    "resource_page_title": "VARCHAR(300)",
    "resource_description": "TEXT",
    "resource_ai_summary": "TEXT",
    "resource_ai_summary_attempted_at": "DATETIME",
    "resource_site_name": "VARCHAR(200)",
    "resource_favicon_url": "VARCHAR(2048)",
    "resource_image_url": "VARCHAR(2048)",
    "resource_metadata_status": "VARCHAR(30) NOT NULL DEFAULT 'none'",
    "resource_metadata_error": "VARCHAR(100)",
    "resource_category": "VARCHAR(50)",
    "resource_category_label": "VARCHAR(100)",
    "resource_category_status": "VARCHAR(30) NOT NULL DEFAULT 'none'",
    "resource_category_confidence": "FLOAT",
    "resource_category_source": "VARCHAR(30)",
    "resource_ai_classified_at": "DATETIME",
    "resource_ai_review_required": "BOOLEAN NOT NULL DEFAULT 0",
    "resource_ai_auto_pending": "BOOLEAN NOT NULL DEFAULT 0",
    "resource_ai_confirmation_pending": "BOOLEAN NOT NULL DEFAULT 0",
    "resource_ai_confirmation": "JSON",
    "resource_kind": "VARCHAR(30)",
    "resource_reading_status": "VARCHAR(30)",
    "resource_auto_tags": "JSON NOT NULL DEFAULT '[]'",
    "resource_title_user_defined": "BOOLEAN NOT NULL DEFAULT 0",
    "resource_last_enriched_at": "DATETIME",
    "resource_import_folder": "VARCHAR(1000)",
    "resource_import_batch_id": "VARCHAR(36)",
    "link_health_status": "VARCHAR(30) NOT NULL DEFAULT 'unchecked'",
    "link_health_http_status": "INTEGER",
    "link_health_error": "VARCHAR(100)",
    "link_last_checked_at": "DATETIME",
    "link_last_success_at": "DATETIME",
    "link_next_check_at": "DATETIME",
    "link_consecutive_failures": "INTEGER NOT NULL DEFAULT 0",
    "link_effective_url": "VARCHAR(2048)",
    "link_metadata_fingerprint": "VARCHAR(64)",
    "word_us_audio_url": "VARCHAR(2048)",
    "word_uk_audio_url": "VARCHAR(2048)",
    "word_phonetic": "VARCHAR(120)",
    "normalized_lemma": "VARCHAR(200)",
    "word_meaning": "TEXT",
    "word_example": "TEXT",
    "familiarity": "INTEGER NOT NULL DEFAULT 0",
    "review_count": "INTEGER NOT NULL DEFAULT 0",
    "last_review_at": "DATETIME",
    "next_review_at": "DATETIME",
    "audio_storage_name": "VARCHAR(100)",
    "audio_mime_type": "VARCHAR(100)",
    "audio_size_bytes": "INTEGER",
    "audio_duration_ms": "INTEGER",
    "image_storage_name": "VARCHAR(100)",
    "image_mime_type": "VARCHAR(100)",
    "image_size_bytes": "INTEGER",
    "image_width": "INTEGER",
    "image_height": "INTEGER",
    "image_hash": "VARCHAR(64)",
    "image_thumbnail_storage_name": "VARCHAR(100)",
    "image_ocr_text": "TEXT",
    "image_ocr_status": "VARCHAR(30) NOT NULL DEFAULT 'none'",
    "image_ocr_error": "VARCHAR(500)",
    "image_ocr_source": "VARCHAR(30)",
    "image_auto_tags": "JSON NOT NULL DEFAULT '[]'",
    "image_ocr_updated_at": "DATETIME",
    "transcript": "TEXT",
    "transcript_status": "VARCHAR(30) NOT NULL DEFAULT 'none'",
    "collections": "JSON NOT NULL DEFAULT '[]'",
    "starred": "BOOLEAN NOT NULL DEFAULT 0",
    "resource_open_count": "INTEGER NOT NULL DEFAULT 0",
    "resource_last_opened_at": "DATETIME",
    "resource_quick_access_hidden": "BOOLEAN NOT NULL DEFAULT 0",
    "resource_import_tags": "JSON NOT NULL DEFAULT '[]'",
    "deleted_at": "DATETIME",
    "status_before_trash": "VARCHAR(20)",
    "resource_categories": "JSON NOT NULL DEFAULT '[]'",
    "ebook_provider": "VARCHAR(20)",
    "ebook_file_id": "VARCHAR(120)",
    "ebook_path": "VARCHAR(1000)",
    "ebook_share_url": "VARCHAR(2048)",
    "ebook_format": "VARCHAR(20)",
    "ebook_size_bytes": "INTEGER",
    "ebook_snapshot": "JSON",
}

TABLE_COLUMNS: dict[str, dict[str, str]] = {
    "resource_classification_job": {
        "automatic": "BOOLEAN NOT NULL DEFAULT 0",
        # 只补字段，保留原队列、游标和全部成功或未确定计数。
        "error_code": "VARCHAR(40)",
        "retry_count": "INTEGER NOT NULL DEFAULT 0",
        "next_retry_at": "DATETIME",
    },
    "model_provider_setting": {
        # 已有账号凭据保持原值，只补充可空的请求地址。
        "base_url": "VARCHAR(2048)",
        # 空值继续使用服务器默认阈值，兼容升级前保存的账号配置。
        "min_confidence": "FLOAT",
    },
    "bookmark_import_item": {"tags": "JSON NOT NULL DEFAULT '[]'"},
    "browser_bookmark_snapshot": {"revision": "INTEGER NOT NULL DEFAULT 0"},
    "ebook_transfer_job": {
        "tags": "JSON NOT NULL DEFAULT '[]'",
        "collections": "JSON NOT NULL DEFAULT '[]'",
        "note": "TEXT",
    },
    "vault_security_setting": {
        "totp_failure_count": "INTEGER NOT NULL DEFAULT 0",
        "totp_failure_window_started_at": "DATETIME",
        "alert_sent_at": "DATETIME",
        "alert_suppressed_count": "INTEGER NOT NULL DEFAULT 0",
        "totp_pending_secret_cipher": "TEXT",
    },
    "resource_category_template": {
        "parent_code": "VARCHAR(50)",
        # 分类口径：老模板补空列，判定时按“只给类名”降级处理。
        "definition": "TEXT",
        "include_examples": "TEXT",
        "exclude_examples": "TEXT",
    },
}


def _column_names(connection: Connection, table_name: str) -> set[str]:
    return {column["name"] for column in inspect(connection).get_columns(table_name)}


def _add_missing_columns(
    connection: Connection,
    table_name: str,
    columns: dict[str, str],
) -> set[str]:
    """补齐缺少的列，返回补列前已有的列名。"""

    existing = _column_names(connection, table_name)
    for name, definition in columns.items():
        if name not in existing:
            connection.execute(
                text(f"ALTER TABLE {table_name} ADD COLUMN {name} {definition}"),
            )
    return existing


def upgrade_legacy_sqlite(connection: Connection) -> None:
    """把旧 SQLite 库补齐到基线结构，并执行一次性的数据回填。

    调用前基线迁移已经建好所有缺失的表，这里只处理已有表缺列的情况。
    """

    _add_missing_columns(connection, "user", USER_COLUMNS)
    memo_columns = _add_missing_columns(connection, "memo", MEMO_COLUMNS)
    for table_name, columns in TABLE_COLUMNS.items():
        _add_missing_columns(connection, table_name, columns)

    if "canonical_url" not in memo_columns:
        # 旧库补列后按现有来源网址回填一次，去重与历史标记才能用上索引。
        backfill_canonical_urls(connection)
    if "resource_ai_classified_at" not in memo_columns:
        # 旧版成功的 Jev/LLM 分类同样视为已处理，升级后不重复收费。
        connection.execute(text(
            "UPDATE memo SET resource_ai_classified_at = updated_at "
            "WHERE resource_category_source IN ('jev', 'llm')",
        ))
    if "resource_ai_confirmation_pending" not in memo_columns:
        # 只恢复旧批次已经尝试过的未确定条目，不补造模型候选或改写进度。
        connection.execute(text(
            "UPDATE memo SET resource_ai_confirmation_pending = 1 "
            "WHERE type = 'resource' AND status != 'trashed' "
            "AND source_url IS NOT NULL AND ebook_provider IS NULL "
            "AND resource_ai_classified_at IS NULL "
            "AND (resource_category_source IS NULL OR "
            "resource_category_source NOT IN "
            "('manual','user_rule','jev','llm')) "
            "AND link_health_status != 'failed' "
            "AND (json_extract(resource_ai_assessment, '$.status') "
            "= 'uncertain' "
            "OR EXISTS (SELECT 1 FROM resource_classification_job AS job, "
            "json_each(job.memo_ids) AS item WHERE job.user_id = memo.user_id "
            "AND item.value = memo.id "
            "AND CAST(item.key AS INTEGER) < job.processed_count))",
        ))

    upgrade_browser_history_schema(connection)
    _backfill_memo_defaults(connection)
    _deduplicate_verification_codes(connection)


def _backfill_memo_defaults(connection: Connection) -> None:
    """旧条目在新增字段后补齐默认值。"""

    from app.word_service import normalize_word_lemma

    word_rows = connection.execute(
        text("SELECT id, title FROM memo WHERE type = 'word'"),
    ).all()
    for word_id, title in word_rows:
        connection.execute(
            text("UPDATE memo SET normalized_lemma = :normalized_lemma WHERE id = :id"),
            {"id": word_id, "normalized_lemma": normalize_word_lemma(title)},
        )
    statements = (
        # 旧资料在新增字段后进入待处理状态，其他类型保持 none。
        "UPDATE memo SET resource_metadata_status = 'pending', "
        "resource_category_status = 'pending' "
        "WHERE type = 'resource' AND resource_metadata_status = 'none'",
        "UPDATE memo SET deleted_at = updated_at "
        "WHERE status = 'trashed' AND deleted_at IS NULL",
        "UPDATE memo SET status_before_trash = "
        "CASE WHEN type = 'idea' THEN 'inbox' ELSE 'active' END "
        "WHERE status = 'trashed' AND status_before_trash IS NULL",
        # 旧网页资料补齐内容形态与阅读进度默认值。
        "UPDATE memo SET resource_kind = 'other' "
        "WHERE type = 'resource' AND resource_kind IS NULL",
        "UPDATE memo SET resource_reading_status = 'unread' "
        "WHERE type = 'resource' AND resource_reading_status IS NULL",
        # 旧系统分类补齐显示名称，用户自定义分类由分类任务写入名称。
        "UPDATE memo SET resource_category_label = "
        "CASE resource_category "
        "WHEN 'learning' THEN '学习资料' "
        "WHEN 'article' THEN '文章阅读' "
        "WHEN 'media' THEN '视频与音频' "
        "WHEN 'tool' THEN '工具与服务' "
        "WHEN 'book_paper' THEN '书籍与论文' "
        "WHEN 'product' THEN '商品与好物' "
        "WHEN 'other' THEN '其他' END "
        "WHERE type = 'resource' AND resource_category_label IS NULL",
        # 旧资料新增巡检字段后，从下一轮调度开始逐步检查来源链接。
        "UPDATE memo SET link_next_check_at = CURRENT_TIMESTAMP "
        "WHERE type = 'resource' AND source_url IS NOT NULL "
        "AND link_next_check_at IS NULL",
        # 旧单词补齐规范化词形，供重复检测使用。
        "UPDATE memo SET normalized_lemma = lower(trim(title)) "
        "WHERE type = 'word' AND normalized_lemma IS NULL",
        "UPDATE memo SET resource_categories = "
        "'[\"' || resource_category || '\"]' "
        "WHERE type = 'resource' "
        "AND resource_category IS NOT NULL "
        "AND resource_category != '' "
        "AND (resource_categories IS NULL "
        "OR resource_categories = '[]' "
        "OR resource_categories = 'null')",
    )
    for statement in statements:
        connection.execute(text(statement))


def _deduplicate_verification_codes(connection: Connection) -> None:
    """同一邮箱只保留最新一条未消费验证码。

    基线随后要建“每个邮箱最多一条未消费验证码”的唯一索引，
    旧库里的重复数据必须先处理掉，否则建索引失败。
    """

    unconsumed = connection.execute(
        text(
            "SELECT id, email, sent_at FROM auth_verification_code "
            "WHERE consumed_at IS NULL"
        ),
    ).all()
    latest_by_email: dict[str, tuple[str, Any]] = {}
    for code_id, email, sent_at in unconsumed:
        current = latest_by_email.get(email)
        if current is None or sent_at > current[1]:
            latest_by_email[email] = (code_id, sent_at)
    keep_ids = {code_id for code_id, _ in latest_by_email.values()}
    for code_id, _email, _sent_at in unconsumed:
        if code_id not in keep_ids:
            connection.execute(
                text(
                    "UPDATE auth_verification_code "
                    "SET consumed_at = CURRENT_TIMESTAMP WHERE id = :id"
                ),
                {"id": code_id},
            )


def upgrade_browser_history_schema(connection: Connection) -> None:
    """把浏览历史升级成「按设备隔离」。

    早期版本按 (user_id, url_key) 去重，一台设备清空历史会把另一台设备的
    记录一起删掉。这里补上 device_id 并把唯一键换成
    (user_id, device_id, url_key)，旧数据统一落到 ``legacy`` 设备。

    同时把列表索引升级成包含 id 的版本：旧索引只有
    (user_id, last_visited_at)，同秒多条排序要靠临时 B 树。
    """

    entry_columns = _column_names(connection, "browser_history_entry")
    if "device_id" not in entry_columns:
        connection.execute(text(
            "ALTER TABLE browser_history_entry "
            "ADD COLUMN device_id VARCHAR(64) NOT NULL DEFAULT 'legacy'",
        ))

    _add_missing_columns(
        connection,
        "browser_history_sync_state",
        {
            "device_id": "VARCHAR(64) NOT NULL DEFAULT 'legacy'",
            "device_name": "VARCHAR(120) NOT NULL DEFAULT ''",
            # 老数据的设备标识本来就是随机的，指纹留空表示「未知」，
            # 不与新设备误判为同一台机器。
            "hardware_key": "VARCHAR(64) NOT NULL DEFAULT ''",
            "install_id": "VARCHAR(64) NOT NULL DEFAULT ''",
        },
    )

    # SQLite 不能直接改唯一约束，只能重建索引：旧的 (user_id, url_key)
    # 会挡住「两台设备访问同一网址」，必须换成带 device_id 的版本。
    replace_history_unique_index(connection)
    upgrade_browser_history_indexes(connection)


def replace_history_unique_index(connection: Connection) -> None:
    """把历史的唯一约束从 (user_id, url_key) 换成带 device_id 的版本。"""

    wanted_name = "uq_browser_history_entry_user_device_url"
    table_sql = connection.execute(
        text(
            "SELECT sql FROM sqlite_master WHERE type = 'table' "
            "AND name = 'browser_history_entry'",
        ),
    ).scalar()
    if table_sql and wanted_name in table_sql:
        # 新建的表在建表语句里已经带上这个唯一约束。
        return
    rows = connection.execute(
        text(
            "SELECT name FROM sqlite_master WHERE type = 'index' "
            "AND tbl_name = 'browser_history_entry'",
        ),
    ).all()
    names = {row[0] for row in rows}
    legacy_name = "uq_browser_history_entry_user_url"
    if wanted_name in names:
        return
    if legacy_name in names:
        # 旧库的唯一键是单独建的唯一索引，可直接 DROP INDEX 拆掉。
        connection.execute(text(f"DROP INDEX IF EXISTS {legacy_name}"))
    connection.execute(text(
        f"CREATE UNIQUE INDEX {wanted_name} "
        "ON browser_history_entry (user_id, device_id, url_key)",
    ))


def upgrade_browser_history_indexes(connection: Connection) -> None:
    """把旧的两列翻页索引换成包含 id 的版本。

    其余缺失的索引由基线迁移按模型补建。
    """

    rows = connection.execute(
        text("PRAGMA index_info('ix_browser_history_entry_user_visited')"),
    ).all()
    if rows and len(rows) != 3:
        connection.execute(
            text("DROP INDEX IF EXISTS ix_browser_history_entry_user_visited"),
        )
        connection.execute(text(
            "CREATE INDEX ix_browser_history_entry_user_visited "
            "ON browser_history_entry (user_id, last_visited_at, id)",
        ))


def backfill_canonical_urls(connection: Connection) -> None:
    """为旧网页资料回填规范化网址。

    规范化逻辑在 Python 里（IDNA、默认端口、去 fragment），
    无法用一条 SQL 表达，因此逐条计算；只跑一次，之后由写入路径维护。
    """

    from app.url_normalization import canonicalize_resource_url

    rows = connection.execute(
        text(
            "SELECT id, source_url FROM memo "
            "WHERE type = 'resource' AND source_url IS NOT NULL "
            "AND canonical_url IS NULL",
        ),
    ).all()
    for memo_id, source_url in rows:
        try:
            canonical_url = canonicalize_resource_url(source_url or "")
        except ValueError:
            # 历史异常网址留空，不影响其余资料升级。
            continue
        connection.execute(
            text("UPDATE memo SET canonical_url = :url WHERE id = :id"),
            {"url": canonical_url, "id": memo_id},
        )
