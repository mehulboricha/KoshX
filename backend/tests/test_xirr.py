from __future__ import annotations

from datetime import UTC, date, datetime
from decimal import Decimal

import pytest

from app.engine.xirr import CashFlow, calculate_xirr


def test_xirr_simple_one_year() -> None:
    flows = [
        CashFlow(date(2024, 1, 1), -100_000),
        CashFlow(date(2025, 1, 1), 112_000),  # 366 days (2024 is leap year)
    ]
    rate = calculate_xirr(flows)
    assert rate is not None
    expected = (1.12 ** (365.0 / 366.0)) - 1.0
    assert rate == pytest.approx(expected, abs=1e-6)


def test_xirr_monthly_sip() -> None:
    # 12 monthly SIPs of 10,000, final value 1,30,000 after 1 year
    flows = [CashFlow(date(2024, m, 1), -10_000) for m in range(1, 13)]
    flows.append(CashFlow(date(2025, 1, 1), 130_000))
    rate = calculate_xirr(flows)
    assert rate is not None
    assert 0.14 < rate < 0.17


def test_xirr_negative_return_and_brent_fallback() -> None:
    # Steep 90% loss in 6 months (stress-tests damping and Brent fallback)
    flows = [
        (date(2024, 1, 1), Decimal("-100000")),
        (date(2024, 7, 1), Decimal("10000")),
    ]
    rate = calculate_xirr(flows)
    assert rate is not None
    assert rate < -0.95


def test_xirr_extreme_high_return() -> None:
    # 5x in 30 days (triggers high annualized XIRR)
    flows = [
        CashFlow(date(2025, 1, 1), -10_000),
        CashFlow(date(2025, 1, 31), 50_000),
    ]
    rate = calculate_xirr(flows)
    assert rate is not None
    assert rate > 10.0


def test_xirr_same_day_aggregation_and_datetime_support() -> None:
    dt1 = datetime(2024, 4, 1, 10, 30, tzinfo=UTC)
    dt2 = datetime(2024, 4, 1, 18, 45, tzinfo=UTC)
    flows = [
        (dt1, -50_000),
        (dt2, -50_000),
        (date(2025, 4, 1), 115_000),
    ]
    rate = calculate_xirr(flows)
    assert rate is not None
    assert rate == pytest.approx(0.15, abs=1e-5)


def test_xirr_invalid_cases_return_none() -> None:
    assert calculate_xirr([]) is None
    assert calculate_xirr([CashFlow(date(2024, 1, 1), -10_000)]) is None
    # All negative
    assert calculate_xirr([
        CashFlow(date(2024, 1, 1), -10_000),
        CashFlow(date(2024, 6, 1), -10_000),
    ]) is None
    # All same date
    assert calculate_xirr([
        CashFlow(date(2024, 1, 1), -10_000),
        CashFlow(date(2024, 1, 1), 12_000),
    ]) is None
