from __future__ import annotations

import asyncio
import json
from datetime import date, timedelta
from decimal import Decimal
from pathlib import Path

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.api.deps import get_current_user
from app.database import create_engine_from_url, get_db, get_session_factory
from app.engine.fifo import LedgerTx, compute_fifo_timeline, run_fifo
from app.engine.tax_rules import today_ist
from app.main import create_app
from app.models import Asset, Base, DailyValuationCache, Holder, PriceHistory, Transaction, User
from app.services.cas_importer import parse_cas_pdf_text
from app.services.price_sync import upsert_price_points
from app.services.valuation_cache import ensure_valuation_cache


def test_fifo_stock_split_preserves_purchase_date() -> None:
    txs = [
        LedgerTx(1, date(2022, 1, 10), "BUY", Decimal("10"), Decimal("1000"), Decimal("10000")),
        # 1:5 split on 2024-06-01 -> +40 units (total 50), cost_per_unit becomes 200, date stays 2022-01-10
        LedgerTx(2, date(2024, 6, 1), "SPLIT", Decimal("40"), Decimal("0"), Decimal("0")),
        LedgerTx(3, date(2024, 7, 1), "SELL", Decimal("25"), Decimal("300"), Decimal("7500")),
    ]
    res = run_fifo(txs, ltcg_months=12)
    assert res.total_units == Decimal("25")
    assert res.total_cost_basis == Decimal("5000")
    assert len(res.realized_lots) == 1
    r = res.realized_lots[0]
    # Sold 1 month after split, but original purchase was 2022-01-10 -> MUST be LTCG!
    assert r.is_ltcg is True
    assert r.buy_date == date(2022, 1, 10)
    assert r.gain == Decimal("2500")


def test_cas_pdf_text_parser() -> None:
    sample_pdf_text = """
    Consolidated Account Statement
    Folio No : 10293847 / 01 PAN: ABCDE1234F
    PPFAS Mutual Fund
    PPFCG-Parag Parikh Flexi Cap Fund - Direct Plan - Growth ISIN: INF879O01027
    15-Jan-2024 Systematic Investment Plan 10,000.00 125.000 80.0000 125.000
    10-Feb-2025 Redemption (4,500.00) (50.000) 90.0000 75.000
    10-Feb-2025 Stamp Duty 0.50 0.000 0.0000 75.000
    """
    rows = parse_cas_pdf_text(sample_pdf_text)
    assert len(rows) == 3
    assert rows[0]["pan"] == "ABCDE1234F"
    assert rows[0]["folio"] == "10293847 / 01"
    assert rows[0]["isin"] == "INF879O01027"
    assert rows[0]["cas_type"] == "PURCHASE_SIP"
    assert rows[1]["cas_type"] == "REDEMPTION"
    assert rows[1]["units"] == "-50.000"
    assert rows[2]["cas_type"] == "STAMP_DUTY_TAX"


@pytest.mark.asyncio
async def test_cas_summary_warning_and_valuation_seeding(db_session: AsyncSession) -> None:
    from app.services.cas_importer import import_cas_payload

    summary_cas = {
        "cas_type": "SUMMARY",
        "investor_info": {"name": "Aarav"},
        "folios": [
            {
                "folio": "101/01",
                "amc": "PPFAS",
                "PAN": "",
                "schemes": [
                    {
                        "scheme": "Parag Parikh Flexi Cap",
                        "amfi": "122639",
                        "isin": "INF879O01027",
                        "type": "EQUITY",
                        "nominees": ["Priya Sharma"],
                        "valuation": {"date": "2025-03-31", "nav": "88.5"},
                        "transactions": [],
                    }
                ],
            }
        ],
    }
    import json

    res = await import_cas_payload(db_session, json.dumps(summary_cas), "summary.json")
    assert res["transactions_imported"] == 0
    assert any("Summary statement" in w for w in res["warnings"])


@pytest.mark.asyncio
async def test_cas_same_day_identical_txs_preserved_and_reimport_deduped(db_session: AsyncSession) -> None:
    import json

    from app.services.cas_importer import import_cas_payload

    cas_json = {
        "cas_type": "DETAILED",
        "investor_info": {"name": "Test Investor"},
        "folios": [
            {
                "folio": "555/01",
                "amc": "PPFAS",
                "PAN": "ABCDE1234F",
                "schemes": [
                    {
                        "scheme": "Parag Parikh Flexi Cap",
                        "amfi": "122639",
                        "isin": "INF879O01027",
                        "type": "EQUITY",
                        "transactions": [
                            {"date": "2024-05-10", "type": "PURCHASE_SIP", "units": "100", "nav": "50", "amount": "5000"},
                            {"date": "2024-05-10", "type": "PURCHASE_SIP", "units": "100", "nav": "50", "amount": "5000"},
                        ],
                    }
                ],
            }
        ],
    }

    r1 = await import_cas_payload(db_session, json.dumps(cas_json), "cas.json")
    assert r1["transactions_imported"] == 2
    assert r1["skipped_duplicates"] == 0

    r2 = await import_cas_payload(db_session, json.dumps(cas_json), "cas.json")
    assert r2["transactions_imported"] == 0
    assert r2["skipped_duplicates"] == 2


@pytest.mark.asyncio
async def test_tax_edge_cases_and_elss_and_pin_enforcement(db_session: AsyncSession) -> None:
    app = create_app()

    async def _override_db():
        yield db_session

    async def _override_user():
        return await db_session.get(User, 1)

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_current_user] = _override_user
    transport = httpx.ASGITransport(app=app)

    today = today_ist()
    h_ind = Holder(name="Riya", pan="RIYAA1234B", holder_type="INDIVIDUAL", default_tax_regime="NEW")
    h_super = Holder(
        name="Dada Ji",
        pan="DADAA5678C",
        holder_type="SUPER_SENIOR",
        is_senior_citizen=True,
        default_tax_regime="OLD",
    )
    h_huf = Holder(name="Sharma HUF", pan="SHUFH1111D", holder_type="HUF", default_tax_regime="OLD")
    db_session.add_all([h_ind, h_super, h_huf])
    await db_session.flush()

    debt_mf = Asset(asset_class="MF", symbol_or_amfi_code="991001", name="HDFC Liquid", equity_pct=Decimal(0), debt_pct=Decimal(100))
    elss_mf = Asset(asset_class="MF", symbol_or_amfi_code="991002", name="Mirae Asset ELSS Tax Saver", equity_pct=Decimal(100))
    direct_eq = Asset(asset_class="EQUITY", symbol_or_amfi_code="TCS.NS", name="TCS", equity_pct=Decimal(100))
    sgb = Asset(
        asset_class="SGB",
        symbol_or_amfi_code="SGB2021",
        name="SGB 2021",
        gold_pct=Decimal(100),
        metadata_json={"issue_date": "2020-01-01", "issue_price": 4000, "coupon_rate": 0.025, "interest_freq": "SEMI_ANNUAL"},
    )
    db_session.add_all([debt_mf, elss_mf, direct_eq, sgb])
    await db_session.flush()

    db_session.add_all([
        PriceHistory(asset_id=elss_mf.id, date=today, price=Decimal(100), source="TEST"),
        PriceHistory(asset_id=direct_eq.id, date=today, price=Decimal(4000), source="TEST"),
        PriceHistory(asset_id=sgb.id, date=today, price=Decimal(7500), source="TEST"),
    ])

    # 1. Sec 50AA Debt MF bought 2023-05-01 and sold 2025-10-01 (>24m) -> MUST be non_equity_stcg
    db_session.add_all([
        Transaction(holder_id=h_ind.id, asset_id=debt_mf.id, folio_or_ref="D1", date=date(2023, 5, 1), type="BUY", units=Decimal(100), nav_or_price=Decimal(100), amount=Decimal(10000)),
        Transaction(holder_id=h_ind.id, asset_id=debt_mf.id, folio_or_ref="D1", date=date(2025, 10, 1), type="SELL", units=Decimal(100), nav_or_price=Decimal(120), amount=Decimal(12000)),
        # Direct Equity STCG in FY 2025-26: +₹1,00,000
        Transaction(holder_id=h_ind.id, asset_id=direct_eq.id, folio_or_ref="EQ1", date=date(2025, 5, 1), type="BUY", units=Decimal(100), nav_or_price=Decimal(3000), amount=Decimal(300000)),
        Transaction(holder_id=h_ind.id, asset_id=direct_eq.id, folio_or_ref="EQ1", date=date(2025, 8, 1), type="SELL", units=Decimal(100), nav_or_price=Decimal(4000), amount=Decimal(400000)),
        # SGB partial maturity redemption (tax-exempt Sec 47(viic)): buy 10g, redeem 4g -> 6g remaining
        Transaction(holder_id=h_ind.id, asset_id=sgb.id, folio_or_ref="SGB1", date=date(2020, 1, 1), type="BUY", units=Decimal(10), nav_or_price=Decimal(4000), amount=Decimal(40000)),
        Transaction(holder_id=h_ind.id, asset_id=sgb.id, folio_or_ref="SGB1", date=date(2025, 7, 1), type="SGB_PREMATURE_REDEMPTION", units=Decimal(4), nav_or_price=Decimal(7000), amount=Decimal(28000)),
        # ELSS lot held 18 months (>12m LTCG, but <36m lock-in!) + Direct Equity LTCG in current FY
        Transaction(holder_id=h_super.id, asset_id=elss_mf.id, folio_or_ref="EL1", date=today - timedelta(days=540), type="BUY", units=Decimal(500), nav_or_price=Decimal(60), amount=Decimal(30000)),
        Transaction(holder_id=h_super.id, asset_id=direct_eq.id, folio_or_ref="EQ2", date=today - timedelta(days=500), type="BUY", units=Decimal(50), nav_or_price=Decimal(2500), amount=Decimal(125000)),
        Transaction(holder_id=h_super.id, asset_id=direct_eq.id, folio_or_ref="EQ2", date=today - timedelta(days=10), type="SELL", units=Decimal(50), nav_or_price=Decimal(4000), amount=Decimal(200000)),
    ])
    await db_session.commit()

    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        # Unexhausted Basic Exemption Shift + Sec 50AA + SGB exemption
        # h_ind normal income in FY 2025-26: ₹2,000 (Sec 50AA debt gain) + ₹1,000 SGB interest = ₹3,000
        # Remaining basic exemption in New Regime (₹4,00,000 - ₹3,000 = ₹3,97,000) absorbs entire ₹1,00,000 Eq STCG -> ₹0 tax!
        t_ind = (await client.get(f"/api/tax/summary?holder_id={h_ind.id}&fy=FY+2025-26")).json()
        assert t_ind["auto_income"]["non_equity_stcg"] == 2000.0
        assert t_ind["auto_income"]["sgb_exempt_gain"] == 12000.0
        assert t_ind["comparison"]["new_regime"]["basic_exemption_shift_used"] == 100000.0
        assert t_ind["comparison"]["new_regime"]["total_tax_liability"] == 0.0

        # Salary + 80CCD(2) + Self-Occupied Sec 24b + Super Senior (0-5L exempt)
        await client.put(
            "/api/tax/manual-income",
            json={
                "holder_id": h_super.id,
                "fy": "FY 2025-26",
                "salary_income": "1000000",
                "deduction_80ccd_2": "140000",
                "home_loan_interest_24b": "180000",
                "is_house_self_occupied": True,
            },
        )
        t_sup = (await client.get(f"/api/tax/summary?holder_id={h_super.id}&fy=FY+2025-26")).json()
        assert t_sup["comparison"]["new_regime"]["deduction_80ccd_2"] == 140000.0
        assert t_sup["comparison"]["old_regime"]["deduction_80ccd_2"] == 100000.0  # capped 10% in Old
        assert t_sup["manual_income"]["net_rental_new"] == 0.0
        assert t_sup["manual_income"]["net_rental_old"] == -180000.0

        # HUF gets NO 87A rebate even under ₹4L
        await client.put(
            "/api/tax/manual-income",
            json={"holder_id": h_huf.id, "fy": "FY 2025-26", "other_income": "450000"},
        )
        t_huf = (await client.get(f"/api/tax/summary?holder_id={h_huf.id}&fy=FY+2025-26")).json()
        assert t_huf["comparison"]["old_regime"]["rebate_87a"] == 0.0
        assert t_huf["comparison"]["old_regime"]["slab_tax"] == 10000.0

        # Gold summary: SGB partial premature redemption leaves 6g!
        gold = (await client.get(f"/api/gold/summary?holder_id={h_ind.id}")).json()
        assert len(gold["sgb_tranches"]) == 1
        assert gold["sgb_tranches"][0]["grams"] == 6.0

        # LTCG Harvesting: ELSS 18-month lot is marked locked & excluded from harvest suggestions,
        # while Direct Equity ₹75,000 LTCG in current FY reduces remaining headroom from 1,25,000 to 50,000!
        harv = (await client.get(f"/api/mutual-funds/ltcg-harvesting?holder_id={h_super.id}")).json()
        assert harv["realized_ltcg_in_fy"] == 75000.0
        assert harv["remaining_exemption"] == 50000.0
        assert harv["eligible_lots"][0]["is_elss_locked"] is True
        assert harv["harvest_suggestions"] == []

        # Transaction PATCH works
        txs = (await client.get(f"/api/transactions?holder_id={h_ind.id}")).json()
        patch_resp = await client.patch(f"/api/transactions/{txs[0]['id']}", json={"notes": "Updated note"})
        assert patch_resp.status_code == 200
        assert patch_resp.json()["notes"] == "Updated note"

        # Server-side PIN Auth enforcement
        await client.post("/api/system/auth/set-pin", json={"pin": "9876"})
        client.cookies.clear()
        unauth = await client.get("/api/holders")
        assert unauth.status_code == 401
        # Health & auth/status remain accessible
        assert (await client.get("/api/health")).status_code == 200
        assert (await client.get("/api/system/auth/status")).json()["pin_enabled"] is True

        # Verify unlocks cookie on client
        ver = await client.post("/api/system/auth/verify", json={"pin": "9876"})
        assert ver.status_code == 200
        assert (await client.get("/api/holders")).status_code == 200

        await client.post("/api/system/auth/disable")


def test_compute_fifo_timeline_matches_run_fifo() -> None:
    txs = [
        LedgerTx(1, date(2022, 1, 10), "BUY", Decimal("100"), Decimal("50"), Decimal("5000")),
        LedgerTx(2, date(2022, 6, 15), "SIP", Decimal("50"), Decimal("60"), Decimal("3000")),
        LedgerTx(3, date(2023, 2, 1), "SPLIT", Decimal("150"), Decimal("0"), Decimal("0")),
        LedgerTx(4, date(2023, 8, 20), "REDEMPTION", Decimal("100"), Decimal("40"), Decimal("4000")),
        LedgerTx(5, date(2024, 3, 1), "DIVIDEND_REINVEST", Decimal("20"), Decimal("45"), Decimal("900")),
        LedgerTx(6, date(2024, 9, 10), "SELL", Decimal("220"), Decimal("55"), Decimal("12100")),
    ]
    sample_dates = [
        date(2021, 12, 31),
        date(2022, 1, 10),
        date(2022, 7, 1),
        date(2023, 2, 1),
        date(2023, 8, 20),
        date(2024, 4, 1),
        date(2024, 9, 10),
        date(2025, 3, 31),
    ]
    tl = compute_fifo_timeline(txs, sample_dates)
    for dt in sample_dates:
        f = run_fifo(txs, as_of_date=dt)
        u_tl, c_tl = tl[dt]
        assert abs(u_tl - f.total_units) < Decimal("0.0001")
        assert abs(c_tl - f.total_cost_basis) < Decimal("0.01")


@pytest.mark.asyncio
async def test_cas_async_import_progress_and_idempotent_reupload(tmp_path: Path) -> None:
    db_file = tmp_path / "async_cas.db"
    engine = create_engine_from_url(f"sqlite+aiosqlite:///{db_file}")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    session_factory = async_sessionmaker(
        bind=engine,
        class_=AsyncSession,
        expire_on_commit=False,
    )
    async with session_factory() as s:
        s.add(User(id=1, email="async@koshx.local", name="Async Tester", password_hash="x", role="ADMIN", is_active=True))
        await s.commit()

    app = create_app()

    async def _override_db():
        async with session_factory() as s:
            yield s

    async def _override_user():
        async with session_factory() as s:
            return await s.get(User, 1)

    app.dependency_overrides[get_session_factory] = lambda: session_factory
    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_current_user] = _override_user

    csv_payload = (
        b"pan,holder_name,scheme_name,amfi_code,folio,date,cas_type,units,nav,amount\n"
        b"ABCDE1234F,Test Investor,Parag Parikh Flexi Cap,122639,F100,2024-01-10,PURCHASE,100,60,6000\n"
        b"ABCDE1234F,Test Investor,Parag Parikh Flexi Cap,122639,F100,2024-02-10,PURCHASE,50,62,3100\n"
    )

    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            start_resp = await client.post(
                "/api/cas/import/start",
                files={"file": ("test.csv", csv_payload, "text/csv")},
            )
            assert start_resp.status_code == 200
            job_id = start_resp.json()["job_id"]

            for _ in range(50):
                st = (await client.get(f"/api/cas/import/status/{job_id}")).json()
                if st["status"] != "RUNNING":
                    break
                await asyncio.sleep(0.02)

            assert st["status"] == "DONE", st
            assert st["percent"] == 100
            assert st["result"]["transactions_imported"] == 2
            assert st["result"]["skipped_duplicates"] == 0

            # Second identical re-upload skips all duplicates & does not rebuild cache
            start_resp2 = await client.post(
                "/api/cas/import/start",
                files={"file": ("test.csv", csv_payload, "text/csv")},
            )
            job_id2 = start_resp2.json()["job_id"]
            for _ in range(50):
                st2 = (await client.get(f"/api/cas/import/status/{job_id2}")).json()
                if st2["status"] != "RUNNING":
                    break
                await asyncio.sleep(0.02)

            assert st2["status"] == "DONE", st2
            assert st2["result"]["transactions_imported"] == 0
            assert st2["result"]["skipped_duplicates"] == 2
            assert "untouched" in st2["message"].lower()
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_holder_name_priority_and_multipan_blank_first_folio(db_session: AsyncSession) -> None:
    app = create_app()

    async def override_db():
        yield db_session

    async def _override_user():
        return await db_session.get(User, 1)

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = _override_user

    cas_json = {
        "investor_info": {"name": "PRIMARY CAS REQUESTER"},
        "folios": [
            {
                "folio": "1001",
                "amc": "PPFAS",
                "PAN": "AAAAA1111A",
                "name": "PRIMARY CAS REQUESTER",
                "schemes": [
                    {
                        "scheme": "Parag Parikh Flexi Cap Fund",
                        "amfi": "122639",
                        "transactions": [
                            {
                                "date": "2024-01-10",
                                "type": "PURCHASE",
                                "units": 100,
                                "nav": 60,
                                "amount": 6000,
                            }
                        ],
                    }
                ],
            },
            # Grandmother's FIRST folio has blank `name` (mirrors real CAS edge case),
            # while her SECOND folio has her real name. Must NOT inherit investor_info.name!
            {
                "folio": "2001",
                "amc": "HDFC",
                "PAN": "BBBBB2222B",
                "name": "",
                "schemes": [
                    {
                        "scheme": "HDFC Mid Cap",
                        "amfi": "118989",
                        "transactions": [
                            {
                                "date": "2024-01-15",
                                "type": "PURCHASE",
                                "units": 50,
                                "nav": 100,
                                "amount": 5000,
                            }
                        ],
                    }
                ],
            },
            {
                "folio": "2002",
                "amc": "SBI",
                "PAN": "BBBBB2222B",
                "name": "GRANDMOTHER DEVI",
                "schemes": [
                    {
                        "scheme": "SBI Bluechip",
                        "amfi": "119598",
                        "transactions": [
                            {
                                "date": "2024-02-15",
                                "type": "PURCHASE",
                                "units": 40,
                                "nav": 80,
                                "amount": 3200,
                            }
                        ],
                    }
                ],
            },
            # Third member registered via UI without a custom name -> CAS populates name
            {
                "folio": "3001",
                "amc": "ICICI",
                "PAN": "CCCCC3333C",
                "name": "MOTHER KUMARI",
                "schemes": [
                    {
                        "scheme": "ICICI Value",
                        "amfi": "120586",
                        "transactions": [
                            {
                                "date": "2024-03-10",
                                "type": "PURCHASE",
                                "units": 20,
                                "nav": 50,
                                "amount": 1000,
                            }
                        ],
                    }
                ],
            },
        ],
    }

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        # 1. User manually enters custom name for AAAAA1111A, and registers CCCCC3333C with blank name
        r1 = await client.post("/api/holders", json={"name": "Mehul Custom", "pan": "AAAAA1111A"})
        assert r1.status_code == 201
        assert r1.json()["is_custom_name"] is True

        r3 = await client.post("/api/holders", json={"name": "", "pan": "CCCCC3333C"})
        assert r3.status_code == 201
        assert r3.json()["is_custom_name"] is False

        # 2. Import CAS JSON
        imp = await client.post(
            "/api/cas/import",
            files={"file": ("cas.json", json.dumps(cas_json).encode(), "application/json")},
        )
        assert imp.status_code == 200

        holders = {h["pan"]: h for h in (await client.get("/api/holders")).json()}
        assert holders["AAAAA1111A"]["name"] == "Mehul Custom"  # Custom UI name preserved!
        assert holders["BBBBB2222B"]["name"] == "GRANDMOTHER DEVI"  # Consensus name from folio 2002, NOT primary requester!
        assert holders["BBBBB2222B"]["is_custom_name"] is False
        assert holders["CCCCC3333C"]["name"] == "MOTHER KUMARI"  # Blank UI name filled by CAS!

        # 3. User edits CAS-imported name in UI -> becomes custom & preserved on re-import
        gm_id = holders["BBBBB2222B"]["id"]
        patch = await client.patch(f"/api/holders/{gm_id}", json={"name": "Dadi Ji"})
        assert patch.status_code == 200
        assert patch.json()["name"] == "Dadi Ji"
        assert patch.json()["is_custom_name"] is True

        # 4. Historical timeline immediately has non-zero Total Value from CAS_TX_NAV even before sync
        summary = (await client.get("/api/portfolio/summary")).json()
        assert len(summary["timeline"]) > 0
        assert summary["timeline"][0]["net_worth"] > 0
        assert summary["timeline"][0]["invested"] > 0


@pytest.mark.asyncio
async def test_upsert_price_points_bulk_and_per_asset_cache_invalidation(db_session: AsyncSession) -> None:
    h = Holder(name="Bulk Tester", pan="BULKT1234B", default_tax_regime="NEW")
    a1 = Asset(asset_class="MF", symbol_or_amfi_code="100001", name="Fund 1", equity_pct=100, debt_pct=0, gold_pct=0)
    a2 = Asset(asset_class="MF", symbol_or_amfi_code="100002", name="Fund 2", equity_pct=100, debt_pct=0, gold_pct=0)
    db_session.add_all([h, a1, a2])
    await db_session.flush()

    start_dt = date(2020, 1, 1)
    db_session.add_all([
        Transaction(
            holder_id=h.id, asset_id=a1.id, folio_or_ref="F1", date=start_dt,
            type="PURCHASE", units=Decimal("100"), nav_or_price=Decimal("10"), amount=Decimal("1000"),
        ),
        Transaction(
            holder_id=h.id, asset_id=a2.id, folio_or_ref="F2", date=start_dt,
            type="PURCHASE", units=Decimal("100"), nav_or_price=Decimal("20"), amount=Decimal("2000"),
        ),
    ])
    await db_session.commit()

    # Build initial valuation cache with a1 and a2
    end_dt = date(2024, 12, 31)
    await ensure_valuation_cache(db_session, end_date=end_dt)

    # Backfill 2,500 daily points on a2 only -> invalidates a2 cache while a1 stays cached through end_dt
    pts = [(start_dt + timedelta(days=i), Decimal("25.00")) for i in range(1800)]
    changed = await upsert_price_points(db_session, a2.id, pts, "MFAPI")
    assert changed == 1800
    await db_session.commit()

    rebuilt = await ensure_valuation_cache(db_session, end_date=end_dt)
    assert rebuilt > 0
    a2_cached = (
        await db_session.execute(
            select(DailyValuationCache).where(
                DailyValuationCache.asset_id == a2.id, DailyValuationCache.date == end_dt
            )
        )
    ).scalar_one()
    assert Decimal(str(a2_cached.market_value)) == Decimal("2500.000000")


@pytest.mark.asyncio
async def test_gold_etf_seed_edit_and_wealth_crud(db_session: AsyncSession) -> None:
    app = create_app()

    async def override_db():
        yield db_session

    async def _override_user():
        return await db_session.get(User, 1)

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = _override_user

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        h = (await client.post("/api/holders", json={"name": "Gold Holder", "pan": "GOLDH1234G"})).json()

        # Add Gold ETF with initial buy price -> seeds tx price & computes valuation immediately
        a = (
            await client.post(
                "/api/assets",
                json={
                    "asset_class": "GOLD_ETF",
                    "symbol_or_amfi_code": "HDFCGOLD.NS",
                    "name": "HDFC Gold ETF",
                    "equity_pct": 0,
                    "debt_pct": 0,
                    "gold_pct": 100,
                },
            )
        ).json()
        buy_dt = (today_ist() - timedelta(days=365)).isoformat()
        tx = (
            await client.post(
                "/api/transactions",
                json={
                    "holder_id": h["id"],
                    "asset_id": a["id"],
                    "folio_or_ref": "Demat",
                    "date": buy_dt,
                    "type": "BUY",
                    "units": 100,
                    "nav_or_price": 60,
                    "amount": 6000,
                },
            )
        ).json()

        # Simulate synced Yahoo price today -> Gold summary shows current_value & non-null XIRR!
        await client.post(
            f"/api/assets/{a['id']}/prices",
            json=[{"date": today_ist().isoformat(), "price": 109.20}],
        )
        gold = (await client.get(f"/api/gold/summary?holder_id={h['id']}")).json()
        assert len(gold["gold_etfs"]) == 1
        etf = gold["gold_etfs"][0]
        assert etf["symbol"] == "HDFCGOLD.NS"
        assert etf["latest_price"] == 109.2
        assert etf["xirr_pct"] is not None and etf["xirr_pct"] > 70
        assert etf["tx_id"] == tx["id"]

        # Edit asset symbol & name + edit transaction units
        up_asset = await client.patch(
            f"/api/assets/{a['id']}",
            json={"symbol_or_amfi_code": "HDFCGOLD.NS", "name": "HDFC Gold ETF Edited"},
        )
        assert up_asset.status_code == 200
        assert up_asset.json()["name"] == "HDFC Gold ETF Edited"

        # Direct equity also appears when include_equity=true
        eq = (
            await client.post(
                "/api/assets",
                json={"asset_class": "EQUITY", "symbol_or_amfi_code": "TCS.NS", "name": "TCS", "equity_pct": 100, "debt_pct": 0, "gold_pct": 0},
            )
        ).json()
        await client.post(
            "/api/transactions",
            json={"holder_id": h["id"], "asset_id": eq["id"], "date": buy_dt, "type": "BUY", "units": 10, "nav_or_price": 3500, "amount": 35000},
        )
        mf_eq = (await client.get(f"/api/mutual-funds/holdings?holder_id={h['id']}&include_equity=true")).json()
        assert any(row["amfi_code"] == "TCS.NS" and row["asset_class"] == "EQUITY" for row in mf_eq["holdings"])

        # Wealth PATCH & DELETE endpoints work cleanly
        ba_r = await client.post("/api/bank-accounts", json={"holder_id": h["id"], "bank_name": "HDFC", "account_number_masked": "1234", "initial_balance": 10000})
        assert ba_r.status_code == 201, ba_r.text
        ba = ba_r.json()
        assert (await client.patch(f"/api/bank-accounts/{ba['id']}", json={"bank_name": "HDFC Bank"})).status_code == 200
        assert (await client.delete(f"/api/bank-accounts/{ba['id']}")).status_code == 204

        fd = (await client.post("/api/fixed-deposits", json={"holder_id": h["id"], "bank": "SBI", "principal": 50000, "interest_rate": 7.0, "start_date": buy_dt, "maturity_date": (today_ist() + timedelta(days=365)).isoformat()})).json()
        assert (await client.patch(f"/api/fixed-deposits/{fd['id']}", json={"interest_rate": 7.5})).status_code == 200
        assert (await client.delete(f"/api/fixed-deposits/{fd['id']}")).status_code == 204

        ppf = (await client.post("/api/ppf-epf", json={"holder_id": h["id"], "institution": "SBI", "start_date": buy_dt})).json()
        assert (await client.patch(f"/api/ppf-epf/{ppf['id']}", json={"institution": "SBI PPF"})).status_code == 200
        assert (await client.delete(f"/api/ppf-epf/{ppf['id']}")).status_code == 204

        ln = (await client.post("/api/loans", json={"holder_id": h["id"], "lender": "ICICI", "principal": 500000, "interest_rate": 8.5, "start_date": buy_dt, "tenure_months": 120})).json()
        assert (await client.patch(f"/api/loans/{ln['id']}", json={"interest_rate": 8.2})).status_code == 200
        assert (await client.delete(f"/api/loans/{ln['id']}")).status_code == 204

        gl = (await client.post("/api/goals", json={"name": "Car", "target_corpus": 1000000, "target_date": (today_ist() + timedelta(days=365)).isoformat()})).json()
        assert (await client.patch(f"/api/goals/{gl['id']}", json={"name": "EV Car"})).status_code == 200
        assert (await client.delete(f"/api/goals/{gl['id']}")).status_code == 204

        # Physical gold entries with distinct generated codes stay isolated across different PANs
        h2 = (await client.post("/api/holders", json={"name": "Second Holder", "pan": "SECND1234S"})).json()
        p1 = (await client.post("/api/assets", json={"asset_class": "PHYSICAL_GOLD", "symbol_or_amfi_code": "PHYS_A1", "name": "Chain 22K", "gold_pct": 100})).json()
        p2 = (await client.post("/api/assets", json={"asset_class": "PHYSICAL_GOLD", "symbol_or_amfi_code": "PHYS_B2", "name": "Bangle 22K", "gold_pct": 100})).json()
        await client.post("/api/transactions", json={"holder_id": h["id"], "asset_id": p1["id"], "date": buy_dt, "type": "BUY", "units": 10, "nav_or_price": 6000, "amount": 60000})
        await client.post("/api/transactions", json={"holder_id": h2["id"], "asset_id": p2["id"], "date": buy_dt, "type": "BUY", "units": 20, "nav_or_price": 6200, "amount": 124000})
        await client.post(f"/api/assets/{p1['id']}/prices", json=[{"date": today_ist().isoformat(), "price": 7500}])
        await client.post(f"/api/assets/{p2['id']}/prices", json=[{"date": today_ist().isoformat(), "price": 7500}])
        gold_all = (await client.get("/api/gold/summary")).json()
        phys_names = {x["name"] for x in gold_all["physical_gold"]}
        assert phys_names == {"Chain 22K", "Bangle 22K"}

        # Syncing benchmarks creates ^NSEI and ^CRSLDX automatically so MF PME computes,
        # and ignores internal AMFI MF_GROWTH:* benchmark assets rather than hitting Yahoo.
        await client.post(
            "/api/assets",
            json={"asset_class": "BENCHMARK", "symbol_or_amfi_code": "MF_GROWTH:118968", "name": "HDFC BAF Growth"},
        )
        from app.services.price_sync import sync_yahoo_assets

        yahoo_urls: list[str] = []

        def bench_handler(request: httpx.Request) -> httpx.Response:
            yahoo_urls.append(str(request.url))
            return httpx.Response(
                200,
                json={
                    "chart": {
                        "result": [{
                            "timestamp": [1704067200, 1735689600, 1767225600],
                            "indicators": {"adjclose": [{"adjclose": [21000.0, 23500.0, 26000.0]}]},
                        }]
                    }
                },
            )

        async with httpx.AsyncClient(transport=httpx.MockTransport(bench_handler)) as yclient:
            _, _, yahoo_errors = await sync_yahoo_assets(db_session, yclient)
        assert yahoo_errors == []
        assert all("MF_GROWTH" not in u for u in yahoo_urls)

        mf = (await client.post("/api/assets", json={"asset_class": "MF", "symbol_or_amfi_code": "118989", "name": "HDFC Mid Cap", "equity_pct": 100})).json()
        await client.post("/api/transactions", json={"holder_id": h["id"], "asset_id": mf["id"], "date": "2024-01-05", "type": "BUY", "units": 100, "nav_or_price": 150, "amount": 15000})
        await client.post(f"/api/assets/{mf['id']}/prices", json=[{"date": today_ist().isoformat(), "price": 195}])
        dd = (await client.get(f"/api/mutual-funds/{mf['id']}/deep-dive?benchmark=%5ENSEI")).json()
        assert dd["pme"] is not None
        assert dd["pme"]["benchmark_xirr_pct"] is not None


@pytest.mark.asyncio
async def test_car_loan_broken_period_first_emi_and_floating_tenure_mode(db_session: AsyncSession) -> None:
    app = create_app()

    async def override_db():
        yield db_session

    async def _override_user():
        return await db_session.get(User, 1)

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = _override_user

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        h = (await client.post("/api/holders", json={"name": "Loan Holder", "pan": "LOANH1234L"})).json()
        loan = (
            await client.post(
                "/api/loans",
                json={
                    "holder_id": h["id"],
                    "loan_type": "CAR",
                    "account_ref": "My Car Loan",
                    "lender": "HDFC Bank",
                    "principal": 1000000,
                    "interest_rate": 8.80,
                    "start_date": "2025-01-03",
                    "first_emi_date": "2025-01-28",
                    "emi_day": 28,
                    "tenure_months": 36,
                    "emi_amount": 31707,
                    "rate_reset_mode": "REDUCE_TENURE",
                },
            )
        ).json()
        lid = loan["id"]

        rc1 = (await client.post(f"/api/loans/{lid}/rate-changes", json={"effective_date": "2025-02-28", "interest_rate": 8.55})).json()
        rc2 = (await client.post(f"/api/loans/{lid}/rate-changes", json={"effective_date": "2025-04-28", "interest_rate": 8.30})).json()
        await client.post(f"/api/loans/{lid}/rate-changes", json={"effective_date": "2025-06-28", "interest_rate": 7.80})
        await client.post(f"/api/loans/{lid}/rate-changes", json={"effective_date": "2025-12-28", "interest_rate": 7.55})
        await client.post(f"/api/loans/{lid}/rate-changes", json={"effective_date": "2026-10-28", "interest_rate": 7.80})
        await client.post(f"/api/loans/{lid}/rate-changes", json={"effective_date": "2026-12-28", "interest_rate": 8.30})

        data = (await client.get(f"/api/loans?holder_id={h['id']}")).json()["loans"][0]
        assert data["loan_type"] == "CAR"
        assert data["account_ref"] == "My Car Loan"
        sched = data["schedule_preview"]
        assert len(sched) == 36
        # Month 1 broken period (25 days actual/365 -> ₹6,027.40 vs ₹7,333 full month)
        assert sched[0]["date"] == "2025-01-28"
        assert 6020 <= sched[0]["interest"] <= 6040
        # Month 2..6 floating rate cuts keep EMI constant at ₹31,707
        assert sched[1]["emi"] == 31707.0
        assert 6940 <= sched[1]["interest"] <= 6945
        assert 6763 <= sched[2]["interest"] <= 6769
        assert 6392 <= sched[3]["interest"] <= 6398
        # Final month closes cleanly at ₹0 closing balance (shortened EMI)
        assert sched[-1]["closing"] == 0.0

        # Deleting a rate change works cleanly
        assert (await client.delete(f"/api/loans/{lid}/rate-changes/{rc1['id']}")).status_code == 204
        assert (await client.delete(f"/api/loans/{lid}/rate-changes/{rc2['id']}")).status_code == 204


@pytest.mark.asyncio
async def test_sgb_online_discount_first_interest_and_api_parity(db_session: AsyncSession) -> None:
    """Verify SGB face/issue price (₹50 online discount), annual interest, first stub interest & PATCH."""
    from app.engine.sgb import SgbTranche, evaluate_sgb_tranche

    # Direct engine check against row 1 of user's SGB sheet:
    # 2021-22 VIII | 07 Dec 21 | 40g | Buy ₹4,741 | Issue ₹4,791 | 2.50% | First ₹176
    t = SgbTranche(
        issue_date=date(2021, 12, 7),
        purchase_date=date(2021, 12, 7),
        units=Decimal("40"),
        issue_price=Decimal("4791"),
        purchase_price=Decimal("4741"),
        coupon_rate=Decimal("0.025"),
        interest_freq="SEMI_ANNUAL",
        first_interest=Decimal("176"),
    )
    val = evaluate_sgb_tranche(t, ibja_999_price=Decimal("7800"), eval_date=date(2026, 12, 7))
    assert val.invested_amount == Decimal("189640.00")
    assert val.issue_value == Decimal("191640.00")
    assert val.annual_interest == Decimal("4791.00")
    # 5 years * ₹4,791 = ₹23,955 semi-annual coupons + ₹176 stub interest = ₹24,131
    assert val.total_interest_received == Decimal("24131.00")
    assert val.true_xirr is not None and val.true_xirr > 0

    # End-to-end API + gold summary verification
    app = create_app()

    async def override_db():
        yield db_session

    async def _override_user():
        return await db_session.get(User, 1)

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = _override_user

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        h = (await client.post("/api/holders", json={"name": "Mehul", "pan": "ABCDE1234F"})).json()
        sgb = (
            await client.post(
                "/api/assets",
                json={
                    "asset_class": "SGB",
                    "symbol_or_amfi_code": "SGB_2021_22_VIII",
                    "name": "2021-22 VIII",
                    "amc_or_issuer": "RBI",
                    "equity_pct": 0,
                    "debt_pct": 0,
                    "gold_pct": 100,
                    "metadata_json": {
                        "issue_date": "2021-12-07",
                        "issue_price": 4791,
                        "coupon_rate": 0.025,
                        "interest_freq": "SEMI_ANNUAL",
                        "first_interest": 176,
                    },
                },
            )
        ).json()
        await client.post(
            "/api/transactions",
            json={
                "holder_id": h["id"],
                "asset_id": sgb["id"],
                "folio_or_ref": "Demat",
                "date": "2021-12-07",
                "type": "BUY",
                "units": 40,
                "nav_or_price": 4741,
                "amount": 189640,
                "charges": 0,
            },
        )
        # Seed IBJA price on today_ist()
        ibja = Asset(
            asset_class="PHYSICAL_GOLD",
            symbol_or_amfi_code="IBJA_999",
            name="IBJA 999 Gold",
            equity_pct=0,
            debt_pct=0,
            gold_pct=100,
        )
        db_session.add(ibja)
        await db_session.flush()
        db_session.add(PriceHistory(asset_id=ibja.id, date=today_ist(), price=Decimal("7800")))
        await db_session.commit()

        summary = (await client.get(f"/api/gold/summary?holder_id={h['id']}")).json()
        tranche = summary["sgb_tranches"][0]
        assert tranche["invested_amount"] == 189640.0
        assert tranche["issue_value"] == 191640.0
        assert tranche["annual_interest"] == 4791.0
        assert tranche["coupon_rate_pct"] == 2.5
        assert tranche["first_interest"] == 176.0
        assert tranche["maturity_date"] == "2029-12-07"

        # PATCH metadata (e.g. switch to quarterly, update first_interest) works cleanly
        patched = await client.patch(
            f"/api/assets/{sgb['id']}",
            json={
                "metadata_json": {
                    "issue_date": "2021-12-07",
                    "issue_price": 4791,
                    "coupon_rate": 0.025,
                    "interest_freq": "QUARTERLY",
                    "first_interest": 200,
                }
            },
        )
        assert patched.status_code == 200
        summary2 = (await client.get(f"/api/gold/summary?holder_id={h['id']}")).json()
        assert summary2["sgb_tranches"][0]["first_interest"] == 200.0
        assert summary2["sgb_tranches"][0]["interest_freq"] == "QUARTERLY"


@pytest.mark.asyncio
async def test_physical_gold_2016_historical_backfill_and_graph_timeline(db_session: AsyncSession) -> None:
    """Physical gold bought in 2016 backfills historical gold prices for graphs and invalidates stale cache."""
    from datetime import UTC, datetime

    from app.services.price_sync import sync_ibja_gold

    app = create_app()

    async def override_db():
        yield db_session

    async def _override_user():
        return await db_session.get(User, 1)

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = _override_user

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        h = (await client.post("/api/holders", json={"name": "Gold Holder", "pan": "GOLDP1234G"})).json()
        phys = (
            await client.post(
                "/api/assets",
                json={
                    "asset_class": "PHYSICAL_GOLD",
                    "symbol_or_amfi_code": "PHYS_2016_COIN",
                    "name": "2016 Gold Coin",
                    "gold_pct": 100,
                    "metadata_json": {"purity_karat": 22, "locker_location": "Bank Locker"},
                },
            )
        ).json()
        await client.post(
            "/api/transactions",
            json={
                "holder_id": h["id"],
                "asset_id": phys["id"],
                "folio_or_ref": "Bank Locker",
                "date": "2016-05-10",
                "type": "BUY",
                "units": 20,
                "nav_or_price": 2800,
                "amount": 56000,
                "charges": 0,
            },
        )

        # Build cache BEFORE historical backfill -> verify 2020/2024 values are stuck flat at 2016 purchase price
        pre_pan = (await client.get("/api/portfolio/pan-timeline")).json()
        pre_2024 = next(p for p in pre_pan["series"] if p["date"].startswith("2024-"))
        assert pre_2024["consolidated"] == 51333.33

        ts_2016 = int(datetime(2016, 5, 9, tzinfo=UTC).timestamp())
        ts_2020 = int(datetime(2020, 1, 2, tzinfo=UTC).timestamp())
        ts_2024 = int(datetime(2024, 1, 2, tzinfo=UTC).timestamp())

        def handler(request: httpx.Request) -> httpx.Response:
            host = (request.url.host or "").lower()
            u = str(request.url)
            if host == "ibjarates.com" or host.endswith(".ibjarates.com"):
                return httpx.Response(200, text='<span id="GoldRatesCompare999">78,500</span>')
            if "GC=F" in u:
                return httpx.Response(
                    200,
                    json={
                        "chart": {
                            "result": [{
                                "timestamp": [ts_2016, ts_2020, ts_2024],
                                "indicators": {"adjclose": [{"adjclose": [1270.0, 1528.0, 2065.0]}]},
                            }]
                        }
                    },
                )
            if "INR=X" in u:
                return httpx.Response(
                    200,
                    json={
                        "chart": {
                            "result": [{
                                "timestamp": [ts_2016, ts_2020, ts_2024],
                                "indicators": {"adjclose": [{"adjclose": [66.6, 71.3, 83.2]}]},
                            }]
                        }
                    },
                )
            return httpx.Response(404)

        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as sync_client:
            updated, inserted, errors = await sync_ibja_gold(db_session, sync_client)
        assert not errors
        assert updated >= 1 and inserted >= 3

        # Gold summary should report historical start in 2016
        gold_sum = (await client.get(f"/api/gold/summary?holder_id={h['id']}")).json()
        assert gold_sum["ibja_history_start"] == "2016-05-09"
        assert gold_sum["ibja_999_price"] == 7850.0

        # Both Dashboard timeline and cached PAN timeline must now show non-zero historical value in 2016!
        dash = (await client.get(f"/api/portfolio/summary?holder_id={h['id']}&timeframe=ALL")).json()
        assert len(dash["timeline"]) > 5
        assert dash["timeline"][0]["date"] == "2016-05-10"
        assert dash["timeline"][0]["gold"] > 45000.0
        assert dash["timeline"][-1]["gold"] > 100000.0

        post_pan = (await client.get("/api/portfolio/pan-timeline")).json()
        assert post_pan["series"][0]["date"] == "2016-05-10"
        assert post_pan["series"][0]["consolidated"] > 45000.0
        post_2024 = next(p for p in post_pan["series"] if p["date"].startswith("2024-"))
        assert post_2024["consolidated"] > 100000.0


@pytest.mark.asyncio
async def test_fd_monthly_payout_all_types_and_batch_creation(db_session: AsyncSession) -> None:
    """Verify Monthly/Quarterly/Half-Yearly/Cumulative/RD FDs, bank periodic payout, and batch creation."""
    from app.engine.fixed_income import evaluate_fd

    # 1. Exact spreadsheet parity: 24 Mar 2026 -> 18 Apr 2027 (390d), ₹50,000 @ 7.40%, Monthly Payout ₹302
    v = evaluate_fd(
        principal=Decimal("50000"),
        annual_rate_pct=Decimal("7.40"),
        start_date=date(2026, 3, 24),
        maturity_date=date(2027, 4, 18),
        eval_date=date(2026, 12, 9),
        compounding_freq="QUARTERLY",
        payout_type="MONTHLY_PAYOUT",
        periodic_payout=Decimal("302"),
    )
    assert v.current_value == Decimal("50000")
    assert v.maturity_value == Decimal("50000")
    assert v.annual_interest == Decimal("3624")
    assert float(v.accrued_interest) == pytest.approx(2581.48, abs=1.0)

    # 2. Auto-calculated discounted monthly payout (no periodic_payout override)
    v_auto = evaluate_fd(
        principal=Decimal("50000"),
        annual_rate_pct=Decimal("7.40"),
        start_date=date(2026, 3, 24),
        maturity_date=date(2027, 4, 18),
        eval_date=date(2026, 12, 9),
        compounding_freq="QUARTERLY",
        payout_type="MONTHLY_PAYOUT",
    )
    assert 3670.0 <= float(v_auto.annual_interest) <= 3685.0
    assert v_auto.current_value == Decimal("50000")

    # 3. API batch creation (10x ₹50k Monthly Payout) + Tax Saver / Half-Yearly Payout / RD
    app = create_app()

    async def override_db():
        yield db_session

    async def _override_user():
        return await db_session.get(User, 1)

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = _override_user

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        h = (await client.post("/api/holders", json={"name": "Mehul", "pan": "MEHUL1234M"})).json()
        batch_res = await client.post(
            "/api/fixed-deposits",
            json={
                "holder_id": h["id"],
                "fd_type": "FD",
                "payout_type": "MONTHLY_PAYOUT",
                "compounding_freq": "QUARTERLY",
                "bank": "Unity SFB",
                "principal": 50000,
                "interest_rate": 7.40,
                "periodic_payout": 302,
                "start_date": "2026-03-24",
                "maturity_date": "2027-04-18",
                "count": 10,
            },
        )
        assert batch_res.status_code == 201
        assert batch_res.json()["count"] == 10

        # Also add Tax Saver FD (Half-Yearly Payout) and RD
        assert (
            await client.post(
                "/api/fixed-deposits",
                json={
                    "holder_id": h["id"],
                    "fd_type": "TAX_SAVER",
                    "payout_type": "HALF_YEARLY_PAYOUT",
                    "compounding_freq": "HALF_YEARLY",
                    "bank": "HDFC Bank",
                    "principal": 150000,
                    "interest_rate": 7.0,
                    "start_date": "2025-04-01",
                    "maturity_date": "2030-04-01",
                },
            )
        ).status_code == 201

        assert (
            await client.post(
                "/api/fixed-deposits",
                json={
                    "holder_id": h["id"],
                    "fd_type": "RD",
                    "payout_type": "CUMULATIVE",
                    "compounding_freq": "QUARTERLY",
                    "bank": "ICICI Bank",
                    "principal": 10000,
                    "monthly_installment": 10000,
                    "interest_rate": 7.1,
                    "start_date": "2026-01-01",
                    "maturity_date": "2027-01-01",
                },
            )
        ).status_code == 201

        fds = (await client.get(f"/api/fixed-deposits?holder_id={h['id']}")).json()["deposits"]
        assert len(fds) == 12
        monthly_fds = [d for d in fds if d["payout_type"] == "MONTHLY_PAYOUT"]
        assert len(monthly_fds) == 10
        assert sum(d["principal"] for d in monthly_fds) == 500000.0
        assert sum(d["maturity_value"] for d in monthly_fds) == 500000.0
        assert sum(d["annual_interest"] for d in monthly_fds) == 36240.0
        assert monthly_fds[0]["tenure_days"] == 390

        # Update one FD via PATCH
        first_id = monthly_fds[0]["id"]
        patch_res = await client.patch(
            f"/api/fixed-deposits/{first_id}",
            json={"payout_type": "QUARTERLY_PAYOUT", "periodic_payout": 0},
        )
        assert patch_res.status_code == 200
        fds_after = (await client.get(f"/api/fixed-deposits?holder_id={h['id']}")).json()["deposits"]
        updated_fd = next(d for d in fds_after if d["id"] == first_id)
        assert updated_fd["payout_type"] == "QUARTERLY_PAYOUT"
        assert updated_fd["periodic_payout"] is None


@pytest.mark.asyncio
async def test_bank_account_current_balance_and_march31_preceding_fy_balances(db_session: AsyncSession) -> None:
    """Verify current balance updates without daily snapshot clutter while keeping preceding FY 31 March balances."""
    from app.models import ManualBalance

    app = create_app()

    async def override_db():
        yield db_session

    async def _override_user():
        return await db_session.get(User, 1)

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = _override_user

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        h = (await client.post("/api/holders", json={"name": "Mehul", "pan": "BANKP1234B"})).json()
        ba = (
            await client.post(
                "/api/bank-accounts",
                json={
                    "holder_id": h["id"],
                    "bank_name": "HDFC Bank",
                    "account_number_masked": "XXXX4321",
                    "account_type": "SAVINGS",
                    "initial_balance": 100000,
                },
            )
        ).json()
        aid = ba["id"]

        # Reject non-31-March dates on /fy-balance
        bad = await client.put(
            f"/api/bank-accounts/{aid}/fy-balance",
            json={"as_of_date": "2025-04-15", "balance": 75000},
        )
        assert bad.status_code == 422

        # Save 31 March balances for preceding FYs
        assert (
            await client.put(
                f"/api/bank-accounts/{aid}/fy-balance",
                json={"as_of_date": "2025-03-31", "balance": 85000},
            )
        ).status_code == 200
        assert (
            await client.put(
                f"/api/bank-accounts/{aid}/fy-balance",
                json={"as_of_date": "2026-03-31", "balance": 120000},
            )
        ).status_code == 200

        # Update current live balance twice -> only ONE current-period row, March 31 rows untouched
        assert (
            await client.put(f"/api/bank-accounts/{aid}/current-balance", json={"balance": 140000})
        ).status_code == 200
        assert (
            await client.put(f"/api/bank-accounts/{aid}/current-balance", json={"balance": 155000})
        ).status_code == 200

        res = (await client.get(f"/api/bank-accounts?holder_id={h['id']}")).json()
        assert len(res["preceding_fys"]) >= 6
        acct = res["accounts"][0]
        assert acct["latest_balance"] == 155000.0
        assert acct["fy_balances"]["2025-03-31"] == 85000.0
        assert acct["fy_balances"]["2026-03-31"] == 120000.0

        # Total rows in ManualBalance for this account should be exactly 3 (2025-03-31, 2026-03-31, today)
        mb_rows = (
            await db_session.execute(select(ManualBalance).where(ManualBalance.account_id == aid))
        ).scalars().all()
        assert len(mb_rows) == 3

        # Verify FY-end snapshots matrix picks up the 31 March balances cleanly
        snaps = (await client.get("/api/fy-snapshots")).json()["snapshots"]
        fy25 = next(s for s in snaps if s["fy"] == "FY 2024-25")
        fy26 = next(s for s in snaps if s["fy"] == "FY 2025-26")
        assert fy25["consolidated_net_worth"] == 85000.0
        assert fy26["consolidated_net_worth"] == 120000.0


@pytest.mark.asyncio
async def test_dashboard_category_breakdown_pan_timeline_and_graph_series(db_session: AsyncSession) -> None:
    """Verify Dashboard breakdown/PAN timeline include Bank, FD, PPF, Loans & Gold/PPF endpoints return series."""
    app = create_app()

    async def override_db():
        yield db_session

    async def _override_user():
        return await db_session.get(User, 1)

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = _override_user

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        seed = (await client.post("/api/demo/seed")).json()
        assert seed["seeded"] is True

        dash = (await client.get("/api/portfolio/summary")).json()
        cats = {c["key"]: c for c in dash["category_breakdown"]}
        assert set(cats.keys()) == {"MF", "GOLD", "EQUITY", "FD", "BANK", "PPF", "NPS", "LOANS"}
        assert cats["BANK"]["value"] > 0
        assert cats["FD"]["value"] > 0
        assert cats["PPF"]["value"] > 0
        assert cats["NPS"]["value"] > 0
        assert cats["LOANS"]["value"] > 0 and cats["LOANS"]["is_liability"] is True

        # Check Dashboard net worth matches PAN timeline latest consolidated net worth
        pan_tl = (await client.get("/api/portfolio/pan-timeline")).json()
        assert len(pan_tl["series"]) > 0
        latest_pan_nw = pan_tl["series"][-1]["consolidated"]
        assert abs(latest_pan_nw - dash["kpis"]["total_net_worth"]) < 5.0

        # Timeline points include split bank_cash & fd_ppf fields
        last_pt = dash["timeline"][-1]
        assert last_pt["bank_cash"] > 0
        assert last_pt["fd_ppf"] > 0
        assert last_pt["liabilities"] > 0

        # Family summary rows expose bank_balance & fd_ppf
        assert dash["family_summary"][0]["bank_balance"] >= 0

        # PPF endpoint exposes chronological growth curve; Gold exposes IBJA series
        ppf = (await client.get("/api/ppf-epf")).json()
        assert len(ppf["timeline"]) >= 2
        assert ppf["timeline"][-1]["balance"] == ppf["total_balance"]

        gold = (await client.get("/api/gold/summary")).json()
        assert len(gold["ibja_history_series"]) >= 1


@pytest.mark.asyncio
async def test_simple_nps_xirr_projection_delete_and_fy_benchmarks(db_session: AsyncSession) -> None:
    """Verify simple NPS contributions + manual value XIRR projection, edit/delete, and FY Sensex/Nifty/CPI matrix."""
    from app.engine.nps import NpsFlowItem, NpsValuationPoint, evaluate_nps_simple

    # 1. Exact Photo 2 spreadsheet math check:
    # 5 contributions totaling ₹1,53,166, Present Value on 04 Jul 2026 = ₹2,04,757 -> XIRR ~9.79%
    flows = [
        NpsFlowItem(1, date(2022, 8, 18), Decimal("50915")),
        NpsFlowItem(2, date(2023, 4, 17), Decimal("50118")),
        NpsFlowItem(3, date(2024, 4, 8), Decimal("50118")),
        NpsFlowItem(4, date(2025, 4, 11), Decimal("1015")),
        NpsFlowItem(5, date(2026, 7, 4), Decimal("1000")),
    ]
    vals = [NpsValuationPoint(1, date(2026, 7, 4), Decimal("204757"))]

    at_snap = evaluate_nps_simple(flows, vals, eval_date=date(2026, 7, 4))
    assert at_snap.invested == Decimal("153166")
    assert at_snap.projected_value == Decimal("204757")
    assert at_snap.xirr_pct is not None and 9.7 <= at_snap.xirr_pct <= 9.9
    assert not at_snap.is_projected

    # Future projection after 04 Jul 2026 compounds cleanly at solved XIRR
    in_dec = evaluate_nps_simple(flows, vals, eval_date=date(2026, 12, 9))
    assert in_dec.is_projected is True
    assert in_dec.projected_value > Decimal("204757")

    # 2. Full API CRUD (create, edit, delete) + FY Matrix with Sensex, Nifty 50 & India CPI
    app = create_app()

    async def override_db():
        yield db_session

    async def _override_user():
        return await db_session.get(User, 1)

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = _override_user

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        h = (await client.post("/api/holders", json={"name": "Karan Patel", "pan": "KARAN1234K"})).json()
        c1 = (
            await client.post(
                "/api/nps/contributions",
                json={"holder_id": h["id"], "pran": "110147534544", "date": "2022-08-18", "amount": 50915},
            )
        ).json()
        c2 = (
            await client.post(
                "/api/nps/contributions",
                json={"holder_id": h["id"], "pran": "110147534544", "date": "2023-04-17", "amount": 50118},
            )
        ).json()
        v1 = (
            await client.post(
                "/api/nps/valuations",
                json={"holder_id": h["id"], "pran": "110147534544", "as_of_date": "2025-03-31", "value": 186624},
            )
        ).json()
        v2 = (
            await client.post(
                "/api/nps/valuations",
                json={"holder_id": h["id"], "pran": "110147534544", "as_of_date": "2026-07-04", "value": 204757},
            )
        ).json()

        # Add a bank account + Sensex & Nifty benchmark prices for FY comparisons
        await client.post(
            "/api/bank-accounts",
            json={"holder_id": h["id"], "bank_name": "SBI", "account_number_masked": "XXXX0001", "initial_balance": 50000, "initial_balance_date": "2025-03-31"},
        )
        sx = (await client.post("/api/assets", json={"asset_class": "BENCHMARK", "symbol_or_amfi_code": "^BSESN", "name": "BSE Sensex"})).json()
        nf = (await client.post("/api/assets", json={"asset_class": "BENCHMARK", "symbol_or_amfi_code": "^NSEI", "name": "Nifty 50"})).json()
        await client.post(f"/api/assets/{sx['id']}/prices", json=[{"date": "2023-03-31", "price": 58991}, {"date": "2024-03-31", "price": 73651}, {"date": "2025-03-31", "price": 77414}, {"date": "2026-03-31", "price": 73134}, {"date": today_ist().isoformat(), "price": 84328}])
        await client.post(f"/api/assets/{nf['id']}/prices", json=[{"date": "2023-03-31", "price": 17359}, {"date": "2024-03-31", "price": 22326}, {"date": "2025-03-31", "price": 23519}, {"date": "2026-03-31", "price": 22500}, {"date": today_ist().isoformat(), "price": 25800}])

        nps_sum = (await client.get(f"/api/nps/summary?holder_id={h['id']}")).json()
        assert len(nps_sum["accounts"]) == 1
        assert nps_sum["accounts"][0]["invested"] == 101033.0
        assert nps_sum["accounts"][0]["projected_value"] > 204757.0
        assert nps_sum["simple_total_value"] == nps_sum["total_value"]

        # Dashboard summary includes Simple NPS automatically
        dash = (await client.get(f"/api/portfolio/summary?holder_id={h['id']}")).json()
        cats = {c["key"]: c for c in dash["category_breakdown"]}
        assert cats["NPS"]["value"] > 204757.0

        # FY Snapshots exposes per-bank breakdown rows + Sensex + Nifty + India CPI
        assert (await client.put("/api/fy-snapshots/inflation", json={"fy": "FY 2026-27", "inflation_pct": 4.2})).status_code == 200
        snaps = (await client.get("/api/fy-snapshots")).json()["snapshots"]
        fy25 = next(s for s in snaps if s["fy"] == "FY 2024-25")
        assert fy25["india_inflation_pct"] == 4.6
        assert fy25["sensex_open"] == 73651.0
        assert fy25["sensex_close"] == 77414.0
        assert fy25["sensex_gain_pct"] == pytest.approx(5.11, abs=0.05)
        assert fy25["nifty50_gain_pct"] == pytest.approx(5.34, abs=0.05)
        row_labels = {r["label"]: r for r in fy25["breakdown_rows"]}
        assert row_labels["SBI"]["total"] == 50000.0
        assert row_labels["NPS"]["total"] == 186624.0

        fy26 = next(s for s in snaps if s["fy"] == "FY 2025-26")
        assert fy26["sensex_open"] == 77414.0
        assert fy26["sensex_close"] == 73134.0
        assert fy26["sensex_gain_pct"] == pytest.approx(-5.53, abs=0.05)
        assert fy26["nifty50_open"] == 23519.0
        assert fy26["nifty50_close"] == 22500.0

        fy_cur = next(s for s in snaps if s["fy"] == "FY 2026-27")
        assert fy_cur["india_inflation_pct"] == 4.2
        assert fy_cur["sensex_open"] == 73134.0
        assert fy_cur["sensex_close"] == 84328.0
        assert fy_cur["sensex_gain_pct"] == pytest.approx(15.31, abs=0.05)
        assert fy_cur["nifty50_open"] == 22500.0
        assert fy_cur["nifty50_close"] == 25800.0

        # Delete contribution & valuation cleanly
        assert (await client.delete(f"/api/nps/contributions/{c2['id']}")).status_code == 204
        assert (await client.delete(f"/api/nps/valuations/{v1['id']}")).status_code == 204
        assert (await client.delete(f"/api/nps/valuations/{v2['id']}")).status_code == 204
        nps_after_del = (await client.get(f"/api/nps/summary?holder_id={h['id']}")).json()
        assert len(nps_after_del["accounts"][0]["contributions"]) == 1
        assert nps_after_del["accounts"][0]["contributions"][0]["id"] == c1["id"]
        assert nps_after_del["accounts"][0]["valuations"] == []


@pytest.mark.asyncio
async def test_blank_asset_name_does_not_break_list_assets_or_mf_holdings(db_session: AsyncSession) -> None:
    """Legacy/blank asset names must not cause GET /api/assets 500 or blank PATCH mutations."""
    holder = Holder(name="Investor", pan="ABCDE9999K")
    blank_nps = Asset(asset_class="NPS", symbol_or_amfi_code="SM008001", name="")
    mf_asset = Asset(
        asset_class="MF",
        symbol_or_amfi_code="119551",
        name="Parag Parikh Flexi Cap Fund",
        equity_pct=Decimal("90"),
        debt_pct=Decimal("10"),
    )
    db_session.add_all([holder, blank_nps, mf_asset])
    await db_session.flush()
    db_session.add(
        Transaction(
            holder_id=holder.id,
            asset_id=mf_asset.id,
            folio_or_ref="123456/01",
            date=date(2024, 1, 15),
            type="BUY",
            units=Decimal("100"),
            nav_or_price=Decimal("70"),
            amount=Decimal("7000"),
        )
    )
    db_session.add(PriceHistory(asset_id=mf_asset.id, date=today_ist(), price=Decimal("80")))
    await db_session.commit()

    app = create_app()

    async def override_db():
        yield db_session

    async def _override_user():
        return await db_session.get(User, 1)

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = _override_user

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        assets_res = await client.get("/api/assets")
        assert assets_res.status_code == 200
        by_code = {a["symbol_or_amfi_code"]: a for a in assets_res.json()}
        assert by_code["SM008001"]["name"] == "SM008001"

        mf_res = await client.get("/api/mutual-funds/holdings?include_exited=true&include_equity=true")
        assert mf_res.status_code == 200
        assert len(mf_res.json()["holdings"]) == 1
        assert mf_res.json()["holdings"][0]["scheme_name"] == "Parag Parikh Flexi Cap Fund"

        bad_empty = await client.patch(f"/api/assets/{mf_asset.id}", json={"name": ""})
        assert bad_empty.status_code == 422
        bad_spaces = await client.patch(f"/api/assets/{mf_asset.id}", json={"name": "   "})
        assert bad_spaces.status_code == 422


@pytest.mark.asyncio
async def test_mf_deep_dive_nav_vs_benchmark_series(db_session: AsyncSession) -> None:
    """Verify deep-dive exposes separate historical NAV vs Benchmark series and benchmark metadata."""
    holder = Holder(name="Tester", pan="ABCDE1111T")
    mf = Asset(asset_class="MF", symbol_or_amfi_code="122639", name="Parag Parikh Flexi Cap", equity_pct=Decimal("100"))
    nifty = Asset(asset_class="BENCHMARK", symbol_or_amfi_code="^NSEI", name="Nifty 50 Index", equity_pct=Decimal("100"))
    db_session.add_all([holder, mf, nifty])
    await db_session.flush()

    today = today_ist()
    pre_tx = date(2023, 1, 2)
    first_tx = date(2024, 1, 15)
    db_session.add_all([
        PriceHistory(asset_id=mf.id, date=pre_tx, price=Decimal("50")),
        PriceHistory(asset_id=mf.id, date=first_tx, price=Decimal("65")),
        PriceHistory(asset_id=mf.id, date=today, price=Decimal("85")),
        PriceHistory(asset_id=nifty.id, date=pre_tx, price=Decimal("18000")),
        PriceHistory(asset_id=nifty.id, date=first_tx, price=Decimal("22000")),
        PriceHistory(asset_id=nifty.id, date=today, price=Decimal("24500")),
        Transaction(
            holder_id=holder.id,
            asset_id=mf.id,
            folio_or_ref="9001",
            date=first_tx,
            type="BUY",
            units=Decimal("100"),
            nav_or_price=Decimal("65"),
            amount=Decimal("6500"),
        ),
    ])
    await db_session.commit()

    app = create_app()

    async def override_db():
        yield db_session

    async def _override_user():
        return await db_session.get(User, 1)

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = _override_user

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        res = await client.get(f"/api/mutual-funds/{mf.id}/deep-dive?benchmark=^NSEI")
        assert res.status_code == 200
        body = res.json()
        assert body["first_txn_date"] == first_tx.isoformat()
        assert body["benchmark"] == {"symbol": "^NSEI", "name": "Nifty 50 Index", "has_prices": True}
        nav_pts = body["nav_benchmark_series"]
        assert len(nav_pts) >= 3
        assert nav_pts[0]["date"] == pre_tx.isoformat()
        assert nav_pts[0]["nav"] == 50.0
        assert nav_pts[0]["benchmark_price"] == 18000.0
        assert nav_pts[-1]["date"] == today.isoformat()
        assert nav_pts[-1]["nav"] == 85.0
        assert nav_pts[-1]["benchmark_price"] == 24500.0


@pytest.mark.asyncio
async def test_sync_status_hides_nps_when_no_nps_assets(db_session: AsyncSession) -> None:
    """Price Sync Status Panel excludes NPS when no unit-linked NPS assets exist in DB."""
    from datetime import UTC, datetime

    from app.models import SyncLog

    db_session.add_all([
        SyncLog(source="NPS", status="FAILED", assets_updated=0, prices_inserted=0, error_message="old 404", started_at=datetime.now(UTC)),
        SyncLog(source="AMFI_MF", status="SUCCESS", assets_updated=1, prices_inserted=5, started_at=datetime.now(UTC)),
    ])
    await db_session.commit()

    app = create_app()

    async def override_db():
        yield db_session

    async def _override_user():
        return await db_session.get(User, 1)

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = _override_user

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        st = await client.get("/api/sync/status")
        assert st.status_code == 200
        sources = [s["source"] for s in st.json()["sources"]]
        assert "NPS" not in sources
        assert "AMFI_MF" in sources


@pytest.mark.asyncio
async def test_idcw_growth_counterpart_resolution_and_dividend_fallback(db_session: AsyncSession) -> None:
    """IDCW funds resolve AMFI Growth counterparts (or fall back to dividend-adjusted NAV)."""
    from app.services.price_sync import (
        ensure_idcw_growth_counterpart_prices,
        is_idcw_scheme_name,
        score_growth_candidate,
    )

    assert is_idcw_scheme_name("Parag Parikh Conservative Hybrid Fund - Direct Plan Monthly IDCW")
    assert not is_idcw_scheme_name("Parag Parikh Flexi Cap Fund - Direct Plan - Growth")

    s_match = score_growth_candidate(
        "Parag Parikh Conservative Hybrid Fund - Direct Plan - Monthly IDCW Payout",
        "Parag Parikh Conservative Hybrid Fund - Direct Plan - Growth",
    )
    s_reg = score_growth_candidate(
        "Parag Parikh Conservative Hybrid Fund - Direct Plan - Monthly IDCW Payout",
        "Parag Parikh Conservative Hybrid Fund - Regular Plan - Growth",
    )
    s_other = score_growth_candidate(
        "Parag Parikh Conservative Hybrid Fund - Direct Plan - Monthly IDCW Payout",
        "Parag Parikh Flexi Cap Fund - Direct Plan - Growth",
    )
    assert s_match > 100
    assert s_reg < 0
    assert s_other < 0

    holder = Holder(name="Holder", pan="ABCDE5555F")
    idcw_asset = Asset(
        asset_class="MF",
        symbol_or_amfi_code="148961",
        name="Parag Parikh Conservative Hybrid Fund - Direct Plan Monthly IDCW",
        equity_pct=Decimal("20"),
        debt_pct=Decimal("80"),
    )
    db_session.add_all([holder, idcw_asset])
    await db_session.flush()
    today = today_ist()
    t0 = today - timedelta(days=40)
    t1 = today - timedelta(days=10)
    db_session.add_all([
        PriceHistory(asset_id=idcw_asset.id, date=t0, price=Decimal("10.00")),
        PriceHistory(asset_id=idcw_asset.id, date=t1, price=Decimal("10.10")),
        PriceHistory(asset_id=idcw_asset.id, date=today, price=Decimal("10.20")),
        Transaction(
            holder_id=holder.id,
            asset_id=idcw_asset.id,
            folio_or_ref="55501",
            date=t0,
            type="BUY",
            units=Decimal("1000"),
            nav_or_price=Decimal("10.00"),
            amount=Decimal("10000"),
        ),
        Transaction(
            holder_id=holder.id,
            asset_id=idcw_asset.id,
            folio_or_ref="55501",
            date=t1,
            type="IDCW_PAYOUT",
            units=Decimal("0"),
            nav_or_price=Decimal("10.10"),
            amount=Decimal("1010"),
        ),
    ])
    await db_session.commit()

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url.endswith("/mf/148961"):
            return httpx.Response(
                200,
                json={
                    "meta": {"scheme_name": "Parag Parikh Conservative Hybrid Fund - Direct Plan - Monthly IDCW Payout"},
                    "data": [],
                },
            )
        if "/mf/search" in url:
            return httpx.Response(
                200,
                json=[
                    {"schemeCode": 148959, "schemeName": "Parag Parikh Conservative Hybrid Fund - Regular Plan - Growth"},
                    {"schemeCode": 148958, "schemeName": "Parag Parikh Conservative Hybrid Fund - Direct Plan - Growth"},
                ],
            )
        if url.endswith("/mf/148958"):
            return httpx.Response(
                200,
                json={
                    "data": [
                        {"date": today.strftime("%d-%m-%Y"), "nav": "15.80"},
                        {"date": t0.strftime("%d-%m-%Y"), "nav": "14.20"},
                    ]
                },
            )
        return httpx.Response(404)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as mock_client:
        meta, g_series = await ensure_idcw_growth_counterpart_prices(db_session, idcw_asset, client=mock_client)

    assert meta is not None and meta["amfi_code"] == "148958"
    assert g_series is not None and g_series.get_price_locf(today).price == Decimal("15.8000")

    # Deep dive endpoint now automatically reads cached MF_GROWTH:148958 without external HTTP
    app = create_app()

    async def override_db():
        yield db_session

    async def _override_user():
        return await db_session.get(User, 1)

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = _override_user

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        res = await client.get(f"/api/mutual-funds/{idcw_asset.id}/deep-dive")
        assert res.status_code == 200
        body = res.json()
        assert body["asset"]["is_idcw"] is True
        assert body["asset"]["equity_pct"] == 20.0
        assert body["asset"]["growth_counterpart"]["amfi_code"] == "148958"
        assert body["nav_benchmark_series"][-1]["nav"] == 10.2
        assert body["nav_benchmark_series"][-1]["non_idcw_nav"] == 15.8
        # Sec 50AA (<35% equity bought after Apr 1, 2023) => no LTCG eligibility date
        assert body["lots"][0]["is_ltcg_eligible"] is False
        assert body["lots"][0]["ltcg_eligibility_date"] is None


@pytest.mark.asyncio
async def test_fd_considered_liquid_cash_and_multi_fy_taxes_paid(db_session: AsyncSession) -> None:
    """FDs count in Cash allocation & Liquid Net Worth; Tax Center lists/edits all-PAN historical Taxes Paid."""
    app = create_app()

    async def override_db():
        yield db_session

    async def _override_user():
        return await db_session.get(User, 1)

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = _override_user

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        h1 = (await client.post("/api/holders", json={"name": "Member A", "pan": "AAAAA1111A"})).json()
        h2 = (await client.post("/api/holders", json={"name": "Member B", "pan": "BBBBB2222B"})).json()

        await client.post(
            "/api/bank-accounts",
            json={"holder_id": h1["id"], "bank_name": "HDFC", "account_number_masked": "1111", "initial_balance": 50000},
        )
        start_fd = (today_ist() - timedelta(days=180)).isoformat()
        mat_fd = (today_ist() + timedelta(days=185)).isoformat()
        await client.post(
            "/api/fixed-deposits",
            json={
                "holder_id": h1["id"],
                "bank": "ICICI",
                "principal": 100000,
                "interest_rate": 7.0,
                "compounding_freq": "QUARTERLY",
                "payout_type": "CUMULATIVE",
                "start_date": start_fd,
                "maturity_date": mat_fd,
            },
        )
        ppf = (
            await client.post(
                "/api/ppf-epf",
                json={"holder_id": h1["id"], "account_type": "PPF", "institution": "SBI", "start_date": start_fd},
            )
        ).json()
        await client.post(
            "/api/ppf-epf/ledger",
            json={"account_id": ppf["id"], "date": start_fd, "entry_type": "OPENING_BALANCE", "amount": 200000},
        )

        tot = (await client.get("/api/portfolio/summary")).json()
        liq = (await client.get("/api/portfolio/summary?liquid_only=true")).json()

        tot_alloc = {a["bucket"]: a["current_value"] for a in tot["allocation"]}
        liq_alloc = {a["bucket"]: a["current_value"] for a in liq["allocation"]}
        # Bank (50k) + FD (~103.5k) live in Cash; PPF (200k) lives in Debt (and excluded when liquid_only=true)
        assert tot_alloc["Cash"] > 150000.0
        assert tot_alloc["Debt"] == pytest.approx(200000.0, abs=1.0)
        assert liq_alloc["Cash"] == tot_alloc["Cash"]
        assert liq_alloc["Debt"] == 0.0
        assert liq["kpis"]["total_net_worth"] == tot_alloc["Cash"]

        # Multi-PAN Multi-FY Taxes Paid History + PATCH
        p1 = (
            await client.post(
                "/api/tax/taxes-paid",
                json={
                    "holder_id": h1["id"],
                    "fy": "FY 2020-21",
                    "date": "2021-03-15",
                    "tax_type": "ADVANCE_TAX",
                    "source_or_challan": "Challan 280",
                    "amount": 35000,
                },
            )
        ).json()
        p2 = (
            await client.post(
                "/api/tax/taxes-paid",
                json={
                    "holder_id": h2["id"],
                    "fy": "FY 2022-23",
                    "date": "2023-03-10",
                    "tax_type": "TDS",
                    "source_or_challan": "Employer",
                    "amount": 20000,
                },
            )
        ).json()

        hist = (await client.get("/api/tax/taxes-paid")).json()
        assert len(hist["entries"]) == 2
        assert hist["grand_total"] == 55000.0
        assert hist["grand_total_by_holder"][str(h1["id"])] == 35000.0
        assert hist["grand_total_by_holder"][str(h2["id"])] == 20000.0

        upd = await client.patch(f"/api/tax/taxes-paid/{p1['id']}", json={"amount": 40000, "fy": "FY 2021-22"})
        assert upd.status_code == 200
        hist2 = (await client.get("/api/tax/taxes-paid")).json()
        assert hist2["grand_total"] == 60000.0
        row_21 = next(m for m in hist2["matrix"] if m["fy"] == "FY 2021-22")
        assert row_21["by_holder"][str(h1["id"])] == 40000.0
        assert p2["id"] in [e["id"] for e in hist2["entries"]]


@pytest.mark.asyncio
async def test_mf_debt_reclassification_and_capital_gains_dividend_matrix(db_session: AsyncSession) -> None:
    """Verify US Equity/Conservative Hybrid/Unclaimed decoupled allocation & CG/Dividend matrix + SEBI/holdings sync."""
    from app.models import MfCatalog
    from app.services.asset_classification import (
        TAX_DEBT_SPECIFIED,
        TAX_EQUITY_65,
        TAX_NON_DEBT_24M,
        infer_mf_allocation_and_tax,
    )
    from app.services.cas_importer import _infer_asset_split, reconcile_misclassified_mf_assets

    assert _infer_asset_split("NIPPON INDIA - US EQUITY OPPORTUNITIES FUND - DIRECT GROWTH PLAN", "EQUITY") == (Decimal("100"), Decimal("0"), Decimal("0"))
    assert _infer_asset_split("ICICI Prudential US Bluechip Equity Fund - Direct Plan - Growth", "EQUITY") == (Decimal("100"), Decimal("0"), Decimal("0"))
    assert infer_mf_allocation_and_tax("NIPPON INDIA - US EQUITY OPPORTUNITIES FUND - DIRECT GROWTH PLAN")[3] == TAX_NON_DEBT_24M
    assert _infer_asset_split("Parag Parikh Conservative Hybrid Fund - Direct Plan Monthly IDCW", "EQUITY") == (Decimal("20"), Decimal("80"), Decimal("0"))
    assert _infer_asset_split("PGIM India Unclaimed Fund - Redemption Plan Less than 3 years", "EQUITY") == (Decimal("0"), Decimal("100"), Decimal("0"))
    assert _infer_asset_split("Parag Parikh Flexi Cap Fund - Direct Plan Growth", "EQUITY") == (Decimal("100"), Decimal("0"), Decimal("0"))
    assert _infer_asset_split("HDFC Balanced Advantage Fund - Direct Plan - Growth Option", "HYBRID") == (Decimal("65"), Decimal("35"), Decimal("0"))

    holder = Holder(name="Mehul", pan="MEHUL1234M")
    us_eq = Asset(
        asset_class="MF",
        symbol_or_amfi_code="134923",
        name="NIPPON INDIA - US EQUITY OPPORTUNITIES FUND - DIRECT GROWTH PLAN",
        equity_pct=Decimal("100"),
    )
    cons_hyb = Asset(
        asset_class="MF",
        symbol_or_amfi_code="148961",
        name="Parag Parikh Conservative Hybrid Fund - Direct Plan Monthly IDCW",
        equity_pct=Decimal("65"),
        debt_pct=Decimal("35"),
    )
    ind_eq = Asset(
        asset_class="MF",
        symbol_or_amfi_code="122639",
        name="Parag Parikh Flexi Cap Fund - Direct Plan Growth",
        equity_pct=Decimal("100"),
    )
    # Multi-asset fund driven dynamically from MfCatalog SEBI category + AMC holdings
    multi_asset = Asset(
        asset_class="MF",
        symbol_or_amfi_code="150999",
        name="Demo Dynamic Multi Asset Fund - Direct Growth",
        equity_pct=Decimal("100"),
    )
    db_session.add_all([holder, us_eq, cons_hyb, ind_eq, multi_asset])
    db_session.add(
        MfCatalog(
            scheme_code="150999",
            scheme_name="Demo Dynamic Multi Asset Fund",
            broad_category="Hybrid",
            sebi_category="Multi Asset Allocation",
            plan="DIRECT",
            option="GROWTH",
            holdings_json={
                "holdings": [
                    {"name": "HDFC Bank", "sector": "Financial Services", "weight_pct": 58.0},
                    {"name": "GOI 2033", "sector": "Sovereign Debt", "weight_pct": 22.0},
                    {"name": "Nippon Gold ETF", "sector": "Gold ETF", "weight_pct": 20.0},
                ]
            },
        )
    )
    await db_session.flush()

    fixed_count = await reconcile_misclassified_mf_assets(db_session)
    assert fixed_count == 4
    await db_session.refresh(us_eq)
    await db_session.refresh(cons_hyb)
    await db_session.refresh(multi_asset)
    assert Decimal(str(us_eq.equity_pct)) == Decimal("100")
    assert us_eq.tax_classification == TAX_NON_DEBT_24M
    assert Decimal(str(cons_hyb.equity_pct)) == Decimal("20")
    assert cons_hyb.tax_classification == TAX_DEBT_SPECIFIED
    assert Decimal(str(multi_asset.equity_pct)) == Decimal("58")
    assert Decimal(str(multi_asset.debt_pct)) == Decimal("22")
    assert Decimal(str(multi_asset.gold_pct)) == Decimal("20")
    assert multi_asset.tax_classification == TAX_EQUITY_65

    # Manual custom override lock must prevent auto-sync from overwriting custom splits
    multi_asset.equity_pct = Decimal("60")
    multi_asset.debt_pct = Decimal("25")
    multi_asset.gold_pct = Decimal("15")
    multi_asset.is_custom_allocation = True
    await db_session.flush()
    assert await reconcile_misclassified_mf_assets(db_session) == 0
    await db_session.refresh(multi_asset)
    assert Decimal(str(multi_asset.equity_pct)) == Decimal("60")

    db_session.add_all([
        # US Equity bought 2021-01-10, sold 2025-05-01 (>24m, pre-Apr23 => Debt LTCG +20,000)
        Transaction(holder_id=holder.id, asset_id=us_eq.id, folio_or_ref="F1", date=date(2021, 1, 10), type="BUY", units=Decimal("1000"), nav_or_price=Decimal("20"), amount=Decimal("20000")),
        Transaction(holder_id=holder.id, asset_id=us_eq.id, folio_or_ref="F1", date=date(2025, 5, 1), type="REDEMPTION", units=Decimal("1000"), nav_or_price=Decimal("40"), amount=Decimal("40000")),
        # Conservative Hybrid bought 2024-01-10 (<35% equity post-Apr23), sold 2026-06-01 => Debt STCG +5,000 + IDCW Dividend +3,000
        Transaction(holder_id=holder.id, asset_id=cons_hyb.id, folio_or_ref="F2", date=date(2024, 1, 10), type="BUY", units=Decimal("1000"), nav_or_price=Decimal("10"), amount=Decimal("10000")),
        Transaction(holder_id=holder.id, asset_id=cons_hyb.id, folio_or_ref="F2", date=date(2026, 6, 1), type="REDEMPTION", units=Decimal("1000"), nav_or_price=Decimal("15"), amount=Decimal("15000")),
        Transaction(holder_id=holder.id, asset_id=cons_hyb.id, folio_or_ref="F2", date=date(2026, 5, 15), type="IDCW_PAYOUT", units=Decimal("0"), nav_or_price=Decimal("0"), amount=Decimal("3000")),
        # Indian Equity bought 2024-01-10, sold 2025-06-01 => Equity LTCG +15,000
        Transaction(holder_id=holder.id, asset_id=ind_eq.id, folio_or_ref="F3", date=date(2024, 1, 10), type="BUY", units=Decimal("100"), nav_or_price=Decimal("500"), amount=Decimal("50000")),
        Transaction(holder_id=holder.id, asset_id=ind_eq.id, folio_or_ref="F3", date=date(2025, 6, 1), type="REDEMPTION", units=Decimal("100"), nav_or_price=Decimal("650"), amount=Decimal("65000")),
    ])
    await db_session.commit()

    app = create_app()

    async def override_db():
        yield db_session

    async def _override_user():
        return await db_session.get(User, 1)

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = _override_user

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        cg = (await client.get("/api/tax/capital-gains-matrix")).json()
        r25 = next(r for r in cg["rows"] if r["fy"] == "FY 2025-26")
        r26 = next(r for r in cg["rows"] if r["fy"] == "FY 2026-27")
        assert r25["debt_ltcg"] == 20000.0
        assert r25["equity_ltcg"] == 15000.0
        assert r26["debt_stcg"] == 5000.0
        assert r26["dividend"] == 3000.0
        assert cg["grand_total"]["debt_ltcg"] == 20000.0
        assert cg["grand_total"]["debt_stcg"] == 5000.0
        assert cg["grand_total"]["equity_ltcg"] == 15000.0
        assert cg["grand_total"]["dividend"] == 3000.0


@pytest.mark.asyncio
async def test_idcw_gross_recovery_before_tds_in_tax_and_cg_matrix(db_session: AsyncSession) -> None:
    """Tax Center & CG Matrix recover pre-TDS Gross IDCW from per-unit CAS rate notes."""
    holder = Holder(name="Div Investor", pan="DIVIN1234D")
    mf = Asset(asset_class="MF", symbol_or_amfi_code="148961", name="Hybrid Monthly IDCW", equity_pct=Decimal("20"))
    db_session.add_all([holder, mf])
    await db_session.flush()
    db_session.add_all([
        Transaction(holder_id=holder.id, asset_id=mf.id, folio_or_ref="D1", date=date(2026, 4, 10), type="BUY", units=Decimal("118639.249"), nav_or_price=Decimal("50"), amount=Decimal("5931962.45")),
        # Regular 10% TDS: Gross 118639.249 * 0.25 = 29659.81, CAS net = 26693.81 (2966 TDS)
        Transaction(holder_id=holder.id, asset_id=mf.id, folio_or_ref="D1", date=date(2026, 11, 25), type="IDCW_PAYOUT", units=Decimal("0"), nav_or_price=Decimal("0"), amount=Decimal("26693.81"), notes="***IDCW Paid @ Rs.0.25 per unit - NEFT***"),
        # Second folio with no TDS (below ₹10k threshold): 1000 * 0.25 = 250.00
        Transaction(holder_id=holder.id, asset_id=mf.id, folio_or_ref="D2", date=date(2026, 4, 10), type="BUY", units=Decimal("1000"), nav_or_price=Decimal("50"), amount=Decimal("50000")),
        Transaction(holder_id=holder.id, asset_id=mf.id, folio_or_ref="D2", date=date(2026, 11, 25), type="IDCW_PAYOUT", units=Decimal("0"), nav_or_price=Decimal("0"), amount=Decimal("250.00"), notes="***IDCW Paid @ Rs.0.25 per unit - NEFT***"),
    ])
    await db_session.commit()

    app = create_app()

    async def override_db():
        yield db_session

    async def _override_user():
        return await db_session.get(User, 1)

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = _override_user

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        cg = (await client.get("/api/tax/capital-gains-matrix")).json()
        r26 = next(r for r in cg["rows"] if r["fy"] == "FY 2026-27")
        assert r26["dividend"] == pytest.approx(29659.81 + 250.0, abs=0.02)

        ts = (await client.get(f"/api/tax/summary?holder_id={holder.id}&fy=FY+2026-27")).json()
        assert ts["auto_income"]["idcw_income"] == pytest.approx(29659.81 + 250.0, abs=0.02)


@pytest.mark.asyncio
async def test_cas_stamp_duty_charges_and_sec50aa_intl_fof_fy2526_carveout(db_session: AsyncSession) -> None:
    """
    1) CAS STAMP_DUTY_TAX folds into preceding purchase `charges` (without creating duplicate rows).
    2) From 2025-04-01 onward (Finance Act 2024), Overseas/Gold FoFs bought >=2023-04-01 regain >24m LTCG,
       while >65% Debt funds remain Sec 50AA STCG.
    """
    import json as _json

    app = create_app()

    async def override_db():
        yield db_session

    async def _override_user():
        return await db_session.get(User, 1)

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = _override_user

    cas_payload = {
        "investor_info": {"name": "Rohan Sharma"},
        "folios": [
            {
                "pan": "ROHAN1234N",
                "folio": "4991986",
                "amc": "Nippon India MF",
                "schemes": [
                    {
                        "scheme": "NIPPON INDIA - US EQUITY OPPORTUNITIES FUND - DIRECT GROWTH PLAN",
                        "amfi": "134923",
                        "type": "EQUITY",
                        "transactions": [
                            {"date": "2023-04-06", "type": "PURCHASE", "units": "1000", "nav": "24.5785", "amount": "24578.50"},
                            {"date": "2023-04-06", "type": "STAMP_DUTY_TAX", "units": "0", "nav": "0", "amount": "1.23"},
                            {"date": "2026-11-27", "type": "REDEMPTION", "units": "-1000", "nav": "45.3129", "amount": "-45312.90"},
                        ],
                    },
                    {
                        "scheme": "Parag Parikh Conservative Hybrid Fund - Direct Plan Monthly IDCW",
                        "amfi": "148961",
                        "type": "EQUITY",
                        "transactions": [
                            {"date": "2023-05-10", "type": "PURCHASE", "units": "1000", "nav": "10.00", "amount": "10000.00"},
                            {"date": "2023-05-10", "type": "STAMP_DUTY_TAX", "units": "0", "nav": "0", "amount": "0.50"},
                            {"date": "2026-11-27", "type": "REDEMPTION", "units": "-1000", "nav": "12.50", "amount": "-12500.00"},
                        ],
                    },
                ],
            }
        ],
    }

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        res = await client.post(
            "/api/cas/import",
            files={"file": ("cas.json", _json.dumps(cas_payload), "application/json")},
        )
        assert res.status_code == 200
        imp = res.json()
        assert imp["transactions_imported"] == 4
        assert imp["skipped_ignored"] == 2

        # US Equity gain = 45312.90 - (24578.50 + 1.23 stamp duty) = 20733.17 -> Debt LTCG (>24m from FY25-26)
        # Conservative Hybrid (>65% debt) gain = 12500 - (10000 + 0.50 stamp duty) = 2499.50 -> Sec 50AA Debt STCG
        cg = (await client.get("/api/tax/capital-gains-matrix")).json()
        r26 = next(r for r in cg["rows"] if r["fy"] == "FY 2026-27")
        assert r26["debt_ltcg"] == pytest.approx(20733.17, abs=0.05)
        assert r26["debt_stcg"] == pytest.approx(2499.50, abs=0.05)


@pytest.mark.asyncio
async def test_cas_segregation_merger_and_reversal_edge_cases(db_session: AsyncSession) -> None:
    """
    Anonymized regression suite covering long-CAS special event types:
    - SEGREGATION (side-pocket units with nav=None, amount=None -> 0 cost basis, no phantom outflow)
    - SWITCH_OUT_MERGER + SWITCH_IN_MERGER (FIFO exit on merged scheme + entry into target scheme)
    - REVERSAL (negative units + negative amount depletes FIFO lot & cancels cashflow)
    - MISC (ignored informational row)
    """
    import json as _json

    app = create_app()

    async def override_db():
        yield db_session

    async def _override_user():
        return await db_session.get(User, 1)

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = _override_user

    cas_payload = {
        "investor_info": {"name": "Synthetic Tester"},
        "folios": [
            {
                "pan": "SYNTH1234S",
                "folio": "99887766",
                "amc": "Sample Mutual Fund",
                "schemes": [
                    {
                        "scheme": "Sample Credit Risk Fund Segregated Portfolio 1",
                        "amfi": "148001",
                        "type": "DEBT",
                        "transactions": [
                            {"date": "2020-01-24", "type": "SEGREGATION", "units": "500.000", "nav": None, "amount": None},
                            {"date": "2022-06-15", "type": "MISC", "units": "0", "nav": "0", "amount": None},
                        ],
                    },
                    {
                        "scheme": "Sample Legacy Equity Fund Direct Growth",
                        "amfi": "120001",
                        "type": "EQUITY",
                        "transactions": [
                            {"date": "2018-01-10", "type": "PURCHASE", "units": "100", "nav": "400", "amount": "40000"},
                            {"date": "2018-01-10", "type": "PURCHASE_SIP", "units": "10", "nav": "400", "amount": "4000"},
                            {"date": "2018-01-12", "type": "REVERSAL", "units": "-10", "nav": "400", "amount": "-4000"},
                            {"date": "2018-06-01", "type": "SWITCH_OUT_MERGER", "units": "-100", "nav": "490", "amount": "-49000"},
                        ],
                    },
                    {
                        "scheme": "Sample Merged Equity Fund Direct Growth",
                        "amfi": "120002",
                        "type": "EQUITY",
                        "transactions": [
                            {"date": "2018-06-01", "type": "SWITCH_IN_MERGER", "units": "245", "nav": "200", "amount": "49000"},
                        ],
                    },
                ],
            }
        ],
    }

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        res = await client.post(
            "/api/cas/import",
            files={"file": ("cas_special.json", _json.dumps(cas_payload), "application/json")},
        )
        assert res.status_code == 200
        imp = res.json()
        assert imp["transactions_imported"] == 6
        assert imp["skipped_ignored"] == 1

        mf = (await client.get("/api/mutual-funds/holdings?include_exited=true")).json()
        by_code = {h["amfi_code"]: h for h in mf["holdings"]}
        # Segregated portfolio has 500 units at ₹0 cost basis
        assert by_code["148001"]["units"] == pytest.approx(500.0, abs=1e-4)
        assert by_code["148001"]["invested_amount"] == 0.0
        # Legacy fund had SIP reversed & merged out -> 0 remaining units
        assert by_code["120001"]["units"] == pytest.approx(0.0, abs=1e-4)
        # Merged fund holds 245 units @ ₹49,000 cost basis
        assert by_code["120002"]["units"] == pytest.approx(245.0, abs=1e-4)
        assert by_code["120002"]["invested_amount"] == pytest.approx(49000.0, abs=0.01)







