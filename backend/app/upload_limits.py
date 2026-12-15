"""上传请求的公共限制：限量读取请求体、限制同时处理的大图数量。"""

from __future__ import annotations

import asyncio
import weakref
from collections.abc import Callable

from fastapi import HTTPException, Request
from starlette.concurrency import run_in_threadpool

# 图片解码和缩略图会把整张图的像素读进内存，20 MB 的压缩图解码后可达数百 MB，
# 同时只处理少量几张，避免并发上传把内存撑爆。
MAX_CONCURRENT_IMAGE_JOBS = 2

# 信号量按事件循环分别创建：测试里每个 TestClient 会开新的事件循环，
# 模块级共用一个信号量会绑定到第一个循环上。
_image_semaphores: weakref.WeakKeyDictionary[
    asyncio.AbstractEventLoop, asyncio.Semaphore
] = weakref.WeakKeyDictionary()


def check_declared_length(
    request: Request, max_bytes: int, too_large_detail: str
) -> None:
    """Content-Length 不是整数返回 400，声明超限直接 413，不再读正文。"""

    declared = request.headers.get("content-length")
    if declared is None:
        return
    try:
        declared_size = int(declared)
    except ValueError as error:
        raise HTTPException(status_code=400, detail="Content-Length 无效") from error
    if declared_size > max_bytes:
        raise HTTPException(status_code=413, detail=too_large_detail)


async def read_body_limited(
    request: Request, max_bytes: int, too_large_detail: str
) -> bytes:
    """按块读取请求体，累计超过上限立即 413 并停止读取。

    不依赖 Content-Length：分块传输或客户端少报长度时同样受上限约束。
    """

    check_declared_length(request, max_bytes, too_large_detail)
    chunks: list[bytes] = []
    received = 0
    async for chunk in request.stream():
        received += len(chunk)
        if received > max_bytes:
            raise HTTPException(status_code=413, detail=too_large_detail)
        chunks.append(chunk)
    return b"".join(chunks)


def _image_semaphore() -> asyncio.Semaphore:
    loop = asyncio.get_running_loop()
    semaphore = _image_semaphores.get(loop)
    if semaphore is None:
        semaphore = asyncio.Semaphore(MAX_CONCURRENT_IMAGE_JOBS)
        _image_semaphores[loop] = semaphore
    return semaphore


async def run_image_job[**P, T](
    func: Callable[P, T], *args: P.args, **kwargs: P.kwargs
) -> T:
    """在工作线程里执行图片解码等重活，同时最多运行 MAX_CONCURRENT_IMAGE_JOBS 个。

    传入的函数只处理字节，不要接收请求的数据库会话，避免会话被多个线程同时使用。
    """

    async with _image_semaphore():
        return await run_in_threadpool(func, *args, **kwargs)
