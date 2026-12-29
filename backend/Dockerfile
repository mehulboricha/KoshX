FROM python:3.12-slim AS base

WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONOPTIMIZE=1 \
    MALLOC_ARENA_MAX=2 \
    OMP_NUM_THREADS=1 \
    OPENBLAS_NUM_THREADS=1 \
    TZ=Asia/Kolkata \
    KOSHX_DATABASE_URL=sqlite+aiosqlite:////data/config/koshx.db \
    KOSHX_CACHE_DATABASE_URL=sqlite+aiosqlite:////data/cache/koshx_cache.db \
    KOSHX_CONFIG_DIR=/data/config \
    KOSHX_CACHE_DIR=/data/cache \
    KOSHX_BACKUP_DIR=/data/cache/backups

COPY pyproject.toml ./
COPY app ./app
COPY alembic.ini ./
COPY alembic ./alembic

RUN pip install --no-cache-dir . && mkdir -p /data/config /data/cache/backups

FROM base AS test
ENV PYTHONOPTIMIZE=
COPY tests ./tests
RUN pip install --no-cache-dir ".[dev]"

FROM base AS runtime
LABEL org.opencontainers.image.source="https://github.com/mehulboricha/KoshX" \
      org.opencontainers.image.description="KoshX Backend API — Self-hosted Indian Family Wealth, Investment & Tax OS" \
      org.opencontainers.image.licenses="MIT"
EXPOSE 8002

CMD ["sh", "-c", "alembic upgrade head && uvicorn app.main:app --host 0.0.0.0 --port 8002 --workers 1 --no-access-log"]
