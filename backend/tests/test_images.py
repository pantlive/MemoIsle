"""图片收藏接口测试。"""

from __future__ import annotations

import hashlib
import io
from pathlib import Path
from uuid import uuid4

import pytest
from app.models import Memo
from app.service import MAX_IMAGE_BYTES, ImageValidationError, _decode_image
from fastapi.testclient import TestClient
from PIL import Image


def create_image_memo(client: TestClient, title: str = "测试图片") -> dict[str, object]:
    """创建一条图片收藏测试数据。"""

    response = client.post(
        "/api/v1/memos",
        json={
            "client_id": str(uuid4()),
            "type": "image",
            "title": title,
            "body": "图片收藏备注",
        },
    )
    assert response.status_code == 201
    result: dict[str, object] = response.json()
    return result


def create_idea_memo(client: TestClient) -> dict[str, object]:
    """创建一条非图片类型测试数据。"""

    response = client.post(
        "/api/v1/memos",
        json={
            "client_id": str(uuid4()),
            "type": "idea",
            "body": "这不是图片收藏",
        },
    )
    assert response.status_code == 201
    result: dict[str, object] = response.json()
    return result


def stored_image_paths(client: TestClient, memo_id: str) -> tuple[Path, Path]:
    """按数据库记录取出原图和缩略图的实际路径，文件名每次上传都不同。"""

    image_directory: Path = client.app.state.settings.image_directory
    with client.app.state.database.session_factory() as session:
        memo = session.get(Memo, memo_id)
        assert memo is not None
        assert memo.image_storage_name and memo.image_thumbnail_storage_name
        return (
            image_directory / memo.image_storage_name,
            image_directory / memo.image_thumbnail_storage_name,
        )


def test_upload_and_download_image(client: TestClient) -> None:
    """图片收藏可上传原图和缩略图，并再次读取原图。"""

    created = create_image_memo(client)
    memo_id = str(created["id"])
    buffer = io.BytesIO()
    Image.new("RGB", (320, 180), "#336699").save(buffer, format="PNG")
    image_content = buffer.getvalue()

    uploaded = client.post(
        f"/api/v1/memos/{memo_id}/image",
        params={"expected_version": 1},
        headers={"Content-Type": "image/png"},
        content=image_content,
    )
    assert uploaded.status_code == 200
    payload = uploaded.json()
    assert payload["image_mime_type"] == "image/png"
    assert payload["image_width"] == 320
    assert payload["image_height"] == 180
    assert payload["image_size_bytes"] == len(image_content)
    assert payload["image_hash"] == hashlib.sha256(image_content).hexdigest()
    assert payload["version"] == 2

    image_directory = client.app.state.settings.image_directory
    assert isinstance(image_directory, Path)
    original_path, thumbnail_path = stored_image_paths(client, memo_id)
    assert original_path.parent == image_directory
    assert original_path.is_file()
    assert thumbnail_path.is_file()

    original = client.get(f"/api/v1/memos/{memo_id}/image")
    assert original.status_code == 200
    assert original.content == image_content
    assert original.headers["content-type"].startswith("image/png")

    thumbnail = client.get(f"/api/v1/memos/{memo_id}/image/thumbnail")
    assert thumbnail.status_code == 200
    assert thumbnail.headers["content-type"].startswith("image/webp")
    thumbnail_image = Image.open(io.BytesIO(thumbnail.content))
    assert thumbnail_image.format == "WEBP"


def test_image_upload_rejects_wrong_type_and_invalid_file(
    client: TestClient,
) -> None:
    """非图片条目和伪造图片都不能上传。"""

    idea = create_idea_memo(client)
    wrong_type = client.post(
        f"/api/v1/memos/{idea['id']}/image",
        params={"expected_version": 1},
        headers={"Content-Type": "image/png"},
        content=b"fake-image",
    )
    assert wrong_type.status_code == 422

    created = create_image_memo(client, "伪造图片")
    invalid_file = client.post(
        f"/api/v1/memos/{created['id']}/image",
        params={"expected_version": 1},
        headers={"Content-Type": "image/png"},
        content=b"not-an-image",
    )
    assert invalid_file.status_code == 422
    assert invalid_file.json()["detail"] == "图片文件无效或已损坏"


def test_image_counts_and_permanent_delete(client: TestClient) -> None:
    """图片计入类型统计，永久删除时清理原图和缩略图。"""

    created = create_image_memo(client, "统计和删除图片")
    memo_id = str(created["id"])
    buffer = io.BytesIO()
    Image.new("RGB", (24, 24), "#996633").save(buffer, format="PNG")
    uploaded = client.post(
        f"/api/v1/memos/{memo_id}/image",
        params={"expected_version": 1},
        headers={"Content-Type": "image/png"},
        content=buffer.getvalue(),
    )
    assert uploaded.status_code == 200

    counts = client.get("/api/v1/memos/counts").json()
    assert counts["image_count"] == 1

    image_directory = client.app.state.settings.image_directory
    original_path, thumbnail_path = stored_image_paths(client, memo_id)
    assert original_path.parent == image_directory
    assert original_path.is_file()
    assert thumbnail_path.is_file()

    trashed = client.delete(
        f"/api/v1/memos/{memo_id}",
        params={"expected_version": uploaded.json()["version"]},
    )
    assert trashed.status_code == 200
    deleted = client.delete(
        f"/api/v1/memos/{memo_id}/permanent",
        params={"expected_version": trashed.json()["version"]},
    )
    assert deleted.status_code == 200
    assert original_path.is_file() is False
    assert thumbnail_path.is_file() is False


def test_create_image_memo_allows_empty_body(client: TestClient) -> None:
    """图片收藏可以只有图片，正文允许留空。"""

    response = client.post(
        "/api/v1/memos",
        json={
            "client_id": str(uuid4()),
            "type": "image",
            "title": "旅行照片",
            "body": "",
        },
    )
    assert response.status_code == 201
    payload = response.json()
    assert payload["type"] == "image"
    assert payload["title"] == "旅行照片"
    assert payload["body"] == ""

    untitled = client.post(
        "/api/v1/memos",
        json={
            "client_id": str(uuid4()),
            "type": "image",
            "body": "",
        },
    )
    assert untitled.status_code == 201
    assert untitled.json()["title"] == "图片收藏"

    empty_idea = client.post(
        "/api/v1/memos",
        json={"client_id": str(uuid4()), "type": "idea", "body": ""},
    )
    assert empty_idea.status_code == 422


def test_update_image_note_and_clear(client: TestClient) -> None:
    """图片收藏可以编辑标题备注，也可以把备注清空。"""

    created = create_image_memo(client, "旧标题")
    memo_id = str(created["id"])
    updated = client.patch(
        f"/api/v1/memos/{memo_id}",
        json={
            "expected_version": 1,
            "title": "新标题",
            "body": "新的备注",
        },
    )
    assert updated.status_code == 200
    assert updated.json()["title"] == "新标题"
    assert updated.json()["body"] == "新的备注"
    assert updated.json()["version"] == 2

    cleared = client.patch(
        f"/api/v1/memos/{memo_id}",
        json={"expected_version": 2, "body": ""},
    )
    assert cleared.status_code == 200
    assert cleared.json()["body"] == ""
    assert cleared.json()["version"] == 3


def test_image_upload_replaces_previous_file(client: TestClient) -> None:
    """重新上传会替换原图和缩略图并递增版本号。"""

    created = create_image_memo(client, "替换图片")
    memo_id = str(created["id"])
    first = io.BytesIO()
    Image.new("RGB", (100, 60), "#112233").save(first, format="PNG")
    uploaded = client.post(
        f"/api/v1/memos/{memo_id}/image",
        params={"expected_version": 1},
        headers={"Content-Type": "image/png"},
        content=first.getvalue(),
    )
    assert uploaded.status_code == 200
    assert uploaded.json()["image_width"] == 100

    second = io.BytesIO()
    Image.new("RGB", (48, 80), "#332211").save(second, format="JPEG")
    replaced = client.post(
        f"/api/v1/memos/{memo_id}/image",
        params={"expected_version": 2},
        headers={"Content-Type": "image/jpeg"},
        content=second.getvalue(),
    )
    assert replaced.status_code == 200
    payload = replaced.json()
    assert payload["version"] == 3
    assert payload["image_mime_type"] == "image/jpeg"
    assert payload["image_width"] == 48
    assert payload["image_height"] == 80

    original = client.get(f"/api/v1/memos/{memo_id}/image")
    assert original.status_code == 200
    assert original.content == second.getvalue()


def test_image_is_searchable_and_exported(client: TestClient) -> None:
    """图片收藏出现在类型列表与关键词搜索中，并带元数据导出。"""

    assert client.post("/api/v1/auth/dev-login").status_code == 200
    created = create_image_memo(client, "海边日落")
    memo_id = str(created["id"])
    buffer = io.BytesIO()
    Image.new("RGB", (64, 32), "#ff8800").save(buffer, format="PNG")
    assert (
        client.post(
            f"/api/v1/memos/{memo_id}/image",
            params={"expected_version": 1},
            headers={"Content-Type": "image/png"},
            content=buffer.getvalue(),
        ).status_code
        == 200
    )

    listed = client.get("/api/v1/memos", params={"type": "image"})
    assert listed.status_code == 200
    assert [item["id"] for item in listed.json()["items"]] == [memo_id]

    searched = client.get("/api/v1/memos", params={"q": "日落"})
    assert searched.status_code == 200
    assert [item["id"] for item in searched.json()["items"]] == [memo_id]

    exported = client.get("/api/v1/exports/json")
    assert exported.status_code == 200
    assert exported.json()["image_files_included"] is False
    exported_image = next(
        item for item in exported.json()["memos"] if item["id"] == memo_id
    )
    assert exported_image["image_mime_type"] == "image/png"
    assert exported_image["image_width"] == 64

    markdown = client.get("/api/v1/exports/markdown")
    assert markdown.status_code == 200
    assert "image_mime_type" in markdown.text
    assert "image_width" in markdown.text
    assert "图片文件未包含" in markdown.text


def test_oversized_image_content_is_rejected() -> None:
    """超过 20 MB 的字节即使绕过客户端压缩也会在解码前被拒绝。"""

    with pytest.raises(ImageValidationError):
        _decode_image(b"\x00" * (MAX_IMAGE_BYTES + 1), "image/png")



def _upload_png(client: TestClient, memo_id: str, content: bytes):
    return client.post(
        f"/api/v1/memos/{memo_id}/image",
        params={"expected_version": 1},
        headers={"Content-Type": "image/png"},
        content=content,
    )


def test_duplicate_image_is_flagged_and_reuses_ocr(client: TestClient) -> None:
    """同账号重复上传同一张图：响应头指向已有条目，并沿用已有识别结果。"""

    buffer = io.BytesIO()
    Image.new("RGB", (64, 48), "#884422").save(buffer, format="PNG")
    content = buffer.getvalue()

    first = create_image_memo(client, title="第一张")
    uploaded = _upload_png(client, str(first["id"]), content)
    assert uploaded.status_code == 200
    assert "x-memoisle-duplicate-of" not in uploaded.headers

    # 模拟第一张已经识别完成。
    database = client.app.state.database
    with database.session_factory() as session:
        memo = session.get(Memo, str(first["id"]))
        assert memo is not None
        memo.image_ocr_status = "ready"
        memo.image_ocr_text = "重复图片里的文字"
        memo.image_ocr_source = "local"
        memo.image_auto_tags = ["海报"]
        session.commit()

    second = create_image_memo(client, title="第二张")
    duplicate = _upload_png(client, str(second["id"]), content)
    assert duplicate.status_code == 200
    assert duplicate.headers["x-memoisle-duplicate-of"] == first["id"]
    payload = duplicate.json()
    assert payload["image_ocr_status"] == "ready"
    assert payload["image_ocr_text"] == "重复图片里的文字"
    assert payload["image_auto_tags"] == ["海报"]

    # 不同内容不算重复。
    other = io.BytesIO()
    Image.new("RGB", (64, 48), "#112233").save(other, format="PNG")
    third = create_image_memo(client, title="第三张")
    distinct = _upload_png(client, str(third["id"]), other.getvalue())
    assert distinct.status_code == 200
    assert "x-memoisle-duplicate-of" not in distinct.headers
    assert distinct.json()["image_ocr_status"] == "none"


def test_image_upload_without_length_over_limit_returns_413(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """分块上传不带 Content-Length 时也按实际字节数限制，超限返回 413。"""

    monkeypatch.setattr("app.routes.memos.MAX_IMAGE_BYTES", 4096)
    memo_id = str(create_image_memo(client)["id"])

    def chunks():
        for _ in range(8):
            yield b"\x00" * 1024

    response = client.post(
        f"/api/v1/memos/{memo_id}/image",
        params={"expected_version": 1},
        headers={"Content-Type": "image/png"},
        content=chunks(),
    )
    assert response.status_code == 413
    assert response.json()["detail"] == "图片不能超过 20 MB"
    # 失败的上传不应改动条目。
    assert client.get(f"/api/v1/memos/{memo_id}").json()["version"] == 1
