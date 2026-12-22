"""add credit cards and vehicles modules

Revision ID: d4e5f6a7b8c9
Revises: c3d4e5f6a7b8
Create Date: 2026-12-23 02:40:00.000000

"""
from __future__ import annotations

import sqlalchemy as sa

from alembic import op

revision = "d4e5f6a7b8c9"
down_revision = "c3d4e5f6a7b8"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # --- Credit Cards ---
    op.create_table(
        "credit_cards",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("holder_id", sa.Integer(), nullable=True),
        sa.Column("name", sa.String(length=150), nullable=False),
        sa.Column("issuer_bank", sa.String(length=100), nullable=False),
        sa.Column("network", sa.String(length=30), nullable=False),
        sa.Column("last_4_digits", sa.String(length=4), nullable=False),
        sa.Column("issuance_or_renewal_date", sa.Date(), nullable=False),
        sa.Column("statement_day", sa.Integer(), nullable=True),
        sa.Column("due_day", sa.Integer(), nullable=True),
        sa.Column("is_ltf", sa.Boolean(), nullable=False),
        sa.Column("annual_fee", sa.Numeric(precision=20, scale=6), nullable=False),
        sa.Column("include_gst_on_fee", sa.Boolean(), nullable=False),
        sa.Column("annual_waiver_target", sa.Numeric(precision=20, scale=6), nullable=True),
        sa.Column("primary_reward_name", sa.String(length=60), nullable=False),
        sa.Column("primary_point_value_inr", sa.Numeric(precision=20, scale=6), nullable=False),
        sa.Column("secondary_reward_name", sa.String(length=60), nullable=True),
        sa.Column("secondary_point_value_inr", sa.Numeric(precision=20, scale=6), nullable=True),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("closed_date", sa.Date(), nullable=True),
        sa.Column("closed_reason", sa.Text(), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("card_color", sa.String(length=40), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["holder_id"], ["holders.id"], name=op.f("fk_credit_cards_holder_id_holders"), ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name=op.f("fk_credit_cards_user_id_users"), ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_credit_cards")),
    )
    op.create_index(op.f("ix_credit_cards_user_id"), "credit_cards", ["user_id"], unique=False)
    op.create_index(op.f("ix_credit_cards_holder_id"), "credit_cards", ["holder_id"], unique=False)
    op.create_index(op.f("ix_credit_cards_status"), "credit_cards", ["status"], unique=False)

    op.create_table(
        "credit_card_point_value_history",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("card_id", sa.Integer(), nullable=False),
        sa.Column("currency_slot", sa.String(length=20), nullable=False),
        sa.Column("value_inr", sa.Numeric(precision=20, scale=6), nullable=False),
        sa.Column("effective_from_month", sa.String(length=7), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["card_id"], ["credit_cards.id"], name=op.f("fk_credit_card_point_value_history_card_id_credit_cards"), ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_credit_card_point_value_history")),
        sa.UniqueConstraint("card_id", "currency_slot", "effective_from_month", name="uq_cc_pv_card_slot_month"),
    )
    op.create_index(op.f("ix_credit_card_point_value_history_card_id"), "credit_card_point_value_history", ["card_id"], unique=False)

    op.create_table(
        "credit_card_monthly_logs",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("card_id", sa.Integer(), nullable=False),
        sa.Column("year_month", sa.String(length=7), nullable=False),
        sa.Column("total_debits", sa.Numeric(precision=20, scale=6), nullable=False),
        sa.Column("reward_points_earned", sa.Numeric(precision=20, scale=6), nullable=False),
        sa.Column("secondary_coins_earned", sa.Numeric(precision=20, scale=6), nullable=False),
        sa.Column("cashback_earned_inr", sa.Numeric(precision=20, scale=6), nullable=False),
        sa.Column("reward_points_given_to_friends", sa.Numeric(precision=20, scale=6), nullable=False),
        sa.Column("cashback_given_to_friends_inr", sa.Numeric(precision=20, scale=6), nullable=False),
        sa.Column("annual_fee_charged_inr", sa.Numeric(precision=20, scale=6), nullable=False),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["card_id"], ["credit_cards.id"], name=op.f("fk_credit_card_monthly_logs_card_id_credit_cards"), ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_credit_card_monthly_logs")),
        sa.UniqueConstraint("card_id", "year_month", name="uq_cc_log_card_ym"),
    )
    op.create_index(op.f("ix_credit_card_monthly_logs_card_id"), "credit_card_monthly_logs", ["card_id"], unique=False)
    op.create_index(op.f("ix_credit_card_monthly_logs_year_month"), "credit_card_monthly_logs", ["year_month"], unique=False)

    op.create_table(
        "credit_card_milestones",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("card_id", sa.Integer(), nullable=False),
        sa.Column("label", sa.String(length=150), nullable=False),
        sa.Column("target_spend", sa.Numeric(precision=20, scale=6), nullable=False),
        sa.Column("period_type", sa.String(length=30), nullable=False),
        sa.Column("reward_description", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["card_id"], ["credit_cards.id"], name=op.f("fk_credit_card_milestones_card_id_credit_cards"), ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_credit_card_milestones")),
    )
    op.create_index(op.f("ix_credit_card_milestones_card_id"), "credit_card_milestones", ["card_id"], unique=False)

    # --- Vehicles ---
    op.create_table(
        "vehicles",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("registration_no", sa.String(length=30), nullable=False),
        sa.Column("make", sa.String(length=60), nullable=False),
        sa.Column("model", sa.String(length=60), nullable=False),
        sa.Column("year", sa.Integer(), nullable=True),
        sa.Column("fuel_type", sa.String(length=20), nullable=False),
        sa.Column("tank_capacity", sa.Numeric(precision=10, scale=3), nullable=True),
        sa.Column("purchase_date", sa.Date(), nullable=True),
        sa.Column("purchase_odometer", sa.Numeric(precision=12, scale=2), nullable=False),
        sa.Column("is_archived", sa.Boolean(), nullable=False),
        sa.Column("metadata_json", sa.JSON(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name=op.f("fk_vehicles_user_id_users"), ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_vehicles")),
    )
    op.create_index(op.f("ix_vehicles_user_id"), "vehicles", ["user_id"], unique=False)

    op.create_table(
        "fuel_logs",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("vehicle_id", sa.Integer(), nullable=False),
        sa.Column("date", sa.Date(), nullable=False),
        sa.Column("odometer", sa.Numeric(precision=12, scale=2), nullable=False),
        sa.Column("litres", sa.Numeric(precision=12, scale=4), nullable=False),
        sa.Column("total_cost", sa.Numeric(precision=20, scale=6), nullable=False),
        sa.Column("price_per_litre", sa.Numeric(precision=12, scale=4), nullable=False),
        sa.Column("is_full_tank", sa.Boolean(), nullable=False),
        sa.Column("missed_previous_fill", sa.Boolean(), nullable=False),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["vehicle_id"], ["vehicles.id"], name=op.f("fk_fuel_logs_vehicle_id_vehicles"), ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_fuel_logs")),
    )
    op.create_index(op.f("ix_fuel_logs_vehicle_id"), "fuel_logs", ["vehicle_id"], unique=False)
    op.create_index(op.f("ix_fuel_logs_date"), "fuel_logs", ["date"], unique=False)

    op.create_table(
        "fastag_logs",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("vehicle_id", sa.Integer(), nullable=False),
        sa.Column("date", sa.Date(), nullable=False),
        sa.Column("entry_type", sa.String(length=30), nullable=False),
        sa.Column("description", sa.String(length=200), nullable=False),
        sa.Column("amount", sa.Numeric(precision=20, scale=6), nullable=False),
        sa.Column("pass_expiry_date", sa.Date(), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["vehicle_id"], ["vehicles.id"], name=op.f("fk_fastag_logs_vehicle_id_vehicles"), ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_fastag_logs")),
    )
    op.create_index(op.f("ix_fastag_logs_vehicle_id"), "fastag_logs", ["vehicle_id"], unique=False)
    op.create_index(op.f("ix_fastag_logs_date"), "fastag_logs", ["date"], unique=False)

    op.create_table(
        "service_visits",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("vehicle_id", sa.Integer(), nullable=False),
        sa.Column("date", sa.Date(), nullable=False),
        sa.Column("odometer", sa.Numeric(precision=12, scale=2), nullable=False),
        sa.Column("title", sa.String(length=150), nullable=False),
        sa.Column("workshop", sa.String(length=120), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["vehicle_id"], ["vehicles.id"], name=op.f("fk_service_visits_vehicle_id_vehicles"), ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_service_visits")),
    )
    op.create_index(op.f("ix_service_visits_vehicle_id"), "service_visits", ["vehicle_id"], unique=False)
    op.create_index(op.f("ix_service_visits_date"), "service_visits", ["date"], unique=False)

    op.create_table(
        "service_line_items",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("visit_id", sa.Integer(), nullable=False),
        sa.Column("component_key", sa.String(length=60), nullable=True),
        sa.Column("item_type", sa.String(length=30), nullable=False),
        sa.Column("description", sa.String(length=200), nullable=False),
        sa.Column("amount", sa.Numeric(precision=20, scale=6), nullable=False),
        sa.ForeignKeyConstraint(["visit_id"], ["service_visits.id"], name=op.f("fk_service_line_items_visit_id_service_visits"), ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_service_line_items")),
    )
    op.create_index(op.f("ix_service_line_items_visit_id"), "service_line_items", ["visit_id"], unique=False)
    op.create_index(op.f("ix_service_line_items_component_key"), "service_line_items", ["component_key"], unique=False)

    op.create_table(
        "vehicle_accessories",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("vehicle_id", sa.Integer(), nullable=False),
        sa.Column("item_name", sa.String(length=150), nullable=False),
        sa.Column("date", sa.Date(), nullable=False),
        sa.Column("amount", sa.Numeric(precision=20, scale=6), nullable=False),
        sa.Column("category", sa.String(length=60), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["vehicle_id"], ["vehicles.id"], name=op.f("fk_vehicle_accessories_vehicle_id_vehicles"), ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_vehicle_accessories")),
    )
    op.create_index(op.f("ix_vehicle_accessories_vehicle_id"), "vehicle_accessories", ["vehicle_id"], unique=False)
    op.create_index(op.f("ix_vehicle_accessories_date"), "vehicle_accessories", ["date"], unique=False)

    op.create_table(
        "vehicle_shared_reimbursements",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("vehicle_id", sa.Integer(), nullable=False),
        sa.Column("date", sa.Date(), nullable=False),
        sa.Column("payer_name", sa.String(length=120), nullable=True),
        sa.Column("description", sa.String(length=200), nullable=True),
        sa.Column("amount", sa.Numeric(precision=20, scale=6), nullable=False),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["vehicle_id"], ["vehicles.id"], name=op.f("fk_vehicle_shared_reimbursements_vehicle_id_vehicles"), ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_vehicle_shared_reimbursements")),
    )
    op.create_index(op.f("ix_vehicle_shared_reimbursements_vehicle_id"), "vehicle_shared_reimbursements", ["vehicle_id"], unique=False)
    op.create_index(op.f("ix_vehicle_shared_reimbursements_date"), "vehicle_shared_reimbursements", ["date"], unique=False)

    op.create_table(
        "vehicle_notes",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("vehicle_id", sa.Integer(), nullable=False),
        sa.Column("title", sa.String(length=150), nullable=False),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("tag", sa.String(length=40), nullable=True),
        sa.Column("is_pinned", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["vehicle_id"], ["vehicles.id"], name=op.f("fk_vehicle_notes_vehicle_id_vehicles"), ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_vehicle_notes")),
    )
    op.create_index(op.f("ix_vehicle_notes_vehicle_id"), "vehicle_notes", ["vehicle_id"], unique=False)


def downgrade() -> None:
    op.drop_index(op.f("ix_vehicle_notes_vehicle_id"), table_name="vehicle_notes")
    op.drop_table("vehicle_notes")
    op.drop_index(op.f("ix_vehicle_shared_reimbursements_date"), table_name="vehicle_shared_reimbursements")
    op.drop_index(op.f("ix_vehicle_shared_reimbursements_vehicle_id"), table_name="vehicle_shared_reimbursements")
    op.drop_table("vehicle_shared_reimbursements")
    op.drop_index(op.f("ix_vehicle_accessories_date"), table_name="vehicle_accessories")
    op.drop_index(op.f("ix_vehicle_accessories_vehicle_id"), table_name="vehicle_accessories")
    op.drop_table("vehicle_accessories")
    op.drop_index(op.f("ix_service_line_items_component_key"), table_name="service_line_items")
    op.drop_index(op.f("ix_service_line_items_visit_id"), table_name="service_line_items")
    op.drop_table("service_line_items")
    op.drop_index(op.f("ix_service_visits_date"), table_name="service_visits")
    op.drop_index(op.f("ix_service_visits_vehicle_id"), table_name="service_visits")
    op.drop_table("service_visits")
    op.drop_index(op.f("ix_fastag_logs_date"), table_name="fastag_logs")
    op.drop_index(op.f("ix_fastag_logs_vehicle_id"), table_name="fastag_logs")
    op.drop_table("fastag_logs")
    op.drop_index(op.f("ix_fuel_logs_date"), table_name="fuel_logs")
    op.drop_index(op.f("ix_fuel_logs_vehicle_id"), table_name="fuel_logs")
    op.drop_table("fuel_logs")
    op.drop_index(op.f("ix_vehicles_user_id"), table_name="vehicles")
    op.drop_table("vehicles")
    op.drop_index(op.f("ix_credit_card_milestones_card_id"), table_name="credit_card_milestones")
    op.drop_table("credit_card_milestones")
    op.drop_index(op.f("ix_credit_card_monthly_logs_year_month"), table_name="credit_card_monthly_logs")
    op.drop_index(op.f("ix_credit_card_monthly_logs_card_id"), table_name="credit_card_monthly_logs")
    op.drop_table("credit_card_monthly_logs")
    op.drop_index(op.f("ix_credit_card_point_value_history_card_id"), table_name="credit_card_point_value_history")
    op.drop_table("credit_card_point_value_history")
    op.drop_index(op.f("ix_credit_cards_status"), table_name="credit_cards")
    op.drop_index(op.f("ix_credit_cards_holder_id"), table_name="credit_cards")
    op.drop_index(op.f("ix_credit_cards_user_id"), table_name="credit_cards")
    op.drop_table("credit_cards")
