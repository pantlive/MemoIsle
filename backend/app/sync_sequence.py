"""在写事务内为收藏变更分配单调递增的同步序号。

增量同步过去用 ``updated_at`` 当游标：写事务在提交前就取好了时间，读者
可能已经越过这个时间推进游标，提交后的变更就再也同步不到。

这里改为让每个写事务先对单行计数器 ``sync_change_counter`` 执行
``UPDATE ... SET value = value + n``：

- 这一行在事务内被加写锁（SQLite 是全库写锁，PostgreSQL 是行锁），直到
  提交或回滚才释放，所以序号分配顺序就是提交顺序；
- 读者能看到的计数值 ``hw`` 意味着所有 ``<= hw`` 的序号都已提交，同步查询
  以它为上限，就不会越过尚未提交的事务；
- 回滚会连同计数器一起撤销，序号可能复用但永远不会被读者看到两次。

覆盖两类写入：ORM 对象的新增/修改（``before_flush``），以及
``session.execute(update(Memo)...)`` 这类批量更新（``do_orm_execute``）。
永久删除通过同事务写入的 ``MemoDeletion`` 记录同步。
"""

from __future__ import annotations

from typing import Any

from sqlalchemy import event, insert, select, update
from sqlalchemy.orm import ORMExecuteState, Session
from sqlalchemy.sql.dml import Update

from app.models import Memo, MemoDeletion, SyncChangeCounter

COUNTER_ROW_ID = 1

_counter_table = SyncChangeCounter.__table__
_memo_table = Memo.__table__


def allocate_change_seqs(session: Session, count: int) -> int:
    """领取 ``count`` 个连续序号，返回第一个。

    计数行正常由迁移 0002 插入；不存在时（例如测试直接 ``create_all``）补一行。
    """

    connection = session.connection()
    result = connection.execute(
        update(_counter_table)
        .where(_counter_table.c.id == COUNTER_ROW_ID)
        .values(value=_counter_table.c.value + count)
    )
    if result.rowcount == 0:
        connection.execute(
            insert(_counter_table).values(id=COUNTER_ROW_ID, value=count)
        )
        return 1
    last = connection.execute(
        select(_counter_table.c.value).where(_counter_table.c.id == COUNTER_ROW_ID)
    ).scalar_one()
    return int(last) - count + 1


def committed_change_seq(session: Session) -> int:
    """读取已提交的最大序号，同步查询以它为上限保证两张表读到一致的前缀。"""

    value = session.execute(
        select(_counter_table.c.value).where(_counter_table.c.id == COUNTER_ROW_ID)
    ).scalar_one_or_none()
    return int(value or 0)


def _pending_targets(session: Session) -> list[Memo | MemoDeletion]:
    targets: list[Memo | MemoDeletion] = [
        instance
        for instance in session.new
        if isinstance(instance, Memo | MemoDeletion)
    ]
    for instance in session.dirty:
        if isinstance(instance, Memo) and session.is_modified(
            instance, include_collections=False,
        ):
            targets.append(instance)
    return targets


@event.listens_for(Session, "before_flush")
def _assign_flush_change_seqs(session: Session, _context: Any, _instances: Any) -> None:
    targets = _pending_targets(session)
    if not targets:
        return
    first = allocate_change_seqs(session, len(targets))
    # 每次都覆盖：commit_with_retry 回滚重放后必须重新领号，旧号已随回滚作废。
    for offset, instance in enumerate(targets):
        instance.change_seq = first + offset


def _targets_memo_table(statement: Update) -> bool:
    # ORM 的 update(Memo) 拿到的是带注解的表副本，不能用 is 比较。
    table = getattr(statement, "table", None)
    return getattr(table, "name", None) == _memo_table.name


@event.listens_for(Session, "do_orm_execute")
def _assign_bulk_update_change_seq(state: ORMExecuteState) -> None:
    if not state.is_update:
        return
    statement = state.statement
    if not isinstance(statement, Update) or not _targets_memo_table(statement):
        return
    if state.parameters and isinstance(state.parameters, list):
        # 按主键的批量 UPDATE（参数列表）不能再追加 values，逐行参数里补序号。
        seq = allocate_change_seqs(state.session, 1)
        state.parameters = [{**row, "change_seq": seq} for row in state.parameters]
        return
    seq = allocate_change_seqs(state.session, 1)
    state.statement = statement.values(change_seq=seq)
