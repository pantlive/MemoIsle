"""车辆保养：增删改查、账号隔离、版本冲突、到期计算和里程同步。"""

from __future__ import annotations

from dataclasses import replace
from datetime import date
from uuid import uuid4

from app.auth_service import create_dev_session
from app.models import Vehicle, VehicleMaintenance
from app.vehicle_service import compute_due
from fastapi.testclient import TestClient

BASE = "/api/v1/vehicles"
TODAY = "2026-06-01"


def vehicle(**overrides: object) -> dict[str, object]:
    payload: dict[str, object] = {
        "name": "家用车",
        "plate": "京A12345",
        "current_mileage": 12_000,
        "interval_days": 180,
        "interval_km": 5_000,
    }
    payload.update(overrides)
    return payload


def maintenance(**overrides: object) -> dict[str, object]:
    payload: dict[str, object] = {
        "serviced_on": "2026-01-01",
        "mileage": 10_000,
        "items": "机油、机滤",
        "cost_cents": 45_000,
        "note": "4S 店",
    }
    payload.update(overrides)
    return payload


def create_vehicle(client: TestClient, **overrides: object) -> dict[str, object]:
    response = client.post(BASE, params={"today": TODAY}, json=vehicle(**overrides))
    assert response.status_code == 201, response.text
    body: dict[str, object] = response.json()
    return body


def add_record(
    client: TestClient, vehicle_id: str, **overrides: object
) -> dict[str, object]:
    response = client.post(
        f"{BASE}/{vehicle_id}/maintenance",
        params={"today": TODAY},
        json=maintenance(**overrides),
    )
    assert response.status_code == 201, response.text
    body: dict[str, object] = response.json()
    return body


def other_account_headers(client: TestClient) -> dict[str, str]:
    """新建另一个账号并关闭开发模式回退，之后不带令牌的请求会被拒绝。"""

    settings = client.app.state.settings
    with client.app.state.database.session_factory() as session:
        token = create_dev_session(
            session, replace(settings, local_user_id=str(uuid4()))
        ).token
    client.app.state.settings = replace(settings, auth_dev_mode=False)
    return {"Authorization": f"Bearer {token}"}


def test_vehicle_crud_and_computed_due(client: TestClient) -> None:
    """新建、列出、修改、删除，并带上算出的下次保养。"""

    created = create_vehicle(client, name="  家用车  ", plate="  ", current_mileage=0)
    assert created["name"] == "家用车"
    assert created["plate"] is None
    assert created["current_mileage"] == 0
    assert created["version"] == 1
    assert created["due_status"] == "unknown"
    assert created["next_due_on"] is None
    assert created["created_at"].endswith("Z")

    listed = client.get(BASE, params={"today": TODAY}).json()
    assert [row["id"] for row in listed] == [created["id"]]

    updated = client.put(
        f"{BASE}/{created['id']}",
        params={"today": TODAY},
        json=vehicle(name="通勤车", expected_version=1),
    )
    assert updated.status_code == 200, updated.text
    body = updated.json()
    assert body["version"] == 2
    assert body["name"] == "通勤车"
    assert body["mileage_updated_on"] == TODAY

    record = add_record(client, created["id"])
    assert record["items"] == "机油、机滤"
    assert record["serviced_on"] == "2026-01-01"
    assert record["created_at"].endswith("Z")

    after = client.get(BASE, params={"today": TODAY}).json()[0]
    assert after["next_due_on"] == "2026-06-30"
    assert after["next_due_mileage"] == 15_000
    assert after["due_status"] == "ok"
    assert after["days_left"] == 29
    assert after["km_left"] == 3_000
    assert after["current_mileage"] == 12_000

    history = client.get(f"{BASE}/{created['id']}/maintenance").json()
    assert [row["id"] for row in history] == [record["id"]]

    removed_record = client.delete(
        f"{BASE}/{created['id']}/maintenance/{record['id']}"
    )
    assert removed_record.status_code == 204
    assert client.get(f"{BASE}/{created['id']}/maintenance").json() == []

    removed = client.delete(
        f"{BASE}/{created['id']}", params={"expected_version": after["version"]}
    )
    assert removed.status_code == 204
    assert client.get(BASE, params={"today": TODAY}).json() == []
    assert (
        client.delete(
            f"{BASE}/{created['id']}",
            params={"expected_version": after["version"]},
        ).status_code
        == 404
    )


def test_version_conflict_returns_current_vehicle(client: TestClient) -> None:
    created = create_vehicle(client)
    saved = client.put(
        f"{BASE}/{created['id']}",
        params={"today": TODAY},
        json=vehicle(name="改过的名字", expected_version=1),
    )
    assert saved.status_code == 200, saved.text

    stale = client.put(
        f"{BASE}/{created['id']}",
        params={"today": TODAY},
        json=vehicle(name="更旧的名字", expected_version=1),
    )
    assert stale.status_code == 409
    detail = stale.json()["detail"]
    assert detail["code"] == "version_conflict"
    assert detail["current"]["version"] == 2
    assert detail["current"]["name"] == "改过的名字"

    stale_delete = client.delete(
        f"{BASE}/{created['id']}", params={"expected_version": 1}
    )
    assert stale_delete.status_code == 409
    assert stale_delete.json()["detail"]["current"]["version"] == 2


def test_other_user_cannot_see_or_change_vehicles(client: TestClient) -> None:
    created = create_vehicle(client)
    record = add_record(client, created["id"])
    headers = other_account_headers(client)

    assert client.get(BASE, headers=headers).json() == []
    assert (
        client.get(f"{BASE}/{created['id']}/maintenance", headers=headers).status_code
        == 404
    )
    assert (
        client.put(
            f"{BASE}/{created['id']}",
            headers=headers,
            json=vehicle(expected_version=1),
        ).status_code
        == 404
    )
    assert (
        client.post(
            f"{BASE}/{created['id']}/maintenance",
            headers=headers,
            json=maintenance(),
        ).status_code
        == 404
    )
    assert (
        client.delete(
            f"{BASE}/{created['id']}/maintenance/{record['id']}",
            headers=headers,
        ).status_code
        == 404
    )
    assert (
        client.delete(
            f"{BASE}/{created['id']}",
            headers=headers,
            params={"expected_version": 1},
        ).status_code
        == 404
    )


def test_negative_mileage_rejected(client: TestClient) -> None:
    created = create_vehicle(client)
    response = client.post(
        f"{BASE}/{created['id']}/maintenance",
        json=maintenance(mileage=-1),
    )
    assert response.status_code == 422
    assert (
        client.post(BASE, json=vehicle(current_mileage=-8)).status_code == 422
    )


def test_maintenance_updates_current_mileage_when_higher(client: TestClient) -> None:
    created = create_vehicle(client, current_mileage=10_000)
    add_record(client, created["id"], mileage=12_500)
    after = client.get(BASE, params={"today": TODAY}).json()[0]
    assert after["current_mileage"] == 12_500
    assert after["mileage_updated_on"] == "2026-01-01"
    assert after["version"] == 2

    add_record(
        client,
        created["id"],
        serviced_on="2025-12-01",
        mileage=11_000,
        items="旧记录补登",
    )
    later = client.get(BASE, params={"today": TODAY}).json()[0]
    assert later["current_mileage"] == 12_500
    assert later["mileage_updated_on"] == "2026-01-01"


def test_compute_due_date_only() -> None:
    vehicle = Vehicle(
        id="v",
        user_id="u",
        name="车",
        current_mileage=8_000,
        interval_days=30,
        interval_km=None,
        version=1,
    )
    record = VehicleMaintenance(
        id="r",
        vehicle_id="v",
        user_id="u",
        serviced_on=date(2026, 1, 1),
        mileage=8_000,
        items="机油",
        next_due_on=None,
        next_due_mileage=None,
    )
    due = compute_due(vehicle, record, date(2026, 1, 20))
    assert due.next_due_on == date(2026, 1, 31)
    assert due.next_due_mileage is None
    assert due.days_left == 11
    assert due.km_left is None
    assert due.due_status == "soon"


def test_compute_due_mileage_only() -> None:
    vehicle = Vehicle(
        id="v",
        user_id="u",
        name="车",
        current_mileage=14_500,
        interval_days=None,
        interval_km=5_000,
        version=1,
    )
    record = VehicleMaintenance(
        id="r",
        vehicle_id="v",
        user_id="u",
        serviced_on=date(2026, 1, 1),
        mileage=10_000,
        items="机油",
        next_due_on=None,
        next_due_mileage=None,
    )
    due = compute_due(vehicle, record, date(2026, 6, 1))
    assert due.next_due_on is None
    assert due.next_due_mileage == 15_000
    assert due.days_left is None
    assert due.km_left == 500
    assert due.due_status == "soon"


def test_compute_due_both_intervals() -> None:
    vehicle = Vehicle(
        id="v",
        user_id="u",
        name="车",
        current_mileage=11_000,
        interval_days=180,
        interval_km=5_000,
        version=1,
    )
    record = VehicleMaintenance(
        id="r",
        vehicle_id="v",
        user_id="u",
        serviced_on=date(2026, 1, 1),
        mileage=10_000,
        items="机油",
        next_due_on=None,
        next_due_mileage=None,
    )
    due = compute_due(vehicle, record, date(2026, 3, 1))
    assert due.next_due_on == date(2026, 6, 30)
    assert due.next_due_mileage == 15_000
    assert due.days_left == 121
    assert due.km_left == 4_000
    assert due.due_status == "ok"


def test_compute_due_manual_override() -> None:
    vehicle = Vehicle(
        id="v",
        user_id="u",
        name="车",
        current_mileage=12_000,
        interval_days=180,
        interval_km=5_000,
        version=1,
    )
    record = VehicleMaintenance(
        id="r",
        vehicle_id="v",
        user_id="u",
        serviced_on=date(2026, 1, 1),
        mileage=10_000,
        items="机油",
        next_due_on=date(2026, 8, 1),
        next_due_mileage=20_000,
    )
    due = compute_due(vehicle, record, date(2026, 6, 1))
    assert due.next_due_on == date(2026, 8, 1)
    assert due.next_due_mileage == 20_000
    assert due.days_left == 61
    assert due.km_left == 8_000
    assert due.due_status == "ok"


def test_compute_due_partial_override_keeps_other_interval() -> None:
    vehicle = Vehicle(
        id="v",
        user_id="u",
        name="车",
        current_mileage=12_000,
        interval_days=180,
        interval_km=5_000,
        version=1,
    )
    record = VehicleMaintenance(
        id="r",
        vehicle_id="v",
        user_id="u",
        serviced_on=date(2026, 1, 1),
        mileage=10_000,
        items="机油",
        next_due_on=date(2026, 9, 1),
        next_due_mileage=None,
    )
    due = compute_due(vehicle, record, date(2026, 6, 1))
    assert due.next_due_on == date(2026, 9, 1)
    assert due.next_due_mileage == 15_000
    assert due.km_left == 3_000
    assert due.due_status == "ok"


def test_compute_due_overdue_when_either_exceeded() -> None:
    vehicle = Vehicle(
        id="v",
        user_id="u",
        name="车",
        current_mileage=16_000,
        interval_days=180,
        interval_km=5_000,
        version=1,
    )
    record = VehicleMaintenance(
        id="r",
        vehicle_id="v",
        user_id="u",
        serviced_on=date(2026, 1, 1),
        mileage=10_000,
        items="机油",
        next_due_on=None,
        next_due_mileage=None,
    )
    by_km = compute_due(vehicle, record, date(2026, 3, 1))
    assert by_km.km_left == -1_000
    assert by_km.days_left == 121
    assert by_km.due_status == "overdue"

    vehicle.current_mileage = 11_000
    by_date = compute_due(vehicle, record, date(2026, 7, 15))
    assert by_date.days_left == -15
    assert by_date.km_left == 4_000
    assert by_date.due_status == "overdue"


def test_compute_due_soon_and_unknown() -> None:
    vehicle = Vehicle(
        id="v",
        user_id="u",
        name="车",
        current_mileage=10_000,
        interval_days=180,
        interval_km=5_000,
        version=1,
    )
    assert compute_due(vehicle, None, date(2026, 6, 1)).due_status == "unknown"

    record = VehicleMaintenance(
        id="r",
        vehicle_id="v",
        user_id="u",
        serviced_on=date(2026, 1, 1),
        mileage=10_000,
        items="机油",
        next_due_on=None,
        next_due_mileage=None,
    )
    soon_date = compute_due(vehicle, record, date(2026, 6, 16))
    assert soon_date.days_left == 14
    assert soon_date.due_status == "soon"

    vehicle.current_mileage = 14_500
    soon_km = compute_due(vehicle, record, date(2026, 3, 1))
    assert soon_km.km_left == 500
    assert soon_km.due_status == "soon"


def test_compute_due_exact_due_day_is_soon_not_overdue() -> None:
    vehicle = Vehicle(
        id="v",
        user_id="u",
        name="车",
        current_mileage=15_000,
        interval_days=180,
        interval_km=5_000,
        version=1,
    )
    record = VehicleMaintenance(
        id="r",
        vehicle_id="v",
        user_id="u",
        serviced_on=date(2026, 1, 1),
        mileage=10_000,
        items="机油",
        next_due_on=None,
        next_due_mileage=None,
    )
    due = compute_due(vehicle, record, date(2026, 6, 30))
    assert due.days_left == 0
    assert due.km_left == 0
    assert due.due_status == "soon"
