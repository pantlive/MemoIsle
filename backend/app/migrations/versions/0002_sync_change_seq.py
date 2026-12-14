"""增量同步改用单调递增的变更序号。

Revision ID: 0002
Revises: 0001
Create Date: 2026-12-14

- ``memo`` 与 ``memo_deletion`` 补 ``change_seq``，旧数据全部为 0：同步按
  ``(change_seq, id)`` 分页，并列的 0 靠 id 区分，首次同步仍能完整遍历；
- 新建单行计数表 ``sync_change_counter`` 并插入初始行；
- 补齐按序号分页用的索引；
- 顺带补上回收站清理用的 ``ix_memo_user_status_deleted``：模型里已有，但
  基线脚本里漏建。
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0002"
down_revision: str | None = "0001"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    for table in ("memo", "memo_deletion"):
        columns = {column["name"] for column in inspector.get_columns(table)}
        if "change_seq" not in columns:
            op.add_column(
                table,
                sa.Column(
                    "change_seq",
                    sa.BigInteger(),
                    nullable=False,
                    server_default=sa.text("0"),
                ),
            )
    if "sync_change_counter" not in set(inspector.get_table_names()):
        op.create_table(
            "sync_change_counter",
            sa.Column("id", sa.Integer(), nullable=False),
            sa.Column("value", sa.BigInteger(), nullable=False),
            sa.PrimaryKeyConstraint("id", name=op.f("pk_sync_change_counter")),
        )
    exists = bind.execute(
        sa.text("SELECT 1 FROM sync_change_counter WHERE id = 1"),
    ).first()
    if exists is None:
        bind.execute(
            sa.text("INSERT INTO sync_change_counter (id, value) VALUES (1, 0)"),
        )
    op.create_index(
        "ix_memo_user_change_seq",
        "memo",
        ["user_id", "change_seq", "id"],
        unique=False,
        if_not_exists=True,
    )
    op.create_index(
        "ix_memo_user_status_deleted",
        "memo",
        ["user_id", "status", "deleted_at"],
        unique=False,
        if_not_exists=True,
    )
    op.create_index(
        "ix_memo_deletion_user_change_seq",
        "memo_deletion",
        ["user_id", "change_seq", "memo_id"],
        unique=False,
        if_not_exists=True,
    )


def downgrade() -> None:
    op.drop_index("ix_memo_deletion_user_change_seq", table_name="memo_deletion")
    op.drop_index("ix_memo_user_status_deleted", table_name="memo")
    op.drop_index("ix_memo_user_change_seq", table_name="memo")
    op.drop_table("sync_change_counter")
    with op.batch_alter_table("memo_deletion") as batch:
        batch.drop_column("change_seq")
    with op.batch_alter_table("memo") as batch:
        batch.drop_column("change_seq")
