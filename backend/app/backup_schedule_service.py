"""定期备份、备份状态与恢复演练。

状态写在备份目录下的 ``backup-status.json``，不进数据库：数据库损坏时
仍然能看到最近一次备份和失败情况，也不需要为此加表。

对外（管理员接口）只返回时间、大小、文件数、校验结论和去掉路径的错误
说明，不返回密钥文件内容、备份所在的绝对路径，也不读取任何账号的数据。
"""

from __future__ import annotations

import asyncio
import dataclasses
import json
import logging
import re
import shutil
import sqlite3
import tempfile
import threading
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from app.backup_service import (
    DATABASE_NAME,
    MANIFEST_NAME,
    BackupError,
    create_backup,
    restore_backup,
    verify_backup,
)
from app.config import Settings

logger = logging.getLogger(__name__)

STATUS_FILE_NAME = "backup-status.json"
BACKUP_PREFIX = "memoisle-backup-"
# 后台循环的检查间隔；真正的备份频率由 backup_interval_hours 决定。
LOOP_CHECK_SECONDS = 60
# 超过两个备份周期没有成功备份就预警。
STALE_FACTOR = 2
_PATH_PATTERN = re.compile(r"(?:[A-Za-z]:)?[\\/][^\s：:，,'\"]+")
# 同一进程内手动触发与定时任务互斥，避免同一秒生成两个同名目录。
_backup_lock = threading.Lock()


def _now() -> datetime:
    return datetime.now(UTC)


def _iso(value: datetime | None) -> str | None:
    if value is None:
        return None
    return value.astimezone(UTC).isoformat().replace("+00:00", "Z")


def _parse_time(value: object) -> datetime | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


def sanitize_error(error: BaseException | str) -> str:
    """去掉错误说明里的文件路径，避免把服务器目录结构交给前端。"""

    text = str(error).strip() or type(error).__name__
    return _PATH_PATTERN.sub("<路径>", text)[:300]


def backup_enabled(settings: Settings) -> bool:
    """是否配置了备份目录。"""

    return settings.backup_directory is not None


def _status_path(settings: Settings) -> Path:
    assert settings.backup_directory is not None
    return settings.backup_directory / STATUS_FILE_NAME


def read_status(settings: Settings) -> dict[str, Any]:
    """读取状态文件；不存在或损坏时返回空状态。"""

    if not backup_enabled(settings):
        return {}
    path = _status_path(settings)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _write_status(settings: Settings, status: dict[str, Any]) -> None:
    path = _status_path(settings)
    path.parent.mkdir(parents=True, exist_ok=True)
    staging = path.with_name(f".{path.name}.tmp")
    staging.write_text(json.dumps(status, ensure_ascii=False, indent=2), "utf-8")
    staging.replace(path)


def _directory_size(directory: Path) -> int:
    return sum(path.stat().st_size for path in directory.rglob("*") if path.is_file())


def list_backups(settings: Settings) -> list[Path]:
    """按时间升序列出完整备份目录（带 manifest 的）。"""

    if not backup_enabled(settings):
        return []
    root = settings.backup_directory
    assert root is not None
    if not root.is_dir():
        return []
    return sorted(
        path
        for path in root.glob(f"{BACKUP_PREFIX}*")
        if path.is_dir() and (path / MANIFEST_NAME).is_file()
    )


def prune_backups(directory: Path, keep: int) -> list[Path]:
    """按名称（即时间）只保留最近 ``keep`` 份完整备份。"""

    backups = sorted(
        path
        for path in directory.glob(f"{BACKUP_PREFIX}*")
        if path.is_dir() and (path / MANIFEST_NAME).is_file()
    )
    removed = backups[:-keep] if keep > 0 else []
    for path in removed:
        shutil.rmtree(path)
    return removed


def run_backup(settings: Settings, *, now: datetime | None = None) -> dict[str, Any]:
    """生成并校验一份备份，结果写入状态文件；失败时记录失败并抛出。"""

    if not backup_enabled(settings):
        raise BackupError("未配置备份目录（MEMOISLE_BACKUP_DIRECTORY）")
    root = settings.backup_directory
    assert root is not None
    started = now or _now()
    with _backup_lock:
        status = read_status(settings)
        try:
            root.mkdir(parents=True, exist_ok=True)
            # 目录名精确到秒；同一秒内连续触发时顺延，避免撞名失败。
            while (root / f"{BACKUP_PREFIX}{started:%Y%m%dT%H%M%SZ}").exists():
                started += timedelta(seconds=1)
            result = create_backup(
                settings,
                root,
                include_media=settings.backup_include_media,
                now=started,
            )
            verify_backup(result.directory)
            record = {
                "name": result.directory.name,
                "created_at": _iso(started),
                "size_bytes": _directory_size(result.directory),
                "file_count": len(result.files),
                "missing_keys": list(result.missing_keys),
                "verified": True,
                "verified_at": _iso(_now()),
                "verify_error": None,
            }
            status["last_backup"] = record
            status["last_failure"] = None
            prune_backups(root, settings.backup_keep)
            _write_status(settings, status)
            logger.info("备份完成：%s", result.directory.name)
            return record
        except Exception as error:
            status["last_failure"] = {
                "at": _iso(started),
                "message": sanitize_error(error),
            }
            try:
                _write_status(settings, status)
            except OSError:
                logger.exception("写入备份状态失败")
            logger.exception("备份失败")
            raise


def verify_latest(settings: Settings) -> dict[str, Any]:
    """重新校验最近一份备份并更新状态。"""

    backups = list_backups(settings)
    if not backups:
        raise BackupError("还没有可校验的备份")
    latest = backups[-1]
    status = read_status(settings)
    record = dict(status.get("last_backup") or {})
    if record.get("name") != latest.name:
        record = {
            "name": latest.name,
            "created_at": None,
            "size_bytes": _directory_size(latest),
        }
    try:
        manifest = verify_backup(latest)
        record.update(
            verified=True,
            verify_error=None,
            file_count=len(manifest.get("files", {})),
            created_at=record.get("created_at") or manifest.get("created_at"),
        )
    except (BackupError, OSError, ValueError, sqlite3.DatabaseError) as error:
        record.update(verified=False, verify_error=sanitize_error(error))
    record["verified_at"] = _iso(_now())
    status["last_backup"] = record
    _write_status(settings, status)
    return record


def run_restore_drill(
    settings: Settings,
    *,
    now: datetime | None = None,
) -> dict[str, Any]:
    """把最近一份备份恢复到临时目录并校验，结束后删除临时目录。

    恢复目标里的数据库、密钥和附件目录全部改到临时目录，不会碰到线上数据。
    """

    started = now or _now()
    status = read_status(settings) if backup_enabled(settings) else {}
    backups = list_backups(settings)
    result: dict[str, Any] = {"at": _iso(started), "backup": None}
    if not backups:
        result.update(ok=False, message="还没有可演练的备份")
    else:
        latest = backups[-1]
        result["backup"] = latest.name
        sandbox = Path(tempfile.mkdtemp(prefix="memoisle-restore-drill-"))
        try:
            drill_settings = dataclasses.replace(
                settings,
                database_url=f"sqlite+pysqlite:///{sandbox / DATABASE_NAME}",
                audio_directory=sandbox / "audio",
                image_directory=sandbox / "images",
                forget_directory=sandbox / "forget",
                model_credential_key_file=sandbox / ".memoisle-model.key",
            )
            restore_backup(drill_settings, latest)
            connection = sqlite3.connect(
                f"file:{sandbox / DATABASE_NAME}?mode=ro", uri=True
            )
            try:
                check = connection.execute("PRAGMA integrity_check").fetchone()
                memo_count = connection.execute("SELECT count(*) FROM memo").fetchone()[
                    0
                ]
            finally:
                connection.close()
            if not check or check[0] != "ok":
                raise BackupError("恢复后的数据库完整性检查未通过")
            result.update(ok=True, message=None, memo_count=int(memo_count))
        except Exception as error:  # noqa: BLE001 - 演练失败只记录，不影响服务
            logger.exception("恢复演练失败")
            result.update(ok=False, message=sanitize_error(error))
        finally:
            shutil.rmtree(sandbox, ignore_errors=True)
    if backup_enabled(settings):
        status["last_drill"] = result
        try:
            _write_status(settings, status)
        except OSError:
            logger.exception("写入恢复演练状态失败")
    return result


def backup_alerts(
    settings: Settings,
    status: dict[str, Any],
    now: datetime | None = None,
) -> list[dict[str, str]]:
    """根据状态生成预警：未配置、从未备份、过期、失败、校验或演练失败。"""

    current = now or _now()
    alerts: list[dict[str, str]] = []
    if not backup_enabled(settings):
        alerts.append({"code": "not_configured", "level": "warning"})
        return alerts
    last_backup = status.get("last_backup") or None
    last_failure = status.get("last_failure") or None
    last_drill = status.get("last_drill") or None
    if last_backup is None:
        alerts.append({"code": "never_backed_up", "level": "warning"})
    else:
        created = _parse_time(last_backup.get("created_at"))
        if settings.backup_interval_hours > 0 and created is not None:
            limit = timedelta(hours=settings.backup_interval_hours * STALE_FACTOR)
            if current - created > limit:
                alerts.append({"code": "stale", "level": "warning"})
        if last_backup.get("verified") is False:
            alerts.append({"code": "verify_failed", "level": "error"})
    if last_failure:
        alerts.append({"code": "backup_failed", "level": "error"})
    if last_drill and last_drill.get("ok") is False:
        alerts.append({"code": "drill_failed", "level": "error"})
    return alerts


def backup_status(settings: Settings, now: datetime | None = None) -> dict[str, Any]:
    """给管理员界面的状态摘要，不含路径和密钥内容。"""

    status = read_status(settings)
    backups = list_backups(settings)
    last_backup = status.get("last_backup") or None
    if last_backup is not None:
        last_backup = {
            key: last_backup.get(key)
            for key in (
                "name",
                "created_at",
                "size_bytes",
                "file_count",
                "missing_keys",
                "verified",
                "verified_at",
                "verify_error",
            )
        }
    return {
        "configured": backup_enabled(settings),
        "interval_hours": settings.backup_interval_hours,
        "keep": settings.backup_keep,
        "include_media": settings.backup_include_media,
        "drill_interval_days": settings.backup_drill_interval_days,
        "backup_count": len(backups),
        "last_backup": last_backup,
        "last_failure": status.get("last_failure") or None,
        "last_drill": status.get("last_drill") or None,
        "alerts": backup_alerts(settings, status, now),
    }


def backup_due(settings: Settings, now: datetime | None = None) -> bool:
    """按间隔判断是否该自动备份；失败后同样隔一个周期再试，避免刷屏。"""

    if not backup_enabled(settings) or settings.backup_interval_hours <= 0:
        return False
    status = read_status(settings)
    current = now or _now()
    times = [
        _parse_time((status.get("last_backup") or {}).get("created_at")),
        _parse_time((status.get("last_failure") or {}).get("at")),
    ]
    latest = max((value for value in times if value is not None), default=None)
    if latest is None:
        return True
    return current - latest >= timedelta(hours=settings.backup_interval_hours)


def drill_due(settings: Settings, now: datetime | None = None) -> bool:
    """按间隔判断是否该做恢复演练。"""

    if not backup_enabled(settings) or settings.backup_drill_interval_days <= 0:
        return False
    if not list_backups(settings):
        return False
    status = read_status(settings)
    last = _parse_time((status.get("last_drill") or {}).get("at"))
    if last is None:
        return True
    current = now or _now()
    return current - last >= timedelta(days=settings.backup_drill_interval_days)


def run_scheduled_tasks(settings: Settings, now: datetime | None = None) -> None:
    """检查一次：到期就备份，然后到期就演练。异常只记录日志。"""

    if backup_due(settings, now):
        try:
            run_backup(settings, now=now)
        except Exception:  # noqa: BLE001 - 已记录到状态文件
            pass
    if drill_due(settings, now):
        run_restore_drill(settings, now=now)


async def backup_schedule_loop(settings: Settings, stop_event: asyncio.Event) -> None:
    """后台定期备份循环；未开启时直接返回。"""

    if not backup_enabled(settings) or settings.backup_interval_hours <= 0:
        return
    while not stop_event.is_set():
        try:
            await asyncio.to_thread(run_scheduled_tasks, settings)
        except Exception:  # noqa: BLE001 - 后台任务不能拖垮服务
            logger.exception("定期备份检查失败")
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=LOOP_CHECK_SECONDS)
        except TimeoutError:
            continue
