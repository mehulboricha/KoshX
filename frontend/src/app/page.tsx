"use client";

import * as React from "react";
import Link from "next/link";
import { type ColumnDef } from "@tanstack/react-table";
import { BellRing, Check, Pencil, RotateCcw, TrendingDown, TrendingUp, X } from "lucide-react";
import { EChartBox } from "@/components/charts/echart-box";
import { useGlobalFilters } from "@/components/filter-context";
import { AppShell } from "@/components/layout/app-shell";
import { useAppTheme } from "@/components/theme-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DataTable } from "@/components/ui/data-table";
import {
  fetchActionCenter,
  fetchDashboardSummary,
  fetchPanTimeline,
  onSwrUpdated,
  markActionCenterRead,
  markActionCenterUnread,
  updateHolder,
  type ActionCenterAlert,
  type ActionCenterResponse,
  type DashboardSummary,
  type PanTimelineResponse,
} from "@/lib/api";
import { formatDateIN, formatINR, formatINRCompact, formatPercent } from "@/lib/format";
import { calculateXirr } from "@/lib/calculators";
import { useUserPreferences } from "@/lib/user-prefs";
import { cn } from "@/lib/utils";

const TIMEFRAMES = ["1M", "6M", "1Y", "3Y", "5Y", "ALL"] as const;

export default function DashboardPage() {
  const { selectedHolderId, liquidOnly, refreshHolders } = useGlobalFilters();
  const { privacyMode } = useAppTheme();
  const { prefs, updatePrefs } = useUserPreferences();

  const timeframe = typeof prefs.dashboard_timeframe === "string" ? prefs.dashboard_timeframe : "ALL";
  const showInvestedOverlay =
    typeof prefs.dashboard_cost_overlay === "boolean" ? prefs.dashboard_cost_overlay : true;
  const dashboardLegend = React.useMemo(
    () =>
      prefs.dashboard_legend && typeof prefs.dashboard_legend === "object"
        ? (prefs.dashboard_legend as Record<string, boolean>)
        : undefined,
    [prefs.dashboard_legend],
  );
  const panTimeframe = typeof prefs.pan_timeframe === "string" ? prefs.pan_timeframe : "ALL";
  const panLegend = React.useMemo(
    () =>
      prefs.pan_legend && typeof prefs.pan_legend === "object"
        ? (prefs.pan_legend as Record<string, boolean>)
        : undefined,
    [prefs.pan_legend],
  );

  const [data, setData] = React.useState<DashboardSummary | null>(null);
  const [dashError, setDashError] = React.useState<string | null>(null);
  const [panTimeline, setPanTimeline] = React.useState<PanTimelineResponse | null>(null);
  const [actionCenter, setActionCenter] = React.useState<ActionCenterResponse | null>(null);
  const [actionTab, setActionTab] = React.useState<"unread" | "read">("unread");
  const [actionBusy, setActionBusy] = React.useState(false);
  const [editingHolderId, setEditingHolderId] = React.useState<number | null>(null);
  const [editingHolderName, setEditingHolderName] = React.useState("");

  const dashReqRef = React.useRef(0);
  const loadDashboard = React.useCallback(async () => {
    const reqId = ++dashReqRef.current;
    try {
      const [sum, ac] = await Promise.all([
        fetchDashboardSummary({ holderId: selectedHolderId, liquidOnly, timeframe }),
        fetchActionCenter(selectedHolderId),
      ]);
      if (reqId !== dashReqRef.current) return;
      setDashError(null);
      setData(sum);
      setActionCenter(ac);
    } catch (err) {
      if (reqId !== dashReqRef.current) return;
      setDashError(err instanceof Error ? err.message : "Failed to load dashboard summary");
    }
  }, [selectedHolderId, liquidOnly, timeframe]);

  const panReqRef = React.useRef(0);
  const loadPan = React.useCallback(async () => {
    const reqId = ++panReqRef.current;
    try {
      const res = await fetchPanTimeline(panTimeframe);
      if (reqId !== panReqRef.current) return;
      setPanTimeline(res);
    } catch {
      // ignore if offline
    }
  }, [panTimeframe]);

  const load = React.useCallback(async () => {
    await Promise.all([loadDashboard(), loadPan()]);
  }, [loadDashboard, loadPan]);

  React.useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  React.useEffect(() => {
    loadPan();
  }, [loadPan]);

  React.useEffect(
    () => onSwrUpdated(["/portfolio/dashboard", "/portfolio/pan-timeline", "/action-center"], () => void load()),
    [load],
  );

  const handleActionReadToggle = React.useCallback(
    async (alertsToUpdate: ActionCenterAlert[], markAs: "read" | "unread") => {
      if (!alertsToUpdate.length || actionBusy) return;
      const ids = alertsToUpdate.map((a) => a.id);
      const idSet = new Set(ids);
      setActionBusy(true);
      setActionCenter((prev) => {
        if (!prev) return prev;
        if (markAs === "read") {
          const moved = prev.alerts
            .filter((a) => idSet.has(a.id))
            .map((a) => ({ ...a, read_at: new Date().toISOString() }));
          const nextUnread = prev.alerts.filter((a) => !idSet.has(a.id));
          const nextRead = [...moved, ...prev.read_alerts.filter((a) => !idSet.has(a.id))];
          return {
            count: nextUnread.length,
            alerts: nextUnread,
            read_count: nextRead.length,
            read_alerts: nextRead,
          };
        }
        const restored = prev.read_alerts
          .filter((a) => idSet.has(a.id))
          .map(({ read_at: _omit, ...rest }) => rest);
        const nextRead = prev.read_alerts.filter((a) => !idSet.has(a.id));
        const nextUnread = [...prev.alerts.filter((a) => !idSet.has(a.id)), ...restored];
        return {
          count: nextUnread.length,
          alerts: nextUnread,
          read_count: nextRead.length,
          read_alerts: nextRead,
        };
      });
      try {
        if (markAs === "read") {
          await markActionCenterRead(ids);
        } else {
          await markActionCenterUnread(ids);
        }
        const fresh = await fetchActionCenter(selectedHolderId);
        setActionCenter(fresh);
      } catch {
        try {
          setActionCenter(await fetchActionCenter(selectedHolderId));
        } catch {
          // ignore
        }
      } finally {
        setActionBusy(false);
      }
    },
    [actionBusy, selectedHolderId],
  );

  const blur = privacyMode ? "privacy-blur" : "";
  const k = data?.kpis;

  const timelineOption = React.useMemo(() => {
    const rows = data?.timeline ?? [];
    const dates = rows.map((r) => r.date);
    const fmtVal = (v: number) => (privacyMode ? "•••••" : formatINR(v));
    const series: NonNullable<React.ComponentProps<typeof EChartBox>["option"]["series"]> = [
      {
        name: "Equity",
        type: "line",
        stack: "nw",
        areaStyle: { opacity: 0.3 },
        showSymbol: false,
        data: rows.map((r) => r.equity),
        itemStyle: { color: "#10b981" },
      },
      {
        name: "FD / PPF / Debt",
        type: "line",
        stack: "nw",
        areaStyle: { opacity: 0.3 },
        showSymbol: false,
        data: rows.map((r) => r.fd_ppf ?? r.debt),
        itemStyle: { color: "#3b82f6" },
      },
      {
        name: "Bank Cash",
        type: "line",
        stack: "nw",
        areaStyle: { opacity: 0.3 },
        showSymbol: false,
        data: rows.map((r) => r.bank_cash ?? 0),
        itemStyle: { color: "#14b8a6" },
      },
      {
        name: "Gold",
        type: "line",
        stack: "nw",
        areaStyle: { opacity: 0.3 },
        showSymbol: false,
        data: rows.map((r) => r.gold),
        itemStyle: { color: "#f59e0b" },
      },
      {
        name: "NPS",
        type: "line",
        stack: "nw",
        areaStyle: { opacity: 0.3 },
        showSymbol: false,
        data: rows.map((r) => r.nps),
        itemStyle: { color: "#8b5cf6" },
      },
      {
        name: "Total Net Worth",
        type: "line",
        showSymbol: false,
        z: 5,
        lineStyle: { width: 2.5, color: "#06b6d4" },
        itemStyle: { color: "#06b6d4" },
        data: rows.map((r) => r.net_worth),
      },
    ];
    if (showInvestedOverlay) {
      series.push({
        name: "Invested Cost",
        type: "line",
        showSymbol: false,
        z: 4,
        lineStyle: { type: "dashed", width: 2, color: "#94a3b8" },
        itemStyle: { color: "#94a3b8" },
        data: rows.map((r) => r.invested),
      });
    }
    return {
      tooltip: {
        trigger: "axis" as const,
        formatter: (params: unknown) => {
          const items = Array.isArray(params) ? params : [];
          if (!items.length) return "";
          const idx = (items[0] as { dataIndex?: number }).dataIndex ?? 0;
          const pt = rows[idx];
          if (!pt) return "";
          const gain = pt.net_worth - pt.invested;
          const gainPct = pt.invested > 0 ? ` (${gain >= 0 ? "+" : ""}${((gain / pt.invested) * 100).toFixed(1)}%)` : "";
          const lines = [
            `<div style="font-weight:600;margin-bottom:4px">${formatDateIN(pt.date)}</div>`,
            `<div><span style="color:#06b6d4">●</span> Net Worth: <b>${fmtVal(pt.net_worth)}</b></div>`,
            `<div><span style="color:#94a3b8">●</span> Invested Cost: <b>${fmtVal(pt.invested)}</b></div>`,
            `<div>Gain / Loss: <b style="color:${gain >= 0 ? "#10b981" : "#f43f5e"}">${privacyMode ? "•••••" : `${formatINR(gain, { showSign: true })}${gainPct}`}</b></div>`,
            `<hr style="margin:4px 0;opacity:0.2"/>`,
            `<div>Equity: ${fmtVal(pt.equity)} &bull; Gold: ${fmtVal(pt.gold)} &bull; NPS: ${fmtVal(pt.nps)}</div>`,
            `<div>FD/PPF/Debt: ${fmtVal(pt.fd_ppf ?? pt.debt)} &bull; Bank: ${fmtVal(pt.bank_cash ?? 0)}</div>`,
            ...(pt.liabilities && pt.liabilities > 0 ? [`<div style="color:#f43f5e">Loans: -${fmtVal(pt.liabilities)}</div>`] : []),
          ];
          return lines.join("");
        },
      },
      legend: { top: 0, textStyle: { fontSize: 11 }, ...(dashboardLegend ? { selected: dashboardLegend } : {}) },
      grid: { left: 56, right: 16, top: 36, bottom: 28 },
      xAxis: {
        type: "category" as const,
        data: dates,
        axisLabel: { fontSize: 10, formatter: (v: string) => formatDateIN(v) },
      },
      yAxis: {
        type: "value" as const,
        axisLabel: {
          fontSize: 10,
          formatter: (v: number) => (privacyMode ? "•••" : formatINRCompact(v)),
        },
      },
      series,
    };
  }, [data?.timeline, showInvestedOverlay, privacyMode, dashboardLegend]);

  const allocOption = React.useMemo(() => {
    const items = data?.allocation ?? [];
    const colors: Record<string, string> = {
      Equity: "#10b981",
      Debt: "#3b82f6",
      Gold: "#f59e0b",
      Cash: "#64748b",
    };
    return {
      tooltip: {
        trigger: "item" as const,
        formatter: (params: unknown) => {
          const p = (params ?? {}) as { name?: string; value?: number; percent?: number };
          const valStr = privacyMode ? "•••••" : formatINR(Number(p.value ?? 0));
          return `<b>${p.name ?? ""}</b><br/>${valStr} (${Number(p.percent ?? 0).toFixed(1)}%)`;
        },
      },
      series: [
        {
          name: "Current Allocation",
          type: "pie" as const,
          radius: ["52%", "78%"],
          label: { show: false },
          data: items.map((a) => ({
            name: a.bucket,
            value: a.current_value,
            itemStyle: { color: colors[a.bucket] || "#10b981" },
          })),
        },
      ],
    };
  }, [data?.allocation, privacyMode]);

  const panOption = React.useMemo(() => {
    const pts = panTimeline?.series ?? [];
    const hList = panTimeline?.holders ?? [];
    const palette = ["#10b981", "#3b82f6", "#f59e0b", "#ec4899", "#06b6d4", "#8b5cf6"];
    const fmtVal = (v: number) => (privacyMode ? "•••••" : formatINR(v));
    const series: NonNullable<React.ComponentProps<typeof EChartBox>["option"]["series"]> = hList.map((h, idx) => ({
      name: `${h.name} (${h.pan})`,
      type: "line" as const,
      showSymbol: false,
      smooth: true,
      itemStyle: { color: palette[idx % palette.length] },
      data: pts.map((p) => p.holders[String(h.id)] ?? 0),
    }));
    series.push({
      name: "Total Value",
      type: "line" as const,
      showSymbol: false,
      smooth: true,
      lineStyle: { width: 2.5, color: "#a855f7" },
      itemStyle: { color: "#a855f7" },
      data: pts.map((p) => p.consolidated),
    });
    series.push({
      name: "Invested Cost",
      type: "line" as const,
      showSymbol: false,
      smooth: true,
      lineStyle: { type: "dashed" as const, width: 2, color: "#94a3b8" },
      itemStyle: { color: "#94a3b8" },
      data: pts.map((p) => p.invested),
    });
    return {
      tooltip: {
        trigger: "axis" as const,
        formatter: (params: unknown) => {
          const items = Array.isArray(params) ? params : [];
          if (!items.length) return "";
          const idx = (items[0] as { dataIndex?: number }).dataIndex ?? 0;
          const pt = pts[idx];
          if (!pt) return "";
          const holderLines = hList.map(
            (h, i) =>
              `<div><span style="color:${palette[i % palette.length]}">●</span> ${h.name}: ${fmtVal(pt.holders[String(h.id)] ?? 0)}</div>`,
          );
          return [
            `<div style="font-weight:600;margin-bottom:4px">${formatDateIN(pt.date)}</div>`,
            `<div><span style="color:#a855f7">●</span> Total Value: <b>${fmtVal(pt.consolidated)}</b></div>`,
            `<div><span style="color:#94a3b8">●</span> Invested Cost: <b>${fmtVal(pt.invested)}</b></div>`,
            `<hr style="margin:4px 0;opacity:0.2"/>`,
            ...holderLines,
          ].join("");
        },
      },
      legend: { top: 0, textStyle: { fontSize: 11 }, ...(panLegend ? { selected: panLegend } : {}) },
      grid: { left: 56, right: 16, top: 36, bottom: 28 },
      xAxis: {
        type: "category" as const,
        data: pts.map((p) => p.date),
        axisLabel: { fontSize: 10, formatter: (v: string) => formatDateIN(v) },
      },
      yAxis: {
        type: "value" as const,
        axisLabel: { fontSize: 10, formatter: (v: number) => (privacyMode ? "•••" : formatINRCompact(v)) },
      },
      series,
    };
  }, [panTimeline, privacyMode, panLegend]);

  const panSelectionStats = React.useMemo(() => {
    const pts = panTimeline?.series ?? [];
    const hList = panTimeline?.holders ?? [];
    if (!pts.length || !hList.length) return null;

    const activeHolders = hList.filter((h) => !panLegend || panLegend[`${h.name} (${h.pan})`] !== false);
    if (!activeHolders.length) {
      return {
        selectedCount: 0,
        totalCount: hList.length,
        endNw: 0,
        changeNw: 0,
        changePct: null as number | null,
        windowXirrPct: null as number | null,
      };
    }

    const first = pts[0];
    const last = pts[pts.length - 1];
    let startNw = 0;
    let endNw = 0;
    let startMkt = 0;
    let endMkt = 0;
    const flows: Array<{ date: string; amount: number }> = [];

    for (const h of activeHolders) {
      const key = String(h.id);
      startNw += first.holders[key] ?? 0;
      endNw += last.holders[key] ?? 0;
      startMkt += first.holders_mkt?.[key] ?? 0;
      endMkt += last.holders_mkt?.[key] ?? 0;
      const hFlows = panTimeline?.holder_cash_flows?.[key] ?? [];
      for (const cf of hFlows) {
        if (panTimeframe === "ALL") {
          if (cf.date <= last.date) flows.push(cf);
        } else if (cf.date > first.date && cf.date <= last.date) {
          flows.push(cf);
        }
      }
    }

    if (panTimeframe !== "ALL" && startMkt > 0) {
      flows.unshift({ date: first.date, amount: -startMkt });
    }
    if (endMkt > 0) {
      flows.push({ date: last.date, amount: endMkt });
    }

    const changeNw = endNw - startNw;
    const changePct = startNw > 0 ? (changeNw / startNw) * 100 : null;
    const windowXirrPct = calculateXirr(flows);

    return {
      selectedCount: activeHolders.length,
      totalCount: hList.length,
      endNw,
      changeNw,
      changePct,
      windowXirrPct,
    };
  }, [panTimeline, panLegend, panTimeframe]);

  type FamilyRow = DashboardSummary["family_summary"][number];
  const familyCols = React.useMemo<ColumnDef<FamilyRow, unknown>[]>(
    () => [
      {
        accessorKey: "name",
        header: "Holder / PAN",
        cell: ({ row }) => {
          const isEditing = editingHolderId === row.original.holder_id;
          const saveName = async () => {
            const trimmed = editingHolderName.trim();
            if (!trimmed) return;
            await updateHolder(row.original.holder_id, { name: trimmed });
            setEditingHolderId(null);
            await Promise.all([refreshHolders(), load()]);
          };
          return isEditing ? (
            <div className="flex items-center gap-1">
              <input
                value={editingHolderName}
                onChange={(e) => setEditingHolderName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") saveName();
                  if (e.key === "Escape") setEditingHolderId(null);
                }}
                autoFocus
                className="h-7 w-40 rounded border border-[var(--border)] bg-[var(--background)] px-2 text-xs"
              />
              <button
                type="button"
                onClick={saveName}
                className="p-1 text-emerald-500 hover:bg-[var(--muted)] rounded cursor-pointer"
                aria-label="Save holder name"
              >
                <Check className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setEditingHolderId(null)}
                className="p-1 text-[var(--muted-foreground)] hover:bg-[var(--muted)] rounded cursor-pointer"
                aria-label="Cancel holder rename"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-1.5 group">
              <div>
                <div className="font-medium">{row.original.name}</div>
                <div className="font-mono-num text-[10px] text-[var(--muted-foreground)]">{row.original.pan}</div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditingHolderId(row.original.holder_id);
                  setEditingHolderName(row.original.name);
                }}
                className="opacity-60 group-hover:opacity-100 p-1 rounded hover:bg-[var(--muted)] text-[var(--muted-foreground)] cursor-pointer"
                title="Edit holder display name"
                aria-label={`Rename ${row.original.name}`}
              >
                <Pencil className="h-3 w-3" />
              </button>
            </div>
          );
        },
      },
      {
        accessorKey: "invested",
        header: "Invested",
        cell: ({ getValue }) => <span className={cn("font-mono-num", blur)}>{formatINR(Number(getValue()))}</span>,
      },
      {
        accessorKey: "unrealized_gain",
        header: "Unrealized Gain",
        cell: ({ getValue }) => {
          const val = Number(getValue());
          return (
            <span className={cn("font-mono-num", val >= 0 ? "text-emerald-500" : "text-rose-500", blur)}>
              {formatINR(val, { showSign: true })}
            </span>
          );
        },
      },
      {
        accessorKey: "current_value",
        header: "Total Assets",
        cell: ({ getValue }) => (
          <span className={cn("font-mono-num", blur)}>{formatINR(Number(getValue()))}</span>
        ),
      },
      {
        accessorKey: "bank_balance",
        header: "Bank Cash",
        cell: ({ getValue }) => (
          <span className={cn("font-mono-num text-teal-500", blur)}>{formatINR(Number(getValue() ?? 0))}</span>
        ),
      },
      {
        accessorKey: "liabilities",
        header: "Loans",
        cell: ({ getValue }) => {
          const v = Number(getValue() ?? 0);
          return (
            <span className={cn("font-mono-num", v > 0 ? "text-rose-500" : "text-[var(--muted-foreground)]", blur)}>
              {v > 0 ? `-${formatINR(v)}` : "₹0"}
            </span>
          );
        },
      },
      {
        accessorKey: "net_worth",
        header: "Net Worth",
        cell: ({ getValue }) => (
          <span className={cn("font-mono-num font-semibold", blur)}>{formatINR(Number(getValue()))}</span>
        ),
      },
      {
        accessorKey: "current_xirr_pct",
        header: "Cur. XIRR",
        cell: ({ getValue }) => {
          const v = getValue() as number | null;
          return (
            <span className={cn("font-mono-num", (v ?? 0) >= 0 ? "text-emerald-500" : "text-rose-500")}>
              {formatPercent(v)}
            </span>
          );
        },
      },
      {
        accessorKey: "equity_pct",
        header: "Eq / Debt / Gold %",
        cell: ({ row }) => (
          <span className="font-mono-num text-[var(--muted-foreground)]">
            {row.original.equity_pct}% / {row.original.debt_pct}% / {row.original.gold_pct}%
          </span>
        ),
      },
      {
        accessorKey: "all_time_return",
        header: "All-Time Return",
        cell: ({ getValue }) => {
          const val = Number(getValue());
          return (
            <span className={cn("font-mono-num", val >= 0 ? "text-emerald-500" : "text-rose-500", blur)}>
              {formatINR(val, { showSign: true })}
            </span>
          );
        },
      },
      {
        accessorKey: "all_time_xirr_pct",
        header: "All-Time XIRR",
        cell: ({ getValue }) => (
          <span className="font-mono-num">{formatPercent(getValue() as number | null)}</span>
        ),
      },
    ],
    [blur, editingHolderId, editingHolderName, load, refreshHolders],
  );

  return (
    <AppShell onDataMutated={load}>
      {dashError && !data && (
        <Card className="border-rose-500/40 bg-rose-500/10">
          <CardContent className="flex flex-wrap items-center justify-between gap-2 p-4 text-xs text-rose-400">
            <span>{dashError}</span>
            <Button size="sm" variant="outline" onClick={() => void load()}>
              <RotateCcw className="h-3.5 w-3.5" />
              Retry
            </Button>
          </CardContent>
        </Card>
      )}
      <div className="grid grid-cols-2 gap-2.5 sm:gap-4 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-1">
            <CardDescription>{liquidOnly ? "Liquid Net Worth" : "Total Net Worth"}</CardDescription>
            <CardTitle className={cn("font-mono-num text-lg sm:text-2xl truncate", blur)}>
              {formatINR(k?.total_net_worth ?? 0)}
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-wrap items-center justify-between gap-1 text-[11px] sm:text-xs text-[var(--muted-foreground)]">
            <span className={blur}>Assets: {formatINRCompact(k?.total_assets ?? 0)}</span>
            <span className={cn("text-rose-500", blur)}>Liab: {formatINRCompact(k?.total_liabilities ?? 0)}</span>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Invested vs. Current</CardDescription>
            <CardTitle className={cn("font-mono-num text-lg sm:text-2xl truncate", blur)}>
              {formatINR(k?.current_value ?? 0)}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-1.5 text-[11px] sm:text-xs">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className={cn("text-[var(--muted-foreground)] font-mono-num", blur)}>
                Cost: {formatINRCompact(k?.invested_value ?? 0)}
              </span>
              <span
                className={cn(
                  "font-mono-num inline-flex items-center gap-1",
                  (k?.unrealized_gain ?? 0) >= 0 ? "text-emerald-500" : "text-rose-500",
                  blur,
                )}
              >
                {(k?.unrealized_gain ?? 0) >= 0 ? (
                  <TrendingUp className="h-3.5 w-3.5" />
                ) : (
                  <TrendingDown className="h-3.5 w-3.5" />
                )}
                {formatINRCompact(k?.unrealized_gain ?? 0, true)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-1 border-t border-[var(--border)]/60 pt-1 text-[var(--muted-foreground)]">
              <span className="shrink-0">1D Change</span>
              <span
                className={cn(
                  "font-mono-num font-medium truncate",
                  (k?.current_value_1d_change ?? 0) > 0
                    ? "text-emerald-500"
                    : (k?.current_value_1d_change ?? 0) < 0
                      ? "text-rose-500"
                      : "text-[var(--muted-foreground)]",
                  blur,
                )}
              >
                {formatINRCompact(k?.current_value_1d_change ?? 0, true)}
                {k?.current_value_1d_change_pct != null ? ` (${formatPercent(k.current_value_1d_change_pct)})` : ""}
              </span>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Portfolio XIRR (Current)</CardDescription>
            <CardTitle className="font-mono-num text-lg sm:text-2xl text-emerald-500">
              {formatPercent(k?.current_xirr_pct)}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-1.5 text-[11px] sm:text-xs text-[var(--muted-foreground)]">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span>All-Time XIRR</span>
              <span className="font-mono-num font-medium text-[var(--foreground)]">
                {formatPercent(k?.all_time_xirr_pct)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-1 border-t border-[var(--border)]/60 pt-1">
              <span>All-Time Abs Return</span>
              <span className={cn("font-mono-num font-medium", blur)}>
                {formatINRCompact(k?.all_time_absolute_return ?? 0, true)}
              </span>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Emergency Runway</CardDescription>
            <CardTitle className="font-mono-num text-lg sm:text-2xl">
              {k ? `${k.emergency_fund_runway_months} mos` : "—"}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-1 text-[11px] sm:text-xs text-[var(--muted-foreground)]">
            <div className={cn("truncate", blur)}>
              Liquid: {formatINRCompact(k?.liquid_cushion ?? 0)}
            </div>
            <div className={cn("truncate border-t border-[var(--border)]/60 pt-1", blur)}>
              Burn: {formatINRCompact(k?.effective_monthly_burn ?? 0)}/mo
              {(k?.monthly_loan_emi ?? 0) > 0 || (k?.monthly_insurance_burn ?? 0) > 0
                ? " (incl. EMI + Ins)"
                : ""}
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle>Net Worth Timeline</CardTitle>
              <CardDescription>Stacked by asset class using LOCF historical valuation</CardDescription>
              {data?.timeline_stats && (data.timeline?.length ?? 0) >= 2 && (
                <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                  <Badge variant="outline" className={cn("font-mono", blur)}>
                    {timeframe} Change:{" "}
                    <span
                      className={
                        data.timeline_stats.net_worth_change >= 0 ? "text-emerald-500 ml-1" : "text-rose-500 ml-1"
                      }
                    >
                      {formatINRCompact(data.timeline_stats.net_worth_change)}
                      {data.timeline_stats.net_worth_change_pct !== null
                        ? ` (${data.timeline_stats.net_worth_change_pct >= 0 ? "+" : ""}${data.timeline_stats.net_worth_change_pct.toFixed(2)}%)`
                        : ""}
                    </span>
                  </Badge>
                  <Badge
                    variant={
                      data.timeline_stats.window_xirr_pct !== null && data.timeline_stats.window_xirr_pct >= 0
                        ? "emerald"
                        : data.timeline_stats.window_xirr_pct !== null
                          ? "rose"
                          : "outline"
                    }
                  >
                    {timeframe} XIRR:{" "}
                    {data.timeline_stats.window_xirr_pct !== null
                      ? formatPercent(data.timeline_stats.window_xirr_pct)
                      : "N/A"}
                  </Badge>
                </div>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                variant={showInvestedOverlay ? "secondary" : "outline"}
                size="sm"
                onClick={() => updatePrefs({ dashboard_cost_overlay: !showInvestedOverlay })}
              >
                Cost Overlay
              </Button>
              {TIMEFRAMES.map((tf) => (
                <Button
                  key={tf}
                  variant={timeframe === tf ? "default" : "outline"}
                  size="sm"
                  onClick={() => updatePrefs({ dashboard_timeframe: tf })}
                >
                  {tf}
                </Button>
              ))}
            </div>
          </CardHeader>
          <CardContent>
            <EChartBox
              option={timelineOption}
              height={300}
              onLegendSelectChanged={(selected) => updatePrefs({ dashboard_legend: selected })}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Asset Allocation &amp; Rebalancing</CardTitle>
            <CardDescription>Current vs. Target split (Cash = Bank + FD) &amp; exact ₹ actions</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <EChartBox option={allocOption} height={170} />
            <div className="space-y-2 text-xs">
              {(data?.allocation ?? []).map((a) => (
                <div key={a.bucket} className="flex items-center justify-between border-b border-[var(--border)] pb-1.5">
                  <div>
                    <span className="font-medium">{a.bucket}</span>
                    <span className="ml-2 font-mono-num text-[var(--muted-foreground)]">
                      {a.current_pct.toFixed(1)}% / {a.target_pct.toFixed(0)}%
                    </span>
                  </div>
                  <span
                    className={cn(
                      "font-mono-num font-medium text-right",
                      a.delta_inr >= 0 ? "text-emerald-500" : "text-amber-500",
                      blur,
                    )}
                  >
                    {a.delta_inr >= 0 ? "Buy " : "Trim "}
                    {formatINRCompact(Math.abs(a.delta_inr))}
                    {(a.sip_routing_pct ?? 0) > 0 && (
                      <span className="ml-1.5 text-[10px] text-emerald-400">
                        ({a.sip_routing_pct}% SIP)
                      </span>
                    )}
                  </span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>

      {(data?.fi_readiness ||
        (data?.risk_audit?.amc_concentration?.length ?? 0) > 0 ||
        (data?.risk_audit?.regular_plan_funds?.length ?? 0) > 0) && (
        <div className="grid gap-4 lg:grid-cols-2">
          {data?.fi_readiness && (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle>Financial Independence (FI) Readiness</CardTitle>
                <CardDescription>
                  Based on {data.fi_readiness.swr_pct}% Safe Withdrawal Rate &amp; effective annual burn (incl. EMIs &amp; insurance)
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-2.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-[var(--muted-foreground)]">FI Target Corpus</span>
                  <span className={cn("font-mono-num font-semibold", blur)}>
                    {formatINRCompact(data.fi_readiness.fi_target_corpus)}
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--muted)]">
                  <div
                    className="h-full bg-emerald-500 transition-all"
                    style={{ width: `${Math.min(100, data.fi_readiness.fi_progress_pct)}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] text-[var(--muted-foreground)]">
                  <span>Progress: <strong className="text-emerald-500 font-mono-num">{data.fi_readiness.fi_progress_pct}%</strong></span>
                  <span className={blur}>Annual Burn: {formatINRCompact(data.fi_readiness.annual_burn)}/yr</span>
                </div>
              </CardContent>
            </Card>
          )}
          {data?.risk_audit && (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle>Portfolio Concentration &amp; Fee Audit</CardTitle>
                <CardDescription>AMC exposure (&ge;25%) and Regular-plan TER drag</CardDescription>
              </CardHeader>
              <CardContent className="space-y-2 text-xs">
                {(data.risk_audit.amc_concentration?.length ?? 0) === 0 &&
                (data.risk_audit.regular_plan_funds?.length ?? 0) === 0 ? (
                  <p className="text-emerald-500">No AMC over-concentration or Regular-plan fee drag detected.</p>
                ) : (
                  <>
                    {data.risk_audit.amc_concentration.map((a) => (
                      <div key={a.amc} className="flex items-center justify-between border-b border-[var(--border)]/60 pb-1">
                        <span>AMC Concentration: <strong>{a.amc}</strong></span>
                        <Badge variant="amber">{a.share_pct}%</Badge>
                      </div>
                    ))}
                    {data.risk_audit.regular_plan_funds.length > 0 && (
                      <div className="flex items-center justify-between pt-1">
                        <span className="text-amber-400">
                          {data.risk_audit.regular_plan_funds.length} Regular MF plan(s) held
                        </span>
                        <span className={cn("font-mono-num font-semibold text-rose-400", blur)}>
                          ~{formatINR(data.risk_audit.regular_plan_annual_drag_inr)}/yr drag
                        </span>
                      </div>
                    )}
                  </>
                )}
              </CardContent>
            </Card>
          )}
        </div>
      )}

      {(data?.category_breakdown ?? []).filter((c) => Math.abs(c.value) > 0).length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle>Net Worth Composition (Active Accounts &amp; Assets)</CardTitle>
            <CardDescription>
              Direct breakdown across non-zero Bank Accounts, FDs, PPF, Mutual Funds, Gold, Equities, NPS, and Loans
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 gap-2 sm:gap-2.5 lg:grid-cols-4">
              {(data?.category_breakdown ?? [])
                .filter((cat) => Math.abs(cat.value) > 0)
                .map((cat) => (
                <Link
                  key={cat.key}
                  href={cat.href}
                  className="rounded-lg border border-[var(--border)] bg-[var(--muted)]/20 p-2.5 sm:p-3 hover:border-emerald-500/50 transition-colors"
                >
                  <div className="flex items-center justify-between gap-1 text-[11px] sm:text-xs text-[var(--muted-foreground)]">
                    <span className="truncate">{cat.label}</span>
                    <Badge variant={cat.is_liability ? "rose" : "outline"} className="shrink-0">
                      {cat.is_liability ? "Liability" : `${cat.pct}%`}
                    </Badge>
                  </div>
                  <div
                    className={cn(
                      "mt-1 font-mono-num text-sm sm:text-lg font-semibold truncate",
                      cat.is_liability && cat.value > 0 ? "text-rose-500" : "",
                      blur,
                    )}
                  >
                    {cat.is_liability && cat.value > 0 ? `-${formatINR(cat.value)}` : formatINR(cat.value)}
                  </div>
                </Link>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle>PAN-Based Net Worth Timeline</CardTitle>
            <CardDescription>
              Per-holder net worth including Market Assets, Bank Accounts, FDs, PPF, NPS, and minus Loans
            </CardDescription>
            {panSelectionStats && panSelectionStats.selectedCount > 0 && (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                <Badge variant="outline" className={cn("font-mono", blur)}>
                  Selected ({panSelectionStats.selectedCount}/{panSelectionStats.totalCount} PAN):{" "}
                  <span className="ml-1 font-semibold text-[var(--foreground)]">
                    {formatINRCompact(panSelectionStats.endNw)}
                  </span>
                </Badge>
                <Badge variant="outline" className={cn("font-mono", blur)}>
                  {panTimeframe} Change:{" "}
                  <span
                    className={
                      panSelectionStats.changeNw >= 0 ? "text-emerald-500 ml-1" : "text-rose-500 ml-1"
                    }
                  >
                    {formatINRCompact(panSelectionStats.changeNw)}
                    {panSelectionStats.changePct !== null
                      ? ` (${panSelectionStats.changePct >= 0 ? "+" : ""}${panSelectionStats.changePct.toFixed(2)}%)`
                      : ""}
                  </span>
                </Badge>
                <Badge
                  variant={
                    panSelectionStats.windowXirrPct !== null && panSelectionStats.windowXirrPct >= 0
                      ? "emerald"
                      : panSelectionStats.windowXirrPct !== null
                        ? "rose"
                        : "outline"
                  }
                >
                  {panTimeframe} Combined XIRR:{" "}
                  {panSelectionStats.windowXirrPct !== null
                    ? formatPercent(panSelectionStats.windowXirrPct)
                    : "N/A"}
                </Badge>
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {TIMEFRAMES.map((tf) => (
              <Button
                key={tf}
                variant={panTimeframe === tf ? "default" : "outline"}
                size="sm"
                onClick={() => updatePrefs({ pan_timeframe: tf })}
              >
                {tf}
              </Button>
            ))}
          </div>
        </CardHeader>
        <CardContent>
          <EChartBox
            option={panOption}
            height={260}
            onLegendSelectChanged={(selected) => updatePrefs({ pan_legend: selected })}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Family Portfolio Summary (By PAN Holder)</CardTitle>
          <CardDescription>Invested amount, unrealized gains, asset mix, and XIRR</CardDescription>
        </CardHeader>
        <CardContent>
          <DataTable
            data={data?.family_summary ?? []}
            columns={familyCols}
            searchPlaceholder="Search family member or PAN..."
            exportFilename="koshx-family-summary.csv"
            stickyFirstColumn
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2">
              <BellRing className="h-4 w-4 text-amber-500" />
              Top Urgent Decisions ({actionCenter?.count ?? 0})
            </CardTitle>
            <CardDescription>
              Highest-priority renewals, maturities, tax deadlines &amp; vehicle reminders
            </CardDescription>
          </div>
          <Link
            href="/alerts"
            className="inline-flex h-8 shrink-0 items-center rounded-lg border border-[var(--border)] px-3 text-xs font-medium hover:bg-[var(--muted)] transition-colors"
          >
            Open Alerts Center →
          </Link>
        </CardHeader>
        <CardContent>
          {(actionCenter?.alerts ?? []).length === 0 ? (
            <p className="text-xs text-[var(--muted-foreground)]">No unread alerts — all renewals, taxes, and maturities look good.</p>
          ) : (
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {(actionCenter?.alerts ?? []).slice(0, 3).map((al) => (
                <div
                  key={al.id}
                  className="flex flex-col justify-between rounded-lg border border-[var(--border)] bg-[var(--muted)]/40 p-3 text-xs hover:border-emerald-500/50 transition-colors"
                >
                  <Link href={al.href} className="block flex-1">
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <span className="font-semibold">{al.title}</span>
                      <Badge variant={al.severity}>{al.category}</Badge>
                    </div>
                    <p className="text-[var(--muted-foreground)]">{al.detail}</p>
                  </Link>
                  <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-[var(--border)]/60 pt-2">
                    <Link href={al.href} className="text-[11px] font-medium text-emerald-500 hover:underline">
                      Open →
                    </Link>
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => handleActionReadToggle([al], "read")}
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--card)] px-2 py-1 text-[11px] font-medium text-[var(--foreground)] hover:border-emerald-500/60 hover:text-emerald-500 disabled:opacity-50 transition-colors"
                    >
                      <Check className="h-3 w-3" />
                      Mark read
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </AppShell>
  );
}
