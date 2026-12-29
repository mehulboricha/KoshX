"use client";

import * as React from "react";
import { Check, Pencil, RefreshCw, X } from "lucide-react";
import { EChartBox } from "@/components/charts/echart-box";
import { AppShell } from "@/components/layout/app-shell";
import { useAppTheme } from "@/components/theme-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { SyncProgressBanner } from "@/components/ui/sync-progress";
import {
  fetchFySnapshots,
  triggerSyncAll,
  updateFyInflation,
  type FySnapshotsResponse,
  type JobStatusResponse,
} from "@/lib/api";
import { formatDateIN, formatINR, formatINRCompact, formatPercent } from "@/lib/format";
import { cn } from "@/lib/utils";

export default function FySnapshotsPage() {
  const { privacyMode } = useAppTheme();
  const [data, setData] = React.useState<FySnapshotsResponse | null>(null);
  const [syncing, setSyncing] = React.useState(false);
  const [syncJob, setSyncJob] = React.useState<JobStatusResponse | null>(null);
  const [editCpiFy, setEditCpiFy] = React.useState<string | null>(null);
  const [editCpiVal, setEditCpiVal] = React.useState("");
  const [returnTf, setReturnTf] = React.useState<"1Y" | "3Y" | "5Y" | "7Y" | "ALL">("7Y");

  const load = React.useCallback(async () => {
    try {
      setData(await fetchFySnapshots());
    } catch {
      // ignore
    }
  }, []);

  React.useEffect(() => {
    load();
  }, [load]);

  const handleSyncBenchmarks = async () => {
    setSyncing(true);
    setSyncJob(null);
    try {
      await triggerSyncAll((job) => setSyncJob(job), ["YAHOO"]);
      await load();
    } finally {
      setSyncing(false);
    }
  };

  const blur = privacyMode ? "privacy-blur" : "";

  const chartOption = React.useMemo(() => {
    const snaps = data?.snapshots ?? [];
    return {
      tooltip: {
        trigger: "axis" as const,
        formatter: (params: unknown) => {
          const items = Array.isArray(params) ? params : [];
          if (!items.length) return "";
          const idx = (items[0] as { dataIndex?: number }).dataIndex ?? 0;
          const s = snaps[idx];
          if (!s) return "";
          const fmt = (v: number) => (privacyMode ? "•••••" : formatINR(v));
          return [
            `<div style="font-weight:600;margin-bottom:4px">${s.fy} (${formatDateIN(s.as_of_date)})</div>`,
            `<div style="color:#10b981">Net Worth: <b>${fmt(s.consolidated_net_worth)}</b></div>`,
            `<div style="color:#3b82f6">Fresh Capital Added: <b>${fmt(s.fresh_capital_added)}</b></div>`,
          ].join("");
        },
      },
      legend: { top: 0, textStyle: { fontSize: 11 } },
      grid: { left: 56, right: 16, top: 36, bottom: 28 },
      xAxis: { type: "category" as const, data: snaps.map((s) => s.fy), axisLabel: { fontSize: 10 } },
      yAxis: {
        type: "value" as const,
        axisLabel: { fontSize: 10, formatter: (v: number) => (privacyMode ? "•••" : formatINRCompact(v)) },
      },
      series: [
        {
          name: "Consolidated Net Worth",
          type: "bar" as const,
          data: snaps.map((s) => s.consolidated_net_worth),
          itemStyle: { color: "#10b981", borderRadius: [4, 4, 0, 0] },
        },
        {
          name: "Fresh Capital Added",
          type: "bar" as const,
          data: snaps.map((s) => s.fresh_capital_added),
          itemStyle: { color: "#3b82f6", borderRadius: [4, 4, 0, 0] },
        },
      ],
    };
  }, [data, privacyMode]);

  const macroCompareOption = React.useMemo(() => {
    const snaps = data?.snapshots ?? [];
    return {
      tooltip: {
        trigger: "axis" as const,
        formatter: (params: unknown) => {
          const items = Array.isArray(params) ? params : [];
          if (!items.length) return "";
          const idx = (items[0] as { dataIndex?: number }).dataIndex ?? 0;
          const s = snaps[idx];
          if (!s) return "";
          return [
            `<div style="font-weight:600;margin-bottom:4px">${s.fy}</div>`,
            `<div>Portfolio YoY Gain: <b>${s.yoy_growth_pct !== null ? `${s.yoy_growth_pct}%` : "—"}</b></div>`,
            `<div>Sensex Gain: <b>${s.sensex_gain_pct !== null && s.sensex_gain_pct !== undefined ? `${s.sensex_gain_pct}%` : "—"}</b></div>`,
            `<div>Nifty 50 Gain: <b>${s.nifty50_gain_pct !== null && s.nifty50_gain_pct !== undefined ? `${s.nifty50_gain_pct}%` : "—"}</b></div>`,
            `<div>India Inflation: <b>${s.india_inflation_pct !== null && s.india_inflation_pct !== undefined ? `${s.india_inflation_pct}%` : "—"}</b></div>`,
          ].join("");
        },
      },
      legend: { top: 0, textStyle: { fontSize: 11 } },
      grid: { left: 48, right: 16, top: 36, bottom: 28 },
      xAxis: { type: "category" as const, data: snaps.map((s) => s.fy), axisLabel: { fontSize: 10 } },
      yAxis: { type: "value" as const, axisLabel: { fontSize: 10, formatter: (v: number) => `${v}%` } },
      series: [
        { name: "Portfolio Gain %", type: "bar" as const, data: snaps.map((s) => s.yoy_growth_pct), itemStyle: { color: "#10b981" } },
        { name: "Sensex Gain %", type: "bar" as const, data: snaps.map((s) => s.sensex_gain_pct ?? null), itemStyle: { color: "#f59e0b" } },
        { name: "Nifty 50 Gain %", type: "bar" as const, data: snaps.map((s) => s.nifty50_gain_pct ?? null), itemStyle: { color: "#3b82f6" } },
        { name: "India CPI %", type: "line" as const, smooth: true, data: snaps.map((s) => s.india_inflation_pct ?? null), itemStyle: { color: "#f43f5e" } },
      ],
    };
  }, [data]);

  const newestFirstSnaps = React.useMemo(() => [...(data?.snapshots ?? [])].reverse(), [data?.snapshots]);
  const holders = data?.holders ?? [];
  const activeWin = data?.return_windows?.[returnTf] ?? null;

  return (
    <AppShell onDataMutated={load}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold">FY-Wise Wealth Matrix &amp; Benchmarks</h1>
          <p className="text-xs text-[var(--muted-foreground)]">
            Every Mutual Fund, Gold, Bank Account, FD, PPF, NPS, and Loan valued on March 31 LOCF alongside Sensex, Nifty 50 &amp; India CPI Inflation
          </p>
        </div>
        <Button size="sm" variant="outline" disabled={syncing} onClick={handleSyncBenchmarks}>
          <RefreshCw className={cn("h-3.5 w-3.5", syncing && "animate-spin")} />
          Sync Sensex &amp; Nifty Benchmarks
        </Button>
      </div>

      <SyncProgressBanner job={syncJob} active={syncing} />

      <Card>
        <CardHeader className="pb-2 flex flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle>XIRR-Implied Portfolio Return (INR)</CardTitle>
            <CardDescription>
              Annualized &amp; monthly INR return derived from consolidated net worth &amp; cash flows
              {activeWin ? ` (${activeWin.start_fy} → ${activeWin.end_fy})` : ""}
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {([
              ["1Y", "1Y"],
              ["3Y", "3Y"],
              ["5Y", "5Y"],
              ["7Y", "7Y"],
              ["ALL", "All Time"],
            ] as const).map(([key, label]) => (
              <Button
                key={key}
                size="sm"
                variant={returnTf === key ? "default" : "outline"}
                className="h-7 px-2.5 text-xs"
                onClick={() => setReturnTf(key)}
              >
                {label}
              </Button>
            ))}
          </div>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 gap-2.5 sm:gap-4 sm:grid-cols-3">
            <div className="col-span-2 sm:col-span-1 rounded-lg border border-[var(--border)] bg-[var(--muted)]/25 p-3">
              <div className="text-xs text-[var(--muted-foreground)]">Window XIRR ({returnTf === "ALL" ? "All Time" : returnTf})</div>
              <div
                className={cn(
                  "mt-1 text-lg sm:text-2xl font-semibold font-mono-num",
                  (activeWin?.xirr_pct ?? 0) >= 0 ? "text-emerald-500" : "text-rose-500",
                )}
              >
                {activeWin?.xirr_pct !== null && activeWin?.xirr_pct !== undefined
                  ? formatPercent(activeWin.xirr_pct)
                  : "N/A"}
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--muted-foreground)]">
                {activeWin ? `${formatDateIN(activeWin.start_date)} → ${formatDateIN(activeWin.end_date)}` : "—"}
              </div>
            </div>
            <div className="rounded-lg border border-[var(--border)] bg-[var(--muted)]/25 p-3">
              <div className="text-xs text-[var(--muted-foreground)]">Avg Annual Return (INR)</div>
              <div
                className={cn(
                  "mt-1 text-lg sm:text-2xl font-semibold font-mono-num truncate",
                  (activeWin?.avg_annual_return_inr ?? 0) >= 0 ? "text-emerald-500" : "text-rose-500",
                  blur,
                )}
              >
                {activeWin?.avg_annual_return_inr !== null && activeWin?.avg_annual_return_inr !== undefined
                  ? `${formatINR(activeWin.avg_annual_return_inr, { showSign: true })}/yr`
                  : "N/A"}
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--muted-foreground)]">
                Current Net Worth &times; {returnTf === "ALL" ? "All-Time" : returnTf} XIRR
              </div>
            </div>
            <div className="rounded-lg border border-[var(--border)] bg-[var(--muted)]/25 p-3">
              <div className="text-xs text-[var(--muted-foreground)]">Avg Monthly Return (INR)</div>
              <div
                className={cn(
                  "mt-1 text-lg sm:text-2xl font-semibold font-mono-num truncate",
                  (activeWin?.avg_monthly_return_inr ?? 0) >= 0 ? "text-emerald-500" : "text-rose-500",
                  blur,
                )}
              >
                {activeWin?.avg_monthly_return_inr !== null && activeWin?.avg_monthly_return_inr !== undefined
                  ? `${formatINR(activeWin.avg_monthly_return_inr, { showSign: true })}/mo`
                  : "N/A"}
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--muted-foreground)]">
                Avg Annual Return &divide; 12
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>FY-End Net Worth Progression (March 31 LOCF)</CardTitle>
            <CardDescription>Consolidated net worth vs. fresh capital deployed</CardDescription>
          </CardHeader>
          <CardContent>
            <EChartBox option={chartOption} height={260} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Portfolio vs. Sensex vs. Nifty 50 vs. India CPI</CardTitle>
            <CardDescription>Financial-year returns compared against Indian equity benchmarks &amp; inflation</CardDescription>
          </CardHeader>
          <CardContent>
            <EChartBox option={macroCompareOption} height={260} />
          </CardContent>
        </Card>
      </div>

      {newestFirstSnaps.map((s) => {
        const realReturnPct =
          s.yoy_growth_pct !== null && s.india_inflation_pct !== null && s.india_inflation_pct !== undefined
            ? Number((s.yoy_growth_pct - s.india_inflation_pct).toFixed(2))
            : null;
        return (
          <Card key={s.fy}>
            <CardHeader className="pb-2 flex flex-row flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <CardTitle>{s.is_ytd ? `Current F.Y. (${s.fy})` : s.fy}</CardTitle>
                {s.is_ytd && <Badge variant="emerald">Live YTD</Badge>}
                <span className="text-xs font-mono-num text-[var(--muted-foreground)]">
                  As of {formatDateIN(s.as_of_date)}
                </span>
              </div>
            </CardHeader>
            <CardContent>
              <div className="grid gap-4 xl:grid-cols-4">
                <div className="xl:col-span-3 overflow-x-auto rounded-lg border border-[var(--border)]">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[var(--muted)]/60 text-[var(--muted-foreground)] border-b border-[var(--border)]">
                      <tr>
                        <th className="px-3 py-2">Balance Type</th>
                        {holders.map((h) => (
                          <th key={h.id} className="px-3 py-2 text-right">{h.name}</th>
                        ))}
                        <th className="px-3 py-2 text-right font-semibold text-[var(--foreground)]">Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border)]">
                      {(s.breakdown_rows ?? []).map((row) => (
                        <tr key={row.key} className="hover:bg-[var(--muted)]/20">
                          <td className="px-3 py-1.5 font-medium">{row.label}</td>
                          {holders.map((h) => {
                            const val = row.values[String(h.id)] ?? 0;
                            return (
                              <td
                                key={h.id}
                                className={cn(
                                  "px-3 py-1.5 text-right font-mono-num",
                                  val === 0 ? "text-[var(--muted-foreground)]/40" : row.is_liability ? "text-rose-500" : "",
                                  blur,
                                )}
                              >
                                {val === 0 ? "—" : row.is_liability ? `-${formatINR(val)}` : formatINR(val)}
                              </td>
                            );
                          })}
                          <td
                            className={cn(
                              "px-3 py-1.5 text-right font-mono-num font-semibold",
                              row.is_liability && row.total > 0 ? "text-rose-500" : "",
                              blur,
                            )}
                          >
                            {row.is_liability && row.total > 0 ? `-${formatINR(row.total)}` : formatINR(row.total)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot className="bg-[var(--muted)]/50 border-t border-[var(--border)] font-semibold">
                      <tr>
                        <td className="px-3 py-2">Net Worth Total</td>
                        {holders.map((h) => (
                          <td key={h.id} className={cn("px-3 py-2 text-right font-mono-num", blur)}>
                            {formatINR(s.holder_net_worth[String(h.id)] ?? 0)}
                          </td>
                        ))}
                        <td className={cn("px-3 py-2 text-right font-mono-num text-emerald-500", blur)}>
                          {formatINR(s.consolidated_net_worth)}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>

                <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3 text-xs space-y-2">
                  <div className="font-semibold text-emerald-500 border-b border-emerald-500/20 pb-1">
                    Calculations &amp; Macro Benchmarks
                  </div>
                  <div className="flex justify-between font-mono-num">
                    <span className="text-[var(--muted-foreground)]">Total Net Worth</span>
                    <strong className={blur}>{formatINR(s.consolidated_net_worth)}</strong>
                  </div>
                  <div className="flex justify-between font-mono-num">
                    <span className="text-[var(--muted-foreground)]">FY Gain (₹)</span>
                    <strong className={cn((s.yoy_growth_inr ?? 0) >= 0 ? "text-emerald-500" : "text-rose-500", blur)}>
                      {s.yoy_growth_inr !== null ? formatINR(s.yoy_growth_inr, { showSign: true }) : "—"}
                    </strong>
                  </div>
                  <div className="flex justify-between font-mono-num">
                    <span className="text-[var(--muted-foreground)]">FY Gain (%)</span>
                    <strong className={(s.yoy_growth_pct ?? 0) >= 0 ? "text-emerald-500" : "text-rose-500"}>
                      {formatPercent(s.yoy_growth_pct)}
                    </strong>
                  </div>
                  <div className="border-t border-emerald-500/20 pt-2 space-y-1.5">
                    <div className="flex justify-between font-mono-num">
                      <span className="text-[var(--muted-foreground)]">Sensex Gain</span>
                      <strong className={(s.sensex_gain_pct ?? 0) >= 0 ? "text-amber-500" : "text-rose-500"}>
                        {formatPercent(s.sensex_gain_pct ?? null)}
                      </strong>
                    </div>
                    {s.sensex_open && s.sensex_close && (
                      <div className="text-[10px] font-mono-num text-[var(--muted-foreground)] text-right">
                        {s.sensex_open.toLocaleString("en-IN")} &rarr; {s.sensex_close.toLocaleString("en-IN")}
                      </div>
                    )}
                    <div className="flex justify-between font-mono-num">
                      <span className="text-[var(--muted-foreground)]">Nifty 50 Gain</span>
                      <strong className={(s.nifty50_gain_pct ?? 0) >= 0 ? "text-blue-400" : "text-rose-500"}>
                        {formatPercent(s.nifty50_gain_pct ?? null)}
                      </strong>
                    </div>
                    {s.nifty50_open && s.nifty50_close && (
                      <div className="text-[10px] font-mono-num text-[var(--muted-foreground)] text-right">
                        {s.nifty50_open.toLocaleString("en-IN")} &rarr; {s.nifty50_close.toLocaleString("en-IN")}
                      </div>
                    )}
                    <div className="flex items-center justify-between font-mono-num pt-1">
                      <span className="text-[var(--muted-foreground)]">India Inflation (CPI)</span>
                      {editCpiFy === s.fy ? (
                        <div className="flex items-center gap-1">
                          <input
                            type="number"
                            step="0.1"
                            value={editCpiVal}
                            onChange={(e) => setEditCpiVal(e.target.value)}
                            className="h-6 w-14 rounded border border-[var(--border)] bg-[var(--background)] px-1 text-right text-[11px]"
                          />
                          <button
                            type="button"
                            onClick={async () => {
                              await updateFyInflation(s.fy, editCpiVal.trim() === "" ? null : Number(editCpiVal));
                              setEditCpiFy(null);
                              await load();
                            }}
                            className="text-emerald-500 cursor-pointer"
                            aria-label="Save CPI"
                          >
                            <Check className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditCpiFy(null)}
                            className="text-[var(--muted-foreground)] cursor-pointer"
                            aria-label="Cancel CPI"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1">
                          <strong>
                            {s.india_inflation_pct !== null && s.india_inflation_pct !== undefined
                              ? `${s.india_inflation_pct.toFixed(1)}%`
                              : "—"}
                          </strong>
                          <button
                            type="button"
                            onClick={() => {
                              setEditCpiFy(s.fy);
                              setEditCpiVal(s.india_inflation_pct !== null && s.india_inflation_pct !== undefined ? String(s.india_inflation_pct) : "");
                            }}
                            className="text-[var(--muted-foreground)] hover:text-[var(--foreground)] cursor-pointer"
                            aria-label={`Edit CPI for ${s.fy}`}
                          >
                            <Pencil className="h-3 w-3" />
                          </button>
                        </div>
                      )}
                    </div>
                    {realReturnPct !== null && (
                      <div className="flex justify-between text-[10px] font-mono-num text-[var(--muted-foreground)]">
                        <span>Real Return (vs CPI)</span>
                        <span className={realReturnPct >= 0 ? "text-emerald-500" : "text-rose-500"}>
                          {realReturnPct >= 0 ? "+" : ""}
                          {realReturnPct}%
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>
        );
      })}

      <Card>
        <CardHeader>
          <CardTitle>March 31 FY-End YoY Attribution Summary</CardTitle>
          <CardDescription>Fresh capital deployed vs. market gains &amp; interest earned across financial years</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
            <table className="w-full text-left text-xs">
              <thead className="bg-[var(--muted)]/60 text-[var(--muted-foreground)] border-b border-[var(--border)]">
                <tr>
                  <th className="px-3 py-2.5">Financial Year</th>
                  <th className="px-3 py-2.5">As Of Date</th>
                  {holders.map((h) => (
                    <th key={h.id} className="px-3 py-2.5">{h.name}</th>
                  ))}
                  <th className="px-3 py-2.5">Consolidated NW</th>
                  <th className="px-3 py-2.5">YoY Growth</th>
                  <th className="px-3 py-2.5">Fresh Capital</th>
                  <th className="px-3 py-2.5">Market / Int. Gains</th>
                  <th className="px-3 py-2.5">Sensex / Nifty / CPI</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {(data?.snapshots ?? []).map((s) => (
                  <tr key={s.fy} className="hover:bg-[var(--muted)]/30">
                    <td className="px-3 py-2.5 font-medium">
                      {s.fy} {s.is_ytd && <Badge variant="outline" className="ml-1">YTD</Badge>}
                    </td>
                    <td className="px-3 py-2.5 text-[var(--muted-foreground)]">{formatDateIN(s.as_of_date)}</td>
                    {holders.map((h) => (
                      <td key={h.id} className={cn("px-3 py-2.5 font-mono-num", blur)}>
                        {formatINR(s.holder_net_worth[String(h.id)] ?? 0)}
                      </td>
                    ))}
                    <td className={cn("px-3 py-2.5 font-mono-num font-semibold", blur)}>
                      {formatINR(s.consolidated_net_worth)}
                    </td>
                    <td className="px-3 py-2.5 font-mono-num">
                      {s.yoy_growth_inr !== null ? (
                        <span className={cn(s.yoy_growth_inr >= 0 ? "text-emerald-500" : "text-rose-500", blur)}>
                          {formatINRCompact(s.yoy_growth_inr, true)} ({formatPercent(s.yoy_growth_pct)})
                        </span>
                      ) : "—"}
                    </td>
                    <td className={cn("px-3 py-2.5 font-mono-num text-blue-400", blur)}>
                      {formatINR(s.fresh_capital_added, { showSign: true })}
                    </td>
                    <td className={cn("px-3 py-2.5 font-mono-num", (s.market_gains_and_interest ?? 0) >= 0 ? "text-emerald-500" : "text-rose-500", blur)}>
                      {s.market_gains_and_interest !== null ? formatINR(s.market_gains_and_interest, { showSign: true }) : "—"}
                    </td>
                    <td className="px-3 py-2.5 font-mono-num text-[11px]">
                      {s.sensex_gain_pct !== null && s.sensex_gain_pct !== undefined ? `${s.sensex_gain_pct}%` : "—"} /{" "}
                      {s.nifty50_gain_pct !== null && s.nifty50_gain_pct !== undefined ? `${s.nifty50_gain_pct}%` : "—"} /{" "}
                      {s.india_inflation_pct !== null && s.india_inflation_pct !== undefined ? `${s.india_inflation_pct}%` : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </AppShell>
  );
}
