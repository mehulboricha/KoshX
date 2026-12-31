from __future__ import annotations

import asyncio
import csv
import gc
import io
import json
import logging
import re
from collections import deque
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any

import httpx
from dateutil.relativedelta import relativedelta
from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer, load_only

from app.engine.mf_research import (
    _cagr_or_abs,
    _extract_idcw_events,
    analyze_scheme_quant,
    backtest_historical_investment,
    build_idcw_tri_series,
    compute_correlation_matrix,
    compute_idcw_analysis,
    compute_stock_overlap,
    summarize_holdings_analytics,
)
from app.engine.pricing import PriceSeries
from app.models import Asset, MfCatalog, MfWatchlist, PriceHistory, SyncLog, Transaction
from app.services.asset_classification import sync_mf_asset_allocations
from app.services.connectivity import is_network_error, is_wan_circuit_open, trip_wan_circuit
from app.services.cpu_pool import run_cpu_task
from app.services.portfolio import _load_price_series_map, compute_mf_holdings
from app.services.price_sync import (
    AMFI_NAV_URL,
    HEADERS,
    MFAPI_URL,
    _parse_decimal,
    _parse_flexible_date,
    parse_mfapi_response,
)

logger = logging.getLogger(__name__)

KUVERA_LIST_URL = "https://api.kuvera.in/mf/api/v4/fund_schemes/list.json"
CAPTNEMO_KUVERA_ISIN_URL = "https://mf.captnemo.in/kuvera/{isin}"
KUVERA_SCHEME_V5_URL = "https://api.kuvera.in/mf/api/v5/fund_schemes/{code}.json"

# Monthly (30-day) interval for Screener TER/Quant Score auto-enrichment to prevent API/CPU overload
QUANT_REFRESH_INTERVAL_DAYS = 30
ENRICH_RETRY_COOLDOWN_HOURS = 6
ENRICH_MAX_QUEUE_SIZE = 250

_enrich_deque: deque[str] = deque()
_enrich_queued_set: set[str] = set()
_enrich_active_set: set[str] = set()
_enrich_failed_until: dict[str, datetime] = {}
_enrich_worker_task: asyncio.Task[None] | None = None


def _sanitize_http_url(url: Any) -> str | None:
    if not isinstance(url, str):
        return None
    clean = url.strip()
    if clean.lower().startswith(("https://", "http://")):
        return clean
    return None


def _is_quant_fresh_ts(
    quant_score: float | None,
    ts_str: Any,
    ttl_days: int = QUANT_REFRESH_INTERVAL_DAYS,
) -> bool:
    if quant_score is None or not ts_str:
        return False
    try:
        dt = datetime.fromisoformat(str(ts_str))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=UTC)
        return (datetime.now(UTC) - dt) < timedelta(days=ttl_days)
    except Exception:
        return False


def _is_quant_fresh(row: MfCatalog, ttl_days: int = QUANT_REFRESH_INTERVAL_DAYS) -> bool:
    details = row.details_json or {}
    if _is_quant_fresh_ts(row.quant_score, details.get("quant_computed_at"), ttl_days=ttl_days):
        return True
    no_data_ts = details.get("quant_no_data_at")
    if no_data_ts:
        try:
            dt = datetime.fromisoformat(str(no_data_ts))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=UTC)
            if (datetime.now(UTC) - dt) < timedelta(days=ttl_days):
                return True
        except Exception:
            pass
    return False

_STOP_WORDS = frozenset({
    "FUND",
    "MUTUAL",
    "SCHEME",
    "PLAN",
    "OPTION",
    "DIRECT",
    "REGULAR",
    "GROWTH",
    "IDCW",
    "DIVIDEND",
    "PAYOUT",
    "REINVESTMENT",
    "REINVEST",
    "OF",
    "THE",
    "AND",
    "FOR",
    "IN",
    "INDIA",
})


def _norm_scheme_tokens(name: str) -> str:
    clean = (name or "").upper().replace("’", "").replace("'", "")
    clean = re.sub(r"[^A-Z0-9]+", " ", clean)
    clean = clean.replace("DIRECT PLAN", "").replace("REGULAR PLAN", "")
    tokens = [t for t in clean.split() if t and t not in _STOP_WORDS]
    return " ".join(tokens)


def _collapse_tokens(toks: str) -> str:
    return toks.replace(" ", "")


_SEBI_CATEGORY_ALIASES: dict[str, str] = {
    "childrens fund": "Children's Fund",
    "childrens' fund": "Children's Fund",
    "children's fund": "Children's Fund",
    "banking and psu debt fund": "Banking & PSU Fund",
    "banking and psu fund": "Banking & PSU Fund",
    "balanced advantage fund": "Balanced Advantage Fund",
    "dynamic asset allocation or balanced advantage": "Balanced Advantage Fund",
    "dynamic asset allocation or balanced advantage fund": "Balanced Advantage Fund",
    "elss": "ELSS (Tax Saver)",
    "elss - tax saver fund": "ELSS (Tax Saver)",
    "gilt": "Gilt Fund",
    "gilt fund": "Gilt Fund",
    "gilt fund with 10 year constant duration": "10Y Constant Maturity Gilt",
    "10-year constant maturity gilt fund": "10Y Constant Maturity Gilt",
    "short duration fund": "Short Duration Fund",
    "short term fund": "Short Duration Fund",
    "ultra short duration fund": "Ultra Short Duration Fund",
    "ultra short term fund": "Ultra Short Duration Fund",
    "ultra short to short term fund": "Ultra Short Duration Fund",
    "dynamic bond": "Dynamic Bond Fund",
    "dynamic bond fund": "Dynamic Bond Fund",
    "dynamic term fund": "Dynamic Bond Fund",
    "medium duration fund": "Medium Duration Fund",
    "medium term fund": "Medium Duration Fund",
    "long duration fund": "Long Duration Fund",
    "long term fund": "Long Duration Fund",
    "low duration fund": "Low Duration Fund",
    "low term fund": "Low Duration Fund",
    "corporate bond": "Corporate Bond Fund",
    "corporate bond fund": "Corporate Bond Fund",
    "arbitrage": "Arbitrage Fund",
    "arbitrage fund": "Arbitrage Fund",
    "multi asset": "Multi Asset Allocation",
    "multi asset allocation": "Multi Asset Allocation",
    "fof domestic": "Fund of Funds (Domestic)",
    "fund of funds scheme (domestic)": "Fund of Funds (Domestic)",
    "fund of funds": "Fund of Funds (Domestic)",
    "fof overseas": "Fund of Funds (Overseas)",
    "fund of funds investing overseas": "Fund of Funds (Overseas)",
    "etfs investing overseas": "Fund of Funds (Overseas)",
    "fixed term plan": "Fixed Maturity Plans (FMP)",
    "fixed maturity plans": "Fixed Maturity Plans (FMP)",
    "retirement": "Retirement Fund",
    "retirement fund": "Retirement Fund",
    "equity - esg fund": "Sectoral / Thematic - ESG",
    "sectoral/thematic": "Sectoral / Thematic",
    "sectoral / thematic": "Sectoral / Thematic",
    "other etfs": "Other ETFs",
    "gold etf": "Gold ETF",
    "index funds": "Index Funds",
    "index funds - fixed income": "Index Funds (Debt)",
}


def _canonicalize_sebi_category(raw: str | None) -> str | None:
    if not raw:
        return None
    clean = raw.replace("’", "'").replace("‘", "'").strip()
    clean = re.sub(r"\s+", " ", clean)
    key = clean.lower()
    if key in _SEBI_CATEGORY_ALIASES:
        return _SEBI_CATEGORY_ALIASES[key]
    return clean


def _canonicalize_broad_category(raw_broad: str | None, sebi_cat: str | None) -> str:
    b = (raw_broad or "").lower()
    s = (sebi_cat or "").lower()
    if "solution" in b or "children" in s or "retirement" in s:
        return "Solution Oriented"
    if "hybrid" in b or "arbitrage" in s or "balanced" in s or "equity savings" in s or "multi asset" in s:
        return "Hybrid"
    if "debt" in b or "liquid" in b or "gilt" in s or "bond" in s or "duration" in s or "credit risk" in s or "money market" in s or "overnight" in s or "banking & psu" in s or "floater" in s or "fmp" in s:
        return "Debt"
    if "equity" in b or "elss" in b or "elss" in s or "flexi cap" in s or "large cap" in s or "mid cap" in s or "small cap" in s or "multi cap" in s or "focused" in s or "value" in s or "contra" in s or "dividend yield" in s:
        return "Equity"
    return "Other"


def _strip_plan_option_suffix(name: str) -> str:
    s = re.sub(r"\s*[-–(]*\s*(Direct|Regular)\s*(Plan)?\s*[-–)]*", " ", name, flags=re.IGNORECASE)
    s = re.sub(r"\s*[-–(]*\s*(Growth|IDCW|Dividend)\s*(Option|Plan|Payout|Reinvestment)?\s*[-–)]*", " ", s, flags=re.IGNORECASE)
    return re.sub(r"\s+", " ", s).strip().upper()


def _parse_amfi_category_header(line: str) -> tuple[str, str] | None:
    m = re.match(r"^(?:Open|Close|Interval)\s+Ended\s+Schemes?\s*\((.+)\)\s*$", line.strip(), re.IGNORECASE)
    if not m:
        return None
    inner = m.group(1).strip()
    if " - " in inner:
        broad, sub = inner.split(" - ", 1)
    else:
        broad, sub = inner, inner
    sebi_norm = _canonicalize_sebi_category(sub) or sub.strip()
    broad_norm = _canonicalize_broad_category(broad, sebi_norm)
    return broad_norm, sebi_norm


def parse_amfi_catalog_txt(text: str) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    cur_broad = "Other"
    cur_sebi = "General"
    cur_amc = ""

    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if ";" not in line:
            cat = _parse_amfi_category_header(line)
            if cat:
                cur_broad, cur_sebi = cat
            elif "mutual fund" in line.lower() or len(line.split()) <= 8:
                cur_amc = line
            continue

        parts = line.split(";")
        if len(parts) < 6:
            continue
        code = parts[0].strip()
        if not code.isdigit():
            continue

        isin_1 = parts[1].strip() if len(parts) > 1 and parts[1].strip() not in {"-", "N.A."} else None
        isin_2 = parts[2].strip() if len(parts) > 2 and parts[2].strip() not in {"-", "N.A."} else None
        scheme_name = parts[3].strip()

        if len(parts) >= 8:
            plan_raw = parts[4].strip().upper()
            opt_raw = parts[5].strip().upper()
            option_label = parts[5].strip()
            plan = "DIRECT" if "DIRECT" in plan_raw else "REGULAR"
            option = (
                "IDCW"
                if ("IDCW" in opt_raw or "DIV" in opt_raw or "BONUS" in opt_raw or "INCOME DISTRIBUTION" in opt_raw)
                else "GROWTH"
            )
            nav = _parse_decimal(parts[6])
            nav_dt = _parse_flexible_date(parts[7])
        else:
            upper_nm = scheme_name.upper()
            plan = "DIRECT" if "DIRECT" in upper_nm else "REGULAR"
            option = (
                "IDCW"
                if ("IDCW" in upper_nm or "DIVIDEND" in upper_nm or "INCOME DISTRIBUTION" in upper_nm)
                else "GROWTH"
            )
            option_label = "IDCW Option" if option == "IDCW" else "Growth Option"
            nav = _parse_decimal(parts[-2])
            nav_dt = _parse_flexible_date(parts[-1])

        rows.append({
            "scheme_code": code,
            "isin_growth": isin_1,
            "isin_reinvest": isin_2,
            "scheme_name": scheme_name,
            "amc": cur_amc or None,
            "broad_category": cur_broad,
            "sebi_category": cur_sebi,
            "plan": plan,
            "option": option,
            "option_label": option_label,
            "latest_nav": nav,
            "nav_date": nav_dt,
        })
    return rows


def parse_kuvera_list_json(data: dict[str, Any]) -> dict[tuple[str, str, str], dict[str, Any]]:
    """Index Kuvera scheme list by (normalized_tokens, plan, option) for instant enrichment."""
    index: dict[tuple[str, str, str], dict[str, Any]] = {}
    for top_cat, subs in (data or {}).items():
        if not isinstance(subs, dict):
            continue
        for sub_cat, amcs in subs.items():
            if not isinstance(amcs, dict):
                continue
            for _amc, items in amcs.items():
                if not isinstance(items, list):
                    continue
                for item in items:
                    if not isinstance(item, dict):
                        continue
                    nm = str(item.get("n") or "").strip()
                    if not nm:
                        continue
                    u_nm = nm.upper()
                    plan = "DIRECT" if ("DIRECT" in u_nm or str(item.get("c") or "").endswith("-GR")) else "REGULAR"
                    if "REGULAR" in u_nm:
                        plan = "REGULAR"
                    re_flag = str(item.get("re") or "").upper()
                    option = "GROWTH" if (re_flag == "Z" or "GROWTH" in u_nm) else "IDCW"
                    ret = item.get("r") or {}
                    sebi_clean = _canonicalize_sebi_category(sub_cat)
                    broad_clean = _canonicalize_broad_category(item.get("kc") or top_cat, sebi_clean)
                    payload = {
                        "kuvera_code": item.get("c"),
                        "broad_category": broad_clean,
                        "sebi_category": sebi_clean,
                        "return_1y": _safe_float(ret.get("1")),
                        "return_3y": _safe_float(ret.get("3")),
                        "return_5y": _safe_float(ret.get("5")),
                        "return_inception": _safe_float(ret.get("inception")),
                        "volatility": _safe_float(item.get("v")),
                    }
                    toks = _norm_scheme_tokens(nm)
                    if toks:
                        index[(toks, plan, option)] = payload
                        collapsed = _collapse_tokens(toks)
                        if collapsed != toks:
                            index.setdefault((collapsed, plan, option), payload)
    return index


def _safe_float(val: Any) -> float | None:
    if val is None or val == "":
        return None
    try:
        f = float(val)
        return f if abs(f) < 1e9 else None
    except (TypeError, ValueError):
        return None


def _safe_int(val: Any) -> int | None:
    if val is None or val == "":
        return None
    try:
        return int(float(val))
    except (TypeError, ValueError):
        return None


async def sync_mf_research_catalog(
    db: AsyncSession,
    *,
    force: bool = False,
    cooldown_hours: int = 12,
    http_client: httpx.AsyncClient | None = None,
) -> dict[str, Any]:
    """Sync active AMFI scheme directory + Kuvera return/volatility metrics into mf_catalog."""
    cutoff = datetime.now(UTC) - timedelta(hours=cooldown_hours)
    if not force:
        recent = (
            await db.execute(
                select(SyncLog)
                .where(SyncLog.source == "MF_RESEARCH_CATALOG", SyncLog.status == "SUCCESS")
                .order_by(desc(SyncLog.started_at))
                .limit(1)
            )
        ).scalar_one_or_none()
        if recent and recent.started_at is not None:
            ts = recent.started_at if recent.started_at.tzinfo else recent.started_at.replace(tzinfo=UTC)
            if ts >= cutoff:
                total = int((await db.execute(select(func.count(MfCatalog.id)))).scalar() or 0)
                return {"status": "SKIPPED_COOLDOWN", "catalog_count": total, "message": "Catalog recently synced"}

    if is_wan_circuit_open():
        total = int((await db.execute(select(func.count(MfCatalog.id)))).scalar() or 0)
        return {"status": "SKIPPED_OFFLINE", "catalog_count": total, "message": "WAN offline (using local catalog)"}

    own_client = http_client is None
    client = http_client or httpx.AsyncClient(headers=HEADERS, follow_redirects=True, timeout=30.0)
    try:
        amfi_resp, kuvera_resp = await asyncio.gather(
            client.get(AMFI_NAV_URL),
            client.get(KUVERA_LIST_URL),
            return_exceptions=True,
        )
        if isinstance(amfi_resp, Exception) or amfi_resp.status_code != 200:
            raise RuntimeError(f"AMFI catalog fetch failed: {amfi_resp}")
        amfi_rows = parse_amfi_catalog_txt(amfi_resp.text)

        kuvera_idx: dict[tuple[str, str, str], dict[str, Any]] = {}
        if not isinstance(kuvera_resp, Exception) and kuvera_resp.status_code == 200:
            try:
                kuvera_idx = parse_kuvera_list_json(kuvera_resp.json())
            except Exception:
                kuvera_idx = {}

        existing = {
            r.scheme_code: r
            for r in (
                await db.execute(
                    select(MfCatalog).options(
                        load_only(
                            MfCatalog.id,
                            MfCatalog.scheme_code,
                            MfCatalog.isin_growth,
                            MfCatalog.isin_reinvest,
                            MfCatalog.scheme_name,
                            MfCatalog.amc,
                            MfCatalog.broad_category,
                            MfCatalog.sebi_category,
                            MfCatalog.plan,
                            MfCatalog.option,
                            MfCatalog.latest_nav,
                            MfCatalog.nav_date,
                            MfCatalog.kuvera_code,
                            MfCatalog.return_1y,
                            MfCatalog.return_3y,
                            MfCatalog.return_5y,
                            MfCatalog.return_inception,
                            MfCatalog.volatility,
                        )
                    )
                )
            ).scalars().all()
        }
        existing_opt_labels = dict(
            (
                await db.execute(
                    select(
                        MfCatalog.scheme_code,
                        func.json_extract(MfCatalog.details_json, "$.option_label"),
                    ).where(MfCatalog.details_json.is_not(None))
                )
            ).all()
        )

        inserted = 0
        updated = 0
        matched_kuvera = 0
        for item in amfi_rows:
            code = item["scheme_code"]
            toks = _norm_scheme_tokens(item["scheme_name"])
            k_hit = kuvera_idx.get((toks, item["plan"], item["option"])) or kuvera_idx.get(
                (_collapse_tokens(toks), item["plan"], item["option"])
            )
            if k_hit:
                matched_kuvera += 1

            sebi_cat = _canonicalize_sebi_category(k_hit["sebi_category"] if k_hit else item["sebi_category"])
            broad_cat = _canonicalize_broad_category(
                k_hit["broad_category"] if k_hit else item["broad_category"],
                sebi_cat,
            )

            row = existing.get(code)
            if row is None:
                row = MfCatalog(
                    scheme_code=code,
                    isin_growth=item["isin_growth"],
                    isin_reinvest=item["isin_reinvest"],
                    scheme_name=item["scheme_name"],
                    amc=item["amc"],
                    broad_category=broad_cat,
                    sebi_category=sebi_cat,
                    plan=item["plan"],
                    option=item["option"],
                    latest_nav=item["latest_nav"],
                    nav_date=item["nav_date"],
                    kuvera_code=k_hit["kuvera_code"] if k_hit else None,
                    return_1y=k_hit["return_1y"] if k_hit else None,
                    return_3y=k_hit["return_3y"] if k_hit else None,
                    return_5y=k_hit["return_5y"] if k_hit else None,
                    return_inception=k_hit["return_inception"] if k_hit else None,
                    volatility=k_hit["volatility"] if k_hit else None,
                    details_json={"option_label": item["option_label"]} if item.get("option_label") else None,
                )
                db.add(row)
                existing[code] = row
                inserted += 1
            else:
                row.isin_growth = item["isin_growth"] or row.isin_growth
                row.isin_reinvest = item["isin_reinvest"] or row.isin_reinvest
                row.scheme_name = item["scheme_name"]
                row.amc = item["amc"] or row.amc
                row.broad_category = broad_cat or row.broad_category
                row.sebi_category = sebi_cat or row.sebi_category
                row.plan = item["plan"]
                row.option = item["option"]
                if item.get("option_label") and existing_opt_labels.get(code) != item["option_label"]:
                    await db.refresh(row, attribute_names=["details_json"])
                    row.details_json = {**(row.details_json or {}), "option_label": item["option_label"]}
                if item["latest_nav"] is not None:
                    row.latest_nav = item["latest_nav"]
                    row.nav_date = item["nav_date"]
                if k_hit:
                    row.kuvera_code = k_hit["kuvera_code"] or row.kuvera_code
                    if k_hit["return_1y"] is not None:
                        row.return_1y = k_hit["return_1y"]
                    if k_hit["return_3y"] is not None:
                        row.return_3y = k_hit["return_3y"]
                    if k_hit["return_5y"] is not None:
                        row.return_5y = k_hit["return_5y"]
                    if k_hit["return_inception"] is not None:
                        row.return_inception = k_hit["return_inception"]
                    if k_hit["volatility"] is not None:
                        row.volatility = k_hit["volatility"]
                updated += 1

        db.add(
            SyncLog(
                source="MF_RESEARCH_CATALOG",
                status="SUCCESS",
                assets_updated=inserted + updated,
                prices_inserted=matched_kuvera,
                finished_at=datetime.now(UTC),
            )
        )
        await db.commit()
        await sync_mf_asset_allocations(db)
        from app.services.response_cache import invalidate_response_cache

        await invalidate_response_cache(db, global_scope=True)
        return {
            "status": "SUCCESS",
            "inserted": inserted,
            "updated": updated,
            "matched_kuvera": matched_kuvera,
            "catalog_count": len(existing),
        }
    except Exception as exc:
        db.add(
            SyncLog(
                source="MF_RESEARCH_CATALOG",
                status="ERROR",
                error_message=str(exc),
                finished_at=datetime.now(UTC),
            )
        )
        await db.commit()
        await sync_mf_asset_allocations(db)
        from app.services.response_cache import invalidate_response_cache

        await invalidate_response_cache(db, global_scope=True)
        return {"status": "ERROR", "message": str(exc)}
    finally:
        if own_client:
            await client.aclose()


async def _ensure_mfapi_and_kuvera_meta(
    db: AsyncSession,
    row: MfCatalog,
    *,
    refresh: bool = False,
    http_client: httpx.AsyncClient | None = None,
) -> PriceSeries:
    details = dict(row.details_json or {})
    now = datetime.now(UTC)
    nav_pts_raw = details.get("nav_points") or []
    nav_cached_at_str = details.get("nav_cached_at")
    enriched_at_str = details.get("enriched_at")

    need_nav = refresh or not nav_pts_raw
    if not need_nav and nav_cached_at_str:
        try:
            dt_c = datetime.fromisoformat(nav_cached_at_str)
            if dt_c.tzinfo is None:
                dt_c = dt_c.replace(tzinfo=UTC)
            if now - dt_c > timedelta(hours=24):
                need_nav = True
        except Exception:
            need_nav = True

    need_meta = refresh or (row.expense_ratio is None and row.aum_cr is None)
    if not need_meta and enriched_at_str:
        try:
            dt_e = datetime.fromisoformat(enriched_at_str)
            if dt_e.tzinfo is None:
                dt_e = dt_e.replace(tzinfo=UTC)
            if now - dt_e > timedelta(hours=48):
                need_meta = True
        except Exception:
            need_meta = True

    parsed_pts: list[tuple[date, Decimal]] = []
    if nav_pts_raw:
        for d_str, px_val in nav_pts_raw:
            try:
                parsed_pts.append((date.fromisoformat(d_str), Decimal(str(px_val))))
            except Exception:
                continue

    if is_wan_circuit_open():
        need_nav = False
        need_meta = False

    own_client = http_client is None and (need_nav or need_meta)
    client = http_client or (httpx.AsyncClient(headers=HEADERS, follow_redirects=True, timeout=18.0) if (need_nav or need_meta) else None)
    changed = False
    try:
        if need_nav and client is not None:
            for attempt in range(2):
                try:
                    resp = await client.get(MFAPI_URL.format(code=row.scheme_code))
                    if resp.status_code == 200:
                        payload = resp.json()
                        pts = parse_mfapi_response(payload)
                        if pts:
                            pts_sorted = sorted({d: p for d, p in pts}.items(), key=lambda x: x[0])
                            parsed_pts = pts_sorted
                            details["nav_points"] = [[d.isoformat(), float(p)] for d, p in pts_sorted]
                            details["nav_cached_at"] = now.isoformat()
                            details.pop("quant_no_data_at", None)
                            row.latest_nav = pts_sorted[-1][1]
                            row.nav_date = pts_sorted[-1][0]
                            meta = payload.get("meta") or {}
                            if meta.get("scheme_name"):
                                details["full_scheme_name"] = str(meta["scheme_name"])
                            if meta.get("fund_house") and not row.amc:
                                row.amc = str(meta["fund_house"])
                            if meta.get("isin_growth") and not row.isin_growth:
                                row.isin_growth = str(meta["isin_growth"])
                            if meta.get("scheme_category") and not row.sebi_category:
                                row.sebi_category = str(meta["scheme_category"])
                            changed = True
                        elif not parsed_pts:
                            details["quant_no_data_at"] = now.isoformat()
                            changed = True
                        break
                    if resp.status_code < 500 or attempt == 1:
                        break
                except Exception as exc:
                    if attempt == 0:
                        await asyncio.sleep(0.25)
                        continue
                    logger.warning("MFapi fetch failed for %s: %s", row.scheme_code, exc)

        if need_meta and client is not None:
            k_obj: dict[str, Any] | None = None
            try:
                if row.isin_growth:
                    r_k = await client.get(CAPTNEMO_KUVERA_ISIN_URL.format(isin=row.isin_growth))
                    if r_k.status_code == 200:
                        arr = r_k.json()
                        if isinstance(arr, list) and arr:
                            k_obj = arr[0]
                if k_obj is None and row.kuvera_code:
                    r_k2 = await client.get(KUVERA_SCHEME_V5_URL.format(code=row.kuvera_code))
                    if r_k2.status_code == 200:
                        arr2 = r_k2.json()
                        if isinstance(arr2, list) and arr2:
                            k_obj = arr2[0]
            except Exception as exc:
                logger.warning("Kuvera metadata enrichment failed for %s: %s", row.scheme_code, exc)

            if k_obj:
                row.kuvera_code = str(k_obj.get("code") or row.kuvera_code or "") or None
                ter = _safe_float(k_obj.get("expense_ratio"))
                if ter is not None:
                    row.expense_ratio = ter
                aum_millions = _safe_float(k_obj.get("aum"))
                if aum_millions is not None:
                    # Kuvera reports AUM in ₹ Millions (1 Crore = 10 Million)
                    row.aum_cr = round(aum_millions / 10.0, 2)
                if k_obj.get("fund_manager"):
                    row.fund_manager = str(k_obj["fund_manager"])
                if k_obj.get("fund_rating") is not None:
                    row.fund_rating = _safe_int(k_obj["fund_rating"])
                if k_obj.get("crisil_rating"):
                    row.crisil_rating = str(k_obj["crisil_rating"])
                if k_obj.get("start_date"):
                    sd = _parse_flexible_date(str(k_obj["start_date"]))
                    if sd:
                        row.inception_date = sd
                turn = _safe_float(k_obj.get("portfolio_turnover"))
                if turn is not None:
                    row.portfolio_turnover = round(turn * 100.0 if turn <= 5.0 else turn, 2)
                if k_obj.get("volatility") is not None:
                    row.volatility = _safe_float(k_obj.get("volatility"))
                ret = k_obj.get("returns") or {}
                if ret.get("year_1") is not None:
                    row.return_1y = _safe_float(ret.get("year_1"))
                if ret.get("year_3") is not None:
                    row.return_3y = _safe_float(ret.get("year_3"))
                if ret.get("year_5") is not None:
                    row.return_5y = _safe_float(ret.get("year_5"))
                if ret.get("inception") is not None:
                    row.return_inception = _safe_float(ret.get("inception"))

                details.update({
                    "investment_objective": k_obj.get("investment_objective"),
                    "lump_min": _safe_float(k_obj.get("lump_min")),
                    "sip_min": _safe_float(k_obj.get("sip_min")),
                    "lock_in_period": _safe_int(k_obj.get("lock_in_period")) or 0,
                    "jan_31_nav": _safe_float(k_obj.get("jan_31_nav")),
                    "detail_info": _sanitize_http_url(k_obj.get("detail_info")),
                    "expense_ratio_date": k_obj.get("expense_ratio_date"),
                    "comparison": k_obj.get("comparison") or [],
                    "enriched_at": now.isoformat(),
                })
                changed = True
    finally:
        if own_client and client is not None:
            await client.aclose()

    # Fallback: if nav_points still empty, check existing Asset PriceHistory
    if not parsed_pts:
        asset = (
            await db.execute(
                select(Asset).where(Asset.asset_class == "MF", Asset.symbol_or_amfi_code == row.scheme_code)
            )
        ).scalar_one_or_none()
        if asset:
            px_rows = (
                await db.execute(
                    select(PriceHistory.date, PriceHistory.price)
                    .where(PriceHistory.asset_id == asset.id)
                    .order_by(PriceHistory.date)
                )
            ).all()
            parsed_pts = [(r[0], Decimal(str(r[1]))) for r in px_rows]

    if changed:
        row.details_json = details
        await db.flush()

    return PriceSeries(parsed_pts, assume_sorted=True)


async def _get_benchmark_series(db: AsyncSession, symbol: str = "^NSEI") -> PriceSeries | None:
    asset = (
        await db.execute(select(Asset).where(Asset.asset_class == "BENCHMARK", Asset.symbol_or_amfi_code == symbol))
    ).scalar_one_or_none()
    if not asset and symbol != "^NSEI":
        asset = (
            await db.execute(select(Asset).where(Asset.asset_class == "BENCHMARK", Asset.symbol_or_amfi_code == "^NSEI"))
        ).scalar_one_or_none()
    if not asset:
        return None
    pmap = await _load_price_series_map(db, {asset.id})
    return pmap.get(asset.id)


async def ensure_scheme_catalog_row(db: AsyncSession, scheme_code: str) -> MfCatalog | None:
    row = (await db.execute(select(MfCatalog).where(MfCatalog.scheme_code == scheme_code))).scalar_one_or_none()
    if row:
        return row
    # Seed single entry on-the-fly from Asset or mfapi if catalog hasn't been synced yet
    asset = (
        await db.execute(select(Asset).where(Asset.asset_class == "MF", Asset.symbol_or_amfi_code == scheme_code))
    ).scalar_one_or_none()
    if asset:
        u_nm = asset.name.upper()
        row = MfCatalog(
            scheme_code=scheme_code,
            isin_growth=asset.isin,
            scheme_name=asset.name,
            amc=asset.amc_or_issuer,
            broad_category="Debt" if asset.debt_pct > 50 else "Equity",
            sebi_category="Mutual Fund",
            plan="DIRECT" if "DIRECT" in u_nm else "REGULAR",
            option="IDCW" if ("IDCW" in u_nm or "DIVIDEND" in u_nm) else "GROWTH",
        )
        db.add(row)
        await db.flush()
        return row
    return None


async def get_current_held_mf_assets(
    db: AsyncSession,
    user_id: int,
    holder_id: int | None = None,
) -> list[Asset]:
    """Return MF Asset rows where the user (or specific PAN holder) currently holds non-zero remaining units (FIFO)."""
    active_holdings = await compute_mf_holdings(
        db,
        holder_id=holder_id,
        include_exited=False,
        user_id=user_id,
    )
    active_asset_ids = {h["asset_id"] for h in active_holdings if (h.get("units") or 0) > 1e-5}
    if not active_asset_ids:
        return []
    return list(
        (
            await db.execute(
                select(Asset)
                .where(Asset.id.in_(active_asset_ids), Asset.asset_class == "MF")
                .order_by(Asset.name)
            )
        ).scalars().all()
    )


async def _find_growth_counterpart(db: AsyncSession, row: MfCatalog) -> MfCatalog | None:
    if row.option == "GROWTH":
        return None
    base_clean = _strip_plan_option_suffix(row.scheme_name)
    norm_toks = _norm_scheme_tokens(row.scheme_name)
    stmt = select(MfCatalog).where(
        MfCatalog.plan == row.plan,
        MfCatalog.option == "GROWTH",
    )
    if row.amc:
        stmt = stmt.where(MfCatalog.amc == row.amc)
    candidates = (
        await db.execute(
            stmt.options(defer(MfCatalog.details_json), defer(MfCatalog.holdings_json)).limit(180)
        )
    ).scalars().all()
    for c in candidates:
        if _strip_plan_option_suffix(c.scheme_name) == base_clean:
            return c
    for c in candidates:
        if norm_toks and _norm_scheme_tokens(c.scheme_name) == norm_toks:
            return c
    return None


async def build_scheme_factsheet(
    db: AsyncSession,
    scheme_code: str,
    user_id: int,
    *,
    holder_id: int | None = None,
    refresh: bool = False,
    http_client: httpx.AsyncClient | None = None,
) -> dict[str, Any]:
    row = await ensure_scheme_catalog_row(db, scheme_code)
    if not row:
        return {"error": "Scheme not found in AMFI catalog"}

    fund_series = await _ensure_mfapi_and_kuvera_meta(db, row, refresh=refresh, http_client=http_client)

    growth_row: MfCatalog | None = None
    growth_series: PriceSeries | None = None
    idcw_events: list[dict[str, Any]] = []
    analysis_series = fund_series
    is_total_return_adjusted = False

    if row.option == "IDCW":
        growth_row = await _find_growth_counterpart(db, row)
        if growth_row:
            growth_series = await _ensure_mfapi_and_kuvera_meta(
                db, growth_row, refresh=refresh, http_client=http_client
            )
            # Share plan-invariant metadata (AUM, TER, manager, objective) if Kuvera omitted IDCW row
            for attr in (
                "expense_ratio",
                "aum_cr",
                "fund_manager",
                "fund_rating",
                "crisil_rating",
                "portfolio_turnover",
            ):
                if getattr(row, attr) is None and getattr(growth_row, attr) is not None:
                    setattr(row, attr, getattr(growth_row, attr))
            if growth_row.details_json:
                merged_det = dict(row.details_json or {})
                for dk in ("investment_objective", "lump_min", "sip_min", "lock_in_period", "detail_info"):
                    if not merged_det.get(dk) and growth_row.details_json.get(dk) is not None:
                        val = growth_row.details_json[dk]
                        merged_det[dk] = _sanitize_http_url(val) if dk == "detail_info" else val
                row.details_json = merged_det

        idcw_events, _ = _extract_idcw_events(fund_series, growth_series)
        if idcw_events:
            analysis_series = build_idcw_tri_series(fund_series, idcw_events)
            is_total_return_adjusted = True

    bench_sym = "^CRSLDX" if (row.sebi_category and any(k in row.sebi_category.lower() for k in ("flexi", "mid", "small", "multi"))) else "^NSEI"
    bench_series = await _get_benchmark_series(db, bench_sym)
    bench_name = "Nifty 500" if (bench_sym == "^CRSLDX" and bench_series) else "Nifty 50"
    if not bench_series:
        bench_series = await _get_benchmark_series(db, "^NSEI")
        bench_name = "Nifty 50"

    stats = await run_cpu_task(
        analyze_scheme_quant,
        analysis_series,
        bench_series,
        expense_ratio=row.expense_ratio,
        broad_category=row.broad_category,
        is_direct=(row.plan == "DIRECT"),
    )

    idcw_analysis: dict[str, Any] | None = None
    if row.option == "IDCW":
        full_nm = (row.details_json or {}).get("full_scheme_name") or row.scheme_name
        idcw_analysis = compute_idcw_analysis(
            fund_series,
            growth_series,
            broad_category=row.broad_category,
            sebi_category=row.sebi_category,
            scheme_name=full_nm,
            quant_score_total=stats.quant_score["total"],
        )

    # Persist computed trailing returns & quant_score onto MfCatalog so Screener can sort/filter!
    row.quant_score = stats.quant_score["total"]
    for k, col in (("1Y", "return_1y"), ("3Y", "return_3y"), ("5Y", "return_5y"), ("INCEPTION", "return_inception")):
        if stats.trailing_returns.get(k) is not None:
            setattr(row, col, stats.trailing_returns[k])
    if stats.risk_metrics.get("volatility_pct") is not None:
        row.volatility = stats.risk_metrics["volatility_pct"]
    row.details_json = {**(row.details_json or {}), "quant_computed_at": datetime.now(UTC).isoformat()}

    # Counterpart Plan Comparison (Direct vs Regular)
    counterpart = await _find_counterpart_plan(db, row)

    # User portfolio awareness: strictly current MF holdings + correlation vs user's active MF holdings
    held_rows = await get_current_held_mf_assets(db, user_id, holder_id=holder_id)
    held_asset = next(
        (
            a
            for a in held_rows
            if a.symbol_or_amfi_code == row.scheme_code or (row.isin_growth and a.isin == row.isin_growth)
        ),
        None,
    )
    is_held = held_asset is not None

    held_correlations: list[dict[str, Any]] = []
    if held_rows and fund_series.dates:
        held_map = await _load_price_series_map(db, {a.id for a in held_rows})
        corr_input: dict[str, PriceSeries] = {"__TARGET__": fund_series}
        code_by_key: dict[str, Asset] = {}
        for a in held_rows:
            if a.symbol_or_amfi_code == row.scheme_code:
                continue
            s = held_map.get(a.id)
            if s and s.dates:
                k = f"A_{a.id}"
                corr_input[k] = s
                code_by_key[k] = a
        if len(corr_input) > 1:
            corr_res = compute_correlation_matrix(corr_input)
            keys = corr_res["keys"]
            row0 = corr_res["matrix"][0]
            # Check optional holdings overlap if catalog has holdings for held schemes
            held_cats = {
                c.scheme_code: c
                for c in (
                    await db.execute(
                        select(MfCatalog).where(MfCatalog.scheme_code.in_([a.symbol_or_amfi_code for a in held_rows]))
                    )
                ).scalars().all()
            }
            target_holdings = (row.holdings_json or {}).get("holdings") or []
            for idx, k in enumerate(keys[1:], start=1):
                a = code_by_key[k]
                h_cat = held_cats.get(a.symbol_or_amfi_code)
                h_list = (h_cat.holdings_json or {}).get("holdings") or [] if h_cat else []
                st_ov = compute_stock_overlap(target_holdings, h_list) if (target_holdings and h_list) else None
                held_correlations.append({
                    "scheme_code": a.symbol_or_amfi_code,
                    "scheme_name": a.name,
                    "correlation": row0[idx],
                    "stock_overlap_pct": st_ov["overlap_pct"] if st_ov else None,
                    "common_stocks_count": st_ov["common_count"] if st_ov else 0,
                })
            held_correlations.sort(key=lambda x: (x["correlation"] or -1.0), reverse=True)

    holdings_list = (row.holdings_json or {}).get("holdings") or []
    holdings_analytics = summarize_holdings_analytics(holdings_list)
    if row.holdings_json:
        holdings_analytics["as_of_date"] = row.holdings_json.get("as_of_date")
        holdings_analytics["source"] = row.holdings_json.get("source")

    # Top Peers in the exact same SEBI category (same plan & option) for instant comparison
    peer_stmt = select(MfCatalog).where(
        MfCatalog.scheme_code != row.scheme_code,
        MfCatalog.plan == row.plan,
        MfCatalog.option == row.option,
        ~MfCatalog.scheme_name.ilike("%segregated portfolio%"),
        ~MfCatalog.scheme_name.ilike("%Fixed Maturity Plan%"),
        ~MfCatalog.scheme_name.ilike("% FMP %"),
        ~MfCatalog.scheme_name.ilike("%Fixed Term Plan%"),
    )
    if row.sebi_category:
        peer_stmt = peer_stmt.where(MfCatalog.sebi_category == row.sebi_category)
    elif row.broad_category:
        peer_stmt = peer_stmt.where(MfCatalog.broad_category == row.broad_category)

    peer_rows = (
        await db.execute(
            peer_stmt.order_by(
                MfCatalog.quant_score.desc().nulls_last(),
                MfCatalog.return_3y.desc().nulls_last(),
                MfCatalog.aum_cr.desc().nulls_last(),
                MfCatalog.return_1y.desc().nulls_last(),
            ).limit(8)
        )
    ).scalars().all()
    held_codes_set = {a.symbol_or_amfi_code for a in held_rows if a.symbol_or_amfi_code}
    held_isins_set = {a.isin for a in held_rows if a.isin}
    category_peers = [
        _serialize_catalog_row(
            p,
            is_held=(p.scheme_code in held_codes_set or (p.isin_growth in held_isins_set if p.isin_growth else False)),
        )
        for p in peer_rows
    ]

    await db.commit()
    details = row.details_json or {}

    return {
        "scheme": _serialize_catalog_row(row, is_held=is_held),
        "held_asset_id": held_asset.id if held_asset else None,
        "benchmark_name": bench_name,
        "is_total_return_adjusted": is_total_return_adjusted,
        "meta": {
            "full_scheme_name": details.get("full_scheme_name"),
            "investment_objective": details.get("investment_objective"),
            "lump_min": details.get("lump_min"),
            "sip_min": details.get("sip_min"),
            "lock_in_period": details.get("lock_in_period"),
            "jan_31_nav": details.get("jan_31_nav"),
            "detail_info": _sanitize_http_url(details.get("detail_info")),
            "expense_ratio_date": details.get("expense_ratio_date"),
            "peers": details.get("comparison") or [],
            "nav_history_days": len(fund_series.dates),
            "nav_start_date": fund_series.dates[0].isoformat() if fund_series.dates else None,
            "nav_end_date": fund_series.dates[-1].isoformat() if fund_series.dates else None,
        },
        "counterpart_plan": counterpart,
        "growth_counterpart": {
            "scheme_code": growth_row.scheme_code,
            "scheme_name": growth_row.scheme_name,
            "latest_nav": float(growth_row.latest_nav) if growth_row.latest_nav is not None else None,
            "return_1y": growth_row.return_1y,
            "return_3y": growth_row.return_3y,
            "return_5y": growth_row.return_5y,
        } if growth_row else None,
        "idcw_analysis": idcw_analysis,
        "trailing_returns": stats.trailing_returns,
        "benchmark_trailing": stats.benchmark_trailing,
        "fy_returns": stats.fy_returns,
        "risk_metrics": stats.risk_metrics,
        "rolling_returns": stats.rolling_returns,
        "quant_score": stats.quant_score,
        "signals": stats.signals,
        "chart_series": stats.chart_series,
        "holdings": holdings_analytics,
        "held_portfolio_fit": held_correlations[:8],
        "category_peers": category_peers,
    }


async def _find_counterpart_plan(db: AsyncSession, row: MfCatalog) -> dict[str, Any] | None:
    target_plan = "REGULAR" if row.plan == "DIRECT" else "DIRECT"
    base_clean = _strip_plan_option_suffix(row.scheme_name)
    stmt = select(MfCatalog).where(
        MfCatalog.plan == target_plan,
        MfCatalog.option == row.option,
    )
    if row.amc:
        stmt = stmt.where(MfCatalog.amc == row.amc)
    candidates = (
        await db.execute(
            stmt.options(defer(MfCatalog.details_json), defer(MfCatalog.holdings_json)).limit(120)
        )
    ).scalars().all()
    for c in candidates:
        if _strip_plan_option_suffix(c.scheme_name) == base_clean:
            diff_3y = (
                round((row.return_3y or 0) - (c.return_3y or 0), 2)
                if (row.return_3y is not None and c.return_3y is not None)
                else None
            )
            return {
                "scheme_code": c.scheme_code,
                "scheme_name": c.scheme_name,
                "plan": c.plan,
                "latest_nav": float(c.latest_nav) if c.latest_nav is not None else None,
                "return_1y": c.return_1y,
                "return_3y": c.return_3y,
                "return_5y": c.return_5y,
                "expense_ratio": c.expense_ratio,
                "annual_drag_pct": abs(diff_3y) if diff_3y is not None else None,
            }
    return None


async def run_scheme_backtest(
    db: AsyncSession,
    scheme_code: str,
    *,
    mode: str = "SIP",
    amount: float = 10000.0,
    start_date: date,
    end_date: date,
    step_up_pct: float = 0.0,
    http_client: httpx.AsyncClient | None = None,
) -> dict[str, Any]:
    row = await ensure_scheme_catalog_row(db, scheme_code)
    if not row:
        return {"error": "Scheme not found"}
    fund_series = await _ensure_mfapi_and_kuvera_meta(db, row, http_client=http_client)
    res = backtest_historical_investment(
        fund_series,
        mode=mode,
        amount=amount,
        start_date=start_date,
        end_date=end_date,
        step_up_pct=step_up_pct,
    )
    await db.commit()
    return {"scheme_code": row.scheme_code, "scheme_name": row.scheme_name, **res}


async def compare_schemes_service(
    db: AsyncSession,
    scheme_codes: list[str],
    http_client: httpx.AsyncClient | None = None,
) -> dict[str, Any]:
    codes = list(dict.fromkeys(c.strip() for c in scheme_codes if c.strip()))[:4]
    if len(codes) < 2:
        return {"error": "Select 2 to 4 schemes to compare"}

    rows: list[MfCatalog] = []
    series_map: dict[str, PriceSeries] = {}
    for code in codes:
        row = await ensure_scheme_catalog_row(db, code)
        if not row:
            continue
        s = await _ensure_mfapi_and_kuvera_meta(db, row, http_client=http_client)
        rows.append(row)
        series_map[row.scheme_code] = s

    if len(rows) < 2:
        return {"error": "Could not load NAV history for at least 2 selected schemes"}

    bench = await _get_benchmark_series(db, "^NSEI")
    stats_list = await asyncio.gather(
        *(
            run_cpu_task(
                analyze_scheme_quant,
                series_map[row.scheme_code],
                bench,
                expense_ratio=row.expense_ratio,
                broad_category=row.broad_category,
                is_direct=(row.plan == "DIRECT"),
            )
            for row in rows
        )
    )
    profiles: list[dict[str, Any]] = []
    now_iso = datetime.now(UTC).isoformat()

    for row, st in zip(rows, stats_list, strict=True):
        row.quant_score = st.quant_score["total"]
        row.details_json = {**(row.details_json or {}), "quant_computed_at": now_iso}
        profiles.append({
            **_serialize_catalog_row(row),
            "trailing_returns": st.trailing_returns,
            "risk_metrics": st.risk_metrics,
            "rolling_3y_summary": {k: v for k, v in st.rolling_returns["3Y"].items() if k != "series"},
            "quant_score_detail": st.quant_score,
            "holdings_summary": summarize_holdings_analytics((row.holdings_json or {}).get("holdings") or []),
        })

    # Common rebased ₹10,000 timeline across all schemes
    non_empty_starts = [s.dates[0] for s in series_map.values() if s.dates]
    non_empty_ends = [s.dates[-1] for s in series_map.values() if s.dates]
    rebased_series: list[dict[str, Any]] = []
    if len(non_empty_starts) == len(rows) and non_empty_ends:
        common_start = max(non_empty_starts)
        common_end = min(non_empty_ends)
        if common_start < common_end:
            bases = {c: series_map[c].get_price_locf(common_start) for c in codes if c in series_map}
            cur = common_start
            while cur <= common_end:
                entry: dict[str, Any] = {"date": cur.isoformat()}
                for c in codes:
                    s = series_map.get(c)
                    b = bases.get(c)
                    if s and b and b.price > 0:
                        px = s.get_price_locf(cur)
                        if px and px.price > 0:
                            entry[c] = round(float((px.price / b.price) * Decimal("10000")), 2)
                rebased_series.append(entry)
                cur = date.fromordinal(cur.toordinal() + 14)

    # Align 3Y rolling CAGR on a unified 14-day grid so schemes with staggered start dates share common points
    rolling_series: list[dict[str, Any]] = []
    roll_candidates = [
        (s.dates[0] + relativedelta(years=3), s.dates[-1])
        for s in series_map.values()
        if s.dates and s.dates[0] + relativedelta(years=3) <= s.dates[-1]
    ]
    if roll_candidates:
        r_start = min(st_d for st_d, _ in roll_candidates)
        r_end = max(en_d for _, en_d in roll_candidates)
        cur_r = r_start
        while cur_r <= r_end:
            lookback_dt = cur_r - relativedelta(years=3)
            r_entry: dict[str, Any] = {"date": cur_r.isoformat()}
            has_val = False
            for c in codes:
                s = series_map.get(c)
                if s and s.dates and lookback_dt >= s.dates[0] and cur_r <= s.dates[-1]:
                    st_pt = s.get_price_locf(lookback_dt)
                    en_pt = s.get_price_locf(cur_r)
                    if st_pt and en_pt:
                        cagr = _cagr_or_abs(st_pt.price, en_pt.price, 3.0)
                        if cagr is not None:
                            r_entry[c] = cagr
                            has_val = True
                        else:
                            r_entry[c] = None
                    else:
                        r_entry[c] = None
                else:
                    r_entry[c] = None
            if has_val:
                rolling_series.append(r_entry)
            cur_r = date.fromordinal(cur_r.toordinal() + 14)

    corr = compute_correlation_matrix({r.scheme_code: series_map[r.scheme_code] for r in rows})

    # Pairwise stock overlap matrix if holdings imported
    overlap_matrix: list[list[float | None]] = []
    for r1 in rows:
        row_ov: list[float | None] = []
        h1 = (r1.holdings_json or {}).get("holdings") or []
        for r2 in rows:
            if r1.scheme_code == r2.scheme_code:
                row_ov.append(100.0 if h1 else None)
                continue
            h2 = (r2.holdings_json or {}).get("holdings") or []
            if h1 and h2:
                ov = compute_stock_overlap(h1, h2)
                row_ov.append(ov["overlap_pct"])
            else:
                row_ov.append(None)
        overlap_matrix.append(row_ov)

    await db.commit()
    return {
        "schemes": profiles,
        "rebased_series": rebased_series,
        "rolling_3y_series": rolling_series,
        "correlation": corr,
        "stock_overlap_matrix": overlap_matrix,
    }


def parse_holdings_csv_or_json(raw_text: str) -> list[dict[str, Any]]:
    text = raw_text.strip()
    if not text:
        return []
    if text.startswith("[") or text.startswith("{"):
        parsed = json.loads(text)
        items = parsed if isinstance(parsed, list) else parsed.get("holdings") or []
        out: list[dict[str, Any]] = []
        for it in items:
            w = _safe_float(it.get("weight_pct") or it.get("weight") or it.get("allocation"))
            nm = str(it.get("name") or it.get("stock") or it.get("instrument") or "").strip()
            if nm and w and w > 0:
                out.append({
                    "name": nm,
                    "isin": (str(it.get("isin") or "").strip().upper() or None),
                    "sector": str(it.get("sector") or it.get("industry") or "Other").strip(),
                    "asset_class": (str(it.get("asset_class") or it.get("type") or "").strip().upper() or None),
                    "weight_pct": round(w, 4),
                    "pe": _safe_float(it.get("pe")),
                    "market_cap": (str(it.get("market_cap") or "").strip() or None),
                })
        return out

    reader = csv.DictReader(io.StringIO(text))
    rows: list[dict[str, Any]] = []
    for raw in reader:
        norm = {k.strip().lower(): (v or "").strip() for k, v in raw.items() if k}
        name = (
            norm.get("name")
            or norm.get("stock")
            or norm.get("stock_name")
            or norm.get("stock name")
            or norm.get("company")
            or norm.get("company name")
            or norm.get("instrument")
            or norm.get("name of instrument")
            or ""
        )
        w_str = (
            norm.get("weight_pct")
            or norm.get("weight %")
            or norm.get("weight")
            or norm.get("allocation")
            or norm.get("allocation %")
            or norm.get("% to nav")
            or norm.get("% to net assets")
            or norm.get("%")
            or next((val for key, val in norm.items() if any(t in key for t in ("weight", "alloc", "%"))), "")
        ).replace("%", "").strip()
        w = _safe_float(w_str)
        if not name or not w or w <= 0:
            continue
        rows.append({
            "name": name,
            "isin": (norm.get("isin") or "").upper() or None,
            "sector": norm.get("sector") or norm.get("industry") or norm.get("industry / rating") or "Other",
            "asset_class": (norm.get("asset_class") or norm.get("asset class") or norm.get("type") or "").upper() or None,
            "weight_pct": round(w, 4),
            "pe": _safe_float(norm.get("pe") or norm.get("p/e")),
            "market_cap": norm.get("market_cap") or norm.get("market cap") or norm.get("cap") or None,
        })
    return rows


def _serialize_catalog_row(r: MfCatalog, *, is_held: bool = False, is_watched: bool = False) -> dict[str, Any]:
    details = r.details_json or {}
    option_label = details.get("option_label") or ("Growth Option" if r.option == "GROWTH" else "IDCW Option")
    return {
        "scheme_code": r.scheme_code,
        "isin_growth": r.isin_growth,
        "scheme_name": r.scheme_name,
        "full_scheme_name": details.get("full_scheme_name"),
        "amc": r.amc,
        "broad_category": r.broad_category,
        "sebi_category": r.sebi_category,
        "plan": r.plan,
        "option": r.option,
        "option_label": option_label,
        "latest_nav": float(r.latest_nav) if r.latest_nav is not None else None,
        "nav_date": r.nav_date.isoformat() if r.nav_date else None,
        "kuvera_code": r.kuvera_code,
        "return_1y": r.return_1y,
        "return_3y": r.return_3y,
        "return_5y": r.return_5y,
        "return_inception": r.return_inception,
        "volatility": r.volatility,
        "expense_ratio": r.expense_ratio,
        "aum_cr": r.aum_cr,
        "fund_manager": r.fund_manager,
        "fund_rating": r.fund_rating,
        "crisil_rating": r.crisil_rating,
        "inception_date": r.inception_date.isoformat() if r.inception_date else None,
        "portfolio_turnover": r.portfolio_turnover,
        "quant_score": r.quant_score,
        "quant_stale": not _is_quant_fresh(r),
        "quant_computed_at": details.get("quant_computed_at"),
        "has_holdings": bool(r.holdings_json and (r.holdings_json.get("holdings") or [])),
        "is_held": is_held,
        "is_watched": is_watched,
    }


def _serialize_catalog_projection(row: Any, *, is_held: bool = False, is_watched: bool = False) -> dict[str, Any]:
    """Serialize lightweight column-projected MfCatalog row without decoding multi-MB nav_points JSON."""
    option = row.option
    option_label = row.option_label or ("Growth Option" if option == "GROWTH" else "IDCW Option")
    q_ts = row.quant_computed_at
    return {
        "scheme_code": row.scheme_code,
        "isin_growth": row.isin_growth,
        "scheme_name": row.scheme_name,
        "full_scheme_name": row.full_scheme_name,
        "amc": row.amc,
        "broad_category": row.broad_category,
        "sebi_category": row.sebi_category,
        "plan": row.plan,
        "option": option,
        "option_label": option_label,
        "latest_nav": float(row.latest_nav) if row.latest_nav is not None else None,
        "nav_date": row.nav_date.isoformat() if row.nav_date else None,
        "kuvera_code": row.kuvera_code,
        "return_1y": row.return_1y,
        "return_3y": row.return_3y,
        "return_5y": row.return_5y,
        "return_inception": row.return_inception,
        "volatility": row.volatility,
        "expense_ratio": row.expense_ratio,
        "aum_cr": row.aum_cr,
        "fund_manager": row.fund_manager,
        "fund_rating": row.fund_rating,
        "crisil_rating": row.crisil_rating,
        "inception_date": row.inception_date.isoformat() if row.inception_date else None,
        "portfolio_turnover": row.portfolio_turnover,
        "quant_score": row.quant_score,
        "quant_stale": not _is_quant_fresh_ts(row.quant_score, q_ts),
        "quant_computed_at": q_ts,
        "has_holdings": bool(row.holdings_len and int(row.holdings_len) > 0),
        "is_held": is_held,
        "is_watched": is_watched,
    }


async def enrich_single_scheme_summary(
    db: AsyncSession,
    scheme_code: str,
    *,
    http_client: httpx.AsyncClient | None = None,
) -> bool:
    """Lightweight global enrichment (MFapi NAV + Kuvera TER/AUM + Quant Score) without user-specific queries."""
    row = (await db.execute(select(MfCatalog).where(MfCatalog.scheme_code == scheme_code))).scalar_one_or_none()
    if not row:
        return False
    if _is_quant_fresh(row):
        return True

    fund_series = await _ensure_mfapi_and_kuvera_meta(db, row, refresh=False, http_client=http_client)
    if not fund_series.dates:
        if (row.details_json or {}).get("quant_no_data_at"):
            await db.commit()
        return False

    analysis_series = fund_series
    if row.option == "IDCW":
        growth_row = await _find_growth_counterpart(db, row)
        if growth_row:
            growth_series = await _ensure_mfapi_and_kuvera_meta(db, growth_row, refresh=False, http_client=http_client)
            for attr in ("expense_ratio", "aum_cr", "fund_manager", "fund_rating", "crisil_rating", "portfolio_turnover"):
                if getattr(row, attr) is None and getattr(growth_row, attr) is not None:
                    setattr(row, attr, getattr(growth_row, attr))
            events, _ = _extract_idcw_events(fund_series, growth_series)
            if events:
                analysis_series = build_idcw_tri_series(fund_series, events)

    bench_sym = "^CRSLDX" if (row.sebi_category and any(k in row.sebi_category.lower() for k in ("flexi", "mid", "small", "multi"))) else "^NSEI"
    bench_series = await _get_benchmark_series(db, bench_sym)
    if not bench_series:
        bench_series = await _get_benchmark_series(db, "^NSEI")

    stats = await run_cpu_task(
        analyze_scheme_quant,
        analysis_series,
        bench_series,
        expense_ratio=row.expense_ratio,
        broad_category=row.broad_category,
        is_direct=(row.plan == "DIRECT"),
    )
    row.quant_score = stats.quant_score["total"]
    for k, col in (("1Y", "return_1y"), ("3Y", "return_3y"), ("5Y", "return_5y"), ("INCEPTION", "return_inception")):
        if stats.trailing_returns.get(k) is not None:
            setattr(row, col, stats.trailing_returns[k])
    if stats.risk_metrics.get("volatility_pct") is not None:
        row.volatility = stats.risk_metrics["volatility_pct"]
    row.details_json = {**(row.details_json or {}), "quant_computed_at": datetime.now(UTC).isoformat()}
    await db.commit()
    return True


async def _run_enrichment_worker() -> None:
    from app.database import AsyncSessionLocal

    async with httpx.AsyncClient(headers=HEADERS, follow_redirects=True, timeout=18.0) as client:
        while _enrich_deque:
            code = _enrich_deque.popleft()
            _enrich_queued_set.discard(code)
            _enrich_active_set.add(code)
            try:
                async with AsyncSessionLocal() as db:
                    ok = await enrich_single_scheme_summary(db, code, http_client=client)
                    if not ok:
                        _enrich_failed_until[code] = datetime.now(UTC) + timedelta(hours=ENRICH_RETRY_COOLDOWN_HOURS)
            except Exception as exc:
                if is_network_error(exc):
                    trip_wan_circuit(exc)
                    logger.info("Background TER/Quant enrichment paused (WAN offline) for %s", code)
                    break
                logger.warning("Background TER/Quant enrichment failed for %s: %s", code, exc)
                _enrich_failed_until[code] = datetime.now(UTC) + timedelta(hours=ENRICH_RETRY_COOLDOWN_HOURS)
            finally:
                _enrich_active_set.discard(code)
            # Gentle yield so incoming API traffic stays responsive
            await asyncio.sleep(0.05)


async def enqueue_screener_enrichment(
    db: AsyncSession,
    scheme_codes: list[str],
    *,
    start_worker: bool = True,
    max_codes: int = 200,
) -> dict[str, Any]:
    global _enrich_worker_task
    clean_codes = list(dict.fromkeys(c.strip() for c in scheme_codes if c and c.strip()))[:max_codes]
    if not clean_codes:
        return {"queued": [], "pending_codes": [], "refresh_interval_days": QUANT_REFRESH_INTERVAL_DAYS}

    rows_by_code = {
        r.scheme_code: r
        for r in (await db.execute(select(MfCatalog).where(MfCatalog.scheme_code.in_(clean_codes)))).scalars().all()
    }
    now = datetime.now(UTC)
    for k in [k for k, until in _enrich_failed_until.items() if until <= now]:
        _enrich_failed_until.pop(k, None)
    newly_queued: list[str] = []

    # Push visible schemes to the front of the queue in display order
    to_prioritize: list[str] = []
    for code in clean_codes:
        row = rows_by_code.get(code)
        if not row or _is_quant_fresh(row):
            continue
        failed_until = _enrich_failed_until.get(code)
        if failed_until and failed_until > now:
            continue
        if code in _enrich_active_set:
            continue
        if code in _enrich_queued_set:
            # Move already-queued visible code closer to front
            try:
                _enrich_deque.remove(code)
                to_prioritize.append(code)
            except ValueError:
                pass
            continue
        if len(_enrich_deque) + len(to_prioritize) >= ENRICH_MAX_QUEUE_SIZE:
            # Evict oldest item at tail so latest viewport schemes always get priority
            if _enrich_deque:
                evicted = _enrich_deque.pop()
                _enrich_queued_set.discard(evicted)
        to_prioritize.append(code)
        newly_queued.append(code)

    for code in reversed(to_prioritize):
        _enrich_deque.appendleft(code)
        _enrich_queued_set.add(code)

    if start_worker and _enrich_deque and (_enrich_worker_task is None or _enrich_worker_task.done()):
        _enrich_worker_task = asyncio.create_task(_run_enrichment_worker())

    pending = [c for c in clean_codes if (c in _enrich_active_set or c in _enrich_queued_set)]
    return {
        "queued": newly_queued,
        "pending_codes": pending,
        "refresh_interval_days": QUANT_REFRESH_INTERVAL_DAYS,
    }


async def prewarm_mf_research_scores(
    db: AsyncSession,
    *,
    batch_limit: int | None = None,
    http_client: httpx.AsyncClient | None = None,
) -> dict[str, Any]:
    """Nightly throttled pre-warmer: keeps held, watched & Direct+Growth schemes scored on a 30-day cadence."""
    from app.services.memory_profile import get_memory_limits

    limits = get_memory_limits()
    if batch_limit is None:
        batch_limit = limits.prewarm_mf_batch_limit
    started_at = datetime.now(UTC)
    held_codes = set(
        (
            await db.execute(
                select(Asset.symbol_or_amfi_code)
                .join(Transaction, Transaction.asset_id == Asset.id)
                .where(Asset.asset_class == "MF", Asset.symbol_or_amfi_code.is_not(None))
                .distinct()
            )
        ).scalars().all()
    )
    watch_codes = set((await db.execute(select(MfWatchlist.scheme_code))).scalars().all())
    priority_codes = list(dict.fromkeys(c for c in (list(held_codes) + list(watch_codes)) if c))

    targets: list[str] = []
    if priority_codes:
        prio_rows = (
            await db.execute(select(MfCatalog).where(MfCatalog.scheme_code.in_(priority_codes)))
        ).scalars().all()
        for r in prio_rows:
            if not _is_quant_fresh(r):
                targets.append(r.scheme_code)

    remaining = max(0, batch_limit - len(targets))
    if remaining > 0:
        dg_stmt = (
            select(MfCatalog)
            .where(
                MfCatalog.plan == "DIRECT",
                MfCatalog.option == "GROWTH",
                ~MfCatalog.scheme_name.ilike("%segregated portfolio%"),
                ~MfCatalog.scheme_name.ilike("%Fixed Maturity Plan%"),
                ~MfCatalog.scheme_name.ilike("% FMP %"),
                ~MfCatalog.scheme_name.ilike("%Fixed Term Plan%"),
            )
            .order_by(MfCatalog.return_3y.desc().nulls_last(), MfCatalog.scheme_name.asc())
        )
        dg_rows = (await db.execute(dg_stmt)).scalars().all()
        seen_set = set(targets)
        for r in dg_rows:
            if r.scheme_code in seen_set:
                continue
            if not _is_quant_fresh(r):
                targets.append(r.scheme_code)
                seen_set.add(r.scheme_code)
                if len(targets) >= batch_limit:
                    break

    enriched = 0
    failed = 0
    if is_wan_circuit_open():
        total = int((await db.execute(select(func.count(MfCatalog.id)))).scalar() or 0)
        return {"status": "SKIPPED_OFFLINE", "catalog_count": total, "message": "WAN offline (using local catalog)"}

    own_client = http_client is None
    client = http_client or httpx.AsyncClient(headers=HEADERS, follow_redirects=True, timeout=18.0)
    try:
        if own_client and len(targets) > 1:
            from app.database import AsyncSessionLocal

            sem = asyncio.Semaphore(limits.prewarm_mf_concurrency)

            async def _worker(code: str) -> str:
                async with sem:
                    try:
                        async with AsyncSessionLocal() as s_db:
                            ok = await enrich_single_scheme_summary(s_db, code, http_client=client)
                            if ok:
                                return "ok"
                            row_check = (
                                await s_db.execute(select(MfCatalog.details_json).where(MfCatalog.scheme_code == code))
                            ).scalar_one_or_none()
                            if isinstance(row_check, dict) and row_check.get("quant_no_data_at"):
                                return "no_data"
                            return "failed"
                    except Exception as exc:
                        logger.warning("Prewarm failed for %s: %s", code, exc)
                        return "failed"

            results = await asyncio.gather(*(_worker(c) for c in targets))
            enriched = sum(1 for r in results if r == "ok")
            failed = sum(1 for r in results if r == "failed")
        else:
            for code in targets:
                try:
                    ok = await enrich_single_scheme_summary(db, code, http_client=client)
                    if ok:
                        enriched += 1
                    else:
                        row_check = (
                            await db.execute(select(MfCatalog.details_json).where(MfCatalog.scheme_code == code))
                        ).scalar_one_or_none()
                        if not (isinstance(row_check, dict) and row_check.get("quant_no_data_at")):
                            failed += 1
                except Exception as exc:
                    logger.warning("Prewarm failed for %s: %s", code, exc)
                    failed += 1
                await asyncio.sleep(0.05)
    finally:
        if own_client:
            await client.aclose()

    db.add(
        SyncLog(
            source="MF_RESEARCH_PREWARM",
            status="SUCCESS" if failed < max(1, len(targets)) else "PARTIAL",
            assets_updated=enriched,
            prices_inserted=0,
            error_message=f"{failed} failed" if failed else None,
            started_at=started_at,
            finished_at=datetime.now(UTC),
        )
    )
    await db.commit()
    gc.collect()
    return {
        "targeted": len(targets),
        "enriched": enriched,
        "failed": failed,
        "refresh_interval_days": QUANT_REFRESH_INTERVAL_DAYS,
    }
