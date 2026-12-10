from __future__ import annotations

import math
from datetime import date, timedelta
from decimal import Decimal

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.database import get_db
from app.engine.mf_research import (
    _extract_idcw_events,
    analyze_scheme_quant,
    backtest_historical_investment,
    build_idcw_tri_series,
    compute_correlation_matrix,
    compute_idcw_analysis,
    compute_stock_overlap,
    summarize_holdings_analytics,
)
from app.engine.pricing import PriceSeries
from app.main import create_app
from app.models import Asset, Holder, PriceHistory, Transaction, User
from app.services.mf_research_svc import build_scheme_factsheet, sync_mf_research_catalog
from app.services.price_sync import parse_amfi_nav_txt


def _make_daily_series(
    start: date,
    days: int,
    base: float,
    ann_cagr: float,
    wave_amp: float = 0.0,
) -> PriceSeries:
    pts: list[tuple[date, Decimal]] = []
    for i in range(days):
        d = start + timedelta(days=i)
        if d.weekday() >= 5:
            continue
        t = i / 365.25
        val = base * ((1.0 + ann_cagr) ** t) * (1.0 + wave_amp * math.sin(i / 45.0))
        pts.append((d, Decimal(f"{val:.4f}")))
    return PriceSeries(pts, assume_sorted=True)


def test_parse_amfi_nav_txt_supports_both_6_and_8_columns() -> None:
    sample = """
Scheme Code;ISIN Div Payout/ ISIN Growth;ISIN Div Reinvestment;Scheme Name;Plan;Option;Net Asset Value;Date
122639;INF879O01027;-;Parag Parikh Flexi Cap Fund;Direct Plan;Growth Option;97.1308;09-Dec-2026
120503;INF846K01164;-;Axis ELSS Tax Saver Fund-Direct Plan-Growth;25.4100;09-Dec-2026
"""
    parsed = parse_amfi_nav_txt(sample)
    assert "122639" in parsed
    assert parsed["122639"] == (date(2026, 12, 9), Decimal("97.1308"))
    assert "120503" in parsed
    assert parsed["120503"] == (date(2026, 12, 9), Decimal("25.4100"))

    from app.services.mf_research_svc import _canonicalize_sebi_category, _collapse_tokens, _norm_scheme_tokens

    assert _canonicalize_sebi_category("Childrens Fund") == "Children's Fund"
    assert _canonicalize_sebi_category("Childrens' Fund") == "Children's Fund"
    assert _canonicalize_sebi_category("Children’s Fund") == "Children's Fund"
    assert _canonicalize_sebi_category("Banking and PSU Debt Fund") == "Banking & PSU Fund"
    assert _canonicalize_sebi_category("Banking and PSU Fund") == "Banking & PSU Fund"
    assert _collapse_tokens(_norm_scheme_tokens("HDFC Flexi Cap Fund")) == _collapse_tokens(_norm_scheme_tokens("HDFC FLEXICAP"))


def test_mf_quant_trailing_rolling_risk_score_and_closet_index_flag() -> None:
    start = date(2020, 1, 1)
    days = 2200  # ~6 years
    bench = _make_daily_series(start, days, base=12000.0, ann_cagr=0.12, wave_amp=0.04)
    strong_fund = _make_daily_series(start, days, base=30.0, ann_cagr=0.17, wave_amp=0.03)
    closet_fund = _make_daily_series(start, days, base=20.0, ann_cagr=0.11, wave_amp=0.04)

    res_strong = analyze_scheme_quant(
        strong_fund,
        bench,
        expense_ratio=0.35,
        broad_category="Equity",
        is_direct=True,
    )
    assert res_strong.trailing_returns["1Y"] == pytest.approx(17.0, abs=5.0)
    assert res_strong.trailing_returns["3Y"] == pytest.approx(17.0, abs=2.5)
    assert res_strong.trailing_returns["5Y"] == pytest.approx(17.0, abs=1.5)
    assert res_strong.risk_metrics["alpha_pct"] > 3.0
    assert res_strong.risk_metrics["sharpe_ratio"] > 0.5
    assert res_strong.rolling_returns["3Y"]["observations"] > 40
    assert res_strong.rolling_returns["3Y"]["pct_beat_benchmark"] >= 85.0
    assert res_strong.quant_score["total"] >= 70.0
    assert len(res_strong.fy_returns) >= 4
    assert len(res_strong.chart_series) > 50

    res_closet = analyze_scheme_quant(
        closet_fund,
        bench,
        expense_ratio=1.15,
        broad_category="Equity",
        is_direct=True,
    )
    assert res_closet.risk_metrics["r_squared_pct"] >= 92.0
    assert res_closet.risk_metrics["alpha_pct"] < 0
    assert any("Closet-Indexing" in s["title"] for s in res_closet.signals)
    assert res_closet.quant_score["total"] < res_strong.quant_score["total"]


def test_historical_sip_and_lumpsum_backtest() -> None:
    start = date(2021, 1, 1)
    series = _make_daily_series(start, 1500, base=50.0, ann_cagr=0.15)

    sip = backtest_historical_investment(
        series,
        mode="SIP",
        amount=10000.0,
        start_date=date(2022, 1, 1),
        end_date=date(2024, 12, 31),
        step_up_pct=10.0,
    )
    assert sip["invested"] > 360000.0  # stepped up in yr2 & yr3
    assert sip["current_value"] > sip["invested"]
    assert sip["xirr_pct"] == pytest.approx(15.0, abs=1.5)

    lump = backtest_historical_investment(
        series,
        mode="LUMPSUM",
        amount=100000.0,
        start_date=date(2022, 1, 1),
        end_date=date(2024, 1, 1),
    )
    assert lump["invested"] == 100000.0
    assert lump["xirr_pct"] == pytest.approx(15.0, abs=0.8)


def test_correlation_matrix_and_stock_overlap_summary() -> None:
    start = date(2022, 1, 1)
    s1 = _make_daily_series(start, 1100, base=100.0, ann_cagr=0.14, wave_amp=0.05)
    s2 = _make_daily_series(start, 1100, base=50.0, ann_cagr=0.12, wave_amp=0.05)
    corr = compute_correlation_matrix({"A": s1, "B": s2})
    assert corr["matrix"][0][0] == 1.0
    assert corr["matrix"][0][1] > 0.90

    h_a = [
        {"isin": "INE040A01034", "name": "HDFC Bank", "sector": "Financials", "weight_pct": 8.5, "pe": 18.0, "market_cap": "Large Cap"},
        {"isin": "INE009A01021", "name": "Infosys", "sector": "IT", "weight_pct": 6.0, "pe": 25.0, "market_cap": "Large Cap"},
    ]
    h_b = [
        {"isin": "INE040A01034", "name": "HDFC Bank", "sector": "Financials", "weight_pct": 5.0, "pe": 18.0},
        {"isin": "INE467B01029", "name": "TCS", "sector": "IT", "weight_pct": 7.0, "pe": 28.0},
    ]
    ov = compute_stock_overlap(h_a, h_b)
    assert ov["has_holdings"] is True
    assert ov["overlap_pct"] == 5.0
    assert ov["common_count"] == 1
    assert ov["common_stocks"][0]["name"] == "HDFC Bank"

    summary = summarize_holdings_analytics(h_a)
    assert summary["has_holdings"] is True
    assert summary["total_stocks"] == 2
    assert summary["weighted_pe"] == pytest.approx((8.5 * 18.0 + 6.0 * 25.0) / 14.5, abs=0.05)
    assert summary["sectors"][0]["sector"] == "Financials"


@pytest.mark.asyncio
async def test_mf_research_api_end_to_end(db_session: AsyncSession) -> None:
    import httpx

    # Seed benchmark (^NSEI) and 1 owned fund so portfolio-fit & held_only work
    h = Holder(user_id=1, name="Researcher", pan="RESCH1234R", default_tax_regime="NEW")
    bench = Asset(asset_class="BENCHMARK", symbol_or_amfi_code="^NSEI", name="Nifty 50", equity_pct=100)
    f1 = Asset(asset_class="MF", symbol_or_amfi_code="122639", isin="INF879O01027", name="Parag Parikh Flexi Cap Direct Growth", equity_pct=100)
    db_session.add_all([h, bench, f1])
    await db_session.flush()
    db_session.add(Transaction(holder_id=h.id, asset_id=f1.id, folio_or_ref="1001", date=date(2023, 1, 10), type="BUY", units=Decimal("100"), nav_or_price=Decimal("50"), amount=Decimal("5000")))

    # Daily price points for Nifty 50 and PPFAS + 2nd fund via MockTransport
    start = date(2020, 1, 1)
    bench_s = _make_daily_series(start, 2200, base=12000.0, ann_cagr=0.12, wave_amp=0.03)
    f1_s = _make_daily_series(start, 2200, base=30.0, ann_cagr=0.17, wave_amp=0.02)
    f2_s = _make_daily_series(start, 2200, base=40.0, ann_cagr=0.15, wave_amp=0.03)
    for d, p in zip(bench_s.dates, bench_s.prices, strict=False):
        db_session.add(PriceHistory(asset_id=bench.id, date=d, price=p, source="TEST"))
    for d, p in zip(f1_s.dates, f1_s.prices, strict=False):
        db_session.add(PriceHistory(asset_id=f1.id, date=d, price=p, source="TEST"))
    await db_session.commit()

    amfi_txt = """
Scheme Code;ISIN Div Payout/ ISIN Growth;ISIN Div Reinvestment;Scheme Name;Plan;Option;Net Asset Value;Date
Open Ended Schemes(Equity Scheme - Flexi Cap Fund)
PPFAS Mutual Fund
122639;INF879O01027;-;Parag Parikh Flexi Cap Fund;Direct Plan;Growth Option;97.1308;09-Dec-2026
122640;INF879O01019;-;Parag Parikh Flexi Cap Fund;Regular Plan;Growth Option;89.5000;09-Dec-2026
HDFC Mutual Fund
118989;INF179K01XQ0;-;HDFC Mid-Cap Opportunities Fund;Direct Plan;Growth Option;190.1200;09-Dec-2026
"""
    kuvera_list = {
        "Equity": {
            "Flexi Cap Fund": {
                "PPFAS_MF": [
                    {"c": "PP001ZG-GR", "n": "Parag Parikh Flexi Cap Growth Direct Plan", "re": "Z", "r": {"1": 15.2, "3": 17.1, "5": 18.5, "inception": 19.0}, "v": 11.8, "kc": "Equity"},
                    {"c": "PP001RG-GR", "n": "Parag Parikh Flexi Cap Growth Regular Plan", "re": "Z", "r": {"1": 14.1, "3": 16.0, "5": 17.4, "inception": 17.8}, "v": 11.8, "kc": "Equity"},
                ]
            },
            "Mid Cap Fund": {
                "HDFC_MF": [
                    {"c": "HDMCG-GR", "n": "HDFC Mid Cap Opportunities Growth Direct Plan", "re": "Z", "r": {"1": 18.0, "3": 21.0, "5": 22.0, "inception": 19.5}, "v": 14.2, "kc": "Equity"}
                ]
            },
        }
    }

    def handler(req: httpx.Request) -> httpx.Response:
        url = str(req.url)
        if "NAVAll.txt" in url:
            return httpx.Response(200, text=amfi_txt)
        if "list.json" in url:
            return httpx.Response(200, json=kuvera_list)
        if "mfapi.in/mf/122639" in url:
            return httpx.Response(200, json={"meta": {"fund_house": "PPFAS Mutual Fund", "scheme_code": 122639}, "data": [{"date": d.strftime("%d-%m-%Y"), "nav": str(p)} for d, p in zip(f1_s.dates, f1_s.prices, strict=False)]})
        if "mfapi.in/mf/118989" in url:
            return httpx.Response(200, json={"meta": {"fund_house": "HDFC Mutual Fund", "scheme_code": 118989}, "data": [{"date": d.strftime("%d-%m-%Y"), "nav": str(p)} for d, p in zip(f2_s.dates, f2_s.prices, strict=False)]})
        if "captnemo.in/kuvera" in url:
            return httpx.Response(200, json=[{
                "code": "PP001ZG-GR",
                "expense_ratio": "0.63",
                "aum": 1467845,
                "fund_manager": "Rajeev Thakkar; Raunak Onkar",
                "fund_rating": 5,
                "crisil_rating": "Very High Risk",
                "portfolio_turnover": "0.35",
                "start_date": "2013-05-24",
                "lump_min": 1000,
                "sip_min": 1000,
            }])
        return httpx.Response(404, json={})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as mock_client:
        sync_res = await sync_mf_research_catalog(db_session, force=True, http_client=mock_client)
        assert sync_res["status"] == "SUCCESS"
        assert sync_res["catalog_count"] == 3

        # Pre-warm factsheets via mock transport so details_json caches nav_points cleanly
        fs1 = await build_scheme_factsheet(db_session, "122639", 1, refresh=True, http_client=mock_client)
        fs2 = await build_scheme_factsheet(db_session, "118989", 1, refresh=True, http_client=mock_client)
        assert fs1["scheme"]["expense_ratio"] == 0.63
        assert fs1["scheme"]["aum_cr"] == 146784.5
        assert fs1["scheme"]["fund_manager"] == "Rajeev Thakkar; Raunak Onkar"
        assert fs1["counterpart_plan"]["plan"] == "REGULAR"
        assert fs2["quant_score"]["total"] > 0

    app = create_app()

    async def _override_db():
        yield db_session

    async def _override_user():
        return await db_session.get(User, 1)

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_current_user] = _override_user

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        flt = (await client.get("/api/mf-research/filters")).json()
        assert flt["catalog_count"] == 3

        scr = (await client.get("/api/mf-research/screener?plan=DIRECT&option=GROWTH")).json()
        assert scr["total"] == 2
        assert any(i["scheme_code"] == "122639" and i["is_held"] is True for i in scr["items"])

        fs_held = (await client.get("/api/mf-research/schemes/122639")).json()
        assert fs_held["scheme"]["is_held"] is True
        assert fs_held["held_asset_id"] is not None
        fs_unheld = (await client.get("/api/mf-research/schemes/118989")).json()
        assert fs_unheld["scheme"]["is_held"] is False
        assert fs_unheld["held_asset_id"] is None

        # Watchlist toggle
        assert (await client.post("/api/mf-research/watchlist/118989")).json()["watched"] is True
        scr_w = (await client.get("/api/mf-research/screener?watchlist_only=true")).json()
        assert [i["scheme_code"] for i in scr_w["items"]] == ["118989"]

        # Import holdings CSV on both funds & verify compare stock overlap + sector split + P/E
        csv1 = "Name,ISIN,Sector,Weight %,PE,Market Cap\nHDFC Bank,INE040A01034,Financials,8.0,18.0,Large Cap\nCoal India,INE522F01014,Energy,6.0,9.0,Large Cap\n"
        csv2 = "Name,ISIN,Sector,Weight %,PE,Market Cap\nHDFC Bank,INE040A01034,Financials,5.5,18.0,Large Cap\nTCS,INE467B01029,IT,7.0,28.0,Large Cap\n"
        h1 = (await client.post("/api/mf-research/schemes/122639/holdings", json={"raw_text": csv1})).json()
        h2 = (await client.post("/api/mf-research/schemes/118989/holdings", json={"raw_text": csv2})).json()
        assert h1["total_stocks"] == 2 and h1["weighted_pe"] is not None
        assert h2["total_stocks"] == 2

        cmp = (await client.post("/api/mf-research/compare", json={"scheme_codes": ["122639", "118989"]})).json()
        assert len(cmp["schemes"]) == 2
        assert len(cmp["rebased_series"]) > 20
        assert cmp["correlation"]["matrix"][0][1] > 0.85
        assert cmp["stock_overlap_matrix"][0][1] == 5.5

        bt = (await client.post("/api/mf-research/schemes/122639/backtest", json={"mode": "SIP", "amount": 10000, "start_date": "2022-01-01", "end_date": "2024-12-31", "step_up_pct": 10})).json()
        assert bt["invested"] > 360000
        assert bt["xirr_pct"] is not None

        ov = (await client.get("/api/mf-research/portfolio-overlap")).json()
        assert "correlation" in ov


def test_idcw_payout_reconstruction_and_tax_drag() -> None:
    start = date(2022, 1, 1)
    days = 1100  # ~3 years
    daily_growth = math.pow(1.12, 1.0 / 365.0) - 1.0
    g_pts: list[tuple[date, Decimal]] = []
    i_pts: list[tuple[date, Decimal]] = []
    g_nav = 100.0
    i_nav = 20.0
    expected_payouts = 0

    for k in range(days):
        dt = start + timedelta(days=k)
        if k > 0:
            g_nav *= (1.0 + daily_growth)
            i_nav *= (1.0 + daily_growth)
            # Monthly IDCW payout on the 25th (~0.6% of cum-NAV)
            if dt.day == 25:
                i_nav *= (1.0 - 0.006)
                expected_payouts += 1
        g_pts.append((dt, Decimal(f"{g_nav:.4f}")))
        i_pts.append((dt, Decimal(f"{i_nav:.4f}")))

    g_series = PriceSeries(g_pts, assume_sorted=True)
    i_series = PriceSeries(i_pts, assume_sorted=True)

    events, method = _extract_idcw_events(i_series, g_series)
    assert method == "GROWTH_PAIR"
    assert abs(len(events) - expected_payouts) <= 1

    tri = build_idcw_tri_series(i_series, events)
    tri_stats = analyze_scheme_quant(tri)
    assert tri_stats.trailing_returns["1Y"] is not None
    assert 11.4 <= tri_stats.trailing_returns["1Y"] <= 12.6

    analysis = compute_idcw_analysis(
        i_series,
        g_series,
        broad_category="Equity",
        sebi_category="Flexi Cap Fund",
        scheme_name="Sample Flexi Cap Fund - Direct Plan - Monthly IDCW",
        quant_score_total=75.0,
    )
    assert analysis["available"] is True
    assert analysis["frequency"]["label"] == "Monthly"
    assert analysis["frequency"]["consistency_3y_pct"] >= 90.0
    assert 0.55 <= analysis["payout_stats"]["avg_payout_pct_nav"] <= 0.65
    assert 6.8 <= analysis["payout_stats"]["ttm_payout_yield_pct"] <= 7.8
    assert len(analysis["fy_breakdown"]) >= 3
    assert analysis["tax_comparison"]["available"] is True
    s30 = next(r for r in analysis["tax_comparison"]["slabs"] if r["slab_pct"] == 30)
    assert s30["idcw_tax_paid"] > s30["swp_tax_paid"]
    assert s30["tax_saved_with_swp"] > 0


@pytest.mark.asyncio
async def test_held_only_excludes_exited_schemes(db_session: AsyncSession) -> None:
    import httpx

    from app.models import MfCatalog

    user = User(email="heldcheck@koshx.local", name="Held Check", password_hash="x", role="USER", is_active=True)
    db_session.add(user)
    await db_session.flush()
    holder = Holder(user_id=user.id, name="Test Holder", pan="ABCDE1234F", default_tax_regime="NEW")
    holder2 = Holder(user_id=user.id, name="Spouse Holder", pan="FGHIJ5678K", default_tax_regime="NEW")
    db_session.add_all([holder, holder2])
    await db_session.flush()

    active_asset = Asset(
        asset_class="MF",
        symbol_or_amfi_code="148961",
        isin="INF879O01167",
        name="Parag Parikh Conservative Hybrid Fund - Direct Monthly IDCW",
    )
    active_asset_h2 = Asset(
        asset_class="MF",
        symbol_or_amfi_code="118968",
        isin="INF179K01WA6",
        name="HDFC Balanced Advantage Fund - Direct Plan - Growth",
    )
    exited_asset = Asset(
        asset_class="MF",
        symbol_or_amfi_code="101977",
        isin="INF179K01010",
        name="HDFC Prudence Fund - Regular Plan - Growth",
    )
    db_session.add_all([active_asset, active_asset_h2, exited_asset])
    await db_session.flush()

    # Active H1: 100 units bought, none sold
    db_session.add(
        Transaction(
            holder_id=holder.id,
            asset_id=active_asset.id,
            folio_or_ref="F1",
            date=date(2024, 1, 10),
            type="BUY",
            units=Decimal("100"),
            nav_or_price=Decimal("11"),
            amount=Decimal("1100"),
        )
    )
    # Active H2: 50 units bought, none sold
    db_session.add(
        Transaction(
            holder_id=holder2.id,
            asset_id=active_asset_h2.id,
            folio_or_ref="F3",
            date=date(2024, 2, 10),
            type="BUY",
            units=Decimal("50"),
            nav_or_price=Decimal("500"),
            amount=Decimal("25000"),
        )
    )
    # Exited H1: 100 units bought, 100 units redeemed
    db_session.add_all([
        Transaction(
            holder_id=holder.id,
            asset_id=exited_asset.id,
            folio_or_ref="F2",
            date=date(2022, 1, 10),
            type="BUY",
            units=Decimal("100"),
            nav_or_price=Decimal("50"),
            amount=Decimal("5000"),
        ),
        Transaction(
            holder_id=holder.id,
            asset_id=exited_asset.id,
            folio_or_ref="F2",
            date=date(2024, 6, 10),
            type="REDEMPTION",
            units=Decimal("100"),
            nav_or_price=Decimal("70"),
            amount=Decimal("7000"),
        ),
    ])

    db_session.add_all([
        MfCatalog(
            scheme_code="148961",
            isin_growth="INF879O01167",
            scheme_name="Parag Parikh Conservative Hybrid Fund",
            amc="PPFAS Mutual Fund",
            broad_category="Hybrid",
            sebi_category="Conservative Hybrid Fund",
            plan="DIRECT",
            option="IDCW",
            details_json={"option_label": "Monthly IDCW Payout"},
        ),
        MfCatalog(
            scheme_code="118968",
            isin_growth="INF179K01WA6",
            scheme_name="HDFC Balanced Advantage Fund",
            amc="HDFC Mutual Fund",
            broad_category="Hybrid",
            sebi_category="Balanced Advantage Fund",
            plan="DIRECT",
            option="GROWTH",
            details_json={"option_label": "Growth Option"},
        ),
        MfCatalog(
            scheme_code="101977",
            isin_growth="INF179K01010",
            scheme_name="HDFC Balanced Advantage Fund (Ex-Prudence)",
            amc="HDFC Mutual Fund",
            broad_category="Hybrid",
            sebi_category="Balanced Advantage Fund",
            plan="REGULAR",
            option="GROWTH",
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
        res = (await client.get("/api/mf-research/screener?held_only=true&plan=ALL&option=ALL")).json()
        codes = sorted(it["scheme_code"] for it in res["items"])
        assert codes == ["118968", "148961"]
        assert all(it["is_held"] is True for it in res["items"])

        res_h1 = (await client.get(f"/api/mf-research/screener?held_only=true&holder_id={holder.id}&plan=ALL&option=ALL")).json()
        assert [it["scheme_code"] for it in res_h1["items"]] == ["148961"]
        assert res_h1["items"][0]["option_label"] == "Monthly IDCW Payout"

        res_h2 = (await client.get(f"/api/mf-research/screener?held_only=true&holder_id={holder2.id}&plan=ALL&option=ALL")).json()
        assert [it["scheme_code"] for it in res_h2["items"]] == ["118968"]
        assert res_h2["items"][0]["option_label"] == "Growth Option"

        all_res = (await client.get("/api/mf-research/screener?plan=ALL&option=ALL")).json()
        by_code = {it["scheme_code"]: it for it in all_res["items"]}
        assert by_code["148961"]["is_held"] is True
        assert by_code["101977"]["is_held"] is False


@pytest.mark.asyncio
async def test_screener_async_enrichment_queue_and_weekly_ttl(
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from datetime import UTC, datetime

    import httpx

    from app.models import MfCatalog
    from app.services import mf_research_svc as svc
    from app.services.mf_research_svc import (
        QUANT_REFRESH_INTERVAL_DAYS,
        enqueue_screener_enrichment,
        enrich_single_scheme_summary,
        parse_amfi_catalog_txt,
    )

    async def _noop_worker() -> None:
        return None

    monkeypatch.setattr(svc, "_run_enrichment_worker", _noop_worker)

    # Verify full-text Income Distribution option parses cleanly as IDCW
    amfi_txt = (
        "Open Ended Schemes(Other Scheme - Gold ETF)\n"
        "Kotak Mahindra Mutual Fund\n"
        "119780;-;INF174K01010;Kotak Gold Fund;Direct Plan;Payout of Income Distribution cum capital withdrawal option;51.54;09-Dec-2026\n"
    )
    parsed = parse_amfi_catalog_txt(amfi_txt)
    assert len(parsed) == 1
    assert parsed[0]["option"] == "IDCW"

    user = User(email="enrich@koshx.local", name="Enrich Tester", password_hash="x", role="USER", is_active=True)
    db_session.add(user)
    await db_session.flush()

    now = datetime.now(UTC)
    fresh_row = MfCatalog(
        scheme_code="151750",
        isin_growth="INF179KC1GE1",
        scheme_name="HDFC Defence Fund",
        amc="HDFC Mutual Fund",
        broad_category="Equity",
        sebi_category="Sectoral / Thematic",
        plan="DIRECT",
        option="GROWTH",
        expense_ratio=0.90,
        quant_score=84.0,
        details_json={"quant_computed_at": now.isoformat()},
    )
    missing_row = MfCatalog(
        scheme_code="152082",
        isin_growth="INF179KC1GH4",
        scheme_name="HDFC Pharma and Healthcare Fund",
        amc="HDFC Mutual Fund",
        broad_category="Equity",
        sebi_category="Sectoral / Thematic",
        plan="DIRECT",
        option="GROWTH",
    )
    stale_row = MfCatalog(
        scheme_code="150581",
        isin_growth="INF754K01QX0",
        scheme_name="Edelweiss Gold and Silver ETF FOF",
        amc="Edelweiss Mutual Fund",
        broad_category="Equity",
        sebi_category="Fund of Funds (Domestic)",
        plan="DIRECT",
        option="GROWTH",
        expense_ratio=0.40,
        quant_score=65.0,
        details_json={"quant_computed_at": (now - timedelta(days=QUANT_REFRESH_INTERVAL_DAYS + 1)).isoformat()},
    )
    db_session.add_all([fresh_row, missing_row, stale_row])
    await db_session.commit()

    # Queue without spawning background task so test stays deterministic
    q_res = await enqueue_screener_enrichment(db_session, ["151750", "152082", "150581"], start_worker=False)
    assert q_res["refresh_interval_days"] == QUANT_REFRESH_INTERVAL_DAYS
    assert "151750" not in q_res["queued"]  # fresh -> skipped
    assert set(q_res["queued"]) == {"152082", "150581"}

    # Clean up test-inserted module queue before finishing
    from app.services import mf_research_svc as svc
    svc._enrich_deque.clear()
    svc._enrich_queued_set.clear()

    series = _make_daily_series(date(2021, 1, 1), 1500, 10.0, 0.18)

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if "mfapi.in/mf/152082" in url:
            return httpx.Response(200, json={
                "meta": {"fund_house": "HDFC Mutual Fund", "scheme_code": 152082},
                "data": [{"date": d.strftime("%d-%m-%Y"), "nav": str(p)} for d, p in zip(series.dates, series.prices, strict=False)],
            })
        if "captnemo.in/kuvera" in url:
            return httpx.Response(200, json=[{
                "code": "HDPH-GR",
                "expense_ratio": "0.85",
                "aum": 14500,
                "fund_manager": "Nikhil Mathur",
                "start_date": "2023-10-04",
            }])
        return httpx.Response(404, json={})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as mock_client:
        ok = await enrich_single_scheme_summary(db_session, "152082", http_client=mock_client)
        assert ok is True

    app = create_app()

    async def _override_db():
        yield db_session

    async def _override_user():
        return user

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_current_user] = _override_user

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        st = (await client.get("/api/mf-research/screener/enrich-status?codes=151750,152082,150581")).json()
        by_code = {it["scheme_code"]: it for it in st["items"]}
        assert by_code["151750"]["quant_stale"] is False
        assert by_code["152082"]["expense_ratio"] == 0.85
        assert by_code["152082"]["quant_score"] is not None
        assert by_code["152082"]["quant_stale"] is False
        assert by_code["150581"]["quant_stale"] is True

        # Re-enqueueing 152082 after enrichment should NOT re-queue it (fresh for 7 days)
        re_q = (await client.post("/api/mf-research/screener/enrich", json={"scheme_codes": ["151750", "152082"]})).json()
        assert re_q["queued"] == []
        assert re_q["pending_codes"] == []

        # Screener should report total=3, scored_count=3 (151750 fresh, 152082 enriched, 150581 stale score)
        scr = (await client.get("/api/mf-research/screener?plan=DIRECT&option=GROWTH")).json()
        assert scr["total"] == 3
        assert scr["scored_count"] == 3

        # Filtered enrich for Sectoral / Thematic should find 0 stale (both 151750 and 152082 are fresh)
        flt_eq = (await client.post("/api/mf-research/screener/enrich-filtered", json={
            "sebi_category": "Sectoral / Thematic",
            "plan": "DIRECT",
            "option": "GROWTH",
        })).json()
        assert flt_eq["target_codes"] == []

        # Filtered enrich for Fund of Funds (Domestic) should target stale 150581
        flt_fof = (await client.post("/api/mf-research/screener/enrich-filtered", json={
            "sebi_category": "Fund of Funds (Domestic)",
            "plan": "DIRECT",
            "option": "GROWTH",
        })).json()
        assert flt_fof["target_codes"] == ["150581"]
        svc._enrich_deque.clear()
        svc._enrich_queued_set.clear()

    # Prewarm should target stale Direct Growth (150581) and skip fresh ones (151750, 152082)
    def pw_handler(request: httpx.Request) -> httpx.Response:
        if "mfapi.in/mf/150581" in str(request.url):
            return httpx.Response(200, json={
                "meta": {"fund_house": "Edelweiss Mutual Fund", "scheme_code": 150581},
                "data": [{"date": d.strftime("%d-%m-%Y"), "nav": str(p)} for d, p in zip(series.dates, series.prices, strict=False)],
            })
        return httpx.Response(404, json={})

    async with httpx.AsyncClient(transport=httpx.MockTransport(pw_handler)) as pw_client:
        pw_res = await svc.prewarm_mf_research_scores(db_session, batch_limit=10, http_client=pw_client)
        assert pw_res["targeted"] == 1
        assert pw_res["enriched"] == 1


@pytest.mark.asyncio
async def test_compare_schemes_aligned_rolling_3y_with_staggered_starts(db_session: AsyncSession) -> None:
    from app.models import MfCatalog
    from app.services.mf_research_svc import compare_schemes_service

    s1 = _make_daily_series(date(2019, 1, 1), 1600, base=20.0, ann_cagr=0.14)
    s2 = _make_daily_series(date(2019, 1, 8), 1593, base=30.0, ann_cagr=0.17)  # 7-day staggered start

    r1 = MfCatalog(scheme_code="990001", scheme_name="Fund Alpha Direct Growth", plan="DIRECT", option="GROWTH", broad_category="Equity", sebi_category="Flexi Cap Fund")
    r2 = MfCatalog(scheme_code="990002", scheme_name="Fund Beta Direct Growth", plan="DIRECT", option="GROWTH", broad_category="Equity", sebi_category="Flexi Cap Fund")
    a1 = Asset(asset_class="MF", symbol_or_amfi_code="990001", name="Fund Alpha Direct Growth")
    a2 = Asset(asset_class="MF", symbol_or_amfi_code="990002", name="Fund Beta Direct Growth")
    db_session.add_all([r1, r2, a1, a2])
    await db_session.flush()
    for d, p in zip(s1.dates, s1.prices, strict=False):
        db_session.add(PriceHistory(asset_id=a1.id, date=d, price=p, source="AMFI"))
    for d, p in zip(s2.dates, s2.prices, strict=False):
        db_session.add(PriceHistory(asset_id=a2.id, date=d, price=p, source="AMFI"))
    await db_session.commit()

    res = await compare_schemes_service(db_session, ["990001", "990002"])
    rolling = res["rolling_3y_series"]
    assert len(rolling) > 10
    both_populated = [pt for pt in rolling if pt["990001"] is not None and pt["990002"] is not None]
    assert len(both_populated) > 10

    fs = await build_scheme_factsheet(db_session, "990001", 1)
    peer_codes = [p["scheme_code"] for p in fs.get("category_peers") or []]
    assert peer_codes == ["990002"]
