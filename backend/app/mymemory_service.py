"""MyMemory 官方接口的免密钥翻译渠道。

接口固定为 ``https://api.mymemory.translated.net/get``，无需注册和
API Key；邮箱选填，只用于提升每日免费额度。选中文字与所填邮箱都会
发送给 MyMemory，调用方不得携带密钥等隐私内容。
"""

from __future__ import annotations

import html
import re
import time

import httpx

from app.translation_service import PRODUCT_USER_AGENT, TranslationUpstreamError

MYMEMORY_ENDPOINT = "https://api.mymemory.translated.net/get"
# 官方单次请求限制 500 字节，按 UTF-8 留出余量，避免整段被上游拒绝。
MYMEMORY_CHUNK_LIMIT_BYTES = 450
MYMEMORY_REQUEST_TIMEOUT_SECONDS = 10.0
MYMEMORY_TOTAL_TIMEOUT_SECONDS = 25.0
MYMEMORY_TEST_TEXT = "This is a connection test."

# 含假名按日语处理；其余含汉字按中文处理，法语、韩语等会按英语翻译。
_KANA = re.compile(r"[\u3040-\u30ff]")
_HAN = re.compile(r"[\u3400-\u9fff\uf900-\ufaff]")
# 句末标点（含换行）优先断开，其次空格。
_SENTENCE_BREAKS = set("。！？；.!?\n")
_QUOTA_MESSAGE = (
    "MyMemory 今日免费额度已用完，可在设置中填写邮箱提升额度，"
    "或更换网络出口后重试"
)
_CONNECTION_MESSAGE = "MyMemory 连接失败或响应无效，请稍后重试"
_TIMEOUT_MESSAGE = "MyMemory 响应超时，请稍后重试"


def mymemory_langpair(text: str) -> str:
    """按选区语言选择方向：假名日译中，其余含汉字中译英，其他英译中。"""

    if _KANA.search(text):
        return "ja|zh-CN"
    if _HAN.search(text):
        return "zh-CN|en"
    return "en|zh-CN"


def split_mymemory_chunks(text: str) -> list[str]:
    """按 UTF-8 字节数切段；优先句末标点，其次空格，不拆坏字符。"""

    chunks: list[str] = []
    rest = text
    while len(rest.encode("utf-8")) > MYMEMORY_CHUNK_LIMIT_BYTES:
        cut = _break_point(rest)
        chunks.append(rest[:cut])
        rest = rest[cut:]
    if rest:
        chunks.append(rest)
    return chunks


def _break_point(text: str) -> int:
    """返回不超过字节上限的最佳切点，单位是字符数。"""

    used = 0
    fitted = 0
    sentence_cut = 0
    space_cut = 0
    for index, char in enumerate(text):
        size = len(char.encode("utf-8"))
        if used + size > MYMEMORY_CHUNK_LIMIT_BYTES:
            break
        used += size
        fitted = index + 1
        if char in _SENTENCE_BREAKS:
            sentence_cut = index + 1
        elif char.isspace():
            space_cut = index + 1
    if sentence_cut:
        return sentence_cut
    if space_cut:
        return space_cut
    # 没有合适断点时按完整字符硬切；``fitted`` 是不拆坏字符的边界。
    return fitted


def translate_mymemory(
    text: str,
    email: str | None,
    client: httpx.Client,
) -> str:
    """把整段文本切段逐段串行请求；任一段失败则整体失败。

    译成中文的各段直接拼接，译成英文的各段用空格拼接，保证分段
    顺序不乱、不返回半截译文。
    """

    langpair = mymemory_langpair(text)
    joiner = "" if langpair.endswith("zh-CN") else " "
    deadline = time.monotonic() + MYMEMORY_TOTAL_TIMEOUT_SECONDS
    translations: list[str] = []
    for chunk in split_mymemory_chunks(text):
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TranslationUpstreamError(_TIMEOUT_MESSAGE)
        translations.append(
            _request_chunk(
                chunk,
                langpair,
                email,
                client,
                timeout=min(MYMEMORY_REQUEST_TIMEOUT_SECONDS, remaining),
            ),
        )
    return joiner.join(part.strip() for part in translations)


def _request_chunk(
    text: str,
    langpair: str,
    email: str | None,
    client: httpx.Client,
    *,
    timeout: float,
) -> str:
    """请求一段文本并解析出译文；错误提示不携带原文或上游正文。"""

    params: dict[str, str] = {"q": text, "langpair": langpair}
    # 邮箱只用于提升免费额度；留空按匿名方式请求。
    if email:
        params["de"] = email
    try:
        response = client.get(
            MYMEMORY_ENDPOINT,
            params=params,
            headers={"User-Agent": PRODUCT_USER_AGENT},
            timeout=timeout,
        )
    except httpx.TimeoutException as error:
        raise TranslationUpstreamError(_TIMEOUT_MESSAGE) from error
    except httpx.HTTPError as error:
        raise TranslationUpstreamError(_CONNECTION_MESSAGE) from error
    if response.status_code == 429:
        raise TranslationUpstreamError(_QUOTA_MESSAGE)
    if response.status_code >= 400:
        raise TranslationUpstreamError(
            f"MyMemory 请求失败（HTTP {response.status_code}）",
        )
    try:
        payload = response.json()
    except ValueError as error:
        raise TranslationUpstreamError(_CONNECTION_MESSAGE) from error
    return _parse_translation(payload)


def _parse_translation(payload: object) -> str:
    """解析 MyMemory 响应；``responseStatus`` 兼容数字和字符串。"""

    if not isinstance(payload, dict):
        raise TranslationUpstreamError(_CONNECTION_MESSAGE)
    status = payload.get("responseStatus")
    if isinstance(status, str) and status.strip().isdigit():
        status = int(status.strip())
    if status == 429:
        raise TranslationUpstreamError(_QUOTA_MESSAGE)
    if status != 200:
        raise TranslationUpstreamError(_CONNECTION_MESSAGE)
    data = payload.get("responseData")
    translated = data.get("translatedText") if isinstance(data, dict) else None
    if not isinstance(translated, str):
        raise TranslationUpstreamError(_CONNECTION_MESSAGE)
    if translated.strip().upper().startswith("MYMEMORY WARNING"):
        # 上游把额度警告写进译文，这里统一提示而不透传警告内容。
        raise TranslationUpstreamError(_QUOTA_MESSAGE)
    cleaned = html.unescape(translated).strip()
    if not cleaned:
        raise TranslationUpstreamError(_CONNECTION_MESSAGE)
    return cleaned
