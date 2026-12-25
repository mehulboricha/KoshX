from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal

from dateutil.relativedelta import relativedelta

from app.engine.tax_rules import get_fy


@dataclass(frozen=True)
class FuelLogInput:
    id: int
    date: date
    odometer: Decimal
    litres: Decimal
    total_cost: Decimal
    price_per_litre: Decimal
    is_full_tank: bool = True
    missed_previous_fill: bool = False


@dataclass(frozen=True)
class FuelLogEvaluated:
    id: int
    date: date
    odometer: Decimal
    litres: Decimal
    total_cost: Decimal
    price_per_litre: Decimal
    is_full_tank: bool
    missed_previous_fill: bool
    distance_km: Decimal | None
    tank_litres: Decimal | None
    tank_cost: Decimal | None
    mileage_kmpl: float | None
    cost_per_km: float | None
    fy: str
    year: int


@dataclass(frozen=True)
class FuelSummaryBucket:
    label: str
    total_distance_km: float
    total_litres: float
    total_cost: float
    weighted_mileage_kmpl: float | None
    cost_per_km: float | None


@dataclass(frozen=True)
class ServiceVisitInput:
    id: int
    date: date
    odometer: Decimal


@dataclass(frozen=True)
class ServiceItemInput:
    id: int
    visit_id: int
    component_key: str | None
    item_type: str
    description: str
    amount: Decimal


@dataclass(frozen=True)
class ServiceComponentOccurrence:
    item_id: int
    visit_id: int
    component_key: str
    occurrence_no: int
    date: date
    odometer: Decimal
    km_since_prev: Decimal | None
    days_since_prev: int | None


def resolve_fuel_math(
    *,
    total_cost: Decimal | None = None,
    litres: Decimal | None = None,
    price_per_litre: Decimal | None = None,
) -> tuple[Decimal, Decimal, Decimal]:
    """
    2-of-3 Fuel Calculator using Decimal ROUND_HALF_UP.
    Computes whichever field is None from the other two.
    """
    if total_cost is not None and litres is not None and price_per_litre is not None:
        return (
            total_cost.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP),
            litres.quantize(Decimal("0.001"), rounding=ROUND_HALF_UP),
            price_per_litre.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP),
        )
    if total_cost is not None and litres is not None:
        if litres <= 0:
            raise ValueError("Litres must be positive")
        ppl = (total_cost / litres).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        return total_cost.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP), litres.quantize(Decimal("0.001"), rounding=ROUND_HALF_UP), ppl
    if total_cost is not None and price_per_litre is not None:
        if price_per_litre <= 0:
            raise ValueError("Price per litre must be positive")
        lts = (total_cost / price_per_litre).quantize(Decimal("0.001"), rounding=ROUND_HALF_UP)
        return total_cost.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP), lts, price_per_litre.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    if litres is not None and price_per_litre is not None:
        tot = (litres * price_per_litre).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        return tot, litres.quantize(Decimal("0.001"), rounding=ROUND_HALF_UP), price_per_litre.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    raise ValueError("Provide at least two of total_cost, litres, price_per_litre")


def evaluate_fuel_logs(logs: list[FuelLogInput]) -> tuple[list[FuelLogEvaluated], dict[str, list[FuelSummaryBucket]]]:
    """
    Deterministically sort fuel logs by (date ASC, odometer ASC, id ASC) and compute
    accurate tank-to-tank mileage (accumulating partial fills until next full tank, resetting
    cleanly on missed_previous_fill) plus weighted Yearly, Indian FY, and All-Time summaries.
    """
    ordered = sorted(logs, key=lambda x: (x.date, x.odometer, x.id))
    last_full_odo: Decimal | None = None
    accum_litres = Decimal("0")
    accum_cost = Decimal("0")

    results: list[FuelLogEvaluated] = []
    # For weighted summaries: accumulate (valid_distance, valid_tank_litres, all_litres, all_cost, valid_tank_cost)
    by_year: dict[str, list[Decimal]] = {}
    by_fy: dict[str, list[Decimal]] = {}
    all_totals = [Decimal("0"), Decimal("0"), Decimal("0"), Decimal("0"), Decimal("0")]

    def _add_bucket(
        bmap: dict[str, list[Decimal]],
        key: str,
        dist: Decimal,
        t_lts: Decimal,
        row_lts: Decimal,
        row_cost: Decimal,
        t_cost: Decimal,
    ) -> None:
        if key not in bmap:
            bmap[key] = [Decimal("0"), Decimal("0"), Decimal("0"), Decimal("0"), Decimal("0")]
        bmap[key][0] += dist
        bmap[key][1] += t_lts
        bmap[key][2] += row_lts
        bmap[key][3] += row_cost
        bmap[key][4] += t_cost

    for lg in ordered:
        fy = get_fy(lg.date)
        yr = str(lg.date.year)
        row_dist: Decimal | None = None
        row_tank_lts: Decimal | None = None
        row_tank_cost: Decimal | None = None
        row_kmpl: float | None = None
        row_ppkm: float | None = None

        if lg.missed_previous_fill:
            accum_litres = Decimal("0")
            accum_cost = Decimal("0")
            last_full_odo = lg.odometer if lg.is_full_tank else None
        elif not lg.is_full_tank:
            accum_litres += lg.litres
            accum_cost += lg.total_cost
        else:
            tot_l = accum_litres + lg.litres
            tot_c = accum_cost + lg.total_cost
            if last_full_odo is not None and lg.odometer > last_full_odo and tot_l > 0:
                dist = lg.odometer - last_full_odo
                row_dist = dist
                row_tank_lts = tot_l
                row_tank_cost = tot_c
                row_kmpl = float(round(dist / tot_l, 2))
                row_ppkm = float(round(tot_c / dist, 2))
            last_full_odo = lg.odometer
            accum_litres = Decimal("0")
            accum_cost = Decimal("0")

        results.append(
            FuelLogEvaluated(
                id=lg.id,
                date=lg.date,
                odometer=lg.odometer,
                litres=lg.litres,
                total_cost=lg.total_cost,
                price_per_litre=lg.price_per_litre,
                is_full_tank=lg.is_full_tank,
                missed_previous_fill=lg.missed_previous_fill,
                distance_km=row_dist,
                tank_litres=row_tank_lts,
                tank_cost=row_tank_cost,
                mileage_kmpl=row_kmpl,
                cost_per_km=row_ppkm,
                fy=fy,
                year=lg.date.year,
            )
        )

        v_dist = row_dist or Decimal("0")
        v_lts = row_tank_lts or Decimal("0")
        v_cost = row_tank_cost or Decimal("0")
        _add_bucket(by_year, yr, v_dist, v_lts, lg.litres, lg.total_cost, v_cost)
        _add_bucket(by_fy, fy, v_dist, v_lts, lg.litres, lg.total_cost, v_cost)
        all_totals[0] += v_dist
        all_totals[1] += v_lts
        all_totals[2] += lg.litres
        all_totals[3] += lg.total_cost
        all_totals[4] += v_cost

    def _to_bucket(lbl: str, arr: list[Decimal]) -> FuelSummaryBucket:
        v_d, v_l, tot_l, tot_c, v_c = arr
        kmpl = float(round(v_d / v_l, 2)) if v_l > 0 and v_d > 0 else None
        ppkm = float(round(v_c / v_d, 2)) if v_d > 0 else None
        return FuelSummaryBucket(
            label=lbl,
            total_distance_km=float(round(v_d, 2)),
            total_litres=float(round(tot_l, 3)),
            total_cost=float(round(tot_c, 2)),
            weighted_mileage_kmpl=kmpl,
            cost_per_km=ppkm,
        )

    summaries = {
        "yearly": [_to_bucket(k, by_year[k]) for k in sorted(by_year.keys(), reverse=True)],
        "fy": [_to_bucket(k, by_fy[k]) for k in sorted(by_fy.keys(), reverse=True)],
        "all_time": [_to_bucket("All Time", all_totals)] if ordered else [],
    }
    return results, summaries


def evaluate_service_intervals(
    visits: list[ServiceVisitInput],
    items: list[ServiceItemInput],
) -> dict[int, ServiceComponentOccurrence]:
    """
    Auto-calculate occurrence count (#1, #2, ...) and km/days since previous occurrence
    for every ServiceLineItem that specifies a `component_key`.
    """
    visit_map = {v.id: v for v in visits}
    ordered_visits = sorted(visits, key=lambda v: (v.date, v.odometer, v.id))
    items_by_visit: dict[int, list[ServiceItemInput]] = {}
    for it in items:
        items_by_visit.setdefault(it.visit_id, []).append(it)

    prev_by_comp: dict[str, tuple[int, date, Decimal]] = {}
    out: dict[int, ServiceComponentOccurrence] = {}

    for v in ordered_visits:
        for it in items_by_visit.get(v.id, []):
            ck = (it.component_key or "").strip().lower()
            if not ck:
                continue
            prev = prev_by_comp.get(ck)
            if prev is None:
                occ_no = 1
                km_diff = None
                days_diff = None
            else:
                occ_no = prev[0] + 1
                km_diff = max(Decimal("0"), v.odometer - prev[2])
                days_diff = (v.date - prev[1]).days
            prev_by_comp[ck] = (occ_no, v.date, v.odometer)
            out[it.id] = ServiceComponentOccurrence(
                item_id=it.id,
                visit_id=v.id,
                component_key=ck,
                occurrence_no=occ_no,
                date=v.date,
                odometer=v.odometer,
                km_since_prev=km_diff,
                days_since_prev=days_diff,
            )
    _ = visit_map
    return out


@dataclass(frozen=True)
class ServiceRuleInput:
    id: int
    component_key: str
    label: str
    interval_km: int | None
    interval_months: int | None
    alert_days_before: int = 90
    alert_km_before: int = 1000
    is_active: bool = True


@dataclass(frozen=True)
class ServiceRulePrediction:
    rule_id: int
    component_key: str
    label: str
    last_service_date: date | None
    last_service_odo: Decimal | None
    recorded_odo: Decimal
    last_odo_date: date | None
    estimated_odo_today: Decimal
    is_odo_stale: bool
    km_per_day: float | None
    due_date_by_time: date | None
    due_date_by_km: date | None
    predicted_due_date: date | None
    days_until_due: int | None
    remaining_km: Decimal | None
    trigger_reason: str  # TIME | KM | BOTH | NEVER_SERVICED | OK
    severity: str  # rose | amber | ok
    explanation: str


def compute_effective_odometer(
    *,
    purchase_odo: Decimal,
    purchase_date: date | None,
    current_odo: Decimal | None,
    current_odo_date: date | None,
    fuel_logs: list[tuple[date, Decimal]],
    service_visits: list[tuple[date, Decimal]],
) -> tuple[Decimal, date | None, str]:
    """
    Return (effective_odometer, last_recorded_date, source_label) taking MAX across
    manual current_odometer, fuel_logs, service_visits, and purchase_odometer.
    """
    candidates: list[tuple[Decimal, date | None, str]] = [
        (Decimal(str(purchase_odo or 0)), purchase_date, "purchase"),
    ]
    if current_odo is not None:
        candidates.append((Decimal(str(current_odo)), current_odo_date, "manual"))
    for d, odo in fuel_logs:
        candidates.append((Decimal(str(odo)), d, "fuel"))
    for d, odo in service_visits:
        candidates.append((Decimal(str(odo)), d, "service"))

    best_odo, best_dt, best_src = max(
        candidates,
        key=lambda x: (x[0], x[1] or date.min),
    )
    return best_odo, best_dt, best_src


def compute_rolling_km_per_day(
    readings: list[tuple[date, Decimal]],
    as_of: date,
    window_days: int = 365,
) -> float | None:
    """
    Compute average daily driving rate (km/day) from recent odometer readings within `window_days`,
    falling back to all-time readings if >= 14 days span exists. Returns None when insufficient.
    """
    clean = sorted({(d, Decimal(str(o))) for d, o in readings if d <= as_of}, key=lambda x: (x[0], x[1]))
    if len(clean) < 2:
        return None

    cutoff = as_of - timedelta(days=max(90, window_days))
    recent = [pt for pt in clean if pt[0] >= cutoff]
    sample = recent if len(recent) >= 2 and (recent[-1][0] - recent[0][0]).days >= 14 else clean

    d0, o0 = sample[0]
    d1, o1 = sample[-1]
    days = (d1 - d0).days
    delta_km = float(o1 - o0)
    if days < 14 or delta_km <= 0:
        return None
    rate = delta_km / days
    return round(rate, 2) if rate > 0.1 else None


def evaluate_vehicle_service_rules(
    *,
    rules: list[ServiceRuleInput],
    visits: list[ServiceVisitInput],
    items: list[ServiceItemInput],
    purchase_date: date | None,
    purchase_odo: Decimal,
    effective_odo: Decimal,
    last_odo_date: date | None,
    km_per_day: float | None,
    as_of: date,
    stale_days: int = 14,
) -> list[ServiceRulePrediction]:
    """
    Predict upcoming service due dates using BOTH time (interval_months) and
    estimated odometer (interval_km + rolling km_per_day), firing on whichever arrives first.
    """
    is_stale = bool(last_odo_date is None or (as_of - last_odo_date).days > stale_days)
    days_since_odo = max(0, (as_of - last_odo_date).days) if last_odo_date else 0
    est_odo = effective_odo
    if km_per_day is not None and km_per_day > 0 and days_since_odo > 0:
        est_odo = (effective_odo + Decimal(str(km_per_day * days_since_odo))).quantize(
            Decimal("0.1"),
            rounding=ROUND_HALF_UP,
        )

    visit_map = {v.id: v for v in visits}
    last_by_comp: dict[str, tuple[date, Decimal]] = {}
    for it in items:
        ck = (it.component_key or "").strip().lower()
        sv = visit_map.get(it.visit_id)
        if not ck or not sv:
            continue
        prev = last_by_comp.get(ck)
        if prev is None or (sv.date, sv.odometer) > prev:
            last_by_comp[ck] = (sv.date, sv.odometer)

    predictions: list[ServiceRulePrediction] = []
    for r in rules:
        if not r.is_active:
            continue
        ck = r.component_key.strip().lower()
        last_hit = last_by_comp.get(ck)
        base_date = last_hit[0] if last_hit else purchase_date
        base_odo = last_hit[1] if last_hit else purchase_odo

        due_time: date | None = None
        if r.interval_months and r.interval_months > 0 and base_date is not None:
            due_time = base_date + relativedelta(months=r.interval_months)

        rem_km: Decimal | None = None
        due_km: date | None = None
        if r.interval_km and r.interval_km > 0:
            target_odo = base_odo + Decimal(str(r.interval_km))
            rem_km = (target_odo - est_odo).quantize(Decimal("0.1"), rounding=ROUND_HALF_UP)
            if rem_km <= 0:
                due_km = as_of
            elif km_per_day is not None and km_per_day > 0:
                est_days = max(1, int(round(float(rem_km) / km_per_day)))
                due_km = as_of + timedelta(days=est_days)

        # Pick earliest predicted due date
        candidates_dt = [d for d in (due_time, due_km) if d is not None]
        pred_dt = min(candidates_dt) if candidates_dt else None
        days_until = (pred_dt - as_of).days if pred_dt is not None else None

        time_overdue = due_time is not None and due_time <= as_of
        km_overdue = rem_km is not None and rem_km <= 0
        time_soon = due_time is not None and 0 < (due_time - as_of).days <= r.alert_days_before
        km_soon = rem_km is not None and 0 < rem_km <= Decimal(str(r.alert_km_before))
        pred_km_soon = due_km is not None and 0 < (due_km - as_of).days <= r.alert_days_before

        if time_overdue or km_overdue:
            severity = "rose"
        elif time_soon or km_soon or pred_km_soon:
            severity = "amber"
        else:
            severity = "ok"

        if (time_overdue or time_soon) and (km_overdue or km_soon or pred_km_soon):
            trigger = "BOTH"
        elif km_overdue or km_soon or (due_km is not None and (due_time is None or due_km <= due_time)):
            trigger = "KM"
        elif due_time is not None:
            trigger = "TIME"
        else:
            trigger = "NEVER_SERVICED" if last_hit is None else "OK"

        # Human-readable explanation
        parts: list[str] = []
        if days_until is not None:
            if days_until <= 0:
                parts.append(f"{r.label} overdue by {abs(days_until)} day(s)")
            else:
                parts.append(f"{r.label} due in ~{days_until} day(s)")
        else:
            parts.append(f"{r.label} tracking active")

        if rem_km is not None:
            if rem_km <= 0:
                parts.append(f"{abs(float(rem_km)):,.0f} km past interval")
            elif km_per_day is not None:
                parts.append(f"~{float(rem_km):,.0f} km left at ~{km_per_day:.0f} km/day")
            else:
                parts.append(f"{float(rem_km):,.0f} km remaining")

        if last_hit:
            parts.append(f"last serviced at {float(last_hit[1]):,.0f} km on {last_hit[0].strftime('%d-%m-%Y')}")
        elif purchase_date:
            parts.append(f"baseline {float(purchase_odo):,.0f} km on {purchase_date.strftime('%d-%m-%Y')}")

        predictions.append(
            ServiceRulePrediction(
                rule_id=r.id,
                component_key=ck,
                label=r.label,
                last_service_date=last_hit[0] if last_hit else None,
                last_service_odo=last_hit[1] if last_hit else None,
                recorded_odo=effective_odo,
                last_odo_date=last_odo_date,
                estimated_odo_today=est_odo,
                is_odo_stale=is_stale,
                km_per_day=km_per_day,
                due_date_by_time=due_time,
                due_date_by_km=due_km,
                predicted_due_date=pred_dt,
                days_until_due=days_until,
                remaining_km=rem_km,
                trigger_reason=trigger,
                severity=severity,
                explanation="; ".join(parts),
            )
        )
    return predictions
