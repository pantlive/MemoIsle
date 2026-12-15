"""浏览器书签、打开标签、网页捕获与浏览历史相关模型。"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Literal
from uuid import UUID

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    field_serializer,
    field_validator,
    model_validator,
)

from app.schemas.common import ResourceCategory, normalize_optional_text, normalize_source_url


class BookmarkInput(BaseModel):
    """浏览器本地解析后提交的一条 Chrome 书签。"""

    client_item_id: str = Field(min_length=1, max_length=100)
    title: str = Field(default="", max_length=300)
    url: str = Field(max_length=2_048)
    folder_path: str | None = Field(default=None, max_length=1_000)
    # Firefox 导出的书签带 TAGS 属性；Chrome/Edge 没有标签。
    tags: list[str] = Field(default_factory=list, max_length=20)

    @field_validator("tags")
    @classmethod
    def normalize_bookmark_tags(cls, value: list[str]) -> list[str]:
        """去掉空标签，按顺序去重并限长。"""

        cleaned = (" ".join(tag.split())[:50] for tag in value)
        return list(dict.fromkeys(tag for tag in cleaned if tag))

    @field_validator("client_item_id", "title")
    @classmethod
    def normalize_bookmark_text(cls, value: str) -> str:
        """清理书签标识和标题中的首尾空白。"""

        return value.strip()

    @field_validator("folder_path")
    @classmethod
    def normalize_folder_path(cls, value: str | None) -> str | None:
        """将空书签文件夹统一转换为空值。"""

        return normalize_optional_text(value)


class BookmarkImportRequest(BaseModel):
    """书签导入预览或确认请求。"""

    items: list[BookmarkInput] = Field(min_length=1, max_length=5_000)

    @model_validator(mode="after")
    def validate_client_item_ids(self) -> BookmarkImportRequest:
        """保证同一批次的客户端项目标识唯一。"""

        identifiers = [item.client_item_id for item in self.items]
        if any(not identifier for identifier in identifiers):
            raise ValueError("书签项目标识不能为空")
        if len(set(identifiers)) != len(identifiers):
            raise ValueError("书签项目标识不能重复")
        return self


class BrowserBookmarkSyncRequest(BaseModel):
    """扩展提交的当前浏览器书签树快照。"""

    extension_id: str = Field(pattern=r"^[a-p]{32}$")
    items: list[BookmarkInput] = Field(default_factory=list, max_length=5_000)
    total_count: int = Field(ge=0)

    @model_validator(mode="after")
    def validate_snapshot_count(self) -> BrowserBookmarkSyncRequest:
        """总数不能小于实际提交的书签数量。"""

        if self.total_count < len(self.items):
            raise ValueError("书签总数不能小于已提交数量")
        identifiers = [item.client_item_id for item in self.items]
        if len(set(identifiers)) != len(identifiers):
            raise ValueError("书签项目标识不能重复")
        return self


class BrowserBookmarkDeltaChange(BaseModel):
    """扩展提交的一条书签增量变更。"""

    action: Literal["upsert", "remove"]
    client_item_id: str = Field(min_length=1, max_length=100)
    item: BookmarkInput | None = None

    @model_validator(mode="after")
    def validate_delta_item(self) -> BrowserBookmarkDeltaChange:
        """新增或更新必须带完整书签，删除不能携带书签正文。"""

        if self.action == "upsert":
            if self.item is None:
                raise ValueError("新增或更新书签必须提供完整项目")
            if self.item.client_item_id != self.client_item_id:
                raise ValueError("书签变更标识与项目标识不一致")
        elif self.item is not None:
            raise ValueError("删除书签不能携带项目正文")
        return self


class BrowserBookmarkDeltaSyncRequest(BaseModel):
    """扩展提交的带版本校验的书签增量变更。"""

    extension_id: str = Field(pattern=r"^[a-p]{32}$")
    base_revision: int = Field(ge=0)
    total_count: int = Field(ge=0)
    changes: list[BrowserBookmarkDeltaChange] = Field(
        default_factory=list,
        max_length=1_000,
    )

    @model_validator(mode="after")
    def validate_delta_ids(self) -> BrowserBookmarkDeltaSyncRequest:
        """同一批次不能重复操作同一书签，避免顺序依赖。"""

        identifiers = [change.client_item_id for change in self.changes]
        if len(set(identifiers)) != len(identifiers):
            raise ValueError("同一批次不能重复变更书签")
        return self


class BrowserBookmarkSyncResponse(BaseModel):
    """浏览器书签快照同步结果。"""

    synced_count: int
    truncated: bool
    total_count: int
    revision: int


class BrowserBookmarkSnapshotRead(BaseModel):
    """Web 可直接导入的最近浏览器书签快照。"""

    extension_connected: bool
    synced_at: datetime | None
    total_count: int
    truncated: bool
    items: list[BookmarkInput]

    @field_serializer("synced_at")
    def serialize_utc_datetime(self, value: datetime | None) -> str | None:
        """统一输出书签快照同步时间。"""

        if value is None:
            return None
        resolved = value if value.tzinfo is not None else value.replace(tzinfo=UTC)
        return resolved.astimezone(UTC).isoformat().replace("+00:00", "Z")


class BookmarkPreviewItem(BaseModel):
    """单条书签的导入校验结果。"""

    client_item_id: str
    title: str
    url: str
    normalized_url: str | None
    folder_path: str | None
    status: str
    existing_memo_id: UUID | None = None
    error_code: str | None = None


class BookmarkImportPreview(BaseModel):
    """书签文件确认导入前的去重预览。"""

    total_count: int
    valid_count: int
    duplicate_count: int
    invalid_count: int
    items: list[BookmarkPreviewItem]


class BookmarkImportItemRead(BaseModel):
    """已持久化书签导入项目。"""

    model_config = ConfigDict(from_attributes=True)

    client_item_id: str
    title: str
    source_url: str
    normalized_url: str
    folder_path: str | None
    status: str
    memo_id: UUID | None
    existing_memo_id: UUID | None
    error_code: str | None


class BookmarkImportBatchRead(BaseModel):
    """书签导入批次及其当前进度。"""

    id: UUID
    status: str
    total_count: int
    valid_count: int
    duplicate_count: int
    invalid_count: int
    imported_count: int
    failed_count: int
    created_at: datetime
    updated_at: datetime
    undone_at: datetime | None
    items: list[BookmarkImportItemRead]

    @field_serializer("created_at", "updated_at", "undone_at")
    def serialize_utc_datetime(self, value: datetime | None) -> str | None:
        """统一输出 UTC 时间字符串。"""

        if value is None:
            return None
        resolved = value if value.tzinfo is not None else value.replace(tzinfo=UTC)
        return resolved.astimezone(UTC).isoformat().replace("+00:00", "Z")


class BrowserCaptureCreate(BaseModel):
    """扩展提交的当前网页一次性上下文。"""

    extension_id: str = Field(pattern=r"^[a-p]{32}$")
    tab_id: int | None = Field(default=None, ge=0)
    window_id: int | None = Field(default=None, ge=0)
    nonce: str = Field(min_length=16, max_length=100)
    page_url: str = Field(min_length=1, max_length=2_048)
    page_title: str = Field(default="", max_length=300)
    favicon_url: str | None = Field(default=None, max_length=2_048)

    @field_validator("page_url")
    @classmethod
    def validate_capture_url(cls, value: str | None) -> str | None:
        """只接受扩展可明确识别的 HTTP(S) 页面地址。"""

        return normalize_source_url(value)

    @field_validator("favicon_url", mode="before")
    @classmethod
    def normalize_capture_favicon(cls, value: object) -> object:
        """图标过长或非公网地址时丢弃，不阻止当前页收藏。"""

        if value is None:
            return None
        if not isinstance(value, str):
            return value
        cleaned = value.strip()
        if not cleaned or len(cleaned) > 2_048:
            return None
        try:
            return normalize_source_url(cleaned)
        except ValueError:
            return None

    @field_validator("page_title", mode="before")
    @classmethod
    def normalize_capture_title(cls, value: object) -> object:
        """浏览器标题可能超过 300 字，截断后仍可授权收藏。"""

        if not isinstance(value, str):
            return value
        return " ".join(value.split()).strip()[:300]

    @field_validator("nonce")
    @classmethod
    def normalize_capture_nonce(cls, value: str) -> str:
        """清理扩展提交的一次性随机数。"""

        return value.strip()


class BrowserCaptureCreated(BaseModel):
    """扩展创建一次性捕获后的短时凭据。"""

    token: str
    expires_at: datetime

    @field_serializer("expires_at")
    def serialize_utc_datetime(self, value: datetime) -> str:
        """统一输出令牌到期时间。"""

        resolved = value if value.tzinfo is not None else value.replace(tzinfo=UTC)
        return resolved.astimezone(UTC).isoformat().replace("+00:00", "Z")


class BrowserCaptureExchangeRequest(BaseModel):
    """Web 使用一次性令牌交换网页附件。"""

    token: str = Field(min_length=32, max_length=200)


class BrowserCaptureContext(BaseModel):
    """Web 可附加到快速捕获的页面基础信息。"""

    page_url: str
    page_title: str
    favicon_url: str | None
    nonce: str


class BrowserTabSyncItem(BaseModel):
    """浏览器当前打开标签页的基础信息。"""

    tab_id: int = Field(ge=0)
    window_id: int | None = Field(default=None, ge=0)
    page_url: str = Field(min_length=1, max_length=2_048)
    page_title: str = Field(default="", max_length=300)
    favicon_url: str | None = Field(default=None, max_length=2_048)

    @field_validator("page_url")
    @classmethod
    def normalize_tab_url(cls, value: str | None) -> str | None:
        """清理标签页地址，公网校验由服务端统一执行。"""

        return normalize_optional_text(value)

    @field_validator("favicon_url", mode="before")
    @classmethod
    def normalize_tab_favicon(cls, value: object) -> object:
        """data: 图标常超过 2048，丢弃后不影响标签页进入选择器。"""

        if value is None:
            return None
        if not isinstance(value, str):
            return value
        cleaned = value.strip()
        if not cleaned or len(cleaned) > 2_048:
            return None
        return cleaned

    @field_validator("page_title", mode="before")
    @classmethod
    def normalize_tab_title(cls, value: object) -> object:
        """清理并截断标签页标题。"""

        if not isinstance(value, str):
            return value
        return " ".join(value.split()).strip()[:300]


class BrowserTabSyncRequest(BaseModel):
    """扩展提交的当前浏览器标签页快照。"""

    extension_id: str = Field(pattern=r"^[a-p]{32}$")
    tabs: list[BrowserTabSyncItem] = Field(default_factory=list, max_length=200)

    @field_validator("tabs", mode="before")
    @classmethod
    def coerce_open_tabs(cls, value: object) -> object:
        """丢掉超长网址，避免一张快照里的异常标签让整个同步 422。"""

        if not isinstance(value, list):
            return value
        cleaned: list[object] = []
        for item in value:
            if isinstance(item, dict):
                url = item.get("page_url")
                if isinstance(url, str) and len(url.strip()) > 2_048:
                    continue
            cleaned.append(item)
            if len(cleaned) >= 200:
                break
        return cleaned


class BrowserOpenTabRead(BaseModel):
    """Web 可选择的当前浏览器打开标签页。"""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    tab_id: int
    window_id: int | None
    page_url: str
    page_title: str
    favicon_url: str | None
    last_seen_at: datetime

    @field_serializer("last_seen_at")
    def serialize_utc_datetime(self, value: datetime) -> str:
        """统一输出标签页最近同步时间。"""

        resolved = value if value.tzinfo is not None else value.replace(tzinfo=UTC)
        return resolved.astimezone(UTC).isoformat().replace("+00:00", "Z")


class BrowserOpenTabListResponse(BaseModel):
    """当前浏览器打开标签页列表。"""

    items: list[BrowserOpenTabRead]


class BrowserTabSyncResponse(BaseModel):
    """浏览器标签页快照同步结果。"""

    synced_count: int


class BrowserHistoryVisitInput(BaseModel):
    """扩展上报的一次浏览记录。"""

    page_url: str = Field(min_length=1, max_length=2_048)
    page_title: str = Field(default="", max_length=300)
    favicon_url: str | None = Field(default=None, max_length=2_048)
    # 扩展本地读取的访问时间，缺失时由服务端按接收时间补齐。
    visited_at: datetime | None = None
    # 浏览器统计的该网址累计访问次数；重复上报时服务端取较大值。
    visit_count: int = Field(default=1, ge=1, le=1_000_000)

    @field_validator("page_url", mode="before")
    @classmethod
    def normalize_visit_url(cls, value: object) -> object:
        """清理空白地址，公网校验由服务端统一执行。"""

        if not isinstance(value, str):
            return value
        return value.strip()

    @field_validator("favicon_url", mode="before")
    @classmethod
    def normalize_visit_favicon(cls, value: object) -> object:
        """data: 图标常超过 2048，丢弃后不影响历史条目。"""

        if value is None:
            return None
        if not isinstance(value, str):
            return value
        cleaned = value.strip()
        if not cleaned or len(cleaned) > 2_048:
            return None
        return cleaned

    @field_validator("page_title", mode="before")
    @classmethod
    def normalize_visit_title(cls, value: object) -> object:
        """清理并截断标题。"""

        if not isinstance(value, str):
            return value
        return " ".join(value.split()).strip()[:300]


class BrowserHistorySyncRequest(BaseModel):
    """扩展提交的一批浏览记录。"""

    extension_id: str = Field(pattern=r"^[a-p]{32}$")
    # 扩展实例标识：不同电脑各自一个，用来隔离同一账号的历史。
    device_id: str = Field(default="legacy", min_length=1, max_length=64)
    # 设备可读名称，例如「Mac · Chrome」，用于 Web 端区分来源。
    device_name: str = Field(default="", max_length=120)
    # 机器指纹：由系统、架构、时区等算出，扩展重装后仍是同一个值。
    # 两台配置相同的电脑会算出同一个指纹，因此只作为「疑似同一台机器」的线索。
    hardware_key: str = Field(default="", max_length=64)
    # 本次安装的随机标识，重装扩展后会变。
    install_id: str = Field(default="", max_length=64)
    visits: list[BrowserHistoryVisitInput] = Field(
        default_factory=list,
        max_length=500,
    )
    # 浏览器已清空历史后，扩展可以要求清空「本设备」的记录。
    replace_all: bool = False

    @field_validator("device_id", mode="before")
    @classmethod
    def normalize_device_id(cls, value: object) -> object:
        """只保留字母数字和短横线，避免异常字符进索引。"""

        if not isinstance(value, str):
            return value
        cleaned = "".join(
            character
            for character in value.strip()
            if character.isalnum() or character in {"-", "_"}
        )
        return cleaned[:64] or "legacy"

    @field_validator("device_name", mode="before")
    @classmethod
    def normalize_device_name(cls, value: object) -> object:
        """清理设备名称，控制长度。"""

        if not isinstance(value, str):
            return ""
        return " ".join(value.split()).strip()[:120]

    @field_validator("hardware_key", "install_id", mode="before")
    @classmethod
    def normalize_opaque_token(cls, value: object) -> object:
        """指纹和安装标识只保留安全字符。"""

        if not isinstance(value, str):
            return ""
        return "".join(
            character
            for character in value.strip()
            if character.isalnum() or character in {"-", "_"}
        )[:64]


class BrowserHistorySyncResponse(BaseModel):
    """浏览记录同步结果。"""

    synced_count: int
    total_count: int
    # 服务端最终使用的设备标识。指纹撞车时服务端会派一个新 ID，
    # 扩展据此把 identity 固定下来，后续同步都用它。
    device_id: str = "legacy"
    # 指纹与已有设备相同、但不是同一次安装时，给出那台设备的 ID，
    # 由用户在界面上确认「同一台机器（合并）」还是「另一台电脑」。
    possible_same_device_id: str | None = None


class BrowserHistoryDeviceMerge(BaseModel):
    """把一台设备的历史并进另一台。"""

    target_device_id: str = Field(min_length=1, max_length=64)


class BrowserHistoryDeviceUpdate(BaseModel):
    """重命名一台设备。"""

    device_name: str = Field(min_length=1, max_length=120)

    @field_validator("device_name", mode="before")
    @classmethod
    def normalize_device_name(cls, value: object) -> object:
        """清理名称，不允许空名。"""

        if not isinstance(value, str):
            return ""
        return " ".join(value.split()).strip()[:120]


class BrowserHistoryEntryRead(BaseModel):
    """Web 展示的一条浏览历史。"""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    page_url: str
    page_title: str
    favicon_url: str | None
    visit_count: int
    first_visited_at: datetime
    last_visited_at: datetime
    # 该网址是否已经在资料库里，前端据此显示「已收藏」。
    saved_memo_id: UUID | None = None
    # 这条记录来自哪台设备；合并展示时给出最近一次访问的设备。
    device_id: str = "legacy"
    device_name: str = ""

    @field_serializer("first_visited_at", "last_visited_at")
    def serialize_utc_datetime(self, value: datetime) -> str:
        """统一输出 UTC。"""

        resolved = value if value.tzinfo is not None else value.replace(tzinfo=UTC)
        return resolved.astimezone(UTC).isoformat().replace("+00:00", "Z")


class BrowserHistoryDayGroup(BaseModel):
    """按访问日期分组的历史条目，前端直接按块渲染。"""

    # 本地日期（YYYY-MM-DD），按前端传入的时区偏移换算。
    date: str
    count: int
    items: list[BrowserHistoryEntryRead]


class BrowserHistoryDeviceRead(BaseModel):
    """一台同步过浏览历史的设备。"""

    device_id: str
    device_name: str
    total_count: int
    synced_at: datetime
    # 指纹相同说明「可能是同一台机器」（重装，或另一台同款电脑）。
    # 给出候选设备 ID，由用户确认是合并还是并列。
    possible_same_device_id: str | None = None

    @field_serializer("synced_at")
    def serialize_device_synced_at(self, value: datetime) -> str:
        """统一输出 UTC。"""

        resolved = value if value.tzinfo is not None else value.replace(tzinfo=UTC)
        return resolved.astimezone(UTC).isoformat().replace("+00:00", "Z")


class BrowserHistoryListResponse(BaseModel):
    """浏览历史列表。"""

    extension_connected: bool
    synced_at: datetime | None
    total_count: int
    items: list[BrowserHistoryEntryRead]
    # 按日期分块的同一批条目；items 保留给旧客户端逐条渲染。
    days: list[BrowserHistoryDayGroup] = Field(default_factory=list)
    # 当前实际生效的搜索窗口；None 表示不限时间（全部历史）。
    window_days: int | None
    # 账号是否已在设置里打开「搜索更久的历史」。
    extended_search_enabled: bool
    # 分页信息：每页条数、本页起点、是否还有下一页以及下一页起点。
    page_size: int
    offset: int
    has_more: bool
    next_offset: int | None = None
    # 深翻页用的游标；非空时下次传 cursor 而不是 offset，查询与深度无关。
    next_cursor: str | None = None
    # 当前账号下同步过历史的所有设备，用于按设备筛选。
    devices: list[BrowserHistoryDeviceRead] = Field(default_factory=list)
    # 本次查询实际应用的设备筛选；None 表示已按网址合并所有设备。
    device_id: str | None = None

    @field_serializer("synced_at")
    def serialize_history_synced_at(self, value: datetime | None) -> str | None:
        """统一输出最近同步时间。"""

        if value is None:
            return None
        resolved = value if value.tzinfo is not None else value.replace(tzinfo=UTC)
        return resolved.astimezone(UTC).isoformat().replace("+00:00", "Z")


class BrowserHistorySettingsRead(BaseModel):
    """历史记录相关的账号设置。"""

    model_config = ConfigDict(from_attributes=True)

    extended_search_enabled: bool


class BrowserHistorySettingsUpdate(BaseModel):
    """更新是否允许搜索更久的历史。"""

    extended_search_enabled: bool

