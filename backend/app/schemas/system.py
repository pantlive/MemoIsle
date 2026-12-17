"""服务端功能可用性相关的响应模型。"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel


class ServerCapability(BaseModel):
    """单项服务端功能的可用状态；reason 只写缺少的配置项或依赖名。"""

    key: Literal[
        "image_ocr",
        "speech_transcription",
        "tts",
        "meeting_summary",
        "resource_summary",
    ]
    supported: bool
    status: Literal["available", "disabled", "unavailable", "not_implemented"]
    reason: str = ""


class ServerCapabilitiesRead(BaseModel):
    """服务端功能清单。"""

    capabilities: list[ServerCapability]
