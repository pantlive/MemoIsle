"""数据库版本迁移：新库初始化、旧库升级、重复启动、失败恢复与全文检索兼容。"""

from __future__ import annotations

import shutil
import sqlite3
from pathlib import Path

import pytest
from alembic import command
from alembic.autogenerate import compare_metadata
from alembic.runtime.migration import MigrationContext
from app.backup_service import restore_database_snapshot, snapshot_database
from app.database import Base, Database
from app.migrations import runner
from app.migrations.runner import (
    BACKUP_DIRECTORY_NAME,
    FAILED_COPY_KEEP_COUNT,
    MEMO_SEARCH_TRIGGERS,
    MIGRATIONS_DIRECTORY,
    SNAPSHOT_KEEP_COUNT,
    UnknownDatabaseRevisionError,
    build_config,
    current_revision,
    head_revision,
    include_object,
    upgrade_database,
)
from app.models import AuthCredential, AuthSession
from sqlalchemy.dialects import sqlite as sqlite_dialect
from sqlalchemy.schema import CreateTable

LEGACY_RESOURCE_URL = "HTTPS://Example.COM:443/guide#top"


def _url(path: Path) -> str:
    return f"sqlite+pysqlite:///{path}"


def _schema_differences(database: Database) -> list[object]:
    with database.engine.connect() as connection:
        context = MigrationContext.configure(
            connection,
            opts={"include_object": include_object, "compare_type": True},
        )
        return list(compare_metadata(context, Base.metadata))


def _revision(database_path: Path) -> str | None:
    with sqlite3.connect(database_path) as connection:
        tables = {
            row[0]
            for row in connection.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table'",
            )
        }
        if "alembic_version" not in tables:
            return None
        return connection.execute(
            "SELECT version_num FROM alembic_version",
        ).fetchone()[0]


def _snapshots(database_path: Path) -> list[Path]:
    root = database_path.parent / BACKUP_DIRECTORY_NAME
    return sorted(root.glob("memoisle-pre-migration-*.db")) if root.is_dir() else []


def _create_table_sql(name: str) -> str:
    return str(
        CreateTable(Base.metadata.tables[name]).compile(
            dialect=sqlite_dialect.dialect(),
        ),
    )


def _build_legacy_database(path: Path) -> None:
    """构造一个引入 Alembic 之前的旧库。

    只有早期版本就有的几张表，``memo`` 和 ``user`` 缺少后来补的大量列，
    没有记账、易忘事项、云盘等后加的表，也没有迁移版本表。
    """

    with sqlite3.connect(path) as connection:
        connection.executescript(
            """
            CREATE TABLE user (
              id VARCHAR(36) NOT NULL,
              email VARCHAR(320),
              display_name VARCHAR(120) NOT NULL,
              created_at DATETIME NOT NULL,
              updated_at DATETIME NOT NULL,
              CONSTRAINT pk_user PRIMARY KEY (id),
              CONSTRAINT uq_user_email UNIQUE (email)
            );
            CREATE TABLE memo (
              id VARCHAR(36) NOT NULL,
              user_id VARCHAR(36) NOT NULL,
              client_id VARCHAR(36) NOT NULL,
              type VARCHAR(8) NOT NULL,
              title VARCHAR(200) NOT NULL,
              body TEXT NOT NULL,
              tags JSON NOT NULL,
              status VARCHAR(8) NOT NULL,
              version INTEGER NOT NULL,
              created_at DATETIME NOT NULL,
              updated_at DATETIME NOT NULL,
              source_url VARCHAR(2048),
              resource_category VARCHAR(50),
              audio_storage_name VARCHAR(100),
              audio_mime_type VARCHAR(100),
              audio_size_bytes INTEGER,
              image_storage_name VARCHAR(100),
              image_mime_type VARCHAR(100),
              image_size_bytes INTEGER,
              CONSTRAINT pk_memo PRIMARY KEY (id),
              CONSTRAINT uq_memo_user_client UNIQUE (user_id, client_id)
            );
            CREATE INDEX ix_memo_user_id ON memo (user_id);
            """,
        )
        connection.execute(_create_table_sql("auth_credential"))
        connection.execute(_create_table_sql("auth_session"))
        connection.executescript(
            f"""
            INSERT INTO user VALUES
              ('u1', 'old@example.com', '老用户', '2026-01-01', '2026-01-01');
            INSERT INTO memo (id, user_id, client_id, type, title, body, tags,
              status, version, created_at, updated_at, source_url,
              resource_category)
            VALUES ('m-resource', 'u1', 'c1', 'resource', '旧网页收藏',
              '火山口观测记录', '["旅行"]', 'active', 3,
              '2026-01-01', '2026-01-02', '{LEGACY_RESOURCE_URL}', 'article');
            INSERT INTO memo (id, user_id, client_id, type, title, body, tags,
              status, version, created_at, updated_at, audio_storage_name,
              audio_mime_type, audio_size_bytes, image_storage_name,
              image_mime_type, image_size_bytes)
            VALUES ('m-media', 'u1', 'c2', 'idea', '语音和图片', '附件条目', '[]',
              'active', 1, '2026-01-01', '2026-01-01', 'voice.m4a',
              'audio/mp4', 2048, 'photo.jpg', 'image/jpeg', 4096);
            INSERT INTO auth_credential (id, user_id, email, password_hash,
              password_salt, password_iterations, created_at, updated_at)
            VALUES ('cred1', 'u1', 'old@example.com', 'hash-value', 'salt-value',
              600000, '2026-01-01', '2026-01-01');
            INSERT INTO auth_session (id, user_id, token_hash, provider,
              expires_at, created_at)
            VALUES ('s1', 'u1', 'token-hash', 'password', '2099-01-01',
              '2026-01-01');
            """,
        )


def _table_columns(database_path: Path, table: str) -> set[str]:
    with sqlite3.connect(database_path) as connection:
        return {row[1] for row in connection.execute(f"PRAGMA table_info({table})")}


def _search_ids(database_path: Path, keyword: str) -> set[str]:
    with sqlite3.connect(database_path) as connection:
        rows = connection.execute(
            "SELECT d.memo_id FROM memo_search "
            "JOIN memo_search_doc d ON d.rowid = memo_search.rowid "
            "WHERE memo_search MATCH ?",
            (f'"{keyword}"',),
        ).fetchall()
    return {row[0] for row in rows}


def test_new_database_is_initialized_at_head(tmp_path: Path) -> None:
    """空库直接建到最新版本，结构与模型一致，不产生快照。"""

    database_path = tmp_path / "fresh.db"
    database = Database(_url(database_path))
    try:
        database.create_schema()
        with database.engine.connect() as connection:
            assert current_revision(connection) == head_revision()
        assert _schema_differences(database) == []
        triggers = {
            row[0]
            for row in sqlite3.connect(database_path).execute(
                "SELECT name FROM sqlite_master WHERE type = 'trigger'",
            )
        }
        assert set(MEMO_SEARCH_TRIGGERS) <= triggers
        assert _snapshots(database_path) == []
    finally:
        database.dispose()


def test_legacy_database_upgrades_and_keeps_data(tmp_path: Path) -> None:
    """旧库升级后补齐列和表，收藏、附件、账号数据完整保留。"""

    database_path = tmp_path / "legacy.db"
    _build_legacy_database(database_path)

    database = Database(_url(database_path))
    try:
        database.create_schema()
        assert _revision(database_path) == head_revision()
        assert _schema_differences(database) == []
        with sqlite3.connect(database_path) as connection:
            tables = {
                row[0]
                for row in connection.execute(
                    "SELECT name FROM sqlite_master WHERE type = 'table'",
                )
            }
        assert {"ledger_entry", "forget_item", "cloud_account"} <= tables
        with database.session_factory() as session:
            from app.models import Memo, User

            user = session.get(User, "u1")
            assert user is not None and user.display_name == "老用户"
            assert user.email == "old@example.com"
            assert user.review_daily_limit == 10
            assert user.browser_history_extended_search is False

            resource = session.get(Memo, "m-resource")
            assert resource is not None
            assert resource.title == "旧网页收藏"
            assert resource.tags == ["旅行"]
            assert resource.version == 3
            assert resource.canonical_url == "https://example.com/guide"
            assert resource.resource_kind == "other"
            assert resource.resource_category_label == "文章阅读"
            assert resource.resource_categories == ["article"]

            media = session.get(Memo, "m-media")
            assert media is not None
            assert (media.audio_storage_name, media.audio_size_bytes) == (
                "voice.m4a",
                2048,
            )
            assert (media.image_storage_name, media.image_size_bytes) == (
                "photo.jpg",
                4096,
            )

            credential = session.get(AuthCredential, "cred1")
            assert credential is not None
            assert credential.password_hash == "hash-value"
            assert session.get(AuthSession, "s1") is not None
        snapshots = _snapshots(database_path)
        assert len(snapshots) == 1
        assert "from-legacy" in snapshots[0].name
        # 快照是升级前的原样：没有新列，也没有版本表。
        assert "canonical_url" not in _table_columns(snapshots[0], "memo")
        assert _revision(snapshots[0]) is None
    finally:
        database.dispose()


def test_repeated_startup_does_not_migrate_again(tmp_path: Path) -> None:
    """重复启动不再执行迁移，也不会重复拍快照。"""

    database_path = tmp_path / "legacy.db"
    _build_legacy_database(database_path)
    database = Database(_url(database_path))
    try:
        first = upgrade_database(database.engine)
        assert first.upgraded and first.snapshot is not None
        second = upgrade_database(database.engine)
        assert not second.upgraded
        assert second.snapshot is None
        assert second.current_revision == head_revision()

        database.create_schema()
        database.create_schema()
        assert len(_snapshots(database_path)) == 1
    finally:
        database.dispose()


def _broken_script_location(tmp_path: Path) -> Path:
    """复制正式迁移脚本，再追加一个执行到一半会失败的版本。"""

    location = tmp_path / "broken-migrations"
    shutil.copytree(
        MIGRATIONS_DIRECTORY,
        location,
        ignore=shutil.ignore_patterns("__pycache__"),
    )
    (location / "versions" / "9999_broken.py").write_text(
        f'''
import sqlalchemy as sa
from alembic import op

revision = "9999"
down_revision = "{head_revision()}"
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table("memo") as batch_op:
        batch_op.add_column(sa.Column("broken_column", sa.Integer()))
    op.execute("UPDATE memo SET title = 'overwritten'")
    op.execute("DELETE FROM user")
    raise RuntimeError("模拟迁移失败")


def downgrade():
    pass
''',
        encoding="utf-8",
    )
    return location


def test_failed_upgrade_restores_original_database(tmp_path: Path) -> None:
    """迁移中途失败时，数据库恢复成升级前的原样，并把异常抛给启动流程。"""

    database_path = tmp_path / "legacy.db"
    _build_legacy_database(database_path)
    with sqlite3.connect(database_path) as connection:
        before_memo = connection.execute(
            "SELECT * FROM memo ORDER BY id",
        ).fetchall()
        before_user = connection.execute("SELECT * FROM user").fetchall()
    before_columns = _table_columns(database_path, "memo")

    database = Database(_url(database_path))
    try:
        with pytest.raises(RuntimeError, match="模拟迁移失败"):
            upgrade_database(
                database.engine,
                script_location=_broken_script_location(tmp_path),
            )
    finally:
        database.dispose()

    # 基线和失败的版本一起回退：旧库仍然没有版本表，也没有补上的列。
    assert _revision(database_path) is None
    assert _table_columns(database_path, "memo") == before_columns
    with sqlite3.connect(database_path) as connection:
        assert connection.execute(
            "SELECT * FROM memo ORDER BY id",
        ).fetchall() == before_memo
        assert connection.execute("SELECT * FROM user").fetchall() == before_user
        assert connection.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    # 事务已整体回滚且原库校验通过，不需要移动或复制数据库文件。
    assert list((tmp_path / BACKUP_DIRECTORY_NAME).glob("failed-*")) == []

    # 修好迁移脚本后，正常启动仍然可以顺利升级。
    recovered = Database(_url(database_path))
    try:
        recovered.create_schema()
        assert _revision(database_path) == head_revision()
    finally:
        recovered.dispose()


def test_repeated_failed_upgrades_keep_bounded_copies(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """服务被反复重启、每次升级都失败时，快照和失败现场的数量都有上限。"""

    database_path = tmp_path / "legacy.db"
    _build_legacy_database(database_path)
    with sqlite3.connect(database_path) as connection:
        before_memo = connection.execute("SELECT * FROM memo ORDER BY id").fetchall()
    broken = _broken_script_location(tmp_path)
    root = tmp_path / BACKUP_DIRECTORY_NAME

    # 先走正常路径：回滚干净时只留快照，不产生失败现场。
    for _attempt in range(SNAPSHOT_KEEP_COUNT + 2):
        database = Database(_url(database_path))
        try:
            with pytest.raises(RuntimeError, match="模拟迁移失败"):
                upgrade_database(database.engine, script_location=broken)
        finally:
            database.dispose()
    assert len(_snapshots(database_path)) == SNAPSHOT_KEEP_COUNT
    assert list(root.glob("failed-*")) == []

    # 再模拟原库没能完整回滚：每次都用快照覆盖，失败现场同样只留最近几份。
    monkeypatch.setattr(runner, "_rolled_back_cleanly", lambda *_args: False)
    for _attempt in range(FAILED_COPY_KEEP_COUNT + 2):
        database = Database(_url(database_path))
        try:
            with pytest.raises(RuntimeError, match="模拟迁移失败"):
                upgrade_database(database.engine, script_location=broken)
        finally:
            database.dispose()
    assert len(_snapshots(database_path)) == SNAPSHOT_KEEP_COUNT
    assert len([path for path in root.glob("failed-*") if path.is_dir()]) == (
        FAILED_COPY_KEEP_COUNT
    )
    assert _revision(database_path) is None
    with sqlite3.connect(database_path) as connection:
        assert (
            connection.execute("SELECT * FROM memo ORDER BY id").fetchall()
            == before_memo
        )


def test_database_newer_than_code_fails_without_touching_files(
    tmp_path: Path,
) -> None:
    """库里的版本不在迁移脚本中时直接报错，不拍快照、不恢复。"""

    database_path = tmp_path / "newer.db"
    database = Database(_url(database_path))
    try:
        database.create_schema()
        with database.engine.begin() as connection:
            connection.exec_driver_sql(
                "UPDATE alembic_version SET version_num = 'from-the-future'",
            )
        with pytest.raises(UnknownDatabaseRevisionError, match="from-the-future"):
            database.create_schema()
    finally:
        database.dispose()
    assert _revision(database_path) == "from-the-future"
    assert not (tmp_path / BACKUP_DIRECTORY_NAME).exists()


def test_failed_upgrade_from_versioned_database_keeps_revision(
    tmp_path: Path,
) -> None:
    """已在版本管理下的库升级失败时，版本号与数据都保持不变。"""

    database_path = tmp_path / "versioned.db"
    database = Database(_url(database_path))
    try:
        database.create_schema()
        with database.session_factory() as session:
            from app.models import User

            session.add(User(id="u1", display_name="账号"))
            session.commit()
        with pytest.raises(RuntimeError):
            upgrade_database(
                database.engine,
                script_location=_broken_script_location(tmp_path),
            )
    finally:
        database.dispose()
    assert _revision(database_path) == head_revision()
    assert "broken_column" not in _table_columns(database_path, "memo")
    with sqlite3.connect(database_path) as connection:
        assert connection.execute("SELECT display_name FROM user").fetchall() == [
            ("账号",),
        ]


def test_snapshot_restore_replaces_database_and_wal(tmp_path: Path) -> None:
    """快照恢复会挪走 WAL 旁路文件，恢复后的数据与快照一致。"""

    database_path = tmp_path / "data.db"
    connection = sqlite3.connect(database_path)
    connection.execute("PRAGMA journal_mode=WAL")
    connection.execute("CREATE TABLE item (value TEXT)")
    connection.execute("INSERT INTO item VALUES ('原始')")
    connection.commit()
    snapshot = snapshot_database(database_path, tmp_path / "snapshots")
    connection.execute("UPDATE item SET value = '升级后被改坏'")
    connection.commit()
    connection.close()

    restore_database_snapshot(snapshot, database_path)
    with sqlite3.connect(database_path) as restored:
        assert restored.execute("SELECT value FROM item").fetchall() == [("原始",)]
    assert not database_path.with_name("data.db-wal").exists()


def test_snapshot_keeps_latest_three(tmp_path: Path) -> None:
    database_path = tmp_path / "data.db"
    with sqlite3.connect(database_path) as connection:
        connection.execute("CREATE TABLE item (value TEXT)")
    root = tmp_path / "snapshots"
    created = [snapshot_database(database_path, root, keep=3) for _ in range(5)]
    assert sorted(root.glob("memoisle-pre-migration-*.db")) == created[-3:]


def test_search_index_works_after_legacy_upgrade(tmp_path: Path) -> None:
    """升级后检索触发器存在：旧条目能搜到，新写入的条目也能搜到。"""

    from app.schemas import MemoCreate, MemoType
    from app.service import create_memo

    database_path = tmp_path / "legacy.db"
    _build_legacy_database(database_path)
    database = Database(_url(database_path))
    try:
        database.create_schema()
        triggers = {
            row[0]
            for row in sqlite3.connect(database_path).execute(
                "SELECT name FROM sqlite_master WHERE type = 'trigger'",
            )
        }
        assert set(MEMO_SEARCH_TRIGGERS) <= triggers
        assert _search_ids(database_path, "火山口") == {"m-resource"}

        with database.session_factory() as session:
            created = create_memo(
                session,
                "u1",
                MemoCreate(
                    client_id="00000000-0000-0000-0000-000000000009",
                    type=MemoType.IDEA,
                    body="升级之后新写的冰川笔记",
                    tags=[],
                ),
            )
        assert _search_ids(database_path, "冰川笔记") == {created.id}
    finally:
        database.dispose()


def test_translation_setting_upgrade_and_downgrade(tmp_path: Path) -> None:
    """0004 升级建表、降级删表，再升级后结构与模型一致。"""

    database_path = tmp_path / "data.db"
    database = Database(_url(database_path))
    try:
        database.create_schema()
        assert _revision(database_path) == head_revision()
        with sqlite3.connect(database_path) as connection:
            tables = {
                row[0]
                for row in connection.execute(
                    "SELECT name FROM sqlite_master WHERE type = 'table'",
                )
            }
        assert "translation_setting" in tables

        with database.engine.begin() as connection:
            command.downgrade(build_config(connection), "0003")
        assert _revision(database_path) == "0003"
        with sqlite3.connect(database_path) as connection:
            tables = {
                row[0]
                for row in connection.execute(
                    "SELECT name FROM sqlite_master WHERE type = 'table'",
                )
            }
        assert "translation_setting" not in tables

        upgrade_database(database.engine)
        assert _revision(database_path) == head_revision()
        assert _schema_differences(database) == []
        with sqlite3.connect(database_path) as connection:
            tables = {
                row[0]
                for row in connection.execute(
                    "SELECT name FROM sqlite_master WHERE type = 'table'",
                )
            }
        assert "translation_setting" in tables
    finally:
        database.dispose()


def test_vehicle_maintenance_upgrade_and_downgrade(tmp_path: Path) -> None:
    """0005 升级建表、降级删表，再升级后结构与模型一致，旧表数据保留。"""

    database_path = tmp_path / "data.db"
    database = Database(_url(database_path))
    try:
        database.create_schema()
        assert _revision(database_path) == head_revision()
        with sqlite3.connect(database_path) as connection:
            tables = {
                row[0]
                for row in connection.execute(
                    "SELECT name FROM sqlite_master WHERE type = 'table'",
                )
            }
            connection.execute(
                "INSERT INTO forget_item (id, user_id, title, content, "
                "pinned, version, created_at, updated_at) "
                "VALUES ('f-keep', 'u-keep', '旧数据', '', 0, 1, "
                "'2026-12-17T00:00:00Z', '2026-12-17T00:00:00Z')",
            )
            connection.commit()
        assert "vehicle" in tables
        assert "vehicle_maintenance" in tables

        with database.engine.begin() as connection:
            command.downgrade(build_config(connection), "0004")
        assert _revision(database_path) == "0004"
        with sqlite3.connect(database_path) as connection:
            tables = {
                row[0]
                for row in connection.execute(
                    "SELECT name FROM sqlite_master WHERE type = 'table'",
                )
            }
            kept = connection.execute(
                "SELECT title FROM forget_item WHERE id = 'f-keep'",
            ).fetchone()
        assert "vehicle" not in tables
        assert "vehicle_maintenance" not in tables
        assert kept == ("旧数据",)

        upgrade_database(database.engine)
        assert _revision(database_path) == head_revision()
        assert _schema_differences(database) == []
        with sqlite3.connect(database_path) as connection:
            tables = {
                row[0]
                for row in connection.execute(
                    "SELECT name FROM sqlite_master WHERE type = 'table'",
                )
            }
            kept = connection.execute(
                "SELECT title FROM forget_item WHERE id = 'f-keep'",
            ).fetchone()
        assert "vehicle" in tables
        assert "vehicle_maintenance" in tables
        assert kept == ("旧数据",)
    finally:
        database.dispose()



def test_translation_openai_columns_upgrade_and_downgrade(tmp_path: Path) -> None:
    """0007 为翻译设置增加 OpenAI 兼容服务列，降级后保留渠道选择。"""

    database_path = tmp_path / "data.db"
    database = Database(_url(database_path))
    columns = {
        "openai_api_mode",
        "openai_base_url",
        "openai_model",
        "openai_credential_cipher",
        "openai_text_prompt",
    }

    def existing() -> set[str]:
        with sqlite3.connect(database_path) as connection:
            return {
                row[1]
                for row in connection.execute(
                    "PRAGMA table_info(translation_setting)",
                )
            }

    try:
        database.create_schema()
        assert _revision(database_path) == head_revision()
        assert columns <= existing()

        with database.engine.begin() as connection:
            command.downgrade(build_config(connection), "0006")
        assert _revision(database_path) == "0006"
        assert not columns & existing()
        assert {"word_provider", "text_provider"} <= existing()

        upgrade_database(database.engine)
        assert _revision(database_path) == head_revision()
        assert columns <= existing()
        assert _schema_differences(database) == []
    finally:
        database.dispose()


def test_translation_mymemory_column_upgrade_and_downgrade(tmp_path: Path) -> None:
    """0008 为翻译设置增加 MyMemory 邮箱列，降级保留渠道和 OpenAI 配置。"""

    database_path = tmp_path / "data.db"
    database = Database(_url(database_path))

    def existing() -> set[str]:
        with sqlite3.connect(database_path) as connection:
            return {
                row[1]
                for row in connection.execute(
                    "PRAGMA table_info(translation_setting)",
                )
            }

    def saved_row() -> tuple[str, str, str | None]:
        with sqlite3.connect(database_path) as connection:
            row = connection.execute(
                "SELECT word_provider, text_provider, openai_model "
                "FROM translation_setting WHERE user_id = 'u-keep'",
            ).fetchone()
        assert row is not None
        return row

    try:
        database.create_schema()
        assert _revision(database_path) == head_revision()
        assert "mymemory_email" in existing()
        with sqlite3.connect(database_path) as connection:
            connection.execute(
                "INSERT INTO translation_setting (user_id, word_provider, "
                "text_provider, openai_base_url, openai_model, mymemory_email, "
                "updated_at) VALUES ('u-keep', 'mymemory', 'mymemory', "
                "'https://translate.example/v1', 'keep-model', "
                "'keep@example.com', '2026-12-01T00:00:00Z')",
            )
            connection.commit()

        with database.engine.begin() as connection:
            command.downgrade(build_config(connection), "0007")
        assert _revision(database_path) == "0007"
        assert "mymemory_email" not in existing()
        # 渠道选择和 OpenAI 兼容服务配置都保留。
        assert saved_row() == ("mymemory", "mymemory", "keep-model")

        upgrade_database(database.engine)
        assert _revision(database_path) == head_revision()
        assert "mymemory_email" in existing()
        assert saved_row() == ("mymemory", "mymemory", "keep-model")
        assert _schema_differences(database) == []
    finally:
        database.dispose()
