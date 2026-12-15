"""跨领域枚举与共用文本校验。"""

from __future__ import annotations

from enum import StrEnum
from urllib.parse import urlsplit


def normalize_optional_text(value: str | None) -> str | None:
    """将空白可选文本统一转换为 ``None``。"""

    if value is None:
        return None
    cleaned = value.strip()
    return cleaned or None


def truncate_optional_text(value: object, max_length: int) -> object:
    """截断过长可选文本；非字符串交给后续类型校验。"""

    if value is None:
        return None
    if not isinstance(value, str):
        return value
    cleaned = value.strip()
    if not cleaned:
        return None
    return cleaned[:max_length]


def normalize_source_url(value: str | None) -> str | None:
    """规范化并校验网页来源链接。"""

    cleaned = normalize_optional_text(value)
    if cleaned is None:
        return None
    parsed = urlsplit(cleaned)
    if parsed.scheme.lower() not in {"http", "https"} or not parsed.netloc:
        raise ValueError("来源链接必须是有效的 HTTP 或 HTTPS 地址")
    return cleaned


class MemoType(StrEnum):
    """条目类型。"""

    WORD = "word"
    RESOURCE = "resource"
    IDEA = "idea"
    IMAGE = "image"


class CloudProvider(StrEnum):
    """支持的云盘服务商。"""

    ALIYUN = "aliyun"
    BAIDU = "baidu"


class MemoStatus(StrEnum):
    """条目状态。"""

    INBOX = "inbox"
    ACTIVE = "active"
    ARCHIVED = "archived"
    TRASHED = "trashed"


class MemoSort(StrEnum):
    """资料库列表排序方式。"""

    UPDATED_DESC = "updated_desc"
    UPDATED_ASC = "updated_asc"
    CREATED_DESC = "created_desc"
    CREATED_ASC = "created_asc"
    TITLE_ASC = "title_asc"
    TITLE_DESC = "title_desc"
    OPENED_DESC = "opened_desc"
    # 有搜索词时按命中相关度排序（标题 > 标签 > 正文）；无搜索词等同 updated_desc。
    RELEVANCE = "relevance"


class ReviewFeedback(StrEnum):
    """单词复习反馈。"""

    FORGOT = "forgot"
    FUZZY = "fuzzy"
    REMEMBERED = "remembered"


class ResourceCategory(StrEnum):
    """网页资料的系统分类。"""

    LEARNING = "learning"
    ARTICLE = "article"
    MEDIA = "media"
    TOOL = "tool"
    BOOK_PAPER = "book_paper"
    PRODUCT = "product"
    OTHER = "other"


class ResourceCategoryRuleMatchType(StrEnum):
    """用户分类规则的匹配范围。"""

    DOMAIN = "domain"
    URL = "url"
    TEXT = "text"


class ResourceKind(StrEnum):
    """网页资料的内容形态。"""

    ARTICLE = "article"
    VIDEO = "video"
    COURSE = "course"
    TOOL = "tool"
    BOOK = "book"
    OTHER = "other"


class ResourceReadingStatus(StrEnum):
    """网页资料的阅读进度。"""

    UNREAD = "unread"
    READING = "reading"
    COMPLETED = "completed"
    ARCHIVED = "archived"


class ResourceProcessStatus(StrEnum):
    """网页资料后台处理状态。"""

    NONE = "none"
    PENDING = "pending"
    PROCESSING = "processing"
    READY = "ready"
    FAILED = "failed"


class LinkHealthStatus(StrEnum):
    """网页链接巡检状态。"""

    UNCHECKED = "unchecked"
    HEALTHY = "healthy"
    REDIRECTED = "redirected"
    CHANGED = "changed"
    AUTH_REQUIRED = "auth_required"
    TEMPORARY_FAILURE = "temporary_failure"
    FAILED = "failed"
    IGNORED = "ignored"


class LinkHealthAction(StrEnum):
    """用户对网页巡检结果执行的处理动作。"""

    RETRY = "retry"
    IGNORE = "ignore"
    RESUME = "resume"
    ADOPT_REDIRECT = "adopt_redirect"
    UPDATE_URL = "update_url"
    UPDATE_METADATA = "update_metadata"
    DELETE = "delete"

