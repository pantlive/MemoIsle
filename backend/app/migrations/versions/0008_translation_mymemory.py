"""为划词翻译保存 MyMemory 免密钥渠道的可选邮箱。"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0008"
down_revision: str | None = "0007"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_TABLE = "translation_setting"


def upgrade() -> None:
    """可空列，旧账号保持匿名调用；兼容已有该列的旧库。"""

    existing = {col["name"] for col in sa.inspect(op.get_bind()).get_columns(_TABLE)}
    if "mymemory_email" not in existing:
        op.add_column(_TABLE, sa.Column("mymemory_email", sa.String(320)))


def downgrade() -> None:
    """保留渠道选择和 OpenAI 兼容服务配置。"""

    existing = {col["name"] for col in sa.inspect(op.get_bind()).get_columns(_TABLE)}
    if "mymemory_email" in existing:
        op.drop_column(_TABLE, "mymemory_email")
