"""收藏条目与删除通知。"""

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
from app.models.base import enum_values, utc_now
from app.schemas.common import MemoStatus, MemoType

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

