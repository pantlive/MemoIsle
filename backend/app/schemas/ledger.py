"""记账相关模型。"""

from __future__ import annotations

import re
from datetime import UTC, date, datetime
from typing import Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    field_serializer,
    field_validator,
    model_validator,
)


LedgerKind = Literal["income", "expense"]
# 一句话记账用的识别方式：llm 为本地大模型，rule 为固定规则。
LedgerParsedBy = Literal["llm", "rule"]
# 图片记账的识别方式：vision 为本地视觉模型，llm 为 OCR 后的本地文本模型，rule 为规则。
LedgerImageParsedBy = Literal["vision", "llm", "rule"]
# 单笔上限 10 亿元，按分保存。
LEDGER_MAX_AMOUNT_CENTS = 100_000_000_000
LEDGER_DEFAULT_CURRENCY = "CNY"
LEDGER_CATEGORY_MAX_LENGTH = 30
LEDGER_ACCOUNT_MAX_LENGTH = 30
LEDGER_NOTE_MAX_LENGTH = 500
LEDGER_TAG_MAX_LENGTH = 20
LEDGER_MAX_TAGS = 10
LEDGER_MIN_DATE = date(1900, 1, 1)
LEDGER_MAX_DATE = date(2100, 12, 31)
_LEDGER_CURRENCY_PATTERN = re.compile(r"[A-Z]{3}")
_LEDGER_DATE_PATTERN = re.compile(r"\d{4}-\d{2}-\d{2}")
LEDGER_MONTH_PATTERN = r"^(19\d{2}|20\d{2}|2100)-(0[1-9]|1[0-2])$"


def _ledger_date_input(value: object) -> object:
    """只接受 YYYY-MM-DD，不把时间戳或带时间的字符串猜成日期。"""

    if isinstance(value, date) and not isinstance(value, datetime):
        return value
    if not isinstance(value, str) or not _LEDGER_DATE_PATTERN.fullmatch(value):
        raise ValueError("日期格式应为 YYYY-MM-DD")
    return value


def _ledger_date_in_range(value: date) -> date:
    """拦住明显输错的年份。"""

    if not LEDGER_MIN_DATE <= value <= LEDGER_MAX_DATE:
        raise ValueError("日期超出可记录范围")
    return value


def normalize_ledger_tags(value: object) -> list[str]:
    """去掉首尾空白和开头的 #，丢掉空标签，并按输入顺序去重。"""

    if value is None:
        return []
    if not isinstance(value, list):
        raise ValueError("标签必须是列表")
    cleaned: list[str] = []
    for item in value:
        if not isinstance(item, str):
            raise ValueError("标签必须是文本")
        text = item.strip()
        while text.startswith("#"):
            text = text[1:].strip()
        if not text:
            continue
        if len(text) > LEDGER_TAG_MAX_LENGTH:
            raise ValueError(f"标签最多 {LEDGER_TAG_MAX_LENGTH} 个字")
        if text not in cleaned:
            cleaned.append(text)
    if len(cleaned) > LEDGER_MAX_TAGS:
        raise ValueError(f"最多 {LEDGER_MAX_TAGS} 个标签")
    return cleaned


def _optional_ledger_text(value: object, limit: int, name: str) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError(f"{name} 必须是文本")
    cleaned = value.strip()
    if not cleaned:
        return None
    if len(cleaned) > limit:
        raise ValueError(f"{name} 最多 {limit} 个字")
    return cleaned


class LedgerEntryFields(BaseModel):
    """一笔收支；金额以分为单位的正整数，方向由 kind 区分。"""

    kind: LedgerKind
    # strict：拒绝 "100"、100.0 这类需要猜测的写法，客户端必须先换算成分。
    amount_cents: int = Field(gt=0, le=LEDGER_MAX_AMOUNT_CENTS, strict=True)
    currency: str = LEDGER_DEFAULT_CURRENCY
    occurred_on: date
    category: str
    account: str | None = None
    note: str | None = None
    tags: list[str] = []

    @field_validator("currency", mode="before")
    @classmethod
    def validate_currency(cls, value: object) -> str:
        """币种是三位字母代码，统一大写。"""

        if not isinstance(value, str):
            raise ValueError("币种必须是三位字母代码")
        cleaned = value.strip().upper()
        if not _LEDGER_CURRENCY_PATTERN.fullmatch(cleaned):
            raise ValueError("币种必须是三位字母代码")
        return cleaned

    @field_validator("occurred_on", mode="before")
    @classmethod
    def validate_occurred_on(cls, value: object) -> object:
        """只接受 YYYY-MM-DD，不把时间戳或带时间的字符串猜成日期。"""

        return _ledger_date_input(value)

    @field_validator("occurred_on")
    @classmethod
    def validate_date_range(cls, value: date) -> date:
        """拦住明显输错的年份。"""

        return _ledger_date_in_range(value)

    @field_validator("category", mode="before")
    @classmethod
    def validate_category(cls, value: object) -> str:
        """分类去掉首尾空白后不能为空。"""

        cleaned = _optional_ledger_text(value, LEDGER_CATEGORY_MAX_LENGTH, "分类")
        if cleaned is None:
            raise ValueError("分类不能为空")
        return cleaned

    @field_validator("account", mode="before")
    @classmethod
    def validate_account(cls, value: object) -> str | None:
        """账户可选，例如现金、银行卡、支付宝。"""

        return _optional_ledger_text(value, LEDGER_ACCOUNT_MAX_LENGTH, "账户")

    @field_validator("note", mode="before")
    @classmethod
    def validate_note(cls, value: object) -> str | None:
        """备注可选。"""

        return _optional_ledger_text(value, LEDGER_NOTE_MAX_LENGTH, "备注")

    @field_validator("tags", mode="before")
    @classmethod
    def validate_tags(cls, value: object) -> list[str]:
        """规范化传来的标签。字段缺省时用模型默认值，不在这里决定更新是否保留旧标签。"""

        return normalize_ledger_tags(value)


class LedgerEntryCreate(LedgerEntryFields):
    """新记一笔。不传 tags 时记成没有标签。"""


class LedgerEntryUpdate(LedgerEntryFields):
    """整条替换，带上读取时的版本号。

    请求体没带 tags 时保留原标签；显式传入（包括空列表）才整体替换。
    """

    expected_version: int = Field(ge=1)


class LedgerEntryRead(BaseModel):
    """返回给客户端的一笔收支。"""

    model_config = ConfigDict(from_attributes=True)

    id: str
    kind: LedgerKind
    amount_cents: int
    currency: str
    occurred_on: date
    category: str
    account: str | None
    note: str | None
    tags: list[str]
    version: int
    created_at: datetime
    updated_at: datetime

    @field_serializer("created_at", "updated_at")
    def serialize_time(self, value: datetime) -> str:
        """统一输出 UTC。"""

        resolved = value if value.tzinfo is not None else value.replace(tzinfo=UTC)
        return resolved.astimezone(UTC).isoformat().replace("+00:00", "Z")


class LedgerQuickRead(LedgerEntryRead):
    """一句话记下的一笔，附带这次是用哪种方式识别的。"""

    parsed_by: LedgerParsedBy


class LedgerImageDraft(LedgerEntryCreate):
    """图片识别出的草稿，尚未写入；确认前客户端可以改。"""

    parsed_by: LedgerImageParsedBy


class LedgerCurrencyTotal(BaseModel):
    """某个币种当月的收入、支出和结余。"""

    currency: str
    income_cents: int
    expense_cents: int
    balance_cents: int
    entry_count: int


class LedgerDailyTotal(BaseModel):
    """某一天、某一币种的收入、支出和结余。"""

    date: date
    currency: str
    income_cents: int
    expense_cents: int
    balance_cents: int
    entry_count: int


class LedgerCategoryTotal(BaseModel):
    """某个币种、方向下一个分类的小计。"""

    currency: str
    kind: LedgerKind
    category: str
    amount_cents: int
    entry_count: int


class LedgerSummary(BaseModel):
    """月度汇总；不同币种分开统计，不做汇率折算。"""

    month: str
    totals: list[LedgerCurrencyTotal]
    categories: list[LedgerCategoryTotal]


class LedgerCategoryUsage(BaseModel):
    """用过的分类及次数，供客户端提示。"""

    kind: LedgerKind
    category: str
    entry_count: int


class LedgerTagUsage(BaseModel):
    """一个标签跨月份的使用情况和各币种收支。"""

    tag: str
    entry_count: int
    first_on: date
    last_on: date
    totals: list[LedgerCurrencyTotal]


LEDGER_QUICK_TEXT_MAX_LENGTH = 200


class LedgerQuickCreate(BaseModel):
    """一句话记一笔，如“今天早饭花了10元”。

    today 由客户端按用户本地时区给出，用来换算“今天”“昨天”。
    """

    text: str
    today: date

    @field_validator("text", mode="before")
    @classmethod
    def validate_text(cls, value: object) -> str:
        """去掉首尾空白后 1–200 字。"""

        if not isinstance(value, str) or not value.strip():
            raise ValueError("请输入一句话，如：今天早饭花了10元")
        cleaned = value.strip()
        if len(cleaned) > LEDGER_QUICK_TEXT_MAX_LENGTH:
            raise ValueError(f"一句话最多 {LEDGER_QUICK_TEXT_MAX_LENGTH} 个字")
        return cleaned

    @field_validator("today", mode="before")
    @classmethod
    def validate_today(cls, value: object) -> object:
        """与流水日期同样只接受 YYYY-MM-DD。"""

        return _ledger_date_input(value)

    @field_validator("today")
    @classmethod
    def validate_today_range(cls, value: date) -> date:
        """与流水日期同样的年份范围。"""

        return _ledger_date_in_range(value)


