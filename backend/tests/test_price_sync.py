from __future__ import annotations

from datetime import date
from decimal import Decimal

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Asset, PriceHistory, SyncLog
from app.services.price_sync import (
    parse_amfi_nav_txt,
    parse_ibja_csv,
    parse_ibja_html,
    parse_mfapi_response,
    parse_nps_nav_response,
    parse_yahoo_chart_json,
    sync_all_sources,
)


def test_parsers_mfapi_amfi_yahoo_ibja_nps() -> None:
    mf_pts = parse_mfapi_response({
        "data": [
            {"date": "31-03-2025", "nav": "88.4500"},
            {"date": "28-03-2025", "nav": "87.9000"},
        ]
    })
    assert mf_pts == [
        (date(2025, 3, 31), Decimal("88.4500")),
        (date(2025, 3, 28), Decimal("87.9000")),
    ]

    amfi_txt = (
        "Scheme Code;ISIN Div Payout/ ISIN Growth;ISIN Div Reinvestment;Scheme Name;Net Asset Value;Date\n"
        "122639;INF879O01027;-;Parag Parikh Flexi Cap Fund - Direct Plan - Growth;89.1234;01-Apr-2025\n"
        "999999;-;-;Ignored Fund;10.0;01-Apr-2025\n"
    )
    amfi_res = parse_amfi_nav_txt(amfi_txt, {"122639"})
    assert amfi_res == {"122639": (date(2025, 4, 1), Decimal("89.1234"))}

    yahoo_pts = parse_yahoo_chart_json({
        "chart": {
            "result": [{
                "timestamp": [1743379200],  # 2025-03-31 UTC -> 2025-03-31 IST
                "indicators": {"adjclose": [{"adjclose": [65.25]}]},
            }]
        }
    })
    assert yahoo_pts == [(date(2025, 3, 31), Decimal("65.2500"))]

    html = '<html><body><span id="GoldRatesCompare999">89,540</span></body></html>'
    assert parse_ibja_html(html) == Decimal("8954.00")

    csv_pts = parse_ibja_csv("date,price\n2024-03-28,67250\n2025-03-28,8890\n")
    assert csv_pts == [
        (date(2024, 3, 28), Decimal("6725.00")),
        (date(2025, 3, 28), Decimal("8890.00")),
    ]

    nps_pts = parse_nps_nav_response({"data": [{"date": "2025-03-31", "nav": "45.6789"}]})
    assert nps_pts == [(date(2025, 3, 31), Decimal("45.6789"))]

    nps_detailed_pts = parse_nps_nav_response({
        "Scheme Code": "SM008001",
        "Scheme Name": "NPS TRUST- A/C HDFC PENSION FUND MANAGEMENT LIMITED SCHEME E - TIER I POP",
        "NAV": "57.1273",
        "Last Updated": "08-12-2026",
    })
    assert nps_detailed_pts == [(date(2026, 12, 8), Decimal("57.1273"))]


@pytest.mark.asyncio
async def test_nps_sync_uses_historical_endpoint_and_detailed_fallback(db_session: AsyncSession) -> None:
    nps_hist = Asset(asset_class="NPS", symbol_or_amfi_code="SM008001", name="SM008001", equity_pct=Decimal(100))
    nps_det = Asset(asset_class="NPS", symbol_or_amfi_code="SM008002", name="SM008002", debt_pct=Decimal(100))
    db_session.add_all([nps_hist, nps_det])
    await db_session.commit()

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url == "https://npsnav.in/api/historical/SM008001":
            return httpx.Response(200, json={"data": [{"date": "08-12-2026", "nav": 57.1273}]})
        if url == "https://npsnav.in/api/historical/SM008002":
            return httpx.Response(404)
        if url == "https://npsnav.in/api/detailed/SM008002":
            return httpx.Response(
                200,
                json={
                    "Scheme Code": "SM008002",
                    "Scheme Name": "NPS TRUST - HDFC SCHEME C TIER I",
                    "NAV": "28.4500",
                    "Last Updated": "08-12-2026",
                },
            )
        return httpx.Response(404)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        results = await sync_all_sources(db_session, sources=["NPS"], client=client)

    assert len(results) == 1
    assert results[0]["status"] == "SUCCESS"
    assert results[0]["assets_updated"] == 2
    assert results[0]["prices_inserted"] == 2
    await db_session.refresh(nps_det)
    assert nps_det.name == "NPS TRUST - HDFC SCHEME C TIER I"


@pytest.mark.asyncio
async def test_sync_all_sources_with_mock_transport(db_session: AsyncSession) -> None:
    mf = Asset(asset_class="MF", symbol_or_amfi_code="122639", name="PPFAS Flexi Cap", equity_pct=Decimal(100))
    etf = Asset(asset_class="GOLD_ETF", symbol_or_amfi_code="HDFCGOLD.NS", name="HDFC Gold ETF", gold_pct=Decimal(100))
    sgb = Asset(asset_class="SGB", symbol_or_amfi_code="SGBJUN29I", name="SGB 2021-22", gold_pct=Decimal(100))
    nps = Asset(asset_class="NPS", symbol_or_amfi_code="SM001001", name="HDFC NPS E Tier 1", equity_pct=Decimal(100))
    db_session.add_all([mf, etf, sgb, nps])
    await db_session.commit()

    def handler(request: httpx.Request) -> httpx.Response:
        host = (request.url.host or "").lower()
        if host == "api.mfapi.in":
            return httpx.Response(200, json={"data": [{"date": "28-03-2025", "nav": "88.10"}]})
        if host == "amfiindia.com" or host.endswith(".amfiindia.com"):
            return httpx.Response(200, text="122639;INF;-;PPFAS;89.50;01-Apr-2025\n")
        if host == "finance.yahoo.com" or host.endswith(".finance.yahoo.com"):
            return httpx.Response(
                200,
                json={
                    "chart": {
                        "result": [{
                            "timestamp": [1743379200],
                            "indicators": {"adjclose": [{"adjclose": [66.5]}]},
                        }]
                    }
                },
            )
        if host == "ibjarates.com" or host.endswith(".ibjarates.com"):
            return httpx.Response(200, text='<span id="GoldRatesCompare999">90,120</span>')
        if host == "npsnav.in":
            return httpx.Response(200, json={"data": [{"date": "2025-03-31", "nav": "47.20"}]})
        return httpx.Response(404)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        results = await sync_all_sources(db_session, client=client)

    assert len(results) == 4
    assert all(r["status"] == "SUCCESS" for r in results)

    logs = (await db_session.execute(select(SyncLog))).scalars().all()
    assert len(logs) == 4

    mf_prices = (
        await db_session.execute(select(PriceHistory).where(PriceHistory.asset_id == mf.id))
    ).scalars().all()
    assert len(mf_prices) == 2
