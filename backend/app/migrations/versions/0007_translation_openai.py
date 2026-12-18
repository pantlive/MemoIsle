"""为划词翻译保存独立的 OpenAI 兼容服务配置。"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0007"
down_revision: str | None = "0006"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_TABLE = "translation_setting"
_COLUMNS = (
    "openai_api_mode",
    "openai_base_url",
    "openai_model",
    "openai_credential_cipher",
    "openai_text_prompt",
)


def upgrade() -> None:
    """全部为可空列，旧账号保持未配置状态；兼容已有部分列的旧库。"""

    existing = {col["name"] for col in sa.inspect(op.get_bind()).get_columns(_TABLE)}
    for column in (
        sa.Column("openai_api_mode", sa.String(20)),
        sa.Column("openai_base_url", sa.String(2048)),
        sa.Column("openai_model", sa.String(200)),
        sa.Column("openai_credential_cipher", sa.Text()),
        sa.Column("openai_text_prompt", sa.Text()),
    ):
        if column.name not in existing:
            op.add_column(_TABLE, column)


def downgrade() -> None:
    """保留单词和句子渠道选择。"""

    for name in reversed(_COLUMNS):
        op.drop_column(_TABLE, name)
