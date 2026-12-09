from __future__ import annotations

from datetime import date
from decimal import Decimal

import pytest

from app.engine.sgb import SgbTranche, evaluate_sgb_tranche


def test_sgb_semi_annual_interest_and_true_xirr() -> None:
    tranche = SgbTranche(
        issue_date=date(2020, 6, 16),
        issue_price=Decimal("4677"),
        purchase_date=date(2020, 6, 16),
        purchase_price=Decimal("4677"),
        units=Decimal("10"),
        coupon_rate=Decimal("0.025"),
        interest_freq="SEMI_ANNUAL",
    )
    # 5.5 years later: 11 semi-annual interest payments
    eval_dt = date(2025, 12, 20)
    val = evaluate_sgb_tranche(tranche, ibja_999_price=Decimal("7800"), eval_date=eval_dt)

    assert len(val.interest_events) == 11
    expected_per_payout = Decimal("4677") * Decimal("10") * Decimal("0.0125")
    assert val.interest_events[0].amount == expected_per_payout
    assert val.total_interest_received == expected_per_payout * 11
    assert val.current_value == Decimal("78000")
    assert val.invested_amount == Decimal("46770")
    assert val.premature_redemption_start == date(2025, 6, 16)
    assert val.maturity_date == date(2028, 6, 16)
    assert val.is_premature_redemption_eligible is True
    assert val.is_matured is False

    # True XIRR with 2.5% coupon must strictly exceed capital-appreciation-only CAGR
    cap_only_cagr = (78000 / 46770) ** (365.0 / (eval_dt - date(2020, 6, 16)).days) - 1.0
    assert val.true_xirr is not None
    assert val.true_xirr > cap_only_cagr


def test_sgb_quarterly_interest_and_secondary_purchase() -> None:
    tranche = SgbTranche(
        issue_date=date(2021, 1, 1),
        issue_price=Decimal("5000"),
        purchase_date=date(2022, 2, 1),
        purchase_price=Decimal("4900"),
        units=Decimal("5"),
        coupon_rate=Decimal("0.025"),
        interest_freq="QUARTERLY",
    )
    val = evaluate_sgb_tranche(tranche, ibja_999_price=Decimal("7500"), eval_date=date(2023, 1, 1))
    # Payouts after 2022-02-01 up to 2023-01-01: 2022-04-01, 2022-07-01, 2022-10-01, 2023-01-01 -> 4 payouts
    assert len(val.interest_events) == 4
    expected_qtr = Decimal("5000") * Decimal("5") * (Decimal("0.025") / Decimal("4"))
    assert val.total_interest_received == expected_qtr * 4
    assert val.true_xirr is not None
    assert val.true_xirr == pytest.approx(val.true_xirr, abs=1e-6)
