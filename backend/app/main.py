from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager

from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.cron import CronTrigger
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
    mf_research_router,
    mutual_funds_router,
    portfolio_router,
    sync_router,
    system_router,
    tax_router,
    vehicles_router,
    wealth_router,
)
from app.api.system import SESSION_COOKIE_NAME, run_automated_nightly_backup, verify_session_token
from app.config import settings
from app.database import AsyncSessionLocal, engine, ensure_cache_tables, get_db, migrate_legacy_single_db_layout
from app.engine.tax_rules import IST
from app.models.cache import AppSetting
from app.services.auth import ensure_default_admin_user
from app.services.cas_importer import reconcile_misclassified_mf_assets
from app.services.mf_research_svc import prewarm_mf_research_scores, sync_mf_research_catalog
from app.services.price_sync import sync_all_sources
from app.services.response_cache import invalidate_response_cache, prewarm_portfolio_caches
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
    "/api/mf-research/",
    "/api/sync/",
)


async def _nightly_price_sync_job() -> None:
    async with AsyncSessionLocal() as db:
        try:
            await sync_all_sources(db, force=True)
            await ensure_valuation_cache(db)
            await invalidate_response_cache(db, global_scope=True)
            await prewarm_portfolio_caches(db)
        except Exception:
            logger.exception("Nightly price sync failed")


async def _periodic_cache_prewarm_job() -> None:
    async with AsyncSessionLocal() as db:
        try:
            await ensure_valuation_cache(db)
            await prewarm_portfolio_caches(db)
        except Exception:
            logger.exception("Periodic portfolio cache prewarm failed")


def _nightly_backup_job() -> None:
    try:
        run_automated_nightly_backup()
    except Exception:
        logger.exception("Nightly SQLite backup failed")


async def _nightly_mf_research_prewarm_job() -> None:
    async with AsyncSessionLocal() as db:
        try:
            await sync_mf_research_catalog(db, force=False, cooldown_hours=20)
            await prewarm_mf_research_scores(db, batch_limit=300)
        except Exception:
            logger.exception("Nightly MF Research prewarm failed")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    try:
        migrate_legacy_single_db_layout()
        await ensure_cache_tables(engine)
    except Exception:
        logger.exception("Cache/layout initialization skipped")
    async with AsyncSessionLocal() as db:
        try:
            await ensure_default_admin_user(db)
            await reconcile_misclassified_mf_assets(db)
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
        scheduler.add_job(
            _nightly_backup_job,
            trigger=CronTrigger(hour=23, minute=15, timezone=IST),
            id="nightly_sqlite_backup",
            replace_existing=True,
        )
        scheduler.add_job(
            _nightly_mf_research_prewarm_job,
            trigger=CronTrigger(hour=23, minute=30, timezone=IST),
            id="nightly_mf_research_prewarm",
            replace_existing=True,
        )
        scheduler.add_job(
            _periodic_cache_prewarm_job,
            trigger=CronTrigger(hour="*/4", minute=10, timezone=IST),
            id="periodic_portfolio_cache_prewarm",
            replace_existing=True,
        )
        scheduler.start()
        asyncio.create_task(_periodic_cache_prewarm_job())
    try:
        yield
    finally:
        if scheduler is not None:
            scheduler.shutdown(wait=False)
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
            if override is not None:
                async for db in override():
                    row = await db.get(AppSetting, "auth_pin_config")
                    break
            else:
                async with AsyncSessionLocal() as db:
                    row = await db.get(AppSetting, "auth_pin_config")

            if row and row.value_json.get("enabled"):
                token = request.cookies.get(SESSION_COOKIE_NAME)
                secret = row.value_json.get("session_secret")
                if not verify_session_token(token, secret):
                    return JSONResponse(status_code=401, content={"detail": "Authentication required"})

        response = await call_next(request)
        if (
            request.method in {"POST", "PUT", "PATCH", "DELETE"}
            and 200 <= response.status_code < 400
            and path.startswith("/api")
            and not path.startswith(_CACHE_EXEMPT_MUTATION_PREFIXES)
            and not path.endswith(("/simulate", "/preview"))
        ):
            try:
                override = app.dependency_overrides.get(get_db)
                if override is not None:
                    gen = override()
                    db_session = await anext(gen)
                    try:
                        await invalidate_response_cache(db_session, global_scope=True)
                    finally:
                        try:
                            await gen.aclose()
                        except Exception:
                            pass
                else:
                    async with AsyncSessionLocal() as db_session:
                        await invalidate_response_cache(db_session, global_scope=True)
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
        action_center_router,
        system_router,
    ):
        app.include_router(router, prefix="/api")
    return app


app = create_app()
