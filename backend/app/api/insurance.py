from __future__ import annotations

import csv
import datetime as dt
import io
from decimal import Decimal
from typing import Any

from dateutil.relativedelta import relativedelta
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import assert_holder_owned, get_current_user
from app.database import get_db
from app.engine.insurance import annualize_premium, evaluate_policy_status
from app.engine.tax_rules import today_ist
from app.models import Holder, InsurancePolicy, InsuranceRenewal, User, Vehicle
from app.services.response_cache import serve_cached_json

router = APIRouter(prefix="/insurance", tags=["insurance"])

_POLICY_TYPES_RE = "^(HEALTH|TERM_LIFE|LIFE_ENDOWMENT|MOTOR|HOME|PERSONAL_ACCIDENT|TRAVEL|OTHER)$"
_FREQ_RE = "^(ANNUAL|SEMI_ANNUAL|QUARTERLY|MONTHLY|SINGLE|MULTI_YEAR)$"
_STATUS_RE = "^(ACTIVE|EXPIRED|ARCHIVED)$"


class InsurancePolicyCreate(BaseModel):
    holder_id: int | None = None
    vehicle_id: int | None = None
    policy_type: str = Field(..., pattern=_POLICY_TYPES_RE)
    policy_name: str = Field(..., min_length=1, max_length=160)
    insurer: str = Field(..., min_length=1, max_length=120)
    policy_number: str = Field(..., min_length=1, max_length=100)
    covered_members: str | None = Field(default=None, max_length=240)
    sum_insured: Decimal = Field(default=Decimal("0"), ge=0)
    premium_amount: Decimal = Field(default=Decimal("0"), ge=0)
    premium_frequency: str = Field(default="ANNUAL", pattern=_FREQ_RE)
    start_date: dt.date
    expiry_date: dt.date
    grace_period_days: int = Field(default=0, ge=0, le=365)
    alert_days_before: int = Field(default=90, ge=1, le=365)
    nominee_name: str | None = Field(default=None, max_length=120)
    ncb_pct: Decimal | None = Field(default=None, ge=0, le=100)
    tpa_or_helpline: str | None = Field(default=None, max_length=200)
    notes: str | None = None


class InsurancePolicyUpdate(BaseModel):
    holder_id: int | None = None
    vehicle_id: int | None = None
    policy_type: str | None = Field(default=None, pattern=_POLICY_TYPES_RE)
    policy_name: str | None = Field(default=None, min_length=1, max_length=160)
    insurer: str | None = Field(default=None, min_length=1, max_length=120)
    policy_number: str | None = Field(default=None, min_length=1, max_length=100)
    covered_members: str | None = Field(default=None, max_length=240)
    sum_insured: Decimal | None = Field(default=None, ge=0)
    premium_amount: Decimal | None = Field(default=None, ge=0)
    premium_frequency: str | None = Field(default=None, pattern=_FREQ_RE)
    start_date: dt.date | None = None
    expiry_date: dt.date | None = None
    grace_period_days: int | None = Field(default=None, ge=0, le=365)
    alert_days_before: int | None = Field(default=None, ge=1, le=365)
    nominee_name: str | None = Field(default=None, max_length=120)
    ncb_pct: Decimal | None = Field(default=None, ge=0, le=100)
    tpa_or_helpline: str | None = Field(default=None, max_length=200)
    status: str | None = Field(default=None, pattern=_STATUS_RE)
    notes: str | None = None


class InsuranceRenewRequest(BaseModel):
    renewed_on: dt.date | None = None
    new_start_date: dt.date | None = None
    new_expiry_date: dt.date | None = None
    premium_paid: Decimal | None = Field(default=None, ge=0)
    sum_insured: Decimal | None = Field(default=None, ge=0)
    ncb_pct: Decimal | None = Field(default=None, ge=0, le=100)
    notes: str | None = None


async def _get_owned_policy(db: AsyncSession, policy_id: int, user_id: int) -> InsurancePolicy:
    row = await db.get(InsurancePolicy, policy_id)
    if not row or row.user_id != user_id:
        raise HTTPException(status_code=404, detail="Insurance policy not found")
    return row


async def _validate_links(
    db: AsyncSession,
    user_id: int,
    holder_id: int | None,
    vehicle_id: int | None,
) -> None:
    if holder_id is not None:
        await assert_holder_owned(db, holder_id, user_id)
    if vehicle_id is not None:
        v = await db.get(Vehicle, vehicle_id)
        if not v or v.user_id != user_id:
            raise HTTPException(status_code=404, detail="Linked vehicle not found")


def _serialize_policy(
    p: InsurancePolicy,
    holder_name: str | None,
    vehicle: Vehicle | None,
    renewals: list[InsuranceRenewal],
    as_of: dt.date,
) -> dict[str, Any]:
    ev = evaluate_policy_status(
        expiry_date=p.expiry_date,
        grace_period_days=p.grace_period_days,
        alert_days_before=p.alert_days_before,
        status=p.status,
        as_of=as_of,
    )
    ann_prem = annualize_premium(
        Decimal(str(p.premium_amount)),
        p.premium_frequency,
        p.start_date,
        p.expiry_date,
    )
    return {
        "id": p.id,
        "holder_id": p.holder_id,
        "holder_name": holder_name,
        "vehicle_id": p.vehicle_id,
        "vehicle_name": vehicle.name if vehicle else None,
        "vehicle_reg": vehicle.registration_no if vehicle else None,
        "policy_type": p.policy_type,
        "policy_name": p.policy_name,
        "insurer": p.insurer,
        "policy_number": p.policy_number,
        "covered_members": p.covered_members,
        "sum_insured": float(round(p.sum_insured, 2)),
        "premium_amount": float(round(p.premium_amount, 2)),
        "annualized_premium": float(ann_prem),
        "premium_frequency": p.premium_frequency,
        "start_date": p.start_date.isoformat(),
        "expiry_date": p.expiry_date.isoformat(),
        "grace_period_days": p.grace_period_days,
        "grace_end_date": ev.grace_end_date.isoformat(),
        "alert_days_before": p.alert_days_before,
        "days_to_expiry": ev.days_to_expiry,
        "effective_status": ev.effective_status,
        "status": p.status,
        "nominee_name": p.nominee_name,
        "ncb_pct": float(p.ncb_pct) if p.ncb_pct is not None else None,
        "tpa_or_helpline": p.tpa_or_helpline,
        "notes": p.notes,
        "renewals": [
            {
                "id": r.id,
                "renewed_on": r.renewed_on.isoformat(),
                "previous_expiry_date": r.previous_expiry_date.isoformat(),
                "new_start_date": r.new_start_date.isoformat(),
                "new_expiry_date": r.new_expiry_date.isoformat(),
                "premium_paid": float(round(r.premium_paid, 2)),
                "sum_insured": float(round(r.sum_insured, 2)),
                "ncb_pct": float(r.ncb_pct) if r.ncb_pct is not None else None,
                "notes": r.notes,
            }
            for r in renewals
        ],
    }


async def _compute_insurance_list(
    *,
    status: str,
    policy_type: str | None,
    holder_id: int | None,
    vehicle_id: int | None,
    q: str,
    current_user: User,
    db: AsyncSession,
) -> dict[str, Any]:
    if holder_id is not None:
        await assert_holder_owned(db, holder_id, current_user.id)

    as_of = today_ist()
    all_rows = (
        await db.execute(
            select(InsurancePolicy)
            .where(InsurancePolicy.user_id == current_user.id)
            .order_by(InsurancePolicy.expiry_date.asc(), InsurancePolicy.id.asc())
        )
    ).scalars().all()

    holders = (
        await db.execute(select(Holder).where(Holder.user_id == current_user.id).order_by(Holder.id))
    ).scalars().all()
    holder_map = {h.id: h.name for h in holders}

    vehicles = (
        await db.execute(select(Vehicle).where(Vehicle.user_id == current_user.id).order_by(Vehicle.id))
    ).scalars().all()
    vehicle_map = {v.id: v for v in vehicles}

    p_ids = [p.id for p in all_rows] or [-1]
    ren_rows = (
        await db.execute(
            select(InsuranceRenewal)
            .where(InsuranceRenewal.policy_id.in_(p_ids))
            .order_by(InsuranceRenewal.renewed_on.desc(), InsuranceRenewal.id.desc())
        )
    ).scalars().all()
    ren_by_policy: dict[int, list[InsuranceRenewal]] = {}
    for r in ren_rows:
        ren_by_policy.setdefault(r.policy_id, []).append(r)

    active_count = 0
    archived_count = 0
    annualized_prem = Decimal("0")
    expiring_90d = 0
    health_cover = Decimal("0")
    term_cover = Decimal("0")

    serialized_all: list[dict[str, Any]] = []
    for p in all_rows:
        item = _serialize_policy(
            p,
            holder_map.get(p.holder_id) if p.holder_id else None,
            vehicle_map.get(p.vehicle_id) if p.vehicle_id else None,
            ren_by_policy.get(p.id, []),
            as_of,
        )
        serialized_all.append(item)
        if p.status == "ACTIVE":
            active_count += 1
            annualized_prem += Decimal(str(item["annualized_premium"]))
            if item["days_to_expiry"] <= 90:
                expiring_90d += 1
            if p.policy_type == "HEALTH":
                health_cover += Decimal(str(item["sum_insured"]))
            elif p.policy_type == "TERM_LIFE":
                term_cover += Decimal(str(item["sum_insured"]))
        else:
            archived_count += 1

    q_low = q.strip().lower()
    filtered = []
    for item in serialized_all:
        if status == "ACTIVE" and item["status"] != "ACTIVE":
            continue
        if status == "ARCHIVED" and item["status"] == "ACTIVE":
            continue
        if policy_type and item["policy_type"] != policy_type.upper():
            continue
        if holder_id is not None and item["holder_id"] != holder_id:
            continue
        if vehicle_id is not None and item["vehicle_id"] != vehicle_id:
            continue
        if q_low and not any(
            q_low in str(item.get(f) or "").lower()
            for f in ("policy_name", "insurer", "policy_number", "covered_members", "vehicle_name", "vehicle_reg")
        ):
            continue
        filtered.append(item)

    return {
        "kpis": {
            "active_count": active_count,
            "archived_count": archived_count,
            "annualized_premium": float(round(annualized_prem, 2)),
            "expiring_90d_count": expiring_90d,
            "health_cover_total": float(round(health_cover, 2)),
            "term_cover_total": float(round(term_cover, 2)),
        },
        "policies": filtered,
        "holders": [{"id": h.id, "name": h.name, "pan": h.pan} for h in holders],
        "vehicles": [{"id": v.id, "name": v.name, "registration_no": v.registration_no} for v in vehicles],
    }


@router.get("")
async def list_insurance_policies(
    request: Request,
    status: str = Query(default="ACTIVE", pattern="^(ACTIVE|ARCHIVED|ALL)$"),
    policy_type: str | None = Query(default=None),
    holder_id: int | None = Query(default=None),
    vehicle_id: int | None = Query(default=None),
    q: str = Query(default=""),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    if holder_id is not None:
        await assert_holder_owned(db, holder_id, current_user.id)
    return await serve_cached_json(
        request,
        db,
        namespace="insurance_list",
        user_id=current_user.id,
        params={
            "status": status,
            "policy_type": policy_type,
            "holder_id": holder_id,
            "vehicle_id": vehicle_id,
            "q": q.strip().lower(),
        },
        compute_fn=lambda: _compute_insurance_list(
            status=status,
            policy_type=policy_type,
            holder_id=holder_id,
            vehicle_id=vehicle_id,
            q=q,
            current_user=current_user,
            db=db,
        ),
        persist=False,
    )


@router.post("", status_code=201)
async def create_insurance_policy(
    payload: InsurancePolicyCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    if payload.expiry_date < payload.start_date:
        raise HTTPException(status_code=422, detail="Expiry date must be on or after start date")
    await _validate_links(db, current_user.id, payload.holder_id, payload.vehicle_id)
    row = InsurancePolicy(user_id=current_user.id, **payload.model_dump())
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return {"id": row.id, "policy_name": row.policy_name}


@router.patch("/{policy_id}")
async def update_insurance_policy(
    policy_id: int,
    payload: InsurancePolicyUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    row = await _get_owned_policy(db, policy_id, current_user.id)
    updates = payload.model_dump(exclude_unset=True)
    await _validate_links(
        db,
        current_user.id,
        updates["holder_id"] if "holder_id" in updates else None,
        updates["vehicle_id"] if "vehicle_id" in updates else None,
    )
    new_start = updates.get("start_date", row.start_date)
    new_exp = updates.get("expiry_date", row.expiry_date)
    if new_exp < new_start:
        raise HTTPException(status_code=422, detail="Expiry date must be on or after start date")
    for k, v in updates.items():
        setattr(row, k, v)
    await db.commit()
    return {"id": row.id, "updated": True}


@router.delete("/{policy_id}", status_code=204)
async def delete_insurance_policy(
    policy_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> None:
    row = await _get_owned_policy(db, policy_id, current_user.id)
    await db.delete(row)
    await db.commit()


@router.post("/{policy_id}/renew")
async def renew_insurance_policy(
    policy_id: int,
    payload: InsuranceRenewRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    row = await _get_owned_policy(db, policy_id, current_user.id)
    as_of = today_ist()
    prev_exp = row.expiry_date
    new_start = payload.new_start_date or (prev_exp + dt.timedelta(days=1))
    # Default new expiry preserves policy term or adds 1 year
    if payload.new_expiry_date is not None:
        new_exp = payload.new_expiry_date
    else:
        term_days = max(1, (row.expiry_date - row.start_date).days)
        if 360 <= term_days <= 366:
            new_exp = new_start + relativedelta(years=1) - dt.timedelta(days=1)
        else:
            new_exp = new_start + dt.timedelta(days=term_days)
    if new_exp < new_start:
        raise HTTPException(status_code=422, detail="New expiry date must be on or after new start date")

    prem = payload.premium_paid if payload.premium_paid is not None else row.premium_amount
    cover = payload.sum_insured if payload.sum_insured is not None else row.sum_insured
    ncb = payload.ncb_pct if payload.ncb_pct is not None else row.ncb_pct

    db.add(
        InsuranceRenewal(
            policy_id=row.id,
            renewed_on=payload.renewed_on or as_of,
            previous_expiry_date=prev_exp,
            new_start_date=new_start,
            new_expiry_date=new_exp,
            premium_paid=prem,
            sum_insured=cover,
            ncb_pct=ncb,
            notes=payload.notes,
        )
    )
    row.start_date = new_start
    row.expiry_date = new_exp
    row.premium_amount = prem
    row.sum_insured = cover
    if ncb is not None:
        row.ncb_pct = ncb
    row.status = "ACTIVE"
    await db.commit()
    return {"id": row.id, "new_expiry_date": new_exp.isoformat()}


@router.get("/export-csv")
async def export_insurance_csv(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    data = await list_insurance_policies(status="ALL", current_user=current_user, db=db)
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow([
        "policy_type",
        "policy_name",
        "insurer",
        "policy_number",
        "holder",
        "vehicle",
        "covered_members",
        "sum_insured",
        "premium_amount",
        "premium_frequency",
        "annualized_premium",
        "start_date",
        "expiry_date",
        "days_to_expiry",
        "effective_status",
        "nominee_name",
        "ncb_pct",
        "tpa_or_helpline",
    ])
    for p in data["policies"]:
        writer.writerow([
            p["policy_type"],
            p["policy_name"],
            p["insurer"],
            p["policy_number"],
            p["holder_name"] or "",
            f"{p['vehicle_name']} ({p['vehicle_reg']})" if p["vehicle_name"] else "",
            p["covered_members"] or "",
            p["sum_insured"],
            p["premium_amount"],
            p["premium_frequency"],
            p["annualized_premium"],
            p["start_date"],
            p["expiry_date"],
            p["days_to_expiry"],
            p["effective_status"],
            p["nominee_name"] or "",
            p["ncb_pct"] if p["ncb_pct"] is not None else "",
            p["tpa_or_helpline"] or "",
        ])
    buf.seek(0)
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="koshx-insurance-policies.csv"'},
    )
