"""条目的增删改查、回收站、增量同步、录音/图片附件、会议摘要与 TTS。"""

from __future__ import annotations

from datetime import UTC, date, datetime, time, timedelta
from typing import Annotated
from uuid import UUID

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Header,
    HTTPException,
    Query,
    Request,
    Response,
    status,
)
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.category_service import (
    CategoryCodeNotFoundError,
    category_code_exists,
    category_label,
)
from app.config import Settings, normalize_image_ocr_provider
from app.image_ocr_service import (
    mark_image_ocr_pending,
    process_image_ocr_in_background,
    recognize_image_ocr,
)
from app.meeting_service import (
    MeetingSummaryNotConfiguredError,
    MeetingSummaryUnavailableError,
    summarize_meeting,
)
from app.memo_deletion_service import sync_change_page, sync_change_seq_page
from app.memo_image_service import (
    MemoImageError,
    MemoImageNotFoundError,
    resolve_image_file,
)
from app.memo_search import build_search_match
from app.models import Memo, MemoDeletion
from app.resource_service import (
    enrich_resource_in_background,
)
from app.routes.deps import SessionDependency, SettingsDependency, UserDependency
from app.schemas import (
    AuthActionResponse,
    LinkHealthStatus,
    MeetingSummaryRequest,
    MeetingSummaryResponse,
    MemoCountsResponse,
    MemoCreate,
    MemoImageOrderUpdate,
    MemoListResponse,
    MemoRead,
    MemoSearchMatch,
    MemoSort,
    MemoStatus,
    MemoType,
    MemoUpdate,
    ResourceKind,
    ResourceReadingStatus,
    SpeechTtsRequest,
    SyncResponse,
)
from app.service import (
    IMAGE_DUPLICATE_HEADER,
    MAX_AUDIO_BYTES,
    MAX_IMAGE_BYTES,
    AudioValidationError,
    ImageValidationError,
    MemoNotFoundError,
    MemoNotTrashedError,
    MemoTypeError,
    MemoVersionConflictError,
    PreparedImage,
    ResourceDuplicateError,
    WordDuplicateError,
    append_memo_image,
    attach_audio,
    attach_image,
    audio_download_filename,
    check_image_upload_target,
    count_memos,
    count_memos_by_type,
    create_memo,
    delete_memo_image,
    empty_trash,
    find_image_duplicate,
    get_audio_path,
    get_image_path,
    get_memo,
    is_trash_expired,
    list_memos,
    move_memo_to_trash,
    permanently_delete_memo,
    prepare_image_upload,
    purge_expired_trash,
    reorder_memo_images,
    restore_all_trash,
    restore_memo,
    split_search_tokens,
    update_memo,
)
from app.speech_service import (
    SpeechServiceUnavailableError,
    SpeechTextTooLongError,
    synthesize_speech,
)
from app.upload_limits import read_body_limited, run_image_job
from app.word_service import (
    enrich_word_in_background,
)

router = APIRouter()


@router.post(
    "/memos",
    response_model=MemoRead,
    status_code=status.HTTP_201_CREATED,
    tags=["memos"],
)
def create_memo_route(
    payload: MemoCreate,
    background_tasks: BackgroundTasks,
    session: SessionDependency,
    user_id: UserDependency,
    settings: SettingsDependency,
) -> MemoRead:
    """创建或返回同一客户端标识对应的条目。"""

    if (
        session.scalar(
            select(MemoDeletion.memo_id).where(
                MemoDeletion.user_id == user_id,
                MemoDeletion.client_id == str(payload.client_id),
            )
        )
        is not None
    ):
        raise HTTPException(
            status_code=410,
            detail="该条目已永久删除，请使用新的收藏标识",
        )
    try:
        memo = create_memo(session, user_id, payload)
    except WordDuplicateError as error:
        current = MemoRead.model_validate(error.current)
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "message": str(error),
                "code": "duplicate_lemma",
                "current": current.model_dump(mode="json"),
            },
        ) from error
    except ResourceDuplicateError as error:
        current = MemoRead.model_validate(error.current)
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "message": str(error),
                "code": "duplicate_resource",
                "current": current.model_dump(mode="json"),
            },
        ) from error
    if (
        memo.type == MemoType.RESOURCE
        and settings.resource_enrichment_enabled
        and memo.resource_metadata_status in {"pending", "failed"}
    ):
        background_tasks.add_task(
            enrich_resource_in_background,
            settings.database_url,
            user_id,
            memo.id,
            settings,
        )
    if memo.type == MemoType.WORD and settings.word_dictionary_enabled:
        background_tasks.add_task(
            enrich_word_in_background,
            settings.database_url,
            user_id,
            memo.id,
            settings,
        )
    return MemoRead.model_validate(memo)


@router.get("/memos", response_model=MemoListResponse, tags=["memos"])
def list_memos_route(
    session: SessionDependency,
    user_id: UserDependency,
    settings: SettingsDependency,
    memo_type: Annotated[MemoType | None, Query(alias="type")] = None,
    query_text: Annotated[str | None, Query(alias="q", max_length=200)] = None,
    resource_category: Annotated[
        str | None,
        Query(alias="category", max_length=50),
    ] = None,
    resource_kind: Annotated[
        ResourceKind | None,
        Query(alias="resource_kind"),
    ] = None,
    resource_reading_status: Annotated[
        ResourceReadingStatus | None,
        Query(alias="reading_status"),
    ] = None,
    link_health_status: Annotated[
        LinkHealthStatus | None,
        Query(alias="health"),
    ] = None,
    tag: Annotated[str | None, Query(max_length=100)] = None,
    collection: Annotated[str | None, Query(max_length=100)] = None,
    starred: Annotated[bool | None, Query()] = None,
    memo_status: Annotated[MemoStatus | None, Query(alias="status")] = None,
    created_from: Annotated[date | None, Query()] = None,
    created_to: Annotated[date | None, Query()] = None,
    sort: Annotated[MemoSort, Query()] = MemoSort.UPDATED_DESC,
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> MemoListResponse:
    """按类型及关键词读取当前用户条目。"""

    if memo_status == MemoStatus.TRASHED:
        purge_expired_trash(
            session,
            settings.audio_directory,
            settings.image_directory,
            settings.trash_retention_days,
            user_id=user_id,
        )
    normalized_health_status = (
        link_health_status.value if link_health_status is not None else None
    )
    normalized_created_from = (
        datetime.combine(created_from, time.min, tzinfo=UTC)
        if created_from is not None
        else None
    )
    normalized_created_to = (
        datetime.combine(created_to, time.min, tzinfo=UTC) + timedelta(days=1)
        if created_to is not None
        else None
    )
    items = list_memos(
        session,
        user_id,
        memo_type=memo_type,
        query_text=query_text,
        resource_category=resource_category,
        resource_kind=resource_kind,
        resource_reading_status=resource_reading_status,
        link_health_status=normalized_health_status,
        tag=tag,
        collection=collection,
        starred=starred,
        memo_status=memo_status,
        created_from=normalized_created_from,
        created_to=normalized_created_to,
        sort=sort,
        limit=limit,
        offset=offset,
    )
    total_count = count_memos(
        session,
        user_id,
        memo_type=memo_type,
        query_text=query_text,
        resource_category=resource_category,
        resource_kind=resource_kind,
        resource_reading_status=resource_reading_status,
        link_health_status=normalized_health_status,
        tag=tag,
        collection=collection,
        starred=starred,
        memo_status=memo_status,
        created_from=normalized_created_from,
        created_to=normalized_created_to,
    )
    search_tokens = split_search_tokens(query_text) if query_text else []
    return MemoListResponse(
        items=[_with_search_match(item, search_tokens) for item in items],
        total_count=total_count,
    )


def _with_search_match(memo: Memo, tokens: list[str]) -> MemoRead:
    """带关键词查询时附上命中来源和上下文片段，供客户端高亮。"""

    read = MemoRead.model_validate(memo)
    if not tokens:
        return read
    match = build_search_match(memo, tokens)
    if match is None:
        return read
    return read.model_copy(
        update={"search_match": MemoSearchMatch.model_validate(match)},
    )


@router.get("/memos/counts", response_model=MemoCountsResponse, tags=["memos"])
def count_memos_route(
    session: SessionDependency,
    user_id: UserDependency,
) -> MemoCountsResponse:
    """返回当前用户未删除内容的类型数量。"""

    counts = count_memos_by_type(session, user_id)
    return MemoCountsResponse(
        total_count=sum(counts.values()),
        word_count=counts[MemoType.WORD],
        resource_count=counts[MemoType.RESOURCE],
        idea_count=counts[MemoType.IDEA],
        image_count=counts[MemoType.IMAGE],
        inbox_count=count_memos(session, user_id, memo_status=MemoStatus.INBOX),
    )


@router.delete(
    "/memos/trash",
    tags=["memos"],
)
def empty_trash_route(
    session: SessionDependency,
    user_id: UserDependency,
    settings: SettingsDependency,
) -> dict[str, int]:
    """清空当前用户的回收站，返回永久删除的条目数。"""

    deleted = empty_trash(
        session,
        user_id,
        settings.audio_directory,
        settings.image_directory,
    )
    return {"deleted_count": deleted}


@router.post("/memos/trash/restore", tags=["memos"])
def restore_all_trash_route(
    session: SessionDependency,
    user_id: UserDependency,
    settings: SettingsDependency,
) -> dict[str, int]:
    """还原当前账号的全部回收站条目，遵循已有保留期限。"""

    purge_expired_trash(
        session,
        settings.audio_directory,
        settings.image_directory,
        settings.trash_retention_days,
        user_id=user_id,
    )
    return {"restored_count": restore_all_trash(session, user_id)}


@router.get("/memos/{memo_id}", response_model=MemoRead, tags=["memos"])
def get_memo_route(
    memo_id: UUID,
    session: SessionDependency,
    user_id: UserDependency,
    settings: SettingsDependency,
) -> MemoRead:
    """读取一条内容。"""

    try:
        memo = get_memo(session, user_id, str(memo_id))
    except MemoNotFoundError as error:
        raise HTTPException(status_code=404, detail="条目不存在") from error
    if is_trash_expired(memo, settings.trash_retention_days):
        permanently_delete_memo(
            session,
            user_id,
            memo.id,
            memo.version,
            settings.audio_directory,
            settings.image_directory,
        )
        raise HTTPException(status_code=404, detail="条目不存在")
    return MemoRead.model_validate(memo)


@router.patch("/memos/{memo_id}", response_model=MemoRead, tags=["memos"])
def update_memo_route(
    memo_id: UUID,
    payload: MemoUpdate,
    background_tasks: BackgroundTasks,
    session: SessionDependency,
    user_id: UserDependency,
    settings: SettingsDependency,
) -> MemoRead:
    """更新条目并检测跨设备版本冲突。"""

    category_codes = payload.resource_categories
    if category_codes is None and payload.resource_category is not None:
        category_codes = [payload.resource_category]
    if category_codes:
        try:
            for code in category_codes:
                if not category_code_exists(session, user_id, code):
                    raise CategoryCodeNotFoundError("分类不存在或已停用")
        except CategoryCodeNotFoundError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error
    try:
        memo = update_memo(session, user_id, str(memo_id), payload)
    except MemoNotFoundError as error:
        raise HTTPException(status_code=404, detail="条目不存在") from error
    except MemoTypeError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except WordDuplicateError as error:
        current = MemoRead.model_validate(error.current)
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "message": str(error),
                "code": "duplicate_lemma",
                "current": current.model_dump(mode="json"),
            },
        ) from error
    except MemoVersionConflictError as error:
        current = MemoRead.model_validate(error.current)
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"message": str(error), "current": current.model_dump(mode="json")},
        ) from error
    if (
        memo.type == MemoType.RESOURCE
        and settings.resource_enrichment_enabled
        and memo.resource_metadata_status in {"pending", "failed"}
    ):
        background_tasks.add_task(
            enrich_resource_in_background,
            settings.database_url,
            user_id,
            memo.id,
            settings,
        )
    if "resource_category" in payload.model_fields_set:
        memo.resource_category_label = (
            category_label(session, user_id, payload.resource_category)
            if payload.resource_category is not None
            else None
        )
        session.commit()
        session.refresh(memo)
    return MemoRead.model_validate(memo)


@router.delete("/memos/{memo_id}", response_model=MemoRead, tags=["memos"])
def trash_memo_route(
    memo_id: UUID,
    session: SessionDependency,
    user_id: UserDependency,
    expected_version: Annotated[int, Query(ge=1)],
) -> MemoRead:
    """把条目移入回收站。"""

    try:
        memo = move_memo_to_trash(
            session,
            user_id,
            str(memo_id),
            expected_version,
        )
    except MemoNotFoundError as error:
        raise HTTPException(status_code=404, detail="条目不存在") from error
    except MemoVersionConflictError as error:
        current = MemoRead.model_validate(error.current)
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"message": str(error), "current": current.model_dump(mode="json")},
        ) from error
    return MemoRead.model_validate(memo)


@router.post("/memos/{memo_id}/restore", response_model=MemoRead, tags=["memos"])
def restore_memo_route(
    memo_id: UUID,
    session: SessionDependency,
    user_id: UserDependency,
    settings: SettingsDependency,
    expected_version: Annotated[int, Query(ge=1)],
) -> MemoRead:
    """从回收站恢复条目。"""

    purge_expired_trash(
        session,
        settings.audio_directory,
        settings.image_directory,
        settings.trash_retention_days,
        user_id=user_id,
    )
    try:
        memo = restore_memo(
            session,
            user_id,
            str(memo_id),
            expected_version,
        )
    except MemoNotFoundError as error:
        raise HTTPException(status_code=404, detail="条目不存在") from error
    except MemoNotTrashedError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    except MemoVersionConflictError as error:
        current = MemoRead.model_validate(error.current)
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"message": str(error), "current": current.model_dump(mode="json")},
        ) from error
    return MemoRead.model_validate(memo)


@router.delete(
    "/memos/{memo_id}/permanent",
    response_model=AuthActionResponse,
    tags=["memos"],
)
def permanently_delete_memo_route(
    memo_id: UUID,
    session: SessionDependency,
    user_id: UserDependency,
    settings: SettingsDependency,
    expected_version: Annotated[int, Query(ge=1)],
) -> AuthActionResponse:
    """永久删除回收站中的条目，需要客户端二次确认后调用。"""

    purge_expired_trash(
        session,
        settings.audio_directory,
        settings.image_directory,
        settings.trash_retention_days,
        user_id=user_id,
    )
    try:
        permanently_delete_memo(
            session,
            user_id,
            str(memo_id),
            expected_version,
            settings.audio_directory,
            settings.image_directory,
        )
    except MemoNotFoundError as error:
        raise HTTPException(status_code=404, detail="条目不存在") from error
    except MemoNotTrashedError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    except MemoVersionConflictError as error:
        current = MemoRead.model_validate(error.current)
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"message": str(error), "current": current.model_dump(mode="json")},
        ) from error
    return AuthActionResponse(status="deleted")


@router.get("/sync/changes", response_model=SyncResponse, tags=["sync"])
def sync_changes_route(
    session: SessionDependency,
    user_id: UserDependency,
    settings: SettingsDependency,
    cursor: Annotated[datetime | None, Query()] = None,
    cursor_id: Annotated[UUID | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
    change_seq: Annotated[int | None, Query(ge=0)] = None,
    change_seq_id: Annotated[UUID | None, Query()] = None,
) -> SyncResponse:
    """返回增量同步数据。

    带 ``change_seq`` 时按变更序号分页（新客户端，首次传 0），不会遗漏提交
    较晚的写事务；否则沿用旧的更新时间游标，兼容旧客户端。
    """

    purge_expired_trash(
        session,
        settings.audio_directory,
        settings.image_directory,
        settings.trash_retention_days,
        user_id=user_id,
    )
    if change_seq is not None:
        return sync_change_seq_page(
            session,
            user_id,
            change_seq,
            str(change_seq_id) if change_seq_id else None,
            limit,
        )
    return sync_change_page(
        session,
        user_id,
        cursor,
        str(cursor_id) if cursor_id else None,
        limit,
    )


@router.post("/memos/{memo_id}/audio", response_model=MemoRead, tags=["audio"])
async def upload_memo_audio_route(
    memo_id: UUID,
    request: Request,
    session: SessionDependency,
    user_id: UserDependency,
    settings: SettingsDependency,
    expected_version: Annotated[int, Query(ge=1)],
    duration_ms: Annotated[int | None, Header(alias="X-Audio-Duration-Ms")] = None,
) -> MemoRead:
    """接收原始音频字节并关联到一条灵感。"""

    content_type = request.headers.get("content-type", "")
    content = await read_body_limited(request, MAX_AUDIO_BYTES, "录音不能超过 20 MB")
    try:
        # 写文件和提交事务放到工作线程，不阻塞事件循环；会话只在这一个线程里用。
        memo = await run_in_threadpool(
            attach_audio,
            session=session,
            user_id=user_id,
            memo_id=str(memo_id),
            expected_version=expected_version,
            content=content,
            mime_type=content_type,
            duration_ms=duration_ms,
            audio_directory=settings.audio_directory,
        )
    except MemoNotFoundError as error:
        raise HTTPException(status_code=404, detail="灵感不存在") from error
    except (MemoTypeError, AudioValidationError) as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except MemoVersionConflictError as error:
        current = MemoRead.model_validate(error.current)
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"message": str(error), "current": current.model_dump(mode="json")},
        ) from error
    return MemoRead.model_validate(memo)


@router.get("/memos/{memo_id}/audio", tags=["audio"])
def download_memo_audio_route(
    memo_id: UUID,
    session: SessionDependency,
    user_id: UserDependency,
    settings: SettingsDependency,
    inline: Annotated[bool, Query()] = False,
) -> FileResponse:
    """下载当前用户的一条录音；显式要求在线播放时返回 inline。"""

    try:
        memo, audio_path = get_audio_path(
            session,
            user_id,
            str(memo_id),
            settings.audio_directory,
        )
    except MemoNotFoundError as error:
        raise HTTPException(status_code=404, detail="录音不存在") from error
    return FileResponse(
        path=audio_path,
        media_type=memo.audio_mime_type or "application/octet-stream",
        # 默认按附件下载；客户端需要在线播放时可传 inline=true。
        filename=audio_download_filename(memo),
        content_disposition_type="inline" if inline else "attachment",
    )


@router.post("/memos/{memo_id}/image", response_model=MemoRead, tags=["image"])
async def upload_memo_image_route(
    memo_id: UUID,
    request: Request,
    response: Response,
    background_tasks: BackgroundTasks,
    session: SessionDependency,
    user_id: UserDependency,
    settings: SettingsDependency,
    expected_version: Annotated[int, Query(ge=1)],
) -> MemoRead:
    """接收原始图片字节并关联到一条图片收藏。"""

    content_type = request.headers.get("content-type", "")
    content = await read_body_limited(request, MAX_IMAGE_BYTES, "图片不能超过 20 MB")
    try:
        # 先确认条目可上传，不存在或版本冲突时不必再解码图片。
        await run_in_threadpool(
            _check_image_target_and_release,
            session,
            user_id,
            str(memo_id),
            expected_version,
        )
        # 解码和缩略图在受限的工作线程里做，同时只处理少量大图；这一步不碰会话。
        prepared = await run_image_job(prepare_image_upload, content, content_type)
        memo_read, stored_id, duplicate_id, ocr_queued = await run_in_threadpool(
            _store_uploaded_image,
            session,
            user_id,
            str(memo_id),
            expected_version,
            content,
            content_type,
            prepared,
            settings,
        )
    except MemoNotFoundError as error:
        raise HTTPException(status_code=404, detail="图片收藏不存在") from error
    except (MemoTypeError, ImageValidationError) as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except MemoVersionConflictError as error:
        current = await run_in_threadpool(MemoRead.model_validate, error.current)
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"message": str(error), "current": current.model_dump(mode="json")},
        ) from error
    if duplicate_id is not None:
        # 客户端据此提示「这张图片已经收藏过」，并可跳到已有条目。
        response.headers[IMAGE_DUPLICATE_HEADER] = duplicate_id
    if ocr_queued:
        background_tasks.add_task(
            process_image_ocr_in_background,
            settings.database_url,
            user_id,
            stored_id,
            settings,
        )
    return memo_read


def _check_image_target_and_release(
    session: Session, user_id: str, memo_id: str, expected_version: int
) -> None:
    """检查条目后结束只读事务，解码图片期间不占着数据库连接。"""

    check_image_upload_target(session, user_id, memo_id, expected_version)
    session.rollback()


def _store_uploaded_image(
    session: Session,
    user_id: str,
    memo_id: str,
    expected_version: int,
    content: bytes,
    content_type: str,
    prepared: PreparedImage,
    settings: Settings,
) -> tuple[MemoRead, str, str | None, bool]:
    """在同一个工作线程里保存图片、查重复并标记识别。

    返回响应体、条目 ID（数据库里的字符串形式）、重复图片 ID 和是否排队识别。
    """

    memo = attach_image(
        session=session,
        user_id=user_id,
        memo_id=memo_id,
        expected_version=expected_version,
        content=content,
        mime_type=content_type,
        image_directory=settings.image_directory,
        prepared=prepared,
    )
    duplicate = find_image_duplicate(session, user_id, memo)
    ocr_queued = (
        normalize_image_ocr_provider(settings.image_ocr_provider) != "none"
        # 已从相同图片复用了识别结果时不再排队识别。
        and memo.image_ocr_status != "ready"
    )
    if ocr_queued:
        # 图片落盘后再在后台识别；识别失败不影响图片本身已经保存。
        mark_image_ocr_pending(session, memo)
    return (
        MemoRead.model_validate(memo),
        memo.id,
        duplicate.id if duplicate is not None else None,
        ocr_queued,
    )


@router.get("/memos/{memo_id}/image", tags=["image"])
def download_memo_image_route(
    memo_id: UUID,
    session: SessionDependency,
    user_id: UserDependency,
    settings: SettingsDependency,
) -> FileResponse:
    """查看当前用户图片收藏的原图。"""

    try:
        memo, image_path = get_image_path(
            session,
            user_id,
            str(memo_id),
            settings.image_directory,
        )
    except MemoNotFoundError as error:
        raise HTTPException(status_code=404, detail="图片不存在") from error
    except MemoTypeError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    return FileResponse(
        path=image_path,
        media_type=memo.image_mime_type or "application/octet-stream",
        filename=f"memoisle-{memo.id}.image",
        content_disposition_type="inline",
    )


@router.get("/memos/{memo_id}/image/thumbnail", tags=["image"])
def download_memo_image_thumbnail_route(
    memo_id: UUID,
    session: SessionDependency,
    user_id: UserDependency,
    settings: SettingsDependency,
) -> FileResponse:
    """查看当前用户图片收藏的缩略图。"""

    try:
        memo, image_path = get_image_path(
            session,
            user_id,
            str(memo_id),
            settings.image_directory,
            thumbnail=True,
        )
    except MemoNotFoundError as error:
        raise HTTPException(status_code=404, detail="缩略图不存在") from error
    except MemoTypeError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    return FileResponse(
        path=image_path,
        media_type="image/webp",
        filename=f"memoisle-{memo.id}.thumbnail.webp",
        content_disposition_type="inline",
    )


def _image_conflict(error: MemoVersionConflictError) -> HTTPException:
    current = MemoRead.model_validate(error.current)
    return HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail={"message": str(error), "current": current.model_dump(mode="json")},
    )


@router.post("/memos/{memo_id}/images", response_model=MemoRead, tags=["image"])
async def append_memo_image_route(
    memo_id: UUID,
    request: Request,
    response: Response,
    background_tasks: BackgroundTasks,
    session: SessionDependency,
    user_id: UserDependency,
    settings: SettingsDependency,
    expected_version: Annotated[int, Query(ge=1)],
) -> MemoRead:
    """给图片收藏追加一张图片（原始字节），每张单独识别文字。"""

    content_length = request.headers.get("content-length")
    if content_length is not None:
        try:
            declared_size = int(content_length)
        except ValueError as error:
            raise HTTPException(
                status_code=400, detail="Content-Length 无效",
            ) from error
        if declared_size > MAX_IMAGE_BYTES:
            raise HTTPException(status_code=413, detail="图片不能超过 20 MB")
    content = await request.body()
    try:
        memo, row = append_memo_image(
            session=session,
            user_id=user_id,
            memo_id=str(memo_id),
            expected_version=expected_version,
            content=content,
            mime_type=request.headers.get("content-type", ""),
            image_directory=settings.image_directory,
        )
    except MemoNotFoundError as error:
        raise HTTPException(status_code=404, detail="图片收藏不存在") from error
    except (MemoTypeError, ImageValidationError) as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except MemoVersionConflictError as error:
        raise _image_conflict(error) from error
    duplicate = find_image_duplicate(session, user_id, memo)
    if duplicate is not None and row.is_cover:
        response.headers[IMAGE_DUPLICATE_HEADER] = duplicate.id
    if (
        normalize_image_ocr_provider(settings.image_ocr_provider) != "none"
        and row.ocr_status != "ready"
    ):
        mark_image_ocr_pending(session, memo)
        background_tasks.add_task(
            process_image_ocr_in_background,
            settings.database_url,
            user_id,
            memo.id,
            settings,
        )
    return MemoRead.model_validate(memo)


@router.delete(
    "/memos/{memo_id}/images/{image_id}",
    response_model=MemoRead,
    tags=["image"],
)
def delete_memo_image_route(
    memo_id: UUID,
    image_id: UUID,
    session: SessionDependency,
    user_id: UserDependency,
    settings: SettingsDependency,
    expected_version: Annotated[int, Query(ge=1)],
) -> MemoRead:
    """删除一张图片；删掉封面时下一张自动成为封面。"""

    try:
        memo = delete_memo_image(
            session,
            user_id,
            str(memo_id),
            str(image_id),
            expected_version,
            settings.image_directory,
        )
    except (MemoNotFoundError, MemoImageNotFoundError) as error:
        raise HTTPException(status_code=404, detail="图片不存在") from error
    except MemoVersionConflictError as error:
        raise _image_conflict(error) from error
    return MemoRead.model_validate(memo)


@router.put("/memos/{memo_id}/images/order", response_model=MemoRead, tags=["image"])
def reorder_memo_images_route(
    memo_id: UUID,
    payload: MemoImageOrderUpdate,
    session: SessionDependency,
    user_id: UserDependency,
) -> MemoRead:
    """调整图片顺序或设置封面。"""

    try:
        memo = reorder_memo_images(
            session,
            user_id,
            str(memo_id),
            payload.expected_version,
            (
                [str(item) for item in payload.order]
                if payload.order is not None
                else None
            ),
            str(payload.cover_id) if payload.cover_id is not None else None,
        )
    except (MemoNotFoundError, MemoImageNotFoundError) as error:
        raise HTTPException(status_code=404, detail="图片不存在") from error
    except MemoImageError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except MemoVersionConflictError as error:
        raise _image_conflict(error) from error
    return MemoRead.model_validate(memo)


def _memo_image_file(
    session: SessionDependency,
    user_id: str,
    memo_id: UUID,
    image_id: UUID,
    image_directory,
    thumbnail: bool,
):
    try:
        memo = get_memo(session, user_id, str(memo_id))
        return resolve_image_file(
            memo, str(image_id), image_directory, thumbnail=thumbnail,
        )
    except (MemoNotFoundError, MemoImageNotFoundError) as error:
        raise HTTPException(status_code=404, detail="图片不存在") from error
    except MemoImageError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error


@router.get("/memos/{memo_id}/images/{image_id}", tags=["image"])
def download_memo_image_item_route(
    memo_id: UUID,
    image_id: UUID,
    session: SessionDependency,
    user_id: UserDependency,
    settings: SettingsDependency,
) -> FileResponse:
    """读取多图里某一张的原图。"""

    row, path = _memo_image_file(
        session, user_id, memo_id, image_id, settings.image_directory, False,
    )
    return FileResponse(
        path=path,
        media_type=row.mime_type or "application/octet-stream",
        filename=f"memoisle-{row.id}.image",
        content_disposition_type="inline",
    )


@router.get("/memos/{memo_id}/images/{image_id}/thumbnail", tags=["image"])
def download_memo_image_item_thumbnail_route(
    memo_id: UUID,
    image_id: UUID,
    session: SessionDependency,
    user_id: UserDependency,
    settings: SettingsDependency,
) -> FileResponse:
    """读取多图里某一张的缩略图。"""

    row, path = _memo_image_file(
        session, user_id, memo_id, image_id, settings.image_directory, True,
    )
    return FileResponse(
        path=path,
        media_type="image/webp",
        filename=f"memoisle-{row.id}.thumbnail.webp",
        content_disposition_type="inline",
    )


@router.post(
    "/memos/{memo_id}/images/{image_id}/ocr",
    response_model=MemoRead,
    tags=["image"],
)
def recognize_memo_image_item_ocr_route(
    memo_id: UUID,
    image_id: UUID,
    session: SessionDependency,
    user_id: UserDependency,
    settings: SettingsDependency,
) -> MemoRead:
    """重新识别多图里的某一张。"""

    if normalize_image_ocr_provider(settings.image_ocr_provider) == "none":
        raise HTTPException(
            status_code=503,
            detail="服务端未启用图片 OCR（MEMOISLE_IMAGE_OCR_PROVIDER）",
        )
    try:
        memo = recognize_image_ocr(
            session, user_id, str(memo_id), settings, image_id=str(image_id),
        )
    except MemoNotFoundError as error:
        raise HTTPException(status_code=404, detail="图片不存在") from error
    except MemoTypeError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    return MemoRead.model_validate(memo)


@router.post(
    "/memos/{memo_id}/image/ocr",
    response_model=MemoRead,
    tags=["image"],
)
def recognize_image_ocr_route(
    memo_id: UUID,
    session: SessionDependency,
    user_id: UserDependency,
    settings: SettingsDependency,
) -> MemoRead:
    """手动重试图片文字识别与自动标签。"""

    if normalize_image_ocr_provider(settings.image_ocr_provider) == "none":
        raise HTTPException(
            status_code=503,
            detail="服务端未启用图片 OCR（MEMOISLE_IMAGE_OCR_PROVIDER）",
        )
    try:
        memo = recognize_image_ocr(session, user_id, str(memo_id), settings)
    except MemoNotFoundError as error:
        raise HTTPException(status_code=404, detail="图片不存在") from error
    except MemoTypeError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    return MemoRead.model_validate(memo)


@router.post(
    "/meeting/summary",
    response_model=MeetingSummaryResponse,
    tags=["meeting"],
)
def summarize_meeting_route(
    payload: MeetingSummaryRequest,
    _user_id: UserDependency,
    settings: SettingsDependency,
) -> MeetingSummaryResponse:
    """根据会议转写生成结构化会议纪要。"""

    try:
        summary = summarize_meeting(
            transcript=payload.transcript,
            title=payload.title,
            settings=settings,
        )
    except MeetingSummaryNotConfiguredError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    except MeetingSummaryUnavailableError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error
    return MeetingSummaryResponse(summary=summary)


@router.post("/speech/tts", tags=["speech"])
def synthesize_speech_route(
    payload: SpeechTtsRequest,
    _user_id: UserDependency,
    settings: SettingsDependency,
) -> FileResponse:
    """使用可选的 sanoTTS 服务生成私有语音。"""

    try:
        audio_path = synthesize_speech(
            text=payload.text,
            settings=settings,
            voice=payload.voice,
        )
    except SpeechTextTooLongError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except SpeechServiceUnavailableError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    return FileResponse(
        path=audio_path,
        media_type="audio/wav",
        filename="memoisle-speech.wav",
        content_disposition_type="inline",
    )
