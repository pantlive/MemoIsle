"""为浏览器划词翻译保存独立的本机模型配置。"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0006"
down_revision: str | None = "0005"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_TABLE = "model_provider_setting"


def upgrade() -> None:
    """旧账号默认关闭本机模型，兼容已有部分列的未标版旧库。"""

    existing = {col["name"] for col in sa.inspect(op.get_bind()).get_columns(_TABLE)}
    for column in (
        sa.Column(
            "local_enabled", sa.Boolean(), nullable=False, server_default=sa.false(),
        ),
        sa.Column("local_base_url", sa.String(2048)),
        sa.Column("local_model", sa.String(200)),
    ):
        if column.name not in existing:
            op.add_column(_TABLE, column)


def downgrade() -> None:
    """保留原有远程配置和密文。"""

    for name in ("local_model", "local_base_url", "local_enabled"):
        op.drop_column(_TABLE, name)
