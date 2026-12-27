from __future__ import annotations

import csv
import datetime as dt
import io
from collections import defaultdict
from decimal import Decimal
from typing import Any

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, Response, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import assert_holder_owned, get_current_user
from app.database import get_db
from app.engine.credit_cards import (
    MonthlyLogInput,
    PointValueRule,
    evaluate_monthly_log,
    evaluate_renewal_pacing,
    get_membership_cycle_bounds,
    membership_cycle_month_range,
)
from app.engine.tax_rules import get_fy, today_ist
from app.models import (
    CreditCard,
    CreditCardMilestone,
    CreditCardMonthlyLog,
    CreditCardPointValueHistory,
    Holder,
    User,
)
from app.services.response_cache import serve_cached_json

router = APIRouter(prefix="/credit-cards", tags=["credit-cards"])


class CreditCardCreate(BaseModel):
    holder_id: int | None = None
    name: str = Field(..., min_length=1, max_length=150)
    issuer_bank: str = Field(..., min_length=1, max_length=100)
    network: str = Field(default="VISA", pattern="^(VISA|MASTERCARD|RUPAY|AMEX|DINERS|OTHER)$")
    last_4_digits: str = Field(..., pattern="^\\d{4}$")
    issuance_or_renewal_date: dt.date
    statement_day: int | None = Field(default=None, ge=1, le=31)
    due_day: int | None = Field(default=None, ge=1, le=31)
    is_ltf: bool = False
    annual_fee: Decimal = Field(default=Decimal("0"), ge=0)
    include_gst_on_fee: bool = True
    annual_waiver_target: Decimal | None = Field(default=None, ge=0)
    primary_reward_name: str = Field(default="Reward Points", min_length=1, max_length=60)
    primary_point_value_inr: Decimal = Field(default=Decimal("0.25"), ge=0)
    secondary_reward_name: str | None = Field(default=None, max_length=60)
    secondary_point_value_inr: Decimal | None = Field(default=None, ge=0)
    notes: str | None = None
    card_color: str | None = Field(default=None, max_length=40)


class CreditCardUpdate(BaseModel):
    holder_id: int | None = None
    name: str | None = Field(default=None, min_length=1, max_length=150)
    issuer_bank: str | None = Field(default=None, min_length=1, max_length=100)
    network: str | None = Field(default=None, pattern="^(VISA|MASTERCARD|RUPAY|AMEX|DINERS|OTHER)$")
    last_4_digits: str | None = Field(default=None, pattern="^\\d{4}$")
    issuance_or_renewal_date: dt.date | None = None
    statement_day: int | None = Field(default=None, ge=1, le=31)
    due_day: int | None = Field(default=None, ge=1, le=31)
    is_ltf: bool | None = None
    annual_fee: Decimal | None = Field(default=None, ge=0)
    include_gst_on_fee: bool | None = None
    annual_waiver_target: Decimal | None = Field(default=None, ge=0)
    primary_reward_name: str | None = Field(default=None, min_length=1, max_length=60)
    primary_point_value_inr: Decimal | None = Field(default=None, ge=0)
    secondary_reward_name: str | None = Field(default=None, max_length=60)
    secondary_point_value_inr: Decimal | None = Field(default=None, ge=0)
    status: str | None = Field(default=None, pattern="^(ACTIVE|CLOSED)$")
    closed_date: dt.date | None = None
    closed_reason: str | None = None
    notes: str | None = None
    card_color: str | None = Field(default=None, max_length=40)


class PointValueUpsert(BaseModel):
    currency_slot: str = Field(..., pattern="^(PRIMARY|SECONDARY)$")
    value_inr: Decimal = Field(..., ge=0)
    effective_from_month: str = Field(..., pattern="^\\d{4}-\\d{2}$")


class MonthlyLogUpsert(BaseModel):
    year_month: str = Field(..., pattern="^\\d{4}-\\d{2}$")
    total_debits: Decimal = Field(default=Decimal("0"), ge=0)
    reward_points_earned: Decimal = Field(default=Decimal("0"), ge=0)
    secondary_coins_earned: Decimal = Field(default=Decimal("0"), ge=0)
    cashback_earned_inr: Decimal = Field(default=Decimal("0"), ge=0)
    reward_points_given_to_friends: Decimal = Field(default=Decimal("0"), ge=0)
    cashback_given_to_friends_inr: Decimal = Field(default=Decimal("0"), ge=0)
    annual_fee_charged_inr: Decimal = Field(default=Decimal("0"), ge=0)
    notes: str | None = None


class BatchMonthlyEntry(MonthlyLogUpsert):
    card_id: int
    year_month: str = ""  # optional; overridden by parent year_month


class BatchMonthlyLogRequest(BaseModel):
    year_month: str = Field(..., pattern="^\\d{4}-\\d{2}$")
    entries: list[BatchMonthlyEntry]


class MonthlyLogUpdate(BaseModel):
    year_month: str | None = Field(default=None, pattern="^\\d{4}-\\d{2}$")
    total_debits: Decimal | None = Field(default=None, ge=0)
    reward_points_earned: Decimal | None = Field(default=None, ge=0)
    secondary_coins_earned: Decimal | None = Field(default=None, ge=0)
    cashback_earned_inr: Decimal | None = Field(default=None, ge=0)
    reward_points_given_to_friends: Decimal | None = Field(default=None, ge=0)
    cashback_given_to_friends_inr: Decimal | None = Field(default=None, ge=0)
    annual_fee_charged_inr: Decimal | None = Field(default=None, ge=0)
    notes: str | None = None


class PointValueUpdate(BaseModel):
    currency_slot: str | None = Field(default=None, pattern="^(PRIMARY|SECONDARY)$")
    value_inr: Decimal | None = Field(default=None, ge=0)
    effective_from_month: str | None = Field(default=None, pattern="^\\d{4}-\\d{2}$")


class MilestoneCreate(BaseModel):
    label: str = Field(..., min_length=1, max_length=150)
    target_spend: Decimal = Field(..., gt=0)
    period_type: str = Field(default="MEMBERSHIP_YEAR", pattern="^(MEMBERSHIP_YEAR|CALENDAR_YEAR|QUARTER)$")
    reward_description: str | None = None


class MilestoneUpdate(BaseModel):
    label: str | None = Field(default=None, min_length=1, max_length=150)
    target_spend: Decimal | None = Field(default=None, gt=0)
    period_type: str | None = Field(default=None, pattern="^(MEMBERSHIP_YEAR|CALENDAR_YEAR|QUARTER)$")
    reward_description: str | None = None


async def _get_owned_card(db: AsyncSession, card_id: int, user_id: int) -> CreditCard:
    card = await db.get(CreditCard, card_id)
    if not card or card.user_id != user_id:
        raise HTTPException(status_code=404, detail="Credit card not found")
    return card


def _to_pv_rules(rows: list[CreditCardPointValueHistory]) -> list[PointValueRule]:
    return [
        PointValueRule(
            currency_slot=r.currency_slot,
            value_inr=Decimal(str(r.value_inr)),
            effective_from_month=r.effective_from_month,
        )
        for r in rows
    ]


def _to_log_input(r: CreditCardMonthlyLog) -> MonthlyLogInput:
    return MonthlyLogInput(
        year_month=r.year_month,
        total_debits=Decimal(str(r.total_debits)),
        reward_points_earned=Decimal(str(r.reward_points_earned)),
        secondary_coins_earned=Decimal(str(r.secondary_coins_earned)),
        cashback_earned_inr=Decimal(str(r.cashback_earned_inr)),
        reward_points_given_to_friends=Decimal(str(r.reward_points_given_to_friends)),
        cashback_given_to_friends_inr=Decimal(str(r.cashback_given_to_friends_inr)),
        annual_fee_charged_inr=Decimal(str(r.annual_fee_charged_inr)),
    )


def _serialize_card(card: CreditCard, holder_name: str | None = None) -> dict[str, Any]:
    return {
        "id": card.id,
        "holder_id": card.holder_id,
        "holder_name": holder_name,
        "name": card.name,
        "issuer_bank": card.issuer_bank,
        "network": card.network,
        "last_4_digits": card.last_4_digits,
        "issuance_or_renewal_date": card.issuance_or_renewal_date.isoformat(),
        "statement_day": card.statement_day,
        "due_day": card.due_day,
        "is_ltf": card.is_ltf,
        "annual_fee": float(card.annual_fee),
        "include_gst_on_fee": card.include_gst_on_fee,
        "annual_waiver_target": float(card.annual_waiver_target) if card.annual_waiver_target is not None else None,
        "primary_reward_name": card.primary_reward_name,
        "primary_point_value_inr": float(card.primary_point_value_inr),
        "secondary_reward_name": card.secondary_reward_name,
        "secondary_point_value_inr": float(card.secondary_point_value_inr) if card.secondary_point_value_inr is not None else None,
        "status": card.status,
        "closed_date": card.closed_date.isoformat() if card.closed_date else None,
        "closed_reason": card.closed_reason,
        "notes": card.notes,
        "card_color": card.card_color,
    }


async def _compute_credit_cards_summary(
    *,
    status: str,
    holder_id: int | None,
    include_closed_in_totals: bool,
    current_user: User,
    db: AsyncSession,
) -> dict[str, Any]:
    if holder_id is not None:
        await assert_holder_owned(db, holder_id, current_user.id)

    holders = (
        await db.execute(select(Holder).where(Holder.user_id == current_user.id).order_by(Holder.id))
    ).scalars().all()
    holder_map = {h.id: h.name for h in holders}

    card_stmt = select(CreditCard).where(CreditCard.user_id == current_user.id).order_by(CreditCard.id)
    if holder_id is not None:
        card_stmt = card_stmt.where(CreditCard.holder_id == holder_id)
    all_cards = (await db.execute(card_stmt)).scalars().all()

    active_count = sum(1 for c in all_cards if c.status == "ACTIVE")
    closed_count = sum(1 for c in all_cards if c.status == "CLOSED")

    card_ids = [c.id for c in all_cards] or [-1]
    logs_rows = (
        await db.execute(
            select(CreditCardMonthlyLog)
            .where(CreditCardMonthlyLog.card_id.in_(card_ids))
            .order_by(CreditCardMonthlyLog.year_month.asc())
        )
    ).scalars().all()
    pv_rows = (
        await db.execute(
            select(CreditCardPointValueHistory).where(CreditCardPointValueHistory.card_id.in_(card_ids))
        )
    ).scalars().all()

    logs_by_card: dict[int, list[CreditCardMonthlyLog]] = defaultdict(list)
    for r in logs_rows:
        logs_by_card[r.card_id].append(r)

    pv_by_card: dict[int, list[PointValueRule]] = defaultdict(list)
    for r in pv_rows:
        pv_by_card[r.card_id].extend(_to_pv_rules([r]))

    as_of = today_ist()
    cur_yr_prefix = f"{as_of.year}-"
    cur_fy = get_fy(as_of)

    tot_spend_all = Decimal("0")
    tot_spend_ytd = Decimal("0")
    tot_spend_fy = Decimal("0")
    tot_gross = Decimal("0")
    tot_friend = Decimal("0")
    tot_fees = Decimal("0")
    tot_net = Decimal("0")
    waivers_hit = 0
    waivers_total = 0

    monthly_agg: dict[str, dict[str, float]] = defaultdict(
        lambda: {"spend": 0.0, "gross_reward_inr": 0.0, "net_reward_inr": 0.0}
    )

    cards_out: list[dict[str, Any]] = []
    for card in all_cards:
        c_logs = logs_by_card.get(card.id, [])
        c_hist = pv_by_card.get(card.id, [])
        log_inputs = [_to_log_input(lg) for lg in c_logs]

        pacing = evaluate_renewal_pacing(
            issuance_or_renewal_date=card.issuance_or_renewal_date,
            as_of=as_of,
            is_ltf=card.is_ltf,
            annual_fee=Decimal(str(card.annual_fee)),
            include_gst_on_fee=card.include_gst_on_fee,
            annual_waiver_target=(
                Decimal(str(card.annual_waiver_target)) if card.annual_waiver_target is not None else None
            ),
            logs=log_inputs,
            status=card.status,
        )

        if card.status == "ACTIVE" and not card.is_ltf and card.annual_waiver_target and card.annual_waiver_target > 0:
            waivers_total += 1
            if pacing.status_badge == "WAIVER_HIT":
                waivers_hit += 1

        c_spend = Decimal("0")
        c_gross = Decimal("0")
        c_friend = Decimal("0")
        c_fees = Decimal("0")
        c_net = Decimal("0")
        c_cycle_net = Decimal("0")

        include_in_kpis = (card.status == "ACTIVE") or include_closed_in_totals

        for li in log_inputs:
            ev = evaluate_monthly_log(
                li,
                Decimal(str(card.primary_point_value_inr)),
                Decimal(str(card.secondary_point_value_inr)) if card.secondary_point_value_inr is not None else None,
                c_hist,
            )
            c_spend += ev.total_debits
            c_gross += ev.gross_reward_inr
            c_friend += ev.friend_giveaway_inr
            c_fees += ev.annual_fee_charged_inr
            c_net += ev.net_reward_inr
            if pacing.cycle_start_ym <= ev.year_month <= pacing.cycle_end_ym:
                c_cycle_net += ev.net_reward_inr

            if include_in_kpis:
                tot_spend_all += ev.total_debits
                tot_gross += ev.gross_reward_inr
                tot_friend += ev.friend_giveaway_inr
                tot_fees += ev.annual_fee_charged_inr
                tot_net += ev.net_reward_inr
                if ev.year_month.startswith(cur_yr_prefix):
                    tot_spend_ytd += ev.total_debits
                yr, mo = map(int, ev.year_month.split("-"))
                if get_fy(dt.date(yr, mo, 1)) == cur_fy:
                    tot_spend_fy += ev.total_debits

                m_row = monthly_agg[ev.year_month]
                m_row["spend"] += float(ev.total_debits)
                m_row["gross_reward_inr"] += float(ev.gross_reward_inr)
                m_row["net_reward_inr"] += float(ev.net_reward_inr)

        if status != "ALL" and card.status != status:
            continue

        c_arr = float(round((c_net / c_spend) * Decimal("100"), 2)) if c_spend > 0 else 0.0
        c_cycle_arr = (
            float(round((c_cycle_net / pacing.current_cycle_spend) * Decimal("100"), 2))
            if pacing.current_cycle_spend > 0
            else 0.0
        )

        cards_out.append({
            **_serialize_card(card, holder_map.get(card.holder_id) if card.holder_id else None),
            "pacing": {
                "cycle_start": pacing.cycle_start.isoformat(),
                "cycle_end": pacing.cycle_end.isoformat(),
                "cycle_start_ym": pacing.cycle_start_ym,
                "cycle_end_ym": pacing.cycle_end_ym,
                "current_cycle_spend": float(pacing.current_cycle_spend),
                "remaining_waiver_spend": float(pacing.remaining_waiver_spend),
                "months_remaining": pacing.months_remaining,
                "required_monthly_spend": float(pacing.required_monthly_spend),
                "effective_annual_fee_inr": float(pacing.effective_annual_fee_inr),
                "status_badge": pacing.status_badge,
            },
            "all_time_spend": float(round(c_spend, 2)),
            "all_time_gross_reward_inr": float(round(c_gross, 2)),
            "all_time_friend_giveaway_inr": float(round(c_friend, 2)),
            "all_time_fees_inr": float(round(c_fees, 2)),
            "all_time_net_reward_inr": float(round(c_net, 2)),
            "all_time_arr_pct": c_arr,
            "current_cycle_arr_pct": c_cycle_arr,
            "latest_log_month": c_logs[-1].year_month if c_logs else None,
        })

    blended_net_arr = float(round((tot_net / tot_spend_all) * Decimal("100"), 2)) if tot_spend_all > 0 else 0.0
    blended_gross_arr = float(round((tot_gross / tot_spend_all) * Decimal("100"), 2)) if tot_spend_all > 0 else 0.0

    trend_out = []
    for ym in sorted(monthly_agg.keys()):
        row = monthly_agg[ym]
        sp = row["spend"]
        trend_out.append({
            "year_month": ym,
            "spend": round(sp, 2),
            "gross_reward_inr": round(row["gross_reward_inr"], 2),
            "net_reward_inr": round(row["net_reward_inr"], 2),
            "net_arr_pct": round((row["net_reward_inr"] / sp) * 100.0, 2) if sp > 0 else 0.0,
        })

    return {
        "counts": {"active": active_count, "closed": closed_count},
        "kpis": {
            "total_spend_all_time": float(round(tot_spend_all, 2)),
            "total_spend_ytd": float(round(tot_spend_ytd, 2)),
            "total_spend_fy": float(round(tot_spend_fy, 2)),
            "total_gross_reward_inr": float(round(tot_gross, 2)),
            "total_friend_giveaway_inr": float(round(tot_friend, 2)),
            "total_fees_inr": float(round(tot_fees, 2)),
            "total_net_reward_inr": float(round(tot_net, 2)),
            "blended_net_arr_pct": blended_net_arr,
            "blended_gross_arr_pct": blended_gross_arr,
            "waivers_hit": waivers_hit,
            "waivers_total": waivers_total,
        },
        "cards": cards_out,
        "monthly_trend": trend_out,
        "holders": [{"id": h.id, "name": h.name, "pan": h.pan} for h in holders],
    }


@router.get("/summary")
async def get_credit_cards_summary(
    request: Request,
    status: str = Query(default="ACTIVE", pattern="^(ACTIVE|CLOSED|ALL)$"),
    holder_id: int | None = Query(default=None),
    include_closed_in_totals: bool = Query(default=False),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    if holder_id is not None:
        await assert_holder_owned(db, holder_id, current_user.id)
    return await serve_cached_json(
        request,
        db,
        namespace="credit_cards_summary",
        user_id=current_user.id,
        params={
            "status": status,
            "holder_id": holder_id,
            "include_closed_in_totals": include_closed_in_totals,
        },
        compute_fn=lambda: _compute_credit_cards_summary(
            status=status,
            holder_id=holder_id,
            include_closed_in_totals=include_closed_in_totals,
            current_user=current_user,
            db=db,
        ),
        persist=False,
    )


@router.post("", status_code=201)
async def create_credit_card(
    payload: CreditCardCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    if payload.holder_id is not None:
        await assert_holder_owned(db, payload.holder_id, current_user.id)
    card = CreditCard(user_id=current_user.id, **payload.model_dump())
    db.add(card)
    await db.commit()
    await db.refresh(card)
    return _serialize_card(card)


@router.get("/export-summary-csv")
async def export_all_cards_summary_csv(
    status: str = Query(default="ALL", pattern="^(ACTIVE|CLOSED|ALL)$"),
    holder_id: int | None = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    summary = await _compute_credit_cards_summary(
        status=status,
        holder_id=holder_id,
        include_closed_in_totals=True,
        current_user=current_user,
        db=db,
    )
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow([
        "card_name",
        "issuer_bank",
        "network",
        "last_4_digits",
        "status",
        "holder",
        "renewal_cycle_end",
        "current_cycle_spend",
        "all_time_spend",
        "all_time_gross_reward_inr",
        "all_time_friend_giveaway_inr",
        "all_time_fees_inr",
        "all_time_net_reward_inr",
        "current_cycle_arr_pct",
        "all_time_arr_pct",
    ])
    for c in summary["cards"]:
        writer.writerow([
            c["name"],
            c["issuer_bank"],
            c["network"],
            c["last_4_digits"],
            c["status"],
            c.get("holder_name") or "",
            c["pacing"]["cycle_end"],
            c["pacing"]["current_cycle_spend"],
            c["all_time_spend"],
            c["all_time_gross_reward_inr"],
            c["all_time_friend_giveaway_inr"],
            c["all_time_fees_inr"],
            c["all_time_net_reward_inr"],
            c["current_cycle_arr_pct"],
            c["all_time_arr_pct"],
        ])
    buf.seek(0)
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="credit-cards-summary.csv"'},
    )


async def _compute_credit_card_detail(
    card_id: int,
    current_user: User,
    db: AsyncSession,
) -> dict[str, Any]:
    card = await _get_owned_card(db, card_id, current_user.id)
    holders = (
        await db.execute(select(Holder).where(Holder.user_id == current_user.id).order_by(Holder.id))
    ).scalars().all()
    holder_name = next((h.name for h in holders if h.id == card.holder_id), None)

    logs_rows = (
        await db.execute(
            select(CreditCardMonthlyLog)
            .where(CreditCardMonthlyLog.card_id == card.id)
            .order_by(desc(CreditCardMonthlyLog.year_month))
        )
    ).scalars().all()
    pv_rows = (
        await db.execute(
            select(CreditCardPointValueHistory)
            .where(CreditCardPointValueHistory.card_id == card.id)
            .order_by(CreditCardPointValueHistory.effective_from_month.asc())
        )
    ).scalars().all()
    ms_rows = (
        await db.execute(
            select(CreditCardMilestone)
            .where(CreditCardMilestone.card_id == card.id)
            .order_by(CreditCardMilestone.id.asc())
        )
    ).scalars().all()

    hist_rules = _to_pv_rules(pv_rows)
    log_inputs = [_to_log_input(r) for r in logs_rows]
    as_of = today_ist()

    pacing = evaluate_renewal_pacing(
        issuance_or_renewal_date=card.issuance_or_renewal_date,
        as_of=as_of,
        is_ltf=card.is_ltf,
        annual_fee=Decimal(str(card.annual_fee)),
        include_gst_on_fee=card.include_gst_on_fee,
        annual_waiver_target=(
            Decimal(str(card.annual_waiver_target)) if card.annual_waiver_target is not None else None
        ),
        logs=log_inputs,
        status=card.status,
    )

    evaluated_logs: list[dict[str, Any]] = []
    tot_spend = Decimal("0")
    tot_gross = Decimal("0")
    tot_friend = Decimal("0")
    tot_fees = Decimal("0")
    tot_net = Decimal("0")

    def _bucket_init() -> dict[str, Any]:
        return {
            "spend": Decimal("0"),
            "gross_reward_inr": Decimal("0"),
            "friend_giveaway_inr": Decimal("0"),
            "annual_fee_charged_inr": Decimal("0"),
            "net_reward_inr": Decimal("0"),
            "logs": [],
        }

    cal_groups: dict[str, dict[str, Any]] = defaultdict(_bucket_init)
    fy_groups: dict[str, dict[str, Any]] = defaultdict(_bucket_init)
    mem_groups: dict[str, dict[str, Any]] = defaultdict(_bucket_init)

    for r in logs_rows:
        li = _to_log_input(r)
        ev = evaluate_monthly_log(
            li,
            Decimal(str(card.primary_point_value_inr)),
            Decimal(str(card.secondary_point_value_inr)) if card.secondary_point_value_inr is not None else None,
            hist_rules,
        )
        yr, mo = map(int, r.year_month.split("-"))
        log_dt = dt.date(yr, mo, 1)
        fy_lbl = get_fy(log_dt)
        cal_lbl = str(yr)

        # Determine membership year label containing this YYYY-MM
        # Compare YYYY-MM against cycle bounds shifted by year
        c_start, _, next_anniv = get_membership_cycle_bounds(
            card.issuance_or_renewal_date,
            dt.date(yr, mo, min(card.issuance_or_renewal_date.day, 28)),
        )
        # Ensure boundary consistency with membership_cycle_month_range
        s_ym, e_ym = membership_cycle_month_range(c_start, next_anniv)
        if not (s_ym <= r.year_month <= e_ym):
            c_start, _, next_anniv = get_membership_cycle_bounds(
                card.issuance_or_renewal_date,
                dt.date(yr, mo, 1),
            )
            s_ym, e_ym = membership_cycle_month_range(c_start, next_anniv)
        mem_lbl = f"{s_ym} → {e_ym}"

        row_dict = {
            "id": r.id,
            "year_month": r.year_month,
            "total_debits": float(r.total_debits),
            "reward_points_earned": float(r.reward_points_earned),
            "secondary_coins_earned": float(r.secondary_coins_earned),
            "cashback_earned_inr": float(r.cashback_earned_inr),
            "reward_points_given_to_friends": float(r.reward_points_given_to_friends),
            "cashback_given_to_friends_inr": float(r.cashback_given_to_friends_inr),
            "annual_fee_charged_inr": float(r.annual_fee_charged_inr),
            "notes": r.notes,
            "primary_point_value_inr": float(ev.primary_point_value_inr),
            "secondary_point_value_inr": float(ev.secondary_point_value_inr),
            "gross_reward_inr": float(ev.gross_reward_inr),
            "friend_giveaway_inr": float(ev.friend_giveaway_inr),
            "net_reward_inr": float(ev.net_reward_inr),
            "gross_arr_pct": ev.gross_arr_pct,
            "net_arr_pct": ev.net_arr_pct,
        }
        evaluated_logs.append(row_dict)

        tot_spend += ev.total_debits
        tot_gross += ev.gross_reward_inr
        tot_friend += ev.friend_giveaway_inr
        tot_fees += ev.annual_fee_charged_inr
        tot_net += ev.net_reward_inr

        for grp_map, key in ((cal_groups, cal_lbl), (fy_groups, fy_lbl), (mem_groups, mem_lbl)):
            b = grp_map[key]
            b["spend"] += ev.total_debits
            b["gross_reward_inr"] += ev.gross_reward_inr
            b["friend_giveaway_inr"] += ev.friend_giveaway_inr
            b["annual_fee_charged_inr"] += ev.annual_fee_charged_inr
            b["net_reward_inr"] += ev.net_reward_inr
            b["logs"].append(row_dict)

    def _finalize_groups(grp_map: dict[str, dict[str, Any]], active_label: str | None = None) -> list[dict[str, Any]]:
        out = []
        for lbl in sorted(grp_map.keys(), reverse=True):
            b = grp_map[lbl]
            sp = b["spend"]
            net = b["net_reward_inr"]
            out.append({
                "label": lbl,
                "is_current": active_label is not None and lbl == active_label,
                "spend": float(round(sp, 2)),
                "gross_reward_inr": float(round(b["gross_reward_inr"], 2)),
                "friend_giveaway_inr": float(round(b["friend_giveaway_inr"], 2)),
                "annual_fee_charged_inr": float(round(b["annual_fee_charged_inr"], 2)),
                "net_reward_inr": float(round(net, 2)),
                "net_arr_pct": float(round((net / sp) * Decimal("100"), 2)) if sp > 0 else 0.0,
                "logs": b["logs"],
            })
        return out

    # Milestones progress
    cal_yr_spend = sum(
        (li.total_debits for li in log_inputs if li.year_month.startswith(f"{as_of.year}-")),
        Decimal("0"),
    )
    q_start_m = ((as_of.month - 1) // 3) * 3 + 1
    q_yms = {f"{as_of.year}-{m:02d}" for m in range(q_start_m, q_start_m + 3)}
    q_spend = sum((li.total_debits for li in log_inputs if li.year_month in q_yms), Decimal("0"))

    milestones_out = []
    for ms in ms_rows:
        tgt = Decimal(str(ms.target_spend))
        if ms.period_type == "CALENDAR_YEAR":
            cur_sp = cal_yr_spend
        elif ms.period_type == "QUARTER":
            cur_sp = q_spend
        else:
            cur_sp = pacing.current_cycle_spend
        pct = min(100.0, float(round((cur_sp / tgt) * Decimal("100"), 1))) if tgt > 0 else 0.0
        milestones_out.append({
            "id": ms.id,
            "label": ms.label,
            "target_spend": float(tgt),
            "period_type": ms.period_type,
            "reward_description": ms.reward_description,
            "current_spend": float(round(cur_sp, 2)),
            "progress_pct": pct,
            "achieved": cur_sp >= tgt,
        })

    return {
        "card": _serialize_card(card, holder_name),
        "pacing": {
            "cycle_start": pacing.cycle_start.isoformat(),
            "cycle_end": pacing.cycle_end.isoformat(),
            "cycle_start_ym": pacing.cycle_start_ym,
            "cycle_end_ym": pacing.cycle_end_ym,
            "current_cycle_spend": float(pacing.current_cycle_spend),
            "remaining_waiver_spend": float(pacing.remaining_waiver_spend),
            "months_remaining": pacing.months_remaining,
            "required_monthly_spend": float(pacing.required_monthly_spend),
            "effective_annual_fee_inr": float(pacing.effective_annual_fee_inr),
            "status_badge": pacing.status_badge,
        },
        "grand_total": {
            "spend": float(round(tot_spend, 2)),
            "gross_reward_inr": float(round(tot_gross, 2)),
            "friend_giveaway_inr": float(round(tot_friend, 2)),
            "annual_fee_charged_inr": float(round(tot_fees, 2)),
            "net_reward_inr": float(round(tot_net, 2)),
            "net_arr_pct": float(round((tot_net / tot_spend) * Decimal("100"), 2)) if tot_spend > 0 else 0.0,
        },
        "point_value_history": [
            {
                "id": r.id,
                "currency_slot": r.currency_slot,
                "value_inr": float(r.value_inr),
                "effective_from_month": r.effective_from_month,
            }
            for r in pv_rows
        ],
        "milestones": milestones_out,
        "logs": evaluated_logs,
        "holders": [{"id": h.id, "name": h.name, "pan": h.pan} for h in holders],
        "grouped": {
            "calendar_year": _finalize_groups(cal_groups),
            "membership_year": _finalize_groups(mem_groups, f"{pacing.cycle_start_ym} → {pacing.cycle_end_ym}"),
            "fy": _finalize_groups(fy_groups),
        },
    }


@router.get("/{card_id}")
async def get_credit_card_detail(
    request: Request,
    card_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    return await serve_cached_json(
        request,
        db,
        namespace="credit_card_detail",
        user_id=current_user.id,
        params={"card_id": card_id},
        compute_fn=lambda: _compute_credit_card_detail(card_id, current_user, db),
        persist=False,
    )


@router.patch("/{card_id}")
async def update_credit_card(
    card_id: int,
    payload: CreditCardUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    card = await _get_owned_card(db, card_id, current_user.id)
    updates = payload.model_dump(exclude_unset=True)
    if "holder_id" in updates and updates["holder_id"] is not None:
        await assert_holder_owned(db, updates["holder_id"], current_user.id)
    if updates.get("status") == "CLOSED" and not updates.get("closed_date") and not card.closed_date:
        updates["closed_date"] = today_ist()
    if updates.get("status") == "ACTIVE":
        updates["closed_date"] = None
    for k, v in updates.items():
        setattr(card, k, v)
    await db.commit()
    await db.refresh(card)
    return _serialize_card(card)


@router.delete("/{card_id}", status_code=204)
async def delete_credit_card(
    card_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> None:
    card = await _get_owned_card(db, card_id, current_user.id)
    await db.delete(card)
    await db.commit()


@router.post("/{card_id}/point-values", status_code=201)
async def upsert_point_value_rule(
    card_id: int,
    payload: PointValueUpsert,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    card = await _get_owned_card(db, card_id, current_user.id)
    existing = (
        await db.execute(
            select(CreditCardPointValueHistory).where(
                CreditCardPointValueHistory.card_id == card.id,
                CreditCardPointValueHistory.currency_slot == payload.currency_slot,
                CreditCardPointValueHistory.effective_from_month == payload.effective_from_month,
            )
        )
    ).scalar_one_or_none()
    if existing:
        existing.value_inr = payload.value_inr
    else:
        db.add(CreditCardPointValueHistory(card_id=card.id, **payload.model_dump()))
    await db.commit()
    return {"saved": True}


@router.get("/logs/by-month")
async def get_logs_by_month(
    year_month: str = Query(..., pattern="^\\d{4}-\\d{2}$"),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    cards = (
        await db.execute(select(CreditCard.id).where(CreditCard.user_id == current_user.id))
    ).scalars().all()
    if not cards:
        return {"year_month": year_month, "logs": {}}
    rows = (
        await db.execute(
            select(CreditCardMonthlyLog).where(
                CreditCardMonthlyLog.card_id.in_(cards),
                CreditCardMonthlyLog.year_month == year_month,
            )
        )
    ).scalars().all()
    return {
        "year_month": year_month,
        "logs": {
            str(r.card_id): {
                "id": r.id,
                "total_debits": float(r.total_debits),
                "reward_points_earned": float(r.reward_points_earned),
                "secondary_coins_earned": float(r.secondary_coins_earned),
                "cashback_earned_inr": float(r.cashback_earned_inr),
                "reward_points_given_to_friends": float(r.reward_points_given_to_friends),
                "cashback_given_to_friends_inr": float(r.cashback_given_to_friends_inr),
                "annual_fee_charged_inr": float(r.annual_fee_charged_inr),
                "notes": r.notes,
            }
            for r in rows
        },
    }


@router.patch("/{card_id}/point-values/{rule_id}")
async def update_point_value_rule(
    card_id: int,
    rule_id: int,
    payload: PointValueUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    card = await _get_owned_card(db, card_id, current_user.id)
    row = await db.get(CreditCardPointValueHistory, rule_id)
    if not row or row.card_id != card.id:
        raise HTTPException(status_code=404, detail="Point value rule not found")
    updates = payload.model_dump(exclude_unset=True)
    next_slot = updates.get("currency_slot", row.currency_slot)
    next_month = updates.get("effective_from_month", row.effective_from_month)
    if next_slot != row.currency_slot or next_month != row.effective_from_month:
        dup = (
            await db.execute(
                select(CreditCardPointValueHistory).where(
                    CreditCardPointValueHistory.card_id == card.id,
                    CreditCardPointValueHistory.currency_slot == next_slot,
                    CreditCardPointValueHistory.effective_from_month == next_month,
                    CreditCardPointValueHistory.id != row.id,
                )
            )
        ).scalar_one_or_none()
        if dup:
            raise HTTPException(status_code=409, detail=f"Rule for {next_slot} from {next_month} already exists")
    for k, v in updates.items():
        setattr(row, k, v)
    await db.commit()
    return {"id": row.id}


@router.delete("/{card_id}/point-values/{rule_id}", status_code=204)
async def delete_point_value_rule(
    card_id: int,
    rule_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> None:
    card = await _get_owned_card(db, card_id, current_user.id)
    row = await db.get(CreditCardPointValueHistory, rule_id)
    if not row or row.card_id != card.id:
        raise HTTPException(status_code=404, detail="Point value rule not found")
    await db.delete(row)
    await db.commit()


@router.post("/{card_id}/logs", status_code=201)
async def create_monthly_log(
    card_id: int,
    payload: MonthlyLogUpsert,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    card = await _get_owned_card(db, card_id, current_user.id)
    existing = (
        await db.execute(
            select(CreditCardMonthlyLog).where(
                CreditCardMonthlyLog.card_id == card.id,
                CreditCardMonthlyLog.year_month == payload.year_month,
            )
        )
    ).scalar_one_or_none()
    if existing:
        raise HTTPException(
            status_code=409,
            detail=f"An entry for {payload.year_month} already exists on this card. Edit the existing entry instead.",
        )
    row = CreditCardMonthlyLog(card_id=card.id, **payload.model_dump())
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return {"id": row.id, "year_month": row.year_month}


@router.patch("/{card_id}/logs/{log_id}")
async def update_monthly_log(
    card_id: int,
    log_id: int,
    payload: MonthlyLogUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    card = await _get_owned_card(db, card_id, current_user.id)
    row = await db.get(CreditCardMonthlyLog, log_id)
    if not row or row.card_id != card.id:
        raise HTTPException(status_code=404, detail="Monthly log not found")
    updates = payload.model_dump(exclude_unset=True)
    if "year_month" in updates and updates["year_month"] != row.year_month:
        dup = (
            await db.execute(
                select(CreditCardMonthlyLog).where(
                    CreditCardMonthlyLog.card_id == card.id,
                    CreditCardMonthlyLog.year_month == updates["year_month"],
                    CreditCardMonthlyLog.id != row.id,
                )
            )
        ).scalar_one_or_none()
        if dup:
            raise HTTPException(
                status_code=409,
                detail=f"An entry for {updates['year_month']} already exists on this card.",
            )
    for k, v in updates.items():
        setattr(row, k, v)
    await db.commit()
    await db.refresh(row)
    return {"id": row.id, "year_month": row.year_month}


@router.put("/{card_id}/logs")
async def upsert_monthly_log(
    card_id: int,
    payload: MonthlyLogUpsert,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    card = await _get_owned_card(db, card_id, current_user.id)
    existing = (
        await db.execute(
            select(CreditCardMonthlyLog).where(
                CreditCardMonthlyLog.card_id == card.id,
                CreditCardMonthlyLog.year_month == payload.year_month,
            )
        )
    ).scalar_one_or_none()
    data = payload.model_dump()
    if existing:
        for k, v in data.items():
            setattr(existing, k, v)
        row = existing
    else:
        row = CreditCardMonthlyLog(card_id=card.id, **data)
        db.add(row)
    await db.commit()
    await db.refresh(row)
    return {"id": row.id, "year_month": row.year_month}


@router.post("/logs/batch")
async def batch_upsert_monthly_logs(
    payload: BatchMonthlyLogRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    ym = payload.year_month
    saved = 0
    for entry in payload.entries:
        card = await _get_owned_card(db, entry.card_id, current_user.id)
        existing = (
            await db.execute(
                select(CreditCardMonthlyLog).where(
                    CreditCardMonthlyLog.card_id == card.id,
                    CreditCardMonthlyLog.year_month == ym,
                )
            )
        ).scalar_one_or_none()
        fields = {
            "total_debits": entry.total_debits,
            "reward_points_earned": entry.reward_points_earned,
            "secondary_coins_earned": entry.secondary_coins_earned,
            "cashback_earned_inr": entry.cashback_earned_inr,
            "reward_points_given_to_friends": entry.reward_points_given_to_friends,
            "cashback_given_to_friends_inr": entry.cashback_given_to_friends_inr,
            "annual_fee_charged_inr": entry.annual_fee_charged_inr,
            "notes": entry.notes,
        }
        if existing:
            for k, v in fields.items():
                setattr(existing, k, v)
        else:
            db.add(CreditCardMonthlyLog(card_id=card.id, year_month=ym, **fields))
        saved += 1
    await db.commit()
    return {"saved": saved, "year_month": ym}


@router.delete("/{card_id}/logs/{log_id}", status_code=204)
async def delete_monthly_log(
    card_id: int,
    log_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> None:
    card = await _get_owned_card(db, card_id, current_user.id)
    row = await db.get(CreditCardMonthlyLog, log_id)
    if not row or row.card_id != card.id:
        raise HTTPException(status_code=404, detail="Monthly log not found")
    await db.delete(row)
    await db.commit()


@router.post("/{card_id}/milestones", status_code=201)
async def create_milestone(
    card_id: int,
    payload: MilestoneCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    card = await _get_owned_card(db, card_id, current_user.id)
    row = CreditCardMilestone(card_id=card.id, **payload.model_dump())
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return {"id": row.id}


@router.patch("/{card_id}/milestones/{milestone_id}")
async def update_milestone(
    card_id: int,
    milestone_id: int,
    payload: MilestoneUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    card = await _get_owned_card(db, card_id, current_user.id)
    row = await db.get(CreditCardMilestone, milestone_id)
    if not row or row.card_id != card.id:
        raise HTTPException(status_code=404, detail="Milestone not found")
    for k, v in payload.model_dump(exclude_unset=True).items():
        setattr(row, k, v)
    await db.commit()
    return {"id": row.id}


@router.delete("/{card_id}/milestones/{milestone_id}", status_code=204)
async def delete_milestone(
    card_id: int,
    milestone_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> None:
    card = await _get_owned_card(db, card_id, current_user.id)
    row = await db.get(CreditCardMilestone, milestone_id)
    if not row or row.card_id != card.id:
        raise HTTPException(status_code=404, detail="Milestone not found")
    await db.delete(row)
    await db.commit()


@router.get("/{card_id}/export-csv")
async def export_card_logs_csv(
    card_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    card = await _get_owned_card(db, card_id, current_user.id)
    rows = (
        await db.execute(
            select(CreditCardMonthlyLog)
            .where(CreditCardMonthlyLog.card_id == card.id)
            .order_by(CreditCardMonthlyLog.year_month.asc())
        )
    ).scalars().all()
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow([
        "year_month",
        "total_debits",
        "reward_points_earned",
        "secondary_coins_earned",
        "cashback_earned_inr",
        "reward_points_given_to_friends",
        "cashback_given_to_friends_inr",
        "annual_fee_charged_inr",
        "notes",
    ])
    for r in rows:
        writer.writerow([
            r.year_month,
            float(r.total_debits),
            float(r.reward_points_earned),
            float(r.secondary_coins_earned),
            float(r.cashback_earned_inr),
            float(r.reward_points_given_to_friends),
            float(r.cashback_given_to_friends_inr),
            float(r.annual_fee_charged_inr),
            r.notes or "",
        ])
    buf.seek(0)
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="card-{card.last_4_digits}-logs.csv"'},
    )


@router.post("/{card_id}/import-csv")
async def import_card_logs_csv(
    card_id: int,
    file: UploadFile = File(...),
    dry_run: bool = Form(default=True),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    card = await _get_owned_card(db, card_id, current_user.id)
    raw = (await file.read()).decode("utf-8-sig", errors="replace")
    reader = csv.DictReader(io.StringIO(raw))

    def _dec(val: str | None) -> Decimal:
        s = (val or "").strip().replace(",", "")
        return Decimal(s) if s else Decimal("0")

    preview: list[dict[str, Any]] = []
    errors: list[str] = []
    for idx, row in enumerate(reader, start=2):
        ym = (row.get("year_month") or "").strip()
        if len(ym) != 7 or ym[4] != "-":
            errors.append(f"Row {idx}: invalid year_month '{ym}' (expected YYYY-MM)")
            continue
        item = {
            "year_month": ym,
            "total_debits": _dec(row.get("total_debits")),
            "reward_points_earned": _dec(row.get("reward_points_earned")),
            "secondary_coins_earned": _dec(row.get("secondary_coins_earned")),
            "cashback_earned_inr": _dec(row.get("cashback_earned_inr")),
            "reward_points_given_to_friends": _dec(row.get("reward_points_given_to_friends")),
            "cashback_given_to_friends_inr": _dec(row.get("cashback_given_to_friends_inr")),
            "annual_fee_charged_inr": _dec(row.get("annual_fee_charged_inr")),
            "notes": (row.get("notes") or "").strip() or None,
        }
        preview.append(item)

    if not dry_run and preview:
        for item in preview:
            existing = (
                await db.execute(
                    select(CreditCardMonthlyLog).where(
                        CreditCardMonthlyLog.card_id == card.id,
                        CreditCardMonthlyLog.year_month == item["year_month"],
                    )
                )
            ).scalar_one_or_none()
            if existing:
                for k, v in item.items():
                    setattr(existing, k, v)
            else:
                db.add(CreditCardMonthlyLog(card_id=card.id, **item))
        await db.commit()

    return {
        "dry_run": dry_run,
        "parsed_count": len(preview),
        "errors": errors,
        "preview": [
            {k: (float(v) if isinstance(v, Decimal) else v) for k, v in p.items()}
            for p in preview[:20]
        ],
    }
