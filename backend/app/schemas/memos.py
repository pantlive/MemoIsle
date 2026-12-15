"""条目、分类、云盘、电子书、链接健康与同步相关模型。"""

from __future__ import annotations

from datetime import UTC, datetime
from enum import StrEnum
from typing import Literal
from uuid import UUID

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    ValidationInfo,
    field_serializer,
    field_validator,
    model_validator,
)

from app.resource_classification_quality import (
    ClassificationAssessment,
    ClassificationConfirmation,
)
from app.resource_classification_retry import MAX_AUTOMATIC_RETRIES
from app.schemas.common import (
    CloudProvider,
    LinkHealthAction,
    LinkHealthStatus,
    MemoSort,
    MemoStatus,
    MemoType,
    ResourceCategory,
    ResourceCategoryRuleMatchType,
    ResourceKind,
    ResourceProcessStatus,
    ResourceReadingStatus,
    normalize_optional_text,
    normalize_source_url,
    truncate_optional_text,
)


class ResourceClassificationJobRead(BaseModel):
    """网页批量模型分类的安全进度摘要。"""

    model_config = ConfigDict(from_attributes=True)

    id: str
    status: str
    model: str
    automatic: bool = False
    total_count: int
    processed_count: int
    succeeded_count: int
    failed_count: int
    skipped_count: int
    error: str | None
    error_code: str | None = None
    retry_count: int = 0
    retry_limit: int = MAX_AUTOMATIC_RETRIES
    next_retry_at: datetime | None = None
    created_at: datetime
    finished_at: datetime | None

    @field_serializer("created_at", "finished_at", "next_retry_at")
    def serialize_utc_datetime(self, value: datetime | None) -> str | None:
        """SQLite 时间按 UTC 输出，保证浏览器正确显示重试等待时间。"""

        if value is None:
            return None
        aware = value if value.tzinfo is not None else value.replace(tzinfo=UTC)
        return aware.astimezone(UTC).isoformat().replace("+00:00", "Z")


class ResourceClassificationState(BaseModel):
    """当前账号待处理网页数量和最近一次任务。"""

    pending_count: int
    classified_count: int
    protected_count: int
    deferred_count: int = 0
    review_count: int = 0
    classified_retry_count: int = 0
    folder_retry_count: int = 0
    job: ResourceClassificationJobRead | None


class BookmarkFolderMappingRead(BaseModel):
    """一个书签文件夹或标签对应的分类。"""

    key: str
    kind: Literal["folder", "tag"]
    text: str
    page_count: int
    # pending 还没判断；mapped 对应到分类；unmapped 没有对应分类或设为不沿用。
    status: Literal["pending", "mapped", "unmapped"]
    source: Literal["jev", "manual"] | None
    category_code: str | None
    category_label: str | None
    confidence: float | None


class BookmarkFolderMappingList(BaseModel):
    """书签原归类的对应关系总览。"""

    items: list[BookmarkFolderMappingRead]
    categories: list[dict[str, str]]
    pending_count: int
    page_count: int
    retry_count: int


class BookmarkFolderOverrideRequest(BaseModel):
    """手动指定对应分类、设为不沿用，或恢复由 Jev 判断。"""

    key: str = Field(min_length=1, max_length=1_000)
    mode: Literal["category", "skip", "auto"]
    category_code: str | None = Field(default=None, max_length=50)


class ResourceClassificationReviewCandidate(BaseModel):
    """显示当前模板路径与候选可用性，停用的类别不能采纳。"""

    code: str
    label: str
    probability: float | None = Field(default=None, ge=0, le=1)
    available: bool


class ResourceClassificationReviewItem(BaseModel):
    """复核只读取本人网页与分类证据，不返回私人备注或模型凭据。"""

    id: UUID
    version: int
    title: str
    source_url: str
    current_category_label: str | None
    assessment: ClassificationAssessment | None
    candidates: list[ResourceClassificationReviewCandidate]


class ResourceClassificationReviewList(BaseModel):
    """筛选后的完整总数与分页结果。"""

    items: list[ResourceClassificationReviewItem]
    total_count: int
    limit: int
    offset: int


class ResourceClassificationReviewSelection(BaseModel):
    """使用用户所见版本和可选候选编码保护批量确认。"""

    memo_id: UUID
    expected_version: int = Field(ge=1)
    candidate_code: str | None = Field(default=None, max_length=100)


class ResourceClassificationReviewRequest(BaseModel):
    """每次只确认明确选中的条目，不隐式操作全部筛选结果。"""

    action: Literal["adopt", "keep", "assign"]
    items: list[ResourceClassificationReviewSelection] = Field(
        min_length=1,
        max_length=100,
    )
    category_code: str | None = Field(default=None, max_length=100)

    @model_validator(mode="after")
    def validate_review_request(self) -> ResourceClassificationReviewRequest:
        """拒绝重复条目和缺少目标分类的请求，避免重复提交或误操作。"""

        if len({item.memo_id for item in self.items}) != len(self.items):
            raise ValueError("同一批次不能重复选择网页")
        if self.action == "assign" and not self.category_code:
            raise ValueError("请指定目标分类")
        if self.action != "assign" and self.category_code is not None:
            raise ValueError("当前操作不需要指定统一分类")
        return self


class ResourceClassificationReviewResultItem(BaseModel):
    """逐项返回安全原因，版本变化或巡检异常不会被覆盖。"""

    memo_id: UUID
    status: Literal["updated", "skipped"]
    reason: (
        Literal[
            "missing",
            "conflict",
            "not_pending",
            "no_candidate",
            "category_unavailable",
        ]
        | None
    ) = None


class ResourceClassificationReviewResult(BaseModel):
    """部分条目不再适用时，其余符合条件的选择仍可一次完成。"""

    updated_count: int
    skipped_count: int
    results: list[ResourceClassificationReviewResultItem]


class MemoCreate(BaseModel):
    """创建条目请求。"""

    client_id: UUID
    type: MemoType = MemoType.IDEA
    title: str | None = Field(default=None, max_length=200)
    # 图片收藏允许只上传图片，正文可以留空。
    body: str = Field(default="", max_length=50_000)
    transcript: str | None = Field(default=None, max_length=50_000)
    source_url: str | None = Field(default=None, max_length=2_048)
    source_title: str | None = Field(default=None, max_length=200)
    word_phonetic: str | None = Field(default=None, max_length=120)
    word_meaning: str | None = Field(default=None, max_length=5_000)
    word_example: str | None = Field(default=None, max_length=5_000)
    allow_duplicate: bool = False
    tags: list[str] = Field(default_factory=list, max_length=20)
    collections: list[str] = Field(default_factory=list, max_length=20)
    resource_kind: ResourceKind | None = None
    resource_reading_status: ResourceReadingStatus | None = None
    starred: bool = False

    @field_validator("body")
    @classmethod
    def validate_body(cls, value: str, info: ValidationInfo) -> str:
        """拒绝只有空白字符的正文；图片收藏允许正文为空。"""

        cleaned = value.strip()
        if not cleaned and info.data.get("type") != MemoType.IMAGE:
            raise ValueError("正文不能为空")
        return cleaned

    @field_validator("transcript")
    @classmethod
    def normalize_transcript(cls, value: str | None) -> str | None:
        """清理可选转写文本，拒绝只有空白的转写。"""

        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None

    @field_validator("tags", "collections")
    @classmethod
    def normalize_tags(cls, value: list[str]) -> list[str]:
        """去除空标签并保持输入顺序去重。"""

        return list(dict.fromkeys(tag.strip() for tag in value if tag.strip()))

    @field_validator("source_url")
    @classmethod
    def validate_source_url(cls, value: str | None) -> str | None:
        """只接受可在客户端安全打开的 HTTP(S) 来源链接。"""

        return normalize_source_url(value)

    @field_validator("title", "source_title", mode="before")
    @classmethod
    def normalize_titles(cls, value: object) -> object:
        """浏览器标题常超过字段上限，截断后仍可收藏。"""

        return truncate_optional_text(value, 200)

    @model_validator(mode="after")
    def validate_resource_url(self) -> MemoCreate:
        """检查不同内容类型的最小必填字段。"""

        if self.type == MemoType.RESOURCE and self.source_url is None:
            raise ValueError("网页资料必须提供来源链接")
        if self.type == MemoType.WORD and not normalize_optional_text(self.title):
            raise ValueError("英语单词必须提供词形")
        return self


class MemoUpdate(BaseModel):
    """更新条目请求。"""

    expected_version: int = Field(ge=1)
    type: MemoType | None = None
    title: str | None = Field(default=None, max_length=200)
    body: str | None = Field(default=None, max_length=50_000)
    source_url: str | None = Field(default=None, max_length=2_048)
    source_title: str | None = Field(default=None, max_length=200)
    word_phonetic: str | None = Field(default=None, max_length=120)
    word_meaning: str | None = Field(default=None, max_length=5_000)
    word_example: str | None = Field(default=None, max_length=5_000)
    resource_category: str | None = Field(default=None, max_length=50)
    resource_categories: list[str] | None = Field(default=None, max_length=8)
    resource_kind: ResourceKind | None = None
    resource_reading_status: ResourceReadingStatus | None = None
    tags: list[str] | None = Field(default=None, max_length=20)
    collections: list[str] | None = Field(default=None, max_length=20)
    starred: bool | None = None
    status: MemoStatus | None = None

    @field_validator("body")
    @classmethod
    def validate_optional_body(cls, value: str | None) -> str | None:
        """更新正文时清理首尾空白；允许清空正文。"""

        if value is None:
            return None
        return value.strip()

    @field_validator("tags", "collections")
    @classmethod
    def normalize_optional_tags(cls, value: list[str] | None) -> list[str] | None:
        """规范化可选标签列表。"""

        if value is None:
            return None
        return list(dict.fromkeys(tag.strip() for tag in value if tag.strip()))

    @field_validator("source_url")
    @classmethod
    def validate_source_url(cls, value: str | None) -> str | None:
        """更新时规范化来源链接。"""

        return normalize_source_url(value)

    @field_validator("title", "source_title", mode="before")
    @classmethod
    def normalize_titles(cls, value: object) -> object:
        """更新时同样截断过长标题，避免编辑网页资料时 422。"""

        return truncate_optional_text(value, 200)

    @field_validator("resource_category")
    @classmethod
    def normalize_resource_category(cls, value: str | None) -> str | None:
        """清理系统或用户自定义的分类编码。"""

        return normalize_optional_text(value)

    @field_validator("resource_categories")
    @classmethod
    def normalize_resource_categories(
        cls,
        value: list[str] | None,
    ) -> list[str] | None:
        """去重并清理多分类编码，保留用户选择顺序。"""

        if value is None:
            return None
        return list(
            dict.fromkeys(
                code for item in value if (code := normalize_optional_text(item))
            ),
        )

    @field_validator("source_title")
    @classmethod
    def normalize_source_title(cls, value: str | None) -> str | None:
        """更新时清理来源标题。"""

        return normalize_optional_text(value)

    @field_validator("word_phonetic", "word_meaning", "word_example")
    @classmethod
    def normalize_word_text(cls, value: str | None) -> str | None:
        """清理单词扩展字段。"""

        return normalize_optional_text(value)


class MemoImageRead(BaseModel):
    """条目里的一张图片；文件通过 /memos/{id}/images/{image_id} 读取。"""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    position: int
    is_cover: bool
    mime_type: str
    size_bytes: int
    width: int | None = None
    height: int | None = None
    sha256: str | None = None
    ocr_text: str | None = None
    ocr_status: str = "none"
    ocr_error: str | None = None
    ocr_source: str | None = None
    auto_tags: list[str] = Field(default_factory=list)

    @field_validator("auto_tags", mode="before")
    @classmethod
    def default_auto_tags(cls, value: object) -> object:
        return value or []


class MemoImageOrderUpdate(BaseModel):
    """调整图片顺序或封面；两项都可以只传一项。"""

    expected_version: int = Field(ge=1)
    order: list[UUID] | None = None
    cover_id: UUID | None = None


class MemoSearchSnippet(BaseModel):
    """搜索命中处的上下文片段。"""

    source: str
    text: str


class MemoSearchMatch(BaseModel):
    """搜索命中信息：命中的关键词、来源字段与上下文片段。"""

    tokens: list[str] = Field(default_factory=list)
    sources: list[str] = Field(default_factory=list)
    snippets: list[MemoSearchSnippet] = Field(default_factory=list)


class MemoRead(BaseModel):
    """返回给客户端的条目。"""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    client_id: UUID
    type: MemoType
    title: str
    body: str
    source_url: str | None
    source_title: str | None
    resource_page_title: str | None
    resource_description: str | None
    # 大模型生成的用途简介；未配置模型或尚未生成时为空。
    resource_ai_summary: str | None = None
    resource_site_name: str | None
    resource_favicon_url: str | None
    resource_image_url: str | None
    resource_metadata_status: ResourceProcessStatus
    resource_metadata_error: str | None
    resource_category: str | None
    resource_category_label: str | None
    resource_categories: list[str] = Field(default_factory=list)
    resource_category_status: ResourceProcessStatus
    resource_category_confidence: float | None
    resource_category_source: str | None
    resource_ai_classified_at: datetime | None = None
    resource_ai_review_required: bool = False
    resource_text_excerpt: str | None = None
    resource_ai_assessment: ClassificationAssessment | None = None
    resource_ai_confirmation_pending: bool = False
    resource_ai_confirmation: ClassificationConfirmation | None = None
    resource_kind: ResourceKind | None
    resource_reading_status: ResourceReadingStatus | None
    resource_auto_tags: list[str]
    resource_last_enriched_at: datetime | None
    resource_import_folder: str | None
    resource_import_tags: list[str] = Field(default_factory=list)
    resource_import_batch_id: UUID | None
    # 电子书：只暴露云盘文件引用与元数据快照，不含电子书本体。
    ebook_provider: CloudProvider | None
    ebook_file_id: str | None
    ebook_path: str | None
    ebook_share_url: str | None
    ebook_format: str | None
    ebook_size_bytes: int | None
    ebook_snapshot: dict[str, object] | None
    link_health_status: LinkHealthStatus
    link_health_http_status: int | None
    link_health_error: str | None
    link_last_checked_at: datetime | None
    link_last_success_at: datetime | None
    link_next_check_at: datetime | None
    link_consecutive_failures: int
    link_effective_url: str | None
    word_phonetic: str | None
    word_us_audio_url: str | None
    word_uk_audio_url: str | None
    word_meaning: str | None
    word_example: str | None
    familiarity: int
    review_count: int
    last_review_at: datetime | None
    next_review_at: datetime | None
    audio_mime_type: str | None
    audio_size_bytes: int | None
    audio_duration_ms: int | None
    image_mime_type: str | None
    image_size_bytes: int | None
    image_width: int | None
    image_height: int | None
    image_hash: str | None
    image_ocr_text: str | None
    image_ocr_status: str
    image_ocr_error: str | None
    image_ocr_source: str | None
    image_auto_tags: list[str]
    image_ocr_updated_at: datetime | None
    transcript: str | None
    transcript_status: str
    tags: list[str]
    collections: list[str]
    starred: bool
    resource_open_count: int = 0
    resource_last_opened_at: datetime | None = None
    resource_quick_access_hidden: bool = False
    status: MemoStatus
    deleted_at: datetime | None = None
    version: int
    created_at: datetime
    updated_at: datetime
    # 只在带关键词的列表查询里返回，其余场景为空。
    search_match: MemoSearchMatch | None = None
    # 多图：按顺序排列，恰好一张 is_cover；旧客户端忽略此字段，只看 image_*。
    images: list[MemoImageRead] = Field(default_factory=list)

    @field_validator("resource_categories", mode="before")
    @classmethod
    def default_resource_categories(cls, value: object) -> object:
        """旧数据没有多分类字段时按空列表返回。"""

        return value or []

    @field_validator("image_auto_tags", mode="before")
    @classmethod
    def default_image_auto_tags(cls, value: object) -> object:
        """旧数据没有图片自动标签字段时按空列表返回。"""

        return value or []

    @field_serializer(
        "created_at",
        "updated_at",
        "deleted_at",
        "last_review_at",
        "next_review_at",
        "resource_last_enriched_at",
        "link_last_checked_at",
        "link_last_success_at",
        "link_next_check_at",
        "image_ocr_updated_at",
        "resource_last_opened_at",
    )
    def serialize_utc_datetime(self, value: datetime | None) -> str | None:
        """SQLite 返回无时区时间时，按服务端统一的 UTC 约定输出。"""

        if value is None:
            return None
        resolved = value if value.tzinfo is not None else value.replace(tzinfo=UTC)
        return resolved.astimezone(UTC).isoformat().replace("+00:00", "Z")


class ResourceOpenRead(BaseModel):
    """记录一次网页资料打开后的统计。"""

    resource_open_count: int
    resource_last_opened_at: datetime

    @field_serializer("resource_last_opened_at")
    def serialize_opened_at(self, value: datetime) -> str:
        """与条目时间字段一致，统一输出 UTC。"""

        resolved = value if value.tzinfo is not None else value.replace(tzinfo=UTC)
        return resolved.astimezone(UTC).isoformat().replace("+00:00", "Z")


class ResourceQuickAccessUpdate(BaseModel):
    """从快速访问移除或恢复一条网页资料。"""

    hidden: bool


class ResourceQuickAccessRead(BaseModel):
    """快速访问显示状态。"""

    resource_quick_access_hidden: bool


class MemoListResponse(BaseModel):
    """条目列表响应。"""

    items: list[MemoRead]
    total_count: int


class MemoCountsResponse(BaseModel):
    """当前用户各内容类型的数量。"""

    total_count: int
    word_count: int
    resource_count: int
    idea_count: int
    image_count: int = 0
    inbox_count: int = 0


class ResourceCategoryRead(BaseModel):
    """Web 可使用的系统或用户分类。"""

    id: UUID | None
    code: str
    name: str
    description: str | None
    definition: str | None = None
    include_examples: str | None = None
    exclude_examples: str | None = None
    is_system: bool
    is_active: bool
    version: int
    parent_code: str | None = None
    depth: int = 1
    path: str = ""


class ResourceCategoryCreate(BaseModel):
    """创建用户网页资料分类。"""

    name: str = Field(min_length=1, max_length=50)
    description: str | None = Field(default=None, max_length=300)
    definition: str | None = Field(default=None, max_length=600)
    include_examples: str | None = Field(default=None, max_length=800)
    exclude_examples: str | None = Field(default=None, max_length=800)
    parent_code: str | None = Field(default=None, max_length=50)

    @field_validator(
        "name",
        "description",
        "definition",
        "include_examples",
        "exclude_examples",
        "parent_code",
    )
    @classmethod
    def normalize_text(cls, value: str | None) -> str | None:
        """清理分类名称、说明、口径与父分类。"""

        return normalize_optional_text(value)


class ResourceCategoryGenerateMode(StrEnum):
    """聚类分两步：先确认顶级分类，够用后再细分。"""

    TOP_LEVEL = "top_level"
    SUBCATEGORIES = "subcategories"


class ResourceCategoryGenerateRequest(BaseModel):
    """根据整理要求和收藏网页聚类生成分类模板建议。"""

    instructions: str = Field(default="", max_length=2_000)
    max_categories: int = Field(default=12, ge=1, le=12)
    mode: ResourceCategoryGenerateMode = ResourceCategoryGenerateMode.SUBCATEGORIES

    @field_validator("instructions")
    @classmethod
    def normalize_instructions(cls, value: str) -> str:
        """允许留空，空要求时改用收藏网页聚类。"""

        return value.strip()


class ResourceCategorySuggestion(ResourceCategoryCreate):
    """聚类标签；已有模板带 existing_code，examples 便于对照网页。"""

    existing_code: str | None = Field(default=None, max_length=80)
    examples: list[str] = Field(default_factory=list, max_length=5)


class ResourceCategoryGenerateResponse(BaseModel):
    """模型生成的类别建议；使用现有创建接口加入模板。"""

    model: str
    categories: list[ResourceCategorySuggestion] = Field(max_length=12)


class ResourceCategoryUpdate(BaseModel):
    """更新用户网页资料分类。"""

    expected_version: int = Field(ge=1)
    name: str | None = Field(default=None, max_length=50)
    description: str | None = Field(default=None, max_length=300)
    definition: str | None = Field(default=None, max_length=600)
    include_examples: str | None = Field(default=None, max_length=800)
    exclude_examples: str | None = Field(default=None, max_length=800)
    is_active: bool | None = None
    parent_code: str | None = Field(default=None, max_length=50)

    @field_validator(
        "name",
        "description",
        "definition",
        "include_examples",
        "exclude_examples",
        "parent_code",
    )
    @classmethod
    def normalize_text(cls, value: str | None) -> str | None:
        """清理分类名称、说明、口径和父分类。"""

        return normalize_optional_text(value)


class ResourceCategoryRuleCreate(BaseModel):
    """创建用户网页资料分类规则。"""

    name: str | None = Field(default=None, max_length=100)
    category_code: str = Field(min_length=1, max_length=50)
    match_type: ResourceCategoryRuleMatchType
    pattern: str = Field(min_length=1, max_length=500)
    priority: int = Field(default=100, ge=0, le=10_000)
    enabled: bool = True

    @field_validator("name", "category_code", "pattern")
    @classmethod
    def normalize_rule_text(cls, value: str | None) -> str | None:
        """清理规则名称、分类编码和匹配内容。"""

        return normalize_optional_text(value)


class ResourceCategoryRuleUpdate(BaseModel):
    """更新用户网页资料分类规则。"""

    expected_version: int = Field(ge=1)
    name: str | None = Field(default=None, max_length=100)
    category_code: str | None = Field(default=None, max_length=50)
    match_type: ResourceCategoryRuleMatchType | None = None
    pattern: str | None = Field(default=None, max_length=500)
    priority: int | None = Field(default=None, ge=0, le=10_000)
    enabled: bool | None = None

    @field_validator("name", "category_code", "pattern")
    @classmethod
    def normalize_rule_text(cls, value: str | None) -> str | None:
        """清理规则名称、分类编码和匹配内容。"""

        return normalize_optional_text(value)


class ResourceCategoryRuleRead(BaseModel):
    """返回给 Web 的用户分类规则。"""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    name: str
    category_code: str
    category_label: str
    match_type: ResourceCategoryRuleMatchType
    pattern: str
    priority: int
    enabled: bool
    version: int
    created_at: datetime
    updated_at: datetime

    @field_serializer("created_at", "updated_at")
    def serialize_utc_datetime(self, value: datetime) -> str:
        """统一输出分类规则时间。"""

        resolved = value if value.tzinfo is not None else value.replace(tzinfo=UTC)
        return resolved.astimezone(UTC).isoformat().replace("+00:00", "Z")


class CloudAccountRead(BaseModel):
    """返回给前端的云盘绑定；只暴露脱敏提示，不含凭据明文。"""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    provider: CloudProvider
    display_name: str
    credential_hint: str
    default_folder: str
    status: str
    last_checked_at: datetime | None
    last_error: str | None
    created_at: datetime
    updated_at: datetime

    @field_serializer("last_checked_at", "created_at", "updated_at")
    def serialize_utc_datetime(self, value: datetime | None) -> str | None:
        """统一输出云盘绑定时间。"""

        if value is None:
            return None
        resolved = value if value.tzinfo is not None else value.replace(tzinfo=UTC)
        return resolved.astimezone(UTC).isoformat().replace("+00:00", "Z")


class CloudAccountCreate(BaseModel):
    """绑定云盘账号请求。"""

    provider: CloudProvider
    credential: str = Field(min_length=1, max_length=8_000)
    default_folder: str | None = Field(default=None, max_length=500)


class EbookJobMode(StrEnum):
    """电子书任务的来源形态。"""

    TRANSFER = "transfer"
    UPLOAD = "upload"


class EbookJobStatus(StrEnum):
    """电子书任务状态。"""

    PENDING = "pending"
    RUNNING = "running"
    SUCCESS = "success"
    FAILED = "failed"


class EbookJobCreate(BaseModel):
    """提交电子书链接。"""

    url: str = Field(min_length=1, max_length=2_048)
    provider: CloudProvider | None = None
    share_password: str | None = Field(default=None, max_length=100)
    target_folder: str | None = Field(default=None, max_length=500)
    tags: list[str] = Field(default_factory=list, max_length=20)
    collections: list[str] = Field(default_factory=list, max_length=20)
    note: str | None = Field(default=None, max_length=5_000)


class EbookJobRead(BaseModel):
    """返回给前端的电子书任务状态。"""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    memo_id: UUID | None
    source_url: str
    provider: CloudProvider
    mode: EbookJobMode
    status: EbookJobStatus
    progress: int
    stage: str
    target_folder: str
    cloud_file_id: str | None
    cloud_path: str | None
    error: str | None
    attempts: int
    created_at: datetime
    updated_at: datetime
    finished_at: datetime | None

    @field_serializer("created_at", "updated_at", "finished_at")
    def serialize_utc_datetime(self, value: datetime | None) -> str | None:
        """统一输出任务时间。"""

        if value is None:
            return None
        resolved = value if value.tzinfo is not None else value.replace(tzinfo=UTC)
        return resolved.astimezone(UTC).isoformat().replace("+00:00", "Z")


class LinkHealthSettingsResponse(BaseModel):
    """当前账号的网页巡检开关、频率和站点暂停配置。"""

    enabled: bool
    interval_hours: int = Field(ge=1, le=24 * 365)
    paused_sites: list[str]


class LinkHealthSettingsUpdate(BaseModel):
    """更新当前账号网页巡检设置。"""

    enabled: bool | None = None
    interval_hours: int | None = Field(default=None, ge=1, le=24 * 365)

    @model_validator(mode="after")
    def require_setting(self) -> LinkHealthSettingsUpdate:
        """拒绝没有任何设置变更的请求。"""

        if self.enabled is None and self.interval_hours is None:
            raise ValueError("至少提供一个巡检设置")
        return self


class LinkHealthSitePauseRequest(BaseModel):
    """暂停或恢复某个网站的网页巡检。"""

    hostname: str = Field(min_length=1, max_length=253)
    paused: bool = True

    @field_validator("hostname")
    @classmethod
    def normalize_hostname(cls, value: str) -> str:
        """规范化网站主机名，避免把路径或协议写入暂停配置。"""

        cleaned = value.strip().lower().rstrip(".")
        if (
            not cleaned
            or any(
                not (character.isalnum() or character in {".", "-", "_"})
                for character in cleaned
            )
            or cleaned.startswith(".")
            or cleaned.endswith(".")
        ):
            raise ValueError("网站主机名格式不正确")
        return cleaned


class LinkHealthListResponse(BaseModel):
    """网页巡检中心列表与状态摘要。"""

    items: list[MemoRead]
    counts: dict[str, int]
    settings: LinkHealthSettingsResponse


class LinkHealthActionRequest(BaseModel):
    """处理一条网页巡检结果。"""

    expected_version: int = Field(ge=1)
    action: LinkHealthAction
    new_url: str | None = Field(default=None, max_length=2_048)

    @field_validator("new_url")
    @classmethod
    def validate_new_url(cls, value: str | None) -> str | None:
        """规范化用户提供的替换网址。"""

        return normalize_source_url(value)

    @model_validator(mode="after")
    def validate_action_fields(self) -> LinkHealthActionRequest:
        """更新网址动作必须携带新网址。"""

        if self.action == LinkHealthAction.UPDATE_URL and self.new_url is None:
            raise ValueError("更新网址必须提供新网址")
        return self


class MemoDeletionRead(BaseModel):
    """同步永久删除通知，不包含已删除的正文或附件信息。"""

    model_config = ConfigDict(from_attributes=True)
    memo_id: UUID
    client_id: UUID
    deleted_at: datetime

    @field_serializer("deleted_at")
    def serialize_deleted_at(self, value: datetime) -> str:
        """SQLite 无时区时间统一解释为 UTC。"""

        return value.replace(tzinfo=UTC).isoformat().replace("+00:00", "Z")


class ImageOrganizationJobRead(BaseModel):
    """不返回完整队列、存储文件名或模型凭据。"""

    model_config = ConfigDict(from_attributes=True)
    id: UUID
    action: Literal["ocr", "classify", "ocr_classify"]
    status: Literal["pending", "processing", "completed", "failed"]
    total_count: int
    processed_count: int
    succeeded_count: int
    failed_count: int
    skipped_count: int
    error: str | None


class MemoBatchSelection(BaseModel):
    """用户明确选择的条目与所见版本。"""

    memo_id: UUID
    expected_version: int = Field(ge=1)


class MemoBatchRequest(BaseModel):
    """只对选中条目操作，不隐式覆盖筛选结果或整个回收站。"""

    action: Literal["trash", "restore", "permanent"]
    items: list[MemoBatchSelection] = Field(min_length=1, max_length=100)

    @model_validator(mode="after")
    def unique_items(self) -> MemoBatchRequest:
        """重复标识会造成重复版本操作，因此整批拒绝。"""

        if len({item.memo_id for item in self.items}) != len(self.items):
            raise ValueError("不能重复选择同一条内容")
        return self


class MemoBatchResultItem(BaseModel):
    """冲突和状态变化只返回固定编码。"""

    memo_id: UUID
    status: Literal["updated", "skipped"]
    reason: Literal["missing", "conflict", "not_applicable"] | None = None


class MemoBatchResult(BaseModel):
    """选中条目操作的汇总及逐项结果。"""

    updated_count: int
    skipped_count: int
    results: list[MemoBatchResultItem]


class ImageOrganizationRequest(BaseModel):
    """全库处理未完成图片，或只处理显式勾选的版本。"""

    action: Literal["ocr", "classify", "ocr_classify"] = "ocr"
    scope: Literal["all", "selected"] = "selected"
    items: list[MemoBatchSelection] = Field(default_factory=list, max_length=100)

    @model_validator(mode="after")
    def validate_selection(self) -> ImageOrganizationRequest:
        """拒绝空选择、重复选择及含糊的全库请求。"""

        if self.scope == "selected" and not self.items:
            raise ValueError("请选择需要处理的图片")
        if self.scope == "all" and self.items:
            raise ValueError("全库处理不需要选择条目")
        if len({item.memo_id for item in self.items}) != len(self.items):
            raise ValueError("不能重复选择同一张图片")
        return self


class ImageOrganizationState(BaseModel):
    """当前账号图片整理进度与未完成数量。"""

    pending_ocr_count: int
    pending_classification_count: int
    duplicate_group_count: int
    job: ImageOrganizationJobRead | None


class ImageDuplicateItem(BaseModel):
    """重复组只显示本人图片的名称和版本，不暴露附件存储路径。"""

    model_config = ConfigDict(from_attributes=True)
    id: UUID
    title: str
    version: int


class ImageDuplicateGroup(BaseModel):
    image_hash: str
    count: int
    items: list[ImageDuplicateItem]


class ImageDuplicateList(BaseModel):
    groups: list[ImageDuplicateGroup]
    total_count: int
    offset: int
    limit: int


class SyncResponse(BaseModel):
    """增量同步响应。"""

    items: list[MemoRead]
    cursor: datetime
    cursor_id: UUID | None = None
    deleted_items: list[MemoDeletionRead] = Field(default_factory=list)
    has_more: bool = False
    # 序号模式（请求带 change_seq）才返回；客户端下次原样带回。
    change_seq: int | None = None
    change_seq_id: UUID | None = None

