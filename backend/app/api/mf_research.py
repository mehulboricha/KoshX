from __future__ import annotations

import datetime as dt
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import case, desc, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import assert_holder_owned, get_current_user, require_admin
from app.database import get_db
from app.engine.mf_research import compute_correlation_matrix, compute_stock_overlap, summarize_holdings_analytics
from app.engine.tax_rules import today_ist
from app.models import MfCatalog, MfWatchlist, SyncLog, User
from app.services.asset_classification import sync_mf_asset_allocations
from app.services.mf_research_svc import (
    QUANT_REFRESH_INTERVAL_DAYS,
    _enrich_active_set,
    _enrich_queued_set,
    _is_quant_fresh_ts,
    _serialize_catalog_projection,
    build_scheme_factsheet,
    compare_schemes_service,
    enqueue_screener_enrichment,
    ensure_scheme_catalog_row,
    get_current_held_mf_assets,
    parse_holdings_csv_or_json,
    run_scheme_backtest,
    sync_mf_research_catalog,
)
from app.services.portfolio import _load_price_series_map
from app.services.response_cache import get_or_compute_cached, invalidate_response_cache, serve_cached_json

router = APIRouter(prefix="/mf-research", tags=["mf-research"])


class BacktestRequest(BaseModel):
    mode: str = Field(default="SIP", pattern="^(SIP|LUMPSUM)$")
    amount: float = Field(default=10000.0, gt=0)
    start_date: dt.date
    end_date: dt.date | None = None
    step_up_pct: float = Field(default=0.0, ge=0.0, le=100.0)


class CompareRequest(BaseModel):
    scheme_codes: list[str] = Field(min_length=2, max_length=4)


class EnrichScreenerRequest(BaseModel):
    scheme_codes: list[str] = Field(min_length=1, max_length=200)


class EnrichFilteredRequest(BaseModel):
    q: str = ""
    broad_category: str = ""
    sebi_category: str = ""
    amc: str = ""
    plan: str = "DIRECT"
    option: str = "GROWTH"
    min_3y: float | None = None
    min_5y: float | None = None
    max_ter: float | None = None
    watchlist_only: bool = False
    held_only: bool = False
    holder_id: int | None = None
    exclude_closed_segregated: bool = True
    max_items: int = Field(default=150, ge=1, le=200)


class HoldingsImportRequest(BaseModel):
    raw_text: str = Field(min_length=5)
    as_of_date: dt.date | None = None
    source: str = "AMC_PORTFOLIO"


_CATALOG_SUMMARY_COLS = (
    MfCatalog.scheme_code,
    MfCatalog.isin_growth,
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
    MfCatalog.expense_ratio,
    MfCatalog.aum_cr,
    MfCatalog.fund_manager,
    MfCatalog.fund_rating,
    MfCatalog.crisil_rating,
    MfCatalog.inception_date,
    MfCatalog.portfolio_turnover,
    MfCatalog.quant_score,
    func.json_extract(MfCatalog.details_json, "$.full_scheme_name").label("full_scheme_name"),
    func.json_extract(MfCatalog.details_json, "$.option_label").label("option_label"),
    func.json_extract(MfCatalog.details_json, "$.quant_computed_at").label("quant_computed_at"),
    func.json_array_length(func.json_extract(MfCatalog.holdings_json, "$.holdings")).label("holdings_len"),
)


@router.get("/filters")
async def get_research_filters(
    broad_category: str = Query(default=""),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    bc = broad_category.strip()

    async def _compute_filters() -> dict[str, Any]:
        total = int((await db.execute(select(func.count(MfCatalog.id)))).scalar() or 0)
        amc_stmt = select(MfCatalog.amc).where(MfCatalog.amc.is_not(None))
        sebi_stmt = select(MfCatalog.sebi_category).where(MfCatalog.sebi_category.is_not(None))
        if bc:
            amc_stmt = amc_stmt.where(MfCatalog.broad_category == bc)
            sebi_stmt = sebi_stmt.where(MfCatalog.broad_category == bc)
        amcs = [r for r in (await db.execute(amc_stmt.distinct().order_by(MfCatalog.amc))).scalars().all() if r]
        broad_cats = [
            r
            for r in (
                await db.execute(
                    select(MfCatalog.broad_category)
                    .where(MfCatalog.broad_category.is_not(None))
                    .distinct()
                    .order_by(MfCatalog.broad_category)
                )
            ).scalars().all()
            if r
        ]
        sebi_cats = [
            r for r in (await db.execute(sebi_stmt.distinct().order_by(MfCatalog.sebi_category))).scalars().all() if r
        ]
        last_sync = (
            await db.execute(
                select(SyncLog)
                .where(SyncLog.source == "MF_RESEARCH_CATALOG", SyncLog.status == "SUCCESS")
                .order_by(desc(SyncLog.started_at))
                .limit(1)
            )
        ).scalar_one_or_none()
        return {
            "catalog_count": total,
            "last_synced_at": last_sync.started_at.isoformat() if last_sync and last_sync.started_at else None,
            "amcs": amcs,
            "broad_categories": broad_cats,
            "sebi_categories": sebi_cats,
        }

    base_data = await get_or_compute_cached(
        db,
        namespace="mf_research_filters",
        user_id=None,
        params={"broad_category": bc},
        compute_fn=_compute_filters,
    )
    watch_count = int(
        (await db.execute(select(func.count(MfWatchlist.id)).where(MfWatchlist.user_id == current_user.id))).scalar()
        or 0
    )
    return {**base_data, "watchlist_count": watch_count}


@router.post("/catalog/sync")
async def trigger_catalog_sync(
    force: bool = Query(default=False),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    if force and current_user.role != "ADMIN":
        # Allow non-admin force only if catalog is empty
        cnt = int((await db.execute(select(func.count(MfCatalog.id)))).scalar() or 0)
        if cnt > 0:
            raise HTTPException(status_code=403, detail="Only administrators can bypass catalog sync cooldown")
    res = await sync_mf_research_catalog(db, force=force)
    await invalidate_response_cache(db, global_scope=True, domains=("research",))
    return res


async def _build_filtered_screener_stmt(
    db: AsyncSession,
    user_id: int,
    *,
    q: str = "",
    broad_category: str = "",
    sebi_category: str = "",
    amc: str = "",
    plan: str = "DIRECT",
    option: str = "GROWTH",
    min_3y: float | None = None,
    min_5y: float | None = None,
    max_ter: float | None = None,
    watchlist_only: bool = False,
    held_only: bool = False,
    holder_id: int | None = None,
    exclude_closed_segregated: bool = True,
    columns: tuple[Any, ...] | None = None,
):
    if holder_id is not None:
        await assert_holder_owned(db, holder_id, user_id)
    held_assets = await get_current_held_mf_assets(db, user_id, holder_id=holder_id)
    held_codes = {a.symbol_or_amfi_code for a in held_assets if a.symbol_or_amfi_code}
    held_isins = {a.isin for a in held_assets if a.isin}
    watch_codes = set(
        (await db.execute(select(MfWatchlist.scheme_code).where(MfWatchlist.user_id == user_id))).scalars().all()
    )

    stmt = select(*(columns or _CATALOG_SUMMARY_COLS))
    if q.strip():
        like = f"%{q.strip()}%"
        stmt = stmt.where(
            or_(
                MfCatalog.scheme_name.ilike(like),
                MfCatalog.scheme_code.ilike(like),
                MfCatalog.amc.ilike(like),
                MfCatalog.sebi_category.ilike(like),
            )
        )
    if broad_category.strip():
        stmt = stmt.where(MfCatalog.broad_category == broad_category.strip())
    if sebi_category.strip():
        stmt = stmt.where(MfCatalog.sebi_category == sebi_category.strip())
    if amc.strip():
        stmt = stmt.where(MfCatalog.amc == amc.strip())
    if plan.strip() and plan.strip().upper() != "ALL":
        stmt = stmt.where(MfCatalog.plan == plan.strip().upper())
    if option.strip() and option.strip().upper() != "ALL":
        stmt = stmt.where(MfCatalog.option == option.strip().upper())
    if min_3y is not None:
        stmt = stmt.where(MfCatalog.return_3y >= min_3y)
    if min_5y is not None:
        stmt = stmt.where(MfCatalog.return_5y >= min_5y)
    if max_ter is not None:
        stmt = stmt.where(MfCatalog.expense_ratio.is_not(None), MfCatalog.expense_ratio <= max_ter)
    if watchlist_only:
        stmt = stmt.where(MfCatalog.scheme_code.in_(list(watch_codes) or ["__NONE__"]))
    if held_only:
        stmt = stmt.where(
            or_(
                MfCatalog.scheme_code.in_(list(held_codes) or ["__NONE__"]),
                MfCatalog.isin_growth.in_(list(held_isins) or ["__NONE__"]),
            )
        )
    if exclude_closed_segregated and not held_only and not q.strip():
        stmt = stmt.where(
            ~MfCatalog.scheme_name.ilike("%segregated portfolio%"),
            ~MfCatalog.scheme_name.ilike("%Fixed Maturity Plan%"),
            ~MfCatalog.scheme_name.ilike("% FMP %"),
            ~MfCatalog.scheme_name.ilike("%Fixed Term Plan%"),
        )
    return stmt, held_codes, held_isins, watch_codes


@router.get("/screener")
async def list_screener_schemes(
    q: str = Query(default=""),
    broad_category: str = Query(default=""),
    sebi_category: str = Query(default=""),
    amc: str = Query(default=""),
    plan: str = Query(default="DIRECT"),
    option: str = Query(default="GROWTH"),
    min_3y: float | None = Query(default=None),
    min_5y: float | None = Query(default=None),
    max_ter: float | None = Query(default=None),
    watchlist_only: bool = Query(default=False),
    held_only: bool = Query(default=False),
    holder_id: int | None = Query(default=None),
    exclude_closed_segregated: bool = Query(default=True),
    sort_by: str = Query(default="return_3y"),
    sort_dir: str = Query(default="desc"),
    limit: int = Query(default=60, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    stmt, held_codes, held_isins, watch_codes = await _build_filtered_screener_stmt(
        db,
        current_user.id,
        q=q,
        broad_category=broad_category,
        sebi_category=sebi_category,
        amc=amc,
        plan=plan,
        option=option,
        min_3y=min_3y,
        min_5y=min_5y,
        max_ter=max_ter,
        watchlist_only=watchlist_only,
        held_only=held_only,
        holder_id=holder_id,
        exclude_closed_segregated=exclude_closed_segregated,
    )

    count_stmt, _, _, _ = await _build_filtered_screener_stmt(
        db,
        current_user.id,
        q=q,
        broad_category=broad_category,
        sebi_category=sebi_category,
        amc=amc,
        plan=plan,
        option=option,
        min_3y=min_3y,
        min_5y=min_5y,
        max_ter=max_ter,
        watchlist_only=watchlist_only,
        held_only=held_only,
        holder_id=holder_id,
        exclude_closed_segregated=exclude_closed_segregated,
        columns=(MfCatalog.id, MfCatalog.quant_score),
    )
    count_subq = count_stmt.subquery()
    total_row = (
        await db.execute(
            select(
                func.count(),
                func.coalesce(func.sum(case((count_subq.c.quant_score.is_not(None), 1), else_=0)), 0),
            ).select_from(count_subq)
        )
    ).one()
    total = int(total_row[0] or 0)
    scored_count = int(total_row[1] or 0)

    sort_col_map = {
        "return_1y": MfCatalog.return_1y,
        "return_3y": MfCatalog.return_3y,
        "return_5y": MfCatalog.return_5y,
        "return_inception": MfCatalog.return_inception,
        "volatility": MfCatalog.volatility,
        "expense_ratio": MfCatalog.expense_ratio,
        "aum_cr": MfCatalog.aum_cr,
        "quant_score": MfCatalog.quant_score,
        "scheme_name": MfCatalog.scheme_name,
    }
    col = sort_col_map.get(sort_by, MfCatalog.return_3y)
    if sort_dir.lower() == "asc":
        stmt = stmt.order_by(col.asc().nulls_last(), MfCatalog.scheme_name.asc())
    else:
        stmt = stmt.order_by(col.desc().nulls_last(), MfCatalog.scheme_name.asc())

    rows = (await db.execute(stmt.offset(offset).limit(limit))).all()
    items = [
        _serialize_catalog_projection(
            r,
            is_held=(r.scheme_code in held_codes or (r.isin_growth in held_isins if r.isin_growth else False)),
            is_watched=(r.scheme_code in watch_codes),
        )
        for r in rows
    ]
    return {
        "total": total,
        "scored_count": scored_count,
        "items": items,
        "refresh_interval_days": QUANT_REFRESH_INTERVAL_DAYS,
    }


@router.post("/screener/enrich")
async def enqueue_screener_scores(
    payload: EnrichScreenerRequest,
    _current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    return await enqueue_screener_enrichment(db, payload.scheme_codes)


@router.post("/screener/enrich-filtered")
async def enqueue_filtered_screener_scores(
    payload: EnrichFilteredRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    stmt, _, _, _ = await _build_filtered_screener_stmt(
        db,
        current_user.id,
        q=payload.q,
        broad_category=payload.broad_category,
        sebi_category=payload.sebi_category,
        amc=payload.amc,
        plan=payload.plan,
        option=payload.option,
        min_3y=payload.min_3y,
        min_5y=payload.min_5y,
        max_ter=payload.max_ter,
        watchlist_only=payload.watchlist_only,
        held_only=payload.held_only,
        holder_id=payload.holder_id,
        exclude_closed_segregated=payload.exclude_closed_segregated,
        columns=(
            MfCatalog.scheme_code,
            MfCatalog.quant_score,
            func.json_extract(MfCatalog.details_json, "$.quant_computed_at").label("quant_computed_at"),
        ),
    )
    matching = (
        await db.execute(
            stmt.order_by(MfCatalog.return_3y.desc().nulls_last(), MfCatalog.scheme_name.asc())
        )
    ).all()
    stale_codes = [
        r.scheme_code for r in matching if not _is_quant_fresh_ts(r.quant_score, r.quant_computed_at)
    ][: payload.max_items]
    enq = await enqueue_screener_enrichment(db, stale_codes, max_codes=payload.max_items)
    return {
        **enq,
        "total_matching": len(matching),
        "target_codes": stale_codes,
    }


@router.get("/screener/enrich-status")
async def get_screener_enrich_status(
    codes: str = Query(default=""),
    holder_id: int | None = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    clean_codes = list(dict.fromkeys(c.strip() for c in codes.split(",") if c.strip()))[:200]
    if not clean_codes:
        return {"pending_codes": [], "items": [], "refresh_interval_days": QUANT_REFRESH_INTERVAL_DAYS}
    if holder_id is not None:
        await assert_holder_owned(db, holder_id, current_user.id)
    held_assets = await get_current_held_mf_assets(db, current_user.id, holder_id=holder_id)
    held_codes = {a.symbol_or_amfi_code for a in held_assets if a.symbol_or_amfi_code}
    held_isins = {a.isin for a in held_assets if a.isin}
    watch_codes = set(
        (await db.execute(select(MfWatchlist.scheme_code).where(MfWatchlist.user_id == current_user.id))).scalars().all()
    )
    rows = (await db.execute(select(*_CATALOG_SUMMARY_COLS).where(MfCatalog.scheme_code.in_(clean_codes)))).all()
    items = [
        _serialize_catalog_projection(
            r,
            is_held=(r.scheme_code in held_codes or (r.isin_growth in held_isins if r.isin_growth else False)),
            is_watched=(r.scheme_code in watch_codes),
        )
        for r in rows
    ]
    pending = [c for c in clean_codes if (c in _enrich_active_set or c in _enrich_queued_set)]
    return {"pending_codes": pending, "items": items, "refresh_interval_days": QUANT_REFRESH_INTERVAL_DAYS}


@router.get("/schemes/{scheme_code}")
async def get_scheme_factsheet(
    scheme_code: str,
    refresh: bool = Query(default=False),
    holder_id: int | None = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    if holder_id is not None:
        await assert_holder_owned(db, holder_id, current_user.id)
    res = await build_scheme_factsheet(
        db,
        scheme_code.strip(),
        current_user.id,
        holder_id=holder_id,
        refresh=refresh,
    )
    if "error" in res:
        raise HTTPException(status_code=404, detail=res["error"])
    watch_rows = (
        await db.execute(
            select(MfWatchlist.scheme_code).where(MfWatchlist.user_id == current_user.id)
        )
    ).scalars().all()
    watch_set = set(watch_rows)
    res["scheme"]["is_watched"] = scheme_code.strip() in watch_set
    for p in res.get("category_peers") or []:
        p["is_watched"] = p.get("scheme_code") in watch_set
    return res


@router.post("/schemes/{scheme_code}/backtest")
async def backtest_scheme(
    scheme_code: str,
    payload: BacktestRequest,
    _current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    end_dt = payload.end_date or today_ist()
    res = await run_scheme_backtest(
        db,
        scheme_code.strip(),
        mode=payload.mode,
        amount=payload.amount,
        start_date=payload.start_date,
        end_date=end_dt,
        step_up_pct=payload.step_up_pct,
    )
    if "error" in res:
        raise HTTPException(status_code=400, detail=res["error"])
    return res


@router.post("/schemes/{scheme_code}/holdings")
async def import_scheme_holdings(
    scheme_code: str,
    payload: HoldingsImportRequest,
    _admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    row = await ensure_scheme_catalog_row(db, scheme_code.strip())
    if not row:
        raise HTTPException(status_code=404, detail="Scheme not found")
    parsed = parse_holdings_csv_or_json(payload.raw_text)
    if not parsed:
        raise HTTPException(
            status_code=400,
            detail="Could not parse any stock rows. Expected CSV/JSON with Name, Weight (%), and optional ISIN, Sector, PE.",
        )
    as_of = (payload.as_of_date or today_ist()).isoformat()
    row.holdings_json = {
        "as_of_date": as_of,
        "source": payload.source.strip() or "AMC_PORTFOLIO",
        "holdings": parsed,
    }
    await db.commit()
    await sync_mf_asset_allocations(db)
    summary = summarize_holdings_analytics(parsed)
    summary["as_of_date"] = as_of
    summary["source"] = row.holdings_json["source"]
    return summary


@router.post("/compare")
async def compare_schemes(
    payload: CompareRequest,
    _current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    res = await compare_schemes_service(db, payload.scheme_codes)
    if "error" in res:
        raise HTTPException(status_code=400, detail=res["error"])
    return res


@router.get("/portfolio-overlap")
async def get_held_portfolio_overlap(
    request: Request,
    holder_id: int | None = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    if holder_id is not None:
        await assert_holder_owned(db, holder_id, current_user.id)

    async def _compute() -> dict[str, Any]:
        held_assets = await get_current_held_mf_assets(db, current_user.id, holder_id=holder_id)
        if len(held_assets) < 2:
            return {"schemes": [], "correlation": {"keys": [], "matrix": []}, "stock_overlap_matrix": []}

        pmap = await _load_price_series_map(db, {a.id for a in held_assets})
        series_by_code: dict[str, Any] = {}
        schemes: list[dict[str, Any]] = []
        for a in held_assets[:10]:
            s = pmap.get(a.id)
            if s and s.dates:
                series_by_code[a.symbol_or_amfi_code] = s
                schemes.append({"scheme_code": a.symbol_or_amfi_code, "scheme_name": a.name})

        corr = compute_correlation_matrix(series_by_code)
        cats = {
            c.scheme_code: c
            for c in (
                await db.execute(
                    select(MfCatalog).where(MfCatalog.scheme_code.in_([s["scheme_code"] for s in schemes]))
                )
            ).scalars().all()
        }
        ov_mat: list[list[float | None]] = []
        for s1 in schemes:
            row_ov: list[float | None] = []
            c1 = cats.get(s1["scheme_code"])
            h1 = (c1.holdings_json or {}).get("holdings") or [] if c1 else []
            for s2 in schemes:
                if s1["scheme_code"] == s2["scheme_code"]:
                    row_ov.append(100.0 if h1 else None)
                    continue
                c2 = cats.get(s2["scheme_code"])
                h2 = (c2.holdings_json or {}).get("holdings") or [] if c2 else []
                if h1 and h2:
                    row_ov.append(compute_stock_overlap(h1, h2)["overlap_pct"])
                else:
                    row_ov.append(None)
            ov_mat.append(row_ov)

        return {"schemes": schemes, "correlation": corr, "stock_overlap_matrix": ov_mat}

    return await serve_cached_json(
        request,
        db,
        namespace="mf_portfolio_overlap",
        user_id=current_user.id,
        params={"holder_id": holder_id},
        compute_fn=_compute,
    )


@router.post("/watchlist/{scheme_code}")
async def add_to_watchlist(
    scheme_code: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    code = scheme_code.strip()
    existing = (
        await db.execute(
            select(MfWatchlist).where(MfWatchlist.user_id == current_user.id, MfWatchlist.scheme_code == code)
        )
    ).scalar_one_or_none()
    if not existing:
        db.add(MfWatchlist(user_id=current_user.id, scheme_code=code))
        await db.commit()
    return {"watched": True, "scheme_code": code}


@router.delete("/watchlist/{scheme_code}")
async def remove_from_watchlist(
    scheme_code: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    code = scheme_code.strip()
    existing = (
        await db.execute(
            select(MfWatchlist).where(MfWatchlist.user_id == current_user.id, MfWatchlist.scheme_code == code)
        )
    ).scalar_one_or_none()
    if existing:
        await db.delete(existing)
        await db.commit()
    return {"watched": False, "scheme_code": code}
