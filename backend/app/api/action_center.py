from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from fastapi import APIRouter, Depends, Query, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import assert_holder_owned, get_current_user
from app.api.wealth import (
    _get_nominee_matrix_uncached,
    _list_bank_accounts_uncached,
    _list_fixed_deposits_uncached,
)
from app.database import get_db
from app.engine.credit_cards import MonthlyLogInput, evaluate_renewal_pacing
from app.engine.insurance import evaluate_policy_status
from app.engine.tax_rules import get_fy, now_ist, today_ist
from app.engine.vehicles import (
    ServiceItemInput,
    ServiceRuleInput,
    ServiceVisitInput,
    compute_effective_odometer,
    compute_rolling_km_per_day,
    evaluate_vehicle_service_rules,
)
from app.models import (
    AppSetting,
    CreditCard,
    CreditCardMonthlyLog,
    FastagLog,
    FuelLog,
    Holder,
    InsurancePolicy,
    ServiceLineItem,
    ServiceVisit,
    User,
    Vehicle,
    VehicleServiceRule,
)
from app.services.portfolio import compute_gold_summary, compute_ltcg_harvesting
from app.services.response_cache import serve_cached_json
from app.services.tax_center import compute_holder_tax_summary

router = APIRouter(tags=["action-center"])

DEFAULT_ALERT_PREFS: dict[str, Any] = {
    "puc_alert_days": 90,
    "fastag_alert_days": 90,
    "fd_alert_days": 30,
    "ltcg_alert_days": 60,
    "cc_alert_days": 60,
    "include_credit_cards": True,
}


class AlertReadStatePayload(BaseModel):
    alert_ids: list[str] = Field(min_length=1)


class AlertSnoozePayload(BaseModel):
    alert_ids: list[str] = Field(min_length=1)
    days: int | None = Field(default=None, ge=1, le=365)
    until_date: date | None = None


class AlertPreferencesUpdate(BaseModel):
    puc_alert_days: int = Field(default=90, ge=7, le=365)
    fastag_alert_days: int = Field(default=90, ge=7, le=365)
    fd_alert_days: int = Field(default=30, ge=7, le=180)
    ltcg_alert_days: int = Field(default=60, ge=7, le=180)
    cc_alert_days: int = Field(default=60, ge=7, le=180)
    include_credit_cards: bool = True


def _read_setting_key(user_id: int) -> str:
    return f"action_center_read:u{user_id}"


def _snooze_setting_key(user_id: int) -> str:
    return f"action_center_snooze:u{user_id}"


def _prefs_setting_key(user_id: int) -> str:
    return f"action_center_prefs:u{user_id}"


def _normalize_alert_prefs(raw: dict[str, Any] | None) -> dict[str, Any]:
    cfg = dict(DEFAULT_ALERT_PREFS)
    if isinstance(raw, dict):
        for k in ("puc_alert_days", "fastag_alert_days", "fd_alert_days", "ltcg_alert_days", "cc_alert_days"):
            if k in raw:
                try:
                    cfg[k] = max(7, min(365, int(raw[k])))
                except (TypeError, ValueError):
                    pass
        if "include_credit_cards" in raw:
            cfg["include_credit_cards"] = bool(raw["include_credit_cards"])
    return cfg


async def _get_read_map(db: AsyncSession, user_id: int) -> dict[str, str]:
    row = await db.get(AppSetting, _read_setting_key(user_id))
    if not row or not isinstance(row.value_json, dict):
        return {}
    raw = row.value_json.get("read")
    if not isinstance(raw, dict):
        return {}
    return {str(k): str(v) for k, v in raw.items() if k}


async def _set_read_map(db: AsyncSession, user_id: int, read_map: dict[str, str]) -> None:
    key = _read_setting_key(user_id)
    row = await db.get(AppSetting, key)
    payload = {"read": read_map}
    if row:
        row.value_json = payload
    else:
        db.add(AppSetting(key=key, value_json=payload))
    await db.commit()


async def _get_snooze_map(db: AsyncSession, user_id: int) -> dict[str, str]:
    row = await db.get(AppSetting, _snooze_setting_key(user_id))
    if not row or not isinstance(row.value_json, dict):
        return {}
    raw = row.value_json.get("snoozed")
    if not isinstance(raw, dict):
        return {}
    return {str(k): str(v) for k, v in raw.items() if k}


async def _set_snooze_map(db: AsyncSession, user_id: int, snooze_map: dict[str, str]) -> None:
    key = _snooze_setting_key(user_id)
    row = await db.get(AppSetting, key)
    payload = {"snoozed": snooze_map}
    if row:
        row.value_json = payload
    else:
        db.add(AppSetting(key=key, value_json=payload))
    await db.commit()


async def _get_alert_prefs(db: AsyncSession, user_id: int) -> dict[str, Any]:
    row = await db.get(AppSetting, _prefs_setting_key(user_id))
    return _normalize_alert_prefs(row.value_json if row and isinstance(row.value_json, dict) else None)


async def _compute_action_center_uncached(
    holder_id: int | None,
    current_user: User,
    db: AsyncSession,
) -> dict[str, Any]:
    if holder_id is not None:
        await assert_holder_owned(db, holder_id, current_user.id)
    as_of = today_ist()
    scope = "all" if holder_id is None else f"h{holder_id}"
    prefs = await _get_alert_prefs(db, current_user.id)
    alerts: list[dict[str, Any]] = []

    # 1. FD Maturities & DICGC ₹5L Bank Concentration Warnings
    # Use holder's effective marginal rate if a single holder is scoped, else 30% conservative default
    eff_fd_tax_rate = 0.30
    fy = get_fy(as_of)
    holders = (
        await db.execute(select(Holder).where(Holder.user_id == current_user.id))
    ).scalars().all()
    holder_name_map = {h.id: h.name for h in holders}
    scoped_holders = [h for h in holders if holder_id is None or h.id == holder_id]
    tax_summaries: dict[int, dict[str, Any]] = {}
    for h in scoped_holders:
        tax_summaries[h.id] = await compute_holder_tax_summary(db, h.id, fy=fy)
    if holder_id is not None and holder_id in tax_summaries:
        ts = tax_summaries[holder_id]
        reg = "new_regime" if ts["holder"]["default_regime"] == "NEW" else "old_regime"
        bdown = ts.get("comparison", {}).get(reg, {}).get("slab_breakdown", [])
        top_nonzero = [b["rate_pct"] for b in bdown if b.get("taxable_in_slab", 0) > 0]
        if top_nonzero:
            eff_fd_tax_rate = max(top_nonzero) / 100.0

    fds_data = await _list_fixed_deposits_uncached(
        holder_id=holder_id,
        marginal_tax_rate=eff_fd_tax_rate,
        current_user=current_user,
        db=db,
    )
    fd_days = int(prefs["fd_alert_days"])
    for fd in fds_data["deposits"]:
        if not fd["is_closed"] and 0 <= fd["days_to_maturity"] <= fd_days:
            alerts.append({
                "id": f"fd_maturity:{fd['id']}:{fd['maturity_date']}",
                "category": "FD_MATURITY",
                "severity": "rose" if fd["days_to_maturity"] <= 7 else "amber",
                "days_remaining": fd["days_to_maturity"],
                "due_date": fd["maturity_date"],
                "holder_id": fd["holder_id"],
                "title": f"FD Maturing in {fd['days_to_maturity']} days",
                "detail": f"{fd['holder_name']} — {fd['bank']} (₹{fd['maturity_value']:,.0f} on {fd['maturity_date']})",
                "href": "/fixed-deposits",
            })
    for warn in fds_data["dicgc_warnings"]:
        alerts.append({
            "id": f"dicgc:{warn['holder_id']}:{warn['bank']}",
            "category": "DICGC_LIMIT",
            "severity": "rose",
            "days_remaining": 0,
            "holder_id": warn["holder_id"],
            "title": f"DICGC ₹5L Limit Exceeded at {warn['bank']}",
            "detail": f"{warn['holder_name']} exposure ₹{warn['total_exposure']:,.0f} (excess ₹{warn['excess_above_5l']:,.0f})",
            "href": "/fixed-deposits",
        })

    # 2. SGB 5-Year Premature Redemption Windows
    gold_data = await compute_gold_summary(db, holder_id=holder_id, eval_date=as_of, user_id=current_user.id)
    for sgb in gold_data["sgb_tranches"]:
        prem_dt = date.fromisoformat(sgb["premature_redemption_start"])
        if sgb["is_premature_eligible"]:
            alerts.append({
                "id": f"sgb_eligible:{sgb['tx_id']}:{sgb['symbol']}",
                "category": "SGB_REDEMPTION",
                "severity": "emerald",
                "days_remaining": 0,
                "due_date": sgb["premature_redemption_start"],
                "holder_id": sgb.get("holder_id"),
                "title": f"SGB 5Y Redemption Eligible: {sgb['symbol']}",
                "detail": f"{sgb['holder_name']} — {sgb['grams']}g eligible since {sgb['premature_redemption_start']}",
                "href": "/gold",
            })
        elif 0 <= (prem_dt - as_of).days <= 60:
            alerts.append({
                "id": f"sgb_upcoming:{sgb['tx_id']}:{sgb['symbol']}",
                "category": "SGB_REDEMPTION",
                "severity": "amber",
                "days_remaining": (prem_dt - as_of).days,
                "due_date": sgb["premature_redemption_start"],
                "holder_id": sgb.get("holder_id"),
                "title": f"SGB 5Y Window Opening Soon: {sgb['symbol']}",
                "detail": f"Opens on {sgb['premature_redemption_start']}",
                "href": "/gold",
            })

    # 3. Upcoming LTCG Lots
    ltcg_days = int(prefs["ltcg_alert_days"])
    harv = await compute_ltcg_harvesting(
        db,
        holder_id=holder_id,
        eval_date=as_of,
        upcoming_days=ltcg_days,
        user_id=current_user.id,
    )
    if harv["upcoming_ltcg_lots"]:
        alerts.append({
            "id": f"upcoming_ltcg:{scope}",
            "category": "UPCOMING_LTCG",
            "severity": "emerald",
            "days_remaining": 30,
            "title": f"{len(harv['upcoming_ltcg_lots'])} MF Lots Turning LTCG Soon",
            "detail": f"Crossing >12 calendar months within {ltcg_days} days; ₹{harv['remaining_exemption']:,.0f} exemption headroom left",
            "href": "/mutual-funds/harvesting",
        })

    # 4. March 31 Balance Entry Reminder
    mar31 = date(as_of.year if as_of.month <= 4 else as_of.year + 1, 3, 31)
    if abs((as_of - mar31).days) <= 21:
        banks = await _list_bank_accounts_uncached(holder_id=holder_id, current_user=current_user, db=db)
        missing_mar31 = [
            a
            for a in banks["accounts"]
            if not a["latest_as_of_date"] or date.fromisoformat(a["latest_as_of_date"]) < mar31 - timedelta(days=7)
        ]
        if missing_mar31:
            alerts.append({
                "id": f"march31:{mar31.isoformat()}:{scope}",
                "category": "MARCH_31_REMINDER",
                "severity": "amber",
                "days_remaining": max(0, (mar31 - as_of).days),
                "due_date": mar31.isoformat(),
                "title": "March 31 Bank Balance Snapshot Reminder",
                "detail": f"{len(missing_mar31)} savings account(s) need March 31 closing balance logged",
                "href": "/bank-accounts",
            })

    # 5. Advance Tax Due Dates & Missing Nominees
    for h in scoped_holders:
        tax_sum = tax_summaries[h.id]
        for m in tax_sum.get("advance_tax_milestones", []):
            due_dt = date.fromisoformat(m["due_date"])
            if m["shortfall"] > 0 and (m["status"] == "DUE" or 0 <= (due_dt - as_of).days <= 21):
                alerts.append({
                    "id": f"advance_tax:{fy}:{m['milestone']}:{h.id}",
                    "category": "ADVANCE_TAX",
                    "severity": "rose" if m["status"] == "DUE" else "amber",
                    "days_remaining": (due_dt - as_of).days,
                    "due_date": m["due_date"],
                    "holder_id": h.id,
                    "title": f"Advance Tax {m['milestone']} ({h.name})",
                    "detail": f"Cumulative {m['cumulative_pct']}% shortfall: ₹{m['shortfall']:,.0f} due {m['due_date']}",
                    "href": "/tax",
                })
                break

    nom = await _get_nominee_matrix_uncached(holder_id=holder_id, current_user=current_user, db=db)
    if nom["missing_count"] > 0:
        unassigned_val = nom.get("total_unassigned_value_inr", 0)
        alerts.append({
            "id": f"nominee_missing:{scope}",
            "category": "NOMINEE_MISSING",
            "severity": "rose" if unassigned_val >= 500000 else "amber",
            "title": f"{nom['missing_count']} Account(s)/Folio(s) Missing Nominee",
            "detail": f"₹{unassigned_val:,.0f} exposed without nominee — update top-value accounts in Nominee Matrix",
            "href": "/nominees",
        })

    # 6. Insurance Renewals (Track 1 + Track 2)
    ins_stmt = select(InsurancePolicy).where(
        InsurancePolicy.user_id == current_user.id,
        InsurancePolicy.status != "ARCHIVED",
    )
    if holder_id is not None:
        ins_stmt = ins_stmt.where(InsurancePolicy.holder_id == holder_id)
    for pol in (await db.execute(ins_stmt)).scalars().all():
        ev = evaluate_policy_status(
            expiry_date=pol.expiry_date,
            grace_period_days=pol.grace_period_days,
            alert_days_before=pol.alert_days_before,
            status=pol.status,
            as_of=as_of,
        )
        if ev.effective_status in {"EXPIRED", "IN_GRACE", "EXPIRING_SOON"}:
            sev = "rose" if (ev.effective_status in {"EXPIRED", "IN_GRACE"} or ev.days_to_expiry <= 15) else "amber"
            h_lbl = holder_name_map.get(pol.holder_id) if pol.holder_id else None
            if ev.days_to_expiry < 0:
                status_txt = f"Expired {abs(ev.days_to_expiry)}d ago"
            elif ev.days_to_expiry == 0:
                status_txt = "Expires today"
            else:
                status_txt = f"Expires in {ev.days_to_expiry}d"
            alerts.append({
                "id": f"insurance:{pol.id}:{pol.expiry_date.isoformat()}",
                "category": "INSURANCE_EXPIRY",
                "severity": sev,
                "days_remaining": ev.days_to_expiry,
                "due_date": pol.expiry_date.isoformat(),
                "holder_id": pol.holder_id,
                "entity_id": pol.id,
                "title": f"{pol.policy_name} — {status_txt}",
                "detail": f"{pol.insurer} ({pol.policy_number}){f' • {h_lbl}' if h_lbl else ''} • Cover ₹{float(pol.sum_insured):,.0f}",
                "href": "/insurance",
                "quick_action": {"type": "RENEW_POLICY", "policy_id": pol.id},
            })

    # 7. Vehicles: PUC, FASTag Annual Pass & Predictive Service Intervals (Track 2)
    if holder_id is None:
        veh_rows = (
            await db.execute(
                select(Vehicle).where(Vehicle.user_id == current_user.id, Vehicle.is_archived.is_(False))
            )
        ).scalars().all()
        if veh_rows:
            v_ids = [v.id for v in veh_rows]
            fuels = (await db.execute(select(FuelLog).where(FuelLog.vehicle_id.in_(v_ids)))).scalars().all()
            fastags = (await db.execute(select(FastagLog).where(FastagLog.vehicle_id.in_(v_ids)))).scalars().all()
            visits = (await db.execute(select(ServiceVisit).where(ServiceVisit.vehicle_id.in_(v_ids)))).scalars().all()
            sv_ids = [sv.id for sv in visits] or [-1]
            items = (await db.execute(select(ServiceLineItem).where(ServiceLineItem.visit_id.in_(sv_ids)))).scalars().all()
            rules = (
                await db.execute(
                    select(VehicleServiceRule).where(
                        VehicleServiceRule.vehicle_id.in_(v_ids),
                        VehicleServiceRule.is_active.is_(True),
                    )
                )
            ).scalars().all()

            fuels_by_v: dict[int, list[FuelLog]] = {}
            for f in fuels:
                fuels_by_v.setdefault(f.vehicle_id, []).append(f)
            ft_by_v: dict[int, list[FastagLog]] = {}
            for ft in fastags:
                ft_by_v.setdefault(ft.vehicle_id, []).append(ft)
            visits_by_v: dict[int, list[ServiceVisit]] = {}
            visit_to_v: dict[int, int] = {}
            for sv in visits:
                visits_by_v.setdefault(sv.vehicle_id, []).append(sv)
                visit_to_v[sv.id] = sv.vehicle_id
            items_by_v: dict[int, list[ServiceLineItem]] = {}
            for it in items:
                vid = visit_to_v.get(it.visit_id)
                if vid is not None:
                    items_by_v.setdefault(vid, []).append(it)
            rules_by_v: dict[int, list[VehicleServiceRule]] = {}
            for rl in rules:
                rules_by_v.setdefault(rl.vehicle_id, []).append(rl)

            puc_days = int(prefs["puc_alert_days"])
            ft_days = int(prefs["fastag_alert_days"])

            for v in veh_rows:
                if v.puc_expiry_date is not None:
                    d_puc = (v.puc_expiry_date - as_of).days
                    if d_puc <= puc_days:
                        alerts.append({
                            "id": f"vehicle_puc:{v.id}:{v.puc_expiry_date.isoformat()}",
                            "category": "VEHICLE_PUC",
                            "severity": "rose" if d_puc <= 15 else "amber",
                            "days_remaining": d_puc,
                            "due_date": v.puc_expiry_date.isoformat(),
                            "entity_id": v.id,
                            "title": f"{v.name} PUC {'Expired' if d_puc < 0 else f'Due in {d_puc}d'}",
                            "detail": f"{v.registration_no} • PUC expires {v.puc_expiry_date.strftime('%d-%m-%Y')}",
                            "href": f"/vehicles/{v.id}",
                            "quick_action": {"type": "UPDATE_PUC", "vehicle_id": v.id},
                        })

                for ft in ft_by_v.get(v.id, []):
                    if ft.entry_type == "ANNUAL_PASS" and ft.pass_expiry_date is not None:
                        d_ft = (ft.pass_expiry_date - as_of).days
                        if d_ft <= ft_days:
                            alerts.append({
                                "id": f"vehicle_fastag:{ft.id}:{ft.pass_expiry_date.isoformat()}",
                                "category": "VEHICLE_FASTAG_PASS",
                                "severity": "rose" if d_ft <= 15 else "amber",
                                "days_remaining": d_ft,
                                "due_date": ft.pass_expiry_date.isoformat(),
                                "entity_id": v.id,
                                "title": f"{v.name} FASTag Pass {'Expired' if d_ft < 0 else f'Due in {d_ft}d'}",
                                "detail": f"{ft.description} • Expires {ft.pass_expiry_date.strftime('%d-%m-%Y')}",
                                "href": f"/vehicles/{v.id}?tab=fastag",
                            })

                v_rules = rules_by_v.get(v.id, [])
                if v_rules:
                    v_fuels = fuels_by_v.get(v.id, [])
                    v_visits = visits_by_v.get(v.id, [])
                    v_items = items_by_v.get(v.id, [])
                    eff_odo, last_odo_dt, _ = compute_effective_odometer(
                        purchase_odo=Decimal(str(v.purchase_odometer)),
                        purchase_date=v.purchase_date,
                        current_odo=Decimal(str(v.current_odometer)) if v.current_odometer is not None else None,
                        current_odo_date=v.current_odometer_updated_at,
                        fuel_logs=[(f.date, Decimal(str(f.odometer))) for f in v_fuels],
                        service_visits=[(sv.date, Decimal(str(sv.odometer))) for sv in v_visits],
                    )
                    readings = [(f.date, Decimal(str(f.odometer))) for f in v_fuels] + [
                        (sv.date, Decimal(str(sv.odometer))) for sv in v_visits
                    ]
                    if v.current_odometer is not None and v.current_odometer_updated_at is not None:
                        readings.append((v.current_odometer_updated_at, Decimal(str(v.current_odometer))))
                    km_per_day = compute_rolling_km_per_day(readings, as_of)
                    preds = evaluate_vehicle_service_rules(
                        rules=[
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
                            for r in v_rules
                        ],
                        visits=[ServiceVisitInput(id=sv.id, date=sv.date, odometer=Decimal(str(sv.odometer))) for sv in v_visits],
                        items=[
                            ServiceItemInput(
                                id=it.id,
                                visit_id=it.visit_id,
                                component_key=it.component_key,
                                item_type=it.item_type,
                                description=it.description,
                                amount=Decimal(str(it.amount)),
                            )
                            for it in v_items
                        ],
                        purchase_date=v.purchase_date,
                        purchase_odo=Decimal(str(v.purchase_odometer)),
                        effective_odo=eff_odo,
                        last_odo_date=last_odo_dt,
                        km_per_day=km_per_day,
                        as_of=as_of,
                    )
                    for pr in preds:
                        if pr.severity in {"rose", "amber"}:
                            due_tag = pr.predicted_due_date.isoformat() if pr.predicted_due_date else "due"
                            alerts.append({
                                "id": f"vehicle_service:{v.id}:{pr.rule_id}:{due_tag}",
                                "category": "VEHICLE_SERVICE",
                                "severity": pr.severity,
                                "days_remaining": pr.days_until_due,
                                "due_date": pr.predicted_due_date.isoformat() if pr.predicted_due_date else None,
                                "entity_id": v.id,
                                "is_odo_stale": pr.is_odo_stale,
                                "title": f"{v.name}: {pr.label} {'Overdue' if pr.severity == 'rose' else 'Due Soon'}",
                                "detail": pr.explanation,
                                "href": f"/vehicles/{v.id}?tab=service",
                                "quick_action": {
                                    "type": "UPDATE_ODO_OR_SERVICE",
                                    "vehicle_id": v.id,
                                    "component_key": pr.component_key,
                                    "recorded_odo": float(pr.recorded_odo),
                                },
                            })

    # 8. Credit Cards: Upcoming Waiver Pacing (optional/toggleable)
    if prefs.get("include_credit_cards", True):
        cc_stmt = select(CreditCard).where(
            CreditCard.user_id == current_user.id,
            CreditCard.status == "ACTIVE",
            CreditCard.is_ltf.is_(False),
        )
        if holder_id is not None:
            cc_stmt = cc_stmt.where(CreditCard.holder_id == holder_id)
        cc_rows = (await db.execute(cc_stmt)).scalars().all()
        cc_ids = [c.id for c in cc_rows] or [-1]
        cc_logs = (
            await db.execute(select(CreditCardMonthlyLog).where(CreditCardMonthlyLog.card_id.in_(cc_ids)))
        ).scalars().all()
        logs_by_c: dict[int, list[MonthlyLogInput]] = {}
        for lg in cc_logs:
            logs_by_c.setdefault(lg.card_id, []).append(
                MonthlyLogInput(year_month=lg.year_month, total_debits=Decimal(str(lg.total_debits)))
            )
        cc_days = int(prefs["cc_alert_days"])
        for c in cc_rows:
            if not c.annual_waiver_target or c.annual_waiver_target <= 0:
                continue
            pacing = evaluate_renewal_pacing(
                issuance_or_renewal_date=c.issuance_or_renewal_date,
                as_of=as_of,
                is_ltf=c.is_ltf,
                annual_fee=Decimal(str(c.annual_fee)),
                include_gst_on_fee=c.include_gst_on_fee,
                annual_waiver_target=Decimal(str(c.annual_waiver_target)),
                logs=logs_by_c.get(c.id, []),
                status=c.status,
            )
            d_ren = (pacing.cycle_end - as_of).days
            if pacing.remaining_waiver_spend > 0 and 0 <= d_ren <= cc_days:
                alerts.append({
                    "id": f"cc_waiver:{c.id}:{pacing.cycle_end.isoformat()}",
                    "category": "CREDIT_CARD_WAIVER",
                    "severity": "rose" if d_ren <= 15 else "amber",
                    "days_remaining": d_ren,
                    "due_date": pacing.cycle_end.isoformat(),
                    "holder_id": c.holder_id,
                    "entity_id": c.id,
                    "title": f"{c.name} Fee Waiver: ₹{float(pacing.remaining_waiver_spend):,.0f} Left",
                    "detail": f"Renews in {d_ren}d • Spend ₹{float(pacing.required_monthly_spend):,.0f}/mo to waive ₹{float(pacing.effective_annual_fee_inr):,.0f}",
                    "href": f"/credit-cards/{c.id}",
                })

    read_map = await _get_read_map(db, current_user.id)
    snooze_map = await _get_snooze_map(db, current_user.id)
    as_of_iso = as_of.isoformat()

    unread_alerts: list[dict[str, Any]] = []
    snoozed_alerts: list[dict[str, Any]] = []
    read_alerts: list[dict[str, Any]] = []

    for al in alerts:
        aid = al["id"]
        if aid in read_map:
            read_alerts.append({**al, "read_at": read_map[aid]})
            continue
        sn_until = snooze_map.get(aid)
        if sn_until and sn_until >= as_of_iso:
            snoozed_alerts.append({**al, "snoozed_until": sn_until})
            continue
        unread_alerts.append(al)

    sev_rank = {"rose": 0, "amber": 1, "emerald": 2}
    unread_alerts.sort(
        key=lambda a: (
            sev_rank.get(str(a.get("severity")), 9),
            a.get("days_remaining") if isinstance(a.get("days_remaining"), int) else 9999,
        )
    )
    read_alerts.sort(key=lambda item: item["read_at"], reverse=True)
    urgent_count = sum(
        1
        for a in unread_alerts
        if a.get("severity") == "rose"
        or (isinstance(a.get("days_remaining"), int) and a["days_remaining"] <= 30)
    )

    return {
        "count": len(unread_alerts),
        "urgent_count": urgent_count,
        "alerts": unread_alerts,
        "snoozed_count": len(snoozed_alerts),
        "snoozed_alerts": snoozed_alerts,
        "read_count": len(read_alerts),
        "read_alerts": read_alerts,
        "preferences": prefs,
    }


@router.get("/action-center")
async def get_action_center(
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
        namespace="action_center",
        user_id=current_user.id,
        params={"holder_id": holder_id},
        compute_fn=lambda: _compute_action_center_uncached(holder_id, current_user, db),
    )


@router.post("/action-center/read")
async def mark_action_center_read(
    payload: AlertReadStatePayload,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    read_map = await _get_read_map(db, current_user.id)
    ts = now_ist().isoformat()
    for raw_id in payload.alert_ids:
        aid = raw_id.strip()
        if aid:
            read_map[aid] = ts
    await _set_read_map(db, current_user.id, read_map)
    return {"ok": True, "read_ids": list(read_map.keys())}


@router.post("/action-center/unread")
async def mark_action_center_unread(
    payload: AlertReadStatePayload,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    read_map = await _get_read_map(db, current_user.id)
    for raw_id in payload.alert_ids:
        read_map.pop(raw_id.strip(), None)
    await _set_read_map(db, current_user.id, read_map)
    return {"ok": True, "read_ids": list(read_map.keys())}


@router.post("/action-center/snooze")
async def snooze_action_center_alerts(
    payload: AlertSnoozePayload,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    snooze_map = await _get_snooze_map(db, current_user.id)
    until = payload.until_date or (today_ist() + timedelta(days=payload.days or 7))
    until_iso = until.isoformat()
    for raw_id in payload.alert_ids:
        aid = raw_id.strip()
        if aid:
            snooze_map[aid] = until_iso
    await _set_snooze_map(db, current_user.id, snooze_map)
    return {"ok": True, "until_date": until_iso}


@router.post("/action-center/unsnooze")
async def unsnooze_action_center_alerts(
    payload: AlertReadStatePayload,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    snooze_map = await _get_snooze_map(db, current_user.id)
    for raw_id in payload.alert_ids:
        snooze_map.pop(raw_id.strip(), None)
    await _set_snooze_map(db, current_user.id, snooze_map)
    return {"ok": True}


@router.get("/action-center/preferences")
async def get_action_center_preferences(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    return await _get_alert_prefs(db, current_user.id)


@router.put("/action-center/preferences")
async def update_action_center_preferences(
    payload: AlertPreferencesUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    cfg = _normalize_alert_prefs(payload.model_dump())
    key = _prefs_setting_key(current_user.id)
    row = await db.get(AppSetting, key)
    if row:
        row.value_json = cfg
    else:
        db.add(AppSetting(key=key, value_json=cfg))
    await db.commit()
    return cfg
