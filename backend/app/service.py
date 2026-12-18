"""条目业务逻辑。"""

from __future__ import annotations

import json
import re
import time
from datetime import UTC, datetime
from urllib.parse import urlsplit
from uuid import uuid4

from sqlalchemy import (
    Select,
    String,
    Update,
    and_,
    cast,
    func,
    or_,
    select,
    update,
)
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app import memo_search
from app.category_service import assign_memo_categories, descendant_category_codes
from app.database import (
    SQLITE_LOCK_COMMIT_ATTEMPTS,
    commit_with_retry,
    is_sqlite_lock_error,
)
from app.models import Memo
from app.schemas import (
    MemoCreate,
    MemoSort,
    MemoStatus,
    MemoType,
    MemoUpdate,
    ResourceKind,
    ResourceProcessStatus,
    ResourceReadingStatus,
)
from app.url_normalization import canonicalize_resource_url
from app.word_service import normalize_word_lemma


class MemoNotFoundError(LookupError):
    """条目不存在或不属于当前用户。"""


class MemoVersionConflictError(RuntimeError):
    """客户端版本落后于服务端。"""

    def __init__(self, current: Memo) -> None:
        super().__init__("条目已在其他设备更新")
        self.current = current


def _canonical_url_or_none(value: str | None) -> str | None:
    """规范化来源网址；历史异常链接返回 ``None`` 而不是抛错。"""

    if not value:
        return None
    try:
        return canonicalize_resource_url(value)
    except ValueError:
        return None


class MemoTypeError(ValueError):
    """请求的操作与条目类型不匹配。"""


class MemoNotTrashedError(ValueError):
    """只有回收站中的条目可以恢复或永久删除。"""


class WordDuplicateError(RuntimeError):
    """规范化词形已经存在。"""

    def __init__(self, current: Memo) -> None:
        super().__init__("已收藏相同词形")
        self.current = current


class ResourceDuplicateError(RuntimeError):
    """规范化网址已经存在。"""

    def __init__(self, current: Memo) -> None:
        super().__init__("已收藏相同网址")
        self.current = current


class AudioValidationError(ValueError):
    """录音内容或类型不符合上传约束。"""


class ImageValidationError(ValueError):
    """图片内容或类型不符合上传约束。"""


def append_unique_text(existing: str | None, incoming: str | None) -> str | None:
    """把新文本追加到已有内容，重复片段不重复保存。"""

    addition = (incoming or "").strip()
    if not addition:
        return existing
    current = (existing or "").strip()
    if not current:
        return addition
    if addition.casefold() in current.casefold():
        return current
    return f"{current}\n{addition}"


def escape_like_pattern(value: str) -> str:
    """转义 SQL LIKE 查询中的通配符。"""

    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


# 搜索词按空白与常见分隔符拆开，词序不再影响结果。
_SEARCH_TOKEN_SEPARATORS = re.compile(r"[\s,，、;；:：/\\|+\-—_*#~^]+")
# 中英文之间没有空格时继续拆分，让「React教程」也能命中「React 教程」。
_SEARCH_CJK_ASCII_BOUNDARY = re.compile(
    r"(?<=[0-9A-Za-z])(?=[\u2e80-\u9fff\uf900-\ufaff])"
    r"|(?<=[\u2e80-\u9fff\uf900-\ufaff])(?=[0-9A-Za-z])"
)
# 单个查询最多参与匹配的关键词数量，避免超长输入拼出巨型 SQL。
MAX_SEARCH_TOKENS = 12


def split_search_tokens(value: str) -> list[str]:
    """把模糊搜索输入拆成若干关键词，重复词只保留一次。"""

    tokens: list[str] = []
    seen: set[str] = set()
    for chunk in _SEARCH_TOKEN_SEPARATORS.split(value):
        if not chunk:
            continue
        for part in _SEARCH_CJK_ASCII_BOUNDARY.split(chunk):
            cleaned = part.strip()
            if not cleaned:
                continue
            folded = cleaned.casefold()
            if folded in seen:
                continue
            seen.add(folded)
            tokens.append(cleaned)
            if len(tokens) >= MAX_SEARCH_TOKENS:
                return tokens
    return tokens


def search_token_condition(pattern: str, escaped_json_pattern: str):
    """构造单个关键词的条件：任一可搜索文本命中即可。"""

    tag_text = cast(Memo.tags, String)
    auto_tag_text = cast(Memo.resource_auto_tags, String)
    image_auto_tag_text = cast(Memo.image_auto_tags, String)
    collections_text = cast(Memo.collections, String)
    categories_text = cast(Memo.resource_categories, String)
    return or_(
        Memo.title.ilike(pattern, escape="\\"),
        Memo.body.ilike(pattern, escape="\\"),
        Memo.source_url.ilike(pattern, escape="\\"),
        Memo.source_title.ilike(pattern, escape="\\"),
        Memo.resource_page_title.ilike(pattern, escape="\\"),
        Memo.resource_description.ilike(pattern, escape="\\"),
        Memo.resource_ai_summary.ilike(pattern, escape="\\"),
        Memo.resource_site_name.ilike(pattern, escape="\\"),
        Memo.resource_category.ilike(pattern, escape="\\"),
        Memo.resource_category_label.ilike(pattern, escape="\\"),
        categories_text.ilike(pattern, escape="\\"),
        Memo.resource_kind.ilike(pattern, escape="\\"),
        Memo.resource_reading_status.ilike(pattern, escape="\\"),
        Memo.resource_import_folder.ilike(pattern, escape="\\"),
        Memo.word_phonetic.ilike(pattern, escape="\\"),
        Memo.word_meaning.ilike(pattern, escape="\\"),
        Memo.word_example.ilike(pattern, escape="\\"),
        Memo.transcript.ilike(pattern, escape="\\"),
        Memo.image_ocr_text.ilike(pattern, escape="\\"),
        tag_text.ilike(pattern, escape="\\"),
        tag_text.ilike(escaped_json_pattern, escape="\\"),
        auto_tag_text.ilike(pattern, escape="\\"),
        auto_tag_text.ilike(escaped_json_pattern, escape="\\"),
        image_auto_tag_text.ilike(pattern, escape="\\"),
        image_auto_tag_text.ilike(escaped_json_pattern, escape="\\"),
        collections_text.ilike(pattern, escape="\\"),
        collections_text.ilike(escaped_json_pattern, escape="\\"),
    )


def build_title(
    title: str | None,
    body: str,
    source_title: str | None = None,
    source_url: str | None = None,
    memo_type: MemoType | None = None,
) -> str:
    """优先使用显式标题，否则从正文第一行生成。"""

    if title and title.strip():
        return title.strip()[:200]
    if source_title and source_title.strip():
        return source_title.strip()[:200]
    if source_url:
        hostname = urlsplit(source_url).hostname
        if hostname:
            return hostname.removeprefix("www.")
    default_title = "图片收藏" if memo_type == MemoType.IMAGE else "灵感"
    first_line = next(
        (line.strip() for line in body.splitlines() if line.strip()),
        default_title,
    )
    if len(first_line) <= 80:
        return first_line
    return f"{first_line[:77]}..."


def create_memo(
    session: Session,
    user_id: str,
    payload: MemoCreate,
    *,
    commit: bool = True,
) -> Memo:
    """幂等创建一条收藏内容。"""

    existing = session.scalar(
        select(Memo).where(
            Memo.user_id == user_id,
            Memo.client_id == str(payload.client_id),
        )
    )
    if existing is not None:
        return existing

    canonical_url: str | None = None
    if payload.type == MemoType.RESOURCE and payload.source_url is not None:
        # 相同规范网址只保留一份资料，避免扩展和手动收藏产生重复项。
        try:
            canonical_url = canonicalize_resource_url(payload.source_url)
        except ValueError:
            canonical_url = None
        if canonical_url is not None:
            # 规范化结果已存在 canonical_url 列上，查重不再读全表逐条比较。
            match = session.scalar(
                select(Memo).where(
                    Memo.user_id == user_id,
                    Memo.canonical_url == canonical_url,
                    Memo.status != MemoStatus.TRASHED,
                ),
            )
            if match is not None and not payload.allow_duplicate:
                raise ResourceDuplicateError(match)

    if payload.type == MemoType.WORD:
        lemma = normalize_word_lemma(payload.title or "")
        existing_word = session.scalar(
            select(Memo).where(
                Memo.user_id == user_id,
                Memo.type == MemoType.WORD,
                Memo.status != MemoStatus.TRASHED,
                Memo.normalized_lemma == lemma,
            )
        )
        if existing_word is not None and not payload.allow_duplicate:
            raise WordDuplicateError(existing_word)

    now = datetime.now(UTC)
    memo = Memo(
        id=str(uuid4()),
        user_id=user_id,
        client_id=str(payload.client_id),
        type=payload.type,
        title=build_title(
            payload.title,
            payload.body,
            payload.source_title,
            payload.source_url,
            payload.type,
        ),
        body=payload.body,
        source_url=payload.source_url,
        canonical_url=(
            canonical_url if payload.type == MemoType.RESOURCE else None
        ),
        source_title=payload.source_title,
        resource_metadata_status=(
            ResourceProcessStatus.PENDING
            if payload.type == MemoType.RESOURCE
            else ResourceProcessStatus.NONE
        ),
        resource_category_status=(
            ResourceProcessStatus.PENDING
            if payload.type == MemoType.RESOURCE
            else ResourceProcessStatus.NONE
        ),
        resource_ai_auto_pending=payload.type == MemoType.RESOURCE,
        resource_categories=[],
        resource_kind=(
            payload.resource_kind or ResourceKind.OTHER
            if payload.type == MemoType.RESOURCE
            else None
        ),
        resource_reading_status=(
            payload.resource_reading_status or ResourceReadingStatus.UNREAD
            if payload.type == MemoType.RESOURCE
            else None
        ),
        resource_title_user_defined=bool(payload.title or payload.source_title),
        link_health_status="unchecked",
        link_next_check_at=now if payload.type == MemoType.RESOURCE else None,
        word_phonetic=payload.word_phonetic,
        word_meaning=payload.word_meaning,
        word_example=payload.word_example,
        normalized_lemma=(
            normalize_word_lemma(payload.title or "")
            if payload.type == MemoType.WORD
            else None
        ),
        transcript=payload.transcript,
        transcript_status="manual" if payload.transcript else "none",
        familiarity=0,
        review_count=0,
        next_review_at=now if payload.type == MemoType.WORD else None,
        tags=payload.tags,
        collections=payload.collections,
        starred=payload.starred,
        status=(
            MemoStatus.INBOX
            if payload.type == MemoType.IDEA
            else MemoStatus.ACTIVE
        ),
        version=1,
    )
    session.add(memo)
    if commit:
        commit_with_retry(session)
        session.refresh(memo)
    return memo


def memo_query(
    user_id: str,
    memo_type: MemoType | None = None,
    updated_after: datetime | None = None,
    updated_after_id: str | None = None,
    query_text: str | None = None,
    resource_category: str | None = None,
    resource_category_codes: list[str] | None = None,
    resource_kind: ResourceKind | None = None,
    resource_reading_status: ResourceReadingStatus | None = None,
    link_health_status: str | None = None,
    tag: str | None = None,
    collection: str | None = None,
    starred: bool | None = None,
    memo_status: MemoStatus | None = None,
    created_from: datetime | None = None,
    created_to: datetime | None = None,
    sort: MemoSort = MemoSort.UPDATED_DESC,
    include_trashed: bool = False,
    oldest_first: bool = False,
) -> Select[tuple[Memo]]:
    """构造当前用户可见条目的查询。"""

    query = select(Memo).where(Memo.user_id == user_id)
    if memo_status is not None:
        query = query.where(Memo.status == memo_status)
    elif not include_trashed:
        query = query.where(Memo.status != MemoStatus.TRASHED)
    if memo_type is not None:
        query = query.where(Memo.type == memo_type)
    if updated_after is not None:
        # 时间戳相同时用条目 ID 继续分页，避免恰好卡在分页边界的条目丢失。
        updated_filter = Memo.updated_at > updated_after
        if updated_after_id is not None:
            updated_filter = or_(
                updated_filter,
                and_(
                    Memo.updated_at == updated_after,
                    Memo.id > updated_after_id,
                ),
            )
        query = query.where(updated_filter)
    if resource_category_codes:
        category_conditions = [Memo.resource_category.in_(resource_category_codes)]
        for code in resource_category_codes:
            escaped_code = json.dumps(code, ensure_ascii=True)
            category_conditions.append(
                cast(Memo.resource_categories, String).ilike(
                    f"%{escape_like_pattern(escaped_code)}%",
                    escape="\\",
                ),
            )
        query = query.where(or_(*category_conditions))
    elif resource_category is not None:
        query = query.where(Memo.resource_category == resource_category)
    if resource_kind is not None:
        query = query.where(Memo.resource_kind == resource_kind)
    if resource_reading_status is not None:
        query = query.where(
            Memo.resource_reading_status == resource_reading_status,
        )
    if link_health_status is not None:
        query = query.where(Memo.link_health_status == link_health_status)
    if tag and (cleaned_tag := tag.strip()):
        # SQLite 中按 JSON 字符串的完整标签筛选，避免部分词误命中。
        escaped_tag = json.dumps(cleaned_tag, ensure_ascii=True)
        tag_pattern = f"%{escape_like_pattern(escaped_tag)}%"
        query = query.where(
            or_(
                cast(Memo.tags, String).ilike(tag_pattern, escape="\\"),
                cast(Memo.resource_auto_tags, String).ilike(
                    tag_pattern,
                    escape="\\",
                ),
                cast(Memo.image_auto_tags, String).ilike(
                    tag_pattern,
                    escape="\\",
                ),
            )
        )
    if collection and (cleaned_collection := collection.strip()):
        escaped_collection = json.dumps(cleaned_collection, ensure_ascii=True)
        collection_pattern = f"%{escape_like_pattern(escaped_collection)}%"
        query = query.where(
            cast(Memo.collections, String).ilike(collection_pattern, escape="\\")
        )
    if starred is not None:
        query = query.where(Memo.starred == starred)
    if created_from is not None:
        query = query.where(Memo.created_at >= created_from)
    if created_to is not None:
        query = query.where(Memo.created_at < created_to)
    search_tokens = split_search_tokens(query_text) if query_text else []
    use_fts = bool(search_tokens) and memo_search.fts_enabled()
    if use_fts:
        # FTS 表经映射表关联到条目；关键词之间是「与」关系。
        query = query.join(
            memo_search.memo_search_doc,
            memo_search.memo_search_doc.c.memo_id == Memo.id,
        ).join(
            memo_search.memo_search,
            memo_search.memo_search.c.rowid == memo_search.memo_search_doc.c.rowid,
        ).where(memo_search.search_condition(search_tokens, escape_like_pattern))
    elif search_tokens:
        # 非 SQLite 或旧版 SQLite 没有 trigram 索引时，逐词 ILIKE 收窄。
        for token in search_tokens:
            pattern = f"%{escape_like_pattern(token)}%"
            # 同时匹配 JSON 原文和 Unicode 转义形式，兼容已有 SQLite 数据。
            escaped_json_token = json.dumps(token, ensure_ascii=True)[1:-1]
            escaped_json_pattern = (
                f"%{escape_like_pattern(escaped_json_token)}%"
            )
            query = query.where(
                search_token_condition(pattern, escaped_json_pattern)
            )
    # 增量同步固定按正序推进游标；普通列表尊重用户选择的排序。
    if oldest_first:
        return query.order_by(Memo.updated_at.asc(), Memo.id.asc())
    sort_orders = {
        MemoSort.UPDATED_DESC: (Memo.updated_at.desc(), Memo.id.desc()),
        MemoSort.UPDATED_ASC: (Memo.updated_at.asc(), Memo.id.asc()),
        MemoSort.CREATED_DESC: (Memo.created_at.desc(), Memo.id.desc()),
        MemoSort.CREATED_ASC: (Memo.created_at.asc(), Memo.id.asc()),
        MemoSort.TITLE_ASC: (Memo.title.asc(), Memo.id.asc()),
        MemoSort.TITLE_DESC: (Memo.title.desc(), Memo.id.desc()),
        MemoSort.OPENED_DESC: (
            Memo.resource_open_count.desc(),
            Memo.resource_last_opened_at.desc(),
            Memo.updated_at.desc(),
            Memo.id.desc(),
        ),
    }
    if sort == MemoSort.RELEVANCE:
        if not search_tokens:
            return query.order_by(*sort_orders[MemoSort.UPDATED_DESC])
        # ILIKE 回退路径没有 FTS 表可排序，退化为按更新时间。
        relevance = (
            memo_search.relevance_order(search_tokens, escape_like_pattern)
            if use_fts
            else []
        )
        return query.order_by(*relevance, *sort_orders[MemoSort.UPDATED_DESC])
    return query.order_by(*sort_orders[sort])


def list_memos(
    session: Session,
    user_id: str,
    memo_type: MemoType | None = None,
    updated_after: datetime | None = None,
    updated_after_id: str | None = None,
    query_text: str | None = None,
    resource_category: str | None = None,
    resource_kind: ResourceKind | None = None,
    resource_reading_status: ResourceReadingStatus | None = None,
    link_health_status: str | None = None,
    tag: str | None = None,
    collection: str | None = None,
    starred: bool | None = None,
    memo_status: MemoStatus | None = None,
    created_from: datetime | None = None,
    created_to: datetime | None = None,
    sort: MemoSort = MemoSort.UPDATED_DESC,
    limit: int = 100,
    offset: int = 0,
    include_trashed: bool = False,
    oldest_first: bool = False,
) -> list[Memo]:
    """读取当前用户的条目。"""

    category_codes = (
        descendant_category_codes(session, user_id, resource_category)
        if resource_category
        else None
    )
    query = memo_query(
        user_id=user_id,
        memo_type=memo_type,
        updated_after=updated_after,
        updated_after_id=updated_after_id,
        query_text=query_text,
        resource_category=resource_category,
        resource_category_codes=category_codes,
        resource_kind=resource_kind,
        resource_reading_status=resource_reading_status,
        link_health_status=link_health_status,
        tag=tag,
        collection=collection,
        starred=starred,
        memo_status=memo_status,
        created_from=created_from,
        created_to=created_to,
        sort=sort,
        include_trashed=include_trashed,
        oldest_first=oldest_first,
    ).offset(offset).limit(limit)
    return list(session.scalars(query).all())


def list_memos_for_export(session: Session, user_id: str) -> list[Memo]:
    """读取当前用户全部条目，供隐私导出使用。"""

    # 导出必须包含回收站中仍在保留期内的条目，避免用户无法迁移完整数据。
    query = memo_query(
        user_id=user_id,
        sort=MemoSort.CREATED_ASC,
        include_trashed=True,
    )
    return list(session.scalars(query).all())


def count_memos(
    session: Session,
    user_id: str,
    memo_type: MemoType | None = None,
    updated_after: datetime | None = None,
    query_text: str | None = None,
    resource_category: str | None = None,
    resource_kind: ResourceKind | None = None,
    resource_reading_status: ResourceReadingStatus | None = None,
    link_health_status: str | None = None,
    tag: str | None = None,
    collection: str | None = None,
    starred: bool | None = None,
    memo_status: MemoStatus | None = None,
    created_from: datetime | None = None,
    created_to: datetime | None = None,
    include_trashed: bool = False,
) -> int:
    """统计与当前筛选条件匹配的条目总数。"""

    category_codes = (
        descendant_category_codes(session, user_id, resource_category)
        if resource_category
        else None
    )
    query = memo_query(
        user_id=user_id,
        memo_type=memo_type,
        updated_after=updated_after,
        query_text=query_text,
        resource_category=resource_category,
        resource_category_codes=category_codes,
        resource_kind=resource_kind,
        resource_reading_status=resource_reading_status,
        link_health_status=link_health_status,
        tag=tag,
        collection=collection,
        starred=starred,
        memo_status=memo_status,
        created_from=created_from,
        created_to=created_to,
        include_trashed=include_trashed,
    ).order_by(None)
    return int(session.scalar(select(func.count()).select_from(query.subquery())) or 0)


def count_memos_by_type(session: Session, user_id: str) -> dict[MemoType, int]:
    """统计当前用户未删除的各内容类型数量。"""

    counts = {memo_type: 0 for memo_type in MemoType}
    rows = session.execute(
        select(Memo.type, func.count(Memo.id))
        .where(
            Memo.user_id == user_id,
            Memo.status != MemoStatus.TRASHED,
        )
        .group_by(Memo.type)
    )
    for memo_type, count in rows:
        counts[MemoType(memo_type)] = int(count)
    return counts


def get_memo(session: Session, user_id: str, memo_id: str) -> Memo:
    """按标识读取当前用户的一条内容。"""

    memo = session.scalar(
        select(Memo).where(Memo.id == memo_id, Memo.user_id == user_id)
    )
    if memo is None:
        raise MemoNotFoundError
    return memo


def _execute_with_lock_retry(session: Session, statement: Update) -> None:
    """执行并提交一条更新语句。

    回滚会撤销已执行的语句，所以遇到 SQLite 锁时连同语句一起重试，
    不能只重试提交。
    """

    delay = 0.05
    for attempt in range(SQLITE_LOCK_COMMIT_ATTEMPTS):
        try:
            session.execute(statement)
            session.commit()
            return
        except OperationalError as error:
            session.rollback()
            last_attempt = attempt == SQLITE_LOCK_COMMIT_ATTEMPTS - 1
            if not is_sqlite_lock_error(error) or last_attempt:
                raise
            time.sleep(delay)
            delay = min(delay * 2, 0.8)


def _bump_memo_version_or_conflict(
    session: Session,
    user_id: str,
    memo_id: str,
    expected_version: int,
    updated_at: datetime,
) -> None:
    """在数据库里原子校验并递增版本号，作为乐观锁的最终判定。

    ``session.execute`` 会先自动 flush，把本次字段改动写进同一个事务，再执行
    带版本条件的更新。两个请求并发提交同一版本时，数据库写锁保证只有一方
    命中 1 行；另一方回滚（字段改动一起撤销）并拿到最新内容。调用方之后
    必须直接 ``session.commit()``，不能用会回滚重放的 ``commit_with_retry``，
    否则条件更新会被撤销，乐观锁失效。
    """

    result = session.execute(
        update(Memo)
        .where(
            Memo.id == memo_id,
            Memo.user_id == user_id,
            Memo.version == expected_version,
        )
        .values(version=Memo.version + 1, updated_at=updated_at)
        .execution_options(synchronize_session=False)
    )
    if result.rowcount != 1:
        session.rollback()
        # 记录已不存在时 get_memo 直接抛 MemoNotFoundError。
        raise MemoVersionConflictError(get_memo(session, user_id, memo_id))


def record_resource_open(session: Session, user_id: str, memo_id: str) -> Memo:
    """网页资料打开次数加一，不改动版本号，避免与正在进行的编辑冲突。"""

    memo = get_memo(session, user_id, memo_id)
    if memo.type != MemoType.RESOURCE:
        raise MemoTypeError("只有网页资料记录打开次数")
    if memo.status == MemoStatus.TRASHED:
        raise MemoNotFoundError
    opened_at = datetime.now(UTC)
    # 在数据库里自增，多个标签页同时打开也不会丢计数；显式保留 updated_at，
    # 否则 onupdate 会刷新它，让「最近更新」排序和增量同步把打开当成修改。
    statement = (
        update(Memo)
        .where(Memo.id == memo.id, Memo.user_id == user_id)
        .values(
            resource_open_count=Memo.resource_open_count + 1,
            resource_last_opened_at=opened_at,
            updated_at=Memo.updated_at,
        )
        .execution_options(synchronize_session=False)
    )
    _execute_with_lock_retry(session, statement)
    session.refresh(memo)
    return memo


def list_quick_access(session: Session, user_id: str, limit: int) -> list[Memo]:
    """快速访问：打开过、未被移除的网页资料，按打开次数降序。"""

    query = (
        select(Memo)
        .where(
            Memo.user_id == user_id,
            Memo.type == MemoType.RESOURCE,
            Memo.status != MemoStatus.TRASHED,
            Memo.resource_open_count > 0,
            Memo.resource_quick_access_hidden.is_(False),
        )
        .order_by(
            Memo.resource_open_count.desc(),
            Memo.resource_last_opened_at.desc(),
            Memo.id.desc(),
        )
        .limit(limit)
    )
    return list(session.scalars(query))


def list_recent_resource_tags(
    session: Session, user_id: str, limit: int
) -> list[str]:
    """最近保存的网页资料用过的关键词，新的在前、去重，只含用户自己打的。"""

    rows = session.scalars(
        select(Memo.tags)
        .where(
            Memo.user_id == user_id,
            Memo.type == MemoType.RESOURCE,
            Memo.status != MemoStatus.TRASHED,
        )
        .order_by(Memo.created_at.desc(), Memo.id.desc())
        .limit(50)
    )
    seen: set[str] = set()
    result: list[str] = []
    for tags in rows:
        for raw in tags or []:
            tag = str(raw).strip().lstrip("#").strip()
            if not tag or tag in seen:
                continue
            seen.add(tag)
            result.append(tag)
            if len(result) >= limit:
                return result
    return result


def set_resource_quick_access_hidden(
    session: Session,
    user_id: str,
    memo_id: str,
    hidden: bool,
) -> Memo:
    """移除或恢复快速访问；与打开统计一样不改版本号和更新时间。"""

    memo = get_memo(session, user_id, memo_id)
    if memo.type != MemoType.RESOURCE:
        raise MemoTypeError("只有网页资料可以加入快速访问")
    if memo.status == MemoStatus.TRASHED:
        raise MemoNotFoundError
    _execute_with_lock_retry(
        session,
        update(Memo)
        .where(Memo.id == memo.id, Memo.user_id == user_id)
        .values(resource_quick_access_hidden=hidden, updated_at=Memo.updated_at)
        .execution_options(synchronize_session=False),
    )
    session.refresh(memo)
    return memo


def update_memo(
    session: Session,
    user_id: str,
    memo_id: str,
    payload: MemoUpdate,
) -> Memo:
    """使用乐观版本号更新条目。

    先用已读出的版本快速失败，最终以数据库里的条件更新为准，
    防止两个设备同时通过校验后静默覆盖对方的修改。
    """

    memo = get_memo(session, user_id, memo_id)
    if memo.version != payload.expected_version:
        raise MemoVersionConflictError(memo)

    try:
        _apply_memo_changes(session, user_id, memo, payload)
        _bump_memo_version_or_conflict(
            session,
            user_id,
            memo.id,
            payload.expected_version,
            # SQLite 不会可靠执行服务端时区函数，因此在应用层统一更新时间。
            datetime.now(UTC),
        )
    except MemoVersionConflictError:
        raise
    except BaseException:
        # 类型转换、单词重复等校验失败时撤销已改动的字段，避免脏状态留在会话里。
        session.rollback()
        raise
    session.commit()
    session.refresh(memo)
    return memo


def _apply_memo_changes(
    session: Session,
    user_id: str,
    memo: Memo,
    payload: MemoUpdate,
) -> None:
    """把客户端提交的字段及其连带效果写到条目对象上，不提交。"""

    changes = payload.model_dump(exclude_unset=True, exclude={"expected_version"})
    previous_source_url = memo.source_url
    previous_status = memo.status
    previous_type = memo.type
    requested_type = changes.pop("type", None)
    type_changed = requested_type is not None and requested_type != previous_type
    if type_changed:
        if previous_type == MemoType.IMAGE or requested_type == MemoType.IMAGE:
            # 图片文件与条目生命周期强绑定，第一版先禁止双向类型转换。
            raise MemoTypeError("图片条目暂不支持转换类型")
        source_url = changes.get("source_url", memo.source_url)
        if requested_type == MemoType.RESOURCE and not source_url:
            raise MemoTypeError("转换为网页资料需要来源网址")
        if requested_type == MemoType.WORD:
            normalized_lemma = normalize_word_lemma(
                changes.get("title") or memo.title,
            )
            existing_word = session.scalar(
                select(Memo).where(
                    Memo.user_id == user_id,
                    Memo.type == MemoType.WORD,
                    Memo.status != MemoStatus.TRASHED,
                    Memo.id != memo.id,
                    Memo.normalized_lemma == normalized_lemma,
                )
            )
            if existing_word is not None:
                raise WordDuplicateError(existing_word)
        memo.type = requested_type
        _reset_type_specific_fields(memo, requested_type)
    if memo.type == MemoType.RESOURCE and memo.resource_import_batch_id is not None:
        # 用户显式编辑后不再允许“撤销导入”批量移除该资料。
        memo.resource_import_batch_id = None
    for field_name, value in changes.items():
        setattr(memo, field_name, value)
    _apply_trash_status_side_effects(memo, previous_status)
    if "body" in changes and "title" not in changes:
        memo.title = build_title(None, memo.body)
    if memo.type != MemoType.RESOURCE:
        # 转成非网页资料后不再参与网址去重。
        memo.canonical_url = None
    if memo.type == MemoType.WORD and "title" in changes:
        memo.normalized_lemma = normalize_word_lemma(memo.title)
    if type_changed and memo.type == MemoType.WORD:
        memo.normalized_lemma = normalize_word_lemma(memo.title)
        if "word_meaning" not in changes:
            memo.word_meaning = memo.body
    if type_changed and memo.type == MemoType.IDEA:
        memo.word_phonetic = None
        memo.word_us_audio_url = None
        memo.word_uk_audio_url = None
        memo.normalized_lemma = None
        memo.word_meaning = None
        memo.word_example = None
    if memo.type == MemoType.RESOURCE and "title" in changes:
        memo.resource_title_user_defined = True
    if memo.type in {MemoType.RESOURCE, MemoType.IMAGE} and (
        "resource_categories" in changes or "resource_category" in changes
    ):
        if "resource_categories" in changes:
            assigned_codes = list(changes.get("resource_categories") or [])
        else:
            assigned_code = changes.get("resource_category")
            assigned_codes = [assigned_code] if assigned_code else []
        assign_memo_categories(
            session,
            user_id,
            memo,
            assigned_codes,
            manual=True,
        )
    if memo.type == MemoType.RESOURCE and (
        memo.source_url != previous_source_url or type_changed
    ):
        # 网址变了就重算规范化结果，查重和历史「已收藏」标记才能跟上。
        memo.canonical_url = _canonical_url_or_none(memo.source_url)
        # 修改网址后重新执行元数据、分类与健康检查。
        memo.resource_ai_classified_at = None
        memo.resource_ai_summary = None
        memo.resource_ai_summary_attempted_at = None
        memo.resource_text_excerpt = None
        memo.resource_ai_assessment = None
        memo.resource_ai_confirmation_pending = False
        memo.resource_ai_confirmation = None
        memo.resource_ai_review_required = False
        memo.resource_ai_auto_pending = True
        memo.resource_metadata_status = ResourceProcessStatus.PENDING
        memo.resource_metadata_error = None
        memo.resource_category = None
        memo.resource_category_label = None
        memo.resource_categories = []
        memo.resource_category_status = ResourceProcessStatus.PENDING
        memo.resource_category_confidence = None
        memo.resource_category_source = None
        memo.link_health_status = "unchecked"
        memo.link_health_http_status = None
        memo.link_health_error = None
        memo.link_consecutive_failures = 0
        memo.link_next_check_at = datetime.now(UTC)
        memo.link_effective_url = None
        memo.link_metadata_fingerprint = None


def _reset_type_specific_fields(memo: Memo, target_type: MemoType) -> None:
    """切换条目类型时清理不再适用的扩展字段。"""

    memo.resource_ai_classified_at = None
    memo.resource_ai_summary = None
    memo.resource_ai_summary_attempted_at = None
    memo.resource_text_excerpt = None
    memo.resource_ai_assessment = None
    memo.resource_ai_confirmation_pending = False
    memo.resource_ai_confirmation = None
    memo.resource_ai_review_required = False
    memo.resource_ai_auto_pending = target_type == MemoType.RESOURCE
    if target_type == MemoType.RESOURCE:
        # 资源转换保留标题、正文和来源链接，重新等待网页处理。
        memo.word_phonetic = None
        memo.word_us_audio_url = None
        memo.word_uk_audio_url = None
        memo.normalized_lemma = None
        memo.word_meaning = None
        memo.word_example = None
        memo.resource_metadata_status = ResourceProcessStatus.PENDING
        memo.resource_metadata_error = None
        memo.resource_category = None
        memo.resource_category_label = None
        memo.resource_categories = []
        memo.resource_category_status = ResourceProcessStatus.PENDING
        memo.resource_category_confidence = None
        memo.resource_category_source = None
        memo.resource_kind = ResourceKind.OTHER
        memo.resource_reading_status = ResourceReadingStatus.UNREAD
        memo.resource_auto_tags = []
        memo.resource_last_enriched_at = None
        memo.link_health_status = "unchecked"
        memo.link_health_http_status = None
        memo.link_health_error = None
        memo.link_last_checked_at = None
        memo.link_last_success_at = None
        memo.link_next_check_at = datetime.now(UTC)
        memo.link_consecutive_failures = 0
        memo.link_effective_url = None
        memo.link_metadata_fingerprint = None
        return

    # 单词和灵感不再需要网页元数据或巡检状态。
    memo.resource_page_title = None
    memo.resource_description = None
    memo.resource_site_name = None
    memo.resource_favicon_url = None
    memo.resource_image_url = None
    memo.resource_metadata_status = ResourceProcessStatus.NONE
    memo.resource_metadata_error = None
    memo.resource_category = None
    memo.resource_category_label = None
    memo.resource_categories = []
    memo.resource_category_status = ResourceProcessStatus.NONE
    memo.resource_category_confidence = None
    memo.resource_category_source = None
    memo.resource_kind = None
    memo.resource_reading_status = None
    memo.resource_auto_tags = []
    memo.resource_last_enriched_at = None
    memo.resource_import_folder = None
    memo.resource_import_tags = []
    memo.resource_import_batch_id = None
    memo.link_health_status = "unchecked"
    memo.link_health_http_status = None
    memo.link_health_error = None
    memo.link_last_checked_at = None
    memo.link_last_success_at = None
    memo.link_next_check_at = None
    memo.link_consecutive_failures = 0
    memo.link_effective_url = None
    memo.link_metadata_fingerprint = None



def _apply_trash_status_side_effects(
    memo: Memo,
    previous_status: MemoStatus,
) -> None:
    """进入或离开回收站时维护删除时间和恢复前状态。"""

    if memo.status == MemoStatus.TRASHED and previous_status != MemoStatus.TRASHED:
        memo.deleted_at = datetime.now(UTC)
        memo.status_before_trash = previous_status.value
    elif memo.status != MemoStatus.TRASHED:
        memo.deleted_at = None
        memo.status_before_trash = None


def _restore_status_for(memo: Memo) -> MemoStatus:
    """恢复回收站条目时尽量回到进入回收站前的状态。"""

    if memo.status_before_trash:
        try:
            previous = MemoStatus(memo.status_before_trash)
        except ValueError:
            previous = MemoStatus.ACTIVE
        if previous != MemoStatus.TRASHED:
            return previous
    return MemoStatus.INBOX if memo.type == MemoType.IDEA else MemoStatus.ACTIVE


def move_memo_to_trash(
    session: Session,
    user_id: str,
    memo_id: str,
    expected_version: int,
) -> Memo:
    """把条目移入回收站，默认保留 30 天。"""

    return update_memo(
        session,
        user_id,
        memo_id,
        MemoUpdate(expected_version=expected_version, status=MemoStatus.TRASHED),
    )


def restore_memo(
    session: Session,
    user_id: str,
    memo_id: str,
    expected_version: int,
) -> Memo:
    """从回收站恢复到进入回收站前的状态。"""

    memo = get_memo(session, user_id, memo_id)
    if memo.status != MemoStatus.TRASHED:
        raise MemoNotTrashedError("该条目不在回收站")
    return update_memo(
        session,
        user_id,
        memo_id,
        MemoUpdate(
            expected_version=expected_version,
            status=_restore_status_for(memo),
        ),
    )



_LAZY_EXPORTS = {
    "DEFAULT_REVIEW_DAILY_LIMIT": "app.review_service",
    "DEFAULT_REVIEW_INTERVALS_DAYS": "app.review_service",
    "MAX_REVIEW_DAILY_LIMIT": "app.review_service",
    "_normalized_review_intervals": "app.review_service",
    "get_review_settings": "app.review_service",
    "update_review_settings": "app.review_service",
    "_start_of_utc_day": "app.review_service",
    "_not_reviewed_today": "app.review_service",
    "_count_review_items": "app.review_service",
    "_load_review_items": "app.review_service",
    "_interleave_review_items": "app.review_service",
    "list_review_queue": "app.review_service",
    "skip_review_item": "app.review_service",
    "merge_word": "app.review_service",
    "review_word": "app.review_service",
    "_aware_utc": "app.trash_service",
    "_delete_memo_files": "app.trash_service",
    "effective_deleted_at": "app.trash_service",
    "is_trash_expired": "app.trash_service",
    "permanently_delete_memo": "app.trash_service",
    "delete_memo_snapshot": "app.trash_service",
    "TRASH_PURGE_BATCH_SIZE": "app.trash_service",
    "_expired_trash_condition": "app.trash_service",
    "_delete_trash_snapshots": "app.trash_service",
    "_purge_trash_in_batches": "app.trash_service",
    "empty_trash": "app.trash_service",
    "restore_all_trash": "app.trash_service",
    "purge_expired_trash": "app.trash_service",
    "run_trash_purge": "app.trash_service",
    "MAX_AUDIO_BYTES": "app.attachment_service",
    "ALLOWED_AUDIO_TYPES": "app.attachment_service",
    "AUDIO_FILE_EXTENSIONS": "app.attachment_service",
    "MAX_IMAGE_BYTES": "app.attachment_service",
    "MAX_IMAGE_DIMENSION": "app.attachment_service",
    "MAX_IMAGE_PIXELS": "app.attachment_service",
    "MAX_THUMBNAIL_DIMENSION": "app.attachment_service",
    "ALLOWED_IMAGE_TYPES": "app.attachment_service",
    "PIL_IMAGE_MIME_TYPES": "app.attachment_service",
    "ATTACHMENT_FILE_SUFFIXES": "app.attachment_service",
    "ATTACHMENT_ORPHAN_MIN_AGE": "app.attachment_service",
    "ATTACHMENT_ORPHAN_CLEANUP_INTERVAL_SECONDS": "app.attachment_service",
    "_last_attachment_orphan_cleanup": "app.attachment_service",
    "_new_attachment_token": "app.attachment_service",
    "_write_attachment_file": "app.attachment_service",
    "_discard_attachment_files": "app.attachment_service",
    "_remove_replaced_attachment_files": "app.attachment_service",
    "purge_orphan_attachment_files": "app.attachment_service",
    "run_attachment_orphan_cleanup": "app.attachment_service",
    "attach_audio": "app.attachment_service",
    "get_audio_path": "app.attachment_service",
    "audio_download_filename": "app.attachment_service",
    "decode_image": "app.attachment_service",
    "_decode_image": "app.attachment_service",
    "_build_image_thumbnail": "app.attachment_service",
    "PreparedImage": "app.attachment_service",
    "prepare_image_upload": "app.attachment_service",
    "check_image_upload_target": "app.attachment_service",
    "attach_image": "app.attachment_service",
    "_apply_image_upload": "app.attachment_service",
    "_clear_image_classification": "app.attachment_service",
    "append_memo_image": "app.attachment_service",
    "delete_memo_image": "app.attachment_service",
    "reorder_memo_images": "app.attachment_service",
    "IMAGE_DUPLICATE_HEADER": "app.attachment_service",
    "find_image_duplicate": "app.attachment_service",
    "get_image_path": "app.attachment_service",
}


def __getattr__(name: str):
    """按需从拆出的服务模块再导出，保持 ``from app.service import X`` 兼容。"""

    module_name = _LAZY_EXPORTS.get(name)
    if module_name is None:
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
    import importlib

    value = getattr(importlib.import_module(module_name), name)
    globals()[name] = value
    return value


def __dir__() -> list[str]:
    return sorted(set(globals()) | set(_LAZY_EXPORTS))
