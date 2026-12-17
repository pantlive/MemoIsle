"""按账号保存划词翻译渠道。

Revision ID: 0004
Revises: 0003
Create Date: 2026-12-16

- 新建 ``translation_setting``：每个账号一行，分别保存单词渠道和句子渠道。
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0004"
down_revision: str | None = "0003"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    bind = op.get_bind()
    tables = set(sa.inspect(bind).get_table_names())
    if "translation_setting" not in tables:
        op.create_table(
            "translation_setting",
            sa.Column("user_id", sa.String(length=36), nullable=False),
            sa.Column(
                "word_provider",
                sa.String(length=20),
                nullable=False,
                server_default="youdao",
            ),
            sa.Column(
                "text_provider",
                sa.String(length=20),
                nullable=False,
                server_default="deepseek",
            ),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
            sa.ForeignKeyConstraint(
                ["user_id"],
                ["user.id"],
                name=op.f("fk_translation_setting_user_id_user"),
                ondelete="CASCADE",
            ),
            sa.PrimaryKeyConstraint(
                "user_id",
                name=op.f("pk_translation_setting"),
            ),
        )


def downgrade() -> None:
    op.drop_table("translation_setting")
