from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from decimal import ROUND_HALF_UP, Decimal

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
    # For weighted summaries: accumulate (valid_distance, valid_tank_litres, all_cost)
    by_year: dict[str, list[Decimal]] = {}
    by_fy: dict[str, list[Decimal]] = {}
    all_totals = [Decimal("0"), Decimal("0"), Decimal("0"), Decimal("0")]  # valid_dist, valid_litres, all_litres, all_cost

    def _add_bucket(bmap: dict[str, list[Decimal]], key: str, dist: Decimal, t_lts: Decimal, row_lts: Decimal, row_cost: Decimal) -> None:
        if key not in bmap:
            bmap[key] = [Decimal("0"), Decimal("0"), Decimal("0"), Decimal("0")]
        bmap[key][0] += dist
        bmap[key][1] += t_lts
        bmap[key][2] += row_lts
        bmap[key][3] += row_cost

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
        _add_bucket(by_year, yr, v_dist, v_lts, lg.litres, lg.total_cost)
        _add_bucket(by_fy, fy, v_dist, v_lts, lg.litres, lg.total_cost)
        all_totals[0] += v_dist
        all_totals[1] += v_lts
        all_totals[2] += lg.litres
        all_totals[3] += lg.total_cost

    def _to_bucket(lbl: str, arr: list[Decimal]) -> FuelSummaryBucket:
        v_d, v_l, tot_l, tot_c = arr
        kmpl = float(round(v_d / v_l, 2)) if v_l > 0 and v_d > 0 else None
        ppkm = float(round(tot_c / v_d, 2)) if v_d > 0 else None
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
