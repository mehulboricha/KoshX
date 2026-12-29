"use client";

import * as React from "react";
import { type ColumnDef } from "@tanstack/react-table";
import { Check, Pencil, Plus, RefreshCw, Save, Trash2, X } from "lucide-react";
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
  createNpsContribution,
  createNpsValuation,
  deleteNpsContribution,
  deleteNpsValuation,
  deleteTransaction,
  fetchNpsAllocation,
  fetchNpsSummary,
  triggerSyncAll,
  updateAsset,
  updateNpsAllocation,
  updateNpsContribution,
  updateNpsValuation,
  type JobStatusResponse,
  type NpsSummaryResponse,
} from "@/lib/api";
import { formatDateIN, formatINR, formatINRCompact, formatPercent, getTodayIST } from "@/lib/format";
import { cn } from "@/lib/utils";

export default function NpsPage() {
  const { holders, selectedHolderId } = useGlobalFilters();
  const { privacyMode } = useAppTheme();
  const [nps, setNps] = React.useState<NpsSummaryResponse | null>(null);
  const [syncing, setSyncing] = React.useState(false);
  const [syncJob, setSyncJob] = React.useState<JobStatusResponse | null>(null);
  const [formErr, setFormErr] = React.useState<string | null>(null);
  const [statusMsg, setStatusMsg] = React.useState<string | null>(null);

  const todayIso = React.useMemo(() => getTodayIST(), []);
  const [addHolderId, setAddHolderId] = React.useState<number | "">(selectedHolderId ?? "");

  // Add simple contribution form
  const [showAddContrib, setShowAddContrib] = React.useState(false);
  const [contribForm, setContribForm] = React.useState({
    pran: "",
    date: todayIso,
    entry_type: "CONTRIBUTION" as "CONTRIBUTION" | "WITHDRAWAL",
    amount: "",
    notes: "",
  });

  // Update manual Present Value snapshot form
  const [showAddVal, setShowAddVal] = React.useState(false);
  const [valForm, setValForm] = React.useState({
    pran: "",
    as_of_date: todayIso,
    value: "",
    notes: "",
  });

  // Inline Edit states
  const [editContrib, setEditContrib] = React.useState<{
    id: number;
    date: string;
    entry_type: string;
    amount: string;
    notes: string;
  } | null>(null);

  const [editVal, setEditVal] = React.useState<{
    id: number;
    as_of_date: string;
    value: string;
    notes: string;
  } | null>(null);

  // Per-account quick update present value inputs
  const [quickValDate, setQuickValDate] = React.useState<Record<string, string>>({});
  const [quickValAmt, setQuickValAmt] = React.useState<Record<string, string>>({});

  // Legacy unit/NAV scheme edit
  const [editNps, setEditNps] = React.useState<{ asset_id: number; symbol: string; name: string } | null>(null);
  const [npsAlloc, setNpsAlloc] = React.useState({ equity_pct: "50", debt_pct: "50", gold_pct: "0" });
  const [savingAlloc, setSavingAlloc] = React.useState(false);

  const load = React.useCallback(async () => {
    try {
      const [res, allocRes] = await Promise.all([
        fetchNpsSummary(selectedHolderId),
        fetchNpsAllocation().catch(() => null),
      ]);
      if (allocRes) {
        setNpsAlloc({
          equity_pct: String(allocRes.equity_pct),
          debt_pct: String(allocRes.debt_pct),
          gold_pct: String(allocRes.gold_pct),
        });
      }
      setNps(res);
      const nextDates: Record<string, string> = {};
      const nextAmts: Record<string, string> = {};
      for (const a of res.accounts ?? []) {
        const key = `${a.holder_id}::${a.pran}`;
        nextDates[key] = a.latest_manual_date ?? todayIso;
        nextAmts[key] = a.latest_manual_value !== null ? String(a.latest_manual_value) : "";
      }
      setQuickValDate((prev) => ({ ...nextDates, ...prev }));
      setQuickValAmt((prev) => ({ ...nextAmts, ...prev }));
    } catch {
      // ignore
    }
  }, [selectedHolderId, todayIso]);

  React.useEffect(() => {
    load();
  }, [load]);

  React.useEffect(() => {
    setAddHolderId(selectedHolderId ?? "");
    setFormErr(null);
  }, [selectedHolderId]);

  const runNpsSync = React.useCallback(async () => {
    setSyncing(true);
    setSyncJob(null);
    try {
      await triggerSyncAll((job) => setSyncJob(job), ["NPS"]);
      await load();
    } finally {
      setSyncing(false);
    }
  }, [load]);

  const blur = privacyMode ? "privacy-blur" : "";
  const accounts = nps?.accounts ?? [];
  const totalValue = nps?.total_value ?? 0;
  const totalInvested = nps?.total_invested ?? 0;
  const totalGain = totalValue - totalInvested;
  const weightedXirr = React.useMemo(() => {
    const withX = accounts.filter((a) => a.xirr_pct !== null && a.projected_value > 0);
    if (!withX.length) return null;
    const sumVal = withX.reduce((s, a) => s + a.projected_value, 0);
    return sumVal > 0
      ? Number((withX.reduce((s, a) => s + (a.xirr_pct ?? 0) * a.projected_value, 0) / sumVal).toFixed(2))
      : null;
  }, [accounts]);

  const simpleGrowthOption = React.useMemo(() => {
    const pts = nps?.simple_timeline ?? [];
    const fmt = (v: number) => (privacyMode ? "•••••" : formatINR(v));
    return {
      tooltip: {
        trigger: "axis" as const,
        formatter: (params: unknown) => {
          const items = Array.isArray(params) ? params : [];
          if (!items.length) return "";
          const idx = (items[0] as { dataIndex?: number }).dataIndex ?? 0;
          const pt = pts[idx];
          if (!pt) return "";
          return [
            `<div style="font-weight:600;margin-bottom:4px">${formatDateIN(pt.date)}</div>`,
            `<div style="color:#10b981">Projected / Present Value: <b>${fmt(pt.value)}</b></div>`,
            `<div>Cumulative Invested: <b>${fmt(pt.invested)}</b></div>`,
          ].join("");
        },
      },
      legend: { top: 0, textStyle: { fontSize: 11 } },
      grid: { left: 56, right: 16, top: 34, bottom: 28 },
      xAxis: { type: "category" as const, data: pts.map((p) => p.date), axisLabel: { fontSize: 10, formatter: (v: string) => formatDateIN(v) } },
      yAxis: {
        type: "value" as const,
        axisLabel: { fontSize: 10, formatter: (v: number) => (privacyMode ? "•••" : formatINRCompact(v)) },
      },
      series: [
        { name: "NPS Value", type: "line" as const, smooth: true, showSymbol: false, areaStyle: { opacity: 0.22, color: "#10b981" }, itemStyle: { color: "#10b981" }, data: pts.map((p) => p.value) },
        { name: "Invested", type: "line" as const, smooth: true, showSymbol: false, lineStyle: { type: "dashed" as const }, itemStyle: { color: "#64748b" }, data: pts.map((p) => p.invested) },
      ],
    };
  }, [nps?.simple_timeline, privacyMode]);

  const npsAcctBarOption = React.useMemo(() => {
    const fmt = (v: number) => (privacyMode ? "•••••" : formatINR(v));
    return {
      tooltip: {
        trigger: "axis" as const,
        formatter: (params: unknown) => {
          const items = Array.isArray(params) ? params : [];
          if (!items.length) return "";
          const idx = (items[0] as { dataIndex?: number }).dataIndex ?? 0;
          const ac = accounts[idx];
          if (!ac) return "";
          return [
            `<div style="font-weight:600;margin-bottom:4px">${ac.holder_name} (${ac.pran})</div>`,
            `<div>Invested: ${fmt(ac.invested)}</div>`,
            `<div style="color:#10b981">Current Value: <b>${fmt(ac.projected_value)}</b></div>`,
            `<div>XIRR: <b>${ac.xirr_pct !== null ? `${ac.xirr_pct}%` : "—"}</b></div>`,
          ].join("");
        },
      },
      legend: { top: 0, textStyle: { fontSize: 11 } },
      grid: { left: 56, right: 16, top: 34, bottom: 28 },
      xAxis: { type: "category" as const, data: accounts.map((a) => `${a.holder_name}`), axisLabel: { fontSize: 10 } },
      yAxis: {
        type: "value" as const,
        axisLabel: { fontSize: 10, formatter: (v: number) => (privacyMode ? "•••" : formatINRCompact(v)) },
      },
      series: [
        { name: "Invested", type: "bar" as const, data: accounts.map((a) => Math.round(a.invested)), itemStyle: { color: "#64748b" } },
        { name: "Projected / Present", type: "bar" as const, data: accounts.map((a) => Math.round(a.projected_value)), itemStyle: { color: "#10b981" } },
      ],
    };
  }, [accounts, privacyMode]);

  const npsChartOption = React.useMemo(() => {
    const seriesList = nps?.nav_history ?? [];
    const dates = seriesList[0]?.points.map((p) => p.date) ?? [];
    const palette = ["#10b981", "#3b82f6", "#f59e0b", "#8b5cf6"];
    return {
      tooltip: {
        trigger: "axis" as const,
        formatter: (params: unknown) => {
          const items = Array.isArray(params) ? params : [];
          if (!items.length) return "";
          const first = items[0] as { axisValue?: string };
          const header = `<div style="font-weight:600;margin-bottom:4px">${formatDateIN(first.axisValue)}</div>`;
          const rows = items.map((it) => {
            const o = it as { seriesName?: string; value?: number; marker?: string };
            return `<div>${o.marker ?? ""} ${o.seriesName}: <b>₹${Number(o.value ?? 0).toFixed(4)}</b></div>`;
          });
          return [header, ...rows].join("");
        },
      },
      legend: { top: 0, textStyle: { fontSize: 11 } },
      grid: { left: 48, right: 16, top: 36, bottom: 28 },
      xAxis: { type: "category" as const, data: dates, axisLabel: { fontSize: 10, formatter: (v: string) => formatDateIN(v) } },
      yAxis: { type: "value" as const, scale: true, axisLabel: { fontSize: 10 } },
      series: seriesList.map((s, idx) => ({
        name: s.name,
        type: "line" as const,
        showSymbol: false,
        smooth: true,
        itemStyle: { color: palette[idx % palette.length] },
        data: s.points.map((p) => p.nav),
      })),
    };
  }, [nps?.nav_history]);

  type NpsRow = NpsSummaryResponse["schemes"][number];
  const npsCols = React.useMemo<ColumnDef<NpsRow, unknown>[]>(
    () => [
      {
        accessorKey: "name",
        header: "Scheme / PRAN",
        cell: ({ row }) => (
          <div>
            <div className="font-medium">{row.original.name}</div>
            <div className="text-[10px] text-[var(--muted-foreground)]">
              {row.original.holder_name} &bull; PRAN {row.original.pran} &bull; {row.original.symbol}
            </div>
          </div>
        ),
      },
      { accessorKey: "tier", header: "Tier / Class", cell: ({ row }) => <Badge variant="outline">{row.original.tier} &bull; {row.original.scheme_type}</Badge> },
      { accessorKey: "units", header: "Units", cell: ({ getValue }) => <span className={cn("font-mono-num", blur)}>{Number(getValue()).toFixed(3)}</span> },
      { accessorKey: "invested", header: "Invested", cell: ({ getValue }) => <span className={cn("font-mono-num", blur)}>{formatINR(Number(getValue()))}</span> },
      { accessorKey: "current_value", header: "Current Value", cell: ({ getValue }) => <span className={cn("font-mono-num font-semibold", blur)}>{formatINR(Number(getValue()))}</span> },
      { accessorKey: "xirr_pct", header: "XIRR", cell: ({ getValue }) => <span className="font-mono-num text-emerald-500">{formatPercent(getValue() as number | null)}</span> },
      {
        id: "actions",
        header: "Actions",
        cell: ({ row }) => (
          <div className="flex gap-1">
            <Button
              size="icon"
              variant="ghost"
              aria-label={`Edit ${row.original.name}`}
              onClick={() =>
                setEditNps({
                  asset_id: row.original.asset_id,
                  symbol: row.original.symbol ?? "",
                  name: row.original.name,
                })
              }
            >
              <Pencil className="h-3.5 w-3.5" />
            </Button>
            {(row.original.tx_ids ?? (row.original.tx_id ? [row.original.tx_id] : [])).length > 0 && (
              <Button
                size="icon"
                variant="ghost"
                aria-label={`Delete ${row.original.name}`}
                onClick={async () => {
                  const ids = row.original.tx_ids ?? (row.original.tx_id ? [row.original.tx_id] : []);
                  for (const tid of ids) {
                    await deleteTransaction(tid);
                  }
                  await load();
                }}
              >
                <Trash2 className="h-3.5 w-3.5 text-rose-500" />
              </Button>
            )}
          </div>
        ),
      },
    ],
    [blur, load],
  );

  return (
    <AppShell onDataMutated={load}>
      <div className="grid grid-cols-2 gap-2.5 sm:gap-4 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Total NPS Corpus</CardDescription>
            <CardTitle className={cn("font-mono-num text-lg sm:text-2xl truncate", blur)}>{formatINR(totalValue)}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-[var(--muted-foreground)]">
            {accounts.length} PRAN account(s) {(nps?.schemes ?? []).length > 0 ? `+ ${(nps?.schemes ?? []).length} NAV schemes` : ""}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Total Invested</CardDescription>
            <CardTitle className={cn("font-mono-num text-lg sm:text-2xl truncate", blur)}>{formatINR(totalInvested)}</CardTitle>
          </CardHeader>
          <CardContent className={cn("text-xs font-mono-num", totalGain >= 0 ? "text-emerald-500" : "text-rose-500", blur)}>
            Gain: {formatINR(totalGain, { showSign: true })}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Solved XIRR (Weighted)</CardDescription>
            <CardTitle className="font-mono-num text-lg sm:text-2xl text-emerald-500">{formatPercent(weightedXirr)}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-[var(--muted-foreground)]">
            Solved from contributions &amp; latest manual value
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Annual Return Run-Rate</CardDescription>
            <CardTitle className={cn("font-mono-num text-lg sm:text-2xl text-amber-500 truncate", blur)}>
              {formatINR(nps?.simple_annual_interest ?? 0)}/yr
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-[var(--muted-foreground)]">Projected compounding at solved XIRR</CardContent>
        </Card>
      </div>

      {statusMsg && <Badge variant="emerald">{statusMsg}</Badge>}

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Manual NPS Asset Allocation (Used in Dashboard Rebalancing)</CardTitle>
          <CardDescription>
            Customize your Equity / Corporate &amp; Govt Debt / Gold split for manual PRAN accounts (must sum to 100%)
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setSavingAlloc(true);
              setStatusMsg(null);
              try {
                await updateNpsAllocation({
                  equity_pct: Number(npsAlloc.equity_pct || 0),
                  debt_pct: Number(npsAlloc.debt_pct || 0),
                  gold_pct: Number(npsAlloc.gold_pct || 0),
                });
                setStatusMsg("NPS allocation split updated for Dashboard rebalancing.");
              } catch (err) {
                setStatusMsg(err instanceof Error ? err.message : "Failed to save NPS split");
              } finally {
                setSavingAlloc(false);
              }
            }}
            className="flex flex-wrap items-end gap-3 text-xs"
          >
            <label className="space-y-1">
              <span className="text-[var(--muted-foreground)]">Equity % (E)</span>
              <input
                type="number"
                step="0.1"
                value={npsAlloc.equity_pct}
                onChange={(e) => setNpsAlloc({ ...npsAlloc, equity_pct: e.target.value })}
                className="h-8 w-24 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[var(--muted-foreground)]">Debt % (C/G)</span>
              <input
                type="number"
                step="0.1"
                value={npsAlloc.debt_pct}
                onChange={(e) => setNpsAlloc({ ...npsAlloc, debt_pct: e.target.value })}
                className="h-8 w-24 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[var(--muted-foreground)]">Gold %</span>
              <input
                type="number"
                step="0.1"
                value={npsAlloc.gold_pct}
                onChange={(e) => setNpsAlloc({ ...npsAlloc, gold_pct: e.target.value })}
                className="h-8 w-24 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
              />
            </label>
            <Button type="submit" size="sm" disabled={savingAlloc}>
              <Save className="h-3.5 w-3.5" />
              {savingAlloc ? "Saving..." : "Save Split"}
            </Button>
          </form>
        </CardContent>
      </Card>

      {(accounts.length > 0 || (nps?.simple_timeline ?? []).length > 1) && (
        <div className="grid gap-4 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <CardHeader>
              <CardTitle>NPS Corpus Growth Curve</CardTitle>
              <CardDescription>Invested Capital vs. Manual / XIRR-Projected Value over time</CardDescription>
            </CardHeader>
            <CardContent>
              <EChartBox option={simpleGrowthOption} height={240} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Holdings by Family Member</CardTitle>
              <CardDescription>Invested vs. Current Projected Value</CardDescription>
            </CardHeader>
            <CardContent>
              <EChartBox option={npsAcctBarOption} height={240} />
            </CardContent>
          </Card>
        </div>
      )}

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle>NPS Simple Tracker (Invested Dates &amp; Present Value → XIRR Projection)</CardTitle>
            <CardDescription>
              Log contribution dates &amp; amounts; update Present Value anytime to solve XIRR and project future/current value automatically
            </CardDescription>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => { setShowAddContrib(!showAddContrib); setShowAddVal(false); }}>
              <Plus className="h-3.5 w-3.5" />
              Add Contribution
            </Button>
            <Button size="sm" variant="outline" onClick={() => { setShowAddVal(!showAddVal); setShowAddContrib(false); }}>
              <Save className="h-3.5 w-3.5" />
              Update Present Value
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {showAddContrib && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setFormErr(null);
                const hid = Number(selectedHolderId ?? addHolderId);
                if (!hid) {
                  setFormErr("Please select which PAN holder owns this NPS contribution.");
                  return;
                }
                const amt = Number(contribForm.amount);
                if (!(amt > 0)) {
                  setFormErr("Please enter a positive contribution amount.");
                  return;
                }
                await createNpsContribution({
                  holder_id: hid,
                  pran: contribForm.pran.trim() || "DEFAULT",
                  date: contribForm.date,
                  entry_type: contribForm.entry_type,
                  amount: amt,
                  notes: contribForm.notes.trim() || null,
                });
                setContribForm({ ...contribForm, amount: "", notes: "" });
                setShowAddContrib(false);
                setStatusMsg("NPS contribution added.");
                await load();
              }}
              className="grid gap-2 sm:grid-cols-6 rounded-lg border border-[var(--border)] bg-[var(--muted)]/20 p-3 text-xs"
            >
              {formErr && (
                <div className="sm:col-span-6">
                  <Badge variant="rose">{formErr}</Badge>
                </div>
              )}
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">PAN Holder *</span>
                <select
                  value={selectedHolderId ?? addHolderId}
                  onChange={(e) => setAddHolderId(e.target.value ? Number(e.target.value) : "")}
                  disabled={selectedHolderId !== null}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
                >
                  <option value="">— Select PAN —</option>
                  {holders.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.name} ({h.pan})
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">PRAN (e.g. 110147534544)</span>
                <input
                  placeholder="PRAN or label"
                  value={contribForm.pran}
                  onChange={(e) => setContribForm({ ...contribForm, pran: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">Investment Date *</span>
                <DateInput value={contribForm.date} onChange={(v) => setContribForm({ ...contribForm, date: v })} />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">Type</span>
                <select
                  value={contribForm.entry_type}
                  onChange={(e) => setContribForm({ ...contribForm, entry_type: e.target.value as "CONTRIBUTION" | "WITHDRAWAL" })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
                >
                  <option value="CONTRIBUTION">Contribution (+)</option>
                  <option value="WITHDRAWAL">Withdrawal (-)</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">Amount ₹ *</span>
                <input
                  type="number"
                  step="any"
                  placeholder="e.g. 50915"
                  value={contribForm.amount}
                  onChange={(e) => setContribForm({ ...contribForm, amount: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                />
              </label>
              <div className="flex items-end gap-1.5">
                <input
                  placeholder="Notes (optional)"
                  value={contribForm.notes}
                  onChange={(e) => setContribForm({ ...contribForm, notes: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
                />
                <Button type="submit" size="sm">Add</Button>
              </div>
            </form>
          )}

          {showAddVal && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setFormErr(null);
                const hid = Number(selectedHolderId ?? addHolderId);
                if (!hid) {
                  setFormErr("Please select which PAN holder owns this NPS Present Value.");
                  return;
                }
                const valNum = Number(valForm.value);
                if (!Number.isFinite(valNum) || valNum < 0) {
                  setFormErr("Please enter a valid Present Value.");
                  return;
                }
                await createNpsValuation({
                  holder_id: hid,
                  pran: valForm.pran.trim() || "DEFAULT",
                  as_of_date: valForm.as_of_date,
                  value: valNum,
                  notes: valForm.notes.trim() || null,
                });
                setValForm({ ...valForm, value: "", notes: "" });
                setShowAddVal(false);
                setStatusMsg("Present Value snapshot saved & XIRR updated.");
                await load();
              }}
              className="grid gap-2 sm:grid-cols-5 rounded-lg border border-emerald-500/40 bg-emerald-500/5 p-3 text-xs"
            >
              {formErr && (
                <div className="sm:col-span-5">
                  <Badge variant="rose">{formErr}</Badge>
                </div>
              )}
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">PAN Holder *</span>
                <select
                  value={selectedHolderId ?? addHolderId}
                  onChange={(e) => setAddHolderId(e.target.value ? Number(e.target.value) : "")}
                  disabled={selectedHolderId !== null}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
                >
                  <option value="">— Select PAN —</option>
                  {holders.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.name} ({h.pan})
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">PRAN</span>
                <input
                  placeholder="PRAN (must match contributions)"
                  value={valForm.pran}
                  onChange={(e) => setValForm({ ...valForm, pran: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">Present Value Date *</span>
                <DateInput value={valForm.as_of_date} onChange={(v) => setValForm({ ...valForm, as_of_date: v })} />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">Present Value ₹ *</span>
                <input
                  type="number"
                  step="any"
                  placeholder="e.g. 204757"
                  value={valForm.value}
                  onChange={(e) => setValForm({ ...valForm, value: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                />
              </label>
              <div className="flex items-end gap-1.5">
                <input
                  placeholder="Notes (optional)"
                  value={valForm.notes}
                  onChange={(e) => setValForm({ ...valForm, notes: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
                />
                <Button type="submit" size="sm">Save Value</Button>
              </div>
            </form>
          )}

          {accounts.length === 0 ? (
            <p className="text-xs text-[var(--muted-foreground)]">
              No simple NPS contributions recorded yet. Click &ldquo;Add Contribution&rdquo; above, then log your latest &ldquo;Present Value&rdquo; to solve XIRR automatically.
            </p>
          ) : (
            <div className="space-y-6">
              {accounts.map((acct) => {
                const key = `${acct.holder_id}::${acct.pran}`;
                return (
                  <div key={key} className="rounded-xl border border-[var(--border)] p-4 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] pb-3">
                      <div>
                        <div className="flex items-center gap-2 font-semibold text-sm">
                          <span>{acct.holder_name} NPS</span>
                          <Badge variant="outline" className="font-mono-num">PRAN: {acct.pran}</Badge>
                          {acct.is_projected && <Badge variant="amber">Projected @ XIRR</Badge>}
                        </div>
                        <div className="text-xs text-[var(--muted-foreground)] mt-0.5">
                          Invested: <strong className={blur}>{formatINR(acct.invested)}</strong> &bull;{" "}
                          Current Value: <strong className={cn("text-emerald-500", blur)}>{formatINR(acct.projected_value)}</strong> &bull;{" "}
                          XIRR: <strong className="text-amber-500">{acct.xirr_pct !== null ? `${acct.xirr_pct}%` : "—"}</strong> &bull;{" "}
                          Annual Interest: <strong className={blur}>{formatINR(acct.annual_interest)}/yr</strong>
                          {acct.latest_manual_date && (
                            <>
                              {" "}&bull; Last Manual Value:{" "}
                              <span className={blur}>{formatINR(acct.latest_manual_value ?? 0)}</span> (
                              {formatDateIN(acct.latest_manual_date)})
                            </>
                          )}
                        </div>
                      </div>

                      <form
                        onSubmit={async (e) => {
                          e.preventDefault();
                          const valNum = Number(quickValAmt[key]);
                          const dt = quickValDate[key] || todayIso;
                          if (!Number.isFinite(valNum) || valNum < 0) return;
                          await createNpsValuation({
                            holder_id: acct.holder_id,
                            pran: acct.pran,
                            as_of_date: dt,
                            value: valNum,
                          });
                          setStatusMsg(`Updated Present Value for ${acct.holder_name} (${acct.pran}).`);
                          await load();
                        }}
                        className="flex flex-wrap items-center gap-1.5 text-xs"
                      >
                        <span className="text-[var(--muted-foreground)]">Update Value:</span>
                        <div className="w-32">
                          <DateInput
                            value={quickValDate[key] ?? todayIso}
                            onChange={(v) => setQuickValDate({ ...quickValDate, [key]: v })}
                          />
                        </div>
                        <input
                          type="number"
                          step="any"
                          placeholder="Present Value ₹"
                          value={quickValAmt[key] ?? ""}
                          onChange={(e) => setQuickValAmt({ ...quickValAmt, [key]: e.target.value })}
                          className="h-8 w-32 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                        />
                        <Button type="submit" size="sm" variant="outline">
                          <Save className="h-3.5 w-3.5" />
                          Update
                        </Button>
                      </form>
                    </div>

                    <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-[var(--muted)]/50 text-[var(--muted-foreground)]">
                          <tr>
                            <th className="px-3 py-2">Holder</th>
                            <th className="px-3 py-2">Date</th>
                            <th className="px-3 py-2">Invested Amount</th>
                            <th className="px-3 py-2">XIRR</th>
                            <th className="px-3 py-2">Annual Interest</th>
                            <th className="px-3 py-2">Amount Till Date</th>
                            <th className="px-3 py-2 text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border)]">
                          {acct.contributions.map((c) =>
                            editContrib?.id === c.id ? (
                              <tr key={c.id} className="bg-emerald-500/5">
                                <td className="px-3 py-2">{c.holder_name}</td>
                                <td className="px-3 py-2">
                                  <DateInput value={editContrib.date} onChange={(v) => setEditContrib({ ...editContrib, date: v })} />
                                </td>
                                <td className="px-3 py-2">
                                  <input
                                    type="number"
                                    step="any"
                                    value={editContrib.amount}
                                    onChange={(e) => setEditContrib({ ...editContrib, amount: e.target.value })}
                                    className="h-7 w-28 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                                  />
                                </td>
                                <td className="px-3 py-2 text-[var(--muted-foreground)]">—</td>
                                <td className="px-3 py-2 text-[var(--muted-foreground)]">—</td>
                                <td className="px-3 py-2">
                                  <input
                                    value={editContrib.notes}
                                    onChange={(e) => setEditContrib({ ...editContrib, notes: e.target.value })}
                                    placeholder="Notes"
                                    className="h-7 w-28 rounded border border-[var(--border)] bg-[var(--background)] px-2"
                                  />
                                </td>
                                <td className="px-3 py-2 text-right">
                                  <div className="flex justify-end gap-1">
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      onClick={async () => {
                                        await updateNpsContribution(editContrib.id, {
                                          date: editContrib.date,
                                          amount: Number(editContrib.amount),
                                          notes: editContrib.notes.trim() || null,
                                        });
                                        setEditContrib(null);
                                        await load();
                                      }}
                                    >
                                      <Check className="h-3.5 w-3.5 text-emerald-500" />
                                    </Button>
                                    <Button size="sm" variant="ghost" onClick={() => setEditContrib(null)}>
                                      <X className="h-3.5 w-3.5" />
                                    </Button>
                                  </div>
                                </td>
                              </tr>
                            ) : (
                              <tr key={c.id} className="hover:bg-[var(--muted)]/20">
                                <td className="px-3 py-2">{c.holder_name}</td>
                                <td className="px-3 py-2 font-mono-num">{formatDateIN(c.date)}</td>
                                <td className={cn("px-3 py-2 font-mono-num", blur)}>{formatINR(c.amount)}</td>
                                <td className="px-3 py-2 font-mono-num text-amber-500">
                                  {c.xirr_pct !== null ? `${c.xirr_pct}%` : "—"}
                                </td>
                                <td className={cn("px-3 py-2 font-mono-num", blur)}>{formatINR(c.annual_interest)}</td>
                                <td className={cn("px-3 py-2 font-mono-num font-semibold text-emerald-500", blur)}>
                                  {formatINR(c.projected_value)}
                                </td>
                                <td className="px-3 py-2 text-right">
                                  <div className="flex justify-end gap-1">
                                    <Button
                                      size="icon"
                                      variant="ghost"
                                      aria-label={`Edit contribution ${c.id}`}
                                      onClick={() =>
                                        setEditContrib({
                                          id: c.id,
                                          date: c.date,
                                          entry_type: c.entry_type,
                                          amount: String(Math.abs(c.amount)),
                                          notes: c.notes ?? "",
                                        })
                                      }
                                    >
                                      <Pencil className="h-3.5 w-3.5" />
                                    </Button>
                                    <Button
                                      size="icon"
                                      variant="ghost"
                                      aria-label={`Delete contribution ${c.id}`}
                                      onClick={() => deleteNpsContribution(c.id).then(load)}
                                    >
                                      <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                                    </Button>
                                  </div>
                                </td>
                              </tr>
                            ),
                          )}
                        </tbody>
                        <tfoot className="bg-[var(--muted)]/40 font-semibold border-t border-[var(--border)]">
                          <tr>
                            <td className="px-3 py-2">Total / Present Value</td>
                            <td className="px-3 py-2 font-mono-num">
                              {acct.latest_manual_date ? formatDateIN(acct.latest_manual_date) : formatDateIN(todayIso)}
                            </td>
                            <td className={cn("px-3 py-2 font-mono-num", blur)}>{formatINR(acct.invested)}</td>
                            <td className="px-3 py-2 font-mono-num text-amber-500">
                              {acct.xirr_pct !== null ? `${acct.xirr_pct}%` : "—"}
                            </td>
                            <td className={cn("px-3 py-2 font-mono-num", blur)}>{formatINR(acct.annual_interest)}</td>
                            <td className={cn("px-3 py-2 font-mono-num text-emerald-500", blur)}>
                              {formatINR(acct.projected_value)}
                            </td>
                            <td />
                          </tr>
                        </tfoot>
                      </table>
                    </div>

                    {acct.valuations.length > 0 && (
                      <div className="space-y-1.5 text-xs">
                        <div className="font-medium text-[var(--muted-foreground)]">Manual Value Snapshots History</div>
                        <div className="flex flex-wrap gap-2">
                          {acct.valuations.map((v) =>
                            editVal?.id === v.id ? (
                              <div key={v.id} className="flex items-center gap-1.5 rounded border border-emerald-500/40 bg-emerald-500/5 p-1.5">
                                <div className="w-32">
                                  <DateInput value={editVal.as_of_date} onChange={(d) => setEditVal({ ...editVal, as_of_date: d })} />
                                </div>
                                <input
                                  type="number"
                                  step="any"
                                  value={editVal.value}
                                  onChange={(e) => setEditVal({ ...editVal, value: e.target.value })}
                                  className="h-7 w-28 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                                />
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={async () => {
                                    await updateNpsValuation(editVal.id, {
                                      as_of_date: editVal.as_of_date,
                                      value: Number(editVal.value),
                                    });
                                    setEditVal(null);
                                    await load();
                                  }}
                                >
                                  <Check className="h-3.5 w-3.5 text-emerald-500" />
                                </Button>
                                <Button size="sm" variant="ghost" onClick={() => setEditVal(null)}>
                                  <X className="h-3.5 w-3.5" />
                                </Button>
                              </div>
                            ) : (
                              <div
                                key={v.id}
                                className="inline-flex items-center gap-2 rounded border border-[var(--border)] bg-[var(--muted)]/30 px-2.5 py-1 font-mono-num"
                              >
                                <span>{formatDateIN(v.as_of_date)}: <strong className={blur}>{formatINR(v.value)}</strong></span>
                                <button
                                  type="button"
                                  aria-label={`Edit valuation ${v.id}`}
                                  onClick={() => setEditVal({ id: v.id, as_of_date: v.as_of_date, value: String(v.value), notes: v.notes ?? "" })}
                                  className="text-[var(--muted-foreground)] hover:text-[var(--foreground)] cursor-pointer"
                                >
                                  <Pencil className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  aria-label={`Delete valuation ${v.id}`}
                                  onClick={() => deleteNpsValuation(v.id).then(load)}
                                  className="text-rose-500 hover:opacity-80 cursor-pointer"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              </div>
                            ),
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {(nps?.schemes ?? []).length > 0 && (
        <>
          <SyncProgressBanner job={syncJob} active={syncing} />
          {(nps?.nav_history ?? []).length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>NPS Scheme NAV Curve (Unit-Linked Holdings)</CardTitle>
                <CardDescription>Historical NAV trajectory for scheme-level NPS entries</CardDescription>
              </CardHeader>
              <CardContent>
                <EChartBox option={npsChartOption} height={240} />
              </CardContent>
            </Card>
          )}
          <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle>Scheme-Level NPS Holdings (Unit &amp; NAV Linked)</CardTitle>
                <CardDescription className={blur}>
                  E: {formatINR(nps?.scheme_split.E ?? 0)} | C: {formatINR(nps?.scheme_split.C ?? 0)} | G: {formatINR(nps?.scheme_split.G ?? 0)}
                </CardDescription>
              </div>
              <Button size="sm" variant="outline" disabled={syncing} onClick={runNpsSync}>
                <RefreshCw className={cn("h-3.5 w-3.5", syncing && "animate-spin")} />
                Sync NPS NAVs
              </Button>
            </CardHeader>
            <CardContent className="space-y-3">
              {editNps && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    await updateAsset(editNps.asset_id, {
                      ...(editNps.symbol.trim() ? { symbol_or_amfi_code: editNps.symbol.trim() } : {}),
                      name: editNps.name.trim(),
                    });
                    setEditNps(null);
                    await load();
                    await runNpsSync();
                  }}
                  className="grid gap-2 sm:grid-cols-4 rounded-lg border border-emerald-500/40 bg-emerald-500/5 p-3 text-xs"
                >
                  <input value={editNps.symbol} onChange={(e) => setEditNps({ ...editNps, symbol: e.target.value })} placeholder="NPS Scheme Code" className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                  <input value={editNps.name} onChange={(e) => setEditNps({ ...editNps, name: e.target.value })} placeholder="Scheme Name" className="h-8 sm:col-span-2 rounded border border-[var(--border)] bg-[var(--background)] px-2" />
                  <div className="flex gap-1">
                    <Button type="submit" size="sm" disabled={syncing}>Save &amp; Sync</Button>
                    <Button type="button" size="sm" variant="ghost" onClick={() => setEditNps(null)}>Cancel</Button>
                  </div>
                </form>
              )}
              <DataTable data={nps?.schemes ?? []} columns={npsCols} exportFilename="koshx-nps.csv" stickyFirstColumn />
            </CardContent>
          </Card>
        </>
      )}
    </AppShell>
  );
}
