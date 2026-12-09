from __future__ import annotations

from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.engine.pricing import PriceSeries, get_price_locf_db
from app.models import Asset, PriceHistory


def test_price_series_locf_in_memory() -> None:
    series = PriceSeries([
        (date(2024, 3, 27), Decimal("101.50")),
        (date(2024, 3, 28), Decimal("102.25")),
        (date(2024, 4, 1), Decimal("103.00")),
    ])

    # Before earliest observation
    assert series.get_price_locf(date(2024, 3, 26)) is None

    # Exact observation
    p_exact = series.get_price_locf(date(2024, 3, 28))
    assert p_exact is not None
    assert p_exact.date == date(2024, 3, 28)
    assert p_exact.price == Decimal("102.25")

    # Weekend/Holiday March 31 FY-end resolves via LOCF to March 28
    p_fy_end = series.get_price_locf(date(2024, 3, 31))
    assert p_fy_end is not None
    assert p_fy_end.date == date(2024, 3, 28)
    assert p_fy_end.price == Decimal("102.25")

    # Future date resolves to latest
    p_future = series.get_price_locf(date(2024, 12, 31))
    assert p_future is not None
    assert p_future.date == date(2024, 4, 1)


@pytest.mark.asyncio
async def test_price_locf_db_and_sqlite_wal(db_session: AsyncSession) -> None:
    mode = (await db_session.execute(text("PRAGMA journal_mode;"))).scalar_one()
    assert str(mode).lower() == "wal"

    asset = Asset(
        asset_class="MF",
        symbol_or_amfi_code="120503",
        name="Axis ELSS Tax Saver Direct Growth",
        equity_pct=Decimal("100"),
        debt_pct=Decimal("0"),
    )
    db_session.add(asset)
    await db_session.flush()

    db_session.add_all([
        PriceHistory(asset_id=asset.id, date=date(2024, 3, 28), price=Decimal("94.1234"), source="AMFI"),
        PriceHistory(asset_id=asset.id, date=date(2024, 4, 2), price=Decimal("95.5000"), source="AMFI"),
    ])
    await db_session.commit()

    assert await get_price_locf_db(db_session, asset.id, date(2024, 3, 27)) is None

    march_31 = await get_price_locf_db(db_session, asset.id, date(2024, 3, 31))
    assert march_31 is not None
    assert march_31.date == date(2024, 3, 28)
    assert march_31.price == Decimal("94.1234")
