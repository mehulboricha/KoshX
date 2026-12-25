from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
import time
from typing import Any

import pyotp
import segno
from fastapi import Request
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models.cache import AppSetting
from app.models.user import AuditLog, User

SESSION_COOKIE_NAME = "koshx_session"
SESSION_TTL_SECONDS = 86400 * 7  # 7 days
CHALLENGE_TTL_SECONDS = 300  # 5 minutes
_PBKDF2_ITERATIONS = 600_000


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), bytes.fromhex(salt), _PBKDF2_ITERATIONS)
    return f"pbkdf2_sha256${_PBKDF2_ITERATIONS}${salt}${dk.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        alg, iters_str, salt_hex, expected_hex = stored_hash.split("$", 3)
        if alg != "pbkdf2_sha256":
            return False
        dk = hashlib.pbkdf2_hmac(
            "sha256",
            password.encode("utf-8"),
            bytes.fromhex(salt_hex),
            int(iters_str),
        )
        return hmac.compare_digest(dk.hex(), expected_hex)
    except Exception:
        return False


def _b64u_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _b64u_decode(s: str) -> bytes:
    pad = "=" * (-len(s) % 4)
    return base64.urlsafe_b64decode(s + pad)


_SESSION_SECRET_CACHE: dict[int, str] = {}


def invalidate_session_secret_cache() -> None:
    _SESSION_SECRET_CACHE.clear()


async def get_or_create_session_secret(db: AsyncSession) -> str:
    try:
        bind = db.get_bind()
        bid = id(getattr(bind, "engine", bind)) if bind is not None else 0
    except Exception:
        bid = 0
    if bid and bid in _SESSION_SECRET_CACHE:
        return _SESSION_SECRET_CACHE[bid]
    row = await db.get(AppSetting, "auth_session_secret")
    if row and isinstance(row.value_json, dict) and row.value_json.get("secret"):
        sec = str(row.value_json["secret"])
        if bid:
            _SESSION_SECRET_CACHE[bid] = sec
        return sec
    secret = secrets.token_hex(32)
    db.add(AppSetting(key="auth_session_secret", value_json={"secret": secret}))
    await db.commit()
    if bid:
        _SESSION_SECRET_CACHE[bid] = secret
    return secret


def sign_payload(payload: dict[str, Any], secret_hex: str) -> str:
    body = _b64u_encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    sig = hmac.new(bytes.fromhex(secret_hex), body.encode("ascii"), hashlib.sha256).hexdigest()
    return f"{body}.{sig}"


def verify_signed_token(token: str | None, secret_hex: str | None) -> dict[str, Any] | None:
    if not token or not secret_hex or "." not in token:
        return None
    try:
        body, sig = token.split(".", 1)
        expected_sig = hmac.new(bytes.fromhex(secret_hex), body.encode("ascii"), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(sig, expected_sig):
            return None
        data = json.loads(_b64u_decode(body).decode("utf-8"))
        if not isinstance(data, dict):
            return None
        exp = int(data.get("exp", 0))
        if exp < int(time.time()):
            return None
        return data
    except Exception:
        return None


def create_user_session_token(
    user: User,
    secret_hex: str,
    impersonator_id: int | None = None,
) -> str:
    payload: dict[str, Any] = {
        "kind": "session",
        "uid": user.id,
        "tv": user.token_version,
        "exp": int(time.time()) + SESSION_TTL_SECONDS,
    }
    if impersonator_id is not None:
        payload["imp"] = impersonator_id
    return sign_payload(payload, secret_hex)


def create_2fa_challenge_token(user: User, secret_hex: str) -> str:
    return sign_payload(
        {
            "kind": "2fa",
            "uid": user.id,
            "tv": user.token_version,
            "exp": int(time.time()) + CHALLENGE_TTL_SECONDS,
        },
        secret_hex,
    )


def generate_totp_secret() -> str:
    return pyotp.random_base32()


def build_otpauth_uri(secret: str, email: str, issuer: str = "KoshX") -> str:
    return pyotp.TOTP(secret).provisioning_uri(name=email, issuer_name=issuer)


def render_qr_svg_data_uri(uri: str) -> str:
    qr = segno.make(uri)
    return qr.svg_data_uri(scale=5, dark="#10b981", light="#ffffff")


def verify_totp_code(secret: str, code: str) -> bool:
    clean = "".join(ch for ch in (code or "") if ch.isdigit())
    if len(clean) != 6:
        return False
    return bool(pyotp.TOTP(secret).verify(clean, valid_window=1))


def _hash_backup_code(code: str) -> str:
    norm = "".join(ch for ch in code.upper() if ch.isalnum())
    return hashlib.sha256(norm.encode("utf-8")).hexdigest()


def generate_backup_codes(count: int = 8) -> tuple[list[str], list[str]]:
    raw_codes: list[str] = []
    hashed: list[str] = []
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    for _ in range(count):
        part1 = "".join(secrets.choice(alphabet) for _ in range(4))
        part2 = "".join(secrets.choice(alphabet) for _ in range(4))
        code = f"{part1}-{part2}"
        raw_codes.append(code)
        hashed.append(_hash_backup_code(code))
    return raw_codes, hashed


def verify_and_consume_backup_code(user: User, code: str) -> bool:
    stored = list(user.backup_codes_json or [])
    candidate = _hash_backup_code(code)
    if len(candidate) < 8 or not stored:
        return False
    for idx, h in enumerate(stored):
        if hmac.compare_digest(h, candidate):
            stored.pop(idx)
            user.backup_codes_json = stored
            return True
    return False


class AuthRateLimiter:
    """Sliding-window rate limiter for login and 2FA challenge verification."""

    def __init__(self) -> None:
        self._attempts: dict[str, list[float]] = {}

    def _prune(self, key: str, now: float, window_s: int) -> list[float]:
        cutoff = now - window_s
        recent = [ts for ts in self._attempts.get(key, []) if ts > cutoff]
        if recent:
            self._attempts[key] = recent
        else:
            self._attempts.pop(key, None)
        return recent

    def _prune_stale_keys(self, now: float, window_s: int) -> None:
        if len(self._attempts) <= 500:
            return
        for k in list(self._attempts.keys()):
            self._prune(k, now, window_s)

    def check_allowed(self, key: str, max_attempts: int | None = None, window_seconds: int | None = None) -> tuple[bool, int]:
        limit = max_attempts or settings.login_rate_limit_max_attempts
        win = window_seconds or settings.login_rate_limit_window_seconds
        now = time.monotonic()
        self._prune_stale_keys(now, win)
        recent = self._prune(key, now, win)
        if len(recent) >= limit:
            retry_after = max(1, int(recent[0] + win - now))
            return False, retry_after
        return True, 0

    def record_failure(self, key: str, window_seconds: int | None = None) -> None:
        win = window_seconds or settings.login_rate_limit_window_seconds
        now = time.monotonic()
        self._prune_stale_keys(now, win)
        recent = self._prune(key, now, win)
        recent.append(now)
        self._attempts[key] = recent

    def clear(self, key: str) -> None:
        self._attempts.pop(key, None)

    def reset_all(self) -> None:
        self._attempts.clear()


auth_rate_limiter = AuthRateLimiter()


def cookie_secure_for_request(request: Request | None) -> bool:
    if request is None:
        return False
    xf_proto = (request.headers.get("x-forwarded-proto") or "").split(",")[0].strip().lower()
    if xf_proto == "https":
        return True
    return str(getattr(request.url, "scheme", "")).lower() == "https"


def extract_client_ip(request: Request) -> str:
    xff = (request.headers.get("x-forwarded-for") or "").strip()
    if xff:
        return xff.split(",")[0].strip()[:64]
    if request.client and request.client.host:
        return str(request.client.host)[:64]
    return "unknown"


async def record_audit_log(
    db: AsyncSession,
    action: str,
    *,
    actor: User | None = None,
    actor_email: str | None = None,
    target: User | None = None,
    target_email: str | None = None,
    request: Request | None = None,
    details: str | None = None,
    metadata: dict[str, Any] | None = None,
) -> None:
    ip = extract_client_ip(request) if request is not None else None
    ua = (request.headers.get("user-agent") or "")[:255] if request is not None else None
    db.add(
        AuditLog(
            actor_user_id=actor.id if actor else None,
            actor_email=actor.email if actor else actor_email,
            target_user_id=target.id if target else None,
            target_email=target.email if target else target_email,
            action=action,
            ip_address=ip,
            user_agent=ua or None,
            details=details,
            metadata_json=metadata,
        )
    )


async def ensure_default_admin_user(db: AsyncSession) -> User | None:
    """On brand-new deployments with zero users, seed default admin + populated demo accounts."""
    from app.services.demo_seed import seed_demo_family_data
    from app.services.valuation_cache import ensure_valuation_cache

    user_count = int((await db.execute(select(func.count(User.id)))).scalar() or 0)
    if user_count > 0:
        demo_exists = (await db.execute(select(User.id).where(User.email == "demo"))).scalar_one_or_none()
        if demo_exists is None:
            demo_user = User(
                email="demo",
                name="Demo Family",
                password_hash=hash_password("demo"),
                role="USER",
                is_active=True,
            )
            db.add(demo_user)
            await db.flush()
            db.add(
                AuditLog(
                    actor_user_id=demo_user.id,
                    actor_email=demo_user.email,
                    action="DEFAULT_DEMO_SEEDED",
                    details="Recreated missing demo account on startup",
                )
            )
            await db.commit()
            await seed_demo_family_data(db, user_id=demo_user.id)
            await ensure_valuation_cache(db)
        return None
    admin = User(
        email=settings.default_admin_email.strip().lower(),
        name="Administrator",
        password_hash=hash_password(settings.default_admin_password),
        role="ADMIN",
        is_active=True,
    )
    demo_user = User(
        email="demo",
        name="Demo Family",
        password_hash=hash_password("demo"),
        role="USER",
        is_active=True,
    )
    db.add_all([admin, demo_user])
    await db.flush()
    db.add_all([
        AuditLog(
            actor_user_id=admin.id,
            actor_email=admin.email,
            action="DEFAULT_ADMIN_SEEDED",
            details="Initialized default admin account on fresh deployment",
        ),
        AuditLog(
            actor_user_id=demo_user.id,
            actor_email=demo_user.email,
            action="DEFAULT_DEMO_SEEDED",
            details="Initialized pre-populated demo account on fresh deployment",
        ),
    ])
    await db.commit()
    await db.refresh(admin)

    await seed_demo_family_data(db, user_id=demo_user.id)
    await ensure_valuation_cache(db)
    return admin
