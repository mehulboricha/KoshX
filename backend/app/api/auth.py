from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, resolve_session_users
from app.database import get_db
from app.models import User
from app.models.cache import AppSetting
from app.services.auth import (
    SESSION_COOKIE_NAME,
    SESSION_TTL_SECONDS,
    auth_rate_limiter,
    build_otpauth_uri,
    cookie_secure_for_request,
    create_2fa_challenge_token,
    create_user_session_token,
    extract_client_ip,
    generate_backup_codes,
    generate_totp_secret,
    get_or_create_session_secret,
    hash_password,
    record_audit_log,
    render_qr_svg_data_uri,
    verify_and_consume_backup_code,
    verify_password,
    verify_signed_token,
    verify_totp_code,
)

router = APIRouter(prefix="/auth", tags=["auth"])


class InitialSetupRequest(BaseModel):
    email: str = Field(min_length=3, max_length=255)
    name: str = Field(min_length=1, max_length=120)
    password: str = Field(min_length=8, max_length=256)


class LoginRequest(BaseModel):
    email: str = Field(min_length=3, max_length=255)
    password: str = Field(min_length=1, max_length=256)


class Verify2faRequest(BaseModel):
    challenge_token: str = Field(min_length=10)
    code: str = Field(min_length=4, max_length=32)


class ChangePasswordRequest(BaseModel):
    current_password: str = Field(min_length=1, max_length=256)
    new_password: str = Field(min_length=8, max_length=256)


class TwoFaPasswordRequest(BaseModel):
    password: str = Field(min_length=1, max_length=256)


class TwoFaConfirmRequest(BaseModel):
    code: str = Field(min_length=6, max_length=16)


class TwoFaDisableRequest(BaseModel):
    password: str = Field(min_length=1, max_length=256)
    code: str = Field(min_length=4, max_length=32)


class UpdateProfileRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    email: str | None = Field(default=None, min_length=3, max_length=255)


class UserPinSetupRequest(BaseModel):
    pin: str = Field(min_length=6, max_length=6)
    password: str = Field(min_length=1, max_length=256)


class UserPinVerifyRequest(BaseModel):
    pin: str = Field(min_length=6, max_length=6)


class UserPinDisableRequest(BaseModel):
    password: str | None = Field(default=None, max_length=256)
    pin: str | None = Field(default=None, max_length=12)


def _normalize_identifier(raw: str) -> str:
    ident = raw.strip().lower()
    if len(ident) < 3 or any(ch.isspace() for ch in ident):
        raise HTTPException(
            status_code=422,
            detail="Username or email must be at least 3 characters with no spaces",
        )
    return ident


def _pin_setting_key(user_id: int) -> str:
    return f"user_pin_lock:u{user_id}"


async def _is_user_pin_enabled(db: AsyncSession, user_id: int) -> bool:
    row = await db.get(AppSetting, _pin_setting_key(user_id))
    return bool(row and isinstance(row.value_json, dict) and row.value_json.get("enabled") and row.value_json.get("pin_hash"))


def _user_out(user: User, *, pin_enabled: bool = False) -> dict[str, Any]:
    return {
        "id": user.id,
        "email": user.email,
        "name": user.name,
        "role": user.role,
        "is_active": user.is_active,
        "totp_enabled": user.totp_enabled,
        "pin_enabled": pin_enabled,
        "backup_codes_remaining": len(user.backup_codes_json or []),
        "last_login_at": user.last_login_at.isoformat() if user.last_login_at else None,
        "created_at": user.created_at.isoformat() if user.created_at else None,
    }


def _set_session_cookie(response: Response, token: str, request: Request | None = None) -> None:
    response.set_cookie(
        SESSION_COOKIE_NAME,
        token,
        httponly=True,
        samesite="lax",
        secure=cookie_secure_for_request(request),
        path="/",
        max_age=SESSION_TTL_SECONDS,
    )


@router.get("/me")
async def get_auth_me(request: Request, db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    admin_count = int((await db.execute(select(func.count(User.id)).where(User.role == "ADMIN"))).scalar() or 0)
    user, impersonator = await resolve_session_users(request, db)
    pin_enabled = await _is_user_pin_enabled(db, user.id) if user else False
    return {
        "authenticated": user is not None,
        "setup_required": admin_count == 0,
        "user": _user_out(user, pin_enabled=pin_enabled) if user else None,
        "impersonating": impersonator is not None,
        "impersonator": _user_out(impersonator) if impersonator else None,
    }


@router.post("/setup", status_code=201)
async def initial_admin_setup(
    payload: InitialSetupRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    admin_count = int((await db.execute(select(func.count(User.id)).where(User.role == "ADMIN"))).scalar() or 0)
    if admin_count > 0:
        raise HTTPException(status_code=403, detail="Initial setup is already completed")

    email = _normalize_identifier(payload.email)
    dup = (await db.execute(select(User).where(User.email == email))).scalar_one_or_none()
    if dup:
        raise HTTPException(status_code=409, detail=f"Username or email {email} is already in use")

    user = User(
        email=email,
        name=payload.name.strip(),
        password_hash=hash_password(payload.password),
        role="ADMIN",
        is_active=True,
        last_login_at=datetime.now(UTC),
    )
    db.add(user)
    await db.flush()
    await record_audit_log(
        db,
        "INITIAL_ADMIN_SETUP",
        actor=user,
        request=request,
        details="Created initial administrator account",
    )
    await db.commit()
    await db.refresh(user)

    secret = await get_or_create_session_secret(db)
    token = create_user_session_token(user, secret)
    _set_session_cookie(response, token, request)
    return {"authenticated": True, "user": _user_out(user)}


@router.post("/login")
async def login(
    payload: LoginRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    email = payload.email.strip().lower()
    client_ip = extract_client_ip(request)
    rate_key = f"login:{client_ip}:{email}"
    ip_rate_key = f"login_ip:{client_ip}"

    for key, mult in ((rate_key, 1), (ip_rate_key, 3)):
        allowed, retry_after = auth_rate_limiter.check_allowed(key) if mult == 1 else auth_rate_limiter.check_allowed(key, max_attempts=15)
        if not allowed:
            await record_audit_log(
                db,
                "LOGIN_RATE_LIMITED",
                actor_email=email,
                request=request,
                details=f"Rate-limited after repeated failed logins (retry in {retry_after}s)",
            )
            await db.commit()
            raise HTTPException(
                status_code=429,
                detail=f"Too many failed login attempts. Try again in {max(1, retry_after // 60)} minute(s).",
                headers={"Retry-After": str(retry_after)},
            )

    user = (await db.execute(select(User).where(User.email == email))).scalar_one_or_none()
    if not user or not verify_password(payload.password, user.password_hash):
        auth_rate_limiter.record_failure(rate_key)
        auth_rate_limiter.record_failure(ip_rate_key)
        await record_audit_log(
            db,
            "LOGIN_FAILED",
            actor=user,
            actor_email=email,
            request=request,
            details="Invalid email or password",
        )
        await db.commit()
        raise HTTPException(status_code=401, detail="Invalid email or password")
    if not user.is_active:
        await record_audit_log(
            db,
            "LOGIN_BLOCKED_DISABLED",
            actor=user,
            request=request,
            details="Attempted login to disabled account",
        )
        await db.commit()
        raise HTTPException(status_code=403, detail="Account is disabled. Contact your administrator.")

    auth_rate_limiter.clear(rate_key)
    secret = await get_or_create_session_secret(db)
    if user.totp_enabled and user.totp_secret:
        challenge = create_2fa_challenge_token(user, secret)
        return {
            "authenticated": False,
            "requires_2fa": True,
            "challenge_token": challenge,
        }

    user.last_login_at = datetime.now(UTC)
    await record_audit_log(
        db,
        "LOGIN_SUCCESS",
        actor=user,
        request=request,
        details="Signed in with email and password",
    )
    await db.commit()
    token = create_user_session_token(user, secret)
    _set_session_cookie(response, token, request)
    pin_enabled = await _is_user_pin_enabled(db, user.id)
    return {"authenticated": True, "requires_2fa": False, "user": _user_out(user, pin_enabled=pin_enabled)}


@router.post("/verify-2fa")
async def verify_login_2fa(
    payload: Verify2faRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    client_ip = extract_client_ip(request)
    secret = await get_or_create_session_secret(db)
    data = verify_signed_token(payload.challenge_token, secret)
    if not data or data.get("kind") != "2fa":
        raise HTTPException(status_code=401, detail="2FA session expired. Please sign in again.")

    user = await db.get(User, int(data["uid"]))
    if not user or not user.is_active or user.token_version != int(data.get("tv", -1)):
        raise HTTPException(status_code=401, detail="Invalid 2FA session")
    if not user.totp_enabled or not user.totp_secret:
        raise HTTPException(status_code=400, detail="2FA is not enabled for this account")

    rate_key = f"2fa:{client_ip}:{user.id}"
    allowed, retry_after = auth_rate_limiter.check_allowed(rate_key)
    if not allowed:
        await record_audit_log(
            db,
            "LOGIN_2FA_RATE_LIMITED",
            actor=user,
            request=request,
            details=f"Rate-limited on 2FA verification (retry in {retry_after}s)",
        )
        await db.commit()
        raise HTTPException(
            status_code=429,
            detail=f"Too many invalid 2FA codes. Try again in {max(1, retry_after // 60)} minute(s).",
            headers={"Retry-After": str(retry_after)},
        )

    ok_totp = verify_totp_code(user.totp_secret, payload.code)
    ok_backup = False if ok_totp else verify_and_consume_backup_code(user, payload.code)
    if not (ok_totp or ok_backup):
        auth_rate_limiter.record_failure(rate_key)
        await record_audit_log(
            db,
            "LOGIN_2FA_FAILED",
            actor=user,
            request=request,
            details="Invalid 6-digit TOTP or backup code",
        )
        await db.commit()
        raise HTTPException(status_code=401, detail="Invalid 6-digit authenticator or backup code")

    auth_rate_limiter.clear(rate_key)
    user.last_login_at = datetime.now(UTC)
    await record_audit_log(
        db,
        "LOGIN_2FA_SUCCESS",
        actor=user,
        request=request,
        details="Signed in using backup recovery code" if ok_backup else "Signed in with 6-digit TOTP",
    )
    await db.commit()
    token = create_user_session_token(user, secret)
    _set_session_cookie(response, token, request)
    pin_enabled = await _is_user_pin_enabled(db, user.id)
    return {"authenticated": True, "user": _user_out(user, pin_enabled=pin_enabled)}


@router.post("/logout")
async def logout(
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    user, impersonator = await resolve_session_users(request, db)
    if user or impersonator:
        await record_audit_log(
            db,
            "LOGOUT",
            actor=impersonator or user,
            target=user if impersonator else None,
            request=request,
            details="User signed out",
        )
        await db.commit()
    response.delete_cookie(SESSION_COOKIE_NAME, path="/")
    return {"authenticated": False}


@router.post("/change-password")
async def change_password(
    payload: ChangePasswordRequest,
    request: Request,
    response: Response,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    if not verify_password(payload.current_password, current_user.password_hash):
        raise HTTPException(status_code=400, detail="Current password is incorrect")
    if payload.current_password == payload.new_password:
        raise HTTPException(status_code=422, detail="New password must be different from current password")

    current_user.password_hash = hash_password(payload.new_password)
    current_user.token_version += 1
    await record_audit_log(
        db,
        "PASSWORD_CHANGED",
        actor=current_user,
        request=request,
        details="User updated password and rotated active session tokens",
    )
    await db.commit()

    secret = await get_or_create_session_secret(db)
    imp_id = getattr(request.state, "impersonator_id", None)
    token = create_user_session_token(current_user, secret, impersonator_id=imp_id)
    _set_session_cookie(response, token, request)
    return {"updated": True, "message": "Password changed cleanly."}


@router.post("/2fa/setup")
async def setup_2fa(
    payload: TwoFaPasswordRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    if not verify_password(payload.password, current_user.password_hash):
        raise HTTPException(status_code=401, detail="Incorrect password")

    pending_secret = generate_totp_secret()
    current_user.totp_pending_secret = pending_secret
    await db.commit()

    uri = build_otpauth_uri(pending_secret, current_user.email, issuer="KoshX")
    qr_data_uri = render_qr_svg_data_uri(uri)
    return {
        "secret": pending_secret,
        "otpauth_uri": uri,
        "qr_data_uri": qr_data_uri,
    }


@router.post("/2fa/confirm")
async def confirm_2fa(
    payload: TwoFaConfirmRequest,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    pending = current_user.totp_pending_secret
    if not pending:
        raise HTTPException(status_code=400, detail="No pending 2FA setup found. Start setup again.")
    if not verify_totp_code(pending, payload.code):
        raise HTTPException(status_code=400, detail="Invalid 6-digit code. Check your authenticator clock and retry.")

    raw_codes, hashed_codes = generate_backup_codes(8)
    current_user.totp_secret = pending
    current_user.totp_pending_secret = None
    current_user.totp_enabled = True
    current_user.backup_codes_json = hashed_codes
    await record_audit_log(
        db,
        "TWO_FA_ENABLED",
        actor=current_user,
        request=request,
        details="Activated Google Authenticator TOTP 2FA",
    )
    await db.commit()

    return {
        "totp_enabled": True,
        "backup_codes": raw_codes,
    }


@router.post("/2fa/disable")
async def disable_2fa(
    payload: TwoFaDisableRequest,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    if not verify_password(payload.password, current_user.password_hash):
        raise HTTPException(status_code=401, detail="Incorrect password")
    if not current_user.totp_enabled or not current_user.totp_secret:
        return {"totp_enabled": False}

    ok = verify_totp_code(current_user.totp_secret, payload.code) or verify_and_consume_backup_code(
        current_user, payload.code
    )
    if not ok:
        raise HTTPException(status_code=401, detail="Invalid 6-digit authenticator or backup code")

    current_user.totp_enabled = False
    current_user.totp_secret = None
    current_user.totp_pending_secret = None
    current_user.backup_codes_json = None
    await record_audit_log(
        db,
        "TWO_FA_DISABLED",
        actor=current_user,
        request=request,
        details="Disabled Google Authenticator 2FA",
    )
    await db.commit()
    return {"totp_enabled": False}


@router.patch("/profile")
async def update_own_profile(
    payload: UpdateProfileRequest,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    updates = payload.model_dump(exclude_unset=True)
    if "email" in updates and updates["email"] is not None:
        new_email = _normalize_identifier(updates["email"])
        dup = (
            await db.execute(select(User).where(User.email == new_email, User.id != current_user.id))
        ).scalar_one_or_none()
        if dup:
            raise HTTPException(status_code=409, detail=f"Username or email {new_email} is already in use")
        current_user.email = new_email
    if "name" in updates and updates["name"] is not None:
        clean_name = updates["name"].strip()
        if not clean_name:
            raise HTTPException(status_code=422, detail="Display name cannot be empty")
        current_user.name = clean_name
    await record_audit_log(
        db,
        "PROFILE_UPDATED",
        actor=current_user,
        request=request,
        details=f"Updated profile fields: {', '.join(sorted(updates.keys()))}",
    )
    await db.commit()
    await db.refresh(current_user)
    pin_enabled = await _is_user_pin_enabled(db, current_user.id)
    return _user_out(current_user, pin_enabled=pin_enabled)


@router.post("/pin/setup")
async def setup_user_pin(
    payload: UserPinSetupRequest,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    clean_pin = payload.pin.strip()
    if not clean_pin.isdigit() or len(clean_pin) != 6:
        raise HTTPException(status_code=422, detail="PIN must be exactly 6 numeric digits")
    if not verify_password(payload.password, current_user.password_hash):
        raise HTTPException(status_code=401, detail="Incorrect account password")

    key = _pin_setting_key(current_user.id)
    pin_payload = {"enabled": True, "pin_hash": hash_password(clean_pin), "timeout_minutes": 30}
    row = await db.get(AppSetting, key)
    if row:
        row.value_json = pin_payload
    else:
        db.add(AppSetting(key=key, value_json=pin_payload))
    await record_audit_log(
        db,
        "PIN_LOCK_ENABLED",
        actor=current_user,
        request=request,
        details="Configured personal 30-minute per-device PIN lock",
    )
    await db.commit()
    return {"pin_enabled": True, "timeout_minutes": 30}


@router.post("/pin/verify")
async def verify_user_pin(
    payload: UserPinVerifyRequest,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    client_ip = extract_client_ip(request)
    rate_key = f"user_pin:{client_ip}:{current_user.id}"
    allowed, retry_after = auth_rate_limiter.check_allowed(rate_key)
    if not allowed:
        raise HTTPException(
            status_code=429,
            detail=f"Too many incorrect PIN attempts. Try again in {max(1, retry_after // 60)} minute(s).",
            headers={"Retry-After": str(retry_after)},
        )

    row = await db.get(AppSetting, _pin_setting_key(current_user.id))
    cfg = row.value_json if row and isinstance(row.value_json, dict) else {}
    pin_hash = str(cfg.get("pin_hash") or "")
    if not cfg.get("enabled") or not pin_hash:
        auth_rate_limiter.clear(rate_key)
        return {"unlocked": True, "pin_enabled": False, "timeout_minutes": 30}

    clean_pin = payload.pin.strip()
    if not clean_pin.isdigit() or len(clean_pin) != 6 or not verify_password(clean_pin, pin_hash):
        auth_rate_limiter.record_failure(rate_key)
        await record_audit_log(
            db,
            "PIN_LOCK_FAILED",
            actor=current_user,
            request=request,
            details="Failed per-device PIN unlock attempt",
        )
        await db.commit()
        raise HTTPException(status_code=401, detail="Invalid PIN")

    auth_rate_limiter.clear(rate_key)
    return {"unlocked": True, "pin_enabled": True, "timeout_minutes": 30}


@router.post("/pin/disable")
async def disable_user_pin(
    payload: UserPinDisableRequest,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    key = _pin_setting_key(current_user.id)
    row = await db.get(AppSetting, key)
    if not row:
        return {"pin_enabled": False}

    cfg = row.value_json if isinstance(row.value_json, dict) else {}
    pin_hash = str(cfg.get("pin_hash") or "")
    pw_ok = bool(payload.password and verify_password(payload.password, current_user.password_hash))
    pin_ok = bool(payload.pin and pin_hash and verify_password(payload.pin.strip(), pin_hash))
    if not pw_ok and not pin_ok:
        raise HTTPException(status_code=401, detail="Provide your valid account password or current PIN to disable PIN lock")

    await db.delete(row)
    await record_audit_log(
        db,
        "PIN_LOCK_DISABLED",
        actor=current_user,
        request=request,
        details="Disabled personal PIN lock",
    )
    await db.commit()
    return {"pin_enabled": False}
