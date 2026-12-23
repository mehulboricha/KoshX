from __future__ import annotations

import asyncio
import time
import uuid
from dataclasses import dataclass, field
from typing import Any


@dataclass
class JobState:
    job_id: str
    kind: str  # "CAS_IMPORT" | "PRICE_SYNC"
    user_id: int | None = None
    status: str = "RUNNING"  # "RUNNING" | "DONE" | "FAILED"
    stage: str = "QUEUED"
    percent: int = 0
    processed: int = 0
    total: int = 0
    message: str = "Starting..."
    result: dict[str, Any] | list[dict[str, Any]] | None = None
    error: str | None = None
    created_at: float = field(default_factory=time.time)
    updated_at: float = field(default_factory=time.time)

    def to_dict(self) -> dict[str, Any]:
        return {
            "job_id": self.job_id,
            "kind": self.kind,
            "status": self.status,
            "stage": self.stage,
            "percent": self.percent,
            "processed": self.processed,
            "total": self.total,
            "message": self.message,
            "result": self.result,
            "error": self.error,
        }


_JOBS: dict[str, JobState] = {}
_TASKS: dict[str, asyncio.Task[None]] = {}


def _prune_old_jobs() -> None:
    if len(_JOBS) <= 50:
        return
    cutoff = time.time() - 3600
    stale = [jid for jid, job in _JOBS.items() if job.status != "RUNNING" and job.updated_at < cutoff]
    for jid in stale:
        _JOBS.pop(jid, None)
        _TASKS.pop(jid, None)


def create_job(kind: str, message: str = "Queued...", *, user_id: int | None = None) -> JobState:
    _prune_old_jobs()
    jid = uuid.uuid4().hex[:12]
    job = JobState(job_id=jid, kind=kind, user_id=user_id, message=message)
    _JOBS[jid] = job
    return job


def get_job(job_id: str) -> JobState | None:
    return _JOBS.get(job_id)


def update_job(
    job_id: str,
    *,
    stage: str | None = None,
    percent: int | None = None,
    processed: int | None = None,
    total: int | None = None,
    message: str | None = None,
) -> None:
    job = _JOBS.get(job_id)
    if not job:
        return
    if stage is not None:
        job.stage = stage
    if percent is not None:
        job.percent = max(0, min(100, percent))
    if processed is not None:
        job.processed = processed
    if total is not None:
        job.total = total
    if message is not None:
        job.message = message
    job.updated_at = time.time()


def complete_job(job_id: str, result: Any, message: str = "Completed") -> None:
    job = _JOBS.get(job_id)
    if not job:
        return
    job.status = "DONE"
    job.stage = "DONE"
    job.percent = 100
    job.message = message
    job.result = result
    job.updated_at = time.time()


def fail_job(job_id: str, error: str) -> None:
    job = _JOBS.get(job_id)
    if not job:
        return
    job.status = "FAILED"
    job.stage = "FAILED"
    job.error = error
    job.message = error
    job.updated_at = time.time()


def register_task(job_id: str, task: asyncio.Task[None]) -> None:
    """Keep a strong reference to running background tasks until completion."""
    _TASKS[job_id] = task
    task.add_done_callback(lambda _t: _TASKS.pop(job_id, None))
