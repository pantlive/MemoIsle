"""复习计划、今日回顾与单词复习。"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.models import Memo, User
from app.schemas import (
    MemoStatus,
    MemoType,
    ResourceReadingStatus,
    ReviewFeedback,
    ReviewSettingsUpdate,
    WordMergeRequest,
    WordReviewRequest,
)
import app.service as service


DEFAULT_REVIEW_DAILY_LIMIT = 10
DEFAULT_REVIEW_INTERVALS_DAYS = (1, 3, 7, 14, 30, 60)
MAX_REVIEW_DAILY_LIMIT = 100


def _normalized_review_intervals(value: object) -> tuple[int, ...]:
    """读取数据库中的复习间隔；旧数据异常时回退到默认计划。"""

    if not isinstance(value, (list, tuple)) or len(value) != 6:
        return DEFAULT_REVIEW_INTERVALS_DAYS
    if any(
        isinstance(interval, bool)
        or not isinstance(interval, int)
        or interval < 1
        or interval > 365
        for interval in value
    ):
        return DEFAULT_REVIEW_INTERVALS_DAYS
    return tuple(value)


def get_review_settings(
    session: Session,
    user_id: str,
) -> tuple[int, tuple[int, ...]]:
    """读取账号复习计划；开发模式下尚未建账号时返回默认值。"""

    user = session.get(User, user_id)
    if user is None:
        return DEFAULT_REVIEW_DAILY_LIMIT, DEFAULT_REVIEW_INTERVALS_DAYS
    daily_limit = user.review_daily_limit
    if not isinstance(daily_limit, int) or not (
        1 <= daily_limit <= MAX_REVIEW_DAILY_LIMIT
    ):
        daily_limit = DEFAULT_REVIEW_DAILY_LIMIT
    return daily_limit, _normalized_review_intervals(user.review_intervals_days)


def update_review_settings(
    session: Session,
    user_id: str,
    payload: ReviewSettingsUpdate,
) -> tuple[int, tuple[int, ...]]:
    """保存账号复习计划，并为开发模式补建本地用户配置。"""

    user = session.get(User, user_id)
    if user is None:
        user = User(
            id=user_id,
            display_name="本地开发用户",
        )
        session.add(user)
    if payload.daily_limit is not None:
        user.review_daily_limit = payload.daily_limit
    if payload.intervals_days is not None:
        user.review_intervals_days = list(payload.intervals_days)
    session.commit()
    session.refresh(user)
    return get_review_settings(session, user_id)


def _start_of_utc_day(now: datetime) -> datetime:
    """按服务端 UTC 约定计算当天零点，用于排除已经跳过或复习过的条目。"""

    return now.replace(hour=0, minute=0, second=0, microsecond=0)


def _not_reviewed_today(now: datetime):
    """今天已经跳过、复习或处理过的条目不再进入今日回顾。"""

    return or_(
        Memo.last_review_at.is_(None),
        Memo.last_review_at < _start_of_utc_day(now),
    )


def _count_review_items(session: Session, *filters: object) -> int:
    """统计满足回顾条件的条目数量。"""

    return int(session.scalar(select(func.count(Memo.id)).where(*filters)) or 0)


def _load_review_items(
    session: Session,
    *filters: object,
    order_by: tuple[object, ...],
    limit: int,
) -> list[Memo]:
    """读取一类回顾候选，条数不超过本次回顾上限。"""

    query = select(Memo).where(*filters).order_by(*order_by).limit(limit)
    return list(session.scalars(query).all())


def _interleave_review_items(*groups: list[Memo], limit: int) -> list[Memo]:
    """按单词、资料、灵感轮询混合，保证一次回顾不超过 5 至 10 条。"""

    items: list[Memo] = []
    index = 0
    while len(items) < limit:
        added = False
        for group in groups:
            if index < len(group):
                items.append(group[index])
                added = True
                if len(items) >= limit:
                    break
        if not added:
            break
        index += 1
    return items


def list_review_queue(
    session: Session,
    user_id: str,
    limit: int | None = None,
    memo_type: MemoType | None = None,
) -> tuple[list[Memo], dict[str, int]]:
    """读取今日回顾：到期单词、未读资料和待整理灵感。"""

    daily_limit, _ = get_review_settings(session, user_id)
    # 显式 limit 只能缩小本次队列，不能绕过账号设置的每日上限。
    effective_limit = min(limit or daily_limit, daily_limit)
    now = datetime.now(UTC)
    not_reviewed_today = _not_reviewed_today(now)
    word_filters = (
        Memo.user_id == user_id,
        Memo.type == MemoType.WORD,
        Memo.status != MemoStatus.TRASHED,
        or_(Memo.next_review_at.is_(None), Memo.next_review_at <= now),
        not_reviewed_today,
    )
    resource_filters = (
        Memo.user_id == user_id,
        Memo.type == MemoType.RESOURCE,
        Memo.status != MemoStatus.TRASHED,
        Memo.resource_reading_status == ResourceReadingStatus.UNREAD,
        not_reviewed_today,
    )
    idea_filters = (
        Memo.user_id == user_id,
        Memo.type == MemoType.IDEA,
        Memo.status == MemoStatus.INBOX,
        not_reviewed_today,
    )
    counts = {
        "word_count": _count_review_items(session, *word_filters),
        "resource_count": _count_review_items(session, *resource_filters),
        "idea_count": _count_review_items(session, *idea_filters),
    }
    words = _load_review_items(
        session,
        *word_filters,
        order_by=(Memo.next_review_at.asc(), Memo.created_at.asc()),
        limit=effective_limit,
    )
    resources = _load_review_items(
        session,
        *resource_filters,
        order_by=(Memo.created_at.asc(), Memo.id.asc()),
        limit=effective_limit,
    )
    ideas = _load_review_items(
        session,
        *idea_filters,
        order_by=(Memo.created_at.asc(), Memo.id.asc()),
        limit=effective_limit,
    )
    if memo_type == MemoType.WORD:
        items = words[:effective_limit]
    elif memo_type == MemoType.RESOURCE:
        items = resources[:effective_limit]
    elif memo_type == MemoType.IDEA:
        items = ideas[:effective_limit]
    else:
        items = _interleave_review_items(
            words,
            resources,
            ideas,
            limit=effective_limit,
        )
    counts["daily_limit"] = daily_limit
    counts["scheduled_count"] = len(items)
    return items, counts


def skip_review_item(
    session: Session,
    user_id: str,
    memo_id: str,
    expected_version: int,
) -> Memo:
    """把当前条目移出今日回顾，不改变熟悉度或阅读进度。"""

    memo = service.get_memo(session, user_id, memo_id)
    if memo.version != expected_version:
        raise service.MemoVersionConflictError(memo)
    if memo.status == MemoStatus.TRASHED:
        raise service.MemoTypeError("回收站中的内容不能进入回顾")

    now = datetime.now(UTC)
    memo.last_review_at = now
    service._bump_memo_version_or_conflict(session, user_id, memo.id, expected_version, now)
    session.commit()
    session.refresh(memo)
    return memo


def merge_word(
    session: Session,
    user_id: str,
    memo_id: str,
    payload: WordMergeRequest,
) -> Memo:
    """把新的释义、例句或来源合并进已有单词。"""

    memo = service.get_memo(session, user_id, memo_id)
    if memo.type != MemoType.WORD:
        raise service.MemoTypeError("只有英语单词可以合并语境")
    if memo.version != payload.expected_version:
        raise service.MemoVersionConflictError(memo)

    if payload.word_phonetic and not (memo.word_phonetic or "").strip():
        memo.word_phonetic = payload.word_phonetic
    memo.word_meaning = service.append_unique_text(memo.word_meaning, payload.word_meaning)
    memo.word_example = service.append_unique_text(memo.word_example, payload.word_example)
    if payload.word_meaning:
        memo.body = memo.word_meaning or memo.body
    if payload.source_url and not memo.source_url:
        memo.source_url = payload.source_url
    if payload.source_title and not memo.source_title:
        memo.source_title = payload.source_title
    service._bump_memo_version_or_conflict(
        session, user_id, memo.id, payload.expected_version, datetime.now(UTC)
    )
    session.commit()
    session.refresh(memo)
    return memo


def review_word(
    session: Session,
    user_id: str,
    memo_id: str,
    payload: WordReviewRequest,
) -> Memo:
    """记录复习反馈并计算下一次复习时间。"""

    memo = service.get_memo(session, user_id, memo_id)
    if memo.type != MemoType.WORD:
        raise service.MemoTypeError("只有英语单词可以提交复习反馈")
    if memo.version != payload.expected_version:
        raise service.MemoVersionConflictError(memo)

    _, intervals_days = get_review_settings(session, user_id)
    current_familiarity = memo.familiarity
    if payload.feedback == ReviewFeedback.FORGOT:
        next_familiarity = max(0, current_familiarity - 1)
        interval_days = intervals_days[0]
    elif payload.feedback == ReviewFeedback.FUZZY:
        next_familiarity = current_familiarity
        interval_days = intervals_days[1]
    else:
        next_familiarity = min(5, current_familiarity + 1)
        interval_days = intervals_days[next_familiarity]

    now = datetime.now(UTC)
    memo.familiarity = next_familiarity
    memo.review_count += 1
    memo.last_review_at = now
    memo.next_review_at = now + timedelta(days=interval_days)
    service._bump_memo_version_or_conflict(
        session, user_id, memo.id, payload.expected_version, now
    )
    session.commit()
    session.refresh(memo)
    return memo

