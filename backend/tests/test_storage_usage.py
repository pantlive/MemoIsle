"""存储空间统计：分类占用、回收站、重复可释放、大文件、预警与账号隔离。"""

from __future__ import annotations

import dataclasses
from datetime import UTC, datetime
from uuid import uuid4

from app.models import ForgetAttachment, ForgetItem, Memo, MemoImage
from app.schemas import MemoStatus, MemoType
from app.storage_usage_service import MB, storage_usage
from fastapi.testclient import TestClient

USER = "00000000-0000-0000-0000-000000000001"
OTHER = "00000000-0000-0000-0000-000000000002"


def _memo(user_id: str, **fields: object) -> Memo:
    defaults: dict[str, object] = {
        "id": str(uuid4()),
        "user_id": user_id,
        "client_id": str(uuid4()),
        "type": MemoType.IMAGE,
        "title": "图",
        "body": "",
        "version": 1,
        "status": MemoStatus.ACTIVE,
    }
    defaults.update(fields)
    return Memo(**defaults)


def _image(memo: Memo, size: int, sha: str, position: int = 0) -> MemoImage:
    return MemoImage(
        id=str(uuid4()),
        memo_id=memo.id,
        user_id=memo.user_id,
        position=position,
        is_cover=position == 0,
        storage_name=f"{uuid4()}.image",
        mime_type="image/png",
        size_bytes=size,
        sha256=sha,
        ocr_status="none",
        auto_tags=[],
    )


def _seed(client: TestClient) -> dict[str, Memo]:
    database = client.app.state.database
    with database.session_factory() as session:
        audio = _memo(
            USER,
            type=MemoType.IDEA,
            audio_storage_name="a.audio",
            audio_size_bytes=8 * MB,
        )
        album = _memo(USER)
        duplicate = _memo(USER)
        trashed = _memo(
            USER,
            status=MemoStatus.TRASHED,
            deleted_at=datetime.now(UTC),
        )
        legacy = _memo(
            USER,
            image_storage_name="legacy.image",
            image_size_bytes=2 * MB,
            image_hash="h-legacy",
        )
        other = _memo(OTHER, image_storage_name="o.image", image_size_bytes=50 * MB)
        session.add_all([audio, album, duplicate, trashed, legacy, other])
        session.flush()
        session.add_all(
            [
                _image(album, 6 * MB, "h1"),
                _image(album, 1 * MB, "h2", position=1),
                _image(duplicate, 6 * MB, "h1"),
                _image(trashed, 3 * MB, "h3"),
                _image(other, 50 * MB, "h1"),
            ],
        )
        item = ForgetItem(id=str(uuid4()), user_id=USER, title="证件", content="")
        session.add(item)
        session.flush()
        for _ in range(2):
            session.add(
                ForgetAttachment(
                    id=str(uuid4()),
                    item_id=item.id,
                    user_id=USER,
                    kind="file",
                    storage_name=f"{uuid4()}.bin",
                    original_name="scan.pdf",
                    mime="application/pdf",
                    size=MB,
                    sha256="f1",
                    position=0,
                ),
            )
        session.commit()
        return {"audio": audio, "album": album, "other": other}


def test_usage_totals_and_isolation(client: TestClient) -> None:
    _seed(client)
    body = client.get("/api/v1/storage/usage", params={"large_min_mb": 5}).json()
    categories = body["categories"]
    assert categories["audio"] == {"bytes": 8 * MB, "count": 1}
    # 6+1+6+3 来自附件表，2 来自只有单图字段的旧条目；其他账号的 50MB 不计入。
    assert categories["image"] == {"bytes": 18 * MB, "count": 5}
    assert categories["attachment"] == {"bytes": 2 * MB, "count": 2}
    assert body["total_bytes"] == 28 * MB
    assert body["trash"]["bytes"] == 3 * MB
    assert body["duplicates"]["image_bytes"] == 6 * MB
    assert body["duplicates"]["attachment_bytes"] == MB
    assert body["duplicates"]["total_bytes"] == 7 * MB
    sizes = [entry["size_bytes"] for entry in body["large_files"]]
    assert sizes == sorted(sizes, reverse=True)
    assert sizes == [8 * MB, 6 * MB, 6 * MB]
    assert body["quota"]["warning"] is None


def test_large_file_kind_filter(client: TestClient) -> None:
    _seed(client)
    body = client.get(
        "/api/v1/storage/usage",
        params={"large_min_mb": 0.5, "large_kind": "attachment"},
    ).json()
    assert {entry["kind"] for entry in body["large_files"]} == {"attachment"}
    assert len(body["large_files"]) == 2


def test_quota_warning(client: TestClient) -> None:
    _seed(client)
    database = client.app.state.database
    settings = client.app.state.settings
    with database.session_factory() as session:
        near = storage_usage(
            session, USER, dataclasses.replace(settings, storage_quota_mb=30)
        )
        over = storage_usage(
            session, USER, dataclasses.replace(settings, storage_quota_mb=20)
        )
    assert near["quota"]["warning"] == "near_limit"
    assert over["quota"]["warning"] == "exceeded"


def test_cleanup_moves_to_trash_and_skips_foreign(client: TestClient) -> None:
    memos = _seed(client)
    response = client.post(
        "/api/v1/storage/cleanup",
        json={
            "items": [
                {"memo_id": memos["audio"].id, "expected_version": 1},
                {"memo_id": memos["other"].id, "expected_version": 1},
            ],
        },
    )
    assert response.status_code == 200
    assert response.json() == {
        "trashed": [memos["audio"].id],
        "skipped": [memos["other"].id],
    }
    body = client.get("/api/v1/storage/usage").json()
    assert body["trash"]["bytes"] == 11 * MB
