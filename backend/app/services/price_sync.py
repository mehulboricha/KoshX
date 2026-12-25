from __future__ import annotations

import asyncio
import csv
import inspect
import io
import logging
import re
from collections.abc import Awaitable, Callable
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any

import httpx
from bs4 import BeautifulSoup
from sqlalchemy import delete, desc, func, insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.engine.pricing import PriceSeries
from app.engine.tax_rules import IST
from app.models import Asset, DailyValuationCache, PriceHistory, SyncLog, Transaction
from app.services.asset_classification import sync_mf_asset_allocations
from app.services.connectivity import (
    is_network_error,
    is_wan_circuit_open,
    mark_wan_online,
    trip_wan_circuit,
)
from app.services.defaults import ensure_default_benchmarks

logger = logging.getLogger(__name__)

MFAPI_URL = "https://api.mfapi.in/mf/{code}"
MFAPI_SEARCH_URL = "https://api.mfapi.in/mf/search"
AMFI_NAV_URL = "https://www.amfiindia.com/spages/NAVAll.txt"
YAHOO_CHART_URL = "https://query1.finance.yahoo.com/v8/finance/chart/{symbol}"
IBJA_URL = "https://www.ibjarates.com/"
NPS_NAV_URL = "https://npsnav.in/api/historical/{code}"
NPS_DETAILED_URL = "https://npsnav.in/api/detailed/{code}"

HEADERS = {
    "User-Agent": "Mozilla/5.0 (compatible; KoshX/0.1; +https://localhost)",
    "Accept": "application/json,text/plain,text/html,*/*",
}


def _parse_decimal(raw: Any) -> Decimal | None:
    if raw is None:
        return None
    s = re.sub(r"[₹,\s]", "", str(raw).strip())
    if not s or s.upper() in {"N.A.", "NA", "-", "NULL", "NONE"}:
        return None
    try:
        val = Decimal(s)
        return val if val > 0 else None
    except InvalidOperation:
        return None


def _parse_flexible_date(raw: str) -> date | None:
    s = raw.strip()
    for fmt in ("%Y-%m-%d", "%d-%m-%Y", "%d-%b-%Y", "%d/%m/%Y", "%d-%B-%Y"):
        try:
            return datetime.strptime(s, fmt).date()
        except ValueError:
            continue
    return None


def parse_mfapi_response(data: dict[str, Any]) -> list[tuple[date, Decimal]]:
    rows = data.get("data") or []
    points: list[tuple[date, Decimal]] = []
    for row in rows:
        d_raw = row.get("date")
        nav_raw = row.get("nav")
        if not d_raw:
            continue
        d = _parse_flexible_date(str(d_raw))
        nav = _parse_decimal(nav_raw)
        if d and nav is not None:
            points.append((d, nav))
    return points


def parse_amfi_nav_txt(
    text: str,
    target_codes: set[str] | None = None,
) -> dict[str, tuple[date, Decimal]]:
    results: dict[str, tuple[date, Decimal]] = {}
    for line in text.splitlines():
        if ";" not in line:
            continue
        parts = line.split(";")
        if len(parts) < 6:
            continue
        code = parts[0].strip()
        if not code.isdigit():
            continue
        if target_codes is not None and code not in target_codes:
            continue
        # Supports both legacy 6-column AMFI format and 8-column Plan/Option format
        nav = _parse_decimal(parts[-2])
        dt = _parse_flexible_date(parts[-1])
        if nav is not None and dt is not None:
            results[code] = (dt, nav)
    return results


def parse_yahoo_chart_json(data: dict[str, Any]) -> list[tuple[date, Decimal]]:
    chart = data.get("chart") or {}
    results = chart.get("result") or []
    if not results:
        return []
    first = results[0]
    timestamps = first.get("timestamp") or []
    indicators = first.get("indicators") or {}
    closes = None
    adj_list = indicators.get("adjclose") or []
    if adj_list and adj_list[0].get("adjclose"):
        closes = adj_list[0]["adjclose"]
    else:
        quote_list = indicators.get("quote") or []
        if quote_list and quote_list[0].get("close"):
            closes = quote_list[0]["close"]
    if not closes:
        return []

    by_date: dict[date, Decimal] = {}
    for ts, close_val in zip(timestamps, closes, strict=False):
        if ts is None or close_val is None:
            continue
        price = _parse_decimal(close_val)
        if price is None:
            continue
        dt = datetime.fromtimestamp(int(ts), tz=UTC).astimezone(IST).date()
        by_date[dt] = price.quantize(Decimal("0.0001"))
    return sorted(by_date.items(), key=lambda x: x[0])


def normalize_ibja_per_gram(raw_val: Decimal, force_per_10g: bool | None = None) -> Decimal:
    """
    IBJA typically quotes 999 gold per 10 grams (e.g. ₹78,540).
    Convert to per-gram price (₹7,854.00) when quoted per 10g.
    """
    if force_per_10g is True or (force_per_10g is None and raw_val > Decimal("20000")):
        return (raw_val / Decimal("10")).quantize(Decimal("0.01"))
    return raw_val.quantize(Decimal("0.01"))


def parse_ibja_html(html: str) -> Decimal | None:
    soup = BeautifulSoup(html, "html.parser")
    span = soup.find("span", id="GoldRatesCompare999")
    if not span:
        return None
    val = _parse_decimal(span.get_text(strip=True))
    if val is None:
        return None
    return normalize_ibja_per_gram(val)


def parse_ibja_csv(csv_text: str, is_per_10g: bool | None = None) -> list[tuple[date, Decimal]]:
    reader = csv.DictReader(io.StringIO(csv_text.strip()))
    points: list[tuple[date, Decimal]] = []
    for row in reader:
        normalized_row = {k.strip().lower(): (v or "").strip() for k, v in row.items() if k}
        d_raw = (
            normalized_row.get("date")
            or normalized_row.get("price_date")
            or normalized_row.get("as_of_date")
        )
        p_raw = (
            normalized_row.get("price")
            or normalized_row.get("rate_999")
            or normalized_row.get("gold_999")
            or normalized_row.get("nav")
        )
        if not d_raw or not p_raw:
            continue
        dt = _parse_flexible_date(d_raw)
        val = _parse_decimal(p_raw)
        if dt and val is not None:
            points.append((dt, normalize_ibja_per_gram(val, force_per_10g=is_per_10g)))
    return points


def parse_nps_nav_response(data: Any) -> list[tuple[date, Decimal]]:
    if isinstance(data, dict) and "data" not in data and ("NAV" in data or "nav" in data):
        d_raw = data.get("Last Updated") or data.get("date") or data.get("nav_date")
        p_raw = data.get("NAV") or data.get("nav") or data.get("value")
        if d_raw and p_raw is not None:
            dt = _parse_flexible_date(str(d_raw))
            val = _parse_decimal(p_raw)
            if dt and val is not None:
                return [(dt, val)]
        return []
    rows = data.get("data", []) if isinstance(data, dict) else (data if isinstance(data, list) else [])
    points: list[tuple[date, Decimal]] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        d_raw = row.get("date") or row.get("nav_date")
        p_raw = row.get("nav") or row.get("value")
        if not d_raw:
            continue
        dt = _parse_flexible_date(str(d_raw))
        val = _parse_decimal(p_raw)
        if dt and val is not None:
            points.append((dt, val))
    return points


TROY_OUNCE_GRAMS = Decimal("31.1034768")


def _india_gold_duty_multiplier(d: date) -> Decimal:
    """Approximate Indian customs duty embedded in domestic IBJA spot bullion (excl. GST)."""
    if d < date(2013, 8, 13):
        return Decimal("1.08")
    if d < date(2019, 7, 5):
        return Decimal("1.10")
    if d < date(2021, 2, 1):
        return Decimal("1.125")
    if d < date(2022, 7, 1):
        return Decimal("1.1075")
    if d < date(2024, 7, 23):
        return Decimal("1.15")
    return Decimal("1.06")


def build_historical_indian_gold_series(
    gc_pts: list[tuple[date, Decimal]],
    inr_pts: list[tuple[date, Decimal]],
    anchor_ibja: Decimal | None = None,
) -> list[tuple[date, Decimal]]:
    """
    Construct a historical daily 24K (999) Indian Gold INR/gram price series
    from Yahoo COMEX Gold Futures (GC=F, USD/oz) and USD/INR (INR=X),
    adjusted for India's historical import customs duty regime and calibrated
    tightly (+/- 5%) to live IBJA spot when available.
    """
    if not gc_pts or not inr_pts:
        return []
    fx_series = PriceSeries(sorted(inr_pts, key=lambda x: x[0]), assume_sorted=True)

    raw_series: list[tuple[date, Decimal]] = []
    for dt, usd_oz in sorted(gc_pts, key=lambda x: x[0]):
        fx_pt = fx_series.get_price_locf(dt)
        if not fx_pt or fx_pt.price <= 0 or usd_oz <= 0:
            continue
        landed = ((usd_oz * fx_pt.price) / TROY_OUNCE_GRAMS) * _india_gold_duty_multiplier(dt)
        raw_series.append((dt, landed))

    if not raw_series:
        return []

    cal_factor = Decimal("1")
    if anchor_ibja is not None and anchor_ibja > 0 and raw_series[-1][1] > 0:
        ratio = anchor_ibja / raw_series[-1][1]
        # Bound basis calibration tightly so temporary intraday spreads don't skew history
        cal_factor = min(Decimal("1.05"), max(Decimal("0.95"), ratio))

    return [
        (dt, (val * cal_factor).quantize(Decimal("0.01")))
        for dt, val in raw_series
    ]


async def _invalidate_dependent_gold_cache(db: AsyncSession, from_date: date) -> None:
    from app.services.response_cache import invalidate_response_cache

    gold_ids = (
        await db.execute(select(Asset.id).where(Asset.asset_class.in_(["SGB", "PHYSICAL_GOLD"])))
    ).scalars().all()
    if gold_ids:
        await db.execute(
            delete(DailyValuationCache).where(
                DailyValuationCache.asset_id.in_(list(gold_ids)),
                DailyValuationCache.date >= from_date,
            )
        )
    await invalidate_response_cache(db, global_scope=True, commit=False)


async def upsert_price_points(
    db: AsyncSession,
    asset_id: int,
    points: list[tuple[date, Decimal]],
    source: str,
    preserve_sources: set[str] | None = None,
) -> int:
    if not points:
        return 0
    deduped = {d: p for d, p in points}
    existing_rows = (
        await db.execute(
            select(PriceHistory.id, PriceHistory.date, PriceHistory.price, PriceHistory.source).where(
                PriceHistory.asset_id == asset_id
            )
        )
    ).all()
    existing_by_date: dict[date, tuple[int, Decimal, str]] = {
        r[1]: (r[0], Decimal(str(r[2])), str(r[3])) for r in existing_rows
    }

    to_insert: list[dict[str, Any]] = []
    to_update: list[tuple[int, Decimal]] = []
    earliest_changed_dt: date | None = None
    removed_demo = 0
    if source != "DEMO":
        demo_dates = [dt for dt, (_id, _p, src) in existing_by_date.items() if src == "DEMO" and dt not in deduped]
        if demo_dates:
            res_del = await db.execute(
                delete(PriceHistory).where(
                    PriceHistory.asset_id == asset_id,
                    PriceHistory.source == "DEMO",
                    PriceHistory.date.in_(demo_dates),
                )
            )
            removed_demo = int(res_del.rowcount or 0)
            min_demo_dt = min(demo_dates)
            if earliest_changed_dt is None or min_demo_dt < earliest_changed_dt:
                earliest_changed_dt = min_demo_dt

    for dt, price in deduped.items():
        if dt in existing_by_date:
            row_id, old_price, old_source = existing_by_date[dt]
            if preserve_sources and old_source in preserve_sources:
                continue
            if old_price != price or (source != "DEMO" and old_source == "DEMO"):
                to_update.append((row_id, price))
                if earliest_changed_dt is None or dt < earliest_changed_dt:
                    earliest_changed_dt = dt
        else:
            to_insert.append({
                "asset_id": asset_id,
                "date": dt,
                "price": price,
                "source": source,
            })
            if earliest_changed_dt is None or dt < earliest_changed_dt:
                earliest_changed_dt = dt

    # Bulk SQL inserts in chunks of 1,000 avoid creating thousands of ORM instances
    # per fund when backfilling multi-decade daily NAV histories.
    for i in range(0, len(to_insert), 1000):
        await db.execute(insert(PriceHistory), to_insert[i : i + 1000])

    for row_id, price in to_update:
        await db.execute(
            update(PriceHistory)
            .where(PriceHistory.id == row_id)
            .values(price=price, source=source)
        )

    changed = len(to_insert) + len(to_update)
    if (changed > 0 or removed_demo > 0) and earliest_changed_dt is not None:
        from app.services.response_cache import invalidate_response_cache

        await db.execute(
            delete(DailyValuationCache).where(
                DailyValuationCache.asset_id == asset_id,
                DailyValuationCache.date >= earliest_changed_dt,
            )
        )
        await invalidate_response_cache(db, global_scope=True, commit=False)
    await db.flush()
    return changed


SyncProgressCallback = Callable[[str, int, int, int, str], Awaitable[None] | None]


async def _emit_sync(
    cb: SyncProgressCallback | None,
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


_IDCW_RE = re.compile(r"\b(idcw|dividend)\b", re.IGNORECASE)
_GROWTH_STOP_WORDS = {
    "fund",
    "plan",
    "option",
    "direct",
    "regular",
    "dir",
    "reg",
    "growth",
    "gr",
    "idcw",
    "dividend",
    "div",
    "payout",
    "reinvestment",
    "reinvest",
    "reinv",
    "monthly",
    "quarterly",
    "annual",
    "yearly",
    "half",
    "weekly",
    "daily",
    "bonus",
    "erstwhile",
    "formerly",
}


def is_idcw_scheme_name(name: str) -> bool:
    s = (name or "").strip()
    if not s:
        return False
    return bool(_IDCW_RE.search(s)) and "growth" not in s.lower()


def _extract_mf_base_query(name: str) -> str:
    cleaned = re.split(
        r"\s*(?:-|–|\()\s*(?:direct|regular|idcw|dividend|monthly|quarterly|payout|reinvest)",
        name,
        maxsplit=1,
        flags=re.IGNORECASE,
    )[0]
    cleaned = re.sub(
        r"\b(idcw|dividend|payout|reinvestment|direct|regular|plan|option)\b",
        " ",
        cleaned,
        flags=re.IGNORECASE,
    )
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" -()")
    return cleaned or name.strip()


def score_growth_candidate(source_name: str, candidate_name: str) -> int:
    src_up = source_name.upper()
    cand_up = candidate_name.upper()
    if (
        "GROWTH" not in cand_up
        or _IDCW_RE.search(candidate_name)
        or "BONUS" in cand_up
        or "PAYOUT" in cand_up
    ):
        return -1000
    src_direct = "DIRECT" in src_up
    src_regular = "REGULAR" in src_up
    cand_direct = "DIRECT" in cand_up
    cand_regular = "REGULAR" in cand_up
    score = 0
    if src_direct:
        if cand_direct:
            score += 50
        elif cand_regular:
            return -500
    elif src_regular:
        if cand_regular:
            score += 50
        elif cand_direct:
            return -500

    src_tokens = {t for t in re.findall(r"[a-z0-9]+", source_name.lower()) if t not in _GROWTH_STOP_WORDS}
    cand_tokens = {t for t in re.findall(r"[a-z0-9]+", candidate_name.lower()) if t not in _GROWTH_STOP_WORDS}
    if not src_tokens or not cand_tokens:
        return -500
    overlap = len(src_tokens & cand_tokens)
    union = len(src_tokens | cand_tokens)
    if overlap == 0 or (overlap / max(len(src_tokens), len(cand_tokens))) < 0.70:
        return -200
    score += int((overlap / max(union, 1)) * 100)
    return score


async def ensure_idcw_growth_counterpart_prices(
    db: AsyncSession,
    asset: Asset,
    client: httpx.AsyncClient | None = None,
) -> tuple[dict[str, str] | None, PriceSeries | None]:
    """
    For IDCW mutual funds, resolve and cache the AMFI Growth (Non-IDCW) counterpart
    plan so NAV vs. Benchmark comparisons reflect true total performance.
    """
    if asset.asset_class != "MF" or not is_idcw_scheme_name(asset.name):
        return None, None

    meta = dict(asset.metadata_json or {})
    g_code = str(meta.get("growth_amfi_code") or "").strip()
    g_name = str(meta.get("growth_scheme_name") or "").strip()

    own_client = client is None
    http_client = client or httpx.AsyncClient(headers=HEADERS, follow_redirects=True)
    try:
        if not g_code:
            canonical_name = asset.name
            if asset.symbol_or_amfi_code.isdigit():
                try:
                    info_resp = await http_client.get(MFAPI_URL.format(code=asset.symbol_or_amfi_code), timeout=4.0)
                    if info_resp.status_code == 200:
                        m = info_resp.json().get("meta") or {}
                        if isinstance(m, dict) and m.get("scheme_name"):
                            canonical_name = str(m["scheme_name"])
                except Exception:
                    pass

            query = _extract_mf_base_query(canonical_name)
            candidates: list[dict[str, Any]] = []
            for q in [query, " ".join(query.split()[:4])]:
                if len(q.strip()) < 3:
                    continue
                try:
                    s_resp = await http_client.get(MFAPI_SEARCH_URL, params={"q": q}, timeout=4.0)
                    if s_resp.status_code == 200 and isinstance(s_resp.json(), list):
                        candidates = s_resp.json()
                        if candidates:
                            break
                except Exception:
                    continue

            best_score = 0
            for c in candidates:
                c_code = str(c.get("schemeCode") or "").strip()
                c_name = str(c.get("schemeName") or "").strip()
                if not c_code or not c_name or c_code == asset.symbol_or_amfi_code:
                    continue
                sc = score_growth_candidate(canonical_name, c_name)
                if sc > best_score:
                    best_score = sc
                    g_code = c_code
                    g_name = c_name

            if g_code:
                asset.metadata_json = {
                    **meta,
                    "growth_amfi_code": g_code,
                    "growth_scheme_name": g_name,
                }
                await db.flush()

        if not g_code:
            return None, None

        bench_symbol = f"MF_GROWTH:{g_code}"
        bench_asset = (
            await db.execute(
                select(Asset).where(
                    Asset.asset_class == "BENCHMARK",
                    Asset.symbol_or_amfi_code == bench_symbol,
                )
            )
        ).scalar_one_or_none()
        if not bench_asset:
            bench_asset = Asset(
                asset_class="BENCHMARK",
                symbol_or_amfi_code=bench_symbol,
                name=g_name or f"Growth Variant ({g_code})",
                amc_or_issuer=asset.amc_or_issuer,
                equity_pct=asset.equity_pct,
                debt_pct=asset.debt_pct,
                gold_pct=asset.gold_pct,
            )
            db.add(bench_asset)
            await db.flush()

        price_rows = (
            await db.execute(
                select(PriceHistory.date, PriceHistory.price)
                .where(PriceHistory.asset_id == bench_asset.id)
                .order_by(PriceHistory.date)
            )
        ).all()

        needs_fetch = len(price_rows) < 2
        if price_rows:
            latest_dt = price_rows[-1][0]
            if (datetime.now(IST).date() - latest_dt).days > 4:
                needs_fetch = True

        if needs_fetch:
            try:
                g_resp = await http_client.get(MFAPI_URL.format(code=g_code), timeout=5.0)
                if g_resp.status_code == 200:
                    pts = parse_mfapi_response(g_resp.json())
                    if pts:
                        await upsert_price_points(db, bench_asset.id, pts, "MFAPI")
                        await db.commit()
                        price_rows = (
                            await db.execute(
                                select(PriceHistory.date, PriceHistory.price)
                                .where(PriceHistory.asset_id == bench_asset.id)
                                .order_by(PriceHistory.date)
                            )
                        ).all()
            except Exception:
                pass
        elif g_code and asset.metadata_json != meta:
            await db.commit()

        if not price_rows:
            return None, None
        series = PriceSeries([(r[0], Decimal(str(r[1]))) for r in price_rows], assume_sorted=True)
        return {
            "amfi_code": g_code,
            "name": g_name or bench_asset.name,
            "source": "AMFI_GROWTH",
        }, series
    finally:
        if own_client:
            await http_client.aclose()


async def sync_mf_assets(
    db: AsyncSession,
    client: httpx.AsyncClient,
    progress_cb: SyncProgressCallback | None = None,
) -> tuple[int, int, list[str]]:
    mfs = (await db.execute(select(Asset).where(Asset.asset_class == "MF"))).scalars().all()
    if not mfs:
        return 0, 0, []

    assets_updated = 0
    prices_inserted = 0
    errors: list[str] = []
    total_mfs = len(mfs)

    mf_ids = [a.id for a in mfs]
    count_rows = (
        await db.execute(
            select(PriceHistory.asset_id, func.count(PriceHistory.id))
            .where(
                PriceHistory.asset_id.in_(mf_ids),
                PriceHistory.source.in_(["MFAPI", "AMFI", "MANUAL"]),
            )
            .group_by(PriceHistory.asset_id)
        )
    ).all()
    counts_by_asset = {aid: cnt for aid, cnt in count_rows}

    backfill_targets = [
        asset
        for asset in mfs
        if counts_by_asset.get(asset.id, 0) < 30 and asset.symbol_or_amfi_code.isdigit()
    ]

    # Step 1: Fetch mfapi.in concurrently in small batches, then commit per batch
    # so SQLite WAL write locks stay brief and never stall Dashboard queries.
    batch_size = 6
    total_backfill = len(backfill_targets)
    for start in range(0, total_backfill, batch_size):
        batch = backfill_targets[start : start + batch_size]

        async def _fetch_one(amfi_code: str):
            resp = await client.get(MFAPI_URL.format(code=amfi_code), timeout=20.0)
            resp.raise_for_status()
            return resp.json()

        payloads = await asyncio.gather(
            *(_fetch_one(asset.symbol_or_amfi_code) for asset in batch),
            return_exceptions=True,
        )
        for offset, (asset, payload) in enumerate(zip(batch, payloads, strict=True), start=1):
            cur_idx = start + offset
            await _emit_sync(
                progress_cb,
                "AMFI_MF",
                5 + int((cur_idx / max(total_backfill, 1)) * 45),
                cur_idx,
                total_backfill,
                f"Backfilling NAV history ({cur_idx}/{total_backfill}): {asset.name[:42]}...",
            )
            if isinstance(payload, Exception):
                errors.append(f"MFAPI {asset.symbol_or_amfi_code}: {payload}")
                continue
            pts = parse_mfapi_response(payload)
            inserted = await upsert_price_points(db, asset.id, pts, "MFAPI")
            if inserted > 0:
                assets_updated += 1
                prices_inserted += inserted
        await db.commit()
        await asyncio.sleep(0)

    # Step 2: Daily AMFI NAVAll.txt sweep for all tracked AMFI codes (+ Growth counterparts for IDCW MFs)
    code_map = {a.symbol_or_amfi_code: a for a in mfs if a.symbol_or_amfi_code.isdigit()}
    growth_benchmarks = (
        await db.execute(
            select(Asset).where(
                Asset.asset_class == "BENCHMARK",
                Asset.symbol_or_amfi_code.like("MF_GROWTH:%"),
            )
        )
    ).scalars().all()
    for gb in growth_benchmarks:
        raw_code = gb.symbol_or_amfi_code.split(":", 1)[1].strip()
        if raw_code.isdigit() and raw_code not in code_map:
            code_map[raw_code] = gb
    if code_map:
        await _emit_sync(
            progress_cb,
            "AMFI_MF",
            55,
            total_mfs,
            total_mfs,
            f"Fetching latest daily AMFI NAVAll feed for {len(code_map)} schemes...",
        )
        try:
            resp = await client.get(AMFI_NAV_URL, timeout=25.0)
            resp.raise_for_status()
            parsed = parse_amfi_nav_txt(resp.text, set(code_map.keys()))
            for code, (dt, nav) in parsed.items():
                inserted = await upsert_price_points(db, code_map[code].id, [(dt, nav)], "AMFI")
                if inserted > 0:
                    assets_updated += 1
                    prices_inserted += inserted
            await db.commit()
        except Exception as exc:
            errors.append(f"AMFI NAVAll: {exc}")

    try:
        await sync_mf_asset_allocations(db, asset_ids=mf_ids)
    except Exception as exc:
        logger.warning("MF allocation sync failed: %s", exc)

    return assets_updated, prices_inserted, errors


_YAHOO_TARGET_FILTERS = (
    Asset.asset_class.in_(["GOLD_ETF", "EQUITY", "BENCHMARK"]),
    Asset.symbol_or_amfi_code != "IBJA_999",
    ~Asset.symbol_or_amfi_code.like("MF_GROWTH:%"),
)


async def sync_yahoo_assets(
    db: AsyncSession,
    client: httpx.AsyncClient,
    progress_cb: SyncProgressCallback | None = None,
) -> tuple[int, int, list[str]]:
    await ensure_default_benchmarks(db)
    targets = (await db.execute(select(Asset).where(*_YAHOO_TARGET_FILTERS))).scalars().all()
    if not targets:
        return 0, 0, []

    assets_updated = 0
    prices_inserted = 0
    errors: list[str] = []
    total = len(targets)
    now_ts = int(datetime.now(UTC).timestamp())
    for idx, asset in enumerate(targets, start=1):
        stat = (
            await db.execute(
                select(func.count(PriceHistory.id), func.min(PriceHistory.date)).where(
                    PriceHistory.asset_id == asset.id,
                    PriceHistory.source == "YAHOO",
                )
            )
        ).one()
        count, earliest_price_dt = int(stat[0] or 0), stat[1]
        earliest_tx_dt = (
            await db.execute(
                select(func.min(Transaction.date)).where(Transaction.asset_id == asset.id)
            )
        ).scalar_one_or_none()

        # Benchmarks fetch back to 2005 for full PME comparison; ETFs/Equities backfill back to
        # the earliest purchase date (at least 5y) when missing older history.
        needs_full = count < 30 or (
            earliest_tx_dt is not None
            and (earliest_price_dt is None or earliest_price_dt > earliest_tx_dt + timedelta(days=14))
        )
        if asset.asset_class == "BENCHMARK" and needs_full:
            chart_params: dict[str, str | int] = {"period1": 1104537600, "period2": now_ts, "interval": "1d"}
        elif needs_full and earliest_tx_dt is not None:
            anchor_dt = min(earliest_tx_dt - timedelta(days=30), datetime.now(UTC).date() - timedelta(days=365 * 5))
            p1_ts = int(datetime(anchor_dt.year, anchor_dt.month, anchor_dt.day, tzinfo=UTC).timestamp())
            chart_params = {"period1": p1_ts, "period2": now_ts, "interval": "1d"}
        elif needs_full:
            chart_params = {"range": "5y", "interval": "1d"}
        else:
            chart_params = {"range": "1mo", "interval": "1d"}
        await _emit_sync(
            progress_cb,
            "YAHOO",
            10 + int((idx / max(total, 1)) * 70),
            idx,
            total,
            f"Fetching Yahoo Finance ({idx}/{total}): {asset.symbol_or_amfi_code}...",
        )
        try:
            resp = await client.get(
                YAHOO_CHART_URL.format(symbol=asset.symbol_or_amfi_code),
                params=chart_params,
                timeout=20.0,
            )
            resp.raise_for_status()
            pts = parse_yahoo_chart_json(resp.json())
            inserted = await upsert_price_points(db, asset.id, pts, "YAHOO")
            if inserted > 0:
                assets_updated += 1
                prices_inserted += inserted
            await db.commit()
        except Exception as exc:
            errors.append(f"Yahoo {asset.symbol_or_amfi_code}: {exc}")
    return assets_updated, prices_inserted, errors


async def sync_ibja_gold(
    db: AsyncSession,
    client: httpx.AsyncClient,
    progress_cb: SyncProgressCallback | None = None,
) -> tuple[int, int, list[str]]:
    gold_assets = (
        await db.execute(select(Asset).where(Asset.asset_class.in_(["SGB", "PHYSICAL_GOLD"])))
    ).scalars().all()
    ibja_bench = (
        await db.execute(
            select(Asset).where(Asset.asset_class == "BENCHMARK", Asset.symbol_or_amfi_code == "IBJA_999")
        )
    ).scalar_one_or_none()
    if not ibja_bench:
        ibja_bench = Asset(
            asset_class="BENCHMARK",
            symbol_or_amfi_code="IBJA_999",
            name="IBJA 999 Pure Gold (per gram)",
            amc_or_issuer="IBJA",
            gold_pct=Decimal("100"),
        )
        db.add(ibja_bench)
        await db.flush()

    targets = [*gold_assets, ibja_bench]
    today = datetime.now(IST).date()
    assets_updated = 0
    prices_inserted = 0
    errors: list[str] = []

    await _emit_sync(progress_cb, "IBJA", 20, 0, max(len(targets), 1), "Fetching latest IBJA 999 gold benchmark...")
    live_rate: Decimal | None = None
    try:
        resp = await client.get(IBJA_URL, timeout=20.0)
        resp.raise_for_status()
        live_rate = parse_ibja_html(resp.text)
        if live_rate is None:
            errors.append("IBJA: Could not find #GoldRatesCompare999 span")
    except Exception as exc:
        errors.append(f"IBJA live scrape: {exc}")

    # Check if historical gold prices need backfilling (e.g. physical gold or SGB bought years ago like 2016)
    earliest_gold_tx = (
        await db.execute(
            select(func.min(Transaction.date))
            .join(Asset, Transaction.asset_id == Asset.id)
            .where(Asset.asset_class.in_(["SGB", "PHYSICAL_GOLD"]))
        )
    ).scalar_one_or_none()
    bench_stat = (
        await db.execute(
            select(func.count(PriceHistory.id), func.min(PriceHistory.date)).where(
                PriceHistory.asset_id == ibja_bench.id
            )
        )
    ).one()
    bench_count, bench_min_dt = int(bench_stat[0] or 0), bench_stat[1]

    default_hist_start = date(2010, 1, 1)
    needed_start = (
        min(earliest_gold_tx - timedelta(days=30), default_hist_start)
        if earliest_gold_tx is not None
        else date(2015, 1, 1)
    )
    needs_hist_backfill = (
        bench_count < 30
        or bench_min_dt is None
        or (earliest_gold_tx is not None and bench_min_dt > earliest_gold_tx + timedelta(days=14))
    )

    if needs_hist_backfill:
        await _emit_sync(
            progress_cb,
            "IBJA",
            55,
            0,
            max(len(targets), 1),
            f"Backfilling historical Indian gold prices from {needed_start.year} (GC=F & USD/INR)...",
        )
        try:
            p1 = int(datetime(needed_start.year, needed_start.month, needed_start.day, tzinfo=UTC).timestamp())
            p2 = int(datetime.now(UTC).timestamp())
            gc_resp, inr_resp = await asyncio.gather(
                client.get(YAHOO_CHART_URL.format(symbol="GC=F"), params={"period1": p1, "period2": p2, "interval": "1d"}, timeout=25.0),
                client.get(YAHOO_CHART_URL.format(symbol="INR=X"), params={"period1": p1, "period2": p2, "interval": "1d"}, timeout=25.0),
            )
            gc_resp.raise_for_status()
            inr_resp.raise_for_status()
            gc_pts = parse_yahoo_chart_json(gc_resp.json())
            inr_pts = parse_yahoo_chart_json(inr_resp.json())
            hist_pts = build_historical_indian_gold_series(gc_pts, inr_pts, anchor_ibja=live_rate)
            if hist_pts:
                inserted_hist = await upsert_price_points(
                    db,
                    ibja_bench.id,
                    hist_pts,
                    "IBJA_HIST_EST",
                    preserve_sources={"IBJA", "IBJA_CSV"},
                )
                if inserted_hist > 0:
                    assets_updated += 1
                    prices_inserted += inserted_hist
                    await _invalidate_dependent_gold_cache(db, hist_pts[0][0])
        except Exception as exc:
            logger.warning("Historical gold backfill failed: %s", exc)
            errors.append(f"Gold historical backfill: {exc}")

    if live_rate is not None:
        spot_updated_assets = 0
        for asset in targets:
            inserted = await upsert_price_points(db, asset.id, [(today, live_rate)], "IBJA")
            if inserted > 0:
                spot_updated_assets += 1
                prices_inserted += inserted
        if spot_updated_assets > 0:
            assets_updated = max(assets_updated, spot_updated_assets)
            await _invalidate_dependent_gold_cache(db, today)

    await db.commit()
    return assets_updated, prices_inserted, errors


async def sync_nps_assets(
    db: AsyncSession,
    client: httpx.AsyncClient,
    progress_cb: SyncProgressCallback | None = None,
) -> tuple[int, int, list[str]]:
    nps_assets = (await db.execute(select(Asset).where(Asset.asset_class == "NPS"))).scalars().all()
    if not nps_assets:
        return 0, 0, []

    assets_updated = 0
    prices_inserted = 0
    errors: list[str] = []
    total = len(nps_assets)
    for idx, asset in enumerate(nps_assets, start=1):
        await _emit_sync(
            progress_cb,
            "NPS",
            10 + int((idx / max(total, 1)) * 70),
            idx,
            total,
            f"Fetching NPS NAV ({idx}/{total}): {asset.symbol_or_amfi_code}...",
        )
        try:
            code = asset.symbol_or_amfi_code.strip()
            resp = await client.get(NPS_NAV_URL.format(code=code), timeout=20.0)
            pts: list[tuple[date, Decimal]] = []
            if resp.status_code == 200:
                pts = parse_nps_nav_response(resp.json())
            if not pts:
                det_resp = await client.get(NPS_DETAILED_URL.format(code=code), timeout=20.0)
                det_resp.raise_for_status()
                det_json = det_resp.json()
                pts = parse_nps_nav_response(det_json)
                if isinstance(det_json, dict) and det_json.get("Scheme Name") and (
                    not (asset.name or "").strip() or asset.name.strip() == code
                ):
                    asset.name = str(det_json["Scheme Name"]).strip()
            inserted = await upsert_price_points(db, asset.id, pts, "NPS")
            if inserted > 0:
                assets_updated += 1
                prices_inserted += inserted
            await db.commit()
        except Exception as exc:
            errors.append(f"NPS {asset.symbol_or_amfi_code}: {exc}")
    return assets_updated, prices_inserted, errors


async def _source_needs_backfill(db: AsyncSession, key: str) -> bool:
    """Return True if any asset in this source lacks baseline historical prices."""
    if key == "MF":
        mf_rows = (
            await db.execute(select(Asset.id, Asset.symbol_or_amfi_code).where(Asset.asset_class == "MF"))
        ).all()
        if not mf_rows:
            return False
        cnts = dict(
            (
                await db.execute(
                    select(PriceHistory.asset_id, func.count(PriceHistory.id))
                    .join(Asset, PriceHistory.asset_id == Asset.id)
                    .where(Asset.asset_class == "MF", PriceHistory.source.in_(["MFAPI", "AMFI", "MANUAL"]))
                    .group_by(PriceHistory.asset_id)
                )
            ).all()
        )
        return any(cnts.get(aid, 0) < 30 and str(code).isdigit() for aid, code in mf_rows)
    if key == "YAHOO":
        y_rows = (
            await db.execute(select(Asset.id).where(*_YAHOO_TARGET_FILTERS))
        ).scalars().all()
        if not y_rows:
            return False
        cnts = dict(
            (
                await db.execute(
                    select(PriceHistory.asset_id, func.count(PriceHistory.id))
                    .where(PriceHistory.asset_id.in_(list(y_rows)))
                    .group_by(PriceHistory.asset_id)
                )
            ).all()
        )
        return any(cnts.get(aid, 0) < 2 for aid in y_rows)
    return False


async def sync_all_sources(
    db: AsyncSession,
    sources: list[str] | None = None,
    client: httpx.AsyncClient | None = None,
    progress_cb: SyncProgressCallback | None = None,
    force: bool = False,
    cooldown_minutes: int | None = None,
) -> list[dict[str, Any]]:
    if sources is not None:
        selected = {s.upper() for s in sources}
    else:
        has_nps_assets = (
            await db.execute(select(Asset.id).where(Asset.asset_class == "NPS").limit(1))
        ).scalar_one_or_none() is not None
        selected = {"MF", "YAHOO", "IBJA"} | ({"NPS"} if has_nps_assets else set())
    own_client = client is None
    if own_client:
        client = httpx.AsyncClient(headers=HEADERS, follow_redirects=True)

    eff_cooldown = cooldown_minutes if cooldown_minutes is not None else settings.sync_cooldown_minutes
    now_utc = datetime.now(UTC)

    results: list[dict[str, Any]] = []
    if is_wan_circuit_open() and not force:
        for ls in [ls for ls, k, _fn in [
            ("AMFI_MF", "MF", sync_mf_assets),
            ("YAHOO", "YAHOO", sync_yahoo_assets),
            ("IBJA", "IBJA", sync_ibja_gold),
            ("NPS", "NPS", sync_nps_assets),
        ] if k in selected]:
            results.append({
                "source": ls,
                "status": "SKIPPED_OFFLINE",
                "assets_updated": 0,
                "prices_inserted": 0,
                "error_message": "WAN offline (using cached local prices)",
                "finished_at": now_utc.isoformat(),
            })
        if own_client:
            await client.aclose()
        return results

    try:
        runners = [
            ("AMFI_MF", "MF", sync_mf_assets),
            ("YAHOO", "YAHOO", sync_yahoo_assets),
            ("IBJA", "IBJA", sync_ibja_gold),
            ("NPS", "NPS", sync_nps_assets),
        ]
        active = [(ls, k, fn) for ls, k, fn in runners if k in selected]
        total_sources = max(len(active), 1)
        for s_idx, (log_source, key, fn) in enumerate(active, start=1):
            if not force and eff_cooldown > 0:
                last_log = (
                    await db.execute(
                        select(SyncLog)
                        .where(SyncLog.source == log_source, SyncLog.status == "SUCCESS")
                        .order_by(desc(SyncLog.id))
                        .limit(1)
                    )
                ).scalar_one_or_none()
                fin = (last_log.finished_at or last_log.started_at) if last_log else None
                if fin is not None:
                    if fin.tzinfo is None:
                        fin = fin.replace(tzinfo=UTC)
                    if (now_utc - fin) < timedelta(minutes=eff_cooldown) and not await _source_needs_backfill(db, key):
                        results.append({
                            "source": log_source,
                            "status": "SKIPPED_COOLDOWN",
                            "assets_updated": 0,
                            "prices_inserted": 0,
                            "error_message": None,
                            "finished_at": fin.isoformat(),
                        })
                        continue

            base_pct = int(((s_idx - 1) / total_sources) * 85) + 5
            await _emit_sync(
                progress_cb,
                log_source,
                base_pct,
                s_idx - 1,
                total_sources,
                f"Syncing {log_source}...",
            )
            started = datetime.now(UTC)
            try:
                updated, inserted, errs = await fn(db, client, progress_cb=progress_cb)
                if not errs or inserted > 0:
                    mark_wan_online()
            except Exception as exc:
                if is_network_error(exc):
                    trip_wan_circuit(exc)
                    updated, inserted, errs = 0, 0, ["WAN offline"]
                else:
                    raise
            finished = datetime.now(UTC)
            if errs and errs == ["WAN offline"]:
                status = "SKIPPED_OFFLINE"
            else:
                status = "SUCCESS" if not errs else ("PARTIAL" if inserted > 0 else "FAILED")
            err_msg = "; ".join(errs) if errs else None
            log = SyncLog(
                source=log_source,
                status=status,
                assets_updated=updated,
                prices_inserted=inserted,
                error_message=err_msg,
                started_at=started,
                finished_at=finished,
            )
            db.add(log)
            await db.commit()
            results.append({
                "source": log_source,
                "status": status,
                "assets_updated": updated,
                "prices_inserted": inserted,
                "error_message": err_msg,
                "finished_at": finished.isoformat(),
            })
    finally:
        if own_client:
            await client.aclose()

    return results
