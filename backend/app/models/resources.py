"""链接健康、分类模板、模型设置、划词翻译、云盘、分类任务与电子书任务。"""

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

class LinkHealthEvent(Base):
    """网页巡检结果和用户处理动作的审计记录。"""

    __tablename__ = "link_health_event"
    __table_args__ = (
        Index("ix_link_health_event_memo_created", "memo_id", "created_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    memo_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    event_type: Mapped[str] = mapped_column(String(50), nullable=False)
    health_status: Mapped[str] = mapped_column(String(30), nullable=False)
    http_status: Mapped[int | None] = mapped_column(Integer, nullable=True)
    error_code: Mapped[str | None] = mapped_column(String(100), nullable=True)
    effective_url: Mapped[str | None] = mapped_column(String(2048), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
    )


class LinkHealthSitePause(Base):
    """当前用户暂停某个网站巡检的配置。"""

    __tablename__ = "link_health_site_pause"
    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "hostname",
            name="uq_link_health_site_pause_user_host",
        ),
        Index("ix_link_health_site_pause_user", "user_id"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    hostname: Mapped[str] = mapped_column(String(253), nullable=False)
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


class ResourceCategoryTemplate(Base):
    """用户自定义的网页资料分类模板。"""

    __tablename__ = "resource_category_template"
    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "code",
            name="uq_resource_category_template_user_code",
        ),
        Index(
            "ix_resource_category_template_user_active",
            "user_id",
            "is_active",
        ),
        Index(
            "ix_resource_category_template_user_parent",
            "user_id",
            "parent_code",
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    code: Mapped[str] = mapped_column(String(50), nullable=False)
    parent_code: Mapped[str | None] = mapped_column(String(50), nullable=True)
    name: Mapped[str] = mapped_column(String(50), nullable=False)
    description: Mapped[str | None] = mapped_column(String(300), nullable=True)
    # 分类口径：模型判定这个类别时的判据、正例与边界反例，每行一条。
    definition: Mapped[str | None] = mapped_column(Text, nullable=True)
    include_examples: Mapped[str | None] = mapped_column(Text, nullable=True)
    exclude_examples: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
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


class ResourceCategoryRule(Base):
    """用户自定义的网页资料分类匹配规则。"""

    __tablename__ = "resource_category_rule"
    __table_args__ = (
        Index(
            "ix_resource_category_rule_user_enabled_priority",
            "user_id",
            "enabled",
            "priority",
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    category_code: Mapped[str] = mapped_column(String(50), nullable=False)
    match_type: Mapped[str] = mapped_column(String(30), nullable=False)
    pattern: Mapped[str] = mapped_column(String(500), nullable=False)
    priority: Mapped[int] = mapped_column(Integer, nullable=False, default=100)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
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


class ModelProviderSetting(Base):
    """按账号保存模型配置；API Key 仅以密文落库。"""

    __tablename__ = "model_provider_setting"

    user_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("user.id", ondelete="CASCADE"),
        primary_key=True,
    )
    provider: Mapped[str] = mapped_column(String(20), primary_key=True)
    model: Mapped[str] = mapped_column(String(200), nullable=False)
    # 空值继续使用服务器默认地址，兼容升级前保存的账号配置。
    base_url: Mapped[str | None] = mapped_column(String(2048))
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    # 本机地址仅供浏览器扩展使用，服务器不向它发送请求。
    local_enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    local_base_url: Mapped[str | None] = mapped_column(String(2048))
    local_model: Mapped[str | None] = mapped_column(String(200))
    # 自动分类的置信度阈值；空值继续使用服务器默认值。
    min_confidence: Mapped[float | None] = mapped_column(Float)
    credential_cipher: Mapped[str | None] = mapped_column(Text)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, onupdate=utc_now,
    )


class TranslationSetting(Base):
    """按账号保存划词翻译渠道。"""

    __tablename__ = "translation_setting"

    user_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("user.id", ondelete="CASCADE"),
        primary_key=True,
    )
    word_provider: Mapped[str] = mapped_column(
        String(20),
        nullable=False,
        default="youdao",
        server_default="youdao",
    )
    text_provider: Mapped[str] = mapped_column(
        String(20),
        nullable=False,
        default="deepseek",
        server_default="deepseek",
    )
    # 划词翻译专用的 OpenAI 兼容服务，与分类模型配置互不影响。
    openai_api_mode: Mapped[str | None] = mapped_column(String(20))
    openai_base_url: Mapped[str | None] = mapped_column(String(2048))
    openai_model: Mapped[str | None] = mapped_column(String(200))
    openai_credential_cipher: Mapped[str | None] = mapped_column(Text)
    openai_text_prompt: Mapped[str | None] = mapped_column(Text)
    # MyMemory 免密钥渠道的可选邮箱；留空按匿名方式请求。
    mymemory_email: Mapped[str | None] = mapped_column(String(320))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=utc_now,
        onupdate=utc_now,
    )


class CloudAccount(Base):
    """用户绑定的云盘账号；凭据只保存密文与脱敏提示。"""

    __tablename__ = "cloud_account"
    __table_args__ = (
        UniqueConstraint("user_id", "provider", name="uq_cloud_account_user_provider"),
        Index("ix_cloud_account_user_status", "user_id", "status"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("user.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    provider: Mapped[str] = mapped_column(String(20), nullable=False)
    display_name: Mapped[str] = mapped_column(String(120), nullable=False, default="")
    credential_cipher: Mapped[str] = mapped_column(Text, nullable=False)
    credential_hint: Mapped[str] = mapped_column(String(40), nullable=False, default="")
    default_folder: Mapped[str] = mapped_column(
        String(500),
        nullable=False,
        default="/MemoIsle/电子书",
    )
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="active")
    last_checked_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    last_error: Mapped[str | None] = mapped_column(String(200), nullable=True)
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


class ResourceClassificationJob(Base):
    """每个账号保留一个可恢复的网页批量分类任务。"""

    __tablename__ = "resource_classification_job"

    user_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("user.id", ondelete="CASCADE"), primary_key=True,
    )
    id: Mapped[str] = mapped_column(String(36), nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False)
    model: Mapped[str] = mapped_column(String(200), nullable=False)
    automatic: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # 固定本轮条目快照，进度与分类结果在同一事务提交。
    memo_ids: Mapped[list[str]] = mapped_column(JSON, nullable=False)
    total_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    processed_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    succeeded_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    failed_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    skipped_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    error: Mapped[str | None] = mapped_column(String(200), nullable=True)
    error_code: Mapped[str | None] = mapped_column(String(40), nullable=True)
    # 重试次数属于当前游标条目，等待状态持久化，服务重启也不会绕过上限。
    retry_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    next_retry_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True,
    )
    # 租约阻止并发启动和恢复循环重复处理同一任务。
    worker_token: Mapped[str | None] = mapped_column(String(36), nullable=True)
    lease_expires_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utc_now,
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utc_now,
    )
    finished_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True,
    )


class ImageOrganizationJob(Base):
    """图片批量整理持久化快照与租约，重启后继续未处理条目。"""

    __tablename__ = 'image_organization_job'
    user_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    id: Mapped[str] = mapped_column(String(36), nullable=False)
    action: Mapped[str] = mapped_column(String(30), nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False)
    items: Mapped[list[dict[str, object]]] = mapped_column(JSON, nullable=False)
    total_count: Mapped[int] = mapped_column(Integer, default=0)
    processed_count: Mapped[int] = mapped_column(Integer, default=0)
    succeeded_count: Mapped[int] = mapped_column(Integer, default=0)
    failed_count: Mapped[int] = mapped_column(Integer, default=0)
    skipped_count: Mapped[int] = mapped_column(Integer, default=0)
    error: Mapped[str | None] = mapped_column(String(200), nullable=True)
    worker_token: Mapped[str | None] = mapped_column(String(36), nullable=True)
    lease_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now,
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now,
    )


class EbookTransferJob(Base):
    """电子书转存/上传任务。"""

    __tablename__ = "ebook_transfer_job"
    __table_args__ = (
        Index("ix_ebook_transfer_job_user_status", "user_id", "status"),
        Index("ix_ebook_transfer_job_user_created", "user_id", "created_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("user.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    memo_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    source_url: Mapped[str] = mapped_column(String(2048), nullable=False)
    share_password: Mapped[str | None] = mapped_column(String(100), nullable=True)
    provider: Mapped[str] = mapped_column(String(20), nullable=False)
    # transfer：云盘分享链接转存；upload：直链下载后上传。
    mode: Mapped[str] = mapped_column(String(20), nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="pending")
    progress: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    stage: Mapped[str] = mapped_column(String(100), nullable=False, default="")
    target_folder: Mapped[str] = mapped_column(
        String(500),
        nullable=False,
        default="/MemoIsle/电子书",
    )
    # 用户提交时填写的标签、分类与备注，任务成功后写入新建的 Memo。
    tags: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    collections: Mapped[list[str]] = mapped_column(
        JSON,
        nullable=False,
        default=list,
    )
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    cloud_file_id: Mapped[str | None] = mapped_column(String(120), nullable=True)
    cloud_path: Mapped[str | None] = mapped_column(String(1_000), nullable=True)
    snapshot: Mapped[dict[str, object] | None] = mapped_column(JSON, nullable=True)
    error: Mapped[str | None] = mapped_column(String(500), nullable=True)
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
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
    finished_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
