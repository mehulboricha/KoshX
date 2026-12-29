from __future__ import annotations

import re
from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import assert_holder_owned, get_current_user
from app.database import get_db
from app.engine.fifo import LedgerTx, run_fifo
from app.engine.fixed_income import compute_emi, evaluate_fd, simulate_loan
from app.engine.nps import NpsFlowItem, NpsValuationPoint, evaluate_nps_simple
from app.engine.tax_rules import get_fy, today_ist
from app.engine.xirr import CashFlow, calculate_xirr
from app.models import (
    AppSetting,
    Asset,
    BankAccount,
    FixedDeposit,
    Goal,
    GoalAllocation,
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
    User,
)
from app.schemas.wealth import (
    BankAccountCreate,
    BankAccountUpdate,
    BankCurrentBalanceUpdate,
    BankFyBalanceUpdate,
    FixedDepositCreate,
    FixedDepositUpdate,
    FyInflationUpdate,
    GoalAllocationCreate,
    GoalCreate,
    GoalUpdate,
    LoanCreate,
    LoanPrepaymentCreate,
    LoanRateChangeCreate,
    LoanSimulationRequest,
    LoanUpdate,
    NomineeUpdate,
    NpsContributionCreate,
    NpsContributionUpdate,
    NpsValuationCreate,
    NpsValuationUpdate,
    PpfAccountCreate,
    PpfAccountUpdate,
    PpfLedgerCreate,
    QuickBalanceBatch,
)
from app.services.portfolio import _get_asset_price_locf, _get_ibja_999_series, _load_price_series_map
from app.services.response_cache import serve_cached_json

router = APIRouter(tags=["wealth"])


def _latest_completed_mar31(ref_date: date) -> date:
    """Return the most recent completed financial year end (31 March <= ref_date, or strict prior if Jan-Mar)."""
    if ref_date.month > 3 or (ref_date.month == 3 and ref_date.day == 31):
        return date(ref_date.year, 3, 31)
    return date(ref_date.year - 1, 3, 31)


# --- Bank Accounts & Preceding FY Balances ---
@router.get("/bank-accounts")
async def list_bank_accounts(
    request: Request,
    holder_id: int | None = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    hid = holder_id if isinstance(holder_id, int) else None
    if hid is not None:
        await assert_holder_owned(db, hid, current_user.id)
    return await serve_cached_json(
        request,
        db,
        namespace="wealth_bank_accounts",
        user_id=current_user.id,
        params={"holder_id": hid},
        compute_fn=lambda: _list_bank_accounts_uncached(hid, current_user, db),
        persist=False,
    )


async def _list_bank_accounts_uncached(
    holder_id: int | None,
    current_user: User,
    db: AsyncSession,
) -> dict:
    today = today_ist()
    stmt = (
        select(BankAccount, Holder)
        .join(Holder, BankAccount.holder_id == Holder.id)
        .where(Holder.user_id == current_user.id)
        .order_by(BankAccount.id)
    )
    if holder_id is not None:
        stmt = stmt.where(BankAccount.holder_id == holder_id)
    accts = (await db.execute(stmt)).all()
    acct_ids = [ba.id for ba, _ in accts] or [-1]

    bal_rows = (
        await db.execute(
            select(ManualBalance)
            .where(ManualBalance.account_id.in_(acct_ids))
            .order_by(ManualBalance.as_of_date.desc(), ManualBalance.id.desc())
        )
    ).scalars().all()
    history_by_acct: dict[int, list[dict]] = defaultdict(list)
    fy_balances_by_acct: dict[int, dict[str, float]] = defaultdict(dict)
    mar31_years: set[int] = set()
    for b in bal_rows:
        bal_f = float(round(Decimal(str(b.balance)), 2))
        history_by_acct[b.account_id].append({
            "id": b.id,
            "as_of_date": b.as_of_date.isoformat(),
            "balance": bal_f,
            "notes": b.notes,
        })
        if b.as_of_date.month == 3 and b.as_of_date.day == 31 and b.as_of_date <= today:
            iso = b.as_of_date.isoformat()
            if iso not in fy_balances_by_acct[b.account_id]:
                fy_balances_by_acct[b.account_id][iso] = bal_f
                mar31_years.add(b.as_of_date.year)

    last_mar31 = _latest_completed_mar31(today)
    # Build preceding FY March 31 list (default 6 prior FYs, plus any earlier existing March 31 or transaction FYs)
    earliest_tx = (
        await db.execute(
            select(Transaction.date)
            .join(Holder, Transaction.holder_id == Holder.id)
            .where(Holder.user_id == current_user.id)
            .order_by(Transaction.date.asc())
            .limit(1)
        )
    ).scalar_one_or_none()
    min_year = last_mar31.year - 5
    if mar31_years:
        min_year = min(min_year, min(mar31_years))
    if earliest_tx is not None:
        first_tx_mar31_yr = earliest_tx.year + (1 if earliest_tx.month >= 4 else 0)
        min_year = min(min_year, first_tx_mar31_yr)

    preceding_fys = [
        {"fy": get_fy(date(yr, 3, 31)), "date": date(yr, 3, 31).isoformat()}
        for yr in range(last_mar31.year, min_year - 1, -1)
        if date(yr, 3, 31) <= today
    ]

    items = []
    for ba, holder in accts:
        hist = history_by_acct.get(ba.id, [])
        latest = hist[0] if hist else None
        items.append({
            "id": ba.id,
            "holder_id": ba.holder_id,
            "holder_name": holder.name,
            "holder_pan": holder.pan,
            "bank_name": ba.bank_name,
            "account_number_masked": ba.account_number_masked,
            "account_type": ba.account_type,
            "ifsc": ba.ifsc,
            "is_liquid": ba.is_liquid,
            "nominee_name": ba.nominee_name,
            "latest_balance": latest["balance"] if latest else 0.0,
            "latest_as_of_date": latest["as_of_date"] if latest else None,
            "fy_balances": dict(fy_balances_by_acct.get(ba.id, {})),
            "history": hist[:12],
        })
    return {
        "accounts": items,
        "total_balance": round(sum(i["latest_balance"] for i in items), 2),
        "preceding_fys": preceding_fys,
    }


@router.put("/bank-accounts/{account_id}/current-balance")
async def update_bank_current_balance(
    account_id: int,
    payload: BankCurrentBalanceUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Update an account's live current balance without accumulating multi-day snapshot history."""
    ba = await db.get(BankAccount, account_id)
    if not ba:
        raise HTTPException(status_code=404, detail="Bank account not found")
    await assert_holder_owned(db, ba.holder_id, current_user.id)
    today = today_ist()
    last_mar31 = _latest_completed_mar31(today)

    # Remove any prior non-March-31 current-period rows strictly after last completed March 31,
    # while keeping all March 31 FY snapshots untouched.
    stmt_del = delete(ManualBalance).where(
        ManualBalance.account_id == account_id,
        ManualBalance.as_of_date > last_mar31,
    )
    await db.execute(stmt_del)

    existing_today = (
        await db.execute(
            select(ManualBalance).where(
                ManualBalance.account_id == account_id,
                ManualBalance.as_of_date == today,
            )
        )
    ).scalar_one_or_none()
    if existing_today:
        existing_today.balance = payload.balance
        existing_today.notes = "Current balance"
    else:
        db.add(
            ManualBalance(
                account_id=account_id,
                as_of_date=today,
                balance=payload.balance,
                notes="Current balance",
            )
        )
    await db.commit()
    return {"account_id": account_id, "balance": float(payload.balance), "as_of_date": today.isoformat()}


@router.put("/bank-accounts/{account_id}/fy-balance")
async def update_bank_fy_balance(
    account_id: int,
    payload: BankFyBalanceUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Set or update an account's balance for 31 March of a preceding FY."""
    ba = await db.get(BankAccount, account_id)
    if not ba:
        raise HTTPException(status_code=404, detail="Bank account not found")
    await assert_holder_owned(db, ba.holder_id, current_user.id)
    today = today_ist()
    if not (payload.as_of_date.month == 3 and payload.as_of_date.day == 31 and payload.as_of_date <= today):
        raise HTTPException(status_code=422, detail="FY-end balance date must be 31 March of a completed FY.")

    existing = (
        await db.execute(
            select(ManualBalance).where(
                ManualBalance.account_id == account_id,
                ManualBalance.as_of_date == payload.as_of_date,
            )
        )
    ).scalar_one_or_none()
    fy_label = get_fy(payload.as_of_date)
    if existing:
        existing.balance = payload.balance
        existing.notes = f"FY-End {fy_label} (31 Mar)"
    else:
        db.add(
            ManualBalance(
                account_id=account_id,
                as_of_date=payload.as_of_date,
                balance=payload.balance,
                notes=f"FY-End {fy_label} (31 Mar)",
            )
        )
    await db.commit()
    return {
        "account_id": account_id,
        "fy": fy_label,
        "as_of_date": payload.as_of_date.isoformat(),
        "balance": float(payload.balance),
    }


@router.delete("/bank-accounts/{account_id}/fy-balance", status_code=204)
async def delete_bank_fy_balance(
    account_id: int,
    as_of_date: date = Query(...),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    ba = await db.get(BankAccount, account_id)
    if not ba:
        raise HTTPException(status_code=404, detail="Bank account not found")
    await assert_holder_owned(db, ba.holder_id, current_user.id)
    await db.execute(
        delete(ManualBalance).where(
            ManualBalance.account_id == account_id,
            ManualBalance.as_of_date == as_of_date,
        )
    )
    await db.commit()


@router.post("/bank-accounts", status_code=201)
async def create_bank_account(
    payload: BankAccountCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    await assert_holder_owned(db, payload.holder_id, current_user.id)
    data = payload.model_dump(exclude={"initial_balance", "initial_balance_date"})
    ba = BankAccount(**data)
    db.add(ba)
    await db.flush()
    if payload.initial_balance is not None:
        db.add(
            ManualBalance(
                account_id=ba.id,
                as_of_date=payload.initial_balance_date or today_ist(),
                balance=payload.initial_balance,
                notes="Initial balance",
            )
        )
    await db.commit()
    return {"id": ba.id, "bank_name": ba.bank_name}


@router.patch("/bank-accounts/{account_id}")
async def update_bank_account(
    account_id: int,
    payload: BankAccountUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    ba = await db.get(BankAccount, account_id)
    if not ba:
        raise HTTPException(status_code=404, detail="Bank account not found")
    await assert_holder_owned(db, ba.holder_id, current_user.id)
    updates = payload.model_dump(exclude_unset=True)
    if "holder_id" in updates:
        await assert_holder_owned(db, updates["holder_id"], current_user.id)
    for k, v in updates.items():
        setattr(ba, k, v)
    await db.commit()
    return {"id": ba.id, "bank_name": ba.bank_name}


@router.delete("/bank-accounts/{account_id}", status_code=204)
async def delete_bank_account(
    account_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    ba = await db.get(BankAccount, account_id)
    if not ba:
        raise HTTPException(status_code=404, detail="Bank account not found")
    await assert_holder_owned(db, ba.holder_id, current_user.id)
    await db.execute(delete(ManualBalance).where(ManualBalance.account_id == account_id))
    await db.execute(delete(GoalAllocation).where(GoalAllocation.bank_account_id == account_id))
    await db.delete(ba)
    await db.commit()


@router.post("/bank-accounts/quick-balances", status_code=201)
async def log_quick_balances(
    payload: QuickBalanceBatch,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    owned_accts = {
        ba.id
        for ba in (
            await db.execute(
                select(BankAccount).join(Holder, BankAccount.holder_id == Holder.id).where(Holder.user_id == current_user.id)
            )
        ).scalars().all()
    }
    saved = 0
    for entry in payload.entries:
        if entry.account_id not in owned_accts:
            continue
        # Never overwrite historical dates; append timestamped snapshot (or update only if exact same date exists)
        existing = (
            await db.execute(
                select(ManualBalance).where(
                    ManualBalance.account_id == entry.account_id,
                    ManualBalance.as_of_date == entry.as_of_date,
                )
            )
        ).scalar_one_or_none()
        if existing:
            existing.balance = entry.balance
            existing.notes = entry.notes
        else:
            db.add(
                ManualBalance(
                    account_id=entry.account_id,
                    as_of_date=entry.as_of_date,
                    balance=entry.balance,
                    notes=entry.notes,
                )
            )
        saved += 1
    await db.commit()
    return {"saved": saved, "as_of_date": payload.as_of_date.isoformat()}


# --- Fixed Deposits & DICGC Concentration ---
@router.get("/fixed-deposits")
async def list_fixed_deposits(
    request: Request,
    holder_id: int | None = Query(default=None),
    marginal_tax_rate: float = Query(default=0.30, ge=0, le=0.45),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    hid = holder_id if isinstance(holder_id, int) else None
    mtr = float(marginal_tax_rate) if isinstance(marginal_tax_rate, (int, float)) else 0.30
    if hid is not None:
        await assert_holder_owned(db, hid, current_user.id)
    return await serve_cached_json(
        request,
        db,
        namespace="wealth_fixed_deposits",
        user_id=current_user.id,
        params={"holder_id": hid, "marginal_tax_rate": mtr},
        compute_fn=lambda: _list_fixed_deposits_uncached(hid, mtr, current_user, db),
        persist=False,
    )


def _normalize_bank_name(raw: str | None) -> str:
    s = re.sub(r"[^A-Z0-9\s]", " ", (raw or "").upper())
    tokens = [t for t in s.split() if t not in {"BANK", "LTD", "LIMITED", "INDIA", "CORP", "CORPORATION", "CO"}]
    return " ".join(tokens) or (raw or "").strip().upper()


async def _list_fixed_deposits_uncached(
    holder_id: int | None,
    marginal_tax_rate: float,
    current_user: User,
    db: AsyncSession,
) -> dict:
    as_of = today_ist()
    stmt = (
        select(FixedDeposit, Holder)
        .join(Holder, FixedDeposit.holder_id == Holder.id)
        .where(Holder.user_id == current_user.id)
        .order_by(FixedDeposit.maturity_date)
    )
    if holder_id is not None:
        stmt = stmt.where(FixedDeposit.holder_id == holder_id)
    rows = (await db.execute(stmt)).all()

    # Aggregate bank exposure for DICGC ₹5L check (Savings + Active FDs per holder+bank)
    bank_accts = (
        await db.execute(
            select(BankAccount).join(Holder, BankAccount.holder_id == Holder.id).where(Holder.user_id == current_user.id)
        )
    ).scalars().all()
    bank_ids = [ba.id for ba in bank_accts] or [-1]
    mbs = (
        await db.execute(
            select(ManualBalance).where(ManualBalance.account_id.in_(bank_ids)).order_by(ManualBalance.as_of_date.desc())
        )
    ).scalars().all()
    latest_mb: dict[int, Decimal] = {}
    for mb in mbs:
        if mb.as_of_date <= as_of and mb.account_id not in latest_mb:
            latest_mb[mb.account_id] = Decimal(str(mb.balance))

    bank_exposure: dict[tuple[int, str], Decimal] = defaultdict(Decimal)
    bank_display_names: dict[tuple[int, str], str] = {}
    holder_names: dict[int, str] = {}
    for ba in bank_accts:
        if holder_id is None or ba.holder_id == holder_id:
            norm = _normalize_bank_name(ba.bank_name)
            bank_exposure[(ba.holder_id, norm)] += latest_mb.get(ba.id, Decimal("0"))
            bank_display_names.setdefault((ba.holder_id, norm), ba.bank_name.strip().upper())

    items = []
    for fd, holder in rows:
        holder_names[holder.id] = holder.name
        val = evaluate_fd(
            fd.principal,
            fd.interest_rate,
            fd.start_date,
            fd.maturity_date,
            as_of,
            compounding_freq=fd.compounding_freq,
            payout_type=fd.payout_type,
            fd_type=fd.fd_type,
            monthly_installment=fd.monthly_installment,
            marginal_tax_rate=marginal_tax_rate,
            is_closed=fd.is_closed,
            closed_date=fd.closed_date,
            periodic_payout=fd.periodic_payout,
        )
        if not fd.is_closed:
            norm = _normalize_bank_name(fd.bank)
            bank_exposure[(fd.holder_id, norm)] += val.current_value
            bank_display_names.setdefault((fd.holder_id, norm), fd.bank.strip().upper())

        days_to_mat = (fd.maturity_date - as_of).days
        tenure_days = max(0, (fd.maturity_date - fd.start_date).days)
        items.append({
            "id": fd.id,
            "holder_id": fd.holder_id,
            "holder_name": holder.name,
            "fd_type": fd.fd_type,
            "bank": fd.bank,
            "account_ref": fd.account_ref,
            "principal": float(round(val.principal, 2)),
            "monthly_installment": float(round(fd.monthly_installment, 2)),
            "interest_rate": float(fd.interest_rate),
            "compounding_freq": fd.compounding_freq,
            "payout_type": fd.payout_type,
            "periodic_payout": float(round(fd.periodic_payout, 2)) if fd.periodic_payout is not None else None,
            "annual_interest": float(round(val.annual_interest, 2)),
            "start_date": fd.start_date.isoformat(),
            "maturity_date": fd.maturity_date.isoformat(),
            "tenure_days": tenure_days,
            "days_to_maturity": days_to_mat,
            "accrued_interest": float(round(val.accrued_interest, 2)),
            "current_value": float(round(val.current_value, 2)),
            "maturity_value": float(round(val.maturity_value, 2)),
            "effective_yield_pct": float(val.effective_annual_yield),
            "post_tax_yield_pct": float(round(val.post_tax_yield, 2)),
            "auto_renew": fd.auto_renew,
            "nominee": fd.nominee,
            "notes": fd.notes,
            "is_closed": fd.is_closed,
        })

    dicgc_warnings = [
        {
            "holder_id": hid,
            "holder_name": holder_names.get(hid, f"Holder #{hid}"),
            "bank": bank_display_names.get((hid, norm_bank), norm_bank),
            "total_exposure": float(round(exp, 2)),
            "excess_above_5l": float(round(exp - Decimal("500000"), 2)),
        }
        for (hid, norm_bank), exp in bank_exposure.items()
        if exp > Decimal("500000")
    ]
    return {
        "deposits": items,
        "total_current_value": round(sum(i["current_value"] for i in items if not i["is_closed"]), 2),
        "dicgc_warnings": dicgc_warnings,
    }


@router.post("/fixed-deposits", status_code=201)
async def create_fixed_deposit(
    payload: FixedDepositCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    await assert_holder_owned(db, payload.holder_id, current_user.id)
    data = payload.model_dump(exclude={"count"})
    base_ref = (data.get("account_ref") or "").strip()
    created: list[FixedDeposit] = []
    for idx in range(1, payload.count + 1):
        row_data = dict(data)
        if payload.count > 1:
            row_data["account_ref"] = f"{base_ref} #{idx}".strip() if base_ref else f"Tranche #{idx}"
        fd = FixedDeposit(**row_data)
        db.add(fd)
        created.append(fd)
    await db.commit()
    for fd in created:
        await db.refresh(fd)
    return {
        "id": created[0].id,
        "ids": [c.id for c in created],
        "count": len(created),
        "bank": created[0].bank,
    }


@router.patch("/fixed-deposits/{fd_id}")
async def update_fixed_deposit(
    fd_id: int,
    payload: FixedDepositUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    fd = await db.get(FixedDeposit, fd_id)
    if not fd:
        raise HTTPException(status_code=404, detail="Fixed deposit not found")
    await assert_holder_owned(db, fd.holder_id, current_user.id)
    updates = payload.model_dump(exclude_unset=True)
    if "holder_id" in updates:
        await assert_holder_owned(db, updates["holder_id"], current_user.id)
    if "periodic_payout" in updates and updates["periodic_payout"] == 0:
        updates["periodic_payout"] = None
    for k, v in updates.items():
        setattr(fd, k, v)
    await db.commit()
    return {"id": fd.id, "bank": fd.bank}


@router.delete("/fixed-deposits/{fd_id}", status_code=204)
async def delete_fixed_deposit(
    fd_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    fd = await db.get(FixedDeposit, fd_id)
    if not fd:
        raise HTTPException(status_code=404, detail="Fixed deposit not found")
    await assert_holder_owned(db, fd.holder_id, current_user.id)
    await db.execute(delete(GoalAllocation).where(GoalAllocation.fixed_deposit_id == fd_id))
    await db.delete(fd)
    await db.commit()


# --- PPF / EPF ---
@router.get("/ppf-epf")
async def list_ppf_epf(
    request: Request,
    holder_id: int | None = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    hid = holder_id if isinstance(holder_id, int) else None
    if hid is not None:
        await assert_holder_owned(db, hid, current_user.id)
    return await serve_cached_json(
        request,
        db,
        namespace="wealth_ppf_epf",
        user_id=current_user.id,
        params={"holder_id": hid},
        compute_fn=lambda: _list_ppf_epf_uncached(hid, current_user, db),
        persist=False,
    )


async def _list_ppf_epf_uncached(
    holder_id: int | None,
    current_user: User,
    db: AsyncSession,
) -> dict:
    stmt = (
        select(PpfEpfAccount, Holder)
        .join(Holder, PpfEpfAccount.holder_id == Holder.id)
        .where(Holder.user_id == current_user.id)
    )
    if holder_id is not None:
        stmt = stmt.where(PpfEpfAccount.holder_id == holder_id)
    accts = (await db.execute(stmt)).all()
    acct_ids = [pa.id for pa, _ in accts] or [-1]
    entries = (
        await db.execute(
            select(PpfEpfLedger).where(PpfEpfLedger.account_id.in_(acct_ids)).order_by(PpfEpfLedger.date.desc())
        )
    ).scalars().all()
    by_acct: dict[int, list[PpfEpfLedger]] = defaultdict(list)
    for e in entries:
        by_acct[e.account_id].append(e)

    items = []
    for pa, holder in accts:
        acct_entries = by_acct.get(pa.id, [])
        bal = Decimal("0")
        contrib = Decimal("0")
        interest = Decimal("0")
        for e in acct_entries:
            amt = Decimal(str(e.amount))
            et = e.entry_type.upper()
            if et == "WITHDRAWAL":
                bal -= amt
            else:
                bal += amt
                if et == "INTEREST":
                    interest += amt
                else:
                    contrib += amt
        items.append({
            "id": pa.id,
            "holder_id": pa.holder_id,
            "holder_name": holder.name,
            "account_type": pa.account_type,
            "institution": pa.institution,
            "account_number": pa.account_number,
            "start_date": pa.start_date.isoformat(),
            "maturity_date": pa.maturity_date.isoformat() if pa.maturity_date else None,
            "interest_rate": float(pa.interest_rate),
            "nominee": pa.nominee,
            "balance": float(round(bal, 2)),
            "total_contributed": float(round(contrib, 2)),
            "total_interest": float(round(interest, 2)),
            "entries": [
                {
                    "id": e.id,
                    "date": e.date.isoformat(),
                    "entry_type": e.entry_type,
                    "amount": float(round(Decimal(str(e.amount)), 2)),
                    "fy": e.fy,
                }
                for e in acct_entries[:20]
            ],
        })

    # Build chronological PPF/EPF cumulative curve across filtered accounts
    filtered_ids = {pa.id for pa, _ in accts}
    chron_entries = sorted((e for e in entries if e.account_id in filtered_ids), key=lambda x: (x.date, x.id))
    tl_by_date: dict[str, dict[str, float]] = {}
    cum_contrib = Decimal("0")
    cum_int = Decimal("0")
    cum_bal = Decimal("0")
    for e in chron_entries:
        amt = Decimal(str(e.amount))
        et = e.entry_type.upper()
        if et == "WITHDRAWAL":
            cum_bal -= amt
        else:
            cum_bal += amt
            if et == "INTEREST":
                cum_int += amt
            else:
                cum_contrib += amt
        tl_by_date[e.date.isoformat()] = {
            "date": e.date.isoformat(),
            "contributions": float(round(cum_contrib, 2)),
            "interest": float(round(cum_int, 2)),
            "balance": float(round(cum_bal, 2)),
        }

    return {
        "accounts": items,
        "total_balance": round(sum(i["balance"] for i in items), 2),
        "timeline": list(tl_by_date.values()),
    }


@router.post("/ppf-epf", status_code=201)
async def create_ppf_epf(
    payload: PpfAccountCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    await assert_holder_owned(db, payload.holder_id, current_user.id)
    pa = PpfEpfAccount(**payload.model_dump())
    db.add(pa)
    await db.commit()
    await db.refresh(pa)
    return {"id": pa.id}


@router.patch("/ppf-epf/{account_id}")
async def update_ppf_epf(
    account_id: int,
    payload: PpfAccountUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    pa = await db.get(PpfEpfAccount, account_id)
    if not pa:
        raise HTTPException(status_code=404, detail="PPF/EPF account not found")
    await assert_holder_owned(db, pa.holder_id, current_user.id)
    updates = payload.model_dump(exclude_unset=True)
    if "holder_id" in updates:
        await assert_holder_owned(db, updates["holder_id"], current_user.id)
    for k, v in updates.items():
        setattr(pa, k, v)
    await db.commit()
    return {"id": pa.id}


@router.delete("/ppf-epf/{account_id}", status_code=204)
async def delete_ppf_epf(
    account_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    pa = await db.get(PpfEpfAccount, account_id)
    if not pa:
        raise HTTPException(status_code=404, detail="PPF/EPF account not found")
    await assert_holder_owned(db, pa.holder_id, current_user.id)
    await db.execute(delete(PpfEpfLedger).where(PpfEpfLedger.account_id == account_id))
    await db.execute(delete(GoalAllocation).where(GoalAllocation.ppf_epf_account_id == account_id))
    await db.delete(pa)
    await db.commit()


@router.post("/ppf-epf/ledger", status_code=201)
async def add_ppf_ledger_entry(
    payload: PpfLedgerCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    pa = await db.get(PpfEpfAccount, payload.account_id)
    if not pa:
        raise HTTPException(status_code=404, detail="PPF/EPF account not found")
    await assert_holder_owned(db, pa.holder_id, current_user.id)
    entry = PpfEpfLedger(
        account_id=payload.account_id,
        date=payload.date,
        entry_type=payload.entry_type,
        amount=payload.amount,
        fy=get_fy(payload.date),
        notes=payload.notes,
    )
    db.add(entry)
    await db.commit()
    return {"id": entry.id, "fy": entry.fy}


# --- NPS Summary ---
@router.get("/nps/summary")
async def get_nps_summary(
    request: Request,
    holder_id: int | None = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    hid = holder_id if isinstance(holder_id, int) else None
    if hid is not None:
        await assert_holder_owned(db, hid, current_user.id)
    return await serve_cached_json(
        request,
        db,
        namespace="wealth_nps",
        user_id=current_user.id,
        params={"holder_id": hid},
        compute_fn=lambda: _get_nps_summary_uncached(hid, current_user, db),
    )


async def _get_nps_summary_uncached(
    holder_id: int | None,
    current_user: User,
    db: AsyncSession,
) -> dict:
    as_of = today_ist()
    stmt = (
        select(Transaction, Asset, Holder)
        .join(Asset, Transaction.asset_id == Asset.id)
        .join(Holder, Transaction.holder_id == Holder.id)
        .where(Asset.asset_class == "NPS", Transaction.date <= as_of, Holder.user_id == current_user.id)
    )
    if holder_id is not None:
        stmt = stmt.where(Transaction.holder_id == holder_id)
    rows = (await db.execute(stmt.order_by(Transaction.date, Transaction.id))).all()

    buckets: dict[tuple[int, int, str], list[LedgerTx]] = defaultdict(list)
    meta_map: dict[tuple[int, int, str], tuple[Holder, Asset]] = {}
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
        meta_map[key] = (holder, asset)

    price_map = await _load_price_series_map(db, asset_ids)
    ibja_series = await _get_ibja_999_series(db)
    schemes: list[dict[str, Any]] = []
    tier_totals = {"TIER_1": 0.0, "TIER_2": 0.0}
    class_totals = {"E": 0.0, "C": 0.0, "G": 0.0, "A": 0.0}

    for key, txs in buckets.items():
        holder, asset = meta_map[key]
        fifo = run_fifo(txs, as_of_date=as_of)
        if fifo.total_units <= Decimal("1e-5"):
            continue
        nav_dt, nav = _get_asset_price_locf(asset, as_of, price_map, ibja_series)
        mkt = fifo.total_units * nav
        flows = list(fifo.cash_flows) + [CashFlow(date=as_of, amount=float(mkt))]
        xirr = calculate_xirr(flows)
        meta = asset.metadata_json or {}
        tier = str(meta.get("tier", "TIER_1")).upper()
        scheme_cls = str(meta.get("scheme_type", "E")).upper()
        tier_totals[tier] = tier_totals.get(tier, 0.0) + float(mkt)
        if scheme_cls in class_totals:
            class_totals[scheme_cls] += float(mkt)
        schemes.append({
            "holder_id": holder.id,
            "holder_name": holder.name,
            "pran": key[2],
            "asset_id": asset.id,
            "tx_id": txs[-1].tx_id if txs else None,
            "tx_ids": [t.tx_id for t in txs],
            "symbol": asset.symbol_or_amfi_code,
            "name": asset.name,
            "pfm": meta.get("pfm") or asset.amc_or_issuer,
            "tier": tier,
            "scheme_type": scheme_cls,
            "units": float(round(fifo.total_units, 4)),
            "latest_nav": float(round(nav, 4)),
            "latest_nav_date": nav_dt.isoformat() if nav_dt else None,
            "invested": float(round(fifo.total_cost_basis, 2)),
            "current_value": float(round(mkt, 2)),
            "gain": float(round(mkt - fifo.total_cost_basis, 2)),
            "xirr_pct": round(xirr * 100, 2) if xirr is not None else None,
        })

    nav_history: list[dict[str, Any]] = []
    if asset_ids:
        ph_rows = (
            await db.execute(
                select(PriceHistory.asset_id, PriceHistory.date, PriceHistory.price)
                .where(PriceHistory.asset_id.in_(list(asset_ids)), PriceHistory.date <= as_of)
                .order_by(PriceHistory.date)
            )
        ).all()
        name_by_id = {s["asset_id"]: s["name"] for s in schemes}
        by_asset_pts: dict[int, list[tuple[date, float]]] = defaultdict(list)
        for aid, dt, px in ph_rows:
            by_asset_pts[aid].append((dt, float(round(Decimal(str(px)), 4))))
        for aid, pts in by_asset_pts.items():
            step = max(1, len(pts) // 60)
            sampled = pts[::step]
            if pts and sampled[-1] != pts[-1]:
                sampled.append(pts[-1])
            nav_history.append({
                "asset_id": aid,
                "name": name_by_id.get(aid, f"NPS #{aid}"),
                "points": [{"date": d.isoformat(), "nav": p} for d, p in sampled],
            })

    # Simple Manual-Snapshot + XIRR NPS Accounts
    holder_map = {
        h.id: h
        for h in (
            await db.execute(select(Holder).where(Holder.user_id == current_user.id))
        ).scalars().all()
    }
    scoped_holder_ids = list(holder_map.keys()) or [-1]
    nc_stmt = (
        select(NpsContribution)
        .where(NpsContribution.holder_id.in_(scoped_holder_ids))
        .order_by(NpsContribution.date, NpsContribution.id)
    )
    nv_stmt = (
        select(NpsValuation)
        .where(NpsValuation.holder_id.in_(scoped_holder_ids))
        .order_by(NpsValuation.as_of_date, NpsValuation.id)
    )
    if holder_id is not None:
        nc_stmt = nc_stmt.where(NpsContribution.holder_id == holder_id)
        nv_stmt = nv_stmt.where(NpsValuation.holder_id == holder_id)
    n_contribs = (await db.execute(nc_stmt)).scalars().all()
    n_vals = (await db.execute(nv_stmt)).scalars().all()

    c_by_acct: dict[tuple[int, str], list[NpsContribution]] = defaultdict(list)
    v_by_acct: dict[tuple[int, str], list[NpsValuation]] = defaultdict(list)
    for c in n_contribs:
        c_by_acct[(c.holder_id, (c.pran or "DEFAULT").strip() or "DEFAULT")].append(c)
    for v in n_vals:
        v_by_acct[(v.holder_id, (v.pran or "DEFAULT").strip() or "DEFAULT")].append(v)

    acct_keys = sorted(set(c_by_acct.keys()) | set(v_by_acct.keys()), key=lambda x: (x[0], x[1]))
    simple_accounts: list[dict[str, Any]] = []
    simple_total_val = Decimal("0")
    simple_total_inv = Decimal("0")
    simple_total_ann = Decimal("0")

    for hid, pran_key in acct_keys:
        h_obj = holder_map.get(hid)
        h_name = h_obj.name if h_obj else f"Holder #{hid}"
        c_rows = c_by_acct.get((hid, pran_key), [])
        v_rows = v_by_acct.get((hid, pran_key), [])
        flows = [
            NpsFlowItem(
                id=c.id,
                date=c.date,
                amount=-Decimal(str(c.amount)) if c.entry_type.upper() == "WITHDRAWAL" else Decimal(str(c.amount)),
            )
            for c in c_rows
        ]
        snaps = [NpsValuationPoint(id=v.id, as_of_date=v.as_of_date, value=Decimal(str(v.value))) for v in v_rows]
        proj = evaluate_nps_simple(flows, snaps, as_of)
        c_notes = {c.id: (c.entry_type, c.notes) for c in c_rows}
        simple_total_val += proj.projected_value
        simple_total_inv += proj.invested
        simple_total_ann += proj.annual_interest
        simple_accounts.append({
            "holder_id": hid,
            "holder_name": h_name,
            "pran": pran_key,
            "invested": float(round(proj.invested, 2)),
            "projected_value": float(round(proj.projected_value, 2)),
            "xirr_pct": proj.xirr_pct,
            "annual_interest": float(round(proj.annual_interest, 2)),
            "latest_manual_value": float(round(proj.latest_manual_value, 2)) if proj.latest_manual_value is not None else None,
            "latest_manual_date": proj.latest_manual_date.isoformat() if proj.latest_manual_date else None,
            "is_projected": proj.is_projected,
            "contributions": [
                {
                    "id": cr.id,
                    "holder_id": hid,
                    "holder_name": h_name,
                    "pran": pran_key,
                    "date": cr.date.isoformat(),
                    "entry_type": c_notes[cr.id][0],
                    "amount": float(round(cr.amount, 2)),
                    "xirr_pct": cr.xirr_pct,
                    "annual_interest": float(round(cr.annual_interest, 2)),
                    "projected_value": float(round(cr.projected_value, 2)),
                    "notes": c_notes[cr.id][1],
                }
                for cr in proj.contribution_rows
            ],
            "valuations": [
                {
                    "id": v.id,
                    "holder_id": hid,
                    "holder_name": h_name,
                    "pran": pran_key,
                    "as_of_date": v.as_of_date.isoformat(),
                    "value": float(round(Decimal(str(v.value)), 2)),
                    "notes": v.notes,
                }
                for v in reversed(v_rows)
            ],
        })

    # Combined growth curve for Simple NPS accounts across event dates + today
    simple_timeline: list[dict[str, Any]] = []
    if acct_keys:
        ev_dates = sorted(
            {c.date for c in n_contribs if c.date <= as_of}
            | {v.as_of_date for v in n_vals if v.as_of_date <= as_of}
            | {as_of}
        )
        for dt in ev_dates:
            tot_inv_dt = Decimal("0")
            tot_val_dt = Decimal("0")
            for hid, pran_key in acct_keys:
                flows = [
                    NpsFlowItem(
                        id=c.id,
                        date=c.date,
                        amount=-Decimal(str(c.amount)) if c.entry_type.upper() == "WITHDRAWAL" else Decimal(str(c.amount)),
                    )
                    for c in c_by_acct.get((hid, pran_key), [])
                ]
                snaps = [
                    NpsValuationPoint(id=v.id, as_of_date=v.as_of_date, value=Decimal(str(v.value)))
                    for v in v_by_acct.get((hid, pran_key), [])
                ]
                res_dt = evaluate_nps_simple(flows, snaps, dt)
                tot_inv_dt += res_dt.invested
                tot_val_dt += res_dt.projected_value
            simple_timeline.append({
                "date": dt.isoformat(),
                "invested": float(round(tot_inv_dt, 2)),
                "value": float(round(tot_val_dt, 2)),
            })

    scheme_tot_val = sum(s["current_value"] for s in schemes)
    scheme_tot_inv = sum(s["invested"] for s in schemes)
    return {
        "total_value": round(scheme_tot_val + float(simple_total_val), 2),
        "total_invested": round(scheme_tot_inv + float(simple_total_inv), 2),
        "simple_total_value": float(round(simple_total_val, 2)),
        "simple_total_invested": float(round(simple_total_inv, 2)),
        "simple_annual_interest": float(round(simple_total_ann, 2)),
        "tier_split": {k: round(v, 2) for k, v in tier_totals.items()},
        "scheme_split": {k: round(v, 2) for k, v in class_totals.items()},
        "accounts": simple_accounts,
        "simple_timeline": simple_timeline,
        "schemes": schemes,
        "nav_history": nav_history,
    }


@router.post("/nps/contributions", status_code=201)
async def create_nps_contribution(
    payload: NpsContributionCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    await assert_holder_owned(db, payload.holder_id, current_user.id)
    row = NpsContribution(
        holder_id=payload.holder_id,
        pran=(payload.pran or "DEFAULT").strip() or "DEFAULT",
        date=payload.date,
        entry_type=payload.entry_type,
        amount=payload.amount,
        notes=payload.notes,
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return {"id": row.id}


@router.patch("/nps/contributions/{entry_id}")
async def update_nps_contribution(
    entry_id: int,
    payload: NpsContributionUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    row = await db.get(NpsContribution, entry_id)
    if not row:
        raise HTTPException(status_code=404, detail="NPS contribution not found")
    await assert_holder_owned(db, row.holder_id, current_user.id)
    updates = payload.model_dump(exclude_unset=True)
    if "holder_id" in updates:
        await assert_holder_owned(db, updates["holder_id"], current_user.id)
    for k, v in updates.items():
        if k == "pran" and v is not None:
            v = v.strip() or "DEFAULT"
        setattr(row, k, v)
    await db.commit()
    return {"id": row.id}


@router.delete("/nps/contributions/{entry_id}", status_code=204)
async def delete_nps_contribution(
    entry_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    row = await db.get(NpsContribution, entry_id)
    if not row:
        raise HTTPException(status_code=404, detail="NPS contribution not found")
    await assert_holder_owned(db, row.holder_id, current_user.id)
    await db.delete(row)
    await db.commit()


@router.post("/nps/valuations", status_code=201)
async def create_nps_valuation(
    payload: NpsValuationCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    await assert_holder_owned(db, payload.holder_id, current_user.id)
    pran_clean = (payload.pran or "DEFAULT").strip() or "DEFAULT"
    existing = (
        await db.execute(
            select(NpsValuation).where(
                NpsValuation.holder_id == payload.holder_id,
                NpsValuation.pran == pran_clean,
                NpsValuation.as_of_date == payload.as_of_date,
            )
        )
    ).scalar_one_or_none()
    if existing:
        existing.value = payload.value
        existing.notes = payload.notes
        row = existing
    else:
        row = NpsValuation(
            holder_id=payload.holder_id,
            pran=pran_clean,
            as_of_date=payload.as_of_date,
            value=payload.value,
            notes=payload.notes,
        )
        db.add(row)
    await db.commit()
    await db.refresh(row)
    return {"id": row.id}


@router.patch("/nps/valuations/{val_id}")
async def update_nps_valuation(
    val_id: int,
    payload: NpsValuationUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    row = await db.get(NpsValuation, val_id)
    if not row:
        raise HTTPException(status_code=404, detail="NPS valuation snapshot not found")
    await assert_holder_owned(db, row.holder_id, current_user.id)
    updates = payload.model_dump(exclude_unset=True)
    if "holder_id" in updates:
        await assert_holder_owned(db, updates["holder_id"], current_user.id)
    for k, v in updates.items():
        if k == "pran" and v is not None:
            v = v.strip() or "DEFAULT"
        setattr(row, k, v)
    await db.commit()
    return {"id": row.id}


@router.delete("/nps/valuations/{val_id}", status_code=204)
async def delete_nps_valuation(
    val_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    row = await db.get(NpsValuation, val_id)
    if not row:
        raise HTTPException(status_code=404, detail="NPS valuation snapshot not found")
    await assert_holder_owned(db, row.holder_id, current_user.id)
    await db.delete(row)
    await db.commit()


class NpsAllocationPayload(BaseModel):
    equity_pct: float = Field(default=50.0, ge=0.0, le=100.0)
    debt_pct: float = Field(default=50.0, ge=0.0, le=100.0)
    gold_pct: float = Field(default=0.0, ge=0.0, le=100.0)


@router.get("/nps/allocation")
async def get_nps_allocation(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    setting = await db.get(AppSetting, f"nps_allocation:u{current_user.id}")
    val = setting.value_json if setting and isinstance(setting.value_json, dict) else {}
    return {
        "equity_pct": float(val.get("equity_pct", 50.0)),
        "debt_pct": float(val.get("debt_pct", 50.0)),
        "gold_pct": float(val.get("gold_pct", 0.0)),
    }


@router.put("/nps/allocation")
async def update_nps_allocation(
    payload: NpsAllocationPayload,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    total = payload.equity_pct + payload.debt_pct + payload.gold_pct
    if abs(total - 100.0) > 0.05:
        raise HTTPException(status_code=400, detail="NPS Equity + Debt + Gold % must sum to 100%")
    key = f"nps_allocation:u{current_user.id}"
    data = {"equity_pct": payload.equity_pct, "debt_pct": payload.debt_pct, "gold_pct": payload.gold_pct}
    setting = await db.get(AppSetting, key)
    if setting:
        setting.value_json = data
    else:
        db.add(AppSetting(key=key, value_json=data))
    await db.commit()
    return data


@router.put("/fy-snapshots/inflation")
async def update_fy_inflation(
    payload: FyInflationUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    key = f"india_cpi_by_fy:u{current_user.id}"
    setting = await db.get(AppSetting, key)
    if setting is None and current_user.id == 1:
        legacy = await db.get(AppSetting, "india_cpi_by_fy")
        cur = dict(legacy.value_json) if legacy and isinstance(legacy.value_json, dict) else {}
    else:
        cur = dict(setting.value_json) if setting and isinstance(setting.value_json, dict) else {}
    if payload.inflation_pct is None:
        cur.pop(payload.fy, None)
    else:
        cur[payload.fy] = round(float(payload.inflation_pct), 2)
    if setting:
        setting.value_json = cur
    else:
        db.add(AppSetting(key=key, value_json=cur))
    await db.commit()
    return {"fy": payload.fy, "inflation_pct": cur.get(payload.fy)}


# --- Loans & Prepayment Simulator ---
@router.get("/loans")
async def list_loans(
    request: Request,
    holder_id: int | None = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    hid = holder_id if isinstance(holder_id, int) else None
    if hid is not None:
        await assert_holder_owned(db, hid, current_user.id)
    return await serve_cached_json(
        request,
        db,
        namespace="wealth_loans",
        user_id=current_user.id,
        params={"holder_id": hid},
        compute_fn=lambda: _list_loans_uncached(hid, current_user, db),
    )


async def _list_loans_uncached(
    holder_id: int | None,
    current_user: User,
    db: AsyncSession,
) -> dict:
    as_of = today_ist()
    stmt = (
        select(Loan, Holder)
        .join(Holder, Loan.holder_id == Holder.id)
        .where(Holder.user_id == current_user.id)
    )
    if holder_id is not None:
        stmt = stmt.where(Loan.holder_id == holder_id)
    rows = (await db.execute(stmt)).all()
    loan_ids = [ln.id for ln, _ in rows] or [-1]
    rates = (
        await db.execute(
            select(LoanRateChange).where(LoanRateChange.loan_id.in_(loan_ids)).order_by(LoanRateChange.effective_date)
        )
    ).scalars().all()
    prepays = (
        await db.execute(
            select(LoanPrepayment).where(LoanPrepayment.loan_id.in_(loan_ids)).order_by(LoanPrepayment.date)
        )
    ).scalars().all()

    items = []
    for ln, holder in rows:
        ln_rcs = [r for r in rates if r.loan_id == ln.id]
        ln_pps = [p for p in prepays if p.loan_id == ln.id]
        rc = [(r.effective_date, r.interest_rate) for r in ln_rcs]
        pp = [(p.date, p.amount, p.mode) for p in ln_pps]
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
        emi = float(ln.emi_amount) if ln.emi_amount else compute_emi(float(ln.principal), float(ln.interest_rate), ln.tenure_months)
        cum_int = Decimal("0")
        schedule_rows = []
        for row in sim.schedule:
            cum_int += row.interest_paid
            schedule_rows.append({
                "month": row.month_index,
                "date": row.date.isoformat(),
                "rate_pct": float(row.interest_rate_pct),
                "opening": float(row.opening_balance),
                "emi": float(row.emi),
                "interest": float(row.interest_paid),
                "principal": float(row.principal_paid),
                "prepayment": float(row.prepayment),
                "closing": float(row.closing_balance),
                "cumulative_interest": float(round(cum_int, 2)),
            })
        principal_paid_to_date = max(0.0, float(ln.principal) - float(sim.outstanding_on_eval_date))
        items.append({
            "id": ln.id,
            "holder_id": ln.holder_id,
            "holder_name": holder.name,
            "loan_type": ln.loan_type,
            "lender": ln.lender,
            "account_ref": ln.account_ref,
            "principal": float(round(Decimal(str(ln.principal)), 2)),
            "initial_rate": float(ln.interest_rate),
            "interest_rate": float(rc[-1][1]) if rc else float(ln.interest_rate),
            "start_date": ln.start_date.isoformat(),
            "first_emi_date": ln.first_emi_date.isoformat() if ln.first_emi_date else (sim.schedule[0].date.isoformat() if sim.schedule else None),
            "emi_day": ln.emi_day,
            "tenure_months": ln.tenure_months,
            "rate_reset_mode": ln.rate_reset_mode,
            "emi": round(emi, 2),
            "outstanding": float(sim.outstanding_on_eval_date),
            "principal_paid_to_date": round(principal_paid_to_date, 2),
            "total_interest": float(sim.total_interest),
            "payoff_months": sim.payoff_months,
            "payoff_date": sim.payoff_date.isoformat(),
            "is_closed": ln.is_closed,
            "rate_changes": [
                {"id": r.id, "effective_date": r.effective_date.isoformat(), "interest_rate": float(r.interest_rate)}
                for r in ln_rcs
            ],
            "prepayments": [
                {"id": p.id, "date": p.date.isoformat(), "amount": float(p.amount), "mode": p.mode}
                for p in ln_pps
            ],
            "schedule_preview": schedule_rows,
        })
    return {"loans": items, "total_outstanding": round(sum(i["outstanding"] for i in items if not i["is_closed"]), 2)}


@router.post("/loans", status_code=201)
async def create_loan(
    payload: LoanCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    await assert_holder_owned(db, payload.holder_id, current_user.id)
    data = payload.model_dump()
    if data.get("emi_amount") is None:
        emi = compute_emi(float(payload.principal), float(payload.interest_rate), payload.tenure_months)
        data["emi_amount"] = Decimal(str(round(emi, 2)))
    ln = Loan(**data)
    db.add(ln)
    await db.commit()
    await db.refresh(ln)
    return {"id": ln.id, "emi_amount": float(ln.emi_amount or 0)}


@router.patch("/loans/{loan_id}")
async def update_loan(
    loan_id: int,
    payload: LoanUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    ln = await db.get(Loan, loan_id)
    if not ln:
        raise HTTPException(status_code=404, detail="Loan not found")
    await assert_holder_owned(db, ln.holder_id, current_user.id)
    updates = payload.model_dump(exclude_unset=True)
    if "holder_id" in updates:
        await assert_holder_owned(db, updates["holder_id"], current_user.id)
    for k, v in updates.items():
        setattr(ln, k, v)
    if "emi_amount" not in updates:
        ln.emi_amount = Decimal(str(round(compute_emi(float(ln.principal), float(ln.interest_rate), ln.tenure_months), 2)))
    await db.commit()
    return {"id": ln.id, "emi_amount": float(ln.emi_amount or 0)}


@router.delete("/loans/{loan_id}", status_code=204)
async def delete_loan(
    loan_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    ln = await db.get(Loan, loan_id)
    if not ln:
        raise HTTPException(status_code=404, detail="Loan not found")
    await assert_holder_owned(db, ln.holder_id, current_user.id)
    await db.execute(delete(LoanRateChange).where(LoanRateChange.loan_id == loan_id))
    await db.execute(delete(LoanPrepayment).where(LoanPrepayment.loan_id == loan_id))
    await db.delete(ln)
    await db.commit()


@router.post("/loans/{loan_id}/rate-changes", status_code=201)
async def add_loan_rate_change(
    loan_id: int,
    payload: LoanRateChangeCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    ln = await db.get(Loan, loan_id)
    if not ln:
        raise HTTPException(status_code=404, detail="Loan not found")
    await assert_holder_owned(db, ln.holder_id, current_user.id)
    rc = LoanRateChange(loan_id=loan_id, **payload.model_dump())
    db.add(rc)
    await db.commit()
    return {"id": rc.id}


@router.delete("/loans/{loan_id}/rate-changes/{rc_id}", status_code=204)
async def delete_loan_rate_change(
    loan_id: int,
    rc_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    ln = await db.get(Loan, loan_id)
    if not ln:
        raise HTTPException(status_code=404, detail="Loan not found")
    await assert_holder_owned(db, ln.holder_id, current_user.id)
    rc = await db.get(LoanRateChange, rc_id)
    if not rc or rc.loan_id != loan_id:
        raise HTTPException(status_code=404, detail="Rate change not found")
    await db.delete(rc)
    await db.commit()


@router.post("/loans/{loan_id}/prepayments", status_code=201)
async def add_loan_prepayment(
    loan_id: int,
    payload: LoanPrepaymentCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    ln = await db.get(Loan, loan_id)
    if not ln:
        raise HTTPException(status_code=404, detail="Loan not found")
    await assert_holder_owned(db, ln.holder_id, current_user.id)
    pp = LoanPrepayment(loan_id=loan_id, **payload.model_dump())
    db.add(pp)
    await db.commit()
    return {"id": pp.id}


@router.delete("/loans/{loan_id}/prepayments/{pp_id}", status_code=204)
async def delete_loan_prepayment(
    loan_id: int,
    pp_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    ln = await db.get(Loan, loan_id)
    if not ln:
        raise HTTPException(status_code=404, detail="Loan not found")
    await assert_holder_owned(db, ln.holder_id, current_user.id)
    pp = await db.get(LoanPrepayment, pp_id)
    if not pp or pp.loan_id != loan_id:
        raise HTTPException(status_code=404, detail="Prepayment not found")
    await db.delete(pp)
    await db.commit()


@router.post("/loans/{loan_id}/simulate")
async def run_loan_simulation(
    loan_id: int,
    payload: LoanSimulationRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    ln = await db.get(Loan, loan_id)
    if not ln:
        raise HTTPException(status_code=404, detail="Loan not found")
    await assert_holder_owned(db, ln.holder_id, current_user.id)
    as_of = today_ist()
    rc_rows = (
        await db.execute(select(LoanRateChange).where(LoanRateChange.loan_id == loan_id).order_by(LoanRateChange.effective_date))
    ).scalars().all()
    pp_rows = (
        await db.execute(select(LoanPrepayment).where(LoanPrepayment.loan_id == loan_id).order_by(LoanPrepayment.date))
    ).scalars().all()

    rc = [(r.effective_date, r.interest_rate) for r in rc_rows]
    pp = [(p.date, p.amount, p.mode) for p in pp_rows]

    baseline = simulate_loan(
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

    sim_pp = list(pp)
    if payload.lump_sum_amount > 0:
        sim_pp.append((payload.lump_sum_date or (as_of + timedelta(days=30)), payload.lump_sum_amount, payload.mode))
    if payload.extra_monthly_emi > 0:
        # Inject recurring extra monthly prepayment from next month through tenure
        for m in range(1, ln.tenure_months + 1):
            dt = as_of + timedelta(days=30 * m)
            sim_pp.append((dt, payload.extra_monthly_emi, payload.mode))

    simulated = simulate_loan(
        ln.principal,
        ln.interest_rate,
        ln.start_date,
        ln.tenure_months,
        as_of,
        rc,
        sim_pp,
        monthly_step_up_pct=payload.annual_step_up_pct,
        emi_day=ln.emi_day,
        first_emi_date=ln.first_emi_date,
        custom_emi=ln.emi_amount,
        rate_reset_mode=ln.rate_reset_mode,
    )
    interest_saved = baseline.total_interest - simulated.total_interest
    months_saved = baseline.payoff_months - simulated.payoff_months
    return {
        "baseline_total_interest": float(baseline.total_interest),
        "simulated_total_interest": float(simulated.total_interest),
        "interest_saved": float(round(interest_saved, 2)),
        "baseline_payoff_months": baseline.payoff_months,
        "simulated_payoff_months": simulated.payoff_months,
        "months_saved": months_saved,
        "baseline_payoff_date": baseline.payoff_date.isoformat(),
        "simulated_payoff_date": simulated.payoff_date.isoformat(),
    }


# --- Goals ---
@router.get("/goals")
async def list_goals(
    request: Request,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    return await serve_cached_json(
        request,
        db,
        namespace="wealth_goals",
        user_id=current_user.id,
        params={},
        compute_fn=lambda: _list_goals_uncached(current_user, db),
    )


async def _list_goals_uncached(
    current_user: User,
    db: AsyncSession,
) -> dict:
    goals = (
        await db.execute(
            select(Goal).where(Goal.user_id == current_user.id).order_by(Goal.priority, Goal.target_date)
        )
    ).scalars().all()
    goal_ids = [g.id for g in goals] or [-1]
    allocs = (await db.execute(select(GoalAllocation).where(GoalAllocation.goal_id.in_(goal_ids)))).scalars().all()
    alloc_by_goal: dict[int, list[GoalAllocation]] = defaultdict(list)
    for a in allocs:
        alloc_by_goal[a.goal_id].append(a)

    as_of = today_ist()
    user_holders = (
        await db.execute(select(Holder.id).where(Holder.user_id == current_user.id))
    ).scalars().all() or [-1]
    fds = {
        fd.id: fd
        for fd in (await db.execute(select(FixedDeposit).where(FixedDeposit.holder_id.in_(user_holders)))).scalars().all()
    }
    user_ppf_ids = (
        await db.execute(select(PpfEpfAccount.id).where(PpfEpfAccount.holder_id.in_(user_holders)))
    ).scalars().all() or [-1]
    ppfs = (await db.execute(select(PpfEpfLedger).where(PpfEpfLedger.account_id.in_(user_ppf_ids)))).scalars().all()
    ppf_bal: dict[int, Decimal] = defaultdict(Decimal)
    for e in ppfs:
        ppf_bal[e.account_id] += -Decimal(str(e.amount)) if e.entry_type == "WITHDRAWAL" else Decimal(str(e.amount))

    txs = (
        await db.execute(
            select(Transaction, Asset)
            .join(Asset, Transaction.asset_id == Asset.id)
            .where(Transaction.holder_id.in_(user_holders))
        )
    ).all()
    asset_ids = {a.id for _, a in txs}
    price_map = await _load_price_series_map(db, asset_ids)
    ibja_series = await _get_ibja_999_series(db)

    folio_values: dict[tuple[int, str], Decimal] = {}
    buckets: dict[tuple[int, int, str], tuple[Asset, list[LedgerTx]]] = {}
    for tx, asset in txs:
        key = (tx.holder_id, asset.id, tx.folio_or_ref)
        if key not in buckets:
            buckets[key] = (asset, [])
        buckets[key][1].append(
            LedgerTx(tx.id, tx.date, tx.type, Decimal(str(tx.units)), Decimal(str(tx.nav_or_price)), Decimal(str(tx.amount)), Decimal(str(tx.charges)))
        )
    for (_hid, aid, folio), (asset, ltx) in buckets.items():
        f = run_fifo(ltx, as_of_date=as_of)
        _, px = _get_asset_price_locf(asset, as_of, price_map, ibja_series)
        folio_values[(aid, folio)] = folio_values.get((aid, folio), Decimal("0")) + (f.total_units * px)

    bank_accts = {
        ba.id: ba
        for ba in (await db.execute(select(BankAccount).where(BankAccount.holder_id.in_(user_holders)))).scalars().all()
    }
    bank_ids = list(bank_accts.keys()) or [-1]
    bank_bal: dict[int, Decimal] = {}
    for mb in (
        await db.execute(
            select(ManualBalance).where(ManualBalance.account_id.in_(bank_ids)).order_by(ManualBalance.as_of_date.desc())
        )
    ).scalars().all():
        if mb.as_of_date <= as_of and mb.account_id not in bank_bal:
            bank_bal[mb.account_id] = Decimal(str(mb.balance))

    # Track total allocation % per asset across all goals to catch >100% over-allocation
    alloc_sum_by_asset: dict[tuple[str, str], float] = defaultdict(float)

    items = []
    for g in goals:
        funded = Decimal("0")
        for al in alloc_by_goal.get(g.id, []):
            pct_num = float(al.allocation_pct)
            pct = Decimal(str(al.allocation_pct)) / Decimal("100")
            if al.allocation_type == "FD" and al.fixed_deposit_id in fds:
                alloc_sum_by_asset[("FD", str(al.fixed_deposit_id))] += pct_num
                fd = fds[al.fixed_deposit_id]
                val = evaluate_fd(
                    fd.principal, fd.interest_rate, fd.start_date, fd.maturity_date, as_of,
                    fd.compounding_freq, fd.payout_type, fd.fd_type,
                    monthly_installment=fd.monthly_installment, periodic_payout=fd.periodic_payout,
                )
                funded += val.current_value * pct
            elif al.allocation_type == "PPF_EPF" and al.ppf_epf_account_id:
                alloc_sum_by_asset[("PPF_EPF", str(al.ppf_epf_account_id))] += pct_num
                funded += ppf_bal.get(al.ppf_epf_account_id, Decimal("0")) * pct
            elif al.allocation_type == "BANK_CASH" and al.bank_account_id:
                alloc_sum_by_asset[("BANK_CASH", str(al.bank_account_id))] += pct_num
                funded += bank_bal.get(al.bank_account_id, Decimal("0")) * pct
            elif al.allocation_type == "ASSET_FOLIO" and al.asset_id is not None:
                alloc_sum_by_asset[("ASSET_FOLIO", f"{al.asset_id}:{al.folio_or_ref or ''}")] += pct_num
                funded += folio_values.get((al.asset_id, al.folio_or_ref or ""), Decimal("0")) * pct

        tgt = Decimal(str(g.target_corpus))
        years_left = max(0.0, (g.target_date - as_of).days / 365.25)
        infl_target = tgt * Decimal(str(1.06 ** years_left)) if years_left > 0 else tgt
        months_left = max(1, int(round(years_left * 12)))
        shortfall = max(Decimal("0"), tgt - funded)
        infl_shortfall = max(Decimal("0"), infl_target - funded)
        # Required monthly SIP assuming 10% p.a. expected return (monthly compounding)
        r_m = 0.10 / 12.0
        if shortfall > 0 and months_left > 0:
            sip_factor = (((1.0 + r_m) ** months_left) - 1.0) / r_m
            req_sip = float(shortfall) / sip_factor if sip_factor > 0 else float(shortfall) / months_left
            req_sip_infl = float(infl_shortfall) / sip_factor if sip_factor > 0 else float(infl_shortfall) / months_left
        else:
            req_sip = 0.0
            req_sip_infl = 0.0

        pct_done = float(round((funded / tgt) * 100, 1)) if tgt > 0 else 0.0
        items.append({
            "id": g.id,
            "name": g.name,
            "target_corpus": float(round(tgt, 2)),
            "inflation_adjusted_target": float(round(infl_target, 2)),
            "target_date": g.target_date.isoformat(),
            "current_funded": float(round(funded, 2)),
            "progress_pct": min(100.0, pct_done),
            "shortfall": float(round(shortfall, 2)),
            "required_monthly_sip": round(req_sip, 0),
            "required_monthly_sip_inflation_adj": round(req_sip_infl, 0),
            "allocations_count": len(alloc_by_goal.get(g.id, [])),
        })

    over_allocated = [
        {"allocation_type": k[0], "ref": k[1], "total_pct": round(v, 1)}
        for k, v in alloc_sum_by_asset.items()
        if v > 100.01
    ]
    return {"goals": items, "over_allocated_assets": over_allocated}


@router.post("/goals", status_code=201)
async def create_goal(
    payload: GoalCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    if payload.holder_id is not None:
        await assert_holder_owned(db, payload.holder_id, current_user.id)
    g = Goal(user_id=current_user.id, **payload.model_dump())
    db.add(g)
    await db.commit()
    await db.refresh(g)
    return {"id": g.id, "name": g.name}


@router.patch("/goals/{goal_id}")
async def update_goal(
    goal_id: int,
    payload: GoalUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    g = await db.get(Goal, goal_id)
    if not g or g.user_id != current_user.id:
        raise HTTPException(status_code=404, detail="Goal not found")
    updates = payload.model_dump(exclude_unset=True)
    if updates.get("holder_id") is not None:
        await assert_holder_owned(db, updates["holder_id"], current_user.id)
    for k, v in updates.items():
        setattr(g, k, v)
    await db.commit()
    return {"id": g.id, "name": g.name}


@router.delete("/goals/{goal_id}", status_code=204)
async def delete_goal(
    goal_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    g = await db.get(Goal, goal_id)
    if not g or g.user_id != current_user.id:
        raise HTTPException(status_code=404, detail="Goal not found")
    await db.execute(delete(GoalAllocation).where(GoalAllocation.goal_id == goal_id))
    await db.delete(g)
    await db.commit()


@router.post("/goals/{goal_id}/allocations", status_code=201)
async def add_goal_allocation(
    goal_id: int,
    payload: GoalAllocationCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    g = await db.get(Goal, goal_id)
    if not g or g.user_id != current_user.id:
        raise HTTPException(status_code=404, detail="Goal not found")
    if payload.holder_id is not None:
        await assert_holder_owned(db, payload.holder_id, current_user.id)
    al = GoalAllocation(goal_id=goal_id, **payload.model_dump())
    db.add(al)
    await db.commit()
    return {"id": al.id}


# --- Nominee Registry ---
@router.get("/nominees")
async def get_nominee_matrix(
    request: Request,
    holder_id: int | None = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    hid = holder_id if isinstance(holder_id, int) else None
    if hid is not None:
        await assert_holder_owned(db, hid, current_user.id)
    return await serve_cached_json(
        request,
        db,
        namespace="wealth_nominees",
        user_id=current_user.id,
        params={"holder_id": hid},
        compute_fn=lambda: _get_nominee_matrix_uncached(hid, current_user, db),
    )


async def _get_nominee_matrix_uncached(
    holder_id: int | None,
    current_user: User,
    db: AsyncSession,
) -> dict:
    rows: list[dict[str, Any]] = []
    as_of = today_ist()
    holders = {
        h.id: h
        for h in (await db.execute(select(Holder).where(Holder.user_id == current_user.id))).scalars().all()
    }
    scoped_holder_ids = list(holders.keys()) or [-1]

    bank_accts = (await db.execute(select(BankAccount).where(BankAccount.holder_id.in_(scoped_holder_ids)))).scalars().all()
    bank_ids = [ba.id for ba in bank_accts] or [-1]
    latest_bank_bal: dict[int, Decimal] = {}
    for mb in (
        await db.execute(
            select(ManualBalance).where(ManualBalance.account_id.in_(bank_ids)).order_by(ManualBalance.as_of_date.desc())
        )
    ).scalars().all():
        if mb.as_of_date <= as_of and mb.account_id not in latest_bank_bal:
            latest_bank_bal[mb.account_id] = Decimal(str(mb.balance))

    for ba in bank_accts:
        if holder_id and ba.holder_id != holder_id:
            continue
        rows.append({
            "entity_type": "BANK_ACCOUNT",
            "entity_id": ba.id,
            "holder_name": holders.get(ba.holder_id).name if ba.holder_id in holders else "",
            "category": "Bank Account",
            "account_or_folio": f"{ba.bank_name} ({ba.account_number_masked or ba.account_type})",
            "nominee_name": ba.nominee_name,
            "value_inr": float(round(latest_bank_bal.get(ba.id, Decimal("0")), 2)),
            "is_missing": not bool((ba.nominee_name or "").strip()),
        })

    for fd in (
        await db.execute(
            select(FixedDeposit).where(FixedDeposit.holder_id.in_(scoped_holder_ids), FixedDeposit.is_closed.is_(False))
        )
    ).scalars().all():
        if holder_id and fd.holder_id != holder_id:
            continue
        fd_val = evaluate_fd(
            fd.principal, fd.interest_rate, fd.start_date, fd.maturity_date, as_of,
            fd.compounding_freq, fd.payout_type, fd.fd_type,
            monthly_installment=fd.monthly_installment, periodic_payout=fd.periodic_payout,
        )
        rows.append({
            "entity_type": "FD",
            "entity_id": fd.id,
            "holder_name": holders.get(fd.holder_id).name if fd.holder_id in holders else "",
            "category": fd.fd_type,
            "account_or_folio": f"{fd.bank} ({fd.account_ref or fd.start_date.isoformat()})",
            "nominee_name": fd.nominee,
            "value_inr": float(round(fd_val.current_value, 2)),
            "is_missing": not bool((fd.nominee or "").strip()),
        })

    ppf_accts = (await db.execute(select(PpfEpfAccount).where(PpfEpfAccount.holder_id.in_(scoped_holder_ids)))).scalars().all()
    ppf_ids = [pa.id for pa in ppf_accts] or [-1]
    ppf_bal: dict[int, Decimal] = defaultdict(Decimal)
    for e in (await db.execute(select(PpfEpfLedger).where(PpfEpfLedger.account_id.in_(ppf_ids)))).scalars().all():
        ppf_bal[e.account_id] += -Decimal(str(e.amount)) if e.entry_type == "WITHDRAWAL" else Decimal(str(e.amount))

    for pa in ppf_accts:
        if holder_id and pa.holder_id != holder_id:
            continue
        rows.append({
            "entity_type": "PPF_EPF",
            "entity_id": pa.id,
            "holder_name": holders.get(pa.holder_id).name if pa.holder_id in holders else "",
            "category": pa.account_type,
            "account_or_folio": f"{pa.institution} ({pa.account_number or 'N/A'})",
            "nominee_name": pa.nominee,
            "value_inr": float(round(ppf_bal.get(pa.id, Decimal("0")), 2)),
            "is_missing": not bool((pa.nominee or "").strip()),
        })

    # Distinct active (holder_id, asset_id, folio_or_ref) from transactions (exclude Physical Gold & exited 0-unit folios)
    tx_rows = (
        await db.execute(
            select(Transaction, Asset)
            .join(Asset, Transaction.asset_id == Asset.id)
            .where(Transaction.holder_id.in_(scoped_holder_ids), Transaction.date <= as_of)
            .order_by(Transaction.date.asc(), Transaction.id.asc())
        )
    ).all()
    folio_txs: dict[tuple[int, int, str], list[tuple[Transaction, Asset]]] = defaultdict(list)
    asset_ids: set[int] = set()
    for tx, asset in tx_rows:
        if holder_id and tx.holder_id != holder_id:
            continue
        if asset.asset_class == "PHYSICAL_GOLD":
            continue
        asset_ids.add(asset.id)
        folio_txs[(tx.holder_id, asset.id, tx.folio_or_ref)].append((tx, asset))

    price_map = await _load_price_series_map(db, asset_ids)
    ibja_series = await _get_ibja_999_series(db)

    for (h_id, _a_id, folio_ref), pair_list in folio_txs.items():
        asset = pair_list[0][1]
        ledger = [
            LedgerTx(
                tx_id=t.id,
                date=t.date,
                tx_type=t.type,
                units=Decimal(str(t.units)),
                nav_or_price=Decimal(str(t.nav_or_price)),
                amount=Decimal(str(t.amount)),
                charges=Decimal(str(t.charges)),
            )
            for t, _ in pair_list
        ]
        fifo = run_fifo(ledger, as_of_date=as_of)
        if fifo.total_units <= Decimal("1e-5"):
            continue
        _, px = _get_asset_price_locf(asset, as_of, price_map, ibja_series)
        val_inr = float(round(fifo.total_units * px, 2))
        latest_tx = pair_list[-1][0]
        nom = next(
            (t.nominee_name for t, _ in reversed(pair_list) if t.nominee_name and t.nominee_name.strip()),
            None,
        )
        rows.append({
            "entity_type": "TRANSACTION_FOLIO",
            "entity_id": latest_tx.id,
            "holder_name": holders.get(h_id).name if h_id in holders else "",
            "category": asset.asset_class,
            "account_or_folio": f"{asset.name} [{folio_ref or 'Primary'}]",
            "nominee_name": nom,
            "value_inr": val_inr,
            "is_missing": not bool((nom or "").strip()),
        })

    # Optional read-only Insurance policy nominees (only when nominee_name is recorded)
    ins_stmt = (
        select(InsurancePolicy)
        .where(
            InsurancePolicy.user_id == current_user.id,
            InsurancePolicy.status == "ACTIVE",
            InsurancePolicy.nominee_name.is_not(None),
        )
    )
    if holder_id:
        ins_stmt = ins_stmt.where(InsurancePolicy.holder_id == holder_id)
    for pol in (await db.execute(ins_stmt)).scalars().all():
        nom_clean = (pol.nominee_name or "").strip()
        if not nom_clean:
            continue
        rows.append({
            "entity_type": "INSURANCE",
            "entity_id": pol.id,
            "holder_name": holders.get(pol.holder_id).name if pol.holder_id in holders else "Family / Policyholder",
            "category": f"INSURANCE ({pol.policy_type})",
            "account_or_folio": f"{pol.policy_name} ({pol.policy_number})",
            "nominee_name": nom_clean,
            "value_inr": float(round(Decimal(str(pol.sum_insured or 0)), 2)),
            "is_missing": False,
            "read_only": True,
        })

    rows.sort(key=lambda r: (not r["is_missing"], -float(r.get("value_inr", 0)), r["holder_name"], r["category"], r["account_or_folio"]))
    missing_count = sum(1 for r in rows if r["is_missing"])
    total_unassigned_value = round(sum(float(r.get("value_inr", 0)) for r in rows if r["is_missing"]), 2)
    return {
        "entries": rows,
        "total_count": len(rows),
        "missing_count": missing_count,
        "total_unassigned_value_inr": total_unassigned_value,
    }


@router.patch("/nominees")
async def update_nominee(
    payload: NomineeUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    if payload.entity_type == "BANK_ACCOUNT":
        obj = await db.get(BankAccount, payload.entity_id)
        if not obj:
            raise HTTPException(status_code=404, detail="Bank account not found")
        await assert_holder_owned(db, obj.holder_id, current_user.id)
        obj.nominee_name = payload.nominee_name
    elif payload.entity_type == "FD":
        obj = await db.get(FixedDeposit, payload.entity_id)
        if not obj:
            raise HTTPException(status_code=404, detail="FD not found")
        await assert_holder_owned(db, obj.holder_id, current_user.id)
        obj.nominee = payload.nominee_name
    elif payload.entity_type == "PPF_EPF":
        obj = await db.get(PpfEpfAccount, payload.entity_id)
        if not obj:
            raise HTTPException(status_code=404, detail="PPF/EPF account not found")
        await assert_holder_owned(db, obj.holder_id, current_user.id)
        obj.nominee = payload.nominee_name
    else:
        tx = await db.get(Transaction, payload.entity_id)
        if not tx:
            raise HTTPException(status_code=404, detail="Transaction folio not found")
        await assert_holder_owned(db, tx.holder_id, current_user.id)
        matching = (
            await db.execute(
                select(Transaction).where(
                    Transaction.holder_id == tx.holder_id,
                    Transaction.asset_id == tx.asset_id,
                    Transaction.folio_or_ref == tx.folio_or_ref,
                )
            )
        ).scalars().all()
        for row in matching:
            row.nominee_name = payload.nominee_name
    await db.commit()
    return {"updated": True}
