"""数据库连接与会话管理。"""

from __future__ import annotations

import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

from sqlalchemy import MetaData, create_engine, event, inspect, text
from sqlalchemy.engine import Engine, make_url
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker
from sqlalchemy.pool import NullPool

SQLITE_BUSY_TIMEOUT_MS = 30_000
SQLITE_LOCK_COMMIT_ATTEMPTS = 8

NAMING_CONVENTION = {
    "ix": "ix_%(column_0_label)s",
    "uq": "uq_%(table_name)s_%(column_0_name)s",
    "ck": "ck_%(table_name)s_%(constraint_name)s",
    "fk": "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s",
    "pk": "pk_%(table_name)s",
}


class Base(DeclarativeBase):
    """SQLAlchemy 声明式模型基类。"""

    metadata = MetaData(naming_convention=NAMING_CONVENTION)


class Database:
    """封装数据库引擎和会话工厂。"""

    def __init__(self, database_url: str) -> None:
        self.database_url = database_url
        self._prepare_sqlite_directory(database_url)
        engine_options: dict[str, Any] = {}
        if database_url.startswith("sqlite"):
            # NullPool 避免后台循环各自建引擎后堆积连接；timeout 与 busy_timeout 对齐。
            engine_options["connect_args"] = {
                "check_same_thread": False,
                "timeout": SQLITE_BUSY_TIMEOUT_MS / 1000,
            }
            engine_options["poolclass"] = NullPool
        else:
            engine_options["pool_pre_ping"] = True
        self.engine: Engine = create_engine(database_url, **engine_options)
        if database_url.startswith("sqlite"):
            self._enable_sqlite_concurrency()
        # 注册同步序号事件（模块导入时挂到 Session 类上）；放在这里避免
        # models -> database 的循环导入。
        import app.sync_sequence  # noqa: F401

        self.session_factory = sessionmaker(
            bind=self.engine,
            class_=Session,
            expire_on_commit=False,
        )

    def _enable_sqlite_concurrency(self) -> None:
        """让后台巡检与接口写入不再互相锁死。

        SQLite 默认的回滚日志模式下，一个长时间读取（例如巡检占用连接读链接）
        会挡住所有写入，前台保存直接报 “database is locked”。WAL 让读不阻塞写，
        busy_timeout 让偶发的同时写入等待而不是立刻失败。
        """

        @event.listens_for(self.engine, "connect")
        def _set_sqlite_pragma(dbapi_connection: Any, _record: Any) -> None:
            cursor = dbapi_connection.cursor()
            try:
                cursor.execute(f"PRAGMA busy_timeout={SQLITE_BUSY_TIMEOUT_MS}")
                cursor.execute("PRAGMA journal_mode=WAL")
                cursor.execute("PRAGMA synchronous=NORMAL")
            finally:
                cursor.close()

    @staticmethod
    def _prepare_sqlite_directory(database_url: str) -> None:
        """为文件型 SQLite 数据库创建父目录。"""

        url = make_url(database_url)
        if not url.drivername.startswith("sqlite") or not url.database:
            return
        if url.database == ":memory:":
            return
        database_path = Path(url.database)
        database_path.parent.mkdir(parents=True, exist_ok=True)

    def create_schema(self, backup_root: Path | None = None) -> None:
        """把数据库结构升级到最新版本，并执行每次启动都需要的维护。

        结构变更由 Alembic 迁移脚本管理（``app/migrations``）：已经是最新版本时
        不会重复执行，升级前自动给文件型 SQLite 拍快照，失败时恢复原库。
        """

        from app.memo_search import ensure_memo_search_index
        from app.migrations.runner import upgrade_database

        result = upgrade_database(self.engine, backup_root)
        run_startup_maintenance(self.engine)
        if self.engine.dialect.name == "sqlite":
            with self.engine.begin() as connection:
                # 迁移期间检索触发器被暂时移除，升级后全量重建一次索引。
                ensure_memo_search_index(connection, force_rebuild=result.upgraded)

    def session(self) -> Iterator[Session]:
        """提供请求级数据库会话。"""

        database_session = self.session_factory()
        try:
            yield database_session
        finally:
            database_session.close()

    def dispose(self) -> None:
        """释放数据库连接池。"""

        self.engine.dispose()


def run_startup_maintenance(engine: Engine) -> None:
    """每次启动都要执行的状态修复；一次性的结构与数据迁移在迁移脚本里。"""

    if engine.dialect.name != "sqlite":
        return
    with engine.begin() as connection:
        # 每次启动补齐全部异常的确认标记，也修复中断升级留下的默认值。
        connection.execute(text(
            "UPDATE memo SET resource_ai_review_required = 1 "
            "WHERE resource_ai_review_required = 0 AND link_health_status IN "
            "('failed', 'redirected', 'changed', 'auth_required', "
            "'temporary_failure', 'ignored')",
        ))
        # 服务重启时将未完成的网页处理恢复为可重试状态。
        connection.execute(text(
            "UPDATE memo SET resource_metadata_status = 'pending', "
            "resource_category_status = 'pending' "
            "WHERE type = 'resource' AND resource_metadata_status = 'processing'",
        ))


def is_sqlite_lock_error(error: BaseException) -> bool:
    """识别 SQLite 写锁冲突，便于提交层重试。"""

    message = str(error).lower()
    return "database is locked" in message or "database is busy" in message


def _snapshot_pending_changes(
    session: Session,
) -> tuple[list[Any], list[tuple[Any, dict[str, Any]]], list[Any]]:
    """记下尚未落库的变更：新增、改动过的字段、待删除。

    ``rollback()`` 会把它们一并撤销，而重试时的 ``commit()`` 只提交
    **当前**会话状态——于是「先回滚再重试提交」会静默丢掉这次写入，
    接口还返回成功。所以重试前必须把变更原样放回会话。
    """

    created = list(session.new)
    modified: list[tuple[Any, dict[str, Any]]] = []
    for instance in session.dirty:
        state = inspect(instance)
        changes: dict[str, Any] = {}
        for attribute in state.attrs:
            history = attribute.history
            if history.has_changes() and history.added:
                changes[attribute.key] = history.added[0]
        if changes:
            modified.append((instance, changes))
    return created, modified, list(session.deleted)


def _restore_pending_changes(
    session: Session,
    created: list[Any],
    modified: list[tuple[Any, dict[str, Any]]],
    deleted: list[Any],
) -> None:
    """把回滚掉的变更重新放回会话，让下一次提交真的写下去。"""

    for instance in created:
        if instance not in session:
            session.add(instance)
    for instance, changes in modified:
        for key, value in changes.items():
            # 回滚后属性是过期状态，重新赋值才会被登记为待写入。
            setattr(instance, key, value)
    for instance in deleted:
        if instance in session:
            session.delete(instance)


def commit_with_retry(
    session: Session,
    attempts: int = SQLITE_LOCK_COMMIT_ATTEMPTS,
) -> None:
    """提交会话；遇到 SQLite 锁时重放变更后短暂重试。

    必须在重试前恢复变更：单纯回滚再提交，第二次提交已经没有内容可写，
    会「成功返回但数据没落库」。生产 ``busy_timeout`` 是 30 秒，只有写锁
    被占用超过它（例如长批次任务）才会走到这里，所以更难被发现。
    """

    delay = 0.05
    for attempt in range(attempts):
        # 快照要在 commit 之前取：commit 失败时 flush 已经把变更推出去了。
        created, modified, deleted = _snapshot_pending_changes(session)
        try:
            session.commit()
            return
        except OperationalError as error:
            if not is_sqlite_lock_error(error) or attempt == attempts - 1:
                raise
            session.rollback()
            _restore_pending_changes(session, created, modified, deleted)
            time.sleep(delay)
            delay = min(delay * 2, 0.8)
