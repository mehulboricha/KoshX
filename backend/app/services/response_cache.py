from __future__ import annotations

import asyncio
import base64
import gc
import gzip
import hashlib
import logging
from collections import OrderedDict
from collections.abc import Awaitable, Callable
from typing import Any

import orjson
from fastapi import Request, Response
from sqlalchemy import delete, exists, select
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.engine.tax_rules import today_ist
from app.models.cache import CACHE_SCHEMA, AppSetting, ResponseCacheEntry
from app.models.holder import Holder
from app.models.user import User

logger = logging.getLogger(__name__)

# (bind_id, namespace, user_id, param_hash) -> (epoch_token, data_dict_or_none, json_bytes_or_none, gzip_bytes_or_none, etag)
_MEM_CACHE: OrderedDict[tuple[int, str, int | None, str], tuple[str, dict[str, Any] | None, bytes | None, bytes | None, str]] = OrderedDict()
_MEM_CACHE_BYTES = 0
_MEM_EPOCHS: dict[tuple[int, str], int] = {}
_INFLIGHT_LOCKS: dict[tuple[int, str, int | None, str], asyncio.Lock] = {}
_GZIP_MIN_BYTES = 1024

EP_KEY_PREFIX = "rcache:"
EPOCH_SETTING_KEY = "perf_cache_epochs"
RESPONSE_CACHE_SCHEMA_VERSION = "v4"

_NAMESPACE_DOMAIN: dict[str, str] = {
    "dashboard_summary": "portfolio",
    "pan_timeline": "portfolio",
    "fy_snapshots": "portfolio",
    "mf_holdings": "portfolio",
    "mf_deep_dive": "portfolio",
    "ltcg_harvesting": "portfolio",
    "gold_summary": "portfolio",
    "bank_accounts": "portfolio",
    "fixed_deposits": "portfolio",
    "ppf_epf": "portfolio",
    "nps_summary": "portfolio",
    "loans": "portfolio",
    "goals": "portfolio",
    "nominees": "portfolio",
    "holders": "portfolio",
    "assets": "portfolio",
    "target_allocation": "portfolio",
    "insurance_list": "insurance",
    "credit_cards_summary": "credit_cards",
    "credit_card_detail": "credit_cards",
    "vehicles_list": "vehicles",
    "vehicle_detail": "vehicles",
    "tax_summary": "tax",
    "capital_gains_matrix": "tax",
    "tax_rules": "tax",
    "taxes_paid": "tax",
    "recurring_incomes": "tax",
    "action_center": "alerts",
    "mf_research_filters": "research",
}


def domain_for_namespace(namespace: str) -> str:
    return _NAMESPACE_DOMAIN.get(namespace, "portfolio")


def domains_for_mutation_path(path: str) -> tuple[str, ...]:
    if path.startswith("/api/action-center"):
        return ("alerts",)
    if path.startswith("/api/tax"):
        return ("tax", "alerts")
    if path.startswith("/api/credit-cards"):
        return ("credit_cards", "alerts")
    if path.startswith("/api/vehicles"):
        return ("vehicles", "alerts")
    if path.startswith("/api/insurance"):
        return ("insurance", "vehicles", "alerts")
    if path.startswith("/api/mf-research"):
        return ("research",)
    return ("portfolio", "tax", "alerts")


def _entry_byte_size(
    value: tuple[str, dict[str, Any] | None, bytes | None, bytes | None, str],
) -> int:
    _epoch, data, raw_bytes, gz_bytes, _etag = value
    size = (len(raw_bytes) if raw_bytes is not None else 0) + (len(gz_bytes) if gz_bytes is not None else 0)
    if data is not None:
        # Approximate Python dict object overhead when raw_bytes isn't present or dict is kept
        size += len(raw_bytes) * 2 if raw_bytes is not None else 4096
    return max(256, size)


def _mem_cache_pop(key: tuple[int, str, int | None, str]) -> None:
    global _MEM_CACHE_BYTES
    removed = _MEM_CACHE.pop(key, None)
    if removed is not None:
        _MEM_CACHE_BYTES = max(0, _MEM_CACHE_BYTES - _entry_byte_size(removed))


def _mem_cache_clear() -> None:
    global _MEM_CACHE_BYTES
    _MEM_CACHE.clear()
    _MEM_CACHE_BYTES = 0


def _mem_cache_set(
    key: tuple[int, str, int | None, str],
    value: tuple[str, dict[str, Any] | None, bytes | None, bytes | None, str],
) -> None:
    global _MEM_CACHE_BYTES
    from app.services.memory_profile import get_memory_limits

    limits = get_memory_limits()
    old = _MEM_CACHE.pop(key, None)
    if old is not None:
        _MEM_CACHE_BYTES = max(0, _MEM_CACHE_BYTES - _entry_byte_size(old))
    _MEM_CACHE[key] = value
    _MEM_CACHE_BYTES += _entry_byte_size(value)
    while len(_MEM_CACHE) > limits.response_cache_max_entries or (
        _MEM_CACHE_BYTES > limits.response_cache_max_bytes and len(_MEM_CACHE) > 1
    ):
        _k, evicted = _MEM_CACHE.popitem(last=False)
        _MEM_CACHE_BYTES = max(0, _MEM_CACHE_BYTES - _entry_byte_size(evicted))


def _bind_id(db: AsyncSession) -> int:
    try:
        bind = db.get_bind()
    except Exception:
        bind = None
    if bind is None:
        return 0
    return id(getattr(bind, "engine", bind))


def _param_hash(params: dict[str, Any]) -> str:
    raw = orjson.dumps(params, default=str, option=orjson.OPT_SORT_KEYS | orjson.OPT_NON_STR_KEYS)
    return hashlib.sha256(raw).hexdigest()[:16]


def _serialize_payload(data: Any) -> tuple[bytes, bytes | None]:
    raw_bytes = orjson.dumps(data, default=str, option=orjson.OPT_NON_STR_KEYS)
    gz_bytes = gzip.compress(raw_bytes, compresslevel=4) if len(raw_bytes) >= _GZIP_MIN_BYTES else None
    return raw_bytes, gz_bytes


async def _load_epochs_from_db(db: AsyncSession) -> dict[str, int]:
    row = await db.get(ResponseCacheEntry, EPOCH_SETTING_KEY)
    if not row or not isinstance(row.value_json, dict):
        return {}
    return {str(k): int(v) for k, v in row.value_json.items() if isinstance(v, (int, float))}


async def get_effective_epoch(
    db: AsyncSession,
    user_id: int | None,
    domain: str = "portfolio",
) -> str:
    bid = _bind_id(db)
    ukey = f"u{user_id}" if user_id is not None else "anon"
    dkey = f"u{user_id}:{domain}" if user_id is not None else f"anon:{domain}"
    g_cached = _MEM_EPOCHS.get((bid, "global"))
    u_cached = _MEM_EPOCHS.get((bid, ukey))
    d_cached = _MEM_EPOCHS.get((bid, dkey))
    if g_cached is not None and u_cached is not None and d_cached is not None:
        return f"{RESPONSE_CACHE_SCHEMA_VERSION}:{today_ist().isoformat()}:g{g_cached}:{ukey}={u_cached}:{domain}={d_cached}"

    epochs = await _load_epochs_from_db(db)
    g_val = int(epochs.get("global", 0))
    u_val = int(epochs.get(ukey, 0))
    d_val = int(epochs.get(dkey, 0))
    _MEM_EPOCHS[(bid, "global")] = g_val
    _MEM_EPOCHS[(bid, ukey)] = u_val
    _MEM_EPOCHS[(bid, dkey)] = d_val
    return f"{RESPONSE_CACHE_SCHEMA_VERSION}:{today_ist().isoformat()}:g{g_val}:{ukey}={u_val}:{domain}={d_val}"


async def invalidate_response_cache(
    db: AsyncSession | None = None,
    *,
    user_id: int | None = None,
    global_scope: bool = False,
    domains: tuple[str, ...] | list[str] | None = None,
    commit: bool = True,
) -> None:
    """
    Bump in-memory and DB-backed cache epochs so subsequent reads recompute cleanly.
    When `domains` is specified for a user-scoped mutation, only those domain namespaces are bumped.
    """
    target_domains = tuple(domains) if domains else None
    if db is not None:
        bid = _bind_id(db)
        epochs = await _load_epochs_from_db(db)
        if global_scope or user_id is None:
            from app.services.portfolio import clear_price_series_cache

            clear_price_series_cache()
            new_g = int(epochs.get("global", 0)) + 1
            epochs["global"] = new_g
            _MEM_EPOCHS[(bid, "global")] = new_g
            for k in list(_MEM_CACHE.keys()):
                if k[0] == bid:
                    _mem_cache_pop(k)
        else:
            ukey = f"u{user_id}"
            if target_domains is None:
                new_u = int(epochs.get(ukey, 0)) + 1
                epochs[ukey] = new_u
                _MEM_EPOCHS[(bid, ukey)] = new_u
                for k in list(_MEM_CACHE.keys()):
                    if k[0] == bid and k[2] in (user_id, None):
                        _mem_cache_pop(k)
            else:
                dom_set = set(target_domains)
                for dom in dom_set:
                    dkey = f"u{user_id}:{dom}"
                    new_d = int(epochs.get(dkey, 0)) + 1
                    epochs[dkey] = new_d
                    _MEM_EPOCHS[(bid, dkey)] = new_d
                for k in list(_MEM_CACHE.keys()):
                    if k[0] == bid and k[2] in (user_id, None) and domain_for_namespace(k[1]) in dom_set:
                        _mem_cache_pop(k)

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
            if global_scope or user_id is None or scope_key == f"u{user_id}" or scope_key.startswith(f"u{user_id}:"):
                _MEM_EPOCHS[(bid, scope_key)] = val + 1
        _mem_cache_clear()


async def clear_persisted_response_cache(db: AsyncSession, user_id: int | None = None) -> None:
    if user_id is None:
        await db.execute(delete(ResponseCacheEntry))
        _mem_cache_clear()
        _MEM_EPOCHS.clear()
    else:
        await db.execute(
            delete(ResponseCacheEntry).where(ResponseCacheEntry.key.like(f"{EP_KEY_PREFIX}u{user_id}:%"))
        )
        bid = _bind_id(db)
        for k in list(_MEM_CACHE.keys()):
            if k[0] == bid and k[2] == user_id:
                _mem_cache_pop(k)


def _get_singleflight_lock(mem_key: tuple[int, str, int | None, str]) -> asyncio.Lock:
    lock = _INFLIGHT_LOCKS.get(mem_key)
    if lock is None:
        if len(_INFLIGHT_LOCKS) > 256:
            unlocked = [k for k, lk in _INFLIGHT_LOCKS.items() if not lk.locked()]
            for k in unlocked:
                _INFLIGHT_LOCKS.pop(k, None)
        lock = asyncio.Lock()
        _INFLIGHT_LOCKS[mem_key] = lock
    return lock


_PENDING_L2_TASKS: set[asyncio.Task[None]] = set()


async def drain_l2_cache_tasks(timeout_s: float = 2.0) -> None:
    """Await any in-flight background L2 cache writes before engine shutdown."""
    pending = list(_PENDING_L2_TASKS)
    if not pending:
        return
    try:
        await asyncio.wait_for(asyncio.gather(*pending, return_exceptions=True), timeout=timeout_s)
    except Exception:
        pass


async def _persist_l2_background(db_key: str, payload: dict[str, Any]) -> None:
    try:
        from app.database import AsyncSessionLocal

        async with AsyncSessionLocal() as bg_db:
            stmt = sqlite_insert(ResponseCacheEntry).values(key=db_key, value_json=payload)
            stmt = stmt.on_conflict_do_update(
                index_elements=[ResponseCacheEntry.key],
                set_={"value_json": payload},
            )
            await bg_db.execute(stmt)
            await bg_db.commit()
    except Exception:
        logger.debug("Background L2 cache persist skipped for %s:%s", CACHE_SCHEMA, db_key, exc_info=True)


async def _get_or_compute_entry(
    db: AsyncSession,
    *,
    namespace: str,
    user_id: int | None,
    params: dict[str, Any],
    compute_fn: Callable[[], Awaitable[dict[str, Any]]],
    persist: bool = True,
    need_dict: bool = True,
    need_raw_bytes: bool = True,
) -> tuple[dict[str, Any] | None, bytes | None, bytes | None, str]:
    bid = _bind_id(db)
    p_hash = _param_hash(params)
    dom = domain_for_namespace(namespace)
    epoch_token = await get_effective_epoch(db, user_id, domain=dom)
    mem_key = (bid, namespace, user_id, p_hash)

    cached = _MEM_CACHE.get(mem_key)
    if cached is not None and cached[0] == epoch_token:
        _MEM_CACHE.move_to_end(mem_key)
        c_epoch, c_data, c_raw, c_gz, c_etag = cached
        if (not need_dict or c_data is not None) and (not need_raw_bytes or c_raw is not None):
            return c_data, c_raw, c_gz, c_etag
        if c_raw is None and c_gz is not None:
            c_raw = gzip.decompress(c_gz)
        if need_dict and c_data is None and c_raw is not None:
            parsed = orjson.loads(c_raw)
            if isinstance(parsed, dict):
                c_data = parsed
        if (not need_dict or c_data is not None) and (not need_raw_bytes or c_raw is not None):
            _mem_cache_set(mem_key, (c_epoch, c_data, c_raw, c_gz, c_etag))
            return c_data, c_raw, c_gz, c_etag

    # Singleflight: coalesce concurrent cache-miss recomputations for the same key
    lock = _get_singleflight_lock(mem_key)
    async with lock:
        epoch_token = await get_effective_epoch(db, user_id, domain=dom)
        cached = _MEM_CACHE.get(mem_key)
        if cached is not None and cached[0] == epoch_token:
            _MEM_CACHE.move_to_end(mem_key)
            c_epoch, c_data, c_raw, c_gz, c_etag = cached
            if c_raw is None and c_gz is not None and (need_raw_bytes or need_dict):
                c_raw = gzip.decompress(c_gz)
            if need_dict and c_data is None and c_raw is not None:
                parsed = orjson.loads(c_raw)
                if isinstance(parsed, dict):
                    c_data = parsed
            if (not need_dict or c_data is not None) and (not need_raw_bytes or c_raw is not None):
                _mem_cache_set(mem_key, (c_epoch, c_data, c_raw, c_gz, c_etag))
                return c_data, c_raw, c_gz, c_etag

        etag = f'W/"{epoch_token}:{p_hash}"'
        db_key = f"{EP_KEY_PREFIX}u{user_id if user_id is not None else 'all'}:{namespace}:{p_hash}"
        if persist:
            row = await db.get(ResponseCacheEntry, db_key)
            if row and isinstance(row.value_json, dict) and row.value_json.get("epoch") == epoch_token:
                gz_b64 = row.value_json.get("gz_b64")
                if isinstance(gz_b64, str):
                    gz_bytes = base64.b64decode(gz_b64)
                    raw_bytes = gzip.decompress(gz_bytes) if (need_raw_bytes or need_dict) else None
                    data = orjson.loads(raw_bytes) if (need_dict and raw_bytes is not None) else None
                    if not need_dict or isinstance(data, dict):
                        _mem_cache_set(mem_key, (epoch_token, data, raw_bytes, gz_bytes, etag))
                        return data, raw_bytes, gz_bytes, etag
                data = row.value_json.get("data")
                if isinstance(data, dict):
                    raw_bytes, gz_bytes = _serialize_payload(data)
                    _mem_cache_set(mem_key, (epoch_token, data, raw_bytes, gz_bytes, etag))
                    return data, raw_bytes, gz_bytes, etag

        result = await compute_fn()
        raw_bytes, gz_bytes = _serialize_payload(result)
        # Keep only compact gz_bytes in L1 when gzip-compressed and caller doesn't need the dict
        l1_data = result if (need_dict or gz_bytes is None) else None
        l1_raw = raw_bytes if (need_raw_bytes or gz_bytes is None) else None
        _mem_cache_set(mem_key, (epoch_token, l1_data, l1_raw, gz_bytes, etag))

        if persist:
            payload = (
                {"epoch": epoch_token, "gz_b64": base64.b64encode(gz_bytes).decode("ascii")}
                if gz_bytes is not None
                else {"epoch": epoch_token, "data": result}
            )
            try:
                from app.database import engine as main_engine

                bind = db.get_bind()
                dialect_name = bind.dialect.name if bind is not None else "sqlite"
                is_main_sqlite = dialect_name == "sqlite" and getattr(bind, "engine", bind) is main_engine.sync_engine
                if is_main_sqlite:
                    task = asyncio.create_task(_persist_l2_background(db_key, payload))
                    _PENDING_L2_TASKS.add(task)
                    task.add_done_callback(_PENDING_L2_TASKS.discard)
                else:
                    if dialect_name == "sqlite":
                        stmt = sqlite_insert(ResponseCacheEntry).values(key=db_key, value_json=payload)
                        stmt = stmt.on_conflict_do_update(
                            index_elements=[ResponseCacheEntry.key],
                            set_={"value_json": payload},
                        )
                        await db.execute(stmt)
                    else:
                        existing = await db.get(ResponseCacheEntry, db_key)
                        if existing:
                            existing.value_json = payload
                        else:
                            db.add(ResponseCacheEntry(key=db_key, value_json=payload))
                    await db.commit()
            except Exception:
                await db.rollback()
                logger.debug("Response cache persist skipped for %s:%s", CACHE_SCHEMA, db_key, exc_info=True)

        return result, raw_bytes, gz_bytes, etag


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
    data, _raw_bytes, _gz_bytes, _etag = await _get_or_compute_entry(
        db,
        namespace=namespace,
        user_id=user_id,
        params=params,
        compute_fn=compute_fn,
        persist=persist,
    )
    return data


async def serve_cached_json(
    request: Request | None,
    db: AsyncSession,
    *,
    namespace: str,
    user_id: int | None,
    params: dict[str, Any],
    compute_fn: Callable[[], Awaitable[dict[str, Any]]],
    persist: bool = True,
) -> Response:
    """
    Fast HTTP responder with weak ETag / 304 Not Modified short-circuit and
    pre-serialized / pre-compressed JSON bytes streamed directly without FastAPI re-encoding.
    """
    p_hash = _param_hash(params)
    dom = domain_for_namespace(namespace)
    epoch_token = await get_effective_epoch(db, user_id, domain=dom)
    expected_etag = f'W/"{epoch_token}:{p_hash}"'
    if request is not None:
        inm = request.headers.get("if-none-match")
        if inm and inm.strip() == expected_etag:
            return Response(
                status_code=304,
                headers={"ETag": expected_etag, "Cache-Control": "private, max-age=0, must-revalidate"},
            )

    accept_enc = (request.headers.get("accept-encoding", "") if request is not None else "").lower()
    wants_gzip = "gzip" in accept_enc
    _data, raw_bytes, gz_bytes, etag = await _get_or_compute_entry(
        db,
        namespace=namespace,
        user_id=user_id,
        params=params,
        compute_fn=compute_fn,
        persist=persist,
        need_dict=False,
        need_raw_bytes=not wants_gzip,
    )
    if gz_bytes is not None and wants_gzip:
        return Response(
            content=gz_bytes,
            media_type="application/json",
            headers={
                "ETag": etag,
                "Cache-Control": "private, max-age=0, must-revalidate",
                "Content-Encoding": "gzip",
                "Vary": "Accept-Encoding",
            },
        )
    if raw_bytes is None and gz_bytes is not None:
        raw_bytes = gzip.decompress(gz_bytes)
    return Response(
        content=raw_bytes or b"{}",
        media_type="application/json",
        headers={"ETag": etag, "Cache-Control": "private, max-age=0, must-revalidate"},
    )


async def prewarm_portfolio_caches(db: AsyncSession, user_id: int | None = None) -> int:
    """Pre-compute heavy dashboard/holdings/gold/tax/wealth/action-center payloads so UI loads instantly."""
    from app.api.action_center import _compute_action_center_uncached
    from app.api.mf_research import get_research_filters
    from app.api.wealth import _get_nominee_matrix_uncached, _list_loans_uncached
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
            pref_row = await db.get(AppSetting, f"ui_preferences:u{uid}")
            prefs = pref_row.value_json if pref_row and isinstance(pref_row.value_json, dict) else {}
            pref_tf = str(prefs.get("dashboard_timeframe") or "ALL").upper()
            pref_liq = bool(prefs.get("liquidOnly", False))

            heavy_specs: list[tuple[str, dict[str, Any], Callable[[AsyncSession], Awaitable[dict[str, Any]]]]] = [
                (
                    "dashboard_summary",
                    {"holder_id": None, "liquid_only": pref_liq, "timeframe": pref_tf},
                    lambda s, uid=uid, pref_liq=pref_liq, pref_tf=pref_tf: compute_dashboard_summary(
                        s, holder_id=None, liquid_only=pref_liq, timeframe=pref_tf, user_id=uid
                    ),
                ),
            ]
            if pref_tf != "ALL" or pref_liq:
                heavy_specs.append((
                    "dashboard_summary",
                    {"holder_id": None, "liquid_only": False, "timeframe": "ALL"},
                    lambda s, uid=uid: compute_dashboard_summary(
                        s, holder_id=None, liquid_only=False, timeframe="ALL", user_id=uid
                    ),
                ))
            heavy_specs.extend([
                (
                    "pan_timeline",
                    {"start_date": None, "end_date": None, "timeframe": "ALL"},
                    lambda s, uid=uid: compute_pan_timeline(
                        s, start_date=None, end_date=None, timeframe="ALL", user_id=uid
                    ),
                ),
                (
                    "mf_holdings",
                    {"holder_id": None, "include_exited": True, "include_equity": True, "timeframe": "ALL"},
                    lambda s, uid=uid: compute_mf_holdings_with_groups(
                        s, holder_id=None, include_exited=True, include_equity=True, timeframe="ALL", user_id=uid
                    ),
                ),
                (
                    "gold_summary",
                    {"holder_id": None, "timeframe": "ALL"},
                    lambda s, uid=uid: compute_gold_summary(
                        s, holder_id=None, timeframe="ALL", user_id=uid
                    ),
                ),
                (
                    "fy_snapshots",
                    {},
                    lambda s, uid=uid: compute_fy_end_snapshots(s, user_id=uid),
                ),
                (
                    "ltcg_harvesting",
                    {"holder_id": None},
                    lambda s, uid=uid: compute_ltcg_harvesting(s, holder_id=None, user_id=uid),
                ),
            ])

            from app.database import AsyncSessionLocal
            from app.database import engine as main_engine
            from app.services.memory_profile import get_memory_limits

            prewarm_conc = get_memory_limits().prewarm_portfolio_concurrency
            bind = db.get_bind()
            is_main_sqlite = (
                bind is not None
                and bind.dialect.name == "sqlite"
                and getattr(bind, "engine", bind) is main_engine.sync_engine
            )
            if is_main_sqlite and prewarm_conc > 1:
                sem = asyncio.Semaphore(prewarm_conc)

                async def _warm_one(
                    ns: str,
                    prms: dict[str, Any],
                    fn: Callable[[AsyncSession], Awaitable[dict[str, Any]]],
                    target_uid: int = uid,
                    target_sem: asyncio.Semaphore = sem,
                ) -> None:
                    async with target_sem:
                        async with AsyncSessionLocal() as s_db:
                            await get_or_compute_cached(
                                s_db,
                                namespace=ns,
                                user_id=target_uid,
                                params=prms,
                                compute_fn=lambda: fn(s_db),
                            )

                await asyncio.gather(*(_warm_one(ns, prms, fn) for ns, prms, fn in heavy_specs))
            else:
                for ns, prms, fn in heavy_specs:
                    await get_or_compute_cached(
                        db,
                        namespace=ns,
                        user_id=uid,
                        params=prms,
                        compute_fn=lambda fn=fn: fn(db),
                    )
                    await asyncio.sleep(0)
            await get_or_compute_cached(
                db,
                namespace="wealth_loans",
                user_id=uid,
                params={"holder_id": None},
                compute_fn=lambda u=u: _list_loans_uncached(None, u, db),
            )
            await asyncio.sleep(0)
            await get_or_compute_cached(
                db,
                namespace="wealth_nominees",
                user_id=uid,
                params={"holder_id": None},
                compute_fn=lambda u=u: _get_nominee_matrix_uncached(None, u, db),
            )
            await asyncio.sleep(0)
            await get_or_compute_cached(
                db,
                namespace="action_center",
                user_id=uid,
                params={"holder_id": None},
                compute_fn=lambda u=u: _compute_action_center_uncached(None, u, db),
            )
            await asyncio.sleep(0)
            from app.api.credit_cards import get_credit_cards_summary
            from app.api.insurance import list_insurance_policies
            from app.api.vehicles import list_vehicles

            await get_credit_cards_summary(
                request=None,  # type: ignore[arg-type]
                status="ACTIVE",
                holder_id=None,
                include_closed_in_totals=True,
                current_user=u,
                db=db,
            )
            await asyncio.sleep(0)
            await list_vehicles(
                request=None,  # type: ignore[arg-type]
                include_archived=False,
                current_user=u,
                db=db,
            )
            await asyncio.sleep(0)
            await list_insurance_policies(
                request=None,  # type: ignore[arg-type]
                status="ACTIVE",
                policy_type=None,
                holder_id=None,
                vehicle_id=None,
                q="",
                current_user=u,
                db=db,
            )
            await asyncio.sleep(0)
            warmed += 1
        except Exception:
            logger.debug("Prewarm failed for user %s", uid, exc_info=True)
    gc.collect()
    return warmed
