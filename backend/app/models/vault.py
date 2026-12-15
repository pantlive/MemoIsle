"""密码库表。"""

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

