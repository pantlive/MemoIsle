"""Alembic 运行环境。

- 启动流程通过 ``config.attributes["connection"]`` 传入已开启事务的连接，
  迁移与备份、恢复由 ``runner.upgrade_database`` 统一控制；
- 开发者用命令行生成迁移时没有现成连接，读取 ``MEMOISLE_DATABASE_URL``。

SQLite 不支持大部分 ``ALTER TABLE``，统一开启 ``render_as_batch``，
改列、删列时由 Alembic 按“建新表、拷数据、换表名”的方式执行。
"""

from __future__ import annotations

import os

from alembic import context
from sqlalchemy import create_engine
from sqlalchemy.pool import NullPool

from app import models  # noqa: F401  注册全部模型
from app.database import Base
from app.migrations.runner import include_object

config = context.config
target_metadata = Base.metadata


def _configure(connection) -> None:  # noqa: ANN001
    context.configure(
        connection=connection,
        target_metadata=target_metadata,
        render_as_batch=True,
        include_object=include_object,
        compare_type=True,
    )


def run_migrations_online() -> None:
    connection = config.attributes.get("connection")
    if connection is not None:
        _configure(connection)
        with context.begin_transaction():
            context.run_migrations()
        return

    url = os.environ.get("MEMOISLE_DATABASE_URL")
    if not url:
        raise RuntimeError("请设置 MEMOISLE_DATABASE_URL 指向要比对的数据库")
    engine = create_engine(url, poolclass=NullPool)
    try:
        with engine.connect() as connection:
            _configure(connection)
            with context.begin_transaction():
                context.run_migrations()
    finally:
        engine.dispose()


if context.is_offline_mode():
    raise RuntimeError("MemoIsle 迁移不支持离线 SQL 模式")
run_migrations_online()
