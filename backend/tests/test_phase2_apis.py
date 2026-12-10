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


@pytest.mark.asyncio
async def test_mf_holdings_scheme_groups_multi_holder(db_session: AsyncSession) -> None:
    from decimal import Decimal

    from app.models import Asset, Holder, PriceHistory, Transaction

    user = User(email="groups@koshx.local", name="Group Test", password_hash="x", role="USER", is_active=True)
    db_session.add(user)
    await db_session.flush()

    h1 = Holder(user_id=user.id, name="Member One", pan="AAAAB1111C", default_tax_regime="NEW")
    h2 = Holder(user_id=user.id, name="Member Two", pan="AAAAB2222D", default_tax_regime="NEW")
    db_session.add_all([h1, h2])
    await db_session.flush()

    asset = Asset(
        asset_class="MF",
        symbol_or_amfi_code="122639",
        name="Parag Parikh Flexi Cap Fund - Direct Plan Growth",
        equity_pct=Decimal("100"),
        debt_pct=Decimal("0"),
        gold_pct=Decimal("0"),
    )
    db_session.add(asset)
    await db_session.flush()

    db_session.add(PriceHistory(asset_id=asset.id, date=today_ist(), price=Decimal("100")))
    buy_dt = today_ist() - timedelta(days=365)
    db_session.add_all([
        Transaction(
            holder_id=h1.id,
            asset_id=asset.id,
            folio_or_ref="FOL-1",
            date=buy_dt,
            type="BUY",
            units=Decimal("100"),
            nav_or_price=Decimal("80"),
            amount=Decimal("8000"),
        ),
        Transaction(
            holder_id=h2.id,
            asset_id=asset.id,
            folio_or_ref="FOL-2",
            date=buy_dt,
            type="BUY",
            units=Decimal("50"),
            nav_or_price=Decimal("80"),
            amount=Decimal("4000"),
        ),
        Transaction(
            holder_id=h1.id,
            asset_id=asset.id,
            folio_or_ref="FOL-3",
            date=buy_dt,
            type="BUY",
            units=Decimal("50"),
            nav_or_price=Decimal("80"),
            amount=Decimal("4000"),
        ),
    ])
    await db_session.commit()

    app = create_app()

    async def _override_db():
        yield db_session

    async def _override_user():
        return user

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_current_user] = _override_user

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        res = (await client.get("/api/mutual-funds/holdings")).json()
        assert len(res["holdings"]) == 3
        assert len(res["scheme_groups"]) == 1
        grp = res["scheme_groups"][0]
        assert grp["folio_count"] == 3
        assert grp["holder_count"] == 2
        assert grp["units"] == 200.0
        assert grp["invested_amount"] == 16000.0
        assert grp["current_value"] == 20000.0
        assert grp["unrealized_gain"] == 4000.0
        assert grp["portfolio_weight_pct"] == 100.0
        assert grp["xirr_pct"] is not None and 24.0 <= grp["xirr_pct"] <= 26.0
        assert len(grp["folios"]) == 3


@pytest.mark.asyncio
async def test_preferences_window_xirr_and_gold_timeframes(db_session: AsyncSession) -> None:
    user1 = await db_session.get(User, 1)
    user2 = User(email="prefs2@koshx.local", name="Prefs Two", password_hash="x", role="USER", is_active=True)
    db_session.add(user2)
    await db_session.commit()
    await db_session.refresh(user2)

    active_user = user1
    app = create_app()

    async def _override_db():
        yield db_session

    async def _override_user():
        return active_user

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_current_user] = _override_user

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        # Seed demo data for user1
        seed = await client.post("/api/demo/seed")
        assert seed.status_code == 200

        # 1. Per-user UI preferences GET / PUT partial merge & user isolation
        init_prefs = (await client.get("/api/system/preferences")).json()
        assert init_prefs["preferences"] == {}

        r1 = (await client.put("/api/system/preferences", json={"preferences": {"dashboard_timeframe": "1Y", "gold_chart_mode": "PORTFOLIO"}})).json()
        assert r1["preferences"]["dashboard_timeframe"] == "1Y"
        assert r1["preferences"]["gold_chart_mode"] == "PORTFOLIO"

        r2 = (await client.put("/api/system/preferences", json={"preferences": {"pan_timeframe": "3Y"}})).json()
        assert r2["preferences"]["dashboard_timeframe"] == "1Y"
        assert r2["preferences"]["pan_timeframe"] == "3Y"

        active_user = user2
        u2_prefs = (await client.get("/api/system/preferences")).json()
        assert u2_prefs["preferences"] == {}

        # Switch back to user1 for analytics endpoints
        active_user = user1

        # 2. Dashboard summary timeline_stats, timeframe filtering & 1D KPI changes
        summary = (await client.get("/api/portfolio/summary?timeframe=1Y")).json()
        assert "timeline_stats" in summary
        ts = summary["timeline_stats"]
        assert ts["timeframe"] == "1Y"
        assert ts["days"] > 0
        kpis = summary["kpis"]
        assert "net_worth_1d_change" in kpis
        assert "current_value_1d_change" in kpis
        assert kpis["current_xirr_1d_change_pct"] is not None
        assert kpis["all_time_xirr_1d_change_pct"] is not None

        # 3. PAN timeline with timeframe, holders_mkt, and holder_cash_flows
        pan_tl = (await client.get("/api/portfolio/pan-timeline?timeframe=1Y")).json()
        assert pan_tl["timeframe"] == "1Y"
        assert len(pan_tl["series"]) >= 1
        assert "holders_mkt" in pan_tl["series"][0]
        assert "holder_cash_flows" in pan_tl
        assert len(pan_tl["holder_cash_flows"]) >= 1

        # 4. Gold & SGB summary with timeframe, portfolio curve & XIRR metrics
        gold = (await client.get("/api/gold/summary?timeframe=1Y")).json()
        assert gold["timeframe"] == "1Y"
        assert gold["total_invested_inr"] > 0
        assert gold["combined_xirr_pct"] is not None
        assert gold["sgb_xirr_pct"] is not None
        assert len(gold["gold_portfolio_series"]) >= 2

        # 5. MF deep-dive includes cash_flows for client window XIRR
        holdings = (await client.get("/api/mutual-funds/holdings")).json()["holdings"]
        mf_asset_id = holdings[0]["asset_id"]
        dd = (await client.get(f"/api/mutual-funds/{mf_asset_id}/deep-dive")).json()
        assert "cash_flows" in dd
        assert len(dd["cash_flows"]) >= 1


@pytest.mark.asyncio
async def test_pan_timeline_no_dip_on_sparse_partial_cache_dates(db_session: AsyncSession) -> None:
    from datetime import timedelta
    from decimal import Decimal

    from sqlalchemy import delete

    from app.models import Asset, DailyValuationCache, Holder, PriceHistory, Transaction
    from app.services.valuation_cache import compute_pan_timeline, ensure_valuation_cache

    today = today_ist()
    d0 = today - timedelta(days=20)
    d_mid = today - timedelta(days=2)

    u = User(email="nodip@koshx.local", name="No Dip", password_hash="x", role="USER", is_active=True)
    db_session.add(u)
    await db_session.flush()
    h = Holder(user_id=u.id, name="Holder A", pan="NODIP1234A")
    a1 = Asset(asset_class="MF", symbol_or_amfi_code="880001", name="Scheme One")
    a2 = Asset(asset_class="MF", symbol_or_amfi_code="880002", name="Scheme Two")
    db_session.add_all([h, a1, a2])
    await db_session.flush()

    db_session.add_all([
        PriceHistory(asset_id=a1.id, date=d0, price=Decimal("100"), source="AMFI"),
        PriceHistory(asset_id=a1.id, date=today, price=Decimal("105"), source="AMFI"),
        PriceHistory(asset_id=a2.id, date=d0, price=Decimal("100"), source="AMFI"),
        PriceHistory(asset_id=a2.id, date=today, price=Decimal("105"), source="AMFI"),
        Transaction(holder_id=h.id, asset_id=a1.id, folio_or_ref="F1", date=d0, type="BUY", units=Decimal("1000"), nav_or_price=Decimal("100"), amount=Decimal("100000")),
        Transaction(holder_id=h.id, asset_id=a2.id, folio_or_ref="F2", date=d0, type="BUY", units=Decimal("2000"), nav_or_price=Decimal("100"), amount=Decimal("200000")),
    ])
    await db_session.commit()

    await ensure_valuation_cache(db_session, end_date=today)
    # Inject a partial-asset cache date on d_mid for ONLY a1 (simulating single-asset invalidation/day sync)
    await db_session.execute(
        delete(DailyValuationCache).where(DailyValuationCache.date == d_mid)
    )
    db_session.add(
        DailyValuationCache(
            holder_id=h.id,
            asset_id=a1.id,
            date=d_mid,
            units=Decimal("1000"),
            nav_or_price=Decimal("100"),
            invested_value=Decimal("100000"),
            market_value=Decimal("100000"),
            unrealized_gain=Decimal("0"),
        )
    )
    await db_session.commit()

    tl = await compute_pan_timeline(db_session, timeframe="ALL", user_id=u.id)
    vals = [pt["consolidated"] for pt in tl["series"]]
    # Total market value starts >= 300,000 and must NEVER plunge to 100,000 on d_mid
    assert min(vals) >= 300000.0
    assert max(vals) >= 315000.0
