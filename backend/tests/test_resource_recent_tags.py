"""最近保存的网页资料关键词接口测试。"""

from __future__ import annotations

from dataclasses import replace
from uuid import uuid4

from app.auth_service import create_dev_session
from fastapi.testclient import TestClient

URL = "/api/v1/resources/recent-tags"


def create(
    client: TestClient,
    tags: list[str],
    *,
    memo_type: str = "resource",
    headers: dict[str, str] | None = None,
) -> dict[str, object]:
    payload: dict[str, object] = {
        "client_id": str(uuid4()),
        "type": memo_type,
        "title": f"标题 {uuid4()}",
        "body": "内容",
        "tags": tags,
    }
    if memo_type == "resource":
        payload["source_url"] = f"https://example.com/{uuid4()}"
    response = client.post("/api/v1/memos", json=payload, headers=headers)
    assert response.status_code == 201
    result: dict[str, object] = response.json()
    return result


def test_recent_tags_newest_first_and_deduplicated(client: TestClient) -> None:
    create(client, ["旧", "共用"])
    create(client, ["共用", "新"])

    assert client.get(URL).json() == ["共用", "新", "旧"]


def test_recent_tags_skip_trash_and_other_types(client: TestClient) -> None:
    create(client, ["保留"])
    create(client, ["想法词"], memo_type="idea")
    trashed = create(client, ["回收站词"])
    response = client.delete(
        f"/api/v1/memos/{trashed['id']}",
        params={"expected_version": trashed["version"]},
    )
    assert response.status_code in (200, 204)

    assert client.get(URL).json() == ["保留"]


def test_recent_tags_respect_limit(client: TestClient) -> None:
    create(client, ["a", "b", "c"])
    create(client, ["d", "e"])

    assert client.get(URL, params={"limit": 3}).json() == ["d", "e", "a"]
    assert client.get(URL, params={"limit": 0}).status_code == 422
    assert client.get(URL, params={"limit": 51}).status_code == 422


def test_recent_tags_are_account_scoped(client: TestClient) -> None:
    create(client, ["我的词"])

    settings = client.app.state.settings
    with client.app.state.database.session_factory() as session:
        token = create_dev_session(
            session, replace(settings, local_user_id=str(uuid4()))
        ).token
    client.app.state.settings = replace(settings, auth_dev_mode=False)
    other = {"Authorization": f"Bearer {token}"}

    assert client.get(URL).status_code == 401
    assert client.get(URL, headers=other).json() == []
