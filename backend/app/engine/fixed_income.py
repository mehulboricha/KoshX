from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal

from dateutil.relativedelta import relativedelta

from app.engine.fifo import to_pure_date

COMPOUNDING_PERIODS = {
    "QUARTERLY": 4,
    "MONTHLY": 12,
    "HALF_YEARLY": 2,
    "ANNUALLY": 1,
    "SIMPLE": 0,
}


PAYOUT_PERIODS = {
    "MONTHLY_PAYOUT": 12,
    "QUARTERLY_PAYOUT": 4,
    "HALF_YEARLY_PAYOUT": 2,
    "ANNUAL_PAYOUT": 1,
    "PAYOUT": 1,
}


@dataclass(frozen=True)
class FdValuation:
    principal: Decimal
    accrued_interest: Decimal
    current_value: Decimal
    maturity_value: Decimal
    effective_annual_yield: Decimal
    post_tax_yield: Decimal
    annual_interest: Decimal = Decimal("0")


def evaluate_fd(
    principal: Decimal | float,
    annual_rate_pct: Decimal | float,
    start_date: date | datetime,
    maturity_date: date | datetime,
    eval_date: date | datetime,
    compounding_freq: str = "QUARTERLY",
    payout_type: str = "CUMULATIVE",
    fd_type: str = "FD",
    monthly_installment: Decimal | float = 0,
    marginal_tax_rate: Decimal | float = 0,
    is_closed: bool = False,
    closed_date: date | datetime | None = None,
    periodic_payout: Decimal | float | None = None,
) -> FdValuation:
    """
    Value an Indian FD or RD on `eval_date` using Actual/365 compounding.
    - CUMULATIVE FD: A = P * (1 + r/n)^(n*t)
    - PAYOUT FDs (MONTHLY_PAYOUT / QUARTERLY_PAYOUT / HALF_YEARLY_PAYOUT / ANNUAL_PAYOUT / PAYOUT):
      Principal stays P at all dates including maturity; supports optional bank-stated
      `periodic_payout` or Indian bank discounted monthly rate 12 * ((1 + r/4)^(1/3) - 1).
    - RD: compounds each monthly installment from its deposit date through eval_date.
    """
    p = Decimal(str(principal))
    rate = Decimal(str(annual_rate_pct)) / Decimal("100")
    s_date = to_pure_date(start_date)
    m_date = to_pure_date(maturity_date)
    e_date = to_pure_date(eval_date)
    tax_rate = Decimal(str(marginal_tax_rate))
    payout_upper = payout_type.upper()
    is_payout = payout_upper in PAYOUT_PERIODS

    if is_closed and closed_date is not None and e_date >= to_pure_date(closed_date):
        return FdValuation(
            principal=Decimal("0"),
            accrued_interest=Decimal("0"),
            current_value=Decimal("0"),
            maturity_value=Decimal("0"),
            effective_annual_yield=Decimal("0"),
            post_tax_yield=Decimal("0"),
            annual_interest=Decimal("0"),
        )

    if e_date < s_date:
        return FdValuation(
            principal=Decimal("0"),
            accrued_interest=Decimal("0"),
            current_value=Decimal("0"),
            maturity_value=p,
            effective_annual_yield=Decimal("0"),
            post_tax_yield=Decimal("0"),
            annual_interest=Decimal("0"),
        )

    n = COMPOUNDING_PERIODS.get(compounding_freq.upper(), 4)
    r_float = float(rate)

    # Determine effective annual payout rate/amount for Payout FDs
    payout_periods = PAYOUT_PERIODS.get(payout_upper, 0)
    custom_payout_dec = Decimal(str(periodic_payout)) if periodic_payout is not None and Decimal(str(periodic_payout)) > 0 else None

    if is_payout and custom_payout_dec is not None:
        payout_annual_int = custom_payout_dec * Decimal(str(payout_periods))
        eff_payout_rate_float = float(payout_annual_int / p) if p > 0 else r_float
    elif payout_upper == "MONTHLY_PAYOUT" and compounding_freq.upper() != "SIMPLE":
        # Standard Indian bank discounted monthly payout factor on quarterly-compounded card rate
        monthly_disc = (1.0 + r_float / 4.0) ** (1.0 / 3.0) - 1.0
        eff_payout_rate_float = monthly_disc * 12.0
        payout_annual_int = p * Decimal(str(round(eff_payout_rate_float, 10)))
    elif is_payout:
        eff_payout_rate_float = r_float
        payout_annual_int = p * rate
    else:
        eff_payout_rate_float = r_float
        payout_annual_int = Decimal("0")

    def _compound_amount(base: Decimal, d_from: date, d_to: date) -> Decimal:
        if d_to <= d_from or base <= 0:
            return base
        years = (d_to - d_from).days / 365.0
        if is_payout:
            return base + (payout_annual_int * Decimal(str(years))) if base == p else base * (
                Decimal("1") + Decimal(str(eff_payout_rate_float)) * Decimal(str(years))
            )
        if n == 0:
            return base * (Decimal("1") + rate * Decimal(str(years)))
        factor = (1.0 + r_float / n) ** (n * years)
        return base * Decimal(str(round(factor, 10)))

    if fd_type.upper() == "RD":
        installment = Decimal(str(monthly_installment)) if Decimal(str(monthly_installment)) > 0 else p
        cap_eval = min(e_date, m_date)

        def _rd_val(as_of: date) -> tuple[Decimal, Decimal]:
            dep_total = Decimal("0")
            val_total = Decimal("0")
            k = 0
            while True:
                dep_date = s_date + relativedelta(months=k)
                if dep_date > as_of or dep_date >= m_date:
                    break
                dep_total += installment
                val_total += _compound_amount(installment, dep_date, as_of)
                k += 1
            return dep_total, val_total

        dep_eval, val_eval = _rd_val(cap_eval)
        _, val_mat = _rd_val(m_date)
        accrued = val_eval - dep_eval
        eff_yield = ((1.0 + r_float / n) ** n - 1.0) * 100.0 if n > 0 else r_float * 100.0
        eff_dec = Decimal(str(round(eff_yield, 4)))
        annual_int = (dep_eval * Decimal(str(eff_yield / 100.0))).quantize(Decimal("0.01"))
        return FdValuation(
            principal=dep_eval,
            accrued_interest=accrued,
            current_value=val_eval,
            maturity_value=val_mat,
            effective_annual_yield=eff_dec,
            post_tax_yield=eff_dec * (Decimal("1") - tax_rate),
            annual_interest=annual_int,
        )

    # Standard / Tax-Saver / Flexi FD
    cap_eval = min(e_date, m_date)
    gross_eval = _compound_amount(p, s_date, cap_eval)
    gross_mat = _compound_amount(p, s_date, m_date)

    if is_payout:
        accrued = gross_eval - p
        current_val = p
        mat_val = p
        eff_yield = eff_payout_rate_float * 100.0
        annual_int = payout_annual_int
    else:
        accrued = gross_eval - p
        current_val = gross_eval
        mat_val = gross_mat
        eff_yield = ((1.0 + r_float / n) ** n - 1.0) * 100.0 if n > 0 else r_float * 100.0
        annual_int = p * Decimal(str(eff_yield / 100.0))

    eff_dec = Decimal(str(round(eff_yield, 4)))
    return FdValuation(
        principal=p,
        accrued_interest=accrued,
        current_value=current_val,
        maturity_value=mat_val,
        effective_annual_yield=eff_dec,
        post_tax_yield=eff_dec * (Decimal("1") - tax_rate),
        annual_interest=annual_int,
    )


def compute_emi(principal: float, annual_rate_pct: float, tenure_months: int) -> float:
    """Standard reducing-balance monthly EMI formula."""
    if tenure_months <= 0 or principal <= 0:
        return 0.0
    r = (annual_rate_pct / 100.0) / 12.0
    if r == 0.0:
        return principal / tenure_months
    factor = (1.0 + r) ** tenure_months
    return principal * r * factor / (factor - 1.0)


@dataclass(frozen=True)
class LoanScheduleRow:
    month_index: int
    date: date
    opening_balance: Decimal
    interest_rate_pct: Decimal
    emi: Decimal
    interest_paid: Decimal
    principal_paid: Decimal
    prepayment: Decimal
    closing_balance: Decimal


@dataclass(frozen=True)
class LoanSimulationResult:
    schedule: list[LoanScheduleRow]
    total_interest: Decimal
    total_principal_paid: Decimal
    payoff_months: int
    payoff_date: date
    outstanding_on_eval_date: Decimal


def _resolve_first_emi_date(s_date: date, first_emi_date: date | None, emi_day: int | None) -> date:
    if first_emi_date is not None:
        return first_emi_date
    if emi_day is not None and 1 <= emi_day <= 28:
        cand = date(s_date.year, s_date.month, emi_day)
        if cand <= s_date:
            cand = cand + relativedelta(months=1)
        return cand
    return s_date + relativedelta(months=1)


def simulate_loan(
    principal: Decimal | float,
    initial_rate_pct: Decimal | float,
    start_date: date | datetime,
    tenure_months: int,
    eval_date: date | datetime | None = None,
    rate_changes: list[tuple[date, Decimal | float]] | None = None,
    prepayments: list[tuple[date, Decimal | float, str]] | None = None,
    monthly_step_up_pct: float = 0.0,
    *,
    emi_day: int | None = None,
    first_emi_date: date | datetime | None = None,
    custom_emi: Decimal | float | None = None,
    rate_reset_mode: str = "REDUCE_TENURE",
) -> LoanSimulationResult:
    """
    Simulate reducing-balance loan amortization with:
    - Broken-period actual/365 interest for the 1st EMI when `first_emi_date` (or `emi_day`)
      differs from `start_date + 1 month` (matching Indian bank Car/Home loans).
    - Floating rate changes (`REDUCE_TENURE` keeps EMI constant like Indian banks, or `REDUCE_EMI` recalculates EMI).
    - Lump-sum prepayments (`REDUCE_TENURE` or `REDUCE_EMI`) and optional annual EMI step-up.
    """
    s_date = to_pure_date(start_date)
    e_date = to_pure_date(eval_date) if eval_date else s_date
    f_emi_date = _resolve_first_emi_date(
        s_date,
        to_pure_date(first_emi_date) if first_emi_date is not None else None,
        emi_day,
    )
    use_broken_first_period = (
        f_emi_date > s_date and f_emi_date != (s_date + relativedelta(months=1))
    )

    sorted_rates = sorted(
        [(to_pure_date(d), float(r)) for d, r in (rate_changes or [])],
        key=lambda x: x[0],
    )
    sorted_prepays = sorted(
        [(to_pure_date(d), float(a), m.upper()) for d, a, m in (prepayments or [])],
        key=lambda x: x[0],
    )

    balance = float(principal)
    current_rate = float(initial_rate_pct)
    emi = float(custom_emi) if (custom_emi is not None and float(custom_emi) > 0) else compute_emi(balance, current_rate, tenure_months)
    reset_mode = (rate_reset_mode or "REDUCE_TENURE").upper()
    schedule: list[LoanScheduleRow] = []
    total_interest = 0.0
    total_principal = 0.0
    outstanding_eval = balance

    rate_idx = 0
    prepay_idx = 0
    month = 0
    max_months = max(tenure_months * 3, 600)

    while balance > 0.01 and month < max_months:
        month += 1
        prev_date = s_date if month == 1 else (f_emi_date + relativedelta(months=month - 2))
        cur_date = f_emi_date + relativedelta(months=month - 1)

        # Apply floating rate changes effective on or before cur_date
        while rate_idx < len(sorted_rates) and sorted_rates[rate_idx][0] <= cur_date:
            current_rate = sorted_rates[rate_idx][1]
            if reset_mode == "REDUCE_EMI":
                remaining_tenure = max(1, tenure_months - (month - 1))
                emi = compute_emi(balance, current_rate, remaining_tenure)
            rate_idx += 1

        # Annual EMI step-up at start of each new loan year
        if monthly_step_up_pct > 0 and month > 1 and (month - 1) % 12 == 0:
            emi = emi * (1.0 + monthly_step_up_pct / 100.0)

        # Prepayments falling in (prev_date, cur_date] (or <= cur_date for month 1)
        prepay_amt = 0.0
        recalc_emi = False
        while prepay_idx < len(sorted_prepays) and sorted_prepays[prepay_idx][0] <= cur_date:
            _, p_amt, p_mode = sorted_prepays[prepay_idx]
            prepay_amt += p_amt
            if p_mode == "REDUCE_EMI":
                recalc_emi = True
            prepay_idx += 1

        opening = balance
        if month == 1 and use_broken_first_period:
            broken_days = (f_emi_date - s_date).days
            interest = opening * (current_rate / 100.0) * (broken_days / 365.0)
        else:
            monthly_r = (current_rate / 100.0) / 12.0
            interest = opening * monthly_r
        actual_emi = min(emi, opening + interest)
        principal_part = max(0.0, actual_emi - interest)

        after_emi = max(0.0, opening - principal_part)
        actual_prepay = min(prepay_amt, after_emi)
        closing = max(0.0, after_emi - actual_prepay)

        if recalc_emi and closing > 0.01:
            rem = max(1, tenure_months - month)
            emi = compute_emi(closing, current_rate, rem)

        total_interest += interest
        total_principal += principal_part + actual_prepay

        if prev_date <= e_date < cur_date:
            outstanding_eval = opening
        elif cur_date <= e_date:
            outstanding_eval = closing

        schedule.append(
            LoanScheduleRow(
                month_index=month,
                date=cur_date,
                opening_balance=Decimal(str(round(opening, 2))),
                interest_rate_pct=Decimal(str(round(current_rate, 4))),
                emi=Decimal(str(round(actual_emi, 2))),
                interest_paid=Decimal(str(round(interest, 2))),
                principal_paid=Decimal(str(round(principal_part, 2))),
                prepayment=Decimal(str(round(actual_prepay, 2))),
                closing_balance=Decimal(str(round(closing, 2))),
            )
        )
        balance = closing

    if e_date < s_date:
        outstanding_eval = 0.0

    payoff_date = schedule[-1].date if schedule else s_date
    return LoanSimulationResult(
        schedule=schedule,
        total_interest=Decimal(str(round(total_interest, 2))),
        total_principal_paid=Decimal(str(round(total_principal, 2))),
        payoff_months=len(schedule),
        payoff_date=payoff_date,
        outstanding_on_eval_date=Decimal(str(round(outstanding_eval, 2))),
    )
