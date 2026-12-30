from __future__ import annotations

import asyncio
import gzip
import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import sqlite3
import tempfile
import time
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, File, HTTPException, Request, Response, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.util import greenlet_spawn
from starlette.background import BackgroundTask

from app.api.deps import get_current_user, require_admin
from app.config import settings
from app.database import (
    create_engine_from_url,
    ensure_cache_tables,
    get_db,
    resolve_cache_db_path,
    run_sqlite_optimize_sync,
)
from app.database import engine as default_engine
from app.engine.tax_rules import now_ist
from app.models import (
    Asset,
    BankAccount,
    Base,
    CreditCard,
    CreditCardMilestone,
    CreditCardMonthlyLog,
    CreditCardPointValueHistory,
    DailyValuationCache,
    FastagLog,
    FixedDeposit,
    FuelLog,
    Goal,
    GoalAllocation,
    Holder,
    InsurancePolicy,
    InsuranceRenewal,
    Loan,
    LoanPrepayment,
    LoanRateChange,
    ManualBalance,
    MfWatchlist,
    NpsContribution,
    NpsValuation,
    PpfEpfAccount,
    PpfEpfLedger,
    RecurringIncome,
    ServiceLineItem,
    ServiceVisit,
    SyncLog,
    TaxManualIncome,
    TaxPaid,
    Transaction,
    User,
    Vehicle,
    VehicleAccessory,
    VehicleNote,
    VehicleServiceRule,
    VehicleSharedReimbursement,
)
from app.models.cache import CACHE_SCHEMA, AppSetting, ResponseCacheEntry
from app.models.user import AuditLog
from app.services.auth import (
    cookie_secure_for_request,
    create_user_session_token,
    get_or_create_session_secret,
    invalidate_session_secret_cache,
    record_audit_log,
)
from app.services.connectivity import get_wan_status_snapshot, probe_wan_connectivity
from app.services.response_cache import (
    EP_KEY_PREFIX,
    EPOCH_SETTING_KEY,
    clear_persisted_response_cache,
    invalidate_response_cache,
)

router = APIRouter(prefix="/system", tags=["system"])

SESSION_COOKIE_NAME = "koshx_session"
SESSION_TTL_SECONDS = 86400


class PinSetupRequest(BaseModel):
    pin: str = Field(min_length=4, max_length=32)


class PinVerifyRequest(BaseModel):
    pin: str


class DeleteMyDataRequest(BaseModel):
    confirm_text: str = Field(min_length=1, max_length=32)


_USER_SETTINGS_KEYS = (
    "target_allocation",
    "india_cpi_by_fy",
    "action_center_read",
    "action_center_snooze",
    "action_center_prefs",
)
_REQUIRED_RESTORE_TABLES = frozenset({"users", "holders", "assets", "transactions", "app_settings"})

DEFAULT_BACKUP_CONFIG: dict[str, Any] = {
    "enabled": True,
    "frequency": "DAILY",  # DAILY | WEEKLY | INTERVAL_HOURS
    "hour": 23,
    "minute": 15,
    "day_of_week": "sun",
    "interval_hours": 24,
    "keep_last": 14,
}


def normalize_backup_config(raw: dict[str, Any] | None) -> dict[str, Any]:
    cfg = dict(DEFAULT_BACKUP_CONFIG)
    if isinstance(raw, dict):
        if "enabled" in raw:
            cfg["enabled"] = bool(raw["enabled"])
        freq = str(raw.get("frequency", cfg["frequency"])).upper()
        if freq in {"DAILY", "WEEKLY", "INTERVAL_HOURS"}:
            cfg["frequency"] = freq
        try:
            cfg["hour"] = max(0, min(23, int(raw.get("hour", cfg["hour"]))))
        except (TypeError, ValueError):
            pass
        try:
            cfg["minute"] = max(0, min(59, int(raw.get("minute", cfg["minute"]))))
        except (TypeError, ValueError):
            pass
        dow = str(raw.get("day_of_week", cfg["day_of_week"])).lower()
        if dow in {"mon", "tue", "wed", "thu", "fri", "sat", "sun"}:
            cfg["day_of_week"] = dow
        try:
            cfg["interval_hours"] = max(1, min(168, int(raw.get("interval_hours", cfg["interval_hours"]))))
        except (TypeError, ValueError):
            pass
        try:
            cfg["keep_last"] = max(1, min(90, int(raw.get("keep_last", cfg["keep_last"]))))
        except (TypeError, ValueError):
            pass
    return cfg


LOG_RETENTION_CONFIG_KEY = "audit_log_retention_config"
DEFAULT_LOG_RETENTION_CONFIG: dict[str, Any] = {"retention_days": 90}


def normalize_log_retention_config(raw: dict[str, Any] | None) -> dict[str, Any]:
    cfg = dict(DEFAULT_LOG_RETENTION_CONFIG)
    if isinstance(raw, dict) and "retention_days" in raw:
        try:
            days = int(raw["retention_days"])
            cfg["retention_days"] = 0 if days <= 0 else max(7, min(3650, days))
        except (TypeError, ValueError):
            pass
    return cfg


class LogRetentionConfigUpdate(BaseModel):
    retention_days: int = Field(default=90, ge=0, le=3650)


class BackupConfigUpdate(BaseModel):
    enabled: bool = True
    frequency: str = Field(default="DAILY", pattern="^(DAILY|WEEKLY|INTERVAL_HOURS)$")
    hour: int = Field(default=23, ge=0, le=23)
    minute: int = Field(default=15, ge=0, le=59)
    day_of_week: str = Field(default="sun", pattern="^(mon|tue|wed|thu|fri|sat|sun)$")
    interval_hours: int = Field(default=24, ge=1, le=168)
    keep_last: int = Field(default=14, ge=1, le=90)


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


def run_sqlite_backup_to_file(dest_path: Path, source_path: Path | None = None) -> bool:
    if source_path is not None:
        db_path = source_path
    else:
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


def _list_nightly_backups() -> list[Path]:
    if not settings.backup_dir.exists():
        return []
    files = list(settings.backup_dir.glob("koshx_*.db")) + list(settings.backup_dir.glob("koshx_*.db.gz"))
    return sorted(files, key=lambda p: p.name, reverse=True)


def run_automated_nightly_backup(keep_last: int = 14) -> Path | None:
    stamp = now_ist().strftime("%Y%m%d_%H%M%S")
    raw_tmp = settings.backup_dir / f".tmp_koshx_{stamp}.db"
    dest_gz = settings.backup_dir / f"koshx_{stamp}.db.gz"
    if not run_sqlite_backup_to_file(raw_tmp):
        raw_tmp.unlink(missing_ok=True)
        return None
    try:
        with open(raw_tmp, "rb") as f_in, gzip.open(dest_gz, "wb", compresslevel=6) as f_out:
            shutil.copyfileobj(f_in, f_out)
    finally:
        raw_tmp.unlink(missing_ok=True)
    for old in _list_nightly_backups()[keep_last:]:
        old.unlink(missing_ok=True)
    return dest_gz


def verify_sqlite_backup_file(backup_path: Path) -> tuple[bool, str]:
    """Verify a .db or .db.gz SQLite snapshot via PRAGMA integrity_check."""
    if not backup_path.exists():
        return False, "Backup file does not exist"
    tmp_path: Path | None = None
    target_path = backup_path
    try:
        if backup_path.name.endswith(".gz"):
            tmp = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
            tmp.close()
            tmp_path = Path(tmp.name)
            with gzip.open(backup_path, "rb") as f_in, open(tmp_path, "wb") as f_out:
                shutil.copyfileobj(f_in, f_out)
            target_path = tmp_path
        conn = sqlite3.connect(f"file:{target_path}?mode=ro", uri=True)
        try:
            row = conn.execute("PRAGMA integrity_check;").fetchone()
            detail = str(row[0]) if row else "empty result"
            return detail.lower() == "ok", detail
        finally:
            conn.close()
    except Exception as exc:
        return False, str(exc)
    finally:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)


BACKUP_VERIFICATION_KEY = "backup_last_verification"


async def record_backup_verification(
    db: AsyncSession,
    filename: str,
    ok: bool,
    detail: str,
) -> dict[str, Any]:
    payload = {
        "filename": filename,
        "ok": bool(ok),
        "detail": detail,
        "checked_at": now_ist().isoformat(),
    }
    row = await db.get(AppSetting, BACKUP_VERIFICATION_KEY)
    if row:
        row.value_json = payload
    else:
        db.add(AppSetting(key=BACKUP_VERIFICATION_KEY, value_json=payload))
    return payload


async def prune_old_logs(db: AsyncSession, retention_days: int = 90) -> dict[str, int]:
    """Prune audit_logs and sync_logs older than retention_days (0 = keep forever)."""
    days = int(retention_days)
    if days <= 0:
        return {"audit_deleted": 0, "sync_deleted": 0}
    cutoff = datetime.now(UTC) - timedelta(days=max(1, days))
    res_audit = await db.execute(delete(AuditLog).where(AuditLog.created_at < cutoff))
    res_sync = await db.execute(delete(SyncLog).where(SyncLog.started_at < cutoff))
    return {
        "audit_deleted": int(getattr(res_audit, "rowcount", 0) or 0),
        "sync_deleted": int(getattr(res_sync, "rowcount", 0) or 0),
    }


@router.get("/backup/sqlite")
async def download_sqlite_backup(
    request: Request,
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> FileResponse:
    tmp = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
    tmp.close()
    ok = await asyncio.to_thread(run_sqlite_backup_to_file, Path(tmp.name), source_path=_resolve_sqlite_db_path(db))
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
        if table.schema == CACHE_SCHEMA:
            continue
        stmt = select(table)
        if table.name == "app_settings":
            stmt = stmt.where(
                ~table.c.key.like(f"{EP_KEY_PREFIX}%"),
                table.c.key != EPOCH_SETTING_KEY,
            )
        rows = (await db.execute(stmt)).mappings().all()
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
    recurring_incomes = (
        await db.execute(select(RecurringIncome).where(RecurringIncome.holder_id.in_(h_ids)).order_by(RecurringIncome.id))
    ).scalars().all()
    taxes_paid = (
        await db.execute(select(TaxPaid).where(TaxPaid.holder_id.in_(h_ids)).order_by(TaxPaid.fy, TaxPaid.date))
    ).scalars().all()
    watchlist = (
        await db.execute(select(MfWatchlist).where(MfWatchlist.user_id == current_user.id).order_by(MfWatchlist.id))
    ).scalars().all()

    credit_cards = (
        await db.execute(select(CreditCard).where(CreditCard.user_id == current_user.id).order_by(CreditCard.id))
    ).scalars().all()
    cc_ids = [c.id for c in credit_cards] or [-1]
    cc_pv = (
        await db.execute(select(CreditCardPointValueHistory).where(CreditCardPointValueHistory.card_id.in_(cc_ids)))
    ).scalars().all()
    cc_logs = (
        await db.execute(select(CreditCardMonthlyLog).where(CreditCardMonthlyLog.card_id.in_(cc_ids)))
    ).scalars().all()
    cc_ms = (
        await db.execute(select(CreditCardMilestone).where(CreditCardMilestone.card_id.in_(cc_ids)))
    ).scalars().all()

    vehicles = (
        await db.execute(select(Vehicle).where(Vehicle.user_id == current_user.id).order_by(Vehicle.id))
    ).scalars().all()
    v_ids = [v.id for v in vehicles] or [-1]
    v_fuels = (await db.execute(select(FuelLog).where(FuelLog.vehicle_id.in_(v_ids)))).scalars().all()
    v_fastags = (await db.execute(select(FastagLog).where(FastagLog.vehicle_id.in_(v_ids)))).scalars().all()
    v_visits = (await db.execute(select(ServiceVisit).where(ServiceVisit.vehicle_id.in_(v_ids)))).scalars().all()
    sv_ids = [sv.id for sv in v_visits] or [-1]
    v_svc_items = (await db.execute(select(ServiceLineItem).where(ServiceLineItem.visit_id.in_(sv_ids)))).scalars().all()
    v_accs = (await db.execute(select(VehicleAccessory).where(VehicleAccessory.vehicle_id.in_(v_ids)))).scalars().all()
    v_reimbs = (
        await db.execute(select(VehicleSharedReimbursement).where(VehicleSharedReimbursement.vehicle_id.in_(v_ids)))
    ).scalars().all()
    v_notes = (await db.execute(select(VehicleNote).where(VehicleNote.vehicle_id.in_(v_ids)))).scalars().all()
    v_rules = (await db.execute(select(VehicleServiceRule).where(VehicleServiceRule.vehicle_id.in_(v_ids)))).scalars().all()

    ins_policies = (
        await db.execute(select(InsurancePolicy).where(InsurancePolicy.user_id == current_user.id).order_by(InsurancePolicy.id))
    ).scalars().all()
    ins_ids = [p.id for p in ins_policies] or [-1]
    ins_renewals = (
        await db.execute(select(InsuranceRenewal).where(InsuranceRenewal.policy_id.in_(ins_ids)))
    ).scalars().all()

    settings_out: dict[str, Any] = {}
    for base_key in _USER_SETTINGS_KEYS:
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
            "recurring_incomes": _dump_rows(recurring_incomes, "recurring_incomes"),
            "taxes_paid": _dump_rows(taxes_paid, "taxes_paid"),
            "mf_watchlist": _dump_rows(watchlist, "mf_watchlist"),
            "credit_cards": _dump_rows(credit_cards, "credit_cards"),
            "credit_card_point_value_history": _dump_rows(cc_pv, "credit_card_point_value_history"),
            "credit_card_monthly_logs": _dump_rows(cc_logs, "credit_card_monthly_logs"),
            "credit_card_milestones": _dump_rows(cc_ms, "credit_card_milestones"),
            "vehicles": _dump_rows(vehicles, "vehicles"),
            "fuel_logs": _dump_rows(v_fuels, "fuel_logs"),
            "fastag_logs": _dump_rows(v_fastags, "fastag_logs"),
            "service_visits": _dump_rows(v_visits, "service_visits"),
            "service_line_items": _dump_rows(v_svc_items, "service_line_items"),
            "vehicle_accessories": _dump_rows(v_accs, "vehicle_accessories"),
            "vehicle_shared_reimbursements": _dump_rows(v_reimbs, "vehicle_shared_reimbursements"),
            "vehicle_notes": _dump_rows(v_notes, "vehicle_notes"),
            "vehicle_service_rules": _dump_rows(v_rules, "vehicle_service_rules"),
            "insurance_policies": _dump_rows(ins_policies, "insurance_policies"),
            "insurance_renewals": _dump_rows(ins_renewals, "insurance_renewals"),
            "settings": settings_out,
        },
    }
    return JSONResponse(
        content=payload,
        headers={"Content-Disposition": 'attachment; filename="koshx-my-data.json"'},
    )


def _coerce_table_row(
    table: Any,
    raw: dict[str, Any],
    *,
    overrides: dict[str, Any] | None = None,
    exclude_cols: set[str] | None = None,
) -> dict[str, Any]:
    """Convert serialized JSON fields into Python types matching a SQLAlchemy Table."""
    clean: dict[str, Any] = {}
    excluded = exclude_cols or set()
    ovr = overrides or {}
    for col in table.columns:
        if col.name in excluded:
            continue
        if col.name in ovr:
            clean[col.name] = ovr[col.name]
            continue
        val = raw.get(col.name)
        if val is not None:
            py_type = col.type.python_type
            if py_type is date and isinstance(val, str):
                val = date.fromisoformat(val)
            elif py_type is datetime and isinstance(val, str):
                val = datetime.fromisoformat(val)
            elif py_type is Decimal:
                val = Decimal(str(val))
        clean[col.name] = val
    return clean


async def _wipe_user_finance_data(db: AsyncSession, user_id: int) -> dict[str, int]:
    """Delete strictly one user's finance/tax/goal records while keeping login, 2FA, PIN & UI prefs intact."""
    h_ids = list((await db.execute(select(Holder.id).where(Holder.user_id == user_id))).scalars().all())
    g_ids = list((await db.execute(select(Goal.id).where(Goal.user_id == user_id))).scalars().all())

    counts: dict[str, int] = {}
    if g_ids:
        res = await db.execute(delete(GoalAllocation).where(GoalAllocation.goal_id.in_(g_ids)))
        counts["goal_allocations"] = int(res.rowcount or 0)
        res = await db.execute(delete(Goal).where(Goal.id.in_(g_ids)))
        counts["goals"] = int(res.rowcount or 0)

    if h_ids:
        b_ids = list((await db.execute(select(BankAccount.id).where(BankAccount.holder_id.in_(h_ids)))).scalars().all())
        p_ids = list((await db.execute(select(PpfEpfAccount.id).where(PpfEpfAccount.holder_id.in_(h_ids)))).scalars().all())
        l_ids = list((await db.execute(select(Loan.id).where(Loan.holder_id.in_(h_ids)))).scalars().all())

        if b_ids:
            counts["manual_balances"] = int(
                (await db.execute(delete(ManualBalance).where(ManualBalance.account_id.in_(b_ids)))).rowcount or 0
            )
        if p_ids:
            counts["ppf_epf_ledger"] = int(
                (await db.execute(delete(PpfEpfLedger).where(PpfEpfLedger.account_id.in_(p_ids)))).rowcount or 0
            )
        if l_ids:
            counts["loan_rate_changes"] = int(
                (await db.execute(delete(LoanRateChange).where(LoanRateChange.loan_id.in_(l_ids)))).rowcount or 0
            )
            counts["loan_prepayments"] = int(
                (await db.execute(delete(LoanPrepayment).where(LoanPrepayment.loan_id.in_(l_ids)))).rowcount or 0
            )

        counts["daily_valuation_cache"] = int(
            (await db.execute(delete(DailyValuationCache).where(DailyValuationCache.holder_id.in_(h_ids)))).rowcount or 0
        )
        counts["transactions"] = int(
            (await db.execute(delete(Transaction).where(Transaction.holder_id.in_(h_ids)))).rowcount or 0
        )
        counts["bank_accounts"] = int(
            (await db.execute(delete(BankAccount).where(BankAccount.holder_id.in_(h_ids)))).rowcount or 0
        )
        counts["fixed_deposits"] = int(
            (await db.execute(delete(FixedDeposit).where(FixedDeposit.holder_id.in_(h_ids)))).rowcount or 0
        )
        counts["ppf_epf_accounts"] = int(
            (await db.execute(delete(PpfEpfAccount).where(PpfEpfAccount.holder_id.in_(h_ids)))).rowcount or 0
        )
        counts["nps_contributions"] = int(
            (await db.execute(delete(NpsContribution).where(NpsContribution.holder_id.in_(h_ids)))).rowcount or 0
        )
        counts["nps_valuations"] = int(
            (await db.execute(delete(NpsValuation).where(NpsValuation.holder_id.in_(h_ids)))).rowcount or 0
        )
        counts["loans"] = int(
            (await db.execute(delete(Loan).where(Loan.holder_id.in_(h_ids)))).rowcount or 0
        )
        counts["tax_manual_incomes"] = int(
            (await db.execute(delete(TaxManualIncome).where(TaxManualIncome.holder_id.in_(h_ids)))).rowcount or 0
        )
        counts["recurring_incomes"] = int(
            (await db.execute(delete(RecurringIncome).where(RecurringIncome.holder_id.in_(h_ids)))).rowcount or 0
        )
        counts["taxes_paid"] = int(
            (await db.execute(delete(TaxPaid).where(TaxPaid.holder_id.in_(h_ids)))).rowcount or 0
        )
        counts["holders"] = int(
            (await db.execute(delete(Holder).where(Holder.id.in_(h_ids)))).rowcount or 0
        )

    counts["mf_watchlist"] = int(
        (await db.execute(delete(MfWatchlist).where(MfWatchlist.user_id == user_id))).rowcount or 0
    )
    counts["credit_cards"] = int(
        (await db.execute(delete(CreditCard).where(CreditCard.user_id == user_id))).rowcount or 0
    )
    counts["insurance_policies"] = int(
        (await db.execute(delete(InsurancePolicy).where(InsurancePolicy.user_id == user_id))).rowcount or 0
    )
    counts["vehicles"] = int(
        (await db.execute(delete(Vehicle).where(Vehicle.user_id == user_id))).rowcount or 0
    )

    setting_keys = [f"{k}:u{user_id}" for k in _USER_SETTINGS_KEYS]
    await db.execute(delete(AppSetting).where(AppSetting.key.in_(setting_keys)))
    await clear_persisted_response_cache(db, user_id=user_id)
    return counts


@router.post("/import/my-data")
async def import_my_user_data(
    request: Request,
    file: UploadFile = File(...),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    raw_bytes = await file.read()
    if len(raw_bytes) > 100 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Personal data export file exceeds 100 MB limit.")
    try:
        payload = json.loads(raw_bytes.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise HTTPException(status_code=400, detail=f"Invalid JSON export file: {exc}") from exc

    if not isinstance(payload, dict) or payload.get("format") != "koshx-user-export-v1" or not isinstance(payload.get("data"), dict):
        raise HTTPException(status_code=400, detail="Unsupported file format. Expected a KoshX personal data JSON export.")

    data = payload["data"]
    uid = current_user.id

    await _wipe_user_finance_data(db, uid)
    await db.flush()

    counts: dict[str, int] = {}

    # 1. Match or create shared assets cleanly so global catalog/prices stay intact
    asset_id_map: dict[int, int] = {}
    raw_assets = data.get("assets") or []
    existing_assets = (await db.execute(select(Asset))).scalars().all()
    asset_lookup = {(a.asset_class, a.symbol_or_amfi_code): a for a in existing_assets}
    for ra in raw_assets:
        old_aid = ra.get("id")
        if old_aid is None:
            continue
        key = (str(ra.get("asset_class") or ""), str(ra.get("symbol_or_amfi_code") or ""))
        found = asset_lookup.get(key)
        if found is None:
            vals = _coerce_table_row(Asset.__table__, ra, exclude_cols={"id"})
            found = Asset(**vals)
            db.add(found)
            await db.flush()
            asset_lookup[key] = found
        asset_id_map[int(old_aid)] = found.id

    # 2. Holders forced to current_user.id
    holder_id_map: dict[int, int] = {}
    for rh in data.get("holders") or []:
        old_hid = rh.get("id")
        vals = _coerce_table_row(Holder.__table__, rh, overrides={"user_id": uid}, exclude_cols={"id"})
        h_obj = Holder(**vals)
        db.add(h_obj)
        await db.flush()
        if old_hid is not None:
            holder_id_map[int(old_hid)] = h_obj.id
    counts["holders"] = len(holder_id_map)

    # 3. Transactions
    tx_rows = []
    for rt in data.get("transactions") or []:
        nh = holder_id_map.get(int(rt["holder_id"])) if rt.get("holder_id") is not None else None
        na = asset_id_map.get(int(rt["asset_id"])) if rt.get("asset_id") is not None else None
        if nh is None or na is None:
            continue
        tx_rows.append(_coerce_table_row(Transaction.__table__, rt, overrides={"holder_id": nh, "asset_id": na}, exclude_cols={"id"}))
    if tx_rows:
        await db.execute(Transaction.__table__.insert(), tx_rows)
    counts["transactions"] = len(tx_rows)

    # 4. Bank Accounts + Manual Balances
    bank_id_map: dict[int, int] = {}
    for rb in data.get("bank_accounts") or []:
        nh = holder_id_map.get(int(rb["holder_id"])) if rb.get("holder_id") is not None else None
        if nh is None:
            continue
        old_bid = rb.get("id")
        b_obj = BankAccount(**_coerce_table_row(BankAccount.__table__, rb, overrides={"holder_id": nh}, exclude_cols={"id"}))
        db.add(b_obj)
        await db.flush()
        if old_bid is not None:
            bank_id_map[int(old_bid)] = b_obj.id
    counts["bank_accounts"] = len(bank_id_map)

    mb_rows = []
    for rm in data.get("manual_balances") or []:
        nb = bank_id_map.get(int(rm["account_id"])) if rm.get("account_id") is not None else None
        if nb is None:
            continue
        mb_rows.append(_coerce_table_row(ManualBalance.__table__, rm, overrides={"account_id": nb}, exclude_cols={"id"}))
    if mb_rows:
        await db.execute(ManualBalance.__table__.insert(), mb_rows)

    # 5. Fixed Deposits (remap IDs for goal_allocations)
    fd_id_map: dict[int, int] = {}
    for rf in data.get("fixed_deposits") or []:
        nh = holder_id_map.get(int(rf["holder_id"])) if rf.get("holder_id") is not None else None
        if nh is None:
            continue
        old_fid = rf.get("id")
        f_obj = FixedDeposit(**_coerce_table_row(FixedDeposit.__table__, rf, overrides={"holder_id": nh}, exclude_cols={"id"}))
        db.add(f_obj)
        await db.flush()
        if old_fid is not None:
            fd_id_map[int(old_fid)] = f_obj.id
    counts["fixed_deposits"] = len(fd_id_map)

    # 6. PPF / EPF Accounts + Ledger
    ppf_id_map: dict[int, int] = {}
    for rp in data.get("ppf_epf_accounts") or []:
        nh = holder_id_map.get(int(rp["holder_id"])) if rp.get("holder_id") is not None else None
        if nh is None:
            continue
        old_pid = rp.get("id")
        p_obj = PpfEpfAccount(**_coerce_table_row(PpfEpfAccount.__table__, rp, overrides={"holder_id": nh}, exclude_cols={"id"}))
        db.add(p_obj)
        await db.flush()
        if old_pid is not None:
            ppf_id_map[int(old_pid)] = p_obj.id
    counts["ppf_epf_accounts"] = len(ppf_id_map)

    ppf_ledger_rows = []
    for rpl in data.get("ppf_epf_ledger") or []:
        np = ppf_id_map.get(int(rpl["account_id"])) if rpl.get("account_id") is not None else None
        if np is None:
            continue
        ppf_ledger_rows.append(_coerce_table_row(PpfEpfLedger.__table__, rpl, overrides={"account_id": np}, exclude_cols={"id"}))
    if ppf_ledger_rows:
        await db.execute(PpfEpfLedger.__table__.insert(), ppf_ledger_rows)

    # 7. NPS Contributions & Valuations
    nps_c_rows = [
        _coerce_table_row(
            NpsContribution.__table__,
            r,
            overrides={"holder_id": holder_id_map[int(r["holder_id"])]},
            exclude_cols={"id"},
        )
        for r in (data.get("nps_contributions") or [])
        if r.get("holder_id") is not None and int(r["holder_id"]) in holder_id_map
    ]
    if nps_c_rows:
        await db.execute(NpsContribution.__table__.insert(), nps_c_rows)
    nps_v_rows = [
        _coerce_table_row(
            NpsValuation.__table__,
            r,
            overrides={"holder_id": holder_id_map[int(r["holder_id"])]},
            exclude_cols={"id"},
        )
        for r in (data.get("nps_valuations") or [])
        if r.get("holder_id") is not None and int(r["holder_id"]) in holder_id_map
    ]
    if nps_v_rows:
        await db.execute(NpsValuation.__table__.insert(), nps_v_rows)

    # 8. Loans + Rate Changes + Prepayments
    loan_id_map: dict[int, int] = {}
    for rl in data.get("loans") or []:
        nh = holder_id_map.get(int(rl["holder_id"])) if rl.get("holder_id") is not None else None
        if nh is None:
            continue
        old_lid = rl.get("id")
        l_obj = Loan(**_coerce_table_row(Loan.__table__, rl, overrides={"holder_id": nh}, exclude_cols={"id"}))
        db.add(l_obj)
        await db.flush()
        if old_lid is not None:
            loan_id_map[int(old_lid)] = l_obj.id
    counts["loans"] = len(loan_id_map)

    lr_rows = [
        _coerce_table_row(
            LoanRateChange.__table__,
            r,
            overrides={"loan_id": loan_id_map[int(r["loan_id"])]},
            exclude_cols={"id"},
        )
        for r in (data.get("loan_rate_changes") or [])
        if r.get("loan_id") is not None and int(r["loan_id"]) in loan_id_map
    ]
    if lr_rows:
        await db.execute(LoanRateChange.__table__.insert(), lr_rows)
    lp_rows = [
        _coerce_table_row(
            LoanPrepayment.__table__,
            r,
            overrides={"loan_id": loan_id_map[int(r["loan_id"])]},
            exclude_cols={"id"},
        )
        for r in (data.get("loan_prepayments") or [])
        if r.get("loan_id") is not None and int(r["loan_id"]) in loan_id_map
    ]
    if lp_rows:
        await db.execute(LoanPrepayment.__table__.insert(), lp_rows)

    # 9. Goals + Goal Allocations
    goal_id_map: dict[int, int] = {}
    for rg in data.get("goals") or []:
        old_gid = rg.get("id")
        nh = holder_id_map.get(int(rg["holder_id"])) if rg.get("holder_id") is not None else None
        g_obj = Goal(**_coerce_table_row(Goal.__table__, rg, overrides={"user_id": uid, "holder_id": nh}, exclude_cols={"id"}))
        db.add(g_obj)
        await db.flush()
        if old_gid is not None:
            goal_id_map[int(old_gid)] = g_obj.id
    counts["goals"] = len(goal_id_map)

    ga_rows = []
    for rga in data.get("goal_allocations") or []:
        ng = goal_id_map.get(int(rga["goal_id"])) if rga.get("goal_id") is not None else None
        if ng is None:
            continue
        ga_rows.append(
            _coerce_table_row(
                GoalAllocation.__table__,
                rga,
                overrides={
                    "goal_id": ng,
                    "holder_id": holder_id_map.get(int(rga["holder_id"])) if rga.get("holder_id") is not None else None,
                    "asset_id": asset_id_map.get(int(rga["asset_id"])) if rga.get("asset_id") is not None else None,
                    "fixed_deposit_id": fd_id_map.get(int(rga["fixed_deposit_id"])) if rga.get("fixed_deposit_id") is not None else None,
                    "ppf_epf_account_id": ppf_id_map.get(int(rga["ppf_epf_account_id"])) if rga.get("ppf_epf_account_id") is not None else None,
                    "bank_account_id": bank_id_map.get(int(rga["bank_account_id"])) if rga.get("bank_account_id") is not None else None,
                },
                exclude_cols={"id"},
            )
        )
    if ga_rows:
        await db.execute(GoalAllocation.__table__.insert(), ga_rows)

    # 10. Tax Manual Incomes & Taxes Paid
    tmi_rows = [
        _coerce_table_row(
            TaxManualIncome.__table__,
            r,
            overrides={"holder_id": holder_id_map[int(r["holder_id"])]},
            exclude_cols={"id"},
        )
        for r in (data.get("tax_manual_incomes") or [])
        if r.get("holder_id") is not None and int(r["holder_id"]) in holder_id_map
    ]
    if tmi_rows:
        await db.execute(TaxManualIncome.__table__.insert(), tmi_rows)
    ri_rows = [
        _coerce_table_row(
            RecurringIncome.__table__,
            r,
            overrides={"holder_id": holder_id_map[int(r["holder_id"])]},
            exclude_cols={"id"},
        )
        for r in (data.get("recurring_incomes") or [])
        if r.get("holder_id") is not None and int(r["holder_id"]) in holder_id_map
    ]
    if ri_rows:
        await db.execute(RecurringIncome.__table__.insert(), ri_rows)
    counts["recurring_incomes"] = len(ri_rows)
    tp_rows = [
        _coerce_table_row(
            TaxPaid.__table__,
            r,
            overrides={"holder_id": holder_id_map[int(r["holder_id"])]},
            exclude_cols={"id"},
        )
        for r in (data.get("taxes_paid") or [])
        if r.get("holder_id") is not None and int(r["holder_id"]) in holder_id_map
    ]
    if tp_rows:
        await db.execute(TaxPaid.__table__.insert(), tp_rows)
    counts["taxes_paid"] = len(tp_rows)

    # 11. MF Watchlist
    wl_rows = [
        _coerce_table_row(MfWatchlist.__table__, r, overrides={"user_id": uid}, exclude_cols={"id"})
        for r in (data.get("mf_watchlist") or [])
    ]
    if wl_rows:
        await db.execute(MfWatchlist.__table__.insert(), wl_rows)

    # 12. Credit Cards & Vehicles (isolated modules)
    cc_id_map: dict[int, int] = {}
    for r in data.get("credit_cards") or []:
        old_id = int(r["id"])
        hid = holder_id_map.get(int(r["holder_id"])) if r.get("holder_id") is not None else None
        row_d = _coerce_table_row(
            CreditCard.__table__,
            r,
            overrides={"user_id": uid, "holder_id": hid},
            exclude_cols={"id"},
        )
        res = await db.execute(CreditCard.__table__.insert().values(**row_d))
        cc_id_map[old_id] = int(res.inserted_primary_key[0])
    counts["credit_cards"] = len(cc_id_map)

    for tbl, key in (
        (CreditCardPointValueHistory.__table__, "credit_card_point_value_history"),
        (CreditCardMonthlyLog.__table__, "credit_card_monthly_logs"),
        (CreditCardMilestone.__table__, "credit_card_milestones"),
    ):
        rows_in = [
            _coerce_table_row(tbl, r, overrides={"card_id": cc_id_map[int(r["card_id"])]}, exclude_cols={"id"})
            for r in (data.get(key) or [])
            if r.get("card_id") is not None and int(r["card_id"]) in cc_id_map
        ]
        if rows_in:
            await db.execute(tbl.insert(), rows_in)

    v_id_map: dict[int, int] = {}
    for r in data.get("vehicles") or []:
        old_id = int(r["id"])
        row_d = _coerce_table_row(Vehicle.__table__, r, overrides={"user_id": uid}, exclude_cols={"id"})
        res = await db.execute(Vehicle.__table__.insert().values(**row_d))
        v_id_map[old_id] = int(res.inserted_primary_key[0])
    counts["vehicles"] = len(v_id_map)

    for tbl, key in (
        (FuelLog.__table__, "fuel_logs"),
        (FastagLog.__table__, "fastag_logs"),
        (VehicleAccessory.__table__, "vehicle_accessories"),
        (VehicleSharedReimbursement.__table__, "vehicle_shared_reimbursements"),
        (VehicleNote.__table__, "vehicle_notes"),
        (VehicleServiceRule.__table__, "vehicle_service_rules"),
    ):
        rows_in = [
            _coerce_table_row(tbl, r, overrides={"vehicle_id": v_id_map[int(r["vehicle_id"])]}, exclude_cols={"id"})
            for r in (data.get(key) or [])
            if r.get("vehicle_id") is not None and int(r["vehicle_id"]) in v_id_map
        ]
        if rows_in:
            await db.execute(tbl.insert(), rows_in)

    sv_id_map: dict[int, int] = {}
    for r in data.get("service_visits") or []:
        if r.get("vehicle_id") is None or int(r["vehicle_id"]) not in v_id_map:
            continue
        old_id = int(r["id"])
        row_d = _coerce_table_row(
            ServiceVisit.__table__,
            r,
            overrides={"vehicle_id": v_id_map[int(r["vehicle_id"])]},
            exclude_cols={"id"},
        )
        res = await db.execute(ServiceVisit.__table__.insert().values(**row_d))
        sv_id_map[old_id] = int(res.inserted_primary_key[0])

    sli_rows = [
        _coerce_table_row(
            ServiceLineItem.__table__,
            r,
            overrides={"visit_id": sv_id_map[int(r["visit_id"])]},
            exclude_cols={"id"},
        )
        for r in (data.get("service_line_items") or [])
        if r.get("visit_id") is not None and int(r["visit_id"]) in sv_id_map
    ]
    if sli_rows:
        await db.execute(ServiceLineItem.__table__.insert(), sli_rows)

    # 11c. Insurance Policies + Renewals
    ins_id_map: dict[int, int] = {}
    for r in data.get("insurance_policies") or []:
        old_id = int(r["id"])
        hid = holder_id_map.get(int(r["holder_id"])) if r.get("holder_id") is not None else None
        vid = v_id_map.get(int(r["vehicle_id"])) if r.get("vehicle_id") is not None else None
        row_d = _coerce_table_row(
            InsurancePolicy.__table__,
            r,
            overrides={"user_id": uid, "holder_id": hid, "vehicle_id": vid},
            exclude_cols={"id"},
        )
        res = await db.execute(InsurancePolicy.__table__.insert().values(**row_d))
        ins_id_map[old_id] = int(res.inserted_primary_key[0])
    counts["insurance_policies"] = len(ins_id_map)

    ins_ren_rows = [
        _coerce_table_row(
            InsuranceRenewal.__table__,
            r,
            overrides={"policy_id": ins_id_map[int(r["policy_id"])]},
            exclude_cols={"id"},
        )
        for r in (data.get("insurance_renewals") or [])
        if r.get("policy_id") is not None and int(r["policy_id"]) in ins_id_map
    ]
    if ins_ren_rows:
        await db.execute(InsuranceRenewal.__table__.insert(), ins_ren_rows)

    # 12. User-scoped settings
    raw_settings = data.get("settings")
    if isinstance(raw_settings, dict):
        for base_key in _USER_SETTINGS_KEYS:
            if base_key in raw_settings and raw_settings[base_key] is not None:
                skey = f"{base_key}:u{uid}"
                existing = await db.get(AppSetting, skey)
                if existing:
                    existing.value_json = raw_settings[base_key]
                else:
                    db.add(AppSetting(key=skey, value_json=raw_settings[base_key]))

    await record_audit_log(
        db,
        "USER_IMPORT_FINANCE_DATA",
        actor=current_user,
        request=request,
        details=f"Imported personal wealth data ({counts['holders']} holders, {counts['transactions']} transactions)",
    )
    await invalidate_response_cache(db, user_id=uid)
    return {"imported": True, "counts": counts}


@router.post("/delete/my-data")
async def delete_my_user_data(
    payload: DeleteMyDataRequest,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Delete strictly the current user's finance/tax/goal data (clean slate) without touching account credentials."""
    if payload.confirm_text.strip().upper() != "DELETE":
        raise HTTPException(status_code=422, detail='Please type "DELETE" to confirm erasing your finance data.')

    counts = await _wipe_user_finance_data(db, current_user.id)
    await record_audit_log(
        db,
        "USER_DELETE_FINANCE_DATA",
        actor=current_user,
        request=request,
        details=f"Reset personal finance workspace to clean slate ({sum(counts.values())} records removed)",
    )
    await invalidate_response_cache(db, user_id=current_user.id)
    return {"deleted": True, "counts": counts}


async def _apply_restore_auth_cookie(
    db: AsyncSession,
    response: Response,
    restored_actor: User | None,
    request: Request | None = None,
) -> bool:
    if restored_actor is not None and restored_actor.is_active:
        secret = await get_or_create_session_secret(db)
        token = create_user_session_token(restored_actor, secret)
        response.set_cookie(
            SESSION_COOKIE_NAME,
            token,
            httponly=True,
            samesite="lax",
            secure=cookie_secure_for_request(request),
            path="/",
            max_age=SESSION_TTL_SECONDS,
        )
        return False
    response.delete_cookie(SESSION_COOKIE_NAME, path="/")
    return True


def _resolve_sqlite_db_path(db: AsyncSession) -> Path | None:
    bind = db.get_bind()
    url = getattr(bind, "url", None) or make_url(settings.database_url)
    if url.get_backend_name() != "sqlite" or not url.database or url.database == ":memory:":
        return None
    return Path(url.database)


@router.post("/restore/sqlite")
async def restore_sqlite_backup(
    request: Request,
    response: Response,
    file: UploadFile = File(...),
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Validate and atomically restore a full SQLite .db snapshot onto the active file-backed SQLite database."""
    db_path = _resolve_sqlite_db_path(db)
    if db_path is None:
        raise HTTPException(
            status_code=400,
            detail="SQLite .db restore is only available when running against a file-backed SQLite database.",
        )

    raw_bytes = await file.read()
    if len(raw_bytes) > 200 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Backup file exceeds 200 MB limit.")
    if raw_bytes.startswith(b"\x1f\x8b"):
        try:
            raw_bytes = await asyncio.to_thread(gzip.decompress, raw_bytes)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Invalid gzip SQLite backup: {exc}") from exc
    if len(raw_bytes) > 512 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Decompressed SQLite backup exceeds 512 MB limit.")
    if len(raw_bytes) < 100 or not raw_bytes.startswith(b"SQLite format 3\x00"):
        raise HTTPException(status_code=400, detail="Invalid SQLite database file (missing SQLite format 3 header).")

    actor_id = admin.id
    actor_email = admin.email

    tmp_dir = tempfile.mkdtemp(prefix="koshx_sqlite_restore_")
    uploaded_path = Path(tmp_dir) / "uploaded.db"
    safety_path = Path(tmp_dir) / "safety_pre_restore.db"
    def _validate_and_prep_upload() -> None:
        uploaded_path.write_bytes(raw_bytes)
        check_conn = sqlite3.connect(str(uploaded_path))
        try:
            integrity = check_conn.execute("PRAGMA integrity_check;").fetchone()
            if not integrity or str(integrity[0]).lower() != "ok":
                raise HTTPException(status_code=400, detail="SQLite file failed integrity_check.")
            tables = {
                row[0]
                for row in check_conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
            }
            missing = sorted(_REQUIRED_RESTORE_TABLES - tables)
            if missing:
                raise HTTPException(
                    status_code=400,
                    detail=f"Not a valid KoshX database snapshot (missing tables: {', '.join(missing)}).",
                )
            # Strip any legacy cache tables/rows from pre-split snapshots & vacuum so config DB stays lean
            for legacy_tbl in ("daily_valuation_cache", "mf_catalog", "sync_logs", "response_cache"):
                check_conn.execute(f"DROP TABLE IF EXISTS {legacy_tbl}")
            check_conn.execute("DELETE FROM app_settings WHERE key LIKE ?", (f"{EP_KEY_PREFIX}%",))
            check_conn.execute("DELETE FROM app_settings WHERE key = ?", (EPOCH_SETTING_KEY,))
            if "alembic_version" in tables:
                ver_row = check_conn.execute("SELECT version_num FROM alembic_version LIMIT 1").fetchone()
                if ver_row and ver_row[0] == "a1b2c3d4e5f6":
                    check_conn.execute("UPDATE alembic_version SET version_num = 'b2c3d4e5f6a7'")
            check_conn.commit()
            check_conn.execute("VACUUM")
        except sqlite3.DatabaseError as exc:
            raise HTTPException(status_code=400, detail=f"Corrupt or unreadable SQLite file: {exc}") from exc
        finally:
            check_conn.close()

        # Keep a quick pre-restore snapshot for rollback safety
        if db_path.exists():
            s_src = sqlite3.connect(str(db_path))
            s_dst = sqlite3.connect(str(safety_path))
            try:
                s_src.backup(s_dst)
            finally:
                s_dst.close()
                s_src.close()

    def _swap_sqlite_file() -> None:
        src_conn = sqlite3.connect(str(uploaded_path))
        dst_conn = sqlite3.connect(str(db_path))
        try:
            src_conn.backup(dst_conn)
        finally:
            dst_conn.close()
            src_conn.close()

    try:
        await asyncio.to_thread(_validate_and_prep_upload)

        # Release current session & pooled SQLite connections before overwriting target file
        raw_bind = db.get_bind()
        await db.close()
        if str(getattr(raw_bind, "url", "")) == str(default_engine.url):
            await default_engine.dispose()
        elif raw_bind is not None and hasattr(raw_bind, "dispose"):
            await greenlet_spawn(raw_bind.dispose)

        for suffix in ("-wal", "-shm"):
            Path(f"{db_path}{suffix}").unlink(missing_ok=True)

        try:
            await asyncio.to_thread(_swap_sqlite_file)
        except Exception as exc:
            if safety_path.exists():
                shutil.copy2(str(safety_path), str(db_path))
            raise HTTPException(status_code=500, detail=f"Failed to replace SQLite database: {exc}") from exc

        await invalidate_response_cache(None, global_scope=True)
        invalidate_session_secret_cache()
        from app.main import invalidate_pin_config_cache
        invalidate_pin_config_cache()
        temp_engine = create_engine_from_url(f"sqlite+aiosqlite:///{db_path}")
        try:
            await ensure_cache_tables(temp_engine)
            temp_factory = async_sessionmaker(bind=temp_engine, class_=AsyncSession, expire_on_commit=False)
            async with temp_factory() as fresh_db:
                await fresh_db.execute(delete(DailyValuationCache))
                await fresh_db.execute(delete(ResponseCacheEntry))
                restored_actor = (
                    await fresh_db.execute(select(User).where(User.id == actor_id))
                ).scalars().first()
                if restored_actor is None and actor_email:
                    restored_actor = (
                        await fresh_db.execute(select(User).where(User.email == actor_email))
                    ).scalars().first()
                await record_audit_log(
                    fresh_db,
                    "ADMIN_RESTORE_SQLITE",
                    actor=restored_actor,
                    actor_email=actor_email,
                    request=request,
                    details=f"Restored full SQLite .db snapshot ({len(raw_bytes):,} bytes)",
                )
                await invalidate_response_cache(fresh_db, global_scope=True)
                reauth_required = await _apply_restore_auth_cookie(fresh_db, response, restored_actor, request)
        finally:
            await temp_engine.dispose()

        return {
            "restored": True,
            "format": "sqlite",
            "size_bytes": len(raw_bytes),
            "reauth_required": reauth_required,
        }
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


@router.post("/restore/json")
async def restore_json_backup(
    request: Request,
    response: Response,
    file: UploadFile = File(...),
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    raw_bytes = await file.read()
    if len(raw_bytes) > 200 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="JSON backup file exceeds 200 MB limit.")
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
        if table.schema == CACHE_SCHEMA:
            continue
        await db.execute(table.delete())
    await db.execute(delete(DailyValuationCache))
    await db.execute(delete(ResponseCacheEntry))

    restored_counts: dict[str, int] = {}
    for table in Base.metadata.sorted_tables:
        if table.schema == CACHE_SCHEMA:
            continue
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
            if table.name == "app_settings":
                key_val = str(r.get("key") or "")
                if key_val.startswith(EP_KEY_PREFIX) or key_val == EPOCH_SETTING_KEY:
                    continue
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
        if not parsed_rows:
            continue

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
    await invalidate_response_cache(db, global_scope=True)

    reauth_required = await _apply_restore_auth_cookie(db, response, restored_actor, request)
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
    from app.main import invalidate_pin_config_cache
    invalidate_pin_config_cache()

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
        from app.main import invalidate_pin_config_cache
        invalidate_pin_config_cache()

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
    from app.main import invalidate_pin_config_cache
    invalidate_pin_config_cache()
    response.delete_cookie(SESSION_COOKIE_NAME)
    return {"pin_enabled": False}


_SAFE_BACKUP_NAME_RE = re.compile(r"^koshx_\d{8}_\d{6}\.db(?:\.gz)?$")


def _collect_storage_stats(db: AsyncSession) -> dict[str, Any]:
    cfg_path = _resolve_sqlite_db_path(db)
    cache_raw = resolve_cache_db_path()
    cache_path = Path(cache_raw) if cache_raw and cache_raw != ":memory:" else None

    def _db_bytes(p: Path | None) -> int:
        if p is None or not p.exists():
            return 0
        total = p.stat().st_size
        for s in ("-wal", "-shm"):
            sp = Path(f"{p}{s}")
            if sp.exists():
                total += sp.stat().st_size
        return total

    backups = _list_nightly_backups()
    backup_items = []
    backup_total = 0
    for b in backups:
        st = b.stat()
        backup_total += st.st_size
        backup_items.append({
            "filename": b.name,
            "size_bytes": st.st_size,
            "created_at": datetime.fromtimestamp(st.st_mtime).isoformat(),
        })

    return {
        "config_db_bytes": _db_bytes(cfg_path),
        "cache_db_bytes": _db_bytes(cache_path),
        "backup_count": len(backup_items),
        "backup_total_bytes": backup_total,
        "backups": backup_items,
    }


async def _collect_storage_response(db: AsyncSession) -> dict[str, Any]:
    stats = _collect_storage_stats(db)
    row = await db.get(AppSetting, BACKUP_VERIFICATION_KEY)
    stats["last_verification"] = row.value_json if row and isinstance(row.value_json, dict) else None
    return stats


@router.get("/storage")
async def get_system_storage(
    _admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    return await _collect_storage_response(db)


def _resolve_safe_backup_path(filename: str) -> Path:
    if not _SAFE_BACKUP_NAME_RE.match(filename):
        raise HTTPException(status_code=400, detail="Invalid backup filename")
    base_dir = settings.backup_dir.resolve()
    target = (base_dir / filename).resolve()
    if target.parent != base_dir or not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="Backup file not found")
    return target


@router.get("/backups/{filename}")
async def download_nightly_backup(
    filename: str,
    _admin: User = Depends(require_admin),
) -> FileResponse:
    target = _resolve_safe_backup_path(filename)
    media_type = "application/gzip" if filename.endswith(".gz") else "application/x-sqlite3"
    return FileResponse(str(target), media_type=media_type, filename=filename)


@router.delete("/backups/{filename}")
async def delete_nightly_backup(
    filename: str,
    request: Request,
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    target = _resolve_safe_backup_path(filename)
    target.unlink()
    await record_audit_log(
        db,
        "ADMIN_BACKUP_DELETE",
        actor=admin,
        request=request,
        details=f"Deleted snapshot {filename}",
    )
    await db.commit()
    return {"deleted": filename, **(await _collect_storage_response(db))}


@router.post("/optimize")
async def optimize_system_caches(
    request: Request,
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    await db.execute(delete(ResponseCacheEntry))
    await invalidate_response_cache(db, global_scope=True, commit=False)
    conn = await db.connection()
    await conn.run_sync(run_sqlite_optimize_sync)
    try:
        await conn.exec_driver_sql("PRAGMA wal_checkpoint(TRUNCATE);")
        await conn.exec_driver_sql("PRAGMA cache_db.wal_checkpoint(TRUNCATE);")
    except Exception:
        pass
    await record_audit_log(
        db,
        "ADMIN_OPTIMIZE_CACHE",
        actor=admin,
        request=request,
        details="Cleared response cache and ran SQLite PRAGMA optimize + WAL checkpoint",
    )
    await db.commit()
    return {"optimized": True, **(await _collect_storage_response(db))}


@router.get("/backup-config")
async def get_backup_config(
    _admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    row = await db.get(AppSetting, "automated_backup_config")
    return normalize_backup_config(row.value_json if row and isinstance(row.value_json, dict) else None)


@router.put("/backup-config")
async def update_backup_config(
    payload: BackupConfigUpdate,
    request: Request,
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    cfg = normalize_backup_config(payload.model_dump())
    row = await db.get(AppSetting, "automated_backup_config")
    if row:
        row.value_json = cfg
    else:
        db.add(AppSetting(key="automated_backup_config", value_json=cfg))
    await record_audit_log(
        db,
        "ADMIN_UPDATE_BACKUP_CONFIG",
        actor=admin,
        request=request,
        details=f"Updated automated backup schedule: enabled={cfg['enabled']}, freq={cfg['frequency']}, keep_last={cfg['keep_last']}",
    )
    await db.commit()
    sched = getattr(request.app.state, "scheduler", None)
    if sched is not None:
        from app.main import apply_backup_schedule
        apply_backup_schedule(sched, cfg)
    return cfg


@router.get("/log-retention")
async def get_log_retention_config(
    _admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    row = await db.get(AppSetting, LOG_RETENTION_CONFIG_KEY)
    return normalize_log_retention_config(row.value_json if row and isinstance(row.value_json, dict) else None)


@router.put("/log-retention")
async def update_log_retention_config(
    payload: LogRetentionConfigUpdate,
    request: Request,
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    cfg = normalize_log_retention_config(payload.model_dump())
    row = await db.get(AppSetting, LOG_RETENTION_CONFIG_KEY)
    if row:
        row.value_json = cfg
    else:
        db.add(AppSetting(key=LOG_RETENTION_CONFIG_KEY, value_json=cfg))
    label = "forever (never prune)" if cfg["retention_days"] == 0 else f"{cfg['retention_days']} days"
    await record_audit_log(
        db,
        "ADMIN_UPDATE_LOG_RETENTION",
        actor=admin,
        request=request,
        details=f"Updated audit & sync log retention to {label}",
    )
    await db.commit()
    return cfg


@router.post("/log-retention/prune-now")
async def prune_logs_now(
    request: Request,
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    row = await db.get(AppSetting, LOG_RETENTION_CONFIG_KEY)
    cfg = normalize_log_retention_config(row.value_json if row and isinstance(row.value_json, dict) else None)
    counts = await prune_old_logs(db, retention_days=cfg["retention_days"])
    await record_audit_log(
        db,
        "ADMIN_PRUNE_LOGS",
        actor=admin,
        request=request,
        details=f"Pruned logs (retention={cfg['retention_days']}d): audit={counts['audit_deleted']}, sync={counts['sync_deleted']}",
    )
    await db.commit()
    return {"retention_days": cfg["retention_days"], **counts}


@router.post("/backup/run-now")
async def run_backup_now(
    request: Request,
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    row = await db.get(AppSetting, "automated_backup_config")
    cfg = normalize_backup_config(row.value_json if row and isinstance(row.value_json, dict) else None)
    dest = await asyncio.to_thread(run_automated_nightly_backup, int(cfg["keep_last"]))
    if dest is None:
        raise HTTPException(
            status_code=400,
            detail="SQLite file backup is only available for an existing file-backed SQLite database",
        )
    ok, detail = await asyncio.to_thread(verify_sqlite_backup_file, dest)
    verification = await record_backup_verification(db, dest.name, ok, detail)
    await record_audit_log(
        db,
        "ADMIN_BACKUP_RUN_NOW",
        actor=admin,
        request=request,
        details=f"Created manual snapshot {dest.name} (integrity={'ok' if ok else detail})",
    )
    await db.commit()
    return {"created": dest.name, "verification": verification, **(await _collect_storage_response(db))}


@router.post("/backup/verify-latest")
async def verify_latest_backup(
    request: Request,
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    backups = _list_nightly_backups()
    if not backups:
        raise HTTPException(status_code=404, detail="No backup snapshots found to verify")
    latest = backups[0]
    ok, detail = await asyncio.to_thread(verify_sqlite_backup_file, latest)
    verification = await record_backup_verification(db, latest.name, ok, detail)
    await record_audit_log(
        db,
        "ADMIN_BACKUP_VERIFY",
        actor=admin,
        request=request,
        details=f"Verified snapshot {latest.name}: {'ok' if ok else detail}",
    )
    await db.commit()
    return {"verified": ok, "verification": verification, **(await _collect_storage_response(db))}


class UserPreferencesUpdate(BaseModel):
    preferences: dict[str, Any] = Field(default_factory=dict)


@router.get("/connectivity")
async def get_connectivity_status(
    _current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    snap = get_wan_status_snapshot()
    if snap["checked_at"] is None:
        snap = await probe_wan_connectivity(force=False)
    last_sync = (
        await db.execute(
            select(func.max(SyncLog.finished_at)).where(SyncLog.status.in_(["SUCCESS", "PARTIAL"]))
        )
    ).scalar_one_or_none()
    return {
        **snap,
        "last_successful_sync_at": last_sync.isoformat() if last_sync else None,
    }


@router.post("/connectivity/check")
async def check_connectivity_now(
    _current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    snap = await probe_wan_connectivity(force=True)
    last_sync = (
        await db.execute(
            select(func.max(SyncLog.finished_at)).where(SyncLog.status.in_(["SUCCESS", "PARTIAL"]))
        )
    ).scalar_one_or_none()
    return {
        **snap,
        "last_successful_sync_at": last_sync.isoformat() if last_sync else None,
    }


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


@router.get("/bootstrap")
async def get_system_bootstrap(
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Single-round-trip startup payload combining auth/me, holders, preferences, and connectivity."""
    from app.api.auth import _is_user_pin_enabled, _user_out
    from app.api.deps import resolve_session_users
    from app.models.holder import Holder
    from app.models.user import User

    admin_count = int((await db.execute(select(func.count(User.id)).where(User.role == "ADMIN"))).scalar() or 0)
    user, impersonator = await resolve_session_users(request, db)
    pin_enabled = await _is_user_pin_enabled(db, user.id) if user else False
    auth_payload = {
        "authenticated": user is not None,
        "setup_required": admin_count == 0,
        "user": _user_out(user, pin_enabled=pin_enabled) if user else None,
        "impersonating": impersonator is not None,
        "impersonator": _user_out(impersonator) if impersonator else None,
    }
    if not user:
        return {
            "auth": auth_payload,
            "holders": [],
            "preferences": {},
            "connectivity": None,
        }

    holders = (
        await db.execute(select(Holder).where(Holder.user_id == user.id).order_by(Holder.id))
    ).scalars().all()
    holders_out = [
        {
            "id": h.id,
            "name": h.name,
            "pan": h.pan,
            "dob": h.dob.isoformat() if h.dob else None,
            "is_senior_citizen": h.is_senior_citizen,
            "holder_type": h.holder_type,
            "default_tax_regime": h.default_tax_regime,
            "is_custom_name": h.is_custom_name,
        }
        for h in holders
    ]
    pref_row = await db.get(AppSetting, f"ui_preferences:u{user.id}")
    prefs = dict(pref_row.value_json or {}) if pref_row else {}
    connectivity = await get_connectivity_status(user, db)
    return {
        "auth": auth_payload,
        "holders": holders_out,
        "preferences": prefs,
        "connectivity": connectivity,
    }


TLS_CERT_CONFIG_KEY = "tls_cert_config"


class HttpsGenerateRequest(BaseModel):
    urls: str = Field(default="", max_length=2000)


class HttpsSettingsRequest(BaseModel):
    https_only: bool = False


@router.get("/https/status")
async def get_https_status(
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    from app.api.deps import resolve_session_users
    from app.services.tls_certs import get_tls_status

    status = await asyncio.to_thread(get_tls_status)
    row = await db.get(AppSetting, TLS_CERT_CONFIG_KEY)
    cfg = dict(row.value_json or {}) if row and isinstance(row.value_json, dict) else {}
    https_only = bool(cfg.get("https_only", status["https_only"]))
    user, _ = await resolve_session_users(request, db)
    is_admin = bool(user and user.role == "ADMIN")
    return {
        **status,
        "https_only": https_only,
        "https_port": settings.https_port,
        "urls_input": str(cfg.get("urls_input", "")) if is_admin else None,
    }


@router.get("/https/ca-cert")
async def download_https_ca_cert() -> FileResponse:
    from app.services.tls_certs import ROOT_CA_CERT_NAME, ensure_root_ca, get_certs_dir

    await asyncio.to_thread(ensure_root_ca)
    ca_path = get_certs_dir() / ROOT_CA_CERT_NAME
    if not ca_path.exists():
        raise HTTPException(status_code=404, detail="Root CA certificate not found.")
    return FileResponse(
        path=str(ca_path),
        media_type="application/x-x509-ca-cert",
        filename=ROOT_CA_CERT_NAME,
    )


@router.post("/https/generate")
async def generate_https_certificate(
    payload: HttpsGenerateRequest,
    request: Request,
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    from app.services.tls_certs import generate_server_cert

    status = await asyncio.to_thread(generate_server_cert, payload.urls)
    row = await db.get(AppSetting, TLS_CERT_CONFIG_KEY)
    cfg = dict(row.value_json or {}) if row and isinstance(row.value_json, dict) else {}
    cfg["urls_input"] = payload.urls.strip()
    if row:
        row.value_json = cfg
    else:
        db.add(AppSetting(key=TLS_CERT_CONFIG_KEY, value_json=cfg))
    await record_audit_log(
        db,
        "ADMIN_GENERATE_HTTPS_CERT",
        actor=admin,
        request=request,
        details=f"Generated HTTPS cert with SANs: {', '.join(status['sans'][:10])}",
    )
    await db.commit()
    return {
        **status,
        "https_only": bool(cfg.get("https_only", status["https_only"])),
        "https_port": settings.https_port,
        "urls_input": cfg["urls_input"],
    }


@router.put("/https/settings")
async def update_https_settings(
    payload: HttpsSettingsRequest,
    request: Request,
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    from app.services.tls_certs import ensure_default_certs, get_tls_status, sync_https_only_flag

    if payload.https_only:
        await asyncio.to_thread(ensure_default_certs)
    await asyncio.to_thread(sync_https_only_flag, payload.https_only)
    row = await db.get(AppSetting, TLS_CERT_CONFIG_KEY)
    cfg = dict(row.value_json or {}) if row and isinstance(row.value_json, dict) else {}
    cfg["https_only"] = bool(payload.https_only)
    if row:
        row.value_json = cfg
    else:
        db.add(AppSetting(key=TLS_CERT_CONFIG_KEY, value_json=cfg))
    await record_audit_log(
        db,
        "ADMIN_UPDATE_HTTPS_SETTINGS",
        actor=admin,
        request=request,
        details=f"Updated HTTPS-Only mode: enabled={bool(payload.https_only)}",
    )
    await db.commit()
    status = await asyncio.to_thread(get_tls_status)
    return {
        **status,
        "https_only": bool(payload.https_only),
        "https_port": settings.https_port,
        "urls_input": str(cfg.get("urls_input", "")),
    }
