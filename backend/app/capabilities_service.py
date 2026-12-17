"""汇总服务端各项可选功能是否可用，供前端提前提示。

只做配置与依赖探测：依赖用 ``importlib.util.find_spec`` 判断，不真正导入重型模块；
原因文案只写缺少的环境变量名或依赖名，不包含地址、密钥或模型名。
"""

from __future__ import annotations

import importlib.util
from typing import Any

from app.config import Settings, normalize_image_ocr_provider

LOCAL_OCR_MODULES = ("rapidocr_onnxruntime", "pytesseract")
SPEECH_TRANSCRIPTION_REASON = (
    "服务端暂未提供语音转写，Web 用浏览器识别，安卓用设备端识别"
)


def _module_available(name: str) -> bool:
    """只查找模块规格，不执行模块代码；查找本身出错时按不可用处理。"""

    try:
        return importlib.util.find_spec(name) is not None
    except (ImportError, ValueError):
        return False


def _item(key: str, status: str, reason: str = "") -> dict[str, Any]:
    return {
        "key": key,
        "supported": status == "available",
        "status": status,
        "reason": reason,
    }


def _llm_ocr_ready(settings: Settings) -> bool:
    return bool(settings.llm_base_url) and bool(
        (settings.image_ocr_vision_model or "").strip()
        or (settings.llm_model or "").strip()
    )


def _image_ocr(settings: Settings) -> dict[str, Any]:
    provider = normalize_image_ocr_provider(settings.image_ocr_provider)
    if provider == "none":
        return _item(
            "image_ocr",
            "disabled",
            "未启用图片文字识别，需设置 MEMOISLE_IMAGE_OCR_PROVIDER",
        )
    local_ready = any(_module_available(name) for name in LOCAL_OCR_MODULES)
    llm_ready = _llm_ocr_ready(settings)
    if provider == "local":
        if local_ready:
            return _item("image_ocr", "available")
        return _item(
            "image_ocr",
            "unavailable",
            "未安装本地 OCR 依赖（rapidocr-onnxruntime 或 pytesseract）",
        )
    if provider == "llm":
        if llm_ready:
            return _item("image_ocr", "available")
        return _item(
            "image_ocr",
            "unavailable",
            "视觉模型未配置，需设置 MEMOISLE_LLM_BASE_URL 和 "
            "MEMOISLE_VISION_MODEL（或 MEMOISLE_LLM_MODEL）",
        )
    # auto：本地引擎或视觉模型任一可用即可。
    if local_ready or llm_ready:
        return _item("image_ocr", "available")
    return _item(
        "image_ocr",
        "unavailable",
        "未安装本地 OCR 依赖，也未配置视觉模型（MEMOISLE_LLM_BASE_URL、"
        "MEMOISLE_VISION_MODEL 或 MEMOISLE_LLM_MODEL）",
    )


def _tts(settings: Settings) -> dict[str, Any]:
    if not settings.tts_enabled:
        return _item("tts", "disabled", "服务端语音合成已关闭（MEMOISLE_TTS_ENABLED）")
    if settings.tts_provider == "none":
        return _item("tts", "disabled", "服务端语音合成已关闭（MEMOISLE_TTS_PROVIDER）")
    if not _module_available("sanotts"):
        return _item("tts", "unavailable", "服务端未安装 sanotts 依赖")
    return _item("tts", "available")


def _meeting_summary(settings: Settings) -> dict[str, Any]:
    if settings.llm_base_url and (settings.llm_model or "").strip():
        return _item("meeting_summary", "available")
    return _item(
        "meeting_summary",
        "unavailable",
        "未配置大模型，需设置 MEMOISLE_LLM_BASE_URL 和 MEMOISLE_LLM_MODEL",
    )


def _resource_summary(settings: Settings) -> dict[str, Any]:
    if not settings.resource_summary_enabled:
        return _item(
            "resource_summary",
            "disabled",
            "网页摘要已关闭（MEMOISLE_RESOURCE_SUMMARY_ENABLED）",
        )
    return _item(
        "resource_summary",
        "available",
        "摘要模型按账号在「模型服务」里配置",
    )


def collect_server_capabilities(settings: Settings) -> list[dict[str, Any]]:
    """按固定顺序返回各项功能的可用状态。"""

    return [
        _image_ocr(settings),
        _item("speech_transcription", "not_implemented", SPEECH_TRANSCRIPTION_REASON),
        _tts(settings),
        _meeting_summary(settings),
        _resource_summary(settings),
    ]
