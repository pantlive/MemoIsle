"""基线：建立当前全部表与索引，并把未纳入版本管理的旧库升级到同一结构。

Revision ID: 0001
Revises:
Create Date: 2026-12-14

表结构由 ``alembic revision --autogenerate`` 对着空库生成。为了兼容引入
Alembic 之前就存在的数据库，这里分三步执行：

1. 只创建尚不存在的表；
2. 在 SQLite 上执行 ``legacy.upgrade_legacy_sqlite``：补齐旧库缺少的列，
   并做一次性的数据回填（原先每次启动都会执行的手写迁移）；
3. 只创建尚不存在的索引。放在补列之后，旧表上的新索引才能建成功。

以后的结构变更请新建迁移脚本，不要修改本文件。
"""

from __future__ import annotations

import logging
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from app.migrations import legacy

revision: str = "0001"
down_revision: str | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

logger = logging.getLogger(__name__)


def upgrade() -> None:
    bind = op.get_bind()
    existing = set(sa.inspect(bind).get_table_names())
    _create_tables(existing)
    if bind.dialect.name == "sqlite":
        legacy.upgrade_legacy_sqlite(bind)
    _create_indexes()


def downgrade() -> None:
    # 基线之前没有可回退的版本，降级只会删光数据，直接拒绝。
    raise NotImplementedError("基线迁移不支持降级，请从迁移前的快照恢复")


def _create_table(existing: set[str], name: str, *elements: object) -> None:
    """表不存在时才创建；已有的旧表交给 legacy 补列。"""

    if name not in existing:
        op.create_table(name, *elements)


def _create_index(
    name: str,
    table_name: str,
    columns: list[str],
    **kwargs: object,
) -> None:
    """索引不存在时才创建。

    旧库里个别表可能缺少索引所需的列（不在已知的补列清单内），
    此时跳过并记录日志，保持引入 Alembic 之前“不因索引阻断启动”的行为。
    """

    inspector = sa.inspect(op.get_bind())
    if name in {index["name"] for index in inspector.get_indexes(table_name)}:
        return
    present = {column["name"] for column in inspector.get_columns(table_name)}
    missing = [column for column in columns if column not in present]
    if missing:
        logger.warning("跳过索引 %s：表 %s 缺少列 %s", name, table_name, missing)
        return
    op.create_index(name, table_name, columns, **kwargs)


def _create_tables(existing: set[str]) -> None:
    _create_table(
        existing,
        "auth_login_attempt",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("email", sa.String(length=320), nullable=False),
        sa.Column("successful", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_auth_login_attempt")),
    )

    _create_table(
        existing,
        "auth_verification_code",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("email", sa.String(length=320), nullable=False),
        sa.Column("code_hash", sa.String(length=64), nullable=False),
        sa.Column("sent_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("consumed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("attempt_count", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_auth_verification_code")),
    )

    _create_table(
        existing,
        "bookmark_folder_category",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("folder_path", sa.String(length=1000), nullable=False),
        sa.Column("categories_fingerprint", sa.String(length=64), nullable=False),
        sa.Column("category_code", sa.String(length=50), nullable=True),
        sa.Column("confidence", sa.Float(), nullable=True),
        sa.Column("model", sa.String(length=200), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_bookmark_folder_category")),
        sa.UniqueConstraint(
            "user_id",
            "folder_path",
            "categories_fingerprint",
            name="uq_bookmark_folder_category_user_folder",
        ),
    )

    _create_table(
        existing,
        "bookmark_folder_override",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("folder_path", sa.String(length=1000), nullable=False),
        sa.Column("category_code", sa.String(length=50), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_bookmark_folder_override")),
        sa.UniqueConstraint(
            "user_id", "folder_path", name="uq_bookmark_folder_override_user_folder"
        ),
    )

    _create_table(
        existing,
        "bookmark_import_batch",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("status", sa.String(length=30), nullable=False),
        sa.Column("total_count", sa.Integer(), nullable=False),
        sa.Column("valid_count", sa.Integer(), nullable=False),
        sa.Column("duplicate_count", sa.Integer(), nullable=False),
        sa.Column("imported_count", sa.Integer(), nullable=False),
        sa.Column("failed_count", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("undone_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_bookmark_import_batch")),
    )

    _create_table(
        existing,
        "browser_bookmark_snapshot",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("extension_id", sa.String(length=64), nullable=False),
        sa.Column("bookmarks", sa.JSON(), nullable=False),
        sa.Column("total_count", sa.Integer(), nullable=False),
        sa.Column("truncated", sa.Boolean(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("synced_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_browser_bookmark_snapshot")),
        sa.UniqueConstraint(
            "user_id", "extension_id", name="uq_browser_bookmark_snapshot_identity"
        ),
    )

    _create_table(
        existing,
        "browser_capture",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("extension_id", sa.String(length=64), nullable=False),
        sa.Column("nonce", sa.String(length=100), nullable=False),
        sa.Column("token_hash", sa.String(length=64), nullable=False),
        sa.Column("page_url", sa.String(length=2048), nullable=False),
        sa.Column("page_title", sa.String(length=300), nullable=False),
        sa.Column("favicon_url", sa.String(length=2048), nullable=True),
        sa.Column("status", sa.String(length=30), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("consumed_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_browser_capture")),
        sa.UniqueConstraint("token_hash", name="uq_browser_capture_token_hash"),
    )

    _create_table(
        existing,
        "browser_history_entry",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("device_id", sa.String(length=64), nullable=False),
        sa.Column("url_key", sa.String(length=64), nullable=False),
        sa.Column("page_url", sa.String(length=2048), nullable=False),
        sa.Column("page_title", sa.String(length=300), nullable=False),
        sa.Column("favicon_url", sa.String(length=2048), nullable=True),
        sa.Column("visit_count", sa.Integer(), nullable=False),
        sa.Column("first_visited_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("last_visited_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_browser_history_entry")),
        sa.UniqueConstraint(
            "user_id",
            "device_id",
            "url_key",
            name="uq_browser_history_entry_user_device_url",
        ),
    )

    _create_table(
        existing,
        "browser_history_sync_state",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("device_id", sa.String(length=64), nullable=False),
        sa.Column("hardware_key", sa.String(length=64), nullable=False),
        sa.Column("install_id", sa.String(length=64), nullable=False),
        sa.Column("extension_id", sa.String(length=64), nullable=False),
        sa.Column("device_name", sa.String(length=120), nullable=False),
        sa.Column("total_count", sa.Integer(), nullable=False),
        sa.Column("synced_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_browser_history_sync_state")),
        sa.UniqueConstraint(
            "user_id", "device_id", name="uq_browser_history_sync_state_device"
        ),
    )

    _create_table(
        existing,
        "browser_open_tab",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("extension_id", sa.String(length=64), nullable=False),
        sa.Column("tab_id", sa.Integer(), nullable=False),
        sa.Column("window_id", sa.Integer(), nullable=True),
        sa.Column("page_url", sa.String(length=2048), nullable=False),
        sa.Column("page_title", sa.String(length=300), nullable=False),
        sa.Column("favicon_url", sa.String(length=2048), nullable=True),
        sa.Column("status", sa.String(length=30), nullable=False),
        sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_browser_open_tab")),
        sa.UniqueConstraint(
            "user_id", "extension_id", "tab_id", name="uq_browser_open_tab_identity"
        ),
    )

    _create_table(
        existing,
        "forget_item",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("title", sa.String(length=100), nullable=False),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("pinned", sa.Boolean(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_forget_item")),
    )

    _create_table(
        existing,
        "image_organization_job",
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("action", sa.String(length=30), nullable=False),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("items", sa.JSON(), nullable=False),
        sa.Column("total_count", sa.Integer(), nullable=False),
        sa.Column("processed_count", sa.Integer(), nullable=False),
        sa.Column("succeeded_count", sa.Integer(), nullable=False),
        sa.Column("failed_count", sa.Integer(), nullable=False),
        sa.Column("skipped_count", sa.Integer(), nullable=False),
        sa.Column("error", sa.String(length=200), nullable=True),
        sa.Column("worker_token", sa.String(length=36), nullable=True),
        sa.Column("lease_expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("user_id", name=op.f("pk_image_organization_job")),
    )

    _create_table(
        existing,
        "ledger_entry",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("kind", sa.String(length=10), nullable=False),
        sa.Column("amount_cents", sa.BigInteger(), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("occurred_on", sa.Date(), nullable=False),
        sa.Column("category", sa.String(length=30), nullable=False),
        sa.Column("account", sa.String(length=30), nullable=True),
        sa.Column("note", sa.String(length=500), nullable=True),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_ledger_entry")),
    )

    _create_table(
        existing,
        "link_health_event",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("memo_id", sa.String(length=36), nullable=False),
        sa.Column("event_type", sa.String(length=50), nullable=False),
        sa.Column("health_status", sa.String(length=30), nullable=False),
        sa.Column("http_status", sa.Integer(), nullable=True),
        sa.Column("error_code", sa.String(length=100), nullable=True),
        sa.Column("effective_url", sa.String(length=2048), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_link_health_event")),
    )

    _create_table(
        existing,
        "link_health_site_pause",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("hostname", sa.String(length=253), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_link_health_site_pause")),
        sa.UniqueConstraint(
            "user_id", "hostname", name="uq_link_health_site_pause_user_host"
        ),
    )

    _create_table(
        existing,
        "memo",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("client_id", sa.String(length=36), nullable=False),
        sa.Column(
            "type",
            sa.Enum(
                "word", "resource", "idea", "image", name="memo_type", native_enum=False
            ),
            nullable=False,
        ),
        sa.Column("title", sa.String(length=200), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("source_url", sa.String(length=2048), nullable=True),
        sa.Column("canonical_url", sa.String(length=2048), nullable=True),
        sa.Column("source_title", sa.String(length=200), nullable=True),
        sa.Column("resource_page_title", sa.String(length=300), nullable=True),
        sa.Column("resource_description", sa.Text(), nullable=True),
        sa.Column("resource_ai_summary", sa.Text(), nullable=True),
        sa.Column(
            "resource_ai_summary_attempted_at",
            sa.DateTime(timezone=True),
            nullable=True,
        ),
        sa.Column("resource_site_name", sa.String(length=200), nullable=True),
        sa.Column("resource_favicon_url", sa.String(length=2048), nullable=True),
        sa.Column("resource_image_url", sa.String(length=2048), nullable=True),
        sa.Column("resource_metadata_status", sa.String(length=30), nullable=False),
        sa.Column("resource_metadata_error", sa.String(length=100), nullable=True),
        sa.Column("resource_category", sa.String(length=50), nullable=True),
        sa.Column("resource_category_label", sa.String(length=100), nullable=True),
        sa.Column("resource_category_status", sa.String(length=30), nullable=False),
        sa.Column("resource_category_confidence", sa.Float(), nullable=True),
        sa.Column("resource_category_source", sa.String(length=30), nullable=True),
        sa.Column(
            "resource_ai_classified_at", sa.DateTime(timezone=True), nullable=True
        ),
        sa.Column("resource_ai_review_required", sa.Boolean(), nullable=False),
        sa.Column("resource_ai_auto_pending", sa.Boolean(), nullable=False),
        sa.Column("resource_text_excerpt", sa.Text(), nullable=True),
        sa.Column("resource_ai_assessment", sa.JSON(), nullable=True),
        sa.Column("resource_ai_confirmation_pending", sa.Boolean(), nullable=False),
        sa.Column(
            "resource_ai_confirmation", sa.JSON(none_as_null=True), nullable=True
        ),
        sa.Column("resource_categories", sa.JSON(), nullable=False),
        sa.Column("resource_kind", sa.String(length=30), nullable=True),
        sa.Column("resource_reading_status", sa.String(length=30), nullable=True),
        sa.Column("resource_auto_tags", sa.JSON(), nullable=False),
        sa.Column("resource_title_user_defined", sa.Boolean(), nullable=False),
        sa.Column(
            "resource_last_enriched_at", sa.DateTime(timezone=True), nullable=True
        ),
        sa.Column("resource_import_folder", sa.String(length=1000), nullable=True),
        sa.Column("resource_import_tags", sa.JSON(), nullable=False),
        sa.Column("resource_import_batch_id", sa.String(length=36), nullable=True),
        sa.Column("ebook_provider", sa.String(length=20), nullable=True),
        sa.Column("ebook_file_id", sa.String(length=120), nullable=True),
        sa.Column("ebook_path", sa.String(length=1000), nullable=True),
        sa.Column("ebook_share_url", sa.String(length=2048), nullable=True),
        sa.Column("ebook_format", sa.String(length=20), nullable=True),
        sa.Column("ebook_size_bytes", sa.Integer(), nullable=True),
        sa.Column("ebook_snapshot", sa.JSON(), nullable=True),
        sa.Column("link_health_status", sa.String(length=30), nullable=False),
        sa.Column("link_health_http_status", sa.Integer(), nullable=True),
        sa.Column("link_health_error", sa.String(length=100), nullable=True),
        sa.Column("link_last_checked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("link_last_success_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("link_next_check_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("link_consecutive_failures", sa.Integer(), nullable=False),
        sa.Column("link_effective_url", sa.String(length=2048), nullable=True),
        sa.Column("link_metadata_fingerprint", sa.String(length=64), nullable=True),
        sa.Column("word_phonetic", sa.String(length=120), nullable=True),
        sa.Column("word_us_audio_url", sa.String(length=2048), nullable=True),
        sa.Column("word_uk_audio_url", sa.String(length=2048), nullable=True),
        sa.Column("normalized_lemma", sa.String(length=200), nullable=True),
        sa.Column("word_meaning", sa.Text(), nullable=True),
        sa.Column("word_example", sa.Text(), nullable=True),
        sa.Column("familiarity", sa.Integer(), nullable=False),
        sa.Column("review_count", sa.Integer(), nullable=False),
        sa.Column("last_review_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("next_review_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("audio_storage_name", sa.String(length=100), nullable=True),
        sa.Column("audio_mime_type", sa.String(length=100), nullable=True),
        sa.Column("audio_size_bytes", sa.Integer(), nullable=True),
        sa.Column("audio_duration_ms", sa.Integer(), nullable=True),
        sa.Column("image_storage_name", sa.String(length=100), nullable=True),
        sa.Column("image_mime_type", sa.String(length=100), nullable=True),
        sa.Column("image_size_bytes", sa.Integer(), nullable=True),
        sa.Column("image_width", sa.Integer(), nullable=True),
        sa.Column("image_height", sa.Integer(), nullable=True),
        sa.Column("image_hash", sa.String(length=64), nullable=True),
        sa.Column("image_thumbnail_storage_name", sa.String(length=100), nullable=True),
        sa.Column("image_ocr_text", sa.Text(), nullable=True),
        sa.Column("image_ocr_status", sa.String(length=30), nullable=False),
        sa.Column("image_ocr_error", sa.String(length=500), nullable=True),
        sa.Column("image_ocr_source", sa.String(length=30), nullable=True),
        sa.Column("image_auto_tags", sa.JSON(), nullable=False),
        sa.Column("image_ocr_updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("transcript", sa.Text(), nullable=True),
        sa.Column("transcript_status", sa.String(length=30), nullable=False),
        sa.Column("tags", sa.JSON(), nullable=False),
        sa.Column("collections", sa.JSON(), nullable=False),
        sa.Column("starred", sa.Boolean(), nullable=False),
        sa.Column("resource_open_count", sa.Integer(), nullable=False),
        sa.Column("resource_last_opened_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("resource_quick_access_hidden", sa.Boolean(), nullable=False),
        sa.Column(
            "status",
            sa.Enum(
                "inbox",
                "active",
                "archived",
                "trashed",
                name="memo_status",
                native_enum=False,
            ),
            nullable=False,
        ),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("status_before_trash", sa.String(length=20), nullable=True),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_memo")),
        sa.UniqueConstraint("user_id", "client_id", name="uq_memo_user_client"),
    )

    _create_table(
        existing,
        "memo_deletion",
        sa.Column("memo_id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("client_id", sa.String(length=36), nullable=False),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("memo_id", name=op.f("pk_memo_deletion")),
    )

    _create_table(
        existing,
        "resource_category_rule",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column("category_code", sa.String(length=50), nullable=False),
        sa.Column("match_type", sa.String(length=30), nullable=False),
        sa.Column("pattern", sa.String(length=500), nullable=False),
        sa.Column("priority", sa.Integer(), nullable=False),
        sa.Column("enabled", sa.Boolean(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_resource_category_rule")),
    )

    _create_table(
        existing,
        "resource_category_template",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("code", sa.String(length=50), nullable=False),
        sa.Column("parent_code", sa.String(length=50), nullable=True),
        sa.Column("name", sa.String(length=50), nullable=False),
        sa.Column("description", sa.String(length=300), nullable=True),
        sa.Column("definition", sa.Text(), nullable=True),
        sa.Column("include_examples", sa.Text(), nullable=True),
        sa.Column("exclude_examples", sa.Text(), nullable=True),
        sa.Column("is_active", sa.Boolean(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_resource_category_template")),
        sa.UniqueConstraint(
            "user_id", "code", name="uq_resource_category_template_user_code"
        ),
    )

    _create_table(
        existing,
        "user",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("email", sa.String(length=320), nullable=True),
        sa.Column("email_verified", sa.Boolean(), nullable=False),
        sa.Column("link_health_enabled", sa.Boolean(), nullable=False),
        sa.Column("link_health_interval_hours", sa.Integer(), nullable=False),
        sa.Column("review_daily_limit", sa.Integer(), nullable=False),
        sa.Column("review_intervals_days", sa.JSON(), nullable=False),
        sa.Column("browser_history_extended_search", sa.Boolean(), nullable=False),
        sa.Column("display_name", sa.String(length=120), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_user")),
        sa.UniqueConstraint("email", name="uq_user_email"),
    )

    _create_table(
        existing,
        "vault_access_grant",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("auth_session_id", sa.String(length=36), nullable=True),
        sa.Column("client_type", sa.String(length=16), nullable=False),
        sa.Column("ip_hash", sa.String(length=64), nullable=False),
        sa.Column("fingerprint_hash", sa.String(length=64), nullable=False),
        sa.Column("token_hash", sa.String(length=64), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_vault_access_grant")),
    )

    _create_table(
        existing,
        "vault_challenge",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("code_hash", sa.String(length=64), nullable=False),
        sa.Column("sent_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("consumed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("attempt_count", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_vault_challenge")),
    )

    _create_table(
        existing,
        "vault_item",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("ciphertext", sa.Text(), nullable=False),
        sa.Column("iv", sa.String(length=32), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_vault_item")),
    )

    _create_table(
        existing,
        "vault_key",
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("kdf", sa.String(length=30), nullable=False),
        sa.Column("kdf_iterations", sa.Integer(), nullable=False),
        sa.Column("kdf_salt", sa.String(length=64), nullable=False),
        sa.Column("wrapped_key", sa.String(length=128), nullable=False),
        sa.Column("wrap_iv", sa.String(length=32), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("user_id", name=op.f("pk_vault_key")),
    )

    _create_table(
        existing,
        "vault_security_setting",
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("totp_secret_cipher", sa.Text(), nullable=True),
        sa.Column("totp_pending_secret_cipher", sa.Text(), nullable=True),
        sa.Column("totp_enabled", sa.Boolean(), nullable=False),
        sa.Column("ip_allowlist", sa.JSON(), nullable=False),
        sa.Column("totp_failure_count", sa.Integer(), nullable=False),
        sa.Column(
            "totp_failure_window_started_at", sa.DateTime(timezone=True), nullable=True
        ),
        sa.Column("alert_sent_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("alert_suppressed_count", sa.Integer(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("user_id", name=op.f("pk_vault_security_setting")),
    )

    _create_table(
        existing,
        "auth_credential",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("email", sa.String(length=320), nullable=False),
        sa.Column("password_hash", sa.String(length=128), nullable=False),
        sa.Column("password_salt", sa.String(length=64), nullable=False),
        sa.Column("password_iterations", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["user.id"],
            name=op.f("fk_auth_credential_user_id_user"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_auth_credential")),
        sa.UniqueConstraint("email", name="uq_auth_credential_email"),
    )

    _create_table(
        existing,
        "auth_email_token",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("purpose", sa.String(length=30), nullable=False),
        sa.Column("token_hash", sa.String(length=64), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["user.id"],
            name=op.f("fk_auth_email_token_user_id_user"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_auth_email_token")),
        sa.UniqueConstraint("token_hash", name=op.f("uq_auth_email_token_token_hash")),
    )

    _create_table(
        existing,
        "auth_identity",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("provider", sa.String(length=20), nullable=False),
        sa.Column("provider_user_id", sa.String(length=255), nullable=False),
        sa.Column("email", sa.String(length=320), nullable=True),
        sa.Column("display_name", sa.String(length=120), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["user.id"],
            name=op.f("fk_auth_identity_user_id_user"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_auth_identity")),
        sa.UniqueConstraint(
            "provider", "provider_user_id", name="uq_auth_identity_provider_subject"
        ),
    )

    _create_table(
        existing,
        "auth_invitation",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("inviter_user_id", sa.String(length=36), nullable=False),
        sa.Column("code_hash", sa.String(length=64), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("used_by_user_id", sa.String(length=36), nullable=True),
        sa.ForeignKeyConstraint(
            ["inviter_user_id"],
            ["user.id"],
            name=op.f("fk_auth_invitation_inviter_user_id_user"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["used_by_user_id"],
            ["user.id"],
            name=op.f("fk_auth_invitation_used_by_user_id_user"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_auth_invitation")),
        sa.UniqueConstraint("code_hash", name=op.f("uq_auth_invitation_code_hash")),
        sa.UniqueConstraint("inviter_user_id", name="uq_auth_invitation_inviter"),
    )

    _create_table(
        existing,
        "auth_session",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("token_hash", sa.String(length=64), nullable=False),
        sa.Column("provider", sa.String(length=20), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["user.id"],
            name=op.f("fk_auth_session_user_id_user"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_auth_session")),
        sa.UniqueConstraint("token_hash", name=op.f("uq_auth_session_token_hash")),
    )

    _create_table(
        existing,
        "bookmark_import_item",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("batch_id", sa.String(length=36), nullable=False),
        sa.Column("client_item_id", sa.String(length=100), nullable=False),
        sa.Column("title", sa.String(length=300), nullable=False),
        sa.Column("source_url", sa.String(length=2048), nullable=False),
        sa.Column("normalized_url", sa.String(length=2048), nullable=False),
        sa.Column("folder_path", sa.String(length=1000), nullable=True),
        sa.Column("tags", sa.JSON(), nullable=False),
        sa.Column("status", sa.String(length=30), nullable=False),
        sa.Column("memo_id", sa.String(length=36), nullable=True),
        sa.Column("existing_memo_id", sa.String(length=36), nullable=True),
        sa.Column("error_code", sa.String(length=100), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["batch_id"],
            ["bookmark_import_batch.id"],
            name=op.f("fk_bookmark_import_item_batch_id_bookmark_import_batch"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_bookmark_import_item")),
        sa.UniqueConstraint(
            "batch_id", "client_item_id", name="uq_bookmark_import_item_batch_client"
        ),
    )

    _create_table(
        existing,
        "cloud_account",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("provider", sa.String(length=20), nullable=False),
        sa.Column("display_name", sa.String(length=120), nullable=False),
        sa.Column("credential_cipher", sa.Text(), nullable=False),
        sa.Column("credential_hint", sa.String(length=40), nullable=False),
        sa.Column("default_folder", sa.String(length=500), nullable=False),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("last_checked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_error", sa.String(length=200), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["user.id"],
            name=op.f("fk_cloud_account_user_id_user"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_cloud_account")),
        sa.UniqueConstraint(
            "user_id", "provider", name="uq_cloud_account_user_provider"
        ),
    )

    _create_table(
        existing,
        "ebook_transfer_job",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("memo_id", sa.String(length=36), nullable=True),
        sa.Column("source_url", sa.String(length=2048), nullable=False),
        sa.Column("share_password", sa.String(length=100), nullable=True),
        sa.Column("provider", sa.String(length=20), nullable=False),
        sa.Column("mode", sa.String(length=20), nullable=False),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("progress", sa.Integer(), nullable=False),
        sa.Column("stage", sa.String(length=100), nullable=False),
        sa.Column("target_folder", sa.String(length=500), nullable=False),
        sa.Column("tags", sa.JSON(), nullable=False),
        sa.Column("collections", sa.JSON(), nullable=False),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("cloud_file_id", sa.String(length=120), nullable=True),
        sa.Column("cloud_path", sa.String(length=1000), nullable=True),
        sa.Column("snapshot", sa.JSON(), nullable=True),
        sa.Column("error", sa.String(length=500), nullable=True),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["user.id"],
            name=op.f("fk_ebook_transfer_job_user_id_user"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_ebook_transfer_job")),
    )

    _create_table(
        existing,
        "forget_attachment",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("item_id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("kind", sa.String(length=10), nullable=False),
        sa.Column("storage_name", sa.String(length=80), nullable=False),
        sa.Column("original_name", sa.String(length=200), nullable=False),
        sa.Column("mime", sa.String(length=100), nullable=False),
        sa.Column("size", sa.Integer(), nullable=False),
        sa.Column("sha256", sa.String(length=64), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["item_id"],
            ["forget_item.id"],
            name=op.f("fk_forget_attachment_item_id_forget_item"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_forget_attachment")),
    )

    _create_table(
        existing,
        "ledger_entry_tag",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("entry_id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("tag", sa.String(length=20), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(
            ["entry_id"],
            ["ledger_entry.id"],
            name=op.f("fk_ledger_entry_tag_entry_id_ledger_entry"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_ledger_entry_tag")),
        sa.UniqueConstraint("entry_id", "tag", name="uq_ledger_entry_tag_entry_tag"),
    )

    _create_table(
        existing,
        "model_provider_setting",
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("provider", sa.String(length=20), nullable=False),
        sa.Column("model", sa.String(length=200), nullable=False),
        sa.Column("base_url", sa.String(length=2048), nullable=True),
        sa.Column("enabled", sa.Boolean(), nullable=False),
        sa.Column("min_confidence", sa.Float(), nullable=True),
        sa.Column("credential_cipher", sa.Text(), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["user.id"],
            name=op.f("fk_model_provider_setting_user_id_user"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint(
            "user_id", "provider", name=op.f("pk_model_provider_setting")
        ),
    )

    _create_table(
        existing,
        "resource_classification_job",
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("model", sa.String(length=200), nullable=False),
        sa.Column("automatic", sa.Boolean(), nullable=False),
        sa.Column("memo_ids", sa.JSON(), nullable=False),
        sa.Column("total_count", sa.Integer(), nullable=False),
        sa.Column("processed_count", sa.Integer(), nullable=False),
        sa.Column("succeeded_count", sa.Integer(), nullable=False),
        sa.Column("failed_count", sa.Integer(), nullable=False),
        sa.Column("skipped_count", sa.Integer(), nullable=False),
        sa.Column("error", sa.String(length=200), nullable=True),
        sa.Column("error_code", sa.String(length=40), nullable=True),
        sa.Column("retry_count", sa.Integer(), nullable=False),
        sa.Column("next_retry_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("worker_token", sa.String(length=36), nullable=True),
        sa.Column("lease_expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["user.id"],
            name=op.f("fk_resource_classification_job_user_id_user"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("user_id", name=op.f("pk_resource_classification_job")),
    )


def _create_indexes() -> None:
    _create_index(
        "ix_auth_login_attempt_email_time",
        "auth_login_attempt",
        ["email", "created_at"],
        unique=False,
    )
    _create_index(
        op.f("ix_auth_verification_code_email"),
        "auth_verification_code",
        ["email"],
        unique=False,
    )
    _create_index(
        "ix_auth_verification_code_email_sent",
        "auth_verification_code",
        ["email", "sent_at"],
        unique=False,
    )
    _create_index(
        "ix_auth_verification_code_expires",
        "auth_verification_code",
        ["expires_at"],
        unique=False,
    )
    _create_index(
        "uq_auth_verification_code_email_unconsumed",
        "auth_verification_code",
        ["email"],
        unique=True,
        sqlite_where=sa.text("consumed_at IS NULL"),
        postgresql_where=sa.text("consumed_at IS NULL"),
    )
    _create_index(
        op.f("ix_bookmark_folder_category_user_id"),
        "bookmark_folder_category",
        ["user_id"],
        unique=False,
    )
    _create_index(
        op.f("ix_bookmark_folder_override_user_id"),
        "bookmark_folder_override",
        ["user_id"],
        unique=False,
    )
    _create_index(
        op.f("ix_bookmark_import_batch_user_id"),
        "bookmark_import_batch",
        ["user_id"],
        unique=False,
    )
    _create_index(
        op.f("ix_browser_bookmark_snapshot_user_id"),
        "browser_bookmark_snapshot",
        ["user_id"],
        unique=False,
    )
    _create_index(
        "ix_browser_bookmark_snapshot_user_synced",
        "browser_bookmark_snapshot",
        ["user_id", "synced_at"],
        unique=False,
    )
    _create_index(
        "ix_browser_capture_user_expires",
        "browser_capture",
        ["user_id", "expires_at"],
        unique=False,
    )
    _create_index(
        op.f("ix_browser_capture_user_id"), "browser_capture", ["user_id"], unique=False
    )
    _create_index(
        "ix_browser_history_entry_user_device_visited",
        "browser_history_entry",
        ["user_id", "device_id", "last_visited_at"],
        unique=False,
    )
    _create_index(
        op.f("ix_browser_history_entry_user_id"),
        "browser_history_entry",
        ["user_id"],
        unique=False,
    )
    _create_index(
        "ix_browser_history_entry_user_url_visited",
        "browser_history_entry",
        ["user_id", "url_key", "last_visited_at"],
        unique=False,
    )
    _create_index(
        "ix_browser_history_entry_user_visited",
        "browser_history_entry",
        ["user_id", "last_visited_at", "id"],
        unique=False,
    )
    _create_index(
        op.f("ix_browser_history_sync_state_hardware_key"),
        "browser_history_sync_state",
        ["hardware_key"],
        unique=False,
    )
    _create_index(
        op.f("ix_browser_history_sync_state_user_id"),
        "browser_history_sync_state",
        ["user_id"],
        unique=False,
    )
    _create_index(
        op.f("ix_browser_open_tab_user_id"),
        "browser_open_tab",
        ["user_id"],
        unique=False,
    )
    _create_index(
        "ix_browser_open_tab_user_seen",
        "browser_open_tab",
        ["user_id", "last_seen_at"],
        unique=False,
    )
    _create_index(
        "ix_browser_open_tab_user_status",
        "browser_open_tab",
        ["user_id", "status"],
        unique=False,
    )
    _create_index(
        "ix_forget_item_user_updated",
        "forget_item",
        ["user_id", "updated_at"],
        unique=False,
    )
    _create_index(
        "ix_ledger_entry_user_occurred",
        "ledger_entry",
        ["user_id", "occurred_on"],
        unique=False,
    )
    _create_index(
        "ix_link_health_event_memo_created",
        "link_health_event",
        ["memo_id", "created_at"],
        unique=False,
    )
    _create_index(
        op.f("ix_link_health_event_memo_id"),
        "link_health_event",
        ["memo_id"],
        unique=False,
    )
    _create_index(
        op.f("ix_link_health_event_user_id"),
        "link_health_event",
        ["user_id"],
        unique=False,
    )
    _create_index(
        "ix_link_health_site_pause_user",
        "link_health_site_pause",
        ["user_id"],
        unique=False,
    )
    _create_index(
        op.f("ix_link_health_site_pause_user_id"),
        "link_health_site_pause",
        ["user_id"],
        unique=False,
    )
    _create_index(
        op.f("ix_memo_normalized_lemma"), "memo", ["normalized_lemma"], unique=False
    )
    _create_index(
        op.f("ix_memo_resource_category"), "memo", ["resource_category"], unique=False
    )
    _create_index(
        op.f("ix_memo_resource_import_batch_id"),
        "memo",
        ["resource_import_batch_id"],
        unique=False,
    )
    _create_index(
        op.f("ix_memo_resource_kind"), "memo", ["resource_kind"], unique=False
    )
    _create_index(
        op.f("ix_memo_resource_reading_status"),
        "memo",
        ["resource_reading_status"],
        unique=False,
    )
    _create_index(
        "ix_memo_user_canonical_url", "memo", ["user_id", "canonical_url"], unique=False
    )
    _create_index(op.f("ix_memo_user_id"), "memo", ["user_id"], unique=False)
    _create_index(
        "ix_memo_user_image_hash", "memo", ["user_id", "image_hash"], unique=False
    )
    _create_index(
        "ix_memo_user_status_updated",
        "memo",
        ["user_id", "status", "updated_at", "id"],
        unique=False,
    )
    _create_index(
        "ix_memo_user_status_deleted",
        "memo",
        ["user_id", "status", "deleted_at"],
        unique=False,
    )
    _create_index(
        "ix_memo_user_type_updated",
        "memo",
        ["user_id", "type", "updated_at", "id"],
        unique=False,
    )
    _create_index(
        "ix_memo_user_updated", "memo", ["user_id", "updated_at"], unique=False
    )
    _create_index(
        "ix_memo_deletion_user_client",
        "memo_deletion",
        ["user_id", "client_id"],
        unique=False,
    )
    _create_index(
        "ix_memo_deletion_user_time",
        "memo_deletion",
        ["user_id", "deleted_at"],
        unique=False,
    )
    _create_index(
        "ix_resource_category_rule_user_enabled_priority",
        "resource_category_rule",
        ["user_id", "enabled", "priority"],
        unique=False,
    )
    _create_index(
        op.f("ix_resource_category_rule_user_id"),
        "resource_category_rule",
        ["user_id"],
        unique=False,
    )
    _create_index(
        "ix_resource_category_template_user_active",
        "resource_category_template",
        ["user_id", "is_active"],
        unique=False,
    )
    _create_index(
        op.f("ix_resource_category_template_user_id"),
        "resource_category_template",
        ["user_id"],
        unique=False,
    )
    _create_index(
        "ix_resource_category_template_user_parent",
        "resource_category_template",
        ["user_id", "parent_code"],
        unique=False,
    )
    _create_index(op.f("ix_user_email"), "user", ["email"], unique=False)
    _create_index(
        "ix_vault_access_grant_expires",
        "vault_access_grant",
        ["expires_at"],
        unique=False,
    )
    _create_index(
        "ix_vault_access_grant_user_token",
        "vault_access_grant",
        ["user_id", "token_hash"],
        unique=False,
    )
    _create_index(
        "ix_vault_challenge_user_sent",
        "vault_challenge",
        ["user_id", "sent_at"],
        unique=False,
    )
    _create_index(
        "uq_vault_challenge_user_unconsumed",
        "vault_challenge",
        ["user_id"],
        unique=True,
        sqlite_where=sa.text("consumed_at IS NULL"),
        postgresql_where=sa.text("consumed_at IS NULL"),
    )
    _create_index(
        op.f("ix_vault_item_user_id"), "vault_item", ["user_id"], unique=False
    )
    _create_index(
        "ix_vault_item_user_updated",
        "vault_item",
        ["user_id", "updated_at"],
        unique=False,
    )
    _create_index(
        "ix_auth_credential_user", "auth_credential", ["user_id"], unique=False
    )
    _create_index(
        "ix_auth_email_token_expires", "auth_email_token", ["expires_at"], unique=False
    )
    _create_index(
        "ix_auth_email_token_user_purpose",
        "auth_email_token",
        ["user_id", "purpose"],
        unique=False,
    )
    _create_index("ix_auth_identity_user", "auth_identity", ["user_id"], unique=False)
    _create_index("ix_auth_session_user", "auth_session", ["user_id"], unique=False)
    _create_index(
        "ix_bookmark_import_item_batch_status",
        "bookmark_import_item",
        ["batch_id", "status"],
        unique=False,
    )
    _create_index(
        op.f("ix_cloud_account_user_id"), "cloud_account", ["user_id"], unique=False
    )
    _create_index(
        "ix_cloud_account_user_status",
        "cloud_account",
        ["user_id", "status"],
        unique=False,
    )
    _create_index(
        "ix_ebook_transfer_job_user_created",
        "ebook_transfer_job",
        ["user_id", "created_at"],
        unique=False,
    )
    _create_index(
        op.f("ix_ebook_transfer_job_user_id"),
        "ebook_transfer_job",
        ["user_id"],
        unique=False,
    )
    _create_index(
        "ix_ebook_transfer_job_user_status",
        "ebook_transfer_job",
        ["user_id", "status"],
        unique=False,
    )
    _create_index(
        "ix_forget_attachment_item_position",
        "forget_attachment",
        ["item_id", "position"],
        unique=False,
    )
    _create_index(
        "ix_ledger_entry_tag_user_tag",
        "ledger_entry_tag",
        ["user_id", "tag"],
        unique=False,
    )
