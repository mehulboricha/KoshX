from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Depends, Query, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import assert_holder_owned, get_current_user
from app.database import get_db
from app.models import User
from app.services.demo_seed import seed_demo_family_data
from app.services.portfolio import compute_dashboard_summary
from app.services.response_cache import serve_cached_json
from app.services.valuation_cache import compute_fy_end_snapshots, compute_pan_timeline

router = APIRouter(tags=["portfolio"])


@router.get("/portfolio/summary")
async def get_portfolio_summary(
    request: Request,
    holder_id: int | None = Query(default=None),
    liquid_only: bool = Query(default=False),
    timeframe: str = Query(default="ALL", pattern="^(1M|6M|1Y|3Y|5Y|ALL)$"),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    if holder_id is not None:
        await assert_holder_owned(db, holder_id, current_user.id)
    return await serve_cached_json(
        request,
        db,
        namespace="dashboard_summary",
        user_id=current_user.id,
        params={"holder_id": holder_id, "liquid_only": liquid_only, "timeframe": timeframe},
        compute_fn=lambda: compute_dashboard_summary(
            db,
            holder_id=holder_id,
            liquid_only=liquid_only,
            timeframe=timeframe,
            user_id=current_user.id,
        ),
    )


@router.get("/portfolio/pan-timeline")
async def get_pan_timeline(
    request: Request,
    start_date: date | None = Query(default=None),
    end_date: date | None = Query(default=None),
    timeframe: str = Query(default="ALL", pattern="^(1M|6M|1Y|3Y|5Y|ALL)$"),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    return await serve_cached_json(
        request,
        db,
        namespace="pan_timeline",
        user_id=current_user.id,
        params={"start_date": start_date, "end_date": end_date, "timeframe": timeframe},
        compute_fn=lambda: compute_pan_timeline(
            db,
            start_date=start_date,
            end_date=end_date,
            timeframe=timeframe,
            user_id=current_user.id,
        ),
    )


@router.get("/fy-snapshots")
async def get_fy_snapshots(
    request: Request,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    return await serve_cached_json(
        request,
        db,
        namespace="fy_snapshots",
        user_id=current_user.id,
        params={},
        compute_fn=lambda: compute_fy_end_snapshots(db, user_id=current_user.id),
    )


@router.post("/demo/seed")
async def run_demo_seed(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    return await seed_demo_family_data(db, user_id=current_user.id)
