from __future__ import annotations

import os
import shutil
import sqlite3
from collections.abc import AsyncGenerator
from pathlib import Path

import orjson
from sqlalchemy import event
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from app.config import settings

CACHE_SCHEMA = "cache_db"


def _ensure_sqlite_dir(database_url: str) -> None:
    url = make_url(database_url)
    if url.get_backend_name() == "sqlite" and url.database and url.database != ":memory:":
        db_path = Path(url.database)
        db_path.parent.mkdir(parents=True, exist_ok=True)


def resolve_cache_db_path(database_url: str | None = None, cache_database_url: str | None = None) -> str | None:
    url_str = database_url or settings.database_url
    url = make_url(url_str)
    if url.get_backend_name() != "sqlite":
        return None
    if not url.database or url.database == ":memory:":
        return ":memory:"

    cfg_path = Path(url.database).resolve()
    default_cfg_url = make_url(settings.database_url)
    default_cfg_path = (
        Path(default_cfg_url.database).resolve()
        if (default_cfg_url.get_backend_name() == "sqlite" and default_cfg_url.database and default_cfg_url.database != ":memory:")
        else None
    )

    if default_cfg_path is not None and cfg_path == default_cfg_path:
        c_url = make_url(cache_database_url or settings.cache_database_url)
        if c_url.get_backend_name() == "sqlite" and c_url.database and c_url.database != ":memory:":
            c_path = Path(c_url.database).resolve()
            c_path.parent.mkdir(parents=True, exist_ok=True)
            return str(c_path)
        return ":memory:"

    # Isolated test/temp database -> sibling *_cache.db inside the same directory
    c_path = cfg_path.parent / f"{cfg_path.stem}_cache.db"
    c_path.parent.mkdir(parents=True, exist_ok=True)
    return str(c_path)


def attach_cache_db_sync(dbapi_connection, cache_db_path: str | None) -> None:
    from app.services.memory_profile import get_memory_limits

    limits = get_memory_limits()
    sqlite_threads = min(3, max(2, os.cpu_count() or 2))
    cursor = dbapi_connection.cursor()
    cursor.execute("PRAGMA busy_timeout=5000;")
    cursor.execute("PRAGMA journal_mode=WAL;")
    cursor.execute("PRAGMA foreign_keys=ON;")
    cursor.execute("PRAGMA synchronous=NORMAL;")
    cursor.execute("PRAGMA temp_store=MEMORY;")
    cursor.execute(f"PRAGMA threads={sqlite_threads};")
    cursor.execute(f"PRAGMA cache_size=-{limits.sqlite_main_cache_kb};")
    cursor.execute(f"PRAGMA mmap_size={limits.sqlite_mmap_bytes};")
    cursor.execute("PRAGMA wal_autocheckpoint=1000;")
    if cache_db_path:
        escaped = cache_db_path.replace("'", "''")
        cursor.execute(f"ATTACH DATABASE '{escaped}' AS {CACHE_SCHEMA};")
        cursor.execute(f"PRAGMA {CACHE_SCHEMA}.busy_timeout=5000;")
        if cache_db_path != ":memory:":
            cursor.execute(f"PRAGMA {CACHE_SCHEMA}.journal_mode=WAL;")
        cursor.execute(f"PRAGMA {CACHE_SCHEMA}.synchronous=NORMAL;")
        cursor.execute(f"PRAGMA {CACHE_SCHEMA}.threads={sqlite_threads};")
        cursor.execute(f"PRAGMA {CACHE_SCHEMA}.cache_size=-{limits.sqlite_cache_db_cache_kb};")
        cursor.execute(f"PRAGMA {CACHE_SCHEMA}.mmap_size={limits.sqlite_mmap_bytes};")
        cursor.execute(f"PRAGMA {CACHE_SCHEMA}.wal_autocheckpoint=1000;")
    cursor.close()


def migrate_legacy_single_db_layout(search_dirs: tuple[Path, ...] | list[Path] | None = None) -> bool:
    """
    If upgrading an existing single-volume install where target config koshx.db
    doesn't exist yet, safely copy legacy koshx.db (and backups/) into config_dir.
    """
    url = make_url(settings.database_url)
    if url.get_backend_name() != "sqlite" or not url.database or url.database == ":memory:":
        return False
    target_db = Path(url.database)
    config_dir = Path(settings.config_dir)
    cache_dir = Path(settings.cache_dir)
    backup_dir = Path(settings.backup_dir)
    config_dir.mkdir(parents=True, exist_ok=True)
    cache_dir.mkdir(parents=True, exist_ok=True)
    backup_dir.mkdir(parents=True, exist_ok=True)
    if target_db.exists():
        return False

    candidates = (
        [Path(d) / "koshx.db" for d in search_dirs]
        if search_dirs is not None
        else [
            Path("/app/data/koshx.db"),
            target_db.parent.parent / "koshx.db",
            Path("./data/koshx.db"),
        ]
    )
    for src_db in candidates:
        try:
            if src_db.resolve() == target_db.resolve():
                continue
        except OSError:
            continue
        if src_db.exists() and src_db.is_file():
            target_db.parent.mkdir(parents=True, exist_ok=True)
            src_conn = sqlite3.connect(str(src_db))
            dst_conn = sqlite3.connect(str(target_db))
            try:
                src_conn.backup(dst_conn)
            finally:
                dst_conn.close()
                src_conn.close()

            legacy_backups = src_db.parent / "backups"
            if legacy_backups.exists() and legacy_backups.is_dir():
                for f in legacy_backups.glob("koshx_*.db"):
                    dest_f = backup_dir / f.name
                    if not dest_f.exists():
                        shutil.copy2(str(f), str(dest_f))
            return True
    return False


def ensure_cache_tables_sync(sync_conn) -> None:
    from app.models.base import Base

    cache_tables = [t for t in Base.metadata.sorted_tables if t.schema == CACHE_SCHEMA]
    if cache_tables:
        Base.metadata.create_all(sync_conn, tables=cache_tables, checkfirst=True)


async def ensure_cache_tables(target_engine: AsyncEngine) -> None:
    async with target_engine.begin() as conn:
        await conn.run_sync(ensure_cache_tables_sync)


def run_sqlite_optimize_sync(sync_conn) -> None:
    sync_conn.exec_driver_sql("PRAGMA optimize;")
    try:
        sync_conn.exec_driver_sql(f"PRAGMA {CACHE_SCHEMA}.optimize;")
    except Exception:
        pass


def _orjson_dumps(obj: object) -> str:
    return orjson.dumps(obj, default=str, option=orjson.OPT_NON_STR_KEYS).decode("utf-8")


def create_engine_from_url(database_url: str | None = None) -> AsyncEngine:
    url_str = database_url or settings.database_url
    _ensure_sqlite_dir(url_str)
    url = make_url(url_str)
    is_sqlite = url.get_backend_name() == "sqlite"
    cache_db_path = resolve_cache_db_path(url_str) if is_sqlite else None

    from app.services.memory_profile import get_memory_limits

    limits = get_memory_limits()
    connect_args = {"check_same_thread": False} if is_sqlite else {}
    eng_kwargs: dict[str, object] = {
        "echo": False,
        "future": True,
        "connect_args": connect_args,
        "json_serializer": _orjson_dumps,
        "json_deserializer": orjson.loads,
    }
    if is_sqlite and url.database and url.database != ":memory:":
        eng_kwargs["pool_size"] = limits.sqlite_pool_size
        eng_kwargs["max_overflow"] = limits.sqlite_max_overflow
    eng = create_async_engine(url_str, **eng_kwargs)

    if is_sqlite:
        @event.listens_for(eng.sync_engine, "connect")
        def _set_sqlite_pragmas(dbapi_connection, _connection_record) -> None:
            attach_cache_db_sync(dbapi_connection, cache_db_path)

    return eng


engine = create_engine_from_url()
AsyncSessionLocal = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False,
)


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    async with AsyncSessionLocal() as session:
        yield session


def get_session_factory() -> async_sessionmaker[AsyncSession]:
    return AsyncSessionLocal
