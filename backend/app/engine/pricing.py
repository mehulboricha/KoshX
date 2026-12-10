from __future__ import annotations

from bisect import bisect_right
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.engine.fifo import to_pure_date
from app.models.asset import PriceHistory


@dataclass(frozen=True)
class PricePoint:
    date: date
    price: Decimal


class PriceSeries:
    """
    In-memory sorted price series supporting O(log N) Last Observation Carried Forward (LOCF).
    """

    def __init__(
        self,
        points: Iterable[tuple[date | datetime, Decimal | float | int]],
        *,
        assume_sorted: bool = False,
    ) -> None:
        if assume_sorted:
            dates: list[date] = []
            prices: list[Decimal] = []
            for d, p in points:
                dates.append(d if type(d) is date else to_pure_date(d))
                prices.append(p if isinstance(p, Decimal) else Decimal(str(p)))
            self._dates = dates
            self._prices = prices
        else:
            deduped: dict[date, Decimal] = {}
            for d, p in points:
                pure_d = d if type(d) is date else to_pure_date(d)
                deduped[pure_d] = p if isinstance(p, Decimal) else Decimal(str(p))
            sorted_items = sorted(deduped.items(), key=lambda x: x[0])
            self._dates = [item[0] for item in sorted_items]
            self._prices = [item[1] for item in sorted_items]

    @property
    def dates(self) -> list[date]:
        return self._dates

    @property
    def prices(self) -> list[Decimal]:
        return self._prices

    def get_price_locf(self, target_date: date | datetime) -> PricePoint | None:
        """
        Return the most recent price where price_date <= target_date (LOCF).
        Returns None if no price exists on or before target_date.
        """
        d = to_pure_date(target_date)
        idx = bisect_right(self._dates, d) - 1
        if idx < 0:
            return None
        return PricePoint(date=self._dates[idx], price=self._prices[idx])

    def earliest(self) -> PricePoint | None:
        if not self._dates:
            return None
        return PricePoint(date=self._dates[0], price=self._prices[0])

    def latest(self) -> PricePoint | None:
        if not self._dates:
            return None
        return PricePoint(date=self._dates[-1], price=self._prices[-1])


async def get_price_locf_db(
    session: AsyncSession,
    asset_id: int,
    target_date: date | datetime,
) -> PricePoint | None:
    """
    Fetch LOCF price directly from database for `asset_id` on `target_date`.
    Resolves the most recent price where price_date <= target_date.
    """
    d = to_pure_date(target_date)
    stmt = (
        select(PriceHistory.date, PriceHistory.price)
        .where(PriceHistory.asset_id == asset_id, PriceHistory.date <= d)
        .order_by(desc(PriceHistory.date))
        .limit(1)
    )
    row = (await session.execute(stmt)).first()
    if row is None:
        return None
    return PricePoint(date=row.date, price=Decimal(str(row.price)))
