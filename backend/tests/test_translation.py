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
