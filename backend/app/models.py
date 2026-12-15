"""数据库模型。"""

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
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base
from app.schemas import MemoStatus, MemoType


def utc_now() -> datetime:
    """返回带时区的当前时间。"""

    return datetime.now(UTC)


def enum_values(enum_class: type[MemoType] | type[MemoStatus]) -> list[str]:
    """让数据库枚举保存 API 使用的字符串值。"""

    return [item.value for item in enum_class]


class User(Base):
    """应用账号模型。"""

    __tablename__ = "user"
    __table_args__ = (UniqueConstraint("email", name="uq_user_email"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    email: Mapped[str | None] = mapped_column(String(320), nullable=True, index=True)
    email_verified: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
    )
    link_health_enabled: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=True,
    )
    link_health_interval_hours: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=30 * 24,
    )
    review_daily_limit: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=10,
    )
    review_intervals_days: Mapped[list[int]] = mapped_column(
        JSON,
        nullable=False,
        default=lambda: [1, 3, 7, 14, 30, 60],
    )
    # 浏览历史默认只搜索最近 30 天；打开后可按 90/365 天或全部时间检索。
    browser_history_extended_search: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
    )
    display_name: Mapped[str] = mapped_column(String(120), nullable=False)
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


class AuthEmailToken(Base):
    """邮箱验证和密码重置的一次性邮件令牌。"""

    __tablename__ = "auth_email_token"
    __table_args__ = (
        Index("ix_auth_email_token_user_purpose", "user_id", "purpose"),
        Index("ix_auth_email_token_expires", "expires_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("user.id", ondelete="CASCADE"),
        nullable=False,
    )
    purpose: Mapped[str] = mapped_column(String(30), nullable=False)
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    expires_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
    )
    used_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
    )


class AuthVerificationCode(Base):
    """邮箱注册验证码模型，只保存验证码哈希。"""

    __tablename__ = "auth_verification_code"
    __table_args__ = (
        Index("ix_auth_verification_code_email_sent", "email", "sent_at"),
        Index("ix_auth_verification_code_expires", "expires_at"),
        Index(
            "uq_auth_verification_code_email_unconsumed",
            "email",
            unique=True,
            sqlite_where=text("consumed_at IS NULL"),
            postgresql_where=text("consumed_at IS NULL"),
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    email: Mapped[str] = mapped_column(String(320), nullable=False, index=True)
    code_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    sent_at: Mapped[datetime] = mapped_column(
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
    attempt_count: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=0,
    )


class AuthInvitation(Base):
    """一次性邀请码。每个用户只能有一行，明文不入库。"""

    __tablename__ = "auth_invitation"
    __table_args__ = (
        UniqueConstraint("inviter_user_id", name="uq_auth_invitation_inviter"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    inviter_user_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("user.id", ondelete="CASCADE"),
        nullable=False,
    )
    code_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
    )
    used_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    used_by_user_id: Mapped[str | None] = mapped_column(
        String(36),
        ForeignKey("user.id", ondelete="SET NULL"),
        nullable=True,
    )


class AuthLoginAttempt(Base):
    """邮箱登录失败记录，用于按账号维度限流。"""

    __tablename__ = "auth_login_attempt"
    __table_args__ = (Index("ix_auth_login_attempt_email_time", "email", "created_at"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    email: Mapped[str] = mapped_column(String(320), nullable=False)
    successful: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
    )


class AuthIdentity(Base):
    """第三方登录身份与账号的绑定关系。"""

    __tablename__ = "auth_identity"
    __table_args__ = (
        UniqueConstraint(
            "provider",
            "provider_user_id",
            name="uq_auth_identity_provider_subject",
        ),
        Index("ix_auth_identity_user", "user_id"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("user.id", ondelete="CASCADE"),
        nullable=False,
    )
    provider: Mapped[str] = mapped_column(String(20), nullable=False)
    provider_user_id: Mapped[str] = mapped_column(String(255), nullable=False)
    email: Mapped[str | None] = mapped_column(String(320), nullable=True)
    display_name: Mapped[str] = mapped_column(String(120), nullable=False)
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


class AuthSession(Base):
    """服务端可撤销的 Bearer 登录会话。"""

    __tablename__ = "auth_session"
    __table_args__ = (Index("ix_auth_session_user", "user_id"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("user.id", ondelete="CASCADE"),
        nullable=False,
    )
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    provider: Mapped[str] = mapped_column(String(20), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
    )
    revoked_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
    )


class AuthCredential(Base):
    """邮箱密码登录凭据。"""

    __tablename__ = "auth_credential"
    __table_args__ = (
        UniqueConstraint("email", name="uq_auth_credential_email"),
        Index("ix_auth_credential_user", "user_id"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("user.id", ondelete="CASCADE"),
        nullable=False,
    )
    email: Mapped[str] = mapped_column(String(320), nullable=False)
    password_hash: Mapped[str] = mapped_column(String(128), nullable=False)
    password_salt: Mapped[str] = mapped_column(String(64), nullable=False)
    password_iterations: Mapped[int] = mapped_column(Integer, nullable=False)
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


class Memo(Base):
    """统一收藏条目模型。"""

    __tablename__ = "memo"
    __table_args__ = (
        UniqueConstraint("user_id", "client_id", name="uq_memo_user_client"),
        Index("ix_memo_user_updated", "user_id", "updated_at"),
        # 网页资料按规范化网址去重，查重和「历史里是否已收藏」都走这个索引。
        Index("ix_memo_user_canonical_url", "user_id", "canonical_url"),
        # 列表几乎总按类型或状态（回收站、收件箱）筛选，再按更新时间分页；
        # 末尾带上 id，排序的平局字段也能直接走索引，不必建临时 B-tree。
        Index("ix_memo_user_type_updated", "user_id", "type", "updated_at", "id"),
        Index("ix_memo_user_status_updated", "user_id", "status", "updated_at", "id"),
        # 同步前清理过期回收站时按删除时间范围筛选，避免扫描全部回收站条目。
        Index("ix_memo_user_status_deleted", "user_id", "status", "deleted_at"),
        # 上传图片时按内容哈希查重。
        Index("ix_memo_user_image_hash", "user_id", "image_hash"),
        # 增量同步按 (change_seq, id) 分页，同一批量更新共享序号时靠 id 区分。
        Index("ix_memo_user_change_seq", "user_id", "change_seq", "id"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    client_id: Mapped[str] = mapped_column(String(36), nullable=False)
    type: Mapped[MemoType] = mapped_column(
        Enum(
            MemoType,
            native_enum=False,
            values_callable=enum_values,
            name="memo_type",
        ),
        nullable=False,
    )
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    body: Mapped[str] = mapped_column(Text, nullable=False)
    source_url: Mapped[str | None] = mapped_column(String(2048), nullable=True)
    # 规范化后的网址，仅网页资料有值；来源网址一变就同步重算。
    canonical_url: Mapped[str | None] = mapped_column(String(2048), nullable=True)
    source_title: Mapped[str | None] = mapped_column(String(200), nullable=True)
    resource_page_title: Mapped[str | None] = mapped_column(
        String(300),
        nullable=True,
    )
    resource_description: Mapped[str | None] = mapped_column(Text, nullable=True)
    # 大模型写的一句话用途简介；网址或类型变化时清空重写。
    resource_ai_summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    # 最近一次尝试生成简介的时间；失败后隔一段时间再试，避免反复请求。
    resource_ai_summary_attempted_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True,
    )
    resource_site_name: Mapped[str | None] = mapped_column(
        String(200),
        nullable=True,
    )
    resource_favicon_url: Mapped[str | None] = mapped_column(
        String(2048),
        nullable=True,
    )
    resource_image_url: Mapped[str | None] = mapped_column(
        String(2048),
        nullable=True,
    )
    resource_metadata_status: Mapped[str] = mapped_column(
        String(30),
        nullable=False,
        default="none",
    )
    resource_metadata_error: Mapped[str | None] = mapped_column(
        String(100),
        nullable=True,
    )
    resource_category: Mapped[str | None] = mapped_column(
        String(50),
        nullable=True,
        index=True,
    )
    resource_category_label: Mapped[str | None] = mapped_column(
        String(100),
        nullable=True,
    )
    resource_category_status: Mapped[str] = mapped_column(
        String(30),
        nullable=False,
        default="none",
    )
    resource_category_confidence: Mapped[float | None] = mapped_column(
        Float,
        nullable=True,
    )
    resource_category_source: Mapped[str | None] = mapped_column(
        String(30),
        nullable=True,
    )
    # 完成大模型分类的时间独立保存，后续手动调整不导致重复调用模型。
    resource_ai_classified_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True,
    )
    # 巡检中心待确认标记；分类队列只排除确认失效，不看此字段。
    resource_ai_review_required: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False,
    )
    # 新网页自动排队；处理后清除此标记，失败不会无限循环重试。
    resource_ai_auto_pending: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False,
    )
    # 摘要仅取公开网页正文；空字符串表示已经提取但没有可用内容。
    resource_text_excerpt: Mapped[str | None] = mapped_column(Text, nullable=True)
    # 模型证据只保存白名单类别、数值和固定原因，不保存原始模型响应。
    resource_ai_assessment: Mapped[dict[str, object] | None] = mapped_column(
        JSON, nullable=True,
    )
    # 分类复核与网页巡检分别记录；确认失效的网页不进入分类确认队列。
    resource_ai_confirmation_pending: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False,
    )
    resource_ai_confirmation: Mapped[dict[str, object] | None] = mapped_column(
        JSON(none_as_null=True), nullable=True,
    )
    resource_categories: Mapped[list[str]] = mapped_column(
        JSON,
        nullable=False,
        default=list,
    )
    resource_kind: Mapped[str | None] = mapped_column(
        String(30),
        nullable=True,
        index=True,
    )
    resource_reading_status: Mapped[str | None] = mapped_column(
        String(30),
        nullable=True,
        index=True,
    )
    resource_auto_tags: Mapped[list[str]] = mapped_column(
        JSON,
        nullable=False,
        default=list,
    )
    resource_title_user_defined: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
    )
    resource_last_enriched_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    resource_import_folder: Mapped[str | None] = mapped_column(
        String(1_000),
        nullable=True,
    )
    # 导入时书签自带的标签（Firefox 书签），和文件夹一起作为原来的归类。
    resource_import_tags: Mapped[list[str]] = mapped_column(
        JSON,
        nullable=False,
        default=list,
    )
    resource_import_batch_id: Mapped[str | None] = mapped_column(
        String(36),
        nullable=True,
        index=True,
    )
    # 电子书：只保存云盘文件引用与元数据快照，不保存电子书本体。
    ebook_provider: Mapped[str | None] = mapped_column(String(20), nullable=True)
    ebook_file_id: Mapped[str | None] = mapped_column(String(120), nullable=True)
    ebook_path: Mapped[str | None] = mapped_column(String(1_000), nullable=True)
    ebook_share_url: Mapped[str | None] = mapped_column(String(2048), nullable=True)
    ebook_format: Mapped[str | None] = mapped_column(String(20), nullable=True)
    ebook_size_bytes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    ebook_snapshot: Mapped[dict[str, object] | None] = mapped_column(
        JSON,
        nullable=True,
    )
    link_health_status: Mapped[str] = mapped_column(
        String(30),
        nullable=False,
        default="unchecked",
    )
    link_health_http_status: Mapped[int | None] = mapped_column(
        Integer,
        nullable=True,
    )
    link_health_error: Mapped[str | None] = mapped_column(
        String(100),
        nullable=True,
    )
    link_last_checked_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    link_last_success_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    link_next_check_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    link_consecutive_failures: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=0,
    )
    link_effective_url: Mapped[str | None] = mapped_column(
        String(2048),
        nullable=True,
    )
    link_metadata_fingerprint: Mapped[str | None] = mapped_column(
        String(64),
        nullable=True,
    )
    word_phonetic: Mapped[str | None] = mapped_column(String(120), nullable=True)
    word_us_audio_url: Mapped[str | None] = mapped_column(
        String(2048),
        nullable=True,
    )
    word_uk_audio_url: Mapped[str | None] = mapped_column(
        String(2048),
        nullable=True,
    )
    normalized_lemma: Mapped[str | None] = mapped_column(
        String(200),
        nullable=True,
        index=True,
    )
    word_meaning: Mapped[str | None] = mapped_column(Text, nullable=True)
    word_example: Mapped[str | None] = mapped_column(Text, nullable=True)
    familiarity: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    review_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    last_review_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    next_review_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    audio_storage_name: Mapped[str | None] = mapped_column(String(100), nullable=True)
    audio_mime_type: Mapped[str | None] = mapped_column(String(100), nullable=True)
    audio_size_bytes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    audio_duration_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    image_storage_name: Mapped[str | None] = mapped_column(
        String(100),
        nullable=True,
    )
    image_mime_type: Mapped[str | None] = mapped_column(String(100), nullable=True)
    image_size_bytes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    image_width: Mapped[int | None] = mapped_column(Integer, nullable=True)
    image_height: Mapped[int | None] = mapped_column(Integer, nullable=True)
    image_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)
    image_thumbnail_storage_name: Mapped[str | None] = mapped_column(
        String(100),
        nullable=True,
    )
    # 图片 OCR 文本与自动标签；未启用或未识别时状态为 none/disabled。
    image_ocr_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    image_ocr_status: Mapped[str] = mapped_column(
        String(30),
        nullable=False,
        default="none",
    )
    image_ocr_error: Mapped[str | None] = mapped_column(String(500), nullable=True)
    image_ocr_source: Mapped[str | None] = mapped_column(String(30), nullable=True)
    image_auto_tags: Mapped[list[str]] = mapped_column(
        JSON,
        nullable=False,
        default=list,
    )
    image_ocr_updated_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    transcript: Mapped[str | None] = mapped_column(Text, nullable=True)
    transcript_status: Mapped[str] = mapped_column(
        String(30),
        nullable=False,
        default="none",
    )
    tags: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    collections: Mapped[list[str]] = mapped_column(
        JSON,
        nullable=False,
        default=list,
    )
    starred: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # 网页资料的打开统计只是使用记录，更新时不改动版本号和 updated_at。
    resource_open_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0,
    )
    resource_last_opened_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True,
    )
    # 用户从快速访问移除后继续计数，只是不再出现在快速访问里。
    resource_quick_access_hidden: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False,
    )
    status: Mapped[MemoStatus] = mapped_column(
        Enum(
            MemoStatus,
            native_enum=False,
            values_callable=enum_values,
            name="memo_status",
        ),
        nullable=False,
        default=MemoStatus.ACTIVE,
    )
    deleted_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    status_before_trash: Mapped[str | None] = mapped_column(
        String(20),
        nullable=True,
    )
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    # 写事务内由 app.sync_sequence 分配的同步序号，顺序与提交顺序一致。
    change_seq: Mapped[int] = mapped_column(
        BigInteger, nullable=False, default=0, server_default=text("0"),
    )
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
    # 多图附件；封面图同时镜像在上面的 image_* 字段里。
    images: Mapped[list[MemoImage]] = relationship(
        cascade="all, delete-orphan",
        lazy="selectin",
        order_by="MemoImage.position",
    )


class MemoImage(Base):
    """收藏条目的一张图片。一条收藏可以挂多张图片，每张单独 OCR。

    条目上的 ``image_*`` 字段继续保留，镜像封面图，旧客户端只认这一张照常可用。
    """

    __tablename__ = "memo_image"
    __table_args__ = (
        Index("ix_memo_image_memo_position", "memo_id", "position"),
        Index("ix_memo_image_user_sha256", "user_id", "sha256"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    memo_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("memo.id", ondelete="CASCADE"),
        nullable=False,
    )
    user_id: Mapped[str] = mapped_column(String(36), nullable=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    is_cover: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    storage_name: Mapped[str] = mapped_column(String(100), nullable=False)
    thumbnail_storage_name: Mapped[str | None] = mapped_column(
        String(100), nullable=True,
    )
    mime_type: Mapped[str] = mapped_column(String(100), nullable=False)
    size_bytes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    width: Mapped[int | None] = mapped_column(Integer, nullable=True)
    height: Mapped[int | None] = mapped_column(Integer, nullable=True)
    sha256: Mapped[str | None] = mapped_column(String(64), nullable=True)
    ocr_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    ocr_status: Mapped[str] = mapped_column(String(30), nullable=False, default="none")
    ocr_error: Mapped[str | None] = mapped_column(String(500), nullable=True)
    ocr_source: Mapped[str | None] = mapped_column(String(30), nullable=True)
    auto_tags: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    ocr_updated_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utc_now,
    )


class DuplicateIgnore(Base):
    """用户标记为「不是重复」的重复组，之后不再出现在重复整理里。

    ``key_hash`` 是类型内分组键（图片哈希、规范网址、单词原形）的 SHA-256，
    网址可能很长，用哈希保证唯一约束可用。
    """

    __tablename__ = "duplicate_ignore"
    __table_args__ = (
        UniqueConstraint("user_id", "kind", "key_hash", name="uq_duplicate_ignore_key"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), nullable=False)
    kind: Mapped[str] = mapped_column(String(20), nullable=False)
    key_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utc_now,
    )


class MemoDeletion(Base):
    """永久删除仅留下账号、标识和时间，供离线设备同步清理缓存。"""

    __tablename__ = "memo_deletion"
    __table_args__ = (
        Index("ix_memo_deletion_user_time", "user_id", "deleted_at"),
        Index("ix_memo_deletion_user_client", "user_id", "client_id"),
        Index("ix_memo_deletion_user_change_seq", "user_id", "change_seq", "memo_id"),
    )

    memo_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), nullable=False)
    client_id: Mapped[str] = mapped_column(String(36), nullable=False)
    deleted_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utc_now,
    )
    change_seq: Mapped[int] = mapped_column(
        BigInteger, nullable=False, default=0, server_default=text("0"),
    )


class SyncChangeCounter(Base):
    """全局单行同步序号计数器。

    写事务先对这一行加锁再领号，直到提交才释放，所以已提交的序号总是一段
    连续前缀，读者不会越过仍未提交的变更。
    """

    __tablename__ = "sync_change_counter"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    value: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)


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
    # 自动分类的置信度阈值；空值继续使用服务器默认值。
    min_confidence: Mapped[float | None] = mapped_column(Float)
    credential_cipher: Mapped[str | None] = mapped_column(Text)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, onupdate=utc_now,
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


class VaultKey(Base):
    """密码库的库密钥，已被主密码派生的密钥包裹。

    服务器只保存派生参数和包裹后的密文，无法得到主密码或库密钥。
    """

    __tablename__ = "vault_key"

    user_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    kdf: Mapped[str] = mapped_column(String(30), nullable=False)
    kdf_iterations: Mapped[int] = mapped_column(Integer, nullable=False)
    kdf_salt: Mapped[str] = mapped_column(String(64), nullable=False)
    wrapped_key: Mapped[str] = mapped_column(String(128), nullable=False)
    wrap_iv: Mapped[str] = mapped_column(String(32), nullable=False)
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


class VaultAccessGrant(Base):
    """密码库二次验证通过后的授权。

    只保存 IP、浏览器指纹和客户端令牌的 HMAC，不保存明文地址或令牌。
    授权绑在登录会话和浏览器指纹上，不再按 IP 匹配；ip_hash 只作记录。
    退出登录后立即失效。读数据不会延长 expires_at。
    """

    __tablename__ = "vault_access_grant"
    __table_args__ = (
        Index("ix_vault_access_grant_user_token", "user_id", "token_hash"),
        Index("ix_vault_access_grant_expires", "expires_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), nullable=False)
    # 开发模式没有 Bearer 会话时为空；正式登录必须等于当前 auth_session.id。
    auth_session_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    client_type: Mapped[str] = mapped_column(String(16), nullable=False)
    ip_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    fingerprint_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
    )


class VaultSecuritySetting(Base):
    """密码库安全设置。身份验证器密钥以密文保存，白名单只存用户追加的 CIDR。"""

    __tablename__ = "vault_security_setting"

    user_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    totp_secret_cipher: Mapped[str | None] = mapped_column(Text, nullable=True)
    # 重新生成但还没确认的新密钥（密文）。确认通过后才替换上面的正式密钥。
    totp_pending_secret_cipher: Mapped[str | None] = mapped_column(
        Text,
        nullable=True,
    )
    totp_enabled: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
    )
    ip_allowlist: Mapped[list[str]] = mapped_column(
        JSON,
        nullable=False,
        default=list,
    )
    # 动态码失败次数和窗口起点。窗口长度用验证码有效期，超过次数后整段拒绝。
    totp_failure_count: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=0,
    )
    totp_failure_window_started_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    # 报警邮件节流。窗口内只发一封，其余次数留到下一封汇总。
    alert_sent_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    alert_suppressed_count: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=0,
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
        onupdate=utc_now,
    )


class VaultChallenge(Base):
    """密码库邮箱验证码。只保存哈希，用过或超过尝试次数后不能再用。"""

    __tablename__ = "vault_challenge"
    __table_args__ = (
        Index("ix_vault_challenge_user_sent", "user_id", "sent_at"),
        Index(
            "uq_vault_challenge_user_unconsumed",
            "user_id",
            unique=True,
            sqlite_where=text("consumed_at IS NULL"),
            postgresql_where=text("consumed_at IS NULL"),
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), nullable=False)
    code_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    sent_at: Mapped[datetime] = mapped_column(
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
    attempt_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)


class VaultItem(Base):
    """密码库条目；标题、类型和内容都在浏览器里加密后才上传。"""

    __tablename__ = "vault_item"
    __table_args__ = (Index("ix_vault_item_user_updated", "user_id", "updated_at"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    ciphertext: Mapped[str] = mapped_column(Text, nullable=False)
    iv: Mapped[str] = mapped_column(String(32), nullable=False)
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


class LedgerEntry(Base):
    """记账流水；按明文保存，方便服务器按月份和分类汇总。

    金额统一换算成「分」存整数，避免浮点误差；不同币种分开统计，不做折算。
    """

    __tablename__ = "ledger_entry"
    __table_args__ = (
        Index("ix_ledger_entry_user_occurred", "user_id", "occurred_on"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), nullable=False)
    # income 或 expense。
    kind: Mapped[str] = mapped_column(String(10), nullable=False)
    # 上限 10 亿元，超过 32 位整数范围。
    amount_cents: Mapped[int] = mapped_column(BigInteger, nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False, default="CNY")
    occurred_on: Mapped[date] = mapped_column(Date, nullable=False)
    category: Mapped[str] = mapped_column(String(30), nullable=False)
    account: Mapped[str | None] = mapped_column(String(30), nullable=True)
    note: Mapped[str | None] = mapped_column(String(500), nullable=True)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    # ORM 把版本放入 UPDATE/DELETE 条件，防止同时读取旧版本后相互覆盖。
    __mapper_args__ = {"version_id_col": version, "version_id_generator": False}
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
    tag_links: Mapped[list[LedgerEntryTag]] = relationship(
        back_populates="entry",
        cascade="all, delete-orphan",
        lazy="selectin",
        order_by="LedgerEntryTag.position",
    )

    @property
    def tags(self) -> list[str]:
        """按填写顺序返回标签名，供接口直接读取。"""

        return [link.tag for link in self.tag_links]


class LedgerEntryTag(Base):
    """一笔流水上的一个标签。标签和分类分开，一笔可以挂多个。"""

    __tablename__ = "ledger_entry_tag"
    __table_args__ = (
        UniqueConstraint("entry_id", "tag", name="uq_ledger_entry_tag_entry_tag"),
        Index("ix_ledger_entry_tag_user_tag", "user_id", "tag"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    entry_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("ledger_entry.id", ondelete="CASCADE"),
        nullable=False,
    )
    user_id: Mapped[str] = mapped_column(String(36), nullable=False)
    tag: Mapped[str] = mapped_column(String(20), nullable=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    entry: Mapped[LedgerEntry] = relationship(back_populates="tag_links")


class BookmarkFolderCategory(Base):
    """书签文件夹对应到哪个分类的缓存，每个文件夹只请 Jev 判断一次。

    分类模板变化后指纹不同，旧结果自动失效。
    """

    __tablename__ = "bookmark_folder_category"
    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "folder_path",
            "categories_fingerprint",
            name="uq_bookmark_folder_category_user_folder",
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    folder_path: Mapped[str] = mapped_column(String(1_000), nullable=False)
    categories_fingerprint: Mapped[str] = mapped_column(String(64), nullable=False)
    # 为空表示文件夹含义不对应任何已有分类。
    category_code: Mapped[str | None] = mapped_column(String(50), nullable=True)
    confidence: Mapped[float | None] = mapped_column(Float, nullable=True)
    model: Mapped[str] = mapped_column(String(200), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
    )


class BookmarkFolderOverride(Base):
    """用户手动指定的书签文件夹或标签对应分类，优先于 Jev 的判断。"""

    __tablename__ = "bookmark_folder_override"
    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "folder_path",
            name="uq_bookmark_folder_override_user_folder",
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    folder_path: Mapped[str] = mapped_column(String(1_000), nullable=False)
    # 为空表示不沿用这个文件夹，网页照常完整分类。
    category_code: Mapped[str | None] = mapped_column(String(50), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
    )


class ForgetItem(Base):
    """易忘事项：一段文字，可再挂多张图片和多个文件。

    直接删除，不进回收站。版本号用于防止两端同时改文字时互相覆盖。
    """

    __tablename__ = "forget_item"
    __table_args__ = (
        Index("ix_forget_item_user_updated", "user_id", "updated_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), nullable=False)
    title: Mapped[str] = mapped_column(String(100), nullable=False, default="")
    content: Mapped[str] = mapped_column(Text, nullable=False, default="")
    pinned: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    # ORM 把版本放入 UPDATE/DELETE 条件，防止同时读取旧版本后相互覆盖。
    __mapper_args__ = {"version_id_col": version, "version_id_generator": False}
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
    attachments: Mapped[list[ForgetAttachment]] = relationship(
        back_populates="item",
        cascade="all, delete-orphan",
        order_by="ForgetAttachment.position",
    )


class ForgetAttachment(Base):
    """易忘事项的一个附件。kind 为 image 或 file，磁盘名由服务端生成。"""

    __tablename__ = "forget_attachment"
    __table_args__ = (
        Index("ix_forget_attachment_item_position", "item_id", "position"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    item_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("forget_item.id", ondelete="CASCADE"),
        nullable=False,
    )
    user_id: Mapped[str] = mapped_column(String(36), nullable=False)
    kind: Mapped[str] = mapped_column(String(10), nullable=False)
    storage_name: Mapped[str] = mapped_column(String(80), nullable=False)
    original_name: Mapped[str] = mapped_column(String(200), nullable=False)
    mime: Mapped[str] = mapped_column(String(100), nullable=False)
    size: Mapped[int] = mapped_column(Integer, nullable=False)
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
    )
    item: Mapped[ForgetItem] = relationship(back_populates="attachments")
