from __future__ import annotations

import asyncio
from bisect import bisect_right
from collections import OrderedDict, defaultdict
from datetime import date, timedelta
from decimal import Decimal
from types import SimpleNamespace
from typing import Any

from dateutil.relativedelta import relativedelta
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.engine.fifo import (
    LedgerTx,
    compute_fifo_timeline,
    is_ltcg_eligible,
    ltcg_eligibility_date,
    run_fifo,
)
from app.engine.fixed_income import evaluate_fd, simulate_loan
from app.engine.insurance import annualize_premium
from app.engine.nps import NpsFlowItem, NpsValuationPoint, evaluate_nps_simple
from app.engine.pricing import PriceSeries
from app.engine.sgb import SgbTranche, evaluate_sgb_tranche
from app.engine.tax_rules import fy_bounds, get_fy, today_ist
from app.engine.xirr import CashFlow, calculate_xirr
from app.models import (
    AppSetting,
    Asset,
    BankAccount,
    FixedDeposit,
    FyTaxRule,
    Holder,
    InsurancePolicy,
    Loan,
    LoanPrepayment,
    LoanRateChange,
    ManualBalance,
    NpsContribution,
    NpsValuation,
    PpfEpfAccount,
    PpfEpfLedger,
    PriceHistory,
    Transaction,
)
from app.services.asset_classification import (
    TAX_DEBT_SPECIFIED,
    TAX_EQUITY_65,
    TAX_NON_DEBT_24M,
    is_non_debt_fof_or_intl,
    resolve_asset_tax_bucket,
)
from app.services.cpu_pool import run_cpu_task
from app.services.defaults import DEFAULT_TARGET_ALLOCATION
from app.services.price_sync import (
    ensure_idcw_growth_counterpart_prices,
    is_idcw_scheme_name,
)


def _snap_holder(h: Holder) -> SimpleNamespace:
    return SimpleNamespace(
        id=h.id,
        name=h.name,
        pan=h.pan,
        default_tax_regime=h.default_tax_regime,
        holder_type=h.holder_type,
        is_senior_citizen=h.is_senior_citizen,
    )


def _snap_asset(a: Asset) -> SimpleNamespace:
    return SimpleNamespace(
        id=a.id,
        asset_class=a.asset_class,
        symbol_or_amfi_code=a.symbol_or_amfi_code,
        isin=a.isin,
        name=a.name,
        amc_or_issuer=a.amc_or_issuer,
        equity_pct=a.equity_pct,
        debt_pct=a.debt_pct,
        gold_pct=a.gold_pct,
        tax_classification=a.tax_classification,
        metadata_json=a.metadata_json,
    )


def snap_orm_obj(obj: Any, cache: dict[tuple[type, int], SimpleNamespace] | None = None) -> SimpleNamespace:
    """Convert an in-memory SQLAlchemy ORM model into a picklable SimpleNamespace."""
    obj_id = getattr(obj, "id", None)
    if cache is not None and obj_id is not None:
        ckey = (type(obj), int(obj_id))
        hit = cache.get(ckey)
        if hit is not None:
            return hit
        snap = SimpleNamespace(**{k: v for k, v in obj.__dict__.items() if not k.startswith("_")})
        cache[ckey] = snap
        return snap
    return SimpleNamespace(**{k: v for k, v in obj.__dict__.items() if not k.startswith("_")})


def snap_orm_list(items: list[Any], cache: dict[tuple[type, int], SimpleNamespace] | None = None) -> list[SimpleNamespace]:
    return [snap_orm_obj(item, cache) for item in items]


def snap_orm_tuples(rows: list[Any], cache: dict[tuple[type, int], SimpleNamespace] | None = None) -> list[tuple[Any, ...]]:
    return [tuple(snap_orm_obj(col, cache) if hasattr(col, "__dict__") and "_sa_instance_state" in col.__dict__ else col for col in row) for row in rows]


def _timeframe_cutoff(as_of: date, timeframe: str) -> date | None:
    tf = (timeframe or "ALL").upper()
    if tf == "1M":
        return as_of - relativedelta(months=1)
    if tf == "3M":
        return as_of - relativedelta(months=3)
    if tf == "6M":
        return as_of - relativedelta(months=6)
    if tf == "1Y":
        return as_of - relativedelta(years=1)
    if tf == "3Y":
        return as_of - relativedelta(years=3)
    if tf == "5Y":
        return as_of - relativedelta(years=5)
    return None


_PRICE_SERIES_CACHE: OrderedDict[tuple[int, int], PriceSeries] = OrderedDict()
_IBJA_SERIES_CACHE: dict[int, PriceSeries] = {}


def clear_price_series_cache() -> None:
    _PRICE_SERIES_CACHE.clear()
    _IBJA_SERIES_CACHE.clear()


def _db_bind_key(db: AsyncSession) -> int:
    try:
        bind = db.get_bind()
    except Exception:
        bind = None
    return id(getattr(bind, "engine", bind)) if bind is not None else 0


async def _load_price_series_map(
    db: AsyncSession,
    asset_ids: set[int],
    up_to_date: date | None = None,
) -> dict[int, PriceSeries]:
    if not asset_ids:
        return {}
    bkey = _db_bind_key(db)
    missing = [aid for aid in asset_ids if (bkey, aid) not in _PRICE_SERIES_CACHE]
    if missing:
        from app.services.memory_profile import get_memory_limits

        max_price_assets = get_memory_limits().price_series_cache_max
        stmt = (
            select(PriceHistory.asset_id, PriceHistory.date, PriceHistory.price)
            .where(PriceHistory.asset_id.in_(missing))
            .order_by(PriceHistory.date)
        )
        rows = (await db.execute(stmt)).all()
        grouped: dict[int, list[tuple[date, Decimal]]] = defaultdict(list)
        for aid, dt, price in rows:
            grouped[aid].append((dt, price if isinstance(price, Decimal) else Decimal(str(price))))
        for aid in missing:
            pts = grouped.get(aid, [])
            ck = (bkey, aid)
            _PRICE_SERIES_CACHE[ck] = PriceSeries(pts, assume_sorted=True)
            _PRICE_SERIES_CACHE.move_to_end(ck)
            while len(_PRICE_SERIES_CACHE) > max_price_assets:
                _PRICE_SERIES_CACHE.popitem(last=False)

    out: dict[int, PriceSeries] = {}
    for aid in asset_ids:
        ck = (bkey, aid)
        _PRICE_SERIES_CACHE.move_to_end(ck)
        ps = _PRICE_SERIES_CACHE[ck]
        if up_to_date is not None and ps._dates and ps._dates[-1] > up_to_date:
            idx = bisect_right(ps._dates, up_to_date)
            out[aid] = PriceSeries(list(zip(ps._dates[:idx], ps._prices[:idx], strict=False)), assume_sorted=True)
        else:
            out[aid] = ps
    return out


async def _load_latest_price_map(
    db: AsyncSession,
    asset_ids: set[int],
    as_of: date,
) -> dict[int, PriceSeries]:
    """Load only the latest LOCF price <= as_of per asset (O(assets) rows vs O(days * assets))."""
    if not asset_ids:
        return {}
    subq = (
        select(
            PriceHistory.asset_id.label("aid"),
            func.max(PriceHistory.date).label("max_dt"),
        )
        .where(PriceHistory.asset_id.in_(list(asset_ids)), PriceHistory.date <= as_of)
        .group_by(PriceHistory.asset_id)
        .subquery()
    )
    rows = (
        await db.execute(
            select(PriceHistory.asset_id, PriceHistory.date, PriceHistory.price).join(
                subq,
                (PriceHistory.asset_id == subq.c.aid) & (PriceHistory.date == subq.c.max_dt),
            )
        )
    ).all()
    return {
        aid: PriceSeries([(dt, p if isinstance(p, Decimal) else Decimal(str(p)))], assume_sorted=True)
        for aid, dt, p in rows
    }


async def _get_ibja_999_series(db: AsyncSession) -> PriceSeries:
    bkey = _db_bind_key(db)
    cached = _IBJA_SERIES_CACHE.get(bkey)
    if cached is not None:
        return cached
    ibja = (
        await db.execute(
            select(Asset).where(Asset.asset_class == "BENCHMARK", Asset.symbol_or_amfi_code == "IBJA_999")
        )
    ).scalar_one_or_none()
    if not ibja:
        ps = PriceSeries([])
        _IBJA_SERIES_CACHE[bkey] = ps
        return ps
    rows = (
        await db.execute(
            select(PriceHistory.date, PriceHistory.price)
            .where(PriceHistory.asset_id == ibja.id)
            .order_by(PriceHistory.date)
        )
    ).all()
    ps = PriceSeries([(dt, Decimal(str(p))) for dt, p in rows], assume_sorted=True)
    _IBJA_SERIES_CACHE[bkey] = ps
    return ps


def _get_asset_price_locf(
    asset: Asset,
    eval_date: date,
    price_map: dict[int, PriceSeries],
    ibja_series: PriceSeries,
) -> tuple[date | None, Decimal]:
    ps = price_map.get(asset.id)
    pt = ps.get_price_locf(eval_date) if ps else None
    if asset.asset_class in {"SGB", "PHYSICAL_GOLD"}:
        ipt = ibja_series.get_price_locf(eval_date)
        if ipt and (pt is None or ipt.date > pt.date):
            return ipt.date, ipt.price
    if pt:
        return pt.date, pt.price
    return None, Decimal("0")


def _compute_bucket_1d_delta(
    asset_fifo_pairs: list[tuple[Asset, Any]],
    price_map: dict[int, PriceSeries],
    ibja_series: PriceSeries,
    as_of: date,
) -> tuple[Decimal, list[date]]:
    """Compute previous-trading-day mark-to-market delta (₹) across active holdings."""
    active_pt_dates: list[date] = []
    for asset, fifo in asset_fifo_pairs:
        if fifo and fifo.total_units > Decimal("1e-5"):
            pt_dt, _ = _get_asset_price_locf(asset, as_of, price_map, ibja_series)
            if pt_dt is not None:
                active_pt_dates.append(pt_dt)
    max_mkt_date = max(active_pt_dates) if active_pt_dates else None
    active_mkt_cutoff = (max_mkt_date - timedelta(days=7)) if max_mkt_date else None

    mkt_1d_delta = Decimal("0")
    prev_mkt_dates: list[date] = []
    for asset, fifo in asset_fifo_pairs:
        if not fifo or fifo.total_units <= Decimal("1e-5"):
            continue
        pt_dt, pt_px = _get_asset_price_locf(asset, as_of, price_map, ibja_series)
        if pt_dt is None or active_mkt_cutoff is None or pt_dt < active_mkt_cutoff:
            continue
        prev_dt, prev_px = _get_asset_price_locf(asset, pt_dt - timedelta(days=1), price_map, ibja_series)
        if prev_dt is None:
            continue
        prev_mkt_dates.append(prev_dt)
        if asset.asset_class == "PHYSICAL_GOLD":
            purity_k = int((asset.metadata_json or {}).get("purity_karat", 22))
            scale = Decimal(str(purity_k)) / Decimal("24")
            pt_px = pt_px * scale
            prev_px = prev_px * scale
        eligible_units = sum(
            (lot.remaining_units for lot in fifo.open_lots if lot.purchase_date < pt_dt),
            Decimal("0"),
        )
        mkt_1d_delta += eligible_units * (pt_px - prev_px)
    return mkt_1d_delta, prev_mkt_dates


async def _compute_mf_holdings_internal(
    db: AsyncSession,
    holder_id: int | None = None,
    eval_date: date | None = None,
    include_exited: bool = True,
    include_equity: bool = False,
    user_id: int | None = None,
    include_timeline: bool = False,
    timeframe: str = "ALL",
) -> dict[str, Any]:
    as_of = eval_date or today_ist()
    classes = ["MF", "EQUITY"] if include_equity else ["MF"]
    stmt = (
        select(Transaction, Asset, Holder)
        .join(Asset, Transaction.asset_id == Asset.id)
        .join(Holder, Transaction.holder_id == Holder.id)
        .where(Asset.asset_class.in_(classes), Transaction.date <= as_of)
    )
    if user_id is not None:
        stmt = stmt.where(Holder.user_id == user_id)
    if holder_id is not None:
        stmt = stmt.where(Transaction.holder_id == holder_id)
    rows = (await db.execute(stmt.order_by(Transaction.date, Transaction.id))).all()

    buckets: dict[tuple[int, int, str], list[LedgerTx]] = defaultdict(list)
    meta_map: dict[tuple[int, int, str], tuple[Holder, Asset, date]] = {}
    asset_ids: set[int] = set()

    for tx, asset, holder in rows:
        key = (holder.id, asset.id, tx.folio_or_ref)
        asset_ids.add(asset.id)
        buckets[key].append(
            LedgerTx(
                tx_id=tx.id,
                date=tx.date,
                tx_type=tx.type,
                units=Decimal(str(tx.units)),
                nav_or_price=Decimal(str(tx.nav_or_price)),
                amount=Decimal(str(tx.amount)),
                charges=Decimal(str(tx.charges)),
            )
        )
        prev = meta_map.get(key)
        last_dt = max(prev[2], tx.date) if prev else tx.date
        meta_map[key] = (holder, asset, last_dt)

    if include_timeline:
        price_map = await _load_price_series_map(db, asset_ids, up_to_date=as_of)
    else:
        price_map = await _load_latest_price_map(db, asset_ids, as_of)
    ibja_series = await _get_ibja_999_series(db)
    if len(buckets) >= 12:
        h_snaps: dict[int, SimpleNamespace] = {}
        a_snaps: dict[int, SimpleNamespace] = {}
        picklable_meta = {
            k: (
                h_snaps.setdefault(h.id, _snap_holder(h)),
                a_snaps.setdefault(a.id, _snap_asset(a)),
                last_dt,
            )
            for k, (h, a, last_dt) in meta_map.items()
        }
        return await run_cpu_task(
            _compute_mf_holdings_sync,
            as_of=as_of,
            buckets=dict(buckets),
            meta_map=picklable_meta,
            price_map=price_map,
            ibja_series=ibja_series,
            include_exited=include_exited,
            include_timeline=include_timeline,
            timeframe=timeframe,
        )
    return await asyncio.to_thread(
        _compute_mf_holdings_sync,
        as_of=as_of,
        buckets=buckets,
        meta_map=meta_map,
        price_map=price_map,
        ibja_series=ibja_series,
        include_exited=include_exited,
        include_timeline=include_timeline,
        timeframe=timeframe,
    )


def _compute_mf_holdings_sync(
    *,
    as_of: date,
    buckets: dict[tuple[int, int, str], list[LedgerTx]],
    meta_map: dict[tuple[int, int, str], tuple[Holder, Asset, date]],
    price_map: dict[int, PriceSeries],
    ibja_series: PriceSeries,
    include_exited: bool,
    include_timeline: bool,
    timeframe: str,
) -> dict[str, Any]:
    holdings: list[dict[str, Any]] = []
    group_acc: dict[tuple[int, bool], dict[str, Any]] = {}

    active_pairs: list[tuple[Asset, Any]] = []
    active_inv_sum = Decimal("0")
    active_val_sum = Decimal("0")
    total_realized_sum = Decimal("0")
    agg_open_flows: list[CashFlow] = []
    agg_all_flows: list[CashFlow] = []

    for key, txs in buckets.items():
        holder, asset, last_txn_date = meta_map[key]
        fifo = run_fifo(txs, as_of_date=as_of, ltcg_months=12)
        units = fifo.total_units
        is_exited = units <= Decimal("1e-5")

        nav_date, latest_nav = _get_asset_price_locf(asset, as_of, price_map, ibja_series)
        invested = fifo.total_cost_basis
        market_val = units * latest_nav
        unrealized = market_val - invested
        realized = sum((r.gain for r in fifo.realized_lots), Decimal("0"))

        total_realized_sum += realized
        agg_all_flows.extend(fifo.cash_flows)
        if not is_exited:
            active_inv_sum += invested
            active_val_sum += market_val
            active_pairs.append((asset, fifo))

        if is_exited and not include_exited:
            continue

        # All-time XIRR includes all historical cashflows + remaining market value
        all_flows = list(fifo.cash_flows)
        if market_val > 0:
            all_flows.append(CashFlow(date=as_of, amount=float(market_val)))
        all_time_xirr = calculate_xirr(all_flows)

        # Current XIRR for open lots only
        current_xirr = None
        open_lot_flows: list[CashFlow] = []
        if not is_exited and market_val > 0:
            open_lot_flows = [
                CashFlow(date=lot.purchase_date, amount=-float(lot.cost_basis))
                for lot in fifo.open_lots
                if lot.cost_basis > 0
            ]
            agg_open_flows.extend(open_lot_flows)
            current_xirr = calculate_xirr([*open_lot_flows, CashFlow(date=as_of, amount=float(market_val))])

        abs_ret_pct = float(round((unrealized / invested) * 100, 2)) if invested > 0 else 0.0
        min_hold_days = min(((as_of - lot.purchase_date).days for lot in fifo.open_lots), default=0)
        max_hold_days = max(((as_of - lot.purchase_date).days for lot in fifo.open_lots), default=0)
        is_short_dur = not is_exited and max_hold_days < 365

        row_dict = {
            "holder_id": holder.id,
            "holder_name": holder.name,
            "holder_pan": holder.pan,
            "asset_id": asset.id,
            "asset_class": asset.asset_class,
            "amfi_code": asset.symbol_or_amfi_code,
            "scheme_name": asset.name,
            "amc": asset.amc_or_issuer,
            "folio": key[2],
            "last_txn_date": last_txn_date.isoformat(),
            "units": float(round(units, 4)),
            "latest_nav": float(round(latest_nav, 4)),
            "latest_nav_date": nav_date.isoformat() if nav_date else None,
            "invested_amount": float(round(invested, 2)),
            "current_value": float(round(market_val, 2)),
            "unrealized_gain": float(round(unrealized, 2)),
            "realized_gain": float(round(realized, 2)),
            "absolute_return_pct": abs_ret_pct,
            "xirr_pct": round(current_xirr * 100, 2) if current_xirr is not None else None,
            "all_time_xirr_pct": round(all_time_xirr * 100, 2) if all_time_xirr is not None else None,
            "is_short_duration": is_short_dur,
            "min_holding_days": min_hold_days,
            "equity_pct": float(asset.equity_pct),
            "debt_pct": float(asset.debt_pct),
            "gold_pct": float(asset.gold_pct),
            "tax_classification": resolve_asset_tax_bucket(asset),
            "is_custom_allocation": bool(asset.is_custom_allocation),
            "is_exited": is_exited,
        }
        holdings.append(row_dict)

        gkey = (asset.id, is_exited)
        grp = group_acc.get(gkey)
        if grp is None:
            grp = {
                "asset_id": asset.id,
                "asset_class": asset.asset_class,
                "amfi_code": asset.symbol_or_amfi_code,
                "scheme_name": asset.name,
                "amc": asset.amc_or_issuer,
                "is_exited": is_exited,
                "holder_ids": set(),
                "last_txn_date": last_txn_date,
                "units": Decimal("0"),
                "latest_nav": float(round(latest_nav, 4)),
                "latest_nav_date": nav_date.isoformat() if nav_date else None,
                "invested": Decimal("0"),
                "current_value": Decimal("0"),
                "unrealized": Decimal("0"),
                "realized": Decimal("0"),
                "max_hold_days": 0,
                "equity_pct": float(asset.equity_pct),
                "debt_pct": float(asset.debt_pct),
                "gold_pct": float(asset.gold_pct),
                "tax_classification": resolve_asset_tax_bucket(asset),
                "is_custom_allocation": bool(asset.is_custom_allocation),
                "open_flows": [],
                "all_flows": [],
                "folios": [],
            }
            group_acc[gkey] = grp

        grp["holder_ids"].add(holder.id)
        if last_txn_date > grp["last_txn_date"]:
            grp["last_txn_date"] = last_txn_date
        grp["units"] += units
        grp["invested"] += invested
        grp["current_value"] += market_val
        grp["unrealized"] += unrealized
        grp["realized"] += realized
        if max_hold_days > grp["max_hold_days"]:
            grp["max_hold_days"] = max_hold_days
        grp["open_flows"].extend(open_lot_flows)
        grp["all_flows"].extend(fifo.cash_flows)
        grp["folios"].append(row_dict)

    holdings.sort(key=lambda h: (h["is_exited"], -h["current_value"]))

    total_active_val = sum(
        (g["current_value"] for (_, exited), g in group_acc.items() if not exited),
        Decimal("0"),
    )
    scheme_groups: list[dict[str, Any]] = []
    for g in group_acc.values():
        mval = g["current_value"]
        inv = g["invested"]
        unrl = g["unrealized"]
        exited = g["is_exited"]

        grp_open_xirr = None
        if not exited and mval > 0 and g["open_flows"]:
            grp_open_xirr = calculate_xirr([*g["open_flows"], CashFlow(date=as_of, amount=float(mval))])

        grp_all_flows = list(g["all_flows"])
        if mval > 0:
            grp_all_flows.append(CashFlow(date=as_of, amount=float(mval)))
        grp_all_xirr = calculate_xirr(grp_all_flows)

        folios_sorted = sorted(
            g["folios"],
            key=lambda f: (-f["current_value"], -abs(f["realized_gain"]), f["holder_name"]),
        )
        weight_pct = (
            float(round((mval / total_active_val) * 100, 2))
            if (not exited and total_active_val > 0)
            else 0.0
        )
        scheme_groups.append({
            "asset_id": g["asset_id"],
            "asset_class": g["asset_class"],
            "amfi_code": g["amfi_code"],
            "scheme_name": g["scheme_name"],
            "amc": g["amc"],
            "is_exited": exited,
            "folio_count": len(folios_sorted),
            "holder_count": len(g["holder_ids"]),
            "last_txn_date": g["last_txn_date"].isoformat(),
            "units": float(round(g["units"], 4)),
            "latest_nav": g["latest_nav"],
            "latest_nav_date": g["latest_nav_date"],
            "invested_amount": float(round(inv, 2)),
            "current_value": float(round(mval, 2)),
            "unrealized_gain": float(round(unrl, 2)),
            "realized_gain": float(round(g["realized"], 2)),
            "absolute_return_pct": float(round((unrl / inv) * 100, 2)) if inv > 0 else 0.0,
            "xirr_pct": round(grp_open_xirr * 100, 2) if grp_open_xirr is not None else None,
            "all_time_xirr_pct": round(grp_all_xirr * 100, 2) if grp_all_xirr is not None else None,
            "is_short_duration": not exited and g["max_hold_days"] < 365,
            "portfolio_weight_pct": weight_pct,
            "equity_pct": g["equity_pct"],
            "debt_pct": g["debt_pct"],
            "gold_pct": g["gold_pct"],
            "tax_classification": g["tax_classification"],
            "is_custom_allocation": g["is_custom_allocation"],
            "folios": folios_sorted,
        })

    scheme_groups.sort(key=lambda g: (g["is_exited"], -g["current_value"], -abs(g["realized_gain"])))

    summary: dict[str, Any] = {}
    timeline: list[dict[str, Any]] = []
    timeline_stats: dict[str, Any] = {}
    if include_timeline:
        mf_1d_delta, _ = _compute_bucket_1d_delta(active_pairs, price_map, ibja_series, as_of)
        prev_base = active_val_sum - mf_1d_delta
        mf_1d_pct = float(round((mf_1d_delta / prev_base) * Decimal("100"), 2)) if prev_base > 0 else None

        agg_cur_xirr = (
            calculate_xirr([*agg_open_flows, CashFlow(date=as_of, amount=float(active_val_sum))])
            if (agg_open_flows and active_val_sum > 0)
            else None
        )
        agg_all_flows_end = list(agg_all_flows)
        if active_val_sum > 0:
            agg_all_flows_end.append(CashFlow(date=as_of, amount=float(active_val_sum)))
        agg_all_xirr = calculate_xirr(agg_all_flows_end) if agg_all_flows_end else None

        summary = {
            "total_invested": float(round(active_inv_sum, 2)),
            "total_current_value": float(round(active_val_sum, 2)),
            "unrealized_gain": float(round(active_val_sum - active_inv_sum, 2)),
            "realized_gain": float(round(total_realized_sum, 2)),
            "current_xirr_pct": round(agg_cur_xirr * 100, 2) if agg_cur_xirr is not None else None,
            "all_time_xirr_pct": round(agg_all_xirr * 100, 2) if agg_all_xirr is not None else None,
            "value_1d_change": float(round(mf_1d_delta, 2)),
            "value_1d_change_pct": mf_1d_pct,
        }

        all_tx_dates = [tx.date for txs in buckets.values() for tx in txs]
        tf_cutoff = _timeframe_cutoff(as_of, timeframe)
        win_xirr_pct = summary["all_time_xirr_pct"]
        win_change = float(round(active_val_sum - active_inv_sum, 2))
        win_change_pct = (
            float(round(((active_val_sum - active_inv_sum) / active_inv_sum) * Decimal("100"), 2))
            if active_inv_sum > 0
            else None
        )

        if all_tx_dates:
            earliest_mf = min(all_tx_dates)
            mf_start = max(earliest_mf, tf_cutoff) if tf_cutoff else earliest_mf
            step_d = 7 if (as_of - mf_start).days <= 400 else 30
            mf_dates: list[date] = []
            d_cur = mf_start
            while d_cur < as_of:
                mf_dates.append(d_cur)
                d_cur += timedelta(days=step_d)
            mf_dates.append(as_of)

            bucket_tls = [(meta_map[k][1], compute_fifo_timeline(txs, mf_dates)) for k, txs in buckets.items()]
            for dt in mf_dates:
                val_sum = Decimal("0")
                cost_sum = Decimal("0")
                for asset, tl in bucket_tls:
                    u, c = tl[dt]
                    if u > Decimal("1e-5"):
                        _, px = _get_asset_price_locf(asset, dt, price_map, ibja_series)
                        val_sum += u * px
                        cost_sum += c
                timeline.append({
                    "date": dt.isoformat(),
                    "invested": float(round(cost_sum, 2)),
                    "current_value": float(round(val_sum, 2)),
                })

            if tf_cutoff and timeline:
                m0_val = Decimal(str(timeline[0]["current_value"]))
                m0_dt = date.fromisoformat(timeline[0]["date"])
                win_flows = [CashFlow(date=m0_dt, amount=-float(m0_val))] if m0_val > 0 else []
                for cf in agg_all_flows:
                    if m0_dt < cf.date <= as_of:
                        win_flows.append(cf)
                if active_val_sum > 0:
                    win_flows.append(CashFlow(date=as_of, amount=float(active_val_sum)))
                wx = calculate_xirr(win_flows)
                win_xirr_pct = round(wx * 100, 2) if wx is not None else None
                win_change = float(round(active_val_sum - m0_val, 2))
                win_change_pct = (
                    float(round(((active_val_sum - m0_val) / m0_val) * Decimal("100"), 2))
                    if m0_val > 0
                    else None
                )

        timeline_stats = {
            "timeframe": timeframe,
            "start_date": timeline[0]["date"] if timeline else None,
            "end_date": timeline[-1]["date"] if timeline else None,
            "value_change": win_change,
            "value_change_pct": win_change_pct,
            "window_xirr_pct": win_xirr_pct,
        }

    return {
        "holdings": holdings,
        "scheme_groups": scheme_groups,
        "summary": summary,
        "timeline": timeline,
        "timeline_stats": timeline_stats,
    }


async def compute_mf_holdings(
    db: AsyncSession,
    holder_id: int | None = None,
    eval_date: date | None = None,
    include_exited: bool = True,
    include_equity: bool = False,
    user_id: int | None = None,
) -> list[dict[str, Any]]:
    res = await _compute_mf_holdings_internal(
        db,
        holder_id=holder_id,
        eval_date=eval_date,
        include_exited=include_exited,
        include_equity=include_equity,
        user_id=user_id,
        include_timeline=False,
    )
    return res["holdings"]


async def compute_mf_holdings_with_groups(
    db: AsyncSession,
    holder_id: int | None = None,
    eval_date: date | None = None,
    include_exited: bool = True,
    include_equity: bool = False,
    user_id: int | None = None,
    timeframe: str = "ALL",
) -> dict[str, Any]:
    return await _compute_mf_holdings_internal(
        db,
        holder_id=holder_id,
        eval_date=eval_date,
        include_exited=include_exited,
        include_equity=include_equity,
        user_id=user_id,
        include_timeline=True,
        timeframe=timeframe,
    )


async def compute_mf_deep_dive(
    db: AsyncSession,
    asset_id: int,
    holder_id: int | None = None,
    benchmark_symbol: str = "^NSEI",
    user_id: int | None = None,
) -> dict[str, Any]:
    asset = await db.get(Asset, asset_id)
    if not asset:
        return {}
    as_of = today_ist()

    stmt = (
        select(Transaction)
        .join(Holder, Transaction.holder_id == Holder.id)
        .where(Transaction.asset_id == asset_id, Transaction.date <= as_of)
    )
    if user_id is not None:
        stmt = stmt.where(Holder.user_id == user_id)
    if holder_id is not None:
        stmt = stmt.where(Transaction.holder_id == holder_id)
    tx_rows = (await db.execute(stmt.order_by(Transaction.date, Transaction.id))).scalars().all()

    # Group by (holder_id, folio) for strict FIFO lots
    by_folio: dict[tuple[int, str], list[LedgerTx]] = defaultdict(list)
    for tx in tx_rows:
        by_folio[(tx.holder_id, tx.folio_or_ref)].append(
            LedgerTx(
                tx_id=tx.id,
                date=tx.date,
                tx_type=tx.type,
                units=Decimal(str(tx.units)),
                nav_or_price=Decimal(str(tx.nav_or_price)),
                amount=Decimal(str(tx.amount)),
                charges=Decimal(str(tx.charges)),
            )
        )

    bench_asset = (
        await db.execute(
            select(Asset).where(Asset.symbol_or_amfi_code == benchmark_symbol)
        )
    ).scalar_one_or_none()
    asset_ids = {asset_id} | ({bench_asset.id} if bench_asset else set())
    price_map = await _load_price_series_map(db, asset_ids, up_to_date=as_of)
    ibja_series = await _get_ibja_999_series(db)
    _, latest_nav = _get_asset_price_locf(asset, as_of, price_map, ibja_series)

    asset_series = price_map.get(asset_id)
    bench_series = price_map.get(bench_asset.id) if (bench_asset and bench_asset.id in price_map) else None
    is_idcw = asset.asset_class == "MF" and is_idcw_scheme_name(asset.name)
    growth_counterpart, growth_series = (
        await ensure_idcw_growth_counterpart_prices(db, asset) if is_idcw else (None, None)
    )

    # Fallback dividend-adjusted factor if IDCW scheme has payouts but no AMFI Growth series
    payout_by_date: dict[date, Decimal] = defaultdict(Decimal)
    for tx in tx_rows:
        if tx.type.upper() in {"IDCW_PAYOUT", "DIVIDEND_PAYOUT"} and Decimal(str(tx.amount)) != 0:
            payout_by_date[tx.date] += abs(Decimal(str(tx.amount)))

    nav_benchmark_series: list[dict[str, Any]] = []
    earliest_nav_pt = asset_series.earliest() if asset_series else None
    earliest_bench_pt = bench_series.earliest() if bench_series else None
    if earliest_nav_pt:
        start_nav_dt = earliest_nav_pt.date
        nav_sample_dates: set[date] = {as_of}
        if tx_rows:
            nav_sample_dates.add(tx_rows[0].date)
        cur_nav = start_nav_dt
        while cur_nav <= as_of:
            nav_sample_dates.add(cur_nav)
            cur_nav += timedelta(days=7)

        sorted_nav_dates = sorted(d for d in nav_sample_dates if start_nav_dt <= d <= as_of)
        # Precompute payout-adjusted factor milestones if needed as fallback
        div_events_sorted: list[tuple[date, Decimal]] = []
        if is_idcw and not growth_series and payout_by_date and tx_rows:
            payout_dates = sorted(payout_by_date.keys())
            tl_at_payout = [compute_fifo_timeline(txs, payout_dates) for txs in by_folio.values()]
            cum_factor = Decimal("1")
            for p_dt in payout_dates:
                units_held = sum((tl[p_dt][0] for tl in tl_at_payout), Decimal("0"))
                p_pt = asset_series.get_price_locf(p_dt)
                if units_held > 0 and p_pt and p_pt.price > 0:
                    div_per_unit = payout_by_date[p_dt] / units_held
                    cum_factor *= Decimal("1") + (div_per_unit / p_pt.price)
                    div_events_sorted.append((p_dt, cum_factor))
            if div_events_sorted and not growth_counterpart:
                growth_counterpart = {
                    "amfi_code": asset.symbol_or_amfi_code,
                    "name": "IDCW-Reinvested Equivalent NAV",
                    "source": "DIVIDEND_ADJUSTED",
                }

        for dt in sorted_nav_dates:
            apt = asset_series.get_price_locf(dt)
            if not apt or apt.price <= 0:
                continue
            bpt = bench_series.get_price_locf(dt) if bench_series else None
            non_idcw_val: float | None = None
            if is_idcw:
                if growth_series:
                    gpt = growth_series.get_price_locf(dt)
                    if gpt and gpt.price > 0:
                        non_idcw_val = float(round(gpt.price, 4))
                elif div_events_sorted:
                    factor = Decimal("1")
                    for ev_dt, ev_fac in div_events_sorted:
                        if ev_dt <= dt:
                            factor = ev_fac
                        else:
                            break
                    non_idcw_val = float(round(apt.price * factor, 4))
            nav_benchmark_series.append({
                "date": dt.isoformat(),
                "nav": float(round(apt.price, 4)),
                "non_idcw_nav": non_idcw_val,
                "benchmark_price": float(round(bpt.price, 2)) if (bpt and bpt.price > 0) else None,
            })

    is_intl_or_gold_fof = is_non_debt_fof_or_intl(asset.name, asset.gold_pct)
    tax_bucket = resolve_asset_tax_bucket(asset)
    asset_meta_out = {
        "id": asset.id,
        "name": asset.name,
        "amfi_code": asset.symbol_or_amfi_code,
        "amc": asset.amc_or_issuer,
        "latest_nav": float(round(latest_nav, 4)),
        "equity_pct": float(asset.equity_pct),
        "debt_pct": float(asset.debt_pct),
        "gold_pct": float(asset.gold_pct),
        "tax_classification": tax_bucket,
        "is_custom_allocation": bool(asset.is_custom_allocation),
        "asset_class": asset.asset_class,
        "is_non_debt_fof": is_intl_or_gold_fof,
        "is_idcw": is_idcw,
        "growth_counterpart": growth_counterpart,
    }

    if not tx_rows:
        return {
            "asset": asset_meta_out,
            "benchmark": {
                "symbol": bench_asset.symbol_or_amfi_code if bench_asset else benchmark_symbol,
                "name": bench_asset.name if bench_asset else benchmark_symbol,
                "has_prices": bool(earliest_bench_pt),
            },
            "first_txn_date": None,
            "lots": [],
            "series": [],
            "nav_benchmark_series": nav_benchmark_series,
            "markers": [],
            "pme": None,
        }

    h_all_stmt = select(Holder.id, Holder.name)
    if user_id is not None:
        h_all_stmt = h_all_stmt.where(Holder.user_id == user_id)
    holders_all = (await db.execute(h_all_stmt)).all()
    holder_name_map = {int(r[0]): str(r[1]) for r in holders_all}
    is_eq_tax = asset.asset_class == "EQUITY" or tax_bucket == TAX_EQUITY_65
    ltcg_m = 12 if (is_eq_tax or asset.asset_class == "GOLD_ETF") else 24

    all_open_lots: list[dict[str, Any]] = []
    all_cash_flows: list[CashFlow] = []
    for (hid, folio), txs in by_folio.items():
        res = run_fifo(txs, as_of_date=as_of, ltcg_months=ltcg_m)
        all_cash_flows.extend(res.cash_flows)
        for lot in res.open_lots:
            cur_val = lot.remaining_units * latest_nav
            gain = cur_val - lot.cost_basis
            is_specified_mf = (
                asset.asset_class == "MF"
                and (
                    tax_bucket == TAX_DEBT_SPECIFIED
                    or (tax_bucket == TAX_NON_DEBT_24M and is_intl_or_gold_fof and as_of < date(2025, 4, 1))
                )
                and lot.purchase_date >= date(2023, 4, 1)
            )
            elig = False if is_specified_mf else is_ltcg_eligible(lot.purchase_date, as_of, ltcg_m)
            elig_dt = None if is_specified_mf else ltcg_eligibility_date(lot.purchase_date, ltcg_m).isoformat()
            all_open_lots.append({
                "holder_id": hid,
                "holder_name": holder_name_map.get(hid, f"Holder #{hid}"),
                "folio": folio,
                "purchase_date": lot.purchase_date.isoformat(),
                "original_units": float(round(lot.original_units, 4)),
                "remaining_units": float(round(lot.remaining_units, 4)),
                "cost_per_unit": float(round(lot.cost_per_unit, 4)),
                "cost_basis": float(round(lot.cost_basis, 2)),
                "current_value": float(round(cur_val, 2)),
                "unrealized_gain": float(round(gain, 2)),
                "holding_days": (as_of - lot.purchase_date).days,
                "is_ltcg_eligible": elig,
                "ltcg_eligibility_date": elig_dt,
            })

    # Historical curve: weekly sample dates + all transaction dates
    start_dt = tx_rows[0].date
    sample_dates: set[date] = {tx.date for tx in tx_rows}
    cur = start_dt
    while cur <= as_of:
        sample_dates.add(cur)
        cur += timedelta(days=7)
    sample_dates.add(as_of)

    sorted_dates = sorted(sample_dates)
    folio_timelines = [
        compute_fifo_timeline(txs, sorted_dates) for txs in by_folio.values()
    ]

    series: list[dict[str, Any]] = []
    for dt in sorted_dates:
        cost_sum = Decimal("0")
        unit_sum = Decimal("0")
        for tl in folio_timelines:
            units_dt, cost_dt = tl[dt]
            cost_sum += cost_dt
            unit_sum += units_dt
        _, nav_on_dt = _get_asset_price_locf(asset, dt, price_map, ibja_series)
        mkt = unit_sum * nav_on_dt
        series.append({
            "date": dt.isoformat(),
            "cost_basis": float(round(cost_sum, 2)),
            "market_value": float(round(mkt, 2)),
            "nav": float(round(nav_on_dt, 4)),
        })

    markers = [
        {
            "date": tx.date.isoformat(),
            "type": tx.type,
            "amount": float(round(abs(Decimal(str(tx.amount))), 2)),
            "units": float(round(abs(Decimal(str(tx.units))), 4)),
            "nav": float(round(Decimal(str(tx.nav_or_price)), 4)),
        }
        for tx in tx_rows
    ]

    # Public Market Equivalent (PME) against benchmark_symbol
    total_units = sum(Decimal(str(lot["remaining_units"])) for lot in all_open_lots)
    scheme_terminal = total_units * latest_nav
    scheme_flows = list(all_cash_flows)
    if scheme_terminal > 0:
        scheme_flows.append(CashFlow(date=as_of, amount=float(scheme_terminal)))
    scheme_xirr = calculate_xirr(scheme_flows)

    pme_data = None
    if bench_asset and bench_asset.id in price_map:
        bench_series = price_map[bench_asset.id]
        bench_units = Decimal("0")
        bench_flows: list[CashFlow] = []
        for cf in sorted(all_cash_flows, key=lambda c: c.date):
            bpt = bench_series.get_price_locf(cf.date)
            if bpt and bpt.price > 0:
                # Negative cf.amount = outflow (buying benchmark units)
                bench_units += Decimal(str(-cf.amount)) / bpt.price
                bench_flows.append(cf)
        end_bpt = bench_series.get_price_locf(as_of)
        if end_bpt and bench_flows:
            bench_terminal = bench_units * end_bpt.price
            bench_flows.append(CashFlow(date=as_of, amount=float(bench_terminal)))
            bench_xirr = calculate_xirr(bench_flows)
            pme_data = {
                "benchmark_symbol": bench_asset.symbol_or_amfi_code,
                "benchmark_name": bench_asset.name,
                "scheme_value": float(round(scheme_terminal, 2)),
                "benchmark_value": float(round(bench_terminal, 2)),
                "scheme_xirr_pct": round(scheme_xirr * 100, 2) if scheme_xirr is not None else None,
                "benchmark_xirr_pct": round(bench_xirr * 100, 2) if bench_xirr is not None else None,
                "alpha_pct": round((scheme_xirr - bench_xirr) * 100, 2)
                if (scheme_xirr is not None and bench_xirr is not None)
                else None,
            }

    return {
        "asset": asset_meta_out,
        "benchmark": {
            "symbol": bench_asset.symbol_or_amfi_code if bench_asset else benchmark_symbol,
            "name": bench_asset.name if bench_asset else benchmark_symbol,
            "has_prices": bool(earliest_bench_pt),
        },
        "first_txn_date": tx_rows[0].date.isoformat(),
        "lots": all_open_lots,
        "series": series,
        "nav_benchmark_series": nav_benchmark_series,
        "markers": markers,
        "cash_flows": [{"date": cf.date.isoformat(), "amount": round(cf.amount, 2)} for cf in all_cash_flows],
        "pme": pme_data,
    }


async def compute_ltcg_harvesting(
    db: AsyncSession,
    holder_id: int | None = None,
    eval_date: date | None = None,
    upcoming_days: int = 60,
    user_id: int | None = None,
) -> dict[str, Any]:
    as_of = eval_date or today_ist()
    fy = get_fy(as_of)
    fy_start, fy_end = fy_bounds(fy)

    # Fetch LTCG exemption limit from versioned fy_tax_rules (default ₹1,25,000)
    exemption_limit = Decimal("125000")
    rule_row = (await db.execute(select(FyTaxRule).where(FyTaxRule.fy == fy))).scalar_one_or_none()
    if rule_row and isinstance(rule_row.rules_json, dict):
        exemption_limit = Decimal(str(rule_row.rules_json.get("ltcg_exemption_limit", 125000)))

    stmt = (
        select(Transaction, Asset, Holder)
        .join(Asset, Transaction.asset_id == Asset.id)
        .join(Holder, Transaction.holder_id == Holder.id)
        .where(Asset.asset_class.in_(["MF", "EQUITY"]), Transaction.date <= as_of)
    )
    if user_id is not None:
        stmt = stmt.where(Holder.user_id == user_id)
    if holder_id is not None:
        stmt = stmt.where(Transaction.holder_id == holder_id)
    rows = (await db.execute(stmt.order_by(Transaction.date, Transaction.id))).all()

    buckets: dict[tuple[int, int, str], list[LedgerTx]] = defaultdict(list)
    meta_map: dict[tuple[int, int, str], tuple[Holder, Asset]] = {}
    asset_ids: set[int] = set()
    for tx, asset, holder in rows:
        if asset.asset_class == "MF" and resolve_asset_tax_bucket(asset) != TAX_EQUITY_65:
            # Non-equity MFs follow different rules; focus equity-oriented LTCG workbench
            continue
        key = (holder.id, asset.id, tx.folio_or_ref)
        asset_ids.add(asset.id)
        buckets[key].append(
            LedgerTx(
                tx_id=tx.id,
                date=tx.date,
                tx_type=tx.type,
                units=Decimal(str(tx.units)),
                nav_or_price=Decimal(str(tx.nav_or_price)),
                amount=Decimal(str(tx.amount)),
                charges=Decimal(str(tx.charges)),
            )
        )
        meta_map[key] = (holder, asset)

    price_map = await _load_latest_price_map(db, asset_ids, as_of)
    ibja_series = await _get_ibja_999_series(db)

    if len(buckets) >= 12:
        h_snaps: dict[int, SimpleNamespace] = {}
        a_snaps: dict[int, SimpleNamespace] = {}
        picklable_meta = {
            k: (h_snaps.setdefault(h.id, _snap_holder(h)), a_snaps.setdefault(a.id, _snap_asset(a)))
            for k, (h, a) in meta_map.items()
        }
        return await run_cpu_task(
            _compute_ltcg_harvesting_sync,
            as_of=as_of,
            fy=fy,
            fy_start=fy_start,
            fy_end=fy_end,
            exemption_limit=exemption_limit,
            upcoming_days=upcoming_days,
            buckets=dict(buckets),
            meta_map=picklable_meta,
            price_map=price_map,
            ibja_series=ibja_series,
        )

    return await asyncio.to_thread(
        _compute_ltcg_harvesting_sync,
        as_of=as_of,
        fy=fy,
        fy_start=fy_start,
        fy_end=fy_end,
        exemption_limit=exemption_limit,
        upcoming_days=upcoming_days,
        buckets=buckets,
        meta_map=meta_map,
        price_map=price_map,
        ibja_series=ibja_series,
    )


def _compute_ltcg_harvesting_sync(
    *,
    as_of: date,
    fy: str,
    fy_start: date,
    fy_end: date,
    exemption_limit: Decimal,
    upcoming_days: int,
    buckets: dict[tuple[int, int, str], list[LedgerTx]],
    meta_map: dict[tuple[int, int, str], tuple[Holder, Asset]],
    price_map: dict[int, PriceSeries],
    ibja_series: PriceSeries,
) -> dict[str, Any]:
    realized_ltcg_by_holder: dict[int, Decimal] = defaultdict(Decimal)
    realized_ltcl_by_holder: dict[int, Decimal] = defaultdict(Decimal)
    realized_stcl_by_holder: dict[int, Decimal] = defaultdict(Decimal)
    holder_names_map: dict[int, str] = {}
    eligible_lots: list[dict[str, Any]] = []
    upcoming_lots: list[dict[str, Any]] = []
    upcoming_cutoff = as_of + timedelta(days=upcoming_days)

    for key, txs in buckets.items():
        holder, asset = meta_map[key]
        holder_names_map[holder.id] = holder.name
        fmv_18 = (asset.metadata_json or {}).get("fmv_2018_01_31")
        fifo = run_fifo(txs, as_of_date=as_of, ltcg_months=12, fmv_2018_01_31=fmv_18)
        for r in fifo.realized_lots:
            if fy_start <= r.sell_date <= fy_end:
                if r.is_ltcg:
                    if r.grandfathered_gain >= 0:
                        realized_ltcg_by_holder[holder.id] += r.grandfathered_gain
                    else:
                        realized_ltcl_by_holder[holder.id] += abs(r.grandfathered_gain)
                elif r.grandfathered_gain < 0:
                    realized_stcl_by_holder[holder.id] += abs(r.grandfathered_gain)

        # Direct equity contributes to Sec 112A realized LTCG headroom above;
        # keep MF & Equity open lots available, while guarding ELSS 36-month lock-in
        is_elss = bool(
            (asset.metadata_json or {}).get("is_elss")
            or "elss" in asset.name.lower()
            or "tax saver" in asset.name.lower()
        )
        _, latest_nav = _get_asset_price_locf(asset, as_of, price_map, ibja_series)
        for lot in fifo.open_lots:
            gain = (lot.remaining_units * latest_nav) - lot.cost_basis
            elig_date = ltcg_eligibility_date(lot.purchase_date, 12)
            elss_unlock_date = ltcg_eligibility_date(lot.purchase_date, 36) if is_elss else None
            elss_locked = bool(is_elss and not is_ltcg_eligible(lot.purchase_date, as_of, 36))
            holding_days = (as_of - lot.purchase_date).days
            exit_load_warning = bool(asset.asset_class == "MF" and holding_days <= 365)
            row_dict = {
                "holder_id": holder.id,
                "holder_name": holder.name,
                "asset_id": asset.id,
                "asset_class": asset.asset_class,
                "scheme_name": asset.name,
                "folio": key[2],
                "purchase_date": lot.purchase_date.isoformat(),
                "ltcg_eligibility_date": elig_date.isoformat(),
                "units": float(round(lot.remaining_units, 4)),
                "cost_per_unit": float(round(lot.cost_per_unit, 4)),
                "latest_nav": float(round(latest_nav, 4)),
                "cost_basis": float(round(lot.cost_basis, 2)),
                "current_value": float(round(lot.remaining_units * latest_nav, 2)),
                "unrealized_ltcg": float(round(gain, 2)),
                "holding_days": holding_days,
                "is_elss": is_elss,
                "is_elss_locked": elss_locked,
                "elss_unlock_date": elss_unlock_date.isoformat() if elss_unlock_date else None,
                "exit_load_warning": exit_load_warning,
            }
            if is_ltcg_eligible(lot.purchase_date, as_of, 12):
                eligible_lots.append(row_dict)
            elif as_of < elig_date <= upcoming_cutoff:
                row_dict["days_until_ltcg"] = (elig_date - as_of).days
                upcoming_lots.append(row_dict)

    total_harvestable = sum(
        Decimal(str(lot["unrealized_ltcg"]))
        for lot in eligible_lots
        if lot["unrealized_ltcg"] > 0 and not lot["is_elss_locked"]
    )
    all_hids = sorted(set(holder_names_map.keys()) | {lot["holder_id"] for lot in eligible_lots})
    # Per-PAN Sec 112A headroom (₹1.25L per independent PAN, netted against realized LTCL)
    net_realized_ltcg_by_holder: dict[int, Decimal] = {}
    remaining_by_holder: dict[int, Decimal] = {}
    holder_summaries: list[dict[str, Any]] = []
    for hid in all_hids:
        gross_ltcg = realized_ltcg_by_holder.get(hid, Decimal("0"))
        ltcl = realized_ltcl_by_holder.get(hid, Decimal("0"))
        stcl = realized_stcl_by_holder.get(hid, Decimal("0"))
        net_ltcg = max(Decimal("0"), gross_ltcg - ltcl)
        rem_h = max(Decimal("0"), exemption_limit - net_ltcg)
        net_realized_ltcg_by_holder[hid] = net_ltcg
        remaining_by_holder[hid] = rem_h
        holder_summaries.append({
            "holder_id": hid,
            "holder_name": holder_names_map.get(hid, f"Holder #{hid}"),
            "exemption_limit": float(exemption_limit),
            "realized_ltcg_in_fy": float(round(net_ltcg, 2)),
            "realized_ltcl_in_fy": float(round(ltcl, 2)),
            "realized_stcl_in_fy": float(round(stcl, 2)),
            "remaining_exemption": float(round(rem_h, 2)),
        })

    total_exemption_limit = exemption_limit * max(1, len(all_hids))
    realized_ltcg_fy = sum(net_realized_ltcg_by_holder.values(), Decimal("0"))
    remaining_exemption = sum(remaining_by_holder.values(), Decimal("0")) if all_hids else exemption_limit

    # Greedily suggest harvestable lots per PAN up to each PAN's remaining headroom (exit-load-free lots first)
    suggestions: list[dict[str, Any]] = []
    budgets = dict(remaining_by_holder)
    for lot in sorted(eligible_lots, key=lambda x: (x["exit_load_warning"], -x["unrealized_ltcg"])):
        if lot["is_elss_locked"]:
            continue
        hid = lot["holder_id"]
        budget = budgets.get(hid, Decimal("0"))
        lot_gain = Decimal(str(lot["unrealized_ltcg"]))
        if lot_gain <= 0 or budget <= 0:
            continue
        gain_per_unit = Decimal(str(lot["latest_nav"])) - Decimal(str(lot["cost_per_unit"]))
        if gain_per_unit <= 0:
            continue
        if lot_gain <= budget:
            units_to_sell = Decimal(str(lot["units"]))
            harvest_gain = lot_gain
        else:
            units_to_sell = budget / gain_per_unit
            harvest_gain = budget
        budgets[hid] = budget - harvest_gain
        suggestions.append({
            "holder_id": hid,
            "holder_name": lot["holder_name"],
            "scheme_name": lot["scheme_name"],
            "folio": lot["folio"],
            "purchase_date": lot["purchase_date"],
            "units_to_redeem": float(round(units_to_sell, 4)),
            "redeem_amount": float(round(units_to_sell * Decimal(str(lot["latest_nav"])), 2)),
            "harvested_ltcg": float(round(harvest_gain, 2)),
            "exit_load_warning": lot["exit_load_warning"],
        })

    return {
        "fy": fy,
        "exemption_limit": float(total_exemption_limit),
        "per_pan_exemption_limit": float(exemption_limit),
        "realized_ltcg_in_fy": float(round(realized_ltcg_fy, 2)),
        "remaining_exemption": float(round(remaining_exemption, 2)),
        "total_eligible_ltcg": float(round(total_harvestable, 2)),
        "holder_summaries": holder_summaries,
        "eligible_lots": eligible_lots,
        "upcoming_ltcg_lots": sorted(upcoming_lots, key=lambda x: x["ltcg_eligibility_date"]),
        "harvest_suggestions": suggestions,
    }


async def compute_gold_summary(
    db: AsyncSession,
    holder_id: int | None = None,
    eval_date: date | None = None,
    timeframe: str = "ALL",
    user_id: int | None = None,
) -> dict[str, Any]:
    as_of = eval_date or today_ist()
    stmt = (
        select(Transaction, Asset, Holder)
        .join(Asset, Transaction.asset_id == Asset.id)
        .join(Holder, Transaction.holder_id == Holder.id)
        .where(Asset.asset_class.in_(["SGB", "PHYSICAL_GOLD", "GOLD_ETF"]), Transaction.date <= as_of)
    )
    if user_id is not None:
        stmt = stmt.where(Holder.user_id == user_id)
    if holder_id is not None:
        stmt = stmt.where(Transaction.holder_id == holder_id)
    rows = (await db.execute(stmt.order_by(Transaction.date, Transaction.id))).all()

    asset_ids = {asset.id for _, asset, _ in rows}
    price_map = await _load_latest_price_map(db, asset_ids, as_of)
    ibja_series = await _get_ibja_999_series(db)
    if len(rows) >= 12:
        scache: dict[tuple[type, int], SimpleNamespace] = {}
        return await run_cpu_task(
            _compute_gold_summary_sync,
            as_of=as_of,
            timeframe=timeframe,
            rows=snap_orm_tuples(rows, scache),
            price_map=price_map,
            ibja_series=ibja_series,
        )
    return await asyncio.to_thread(
        _compute_gold_summary_sync,
        as_of=as_of,
        timeframe=timeframe,
        rows=rows,
        price_map=price_map,
        ibja_series=ibja_series,
    )


def _compute_gold_summary_sync(
    *,
    as_of: date,
    timeframe: str,
    rows: list[Any],
    price_map: dict[int, PriceSeries],
    ibja_series: PriceSeries,
) -> dict[str, Any]:
    ibja_pt = ibja_series.get_price_locf(as_of)
    ibja_999 = ibja_pt.price if ibja_pt else Decimal("0")

    sgb_items: list[dict[str, Any]] = []
    physical_items: list[dict[str, Any]] = []
    etf_buckets: dict[tuple[int, int, str], list[LedgerTx]] = defaultdict(list)
    etf_meta: dict[tuple[int, int, str], tuple[Holder, Asset]] = {}

    sgb_buckets: dict[tuple[int, int, str], list[LedgerTx]] = defaultdict(list)
    sgb_meta: dict[tuple[int, int, str], tuple[Holder, Asset]] = {}
    phys_buckets: dict[tuple[int, int, str], list[LedgerTx]] = defaultdict(list)
    phys_meta: dict[tuple[int, int, str], tuple[Holder, Asset, Decimal]] = {}
    etf_buckets: dict[tuple[int, int, str], list[LedgerTx]] = defaultdict(list)
    etf_meta: dict[tuple[int, int, str], tuple[Holder, Asset]] = {}

    for tx, asset, holder in rows:
        key = (holder.id, asset.id, tx.folio_or_ref)
        ltx = LedgerTx(
            tx_id=tx.id,
            date=tx.date,
            tx_type=tx.type,
            units=Decimal(str(tx.units)),
            nav_or_price=Decimal(str(tx.nav_or_price)),
            amount=Decimal(str(tx.amount)),
            charges=Decimal(str(tx.charges)),
        )
        if asset.asset_class == "SGB":
            sgb_buckets[key].append(ltx)
            sgb_meta[key] = (holder, asset)
        elif asset.asset_class == "PHYSICAL_GOLD":
            phys_buckets[key].append(ltx)
            prev_charges = phys_meta[key][2] if key in phys_meta else Decimal("0")
            phys_meta[key] = (holder, asset, prev_charges + Decimal(str(tx.charges)))
        else:
            etf_buckets[key].append(ltx)
            etf_meta[key] = (holder, asset)

    all_gold_raw_flows: list[CashFlow] = []
    sgb_raw_flows: list[CashFlow] = []
    phys_raw_flows: list[CashFlow] = []
    etf_raw_flows: list[CashFlow] = []
    gold_asset_fifo_pairs: list[tuple[Asset, Any]] = []

    for key, txs in sgb_buckets.items():
        holder, asset = sgb_meta[key]
        meta = asset.metadata_json or {}
        fifo_sgb = run_fifo(txs, as_of_date=as_of, ltcg_months=12)
        if fifo_sgb.total_units <= Decimal("1e-5"):
            continue
        gold_asset_fifo_pairs.append((asset, fifo_sgb))
        _, ref_price = _get_asset_price_locf(asset, as_of, price_map, ibja_series)
        gold_px = ref_price if ref_price > 0 else ibja_999
        for lot in fifo_sgb.open_lots:
            issue_date = date.fromisoformat(meta["issue_date"]) if meta.get("issue_date") else lot.purchase_date
            issue_price = Decimal(str(meta.get("issue_price", lot.cost_per_unit)))
            coupon = Decimal(str(meta.get("coupon_rate", "0.025")))
            freq = str(meta.get("interest_freq", "SEMI_ANNUAL"))
            first_int = Decimal(str(meta.get("first_interest", "0")))
            tranche = SgbTranche(
                issue_date=issue_date,
                issue_price=issue_price,
                purchase_date=lot.purchase_date,
                purchase_price=lot.cost_per_unit,
                units=lot.remaining_units,
                coupon_rate=coupon,
                interest_freq=freq,
                first_interest=first_int,
            )
            val = evaluate_sgb_tranche(tranche, gold_px, as_of)
            sgb_raw_flows.append(CashFlow(date=lot.purchase_date, amount=-float(val.invested_amount)))
            for ev in val.interest_events:
                sgb_raw_flows.append(CashFlow(date=ev.date, amount=float(ev.amount)))
            sgb_items.append({
                "tx_id": lot.tx_id,
                "holder_id": holder.id,
                "holder_name": holder.name,
                "asset_id": asset.id,
                "folio": key[2],
                "name": asset.name,
                "symbol": asset.symbol_or_amfi_code,
                "issue_date": issue_date.isoformat(),
                "purchase_date": lot.purchase_date.isoformat(),
                "grams": float(round(lot.remaining_units, 3)),
                "issue_price": float(round(issue_price, 2)),
                "purchase_price": float(round(lot.cost_per_unit, 2)),
                "issue_value": float(round(val.issue_value, 2)),
                "coupon_rate_pct": float(round(coupon * Decimal("100"), 2)),
                "annual_interest": float(round(val.annual_interest, 2)),
                "first_interest": float(round(first_int, 2)),
                "ibja_999_price": float(round(gold_px, 2)),
                "invested_amount": float(round(val.invested_amount, 2)),
                "current_value": float(round(val.current_value, 2)),
                "capital_gain": float(round(val.capital_gain, 2)),
                "interest_received": float(round(val.total_interest_received, 2)),
                "true_xirr_pct": round(val.true_xirr * 100, 2) if val.true_xirr is not None else None,
                "premature_redemption_start": val.premature_redemption_start.isoformat(),
                "maturity_date": val.maturity_date.isoformat(),
                "is_premature_eligible": val.is_premature_redemption_eligible,
                "interest_freq": freq,
            })

    for key, txs in phys_buckets.items():
        holder, asset, _tot_charges = phys_meta[key]
        meta = asset.metadata_json or {}
        fifo_phys = run_fifo(txs, as_of_date=as_of, ltcg_months=24)
        if fifo_phys.total_units <= Decimal("1e-5"):
            continue
        gold_asset_fifo_pairs.append((asset, fifo_phys))
        grams = fifo_phys.total_units
        purity_k = int(meta.get("purity_karat", 22))
        purity_factor = Decimal(str(purity_k)) / Decimal("24")
        _, ref_price = _get_asset_price_locf(asset, as_of, price_map, ibja_series)
        gold_px = ref_price if ref_price > 0 else ibja_999
        melt_value = grams * purity_factor * gold_px
        total_outlay = fifo_phys.total_cost_basis
        making = sum((tx.charges for tx in txs if tx.tx_type.upper() in {"BUY", "PURCHASE", "OPENING_BALANCE"}), Decimal("0"))
        phys_flows = list(fifo_phys.cash_flows)
        phys_raw_flows.extend(fifo_phys.cash_flows)
        if melt_value > 0:
            phys_flows.append(CashFlow(date=as_of, amount=float(melt_value)))
        phys_xirr = calculate_xirr(phys_flows)
        physical_items.append({
            "tx_id": fifo_phys.open_lots[0].tx_id,
            "holder_id": holder.id,
            "holder_name": holder.name,
            "asset_id": asset.id,
            "symbol": asset.symbol_or_amfi_code,
            "folio": key[2],
            "name": asset.name,
            "purity": f"{purity_k}K",
            "purity_karat": purity_k,
            "grams": float(round(grams, 3)),
            "equivalent_24k_grams": float(round(grams * purity_factor, 3)),
            "purchase_date": fifo_phys.open_lots[0].purchase_date.isoformat(),
            "unit_price": float(round(fifo_phys.open_lots[0].cost_per_unit, 2)),
            "purchase_cost": float(round(total_outlay - making, 2)),
            "making_charges": float(round(making, 2)),
            "total_outlay": float(round(total_outlay, 2)),
            "melt_value": float(round(melt_value, 2)),
            "net_gain": float(round(melt_value - total_outlay, 2)),
            "xirr_pct": round(phys_xirr * 100, 2) if phys_xirr is not None else None,
            "locker_location": meta.get("locker_location") or key[2] or "Home Locker",
        })

    etf_items: list[dict[str, Any]] = []
    for key, txs in etf_buckets.items():
        holder, asset = etf_meta[key]
        fifo = run_fifo(txs, as_of_date=as_of, ltcg_months=12)
        if fifo.total_units <= Decimal("1e-5"):
            continue
        gold_asset_fifo_pairs.append((asset, fifo))
        _, px = _get_asset_price_locf(asset, as_of, price_map, ibja_series)
        mkt = fifo.total_units * px
        flows = list(fifo.cash_flows)
        etf_raw_flows.extend(fifo.cash_flows)
        if mkt > 0:
            flows.append(CashFlow(date=as_of, amount=float(mkt)))
        xirr = calculate_xirr(flows)
        # Approximate grams via IBJA 999 if available
        est_grams = (mkt / ibja_999) if ibja_999 > 0 else Decimal("0")
        first_lot = fifo.open_lots[0] if fifo.open_lots else None
        total_charges = sum((tx.charges for tx in txs), Decimal("0"))
        etf_items.append({
            "tx_id": first_lot.tx_id if first_lot else txs[0].tx_id,
            "holder_id": holder.id,
            "holder_name": holder.name,
            "asset_id": asset.id,
            "folio": key[2],
            "symbol": asset.symbol_or_amfi_code,
            "name": asset.name,
            "purchase_date": first_lot.purchase_date.isoformat() if first_lot else txs[0].date.isoformat(),
            "unit_price": float(round(first_lot.cost_per_unit, 2)) if first_lot else 0.0,
            "charges": float(round(total_charges, 2)),
            "tx_count": len(txs),
            "units": float(round(fifo.total_units, 4)),
            "estimated_grams": float(round(est_grams, 3)),
            "latest_price": float(round(px, 2)),
            "invested_amount": float(round(fifo.total_cost_basis, 2)),
            "current_value": float(round(mkt, 2)),
            "unrealized_gain": float(round(mkt - fifo.total_cost_basis, 2)),
            "xirr_pct": round(xirr * 100, 2) if xirr is not None else None,
        })

    all_gold_raw_flows = [*sgb_raw_flows, *phys_raw_flows, *etf_raw_flows]

    sgb_val_sum = sum(Decimal(str(x["current_value"])) for x in sgb_items)
    phys_val_sum = sum(Decimal(str(x["melt_value"])) for x in physical_items)
    etf_val_sum = sum(Decimal(str(x["current_value"])) for x in etf_items)

    total_grams = (
        sum(Decimal(str(x["grams"])) for x in sgb_items)
        + sum(Decimal(str(x["equivalent_24k_grams"])) for x in physical_items)
        + sum(Decimal(str(x["estimated_grams"])) for x in etf_items)
    )
    total_inr = sgb_val_sum + phys_val_sum + etf_val_sum
    total_invested_inr = (
        sum(Decimal(str(x["invested_amount"])) for x in sgb_items)
        + sum(Decimal(str(x["total_outlay"])) for x in physical_items)
        + sum(Decimal(str(x["invested_amount"])) for x in etf_items)
    )
    total_gain_inr = total_inr - total_invested_inr
    total_return_pct = float(round((total_gain_inr / total_invested_inr) * 100, 2)) if total_invested_inr > 0 else 0.0

    combined_gold_xirr = (
        calculate_xirr([*all_gold_raw_flows, CashFlow(date=as_of, amount=float(total_inr))])
        if (all_gold_raw_flows and total_inr > 0)
        else None
    )
    sgb_seg_xirr = (
        calculate_xirr([*sgb_raw_flows, CashFlow(date=as_of, amount=float(sgb_val_sum))])
        if (sgb_raw_flows and sgb_val_sum > 0)
        else None
    )
    phys_seg_xirr = (
        calculate_xirr([*phys_raw_flows, CashFlow(date=as_of, amount=float(phys_val_sum))])
        if (phys_raw_flows and phys_val_sum > 0)
        else None
    )
    etf_seg_xirr = (
        calculate_xirr([*etf_raw_flows, CashFlow(date=as_of, amount=float(etf_val_sum))])
        if (etf_raw_flows and etf_val_sum > 0)
        else None
    )

    tf_cutoff = _timeframe_cutoff(as_of, timeframe)
    ibja_dates = ibja_series._dates
    ibja_prices = ibja_series._prices
    if tf_cutoff and ibja_dates:
        filtered_ibja = [(d, p) for d, p in zip(ibja_dates, ibja_prices, strict=False) if d >= tf_cutoff]
        if not filtered_ibja:
            filtered_ibja = [(ibja_dates[-1], ibja_prices[-1])]
    else:
        filtered_ibja = list(zip(ibja_dates, ibja_prices, strict=False))

    if len(filtered_ibja) > 180:
        step = max(1, len(filtered_ibja) // 180)
        idxs = list(range(0, len(filtered_ibja), step))
        if idxs[-1] != len(filtered_ibja) - 1:
            idxs.append(len(filtered_ibja) - 1)
    else:
        idxs = list(range(len(filtered_ibja)))
    ibja_hist_series = [
        {"date": filtered_ibja[i][0].isoformat(), "price": float(round(filtered_ibja[i][1], 2))}
        for i in idxs
    ]
    ibja_win_ret_pct = None
    ibja_win_cagr_pct = None
    if len(filtered_ibja) >= 2 and filtered_ibja[0][1] > 0:
        d_st, p_st = filtered_ibja[0]
        d_en, p_en = filtered_ibja[-1]
        ibja_win_ret_pct = round(float(((p_en - p_st) / p_st) * Decimal("100")), 2)
        yrs = (d_en - d_st).days / 365.25
        if yrs >= 0.95:
            ibja_win_cagr_pct = round((((float(p_en / p_st)) ** (1.0 / yrs)) - 1.0) * 100.0, 2)

    # Gold Portfolio Value vs. Invested Cost timeline & Window XIRR
    gold_tx_dates: list[date] = []
    for bucket_map in (sgb_buckets, phys_buckets, etf_buckets):
        for txs in bucket_map.values():
            gold_tx_dates.extend(tx.date for tx in txs)
    gold_portfolio_series: list[dict[str, Any]] = []
    portfolio_win_xirr_pct = round(combined_gold_xirr * 100, 2) if combined_gold_xirr is not None else None
    portfolio_win_return_pct = total_return_pct
    if gold_tx_dates:
        g_earliest = min(gold_tx_dates)
        g_start = max(g_earliest, tf_cutoff) if tf_cutoff else g_earliest
        step_d = 7 if (as_of - g_start).days <= 400 else 30
        g_dates: list[date] = []
        d_cur = g_start
        while d_cur < as_of:
            g_dates.append(d_cur)
            d_cur += timedelta(days=step_d)
        g_dates.append(as_of)

        sgb_tls = [(sgb_meta[k][1], compute_fifo_timeline(txs, g_dates)) for k, txs in sgb_buckets.items()]
        phys_tls = [(phys_meta[k][1], compute_fifo_timeline(txs, g_dates)) for k, txs in phys_buckets.items()]
        etf_tls = [(etf_meta[k][1], compute_fifo_timeline(txs, g_dates)) for k, txs in etf_buckets.items()]

        for dt in g_dates:
            val_sum = Decimal("0")
            cost_sum = Decimal("0")
            for asset, tl in sgb_tls:
                u, c = tl[dt]
                if u > Decimal("1e-5"):
                    _, px = _get_asset_price_locf(asset, dt, price_map, ibja_series)
                    val_sum += u * (px if px > 0 else (ibja_series.get_price_locf(dt).price if ibja_series.get_price_locf(dt) else Decimal("0")))
                    cost_sum += c
            for asset, tl in phys_tls:
                u, c = tl[dt]
                if u > Decimal("1e-5"):
                    purity_k = int((asset.metadata_json or {}).get("purity_karat", 22))
                    _, px = _get_asset_price_locf(asset, dt, price_map, ibja_series)
                    ib_dt = ibja_series.get_price_locf(dt)
                    g_px = px if px > 0 else (ib_dt.price if ib_dt else Decimal("0"))
                    val_sum += u * (Decimal(str(purity_k)) / Decimal("24")) * g_px
                    cost_sum += c
            for asset, tl in etf_tls:
                u, c = tl[dt]
                if u > Decimal("1e-5"):
                    _, px = _get_asset_price_locf(asset, dt, price_map, ibja_series)
                    val_sum += u * px
                    cost_sum += c
            gold_portfolio_series.append({
                "date": dt.isoformat(),
                "invested": float(round(cost_sum, 2)),
                "current_value": float(round(val_sum, 2)),
            })

        if tf_cutoff and gold_portfolio_series:
            g0_val = Decimal(str(gold_portfolio_series[0]["current_value"]))
            g0_dt = date.fromisoformat(gold_portfolio_series[0]["date"])
            win_flows = ([CashFlow(date=g0_dt, amount=-float(g0_val))] if g0_val > 0 else [])
            for cf in all_gold_raw_flows:
                if g0_dt < cf.date <= as_of:
                    win_flows.append(cf)
            if total_inr > 0:
                win_flows.append(CashFlow(date=as_of, amount=float(total_inr)))
            wx = calculate_xirr(win_flows)
            portfolio_win_xirr_pct = round(wx * 100, 2) if wx is not None else None
            if g0_val > 0:
                portfolio_win_return_pct = float(round(((total_inr - g0_val) / g0_val) * Decimal("100"), 2))

    gold_1d_delta, _ = _compute_bucket_1d_delta(gold_asset_fifo_pairs, price_map, ibja_series, as_of)
    prev_gold_base = total_inr - gold_1d_delta
    gold_1d_change_pct = (
        float(round((gold_1d_delta / prev_gold_base) * Decimal("100"), 2))
        if prev_gold_base > 0
        else None
    )

    return {
        "timeframe": timeframe,
        "ibja_999_price": float(round(ibja_999, 2)),
        "ibja_999_date": ibja_pt.date.isoformat() if ibja_pt else None,
        "ibja_history_start": ibja_dates[0].isoformat() if ibja_dates else None,
        "ibja_history_count": len(ibja_dates),
        "ibja_history_series": ibja_hist_series,
        "ibja_window_return_pct": ibja_win_ret_pct,
        "ibja_window_cagr_pct": ibja_win_cagr_pct,
        "gold_portfolio_series": gold_portfolio_series,
        "total_24k_grams": float(round(total_grams, 3)),
        "total_invested_inr": float(round(total_invested_inr, 2)),
        "total_value_inr": float(round(total_inr, 2)),
        "total_gain_inr": float(round(total_gain_inr, 2)),
        "total_return_pct": total_return_pct,
        "value_1d_change": float(round(gold_1d_delta, 2)),
        "value_1d_change_pct": gold_1d_change_pct,
        "combined_xirr_pct": round(combined_gold_xirr * 100, 2) if combined_gold_xirr is not None else None,
        "sgb_xirr_pct": round(sgb_seg_xirr * 100, 2) if sgb_seg_xirr is not None else None,
        "physical_xirr_pct": round(phys_seg_xirr * 100, 2) if phys_seg_xirr is not None else None,
        "etf_xirr_pct": round(etf_seg_xirr * 100, 2) if etf_seg_xirr is not None else None,
        "portfolio_window_xirr_pct": portfolio_win_xirr_pct,
        "portfolio_window_return_pct": portfolio_win_return_pct,
        "sgb_tranches": sgb_items,
        "physical_gold": physical_items,
        "gold_etfs": etf_items,
    }


async def compute_dashboard_summary(
    db: AsyncSession,
    holder_id: int | None = None,
    liquid_only: bool = False,
    timeframe: str = "ALL",
    user_id: int | None = None,
) -> dict[str, Any]:
    as_of = today_ist()
    h_stmt = select(Holder).order_by(Holder.id)
    if user_id is not None:
        h_stmt = h_stmt.where(Holder.user_id == user_id)
    holders = (await db.execute(h_stmt)).scalars().all()
    if holder_id is not None:
        holders = [h for h in holders if h.id == holder_id]
    scoped_holder_ids = [h.id for h in holders] or [-1]

    all_tx = (
        await db.execute(
            select(Transaction, Asset)
            .join(Asset, Transaction.asset_id == Asset.id)
            .where(Transaction.date <= as_of, Transaction.holder_id.in_(scoped_holder_ids))
            .order_by(Transaction.date, Transaction.id)
        )
    ).all()
    asset_ids = {a.id for _, a in all_tx}
    price_map = await _load_price_series_map(db, asset_ids, up_to_date=as_of)
    ibja_series = await _get_ibja_999_series(db)

    # Target allocation setting (per-user with legacy fallback for user 1)
    target_row = (
        await db.get(AppSetting, f"target_allocation:u{user_id}")
        if user_id is not None
        else None
    )
    if target_row is None and user_id in (None, 1):
        target_row = await db.get(AppSetting, "target_allocation")
    target_alloc = target_row.value_json if target_row else DEFAULT_TARGET_ALLOCATION

    # Group transactions per holder -> (asset_id, folio)
    holder_buckets: dict[int, dict[tuple[int, str], tuple[Asset, list[LedgerTx]]]] = defaultdict(dict)
    for tx, asset in all_tx:
        if holder_id is not None and tx.holder_id != holder_id:
            continue
        if liquid_only and asset.asset_class in {"NPS", "PHYSICAL_GOLD", "SGB"}:
            continue
        key = (asset.id, tx.folio_or_ref)
        if key not in holder_buckets[tx.holder_id]:
            holder_buckets[tx.holder_id][key] = (asset, [])
        holder_buckets[tx.holder_id][key][1].append(
            LedgerTx(
                tx_id=tx.id,
                date=tx.date,
                tx_type=tx.type,
                units=Decimal(str(tx.units)),
                nav_or_price=Decimal(str(tx.nav_or_price)),
                amount=Decimal(str(tx.amount)),
                charges=Decimal(str(tx.charges)),
            )
        )

    # Fixed income & cash & loans per holder
    bank_accounts = (
        await db.execute(select(BankAccount).where(BankAccount.holder_id.in_(scoped_holder_ids)))
    ).scalars().all()
    bank_ids = [ba.id for ba in bank_accounts] or [-1]
    manual_balances = (
        await db.execute(
            select(ManualBalance)
            .where(ManualBalance.account_id.in_(bank_ids))
            .order_by(ManualBalance.as_of_date.desc())
        )
    ).scalars().all()
    latest_bank_bal: dict[int, Decimal] = {}
    for mb in manual_balances:
        if mb.as_of_date <= as_of and mb.account_id not in latest_bank_bal:
            latest_bank_bal[mb.account_id] = Decimal(str(mb.balance))

    fds = (await db.execute(select(FixedDeposit).where(FixedDeposit.holder_id.in_(scoped_holder_ids)))).scalars().all()
    ppfs = (await db.execute(select(PpfEpfAccount).where(PpfEpfAccount.holder_id.in_(scoped_holder_ids)))).scalars().all()
    ppf_ids = [pa.id for pa in ppfs] or [-1]
    ppf_entries = (
        await db.execute(
            select(PpfEpfLedger).where(PpfEpfLedger.account_id.in_(ppf_ids), PpfEpfLedger.date <= as_of)
        )
    ).scalars().all()
    ppf_bal_by_acct: dict[int, Decimal] = defaultdict(Decimal)
    for e in ppf_entries:
        amt = Decimal(str(e.amount))
        if e.entry_type.upper() == "WITHDRAWAL":
            ppf_bal_by_acct[e.account_id] -= amt
        else:
            ppf_bal_by_acct[e.account_id] += amt

    nps_contribs = (
        await db.execute(
            select(NpsContribution)
            .where(NpsContribution.holder_id.in_(scoped_holder_ids), NpsContribution.date <= as_of)
            .order_by(NpsContribution.date, NpsContribution.id)
        )
    ).scalars().all()
    nps_vals = (
        await db.execute(
            select(NpsValuation)
            .where(NpsValuation.holder_id.in_(scoped_holder_ids), NpsValuation.as_of_date <= as_of)
            .order_by(NpsValuation.as_of_date, NpsValuation.id)
        )
    ).scalars().all()
    nps_simple_by_holder: dict[int, dict[str, tuple[list[NpsFlowItem], list[NpsValuationPoint]]]] = defaultdict(dict)
    for c in nps_contribs:
        pk = (c.pran or "DEFAULT").strip() or "DEFAULT"
        if pk not in nps_simple_by_holder[c.holder_id]:
            nps_simple_by_holder[c.holder_id][pk] = ([], [])
        nps_simple_by_holder[c.holder_id][pk][0].append(
            NpsFlowItem(
                id=c.id,
                date=c.date,
                amount=-Decimal(str(c.amount)) if c.entry_type.upper() == "WITHDRAWAL" else Decimal(str(c.amount)),
            )
        )
    for v in nps_vals:
        pk = (v.pran or "DEFAULT").strip() or "DEFAULT"
        if pk not in nps_simple_by_holder[v.holder_id]:
            nps_simple_by_holder[v.holder_id][pk] = ([], [])
        nps_simple_by_holder[v.holder_id][pk][1].append(
            NpsValuationPoint(id=v.id, as_of_date=v.as_of_date, value=Decimal(str(v.value)))
        )

    loans = (
        await db.execute(
            select(Loan).where(Loan.holder_id.in_(scoped_holder_ids), Loan.is_closed.is_(False))
        )
    ).scalars().all()
    loan_ids = [ln.id for ln in loans] or [-1]
    rate_changes = (await db.execute(select(LoanRateChange).where(LoanRateChange.loan_id.in_(loan_ids)))).scalars().all()
    prepays = (await db.execute(select(LoanPrepayment).where(LoanPrepayment.loan_id.in_(loan_ids)))).scalars().all()

    nps_alloc_row = (
        await db.get(AppSetting, f"nps_allocation:u{user_id}")
        if user_id is not None
        else None
    )
    nps_alloc_val = nps_alloc_row.value_json if nps_alloc_row and isinstance(nps_alloc_row.value_json, dict) else {}
    nps_split = {
        "equity_pct": float(nps_alloc_val.get("equity_pct", 50.0)),
        "debt_pct": float(nps_alloc_val.get("debt_pct", 50.0)),
        "gold_pct": float(nps_alloc_val.get("gold_pct", 0.0)),
    }

    ins_policies = (
        await db.execute(
            select(InsurancePolicy).where(
                InsurancePolicy.user_id == user_id,
                InsurancePolicy.status == "ACTIVE",
            )
        )
    ).scalars().all() if user_id is not None else []
    monthly_ins_burn = sum(
        (
            annualize_premium(
                Decimal(str(p.premium_amount or 0)),
                p.premium_frequency,
                p.start_date,
                p.expiry_date,
            )
            for p in ins_policies
        ),
        Decimal("0"),
    ) / Decimal("12")

    if len(all_tx) >= 20:
        scache: dict[tuple[type, int], SimpleNamespace] = {}
        return await run_cpu_task(
            _compute_dashboard_summary_sync,
            as_of=as_of,
            holder_id=holder_id,
            holders=snap_orm_list(list(holders), scache),
            all_tx=snap_orm_tuples(list(all_tx), scache),
            holder_buckets=dict(holder_buckets),
            price_map=price_map,
            ibja_series=ibja_series,
            target_alloc=target_alloc,
            nps_split=nps_split,
            monthly_insurance_burn=monthly_ins_burn,
            bank_accounts=snap_orm_list(list(bank_accounts), scache),
            manual_balances=snap_orm_list(list(manual_balances), scache),
            latest_bank_bal=latest_bank_bal,
            fds=snap_orm_list(list(fds), scache),
            ppfs=snap_orm_list(list(ppfs), scache),
            ppf_entries=snap_orm_list(list(ppf_entries), scache),
            ppf_bal_by_acct=ppf_bal_by_acct,
            nps_contribs=snap_orm_list(list(nps_contribs), scache),
            nps_vals=snap_orm_list(list(nps_vals), scache),
            nps_simple_by_holder=nps_simple_by_holder,
            loans=snap_orm_list(list(loans), scache),
            rate_changes=snap_orm_list(list(rate_changes), scache),
            prepays=snap_orm_list(list(prepays), scache),
            liquid_only=liquid_only,
            timeframe=timeframe,
        )

    return await asyncio.to_thread(
        _compute_dashboard_summary_sync,
        as_of=as_of,
        holder_id=holder_id,
        holders=holders,
        all_tx=all_tx,
        holder_buckets=holder_buckets,
        price_map=price_map,
        ibja_series=ibja_series,
        target_alloc=target_alloc,
        nps_split=nps_split,
        monthly_insurance_burn=monthly_ins_burn,
        bank_accounts=bank_accounts,
        manual_balances=manual_balances,
        latest_bank_bal=latest_bank_bal,
        fds=fds,
        ppfs=ppfs,
        ppf_entries=ppf_entries,
        ppf_bal_by_acct=ppf_bal_by_acct,
        nps_contribs=nps_contribs,
        nps_vals=nps_vals,
        nps_simple_by_holder=nps_simple_by_holder,
        loans=loans,
        rate_changes=rate_changes,
        prepays=prepays,
        liquid_only=liquid_only,
        timeframe=timeframe,
    )


def _compute_dashboard_summary_sync(
    *,
    as_of: date,
    holder_id: int | None,
    holders: list[Holder],
    all_tx: list[Any],
    holder_buckets: dict[int, dict[tuple[int, str], tuple[Asset, list[LedgerTx]]]],
    price_map: dict[int, PriceSeries],
    ibja_series: PriceSeries,
    target_alloc: dict[str, Any],
    nps_split: dict[str, float],
    monthly_insurance_burn: Decimal,
    bank_accounts: list[BankAccount],
    manual_balances: list[ManualBalance],
    latest_bank_bal: dict[int, Decimal],
    fds: list[FixedDeposit],
    ppfs: list[PpfEpfAccount],
    ppf_entries: list[PpfEpfLedger],
    ppf_bal_by_acct: dict[int, Decimal],
    nps_contribs: list[NpsContribution],
    nps_vals: list[NpsValuation],
    nps_simple_by_holder: dict[int, dict[str, tuple[list[NpsFlowItem], list[NpsValuationPoint]]]],
    loans: list[Loan],
    rate_changes: list[LoanRateChange],
    prepays: list[LoanPrepayment],
    liquid_only: bool,
    timeframe: str,
) -> dict[str, Any]:
    family_rows: list[dict[str, Any]] = []
    tot_invested = Decimal("0")
    tot_current = Decimal("0")
    tot_assets = Decimal("0")
    tot_liabilities = Decimal("0")
    tot_realized = Decimal("0")
    tot_equity_val = Decimal("0")
    tot_debt_val = Decimal("0")
    tot_gold_val = Decimal("0")
    tot_cash_val = Decimal("0")
    cat_mf = Decimal("0")
    cat_equity = Decimal("0")
    cat_gold = Decimal("0")
    cat_nps = Decimal("0")
    cat_fd = Decimal("0")
    cat_ppf = Decimal("0")
    cat_bank = Decimal("0")
    cat_loans = Decimal("0")
    tot_liquid_cash = Decimal("0")
    tot_liquid_debt = Decimal("0")
    tot_monthly_emi = Decimal("0")
    amc_mf_values: dict[str, Decimal] = defaultdict(Decimal)
    regular_plan_funds: dict[int, dict[str, Any]] = {}
    all_portfolio_flows: list[CashFlow] = []
    cur_portfolio_flows: list[CashFlow] = []
    folio_fifo_cache: dict[tuple[int, int, str], Any] = {}

    for h in holders:
        h_invested = Decimal("0")
        h_current = Decimal("0")
        h_realized = Decimal("0")
        h_eq = Decimal("0")
        h_debt = Decimal("0")
        h_gold = Decimal("0")
        h_cash = Decimal("0")
        h_bank = Decimal("0")
        h_fd = Decimal("0")
        h_ppf = Decimal("0")
        h_all_flows: list[CashFlow] = []
        h_cur_flows: list[CashFlow] = []

        for (_aid, _folio), (asset, txs) in holder_buckets[h.id].items():
            fifo = run_fifo(txs, as_of_date=as_of, ltcg_months=12)
            folio_fifo_cache[(h.id, _aid, _folio)] = fifo
            h_all_flows.extend(fifo.cash_flows)
            h_realized += sum((r.gain for r in fifo.realized_lots), Decimal("0"))
            units = fifo.total_units
            if units > Decimal("1e-5"):
                _, px = _get_asset_price_locf(asset, as_of, price_map, ibja_series)
                if asset.asset_class == "PHYSICAL_GOLD":
                    purity_k = int((asset.metadata_json or {}).get("purity_karat", 22))
                    px = px * (Decimal(str(purity_k)) / Decimal("24"))
                mkt = units * px
                h_invested += fifo.total_cost_basis
                h_current += mkt

                for lot in fifo.open_lots:
                    if lot.cost_basis > 0:
                        h_cur_flows.append(CashFlow(date=lot.purchase_date, amount=-float(lot.cost_basis)))

                if asset.asset_class in {"GOLD_ETF", "SGB", "PHYSICAL_GOLD"}:
                    h_gold += mkt
                    cat_gold += mkt
                elif asset.asset_class == "EQUITY":
                    h_eq += mkt
                    cat_equity += mkt
                elif asset.asset_class == "NPS":
                    cat_nps += mkt
                    h_eq += mkt * (Decimal(str(asset.equity_pct)) / Decimal("100"))
                    h_debt += mkt * (Decimal(str(asset.debt_pct)) / Decimal("100"))
                    h_gold += mkt * (Decimal(str(asset.gold_pct)) / Decimal("100"))
                else:
                    cat_mf += mkt
                    h_eq += mkt * (Decimal(str(asset.equity_pct)) / Decimal("100"))
                    mf_debt = mkt * (Decimal(str(asset.debt_pct)) / Decimal("100"))
                    h_debt += mf_debt
                    h_gold += mkt * (Decimal(str(asset.gold_pct)) / Decimal("100"))
                    is_elss_mf = bool((asset.metadata_json or {}).get("is_elss") or "elss" in asset.name.lower() or "tax saver" in asset.name.lower())
                    if not is_elss_mf:
                        tot_liquid_debt += mf_debt
                    amc_name = (asset.amc_or_issuer or asset.name.split()[0] or "Other").strip()
                    amc_mf_values[amc_name] += mkt
                    if "regular" in asset.name.lower():
                        entry = regular_plan_funds.setdefault(
                            asset.id,
                            {"asset_id": asset.id, "name": asset.name, "value": Decimal("0")},
                        )
                        entry["value"] += mkt

        # Bank savings
        for ba in bank_accounts:
            if ba.holder_id == h.id and (not liquid_only or ba.is_liquid):
                bal = latest_bank_bal.get(ba.id, Decimal("0"))
                h_bank += bal
                h_cash += bal
                if ba.is_liquid:
                    tot_liquid_cash += bal
                h_current += bal
                h_invested += bal
                cat_bank += bal

        # FDs (exclude TAX_SAVER 5Y lock-in from liquid emergency cushion)
        for fd in fds:
            if fd.holder_id == h.id and not fd.is_closed:
                val = evaluate_fd(
                    fd.principal, fd.interest_rate, fd.start_date, fd.maturity_date, as_of,
                    compounding_freq=fd.compounding_freq, payout_type=fd.payout_type,
                    fd_type=fd.fd_type, monthly_installment=fd.monthly_installment,
                    periodic_payout=fd.periodic_payout,
                )
                h_cash += val.current_value
                if fd.fd_type.upper() != "TAX_SAVER":
                    tot_liquid_cash += val.current_value
                h_fd += val.current_value
                h_current += val.current_value
                h_invested += val.principal
                cat_fd += val.current_value

        # PPF / EPF (excluded in liquid_only mode)
        if not liquid_only:
            for pa in ppfs:
                if pa.holder_id == h.id:
                    bal = ppf_bal_by_acct.get(pa.id, Decimal("0"))
                    h_debt += bal
                    h_ppf += bal
                    h_current += bal
                    h_invested += bal
                    cat_ppf += bal

        # Simple Manual-Snapshot + XIRR NPS (excluded in liquid_only mode)
        if not liquid_only:
            nps_eq_w = Decimal(str(nps_split.get("equity_pct", 50.0))) / Decimal("100")
            nps_debt_w = Decimal(str(nps_split.get("debt_pct", 50.0))) / Decimal("100")
            nps_gold_w = Decimal(str(nps_split.get("gold_pct", 0.0))) / Decimal("100")
            for flows_list, vals_list in nps_simple_by_holder.get(h.id, {}).values():
                nps_res = evaluate_nps_simple(flows_list, vals_list, as_of)
                h_current += nps_res.projected_value
                h_invested += nps_res.invested
                cat_nps += nps_res.projected_value
                h_eq += nps_res.projected_value * nps_eq_w
                h_debt += nps_res.projected_value * nps_debt_w
                h_gold += nps_res.projected_value * nps_gold_w
                for fl in flows_list:
                    h_all_flows.append(CashFlow(date=fl.date, amount=-float(fl.amount)))
                    h_cur_flows.append(CashFlow(date=fl.date, amount=-float(fl.amount)))

        # Loans
        h_liab = Decimal("0")
        if not liquid_only:
            for ln in loans:
                if ln.holder_id == h.id:
                    rc = [(r.effective_date, r.interest_rate) for r in rate_changes if r.loan_id == ln.id]
                    pp = [(p.date, p.amount, p.mode) for p in prepays if p.loan_id == ln.id]
                    sim = simulate_loan(
                        ln.principal,
                        ln.interest_rate,
                        ln.start_date,
                        ln.tenure_months,
                        as_of,
                        rc,
                        pp,
                        emi_day=ln.emi_day,
                        first_emi_date=ln.first_emi_date,
                        custom_emi=ln.emi_amount,
                        rate_reset_mode=ln.rate_reset_mode,
                    )
                    h_liab += sim.outstanding_on_eval_date
                    if sim.outstanding_on_eval_date > 0 and sim.schedule:
                        cur_emi = next((row.emi for row in reversed(sim.schedule) if row.date <= as_of), sim.schedule[0].emi)
                        tot_monthly_emi += cur_emi
        cat_loans += h_liab

        all_portfolio_flows.extend(h_all_flows)
        cur_portfolio_flows.extend(h_cur_flows)

        # Market-linked value for XIRR (excludes manual cash/FD/PPF without date flows)
        h_mkt_only = h_current - h_cash - h_ppf
        if h_mkt_only > 0:
            h_all_flows.append(CashFlow(date=as_of, amount=float(h_mkt_only)))
            h_cur_flows.append(CashFlow(date=as_of, amount=float(h_mkt_only)))

        h_cur_xirr = calculate_xirr(h_cur_flows)
        h_all_xirr = calculate_xirr(h_all_flows)
        h_unrealized = h_current - h_invested
        denom = h_current if h_current > 0 else Decimal("1")

        family_rows.append({
            "holder_id": h.id,
            "name": h.name,
            "pan": h.pan,
            "invested": float(round(h_invested, 2)),
            "unrealized_gain": float(round(h_unrealized, 2)),
            "current_value": float(round(h_current, 2)),
            "bank_balance": float(round(h_bank, 2)),
            "fd_ppf": float(round(h_fd + h_ppf, 2)),
            "liabilities": float(round(h_liab, 2)),
            "net_worth": float(round(h_current - h_liab, 2)),
            "current_xirr_pct": round(h_cur_xirr * 100, 2) if h_cur_xirr is not None else None,
            "all_time_xirr_pct": round(h_all_xirr * 100, 2) if h_all_xirr is not None else None,
            "all_time_return": float(round(h_unrealized + h_realized, 2)),
            "equity_pct": float(round((h_eq / denom) * 100, 1)),
            "debt_pct": float(round((h_debt / denom) * 100, 1)),
            "gold_pct": float(round((h_gold / denom) * 100, 1)),
        })

        tot_invested += h_invested
        tot_current += h_current
        tot_assets += h_current
        tot_liabilities += h_liab
        tot_realized += h_realized
        tot_equity_val += h_eq
        tot_debt_val += h_debt
        tot_gold_val += h_gold
        tot_cash_val += h_cash

    raw_all_portfolio_flows = list(all_portfolio_flows)
    mkt_for_xirr = tot_current - tot_cash_val - cat_ppf
    if mkt_for_xirr > 0:
        all_portfolio_flows.append(CashFlow(date=as_of, amount=float(mkt_for_xirr)))
        cur_portfolio_flows.append(CashFlow(date=as_of, amount=float(mkt_for_xirr)))

    cons_cur_xirr = calculate_xirr(cur_portfolio_flows)
    cons_all_xirr = calculate_xirr(all_portfolio_flows)

    # 1-Day (previous trading day) change for Total Net Worth, Current Value, and Portfolio XIRR
    prev_cal_dt = as_of - timedelta(days=1)
    dash_pairs = [
        (asset, folio_fifo_cache.get((h.id, _aid, _folio)))
        for h in holders
        for (_aid, _folio), (asset, _txs) in holder_buckets[h.id].items()
    ]
    mkt_1d_delta, prev_mkt_dates = _compute_bucket_1d_delta(dash_pairs, price_map, ibja_series, as_of)
    active_pt_dates = [
        dt for dt, _ in (
            _get_asset_price_locf(asset, as_of, price_map, ibja_series)
            for asset, fifo in dash_pairs
            if fifo and fifo.total_units > Decimal("1e-5")
        )
        if dt is not None
    ]
    max_mkt_date = max(active_pt_dates) if active_pt_dates else None
    active_mkt_cutoff = (max_mkt_date - timedelta(days=7)) if max_mkt_date else None

    fd_1d_delta = Decimal("0")
    for fd in fds:
        if fd.holder_id in {h.id for h in holders} and not fd.is_closed and fd.start_date <= prev_cal_dt:
            val_now = evaluate_fd(
                fd.principal, fd.interest_rate, fd.start_date, fd.maturity_date, as_of,
                compounding_freq=fd.compounding_freq, payout_type=fd.payout_type,
                fd_type=fd.fd_type, monthly_installment=fd.monthly_installment,
                periodic_payout=fd.periodic_payout,
            )
            val_prev = evaluate_fd(
                fd.principal, fd.interest_rate, fd.start_date, fd.maturity_date, prev_cal_dt,
                compounding_freq=fd.compounding_freq, payout_type=fd.payout_type,
                fd_type=fd.fd_type, monthly_installment=fd.monthly_installment,
                periodic_payout=fd.periodic_payout,
            )
            fd_1d_delta += val_now.current_value - val_prev.current_value

    nps_1d_delta = Decimal("0")
    if not liquid_only:
        for h in holders:
            for flows_list, vals_list in nps_simple_by_holder.get(h.id, {}).values():
                has_prev_flow = any(fl.date <= prev_cal_dt for fl in flows_list) or any(v.as_of_date <= prev_cal_dt for v in vals_list)
                if has_prev_flow:
                    now_nps = evaluate_nps_simple(flows_list, vals_list, as_of)
                    prev_nps = evaluate_nps_simple(
                        [fl for fl in flows_list if fl.date <= prev_cal_dt],
                        [v for v in vals_list if v.as_of_date <= prev_cal_dt],
                        prev_cal_dt,
                    )
                    nps_1d_delta += now_nps.projected_value - prev_nps.projected_value

    cur_1d_change = mkt_1d_delta + fd_1d_delta + nps_1d_delta
    nw_1d_change = cur_1d_change
    prev_cur_base = tot_current - cur_1d_change
    tot_nw_now = tot_assets - tot_liabilities
    prev_nw_base = tot_nw_now - nw_1d_change
    cur_1d_change_pct = (
        float(round((cur_1d_change / prev_cur_base) * Decimal("100"), 2))
        if prev_cur_base > 0
        else None
    )
    nw_1d_change_pct = (
        float(round((nw_1d_change / prev_nw_base) * Decimal("100"), 2))
        if prev_nw_base > 0
        else None
    )

    # Previous trading day Portfolio XIRR (Current & All-Time)
    prev_xirr_date = max(prev_mkt_dates) if prev_mkt_dates else prev_cal_dt
    prev_all_flows: list[CashFlow] = []
    prev_cur_flows: list[CashFlow] = []
    prev_mkt_for_xirr = Decimal("0")
    for h in holders:
        for (_aid, _folio), (asset, txs) in holder_buckets[h.id].items():
            txs_prev = [t for t in txs if t.date <= prev_xirr_date]
            if not txs_prev:
                continue
            if len(txs_prev) == len(txs):
                fifo_prev = folio_fifo_cache[(h.id, _aid, _folio)]
            else:
                fifo_prev = run_fifo(txs_prev, as_of_date=prev_xirr_date, ltcg_months=12)
            prev_all_flows.extend(fifo_prev.cash_flows)
            for lot in fifo_prev.open_lots:
                if lot.cost_basis > 0:
                    prev_cur_flows.append(CashFlow(date=lot.purchase_date, amount=-float(lot.cost_basis)))
            if fifo_prev.total_units > Decimal("1e-5"):
                pt_dt, pt_px = _get_asset_price_locf(asset, as_of, price_map, ibja_series)
                if pt_dt is not None and active_mkt_cutoff is not None and pt_dt >= active_mkt_cutoff:
                    p_dt, p_px = _get_asset_price_locf(asset, pt_dt - timedelta(days=1), price_map, ibja_series)
                    use_px = p_px if p_dt is not None else pt_px
                else:
                    _, use_px = _get_asset_price_locf(asset, prev_xirr_date, price_map, ibja_series)
                if asset.asset_class == "PHYSICAL_GOLD":
                    purity_k = int((asset.metadata_json or {}).get("purity_karat", 22))
                    use_px = use_px * (Decimal(str(purity_k)) / Decimal("24"))
                prev_mkt_for_xirr += fifo_prev.total_units * use_px
        if not liquid_only:
            for flows_list, vals_list in nps_simple_by_holder.get(h.id, {}).values():
                nps_p_flows = [fl for fl in flows_list if fl.date <= prev_xirr_date]
                nps_p_vals = [v for v in vals_list if v.as_of_date <= prev_xirr_date]
                if nps_p_flows or nps_p_vals:
                    nps_res_prev = evaluate_nps_simple(nps_p_flows, nps_p_vals, prev_xirr_date)
                    prev_mkt_for_xirr += nps_res_prev.projected_value
                    for fl in nps_p_flows:
                        prev_all_flows.append(CashFlow(date=fl.date, amount=-float(fl.amount)))
                        prev_cur_flows.append(CashFlow(date=fl.date, amount=-float(fl.amount)))

    if prev_mkt_for_xirr > 0:
        prev_all_flows.append(CashFlow(date=prev_xirr_date, amount=float(prev_mkt_for_xirr)))
        prev_cur_flows.append(CashFlow(date=prev_xirr_date, amount=float(prev_mkt_for_xirr)))
    prev_cur_xirr = calculate_xirr(prev_cur_flows)
    prev_all_xirr = calculate_xirr(prev_all_flows)
    cur_xirr_1d_change_pct = (
        round((cons_cur_xirr - prev_cur_xirr) * 100, 2)
        if (cons_cur_xirr is not None and prev_cur_xirr is not None)
        else None
    )
    all_xirr_1d_change_pct = (
        round((cons_all_xirr - prev_all_xirr) * 100, 2)
        if (cons_all_xirr is not None and prev_all_xirr is not None)
        else None
    )

    # Rebalancing suggestions (Cash-Flow & Tax-Aware)
    total_alloc_base = tot_equity_val + tot_debt_val + tot_gold_val + tot_cash_val
    buckets_alloc = [
        ("Equity", tot_equity_val, Decimal(str(target_alloc.get("equity_pct", 60)))),
        ("Debt", tot_debt_val, Decimal(str(target_alloc.get("debt_pct", 25)))),
        ("Gold", tot_gold_val, Decimal(str(target_alloc.get("gold_pct", 10)))),
        ("Cash", tot_cash_val, Decimal(str(target_alloc.get("cash_pct", 5)))),
    ]
    raw_deltas = [
        (label, cur_v, tgt_pct, total_alloc_base * (tgt_pct / Decimal("100")) - cur_v)
        for label, cur_v, tgt_pct in buckets_alloc
    ]
    total_underweight = sum((max(Decimal("0"), d) for _, _, _, d in raw_deltas), Decimal("0"))
    rebalance = []
    for label, cur_v, tgt_pct, delta in raw_deltas:
        cur_pct = (cur_v / total_alloc_base * 100) if total_alloc_base > 0 else Decimal("0")
        tgt_val = total_alloc_base * (tgt_pct / Decimal("100"))
        sip_routing = (
            float(round((max(Decimal("0"), delta) / total_underweight) * 100, 1))
            if total_underweight > 0 and delta > 0
            else 0.0
        )
        rebalance.append({
            "bucket": label,
            "current_value": float(round(cur_v, 2)),
            "current_pct": float(round(cur_pct, 2)),
            "target_pct": float(tgt_pct),
            "target_value": float(round(tgt_val, 2)),
            "delta_inr": float(round(delta, 2)),
            "sip_routing_pct": sip_routing,
        })

    # Historical Net Worth Timeline (unified across market assets + FD/PPF/Savings - Loans)
    timeline: list[dict[str, Any]] = []
    holder_id_set = {h.id for h in holders}
    cand_dates = [tx.date for tx, _ in all_tx if holder_id is None or tx.holder_id == holder_id]
    cand_dates.extend(mb.as_of_date for mb in manual_balances)
    cand_dates.extend(fd.start_date for fd in fds if fd.holder_id in holder_id_set)
    cand_dates.extend(pe.date for pe in ppf_entries)
    cand_dates.extend(nc.date for nc in nps_contribs if nc.holder_id in holder_id_set)
    cand_dates.extend(nv.as_of_date for nv in nps_vals if nv.holder_id in holder_id_set)
    cand_dates.extend(ln.start_date for ln in loans if ln.holder_id in holder_id_set)

    win_start_mkt: Decimal | None = None
    if cand_dates:
        earliest = min(cand_dates)
        if timeframe == "1M":
            earliest = max(earliest, as_of - relativedelta(months=1))
        elif timeframe == "6M":
            earliest = max(earliest, as_of - relativedelta(months=6))
        elif timeframe == "1Y":
            earliest = max(earliest, as_of - relativedelta(years=1))
        elif timeframe == "3Y":
            earliest = max(earliest, as_of - relativedelta(years=3))
        elif timeframe == "5Y":
            earliest = max(earliest, as_of - relativedelta(years=5))

        step_days = 7 if (as_of - earliest).days <= 400 else 30
        sample_dts: list[date] = []
        d_cur = earliest
        while d_cur < as_of:
            sample_dts.append(d_cur)
            d_cur += timedelta(days=step_days)
        sample_dts.append(as_of)

        # Precompute single-pass FIFO timelines and pre-grouped lookup tables once
        bucket_timelines: dict[int, list[tuple[Asset, dict[date, tuple[Decimal, Decimal]]]]] = {}
        for h in holders:
            bucket_timelines[h.id] = [
                (asset, compute_fifo_timeline(txs, sample_dts))
                for (_aid, _folio), (asset, txs) in holder_buckets[h.id].items()
            ]
        banks_by_holder: dict[int, list[BankAccount]] = defaultdict(list)
        for ba in bank_accounts:
            if not liquid_only or ba.is_liquid:
                banks_by_holder[ba.holder_id].append(ba)
        mb_by_acct: dict[int, list[tuple[date, Decimal]]] = defaultdict(list)
        for mb in manual_balances:
            mb_by_acct[mb.account_id].append((mb.as_of_date, Decimal(str(mb.balance))))
        fds_by_holder: dict[int, list[FixedDeposit]] = defaultdict(list)
        for fd in fds:
            if not fd.is_closed:
                fds_by_holder[fd.holder_id].append(fd)
        ppfs_by_holder: dict[int, list[PpfEpfAccount]] = defaultdict(list)
        for pa in ppfs:
            ppfs_by_holder[pa.holder_id].append(pa)
        ppf_by_acct: dict[int, list[tuple[date, Decimal]]] = defaultdict(list)
        for e in ppf_entries:
            amt = Decimal(str(e.amount))
            ppf_by_acct[e.account_id].append((e.date, -amt if e.entry_type.upper() == "WITHDRAWAL" else amt))
        loans_by_holder: dict[int, list[Loan]] = defaultdict(list)
        for ln in loans:
            loans_by_holder[ln.holder_id].append(ln)
        rc_by_loan: dict[int, list[tuple[date, Any]]] = defaultdict(list)
        for r in rate_changes:
            rc_by_loan[r.loan_id].append((r.effective_date, r.interest_rate))
        pp_by_loan: dict[int, list[tuple[date, Any, str]]] = defaultdict(list)
        for p in prepays:
            pp_by_loan[p.loan_id].append((p.date, p.amount, p.mode))

        for idx_dt, dt in enumerate(sample_dts):
            eq_mf = Decimal("0")
            debt_mf = Decimal("0")
            nps_v = Decimal("0")
            gold_v = Decimal("0")
            bank_cash_v = Decimal("0")
            fd_ppf_v = Decimal("0")
            liab_v = Decimal("0")
            inv_v = Decimal("0")
            for h in holders:
                for asset, tl in bucket_timelines[h.id]:
                    units_dt, cost_dt = tl[dt]
                    if units_dt <= Decimal("1e-5"):
                        continue
                    _, px = _get_asset_price_locf(asset, dt, price_map, ibja_series)
                    if asset.asset_class == "PHYSICAL_GOLD":
                        purity_k = int((asset.metadata_json or {}).get("purity_karat", 22))
                        px = px * (Decimal(str(purity_k)) / Decimal("24"))
                    mkt = units_dt * px
                    inv_v += cost_dt
                    if asset.asset_class in {"GOLD_ETF", "SGB", "PHYSICAL_GOLD"}:
                        gold_v += mkt
                    elif asset.asset_class == "NPS":
                        nps_v += mkt
                    elif asset.asset_class == "EQUITY":
                        eq_mf += mkt
                    else:
                        eq_mf += mkt * (Decimal(str(asset.equity_pct)) / Decimal("100"))
                        debt_mf += mkt * (Decimal(str(asset.debt_pct)) / Decimal("100"))
                        gold_v += mkt * (Decimal(str(asset.gold_pct)) / Decimal("100"))

                # Bank balances <= dt
                for ba in banks_by_holder.get(h.id, ()):
                    for mb_dt, bal in mb_by_acct.get(ba.id, ()):
                        if mb_dt <= dt:
                            bank_cash_v += bal
                            inv_v += bal
                            break

                # FDs on dt
                for fd in fds_by_holder.get(h.id, ()):
                    if fd.start_date <= dt:
                        val = evaluate_fd(
                            fd.principal, fd.interest_rate, fd.start_date, fd.maturity_date, dt,
                            compounding_freq=fd.compounding_freq, payout_type=fd.payout_type,
                            fd_type=fd.fd_type, monthly_installment=fd.monthly_installment,
                            periodic_payout=fd.periodic_payout,
                        )
                        fd_ppf_v += val.current_value
                        inv_v += val.principal

                # PPF / EPF on dt
                if not liquid_only:
                    for pa in ppfs_by_holder.get(h.id, ()):
                        for pe_dt, signed_amt in ppf_by_acct.get(pa.id, ()):
                            if pe_dt <= dt:
                                fd_ppf_v += signed_amt
                                inv_v += signed_amt

                    # Simple Manual NPS on dt
                    for flows_list, vals_list in nps_simple_by_holder.get(h.id, {}).values():
                        nps_dt = evaluate_nps_simple(flows_list, vals_list, dt)
                        nps_v += nps_dt.projected_value
                        inv_v += nps_dt.invested

                # Loans on dt
                if not liquid_only:
                    for ln in loans_by_holder.get(h.id, ()):
                        if ln.start_date <= dt:
                            sim = simulate_loan(
                                ln.principal,
                                ln.interest_rate,
                                ln.start_date,
                                ln.tenure_months,
                                dt,
                                rc_by_loan.get(ln.id, []),
                                pp_by_loan.get(ln.id, []),
                                emi_day=ln.emi_day,
                                first_emi_date=ln.first_emi_date,
                                custom_emi=ln.emi_amount,
                                rate_reset_mode=ln.rate_reset_mode,
                            )
                            liab_v += sim.outstanding_on_eval_date

            if idx_dt == 0:
                win_start_mkt = eq_mf + debt_mf + nps_v + gold_v
            fixed_cash_v = bank_cash_v + fd_ppf_v
            total_nw = eq_mf + debt_mf + nps_v + gold_v + fixed_cash_v - liab_v
            timeline.append({
                "date": dt.isoformat(),
                "equity": float(round(eq_mf, 2)),
                "debt": float(round(debt_mf + fixed_cash_v, 2)),
                "bank_cash": float(round(bank_cash_v, 2)),
                "fd_ppf": float(round(fd_ppf_v + debt_mf, 2)),
                "nps": float(round(nps_v, 2)),
                "gold": float(round(gold_v, 2)),
                "liabilities": float(round(liab_v, 2)),
                "invested": float(round(inv_v, 2)),
                "net_worth": float(round(total_nw, 2)),
            })

    timeline_stats: dict[str, Any] = {
        "timeframe": timeframe,
        "start_date": timeline[0]["date"] if timeline else None,
        "end_date": timeline[-1]["date"] if timeline else None,
        "start_net_worth": timeline[0]["net_worth"] if timeline else 0.0,
        "end_net_worth": timeline[-1]["net_worth"] if timeline else 0.0,
        "net_worth_change": round(timeline[-1]["net_worth"] - timeline[0]["net_worth"], 2) if timeline else 0.0,
        "net_worth_change_pct": (
            round(((timeline[-1]["net_worth"] - timeline[0]["net_worth"]) / timeline[0]["net_worth"]) * 100, 2)
            if (timeline and timeline[0]["net_worth"] > 0)
            else None
        ),
        "window_xirr_pct": round(cons_all_xirr * 100, 2) if cons_all_xirr is not None else None,
        "days": (
            (date.fromisoformat(timeline[-1]["date"]) - date.fromisoformat(timeline[0]["date"])).days
            if len(timeline) >= 2
            else 0
        ),
    }
    if timeline and timeframe != "ALL":
        w_start_dt = date.fromisoformat(timeline[0]["date"])
        w_flows = [CashFlow(date=w_start_dt, amount=-float(win_start_mkt))] if (win_start_mkt and win_start_mkt > 0) else []
        for cf in raw_all_portfolio_flows:
            if w_start_dt < cf.date <= as_of:
                w_flows.append(cf)
        if mkt_for_xirr > 0:
            w_flows.append(CashFlow(date=as_of, amount=float(mkt_for_xirr)))
        w_xirr = calculate_xirr(w_flows)
        timeline_stats["window_xirr_pct"] = round(w_xirr * 100, 2) if w_xirr is not None else None

    monthly_exp = Decimal(str(target_alloc.get("monthly_expenses", 100000)))
    effective_monthly_burn = monthly_exp + tot_monthly_emi + monthly_insurance_burn
    liquid_cushion = tot_liquid_cash + tot_liquid_debt
    runway = float(round(liquid_cushion / effective_monthly_burn, 1)) if effective_monthly_burn > 0 else 0.0

    # Financial Independence (FI) Readiness (3.5% Safe Withdrawal Rate)
    swr = Decimal("0.035")
    annual_burn = effective_monthly_burn * Decimal("12")
    fi_target = (annual_burn / swr) if annual_burn > 0 else Decimal("0")
    investable_net_worth = max(Decimal("0"), (tot_assets - tot_liabilities))
    fi_progress_pct = float(round(min(Decimal("100"), (investable_net_worth / fi_target) * 100), 1)) if fi_target > 0 else 0.0

    # Concentration & Regular-Plan Leakage Risk Audit
    amc_concentration = []
    if cat_mf > 0:
        for amc, val in sorted(amc_mf_values.items(), key=lambda x: -x[1]):
            share = float(round((val / cat_mf) * 100, 1))
            if share >= 25.0:
                amc_concentration.append({"amc": amc, "value": float(round(val, 2)), "share_pct": share})
    reg_funds_list = [
        {
            "asset_id": item["asset_id"],
            "name": item["name"],
            "value": float(round(item["value"], 2)),
            "est_annual_drag_inr": float(round(item["value"] * Decimal("0.0085"), 2)),
        }
        for item in sorted(regular_plan_funds.values(), key=lambda x: -x["value"])
    ]
    total_regular_drag = round(sum(f["est_annual_drag_inr"] for f in reg_funds_list), 2)

    assets_denom = tot_assets if tot_assets > 0 else Decimal("1")
    category_breakdown = [
        {"key": "MF", "label": "Mutual Funds", "value": float(round(cat_mf, 2)), "pct": float(round((cat_mf / assets_denom) * 100, 1)), "href": "/mutual-funds", "is_liability": False},
        {"key": "GOLD", "label": "Gold & SGB", "value": float(round(cat_gold, 2)), "pct": float(round((cat_gold / assets_denom) * 100, 1)), "href": "/gold", "is_liability": False},
        {"key": "EQUITY", "label": "Direct Equities", "value": float(round(cat_equity, 2)), "pct": float(round((cat_equity / assets_denom) * 100, 1)), "href": "/mutual-funds", "is_liability": False},
        {"key": "FD", "label": "Fixed Deposits & RD", "value": float(round(cat_fd, 2)), "pct": float(round((cat_fd / assets_denom) * 100, 1)), "href": "/fixed-deposits", "is_liability": False},
        {"key": "BANK", "label": "Bank Accounts", "value": float(round(cat_bank, 2)), "pct": float(round((cat_bank / assets_denom) * 100, 1)), "href": "/bank-accounts", "is_liability": False},
        {"key": "PPF", "label": "PPF / EPF / VPF", "value": float(round(cat_ppf, 2)), "pct": float(round((cat_ppf / assets_denom) * 100, 1)), "href": "/fixed-deposits", "is_liability": False},
        {"key": "NPS", "label": "NPS Tier 1 & 2", "value": float(round(cat_nps, 2)), "pct": float(round((cat_nps / assets_denom) * 100, 1)), "href": "/nps", "is_liability": False},
        {"key": "LOANS", "label": "Loans & Liabilities", "value": float(round(cat_loans, 2)), "pct": float(round((cat_loans / assets_denom) * 100, 1)), "href": "/loans", "is_liability": True},
    ]

    return {
        "kpis": {
            "total_net_worth": float(round(tot_assets - tot_liabilities, 2)),
            "net_worth_1d_change": float(round(nw_1d_change, 2)),
            "net_worth_1d_change_pct": nw_1d_change_pct,
            "total_assets": float(round(tot_assets, 2)),
            "total_liabilities": float(round(tot_liabilities, 2)),
            "invested_value": float(round(tot_invested, 2)),
            "current_value": float(round(tot_current, 2)),
            "current_value_1d_change": float(round(cur_1d_change, 2)),
            "current_value_1d_change_pct": cur_1d_change_pct,
            "unrealized_gain": float(round(tot_current - tot_invested, 2)),
            "current_xirr_pct": round(cons_cur_xirr * 100, 2) if cons_cur_xirr is not None else None,
            "current_xirr_1d_change_pct": cur_xirr_1d_change_pct,
            "all_time_xirr_pct": round(cons_all_xirr * 100, 2) if cons_all_xirr is not None else None,
            "all_time_xirr_1d_change_pct": all_xirr_1d_change_pct,
            "all_time_absolute_return": float(round((tot_current - tot_invested) + tot_realized, 2)),
            "emergency_fund_runway_months": runway,
            "liquid_cushion": float(round(liquid_cushion, 2)),
            "effective_monthly_burn": float(round(effective_monthly_burn, 2)),
            "monthly_living_expenses": float(round(monthly_exp, 2)),
            "monthly_loan_emi": float(round(tot_monthly_emi, 2)),
            "monthly_insurance_burn": float(round(monthly_insurance_burn, 2)),
        },
        "fi_readiness": {
            "swr_pct": 3.5,
            "annual_burn": float(round(annual_burn, 2)),
            "fi_target_corpus": float(round(fi_target, 2)),
            "current_net_worth": float(round(investable_net_worth, 2)),
            "fi_progress_pct": fi_progress_pct,
        },
        "risk_audit": {
            "amc_concentration": amc_concentration,
            "regular_plan_funds": reg_funds_list,
            "regular_plan_annual_drag_inr": total_regular_drag,
        },
        "family_summary": family_rows,
        "allocation": rebalance,
        "category_breakdown": category_breakdown,
        "timeline": timeline,
        "timeline_stats": timeline_stats,
    }
