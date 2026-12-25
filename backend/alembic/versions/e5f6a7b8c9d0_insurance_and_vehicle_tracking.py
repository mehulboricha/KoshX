"""add insurance module and vehicle compliance/predictive tracking

Revision ID: e5f6a7b8c9d0
Revises: d4e5f6a7b8c9
Create Date: 2026-12-26 03:40:00.000000

"""
from __future__ import annotations

import sqlalchemy as sa

from alembic import op

revision = "e5f6a7b8c9d0"
down_revision = "d4e5f6a7b8c9"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "insurance_policies",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("holder_id", sa.Integer(), nullable=True),
        sa.Column("vehicle_id", sa.Integer(), nullable=True),
        sa.Column("policy_type", sa.String(length=30), nullable=False),
        sa.Column("policy_name", sa.String(length=160), nullable=False),
        sa.Column("insurer", sa.String(length=120), nullable=False),
        sa.Column("policy_number", sa.String(length=100), nullable=False),
        sa.Column("covered_members", sa.String(length=240), nullable=True),
        sa.Column("sum_insured", sa.Numeric(precision=20, scale=2), nullable=False),
        sa.Column("premium_amount", sa.Numeric(precision=20, scale=2), nullable=False),
        sa.Column("premium_frequency", sa.String(length=20), nullable=False),
        sa.Column("start_date", sa.Date(), nullable=False),
        sa.Column("expiry_date", sa.Date(), nullable=False),
        sa.Column("grace_period_days", sa.Integer(), nullable=False),
        sa.Column("alert_days_before", sa.Integer(), nullable=False),
        sa.Column("nominee_name", sa.String(length=120), nullable=True),
        sa.Column("ncb_pct", sa.Numeric(precision=5, scale=2), nullable=True),
        sa.Column("tpa_or_helpline", sa.String(length=200), nullable=True),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["holder_id"], ["holders.id"], name=op.f("fk_insurance_policies_holder_id_holders"), ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name=op.f("fk_insurance_policies_user_id_users"), ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["vehicle_id"], ["vehicles.id"], name=op.f("fk_insurance_policies_vehicle_id_vehicles"), ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_insurance_policies")),
    )
    op.create_index(op.f("ix_insurance_policies_user_id"), "insurance_policies", ["user_id"], unique=False)
    op.create_index(op.f("ix_insurance_policies_holder_id"), "insurance_policies", ["holder_id"], unique=False)
    op.create_index(op.f("ix_insurance_policies_vehicle_id"), "insurance_policies", ["vehicle_id"], unique=False)
    op.create_index(op.f("ix_insurance_policies_policy_type"), "insurance_policies", ["policy_type"], unique=False)
    op.create_index(op.f("ix_insurance_policies_expiry_date"), "insurance_policies", ["expiry_date"], unique=False)
    op.create_index(op.f("ix_insurance_policies_status"), "insurance_policies", ["status"], unique=False)

    op.create_table(
        "insurance_renewals",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("policy_id", sa.Integer(), nullable=False),
        sa.Column("renewed_on", sa.Date(), nullable=False),
        sa.Column("previous_expiry_date", sa.Date(), nullable=False),
        sa.Column("new_start_date", sa.Date(), nullable=False),
        sa.Column("new_expiry_date", sa.Date(), nullable=False),
        sa.Column("premium_paid", sa.Numeric(precision=20, scale=2), nullable=False),
        sa.Column("sum_insured", sa.Numeric(precision=20, scale=2), nullable=False),
        sa.Column("ncb_pct", sa.Numeric(precision=5, scale=2), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["policy_id"], ["insurance_policies.id"], name=op.f("fk_insurance_renewals_policy_id_insurance_policies"), ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_insurance_renewals")),
    )
    op.create_index(op.f("ix_insurance_renewals_policy_id"), "insurance_renewals", ["policy_id"], unique=False)

    with op.batch_alter_table("vehicles", schema=None) as batch_op:
        batch_op.add_column(sa.Column("current_odometer", sa.Numeric(precision=12, scale=2), nullable=True))
        batch_op.add_column(sa.Column("current_odometer_updated_at", sa.Date(), nullable=True))
        batch_op.add_column(sa.Column("puc_expiry_date", sa.Date(), nullable=True))
        batch_op.add_column(sa.Column("puc_number", sa.String(length=60), nullable=True))
        batch_op.add_column(sa.Column("rc_expiry_date", sa.Date(), nullable=True))

    op.create_table(
        "vehicle_service_rules",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("vehicle_id", sa.Integer(), nullable=False),
        sa.Column("component_key", sa.String(length=60), nullable=False),
        sa.Column("label", sa.String(length=120), nullable=False),
        sa.Column("interval_km", sa.Integer(), nullable=True),
        sa.Column("interval_months", sa.Integer(), nullable=True),
        sa.Column("alert_days_before", sa.Integer(), nullable=False),
        sa.Column("alert_km_before", sa.Integer(), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["vehicle_id"], ["vehicles.id"], name=op.f("fk_vehicle_service_rules_vehicle_id_vehicles"), ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_vehicle_service_rules")),
    )
    op.create_index(op.f("ix_vehicle_service_rules_vehicle_id"), "vehicle_service_rules", ["vehicle_id"], unique=False)
    op.create_index(op.f("ix_vehicle_service_rules_component_key"), "vehicle_service_rules", ["component_key"], unique=False)


def downgrade() -> None:
    op.drop_index(op.f("ix_vehicle_service_rules_component_key"), table_name="vehicle_service_rules")
    op.drop_index(op.f("ix_vehicle_service_rules_vehicle_id"), table_name="vehicle_service_rules")
    op.drop_table("vehicle_service_rules")

    with op.batch_alter_table("vehicles", schema=None) as batch_op:
        batch_op.drop_column("rc_expiry_date")
        batch_op.drop_column("puc_number")
        batch_op.drop_column("puc_expiry_date")
        batch_op.drop_column("current_odometer_updated_at")
        batch_op.drop_column("current_odometer")

    op.drop_index(op.f("ix_insurance_renewals_policy_id"), table_name="insurance_renewals")
    op.drop_table("insurance_renewals")

    op.drop_index(op.f("ix_insurance_policies_status"), table_name="insurance_policies")
    op.drop_index(op.f("ix_insurance_policies_expiry_date"), table_name="insurance_policies")
    op.drop_index(op.f("ix_insurance_policies_policy_type"), table_name="insurance_policies")
    op.drop_index(op.f("ix_insurance_policies_vehicle_id"), table_name="insurance_policies")
    op.drop_index(op.f("ix_insurance_policies_holder_id"), table_name="insurance_policies")
    op.drop_index(op.f("ix_insurance_policies_user_id"), table_name="insurance_policies")
    op.drop_table("insurance_policies")
