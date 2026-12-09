from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal

from dateutil.relativedelta import relativedelta

from app.engine.fifo import to_pure_date
from app.engine.xirr import CashFlow, calculate_xirr


@dataclass(frozen=True)
class SgbTranche:
    issue_date: date
    issue_price: Decimal
    purchase_date: date
    purchase_price: Decimal
    units: Decimal
    coupon_rate: Decimal = Decimal("0.025")
    interest_freq: str = "SEMI_ANNUAL"  # SEMI_ANNUAL or QUARTERLY
    premature_redemption_years: int = 5
    maturity_years: int = 8
    first_interest: Decimal = Decimal("0")


@dataclass(frozen=True)
class SgbInterestEvent:
    date: date
    amount: Decimal


@dataclass(frozen=True)
class SgbValuation:
    units: Decimal
    invested_amount: Decimal
    issue_value: Decimal
    annual_interest: Decimal
    current_value: Decimal
    capital_gain: Decimal
    total_interest_received: Decimal
    total_return: Decimal
    true_xirr: float | None
    premature_redemption_start: date
    maturity_date: date
    is_premature_redemption_eligible: bool
    is_matured: bool
    interest_events: list[SgbInterestEvent]


def generate_sgb_interest_events(
    tranche: SgbTranche,
    eval_date: date | datetime,
) -> list[SgbInterestEvent]:
    """
    Generate periodic 2.5% p.a. SGB interest cash flows on the issue price base
    strictly after purchase_date and up to min(eval_date, maturity_date).
    """
    e_date = to_pure_date(eval_date)
    issue_dt = to_pure_date(tranche.issue_date)
    purchase_dt = to_pure_date(tranche.purchase_date)
    maturity_dt = issue_dt + relativedelta(years=tranche.maturity_years)
    cap_date = min(e_date, maturity_dt)

    freq = tranche.interest_freq.upper()
    if freq == "QUARTERLY":
        step_months = 3
        periods_per_year = Decimal("4")
    else:
        step_months = 6
        periods_per_year = Decimal("2")

    issue_base = tranche.issue_price * tranche.units
    payout_per_period = issue_base * (tranche.coupon_rate / periods_per_year)

    events: list[SgbInterestEvent] = []
    if tranche.first_interest > 0:
        stub_dt = min(cap_date, max(purchase_dt + relativedelta(days=1), issue_dt + relativedelta(days=15)))
        if purchase_dt < stub_dt <= cap_date:
            events.append(SgbInterestEvent(date=stub_dt, amount=tranche.first_interest))

    k = 1
    while True:
        payout_date = issue_dt + relativedelta(months=step_months * k)
        if payout_date > cap_date:
            break
        if payout_date > purchase_dt:
            events.append(SgbInterestEvent(date=payout_date, amount=payout_per_period))
        k += 1
    return events


def evaluate_sgb_tranche(
    tranche: SgbTranche,
    ibja_999_price: Decimal | float,
    eval_date: date | datetime,
) -> SgbValuation:
    """
    Compute SGB valuation, redemption milestones, and True SGB XIRR including
    2.5% p.a. periodic interest cash flows on the nominal issue base.
    """
    e_date = to_pure_date(eval_date)
    issue_dt = to_pure_date(tranche.issue_date)
    purchase_dt = to_pure_date(tranche.purchase_date)
    price = Decimal(str(ibja_999_price))

    invested = tranche.purchase_price * tranche.units
    issue_val = tranche.issue_price * tranche.units
    annual_int = issue_val * tranche.coupon_rate
    current_val = price * tranche.units
    cap_gain = current_val - invested

    interest_events = generate_sgb_interest_events(tranche, e_date)
    total_interest = sum((ev.amount for ev in interest_events), Decimal("0"))

    flows: list[CashFlow] = [CashFlow(date=purchase_dt, amount=-float(invested))]
    for ev in interest_events:
        flows.append(CashFlow(date=ev.date, amount=float(ev.amount)))
    flows.append(CashFlow(date=e_date, amount=float(current_val)))

    xirr = calculate_xirr(flows)
    premature_start = issue_dt + relativedelta(years=tranche.premature_redemption_years)
    maturity_dt = issue_dt + relativedelta(years=tranche.maturity_years)

    return SgbValuation(
        units=tranche.units,
        invested_amount=invested,
        issue_value=issue_val,
        annual_interest=annual_int,
        current_value=current_val,
        capital_gain=cap_gain,
        total_interest_received=total_interest,
        total_return=cap_gain + total_interest,
        true_xirr=xirr,
        premature_redemption_start=premature_start,
        maturity_date=maturity_dt,
        is_premature_redemption_eligible=e_date >= premature_start,
        is_matured=e_date >= maturity_dt,
        interest_events=interest_events,
    )
