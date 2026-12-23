"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { type ColumnDef } from "@tanstack/react-table";
import { ArrowLeft, Calculator, Compass, Eye, EyeOff, RefreshCw } from "lucide-react";
import { EChartBox } from "@/components/charts/echart-box";
import { useGlobalFilters } from "@/components/filter-context";
import { AppShell } from "@/components/layout/app-shell";
import { useAppTheme } from "@/components/theme-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DataTable } from "@/components/ui/data-table";
import { DateInput } from "@/components/ui/date-input";
import { SyncProgressBanner } from "@/components/ui/sync-progress";
import { fetchMfDeepDive, triggerSyncAll, type JobStatusResponse, type MfDeepDive } from "@/lib/api";
import { calculateXirr } from "@/lib/calculators";
import { formatDateIN, formatINR, formatINRCompact, formatPercent, getTodayIST, isLtcgEligible } from "@/lib/format";
import { useUserPreferences } from "@/lib/user-prefs";
import { cn } from "@/lib/utils";

const MF_TIMEFRAMES = ["1M", "3M", "6M", "1Y", "3Y", "5Y", "ALL"] as const;

function subtractMonthsSafeUTC(isoDate: string, months: number): string {
  const [y, m, d] = isoDate.slice(0, 10).split("-").map(Number);
  const year = y || 1970;
  const monthIdx = (m || 1) - 1;
  const day = d || 1;
  const targetTotalMonths = year * 12 + monthIdx - months;
  const targetYear = Math.floor(targetTotalMonths / 12);
  const targetMonth = ((targetTotalMonths % 12) + 12) % 12;
  const maxDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const dt = new Date(Date.UTC(targetYear, targetMonth, Math.min(day, maxDay)));
  return dt.toISOString().slice(0, 10);
}

function subtractTimeframeIso(latestIso: string, tf: string): string | null {
  if (!latestIso || tf === "ALL") return null;
  if (tf === "1M") return subtractMonthsSafeUTC(latestIso, 1);
  if (tf === "3M") return subtractMonthsSafeUTC(latestIso, 3);
  if (tf === "6M") return subtractMonthsSafeUTC(latestIso, 6);
  if (tf === "1Y") return subtractMonthsSafeUTC(latestIso, 12);
  if (tf === "3Y") return subtractMonthsSafeUTC(latestIso, 36);
  if (tf === "5Y") return subtractMonthsSafeUTC(latestIso, 60);
  return null;
}

export default function MfDeepDivePage() {
  const params = useParams<{ assetId: string }>();
  const assetId = Number(params.assetId);
  const { selectedHolderId } = useGlobalFilters();
  const { privacyMode } = useAppTheme();
  const { prefs, updatePrefs } = useUserPreferences();
  const mfDeepTf = typeof prefs.mf_deep_timeframe === "string" ? prefs.mf_deep_timeframe : "ALL";
  const mfDeepLegend = React.useMemo(
    () =>
      prefs.mf_deep_legend && typeof prefs.mf_deep_legend === "object"
        ? (prefs.mf_deep_legend as Record<string, boolean>)
        : undefined,
    [prefs.mf_deep_legend],
  );
  const todayIso = React.useMemo(() => getTodayIST(), []);
  const [data, setData] = React.useState<MfDeepDive | null>(null);
  const [benchmark, setBenchmark] = React.useState<"^NSEI" | "^CRSLDX" | "^BSESN">("^NSEI");
  const [navTf, setNavTf] = React.useState<"6M" | "1Y" | "3Y" | "5Y" | "TXN" | "ALL">("ALL");
  const [navMode, setNavMode] = React.useState<"normalized" | "dual">("normalized");
  const [useGrowthNav, setUseGrowthNav] = React.useState(true);
  const [showMarkers, setShowMarkers] = React.useState(false);
  const [wdMode, setWdMode] = React.useState<"amount" | "units">("amount");
  const [wdInput, setWdInput] = React.useState("");
  const [wdNav, setWdNav] = React.useState("");
  const [wdDate, setWdDate] = React.useState(todayIso);
  const [wdFolio, setWdFolio] = React.useState<string>("ALL");
  const [syncingBench, setSyncingBench] = React.useState(false);
  const [syncJob, setSyncJob] = React.useState<JobStatusResponse | null>(null);
  const autoSyncedRef = React.useRef(false);

  const load = React.useCallback(async () => {
    if (!Number.isFinite(assetId)) return;
    try {
      const res = await fetchMfDeepDive(assetId, selectedHolderId, benchmark);
      setData(res);
      setWdNav((prev) => (prev ? prev : res.asset.latest_nav ? String(res.asset.latest_nav) : ""));
    } catch {
      // ignore
    }
  }, [assetId, selectedHolderId, benchmark]);

  const syncBenchmark = React.useCallback(async () => {
    setSyncingBench(true);
    setSyncJob(null);
    try {
      await triggerSyncAll((job) => setSyncJob(job), ["YAHOO"]);
      await load();
    } finally {
      setSyncingBench(false);
    }
  }, [load]);

  React.useEffect(() => {
    load();
  }, [load]);

  React.useEffect(() => {
    if (data && data.pme === null && !autoSyncedRef.current && !syncingBench) {
      autoSyncedRef.current = true;
      syncBenchmark();
    }
  }, [data, syncingBench, syncBenchmark]);

  const blur = privacyMode ? "privacy-blur" : "";

  const filteredSeries = React.useMemo(() => {
    const raw = data?.series ?? [];
    if (!raw.length || mfDeepTf === "ALL") return raw;
    const cutoff = subtractTimeframeIso(raw[raw.length - 1].date, mfDeepTf);
    if (!cutoff) return raw;
    const sliced = raw.filter((p) => p.date >= cutoff);
    return sliced.length >= 2 ? sliced : raw.slice(-2);
  }, [data?.series, mfDeepTf]);

  const mfWindowStats = React.useMemo(() => {
    if (filteredSeries.length < 2) return null;
    const first = filteredSeries[0];
    const last = filteredSeries[filteredSeries.length - 1];
    const valueChange = last.market_value - first.market_value;
    const valueChangePct = first.market_value > 0 ? (valueChange / first.market_value) * 100 : null;
    const flows: Array<{ date: string; amount: number }> = [];
    if (mfDeepTf !== "ALL" && first.market_value > 0) {
      flows.push({ date: first.date, amount: -first.market_value });
    }
    for (const cf of data?.cash_flows ?? []) {
      if (mfDeepTf === "ALL") {
        if (cf.date <= last.date) flows.push(cf);
      } else if (cf.date > first.date && cf.date <= last.date) {
        flows.push(cf);
      }
    }
    if (last.market_value > 0) {
      flows.push({ date: last.date, amount: last.market_value });
    }
    return {
      valueChange,
      valueChangePct,
      windowXirrPct: calculateXirr(flows),
    };
  }, [filteredSeries, data?.cash_flows, mfDeepTf]);

  const chartOption = React.useMemo(() => {
    const pts = filteredSeries;
    const markersByDate = new Map<string, MfDeepDive["markers"]>();
    for (const m of data?.markers ?? []) {
      const arr = markersByDate.get(m.date) ?? [];
      arr.push(m);
      markersByDate.set(m.date, arr);
    }

    const classifyMarker = (txType: string) => {
      const t = txType.toUpperCase();
      if (t === "IDCW_PAYOUT" || t === "DIVIDEND_PAYOUT") {
        return { label: "IDCW Disbursed", color: "#f59e0b", isIdcwPayout: true };
      }
      if (["SELL", "REDEMPTION", "SWITCH_OUT", "STP_OUT", "TRANSFER_OUT"].includes(t)) {
        return { label: t.replace(/_/g, " "), color: "#f43f5e", isIdcwPayout: false };
      }
      if (t === "DIVIDEND_REINVEST") {
        return { label: "IDCW Reinvested", color: "#14b8a6", isIdcwPayout: false };
      }
      return { label: t.replace(/_/g, " "), color: "#10b981", isIdcwPayout: false };
    };

    const formatMarkerHtml = (events: MfDeepDive["markers"]) => {
      const fv = (n: number) => (privacyMode ? "•••••" : formatINR(n));
      return events
        .map((m) => {
          const meta = classifyMarker(m.type);
          const detail =
            meta.isIdcwPayout || m.units === 0
              ? `Disbursed: <b>${fv(m.amount)}</b>`
              : `<b>${fv(m.amount)}</b> (${privacyMode ? "•••" : m.units.toFixed(3)} units @ ₹${m.nav.toFixed(2)})`;
          return `<div><span style="display:inline-block;width:7px;height:7px;border-radius:999px;background:${meta.color};margin-right:5px"></span>${meta.label}: ${detail}</div>`;
        })
        .join("");
    };

    const markPoints = showMarkers
      ? pts
          .filter((p) => markersByDate.has(p.date))
          .map((p) => {
            const events = markersByDate.get(p.date)!;
            const classes = events.map((e) => classifyMarker(e.type));
            const color = classes.some((c) => c.color === "#f43f5e")
              ? "#f43f5e"
              : classes.some((c) => c.color === "#f59e0b")
                ? "#f59e0b"
                : "#10b981";
            return {
              name: events.map((e) => e.type).join(", "),
              coord: [p.date, p.market_value],
              value: events.length,
              events,
              itemStyle: { color, borderColor: "#0f172a", borderWidth: 1.5 },
            };
          })
      : [];

    return {
      tooltip: {
        trigger: "axis" as const,
        formatter: (params: unknown) => {
          const items = Array.isArray(params) ? params : [];
          if (!items.length) return "";
          const first = items[0] as { dataIndex?: number; componentType?: string; data?: { coord?: [string, number]; events?: MfDeepDive["markers"] } };
          if (first.componentType === "markPoint" && first.data?.events) {
            return [
              `<div style="font-weight:600;margin-bottom:4px">${formatDateIN(first.data.coord?.[0])}</div>`,
              formatMarkerHtml(first.data.events),
            ].join("");
          }
          const idx = first.dataIndex ?? 0;
          const pt = pts[idx];
          if (!pt) return "";
          const fv = (n: number) => (privacyMode ? "•••••" : formatINR(n));
          const events = markersByDate.get(pt.date) ?? [];
          const lines = [
            `<div style="font-weight:600;margin-bottom:4px">${formatDateIN(pt.date)}</div>`,
            `<div>Market Value: <b>${fv(pt.market_value)}</b></div>`,
            `<div>Invested Amount: <b>${fv(pt.cost_basis)}</b></div>`,
            `<div>NAV: <b>₹${pt.nav.toFixed(4)}</b></div>`,
          ];
          if (events.length > 0) {
            lines.push(`<div style="margin-top:4px;padding-top:4px;border-top:1px solid rgba(148,163,184,0.25)">${formatMarkerHtml(events)}</div>`);
          }
          return lines.join("");
        },
      },
      legend: { top: 0, ...(mfDeepLegend ? { selected: mfDeepLegend } : {}) },
      grid: { left: 56, right: 16, top: 36, bottom: 28 },
      xAxis: {
        type: "category" as const,
        data: pts.map((p) => p.date),
        axisLabel: { fontSize: 10, formatter: (v: string) => formatDateIN(v) },
      },
      yAxis: {
        type: "value" as const,
        axisLabel: {
          fontSize: 10,
          formatter: (v: number) => (privacyMode ? "••••" : formatINRCompact(v)),
        },
      },
      series: [
        {
          name: "Market Value",
          type: "line" as const,
          showSymbol: false,
          areaStyle: { opacity: 0.25 },
          itemStyle: { color: "#10b981" },
          data: pts.map((p) => p.market_value),
          ...(showMarkers
            ? {
                markPoint: {
                  symbol: "circle",
                  symbolSize: 9,
                  label: { show: false },
                  tooltip: { trigger: "item" as const },
                  data: markPoints,
                },
              }
            : {}),
        },
        {
          name: "Invested Amount",
          type: "line" as const,
          showSymbol: false,
          lineStyle: { type: "dashed" as const, width: 2 },
          itemStyle: { color: "#94a3b8" },
          data: pts.map((p) => p.cost_basis),
        },
      ],
    };
  }, [filteredSeries, data?.markers, privacyMode, showMarkers, mfDeepLegend]);

  const navBenchStats = React.useMemo(() => {
    const rawPts =
      (data?.nav_benchmark_series && data.nav_benchmark_series.length > 0
        ? data.nav_benchmark_series
        : (data?.series ?? []).map((p) => ({
            date: p.date,
            nav: p.nav,
            non_idcw_nav: null as number | null,
            benchmark_price: null as number | null,
          }))) ?? [];
    const hasNonIdcwSeries = rawPts.some((p) => p.non_idcw_nav != null && p.non_idcw_nav > 0);
    if (rawPts.length === 0) {
      return {
        pts: [] as Array<{
          date: string;
          raw_nav: number;
          non_idcw_nav: number | null;
          plot_nav: number;
          benchmark_price: number | null;
          scheme_pct: number;
          bench_pct: number | null;
        }>,
        schemeReturnPct: null as number | null,
        benchReturnPct: null as number | null,
        spreadPct: null as number | null,
        hasBench: false,
        hasNonIdcwSeries: false,
        usingNonIdcw: false,
        txnMarkerDate: null as string | null,
      };
    }

    const usingNonIdcw = Boolean(data?.asset.is_idcw && hasNonIdcwSeries && useGrowthNav);
    const pickNav = (p: (typeof rawPts)[number]) =>
      usingNonIdcw && p.non_idcw_nav != null && p.non_idcw_nav > 0 ? p.non_idcw_nav : p.nav;

    const endDateStr = rawPts[rawPts.length - 1].date;
    let cutoff = rawPts[0].date;
    if (navTf === "TXN" && data?.first_txn_date) {
      cutoff = data.first_txn_date;
    } else if (navTf !== "ALL") {
      const months = navTf === "6M" ? 6 : navTf === "1Y" ? 12 : navTf === "3Y" ? 36 : 60;
      cutoff = subtractMonthsSafeUTC(endDateStr, months);
    }

    let sliced = rawPts.filter((p) => p.date >= cutoff && pickNav(p) > 0);
    if (sliced.length === 0) sliced = rawPts.filter((p) => pickNav(p) > 0);

    const firstBenchIdx = sliced.findIndex((p) => p.benchmark_price != null && p.benchmark_price > 0);
    const hasBench = firstBenchIdx >= 0;
    if (navMode === "normalized" && hasBench && firstBenchIdx > 0 && sliced.length - firstBenchIdx >= 2) {
      sliced = sliced.slice(firstBenchIdx);
    }

    const baseNav = sliced[0] ? pickNav(sliced[0]) : 0;
    const baseBenchPt = sliced.find((p) => p.benchmark_price != null && p.benchmark_price > 0);
    const baseBench = baseBenchPt?.benchmark_price ?? null;

    const pts = sliced.map((p) => {
      const plotNav = pickNav(p);
      return {
        date: p.date,
        raw_nav: p.nav,
        non_idcw_nav: p.non_idcw_nav ?? null,
        plot_nav: plotNav,
        benchmark_price: p.benchmark_price,
        scheme_pct: baseNav > 0 ? Number((((plotNav - baseNav) / baseNav) * 100).toFixed(2)) : 0,
        bench_pct:
          baseBench && baseBench > 0 && p.benchmark_price != null && p.benchmark_price > 0
            ? Number((((p.benchmark_price - baseBench) / baseBench) * 100).toFixed(2))
            : null,
      };
    });

    const lastPt = pts[pts.length - 1];
    const schemeReturnPct = pts.length >= 2 ? lastPt.scheme_pct : null;
    const benchReturnPct = pts.length >= 2 ? lastPt.bench_pct : null;
    const spreadPct =
      schemeReturnPct !== null && benchReturnPct !== null
        ? Number((schemeReturnPct - benchReturnPct).toFixed(2))
        : null;

    let txnMarkerDate: string | null = null;
    if (data?.first_txn_date && pts.length > 0 && data.first_txn_date >= pts[0].date && data.first_txn_date <= lastPt.date) {
      const exactOrNext = pts.find((p) => p.date >= data.first_txn_date!);
      txnMarkerDate = exactOrNext?.date ?? null;
    }

    return { pts, schemeReturnPct, benchReturnPct, spreadPct, hasBench, hasNonIdcwSeries, usingNonIdcw, txnMarkerDate };
  }, [data, navTf, navMode, useGrowthNav]);

  const navBenchOption = React.useMemo(() => {
    const { pts, hasBench, usingNonIdcw, txnMarkerDate } = navBenchStats;
    const benchLabel = data?.benchmark?.name || data?.pme?.benchmark_name || benchmark;
    const schemeLabel = usingNonIdcw
      ? `${data?.asset.growth_counterpart?.name ?? data?.asset.name ?? "Scheme"} (Non-IDCW)`
      : data?.asset.name || "Scheme NAV";

    return {
      tooltip: {
        trigger: "axis" as const,
        formatter: (params: unknown) => {
          const items = Array.isArray(params) ? params : [];
          if (!items.length) return "";
          const idx = (items[0] as { dataIndex?: number }).dataIndex ?? 0;
          const pt = pts[idx];
          if (!pt) return "";
          const lines = [`<div style="font-weight:600;margin-bottom:4px">${formatDateIN(pt.date)}</div>`];
          if (usingNonIdcw) {
            lines.push(
              `<div>Non-IDCW (Growth) NAV: <b>₹${pt.plot_nav.toFixed(4)}</b> (${pt.scheme_pct >= 0 ? "+" : ""}${pt.scheme_pct.toFixed(2)}%)</div>`,
            );
            lines.push(`<div style="color:#94a3b8">IDCW NAV: ₹${pt.raw_nav.toFixed(4)}</div>`);
          } else {
            lines.push(
              `<div>NAV: <b>₹${pt.plot_nav.toFixed(4)}</b> (${pt.scheme_pct >= 0 ? "+" : ""}${pt.scheme_pct.toFixed(2)}%)</div>`,
            );
            if (pt.non_idcw_nav != null) {
              lines.push(`<div style="color:#94a3b8">Non-IDCW (Growth) NAV: ₹${pt.non_idcw_nav.toFixed(4)}</div>`);
            }
          }
          if (pt.benchmark_price != null) {
            const bpStr = pt.benchmark_price.toLocaleString("en-IN", { maximumFractionDigits: 2 });
            const pctStr = pt.bench_pct != null ? ` (${pt.bench_pct >= 0 ? "+" : ""}${pt.bench_pct.toFixed(2)}%)` : "";
            lines.push(`<div>${benchLabel}: <b>${bpStr}</b>${pctStr}</div>`);
            if (pt.bench_pct != null) {
              const diff = pt.scheme_pct - pt.bench_pct;
              lines.push(`<div>Spread vs Benchmark: <b>${diff >= 0 ? "+" : ""}${diff.toFixed(2)}%</b></div>`);
            }
          }
          return lines.join("");
        },
      },
      legend: { top: 0 },
      grid: { left: 56, right: navMode === "dual" && hasBench ? 58 : 16, top: 36, bottom: 28 },
      xAxis: {
        type: "category" as const,
        data: pts.map((p) => p.date),
        axisLabel: { fontSize: 10, formatter: (v: string) => formatDateIN(v) },
      },
      yAxis:
        navMode === "normalized"
          ? {
              type: "value" as const,
              axisLabel: { fontSize: 10, formatter: (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(0)}%` },
            }
          : [
              {
                type: "value" as const,
                name: usingNonIdcw ? "Growth NAV (₹)" : "NAV (₹)",
                nameTextStyle: { fontSize: 10 },
                scale: true,
                axisLabel: { fontSize: 10, formatter: (v: number) => `₹${v.toFixed(0)}` },
              },
              ...(hasBench
                ? [
                    {
                      type: "value" as const,
                      name: benchLabel,
                      nameTextStyle: { fontSize: 10 },
                      scale: true,
                      splitLine: { show: false },
                      axisLabel: {
                        fontSize: 10,
                        formatter: (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${v.toFixed(0)}`),
                      },
                    },
                  ]
                : []),
            ],
      series: [
        {
          name: navMode === "normalized" ? `${schemeLabel} (% Return)` : usingNonIdcw ? "Non-IDCW Growth NAV (₹)" : "Scheme NAV (₹)",
          type: "line" as const,
          yAxisIndex: 0,
          showSymbol: false,
          lineStyle: { width: 2.2 },
          itemStyle: { color: "#10b981" },
          data: pts.map((p) => (navMode === "normalized" ? p.scheme_pct : p.plot_nav)),
          ...(txnMarkerDate
            ? {
                markLine: {
                  symbol: ["none", "none"],
                  label: { formatter: "1st Txn", fontSize: 10, position: "insideEndTop" as const },
                  lineStyle: { color: "#f59e0b", type: "dashed" as const, width: 1 },
                  data: [{ xAxis: txnMarkerDate }],
                },
              }
            : {}),
        },
        ...(hasBench
          ? [
              {
                name: navMode === "normalized" ? `${benchLabel} (% Return)` : benchLabel,
                type: "line" as const,
                yAxisIndex: navMode === "dual" ? 1 : 0,
                showSymbol: false,
                lineStyle: { width: 2, type: "dashed" as const },
                itemStyle: { color: "#3b82f6" },
                data: pts.map((p) => (navMode === "normalized" ? p.bench_pct : p.benchmark_price)),
              },
            ]
          : []),
      ],
    };
  }, [navBenchStats, navMode, data, benchmark]);

  const folioOptions = React.useMemo(() => {
    const map = new Map<string, { key: string; label: string; units: number }>();
    for (const lot of data?.lots ?? []) {
      const k = `${lot.holder_id}::${lot.folio}`;
      const existing = map.get(k);
      if (existing) {
        existing.units += lot.remaining_units;
      } else {
        map.set(k, {
          key: k,
          label: `${lot.holder_name ?? `Holder #${lot.holder_id}`} • Folio ${lot.folio || "—"}`,
          units: lot.remaining_units,
        });
      }
    }
    return Array.from(map.values());
  }, [data?.lots]);

  const wdSim = React.useMemo(() => {
    const lots = (data?.lots ?? [])
      .filter((l) => wdFolio === "ALL" || `${l.holder_id}::${l.folio}` === wdFolio)
      .slice()
      .sort((a, b) => a.purchase_date.localeCompare(b.purchase_date));

    const navVal = Number(wdNav) > 0 ? Number(wdNav) : data?.asset.latest_nav ?? 0;
    const totalAvailableUnits = lots.reduce((s, l) => s + l.remaining_units, 0);
    const totalAvailableValue = totalAvailableUnits * navVal;

    const eqPct = data?.asset.equity_pct ?? 100;
    const taxCls = data?.asset.tax_classification;
    const isEqTax =
      data?.asset.asset_class === "EQUITY" ||
      (taxCls ? taxCls === "EQUITY_65" : eqPct >= 65);
    const ltcgMonths = isEqTax || data?.asset.asset_class === "GOLD_ETF" ? 12 : 24;

    const classifyLot = (buyDate: string) => {
      let isSpecifiedDebt = false;
      if (data?.asset.asset_class === "MF" && buyDate >= "2023-04-01") {
        if (taxCls === "DEBT_SPECIFIED") {
          isSpecifiedDebt = true;
        } else if (taxCls === "NON_DEBT_24M") {
          isSpecifiedDebt = Boolean(data?.asset.is_non_debt_fof || eqPct >= 99) && wdDate < "2025-04-01";
        } else if (!taxCls) {
          const sec50aaApplies = !data?.asset.is_non_debt_fof || wdDate < "2025-04-01";
          isSpecifiedDebt = eqPct < 35 && sec50aaApplies;
        }
      }
      const isLtcg = !isSpecifiedDebt && isLtcgEligible(buyDate, wdDate, ltcgMonths);
      return { isLtcg, isSpecifiedDebt };
    };

    const eligibleLtcgUnits = lots.reduce((s, l) => {
      const { isLtcg } = classifyLot(l.purchase_date);
      return isLtcg ? s + l.remaining_units : s;
    }, 0);

    const rawVal = Number(wdInput);
    const requestedUnits =
      Number.isFinite(rawVal) && rawVal > 0 && navVal > 0
        ? wdMode === "amount"
          ? rawVal / navVal
          : rawVal
        : 0;
    const cappedUnits = Math.min(requestedUnits, totalAvailableUnits);

    let rem = cappedUnits;
    let stcgUnits = 0;
    let stcgCost = 0;
    let stcgValue = 0;
    let stcgGain = 0;
    let ltcgUnits = 0;
    let ltcgCost = 0;
    let ltcgValue = 0;
    let ltcgGain = 0;
    let hasSpecifiedDebtStcg = false;
    const consumedLots: Array<{
      purchase_date: string;
      folio: string;
      holder_name: string;
      units_taken: number;
      cost_taken: number;
      sale_value: number;
      gain: number;
      tax_label: "LTCG" | "STCG" | "STCG (Sec 50AA)";
    }> = [];

    for (const lot of lots) {
      if (rem <= 1e-6) break;
      const take = Math.min(lot.remaining_units, rem);
      if (take <= 1e-6) continue;
      const costTaken = take * lot.cost_per_unit;
      const saleValue = take * navVal;
      const gain = saleValue - costTaken;
      const { isLtcg, isSpecifiedDebt } = classifyLot(lot.purchase_date);
      if (isLtcg) {
        ltcgUnits += take;
        ltcgCost += costTaken;
        ltcgValue += saleValue;
        ltcgGain += gain;
      } else {
        stcgUnits += take;
        stcgCost += costTaken;
        stcgValue += saleValue;
        stcgGain += gain;
        if (isSpecifiedDebt) hasSpecifiedDebtStcg = true;
      }
      consumedLots.push({
        purchase_date: lot.purchase_date,
        folio: lot.folio || "—",
        holder_name: lot.holder_name ?? `Holder #${lot.holder_id}`,
        units_taken: take,
        cost_taken: costTaken,
        sale_value: saleValue,
        gain,
        tax_label: isLtcg ? "LTCG" : isSpecifiedDebt ? "STCG (Sec 50AA)" : "STCG",
      });
      rem -= take;
    }

    const totalCost = stcgCost + ltcgCost;
    const totalSale = stcgValue + ltcgValue;
    const totalGain = stcgGain + ltcgGain;
    const estStcgTax = isEqTax ? Math.max(0, stcgGain) * 0.2 : null;
    const estLtcgTax = isEqTax
      ? Math.max(0, ltcgGain - 125000) * 0.125
      : Math.max(0, ltcgGain) * 0.125;

    return {
      navVal,
      totalAvailableUnits,
      totalAvailableValue,
      eligibleLtcgUnits,
      isEqTax,
      ltcgMonths,
      hasSpecifiedDebtStcg,
      cappedUnits,
      exceedsAvailable: requestedUnits > totalAvailableUnits + 1e-4,
      remainingValueAfter: Math.max(0, totalAvailableValue - totalSale),
      stcgUnits,
      stcgCost,
      stcgValue,
      stcgGain,
      ltcgUnits,
      ltcgCost,
      ltcgValue,
      ltcgGain,
      totalCost,
      totalSale,
      totalGain,
      estStcgTax,
      estLtcgTax,
      consumedLots,
    };
  }, [data, wdFolio, wdNav, wdDate, wdInput, wdMode]);

  type LotRow = MfDeepDive["lots"][number];
  const lotCols = React.useMemo<ColumnDef<LotRow, unknown>[]>(
    () => [
      { accessorKey: "purchase_date", header: "Purchase Date", cell: ({ getValue }) => formatDateIN(String(getValue())) },
      { accessorKey: "folio", header: "Folio" },
      { accessorKey: "remaining_units", header: "Units", cell: ({ getValue }) => <span className={cn("font-mono-num", blur)}>{Number(getValue()).toFixed(3)}</span> },
      { accessorKey: "cost_per_unit", header: "Buy NAV", cell: ({ getValue }) => <span className="font-mono-num">₹{Number(getValue()).toFixed(2)}</span> },
      { accessorKey: "cost_basis", header: "Invested Amount", cell: ({ getValue }) => <span className={cn("font-mono-num", blur)}>{formatINR(Number(getValue()))}</span> },
      { accessorKey: "current_value", header: "Value", cell: ({ getValue }) => <span className={cn("font-mono-num", blur)}>{formatINR(Number(getValue()))}</span> },
      {
        accessorKey: "unrealized_gain",
        header: "Gain",
        cell: ({ getValue }) => {
          const val = Number(getValue());
          return <span className={cn("font-mono-num", val >= 0 ? "text-emerald-500" : "text-rose-500", blur)}>{formatINR(val, { showSign: true })}</span>;
        },
      },
      { accessorKey: "holding_days", header: "Days" },
      {
        accessorKey: "is_ltcg_eligible",
        header: "Tax Status",
        cell: ({ row }) =>
          row.original.is_ltcg_eligible ? (
            <Badge variant="emerald">LTCG Eligible</Badge>
          ) : row.original.ltcg_eligibility_date ? (
            <Badge variant="amber">STCG (LTCG {formatDateIN(row.original.ltcg_eligibility_date)})</Badge>
          ) : (
            <Badge variant="amber">STCG (Sec 50AA)</Badge>
          ),
      },
    ],
    [blur],
  );

  const pme = data?.pme;

  return (
    <AppShell onDataMutated={load}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link href="/mutual-funds">
            <Button variant="ghost" size="sm">
              <ArrowLeft className="h-3.5 w-3.5" />
              Back to Mutual Funds
            </Button>
          </Link>
          <h1 className="mt-1 text-lg font-semibold">{data?.asset.name ?? "Loading scheme..."}</h1>
          <p className="text-xs text-[var(--muted-foreground)]">
            {data?.asset.amc ?? ""} &bull; AMFI {data?.asset.amfi_code} &bull; Latest NAV ₹{data?.asset.latest_nav.toFixed(2)}
          </p>
        </div>
        {data?.asset.asset_class === "MF" && /^\d+$/.test(data.asset.amfi_code) && (
          <Link href={`/mutual-funds/explore?tab=factsheet&code=${encodeURIComponent(data.asset.amfi_code)}`}>
            <Button size="sm" variant="outline" className="gap-1.5">
              <Compass className="h-3.5 w-3.5 text-emerald-400" />
              Switch to MF Research
            </Button>
          </Link>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle>Invested Amount vs. Market Value</CardTitle>
              <CardDescription>
                {showMarkers
                  ? "Hover any point or colored marker to inspect investment / IDCW / redemption details"
                  : "Hover any date for details or toggle Markers to plot buy, IDCW & redemption events"}
              </CardDescription>
              {mfWindowStats && (
                <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                  <Badge variant="outline" className={cn("font-mono", blur)}>
                    {mfDeepTf} Change:{" "}
                    <span
                      className={mfWindowStats.valueChange >= 0 ? "text-emerald-500 ml-1" : "text-rose-500 ml-1"}
                    >
                      {formatINRCompact(mfWindowStats.valueChange)}
                      {mfWindowStats.valueChangePct !== null
                        ? ` (${mfWindowStats.valueChangePct >= 0 ? "+" : ""}${mfWindowStats.valueChangePct.toFixed(2)}%)`
                        : ""}
                    </span>
                  </Badge>
                  <Badge
                    variant={
                      mfWindowStats.windowXirrPct !== null && mfWindowStats.windowXirrPct >= 0
                        ? "emerald"
                        : mfWindowStats.windowXirrPct !== null
                          ? "rose"
                          : "outline"
                    }
                  >
                    {mfDeepTf} XIRR:{" "}
                    {mfWindowStats.windowXirrPct !== null
                      ? formatPercent(mfWindowStats.windowXirrPct)
                      : "N/A"}
                  </Badge>
                </div>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {MF_TIMEFRAMES.map((tf) => (
                <Button
                  key={tf}
                  size="sm"
                  variant={mfDeepTf === tf ? "default" : "outline"}
                  className="h-7 px-2 text-xs"
                  onClick={() => updatePrefs({ mf_deep_timeframe: tf })}
                >
                  {tf}
                </Button>
              ))}
              {(data?.markers?.length ?? 0) > 0 && (
                <Button
                  size="sm"
                  variant={showMarkers ? "secondary" : "outline"}
                  className="h-7 px-2.5 text-xs"
                  onClick={() => setShowMarkers((prev) => !prev)}
                >
                  {showMarkers ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  {showMarkers ? "Hide Markers" : `Markers (${data?.markers.length ?? 0})`}
                </Button>
              )}
            </div>
          </CardHeader>
          <CardContent>
            <EChartBox
              option={chartOption}
              height={310}
              onLegendSelectChanged={(selected) => updatePrefs({ mf_deep_legend: selected })}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between gap-2">
            <div>
              <CardTitle>Benchmark Comparison (PME)</CardTitle>
              <CardDescription>Cash flows mirrored into {pme?.benchmark_name ?? data?.benchmark?.name ?? "Benchmark"}</CardDescription>
            </div>
            <select
              value={benchmark}
              onChange={(e) => setBenchmark(e.target.value as "^NSEI" | "^CRSLDX" | "^BSESN")}
              className="h-7 rounded border border-[var(--border)] bg-[var(--background)] px-2 text-xs"
            >
              <option value="^NSEI">Nifty 50</option>
              <option value="^CRSLDX">Nifty 500</option>
              <option value="^BSESN">BSE Sensex</option>
            </select>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            <SyncProgressBanner job={syncJob} active={syncingBench} />
            {pme ? (
              <>
                <div className="flex justify-between border-b border-[var(--border)] pb-2">
                  <span className="text-[var(--muted-foreground)]">Scheme Value</span>
                  <span className={cn("font-mono-num font-semibold", blur)}>{formatINR(pme.scheme_value)}</span>
                </div>
                <div className="flex justify-between border-b border-[var(--border)] pb-2">
                  <span className="text-[var(--muted-foreground)]">{pme.benchmark_name} Value</span>
                  <span className={cn("font-mono-num", blur)}>{formatINR(pme.benchmark_value)}</span>
                </div>
                <div className="flex justify-between border-b border-[var(--border)] pb-2">
                  <span className="text-[var(--muted-foreground)]">Scheme XIRR</span>
                  <span className="font-mono-num text-emerald-500">{formatPercent(pme.scheme_xirr_pct)}</span>
                </div>
                <div className="flex justify-between border-b border-[var(--border)] pb-2">
                  <span className="text-[var(--muted-foreground)]">Benchmark XIRR</span>
                  <span className="font-mono-num">{formatPercent(pme.benchmark_xirr_pct)}</span>
                </div>
                <div className="flex justify-between pt-1">
                  <span className="font-medium">Alpha</span>
                  <Badge variant={(pme.alpha_pct ?? 0) >= 0 ? "emerald" : "rose"}>
                    {formatPercent(pme.alpha_pct)}
                  </Badge>
                </div>
              </>
            ) : (
              <div className="space-y-2">
                <p className="text-[var(--muted-foreground)]">
                  {syncingBench
                    ? "Syncing Nifty 50, Nifty 500 & BSE Sensex historical prices..."
                    : "Click below to sync Nifty 50 (`^NSEI`), Nifty 500 (`^CRSLDX`), and BSE Sensex (`^BSESN`) historical prices for PME alpha."}
                </p>
                <Button size="sm" variant="outline" disabled={syncingBench} onClick={syncBenchmark}>
                  <RefreshCw className={cn("h-3.5 w-3.5", syncingBench && "animate-spin")} />
                  {syncingBench ? "Syncing Benchmarks..." : "Sync Benchmark Prices"}
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle>NAV vs Benchmark ({data?.benchmark?.name ?? benchmark})</CardTitle>
              {navBenchStats.schemeReturnPct !== null && (
                <Badge variant={navBenchStats.schemeReturnPct >= 0 ? "emerald" : "rose"}>
                  Scheme {formatPercent(navBenchStats.schemeReturnPct)}
                </Badge>
              )}
              {navBenchStats.benchReturnPct !== null && (
                <Badge variant="outline">
                  {data?.benchmark?.name ?? benchmark} {formatPercent(navBenchStats.benchReturnPct)}
                </Badge>
              )}
              {navBenchStats.spreadPct !== null && (
                <Badge variant={navBenchStats.spreadPct >= 0 ? "emerald" : "rose"}>
                  Spread {formatPercent(navBenchStats.spreadPct)}
                </Badge>
              )}
            </div>
            <CardDescription>
              {navMode === "normalized"
                ? "Indexed % return comparison rebased to 0% at the start of the selected window"
                : "Raw NAV (₹ left axis) plotted against benchmark index points (right axis)"}
              {data?.asset.is_idcw && navBenchStats.usingNonIdcw && data.asset.growth_counterpart && (
                <span className="mt-0.5 block text-[11px] text-emerald-500">
                  Using Non-IDCW NAV: {data.asset.growth_counterpart.name} (AMFI {data.asset.growth_counterpart.amfi_code})
                </span>
              )}
              {data?.asset.is_idcw && !navBenchStats.hasNonIdcwSeries && (
                <span className="mt-0.5 block text-[11px] text-amber-500">
                  Growth counterpart NAV unavailable; showing IDCW NAV
                </span>
              )}
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {data?.asset.is_idcw && navBenchStats.hasNonIdcwSeries && (
              <>
                <Button
                  size="sm"
                  variant={useGrowthNav ? "default" : "outline"}
                  className="h-7 px-2 text-xs"
                  onClick={() => setUseGrowthNav(true)}
                >
                  Non-IDCW NAV
                </Button>
                <Button
                  size="sm"
                  variant={!useGrowthNav ? "default" : "outline"}
                  className="h-7 px-2 text-xs"
                  onClick={() => setUseGrowthNav(false)}
                >
                  IDCW NAV
                </Button>
                <div className="mx-1 h-4 w-px bg-[var(--border)]" />
              </>
            )}
            {(["6M", "1Y", "3Y", "5Y", "TXN", "ALL"] as const)
              .filter((tf) => tf !== "TXN" || Boolean(data?.first_txn_date))
              .map((tf) => (
                <Button
                  key={tf}
                  size="sm"
                  variant={navTf === tf ? "default" : "outline"}
                  className="h-7 px-2 text-xs"
                  onClick={() => setNavTf(tf)}
                >
                  {tf === "TXN" ? "1st Txn" : tf}
                </Button>
              ))}
            <div className="mx-1 h-4 w-px bg-[var(--border)]" />
            <Button
              size="sm"
              variant={navMode === "normalized" ? "default" : "outline"}
              className="h-7 px-2 text-xs"
              onClick={() => setNavMode("normalized")}
            >
              Normalized (%)
            </Button>
            <Button
              size="sm"
              variant={navMode === "dual" ? "default" : "outline"}
              className="h-7 px-2 text-xs"
              onClick={() => setNavMode("dual")}
            >
              Dual Axis
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {navBenchStats.pts.length > 0 ? (
            <EChartBox option={navBenchOption} height={310} />
          ) : (
            <p className="py-10 text-center text-xs text-[var(--muted-foreground)]">
              Historical NAV prices have not been synced for this scheme yet. Run Sync All from Settings or mutual funds page.
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Calculator className="h-4 w-4 text-emerald-500" />
              <CardTitle>Withdraw Tax Simulator (Live FIFO LTCG / STCG)</CardTitle>
            </div>
            <CardDescription>
              Enter withdrawal amount or units to preview exact FIFO lots consumed, STCG/LTCG split, and estimated tax ({wdSim.isEqTax ? "Equity >=65%: >12m LTCG @ 12.5% above ₹1.25L, STCG @ 20%" : `Non-Equity: ${wdSim.ltcgMonths}m LTCG rule`})
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              variant={wdMode === "amount" ? "default" : "outline"}
              className="h-7 px-2.5 text-xs"
              onClick={() => setWdMode("amount")}
            >
              By Amount (₹)
            </Button>
            <Button
              size="sm"
              variant={wdMode === "units" ? "default" : "outline"}
              className="h-7 px-2.5 text-xs"
              onClick={() => setWdMode("units")}
            >
              By Units
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5 text-xs">
            <label className="space-y-1">
              <span className="text-[10px] text-[var(--muted-foreground)]">
                {wdMode === "amount" ? "Withdraw Amount (₹)" : "Withdraw Units"}
              </span>
              <input
                type="number"
                step="any"
                min="0"
                placeholder={wdMode === "amount" ? "e.g. 100000" : "e.g. 500"}
                value={wdInput}
                onChange={(e) => setWdInput(e.target.value)}
                className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[10px] text-[var(--muted-foreground)]">Redemption NAV (₹)</span>
              <input
                type="number"
                step="any"
                min="0"
                value={wdNav}
                onChange={(e) => setWdNav(e.target.value)}
                className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[10px] text-[var(--muted-foreground)]">Simulated Redemption Date</span>
              <DateInput value={wdDate} onChange={(v) => setWdDate(v)} />
            </label>
            {folioOptions.length > 1 && (
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">Holder / Folio</span>
                <select
                  value={wdFolio}
                  onChange={(e) => setWdFolio(e.target.value)}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 text-xs"
                >
                  <option value="ALL">All Folios (Oldest First)</option>
                  {folioOptions.map((f) => (
                    <option key={f.key} value={f.key}>
                      {f.label} ({f.units.toFixed(2)} u)
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="space-y-1">
              <span className="text-[10px] text-[var(--muted-foreground)]">Quick Fill</span>
              <div className="flex flex-wrap gap-1">
                {[
                  { label: "25%", frac: 0.25 },
                  { label: "50%", frac: 0.5 },
                  { label: "100%", frac: 1 },
                ].map((q) => (
                  <Button
                    key={q.label}
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-8 px-2 text-[11px]"
                    onClick={() => {
                      const units = wdSim.totalAvailableUnits * q.frac;
                      setWdInput(
                        wdMode === "amount"
                          ? String(Math.round(units * wdSim.navVal))
                          : units.toFixed(3),
                      );
                    }}
                  >
                    {q.label}
                  </Button>
                ))}
                {wdSim.eligibleLtcgUnits > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-8 px-2 text-[11px] border-emerald-500/40 text-emerald-500"
                    onClick={() => {
                      setWdInput(
                        wdMode === "amount"
                          ? String(Math.round(wdSim.eligibleLtcgUnits * wdSim.navVal))
                          : wdSim.eligibleLtcgUnits.toFixed(3),
                      );
                    }}
                  >
                    All LTCG
                  </Button>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--muted-foreground)]">
            <span>
              Available: <strong className={cn("font-mono-num text-[var(--foreground)]", blur)}>{wdSim.totalAvailableUnits.toFixed(3)} units</strong>{" "}
              (<span className={cn("font-mono-num", blur)}>{formatINR(wdSim.totalAvailableValue)}</span>)
            </span>
            {wdSim.eligibleLtcgUnits > 0 && (
              <span>
                &bull; LTCG Eligible as of {formatDateIN(wdDate)}: <strong className={cn("font-mono-num text-emerald-500", blur)}>{wdSim.eligibleLtcgUnits.toFixed(3)} units</strong>
              </span>
            )}
            {wdSim.exceedsAvailable && (
              <Badge variant="rose">Input exceeds available units; capped at 100% redemption</Badge>
            )}
          </div>

          {wdSim.cappedUnits > 0 && (
            <>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs">
                <div className="rounded-lg border border-[var(--border)] p-3 space-y-1">
                  <div className="text-[var(--muted-foreground)]">Redemption Summary</div>
                  <div className={cn("font-mono-num text-lg font-semibold", blur)}>{formatINR(wdSim.totalSale)}</div>
                  <div className="text-[11px] text-[var(--muted-foreground)]">
                    <span className={blur}>{wdSim.cappedUnits.toFixed(3)} units</span> &bull; Cost <span className={blur}>{formatINR(wdSim.totalCost)}</span>
                  </div>
                </div>
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 space-y-1">
                  <div className="text-amber-500 font-medium">Short-Term Capital Gain (STCG)</div>
                  <div className={cn("font-mono-num text-lg font-semibold", wdSim.stcgGain >= 0 ? "text-amber-500" : "text-rose-500", blur)}>
                    {formatINR(wdSim.stcgGain, { showSign: true })}
                  </div>
                  <div className="text-[11px] text-[var(--muted-foreground)]">
                    <span className={blur}>{wdSim.stcgUnits.toFixed(3)} units</span> &bull;{" "}
                    {wdSim.estStcgTax !== null ? (
                      <>Est. Tax (20%): <strong className={blur}>{formatINR(wdSim.estStcgTax)}</strong></>
                    ) : (
                      <span>{wdSim.hasSpecifiedDebtStcg ? "Taxed at slab rate (Sec 50AA)" : "Taxed at slab rate"}</span>
                    )}
                  </div>
                </div>
                <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3 space-y-1">
                  <div className="text-emerald-500 font-medium">Long-Term Capital Gain (LTCG)</div>
                  <div className={cn("font-mono-num text-lg font-semibold", wdSim.ltcgGain >= 0 ? "text-emerald-500" : "text-rose-500", blur)}>
                    {formatINR(wdSim.ltcgGain, { showSign: true })}
                  </div>
                  <div className="text-[11px] text-[var(--muted-foreground)]">
                    <span className={blur}>{wdSim.ltcgUnits.toFixed(3)} units</span> &bull;{" "}
                    {wdSim.isEqTax ? (
                      wdSim.ltcgGain <= 125000 ? (
                        <span className="text-emerald-500">₹0 tax (within ₹1.25L limit)</span>
                      ) : (
                        <>Est. Tax (12.5% above ₹1.25L): <strong className={blur}>{formatINR(wdSim.estLtcgTax)}</strong></>
                      )
                    ) : (
                      <>Est. Tax (12.5%): <strong className={blur}>{formatINR(wdSim.estLtcgTax)}</strong></>
                    )}
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--border)] p-3 space-y-1">
                  <div className="text-[var(--muted-foreground)]">Total Gain &amp; Est. Tax</div>
                  <div className={cn("font-mono-num text-lg font-semibold", wdSim.totalGain >= 0 ? "text-emerald-500" : "text-rose-500", blur)}>
                    {formatINR(wdSim.totalGain, { showSign: true })}
                  </div>
                  <div className="text-[11px] text-[var(--muted-foreground)]">
                    Est. CG Tax:{" "}
                    <strong className={blur}>
                      {formatINR((wdSim.estStcgTax ?? 0) + wdSim.estLtcgTax)}
                    </strong>
                    {wdSim.estStcgTax === null && wdSim.stcgGain > 0 ? " + slab STCG" : ""} &bull; Excl. cess
                  </div>
                </div>
              </div>

              {wdSim.consumedLots.length > 0 && (
                <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[var(--muted)]/50 text-[var(--muted-foreground)]">
                      <tr>
                        <th className="px-3 py-2">Purchase Date</th>
                        <th className="px-3 py-2">Folio</th>
                        <th className="px-3 py-2">Units Taken</th>
                        <th className="px-3 py-2">Invested Cost</th>
                        <th className="px-3 py-2">Withdraw Value</th>
                        <th className="px-3 py-2">Gain / (Loss)</th>
                        <th className="px-3 py-2">Tax Classification</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border)]">
                      {wdSim.consumedLots.map((cl, idx) => (
                        <tr key={`${cl.purchase_date}-${cl.folio}-${idx}`} className="hover:bg-[var(--muted)]/20">
                          <td className="px-3 py-1.5 font-mono-num">{formatDateIN(cl.purchase_date)}</td>
                          <td className="px-3 py-1.5">{cl.folio}</td>
                          <td className={cn("px-3 py-1.5 font-mono-num", blur)}>{cl.units_taken.toFixed(3)}</td>
                          <td className={cn("px-3 py-1.5 font-mono-num", blur)}>{formatINR(cl.cost_taken)}</td>
                          <td className={cn("px-3 py-1.5 font-mono-num", blur)}>{formatINR(cl.sale_value)}</td>
                          <td className={cn("px-3 py-1.5 font-mono-num font-medium", cl.gain >= 0 ? "text-emerald-500" : "text-rose-500", blur)}>
                            {formatINR(cl.gain, { showSign: true })}
                          </td>
                          <td className="px-3 py-1.5">
                            <Badge variant={cl.tax_label === "LTCG" ? "emerald" : "amber"}>{cl.tax_label}</Badge>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Open FIFO Lots</CardTitle>
          <CardDescription>
            Strict &gt;{wdSim.ltcgMonths} calendar months anniversary rule applied per lot
          </CardDescription>
        </CardHeader>
        <CardContent>
          <DataTable
            data={data?.lots ?? []}
            columns={lotCols}
            searchPlaceholder="Search folio or date..."
            exportFilename={`koshx-mf-${assetId}-lots.csv`}
          />
        </CardContent>
      </Card>
    </AppShell>
  );
}
