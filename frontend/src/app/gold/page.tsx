"use client";

import * as React from "react";
import { type ColumnDef } from "@tanstack/react-table";
import { Pencil, Plus, RefreshCw, Trash2, Upload } from "lucide-react";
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
import {
  createAsset,
  createTransaction,
  deleteTransaction,
  fetchAssets,
  fetchGoldSummary,
  triggerSyncAll,
  updateAsset,
  updateTransaction,
  uploadIbjaCsv,
  type GoldSummary,
  type JobStatusResponse,
} from "@/lib/api";
import { formatDateIN, formatINR, formatINRCompact, formatPercent, getTodayIST } from "@/lib/format";
import { useUserPreferences } from "@/lib/user-prefs";
import { cn } from "@/lib/utils";

const GOLD_TIMEFRAMES = ["1M", "3M", "6M", "1Y", "3Y", "5Y", "ALL"] as const;

function addYearsISO(iso: string, years: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m) return "";
  const y = Number(m[1]) + years;
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  // Clamp Feb 29 -> Feb 28 in non-leap years
  if (dt.getUTCMonth() !== mo - 1) {
    return `${y}-02-28`;
  }
  return `${String(y).padStart(4, "0")}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function computeSgbPreview(params: {
  grams: number;
  buyPrice: number;
  issuePrice: number;
  couponPct: number;
  issueDate: string;
}) {
  const grams = Number.isFinite(params.grams) && params.grams > 0 ? params.grams : 0;
  const buy = Number.isFinite(params.buyPrice) && params.buyPrice > 0 ? params.buyPrice : 0;
  const issue = Number.isFinite(params.issuePrice) && params.issuePrice > 0 ? params.issuePrice : buy;
  const rate = Number.isFinite(params.couponPct) && params.couponPct >= 0 ? params.couponPct : 2.5;
  const totalPaid = grams * buy;
  const actualValue = grams * issue;
  const annualInterest = actualValue * (rate / 100);
  return {
    totalPaid,
    actualValue,
    annualInterest,
    exit5y: addYearsISO(params.issueDate, 5),
    maturity8y: addYearsISO(params.issueDate, 8),
  };
}

interface EditGoldTarget {
  asset_id: number;
  tx_id: number;
  holder_id: number;
  asset_class: "SGB" | "PHYSICAL_GOLD" | "GOLD_ETF";
  symbol: string;
  name: string;
  date: string;
  issue_date: string;
  issue_price: string;
  coupon_rate: string;
  first_interest: string;
  interest_freq: string;
  units: string;
  price: string;
  charges: string;
  purity_karat: number;
  locker_location: string;
}

export default function GoldPage() {
  const { holders, selectedHolderId } = useGlobalFilters();
  const { privacyMode } = useAppTheme();
  const { prefs, updatePrefs } = useUserPreferences();
  const goldTimeframe = typeof prefs.gold_timeframe === "string" ? prefs.gold_timeframe : "ALL";
  const goldChartMode: "IBJA" | "PORTFOLIO" = prefs.gold_chart_mode === "PORTFOLIO" ? "PORTFOLIO" : "IBJA";
  const [data, setData] = React.useState<GoldSummary | null>(null);
  const [csvMsg, setCsvMsg] = React.useState<string | null>(null);
  const [formErr, setFormErr] = React.useState<string | null>(null);
  const [showAdd, setShowAdd] = React.useState(false);
  const [syncing, setSyncing] = React.useState(false);
  const [syncJob, setSyncJob] = React.useState<JobStatusResponse | null>(null);
  const [editing, setEditing] = React.useState<EditGoldTarget | null>(null);
  const todayIso = React.useMemo(() => getTodayIST(), []);
  const [goldForm, setGoldForm] = React.useState({
    holder_id: "" as string | number,
    asset_class: "GOLD_ETF" as "SGB" | "PHYSICAL_GOLD" | "GOLD_ETF",
    symbol: "",
    name: "",
    date: todayIso,
    issue_date: todayIso,
    issue_price: "",
    online_discount: true,
    coupon_rate: "2.50",
    first_interest: "0",
    folio_or_ref: "",
    grams_or_units: "",
    price: "",
    charges: "0",
    purity_karat: 22,
    locker_location: "Home Locker",
    interest_freq: "SEMI_ANNUAL",
  });
  const fileRef = React.useRef<HTMLInputElement | null>(null);

  React.useEffect(() => {
    setGoldForm((prev) => ({ ...prev, holder_id: selectedHolderId ?? "" }));
  }, [selectedHolderId]);

  const load = React.useCallback(async () => {
    try {
      setData(await fetchGoldSummary(selectedHolderId, goldTimeframe));
    } catch {
      // ignore
    }
  }, [selectedHolderId, goldTimeframe]);

  React.useEffect(() => {
    load();
  }, [load]);

  const runTargetedSync = React.useCallback(
    async (sources: string[]) => {
      setSyncing(true);
      setSyncJob(null);
      try {
        await triggerSyncAll((job) => setSyncJob(job), sources);
        await load();
      } catch (err) {
        setCsvMsg(err instanceof Error ? err.message : "Price sync failed");
      } finally {
        setSyncing(false);
      }
    },
    [load],
  );

  const handleIbjaUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const res = await uploadIbjaCsv(file);
      setCsvMsg(`Imported ${res.imported_points} IBJA 999 historical points across ${res.assets_updated} assets.`);
      await load();
    } catch (err) {
      setCsvMsg(err instanceof Error ? err.message : "CSV upload failed");
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const handleDeleteTx = React.useCallback(
    async (txId?: number) => {
      if (!txId) return;
      await deleteTransaction(txId);
      await load();
    },
    [load],
  );

  const blur = privacyMode ? "privacy-blur" : "";

  type SgbRow = GoldSummary["sgb_tranches"][number];
  const sgbCols = React.useMemo<ColumnDef<SgbRow, unknown>[]>(
    () => [
      {
        accessorKey: "name",
        header: "Tranche / Holder",
        cell: ({ row }) => (
          <div>
            <div className="font-medium">{row.original.name}</div>
            <div className="text-[10px] text-[var(--muted-foreground)]">
              {row.original.holder_name} &bull; {row.original.symbol} &bull; {row.original.interest_freq}
            </div>
          </div>
        ),
      },
      {
        accessorKey: "purchase_date",
        header: "Invest / Issue",
        cell: ({ row }) => (
          <div className="text-xs font-mono-num">
            <div>{formatDateIN(row.original.purchase_date)}</div>
            {row.original.issue_date !== row.original.purchase_date && (
              <div className="text-[10px] text-[var(--muted-foreground)]">
                Iss: {formatDateIN(row.original.issue_date)}
              </div>
            )}
          </div>
        ),
      },
      { accessorKey: "grams", header: "Grams", cell: ({ getValue }) => <span className={cn("font-mono-num", blur)}>{Number(getValue()).toFixed(2)} g</span> },
      {
        accessorKey: "purchase_price",
        header: "Unit / Face ₹",
        cell: ({ row }) => (
          <div className="font-mono-num text-xs">
            <div>₹{row.original.purchase_price.toLocaleString("en-IN")}</div>
            <div className="text-[10px] text-[var(--muted-foreground)]">
              Face: ₹{row.original.issue_price.toLocaleString("en-IN")}
            </div>
          </div>
        ),
      },
      {
        accessorKey: "invested_amount",
        header: "Total / Actual ₹",
        cell: ({ row }) => {
          const actualVal = row.original.issue_value ?? row.original.grams * row.original.issue_price;
          return (
            <div className={cn("font-mono-num text-xs", blur)}>
              <div>{formatINR(row.original.invested_amount)}</div>
              <div className="text-[10px] text-[var(--muted-foreground)]">Face: {formatINR(actualVal)}</div>
            </div>
          );
        },
      },
      { accessorKey: "current_value", header: "IBJA Value", cell: ({ getValue }) => <span className={cn("font-mono-num font-semibold", blur)}>{formatINR(Number(getValue()))}</span> },
      {
        accessorKey: "annual_interest",
        header: "ARR / Annual Int.",
        cell: ({ row }) => {
          const arrPct = row.original.coupon_rate_pct ?? 2.5;
          const annual = row.original.annual_interest ?? row.original.grams * row.original.issue_price * (arrPct / 100);
          return (
            <div className={cn("font-mono-num text-xs", blur)}>
              <div>{formatINR(annual)}</div>
              <div className="text-[10px] text-[var(--muted-foreground)]">{arrPct.toFixed(2)}% p.a.</div>
            </div>
          );
        },
      },
      {
        accessorKey: "interest_received",
        header: "Interest Till Date",
        cell: ({ row }) => (
          <div className={cn("font-mono-num text-emerald-500 text-xs", blur)}>
            <div>{formatINR(row.original.interest_received)}</div>
            {(row.original.first_interest ?? 0) > 0 && (
              <div className="text-[10px] text-[var(--muted-foreground)]">
                incl. {formatINR(row.original.first_interest ?? 0)} 1st
              </div>
            )}
          </div>
        ),
      },
      { accessorKey: "true_xirr_pct", header: "True SGB XIRR", cell: ({ getValue }) => <span className="font-mono-num text-emerald-500 font-semibold">{formatPercent(getValue() as number | null)}</span> },
      {
        accessorKey: "premature_redemption_start",
        header: "5Y / 8Y Maturity",
        cell: ({ row }) => (
          <div className="text-[10px]">
            <Badge variant={row.original.is_premature_eligible ? "emerald" : "outline"}>
              5Y: {formatDateIN(row.original.premature_redemption_start)}
            </Badge>
            <div className="mt-0.5 text-[var(--muted-foreground)]">Mat: {formatDateIN(row.original.maturity_date)}</div>
          </div>
        ),
      },
      {
        id: "actions",
        header: "Actions",
        cell: ({ row }) => (
          <div className="flex gap-1">
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Edit ${row.original.name}`}
              onClick={() =>
                setEditing({
                  asset_id: row.original.asset_id,
                  tx_id: row.original.tx_id,
                  holder_id: row.original.holder_id ?? holders[0]?.id ?? 0,
                  asset_class: "SGB",
                  symbol: row.original.symbol,
                  name: row.original.name,
                  date: row.original.purchase_date,
                  issue_date: row.original.issue_date,
                  issue_price: String(row.original.issue_price),
                  coupon_rate: String(row.original.coupon_rate_pct ?? 2.5),
                  first_interest: String(row.original.first_interest ?? 0),
                  interest_freq: row.original.interest_freq,
                  units: String(row.original.grams),
                  price: String(row.original.purchase_price),
                  charges: "0",
                  purity_karat: 24,
                  locker_location: row.original.folio || "Demat",
                })
              }
            >
              <Pencil className="h-3.5 w-3.5" />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Delete ${row.original.name}`}
              onClick={() => handleDeleteTx(row.original.tx_id)}
            >
              <Trash2 className="h-3.5 w-3.5 text-rose-500" />
            </Button>
          </div>
        ),
      },
    ],
    [blur, handleDeleteTx, holders],
  );

  type PhysRow = GoldSummary["physical_gold"][number];
  const physCols = React.useMemo<ColumnDef<PhysRow, unknown>[]>(
    () => [
      { accessorKey: "name", header: "Item" },
      { accessorKey: "holder_name", header: "Holder" },
      { accessorKey: "purity", header: "Purity" },
      { accessorKey: "grams", header: "Weight (24K Eq.)", cell: ({ row }) => <span className={cn("font-mono-num", blur)}>{row.original.grams}g ({row.original.equivalent_24k_grams}g)</span> },
      { accessorKey: "making_charges", header: "Making Charges", cell: ({ getValue }) => <span className={cn("font-mono-num", blur)}>{formatINR(Number(getValue()))}</span> },
      { accessorKey: "melt_value", header: "Melt Value", cell: ({ getValue }) => <span className={cn("font-mono-num font-semibold", blur)}>{formatINR(Number(getValue()))}</span> },
      {
        accessorKey: "net_gain",
        header: "Net Gain (After Making)",
        cell: ({ getValue }) => {
          const v = Number(getValue());
          return <span className={cn("font-mono-num", v >= 0 ? "text-emerald-500" : "text-rose-500", blur)}>{formatINR(v, { showSign: true })}</span>;
        },
      },
      { accessorKey: "xirr_pct", header: "XIRR", cell: ({ getValue }) => <span className="font-mono-num text-emerald-500">{formatPercent((getValue() as number | null | undefined) ?? null)}</span> },
      { accessorKey: "locker_location", header: "Storage / Locker" },
      {
        id: "actions",
        header: "Actions",
        cell: ({ row }) => (
          <div className="flex gap-1">
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Edit ${row.original.name}`}
              onClick={() =>
                setEditing({
                  asset_id: row.original.asset_id,
                  tx_id: row.original.tx_id,
                  holder_id: row.original.holder_id ?? holders[0]?.id ?? 0,
                  asset_class: "PHYSICAL_GOLD",
                  symbol: row.original.symbol || row.original.name,
                  name: row.original.name,
                  date: row.original.purchase_date,
                  issue_date: row.original.purchase_date,
                  issue_price: String(row.original.unit_price ?? 0),
                  coupon_rate: "2.50",
                  first_interest: "0",
                  interest_freq: "SEMI_ANNUAL",
                  units: String(row.original.grams),
                  price: String(row.original.unit_price ?? 0),
                  charges: String(row.original.making_charges),
                  purity_karat: row.original.purity_karat ?? 22,
                  locker_location: row.original.locker_location,
                })
              }
            >
              <Pencil className="h-3.5 w-3.5" />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Delete ${row.original.name}`}
              onClick={() => handleDeleteTx(row.original.tx_id)}
            >
              <Trash2 className="h-3.5 w-3.5 text-rose-500" />
            </Button>
          </div>
        ),
      },
    ],
    [blur, handleDeleteTx, holders],
  );

  type EtfRow = GoldSummary["gold_etfs"][number];
  const etfCols = React.useMemo<ColumnDef<EtfRow, unknown>[]>(
    () => [
      {
        accessorKey: "name",
        header: "ETF / Symbol",
        cell: ({ row }) => (
          <div>
            <div className="font-medium">{row.original.name}</div>
            <div className="text-[10px] font-mono-num text-[var(--muted-foreground)]">
              {row.original.symbol} &bull; Live ₹{row.original.latest_price.toFixed(2)}
            </div>
          </div>
        ),
      },
      { accessorKey: "holder_name", header: "Holder" },
      { accessorKey: "units", header: "Units", cell: ({ getValue }) => <span className={cn("font-mono-num", blur)}>{Number(getValue()).toFixed(2)}</span> },
      { accessorKey: "estimated_grams", header: "Est. Grams", cell: ({ getValue }) => <span className={cn("font-mono-num", blur)}>{Number(getValue()).toFixed(2)} g</span> },
      { accessorKey: "invested_amount", header: "Invested", cell: ({ getValue }) => <span className={cn("font-mono-num", blur)}>{formatINR(Number(getValue()))}</span> },
      { accessorKey: "current_value", header: "Current Value", cell: ({ getValue }) => <span className={cn("font-mono-num font-semibold", blur)}>{formatINR(Number(getValue()))}</span> },
      {
        accessorKey: "xirr_pct",
        header: "XIRR",
        cell: ({ row }) => {
          const val = row.original.xirr_pct;
          if (val !== null && val !== undefined) {
            return (
              <span className={cn("font-mono-num font-semibold", val >= 0 ? "text-emerald-500" : "text-rose-500")}>
                {formatPercent(val)}
              </span>
            );
          }
          return (
            <span className="text-[11px] text-[var(--muted-foreground)]">
              {row.original.latest_price <= 0 ? "Needs Sync" : "—"}
            </span>
          );
        },
      },
      {
        id: "actions",
        header: "Actions",
        cell: ({ row }) => (
          <div className="flex gap-1">
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Edit ${row.original.name}`}
              onClick={() =>
                setEditing({
                  asset_id: row.original.asset_id,
                  tx_id: row.original.tx_id ?? 0,
                  holder_id: row.original.holder_id ?? holders[0]?.id ?? 0,
                  asset_class: "GOLD_ETF",
                  symbol: row.original.symbol,
                  name: row.original.name,
                  date: row.original.purchase_date ?? getTodayIST(),
                  issue_date: row.original.purchase_date ?? getTodayIST(),
                  issue_price: String(row.original.unit_price ?? row.original.latest_price ?? 0),
                  coupon_rate: "2.50",
                  first_interest: "0",
                  interest_freq: "SEMI_ANNUAL",
                  units: String(row.original.units),
                  price: String(row.original.unit_price ?? row.original.latest_price ?? 0),
                  charges: String(row.original.charges ?? 0),
                  purity_karat: 24,
                  locker_location: row.original.folio || "Demat",
                })
              }
            >
              <Pencil className="h-3.5 w-3.5" />
            </Button>
            {row.original.tx_id && (
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Delete ${row.original.name}`}
                onClick={() => handleDeleteTx(row.original.tx_id)}
              >
                <Trash2 className="h-3.5 w-3.5 text-rose-500" />
              </Button>
            )}
          </div>
        ),
      },
    ],
    [blur, handleDeleteTx, holders],
  );

  const goldHistOption = React.useMemo(() => {
    if (goldChartMode === "PORTFOLIO") {
      const pts = data?.gold_portfolio_series ?? [];
      const fmtVal = (v: number) => (privacyMode ? "•••••" : formatINR(v));
      return {
        tooltip: {
          trigger: "axis" as const,
          formatter: (params: unknown) => {
            const items = Array.isArray(params) ? params : [];
            if (!items.length) return "";
            const idx = (items[0] as { dataIndex?: number }).dataIndex ?? 0;
            const pt = pts[idx];
            if (!pt) return "";
            const gain = pt.current_value - pt.invested;
            const pct = pt.invested > 0 ? ` (${gain >= 0 ? "+" : ""}${((gain / pt.invested) * 100).toFixed(1)}%)` : "";
            return [
              `<div style="font-weight:600;margin-bottom:4px">${formatDateIN(pt.date)}</div>`,
              `<div><span style="color:#f59e0b">●</span> Gold Value: <b>${fmtVal(pt.current_value)}</b></div>`,
              `<div><span style="color:#94a3b8">●</span> Invested Cost: <b>${fmtVal(pt.invested)}</b></div>`,
              `<div>Net Gain: <b style="color:${gain >= 0 ? "#10b981" : "#f43f5e"}">${privacyMode ? "•••••" : `${formatINR(gain, { showSign: true })}${pct}`}</b></div>`,
            ].join("");
          },
        },
        legend: { top: 0, textStyle: { fontSize: 11 } },
        grid: { left: 56, right: 16, top: 34, bottom: 28 },
        xAxis: {
          type: "category" as const,
          data: pts.map((p) => p.date),
          axisLabel: { fontSize: 10, formatter: (v: string) => formatDateIN(v) },
        },
        yAxis: {
          type: "value" as const,
          scale: true,
          axisLabel: { fontSize: 10, formatter: (v: number) => (privacyMode ? "•••" : formatINRCompact(v)) },
        },
        series: [
          {
            name: "Gold Value",
            type: "line" as const,
            showSymbol: false,
            smooth: true,
            lineStyle: { width: 2.2, color: "#f59e0b" },
            itemStyle: { color: "#f59e0b" },
            areaStyle: { opacity: 0.2, color: "#f59e0b" },
            data: pts.map((p) => p.current_value),
          },
          {
            name: "Invested Cost",
            type: "line" as const,
            showSymbol: false,
            smooth: true,
            lineStyle: { type: "dashed" as const, width: 1.8, color: "#94a3b8" },
            itemStyle: { color: "#94a3b8" },
            data: pts.map((p) => p.invested),
          },
        ],
      };
    }

    const pts = data?.ibja_history_series ?? [];
    return {
      tooltip: {
        trigger: "axis" as const,
        formatter: (params: unknown) => {
          const items = Array.isArray(params) ? params : [];
          if (!items.length) return "";
          const first = items[0] as { axisValue?: string; value?: number };
          return `<div style="font-weight:600;margin-bottom:4px">${formatDateIN(first.axisValue)}</div><div>IBJA 999 (24K/g): <b>₹${Number(first.value ?? 0).toLocaleString("en-IN")}</b></div>`;
        },
      },
      grid: { left: 54, right: 16, top: 20, bottom: 28 },
      xAxis: {
        type: "category" as const,
        data: pts.map((p) => p.date),
        axisLabel: { fontSize: 10, formatter: (v: string) => formatDateIN(v) },
      },
      yAxis: {
        type: "value" as const,
        scale: true,
        axisLabel: { fontSize: 10, formatter: (v: number) => `₹${v.toLocaleString("en-IN")}` },
      },
      series: [
        {
          name: "IBJA 999 ₹/g",
          type: "line" as const,
          showSymbol: false,
          smooth: true,
          lineStyle: { width: 2, color: "#f59e0b" },
          itemStyle: { color: "#f59e0b" },
          areaStyle: { opacity: 0.2, color: "#f59e0b" },
          data: pts.map((p) => p.price),
        },
      ],
    };
  }, [data?.ibja_history_series, data?.gold_portfolio_series, goldChartMode, privacyMode]);

  const goldMixOption = React.useMemo(() => {
    const sgbVal = (data?.sgb_tranches ?? []).reduce((s, r) => s + r.current_value, 0);
    const physVal = (data?.physical_gold ?? []).reduce((s, r) => s + r.melt_value, 0);
    const etfVal = (data?.gold_etfs ?? []).reduce((s, r) => s + r.current_value, 0);
    const slices = [
      { name: "Sovereign Gold Bonds", value: Math.round(sgbVal), itemStyle: { color: "#10b981" } },
      { name: "Physical Gold", value: Math.round(physVal), itemStyle: { color: "#f59e0b" } },
      { name: "Gold ETFs", value: Math.round(etfVal), itemStyle: { color: "#3b82f6" } },
    ].filter((s) => s.value > 0);
    return {
      tooltip: {
        trigger: "item" as const,
        formatter: (p: unknown) => {
          const item = p as { name?: string; value?: number; percent?: number };
          return `${item.name}: <b>${privacyMode ? "•••••" : formatINR(item.value ?? 0)}</b> (${item.percent ?? 0}%)`;
        },
      },
      legend: { bottom: 0, textStyle: { fontSize: 11 } },
      series: [
        {
          type: "pie" as const,
          radius: ["48%", "74%"],
          center: ["50%", "44%"],
          label: { show: false },
          data: slices.length ? slices : [{ name: "No Gold Holdings", value: 1, itemStyle: { color: "#64748b" } }],
        },
      ],
    };
  }, [data?.sgb_tranches, data?.physical_gold, data?.gold_etfs, privacyMode]);

  return (
    <AppShell onDataMutated={load}>
      <div className="grid grid-cols-2 gap-2.5 sm:gap-4 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Total Gold Holding (24K Eq.)</CardDescription>
            <CardTitle className={cn("font-mono-num text-lg sm:text-2xl truncate", blur)}>{data?.total_24k_grams ?? 0} g</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-[var(--muted-foreground)]">Physical + Gold ETF + SGB unified weight</CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Total Gold Valuation vs. Cost</CardDescription>
            <CardTitle className={cn("font-mono-num text-lg sm:text-2xl text-amber-500 truncate", blur)}>
              {formatINR(data?.total_value_inr ?? 0)}
            </CardTitle>
          </CardHeader>
          <CardContent className={cn("space-y-1.5 text-xs text-[var(--muted-foreground)]", blur)}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>Cost: {formatINRCompact(data?.total_invested_inr ?? 0)}</span>
              {typeof data?.total_gain_inr === "number" && (
                <span className={data.total_gain_inr >= 0 ? "text-emerald-500 font-medium" : "text-rose-500 font-medium"}>
                  {formatINRCompact(data.total_gain_inr)}
                  {data.total_return_pct != null ? ` (${formatPercent(data.total_return_pct)})` : ""}
                </span>
              )}
            </div>
            <div className="flex items-center justify-between border-t border-[var(--border)]/60 pt-1">
              <span>1D Change</span>
              <span
                className={cn(
                  "font-mono-num font-medium",
                  (data?.value_1d_change ?? 0) > 0
                    ? "text-emerald-500"
                    : (data?.value_1d_change ?? 0) < 0
                      ? "text-rose-500"
                      : "text-[var(--muted-foreground)]",
                )}
              >
                {formatINRCompact(data?.value_1d_change ?? 0, true)}
                {data?.value_1d_change_pct != null ? ` (${formatPercent(data.value_1d_change_pct)})` : ""}
              </span>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Combined Gold Portfolio XIRR</CardDescription>
            <CardTitle
              className={cn(
                "font-mono-num text-lg sm:text-2xl",
                (data?.combined_xirr_pct ?? 0) >= 0 ? "text-emerald-500" : "text-rose-500",
              )}
            >
              {data?.combined_xirr_pct != null ? formatPercent(data.combined_xirr_pct) : "N/A"}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-[var(--muted-foreground)] flex flex-wrap gap-x-2.5 gap-y-0.5">
            <span>SGB: {data?.sgb_xirr_pct != null ? formatPercent(data.sgb_xirr_pct) : "—"}</span>
            <span>Phys: {data?.physical_xirr_pct != null ? formatPercent(data.physical_xirr_pct) : "—"}</span>
            <span>ETF: {data?.etf_xirr_pct != null ? formatPercent(data.etf_xirr_pct) : "—"}</span>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-1 flex flex-row flex-wrap items-center justify-between gap-2">
            <div>
              <CardDescription>IBJA 999 Rate (per gram)</CardDescription>
              <CardTitle className="font-mono-num text-lg sm:text-2xl truncate">₹{data?.ibja_999_price.toLocaleString("en-IN") ?? "—"}</CardTitle>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <Button size="sm" variant="outline" disabled={syncing} onClick={() => runTargetedSync(["YAHOO", "IBJA"])}>
                <RefreshCw className={cn("h-3.5 w-3.5", syncing && "animate-spin")} />
                Sync Gold
              </Button>
              <input ref={fileRef} type="file" accept=".csv" className="hidden" onChange={handleIbjaUpload} />
              <Button size="sm" variant="outline" onClick={() => fileRef.current?.click()}>
                <Upload className="h-3.5 w-3.5" />
                IBJA CSV
              </Button>
              <Button size="sm" onClick={() => setShowAdd(!showAdd)}>
                <Plus className="h-3.5 w-3.5" />
                Add Gold
              </Button>
            </div>
          </CardHeader>
          <CardContent className="text-xs text-[var(--muted-foreground)]">
            {csvMsg ? (
              <span className="text-emerald-500">{csvMsg}</span>
            ) : (
              <span>
                As of {formatDateIN(data?.ibja_999_date)}
                {data?.ibja_history_start
                  ? ` • History from ${formatDateIN(data.ibja_history_start)} (${data.ibja_history_count ?? 0} pts)`
                  : ""}
              </span>
            )}
          </CardContent>
        </Card>
      </div>

      <SyncProgressBanner job={syncJob} active={syncing} />

      {((data?.ibja_history_series ?? []).length > 1 || (data?.total_value_inr ?? 0) > 0) && (
        <div className="grid gap-4 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
              <div>
                <CardTitle>
                  {goldChartMode === "PORTFOLIO"
                    ? "My Gold Value vs. Invested Cost"
                    : "IBJA 999 Historical Gold Price (₹ / gram)"}
                </CardTitle>
                <CardDescription>
                  {goldChartMode === "PORTFOLIO"
                    ? "Historical market value vs FIFO invested cost across SGB, Physical & Gold ETFs"
                    : "Daily historical 24K benchmark curve used for LOCF valuation & XIRR"}
                </CardDescription>
                <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                  {goldChartMode === "IBJA" ? (
                    <>
                      {data?.ibja_window_return_pct != null && (
                        <Badge variant={data.ibja_window_return_pct >= 0 ? "emerald" : "rose"}>
                          {goldTimeframe} Return: {formatPercent(data.ibja_window_return_pct)}
                        </Badge>
                      )}
                      {data?.ibja_window_cagr_pct != null && (
                        <Badge variant={data.ibja_window_cagr_pct >= 0 ? "emerald" : "rose"}>
                          {goldTimeframe} CAGR: {formatPercent(data.ibja_window_cagr_pct)}
                        </Badge>
                      )}
                    </>
                  ) : (
                    <>
                      {data?.portfolio_window_return_pct != null && (
                        <Badge variant={data.portfolio_window_return_pct >= 0 ? "emerald" : "rose"}>
                          {goldTimeframe} Value Change: {formatPercent(data.portfolio_window_return_pct)}
                        </Badge>
                      )}
                      <Badge
                        variant={
                          data?.portfolio_window_xirr_pct != null && data.portfolio_window_xirr_pct >= 0
                            ? "emerald"
                            : data?.portfolio_window_xirr_pct != null
                              ? "rose"
                              : "outline"
                        }
                      >
                        {goldTimeframe} XIRR:{" "}
                        {data?.portfolio_window_xirr_pct != null
                          ? formatPercent(data.portfolio_window_xirr_pct)
                          : "N/A"}
                      </Badge>
                    </>
                  )}
                </div>
              </div>
              <div className="flex flex-col items-end gap-1.5">
                <div className="flex flex-wrap items-center gap-1">
                  <Button
                    size="sm"
                    variant={goldChartMode === "IBJA" ? "secondary" : "outline"}
                    onClick={() => updatePrefs({ gold_chart_mode: "IBJA" })}
                  >
                    IBJA 999 Rate
                  </Button>
                  <Button
                    size="sm"
                    variant={goldChartMode === "PORTFOLIO" ? "secondary" : "outline"}
                    onClick={() => updatePrefs({ gold_chart_mode: "PORTFOLIO" })}
                  >
                    My Portfolio
                  </Button>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  {GOLD_TIMEFRAMES.map((tf) => (
                    <Button
                      key={tf}
                      size="sm"
                      variant={goldTimeframe === tf ? "default" : "outline"}
                      onClick={() => updatePrefs({ gold_timeframe: tf })}
                    >
                      {tf}
                    </Button>
                  ))}
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {(goldChartMode === "PORTFOLIO"
                ? (data?.gold_portfolio_series ?? []).length > 1
                : (data?.ibja_history_series ?? []).length > 1) ? (
                <EChartBox option={goldHistOption} height={240} />
              ) : (
                <p className="text-xs text-[var(--muted-foreground)] py-12 text-center">
                  {goldChartMode === "PORTFOLIO"
                    ? "Not enough portfolio history points in this timeframe yet. Add holdings or switch to ALL."
                    : `Click “Sync Gold” above to backfill historical IBJA 999 prices (${formatINRCompact(data?.ibja_999_price ?? 0)}/g live).`}
                </p>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Gold Mix Breakdown</CardTitle>
              <CardDescription>SGB vs Physical Gold vs Gold ETF</CardDescription>
            </CardHeader>
            <CardContent>
              <EChartBox option={goldMixOption} height={240} />
            </CardContent>
          </Card>
        </div>
      )}

      {showAdd && (
        <Card>
          <CardHeader><CardTitle>Add Gold Holding (SGB / Physical Gold / Gold ETF)</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {formErr && <Badge variant="rose">{formErr}</Badge>}
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setFormErr(null);
                const hid = Number(selectedHolderId ?? goldForm.holder_id);
                if (!hid) {
                  setFormErr("Please select which PAN holder owns this investment.");
                  return;
                }
                const isPhysical = goldForm.asset_class === "PHYSICAL_GOLD";
                const isSgb = goldForm.asset_class === "SGB";
                if (!goldForm.name.trim() || (goldForm.asset_class === "GOLD_ETF" && !goldForm.symbol.trim())) {
                  setFormErr("Please fill in the required fields.");
                  return;
                }
                const u = Number(goldForm.grams_or_units);
                const p = Number(goldForm.price);
                if (!(u > 0) || !(p > 0)) {
                  setFormErr("Please enter positive Units/Grams and Price.");
                  return;
                }
                const resolvedIssuePrice = isSgb
                  ? Number(goldForm.issue_price) > 0
                    ? Number(goldForm.issue_price)
                    : goldForm.online_discount
                      ? p + 50
                      : p
                  : p;
                const resolvedCouponPct = Number(goldForm.coupon_rate || 2.5);
                const resolvedFirstInt = Number(goldForm.first_interest || 0);
                const resolvedIssueDate = goldForm.issue_date || goldForm.date;

                // Every Physical Gold item gets its own isolated Asset row (never overwrites existing items).
                // SGB reuses matching tranche symbol ONLY if supplied; otherwise creates a unique tranche Asset.
                // Gold ETF reuses matching symbol so multiple lots aggregate cleanly.
                let asset;
                if (isPhysical) {
                  const uniqueCode = `PHYS_${Date.now()}_${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
                  asset = await createAsset({
                    asset_class: "PHYSICAL_GOLD",
                    symbol_or_amfi_code: uniqueCode,
                    isin: null,
                    name: goldForm.name.trim(),
                    amc_or_issuer: null,
                    equity_pct: 0,
                    debt_pct: 0,
                    gold_pct: 100,
                    metadata_json: {
                      purity_karat: goldForm.purity_karat,
                      locker_location: goldForm.locker_location.trim() || "Home Locker",
                    },
                  });
                } else {
                  const slugBase = goldForm.name
                    .trim()
                    .toUpperCase()
                    .replace(/[^A-Z0-9]+/g, "_")
                    .replace(/^_|_$/g, "")
                    .slice(0, 20);
                  const cleanSymbol = goldForm.symbol.trim()
                    ? goldForm.symbol.trim().toUpperCase()
                    : `SGB_${slugBase || "TRANCHE"}_${Date.now().toString(36).toUpperCase()}`;
                  const existingAssets = await fetchAssets(goldForm.asset_class);
                  asset = existingAssets.find((a) => a.symbol_or_amfi_code.toUpperCase() === cleanSymbol);
                  if (!asset) {
                    asset = await createAsset({
                      asset_class: goldForm.asset_class,
                      symbol_or_amfi_code: cleanSymbol,
                      isin: null,
                      name: goldForm.name.trim(),
                      amc_or_issuer: isSgb ? "RBI" : null,
                      equity_pct: 0,
                      debt_pct: 0,
                      gold_pct: 100,
                      metadata_json: isSgb
                        ? {
                            issue_date: resolvedIssueDate,
                            issue_price: resolvedIssuePrice,
                            coupon_rate: resolvedCouponPct / 100,
                            interest_freq: goldForm.interest_freq,
                            first_interest: resolvedFirstInt,
                          }
                        : null,
                    });
                  }
                }
                await createTransaction({
                  holder_id: hid,
                  asset_id: asset.id,
                  folio_or_ref: isPhysical
                    ? goldForm.locker_location.trim() || "Home Locker"
                    : goldForm.folio_or_ref.trim() || "Demat",
                  date: goldForm.date,
                  type: "BUY",
                  units: u,
                  nav_or_price: p,
                  amount: u * p,
                  charges: Number(goldForm.charges || 0),
                });
                const syncSource = goldForm.asset_class === "GOLD_ETF" ? "YAHOO" : "IBJA";
                setShowAdd(false);
                setGoldForm((prev) => ({
                  ...prev,
                  holder_id: selectedHolderId ?? "",
                  symbol: "",
                  name: "",
                  issue_price: "",
                  first_interest: "0",
                  folio_or_ref: "",
                  grams_or_units: "",
                  price: "",
                  charges: "0",
                }));
                await load();
                await runTargetedSync([syncSource]);
              }}
              className="grid gap-2 sm:grid-cols-4 text-xs"
            >
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">PAN Holder</span>
                <select
                  value={selectedHolderId ?? goldForm.holder_id}
                  onChange={(e) => setGoldForm({ ...goldForm, holder_id: e.target.value ? Number(e.target.value) : "" })}
                  disabled={selectedHolderId !== null}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
                >
                  <option value="">— Select PAN Holder —</option>
                  {holders.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.name} ({h.pan})
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">Gold Category</span>
                <select
                  value={goldForm.asset_class}
                  onChange={(e) => setGoldForm({ ...goldForm, asset_class: e.target.value as "SGB" | "PHYSICAL_GOLD" | "GOLD_ETF" })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
                >
                  <option value="GOLD_ETF">Gold ETF (Yahoo e.g. HDFCGOLD.NS)</option>
                  <option value="SGB">Sovereign Gold Bond (RBI)</option>
                  <option value="PHYSICAL_GOLD">Physical Gold</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">
                  {goldForm.asset_class === "SGB"
                    ? "Tranche Name *"
                    : goldForm.asset_class === "PHYSICAL_GOLD"
                      ? "Item Name *"
                      : "ETF Name *"}
                </span>
                <input
                  placeholder={
                    goldForm.asset_class === "SGB"
                      ? "e.g. 2021-22 VIII"
                      : goldForm.asset_class === "PHYSICAL_GOLD"
                        ? "e.g. Gold Coin 10g"
                        : "e.g. HDFC Gold ETF"
                  }
                  value={goldForm.name}
                  onChange={(e) => setGoldForm({ ...goldForm, name: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
                />
              </label>
              {goldForm.asset_class !== "PHYSICAL_GOLD" && (
                <label className="space-y-1">
                  <span className="text-[10px] text-[var(--muted-foreground)]">
                    {goldForm.asset_class === "GOLD_ETF" ? "Yahoo Symbol *" : "Tranche Code (Optional)"}
                  </span>
                  <input
                    placeholder={goldForm.asset_class === "GOLD_ETF" ? "e.g. HDFCGOLD.NS" : "Auto-generated or e.g. SGBDEC29"}
                    value={goldForm.symbol}
                    onChange={(e) => setGoldForm({ ...goldForm, symbol: e.target.value })}
                    className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                  />
                </label>
              )}
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">
                  {goldForm.asset_class === "SGB" ? "Investment Date" : "Purchase Date"}
                </span>
                <DateInput
                  value={goldForm.date}
                  onChange={(v) =>
                    setGoldForm((prev) => ({
                      ...prev,
                      date: v,
                      issue_date: prev.issue_date === prev.date ? v : prev.issue_date,
                    }))
                  }
                  aria-label="Purchase Date"
                />
              </label>
              {goldForm.asset_class === "SGB" && (
                <label className="space-y-1">
                  <span className="text-[10px] text-[var(--muted-foreground)]">RBI Issue Date (8Y / 5Y Anchor)</span>
                  <DateInput
                    value={goldForm.issue_date}
                    onChange={(v) => setGoldForm({ ...goldForm, issue_date: v })}
                    aria-label="Issue Date"
                  />
                </label>
              )}
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">
                  {goldForm.asset_class === "GOLD_ETF" ? "Units *" : "Units (Grams) *"}
                </span>
                <input
                  type="number"
                  step="any"
                  placeholder={goldForm.asset_class === "GOLD_ETF" ? "Units" : "e.g. 40"}
                  value={goldForm.grams_or_units}
                  onChange={(e) => setGoldForm({ ...goldForm, grams_or_units: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">
                  {goldForm.asset_class === "SGB" ? "Unit Buy Price Paid ₹/g *" : goldForm.asset_class === "GOLD_ETF" ? "Buy Price / Unit ₹ *" : "Price / gram ₹ *"}
                </span>
                <input
                  type="number"
                  step="any"
                  placeholder={goldForm.asset_class === "SGB" ? "e.g. 4741" : "Price ₹"}
                  value={goldForm.price}
                  onChange={(e) => setGoldForm({ ...goldForm, price: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                />
              </label>
              {goldForm.asset_class === "SGB" && (
                <>
                  <label className="space-y-1">
                    <span className="flex items-center justify-between text-[10px] text-[var(--muted-foreground)]">
                      <span>Issue / Face Price ₹/g</span>
                      <label className="flex items-center gap-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={goldForm.online_discount}
                          onChange={(e) => setGoldForm({ ...goldForm, online_discount: e.target.checked })}
                        />
                        <span>+₹50 online</span>
                      </label>
                    </span>
                    <input
                      type="number"
                      step="any"
                      placeholder={
                        Number(goldForm.price) > 0
                          ? String(goldForm.online_discount ? Number(goldForm.price) + 50 : Number(goldForm.price))
                          : "e.g. 4791"
                      }
                      value={goldForm.issue_price}
                      onChange={(e) => setGoldForm({ ...goldForm, issue_price: e.target.value })}
                      className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] text-[var(--muted-foreground)]">ARR / Coupon (% p.a.)</span>
                    <input
                      type="number"
                      step="0.01"
                      value={goldForm.coupon_rate}
                      onChange={(e) => setGoldForm({ ...goldForm, coupon_rate: e.target.value })}
                      className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] text-[var(--muted-foreground)]">Interest Frequency</span>
                    <select
                      value={goldForm.interest_freq}
                      onChange={(e) => setGoldForm({ ...goldForm, interest_freq: e.target.value })}
                      className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
                    >
                      <option value="SEMI_ANNUAL">Semi-Annual (RBI Default)</option>
                      <option value="QUARTERLY">Quarterly</option>
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] text-[var(--muted-foreground)]">First / Stub Interest ₹</span>
                    <input
                      type="number"
                      step="any"
                      placeholder="e.g. 176"
                      value={goldForm.first_interest}
                      onChange={(e) => setGoldForm({ ...goldForm, first_interest: e.target.value })}
                      className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] text-[var(--muted-foreground)]">Demat / Certificate Ref</span>
                    <input
                      placeholder="Demat"
                      value={goldForm.folio_or_ref}
                      onChange={(e) => setGoldForm({ ...goldForm, folio_or_ref: e.target.value })}
                      className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
                    />
                  </label>
                </>
              )}
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">
                  {goldForm.asset_class === "PHYSICAL_GOLD" ? "Making Charges ₹" : "Brokerage / Charges ₹"}
                </span>
                <input
                  type="number"
                  step="any"
                  value={goldForm.charges}
                  onChange={(e) => setGoldForm({ ...goldForm, charges: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                />
              </label>
              {goldForm.asset_class === "PHYSICAL_GOLD" && (
                <>
                  <label className="space-y-1">
                    <span className="text-[10px] text-[var(--muted-foreground)]">Purity</span>
                    <select value={goldForm.purity_karat} onChange={(e) => setGoldForm({ ...goldForm, purity_karat: Number(e.target.value) })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2">
                      <option value={24}>24K (99.9%)</option>
                      <option value={22}>22K (91.6%)</option>
                      <option value={18}>18K (75.0%)</option>
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] text-[var(--muted-foreground)]">Storage / Locker</span>
                    <input placeholder="Storage / Locker" value={goldForm.locker_location} onChange={(e) => setGoldForm({ ...goldForm, locker_location: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2" />
                  </label>
                </>
              )}
              {goldForm.asset_class === "SGB" && Number(goldForm.grams_or_units) > 0 && Number(goldForm.price) > 0 && (() => {
                const buy = Number(goldForm.price);
                const effIssue = Number(goldForm.issue_price) > 0 ? Number(goldForm.issue_price) : goldForm.online_discount ? buy + 50 : buy;
                const pv = computeSgbPreview({
                  grams: Number(goldForm.grams_or_units),
                  buyPrice: buy,
                  issuePrice: effIssue,
                  couponPct: Number(goldForm.coupon_rate || 2.5),
                  issueDate: goldForm.issue_date || goldForm.date,
                });
                return (
                  <div className="sm:col-span-4 rounded border border-amber-500/30 bg-amber-500/5 px-3 py-2 flex flex-wrap gap-4 text-[11px] font-mono-num">
                    <span>Total Paid: <strong>{formatINR(pv.totalPaid)}</strong></span>
                    <span>Actual Face Price: <strong>{formatINR(pv.actualValue)}</strong></span>
                    <span>Annual Interest ({Number(goldForm.coupon_rate || 2.5).toFixed(2)}%): <strong className="text-emerald-500">{formatINR(pv.annualInterest)}/yr</strong></span>
                    {pv.exit5y && <span>5Y Window: <strong>{formatDateIN(pv.exit5y)}</strong></span>}
                    {pv.maturity8y && <span>Maturity (8Y): <strong>{formatDateIN(pv.maturity8y)}</strong></span>}
                  </div>
                );
              })()}
              <div className="sm:col-span-4 flex justify-end pt-1">
                <Button type="submit" size="sm" disabled={syncing}>Save &amp; Sync Prices</Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {editing && (
        <Card className="border-emerald-500/40">
          <CardHeader><CardTitle>Edit {editing.asset_class.replace("_", " ")} — {editing.name}</CardTitle></CardHeader>
          <CardContent>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const u = Number(editing.units);
                const p = Number(editing.price);
                const c = Number(editing.charges || 0);
                await updateAsset(editing.asset_id, {
                  ...(editing.asset_class !== "PHYSICAL_GOLD"
                    ? { symbol_or_amfi_code: editing.symbol.trim().toUpperCase() }
                    : {}),
                  name: editing.name.trim(),
                  metadata_json:
                    editing.asset_class === "SGB"
                      ? {
                          issue_date: editing.issue_date,
                          issue_price: Number(editing.issue_price || p),
                          coupon_rate: Number(editing.coupon_rate || 2.5) / 100,
                          interest_freq: editing.interest_freq,
                          first_interest: Number(editing.first_interest || 0),
                        }
                      : editing.asset_class === "PHYSICAL_GOLD"
                        ? { purity_karat: editing.purity_karat, locker_location: editing.locker_location }
                        : null,
                });
                if (editing.tx_id) {
                  await updateTransaction(editing.tx_id, {
                    holder_id: editing.holder_id,
                    date: editing.date,
                    units: u,
                    nav_or_price: p,
                    amount: u * p,
                    charges: c,
                    folio_or_ref: editing.locker_location,
                  });
                }
                const syncSource = editing.asset_class === "GOLD_ETF" ? "YAHOO" : "IBJA";
                setEditing(null);
                await load();
                await runTargetedSync([syncSource]);
              }}
              className="grid gap-2 sm:grid-cols-4 text-xs"
            >
              <label className="space-y-1">
                <span>PAN Holder</span>
                <select value={editing.holder_id} onChange={(e) => setEditing({ ...editing, holder_id: Number(e.target.value) })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2">
                  {holders.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.name} ({h.pan})
                    </option>
                  ))}
                </select>
              </label>
              {editing.asset_class !== "PHYSICAL_GOLD" && (
                <label className="space-y-1">
                  <span>{editing.asset_class === "SGB" ? "Tranche Code" : "Symbol / Code"}</span>
                  <input value={editing.symbol} onChange={(e) => setEditing({ ...editing, symbol: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                </label>
              )}
              <label className="space-y-1">
                <span>{editing.asset_class === "SGB" ? "Tranche Name" : "Name"}</span>
                <input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2" />
              </label>
              <label className="space-y-1">
                <span>{editing.asset_class === "SGB" ? "Investment Date" : "Purchase Date"}</span>
                <DateInput value={editing.date} onChange={(v) => setEditing({ ...editing, date: v })} />
              </label>
              {editing.asset_class === "SGB" && (
                <label className="space-y-1">
                  <span>RBI Issue Date</span>
                  <DateInput value={editing.issue_date} onChange={(v) => setEditing({ ...editing, issue_date: v })} />
                </label>
              )}
              <label className="space-y-1">
                <span>{editing.asset_class === "GOLD_ETF" ? "Units" : "Units (Grams)"}</span>
                <input type="number" step="any" value={editing.units} onChange={(e) => setEditing({ ...editing, units: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
              </label>
              <label className="space-y-1">
                <span>{editing.asset_class === "SGB" ? "Unit Buy Price Paid ₹/g" : "Buy Price ₹"}</span>
                <input type="number" step="any" value={editing.price} onChange={(e) => setEditing({ ...editing, price: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
              </label>
              {editing.asset_class === "SGB" && (
                <>
                  <label className="space-y-1">
                    <span>Issue / Face Price ₹/g</span>
                    <input type="number" step="any" value={editing.issue_price} onChange={(e) => setEditing({ ...editing, issue_price: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                  </label>
                  <label className="space-y-1">
                    <span>ARR / Coupon (% p.a.)</span>
                    <input type="number" step="0.01" value={editing.coupon_rate} onChange={(e) => setEditing({ ...editing, coupon_rate: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                  </label>
                  <label className="space-y-1">
                    <span>Interest Frequency</span>
                    <select value={editing.interest_freq} onChange={(e) => setEditing({ ...editing, interest_freq: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2">
                      <option value="SEMI_ANNUAL">Semi-Annual (RBI Default)</option>
                      <option value="QUARTERLY">Quarterly</option>
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span>First / Stub Interest ₹</span>
                    <input type="number" step="any" value={editing.first_interest} onChange={(e) => setEditing({ ...editing, first_interest: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                  </label>
                </>
              )}
              <label className="space-y-1">
                <span>Charges ₹</span>
                <input type="number" step="any" value={editing.charges} onChange={(e) => setEditing({ ...editing, charges: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
              </label>
              {editing.asset_class === "PHYSICAL_GOLD" && (
                <label className="space-y-1">
                  <span>Purity</span>
                  <select value={editing.purity_karat} onChange={(e) => setEditing({ ...editing, purity_karat: Number(e.target.value) })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2">
                    <option value={24}>24K</option>
                    <option value={22}>22K</option>
                    <option value={18}>18K</option>
                  </select>
                </label>
              )}
              <label className="space-y-1">
                <span>Folio / Locker</span>
                <input value={editing.locker_location} onChange={(e) => setEditing({ ...editing, locker_location: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2" />
              </label>
              {editing.asset_class === "SGB" && Number(editing.units) > 0 && Number(editing.price) > 0 && (() => {
                const pv = computeSgbPreview({
                  grams: Number(editing.units),
                  buyPrice: Number(editing.price),
                  issuePrice: Number(editing.issue_price || editing.price),
                  couponPct: Number(editing.coupon_rate || 2.5),
                  issueDate: editing.issue_date || editing.date,
                });
                return (
                  <div className="sm:col-span-4 rounded border border-amber-500/30 bg-amber-500/5 px-3 py-2 flex flex-wrap gap-4 text-[11px] font-mono-num">
                    <span>Total Paid: <strong>{formatINR(pv.totalPaid)}</strong></span>
                    <span>Actual Face Price: <strong>{formatINR(pv.actualValue)}</strong></span>
                    <span>Annual Interest ({Number(editing.coupon_rate || 2.5).toFixed(2)}%): <strong className="text-emerald-500">{formatINR(pv.annualInterest)}/yr</strong></span>
                    {pv.exit5y && <span>5Y Window: <strong>{formatDateIN(pv.exit5y)}</strong></span>}
                    {pv.maturity8y && <span>Maturity (8Y): <strong>{formatDateIN(pv.maturity8y)}</strong></span>}
                  </div>
                );
              })()}
              <div className="sm:col-span-4 flex gap-2 pt-1">
                <Button type="submit" size="sm" disabled={syncing}>Save &amp; Sync Prices</Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Sovereign Gold Bonds (SGB) — True XIRR Engine</CardTitle>
          <CardDescription>Injects 2.5% p.a. periodic coupon cash flows on issue price alongside IBJA 999 valuation</CardDescription>
        </CardHeader>
        <CardContent>
          <DataTable data={data?.sgb_tranches ?? []} columns={sgbCols} exportFilename="koshx-sgb.csv" stickyFirstColumn />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Physical Gold &amp; Jewellery Vault</CardTitle>
          <CardDescription>Purity-adjusted melt value vs. purchase cost + making charges</CardDescription>
        </CardHeader>
        <CardContent>
          <DataTable data={data?.physical_gold ?? []} columns={physCols} exportFilename="koshx-physical-gold.csv" stickyFirstColumn />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Gold ETFs</CardTitle>
          <CardDescription>FIFO valuation &amp; XIRR via Yahoo Finance prices</CardDescription>
        </CardHeader>
        <CardContent>
          <DataTable data={data?.gold_etfs ?? []} columns={etfCols} exportFilename="koshx-gold-etfs.csv" stickyFirstColumn />
        </CardContent>
      </Card>
    </AppShell>
  );
}
