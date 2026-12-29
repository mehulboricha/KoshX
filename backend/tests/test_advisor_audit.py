from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal

import pytest

from app.api.wealth import _normalize_bank_name
from app.engine.fifo import LedgerTx
from app.engine.pricing import PriceSeries
from app.models import (
    Asset,
    BankAccount,
    FixedDeposit,
    Holder,
    InsurancePolicy,
    ManualBalance,
    User,
)
from app.services.portfolio import _compute_ltcg_harvesting_sync, compute_dashboard_summary
from app.services.tax_center import _compute_surcharge


def test_surcharge_marginal_relief_at_50l_cliff():
    # Slightly above ₹50L (₹50,10,000) should NOT pay full 10% surcharge jump exceeding ₹10,000 excess
    surcharge = _compute_surcharge(total_income=5_010_000.0, normal_tax=1_200_000.0, cg_tax=0.0, regime="NEW")
    assert surcharge < 120_000.0
    assert surcharge <= 10_000.0


def test_dicgc_bank_name_normalization():
    assert _normalize_bank_name("HDFC") == "HDFC"
    assert _normalize_bank_name("HDFC Bank") == "HDFC"
    assert _normalize_bank_name("HDFC Bank Ltd.") == "HDFC"
    assert _normalize_bank_name("State Bank of India") == "STATE OF"
    assert _normalize_bank_name("ICICI Bank Limited") == "ICICI"


def test_per_pan_ltcg_harvesting_headroom():
    as_of = date(2026, 12, 30)
    fy_start = date(2026, 4, 1)
    fy_end = date(2027, 3, 31)

    h1 = Holder(id=1, user_id=1, name="Alice", pan="AAAAA1111A")
    h2 = Holder(id=2, user_id=1, name="Bob", pan="BBBBB2222B")
    asset = Asset(id=10, asset_class="MF", symbol_or_amfi_code="100001", name="Test Equity Fund")

    buy_dt = as_of - timedelta(days=400)
    buckets = {
        (1, 10, "F1"): [LedgerTx(tx_id=1, date=buy_dt, tx_type="BUY", units=Decimal("1000"), nav_or_price=Decimal("100"), amount=Decimal("100000"), charges=Decimal("0"))],
        (2, 10, "F2"): [LedgerTx(tx_id=2, date=buy_dt, tx_type="BUY", units=Decimal("1000"), nav_or_price=Decimal("100"), amount=Decimal("100000"), charges=Decimal("0"))],
    }
    meta_map = {(1, 10, "F1"): (h1, asset), (2, 10, "F2"): (h2, asset)}
    price_map = {10: PriceSeries([(buy_dt, Decimal("100")), (as_of, Decimal("225"))])}

    res = _compute_ltcg_harvesting_sync(
        as_of=as_of,
        fy="FY 2026-27",
        fy_start=fy_start,
        fy_end=fy_end,
        exemption_limit=Decimal("125000"),
        upcoming_days=60,
        buckets=buckets,
        meta_map=meta_map,
        price_map=price_map,
        ibja_series=PriceSeries([]),
    )
    assert res["exemption_limit"] == 250000.0
    assert res["remaining_exemption"] == 250000.0
    assert len(res["holder_summaries"]) == 2
    assert len(res["harvest_suggestions"]) == 2


@pytest.mark.asyncio
async def test_emergency_runway_excludes_tax_saver_fd_and_includes_emi_insurance(db_session):
    user = User(email="adv@example.com", name="Advisor Test", password_hash="x", role="USER")
    db_session.add(user)
    await db_session.flush()
    h = Holder(user_id=user.id, name="Tester", pan="ABCDE1234F")
    db_session.add(h)
    await db_session.flush()

    bank = BankAccount(holder_id=h.id, bank_name="HDFC", account_type="SAVINGS", is_liquid=True)
    db_session.add(bank)
    await db_session.flush()
    db_session.add(ManualBalance(account_id=bank.id, as_of_date=date(2026, 12, 1), balance=Decimal("300000")))

    # Locked Tax-Saver FD should NOT be counted in liquid emergency cushion
    db_session.add(
        FixedDeposit(
            holder_id=h.id,
            fd_type="TAX_SAVER",
            bank="HDFC Bank",
            principal=Decimal("500000"),
            interest_rate=Decimal("7.0"),
            start_date=date(2025, 1, 1),
            maturity_date=date(2030, 1, 1),
        )
    )
    # Active Insurance (₹24,000/yr -> ₹2,000/mo burn)
    db_session.add(
        InsurancePolicy(
            user_id=user.id,
            holder_id=h.id,
            policy_type="HEALTH",
            policy_name="Care Plus",
            insurer="Care",
            policy_number="P1",
            sum_insured=Decimal("1000000"),
            premium_amount=Decimal("24000"),
            premium_frequency="ANNUAL",
            start_date=date(2026, 1, 1),
            expiry_date=date(2027, 1, 1),
        )
    )
    await db_session.commit()

    summary = await compute_dashboard_summary(db_session, holder_id=h.id, user_id=user.id)
    kpis = summary["kpis"]
    assert kpis["liquid_cushion"] == 300000.0
    assert kpis["monthly_insurance_burn"] == 2000.0
    assert kpis["effective_monthly_burn"] == 102000.0
    assert kpis["emergency_fund_runway_months"] == 2.9
    assert "fi_readiness" in summary
    assert "risk_audit" in summary
