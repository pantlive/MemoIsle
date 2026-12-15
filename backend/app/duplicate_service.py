"""重复收藏统一整理：重复图片、重复网址、重复单词。

分组规则：

- 图片：完整文件哈希相同（``Memo.image_hash``，镜像封面图）；
- 网址：规范化网址相同（``Memo.canonical_url``）的网页资料；
- 单词：词形还原后相同（``Memo.normalized_lemma``）的英语单词。

都只看当前账号、未进回收站的条目。处理方式：

- ``merge``：合并到保留项——标签、收藏夹、分类取并集，正文/释义/例句
  追加不重复的部分，星标取「任一为真」，其余条目移入回收站（可还原）；
- ``keep``：只保留选中项，其余移入回收站，不合并信息；
- ``ignore``：标记「不是重复」，之后不再出现；
- ``delete``：永久删除指定条目（不进回收站），必须带 ``confirm=true``，
  且不能把整组删光。

所有涉及的条目都按客户端传来的版本号校验，任何一条已被改动就整体拒绝。
"""

from __future__ import annotations

import hashlib
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal
from uuid import uuid4

from sqlalchemy import ColumnElement, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import InstrumentedAttribute, Session

from app.models import DuplicateIgnore, Memo
from app.schemas import MemoStatus, MemoType
from app.service import (
    _apply_trash_status_side_effects,
    _delete_trash_snapshots,
    append_unique_text,
)

DuplicateKind = Literal["image", "url", "word"]
DuplicateAction = Literal["merge", "keep", "ignore", "delete"]
DUPLICATE_KINDS: tuple[DuplicateKind, ...] = ("image", "url", "word")
GROUP_ITEM_LIMIT = 50


class DuplicateGroupError(ValueError):
    """请求的分组或条目不合法。"""


class DuplicateConflictError(RuntimeError):
    """涉及的条目已被修改，需要刷新后重试。"""


@dataclass(frozen=True)
class _KindSpec:
    column: InstrumentedAttribute
    filters: tuple[ColumnElement[bool], ...]


def _spec(kind: DuplicateKind) -> _KindSpec:
    if kind == "image":
        return _KindSpec(
            Memo.image_hash,
            (Memo.type == MemoType.IMAGE, Memo.image_storage_name.is_not(None)),
        )
    if kind == "url":
        return _KindSpec(Memo.canonical_url, (Memo.type == MemoType.RESOURCE,))
    if kind == "word":
        return _KindSpec(Memo.normalized_lemma, (Memo.type == MemoType.WORD,))
    raise DuplicateGroupError(f"未知的重复类型：{kind}")


def key_hash(key: str) -> str:
    """分组键的 SHA-256，用于忽略记录。"""

    return hashlib.sha256(key.encode("utf-8")).hexdigest()


def _base_filters(user_id: str, kind: DuplicateKind) -> list[ColumnElement[bool]]:
    spec = _spec(kind)
    return [
        Memo.user_id == user_id,
        Memo.status != MemoStatus.TRASHED,
        spec.column.is_not(None),
        spec.column != "",
        *spec.filters,
    ]


def _ignored_hashes(session: Session, user_id: str, kind: DuplicateKind) -> set[str]:
    return set(
        session.scalars(
            select(DuplicateIgnore.key_hash).where(
                DuplicateIgnore.user_id == user_id,
                DuplicateIgnore.kind == kind,
            )
        )
    )


def _group_keys(
    session: Session, user_id: str, kind: DuplicateKind
) -> list[tuple[str, int]]:
    """当前类型下所有重复组（排除已忽略的），按条目数倒序、键升序。"""

    column = _spec(kind).column
    rows = session.execute(
        select(column, func.count(Memo.id))
        .where(*_base_filters(user_id, kind))
        .group_by(column)
        .having(func.count(Memo.id) > 1)
    ).all()
    ignored = _ignored_hashes(session, user_id, kind)
    groups = [
        (str(key), int(count))
        for key, count in rows
        if key_hash(str(key)) not in ignored
    ]
    groups.sort(key=lambda item: (-item[1], item[0]))
    return groups


def _group_memos(
    session: Session,
    user_id: str,
    kind: DuplicateKind,
    key: str,
    limit: int | None = GROUP_ITEM_LIMIT,
) -> list[Memo]:
    query = (
        select(Memo)
        .where(*_base_filters(user_id, kind), _spec(kind).column == key)
        .order_by(Memo.created_at, Memo.id)
    )
    if limit is not None:
        query = query.limit(limit)
    return list(session.scalars(query))


def _item_view(memo: Memo) -> dict[str, object]:
    excerpt = " ".join((memo.body or "").split())
    return {
        "id": memo.id,
        "type": memo.type.value if isinstance(memo.type, MemoType) else memo.type,
        "title": memo.title,
        "body_excerpt": excerpt[:160],
        "source_url": memo.source_url,
        "tags": list(memo.tags or []),
        "collections": list(memo.collections or []),
        "resource_category": memo.resource_category,
        "resource_category_label": memo.resource_category_label,
        "resource_categories": list(memo.resource_categories or []),
        "word_meaning": memo.word_meaning,
        "image_size_bytes": memo.image_size_bytes,
        "starred": memo.starred,
        "version": memo.version,
        "created_at": _iso(memo.created_at),
        "updated_at": _iso(memo.updated_at),
    }


def _iso(value: datetime | None) -> str | None:
    if value is None:
        return None
    resolved = value if value.tzinfo else value.replace(tzinfo=UTC)
    return resolved.astimezone(UTC).isoformat().replace("+00:00", "Z")


def duplicate_counts(session: Session, user_id: str) -> dict[str, int]:
    """各类型的重复组数量。"""

    return {kind: len(_group_keys(session, user_id, kind)) for kind in DUPLICATE_KINDS}


def list_duplicate_groups(
    session: Session,
    user_id: str,
    kind: DuplicateKind | None = None,
    offset: int = 0,
    limit: int = 10,
) -> dict[str, object]:
    """分页列出重复组；不传类型时依次列出图片、网址、单词。"""

    kinds: Sequence[DuplicateKind] = (kind,) if kind else DUPLICATE_KINDS
    all_groups: list[tuple[DuplicateKind, str, int]] = []
    counts: dict[str, int] = {}
    for current in DUPLICATE_KINDS:
        keys = _group_keys(session, user_id, current)
        counts[current] = len(keys)
        if current in kinds:
            all_groups.extend((current, key, count) for key, count in keys)
    page = all_groups[offset : offset + limit]
    groups = [
        {
            "kind": group_kind,
            "key": key,
            "count": count,
            "items": [
                _item_view(memo)
                for memo in _group_memos(session, user_id, group_kind, key)
            ],
        }
        for group_kind, key, count in page
    ]
    return {
        "groups": groups,
        "total_count": len(all_groups),
        "counts": counts,
        "offset": offset,
        "limit": limit,
    }


def _merge_lists(target: list[str] | None, *sources: list[str] | None) -> list[str]:
    merged: list[str] = []
    seen: set[str] = set()
    for values in (target, *sources):
        for value in values or []:
            folded = value.casefold() if isinstance(value, str) else value
            if folded in seen:
                continue
            seen.add(folded)
            merged.append(value)
    return merged


def _merge_into(primary: Memo, others: list[Memo]) -> None:
    """把其余条目的标签、分类、备注合并进保留项，不丢原有信息。"""

    primary.tags = _merge_lists(primary.tags, *(memo.tags for memo in others))
    primary.collections = _merge_lists(
        primary.collections, *(memo.collections for memo in others)
    )
    primary.resource_categories = _merge_lists(
        primary.resource_categories,
        *(memo.resource_categories for memo in others),
    )
    if not primary.resource_category:
        for memo in others:
            if memo.resource_category:
                primary.resource_category = memo.resource_category
                primary.resource_category_label = memo.resource_category_label
                primary.resource_category_status = memo.resource_category_status
                primary.resource_category_source = memo.resource_category_source
                break
    for memo in others:
        if memo.body and memo.body.strip() != (primary.body or "").strip():
            primary.body = append_unique_text(primary.body, memo.body) or ""
        if primary.type == MemoType.WORD:
            primary.word_meaning = append_unique_text(
                primary.word_meaning,
                memo.word_meaning,
            )
            primary.word_example = append_unique_text(
                primary.word_example,
                memo.word_example,
            )
            if not primary.word_phonetic and memo.word_phonetic:
                primary.word_phonetic = memo.word_phonetic
        if not primary.source_title and memo.source_title:
            primary.source_title = memo.source_title
        primary.starred = primary.starred or memo.starred
    primary.version += 1


def _trash(memo: Memo) -> None:
    previous = memo.status
    memo.status = MemoStatus.TRASHED
    _apply_trash_status_side_effects(memo, previous)
    memo.version += 1


def resolve_duplicate_group(
    session: Session,
    user_id: str,
    *,
    kind: DuplicateKind,
    key: str,
    action: DuplicateAction,
    versions: dict[str, int],
    keep_id: str | None = None,
    delete_ids: list[str] | None = None,
    confirm: bool = False,
    audio_directory: Path | None = None,
    image_directory: Path | None = None,
) -> dict[str, object]:
    """按所选方式处理一个重复组，返回处理结果。"""

    if action == "ignore":
        session.add(
            DuplicateIgnore(
                id=str(uuid4()),
                user_id=user_id,
                kind=kind,
                key_hash=key_hash(key),
            ),
        )
        try:
            session.commit()
        except IntegrityError:
            session.rollback()
        return {"action": action, "kept_id": None, "trashed_ids": [], "deleted_ids": []}

    members = {
        memo.id: memo for memo in _group_memos(session, user_id, kind, key, None)
    }
    if len(members) < 2:
        raise DuplicateGroupError("这组已经没有重复条目了，请刷新")

    if action == "delete":
        targets = list(dict.fromkeys(delete_ids or []))
        if not confirm:
            raise DuplicateGroupError("永久删除需要二次确认")
        if not targets:
            raise DuplicateGroupError("请选择要删除的条目")
        if any(memo_id not in members for memo_id in targets):
            raise DuplicateGroupError("要删除的条目不在这组重复里")
        if len(targets) >= len(members):
            raise DuplicateGroupError("至少要保留一条，不能把整组删光")
        _check_versions([members[memo_id] for memo_id in targets], versions)
        if audio_directory is None or image_directory is None:
            raise DuplicateGroupError("缺少附件目录配置")
        doomed = [members[memo_id] for memo_id in targets]
        for memo in doomed:
            _trash(memo)
        session.flush()
        deleted = _delete_trash_snapshots(
            session, doomed, audio_directory, image_directory
        )
        if deleted != len(doomed):
            session.rollback()
            raise DuplicateConflictError("部分条目已被修改，请刷新后重试")
        return {
            "action": action,
            "kept_id": None,
            "trashed_ids": [],
            "deleted_ids": targets,
        }

    if not keep_id or keep_id not in members:
        raise DuplicateGroupError("请选择这组里要保留的条目")
    primary = members[keep_id]
    others = [memo for memo_id, memo in members.items() if memo_id != keep_id]
    _check_versions([primary, *others], versions)
    if action == "merge":
        _merge_into(primary, others)
    for memo in others:
        _trash(memo)
    session.commit()
    return {
        "action": action,
        "kept_id": primary.id,
        "trashed_ids": [memo.id for memo in others],
        "deleted_ids": [],
    }


def _check_versions(memos: list[Memo], versions: dict[str, int]) -> None:
    for memo in memos:
        expected = versions.get(memo.id)
        if expected is None or expected != memo.version:
            raise DuplicateConflictError("条目已被修改，请刷新后重试")


def clear_ignored(
    session: Session, user_id: str, kind: DuplicateKind | None = None
) -> int:
    """撤销「不是重复」标记。"""

    query = select(DuplicateIgnore).where(DuplicateIgnore.user_id == user_id)
    if kind:
        query = query.where(DuplicateIgnore.kind == kind)
    rows = list(session.scalars(query))
    for row in rows:
        session.delete(row)
    session.commit()
    return len(rows)
