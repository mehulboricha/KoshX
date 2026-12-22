from __future__ import annotations

import httpx
import pytest
from sqlalchemy import inspect
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.main import create_app


@pytest.mark.asyncio
async def test_all_tables_exist(db_session: AsyncSession) -> None:
    conn = await db_session.connection()
    main_tables = await conn.run_sync(lambda sync_conn: set(inspect(sync_conn).get_table_names()))
    cache_tables = await conn.run_sync(lambda sync_conn: set(inspect(sync_conn).get_table_names(schema="cache_db")))

    expected_main = {
        "holders",
        "assets",
        "price_history",
        "transactions",
        "cas_type_rules",
        "bank_accounts",
        "manual_balances",
        "fixed_deposits",
        "ppf_epf_accounts",
        "ppf_epf_ledger",
        "loans",
        "loan_rate_changes",
        "loan_prepayments",
        "goals",
        "goal_allocations",
        "tax_manual_incomes",
        "recurring_incomes",
        "taxes_paid",
        "fy_tax_rules",
        "credit_cards",
        "credit_card_point_value_history",
        "credit_card_monthly_logs",
        "credit_card_milestones",
        "vehicles",
        "fuel_logs",
        "fastag_logs",
        "service_visits",
        "service_line_items",
        "vehicle_accessories",
        "vehicle_shared_reimbursements",
        "vehicle_notes",
        "app_settings",
        "users",
        "audit_logs",
        "mf_watchlist",
    }
    expected_cache = {
        "daily_valuation_cache",
        "sync_logs",
        "mf_catalog",
        "response_cache",
    }
    assert expected_main.issubset(main_tables)
    assert expected_cache.issubset(cache_tables)
    assert expected_cache.isdisjoint(main_tables)


@pytest.mark.asyncio
async def test_health_endpoint(db_session: AsyncSession) -> None:
    app = create_app()

    async def _override_db():
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.get("/api/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert body["timezone"] == "Asia/Kolkata"
    assert body["sqlite_journal_mode"] == "wal"
