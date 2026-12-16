"""上传限量读取与图片处理限流测试。"""

from __future__ import annotations

import asyncio
import io
import threading
import time
from collections.abc import AsyncIterator, Iterator
from datetime import date
from uuid import uuid4

import httpx
import pytest
from app import service, upload_limits
from app.upload_limits import (
    MAX_CONCURRENT_IMAGE_JOBS,
    read_body_limited,
    run_image_job,
)
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from PIL import Image

LIMIT = 10


def _limited_app() -> FastAPI:
    app = FastAPI()

    @app.post("/upload")
    async def upload(request: Request) -> dict[str, int]:
        content = await read_body_limited(request, LIMIT, "太大了")
        return {"size": len(content)}

    return app


async def _post(
    app: FastAPI,
    content: bytes | AsyncIterator[bytes],
    headers: dict[str, str] | None = None,
) -> httpx.Response:
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(
        transport=transport, base_url="http://testserver"
    ) as client:
        return await client.post("/upload", content=content, headers=headers)


def test_chunked_body_over_limit_stops_reading_immediately() -> None:
    """不带 Content-Length 的分块请求超限即 413，后续块不再读取。"""

    produced: list[int] = []

    async def chunks() -> AsyncIterator[bytes]:
        for index in range(100):
            produced.append(index)
            yield b"0123"

    async def run() -> httpx.Response:
        return await _post(_limited_app(), chunks())

    response = asyncio.run(run())
    assert response.status_code == 413
    assert response.json()["detail"] == "太大了"
    # 第 3 块累计 12 字节超过 10 字节上限，最多再预读一块。
    assert len(produced) <= 4


def test_declared_length_over_limit_is_rejected_before_reading() -> None:
    response = asyncio.run(_post(_limited_app(), b"x" * (LIMIT + 1)))
    assert response.status_code == 413


def test_invalid_content_length_returns_400() -> None:
    async def run() -> httpx.Response:
        async def chunks() -> AsyncIterator[bytes]:
            yield b"abc"

        return await _post(
            _limited_app(), chunks(), headers={"Content-Length": "abc"}
        )

    response = asyncio.run(run())
    assert response.status_code == 400
    assert response.json()["detail"] == "Content-Length 无效"


def test_body_exactly_at_limit_is_accepted() -> None:
    async def chunks() -> AsyncIterator[bytes]:
        yield b"01234"
        yield b"56789"

    response = asyncio.run(_post(_limited_app(), chunks()))
    assert response.status_code == 200
    assert response.json() == {"size": LIMIT}


def test_image_jobs_run_off_loop_and_are_limited() -> None:
    """图片任务在工作线程执行，同时运行的数量不超过上限。"""

    lock = threading.Lock()
    running = 0
    peak = 0
    loop_thread = threading.get_ident()
    threads: list[int] = []

    def job() -> None:
        nonlocal running, peak
        with lock:
            running += 1
            peak = max(peak, running)
            threads.append(threading.get_ident())
        time.sleep(0.05)
        with lock:
            running -= 1

    async def run() -> None:
        await asyncio.gather(*(run_image_job(job) for _ in range(6)))

    asyncio.run(run())
    # 换一个事件循环也能用，信号量不会绑定到旧循环上。
    asyncio.run(run())
    assert peak == MAX_CONCURRENT_IMAGE_JOBS
    assert loop_thread not in threads


def _gen(size: int, chunk: int = 1024) -> Iterator[bytes]:
    for start in range(0, size, chunk):
        yield b"\x00" * min(chunk, size - start)


def _create_memo(client: TestClient, memo_type: str) -> str:
    body = {"client_id": str(uuid4()), "type": memo_type, "body": "上传测试"}
    if memo_type == "image":
        body["title"] = "上传测试图片"
    response = client.post("/api/v1/memos", json=body)
    assert response.status_code == 201
    return str(response.json()["id"])


def test_audio_upload_without_length_over_limit_returns_413(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("app.routes.memos.MAX_AUDIO_BYTES", 4096)
    memo_id = _create_memo(client, "idea")
    response = client.post(
        f"/api/v1/memos/{memo_id}/audio",
        params={"expected_version": 1},
        headers={"Content-Type": "audio/webm"},
        content=_gen(8192),
    )
    assert response.status_code == 413
    assert response.json()["detail"] == "录音不能超过 20 MB"


def test_ledger_image_without_length_over_limit_returns_413(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("app.ledger_api.MAX_IMAGE_BYTES", 4096)
    response = client.post(
        "/api/v1/ledger/image/recognize",
        params={"today": date.today().isoformat()},
        headers={"Content-Type": "image/png"},
        content=_gen(8192),
    )
    assert response.status_code == 413
    assert response.json()["detail"] == "图片不能超过 20 MB"


def _png(color: str) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (64, 48), color).save(buffer, format="PNG")
    return buffer.getvalue()


def test_queries_respond_while_images_are_processing(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """多张图片解码期间普通查询仍及时返回，且同时处理的图片不超过上限。"""

    delay = 0.6
    lock = threading.Lock()
    running = 0
    peak = 0
    real_prepare = service.prepare_image_upload

    def slow_prepare(content: bytes, mime_type: str) -> service.PreparedImage:
        nonlocal running, peak
        with lock:
            running += 1
            peak = max(peak, running)
        try:
            time.sleep(delay)
            return real_prepare(content, mime_type)
        finally:
            with lock:
                running -= 1

    monkeypatch.setattr("app.routes.memos.prepare_image_upload", slow_prepare)
    colors = ["#112233", "#445566", "#778899", "#aabbcc"]
    memo_ids = [_create_memo(client, "image") for _ in colors]
    app = client.app

    async def run() -> tuple[list[httpx.Response], httpx.Response, float]:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(
            transport=transport, base_url="http://testserver"
        ) as http:
            uploads = [
                asyncio.create_task(
                    http.post(
                        f"/api/v1/memos/{memo_id}/image",
                        params={"expected_version": 1},
                        headers={"Content-Type": "image/png"},
                        content=_png(color),
                    )
                )
                for memo_id, color in zip(memo_ids, colors, strict=True)
            ]
            # 让上传先进入解码阶段，再发普通查询。
            await asyncio.sleep(0.1)
            started = time.perf_counter()
            listed = await http.get("/api/v1/memos")
            elapsed = time.perf_counter() - started
            return list(await asyncio.gather(*uploads)), listed, elapsed

    uploaded, listed, elapsed = asyncio.run(run())
    assert listed.status_code == 200
    assert elapsed < delay / 2
    assert [response.status_code for response in uploaded] == [200] * len(colors)
    assert all(response.json()["image_width"] == 64 for response in uploaded)
    assert peak == upload_limits.MAX_CONCURRENT_IMAGE_JOBS
