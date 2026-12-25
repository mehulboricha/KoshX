from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal

_ANNUAL_MULT = {
    "ANNUAL": Decimal("1"),
    "SEMI_ANNUAL": Decimal("2"),
    "QUARTERLY": Decimal("4"),
    "MONTHLY": Decimal("12"),
}


def annualize_premium(
    premium_amount: Decimal,
    premium_frequency: str,
    start_date: date | None = None,
    expiry_date: date | None = None,
) -> Decimal:
    freq = (premium_frequency or "ANNUAL").upper()
    if freq == "SINGLE":
        return Decimal("0.00")
    if freq == "MULTI_YEAR":
        if start_date and expiry_date and expiry_date > start_date:
            years = max(Decimal("1"), Decimal(str(round((expiry_date - start_date).days / 365.25, 2))))
            return (premium_amount / years).quantize(Decimal("0.01"))
        return premium_amount.quantize(Decimal("0.01"))
    mult = _ANNUAL_MULT.get(freq, Decimal("1"))
    return (premium_amount * mult).quantize(Decimal("0.01"))


@dataclass(frozen=True)
class PolicyEvaluation:
    effective_status: str  # ACTIVE | EXPIRING_SOON | IN_GRACE | EXPIRED | ARCHIVED
    days_to_expiry: int
    grace_end_date: date


def evaluate_policy_status(
    *,
    expiry_date: date,
    grace_period_days: int,
    alert_days_before: int,
    status: str,
    as_of: date,
) -> PolicyEvaluation:
    days_left = (expiry_date - as_of).days
    grace_days = max(0, int(grace_period_days or 0))
    grace_end = expiry_date + timedelta(days=grace_days)
    st = (status or "ACTIVE").upper()

    if st == "ARCHIVED":
        eff = "ARCHIVED"
    elif st == "EXPIRED" or as_of > grace_end:
        eff = "EXPIRED"
    elif days_left < 0:
        eff = "IN_GRACE"
    elif days_left <= max(0, int(alert_days_before or 0)):
        eff = "EXPIRING_SOON"
    else:
        eff = "ACTIVE"

    return PolicyEvaluation(
        effective_status=eff,
        days_to_expiry=days_left,
        grace_end_date=grace_end,
    )
