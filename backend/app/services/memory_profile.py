"""Dynamic + explicit memory profile resolution for constrained ARM64 / Raspberry Pi hosts."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from app.config import settings

_GIB = 1024 * 1024 * 1024
_MIB = 1024 * 1024


@dataclass(frozen=True)
class MemoryLimits:
    profile: str  # "low" | "standard"
    cpu_pool_workers: int
    sqlite_pool_size: int
    sqlite_max_overflow: int
    sqlite_main_cache_kb: int
    sqlite_cache_db_cache_kb: int
    sqlite_mmap_bytes: int
    response_cache_max_entries: int
    response_cache_max_bytes: int
    price_series_cache_max: int
    prewarm_portfolio_concurrency: int
    prewarm_mf_concurrency: int
    prewarm_mf_batch_limit: int


def _read_int_file(path: Path) -> int | None:
    try:
        raw = path.read_text(encoding="utf-8").strip()
        if not raw or raw == "max":
            return None
        val = int(raw)
        # Ignore kernel sentinel values (~8 EiB) when no cgroup limit is configured
        if val <= 0 or val > (1 << 50):
            return None
        return val
    except Exception:
        return None


def detect_effective_memory_bytes(
    *,
    cgroup_v2_path: Path = Path("/sys/fs/cgroup/memory.max"),
    cgroup_v1_path: Path = Path("/sys/fs/cgroup/memory/memory.limit_in_bytes"),
    meminfo_path: Path = Path("/proc/meminfo"),
) -> int | None:
    """Return container cgroup memory limit if set, else host MemTotal from /proc/meminfo."""
    for cg_path in (cgroup_v2_path, cgroup_v1_path):
        limit = _read_int_file(cg_path)
        if limit is not None:
            return limit
    try:
        for line in meminfo_path.read_text(encoding="utf-8").splitlines():
            if line.startswith("MemTotal:"):
                parts = line.split()
                if len(parts) >= 2:
                    return int(parts[1]) * 1024
    except Exception:
        pass
    return None


def resolve_memory_profile_name(
    raw_profile: str | None = None,
    *,
    effective_mem_bytes: int | None = None,
) -> str:
    val = (raw_profile if raw_profile is not None else settings.memory_profile or "auto").strip().lower()
    if val in ("low", "standard"):
        return val
    mem = effective_mem_bytes if effective_mem_bytes is not None else detect_effective_memory_bytes()
    if mem is not None and mem <= int(2.0 * _GIB):
        return "low"
    return "standard"


def build_memory_limits(
    raw_profile: str | None = None,
    *,
    effective_mem_bytes: int | None = None,
    cpu_count: int | None = None,
) -> MemoryLimits:
    mem = effective_mem_bytes if effective_mem_bytes is not None else detect_effective_memory_bytes()
    prof = resolve_memory_profile_name(raw_profile, effective_mem_bytes=mem)
    cpus = cpu_count if cpu_count is not None else (os.cpu_count() or 1)

    if prof == "low":
        return MemoryLimits(
            profile="low",
            cpu_pool_workers=0,
            sqlite_pool_size=1,
            sqlite_max_overflow=2,
            sqlite_main_cache_kb=12_288,
            sqlite_cache_db_cache_kb=8_192,
            sqlite_mmap_bytes=16 * _MIB,
            response_cache_max_entries=64,
            response_cache_max_bytes=16 * _MIB,
            price_series_cache_max=96,
            prewarm_portfolio_concurrency=1,
            prewarm_mf_concurrency=2,
            prewarm_mf_batch_limit=150,
        )

    if cpus < 2:
        pool_workers = 0
    elif mem is not None and mem < int(3.5 * _GIB):
        pool_workers = min(2, max(1, cpus - 1))
    else:
        pool_workers = min(3, max(1, cpus - 1))

    return MemoryLimits(
        profile="standard",
        cpu_pool_workers=pool_workers,
        sqlite_pool_size=2,
        sqlite_max_overflow=3,
        sqlite_main_cache_kb=32_768,
        sqlite_cache_db_cache_kb=24_576,
        sqlite_mmap_bytes=64 * _MIB,
        response_cache_max_entries=192,
        response_cache_max_bytes=48 * _MIB,
        price_series_cache_max=256,
        prewarm_portfolio_concurrency=2,
        prewarm_mf_concurrency=3,
        prewarm_mf_batch_limit=300,
    )


_LIMITS: MemoryLimits | None = None


def get_memory_limits() -> MemoryLimits:
    global _LIMITS
    if _LIMITS is None:
        _LIMITS = build_memory_limits()
    return _LIMITS


def reset_memory_limits_cache() -> None:
    global _LIMITS
    _LIMITS = None
