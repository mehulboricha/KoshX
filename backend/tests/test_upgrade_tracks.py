from __future__ import annotations

import json
from datetime import date, timedelta
from decimal import Decimal

import httpx
import pytest
from fastapi import Request
from sqlalchemy import select

from app.api.action_center import (
    AlertPreferencesUpdate,
    AlertSnoozePayload,
    get_action_center,
    snooze_action_center_alerts,
    unsnooze_action_center_alerts,
    update_action_center_preferences,
)
from app.api.insurance import (
    InsurancePolicyCreate,
    InsuranceRenewRequest,
    create_insurance_policy,
    list_insurance_policies,
    renew_insurance_policy,
)
from app.api.system import get_connectivity_status
from app.api.vehicles import (
    OdometerUpdate,
    PucUpdate,
    ServiceRuleCreate,
    create_vehicle_service_rule,
    get_vehicle_detail,
    update_vehicle_odometer,
    update_vehicle_puc,
)
from app.api.wealth import get_nominee_matrix
from app.engine.insurance import annualize_premium, evaluate_policy_status
from app.engine.vehicles import (
    ServiceItemInput,
    ServiceRuleInput,
    ServiceVisitInput,
    compute_effective_odometer,
    compute_rolling_km_per_day,
    evaluate_vehicle_service_rules,
)
from app.models import FixedDeposit, Holder, InsurancePolicy, User, Vehicle
from app.services.auth import hash_password
from app.services.connectivity import (
    is_wan_circuit_open,
    mark_wan_online,
    trip_wan_circuit,
)
from app.services.response_cache import (
    get_effective_epoch,
    invalidate_response_cache,
    serve_cached_json,
)
from app.services.tax_center import compute_holder_tax_summary


def _make_request(if_none_match: str | None = None) -> Request:
    headers = []
    if if_none_match is not None:
        headers.append((b"if-none-match", if_none_match.encode("utf-8")))
    return Request({"type": "http", "method": "GET", "path": "/api/test", "headers": headers})


def test_insurance_engine_annualize_and_status() -> None:
    assert annualize_premium(Decimal("1200"), "MONTHLY") == Decimal("14400.00")
    assert annualize_premium(Decimal("5000"), "QUARTERLY") == Decimal("20000.00")
    assert annualize_premium(Decimal("10000"), "SEMI_ANNUAL") == Decimal("20000.00")
    assert annualize_premium(Decimal("15000"), "ANNUAL") == Decimal("15000.00")

    today = date(2026, 6, 1)
    assert (
        evaluate_policy_status(
            expiry_date=today + timedelta(days=15),
            status="ACTIVE",
            grace_period_days=0,
            alert_days_before=90,
            as_of=today,
        ).effective_status
        == "EXPIRING_SOON"
    )
    assert (
        evaluate_policy_status(
            expiry_date=today - timedelta(days=5),
            status="ACTIVE",
            grace_period_days=15,
            alert_days_before=90,
            as_of=today,
        ).effective_status
        == "IN_GRACE"
    )
    assert (
        evaluate_policy_status(
            expiry_date=today - timedelta(days=20),
            status="ACTIVE",
            grace_period_days=15,
            alert_days_before=90,
            as_of=today,
        ).effective_status
        == "EXPIRED"
    )
    assert (
        evaluate_policy_status(
            expiry_date=today + timedelta(days=120),
            status="ACTIVE",
            grace_period_days=0,
            alert_days_before=90,
            as_of=today,
        ).effective_status
        == "ACTIVE"
    )
    assert (
        evaluate_policy_status(
            expiry_date=today + timedelta(days=10),
            status="ARCHIVED",
            grace_period_days=0,
            alert_days_before=90,
            as_of=today,
        ).effective_status
        == "ARCHIVED"
    )


def test_vehicle_predictive_service_engine() -> None:
    today = date(2026, 6, 1)
    odo, odo_date, src = compute_effective_odometer(
        purchase_odo=Decimal("1000"),
        purchase_date=date(2025, 1, 1),
        current_odo=Decimal("12500"),
        current_odo_date=date(2026, 5, 1),
        fuel_logs=[(date(2026, 4, 15), Decimal("11500"))],
        service_visits=[],
    )
    assert odo == Decimal("12500")
    assert odo_date == date(2026, 5, 1)
    assert src == "manual"

    km_per_day = compute_rolling_km_per_day(
        [
            (date(2025, 12, 1), Decimal("7000")),
            (date(2026, 5, 1), Decimal("12500")),
        ],
        as_of=today,
    )
    assert km_per_day is not None and km_per_day > 30.0

    preds = evaluate_vehicle_service_rules(
        rules=[
            ServiceRuleInput(
                id=1,
                component_key="engine_oil",
                label="Engine Oil",
                interval_km=10000,
                interval_months=12,
                alert_days_before=90,
                alert_km_before=1500,
            )
        ],
        visits=[ServiceVisitInput(id=10, date=date(2025, 10, 1), odometer=Decimal("4500"))],
        items=[
            ServiceItemInput(
                id=1,
                visit_id=10,
                component_key="engine_oil",
                item_type="PART",
                description="Engine Oil",
                amount=Decimal("2500"),
            )
        ],
        purchase_date=date(2025, 1, 1),
        purchase_odo=Decimal("1000"),
        effective_odo=Decimal("12500"),
        last_odo_date=date(2026, 5, 1),
        km_per_day=km_per_day,
        as_of=today,
    )
    assert len(preds) == 1
    assert preds[0].severity in {"amber", "rose", "emerald"}
    assert "Engine Oil" in preds[0].explanation


@pytest.mark.asyncio
async def test_insurance_vehicle_alerts_and_isolation(db_session) -> None:
    user = (await db_session.execute(select(User).where(User.id == 1))).scalar_one()
    other = User(
        id=2,
        email="other@koshx.local",
        name="Other User",
        password_hash=hash_password("Pass123!"),
        role="USER",
        is_active=True,
    )
    db_session.add(other)
    holder = Holder(user_id=1, name="Alice", pan="ABCDE1234F", holder_type="INDIVIDUAL", default_tax_regime="NEW")
    db_session.add(holder)
    await db_session.flush()

    vehicle = Vehicle(
        user_id=1,
        name="Daily Car",
        registration_no="MH01AB1234",
        make="Maruti",
        model="Swift",
        year=2022,
        fuel_type="PETROL",
        purchase_date=date(2022, 1, 1),
        purchase_odometer=Decimal("0"),
    )
    db_session.add(vehicle)
    await db_session.flush()

    # Create motor policy expiring in 20 days
    exp = date.today() + timedelta(days=20)
    created = await create_insurance_policy(
        InsurancePolicyCreate(
            holder_id=holder.id,
            vehicle_id=vehicle.id,
            policy_type="MOTOR",
            policy_name="Zero Dep Motor",
            insurer="ICICI Lombard",
            policy_number="POL999",
            sum_insured=600000,
            premium_amount=14000,
            premium_frequency="ANNUAL",
            start_date=exp - timedelta(days=365),
            expiry_date=exp,
            nominee_name="Bob",
            ncb_pct=25,
        ),
        current_user=user,
        db=db_session,
    )
    pid = created["id"]

    # Isolation: user 2 sees 0 policies (and returns ETag + 304)
    other_resp = await list_insurance_policies(
        request=_make_request(),
        status="ACTIVE",
        policy_type=None,
        holder_id=None,
        vehicle_id=None,
        q="",
        current_user=other,
        db=db_session,
    )
    assert other_resp.status_code == 200
    other_list = json.loads(other_resp.body)
    assert other_list["kpis"]["active_count"] == 0
    other_304 = await list_insurance_policies(
        request=_make_request(other_resp.headers["etag"]),
        status="ACTIVE",
        policy_type=None,
        holder_id=None,
        vehicle_id=None,
        q="",
        current_user=other,
        db=db_session,
    )
    assert other_304.status_code == 304

    # Nominee Matrix includes read-only insurance policy
    nom_resp = await get_nominee_matrix(request=_make_request(), holder_id=None, current_user=user, db=db_session)
    nom = json.loads(nom_resp.body)
    assert any(r["entity_type"] == "INSURANCE" and r["nominee_name"] == "Bob" for r in nom["entries"])

    # Vehicle odometer, PUC, and service rule
    await update_vehicle_odometer(vehicle.id, OdometerUpdate(odometer=Decimal("18500")), current_user=user, db=db_session)
    await update_vehicle_puc(
        vehicle.id,
        PucUpdate(puc_expiry_date=date.today() + timedelta(days=15), puc_number="PUC123"),
        current_user=user,
        db=db_session,
    )
    await create_vehicle_service_rule(
        vehicle.id,
        ServiceRuleCreate(
            component_key="engine_oil",
            label="Engine Oil",
            interval_km=10000,
            interval_months=12,
        ),
        current_user=user,
        db=db_session,
    )

    v_resp = await get_vehicle_detail(_make_request(), vehicle.id, current_user=user, db=db_session)
    v_detail = json.loads(v_resp.body)
    assert v_detail["linked_insurance"]["policy_name"] == "Zero Dep Motor"
    assert len(v_detail["service_predictions"]) == 1

    # Alerts Center sees insurance + PUC + service alerts
    ac_resp = await get_action_center(_make_request(), holder_id=None, current_user=user, db=db_session)
    ac = json.loads(ac_resp.body)
    cats = {a["category"] for a in ac["alerts"]}
    assert "INSURANCE_EXPIRY" in cats
    assert "VEHICLE_PUC" in cats
    assert "VEHICLE_SERVICE" in cats

    # Snooze & Unsnooze
    ins_alert = next(a for a in ac["alerts"] if a["category"] == "INSURANCE_EXPIRY")
    await snooze_action_center_alerts(
        AlertSnoozePayload(alert_ids=[ins_alert["id"]], days=7),
        current_user=user,
        db=db_session,
    )
    await invalidate_response_cache(db_session, user_id=user.id, domains=("alerts",))
    ac_snoozed = json.loads(
        (await get_action_center(_make_request(), holder_id=None, current_user=user, db=db_session)).body
    )
    assert ac_snoozed["snoozed_count"] >= 1
    await unsnooze_action_center_alerts(
        AlertSnoozePayload(alert_ids=[ins_alert["id"]]),
        current_user=user,
        db=db_session,
    )

    # Preferences update
    prefs = await update_action_center_preferences(
        AlertPreferencesUpdate(puc_alert_days=45, include_credit_cards=False),
        current_user=user,
        db=db_session,
    )
    assert prefs["puc_alert_days"] == 45
    assert prefs["include_credit_cards"] is False

    # Renewing policy clears expiry alert
    await renew_insurance_policy(
        pid,
        InsuranceRenewRequest(
            renewal_date=date.today(),
            new_expiry_date=date.today() + timedelta(days=365),
            premium_paid=13500,
            ncb_pct=35,
        ),
        current_user=user,
        db=db_session,
    )
    pol = (await db_session.execute(select(InsurancePolicy).where(InsurancePolicy.id == pid))).scalar_one()
    assert pol.ncb_pct == Decimal("35")


@pytest.mark.asyncio
async def test_connectivity_circuit_breaker_and_etag_cache(db_session) -> None:
    user = (await db_session.execute(select(User).where(User.id == 1))).scalar_one()
    mark_wan_online()
    assert is_wan_circuit_open() is False
    trip_wan_circuit(httpx.ConnectTimeout("timed out"))
    assert is_wan_circuit_open() is True

    conn = await get_connectivity_status(_current_user=user, db=db_session)
    assert conn["wan_online"] is False
    assert conn["circuit_open"] is True
    mark_wan_online()
    assert is_wan_circuit_open() is False

    # Response cache ETag + 304 + domain epoch isolation
    calls = {"portfolio": 0, "vehicles": 0}

    async def compute_portfolio() -> dict:
        calls["portfolio"] += 1
        return {"ok": True, "n": calls["portfolio"]}

    async def compute_vehicles() -> dict:
        calls["vehicles"] += 1
        return {"v": calls["vehicles"]}

    resp_200 = await serve_cached_json(
        _make_request(),
        db_session,
        namespace="dashboard_summary",
        user_id=1,
        params={"q": 1},
        compute_fn=compute_portfolio,
        persist=False,
    )
    assert resp_200.status_code == 200
    etag = resp_200.headers["etag"]

    resp_304 = await serve_cached_json(
        _make_request(etag),
        db_session,
        namespace="dashboard_summary",
        user_id=1,
        params={"q": 1},
        compute_fn=compute_portfolio,
        persist=False,
    )
    assert resp_304.status_code == 304
    assert calls["portfolio"] == 1

    # Bumping vehicles domain must NOT invalidate portfolio
    ep_before = await get_effective_epoch(db_session, user_id=1, domain="portfolio")
    await invalidate_response_cache(db_session, user_id=1, domains=("vehicles",))
    ep_after = await get_effective_epoch(db_session, user_id=1, domain="portfolio")
    assert ep_before == ep_after

    resp_still_304 = await serve_cached_json(
        _make_request(etag),
        db_session,
        namespace="dashboard_summary",
        user_id=1,
        params={"q": 1},
        compute_fn=compute_portfolio,
        persist=False,
    )
    assert resp_still_304.status_code == 304
    assert calls["portfolio"] == 1


@pytest.mark.asyncio
async def test_tax_center_closed_fd_zero_interest(db_session) -> None:
    holder = Holder(user_id=1, name="Tax Tester", pan="ZZZZZ1234Z", holder_type="INDIVIDUAL", default_tax_regime="NEW")
    db_session.add(holder)
    await db_session.flush()

    db_session.add(
        FixedDeposit(
            holder_id=holder.id,
            fd_type="FD",
            bank="HDFC",
            principal=Decimal("500000"),
            interest_rate=Decimal("7.5"),
            compounding_freq="QUARTERLY",
            payout_type="CUMULATIVE",
            start_date=date(2024, 5, 1),
            maturity_date=date(2027, 5, 1),
            is_closed=True,
            closed_date=date(2025, 6, 15),
        )
    )
    await db_session.commit()

    # In FY 2025-26, FD closed on 2025-06-15 earns pro-rata interest until closure; in FY 2026-27 it earns 0.0
    summary_2526 = await compute_holder_tax_summary(db_session, holder.id, "FY 2025-26")
    assert 0.0 < summary_2526["auto_income"]["fd_interest"] < 15000.0
    summary_2627 = await compute_holder_tax_summary(db_session, holder.id, "FY 2026-27")
    assert summary_2627["auto_income"]["fd_interest"] == 0.0
