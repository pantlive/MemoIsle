"""回收站过期清理、清空与永久删除。"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path

from sqlalchemy import ColumnElement, and_, delete, or_, select, update
from sqlalchemy.orm import Session

from app.config import Settings
from app.memo_deletion_service import record_memo_deletion
from app.models import Memo, MemoImage
from app.schemas import MemoStatus, MemoType
import app.service as service


def _aware_utc(value: datetime | None) -> datetime | None:
    """把 SQLite 可能返回的无时区时间按 UTC 解释。"""

    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)



def _delete_memo_files(
    memo: Memo,
    audio_directory: Path,
    image_directory: Path,
    extra_image_names: tuple[str, ...] = (),
) -> None:
    """永久删除时同时移除服务端保存的录音和图片文件。"""

    if not memo.audio_storage_name:
        audio_path = None
    else:
        audio_path = audio_directory / memo.audio_storage_name
    image_names = {
        memo.image_storage_name,
        memo.image_thumbnail_storage_name,
        *extra_image_names,
    }
    image_paths = [image_directory / name for name in image_names if name]

    # 调用方已提交删除；缺失附件不阻塞清理。
    if audio_path is not None:
        audio_path.unlink(missing_ok=True)
    for image_path in image_paths:
        image_path.unlink(missing_ok=True)


def effective_deleted_at(memo: Memo) -> datetime | None:
    """回收站条目的删除时间；旧数据回退到更新时间。"""

    if memo.status != MemoStatus.TRASHED:
        return None
    return _aware_utc(memo.deleted_at) or _aware_utc(memo.updated_at)


def is_trash_expired(
    memo: Memo,
    retention_days: int,
    now: datetime | None = None,
) -> bool:
    """判断回收站条目是否已超过保留期限。"""

    deleted_at = effective_deleted_at(memo)
    if deleted_at is None:
        return False
    cutoff = (now or datetime.now(UTC)) - timedelta(days=retention_days)
    return deleted_at <= cutoff


def permanently_delete_memo(
    session: Session,
    user_id: str,
    memo_id: str,
    expected_version: int,
    audio_directory: Path,
    image_directory: Path,
) -> None:
    """从回收站永久删除条目及附件文件。"""

    memo = service.get_memo(session, user_id, memo_id)
    if memo.status != MemoStatus.TRASHED:
        raise service.MemoNotTrashedError("只有回收站中的条目可以永久删除")
    if memo.version != expected_version:
        raise service.MemoVersionConflictError(memo)
    if not delete_memo_snapshot(session, memo, audio_directory, image_directory):
        raise service.MemoVersionConflictError(service.get_memo(session, user_id, memo_id))


def delete_memo_snapshot(
    session: Session,
    memo: Memo,
    audio_directory: Path,
    image_directory: Path,
) -> bool:
    """删除已核对的回收站版本，确认提交后再清理附件，保护并发还原。"""

    if not _delete_trash_snapshots(session, [memo], audio_directory, image_directory):
        session.rollback()
        return False
    return True


# 每批加载和删除的回收站条目数；每批只提交一次，避免逐条事务。
TRASH_PURGE_BATCH_SIZE = 200


def _expired_trash_condition(cutoff: datetime) -> ColumnElement[bool]:
    """SQL 侧过期条件，与 is_trash_expired 一致：旧数据回退到更新时间。"""

    # 拆成 OR 而不用 COALESCE：deleted_at 直接在 ix_memo_user_status_deleted 内比较，
    # 只有旧数据（deleted_at 为空）才回表读取 updated_at。
    return and_(
        Memo.status == MemoStatus.TRASHED,
        or_(
            Memo.deleted_at <= cutoff,
            and_(Memo.deleted_at.is_(None), Memo.updated_at <= cutoff),
        ),
    )


def _delete_trash_snapshots(
    session: Session,
    memos: list[Memo],
    audio_directory: Path,
    image_directory: Path,
) -> int:
    """按快照版本删除一批回收站条目，统一提交后再清理附件。"""

    deleted: list[Memo] = []
    image_names: dict[str, tuple[str, ...]] = {}
    for memo in memos:
        result = session.execute(
            delete(Memo)
            .where(
                Memo.id == memo.id,
                Memo.user_id == memo.user_id,
                Memo.status == MemoStatus.TRASHED,
                Memo.version == memo.version,
            )
            .execution_options(synchronize_session=False)
        )
        # 已被并发还原或修改的条目直接跳过；不能回滚，否则同批删除会一起撤销。
        if result.rowcount == 1:
            # SQLite 未开启外键约束，图片行要显式删除，文件在提交后一起清理。
            image_names[memo.id] = tuple(
                session.scalars(
                    select(MemoImage.storage_name).where(MemoImage.memo_id == memo.id)
                ).all()
            ) + tuple(
                name
                for name in session.scalars(
                    select(MemoImage.thumbnail_storage_name).where(
                        MemoImage.memo_id == memo.id,
                    )
                ).all()
                if name
            )
            session.execute(
                delete(MemoImage)
                .where(MemoImage.memo_id == memo.id)
                .execution_options(synchronize_session=False)
            )
            record_memo_deletion(session, memo)
            deleted.append(memo)
    if not deleted:
        return 0
    for memo in deleted:
        session.expunge(memo)
    session.commit()
    for memo in deleted:
        _delete_memo_files(
            memo, audio_directory, image_directory, image_names.get(memo.id, ()),
        )
    return len(deleted)


def _purge_trash_in_batches(
    session: Session,
    condition: ColumnElement[bool],
    audio_directory: Path,
    image_directory: Path,
) -> int:
    """按 id 键集分页加载满足条件的回收站条目，逐批删除。"""

    deleted_count = 0
    last_id: str | None = None
    while True:
        query = select(Memo).where(condition)
        if last_id is not None:
            query = query.where(Memo.id > last_id)
        batch = list(
            session.scalars(
                query.order_by(Memo.id).limit(TRASH_PURGE_BATCH_SIZE)
            ).all()
        )
        if not batch:
            return deleted_count
        last_id = batch[-1].id
        deleted_count += _delete_trash_snapshots(
            session, batch, audio_directory, image_directory
        )
        if len(batch) < TRASH_PURGE_BATCH_SIZE:
            return deleted_count


def empty_trash(
    session: Session,
    user_id: str,
    audio_directory: Path,
    image_directory: Path,
) -> int:
    """清空当前用户回收站，返回永久删除的条目数。"""

    return _purge_trash_in_batches(
        session,
        and_(Memo.user_id == user_id, Memo.status == MemoStatus.TRASHED),
        audio_directory,
        image_directory,
    )


def restore_all_trash(session: Session, user_id: str) -> int:
    """一次提交恢复当前账号的全部回收站条目，保留附件和原有状态。"""

    memos = list(session.scalars(
        select(Memo).where(
            Memo.user_id == user_id,
            Memo.status == MemoStatus.TRASHED,
        ),
    ).all())
    restored_count = 0
    now = datetime.now(UTC)
    for memo in memos:
        # 按版本及回收站状态更新，跳过操作期间已被其他设备处理的内容。
        result = session.execute(
            update(Memo)
            .where(
                Memo.id == memo.id,
                Memo.user_id == user_id,
                Memo.status == MemoStatus.TRASHED,
                Memo.version == memo.version,
            )
            .values(
                status=service._restore_status_for(memo),
                deleted_at=None,
                status_before_trash=None,
                resource_import_batch_id=None,
                version=Memo.version + 1,
                updated_at=now,
            )
            .execution_options(synchronize_session=False)
        )
        restored_count += result.rowcount
    session.commit()
    session.expire_all()
    return restored_count


def purge_expired_trash(
    session: Session,
    audio_directory: Path,
    image_directory: Path,
    retention_days: int,
    user_id: str | None = None,
    now: datetime | None = None,
) -> int:
    """永久删除超过保留期限的回收站条目，过期判断在 SQL 中完成。"""

    cutoff = (_aware_utc(now) or datetime.now(UTC)) - timedelta(days=retention_days)
    condition = _expired_trash_condition(cutoff)
    if user_id is not None:
        condition = and_(Memo.user_id == user_id, condition)
    return _purge_trash_in_batches(
        session, condition, audio_directory, image_directory
    )


def run_trash_purge(database_url: str, settings: Settings) -> int:
    """打开独立会话并清理过期回收站条目。"""

    from app.database import Database

    database = Database(database_url)
    try:
        with database.session_factory() as session:
            return purge_expired_trash(
                session,
                settings.audio_directory,
                settings.image_directory,
                settings.trash_retention_days,
            )
    finally:
        database.dispose()

