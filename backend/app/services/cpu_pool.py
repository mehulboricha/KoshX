from __future__ import annotations

import asyncio
import functools
import multiprocessing
from collections.abc import Callable
from concurrent.futures import ProcessPoolExecutor
from typing import Any, TypeVar

T = TypeVar("T")

_POOL: ProcessPoolExecutor | None = None


def _get_pool() -> ProcessPoolExecutor | None:
    global _POOL
    from app.services.memory_profile import get_memory_limits

    workers = get_memory_limits().cpu_pool_workers
    if workers <= 0:
        return None
    if _POOL is None:
        _POOL = ProcessPoolExecutor(
            max_workers=workers,
            mp_context=multiprocessing.get_context("spawn"),
        )
    return _POOL


def _noop() -> int:
    return 1


async def warmup_cpu_pool() -> None:
    """Pre-spawn worker processes at startup so the first heavy compute pays zero spawn cost."""
    pool = _get_pool()
    if pool is None:
        return
    loop = asyncio.get_running_loop()
    try:
        await loop.run_in_executor(pool, _noop)
    except Exception:
        pass


def get_memory_limits_workers() -> int:
    from app.services.memory_profile import get_memory_limits

    return max(1, get_memory_limits().cpu_pool_workers)


def shutdown_cpu_pool() -> None:
    global _POOL
    if _POOL is not None:
        _POOL.shutdown(wait=False, cancel_futures=True)
        _POOL = None


async def run_cpu_chunks(
    fn: Callable[..., list[T]],
    items: list[Any],
    *extra_args: Any,
    chunk_min: int = 16,
) -> list[T]:
    """
    Execute CPU-bound pure-Python work across multiple cores when running on a
    multi-core host with a non-trivial batch; otherwise run via asyncio.to_thread.
    """
    if not items:
        return []
    pool = _get_pool() if len(items) >= chunk_min else None
    if pool is None:
        return await asyncio.to_thread(fn, items, *extra_args)

    workers = min(get_memory_limits_workers(), len(items))
    mid = (len(items) + workers - 1) // workers
    chunks = [items[i : i + mid] for i in range(0, len(items), mid)]
    loop = asyncio.get_running_loop()
    try:
        results = await asyncio.gather(
            *(loop.run_in_executor(pool, fn, chunk, *extra_args) for chunk in chunks)
        )
        merged: list[T] = []
        for part in results:
            merged.extend(part)
        return merged
    except Exception:
        # Fallback if a caller passes non-picklable objects or runs under constrained fork limits
        return await asyncio.to_thread(fn, items, *extra_args)


async def run_cpu_task(fn: Callable[..., T], *args: Any, **kwargs: Any) -> T:
    """Run a single CPU-bound pure-Python task in ProcessPoolExecutor on multi-core hosts."""
    pool = _get_pool()
    call = functools.partial(fn, *args, **kwargs) if kwargs else functools.partial(fn, *args)
    if pool is None:
        return await asyncio.to_thread(call)
    loop = asyncio.get_running_loop()
    try:
        return await loop.run_in_executor(pool, call)
    except Exception:
        return await asyncio.to_thread(call)
