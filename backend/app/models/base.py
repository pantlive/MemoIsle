"""模型共用时间与枚举辅助。"""

from __future__ import annotations

from datetime import UTC, datetime

from app.schemas.common import MemoStatus, MemoType


def utc_now() -> datetime:
    """返回带时区的当前时间。"""

    return datetime.now(UTC)


def enum_values(enum_class: type[MemoType] | type[MemoStatus]) -> list[str]:
    """让数据库枚举保存 API 使用的字符串值。"""

    return [item.value for item in enum_class]
