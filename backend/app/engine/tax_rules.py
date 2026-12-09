from __future__ import annotations

from datetime import date, datetime
from zoneinfo import ZoneInfo

from app.engine.fifo import to_pure_date

IST = ZoneInfo("Asia/Kolkata")


def now_ist() -> datetime:
    return datetime.now(IST)


def today_ist() -> date:
    return now_ist().date()


def get_fy(d: date | datetime) -> str:
    """
    Convert a calendar date to Indian Financial Year string (Apr 1 to Mar 31).
    Example: 2025-04-01 -> 'FY 2025-26', 2026-03-31 -> 'FY 2025-26'.
    """
    dt = to_pure_date(d)
    start_year = dt.year if dt.month >= 4 else dt.year - 1
    end_short = (start_year + 1) % 100
    return f"FY {start_year}-{end_short:02d}"


def fy_bounds(fy: str) -> tuple[date, date]:
    """
    Parse 'FY 2025-26' into (date(2025, 4, 1), date(2026, 3, 31)).
    """
    cleaned = fy.strip().upper().replace("FY", "").strip()
    parts = cleaned.split("-")
    if len(parts) != 2:
        raise ValueError(f"Invalid FY string: {fy}")
    start_year = int(parts[0])
    return date(start_year, 4, 1), date(start_year + 1, 3, 31)


def previous_fy(fy: str) -> str:
    start, _ = fy_bounds(fy)
    prev_start = start.year - 1
    return f"FY {prev_start}-{(prev_start + 1) % 100:02d}"


def list_fys_between(start_date: date | datetime, end_date: date | datetime) -> list[str]:
    s_fy = get_fy(start_date)
    e_fy = get_fy(end_date)
    s_yr = fy_bounds(s_fy)[0].year
    e_yr = fy_bounds(e_fy)[0].year
    return [f"FY {yr}-{(yr + 1) % 100:02d}" for yr in range(s_yr, e_yr + 1)]
