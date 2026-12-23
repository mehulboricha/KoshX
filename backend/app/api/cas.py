from __future__ import annotations

import asyncio

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.api.deps import assert_holder_owned, get_current_user
from app.database import get_db, get_session_factory
from app.models import User
from app.services.cas_importer import import_cas_payload
from app.services.jobs import complete_job, create_job, fail_job, get_job, register_task, update_job
from app.services.valuation_cache import ensure_valuation_cache

router = APIRouter(prefix="/cas", tags=["cas"])


@router.post("/import")
async def import_cas(
    file: UploadFile = File(...),
    fallback_holder_id: int | None = Form(default=None),
    password: str | None = Form(default=None),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    if fallback_holder_id is not None:
        await assert_holder_owned(db, fallback_holder_id, current_user.id)
    filename = file.filename or "cas.csv"
    raw_bytes = await file.read()
    try:
        return await import_cas_payload(
            db,
            raw_bytes,
            filename,
            fallback_holder_id=fallback_holder_id,
            pdf_password=password,
            user_id=current_user.id,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


async def _run_cas_import_job(
    job_id: str,
    session_factory: async_sessionmaker[AsyncSession],
    raw_bytes: bytes,
    filename: str,
    fallback_holder_id: int | None,
    password: str | None,
    user_id: int,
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

            res = await import_cas_payload(
                db,
                raw_bytes,
                filename,
                fallback_holder_id=fallback_holder_id,
                pdf_password=password,
                progress_cb=on_progress,
                user_id=user_id,
            )
            imported = int(res.get("transactions_imported", 0))
            if imported > 0:
                update_job(
                    job_id,
                    stage="BUILDING_CACHE",
                    percent=82,
                    message=f"Imported {imported:,} new transactions. Updating historical portfolio cache...",
                )
                await ensure_valuation_cache(db)
                done_msg = (
                    f"Imported {imported:,} new transactions "
                    f"({res.get('skipped_duplicates', 0):,} duplicates skipped)."
                )
            else:
                done_msg = (
                    f"No new transactions imported "
                    f"({res.get('skipped_duplicates', 0):,} duplicates, "
                    f"{res.get('skipped_ignored', 0):,} ignored). Portfolio cache untouched."
                )
            complete_job(job_id, res, message=done_msg)
    except Exception as exc:
        fail_job(job_id, str(exc))


@router.post("/import/start")
async def start_cas_import(
    file: UploadFile = File(...),
    fallback_holder_id: int | None = Form(default=None),
    password: str | None = Form(default=None),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
    session_factory: async_sessionmaker[AsyncSession] = Depends(get_session_factory),
) -> dict:
    if fallback_holder_id is not None:
        await assert_holder_owned(db, fallback_holder_id, current_user.id)
    filename = file.filename or "cas.csv"
    raw_bytes = await file.read()
    job = create_job("CAS_IMPORT", message=f"Queued {filename}...", user_id=current_user.id)
    task = asyncio.create_task(
        _run_cas_import_job(
            job.job_id,
            session_factory,
            raw_bytes,
            filename,
            fallback_holder_id,
            password,
            current_user.id,
        )
    )
    register_task(job.job_id, task)
    return job.to_dict()


@router.get("/import/status/{job_id}")
async def get_cas_import_status(
    job_id: str,
    current_user: User = Depends(get_current_user),
) -> dict:
    job = get_job(job_id)
    if not job or (job.user_id is not None and job.user_id != current_user.id):
        raise HTTPException(status_code=404, detail="Import job not found")
    return job.to_dict()
