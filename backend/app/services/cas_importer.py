from __future__ import annotations

import asyncio
import csv
import inspect
import io
import json
import re
from collections import Counter, defaultdict
from collections.abc import Awaitable, Callable
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from typing import Any

import casparser
from casparser.exceptions import CASParseError, IncorrectPasswordError
from pypdf import PdfReader
from sqlalchemy import delete, insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.engine.fifo import apply_cas_sign_rule, resolve_effective_amount
from app.models import Asset, CasTypeRule, DailyValuationCache, Holder, PriceHistory, Transaction
from app.services.defaults import ensure_default_cas_rules


def _parse_date(raw: Any) -> date | None:
    if isinstance(raw, date) and not isinstance(raw, datetime):
        return raw
    if isinstance(raw, datetime):
        return raw.date()
    s = str(raw or "").strip()
    for fmt in ("%Y-%m-%d", "%d-%m-%Y", "%d-%b-%Y", "%d/%m/%Y", "%Y/%m/%d"):
        try:
            return datetime.strptime(s, fmt).date()
        except ValueError:
            continue
    return None


def _parse_dec(raw: Any, default: Decimal = Decimal("0")) -> Decimal:
    if raw is None or str(raw).strip() == "":
        return default
    s = re.sub(r"[₹,\s]", "", str(raw).strip())
    try:
        return Decimal(s)
    except InvalidOperation:
        return default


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
)


def is_non_debt_fof_or_intl(scheme_name: str, gold_pct: Decimal | float = 0) -> bool:
    """
    True for Gold/Silver FoFs & Overseas/International Equity MFs.
    Under Finance (No. 2) Act 2024 effective 2025-04-01 (FY 2025-26 onward),
    Sec 50AA was narrowed to >65% Debt funds, restoring >24m LTCG for these funds.
    """
    if float(gold_pct or 0) >= 50.0:
        return True
    name_low = (scheme_name or "").lower()
    return (
        any(k in name_low for k in ("gold", "silver"))
        or any(k in name_low for k in _INTL_OR_FOF_KEYWORDS)
        or bool(re.search(r"\bfof\b", name_low))
    )


def _infer_asset_split(scheme_name: str, scheme_type: str | None = None) -> tuple[Decimal, Decimal, Decimal]:
    """
    Classify Mutual Fund allocation & Indian tax bucket from scheme name:
    - Gold / Silver ETF & FoF -> (0, 0, 100)
    - Conservative Hybrid / MIP -> (20, 80, 0) (<35% equity -> Debt/Specified MF taxation)
    - International / Global / US Equity / FoF / Unclaimed / Segregated -> (0, 100, 0) (Debt taxation)
    - Debt / Liquid / Overnight / Gilt / Duration / Corporate Bond -> (0, 100, 0)
    - Balanced Advantage / Aggressive Hybrid / Equity Savings / Arbitrage / Multi Asset -> (65, 35, 0) (>=65% equity)
    - Pure Indian Equity -> (100, 0, 0)
    """
    name_low = (scheme_name or "").lower()
    if any(k in name_low for k in ("gold", "silver")):
        return Decimal("0"), Decimal("0"), Decimal("100")
    if (
        any(k in name_low for k in ("conservative hybrid", "monthly income"))
        or re.search(r"\bmip\b", name_low)
    ):
        return Decimal("20"), Decimal("80"), Decimal("0")
    if (
        any(
            k in name_low
            for k in (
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
        )
        or re.search(r"\bfof\b", name_low)
    ):
        return Decimal("0"), Decimal("100"), Decimal("0")
    if any(
        k in name_low
        for k in (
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
        )
    ):
        return Decimal("0"), Decimal("100"), Decimal("0")
    if any(
        k in name_low
        for k in (
            "balanced advantage",
            "aggressive hybrid",
            "equity savings",
            "dynamic asset",
            "arbitrage",
            "multi asset",
            "hybrid",
            "prudence",
        )
    ):
        return Decimal("65"), Decimal("35"), Decimal("0")
    _ = scheme_type  # casparser labels international/conservative funds as EQUITY; prefer scheme name
    return Decimal("100"), Decimal("0"), Decimal("0")


async def reconcile_misclassified_mf_assets(db: AsyncSession) -> int:
    """Fix legacy MF assets wrongly bucketed as >=35% equity (e.g. US Equity, FoF, Conservative Hybrid, Unclaimed)."""
    mfs = (await db.execute(select(Asset).where(Asset.asset_class == "MF"))).scalars().all()
    fixed_ids: list[int] = []
    for a in mfs:
        exp_eq, exp_debt, exp_gold = _infer_asset_split(a.name)
        cur_eq = Decimal(str(a.equity_pct))
        if exp_eq < Decimal("35") and cur_eq >= Decimal("35"):
            a.equity_pct = exp_eq
            a.debt_pct = exp_debt
            a.gold_pct = exp_gold
            fixed_ids.append(a.id)
    if fixed_ids:
        await db.execute(
            delete(DailyValuationCache).where(DailyValuationCache.asset_id.in_(fixed_ids))
        )
        await db.commit()
    return len(fixed_ids)


def _clean_holder_name(raw: Any) -> str:
    return re.sub(r"\s+", " ", str(raw or "").strip())


def _extract_rows_from_cas_json(payload: dict[str, Any]) -> tuple[list[dict[str, Any]], list[tuple[str, date, Decimal]], list[str]]:
    rows: list[dict[str, Any]] = []
    valuations: list[tuple[str, date, Decimal]] = []
    warnings: list[str] = list(payload.get("parse_warnings") or [])

    investor = payload.get("investor_info") or {}
    default_name = _clean_holder_name(investor.get("name")) or "Primary Holder"
    folios = payload.get("folios") or []
    distinct_pans = {
        (f.get("PAN") or f.get("pan") or "").strip().upper()
        for f in folios
        if (f.get("PAN") or f.get("pan") or "").strip()
    }
    first_pan = next(iter(distinct_pans), "")

    # Resolve consensus holder name per PAN across all folios first so a single folio
    # with missing/blank `name` (e.g. secondary family member folio) never inherits the
    # primary CAS requester's `investor_info.name`.
    pan_name_votes: dict[str, Counter[str]] = defaultdict(Counter)
    for folio_obj in folios:
        raw_pan = (folio_obj.get("PAN") or folio_obj.get("pan") or "").strip().upper()
        folio_name = _clean_holder_name(folio_obj.get("name") or folio_obj.get("holder_name"))
        if raw_pan and folio_name:
            pan_name_votes[raw_pan][folio_name] += 1
    pan_best_name: dict[str, str] = {
        p: counts.most_common(1)[0][0] for p, counts in pan_name_votes.items()
    }

    total_schemes = 0
    for folio_obj in folios:
        raw_pan = (folio_obj.get("PAN") or folio_obj.get("pan") or "").strip().upper()
        pan = raw_pan or (first_pan if len(distinct_pans) <= 1 else "")
        folio_num = str(folio_obj.get("folio") or "").strip()
        amc = str(folio_obj.get("amc") or "").strip()
        folio_name = _clean_holder_name(folio_obj.get("name") or folio_obj.get("holder_name"))
        if pan:
            holder_name = (
                pan_best_name.get(pan)
                or folio_name
                or (default_name if len(distinct_pans) <= 1 else f"Holder ({pan})")
            )
        else:
            holder_name = folio_name or default_name

        for scheme in folio_obj.get("schemes") or []:
            total_schemes += 1
            scheme_name = str(scheme.get("scheme") or "").strip()
            amfi = str(scheme.get("amfi") or "").strip()
            isin = str(scheme.get("isin") or "").strip()
            scheme_type = str(scheme.get("type") or "").strip()
            code = amfi or isin or re.sub(r"[^A-Z0-9]+", "_", scheme_name.upper())[:40]
            nominees_raw = scheme.get("nominees") or []
            nominee_str = ", ".join(str(n).strip() for n in nominees_raw if str(n).strip()) or None

            val = scheme.get("valuation") or {}
            val_dt = _parse_date(val.get("date"))
            val_nav = _parse_dec(val.get("nav"))
            if code and val_dt and val_nav > 0:
                valuations.append((code, val_dt, val_nav))

            for tx in scheme.get("transactions") or []:
                rows.append({
                    "pan": pan,
                    "holder_name": holder_name,
                    "folio": folio_num,
                    "amc": amc,
                    "scheme_name": scheme_name,
                    "amfi_code": code,
                    "isin": isin or None,
                    "scheme_type": scheme_type,
                    "date": tx.get("date"),
                    "cas_type": str(tx.get("type") or tx.get("description") or "PURCHASE").strip().upper(),
                    "units": tx.get("units"),
                    "nav": tx.get("nav"),
                    "amount": tx.get("amount"),
                    "charges": tx.get("charges") or 0,
                    "nominee": nominee_str,
                    "notes": tx.get("description"),
                })

    if payload.get("cas_type") == "SUMMARY" or (total_schemes > 0 and not rows):
        warnings.append(
            "This PDF appears to be a CAS Summary statement (0 transaction rows). "
            "Please download a Detailed CAMS/KFintech Consolidated Account Statement (with transaction history)."
        )

    return rows, valuations, warnings


def _extract_rows_from_cas_csv(csv_text: str) -> list[dict[str, Any]]:
    reader = csv.DictReader(io.StringIO(csv_text.strip()))
    rows: list[dict[str, Any]] = []
    for raw in reader:
        r = {k.strip().lower(): (v or "").strip() for k, v in raw.items() if k}
        scheme_name = r.get("scheme") or r.get("scheme_name") or r.get("fund_name") or ""
        amfi = r.get("amfi") or r.get("amfi_code") or r.get("scheme_code") or ""
        isin = r.get("isin") or ""
        rows.append({
            "pan": (r.get("pan") or "").upper(),
            "holder_name": r.get("holder_name") or r.get("investor_name") or r.get("name") or "Primary Holder",
            "folio": r.get("folio") or r.get("folio_no") or r.get("folio_or_ref") or "",
            "amc": r.get("amc") or "",
            "scheme_name": scheme_name,
            "amfi_code": amfi or isin or re.sub(r"[^A-Z0-9]+", "_", scheme_name.upper())[:40],
            "isin": isin or None,
            "scheme_type": r.get("category") or r.get("scheme_type") or "",
            "date": r.get("date") or r.get("txn_date") or r.get("transaction_date"),
            "cas_type": (r.get("type") or r.get("tx_type") or r.get("transaction_type") or "PURCHASE").upper(),
            "units": r.get("units"),
            "nav": r.get("nav") or r.get("price") or r.get("nav_or_price"),
            "amount": r.get("amount"),
            "charges": r.get("charges") or r.get("stamp_duty") or 0,
            "nominee": r.get("nominee") or r.get("nominee_name") or None,
            "notes": r.get("notes") or r.get("description") or None,
        })
    return rows


def _parse_cas_number(token: str) -> Decimal:
    s = token.strip().replace(",", "")
    neg = False
    if s.startswith("(") and s.endswith(")"):
        neg = True
        s = s[1:-1]
    val = _parse_dec(s, Decimal("0"))
    return -val if neg else val


def _classify_pdf_description(desc: str) -> str:
    d = desc.lower()
    if "stamp duty" in d:
        return "STAMP_DUTY_TAX"
    if "stt" in d:
        return "STT_TAX"
    if "systematic" in d or "sip" in d:
        return "PURCHASE_SIP"
    if "switch in" in d or "stp in" in d or "switch-in" in d:
        return "SWITCH_IN"
    if "switch out" in d or "stp out" in d or "switch-out" in d:
        return "SWITCH_OUT"
    if "redemption" in d or "sell" in d:
        return "REDEMPTION"
    if "reversal" in d:
        return "REVERSAL"
    if "idcw" in d or "dividend" in d:
        return "DIVIDEND_REINVEST" if "reinvest" in d else "DIVIDEND_PAYOUT"
    if "purchase" in d or "allotment" in d:
        return "PURCHASE"
    return "MISC"


def parse_cas_pdf_text(text: str) -> list[dict[str, Any]]:
    """
    Fallback regex parser for extracted CAMS / KFintech CAS PDF text.
    """
    rows: list[dict[str, Any]] = []
    cur_pan = ""
    cur_folio = ""
    cur_amc = ""
    cur_scheme = ""
    cur_isin = ""

    pan_re = re.compile(r"PAN\s*[:\-]?\s*([A-Z]{5}[0-9]{4}[A-Z])", re.IGNORECASE)
    folio_re = re.compile(r"Folio\s*No\s*[:\-]?\s*([A-Za-z0-9/\-\s]+?)(?:\s+PAN|\s+KYC|$)", re.IGNORECASE)
    isin_re = re.compile(r"ISIN\s*[:\-]?\s*([A-Z0-9]{12})", re.IGNORECASE)
    scheme_re = re.compile(r"^[A-Z0-9]{2,12}\s*-\s*(.+?)(?:\s*\(Advisor|\s*-\s*ISIN|$)")
    tx_re = re.compile(
        r"^(\d{2}-[A-Za-z]{3}-\d{4}|\d{2}/\d{2}/\d{4})\s+(.+?)\s+"
        r"(-?\(?[\d,]+\.\d+\)?)\s+(-?\(?[\d,]+\.\d+\)?)\s+(-?\(?[\d,]+\.\d+\)?)(?:\s+-?\(?[\d,]+\.\d+\)?)?$"
    )

    for raw_line in text.splitlines():
        line = " ".join(raw_line.split())
        if not line:
            continue

        m_pan = pan_re.search(line)
        if m_pan:
            cur_pan = m_pan.group(1).upper()

        m_folio = folio_re.search(line)
        if m_folio:
            cur_folio = m_folio.group(1).strip()

        m_isin = isin_re.search(line)
        if m_isin:
            cur_isin = m_isin.group(1).upper()

        m_tx = tx_re.match(line)
        if m_tx and (cur_scheme or cur_isin):
            dt_str, desc, amt_str, units_str, nav_str = m_tx.groups()
            rows.append({
                "pan": cur_pan,
                "holder_name": cur_pan or "Primary Holder",
                "folio": cur_folio,
                "amc": cur_amc,
                "scheme_name": cur_scheme or cur_isin,
                "amfi_code": cur_isin or re.sub(r"[^A-Z0-9]+", "_", cur_scheme.upper())[:40],
                "isin": cur_isin or None,
                "scheme_type": "",
                "date": dt_str,
                "cas_type": _classify_pdf_description(desc),
                "units": str(_parse_cas_number(units_str)),
                "nav": str(abs(_parse_cas_number(nav_str))),
                "amount": str(_parse_cas_number(amt_str)),
                "charges": "0",
                "notes": desc,
            })
            continue

        if "mutual fund" in line.lower() and len(line) < 80:
            cur_amc = line
        elif m_isin or scheme_re.match(line):
            clean_scheme = re.sub(r"\s*ISIN:.*$", "", line, flags=re.IGNORECASE).strip()
            clean_scheme = re.sub(r"^[A-Z0-9]{2,12}\s*-\s*", "", clean_scheme).strip()
            if len(clean_scheme) > 5:
                cur_scheme = clean_scheme

    return rows


def extract_text_from_cas_pdf(pdf_bytes: bytes, password: str | None = None) -> str:
    reader = PdfReader(io.BytesIO(pdf_bytes))
    if reader.is_encrypted:
        if not password:
            raise ValueError("CAS PDF is password-protected; please provide the statement password.")
        res = reader.decrypt(password)
        if res == 0:
            raise ValueError("Invalid password for CAS PDF.")
    return "\n".join(page.extract_text(extraction_mode="layout") or page.extract_text() or "" for page in reader.pages)


def parse_cas_pdf_bytes(pdf_bytes: bytes, password: str | None = None) -> tuple[list[dict[str, Any]], list[tuple[str, date, Decimal]], list[str]]:
    """
    Primary PDF parser using `casparser` (handles CAMS, KFintech & NSDL PDFs + ISIN->AMFI lookup),
    falling back to pypdf layout extraction if needed.
    """
    try:
        cas_obj = casparser.read_cas_pdf(io.BytesIO(pdf_bytes), password=password or "", output="dict")
        cas_dict = cas_obj.model_dump(mode="json") if hasattr(cas_obj, "model_dump") else cas_obj
        return _extract_rows_from_cas_json(cas_dict)
    except IncorrectPasswordError as exc:
        if not password:
            raise ValueError("CAS PDF is password-protected; please provide the statement password.") from exc
        raise ValueError("Invalid password for CAS PDF.") from exc
    except CASParseError:
        text = extract_text_from_cas_pdf(pdf_bytes, password=password)
        rows = parse_cas_pdf_text(text)
        return rows, [], []


ProgressCallback = Callable[[str, int, int, int, str], Awaitable[None] | None]


async def _report_progress(
    cb: ProgressCallback | None,
    stage: str,
    percent: int,
    processed: int,
    total: int,
    message: str,
) -> None:
    if cb is None:
        return
    res = cb(stage, percent, processed, total, message)
    if inspect.isawaitable(res):
        await res


async def import_cas_payload(
    db: AsyncSession,
    raw_content: str | bytes,
    filename: str,
    fallback_holder_id: int | None = None,
    pdf_password: str | None = None,
    progress_cb: ProgressCallback | None = None,
    user_id: int = 1,
) -> dict[str, Any]:
    await _report_progress(progress_cb, "PARSING", 5, 0, 0, "Reading CAS statement and loading transaction rules...")
    await ensure_default_cas_rules(db)
    rules = (await db.execute(select(CasTypeRule).where(CasTypeRule.is_active.is_(True)))).scalars().all()
    rule_map = {r.cas_type.upper(): r for r in rules}

    valuations: list[tuple[str, date, Decimal]] = []
    warnings: list[str] = []

    if filename.lower().endswith(".pdf"):
        pdf_bytes = raw_content if isinstance(raw_content, bytes) else raw_content.encode("latin-1")
        parsed_rows, valuations, warnings = await asyncio.to_thread(parse_cas_pdf_bytes, pdf_bytes, pdf_password)
    else:
        text_content = raw_content.decode("utf-8-sig") if isinstance(raw_content, bytes) else raw_content
        if filename.lower().endswith(".json") or text_content.lstrip().startswith("{"):
            parsed_rows, valuations, warnings = await asyncio.to_thread(
                _extract_rows_from_cas_json, json.loads(text_content)
            )
        else:
            parsed_rows = await asyncio.to_thread(_extract_rows_from_cas_csv, text_content)

    total_rows = len(parsed_rows)
    await _report_progress(
        progress_cb,
        "IMPORTING",
        30,
        0,
        total_rows,
        f"Parsed {total_rows:,} statement rows. Checking duplicates & ledger...",
    )

    all_holders = (
        await db.execute(select(Holder).where(Holder.user_id == user_id).order_by(Holder.id))
    ).scalars().all()
    scoped_holder_ids = [h.id for h in all_holders] or [-1]
    holders_by_pan = {h.pan.strip().upper(): h for h in all_holders}
    assets_by_code = {
        a.symbol_or_amfi_code: a
        for a in (await db.execute(select(Asset).where(Asset.asset_class == "MF"))).scalars().all()
    }
    assets_by_isin = {a.isin: a for a in assets_by_code.values() if a.isin}

    # Preload existing transaction counts in 1 query for O(1) deduplication across 10k+ CAS rows.
    # Using Counter ensures identical same-day transactions within the SAME file are all kept,
    # while re-importing an overlapping CAS file deduplicates previously imported occurrences.
    existing_tx_rows = (
        await db.execute(
            select(
                Transaction.holder_id,
                Transaction.asset_id,
                Transaction.folio_or_ref,
                Transaction.date,
                Transaction.type,
                Transaction.units,
                Transaction.amount,
                Transaction.id,
                Transaction.charges,
            )
            .where(Transaction.holder_id.in_(scoped_holder_ids))
            .order_by(Transaction.date, Transaction.id)
        )
    ).all()
    db_tx_counts: Counter[tuple] = Counter()
    db_tx_id_queues: dict[tuple, list[tuple[int, Decimal]]] = defaultdict(list)
    for r in existing_tx_rows:
        k = (
            r[0],
            r[1],
            r[2],
            r[3],
            r[4],
            Decimal(str(r[5])).quantize(Decimal("0.000001")),
            Decimal(str(r[6])).quantize(Decimal("0.000001")),
        )
        db_tx_counts[k] += 1
        db_tx_id_queues[k].append((int(r[7]), Decimal(str(r[8]))))
    seen_in_import: Counter[tuple] = Counter()

    imported = 0
    skipped_duplicates = 0
    skipped_ignored = 0
    skipped_no_holder = 0
    created_holders: list[str] = []
    created_assets: list[str] = []
    earliest_imported_date: date | None = None
    tx_nav_points: dict[tuple[int, date], Decimal] = {}
    last_inflow_by_bucket: dict[tuple[int, int, str, date], Transaction | tuple[int, Decimal]] = {}
    stamp_charge_updates: dict[int, Decimal] = {}

    for idx, row in enumerate(parsed_rows, start=1):
        if progress_cb is not None and (idx % 250 == 0 or idx == total_rows):
            pct = 30 + int((idx / max(total_rows, 1)) * 40)
            await _report_progress(
                progress_cb,
                "IMPORTING",
                pct,
                idx,
                total_rows,
                f"Processing row {idx:,} of {total_rows:,} ({imported:,} new, {skipped_duplicates:,} duplicates)...",
            )
            await asyncio.sleep(0)
        dt = _parse_date(row.get("date"))
        if dt is None:
            continue

        pan = (row.get("pan") or "").strip().upper()
        holder: Holder | None = None
        if pan and len(pan) == 10:
            cas_holder_name = _clean_holder_name(row.get("holder_name"))
            holder = holders_by_pan.get(pan)
            if not holder:
                holder = Holder(
                    user_id=user_id,
                    name=cas_holder_name or pan,
                    pan=pan,
                    default_tax_regime="NEW",
                    is_custom_name=False,
                )
                db.add(holder)
                await db.flush()
                holders_by_pan[pan] = holder
                created_holders.append(pan)
            elif (
                not holder.is_custom_name
                and cas_holder_name
                and cas_holder_name.upper() != pan
                and not cas_holder_name.startswith("Holder (")
                and (holder.name.strip().upper() == pan or holder.name.startswith("Holder ("))
            ):
                # Fill placeholder name when user pre-created PAN without a custom name
                holder.name = cas_holder_name
        elif fallback_holder_id is not None:
            cand = await db.get(Holder, fallback_holder_id)
            holder = cand if (cand and cand.user_id == user_id) else None
        elif len(all_holders) == 1:
            holder = all_holders[0]

        if not holder:
            skipped_no_holder += 1
            continue

        code = str(row.get("amfi_code") or "").strip()
        isin = row.get("isin")
        if not code:
            continue
        asset = assets_by_code.get(code) or (assets_by_isin.get(isin) if isin else None)
        if not asset:
            eq_pct, debt_pct, gold_pct = _infer_asset_split(
                row.get("scheme_name") or code,
                row.get("scheme_type"),
            )
            asset = Asset(
                asset_class="MF",
                symbol_or_amfi_code=code,
                isin=isin,
                name=row.get("scheme_name") or code,
                amc_or_issuer=row.get("amc") or None,
                equity_pct=eq_pct,
                debt_pct=debt_pct,
                gold_pct=gold_pct,
            )
            db.add(asset)
            await db.flush()
            assets_by_code[code] = asset
            if isin:
                assets_by_isin[isin] = asset
            created_assets.append(asset.name)
        elif code.isdigit() and not asset.symbol_or_amfi_code.isdigit():
            # Upgrade ISIN-keyed code to 6-digit AMFI code when resolved
            asset.symbol_or_amfi_code = code

        cas_type = str(row.get("cas_type") or "PURCHASE").strip().upper()
        rule = rule_map.get(cas_type)
        sign_rule = rule.sign_rule if rule else "KEEP_AS_IS"
        internal_type = rule.internal_type if rule else cas_type
        folio = str(row.get("folio") or "").strip()

        if internal_type == "IGNORE" or sign_rule == "CONSIDER_ZERO":
            # Fold CAS Stamp Duty (0.005%) into the matching purchase's `charges` so FIFO cost basis
            # includes stamp duty per Sec 48 / CAMS official reporting, while keeping row skipped.
            if "STAMP" in cas_type and internal_type == "STAMP_DUTY":
                stamp_amt = abs(_parse_dec(row.get("amount")))
                if stamp_amt > 0:
                    target = last_inflow_by_bucket.get((holder.id, asset.id, folio, dt))
                    if isinstance(target, Transaction):
                        target.charges = Decimal(str(target.charges)) + stamp_amt
                    elif isinstance(target, tuple):
                        tx_id, cur_charges = target
                        if cur_charges == Decimal("0"):
                            stamp_charge_updates[tx_id] = stamp_charge_updates.get(tx_id, Decimal("0")) + stamp_amt
                            if earliest_imported_date is None or dt < earliest_imported_date:
                                earliest_imported_date = dt
            skipped_ignored += 1
            continue

        raw_units = _parse_dec(row.get("units"))
        raw_nav = _parse_dec(row.get("nav"))
        raw_amount = _parse_dec(row.get("amount"))
        charges = _parse_dec(row.get("charges"))

        if raw_nav > 0 and internal_type not in {"STAMP_DUTY", "STT", "SPLIT", "BONUS", "IGNORE"}:
            tx_nav_points[(asset.id, dt)] = raw_nav

        units, amount = apply_cas_sign_rule(raw_units, raw_amount, sign_rule)
        eff_amount = resolve_effective_amount(internal_type, units, raw_nav, amount)

        tx_key = (
            holder.id,
            asset.id,
            folio,
            dt,
            internal_type,
            units.quantize(Decimal("0.000001")),
            eff_amount.quantize(Decimal("0.000001")),
        )
        seen_in_import[tx_key] += 1
        occ_idx = seen_in_import[tx_key] - 1
        if occ_idx < db_tx_counts[tx_key]:
            if internal_type in {"BUY", "SIP", "SWITCH_IN", "STP_IN", "DIVIDEND_REINVEST"}:
                q_list = db_tx_id_queues.get(tx_key) or []
                if occ_idx < len(q_list):
                    last_inflow_by_bucket[(holder.id, asset.id, folio, dt)] = q_list[occ_idx]
            skipped_duplicates += 1
            continue

        new_tx = Transaction(
            holder_id=holder.id,
            asset_id=asset.id,
            folio_or_ref=folio,
            date=dt,
            type=internal_type,
            units=units,
            nav_or_price=raw_nav,
            amount=eff_amount,
            charges=charges,
            nominee_name=row.get("nominee"),
            notes=row.get("notes"),
            source="CAS_IMPORT",
        )
        db.add(new_tx)
        if internal_type in {"BUY", "SIP", "SWITCH_IN", "STP_IN", "DIVIDEND_REINVEST"}:
            last_inflow_by_bucket[(holder.id, asset.id, folio, dt)] = new_tx
        imported += 1
        if earliest_imported_date is None or dt < earliest_imported_date:
            earliest_imported_date = dt

    for tx_id, ch_amt in stamp_charge_updates.items():
        await db.execute(update(Transaction).where(Transaction.id == tx_id).values(charges=ch_amt))

    await _report_progress(
        progress_cb,
        "SAVING",
        75,
        total_rows,
        total_rows,
        f"Saving {imported:,} new transactions and closing NAV valuations...",
    )

    # Store valuation NAVs printed in CAS so holdings value immediately
    valuation_keys: dict[tuple[int, date], Decimal] = {}
    for code, val_dt, val_nav in valuations:
        asset = assets_by_code.get(code)
        if asset:
            valuation_keys[(asset.id, val_dt)] = val_nav

    all_px_asset_ids = {aid for aid, _ in tx_nav_points} | {aid for aid, _ in valuation_keys}
    existing_px_map: dict[tuple[int, date], tuple[int, Decimal, str]] = {}
    if all_px_asset_ids:
        existing_px_rows = (
            await db.execute(
                select(PriceHistory.id, PriceHistory.asset_id, PriceHistory.date, PriceHistory.price, PriceHistory.source).where(
                    PriceHistory.asset_id.in_(list(all_px_asset_ids))
                )
            )
        ).all()
        for pid, aid, pdt, pval, psrc in existing_px_rows:
            existing_px_map[(aid, pdt)] = (pid, Decimal(str(pval)), psrc)

    to_insert_px: list[dict[str, Any]] = []
    # Seed transaction-date NAVs only where no PriceHistory point exists yet so historical
    # Net Worth timelines render immediately upon CAS import even before mfapi sync runs.
    for (aid, pdt), nav_val in tx_nav_points.items():
        if (aid, pdt) not in existing_px_map and (aid, pdt) not in valuation_keys:
            to_insert_px.append({
                "asset_id": aid,
                "date": pdt,
                "price": nav_val,
                "source": "CAS_TX_NAV",
            })

    for (aid, val_dt), val_nav in valuation_keys.items():
        if (aid, val_dt) in existing_px_map:
            pid, old_val, _ = existing_px_map[(aid, val_dt)]
            if old_val != val_nav:
                row_obj = await db.get(PriceHistory, pid)
                if row_obj:
                    row_obj.price = val_nav
        else:
            to_insert_px.append({
                "asset_id": aid,
                "date": val_dt,
                "price": val_nav,
                "source": "CAS_VALUATION",
            })

    for i in range(0, len(to_insert_px), 1000):
        await db.execute(insert(PriceHistory), to_insert_px[i : i + 1000])

    if skipped_no_holder > 0:
        warnings.append(
            f"{skipped_no_holder} rows had no PAN in the statement. Select a PAN holder in the top filter bar and re-upload."
        )

    invalidated_from = earliest_imported_date
    if to_insert_px:
        min_px_dt = min(p["date"] for p in to_insert_px)
        invalidated_from = min(invalidated_from, min_px_dt) if invalidated_from else min_px_dt

    if invalidated_from is not None:
        await db.execute(
            delete(DailyValuationCache).where(DailyValuationCache.date >= invalidated_from)
        )
    await db.commit()
    return {
        "rows_parsed": len(parsed_rows),
        "transactions_imported": imported,
        "skipped_duplicates": skipped_duplicates,
        "skipped_ignored": skipped_ignored,
        "skipped_no_holder": skipped_no_holder,
        "created_holders": created_holders,
        "created_assets": created_assets,
        "warnings": warnings,
    }
