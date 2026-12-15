"""登录、邀请与账号相关的请求与响应模型。"""

from __future__ import annotations

import re
from datetime import UTC, datetime
from enum import StrEnum
from uuid import UUID

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    SecretStr,
    field_serializer,
    field_validator,
    model_validator,
)

from app.schemas.common import normalize_optional_text


def normalize_invite_code(value: object) -> str | None:
    """去掉邀请码首尾空白；空字符串视为未填写。"""

    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError("邀请码格式不正确")
    cleaned = value.strip()
    return cleaned or None


class AuthProvider(StrEnum):
    """支持的第三方登录提供方。"""

    GOOGLE = "google"
    WECHAT = "wechat"
    APPLE = "apple"


class AuthProviderInfo(BaseModel):
    """单个第三方登录入口信息。"""

    provider: AuthProvider
    label: str
    enabled: bool


class AuthProvidersResponse(BaseModel):
    """当前应用可用的登录方式。"""

    providers: list[AuthProviderInfo]
    dev_login_available: bool
    email_login_enabled: bool = True
    invite_required: bool


class AuthUserResponse(BaseModel):
    """当前登录用户信息。"""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    email: str | None
    email_verified: bool = False
    display_name: str
    created_at: datetime
    updated_at: datetime

    @field_serializer("created_at", "updated_at")
    def serialize_utc_datetime(self, value: datetime) -> str:
        """统一输出账号时间。"""

        resolved = value if value.tzinfo is not None else value.replace(tzinfo=UTC)
        return resolved.astimezone(UTC).isoformat().replace("+00:00", "Z")


class AuthSessionResponse(BaseModel):
    """登录成功后返回的 Bearer 会话。"""

    access_token: str
    token_type: str = "bearer"
    expires_at: datetime
    user: AuthUserResponse

    @field_serializer("expires_at")
    def serialize_utc_datetime(self, value: datetime) -> str:
        """统一输出会话到期时间。"""

        resolved = value if value.tzinfo is not None else value.replace(tzinfo=UTC)
        return resolved.astimezone(UTC).isoformat().replace("+00:00", "Z")


class EmailRegisterResponse(BaseModel):
    """邮箱验证码注册成功后的结果。"""

    user: AuthUserResponse


class InvitationCreateResponse(BaseModel):
    """新生成的邀请码。明文只在这一次响应里出现。"""

    code: str
    created_at: datetime

    @field_serializer("created_at")
    def serialize_utc_datetime(self, value: datetime) -> str:
        """统一输出邀请码创建时间。"""

        resolved = value if value.tzinfo is not None else value.replace(tzinfo=UTC)
        return resolved.astimezone(UTC).isoformat().replace("+00:00", "Z")


class InvitationStatusResponse(BaseModel):
    """当前用户的邀请名额。不包含邀请码明文。"""

    remaining: int
    created_at: datetime | None = None
    used_at: datetime | None = None
    used_by_label: str | None = None

    @field_serializer("created_at", "used_at")
    def serialize_utc_datetime(self, value: datetime | None) -> str | None:
        """统一输出邀请时间；未发生的时间保持空。"""

        if value is None:
            return None
        resolved = value if value.tzinfo is not None else value.replace(tzinfo=UTC)
        return resolved.astimezone(UTC).isoformat().replace("+00:00", "Z")


class AuthLogoutResponse(BaseModel):
    """退出登录结果。"""

    revoked: bool


class EmailRegisterRequest(BaseModel):
    """使用邮箱验证码注册请求。"""

    email: str = Field(min_length=5, max_length=320)
    password: str = Field(min_length=8, max_length=128)
    confirm_password: str = Field(min_length=8, max_length=128)
    verification_code: str = Field(
        min_length=6,
        max_length=6,
        pattern=r"^\d{6}$",
    )
    display_name: str | None = Field(default=None, max_length=120)
    invite_code: str | None = Field(default=None, max_length=32)

    @field_validator("invite_code", mode="before")
    @classmethod
    def normalize_invite_code_field(cls, value: object) -> str | None:
        """去掉邀请码首尾空白。"""

        return normalize_invite_code(value)

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: str) -> str:
        """校验并统一邮箱格式。"""

        cleaned = value.strip().lower()
        if "@" not in cleaned or cleaned.startswith("@") or cleaned.endswith("@"):
            raise ValueError("请输入有效的邮箱地址")
        local, domain = cleaned.rsplit("@", 1)
        if not local or not domain or "." not in domain or " " in cleaned:
            raise ValueError("请输入有效的邮箱地址")
        return cleaned

    @field_validator("display_name")
    @classmethod
    def normalize_display_name(cls, value: str | None) -> str | None:
        """清理可选昵称。"""

        return normalize_optional_text(value)

    @model_validator(mode="after")
    def validate_password_confirmation(self) -> EmailRegisterRequest:
        """确保两次输入的注册密码一致。"""

        if self.password != self.confirm_password:
            raise ValueError("两次输入的密码不一致")
        return self


class VerificationCodeRequest(BaseModel):
    """请求发送邮箱注册验证码。"""

    email: str = Field(min_length=5, max_length=320)
    invite_code: str | None = Field(default=None, max_length=32)

    @field_validator("invite_code", mode="before")
    @classmethod
    def normalize_invite_code_field(cls, value: object) -> str | None:
        """去掉邀请码首尾空白。"""

        return normalize_invite_code(value)

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: str) -> str:
        """校验并统一邮箱格式。"""

        cleaned = value.strip().lower()
        if "@" not in cleaned or cleaned.startswith("@") or cleaned.endswith("@"):
            raise ValueError("请输入有效的邮箱地址")
        local, domain = cleaned.rsplit("@", 1)
        if not local or not domain or "." not in domain or " " in cleaned:
            raise ValueError("请输入有效的邮箱地址")
        return cleaned


class EmailLoginRequest(BaseModel):
    """邮箱登录请求。"""

    email: str = Field(min_length=5, max_length=320)
    password: str = Field(min_length=1, max_length=128)

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: str) -> str:
        """统一邮箱大小写和空白。"""

        return value.strip().lower()


class EmailTokenRequest(BaseModel):
    """请求邮件验证或密码重置链接。"""

    email: str = Field(min_length=5, max_length=320)

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: str) -> str:
        """统一邮箱大小写和空白。"""

        return value.strip().lower()


class EmailTokenConfirmRequest(BaseModel):
    """提交邮件链接中的一次性令牌。"""

    token: str = Field(min_length=16, max_length=256)


class PasswordResetConfirmRequest(BaseModel):
    """提交密码重置令牌和新密码。"""

    token: str = Field(min_length=16, max_length=256)
    password: str = Field(min_length=8, max_length=128)
    confirm_password: str = Field(min_length=8, max_length=128)

    @model_validator(mode="after")
    def validate_password_confirmation(self) -> PasswordResetConfirmRequest:
        """确保两次输入的重置密码一致。"""

        if self.password != self.confirm_password:
            raise ValueError("两次输入的密码不一致")
        return self


class PasswordChangeRequest(BaseModel):
    """登录后校验当前密码并设置新密码。"""

    current_password: str = Field(min_length=1, max_length=128)
    password: str = Field(min_length=8, max_length=128)
    confirm_password: str = Field(min_length=8, max_length=128)

    @model_validator(mode="after")
    def validate_password_confirmation(self) -> PasswordChangeRequest:
        """确保新密码两次输入一致，并且不同于当前密码。"""

        if self.password != self.confirm_password:
            raise ValueError("两次输入的新密码不一致")
        if self.password == self.current_password:
            raise ValueError("新密码不能与当前密码相同")
        return self


class AuthActionResponse(BaseModel):
    """认证辅助操作的通用结果。"""

    status: str = "ok"

