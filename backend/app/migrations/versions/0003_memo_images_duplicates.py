"""多图附件表与重复整理的忽略记录。

Revision ID: 0003
Revises: 0002
Create Date: 2026-12-14

- 新建 ``memo_image``：一条收藏可以挂多张图片，每张单独 OCR；
- 把已有的单图条目回填为一行封面图，``memo.image_*`` 字段原样保留，
  继续镜像封面图，旧客户端不受影响；
- 新建 ``duplicate_ignore``：重复整理里被标记为「不是重复」的分组。
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0003"
down_revision: str | None = "0002"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

BACKFILL_BATCH = 500


def upgrade() -> None:
    bind = op.get_bind()
    tables = set(sa.inspect(bind).get_table_names())
    if "memo_image" not in tables:
        op.create_table(
            "memo_image",
            sa.Column("id", sa.String(length=36), nullable=False),
            sa.Column("memo_id", sa.String(length=36), nullable=False),
            sa.Column("user_id", sa.String(length=36), nullable=False),
            sa.Column("position", sa.Integer(), nullable=False),
            sa.Column("is_cover", sa.Boolean(), nullable=False),
            sa.Column("storage_name", sa.String(length=100), nullable=False),
            sa.Column("thumbnail_storage_name", sa.String(length=100), nullable=True),
            sa.Column("mime_type", sa.String(length=100), nullable=False),
            sa.Column("size_bytes", sa.Integer(), nullable=False),
            sa.Column("width", sa.Integer(), nullable=True),
            sa.Column("height", sa.Integer(), nullable=True),
            sa.Column("sha256", sa.String(length=64), nullable=True),
            sa.Column("ocr_text", sa.Text(), nullable=True),
            sa.Column("ocr_status", sa.String(length=30), nullable=False),
            sa.Column("ocr_error", sa.String(length=500), nullable=True),
            sa.Column("ocr_source", sa.String(length=30), nullable=True),
            sa.Column("auto_tags", sa.JSON(), nullable=False),
            sa.Column("ocr_updated_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.ForeignKeyConstraint(
                ["memo_id"],
                ["memo.id"],
                name=op.f("fk_memo_image_memo_id_memo"),
                ondelete="CASCADE",
            ),
            sa.PrimaryKeyConstraint("id", name=op.f("pk_memo_image")),
        )
    op.create_index(
        "ix_memo_image_memo_position",
        "memo_image",
        ["memo_id", "position"],
        unique=False,
        if_not_exists=True,
    )
    op.create_index(
        "ix_memo_image_user_sha256",
        "memo_image",
        ["user_id", "sha256"],
        unique=False,
        if_not_exists=True,
    )
    if "duplicate_ignore" not in tables:
        op.create_table(
            "duplicate_ignore",
            sa.Column("id", sa.String(length=36), nullable=False),
            sa.Column("user_id", sa.String(length=36), nullable=False),
            sa.Column("kind", sa.String(length=20), nullable=False),
            sa.Column("key_hash", sa.String(length=64), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.PrimaryKeyConstraint("id", name=op.f("pk_duplicate_ignore")),
            sa.UniqueConstraint(
                "user_id",
                "kind",
                "key_hash",
                name="uq_duplicate_ignore_key",
            ),
        )
    _backfill_memo_images(bind)


def _backfill_memo_images(bind: sa.engine.Connection) -> None:
    """已有单图条目各补一行封面图；已经有图片行的条目跳过，可重复执行。"""

    rows = (
        bind.execute(
            sa.text(
                "SELECT id, user_id, image_storage_name, image_thumbnail_storage_name, "
                "image_mime_type, image_size_bytes, image_width, image_height, "
                "image_hash, image_ocr_text, image_ocr_status, image_ocr_error, "
                "image_ocr_source, image_auto_tags, image_ocr_updated_at, created_at "
                "FROM memo WHERE image_storage_name IS NOT NULL "
                "AND id NOT IN (SELECT memo_id FROM memo_image)",
            ),
        )
        .mappings()
        .all()
    )
    insert = sa.text(
        "INSERT INTO memo_image (id, memo_id, user_id, position, is_cover, "
        "storage_name, thumbnail_storage_name, mime_type, size_bytes, width, "
        "height, sha256, ocr_text, ocr_status, ocr_error, ocr_source, auto_tags, "
        "ocr_updated_at, created_at) VALUES (:id, :memo_id, :user_id, 0, :cover, "
        ":storage_name, :thumbnail, :mime, :size, :width, :height, :sha256, "
        ":ocr_text, :ocr_status, :ocr_error, :ocr_source, :auto_tags, "
        ":ocr_updated_at, :created_at)",
    )
    batch: list[dict[str, object]] = []
    for row in rows:
        batch.append(
            {
                "id": str(uuid.uuid4()),
                "memo_id": row["id"],
                "user_id": row["user_id"],
                "cover": True,
                "storage_name": row["image_storage_name"],
                "thumbnail": row["image_thumbnail_storage_name"],
                "mime": row["image_mime_type"] or "image/jpeg",
                "size": row["image_size_bytes"] or 0,
                "width": row["image_width"],
                "height": row["image_height"],
                "sha256": row["image_hash"],
                "ocr_text": row["image_ocr_text"],
                "ocr_status": row["image_ocr_status"] or "none",
                "ocr_error": row["image_ocr_error"],
                "ocr_source": row["image_ocr_source"],
                "auto_tags": row["image_auto_tags"] or "[]",
                "ocr_updated_at": row["image_ocr_updated_at"],
                "created_at": row["created_at"],
            },
        )
        if len(batch) >= BACKFILL_BATCH:
            bind.execute(insert, batch)
            batch = []
    if batch:
        bind.execute(insert, batch)


def downgrade() -> None:
    op.drop_table("duplicate_ignore")
    op.drop_index("ix_memo_image_user_sha256", table_name="memo_image")
    op.drop_index("ix_memo_image_memo_position", table_name="memo_image")
    op.drop_table("memo_image")
