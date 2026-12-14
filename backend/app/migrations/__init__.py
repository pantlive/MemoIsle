"""数据库结构迁移（Alembic）。

启动时由 ``app.migrations.runner.upgrade_database`` 以代码方式调用，
不依赖 ``alembic.ini``；``backend/alembic.ini`` 只供开发者生成新迁移脚本。
"""
