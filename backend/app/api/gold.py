from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import assert_holder_owned, get_current_user
from app.database import get_db
from app.models import User
from app.services.portfolio import compute_gold_summary
from app.services.response_cache import serve_cached_json

router = APIRouter(prefix="/gold", tags=["gold"])


@router.get("/summary")
async def get_gold_summary(
    request: Request,
    holder_id: int | None = Query(default=None),
    timeframe: str = Query(default="ALL", pattern="^(1M|3M|6M|1Y|3Y|5Y|ALL)$"),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    if holder_id is not None:
        await assert_holder_owned(db, holder_id, current_user.id)
    return await serve_cached_json(
        request,
        db,
        namespace="gold_summary",
        user_id=current_user.id,
        params={"holder_id": holder_id, "timeframe": timeframe},
        compute_fn=lambda: compute_gold_summary(
            db, holder_id=holder_id, timeframe=timeframe, user_id=current_user.id
        ),
    )
