"""搜索高亮：命中来源、上下文片段与多关键词。"""

from __future__ import annotations

from types import SimpleNamespace
from uuid import uuid4

from app.memo_search import _token_pattern, build_search_match, build_snippet
from fastapi.testclient import TestClient


def _create(client: TestClient, **fields: object) -> dict[str, object]:
    payload = {"client_id": str(uuid4()), "type": "idea", "body": "", **fields}
    response = client.post("/api/v1/memos", json=payload)
    assert response.status_code == 201, response.text
    return response.json()


def test_list_returns_sources_and_snippets(client: TestClient) -> None:
    long_body = "前情提要" * 20 + "这里讲到了向量数据库的索引" + "后续内容" * 20
    memo = _create(client, title="向量笔记", body=long_body, tags=["数据库"])
    response = client.get("/api/v1/memos", params={"q": "向量 数据库"})
    assert response.status_code == 200
    item = next(row for row in response.json()["items"] if row["id"] == memo["id"])
    match = item["search_match"]
    assert match["tokens"] == ["向量", "数据库"]
    assert match["sources"][0] == "title"
    assert "content" in match["sources"]
    assert "tags" in match["sources"]
    snippet = match["snippets"][0]
    assert snippet["source"] == "content"
    assert "向量数据库" in snippet["text"]
    assert snippet["text"].startswith("…") and snippet["text"].endswith("…")
    assert len(snippet["text"]) < len(long_body)


def test_list_without_query_has_no_match(client: TestClient) -> None:
    _create(client, body="正文")
    items = client.get("/api/v1/memos").json()["items"]
    assert all(item["search_match"] is None for item in items)


def test_ocr_and_transcript_sources() -> None:
    memo = SimpleNamespace(
        title="截图",
        body="",
        image_ocr_text="发票号码 12345 金额",
        transcript="会议里提到发票报销",
        tags=[],
    )
    match = build_search_match(memo, ["发票"])
    assert match is not None
    assert match["sources"] == ["ocr", "transcript"]
    assert [item["source"] for item in match["snippets"]] == ["ocr", "transcript"]


def test_regex_special_characters_are_literal() -> None:
    memo = SimpleNamespace(title="C++ (入门)", body="a.b*c", tags=[])
    match = build_search_match(memo, ["C++", "(入门)", ".b*"])
    assert match is not None
    assert match["tokens"] == ["C++", "(入门)", ".b*"]
    assert match["sources"] == ["title", "content"]


def test_snippet_short_text_has_no_ellipsis() -> None:
    pattern = _token_pattern(["Hello"])
    assert build_snippet("say hello  world", pattern) == "say hello world"
    assert build_snippet("nothing", pattern) is None
