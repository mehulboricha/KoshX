from __future__ import annotations

import json
from datetime import timedelta

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.database import get_db
from app.engine.tax_rules import today_ist
from app.main import create_app
from app.models import User


@pytest.mark.asyncio
async def test_cas_import_and_portfolio_end_to_end(db_session: AsyncSession) -> None:
    app = create_app()

    async def _override_db():
        yield db_session

    async def _override_user():
        return await db_session.get(User, 1)

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_current_user] = _override_user
    transport = httpx.ASGITransport(app=app)

    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        # 1. Import CAS JSON containing PAN, Purchase, Dividend Reinvest (0 amount), and Reversal
        today = today_ist()
        old_buy = (today - timedelta(days=400)).isoformat()
        upcoming_buy = (today - timedelta(days=335)).isoformat()

        cas_json = {
            "investor_info": {"name": "Rohan Verma"},
            "folios": [
                {
                    "pan": "ABCDE9999Z",
                    "folio": "9012345",
                    "amc": "PPFAS Mutual Fund",
                    "schemes": [
                        {
                            "scheme": "Parag Parikh Flexi Cap Direct Growth",
                            "amfi": "122639",
                            "isin": "INF879O01027",
                            "type": "EQUITY",
                            "transactions": [
                                {"date": old_buy, "type": "PURCHASE", "units": "100", "nav": "60", "amount": "6000"},
                                {"date": upcoming_buy, "type": "PURCHASE_SIP", "units": "50", "nav": "70", "amount": "3500"},
                                {"date": upcoming_buy, "type": "DIVIDEND_REINVEST", "units": "10", "nav": "70", "amount": "0"},
                                {"date": upcoming_buy, "type": "STT_TAX", "units": "0", "nav": "0", "amount": "5"},
                            ],
                        }
                    ],
                }
            ],
        }

        resp = await client.post(
            "/api/cas/import",
            files={"file": ("cas.json", json.dumps(cas_json), "application/json")},
        )
        assert resp.status_code == 200
        imp = resp.json()
        assert imp["transactions_imported"] == 3
        assert imp["skipped_ignored"] == 1
        assert imp["created_holders"] == ["ABCDE9999Z"]

        # Re-importing identical CAS deduplicates cleanly
        resp2 = await client.post(
            "/api/cas/import",
            files={"file": ("cas.json", json.dumps(cas_json), "application/json")},
        )
        assert resp2.status_code == 200
        assert resp2.json()["transactions_imported"] == 0
        assert resp2.json()["skipped_duplicates"] == 3

        # 2. Add NAV history & Nifty 50 benchmark for valuation + PME
        assets_resp = await client.get("/api/assets")
        mf_asset = assets_resp.json()[0]
        await client.post(
            f"/api/assets/{mf_asset['id']}/prices",
            json=[
                {"date": old_buy, "price": "60.0"},
                {"date": upcoming_buy, "price": "70.0"},
                {"date": today.isoformat(), "price": "90.0"},
            ],
        )
        bench_resp = await client.post(
            "/api/assets",
            json={
                "asset_class": "BENCHMARK",
                "symbol_or_amfi_code": "^NSEI",
                "name": "Nifty 50",
                "equity_pct": 100,
                "debt_pct": 0,
                "gold_pct": 0,
            },
        )
        bench_id = bench_resp.json()["id"]
        await client.post(
            f"/api/assets/{bench_id}/prices",
            json=[
                {"date": old_buy, "price": "20000"},
                {"date": upcoming_buy, "price": "22000"},
                {"date": today.isoformat(), "price": "24000"},
            ],
        )

        # 3. Verify MF Holdings
        mf_hold = (await client.get("/api/mutual-funds/holdings")).json()["holdings"]
        assert len(mf_hold) == 1
        assert mf_hold[0]["units"] == 160.0
        assert mf_hold[0]["current_value"] == 14400.0
        assert mf_hold[0]["invested_amount"] == 10200.0  # 6000 + 3500 + 700 (dividend reinvest)

        # 4. Verify Deep-Dive & PME
        deep = (await client.get(f"/api/mutual-funds/{mf_asset['id']}/deep-dive")).json()
        assert len(deep["lots"]) == 3
        assert deep["pme"] is not None
        assert deep["pme"]["scheme_xirr_pct"] > deep["pme"]["benchmark_xirr_pct"]

        # 5. Verify LTCG Harvesting Workbench (100 units eligible, 60 units upcoming within 60 days)
        harv = (await client.get("/api/mutual-funds/ltcg-harvesting")).json()
        assert len(harv["eligible_lots"]) == 1
        assert harv["eligible_lots"][0]["units"] == 100.0
        assert len(harv["upcoming_ltcg_lots"]) == 2
        assert harv["total_eligible_ltcg"] == 3000.0

        # 6. Verify Demo Seed endpoint + Gold summary
        summary = (await client.get("/api/portfolio/summary")).json()
        assert summary["kpis"]["total_net_worth"] == 14400.0


@pytest.mark.asyncio
async def test_demo_seed_and_gold_summary(db_session: AsyncSession) -> None:
    app = create_app()

    async def _override_db():
        yield db_session

    async def _override_user():
        return await db_session.get(User, 1)

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_current_user] = _override_user
    transport = httpx.ASGITransport(app=app)

    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        seed = (await client.post("/api/demo/seed")).json()
        assert seed["seeded"] is True

        gold = (await client.get("/api/gold/summary")).json()
        assert gold["ibja_999_price"] > 0
        assert len(gold["sgb_tranches"]) == 1
        assert gold["sgb_tranches"][0]["true_xirr_pct"] is not None
        assert len(gold["physical_gold"]) == 1
        assert len(gold["gold_etfs"]) == 1
        assert gold["total_24k_grams"] > 0
