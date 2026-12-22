"""划词翻译：渠道配置、单词/句子分流与错误映射。"""

from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import replace

import httpx
import pytest
from app import translation_api
from app.mymemory_service import MYMEMORY_MAX_TRANSLATION_CHARS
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
    detail = response.json()["detail"]
    assert "模型服务" in detail
    assert "500" in detail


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


OPENAI_PATH = "/api/v1/translation-settings/openai"


def configure_openai(client: TestClient, **overrides: object) -> dict:
    """保存翻译专用的 OpenAI 兼容服务，返回读回的配置。"""

    payload: dict[str, object] = {
        "api_mode": "chat",
        "base_url": "https://translate.example/v1",
        "api_key": "openai-translation-key",
        "model": "translate-test",
        **overrides,
    }
    response = client.put(OPENAI_PATH, json=payload)
    assert response.status_code == 200, response.text
    return response.json()


def use_openai_channels(client: TestClient) -> None:
    """单词和句子都切到 OpenAI 兼容服务。"""

    client.put(
        "/api/v1/translation-settings",
        json={"word_provider": "openai", "text_provider": "openai"},
    ).raise_for_status()


def test_openai_setting_hides_key_and_keeps_saved_key(client: TestClient) -> None:
    """密钥只返回掩码；同源留空保留原密钥，更换服务地址且留空时清空密钥。"""

    default = client.get(OPENAI_PATH).json()
    assert default["has_api_key"] is False
    assert default["api_mode"] == "chat"
    assert default["resolved_endpoint"] is None
    assert default["default_text_prompt"] == translation_api.TEXT_SYSTEM_PROMPT

    saved = configure_openai(client)
    assert "openai-translation-key" not in json.dumps(saved)
    assert saved["has_api_key"] is True
    assert saved["key_hint"] == "••••-key"
    assert saved["resolved_endpoint"] == (
        "https://translate.example/v1/chat/completions"
    )

    kept = configure_openai(client, api_key="", model="other-model")
    assert kept["has_api_key"] is True
    assert kept["model"] == "other-model"
    assert "openai-translation-key" not in client.get(OPENAI_PATH).text

    moved = client.put(
        OPENAI_PATH,
        json={
            "api_mode": "chat",
            "base_url": "https://elsewhere.example/v1",
            "model": "other-model",
        },
    )
    assert moved.status_code == 200, moved.text
    # 旧密钥不会留给新的服务地址。
    assert moved.json()["has_api_key"] is False
    assert moved.json()["key_hint"] == ""

    cleared = configure_openai(client, base_url="https://elsewhere.example/v1")
    assert cleared["has_api_key"] is True
    explicit = client.put(
        OPENAI_PATH,
        json={
            "api_mode": "chat",
            "base_url": "https://elsewhere.example/v1",
            "model": "other-model",
            "clear_api_key": True,
        },
    )
    assert explicit.status_code == 200, explicit.text
    assert explicit.json()["has_api_key"] is False


def test_openai_base_url_hash_and_validation(client: TestClient) -> None:
    """以「#」结尾时保留标记并原样请求，中间出现「#」被拒绝。"""

    forced = configure_openai(
        client,
        base_url="https://translate.example/custom/path#",
        api_mode="responses",
    )
    assert forced["base_url"] == "https://translate.example/custom/path#"
    assert forced["resolved_endpoint"] == "https://translate.example/custom/path"

    responses = configure_openai(
        client,
        base_url="https://translate.example/v1/responses",
        api_mode="responses",
    )
    assert responses["base_url"] == "https://translate.example/v1"
    assert responses["resolved_endpoint"] == (
        "https://translate.example/v1/responses"
    )

    bad = client.put(
        OPENAI_PATH,
        json={"base_url": "https://translate.example/v1#x", "model": "m"},
    )
    assert bad.status_code == 422


def test_openai_chat_mode_appends_chat_completions(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """未带「#」时拼接 /chat/completions，请求体不带 thinking。"""

    configure_openai(client)
    use_openai_channels(client)
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": "这是一个更长的句子。"}}]},
        )

    patch_http(monkeypatch, handler)
    response = client.post(
        "/api/v1/translate",
        json={"text": "This is a longer sentence."},
    )
    assert response.status_code == 200, response.text
    assert response.json()["provider"] == "openai"
    assert response.json()["translation"] == "这是一个更长的句子。"
    request = seen[0]
    assert str(request.url) == "https://translate.example/v1/chat/completions"
    assert request.headers["Authorization"] == "Bearer openai-translation-key"
    body = json.loads(request.content)
    assert body["model"] == "translate-test"
    assert "thinking" not in body
    assert body["messages"][0]["content"] == translation_api.TEXT_SYSTEM_PROMPT


def test_openai_hash_url_is_used_verbatim(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """「#」结尾的地址去掉标记后直接请求，单词渠道同样可用。"""

    configure_openai(client, base_url="https://translate.example/api/translate#")
    use_openai_channels(client)
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(str(request.url))
        content = json.dumps({"translation": "意外发现珍宝的运气"})
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": content}}]},
        )

    patch_http(monkeypatch, handler)
    response = client.post("/api/v1/translate", json={"text": "serendipity"})
    assert response.status_code == 200, response.text
    assert response.json()["mode"] == "word"
    assert response.json()["translation"] == "意外发现珍宝的运气"
    assert seen == ["https://translate.example/api/translate"]


def test_openai_responses_mode(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Responses 模式使用 instructions + input，并解析 output 数组。"""

    configure_openai(client, api_mode="responses")
    use_openai_channels(client)
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(
            200,
            json={
                "output": [
                    {"type": "reasoning", "summary": []},
                    {
                        "type": "message",
                        "content": [
                            {"type": "output_text", "text": "你好，"},
                            {"type": "output_text", "text": "世界。"},
                        ],
                    },
                ],
            },
        )

    patch_http(monkeypatch, handler)
    response = client.post(
        "/api/v1/translate",
        json={"text": "Hello world, how are you today?"},
    )
    assert response.status_code == 200, response.text
    assert response.json()["translation"] == "你好，世界。"
    request = seen[0]
    assert str(request.url) == "https://translate.example/v1/responses"
    body = json.loads(request.content)
    assert body["model"] == "translate-test"
    assert body["instructions"] == translation_api.TEXT_SYSTEM_PROMPT
    assert "Hello world, how are you today?" in body["input"]
    assert body["max_output_tokens"] == 1_024
    assert "messages" not in body


def test_openai_responses_output_text_shortcut() -> None:
    """优先使用 output_text 字段。"""

    from app.translation_service import responses_output_text

    assert responses_output_text({"output_text": "译文"}) == "译文"
    assert responses_output_text({"output": []}) is None
    assert responses_output_text("bad") is None


def test_openai_custom_text_prompt(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """句子翻译使用自定义提示词；单词仍用内置词典提示词。"""

    saved = configure_openai(client, text_prompt="  你是专业的技术文档译者。  ")
    assert saved["text_prompt"] == "你是专业的技术文档译者。"
    use_openai_channels(client)
    prompts: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        prompts.append(json.loads(request.content)["messages"][0]["content"])
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": "译文"}}]},
        )

    patch_http(monkeypatch, handler)
    client.post(
        "/api/v1/translate",
        json={"text": "This is a longer sentence."},
    ).raise_for_status()
    client.post("/api/v1/translate", json={"text": "hello"}).raise_for_status()
    assert prompts == [
        "你是专业的技术文档译者。",
        translation_api.WORD_SYSTEM_PROMPT,
    ]


def test_openai_unconfigured_returns_409(client: TestClient) -> None:
    """选了 OpenAI 兼容但没有密钥或模型时提示去设置。"""

    use_openai_channels(client)
    response = client.post(
        "/api/v1/translate",
        json={"text": "This is a longer sentence."},
    )
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "translation_unavailable"

    configure_openai(client, model="")
    response = client.post("/api/v1/translate", json={"text": "hello"})
    assert response.status_code == 409


def patch_models_http(
    monkeypatch: pytest.MonkeyPatch,
    handler: Callable[[httpx.Request], httpx.Response],
) -> None:
    """把模型列表请求的 HTTP 客户端换成 MockTransport。"""

    from app.translation_service import list_openai_models as real_list

    def wrapped(session, user_id, settings, payload, client=None):
        with httpx.Client(transport=httpx.MockTransport(handler)) as http:
            return real_list(session, user_id, settings, payload, client=http)

    monkeypatch.setattr(translation_api, "list_openai_models", wrapped)


def test_openai_list_models(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """可用未保存的地址和密钥获取模型；留空时使用已保存配置。"""

    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(
            200,
            json={"data": [{"id": "model-a"}, {"id": "model-b"}, {"id": "model-a"}]},
        )

    patch_models_http(monkeypatch, handler)
    path = f"{OPENAI_PATH}/models"

    missing = client.post(path, json={})
    assert missing.status_code == 400

    draft = client.post(
        path,
        json={"base_url": "https://draft.example/v1#", "api_key": "draft-key"},
    )
    assert draft.status_code == 200, draft.text
    assert draft.json() == {"models": ["model-a", "model-b"]}
    assert str(seen[-1].url) == "https://draft.example/v1/models"
    assert seen[-1].headers["Authorization"] == "Bearer draft-key"

    configure_openai(client)
    saved = client.post(path)
    assert saved.status_code == 200
    assert str(seen[-1].url) == "https://translate.example/v1/models"
    assert seen[-1].headers["Authorization"] == "Bearer openai-translation-key"

    # 已保存的密钥不会发给另一个服务：换源留空按免鉴权请求。
    other = client.post(path, json={"base_url": "https://other.example/v1"})
    assert other.status_code == 200, other.text
    assert str(seen[-1].url) == "https://other.example/v1/models"
    assert "Authorization" not in seen[-1].headers

    # 同源勾选清除后也不再携带已保存的密钥。
    cleared = client.post(path, json={"clear_api_key": True})
    assert cleared.status_code == 200, cleared.text
    assert str(seen[-1].url) == "https://translate.example/v1/models"
    assert "Authorization" not in seen[-1].headers


def test_openai_list_models_upstream_error(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """上游失败映射为 502。"""

    patch_models_http(
        monkeypatch,
        lambda request: httpx.Response(401, json={"error": {"message": "bad"}}),
    )
    response = client.post(
        f"{OPENAI_PATH}/models",
        json={"base_url": "https://draft.example/v1", "api_key": "draft-key"},
    )
    assert response.status_code == 502


TEST_PATH = f"{OPENAI_PATH}/test"


def patch_test_http(
    monkeypatch: pytest.MonkeyPatch,
    handler: Callable[[httpx.Request], httpx.Response],
) -> None:
    """把测试连接请求的 HTTP 客户端换成 MockTransport。"""

    from app.translation_service import verify_openai_connection as real_verify

    def wrapped(session, user_id, settings, payload, client=None):
        with httpx.Client(transport=httpx.MockTransport(handler)) as http:
            return real_verify(session, user_id, settings, payload, client=http)

    monkeypatch.setattr(translation_api, "verify_openai_connection", wrapped)


def test_openai_test_connection_does_not_save(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """未保存的配置可以直接测试；测试后读回的设置不变。"""

    captured: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": "这是一个连接测试。"}}]},
        )

    patch_test_http(monkeypatch, handler)
    before = client.get(OPENAI_PATH).json()
    response = client.post(
        TEST_PATH,
        json={
            "api_mode": "chat",
            "base_url": "https://translate.example/v1",
            "api_key": "draft-key",
            "model": "draft-model",
        },
    )
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["model"] == "draft-model"
    assert payload["endpoint"] == "https://translate.example/v1/chat/completions"
    assert payload["translation"] == "这是一个连接测试。"
    assert "draft-key" not in response.text
    assert captured[0].headers["Authorization"] == "Bearer draft-key"
    assert client.get(OPENAI_PATH).json() == before


def test_openai_test_uses_saved_key_and_drops_it_for_new_service(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """密钥留空时同源使用已保存的密钥；更换服务且未填密钥时不带密钥请求。"""

    configure_openai(client)
    requests_seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests_seen.append(request)
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": "译文"}}]},
        )

    patch_test_http(monkeypatch, handler)
    same_service = client.post(
        TEST_PATH,
        json={
            "api_mode": "chat",
            "base_url": "https://translate.example/v1",
            "model": "translate-test",
        },
    )
    assert same_service.status_code == 200, same_service.text
    assert len(requests_seen) == 1
    assert requests_seen[0].headers["Authorization"] == "Bearer openai-translation-key"

    other_service = client.post(
        TEST_PATH,
        json={
            "api_mode": "chat",
            "base_url": "https://other.example/v1",
            "model": "translate-test",
        },
    )
    assert other_service.status_code == 200, other_service.text
    assert len(requests_seen) == 2
    assert "Authorization" not in requests_seen[1].headers
    assert str(requests_seen[1].url) == "https://other.example/v1/chat/completions"

    cleared = client.post(
        TEST_PATH,
        json={
            "api_mode": "chat",
            "base_url": "https://translate.example/v1",
            "model": "translate-test",
            "clear_api_key": True,
        },
    )
    assert cleared.status_code == 200, cleared.text
    assert len(requests_seen) == 3
    assert "Authorization" not in requests_seen[2].headers


def test_openai_test_requires_address_and_model(client: TestClient) -> None:
    """缺少地址或模型时返回 400；密钥可为空。"""

    missing_address = client.post(
        TEST_PATH,
        json={"api_mode": "chat", "model": "draft-model", "api_key": "draft-key"},
    )
    assert missing_address.status_code == 400
    assert "接口地址" in missing_address.json()["detail"]

    missing_model = client.post(
        TEST_PATH,
        json={
            "api_mode": "chat",
            "base_url": "https://translate.example/v1",
            "api_key": "draft-key",
        },
    )
    assert missing_model.status_code == 400
    assert "模型名称" in missing_model.json()["detail"]


def test_openai_test_responses_mode_and_hash_url(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Responses 模式和「#」强制地址同样可用于测试。"""

    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(
            200,
            json={
                "output": [
                    {
                        "type": "message",
                        "content": [{"type": "output_text", "text": "译文"}],
                    },
                ],
            },
        )

    patch_test_http(monkeypatch, handler)
    response = client.post(
        TEST_PATH,
        json={
            "api_mode": "responses",
            "base_url": "https://translate.example/custom#",
            "api_key": "draft-key",
            "model": "draft-model",
        },
    )
    assert response.status_code == 200, response.text
    assert response.json()["endpoint"] == "https://translate.example/custom"
    assert str(seen[0].url) == "https://translate.example/custom"
    body = json.loads(seen[0].content)
    assert "messages" not in body
    assert "instructions" in body


def test_openai_test_uses_custom_prompt(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """表单自定义提示词用于测试；留空时使用内置提示词。"""

    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": "译文"}}]},
        )

    patch_test_http(monkeypatch, handler)
    client.post(
        TEST_PATH,
        json={
            "api_mode": "chat",
            "base_url": "https://translate.example/v1",
            "api_key": "draft-key",
            "model": "draft-model",
            "text_prompt": "译成正式书面语。",
        },
    ).raise_for_status()
    client.post(
        TEST_PATH,
        json={
            "api_mode": "chat",
            "base_url": "https://translate.example/v1",
            "api_key": "draft-key",
            "model": "draft-model",
        },
    ).raise_for_status()
    prompts = [
        json.loads(request.content)["messages"][0]["content"] for request in seen
    ]
    assert prompts == ["译成正式书面语。", translation_api.TEXT_SYSTEM_PROMPT]


def test_openai_test_upstream_errors(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """上游认证失败、超时和空正文均映射为 502，响应不含密钥。"""

    request_body = {
        "api_mode": "chat",
        "base_url": "https://translate.example/v1",
        "api_key": "draft-key",
        "model": "draft-model",
    }

    def unauthorized(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"error": {"type": "authentication_error"}})

    patch_test_http(monkeypatch, unauthorized)
    response = client.post(TEST_PATH, json=request_body)
    assert response.status_code == 502
    assert "draft-key" not in response.text

    def timeout(request: httpx.Request) -> httpx.Response:
        raise httpx.TimeoutException("slow", request=request)

    patch_test_http(monkeypatch, timeout)
    timed_out = client.post(TEST_PATH, json=request_body)
    assert timed_out.status_code == 502
    assert "draft-key" not in timed_out.text

    def empty_body(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"choices": [{"message": {"content": ""}}]})

    patch_test_http(monkeypatch, empty_body)
    empty = client.post(TEST_PATH, json=request_body)
    assert empty.status_code == 502
    assert "draft-key" not in empty.text


def test_openai_without_api_key(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """免鉴权的 OpenAI 兼容服务：不填密钥即可保存、获取模型、测试和翻译。"""

    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if request.url.path.endswith("/models"):
            return httpx.Response(200, json={"data": [{"id": "local-model"}]})
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": "译文"}}]},
        )

    patch_models_http(monkeypatch, handler)
    patch_test_http(monkeypatch, handler)
    patch_http(monkeypatch, handler)

    draft = {
        "api_mode": "chat",
        "base_url": "http://127.0.0.1:11434/v1",
        "model": "local-model",
    }
    models = client.post(
        f"{OPENAI_PATH}/models", json={"base_url": draft["base_url"]}
    )
    assert models.status_code == 200, models.text
    assert models.json() == {"models": ["local-model"]}
    assert "Authorization" not in seen[-1].headers

    tested = client.post(TEST_PATH, json=draft)
    assert tested.status_code == 200, tested.text
    assert tested.json()["translation"] == "译文"
    assert "Authorization" not in seen[-1].headers

    saved = client.put(OPENAI_PATH, json=draft)
    assert saved.status_code == 200, saved.text
    assert saved.json()["has_api_key"] is False
    use_openai_channels(client)
    response = client.post("/api/v1/translate", json={"text": "Hello there."})
    assert response.status_code == 200, response.text
    assert response.json()["translation"] == "译文"
    for request in seen:
        assert request.headers["User-Agent"] == "MemoIsle/0.1"
        assert "Authorization" not in request.headers
        # 有请求体的 POST 带 JSON 头；GET /models 没有请求体，不需要。
        if request.method == "POST":
            assert request.headers["Content-Type"] == "application/json"


def test_openai_gateway_blocks_default_user_agent(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """网关拦截 HTTP 库默认标识返回 412 时，带产品标识的请求仍可测试和翻译。"""

    configure_openai(client)
    use_openai_channels(client)

    def handler(request: httpx.Request) -> httpx.Response:
        if request.headers["User-Agent"].startswith("python-httpx"):
            return httpx.Response(
                412,
                text="<!DOCTYPE html><html><body>Request blocked</body></html>",
            )
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": "译文"}}]},
        )

    patch_test_http(monkeypatch, handler)
    patch_http(monkeypatch, handler)
    tested = client.post(
        TEST_PATH,
        json={
            "api_mode": "chat",
            "base_url": "https://translate.example/v1",
            "model": "translate-test",
        },
    )
    assert tested.status_code == 200, tested.text
    assert tested.json()["translation"] == "译文"
    response = client.post(
        "/api/v1/translate",
        json={"text": "This is a longer sentence."},
    )
    assert response.status_code == 200, response.text
    assert response.json()["translation"] == "译文"


def test_openai_upstream_block_page_shows_status(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """上游固定返回拦截页时映射为 502，提示带状态码且不含 HTML 正文和密钥。"""

    configure_openai(client)
    use_openai_channels(client)
    block_page = "<!DOCTYPE html><html><body>Request blocked</body></html>"

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(412, text=block_page)

    patch_test_http(monkeypatch, handler)
    patch_http(monkeypatch, handler)
    tested = client.post(
        TEST_PATH,
        json={
            "api_mode": "chat",
            "base_url": "https://translate.example/v1",
            "api_key": "draft-key",
            "model": "translate-test",
        },
    )
    assert tested.status_code == 502
    detail = tested.json()["detail"]
    assert "412" in detail
    assert "blocked" not in detail
    assert "draft-key" not in tested.text
    response = client.post(
        "/api/v1/translate",
        json={"text": "This is a longer sentence."},
    )
    assert response.status_code == 502
    assert "412" in response.json()["detail"]


def test_openai_without_api_key_upstream_401(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """免鉴权请求被上游拒绝时仍返回 502。"""

    patch_test_http(
        monkeypatch,
        lambda request: httpx.Response(401, json={"error": {"message": "denied"}}),
    )
    response = client.post(
        TEST_PATH,
        json={
            "api_mode": "chat",
            "base_url": "https://translate.example/v1",
            "model": "draft-model",
        },
    )
    assert response.status_code == 502

    patch_models_http(
        monkeypatch,
        lambda request: httpx.Response(401, json={"error": {"message": "denied"}}),
    )
    models = client.post(
        f"{OPENAI_PATH}/models", json={"base_url": "https://translate.example/v1"}
    )
    assert models.status_code == 502


# ---------------------------------------------------------------------------
# MyMemory 免密钥渠道
# ---------------------------------------------------------------------------

MYMEMORY_ENDPOINT = "https://api.mymemory.translated.net/get"
MYMEMORY_PATH = "/api/v1/translation-settings/mymemory"
MYMEMORY_TEST_PATH = f"{MYMEMORY_PATH}/test"


def mymemory_ok(text: str, status: object = 200) -> httpx.Response:
    """构造 MyMemory 成功响应；状态码兼容数字和字符串。"""

    return httpx.Response(
        200,
        json={
            "responseData": {"translatedText": text, "match": 0.9},
            "responseStatus": status,
        },
    )


def capture_chunks(
    captured: list[dict[str, str]],
    translations: list[str],
) -> Callable[[httpx.Request], httpx.Response]:
    """记录每段请求参数，并按顺序返回构造好的译文。"""

    counter = {"index": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        params = {key: value for key, value in request.url.params.items()}
        captured.append(params)
        text = translations[min(counter["index"], len(translations) - 1)]
        counter["index"] += 1
        return mymemory_ok(text)

    return handler


def patch_mymemory_test_http(
    monkeypatch: pytest.MonkeyPatch,
    handler: Callable[[httpx.Request], httpx.Response],
) -> None:
    """把测试连接请求的 HTTP 客户端换成 MockTransport。"""

    from app.translation_service import verify_mymemory_connection as real_verify

    def wrapped(settings, payload, client=None):
        with httpx.Client(transport=httpx.MockTransport(handler)) as http:
            return real_verify(settings, payload, client=http)

    monkeypatch.setattr(translation_api, "verify_mymemory_connection", wrapped)


def use_mymemory_channels(client: TestClient) -> None:
    """单词和句子都切到 MyMemory 渠道。"""

    client.put(
        "/api/v1/translation-settings",
        json={"word_provider": "mymemory", "text_provider": "mymemory"},
    ).raise_for_status()


def test_mymemory_word_and_sentence_translation(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """MyMemory 渠道免 Key 可用；单词保持 word 模式且无音标和释义。"""

    use_mymemory_channels(client)
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        assert str(request.url).startswith(MYMEMORY_ENDPOINT)
        assert request.headers["User-Agent"] == "MemoIsle/0.1"
        params = request.url.params
        assert params["langpair"] == "en|zh-CN"
        assert "de" not in params
        if "q=hello" in str(request.url):
            return mymemory_ok("你好")
        return mymemory_ok("这是一个连接测试")

    patch_http(monkeypatch, handler)
    word = client.post("/api/v1/translate", json={"text": "hello"})
    assert word.status_code == 200, word.text
    payload = word.json()
    assert payload["mode"] == "word"
    assert payload["provider"] == "mymemory"
    assert payload["translation"] == "你好"
    assert payload["phonetic"] is None
    assert payload["senses"] == []

    sentence = client.post(
        "/api/v1/translate",
        json={"text": "This is a longer sentence."},
    )
    assert sentence.status_code == 200, sentence.text
    payload = sentence.json()
    assert payload["mode"] == "text"
    assert payload["provider"] == "mymemory"
    assert payload["translation"] == "这是一个连接测试"


def test_mymemory_language_directions(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """含假名按日译中，其余含汉字按中译英，其他英译中。"""

    use_mymemory_channels(client)
    pairs: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        pairs.append(request.url.params["langpair"])
        if request.url.params["langpair"] == "zh-CN|en":
            return mymemory_ok("Hello")
        return mymemory_ok("你好")

    patch_http(monkeypatch, handler)
    client.post("/api/v1/translate", json={"text": "こんにちは、今日はいい天気です。"})
    client.post("/api/v1/translate", json={"text": "今天天气很好。"})
    client.post("/api/v1/translate", json={"text": "This is a longer sentence."})
    assert pairs == ["ja|zh-CN", "zh-CN|en", "en|zh-CN"]


def test_mymemory_email_sent_only_when_saved(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """保存邮箱后请求带 de，清空后不再携带。"""

    use_mymemory_channels(client)
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return mymemory_ok("你好")

    patch_http(monkeypatch, handler)
    client.post("/api/v1/translate", json={"text": "This is a longer sentence."})
    assert "de" not in seen[-1].url.params

    client.put(
        MYMEMORY_PATH,
        json={"email": "  User@Example.COM  "},
    ).raise_for_status()
    client.post("/api/v1/translate", json={"text": "This is a longer sentence."})
    assert seen[-1].url.params["de"] == "user@example.com"

    client.put(MYMEMORY_PATH, json={"email": None}).raise_for_status()
    client.post("/api/v1/translate", json={"text": "This is a longer sentence."})
    assert "de" not in seen[-1].url.params


def test_mymemory_long_chinese_text_chunked_in_order(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """长中文按字节分段，每段不超过 500 字节且顺序拼接。"""

    use_mymemory_channels(client)
    text = ("今天天气很好，我们出门散步。" * 100)[:2000]
    captured: list[dict[str, str]] = []
    handler = capture_chunks(
        captured,
        [f"part-{index}" for index in range(50)],
    )
    patch_http(monkeypatch, handler)
    response = client.post("/api/v1/translate", json={"text": text})
    assert response.status_code == 200, response.text
    assert len(captured) > 1
    # 官方限制单次 500 字节；切段后每段不超过官方上限。
    assert all(len(params["q"].encode("utf-8")) <= 500 for params in captured)
    # 中文源按 zh-CN|en 译成英文。
    assert all(params["langpair"] == "zh-CN|en" for params in captured)
    assert "".join(params["q"] for params in captured) == text
    # 译成英文的各段按原文顺序用空格拼接。
    assert response.json()["translation"] == " ".join(
        f"part-{index}" for index in range(len(captured))
    )


def test_mymemory_long_english_text_joined_in_order(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """长英文在空格处断开，译成中文的各段按原文顺序直接拼接。"""

    use_mymemory_channels(client)
    text = "The quick brown fox jumps over the lazy dog. " * 12
    captured: list[dict[str, str]] = []
    handler = capture_chunks(
        captured,
        [f"第{index}段" for index in range(50)],
    )
    patch_http(monkeypatch, handler)
    response = client.post("/api/v1/translate", json={"text": text.strip()})
    assert response.status_code == 200, response.text
    assert all(len(params["q"].encode("utf-8")) <= 500 for params in captured)
    # 英文源按 en|zh-CN 译成中文。
    assert all(params["langpair"] == "en|zh-CN" for params in captured)
    # 每段都在空格或句末标点处断开，不出现半个单词。
    assert all(
        params["q"].endswith((".", " ")) or params["q"].rstrip().endswith(".")
        for params in captured[:-1]
    )
    assert response.json()["translation"] == "".join(
        f"第{index}段" for index in range(len(captured))
    )


def test_mymemory_break_point_keeps_decimals_domains_and_versions_whole() -> None:
    """半角点号只在后接空白或结尾才算句末，不在小数、域名、版本号中间断开。"""

    from app.mymemory_service import split_mymemory_chunks

    text = (
        "The quick brown fox jumps over the lazy dog and keeps running far away "
        "while the value of pi is 3.14159 and the site is example.com plus the "
        "runtime Node.js and version v2.7.18 in the document. "
    ) * 4
    chunks = split_mymemory_chunks(text)
    assert len(chunks) > 1
    # 各段拼接后等于原文。
    assert "".join(chunks) == text
    assert all(len(chunk.encode("utf-8")) <= 500 for chunk in chunks)
    # 切点规则：前一段以空白结尾，或以「后接空白的句末点号」结尾；
    # 3.14159 / example.com / Node.js / v2.7.18 中的点号不允许成为切点。
    for current, following in zip(chunks, chunks[1:], strict=False):
        if current.endswith("."):
            assert following.startswith((" ", "\n"))
        else:
            assert current.endswith(" ")
    # 关键内容完整保留在某一段中。
    assert any("3.14159" in chunk for chunk in chunks)
    assert any("example.com" in chunk for chunk in chunks)
    assert any("Node.js" in chunk for chunk in chunks)
    assert any("v2.7.18" in chunk for chunk in chunks)

    # 切点正好落在 450 字节边界、边界字符是点号时，同样查看下一个字符。
    head = "a" * (450 - len(" 3.14159"))
    edge = f"{head} 3.14159 tail"
    edge_chunks = split_mymemory_chunks(edge)
    assert "".join(edge_chunks) == edge
    assert all(len(chunk.encode("utf-8")) <= 500 for chunk in edge_chunks)
    assert any("3.14159" in chunk for chunk in edge_chunks)


def test_mymemory_string_response_status(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """responseStatus 为字符串时同样解析；非 200 视为失败。"""

    use_mymemory_channels(client)
    patch_http(monkeypatch, lambda request: mymemory_ok("你好", status="200"))
    ok = client.post("/api/v1/translate", json={"text": "This is a longer sentence."})
    assert ok.status_code == 200, ok.text
    assert ok.json()["translation"] == "你好"

    patch_http(monkeypatch, lambda request: mymemory_ok("你好", status="403"))
    denied = client.post(
        "/api/v1/translate",
        json={"text": "This is a longer sentence."},
    )
    assert denied.status_code == 502


def test_mymemory_quota_signals_show_quota_message(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """HTTP 429、正文状态 429 和 MYMEMORY WARNING 译文都提示额度用完。"""

    use_mymemory_channels(client)
    text = {"text": "This is a longer sentence."}

    patch_http(monkeypatch, lambda request: httpx.Response(429, json={}))
    http_quota = client.post("/api/v1/translate", json=text)
    assert http_quota.status_code == 502
    assert "额度" in http_quota.json()["detail"]
    assert "邮箱" in http_quota.json()["detail"]

    patch_http(monkeypatch, lambda request: mymemory_ok("你好", status=429))
    body_quota = client.post("/api/v1/translate", json=text)
    assert body_quota.status_code == 502
    assert "额度" in body_quota.json()["detail"]

    patch_http(
        monkeypatch,
        lambda request: mymemory_ok(
            "MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE QUOTA FOR TODAY",
        ),
    )
    warning = client.post("/api/v1/translate", json=text)
    assert warning.status_code == 502
    detail = warning.json()["detail"]
    assert "额度" in detail
    # 上游警告内容不透传给前端。
    assert "MYMEMORY" not in detail


def test_mymemory_timeout_and_empty_translation(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """超时和空译文都映射为 502。"""

    use_mymemory_channels(client)
    text = {"text": "This is a longer sentence."}

    def timeout(request: httpx.Request) -> httpx.Response:
        raise httpx.TimeoutException("slow", request=request)

    patch_http(monkeypatch, timeout)
    timed_out = client.post("/api/v1/translate", json=text)
    assert timed_out.status_code == 502
    assert "超时" in timed_out.json()["detail"]

    patch_http(monkeypatch, lambda request: mymemory_ok("   "))
    empty = client.post("/api/v1/translate", json=text)
    assert empty.status_code == 502
    assert "无效" in empty.json()["detail"]

    patch_http(monkeypatch, lambda request: mymemory_ok("&quot;你好&quot;&#39;s"))
    escaped = client.post("/api/v1/translate", json=text)
    assert escaped.status_code == 200, escaped.text
    assert escaped.json()["translation"] == "\"你好\"'s"


def test_mymemory_errors_hide_email_and_source(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """上游失败时错误提示不包含邮箱、原文或完整请求地址。"""

    use_mymemory_channels(client)
    client.put(MYMEMORY_PATH, json={"email": "user@example.com"}).raise_for_status()
    secret_source = "The hidden quotation is private-secret-text"

    def broken(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, json={"error": "upstream exploded"})

    patch_http(monkeypatch, broken)
    response = client.post("/api/v1/translate", json={"text": secret_source})
    assert response.status_code == 502
    detail = response.json()["detail"]
    assert "user@example.com" not in detail
    assert "private-secret-text" not in detail
    assert MYMEMORY_ENDPOINT not in detail
    assert "upstream exploded" not in detail


def test_mymemory_setting_save_read_and_validation(client: TestClient) -> None:
    """邮箱去空白转小写，空值转 None，非法格式被拒绝。"""

    assert client.get(MYMEMORY_PATH).json() == {"email": None}

    saved = client.put(MYMEMORY_PATH, json={"email": "  User@Example.COM  "})
    assert saved.status_code == 200, saved.text
    assert saved.json() == {"email": "user@example.com"}
    assert client.get(MYMEMORY_PATH).json() == {"email": "user@example.com"}

    cleared = client.put(MYMEMORY_PATH, json={"email": "   "})
    assert cleared.status_code == 200, cleared.text
    assert cleared.json() == {"email": None}

    for bad in [
        "plain-address",
        "@example.com",
        "user@",
        "user@example",
        "a b@example.com",
    ]:
        invalid = client.put(MYMEMORY_PATH, json={"email": bad})
        assert invalid.status_code == 422, bad

    # 保存邮箱会建行，渠道设置互不影响。
    client.put(MYMEMORY_PATH, json={"email": "user@example.com"}).raise_for_status()
    client.put(
        "/api/v1/translation-settings",
        json={"word_provider": "openai", "text_provider": "jev"},
    ).raise_for_status()
    assert client.get("/api/v1/translation-settings").json() == {
        "word_provider": "openai",
        "text_provider": "jev",
    }
    assert client.get(MYMEMORY_PATH).json() == {"email": "user@example.com"}


def test_mymemory_test_connection_uses_form_email_without_save(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """测试连接使用表单邮箱，不写库；读回的配置保持不变。"""

    captured: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        assert request.url.params["q"] == "This is a connection test."
        return mymemory_ok("这是一个连接测试")

    patch_mymemory_test_http(monkeypatch, handler)
    before = client.get(MYMEMORY_PATH).json()
    response = client.post(MYMEMORY_TEST_PATH, json={"email": "draft@example.com"})
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["translation"] == "这是一个连接测试"
    assert "连接成功" in payload["message"]
    assert captured[0].url.params["de"] == "draft@example.com"
    # 测试不保存邮箱，正式翻译仍按匿名方式请求。
    assert client.get(MYMEMORY_PATH).json() == before

    patch_mymemory_test_http(monkeypatch, lambda request: httpx.Response(429, json={}))
    quota = client.post(MYMEMORY_TEST_PATH, json={"email": "draft@example.com"})
    assert quota.status_code == 502
    assert "额度" in quota.json()["detail"]
    assert "draft@example.com" not in quota.json()["detail"]
    assert client.get(MYMEMORY_PATH).json() == before


def test_mymemory_requires_authentication(client: TestClient) -> None:
    """正常模式下匿名请求不能读取、保存或测试 MyMemory 配置。"""

    client.app.state.settings = replace(
        client.app.state.settings,
        auth_dev_mode=False,
    )
    assert client.get(MYMEMORY_PATH).status_code == 401
    assert client.put(MYMEMORY_PATH, json={"email": None}).status_code == 401
    assert client.post(MYMEMORY_TEST_PATH, json={"email": None}).status_code == 401


def test_mymemory_long_translation_keeps_tail_beyond_5000_chars(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """2000 字中文分段译成英文后超过 5000 字符，末段译文完整保留不截断。"""

    use_mymemory_channels(client)
    text = ("今天天气很好，我们出门散步，路上看到了很多花。" * 200)[:2000]
    captured: list[dict[str, str]] = []
    # 每段返回接近真实长度的英文（约 575 字符），总长远超 5000 且低于上限。
    segment = (
        "The weather was lovely today, so we went out for a walk and saw "
        "many beautiful flowers along the way, which made everyone feel "
        "extremely happy and relaxed throughout the whole afternoon. "
    )
    counter = {"index": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append({k: v for k, v in request.url.params.items()})
        counter["index"] += 1
        return mymemory_ok(f"{segment * 3}TAIL-{counter['index']}.")

    patch_http(monkeypatch, handler)
    response = client.post("/api/v1/translate", json={"text": text})
    assert response.status_code == 200, response.text
    translation = response.json()["translation"]
    assert len(captured) > 1
    assert len(translation) > 5_000
    assert len(translation) < MYMEMORY_MAX_TRANSLATION_CHARS
    # 最后一段的译文完整出现在末尾，没有被 5000 字符上限截断。
    assert translation.endswith(f"TAIL-{len(captured)}.")


def test_mymemory_translation_over_limit_returns_502(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """译文超过合理长度上限时报错，而不是返回半截译文。"""

    use_mymemory_channels(client)
    patch_http(monkeypatch, lambda request: mymemory_ok("word " * 5_000))
    response = client.post("/api/v1/translate", json={"text": "hello"})
    assert response.status_code == 502
    assert "长度" in response.json()["detail"]
def test_mymemory_upstream_failure_returns_502(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """任一段失败整体失败，不返回半截译文。"""

    use_mymemory_channels(client)
    text = "今天天气很好，我们出门散步。" * 40
    state = {"calls": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        state["calls"] += 1
        if state["calls"] == 2:
            return httpx.Response(500, text="broken")
        return mymemory_ok(f"第{state['calls']}段")

    patch_http(monkeypatch, handler)
    response = client.post("/api/v1/translate", json={"text": text})
    assert response.status_code == 502
    assert state["calls"] >= 2
