from __future__ import annotations

import asyncio
from logging.config import fileConfig

from alembic import context
from sqlalchemy import event, pool, text
from sqlalchemy.engine import Connection, make_url
from sqlalchemy.ext.asyncio import async_engine_from_config

from app.config import settings
from app.database import (
    _ensure_sqlite_dir,
    attach_cache_db_sync,
    ensure_cache_tables_sync,
    migrate_legacy_single_db_layout,
    resolve_cache_db_path,
)
from app.models import Base

config = context.config

if config.config_file_name is not None:
    fileConfig(config.config_file_name)

target_metadata = Base.metadata


def get_url() -> str:
    return config.get_main_option("sqlalchemy.url") or settings.database_url


def run_migrations_offline() -> None:
    url = get_url()
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
        render_as_batch=True,
    )

    with context.begin_transaction():
        context.run_migrations()


def do_run_migrations(connection: Connection) -> None:
    ensure_cache_tables_sync(connection)
    context.configure(
        connection=connection,
        target_metadata=target_metadata,
        render_as_batch=True,
    )

    with context.begin_transaction():
        context.run_migrations()


async def run_async_migrations() -> None:
    migrate_legacy_single_db_layout()
    url = get_url()
    _ensure_sqlite_dir(url)
    parsed = make_url(url)
    is_sqlite = parsed.get_backend_name() == "sqlite"
    cache_db_path = resolve_cache_db_path(url) if is_sqlite else None

    configuration = config.get_section(config.config_ini_section, {})
    configuration["sqlalchemy.url"] = url

    connectable = async_engine_from_config(
        configuration,
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )
    if is_sqlite:
        @event.listens_for(connectable.sync_engine, "connect")
        def _attach_on_connect(dbapi_connection, _connection_record) -> None:
            attach_cache_db_sync(dbapi_connection, cache_db_path)

    should_vacuum = False
    async with connectable.connect() as connection:
        await connection.run_sync(do_run_migrations)
        await connection.commit()
        if is_sqlite and parsed.database and parsed.database != ":memory:":
            freelist = (await connection.execute(text("PRAGMA main.freelist_count;"))).scalar() or 0
            should_vacuum = int(freelist) > 50

    await connectable.dispose()

    if should_vacuum and parsed.database:
        import sqlite3

        vac_con = sqlite3.connect(parsed.database, isolation_level=None)
        try:
            vac_con.execute("PRAGMA busy_timeout=5000;")
            vac_con.execute("VACUUM;")
        finally:
            vac_con.close()


def run_migrations_online() -> None:
    asyncio.run(run_async_migrations())


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
