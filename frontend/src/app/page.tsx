"use client";

import * as React from "react";
import Link from "next/link";
import { type ColumnDef } from "@tanstack/react-table";
import { BellRing, Check, Pencil, TrendingDown, TrendingUp, X } from "lucide-react";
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
  updateHolder,
  type ActionCenterResponse,
  type DashboardSummary,
  type PanTimelineResponse,
} from "@/lib/api";
import { formatDateIN, formatINR, formatINRCompact, formatPercent } from "@/lib/format";
import { cn } from "@/lib/utils";

const TIMEFRAMES = ["1M", "6M", "1Y", "3Y", "5Y", "ALL"] as const;

export default function DashboardPage() {
  const { selectedHolderId, liquidOnly, refreshHolders } = useGlobalFilters();
  const { privacyMode } = useAppTheme();
  const [timeframe, setTimeframe] = React.useState<string>("ALL");
  const [showInvestedOverlay, setShowInvestedOverlay] = React.useState(true);
  const [data, setData] = React.useState<DashboardSummary | null>(null);
  const [panTimeline, setPanTimeline] = React.useState<PanTimelineResponse | null>(null);
  const [actionCenter, setActionCenter] = React.useState<ActionCenterResponse | null>(null);
  const [editingHolderId, setEditingHolderId] = React.useState<number | null>(null);
  const [editingHolderName, setEditingHolderName] = React.useState("");

  const load = React.useCallback(async () => {
    try {
      const [sum, panTl, ac] = await Promise.all([
        fetchDashboardSummary({ holderId: selectedHolderId, liquidOnly, timeframe }),
        fetchPanTimeline(),
        fetchActionCenter(selectedHolderId),
      ]);
      setData(sum);
      setPanTimeline(panTl);
      setActionCenter(ac);
    } catch {
      // ignore if offline
    }
  }, [selectedHolderId, liquidOnly, timeframe]);

  React.useEffect(() => {
    load();
  }, [load]);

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
      legend: { top: 0, textStyle: { fontSize: 11 } },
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
  }, [data?.timeline, showInvestedOverlay, privacyMode]);

  const allocOption = React.useMemo(() => {
    const items = data?.allocation ?? [];
    const colors: Record<string, string> = {
      Equity: "#10b981",
      Debt: "#3b82f6",
      Gold: "#f59e0b",
      Cash: "#64748b",
    };
    return {
      tooltip: { trigger: "item" as const },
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
  }, [data?.allocation]);

  const panOption = React.useMemo(() => {
    const pts = panTimeline?.series ?? [];
    const hList = panTimeline?.holders ?? [];
    const palette = ["#10b981", "#3b82f6", "#f59e0b", "#ec4899"];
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
      legend: { top: 0, textStyle: { fontSize: 11 } },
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
  }, [panTimeline, privacyMode]);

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
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-1">
            <CardDescription>{liquidOnly ? "Liquid Net Worth" : "Total Net Worth"}</CardDescription>
            <CardTitle className={cn("font-mono-num text-2xl", blur)}>
              {formatINR(k?.total_net_worth ?? 0)}
            </CardTitle>
          </CardHeader>
          <CardContent className="flex items-center justify-between text-xs text-[var(--muted-foreground)]">
            <span className={blur}>Assets: {formatINRCompact(k?.total_assets ?? 0)}</span>
            <span className={cn("text-rose-500", blur)}>Liab: {formatINRCompact(k?.total_liabilities ?? 0)}</span>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Invested vs. Current Value</CardDescription>
            <CardTitle className={cn("font-mono-num text-2xl", blur)}>
              {formatINR(k?.current_value ?? 0)}
            </CardTitle>
          </CardHeader>
          <CardContent className="flex items-center justify-between text-xs">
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
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Portfolio XIRR (Current / All-Time)</CardDescription>
            <CardTitle className="font-mono-num text-2xl text-emerald-500">
              {formatPercent(k?.current_xirr_pct)}
            </CardTitle>
          </CardHeader>
          <CardContent className="flex items-center justify-between text-xs text-[var(--muted-foreground)]">
            <span>All-Time XIRR: {formatPercent(k?.all_time_xirr_pct)}</span>
            <span className={cn("font-mono-num", blur)}>
              Abs: {formatINRCompact(k?.all_time_absolute_return ?? 0, true)}
            </span>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Emergency Fund Runway</CardDescription>
            <CardTitle className="font-mono-num text-2xl">
              {k ? `${k.emergency_fund_runway_months} mos` : "—"}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-[var(--muted-foreground)]">
            Liquid Cash (Bank + FD) + Debt MFs vs. monthly expenses
          </CardContent>
        </Card>
      </div>

      {(data?.category_breakdown ?? []).length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle>Net Worth Composition (All Accounts &amp; Assets)</CardTitle>
            <CardDescription>
              Direct breakdown across Bank Accounts, FDs, PPF, Mutual Funds, Gold, Equities, NPS, and Loans
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              {(data?.category_breakdown ?? []).map((cat) => (
                <Link
                  key={cat.key}
                  href={cat.href}
                  className="rounded-lg border border-[var(--border)] bg-[var(--muted)]/20 p-3 hover:border-emerald-500/50 transition-colors"
                >
                  <div className="flex items-center justify-between text-xs text-[var(--muted-foreground)]">
                    <span>{cat.label}</span>
                    <Badge variant={cat.is_liability ? "rose" : "outline"}>
                      {cat.is_liability ? "Liability" : `${cat.pct}%`}
                    </Badge>
                  </div>
                  <div
                    className={cn(
                      "mt-1 font-mono-num text-lg font-semibold",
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

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>Net Worth Timeline</CardTitle>
              <CardDescription>Stacked by asset class using LOCF historical valuation</CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                variant={showInvestedOverlay ? "secondary" : "outline"}
                size="sm"
                onClick={() => setShowInvestedOverlay(!showInvestedOverlay)}
              >
                Cost Overlay
              </Button>
              {TIMEFRAMES.map((tf) => (
                <Button
                  key={tf}
                  variant={timeframe === tf ? "default" : "outline"}
                  size="sm"
                  onClick={() => setTimeframe(tf)}
                >
                  {tf}
                </Button>
              ))}
            </div>
          </CardHeader>
          <CardContent>
            <EChartBox option={timelineOption} height={300} />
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
                      "font-mono-num font-medium",
                      a.delta_inr >= 0 ? "text-emerald-500" : "text-amber-500",
                      blur,
                    )}
                  >
                    {a.delta_inr >= 0 ? "Buy " : "Trim "}
                    {formatINRCompact(Math.abs(a.delta_inr))}
                  </span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>PAN-Based Net Worth Timeline</CardTitle>
          <CardDescription>
            Per-holder net worth including Market Assets, Bank Accounts, FDs, PPF, and minus Loans
          </CardDescription>
        </CardHeader>
        <CardContent>
          <EChartBox option={panOption} height={260} />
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
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <div>
            <CardTitle className="flex items-center gap-2">
              <BellRing className="h-4 w-4 text-amber-500" />
              Smart Action Center ({actionCenter?.count ?? 0})
            </CardTitle>
            <CardDescription>
              FD maturities, SGB 5Y windows, Advance Tax deadlines, DICGC ₹5L alerts &amp; upcoming LTCG lots
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          {actionCenter?.alerts.length ? (
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {actionCenter.alerts.map((al, i) => (
                <Link
                  key={`${al.category}-${i}`}
                  href={al.href}
                  className="rounded-lg border border-[var(--border)] bg-[var(--muted)]/40 p-3 text-xs hover:border-emerald-500/50 transition-colors"
                >
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <span className="font-semibold">{al.title}</span>
                    <Badge variant={al.severity}>{al.category}</Badge>
                  </div>
                  <p className="text-[var(--muted-foreground)]">{al.detail}</p>
                </Link>
              ))}
            </div>
          ) : (
            <p className="text-xs text-[var(--muted-foreground)]">No urgent tax, maturity, or nominee alerts.</p>
          )}
        </CardContent>
      </Card>
    </AppShell>
  );
}
