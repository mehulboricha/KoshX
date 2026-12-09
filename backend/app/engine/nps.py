from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal

from app.engine.fifo import to_pure_date
from app.engine.xirr import CashFlow, calculate_xirr


@dataclass(frozen=True)
class NpsFlowItem:
    id: int
    date: date
    amount: Decimal  # +ve contribution, -ve withdrawal


@dataclass(frozen=True)
class NpsValuationPoint:
    id: int
    as_of_date: date
    value: Decimal


@dataclass(frozen=True)
class NpsContributionBreakdown:
    id: int
    date: date
    amount: Decimal
    xirr_pct: float | None
    annual_interest: Decimal
    projected_value: Decimal


@dataclass(frozen=True)
class NpsProjectionResult:
    invested: Decimal
    projected_value: Decimal
    xirr_pct: float | None
    annual_interest: Decimal
    latest_manual_value: Decimal | None
    latest_manual_date: date | None
    is_projected: bool
    contribution_rows: list[NpsContributionBreakdown]


def _compound_at_rate(amount: Decimal, rate: float, days: int) -> Decimal:
    if days <= 0 or amount == 0 or rate <= -0.99:
        return amount
    factor = (1.0 + rate) ** (days / 365.0)
    return amount * Decimal(str(factor))


def _solve_snapshot_xirr(
    flows: list[NpsFlowItem],
    snap: NpsValuationPoint,
) -> float | None:
    cf: list[CashFlow] = [
        CashFlow(date=f.date, amount=-float(f.amount))
        for f in flows
        if f.date <= snap.as_of_date and f.amount != 0
    ]
    if not cf:
        return None
    cf.append(CashFlow(date=snap.as_of_date, amount=float(snap.value)))
    return calculate_xirr(cf)


def evaluate_nps_simple(
    flows: list[NpsFlowItem],
    valuations: list[NpsValuationPoint],
    eval_date: date | datetime,
) -> NpsProjectionResult:
    """
    Evaluate a Manual-Snapshot + XIRR NPS account on `eval_date`:
    1. Solves exact annual XIRR using all contributions up to the latest manual valuation snapshot.
    2. On the exact date of a manual snapshot (with no subsequent flows), returns the exact manual value.
    3. For future / current dates after the latest snapshot, compounds the latest manual corpus
       and any post-snapshot contributions forward at the solved XIRR.
    4. For historical dates between two manual snapshots, interpolates piecewise using the interval XIRR.
    """
    e_date = to_pure_date(eval_date)
    sorted_flows = sorted(
        (NpsFlowItem(id=f.id, date=to_pure_date(f.date), amount=Decimal(str(f.amount))) for f in flows),
        key=lambda x: (x.date, x.id),
    )
    sorted_vals = sorted(
        (NpsValuationPoint(id=v.id, as_of_date=to_pure_date(v.as_of_date), value=Decimal(str(v.value))) for v in valuations),
        key=lambda x: (x.as_of_date, x.id),
    )

    active_flows = [f for f in sorted_flows if f.date <= e_date]
    invested = sum((f.amount for f in active_flows), Decimal("0"))

    if not sorted_vals:
        r_none = None
        rows_no_val = [
            NpsContributionBreakdown(
                id=f.id,
                date=f.date,
                amount=f.amount,
                xirr_pct=r_none,
                annual_interest=Decimal("0"),
                projected_value=f.amount,
            )
            for f in active_flows
        ]
        return NpsProjectionResult(
            invested=invested,
            projected_value=max(Decimal("0"), invested),
            xirr_pct=r_none,
            annual_interest=Decimal("0"),
            latest_manual_value=None,
            latest_manual_date=None,
            is_projected=False,
            contribution_rows=rows_no_val,
        )

    latest_snap = sorted_vals[-1]
    overall_rate = _solve_snapshot_xirr(sorted_flows, latest_snap)
    rate_for_proj = overall_rate if overall_rate is not None else 0.0

    # Check if there is an exact manual valuation on e_date
    exact_snap = next((v for v in reversed(sorted_vals) if v.as_of_date == e_date), None)
    prior_snaps = [v for v in sorted_vals if v.as_of_date <= e_date]
    future_snaps = [v for v in sorted_vals if v.as_of_date > e_date]

    is_projected = False
    if exact_snap is not None:
        proj_val = exact_snap.value
    elif prior_snaps:
        anchor = prior_snaps[-1]
        if future_snaps:
            # Piecewise interval projection between anchor and next snapshot
            nxt = future_snaps[0]
            interval_cf: list[CashFlow] = [CashFlow(date=anchor.as_of_date, amount=-float(anchor.value))]
            for f in sorted_flows:
                if anchor.as_of_date < f.date <= nxt.as_of_date and f.amount != 0:
                    interval_cf.append(CashFlow(date=f.date, amount=-float(f.amount)))
            interval_cf.append(CashFlow(date=nxt.as_of_date, amount=float(nxt.value)))
            interval_rate = calculate_xirr(interval_cf)
            r_use = interval_rate if interval_rate is not None else rate_for_proj
        else:
            r_use = rate_for_proj
            is_projected = True

        proj_val = _compound_at_rate(anchor.value, r_use, (e_date - anchor.as_of_date).days)
        for f in active_flows:
            if f.date > anchor.as_of_date:
                proj_val += _compound_at_rate(f.amount, r_use, (e_date - f.date).days)
    else:
        # e_date is strictly before the very first snapshot
        first_snap = future_snaps[0]
        r_first = _solve_snapshot_xirr(sorted_flows, first_snap)
        r_use = r_first if r_first is not None else rate_for_proj
        proj_val = Decimal("0")
        for f in active_flows:
            proj_val += _compound_at_rate(f.amount, r_use, (e_date - f.date).days)
        is_projected = True

    proj_val = max(Decimal("0"), proj_val)

    # Display XIRR anchored on latest snapshot <= e_date (or overall if before first)
    disp_snap = prior_snaps[-1] if prior_snaps else latest_snap
    disp_rate = _solve_snapshot_xirr(sorted_flows, disp_snap)
    if disp_rate is None:
        disp_rate = overall_rate
    disp_xirr_pct = round(disp_rate * 100.0, 2) if disp_rate is not None else None
    eff_r = disp_rate if disp_rate is not None else 0.0

    # Per-contribution breakdown matching spreadsheet (Projected Value Till Date + Annual Interest)
    contrib_rows: list[NpsContributionBreakdown] = []
    for f in active_flows:
        days = (e_date - f.date).days
        val_till_dt = _compound_at_rate(f.amount, eff_r, days)
        ann_int = val_till_dt * Decimal(str(eff_r))
        contrib_rows.append(
            NpsContributionBreakdown(
                id=f.id,
                date=f.date,
                amount=f.amount,
                xirr_pct=disp_xirr_pct,
                annual_interest=ann_int,
                projected_value=val_till_dt,
            )
        )

    total_annual_int = proj_val * Decimal(str(eff_r))
    return NpsProjectionResult(
        invested=invested,
        projected_value=proj_val,
        xirr_pct=disp_xirr_pct,
        annual_interest=total_annual_int,
        latest_manual_value=disp_snap.value,
        latest_manual_date=disp_snap.as_of_date,
        is_projected=is_projected,
        contribution_rows=contrib_rows,
    )
