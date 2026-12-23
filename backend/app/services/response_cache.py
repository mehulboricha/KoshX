from __future__ import annotations

import asyncio
import hashlib
import json
import logging
from collections import OrderedDict
from collections.abc import Awaitable, Callable
from typing import Any

from sqlalchemy import delete, exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.engine.tax_rules import today_ist
from app.models.cache import CACHE_SCHEMA, ResponseCacheEntry
from app.models.holder import Holder
from app.models.user import User

logger = logging.getLogger(__name__)

_MEM_CACHE: OrderedDict[tuple[int, str, int | None, str], tuple[str, dict[str, Any]]] = OrderedDict()
_MEM_EPOCHS: dict[tuple[int, str], int] = {}
_MAX_MEM_ENTRIES = 512


def _mem_cache_set(
    key: tuple[int, str, int | None, str],
    value: tuple[str, dict[str, Any]],
) -> None:
    if key in _MEM_CACHE:
        _MEM_CACHE.move_to_end(key)
    _MEM_CACHE[key] = value
    while len(_MEM_CACHE) > _MAX_MEM_ENTRIES:
        _MEM_CACHE.popitem(last=False)

EP_KEY_PREFIX = "rcache:"
EPOCH_SETTING_KEY = "perf_cache_epochs"
RESPONSE_CACHE_SCHEMA_VERSION = "v2"


def _bind_id(db: AsyncSession) -> int:
    try:
        bind = db.get_bind()
    except Exception:
        bind = None
    if bind is None:
        return 0
    return id(getattr(bind, "engine", bind))


def _param_hash(params: dict[str, Any]) -> str:
    raw = json.dumps(params, sort_keys=True, default=str)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]


async def _load_epochs_from_db(db: AsyncSession) -> dict[str, int]:
    row = await db.get(ResponseCacheEntry, EPOCH_SETTING_KEY)
    if not row or not isinstance(row.value_json, dict):
        return {}
    return {str(k): int(v) for k, v in row.value_json.items() if isinstance(v, (int, float))}


async def get_effective_epoch(db: AsyncSession, user_id: int | None) -> str:
    bid = _bind_id(db)
    ukey = f"u{user_id}" if user_id is not None else "anon"
    # Fast path from in-memory map if seeded for this DB bind
    g_cached = _MEM_EPOCHS.get((bid, "global"))
    u_cached = _MEM_EPOCHS.get((bid, ukey))
    if g_cached is not None and u_cached is not None:
        return f"{RESPONSE_CACHE_SCHEMA_VERSION}:{today_ist().isoformat()}:g{g_cached}:{ukey}={u_cached}"

    epochs = await _load_epochs_from_db(db)
    g_val = int(epochs.get("global", 0))
    u_val = int(epochs.get(ukey, 0))
    _MEM_EPOCHS[(bid, "global")] = g_val
    _MEM_EPOCHS[(bid, ukey)] = u_val
    return f"{RESPONSE_CACHE_SCHEMA_VERSION}:{today_ist().isoformat()}:g{g_val}:{ukey}={u_val}"


async def invalidate_response_cache(
    db: AsyncSession | None = None,
    *,
    user_id: int | None = None,
    global_scope: bool = False,
    commit: bool = True,
) -> None:
    """
    Bump in-memory (and optional DB-backed) cache epochs so any subsequent read recomputes cleanly.
    """
    if db is not None:
        bid = _bind_id(db)
        epochs = await _load_epochs_from_db(db)
        if global_scope or user_id is None:
            new_g = int(epochs.get("global", 0)) + 1
            epochs["global"] = new_g
            _MEM_EPOCHS[(bid, "global")] = new_g
            for k in list(_MEM_CACHE.keys()):
                if k[0] == bid:
                    _MEM_CACHE.pop(k, None)
        else:
            ukey = f"u{user_id}"
            new_u = int(epochs.get(ukey, 0)) + 1
            epochs[ukey] = new_u
            _MEM_EPOCHS[(bid, ukey)] = new_u
            for k in list(_MEM_CACHE.keys()):
                if k[0] == bid and k[2] in (user_id, None):
                    _MEM_CACHE.pop(k, None)

        row = await db.get(ResponseCacheEntry, EPOCH_SETTING_KEY)
        if row:
            row.value_json = epochs
        else:
            db.add(ResponseCacheEntry(key=EPOCH_SETTING_KEY, value_json=epochs))
        if commit:
            await db.commit()
        else:
            await db.flush()
    else:
        for (bid, scope_key), val in list(_MEM_EPOCHS.items()):
            if global_scope or user_id is None or scope_key == f"u{user_id}":
                _MEM_EPOCHS[(bid, scope_key)] = val + 1
        _MEM_CACHE.clear()


async def clear_persisted_response_cache(db: AsyncSession, user_id: int | None = None) -> None:
    if user_id is None:
        await db.execute(delete(ResponseCacheEntry))
        _MEM_CACHE.clear()
        _MEM_EPOCHS.clear()
    else:
        await db.execute(
            delete(ResponseCacheEntry).where(ResponseCacheEntry.key.like(f"{EP_KEY_PREFIX}u{user_id}:%"))
        )
        bid = _bind_id(db)
        for k in list(_MEM_CACHE.keys()):
            if k[0] == bid and k[2] == user_id:
                _MEM_CACHE.pop(k, None)


async def get_or_compute_cached(
    db: AsyncSession,
    *,
    namespace: str,
    user_id: int | None,
    params: dict[str, Any],
    compute_fn: Callable[[], Awaitable[dict[str, Any]]],
    persist: bool = True,
) -> dict[str, Any]:
    """Return cached response if epoch + IST date match; otherwise compute, cache, and return."""
    bid = _bind_id(db)
    p_hash = _param_hash(params)
    epoch_token = await get_effective_epoch(db, user_id)
    mem_key = (bid, namespace, user_id, p_hash)

    cached = _MEM_CACHE.get(mem_key)
    if cached is not None and cached[0] == epoch_token:
        _MEM_CACHE.move_to_end(mem_key)
        return cached[1]

    db_key = f"{EP_KEY_PREFIX}u{user_id if user_id is not None else 'all'}:{namespace}:{p_hash}"
    if persist:
        row = await db.get(ResponseCacheEntry, db_key)
        if row and isinstance(row.value_json, dict) and row.value_json.get("epoch") == epoch_token:
            data = row.value_json.get("data")
            if isinstance(data, dict):
                _mem_cache_set(mem_key, (epoch_token, data))
                return data

    result = await compute_fn()
    _mem_cache_set(mem_key, (epoch_token, result))

    if persist:
        try:
            payload = {"epoch": epoch_token, "data": result}
            existing = await db.get(ResponseCacheEntry, db_key)
            if existing:
                existing.value_json = payload
            else:
                db.add(ResponseCacheEntry(key=db_key, value_json=payload))
            await db.commit()
        except Exception:
            await db.rollback()
            logger.debug("Response cache persist skipped for %s:%s", CACHE_SCHEMA, db_key, exc_info=True)

    return result


async def prewarm_portfolio_caches(db: AsyncSession, user_id: int | None = None) -> int:
    """Pre-compute heavy dashboard/holdings/gold/tax/wealth/action-center payloads so UI loads instantly."""
    from app.api.action_center import get_action_center
    from app.api.mf_research import get_research_filters
    from app.api.wealth import get_nominee_matrix, list_loans
    from app.services.portfolio import (
        compute_dashboard_summary,
        compute_gold_summary,
        compute_ltcg_harvesting,
        compute_mf_holdings_with_groups,
    )
    from app.services.valuation_cache import compute_fy_end_snapshots, compute_pan_timeline

    stmt = select(User).where(User.is_active.is_(True))
    if user_id is not None:
        stmt = stmt.where(User.id == user_id)
    else:
        stmt = stmt.where(exists(select(Holder.id).where(Holder.user_id == User.id)))
    users = (await db.execute(stmt)).scalars().all()
    warmed = 0

    try:
        admin_or_first = users[0] if users else (await db.execute(select(User).limit(1))).scalar_one_or_none()
        if admin_or_first is not None:
            await get_research_filters(broad_category="", current_user=admin_or_first, db=db)
            await asyncio.sleep(0)
    except Exception:
        logger.debug("Research filters prewarm skipped", exc_info=True)

    for u in users:
        uid = u.id
        try:
            await get_or_compute_cached(
                db,
                namespace="dashboard_summary",
                user_id=uid,
                params={"holder_id": None, "liquid_only": False, "timeframe": "ALL"},
                compute_fn=lambda uid=uid: compute_dashboard_summary(
                    db, holder_id=None, liquid_only=False, timeframe="ALL", user_id=uid
                ),
            )
            await asyncio.sleep(0)
            await get_or_compute_cached(
                db,
                namespace="pan_timeline",
                user_id=uid,
                params={"start_date": None, "end_date": None, "timeframe": "ALL"},
                compute_fn=lambda uid=uid: compute_pan_timeline(
                    db, start_date=None, end_date=None, timeframe="ALL", user_id=uid
                ),
            )
            await asyncio.sleep(0)
            await get_or_compute_cached(
                db,
                namespace="mf_holdings",
                user_id=uid,
                params={"holder_id": None, "include_exited": True, "include_equity": True, "timeframe": "ALL"},
                compute_fn=lambda uid=uid: compute_mf_holdings_with_groups(
                    db, holder_id=None, include_exited=True, include_equity=True, timeframe="ALL", user_id=uid
                ),
            )
            await asyncio.sleep(0)
            await get_or_compute_cached(
                db,
                namespace="gold_summary",
                user_id=uid,
                params={"holder_id": None, "timeframe": "ALL"},
                compute_fn=lambda uid=uid: compute_gold_summary(
                    db, holder_id=None, timeframe="ALL", user_id=uid
                ),
            )
            await asyncio.sleep(0)
            await get_or_compute_cached(
                db,
                namespace="fy_snapshots",
                user_id=uid,
                params={},
                compute_fn=lambda uid=uid: compute_fy_end_snapshots(db, user_id=uid),
            )
            await asyncio.sleep(0)
            await get_or_compute_cached(
                db,
                namespace="ltcg_harvesting",
                user_id=uid,
                params={"holder_id": None},
                compute_fn=lambda uid=uid: compute_ltcg_harvesting(db, holder_id=None, user_id=uid),
            )
            await asyncio.sleep(0)
            await list_loans(holder_id=None, current_user=u, db=db)
            await asyncio.sleep(0)
            await get_nominee_matrix(holder_id=None, current_user=u, db=db)
            await asyncio.sleep(0)
            await get_action_center(holder_id=None, current_user=u, db=db)
            await asyncio.sleep(0)
            warmed += 1
        except Exception:
            logger.debug("Prewarm failed for user %s", uid, exc_info=True)
    return warmed
