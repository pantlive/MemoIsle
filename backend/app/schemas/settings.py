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
    OPENAI = "openai"
    MYMEMORY = "mymemory"


class TextTranslationProvider(StrEnum):
    """句子划词翻译渠道。"""

    DEEPSEEK = "deepseek"
    JEV = "jev"
    OPENAI = "openai"
    MYMEMORY = "mymemory"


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


OpenAIApiMode = Literal["chat", "responses"]


def normalize_openai_base_url(value: str | None) -> str | None:
    """校验翻译服务地址；结尾「#」表示请求时原样使用，保存时保留该标记。"""

    cleaned = (value or "").strip()
    if not cleaned:
        return None
    if cleaned.endswith("#"):
        raw = cleaned[:-1].strip()
        if not raw:
            raise ValueError("请填写接口地址")
        normalize_model_base_url(raw)
        return f"{raw}#"
    if "#" in cleaned:
        raise ValueError("「#」只能放在地址结尾")
    base = normalize_model_base_url(cleaned)
    if base and base.endswith("/responses"):
        base = base.removesuffix("/responses").rstrip("/")
    return base


class TranslationOpenAIUpdate(BaseModel):
    """保存划词翻译专用的 OpenAI 兼容服务。

    密钥可选：留空且服务地址未更换时保留原有凭据；更换地址或勾选
    ``clear_api_key`` 时清空已保存的密钥，适配免鉴权的本地或内网服务。
    """

    api_mode: OpenAIApiMode = "chat"
    base_url: str | None = Field(default=None, max_length=2_048)
    api_key: SecretStr | None = None
    # 未填新密钥时丢弃已保存的密钥，用于从有密钥切换到免鉴权服务。
    clear_api_key: bool = False
    model: str | None = Field(default=None, max_length=200)
    # 句子翻译的系统提示词；留空使用内置提示词。
    text_prompt: str | None = Field(default=None, max_length=4_000)

    @field_validator("base_url")
    @classmethod
    def validate_base_url(cls, value: str | None) -> str | None:
        return normalize_openai_base_url(value)

    @field_validator("model", "text_prompt")
    @classmethod
    def strip_optional(cls, value: str | None) -> str | None:
        return (value or "").strip() or None


class TranslationOpenAIRead(BaseModel):
    """翻译服务配置摘要，不返回明文或密文凭据。"""

    api_mode: OpenAIApiMode
    base_url: str | None
    model: str | None
    text_prompt: str | None
    default_text_prompt: str
    has_api_key: bool
    key_hint: str
    # 按「#」规则和 API 模式拼出的实际请求地址，供设置页预览。
    resolved_endpoint: str | None
    error: str | None = None


class TranslationOpenAIModelsRequest(BaseModel):
    """拉取模型列表；地址和密钥留空时使用已保存的配置，密钥本身可为空。"""

    base_url: str | None = Field(default=None, max_length=2_048)
    api_key: SecretStr | None = None
    # 忽略已保存的密钥，按免鉴权方式请求。
    clear_api_key: bool = False

    @field_validator("base_url")
    @classmethod
    def validate_base_url(cls, value: str | None) -> str | None:
        return normalize_openai_base_url(value)


class TranslationOpenAIModels(BaseModel):
    """上游 /models 返回的模型 ID。"""

    models: list[str]


class TranslationOpenAITestResult(BaseModel):
    """翻译服务连接测试结果，不包含密钥。"""

    model: str
    endpoint: str
    translation: str
    message: str


class TranslationMyMemoryUpdate(BaseModel):
    """保存 MyMemory 渠道的邮箱；留空按匿名方式请求。

    MyMemory 无需注册和 API Key，邮箱只用于提升每日免费额度，
    会随翻译请求原样发给上游，因此不保存登录邮箱，由用户自行填写。
    """

    email: str | None = Field(default=None, max_length=320)

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: str | None) -> str | None:
        """去空白并统一小写；空值转 None，格式校验与注册邮箱一致。"""

        cleaned = (value or "").strip().lower()
        if not cleaned:
            return None
        if "@" not in cleaned or cleaned.startswith("@") or cleaned.endswith("@"):
            raise ValueError("请输入有效的邮箱地址")
        local, domain = cleaned.rsplit("@", 1)
        if not local or not domain or "." not in domain or " " in cleaned:
            raise ValueError("请输入有效的邮箱地址")
        return cleaned


class TranslationMyMemoryRead(BaseModel):
    """MyMemory 渠道配置摘要；邮箱按账号保存且会发给上游。"""

    email: str | None = None


class TranslationMyMemoryTestResult(BaseModel):
    """MyMemory 连接测试结果，不包含邮箱。"""

    translation: str
    message: str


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
