"""存储空间：用量统计、大文件筛选与清理。"""

from __future__ import annotations

from typing import Annotated, Any, Literal

from fastapi import APIRouter, Query
from pydantic import BaseModel, Field

from app.routes.deps import SessionDependency, SettingsDependency, UserDependency
from app.storage_usage_service import (
    MB,
    storage_usage,
    trash_memos_for_cleanup,
)

router = APIRouter(prefix="/storage", tags=["storage"])


class CleanupItem(BaseModel):
    memo_id: str = Field(min_length=1, max_length=36)
    expected_version: int = Field(ge=1)


class CleanupRequest(BaseModel):
    """选中的大文件所在条目，移入回收站（可在回收站恢复或彻底清空）。"""

    items: list[CleanupItem] = Field(min_length=1, max_length=200)


@router.get("/usage")
def storage_usage_route(
    session: SessionDependency,
    user_id: UserDependency,
    settings: SettingsDependency,
    large_min_mb: Annotated[float, Query(ge=0, le=10_240)] = 5,
    large_kind: Annotated[
        Literal["audio", "image", "attachment"] | None, Query()
    ] = None,
    large_limit: Annotated[int, Query(ge=1, le=200)] = 20,
) -> dict[str, Any]:
    """当前账号的存储占用、回收站、重复文件与大文件列表。"""

    return storage_usage(
        session,
        user_id,
        settings,
        large_min_bytes=int(large_min_mb * MB),
        large_kind=large_kind,
        large_limit=large_limit,
    )


@router.post("/cleanup")
def storage_cleanup_route(
    payload: CleanupRequest,
    session: SessionDependency,
    user_id: UserDependency,
) -> dict[str, list[str]]:
    """把选中的条目移入回收站；版本已变或不存在的跳过。"""

    return trash_memos_for_cleanup(
        session,
        user_id,
        [(item.memo_id, item.expected_version) for item in payload.items],
    )
