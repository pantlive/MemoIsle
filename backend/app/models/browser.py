"""书签导入、打开标签、书签快照、网页捕获与浏览历史。"""

from __future__ import annotations

from datetime import UTC, date, datetime

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    Date,
    DateTime,
    Enum,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base
from app.models.base import enum_values, utc_now

class BookmarkImportBatch(Base):
    """一次 Chrome 书签导入批次。"""

    __tablename__ = "bookmark_import_batch"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    status: Mapped[str] = mapped_column(String(30), nullable=False, default="pending")
    total_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    valid_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    duplicate_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    imported_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    failed_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
        onupdate=utc_now,
    )
    undone_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )


class BookmarkImportItem(Base):
    """书签导入批次中的一个来源项目。"""

    __tablename__ = "bookmark_import_item"
    __table_args__ = (
        UniqueConstraint(
            "batch_id",
            "client_item_id",
            name="uq_bookmark_import_item_batch_client",
        ),
        Index("ix_bookmark_import_item_batch_status", "batch_id", "status"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    batch_id: Mapped[str] = mapped_column(
        ForeignKey("bookmark_import_batch.id"),
        nullable=False,
    )
    client_item_id: Mapped[str] = mapped_column(String(100), nullable=False)
    title: Mapped[str] = mapped_column(String(300), nullable=False)
    source_url: Mapped[str] = mapped_column(String(2048), nullable=False)
    normalized_url: Mapped[str] = mapped_column(String(2048), nullable=False)
    folder_path: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    tags: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    status: Mapped[str] = mapped_column(String(30), nullable=False, default="pending")
    memo_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    existing_memo_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    error_code: Mapped[str | None] = mapped_column(String(100), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
        onupdate=utc_now,
    )


class BrowserOpenTab(Base):
    """浏览器扩展同步的当前打开标签页。"""

    __tablename__ = "browser_open_tab"
    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "extension_id",
            "tab_id",
            name="uq_browser_open_tab_identity",
        ),
        Index("ix_browser_open_tab_user_status", "user_id", "status"),
        Index("ix_browser_open_tab_user_seen", "user_id", "last_seen_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    extension_id: Mapped[str] = mapped_column(String(64), nullable=False)
    tab_id: Mapped[int] = mapped_column(Integer, nullable=False)
    window_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    page_url: Mapped[str] = mapped_column(String(2048), nullable=False)
    page_title: Mapped[str] = mapped_column(String(300), nullable=False)
    favicon_url: Mapped[str | None] = mapped_column(String(2048), nullable=True)
    status: Mapped[str] = mapped_column(String(30), nullable=False, default="open")
    last_seen_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
    )


class BrowserBookmarkSnapshot(Base):
    """浏览器扩展同步的书签树快照。"""

    __tablename__ = "browser_bookmark_snapshot"
    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "extension_id",
            name="uq_browser_bookmark_snapshot_identity",
        ),
        Index(
            "ix_browser_bookmark_snapshot_user_synced",
            "user_id",
            "synced_at",
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    extension_id: Mapped[str] = mapped_column(String(64), nullable=False)
    bookmarks: Mapped[list[dict[str, object]]] = mapped_column(
        JSON,
        nullable=False,
        default=list,
    )
    total_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    truncated: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    synced_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
    )


class BrowserCapture(Base):
    """浏览器扩展授权的短时一次性网页上下文。"""

    __tablename__ = "browser_capture"
    __table_args__ = (
        UniqueConstraint("token_hash", name="uq_browser_capture_token_hash"),
        Index("ix_browser_capture_user_expires", "user_id", "expires_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    extension_id: Mapped[str] = mapped_column(String(64), nullable=False)
    nonce: Mapped[str] = mapped_column(String(100), nullable=False)
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    page_url: Mapped[str] = mapped_column(String(2048), nullable=False)
    page_title: Mapped[str] = mapped_column(String(300), nullable=False)
    favicon_url: Mapped[str | None] = mapped_column(String(2048), nullable=True)
    status: Mapped[str] = mapped_column(String(30), nullable=False, default="pending")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
    )
    expires_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
    )
    consumed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )


class BrowserHistoryEntry(Base):
    """浏览器扩展上报的浏览历史条目。

    同一账号下按设备分别保存：两台电脑访问同一网址各占一行，
    这样「在 A 电脑清空历史」不会动到 B 电脑的记录，
    列表默认按网址合并展示，也可以按设备筛选。
    """

    __tablename__ = "browser_history_entry"
    __table_args__ = (
        # 同一账号、同一设备下同一规范化网址只保留一行。
        UniqueConstraint(
            "user_id",
            "device_id",
            "url_key",
            name="uq_browser_history_entry_user_device_url",
        ),
        # 列表按 (last_visited_at DESC, id DESC) 排序翻页；把 id 也放进索引，
        # 深翻页和「同秒多条」的排序才能整段走索引，不需要临时 B 树。
        Index(
            "ix_browser_history_entry_user_visited",
            "user_id",
            "last_visited_at",
            "id",
        ),
        # 按设备筛选历史时走这个索引。
        Index(
            "ix_browser_history_entry_user_device_visited",
            "user_id",
            "device_id",
            "last_visited_at",
        ),
        # 合并多设备视图要「每个网址取最新一行」，这个索引让子查询走索引定位。
        Index(
            "ix_browser_history_entry_user_url_visited",
            "user_id",
            "url_key",
            "last_visited_at",
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    # 扩展实例标识；同一浏览器上的扩展固定不变，不同电脑各自一个。
    device_id: Mapped[str] = mapped_column(
        String(64),
        nullable=False,
        default="legacy",
    )
    # 规范化网址的摘要，避免超长 URL 进唯一索引。
    url_key: Mapped[str] = mapped_column(String(64), nullable=False)
    page_url: Mapped[str] = mapped_column(String(2048), nullable=False)
    page_title: Mapped[str] = mapped_column(String(300), nullable=False)
    favicon_url: Mapped[str | None] = mapped_column(String(2048), nullable=True)
    visit_count: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    first_visited_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
    )
    last_visited_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
    )


class BrowserHistorySyncState(Base):
    """单个设备的浏览历史同步状态。"""

    __tablename__ = "browser_history_sync_state"
    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "device_id",
            name="uq_browser_history_sync_state_device",
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    # 设备标识；同一账号可以有多台设备。
    device_id: Mapped[str] = mapped_column(
        String(64),
        nullable=False,
        default="legacy",
    )
    # 机器指纹：由系统、架构、时区等算出，扩展重装后仍然是同一个值。
    # 两台配置完全相同的电脑会算出同一个指纹，所以它只用于「疑似同一台机器」，
    # 不能当作唯一标识。
    hardware_key: Mapped[str] = mapped_column(
        String(64),
        nullable=False,
        default="",
        index=True,
    )
    # 本次安装的随机标识：重装扩展后会变。
    # 指纹相同但 install_id 不同，说明要么是重装，要么是另一台同款电脑。
    install_id: Mapped[str] = mapped_column(
        String(64),
        nullable=False,
        default="",
    )
    extension_id: Mapped[str] = mapped_column(String(64), nullable=False)
    # 设备可读名称，例如「Mac · Chrome」，由扩展上报。
    device_name: Mapped[str] = mapped_column(
        String(120),
        nullable=False,
        default="",
    )
    total_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    synced_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
    )


