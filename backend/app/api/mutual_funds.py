from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import assert_holder_owned, get_current_user
from app.database import get_db
from app.models import User
from app.services.portfolio import (
    compute_ltcg_harvesting,
    compute_mf_deep_dive,
    compute_mf_holdings,
)

router = APIRouter(prefix="/mutual-funds", tags=["mutual-funds"])


@router.get("/holdings")
async def get_mf_holdings(
    holder_id: int | None = Query(default=None),
    include_exited: bool = Query(default=True),
    include_equity: bool = Query(default=False),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    if holder_id is not None:
        await assert_holder_owned(db, holder_id, current_user.id)
    rows = await compute_mf_holdings(
        db,
        holder_id=holder_id,
        include_exited=include_exited,
        include_equity=include_equity,
        user_id=current_user.id,
    )
    return {"holdings": rows}


@router.get("/ltcg-harvesting")
async def get_ltcg_harvesting(
    holder_id: int | None = Query(default=None),
    upcoming_days: int = Query(default=60, ge=1, le=365),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    if holder_id is not None:
        await assert_holder_owned(db, holder_id, current_user.id)
    return await compute_ltcg_harvesting(
        db,
        holder_id=holder_id,
        upcoming_days=upcoming_days,
        user_id=current_user.id,
    )


@router.get("/{asset_id}/deep-dive")
async def get_mf_deep_dive(
    asset_id: int,
    holder_id: int | None = Query(default=None),
    benchmark: str = Query(default="^NSEI"),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    if holder_id is not None:
        await assert_holder_owned(db, holder_id, current_user.id)
    data = await compute_mf_deep_dive(
        db,
        asset_id=asset_id,
        holder_id=holder_id,
        benchmark_symbol=benchmark,
        user_id=current_user.id,
    )
    if not data:
        raise HTTPException(status_code=404, detail="Mutual fund asset not found")
    return data
