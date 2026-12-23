from __future__ import annotations

from datetime import date
from decimal import Decimal

import pytest

from app.engine.credit_cards import (
    MonthlyLogInput,
    PointValueRule,
    evaluate_monthly_log,
    evaluate_renewal_pacing,
)
from app.engine.vehicles import (
    FuelLogInput,
    ServiceItemInput,
    ServiceVisitInput,
    evaluate_fuel_logs,
    evaluate_service_intervals,
    resolve_fuel_math,
)


def test_credit_card_reward_arr_friend_deductions_and_devaluation_history() -> None:
    history = [
        PointValueRule(currency_slot="PRIMARY", value_inr=Decimal("0.50"), effective_from_month="2025-01"),
        PointValueRule(currency_slot="PRIMARY", value_inr=Decimal("0.25"), effective_from_month="2026-06"),
    ]
    # Before devaluation: 1000 pts @ 0.50 = 500, 200 coins @ 0.25 = 50, cashback 100 => gross 650
    # Friend points: 200 @ 0.50 = 100, friend cashback 50 => friend 150
    # Fee: 590 => net = 650 - 150 - 590 = -90
    res_old = evaluate_monthly_log(
        MonthlyLogInput(
            year_month="2026-05",
            total_debits=Decimal("10000"),
            reward_points_earned=Decimal("1000"),
            secondary_coins_earned=Decimal("200"),
            cashback_earned_inr=Decimal("100"),
            reward_points_given_to_friends=Decimal("200"),
            cashback_given_to_friends_inr=Decimal("50"),
            annual_fee_charged_inr=Decimal("590"),
        ),
        default_primary_val=Decimal("0.25"),
        default_secondary_val=Decimal("0.25"),
        history=history,
    )
    assert res_old.gross_reward_inr == Decimal("650.00")
    assert res_old.friend_giveaway_inr == Decimal("150.00")
    assert res_old.net_reward_inr == Decimal("-90.00")
    assert res_old.gross_arr_pct == pytest.approx(6.50, abs=0.01)
    assert res_old.net_arr_pct == pytest.approx(-0.90, abs=0.01)

    # After devaluation (2026-06): 1000 pts @ 0.25 = 250; zero-spend month safety
    res_zero = evaluate_monthly_log(
        MonthlyLogInput(year_month="2026-06", total_debits=Decimal("0"), reward_points_earned=Decimal("1000")),
        default_primary_val=Decimal("0.25"),
        default_secondary_val=None,
        history=history,
    )
    assert res_zero.gross_reward_inr == Decimal("250.00")
    assert res_zero.gross_arr_pct == 0.0
    assert res_zero.net_arr_pct == 0.0


def test_credit_card_renewal_cycle_pacing_and_ltf_badges() -> None:
    logs = [
        MonthlyLogInput(year_month="2025-12", total_debits=Decimal("50000")),
        MonthlyLogInput(year_month="2026-01", total_debits=Decimal("50000")),
        # Boundary month 2026-12 belongs to next cycle starting 2026-12-27
        MonthlyLogInput(year_month="2026-12", total_debits=Decimal("25000")),
    ]
    # As of 2026-10-20 with 27 Dec renewal: cycle is 2025-12-27 .. 2026-12-26 (2025-12 .. 2026-11)
    pacing = evaluate_renewal_pacing(
        issuance_or_renewal_date=date(2022, 12, 27),
        as_of=date(2026, 10, 20),
        is_ltf=False,
        annual_fee=Decimal("500"),
        include_gst_on_fee=True,
        annual_waiver_target=Decimal("200000"),
        logs=logs,
        status="ACTIVE",
    )
    assert pacing.cycle_start == date(2025, 12, 27)
    assert pacing.cycle_end == date(2026, 12, 26)
    assert pacing.current_cycle_spend == Decimal("100000.00")
    assert pacing.remaining_waiver_spend == Decimal("100000.00")
    assert pacing.months_remaining == 2
    assert pacing.required_monthly_spend == Decimal("50000.00")
    assert pacing.effective_annual_fee_inr == Decimal("590.00")
    assert pacing.status_badge == "ACTION_NEEDED"

    # Final month (<1 month left) clamps months_remaining to 1
    pacing_final = evaluate_renewal_pacing(
        issuance_or_renewal_date=date(2022, 12, 27),
        as_of=date(2026, 12, 20),
        is_ltf=False,
        annual_fee=Decimal("500"),
        include_gst_on_fee=True,
        annual_waiver_target=Decimal("200000"),
        logs=logs,
    )
    assert pacing_final.months_remaining == 1
    assert pacing_final.required_monthly_spend == Decimal("100000.00")

    # LTF card badge & zero fee
    pacing_ltf = evaluate_renewal_pacing(
        issuance_or_renewal_date=date(2022, 12, 27),
        as_of=date(2026, 10, 20),
        is_ltf=True,
        annual_fee=Decimal("500"),
        include_gst_on_fee=True,
        annual_waiver_target=Decimal("200000"),
        logs=logs,
    )
    assert pacing_ltf.status_badge == "LTF"
    assert pacing_ltf.effective_annual_fee_inr == Decimal("0.00")


def test_vehicle_2_of_3_fuel_calculator_and_tank_to_tank_mileage() -> None:
    tot, lts, ppl = resolve_fuel_math(total_cost=Decimal("2000"), price_per_litre=Decimal("100"))
    assert tot == Decimal("2000.00")
    assert lts == Decimal("20.000")
    assert ppl == Decimal("100.00")

    tot2, lts2, ppl2 = resolve_fuel_math(litres=Decimal("15"), price_per_litre=Decimal("96.50"))
    assert tot2 == Decimal("1447.50")
    assert lts2 == Decimal("15.000")

    # Partial fill accumulation + missed fill reset + same-day deterministic sorting
    logs = [
        FuelLogInput(id=1, date=date(2026, 4, 1), odometer=Decimal("1000"), litres=Decimal("30"), total_cost=Decimal("3000"), price_per_litre=Decimal("100"), is_full_tank=True),
        # Partial fill: 10L
        FuelLogInput(id=2, date=date(2026, 4, 10), odometer=Decimal("1200"), litres=Decimal("10"), total_cost=Decimal("1000"), price_per_litre=Decimal("100"), is_full_tank=False),
        # Full tank: 20L -> combined 30L over 600km = 20.0 km/L
        FuelLogInput(id=3, date=date(2026, 4, 20), odometer=Decimal("1600"), litres=Decimal("20"), total_cost=Decimal("2000"), price_per_litre=Decimal("100"), is_full_tank=True),
        # Missed previous fill: resets baseline to 2500km
        FuelLogInput(id=4, date=date(2026, 5, 1), odometer=Decimal("2500"), litres=Decimal("25"), total_cost=Decimal("2500"), price_per_litre=Decimal("100"), is_full_tank=True, missed_previous_fill=True),
        # Next full fill: 300km / 15L = 20.0 km/L
        FuelLogInput(id=5, date=date(2026, 5, 10), odometer=Decimal("2800"), litres=Decimal("15"), total_cost=Decimal("1500"), price_per_litre=Decimal("100"), is_full_tank=True),
    ]
    rows, summaries = evaluate_fuel_logs(logs)
    assert rows[1].mileage_kmpl is None  # partial fill
    assert rows[2].distance_km == Decimal("600")
    assert rows[2].tank_litres == Decimal("30")
    assert rows[2].mileage_kmpl == pytest.approx(20.0, abs=0.01)
    assert rows[3].mileage_kmpl is None  # missed_previous_fill
    assert rows[4].mileage_kmpl == pytest.approx(20.0, abs=0.01)
    # Weighted All-Time = (600 + 300) / (30 + 15) = 20.0 km/L
    assert summaries["all_time"][0].weighted_mileage_kmpl == pytest.approx(20.0, abs=0.01)
    assert summaries["fy"][0].label == "FY 2026-27"


def test_vehicle_service_component_intervals() -> None:
    visits = [
        ServiceVisitInput(id=1, date=date(2025, 1, 10), odometer=Decimal("5000")),
        ServiceVisitInput(id=2, date=date(2025, 7, 10), odometer=Decimal("12500")),
    ]
    items = [
        ServiceItemInput(id=10, visit_id=1, component_key="engine_oil", item_type="PART", description="0W-20 Oil", amount=Decimal("2400")),
        ServiceItemInput(id=11, visit_id=2, component_key="engine_oil", item_type="PART", description="0W-20 Oil", amount=Decimal("2600")),
        ServiceItemInput(id=12, visit_id=2, component_key=None, item_type="DISCOUNT", description="Loyalty Points", amount=Decimal("-400")),
    ]
    intervals = evaluate_service_intervals(visits, items)
    assert intervals[10].occurrence_no == 1
    assert intervals[10].km_since_prev is None
    assert intervals[11].occurrence_no == 2
    assert intervals[11].km_since_prev == Decimal("7500")
    assert intervals[11].days_since_prev == 181
    assert 12 not in intervals


@pytest.mark.asyncio
async def test_credit_cards_and_vehicles_api_isolation_and_backup(tmp_path) -> None:
    from pathlib import Path

    import httpx
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

    from app.database import create_engine_from_url, get_db
    from app.main import create_app
    from app.models import Base

    db_file = Path(tmp_path) / "cc_veh.db"
    engine = create_engine_from_url(f"sqlite+aiosqlite:///{db_file}")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    session_factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)

    app = create_app()

    async def _override_db():
        async with session_factory() as s:
            yield s

    app.dependency_overrides[get_db] = _override_db

    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            await client.post(
                "/api/auth/setup",
                json={"email": "garage@koshx.local", "name": "Garage User", "password": "StrongPassword1!"},
            )
            h = (
                await client.post(
                    "/api/holders",
                    json={"name": "Primary Holder", "pan": "CCVEH1234F", "default_tax_regime": "NEW"},
                )
            ).json()

            # Baseline Net Worth & Tax must stay 0 regardless of Credit Card & Vehicle entries
            base_nw = (await client.get("/api/portfolio/summary")).json()["kpis"]["total_net_worth"]
            assert base_nw == 0.0

            # 1. Credit Cards lifecycle + batch matrix + CSV dry-run
            c_res = await client.post(
                "/api/credit-cards",
                json={
                    "holder_id": h["id"],
                    "name": "BoB HPCL Energise",
                    "issuer_bank": "Bank of Baroda",
                    "network": "RUPAY",
                    "last_4_digits": "4860",
                    "issuance_or_renewal_date": "2024-12-27",
                    "is_ltf": False,
                    "annual_fee": 499,
                    "include_gst_on_fee": True,
                    "annual_waiver_target": 50000,
                    "primary_reward_name": "Reward Points",
                    "primary_point_value_inr": 0.25,
                    "secondary_reward_name": "Happy Coins",
                    "secondary_point_value_inr": 0.25,
                },
            )
            assert c_res.status_code == 201
            cid = c_res.json()["id"]

            batch = await client.post(
                "/api/credit-cards/logs/batch",
                json={
                    "year_month": "2026-11",
                    "entries": [
                        {
                            "card_id": cid,
                            "total_debits": 25000,
                            "reward_points_earned": 2000,
                            "secondary_coins_earned": 400,
                            "cashback_earned_inr": 150,
                            "reward_points_given_to_friends": 200,
                            "annual_fee_charged_inr": 0,
                        }
                    ],
                },
            )
            assert batch.status_code == 200
            assert batch.json()["saved"] == 1

            cc_sum = (await client.get("/api/credit-cards/summary")).json()
            assert cc_sum["counts"]["active"] == 1
            # (2000*0.25 + 400*0.25 + 150) - (200*0.25) = 750 - 50 = 700
            assert cc_sum["kpis"]["total_net_reward_inr"] == pytest.approx(700.0, abs=0.01)

            cc_det = (await client.get(f"/api/credit-cards/{cid}")).json()
            assert cc_det["grand_total"]["net_reward_inr"] == pytest.approx(700.0, abs=0.01)
            assert len(cc_det["grouped"]["fy"]) == 1

            # Close & Reopen card
            await client.patch(f"/api/credit-cards/{cid}", json={"status": "CLOSED", "closed_reason": "Upgraded"})
            assert (await client.get("/api/credit-cards/summary", params={"status": "CLOSED"})).json()["counts"]["closed"] == 1
            await client.patch(f"/api/credit-cards/{cid}", json={"status": "ACTIVE"})

            # Strict 1-entry-per-month + PATCH endpoints on Credit Cards
            dup_post = await client.post(
                f"/api/credit-cards/{cid}/logs",
                json={"year_month": "2026-11", "total_debits": 1000},
            )
            assert dup_post.status_code == 409
            ok_post = await client.post(
                f"/api/credit-cards/{cid}/logs",
                json={"year_month": "2026-10", "total_debits": 5000, "reward_points_earned": 200},
            )
            assert ok_post.status_code == 201
            oct_log_id = ok_post.json()["id"]

            by_mo = (await client.get("/api/credit-cards/logs/by-month", params={"year_month": "2026-10"})).json()
            assert str(cid) in by_mo["logs"]
            assert by_mo["logs"][str(cid)]["total_debits"] == pytest.approx(5000.0)

            colliding_patch = await client.patch(
                f"/api/credit-cards/{cid}/logs/{oct_log_id}",
                json={"year_month": "2026-11"},
            )
            assert colliding_patch.status_code == 409
            ok_patch = await client.patch(
                f"/api/credit-cards/{cid}/logs/{oct_log_id}",
                json={"total_debits": 6000, "notes": "Updated Oct"},
            )
            assert ok_patch.status_code == 200
            await client.delete(f"/api/credit-cards/{cid}/logs/{oct_log_id}")

            # 2. Vehicles lifecycle + 2-of-3 fuel + intervals + gross/net
            v_res = await client.post(
                "/api/vehicles",
                json={
                    "name": "City Hybrid",
                    "registration_no": "GJ01AB1234",
                    "make": "Honda",
                    "model": "City e:HEV",
                    "year": 2024,
                    "fuel_type": "PETROL",
                    "tank_capacity": 40,
                    "purchase_date": "2024-04-01",
                    "purchase_odometer": 1000,
                },
            )
            assert v_res.status_code == 201
            vid = v_res.json()["id"]

            f1 = await client.post(
                f"/api/vehicles/{vid}/fuel-logs",
                json={"date": "2026-10-01", "odometer": 10000, "total_cost": 3000, "price_per_litre": 100, "is_full_tank": True},
            )
            assert f1.status_code == 201
            f2 = await client.post(
                f"/api/vehicles/{vid}/fuel-logs",
                json={"date": "2026-10-15", "odometer": 10600, "litres": 25, "price_per_litre": 100, "is_full_tank": True},
            )
            assert f2.status_code == 201
            f2_id = f2.json()["id"]

            # Edit fuel log with 2-of-3 recalculation
            f2_patch = await client.patch(
                f"/api/vehicles/{vid}/fuel-logs/{f2_id}",
                json={"litres": 26, "price_per_litre": 100, "total_cost": None, "notes": "Highway fill"},
            )
            assert f2_patch.status_code == 200

            ft_res = await client.post(
                f"/api/vehicles/{vid}/fastag-logs",
                json={"date": "2026-10-10", "entry_type": "TOLL", "description": "Vadodara Toll", "amount": 250},
            )
            assert (await client.patch(
                f"/api/vehicles/{vid}/fastag-logs/{ft_res.json()['id']}",
                json={"amount": 300},
            )).status_code == 200

            sv_res = await client.post(
                f"/api/vehicles/{vid}/service-visits",
                json={
                    "date": "2026-10-20",
                    "odometer": 10800,
                    "title": "10k Service",
                    "workshop": "Honda Care",
                    "line_items": [
                        {"component_key": "engine_oil", "item_type": "PART", "description": "0W-20 Oil", "amount": 2400},
                        {"item_type": "DISCOUNT", "description": "Coupon", "amount": -400},
                    ],
                },
            )
            assert (await client.patch(
                f"/api/vehicles/{vid}/service-visits/{sv_res.json()['id']}",
                json={
                    "title": "10k Service Updated",
                    "line_items": [
                        {"component_key": "engine_oil", "item_type": "PART", "description": "0W-20 Oil", "amount": 2400},
                        {"item_type": "DISCOUNT", "description": "Coupon", "amount": -400},
                    ],
                },
            )).status_code == 200

            acc_res = await client.post(
                f"/api/vehicles/{vid}/accessories",
                json={"item_name": "Dashcam", "date": "2026-10-20", "amount": 5000},
            )
            assert (await client.patch(
                f"/api/vehicles/{vid}/accessories/{acc_res.json()['id']}",
                json={"amount": 4500, "category": "Electronics"},
            )).status_code == 200

            rb_res = await client.post(
                f"/api/vehicles/{vid}/reimbursements",
                json={"date": "2026-10-21", "payer_name": "Friend", "description": "Highway Trip", "amount": 1000},
            )
            assert (await client.patch(
                f"/api/vehicles/{vid}/reimbursements/{rb_res.json()['id']}",
                json={"amount": 1200},
            )).status_code == 200

            await client.post(
                f"/api/vehicles/{vid}/notes",
                json={"title": "Infotainment Firmware", "content": "80TA_08_10", "tag": "Firmware", "is_pinned": True},
            )

            v_det = (await client.get(f"/api/vehicles/{vid}")).json()
            assert v_det["live_odometer"] == pytest.approx(10800.0, abs=0.1)
            assert v_det["totals"]["fuel_total"] == pytest.approx(5600.0, abs=0.1)
            assert v_det["totals"]["fastag_total"] == pytest.approx(300.0, abs=0.1)
            assert v_det["totals"]["maintenance_total"] == pytest.approx(2000.0, abs=0.1)
            assert v_det["totals"]["accessories_total"] == pytest.approx(4500.0, abs=0.1)
            assert v_det["totals"]["gross_total"] == pytest.approx(12400.0, abs=0.1)
            assert v_det["totals"]["net_total"] == pytest.approx(11200.0, abs=0.1)
            assert len(v_det["component_summary"]) == 1
            assert v_det["component_summary"][0]["component_key"] == "engine_oil"

            # Revert extra edits to keep original export/summary assertions clean
            await client.delete(f"/api/vehicles/{vid}/accessories/{acc_res.json()['id']}")

            # 3. Verify strict isolation from Net Worth & Tax
            assert (await client.get("/api/portfolio/summary")).json()["kpis"]["total_net_worth"] == 0.0
            tax_sum = (await client.get("/api/tax/summary", params={"holder_id": h["id"], "fy": "FY 2026-27"})).json()
            assert tax_sum["comparison"]["new_regime"]["total_tax_liability"] == 0.0

            # 4. Verify Personal Export includes credit_cards & vehicles
            exp = (await client.get("/api/system/export/my-data")).json()
            assert len(exp["data"]["credit_cards"]) == 1
            assert len(exp["data"]["credit_card_monthly_logs"]) == 1
            assert len(exp["data"]["vehicles"]) == 1
            assert len(exp["data"]["fuel_logs"]) == 2
    finally:
        await engine.dispose()
