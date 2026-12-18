"""模型服务设置相关的请求与响应模型。"""

from __future__ import annotations

from enum import StrEnum
from ipaddress import IPv4Address, ip_address
from typing import Literal
from urllib.parse import urlsplit, urlunsplit

from pydantic import BaseModel, Field, SecretStr, field_validator


def normalize_model_base_url(value: str | None) -> str | None:
    """校验基础地址，完整模型接口地址会去掉已知端点后缀。"""

    cleaned = (value or "").strip()
    if not cleaned:
        return None
    if any(char.isspace() or ord(char) < 32 for char in cleaned):
        raise ValueError("请求地址不能包含空白或控制字符")
    try:
        parsed = urlsplit(cleaned)
        if (
            parsed.scheme not in {"http", "https"}
            or not parsed.hostname
            or parsed.username is not None
            or parsed.password is not None
            or parsed.query
            or parsed.fragment
            or "\\" in cleaned
            or parsed.port == 0
        ):
            raise ValueError("invalid_model_url")
    except ValueError as error:
        raise ValueError("请填写不含凭据或查询参数的 HTTP(S) 地址") from error
    path = parsed.path.rstrip("/")
    for endpoint in ("/chat/completions", "/systemone"):
        if path.endswith(endpoint):
            path = path.removesuffix(endpoint).rstrip("/")
            break
    return urlunsplit((parsed.scheme, parsed.netloc, path, "", ""))


def normalize_local_model_base_url(value: str | None) -> str | None:
    """仅允许回环、IPv4 私网及 IPv6 唯一本地地址，禁止凭据和域名解析。"""

    base = normalize_model_base_url(value)
    if not base:
        return None
    host = urlsplit(base).hostname or ""
    if host == "localhost":
        return base
    address = ip_address(host)
    if "%" in host:
        raise ValueError("本机地址不能包含区域标识")
    if address.is_loopback:
        return base
    # is_private 还包含文档、链路本地等保留地址，按网段前缀明确限制。
    first, second = address.packed[:2]
    if isinstance(address, IPv4Address):
        if (
            first == 10
            or (first == 172 and 16 <= second <= 31)
            or (first == 192 and second == 168)
        ):
            return base
    elif first in {0xFC, 0xFD}:
        return base
    raise ValueError("请填写本机或私网模型地址")


class ModelProvider(StrEnum):
    """设置页支持的分类模型服务。"""

    DEEPSEEK = "deepseek"
    JEV = "jev"


class ModelSettingUpdate(BaseModel):
    """保存模型配置；空密钥保留原有凭据。"""

    model: str | None = Field(default=None, min_length=1, max_length=200)
    local_enabled: bool = False
    local_base_url: str | None = Field(default=None, max_length=2_048)
    local_model: str | None = Field(default=None, max_length=200)
    enabled: bool = True
    api_key: SecretStr | None = None
    base_url: str | None = Field(default=None, max_length=2_048)
    # 低于该置信度的分类结果进人工确认中心；留空沿用原值。
    min_confidence: float | None = Field(default=None, ge=0.0, le=1.0)

    @field_validator("local_base_url")
    @classmethod
    def validate_local_base_url(cls, value: str | None) -> str | None:
        return normalize_local_model_base_url(value)

    @field_validator("local_model")
    @classmethod
    def validate_local_model(cls, value: str | None) -> str | None:
        return (value or "").strip() or None

    @field_validator("base_url")
    @classmethod
    def validate_base_url(cls, value: str | None) -> str | None:
        """留空恢复默认地址；同时兼容基础地址和完整接口地址。"""

        return normalize_model_base_url(value)

    @field_validator("model")
    @classmethod
    def validate_model(cls, value: str | None) -> str:
        """去除模型名称两端空白并拒绝空名称。"""

        cleaned = (value or "").strip()
        if not cleaned:
            raise ValueError("请填写模型名称")
        return cleaned


class ModelSettingRead(BaseModel):
    """模型设置摘要，不返回明文或密文凭据。"""

    provider: ModelProvider
    model: str
    base_url: str
    default_base_url: str
    custom_base_url: str | None = None
    enabled: bool
    local_enabled: bool = False
    local_base_url: str | None = None
    local_model: str | None = None
    has_api_key: bool
    key_hint: str
    credential_source: Literal["account", "environment", "none"]
    has_custom_settings: bool
    error: str | None = None
    # 生效的自动分类置信度阈值，以及服务器默认值。
    min_confidence: float = 0.7
    default_min_confidence: float = 0.7


class ModelConnectionResult(BaseModel):
    """模型服务的最小请求测试结果。"""

    provider: ModelProvider
    model: str
    message: str


class WordTranslationProvider(StrEnum):
    """单词划词翻译渠道。"""

    YOUDAO = "youdao"
    DEEPSEEK = "deepseek"
    JEV = "jev"


class TextTranslationProvider(StrEnum):
    """句子划词翻译渠道。"""

    DEEPSEEK = "deepseek"
    JEV = "jev"


class TranslationSettingRead(BaseModel):
    """当前账号的划词翻译渠道。"""

    word_provider: WordTranslationProvider
    text_provider: TextTranslationProvider


class LocalTranslationConfig(TranslationSettingRead):
    """扩展需要的最小配置，不包含远程地址或密钥。"""

    enabled: bool
    base_url: str | None
    model: str | None
    word_system_prompt: str
    text_system_prompt: str


class TranslationSettingUpdate(BaseModel):
    """保存划词翻译渠道。"""

    word_provider: WordTranslationProvider
    text_provider: TextTranslationProvider


class TranslateRequest(BaseModel):
    """划词翻译请求；去掉首尾空白后限制在 1–2000 字。"""

    text: str = Field(min_length=1, max_length=2_000)

    @field_validator("text")
    @classmethod
    def strip_text(cls, value: str) -> str:
        """去掉首尾空白，拒绝只含空白的选区。"""

        cleaned = value.strip()
        if not cleaned:
            raise ValueError("请选择要翻译的文字")
        return cleaned


class TranslationSenseRead(BaseModel):
    """单词翻译中的一条释义。"""

    part_of_speech: str | None = None
    definition: str
    example: str | None = None


class TranslateResponse(BaseModel):
    """划词翻译结果。"""

    mode: Literal["word", "text"]
    source_text: str
    translation: str
    phonetic: str | None = None
    senses: list[TranslationSenseRead] = Field(default_factory=list)
    provider: str
