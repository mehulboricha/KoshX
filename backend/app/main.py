from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager
from datetime import UTC, datetime

from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.cron import CronTrigger
from apscheduler.triggers.interval import IntervalTrigger
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse

from app.api import (
    action_center_router,
    admin_users_router,
    auth_router,
    cas_router,
    core_router,
    credit_cards_router,
    gold_router,
    health_router,
    insurance_router,
    mf_research_router,
    mutual_funds_router,
    portfolio_router,
    sync_router,
    system_router,
    tax_router,
    vehicles_router,
    wealth_router,
)
from app.api.system import (
    DEFAULT_BACKUP_CONFIG,
    LOG_RETENTION_CONFIG_KEY,
    SESSION_COOKIE_NAME,
    normalize_backup_config,
    normalize_log_retention_config,
    prune_old_logs,
    record_backup_verification,
    run_automated_nightly_backup,
    verify_session_token,
    verify_sqlite_backup_file,
)
from app.config import settings
from app.database import (
    AsyncSessionLocal,
    engine,
    ensure_cache_tables,
    get_db,
    migrate_legacy_single_db_layout,
    run_sqlite_optimize_sync,
)
from app.engine.tax_rules import IST
from app.models.cache import AppSetting, SyncLog
from app.services.auth import ensure_default_admin_user
from app.services.cas_importer import reconcile_misclassified_mf_assets
from app.services.connectivity import probe_wan_connectivity
from app.services.mf_research_svc import prewarm_mf_research_scores, sync_mf_research_catalog
from app.services.price_sync import sync_all_sources
from app.services.response_cache import (
    domains_for_mutation_path,
    invalidate_response_cache,
    prewarm_portfolio_caches,
)
from app.services.valuation_cache import ensure_valuation_cache

logger = logging.getLogger(__name__)

_AUTH_EXEMPT_PATHS = frozenset({
    "/api/health",
    "/api/auth/me",
    "/api/auth/setup",
    "/api/auth/login",
    "/api/auth/verify-2fa",
    "/api/auth/logout",
    "/api/system/auth/status",
    "/api/system/auth/verify",
})


_CACHE_EXEMPT_MUTATION_PREFIXES = (
    "/api/auth/",
    "/api/system/auth/",
    "/api/system/preferences",
    "/api/system/connectivity",
    "/api/mf-research/",
    "/api/sync/",
)

_GLOBAL_INVALIDATION_PREFIXES = (
    "/api/assets",
    "/api/cas-rules",
    "/api/tax/rules",
    "/api/system/restore",
    "/api/system/backup",
)

# Short-lived in-process cache for global legacy auth_pin_config (invalidated on auth/restore)
_PIN_CONFIG_CACHE: dict[int, tuple[float, dict | None]] = {}


def invalidate_pin_config_cache() -> None:
    _PIN_CONFIG_CACHE.clear()


async def _nightly_price_sync_job() -> None:
    async with AsyncSessionLocal() as db:
        try:
            conn = await probe_wan_connectivity(force=True)
            if not conn["wan_online"]:
                now_utc = datetime.now(UTC)
                db.add(
                    SyncLog(
                        source="SCHEDULER",
                        status="SKIPPED_OFFLINE",
                        assets_updated=0,
                        prices_inserted=0,
                        error_message="WAN offline — skipped scheduled price sync",
                        started_at=now_utc,
                        finished_at=now_utc,
                    )
                )
                await db.commit()
                return
            await sync_all_sources(db, force=True)
            await ensure_valuation_cache(db)
            await invalidate_response_cache(db, global_scope=True)
            await prewarm_portfolio_caches(db)
        except Exception:
            logger.exception("Nightly price sync failed")


async def _periodic_cache_prewarm_job(initial_delay_s: float = 0.0) -> None:
    if initial_delay_s > 0:
        await asyncio.sleep(initial_delay_s)
    async with AsyncSessionLocal() as db:
        try:
            await ensure_valuation_cache(db)
            await prewarm_portfolio_caches(db)
        except Exception:
            logger.exception("Periodic portfolio cache prewarm failed")


async def _nightly_backup_job() -> None:
    keep_last = 14
    try:
        async with AsyncSessionLocal() as db:
            row = await db.get(AppSetting, "automated_backup_config")
            cfg = normalize_backup_config(row.value_json if row and isinstance(row.value_json, dict) else None)
            if not cfg["enabled"]:
                return
            keep_last = int(cfg["keep_last"])
    except Exception:
        logger.debug("Backup config lookup failed, using defaults", exc_info=True)
    try:
        dest = await asyncio.to_thread(run_automated_nightly_backup, keep_last)
        if dest is not None:
            ok, detail = await asyncio.to_thread(verify_sqlite_backup_file, dest)
            if not ok:
                logger.warning("Nightly SQLite backup %s failed integrity check: %s", dest.name, detail)
            async with AsyncSessionLocal() as db:
                await record_backup_verification(db, dest.name, ok, detail)
                await db.commit()
    except Exception:
        logger.exception("Nightly SQLite backup failed")
    try:
        async with engine.begin() as conn:
            await conn.run_sync(run_sqlite_optimize_sync)
    except Exception:
        logger.debug("Nightly SQLite PRAGMA optimize skipped", exc_info=True)


async def _nightly_log_prune_job() -> None:
    try:
        async with AsyncSessionLocal() as db:
            row = await db.get(AppSetting, LOG_RETENTION_CONFIG_KEY)
            cfg = normalize_log_retention_config(row.value_json if row and isinstance(row.value_json, dict) else None)
            if cfg["retention_days"] > 0:
                await prune_old_logs(db, retention_days=cfg["retention_days"])
                await db.commit()
    except Exception:
        logger.exception("Nightly log pruning failed")


def apply_backup_schedule(scheduler: AsyncIOScheduler | None, raw_cfg: dict | None) -> None:
    if scheduler is None:
        return
    cfg = normalize_backup_config(raw_cfg)
    if scheduler.get_job("nightly_sqlite_backup") is not None:
        scheduler.remove_job("nightly_sqlite_backup")
    if not cfg["enabled"]:
        return
    if cfg["frequency"] == "INTERVAL_HOURS":
        trigger = IntervalTrigger(hours=int(cfg["interval_hours"]), timezone=IST)
    elif cfg["frequency"] == "WEEKLY":
        trigger = CronTrigger(
            day_of_week=str(cfg["day_of_week"]),
            hour=int(cfg["hour"]),
            minute=int(cfg["minute"]),
            timezone=IST,
        )
    else:
        trigger = CronTrigger(
            hour=int(cfg["hour"]),
            minute=int(cfg["minute"]),
            timezone=IST,
        )
    scheduler.add_job(
        _nightly_backup_job,
        trigger=trigger,
        id="nightly_sqlite_backup",
        replace_existing=True,
    )


async def _nightly_mf_research_prewarm_job() -> None:
    async with AsyncSessionLocal() as db:
        try:
            conn = await probe_wan_connectivity(force=False)
            if not conn["wan_online"]:
                return
            await sync_mf_research_catalog(db, force=False, cooldown_hours=20)
            await prewarm_mf_research_scores(db, batch_limit=300)
        except Exception:
            logger.exception("Nightly MF Research prewarm failed")


@asynccontextmanager
async def lifespan(app_instance: FastAPI):
    try:
        import anyio

        anyio.to_thread.current_default_thread_limiter().total_tokens = 24
    except Exception:
        pass
    try:
        migrate_legacy_single_db_layout()
        await ensure_cache_tables(engine)
    except Exception:
        logger.exception("Cache/layout initialization skipped")
    backup_cfg: dict | None = None
    async with AsyncSessionLocal() as db:
        try:
            await ensure_default_admin_user(db)
            await reconcile_misclassified_mf_assets(db)
            row = await db.get(AppSetting, "automated_backup_config")
            if row and isinstance(row.value_json, dict):
                backup_cfg = row.value_json
        except Exception:
            logger.exception("Startup initialization skipped")
    scheduler: AsyncIOScheduler | None = None
    if settings.enable_scheduler:
        scheduler = AsyncIOScheduler(timezone=IST)
        scheduler.add_job(
            _nightly_price_sync_job,
            trigger=CronTrigger(hour=23, minute=0, timezone=IST),
            id="nightly_price_sync",
            replace_existing=True,
        )
        apply_backup_schedule(scheduler, backup_cfg or DEFAULT_BACKUP_CONFIG)
        scheduler.add_job(
            _nightly_mf_research_prewarm_job,
            trigger=CronTrigger(hour=23, minute=30, timezone=IST),
            id="nightly_mf_research_prewarm",
            replace_existing=True,
        )
        scheduler.add_job(
            _nightly_log_prune_job,
            trigger=CronTrigger(hour=0, minute=15, timezone=IST),
            id="nightly_log_prune",
            replace_existing=True,
        )
        scheduler.add_job(
            _periodic_cache_prewarm_job,
            trigger=CronTrigger(hour="*/4", minute=10, timezone=IST),
            id="periodic_portfolio_cache_prewarm",
            replace_existing=True,
        )
        scheduler.start()
        app_instance.state.scheduler = scheduler
        from app.services.cpu_pool import warmup_cpu_pool

        asyncio.create_task(warmup_cpu_pool())
        asyncio.create_task(_periodic_cache_prewarm_job(initial_delay_s=15.0))
    try:
        yield
    finally:
        if scheduler is not None:
            scheduler.shutdown(wait=False)
        try:
            from app.services.cpu_pool import shutdown_cpu_pool

            shutdown_cpu_pool()
        except Exception:
            pass
        try:
            from app.services.response_cache import drain_l2_cache_tasks

            await drain_l2_cache_tasks(timeout_s=2.0)
        except Exception:
            pass
        try:
            async with engine.begin() as conn:
                await conn.exec_driver_sql("PRAGMA wal_checkpoint(TRUNCATE);")
                await conn.exec_driver_sql("PRAGMA cache_db.wal_checkpoint(TRUNCATE);")
        except Exception:
            pass
        await engine.dispose()


def create_app() -> FastAPI:
    app = FastAPI(
        title=settings.app_name,
        version=settings.app_version,
        description="KoshX — Self-Hosted Indian Family Wealth, Investment & Tax OS",
        lifespan=lifespan,
    )

    @app.middleware("http")
    async def enforce_local_pin_auth(request: Request, call_next):
        path = request.url.path
        if request.method != "OPTIONS" and path.startswith("/api") and path not in _AUTH_EXEMPT_PATHS:
            override = app.dependency_overrides.get(get_db)
            cache_key = id(override) if override is not None else 0
            now_mono = asyncio.get_running_loop().time()
            cached_pin = _PIN_CONFIG_CACHE.get(cache_key)
            pin_cfg: dict | None = None
            if cached_pin is not None and (now_mono - cached_pin[0]) < 30.0:
                pin_cfg = cached_pin[1]
            else:
                if override is not None:
                    async for db in override():
                        row = await db.get(AppSetting, "auth_pin_config")
                        pin_cfg = row.value_json if row and isinstance(row.value_json, dict) else None
                        break
                else:
                    async with AsyncSessionLocal() as db:
                        row = await db.get(AppSetting, "auth_pin_config")
                        pin_cfg = row.value_json if row and isinstance(row.value_json, dict) else None
                _PIN_CONFIG_CACHE[cache_key] = (now_mono, pin_cfg)

            if pin_cfg and pin_cfg.get("enabled"):
                token = request.cookies.get(SESSION_COOKIE_NAME)
                secret = pin_cfg.get("session_secret")
                if not verify_session_token(token, secret):
                    return JSONResponse(status_code=401, content={"detail": "Authentication required"})

        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")

        if (
            request.method in {"POST", "PUT", "PATCH", "DELETE"}
            and 200 <= response.status_code < 400
            and path.startswith("/api")
            and not path.startswith(_CACHE_EXEMPT_MUTATION_PREFIXES)
            and not path.endswith(("/simulate", "/preview"))
        ):
            try:
                is_global = path.startswith(_GLOBAL_INVALIDATION_PREFIXES)
                uid = getattr(request.state, "current_user_id", None)
                mutated_domains = None if is_global else domains_for_mutation_path(path)
                override = app.dependency_overrides.get(get_db)
                if override is not None:
                    gen = override()
                    db_session = await anext(gen)
                    try:
                        await invalidate_response_cache(
                            db_session,
                            user_id=None if is_global else uid,
                            global_scope=is_global or uid is None,
                            domains=mutated_domains,
                        )
                    finally:
                        try:
                            await gen.aclose()
                        except Exception:
                            pass
                else:
                    async with AsyncSessionLocal() as db_session:
                        await invalidate_response_cache(
                            db_session,
                            user_id=None if is_global else uid,
                            global_scope=is_global or uid is None,
                            domains=mutated_domains,
                        )
            except Exception:
                logger.debug("Response cache invalidation middleware skipped for %s", path, exc_info=True)
        return response

    app.add_middleware(
        GZipMiddleware,
        minimum_size=1024,
        compresslevel=4,
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    for router in (
        health_router,
        auth_router,
        admin_users_router,
        core_router,
        sync_router,
        cas_router,
        portfolio_router,
        mutual_funds_router,
        mf_research_router,
        gold_router,
        wealth_router,
        tax_router,
        credit_cards_router,
        vehicles_router,
        insurance_router,
        action_center_router,
        system_router,
    ):
        app.include_router(router, prefix="/api")
    return app


app = create_app()
