from __future__ import annotations

import asyncio

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.api.deps import get_current_user, require_admin
from app.database import get_db, get_session_factory
from app.models import Asset, SyncLog, User
from app.services.auth import record_audit_log
from app.services.jobs import complete_job, create_job, fail_job, get_job, register_task, update_job
from app.services.price_sync import (
    _invalidate_dependent_gold_cache,
    parse_ibja_csv,
    sync_all_sources,
    upsert_price_points,
)
from app.services.response_cache import invalidate_response_cache, prewarm_portfolio_caches
from app.services.valuation_cache import ensure_valuation_cache

router = APIRouter(prefix="/sync", tags=["sync"])
_ACTIVE_SYNC_JOB_ID: str | None = None


@router.get("/status")
async def get_sync_status(
    _current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    has_nps_assets = (
        await db.execute(select(Asset.id).where(Asset.asset_class == "NPS").limit(1))
    ).scalar_one_or_none() is not None
    logs = (await db.execute(select(SyncLog).order_by(desc(SyncLog.id)).limit(30))).scalars().all()
    latest_by_source: dict[str, dict] = {}
    for log in logs:
        if log.source == "NPS" and not has_nps_assets:
            continue
        if log.source not in latest_by_source:
            latest_by_source[log.source] = {
                "source": log.source,
                "status": log.status,
                "assets_updated": log.assets_updated,
                "prices_inserted": log.prices_inserted,
                "error_message": log.error_message,
                "started_at": log.started_at.isoformat(),
                "finished_at": log.finished_at.isoformat() if log.finished_at else None,
            }
    return {
        "schedule": "Daily at 23:00 IST (Asia/Kolkata)",
        "sources": list(latest_by_source.values()),
        "recent_logs": [
            {
                "id": log_row.id,
                "source": log_row.source,
                "status": log_row.status,
                "assets_updated": log_row.assets_updated,
                "prices_inserted": log_row.prices_inserted,
                "error_message": log_row.error_message,
                "started_at": log_row.started_at.isoformat(),
                "finished_at": log_row.finished_at.isoformat() if log_row.finished_at else None,
            }
            for log_row in logs
            if (has_nps_assets or log_row.source != "NPS")
        ][:15],
    }


@router.post("/run")
async def trigger_sync(
    request: Request,
    sources: list[str] | None = Query(default=None),
    force: bool = Query(default=False),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    if force and current_user.role != "ADMIN":
        raise HTTPException(status_code=403, detail="Only administrators can force-bypass price sync cooldown")
    results = await sync_all_sources(db, sources=sources, force=force)
    await record_audit_log(
        db,
        "PRICE_SYNC_RUN",
        actor=current_user,
        request=request,
        details=f"Shared price sync (sources={sources or 'ALL'}, force={force})",
    )
    if any(int(r.get("prices_inserted", 0)) > 0 for r in results):
        await invalidate_response_cache(db, global_scope=True)
    else:
        await db.commit()
    return {"results": results}


async def _run_sync_job(
    job_id: str,
    session_factory: async_sessionmaker[AsyncSession],
    sources: list[str] | None,
    force: bool = False,
) -> None:
    try:
        async with session_factory() as db:
            def on_progress(stage: str, percent: int, processed: int, total: int, message: str) -> None:
                update_job(
                    job_id,
                    stage=stage,
                    percent=percent,
                    processed=processed,
                    total=total,
                    message=message,
                )

            results = await sync_all_sources(db, sources=sources, progress_cb=on_progress, force=force)
            total_inserted = sum(int(r.get("prices_inserted", 0)) for r in results)
            skipped = sum(1 for r in results if r.get("status") == "SKIPPED_COOLDOWN")
            if total_inserted > 0:
                update_job(
                    job_id,
                    stage="BUILDING_CACHE",
                    percent=90,
                    message=f"Inserted {total_inserted:,} new shared price points. Updating valuation cache...",
                )
                await ensure_valuation_cache(db)
                await invalidate_response_cache(db, global_scope=True)
                update_job(
                    job_id,
                    stage="WARMING_CACHE",
                    percent=96,
                    message="Pre-warming portfolio dashboard caches...",
                )
                await prewarm_portfolio_caches(db)
            if total_inserted == 0 and skipped > 0 and skipped == len(results):
                msg = "Shared prices already synced recently (cooldown active). Using latest shared NAVs."
            else:
                msg = f"Price sync completed ({total_inserted:,} new NAVs/prices stored in shared catalog)."
            complete_job(job_id, {"results": results}, message=msg)
    except Exception as exc:
        fail_job(job_id, str(exc))


@router.post("/run/start")
async def start_sync(
    request: Request,
    sources: list[str] | None = Query(default=None),
    force: bool = Query(default=False),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
    session_factory: async_sessionmaker[AsyncSession] = Depends(get_session_factory),
) -> dict:
    global _ACTIVE_SYNC_JOB_ID
    if force and current_user.role != "ADMIN":
        raise HTTPException(status_code=403, detail="Only administrators can force-bypass price sync cooldown")

    if _ACTIVE_SYNC_JOB_ID:
        active = get_job(_ACTIVE_SYNC_JOB_ID)
        if active and active.status == "RUNNING":
            return active.to_dict()

    job = create_job("PRICE_SYNC", message="Starting shared market price sync...")
    _ACTIVE_SYNC_JOB_ID = job.job_id
    await record_audit_log(
        db,
        "PRICE_SYNC_RUN",
        actor=current_user,
        request=request,
        details=f"Queued shared price sync (sources={sources or 'ALL'}, force={force})",
    )
    await db.commit()
    task = asyncio.create_task(_run_sync_job(job.job_id, session_factory, sources, force=force))
    register_task(job.job_id, task)
    return job.to_dict()


@router.get("/run/status/{job_id}")
async def get_sync_job_status(
    job_id: str,
    _current_user: User = Depends(get_current_user),
) -> dict:
    job = get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Sync job not found")
    return job.to_dict()


@router.post("/ibja-csv")
async def import_ibja_csv(
    file: UploadFile = File(...),
    is_per_10g: bool | None = Form(default=None),
    _admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> dict:
    content = (await file.read()).decode("utf-8-sig")
    points = parse_ibja_csv(content, is_per_10g=is_per_10g)
    if not points:
        return {"imported_points": 0, "assets_updated": 0}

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
        )
        db.add(ibja_bench)
        await db.flush()

    gold_assets = (
        await db.execute(select(Asset).where(Asset.asset_class.in_(["SGB", "PHYSICAL_GOLD"])))
    ).scalars().all()
    targets = [*gold_assets, ibja_bench]
    total_upserted = 0
    for asset in targets:
        total_upserted += await upsert_price_points(db, asset.id, points, "IBJA_CSV")
    if total_upserted > 0:
        earliest_pt = min(d for d, _ in points)
        await _invalidate_dependent_gold_cache(db, earliest_pt)
        await invalidate_response_cache(db, global_scope=True)
    else:
        await db.commit()
    return {"imported_points": len(points), "assets_updated": len(targets), "rows_upserted": total_upserted}
