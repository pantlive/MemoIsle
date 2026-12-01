"""记账业务逻辑：收支流水的增删改查与月度汇总，全部按账号隔离。"""

from __future__ import annotations

import re
from datetime import date
from uuid import uuid4

from sqlalchemy import func, insert, literal, select
from sqlalchemy.orm import Session
from sqlalchemy.orm.exc import StaleDataError

from app.config import Settings
from app.database import commit_with_retry
from app.ledger_llm import (
    LedgerLlmUnavailableError,
    ledger_llm_enabled,
    parse_with_llm,
)
from app.ledger_parser import parse_ledger_sentence
from app.models import LedgerEntry, LedgerEntryTag, User, utc_now
from app.schemas import (
    LedgerCategoryTotal,
    LedgerCategoryUsage,
    LedgerCurrencyTotal,
    LedgerDailyTotal,
    LedgerEntryCreate,
    LedgerEntryUpdate,
    LedgerKind,
    LedgerParsedBy,
    LedgerQuickCreate,
    LedgerSummary,
    LedgerTagUsage,
    normalize_ledger_tags,
)
from app.service import escape_like_pattern

MAX_LEDGER_ENTRIES = 50_000
DEFAULT_LIST_LIMIT = 1_000
MAX_LIST_LIMIT = 5_000
MAX_QUERY_LENGTH = 100
# 纯数字金额：最多 10 位整数、可选 1–2 位小数，用来按「分」精确匹配。
_AMOUNT_QUERY = re.compile(r"^\d{1,10}(\.\d{1,2})?$")


class LedgerEntryNotFoundError(LookupError):
    """记录不存在或不属于当前账号。"""


class LedgerLimitError(RuntimeError):
    """记录条数超出上限。"""


class LedgerVersionConflictError(RuntimeError):
    """版本号已过期，附带服务端当前内容。"""

    def __init__(self, current: LedgerEntry) -> None:
        super().__init__("这一笔已在其他设备修改，请刷新后重试")
        self.current = current


def month_range(month: str) -> tuple[date, date]:
    """把 YYYY-MM 换成 [当月 1 日, 下月 1 日)。"""

    year_text, _, month_text = month.partition("-")
    year, month_number = int(year_text), int(month_text)
    if not 1 <= month_number <= 12:
        raise ValueError("月份无效")
    start = date(year, month_number, 1)
    end = (
        date(year + 1, 1, 1) if month_number == 12 else date(year, month_number + 1, 1)
    )
    return start, end


def _query_amount_cents(text: str) -> int | None:
    """把「35」「35.5」换成以分为单位的整数；对不上格式时返回 None。"""

    if not _AMOUNT_QUERY.fullmatch(text):
        return None
    yuan, _, fraction = text.partition(".")
    return int(yuan) * 100 + (int(fraction.ljust(2, "0")) if fraction else 0)


def normalize_tag_filter(tag: str | None) -> str | None:
    """把查询里的标签收成和入库相同的写法；空的或只有 # 时不算筛选。"""

    if tag is None or not tag.strip():
        return None
    cleaned = normalize_ledger_tags([tag])
    return cleaned[0] if cleaned else None


def _entry_filters(
    user_id: str,
    *,
    month: str | None = None,
    kind: LedgerKind | None = None,
    category: str | None = None,
    query: str | None = None,
    tag: str | None = None,
) -> list[object]:
    """按月份、方向、分类、关键词和标签拼出流水筛选条件。"""

    conditions: list[object] = [LedgerEntry.user_id == user_id]
    if month is not None:
        start, end = month_range(month)
        conditions.append(LedgerEntry.occurred_on >= start)
        conditions.append(LedgerEntry.occurred_on < end)
    if kind is not None:
        conditions.append(LedgerEntry.kind == kind)
    if category is not None and category.strip():
        conditions.append(LedgerEntry.category == category.strip())
    cleaned = (query or "").strip()[:MAX_QUERY_LENGTH]
    if cleaned:
        pattern = f"%{escape_like_pattern(cleaned)}%"
        matched = (
            LedgerEntry.category.ilike(pattern, escape="\\")
            | LedgerEntry.account.ilike(pattern, escape="\\")
            | LedgerEntry.note.ilike(pattern, escape="\\")
        )
        amount_cents = _query_amount_cents(cleaned)
        if amount_cents is not None:
            matched = matched | (LedgerEntry.amount_cents == amount_cents)
        conditions.append(matched)
    cleaned_tag = normalize_tag_filter(tag)
    if cleaned_tag is not None:
        # 标签在关联表里，同一账号、标签相等才算命中。
        conditions.append(
            select(LedgerEntryTag.id)
            .where(
                LedgerEntryTag.entry_id == LedgerEntry.id,
                LedgerEntryTag.user_id == user_id,
                LedgerEntryTag.tag == cleaned_tag,
            )
            .exists()
        )
    return conditions


def list_entries(
    session: Session,
    user_id: str,
    *,
    month: str | None = None,
    kind: LedgerKind | None = None,
    category: str | None = None,
    query: str | None = None,
    tag: str | None = None,
    limit: int = DEFAULT_LIST_LIMIT,
    offset: int = 0,
) -> list[LedgerEntry]:
    """按月份、方向、分类、关键词和标签筛选，按发生日期和记录时间倒序。"""

    statement = (
        select(LedgerEntry)
        .where(
            *_entry_filters(
                user_id,
                month=month,
                kind=kind,
                category=category,
                query=query,
                tag=tag,
            )
        )
        .order_by(
            LedgerEntry.occurred_on.desc(),
            LedgerEntry.created_at.desc(),
            LedgerEntry.id.desc(),
        )
        .limit(max(1, min(limit, MAX_LIST_LIMIT)))
        .offset(max(0, offset))
    )
    return list(session.scalars(statement))


def _get_entry(session: Session, user_id: str, entry_id: str) -> LedgerEntry:
    entry = session.scalar(
        select(LedgerEntry).where(
            LedgerEntry.id == entry_id, LedgerEntry.user_id == user_id
        )
    )
    if entry is None:
        raise LedgerEntryNotFoundError
    return entry


def create_entry(
    session: Session, user_id: str, payload: LedgerEntryCreate
) -> LedgerEntry:
    """新记一笔；超过条数上限时拒绝。"""

    # PostgreSQL 按账号串行校验配额；SQLite 在单条 INSERT 中原子检查。
    session.execute(select(User.id).where(User.id == user_id).with_for_update())
    count = (
        select(func.count())
        .select_from(LedgerEntry)
        .where(LedgerEntry.user_id == user_id)
        .scalar_subquery()
    )
    entry_id = str(uuid4())
    now = utc_now()
    fields = dict(
        id=entry_id,
        user_id=user_id,
        version=1,
        created_at=now,
        updated_at=now,
        **payload.model_dump(exclude={"tags"}),
    )
    result = session.execute(
        insert(LedgerEntry).from_select(
            list(fields),
            select(*(literal(value) for value in fields.values())).where(
                count < MAX_LEDGER_ENTRIES
            ),
        )
    )
    if result.rowcount == 0:
        session.rollback()
        raise LedgerLimitError
    _insert_tags(session, user_id, entry_id, payload.tags)
    commit_with_retry(session)
    return _get_entry(session, user_id, entry_id)


def _insert_tags(
    session: Session, user_id: str, entry_id: str, tags: list[str]
) -> None:
    """在同一事务里写入标签行。空列表不插。"""

    if not tags:
        return
    session.execute(
        insert(LedgerEntryTag),
        [
            {
                "id": str(uuid4()),
                "entry_id": entry_id,
                "user_id": user_id,
                "tag": tag,
                "position": position,
            }
            for position, tag in enumerate(tags)
        ],
    )


def _replace_entry_tags(entry: LedgerEntry, user_id: str, tags: list[str]) -> None:
    """按给定顺序整体替换标签。没变的标签沿用原行，避免唯一约束冲突。"""

    current = {link.tag: link for link in entry.tag_links}
    replaced: list[LedgerEntryTag] = []
    for position, tag in enumerate(tags):
        link = current.get(tag)
        if link is None:
            link = LedgerEntryTag(
                id=str(uuid4()),
                entry_id=entry.id,
                user_id=user_id,
                tag=tag,
                position=position,
            )
        else:
            link.position = position
        replaced.append(link)
    entry.tag_links = replaced


def create_entry_from_sentence(
    session: Session,
    user_id: str,
    payload: LedgerQuickCreate,
    settings: Settings,
) -> tuple[LedgerEntry, LedgerParsedBy]:
    """一句话记一笔，识别后直接保存，返回新记录和识别方式。

    配置了本地模型时先让模型识别，失败、超时或结果不合格时退回规则；
    规则也识别不出时抛 LedgerParseError，不写入。
    """

    known = [(item.kind, item.category) for item in list_categories(session, user_id)]
    parsed: LedgerEntryCreate | None = None
    parsed_by: LedgerParsedBy = "rule"
    if ledger_llm_enabled(settings):
        # 先结束只读事务再等模型，等待期间不占着数据库连接；写入在模型返回后才加锁。
        session.rollback()
        try:
            parsed = parse_with_llm(payload.text, payload.today, known, settings)
            parsed_by = "llm"
        except LedgerLlmUnavailableError:
            parsed = None
    if parsed is None:
        parsed = parse_ledger_sentence(payload.text, payload.today, known)
    return create_entry(session, user_id, parsed), parsed_by


def update_entry(
    session: Session,
    user_id: str,
    entry_id: str,
    payload: LedgerEntryUpdate,
) -> LedgerEntry:
    """按版本号整条替换。请求没带 tags 时保留原标签。"""

    entry = _get_entry(session, user_id, entry_id)
    if entry.version != payload.expected_version:
        raise LedgerVersionConflictError(entry)
    for field, value in payload.model_dump(
        exclude={"expected_version", "tags"}
    ).items():
        setattr(entry, field, value)
    # 旧客户端不传 tags。默认空列表不能当成“清空”，只有字段真的出现才替换。
    if "tags" in payload.model_fields_set:
        _replace_entry_tags(entry, user_id, payload.tags)
    entry.version += 1
    try:
        commit_with_retry(session)
    except StaleDataError as error:
        # 写入期间有其他设备抢先保存，回滚后返回最新版本。
        session.rollback()
        raise LedgerVersionConflictError(
            _get_entry(session, user_id, entry_id)
        ) from error
    session.refresh(entry)
    return entry


def delete_entry(
    session: Session,
    user_id: str,
    entry_id: str,
    expected_version: int,
) -> None:
    """按版本号永久删除。"""

    entry = _get_entry(session, user_id, entry_id)
    if entry.version != expected_version:
        raise LedgerVersionConflictError(entry)
    session.delete(entry)
    try:
        commit_with_retry(session)
    except StaleDataError as error:
        session.rollback()
        raise LedgerVersionConflictError(
            _get_entry(session, user_id, entry_id)
        ) from error


def summarize_filtered(
    session: Session,
    user_id: str,
    *,
    month: str | None = None,
    kind: LedgerKind | None = None,
    category: str | None = None,
    query: str | None = None,
    tag: str | None = None,
) -> list[LedgerCurrencyTotal]:
    """按当前筛选条件统计各币种收入、支出、结余和条数；结余＝收入−支出。"""

    rows = session.execute(
        select(
            LedgerEntry.currency,
            LedgerEntry.kind,
            func.sum(LedgerEntry.amount_cents),
            func.count(),
        )
        .where(
            *_entry_filters(
                user_id,
                month=month,
                kind=kind,
                category=category,
                query=query,
                tag=tag,
            )
        )
        .group_by(LedgerEntry.currency, LedgerEntry.kind)
    ).all()

    totals: dict[str, dict[str, int]] = {}
    for currency, entry_kind, amount, count in rows:
        amount = int(amount or 0)
        bucket = totals.setdefault(currency, {"income": 0, "expense": 0, "count": 0})
        bucket[entry_kind] += amount
        bucket["count"] += count
    return [
        LedgerCurrencyTotal(
            currency=currency,
            income_cents=bucket["income"],
            expense_cents=bucket["expense"],
            balance_cents=bucket["income"] - bucket["expense"],
            entry_count=bucket["count"],
        )
        for currency, bucket in sorted(totals.items())
    ]


def summarize_daily(
    session: Session,
    user_id: str,
    *,
    month: str | None = None,
    kind: LedgerKind | None = None,
    category: str | None = None,
    query: str | None = None,
    tag: str | None = None,
) -> list[LedgerDailyTotal]:
    """按日期和币种统计收入、支出、结余和条数。

    同一天、同一币种的收入和支出并成一行。日期从新到旧，币种按字母顺序。
    """

    rows = session.execute(
        select(
            LedgerEntry.occurred_on,
            LedgerEntry.currency,
            LedgerEntry.kind,
            func.sum(LedgerEntry.amount_cents),
            func.count(),
        )
        .where(
            *_entry_filters(
                user_id,
                month=month,
                kind=kind,
                category=category,
                query=query,
                tag=tag,
            )
        )
        .group_by(LedgerEntry.occurred_on, LedgerEntry.currency, LedgerEntry.kind)
    ).all()

    totals: dict[tuple[date, str], dict[str, int]] = {}
    for occurred_on, currency, entry_kind, amount, count in rows:
        amount = int(amount or 0)
        bucket = totals.setdefault(
            (occurred_on, currency), {"income": 0, "expense": 0, "count": 0}
        )
        bucket[entry_kind] += amount
        bucket["count"] += int(count)
    # 先按币种排好，再按日期倒序；第二次排序是稳定的，同一天里币种顺序不变。
    ordered = sorted(totals.items(), key=lambda item: item[0][1])
    ordered.sort(key=lambda item: item[0][0], reverse=True)
    return [
        LedgerDailyTotal(
            date=occurred_on,
            currency=currency,
            income_cents=bucket["income"],
            expense_cents=bucket["expense"],
            balance_cents=bucket["income"] - bucket["expense"],
            entry_count=bucket["count"],
        )
        for (occurred_on, currency), bucket in ordered
    ]


def summarize_month(session: Session, user_id: str, month: str) -> LedgerSummary:
    """按币种分别统计收入、支出、结余，再按币种、方向和分类算小计。"""

    start, end = month_range(month)
    in_month = (
        LedgerEntry.user_id == user_id,
        LedgerEntry.occurred_on >= start,
        LedgerEntry.occurred_on < end,
    )
    rows = session.execute(
        select(
            LedgerEntry.currency,
            LedgerEntry.kind,
            LedgerEntry.category,
            func.sum(LedgerEntry.amount_cents),
            func.count(),
        )
        .where(*in_month)
        .group_by(LedgerEntry.currency, LedgerEntry.kind, LedgerEntry.category)
    ).all()

    totals: dict[str, dict[str, int]] = {}
    categories: list[LedgerCategoryTotal] = []
    for currency, kind, category, amount, count in rows:
        amount = int(amount or 0)
        bucket = totals.setdefault(currency, {"income": 0, "expense": 0, "count": 0})
        bucket[kind] += amount
        bucket["count"] += count
        categories.append(
            LedgerCategoryTotal(
                currency=currency,
                kind=kind,
                category=category,
                amount_cents=amount,
                entry_count=count,
            )
        )
    # 支出在前，同一方向按金额从大到小。
    categories.sort(
        key=lambda item: (
            item.currency,
            item.kind != "expense",
            -item.amount_cents,
            item.category,
        )
    )
    return LedgerSummary(
        month=month,
        totals=[
            LedgerCurrencyTotal(
                currency=currency,
                income_cents=bucket["income"],
                expense_cents=bucket["expense"],
                balance_cents=bucket["income"] - bucket["expense"],
                entry_count=bucket["count"],
            )
            for currency, bucket in sorted(totals.items())
        ],
        categories=categories,
    )


def list_categories(session: Session, user_id: str) -> list[LedgerCategoryUsage]:
    """列出用过的分类，常用的排在前面。"""

    count = func.count().label("entry_count")
    rows = session.execute(
        select(LedgerEntry.kind, LedgerEntry.category, count)
        .where(LedgerEntry.user_id == user_id)
        .group_by(LedgerEntry.kind, LedgerEntry.category)
        .order_by(count.desc(), LedgerEntry.category)
    ).all()
    return [
        LedgerCategoryUsage(kind=kind, category=category, entry_count=entry_count)
        for kind, category, entry_count in rows
    ]


class _TagBucket:
    """一个标签在汇总过程中的临时计数。"""

    def __init__(self, first_on: date, last_on: date) -> None:
        self.entry_count = 0
        self.first_on = first_on
        self.last_on = last_on
        self.currencies: dict[str, dict[str, int]] = {}

    def add(
        self,
        currency: str,
        kind: str,
        amount: int,
        count: int,
        first_on: date,
        last_on: date,
    ) -> None:
        self.entry_count += count
        if first_on < self.first_on:
            self.first_on = first_on
        if last_on > self.last_on:
            self.last_on = last_on
        bucket = self.currencies.setdefault(
            currency, {"income": 0, "expense": 0, "count": 0}
        )
        bucket[kind] += amount
        bucket["count"] += count

    def to_usage(self, tag: str) -> LedgerTagUsage:
        totals = [
            LedgerCurrencyTotal(
                currency=currency,
                income_cents=values["income"],
                expense_cents=values["expense"],
                balance_cents=values["income"] - values["expense"],
                entry_count=values["count"],
            )
            for currency, values in sorted(self.currencies.items())
        ]
        return LedgerTagUsage(
            tag=tag,
            entry_count=self.entry_count,
            first_on=self.first_on,
            last_on=self.last_on,
            totals=totals,
        )


def list_tags(session: Session, user_id: str) -> list[LedgerTagUsage]:
    """按标签汇总各币种收支，并给出条数和最早、最晚日期。最近用过的在前。"""

    rows = session.execute(
        select(
            LedgerEntryTag.tag,
            LedgerEntry.currency,
            LedgerEntry.kind,
            func.sum(LedgerEntry.amount_cents),
            func.count(),
            func.min(LedgerEntry.occurred_on),
            func.max(LedgerEntry.occurred_on),
        )
        .join(LedgerEntry, LedgerEntry.id == LedgerEntryTag.entry_id)
        .where(
            LedgerEntryTag.user_id == user_id,
            LedgerEntry.user_id == user_id,
        )
        .group_by(LedgerEntryTag.tag, LedgerEntry.currency, LedgerEntry.kind)
    ).all()

    grouped: dict[str, _TagBucket] = {}
    for tag, currency, kind, amount, count, first_on, last_on in rows:
        bucket = grouped.get(tag)
        if bucket is None:
            bucket = _TagBucket(first_on=first_on, last_on=last_on)
            grouped[tag] = bucket
        bucket.add(currency, kind, int(amount or 0), int(count), first_on, last_on)

    usages = [bucket.to_usage(tag) for tag, bucket in grouped.items()]
    # 最近使用在前；同一天按标签名稳定排序。
    usages.sort(key=lambda item: item.tag)
    usages.sort(key=lambda item: item.last_on, reverse=True)
    return usages
