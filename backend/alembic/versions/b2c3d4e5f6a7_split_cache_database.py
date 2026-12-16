"""split regenerable cache tables into attached cache database

Revision ID: b2c3d4e5f6a7
Revises: a1b2c3d4e5f6
Create Date: 2026-12-16 16:35:00.000000

"""
from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

from app.database import CACHE_SCHEMA, ensure_cache_tables_sync

revision: str = "b2c3d4e5f6a7"
down_revision: Union[str, Sequence[str], None] = "a1b2c3d4e5f6"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _sqlite_main_table_exists(bind: sa.Connection, table_name: str) -> bool:
    row = bind.execute(
        sa.text("SELECT 1 FROM main.sqlite_master WHERE type='table' AND name = :name"),
        {"name": table_name},
    ).first()
    return row is not None


def upgrade() -> None:
    bind = op.get_bind()
    ensure_cache_tables_sync(bind)

    if bind.dialect.name == "sqlite":
        for table_name in ("mf_catalog", "daily_valuation_cache", "sync_logs"):
            if not _sqlite_main_table_exists(bind, table_name):
                continue
            cache_cnt = bind.execute(sa.text(f"SELECT COUNT(1) FROM {CACHE_SCHEMA}.{table_name}")).scalar() or 0
            if int(cache_cnt) == 0:
                main_cols = [
                    r[1]
                    for r in bind.execute(sa.text(f"PRAGMA main.table_info({table_name})")).fetchall()
                ]
                cache_cols = {
                    r[1]
                    for r in bind.execute(sa.text(f"PRAGMA {CACHE_SCHEMA}.table_info({table_name})")).fetchall()
                }
                common = [c for c in main_cols if c in cache_cols]
                if common:
                    col_list = ", ".join(common)
                    bind.execute(
                        sa.text(
                            f"INSERT INTO {CACHE_SCHEMA}.{table_name} ({col_list}) "
                            f"SELECT {col_list} FROM main.{table_name}"
                        )
                    )
            bind.execute(sa.text(f"DROP TABLE IF EXISTS main.{table_name}"))

        if _sqlite_main_table_exists(bind, "app_settings"):
            bind.execute(
                sa.text(
                    "DELETE FROM main.app_settings WHERE key LIKE 'rcache:%' OR key = 'perf_cache_epochs'"
                )
            )
    else:
        for table_name in ("daily_valuation_cache", "mf_catalog", "sync_logs"):
            op.execute(sa.text(f"DROP TABLE IF EXISTS {table_name}"))


def downgrade() -> None:
    bind = op.get_bind()
    op.create_table(
        "daily_valuation_cache",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("holder_id", sa.Integer(), nullable=False),
        sa.Column("asset_id", sa.Integer(), nullable=False),
        sa.Column("date", sa.Date(), nullable=False),
        sa.Column("units", sa.Numeric(precision=20, scale=6), nullable=False),
        sa.Column("nav_or_price", sa.Numeric(precision=20, scale=6), nullable=False),
        sa.Column("invested_value", sa.Numeric(precision=20, scale=6), nullable=False),
        sa.Column("market_value", sa.Numeric(precision=20, scale=6), nullable=False),
        sa.Column("unrealized_gain", sa.Numeric(precision=20, scale=6), nullable=False),
        sa.Column("computed_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_daily_val_cache_key", "daily_valuation_cache", ["holder_id", "asset_id", "date"], unique=True)
    op.create_table(
        "sync_logs",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("source", sa.String(length=40), nullable=False),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("assets_updated", sa.Integer(), nullable=False),
        sa.Column("prices_inserted", sa.Integer(), nullable=False),
        sa.Column("error_message", sa.Text(), nullable=True),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id"),
    )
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
        sa.UniqueConstraint("scheme_code"),
    )
    if bind.dialect.name == "sqlite":
        bind.execute(sa.text("SELECT 1"))
