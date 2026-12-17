"""多图收藏：追加、排序、封面、删除、逐张 OCR、迁移回填与旧客户端兼容。"""

from __future__ import annotations

import io
import sqlite3
from datetime import timedelta
from pathlib import Path
from uuid import uuid4

import sqlalchemy as sa
from app.database import Database
from app.image_ocr_service import recognize_image_ocr
from app.migrations.runner import head_revision, upgrade_database
from app.service import purge_orphan_attachment_files
from fastapi.testclient import TestClient
from PIL import Image

USER = "00000000-0000-0000-0000-000000000001"


def png(color: tuple[int, int, int]) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (8, 6), color).save(buffer, format="PNG")
    return buffer.getvalue()


def create_image_memo(client: TestClient) -> dict[str, object]:
    response = client.post(
        "/api/v1/memos",
        json={"client_id": str(uuid4()), "type": "image", "body": "", "title": "相册"},
    )
    assert response.status_code == 201, response.text
    return response.json()


def append(
    client: TestClient, memo: dict[str, object], content: bytes
) -> dict[str, object]:
    response = client.post(
        f"/api/v1/memos/{memo['id']}/images",
        params={"expected_version": memo["version"]},
        content=content,
        headers={"content-type": "image/png"},
    )
    assert response.status_code == 200, response.text
    return response.json()


def test_append_reorder_cover_and_delete(client: TestClient) -> None:
    memo = create_image_memo(client)
    memo = append(client, memo, png((255, 0, 0)))
    memo = append(client, memo, png((0, 255, 0)))
    memo = append(client, memo, png((0, 0, 255)))
    images = memo["images"]
    assert [image["position"] for image in images] == [0, 1, 2]
    assert [image["is_cover"] for image in images] == [True, False, False]
    # 旧字段镜像封面图。
    assert memo["image_hash"] == images[0]["sha256"]

    file = client.get(f"/api/v1/memos/{memo['id']}/images/{images[1]['id']}")
    assert file.status_code == 200
    assert file.content == png((0, 255, 0))
    thumb = client.get(f"/api/v1/memos/{memo['id']}/images/{images[1]['id']}/thumbnail")
    assert thumb.status_code == 200

    reordered = client.put(
        f"/api/v1/memos/{memo['id']}/images/order",
        json={
            "expected_version": memo["version"],
            "order": [images[2]["id"], images[0]["id"], images[1]["id"]],
            "cover_id": images[1]["id"],
        },
    )
    assert reordered.status_code == 200, reordered.text
    memo = reordered.json()
    assert [image["id"] for image in memo["images"]] == [
        images[2]["id"],
        images[0]["id"],
        images[1]["id"],
    ]
    assert memo["image_hash"] == images[1]["sha256"]
    # 旧接口读到的是封面图。
    assert client.get(f"/api/v1/memos/{memo['id']}/image").content == png((0, 255, 0))

    bad = client.put(
        f"/api/v1/memos/{memo['id']}/images/order",
        json={"expected_version": memo["version"], "order": [images[0]["id"]]},
    )
    assert bad.status_code == 422

    deleted = client.delete(
        f"/api/v1/memos/{memo['id']}/images/{images[1]['id']}",
        params={"expected_version": memo["version"]},
    )
    assert deleted.status_code == 200
    memo = deleted.json()
    assert len(memo["images"]) == 2
    assert memo["images"][0]["is_cover"] is True
    assert memo["image_hash"] == images[2]["sha256"]

    stale = client.delete(
        f"/api/v1/memos/{memo['id']}/images/{images[0]['id']}",
        params={"expected_version": 1},
    )
    assert stale.status_code == 409


def test_legacy_upload_replaces_only_cover(client: TestClient) -> None:
    memo = create_image_memo(client)
    memo = append(client, memo, png((1, 1, 1)))
    memo = append(client, memo, png((2, 2, 2)))
    second_id = memo["images"][1]["id"]
    response = client.post(
        f"/api/v1/memos/{memo['id']}/image",
        params={"expected_version": memo["version"]},
        content=png((3, 3, 3)),
        headers={"content-type": "image/png"},
    )
    assert response.status_code == 200, response.text
    updated = response.json()
    assert len(updated["images"]) == 2
    assert updated["images"][1]["id"] == second_id
    assert client.get(f"/api/v1/memos/{memo['id']}/image").content == png((3, 3, 3))


def test_ocr_per_image_aggregates(client: TestClient) -> None:
    memo = create_image_memo(client)
    memo = append(client, memo, png((10, 0, 0)))
    memo = append(client, memo, png((0, 10, 0)))
    database = client.app.state.database
    settings = client.app.state.settings
    import dataclasses

    local_settings = dataclasses.replace(settings, image_ocr_provider="local")
    texts = iter(["第一张发票", "第二张合同"])
    with database.session_factory() as session:
        result = recognize_image_ocr(
            session,
            USER,
            memo["id"],
            local_settings,
            local_extractor=lambda _bytes, _languages: next(texts),
        )
        assert result.image_ocr_status == "ready"
        assert result.image_ocr_text == "第一张发票\n\n第二张合同"
        assert [row.ocr_text for row in result.images] == ["第一张发票", "第二张合同"]
    found = client.get("/api/v1/memos", params={"q": "合同"}).json()["items"]
    assert [item["id"] for item in found] == [memo["id"]]
    assert "ocr" in found[0]["search_match"]["sources"]


def test_trash_purge_and_orphan_cleanup_keep_files_consistent(
    client: TestClient,
) -> None:
    memo = create_image_memo(client)
    memo = append(client, memo, png((5, 5, 5)))
    memo = append(client, memo, png((6, 6, 6)))
    image_dir: Path = client.app.state.settings.image_directory
    names = sorted(path.name for path in image_dir.iterdir())
    assert len(names) == 4
    database = client.app.state.database
    with database.session_factory() as session:
        removed = purge_orphan_attachment_files(
            session,
            client.app.state.settings.audio_directory,
            image_dir,
            min_age=timedelta(seconds=-1),
        )
    # 非封面图只记录在图片表里，不能被当成孤立文件删掉。
    assert removed == 0
    trashed = client.delete(
        f"/api/v1/memos/{memo['id']}",
        params={"expected_version": memo["version"]},
    )
    assert trashed.status_code == 200
    assert client.delete("/api/v1/memos/trash").status_code == 200
    assert list(image_dir.iterdir()) == []
    with database.engine.connect() as connection:
        assert (
            connection.execute(sa.text("SELECT count(*) FROM memo_image")).scalar() == 0
        )


def test_migration_backfills_single_images(tmp_path: Path) -> None:
    path = tmp_path / "legacy.db"
    database = Database(f"sqlite+pysqlite:///{path}")
    database.create_schema()
    with database.engine.begin() as connection:
        connection.execute(sa.text("DELETE FROM memo_image"))
        connection.execute(sa.text("UPDATE alembic_version SET version_num = '0002'"))
        connection.execute(sa.text("DROP TABLE memo_image"))
        connection.execute(sa.text("DROP TABLE duplicate_ignore"))
        connection.execute(
            sa.text(
                "INSERT INTO memo (id, user_id, client_id, type, title, body, "
                "resource_metadata_status, resource_category_status, "
                "resource_ai_review_required, resource_ai_auto_pending, "
                "resource_ai_confirmation_pending, resource_categories, "
                "resource_auto_tags, resource_title_user_defined, "
                "resource_import_tags, "
                "link_health_status, link_consecutive_failures, familiarity, "
                "review_count, image_storage_name, image_mime_type, image_size_bytes, "
                "image_hash, image_ocr_text, image_ocr_status, image_auto_tags, "
                "transcript_status, tags, collections, starred, resource_open_count, "
                "resource_quick_access_hidden, status, version, change_seq, "
                "created_at, "
                "updated_at) VALUES ('m1', :user, 'c1', 'image', '旧图', '', 'none', "
                "'none', 0, 0, 0, '[]', '[]', 0, '[]', 'unchecked', 0, 0, 0, "
                "'m1.old.image', 'image/png', 42, 'hash-old', '旧文字', 'ready', "
                "'[\"票据\"]', 'none', '[]', '[]', 0, 0, 0, 'active', 3, 0, "
                "'2026-01-01 00:00:00', '2026-01-01 00:00:00')",
            ),
            {"user": USER},
        )
    result = upgrade_database(database.engine)
    assert result.previous_revision == "0002"
    assert result.current_revision == head_revision()
    with sqlite3.connect(path) as connection:
        rows = connection.execute(
            "SELECT memo_id, position, is_cover, storage_name, size_bytes, sha256, "
            "ocr_text, ocr_status FROM memo_image",
        ).fetchall()
    assert rows == [("m1", 0, 1, "m1.old.image", 42, "hash-old", "旧文字", "ready")]
    # 再跑一次不会重复回填。
    assert upgrade_database(database.engine).upgraded is False
    database.dispose()


def test_sync_payload_contains_images(client: TestClient) -> None:
    memo = create_image_memo(client)
    append(client, memo, png((9, 9, 9)))
    body = client.get("/api/v1/sync/changes").json()
    item = next(row for row in body["items"] if row["id"] == memo["id"])
    assert len(item["images"]) == 1
    assert item["image_hash"] == item["images"][0]["sha256"]
