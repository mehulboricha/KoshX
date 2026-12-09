from __future__ import annotations

from datetime import date
from decimal import Decimal

import pytest

from app.engine.fixed_income import evaluate_fd, simulate_loan
from app.engine.tax_rules import fy_bounds, get_fy, list_fys_between, previous_fy


def test_fd_quarterly_compounding_and_post_tax_yield() -> None:
    val = evaluate_fd(
        principal=Decimal("100000"),
        annual_rate_pct=Decimal("7.5"),
        start_date=date(2024, 4, 1),
        maturity_date=date(2025, 4, 1),
        eval_date=date(2025, 4, 1),
        compounding_freq="QUARTERLY",
        payout_type="CUMULATIVE",
        marginal_tax_rate=Decimal("0.30"),
    )
    # 100000 * (1 + 0.075/4)^4 = 107713.59...
    assert float(val.current_value) == pytest.approx(107713.59, abs=1.0)
    assert float(val.accrued_interest) == pytest.approx(7713.59, abs=1.0)
    assert float(val.effective_annual_yield) == pytest.approx(7.7136, abs=0.01)
    assert float(val.post_tax_yield) == pytest.approx(7.7136 * 0.70, abs=0.01)


def test_fd_payout_mode_keeps_principal_flat() -> None:
    val = evaluate_fd(
        principal=Decimal("500000"),
        annual_rate_pct=Decimal("8.0"),
        start_date=date(2024, 1, 1),
        maturity_date=date(2026, 1, 1),
        eval_date=date(2025, 1, 1),
        payout_type="PAYOUT",
    )
    assert val.current_value == Decimal("500000")
    assert float(val.accrued_interest) == pytest.approx(40000.0 * (366.0 / 365.0), abs=5.0)


def test_loan_amortization_and_prepayment_savings() -> None:
    baseline = simulate_loan(
        principal=5_000_000,
        initial_rate_pct=8.5,
        start_date=date(2024, 1, 1),
        tenure_months=240,
        eval_date=date(2025, 1, 1),
    )
    with_prepay = simulate_loan(
        principal=5_000_000,
        initial_rate_pct=8.5,
        start_date=date(2024, 1, 1),
        tenure_months=240,
        eval_date=date(2025, 1, 1),
        prepayments=[(date(2025, 1, 1), 500_000, "REDUCE_TENURE")],
    )
    assert baseline.payoff_months == 240
    assert with_prepay.payoff_months < baseline.payoff_months
    assert with_prepay.total_interest < baseline.total_interest
    assert with_prepay.outstanding_on_eval_date < baseline.outstanding_on_eval_date


def test_indian_fy_helpers() -> None:
    assert get_fy(date(2025, 3, 31)) == "FY 2024-25"
    assert get_fy(date(2025, 4, 1)) == "FY 2025-26"
    assert fy_bounds("FY 2025-26") == (date(2025, 4, 1), date(2026, 3, 31))
    assert previous_fy("FY 2025-26") == "FY 2024-25"
    assert list_fys_between(date(2023, 5, 1), date(2025, 6, 1)) == [
        "FY 2023-24",
        "FY 2024-25",
        "FY 2025-26",
    ]
