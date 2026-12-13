from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
import sqlite3
import tempfile
import time
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, File, HTTPException, Request, Response, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.background import BackgroundTask

from app.api.deps import get_current_user, require_admin
from app.config import settings
from app.database import get_db
from app.engine.tax_rules import now_ist
from app.models import (
    Asset,
    BankAccount,
    Base,
    FixedDeposit,
    Goal,
    GoalAllocation,
    Holder,
    Loan,
    LoanPrepayment,
    LoanRateChange,
    ManualBalance,
    NpsContribution,
    NpsValuation,
    PpfEpfAccount,
    PpfEpfLedger,
    TaxManualIncome,
    TaxPaid,
    Transaction,
    User,
)
from app.models.cache import AppSetting
from app.services.auth import (
    create_user_session_token,
    get_or_create_session_secret,
    record_audit_log,
)

router = APIRouter(prefix="/system", tags=["system"])

SESSION_COOKIE_NAME = "koshx_session"
SESSION_TTL_SECONDS = 86400


class PinSetupRequest(BaseModel):
    pin: str = Field(min_length=4, max_length=32)


class PinVerifyRequest(BaseModel):
    pin: str


def _hash_pin(pin: str, salt_hex: str) -> str:
    dk = hashlib.pbkdf2_hmac("sha256", pin.encode("utf-8"), bytes.fromhex(salt_hex), 100_000)
    return dk.hex()


def create_session_token(secret_hex: str) -> str:
    exp = int(time.time()) + SESSION_TTL_SECONDS
    payload = f"koshx:{exp}"
    sig = hmac.new(bytes.fromhex(secret_hex), payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{exp}.{sig}"


def verify_session_token(token: str | None, secret_hex: str | None) -> bool:
    if not token or not secret_hex or "." not in token:
        return False
    try:
        exp_str, sig = token.split(".", 1)
        exp = int(exp_str)
    except ValueError:
        return False
    if exp < int(time.time()):
        return False
    payload = f"koshx:{exp}"
    expected_sig = hmac.new(bytes.fromhex(secret_hex), payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return hmac.compare_digest(sig, expected_sig)


def _serialize_val(val: Any) -> Any:
    if isinstance(val, (date, datetime)):
        return val.isoformat()
    if isinstance(val, Decimal):
        return str(val)
    return val


def run_sqlite_backup_to_file(dest_path: Path) -> bool:
    url = make_url(settings.database_url)
    if url.get_backend_name() != "sqlite" or not url.database or url.database == ":memory:":
        return False
    db_path = Path(url.database)
    if not db_path.exists():
        return False
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    src = sqlite3.connect(str(db_path))
    dst = sqlite3.connect(str(dest_path))
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()
    return True


def run_automated_nightly_backup(keep_last: int = 14) -> Path | None:
    stamp = now_ist().strftime("%Y%m%d_%H%M%S")
    dest = settings.backup_dir / f"koshx_{stamp}.db"
    if not run_sqlite_backup_to_file(dest):
        return None
    backups = sorted(settings.backup_dir.glob("koshx_*.db"), reverse=True)
    for old in backups[keep_last:]:
        old.unlink(missing_ok=True)
    return dest


@router.get("/backup/sqlite")
async def download_sqlite_backup(
    request: Request,
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> FileResponse:
    tmp = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
    tmp.close()
    ok = run_sqlite_backup_to_file(Path(tmp.name))
    if not ok:
        Path(tmp.name).unlink(missing_ok=True)
        raise HTTPException(
            status_code=400,
            detail="SQLite file backup is only available for an existing file-backed SQLite database",
        )
    await record_audit_log(
        db,
        "ADMIN_BACKUP_SQLITE",
        actor=admin,
        request=request,
        details="Downloaded full SQLite .db snapshot",
    )
    await db.commit()
    return FileResponse(
        tmp.name,
        media_type="application/x-sqlite3",
        filename="koshx-backup.db",
        background=BackgroundTask(os.unlink, tmp.name),
    )


@router.get("/backup/json")
async def export_json_backup(
    request: Request,
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    tables_dump: dict[str, list[dict[str, Any]]] = {}
    for table in Base.metadata.sorted_tables:
        rows = (await db.execute(select(table))).mappings().all()
        tables_dump[table.name] = [
            {col: _serialize_val(val) for col, val in row.items()}
            for row in rows
        ]
    await record_audit_log(
        db,
        "ADMIN_BACKUP_JSON",
        actor=admin,
        request=request,
        details=f"Downloaded full JSON backup ({len(tables_dump)} tables)",
    )
    await db.commit()
    return {"format": "koshx-backup-v1", "tables": tables_dump}


@router.get("/export/my-data")
async def export_my_user_data(
    request: Request,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> JSONResponse:
    """Export strictly the authenticated user's own family wealth, tax, and goal records."""
    def _dump_rows(orm_rows: list[Any], table_name: str) -> list[dict[str, Any]]:
        cols = [c.name for c in Base.metadata.tables[table_name].columns]
        return [{col: _serialize_val(getattr(obj, col)) for col in cols} for obj in orm_rows]

    holders = (
        await db.execute(select(Holder).where(Holder.user_id == current_user.id).order_by(Holder.id))
    ).scalars().all()
    h_ids = [h.id for h in holders] or [-1]

    txs = (
        await db.execute(select(Transaction).where(Transaction.holder_id.in_(h_ids)).order_by(Transaction.date, Transaction.id))
    ).scalars().all()
    ref_asset_ids = sorted({tx.asset_id for tx in txs})
    assets = (
        (await db.execute(select(Asset).where(Asset.id.in_(ref_asset_ids)).order_by(Asset.id))).scalars().all()
        if ref_asset_ids
        else []
    )
    banks = (
        await db.execute(select(BankAccount).where(BankAccount.holder_id.in_(h_ids)).order_by(BankAccount.id))
    ).scalars().all()
    b_ids = [b.id for b in banks] or [-1]
    manual_balances = (
        await db.execute(select(ManualBalance).where(ManualBalance.account_id.in_(b_ids)).order_by(ManualBalance.as_of_date))
    ).scalars().all()
    fds = (
        await db.execute(select(FixedDeposit).where(FixedDeposit.holder_id.in_(h_ids)).order_by(FixedDeposit.id))
    ).scalars().all()
    ppfs = (
        await db.execute(select(PpfEpfAccount).where(PpfEpfAccount.holder_id.in_(h_ids)).order_by(PpfEpfAccount.id))
    ).scalars().all()
    p_ids = [p.id for p in ppfs] or [-1]
    ppf_ledger = (
        await db.execute(select(PpfEpfLedger).where(PpfEpfLedger.account_id.in_(p_ids)).order_by(PpfEpfLedger.date))
    ).scalars().all()
    nps_c = (
        await db.execute(select(NpsContribution).where(NpsContribution.holder_id.in_(h_ids)).order_by(NpsContribution.date))
    ).scalars().all()
    nps_v = (
        await db.execute(select(NpsValuation).where(NpsValuation.holder_id.in_(h_ids)).order_by(NpsValuation.as_of_date))
    ).scalars().all()
    loans = (
        await db.execute(select(Loan).where(Loan.holder_id.in_(h_ids)).order_by(Loan.id))
    ).scalars().all()
    l_ids = [ln.id for ln in loans] or [-1]
    loan_rates = (
        await db.execute(select(LoanRateChange).where(LoanRateChange.loan_id.in_(l_ids)).order_by(LoanRateChange.effective_date))
    ).scalars().all()
    loan_prepays = (
        await db.execute(select(LoanPrepayment).where(LoanPrepayment.loan_id.in_(l_ids)).order_by(LoanPrepayment.date))
    ).scalars().all()
    goals = (
        await db.execute(select(Goal).where(Goal.user_id == current_user.id).order_by(Goal.id))
    ).scalars().all()
    g_ids = [g.id for g in goals] or [-1]
    goal_allocs = (
        await db.execute(select(GoalAllocation).where(GoalAllocation.goal_id.in_(g_ids)).order_by(GoalAllocation.id))
    ).scalars().all()
    tax_incomes = (
        await db.execute(select(TaxManualIncome).where(TaxManualIncome.holder_id.in_(h_ids)).order_by(TaxManualIncome.fy))
    ).scalars().all()
    taxes_paid = (
        await db.execute(select(TaxPaid).where(TaxPaid.holder_id.in_(h_ids)).order_by(TaxPaid.fy, TaxPaid.date))
    ).scalars().all()

    settings_out: dict[str, Any] = {}
    for base_key in ("target_allocation", "india_cpi_by_fy", "action_center_read"):
        row = await db.get(AppSetting, f"{base_key}:u{current_user.id}")
        if row is None and current_user.id == 1:
            row = await db.get(AppSetting, base_key)
        if row is not None:
            settings_out[base_key] = row.value_json

    await record_audit_log(
        db,
        "USER_EXPORT_JSON",
        actor=current_user,
        request=request,
        details=f"Exported personal wealth data ({len(holders)} holders, {len(txs)} transactions)",
    )
    await db.commit()

    payload = {
        "format": "koshx-user-export-v1",
        "exported_at": now_ist().isoformat(),
        "user": {
            "id": current_user.id,
            "email": current_user.email,
            "name": current_user.name,
            "role": current_user.role,
            "totp_enabled": current_user.totp_enabled,
        },
        "data": {
            "holders": _dump_rows(holders, "holders"),
            "assets": _dump_rows(assets, "assets"),
            "transactions": _dump_rows(txs, "transactions"),
            "bank_accounts": _dump_rows(banks, "bank_accounts"),
            "manual_balances": _dump_rows(manual_balances, "manual_balances"),
            "fixed_deposits": _dump_rows(fds, "fixed_deposits"),
            "ppf_epf_accounts": _dump_rows(ppfs, "ppf_epf_accounts"),
            "ppf_epf_ledger": _dump_rows(ppf_ledger, "ppf_epf_ledger"),
            "nps_contributions": _dump_rows(nps_c, "nps_contributions"),
            "nps_valuations": _dump_rows(nps_v, "nps_valuations"),
            "loans": _dump_rows(loans, "loans"),
            "loan_rate_changes": _dump_rows(loan_rates, "loan_rate_changes"),
            "loan_prepayments": _dump_rows(loan_prepays, "loan_prepayments"),
            "goals": _dump_rows(goals, "goals"),
            "goal_allocations": _dump_rows(goal_allocs, "goal_allocations"),
            "tax_manual_incomes": _dump_rows(tax_incomes, "tax_manual_incomes"),
            "taxes_paid": _dump_rows(taxes_paid, "taxes_paid"),
            "settings": settings_out,
        },
    }
    return JSONResponse(
        content=payload,
        headers={"Content-Disposition": 'attachment; filename="koshx-my-data.json"'},
    )


@router.post("/restore/json")
async def restore_json_backup(
    request: Request,
    response: Response,
    file: UploadFile = File(...),
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    raw_bytes = await file.read()
    try:
        payload = json.loads(raw_bytes.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise HTTPException(status_code=400, detail=f"Invalid JSON backup file: {exc}") from exc
    tables_data = payload.get("tables") if isinstance(payload, dict) else None
    if not isinstance(tables_data, dict):
        raise HTTPException(status_code=400, detail="Invalid KoshX JSON backup payload")

    actor_id = admin.id
    actor_email = admin.email

    for table in reversed(Base.metadata.sorted_tables):
        await db.execute(table.delete())

    restored_counts: dict[str, int] = {}
    for table in Base.metadata.sorted_tables:
        rows = tables_data.get(table.name) or []
        if not rows:
            continue
        col_specs: list[tuple[str, str]] = []
        for col in table.columns:
            py_type = col.type.python_type
            if py_type is date:
                kind = "date"
            elif py_type is datetime:
                kind = "datetime"
            elif py_type is Decimal:
                kind = "decimal"
            else:
                kind = "raw"
            col_specs.append((col.name, kind))

        parsed_rows = []
        for r in rows:
            clean = {}
            for col_name, kind in col_specs:
                val = r.get(col_name)
                if val is not None:
                    if kind == "date" and isinstance(val, str):
                        val = date.fromisoformat(val)
                    elif kind == "datetime" and isinstance(val, str):
                        val = datetime.fromisoformat(val)
                    elif kind == "decimal":
                        val = Decimal(str(val))
                clean[col_name] = val
            parsed_rows.append(clean)

        # Keep SQLite bind parameters safely under limits while minimizing round-trips
        batch_size = max(100, min(2000, 25000 // max(len(col_specs), 1)))
        for start in range(0, len(parsed_rows), batch_size):
            await db.execute(table.insert(), parsed_rows[start : start + batch_size])
        restored_counts[table.name] = len(parsed_rows)

    # Clear any pre-restore ORM identity-map entries (such as `admin` loaded by auth deps)
    # before checking whether the actor still exists in the restored `users` table.
    db.expire_all()
    restored_actor = (
        await db.execute(select(User).where(User.id == actor_id))
    ).scalars().first()
    if restored_actor is None and actor_email:
        restored_actor = (
            await db.execute(select(User).where(User.email == actor_email))
        ).scalars().first()
    await record_audit_log(
        db,
        "ADMIN_RESTORE_JSON",
        actor=restored_actor,
        actor_email=actor_email,
        request=request,
        details=f"Restored full JSON backup ({sum(restored_counts.values())} rows)",
    )
    await db.commit()

    reauth_required = True
    if restored_actor is not None and restored_actor.is_active:
        secret = await get_or_create_session_secret(db)
        token = create_user_session_token(restored_actor, secret)
        response.set_cookie(
            SESSION_COOKIE_NAME,
            token,
            httponly=True,
            samesite="lax",
            path="/",
            max_age=SESSION_TTL_SECONDS,
        )
        reauth_required = False
    else:
        response.delete_cookie(SESSION_COOKIE_NAME, path="/")

    return {"restored": True, "counts": restored_counts, "reauth_required": reauth_required}


@router.get("/auth/status")
async def auth_status(db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    row = await db.get(AppSetting, "auth_pin_config")
    enabled = bool(row and row.value_json.get("enabled"))
    return {"pin_enabled": enabled}


@router.post("/auth/set-pin")
async def set_pin(
    payload: PinSetupRequest,
    response: Response,
    _admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    salt = secrets.token_hex(16)
    session_secret = secrets.token_hex(32)
    pin_hash = _hash_pin(payload.pin, salt)
    cfg = {"enabled": True, "salt": salt, "pin_hash": pin_hash, "session_secret": session_secret}
    row = await db.get(AppSetting, "auth_pin_config")
    if row:
        row.value_json = cfg
    else:
        db.add(AppSetting(key="auth_pin_config", value_json=cfg))
    await db.commit()

    token = create_session_token(session_secret)
    response.set_cookie(SESSION_COOKIE_NAME, token, httponly=True, samesite="lax", max_age=SESSION_TTL_SECONDS)
    return {"pin_enabled": True}


@router.post("/auth/verify")
async def verify_pin(payload: PinVerifyRequest, response: Response, db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    row = await db.get(AppSetting, "auth_pin_config")
    if not row or not row.value_json.get("enabled"):
        return {"authenticated": True, "pin_enabled": False}
    expected = row.value_json["pin_hash"]
    actual = _hash_pin(payload.pin, row.value_json["salt"])
    if not hmac.compare_digest(expected, actual):
        raise HTTPException(status_code=401, detail="Invalid PIN")

    session_secret = row.value_json.get("session_secret") or secrets.token_hex(32)
    if "session_secret" not in row.value_json:
        row.value_json = {**row.value_json, "session_secret": session_secret}
        await db.commit()

    token = create_session_token(session_secret)
    response.set_cookie(SESSION_COOKIE_NAME, token, httponly=True, samesite="lax", max_age=SESSION_TTL_SECONDS)
    return {"authenticated": True, "pin_enabled": True}


@router.post("/auth/disable")
async def disable_pin(
    response: Response,
    _admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    row = await db.get(AppSetting, "auth_pin_config")
    if row:
        row.value_json = {"enabled": False}
        await db.commit()
    response.delete_cookie(SESSION_COOKIE_NAME)
    return {"pin_enabled": False}


class UserPreferencesUpdate(BaseModel):
    preferences: dict[str, Any] = Field(default_factory=dict)


@router.get("/preferences")
async def get_user_preferences(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    key = f"ui_preferences:u{current_user.id}"
    row = await db.get(AppSetting, key)
    return {"preferences": dict(row.value_json or {}) if row else {}}


@router.put("/preferences")
async def update_user_preferences(
    payload: UserPreferencesUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    key = f"ui_preferences:u{current_user.id}"
    row = await db.get(AppSetting, key)
    merged = dict(row.value_json or {}) if row else {}
    for k, v in payload.preferences.items():
        if not isinstance(k, str) or len(k) > 80:
            continue
        if v is None:
            merged.pop(k, None)
        else:
            merged[k] = v
    if row:
        row.value_json = merged
    else:
        db.add(AppSetting(key=key, value_json=merged))
    await db.commit()
    return {"preferences": merged}
