from __future__ import annotations

import re
from collections import defaultdict
from datetime import date
from decimal import Decimal
from typing import Any

from dateutil.relativedelta import relativedelta
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.engine.fifo import (
    INFLOW_TYPES,
    OUTFLOW_TYPES,
    LedgerTx,
    is_ltcg_eligible,
    resolve_effective_amount,
    run_fifo,
)
from app.engine.fixed_income import evaluate_fd
from app.engine.sgb import SgbTranche, generate_sgb_interest_events
from app.engine.tax_rules import fy_bounds, get_fy, today_ist
from app.models import (
    Asset,
    FixedDeposit,
    FyTaxRule,
    Holder,
    RecurringIncome,
    TaxManualIncome,
    TaxPaid,
    Transaction,
)
from app.services.asset_classification import (
    TAX_DEBT_SPECIFIED,
    TAX_EQUITY_65,
    TAX_NON_DEBT_24M,
    is_non_debt_fof_or_intl,
    resolve_asset_tax_bucket,
)

SPECIFIED_MF_CUTOFF = date(2023, 4, 1)
JUL23_2024 = date(2024, 7, 23)
APR01_2025 = date(2025, 4, 1)

_FREQ_STEP_MONTHS = {
    "MONTHLY": 1,
    "QUARTERLY": 3,
    "HALF_YEARLY": 6,
    "ANNUAL": 12,
}


def compute_recurring_income_for_fy(
    row: RecurringIncome,
    fy_start: date,
    fy_end: date,
) -> tuple[float, int]:
    """Return (fy_total_inr, occurrences_in_fy) for an active recurring income inside [fy_start, fy_end]."""
    if not row.is_active:
        return 0.0, 0
    amt = float(row.amount or 0)
    if amt <= 0:
        return 0.0, 0
    eff_end = min(row.end_date, fy_end) if row.end_date else fy_end
    if row.start_date > eff_end or eff_end < fy_start:
        return 0.0, 0

    step_months = _FREQ_STEP_MONTHS.get((row.frequency or "MONTHLY").upper(), 1)
    cur = row.start_date
    occurrences = 0
    # Fast-forward in large steps if start_date is far before fy_start
    if cur < fy_start:
        months_gap = (fy_start.year - cur.year) * 12 + (fy_start.month - cur.month)
        skip_steps = max(0, (months_gap // step_months) - 1)
        if skip_steps > 0:
            cur = cur + relativedelta(months=skip_steps * step_months)
    while cur <= eff_end:
        if cur >= fy_start:
            occurrences += 1
        cur = cur + relativedelta(months=step_months)
    return round(amt * occurrences, 2), occurrences


def _is_non_equity_mf_ltcg(asset: Asset, buy_date: date, sell_date: date) -> bool:
    """
    Classify realized Non-Equity MF lot under Indian tax law:
    - Sec 50AA (<35% equity) bought >= 2023-04-01:
      - Pre-2025-04-01 redemptions: always STCG.
      - From 2025-04-01 onward (Finance Act 2024 amendment): Sec 50AA applies ONLY to >65% Debt funds;
        Overseas/US Equity and Gold/Silver FoFs regain >24m LTCG eligibility.
    - Threshold: >36m before 2024-07-23, >24m from 2024-07-23 onward.
    """
    bucket = resolve_asset_tax_bucket(asset)
    if bucket == TAX_EQUITY_65:
        return is_ltcg_eligible(buy_date, sell_date, 12)
    is_intl_or_gold = (bucket == TAX_NON_DEBT_24M and is_non_debt_fof_or_intl(asset.name, asset.gold_pct)) or (
        asset.tax_classification == TAX_NON_DEBT_24M and float(asset.equity_pct) >= 99.0
    )
    if bucket == TAX_DEBT_SPECIFIED:
        sec50aa_applies = True
        in_spec_bucket = True
    elif is_intl_or_gold:
        sec50aa_applies = sell_date < APR01_2025
        in_spec_bucket = True
    else:
        sec50aa_applies = False
        in_spec_bucket = float(asset.equity_pct) < 35.0
    is_specified_mf = (
        asset.asset_class == "MF"
        and in_spec_bucket
        and buy_date >= SPECIFIED_MF_CUTOFF
        and sec50aa_applies
    )
    if is_specified_mf:
        return False
    ltcg_thresh = 36 if sell_date < JUL23_2024 else 24
    return is_ltcg_eligible(buy_date, sell_date, ltcg_thresh)
_IDCW_RATE_RE = re.compile(r"(?:Rs\.?|@)\s*([0-9]+(?:\.[0-9]+)?)\s*per\s*unit", re.IGNORECASE)
_IDCW_TYPES = frozenset({"IDCW_PAYOUT", "DIVIDEND_PAYOUT", "DIVIDEND_REINVEST"})


def _extract_idcw_gross_amounts(ltx: list[LedgerTx]) -> dict[int, float]:
    """
    Reconstruct exact pre-TDS Gross IDCW amounts using CAS per-unit rate notes
    (`***IDCW Paid @ Rs.<rate> per unit***`) x held units on date, keeping the
    raw amount whenever no whole-rupee Sec 194K TDS deduction occurred.
    """
    ordered = sorted(
        ltx,
        key=lambda t: (t.date, 1 if t.tx_type.upper() in _IDCW_TYPES else 0, t.tx_id),
    )
    units_held = Decimal("0")
    gross_by_tx: dict[int, float] = {}
    for t in ordered:
        tp = t.tx_type.upper()
        if tp in _IDCW_TYPES:
            net_amt = float(abs(resolve_effective_amount(t.tx_type, t.units, t.nav_or_price, t.amount)))
            chosen = net_amt
            m = _IDCW_RATE_RE.search(t.notes or "")
            if m and units_held > 0:
                rate = Decimal(m.group(1))
                gross_calc = float(round(units_held * rate, 2))
                diff = gross_calc - net_amt
                # Sec 288B / 194K TDS deductions are always rounded to whole rupees
                if diff >= 1.0 and abs(diff - round(diff)) <= 0.15:
                    chosen = gross_calc
            gross_by_tx[t.tx_id] = round(chosen, 2)
        elif tp == "REVERSAL":
            units_held += t.units
        elif tp == "SPLIT":
            if abs(t.units) > 0:
                units_held += abs(t.units)
            elif t.nav_or_price > 0:
                units_held *= t.nav_or_price
        elif tp in INFLOW_TYPES:
            units_held += abs(t.units)
        elif tp in OUTFLOW_TYPES:
            units_held -= abs(t.units)
    return gross_by_tx

_OLD_SLABS_GENERAL = [
    {"upto": 250000, "rate": 0.0},
    {"upto": 500000, "rate": 0.05},
    {"upto": 1000000, "rate": 0.20},
    {"upto": None, "rate": 0.30},
]
_OLD_SLABS_SENIOR = [
    {"upto": 300000, "rate": 0.0},
    {"upto": 500000, "rate": 0.05},
    {"upto": 1000000, "rate": 0.20},
    {"upto": None, "rate": 0.30},
]
_OLD_SLABS_SUPER_SENIOR = [
    {"upto": 500000, "rate": 0.0},
    {"upto": 1000000, "rate": 0.20},
    {"upto": None, "rate": 0.30},
]

DEFAULT_FY_TAX_RULES: dict[str, dict[str, Any]] = {
    "FY 2023-24": {
        "fy": "FY 2023-24",
        "ltcg_exemption_limit": 100000,
        "stcg_equity_rate": 0.15,
        "ltcg_equity_rate": 0.10,
        "pre_jul23_non_eq_ltcg_rate": 0.20,
        "cess_rate": 0.04,
        "new_regime": {
            "standard_deduction": 50000,
            "rebate_87a_limit": 700000,
            "rebate_87a_max": 25000,
            "rebate_87a_applies_to_stcg": True,
            "nps_80ccd2_limit_pct": 0.10,
            "slabs": [
                {"upto": 300000, "rate": 0.0},
                {"upto": 600000, "rate": 0.05},
                {"upto": 900000, "rate": 0.10},
                {"upto": 1200000, "rate": 0.15},
                {"upto": 1500000, "rate": 0.20},
                {"upto": None, "rate": 0.30},
            ],
        },
        "old_regime": {
            "standard_deduction": 50000,
            "rebate_87a_limit": 500000,
            "rebate_87a_max": 12500,
            "rebate_87a_applies_to_stcg": True,
            "nps_80ccd2_limit_pct": 0.10,
            "slabs_general": _OLD_SLABS_GENERAL,
            "slabs_senior": _OLD_SLABS_SENIOR,
            "slabs_super_senior": _OLD_SLABS_SUPER_SENIOR,
        },
    },
    "FY 2024-25": {
        "fy": "FY 2024-25",
        "ltcg_exemption_limit": 125000,
        "stcg_equity_rate": 0.20,
        "pre_jul23_stcg_equity_rate": 0.15,
        "ltcg_equity_rate": 0.125,
        "pre_jul23_ltcg_equity_rate": 0.10,
        "pre_jul23_non_eq_ltcg_rate": 0.20,
        "cess_rate": 0.04,
        "new_regime": {
            "standard_deduction": 75000,
            "rebate_87a_limit": 700000,
            "rebate_87a_max": 25000,
            "rebate_87a_applies_to_stcg": True,
            "nps_80ccd2_limit_pct": 0.14,
            "slabs": [
                {"upto": 300000, "rate": 0.0},
                {"upto": 700000, "rate": 0.05},
                {"upto": 1000000, "rate": 0.10},
                {"upto": 1200000, "rate": 0.15},
                {"upto": 1500000, "rate": 0.20},
                {"upto": None, "rate": 0.30},
            ],
        },
        "old_regime": {
            "standard_deduction": 50000,
            "rebate_87a_limit": 500000,
            "rebate_87a_max": 12500,
            "rebate_87a_applies_to_stcg": True,
            "nps_80ccd2_limit_pct": 0.10,
            "slabs_general": _OLD_SLABS_GENERAL,
            "slabs_senior": _OLD_SLABS_SENIOR,
            "slabs_super_senior": _OLD_SLABS_SUPER_SENIOR,
        },
    },
    "FY 2025-26": {
        "fy": "FY 2025-26",
        "ltcg_exemption_limit": 125000,
        "stcg_equity_rate": 0.20,
        "ltcg_equity_rate": 0.125,
        "cess_rate": 0.04,
        "new_regime": {
            "standard_deduction": 75000,
            "rebate_87a_limit": 1200000,
            "rebate_87a_max": 60000,
            "rebate_87a_applies_to_stcg": False,
            "nps_80ccd2_limit_pct": 0.14,
            "slabs": [
                {"upto": 400000, "rate": 0.0},
                {"upto": 800000, "rate": 0.05},
                {"upto": 1200000, "rate": 0.10},
                {"upto": 1600000, "rate": 0.15},
                {"upto": 2000000, "rate": 0.20},
                {"upto": 2400000, "rate": 0.25},
                {"upto": None, "rate": 0.30},
            ],
        },
        "old_regime": {
            "standard_deduction": 50000,
            "rebate_87a_limit": 500000,
            "rebate_87a_max": 12500,
            "rebate_87a_applies_to_stcg": True,
            "nps_80ccd2_limit_pct": 0.10,
            "slabs_general": _OLD_SLABS_GENERAL,
            "slabs_senior": _OLD_SLABS_SENIOR,
            "slabs_super_senior": _OLD_SLABS_SUPER_SENIOR,
        },
    },
    "FY 2026-27": {
        "fy": "FY 2026-27",
        "ltcg_exemption_limit": 125000,
        "stcg_equity_rate": 0.20,
        "ltcg_equity_rate": 0.125,
        "cess_rate": 0.04,
        "new_regime": {
            "standard_deduction": 75000,
            "rebate_87a_limit": 1200000,
            "rebate_87a_max": 60000,
            "rebate_87a_applies_to_stcg": False,
            "nps_80ccd2_limit_pct": 0.14,
            "slabs": [
                {"upto": 400000, "rate": 0.0},
                {"upto": 800000, "rate": 0.05},
                {"upto": 1200000, "rate": 0.10},
                {"upto": 1600000, "rate": 0.15},
                {"upto": 2000000, "rate": 0.20},
                {"upto": 2400000, "rate": 0.25},
                {"upto": None, "rate": 0.30},
            ],
        },
        "old_regime": {
            "standard_deduction": 50000,
            "rebate_87a_limit": 500000,
            "rebate_87a_max": 12500,
            "rebate_87a_applies_to_stcg": True,
            "nps_80ccd2_limit_pct": 0.10,
            "slabs_general": _OLD_SLABS_GENERAL,
            "slabs_senior": _OLD_SLABS_SENIOR,
            "slabs_super_senior": _OLD_SLABS_SUPER_SENIOR,
        },
    },
}


async def ensure_default_fy_tax_rules(db: AsyncSession) -> None:
    existing_rows = (await db.execute(select(FyTaxRule))).scalars().all()
    existing = {r.fy: r for r in existing_rows}
    added = False
    for fy, rules_json in DEFAULT_FY_TAX_RULES.items():
        if fy not in existing:
            db.add(FyTaxRule(fy=fy, rules_json=rules_json))
            added = True
    if added:
        await db.commit()


def _compute_slab_tax(taxable_income: float, slabs: list[dict[str, Any]]) -> tuple[float, list[dict[str, Any]]]:
    remaining = max(0.0, taxable_income)
    prev_limit = 0.0
    total = 0.0
    breakdown: list[dict[str, Any]] = []
    for slab in slabs:
        upto = slab["upto"]
        rate = float(slab["rate"])
        if upto is None:
            band = max(0.0, remaining)
            label = f"Above ₹{int(prev_limit):,}"
        else:
            width = float(upto) - prev_limit
            band = min(max(0.0, remaining), width)
            label = f"₹{int(prev_limit):,} – ₹{int(upto):,}"
        tax = band * rate
        total += tax
        breakdown.append({
            "slab": label,
            "rate_pct": round(rate * 100, 1),
            "taxable_in_slab": round(band, 2),
            "tax": round(tax, 2),
        })
        remaining -= band
        if upto is not None:
            prev_limit = float(upto)
    return total, breakdown


def _surcharge_rate(total_income: float, regime: str) -> float:
    if total_income <= 5_000_000:
        return 0.0
    if total_income <= 10_000_000:
        return 0.10
    if total_income <= 20_000_000:
        return 0.15
    if total_income <= 50_000_000:
        return 0.25
    return 0.25 if regime == "NEW" else 0.37


def _compute_surcharge(total_income: float, normal_tax: float, cg_tax: float, regime: str) -> float:
    rate = _surcharge_rate(total_income, regime)
    if rate <= 0.0:
        return 0.0

    cg_rate = min(rate, 0.15)
    raw_surcharge = (normal_tax * rate) + (cg_tax * cg_rate)

    # Marginal Relief at ₹50L, ₹1Cr, ₹2Cr, ₹5Cr surcharge cliffs
    thresholds = (50_000_000.0, 20_000_000.0, 10_000_000.0, 5_000_000.0)
    cliff = next((t for t in thresholds if total_income > t), None)
    if cliff is not None and total_income > 0:
        excess = total_income - cliff
        prev_rate = _surcharge_rate(cliff, regime)
        prev_cg_rate = min(prev_rate, 0.15)
        scale = cliff / total_income
        tax_at_cliff = (normal_tax * scale * (1.0 + prev_rate)) + (cg_tax * scale * (1.0 + prev_cg_rate))
        max_tax_with_surcharge = tax_at_cliff + excess
        cur_base_tax = normal_tax + cg_tax
        if cur_base_tax + raw_surcharge > max_tax_with_surcharge:
            return max(0.0, max_tax_with_surcharge - cur_base_tax)

    return raw_surcharge


def _select_old_slabs(reg_cfg: dict[str, Any], holder_type: str, is_senior: bool) -> list[dict[str, Any]]:
    ht = holder_type.upper()
    if ht == "HUF":
        return reg_cfg["slabs_general"]
    if ht == "SUPER_SENIOR":
        return reg_cfg.get("slabs_super_senior", _OLD_SLABS_SUPER_SENIOR)
    if ht == "SENIOR_CITIZEN" or is_senior:
        return reg_cfg["slabs_senior"]
    return reg_cfg["slabs_general"]


def _calculate_regime_liability(
    *,
    regime: str,
    rules: dict[str, Any],
    holder_type: str,
    is_senior: bool,
    salary_income: float,
    pension_income: float,
    savings_interest: float,
    fd_interest: float,
    sgb_interest: float,
    idcw_income: float,
    net_rental_income: float,
    other_income: float,
    non_eq_stcg: float,
    non_eq_ltcg: float,
    non_eq_ltcg_pre_jul23: float = 0.0,
    eq_stcg_net: float = 0.0,
    eq_stcg_pre_jul23_net: float,
    eq_ltcg_net: float,
    eq_ltcg_pre_jul23_net: float,
    deductions_old: float,
    deduction_80ccd_2: float,
) -> dict[str, Any]:
    reg_cfg = rules["new_regime"] if regime == "NEW" else rules["old_regime"]
    sal_plus_pension = salary_income + pension_income
    std_ded = min(sal_plus_pension, float(reg_cfg.get("standard_deduction", 50000)))
    net_sal_pension = max(0.0, sal_plus_pension - std_ded)

    # Employer NPS 80CCD(2) allowed in BOTH regimes up to % of salary
    nps_pct = float(reg_cfg.get("nps_80ccd2_limit_pct", 0.14 if regime == "NEW" else 0.10))
    eff_80ccd2 = min(deduction_80ccd_2, salary_income * nps_pct) if salary_income > 0 else 0.0

    normal_gross = (
        net_sal_pension
        + savings_interest
        + fd_interest
        + sgb_interest
        + idcw_income
        + net_rental_income
        + other_income
        + max(0.0, non_eq_stcg)
    )
    applied_deductions = (deductions_old if regime == "OLD" else 0.0) + eff_80ccd2
    normal_taxable = max(0.0, normal_gross - applied_deductions)

    slabs = (
        reg_cfg["slabs"]
        if regime == "NEW"
        else _select_old_slabs(reg_cfg, holder_type, is_senior)
    )
    slab_tax, breakdown = _compute_slab_tax(normal_taxable, slabs)

    # Unexhausted Basic Exemption Limit shift to STCG (111A) and LTCG (112A/112)
    basic_exemption = float(slabs[0]["upto"] or 0.0)
    unused_exemption = max(0.0, basic_exemption - normal_taxable)

    rem_eq_stcg = max(0.0, eq_stcg_net)
    rem_eq_stcg_pre = max(0.0, eq_stcg_pre_jul23_net)
    rem_eq_ltcg = max(0.0, eq_ltcg_net)
    rem_eq_ltcg_pre = max(0.0, eq_ltcg_pre_jul23_net)
    rem_non_eq_ltcg = max(0.0, non_eq_ltcg)
    rem_non_eq_ltcg_pre = max(0.0, non_eq_ltcg_pre_jul23)

    # Shift unused basic exemption to highest-rate special CG first
    shift_used_total = 0.0
    if unused_exemption > 0:
        for amt_attr in ("stcg", "non_eq_ltcg_pre", "stcg_pre", "ltcg", "non_eq_ltcg", "ltcg_pre"):
            if unused_exemption <= 0:
                break
            if amt_attr == "stcg":
                u = min(rem_eq_stcg, unused_exemption)
                rem_eq_stcg -= u
            elif amt_attr == "non_eq_ltcg_pre":
                u = min(rem_non_eq_ltcg_pre, unused_exemption)
                rem_non_eq_ltcg_pre -= u
            elif amt_attr == "stcg_pre":
                u = min(rem_eq_stcg_pre, unused_exemption)
                rem_eq_stcg_pre -= u
            elif amt_attr == "ltcg":
                u = min(rem_eq_ltcg, unused_exemption)
                rem_eq_ltcg -= u
            elif amt_attr == "ltcg_pre":
                u = min(rem_eq_ltcg_pre, unused_exemption)
                rem_eq_ltcg_pre -= u
            else:
                u = min(rem_non_eq_ltcg, unused_exemption)
                rem_non_eq_ltcg -= u
            unused_exemption -= u
            shift_used_total += u

    # Capital Gains special rates
    stcg_rate = float(rules.get("stcg_equity_rate", 0.20))
    stcg_pre_rate = float(rules.get("pre_jul23_stcg_equity_rate", stcg_rate))
    ltcg_rate = float(rules.get("ltcg_equity_rate", 0.125))
    ltcg_pre_rate = float(rules.get("pre_jul23_ltcg_equity_rate", ltcg_rate))
    non_eq_ltcg_pre_rate = float(rules.get("pre_jul23_non_eq_ltcg_rate", 0.20))
    ltcg_exemption = float(rules.get("ltcg_exemption_limit", 125000))

    stcg_tax = (rem_eq_stcg * stcg_rate) + (rem_eq_stcg_pre * stcg_pre_rate)

    total_eq_ltcg_after_shift = rem_eq_ltcg + rem_eq_ltcg_pre
    taxable_ltcg = max(0.0, total_eq_ltcg_after_shift - ltcg_exemption)
    if total_eq_ltcg_after_shift > 0 and taxable_ltcg > 0:
        pre_share = rem_eq_ltcg_pre / total_eq_ltcg_after_shift
        post_share = 1.0 - pre_share
        ltcg_tax = (taxable_ltcg * post_share * ltcg_rate) + (taxable_ltcg * pre_share * ltcg_pre_rate)
    else:
        ltcg_tax = 0.0

    non_eq_ltcg_tax = (rem_non_eq_ltcg * ltcg_rate) + (rem_non_eq_ltcg_pre * non_eq_ltcg_pre_rate)
    cg_tax = stcg_tax + ltcg_tax + non_eq_ltcg_tax

    # Sec 87A Rebate (not available to HUF)
    rebate_limit = float(reg_cfg.get("rebate_87a_limit", 0))
    rebate_max = float(reg_cfg.get("rebate_87a_max", 0))
    applies_to_stcg = bool(reg_cfg.get("rebate_87a_applies_to_stcg", False))

    total_income = (
        normal_taxable
        + max(0.0, eq_stcg_net + eq_stcg_pre_jul23_net)
        + max(0.0, eq_ltcg_net + eq_ltcg_pre_jul23_net)
        + max(0.0, non_eq_ltcg + non_eq_ltcg_pre_jul23)
    )
    rebate = 0.0
    if holder_type.upper() != "HUF":
        eligible_tax_for_87a = slab_tax + (stcg_tax if applies_to_stcg else 0.0)
        check_income = total_income if applies_to_stcg else normal_taxable
        if check_income <= rebate_limit:
            rebate = min(eligible_tax_for_87a, rebate_max)
        elif regime == "NEW" and normal_taxable > rebate_limit:
            excess_income = normal_taxable - rebate_limit
            if slab_tax > excess_income:
                rebate = slab_tax - excess_income

    tax_after_rebate = max(0.0, (slab_tax + cg_tax) - rebate)
    # Split back for surcharge
    rebate_on_slab = min(slab_tax, rebate)
    normal_after_rebate = max(0.0, slab_tax - rebate_on_slab)
    cg_after_rebate = max(0.0, cg_tax - max(0.0, rebate - rebate_on_slab))

    surcharge = _compute_surcharge(total_income, normal_after_rebate, cg_after_rebate, regime)
    cess_rate = float(rules.get("cess_rate", 0.04))
    cess = (tax_after_rebate + surcharge) * cess_rate
    total_tax = tax_after_rebate + surcharge + cess

    return {
        "regime": regime,
        "standard_deduction": round(std_ded, 2),
        "deduction_80ccd_2": round(eff_80ccd2, 2),
        "deductions_chapter_via": round(applied_deductions, 2),
        "normal_taxable_income": round(normal_taxable, 2),
        "basic_exemption_shift_used": round(shift_used_total, 2),
        "slab_tax": round(slab_tax, 2),
        "rebate_87a": round(rebate, 2),
        "stcg_tax": round(stcg_tax, 2),
        "ltcg_tax": round(ltcg_tax + non_eq_ltcg_tax, 2),
        "surcharge": round(surcharge, 2),
        "cess_4pct": round(cess, 2),
        "total_tax_liability": round(total_tax, 2),
        "slab_breakdown": breakdown,
    }


async def compute_holder_tax_summary(
    db: AsyncSession,
    holder_id: int,
    fy: str | None = None,
) -> dict[str, Any]:
    await ensure_default_fy_tax_rules(db)
    as_of = today_ist()
    target_fy = fy or get_fy(as_of)
    fy_start, fy_end = fy_bounds(target_fy)

    holder = await db.get(Holder, holder_id)
    if not holder:
        return {}

    rule_row = (await db.execute(select(FyTaxRule).where(FyTaxRule.fy == target_fy))).scalar_one_or_none()
    rules = rule_row.rules_json if rule_row else DEFAULT_FY_TAX_RULES["FY 2025-26"]

    tx_rows = (
        await db.execute(
            select(Transaction, Asset)
            .join(Asset, Transaction.asset_id == Asset.id)
            .where(Transaction.holder_id == holder_id, Transaction.date <= fy_end)
            .order_by(Transaction.date, Transaction.id)
        )
    ).all()

    buckets: dict[tuple[int, str], tuple[Asset, list[LedgerTx]]] = {}
    for tx, asset in tx_rows:
        key = (asset.id, tx.folio_or_ref)
        if key not in buckets:
            buckets[key] = (asset, [])
        buckets[key][1].append(
            LedgerTx(
                tx.id,
                tx.date,
                tx.type,
                Decimal(str(tx.units)),
                Decimal(str(tx.nav_or_price)),
                Decimal(str(tx.amount)),
                Decimal(str(tx.charges)),
                "KEEP_AS_IS",
                tx.notes or "",
            )
        )

    eq_stcg = 0.0
    eq_stcg_pre_jul23 = 0.0
    eq_ltcg = 0.0
    eq_ltcg_pre_jul23 = 0.0
    non_eq_stcg = 0.0
    non_eq_ltcg = 0.0
    non_eq_ltcg_pre_jul23 = 0.0
    idcw_income = 0.0
    sgb_interest = 0.0
    sgb_exempt_gain = 0.0
    # Track cumulative realized CG by date for Sec 234C timing relief
    cg_realizations: list[tuple[date, str, float]] = []

    for (_aid, _folio), (asset, ltx) in buckets.items():
        if asset.asset_class == "SGB":
            meta = asset.metadata_json or {}
            # Run FIFO first so sold/redeemed tranches stop accruing taxable coupon interest on exit
            fifo_sgb = run_fifo(ltx, as_of_date=fy_end, ltcg_months=12)
            sold_by_buy_tx: dict[int, list[tuple[date, Decimal]]] = defaultdict(list)
            for r in fifo_sgb.realized_lots:
                sold_by_buy_tx[r.buy_tx_id].append((r.sell_date, r.units))

            # Coupon interest on SGB tranches actually held on each payout date
            for t in ltx:
                if t.tx_type.upper() in {"BUY", "PURCHASE", "OPENING_BALANCE"} and t.units > 0:
                    issue_dt = date.fromisoformat(meta["issue_date"]) if meta.get("issue_date") else t.date
                    issue_px = Decimal(str(meta.get("issue_price", t.nav_or_price)))
                    tranche = SgbTranche(
                        issue_date=issue_dt,
                        issue_price=issue_px,
                        purchase_date=t.date,
                        purchase_price=t.nav_or_price,
                        units=t.units,
                        coupon_rate=Decimal(str(meta.get("coupon_rate", "0.025"))),
                        interest_freq=str(meta.get("interest_freq", "SEMI_ANNUAL")),
                        first_interest=Decimal(str(meta.get("first_interest", "0"))),
                    )
                    exits = sold_by_buy_tx.get(t.tx_id, [])
                    for ev in generate_sgb_interest_events(tranche, min(fy_end, as_of)):
                        if fy_start <= ev.date <= fy_end:
                            sold_units = sum((u for s_dt, u in exits if s_dt <= ev.date), Decimal("0"))
                            held_units = max(Decimal("0"), t.units - sold_units)
                            if held_units > Decimal("0"):
                                sgb_interest += float(ev.amount * (held_units / t.units))

            # Sec 47(viic): SGB maturity / RBI premature redemption is 100% exempt; secondary SELL is taxable
            for r in fifo_sgb.realized_lots:
                if not (fy_start <= r.sell_date <= fy_end):
                    continue
                if r.sell_tx_type in {"SGB_MATURITY", "SGB_PREMATURE_REDEMPTION"}:
                    sgb_exempt_gain += float(r.gain)
                else:
                    ltcg_flag = is_ltcg_eligible(r.buy_date, r.sell_date, 36 if r.sell_date < JUL23_2024 else 24)
                    if ltcg_flag:
                        if r.sell_date < JUL23_2024:
                            non_eq_ltcg_pre_jul23 += float(r.gain)
                            cg_realizations.append((r.sell_date, "NON_EQ_LTCG_PRE", float(r.gain)))
                        else:
                            non_eq_ltcg += float(r.gain)
                            cg_realizations.append((r.sell_date, "NON_EQ_LTCG", float(r.gain)))
                    else:
                        non_eq_stcg += float(r.gain)
                        cg_realizations.append((r.sell_date, "NON_EQ_STCG", float(r.gain)))
            continue

        # Gross IDCW within FY (recovers pre-TDS payout when per-unit rate is available)
        gross_idcw_map = _extract_idcw_gross_amounts(ltx)
        for t in ltx:
            if fy_start <= t.date <= fy_end and t.tx_type.upper() in _IDCW_TYPES:
                idcw_income += gross_idcw_map.get(
                    t.tx_id,
                    float(abs(resolve_effective_amount(t.tx_type, t.units, t.nav_or_price, t.amount))),
                )

        is_equity = asset.asset_class == "EQUITY" or resolve_asset_tax_bucket(asset) == TAX_EQUITY_65
        is_listed_gold_etf = asset.asset_class == "GOLD_ETF"
        ltcg_m = 12 if (is_equity or is_listed_gold_etf) else 24
        fmv_18 = (asset.metadata_json or {}).get("fmv_2018_01_31") if is_equity else None
        fifo = run_fifo(ltx, as_of_date=fy_end, ltcg_months=ltcg_m, fmv_2018_01_31=fmv_18)
        for r in fifo.realized_lots:
            if not (fy_start <= r.sell_date <= fy_end):
                continue
            gain = float(r.grandfathered_gain)
            if is_equity:
                is_pre = target_fy == "FY 2024-25" and r.sell_date < JUL23_2024
                if r.is_ltcg:
                    if is_pre:
                        eq_ltcg_pre_jul23 += gain
                        cg_realizations.append((r.sell_date, "EQ_LTCG_PRE", gain))
                    else:
                        eq_ltcg += gain
                        cg_realizations.append((r.sell_date, "EQ_LTCG", gain))
                else:
                    if is_pre:
                        eq_stcg_pre_jul23 += gain
                        cg_realizations.append((r.sell_date, "EQ_STCG_PRE", gain))
                    else:
                        eq_stcg += gain
                        cg_realizations.append((r.sell_date, "EQ_STCG", gain))
            elif is_listed_gold_etf:
                if r.is_ltcg:
                    if r.sell_date < JUL23_2024:
                        non_eq_ltcg_pre_jul23 += gain
                        cg_realizations.append((r.sell_date, "NON_EQ_LTCG_PRE", gain))
                    else:
                        non_eq_ltcg += gain
                        cg_realizations.append((r.sell_date, "NON_EQ_LTCG", gain))
                else:
                    non_eq_stcg += gain
                    cg_realizations.append((r.sell_date, "NON_EQ_STCG", gain))
            else:
                if _is_non_equity_mf_ltcg(asset, r.buy_date, r.sell_date):
                    if r.sell_date < JUL23_2024:
                        non_eq_ltcg_pre_jul23 += gain
                        cg_realizations.append((r.sell_date, "NON_EQ_LTCG_PRE", gain))
                    else:
                        non_eq_ltcg += gain
                        cg_realizations.append((r.sell_date, "NON_EQ_LTCG", gain))
                else:
                    non_eq_stcg += gain
                    cg_realizations.append((r.sell_date, "NON_EQ_STCG", gain))

    # 2. FD interest accrued during [fy_start, min(fy_end, today, closed_date)]
    fd_interest = 0.0
    fds = (await db.execute(select(FixedDeposit).where(FixedDeposit.holder_id == holder_id))).scalars().all()
    prev_day = date.fromordinal(fy_start.toordinal() - 1)
    cap_end = min(fy_end, as_of)
    for fd in fds:
        if fd.start_date > cap_end:
            continue
        if fd.is_closed and fd.closed_date is not None and fd.closed_date < fy_start:
            continue
        fd_cap_end = min(cap_end, fd.closed_date) if (fd.is_closed and fd.closed_date is not None) else cap_end
        if fd_cap_end < fy_start:
            continue
        v_end = evaluate_fd(
            fd.principal, fd.interest_rate, fd.start_date, fd.maturity_date, fd_cap_end,
            fd.compounding_freq, fd.payout_type, fd.fd_type, fd.monthly_installment,
            is_closed=False, closed_date=None, periodic_payout=fd.periodic_payout,
        )
        v_start = evaluate_fd(
            fd.principal, fd.interest_rate, fd.start_date, fd.maturity_date, prev_day,
            fd.compounding_freq, fd.payout_type, fd.fd_type, fd.monthly_installment,
            is_closed=False, closed_date=None, periodic_payout=fd.periodic_payout,
        )
        fd_interest += max(0.0, float(v_end.accrued_interest - v_start.accrued_interest))

    # 3. Manual Income & Deductions
    manual = (
        await db.execute(
            select(TaxManualIncome).where(TaxManualIncome.holder_id == holder_id, TaxManualIncome.fy == target_fy)
        )
    ).scalar_one_or_none()
    m_vals = {
        "savings_interest": float(manual.savings_interest) if manual else 0.0,
        "salary_income": float(manual.salary_income) if manual else 0.0,
        "pension_income": float(manual.pension_income) if manual else 0.0,
        "gross_rent": float(manual.gross_rent) if manual else 0.0,
        "municipal_tax": float(manual.municipal_tax) if manual else 0.0,
        "home_loan_interest_24b": float(manual.home_loan_interest_24b) if manual else 0.0,
        "is_house_self_occupied": bool(manual.is_house_self_occupied) if manual else True,
        "other_income": float(manual.other_income) if manual else 0.0,
        "deduction_80c": float(manual.deduction_80c) if manual else 0.0,
        "deduction_80d": float(manual.deduction_80d) if manual else 0.0,
        "deduction_80ccd_1b": float(manual.deduction_80ccd_1b) if manual else 0.0,
        "deduction_80ccd_2": float(manual.deduction_80ccd_2) if manual else 0.0,
        "deduction_80tta_ttb": float(manual.deduction_80tta_ttb) if manual else 0.0,
        "other_deductions": float(manual.other_deductions) if manual else 0.0,
        "bf_stcl": float(manual.bf_stcl) if manual else 0.0,
        "bf_ltcl": float(manual.bf_ltcl) if manual else 0.0,
    }

    is_senior = holder.is_senior_citizen or holder.holder_type.upper() in {"SENIOR_CITIZEN", "SUPER_SENIOR"}

    rec_rows = (
        await db.execute(
            select(RecurringIncome)
            .where(RecurringIncome.holder_id == holder_id, RecurringIncome.is_active.is_(True))
            .order_by(RecurringIncome.id)
        )
    ).scalars().all()
    rec_salary = 0.0
    rec_pension = 0.0
    rec_rent = 0.0
    rec_other = 0.0
    rec_items: list[dict[str, Any]] = []
    for r in rec_rows:
        fy_amt, occ = compute_recurring_income_for_fy(r, fy_start, fy_end)
        if fy_amt <= 0:
            continue
        it = (r.income_type or "OTHER_INCOME").upper()
        if it == "SALARY":
            rec_salary += fy_amt
        elif it == "PENSION":
            rec_pension += fy_amt
        elif it == "RENT":
            rec_rent += fy_amt
        else:
            rec_other += fy_amt
        rec_items.append({
            "id": r.id,
            "title": r.title,
            "income_type": it,
            "frequency": r.frequency,
            "per_period_amount": float(r.amount),
            "occurrences_in_fy": occ,
            "fy_total": round(fy_amt, 2),
        })

    eff_salary = m_vals["salary_income"] + rec_salary
    eff_pension = m_vals["pension_income"] + rec_pension
    eff_gross_rent = m_vals["gross_rent"] + rec_rent
    eff_other = m_vals["other_income"] + rec_other

    auto_tta = (
        min(50000.0, m_vals["savings_interest"] + fd_interest)
        if is_senior
        else min(10000.0, m_vals["savings_interest"])
    )
    eff_80tta = m_vals["deduction_80tta_ttb"] if m_vals["deduction_80tta_ttb"] > 0 else auto_tta

    # House Property: If gross_rent == 0 and self-occupied, Sec 24b is 0 in New Regime and capped ₹2L in Old.
    # If gross_rent > 0 (let-out property), Sec 24b offsets rental income in both regimes (New Regime floor 0).
    nav_rent = max(0.0, eff_gross_rent - m_vals["municipal_tax"])
    if m_vals["is_house_self_occupied"] and eff_gross_rent == 0:
        net_rental_new = 0.0
        sec24b_old = min(200000.0, m_vals["home_loan_interest_24b"])
        net_rental_old = -sec24b_old
    else:
        raw_hp = (nav_rent * 0.70) - m_vals["home_loan_interest_24b"]
        net_rental_new = max(0.0, raw_hp)
        net_rental_old = max(-200000.0, raw_hp)

    # Capital loss set-off (beneficial order: slab-rate STCG first, then 20%/15% STCG)
    stcl_pool = m_vals["bf_stcl"] + max(0.0, -eq_stcg) + max(0.0, -eq_stcg_pre_jul23) + max(0.0, -non_eq_stcg)
    ltcl_pool = (
        m_vals["bf_ltcl"]
        + max(0.0, -eq_ltcg)
        + max(0.0, -eq_ltcg_pre_jul23)
        + max(0.0, -non_eq_ltcg)
        + max(0.0, -non_eq_ltcg_pre_jul23)
    )

    def _absorb(gain: float, pool: float) -> tuple[float, float]:
        if gain <= 0 or pool <= 0:
            return max(0.0, gain), pool
        used = min(gain, pool)
        return gain - used, pool - used

    net_non_eq_stcg, stcl_pool = _absorb(non_eq_stcg, stcl_pool)
    net_eq_stcg, stcl_pool = _absorb(eq_stcg, stcl_pool)
    net_eq_stcg_pre, stcl_pool = _absorb(eq_stcg_pre_jul23, stcl_pool)
    net_non_eq_ltcg_pre, ltcg_rem = _absorb(non_eq_ltcg_pre_jul23, ltcl_pool + stcl_pool)
    net_eq_ltcg, ltcg_rem = _absorb(eq_ltcg, ltcg_rem)
    net_non_eq_ltcg, ltcg_rem = _absorb(non_eq_ltcg, ltcg_rem)
    net_eq_ltcg_pre, ltcg_rem = _absorb(eq_ltcg_pre_jul23, ltcg_rem)

    # Carry-forward capital losses (8-year ITR schedule): STCL absorbed after LTCL
    used_against_ltcg = (ltcl_pool + stcl_pool) - ltcg_rem
    cf_ltcl = round(max(0.0, ltcl_pool - used_against_ltcg), 2)
    stcl_used_in_ltcg = max(0.0, used_against_ltcg - ltcl_pool)
    cf_stcl = round(max(0.0, stcl_pool - stcl_used_in_ltcg), 2)

    capped_80d = min(100000.0, m_vals["deduction_80d"])
    deductions_old = (
        min(150000.0, m_vals["deduction_80c"])
        + capped_80d
        + min(50000.0, m_vals["deduction_80ccd_1b"])
        + eff_80tta
        + m_vals["other_deductions"]
    )

    tax_warnings: list[str] = []
    if m_vals["deduction_80c"] > 150000.0:
        tax_warnings.append("Sec 80C capped at ₹1,50,000 in Old Regime calculation.")
    if m_vals["deduction_80d"] > 100000.0:
        tax_warnings.append("Sec 80D capped at statutory maximum ₹1,00,000 (self + senior parents).")
    if m_vals["deduction_80ccd_1b"] > 50000.0:
        tax_warnings.append("Sec 80CCD(1B) NPS deduction capped at ₹50,000.")
    if m_vals["is_house_self_occupied"] and eff_gross_rent == 0 and m_vals["home_loan_interest_24b"] > 200000.0:
        tax_warnings.append("Sec 24(b) self-occupied home loan interest capped at ₹2,00,000 in Old Regime.")

    new_calc = _calculate_regime_liability(
        regime="NEW",
        rules=rules,
        holder_type=holder.holder_type,
        is_senior=is_senior,
        salary_income=eff_salary,
        pension_income=eff_pension,
        savings_interest=m_vals["savings_interest"],
        fd_interest=fd_interest,
        sgb_interest=sgb_interest,
        idcw_income=idcw_income,
        net_rental_income=net_rental_new,
        other_income=eff_other,
        non_eq_stcg=net_non_eq_stcg,
        non_eq_ltcg=net_non_eq_ltcg,
        non_eq_ltcg_pre_jul23=net_non_eq_ltcg_pre,
        eq_stcg_net=net_eq_stcg,
        eq_stcg_pre_jul23_net=net_eq_stcg_pre,
        eq_ltcg_net=net_eq_ltcg,
        eq_ltcg_pre_jul23_net=net_eq_ltcg_pre,
        deductions_old=0.0,
        deduction_80ccd_2=m_vals["deduction_80ccd_2"],
    )
    old_calc = _calculate_regime_liability(
        regime="OLD",
        rules=rules,
        holder_type=holder.holder_type,
        is_senior=is_senior,
        salary_income=eff_salary,
        pension_income=eff_pension,
        savings_interest=m_vals["savings_interest"],
        fd_interest=fd_interest,
        sgb_interest=sgb_interest,
        idcw_income=idcw_income,
        net_rental_income=net_rental_old,
        other_income=eff_other,
        non_eq_stcg=net_non_eq_stcg,
        non_eq_ltcg=net_non_eq_ltcg,
        non_eq_ltcg_pre_jul23=net_non_eq_ltcg_pre,
        eq_stcg_net=net_eq_stcg,
        eq_stcg_pre_jul23_net=net_eq_stcg_pre,
        eq_ltcg_net=net_eq_ltcg,
        eq_ltcg_pre_jul23_net=net_eq_ltcg_pre,
        deductions_old=deductions_old,
        deduction_80ccd_2=m_vals["deduction_80ccd_2"],
    )

    recommended = "NEW" if new_calc["total_tax_liability"] <= old_calc["total_tax_liability"] else "OLD"
    savings_vs_other = abs(new_calc["total_tax_liability"] - old_calc["total_tax_liability"])

    paid_rows = (
        await db.execute(
            select(TaxPaid)
            .where(TaxPaid.holder_id == holder_id, TaxPaid.fy == target_fy)
            .order_by(TaxPaid.date)
        )
    ).scalars().all()
    total_tds_tcs = sum(float(p.amount) for p in paid_rows if p.tax_type in {"TDS", "TCS"})
    total_adv = sum(float(p.amount) for p in paid_rows if p.tax_type == "ADVANCE_TAX")
    total_self = sum(float(p.amount) for p in paid_rows if p.tax_type == "SELF_ASSESSMENT")
    total_paid = total_tds_tcs + total_adv + total_self

    active_calc = new_calc if holder.default_tax_regime == "NEW" else old_calc
    active_tax = active_calc["total_tax_liability"]
    net_payable = round(active_tax - total_paid, 2)

    # Sec 234C Advance Tax: exclude capital gains realized *after* each installment due date
    total_cg_tax_est = (active_calc.get("stcg_tax", 0.0) + active_calc.get("ltcg_tax", 0.0)) * 1.04
    non_cg_tax_base = max(0.0, active_tax - total_cg_tax_est - total_tds_tcs)
    fy_yr = fy_start.year
    milestones_def = [
        ("Jun 15", date(fy_yr, 6, 15), 0.15, 3),
        ("Sep 15", date(fy_yr, 9, 15), 0.45, 3),
        ("Dec 15", date(fy_yr, 12, 15), 0.75, 3),
        ("Mar 15", date(fy_yr + 1, 3, 15), 1.00, 1),
    ]
    milestones = []
    est_234c = 0.0
    adv_applicable = max(0.0, active_tax - total_tds_tcs) > 10000.0 and not is_senior
    for label, due_dt, cum_pct, months_factor in milestones_def:
        # Proportion of positive CG realized on or before due_dt
        total_pos_cg = sum(max(0.0, g) for _, _, g in cg_realizations)
        cg_by_due = sum(max(0.0, g) for dt, _, g in cg_realizations if dt <= due_dt)
        cg_share = (cg_by_due / total_pos_cg) if total_pos_cg > 0 else 1.0
        eff_adv_base = non_cg_tax_base + (total_cg_tax_est * cg_share)
        req = round(eff_adv_base * cum_pct, 2)
        paid_by_due = sum(
            float(p.amount) for p in paid_rows if p.tax_type == "ADVANCE_TAX" and p.date <= due_dt
        )
        shortfall = round(max(0.0, req - paid_by_due), 2)
        if adv_applicable and as_of > due_dt and shortfall > 0:
            est_234c += shortfall * 0.01 * months_factor
        milestones.append({
            "milestone": label,
            "due_date": due_dt.isoformat(),
            "cumulative_pct": int(cum_pct * 100),
            "required_cumulative": req,
            "paid_cumulative": round(paid_by_due, 2),
            "shortfall": shortfall,
            "status": "MET" if paid_by_due >= req - 1 else ("DUE" if as_of >= due_dt else "UPCOMING"),
        })

    return {
        "holder": {
            "id": holder.id,
            "name": holder.name,
            "pan": holder.pan,
            "holder_type": holder.holder_type,
            "default_regime": holder.default_tax_regime,
            "is_senior_citizen": is_senior,
        },
        "fy": target_fy,
        "auto_income": {
            "equity_stcg": round(eq_stcg + eq_stcg_pre_jul23, 2),
            "equity_ltcg": round(eq_ltcg + eq_ltcg_pre_jul23, 2),
            "non_equity_stcg": round(non_eq_stcg, 2),
            "non_equity_ltcg": round(non_eq_ltcg + non_eq_ltcg_pre_jul23, 2),
            "idcw_income": round(idcw_income, 2),
            "sgb_interest": round(sgb_interest, 2),
            "sgb_exempt_gain": round(sgb_exempt_gain, 2),
            "fd_interest": round(fd_interest, 2),
        },
        "manual_income": {
            **m_vals,
            "effective_80tta_ttb": round(eff_80tta, 2),
            "net_rental_new": round(net_rental_new, 2),
            "net_rental_old": round(net_rental_old, 2),
        },
        "recurring_income": {
            "salary_income": round(rec_salary, 2),
            "pension_income": round(rec_pension, 2),
            "gross_rent": round(rec_rent, 2),
            "other_income": round(rec_other, 2),
            "total": round(rec_salary + rec_pension + rec_rent + rec_other, 2),
            "items": rec_items,
        },
        "comparison": {
            "new_regime": new_calc,
            "old_regime": old_calc,
            "recommended_regime": recommended,
            "tax_savings": round(savings_vs_other, 2),
        },
        "taxes_paid": [
            {
                "id": p.id,
                "date": p.date.isoformat(),
                "tax_type": p.tax_type,
                "source_or_challan": p.source_or_challan,
                "bsr_code": p.bsr_code,
                "amount": float(p.amount),
            }
            for p in paid_rows
        ],
        "reconciliation": {
            "selected_regime": holder.default_tax_regime,
            "selected_tax_liability": round(active_tax, 2),
            "total_tds_tcs": round(total_tds_tcs, 2),
            "total_advance_tax": round(total_adv, 2),
            "total_self_assessment": round(total_self, 2),
            "total_taxes_paid": round(total_paid, 2),
            "net_tax_payable": net_payable,
            "estimated_234c_interest": round(est_234c, 2),
        },
        "carry_forward": {
            "stcl": cf_stcl,
            "ltcl": cf_ltcl,
        },
        "warnings": tax_warnings,
        "advance_tax_milestones": milestones,
    }


async def compute_capital_gains_matrix(
    db: AsyncSession,
    holder_id: int | None = None,
    user_id: int | None = None,
) -> dict[str, Any]:
    """
    Consolidated Capital Gains & Dividend (IDCW) report across all FYs and PAN holders:
    Columns: FY, Holder, Debt STCG, Debt LTCG, Equity STCG, Equity LTCG, Dividend.
    """
    as_of = today_ist()
    h_stmt = select(Holder).order_by(Holder.name, Holder.id)
    if user_id is not None:
        h_stmt = h_stmt.where(Holder.user_id == user_id)
    if holder_id is not None:
        h_stmt = h_stmt.where(Holder.id == holder_id)
    holders = (await db.execute(h_stmt)).scalars().all()
    scoped_holder_ids = [h.id for h in holders] or [-1]

    tx_stmt = (
        select(Transaction, Asset)
        .join(Asset, Transaction.asset_id == Asset.id)
        .where(Transaction.date <= as_of, Transaction.holder_id.in_(scoped_holder_ids))
        .order_by(Transaction.date, Transaction.id)
    )
    if holder_id is not None:
        tx_stmt = tx_stmt.where(Transaction.holder_id == holder_id)
    tx_rows = (await db.execute(tx_stmt)).all()

    buckets: dict[tuple[int, int, str], tuple[Asset, list[LedgerTx]]] = {}
    for tx, asset in tx_rows:
        key = (tx.holder_id, asset.id, tx.folio_or_ref)
        if key not in buckets:
            buckets[key] = (asset, [])
        buckets[key][1].append(
            LedgerTx(
                tx.id,
                tx.date,
                tx.type,
                Decimal(str(tx.units)),
                Decimal(str(tx.nav_or_price)),
                Decimal(str(tx.amount)),
                Decimal(str(tx.charges)),
                "KEEP_AS_IS",
                tx.notes or "",
            )
        )

    # (fy, holder_id) -> sums & detail events
    cell_sums: dict[tuple[str, int], dict[str, float]] = defaultdict(
        lambda: {"debt_stcg": 0.0, "debt_ltcg": 0.0, "equity_stcg": 0.0, "equity_ltcg": 0.0, "dividend": 0.0}
    )
    cell_details: dict[tuple[str, int], list[dict[str, Any]]] = defaultdict(list)
    active_fys: set[str] = {get_fy(as_of)}

    for (hid, _aid, folio), (asset, ltx) in buckets.items():
        # Gross IDCW / Dividend cashflows (recovers pre-TDS gross payout when CAS rate note exists)
        gross_idcw_map = _extract_idcw_gross_amounts(ltx)
        for t in ltx:
            if t.tx_type.upper() in _IDCW_TYPES:
                amt = gross_idcw_map.get(
                    t.tx_id,
                    float(abs(resolve_effective_amount(t.tx_type, t.units, t.nav_or_price, t.amount))),
                )
                if amt <= 0:
                    continue
                fy_d = get_fy(t.date)
                active_fys.add(fy_d)
                cell_sums[(fy_d, hid)]["dividend"] += amt
                cell_details[(fy_d, hid)].append({
                    "asset_id": asset.id,
                    "asset_name": asset.name,
                    "folio": folio,
                    "category": "Dividend",
                    "tx_type": t.tx_type,
                    "buy_date": None,
                    "date": t.date.isoformat(),
                    "units": float(round(abs(t.units), 4)),
                    "cost": 0.0,
                    "proceeds": round(amt, 2),
                    "amount": round(amt, 2),
                })

        if asset.asset_class == "SGB":
            fifo_sgb = run_fifo(ltx, as_of_date=as_of, ltcg_months=12)
            for r in fifo_sgb.realized_lots:
                if r.sell_tx_type in {"SGB_MATURITY", "SGB_PREMATURE_REDEMPTION"}:
                    continue
                fy_s = get_fy(r.sell_date)
                active_fys.add(fy_s)
                gain = float(r.gain)
                is_lt = is_ltcg_eligible(r.buy_date, r.sell_date, 36 if r.sell_date < JUL23_2024 else 24)
                cat = "debt_ltcg" if is_lt else "debt_stcg"
                cat_label = "Debt LTCG" if is_lt else "Debt STCG"
                cell_sums[(fy_s, hid)][cat] += gain
                cell_details[(fy_s, hid)].append({
                    "asset_id": asset.id,
                    "asset_name": asset.name,
                    "folio": folio,
                    "category": cat_label,
                    "tx_type": r.sell_tx_type,
                    "buy_date": r.buy_date.isoformat(),
                    "date": r.sell_date.isoformat(),
                    "units": float(round(r.units, 4)),
                    "cost": float(round(r.cost_basis, 2)),
                    "proceeds": float(round(r.sale_proceeds, 2)),
                    "amount": round(gain, 2),
                })
            continue

        is_equity = asset.asset_class == "EQUITY" or resolve_asset_tax_bucket(asset) == TAX_EQUITY_65
        is_listed_gold_etf = asset.asset_class == "GOLD_ETF"
        ltcg_m = 12 if (is_equity or is_listed_gold_etf) else 24
        fmv_18 = (asset.metadata_json or {}).get("fmv_2018_01_31") if is_equity else None
        fifo = run_fifo(ltx, as_of_date=as_of, ltcg_months=ltcg_m, fmv_2018_01_31=fmv_18)
        for r in fifo.realized_lots:
            fy_s = get_fy(r.sell_date)
            active_fys.add(fy_s)
            gain = float(r.grandfathered_gain)
            if is_equity:
                cat = "equity_ltcg" if r.is_ltcg else "equity_stcg"
                cat_label = "Equity LTCG" if r.is_ltcg else "Equity STCG"
            elif is_listed_gold_etf:
                cat = "debt_ltcg" if r.is_ltcg else "debt_stcg"
                cat_label = "Debt LTCG" if r.is_ltcg else "Debt STCG"
            else:
                is_non_eq_ltcg = _is_non_equity_mf_ltcg(asset, r.buy_date, r.sell_date)
                cat = "debt_ltcg" if is_non_eq_ltcg else "debt_stcg"
                cat_label = "Debt LTCG" if is_non_eq_ltcg else "Debt STCG"

            cell_sums[(fy_s, hid)][cat] += gain
            cell_details[(fy_s, hid)].append({
                "asset_id": asset.id,
                "asset_name": asset.name,
                "folio": folio,
                "category": cat_label,
                "tx_type": r.sell_tx_type,
                "buy_date": r.buy_date.isoformat(),
                "date": r.sell_date.isoformat(),
                "units": float(round(r.units, 4)),
                "cost": float(round(r.grandfathered_cost_basis, 2)),
                "proceeds": float(round(r.sale_proceeds, 2)),
                "amount": round(gain, 2),
            })

    cur_start_yr = int(get_fy(as_of).replace("FY", "").strip().split("-")[0])
    min_start_yr = min(
        [int(f.replace("FY", "").strip().split("-")[0]) for f in active_fys] + [min(2018, cur_start_yr)]
    )
    fys = [
        f"FY {yr}-{(yr + 1) % 100:02d}"
        for yr in range(cur_start_yr, min_start_yr - 1, -1)
    ]

    rows: list[dict[str, Any]] = []
    fy_totals: dict[str, dict[str, float]] = {}
    grand_total = {"debt_stcg": 0.0, "debt_ltcg": 0.0, "equity_stcg": 0.0, "equity_ltcg": 0.0, "dividend": 0.0, "total": 0.0}

    for fy_label in fys:
        f_tot = {"debt_stcg": 0.0, "debt_ltcg": 0.0, "equity_stcg": 0.0, "equity_ltcg": 0.0, "dividend": 0.0, "total": 0.0}
        has_any_in_fy = any((fy_label, h.id) in cell_sums for h in holders)
        if not has_any_in_fy and fy_label != get_fy(as_of):
            continue
        for h in holders:
            s = cell_sums.get((fy_label, h.id), {"debt_stcg": 0.0, "debt_ltcg": 0.0, "equity_stcg": 0.0, "equity_ltcg": 0.0, "dividend": 0.0})
            ds = round(s["debt_stcg"], 2)
            dl = round(s["debt_ltcg"], 2)
            es = round(s["equity_stcg"], 2)
            el = round(s["equity_ltcg"], 2)
            dv = round(s["dividend"], 2)
            tot = round(ds + dl + es + el + dv, 2)
            dets = sorted(cell_details.get((fy_label, h.id), []), key=lambda x: (x["date"], x["asset_name"]))
            rows.append({
                "fy": fy_label,
                "holder_id": h.id,
                "holder_name": h.name,
                "holder_pan": h.pan,
                "debt_stcg": ds,
                "debt_ltcg": dl,
                "equity_stcg": es,
                "equity_ltcg": el,
                "dividend": dv,
                "total": tot,
                "has_activity": bool(dets),
                "details": dets,
            })
            f_tot["debt_stcg"] = round(f_tot["debt_stcg"] + ds, 2)
            f_tot["debt_ltcg"] = round(f_tot["debt_ltcg"] + dl, 2)
            f_tot["equity_stcg"] = round(f_tot["equity_stcg"] + es, 2)
            f_tot["equity_ltcg"] = round(f_tot["equity_ltcg"] + el, 2)
            f_tot["dividend"] = round(f_tot["dividend"] + dv, 2)
            f_tot["total"] = round(f_tot["total"] + tot, 2)
        fy_totals[fy_label] = f_tot
        for k in grand_total:
            grand_total[k] = round(grand_total[k] + f_tot[k], 2)

    active_fys_ordered = [f for f in fys if f in fy_totals]
    return {
        "holders": [{"id": h.id, "name": h.name, "pan": h.pan} for h in holders],
        "fys": active_fys_ordered,
        "rows": rows,
        "fy_totals": fy_totals,
        "grand_total": grand_total,
    }
