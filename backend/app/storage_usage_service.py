"""按账号统计存储空间：录音、图片、易忘事项附件、回收站与重复文件。

只统计数据库里记录的文件大小（上传时写入），不逐个读取磁盘；
缩略图很小、没有记录大小，不计入。所有查询都限定当前账号。
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.config import Settings
from app.models import ForgetAttachment, ForgetItem, Memo, MemoImage
from app.schemas import MemoStatus, MemoUpdate
from app.service import MemoNotFoundError, MemoVersionConflictError, update_memo

LARGE_FILE_DEFAULT_MIN_BYTES = 5 * 1024 * 1024
LARGE_FILE_MAX_LIMIT = 200
MB = 1024 * 1024


@dataclass(frozen=True)
class _Totals:
    bytes: int = 0
    count: int = 0


def _memo_audio_totals(session: Session, user_id: str, *extra: object) -> _Totals:
    row = session.execute(
        select(
            func.coalesce(func.sum(Memo.audio_size_bytes), 0),
            func.count(Memo.id),
        ).where(
            Memo.user_id == user_id,
            Memo.audio_storage_name.is_not(None),
            *extra,
        )
    ).one()
    return _Totals(int(row[0] or 0), int(row[1] or 0))


def _memo_image_totals(session: Session, user_id: str, *extra: object) -> _Totals:
    """图片以附件表为准；附件表里没有记录的旧条目回退到条目上的单图字段。"""

    attached = session.execute(
        select(
            func.coalesce(func.sum(MemoImage.size_bytes), 0),
            func.count(MemoImage.id),
        )
        .join(Memo, Memo.id == MemoImage.memo_id)
        .where(Memo.user_id == user_id, *extra)
    ).one()
    has_rows = select(MemoImage.id).where(MemoImage.memo_id == Memo.id).exists()
    legacy = session.execute(
        select(
            func.coalesce(func.sum(Memo.image_size_bytes), 0),
            func.count(Memo.id),
        ).where(
            Memo.user_id == user_id,
            Memo.image_storage_name.is_not(None),
            ~has_rows,
            *extra,
        )
    ).one()
    return _Totals(
        int(attached[0] or 0) + int(legacy[0] or 0),
        int(attached[1] or 0) + int(legacy[1] or 0),
    )


def _forget_totals(session: Session, user_id: str) -> _Totals:
    row = session.execute(
        select(
            func.coalesce(func.sum(ForgetAttachment.size), 0),
            func.count(ForgetAttachment.id),
        ).where(ForgetAttachment.user_id == user_id)
    ).one()
    return _Totals(int(row[0] or 0), int(row[1] or 0))


def _duplicate_reclaimable(session: Session, user_id: str) -> dict[str, int]:
    """同一账号内内容哈希相同的文件，只保留一份可以释放的空间。"""

    image_groups = session.execute(
        select(
            MemoImage.sha256,
            func.count(MemoImage.id),
            func.max(MemoImage.size_bytes),
        )
        .join(Memo, Memo.id == MemoImage.memo_id)
        .where(
            Memo.user_id == user_id,
            Memo.status != MemoStatus.TRASHED,
            MemoImage.sha256.is_not(None),
        )
        .group_by(MemoImage.sha256)
        .having(func.count(MemoImage.id) > 1)
    ).all()
    has_rows = select(MemoImage.id).where(MemoImage.memo_id == Memo.id).exists()
    legacy_groups = session.execute(
        select(Memo.image_hash, func.count(Memo.id), func.max(Memo.image_size_bytes))
        .where(
            Memo.user_id == user_id,
            Memo.status != MemoStatus.TRASHED,
            Memo.image_hash.is_not(None),
            ~has_rows,
        )
        .group_by(Memo.image_hash)
        .having(func.count(Memo.id) > 1)
    ).all()
    forget_groups = session.execute(
        select(
            ForgetAttachment.sha256,
            func.count(ForgetAttachment.id),
            func.max(ForgetAttachment.size),
        )
        .where(ForgetAttachment.user_id == user_id)
        .group_by(ForgetAttachment.sha256)
        .having(func.count(ForgetAttachment.id) > 1)
    ).all()

    def reclaim(rows: list) -> tuple[int, int]:
        total = 0
        groups = 0
        for _, count, size in rows:
            total += (int(count) - 1) * int(size or 0)
            groups += 1
        return total, groups

    image_bytes, image_groups_count = reclaim([*image_groups, *legacy_groups])
    forget_bytes, forget_groups_count = reclaim(list(forget_groups))
    return {
        "image_bytes": image_bytes,
        "image_group_count": image_groups_count,
        "attachment_bytes": forget_bytes,
        "attachment_group_count": forget_groups_count,
        "total_bytes": image_bytes + forget_bytes,
    }


def list_large_files(
    session: Session,
    user_id: str,
    *,
    min_bytes: int = LARGE_FILE_DEFAULT_MIN_BYTES,
    kind: str | None = None,
    limit: int = 50,
) -> list[dict[str, object]]:
    """按大小倒序列出大文件；kind 可选 audio、image、attachment。"""

    limit = max(1, min(limit, LARGE_FILE_MAX_LIMIT))
    files: list[dict[str, object]] = []
    if kind in (None, "audio"):
        for memo in session.scalars(
            select(Memo)
            .where(
                Memo.user_id == user_id,
                Memo.audio_storage_name.is_not(None),
                Memo.audio_size_bytes >= min_bytes,
            )
            .order_by(Memo.audio_size_bytes.desc())
            .limit(limit)
        ):
            files.append(_memo_file(memo, "audio", memo.audio_size_bytes or 0))
    if kind in (None, "image"):
        for image, memo in session.execute(
            select(MemoImage, Memo)
            .join(Memo, Memo.id == MemoImage.memo_id)
            .where(Memo.user_id == user_id, MemoImage.size_bytes >= min_bytes)
            .order_by(MemoImage.size_bytes.desc())
            .limit(limit)
        ):
            files.append(
                _memo_file(memo, "image", image.size_bytes or 0, image_id=image.id),
            )
        has_rows = select(MemoImage.id).where(MemoImage.memo_id == Memo.id).exists()
        for memo in session.scalars(
            select(Memo)
            .where(
                Memo.user_id == user_id,
                Memo.image_storage_name.is_not(None),
                Memo.image_size_bytes >= min_bytes,
                ~has_rows,
            )
            .order_by(Memo.image_size_bytes.desc())
            .limit(limit)
        ):
            files.append(_memo_file(memo, "image", memo.image_size_bytes or 0))
    if kind in (None, "attachment"):
        for attachment, item in session.execute(
            select(ForgetAttachment, ForgetItem)
            .join(ForgetItem, ForgetItem.id == ForgetAttachment.item_id)
            .where(
                ForgetAttachment.user_id == user_id,
                ForgetItem.user_id == user_id,
                ForgetAttachment.size >= min_bytes,
            )
            .order_by(ForgetAttachment.size.desc())
            .limit(limit)
        ):
            files.append(
                {
                    "kind": "attachment",
                    "size_bytes": attachment.size,
                    "memo_id": None,
                    "image_id": None,
                    "forget_item_id": attachment.item_id,
                    "attachment_id": attachment.id,
                    "title": item.title or attachment.original_name,
                    "name": attachment.original_name,
                    "trashed": False,
                    "version": None,
                },
            )
    files.sort(key=lambda entry: int(entry["size_bytes"] or 0), reverse=True)
    return files[:limit]


def _memo_file(
    memo: Memo,
    kind: str,
    size: int,
    *,
    image_id: str | None = None,
) -> dict[str, object]:
    return {
        "kind": kind,
        "size_bytes": size,
        "memo_id": memo.id,
        "image_id": image_id,
        "forget_item_id": None,
        "attachment_id": None,
        "title": memo.title,
        "name": None,
        "trashed": memo.status == MemoStatus.TRASHED,
        "version": memo.version,
    }


def storage_usage(
    session: Session,
    user_id: str,
    settings: Settings,
    *,
    large_min_bytes: int = LARGE_FILE_DEFAULT_MIN_BYTES,
    large_kind: str | None = None,
    large_limit: int = 20,
) -> dict[str, object]:
    """汇总当前账号的存储占用、回收站占用、重复可释放空间与容量预警。"""

    audio = _memo_audio_totals(session, user_id)
    images = _memo_image_totals(session, user_id)
    attachments = _forget_totals(session, user_id)
    trashed = Memo.status == MemoStatus.TRASHED
    trash_audio = _memo_audio_totals(session, user_id, trashed)
    trash_images = _memo_image_totals(session, user_id, trashed)
    total = audio.bytes + images.bytes + attachments.bytes
    quota = settings.storage_quota_mb * MB
    ratio = (total / quota) if quota > 0 else None
    warning: str | None = None
    if ratio is not None:
        if ratio >= 1:
            warning = "exceeded"
        elif ratio >= settings.storage_warning_ratio:
            warning = "near_limit"
    return {
        "generated_at": datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        "total_bytes": total,
        "categories": {
            "audio": {"bytes": audio.bytes, "count": audio.count},
            "image": {"bytes": images.bytes, "count": images.count},
            "attachment": {"bytes": attachments.bytes, "count": attachments.count},
        },
        "trash": {
            "bytes": trash_audio.bytes + trash_images.bytes,
            "count": trash_audio.count + trash_images.count,
            "retention_days": settings.trash_retention_days,
        },
        "duplicates": _duplicate_reclaimable(session, user_id),
        "quota": {
            "quota_bytes": quota or None,
            "used_ratio": round(ratio, 4) if ratio is not None else None,
            "warning_ratio": settings.storage_warning_ratio,
            "warning": warning,
        },
        "large_files": list_large_files(
            session,
            user_id,
            min_bytes=large_min_bytes,
            kind=large_kind,
            limit=large_limit,
        ),
    }


def trash_memos_for_cleanup(
    session: Session,
    user_id: str,
    items: list[tuple[str, int]],
) -> dict[str, list[str]]:
    """把选中的大文件所在条目移到回收站；版本不符或不存在的跳过并返回。"""

    trashed: list[str] = []
    skipped: list[str] = []
    for memo_id, expected_version in items:
        try:
            update_memo(
                session,
                user_id,
                memo_id,
                MemoUpdate(
                    expected_version=expected_version, status=MemoStatus.TRASHED
                ),
            )
            trashed.append(memo_id)
        except (MemoNotFoundError, MemoVersionConflictError):
            session.rollback()
            skipped.append(memo_id)
    return {"trashed": trashed, "skipped": skipped}
