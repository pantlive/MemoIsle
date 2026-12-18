"""车辆保养：档案与保养记录的增删改查，按账号隔离。"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta
from uuid import uuid4

from sqlalchemy import func, insert, literal, select
from sqlalchemy.orm import Session
from sqlalchemy.orm.exc import StaleDataError

from app.database import commit_with_retry
from app.models import User, Vehicle, VehicleMaintenance, utc_now
from app.schemas import (
    DueStatus,
    VehicleCreate,
    VehicleMaintenanceCreate,
    VehicleRead,
    VehicleUpdate,
)

MAX_VEHICLES = 50
MAX_MAINTENANCE_RECORDS = 500
SOON_DAYS = 14
SOON_KM = 500
_STATUS_ORDER = {"overdue": 0, "soon": 1, "ok": 2, "unknown": 3}


class VehicleNotFoundError(LookupError):
    """车辆不存在或不属于当前账号。"""


class VehicleMaintenanceNotFoundError(LookupError):
    """保养记录不存在或不属于当前账号。"""


class VehicleLimitError(RuntimeError):
    """车辆数量超出上限。"""


class VehicleMaintenanceLimitError(RuntimeError):
    """单车保养记录超出上限。"""


class VehicleVersionConflictError(RuntimeError):
    """版本号已过期，附带服务端当前内容。"""

    def __init__(self, current: Vehicle) -> None:
        super().__init__("这辆车已在其他设备修改，请刷新后重试")
        self.current = current


@dataclass(frozen=True)
class DueInfo:
    """下次保养的日期、里程和到期状态。"""

    next_due_on: date | None
    next_due_mileage: int | None
    due_status: DueStatus
    days_left: int | None
    km_left: int | None


def compute_due(
    vehicle: Vehicle,
    latest_record: VehicleMaintenance | None,
    today: date,
) -> DueInfo:
    """用最近一次保养和车辆间隔算出下次保养。

    记录里的 next_due_* 优先；没有就用保养日 + interval_days、保养里程 +
    interval_km。日期或里程任一项已过是 overdue；剩 14 天或 500 公里以内是 soon。
    """

    next_due_on: date | None = None
    next_due_mileage: int | None = None
    if latest_record is not None:
        if latest_record.next_due_on is not None:
            next_due_on = latest_record.next_due_on
        elif vehicle.interval_days is not None:
            next_due_on = latest_record.serviced_on + timedelta(
                days=vehicle.interval_days
            )
        if latest_record.next_due_mileage is not None:
            next_due_mileage = latest_record.next_due_mileage
        elif vehicle.interval_km is not None:
            next_due_mileage = latest_record.mileage + vehicle.interval_km

    days_left = (next_due_on - today).days if next_due_on is not None else None
    km_left = (
        next_due_mileage - vehicle.current_mileage
        if next_due_mileage is not None
        else None
    )
    if days_left is None and km_left is None:
        status: DueStatus = "unknown"
    elif (days_left is not None and days_left < 0) or (
        km_left is not None and km_left < 0
    ):
        status = "overdue"
    elif (days_left is not None and days_left <= SOON_DAYS) or (
        km_left is not None and km_left <= SOON_KM
    ):
        status = "soon"
    else:
        status = "ok"
    return DueInfo(
        next_due_on=next_due_on,
        next_due_mileage=next_due_mileage,
        due_status=status,
        days_left=days_left,
        km_left=km_left,
    )


def to_vehicle_read(
    vehicle: Vehicle,
    latest_record: VehicleMaintenance | None,
    today: date,
) -> VehicleRead:
    """把车辆和最近保养合成接口返回值。"""

    due = compute_due(vehicle, latest_record, today)
    return VehicleRead(
        id=vehicle.id,
        name=vehicle.name,
        plate=vehicle.plate,
        current_mileage=vehicle.current_mileage,
        mileage_updated_on=vehicle.mileage_updated_on,
        interval_days=vehicle.interval_days,
        interval_km=vehicle.interval_km,
        version=vehicle.version,
        created_at=vehicle.created_at,
        updated_at=vehicle.updated_at,
        next_due_on=due.next_due_on,
        next_due_mileage=due.next_due_mileage,
        due_status=due.due_status,
        days_left=due.days_left,
        km_left=due.km_left,
    )


def list_vehicles(session: Session, user_id: str, today: date) -> list[VehicleRead]:
    """列出当前账号的车辆，超期和临近的排在前面。"""

    vehicles = list(
        session.scalars(
            select(Vehicle)
            .where(Vehicle.user_id == user_id)
            .order_by(Vehicle.name.asc(), Vehicle.id.asc())
        )
    )
    latest = _latest_by_vehicle(session, user_id, [item.id for item in vehicles])
    reads = [
        to_vehicle_read(item, latest.get(item.id), today) for item in vehicles
    ]
    reads.sort(
        key=lambda item: (
            _STATUS_ORDER[item.due_status],
            item.next_due_on or date.max,
            item.name,
            item.id,
        )
    )
    return reads


def create_vehicle(
    session: Session,
    user_id: str,
    payload: VehicleCreate,
    today: date,
) -> VehicleRead:
    """新建一辆车；超过数量上限时拒绝。"""

    session.execute(select(User.id).where(User.id == user_id).with_for_update())
    count = (
        select(func.count())
        .select_from(Vehicle)
        .where(Vehicle.user_id == user_id)
        .scalar_subquery()
    )
    vehicle_id = str(uuid4())
    now = utc_now()
    fields = dict(
        id=vehicle_id,
        user_id=user_id,
        version=1,
        mileage_updated_on=today,
        created_at=now,
        updated_at=now,
        **payload.model_dump(),
    )
    result = session.execute(
        insert(Vehicle).from_select(
            list(fields),
            select(*(literal(value) for value in fields.values())).where(
                count < MAX_VEHICLES
            ),
        )
    )
    if result.rowcount == 0:
        session.rollback()
        raise VehicleLimitError
    commit_with_retry(session)
    return to_vehicle_read(_get_vehicle(session, user_id, vehicle_id), None, today)


def update_vehicle(
    session: Session,
    user_id: str,
    vehicle_id: str,
    payload: VehicleUpdate,
    today: date,
) -> VehicleRead:
    """按版本号改名称、车牌、当前里程和保养间隔。"""

    vehicle = _get_vehicle(session, user_id, vehicle_id)
    if vehicle.version != payload.expected_version:
        raise VehicleVersionConflictError(vehicle)
    previous_mileage = vehicle.current_mileage
    for field, value in payload.model_dump(exclude={"expected_version"}).items():
        setattr(vehicle, field, value)
    if vehicle.current_mileage != previous_mileage:
        vehicle.mileage_updated_on = today
    vehicle.version += 1
    try:
        commit_with_retry(session)
    except StaleDataError as error:
        session.rollback()
        raise VehicleVersionConflictError(
            _get_vehicle(session, user_id, vehicle_id)
        ) from error
    session.refresh(vehicle)
    return to_vehicle_read(
        vehicle, latest_record(session, user_id, vehicle_id), today
    )


def delete_vehicle(
    session: Session,
    user_id: str,
    vehicle_id: str,
    expected_version: int,
) -> None:
    """按版本号删除车辆及其保养记录。"""

    vehicle = _get_vehicle(session, user_id, vehicle_id)
    if vehicle.version != expected_version:
        raise VehicleVersionConflictError(vehicle)
    session.delete(vehicle)
    try:
        commit_with_retry(session)
    except StaleDataError as error:
        session.rollback()
        raise VehicleVersionConflictError(
            _get_vehicle(session, user_id, vehicle_id)
        ) from error


def list_maintenance(
    session: Session,
    user_id: str,
    vehicle_id: str,
) -> list[VehicleMaintenance]:
    """列出一辆车的保养记录，最近的在前。"""

    _get_vehicle(session, user_id, vehicle_id)
    return list(
        session.scalars(
            select(VehicleMaintenance)
            .where(
                VehicleMaintenance.user_id == user_id,
                VehicleMaintenance.vehicle_id == vehicle_id,
            )
            .order_by(
                VehicleMaintenance.serviced_on.desc(),
                VehicleMaintenance.created_at.desc(),
                VehicleMaintenance.id.desc(),
            )
        )
    )


def add_maintenance(
    session: Session,
    user_id: str,
    vehicle_id: str,
    payload: VehicleMaintenanceCreate,
    today: date,
) -> tuple[VehicleRead, VehicleMaintenance]:
    """新记一次保养。里程高于当前表显时同步更新。"""

    vehicle = _get_vehicle(session, user_id, vehicle_id)
    session.execute(
        select(Vehicle.id)
        .where(Vehicle.id == vehicle.id, Vehicle.user_id == user_id)
        .with_for_update()
    )
    count = (
        select(func.count())
        .select_from(VehicleMaintenance)
        .where(VehicleMaintenance.vehicle_id == vehicle.id)
        .scalar_subquery()
    )
    record_id = str(uuid4())
    now = utc_now()
    fields = dict(
        id=record_id,
        vehicle_id=vehicle.id,
        user_id=user_id,
        created_at=now,
        **payload.model_dump(),
    )
    result = session.execute(
        insert(VehicleMaintenance).from_select(
            list(fields),
            select(*(literal(value) for value in fields.values())).where(
                count < MAX_MAINTENANCE_RECORDS
            ),
        )
    )
    if result.rowcount == 0:
        session.rollback()
        raise VehicleMaintenanceLimitError
    if payload.mileage > vehicle.current_mileage:
        vehicle.current_mileage = payload.mileage
        vehicle.mileage_updated_on = payload.serviced_on
        vehicle.version += 1
    try:
        commit_with_retry(session)
    except StaleDataError as error:
        session.rollback()
        raise VehicleVersionConflictError(
            _get_vehicle(session, user_id, vehicle_id)
        ) from error
    session.refresh(vehicle)
    record = session.get(VehicleMaintenance, record_id)
    if record is None:
        raise VehicleMaintenanceNotFoundError
    return (
        to_vehicle_read(vehicle, latest_record(session, user_id, vehicle_id), today),
        record,
    )


def delete_maintenance(
    session: Session,
    user_id: str,
    vehicle_id: str,
    record_id: str,
) -> None:
    """删除一条保养记录。不改当前里程。"""

    _get_vehicle(session, user_id, vehicle_id)
    record = session.scalar(
        select(VehicleMaintenance).where(
            VehicleMaintenance.id == record_id,
            VehicleMaintenance.vehicle_id == vehicle_id,
            VehicleMaintenance.user_id == user_id,
        )
    )
    if record is None:
        raise VehicleMaintenanceNotFoundError
    session.delete(record)
    commit_with_retry(session)


def latest_record(
    session: Session, user_id: str, vehicle_id: str
) -> VehicleMaintenance | None:
    """最近一次保养：先看保养日期，同一天再看写入时间。"""

    return session.scalar(
        select(VehicleMaintenance)
        .where(
            VehicleMaintenance.user_id == user_id,
            VehicleMaintenance.vehicle_id == vehicle_id,
        )
        .order_by(
            VehicleMaintenance.serviced_on.desc(),
            VehicleMaintenance.created_at.desc(),
            VehicleMaintenance.id.desc(),
        )
        .limit(1)
    )


def _latest_by_vehicle(
    session: Session, user_id: str, vehicle_ids: list[str]
) -> dict[str, VehicleMaintenance]:
    if not vehicle_ids:
        return {}
    records = session.scalars(
        select(VehicleMaintenance)
        .where(
            VehicleMaintenance.user_id == user_id,
            VehicleMaintenance.vehicle_id.in_(vehicle_ids),
        )
        .order_by(
            VehicleMaintenance.serviced_on.desc(),
            VehicleMaintenance.created_at.desc(),
            VehicleMaintenance.id.desc(),
        )
    )
    latest: dict[str, VehicleMaintenance] = {}
    for record in records:
        if record.vehicle_id not in latest:
            latest[record.vehicle_id] = record
    return latest


def _get_vehicle(session: Session, user_id: str, vehicle_id: str) -> Vehicle:
    vehicle = session.scalar(
        select(Vehicle).where(Vehicle.id == vehicle_id, Vehicle.user_id == user_id)
    )
    if vehicle is None:
        raise VehicleNotFoundError
    return vehicle
