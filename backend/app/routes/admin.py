"""管理员接口：备份状态、手动备份、校验与恢复演练。

没有角色系统，管理员由 ``MEMOISLE_ADMIN_EMAILS`` 白名单决定，默认为空，
此时所有管理接口都返回 403。响应里不含密钥内容、绝对路径或任何账号数据。
"""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, status
from starlette.concurrency import run_in_threadpool

from app.backup_schedule_service import (
    backup_status,
    run_backup,
    run_restore_drill,
    sanitize_error,
    verify_latest,
)
from app.backup_service import BackupError
from app.config import Settings
from app.models import User
from app.routes.deps import SessionDependency, SettingsDependency, UserDependency

router = APIRouter(prefix="/admin", tags=["admin"])


def is_admin(settings: Settings, email: str | None) -> bool:
    """邮箱在白名单里才是管理员；白名单为空时没有管理员。"""

    if not settings.admin_emails or not email:
        return False
    return email.strip().casefold() in settings.admin_emails


def require_admin(
    session: SessionDependency,
    user_id: UserDependency,
    settings: SettingsDependency,
) -> str:
    """校验当前账号是否为管理员。"""

    user = session.get(User, user_id)
    if user is None or not is_admin(settings, user.email):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="需要管理员权限"
        )
    return user_id


AdminDependency = Annotated[str, Depends(require_admin)]


@router.get("/me")
def admin_me_route(
    session: SessionDependency,
    user_id: UserDependency,
    settings: SettingsDependency,
) -> dict[str, bool]:
    """当前账号是否为管理员；前端据此决定是否显示管理面板。"""

    user = session.get(User, user_id)
    return {"is_admin": bool(user is not None and is_admin(settings, user.email))}


@router.get("/backup/status")
def backup_status_route(
    _: AdminDependency, settings: SettingsDependency
) -> dict[str, Any]:
    """最近一次备份、校验、失败与恢复演练情况。"""

    return backup_status(settings)


@router.post("/backup/run")
async def run_backup_route(
    _: AdminDependency,
    settings: SettingsDependency,
) -> dict[str, Any]:
    """立即备份一次。"""

    try:
        await run_in_threadpool(run_backup, settings)
    except BackupError as error:
        raise HTTPException(status_code=409, detail=sanitize_error(error)) from error
    except OSError as error:
        raise HTTPException(status_code=500, detail=sanitize_error(error)) from error
    return backup_status(settings)


@router.post("/backup/verify")
async def verify_backup_route(
    _: AdminDependency,
    settings: SettingsDependency,
) -> dict[str, Any]:
    """重新校验最近一份备份。"""

    try:
        await run_in_threadpool(verify_latest, settings)
    except BackupError as error:
        raise HTTPException(status_code=409, detail=sanitize_error(error)) from error
    return backup_status(settings)


@router.post("/backup/drill")
async def restore_drill_route(
    _: AdminDependency,
    settings: SettingsDependency,
) -> dict[str, Any]:
    """恢复演练：恢复到临时目录校验后删除。"""

    await run_in_threadpool(run_restore_drill, settings)
    return backup_status(settings)
