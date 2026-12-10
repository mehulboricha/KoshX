"""mf_catalog and mf_watchlist tables for MF research and quant screener

Revision ID: 9f7a3b4c6d5e
Revises: 8e6f2a3b5c4d
Create Date: 2026-12-10 10:40:00.000000

"""
from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "9f7a3b4c6d5e"
down_revision: Union[str, Sequence[str], None] = "8e6f2a3b5c4d"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "mf_catalog",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("scheme_code", sa.String(length=20), nullable=False),
        sa.Column("isin_growth", sa.String(length=24), nullable=True),
        sa.Column("isin_reinvest", sa.String(length=24), nullable=True),
        sa.Column("scheme_name", sa.String(length=300), nullable=False),
        sa.Column("amc", sa.String(length=160), nullable=True),
        sa.Column("broad_category", sa.String(length=64), nullable=True),
        sa.Column("sebi_category", sa.String(length=120), nullable=True),
        sa.Column("plan", sa.String(length=20), nullable=False),
        sa.Column("option", sa.String(length=20), nullable=False),
        sa.Column("latest_nav", sa.Numeric(precision=20, scale=4), nullable=True),
        sa.Column("nav_date", sa.Date(), nullable=True),
        sa.Column("kuvera_code", sa.String(length=40), nullable=True),
        sa.Column("return_1y", sa.Float(), nullable=True),
        sa.Column("return_3y", sa.Float(), nullable=True),
        sa.Column("return_5y", sa.Float(), nullable=True),
        sa.Column("return_inception", sa.Float(), nullable=True),
        sa.Column("volatility", sa.Float(), nullable=True),
        sa.Column("expense_ratio", sa.Float(), nullable=True),
        sa.Column("aum_cr", sa.Float(), nullable=True),
        sa.Column("fund_manager", sa.Text(), nullable=True),
        sa.Column("fund_rating", sa.Integer(), nullable=True),
        sa.Column("crisil_rating", sa.String(length=64), nullable=True),
        sa.Column("inception_date", sa.Date(), nullable=True),
        sa.Column("portfolio_turnover", sa.Float(), nullable=True),
        sa.Column("quant_score", sa.Float(), nullable=True),
        sa.Column("details_json", sa.JSON(), nullable=True),
        sa.Column("holdings_json", sa.JSON(), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_mf_catalog_amc"), "mf_catalog", ["amc"], unique=False)
    op.create_index(op.f("ix_mf_catalog_broad_category"), "mf_catalog", ["broad_category"], unique=False)
    op.create_index(op.f("ix_mf_catalog_isin_growth"), "mf_catalog", ["isin_growth"], unique=False)
    op.create_index(op.f("ix_mf_catalog_kuvera_code"), "mf_catalog", ["kuvera_code"], unique=False)
    op.create_index(op.f("ix_mf_catalog_option"), "mf_catalog", ["option"], unique=False)
    op.create_index(op.f("ix_mf_catalog_plan"), "mf_catalog", ["plan"], unique=False)
    op.create_index(op.f("ix_mf_catalog_scheme_code"), "mf_catalog", ["scheme_code"], unique=True)
    op.create_index(op.f("ix_mf_catalog_scheme_name"), "mf_catalog", ["scheme_name"], unique=False)
    op.create_index(op.f("ix_mf_catalog_sebi_category"), "mf_catalog", ["sebi_category"], unique=False)

    op.create_table(
        "mf_watchlist",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("scheme_code", sa.String(length=20), nullable=False),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", "scheme_code", name="uq_mf_watchlist_user_scheme"),
    )
    op.create_index(op.f("ix_mf_watchlist_scheme_code"), "mf_watchlist", ["scheme_code"], unique=False)
    op.create_index(op.f("ix_mf_watchlist_user_id"), "mf_watchlist", ["user_id"], unique=False)


def downgrade() -> None:
    op.drop_index(op.f("ix_mf_watchlist_user_id"), table_name="mf_watchlist")
    op.drop_index(op.f("ix_mf_watchlist_scheme_code"), table_name="mf_watchlist")
    op.drop_table("mf_watchlist")
    op.drop_index(op.f("ix_mf_catalog_sebi_category"), table_name="mf_catalog")
    op.drop_index(op.f("ix_mf_catalog_scheme_name"), table_name="mf_catalog")
    op.drop_index(op.f("ix_mf_catalog_scheme_code"), table_name="mf_catalog")
    op.drop_index(op.f("ix_mf_catalog_plan"), table_name="mf_catalog")
    op.drop_index(op.f("ix_mf_catalog_option"), table_name="mf_catalog")
    op.drop_index(op.f("ix_mf_catalog_kuvera_code"), table_name="mf_catalog")
    op.drop_index(op.f("ix_mf_catalog_isin_growth"), table_name="mf_catalog")
    op.drop_index(op.f("ix_mf_catalog_broad_category"), table_name="mf_catalog")
    op.drop_index(op.f("ix_mf_catalog_amc"), table_name="mf_catalog")
    op.drop_table("mf_catalog")
