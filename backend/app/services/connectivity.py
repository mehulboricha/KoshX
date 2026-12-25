from __future__ import annotations

import logging
import socket
import time
from datetime import UTC, datetime
from typing import Any

import httpx

logger = logging.getLogger(__name__)

_WAN_ONLINE: bool = True
_CIRCUIT_OPEN_UNTIL: float = 0.0
_LAST_CHECKED_AT: datetime | None = None
_LAST_ERROR: str | None = None
_PROBE_TTL_SECONDS = 45.0
_CIRCUIT_COOLDOWN_SECONDS = 90.0


def is_network_error(exc: BaseException) -> bool:
    if isinstance(
        exc,
        (
            httpx.ConnectError,
            httpx.ConnectTimeout,
            httpx.NetworkError,
            socket.gaierror,
        ),
    ):
        return True
    cause = getattr(exc, "__cause__", None) or getattr(exc, "__context__", None)
    if cause is not None and cause is not exc:
        return is_network_error(cause)
    return False


def is_wan_circuit_open() -> bool:
    return time.monotonic() < _CIRCUIT_OPEN_UNTIL


def trip_wan_circuit(exc: BaseException | str, cooldown_seconds: float = _CIRCUIT_COOLDOWN_SECONDS) -> None:
    global _WAN_ONLINE, _CIRCUIT_OPEN_UNTIL, _LAST_CHECKED_AT, _LAST_ERROR
    _WAN_ONLINE = False
    _CIRCUIT_OPEN_UNTIL = time.monotonic() + max(10.0, cooldown_seconds)
    _LAST_CHECKED_AT = datetime.now(UTC)
    _LAST_ERROR = str(exc)[:240]


def mark_wan_online() -> None:
    global _WAN_ONLINE, _CIRCUIT_OPEN_UNTIL, _LAST_CHECKED_AT, _LAST_ERROR
    _WAN_ONLINE = True
    _CIRCUIT_OPEN_UNTIL = 0.0
    _LAST_CHECKED_AT = datetime.now(UTC)
    _LAST_ERROR = None


def get_wan_status_snapshot() -> dict[str, Any]:
    return {
        "wan_online": _WAN_ONLINE and not is_wan_circuit_open(),
        "circuit_open": is_wan_circuit_open(),
        "checked_at": _LAST_CHECKED_AT.isoformat() if _LAST_CHECKED_AT else None,
        "last_error": _LAST_ERROR,
    }


async def probe_wan_connectivity(force: bool = False) -> dict[str, Any]:
    global _LAST_CHECKED_AT
    now_utc = datetime.now(UTC)
    if (
        not force
        and _LAST_CHECKED_AT is not None
        and (now_utc - _LAST_CHECKED_AT).total_seconds() < _PROBE_TTL_SECONDS
    ):
        return get_wan_status_snapshot()

    probe_urls = ("https://api.mfapi.in/mf/122639", "https://www.amfiindia.com/spages/NAVAll.txt")
    last_exc: Exception | None = None
    try:
        async with httpx.AsyncClient(timeout=2.5, follow_redirects=True) as client:
            for url in probe_urls:
                try:
                    resp = await client.head(url)
                    if resp.status_code < 500:
                        mark_wan_online()
                        return get_wan_status_snapshot()
                except Exception as exc:
                    last_exc = exc
                    continue
    except Exception as exc:
        last_exc = exc

    if last_exc is not None:
        trip_wan_circuit(last_exc)
    else:
        trip_wan_circuit("Upstream connectivity probe failed")
    return get_wan_status_snapshot()
