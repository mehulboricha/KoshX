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
from app.models.cache import ResponseCacheEntry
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
            bad_setup = await client.post("/api/auth/pin/setup", json={"pin": "258014", "password": "WrongPassword!"})
            assert bad_setup.status_code == 401

            # Non-6-digit or non-numeric PIN rejected
            short_pin = await client.post(
                "/api/auth/pin/setup",
                json={"pin": "2580", "password": "StrongAdminPassword!1"},
            )
            assert short_pin.status_code == 422

            non_digit = await client.post(
                "/api/auth/pin/setup",
                json={"pin": "abcdef", "password": "StrongAdminPassword!1"},
            )
            assert non_digit.status_code == 422

            # Setup valid strict 6-digit numeric PIN
            ok_setup = await client.post(
                "/api/auth/pin/setup",
                json={"pin": "258014", "password": "StrongAdminPassword!1"},
            )
            assert ok_setup.status_code == 200
            assert ok_setup.json()["pin_enabled"] is True
            assert ok_setup.json()["timeout_minutes"] == 30

            me1 = (await client.get("/api/auth/me")).json()
            assert me1["user"]["pin_enabled"] is True

            # Wrong 6-digit PIN -> 401, correct 6-digit PIN -> 200
            assert (await client.post("/api/auth/pin/verify", json={"pin": "000000"})).status_code == 401
            ok_verify = await client.post("/api/auth/pin/verify", json={"pin": "258014"})
            assert ok_verify.status_code == 200
            assert ok_verify.json()["unlocked"] is True

            # Rate limiting after repeated failed PIN attempts
            for _ in range(5):
                res = await client.post("/api/auth/pin/verify", json={"pin": "999999"})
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
                    await s.execute(select(ResponseCacheEntry))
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


def test_legacy_single_db_alembic_split_migration(tmp_path: Path, monkeypatch) -> None:
    """Verify legacy single-DB schema at a1b2c3d4e5f6 migrates cleanly into split config & cache DBs."""
    import sqlite3

    from alembic.config import Config

    from alembic import command
    from app.config import settings
    from app.database import migrate_legacy_single_db_layout

    legacy_dir = tmp_path / "legacy_data"
    legacy_dir.mkdir(parents=True, exist_ok=True)
    legacy_db = legacy_dir / "koshx.db"

    config_dir = tmp_path / "config"
    cache_dir = tmp_path / "cache"
    target_db = config_dir / "koshx.db"
    target_cache_db = cache_dir / "koshx_cache.db"

    # Build a legacy single-DB instance up to revision a1b2c3d4e5f6 first
    backend_root = Path(__file__).resolve().parents[1]
    alembic_cfg = Config(str(backend_root / "alembic.ini"))
    alembic_cfg.set_main_option("script_location", str(backend_root / "alembic"))

    monkeypatch.setattr(settings, "config_dir", str(config_dir))
    monkeypatch.setattr(settings, "cache_dir", str(cache_dir))
    monkeypatch.setattr(settings, "data_dir", str(config_dir))
    monkeypatch.setattr(settings, "backup_dir", cache_dir / "backups")
    monkeypatch.setattr(settings, "database_url", f"sqlite+aiosqlite:///{legacy_db}")
    monkeypatch.setattr(settings, "cache_database_url", f"sqlite+aiosqlite:///{target_cache_db}")

    command.upgrade(alembic_cfg, "a1b2c3d4e5f6")

    # Seed legacy data into the single DB
    with sqlite3.connect(legacy_db) as con:
        con.execute(
            "INSERT INTO holders (id, user_id, name, pan, is_senior_citizen, holder_type, default_tax_regime, is_custom_name, created_at, updated_at) "
            "VALUES (1, 1, 'Test Holder', 'ABCDE1234F', 0, 'INDIVIDUAL', 'NEW', 1, '2026-01-01T00:00:00', '2026-01-01T00:00:00')"
        )
        con.execute(
            "INSERT INTO app_settings (key, value_json, updated_at) "
            "VALUES ('target_allocation', '{\"equity_pct\": 60}', '2026-01-01T00:00:00')"
        )
        con.execute(
            "INSERT INTO app_settings (key, value_json, updated_at) "
            "VALUES ('rcache:test_key', '{\"val\": 1}', '2026-01-01T00:00:00')"
        )
        for i in range(1, 350):
            code = "122639" if i == 1 else str(130000 + i)
            name = "Parag Parikh Flexi Cap Fund" if i == 1 else f"Test Mutual Fund Scheme {i}"
            con.execute(
                "INSERT INTO mf_catalog (id, scheme_code, scheme_name, amc, plan, option, details_json, updated_at) "
                "VALUES (?, ?, ?, 'PPFAS', 'DIRECT', 'GROWTH', ?, '2026-01-01T00:00:00')",
                (i, code, name, '{"pad": "' + ("x" * 1200) + '"}'),
            )
        con.execute(
            "INSERT INTO daily_valuation_cache (id, holder_id, asset_id, date, units, nav_or_price, invested_value, market_value, unrealized_gain, computed_at) "
            "VALUES (1, 1, 1, '2026-01-01', 10, 50, 500, 500, 0, '2026-01-01T00:00:00')"
        )
        con.execute(
            "INSERT INTO sync_logs (id, source, status, assets_updated, prices_inserted, started_at) "
            "VALUES (1, 'AMFI_MF', 'SUCCESS', 10, 10, '2026-01-01T00:00:00')"
        )
        con.commit()

    # Now point config to /config/koshx.db + /cache/koshx_cache.db and trigger legacy migration + head upgrade
    monkeypatch.setattr(settings, "database_url", f"sqlite+aiosqlite:///{target_db}")
    migrate_legacy_single_db_layout(search_dirs=(legacy_dir,))
    assert target_db.exists()

    command.upgrade(alembic_cfg, "head")

    with sqlite3.connect(target_db) as cfg_con:
        main_tables = {
            r[0]
            for r in cfg_con.execute(
                "SELECT name FROM sqlite_master WHERE type='table'"
            ).fetchall()
        }
        assert "holders" in main_tables
        assert "app_settings" in main_tables
        assert "mf_catalog" not in main_tables
        assert "daily_valuation_cache" not in main_tables
        assert "sync_logs" not in main_tables
        assert "response_cache" not in main_tables

        freelist_after = cfg_con.execute("PRAGMA freelist_count;").fetchone()[0]
        assert freelist_after == 0
        holder_count = cfg_con.execute("SELECT COUNT(*) FROM holders").fetchone()[0]
        assert holder_count == 1
        keys = {r[0] for r in cfg_con.execute("SELECT key FROM app_settings").fetchall()}
        assert "target_allocation" in keys
        assert "rcache:test_key" not in keys

    assert target_cache_db.exists()
    with sqlite3.connect(target_cache_db) as cache_con:
        cache_tables = {
            r[0]
            for r in cache_con.execute(
                "SELECT name FROM sqlite_master WHERE type='table'"
            ).fetchall()
        }
        assert {"mf_catalog", "daily_valuation_cache", "sync_logs", "response_cache"}.issubset(cache_tables)
        assert cache_con.execute("SELECT scheme_name FROM mf_catalog WHERE scheme_code='122639'").fetchone()[0] == "Parag Parikh Flexi Cap Fund"
        assert cache_con.execute("SELECT COUNT(*) FROM daily_valuation_cache").fetchone()[0] == 1
        assert cache_con.execute("SELECT COUNT(*) FROM sync_logs").fetchone()[0] == 1


@pytest.mark.asyncio
async def test_recurring_incomes_tax_integration_quant_30d_and_fy_return_windows(tmp_path: Path) -> None:
    from app.services.mf_research_svc import QUANT_REFRESH_INTERVAL_DAYS, _is_quant_fresh_ts

    assert QUANT_REFRESH_INTERVAL_DAYS == 30
    fresh_20d = (today_ist() - timedelta(days=20)).isoformat()
    stale_35d = (today_ist() - timedelta(days=35)).isoformat()
    assert _is_quant_fresh_ts(80.0, fresh_20d) is True
    assert _is_quant_fresh_ts(80.0, stale_35d) is False

    app, engine, _ = await _setup_test_app(tmp_path, "rec_inc.db")
    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            await client.post(
                "/api/auth/setup",
                json={"email": "rec@koshx.local", "name": "Rec User", "password": "StrongPassword1!"},
            )
            h = (
                await client.post(
                    "/api/holders",
                    json={"name": "Rec Holder", "pan": "RECPA1234F", "default_tax_regime": "NEW"},
                )
            ).json()

            # Create Monthly Rent (₹50,000/mo from 2026-04-01) and Quarterly Pension (₹1,00,000/qtr)
            r1 = await client.post(
                "/api/tax/recurring-incomes",
                json={
                    "holder_id": h["id"],
                    "title": "Flat 402 Rent",
                    "income_type": "RENT",
                    "frequency": "MONTHLY",
                    "amount": 50000,
                    "start_date": "2026-04-01",
                    "is_active": True,
                },
            )
            assert r1.status_code == 201
            r2 = await client.post(
                "/api/tax/recurring-incomes",
                json={
                    "holder_id": h["id"],
                    "title": "Superannuation Pension",
                    "income_type": "PENSION",
                    "frequency": "QUARTERLY",
                    "amount": 100000,
                    "start_date": "2026-04-01",
                    "is_active": True,
                },
            )
            assert r2.status_code == 201

            lst = (await client.get("/api/tax/recurring-incomes", params={"fy": "FY 2026-27"})).json()
            assert lst["totals_by_type"]["RENT"] == pytest.approx(600000.0, abs=0.1)
            assert lst["totals_by_type"]["PENSION"] == pytest.approx(400000.0, abs=0.1)
            assert lst["grand_total_fy"] == pytest.approx(1000000.0, abs=0.1)

            tax_sum = (
                await client.get("/api/tax/summary", params={"holder_id": h["id"], "fy": "FY 2026-27"})
            ).json()
            assert tax_sum["recurring_income"]["gross_rent"] == pytest.approx(600000.0, abs=0.1)
            assert tax_sum["recurring_income"]["pension_income"] == pytest.approx(400000.0, abs=0.1)
            # 70% of 6,00,000 = 4,20,000 net rental after Sec 24(a) 30% standard deduction
            assert tax_sum["manual_income"]["net_rental_new"] == pytest.approx(420000.0, abs=0.1)

            # Seed an FD 3 years ago and verify FY snapshots expose return_windows (1Y, 3Y, 5Y, 7Y, ALL)
            await client.post(
                "/api/fixed-deposits",
                json={
                    "holder_id": h["id"],
                    "fd_type": "FD",
                    "bank": "HDFC",
                    "principal": 1000000,
                    "interest_rate": 8.0,
                    "compounding_freq": "QUARTERLY",
                    "payout_type": "CUMULATIVE",
                    "start_date": "2023-04-01",
                    "maturity_date": "2028-04-01",
                },
            )
            snaps = (await client.get("/api/fy-snapshots")).json()
            rw = snaps.get("return_windows", {})
            assert {"1Y", "3Y", "5Y", "7Y", "ALL"}.issubset(set(rw.keys()))
            win7 = rw["7Y"]
            assert win7["xirr_pct"] is not None
            assert win7["avg_annual_return_inr"] > 0
            assert win7["avg_monthly_return_inr"] == pytest.approx(win7["avg_annual_return_inr"] / 12.0, abs=1.0)
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_storage_gzip_nightly_backup_security_headers_and_cache_isolation(tmp_path: Path, monkeypatch) -> None:
    from app.api.system import run_automated_nightly_backup
    from app.config import settings
    from app.services.response_cache import get_effective_epoch

    db_file = tmp_path / "perf.db"
    backup_dir = tmp_path / "backups"
    monkeypatch.setattr(settings, "database_url", f"sqlite+aiosqlite:///{db_file}")
    monkeypatch.setattr(settings, "backup_dir", backup_dir)

    app, engine, session_factory = await _setup_test_app(tmp_path, name="perf.db")
    transport = httpx.ASGITransport(app=app)
    try:
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            setup_res = await client.post(
                "/api/auth/setup",
                json={"email": "admin@koshx.local", "name": "Admin", "password": "StrongPassword1!"},
            )
            assert setup_res.status_code == 201
            # Verify security headers
            assert setup_res.headers.get("x-content-type-options") == "nosniff"
            assert setup_res.headers.get("x-frame-options") == "DENY"
            assert setup_res.headers.get("referrer-policy") == "strict-origin-when-cross-origin"

            # Verify isolated CC & Vehicle mutations do NOT bump portfolio cache epoch
            async with session_factory() as s1:
                ep_before = await get_effective_epoch(s1, 1)

            v_res = await client.post(
                "/api/vehicles",
                json={
                    "name": "Test Car",
                    "registration_no": "GJ01AA0001",
                    "make": "Honda",
                    "model": "City",
                    "fuel_type": "PETROL",
                },
            )
            assert v_res.status_code == 201
            async with session_factory() as s2:
                ep_after = await get_effective_epoch(s2, 1)
            assert ep_after == ep_before

            # Test gzipped nightly backup + /system/storage + /system/backups/{filename} + /system/optimize + .db.gz restore
            gz_path = run_automated_nightly_backup(keep_last=14)
            assert gz_path is not None
            assert gz_path.name.endswith(".db.gz")
            assert gz_path.exists()

            storage = await client.get("/api/system/storage")
            assert storage.status_code == 200
            s_json = storage.json()
            assert s_json["backup_count"] == 1
            assert s_json["backups"][0]["filename"] == gz_path.name

            dl = await client.get(f"/api/system/backups/{gz_path.name}")
            assert dl.status_code == 200
            assert dl.content.startswith(b"\x1f\x8b")

            # Path traversal rejected
            bad_dl = await client.get("/api/system/backups/..%2Fperf.db")
            assert bad_dl.status_code in (400, 404)

            opt = await client.post("/api/system/optimize")
            assert opt.status_code == 200
            assert opt.json()["optimized"] is True

            rst = await client.post(
                "/api/system/restore/sqlite",
                files={"file": (gz_path.name, dl.content, "application/gzip")},
            )
            assert rst.status_code == 200
            assert rst.json()["restored"] is True

            # Test configurable automated backup schedule + run-now + CSV exports
            bcfg = await client.get("/api/system/backup-config")
            assert bcfg.status_code == 200
            assert bcfg.json()["enabled"] is True

            upd_bcfg = await client.put(
                "/api/system/backup-config",
                json={
                    "enabled": False,
                    "frequency": "WEEKLY",
                    "hour": 2,
                    "minute": 30,
                    "day_of_week": "sun",
                    "interval_hours": 24,
                    "keep_last": 7,
                },
            )
            assert upd_bcfg.status_code == 200
            assert upd_bcfg.json()["enabled"] is False
            assert upd_bcfg.json()["keep_last"] == 7

            run_now = await client.post("/api/system/backup/run-now")
            assert run_now.status_code == 200
            assert run_now.json()["created"].endswith(".db.gz")
            assert run_now.json()["verification"]["ok"] is True
            assert run_now.json()["last_verification"]["ok"] is True

            ver_res = await client.post("/api/system/backup/verify-latest")
            assert ver_res.status_code == 200
            assert ver_res.json()["verified"] is True

            # Test deleting a backup snapshot
            created_name = run_now.json()["created"]
            del_bk = await client.delete(f"/api/system/backups/{created_name}")
            assert del_bk.status_code == 200
            assert del_bk.json()["deleted"] == created_name
            assert all(b["filename"] != created_name for b in del_bk.json()["backups"])

            # Verify corrupted gzip backup is flagged
            from app.api.system import prune_old_logs, verify_sqlite_backup_file

            bad_gz = tmp_path / "corrupt.db.gz"
            bad_gz.write_bytes(b"not-a-valid-gzip-sqlite")
            ok_bad, _detail_bad = verify_sqlite_backup_file(bad_gz)
            assert ok_bad is False

            # Test log retention pruning
            from datetime import UTC, datetime, timedelta

            from app.models.cache import SyncLog
            from app.models.user import AuditLog

            async with session_factory() as s:
                s.add(
                    AuditLog(
                        action="OLD_TEST",
                        created_at=datetime.now(UTC) - timedelta(days=120),
                    )
                )
                s.add(
                    SyncLog(
                        source="TEST_OLD",
                        status="SUCCESS",
                        started_at=datetime.now(UTC) - timedelta(days=120),
                    )
                )
                await s.commit()
                pruned = await prune_old_logs(s, retention_days=90)
                await s.commit()
                assert pruned["audit_deleted"] >= 1
                assert pruned["sync_deleted"] >= 1

                # Keep forever (0) should not delete old logs
                s.add(AuditLog(action="FOREVER_TEST", created_at=datetime.now(UTC) - timedelta(days=400)))
                await s.commit()
                kept = await prune_old_logs(s, retention_days=0)
                assert kept["audit_deleted"] == 0
                assert kept["sync_deleted"] == 0

            # Test configurable log-retention endpoints
            lret = await client.get("/api/system/log-retention")
            assert lret.status_code == 200
            assert lret.json()["retention_days"] == 90

            lret_forever = await client.put("/api/system/log-retention", json={"retention_days": 0})
            assert lret_forever.status_code == 200
            assert lret_forever.json()["retention_days"] == 0
            prune_forever = await client.post("/api/system/log-retention/prune-now")
            assert prune_forever.status_code == 200
            assert prune_forever.json()["audit_deleted"] == 0

            lret_30 = await client.put("/api/system/log-retention", json={"retention_days": 30})
            assert lret_30.status_code == 200
            assert lret_30.json()["retention_days"] == 30
            prune_30 = await client.post("/api/system/log-retention/prune-now")
            assert prune_30.status_code == 200
            assert prune_30.json()["audit_deleted"] >= 1

            # Test HTTPS 2-tier PKI generation, SAN parsing, public CA download & HTTPS-Only flag
            from app.services.tls_certs import parse_san_entries

            parsed_sans = parse_san_entries("https://koshx.local:8002, 192.168.1.50, pi.tailnet.ts.net")
            assert {
                "koshx.local",
                "192.168.1.50",
                "pi.tailnet.ts.net",
                "localhost",
                "backend",
            }.issubset(parsed_sans)

            gen_https = await client.post(
                "/api/system/https/generate",
                json={"urls": "https://koshx.local:8002, 192.168.1.50"},
            )
            assert gen_https.status_code == 200
            gen_body = gen_https.json()
            assert gen_body["configured"] is True
            assert "koshx.local" in gen_body["sans"]
            assert "192.168.1.50" in gen_body["sans"]
            assert gen_body["ca_fingerprint_sha256"]

            https_on = await client.put("/api/system/https/settings", json={"https_only": True})
            assert https_on.status_code == 200
            assert https_on.json()["https_only"] is True

            https_off = await client.put("/api/system/https/settings", json={"https_only": False})
            assert https_off.status_code == 200
            assert https_off.json()["https_only"] is False

            # Public endpoints (no auth needed for /ca-cert & /status)
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as anon_client:
                pub_status = await anon_client.get("/api/system/https/status")
                assert pub_status.status_code == 200
                assert pub_status.json()["configured"] is True
                assert pub_status.json()["urls_input"] is None

                ca_dl = await anon_client.get("/api/system/https/ca-cert")
                assert ca_dl.status_code == 200
                assert "BEGIN CERTIFICATE" in ca_dl.text

                anon_gen = await anon_client.post("/api/system/https/generate", json={"urls": "evil.com"})
                assert anon_gen.status_code == 401

            # Test hostname-only KOSHX_CORS_ORIGINS expansion & backward compatibility
            from app.config import expand_cors_origins

            expanded = expand_cors_origins("192.168.1.50, koshx.local", http_port=8080, https_port=8443)
            assert {
                "http://localhost:8080",
                "https://localhost:8443",
                "http://192.168.1.50:8080",
                "https://koshx.local:8443",
            }.issubset(expanded)
            legacy = expand_cors_origins('["https://custom.example.com:9000"]', http_port=80, https_port=443)
            assert {
                "http://localhost",
                "https://localhost",
                "https://custom.example.com:9000",
            }.issubset(legacy)

            # Test memory_profile detection (cgroup v2, /proc/meminfo & explicit low/standard)
            from app.services.memory_profile import (
                build_memory_limits,
                detect_effective_memory_bytes,
                resolve_memory_profile_name,
            )

            cg_low = tmp_path / "cg_low"
            cg_low.write_text(str(1024 * 1024 * 1024), encoding="utf-8")
            cg_max = tmp_path / "cg_max"
            cg_max.write_text("max\n", encoding="utf-8")
            mi_low = tmp_path / "meminfo_low"
            mi_low.write_text("MemTotal:        1884160 kB\n", encoding="utf-8")
            assert detect_effective_memory_bytes(cgroup_v2_path=cg_low, cgroup_v1_path=cg_max, meminfo_path=mi_low) == 1024**3
            assert detect_effective_memory_bytes(cgroup_v2_path=cg_max, cgroup_v1_path=cg_max, meminfo_path=mi_low) == 1884160 * 1024
            assert resolve_memory_profile_name("auto", effective_mem_bytes=1024**3) == "low"
            assert resolve_memory_profile_name("auto", effective_mem_bytes=4 * 1024**3) == "standard"
            assert resolve_memory_profile_name("low", effective_mem_bytes=8 * 1024**3) == "low"
            low_lim = build_memory_limits("low", cpu_count=4)
            assert low_lim.cpu_pool_workers == 0
            assert low_lim.sqlite_mmap_bytes == 16 * 1024 * 1024
            assert low_lim.response_cache_max_bytes == 16 * 1024 * 1024

            # Test AuthRateLimiter stale key cleanup
            import time

            from app.services.auth import AuthRateLimiter

            rl = AuthRateLimiter()
            stale_ts = time.monotonic() - 120.0
            for idx in range(520):
                rl._attempts[f"ip:{idx}"] = [stale_ts]
            rl.record_failure("ip:fresh", window_seconds=60)
            assert len(rl._attempts) == 1

            cc_csv = await client.get("/api/credit-cards/export-summary-csv")
            assert cc_csv.status_code == 200
            assert "all_time_net_reward_inr" in cc_csv.text

            vid = v_res.json()["id"]
            svc_csv = await client.get(f"/api/vehicles/{vid}/export-service-csv")
            assert svc_csv.status_code == 200
            assert "component_key" in svc_csv.text

            # Verify URL sanitizer blocks javascript: / data: and allows https://
            from app.services.mf_research_svc import _sanitize_http_url

            assert _sanitize_http_url("https://example.com/sid.pdf") == "https://example.com/sid.pdf"
            assert _sanitize_http_url("javascript:alert(1)") is None
            assert _sanitize_http_url("data:text/html,<script>alert(1)</script>") is None

            # Verify CAS import job status enforces user_id ownership
            from app.services.jobs import create_job

            other_job = create_job("CAS_IMPORT", message="other", user_id=99999)
            job_resp = await client.get(f"/api/cas/import/status/{other_job.job_id}")
            assert job_resp.status_code == 404

            # Verify JSON restore preserves mf_catalog & sync_logs in cache_db
            from app.models.research import MfCatalog

            async with session_factory() as s:
                s.add(MfCatalog(scheme_code="999999", scheme_name="Test Keep Fund"))
                s.add(SyncLog(source="KEEP_LOG", status="SUCCESS"))
                await s.commit()

            full_json = await client.get("/api/system/backup/json")
            assert full_json.status_code == 200
            restore_json = await client.post(
                "/api/system/restore/json",
                files={"file": ("backup.json", full_json.content, "application/json")},
            )
            assert restore_json.status_code == 200

            async with session_factory() as s:
                kept_cat = (
                    await s.execute(select(MfCatalog).where(MfCatalog.scheme_code == "999999"))
                ).scalar_one_or_none()
                kept_log = (
                    await s.execute(select(SyncLog).where(SyncLog.source == "KEEP_LOG"))
                ).scalar_one_or_none()
                assert kept_cat is not None
                assert kept_log is not None
    finally:
        await engine.dispose()
