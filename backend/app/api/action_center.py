from __future__ import annotations

from datetime import date, timedelta
from typing import Any

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import assert_holder_owned, get_current_user
from app.api.wealth import get_nominee_matrix, list_bank_accounts, list_fixed_deposits
from app.database import get_db
from app.engine.tax_rules import get_fy, today_ist
from app.models import Holder, User
from app.services.portfolio import compute_gold_summary, compute_ltcg_harvesting
from app.services.tax_center import compute_holder_tax_summary

router = APIRouter(tags=["action-center"])


@router.get("/action-center")
async def get_action_center(
    holder_id: int | None = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    if holder_id is not None:
        await assert_holder_owned(db, holder_id, current_user.id)
    as_of = today_ist()
    alerts: list[dict[str, Any]] = []

    # 1. FD Maturities (next 30 days) & DICGC ₹5L Bank Concentration Warnings
    fds_data = await list_fixed_deposits(
        holder_id=holder_id,
        marginal_tax_rate=0.30,
        current_user=current_user,
        db=db,
    )
    for fd in fds_data["deposits"]:
        if not fd["is_closed"] and 0 <= fd["days_to_maturity"] <= 30:
            alerts.append({
                "category": "FD_MATURITY",
                "severity": "amber",
                "title": f"FD Maturing in {fd['days_to_maturity']} days",
                "detail": f"{fd['holder_name']} — {fd['bank']} (₹{fd['maturity_value']:,.0f} on {fd['maturity_date']})",
                "href": "/fixed-income",
            })
    for warn in fds_data["dicgc_warnings"]:
        alerts.append({
            "category": "DICGC_LIMIT",
            "severity": "rose",
            "title": f"DICGC ₹5L Limit Exceeded at {warn['bank']}",
            "detail": f"{warn['holder_name']} exposure ₹{warn['total_exposure']:,.0f} (excess ₹{warn['excess_above_5l']:,.0f})",
            "href": "/fixed-income",
        })

    # 2. SGB 5-Year Premature Redemption Windows
    gold_data = await compute_gold_summary(db, holder_id=holder_id, eval_date=as_of, user_id=current_user.id)
    for sgb in gold_data["sgb_tranches"]:
        prem_dt = date.fromisoformat(sgb["premature_redemption_start"])
        if sgb["is_premature_eligible"]:
            alerts.append({
                "category": "SGB_REDEMPTION",
                "severity": "emerald",
                "title": f"SGB 5Y Redemption Eligible: {sgb['symbol']}",
                "detail": f"{sgb['holder_name']} — {sgb['grams']}g eligible since {sgb['premature_redemption_start']}",
                "href": "/gold",
            })
        elif 0 <= (prem_dt - as_of).days <= 60:
            alerts.append({
                "category": "SGB_REDEMPTION",
                "severity": "amber",
                "title": f"SGB 5Y Window Opening Soon: {sgb['symbol']}",
                "detail": f"Opens on {sgb['premature_redemption_start']}",
                "href": "/gold",
            })

    # 3. Upcoming LTCG Lots (next 30-60 days)
    harv = await compute_ltcg_harvesting(db, holder_id=holder_id, eval_date=as_of, upcoming_days=60, user_id=current_user.id)
    if harv["upcoming_ltcg_lots"]:
        alerts.append({
            "category": "UPCOMING_LTCG",
            "severity": "emerald",
            "title": f"{len(harv['upcoming_ltcg_lots'])} MF Lots Turning LTCG Soon",
            "detail": f"Crossing >12 calendar months within 60 days; ₹{harv['remaining_exemption']:,.0f} exemption headroom left",
            "href": "/mutual-funds/harvesting",
        })

    # 4. March 31 Balance Entry Reminder (if within Mar 25 - Apr 15 or missing FY-end snapshot)
    mar31 = date(as_of.year if as_of.month <= 4 else as_of.year + 1, 3, 31)
    if abs((as_of - mar31).days) <= 21:
        banks = await list_bank_accounts(holder_id=holder_id, current_user=current_user, db=db)
        missing_mar31 = [
            a for a in banks["accounts"] if not a["latest_as_of_date"] or date.fromisoformat(a["latest_as_of_date"]) < mar31 - timedelta(days=7)
        ]
        if missing_mar31:
            alerts.append({
                "category": "MARCH_31_REMINDER",
                "severity": "amber",
                "title": "March 31 Bank Balance Snapshot Reminder",
                "detail": f"{len(missing_mar31)} savings account(s) need March 31 closing balance logged",
                "href": "/fixed-income",
            })

    # 5. Advance Tax Due Dates & Missing Nominees
    fy = get_fy(as_of)
    holders = (
        await db.execute(select(Holder).where(Holder.user_id == current_user.id))
    ).scalars().all()
    if holder_id is not None:
        holders = [h for h in holders if h.id == holder_id]
    for h in holders:
        tax_sum = await compute_holder_tax_summary(db, h.id, fy=fy)
        for m in tax_sum.get("advance_tax_milestones", []):
            due_dt = date.fromisoformat(m["due_date"])
            if m["shortfall"] > 0 and (m["status"] == "DUE" or 0 <= (due_dt - as_of).days <= 21):
                alerts.append({
                    "category": "ADVANCE_TAX",
                    "severity": "rose" if m["status"] == "DUE" else "amber",
                    "title": f"Advance Tax {m['milestone']} ({h.name})",
                    "detail": f"Cumulative {m['cumulative_pct']}% shortfall: ₹{m['shortfall']:,.0f} due {m['due_date']}",
                    "href": "/tax",
                })
                break

    nom = await get_nominee_matrix(holder_id=holder_id, current_user=current_user, db=db)
    if nom["missing_count"] > 0:
        alerts.append({
            "category": "NOMINEE_MISSING",
            "severity": "amber",
            "title": f"{nom['missing_count']} Account(s)/Folio(s) Missing Nominee",
            "detail": "Update nominees in the Nominee Matrix for complete family coverage",
            "href": "/nominees",
        })

    return {"count": len(alerts), "alerts": alerts}
