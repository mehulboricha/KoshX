from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import delete, desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.auth import _set_session_cookie, _user_out
from app.api.deps import require_admin, resolve_session_users
from app.database import get_db
from app.models import AuditLog, DailyValuationCache, Holder, User
from app.services.auth import (
    create_user_session_token,
    get_or_create_session_secret,
    hash_password,
    record_audit_log,
)

router = APIRouter(prefix="/admin", tags=["admin"])


class AdminUserCreate(BaseModel):
    email: str = Field(min_length=3, max_length=255)
    name: str = Field(min_length=1, max_length=120)
    password: str = Field(min_length=8, max_length=256)
    role: str = Field(default="USER", pattern="^(ADMIN|USER)$")
    is_active: bool = True


class AdminUserUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    email: str | None = Field(default=None, min_length=3, max_length=255)
    role: str | None = Field(default=None, pattern="^(ADMIN|USER)$")
    is_active: bool | None = None
    password: str | None = Field(default=None, min_length=8, max_length=256)


@router.get("/users")
async def list_users(
    _admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> list[dict[str, Any]]:
    users = (await db.execute(select(User).order_by(User.id))).scalars().all()
    counts = dict(
        (
            await db.execute(select(Holder.user_id, func.count(Holder.id)).group_by(Holder.user_id))
        ).all()
    )
    out = []
    for u in users:
        row = _user_out(u)
        row["holder_count"] = int(counts.get(u.id, 0))
        out.append(row)
    return out


@router.post("/users", status_code=201)
async def create_user(
    payload: AdminUserCreate,
    request: Request,
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    email = payload.email.strip().lower()
    if "@" not in email:
        raise HTTPException(status_code=422, detail="Invalid email address")

    dup = (await db.execute(select(User).where(User.email == email))).scalar_one_or_none()
    if dup:
        raise HTTPException(status_code=409, detail=f"User with email {email} already exists")

    user = User(
        email=email,
        name=payload.name.strip(),
        password_hash=hash_password(payload.password),
        role=payload.role,
        is_active=payload.is_active,
    )
    db.add(user)
    await db.flush()
    await record_audit_log(
        db,
        "USER_CREATED",
        actor=admin,
        target=user,
        request=request,
        details=f"Created user with role={user.role}, active={user.is_active}",
    )
    await db.commit()
    await db.refresh(user)
    row = _user_out(user)
    row["holder_count"] = 0
    return row


@router.patch("/users/{user_id}")
async def update_user(
    user_id: int,
    payload: AdminUserUpdate,
    request: Request,
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    user = await db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    updates = payload.model_dump(exclude_unset=True)
    if user.id == admin.id:
        if updates.get("is_active") is False:
            raise HTTPException(status_code=400, detail="You cannot disable your own admin account")
        if updates.get("role") and updates["role"] != "ADMIN":
            raise HTTPException(status_code=400, detail="You cannot demote your own admin account")

    if "email" in updates and updates["email"]:
        new_email = updates["email"].strip().lower()
        if "@" not in new_email:
            raise HTTPException(status_code=422, detail="Invalid email address")
        dup = (
            await db.execute(select(User).where(User.email == new_email, User.id != user.id))
        ).scalar_one_or_none()
        if dup:
            raise HTTPException(status_code=409, detail=f"Email {new_email} is already in use")
        user.email = new_email

    if "name" in updates and updates["name"]:
        user.name = updates["name"].strip()
    if "role" in updates and updates["role"]:
        user.role = updates["role"]
    if "is_active" in updates and updates["is_active"] is not None:
        user.is_active = bool(updates["is_active"])
    if "password" in updates and updates["password"]:
        user.password_hash = hash_password(updates["password"])
        user.token_version += 1

    action = "USER_UPDATED"
    if "is_active" in updates and len(updates) == 1:
        action = "USER_ENABLED" if user.is_active else "USER_DISABLED"
    elif "password" in updates:
        action = "ADMIN_PASSWORD_RESET"
    await record_audit_log(
        db,
        action,
        actor=admin,
        target=user,
        request=request,
        details=f"Updated fields: {', '.join(sorted(k for k in updates if k != 'password') + (['password'] if 'password' in updates else []))}",
    )
    await db.commit()
    await db.refresh(user)
    holder_count = int(
        (await db.execute(select(func.count(Holder.id)).where(Holder.user_id == user.id))).scalar() or 0
    )
    row = _user_out(user)
    row["holder_count"] = holder_count
    return row


@router.post("/users/{user_id}/reset-2fa")
async def admin_reset_user_2fa(
    user_id: int,
    request: Request,
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    user = await db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    user.totp_enabled = False
    user.totp_secret = None
    user.totp_pending_secret = None
    user.backup_codes_json = None
    await record_audit_log(
        db,
        "ADMIN_RESET_2FA",
        actor=admin,
        target=user,
        request=request,
        details="Admin cleared 2FA and backup codes",
    )
    await db.commit()
    return {"reset": True, "user_id": user.id}


@router.delete("/users/{user_id}", status_code=204)
async def delete_user(
    user_id: int,
    request: Request,
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> None:
    if user_id == admin.id:
        raise HTTPException(status_code=400, detail="You cannot delete your own admin account")
    user = await db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    target_email = user.email
    holder_ids = list(
        (await db.execute(select(Holder.id).where(Holder.user_id == user_id))).scalars().all()
    )
    await record_audit_log(
        db,
        "USER_DELETED",
        actor=admin,
        target_email=target_email,
        request=request,
        details=f"Deleted user {target_email} (id={user_id}) and owned portfolio records",
    )
    if holder_ids:
        await db.execute(delete(DailyValuationCache).where(DailyValuationCache.holder_id.in_(holder_ids)))
    await db.delete(user)
    await db.commit()


@router.post("/users/{user_id}/impersonate")
async def impersonate_user(
    user_id: int,
    request: Request,
    response: Response,
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    if user_id == admin.id:
        raise HTTPException(status_code=400, detail="You are already logged in as this user")
    target = await db.get(User, user_id)
    if not target:
        raise HTTPException(status_code=404, detail="User not found")
    if not target.is_active:
        raise HTTPException(status_code=400, detail="Enable this user before impersonating")

    await record_audit_log(
        db,
        "IMPERSONATE_START",
        actor=admin,
        target=target,
        request=request,
        details=f"Admin started impersonating {target.email}",
    )
    await db.commit()
    secret = await get_or_create_session_secret(db)
    token = create_user_session_token(target, secret, impersonator_id=admin.id)
    _set_session_cookie(response, token, request)
    return {
        "impersonating": True,
        "user": _user_out(target),
        "impersonator": _user_out(admin),
    }


@router.post("/impersonation/stop")
async def stop_impersonation(
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    target, impersonator = await resolve_session_users(request, db)
    if not impersonator:
        raise HTTPException(status_code=400, detail="Not currently impersonating any user")

    await record_audit_log(
        db,
        "IMPERSONATE_STOP",
        actor=impersonator,
        target=target,
        request=request,
        details=f"Admin returned from impersonating {target.email if target else 'user'}",
    )
    await db.commit()
    secret = await get_or_create_session_secret(db)
    token = create_user_session_token(impersonator, secret, impersonator_id=None)
    _set_session_cookie(response, token, request)
    return {"impersonating": False, "user": _user_out(impersonator)}


@router.get("/audit-logs")
async def list_audit_logs(
    limit: int = Query(default=100, ge=1, le=500),
    action: str | None = Query(default=None),
    _admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> list[dict[str, Any]]:
    stmt = select(AuditLog).order_by(desc(AuditLog.id)).limit(limit)
    if action:
        stmt = stmt.where(AuditLog.action == action)
    rows = (await db.execute(stmt)).scalars().all()
    return [
        {
            "id": r.id,
            "actor_user_id": r.actor_user_id,
            "actor_email": r.actor_email,
            "target_user_id": r.target_user_id,
            "target_email": r.target_email,
            "action": r.action,
            "ip_address": r.ip_address,
            "user_agent": r.user_agent,
            "details": r.details,
            "created_at": r.created_at.isoformat() if r.created_at else None,
        }
        for r in rows
    ]
