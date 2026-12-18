"""车辆保养相关模型。"""

from __future__ import annotations

import re
from datetime import UTC, date, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_serializer, field_validator

DueStatus = Literal["ok", "soon", "overdue", "unknown"]
VEHICLE_NAME_MAX_LENGTH = 40
VEHICLE_PLATE_MAX_LENGTH = 20
VEHICLE_ITEMS_MAX_LENGTH = 200
VEHICLE_NOTE_MAX_LENGTH = 500
VEHICLE_MAX_MILEAGE = 10_000_000
VEHICLE_MAX_INTERVAL_DAYS = 3_650
VEHICLE_MAX_INTERVAL_KM = 1_000_000
VEHICLE_MAX_COST_CENTS = 100_000_000_000
VEHICLE_MIN_DATE = date(1900, 1, 1)
VEHICLE_MAX_DATE = date(2100, 12, 31)
_DATE_PATTERN = re.compile(r"\d{4}-\d{2}-\d{2}")


def _vehicle_date_input(value: object) -> object:
    """只接受 YYYY-MM-DD，不把时间戳或带时间的字符串猜成日期。"""

    if isinstance(value, date) and not isinstance(value, datetime):
        return value
    if not isinstance(value, str) or not _DATE_PATTERN.fullmatch(value):
        raise ValueError("日期格式应为 YYYY-MM-DD")
    return value


def _vehicle_date_in_range(value: date) -> date:
    if not VEHICLE_MIN_DATE <= value <= VEHICLE_MAX_DATE:
        raise ValueError("日期超出可记录范围")
    return value


def _required_text(value: object, limit: int, name: str) -> str:
    if value is None or not isinstance(value, str):
        raise ValueError(f"{name}必须是文本")
    cleaned = value.strip()
    if not cleaned:
        raise ValueError(f"{name}不能为空")
    if len(cleaned) > limit:
        raise ValueError(f"{name}最多 {limit} 个字")
    return cleaned


def _optional_text(value: object, limit: int, name: str) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError(f"{name}必须是文本")
    cleaned = value.strip()
    if not cleaned:
        return None
    if len(cleaned) > limit:
        raise ValueError(f"{name}最多 {limit} 个字")
    return cleaned


def _optional_positive_int(value: object, name: str, maximum: int) -> int | None:
    if value is None or value == "":
        return None
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"{name}必须是整数")
    if value < 1:
        raise ValueError(f"{name}必须大于 0")
    if value > maximum:
        raise ValueError(f"{name}超出可记录范围")
    return value


def _required_mileage(value: object) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError("里程必须是整数")
    if value < 0:
        raise ValueError("里程不能为负数")
    if value > VEHICLE_MAX_MILEAGE:
        raise ValueError("里程超出可记录范围")
    return value


class VehicleFields(BaseModel):
    """车辆档案的可编辑字段。"""

    name: str
    plate: str | None = None
    current_mileage: int = 0
    interval_days: int | None = None
    interval_km: int | None = None

    @field_validator("name", mode="before")
    @classmethod
    def validate_name(cls, value: object) -> str:
        """名称去掉首尾空白后不能为空。"""

        return _required_text(value, VEHICLE_NAME_MAX_LENGTH, "名称")

    @field_validator("plate", mode="before")
    @classmethod
    def validate_plate(cls, value: object) -> str | None:
        """车牌可选。"""

        return _optional_text(value, VEHICLE_PLATE_MAX_LENGTH, "车牌")

    @field_validator("current_mileage", mode="before")
    @classmethod
    def validate_mileage(cls, value: object) -> int:
        """当前里程不能为负数。"""

        if value is None or value == "":
            return 0
        return _required_mileage(value)

    @field_validator("interval_days", mode="before")
    @classmethod
    def validate_interval_days(cls, value: object) -> int | None:
        """保养间隔天数可选，填了必须大于 0。"""

        return _optional_positive_int(
            value, "保养间隔天数", VEHICLE_MAX_INTERVAL_DAYS
        )

    @field_validator("interval_km", mode="before")
    @classmethod
    def validate_interval_km(cls, value: object) -> int | None:
        """保养间隔里程可选，填了必须大于 0。"""

        return _optional_positive_int(
            value, "保养间隔里程", VEHICLE_MAX_INTERVAL_KM
        )


class VehicleCreate(VehicleFields):
    """新建一辆车。"""


class VehicleUpdate(VehicleFields):
    """整份替换档案，带上读取时的版本号。"""

    expected_version: int = Field(ge=1)


class VehicleRead(BaseModel):
    """返回给客户端的车辆，附带下次保养计算结果。"""

    model_config = ConfigDict(from_attributes=True)

    id: str
    name: str
    plate: str | None
    current_mileage: int
    mileage_updated_on: date | None
    interval_days: int | None
    interval_km: int | None
    version: int
    created_at: datetime
    updated_at: datetime
    next_due_on: date | None
    next_due_mileage: int | None
    due_status: DueStatus
    days_left: int | None
    km_left: int | None

    @field_serializer("created_at", "updated_at")
    def serialize_time(self, value: datetime) -> str:
        """统一输出 UTC。"""

        resolved = value if value.tzinfo is not None else value.replace(tzinfo=UTC)
        return resolved.astimezone(UTC).isoformat().replace("+00:00", "Z")


class VehicleMaintenanceCreate(BaseModel):
    """新记一次保养。下次保养日期和里程可手工覆盖。"""

    serviced_on: date
    mileage: int
    items: str
    cost_cents: int | None = None
    note: str | None = None
    next_due_on: date | None = None
    next_due_mileage: int | None = None

    @field_validator("serviced_on", mode="before")
    @classmethod
    def validate_serviced_on_input(cls, value: object) -> object:
        return _vehicle_date_input(value)

    @field_validator("next_due_on", mode="before")
    @classmethod
    def validate_next_due_on_input(cls, value: object) -> object:
        """选填的下次保养日期空着就算没有。"""

        if value is None or value == "":
            return None
        return _vehicle_date_input(value)

    @field_validator("serviced_on")
    @classmethod
    def validate_serviced_on(cls, value: date) -> date:
        return _vehicle_date_in_range(value)

    @field_validator("next_due_on")
    @classmethod
    def validate_next_due_on(cls, value: date | None) -> date | None:
        if value is None:
            return None
        return _vehicle_date_in_range(value)

    @field_validator("mileage", mode="before")
    @classmethod
    def validate_mileage(cls, value: object) -> int:
        return _required_mileage(value)

    @field_validator("next_due_mileage", mode="before")
    @classmethod
    def validate_next_due_mileage(cls, value: object) -> int | None:
        if value is None or value == "":
            return None
        return _required_mileage(value)

    @field_validator("items", mode="before")
    @classmethod
    def validate_items(cls, value: object) -> str:
        return _required_text(value, VEHICLE_ITEMS_MAX_LENGTH, "保养项目")

    @field_validator("note", mode="before")
    @classmethod
    def validate_note(cls, value: object) -> str | None:
        return _optional_text(value, VEHICLE_NOTE_MAX_LENGTH, "备注")

    @field_validator("cost_cents", mode="before")
    @classmethod
    def validate_cost(cls, value: object) -> int | None:
        if value is None or value == "":
            return None
        if isinstance(value, bool) or not isinstance(value, int):
            raise ValueError("费用必须是整数")
        if value < 0:
            raise ValueError("费用不能为负数")
        if value > VEHICLE_MAX_COST_CENTS:
            raise ValueError("费用超出可记录范围")
        return value


class VehicleMaintenanceRead(BaseModel):
    """返回给客户端的一次保养记录。"""

    model_config = ConfigDict(from_attributes=True)

    id: str
    vehicle_id: str
    serviced_on: date
    mileage: int
    items: str
    cost_cents: int | None
    note: str | None
    next_due_on: date | None
    next_due_mileage: int | None
    created_at: datetime

    @field_serializer("created_at")
    def serialize_time(self, value: datetime) -> str:
        """统一输出 UTC。"""

        resolved = value if value.tzinfo is not None else value.replace(tzinfo=UTC)
        return resolved.astimezone(UTC).isoformat().replace("+00:00", "Z")
