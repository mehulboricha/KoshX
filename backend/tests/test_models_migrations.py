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
    tables = await conn.run_sync(lambda sync_conn: set(inspect(sync_conn).get_table_names()))
    expected = {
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
        "taxes_paid",
        "fy_tax_rules",
        "daily_valuation_cache",
        "sync_logs",
        "app_settings",
        "users",
        "audit_logs",
        "mf_catalog",
        "mf_watchlist",
    }
    assert expected.issubset(tables)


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
