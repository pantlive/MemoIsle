"""车辆保养档案与保养记录。

Revision ID: 0005
Revises: 0004
Create Date: 2026-12-17

- 新建 ``vehicle``：每辆车的名称、车牌、当前里程和默认保养间隔；
- 新建 ``vehicle_maintenance``：每次保养的日期、里程、项目和可选的下次保养覆盖。
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0005"
down_revision: str | None = "0004"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    bind = op.get_bind()
    tables = set(sa.inspect(bind).get_table_names())
    if "vehicle" not in tables:
        op.create_table(
            "vehicle",
            sa.Column("id", sa.String(length=36), nullable=False),
            sa.Column("user_id", sa.String(length=36), nullable=False),
            sa.Column("name", sa.String(length=40), nullable=False),
            sa.Column("plate", sa.String(length=20), nullable=True),
            sa.Column("current_mileage", sa.Integer(), nullable=False),
            sa.Column("mileage_updated_on", sa.Date(), nullable=True),
            sa.Column("interval_days", sa.Integer(), nullable=True),
            sa.Column("interval_km", sa.Integer(), nullable=True),
            sa.Column("version", sa.Integer(), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
            sa.PrimaryKeyConstraint("id", name=op.f("pk_vehicle")),
        )
    op.create_index(
        "ix_vehicle_user_id",
        "vehicle",
        ["user_id"],
        unique=False,
        if_not_exists=True,
    )
    if "vehicle_maintenance" not in tables:
        op.create_table(
            "vehicle_maintenance",
            sa.Column("id", sa.String(length=36), nullable=False),
            sa.Column("vehicle_id", sa.String(length=36), nullable=False),
            sa.Column("user_id", sa.String(length=36), nullable=False),
            sa.Column("serviced_on", sa.Date(), nullable=False),
            sa.Column("mileage", sa.Integer(), nullable=False),
            sa.Column("items", sa.String(length=200), nullable=False),
            sa.Column("cost_cents", sa.BigInteger(), nullable=True),
            sa.Column("note", sa.String(length=500), nullable=True),
            sa.Column("next_due_on", sa.Date(), nullable=True),
            sa.Column("next_due_mileage", sa.Integer(), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.ForeignKeyConstraint(
                ["vehicle_id"],
                ["vehicle.id"],
                name=op.f("fk_vehicle_maintenance_vehicle_id_vehicle"),
                ondelete="CASCADE",
            ),
            sa.PrimaryKeyConstraint("id", name=op.f("pk_vehicle_maintenance")),
        )
    op.create_index(
        "ix_vehicle_maintenance_user_id",
        "vehicle_maintenance",
        ["user_id"],
        unique=False,
        if_not_exists=True,
    )
    op.create_index(
        "ix_vehicle_maintenance_vehicle_id",
        "vehicle_maintenance",
        ["vehicle_id"],
        unique=False,
        if_not_exists=True,
    )


def downgrade() -> None:
    op.drop_table("vehicle_maintenance")
    op.drop_table("vehicle")
