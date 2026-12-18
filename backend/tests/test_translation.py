"""划词翻译：渠道配置、单词/句子分流与错误映射。"""

from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import replace

import httpx
import pytest
from app import translation_api
from app.translation_service import is_word_selection
from app.translation_service import translate_selection as real_translate
from fastapi.testclient import TestClient

YOUDAO_HELLO = {
    "ec": {
        "word": [
            {
                "usphone": "həˈləʊ",
                "ukphone": "həˈləʊ",
                "trs": [
                    {
                        "tr": [
                            {
                                "l": {
                                    "i": ["int. 喂，你好"],
                                },
                            },
                        ],
                    },
                ],
            },
        ],
    },
    "blng_sents_part": {
        "sentence-pair": [
            {
                "sentence": "Hello, world.",
                "sentence-translation": "你好，世界。",
            },
        ],
    },
}


def configure_provider(
    client: TestClient,
    provider: str,
    *,
    base_url: str,
    api_key: str = "translation-test-key",
) -> None:
    """写入模拟的模型配置，不访问真实服务。"""

    response = client.put(
        f"/api/v1/model-settings/{provider}",
        json={
            "model": f"{provider}-test",
            "api_key": api_key,
            "base_url": base_url,
        },
    )
    assert response.status_code == 200


def patch_http(
    monkeypatch: pytest.MonkeyPatch,
    handler: Callable[[httpx.Request], httpx.Response],
) -> None:
    """把翻译请求的 HTTP 客户端换成 MockTransport。"""

    def wrapped(session, user_id, settings, text, client=None):
        with httpx.Client(transport=httpx.MockTransport(handler)) as http:
            return real_translate(session, user_id, settings, text, client=http)

    monkeypatch.setattr(translation_api, "translate_selection", wrapped)


def youdao_handler(request: httpx.Request) -> httpx.Response:
    """返回有道英中词典样例。"""

    url = str(request.url)
    if "dict.youdao.com/jsonapi" in url:
        return httpx.Response(200, json=YOUDAO_HELLO)
    if "dict.youdao.com/suggest" in url:
        return httpx.Response(200, json={"data": {"entries": []}})
    raise AssertionError(f"unexpected dictionary url {url}")


def test_is_word_selection_limits_english_tokens() -> None:
    """只有字母、连字符、撇号和空格，且不超过三个词才走单词渠道。"""

    assert is_word_selection("hello")
    assert is_word_selection("well-known")
    assert is_word_selection("don't go away")
    assert not is_word_selection("This is a longer sentence.")
    assert not is_word_selection("这是一句中文")
    assert not is_word_selection("hello world extra word")


def test_default_and_save_translation_settings(client: TestClient) -> None:
    """未保存时使用默认渠道，保存后立即读回。"""

    default = client.get("/api/v1/translation-settings")
    assert default.status_code == 200
    assert default.json() == {
        "word_provider": "youdao",
        "text_provider": "deepseek",
    }
    saved = client.put(
        "/api/v1/translation-settings",
        json={"word_provider": "deepseek", "text_provider": "jev"},
    )
    assert saved.status_code == 200
    assert saved.json() == {
        "word_provider": "deepseek",
        "text_provider": "jev",
    }
    assert client.get("/api/v1/translation-settings").json() == saved.json()


def test_word_uses_youdao(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """默认单词渠道走有道，返回音标和释义。"""

    patch_http(monkeypatch, youdao_handler)
    response = client.post("/api/v1/translate", json={"text": "  hello  "})
    assert response.status_code == 200
    payload = response.json()
    assert payload["mode"] == "word"
    assert payload["source_text"] == "hello"
    assert payload["provider"] == "youdao"
    assert payload["phonetic"] == "/həˈləʊ/"
    assert "你好" in payload["translation"]
    assert payload["senses"][0]["definition"] == "喂，你好"


def test_word_uses_deepseek(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """单词渠道切到 DeepSeek 后走词典风格的 Chat Completions。"""

    configure_provider(
        client,
        "deepseek",
        base_url="https://relay.example/v1",
    )
    assert (
        client.put(
            "/api/v1/translation-settings",
            json={"word_provider": "deepseek", "text_provider": "deepseek"},
        ).status_code
        == 200
    )
    captured: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        assert str(request.url) == "https://relay.example/v1/chat/completions"
        body = json.loads(request.content)
        assert body["model"] == "deepseek-test"
        assert body["thinking"] == {"type": "disabled"}
        user_text = json.dumps(body["messages"], ensure_ascii=False)
        assert "serendipity" in user_text
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": json.dumps(
                                {
                                    "translation": "机缘巧合",
                                    "phonetic": "/ˌserənˈdɪpəti/",
                                    "senses": [
                                        {
                                            "part_of_speech": "名词",
                                            "definition": "意外发现美好事物的运气",
                                            "example": "Best effects were serendipity.",
                                        }
                                    ],
                                },
                                ensure_ascii=False,
                            )
                        }
                    }
                ]
            },
        )

    patch_http(monkeypatch, handler)
    response = client.post("/api/v1/translate", json={"text": "serendipity"})
    assert response.status_code == 200
    payload = response.json()
    assert payload["mode"] == "word"
    assert payload["provider"] == "deepseek"
    assert payload["translation"] == "机缘巧合"
    assert payload["phonetic"] == "/ˌserənˈdɪpəti/"
    assert payload["senses"][0]["part_of_speech"] == "名词"
    assert captured[0].headers["authorization"] == "Bearer translation-test-key"


def test_sentence_uses_jev(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """句子渠道切到 Jev 后走 Chat Completions。"""

    configure_provider(client, "jev", base_url="https://jev.example/v1")
    assert (
        client.put(
            "/api/v1/translation-settings",
            json={"word_provider": "youdao", "text_provider": "jev"},
        ).status_code
        == 200
    )

    def handler(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == "https://jev.example/v1/chat/completions"
        body = json.loads(request.content)
        assert body["model"] == "jev-test"
        user_text = json.dumps(body["messages"], ensure_ascii=False)
        assert "This is a longer sentence" in user_text
        assert "简体中文" in user_text
        return httpx.Response(
            200,
            json={
                "choices": [
                    {"message": {"content": "这是一个更长的句子。"}},
                ]
            },
        )

    patch_http(monkeypatch, handler)
    response = client.post(
        "/api/v1/translate",
        json={"text": "This is a longer sentence."},
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["mode"] == "text"
    assert payload["provider"] == "jev"
    assert payload["translation"] == "这是一个更长的句子。"
    assert payload["senses"] == []


def test_unconfigured_channel_returns_409(client: TestClient) -> None:
    """句子默认走 DeepSeek，未配置时提示去设置。"""

    response = client.post(
        "/api/v1/translate",
        json={"text": "This is a longer sentence."},
    )
    assert response.status_code == 409
    detail = response.json()["detail"]
    assert detail["code"] == "translation_unavailable"
    assert "设置" in detail["message"]


def test_upstream_failure_returns_502(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """模型上游失败映射为 502。"""

    configure_provider(
        client,
        "deepseek",
        base_url="https://relay.example/v1",
    )

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, json={"error": {"type": "server_error"}})

    patch_http(monkeypatch, handler)
    response = client.post(
        "/api/v1/translate",
        json={"text": "This is a longer sentence."},
    )
    assert response.status_code == 502
    assert "模型服务" in response.json()["detail"]


def test_text_too_long_returns_422(client: TestClient) -> None:
    """超过 2000 字的选区被拒绝。"""

    response = client.post("/api/v1/translate", json={"text": "a" * 2001})
    assert response.status_code == 422


def test_translate_requires_authentication(client: TestClient) -> None:
    """正常模式下匿名请求不能翻译或改渠道。"""

    client.app.state.settings = replace(
        client.app.state.settings,
        auth_dev_mode=False,
    )
    assert client.get("/api/v1/translate/local-config").status_code == 401
    assert client.get("/api/v1/translation-settings").status_code == 401
    assert (
        client.put(
            "/api/v1/translation-settings",
            json={"word_provider": "youdao", "text_provider": "deepseek"},
        ).status_code
        == 401
    )
    assert (
        client.post("/api/v1/translate", json={"text": "hello"}).status_code
        == 401
    )


def test_local_translation_config(client: TestClient) -> None:
    """按账号下发本机参数、翻译渠道和提示词，不返回任何远程信息。"""

    path = "/api/v1/translate/local-config"
    assert client.get(path).json()["enabled"] is False
    channels = {"word_provider": "deepseek", "text_provider": "jev"}
    client.put("/api/v1/translation-settings", json=channels).raise_for_status()
    client.put(
        "/api/v1/model-settings/deepseek",
        json={
            "model": "remote",
            "enabled": False,
            "local_enabled": True,
            "local_base_url": "http://[::1]:11434/v1",
            "local_model": "local",
        },
    ).raise_for_status()
    assert client.get(path).json() == {
        **channels,
        "enabled": True,
        "base_url": "http://[::1]:11434/v1",
        "model": "local",
        "word_system_prompt": translation_api.WORD_SYSTEM_PROMPT,
        "text_system_prompt": translation_api.TEXT_SYSTEM_PROMPT,
    }
