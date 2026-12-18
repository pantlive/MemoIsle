"""车辆保养：车辆档案与保养记录。"""

from __future__ import annotations

from datetime import date, datetime

from sqlalchemy import (
    BigInteger,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base
from app.models.base import utc_now


class Vehicle(Base):
    """一辆车的保养档案。明文保存，不进密码库。

    版本号用于防止两端同时改名称、里程或间隔时互相覆盖。
    """

    __tablename__ = "vehicle"
    __table_args__ = (Index("ix_vehicle_user_id", "user_id"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), nullable=False)
    name: Mapped[str] = mapped_column(String(40), nullable=False)
    plate: Mapped[str | None] = mapped_column(String(20), nullable=True)
    current_mileage: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    mileage_updated_on: Mapped[date | None] = mapped_column(Date, nullable=True)
    interval_days: Mapped[int | None] = mapped_column(Integer, nullable=True)
    interval_km: Mapped[int | None] = mapped_column(Integer, nullable=True)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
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
    records: Mapped[list[VehicleMaintenance]] = relationship(
        back_populates="vehicle",
        cascade="all, delete-orphan",
        order_by="VehicleMaintenance.serviced_on.desc()",
    )


class VehicleMaintenance(Base):
    """一次保养记录。下次保养日期和里程可手工覆盖默认间隔。"""

    __tablename__ = "vehicle_maintenance"
    __table_args__ = (
        Index("ix_vehicle_maintenance_user_id", "user_id"),
        Index("ix_vehicle_maintenance_vehicle_id", "vehicle_id"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    vehicle_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("vehicle.id", ondelete="CASCADE"),
        nullable=False,
    )
    user_id: Mapped[str] = mapped_column(String(36), nullable=False)
    serviced_on: Mapped[date] = mapped_column(Date, nullable=False)
    mileage: Mapped[int] = mapped_column(Integer, nullable=False)
    items: Mapped[str] = mapped_column(String(200), nullable=False)
    cost_cents: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    note: Mapped[str | None] = mapped_column(String(500), nullable=True)
    next_due_on: Mapped[date | None] = mapped_column(Date, nullable=True)
    next_due_mileage: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
    )
    vehicle: Mapped[Vehicle] = relationship(back_populates="records")
