"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { type ColumnDef } from "@tanstack/react-table";
import {
  ArrowUpDown,
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  Layers,
  List,
  Pencil,
  Plus,
  Search,
  Trash2,
  TrendingDown,
  TrendingUp,
  Upload,
} from "lucide-react";
import { EChartBox } from "@/components/charts/echart-box";
import { useGlobalFilters } from "@/components/filter-context";
import { AppShell } from "@/components/layout/app-shell";
import { useAppTheme } from "@/components/theme-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DataTable } from "@/components/ui/data-table";
import { KpiSkeletonGrid } from "@/components/ui/skeleton";
import { DateInput } from "@/components/ui/date-input";
import { SyncProgressBanner } from "@/components/ui/sync-progress";
import {
  createAsset,
  createTransaction,
  deleteTransaction,
  fetchAssets,
  fetchMfHoldings,
  fetchTransactions,
  searchMfSchemes,
  triggerSyncAll,
  updateAsset,
  updateTransaction,
  uploadCasFile,
  type AssetItem,
  type CasImportResult,
  type JobStatusResponse,
  type MfHolding,
  type MfHoldingsSummary,
  type MfSchemeGroup,
  type MfTimelinePoint,
  type MfTimelineStats,
  type TransactionItem,
} from "@/lib/api";
import { formatDateIN, formatINR, formatINRCompact, formatPercent, getTodayIST } from "@/lib/format";
import { useUrlParam } from "@/lib/url-state";
import { useUserPreferences } from "@/lib/user-prefs";
import { cn } from "@/lib/utils";

const MF_TIMEFRAMES = ["1M", "3M", "6M", "1Y", "3Y", "5Y", "ALL"] as const;

function MutualFundsInner() {
  const router = useRouter();
  const { selectedHolderId, holders, refreshHolders } = useGlobalFilters();
  const { privacyMode } = useAppTheme();
  const { prefs, updatePrefs } = useUserPreferences();
  const mfTimeframe = typeof prefs.mf_timeframe === "string" ? prefs.mf_timeframe : "ALL";
  const showCostOverlay = prefs.mf_cost_overlay !== false;
  const [holdings, setHoldings] = React.useState<MfHolding[]>([]);
  const [schemeGroups, setSchemeGroups] = React.useState<MfSchemeGroup[]>([]);
  const [mfSummary, setMfSummary] = React.useState<MfHoldingsSummary | null>(null);
  const [mfTimeline, setMfTimeline] = React.useState<MfTimelinePoint[]>([]);
  const [mfTimelineStats, setMfTimelineStats] = React.useState<MfTimelineStats | null>(null);
  const [assets, setAssets] = React.useState<AssetItem[]>([]);
  const [txs, setTxs] = React.useState<TransactionItem[]>([]);
  const [txsLoading, setTxsLoading] = React.useState(false);
  const [viewMode, setViewMode] = useUrlParam<"active" | "exited" | "ledger">("view", "active", [
    "active",
    "exited",
    "ledger",
  ]);
  const [groupByScheme, setGroupByScheme] = React.useState(true);
  const [expandedAssets, setExpandedAssets] = React.useState<Set<string>>(() => new Set());
  const [searchQuery, setSearchQuery] = React.useState("");
  const [sortKey, setSortKey] = React.useState<
    "scheme_name" | "last_txn_date" | "units" | "latest_nav" | "invested_amount" | "unrealized_gain" | "current_value" | "xirr_pct"
  >("current_value");
  const [sortAsc, setSortAsc] = React.useState(false);
  const [pdfPassword, setPdfPassword] = React.useState("");
  const [importResult, setImportResult] = React.useState<{ text: string; warnings: string[] } | null>(null);
  const [importProgress, setImportProgress] = React.useState<JobStatusResponse<CasImportResult> | null>(null);
  const [uploading, setUploading] = React.useState(false);
  const [showAdd, setShowAdd] = React.useState(false);
  const [editingTx, setEditingTx] = React.useState<TransactionItem | null>(null);
  const [editingAsset, setEditingAsset] = React.useState<AssetItem | null>(null);
  const [syncing, setSyncing] = React.useState(false);
  const [syncJob, setSyncJob] = React.useState<JobStatusResponse | null>(null);
  const [txErr, setTxErr] = React.useState<string | null>(null);
  const fileRef = React.useRef<HTMLInputElement | null>(null);

  // Add Asset / Transaction state
  const [amfiQuery, setAmfiQuery] = React.useState("");
  const [amfiResults, setAmfiResults] = React.useState<Array<{ schemeCode: string; schemeName: string }>>([]);
  const [newAsset, setNewAsset] = React.useState({
    asset_class: "MF" as AssetItem["asset_class"],
    symbol_or_amfi_code: "",
    name: "",
    equity_pct: 100,
    debt_pct: 0,
  });
  const [newTx, setNewTx] = React.useState({
    holder_id: 0,
    asset_id: 0,
    folio_or_ref: "",
    date: getTodayIST(),
    type: "BUY",
    units: "",
    nav_or_price: "",
    amount: "",
    notes: "",
  });

  const load = React.useCallback(async () => {
    const reqs: [
      Promise<Awaited<ReturnType<typeof fetchMfHoldings>>>,
      Promise<Awaited<ReturnType<typeof fetchAssets>>>,
      Promise<TransactionItem[] | null>,
    ] = [
      fetchMfHoldings(selectedHolderId, true, true, mfTimeframe),
      fetchAssets(),
      viewMode === "ledger" ? fetchTransactions(selectedHolderId) : Promise.resolve(null),
    ];
    const [hRes, aRes, tRes] = await Promise.allSettled(reqs);
    const errors: string[] = [];
    if (hRes.status === "fulfilled") {
      setHoldings(hRes.value.holdings);
      setSchemeGroups(hRes.value.scheme_groups ?? []);
      setMfSummary(hRes.value.summary ?? null);
      setMfTimeline(hRes.value.timeline ?? []);
      setMfTimelineStats(hRes.value.timeline_stats ?? null);
    } else {
      errors.push(
        hRes.reason instanceof Error ? hRes.reason.message : "Failed to load MF holdings",
      );
    }
    if (aRes.status === "fulfilled") {
      setAssets(aRes.value);
    } else {
      errors.push(aRes.reason instanceof Error ? aRes.reason.message : "Failed to load assets");
    }
    if (tRes.status === "fulfilled" && tRes.value !== null) {
      setTxs(tRes.value);
    } else if (tRes.status === "rejected") {
      errors.push(
        tRes.reason instanceof Error ? tRes.reason.message : "Failed to load transactions",
      );
    }
    if (errors.length > 0) {
      setTxErr(errors.join(" | "));
    }
  }, [selectedHolderId, mfTimeframe, viewMode]);

  React.useEffect(() => {
    if (viewMode !== "ledger") return;
    let active = true;
    setTxsLoading(true);
    fetchTransactions(selectedHolderId)
      .then((rows) => {
        if (active) setTxs(rows);
      })
      .catch((err) => {
        if (active) setTxErr(err instanceof Error ? err.message : "Failed to load transactions");
      })
      .finally(() => {
        if (active) setTxsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [viewMode, selectedHolderId]);

  const runSyncForAssetClass = React.useCallback(
    async (assetClass?: string) => {
      const src =
        assetClass === "EQUITY" || assetClass === "GOLD_ETF"
          ? "YAHOO"
          : assetClass === "SGB" || assetClass === "PHYSICAL_GOLD"
            ? "IBJA"
            : assetClass === "NPS"
              ? "NPS"
              : "MF";
      setSyncing(true);
      setSyncJob(null);
      try {
        await triggerSyncAll((job) => setSyncJob(job), [src]);
        await load();
      } finally {
        setSyncing(false);
      }
    },
    [load],
  );

  React.useEffect(() => {
    load();
  }, [load]);

  const filtered = React.useMemo(
    () => holdings.filter((h) => (viewMode === "exited" ? h.is_exited : !h.is_exited)),
    [holdings, viewMode],
  );

  const activeGroups = React.useMemo(
    () => schemeGroups.filter((g) => !g.is_exited),
    [schemeGroups],
  );
  const exitedGroups = React.useMemo(
    () => schemeGroups.filter((g) => g.is_exited),
    [schemeGroups],
  );

  const visibleGroups = React.useMemo(() => {
    const base = viewMode === "exited" ? exitedGroups : activeGroups;
    const q = searchQuery.trim().toLowerCase();
    const matched = q
      ? base.filter(
          (g) =>
            g.scheme_name.toLowerCase().includes(q) ||
            (g.amc ?? "").toLowerCase().includes(q) ||
            g.amfi_code.toLowerCase().includes(q) ||
            g.folios.some(
              (f) =>
                f.holder_name.toLowerCase().includes(q) ||
                f.holder_pan.toLowerCase().includes(q) ||
                f.folio.toLowerCase().includes(q),
            ),
        )
      : base;

    const dir = sortAsc ? 1 : -1;
    return [...matched].sort((a, b) => {
      if (sortKey === "scheme_name") return a.scheme_name.localeCompare(b.scheme_name) * dir;
      if (sortKey === "last_txn_date") return a.last_txn_date.localeCompare(b.last_txn_date) * dir;
      if (sortKey === "unrealized_gain") {
        const av = viewMode === "exited" ? a.realized_gain : a.unrealized_gain;
        const bv = viewMode === "exited" ? b.realized_gain : b.unrealized_gain;
        return (av - bv) * dir;
      }
      if (sortKey === "xirr_pct") {
        const ax = (viewMode === "exited" ? a.all_time_xirr_pct : a.xirr_pct) ?? -9999;
        const bx = (viewMode === "exited" ? b.all_time_xirr_pct : b.xirr_pct) ?? -9999;
        return (ax - bx) * dir;
      }
      return ((a[sortKey] as number) - (b[sortKey] as number)) * dir;
    });
  }, [activeGroups, exitedGroups, searchQuery, sortAsc, sortKey, viewMode]);

  const toggleSort = (key: typeof sortKey) => {
    if (sortKey === key) setSortAsc((prev) => !prev);
    else {
      setSortKey(key);
      setSortAsc(key === "scheme_name");
    }
  };

  const toggleGroupExpand = (groupKey: string) => {
    setExpandedAssets((prev) => {
      const next = new Set(prev);
      if (next.has(groupKey)) next.delete(groupKey);
      else next.add(groupKey);
      return next;
    });
  };

  const multiFolioKeys = React.useMemo(
    () => visibleGroups.filter((g) => g.folio_count > 1).map((g) => `${g.asset_id}-${g.is_exited ? "ex" : "ac"}`),
    [visibleGroups],
  );
  const allExpanded = multiFolioKeys.length > 0 && multiFolioKeys.every((k) => expandedAssets.has(k));

  const exportGroupedCsv = () => {
    if (!visibleGroups.length) return;
    const headers = [
      "Scheme",
      "AMFI Code",
      "AMC",
      "Folios",
      "Holders",
      "Last Txn",
      "Units",
      "Latest NAV",
      "Invested Amount",
      viewMode === "exited" ? "Realized Gain" : "Unrealized Gain",
      "Current Value",
      "XIRR %",
    ];
    const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = visibleGroups.map((g) => [
      g.scheme_name,
      g.amfi_code,
      g.amc ?? "",
      g.folio_count,
      g.holder_count,
      g.last_txn_date,
      g.units,
      g.latest_nav,
      g.invested_amount,
      viewMode === "exited" ? g.realized_gain : g.unrealized_gain,
      g.current_value,
      (viewMode === "exited" ? g.all_time_xirr_pct : g.xirr_pct) ?? "",
    ]);
    const csv = [headers.join(","), ...rows.map((r) => r.map(esc).join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = viewMode === "exited" ? "koshx-mf-schemes-exited.csv" : "koshx-mf-schemes-active.csv";
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleCasUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setImportResult(null);
    setImportProgress(null);
    try {
      const res = await uploadCasFile(file, selectedHolderId, pdfPassword || undefined, (job) => {
        setImportProgress(job);
      });
      setImportResult({
        text: `Parsed ${res.rows_parsed.toLocaleString("en-IN")} rows: imported ${res.transactions_imported.toLocaleString("en-IN")} new txns (${res.skipped_duplicates.toLocaleString("en-IN")} duplicates skipped, ${res.skipped_ignored.toLocaleString("en-IN")} ignored).`,
        warnings: res.warnings ?? [],
      });
      await refreshHolders();
      await load();
    } catch (err) {
      setImportResult({
        text: err instanceof Error ? err.message : "CAS import failed",
        warnings: [],
      });
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const handleSearchAmfi = async () => {
    if (amfiQuery.trim().length < 2) return;
    setAmfiResults(await searchMfSchemes(amfiQuery.trim()));
  };

  const handleAddAsset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newAsset.symbol_or_amfi_code || !newAsset.name) return;
    const code = newAsset.symbol_or_amfi_code.trim();
    let target = assets.find(
      (a) => a.asset_class === newAsset.asset_class && a.symbol_or_amfi_code.toUpperCase() === code.toUpperCase(),
    );
    if (!target) {
      target = await createAsset({
        asset_class: newAsset.asset_class,
        symbol_or_amfi_code: code,
        isin: null,
        name: newAsset.name.trim(),
        amc_or_issuer: null,
        equity_pct: newAsset.equity_pct,
        debt_pct: newAsset.debt_pct,
        gold_pct: 0,
        metadata_json: null,
      });
    }
    setNewTx({ ...newTx, asset_id: target.id });
    const cls = target.asset_class;
    setNewAsset({ asset_class: "MF", symbol_or_amfi_code: "", name: "", equity_pct: 100, debt_pct: 0 });
    setAmfiResults([]);
    await load();
    await runSyncForAssetClass(cls);
  };

  const handleAddTx = async (e: React.FormEvent) => {
    e.preventDefault();
    setTxErr(null);
    const hid = selectedHolderId ?? newTx.holder_id;
    const aid = newTx.asset_id || assets.find((a) => a.asset_class !== "BENCHMARK")?.id;
    if (!hid) {
      setTxErr("Please select which PAN holder this transaction belongs to.");
      return;
    }
    if (!aid) return;
    const u = Number(newTx.units || 0);
    const p = Number(newTx.nav_or_price || 0);
    const amt = Number(newTx.amount || u * p);
    await createTransaction({
      holder_id: hid,
      asset_id: aid,
      folio_or_ref: newTx.folio_or_ref,
      date: newTx.date,
      type: newTx.type,
      units: u,
      nav_or_price: p,
      amount: amt,
      charges: 0,
      notes: newTx.notes || null,
    });
    const matchedAsset = assets.find((a) => a.id === aid);
    setNewTx({ ...newTx, units: "", nav_or_price: "", amount: "", notes: "" });
    await load();
    await runSyncForAssetClass(matchedAsset?.asset_class);
  };

  const blur = privacyMode ? "privacy-blur" : "";

  const columns = React.useMemo<ColumnDef<MfHolding, unknown>[]>(
    () => [
      {
        accessorKey: "scheme_name",
        header: "Scheme / Folio",
        cell: ({ row }) => (
          <div>
            <div className="flex items-center gap-1.5">
              <span className="font-medium max-w-[260px] truncate">{row.original.scheme_name}</span>
              {row.original.asset_class === "EQUITY" && <Badge variant="outline">EQUITY</Badge>}
            </div>
            <div className="text-[10px] text-[var(--muted-foreground)]">
              {row.original.holder_name} &bull; Folio {row.original.folio || "—"} &bull; {row.original.amfi_code}
            </div>
          </div>
        ),
      },
      { accessorKey: "last_txn_date", header: "Last Txn", cell: ({ getValue }) => formatDateIN(String(getValue())) },
      { accessorKey: "units", header: "Units", cell: ({ getValue }) => <span className={cn("font-mono-num", blur)}>{Number(getValue()).toFixed(3)}</span> },
      {
        accessorKey: "latest_nav",
        header: "Latest NAV",
        cell: ({ row }) => (
          <div>
            <div className="font-mono-num">₹{row.original.latest_nav.toFixed(2)}</div>
            <div className="text-[10px] text-[var(--muted-foreground)]">{formatDateIN(row.original.latest_nav_date)}</div>
          </div>
        ),
      },
      { accessorKey: "invested_amount", header: "Invested Amount", cell: ({ getValue }) => <span className={cn("font-mono-num", blur)}>{formatINR(Number(getValue()))}</span> },
      {
        accessorKey: "unrealized_gain",
        header: viewMode === "exited" ? "Realized Gain" : "Unrealized Gain",
        cell: ({ row }) => {
          const val = viewMode === "exited" ? row.original.realized_gain : row.original.unrealized_gain;
          return <span className={cn("font-mono-num", val >= 0 ? "text-emerald-500" : "text-rose-500", blur)}>{formatINR(val, { showSign: true })}</span>;
        },
      },
      { accessorKey: "current_value", header: "Current Value", cell: ({ getValue }) => <span className={cn("font-mono-num font-semibold", blur)}>{formatINR(Number(getValue()))}</span> },
      {
        accessorKey: "xirr_pct",
        header: viewMode === "exited" ? "All-Time XIRR" : "Return / XIRR",
        cell: ({ row }) => {
          const x = viewMode === "exited" ? row.original.all_time_xirr_pct : row.original.xirr_pct;
          return (
            <div>
              <span className={cn("font-mono-num", (x ?? 0) >= 0 ? "text-emerald-500" : "text-rose-500")}>
                {row.original.is_short_duration
                  ? `${formatPercent(row.original.absolute_return_pct)} (Abs)`
                  : formatPercent(x)}
              </span>
              {row.original.is_short_duration && x !== null && (
                <div className="text-[10px] text-[var(--muted-foreground)]">&lt;1Y &bull; XIRR {formatPercent(x)}</div>
              )}
            </div>
          );
        },
      },
      {
        accessorKey: "equity_pct",
        header: "Eq / Debt %",
        cell: ({ row }) => {
          const g = row.original.gold_pct ?? 0;
          const taxTag =
            row.original.tax_classification === "DEBT_SPECIFIED"
              ? "Sec 50AA"
              : row.original.tax_classification === "NON_DEBT_24M"
                ? "24M Non-Eq"
                : null;
          return (
            <div className="text-right font-mono-num text-[var(--muted-foreground)]">
              <div>
                {row.original.equity_pct}% / {row.original.debt_pct}%{g > 0 ? ` / ${g}%G` : ""}
              </div>
              {(taxTag || row.original.is_custom_allocation) && (
                <div className="text-[10px]">
                  {taxTag}
                  {taxTag && row.original.is_custom_allocation ? " • " : ""}
                  {row.original.is_custom_allocation ? "Custom" : ""}
                </div>
              )}
            </div>
          );
        },
      },
      {
        id: "edit_asset",
        header: "Edit",
        cell: ({ row }) => (
          <Button
            size="icon"
            variant="ghost"
            aria-label={`Edit ${row.original.scheme_name}`}
            onClick={(e) => {
              e.stopPropagation();
              const found = assets.find((a) => a.id === row.original.asset_id);
              if (found) setEditingAsset(found);
            }}
          >
            <Pencil className="h-3.5 w-3.5" />
          </Button>
        ),
      },
    ],
    [assets, blur, viewMode],
  );

  const txCols = React.useMemo<ColumnDef<TransactionItem, unknown>[]>(
    () => [
      { accessorKey: "date", header: "Date", cell: ({ getValue }) => formatDateIN(String(getValue())) },
      { accessorKey: "holder_name", header: "Holder" },
      { accessorKey: "asset_name", header: "Asset", cell: ({ row }) => <div className="max-w-[220px] truncate">{row.original.asset_name}</div> },
      { accessorKey: "type", header: "Type", cell: ({ getValue }) => <Badge variant="outline">{String(getValue())}</Badge> },
      { accessorKey: "units", header: "Units", cell: ({ getValue }) => <span className={cn("font-mono-num", blur)}>{Number(getValue()).toFixed(3)}</span> },
      { accessorKey: "nav_or_price", header: "Price", cell: ({ getValue }) => <span className="font-mono-num">₹{Number(getValue()).toFixed(2)}</span> },
      { accessorKey: "amount", header: "Amount", cell: ({ getValue }) => <span className={cn("font-mono-num", blur)}>{formatINR(Number(getValue()))}</span> },
      {
        id: "actions",
        header: "",
        cell: ({ row }) => (
          <div className="flex items-center gap-1">
            <Button
              size="icon"
              variant="ghost"
              onClick={(e) => {
                e.stopPropagation();
                setEditingTx(row.original);
              }}
            >
              <Pencil className="h-3.5 w-3.5" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              onClick={(e) => {
                e.stopPropagation();
                deleteTransaction(row.original.id).then(load);
              }}
            >
              <Trash2 className="h-3.5 w-3.5 text-rose-500" />
            </Button>
          </div>
        ),
      },
    ],
    [blur, load],
  );

  const mfChartOption = React.useMemo(() => {
    const pts = mfTimeline;
    const fv = (n: number) => (privacyMode ? "•••••" : formatINR(n));
    const series: Array<Record<string, unknown>> = [
      {
        name: "Market Value",
        type: "line" as const,
        showSymbol: false,
        smooth: true,
        lineStyle: { width: 2.2, color: "#10b981" },
        itemStyle: { color: "#10b981" },
        areaStyle: { opacity: 0.2, color: "#10b981" },
        data: pts.map((p) => p.current_value),
      },
    ];
    if (showCostOverlay) {
      series.push({
        name: "Invested Cost",
        type: "line" as const,
        showSymbol: false,
        smooth: true,
        lineStyle: { type: "dashed" as const, width: 1.8, color: "#94a3b8" },
        itemStyle: { color: "#94a3b8" },
        data: pts.map((p) => p.invested),
      });
    }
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
          const pct = pt.invested > 0 ? (gain / pt.invested) * 100 : 0;
          return [
            `<div style="font-weight:600;margin-bottom:4px">${formatDateIN(pt.date)}</div>`,
            `<div><span style="color:#10b981">●</span> Market Value: <b>${fv(pt.current_value)}</b></div>`,
            `<div><span style="color:#94a3b8">●</span> Invested Cost: <b>${fv(pt.invested)}</b></div>`,
            `<div>Gain: <b>${privacyMode ? "•••••" : `${formatINR(gain, { showSign: true })} (${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%)`}</b></div>`,
          ].join("");
        },
      },
      legend: { top: 0, textStyle: { fontSize: 11 } },
      grid: { left: 56, right: 16, top: 32, bottom: 28 },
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
  }, [mfTimeline, showCostOverlay, privacyMode]);

  return (
    <AppShell onDataMutated={load}>
      {mfSummary && (
        <div className="grid grid-cols-2 gap-2.5 sm:gap-4 lg:grid-cols-4">
          <Card>
            <CardHeader className="pb-1">
              <CardDescription>Total Invested (Active)</CardDescription>
              <CardTitle className={cn("font-mono-num text-lg sm:text-2xl truncate", blur)}>
                {formatINR(mfSummary.total_invested)}
              </CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-[var(--muted-foreground)]">
              Across {activeGroups.length || holdings.filter((h) => !h.is_exited).length} active schemes
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-1">
              <CardDescription>Current Value &amp; 1D Change</CardDescription>
              <CardTitle className={cn("font-mono-num text-lg sm:text-2xl text-emerald-500 truncate", blur)}>
                {formatINR(mfSummary.total_current_value)}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-1.5 text-xs">
              <div className="flex items-center justify-between text-[var(--muted-foreground)]">
                <span>Unrealized</span>
                <span
                  className={cn(
                    "font-mono-num inline-flex items-center gap-1 font-medium",
                    mfSummary.unrealized_gain >= 0 ? "text-emerald-500" : "text-rose-500",
                    blur,
                  )}
                >
                  {mfSummary.unrealized_gain >= 0 ? <TrendingUp className="h-3.5 w-3.5" /> : <TrendingDown className="h-3.5 w-3.5" />}
                  {formatINRCompact(mfSummary.unrealized_gain, true)}
                </span>
              </div>
              <div className="flex items-center justify-between border-t border-[var(--border)]/60 pt-1 text-[var(--muted-foreground)]">
                <span>1D Change</span>
                <span
                  className={cn(
                    "font-mono-num font-medium",
                    mfSummary.value_1d_change > 0
                      ? "text-emerald-500"
                      : mfSummary.value_1d_change < 0
                        ? "text-rose-500"
                        : "text-[var(--muted-foreground)]",
                    blur,
                  )}
                >
                  {formatINRCompact(mfSummary.value_1d_change, true)}
                  {mfSummary.value_1d_change_pct != null ? ` (${formatPercent(mfSummary.value_1d_change_pct)})` : ""}
                </span>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-1">
              <CardDescription>Total Return (Unrealized + Realized)</CardDescription>
              <CardTitle
                className={cn(
                  "font-mono-num text-lg sm:text-2xl truncate",
                  mfSummary.unrealized_gain + mfSummary.realized_gain >= 0 ? "text-emerald-500" : "text-rose-500",
                  blur,
                )}
              >
                {formatINR(mfSummary.unrealized_gain + mfSummary.realized_gain, { showSign: true })}
              </CardTitle>
            </CardHeader>
            <CardContent className="flex items-center justify-between text-xs text-[var(--muted-foreground)]">
              <span>Realized (All-Time)</span>
              <span
                className={cn(
                  "font-mono-num font-medium",
                  mfSummary.realized_gain >= 0 ? "text-emerald-500" : "text-rose-500",
                  blur,
                )}
              >
                {formatINRCompact(mfSummary.realized_gain, true)}
              </span>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-1">
              <CardDescription>MF Portfolio XIRR (Current / All-Time)</CardDescription>
              <CardTitle
                className={cn(
                  "font-mono-num text-lg sm:text-2xl",
                  (mfSummary.current_xirr_pct ?? 0) >= 0 ? "text-emerald-500" : "text-rose-500",
                )}
              >
                {formatPercent(mfSummary.current_xirr_pct)}
              </CardTitle>
            </CardHeader>
            <CardContent className="flex items-center justify-between text-xs text-[var(--muted-foreground)]">
              <span>All-Time XIRR</span>
              <span className="font-mono-num font-medium text-[var(--foreground)]">
                {formatPercent(mfSummary.all_time_xirr_pct)}
              </span>
            </CardContent>
          </Card>
        </div>
      )}

      {mfTimeline.length > 1 && (
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-2">
            <div>
              <CardTitle className="text-base">Mutual Funds Portfolio Timeline</CardTitle>
              <CardDescription className="flex flex-wrap items-center gap-2 pt-0.5">
                <span>Invested Amount vs. Market Value across {mfTimeframe} window</span>
                {mfTimelineStats && (
                  <>
                    <Badge
                      variant={mfTimelineStats.value_change >= 0 ? "emerald" : "rose"}
                      className={cn("font-mono-num text-[11px]", blur)}
                    >
                      {mfTimeframe} Change: {formatINRCompact(mfTimelineStats.value_change, true)}
                      {mfTimelineStats.value_change_pct != null ? ` (${formatPercent(mfTimelineStats.value_change_pct)})` : ""}
                    </Badge>
                    {mfTimelineStats.window_xirr_pct != null && (
                      <Badge variant="outline" className="font-mono-num text-[11px]">
                        {mfTimeframe} XIRR: {formatPercent(mfTimelineStats.window_xirr_pct)}
                      </Badge>
                    )}
                  </>
                )}
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="sm"
                variant={showCostOverlay ? "secondary" : "outline"}
                onClick={() => updatePrefs({ mf_cost_overlay: !showCostOverlay })}
              >
                Cost Overlay
              </Button>
              {MF_TIMEFRAMES.map((tf) => (
                <Button
                  key={tf}
                  size="sm"
                  variant={mfTimeframe === tf ? "default" : "outline"}
                  onClick={() => updatePrefs({ mf_timeframe: tf })}
                >
                  {tf}
                </Button>
              ))}
            </div>
          </CardHeader>
          <CardContent>
            <EChartBox option={mfChartOption} height={300} />
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle>Mutual Fund Holdings &amp; Unified Ledger</CardTitle>
            <CardDescription>Click any scheme row to open Invested Amount vs. Market Value, NAV vs. Benchmark &amp; PME deep-dive</CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="sm" variant={viewMode === "active" ? "default" : "outline"} onClick={() => setViewMode("active")}>
              Active ({activeGroups.length || holdings.filter((h) => !h.is_exited).length}
              {activeGroups.length > 0 && holdings.filter((h) => !h.is_exited).length > activeGroups.length
                ? ` funds • ${holdings.filter((h) => !h.is_exited).length} folios`
                : ""}
              )
            </Button>
            <Button size="sm" variant={viewMode === "exited" ? "default" : "outline"} onClick={() => setViewMode("exited")}>
              Exited ({exitedGroups.length || holdings.filter((h) => h.is_exited).length})
            </Button>
            <Button size="sm" variant={viewMode === "ledger" ? "default" : "outline"} onClick={() => setViewMode("ledger")}>
              {txsLoading ? "Transaction Ledger..." : txs.length > 0 ? `Transaction Ledger (${txs.length})` : "Transaction Ledger"}
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {editingAsset && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await updateAsset(editingAsset.id, {
                  symbol_or_amfi_code: editingAsset.symbol_or_amfi_code.trim(),
                  name: editingAsset.name.trim(),
                  equity_pct: editingAsset.equity_pct,
                  debt_pct: editingAsset.debt_pct,
                  gold_pct: editingAsset.gold_pct,
                  tax_classification: editingAsset.tax_classification ?? null,
                  is_custom_allocation: true,
                });
                const cls = editingAsset.asset_class;
                setEditingAsset(null);
                await load();
                await runSyncForAssetClass(cls);
              }}
              className="mb-4 space-y-2 rounded-lg border border-emerald-500/40 bg-emerald-500/5 p-3 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-emerald-400">
                  Edit Asset Split &amp; Tax Bucket
                </span>
                <div className="flex items-center gap-2">
                  <Badge variant={editingAsset.is_custom_allocation ? "amber" : "emerald"}>
                    {editingAsset.is_custom_allocation ? "Custom Locked" : "Auto-Synced (SEBI / Holdings)"}
                  </Badge>
                  {editingAsset.is_custom_allocation && editingAsset.asset_class === "MF" && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={async () => {
                        const updated = await updateAsset(editingAsset.id, { is_custom_allocation: false });
                        setEditingAsset(updated);
                        await load();
                      }}
                    >
                      Re-sync Auto Split
                    </Button>
                  )}
                </div>
              </div>
              <div className="grid gap-2 sm:grid-cols-8">
                <input
                  value={editingAsset.symbol_or_amfi_code}
                  onChange={(e) => setEditingAsset({ ...editingAsset, symbol_or_amfi_code: e.target.value })}
                  placeholder="AMFI Code / Symbol"
                  className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                />
                <input
                  value={editingAsset.name}
                  onChange={(e) => setEditingAsset({ ...editingAsset, name: e.target.value })}
                  placeholder="Asset Name"
                  className="h-8 sm:col-span-2 rounded border border-[var(--border)] bg-[var(--background)] px-2"
                />
                <input
                  type="number"
                  step="any"
                  value={editingAsset.equity_pct}
                  onChange={(e) => setEditingAsset({ ...editingAsset, equity_pct: Number(e.target.value) })}
                  placeholder="Eq %"
                  title="Equity %"
                  className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                />
                <input
                  type="number"
                  step="any"
                  value={editingAsset.debt_pct}
                  onChange={(e) => setEditingAsset({ ...editingAsset, debt_pct: Number(e.target.value) })}
                  placeholder="Debt %"
                  title="Debt %"
                  className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                />
                <input
                  type="number"
                  step="any"
                  value={editingAsset.gold_pct}
                  onChange={(e) => setEditingAsset({ ...editingAsset, gold_pct: Number(e.target.value) })}
                  placeholder="Gold %"
                  title="Gold %"
                  className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                />
                <select
                  value={editingAsset.tax_classification ?? ""}
                  onChange={(e) =>
                    setEditingAsset({
                      ...editingAsset,
                      tax_classification: (e.target.value || null) as AssetItem["tax_classification"],
                    })
                  }
                  title="Indian Capital Gains Tax Bucket"
                  className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2"
                >
                  <option value="EQUITY_65">Equity (≥65% — 12M)</option>
                  <option value="NON_DEBT_24M">Intl / Gold / 24M</option>
                  <option value="DEBT_SPECIFIED">Debt / Sec 50AA</option>
                </select>
                <div className="flex gap-1">
                  <Button type="submit" size="sm" disabled={syncing}>Save &amp; Sync</Button>
                  <Button type="button" size="sm" variant="outline" onClick={() => setEditingAsset(null)}>Cancel</Button>
                </div>
              </div>
            </form>
          )}
          {editingTx && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await updateTransaction(editingTx.id, {
                  date: editingTx.date,
                  type: editingTx.type,
                  units: editingTx.units,
                  nav_or_price: editingTx.nav_or_price,
                  amount: editingTx.amount,
                  notes: editingTx.notes,
                });
                const cls = editingTx.asset_class;
                setEditingTx(null);
                await load();
                await runSyncForAssetClass(cls);
              }}
              className="mb-4 grid gap-2 sm:grid-cols-6 rounded-lg border border-emerald-500/40 bg-emerald-500/5 p-3 text-xs"
            >
              <DateInput value={editingTx.date} onChange={(v) => setEditingTx({ ...editingTx, date: v })} />
              <input value={editingTx.type} onChange={(e) => setEditingTx({ ...editingTx, type: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2" />
              <input type="number" step="any" value={editingTx.units} onChange={(e) => setEditingTx({ ...editingTx, units: Number(e.target.value) })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
              <input type="number" step="any" value={editingTx.nav_or_price} onChange={(e) => setEditingTx({ ...editingTx, nav_or_price: Number(e.target.value) })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
              <input type="number" step="any" value={editingTx.amount} onChange={(e) => setEditingTx({ ...editingTx, amount: Number(e.target.value) })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
              <div className="flex gap-1">
                <Button type="submit" size="sm">Save</Button>
                <Button type="button" size="sm" variant="outline" onClick={() => setEditingTx(null)}>Cancel</Button>
              </div>
            </form>
          )}
          {viewMode === "ledger" ? (
            <DataTable
              data={txs}
              columns={txCols}
              searchPlaceholder="Search transactions by asset, holder, or type..."
              exportFilename="koshx-transactions.csv"
            />
          ) : !groupByScheme || schemeGroups.length === 0 ? (
            <div className="space-y-3">
              {schemeGroups.length > 0 && (
                <div className="flex items-center justify-end">
                  <div className="inline-flex rounded-lg border border-[var(--border)] p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setGroupByScheme(true)}
                      className={cn(
                        "inline-flex items-center gap-1 rounded-md px-2.5 py-1 cursor-pointer",
                        groupByScheme ? "bg-emerald-500/15 text-emerald-400 font-medium" : "text-[var(--muted-foreground)]",
                      )}
                    >
                      <Layers className="h-3.5 w-3.5" /> Grouped by Fund
                    </button>
                    <button
                      type="button"
                      onClick={() => setGroupByScheme(false)}
                      className={cn(
                        "inline-flex items-center gap-1 rounded-md px-2.5 py-1 cursor-pointer",
                        !groupByScheme ? "bg-emerald-500/15 text-emerald-400 font-medium" : "text-[var(--muted-foreground)]",
                      )}
                    >
                      <List className="h-3.5 w-3.5" /> Flat Folios
                    </button>
                  </div>
                </div>
              )}
              <DataTable
                data={filtered}
                columns={columns}
                searchPlaceholder="Search scheme, AMC, folio, or PAN..."
                exportFilename={viewMode === "exited" ? "koshx-mf-exited.csv" : "koshx-mf-active.csv"}
                onRowClick={(row) => router.push(`/mutual-funds/${row.asset_id}`)}
                stickyFirstColumn
              />
            </div>
          ) : (
            <div className="space-y-3">
              {/* Grouped Table Toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="relative w-full max-w-xs">
                  <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-[var(--muted-foreground)]" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search scheme, AMC, folio, or family member..."
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] pl-9 pr-3 text-xs outline-none focus:border-emerald-500"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {multiFolioKeys.length > 0 && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        if (allExpanded) setExpandedAssets(new Set());
                        else setExpandedAssets(new Set(multiFolioKeys));
                      }}
                    >
                      {allExpanded ? "Collapse All" : `Expand All (${multiFolioKeys.length})`}
                    </Button>
                  )}
                  <div className="inline-flex rounded-lg border border-[var(--border)] p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setGroupByScheme(true)}
                      className={cn(
                        "inline-flex items-center gap-1 rounded-md px-2.5 py-1 cursor-pointer",
                        groupByScheme ? "bg-emerald-500/15 text-emerald-400 font-medium" : "text-[var(--muted-foreground)]",
                      )}
                    >
                      <Layers className="h-3.5 w-3.5" /> Grouped by Fund
                    </button>
                    <button
                      type="button"
                      onClick={() => setGroupByScheme(false)}
                      className={cn(
                        "inline-flex items-center gap-1 rounded-md px-2.5 py-1 cursor-pointer",
                        !groupByScheme ? "bg-emerald-500/15 text-emerald-400 font-medium" : "text-[var(--muted-foreground)]",
                      )}
                    >
                      <List className="h-3.5 w-3.5" /> Flat Folios
                    </button>
                  </div>
                  <Button variant="outline" size="sm" onClick={exportGroupedCsv}>
                    <Download className="h-3.5 w-3.5" />
                    Export CSV
                  </Button>
                </div>
              </div>

              {/* Grouped Accordion Table */}
              <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="bg-[var(--muted)]/60 text-[var(--muted-foreground)]">
                    <tr className="border-b border-[var(--border)]">
                      {(
                        [
                          ["scheme_name", "Scheme / Family Folios", "text-left"],
                          ["last_txn_date", "Last Txn", "text-left"],
                          ["units", "Units", "text-right"],
                          ["latest_nav", "Latest NAV", "text-right"],
                          ["invested_amount", "Invested Amount", "text-right"],
                          ["unrealized_gain", viewMode === "exited" ? "Realized Gain" : "Unrealized Gain", "text-right"],
                          ["current_value", "Current Value", "text-right"],
                          ["xirr_pct", viewMode === "exited" ? "All-Time XIRR" : "Return / XIRR", "text-right"],
                        ] as const
                      ).map(([k, label, align]) => (
                        <th key={k} className={cn("whitespace-nowrap px-3 py-2.5 font-medium", align)}>
                          <button
                            type="button"
                            onClick={() => toggleSort(k)}
                            className="inline-flex items-center gap-1 hover:text-[var(--foreground)] cursor-pointer"
                          >
                            {label}
                            <ArrowUpDown className={cn("h-3 w-3", sortKey === k ? "text-emerald-400 opacity-100" : "opacity-50")} />
                          </button>
                        </th>
                      ))}
                      <th className="whitespace-nowrap px-3 py-2.5 font-medium text-right">Eq / Debt %</th>
                      <th className="whitespace-nowrap px-3 py-2.5 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {visibleGroups.length === 0 ? (
                      <tr>
                        <td colSpan={10} className="px-4 py-8 text-center text-[var(--muted-foreground)]">
                          No matching schemes found.
                        </td>
                      </tr>
                    ) : (
                      visibleGroups.map((grp) => {
                        const gKey = `${grp.asset_id}-${grp.is_exited ? "ex" : "ac"}`;
                        const qLower = searchQuery.trim().toLowerCase();
                        const matchedChildDuringSearch =
                          Boolean(qLower) &&
                          !grp.scheme_name.toLowerCase().includes(qLower) &&
                          grp.folios.some(
                            (f) =>
                              f.holder_name.toLowerCase().includes(qLower) ||
                              f.holder_pan.toLowerCase().includes(qLower) ||
                              f.folio.toLowerCase().includes(qLower),
                          );
                        const hasMultiple = grp.folio_count > 1;
                        const isExpanded = hasMultiple && (expandedAssets.has(gKey) || matchedChildDuringSearch);
                        const gainVal = viewMode === "exited" ? grp.realized_gain : grp.unrealized_gain;
                        const xirrVal = viewMode === "exited" ? grp.all_time_xirr_pct : grp.xirr_pct;

                        return (
                          <React.Fragment key={gKey}>
                            <tr
                              onClick={() => {
                                if (hasMultiple) toggleGroupExpand(gKey);
                                else router.push(`/mutual-funds/${grp.asset_id}`);
                              }}
                              className="hover:bg-[var(--muted)]/40 cursor-pointer transition-colors"
                            >
                              <td className="px-3 py-2.5 max-w-[340px]">
                                <div className="flex items-start gap-2">
                                  <span className="mt-0.5 text-[var(--muted-foreground)] shrink-0">
                                    {hasMultiple ? (
                                      isExpanded ? (
                                        <ChevronDown className="h-4 w-4 text-emerald-400" />
                                      ) : (
                                        <ChevronRight className="h-4 w-4" />
                                      )
                                    ) : (
                                      <span className="inline-block w-4" />
                                    )}
                                  </span>
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-1.5">
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          router.push(`/mutual-funds/${grp.asset_id}`);
                                        }}
                                        className="font-medium text-left hover:text-emerald-400 hover:underline truncate cursor-pointer"
                                        title={`Open Deep Dive for ${grp.scheme_name}`}
                                      >
                                        {grp.scheme_name}
                                      </button>
                                      {grp.asset_class === "EQUITY" && <Badge variant="outline">EQUITY</Badge>}
                                    </div>
                                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--muted-foreground)]">
                                      {hasMultiple ? (
                                        <>
                                          <Badge variant="emerald">
                                            {grp.holder_count} {grp.holder_count === 1 ? "member" : "members"} • {grp.folio_count} folios
                                          </Badge>
                                          <span className="font-mono-num">{grp.amfi_code}</span>
                                          {grp.portfolio_weight_pct ? <span>• {grp.portfolio_weight_pct.toFixed(1)}% weight</span> : null}
                                        </>
                                      ) : (
                                        <>
                                          <span>{grp.folios[0]?.holder_name}</span>
                                          <span>• Folio {grp.folios[0]?.folio || "—"}</span>
                                          <span className="font-mono-num">• {grp.amfi_code}</span>
                                          {grp.portfolio_weight_pct ? <span>• {grp.portfolio_weight_pct.toFixed(1)}% weight</span> : null}
                                        </>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              </td>
                              <td className="px-3 py-2.5 whitespace-nowrap text-[var(--muted-foreground)]">
                                {formatDateIN(grp.last_txn_date)}
                              </td>
                              <td className={cn("px-3 py-2.5 text-right font-mono-num whitespace-nowrap", blur)}>
                                {grp.units.toFixed(3)}
                              </td>
                              <td className="px-3 py-2.5 text-right whitespace-nowrap">
                                <div className="font-mono-num">₹{grp.latest_nav.toFixed(2)}</div>
                                <div className="text-[10px] text-[var(--muted-foreground)]">{formatDateIN(grp.latest_nav_date)}</div>
                              </td>
                              <td className={cn("px-3 py-2.5 text-right font-mono-num whitespace-nowrap", blur)}>
                                {formatINR(grp.invested_amount)}
                              </td>
                              <td className="px-3 py-2.5 text-right whitespace-nowrap">
                                <div className={cn("font-mono-num", gainVal >= 0 ? "text-emerald-500" : "text-rose-500", blur)}>
                                  {formatINR(gainVal, { showSign: true })}
                                </div>
                                {viewMode !== "exited" && grp.invested_amount > 0 && (
                                  <div className={cn("text-[10px] font-mono-num", grp.absolute_return_pct >= 0 ? "text-emerald-500/80" : "text-rose-500/80")}>
                                    {formatPercent(grp.absolute_return_pct)}
                                  </div>
                                )}
                              </td>
                              <td className={cn("px-3 py-2.5 text-right font-mono-num font-semibold whitespace-nowrap", blur)}>
                                {formatINR(grp.current_value)}
                              </td>
                              <td className="px-3 py-2.5 text-right whitespace-nowrap">
                                <span className={cn("font-mono-num font-medium", (xirrVal ?? 0) >= 0 ? "text-emerald-500" : "text-rose-500")}>
                                  {grp.is_short_duration
                                    ? `${formatPercent(grp.absolute_return_pct)} (Abs)`
                                    : formatPercent(xirrVal)}
                                </span>
                                {grp.is_short_duration && xirrVal !== null && (
                                  <div className="text-[10px] text-[var(--muted-foreground)]">&lt;1Y &bull; XIRR {formatPercent(xirrVal)}</div>
                                )}
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono-num text-[var(--muted-foreground)] whitespace-nowrap">
                                <div>
                                  {grp.equity_pct}% / {grp.debt_pct}%{(grp.gold_pct ?? 0) > 0 ? ` / ${grp.gold_pct}%G` : ""}
                                </div>
                                {(grp.tax_classification === "DEBT_SPECIFIED" ||
                                  grp.tax_classification === "NON_DEBT_24M" ||
                                  grp.is_custom_allocation) && (
                                  <div className="text-[10px]">
                                    {grp.tax_classification === "DEBT_SPECIFIED"
                                      ? "Sec 50AA"
                                      : grp.tax_classification === "NON_DEBT_24M"
                                        ? "24M Non-Eq"
                                        : ""}
                                    {grp.tax_classification !== "EQUITY_65" && grp.is_custom_allocation ? " • " : ""}
                                    {grp.is_custom_allocation ? "Custom" : ""}
                                  </div>
                                )}
                              </td>
                              <td className="px-3 py-2.5 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                                <div className="inline-flex items-center gap-0.5">
                                  <Button
                                    size="icon"
                                    variant="ghost"
                                    title="Scheme Deep Dive & Benchmark PME"
                                    onClick={() => router.push(`/mutual-funds/${grp.asset_id}`)}
                                  >
                                    <ExternalLink className="h-3.5 w-3.5 text-emerald-400" />
                                  </Button>
                                  <Button
                                    size="icon"
                                    variant="ghost"
                                    aria-label={`Edit ${grp.scheme_name}`}
                                    onClick={() => {
                                      const found = assets.find((a) => a.id === grp.asset_id);
                                      if (found) setEditingAsset(found);
                                    }}
                                  >
                                    <Pencil className="h-3.5 w-3.5" />
                                  </Button>
                                </div>
                              </td>
                            </tr>

                            {isExpanded &&
                              grp.folios.map((folioRow) => {
                                const fGain = viewMode === "exited" ? folioRow.realized_gain : folioRow.unrealized_gain;
                                const fXirr = viewMode === "exited" ? folioRow.all_time_xirr_pct : folioRow.xirr_pct;
                                const sharePct =
                                  grp.current_value > 0
                                    ? (folioRow.current_value / grp.current_value) * 100
                                    : grp.units > 0
                                      ? (folioRow.units / grp.units) * 100
                                      : 0;
                                return (
                                  <tr
                                    key={`${folioRow.holder_id}-${folioRow.folio}`}
                                    onClick={() => router.push(`/mutual-funds/${grp.asset_id}`)}
                                    className="bg-[var(--muted)]/20 hover:bg-[var(--muted)]/40 cursor-pointer transition-colors"
                                  >
                                    <td className="py-2 pl-9 pr-3 border-l-2 border-emerald-500/40">
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <span className="font-medium text-[var(--foreground)]">{folioRow.holder_name}</span>
                                        <Badge variant="outline" className="font-mono-num text-[10px] py-0">
                                          {folioRow.holder_pan}
                                        </Badge>
                                      </div>
                                      <div className="text-[10px] text-[var(--muted-foreground)] font-mono-num">
                                        Folio {folioRow.folio || "—"}
                                        {sharePct > 0 ? ` • ${sharePct.toFixed(1)}% of scheme` : ""}
                                      </div>
                                    </td>
                                    <td className="px-3 py-2 text-[var(--muted-foreground)] whitespace-nowrap">
                                      {formatDateIN(folioRow.last_txn_date)}
                                    </td>
                                    <td className={cn("px-3 py-2 text-right font-mono-num text-[var(--muted-foreground)] whitespace-nowrap", blur)}>
                                      {folioRow.units.toFixed(3)}
                                    </td>
                                    <td className="px-3 py-2 text-right text-[var(--muted-foreground)] whitespace-nowrap">—</td>
                                    <td className={cn("px-3 py-2 text-right font-mono-num whitespace-nowrap", blur)}>
                                      {formatINR(folioRow.invested_amount)}
                                    </td>
                                    <td className={cn("px-3 py-2 text-right font-mono-num whitespace-nowrap", fGain >= 0 ? "text-emerald-500" : "text-rose-500", blur)}>
                                      {formatINR(fGain, { showSign: true })}
                                    </td>
                                    <td className={cn("px-3 py-2 text-right font-mono-num whitespace-nowrap", blur)}>
                                      {formatINR(folioRow.current_value)}
                                    </td>
                                    <td className="px-3 py-2 text-right whitespace-nowrap">
                                      <span className={cn("font-mono-num", (fXirr ?? 0) >= 0 ? "text-emerald-500" : "text-rose-500")}>
                                        {folioRow.is_short_duration
                                          ? `${formatPercent(folioRow.absolute_return_pct)} (Abs)`
                                          : formatPercent(fXirr)}
                                      </span>
                                    </td>
                                    <td className="px-3 py-2 text-right text-[var(--muted-foreground)]">—</td>
                                    <td className="px-3 py-2 text-right">
                                      <ExternalLink className="inline h-3 w-3 text-[var(--muted-foreground)]" />
                                    </td>
                                  </tr>
                                );
                              })}
                          </React.Fragment>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle>CAS Importer (PDF, CAMS/KFintech CSV &amp; casparser JSON)</CardTitle>
            <CardDescription>
              Extracts PAN holders, deduplicates against your existing ledger (re-uploads skip duplicates without recomputing history), and applies sign rules.
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="password"
              value={pdfPassword}
              onChange={(e) => setPdfPassword(e.target.value)}
              placeholder="PDF Password (if encrypted)"
              className="h-8 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs"
            />
            <input ref={fileRef} type="file" accept=".pdf,.json,.csv" className="hidden" onChange={handleCasUpload} />
            <Button size="sm" onClick={() => fileRef.current?.click()} disabled={uploading}>
              <Upload className="h-3.5 w-3.5" />
              {uploading ? `Importing (${importProgress?.percent ?? 0}%)...` : "Upload CAS (PDF / JSON / CSV)"}
            </Button>
            <Button size="sm" variant="outline" onClick={() => setShowAdd(!showAdd)}>
              <Plus className="h-3.5 w-3.5" />
              Add Manual Asset / Txn
            </Button>
          </div>
        </CardHeader>
        {(uploading && importProgress) && (
          <CardContent className="space-y-2 pt-0">
            <div className="flex items-center justify-between text-xs">
              <div className="flex items-center gap-2">
                <Badge variant="amber">{importProgress.stage}</Badge>
                <span className="text-[var(--muted-foreground)]">{importProgress.message}</span>
              </div>
              <span className="font-mono-num font-semibold text-emerald-500">
                {importProgress.percent}%
                {importProgress.total > 0 ? ` (${importProgress.processed.toLocaleString("en-IN")}/${importProgress.total.toLocaleString("en-IN")})` : ""}
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--muted)]">
              <div
                className="h-full bg-emerald-500 transition-all duration-300"
                style={{ width: `${Math.max(4, importProgress.percent)}%` }}
              />
            </div>
          </CardContent>
        )}
        {importResult && (
          <CardContent className="space-y-2">
            <Badge variant={importResult.warnings.length > 0 ? "amber" : "emerald"}>
              {importResult.text}
            </Badge>
            {importResult.warnings.map((w, idx) => (
              <p key={idx} className="text-xs text-amber-500">
                {w}
              </p>
            ))}
          </CardContent>
        )}
      </Card>

      <SyncProgressBanner job={syncJob} active={syncing} />

      {showAdd && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>Add Mutual Fund / Direct Equity / NPS Asset</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              <div className="flex gap-2">
                <input
                  value={amfiQuery}
                  onChange={(e) => setAmfiQuery(e.target.value)}
                  placeholder="Search AMFI fund by name (e.g. Parag Parikh)"
                  className="h-8 flex-1 rounded border border-[var(--border)] bg-[var(--background)] px-2.5"
                />
                <Button size="sm" variant="outline" type="button" onClick={handleSearchAmfi}>
                  <Search className="h-3.5 w-3.5" /> Search AMFI
                </Button>
              </div>
              {amfiResults.length > 0 && (
                <div className="max-h-32 overflow-y-auto rounded border border-[var(--border)] divide-y divide-[var(--border)]">
                  {amfiResults.map((r) => (
                    <button
                      key={r.schemeCode}
                      type="button"
                      onClick={() => {
                        setNewAsset({ ...newAsset, asset_class: "MF", symbol_or_amfi_code: r.schemeCode, name: r.schemeName });
                        setAmfiResults([]);
                      }}
                      className="w-full text-left px-2.5 py-1.5 hover:bg-[var(--muted)] cursor-pointer"
                    >
                      <span className="font-mono-num text-emerald-500 mr-2">{r.schemeCode}</span>
                      {r.schemeName}
                    </button>
                  ))}
                </div>
              )}
              <form onSubmit={handleAddAsset} className="grid grid-cols-2 gap-2">
                <select
                  value={newAsset.asset_class}
                  onChange={(e) => setNewAsset({ ...newAsset, asset_class: e.target.value as AssetItem["asset_class"] })}
                  className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2"
                >
                  <option value="MF">Mutual Fund (AMFI)</option>
                  <option value="EQUITY">Direct Equity (e.g. TCS.NS)</option>
                  <option value="NPS">NPS Scheme</option>
                </select>
                <input
                  placeholder="AMFI Code / Symbol"
                  value={newAsset.symbol_or_amfi_code}
                  onChange={(e) => setNewAsset({ ...newAsset, symbol_or_amfi_code: e.target.value })}
                  className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                />
                <input
                  placeholder="Asset Name"
                  value={newAsset.name}
                  onChange={(e) => setNewAsset({ ...newAsset, name: e.target.value })}
                  className="col-span-2 h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2"
                />
                <input
                  type="number"
                  placeholder="Equity %"
                  value={newAsset.equity_pct}
                  onChange={(e) => setNewAsset({ ...newAsset, equity_pct: Number(e.target.value) })}
                  className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                />
                <input
                  type="number"
                  placeholder="Debt %"
                  value={newAsset.debt_pct}
                  onChange={(e) => setNewAsset({ ...newAsset, debt_pct: Number(e.target.value) })}
                  className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                />
                <Button type="submit" size="sm" className="col-span-2">Save Asset</Button>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Log Manual Transaction</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {txErr && <Badge variant="rose">{txErr}</Badge>}
              <form onSubmit={handleAddTx} className="grid grid-cols-2 gap-2 text-xs">
                <select
                  value={selectedHolderId ?? (newTx.holder_id || "")}
                  onChange={(e) => setNewTx({ ...newTx, holder_id: Number(e.target.value) })}
                  disabled={selectedHolderId !== null}
                  className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2"
                >
                  <option value="">— Select PAN Holder —</option>
                  {holders.map((h) => <option key={h.id} value={h.id}>{h.name} ({h.pan})</option>)}
                </select>
                <select
                  value={newTx.asset_id || assets[0]?.id || ""}
                  onChange={(e) => setNewTx({ ...newTx, asset_id: Number(e.target.value) })}
                  className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2"
                >
                  {assets.filter((a) => a.asset_class !== "BENCHMARK").map((a) => (
                    <option key={a.id} value={a.id}>{a.name}</option>
                  ))}
                </select>
                <DateInput value={newTx.date} onChange={(v) => setNewTx({ ...newTx, date: v })} />
                <select value={newTx.type} onChange={(e) => setNewTx({ ...newTx, type: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2">
                  <option value="BUY">BUY</option>
                  <option value="SIP">SIP</option>
                  <option value="SELL">SELL</option>
                  <option value="SPLIT">SPLIT</option>
                  <option value="BONUS">BONUS</option>
                  <option value="SGB_PREMATURE_REDEMPTION">SGB Premature Redemption</option>
                </select>
                <input placeholder="Folio / Ref" value={newTx.folio_or_ref} onChange={(e) => setNewTx({ ...newTx, folio_or_ref: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2" />
                <input type="number" step="any" placeholder="Units" value={newTx.units} onChange={(e) => setNewTx({ ...newTx, units: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                <input type="number" step="any" placeholder="NAV / Price" value={newTx.nav_or_price} onChange={(e) => setNewTx({ ...newTx, nav_or_price: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                <input type="number" step="any" placeholder="Amount ₹ (optional)" value={newTx.amount} onChange={(e) => setNewTx({ ...newTx, amount: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                <Button type="submit" size="sm" className="col-span-2">Add Transaction</Button>
              </form>
            </CardContent>
          </Card>
        </div>
      )}
    </AppShell>
  );
}

export default function MutualFundsPage() {
  return (
    <React.Suspense fallback={<AppShell><KpiSkeletonGrid /></AppShell>}>
      <MutualFundsInner />
    </React.Suspense>
  );
}
