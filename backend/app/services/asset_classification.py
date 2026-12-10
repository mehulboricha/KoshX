from __future__ import annotations

import re
from decimal import Decimal
from typing import Any

from sqlalchemy import delete, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Asset, DailyValuationCache, MfCatalog

TAX_EQUITY_65 = "EQUITY_65"
TAX_DEBT_SPECIFIED = "DEBT_SPECIFIED"
TAX_NON_DEBT_24M = "NON_DEBT_24M"

_INTL_OR_FOF_KEYWORDS = (
    "us equity",
    "u.s.",
    "us bluechip",
    "nasdaq",
    "s&p 500",
    "sp 500",
    "global",
    "overseas",
    "international",
    "world",
    "china",
    "europe",
    "asian",
    "japan",
    "emerging market",
    "fund of funds",
    "unclaimed",
    "segregated",
)

_GOLD_KEYWORDS = ("gold", "silver")

_HOLDING_DEBT_KEYWORDS = (
    "debt",
    "g-sec",
    "gsec",
    "government securities",
    "sovereign",
    "treasury",
    "t-bill",
    "tbill",
    "treps",
    "cblo",
    "triparty repo",
    "reverse repo",
    "ncd",
    "debenture",
    "commercial paper",
    "certificate of deposit",
    "fixed income",
    "money market",
    "bond",
    "cash",
    "net current assets",
    "margin",
    "state development loan",
    "sdl",
    "corporate debt",
)

_DEBT_NAME_KEYWORDS = (
    "liquid",
    "overnight",
    "money market",
    "gilt",
    "corporate bond",
    "short duration",
    "medium duration",
    "medium to long",
    "long duration",
    "dynamic bond",
    "dynamic term",
    "debt",
    "ultra short",
    "low duration",
    "banking & psu",
    "credit risk",
    "floater",
    "fixed maturity",
    "fmp",
    "constant maturity",
)


def is_non_debt_fof_or_intl(scheme_name: str, gold_pct: Decimal | float = 0) -> bool:
    """
    Identify schemes subject to Finance Act 2024's >24m non-Sec-50AA LTCG rule from FY 2025-26 onward:
    - Gold / Silver ETFs & Gold/Silver FoFs
    - International / Global / US Equity funds
    - Mutual Fund FoFs
    """
    if float(gold_pct or 0) >= 50.0:
        return True
    name_low = (scheme_name or "").lower()
    return (
        any(k in name_low for k in _GOLD_KEYWORDS)
        or any(k in name_low for k in _INTL_OR_FOF_KEYWORDS)
        or bool(re.search(r"\bfof\b", name_low))
    )


def infer_allocation_from_holdings(
    holdings: list[dict[str, Any]] | None,
) -> tuple[Decimal, Decimal, Decimal] | None:
    """
    Derive (equity_pct, debt_pct, gold_pct) from imported AMC portfolio disclosure rows.
    Guards against partial top-10 equity lists so incomplete stock-only snippets do not
    falsely infer Debt unless Debt/Cash/Gold weights are present or total coverage >= 85%.
    """
    if not holdings:
        return None
    eq_w = 0.0
    debt_w = 0.0
    gold_w = 0.0
    for h in holdings:
        w = float(h.get("weight_pct") or 0.0)
        if w <= 0:
            continue
        cls_hint = str(h.get("asset_class") or "").strip().upper()
        text = f"{h.get('sector') or ''} {h.get('name') or ''}".lower()
        if cls_hint in {"GOLD", "SILVER", "COMMODITY"} or any(k in text for k in _GOLD_KEYWORDS):
            gold_w += w
        elif cls_hint in {"DEBT", "CASH", "TREPS", "FIXED_INCOME"} or any(k in text for k in _HOLDING_DEBT_KEYWORDS):
            debt_w += w
        else:
            eq_w += w

    total = eq_w + debt_w + gold_w
    if total < 50.0:
        return None
    has_non_eq = (debt_w + gold_w) > 0.0
    if not has_non_eq and total < 85.0:
        return None

    eq_dec = Decimal(str(round((eq_w / total) * 100.0, 2)))
    gold_dec = Decimal(str(round((gold_w / total) * 100.0, 2)))
    debt_dec = Decimal("100") - eq_dec - gold_dec
    if debt_dec < Decimal("0"):
        debt_dec = Decimal("0")
    return eq_dec, debt_dec, gold_dec


def infer_mf_allocation_and_tax(
    scheme_name: str,
    *,
    sebi_category: str | None = None,
    broad_category: str | None = None,
    holdings: list[dict[str, Any]] | None = None,
) -> tuple[Decimal, Decimal, Decimal, str]:
    """
    Compute (equity_pct, debt_pct, gold_pct, tax_classification) dynamically using:
    1) Official SEBI Category / Broad Category (from AMFI/MFapi/Kuvera catalog) + scheme name fallback
    2) Decoupled Indian Tax Bucket (EQUITY_65 vs DEBT_SPECIFIED vs NON_DEBT_24M)
    3) Exact AMC Portfolio Holdings weights when imported in MF Research
    """
    name_low = (scheme_name or "").lower()
    sebi_low = (sebi_category or "").lower()
    broad_low = (broad_category or "").lower()
    combined = f"{sebi_low} {name_low}"

    # 1. Determine base allocation & legal Indian tax classification
    if any(k in combined for k in ("gold", "silver")):
        eq, debt, gold, tax_cls = Decimal("0"), Decimal("0"), Decimal("100"), TAX_NON_DEBT_24M
    elif "unclaimed" in name_low or "segregated" in name_low:
        eq, debt, gold, tax_cls = Decimal("0"), Decimal("100"), Decimal("0"), TAX_DEBT_SPECIFIED
    elif "conservative hybrid" in combined or "monthly income" in name_low or re.search(r"\bmip\b", name_low):
        eq, debt, gold, tax_cls = Decimal("20"), Decimal("80"), Decimal("0"), TAX_DEBT_SPECIFIED
    elif "fofs overseas" in sebi_low or is_non_debt_fof_or_intl(scheme_name):
        # Economically equity (or debt if explicitly a debt FoF), taxed under non-equity 24M/Sec 50AA rules
        if any(k in name_low for k in _DEBT_NAME_KEYWORDS):
            eq, debt, gold, tax_cls = Decimal("0"), Decimal("100"), Decimal("0"), TAX_DEBT_SPECIFIED
        else:
            eq, debt, gold, tax_cls = Decimal("100"), Decimal("0"), Decimal("0"), TAX_NON_DEBT_24M
    elif "arbitrage" in combined:
        # Arbitrage behaves economically like cash/debt while qualifying for Equity (>=65% hedged) taxation
        eq, debt, gold, tax_cls = Decimal("0"), Decimal("100"), Decimal("0"), TAX_EQUITY_65
    elif "equity savings" in combined:
        eq, debt, gold, tax_cls = Decimal("40"), Decimal("60"), Decimal("0"), TAX_EQUITY_65
    elif "multi asset" in combined:
        eq, debt, gold, tax_cls = Decimal("55"), Decimal("25"), Decimal("20"), TAX_EQUITY_65
    elif "aggressive hybrid" in combined:
        eq, debt, gold, tax_cls = Decimal("72"), Decimal("28"), Decimal("0"), TAX_EQUITY_65
    elif "balanced advantage" in combined or "dynamic asset" in combined:
        eq, debt, gold, tax_cls = Decimal("65"), Decimal("35"), Decimal("0"), TAX_EQUITY_65
    elif "balanced hybrid" in combined:
        eq, debt, gold, tax_cls = Decimal("50"), Decimal("50"), Decimal("0"), TAX_NON_DEBT_24M
    elif (
        broad_low == "debt"
        or "index funds (debt)" in sebi_low
        or any(k in combined for k in _DEBT_NAME_KEYWORDS)
    ):
        eq, debt, gold, tax_cls = Decimal("0"), Decimal("100"), Decimal("0"), TAX_DEBT_SPECIFIED
    elif any(k in combined for k in ("hybrid", "prudence")):
        eq, debt, gold, tax_cls = Decimal("65"), Decimal("35"), Decimal("0"), TAX_EQUITY_65
    else:
        eq, debt, gold, tax_cls = Decimal("100"), Decimal("0"), Decimal("0"), TAX_EQUITY_65

    # 2. Refine economic allocation from full AMC portfolio disclosure if available
    if holdings:
        h_split = infer_allocation_from_holdings(holdings)
        if h_split is not None:
            eq, debt, gold = h_split

    return eq, debt, gold, tax_cls


def resolve_asset_tax_bucket(asset: Asset) -> str:
    """Resolve Indian tax bucket cleanly, respecting explicit tax_classification before legacy fallback."""
    if asset.tax_classification in {TAX_EQUITY_65, TAX_DEBT_SPECIFIED, TAX_NON_DEBT_24M}:
        return str(asset.tax_classification)
    if asset.asset_class == "EQUITY" or float(asset.equity_pct) >= 65.0:
        return TAX_EQUITY_65
    if is_non_debt_fof_or_intl(asset.name, asset.gold_pct):
        return TAX_NON_DEBT_24M
    if float(asset.equity_pct) < 35.0:
        return TAX_DEBT_SPECIFIED
    return TAX_NON_DEBT_24M


async def sync_mf_asset_allocations(
    db: AsyncSession,
    asset_ids: list[int] | None = None,
) -> int:
    """
    Dynamically synchronize un-locked MF Asset allocations and tax classifications from
    MfCatalog (SEBI category & imported AMC holdings) plus scheme name heuristics.
    """
    stmt = select(Asset).where(Asset.asset_class == "MF", Asset.is_custom_allocation.is_(False))
    if asset_ids:
        stmt = stmt.where(Asset.id.in_(asset_ids))
    mfs = (await db.execute(stmt)).scalars().all()
    if not mfs:
        return 0

    codes = {a.symbol_or_amfi_code for a in mfs if a.symbol_or_amfi_code}
    isins = {a.isin for a in mfs if a.isin}
    cat_by_code: dict[str, MfCatalog] = {}
    cat_by_isin: dict[str, MfCatalog] = {}
    if codes or isins:
        conds = []
        if codes:
            conds.append(MfCatalog.scheme_code.in_(codes))
        if isins:
            conds.append(MfCatalog.isin_growth.in_(isins))
            conds.append(MfCatalog.isin_reinvest.in_(isins))
        cats = (await db.execute(select(MfCatalog).where(or_(*conds)))).scalars().all()
        for c in cats:
            cat_by_code[c.scheme_code] = c
            if c.isin_growth:
                cat_by_isin[c.isin_growth] = c
            if c.isin_reinvest:
                cat_by_isin[c.isin_reinvest] = c

    changed_ids: list[int] = []
    for a in mfs:
        cat = cat_by_code.get(a.symbol_or_amfi_code) or (cat_by_isin.get(a.isin) if a.isin else None)
        holdings = ((cat.holdings_json or {}).get("holdings") or []) if cat else None
        exp_eq, exp_debt, exp_gold, exp_tax = infer_mf_allocation_and_tax(
            a.name,
            sebi_category=cat.sebi_category if cat else None,
            broad_category=cat.broad_category if cat else None,
            holdings=holdings,
        )
        cur_eq = Decimal(str(a.equity_pct))
        cur_debt = Decimal(str(a.debt_pct))
        cur_gold = Decimal(str(a.gold_pct))
        if (
            cur_eq != exp_eq
            or cur_debt != exp_debt
            or cur_gold != exp_gold
            or a.tax_classification != exp_tax
        ):
            a.equity_pct = exp_eq
            a.debt_pct = exp_debt
            a.gold_pct = exp_gold
            a.tax_classification = exp_tax
            changed_ids.append(a.id)

    if changed_ids:
        await db.execute(
            delete(DailyValuationCache).where(DailyValuationCache.asset_id.in_(changed_ids))
        )
        await db.commit()
    return len(changed_ids)
