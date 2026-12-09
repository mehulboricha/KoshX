"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { type ColumnDef } from "@tanstack/react-table";
import { Pencil, Plus, Search, Trash2, Upload } from "lucide-react";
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
  type TransactionItem,
} from "@/lib/api";
import { formatDateIN, formatINR, formatPercent } from "@/lib/format";
import { cn } from "@/lib/utils";

export default function MutualFundsPage() {
  const router = useRouter();
  const { selectedHolderId, holders, refreshHolders } = useGlobalFilters();
  const { privacyMode } = useAppTheme();
  const [holdings, setHoldings] = React.useState<MfHolding[]>([]);
  const [assets, setAssets] = React.useState<AssetItem[]>([]);
  const [txs, setTxs] = React.useState<TransactionItem[]>([]);
  const [viewMode, setViewMode] = React.useState<"active" | "exited" | "ledger">("active");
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
    date: new Date().toISOString().slice(0, 10),
    type: "BUY",
    units: "",
    nav_or_price: "",
    amount: "",
    notes: "",
  });

  const load = React.useCallback(async () => {
    const [hRes, aRes, tRes] = await Promise.allSettled([
      fetchMfHoldings(selectedHolderId, true, true),
      fetchAssets(),
      fetchTransactions(selectedHolderId),
    ]);
    const errors: string[] = [];
    if (hRes.status === "fulfilled") {
      setHoldings(hRes.value.holdings);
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
    if (tRes.status === "fulfilled") {
      setTxs(tRes.value);
    } else {
      errors.push(
        tRes.reason instanceof Error ? tRes.reason.message : "Failed to load transactions",
      );
    }
    if (errors.length > 0) {
      setTxErr(errors.join(" | "));
    }
  }, [selectedHolderId]);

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
      { accessorKey: "units", header: "Units", cell: ({ getValue }) => <span className="font-mono-num">{Number(getValue()).toFixed(3)}</span> },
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
        cell: ({ row }) => <span className="font-mono-num text-[var(--muted-foreground)]">{row.original.equity_pct}% / {row.original.debt_pct}%</span>,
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
      { accessorKey: "units", header: "Units", cell: ({ getValue }) => <span className="font-mono-num">{Number(getValue()).toFixed(3)}</span> },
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

  return (
    <AppShell onDataMutated={load}>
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

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle>Mutual Fund Holdings &amp; Unified Ledger</CardTitle>
            <CardDescription>Click any scheme row to open Invested Amount vs. Market Value, NAV vs. Benchmark &amp; PME deep-dive</CardDescription>
          </div>
          <div className="flex items-center gap-1.5">
            <Button size="sm" variant={viewMode === "active" ? "default" : "outline"} onClick={() => setViewMode("active")}>
              Active ({holdings.filter((h) => !h.is_exited).length})
            </Button>
            <Button size="sm" variant={viewMode === "exited" ? "default" : "outline"} onClick={() => setViewMode("exited")}>
              Exited ({holdings.filter((h) => h.is_exited).length})
            </Button>
            <Button size="sm" variant={viewMode === "ledger" ? "default" : "outline"} onClick={() => setViewMode("ledger")}>
              Transaction Ledger ({txs.length})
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
                });
                const cls = editingAsset.asset_class;
                setEditingAsset(null);
                await load();
                await runSyncForAssetClass(cls);
              }}
              className="mb-4 grid gap-2 sm:grid-cols-6 rounded-lg border border-emerald-500/40 bg-emerald-500/5 p-3 text-xs"
            >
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
                value={editingAsset.equity_pct}
                onChange={(e) => setEditingAsset({ ...editingAsset, equity_pct: Number(e.target.value) })}
                placeholder="Eq %"
                className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
              />
              <input
                type="number"
                value={editingAsset.debt_pct}
                onChange={(e) => setEditingAsset({ ...editingAsset, debt_pct: Number(e.target.value) })}
                placeholder="Debt %"
                className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
              />
              <div className="flex gap-1">
                <Button type="submit" size="sm" disabled={syncing}>Save &amp; Sync</Button>
                <Button type="button" size="sm" variant="outline" onClick={() => setEditingAsset(null)}>Cancel</Button>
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
          ) : (
            <DataTable
              data={filtered}
              columns={columns}
              searchPlaceholder="Search scheme, AMC, folio, or PAN..."
              exportFilename={viewMode === "exited" ? "koshx-mf-exited.csv" : "koshx-mf-active.csv"}
              onRowClick={(row) => router.push(`/mutual-funds/${row.asset_id}`)}
            />
          )}
        </CardContent>
      </Card>
    </AppShell>
  );
}
