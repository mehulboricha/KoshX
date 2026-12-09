from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.database import get_db
from app.engine.tax_rules import get_fy, now_ist, today_ist

router = APIRouter(tags=["health"])


@router.get("/health")
async def health_check(db: AsyncSession = Depends(get_db)) -> dict:
    await db.execute(text("SELECT 1"))
    journal_mode = None
    if db.bind and db.bind.dialect.name == "sqlite":
        res = await db.execute(text("PRAGMA journal_mode;"))
        journal_mode = res.scalar_one_or_none()
    return {
        "status": "ok",
        "app": settings.app_name,
        "version": settings.app_version,
        "timezone": settings.timezone,
        "ist_now": now_ist().isoformat(),
        "current_fy": get_fy(today_ist()),
        "db_dialect": db.bind.dialect.name if db.bind else "unknown",
        "sqlite_journal_mode": journal_mode,
    }
