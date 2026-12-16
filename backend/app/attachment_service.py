"""录音与图片附件的校验、存储和孤立文件清理。"""

from __future__ import annotations

import hashlib
import io
import logging
import time
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

from PIL import Image, ImageOps
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import Settings
from app.memo_image_service import (
    MAX_IMAGES_PER_MEMO,
    apply_order,
    cover_of,
    ensure_image_rows,
    fill_image_row,
    find_image,
    image_file_names,
    mirror_cover,
    new_image_row,
    ordered_images,
    reuse_known_ocr,
)
from app.models import Memo, MemoImage
from app.schemas import MemoStatus, MemoType
import app.service as service

logger = logging.getLogger(__name__)


MAX_AUDIO_BYTES = 20 * 1024 * 1024
ALLOWED_AUDIO_TYPES = {
    "audio/mp4",
    "audio/mpeg",
    "audio/ogg",
    "audio/webm",
    "audio/x-m4a",
}
# 下载文件名跟着实际容器走，避免浏览器只能存成无法直接播放的 .audio。
AUDIO_FILE_EXTENSIONS = {
    "audio/mp4": "m4a",
    "audio/mpeg": "mp3",
    "audio/ogg": "ogg",
    "audio/webm": "webm",
    "audio/x-m4a": "m4a",
}

MAX_IMAGE_BYTES = 20 * 1024 * 1024
MAX_IMAGE_DIMENSION = 12_000
MAX_IMAGE_PIXELS = 50_000_000
MAX_THUMBNAIL_DIMENSION = 1_280
ALLOWED_IMAGE_TYPES = {
    "image/gif",
    "image/jpeg",
    "image/jpg",
    "image/png",
    "image/webp",
}
PIL_IMAGE_MIME_TYPES = {
    "GIF": "image/gif",
    "JPEG": "image/jpeg",
    "PNG": "image/png",
    "WEBP": "image/webp",
}

# 附件文件名后缀白名单，孤立文件清理只处理这些由服务端生成的文件。
ATTACHMENT_FILE_SUFFIXES = (".audio", ".image", ".thumbnail.webp", ".pending")
# 孤立附件清理的宽限期和最小间隔：正在上传、尚未提交的文件不会被误删。
ATTACHMENT_ORPHAN_MIN_AGE = timedelta(hours=1)
ATTACHMENT_ORPHAN_CLEANUP_INTERVAL_SECONDS = 60 * 60
_last_attachment_orphan_cleanup: float | None = None


def _new_attachment_token() -> str:
    """每次上传附件使用的独立标识，避免覆盖仍被数据库引用的文件。"""

    return uuid4().hex


def _write_attachment_file(final_path: Path, content: bytes) -> None:
    """先写同目录临时文件再改名，读取方不会看到写了一半的附件。"""

    pending_path = final_path.with_name(f"{final_path.name}.pending")
    try:
        pending_path.write_bytes(content)
        pending_path.replace(final_path)
    except BaseException:
        pending_path.unlink(missing_ok=True)
        raise


def _discard_attachment_files(paths: list[Path]) -> None:
    """撤销本次上传新增的文件；清理失败留给定期孤立文件清理。"""

    for path in paths:
        for candidate in (path, path.with_name(f"{path.name}.pending")):
            try:
                candidate.unlink(missing_ok=True)
            except OSError:
                logger.warning("清理未提交的附件文件失败：%s", candidate.name)


def _remove_replaced_attachment_files(
    directory: Path,
    previous_names: list[str | None],
    current_names: set[str],
) -> None:
    """数据库提交成功后删除被替换的旧附件，失败只记日志。"""

    for name in previous_names:
        # 只删除服务端生成的纯文件名，防止异常数据指向目录外。
        if not name or name in current_names or name != Path(name).name:
            continue
        try:
            (directory / name).unlink(missing_ok=True)
        except OSError:
            logger.warning("删除被替换的附件文件失败：%s", name)


def purge_orphan_attachment_files(
    session: Session,
    audio_directory: Path,
    image_directory: Path,
    min_age: timedelta = ATTACHMENT_ORPHAN_MIN_AGE,
) -> int:
    """删除没有任何条目引用、且超过宽限期的附件和临时文件。"""

    referenced: set[str] = set()
    rows = session.execute(
        select(
            Memo.audio_storage_name,
            Memo.image_storage_name,
            Memo.image_thumbnail_storage_name,
        )
    )
    for row in rows:
        referenced.update(name for name in row if name)
    # 多图条目里非封面的图片只记录在图片表里。
    for row in session.execute(
        select(MemoImage.storage_name, MemoImage.thumbnail_storage_name)
    ):
        referenced.update(name for name in row if name)
    cutoff = time.time() - min_age.total_seconds()

    removed = 0
    for directory in {audio_directory, image_directory}:
        if not directory.is_dir():
            continue
        for path in directory.iterdir():
            if path.name in referenced or not path.name.endswith(
                ATTACHMENT_FILE_SUFFIXES
            ):
                continue
            try:
                if not path.is_file() or path.is_symlink():
                    continue
                if path.stat().st_mtime >= cutoff:
                    continue
                path.unlink()
            except FileNotFoundError:
                continue
            except OSError:
                logger.warning("清理孤立附件文件失败：%s", path.name)
                continue
            removed += 1
    return removed


def run_attachment_orphan_cleanup(
    database_url: str,
    settings: Settings,
    *,
    force: bool = False,
) -> int:
    """打开独立会话清理孤立附件，默认最多每小时执行一次。"""

    global _last_attachment_orphan_cleanup

    now = time.monotonic()
    if (
        not force
        and _last_attachment_orphan_cleanup is not None
        and now - _last_attachment_orphan_cleanup
        < ATTACHMENT_ORPHAN_CLEANUP_INTERVAL_SECONDS
    ):
        return 0
    _last_attachment_orphan_cleanup = now

    from app.database import Database

    database = Database(database_url)
    try:
        with database.session_factory() as session:
            return purge_orphan_attachment_files(
                session,
                settings.audio_directory,
                settings.image_directory,
            )
    finally:
        database.dispose()


def attach_audio(
    session: Session,
    user_id: str,
    memo_id: str,
    expected_version: int,
    content: bytes,
    mime_type: str,
    duration_ms: int | None,
    audio_directory: Path,
) -> Memo:
    """校验并保存录音文件，再更新条目的音频元数据。"""

    memo = service.get_memo(session, user_id, memo_id)
    if memo.type != MemoType.IDEA:
        raise service.MemoTypeError("当前仅支持为灵感添加语音")
    if memo.version != expected_version:
        raise service.MemoVersionConflictError(memo)
    normalized_mime_type = mime_type.split(";", maxsplit=1)[0].strip().lower()
    if normalized_mime_type not in ALLOWED_AUDIO_TYPES:
        raise service.AudioValidationError("不支持的音频格式")
    if not content:
        raise service.AudioValidationError("录音内容不能为空")
    if len(content) > MAX_AUDIO_BYTES:
        raise service.AudioValidationError("录音不能超过 20 MB")
    if duration_ms is not None and not 0 <= duration_ms <= 60 * 60 * 1000:
        raise service.AudioValidationError("录音时长超出允许范围")

    audio_directory.mkdir(parents=True, exist_ok=True)
    # 每次上传使用独立文件名，不覆盖当前附件；数据库提交成功后才切换引用，
    # 提交失败或版本冲突时原附件保持可用。文件名完全由服务端生成。
    storage_name = f"{memo.id}.{_new_attachment_token()}.audio"
    previous_storage_name = memo.audio_storage_name
    new_files = [audio_directory / storage_name]

    try:
        _write_attachment_file(new_files[0], content)
        now = datetime.now(UTC)
        memo.audio_storage_name = storage_name
        memo.audio_mime_type = normalized_mime_type
        memo.audio_size_bytes = len(content)
        memo.audio_duration_ms = duration_ms
        # 会议记录会先保存转写，上传音频时不能被占位正文覆盖。
        memo.transcript = memo.transcript or (
            memo.body if memo.body.strip() not in {"语音记录", "会议记录"} else None
        )
        memo.transcript_status = "manual" if memo.transcript else "not_requested"
        service._bump_memo_version_or_conflict(session, user_id, memo.id, expected_version, now)
        session.commit()
    except BaseException as error:
        _discard_attachment_files(new_files)
        if not isinstance(error, service.MemoVersionConflictError):
            session.rollback()
        raise
    _remove_replaced_attachment_files(
        audio_directory, [previous_storage_name], {storage_name}
    )
    session.refresh(memo)
    return memo


def get_audio_path(
    session: Session,
    user_id: str,
    memo_id: str,
    audio_directory: Path,
) -> tuple[Memo, Path]:
    """解析当前用户条目的录音文件。"""

    memo = service.get_memo(session, user_id, memo_id)
    if memo.audio_storage_name is None:
        raise service.MemoNotFoundError
    audio_path = audio_directory / memo.audio_storage_name
    if not audio_path.is_file():
        raise service.MemoNotFoundError
    return memo, audio_path


def audio_download_filename(memo: Memo) -> str:
    """生成带真实容器扩展名的下载文件名，不暴露用户原始文件名。"""

    extension = AUDIO_FILE_EXTENSIONS.get(memo.audio_mime_type or "", "audio")
    return f"memoisle-{memo.id}.{extension}"


def decode_image(content: bytes, declared_mime_type: str) -> Image.Image:
    """校验真实图片格式并解码。

    记账图片识别只读这一张图，不把原图写入图片目录。
    """

    return _decode_image(content, declared_mime_type)


def _decode_image(content: bytes, declared_mime_type: str) -> Image.Image:
    """校验真实图片格式并解码，防止只依赖 Content-Type 的伪图片。"""

    normalized_mime_type = declared_mime_type.split(";", maxsplit=1)[0].strip().lower()
    # 浏览器偶发会把 JPEG 声明成 image/jpg，服务端统一保存标准 MIME。
    if normalized_mime_type == "image/jpg":
        normalized_mime_type = "image/jpeg"
    if normalized_mime_type not in ALLOWED_IMAGE_TYPES:
        raise service.ImageValidationError("不支持的图片格式")
    if not content:
        raise service.ImageValidationError("图片内容不能为空")
    if len(content) > MAX_IMAGE_BYTES:
        raise service.ImageValidationError("图片不能超过 20 MB")

    try:
        image = Image.open(io.BytesIO(content))
        actual_mime_type = PIL_IMAGE_MIME_TYPES.get(image.format or "")
        if actual_mime_type != normalized_mime_type:
            raise service.ImageValidationError("图片内容与声明格式不一致")
        if (
            image.width <= 0
            or image.height <= 0
            or image.width > MAX_IMAGE_DIMENSION
            or image.height > MAX_IMAGE_DIMENSION
            or image.width * image.height > MAX_IMAGE_PIXELS
        ):
            raise service.ImageValidationError("图片尺寸超出允许范围")
        # 强制解码当前帧，能发现被截断的图片数据。
        image.load()
        return image
    except service.ImageValidationError:
        raise
    except Exception as error:
        raise service.ImageValidationError("图片文件无效或已损坏") from error


def _build_image_thumbnail(image: Image.Image) -> bytes:
    """生成最大边 1280 像素的 WebP 缩略图。"""

    thumbnail = ImageOps.exif_transpose(image).copy()
    # WebP 统一使用 RGB/RGBA，避免调色板、CMYK 等模式保存失败。
    if thumbnail.mode not in {"RGB", "RGBA"}:
        thumbnail = thumbnail.convert("RGBA")
    thumbnail.thumbnail(
        (MAX_THUMBNAIL_DIMENSION, MAX_THUMBNAIL_DIMENSION),
        Image.Resampling.LANCZOS,
    )
    buffer = io.BytesIO()
    thumbnail.save(buffer, format="WEBP", quality=85)
    return buffer.getvalue()


@dataclass(frozen=True, slots=True)
class PreparedImage:
    """解码校验后的图片信息，像素数据已释放，只保留入库需要的结果。"""

    mime_type: str
    width: int
    height: int
    sha256: str
    thumbnail_bytes: bytes


def prepare_image_upload(content: bytes, mime_type: str) -> PreparedImage:
    """解码校验图片并生成缩略图，不接触数据库，可放到工作线程执行。"""

    normalized_mime_type = mime_type.split(";", maxsplit=1)[0].strip().lower()
    if normalized_mime_type == "image/jpg":
        normalized_mime_type = "image/jpeg"
    image = _decode_image(content, normalized_mime_type)
    try:
        thumbnail_content = _build_image_thumbnail(image)
        return PreparedImage(
            mime_type=normalized_mime_type,
            width=image.width,
            height=image.height,
            sha256=hashlib.sha256(content).hexdigest(),
            thumbnail_bytes=thumbnail_content,
        )
    finally:
        # 解码后的像素可能有几百 MB，用完马上释放，不等垃圾回收。
        image.close()


def check_image_upload_target(
    session: Session, user_id: str, memo_id: str, expected_version: int
) -> Memo:
    """在解码图片前确认条目存在、是图片收藏且版本一致。"""

    memo = service.get_memo(session, user_id, memo_id)
    if memo.type != MemoType.IMAGE:
        raise service.MemoTypeError("当前仅支持为图片收藏上传图片")
    if memo.version != expected_version:
        raise service.MemoVersionConflictError(memo)
    return memo


def attach_image(
    session: Session,
    user_id: str,
    memo_id: str,
    expected_version: int,
    content: bytes,
    mime_type: str,
    image_directory: Path,
    prepared: PreparedImage | None = None,
) -> Memo:
    """校验并保存图片，再更新条目的图片元数据。

    ``prepared`` 是事先在工作线程里用 ``prepare_image_upload`` 处理好的结果，
    传入时不再重复解码；不传时在当前线程完成解码和缩略图。
    """

    memo = check_image_upload_target(session, user_id, memo_id, expected_version)
    if prepared is None:
        prepared = prepare_image_upload(content, mime_type)
    thumbnail_content = prepared.thumbnail_bytes

    image_directory.mkdir(parents=True, exist_ok=True)
    # 原图和缩略图共用一个上传标识，一起创建、一起清理。每次上传都是新文件名，
    # 两个文件都写完后才在同一事务里切换引用，提交失败时旧图仍然完整可读。
    token = _new_attachment_token()
    storage_name = f"{memo.id}.{token}.image"
    thumbnail_storage_name = f"{memo.id}.{token}.thumbnail.webp"
    # 旧接口的语义是「替换图片」：多图条目里只替换封面，其余图片不动。
    cover = cover_of(ensure_image_rows(session, memo))
    previous_names = (
        [cover.storage_name, cover.thumbnail_storage_name]
        if cover is not None
        else [memo.image_storage_name, memo.image_thumbnail_storage_name]
    )
    new_files = [
        image_directory / storage_name,
        image_directory / thumbnail_storage_name,
    ]
    try:
        _write_attachment_file(new_files[0], content)
        _write_attachment_file(new_files[1], thumbnail_content)
        _apply_image_upload(
            session,
            user_id,
            memo,
            len(content),
            prepared,
            storage_name,
            thumbnail_storage_name,
        )
        service._bump_memo_version_or_conflict(
            session, user_id, memo.id, expected_version, datetime.now(UTC)
        )
        session.commit()
    except BaseException as error:
        _discard_attachment_files(new_files)
        if not isinstance(error, service.MemoVersionConflictError):
            session.rollback()
        raise
    _remove_replaced_attachment_files(
        image_directory, previous_names, {storage_name, thumbnail_storage_name}
    )
    session.refresh(memo)
    return memo


def _apply_image_upload(
    session: Session,
    user_id: str,
    memo: Memo,
    size_bytes: int,
    prepared: PreparedImage,
    storage_name: str,
    thumbnail_storage_name: str,
) -> None:
    """把新上传图片写成封面图（没有图片时新建一行），并镜像到条目字段，不提交。"""

    images = ensure_image_rows(session, memo)
    cover = cover_of(images)
    if cover is None:
        cover = new_image_row(memo, 0)
        cover.is_cover = True
        memo.images.append(cover)
    fill_image_row(
        cover,
        size_bytes=size_bytes,
        mime_type=prepared.mime_type,
        width=prepared.width,
        height=prepared.height,
        sha256=prepared.sha256,
        storage_name=storage_name,
        thumbnail_storage_name=thumbnail_storage_name,
    )
    # 同一张图已经识别过时直接沿用结果，不再重复调用 OCR / 视觉模型。
    reuse_known_ocr(session, user_id, cover)
    mirror_cover(memo)
    # 新图不能沿用旧图的模型判断，手动分类仍然保留。
    _clear_image_classification(memo)


def _clear_image_classification(memo: Memo) -> None:
    """图片变了，模型判断不再可靠；手动分类仍然保留。"""

    memo.resource_ai_classified_at = None
    memo.resource_ai_assessment = None
    if memo.resource_category_source not in {"manual", "user_rule"}:
        memo.resource_category = None
        memo.resource_category_label = None
        memo.resource_categories = []
        memo.resource_category_source = None
        memo.resource_category_status = "none"
        memo.resource_category_confidence = None
    memo.resource_ai_confirmation = None
    memo.resource_ai_confirmation_pending = False


def append_memo_image(
    session: Session,
    user_id: str,
    memo_id: str,
    expected_version: int,
    content: bytes,
    mime_type: str,
    image_directory: Path,
    prepared: PreparedImage | None = None,
) -> tuple[Memo, MemoImage]:
    """给图片收藏追加一张图片；没有图片时这张成为封面。

    ``prepared`` 的含义同 ``attach_image``。
    """

    memo = check_image_upload_target(session, user_id, memo_id, expected_version)
    images = ensure_image_rows(session, memo)
    if len(images) >= MAX_IMAGES_PER_MEMO:
        raise service.ImageValidationError(f"一条收藏最多 {MAX_IMAGES_PER_MEMO} 张图片")
    if prepared is None:
        prepared = prepare_image_upload(content, mime_type)
    thumbnail_content = prepared.thumbnail_bytes
    image_directory.mkdir(parents=True, exist_ok=True)
    token = _new_attachment_token()
    storage_name = f"{memo.id}.{token}.image"
    thumbnail_storage_name = f"{memo.id}.{token}.thumbnail.webp"
    new_files = [
        image_directory / storage_name,
        image_directory / thumbnail_storage_name,
    ]
    try:
        _write_attachment_file(new_files[0], content)
        _write_attachment_file(new_files[1], thumbnail_content)
        row = new_image_row(memo, len(images))
        row.is_cover = not images
        fill_image_row(
            row,
            size_bytes=len(content),
            mime_type=prepared.mime_type,
            width=prepared.width,
            height=prepared.height,
            sha256=prepared.sha256,
            storage_name=storage_name,
            thumbnail_storage_name=thumbnail_storage_name,
        )
        memo.images.append(row)
        reuse_known_ocr(session, user_id, row)
        mirror_cover(memo)
        if row.is_cover:
            _clear_image_classification(memo)
        service._bump_memo_version_or_conflict(
            session, user_id, memo.id, expected_version, datetime.now(UTC)
        )
        session.commit()
    except BaseException as error:
        _discard_attachment_files(new_files)
        if not isinstance(error, service.MemoVersionConflictError):
            session.rollback()
        raise
    session.refresh(memo)
    return memo, row


def delete_memo_image(
    session: Session,
    user_id: str,
    memo_id: str,
    image_id: str,
    expected_version: int,
    image_directory: Path,
) -> Memo:
    """删除一张图片；删掉封面时下一张顶上，全部删完时条目的图片字段清空。"""

    memo = service.get_memo(session, user_id, memo_id)
    if memo.version != expected_version:
        raise service.MemoVersionConflictError(memo)
    ensure_image_rows(session, memo)
    row = find_image(memo, image_id)
    was_cover = row.is_cover
    names = image_file_names([row])
    memo.images.remove(row)
    mirror_cover(memo)
    if was_cover:
        _clear_image_classification(memo)
    try:
        service._bump_memo_version_or_conflict(
            session, user_id, memo.id, expected_version, datetime.now(UTC)
        )
        session.commit()
    except service.MemoVersionConflictError:
        raise
    except BaseException:
        session.rollback()
        raise
    _remove_replaced_attachment_files(image_directory, names, set())
    session.refresh(memo)
    return memo


def reorder_memo_images(
    session: Session,
    user_id: str,
    memo_id: str,
    expected_version: int,
    order: list[str] | None,
    cover_id: str | None,
) -> Memo:
    """调整图片顺序或封面。"""

    memo = service.get_memo(session, user_id, memo_id)
    if memo.version != expected_version:
        raise service.MemoVersionConflictError(memo)
    images = ensure_image_rows(session, memo)
    previous_cover = cover_of(images)
    apply_order(memo, order, cover_id)
    if cover_of(ordered_images(memo)) is not previous_cover:
        _clear_image_classification(memo)
    service._bump_memo_version_or_conflict(
        session, user_id, memo.id, expected_version, datetime.now(UTC)
    )
    session.commit()
    session.refresh(memo)
    return memo


# 上传图片的响应头：同账号已有相同内容的图片时，值为那条图片收藏的 ID。
IMAGE_DUPLICATE_HEADER = "X-MemoIsle-Duplicate-Of"


def find_image_duplicate(session: Session, user_id: str, memo: Memo) -> Memo | None:
    """找出同一账号里内容完全相同（同 SHA-256）的另一条图片收藏。

    优先返回已识别的那条，便于复用 OCR 结果；回收站里的条目不算。
    """

    if not memo.image_hash:
        return None
    return session.scalar(
        select(Memo)
        .where(
            Memo.user_id == user_id,
            Memo.id != memo.id,
            Memo.type == MemoType.IMAGE,
            Memo.status != MemoStatus.TRASHED,
            Memo.image_hash == memo.image_hash,
        )
        .order_by(
            (Memo.image_ocr_status == "ready").desc(),
            Memo.created_at.asc(),
        )
        .limit(1)
    )


def get_image_path(
    session: Session,
    user_id: str,
    memo_id: str,
    image_directory: Path,
    thumbnail: bool = False,
) -> tuple[Memo, Path]:
    """解析当前用户图片收藏的原图或缩略图。"""

    memo = service.get_memo(session, user_id, memo_id)
    if memo.type != MemoType.IMAGE:
        raise service.MemoTypeError("当前条目不是图片收藏")
    storage_name = (
        memo.image_thumbnail_storage_name
        if thumbnail
        else memo.image_storage_name
    )
    if storage_name is None or storage_name != Path(storage_name).name:
        raise service.MemoNotFoundError
    image_path = image_directory / storage_name
    if not image_path.is_file():
        raise service.MemoNotFoundError
    return memo, image_path
