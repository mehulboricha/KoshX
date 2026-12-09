from __future__ import annotations

import math
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal


@dataclass(frozen=True)
class CashFlow:
    date: date
    amount: float


def _to_date(value: date | datetime) -> date:
    if isinstance(value, datetime):
        return value.date()
    return value


def _to_float(value: float | int | Decimal) -> float:
    return float(value)


def _xnpv_and_deriv(rate: float, flows: list[tuple[float, float]]) -> tuple[float, float]:
    """Compute XNPV and d(XNPV)/d(rate) for precomputed (years_from_d0, amount) pairs."""
    base = 1.0 + rate
    if base <= 0.0:
        raise ValueError("1 + rate must be positive")
    npv = 0.0
    deriv = 0.0
    for t, cf in flows:
        if t == 0.0:
            npv += cf
            continue
        discount = base ** t
        npv += cf / discount
        deriv -= (t * cf) / (discount * base)
    return npv, deriv


def _xnpv(rate: float, flows: list[tuple[float, float]]) -> float:
    base = 1.0 + rate
    if base <= 0.0:
        return math.inf
    total = 0.0
    for t, cf in flows:
        if t == 0.0:
            total += cf
        else:
            try:
                total += cf / (base ** t)
            except OverflowError:
                return 0.0
    return total


def _brent_or_bisect(
    flows: list[tuple[float, float]],
    low: float,
    high: float,
    tol: float = 1e-9,
    max_iter: int = 200,
) -> float | None:
    """Robust Brent/bisection root finder on [low, high]."""
    fa = _xnpv(low, flows)
    fb = _xnpv(high, flows)
    if not (math.isfinite(fa) and math.isfinite(fb)):
        return None
    if abs(fa) < tol:
        return low
    if abs(fb) < tol:
        return high
    if fa * fb > 0:
        return None

    a, b = low, high
    c, fc = a, fa
    d = b - a
    e = d
    eps = 2.220446049250313e-16

    for _ in range(max_iter):
        if fb * fc > 0:
            c, fc = a, fa
            d = b - a
            e = d
        if abs(fc) < abs(fb):
            a, b, c = b, c, b
            fa, fb, fc = fb, fc, fb

        tol1 = 2.0 * eps * abs(b) + 0.5 * tol
        xm = 0.5 * (c - b)
        if abs(xm) <= tol1 or abs(fb) < tol:
            return b

        if abs(e) >= tol1 and abs(fa) > abs(fb):
            s = fb / fa
            if a == c:
                p = 2.0 * xm * s
                q = 1.0 - s
            else:
                q = fa / fc
                r = fb / fc
                p = s * (2.0 * xm * q * (q - r) - (b - a) * (r - 1.0))
                q = (q - 1.0) * (r - 1.0) * (s - 1.0)
            if p > 0:
                q = -q
            p = abs(p)
            min1 = 3.0 * xm * q - abs(tol1 * q)
            min2 = abs(e * q)
            if 2.0 * p < (min1 if min1 < min2 else min2):
                e = d
                d = p / q
            else:
                d = xm
                e = d
        else:
            d = xm
            e = d

        a, fa = b, fb
        b += d if abs(d) > tol1 else (tol1 if xm >= 0 else -tol1)
        fb = _xnpv(b, flows)
        if not math.isfinite(fb):
            return None
    return b


def calculate_xirr(
    cash_flows: Iterable[CashFlow | tuple[date | datetime, float | int | Decimal]],
    tol: float = 1e-7,
    max_iter: int = 100,
) -> float | None:
    """
    Calculate Extended Internal Rate of Return (XIRR) using Act/365.

    Primary solver: Newton-Raphson across multiple starting guesses.
    Fallback solver: Brent's method across bracketed rate intervals.

    Returns annualized rate as a decimal (e.g. 0.125 = 12.5% p.a.) or None if unsolvable.
    """
    grouped: dict[date, float] = {}
    for item in cash_flows:
        if isinstance(item, CashFlow):
            d = _to_date(item.date)
            amt = _to_float(item.amount)
        else:
            d = _to_date(item[0])
            amt = _to_float(item[1])
        if abs(amt) > 0.0:
            grouped[d] = grouped.get(d, 0.0) + amt

    # Filter out net-zero days after aggregation
    clean = sorted((d, amt) for d, amt in grouped.items() if abs(amt) > 1e-9)
    if len(clean) < 2:
        return None

    has_pos = any(amt > 0 for _, amt in clean)
    has_neg = any(amt < 0 for _, amt in clean)
    if not (has_pos and has_neg):
        return None

    d0 = clean[0][0]
    scale = max(abs(amt) for _, amt in clean)
    flows = [((d - d0).days / 365.0, amt / scale) for d, amt in clean]
    if all(t == 0.0 for t, _ in flows):
        return None

    # Primary: Newton-Raphson from multiple well-chosen guesses
    for guess in (0.10, 0.0, 0.25, -0.10, 0.50, -0.35, 1.0, 5.0):
        rate = guess
        for _ in range(max_iter):
            if rate <= -0.9999999:
                break
            try:
                npv, deriv = _xnpv_and_deriv(rate, flows)
            except (ValueError, OverflowError, ZeroDivisionError):
                break
            if abs(npv) < tol:
                if math.isfinite(rate) and -0.9999999 < rate < 1e12:
                    return rate
                break
            if abs(deriv) < 1e-14:
                break
            step = npv / deriv
            # Damping step to prevent wild jumps outside (-1, +inf)
            new_rate = rate - step
            if new_rate <= -1.0:
                new_rate = (rate - 0.99999) / 2.0
            elif new_rate > 1e12:
                new_rate = rate + 5.0
            if abs(new_rate - rate) <= tol * max(1.0, abs(rate)) * 0.1:
                try:
                    check_npv, _ = _xnpv_and_deriv(new_rate, flows)
                    if abs(check_npv) < 1e-4:
                        return new_rate
                except (ValueError, OverflowError):
                    pass
            rate = new_rate

    # Fallback: Brent's root finder across segmented brackets
    brackets = [
        -0.99999, -0.999, -0.99, -0.95, -0.85, -0.7, -0.5, -0.3, -0.15, -0.05,
        0.0, 0.05, 0.15, 0.30, 0.60, 1.2, 2.5, 5.0, 15.0, 50.0, 200.0,
        1000.0, 1e4, 1e6, 1e8, 1e10, 1e12,
    ]
    for i in range(len(brackets) - 1):
        low, high = brackets[i], brackets[i + 1]
        root = _brent_or_bisect(flows, low, high, tol=tol)
        if root is not None and math.isfinite(root):
            return root

    return None
