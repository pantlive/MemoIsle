"""一条收藏的多张图片：追加、删除、排序、设封面，以及条目字段镜像。

- 图片行保存在 ``memo_image``，``position`` 决定显示顺序，恰好一张是封面；
- ``Memo.image_*`` 一直镜像封面图，旧客户端只认这一张照常可用；
- OCR 按图片逐张识别，结果汇总回 ``Memo.image_ocr_*``：文字按顺序拼接，
  标签取并集，状态按「处理中 > 待识别 > 全部完成 > 失败」汇总，
  这样全文检索、图片整理和旧客户端都不用改。

旧数据由迁移回填；直接写库产生、还没有图片行的单图条目在首次读取时补一行。
"""

from __future__ import annotations

import hashlib
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

from PIL import Image
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Memo, MemoImage
from app.schemas import MemoStatus, MemoType

MAX_IMAGES_PER_MEMO = 30
OCR_TEXT_SEPARATOR = "\n\n"
_STATUS_PRIORITY = ("processing", "pending")


class MemoImageError(ValueError):
    """图片操作参数不合法。"""


class MemoImageNotFoundError(LookupError):
    """图片不存在或不属于该条目。"""


def ordered_images(memo: Memo) -> list[MemoImage]:
    return sorted(
        memo.images,
        key=lambda row: (
            row.position,
            row.created_at or datetime.min.replace(tzinfo=UTC),
            row.id,
        ),
    )


def ensure_image_rows(session: Session, memo: Memo) -> list[MemoImage]:
    """旧的单图条目还没有图片行时，按条目上的字段补一行封面图。"""

    if memo.images or not memo.image_storage_name:
        return ordered_images(memo)
    row = MemoImage(
        id=str(uuid4()),
        memo_id=memo.id,
        user_id=memo.user_id,
        position=0,
        is_cover=True,
        storage_name=memo.image_storage_name,
        thumbnail_storage_name=memo.image_thumbnail_storage_name,
        mime_type=memo.image_mime_type or "image/jpeg",
        size_bytes=memo.image_size_bytes or 0,
        width=memo.image_width,
        height=memo.image_height,
        sha256=memo.image_hash,
        ocr_text=memo.image_ocr_text,
        ocr_status=memo.image_ocr_status or "none",
        ocr_error=memo.image_ocr_error,
        ocr_source=memo.image_ocr_source,
        auto_tags=list(memo.image_auto_tags or []),
        ocr_updated_at=memo.image_ocr_updated_at,
    )
    memo.images.append(row)
    session.flush()
    return ordered_images(memo)


def cover_of(images: list[MemoImage]) -> MemoImage | None:
    for row in images:
        if row.is_cover:
            return row
    return images[0] if images else None


def normalize_positions(memo: Memo) -> list[MemoImage]:
    """位置改成 0..n-1，保证恰好一张封面。"""

    images = ordered_images(memo)
    cover = cover_of(images)
    for index, row in enumerate(images):
        row.position = index
        row.is_cover = row is cover
    return images


def _aggregate_status(images: list[MemoImage]) -> str:
    statuses = [row.ocr_status or "none" for row in images]
    for status in _STATUS_PRIORITY:
        if status in statuses:
            return status
    if statuses and all(status == "ready" for status in statuses):
        return "ready"
    for status in ("failed", "disabled"):
        if status in statuses:
            return status
    return "ready" if "ready" in statuses else "none"


def mirror_cover(memo: Memo) -> None:
    """把封面图写回 ``Memo.image_*``，并汇总所有图片的 OCR 结果。"""

    images = normalize_positions(memo)
    cover = cover_of(images)
    if cover is None:
        memo.image_storage_name = None
        memo.image_thumbnail_storage_name = None
        memo.image_mime_type = None
        memo.image_size_bytes = None
        memo.image_width = None
        memo.image_height = None
        memo.image_hash = None
        memo.image_ocr_text = None
        memo.image_ocr_status = "none"
        memo.image_ocr_error = None
        memo.image_ocr_source = None
        memo.image_auto_tags = []
        memo.image_ocr_updated_at = None
        return
    memo.image_storage_name = cover.storage_name
    memo.image_thumbnail_storage_name = cover.thumbnail_storage_name
    memo.image_mime_type = cover.mime_type
    memo.image_size_bytes = cover.size_bytes
    memo.image_width = cover.width
    memo.image_height = cover.height
    memo.image_hash = cover.sha256
    texts = [
        row.ocr_text.strip() for row in images if row.ocr_text and row.ocr_text.strip()
    ]
    memo.image_ocr_text = OCR_TEXT_SEPARATOR.join(texts) or None
    memo.image_ocr_status = _aggregate_status(images)
    memo.image_ocr_error = next(
        (row.ocr_error for row in images if row.ocr_error), None
    )
    memo.image_ocr_source = cover.ocr_source or next(
        (row.ocr_source for row in images if row.ocr_source),
        None,
    )
    tags: list[str] = []
    for row in images:
        for tag in row.auto_tags or []:
            if tag not in tags:
                tags.append(tag)
    memo.image_auto_tags = tags
    times = [row.ocr_updated_at for row in images if row.ocr_updated_at is not None]
    memo.image_ocr_updated_at = max(times, default=None, key=_aware) if times else None


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=UTC)


def reuse_known_ocr(session: Session, user_id: str, row: MemoImage) -> bool:
    """同一账号里已经识别过相同内容的图片时直接沿用结果。"""

    if not row.sha256:
        return False
    known = session.scalar(
        select(MemoImage)
        .join(Memo, Memo.id == MemoImage.memo_id)
        .where(
            MemoImage.user_id == user_id,
            Memo.user_id == user_id,
            Memo.status != MemoStatus.TRASHED,
            MemoImage.sha256 == row.sha256,
            MemoImage.id != row.id,
            MemoImage.ocr_status == "ready",
        )
        .limit(1)
    )
    if known is None:
        legacy = session.scalar(
            select(Memo)
            .where(
                Memo.user_id == user_id,
                Memo.status != MemoStatus.TRASHED,
                Memo.image_hash == row.sha256,
                Memo.image_ocr_status == "ready",
                Memo.id != row.memo_id,
            )
            .limit(1)
        )
        if legacy is None:
            return False
        row.ocr_text = legacy.image_ocr_text
        row.ocr_source = legacy.image_ocr_source
        row.auto_tags = list(legacy.image_auto_tags or [])
        row.ocr_updated_at = legacy.image_ocr_updated_at
    else:
        row.ocr_text = known.ocr_text
        row.ocr_source = known.ocr_source
        row.auto_tags = list(known.auto_tags or [])
        row.ocr_updated_at = known.ocr_updated_at
    row.ocr_status = "ready"
    row.ocr_error = None
    return True


def fill_image_row(
    row: MemoImage,
    content: bytes,
    mime_type: str,
    image: Image.Image,
    storage_name: str,
    thumbnail_storage_name: str,
) -> None:
    """写入新文件的元数据并清空识别结果。"""

    row.storage_name = storage_name
    row.thumbnail_storage_name = thumbnail_storage_name
    row.mime_type = mime_type
    row.size_bytes = len(content)
    row.width = image.width
    row.height = image.height
    row.sha256 = hashlib.sha256(content).hexdigest()
    row.ocr_text = None
    row.ocr_status = "none"
    row.ocr_error = None
    row.ocr_source = None
    row.auto_tags = []
    row.ocr_updated_at = None


def new_image_row(memo: Memo, position: int) -> MemoImage:
    return MemoImage(
        id=str(uuid4()),
        memo_id=memo.id,
        user_id=memo.user_id,
        position=position,
        is_cover=False,
        storage_name="",
        mime_type="",
        size_bytes=0,
        ocr_status="none",
        auto_tags=[],
        created_at=datetime.now(UTC),
    )


def find_image(memo: Memo, image_id: str) -> MemoImage:
    for row in memo.images:
        if row.id == image_id:
            return row
    raise MemoImageNotFoundError(image_id)


def apply_order(memo: Memo, order: list[str] | None, cover_id: str | None) -> None:
    """按给定 ID 顺序排列图片并设置封面；顺序必须恰好覆盖全部图片。"""

    images = ordered_images(memo)
    by_id = {row.id: row for row in images}
    if order is not None:
        if sorted(order) != sorted(by_id) or len(set(order)) != len(order):
            raise MemoImageError("排序必须包含这条收藏的全部图片且不能重复")
        for index, image_id in enumerate(order):
            by_id[image_id].position = index
    if cover_id is not None:
        if cover_id not in by_id:
            raise MemoImageNotFoundError(cover_id)
        for row in images:
            row.is_cover = row.id == cover_id
    mirror_cover(memo)


def image_file_names(rows: list[MemoImage]) -> list[str]:
    names: list[str] = []
    for row in rows:
        names.extend(
            name for name in (row.storage_name, row.thumbnail_storage_name) if name
        )
    return names


def resolve_image_file(
    memo: Memo,
    image_id: str,
    image_directory: Path,
    *,
    thumbnail: bool = False,
) -> tuple[MemoImage, Path]:
    """解析某张图片的原图或缩略图路径，只接受服务端生成的纯文件名。"""

    if memo.type != MemoType.IMAGE:
        raise MemoImageError("当前条目不是图片收藏")
    row = find_image(memo, image_id)
    name = row.thumbnail_storage_name if thumbnail else row.storage_name
    if not name or name != Path(name).name:
        raise MemoImageNotFoundError(image_id)
    path = image_directory / name
    if not path.is_file():
        raise MemoImageNotFoundError(image_id)
    return row, path
