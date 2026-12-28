from __future__ import annotations

import datetime as dt
from decimal import Decimal
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import assert_holder_owned, get_current_user, require_admin
from app.database import get_db
from app.engine.tax_rules import fy_bounds, get_fy, today_ist
from app.models import FyTaxRule, Holder, RecurringIncome, TaxManualIncome, TaxPaid, User
from app.services.response_cache import serve_cached_json
from app.services.tax_center import (
    compute_capital_gains_matrix,
    compute_holder_tax_summary,
    compute_recurring_income_for_fy,
    ensure_default_fy_tax_rules,
)

router = APIRouter(prefix="/tax", tags=["tax"])


class ManualIncomeUpsert(BaseModel):
    holder_id: int
    fy: str
    savings_interest: Decimal = Decimal("0")
    salary_income: Decimal = Decimal("0")
    pension_income: Decimal = Decimal("0")
    gross_rent: Decimal = Decimal("0")
    municipal_tax: Decimal = Decimal("0")
    home_loan_interest_24b: Decimal = Decimal("0")
    is_house_self_occupied: bool = True
    other_income: Decimal = Decimal("0")
    deduction_80c: Decimal = Decimal("0")
    deduction_80d: Decimal = Decimal("0")
    deduction_80ccd_1b: Decimal = Decimal("0")
    deduction_80ccd_2: Decimal = Decimal("0")
    deduction_80tta_ttb: Decimal = Decimal("0")
    other_deductions: Decimal = Decimal("0")
    bf_stcl: Decimal = Decimal("0")
    bf_ltcl: Decimal = Decimal("0")
    notes: str | None = None


class TaxPaidCreate(BaseModel):
    holder_id: int
    fy: str
    date: dt.date
    tax_type: str = Field(pattern="^(TDS|TCS|ADVANCE_TAX|SELF_ASSESSMENT)$")
    source_or_challan: str = ""
    bsr_code: str | None = None
    amount: Decimal = Field(gt=0)
    notes: str | None = None


class TaxPaidUpdate(BaseModel):
    holder_id: int | None = None
    fy: str | None = None
    date: dt.date | None = None
    tax_type: str | None = Field(default=None, pattern="^(TDS|TCS|ADVANCE_TAX|SELF_ASSESSMENT)$")
    source_or_challan: str | None = None
    bsr_code: str | None = None
    amount: Decimal | None = Field(default=None, gt=0)
    notes: str | None = None


class FyTaxRuleUpdate(BaseModel):
    rules_json: dict[str, Any]


async def _compute_tax_rules(db: AsyncSession) -> list[dict]:
    await ensure_default_fy_tax_rules(db)
    rows = (await db.execute(select(FyTaxRule).order_by(FyTaxRule.fy))).scalars().all()
    return [{"fy": r.fy, "rules_json": r.rules_json, "updated_at": r.updated_at.isoformat()} for r in rows]


@router.get("/rules")
async def list_fy_tax_rules(
    request: Request,
    _current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    return await serve_cached_json(
        request,
        db,
        namespace="tax_rules",
        user_id=None,
        params={},
        compute_fn=lambda: _compute_tax_rules(db),
        persist=False,
    )


@router.put("/rules/{fy}")
async def update_fy_tax_rule(
    fy: str,
    payload: FyTaxRuleUpdate,
    _admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> dict:
    await ensure_default_fy_tax_rules(db)
    row = (await db.execute(select(FyTaxRule).where(FyTaxRule.fy == fy))).scalar_one_or_none()
    if row:
        row.rules_json = payload.rules_json
    else:
        row = FyTaxRule(fy=fy, rules_json=payload.rules_json)
        db.add(row)
    await db.commit()
    return {"fy": row.fy, "rules_json": row.rules_json}


@router.get("/capital-gains-matrix")
async def get_capital_gains_matrix(
    request: Request,
    holder_id: int | None = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    if holder_id is not None:
        await assert_holder_owned(db, holder_id, current_user.id)
    return await serve_cached_json(
        request,
        db,
        namespace="capital_gains_matrix",
        user_id=current_user.id,
        params={"holder_id": holder_id},
        compute_fn=lambda: compute_capital_gains_matrix(db, holder_id=holder_id, user_id=current_user.id),
    )


@router.get("/summary")
async def get_tax_summary(
    request: Request,
    holder_id: int = Query(...),
    fy: str | None = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    await assert_holder_owned(db, holder_id, current_user.id)
    return await serve_cached_json(
        request,
        db,
        namespace="tax_summary",
        user_id=current_user.id,
        params={"holder_id": holder_id, "fy": fy},
        compute_fn=lambda: compute_holder_tax_summary(db, holder_id=holder_id, fy=fy),
    )


@router.put("/manual-income")
async def upsert_manual_income(
    payload: ManualIncomeUpsert,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    await assert_holder_owned(db, payload.holder_id, current_user.id)
    existing = (
        await db.execute(
            select(TaxManualIncome).where(
                TaxManualIncome.holder_id == payload.holder_id,
                TaxManualIncome.fy == payload.fy,
            )
        )
    ).scalar_one_or_none()
    data = payload.model_dump()
    if existing:
        for k, v in data.items():
            setattr(existing, k, v)
    else:
        db.add(TaxManualIncome(**data))
    await db.commit()
    return {"saved": True, "holder_id": payload.holder_id, "fy": payload.fy}


async def _compute_taxes_paid(
    holder_id: int | None,
    fy: str | None,
    current_user: User,
    db: AsyncSession,
) -> dict:
    if holder_id is not None:
        await assert_holder_owned(db, holder_id, current_user.id)
    holders = (
        await db.execute(select(Holder).where(Holder.user_id == current_user.id).order_by(Holder.id))
    ).scalars().all()
    holder_map = {h.id: h for h in holders}
    scoped_holder_ids = [h.id for h in holders] or [-1]

    stmt = (
        select(TaxPaid)
        .where(TaxPaid.holder_id.in_(scoped_holder_ids))
        .order_by(desc(TaxPaid.fy), desc(TaxPaid.date), desc(TaxPaid.id))
    )
    if holder_id is not None:
        stmt = stmt.where(TaxPaid.holder_id == holder_id)
    if fy:
        stmt = stmt.where(TaxPaid.fy == fy)
    rows = (await db.execute(stmt)).scalars().all()

    cur_fy = get_fy(today_ist())
    cur_start_yr = int(cur_fy.replace("FY", "").strip().split("-")[0])
    default_fys = {
        f"FY {yr}-{(yr + 1) % 100:02d}"
        for yr in range(2018, cur_start_yr + 1)
    }
    all_fys_set = default_fys | {r.fy for r in rows}
    all_fys = sorted(all_fys_set, reverse=True)

    matrix_by_fy: dict[str, dict[str, Any]] = {}
    grand_by_holder: dict[str, float] = {str(h.id): 0.0 for h in holders}
    grand_total = 0.0

    for fy_label in all_fys:
        matrix_by_fy[fy_label] = {
            "fy": fy_label,
            "total": 0.0,
            "by_holder": {str(h.id): 0.0 for h in holders},
        }

    entries = []
    for r in rows:
        h = holder_map.get(r.holder_id)
        amt = float(round(Decimal(str(r.amount)), 2))
        entries.append({
            "id": r.id,
            "holder_id": r.holder_id,
            "holder_name": h.name if h else f"Holder #{r.holder_id}",
            "holder_pan": h.pan if h else "",
            "fy": r.fy,
            "date": r.date.isoformat(),
            "tax_type": r.tax_type,
            "source_or_challan": r.source_or_challan,
            "bsr_code": r.bsr_code,
            "amount": amt,
            "notes": r.notes,
        })
        m_row = matrix_by_fy[r.fy]
        hk = str(r.holder_id)
        m_row["by_holder"][hk] = round(m_row["by_holder"].get(hk, 0.0) + amt, 2)
        m_row["total"] = round(m_row["total"] + amt, 2)
        grand_by_holder[hk] = round(grand_by_holder.get(hk, 0.0) + amt, 2)
        grand_total = round(grand_total + amt, 2)

    return {
        "entries": entries,
        "holders": [{"id": h.id, "name": h.name, "pan": h.pan} for h in holders],
        "fys": all_fys,
        "matrix": list(matrix_by_fy.values()),
        "grand_total_by_holder": grand_by_holder,
        "grand_total": grand_total,
    }


@router.get("/taxes-paid")
async def list_taxes_paid(
    request: Request,
    holder_id: int | None = Query(default=None),
    fy: str | None = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    if holder_id is not None:
        await assert_holder_owned(db, holder_id, current_user.id)
    return await serve_cached_json(
        request,
        db,
        namespace="taxes_paid",
        user_id=current_user.id,
        params={"holder_id": holder_id, "fy": fy},
        compute_fn=lambda: _compute_taxes_paid(holder_id, fy, current_user, db),
        persist=False,
    )


@router.post("/taxes-paid", status_code=201)
async def create_tax_paid(
    payload: TaxPaidCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    await assert_holder_owned(db, payload.holder_id, current_user.id)
    row = TaxPaid(**payload.model_dump())
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return {"id": row.id}


@router.patch("/taxes-paid/{entry_id}")
async def update_tax_paid(
    entry_id: int,
    payload: TaxPaidUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    row = await db.get(TaxPaid, entry_id)
    if not row:
        raise HTTPException(status_code=404, detail="Tax paid entry not found")
    await assert_holder_owned(db, row.holder_id, current_user.id)
    updates = payload.model_dump(exclude_unset=True)
    if "holder_id" in updates:
        await assert_holder_owned(db, updates["holder_id"], current_user.id)
    for k, v in updates.items():
        setattr(row, k, v)
    await db.commit()
    await db.refresh(row)
    return {"id": row.id, "fy": row.fy, "holder_id": row.holder_id}


@router.delete("/taxes-paid/{entry_id}", status_code=204)
async def delete_tax_paid(
    entry_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> None:
    row = await db.get(TaxPaid, entry_id)
    if not row:
        raise HTTPException(status_code=404, detail="Tax paid entry not found")
    await assert_holder_owned(db, row.holder_id, current_user.id)
    await db.delete(row)
    await db.commit()


class RecurringIncomeCreate(BaseModel):
    holder_id: int
    title: str = Field(..., min_length=1, max_length=150)
    income_type: str = Field(default="RENT", pattern="^(RENT|PENSION|SALARY|OTHER_INCOME)$")
    frequency: str = Field(default="MONTHLY", pattern="^(MONTHLY|QUARTERLY|HALF_YEARLY|ANNUAL)$")
    amount: Decimal = Field(..., gt=0)
    start_date: dt.date
    end_date: dt.date | None = None
    is_active: bool = True
    notes: str | None = None


class RecurringIncomeUpdate(BaseModel):
    holder_id: int | None = None
    title: str | None = Field(default=None, min_length=1, max_length=150)
    income_type: str | None = Field(default=None, pattern="^(RENT|PENSION|SALARY|OTHER_INCOME)$")
    frequency: str | None = Field(default=None, pattern="^(MONTHLY|QUARTERLY|HALF_YEARLY|ANNUAL)$")
    amount: Decimal | None = Field(default=None, gt=0)
    start_date: dt.date | None = None
    end_date: dt.date | None = None
    is_active: bool | None = None
    notes: str | None = None


async def _compute_recurring_incomes(
    holder_id: int | None,
    fy: str | None,
    current_user: User,
    db: AsyncSession,
) -> dict:
    if holder_id is not None:
        await assert_holder_owned(db, holder_id, current_user.id)
    holders = (
        await db.execute(select(Holder).where(Holder.user_id == current_user.id).order_by(Holder.id))
    ).scalars().all()
    holder_map = {h.id: h for h in holders}
    scoped_holder_ids = [h.id for h in holders] or [-1]

    stmt = (
        select(RecurringIncome)
        .where(RecurringIncome.holder_id.in_(scoped_holder_ids))
        .order_by(desc(RecurringIncome.is_active), RecurringIncome.holder_id, RecurringIncome.id)
    )
    if holder_id is not None:
        stmt = stmt.where(RecurringIncome.holder_id == holder_id)
    rows = (await db.execute(stmt)).scalars().all()

    target_fy = fy or get_fy(today_ist())
    fy_start, fy_end = fy_bounds(target_fy)

    totals_by_type = {"RENT": 0.0, "PENSION": 0.0, "SALARY": 0.0, "OTHER_INCOME": 0.0}
    items = []
    for r in rows:
        h = holder_map.get(r.holder_id)
        fy_total, occ = compute_recurring_income_for_fy(r, fy_start, fy_end)
        it = (r.income_type or "OTHER_INCOME").upper()
        if it in totals_by_type:
            totals_by_type[it] = round(totals_by_type[it] + fy_total, 2)
        items.append({
            "id": r.id,
            "holder_id": r.holder_id,
            "holder_name": h.name if h else f"Holder #{r.holder_id}",
            "holder_pan": h.pan if h else "",
            "title": r.title,
            "income_type": it,
            "frequency": r.frequency,
            "amount": float(r.amount),
            "start_date": r.start_date.isoformat(),
            "end_date": r.end_date.isoformat() if r.end_date else None,
            "is_active": r.is_active,
            "notes": r.notes,
            "occurrences_in_fy": occ,
            "fy_total": fy_total,
        })

    return {
        "fy": target_fy,
        "items": items,
        "holders": [{"id": h.id, "name": h.name, "pan": h.pan} for h in holders],
        "totals_by_type": totals_by_type,
        "grand_total_fy": round(sum(totals_by_type.values()), 2),
    }


@router.get("/recurring-incomes")
async def list_recurring_incomes(
    request: Request,
    holder_id: int | None = Query(default=None),
    fy: str | None = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    if holder_id is not None:
        await assert_holder_owned(db, holder_id, current_user.id)
    return await serve_cached_json(
        request,
        db,
        namespace="recurring_incomes",
        user_id=current_user.id,
        params={"holder_id": holder_id, "fy": fy},
        compute_fn=lambda: _compute_recurring_incomes(holder_id, fy, current_user, db),
        persist=False,
    )


@router.post("/recurring-incomes", status_code=201)
async def create_recurring_income(
    payload: RecurringIncomeCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    await assert_holder_owned(db, payload.holder_id, current_user.id)
    row = RecurringIncome(**payload.model_dump())
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return {"id": row.id}


@router.patch("/recurring-incomes/{entry_id}")
async def update_recurring_income(
    entry_id: int,
    payload: RecurringIncomeUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    row = await db.get(RecurringIncome, entry_id)
    if not row:
        raise HTTPException(status_code=404, detail="Recurring income not found")
    await assert_holder_owned(db, row.holder_id, current_user.id)
    updates = payload.model_dump(exclude_unset=True)
    if "holder_id" in updates and updates["holder_id"] is not None:
        await assert_holder_owned(db, updates["holder_id"], current_user.id)
    for k, v in updates.items():
        setattr(row, k, v)
    await db.commit()
    await db.refresh(row)
    return {"id": row.id}


@router.delete("/recurring-incomes/{entry_id}", status_code=204)
async def delete_recurring_income(
    entry_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> None:
    row = await db.get(RecurringIncome, entry_id)
    if not row:
        raise HTTPException(status_code=404, detail="Recurring income not found")
    await assert_holder_owned(db, row.holder_id, current_user.id)
    await db.delete(row)
    await db.commit()
