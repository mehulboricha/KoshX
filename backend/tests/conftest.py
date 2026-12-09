from __future__ import annotations

from collections.abc import AsyncGenerator
from pathlib import Path

import pytest_asyncio
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.database import create_engine_from_url
from app.models import Base, User
from app.services.auth import hash_password


@pytest_asyncio.fixture
async def db_session(tmp_path: Path) -> AsyncGenerator[AsyncSession, None]:
    db_file = tmp_path / "test_koshx.db"
    engine = create_engine_from_url(f"sqlite+aiosqlite:///{db_file}")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    session_factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)
    async with session_factory() as session:
        session.add(
            User(
                id=1,
                email="test@koshx.local",
                name="Test Admin",
                password_hash=hash_password("TestPass123!"),
                role="ADMIN",
                is_active=True,
            )
        )
        await session.commit()
        yield session

    await engine.dispose()
