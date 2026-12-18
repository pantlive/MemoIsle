"""车辆保养接口：档案与保养记录，明文保存，按账号隔离。"""

from __future__ import annotations

from datetime import UTC, date, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy.orm import Session

from app.dependencies import get_current_user_id, get_session
from app.schemas import (
    VEHICLE_MAX_DATE,
    VEHICLE_MIN_DATE,
    VehicleCreate,
    VehicleMaintenanceCreate,
    VehicleMaintenanceRead,
    VehicleRead,
    VehicleUpdate,
)
from app.vehicle_service import (
    VehicleLimitError,
    VehicleMaintenanceLimitError,
    VehicleMaintenanceNotFoundError,
    VehicleNotFoundError,
    VehicleVersionConflictError,
    add_maintenance,
    create_vehicle,
    delete_maintenance,
    delete_vehicle,
    latest_record,
    list_maintenance,
    list_vehicles,
    to_vehicle_read,
    update_vehicle,
)

router = APIRouter(prefix="/vehicles", tags=["vehicles"])
SessionDependency = Annotated[Session, Depends(get_session)]
UserDependency = Annotated[str, Depends(get_current_user_id)]
TodayQuery = Annotated[date | None, Query()]


def _not_found() -> HTTPException:
    return HTTPException(status_code=404, detail="这辆车不存在或已删除")


def _record_not_found() -> HTTPException:
    return HTTPException(status_code=404, detail="这条保养记录不存在或已删除")


def _resolve_today(today: date | None) -> date:
    resolved = today if today is not None else datetime.now(UTC).date()
    if not VEHICLE_MIN_DATE <= resolved <= VEHICLE_MAX_DATE:
        raise HTTPException(status_code=422, detail="日期超出可记录范围")
    return resolved


def _conflict(
    session: Session,
    user_id: str,
    error: VehicleVersionConflictError,
    today: date,
) -> HTTPException:
    current = to_vehicle_read(
        error.current,
        latest_record(session, user_id, error.current.id),
        today,
    )
    return HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail={
            "message": str(error),
            "code": "version_conflict",
            "current": current.model_dump(mode="json"),
        },
    )


@router.get("", response_model=list[VehicleRead])
def list_vehicles_route(
    session: SessionDependency,
    user_id: UserDependency,
    today: TodayQuery = None,
) -> list[VehicleRead]:
    """列出当前账号的车辆，并算出下次保养状态。"""

    return list_vehicles(session, user_id, _resolve_today(today))


@router.post("", response_model=VehicleRead, status_code=status.HTTP_201_CREATED)
def create_vehicle_route(
    payload: VehicleCreate,
    session: SessionDependency,
    user_id: UserDependency,
    today: TodayQuery = None,
) -> VehicleRead:
    """新建一辆车。"""

    try:
        return create_vehicle(session, user_id, payload, _resolve_today(today))
    except VehicleLimitError as error:
        raise HTTPException(status_code=400, detail="车辆数量已达上限") from error


@router.put("/{vehicle_id}", response_model=VehicleRead)
def update_vehicle_route(
    vehicle_id: UUID,
    payload: VehicleUpdate,
    session: SessionDependency,
    user_id: UserDependency,
    today: TodayQuery = None,
) -> VehicleRead:
    """带版本号修改车辆档案。"""

    resolved_today = _resolve_today(today)
    try:
        return update_vehicle(
            session, user_id, str(vehicle_id), payload, resolved_today
        )
    except VehicleNotFoundError as error:
        raise _not_found() from error
    except VehicleVersionConflictError as error:
        raise _conflict(session, user_id, error, resolved_today) from error


@router.delete("/{vehicle_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_vehicle_route(
    vehicle_id: UUID,
    session: SessionDependency,
    user_id: UserDependency,
    expected_version: Annotated[int, Query(ge=1)],
    today: TodayQuery = None,
) -> Response:
    """带版本号删除车辆及其保养记录。"""

    try:
        delete_vehicle(session, user_id, str(vehicle_id), expected_version)
    except VehicleNotFoundError as error:
        raise _not_found() from error
    except VehicleVersionConflictError as error:
        raise _conflict(session, user_id, error, _resolve_today(today)) from error
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/{vehicle_id}/maintenance", response_model=list[VehicleMaintenanceRead])
def list_maintenance_route(
    vehicle_id: UUID,
    session: SessionDependency,
    user_id: UserDependency,
) -> list[VehicleMaintenanceRead]:
    """列出一辆车的保养历史，最近的在前。"""

    try:
        records = list_maintenance(session, user_id, str(vehicle_id))
    except VehicleNotFoundError as error:
        raise _not_found() from error
    return [VehicleMaintenanceRead.model_validate(record) for record in records]


@router.post(
    "/{vehicle_id}/maintenance",
    response_model=VehicleMaintenanceRead,
    status_code=status.HTTP_201_CREATED,
)
def add_maintenance_route(
    vehicle_id: UUID,
    payload: VehicleMaintenanceCreate,
    session: SessionDependency,
    user_id: UserDependency,
    today: TodayQuery = None,
) -> VehicleMaintenanceRead:
    """新记一次保养。"""

    try:
        _vehicle, record = add_maintenance(
            session, user_id, str(vehicle_id), payload, _resolve_today(today)
        )
    except VehicleNotFoundError as error:
        raise _not_found() from error
    except VehicleMaintenanceLimitError as error:
        raise HTTPException(
            status_code=400, detail="这辆车的保养记录已达上限"
        ) from error
    except VehicleVersionConflictError as error:
        raise _conflict(session, user_id, error, _resolve_today(today)) from error
    return VehicleMaintenanceRead.model_validate(record)


@router.delete(
    "/{vehicle_id}/maintenance/{record_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
def delete_maintenance_route(
    vehicle_id: UUID,
    record_id: UUID,
    session: SessionDependency,
    user_id: UserDependency,
) -> Response:
    """删除一条保养记录。"""

    try:
        delete_maintenance(session, user_id, str(vehicle_id), str(record_id))
    except VehicleNotFoundError as error:
        raise _not_found() from error
    except VehicleMaintenanceNotFoundError as error:
        raise _record_not_found() from error
    return Response(status_code=status.HTTP_204_NO_CONTENT)
