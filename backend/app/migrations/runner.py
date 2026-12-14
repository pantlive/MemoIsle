"""启动时的数据库结构升级。

流程：

1. 读取当前版本；已经是最新版本就直接返回，重复启动不会重复迁移；
2. 文件型 SQLite 且库里已有数据时，先用 ``VACUUM INTO`` 拍一份快照；
3. 删除全文检索触发器（迁移重建 ``memo`` 表时它们会失效，升级完成后由
   ``ensure_memo_search_index`` 重建并全量刷新索引）；
4. 在同一个事务里执行全部待升级脚本并更新版本号；
5. 任一步失败：事务回滚后校验原库（完整性、版本号、表结构与升级前一致），
   完好就不动文件；只有原库确实损坏时才用快照覆盖。随后把异常抛给调用方，
   服务不会带着半升级的库继续启动。

数据库版本不在迁移脚本里（库比代码新）时直接报错，不拍快照。快照和失败现场
都只保留最近 3 份，服务被反复重启也不会写满磁盘。

Alembic 配置完全在代码里构建，不读取 ``alembic.ini``。
"""

from __future__ import annotations

import logging
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from alembic import command
from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine, event, inspect, text
from sqlalchemy.engine import Connection, Engine
from sqlalchemy.pool import NullPool

logger = logging.getLogger(__name__)

MIGRATIONS_DIRECTORY = Path(__file__).resolve().parent
BACKUP_DIRECTORY_NAME = "migration-backups"
SNAPSHOT_KEEP_COUNT = 3
FAILED_COPY_KEEP_COUNT = 3
MEMO_SEARCH_TRIGGERS = ("memo_search_ai", "memo_search_au", "memo_search_ad")
# 全文检索的 FTS5 虚表、影子表和映射表由 memo_search 维护，不进入版本管理。
EXCLUDED_TABLE_PREFIXES = ("memo_search", "sqlite_")
# 与 database.SQLITE_BUSY_TIMEOUT_MS 保持一致；这里不反向导入 database 模块。
_SQLITE_BUSY_TIMEOUT_MS = 30_000


class UnknownDatabaseRevisionError(RuntimeError):
    """数据库记录的版本不在当前迁移脚本里。"""


@dataclass(frozen=True)
class MigrationResult:
    """一次启动检查的结果。"""

    previous_revision: str | None
    current_revision: str | None
    snapshot: Path | None = None

    @property
    def upgraded(self) -> bool:
        """本次启动是否真的执行了迁移。"""

        return self.previous_revision != self.current_revision


def include_object(
    object_: Any,
    name: str | None,
    type_: str,
    reflected: bool,
    compare_to: Any,
) -> bool:
    """排除全文检索表和 SQLite 内部表，避免自动生成误删它们的脚本。"""

    del object_, reflected, compare_to
    return not (
        type_ == "table" and name and name.startswith(EXCLUDED_TABLE_PREFIXES)
    )


def build_config(
    connection: Connection | None = None,
    script_location: Path | None = None,
) -> Config:
    """用代码构建 Alembic 配置。"""

    config = Config()
    config.set_main_option(
        "script_location",
        str(script_location or MIGRATIONS_DIRECTORY),
    )
    if connection is not None:
        config.attributes["connection"] = connection
    return config


def head_revision(script_location: Path | None = None) -> str | None:
    """迁移脚本的最新版本号。"""

    script = ScriptDirectory.from_config(build_config(script_location=script_location))
    return script.get_current_head()


def current_revision(connection: Connection) -> str | None:
    """数据库当前记录的版本号；未纳入版本管理时为 ``None``。"""

    return MigrationContext.configure(connection).get_current_revision()


def sqlite_file_path(engine: Engine) -> Path | None:
    """文件型 SQLite 返回数据库路径，其他情况返回 ``None``。"""

    if engine.dialect.name != "sqlite":
        return None
    database = engine.url.database
    if not database or database == ":memory:" or database.startswith("file:"):
        return None
    return Path(database)


def default_backup_root(database_path: Path) -> Path:
    """迁移快照默认放在数据库同目录的 ``migration-backups`` 下。"""

    return database_path.parent / BACKUP_DIRECTORY_NAME


def upgrade_database(
    engine: Engine,
    backup_root: Path | None = None,
    *,
    script_location: Path | None = None,
) -> MigrationResult:
    """把数据库升级到最新版本，失败时恢复到升级前的状态。"""

    head = head_revision(script_location)
    with engine.connect() as connection:
        before = current_revision(connection)
        has_tables = _has_user_tables(connection)
    if before == head:
        return MigrationResult(previous_revision=before, current_revision=before)
    if before is not None and not _is_known_revision(before, script_location):
        # 库比代码新（例如代码回滚了）：继续执行只会每次启动都失败一次，
        # 这里直接报清楚的错误，不拍快照、不动数据库文件。
        raise UnknownDatabaseRevisionError(
            f"数据库版本 {before} 不在当前代码的迁移脚本里（最新为 {head}），"
            "可能是代码比数据库旧；请部署包含该版本迁移的代码，"
            "或从迁移前的快照恢复后再启动",
        )

    database_path = sqlite_file_path(engine)
    backup_directory = (
        backup_root or default_backup_root(database_path)
        if database_path is not None
        else None
    )
    snapshot: Path | None = None
    schema_before: list[tuple[Any, ...]] | None = None
    if database_path is not None and backup_directory is not None and has_tables:
        from app.backup_service import snapshot_database

        snapshot = snapshot_database(
            database_path,
            backup_directory,
            keep=SNAPSHOT_KEEP_COUNT,
            label=f"from-{before or 'legacy'}",
        )
        logger.info("数据库升级前已创建快照：%s", snapshot)
        with engine.connect() as connection:
            schema_before = _schema_fingerprint(connection)

    try:
        with _migration_connection(engine) as connection:
            _drop_memo_search_triggers(connection)
            command.upgrade(build_config(connection, script_location), "head")
    except Exception:
        if (
            snapshot is not None
            and database_path is not None
            and backup_directory is not None
        ):
            engine.dispose()
            if _rolled_back_cleanly(engine, before, schema_before):
                # 事务已整体回滚，原库完好：不移动、不复制文件，避免服务被
                # 反复重启时每次都多出一份完整的库副本。
                logger.error(
                    "数据库升级失败，事务已回滚，原库保持在版本 %s；"
                    "升级前快照：%s",
                    before or "未版本化",
                    snapshot,
                )
            else:
                _restore_after_failure(snapshot, database_path, backup_directory)
        raise
    logger.info("数据库结构已从 %s 升级到 %s", before or "未版本化", head)
    return MigrationResult(
        previous_revision=before,
        current_revision=head,
        snapshot=snapshot,
    )


def _is_known_revision(revision: str, script_location: Path | None) -> bool:
    script = ScriptDirectory.from_config(build_config(script_location=script_location))
    try:
        return script.get_revision(revision) is not None
    except Exception:  # noqa: BLE001 - 任何解析失败都视为未知版本
        return False


def _schema_fingerprint(connection: Connection) -> list[tuple[Any, ...]]:
    """记录全部表、索引、触发器的定义，用来判断失败后是否完整回滚。"""

    return [
        tuple(row)
        for row in connection.execute(
            text(
                "SELECT type, name, tbl_name, sql FROM sqlite_master "
                "ORDER BY type, name",
            ),
        ).all()
    ]


def _rolled_back_cleanly(
    engine: Engine,
    before: str | None,
    schema_before: list[tuple[Any, ...]] | None,
) -> bool:
    """失败后检查原库：完整性通过、版本号和表结构都与升级前一致。"""

    try:
        with engine.connect() as connection:
            integrity = connection.execute(text("PRAGMA integrity_check")).scalar()
            if integrity != "ok":
                return False
            if current_revision(connection) != before:
                return False
            return _schema_fingerprint(connection) == schema_before
    except Exception:  # noqa: BLE001 - 连原库都打不开时按损坏处理
        logger.exception("检查升级失败后的数据库时出错")
        return False


def _has_user_tables(connection: Connection) -> bool:
    if connection.dialect.name != "sqlite":
        return bool(inspect(connection).get_table_names())
    count = connection.execute(
        text(
            "SELECT count(*) FROM sqlite_master "
            "WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
        ),
    ).scalar_one()
    return bool(count)


@contextmanager
def _migration_connection(engine: Engine) -> Iterator[Connection]:
    """提供一个已开启事务的连接，退出时提交，异常时回滚。

    Python 的 sqlite3 驱动不会在 DDL 前自动 ``BEGIN``，直接用应用引擎执行
    建表、补列会逐条自动提交，失败后无法回滚。文件型 SQLite 这里另建一个
    引擎，关闭驱动的隐式事务并显式 ``BEGIN IMMEDIATE``，让整次升级（含版本号）
    处在同一个事务里；快照恢复作为第二道保险。
    """

    if sqlite_file_path(engine) is None:
        with engine.begin() as connection:
            yield connection
        return

    migration_engine = create_engine(
        engine.url,
        poolclass=NullPool,
        connect_args={"timeout": _SQLITE_BUSY_TIMEOUT_MS / 1000},
    )

    @event.listens_for(migration_engine, "connect")
    def _disable_implicit_transactions(dbapi_connection: Any, _record: Any) -> None:
        dbapi_connection.isolation_level = None
        cursor = dbapi_connection.cursor()
        try:
            cursor.execute(f"PRAGMA busy_timeout={_SQLITE_BUSY_TIMEOUT_MS}")
        finally:
            cursor.close()

    @event.listens_for(migration_engine, "begin")
    def _begin_immediate(connection: Connection) -> None:
        # 一开始就拿写锁，避免迁移执行到一半才与后台写入冲突。
        connection.exec_driver_sql("BEGIN IMMEDIATE")

    try:
        with migration_engine.begin() as connection:
            yield connection
    finally:
        migration_engine.dispose()


def _drop_memo_search_triggers(connection: Connection) -> None:
    if connection.dialect.name != "sqlite":
        return
    for name in MEMO_SEARCH_TRIGGERS:
        connection.execute(text(f"DROP TRIGGER IF EXISTS {name}"))


def _restore_after_failure(
    snapshot: Path,
    database_path: Path,
    backup_directory: Path,
) -> None:
    from app.backup_service import prune_failed_copies, restore_database_snapshot

    try:
        failed_copy = restore_database_snapshot(snapshot, database_path)
    except Exception:
        logger.exception(
            "数据库升级失败且自动恢复失败，请手动用快照 %s 覆盖 %s",
            snapshot,
            database_path,
        )
        raise
    finally:
        # 失败现场同样只留最近几份，防止反复重启写满磁盘。
        prune_failed_copies(backup_directory, keep=FAILED_COPY_KEEP_COUNT)
    logger.error(
        "数据库升级失败且原库未能完整回滚，已从快照 %s 恢复；失败现场保存在 %s",
        snapshot,
        failed_copy,
    )
