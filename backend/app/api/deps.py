from __future__ import annotations

from fastapi import Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models import Holder, User
from app.services.auth import (
    SESSION_COOKIE_NAME,
    get_or_create_session_secret,
    verify_signed_token,
)


async def resolve_session_users(
    request: Request,
    db: AsyncSession,
) -> tuple[User | None, User | None]:
    token = request.cookies.get(SESSION_COOKIE_NAME)
    if not token:
        return None, None
    secret = await get_or_create_session_secret(db)
    payload = verify_signed_token(token, secret)
    if not payload or payload.get("kind") != "session":
        return None, None
    try:
        uid = int(payload["uid"])
        tv = int(payload["tv"])
    except (KeyError, TypeError, ValueError):
        return None, None

    user = await db.get(User, uid)
    if not user or not user.is_active or user.token_version != tv:
        return None, None

    impersonator: User | None = None
    imp_raw = payload.get("imp")
    if imp_raw is not None:
        try:
            imp_id = int(imp_raw)
        except (TypeError, ValueError):
            return None, None
        imp_user = await db.get(User, imp_id)
        if not imp_user or not imp_user.is_active or imp_user.role != "ADMIN":
            return None, None
        impersonator = imp_user

    return user, impersonator


async def get_current_user(
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> User:
    user, impersonator = await resolve_session_users(request, db)
    if not user:
        raise HTTPException(status_code=401, detail="Authentication required")
    request.state.current_user_id = user.id
    request.state.impersonator_id = impersonator.id if impersonator else None
    return user


async def require_admin(
    current_user: User = Depends(get_current_user),
) -> User:
    if current_user.role != "ADMIN":
        raise HTTPException(status_code=403, detail="Admin privileges required")
    return current_user


async def get_user_holder_ids(db: AsyncSession, user_id: int) -> list[int]:
    rows = (
        await db.execute(select(Holder.id).where(Holder.user_id == user_id).order_by(Holder.id))
    ).scalars().all()
    return list(rows)


async def assert_holder_owned(db: AsyncSession, holder_id: int, user_id: int) -> Holder:
    holder = (
        await db.execute(
            select(Holder).where(Holder.id == holder_id, Holder.user_id == user_id)
        )
    ).scalar_one_or_none()
    if not holder:
        raise HTTPException(status_code=404, detail="Holder not found")
    return holder
