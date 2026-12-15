"""附件文件与数据库事务一致性测试。"""

from __future__ import annotations

import io
import os
import threading
import time
from collections.abc import Callable
from datetime import timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from app import attachment_service, service
from app.models import Memo
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy.orm import Session


def _create_memo(client: TestClient, memo_type: str) -> dict[str, Any]:
    """创建一条灵感或图片收藏。"""

    payload: dict[str, Any] = {
        "client_id": str(uuid4()),
        "type": memo_type,
        "body": "附件一致性测试",
    }
    if memo_type == "image":
        payload["title"] = "附件一致性图片"
    response = client.post("/api/v1/memos", json=payload)
    assert response.status_code == 201
    result: dict[str, Any] = response.json()
    return result


def _png(color: str, size: tuple[int, int] = (40, 20)) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", size, color).save(buffer, format="PNG")
    return buffer.getvalue()


def _upload_audio(
    client: TestClient, memo_id: str, version: int, content: bytes
) -> Any:
    return client.post(
        f"/api/v1/memos/{memo_id}/audio",
        params={"expected_version": version},
        headers={"content-type": "audio/mp4", "x-audio-duration-ms": "1000"},
        content=content,
    )


def _upload_image(
    client: TestClient, memo_id: str, version: int, content: bytes
) -> Any:
    return client.post(
        f"/api/v1/memos/{memo_id}/image",
        params={"expected_version": version},
        headers={"content-type": "image/png"},
        content=content,
    )


def _files(directory: Path) -> set[str]:
    if not directory.is_dir():
        return set()
    return {path.name for path in directory.iterdir()}


def _session(client: TestClient) -> Session:
    session: Session = client.app.state.database.session_factory()
    return session


def _failing_commit() -> None:
    raise RuntimeError("模拟数据库提交失败")


def test_audio_commit_failure_keeps_original_file(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """替换录音时提交失败，原录音仍可下载，大小与数据库一致，且不留新文件。"""

    settings = client.app.state.settings
    memo = _create_memo(client, "idea")
    first = _upload_audio(client, memo["id"], memo["version"], b"original")
    assert first.status_code == 200
    before = _files(settings.audio_directory)

    with _session(client) as session:
        monkeypatch.setattr(session, "commit", _failing_commit)
        with pytest.raises(RuntimeError):
            service.attach_audio(
                session,
                settings.local_user_id,
                memo["id"],
                first.json()["version"],
                b"new",
                "audio/mp4",
                500,
                settings.audio_directory,
            )

    assert _files(settings.audio_directory) == before
    downloaded = client.get(f"/api/v1/memos/{memo['id']}/audio")
    assert downloaded.status_code == 200
    assert downloaded.content == b"original"
    stored = client.get(f"/api/v1/memos/{memo['id']}").json()
    assert stored["audio_size_bytes"] == len(b"original")
    assert stored["version"] == first.json()["version"]


def test_image_commit_failure_keeps_original_and_thumbnail(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """替换图片时提交失败，原图和缩略图都保持可读，目录文件不变。"""

    settings = client.app.state.settings
    memo = _create_memo(client, "image")
    original = _png("red")
    first = _upload_image(client, memo["id"], memo["version"], original)
    assert first.status_code == 200
    thumbnail_before = client.get(f"/api/v1/memos/{memo['id']}/image/thumbnail")
    assert thumbnail_before.status_code == 200
    before = _files(settings.image_directory)

    with _session(client) as session:
        monkeypatch.setattr(session, "commit", _failing_commit)
        with pytest.raises(RuntimeError):
            service.attach_image(
                session,
                settings.local_user_id,
                memo["id"],
                first.json()["version"],
                _png("blue", (60, 30)),
                "image/png",
                settings.image_directory,
            )

    assert _files(settings.image_directory) == before
    downloaded = client.get(f"/api/v1/memos/{memo['id']}/image")
    assert downloaded.status_code == 200
    assert downloaded.content == original
    thumbnail = client.get(f"/api/v1/memos/{memo['id']}/image/thumbnail")
    assert thumbnail.status_code == 200
    assert thumbnail.content == thumbnail_before.content
    stored = client.get(f"/api/v1/memos/{memo['id']}").json()
    assert stored["image_size_bytes"] == len(original)
    assert stored["version"] == first.json()["version"]


def test_thumbnail_failure_does_not_touch_original(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """缩略图生成失败时不写任何文件，原图、缩略图和版本号都不变。"""

    settings = client.app.state.settings
    memo = _create_memo(client, "image")
    original = _png("green")
    first = _upload_image(client, memo["id"], memo["version"], original)
    assert first.status_code == 200
    before = _files(settings.image_directory)

    def broken_thumbnail(_image: Image.Image) -> bytes:
        raise RuntimeError("模拟缩略图生成失败")

    monkeypatch.setattr(attachment_service, "_build_image_thumbnail", broken_thumbnail)
    with _session(client) as session, pytest.raises(RuntimeError):
        service.attach_image(
            session,
            settings.local_user_id,
            memo["id"],
            first.json()["version"],
            _png("yellow"),
            "image/png",
            settings.image_directory,
        )

    assert _files(settings.image_directory) == before
    assert client.get(f"/api/v1/memos/{memo['id']}/image").content == original
    assert client.get(f"/api/v1/memos/{memo['id']}/image/thumbnail").status_code == 200
    stored = client.get(f"/api/v1/memos/{memo['id']}").json()
    assert stored["version"] == first.json()["version"]


def test_successful_replacement_removes_previous_files(client: TestClient) -> None:
    """替换成功后删除旧文件，每条记录只保留当前一组附件。"""

    settings = client.app.state.settings
    idea = _create_memo(client, "idea")
    first = _upload_audio(client, idea["id"], idea["version"], b"first-audio")
    second = _upload_audio(client, idea["id"], first.json()["version"], b"second")
    assert second.status_code == 200
    audio_files = _files(settings.audio_directory)
    assert len(audio_files) == 1
    with _session(client) as session:
        assert audio_files == {session.get(Memo, idea["id"]).audio_storage_name}
    assert client.get(f"/api/v1/memos/{idea['id']}/audio").content == b"second"

    image = _create_memo(client, "image")
    first = _upload_image(client, image["id"], image["version"], _png("red"))
    replacement = _png("blue")
    second = _upload_image(client, image["id"], first.json()["version"], replacement)
    assert second.status_code == 200
    with _session(client) as session:
        stored = session.get(Memo, image["id"])
        expected = {stored.image_storage_name, stored.image_thumbnail_storage_name}
    assert _files(settings.image_directory) == expected
    assert client.get(f"/api/v1/memos/{image['id']}/image").content == replacement


def _hold_first_reads(monkeypatch: pytest.MonkeyPatch, parties: int = 2) -> None:
    """让前两次 get_memo 都读到旧版本后再一起继续，制造真实并发替换。"""

    original_get_memo = service.get_memo
    barrier = threading.Barrier(parties, timeout=10)
    lock = threading.Lock()
    calls = {"count": 0}

    def get_memo_after_all_read(*args: Any, **kwargs: Any) -> Memo:
        memo = original_get_memo(*args, **kwargs)
        with lock:
            calls["count"] += 1
            should_wait = calls["count"] <= parties
        if should_wait:
            barrier.wait()
        return memo

    monkeypatch.setattr(service, "get_memo", get_memo_after_all_read)


def _run_concurrently(*requests: Callable[[], Any]) -> list[Any]:
    """各自线程里执行，返回结果或抛出的异常，按传入顺序排列。"""

    results: list[Any] = [None] * len(requests)

    def run(index: int, request: Callable[[], Any]) -> None:
        try:
            results[index] = request()
        except BaseException as error:
            results[index] = error

    threads = [
        threading.Thread(target=run, args=(index, request))
        for index, request in enumerate(requests)
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=60)
    return results


def _attach_in_new_session(
    client: TestClient, attach: Callable[[Session], Memo]
) -> Callable[[], Any]:
    """上传路由在事件循环里同步执行，这里直接用独立会话模拟两台设备同时提交。"""

    def run() -> Any:
        with _session(client) as session:
            memo = attach(session)
            return memo.version

    return run


def _assert_one_winner(results: list[Any]) -> int:
    conflicts = [
        result
        for result in results
        if isinstance(result, service.MemoVersionConflictError)
    ]
    winners = [index for index, result in enumerate(results) if isinstance(result, int)]
    assert len(conflicts) == 1 and len(winners) == 1, results
    return winners[0]


def test_concurrent_audio_replacement_keeps_only_winner(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """两端用同一版本替换录音：一个成功一个冲突，目录只剩赢家的文件。"""

    settings = client.app.state.settings
    memo = _create_memo(client, "idea")
    first = _upload_audio(client, memo["id"], memo["version"], b"original")
    version = first.json()["version"]
    _hold_first_reads(monkeypatch)
    contents = (b"from-web", b"from-android-device")

    results = _run_concurrently(
        *(
            _attach_in_new_session(
                client,
                lambda session, content=content: service.attach_audio(
                    session,
                    settings.local_user_id,
                    memo["id"],
                    version,
                    content,
                    "audio/mp4",
                    1000,
                    settings.audio_directory,
                ),
            )
            for content in contents
        )
    )

    winner_content = contents[_assert_one_winner(results)]
    with _session(client) as session:
        stored = session.get(Memo, memo["id"])
        assert stored.version == version + 1
        assert _files(settings.audio_directory) == {stored.audio_storage_name}
        assert stored.audio_size_bytes == len(winner_content)
    assert client.get(f"/api/v1/memos/{memo['id']}/audio").content == winner_content


def test_concurrent_image_replacement_keeps_only_winner(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """两端用同一版本替换图片：原图与缩略图都只保留赢家那一组。"""

    settings = client.app.state.settings
    memo = _create_memo(client, "image")
    first = _upload_image(client, memo["id"], memo["version"], _png("red"))
    version = first.json()["version"]
    _hold_first_reads(monkeypatch)
    contents = (_png("blue"), _png("purple", (30, 50)))

    results = _run_concurrently(
        *(
            _attach_in_new_session(
                client,
                lambda session, content=content: service.attach_image(
                    session,
                    settings.local_user_id,
                    memo["id"],
                    version,
                    content,
                    "image/png",
                    settings.image_directory,
                ),
            )
            for content in contents
        )
    )

    winner_content = contents[_assert_one_winner(results)]
    with _session(client) as session:
        stored = session.get(Memo, memo["id"])
        assert stored.version == version + 1
        assert _files(settings.image_directory) == {
            stored.image_storage_name,
            stored.image_thumbnail_storage_name,
        }
        assert stored.image_size_bytes == len(winner_content)
    assert client.get(f"/api/v1/memos/{memo['id']}/image").content == winner_content


def test_legacy_fixed_name_is_removed_after_replacement(client: TestClient) -> None:
    """旧数据引用固定文件名时，替换上传后旧文件被删除，新文件可读。"""

    settings = client.app.state.settings
    memo = _create_memo(client, "idea")
    settings.audio_directory.mkdir(parents=True, exist_ok=True)
    legacy_path = settings.audio_directory / f"{memo['id']}.audio"
    legacy_path.write_bytes(b"legacy")
    with _session(client) as session:
        stored = session.get(Memo, memo["id"])
        stored.audio_storage_name = legacy_path.name
        stored.audio_mime_type = "audio/mp4"
        stored.audio_size_bytes = len(b"legacy")
        session.commit()

    replaced = _upload_audio(client, memo["id"], memo["version"], b"modern")
    assert replaced.status_code == 200
    assert not legacy_path.exists()
    assert len(_files(settings.audio_directory)) == 1
    assert client.get(f"/api/v1/memos/{memo['id']}/audio").content == b"modern"


def test_purge_orphan_attachment_files(client: TestClient) -> None:
    """只删除超龄、无引用且后缀在白名单内的附件和临时文件。"""

    settings = client.app.state.settings
    idea = _create_memo(client, "idea")
    _upload_audio(client, idea["id"], idea["version"], b"keep-me")
    image = _create_memo(client, "image")
    _upload_image(client, image["id"], image["version"], _png("red"))
    referenced_audio = _files(settings.audio_directory)
    referenced_images = _files(settings.image_directory)

    old = time.time() - 2 * 60 * 60
    for path in (
        *(settings.audio_directory / name for name in referenced_audio),
        *(settings.image_directory / name for name in referenced_images),
    ):
        os.utime(path, (old, old))

    def make(directory: Path, name: str, *, aged: bool) -> Path:
        path = directory / name
        path.write_bytes(b"x")
        if aged:
            os.utime(path, (old, old))
        return path

    orphan_audio = make(settings.audio_directory, "orphan.abc.audio", aged=True)
    orphan_pending = make(
        settings.audio_directory, "orphan.abc.audio.pending", aged=True
    )
    orphan_image = make(settings.image_directory, "orphan.abc.image", aged=True)
    orphan_thumbnail = make(
        settings.image_directory, "orphan.abc.thumbnail.webp", aged=True
    )
    fresh_orphan = make(settings.image_directory, "fresh.abc.image", aged=False)
    unrelated = make(settings.audio_directory, "notes.txt", aged=True)
    nested = settings.image_directory / "nested.image"
    nested.mkdir()
    os.utime(nested, (old, old))

    with _session(client) as session:
        removed = service.purge_orphan_attachment_files(
            session,
            settings.audio_directory,
            settings.image_directory,
            timedelta(hours=1),
        )

    assert removed == 4
    for path in (orphan_audio, orphan_pending, orphan_image, orphan_thumbnail):
        assert not path.exists()
    assert fresh_orphan.exists()
    assert unrelated.exists()
    assert nested.is_dir()
    assert referenced_audio <= _files(settings.audio_directory)
    assert referenced_images <= _files(settings.image_directory)


def test_orphan_cleanup_runner_is_throttled(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """后台清理入口最多每小时执行一次，强制执行时照常清理。"""

    settings = client.app.state.settings
    settings.audio_directory.mkdir(parents=True, exist_ok=True)
    old = time.time() - 2 * 60 * 60
    monkeypatch.setattr(attachment_service, "_last_attachment_orphan_cleanup", None)

    def orphan(name: str) -> Path:
        path = settings.audio_directory / name
        path.write_bytes(b"x")
        os.utime(path, (old, old))
        return path

    first = orphan("first.abc.audio")
    assert service.run_attachment_orphan_cleanup(settings.database_url, settings) == 1
    assert not first.exists()
    second = orphan("second.abc.audio")
    assert service.run_attachment_orphan_cleanup(settings.database_url, settings) == 0
    assert second.exists()
    assert (
        service.run_attachment_orphan_cleanup(
            settings.database_url, settings, force=True
        )
        == 1
    )
    assert not second.exists()
