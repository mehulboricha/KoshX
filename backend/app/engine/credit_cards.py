from __future__ import annotations

import calendar
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal

from dateutil.relativedelta import relativedelta

GST_MULTIPLIER = Decimal("1.18")


@dataclass(frozen=True)
class PointValueRule:
    currency_slot: str  # PRIMARY | SECONDARY
    value_inr: Decimal
    effective_from_month: str  # YYYY-MM


@dataclass(frozen=True)
class MonthlyLogInput:
    year_month: str  # YYYY-MM
    total_debits: Decimal
    reward_points_earned: Decimal = Decimal("0")
    secondary_coins_earned: Decimal = Decimal("0")
    cashback_earned_inr: Decimal = Decimal("0")
    reward_points_given_to_friends: Decimal = Decimal("0")
    cashback_given_to_friends_inr: Decimal = Decimal("0")
    annual_fee_charged_inr: Decimal = Decimal("0")


@dataclass(frozen=True)
class MonthlyRewardResult:
    year_month: str
    total_debits: Decimal
    primary_point_value_inr: Decimal
    secondary_point_value_inr: Decimal
    gross_reward_inr: Decimal
    friend_giveaway_inr: Decimal
    annual_fee_charged_inr: Decimal
    net_reward_inr: Decimal
    gross_arr_pct: float
    net_arr_pct: float


@dataclass(frozen=True)
class RenewalCycleResult:
    cycle_start: date
    cycle_end: date
    cycle_start_ym: str
    cycle_end_ym: str
    current_cycle_spend: Decimal
    annual_waiver_target: Decimal | None
    remaining_waiver_spend: Decimal
    months_remaining: int
    required_monthly_spend: Decimal
    effective_annual_fee_inr: Decimal
    status_badge: str  # LTF | WAIVER_HIT | ON_TRACK | ACTION_NEEDED | CLOSED


def _safe_anniversary(year: int, month: int, day: int) -> date:
    last_day = calendar.monthrange(year, month)[1]
    return date(year, month, min(day, last_day))


def get_membership_cycle_bounds(issuance_or_renewal_date: date, as_of: date) -> tuple[date, date, date]:
    """
    Return (cycle_start, cycle_end, next_anniversary) for the active membership year containing `as_of`.
    Example: renewal_date=2024-12-27, as_of=2026-12-23 ->
      cycle_start=2025-12-27, cycle_end=2026-12-26, next_anniversary=2026-12-27.
    """
    m, d = issuance_or_renewal_date.month, issuance_or_renewal_date.day
    this_yr_anniv = _safe_anniversary(as_of.year, m, d)
    if this_yr_anniv <= as_of:
        cycle_start = this_yr_anniv
        next_anniv = _safe_anniversary(as_of.year + 1, m, d)
    else:
        cycle_start = _safe_anniversary(as_of.year - 1, m, d)
        next_anniv = this_yr_anniv
    cycle_end = next_anniv - timedelta(days=1)
    return cycle_start, cycle_end, next_anniv


def membership_cycle_month_range(cycle_start: date, next_anniv: date) -> tuple[str, str]:
    """
    Map a membership cycle [cycle_start, next_anniv - 1d] cleanly to 12 distinct YYYY-MM buckets
    [cycle_start.YYYY-MM .. (next_anniv - 1 month).YYYY-MM] so boundary months are never double-counted.
    """
    start_ym = cycle_start.strftime("%Y-%m")
    end_ym = (next_anniv - relativedelta(months=1)).strftime("%Y-%m")
    return start_ym, end_ym


def resolve_point_value(
    year_month: str,
    slot: str,
    default_value: Decimal,
    history: list[PointValueRule],
) -> Decimal:
    """Resolve effective INR value per point for `year_month` using latest rule <= year_month."""
    matched: PointValueRule | None = None
    for rule in sorted(history, key=lambda r: r.effective_from_month):
        if rule.currency_slot.upper() == slot.upper() and rule.effective_from_month <= year_month:
            matched = rule
    return matched.value_inr if matched is not None else default_value


def evaluate_monthly_log(
    log: MonthlyLogInput,
    default_primary_val: Decimal,
    default_secondary_val: Decimal | None,
    history: list[PointValueRule] | None = None,
) -> MonthlyRewardResult:
    hist = history or []
    p_val = resolve_point_value(log.year_month, "PRIMARY", default_primary_val, hist)
    s_default = default_secondary_val if default_secondary_val is not None else Decimal("0")
    s_val = resolve_point_value(log.year_month, "SECONDARY", s_default, hist)

    gross_inr = (
        (log.reward_points_earned * p_val)
        + (log.secondary_coins_earned * s_val)
        + log.cashback_earned_inr
    )
    friend_inr = (
        (log.reward_points_given_to_friends * p_val)
        + log.cashback_given_to_friends_inr
    )
    net_inr = gross_inr - friend_inr - log.annual_fee_charged_inr

    if log.total_debits > 0:
        gross_arr = float(round((gross_inr / log.total_debits) * Decimal("100"), 2))
        net_arr = float(round((net_inr / log.total_debits) * Decimal("100"), 2))
    else:
        gross_arr = 0.0
        net_arr = 0.0

    return MonthlyRewardResult(
        year_month=log.year_month,
        total_debits=log.total_debits,
        primary_point_value_inr=p_val,
        secondary_point_value_inr=s_val,
        gross_reward_inr=gross_inr.quantize(Decimal("0.01")),
        friend_giveaway_inr=friend_inr.quantize(Decimal("0.01")),
        annual_fee_charged_inr=log.annual_fee_charged_inr.quantize(Decimal("0.01")),
        net_reward_inr=net_inr.quantize(Decimal("0.01")),
        gross_arr_pct=gross_arr,
        net_arr_pct=net_arr,
    )


def evaluate_renewal_pacing(
    *,
    issuance_or_renewal_date: date,
    as_of: date,
    is_ltf: bool,
    annual_fee: Decimal,
    include_gst_on_fee: bool,
    annual_waiver_target: Decimal | None,
    logs: list[MonthlyLogInput],
    status: str = "ACTIVE",
) -> RenewalCycleResult:
    cycle_start, cycle_end, next_anniv = get_membership_cycle_bounds(issuance_or_renewal_date, as_of)
    start_ym, end_ym = membership_cycle_month_range(cycle_start, next_anniv)

    cycle_spend = sum(
        (lg.total_debits for lg in logs if start_ym <= lg.year_month <= end_ym),
        Decimal("0"),
    )

    eff_fee = (
        (annual_fee * GST_MULTIPLIER).quantize(Decimal("0.01"))
        if include_gst_on_fee
        else annual_fee.quantize(Decimal("0.01"))
    )
    if is_ltf:
        eff_fee = Decimal("0.00")

    if annual_waiver_target is not None and annual_waiver_target > 0:
        remaining = max(Decimal("0"), annual_waiver_target - cycle_spend)
    else:
        remaining = Decimal("0")

    # Whole/fractional billing months remaining (minimum 1 in final month before renewal)
    months_rem = (next_anniv.year - as_of.year) * 12 + (next_anniv.month - as_of.month)
    if as_of.day > next_anniv.day:
        months_rem -= 1
    months_rem = max(1, months_rem)

    req_monthly = (remaining / Decimal(months_rem)).quantize(Decimal("0.01")) if remaining > 0 else Decimal("0.00")

    if status.upper() == "CLOSED":
        badge = "CLOSED"
    elif is_ltf:
        badge = "LTF"
    elif annual_waiver_target is None or annual_waiver_target <= 0 or remaining == 0:
        badge = "WAIVER_HIT"
    else:
        monthly_avg_needed = annual_waiver_target / Decimal("12")
        badge = "ON_TRACK" if req_monthly <= monthly_avg_needed else "ACTION_NEEDED"

    return RenewalCycleResult(
        cycle_start=cycle_start,
        cycle_end=cycle_end,
        cycle_start_ym=start_ym,
        cycle_end_ym=end_ym,
        current_cycle_spend=cycle_spend.quantize(Decimal("0.01")),
        annual_waiver_target=annual_waiver_target,
        remaining_waiver_spend=remaining.quantize(Decimal("0.01")),
        months_remaining=months_rem,
        required_monthly_spend=req_monthly,
        effective_annual_fee_inr=eff_fee,
        status_badge=badge,
    )
