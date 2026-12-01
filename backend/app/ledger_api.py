"""记账接口：收支流水与月度汇总，明文保存，按账号隔离。"""

from __future__ import annotations

from datetime import date
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from fastapi.concurrency import run_in_threadpool
from sqlalchemy.orm import Session

from app.config import Settings
from app.dependencies import get_current_user_id, get_session, get_settings
from app.ledger_image import LedgerImageUnavailableError, recognize_ledger_image
from app.ledger_parser import LedgerParseError
from app.ledger_service import (
    DEFAULT_LIST_LIMIT,
    MAX_LIST_LIMIT,
    MAX_QUERY_LENGTH,
    LedgerEntryNotFoundError,
    LedgerLimitError,
    LedgerVersionConflictError,
    create_entry,
    create_entry_from_sentence,
    delete_entry,
    list_categories,
    list_entries,
    list_tags,
    normalize_tag_filter,
    summarize_daily,
    summarize_filtered,
    summarize_month,
    update_entry,
)
from app.schemas import (
    LEDGER_CATEGORY_MAX_LENGTH,
    LEDGER_MAX_DATE,
    LEDGER_MIN_DATE,
    LEDGER_MONTH_PATTERN,
    LEDGER_TAG_MAX_LENGTH,
    LedgerCategoryUsage,
    LedgerCurrencyTotal,
    LedgerDailyTotal,
    LedgerEntryCreate,
    LedgerEntryRead,
    LedgerEntryUpdate,
    LedgerImageDraft,
    LedgerKind,
    LedgerQuickCreate,
    LedgerQuickRead,
    LedgerSummary,
    LedgerTagUsage,
)
from app.service import MAX_IMAGE_BYTES, ImageValidationError

router = APIRouter(prefix="/ledger", tags=["ledger"])
SessionDependency = Annotated[Session, Depends(get_session)]
UserDependency = Annotated[str, Depends(get_current_user_id)]
SettingsDependency = Annotated[Settings, Depends(get_settings)]
MonthQuery = Annotated[str, Query(pattern=LEDGER_MONTH_PATTERN)]


def _not_found() -> HTTPException:
    return HTTPException(status_code=404, detail="这一笔记录不存在或已删除")


def _check_image_size(content_length: str | None, content: bytes) -> None:
    """Content-Length 或实际字节超过 20 MB 都拒绝，避免把大图读进识别流程。"""

    if content_length is not None:
        try:
            declared_size = int(content_length)
        except ValueError as error:
            raise HTTPException(
                status_code=400, detail="Content-Length 无效"
            ) from error
        if declared_size > MAX_IMAGE_BYTES:
            raise HTTPException(status_code=413, detail="图片不能超过 20 MB")
    if len(content) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="图片不能超过 20 MB")


def _conflict(error: LedgerVersionConflictError) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail={
            "message": str(error),
            "code": "version_conflict",
            "current": LedgerEntryRead.model_validate(error.current).model_dump(
                mode="json"
            ),
        },
    )


@router.get("/entries", response_model=list[LedgerEntryRead])
def list_entries_route(
    session: SessionDependency,
    user_id: UserDependency,
    month: Annotated[str | None, Query(pattern=LEDGER_MONTH_PATTERN)] = None,
    kind: LedgerKind | None = None,
    category: Annotated[
        str | None, Query(max_length=LEDGER_CATEGORY_MAX_LENGTH)
    ] = None,
    tag: Annotated[str | None, Query(max_length=LEDGER_TAG_MAX_LENGTH)] = None,
    q: Annotated[str | None, Query(max_length=MAX_QUERY_LENGTH)] = None,
    limit: Annotated[int, Query(ge=1, le=MAX_LIST_LIMIT)] = DEFAULT_LIST_LIMIT,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> list[LedgerEntryRead]:
    """按月份、方向、分类、标签和关键词筛选流水，最新的在前。

    关键词匹配分类、账户、备注（不区分大小写）；纯数字时也按金额精确匹配。
    """

    entries = list_entries(
        session,
        user_id,
        month=month,
        kind=kind,
        category=category,
        query=q,
        tag=tag,
        limit=limit,
        offset=offset,
    )
    return [LedgerEntryRead.model_validate(entry) for entry in entries]


@router.post(
    "/entries", response_model=LedgerEntryRead, status_code=status.HTTP_201_CREATED
)
def create_entry_route(
    payload: LedgerEntryCreate,
    session: SessionDependency,
    user_id: UserDependency,
) -> LedgerEntryRead:
    """新记一笔。"""

    try:
        entry = create_entry(session, user_id, payload)
    except LedgerLimitError as error:
        raise HTTPException(status_code=400, detail="记账记录数量已达上限") from error
    return LedgerEntryRead.model_validate(entry)


@router.post(
    "/quick", response_model=LedgerQuickRead, status_code=status.HTTP_201_CREATED
)
def quick_create_entry_route(
    payload: LedgerQuickCreate,
    session: SessionDependency,
    user_id: UserDependency,
    settings: SettingsDependency,
) -> LedgerQuickRead:
    """一句话记一笔，如“今天早饭花了10元”；识别不出时返回 422 和中文提示。

    配置了本地模型时优先用模型识别，``parsed_by`` 说明这次用的是模型还是规则。
    """

    try:
        entry, parsed_by = create_entry_from_sentence(
            session, user_id, payload, settings
        )
    except LedgerParseError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except LedgerLimitError as error:
        raise HTTPException(status_code=400, detail="记账记录数量已达上限") from error
    return LedgerQuickRead(
        **dict(LedgerEntryRead.model_validate(entry)), parsed_by=parsed_by
    )


@router.post("/image/recognize", response_model=LedgerImageDraft)
async def recognize_ledger_image_route(
    request: Request,
    session: SessionDependency,
    user_id: UserDependency,
    settings: SettingsDependency,
    today: date,
) -> LedgerImageDraft:
    """识别小票或支付截图，只返回草稿，不写入流水、不保存图片。

    ``today`` 是客户端本地日期。未配置本地视觉模型、文本模型且本地 OCR
    不可用时返回 503。
    """

    if not LEDGER_MIN_DATE <= today <= LEDGER_MAX_DATE:
        raise HTTPException(status_code=422, detail="日期超出可记录范围")
    content_type = request.headers.get("content-type", "")
    content_length = request.headers.get("content-length")
    # 声明的体积已经超限时不再把正文全部读进来。
    if content_length is not None:
        _check_image_size(content_length, b"")
    content = await request.body()
    _check_image_size(None, content)
    known = [(item.kind, item.category) for item in list_categories(session, user_id)]
    # 先结束只读事务再做识别，等待模型和 OCR 期间不占着数据库连接。
    session.rollback()
    try:
        entry, parsed_by = await run_in_threadpool(
            recognize_ledger_image,
            content,
            content_type,
            today,
            known,
            settings,
        )
    except ImageValidationError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except LedgerImageUnavailableError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    except LedgerParseError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    return LedgerImageDraft(**entry.model_dump(), parsed_by=parsed_by)


@router.put("/entries/{entry_id}", response_model=LedgerEntryRead)
def update_entry_route(
    entry_id: UUID,
    payload: LedgerEntryUpdate,
    session: SessionDependency,
    user_id: UserDependency,
) -> LedgerEntryRead:
    """带版本号修改一笔。"""

    try:
        entry = update_entry(session, user_id, str(entry_id), payload)
    except LedgerEntryNotFoundError as error:
        raise _not_found() from error
    except LedgerVersionConflictError as error:
        raise _conflict(error) from error
    return LedgerEntryRead.model_validate(entry)


@router.delete("/entries/{entry_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_entry_route(
    entry_id: UUID,
    session: SessionDependency,
    user_id: UserDependency,
    expected_version: Annotated[int, Query(ge=1)],
) -> Response:
    """带版本号永久删除一笔。"""

    try:
        delete_entry(session, user_id, str(entry_id), expected_version)
    except LedgerEntryNotFoundError as error:
        raise _not_found() from error
    except LedgerVersionConflictError as error:
        raise _conflict(error) from error
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/totals", response_model=list[LedgerCurrencyTotal])
def read_filtered_totals_route(
    session: SessionDependency,
    user_id: UserDependency,
    month: Annotated[str | None, Query(pattern=LEDGER_MONTH_PATTERN)] = None,
    kind: LedgerKind | None = None,
    category: Annotated[
        str | None, Query(max_length=LEDGER_CATEGORY_MAX_LENGTH)
    ] = None,
    tag: Annotated[str | None, Query(max_length=LEDGER_TAG_MAX_LENGTH)] = None,
    q: Annotated[str | None, Query(max_length=MAX_QUERY_LENGTH)] = None,
) -> list[LedgerCurrencyTotal]:
    """按当前筛选条件统计各币种合计，不受列表分页影响。"""

    return summarize_filtered(
        session,
        user_id,
        month=month,
        kind=kind,
        category=category,
        query=q,
        tag=tag,
    )


@router.get("/daily", response_model=list[LedgerDailyTotal])
def read_daily_totals_route(
    session: SessionDependency,
    user_id: UserDependency,
    month: Annotated[str | None, Query(pattern=LEDGER_MONTH_PATTERN)] = None,
    kind: LedgerKind | None = None,
    category: Annotated[
        str | None, Query(max_length=LEDGER_CATEGORY_MAX_LENGTH)
    ] = None,
    tag: Annotated[str | None, Query(max_length=LEDGER_TAG_MAX_LENGTH)] = None,
    q: Annotated[str | None, Query(max_length=MAX_QUERY_LENGTH)] = None,
) -> list[LedgerDailyTotal]:
    """按天统计各币种合计，不受列表分页影响。

    月份、关键词和标签都没传时拒绝，避免一次扫完全部流水。
    """

    if month is None and not (q or "").strip() and normalize_tag_filter(tag) is None:
        raise HTTPException(
            status_code=422, detail="请指定月份、搜索关键词或标签"
        )
    return summarize_daily(
        session,
        user_id,
        month=month,
        kind=kind,
        category=category,
        query=q,
        tag=tag,
    )


@router.get("/summary", response_model=LedgerSummary)
def read_summary_route(
    session: SessionDependency,
    user_id: UserDependency,
    month: MonthQuery,
) -> LedgerSummary:
    """读取某月按币种分开的收支汇总和分类小计。"""

    return summarize_month(session, user_id, month)


@router.get("/categories", response_model=list[LedgerCategoryUsage])
def list_categories_route(
    session: SessionDependency,
    user_id: UserDependency,
) -> list[LedgerCategoryUsage]:
    """列出用过的分类。"""

    return list_categories(session, user_id)


@router.get("/tags", response_model=list[LedgerTagUsage])
def list_tags_route(
    session: SessionDependency,
    user_id: UserDependency,
) -> list[LedgerTagUsage]:
    """列出用过的标签，并给出跨月份的各币种收支。"""

    return list_tags(session, user_id)


__all__ = ["router"]
