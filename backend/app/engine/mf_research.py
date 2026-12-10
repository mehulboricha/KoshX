from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Any

from dateutil.relativedelta import relativedelta

from app.engine.pricing import PriceSeries
from app.engine.tax_rules import fy_bounds, list_fys_between
from app.engine.xirr import CashFlow, calculate_xirr

RISK_FREE_ANNUAL_PCT = 6.5


@dataclass(frozen=True)
class NavSeriesStats:
    trailing_returns: dict[str, float | None]
    benchmark_trailing: dict[str, float | None]
    fy_returns: list[dict[str, Any]]
    risk_metrics: dict[str, Any]
    rolling_returns: dict[str, dict[str, Any]]
    quant_score: dict[str, Any]
    signals: list[dict[str, str]]
    chart_series: list[dict[str, Any]]


def _cagr_or_abs(start_px: Decimal, end_px: Decimal, years: float | None) -> float | None:
    if start_px <= 0 or end_px <= 0:
        return None
    ratio = float(end_px / start_px)
    if years is None or years <= 1.0:
        return round((ratio - 1.0) * 100.0, 2)
    return round((math.pow(ratio, 1.0 / years) - 1.0) * 100.0, 2)


def compute_trailing_returns(
    series: PriceSeries,
    as_of: date | None = None,
) -> dict[str, float | None]:
    if not series.dates:
        return {}
    end_dt = as_of or series.dates[-1]
    end_pt = series.get_price_locf(end_dt)
    if not end_pt or end_pt.price <= 0:
        return {}
    first_dt = series.dates[0]
    first_pt = series.get_price_locf(first_dt)

    windows: list[tuple[str, date, float | None]] = [
        ("1M", end_pt.date - relativedelta(months=1), None),
        ("3M", end_pt.date - relativedelta(months=3), None),
        ("6M", end_pt.date - relativedelta(months=6), None),
        ("1Y", end_pt.date - relativedelta(years=1), 1.0),
        ("3Y", end_pt.date - relativedelta(years=3), 3.0),
        ("5Y", end_pt.date - relativedelta(years=5), 5.0),
        ("10Y", end_pt.date - relativedelta(years=10), 10.0),
    ]
    out: dict[str, float | None] = {}
    for label, start_target, yrs in windows:
        if start_target < first_dt:
            out[label] = None
            continue
        st = series.get_price_locf(start_target)
        out[label] = _cagr_or_abs(st.price, end_pt.price, yrs) if st else None

    total_years = max(0.0, (end_pt.date - first_dt).days / 365.25)
    if first_pt and (end_pt.date - first_dt).days >= 30:
        out["INCEPTION"] = _cagr_or_abs(first_pt.price, end_pt.price, total_years if total_years > 1.0 else None)
    else:
        out["INCEPTION"] = None
    return out


def compute_fy_return_table(
    fund_series: PriceSeries,
    bench_series: PriceSeries | None = None,
    max_years: int = 8,
) -> list[dict[str, Any]]:
    if not fund_series.dates:
        return []
    first_dt = fund_series.dates[0]
    last_dt = fund_series.dates[-1]
    fys = list_fys_between(first_dt, last_dt)
    if len(fys) > max_years:
        fys = fys[-max_years:]

    rows: list[dict[str, Any]] = []
    for fy in reversed(fys):
        fy_start, fy_end = fy_bounds(fy)
        prev_mar31 = date(fy_start.year, 3, 31)
        eval_end = min(fy_end, last_dt)
        if prev_mar31 < first_dt:
            continue
        f_op = fund_series.get_price_locf(prev_mar31)
        f_cl = fund_series.get_price_locf(eval_end)
        if not f_op or not f_cl or f_op.price <= 0:
            continue
        f_ret = round(float((f_cl.price - f_op.price) / f_op.price * Decimal("100")), 2)

        b_ret = None
        if bench_series and bench_series.dates and prev_mar31 >= bench_series.dates[0]:
            b_op = bench_series.get_price_locf(prev_mar31)
            b_cl = bench_series.get_price_locf(eval_end)
            if b_op and b_cl and b_op.price > 0:
                b_ret = round(float((b_cl.price - b_op.price) / b_op.price * Decimal("100")), 2)

        rows.append({
            "fy": fy,
            "is_ytd": fy_end > last_dt,
            "fund_return_pct": f_ret,
            "benchmark_return_pct": b_ret,
            "alpha_pct": round(f_ret - b_ret, 2) if b_ret is not None else None,
        })
    return rows


def compute_max_drawdown(series: PriceSeries) -> dict[str, Any]:
    if len(series.dates) < 2:
        return {"max_drawdown_pct": None, "peak_date": None, "trough_date": None, "recovery_days": None}
    peak_px = series.prices[0]
    peak_dt = series.dates[0]
    max_dd = 0.0
    best_peak_dt = peak_dt
    best_trough_dt = peak_dt
    trough_idx = 0

    for i, (dt, px) in enumerate(zip(series.dates, series.prices, strict=False)):
        if px > peak_px:
            peak_px = px
            peak_dt = dt
        elif peak_px > 0:
            dd = float((px - peak_px) / peak_px) * 100.0
            if dd < max_dd:
                max_dd = dd
                best_peak_dt = peak_dt
                best_trough_dt = dt
                trough_idx = i

    recovery_days: int | None = None
    if max_dd < 0:
        peak_val_at_dd = series.get_price_locf(best_peak_dt)
        target_px = peak_val_at_dd.price if peak_val_at_dd else None
        if target_px is not None:
            for dt, px in zip(series.dates[trough_idx + 1 :], series.prices[trough_idx + 1 :], strict=False):
                if px >= target_px:
                    recovery_days = (dt - best_trough_dt).days
                    break

    return {
        "max_drawdown_pct": round(max_dd, 2),
        "peak_date": best_peak_dt.isoformat() if max_dd < 0 else None,
        "trough_date": best_trough_dt.isoformat() if max_dd < 0 else None,
        "recovery_days": recovery_days,
    }


def _aligned_monthly_returns(
    series: PriceSeries,
    start_dt: date,
    end_dt: date,
) -> list[tuple[date, float]]:
    dates_m: list[date] = []
    cur = date(start_dt.year, start_dt.month, 1)
    while cur <= end_dt:
        month_end = cur + relativedelta(months=1, days=-1)
        eval_d = min(month_end, end_dt)
        if eval_d >= start_dt:
            dates_m.append(eval_d)
        cur = cur + relativedelta(months=1)

    pts: list[tuple[date, Decimal]] = []
    for d in dates_m:
        locf = series.get_price_locf(d)
        if locf and locf.price > 0:
            pts.append((d, locf.price))

    rets: list[tuple[date, float]] = []
    for i in range(1, len(pts)):
        prev_px = pts[i - 1][1]
        cur_px = pts[i][1]
        if prev_px > 0:
            rets.append((pts[i][0], float((cur_px - prev_px) / prev_px)))
    return rets


def compute_risk_metrics(
    fund_series: PriceSeries,
    bench_series: PriceSeries | None = None,
    lookback_years: int = 3,
    risk_free_annual_pct: float = RISK_FREE_ANNUAL_PCT,
) -> dict[str, Any]:
    dd_all = compute_max_drawdown(fund_series)
    if len(fund_series.dates) < 30:
        return {**dd_all, "months_sampled": 0}

    end_dt = fund_series.dates[-1]
    start_dt = max(fund_series.dates[0], end_dt - relativedelta(years=lookback_years))
    f_rets = _aligned_monthly_returns(fund_series, start_dt, end_dt)
    n = len(f_rets)
    if n < 6:
        return {**dd_all, "months_sampled": n}

    r_vals = [r for _, r in f_rets]
    mean_m = sum(r_vals) / n
    var_m = sum((r - mean_m) ** 2 for r in r_vals) / max(1, n - 1)
    vol_ann_pct = math.sqrt(var_m) * math.sqrt(12.0) * 100.0

    rf_m = (risk_free_annual_pct / 100.0) / 12.0
    ann_ret_pct = ((1.0 + mean_m) ** 12 - 1.0) * 100.0
    downside_sq = [min(0.0, r - rf_m) ** 2 for r in r_vals]
    down_dev_ann_pct = math.sqrt(sum(downside_sq) / max(1, n - 1)) * math.sqrt(12.0) * 100.0

    sharpe = (ann_ret_pct - risk_free_annual_pct) / vol_ann_pct if vol_ann_pct > 1e-6 else None
    sortino = (ann_ret_pct - risk_free_annual_pct) / down_dev_ann_pct if down_dev_ann_pct > 1e-6 else None

    beta = None
    alpha_pct = None
    r_squared_pct = None
    info_ratio = None
    tracking_err_pct = None
    up_capture_pct = None
    down_capture_pct = None

    if bench_series and bench_series.dates:
        b_start = max(start_dt, bench_series.dates[0])
        b_rets_map = dict(_aligned_monthly_returns(bench_series, b_start, end_dt))
        pairs = [(r, b_rets_map[dt]) for dt, r in f_rets if dt in b_rets_map]
        if len(pairs) >= 6:
            xs = [b for _, b in pairs]
            ys = [f for f, _ in pairs]
            m_x = sum(xs) / len(xs)
            m_y = sum(ys) / len(ys)
            cov = sum((x - m_x) * (y - m_y) for x, y in zip(xs, ys, strict=False)) / max(1, len(pairs) - 1)
            var_x = sum((x - m_x) ** 2 for x in xs) / max(1, len(pairs) - 1)
            var_y = sum((y - m_y) ** 2 for y in ys) / max(1, len(pairs) - 1)

            if var_x > 1e-12:
                beta_val = cov / var_x
                beta = round(beta_val, 2)
                # Jensen's annualized alpha
                alpha_m = (m_y - rf_m) - beta_val * (m_x - rf_m)
                alpha_pct = round(alpha_m * 12.0 * 100.0, 2)
                if var_y > 1e-12:
                    corr = cov / math.sqrt(var_x * var_y)
                    r_squared_pct = round(min(1.0, max(0.0, corr * corr)) * 100.0, 1)

            active_diffs = [f - b for f, b in pairs]
            m_act = sum(active_diffs) / len(active_diffs)
            te_m = math.sqrt(sum((d - m_act) ** 2 for d in active_diffs) / max(1, len(active_diffs) - 1))
            te_ann = te_m * math.sqrt(12.0) * 100.0
            tracking_err_pct = round(te_ann, 2)
            if te_m > 1e-9:
                info_ratio = round((m_act * 12.0) / (te_m * math.sqrt(12.0)), 2)

            up_pairs = [(f, b) for f, b in pairs if b > 0]
            dn_pairs = [(f, b) for f, b in pairs if b < 0]
            if up_pairs:
                avg_f_up = sum(f for f, _ in up_pairs) / len(up_pairs)
                avg_b_up = sum(b for _, b in up_pairs) / len(up_pairs)
                if abs(avg_b_up) > 1e-9:
                    up_capture_pct = round((avg_f_up / avg_b_up) * 100.0, 1)
            if dn_pairs:
                avg_f_dn = sum(f for f, _ in dn_pairs) / len(dn_pairs)
                avg_b_dn = sum(b for _, b in dn_pairs) / len(dn_pairs)
                if abs(avg_b_dn) > 1e-9:
                    down_capture_pct = round((avg_f_dn / avg_b_dn) * 100.0, 1)

    return {
        "months_sampled": n,
        "lookback_years": lookback_years,
        "volatility_pct": round(vol_ann_pct, 2),
        "downside_deviation_pct": round(down_dev_ann_pct, 2),
        "sharpe_ratio": round(sharpe, 2) if sharpe is not None else None,
        "sortino_ratio": round(sortino, 2) if sortino is not None else None,
        "beta": beta,
        "alpha_pct": alpha_pct,
        "r_squared_pct": r_squared_pct,
        "tracking_error_pct": tracking_err_pct,
        "information_ratio": info_ratio,
        "up_capture_pct": up_capture_pct,
        "down_capture_pct": down_capture_pct,
        **dd_all,
    }


def compute_rolling_returns(
    fund_series: PriceSeries,
    bench_series: PriceSeries | None = None,
    window_years: int = 3,
    sample_step_days: int = 14,
) -> dict[str, Any]:
    if not fund_series.dates:
        return {"window_years": window_years, "observations": 0, "series": []}

    first_dt = fund_series.dates[0]
    last_dt = fund_series.dates[-1]
    first_end = first_dt + relativedelta(years=window_years)
    if first_end > last_dt:
        return {"window_years": window_years, "observations": 0, "series": []}

    pts: list[dict[str, Any]] = []
    f_vals: list[float] = []
    beat_bench = 0
    bench_count = 0

    cur = first_end
    while cur <= last_dt:
        start_dt = cur - relativedelta(years=window_years)
        f_st = fund_series.get_price_locf(start_dt)
        f_en = fund_series.get_price_locf(cur)
        if f_st and f_en and f_st.price > 0 and f_en.price > 0:
            f_cagr = _cagr_or_abs(f_st.price, f_en.price, float(window_years))
            if f_cagr is not None:
                f_vals.append(f_cagr)
                b_cagr = None
                if bench_series and bench_series.dates and start_dt >= bench_series.dates[0]:
                    b_st = bench_series.get_price_locf(start_dt)
                    b_en = bench_series.get_price_locf(cur)
                    if b_st and b_en and b_st.price > 0 and b_en.price > 0:
                        b_cagr = _cagr_or_abs(b_st.price, b_en.price, float(window_years))
                if b_cagr is not None:
                    bench_count += 1
                    if f_cagr >= b_cagr:
                        beat_bench += 1
                pts.append({
                    "date": cur.isoformat(),
                    "fund_pct": f_cagr,
                    "benchmark_pct": b_cagr,
                })
        cur = date.fromordinal(cur.toordinal() + sample_step_days)

    if not f_vals:
        return {"window_years": window_years, "observations": 0, "series": []}

    s_vals = sorted(f_vals)
    mid = len(s_vals) // 2
    median = s_vals[mid] if len(s_vals) % 2 == 1 else (s_vals[mid - 1] + s_vals[mid]) / 2.0
    n = len(f_vals)

    return {
        "window_years": window_years,
        "observations": n,
        "min_pct": round(min(f_vals), 2),
        "max_pct": round(max(f_vals), 2),
        "mean_pct": round(sum(f_vals) / n, 2),
        "median_pct": round(median, 2),
        "pct_positive": round(sum(1 for v in f_vals if v > 0) / n * 100.0, 1),
        "pct_above_8": round(sum(1 for v in f_vals if v >= 8.0) / n * 100.0, 1),
        "pct_above_12": round(sum(1 for v in f_vals if v >= 12.0) / n * 100.0, 1),
        "pct_beat_benchmark": round(beat_bench / bench_count * 100.0, 1) if bench_count > 0 else None,
        "series": pts,
    }


def compute_quant_score(
    *,
    trailing: dict[str, float | None],
    rolling_3y: dict[str, Any],
    risk: dict[str, Any],
    expense_ratio: float | None,
    broad_category: str | None,
    age_years: float,
    is_direct: bool,
) -> tuple[dict[str, Any], list[dict[str, str]]]:
    """
    Transparent 100-point KoshX Quant Score + Wise Decision Signals:
      1) Consistency & Rolling Outperformance (30 pts)
      2) Risk-Adjusted Quality: Sortino & Alpha (25 pts)
      3) Downside Protection & Max Drawdown (20 pts)
      4) Cost Efficiency: Direct vs Regular & TER (15 pts)
      5) Track Record Longevity (10 pts)
    """
    is_debt = (broad_category or "").upper() in {"DEBT", "LIQUID", "OVERNIGHT"}
    signals: list[dict[str, str]] = []

    # 1. Consistency (30 pts)
    beat = rolling_3y.get("pct_beat_benchmark")
    pct12 = rolling_3y.get("pct_above_12")
    pct8 = rolling_3y.get("pct_above_8")
    if beat is not None:
        consistency_pts = min(30.0, max(0.0, (beat / 100.0) * 30.0))
        if beat >= 70:
            signals.append({"level": "GOOD", "title": f"Consistent Outperformer ({beat:.0f}% 3Y Beat)", "detail": "Beat the benchmark in over 70% of 3-year rolling periods."})
        elif beat < 40:
            signals.append({"level": "WARN", "title": f"Low 3Y Rolling Beat Rate ({beat:.0f}%)", "detail": "Underperformed the benchmark in more than 60% of 3-year rolling windows."})
    elif is_debt and pct8 is not None:
        consistency_pts = min(30.0, (pct8 / 100.0) * 30.0)
    elif pct12 is not None:
        consistency_pts = min(30.0, (pct12 / 100.0) * 30.0)
    else:
        r3 = trailing.get("3Y")
        consistency_pts = 15.0 if r3 is None else min(30.0, max(5.0, r3 * 1.5))

    # 2. Risk-Adjusted Sortino + Alpha (25 pts)
    sortino = risk.get("sortino_ratio")
    alpha = risk.get("alpha_pct")
    sortino_pts = 10.0 if sortino is None else min(15.0, max(0.0, sortino * 7.5))
    alpha_pts = 5.0 if alpha is None else min(10.0, max(0.0, (alpha + 2.0) * 1.25))
    risk_adj_pts = sortino_pts + alpha_pts

    # 3. Downside Capture & Max Drawdown (20 pts)
    dn_cap = risk.get("down_capture_pct")
    max_dd = abs(risk.get("max_drawdown_pct") or 0.0)
    if dn_cap is not None:
        dn_pts = min(12.0, max(0.0, (120.0 - dn_cap) * 0.25))
        if dn_cap <= 85.0 and not is_debt:
            signals.append({"level": "GOOD", "title": f"Strong Bear Defense ({dn_cap:.0f}% Down-Capture)", "detail": "Falls noticeably less than the index during market corrections."})
        elif dn_cap > 108.0 and not is_debt:
            signals.append({"level": "WARN", "title": f"High Downside Sensitivity ({dn_cap:.0f}%)", "detail": "Captured more than 108% of benchmark declines during down months."})
    else:
        dn_pts = 6.0
    dd_limit = 8.0 if is_debt else 45.0
    dd_pts = min(8.0, max(0.0, (1.0 - max_dd / dd_limit) * 8.0))
    downside_pts = dn_pts + dd_pts

    # 4. Cost Efficiency (15 pts)
    if not is_direct:
        cost_pts = 2.0
        signals.append({"level": "CAUTION", "title": "Regular Plan Commission Drag", "detail": "Regular plans charge ~0.6%–1.2% extra distributor commission annually compared to the Direct Growth option."})
    elif expense_ratio is None:
        cost_pts = 10.0
    else:
        ideal_ter = 0.35 if is_debt else 0.75
        max_ter = 1.1 if is_debt else 1.8
        cost_pts = min(15.0, max(2.0, (max_ter - expense_ratio) / (max_ter - ideal_ter) * 12.0 + 3.0))
        if expense_ratio <= 0.4:
            signals.append({"level": "GOOD", "title": f"Low Expense Ratio ({expense_ratio:.2f}%)", "detail": "Keeps fee drag minimal over long compounding horizons."})
        elif expense_ratio >= (0.85 if is_debt else 1.25):
            signals.append({"level": "WARN", "title": f"Above-Average TER ({expense_ratio:.2f}%)", "detail": "Higher annual fee hurdle requires sustained alpha to beat index peers."})

    # Closet Indexing Detection (high R², non-positive alpha, higher TER)
    r2 = risk.get("r_squared_pct")
    if not is_debt and r2 is not None and r2 >= 92.0 and (alpha is not None and alpha <= 0.0) and (expense_ratio or 0.0) >= 0.45:
        signals.append({
            "level": "CAUTION",
            "title": f"Closet-Indexing Alert (R² {r2:.0f}%, Alpha {alpha:+.1f}%)",
            "detail": "Closely hugs the benchmark while charging active fees—a low-cost Nifty 50 / Nifty 500 Index fund may give equal or better post-fee returns.",
        })

    # 5. Track Record Longevity (10 pts)
    longevity_pts = min(10.0, max(1.0, age_years * 1.25))
    if age_years < 3.0:
        signals.append({"level": "WARN", "title": f"Short Track Record ({age_years:.1f} yrs)", "detail": "Fewer than 3 years of live NAV data; hasn't been tested across a full market cycle."})

    total = round(min(100.0, max(0.0, consistency_pts + risk_adj_pts + downside_pts + cost_pts + longevity_pts)), 1)
    breakdown = {
        "total": total,
        "consistency": round(consistency_pts, 1),
        "risk_adjusted": round(risk_adj_pts, 1),
        "downside_protection": round(downside_pts, 1),
        "cost_efficiency": round(cost_pts, 1),
        "track_record": round(longevity_pts, 1),
    }
    return breakdown, signals


def backtest_historical_investment(
    series: PriceSeries,
    *,
    mode: str = "SIP",
    amount: float = 10000.0,
    start_date: date,
    end_date: date,
    step_up_pct: float = 0.0,
) -> dict[str, Any]:
    if not series.dates or amount <= 0 or start_date >= end_date:
        return {"error": "Insufficient NAV history for requested backtest window"}

    eff_start = max(start_date, series.dates[0])
    eff_end = min(end_date, series.dates[-1])
    if eff_start >= eff_end:
        return {"error": "Scheme inception is after requested end date"}

    total_units = Decimal("0")
    total_invested = Decimal("0")
    flows: list[CashFlow] = []
    curve: list[dict[str, Any]] = []

    if mode.upper() == "LUMPSUM":
        px_st = series.get_price_locf(eff_start)
        if not px_st or px_st.price <= 0:
            return {"error": "No opening NAV available"}
        amt = Decimal(str(amount))
        total_units = amt / px_st.price
        total_invested = amt
        flows.append(CashFlow(date=eff_start, amount=-float(amt)))
        cur = eff_start
        while cur <= eff_end:
            px_cur = series.get_price_locf(cur)
            if px_cur and px_cur.price > 0:
                curve.append({
                    "date": cur.isoformat(),
                    "invested": round(float(total_invested), 2),
                    "value": round(float(total_units * px_cur.price), 2),
                })
            cur = cur + relativedelta(months=1)
    else:
        cur = eff_start
        month_idx = 0
        cur_amt = amount
        step_factor = 1.0 + max(0.0, step_up_pct) / 100.0
        while cur <= eff_end:
            if month_idx > 0 and month_idx % 12 == 0:
                cur_amt *= step_factor
            px_pt = series.get_price_locf(cur)
            if px_pt and px_pt.price > 0:
                amt_dec = Decimal(str(round(cur_amt, 2)))
                total_units += amt_dec / px_pt.price
                total_invested += amt_dec
                flows.append(CashFlow(date=cur, amount=-float(amt_dec)))
                curve.append({
                    "date": cur.isoformat(),
                    "invested": round(float(total_invested), 2),
                    "value": round(float(total_units * px_pt.price), 2),
                })
            month_idx += 1
            cur = eff_start + relativedelta(months=month_idx)

    end_pt = series.get_price_locf(eff_end)
    if not end_pt or end_pt.price <= 0 or total_invested <= 0:
        return {"error": "Unable to value final backtest date"}

    final_val = total_units * end_pt.price
    if not curve or curve[-1]["date"] != eff_end.isoformat():
        curve.append({
            "date": eff_end.isoformat(),
            "invested": round(float(total_invested), 2),
            "value": round(float(final_val), 2),
        })

    xirr_flows = list(flows) + [CashFlow(date=eff_end, amount=float(final_val))]
    xirr = calculate_xirr(xirr_flows)
    profit = final_val - total_invested
    abs_ret = float(profit / total_invested * Decimal("100"))

    return {
        "mode": mode.upper(),
        "effective_start": eff_start.isoformat(),
        "effective_end": eff_end.isoformat(),
        "invested": round(float(total_invested), 2),
        "current_value": round(float(final_val), 2),
        "profit": round(float(profit), 2),
        "absolute_return_pct": round(abs_ret, 2),
        "xirr_pct": round(xirr * 100.0, 2) if xirr is not None else None,
        "units": round(float(total_units), 4),
        "latest_nav": round(float(end_pt.price), 4),
        "curve": curve,
    }


def compute_correlation_matrix(series_by_key: dict[str, PriceSeries], lookback_years: int = 3) -> dict[str, Any]:
    keys = list(series_by_key.keys())
    if not keys:
        return {"keys": [], "matrix": []}

    end_dts = [s.dates[-1] for s in series_by_key.values() if s.dates]
    if not end_dts:
        return {"keys": keys, "matrix": [[1.0 if i == j else None for j in range(len(keys))] for i in range(len(keys))]}

    end_dt = min(end_dts)
    start_dt = end_dt - relativedelta(years=lookback_years)
    monthly_maps = {
        k: dict(_aligned_monthly_returns(s, max(start_dt, s.dates[0]), end_dt))
        for k, s in series_by_key.items()
        if s.dates
    }

    matrix: list[list[float | None]] = []
    for k1 in keys:
        row: list[float | None] = []
        m1 = monthly_maps.get(k1, {})
        for k2 in keys:
            if k1 == k2:
                row.append(1.0)
                continue
            m2 = monthly_maps.get(k2, {})
            common = sorted(set(m1.keys()) & set(m2.keys()))
            if len(common) < 6:
                row.append(None)
                continue
            xs = [m1[d] for d in common]
            ys = [m2[d] for d in common]
            mx = sum(xs) / len(xs)
            my = sum(ys) / len(ys)
            vx = sum((x - mx) ** 2 for x in xs)
            vy = sum((y - my) ** 2 for y in ys)
            if vx <= 1e-12 or vy <= 1e-12:
                row.append(None)
                continue
            cov = sum((x - mx) * (y - my) for x, y in zip(xs, ys, strict=False))
            row.append(round(cov / math.sqrt(vx * vy), 2))
        matrix.append(row)

    return {"keys": keys, "matrix": matrix}


def compute_stock_overlap(
    holdings_a: list[dict[str, Any]],
    holdings_b: list[dict[str, Any]],
) -> dict[str, Any]:
    """Compute common stock weight overlap (%) and shared holdings between two parsed AMC portfolios."""
    if not holdings_a or not holdings_b:
        return {"has_holdings": False, "overlap_pct": None, "common_count": 0, "common_stocks": []}

    def _norm_key(h: dict[str, Any]) -> str:
        isin = str(h.get("isin") or "").strip().upper()
        if isin:
            return isin
        return str(h.get("name") or "").strip().upper()

    map_a: dict[str, tuple[str, float]] = {}
    for h in holdings_a:
        k = _norm_key(h)
        w = float(h.get("weight_pct") or 0.0)
        if k and w > 0:
            map_a[k] = (str(h.get("name") or k), map_a.get(k, ("", 0.0))[1] + w)

    map_b: dict[str, tuple[str, float]] = {}
    for h in holdings_b:
        k = _norm_key(h)
        w = float(h.get("weight_pct") or 0.0)
        if k and w > 0:
            map_b[k] = (str(h.get("name") or k), map_b.get(k, ("", 0.0))[1] + w)

    common_keys = set(map_a.keys()) & set(map_b.keys())
    common_list: list[dict[str, Any]] = []
    overlap_sum = 0.0
    for k in common_keys:
        nm_a, w_a = map_a[k]
        _, w_b = map_b[k]
        ov = min(w_a, w_b)
        overlap_sum += ov
        common_list.append({
            "key": k,
            "name": nm_a,
            "weight_a_pct": round(w_a, 2),
            "weight_b_pct": round(w_b, 2),
            "overlap_pct": round(ov, 2),
        })
    common_list.sort(key=lambda x: x["overlap_pct"], reverse=True)
    return {
        "has_holdings": True,
        "overlap_pct": round(overlap_sum, 2),
        "common_count": len(common_list),
        "common_stocks": common_list[:20],
    }


def summarize_holdings_analytics(holdings: list[dict[str, Any]]) -> dict[str, Any]:
    """Compute sector breakdown, top holdings, weighted average P/E, and market cap split from parsed holdings."""
    if not holdings:
        return {
            "has_holdings": False,
            "total_stocks": 0,
            "top_holdings": [],
            "sectors": [],
            "market_cap_split": {},
            "weighted_pe": None,
        }
    clean = [h for h in holdings if float(h.get("weight_pct") or 0) > 0]
    clean.sort(key=lambda x: float(x.get("weight_pct") or 0), reverse=True)

    sec_map: dict[str, float] = {}
    cap_map: dict[str, float] = {}
    pe_num = 0.0
    pe_den = 0.0

    for h in clean:
        w = float(h.get("weight_pct") or 0.0)
        sec = str(h.get("sector") or "Other / Unclassified").strip()
        sec_map[sec] = sec_map.get(sec, 0.0) + w
        cap = str(h.get("market_cap") or "").strip()
        if cap:
            cap_map[cap] = cap_map.get(cap, 0.0) + w
        pe = h.get("pe")
        if pe is not None and float(pe) > 0:
            pe_num += w * float(pe)
            pe_den += w

    sectors = [
        {"sector": k, "weight_pct": round(v, 2)}
        for k, v in sorted(sec_map.items(), key=lambda x: x[1], reverse=True)
    ]
    return {
        "has_holdings": True,
        "total_stocks": len(clean),
        "top10_concentration_pct": round(sum(float(h["weight_pct"]) for h in clean[:10]), 2),
        "top_holdings": clean[:15],
        "sectors": sectors,
        "market_cap_split": {k: round(v, 2) for k, v in cap_map.items()},
        "weighted_pe": round(pe_num / pe_den, 2) if pe_den > 0 else None,
    }


def analyze_scheme_quant(
    fund_series: PriceSeries,
    bench_series: PriceSeries | None = None,
    *,
    expense_ratio: float | None = None,
    broad_category: str | None = None,
    is_direct: bool = True,
) -> NavSeriesStats:
    trailing = compute_trailing_returns(fund_series)
    bench_trailing = compute_trailing_returns(bench_series, as_of=fund_series.dates[-1]) if (bench_series and fund_series.dates) else {}
    fy_returns = compute_fy_return_table(fund_series, bench_series)
    risk = compute_risk_metrics(fund_series, bench_series, lookback_years=3)

    rolling_returns = {
        "1Y": compute_rolling_returns(fund_series, bench_series, window_years=1, sample_step_days=14),
        "3Y": compute_rolling_returns(fund_series, bench_series, window_years=3, sample_step_days=14),
        "5Y": compute_rolling_returns(fund_series, bench_series, window_years=5, sample_step_days=21),
    }

    age_years = ((fund_series.dates[-1] - fund_series.dates[0]).days / 365.25) if len(fund_series.dates) >= 2 else 0.0
    quant_score, signals = compute_quant_score(
        trailing=trailing,
        rolling_3y=rolling_returns["3Y"],
        risk=risk,
        expense_ratio=expense_ratio,
        broad_category=broad_category,
        age_years=age_years,
        is_direct=is_direct,
    )

    # Rebased ₹10,000 growth chart points (sampled bi-weekly for fast rendering)
    chart_series: list[dict[str, Any]] = []
    if fund_series.dates:
        f_start = fund_series.dates[0]
        b_start = bench_series.dates[0] if (bench_series and bench_series.dates) else f_start
        align_start = max(f_start, b_start) if (bench_series and bench_series.dates) else f_start
        f_base = fund_series.get_price_locf(align_start)
        b_base = bench_series.get_price_locf(align_start) if (bench_series and bench_series.dates) else None
        if f_base and f_base.price > 0:
            cur = align_start
            end_d = fund_series.dates[-1]
            while cur <= end_d:
                fp = fund_series.get_price_locf(cur)
                bp = bench_series.get_price_locf(cur) if (bench_series and b_base) else None
                if fp and fp.price > 0:
                    chart_series.append({
                        "date": cur.isoformat(),
                        "fund_10k": round(float((fp.price / f_base.price) * Decimal("10000")), 2),
                        "bench_10k": round(float((bp.price / b_base.price) * Decimal("10000")), 2)
                        if (bp and b_base and b_base.price > 0)
                        else None,
                    })
                cur = date.fromordinal(cur.toordinal() + 14)

    return NavSeriesStats(
        trailing_returns=trailing,
        benchmark_trailing=bench_trailing,
        fy_returns=fy_returns,
        risk_metrics=risk,
        rolling_returns=rolling_returns,
        quant_score=quant_score,
        signals=signals,
        chart_series=chart_series,
    )


def _is_equity_taxed_scheme(
    broad_category: str | None,
    sebi_category: str | None,
    scheme_name: str | None,
) -> bool:
    b = (broad_category or "").lower()
    s = (sebi_category or "").lower()
    n = (scheme_name or "").lower()
    if any(k in s for k in ("conservative", "debt", "liquid", "overnight", "gilt", "money market", "duration", "corporate bond", "credit risk", "floater", "banking & psu", "fmp")):
        return False
    if "equity" in b or "elss" in s or "arbitrage" in s or "equity savings" in s or "aggressive hybrid" in s or "balanced advantage" in s:
        return True
    if "equity" in s or any(k in n for k in ("flexi cap", "large cap", "mid cap", "small cap", "multi cap", "elss", "tax saver", "balanced advantage", "arbitrage", "nifty")):
        return True
    return False


def _detect_nav_tick(prices: list[Decimal]) -> float:
    sample = prices[-200:]
    if not sample:
        return 0.0001
    two_dec = sum(1 for p in sample if abs(float(p) - round(float(p), 2)) < 1e-6)
    return 0.01 if (two_dec / len(sample)) >= 0.88 else 0.0001


def _extract_idcw_events(
    idcw_series: PriceSeries,
    growth_series: PriceSeries | None,
) -> tuple[list[dict[str, Any]], str]:
    """Reconstruct historical ex-date IDCW payouts by comparing daily IDCW NAV against its Growth twin."""
    if len(idcw_series.dates) < 2:
        return [], "INSUFFICIENT_DATA"

    nav_tick = _detect_nav_tick(idcw_series.prices)

    if growth_series and len(growth_series.dates) >= 2:
        i_map = dict(zip(idcw_series.dates, idcw_series.prices, strict=False))
        g_map = dict(zip(growth_series.dates, growth_series.prices, strict=False))
        common_dates = sorted(set(i_map.keys()) & set(g_map.keys()))
        if len(common_dates) >= 5:
            min_pct = 0.12 if nav_tick >= 0.01 else 0.04
            min_diff = max(0.005, 2.5 * nav_tick)
            raw_steps: list[dict[str, Any]] = []
            for idx in range(1, len(common_dates)):
                d0, d1 = common_dates[idx - 1], common_dates[idx]
                ni0, ni1 = float(i_map[d0]), float(i_map[d1])
                ng0, ng1 = float(g_map[d0]), float(g_map[d1])
                if ni0 <= 0 or ni1 <= 0 or ng0 <= 0 or ng1 <= 0:
                    continue
                exp_nav = ni0 * (ng1 / ng0)
                diff = exp_nav - ni1
                pct = (diff / exp_nav) * 100.0
                raw_steps.append({
                    "date": d1,
                    "pre_nav": ni0,
                    "cum_nav": exp_nav,
                    "ex_nav": ni1,
                    "diff": diff,
                    "pct": pct,
                })

            events: list[dict[str, Any]] = []
            for idx, step in enumerate(raw_steps):
                if step["pct"] >= min_pct and step["diff"] >= min_diff:
                    # Guard against 1-day NAV lag where next step rebounds strongly negative
                    if idx + 1 < len(raw_steps) and raw_steps[idx + 1]["pct"] <= -0.65 * step["pct"]:
                        continue
                    events.append({
                        "date": step["date"].isoformat(),
                        "pre_nav": round(step["pre_nav"], 4),
                        "cum_nav": round(step["cum_nav"], 4),
                        "ex_nav": round(step["ex_nav"], 4),
                        "payout_per_unit": round(step["diff"], 4),
                        "payout_pct_nav": round(step["pct"], 3),
                    })
            return events, "GROWTH_PAIR"

    # Fallback when Growth twin is unavailable: look for isolated sharp single-day drops >1.5% that aren't immediately reversed
    events_fb: list[dict[str, Any]] = []
    for idx in range(1, len(idcw_series.dates) - 1):
        d0 = idcw_series.dates[idx - 1]
        d1 = idcw_series.dates[idx]
        p0 = float(idcw_series.prices[idx - 1])
        p1 = float(idcw_series.prices[idx])
        p2 = float(idcw_series.prices[idx + 1])
        if p0 <= 0 or p1 <= 0 or (d1 - d0).days > 10:
            continue
        drop_pct = ((p0 - p1) / p0) * 100.0
        next_chg = ((p2 - p1) / p1) * 100.0
        if drop_pct >= 1.5 and next_chg < 0.75 * drop_pct:
            events_fb.append({
                "date": d1.isoformat(),
                "pre_nav": round(p0, 4),
                "cum_nav": round(p0, 4),
                "ex_nav": round(p1, 4),
                "payout_per_unit": round(p0 - p1, 4),
                "payout_pct_nav": round(drop_pct, 3),
            })
    return events_fb, "FALLBACK_NAV_DROP"


def build_idcw_tri_series(
    idcw_series: PriceSeries,
    events: list[dict[str, Any]],
) -> PriceSeries:
    """Reconstruct Total Return Index (NAV + reinvested IDCW payouts) from daily NAV & detected payout events."""
    if len(idcw_series.dates) < 2 or not events:
        return idcw_series
    event_map = {
        date.fromisoformat(e["date"]): Decimal(str(e["payout_per_unit"]))
        for e in events
        if e.get("payout_per_unit", 0) > 0
    }
    mult = Decimal("1")
    pts: list[tuple[date, Decimal]] = [(idcw_series.dates[0], idcw_series.prices[0])]
    for dt, px in zip(idcw_series.dates[1:], idcw_series.prices[1:], strict=False):
        if dt in event_map and px > 0:
            mult *= (px + event_map[dt]) / px
        pts.append((dt, px * mult))
    return PriceSeries(pts, assume_sorted=True)


def _classify_idcw_frequency(
    events: list[dict[str, Any]],
    as_of: date,
    scheme_name: str = "",
) -> dict[str, Any]:
    if not events:
        return {
            "label": "No Payouts Detected",
            "expected_per_year": 0,
            "median_interval_days": None,
            "avg_interval_days": None,
            "payouts_12m": 0,
            "payouts_3y": 0,
            "consistency_3y_pct": 0.0,
        }

    cutoff_3y = as_of - relativedelta(years=3)
    cutoff_1y = as_of - relativedelta(days=366)
    ev_dates = [date.fromisoformat(e["date"]) for e in events]
    recent_dates = [d for d in ev_dates if d >= cutoff_3y]
    sample_dates = recent_dates if len(recent_dates) >= 3 else ev_dates

    intervals = [
        (sample_dates[i] - sample_dates[i - 1]).days
        for i in range(1, len(sample_dates))
    ]
    payouts_12m = sum(1 for d in ev_dates if d >= cutoff_1y)
    payouts_3y = len(recent_dates)

    if not intervals:
        nm_up = scheme_name.upper()
        if "ANNUAL" in nm_up:
            label, exp = "Annual", 1
        elif "QUARTER" in nm_up:
            label, exp = "Quarterly", 4
        elif "MONTH" in nm_up:
            label, exp = "Monthly", 12
        else:
            label, exp = "Annual / Infrequent", 1
        return {
            "label": label,
            "expected_per_year": exp,
            "median_interval_days": None,
            "avg_interval_days": None,
            "payouts_12m": payouts_12m,
            "payouts_3y": payouts_3y,
            "consistency_3y_pct": round(min(100.0, (payouts_3y / max(1, exp * 3)) * 100.0), 1),
        }

    sorted_iv = sorted(intervals)
    mid = len(sorted_iv) // 2
    med_days = (
        sorted_iv[mid]
        if len(sorted_iv) % 2 == 1
        else (sorted_iv[mid - 1] + sorted_iv[mid]) / 2.0
    )
    avg_days = sum(intervals) / len(intervals)

    if med_days <= 4:
        label, exp = "Daily", 250
    elif med_days <= 10:
        label, exp = "Weekly", 52
    elif med_days <= 20:
        label, exp = "Fortnightly", 26
    elif med_days <= 42:
        label, exp = "Monthly", 12
    elif med_days <= 110:
        label, exp = "Quarterly", 4
    elif med_days <= 210:
        label, exp = "Half-Yearly", 2
    elif med_days <= 420:
        label, exp = "Annual", 1
    else:
        label, exp = "Irregular / Ad-hoc", 1

    years_covered = max(1.0, min(3.0, (as_of - ev_dates[0]).days / 365.25))
    consistency = min(100.0, (payouts_3y / max(1.0, exp * years_covered)) * 100.0)
    return {
        "label": label,
        "expected_per_year": exp,
        "median_interval_days": round(med_days, 1),
        "avg_interval_days": round(avg_days, 1),
        "payouts_12m": payouts_12m,
        "payouts_3y": payouts_3y,
        "consistency_3y_pct": round(consistency, 1),
    }


def compute_idcw_analysis(
    idcw_series: PriceSeries,
    growth_series: PriceSeries | None = None,
    *,
    broad_category: str | None = None,
    sebi_category: str | None = None,
    scheme_name: str = "",
    quant_score_total: float | None = None,
) -> dict[str, Any]:
    """Full quantitative & tax-efficiency analysis for an IDCW mutual fund scheme."""
    if not idcw_series.dates:
        return {"available": False, "reason": "No historical NAV data available"}

    events, detection_method = _extract_idcw_events(idcw_series, growth_series)
    tri_series = build_idcw_tri_series(idcw_series, events)
    as_of = idcw_series.dates[-1]
    latest_nav = float(idcw_series.prices[-1])

    raw_trailing = compute_trailing_returns(idcw_series)
    tri_trailing = compute_trailing_returns(tri_series)
    growth_trailing = (
        compute_trailing_returns(growth_series, as_of=as_of)
        if (growth_series and growth_series.dates)
        else {}
    )

    freq = _classify_idcw_frequency(events, as_of, scheme_name=scheme_name)

    # Per-payout distribution metrics (trailing 3Y preferred if >=3 events, else all events)
    cutoff_1y = as_of - relativedelta(days=366)
    cutoff_3y = as_of - relativedelta(years=3)
    cutoff_5y = as_of - relativedelta(years=5)

    ev_3y = [e for e in events if date.fromisoformat(e["date"]) >= cutoff_3y]
    ev_1y = [e for e in events if date.fromisoformat(e["date"]) >= cutoff_1y]
    ev_5y = [e for e in events if date.fromisoformat(e["date"]) >= cutoff_5y]
    pct_sample = [e["payout_pct_nav"] for e in (ev_3y if len(ev_3y) >= 3 else events)]
    unit_sample = [e["payout_per_unit"] for e in (ev_3y if len(ev_3y) >= 3 else events)]

    avg_pct = (sum(pct_sample) / len(pct_sample)) if pct_sample else None
    min_pct = min(pct_sample) if pct_sample else None
    max_pct = max(pct_sample) if pct_sample else None
    avg_unit = (sum(unit_sample) / len(unit_sample)) if unit_sample else None

    payout_stability = "Unknown"
    if len(pct_sample) >= 3 and avg_pct and avg_pct > 0:
        var_p = sum((p - avg_pct) ** 2 for p in pct_sample) / len(pct_sample)
        cv = math.sqrt(var_p) / avg_pct
        if cv <= 0.25:
            payout_stability = "Highly Consistent"
        elif cv <= 0.55:
            payout_stability = "Moderately Steady"
        else:
            payout_stability = "Variable / Earnings-Linked"
    elif len(pct_sample) >= 1:
        payout_stability = "Limited History"

    # Annualized Payout Yields (% of NAV per year)
    ttm_unit = sum(e["payout_per_unit"] for e in ev_1y)
    ttm_yield_pct = sum(e["payout_pct_nav"] for e in ev_1y)
    ttm_yield_on_curr_nav = (ttm_unit / latest_nav * 100.0) if latest_nav > 0 else 0.0

    span_3y = max(1.0, min(3.0, (as_of - idcw_series.dates[0]).days / 365.25))
    avg_annual_yield_3y = (sum(e["payout_pct_nav"] for e in ev_3y) / span_3y) if ev_3y else None

    span_5y = max(1.0, min(5.0, (as_of - idcw_series.dates[0]).days / 365.25))
    avg_annual_yield_5y = (
        round(sum(e["payout_pct_nav"] for e in ev_5y) / span_5y, 2)
        if (ev_5y and (as_of - idcw_series.dates[0]).days >= 1100)
        else None
    )

    last_ev = events[-1] if events else None
    last_payout_summary = None
    if last_ev:
        last_dt = date.fromisoformat(last_ev["date"])
        last_payout_summary = {
            **last_ev,
            "days_since": (as_of - last_dt).days,
        }

    # FY-by-FY Breakdown Table (annual yield %, NAV appreciation %, total return %, capital erosion check)
    first_dt = idcw_series.dates[0]
    fys = list_fys_between(first_dt, as_of)
    if len(fys) > 10:
        fys = fys[-10:]
    fy_breakdown: list[dict[str, Any]] = []
    for fy in reversed(fys):
        fy_start, fy_end = fy_bounds(fy)
        prev_mar31 = date(fy_start.year, 3, 31)
        eval_end = min(fy_end, as_of)
        anchor_start = max(prev_mar31, first_dt)
        op_pt = idcw_series.get_price_locf(anchor_start)
        cl_pt = idcw_series.get_price_locf(eval_end)
        tri_op = tri_series.get_price_locf(anchor_start)
        tri_cl = tri_series.get_price_locf(eval_end)
        if not op_pt or not cl_pt or op_pt.price <= 0:
            continue
        fy_evs = [
            e for e in events
            if fy_start <= date.fromisoformat(e["date"]) <= eval_end
        ]
        tot_unit = sum(e["payout_per_unit"] for e in fy_evs)
        op_nav = float(op_pt.price)
        cl_nav = float(cl_pt.price)
        annual_yield = (tot_unit / op_nav) * 100.0 if op_nav > 0 else 0.0
        nav_chg = ((cl_nav - op_nav) / op_nav) * 100.0
        tri_ret = (
            float((tri_cl.price - tri_op.price) / tri_op.price * Decimal("100"))
            if (tri_op and tri_cl and tri_op.price > 0)
            else nav_chg
        )
        if not fy_evs:
            payout_source = "No Payout"
        elif nav_chg >= -0.25:
            payout_source = "Funded by Gains"
        elif tri_ret > 0:
            payout_source = "Partly from Capital"
        else:
            payout_source = "Capital Erosion"

        fy_breakdown.append({
            "fy": fy,
            "is_ytd": fy_end > as_of,
            "opening_nav": round(op_nav, 4),
            "closing_nav": round(cl_nav, 4),
            "payout_count": len(fy_evs),
            "total_payout_per_unit": round(tot_unit, 4),
            "annual_payout_yield_pct": round(annual_yield, 2),
            "nav_change_pct": round(nav_chg, 2),
            "total_return_pct": round(tri_ret, 2),
            "payout_source": payout_source,
        })

    # Capital Sustainability Check (prefer 3Y if available, else Inception)
    eval_label = "3Y" if raw_trailing.get("3Y") is not None else "1Y"
    nav_cagr = raw_trailing.get(eval_label)
    tot_cagr = (
        growth_trailing.get(eval_label)
        if growth_trailing.get(eval_label) is not None
        else tri_trailing.get(eval_label)
    )
    if nav_cagr is not None and tot_cagr is not None:
        if nav_cagr >= 2.0:
            nav_sustainability = "NAV Growing + Paying Income"
        elif nav_cagr >= -1.0:
            nav_sustainability = "NAV Stable (Pure Income)"
        else:
            nav_sustainability = "NAV Eroding (Paying Out Capital)"
    else:
        nav_sustainability = "Insufficient History"

    # Tax Drag & IDCW vs Growth + Identical SWP Simulation (₹10,00,000 over trailing 3Y / max >= 1Y)
    is_equity_taxed = _is_equity_taxed_scheme(broad_category, sebi_category, scheme_name)
    tax_comparison: dict[str, Any] = {"available": False}
    if growth_series and growth_series.dates and events:
        common_start_bound = max(idcw_series.dates[0], growth_series.dates[0])
        sim_target_start = max(common_start_bound, as_of - relativedelta(years=3))
        i_st_pt = idcw_series.get_price_locf(sim_target_start)
        g_st_pt = growth_series.get_price_locf(sim_target_start)
        i_en_pt = idcw_series.get_price_locf(as_of)
        g_en_pt = growth_series.get_price_locf(as_of)
        if i_st_pt and g_st_pt and i_en_pt and g_en_pt and i_st_pt.price > 0 and g_st_pt.price > 0:
            sim_start = max(i_st_pt.date, g_st_pt.date)
            sim_years = max(0.25, (as_of - sim_start).days / 365.25)
            sim_events = [
                e for e in events
                if sim_start < date.fromisoformat(e["date"]) <= as_of
            ]
            if sim_events and sim_years >= 0.8:
                principal = 1_000_000.0
                ni_st = float(i_st_pt.price)
                ni_en = float(i_en_pt.price)
                ng_st = float(g_st_pt.price)
                ng_en = float(g_en_pt.price)
                units_i = principal / ni_st

                rows_by_slab: list[dict[str, Any]] = []
                for slab in (0, 10, 20, 30):
                    eff_slab = 0.0 if slab == 0 else (slab / 100.0) * 1.04

                    # Scenario A: IDCW
                    idcw_gross_total = 0.0
                    idcw_tax_total = 0.0
                    idcw_flows: list[CashFlow] = [CashFlow(date=sim_start, amount=-principal)]
                    for ev in sim_events:
                        ev_dt = date.fromisoformat(ev["date"])
                        gross = units_i * float(ev["payout_per_unit"])
                        tx = gross * eff_slab
                        idcw_gross_total += gross
                        idcw_tax_total += tx
                        idcw_flows.append(CashFlow(date=ev_dt, amount=gross - tx))
                    idcw_end_corpus = units_i * ni_en
                    idcw_flows.append(CashFlow(date=as_of, amount=idcw_end_corpus))
                    idcw_xirr = calculate_xirr(idcw_flows)

                    # Scenario B: Growth + Identical Gross Cashflow SWP
                    units_g = principal / ng_st
                    swp_tax_total = 0.0
                    swp_gross_total = 0.0
                    swp_flows: list[CashFlow] = [CashFlow(date=sim_start, amount=-principal)]
                    for ev in sim_events:
                        ev_dt = date.fromisoformat(ev["date"])
                        gross = units_i * float(ev["payout_per_unit"])
                        g_pt = growth_series.get_price_locf(ev_dt)
                        ng_dt = float(g_pt.price) if (g_pt and g_pt.price > 0) else ng_en
                        redeem_u = min(units_g, gross / ng_dt)
                        realized_gross = redeem_u * ng_dt
                        cost_basis = redeem_u * ng_st
                        gain = max(0.0, realized_gross - cost_basis)
                        if is_equity_taxed:
                            if slab == 0:
                                rate = 0.0
                            else:
                                is_ltcg = (sim_start + relativedelta(months=12)) < ev_dt
                                rate = (0.125 if is_ltcg else 0.20) * 1.04
                        else:
                            rate = eff_slab
                        tx = gain * rate
                        units_g -= redeem_u
                        swp_gross_total += realized_gross
                        swp_tax_total += tx
                        swp_flows.append(CashFlow(date=ev_dt, amount=realized_gross - tx))
                    swp_end_corpus = max(0.0, units_g * ng_en)
                    swp_flows.append(CashFlow(date=as_of, amount=swp_end_corpus))
                    swp_xirr = calculate_xirr(swp_flows)

                    tax_saved = idcw_tax_total - swp_tax_total
                    rows_by_slab.append({
                        "slab_pct": slab,
                        "idcw_gross_cash": round(idcw_gross_total),
                        "idcw_tax_paid": round(idcw_tax_total),
                        "idcw_net_cash": round(idcw_gross_total - idcw_tax_total),
                        "idcw_end_corpus": round(idcw_end_corpus),
                        "idcw_post_tax_xirr_pct": round(idcw_xirr * 100.0, 2) if idcw_xirr is not None else None,
                        "swp_tax_paid": round(swp_tax_total),
                        "swp_net_cash": round(swp_gross_total - swp_tax_total),
                        "swp_end_corpus": round(swp_end_corpus),
                        "swp_post_tax_xirr_pct": round(swp_xirr * 100.0, 2) if swp_xirr is not None else None,
                        "tax_saved_with_swp": round(tax_saved),
                        "annual_tax_saved_per_10l": round(tax_saved / sim_years),
                        "post_tax_yield_pct": round(((idcw_gross_total - idcw_tax_total) / principal / sim_years) * 100.0, 2),
                    })

                tax_comparison = {
                    "available": True,
                    "sample_amount": 1_000_000,
                    "window_start": sim_start.isoformat(),
                    "window_end": as_of.isoformat(),
                    "window_years": round(sim_years, 2),
                    "tax_regime_note": (
                        "Equity (>=65% Equity): SWP gains taxed at 20% STCG / 12.5% LTCG (+4% cess; ₹1.25L annual LTCG exemption provides even more upside)"
                        if is_equity_taxed
                        else "Debt / Conservative Hybrid: SWP still taxes ONLY the gain component of each withdrawal at slab rate, whereas IDCW taxes 100% of every rupee paid out"
                    ),
                    "is_equity_taxed": is_equity_taxed,
                    "slabs": rows_by_slab,
                }

    # Structured Decision Verdict ("Is This IDCW Fund Worth Investing In?")
    verdict_reasons: list[dict[str, str]] = []
    if not events:
        verdict = "NO_PAYOUTS"
        verdict_label = "No Regular IDCW History Detected"
        verdict_summary = "No significant payouts detected against Growth NAV; switching to the Growth option is strictly preferable."
    else:
        if freq["consistency_3y_pct"] >= 80:
            verdict_reasons.append({"tone": "positive", "text": f"Reliable {freq['label']} distribution cadence ({freq['consistency_3y_pct']:.0f}% regularity over 3Y, {freq['payouts_12m']} payouts in last 12M)."})
        else:
            verdict_reasons.append({"tone": "warning", "text": f"Irregular or skipped payouts ({freq['consistency_3y_pct']:.0f}% regularity) — cannot rely on it for fixed monthly budgeting."})

        if "Growing" in nav_sustainability:
            verdict_reasons.append({"tone": "positive", "text": f"Payouts are sustainably funded by real gains (NAV grew {nav_cagr:+.2f}% p.a. over {eval_label} even after distributing income)."})
        elif "Stable" in nav_sustainability:
            verdict_reasons.append({"tone": "info", "text": f"NAV stayed flat ({nav_cagr:+.2f}% p.a.) — virtually all returns are paid out as cash ({ttm_yield_pct:.2f}% TTM yield)."})
        elif "Eroding" in nav_sustainability:
            verdict_reasons.append({"tone": "negative", "text": f"NAV eroded ({nav_cagr:+.2f}% p.a. over {eval_label}) — payouts partially returned your own invested capital."})

        if tax_comparison.get("available"):
            s30 = next((r for r in tax_comparison["slabs"] if r["slab_pct"] == 30), None)
            if s30 and s30["annual_tax_saved_per_10l"] > 0:
                verdict_reasons.append({
                    "tone": "warning",
                    "text": f"At the 30% tax slab, Growth + identical SWP saves ~₹{s30['annual_tax_saved_per_10l']:,}/yr in taxes per ₹10 Lakh invested vs this IDCW option.",
                })

        if quant_score_total is not None:
            if quant_score_total >= 70:
                verdict_reasons.append({"tone": "positive", "text": f"Underlying portfolio quality is strong (KoshX Total-Return Quant Score: {quant_score_total:.0f}/100)."})
            elif quant_score_total < 50:
                verdict_reasons.append({"tone": "negative", "text": f"Weak underlying risk-adjusted performance (Quant Score: {quant_score_total:.0f}/100) — consider stronger category peers first."})

        if "Eroding" in nav_sustainability or (quant_score_total is not None and quant_score_total < 45):
            verdict = "AVOID"
            verdict_label = "Weak Choice (Capital Erosion / Low Underlying Quality)"
            verdict_summary = "Avoid this IDCW fund: NAV degradation or weak underlying total returns undermine long-term wealth."
        elif freq["consistency_3y_pct"] >= 75 and "Eroding" not in nav_sustainability:
            verdict = "WORTH_FOR_LOW_TAX_SLAB"
            verdict_label = "Good Only for 0%–10% Tax Slab; Use Growth + SWP if in 20%–30% Slab"
            verdict_summary = f"Strong {freq['label'].lower()} payout discipline (~{ttm_yield_pct:.2f}% TTM yield) with preserved NAV. Ideal if the holder is in the 0% tax bracket and wants hands-free cashflow; high-slab investors lose significantly to dividend taxation."
        else:
            verdict = "CONDITIONAL"
            verdict_label = "Conditional — Prefer Growth + Custom SWP"
            verdict_summary = "Inconsistent payout rhythm or moderate total return makes a self-configured SWP on the Growth option more predictable and tax-efficient."

    return {
        "available": True,
        "detection_method": detection_method,
        "as_of_date": as_of.isoformat(),
        "latest_nav": round(latest_nav, 4),
        "frequency": freq,
        "last_payout": last_payout_summary,
        "payout_stats": {
            "total_events_detected": len(events),
            "avg_payout_pct_nav": round(avg_pct, 3) if avg_pct is not None else None,
            "min_payout_pct_nav": round(min_pct, 3) if min_pct is not None else None,
            "max_payout_pct_nav": round(max_pct, 3) if max_pct is not None else None,
            "avg_payout_per_unit": round(avg_unit, 4) if avg_unit is not None else None,
            "payout_stability": payout_stability,
            "ttm_payout_per_unit": round(ttm_unit, 4),
            "ttm_payout_yield_pct": round(ttm_yield_pct, 2),
            "ttm_yield_on_current_nav_pct": round(ttm_yield_on_curr_nav, 2),
            "avg_annual_yield_3y_pct": round(avg_annual_yield_3y, 2) if avg_annual_yield_3y is not None else None,
            "avg_annual_yield_5y_pct": avg_annual_yield_5y,
        },
        "return_attribution": {
            "window": eval_label,
            "raw_nav_trailing": raw_trailing,
            "total_return_trailing": tri_trailing,
            "growth_twin_trailing": growth_trailing,
            "nav_price_cagr_pct": nav_cagr,
            "total_return_cagr_pct": tot_cagr,
            "implied_yield_drag_pct": round(tot_cagr - nav_cagr, 2) if (tot_cagr is not None and nav_cagr is not None) else None,
            "nav_sustainability": nav_sustainability,
        },
        "fy_breakdown": fy_breakdown,
        "recent_payouts": list(reversed(events[-60:])),
        "tax_comparison": tax_comparison,
        "suitability": {
            "verdict": verdict,
            "label": verdict_label,
            "summary": verdict_summary,
            "reasons": verdict_reasons,
        },
    }

