from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import assert_holder_owned, get_current_user
from app.database import get_db
from app.models import Asset, User
from app.services.portfolio import (
    compute_ltcg_harvesting,
    compute_mf_deep_dive,
    compute_mf_holdings_with_groups,
)
from app.services.response_cache import serve_cached_json

router = APIRouter(prefix="/mutual-funds", tags=["mutual-funds"])


@router.get("/holdings")
async def get_mf_holdings(
    request: Request,
    holder_id: int | None = Query(default=None),
    include_exited: bool = Query(default=True),
    include_equity: bool = Query(default=False),
    timeframe: str = Query(default="ALL", pattern="^(1M|3M|6M|1Y|3Y|5Y|ALL)$"),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    if holder_id is not None:
        await assert_holder_owned(db, holder_id, current_user.id)
    return await serve_cached_json(
        request,
        db,
        namespace="mf_holdings",
        user_id=current_user.id,
        params={
            "holder_id": holder_id,
            "include_exited": include_exited,
            "include_equity": include_equity,
            "timeframe": timeframe,
        },
        compute_fn=lambda: compute_mf_holdings_with_groups(
            db,
            holder_id=holder_id,
            include_exited=include_exited,
            include_equity=include_equity,
            user_id=current_user.id,
            timeframe=timeframe,
        ),
    )


@router.get("/ltcg-harvesting")
async def get_ltcg_harvesting(
    request: Request,
    holder_id: int | None = Query(default=None),
    upcoming_days: int = Query(default=60, ge=1, le=365),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    if holder_id is not None:
        await assert_holder_owned(db, holder_id, current_user.id)
    return await serve_cached_json(
        request,
        db,
        namespace="ltcg_harvesting",
        user_id=current_user.id,
        params={"holder_id": holder_id, "upcoming_days": upcoming_days},
        compute_fn=lambda: compute_ltcg_harvesting(
            db,
            holder_id=holder_id,
            upcoming_days=upcoming_days,
            user_id=current_user.id,
        ),
    )


@router.get("/{asset_id}/deep-dive")
async def get_mf_deep_dive(
    request: Request,
    asset_id: int,
    holder_id: int | None = Query(default=None),
    benchmark: str = Query(default="^NSEI"),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    if holder_id is not None:
        await assert_holder_owned(db, holder_id, current_user.id)
    exists_id = (await db.execute(select(Asset.id).where(Asset.id == asset_id))).scalar_one_or_none()
    if exists_id is None:
        raise HTTPException(status_code=404, detail="Mutual fund asset not found")
    return await serve_cached_json(
        request,
        db,
        namespace="mf_deep_dive",
        user_id=current_user.id,
        params={"asset_id": asset_id, "holder_id": holder_id, "benchmark": benchmark},
        compute_fn=lambda: compute_mf_deep_dive(
            db,
            asset_id=asset_id,
            holder_id=holder_id,
            benchmark_symbol=benchmark,
            user_id=current_user.id,
        ),
        persist=True,
    )
