from __future__ import annotations

from datetime import date

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.database import get_db
from app.main import create_app
from app.models import DailyValuationCache, User


@pytest.mark.asyncio
async def test_phase3_wealth_cache_and_fy_snapshots(db_session: AsyncSession) -> None:
    app = create_app()

    async def _override_db():
        yield db_session

    async def _override_user():
        return await db_session.get(User, 1)

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_current_user] = _override_user
    transport = httpx.ASGITransport(app=app)

    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        # Seed rich multi-PAN family data
        seed = (await client.post("/api/demo/seed")).json()
        assert seed["seeded"] is True

        # 1. Bank accounts & Quick-Update Grid (preserves history)
        banks = (await client.get("/api/bank-accounts")).json()
        assert len(banks["accounts"]) == 2
        acct1_id = banks["accounts"][0]["id"]
        await client.post(
            "/api/bank-accounts/quick-balances",
            json={
                "as_of_date": "2026-12-01",
                "entries": [{"account_id": acct1_id, "as_of_date": "2026-12-01", "balance": "300000"}],
            },
        )
        banks_after = (await client.get("/api/bank-accounts")).json()
        assert len(banks_after["accounts"][0]["history"]) >= 3

        # 2. Fixed Deposits & DICGC ₹5L bank exposure warning (HDFC savings + HDFC FD > 5L)
        fds = (await client.get("/api/fixed-deposits")).json()
        assert len(fds["deposits"]) == 2
        assert len(fds["dicgc_warnings"]) >= 1
        assert fds["dicgc_warnings"][0]["bank"] == "HDFC BANK"

        # 3. PPF/EPF
        ppf = (await client.get("/api/ppf-epf")).json()
        assert ppf["total_balance"] == 310650.0

        # 4. NPS
        nps = (await client.get("/api/nps/summary")).json()
        assert len(nps["schemes"]) == 2
        assert nps["total_value"] > nps["total_invested"]

        # 5. Loans & Interactive Prepayment Simulator
        loans = (await client.get("/api/loans")).json()
        assert len(loans["loans"]) == 1
        loan_id = loans["loans"][0]["id"]
        sim = (
            await client.post(
                f"/api/loans/{loan_id}/simulate",
                json={
                    "extra_monthly_emi": "5000",
                    "annual_step_up_pct": 5.0,
                    "lump_sum_amount": "200000",
                    "mode": "REDUCE_TENURE",
                },
            )
        ).json()
        assert sim["interest_saved"] > 0
        assert sim["months_saved"] > 0

        # 6. Goals & Nominee Matrix
        goals = (await client.get("/api/goals")).json()
        assert len(goals["goals"]) == 1
        assert goals["goals"][0]["current_funded"] > 0

        nominees = (await client.get("/api/nominees")).json()
        assert nominees["missing_count"] >= 1
        missing_entry = next(e for e in nominees["entries"] if e["is_missing"])
        await client.patch(
            "/api/nominees",
            json={
                "entity_type": missing_entry["entity_type"],
                "entity_id": missing_entry["entity_id"],
                "nominee_name": "Priya Sharma",
            },
        )
        nominees_after = (await client.get("/api/nominees")).json()
        assert nominees_after["missing_count"] < nominees["missing_count"]

        # 7. Daily Valuation Cache + PAN Timeline + Auto-Invalidation
        pan_tl = (await client.get("/api/portfolio/pan-timeline")).json()
        assert len(pan_tl["holders"]) == 2
        assert len(pan_tl["series"]) > 5

        cache_count_before = (
            await db_session.execute(select(func.count(DailyValuationCache.id)))
        ).scalar_one()
        assert cache_count_before > 0

        # Adding a transaction on 2026-01-01 must invalidate cached dates >= 2026-01-01
        holders = (await client.get("/api/holders")).json()
        assets = (await client.get("/api/assets?asset_class=MF")).json()
        await client.post(
            "/api/transactions",
            json={
                "holder_id": holders[0]["id"],
                "asset_id": assets[0]["id"],
                "folio_or_ref": "10293847",
                "date": "2026-01-01",
                "type": "BUY",
                "units": "10",
                "nav_or_price": "90",
                "amount": "900",
            },
        )
        max_cached_after = (
            await db_session.execute(select(func.max(DailyValuationCache.date)))
        ).scalar_one_or_none()
        # Either all points >= 2026-01-01 for that holder+asset were removed, or re-verified
        rem_for_pair = (
            await db_session.execute(
                select(func.count(DailyValuationCache.id)).where(
                    DailyValuationCache.holder_id == holders[0]["id"],
                    DailyValuationCache.asset_id == assets[0]["id"],
                    DailyValuationCache.date >= date(2026, 1, 1),
                )
            )
        ).scalar_one()
        assert rem_for_pair == 0
        assert max_cached_after is None or max_cached_after >= date(2021, 1, 1)

        # 8. March 31 FY-End Net Worth Matrix
        fy_res = (await client.get("/api/fy-snapshots")).json()
        assert len(fy_res["snapshots"]) >= 3
        # Verify snapshots include March 31 dates and YoY growth attribution on subsequent years
        mar31_snaps = [s for s in fy_res["snapshots"] if not s["is_ytd"]]
        assert all(s["as_of_date"].endswith("-03-31") for s in mar31_snaps)
        assert fy_res["snapshots"][1]["yoy_growth_inr"] is not None
        assert fy_res["snapshots"][1]["market_gains_and_interest"] is not None
