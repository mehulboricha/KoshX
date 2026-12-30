from __future__ import annotations

import asyncio
from collections import defaultdict
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any

from dateutil.relativedelta import relativedelta
from sqlalchemy import delete, func, insert, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.engine.fifo import INFLOW_TYPES, OUTFLOW_TYPES, LedgerTx, compute_fifo_timeline, run_fifo
from app.engine.fixed_income import evaluate_fd, simulate_loan
from app.engine.nps import NpsFlowItem, NpsValuationPoint, evaluate_nps_simple
from app.engine.tax_rules import fy_bounds, list_fys_between, today_ist
from app.engine.xirr import CashFlow, calculate_xirr
from app.models import (
    AppSetting,
    Asset,
    BankAccount,
    DailyValuationCache,
    FixedDeposit,
    Holder,
    Loan,
    LoanPrepayment,
    LoanRateChange,
    ManualBalance,
    NpsContribution,
    NpsValuation,
    PpfEpfAccount,
    PpfEpfLedger,
    Transaction,
)
from app.services.cpu_pool import run_cpu_chunks, run_cpu_task
from app.services.defaults import DEFAULT_INDIA_CPI_BY_FY
from app.services.portfolio import (
    _get_asset_price_locf,
    _get_ibja_999_series,
    _load_price_series_map,
    snap_orm_list,
    snap_orm_tuples,
)


async def invalidate_valuation_cache(
    db: AsyncSession,
    from_date: date,
    holder_id: int | None = None,
    asset_id: int | None = None,
) -> int:
    stmt = delete(DailyValuationCache).where(DailyValuationCache.date >= from_date)
    if holder_id is not None:
        stmt = stmt.where(DailyValuationCache.holder_id == holder_id)
    if asset_id is not None:
        stmt = stmt.where(DailyValuationCache.asset_id == asset_id)
    res = await db.execute(stmt)
    from app.services.response_cache import invalidate_response_cache

    await invalidate_response_cache(db, global_scope=True, commit=False)
    return int(res.rowcount or 0)


def _compute_valuation_rows_sync(
    work_items: list[tuple[int, int, str, dict[str, Any] | None, dict[str, list[LedgerTx]], list[date]]],
    price_map: dict[int, list[tuple[date, Decimal]]],
    ibja_series: list[tuple[date, Decimal]],
    now_utc: datetime,
) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for hid, aid, asset_class, metadata_json, folios, target_dates in work_items:
        units_by_dt: dict[date, Decimal] = defaultdict(Decimal)
        cost_by_dt: dict[date, Decimal] = defaultdict(Decimal)
        for txs in folios.values():
            tl = compute_fifo_timeline(txs, target_dates)
            for dt, (u, c) in tl.items():
                units_by_dt[dt] += u
                cost_by_dt[dt] += c

        dummy_asset = Asset(id=aid, asset_class=asset_class, symbol_or_amfi_code="", name="")
        for dt in target_dates:
            units_sum = units_by_dt[dt]
            cost_sum = cost_by_dt[dt]
            _, px = _get_asset_price_locf(dummy_asset, dt, price_map, ibja_series)
            if asset_class == "PHYSICAL_GOLD":
                purity_k = int((metadata_json or {}).get("purity_karat", 22))
                px = px * (Decimal(str(purity_k)) / Decimal("24"))
            mkt = units_sum * px
            rows.append({
                "holder_id": hid,
                "asset_id": aid,
                "date": dt,
                "units": units_sum,
                "nav_or_price": px,
                "invested_value": cost_sum,
                "market_value": mkt,
                "unrealized_gain": mkt - cost_sum,
                "computed_at": now_utc,
            })
    return rows


async def ensure_valuation_cache(
    db: AsyncSession,
    end_date: date | None = None,
    sample_step_days: int = 7,
) -> int:
    """
    Populate daily_valuation_cache from earliest transaction date through end_date
    for any missing (holder_id, asset_id, date) points.
    """
    as_of = end_date or today_ist()

    # Fast aggregate warm-check before loading thousands of ORM Transaction/Asset/Price rows.
    pair_needed_rows = (
        await db.execute(
            select(Transaction.holder_id, Transaction.asset_id)
            .where(Transaction.date <= as_of)
            .distinct()
        )
    ).all()
    if not pair_needed_rows:
        return 0
    needed_pairs = {(hid, aid) for hid, aid in pair_needed_rows}

    pair_max_rows = (
        await db.execute(
            select(
                DailyValuationCache.holder_id,
                DailyValuationCache.asset_id,
                func.max(DailyValuationCache.date),
            ).group_by(DailyValuationCache.holder_id, DailyValuationCache.asset_id)
        )
    ).all()
    pair_max_map: dict[tuple[int, int], date] = {(hid, aid): max_dt for hid, aid, max_dt in pair_max_rows}

    if len(pair_max_map) >= len(needed_pairs) and all(
        pair_max_map.get(k) is not None and pair_max_map[k] >= as_of for k in needed_pairs
    ):
        return 0

    tx_rows = (
        await db.execute(
            select(Transaction, Asset)
            .join(Asset, Transaction.asset_id == Asset.id)
            .where(Transaction.date <= as_of)
            .order_by(Transaction.date, Transaction.id)
        )
    ).all()
    if not tx_rows:
        return 0

    earliest = tx_rows[0][0].date

    # Group by (holder_id, asset_id) -> folio -> LedgerTx
    by_holder_asset: dict[tuple[int, int], tuple[Asset, dict[str, list[LedgerTx]]]] = {}
    asset_ids: set[int] = set()
    for tx, asset in tx_rows:
        asset_ids.add(asset.id)
        ha_key = (tx.holder_id, asset.id)
        if ha_key not in by_holder_asset:
            by_holder_asset[ha_key] = (asset, defaultdict(list))
        by_holder_asset[ha_key][1][tx.folio_or_ref].append(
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

    stale_starts: list[date] = []
    for k in by_holder_asset:
        m = pair_max_map.get(k)
        if m is None:
            stale_starts.append(earliest)
        elif m < as_of:
            stale_starts.append(m + timedelta(days=1))

    grid_start = min(stale_starts) if stale_starts else earliest

    price_map = await _load_price_series_map(db, asset_ids)
    ibja_series = await _get_ibja_999_series(db)

    sample_dates: list[date] = []
    cur = grid_start
    while cur < as_of:
        sample_dates.append(cur)
        cur += timedelta(days=sample_step_days)
    if not sample_dates or sample_dates[-1] != as_of:
        sample_dates.append(as_of)

    # Ensure March 31 FY-ends are always cached exactly
    for fy in list_fys_between(grid_start, as_of):
        _, fy_end = fy_bounds(fy)
        if grid_start <= fy_end <= as_of and fy_end not in sample_dates:
            sample_dates.append(fy_end)
    existing_dates = set(
        (
            await db.execute(
                select(DailyValuationCache.date).where(DailyValuationCache.date >= grid_start).distinct()
            )
        ).scalars().all()
    )
    sample_dates = sorted(set(sample_dates) | existing_dates)

    now_utc = datetime.now(UTC)
    existing_keys = set(
        (
            await db.execute(
                select(DailyValuationCache.holder_id, DailyValuationCache.asset_id, DailyValuationCache.date).where(
                    DailyValuationCache.date >= grid_start
                )
            )
        ).all()
    )

    work_items: list[tuple[int, int, str, dict[str, Any] | None, dict[str, list[LedgerTx]], list[date]]] = []
    for (hid, aid), (asset, folios) in by_holder_asset.items():
        first_tx_date = min(t.date for txs in folios.values() for t in txs)
        target_dates = [dt for dt in sample_dates if dt >= first_tx_date and (hid, aid, dt) not in existing_keys]
        if target_dates:
            work_items.append((hid, aid, asset.asset_class, asset.metadata_json, folios, target_dates))

    if not work_items:
        return 0

    row_dicts = await run_cpu_chunks(_compute_valuation_rows_sync, work_items, price_map, ibja_series, now_utc)
    if row_dicts:
        for i in range(0, len(row_dicts), 500):
            await db.execute(insert(DailyValuationCache).values(row_dicts[i : i + 500]))
        await db.commit()
    return len(row_dicts)


async def compute_pan_timeline(
    db: AsyncSession,
    start_date: date | None = None,
    end_date: date | None = None,
    timeframe: str = "ALL",
    user_id: int | None = None,
) -> dict[str, Any]:
    as_of = end_date or today_ist()
    await ensure_valuation_cache(db, end_date=as_of)

    if start_date is None:
        tf = (timeframe or "ALL").upper()
        if tf == "1M":
            start_date = as_of - relativedelta(months=1)
        elif tf == "6M":
            start_date = as_of - relativedelta(months=6)
        elif tf == "1Y":
            start_date = as_of - relativedelta(years=1)
        elif tf == "3Y":
            start_date = as_of - relativedelta(years=3)
        elif tf == "5Y":
            start_date = as_of - relativedelta(years=5)

    h_stmt = select(Holder).order_by(Holder.id)
    if user_id is not None:
        h_stmt = h_stmt.where(Holder.user_id == user_id)
    holders = (await db.execute(h_stmt)).scalars().all()
    scoped_holder_ids = [h.id for h in holders] or [-1]
    stmt = (
        select(
            DailyValuationCache.date,
            DailyValuationCache.holder_id,
            DailyValuationCache.asset_id,
            DailyValuationCache.market_value,
            DailyValuationCache.invested_value,
        )
        .where(
            DailyValuationCache.date <= as_of,
            DailyValuationCache.holder_id.in_(scoped_holder_ids),
        )
        .order_by(DailyValuationCache.date, DailyValuationCache.holder_id, DailyValuationCache.asset_id)
    )

    rows = (await db.execute(stmt)).all()

    # Include Bank Accounts, FDs/RDs, PPF/EPF, and Loans so PAN Net Worth matches Dashboard Net Worth
    bank_accts = (await db.execute(select(BankAccount).where(BankAccount.holder_id.in_(scoped_holder_ids)))).scalars().all()
    bank_ids = [ba.id for ba in bank_accts] or [-1]
    manual_balances = (
        await db.execute(
            select(ManualBalance)
            .where(ManualBalance.account_id.in_(bank_ids))
            .order_by(ManualBalance.as_of_date.desc(), ManualBalance.id.desc())
        )
    ).scalars().all()
    fds = (await db.execute(select(FixedDeposit).where(FixedDeposit.holder_id.in_(scoped_holder_ids)))).scalars().all()
    ppfs = (await db.execute(select(PpfEpfAccount).where(PpfEpfAccount.holder_id.in_(scoped_holder_ids)))).scalars().all()
    ppf_ids = [pa.id for pa in ppfs] or [-1]
    ppf_entries = (
        await db.execute(
            select(PpfEpfLedger).where(PpfEpfLedger.account_id.in_(ppf_ids)).order_by(PpfEpfLedger.date)
        )
    ).scalars().all()
    loans = (
        await db.execute(select(Loan).where(Loan.holder_id.in_(scoped_holder_ids), Loan.is_closed.is_(False)))
    ).scalars().all()
    loan_ids = [ln.id for ln in loans] or [-1]
    rate_changes = (await db.execute(select(LoanRateChange).where(LoanRateChange.loan_id.in_(loan_ids)))).scalars().all()
    prepays = (await db.execute(select(LoanPrepayment).where(LoanPrepayment.loan_id.in_(loan_ids)))).scalars().all()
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

    all_tx = (
        await db.execute(
            select(Transaction)
            .where(Transaction.date <= as_of, Transaction.holder_id.in_(scoped_holder_ids))
            .order_by(Transaction.date, Transaction.id)
        )
    ).scalars().all()

    if len(rows) >= 50:
        scache: dict[Any, Any] = {}
        return await run_cpu_task(
            _compute_pan_timeline_sync,
            as_of=as_of,
            start_date=start_date,
            timeframe=timeframe,
            holders=snap_orm_list(list(holders), scache),
            rows=[tuple(r) for r in rows],
            bank_accts=snap_orm_list(list(bank_accts), scache),
            manual_balances=snap_orm_list(list(manual_balances), scache),
            fds=snap_orm_list(list(fds), scache),
            ppfs=snap_orm_list(list(ppfs), scache),
            ppf_entries=snap_orm_list(list(ppf_entries), scache),
            loans=snap_orm_list(list(loans), scache),
            rate_changes=snap_orm_list(list(rate_changes), scache),
            prepays=snap_orm_list(list(prepays), scache),
            nps_contribs=snap_orm_list(list(nps_contribs), scache),
            nps_vals=snap_orm_list(list(nps_vals), scache),
            nps_simple_by_holder=nps_simple_by_holder,
            all_tx=snap_orm_list(list(all_tx), scache),
        )

    return await asyncio.to_thread(
        _compute_pan_timeline_sync,
        as_of=as_of,
        start_date=start_date,
        timeframe=timeframe,
        holders=holders,
        rows=rows,
        bank_accts=bank_accts,
        manual_balances=manual_balances,
        fds=fds,
        ppfs=ppfs,
        ppf_entries=ppf_entries,
        loans=loans,
        rate_changes=rate_changes,
        prepays=prepays,
        nps_contribs=nps_contribs,
        nps_vals=nps_vals,
        nps_simple_by_holder=nps_simple_by_holder,
        all_tx=all_tx,
    )


def _compute_pan_timeline_sync(
    *,
    as_of: date,
    start_date: date | None,
    timeframe: str,
    holders: list[Holder],
    rows: list[Any],
    bank_accts: list[BankAccount],
    manual_balances: list[ManualBalance],
    fds: list[FixedDeposit],
    ppfs: list[PpfEpfAccount],
    ppf_entries: list[PpfEpfLedger],
    loans: list[Loan],
    rate_changes: list[LoanRateChange],
    prepays: list[LoanPrepayment],
    nps_contribs: list[NpsContribution],
    nps_vals: list[NpsValuation],
    nps_simple_by_holder: dict[int, dict[str, tuple[list[NpsFlowItem], list[NpsValuationPoint]]]],
    all_tx: list[Transaction],
) -> dict[str, Any]:
    by_date: dict[date, dict[str, Any]] = {}
    pair_state: dict[tuple[int, int], tuple[Decimal, Decimal]] = {}
    holder_mkt_acc: dict[int, Decimal] = defaultdict(Decimal)
    holder_inv_acc: dict[int, Decimal] = defaultdict(Decimal)

    idx_r = 0
    n_rows = len(rows)
    while idx_r < n_rows:
        dt = rows[idx_r][0]
        while idx_r < n_rows and rows[idx_r][0] == dt:
            _, hid, aid, mkt, inv = rows[idx_r]
            m_dec = Decimal(str(mkt or 0))
            i_dec = Decimal(str(inv or 0))
            old_m, old_i = pair_state.get((hid, aid), (Decimal("0"), Decimal("0")))
            holder_mkt_acc[hid] += m_dec - old_m
            holder_inv_acc[hid] += i_dec - old_i
            pair_state[(hid, aid)] = (m_dec, i_dec)
            idx_r += 1

        if start_date is None or dt >= start_date:
            holders_map: dict[str, float] = {}
            holders_mkt_map: dict[str, float] = {}
            tot_mkt = Decimal("0")
            tot_inv = Decimal("0")
            for h in holders:
                hv = float(round(holder_mkt_acc[h.id], 2))
                holders_map[str(h.id)] = hv
                holders_mkt_map[str(h.id)] = hv
                tot_mkt += holder_mkt_acc[h.id]
                tot_inv += holder_inv_acc[h.id]
            by_date[dt] = {
                "date": dt.isoformat(),
                "consolidated": float(round(tot_mkt, 2)),
                "invested": float(round(tot_inv, 2)),
                "holders": holders_map,
                "holders_mkt": holders_mkt_map,
            }

    # If there are no market-linked cache rows yet, build weekly grid from earliest wealth/bank/FD/loan date
    if not by_date and holders:
        cand: list[date] = [mb.as_of_date for mb in manual_balances if mb.as_of_date <= as_of]
        cand.extend(fd.start_date for fd in fds if fd.start_date <= as_of)
        cand.extend(pe.date for pe in ppf_entries if pe.date <= as_of)
        cand.extend(nc.date for nc in nps_contribs if nc.date <= as_of)
        cand.extend(nv.as_of_date for nv in nps_vals if nv.as_of_date <= as_of)
        cand.extend(ln.start_date for ln in loans if ln.start_date <= as_of)
        if cand:
            g_cur = max(start_date, min(cand)) if start_date else min(cand)
            step = 7 if (as_of - g_cur).days <= 400 else 30
            while g_cur < as_of:
                by_date[g_cur] = {"date": g_cur.isoformat(), "consolidated": 0.0, "invested": 0.0, "holders": {}, "holders_mkt": {}}
                g_cur += timedelta(days=step)
            by_date[as_of] = {"date": as_of.isoformat(), "consolidated": 0.0, "invested": 0.0, "holders": {}, "holders_mkt": {}}

    # Downsample very dense daily cache timelines (> 220 pts) so charts & legend toggling stay crisp
    sorted_all_dts = sorted(by_date.keys())
    if len(sorted_all_dts) > 220:
        step = max(1, len(sorted_all_dts) // 200)
        keep_dts = {sorted_all_dts[i] for i in range(0, len(sorted_all_dts), step)}
        keep_dts.add(sorted_all_dts[0])
        keep_dts.add(sorted_all_dts[-1])
        by_date = {d: by_date[d] for d in sorted(keep_dts)}

    # Pre-group per-holder wealth & loan metadata outside the chart date loop
    banks_by_holder: dict[int, list[BankAccount]] = defaultdict(list)
    for ba in bank_accts:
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
    for pe in ppf_entries:
        amt = Decimal(str(pe.amount))
        signed_amt = -amt if pe.entry_type.upper() == "WITHDRAWAL" else amt
        ppf_by_acct[pe.account_id].append((pe.date, signed_amt))
    loans_by_holder: dict[int, list[Loan]] = defaultdict(list)
    for ln in loans:
        loans_by_holder[ln.holder_id].append(ln)
    rc_by_loan: dict[int, list[tuple[date, Any]]] = defaultdict(list)
    for r in rate_changes:
        rc_by_loan[r.loan_id].append((r.effective_date, r.interest_rate))
    pp_by_loan: dict[int, list[tuple[date, Any, str]]] = defaultdict(list)
    for p in prepays:
        pp_by_loan[p.loan_id].append((p.date, p.amount, p.mode))

    for dt, entry in sorted(by_date.items()):
        extra_cons = Decimal("0")
        extra_inv = Decimal("0")
        for h in holders:
            h_extra = Decimal("0")
            h_nps_mkt = Decimal("0")
            # Bank LOCF <= dt
            for ba in banks_by_holder.get(h.id, ()):
                for mb_dt, bal in mb_by_acct.get(ba.id, ()):
                    if mb_dt <= dt:
                        h_extra += bal
                        extra_inv += bal
                        break
            # Active FDs <= dt
            for fd in fds_by_holder.get(h.id, ()):
                if fd.start_date <= dt:
                    val = evaluate_fd(
                        fd.principal, fd.interest_rate, fd.start_date, fd.maturity_date, dt,
                        compounding_freq=fd.compounding_freq, payout_type=fd.payout_type,
                        fd_type=fd.fd_type, monthly_installment=fd.monthly_installment,
                        periodic_payout=fd.periodic_payout,
                    )
                    h_extra += val.current_value
                    extra_inv += val.principal
            # PPF/EPF <= dt
            for pa in ppfs_by_holder.get(h.id, ()):
                for pe_dt, signed_amt in ppf_by_acct.get(pa.id, ()):
                    if pe_dt <= dt:
                        h_extra += signed_amt
                        extra_inv += signed_amt
            # Simple Manual NPS <= dt
            for flows_list, vals_list in nps_simple_by_holder.get(h.id, {}).values():
                nps_dt = evaluate_nps_simple(flows_list, vals_list, dt)
                h_extra += nps_dt.projected_value
                h_nps_mkt += nps_dt.projected_value
                extra_inv += nps_dt.invested
            # Minus Loans <= dt
            for ln in loans_by_holder.get(h.id, ()):
                if ln.start_date <= dt:
                    sim = simulate_loan(
                        ln.principal, ln.interest_rate, ln.start_date, ln.tenure_months, dt,
                        rc_by_loan.get(ln.id, []), pp_by_loan.get(ln.id, []),
                        emi_day=ln.emi_day, first_emi_date=ln.first_emi_date,
                        custom_emi=ln.emi_amount, rate_reset_mode=ln.rate_reset_mode,
                    )
                    h_extra -= sim.outstanding_on_eval_date

            prev_h = Decimal(str(entry["holders"].get(str(h.id), 0.0)))
            prev_mkt = Decimal(str(entry["holders_mkt"].get(str(h.id), 0.0)))
            entry["holders"][str(h.id)] = float(round(prev_h + h_extra, 2))
            entry["holders_mkt"][str(h.id)] = float(round(prev_mkt + h_nps_mkt, 2))
            extra_cons += h_extra

        entry["consolidated"] = float(round(Decimal(str(entry["consolidated"])) + extra_cons, 2))
        entry["invested"] = float(round(Decimal(str(entry["invested"])) + extra_inv, 2))

    # Build per-holder market cash flows (aggregated by date) for instant multi-PAN Window XIRR in UI
    buckets_by_h: dict[int, dict[tuple[int, str], list[LedgerTx]]] = defaultdict(lambda: defaultdict(list))
    for tx in all_tx:
        buckets_by_h[tx.holder_id][(tx.asset_id, tx.folio_or_ref)].append(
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
    holder_cash_flows: dict[str, list[dict[str, Any]]] = {}
    for h in holders:
        by_day: dict[date, float] = defaultdict(float)
        for txs in buckets_by_h[h.id].values():
            res = run_fifo(txs, as_of_date=as_of, ltcg_months=12)
            for cf in res.cash_flows:
                by_day[cf.date] += cf.amount
        for flows_list, _ in nps_simple_by_holder.get(h.id, {}).values():
            for fl in flows_list:
                by_day[fl.date] += -float(fl.amount)
        holder_cash_flows[str(h.id)] = [
            {"date": d.isoformat(), "amount": round(amt, 2)}
            for d, amt in sorted(by_day.items())
            if abs(amt) > 0.01
        ]

    return {
        "timeframe": timeframe,
        "holders": [{"id": h.id, "name": h.name, "pan": h.pan} for h in holders],
        "series": [by_date[d] for d in sorted(by_date)],
        "holder_cash_flows": holder_cash_flows,
    }


async def compute_fy_end_snapshots(db: AsyncSession, user_id: int | None = None) -> dict[str, Any]:
    """
    Compute March 31 FY-End Net Worth matrix (Per PAN + Consolidated) for all FYs,
    strictly using LOCF prices/balances as of each March 31 (or today for active FY),
    with YoY growth and Fresh Capital vs Market Gains/Interest attribution.
    """
    as_of = today_ist()
    h_stmt = select(Holder).order_by(Holder.id)
    if user_id is not None:
        h_stmt = h_stmt.where(Holder.user_id == user_id)
    holders = (await db.execute(h_stmt)).scalars().all()
    if not holders:
        return {"holders": [], "snapshots": []}
    scoped_holder_ids = [h.id for h in holders]

    tx_rows = (
        await db.execute(
            select(Transaction, Asset)
            .join(Asset, Transaction.asset_id == Asset.id)
            .where(Transaction.date <= as_of, Transaction.holder_id.in_(scoped_holder_ids))
            .order_by(Transaction.date, Transaction.id)
        )
    ).all()
    bank_accts = (await db.execute(select(BankAccount).where(BankAccount.holder_id.in_(scoped_holder_ids)))).scalars().all()
    bank_ids = [ba.id for ba in bank_accts] or [-1]
    manual_balances = (
        await db.execute(
            select(ManualBalance)
            .where(ManualBalance.account_id.in_(bank_ids))
            .order_by(ManualBalance.as_of_date.desc(), ManualBalance.id.desc())
        )
    ).scalars().all()
    fds = (await db.execute(select(FixedDeposit).where(FixedDeposit.holder_id.in_(scoped_holder_ids)))).scalars().all()
    ppfs = (await db.execute(select(PpfEpfAccount).where(PpfEpfAccount.holder_id.in_(scoped_holder_ids)))).scalars().all()
    ppf_ids = [pa.id for pa in ppfs] or [-1]
    ppf_entries = (
        await db.execute(
            select(PpfEpfLedger).where(PpfEpfLedger.account_id.in_(ppf_ids)).order_by(PpfEpfLedger.date)
        )
    ).scalars().all()
    loans = (await db.execute(select(Loan).where(Loan.holder_id.in_(scoped_holder_ids)))).scalars().all()
    loan_ids = [ln.id for ln in loans] or [-1]
    rate_changes = (await db.execute(select(LoanRateChange).where(LoanRateChange.loan_id.in_(loan_ids)))).scalars().all()
    prepays = (await db.execute(select(LoanPrepayment).where(LoanPrepayment.loan_id.in_(loan_ids)))).scalars().all()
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

    candidate_dates: list[date] = [tx.date for tx, _ in tx_rows]
    candidate_dates.extend(mb.as_of_date for mb in manual_balances)
    candidate_dates.extend(fd.start_date for fd in fds)
    candidate_dates.extend(pe.date for pe in ppf_entries)
    candidate_dates.extend(nc.date for nc in nps_contribs)
    candidate_dates.extend(nv.as_of_date for nv in nps_vals)
    candidate_dates.extend(ln.start_date for ln in loans)
    if not candidate_dates:
        return {"holders": [{"id": h.id, "name": h.name, "pan": h.pan} for h in holders], "snapshots": []}

    earliest = min(candidate_dates)
    fys = list_fys_between(earliest, as_of)

    bench_assets = (
        await db.execute(
            select(Asset).where(
                Asset.asset_class == "BENCHMARK",
                Asset.symbol_or_amfi_code.in_(["^BSESN", "^NSEI"]),
            )
        )
    ).scalars().all()
    bench_ids = {b.id for b in bench_assets}
    bench_by_sym = {b.symbol_or_amfi_code: b.id for b in bench_assets}

    cpi_setting = (
        await db.get(AppSetting, f"india_cpi_by_fy:u{user_id}")
        if user_id is not None
        else None
    )
    if cpi_setting is None and user_id in (None, 1):
        cpi_setting = await db.get(AppSetting, "india_cpi_by_fy")
    cpi_map: dict[str, float] = dict(DEFAULT_INDIA_CPI_BY_FY)
    if cpi_setting and isinstance(cpi_setting.value_json, dict):
        for k_fy, v_pct in cpi_setting.value_json.items():
            if v_pct is not None:
                cpi_map[str(k_fy)] = float(v_pct)

    asset_ids = {a.id for _, a in tx_rows} | bench_ids
    price_map = await _load_price_series_map(db, asset_ids)
    ibja_series = await _get_ibja_999_series(db)
    if len(tx_rows) >= 12:
        scache: dict[Any, Any] = {}
        return await run_cpu_task(
            _compute_fy_end_snapshots_sync,
            as_of=as_of,
            holders=snap_orm_list(list(holders), scache),
            tx_rows=snap_orm_tuples(list(tx_rows), scache),
            bank_accts=snap_orm_list(list(bank_accts), scache),
            manual_balances=snap_orm_list(list(manual_balances), scache),
            fds=snap_orm_list(list(fds), scache),
            ppfs=snap_orm_list(list(ppfs), scache),
            ppf_entries=snap_orm_list(list(ppf_entries), scache),
            loans=snap_orm_list(list(loans), scache),
            rate_changes=snap_orm_list(list(rate_changes), scache),
            prepays=snap_orm_list(list(prepays), scache),
            nps_contribs=snap_orm_list(list(nps_contribs), scache),
            nps_vals=snap_orm_list(list(nps_vals), scache),
            nps_simple_by_holder=nps_simple_by_holder,
            fys=fys,
            bench_by_sym=bench_by_sym,
            cpi_map=cpi_map,
            price_map=price_map,
            ibja_series=ibja_series,
        )

    return await asyncio.to_thread(
        _compute_fy_end_snapshots_sync,
        as_of=as_of,
        holders=holders,
        tx_rows=tx_rows,
        bank_accts=bank_accts,
        manual_balances=manual_balances,
        fds=fds,
        ppfs=ppfs,
        ppf_entries=ppf_entries,
        loans=loans,
        rate_changes=rate_changes,
        prepays=prepays,
        nps_contribs=nps_contribs,
        nps_vals=nps_vals,
        nps_simple_by_holder=nps_simple_by_holder,
        fys=fys,
        bench_by_sym=bench_by_sym,
        cpi_map=cpi_map,
        price_map=price_map,
        ibja_series=ibja_series,
    )


def _compute_fy_end_snapshots_sync(
    *,
    as_of: date,
    holders: list[Holder],
    tx_rows: list[Any],
    bank_accts: list[BankAccount],
    manual_balances: list[ManualBalance],
    fds: list[FixedDeposit],
    ppfs: list[PpfEpfAccount],
    ppf_entries: list[PpfEpfLedger],
    loans: list[Loan],
    rate_changes: list[LoanRateChange],
    prepays: list[LoanPrepayment],
    nps_contribs: list[NpsContribution],
    nps_vals: list[NpsValuation],
    nps_simple_by_holder: dict[int, dict[str, tuple[list[NpsFlowItem], list[NpsValuationPoint]]]],
    fys: list[str],
    bench_by_sym: dict[str, int],
    cpi_map: dict[str, float],
    price_map: dict[int, Any],
    ibja_series: Any,
) -> dict[str, Any]:
    sensex_series = price_map.get(bench_by_sym.get("^BSESN", -1))
    nifty_series = price_map.get(bench_by_sym.get("^NSEI", -1))

    # Distinct ordered bank names across family for per-bank FY rows (e.g. SBI, HDFC, IDFC)
    ordered_bank_names: list[str] = []
    seen_banks: set[str] = set()
    for ba in bank_accts:
        b_label = ba.bank_name.strip()
        if b_label.upper() not in seen_banks:
            seen_banks.add(b_label.upper())
            ordered_bank_names.append(b_label)

    buckets_by_holder: dict[int, dict[tuple[int, str], tuple[Asset, list[LedgerTx]]]] = defaultdict(dict)
    for tx, asset in tx_rows:
        key = (asset.id, tx.folio_or_ref)
        if key not in buckets_by_holder[tx.holder_id]:
            buckets_by_holder[tx.holder_id][key] = (asset, [])
        buckets_by_holder[tx.holder_id][key][1].append(
            LedgerTx(
                tx.id,
                tx.date,
                tx.type,
                Decimal(str(tx.units)),
                Decimal(str(tx.nav_or_price)),
                Decimal(str(tx.amount)),
                Decimal(str(tx.charges)),
            )
        )

    fy_eval_dates = [min(fy_bounds(fy)[1], as_of) for fy in fys]
    fy_bucket_timelines: dict[int, list[tuple[Asset, list[LedgerTx], dict[date, tuple[Decimal, Decimal]]]]] = {}
    for h in holders:
        fy_bucket_timelines[h.id] = [
            (asset, txs, compute_fifo_timeline(txs, fy_eval_dates))
            for (_aid, _folio), (asset, txs) in buckets_by_holder[h.id].items()
        ]

    snapshots: list[dict[str, Any]] = []
    prev_consolidated: Decimal | None = None

    for fy in fys:
        fy_start, fy_mar31 = fy_bounds(fy)
        eval_dt = min(fy_mar31, as_of)
        is_ytd = fy_mar31 > as_of

        holder_nw: dict[str, float] = {}
        cons_assets = Decimal("0")
        cons_liab = Decimal("0")
        fresh_capital = Decimal("0")

        # Per-category per-holder accumulator for Photo-3 FY matrix
        cat_by_holder: dict[str, dict[int, Decimal]] = defaultdict(lambda: defaultdict(Decimal))
        has_equity = False

        for h in holders:
            h_assets = Decimal("0")
            h_liab = Decimal("0")

            # Market assets
            for asset, txs, tl in fy_bucket_timelines[h.id]:
                units_dt, _cost_dt = tl[eval_dt]
                if units_dt > Decimal("1e-5"):
                    _, px = _get_asset_price_locf(asset, eval_dt, price_map, ibja_series)
                    if asset.asset_class == "PHYSICAL_GOLD":
                        purity_k = int((asset.metadata_json or {}).get("purity_karat", 22))
                        px = px * (Decimal(str(purity_k)) / Decimal("24"))
                    mkt = units_dt * px
                    h_assets += mkt
                    if asset.asset_class in {"GOLD_ETF", "SGB", "PHYSICAL_GOLD"}:
                        cat_by_holder["GOLD"][h.id] += mkt
                    elif asset.asset_class == "NPS":
                        cat_by_holder["NPS"][h.id] += mkt
                    elif asset.asset_class == "EQUITY":
                        has_equity = True
                        cat_by_holder["EQUITY"][h.id] += mkt
                    else:
                        cat_by_holder["MF"][h.id] += mkt

                # Net fresh capital added to market assets during this FY
                for tx in txs:
                    if fy_start <= tx.date <= eval_dt:
                        t_up = tx.tx_type.upper()
                        amt = abs(tx.amount) + abs(tx.charges)
                        if t_up in INFLOW_TYPES and t_up not in {"DIVIDEND_REINVEST", "BONUS"}:
                            fresh_capital += amt
                        elif t_up in OUTFLOW_TYPES:
                            fresh_capital -= abs(tx.amount)

            # Savings accounts (latest snapshot <= eval_dt)
            for ba in bank_accts:
                if ba.holder_id != h.id:
                    continue
                bal_on_dt = Decimal("0")
                bal_prev_fy = Decimal("0")
                for mb in manual_balances:
                    if mb.account_id == ba.id and mb.as_of_date <= eval_dt:
                        bal_on_dt = Decimal(str(mb.balance))
                        break
                for mb in manual_balances:
                    if mb.account_id == ba.id and mb.as_of_date < fy_start:
                        bal_prev_fy = Decimal(str(mb.balance))
                        break
                h_assets += bal_on_dt
                cat_by_holder[f"BANK::{ba.bank_name.strip().upper()}"][h.id] += bal_on_dt
                fresh_capital += bal_on_dt - bal_prev_fy

            # FDs & RDs
            for fd in fds:
                if fd.holder_id != h.id:
                    continue
                val = evaluate_fd(
                    fd.principal,
                    fd.interest_rate,
                    fd.start_date,
                    fd.maturity_date,
                    eval_dt,
                    compounding_freq=fd.compounding_freq,
                    payout_type=fd.payout_type,
                    fd_type=fd.fd_type,
                    monthly_installment=fd.monthly_installment,
                    is_closed=fd.is_closed,
                    closed_date=fd.closed_date,
                    periodic_payout=fd.periodic_payout,
                )
                h_assets += val.current_value
                cat_by_holder["FD"][h.id] += val.current_value
                if fy_start <= fd.start_date <= eval_dt and not fd.is_closed:
                    fresh_capital += Decimal(str(fd.principal))
                if fd.is_closed and fd.closed_date and fy_start <= fd.closed_date <= eval_dt:
                    fresh_capital -= Decimal(str(fd.principal))

            # PPF / EPF
            for pa in ppfs:
                if pa.holder_id != h.id:
                    continue
                for pe in ppf_entries:
                    if pe.account_id == pa.id and pe.date <= eval_dt:
                        amt = Decimal(str(pe.amount))
                        if pe.entry_type.upper() == "WITHDRAWAL":
                            h_assets -= amt
                            cat_by_holder["PPF"][h.id] -= amt
                            if fy_start <= pe.date <= eval_dt:
                                fresh_capital -= amt
                        else:
                            h_assets += amt
                            cat_by_holder["PPF"][h.id] += amt
                            if fy_start <= pe.date <= eval_dt and pe.entry_type.upper() != "INTEREST":
                                fresh_capital += amt

            # Simple Manual-Snapshot + XIRR NPS
            for flows_list, vals_list in nps_simple_by_holder.get(h.id, {}).values():
                nps_fy = evaluate_nps_simple(flows_list, vals_list, eval_dt)
                h_assets += nps_fy.projected_value
                cat_by_holder["NPS"][h.id] += nps_fy.projected_value
                for fl in flows_list:
                    if fy_start <= fl.date <= eval_dt:
                        fresh_capital += fl.amount

            # Loans
            for ln in loans:
                if ln.holder_id != h.id or ln.start_date > eval_dt:
                    continue
                rc = [(r.effective_date, r.interest_rate) for r in rate_changes if r.loan_id == ln.id]
                pp = [(p.date, p.amount, p.mode) for p in prepays if p.loan_id == ln.id]
                sim = simulate_loan(
                    ln.principal,
                    ln.interest_rate,
                    ln.start_date,
                    ln.tenure_months,
                    eval_dt,
                    rc,
                    pp,
                    emi_day=ln.emi_day,
                    first_emi_date=ln.first_emi_date,
                    custom_emi=ln.emi_amount,
                    rate_reset_mode=ln.rate_reset_mode,
                )
                h_liab += sim.outstanding_on_eval_date
                cat_by_holder["LOANS"][h.id] += sim.outstanding_on_eval_date

            holder_nw[str(h.id)] = float(round(h_assets - h_liab, 2))
            cons_assets += h_assets
            cons_liab += h_liab

        cons_nw = cons_assets - cons_liab
        if prev_consolidated is None:
            yoy_inr = None
            yoy_pct = None
            market_gains = None
            fresh_cap_out = float(round(fresh_capital, 2))
        else:
            diff = cons_nw - prev_consolidated
            yoy_inr = float(round(diff, 2))
            yoy_pct = float(round((diff / prev_consolidated) * 100, 2)) if prev_consolidated > 0 else None
            fresh_cap_out = float(round(fresh_capital, 2))
            market_gains = float(round(diff - fresh_capital, 2))

        # Index benchmark returns for this FY: previous FY's March 31 LOCF -> eval_dt LOCF
        prev_mar31 = date(fy_start.year, 3, 31)

        def _bench_stats(
            series_obj: Any,
            p_mar31: date = prev_mar31,
            f_start: date = fy_start,
            e_dt: date = eval_dt,
        ) -> tuple[float | None, float | None, float | None]:
            if not series_obj:
                return None, None, None
            op = series_obj.get_price_locf(p_mar31) or series_obj.get_price_locf(f_start)
            cl = series_obj.get_price_locf(e_dt)
            if not op or not cl or op.price <= 0:
                return None, None, None
            gain = float(round(((cl.price - op.price) / op.price) * Decimal("100"), 2))
            return float(round(op.price, 2)), float(round(cl.price, 2)), gain

        sx_open, sx_close, sx_gain = _bench_stats(sensex_series)
        nf_open, nf_close, nf_gain = _bench_stats(nifty_series)

        def _mk_row(
            label: str,
            key: str,
            is_liab: bool = False,
            cat_map: dict[str, dict[int, Decimal]] = cat_by_holder,
        ) -> dict[str, Any]:
            vals = {str(h.id): float(round(cat_map[key][h.id], 2)) for h in holders}
            tot = round(sum(vals.values()), 2)
            return {"label": label, "key": key, "values": vals, "total": tot, "is_liability": is_liab}

        breakdown_rows: list[dict[str, Any]] = [
            _mk_row("Mutual Fund", "MF"),
            _mk_row("Gold & SGB", "GOLD"),
        ]
        if has_equity:
            breakdown_rows.append(_mk_row("Direct Equity", "EQUITY"))
        for b_name in ordered_bank_names:
            breakdown_rows.append(_mk_row(b_name, f"BANK::{b_name.upper()}"))
        breakdown_rows.append(_mk_row("Fixed Deposits", "FD"))
        if any(cat_by_holder["PPF"].values()):
            breakdown_rows.append(_mk_row("PPF / EPF", "PPF"))
        breakdown_rows.append(_mk_row("NPS", "NPS"))
        if any(cat_by_holder["LOANS"].values()):
            breakdown_rows.append(_mk_row("Loans", "LOANS", is_liab=True))

        snapshots.append({
            "fy": fy,
            "as_of_date": eval_dt.isoformat(),
            "is_ytd": is_ytd,
            "holder_net_worth": holder_nw,
            "total_assets": float(round(cons_assets, 2)),
            "total_liabilities": float(round(cons_liab, 2)),
            "consolidated_net_worth": float(round(cons_nw, 2)),
            "yoy_growth_inr": yoy_inr,
            "yoy_growth_pct": yoy_pct,
            "fresh_capital_added": fresh_cap_out,
            "market_gains_and_interest": market_gains,
            "sensex_open": sx_open,
            "sensex_close": sx_close,
            "sensex_gain_pct": sx_gain,
            "nifty50_open": nf_open,
            "nifty50_close": nf_close,
            "nifty50_gain_pct": nf_gain,
            "india_inflation_pct": cpi_map.get(fy),
            "breakdown_rows": breakdown_rows,
        })
        prev_consolidated = cons_nw

    return_windows: dict[str, dict[str, Any]] = {}
    if snapshots:
        end_snap = snapshots[-1]
        end_dt = date.fromisoformat(end_snap["as_of_date"])
        end_nw = float(end_snap["consolidated_net_worth"])
        snap_dates = [date.fromisoformat(s["as_of_date"]) for s in snapshots]

        for label, yrs in (("1Y", 1), ("3Y", 3), ("5Y", 5), ("7Y", 7), ("ALL", None)):
            if yrs is None:
                start_idx = 0
                while start_idx < len(snapshots) - 1 and float(snapshots[start_idx]["consolidated_net_worth"]) <= 0:
                    start_idx += 1
            else:
                cutoff = as_of - relativedelta(years=yrs)
                start_idx = 0
                for idx, dt_i in enumerate(snap_dates):
                    if dt_i <= cutoff:
                        start_idx = idx
                    else:
                        break

            start_snap = snapshots[start_idx]
            start_dt = snap_dates[start_idx]
            start_nw = float(start_snap["consolidated_net_worth"])
            flows: list[CashFlow] = []
            if start_nw > 0:
                flows.append(CashFlow(date=start_dt, amount=-start_nw))
            prev_dt = start_dt
            for k in range(start_idx + 1, len(snapshots)):
                k_dt = snap_dates[k]
                fc = float(snapshots[k]["fresh_capital_added"])
                if fc != 0.0:
                    mid_days = max(1, (k_dt - prev_dt).days // 2)
                    mid_dt = min(k_dt, prev_dt + timedelta(days=mid_days))
                    flows.append(CashFlow(date=mid_dt, amount=-fc))
                prev_dt = k_dt
            if end_nw > 0:
                flows.append(CashFlow(date=end_dt, amount=end_nw))

            xirr_val = calculate_xirr(flows) if len(flows) >= 2 else None
            if xirr_val is not None:
                xirr_pct = round(xirr_val * 100.0, 2)
                avg_annual_inr = round(end_nw * xirr_val, 2)
                avg_monthly_inr = round(avg_annual_inr / 12.0, 2)
            else:
                xirr_pct = None
                avg_annual_inr = None
                avg_monthly_inr = None

            return_windows[label] = {
                "timeframe": label,
                "start_fy": start_snap["fy"],
                "end_fy": end_snap["fy"],
                "start_date": start_dt.isoformat(),
                "end_date": end_dt.isoformat(),
                "start_net_worth": round(start_nw, 2),
                "end_net_worth": round(end_nw, 2),
                "xirr_pct": xirr_pct,
                "avg_annual_return_inr": avg_annual_inr,
                "avg_monthly_return_inr": avg_monthly_inr,
            }

    return {
        "holders": [{"id": h.id, "name": h.name, "pan": h.pan} for h in holders],
        "snapshots": snapshots,
        "return_windows": return_windows,
    }
