"""管理员备份状态：权限、状态内容不泄露路径与密钥、定期备份与恢复演练。"""

from __future__ import annotations

import dataclasses
import json
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from app.backup_schedule_service import (
    backup_alerts,
    backup_due,
    backup_status,
    drill_due,
    read_status,
    run_backup,
    run_restore_drill,
    run_scheduled_tasks,
    sanitize_error,
)
from app.backup_service import BackupError
from app.config import Settings, parse_email_list
from app.database import Database
from app.main import create_app
from app.models import User
from fastapi.testclient import TestClient

USER_ID = "00000000-0000-0000-0000-000000000001"
ADMIN_EMAIL = "admin@example.com"
KEY_CONTENT = "super-secret-auth-key-content"


def make_settings(root: Path, **overrides: object) -> Settings:
    base = Settings(
        database_url=f"sqlite+pysqlite:///{root / 'memoisle.db'}",
        cors_origins=("http://localhost:5173",),
        local_user_id=USER_ID,
        auth_dev_mode=True,
        auth_token_secret="test-auth-token-secret",
        audio_directory=root / "audio",
        image_directory=root / "images",
        forget_directory=root / "forget",
        resource_enrichment_enabled=False,
        resource_health_monitor_enabled=False,
        word_dictionary_enabled=False,
        backup_directory=root / "backups",
        backup_interval_hours=24,
        backup_keep=2,
    )
    return dataclasses.replace(base, **overrides)


def build_client(settings: Settings, email: str | None) -> Iterator[TestClient]:
    database = Database(settings.database_url)
    app = create_app(settings=settings, database=database)
    with TestClient(app) as client:
        with database.session_factory() as session:
            session.add(User(id=USER_ID, email=email, display_name="u"))
            session.commit()
        Path(settings.database_url.split("///", 1)[1]).parent.joinpath(
            ".memoisle-auth.key",
        ).write_text(KEY_CONTENT, encoding="utf-8")
        yield client


@pytest.fixture
def admin_client(tmp_path: Path) -> Iterator[tuple[TestClient, Settings]]:
    # 关闭服务端定期备份，避免启动时自动备份干扰断言。
    settings = make_settings(
        tmp_path,
        admin_emails=(ADMIN_EMAIL,),
        backup_interval_hours=0,
    )
    for client in build_client(settings, ADMIN_EMAIL.upper()):
        yield client, settings


def test_parse_email_list_normalizes() -> None:
    assert parse_email_list(" A@Example.com, ,b@example.com,a@example.com,x") == (
        "a@example.com",
        "b@example.com",
    )


def test_admin_endpoints_forbidden_when_whitelist_empty(tmp_path: Path) -> None:
    settings = make_settings(tmp_path)
    for client in build_client(settings, ADMIN_EMAIL):
        assert client.get("/api/v1/admin/me").json() == {"is_admin": False}
        for method, path in (
            ("get", "/api/v1/admin/backup/status"),
            ("post", "/api/v1/admin/backup/run"),
            ("post", "/api/v1/admin/backup/verify"),
            ("post", "/api/v1/admin/backup/drill"),
        ):
            assert getattr(client, method)(path).status_code == 403


def test_non_admin_email_forbidden(tmp_path: Path) -> None:
    settings = make_settings(tmp_path, admin_emails=(ADMIN_EMAIL,))
    for client in build_client(settings, "someone@example.com"):
        assert client.get("/api/v1/admin/backup/status").status_code == 403
        assert client.get("/api/v1/admin/me").json() == {"is_admin": False}


def test_admin_backup_flow_hides_paths_and_keys(
    admin_client: tuple[TestClient, Settings],
) -> None:
    client, settings = admin_client
    assert client.get("/api/v1/admin/me").json() == {"is_admin": True}
    initial = client.get("/api/v1/admin/backup/status").json()
    assert initial["configured"] is True
    assert initial["last_backup"] is None
    assert {alert["code"] for alert in initial["alerts"]} == {"never_backed_up"}

    response = client.post("/api/v1/admin/backup/run")
    assert response.status_code == 200
    body = response.json()
    last = body["last_backup"]
    assert last["verified"] is True
    assert last["size_bytes"] > 0
    assert last["file_count"] >= 2
    assert last["name"].startswith("memoisle-backup-")
    assert body["alerts"] == []

    drill = client.post("/api/v1/admin/backup/drill").json()["last_drill"]
    assert drill["ok"] is True
    verify = client.post("/api/v1/admin/backup/verify").json()
    assert verify["last_backup"]["verified"] is True

    text = json.dumps(client.get("/api/v1/admin/backup/status").json())
    assert KEY_CONTENT not in text
    assert str(settings.backup_directory) not in text
    assert str(tmp_parent(settings)) not in text


def tmp_parent(settings: Settings) -> Path:
    return Path(settings.database_url.split("///", 1)[1]).parent


def test_verify_detects_corruption(admin_client: tuple[TestClient, Settings]) -> None:
    client, settings = admin_client
    record = run_backup(settings)
    assert settings.backup_directory is not None
    (settings.backup_directory / record["name"] / ".memoisle-auth.key").write_text(
        "tampered",
        encoding="utf-8",
    )
    status = client.post("/api/v1/admin/backup/verify").json()
    assert status["last_backup"]["verified"] is False
    assert "已损坏" in status["last_backup"]["verify_error"]
    assert any(alert["code"] == "verify_failed" for alert in status["alerts"])


def test_backup_failure_is_recorded_without_paths(tmp_path: Path) -> None:
    settings = make_settings(tmp_path, admin_emails=(ADMIN_EMAIL,))
    # 数据库文件不存在：备份失败，错误里本来带有完整路径。
    with pytest.raises(BackupError):
        run_backup(settings)
    status = backup_status(settings)
    assert status["last_failure"] is not None
    assert str(tmp_path) not in status["last_failure"]["message"]
    assert any(alert["code"] == "backup_failed" for alert in status["alerts"])


def test_schedule_and_prune(admin_client: tuple[TestClient, Settings]) -> None:
    _, configured = admin_client
    settings = dataclasses.replace(configured, backup_interval_hours=24)
    start = datetime(2026, 1, 1, tzinfo=UTC)
    assert backup_due(settings, start)
    run_scheduled_tasks(settings, start)
    assert not backup_due(settings, start + timedelta(hours=1))
    assert backup_due(settings, start + timedelta(hours=24))
    # 演练随首次备份一起完成。
    assert read_status(settings)["last_drill"]["ok"] is True
    assert not drill_due(settings, start + timedelta(days=1))
    for hours in (24, 48, 72):
        run_backup(settings, now=start + timedelta(hours=hours))
    assert settings.backup_directory is not None
    remaining = sorted(
        path.name for path in settings.backup_directory.glob("memoisle-backup-*")
    )
    assert len(remaining) == 2


def test_stale_alert() -> None:
    settings = make_settings(Path("/nonexistent"))
    status = {"last_backup": {"created_at": "2026-01-01T00:00:00Z", "verified": True}}
    alerts = backup_alerts(settings, status, datetime(2026, 1, 5, tzinfo=UTC))
    assert {alert["code"] for alert in alerts} == {"stale"}


def test_unconfigured_backup() -> None:
    settings = make_settings(Path("/nonexistent"), backup_directory=None)
    assert backup_status(settings)["alerts"] == [
        {"code": "not_configured", "level": "warning"},
    ]
    assert run_restore_drill(settings)["ok"] is False


def test_sanitize_error_strips_paths() -> None:
    message = sanitize_error("数据库不存在：/srv/data/memoisle.db")
    assert "/srv" not in message
