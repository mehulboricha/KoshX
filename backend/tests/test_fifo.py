from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal

import pytest

from app.engine.fifo import (
    LedgerTx,
    apply_cas_sign_rule,
    is_ltcg_eligible,
    ltcg_eligibility_date,
    resolve_effective_amount,
    run_fifo,
)


def test_ltcg_exact_anniversary_rule() -> None:
    purchase = date(2024, 4, 15)
    # Exact 12-month anniversary MUST be STCG (False)
    assert is_ltcg_eligible(purchase, date(2025, 4, 15), ltcg_months=12) is False
    # One day prior is STCG
    assert is_ltcg_eligible(purchase, date(2025, 4, 14), ltcg_months=12) is False
    # One day after anniversary is LTCG (True)
    assert is_ltcg_eligible(purchase, date(2025, 4, 16), ltcg_months=12) is True
    assert ltcg_eligibility_date(purchase, 12) == date(2025, 4, 16)


def test_ltcg_strips_timestamps_and_handles_leap_day() -> None:
    p_dt = datetime(2024, 4, 15, 23, 59, 59)
    e_dt_anniv = datetime(2025, 4, 15, 0, 0, 1)
    assert is_ltcg_eligible(p_dt, e_dt_anniv, ltcg_months=12) is False
    assert is_ltcg_eligible(p_dt, datetime(2025, 4, 16, 0, 0, 0), ltcg_months=12) is True

    # Leap-day purchase: 2024-02-29 + 12 months = 2025-02-28
    leap_purchase = date(2024, 2, 29)
    assert is_ltcg_eligible(leap_purchase, date(2025, 2, 28), ltcg_months=12) is False
    assert is_ltcg_eligible(leap_purchase, date(2025, 3, 1), ltcg_months=12) is True


def test_strict_fifo_lot_matching_and_anniversary_split() -> None:
    txs = [
        LedgerTx(1, date(2024, 1, 10), "BUY", Decimal("100"), Decimal("50"), Decimal("5000")),
        LedgerTx(2, date(2024, 4, 15), "SIP", Decimal("100"), Decimal("60"), Decimal("6000")),
        # Sell 150 units on 2025-04-15:
        # - 100 units from 2024-01-10 -> LTCG (> 12 months)
        # - 50 units from 2024-04-15 -> STCG (exact 12-month anniversary!)
        LedgerTx(3, date(2025, 4, 15), "SELL", Decimal("150"), Decimal("80"), Decimal("12000")),
    ]
    res = run_fifo(txs)

    assert len(res.realized_lots) == 2
    lot1, lot2 = res.realized_lots

    assert lot1.buy_tx_id == 1
    assert lot1.units == Decimal("100")
    assert lot1.is_ltcg is True
    assert lot1.gain == Decimal("3000")

    assert lot2.buy_tx_id == 2
    assert lot2.units == Decimal("50")
    assert lot2.is_ltcg is False
    assert lot2.gain == Decimal("1000")

    assert res.realized_ltcg == Decimal("3000")
    assert res.realized_stcg == Decimal("1000")

    # Remaining open lot: 50 units @ 60
    assert res.total_units == Decimal("50")
    assert res.total_cost_basis == Decimal("3000")
    assert res.unmatched_sell_units == Decimal("0")


def test_fifo_2018_grandfathering() -> None:
    txs = [
        LedgerTx(1, date(2017, 6, 1), "BUY", Decimal("100"), Decimal("100"), Decimal("10000")),
        LedgerTx(2, date(2024, 8, 1), "SELL", Decimal("100"), Decimal("200"), Decimal("20000")),
    ]
    res = run_fifo(txs, fmv_2018_01_31=Decimal("150"))
    assert len(res.realized_lots) == 1
    r = res.realized_lots[0]
    assert r.cost_basis == Decimal("10000")
    assert r.grandfathered_cost_basis == Decimal("15000")
    assert r.gain == Decimal("10000")
    assert r.grandfathered_gain == Decimal("5000")


def test_cas_sign_rules_and_dividend_reinvest_zero_amount() -> None:
    u, a = apply_cas_sign_rule(Decimal("10"), Decimal("500"), "INVERT_SIGN")
    assert (u, a) == (Decimal("-10"), Decimal("-500"))

    u0, a0 = apply_cas_sign_rule(Decimal("10"), Decimal("500"), "CONSIDER_ZERO")
    assert (u0, a0) == (Decimal("0"), Decimal("0"))

    eff = resolve_effective_amount("DIVIDEND_REINVEST", Decimal("12.5"), Decimal("40"), Decimal("0"))
    assert eff == Decimal("500.0")

    txs = [
        LedgerTx(1, date(2024, 1, 1), "BUY", Decimal("100"), Decimal("20"), Decimal("2000")),
        LedgerTx(2, date(2024, 6, 1), "DIVIDEND_REINVEST", Decimal("10"), Decimal("25"), Decimal("0")),
    ]
    res = run_fifo(txs)
    assert res.total_units == Decimal("110")
    assert res.total_cost_basis == Decimal("2250")
    # Reinvestment should not add a duplicate external negative cashflow
    assert len(res.cash_flows) == 1
    assert res.cash_flows[0].amount == pytest.approx(-2000.0)
