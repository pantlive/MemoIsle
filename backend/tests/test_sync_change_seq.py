"""按变更序号增量同步：并发提交、多页、删除、断点续传与重复请求。"""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import uuid4

from app.database import commit_with_retry
from app.memo_deletion_service import sync_change_page, sync_change_seq_page
from app.models import Memo, SyncChangeCounter
from app.service import record_resource_open
from fastapi.testclient import TestClient
from sqlalchemy import select, update

SYNC_URL = "/api/v1/sync/changes"


def _user_id(client: TestClient) -> str:
    return client.app.state.settings.local_user_id


def _create_idea(client: TestClient, body: str = "序号同步") -> dict[str, object]:
    response = client.post(
        "/api/v1/memos",
        json={"client_id": str(uuid4()), "type": "idea", "body": body},
    )
    assert response.status_code == 201
    return response.json()


def _sync_all(
    client: TestClient,
    change_seq: int = 0,
    change_seq_id: str | None = None,
    limit: int = 100,
) -> tuple[list[dict[str, object]], list[dict[str, object]], int, str | None]:
    """像客户端一样逐页拉取到 has_more=False，返回累积结果和最终游标。"""

    items: list[dict[str, object]] = []
    deleted: list[dict[str, object]] = []
    for _ in range(1000):
        params: dict[str, object] = {"change_seq": change_seq, "limit": limit}
        if change_seq_id:
            params["change_seq_id"] = change_seq_id
        response = client.get(SYNC_URL, params=params)
        assert response.status_code == 200
        page = response.json()
        items.extend(page["items"])
        deleted.extend(page["deleted_items"])
        change_seq, change_seq_id = page["change_seq"], page["change_seq_id"]
        if not page["has_more"]:
            return items, deleted, change_seq, change_seq_id
    raise AssertionError("同步没有结束")


def _new_memo(user_id: str, title: str) -> Memo:
    return Memo(
        id=str(uuid4()),
        user_id=user_id,
        client_id=str(uuid4()),
        type="idea",
        title=title,
        body="",
    )


def test_uncommitted_write_is_not_skipped_by_concurrent_sync(
    client: TestClient,
) -> None:
    """A 已 flush 未提交时 B 同步推进游标；A 提交后下一次同步仍能拿到。

    这正是旧时间游标会漏掉的场景：A 的 updated_at 早于 B 的游标时间。
    """

    database = client.app.state.database
    user_id = _user_id(client)
    _create_idea(client, "已有条目")
    _, _, seq, seq_id = _sync_all(client)
    legacy = client.get(SYNC_URL).json()
    legacy_start = datetime.fromisoformat(legacy["cursor"])

    writer = database.session_factory()
    try:
        memo = _new_memo(user_id, "慢事务")
        writer.add(memo)
        writer.flush()  # 已领号、写锁仍被持有，但还没提交。

        # 旧时间游标：空页把游标推进到「现在」，已晚于慢事务的 updated_at。
        with database.session_factory() as reader:
            legacy_cursor = sync_change_page(
                reader, user_id, legacy_start, legacy["cursor_id"], 100,
            ).cursor
        assert legacy_cursor > memo.updated_at.replace(tzinfo=UTC)

        # 序号游标：读者看不到未提交的号，游标原地不动。
        with database.session_factory() as reader:
            page = sync_change_seq_page(reader, user_id, seq, seq_id, 100)
        assert page.items == [] and not page.has_more
        assert page.change_seq == seq and str(page.change_seq_id) == seq_id
        writer.commit()
    finally:
        writer.close()

    items, _, _, _ = _sync_all(client, seq, seq_id)
    assert [item["id"] for item in items] == [memo.id]
    # 旧游标在这种情况下会漏掉，说明测试确实覆盖了原问题。
    with database.session_factory() as reader:
        legacy_page = sync_change_page(reader, user_id, legacy_cursor, None, 100)
    assert memo.id not in {str(item.id) for item in legacy_page.items}


def test_bulk_update_shared_seq_pages_without_gaps_or_duplicates(
    client: TestClient,
) -> None:
    """一次批量 UPDATE 让多条共享同一序号，limit=2 分页既不漏也不重复。"""

    database = client.app.state.database
    user_id = _user_id(client)
    ids = [_create_idea(client, f"条目 {index}")["id"] for index in range(7)]
    _, _, seq, seq_id = _sync_all(client)
    with database.session_factory() as session:
        session.execute(
            update(Memo)
            .where(Memo.user_id == user_id)
            .values(title="批量改名", version=Memo.version + 1)
        )
        session.commit()
        seqs = set(session.scalars(select(Memo.change_seq)).all())
    assert len(seqs) == 1 and seqs.pop() > seq

    items, _, _, _ = _sync_all(client, seq, seq_id, limit=2)
    assert sorted(item["id"] for item in items) == sorted(ids)
    assert len(items) == len(ids)
    assert {item["title"] for item in items} == {"批量改名"}


def test_full_sync_includes_legacy_rows_with_zero_seq(client: TestClient) -> None:
    """升级前的数据序号都是 0，首次传 change_seq=0 仍能完整遍历。"""

    database = client.app.state.database
    ids = [_create_idea(client)["id"] for _ in range(5)]
    with database.session_factory() as session:
        session.connection().exec_driver_sql("UPDATE memo SET change_seq = 0")
        session.commit()
    items, _, seq, _ = _sync_all(client, limit=2)
    assert sorted(item["id"] for item in items) == sorted(ids)
    assert seq == 0


def test_deletion_is_synced_by_seq(client: TestClient) -> None:
    """永久删除通过同事务写入的删除通知同步，序号晚于之前的修改。"""

    memo = _create_idea(client)
    _, _, seq, seq_id = _sync_all(client)
    trashed = client.delete(
        f"/api/v1/memos/{memo['id']}",
        params={"expected_version": memo["version"]},
    ).json()
    response = client.delete(
        f"/api/v1/memos/{memo['id']}/permanent",
        params={"expected_version": trashed["version"]},
    )
    assert response.status_code == 200
    items, deleted, _, _ = _sync_all(client, seq, seq_id)
    assert items == []
    assert [item["memo_id"] for item in deleted] == [memo["id"]]


def test_interrupted_and_repeated_sync_is_resumable_and_idempotent(
    client: TestClient,
) -> None:
    """中途断开后用上一页游标继续；同一游标重复请求结果一致。"""

    ids = [_create_idea(client, f"条目 {index}")["id"] for index in range(5)]
    first = client.get(SYNC_URL, params={"change_seq": 0, "limit": 2}).json()
    assert first["has_more"]
    resume = {
        "change_seq": first["change_seq"],
        "change_seq_id": first["change_seq_id"],
        "limit": 2,
    }
    second = client.get(SYNC_URL, params=resume).json()
    again = client.get(SYNC_URL, params=resume).json()
    assert [item["id"] for item in second["items"]] == [
        item["id"] for item in again["items"]
    ]
    assert (second["change_seq"], second["change_seq_id"]) == (
        again["change_seq"],
        again["change_seq_id"],
    )
    rest, _, seq, seq_id = _sync_all(
        client, second["change_seq"], second["change_seq_id"], limit=2
    )
    seen = [item["id"] for item in first["items"] + second["items"] + rest]
    assert sorted(seen) == sorted(ids) and len(seen) == len(ids)

    # 没有新变更时游标原样返回，不会被推进到「当前时间」之类的位置。
    idle = client.get(
        SYNC_URL, params={"change_seq": seq, "change_seq_id": seq_id}
    ).json()
    assert idle["items"] == [] and idle["deleted_items"] == []
    assert (idle["change_seq"], idle["change_seq_id"]) == (seq, seq_id)


def test_edits_batch_and_status_changes_advance_seq(client: TestClient) -> None:
    """ORM 修改、批量操作和打开统计（批量 UPDATE）都会推进序号。"""

    memo = _create_idea(client)
    _, _, seq, seq_id = _sync_all(client)

    patched = client.patch(
        f"/api/v1/memos/{memo['id']}",
        json={"expected_version": memo["version"], "body": "编辑后"},
    )
    assert patched.status_code == 200
    items, _, seq, seq_id = _sync_all(client, seq, seq_id)
    assert [(item["id"], item["body"]) for item in items] == [(memo["id"], "编辑后")]

    batch = client.post(
        "/api/v1/memos/batch",
        json={
            "action": "trash",
            "items": [
                {"memo_id": memo["id"], "expected_version": patched.json()["version"]},
            ],
        },
    )
    assert batch.status_code == 200 and batch.json()["updated_count"] == 1
    items, _, seq, seq_id = _sync_all(client, seq, seq_id)
    assert [(item["id"], item["status"]) for item in items] == [
        (memo["id"], "trashed")
    ]

    restored = client.post(f"/api/v1/memos/{memo['id']}/restore", params={
        "expected_version": items[0]["version"],
    })
    assert restored.status_code == 200
    items, _, seq, seq_id = _sync_all(client, seq, seq_id)
    assert [item["id"] for item in items] == [memo["id"]]
    assert items[0]["status"] != "trashed"

    with client.app.state.database.session_factory() as session:
        before = session.get(SyncChangeCounter, 1).value
        session.execute(
            update(Memo).where(Memo.id == memo["id"]).values(starred=True)
        )
        session.commit()
        assert session.get(SyncChangeCounter, 1).value == before + 1


def test_commit_with_retry_reassigns_seq_after_replay(client: TestClient) -> None:
    """锁冲突回滚后重放，序号重新领取并且仍能被同步到。"""

    database = client.app.state.database
    user_id = _user_id(client)
    _, _, seq, seq_id = _sync_all(client)

    session = database.session_factory()
    original_commit = session.commit
    calls = {"count": 0}

    def flaky_commit() -> None:
        calls["count"] += 1
        if calls["count"] == 1:
            session.flush()
            from sqlalchemy.exc import OperationalError

            raise OperationalError("COMMIT", {}, Exception("database is locked"))
        original_commit()

    session.commit = flaky_commit  # type: ignore[method-assign]
    try:
        memo = _new_memo(user_id, "重放")
        session.add(memo)
        commit_with_retry(session)
    finally:
        session.close()
    assert calls["count"] == 2

    items, _, _, _ = _sync_all(client, seq, seq_id)
    assert [item["id"] for item in items] == [memo.id]
    with database.session_factory() as reader:
        stored = reader.get(Memo, memo.id)
        counter = reader.get(SyncChangeCounter, 1).value
    assert 0 < stored.change_seq <= counter


def test_record_resource_open_keeps_updated_at(client: TestClient) -> None:
    """打开统计推进序号但仍不改动 updated_at 和版本号。"""

    database = client.app.state.database
    user_id = _user_id(client)
    with database.session_factory() as session:
        memo = _new_memo(user_id, "资料")
        memo.type = "resource"
        memo.source_url = "https://example.com/a"
        session.add(memo)
        session.commit()
        session.refresh(memo)
        before = (memo.updated_at, memo.version, memo.change_seq)
        opened = record_resource_open(session, user_id, memo.id)
        assert (opened.updated_at, opened.version) == before[:2]
        assert opened.change_seq > before[2]
        assert opened.resource_open_count == 1


def test_legacy_time_cursor_response_unchanged(client: TestClient) -> None:
    """旧客户端不带 change_seq 时仍走时间游标，响应不含序号字段值。"""

    _create_idea(client)
    page = client.get(SYNC_URL).json()
    assert len(page["items"]) == 1
    assert page["change_seq"] is None and page["change_seq_id"] is None
    assert datetime.fromisoformat(page["cursor"])
