from __future__ import annotations

import csv
import datetime as dt
import io
from collections import defaultdict
from decimal import Decimal, InvalidOperation
from typing import Any

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, Response, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.database import get_db
from app.engine.tax_rules import today_ist
from app.engine.vehicles import (
    FuelLogInput,
    ServiceItemInput,
    ServiceRuleInput,
    ServiceVisitInput,
    compute_effective_odometer,
    compute_rolling_km_per_day,
    evaluate_fuel_logs,
    evaluate_service_intervals,
    evaluate_vehicle_service_rules,
    resolve_fuel_math,
)
from app.models import (
    FastagLog,
    FuelLog,
    InsurancePolicy,
    ServiceLineItem,
    ServiceVisit,
    User,
    Vehicle,
    VehicleAccessory,
    VehicleNote,
    VehicleServiceRule,
    VehicleSharedReimbursement,
)
from app.services.response_cache import serve_cached_json

router = APIRouter(prefix="/vehicles", tags=["vehicles"])


class VehicleCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    registration_no: str = Field(..., min_length=1, max_length=30)
    make: str = Field(..., min_length=1, max_length=60)
    model: str = Field(..., min_length=1, max_length=60)
    year: int | None = Field(default=None, ge=1950, le=2100)
    fuel_type: str = Field(default="PETROL", pattern="^(PETROL|DIESEL|CNG|EV)$")
    tank_capacity: Decimal | None = Field(default=None, gt=0)
    purchase_date: dt.date | None = None
    purchase_odometer: Decimal = Field(default=Decimal("0"), ge=0)
    current_odometer: Decimal | None = Field(default=None, ge=0)
    current_odometer_updated_at: dt.date | None = None
    puc_expiry_date: dt.date | None = None
    puc_number: str | None = Field(default=None, max_length=60)
    rc_expiry_date: dt.date | None = None


class VehicleUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    registration_no: str | None = Field(default=None, min_length=1, max_length=30)
    make: str | None = Field(default=None, min_length=1, max_length=60)
    model: str | None = Field(default=None, min_length=1, max_length=60)
    year: int | None = Field(default=None, ge=1950, le=2100)
    fuel_type: str | None = Field(default=None, pattern="^(PETROL|DIESEL|CNG|EV)$")
    tank_capacity: Decimal | None = Field(default=None, gt=0)
    purchase_date: dt.date | None = None
    purchase_odometer: Decimal | None = Field(default=None, ge=0)
    current_odometer: Decimal | None = Field(default=None, ge=0)
    current_odometer_updated_at: dt.date | None = None
    puc_expiry_date: dt.date | None = None
    puc_number: str | None = Field(default=None, max_length=60)
    rc_expiry_date: dt.date | None = None
    is_archived: bool | None = None


class OdometerUpdate(BaseModel):
    odometer: Decimal = Field(..., ge=0)
    updated_at: dt.date | None = None


class PucUpdate(BaseModel):
    puc_expiry_date: dt.date
    puc_number: str | None = Field(default=None, max_length=60)


class ServiceRuleCreate(BaseModel):
    component_key: str = Field(..., min_length=1, max_length=60)
    label: str = Field(..., min_length=1, max_length=120)
    interval_km: int | None = Field(default=None, ge=100, le=500000)
    interval_months: int | None = Field(default=None, ge=1, le=240)
    alert_days_before: int = Field(default=90, ge=1, le=365)
    alert_km_before: int = Field(default=1000, ge=50, le=50000)
    is_active: bool = True


class ServiceRuleUpdate(BaseModel):
    component_key: str | None = Field(default=None, min_length=1, max_length=60)
    label: str | None = Field(default=None, min_length=1, max_length=120)
    interval_km: int | None = Field(default=None, ge=100, le=500000)
    interval_months: int | None = Field(default=None, ge=1, le=240)
    alert_days_before: int | None = Field(default=None, ge=1, le=365)
    alert_km_before: int | None = Field(default=None, ge=50, le=50000)
    is_active: bool | None = None


class FuelLogCreate(BaseModel):
    date: dt.date
    odometer: Decimal = Field(..., ge=0)
    litres: Decimal | None = Field(default=None, gt=0)
    total_cost: Decimal | None = Field(default=None, gt=0)
    price_per_litre: Decimal | None = Field(default=None, gt=0)
    is_full_tank: bool = True
    missed_previous_fill: bool = False
    notes: str | None = None


class FuelLogUpdate(BaseModel):
    date: dt.date | None = None
    odometer: Decimal | None = Field(default=None, ge=0)
    litres: Decimal | None = Field(default=None, gt=0)
    total_cost: Decimal | None = Field(default=None, gt=0)
    price_per_litre: Decimal | None = Field(default=None, gt=0)
    is_full_tank: bool | None = None
    missed_previous_fill: bool | None = None
    notes: str | None = None


class FastagLogCreate(BaseModel):
    date: dt.date
    entry_type: str = Field(..., pattern="^(TOLL|PARKING|ANNUAL_PASS|RECHARGE|OTHER)$")
    description: str = Field(..., min_length=1, max_length=200)
    amount: Decimal = Field(..., ge=0)
    pass_expiry_date: dt.date | None = None
    notes: str | None = None


class FastagLogUpdate(BaseModel):
    date: dt.date | None = None
    entry_type: str | None = Field(default=None, pattern="^(TOLL|PARKING|ANNUAL_PASS|RECHARGE|OTHER)$")
    description: str | None = Field(default=None, min_length=1, max_length=200)
    amount: Decimal | None = Field(default=None, ge=0)
    pass_expiry_date: dt.date | None = None
    notes: str | None = None


class ServiceItemCreate(BaseModel):
    component_key: str | None = Field(default=None, max_length=60)
    item_type: str = Field(
        default="PART",
        pattern="^(PART|LABOR|DISCOUNT|POINT_REDEMPTION|INSURANCE_CLAIM|DEDUCTIBLE|INSURANCE_RENEWAL|OTHER)$",
    )
    description: str = Field(..., min_length=1, max_length=200)
    amount: Decimal


class ServiceVisitCreate(BaseModel):
    date: dt.date
    odometer: Decimal = Field(..., ge=0)
    title: str = Field(..., min_length=1, max_length=150)
    workshop: str | None = Field(default=None, max_length=120)
    notes: str | None = None
    line_items: list[ServiceItemCreate] = Field(default_factory=list)


class ServiceVisitUpdate(BaseModel):
    date: dt.date | None = None
    odometer: Decimal | None = Field(default=None, ge=0)
    title: str | None = Field(default=None, min_length=1, max_length=150)
    workshop: str | None = Field(default=None, max_length=120)
    notes: str | None = None
    line_items: list[ServiceItemCreate] | None = None


class AccessoryCreate(BaseModel):
    item_name: str = Field(..., min_length=1, max_length=150)
    date: dt.date
    amount: Decimal = Field(..., ge=0)
    category: str | None = Field(default=None, max_length=60)
    notes: str | None = None


class AccessoryUpdate(BaseModel):
    item_name: str | None = Field(default=None, min_length=1, max_length=150)
    date: dt.date | None = None
    amount: Decimal | None = Field(default=None, ge=0)
    category: str | None = Field(default=None, max_length=60)
    notes: str | None = None


class ReimbursementCreate(BaseModel):
    date: dt.date
    payer_name: str | None = Field(default=None, max_length=120)
    description: str | None = Field(default=None, max_length=200)
    amount: Decimal = Field(..., gt=0)
    notes: str | None = None


class ReimbursementUpdate(BaseModel):
    date: dt.date | None = None
    payer_name: str | None = Field(default=None, max_length=120)
    description: str | None = Field(default=None, max_length=200)
    amount: Decimal | None = Field(default=None, gt=0)
    notes: str | None = None


class VehicleNoteCreate(BaseModel):
    title: str = Field(..., min_length=1, max_length=150)
    content: str = Field(..., min_length=1)
    tag: str | None = Field(default=None, max_length=40)
    is_pinned: bool = False


class VehicleNoteUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=150)
    content: str | None = Field(default=None, min_length=1)
    tag: str | None = Field(default=None, max_length=40)
    is_pinned: bool | None = None


async def _get_owned_vehicle(db: AsyncSession, vehicle_id: int, user_id: int) -> Vehicle:
    v = await db.get(Vehicle, vehicle_id)
    if not v or v.user_id != user_id:
        raise HTTPException(status_code=404, detail="Vehicle not found")
    return v


def _serialize_vehicle(v: Vehicle) -> dict[str, Any]:
    return {
        "id": v.id,
        "name": v.name,
        "registration_no": v.registration_no,
        "make": v.make,
        "model": v.model,
        "year": v.year,
        "fuel_type": v.fuel_type,
        "tank_capacity": float(v.tank_capacity) if v.tank_capacity is not None else None,
        "purchase_date": v.purchase_date.isoformat() if v.purchase_date else None,
        "purchase_odometer": float(v.purchase_odometer),
        "current_odometer": float(v.current_odometer) if v.current_odometer is not None else None,
        "current_odometer_updated_at": (
            v.current_odometer_updated_at.isoformat() if v.current_odometer_updated_at else None
        ),
        "puc_expiry_date": v.puc_expiry_date.isoformat() if v.puc_expiry_date else None,
        "puc_number": v.puc_number,
        "rc_expiry_date": v.rc_expiry_date.isoformat() if v.rc_expiry_date else None,
        "is_archived": v.is_archived,
    }


def _serialize_rule_prediction(p: Any) -> dict[str, Any]:
    return {
        "rule_id": p.rule_id,
        "component_key": p.component_key,
        "label": p.label,
        "last_service_date": p.last_service_date.isoformat() if p.last_service_date else None,
        "last_service_odo": float(p.last_service_odo) if p.last_service_odo is not None else None,
        "recorded_odo": float(p.recorded_odo),
        "last_odo_date": p.last_odo_date.isoformat() if p.last_odo_date else None,
        "estimated_odo_today": float(p.estimated_odo_today),
        "is_odo_stale": p.is_odo_stale,
        "km_per_day": p.km_per_day,
        "due_date_by_time": p.due_date_by_time.isoformat() if p.due_date_by_time else None,
        "due_date_by_km": p.due_date_by_km.isoformat() if p.due_date_by_km else None,
        "predicted_due_date": p.predicted_due_date.isoformat() if p.predicted_due_date else None,
        "days_until_due": p.days_until_due,
        "remaining_km": float(p.remaining_km) if p.remaining_km is not None else None,
        "trigger_reason": p.trigger_reason,
        "severity": p.severity,
        "explanation": p.explanation,
    }


async def _compute_vehicles_list(
    *,
    include_archived: bool,
    current_user: User,
    db: AsyncSession,
) -> dict[str, Any]:
    stmt = select(Vehicle).where(Vehicle.user_id == current_user.id).order_by(Vehicle.id.asc())
    if not include_archived:
        stmt = stmt.where(Vehicle.is_archived.is_(False))
    vehicles = (await db.execute(stmt)).scalars().all()
    if not vehicles:
        return {"vehicles": []}

    v_ids = [v.id for v in vehicles]
    fuels = (await db.execute(select(FuelLog).where(FuelLog.vehicle_id.in_(v_ids)))).scalars().all()
    fastags = (await db.execute(select(FastagLog).where(FastagLog.vehicle_id.in_(v_ids)))).scalars().all()
    visits = (await db.execute(select(ServiceVisit).where(ServiceVisit.vehicle_id.in_(v_ids)))).scalars().all()
    visit_ids = [sv.id for sv in visits] or [-1]
    svc_items = (await db.execute(select(ServiceLineItem).where(ServiceLineItem.visit_id.in_(visit_ids)))).scalars().all()
    accs = (await db.execute(select(VehicleAccessory).where(VehicleAccessory.vehicle_id.in_(v_ids)))).scalars().all()
    reimbs = (
        await db.execute(select(VehicleSharedReimbursement).where(VehicleSharedReimbursement.vehicle_id.in_(v_ids)))
    ).scalars().all()

    fuels_by_v: dict[int, list[FuelLog]] = defaultdict(list)
    for f in fuels:
        fuels_by_v[f.vehicle_id].append(f)
    ft_by_v: dict[int, Decimal] = defaultdict(lambda: Decimal("0"))
    for ft in fastags:
        ft_by_v[ft.vehicle_id] += Decimal(str(ft.amount))
    visits_by_v: dict[int, list[ServiceVisit]] = defaultdict(list)
    visit_to_v: dict[int, int] = {}
    for sv in visits:
        visits_by_v[sv.vehicle_id].append(sv)
        visit_to_v[sv.id] = sv.vehicle_id
    maint_by_v: dict[int, Decimal] = defaultdict(lambda: Decimal("0"))
    for it in svc_items:
        vid = visit_to_v.get(it.visit_id)
        if vid is not None:
            maint_by_v[vid] += Decimal(str(it.amount))
    acc_by_v: dict[int, Decimal] = defaultdict(lambda: Decimal("0"))
    for a in accs:
        acc_by_v[a.vehicle_id] += Decimal(str(a.amount))
    reimb_by_v: dict[int, Decimal] = defaultdict(lambda: Decimal("0"))
    for rb in reimbs:
        reimb_by_v[rb.vehicle_id] += Decimal(str(rb.amount))

    out = []
    for v in vehicles:
        v_fuels = fuels_by_v.get(v.id, [])
        v_visits = visits_by_v.get(v.id, [])
        f_inputs = [
            FuelLogInput(
                id=f.id,
                date=f.date,
                odometer=Decimal(str(f.odometer)),
                litres=Decimal(str(f.litres)),
                total_cost=Decimal(str(f.total_cost)),
                price_per_litre=Decimal(str(f.price_per_litre)),
                is_full_tank=f.is_full_tank,
                missed_previous_fill=f.missed_previous_fill,
            )
            for f in v_fuels
        ]
        _, f_sums = evaluate_fuel_logs(f_inputs)
        all_t = f_sums["all_time"][0] if f_sums["all_time"] else None

        eff_odo, last_odo_date, _ = compute_effective_odometer(
            purchase_odo=Decimal(str(v.purchase_odometer)),
            purchase_date=v.purchase_date,
            current_odo=Decimal(str(v.current_odometer)) if v.current_odometer is not None else None,
            current_odo_date=v.current_odometer_updated_at,
            fuel_logs=[(f.date, Decimal(str(f.odometer))) for f in v_fuels],
            service_visits=[(sv.date, Decimal(str(sv.odometer))) for sv in v_visits],
        )
        live_odo = eff_odo
        dist = max(Decimal("0"), live_odo - Decimal(str(v.purchase_odometer)))
        as_of = today_ist()
        readings = [(f.date, Decimal(str(f.odometer))) for f in v_fuels] + [
            (sv.date, Decimal(str(sv.odometer))) for sv in v_visits
        ]
        if v.current_odometer is not None and v.current_odometer_updated_at is not None:
            readings.append((v.current_odometer_updated_at, Decimal(str(v.current_odometer))))
        km_per_day = compute_rolling_km_per_day(readings, as_of)
        is_odo_stale = bool(last_odo_date is None or (as_of - last_odo_date).days > 14)

        fuel_tot = sum((Decimal(str(f.total_cost)) for f in v_fuels), Decimal("0"))
        gross = fuel_tot + ft_by_v[v.id] + maint_by_v[v.id] + acc_by_v[v.id]
        net = gross - reimb_by_v[v.id]

        out.append({
            **_serialize_vehicle(v),
            "live_odometer": float(round(live_odo, 1)),
            "last_odo_date": last_odo_date.isoformat() if last_odo_date else None,
            "km_per_day": km_per_day,
            "is_odo_stale": is_odo_stale,
            "distance_driven": float(round(dist, 1)),
            "weighted_mileage_kmpl": all_t.weighted_mileage_kmpl if all_t else None,
            "gross_total": float(round(gross, 2)),
            "net_total": float(round(net, 2)),
            "gross_ppkm": float(round(gross / dist, 2)) if dist > 0 else None,
            "net_ppkm": float(round(net / dist, 2)) if dist > 0 else None,
            "fuel_count": len(v_fuels),
            "service_count": len(v_visits),
        })

    return {"vehicles": out}


@router.get("")
async def list_vehicles(
    request: Request,
    include_archived: bool = Query(default=False),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    return await serve_cached_json(
        request,
        db,
        namespace="vehicles_list",
        user_id=current_user.id,
        params={"include_archived": include_archived},
        compute_fn=lambda: _compute_vehicles_list(
            include_archived=include_archived,
            current_user=current_user,
            db=db,
        ),
        persist=False,
    )


@router.post("", status_code=201)
async def create_vehicle(
    payload: VehicleCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    v = Vehicle(user_id=current_user.id, **payload.model_dump())
    db.add(v)
    await db.commit()
    await db.refresh(v)
    return _serialize_vehicle(v)


async def _compute_vehicle_detail(
    vehicle_id: int,
    current_user: User,
    db: AsyncSession,
) -> dict[str, Any]:
    v = await _get_owned_vehicle(db, vehicle_id, current_user.id)

    fuels = (await db.execute(select(FuelLog).where(FuelLog.vehicle_id == v.id))).scalars().all()
    fastags = (
        await db.execute(select(FastagLog).where(FastagLog.vehicle_id == v.id).order_by(desc(FastagLog.date), desc(FastagLog.id)))
    ).scalars().all()
    visits = (
        await db.execute(select(ServiceVisit).where(ServiceVisit.vehicle_id == v.id).order_by(desc(ServiceVisit.date), desc(ServiceVisit.id)))
    ).scalars().all()
    visit_ids = [sv.id for sv in visits] or [-1]
    svc_items = (await db.execute(select(ServiceLineItem).where(ServiceLineItem.visit_id.in_(visit_ids)))).scalars().all()
    accs = (
        await db.execute(select(VehicleAccessory).where(VehicleAccessory.vehicle_id == v.id).order_by(desc(VehicleAccessory.date), desc(VehicleAccessory.id)))
    ).scalars().all()
    reimbs = (
        await db.execute(
            select(VehicleSharedReimbursement)
            .where(VehicleSharedReimbursement.vehicle_id == v.id)
            .order_by(desc(VehicleSharedReimbursement.date), desc(VehicleSharedReimbursement.id))
        )
    ).scalars().all()
    notes = (
        await db.execute(
            select(VehicleNote)
            .where(VehicleNote.vehicle_id == v.id)
            .order_by(desc(VehicleNote.is_pinned), desc(VehicleNote.updated_at))
        )
    ).scalars().all()

    f_inputs = [
        FuelLogInput(
            id=f.id,
            date=f.date,
            odometer=Decimal(str(f.odometer)),
            litres=Decimal(str(f.litres)),
            total_cost=Decimal(str(f.total_cost)),
            price_per_litre=Decimal(str(f.price_per_litre)),
            is_full_tank=f.is_full_tank,
            missed_previous_fill=f.missed_previous_fill,
        )
        for f in fuels
    ]
    eval_rows, fuel_summaries = evaluate_fuel_logs(f_inputs)
    notes_by_fuel_id = {f.id: f.notes for f in fuels}

    monthly_chart_map: dict[str, dict[str, float]] = defaultdict(
        lambda: {"distance_km": 0.0, "litres": 0.0, "cost": 0.0}
    )
    for er in eval_rows:
        ym = er.date.strftime("%Y-%m")
        monthly_chart_map[ym]["distance_km"] += float(er.distance_km or 0)
        monthly_chart_map[ym]["litres"] += float(er.litres)
        monthly_chart_map[ym]["cost"] += float(er.total_cost)

    monthly_chart = []
    for ym in sorted(monthly_chart_map.keys()):
        m = monthly_chart_map[ym]
        monthly_chart.append({
            "year_month": ym,
            "distance_km": round(m["distance_km"], 1),
            "litres": round(m["litres"], 2),
            "cost": round(m["cost"], 2),
            "mileage_kmpl": round(m["distance_km"] / m["litres"], 2) if m["litres"] > 0 and m["distance_km"] > 0 else None,
        })

    # Service intervals
    sv_inputs = [ServiceVisitInput(id=sv.id, date=sv.date, odometer=Decimal(str(sv.odometer))) for sv in visits]
    si_inputs = [
        ServiceItemInput(
            id=it.id,
            visit_id=it.visit_id,
            component_key=it.component_key,
            item_type=it.item_type,
            description=it.description,
            amount=Decimal(str(it.amount)),
        )
        for it in svc_items
    ]
    intervals = evaluate_service_intervals(sv_inputs, si_inputs)
    items_by_visit: dict[int, list[dict[str, Any]]] = defaultdict(list)
    maint_total = Decimal("0")
    for it in svc_items:
        maint_total += Decimal(str(it.amount))
        occ = intervals.get(it.id)
        items_by_visit[it.visit_id].append({
            "id": it.id,
            "component_key": it.component_key,
            "item_type": it.item_type,
            "description": it.description,
            "amount": float(it.amount),
            "occurrence_no": occ.occurrence_no if occ else None,
            "km_since_prev": float(occ.km_since_prev) if occ and occ.km_since_prev is not None else None,
            "days_since_prev": occ.days_since_prev if occ else None,
        })

    as_of = today_ist()
    eff_odo, last_odo_date, odo_source = compute_effective_odometer(
        purchase_odo=Decimal(str(v.purchase_odometer)),
        purchase_date=v.purchase_date,
        current_odo=Decimal(str(v.current_odometer)) if v.current_odometer is not None else None,
        current_odo_date=v.current_odometer_updated_at,
        fuel_logs=[(f.date, Decimal(str(f.odometer))) for f in fuels],
        service_visits=[(sv.date, Decimal(str(sv.odometer))) for sv in visits],
    )
    live_odo = eff_odo
    dist_driven = max(Decimal("0"), live_odo - Decimal(str(v.purchase_odometer)))
    readings = [(f.date, Decimal(str(f.odometer))) for f in fuels] + [
        (sv.date, Decimal(str(sv.odometer))) for sv in visits
    ]
    if v.current_odometer is not None and v.current_odometer_updated_at is not None:
        readings.append((v.current_odometer_updated_at, Decimal(str(v.current_odometer))))
    km_per_day = compute_rolling_km_per_day(readings, as_of)
    is_odo_stale = bool(last_odo_date is None or (as_of - last_odo_date).days > 14)
    days_since_odo = max(0, (as_of - last_odo_date).days) if last_odo_date else 0
    est_odo = live_odo
    if km_per_day is not None and km_per_day > 0 and days_since_odo > 0:
        est_odo = live_odo + Decimal(str(round(km_per_day * days_since_odo, 1)))

    rule_rows = (
        await db.execute(
            select(VehicleServiceRule)
            .where(VehicleServiceRule.vehicle_id == v.id)
            .order_by(VehicleServiceRule.id.asc())
        )
    ).scalars().all()
    rule_inputs = [
        ServiceRuleInput(
            id=r.id,
            component_key=r.component_key,
            label=r.label,
            interval_km=r.interval_km,
            interval_months=r.interval_months,
            alert_days_before=r.alert_days_before,
            alert_km_before=r.alert_km_before,
            is_active=r.is_active,
        )
        for r in rule_rows
    ]
    rule_preds = evaluate_vehicle_service_rules(
        rules=rule_inputs,
        visits=sv_inputs,
        items=si_inputs,
        purchase_date=v.purchase_date,
        purchase_odo=Decimal(str(v.purchase_odometer)),
        effective_odo=live_odo,
        last_odo_date=last_odo_date,
        km_per_day=km_per_day,
        as_of=as_of,
    )
    linked_policies = (
        await db.execute(
            select(InsurancePolicy)
            .where(
                InsurancePolicy.user_id == current_user.id,
                InsurancePolicy.vehicle_id == v.id,
            )
            .order_by(InsurancePolicy.status.asc(), InsurancePolicy.expiry_date.desc())
        )
    ).scalars().all()
    linked_pol = linked_policies[0] if linked_policies else None

    visit_map = {sv.id: sv for sv in visits}
    comp_latest: dict[str, dict[str, Any]] = {}
    for it in svc_items:
        if not it.component_key or it.component_key == "oil_filter":
            continue
        occ = intervals.get(it.id)
        sv = visit_map.get(it.visit_id)
        if not occ or not sv:
            continue
        prev = comp_latest.get(it.component_key)
        if prev is None or occ.occurrence_no > prev["count"]:
            km_since = float(round(max(Decimal("0"), live_odo - Decimal(str(sv.odometer))), 1))
            comp_latest[it.component_key] = {
                "component_key": it.component_key,
                "count": occ.occurrence_no,
                "last_date": sv.date.isoformat(),
                "last_odometer": float(sv.odometer),
                "km_since_last": km_since,
            }

    fuel_total = sum((Decimal(str(f.total_cost)) for f in fuels), Decimal("0"))
    fastag_total = sum((Decimal(str(ft.amount)) for ft in fastags), Decimal("0"))
    acc_total = sum((Decimal(str(a.amount)) for a in accs), Decimal("0"))
    reimb_total = sum((Decimal(str(rb.amount)) for rb in reimbs), Decimal("0"))
    gross_total = fuel_total + fastag_total + maint_total + acc_total
    net_total = gross_total - reimb_total

    return {
        "vehicle": _serialize_vehicle(v),
        "live_odometer": float(round(live_odo, 1)),
        "last_odo_date": last_odo_date.isoformat() if last_odo_date else None,
        "odo_source": odo_source,
        "estimated_odometer": float(round(est_odo, 1)),
        "km_per_day": km_per_day,
        "is_odo_stale": is_odo_stale,
        "distance_driven": float(round(dist_driven, 1)),
        "linked_insurance": (
            {
                "id": linked_pol.id,
                "policy_name": linked_pol.policy_name,
                "insurer": linked_pol.insurer,
                "policy_number": linked_pol.policy_number,
                "sum_insured": float(round(linked_pol.sum_insured, 2)),
                "premium_amount": float(round(linked_pol.premium_amount, 2)),
                "expiry_date": linked_pol.expiry_date.isoformat(),
                "days_to_expiry": (linked_pol.expiry_date - as_of).days,
                "ncb_pct": float(linked_pol.ncb_pct) if linked_pol.ncb_pct is not None else None,
                "tpa_or_helpline": linked_pol.tpa_or_helpline,
                "status": linked_pol.status,
            }
            if linked_pol
            else None
        ),
        "service_rules": [
            {
                "id": r.id,
                "component_key": r.component_key,
                "label": r.label,
                "interval_km": r.interval_km,
                "interval_months": r.interval_months,
                "alert_days_before": r.alert_days_before,
                "alert_km_before": r.alert_km_before,
                "is_active": r.is_active,
            }
            for r in rule_rows
        ],
        "service_predictions": [_serialize_rule_prediction(p) for p in rule_preds],
        "totals": {
            "fuel_total": float(round(fuel_total, 2)),
            "fastag_total": float(round(fastag_total, 2)),
            "maintenance_total": float(round(maint_total, 2)),
            "accessories_total": float(round(acc_total, 2)),
            "gross_total": float(round(gross_total, 2)),
            "reimbursements_total": float(round(reimb_total, 2)),
            "net_total": float(round(net_total, 2)),
            "gross_ppkm": float(round(gross_total / dist_driven, 2)) if dist_driven > 0 else None,
            "net_ppkm": float(round(net_total / dist_driven, 2)) if dist_driven > 0 else None,
        },
        "fuel_summaries": {
            k: [
                {
                    "label": b.label,
                    "total_distance_km": b.total_distance_km,
                    "total_litres": b.total_litres,
                    "total_cost": b.total_cost,
                    "weighted_mileage_kmpl": b.weighted_mileage_kmpl,
                    "cost_per_km": b.cost_per_km,
                }
                for b in buckets
            ]
            for k, buckets in fuel_summaries.items()
        },
        "monthly_chart": monthly_chart,
        "fuel_logs": [
            {
                "id": er.id,
                "date": er.date.isoformat(),
                "odometer": float(er.odometer),
                "litres": float(er.litres),
                "total_cost": float(er.total_cost),
                "price_per_litre": float(er.price_per_litre),
                "is_full_tank": er.is_full_tank,
                "missed_previous_fill": er.missed_previous_fill,
                "distance_km": float(er.distance_km) if er.distance_km is not None else None,
                "mileage_kmpl": er.mileage_kmpl,
                "cost_per_km": er.cost_per_km,
                "fy": er.fy,
                "year": er.year,
                "notes": notes_by_fuel_id.get(er.id),
            }
            for er in reversed(eval_rows)
        ],
        "fastag_logs": [
            {
                "id": ft.id,
                "date": ft.date.isoformat(),
                "entry_type": ft.entry_type,
                "description": ft.description,
                "amount": float(ft.amount),
                "pass_expiry_date": ft.pass_expiry_date.isoformat() if ft.pass_expiry_date else None,
                "notes": ft.notes,
            }
            for ft in fastags
        ],
        "service_visits": [
            {
                "id": sv.id,
                "date": sv.date.isoformat(),
                "odometer": float(sv.odometer),
                "title": sv.title,
                "workshop": sv.workshop,
                "notes": sv.notes,
                "visit_total": round(sum(i["amount"] for i in items_by_visit.get(sv.id, [])), 2),
                "line_items": items_by_visit.get(sv.id, []),
            }
            for sv in visits
        ],
        "component_summary": sorted(comp_latest.values(), key=lambda x: (-x["count"], x["component_key"])),
        "accessories": [
            {
                "id": a.id,
                "item_name": a.item_name,
                "date": a.date.isoformat(),
                "amount": float(a.amount),
                "category": a.category,
                "notes": a.notes,
            }
            for a in accs
        ],
        "reimbursements": [
            {
                "id": rb.id,
                "date": rb.date.isoformat(),
                "payer_name": rb.payer_name,
                "description": rb.description,
                "amount": float(rb.amount),
                "notes": rb.notes,
            }
            for rb in reimbs
        ],
        "notes": [
            {
                "id": n.id,
                "title": n.title,
                "content": n.content,
                "tag": n.tag,
                "is_pinned": n.is_pinned,
                "updated_at": n.updated_at.isoformat(),
            }
            for n in notes
        ],
    }


@router.get("/{vehicle_id}")
async def get_vehicle_detail(
    request: Request,
    vehicle_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    return await serve_cached_json(
        request,
        db,
        namespace="vehicle_detail",
        user_id=current_user.id,
        params={"vehicle_id": vehicle_id},
        compute_fn=lambda: _compute_vehicle_detail(vehicle_id, current_user, db),
        persist=False,
    )


@router.patch("/{vehicle_id}")
async def update_vehicle(
    vehicle_id: int,
    payload: VehicleUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    v = await _get_owned_vehicle(db, vehicle_id, current_user.id)
    for k, val in payload.model_dump(exclude_unset=True).items():
        setattr(v, k, val)
    await db.commit()
    await db.refresh(v)
    return _serialize_vehicle(v)


@router.delete("/{vehicle_id}", status_code=204)
async def delete_vehicle(
    vehicle_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> None:
    v = await _get_owned_vehicle(db, vehicle_id, current_user.id)
    await db.delete(v)
    await db.commit()


@router.patch("/{vehicle_id}/odometer")
async def update_vehicle_odometer(
    vehicle_id: int,
    payload: OdometerUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    v = await _get_owned_vehicle(db, vehicle_id, current_user.id)
    v.current_odometer = payload.odometer
    v.current_odometer_updated_at = payload.updated_at or today_ist()
    await db.commit()
    await db.refresh(v)
    return _serialize_vehicle(v)


@router.patch("/{vehicle_id}/puc")
async def update_vehicle_puc(
    vehicle_id: int,
    payload: PucUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    v = await _get_owned_vehicle(db, vehicle_id, current_user.id)
    v.puc_expiry_date = payload.puc_expiry_date
    if payload.puc_number is not None:
        v.puc_number = payload.puc_number.strip() or None
    await db.commit()
    await db.refresh(v)
    return _serialize_vehicle(v)


@router.get("/{vehicle_id}/service-rules")
async def list_vehicle_service_rules(
    vehicle_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[dict[str, Any]]:
    v = await _get_owned_vehicle(db, vehicle_id, current_user.id)
    rows = (
        await db.execute(
            select(VehicleServiceRule)
            .where(VehicleServiceRule.vehicle_id == v.id)
            .order_by(VehicleServiceRule.id.asc())
        )
    ).scalars().all()
    return [
        {
            "id": r.id,
            "component_key": r.component_key,
            "label": r.label,
            "interval_km": r.interval_km,
            "interval_months": r.interval_months,
            "alert_days_before": r.alert_days_before,
            "alert_km_before": r.alert_km_before,
            "is_active": r.is_active,
        }
        for r in rows
    ]


@router.post("/{vehicle_id}/service-rules", status_code=201)
async def create_vehicle_service_rule(
    vehicle_id: int,
    payload: ServiceRuleCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    v = await _get_owned_vehicle(db, vehicle_id, current_user.id)
    if payload.interval_km is None and payload.interval_months is None:
        raise HTTPException(status_code=422, detail="Provide interval_km, interval_months, or both")
    row = VehicleServiceRule(
        vehicle_id=v.id,
        component_key=payload.component_key.strip().lower(),
        label=payload.label.strip(),
        interval_km=payload.interval_km,
        interval_months=payload.interval_months,
        alert_days_before=payload.alert_days_before,
        alert_km_before=payload.alert_km_before,
        is_active=payload.is_active,
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return {"id": row.id, "component_key": row.component_key, "label": row.label}


@router.patch("/{vehicle_id}/service-rules/{rule_id}")
async def update_vehicle_service_rule(
    vehicle_id: int,
    rule_id: int,
    payload: ServiceRuleUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    v = await _get_owned_vehicle(db, vehicle_id, current_user.id)
    row = await db.get(VehicleServiceRule, rule_id)
    if not row or row.vehicle_id != v.id:
        raise HTTPException(status_code=404, detail="Service rule not found")
    updates = payload.model_dump(exclude_unset=True)
    if "component_key" in updates and updates["component_key"]:
        updates["component_key"] = updates["component_key"].strip().lower()
    if "label" in updates and updates["label"]:
        updates["label"] = updates["label"].strip()
    for k, val in updates.items():
        setattr(row, k, val)
    await db.commit()
    return {"id": row.id, "updated": True}


@router.delete("/{vehicle_id}/service-rules/{rule_id}", status_code=204)
async def delete_vehicle_service_rule(
    vehicle_id: int,
    rule_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> None:
    v = await _get_owned_vehicle(db, vehicle_id, current_user.id)
    row = await db.get(VehicleServiceRule, rule_id)
    if not row or row.vehicle_id != v.id:
        raise HTTPException(status_code=404, detail="Service rule not found")
    await db.delete(row)
    await db.commit()


@router.post("/{vehicle_id}/fuel-logs", status_code=201)
async def add_fuel_log(
    vehicle_id: int,
    payload: FuelLogCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    v = await _get_owned_vehicle(db, vehicle_id, current_user.id)
    try:
        tot_cost, litres, ppl = resolve_fuel_math(
            total_cost=payload.total_cost,
            litres=payload.litres,
            price_per_litre=payload.price_per_litre,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    warnings: list[str] = []
    prev_logs = (
        await db.execute(select(FuelLog).where(FuelLog.vehicle_id == v.id, FuelLog.date <= payload.date))
    ).scalars().all()
    if prev_logs:
        max_prev_odo = max(Decimal(str(p.odometer)) for p in prev_logs)
        if payload.odometer <= max_prev_odo:
            warnings.append(f"Odometer ({payload.odometer}) is not greater than previous reading ({max_prev_odo}).")
    if v.tank_capacity is not None and litres > Decimal(str(v.tank_capacity)):
        warnings.append(f"Litres ({litres}) exceeds tank capacity ({v.tank_capacity} L).")

    row = FuelLog(
        vehicle_id=v.id,
        date=payload.date,
        odometer=payload.odometer,
        litres=litres,
        total_cost=tot_cost,
        price_per_litre=ppl,
        is_full_tank=payload.is_full_tank,
        missed_previous_fill=payload.missed_previous_fill,
        notes=payload.notes,
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return {"id": row.id, "warnings": warnings}


@router.patch("/{vehicle_id}/fuel-logs/{log_id}")
async def update_fuel_log(
    vehicle_id: int,
    log_id: int,
    payload: FuelLogUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    v = await _get_owned_vehicle(db, vehicle_id, current_user.id)
    row = await db.get(FuelLog, log_id)
    if not row or row.vehicle_id != v.id:
        raise HTTPException(status_code=404, detail="Fuel log not found")
    updates = payload.model_dump(exclude_unset=True)

    # If any of the 3 fuel math fields are present in the update, resolve 2-of-3 cleanly
    if any(k in updates for k in ("total_cost", "litres", "price_per_litre")):
        tc = updates.get("total_cost", row.total_cost if "total_cost" not in updates else None)
        lt = updates.get("litres", row.litres if "litres" not in updates else None)
        pp = updates.get("price_per_litre", row.price_per_litre if "price_per_litre" not in updates else None)
        try:
            tot_cost, litres, ppl = resolve_fuel_math(total_cost=tc, litres=lt, price_per_litre=pp)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        row.total_cost = tot_cost
        row.litres = litres
        row.price_per_litre = ppl

    for k in ("date", "odometer", "is_full_tank", "missed_previous_fill", "notes"):
        if k in updates:
            setattr(row, k, updates[k])

    warnings: list[str] = []
    if v.tank_capacity is not None and Decimal(str(row.litres)) > Decimal(str(v.tank_capacity)):
        warnings.append(f"Litres ({row.litres}) exceeds tank capacity ({v.tank_capacity} L).")

    await db.commit()
    await db.refresh(row)
    return {"id": row.id, "warnings": warnings}


@router.delete("/{vehicle_id}/fuel-logs/{log_id}", status_code=204)
async def delete_fuel_log(
    vehicle_id: int,
    log_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> None:
    v = await _get_owned_vehicle(db, vehicle_id, current_user.id)
    row = await db.get(FuelLog, log_id)
    if not row or row.vehicle_id != v.id:
        raise HTTPException(status_code=404, detail="Fuel log not found")
    await db.delete(row)
    await db.commit()


@router.post("/{vehicle_id}/fastag-logs", status_code=201)
async def add_fastag_log(
    vehicle_id: int,
    payload: FastagLogCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    v = await _get_owned_vehicle(db, vehicle_id, current_user.id)
    row = FastagLog(vehicle_id=v.id, **payload.model_dump())
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return {"id": row.id}


@router.patch("/{vehicle_id}/fastag-logs/{log_id}")
async def update_fastag_log(
    vehicle_id: int,
    log_id: int,
    payload: FastagLogUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    v = await _get_owned_vehicle(db, vehicle_id, current_user.id)
    row = await db.get(FastagLog, log_id)
    if not row or row.vehicle_id != v.id:
        raise HTTPException(status_code=404, detail="FASTag log not found")
    for k, val in payload.model_dump(exclude_unset=True).items():
        setattr(row, k, val)
    await db.commit()
    return {"id": row.id}


@router.delete("/{vehicle_id}/fastag-logs/{log_id}", status_code=204)
async def delete_fastag_log(
    vehicle_id: int,
    log_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> None:
    v = await _get_owned_vehicle(db, vehicle_id, current_user.id)
    row = await db.get(FastagLog, log_id)
    if not row or row.vehicle_id != v.id:
        raise HTTPException(status_code=404, detail="FASTag log not found")
    await db.delete(row)
    await db.commit()


@router.post("/{vehicle_id}/service-visits", status_code=201)
async def add_service_visit(
    vehicle_id: int,
    payload: ServiceVisitCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    v = await _get_owned_vehicle(db, vehicle_id, current_user.id)
    visit = ServiceVisit(
        vehicle_id=v.id,
        date=payload.date,
        odometer=payload.odometer,
        title=payload.title,
        workshop=payload.workshop,
        notes=payload.notes,
    )
    db.add(visit)
    await db.flush()
    for item in payload.line_items:
        db.add(
            ServiceLineItem(
                visit_id=visit.id,
                component_key=(item.component_key or "").strip().lower() or None,
                item_type=item.item_type,
                description=item.description,
                amount=item.amount,
            )
        )
    await db.commit()
    await db.refresh(visit)
    return {"id": visit.id}


@router.patch("/{vehicle_id}/service-visits/{visit_id}")
async def update_service_visit(
    vehicle_id: int,
    visit_id: int,
    payload: ServiceVisitUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    v = await _get_owned_vehicle(db, vehicle_id, current_user.id)
    visit = await db.get(ServiceVisit, visit_id)
    if not visit or visit.vehicle_id != v.id:
        raise HTTPException(status_code=404, detail="Service visit not found")
    updates = payload.model_dump(exclude_unset=True)
    line_items_payload = updates.pop("line_items", None)
    for k, val in updates.items():
        setattr(visit, k, val)
    if line_items_payload is not None:
        existing_items = (
            await db.execute(select(ServiceLineItem).where(ServiceLineItem.visit_id == visit.id))
        ).scalars().all()
        for ex in existing_items:
            await db.delete(ex)
        await db.flush()
        for item in payload.line_items or []:
            db.add(
                ServiceLineItem(
                    visit_id=visit.id,
                    component_key=(item.component_key or "").strip().lower() or None,
                    item_type=item.item_type,
                    description=item.description,
                    amount=item.amount,
                )
            )
    await db.commit()
    return {"id": visit.id}


@router.delete("/{vehicle_id}/service-visits/{visit_id}", status_code=204)
async def delete_service_visit(
    vehicle_id: int,
    visit_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> None:
    v = await _get_owned_vehicle(db, vehicle_id, current_user.id)
    row = await db.get(ServiceVisit, visit_id)
    if not row or row.vehicle_id != v.id:
        raise HTTPException(status_code=404, detail="Service visit not found")
    await db.delete(row)
    await db.commit()


@router.post("/{vehicle_id}/accessories", status_code=201)
async def add_accessory(
    vehicle_id: int,
    payload: AccessoryCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    v = await _get_owned_vehicle(db, vehicle_id, current_user.id)
    row = VehicleAccessory(vehicle_id=v.id, **payload.model_dump())
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return {"id": row.id}


@router.patch("/{vehicle_id}/accessories/{acc_id}")
async def update_accessory(
    vehicle_id: int,
    acc_id: int,
    payload: AccessoryUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    v = await _get_owned_vehicle(db, vehicle_id, current_user.id)
    row = await db.get(VehicleAccessory, acc_id)
    if not row or row.vehicle_id != v.id:
        raise HTTPException(status_code=404, detail="Accessory not found")
    for k, val in payload.model_dump(exclude_unset=True).items():
        setattr(row, k, val)
    await db.commit()
    return {"id": row.id}


@router.delete("/{vehicle_id}/accessories/{acc_id}", status_code=204)
async def delete_accessory(
    vehicle_id: int,
    acc_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> None:
    v = await _get_owned_vehicle(db, vehicle_id, current_user.id)
    row = await db.get(VehicleAccessory, acc_id)
    if not row or row.vehicle_id != v.id:
        raise HTTPException(status_code=404, detail="Accessory not found")
    await db.delete(row)
    await db.commit()


@router.post("/{vehicle_id}/reimbursements", status_code=201)
async def add_reimbursement(
    vehicle_id: int,
    payload: ReimbursementCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    v = await _get_owned_vehicle(db, vehicle_id, current_user.id)
    row = VehicleSharedReimbursement(vehicle_id=v.id, **payload.model_dump())
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return {"id": row.id}


@router.patch("/{vehicle_id}/reimbursements/{reimb_id}")
async def update_reimbursement(
    vehicle_id: int,
    reimb_id: int,
    payload: ReimbursementUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    v = await _get_owned_vehicle(db, vehicle_id, current_user.id)
    row = await db.get(VehicleSharedReimbursement, reimb_id)
    if not row or row.vehicle_id != v.id:
        raise HTTPException(status_code=404, detail="Reimbursement not found")
    for k, val in payload.model_dump(exclude_unset=True).items():
        setattr(row, k, val)
    await db.commit()
    return {"id": row.id}


@router.delete("/{vehicle_id}/reimbursements/{reimb_id}", status_code=204)
async def delete_reimbursement(
    vehicle_id: int,
    reimb_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> None:
    v = await _get_owned_vehicle(db, vehicle_id, current_user.id)
    row = await db.get(VehicleSharedReimbursement, reimb_id)
    if not row or row.vehicle_id != v.id:
        raise HTTPException(status_code=404, detail="Reimbursement not found")
    await db.delete(row)
    await db.commit()


@router.post("/{vehicle_id}/notes", status_code=201)
async def add_vehicle_note(
    vehicle_id: int,
    payload: VehicleNoteCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    v = await _get_owned_vehicle(db, vehicle_id, current_user.id)
    row = VehicleNote(vehicle_id=v.id, **payload.model_dump())
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return {"id": row.id}


@router.patch("/{vehicle_id}/notes/{note_id}")
async def update_vehicle_note(
    vehicle_id: int,
    note_id: int,
    payload: VehicleNoteUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    v = await _get_owned_vehicle(db, vehicle_id, current_user.id)
    row = await db.get(VehicleNote, note_id)
    if not row or row.vehicle_id != v.id:
        raise HTTPException(status_code=404, detail="Note not found")
    for k, val in payload.model_dump(exclude_unset=True).items():
        setattr(row, k, val)
    await db.commit()
    await db.refresh(row)
    return {"id": row.id}


@router.delete("/{vehicle_id}/notes/{note_id}", status_code=204)
async def delete_vehicle_note(
    vehicle_id: int,
    note_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> None:
    v = await _get_owned_vehicle(db, vehicle_id, current_user.id)
    row = await db.get(VehicleNote, note_id)
    if not row or row.vehicle_id != v.id:
        raise HTTPException(status_code=404, detail="Note not found")
    await db.delete(row)
    await db.commit()


@router.get("/{vehicle_id}/export-csv")
async def export_vehicle_fuel_csv(
    vehicle_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    v = await _get_owned_vehicle(db, vehicle_id, current_user.id)
    fuels = (
        await db.execute(select(FuelLog).where(FuelLog.vehicle_id == v.id).order_by(FuelLog.date.asc(), FuelLog.odometer.asc()))
    ).scalars().all()
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["date", "odometer", "litres", "total_cost", "price_per_litre", "is_full_tank", "missed_previous_fill", "notes"])
    for f in fuels:
        writer.writerow([
            f.date.isoformat(),
            float(f.odometer),
            float(f.litres),
            float(f.total_cost),
            float(f.price_per_litre),
            f.is_full_tank,
            f.missed_previous_fill,
            f.notes or "",
        ])
    buf.seek(0)
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{v.registration_no}-fuel.csv"'},
    )


@router.get("/{vehicle_id}/export-service-csv")
async def export_vehicle_service_csv(
    vehicle_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    detail = await _compute_vehicle_detail(vehicle_id=vehicle_id, current_user=current_user, db=db)
    v = detail["vehicle"]
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow([
        "date",
        "odometer",
        "visit_title",
        "workshop",
        "item_type",
        "component_key",
        "description",
        "amount",
        "occurrence_no",
        "km_since_prev",
        "days_since_prev",
    ])
    for sv in detail["service_visits"]:
        if not sv["line_items"]:
            writer.writerow([sv["date"], sv["odometer"], sv["title"], sv["workshop"] or "", "", "", "", 0, "", "", ""])
            continue
        for li in sv["line_items"]:
            writer.writerow([
                sv["date"],
                sv["odometer"],
                sv["title"],
                sv["workshop"] or "",
                li["item_type"],
                li["component_key"] or "",
                li["description"],
                li["amount"],
                li["occurrence_no"] or "",
                li["km_since_prev"] if li["km_since_prev"] is not None else "",
                li["days_since_prev"] if li["days_since_prev"] is not None else "",
            ])
    buf.seek(0)
    safe_reg = "".join(ch if ch.isalnum() or ch in ("-", "_") else "-" for ch in str(v["registration_no"])).strip("-") or "vehicle"
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{safe_reg}-service-history.csv"'},
    )


@router.post("/{vehicle_id}/fuel-logs/import-csv")
async def import_vehicle_fuel_csv(
    vehicle_id: int,
    file: UploadFile = File(...),
    dry_run: bool = Form(default=True),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    v = await _get_owned_vehicle(db, vehicle_id, current_user.id)
    raw = (await file.read()).decode("utf-8-sig", errors="replace")
    reader = csv.DictReader(io.StringIO(raw))

    def _opt_dec(val: str | None) -> Decimal | None:
        s = (val or "").strip().replace(",", "")
        return Decimal(s) if s else None

    preview: list[dict[str, Any]] = []
    errors: list[str] = []
    for idx, row in enumerate(reader, start=2):
        try:
            d = dt.date.fromisoformat((row.get("date") or "").strip())
            odo = Decimal((row.get("odometer") or "").strip().replace(",", ""))
            tot, lts, ppl = resolve_fuel_math(
                total_cost=_opt_dec(row.get("total_cost")),
                litres=_opt_dec(row.get("litres")),
                price_per_litre=_opt_dec(row.get("price_per_litre")),
            )
            full = str(row.get("is_full_tank") or "true").strip().lower() not in {"false", "0", "no"}
            missed = str(row.get("missed_previous_fill") or "false").strip().lower() in {"true", "1", "yes"}
            preview.append({
                "date": d,
                "odometer": odo,
                "litres": lts,
                "total_cost": tot,
                "price_per_litre": ppl,
                "is_full_tank": full,
                "missed_previous_fill": missed,
                "notes": (row.get("notes") or "").strip() or None,
            })
        except (ValueError, InvalidOperation, KeyError):
            errors.append(f"Row {idx}: invalid date or numeric value")

    if not dry_run and preview:
        for p in preview:
            db.add(FuelLog(vehicle_id=v.id, **p))
        await db.commit()

    return {
        "dry_run": dry_run,
        "parsed_count": len(preview),
        "errors": errors,
        "preview": [
            {
                **{k: (float(val) if isinstance(val, Decimal) else val.isoformat() if isinstance(val, dt.date) else val) for k, val in p.items()}
            }
            for p in preview[:20]
        ],
    }
