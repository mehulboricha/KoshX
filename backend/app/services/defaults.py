from __future__ import annotations

from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Asset, CasTypeRule

DEFAULT_TARGET_ALLOCATION = {
    "equity_pct": 60.0,
    "debt_pct": 25.0,
    "gold_pct": 10.0,
    "cash_pct": 5.0,
    "monthly_expenses": 100000.0,
}

DEFAULT_CAS_RULES: list[dict] = [
    {"cas_type": "PURCHASE", "sign_rule": "KEEP_AS_IS", "internal_type": "BUY", "description": "Lump-sum purchase"},
    {"cas_type": "PURCHASE_SIP", "sign_rule": "KEEP_AS_IS", "internal_type": "SIP", "description": "Systematic Investment Plan"},
    {"cas_type": "SIP", "sign_rule": "KEEP_AS_IS", "internal_type": "SIP", "description": "Systematic Investment Plan"},
    {"cas_type": "SWITCH_IN", "sign_rule": "KEEP_AS_IS", "internal_type": "SWITCH_IN", "description": "Switch in"},
    {"cas_type": "SWITCH_IN_MERGER", "sign_rule": "KEEP_AS_IS", "internal_type": "SWITCH_IN", "description": "Scheme merger switch in"},
    {"cas_type": "STT_TAX", "sign_rule": "CONSIDER_ZERO", "internal_type": "STAMP_DUTY", "description": "STT tax entry"},
    {"cas_type": "STAMP_DUTY_TAX", "sign_rule": "CONSIDER_ZERO", "internal_type": "STAMP_DUTY", "description": "Stamp duty charge"},
    {"cas_type": "REDEMPTION", "sign_rule": "KEEP_AS_IS", "internal_type": "REDEMPTION", "description": "Units redeemed"},
    {"cas_type": "SWITCH_OUT", "sign_rule": "KEEP_AS_IS", "internal_type": "SWITCH_OUT", "description": "Switch out"},
    {"cas_type": "SWITCH_OUT_MERGER", "sign_rule": "KEEP_AS_IS", "internal_type": "SWITCH_OUT", "description": "Scheme merger switch out"},
    {"cas_type": "REVERSAL", "sign_rule": "KEEP_AS_IS", "internal_type": "REVERSAL", "description": "Reversal of prior transaction (uses unit sign)"},
    {"cas_type": "DIVIDEND_REINVEST", "sign_rule": "KEEP_AS_IS", "internal_type": "DIVIDEND_REINVEST", "description": "IDCW Reinvestment"},
    {"cas_type": "DIVIDEND_PAYOUT", "sign_rule": "KEEP_AS_IS", "internal_type": "IDCW_PAYOUT", "description": "IDCW Payout"},
    {"cas_type": "IDCW_REINVEST", "sign_rule": "KEEP_AS_IS", "internal_type": "DIVIDEND_REINVEST", "description": "IDCW Reinvestment"},
    {"cas_type": "IDCW_PAYOUT", "sign_rule": "KEEP_AS_IS", "internal_type": "IDCW_PAYOUT", "description": "IDCW Payout"},
    {"cas_type": "TDS_TAX", "sign_rule": "CONSIDER_ZERO", "internal_type": "STAMP_DUTY", "description": "TDS tax deduction row"},
    {"cas_type": "BONUS", "sign_rule": "KEEP_AS_IS", "internal_type": "BONUS", "description": "Bonus units allotment"},
    {"cas_type": "GIFT_IN", "sign_rule": "KEEP_AS_IS", "internal_type": "TRANSFER_IN", "description": "Gift transfer in"},
    {"cas_type": "GIFT_OUT", "sign_rule": "KEEP_AS_IS", "internal_type": "TRANSFER_OUT", "description": "Gift transfer out"},
    {"cas_type": "TRANSMISSION_IN", "sign_rule": "KEEP_AS_IS", "internal_type": "TRANSFER_IN", "description": "Transmission in"},
    {"cas_type": "TRANSMISSION_OUT", "sign_rule": "KEEP_AS_IS", "internal_type": "TRANSFER_OUT", "description": "Transmission out"},
    {"cas_type": "SEGREGATION", "sign_rule": "KEEP_AS_IS", "internal_type": "OPENING_BALANCE", "description": "Segregated portfolio units"},
    {"cas_type": "MISC", "sign_rule": "CONSIDER_ZERO", "internal_type": "IGNORE", "description": "Informational CAS row"},
    {"cas_type": "UNKNOWN", "sign_rule": "CONSIDER_ZERO", "internal_type": "IGNORE", "description": "Unclassified CAS row"},
]


async def ensure_default_cas_rules(db: AsyncSession) -> None:
    existing = (await db.execute(select(CasTypeRule.cas_type))).scalars().all()
    existing_set = set(existing)
    added = False
    for rule in DEFAULT_CAS_RULES:
        if rule["cas_type"] not in existing_set:
            db.add(CasTypeRule(**rule))
            added = True
    if added:
        await db.commit()


DEFAULT_BENCHMARKS: tuple[tuple[str, str], ...] = (
    ("^NSEI", "Nifty 50 Index"),
    ("^CRSLDX", "Nifty 500 Index"),
    ("^BSESN", "BSE Sensex Index"),
)

# Official RBI / MoSPI All-India CPI (Combined) Financial-Year Average Inflation (%)
DEFAULT_INDIA_CPI_BY_FY: dict[str, float] = {
    "FY 2015-16": 4.9,
    "FY 2016-17": 4.5,
    "FY 2017-18": 3.6,
    "FY 2018-19": 3.4,
    "FY 2019-20": 4.8,
    "FY 2020-21": 6.2,
    "FY 2021-22": 5.5,
    "FY 2022-23": 6.7,
    "FY 2023-24": 5.4,
    "FY 2024-25": 4.6,
    "FY 2025-26": 2.1,
}


async def ensure_default_benchmarks(db: AsyncSession) -> None:
    existing_codes = set(
        (
            await db.execute(
                select(Asset.symbol_or_amfi_code).where(Asset.asset_class == "BENCHMARK")
            )
        ).scalars().all()
    )
    added = False
    for symbol, name in DEFAULT_BENCHMARKS:
        if symbol not in existing_codes:
            db.add(
                Asset(
                    asset_class="BENCHMARK",
                    symbol_or_amfi_code=symbol,
                    name=name,
                    amc_or_issuer="NSE",
                    equity_pct=Decimal("100"),
                    debt_pct=Decimal("0"),
                    gold_pct=Decimal("0"),
                )
            )
            added = True
    if added:
        await db.commit()
