"""重复收藏统一整理：图片、网址、单词。"""

from __future__ import annotations

from typing import Annotated, Any, Literal

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

from app.duplicate_service import (
    DuplicateConflictError,
    DuplicateGroupError,
    clear_ignored,
    list_duplicate_groups,
    resolve_duplicate_group,
)
from app.routes.deps import SessionDependency, SettingsDependency, UserDependency

router = APIRouter(prefix="/duplicates", tags=["duplicates"])

KindParam = Literal["image", "url", "word"]


class DuplicateResolveRequest(BaseModel):
    kind: KindParam
    key: str = Field(min_length=1, max_length=2048)
    action: Literal["merge", "keep", "ignore", "delete"]
    keep_id: str | None = Field(default=None, max_length=36)
    delete_ids: list[str] = Field(default_factory=list, max_length=200)
    # 条目 ID → 客户端看到的版本号；任何一条不一致就整体拒绝。
    versions: dict[str, int] = Field(default_factory=dict)
    # 永久删除必须二次确认。
    confirm: bool = False


@router.get("")
def list_duplicates_route(
    session: SessionDependency,
    user_id: UserDependency,
    kind: Annotated[KindParam | None, Query()] = None,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=50)] = 10,
) -> dict[str, Any]:
    """按类型分页列出重复组，附各类型组数。"""

    return list_duplicate_groups(session, user_id, kind, offset, limit)


@router.post("/resolve")
def resolve_duplicates_route(
    payload: DuplicateResolveRequest,
    session: SessionDependency,
    user_id: UserDependency,
    settings: SettingsDependency,
) -> dict[str, Any]:
    """合并、保留、忽略或永久删除一个重复组里的条目。"""

    try:
        return resolve_duplicate_group(
            session,
            user_id,
            kind=payload.kind,
            key=payload.key,
            action=payload.action,
            versions=payload.versions,
            keep_id=payload.keep_id,
            delete_ids=payload.delete_ids,
            confirm=payload.confirm,
            audio_directory=settings.audio_directory,
            image_directory=settings.image_directory,
        )
    except DuplicateConflictError as error:
        session.rollback()
        raise HTTPException(status_code=409, detail=str(error)) from error
    except DuplicateGroupError as error:
        session.rollback()
        raise HTTPException(status_code=400, detail=str(error)) from error


@router.delete("/ignored")
def clear_ignored_route(
    session: SessionDependency,
    user_id: UserDependency,
    kind: Annotated[KindParam | None, Query()] = None,
) -> dict[str, int]:
    """撤销「不是重复」标记，让这些分组重新出现。"""

    return {"cleared_count": clear_ignored(session, user_id, kind)}
