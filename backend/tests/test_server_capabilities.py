"""服务端功能可用性接口测试。"""

from __future__ import annotations

import importlib.util
from dataclasses import replace

import pytest
from fastapi.testclient import TestClient

from app.capabilities_service import collect_server_capabilities

TEST_LLM_BASE_URL = "https://llm.example.com/v1"
TEST_LLM_API_KEY = "test-llm-api-key-placeholder"


def _by_key(items: list[dict[str, object]]) -> dict[str, dict[str, object]]:
    return {str(item["key"]): item for item in items}


def _fake_find_spec(monkeypatch: pytest.MonkeyPatch, present: set[str]) -> None:
    """只伪造 OCR/TTS 相关依赖的探测结果，其余模块照常查找。"""

    original = importlib.util.find_spec
    controlled = {"rapidocr_onnxruntime", "pytesseract", "sanotts"}

    def fake(name: str, package: str | None = None):  # noqa: ANN202
        if name in controlled:
            return object() if name in present else None
        return original(name, package)

    monkeypatch.setattr(importlib.util, "find_spec", fake)


def _capabilities(client: TestClient, **overrides: object) -> dict[str, dict[str, object]]:
    client.app.state.settings = replace(client.app.state.settings, **overrides)
    response = client.get("/api/v1/system/capabilities")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    return _by_key(response.json()["capabilities"])


def test_capabilities_require_login(client: TestClient) -> None:
    client.app.state.settings = replace(client.app.state.settings, auth_dev_mode=False)
    response = client.get("/api/v1/system/capabilities")
    assert response.status_code == 401


def test_default_ocr_disabled_and_transcription_not_implemented(
    client: TestClient,
) -> None:
    items = _capabilities(client, image_ocr_provider="none")
    assert set(items) == {
        "image_ocr",
        "speech_transcription",
        "tts",
        "meeting_summary",
        "resource_summary",
    }
    ocr = items["image_ocr"]
    assert ocr["status"] == "disabled"
    assert ocr["supported"] is False
    assert "MEMOISLE_IMAGE_OCR_PROVIDER" in str(ocr["reason"])
    transcription = items["speech_transcription"]
    assert transcription["status"] == "not_implemented"
    assert transcription["supported"] is False
    assert "浏览器" in str(transcription["reason"])


def test_local_ocr_depends_on_installed_engine(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _fake_find_spec(monkeypatch, {"pytesseract"})
    items = _capabilities(client, image_ocr_provider="local")
    assert items["image_ocr"]["status"] == "available"
    assert items["image_ocr"]["supported"] is True

    _fake_find_spec(monkeypatch, set())
    items = _capabilities(client, image_ocr_provider="local")
    assert items["image_ocr"]["status"] == "unavailable"
    assert "rapidocr-onnxruntime" in str(items["image_ocr"]["reason"])


def test_llm_ocr_requires_model(client: TestClient) -> None:
    items = _capabilities(
        client,
        image_ocr_provider="llm",
        llm_base_url=TEST_LLM_BASE_URL,
        llm_model="",
        image_ocr_vision_model="",
    )
    assert items["image_ocr"]["status"] == "unavailable"
    assert "MEMOISLE_VISION_MODEL" in str(items["image_ocr"]["reason"])

    items = _capabilities(client, image_ocr_vision_model="vision-test")
    assert items["image_ocr"]["status"] == "available"


def test_auto_ocr_accepts_either_engine(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _fake_find_spec(monkeypatch, set())
    items = _capabilities(
        client,
        image_ocr_provider="auto",
        llm_base_url=None,
        llm_model="",
        image_ocr_vision_model="",
    )
    assert items["image_ocr"]["status"] == "unavailable"

    _fake_find_spec(monkeypatch, {"rapidocr_onnxruntime"})
    items = _capabilities(client)
    assert items["image_ocr"]["status"] == "available"


def test_tts_status(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    items = _capabilities(client, tts_enabled=False)
    assert items["tts"]["status"] == "disabled"
    assert "MEMOISLE_TTS_ENABLED" in str(items["tts"]["reason"])

    items = _capabilities(client, tts_enabled=True, tts_provider="none")
    assert items["tts"]["status"] == "disabled"

    _fake_find_spec(monkeypatch, set())
    items = _capabilities(client, tts_provider="auto")
    assert items["tts"]["status"] == "unavailable"
    assert "sanotts" in str(items["tts"]["reason"])

    _fake_find_spec(monkeypatch, {"sanotts"})
    items = _capabilities(client)
    assert items["tts"]["status"] == "available"


def test_meeting_and_resource_summary(client: TestClient) -> None:
    items = _capabilities(client, llm_base_url=None, llm_model="")
    assert items["meeting_summary"]["status"] == "unavailable"
    assert "MEMOISLE_LLM_MODEL" in str(items["meeting_summary"]["reason"])

    items = _capabilities(
        client,
        llm_base_url=TEST_LLM_BASE_URL,
        llm_model="summary-test",
        resource_summary_enabled=False,
    )
    assert items["meeting_summary"]["status"] == "available"
    assert items["resource_summary"]["status"] == "disabled"

    items = _capabilities(client, resource_summary_enabled=True)
    assert items["resource_summary"]["status"] == "available"
    assert "账号" in str(items["resource_summary"]["reason"])


def test_capabilities_do_not_leak_secrets_or_addresses(client: TestClient) -> None:
    client.app.state.settings = replace(
        client.app.state.settings,
        image_ocr_provider="llm",
        llm_base_url=TEST_LLM_BASE_URL,
        llm_api_key=TEST_LLM_API_KEY,
        llm_model="",
        image_ocr_vision_model="",
    )
    response = client.get("/api/v1/system/capabilities")
    assert response.status_code == 200
    body = response.text
    assert TEST_LLM_API_KEY not in body
    assert TEST_LLM_BASE_URL not in body
    assert "llm.example.com" not in body
    assert "llm_api_key" not in body


def test_collect_reasons_never_include_settings_values(client: TestClient) -> None:
    settings = replace(
        client.app.state.settings,
        image_ocr_provider="auto",
        llm_base_url=TEST_LLM_BASE_URL,
        llm_api_key=TEST_LLM_API_KEY,
        llm_model="secret-model-name",
    )
    for item in collect_server_capabilities(settings):
        reason = str(item["reason"])
        assert TEST_LLM_BASE_URL not in reason
        assert TEST_LLM_API_KEY not in reason
        assert "secret-model-name" not in reason
