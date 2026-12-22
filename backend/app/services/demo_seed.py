from __future__ import annotations

import math
from datetime import date, timedelta
from decimal import Decimal

from dateutil.relativedelta import relativedelta
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.engine.tax_rules import get_fy, today_ist
from app.models import (
    Asset,
    BankAccount,
    CreditCard,
    CreditCardMilestone,
    CreditCardMonthlyLog,
    CreditCardPointValueHistory,
    FastagLog,
    FixedDeposit,
    FuelLog,
    Goal,
    GoalAllocation,
    Holder,
    Loan,
    LoanPrepayment,
    LoanRateChange,
    ManualBalance,
    NpsContribution,
    NpsValuation,
    PpfEpfAccount,
    PpfEpfLedger,
    PriceHistory,
    RecurringIncome,
    ServiceLineItem,
    ServiceVisit,
    TaxManualIncome,
    TaxPaid,
    Transaction,
    Vehicle,
    VehicleAccessory,
    VehicleNote,
    VehicleSharedReimbursement,
)
from app.services.defaults import ensure_default_cas_rules


async def _get_or_create_asset(
    db: AsyncSession,
    *,
    asset_class: str,
    symbol_or_amfi_code: str,
    name: str,
    amc_or_issuer: str | None = None,
    isin: str | None = None,
    equity_pct: Decimal = Decimal("0"),
    debt_pct: Decimal = Decimal("0"),
    gold_pct: Decimal = Decimal("0"),
    metadata_json: dict | None = None,
) -> Asset:
    existing = (
        await db.execute(
            select(Asset).where(
                Asset.asset_class == asset_class,
                Asset.symbol_or_amfi_code == symbol_or_amfi_code,
            )
        )
    ).scalar_one_or_none()
    if existing:
        return existing
    asset = Asset(
        asset_class=asset_class,
        symbol_or_amfi_code=symbol_or_amfi_code,
        isin=isin,
        name=name,
        amc_or_issuer=amc_or_issuer,
        equity_pct=equity_pct,
        debt_pct=debt_pct,
        gold_pct=gold_pct,
        metadata_json=metadata_json,
    )
    db.add(asset)
    await db.flush()
    return asset


async def seed_demo_family_data(db: AsyncSession, user_id: int = 1) -> dict:
    await ensure_default_cas_rules(db)
    existing = (await db.execute(select(Holder).where(Holder.user_id == user_id))).scalars().first()
    if existing:
        return {"seeded": False, "message": "Data already exists in database"}

    today = today_ist()
    h1 = Holder(user_id=user_id, name="Aarav Sharma", pan="ABCDE1234F", dob=date(1991, 6, 15), default_tax_regime="NEW")
    h2 = Holder(user_id=user_id, name="Priya Sharma", pan="FGHIJ5678K", dob=date(1993, 9, 22), default_tax_regime="OLD")
    db.add_all([h1, h2])
    await db.flush()

    nifty = await _get_or_create_asset(
        db,
        asset_class="BENCHMARK",
        symbol_or_amfi_code="^NSEI",
        name="Nifty 50 Index",
        amc_or_issuer="NSE",
        equity_pct=Decimal("100"),
    )
    sensex = await _get_or_create_asset(
        db,
        asset_class="BENCHMARK",
        symbol_or_amfi_code="^BSESN",
        name="BSE Sensex Index",
        amc_or_issuer="BSE",
        equity_pct=Decimal("100"),
    )
    nifty500 = await _get_or_create_asset(
        db,
        asset_class="BENCHMARK",
        symbol_or_amfi_code="^CRSLDX",
        name="Nifty 500 Index",
        amc_or_issuer="NSE",
        equity_pct=Decimal("100"),
    )
    ibja = await _get_or_create_asset(
        db,
        asset_class="BENCHMARK",
        symbol_or_amfi_code="IBJA_999",
        name="IBJA 999 Pure Gold (per gram)",
        amc_or_issuer="IBJA",
        gold_pct=Decimal("100"),
    )
    ppfas = await _get_or_create_asset(
        db,
        asset_class="MF",
        symbol_or_amfi_code="122639",
        isin="INF879O01027",
        name="Parag Parikh Flexi Cap Fund Direct Growth",
        amc_or_issuer="PPFAS Mutual Fund",
        equity_pct=Decimal("100"),
    )
    hdfc_mid = await _get_or_create_asset(
        db,
        asset_class="MF",
        symbol_or_amfi_code="118989",
        isin="INF179K01XQ0",
        name="HDFC Mid-Cap Opportunities Fund Direct Growth",
        amc_or_issuer="HDFC Mutual Fund",
        equity_pct=Decimal("100"),
    )
    icici_liq = await _get_or_create_asset(
        db,
        asset_class="MF",
        symbol_or_amfi_code="120586",
        isin="INF109K01VQ1",
        name="ICICI Prudential Liquid Fund Direct Growth",
        amc_or_issuer="ICICI Prudential MF",
        debt_pct=Decimal("100"),
    )
    tcs_eq = await _get_or_create_asset(
        db,
        asset_class="EQUITY",
        symbol_or_amfi_code="TCS.NS",
        name="Tata Consultancy Services Ltd",
        amc_or_issuer="NSE",
        equity_pct=Decimal("100"),
    )
    sgb_2021 = await _get_or_create_asset(
        db,
        asset_class="SGB",
        symbol_or_amfi_code="SGBJUN29I",
        name="Sovereign Gold Bond 2021-22 Series I",
        amc_or_issuer="RBI",
        gold_pct=Decimal("100"),
        metadata_json={
            "issue_date": "2021-06-01",
            "issue_price": 4777,
            "coupon_rate": 0.025,
            "interest_freq": "SEMI_ANNUAL",
        },
    )
    phys_gold = await _get_or_create_asset(
        db,
        asset_class="PHYSICAL_GOLD",
        symbol_or_amfi_code="GOLD_22K_JEWEL",
        name="22K Family Jewellery Vault",
        amc_or_issuer="Tanishq",
        gold_pct=Decimal("100"),
        metadata_json={"purity_karat": 22, "locker_location": "HDFC Bank Locker #412"},
    )
    gold_etf = await _get_or_create_asset(
        db,
        asset_class="GOLD_ETF",
        symbol_or_amfi_code="HDFCGOLD.NS",
        name="HDFC Gold Exchange Traded Fund",
        amc_or_issuer="HDFC AMC",
        gold_pct=Decimal("100"),
    )
    nps_e = await _get_or_create_asset(
        db,
        asset_class="NPS",
        symbol_or_amfi_code="SM001001",
        name="HDFC Pension Fund Scheme E - Tier I",
        amc_or_issuer="HDFC Pension",
        equity_pct=Decimal("100"),
        metadata_json={"pfm": "HDFC Pension", "tier": "TIER_1", "scheme_type": "E"},
    )
    nps_g = await _get_or_create_asset(
        db,
        asset_class="NPS",
        symbol_or_amfi_code="SM001003",
        name="HDFC Pension Fund Scheme G - Tier I",
        amc_or_issuer="HDFC Pension",
        debt_pct=Decimal("100"),
        metadata_json={"pfm": "HDFC Pension", "tier": "TIER_1", "scheme_type": "G"},
    )

    demo_assets = [nifty, sensex, nifty500, ibja, ppfas, hdfc_mid, icici_liq, tcs_eq, gold_etf, nps_e, nps_g]
    demo_asset_ids = [a.id for a in demo_assets]
    real_px_assets = set(
        (
            await db.execute(
                select(PriceHistory.asset_id)
                .where(
                    PriceHistory.asset_id.in_(demo_asset_ids),
                    PriceHistory.source != "DEMO",
                )
                .distinct()
            )
        ).scalars().all()
    )
    existing_px_rows = (
        await db.execute(
            select(PriceHistory.asset_id, PriceHistory.date).where(
                PriceHistory.asset_id.in_(demo_asset_ids)
            )
        )
    ).all()
    existing_px_set = {(int(r[0]), r[1]) for r in existing_px_rows}

    # Generate 24 months of clean price curves only for assets lacking real market prices
    start_px = today - timedelta(days=760)
    d = start_px
    step = 0
    while d <= today:
        if d.weekday() < 5:
            t = step / 252.0
            wave = 1.0 + 0.03 * math.sin(step / 14.0)
            points = [
                (nifty.id, Decimal(str(round(19500 * (1.14 ** t) * wave, 2)))),
                (sensex.id, Decimal(str(round(65000 * (1.14 ** t) * wave, 2)))),
                (nifty500.id, Decimal(str(round(16800 * (1.16 ** t) * wave, 2)))),
                (ppfas.id, Decimal(str(round(62.5 * (1.19 ** t) * wave, 4)))),
                (hdfc_mid.id, Decimal(str(round(125.0 * (1.22 ** t) * wave, 4)))),
                (icici_liq.id, Decimal(str(round(340.0 * (1.072 ** t), 4)))),
                (tcs_eq.id, Decimal(str(round(3550.0 * (1.15 ** t) * wave, 2)))),
                (gold_etf.id, Decimal(str(round(52.0 * (1.16 ** t), 2)))),
                (ibja.id, Decimal(str(round(6100.0 * (1.17 ** t), 2)))),
                (nps_e.id, Decimal(str(round(38.0 * (1.16 ** t) * wave, 4)))),
                (nps_g.id, Decimal(str(round(33.5 * (1.085 ** t), 4)))),
            ]
            for aid, px in points:
                if aid not in real_px_assets and (aid, d) not in existing_px_set:
                    db.add(PriceHistory(asset_id=aid, date=d, price=px, source="DEMO"))
            step += 1
        d += timedelta(days=1)

    # Transactions across holders
    txs = [
        Transaction(holder_id=h1.id, asset_id=ppfas.id, folio_or_ref="10293847", date=today - timedelta(days=720), type="BUY", units=Decimal("1500"), nav_or_price=Decimal("62.80"), amount=Decimal("94200"), nominee_name="Priya Sharma"),
        Transaction(holder_id=h1.id, asset_id=ppfas.id, folio_or_ref="10293847", date=today - timedelta(days=500), type="SIP", units=Decimal("1000"), nav_or_price=Decimal("71.20"), amount=Decimal("71200"), nominee_name="Priya Sharma"),
        Transaction(holder_id=h1.id, asset_id=ppfas.id, folio_or_ref="10293847", date=today - timedelta(days=340), type="SIP", units=Decimal("800"), nav_or_price=Decimal("77.50"), amount=Decimal("62000"), nominee_name="Priya Sharma"),
        Transaction(holder_id=h1.id, asset_id=ppfas.id, folio_or_ref="10293847", date=today - timedelta(days=120), type="SIP", units=Decimal("600"), nav_or_price=Decimal("85.00"), amount=Decimal("51000"), nominee_name="Priya Sharma"),
        Transaction(holder_id=h1.id, asset_id=ppfas.id, folio_or_ref="10293847", date=today - timedelta(days=45), type="IDCW_PAYOUT", units=Decimal("0"), nav_or_price=Decimal("0"), amount=Decimal("6400"), notes="IDCW cash payout"),
        Transaction(holder_id=h1.id, asset_id=hdfc_mid.id, folio_or_ref="55443322", date=today - timedelta(days=600), type="BUY", units=Decimal("1200"), nav_or_price=Decimal("132.00"), amount=Decimal("158400")),
        Transaction(holder_id=h1.id, asset_id=hdfc_mid.id, folio_or_ref="55443322", date=today - timedelta(days=90), type="SELL", units=Decimal("200"), nav_or_price=Decimal("182.00"), amount=Decimal("36400")),
        Transaction(holder_id=h1.id, asset_id=tcs_eq.id, folio_or_ref="ZERODHA-EQ", date=today - timedelta(days=420), type="BUY", units=Decimal("40"), nav_or_price=Decimal("3720.00"), amount=Decimal("148800"), nominee_name="Priya Sharma"),
        Transaction(holder_id=h1.id, asset_id=sgb_2021.id, folio_or_ref="SGB-1", date=date(2021, 6, 1), type="BUY", units=Decimal("25"), nav_or_price=Decimal("4777"), amount=Decimal("119425"), nominee_name="Priya Sharma"),
        Transaction(holder_id=h1.id, asset_id=nps_e.id, folio_or_ref="110099887766", date=today - timedelta(days=540), type="BUY", units=Decimal("3000"), nav_or_price=Decimal("40.00"), amount=Decimal("120000"), nominee_name="Priya Sharma"),
        Transaction(holder_id=h1.id, asset_id=nps_g.id, folio_or_ref="110099887766", date=today - timedelta(days=540), type="BUY", units=Decimal("1500"), nav_or_price=Decimal("34.00"), amount=Decimal("51000"), nominee_name="Priya Sharma"),
        Transaction(holder_id=h2.id, asset_id=ppfas.id, folio_or_ref="10299988", date=today - timedelta(days=280), type="BUY", units=Decimal("750"), nav_or_price=Decimal("81.40"), amount=Decimal("61050"), nominee_name="Aarav Sharma"),
        Transaction(holder_id=h2.id, asset_id=icici_liq.id, folio_or_ref="88776611", date=today - timedelta(days=450), type="BUY", units=Decimal("1000"), nav_or_price=Decimal("345.00"), amount=Decimal("345000"), nominee_name="Aarav Sharma"),
        Transaction(holder_id=h2.id, asset_id=gold_etf.id, folio_or_ref="DEMAT-1", date=today - timedelta(days=400), type="BUY", units=Decimal("2500"), nav_or_price=Decimal("55.40"), amount=Decimal("138500")),
        Transaction(holder_id=h2.id, asset_id=phys_gold.id, folio_or_ref="HDFC Bank Locker #412", date=date(2023, 11, 10), type="BUY", units=Decimal("40"), nav_or_price=Decimal("5850"), amount=Decimal("234000"), charges=Decimal("24000")),
    ]
    db.add_all(txs)

    ba1 = BankAccount(holder_id=h1.id, bank_name="HDFC Bank", account_number_masked="XXXX4821", account_type="SAVINGS", ifsc="HDFC0000123", nominee_name="Priya Sharma")
    ba2 = BankAccount(holder_id=h2.id, bank_name="ICICI Bank", account_number_masked="XXXX9104", account_type="SAVINGS", ifsc="ICIC0000456")
    db.add_all([ba1, ba2])
    await db.flush()
    db.add_all([
        ManualBalance(account_id=ba1.id, as_of_date=date(today.year - 3, 3, 31), balance=Decimal("95000"), notes="FY-End snapshot"),
        ManualBalance(account_id=ba1.id, as_of_date=date(today.year - 2, 3, 31), balance=Decimal("140000"), notes="FY-End snapshot"),
        ManualBalance(account_id=ba1.id, as_of_date=date(today.year - 1, 3, 31), balance=Decimal("185000"), notes="FY-End snapshot"),
        ManualBalance(account_id=ba1.id, as_of_date=today, balance=Decimal("265000"), notes="Current"),
        ManualBalance(account_id=ba2.id, as_of_date=date(today.year - 3, 3, 31), balance=Decimal("65000"), notes="FY-End snapshot"),
        ManualBalance(account_id=ba2.id, as_of_date=date(today.year - 2, 3, 31), balance=Decimal("92000"), notes="FY-End snapshot"),
        ManualBalance(account_id=ba2.id, as_of_date=date(today.year - 1, 3, 31), balance=Decimal("120000"), notes="FY-End snapshot"),
        ManualBalance(account_id=ba2.id, as_of_date=today, balance=Decimal("145000"), notes="Current"),
    ])

    # Simple NPS Ledger & Valuations (alongside tier scheme breakdown)
    db.add_all([
        NpsContribution(holder_id=h1.id, pran="110099887766", date=date(today.year - 2, 6, 15), entry_type="CONTRIBUTION", amount=Decimal("50000"), notes="FY Tier-I Contribution"),
        NpsContribution(holder_id=h1.id, pran="110099887766", date=date(today.year - 1, 7, 10), entry_type="CONTRIBUTION", amount=Decimal("50000"), notes="Sec 80CCD(1B)"),
        NpsContribution(holder_id=h1.id, pran="110099887766", date=today - timedelta(days=95), entry_type="CONTRIBUTION", amount=Decimal("50000"), notes="Annual NPS Top-up"),
        NpsValuation(holder_id=h1.id, pran="110099887766", as_of_date=date(today.year - 1, 3, 31), value=Decimal("116400"), notes="Annual NSDL Statement"),
        NpsValuation(holder_id=h1.id, pran="110099887766", as_of_date=today - timedelta(days=15), value=Decimal("186250"), notes="Current NSDL Value"),
        NpsContribution(holder_id=h2.id, pran="110055443322", date=date(today.year - 1, 9, 5), entry_type="CONTRIBUTION", amount=Decimal("40000"), notes="NPS Starter"),
        NpsValuation(holder_id=h2.id, pran="110055443322", as_of_date=today - timedelta(days=15), value=Decimal("46200"), notes="Current Value"),
    ])

    fd1 = FixedDeposit(
        holder_id=h1.id,
        fd_type="FD",
        bank="HDFC Bank",
        account_ref="FD-8821",
        principal=Decimal("400000"),
        interest_rate=Decimal("7.4"),
        compounding_freq="QUARTERLY",
        payout_type="CUMULATIVE",
        start_date=today - timedelta(days=340),
        maturity_date=today + timedelta(days=25),
        nominee="Priya Sharma",
    )
    fd2 = FixedDeposit(
        holder_id=h2.id,
        fd_type="FD",
        bank="SBI",
        account_ref="FD-1102",
        principal=Decimal("250000"),
        interest_rate=Decimal("7.1"),
        compounding_freq="QUARTERLY",
        payout_type="CUMULATIVE",
        start_date=today - timedelta(days=200),
        maturity_date=today + timedelta(days=165),
        nominee="Aarav Sharma",
    )
    db.add_all([fd1, fd2])
    await db.flush()

    ppf1 = PpfEpfAccount(
        holder_id=h1.id,
        account_type="PPF",
        institution="SBI",
        account_number="PPF-309921",
        start_date=date(2020, 4, 5),
        maturity_date=date(2035, 4, 5),
        interest_rate=Decimal("7.1"),
        nominee="Priya Sharma",
    )
    db.add(ppf1)
    await db.flush()
    d_ppf1 = date(today.year - 2, 4, 10)
    d_ppf2 = date(today.year - 1, 4, 10)
    db.add_all([
        PpfEpfLedger(account_id=ppf1.id, date=d_ppf1, entry_type="CONTRIBUTION", amount=Decimal("150000"), fy=get_fy(d_ppf1)),
        PpfEpfLedger(account_id=ppf1.id, date=d_ppf2, entry_type="CONTRIBUTION", amount=Decimal("150000"), fy=get_fy(d_ppf2)),
        PpfEpfLedger(account_id=ppf1.id, date=date(today.year - 1, 3, 31), entry_type="INTEREST", amount=Decimal("10650"), fy=get_fy(date(today.year - 1, 3, 31))),
    ])

    loan1 = Loan(
        holder_id=h1.id,
        loan_type="HOME",
        lender="SBI Home Loans",
        account_ref="HL-50291",
        principal=Decimal("3500000"),
        interest_rate=Decimal("8.6"),
        start_date=today - timedelta(days=540),
        tenure_months=240,
        emi_day=5,
    )
    db.add(loan1)
    await db.flush()
    db.add(LoanRateChange(loan_id=loan1.id, effective_date=today - timedelta(days=180), interest_rate=Decimal("8.4"), notes="RBI repo cut"))
    db.add(LoanPrepayment(loan_id=loan1.id, date=today - timedelta(days=90), amount=Decimal("100000"), mode="REDUCE_TENURE", notes="Annual bonus part-prepayment"))

    # Sample Tax Manual Incomes & Taxes Paid (kept off FY 2025-26 H1/H2 so tax calculator tests stay isolated)
    prev_fy = get_fy(date(today.year - 2, 10, 1))
    curr_fy = get_fy(today)
    db.add_all([
        TaxManualIncome(
            holder_id=h1.id,
            fy=prev_fy,
            salary_income=Decimal("1850000"),
            savings_interest=Decimal("14200"),
            deduction_80c=Decimal("150000"),
            deduction_80d=Decimal("25000"),
            deduction_80ccd_1b=Decimal("50000"),
        ),
        TaxPaid(
            holder_id=h1.id,
            fy=prev_fy,
            date=date(today.year - 1, 3, 12),
            tax_type="TDS",
            source_or_challan="Employer Form 16",
            amount=Decimal("245000"),
        ),
        TaxPaid(
            holder_id=h1.id,
            fy=curr_fy,
            date=today - timedelta(days=60),
            tax_type="ADVANCE_TAX",
            source_or_challan="ITNS 280 Q2",
            amount=Decimal("35000"),
        ),
    ])

    g1 = Goal(user_id=user_id, name="Child Higher Education", holder_id=h1.id, target_corpus=Decimal("2500000"), target_date=date(today.year + 10, 6, 1))
    db.add(g1)
    await db.flush()
    db.add(GoalAllocation(goal_id=g1.id, allocation_type="ASSET_FOLIO", holder_id=h1.id, asset_id=ppfas.id, folio_or_ref="10293847", allocation_pct=Decimal("100")))
    db.add(GoalAllocation(goal_id=g1.id, allocation_type="PPF_EPF", ppf_epf_account_id=ppf1.id, allocation_pct=Decimal("100")))

    # Recurring Incomes (starting current FY so historical FY tests stay isolated)
    db.add_all([
        RecurringIncome(
            holder_id=h1.id,
            title="Flat 402 Rental Income",
            income_type="RENT",
            frequency="MONTHLY",
            amount=Decimal("28000"),
            start_date=date(today.year, 4, 1),
            is_active=True,
            notes="2BHK let-out apartment (30% Sec 24a deduction applies)",
        ),
        RecurringIncome(
            holder_id=h2.id,
            title="Retainer Consulting Income",
            income_type="OTHER_INCOME",
            frequency="QUARTERLY",
            amount=Decimal("45000"),
            start_date=date(today.year, 4, 1),
            is_active=True,
        ),
    ])

    # Credit Cards ("Cards" — isolated from Net Worth & Tax)
    cc1 = CreditCard(
        user_id=user_id,
        holder_id=h1.id,
        name="HDFC Regalia Gold",
        issuer_bank="HDFC Bank",
        network="VISA",
        last_4_digits="4821",
        issuance_or_renewal_date=date(today.year - 2, 11, 15),
        statement_day=12,
        due_day=2,
        is_ltf=False,
        annual_fee=Decimal("2500"),
        include_gst_on_fee=True,
        annual_waiver_target=Decimal("400000"),
        primary_reward_name="Reward Points",
        primary_point_value_inr=Decimal("0.50"),
        card_color="amber",
        notes="5X on Marks & Spencer / Myntra / Reliance Digital",
    )
    cc2 = CreditCard(
        user_id=user_id,
        holder_id=h1.id,
        name="BoB HPCL Energise",
        issuer_bank="Bank of Baroda",
        network="RUPAY",
        last_4_digits="4860",
        issuance_or_renewal_date=date(today.year - 2, 12, 27),
        statement_day=18,
        due_day=6,
        is_ltf=False,
        annual_fee=Decimal("499"),
        include_gst_on_fee=True,
        annual_waiver_target=Decimal("50000"),
        primary_reward_name="Reward Points",
        primary_point_value_inr=Decimal("0.25"),
        secondary_reward_name="Happy Coins",
        secondary_point_value_inr=Decimal("0.25"),
        card_color="emerald",
        notes="24 RP / ₹150 on HPCL Fuel + 2% Happy Coins",
    )
    cc3 = CreditCard(
        user_id=user_id,
        holder_id=h2.id,
        name="Amazon Pay ICICI",
        issuer_bank="ICICI Bank",
        network="VISA",
        last_4_digits="9014",
        issuance_or_renewal_date=date(today.year - 3, 5, 10),
        is_ltf=True,
        annual_fee=Decimal("0"),
        include_gst_on_fee=False,
        primary_reward_name="Amazon Pay Balance",
        primary_point_value_inr=Decimal("1.00"),
        card_color="blue",
        notes="5% unlimited cashback for Prime members",
    )
    cc4 = CreditCard(
        user_id=user_id,
        holder_id=h1.id,
        name="Axis Flipkart (Closed)",
        issuer_bank="Axis Bank",
        network="MASTERCARD",
        last_4_digits="3319",
        issuance_or_renewal_date=date(today.year - 4, 3, 1),
        is_ltf=False,
        annual_fee=Decimal("500"),
        include_gst_on_fee=True,
        primary_reward_name="Cashback",
        primary_point_value_inr=Decimal("1.00"),
        status="CLOSED",
        closed_date=today - timedelta(days=120),
        closed_reason="Devalued airport lounge benefits",
        card_color="rose",
    )
    db.add_all([cc1, cc2, cc3, cc4])
    await db.flush()

    db.add(
        CreditCardPointValueHistory(
            card_id=cc1.id,
            currency_slot="PRIMARY",
            value_inr=Decimal("0.50"),
            effective_from_month=(today - relativedelta(months=12)).strftime("%Y-%m"),
        )
    )
    db.add(
        CreditCardMilestone(
            card_id=cc1.id,
            label="Quarterly Flight Voucher",
            target_spend=Decimal("150000"),
            period_type="QUARTER",
            reward_description="₹1,500 Marriott / Flight Voucher",
        )
    )
    db.add(
        CreditCardMilestone(
            card_id=cc1.id,
            label="Annual Fee Waiver",
            target_spend=Decimal("400000"),
            period_type="MEMBERSHIP_YEAR",
            reward_description="Waives ₹2,950 renewal fee",
        )
    )
    for m_off in range(11, -1, -1):
        ym = (today - relativedelta(months=m_off)).strftime("%Y-%m")
        db.add_all([
            CreditCardMonthlyLog(
                card_id=cc1.id,
                year_month=ym,
                total_debits=Decimal(str(32000 + (m_off % 4) * 6500)),
                reward_points_earned=Decimal(str(2100 + (m_off % 3) * 450)),
                reward_points_given_to_friends=Decimal("200") if m_off % 3 == 0 else Decimal("0"),
                annual_fee_charged_inr=Decimal("0"),
            ),
            CreditCardMonthlyLog(
                card_id=cc2.id,
                year_month=ym,
                total_debits=Decimal(str(6500 + (m_off % 3) * 1200)),
                reward_points_earned=Decimal(str(950 + (m_off % 2) * 200)),
                secondary_coins_earned=Decimal(str(320 + (m_off % 3) * 80)),
                cashback_earned_inr=Decimal("75") if m_off % 2 == 0 else Decimal("0"),
            ),
            CreditCardMonthlyLog(
                card_id=cc3.id,
                year_month=ym,
                total_debits=Decimal(str(14000 + (m_off % 5) * 2500)),
                cashback_earned_inr=Decimal(str(560 + (m_off % 4) * 110)),
            ),
        ])

    # Vehicles ("Garage" — isolated from Net Worth & Action Center)
    v1 = Vehicle(
        user_id=user_id,
        name="City Hybrid",
        registration_no="MH12DE4321",
        make="Honda",
        model="City e:HEV ZX",
        year=today.year - 2,
        fuel_type="PETROL",
        tank_capacity=Decimal("40"),
        purchase_date=today - timedelta(days=540),
        purchase_odometer=Decimal("1200"),
    )
    v2 = Vehicle(
        user_id=user_id,
        name="Classic 350",
        registration_no="MH12XY7890",
        make="Royal Enfield",
        model="Classic 350 Signals",
        year=today.year - 3,
        fuel_type="PETROL",
        tank_capacity=Decimal("13"),
        purchase_date=today - timedelta(days=800),
        purchase_odometer=Decimal("500"),
    )
    db.add_all([v1, v2])
    await db.flush()

    db.add_all([
        FuelLog(vehicle_id=v1.id, date=today - timedelta(days=120), odometer=Decimal("14200"), litres=Decimal("32.5"), total_cost=Decimal("3380"), price_per_litre=Decimal("104.00"), is_full_tank=True),
        FuelLog(vehicle_id=v1.id, date=today - timedelta(days=90), odometer=Decimal("15010"), litres=Decimal("33.0"), total_cost=Decimal("3432"), price_per_litre=Decimal("104.00"), is_full_tank=True),
        FuelLog(vehicle_id=v1.id, date=today - timedelta(days=60), odometer=Decimal("15420"), litres=Decimal("15.0"), total_cost=Decimal("1560"), price_per_litre=Decimal("104.00"), is_full_tank=False),
        FuelLog(vehicle_id=v1.id, date=today - timedelta(days=30), odometer=Decimal("15890"), litres=Decimal("20.5"), total_cost=Decimal("2132"), price_per_litre=Decimal("104.00"), is_full_tank=True),
        FuelLog(vehicle_id=v1.id, date=today - timedelta(days=7), odometer=Decimal("16680"), litres=Decimal("31.8"), total_cost=Decimal("3307.20"), price_per_litre=Decimal("104.00"), is_full_tank=True),
        FuelLog(vehicle_id=v2.id, date=today - timedelta(days=45), odometer=Decimal("8200"), litres=Decimal("9.5"), total_cost=Decimal("988"), price_per_litre=Decimal("104.00"), is_full_tank=True),
        FuelLog(vehicle_id=v2.id, date=today - timedelta(days=10), odometer=Decimal("8560"), litres=Decimal("10.0"), total_cost=Decimal("1040"), price_per_litre=Decimal("104.00"), is_full_tank=True),
    ])
    db.add_all([
        FastagLog(vehicle_id=v1.id, date=today - timedelta(days=40), entry_type="TOLL", description="Mumbai-Pune Expressway", amount=Decimal("320")),
        FastagLog(vehicle_id=v1.id, date=today - timedelta(days=14), entry_type="PARKING", description="Terminal 2 Airport Parking", amount=Decimal("450")),
    ])
    sv1 = ServiceVisit(vehicle_id=v1.id, date=today - timedelta(days=200), odometer=Decimal("10150"), title="10,000 km Periodic Service", workshop="Apex Honda Service")
    sv2 = ServiceVisit(vehicle_id=v1.id, date=today - timedelta(days=25), odometer=Decimal("16100"), title="20,000 km Major Service", workshop="Apex Honda Service")
    db.add_all([sv1, sv2])
    await db.flush()
    db.add_all([
        ServiceLineItem(visit_id=sv1.id, component_key="engine_oil", item_type="PART", description="Honda 0W-20 Synthetic Oil", amount=Decimal("2650")),
        ServiceLineItem(visit_id=sv1.id, component_key="oil_filter", item_type="PART", description="Oil Filter", amount=Decimal("380")),
        ServiceLineItem(visit_id=sv2.id, component_key="engine_oil", item_type="PART", description="Honda 0W-20 Synthetic Oil", amount=Decimal("2790")),
        ServiceLineItem(visit_id=sv2.id, component_key="cabin_filter", item_type="PART", description="HEPA Cabin Filter", amount=Decimal("890")),
        ServiceLineItem(visit_id=sv2.id, item_type="LABOR", description="Periodic Service Labor", amount=Decimal("1950")),
        ServiceLineItem(visit_id=sv2.id, item_type="DISCOUNT", description="Honda Care Loyalty Discount", amount=Decimal("-500")),
    ])
    db.add(VehicleAccessory(vehicle_id=v1.id, item_name="70mai A500S Dual Dashcam", date=today - timedelta(days=300), amount=Decimal("11499"), category="Electronics"))
    db.add(VehicleSharedReimbursement(vehicle_id=v1.id, date=today - timedelta(days=28), payer_name="Rohan & Kabir", description="Lonavala Weekend Drive", amount=Decimal("1800")))
    db.add(VehicleNote(vehicle_id=v1.id, title="Infotainment Firmware & Tyre Pressure", tag="Firmware", is_pinned=True, content="Firmware: 80TA_08_10\nCold Tyre Pressure: 33 PSI Front / 32 PSI Rear"))

    await db.commit()
    return {"seeded": True, "holders": [h1.name, h2.name], "transactions": len(txs)}
