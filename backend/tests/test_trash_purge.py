"""回收站过期清理和清空的服务层行为：SQL 过滤、分批删除、并发保护。"""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from app import service, trash_service
from app.models import Memo, MemoDeletion
from app.service import (
    _delete_trash_snapshots,
    _expired_trash_condition,
    empty_trash,
    purge_expired_trash,
)
from fastapi.testclient import TestClient
from sqlalchemy import event, func, select
from sqlalchemy.orm import Session

NOW = datetime(2026, 6, 1, 12, 0, 0, tzinfo=UTC)
RETENTION_DAYS = 30
CUTOFF = NOW - timedelta(days=RETENTION_DAYS)


def _user_id(client: TestClient) -> str:
    return str(client.app.state.settings.local_user_id)


def _seed(
    client: TestClient,
    deleted_at: list[datetime | None],
    *,
    user_id: str | None = None,
    updated_at: datetime = NOW,
    status: str = "trashed",
    image_directory: Path | None = None,
) -> list[str]:
    """直接写入回收站条目；给定图片目录时为每条生成附件文件。"""

    owner = user_id or _user_id(client)
    ids = [str(uuid4()) for _ in deleted_at]
    with client.app.state.database.session_factory() as session:
        for memo_id, value in zip(ids, deleted_at, strict=True):
            image_name = None
            if image_directory is not None:
                image_directory.mkdir(parents=True, exist_ok=True)
                image_name = f"{memo_id}.png"
                (image_directory / image_name).write_bytes(b"synthetic")
            session.add(
                Memo(
                    id=memo_id,
                    user_id=owner,
                    client_id=str(uuid4()),
                    type="idea",
                    title="回收站清理",
                    body="",
                    status=status,
                    deleted_at=value,
                    status_before_trash="inbox",
                    image_storage_name=image_name,
                    created_at=updated_at,
                    updated_at=updated_at,
                )
            )
        session.commit()
    return ids


@pytest.fixture
def directories(tmp_path: Path) -> tuple[Path, Path]:
    return tmp_path / "purge-audio", tmp_path / "purge-images"


@pytest.fixture
def session(client: TestClient) -> Iterator[Session]:
    with client.app.state.database.session_factory() as opened:
        yield opened


def _remaining(client: TestClient, ids: list[str]) -> set[str]:
    with client.app.state.database.session_factory() as session:
        return set(session.scalars(select(Memo.id).where(Memo.id.in_(ids))).all())


def _deletions(client: TestClient) -> set[str]:
    with client.app.state.database.session_factory() as session:
        return set(session.scalars(select(MemoDeletion.memo_id)).all())


def test_cutoff_boundary_and_unexpired_items_are_kept(
    client: TestClient,
    session: Session,
    directories: tuple[Path, Path],
) -> None:
    """刚好等于截止时间的删除，晚一秒和未过期的保留。"""

    expired, boundary, later, fresh = _seed(
        client,
        [
            CUTOFF - timedelta(days=1),
            CUTOFF,
            CUTOFF + timedelta(seconds=1),
            NOW,
        ],
    )
    deleted = purge_expired_trash(
        session, *directories, RETENTION_DAYS, now=NOW
    )
    assert deleted == 2
    assert _remaining(client, [expired, boundary, later, fresh]) == {later, fresh}
    assert _deletions(client) == {expired, boundary}


def test_legacy_rows_without_deleted_at_fall_back_to_updated_at(
    client: TestClient,
    session: Session,
    directories: tuple[Path, Path],
) -> None:
    """旧数据没有删除时间时按更新时间判断，非回收站条目不受影响。"""

    old = _seed(client, [None], updated_at=CUTOFF - timedelta(days=1))
    recent = _seed(client, [None], updated_at=NOW)
    active = _seed(
        client, [None], updated_at=CUTOFF - timedelta(days=1), status="active"
    )
    assert purge_expired_trash(session, *directories, RETENTION_DAYS, now=NOW) == 1
    assert _remaining(client, old + recent + active) == set(recent + active)


def test_purge_is_scoped_to_requested_user(
    client: TestClient,
    session: Session,
    directories: tuple[Path, Path],
) -> None:
    """指定用户时只清理该用户，后台全局清理覆盖所有用户。"""

    mine = _seed(client, [CUTOFF - timedelta(days=1)])
    other = _seed(
        client,
        [CUTOFF - timedelta(days=1)],
        user_id="00000000-0000-0000-0000-000000000002",
    )
    assert (
        purge_expired_trash(
            session, *directories, RETENTION_DAYS, user_id=_user_id(client), now=NOW
        )
        == 1
    )
    assert _remaining(client, mine + other) == set(other)
    assert purge_expired_trash(session, *directories, RETENTION_DAYS, now=NOW) == 1
    assert _remaining(client, other) == set()


def test_batches_delete_all_files_and_notifications(
    client: TestClient,
    session: Session,
    directories: tuple[Path, Path],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """批大小小于过期条数时也能全部删除，附件和删除通知一一对应。"""

    monkeypatch.setattr(trash_service, "TRASH_PURGE_BATCH_SIZE", 2)
    audio_directory, image_directory = directories
    expired = _seed(
        client, [CUTOFF - timedelta(days=1)] * 5, image_directory=image_directory
    )
    fresh = _seed(client, [NOW] * 3, image_directory=image_directory)
    assert purge_expired_trash(session, *directories, RETENTION_DAYS, now=NOW) == 5
    assert _remaining(client, expired + fresh) == set(fresh)
    assert _deletions(client) == set(expired)
    assert sorted(path.stem for path in image_directory.iterdir()) == sorted(fresh)


def test_only_expired_rows_are_loaded(
    client: TestClient,
    session: Session,
    directories: tuple[Path, Path],
) -> None:
    """未过期的回收站条目不会被加载到 Python。"""

    _seed(client, [NOW] * 20)
    expired = _seed(client, [CUTOFF - timedelta(days=1)] * 3)
    loaded: list[str] = []

    def count(_session: Session, instance: object) -> None:
        if isinstance(instance, Memo):
            loaded.append(instance.id)

    event.listen(session, "loaded_as_persistent", count)
    try:
        assert (
            purge_expired_trash(session, *directories, RETENTION_DAYS, now=NOW) == 3
        )
    finally:
        event.remove(session, "loaded_as_persistent", count)
    assert sorted(loaded) == sorted(expired)


def test_concurrent_restore_in_batch_is_kept(
    client: TestClient,
    directories: tuple[Path, Path],
) -> None:
    """同批中被并发还原的条目保留且无通知，其他条目照常删除。"""

    audio_directory, image_directory = directories
    ids = _seed(
        client, [CUTOFF - timedelta(days=1)] * 3, image_directory=image_directory
    )
    factory = client.app.state.database.session_factory
    with factory() as purge_session:
        snapshots = list(
            purge_session.scalars(
                select(Memo)
                .where(_expired_trash_condition(CUTOFF))
                .order_by(Memo.id)
            ).all()
        )
        assert len(snapshots) == 3
        restored_id = snapshots[1].id
        with factory() as restore_session:
            restored = restore_session.get(Memo, restored_id)
            restored.status = "inbox"
            restored.deleted_at = None
            restored.version += 1
            restore_session.commit()
        assert (
            _delete_trash_snapshots(
                purge_session, snapshots, audio_directory, image_directory
            )
            == 2
        )
    assert _remaining(client, ids) == {restored_id}
    assert _deletions(client) == set(ids) - {restored_id}
    assert [path.stem for path in image_directory.iterdir()] == [restored_id]


def test_purge_during_sync_emits_deleted_items(client: TestClient) -> None:
    """同步前清理的条目出现在 deleted_items 中，未过期条目保留。"""

    cursor = client.get("/api/v1/sync/changes").json()["cursor"]
    real_now = datetime.now(UTC)
    expired = _seed(client, [real_now - timedelta(days=31)] * 2)
    fresh = _seed(client, [real_now], updated_at=real_now)
    page = client.get("/api/v1/sync/changes", params={"cursor": cursor}).json()
    assert {item["memo_id"] for item in page["deleted_items"]} == set(expired)
    assert {item["id"] for item in page["items"]} == set(fresh)
    assert _remaining(client, expired + fresh) == set(fresh)


def test_empty_trash_beyond_batch_size(
    client: TestClient,
    session: Session,
    directories: tuple[Path, Path],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """清空回收站超过批大小也能全部删除，不影响其他状态和其他用户。"""

    monkeypatch.setattr(trash_service, "TRASH_PURGE_BATCH_SIZE", 2)
    trashed = _seed(client, [NOW] * 5)
    active = _seed(client, [None], status="active")
    other = _seed(
        client, [NOW], user_id="00000000-0000-0000-0000-000000000002"
    )
    assert empty_trash(session, _user_id(client), *directories) == 5
    assert _remaining(client, trashed + active + other) == set(active + other)
    with client.app.state.database.session_factory() as check:
        assert check.scalar(select(func.count()).select_from(MemoDeletion)) == 5
