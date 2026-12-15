from __future__ import annotations

import json
from datetime import date, timedelta
from decimal import Decimal
from pathlib import Path

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.database import create_engine_from_url, get_db
from app.engine.tax_rules import today_ist
from app.main import create_app
from app.models import Asset, Base, MfCatalog, PriceHistory
from app.models.cache import AppSetting
from app.services.auth import auth_rate_limiter


async def _setup_test_app(tmp_path: Path, name: str = "features.db"):
    db_file = tmp_path / name
    engine = create_engine_from_url(f"sqlite+aiosqlite:///{db_file}")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    session_factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)

    app = create_app()

    async def _override_db():
        async with session_factory() as s:
            yield s

    app.dependency_overrides[get_db] = _override_db
    return app, engine, session_factory


@pytest.mark.asyncio
async def test_mf_holdings_graph_1d_change_and_gold_1d_change(tmp_path: Path) -> None:
    app, engine, session_factory = await _setup_test_app(tmp_path, "mf_gold_1d.db")
    transport = httpx.ASGITransport(app=app)
    as_of = today_ist()
    prev_day = as_of - timedelta(days=1)
    buy_day = as_of - timedelta(days=20)

    try:
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            await client.post(
                "/api/auth/setup",
                json={"email": "admin@koshx.local", "name": "Admin", "password": "StrongAdminPassword!1"},
            )
            h = (
                await client.post(
                    "/api/holders",
                    json={"name": "Primary Holder", "pan": "ABCDE1234F", "default_tax_regime": "NEW"},
                )
            ).json()

            async with session_factory() as s:
                mf = Asset(
                    asset_class="MF",
                    symbol_or_amfi_code="122639",
                    name="Parag Parikh Flexi Cap Fund Direct Growth",
                    amc_or_issuer="PPFAS",
                    equity_pct=Decimal("100"),
                    debt_pct=Decimal("0"),
                    gold_pct=Decimal("0"),
                    tax_classification="EQUITY_65",
                )
                ibja = Asset(
                    asset_class="BENCHMARK",
                    symbol_or_amfi_code="IBJA_999",
                    name="IBJA 999 Pure Gold (per gram)",
                    amc_or_issuer="IBJA",
                    gold_pct=Decimal("100"),
                )
                sgb = Asset(
                    asset_class="SGB",
                    symbol_or_amfi_code="SGBTEST1",
                    name="SGB Test Series",
                    amc_or_issuer="RBI",
                    gold_pct=Decimal("100"),
                    metadata_json={"issue_date": buy_day.isoformat(), "issue_price": 6000, "coupon_rate": 0.025},
                )
                s.add_all([mf, ibja, sgb])
                await s.flush()

                s.add_all([
                    PriceHistory(asset_id=mf.id, date=buy_day, price=Decimal("100.00"), source="AMFI"),
                    PriceHistory(asset_id=mf.id, date=prev_day, price=Decimal("110.00"), source="AMFI"),
                    PriceHistory(asset_id=mf.id, date=as_of, price=Decimal("115.50"), source="AMFI"),
                    PriceHistory(asset_id=ibja.id, date=buy_day, price=Decimal("6000.00"), source="IBJA"),
                    PriceHistory(asset_id=ibja.id, date=prev_day, price=Decimal("7000.00"), source="IBJA"),
                    PriceHistory(asset_id=ibja.id, date=as_of, price=Decimal("7140.00"), source="IBJA"),
                ])
                await s.commit()
                mf_id = mf.id
                sgb_id = sgb.id

            await client.post(
                "/api/transactions",
                json={
                    "holder_id": h["id"],
                    "asset_id": mf_id,
                    "folio_or_ref": "FOLIO1",
                    "date": buy_day.isoformat(),
                    "type": "BUY",
                    "units": 100,
                    "nav_or_price": 100,
                    "amount": 10000,
                },
            )
            await client.post(
                "/api/transactions",
                json={
                    "holder_id": h["id"],
                    "asset_id": sgb_id,
                    "folio_or_ref": "SGB1",
                    "date": buy_day.isoformat(),
                    "type": "BUY",
                    "units": 10,
                    "nav_or_price": 6000,
                    "amount": 60000,
                },
            )

            mf_res = await client.get("/api/mutual-funds/holdings?timeframe=1M&include_exited=true&include_equity=true")
            assert mf_res.status_code == 200
            mf_data = mf_res.json()
            assert mf_data["summary"]["total_invested"] == pytest.approx(10000.0, abs=0.1)
            assert mf_data["summary"]["total_current_value"] == pytest.approx(11550.0, abs=0.1)
            # 100 units * (115.50 - 110.00) = +550.00 (+5.00%)
            assert mf_data["summary"]["value_1d_change"] == pytest.approx(550.0, abs=0.1)
            assert mf_data["summary"]["value_1d_change_pct"] == pytest.approx(5.0, abs=0.05)
            assert len(mf_data["timeline"]) >= 2
            assert mf_data["timeline_stats"]["timeframe"] == "1M"

            gold_res = await client.get("/api/gold/summary?timeframe=1Y")
            assert gold_res.status_code == 200
            gold_data = gold_res.json()
            # 10g * (7140 - 7000) = +1400.00 (+2.00%)
            assert gold_data["value_1d_change"] == pytest.approx(1400.0, abs=0.1)
            assert gold_data["value_1d_change_pct"] == pytest.approx(2.0, abs=0.05)
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_per_user_pin_lock_setup_verify_disable_and_rate_limit(tmp_path: Path) -> None:
    auth_rate_limiter.reset_all()
    app, engine, _ = await _setup_test_app(tmp_path, "pin_lock.db")
    transport = httpx.ASGITransport(app=app)
    try:
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            await client.post(
                "/api/auth/setup",
                json={"email": "admin@koshx.local", "name": "Admin", "password": "StrongAdminPassword!1"},
            )
            me0 = (await client.get("/api/auth/me")).json()
            assert me0["user"]["pin_enabled"] is False

            # Wrong account password rejected
            bad_setup = await client.post("/api/auth/pin/setup", json={"pin": "2580", "password": "WrongPassword!"})
            assert bad_setup.status_code == 401

            # Non-numeric PIN rejected
            non_digit = await client.post(
                "/api/auth/pin/setup",
                json={"pin": "abcd", "password": "StrongAdminPassword!1"},
            )
            assert non_digit.status_code == 422

            # Setup valid numeric PIN
            ok_setup = await client.post(
                "/api/auth/pin/setup",
                json={"pin": "258014", "password": "StrongAdminPassword!1"},
            )
            assert ok_setup.status_code == 200
            assert ok_setup.json()["pin_enabled"] is True
            assert ok_setup.json()["timeout_minutes"] == 30

            me1 = (await client.get("/api/auth/me")).json()
            assert me1["user"]["pin_enabled"] is True

            # Wrong PIN -> 401, correct PIN -> 200
            assert (await client.post("/api/auth/pin/verify", json={"pin": "0000"})).status_code == 401
            ok_verify = await client.post("/api/auth/pin/verify", json={"pin": "258014"})
            assert ok_verify.status_code == 200
            assert ok_verify.json()["unlocked"] is True

            # Rate limiting after repeated failed PIN attempts
            for _ in range(5):
                res = await client.post("/api/auth/pin/verify", json={"pin": "9999"})
                assert res.status_code == 401
            locked_out = await client.post("/api/auth/pin/verify", json={"pin": "258014"})
            assert locked_out.status_code == 429
            auth_rate_limiter.reset_all()

            # Disable PIN with current PIN
            dis_res = await client.post("/api/auth/pin/disable", json={"pin": "258014"})
            assert dis_res.status_code == 200
            assert dis_res.json()["pin_enabled"] is False
            assert (await client.get("/api/auth/me")).json()["user"]["pin_enabled"] is False
    finally:
        auth_rate_limiter.reset_all()
        await engine.dispose()


@pytest.mark.asyncio
async def test_response_cache_invalidation_and_manage_personal_data_isolation(tmp_path: Path) -> None:
    app, engine, session_factory = await _setup_test_app(tmp_path, "personal_data.db")
    transport = httpx.ASGITransport(app=app)
    try:
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as admin_client, httpx.AsyncClient(
            transport=transport, base_url="http://test"
        ) as bob_client:
            await admin_client.post(
                "/api/auth/setup",
                json={"email": "admin@koshx.local", "name": "Admin", "password": "StrongAdminPassword!1"},
            )
            admin_h = (
                await admin_client.post(
                    "/api/holders",
                    json={"name": "Admin PAN", "pan": "ADMNP1234A", "default_tax_regime": "NEW"},
                )
            ).json()
            await admin_client.post(
                "/api/bank-accounts",
                json={
                    "holder_id": admin_h["id"],
                    "bank_name": "ICICI",
                    "account_type": "SAVINGS",
                    "initial_balance": 300000,
                },
            )

            # Create Bob (USER role)
            bob_created = await admin_client.post(
                "/api/admin/users",
                json={
                    "email": "bob@koshx.local",
                    "name": "Bob",
                    "password": "BobPassword!123",
                    "role": "USER",
                    "is_active": True,
                },
            )
            assert bob_created.status_code == 201
            assert (
                await bob_client.post(
                    "/api/auth/login",
                    json={"email": "bob@koshx.local", "password": "BobPassword!123"},
                )
            ).status_code == 200

            bob_h = (
                await bob_client.post(
                    "/api/holders",
                    json={"name": "Bob PAN", "pan": "BOBPN5678B", "default_tax_regime": "NEW"},
                )
            ).json()
            await bob_client.post(
                "/api/bank-accounts",
                json={
                    "holder_id": bob_h["id"],
                    "bank_name": "HDFC",
                    "account_type": "SAVINGS",
                    "initial_balance": 150000,
                },
            )
            await bob_client.post(
                "/api/goals",
                json={
                    "name": "Bob Emergency Goal",
                    "holder_id": bob_h["id"],
                    "target_corpus": 500000,
                    "target_date": date(2030, 3, 31).isoformat(),
                    "priority": 1,
                },
            )
            await bob_client.post(
                "/api/tax/taxes-paid",
                json={
                    "holder_id": bob_h["id"],
                    "fy": "FY 2025-26",
                    "date": "2026-03-15",
                    "tax_type": "ADVANCE_TAX",
                    "source_or_challan": "Challan 123",
                    "amount": 25000,
                },
            )

            # 1. Verify response cache populates on read and invalidates cleanly on write
            sum1 = (await bob_client.get("/api/portfolio/summary")).json()
            assert sum1["kpis"]["total_net_worth"] == pytest.approx(150000.0, abs=0.1)
            async with session_factory() as s:
                cached_rows = (
                    await s.execute(select(AppSetting).where(AppSetting.key.like("rcache:%")))
                ).scalars().all()
                assert len(cached_rows) >= 1

            # Mutating write invalidates cache immediately
            await bob_client.post(
                "/api/bank-accounts",
                json={
                    "holder_id": bob_h["id"],
                    "bank_name": "SBI",
                    "account_type": "SAVINGS",
                    "initial_balance": 50000,
                },
            )
            sum2 = (await bob_client.get("/api/portfolio/summary")).json()
            assert sum2["kpis"]["total_net_worth"] == pytest.approx(200000.0, abs=0.1)

            # 2. Export Bob's personal data JSON
            exp_res = await bob_client.get("/api/system/export/my-data")
            assert exp_res.status_code == 200
            exp_payload = exp_res.json()
            assert exp_payload["format"] == "koshx-user-export-v1"
            assert len(exp_payload["data"]["holders"]) == 1
            assert len(exp_payload["data"]["bank_accounts"]) == 2
            assert len(exp_payload["data"]["goals"]) == 1
            assert len(exp_payload["data"]["taxes_paid"]) == 1
            assert "mf_watchlist" in exp_payload["data"]

            # 3. Clean-slate delete requires DELETE confirmation and leaves Admin untouched
            bad_del = await bob_client.post("/api/system/delete/my-data", json={"confirm_text": "nope"})
            assert bad_del.status_code == 422

            ok_del = await bob_client.post("/api/system/delete/my-data", json={"confirm_text": "DELETE"})
            assert ok_del.status_code == 200
            assert ok_del.json()["deleted"] is True

            assert (await bob_client.get("/api/auth/me")).json()["authenticated"] is True
            assert (await bob_client.get("/api/holders")).json() == []
            assert (await bob_client.get("/api/goals")).json()["goals"] == []
            assert (await bob_client.get("/api/portfolio/summary")).json()["kpis"]["total_net_worth"] == pytest.approx(0.0, abs=0.1)
            # Admin untouched!
            assert len((await admin_client.get("/api/holders")).json()) == 1
            assert (await admin_client.get("/api/portfolio/summary")).json()["kpis"]["total_net_worth"] == pytest.approx(300000.0, abs=0.1)

            # 4. Import Bob's personal JSON back into Bob cleanly
            imp_res = await bob_client.post(
                "/api/system/import/my-data",
                files={"file": ("bob.json", json.dumps(exp_payload), "application/json")},
            )
            assert imp_res.status_code == 200
            assert imp_res.json()["imported"] is True
            assert imp_res.json()["counts"]["holders"] == 1
            assert (await bob_client.get("/api/portfolio/summary")).json()["kpis"]["total_net_worth"] == pytest.approx(200000.0, abs=0.1)
            assert len((await bob_client.get("/api/goals")).json()["goals"]) == 1
            # Admin still untouched!
            assert len((await admin_client.get("/api/holders")).json()) == 1
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_admin_sqlite_backup_and_restore_roundtrip(tmp_path: Path) -> None:
    app, engine, _ = await _setup_test_app(tmp_path, "sqlite_restore_test.db")
    transport = httpx.ASGITransport(app=app)
    try:
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            await client.post(
                "/api/auth/setup",
                json={"email": "admin@koshx.local", "name": "Admin", "password": "StrongAdminPassword!1"},
            )
            await client.post(
                "/api/holders",
                json={"name": "Before Snapshot", "pan": "SNAPA1234A", "default_tax_regime": "NEW"},
            )

            # Invalid non-SQLite file must fail validation cleanly with 400
            bad_restore = await client.post(
                "/api/system/restore/sqlite",
                files={"file": ("not_sqlite.db", b"hello-world-not-a-db", "application/octet-stream")},
            )
            assert bad_restore.status_code == 400

            # Download SQLite snapshot directly via /api/system/backup/sqlite
            bak_res = await client.get("/api/system/backup/sqlite")
            assert bak_res.status_code == 200
            db_bytes = bak_res.content
            assert db_bytes.startswith(b"SQLite format 3\x00")

            # Mutate state after snapshot
            await client.post(
                "/api/holders",
                json={"name": "After Snapshot", "pan": "AFTRB5678B", "default_tax_regime": "NEW"},
            )
            assert len((await client.get("/api/holders")).json()) == 2

            # Restore snapshot via /api/system/restore/sqlite
            ok_restore = await client.post(
                "/api/system/restore/sqlite",
                files={"file": ("snapshot.db", db_bytes, "application/x-sqlite3")},
            )
            assert ok_restore.status_code == 200
            body = ok_restore.json()
            assert body["restored"] is True
            assert body["format"] == "sqlite"
            assert body["reauth_required"] is False

            holders_after = (await client.get("/api/holders")).json()
            assert [h["pan"] for h in holders_after] == ["SNAPA1234A"]
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_gzip_response_screener_projection_and_wealth_caching(tmp_path: Path) -> None:
    app, engine, session_factory = await _setup_test_app(tmp_path, "perf_opt.db")
    transport = httpx.ASGITransport(app=app)
    try:
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            await client.post(
                "/api/auth/setup",
                json={"email": "admin@koshx.local", "name": "Admin", "password": "StrongAdminPassword!1"},
            )
            h = (
                await client.post(
                    "/api/holders",
                    json={"name": "Perf Holder", "pan": "PERFA1234P", "default_tax_regime": "NEW"},
                )
            ).json()
            await client.post(
                "/api/bank-accounts",
                json={"holder_id": h["id"], "bank_name": "HDFC", "account_type": "SAVINGS", "initial_balance": 250000},
            )
            await client.post(
                "/api/loans",
                json={
                    "holder_id": h["id"],
                    "loan_type": "HOME",
                    "lender": "SBI",
                    "principal": 1000000,
                    "interest_rate": 8.5,
                    "start_date": "2024-01-01",
                    "tenure_months": 120,
                    "emi_day": 5,
                },
            )

            async with session_factory() as s:
                s.add(
                    MfCatalog(
                        scheme_code="118989",
                        scheme_name="HDFC Mid-Cap Opportunities Fund",
                        amc="HDFC Mutual Fund",
                        broad_category="Equity",
                        sebi_category="Mid Cap Fund",
                        plan="DIRECT",
                        option="GROWTH",
                        return_3y=21.4,
                        quant_score=84.2,
                        details_json={
                            "option_label": "Growth Option",
                            "full_scheme_name": "HDFC Mid-Cap Opportunities Fund - Direct Plan - Growth",
                            "quant_computed_at": "2026-12-10T00:00:00+00:00",
                            "nav_points": [[f"2024-01-{1 + (i % 28):02d}", 100.0 + i] for i in range(400)],
                        },
                        holdings_json={"holdings": [{"company": "ABC", "pct": 4.2}]},
                    )
                )
                await s.commit()

            # Verify screener column projection preserves metadata cleanly without failing
            scr = await client.get("/api/mf-research/screener")
            assert scr.status_code == 200
            scr_data = scr.json()
            assert scr_data["total"] == 1
            assert scr_data["items"][0]["full_scheme_name"] == "HDFC Mid-Cap Opportunities Fund - Direct Plan - Growth"
            assert scr_data["items"][0]["has_holdings"] is True
            assert scr_data["items"][0]["quant_score"] == pytest.approx(84.2, abs=0.1)

            # Verify filters & wealth endpoints cache and gzip compress >1KB payloads
            flt = await client.get("/api/mf-research/filters")
            assert flt.status_code == 200
            assert flt.json()["catalog_count"] == 1

            loans_res = await client.get("/api/loans", headers={"Accept-Encoding": "gzip"})
            assert loans_res.status_code == 200
            assert loans_res.headers.get("content-encoding") == "gzip"
            assert len(loans_res.json()["loans"]) == 1

            # Verify wealth bank-accounts cache invalidates immediately on mutation
            b1 = await client.get("/api/bank-accounts")
            assert b1.json()["total_balance"] == pytest.approx(250000.0, abs=0.1)
            await client.post(
                "/api/bank-accounts",
                json={"holder_id": h["id"], "bank_name": "ICICI", "account_type": "SAVINGS", "initial_balance": 75000},
            )
            b2 = await client.get("/api/bank-accounts")
            assert b2.json()["total_balance"] == pytest.approx(325000.0, abs=0.1)
    finally:
        await engine.dispose()
