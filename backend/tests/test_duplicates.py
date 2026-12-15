"""重复收藏统一整理：分组、筛选、合并保留信息、保留、忽略与确认删除。"""

from __future__ import annotations

from uuid import uuid4

from app.models import Memo
from app.schemas import MemoStatus, MemoType
from fastapi.testclient import TestClient

USER = "00000000-0000-0000-0000-000000000001"
OTHER = "00000000-0000-0000-0000-000000000002"


def _create(client: TestClient, **fields: object) -> dict[str, object]:
    payload = {"client_id": str(uuid4()), "body": "", "allow_duplicate": True, **fields}
    response = client.post("/api/v1/memos", json=payload)
    assert response.status_code == 201, response.text
    return response.json()


def _resource(client: TestClient, url: str, **fields: object) -> dict[str, object]:
    fields.setdefault("body", "网页")
    return _create(client, type="resource", source_url=url, **fields)


def _add_images(
    client: TestClient, user_id: str, image_hash: str, count: int
) -> list[str]:
    ids = []
    with client.app.state.database.session_factory() as session:
        for index in range(count):
            memo = Memo(
                id=str(uuid4()),
                user_id=user_id,
                client_id=str(uuid4()),
                type=MemoType.IMAGE,
                title=f"图{index}",
                body="",
                version=1,
                status=MemoStatus.ACTIVE,
                image_storage_name=f"{uuid4()}.image",
                image_hash=image_hash,
                image_size_bytes=10,
            )
            session.add(memo)
            ids.append(memo.id)
        session.commit()
    return ids


def _groups(client: TestClient, kind: str | None = None) -> dict[str, object]:
    params = {"kind": kind} if kind else {}
    response = client.get("/api/v1/duplicates", params=params)
    assert response.status_code == 200, response.text
    return response.json()


def test_groups_by_kind_and_isolation(client: TestClient) -> None:
    _resource(client, "https://example.com/a#top")
    _resource(client, "https://EXAMPLE.com/a")
    _create(client, type="word", title="Running", body="跑")
    _create(client, type="word", title="running", body="跑步")
    _add_images(client, USER, "hash-1", 2)
    _add_images(client, OTHER, "hash-1", 3)
    data = _groups(client)
    assert data["counts"] == {"image": 1, "url": 1, "word": 1}
    assert {group["kind"] for group in data["groups"]} == {"image", "url", "word"}
    images = _groups(client, "image")
    assert [group["count"] for group in images["groups"]] == [2]
    assert [group["kind"] for group in _groups(client, "url")["groups"]] == ["url"]


def test_merge_keeps_tags_categories_and_notes(client: TestClient) -> None:
    first = _resource(
        client,
        "https://example.com/doc",
        tags=["读书"],
        collections=["收藏夹A"],
        body="第一份备注",
    )
    second = _resource(
        client,
        "https://EXAMPLE.com:443/doc",
        tags=["工作"],
        collections=["收藏夹B"],
        body="第二份备注",
        starred=True,
    )
    group = _groups(client, "url")["groups"][0]
    response = client.post(
        "/api/v1/duplicates/resolve",
        json={
            "kind": "url",
            "key": group["key"],
            "action": "merge",
            "keep_id": first["id"],
            "versions": {
                first["id"]: first["version"],
                second["id"]: second["version"],
            },
        },
    )
    assert response.status_code == 200, response.text
    assert response.json()["trashed_ids"] == [second["id"]]
    kept = client.get(f"/api/v1/memos/{first['id']}").json()
    assert kept["tags"] == ["读书", "工作"]
    assert kept["collections"] == ["收藏夹A", "收藏夹B"]
    assert "第一份备注" in kept["body"] and "第二份备注" in kept["body"]
    assert kept["starred"] is True
    assert kept["version"] == first["version"] + 1
    trashed = client.get(f"/api/v1/memos/{second['id']}").json()
    assert trashed["status"] == "trashed"
    assert _groups(client, "url")["counts"]["url"] == 0


def test_keep_without_merge_and_version_conflict(client: TestClient) -> None:
    first = _create(client, type="word", title="apple", body="苹果", tags=["水果"])
    second = _create(client, type="word", title="Apple", body="苹果公司", tags=["公司"])
    key = _groups(client, "word")["groups"][0]["key"]
    stale = client.post(
        "/api/v1/duplicates/resolve",
        json={
            "kind": "word",
            "key": key,
            "action": "keep",
            "keep_id": first["id"],
            "versions": {first["id"]: first["version"], second["id"]: 99},
        },
    )
    assert stale.status_code == 409
    response = client.post(
        "/api/v1/duplicates/resolve",
        json={
            "kind": "word",
            "key": key,
            "action": "keep",
            "keep_id": first["id"],
            "versions": {
                first["id"]: first["version"],
                second["id"]: second["version"],
            },
        },
    )
    assert response.status_code == 200
    kept = client.get(f"/api/v1/memos/{first['id']}").json()
    assert kept["tags"] == ["水果"]
    assert kept["version"] == first["version"]


def test_ignore_hides_group_until_cleared(client: TestClient) -> None:
    _add_images(client, USER, "hash-ignore", 2)
    response = client.post(
        "/api/v1/duplicates/resolve",
        json={"kind": "image", "key": "hash-ignore", "action": "ignore"},
    )
    assert response.status_code == 200
    assert _groups(client, "image")["counts"]["image"] == 0
    assert client.delete("/api/v1/duplicates/ignored").json()["cleared_count"] == 1
    assert _groups(client, "image")["counts"]["image"] == 1


def test_delete_requires_confirmation_and_cannot_remove_all(client: TestClient) -> None:
    ids = _add_images(client, USER, "hash-del", 3)
    base = {
        "kind": "image",
        "key": "hash-del",
        "action": "delete",
        "versions": {i: 1 for i in ids},
    }
    assert (
        client.post(
            "/api/v1/duplicates/resolve",
            json={**base, "delete_ids": ids[1:]},
        ).status_code
        == 400
    )
    assert (
        client.post(
            "/api/v1/duplicates/resolve",
            json={**base, "delete_ids": ids, "confirm": True},
        ).status_code
        == 400
    )
    foreign = _add_images(client, OTHER, "hash-del", 1)
    assert (
        client.post(
            "/api/v1/duplicates/resolve",
            json={**base, "delete_ids": foreign, "confirm": True},
        ).status_code
        == 400
    )
    response = client.post(
        "/api/v1/duplicates/resolve",
        json={**base, "delete_ids": ids[1:], "confirm": True},
    )
    assert response.status_code == 200, response.text
    assert response.json()["deleted_ids"] == ids[1:]
    for memo_id in ids[1:]:
        assert client.get(f"/api/v1/memos/{memo_id}").status_code == 404
    assert client.get(f"/api/v1/memos/{ids[0]}").status_code == 200
