"use client";

import * as React from "react";
import { type ColumnDef } from "@tanstack/react-table";
import { AlertTriangle, Check, Pencil, Plus, Trash2, X } from "lucide-react";
import { EChartBox } from "@/components/charts/echart-box";
import { useGlobalFilters } from "@/components/filter-context";
import { AppShell } from "@/components/layout/app-shell";
import { useAppTheme } from "@/components/theme-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DataTable } from "@/components/ui/data-table";
import { DateInput } from "@/components/ui/date-input";
import {
  addPpfLedgerEntry,
  createFixedDeposit,
  createPpfAccount,
  deleteFixedDeposit,
  deletePpfAccount,
  fetchFixedDeposits,
  fetchPpfEpf,
  updateFixedDeposit,
  updatePpfAccount,
  type FixedDepositsResponse,
  type PpfEpfResponse,
} from "@/lib/api";
import { formatDateIN, formatINR, formatINRCompact, getTodayIST } from "@/lib/format";
import { cn } from "@/lib/utils";

const FD_TYPE_LABELS: Record<string, string> = {
  FD: "Fixed Deposit",
  TAX_SAVER: "Tax Saver (5Y)",
  FLEXI: "Flexi / Sweep",
  RD: "Recurring Deposit",
};

const PAYOUT_LABELS: Record<string, string> = {
  CUMULATIVE: "Cumulative",
  MONTHLY_PAYOUT: "Monthly Payout",
  QUARTERLY_PAYOUT: "Quarterly Payout",
  HALF_YEARLY_PAYOUT: "Half-Yearly Payout",
  ANNUAL_PAYOUT: "Annual Payout",
  PAYOUT: "Payout",
};

const PAYOUT_PERIOD_DIVISOR: Record<string, number> = {
  MONTHLY_PAYOUT: 12,
  QUARTERLY_PAYOUT: 4,
  HALF_YEARLY_PAYOUT: 2,
  ANNUAL_PAYOUT: 1,
  PAYOUT: 1,
};

function addDaysISO(iso: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m || !Number.isFinite(days)) return "";
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  dt.setUTCDate(dt.getUTCDate() + Math.round(days));
  return dt.toISOString().slice(0, 10);
}

function diffDaysISO(startIso: string, endIso: string): number {
  const s = /^(\d{4})-(\d{2})-(\d{2})$/.exec(startIso.trim());
  const e = /^(\d{4})-(\d{2})-(\d{2})$/.exec(endIso.trim());
  if (!s || !e) return 0;
  const ds = Date.UTC(Number(s[1]), Number(s[2]) - 1, Number(s[3]));
  const de = Date.UTC(Number(e[1]), Number(e[2]) - 1, Number(e[3]));
  return Math.max(0, Math.round((de - ds) / 86400000));
}

function computeFdPreview(params: {
  principal: number;
  ratePct: number;
  startDate: string;
  maturityDate: string;
  fdType: string;
  payoutType: string;
  compoundingFreq: string;
  monthlyInstallment: number;
  periodicPayout: number;
}) {
  const days = diffDaysISO(params.startDate, params.maturityDate);
  const p = params.fdType === "RD" ? params.monthlyInstallment : params.principal;
  if (!(p > 0) || !(params.ratePct > 0) || days <= 0) return null;
  const r = params.ratePct / 100;
  const compN =
    params.compoundingFreq === "MONTHLY"
      ? 12
      : params.compoundingFreq === "HALF_YEARLY"
        ? 2
        : params.compoundingFreq === "ANNUALLY"
          ? 1
          : params.compoundingFreq === "SIMPLE"
            ? 0
            : 4;
  const payoutDiv = PAYOUT_PERIOD_DIVISOR[params.payoutType] ?? 0;

  if (params.fdType === "RD") {
    const months = Math.max(1, Math.round(days / 30.4375));
    const totalDep = p * months;
    const effRate = compN > 0 ? Math.pow(1 + r / compN, compN) - 1 : r;
    let matVal = 0;
    for (let k = 0; k < months; k++) {
      const remYrs = (months - k) / 12;
      matVal += compN > 0 ? p * Math.pow(1 + r / compN, compN * remYrs) : p * (1 + r * remYrs);
    }
    return {
      days,
      maturityValue: Math.round(matVal),
      annualInterest: Math.round(totalDep * effRate),
      payoutPerPeriod: 0,
      effYieldPct: Number((effRate * 100).toFixed(2)),
    };
  }

  if (payoutDiv > 0) {
    let annualInt = 0;
    if (params.periodicPayout > 0) {
      annualInt = params.periodicPayout * payoutDiv;
    } else if (params.payoutType === "MONTHLY_PAYOUT" && params.compoundingFreq !== "SIMPLE") {
      annualInt = p * 12 * (Math.pow(1 + r / 4, 1 / 3) - 1);
    } else {
      annualInt = p * r;
    }
    const effYieldPct = p > 0 ? Number(((annualInt / p) * 100).toFixed(2)) : params.ratePct;
    return {
      days,
      maturityValue: Math.round(p),
      annualInterest: Math.round(annualInt),
      payoutPerPeriod: Math.round(annualInt / payoutDiv),
      effYieldPct,
    };
  }

  const years = days / 365;
  const matVal = compN > 0 ? p * Math.pow(1 + r / compN, compN * years) : p * (1 + r * years);
  const effRate = compN > 0 ? Math.pow(1 + r / compN, compN) - 1 : r;
  return {
    days,
    maturityValue: Math.round(matVal),
    annualInterest: Math.round(p * effRate),
    payoutPerPeriod: 0,
    effYieldPct: Number((effRate * 100).toFixed(2)),
  };
}

export default function FixedDepositsPage() {
  const { holders, selectedHolderId } = useGlobalFilters();
  const { privacyMode } = useAppTheme();
  const [fds, setFds] = React.useState<FixedDepositsResponse | null>(null);
  const [ppf, setPpf] = React.useState<PpfEpfResponse | null>(null);
  const [showAddFd, setShowAddFd] = React.useState(false);
  const [showAddPpf, setShowAddPpf] = React.useState(false);
  const [addHolderId, setAddHolderId] = React.useState<number | "">(selectedHolderId ?? "");
  const [addErr, setAddErr] = React.useState<string | null>(null);

  const [newFd, setNewFd] = React.useState(() => {
    const start = getTodayIST();
    return {
      fd_type: "FD",
      payout_type: "CUMULATIVE",
      compounding_freq: "QUARTERLY",
      bank: "",
      account_ref: "",
      principal: "",
      monthly_installment: "",
      interest_rate: "7.40",
      periodic_payout: "",
      start_date: start,
      tenure_days: "365",
      maturity_date: addDaysISO(start, 365),
      count: "1",
      nominee: "",
      auto_renew: false,
    };
  });

  const [editFd, setEditFd] = React.useState<{
    id: number;
    fd_type: string;
    payout_type: string;
    compounding_freq: string;
    bank: string;
    account_ref: string;
    principal: string;
    monthly_installment: string;
    interest_rate: string;
    periodic_payout: string;
    start_date: string;
    tenure_days: string;
    maturity_date: string;
    nominee: string;
    auto_renew: boolean;
    is_closed: boolean;
  } | null>(null);

  const [newPpf, setNewPpf] = React.useState({
    account_type: "PPF",
    institution: "SBI",
    account_number: "",
    start_date: getTodayIST(),
    interest_rate: "7.1",
  });
  const [ppfEntry, setPpfEntry] = React.useState({
    account_id: 0,
    date: getTodayIST(),
    entry_type: "CONTRIBUTION",
    amount: "",
  });
  const [editPpf, setEditPpf] = React.useState<{
    id: number;
    institution: string;
    account_number: string;
    interest_rate: string;
  } | null>(null);

  const load = React.useCallback(async () => {
    try {
      const [f, p] = await Promise.all([fetchFixedDeposits(selectedHolderId), fetchPpfEpf(selectedHolderId)]);
      setFds(f);
      setPpf(p);
    } catch {
      // ignore
    }
  }, [selectedHolderId]);

  React.useEffect(() => {
    load();
  }, [load]);

  React.useEffect(() => {
    setAddHolderId(selectedHolderId ?? "");
    setAddErr(null);
  }, [selectedHolderId]);

  const blur = privacyMode ? "privacy-blur" : "";

  type FdRow = FixedDepositsResponse["deposits"][number];
  const fdCols = React.useMemo<ColumnDef<FdRow, unknown>[]>(
    () => [
      {
        accessorKey: "bank",
        header: "Bank / Type",
        cell: ({ row }) => (
          <div>
            <div className="font-medium">
              {row.original.bank}
              {row.original.account_ref ? (
                <span className="ml-1.5 text-[10px] font-mono-num text-[var(--muted-foreground)]">
                  ({row.original.account_ref})
                </span>
              ) : null}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[10px] text-[var(--muted-foreground)]">
              <span>{row.original.holder_name}</span>
              <span>&bull;</span>
              <Badge variant="outline">{PAYOUT_LABELS[row.original.payout_type] ?? row.original.payout_type}</Badge>
              {row.original.fd_type !== "FD" && (
                <Badge variant="amber">{FD_TYPE_LABELS[row.original.fd_type] ?? row.original.fd_type}</Badge>
              )}
              {row.original.is_closed && <Badge variant="rose">Closed</Badge>}
            </div>
          </div>
        ),
      },
      {
        accessorKey: "start_date",
        header: "Start Date",
        cell: ({ getValue }) => <span className="font-mono-num text-xs">{formatDateIN(String(getValue()))}</span>,
      },
      {
        accessorKey: "principal",
        header: "Amount",
        cell: ({ row }) => (
          <div className={cn("font-mono-num", blur)}>
            <div>{formatINR(row.original.principal)}</div>
            {row.original.fd_type === "RD" && (row.original.monthly_installment ?? 0) > 0 && (
              <div className="text-[10px] text-[var(--muted-foreground)]">
                {formatINR(row.original.monthly_installment ?? 0)}/mo
              </div>
            )}
          </div>
        ),
      },
      {
        accessorKey: "maturity_value",
        header: "Maturity Amount",
        cell: ({ getValue }) => <span className={cn("font-mono-num", blur)}>{formatINR(Number(getValue()))}</span>,
      },
      {
        accessorKey: "maturity_date",
        header: "Maturity / Tenure",
        cell: ({ row }) => {
          const tDays = row.original.tenure_days ?? diffDaysISO(row.original.start_date, row.original.maturity_date);
          return (
            <div className="text-xs">
              <div className="flex items-center gap-1.5 font-mono-num">
                <span>{formatDateIN(row.original.maturity_date)}</span>
                {row.original.days_to_maturity <= 30 && row.original.days_to_maturity >= 0 && (
                  <Badge variant="amber">{row.original.days_to_maturity}d</Badge>
                )}
              </div>
              <div className="text-[10px] text-[var(--muted-foreground)]">{tDays} days</div>
            </div>
          );
        },
      },
      {
        accessorKey: "interest_rate",
        header: "Rate / Yield",
        cell: ({ row }) => (
          <div className="font-mono-num text-xs">
            <div>{row.original.interest_rate.toFixed(2)}%</div>
            <div className="text-[10px] text-[var(--muted-foreground)]">
              Post-tax {row.original.post_tax_yield_pct.toFixed(2)}%
            </div>
          </div>
        ),
      },
      {
        accessorKey: "annual_interest",
        header: "Annual Interest",
        cell: ({ row }) => {
          const ann = row.original.annual_interest ?? 0;
          const div = PAYOUT_PERIOD_DIVISOR[row.original.payout_type] ?? 0;
          return (
            <div className={cn("font-mono-num text-xs", blur)}>
              <div>{formatINR(ann)}</div>
              {div > 1 && (
                <div className="text-[10px] text-[var(--muted-foreground)]">
                  {formatINR(ann / div)}/{div === 12 ? "mo" : div === 4 ? "qtr" : "6m"}
                </div>
              )}
            </div>
          );
        },
      },
      {
        accessorKey: "accrued_interest",
        header: "Interest Till Date",
        cell: ({ getValue }) => <span className={cn("font-mono-num text-emerald-500", blur)}>{formatINR(Number(getValue()))}</span>,
      },
      {
        accessorKey: "current_value",
        header: "Current Value",
        cell: ({ getValue }) => <span className={cn("font-mono-num font-semibold", blur)}>{formatINR(Number(getValue()))}</span>,
      },
      { accessorKey: "nominee", header: "Nominee", cell: ({ getValue }) => (getValue() as string | null) ?? <Badge variant="rose">Missing</Badge> },
      {
        id: "actions",
        header: "Actions",
        cell: ({ row }) => (
          <div className="flex gap-1">
            <Button
              size="icon"
              variant="ghost"
              aria-label={`Edit ${row.original.bank}`}
              onClick={() =>
                setEditFd({
                  id: row.original.id,
                  fd_type: row.original.fd_type,
                  payout_type: row.original.payout_type,
                  compounding_freq: row.original.compounding_freq,
                  bank: row.original.bank,
                  account_ref: row.original.account_ref ?? "",
                  principal: String(row.original.principal),
                  monthly_installment: String(row.original.monthly_installment ?? 0),
                  interest_rate: String(row.original.interest_rate),
                  periodic_payout: row.original.periodic_payout ? String(row.original.periodic_payout) : "",
                  start_date: row.original.start_date,
                  tenure_days: String(row.original.tenure_days ?? diffDaysISO(row.original.start_date, row.original.maturity_date)),
                  maturity_date: row.original.maturity_date,
                  nominee: row.original.nominee ?? "",
                  auto_renew: Boolean(row.original.auto_renew),
                  is_closed: row.original.is_closed,
                })
              }
            >
              <Pencil className="h-3.5 w-3.5" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              aria-label={`Delete ${row.original.bank}`}
              onClick={() => deleteFixedDeposit(row.original.id).then(load)}
            >
              <Trash2 className="h-3.5 w-3.5 text-rose-500" />
            </Button>
          </div>
        ),
      },
    ],
    [blur, load],
  );

  const totalAnnualInt = (fds?.deposits ?? []).filter((d) => !d.is_closed).reduce((s, d) => s + (d.annual_interest ?? 0), 0);

  const fdBankOption = React.useMemo(() => {
    const byBank: Record<string, { principal: number; maturity: number; annualInt: number }> = {};
    for (const d of (fds?.deposits ?? []).filter((x) => !x.is_closed)) {
      if (!byBank[d.bank]) byBank[d.bank] = { principal: 0, maturity: 0, annualInt: 0 };
      byBank[d.bank].principal += d.principal;
      byBank[d.bank].maturity += d.maturity_value;
      byBank[d.bank].annualInt += d.annual_interest ?? 0;
    }
    const banks = Object.keys(byBank);
    return {
      tooltip: {
        trigger: "axis" as const,
        formatter: (params: unknown) => {
          const items = Array.isArray(params) ? params : [];
          if (!items.length) return "";
          const bName = (items[0] as { name?: string }).name ?? "";
          const row = byBank[bName];
          if (!row) return "";
          const fmt = (v: number) => (privacyMode ? "•••••" : formatINR(v));
          return [
            `<div style="font-weight:600;margin-bottom:4px">${bName}</div>`,
            `<div>Principal: <b>${fmt(row.principal)}</b></div>`,
            `<div>Maturity Value: <b>${fmt(row.maturity)}</b></div>`,
            `<div style="color:#10b981">Annual Interest: <b>${fmt(row.annualInt)}/yr</b></div>`,
          ].join("");
        },
      },
      legend: { top: 0, textStyle: { fontSize: 11 } },
      grid: { left: 56, right: 16, top: 34, bottom: 28 },
      xAxis: { type: "category" as const, data: banks, axisLabel: { fontSize: 10 } },
      yAxis: {
        type: "value" as const,
        axisLabel: { fontSize: 10, formatter: (v: number) => (privacyMode ? "•••" : formatINRCompact(v)) },
      },
      series: [
        { name: "Principal", type: "bar" as const, data: banks.map((b) => Math.round(byBank[b].principal)), itemStyle: { color: "#64748b" } },
        { name: "Maturity Value", type: "bar" as const, data: banks.map((b) => Math.round(byBank[b].maturity)), itemStyle: { color: "#3b82f6" } },
        { name: "Annual Interest", type: "bar" as const, data: banks.map((b) => Math.round(byBank[b].annualInt)), itemStyle: { color: "#10b981" } },
      ],
    };
  }, [fds?.deposits, privacyMode]);

  const ppfTimelineOption = React.useMemo(() => {
    const pts = ppf?.timeline ?? [];
    return {
      tooltip: {
        trigger: "axis" as const,
        formatter: (params: unknown) => {
          const items = Array.isArray(params) ? params : [];
          if (!items.length) return "";
          const idx = (items[0] as { dataIndex?: number }).dataIndex ?? 0;
          const pt = pts[idx];
          if (!pt) return "";
          const fmt = (v: number) => (privacyMode ? "•••••" : formatINR(v));
          return [
            `<div style="font-weight:600;margin-bottom:4px">${formatDateIN(pt.date)}</div>`,
            `<div>Total Balance: <b>${fmt(pt.balance)}</b></div>`,
            `<div>Contributions: ${fmt(pt.contributions)}</div>`,
            `<div style="color:#10b981">Interest Earned: <b>${fmt(pt.interest)}</b></div>`,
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
        { name: "Total Balance", type: "line" as const, smooth: true, showSymbol: false, areaStyle: { opacity: 0.2, color: "#10b981" }, itemStyle: { color: "#10b981" }, data: pts.map((p) => p.balance) },
        { name: "Contributions", type: "line" as const, smooth: true, showSymbol: false, lineStyle: { type: "dashed" as const }, itemStyle: { color: "#64748b" }, data: pts.map((p) => p.contributions) },
        { name: "Interest Earned", type: "line" as const, smooth: true, showSymbol: false, itemStyle: { color: "#f59e0b" }, data: pts.map((p) => p.interest) },
      ],
    };
  }, [ppf?.timeline, privacyMode]);

  return (
    <AppShell onDataMutated={load}>
      <div className="grid grid-cols-2 gap-2.5 sm:gap-4 sm:grid-cols-3">
        <Card>
          <CardHeader className="pb-1">
            <CardDescription>FD / RD Current Value</CardDescription>
            <CardTitle className={cn("font-mono-num text-lg sm:text-2xl truncate", blur)}>{formatINR(fds?.total_current_value ?? 0)}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-[var(--muted-foreground)]">
            {(fds?.deposits ?? []).filter((d) => !d.is_closed).length} active deposits
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Total Annual FD Interest</CardDescription>
            <CardTitle className={cn("font-mono-num text-lg sm:text-2xl text-emerald-500 truncate", blur)}>{formatINR(totalAnnualInt)}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-[var(--muted-foreground)]">
            Across cumulative &amp; periodic payout FDs
          </CardContent>
        </Card>
        <Card className="col-span-2 sm:col-span-1">
          <CardHeader className="pb-1">
            <CardDescription>PPF / EPF / VPF Balance</CardDescription>
            <CardTitle className={cn("font-mono-num text-lg sm:text-2xl truncate", blur)}>{formatINR(ppf?.total_balance ?? 0)}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-[var(--muted-foreground)]">
            {(ppf?.accounts ?? []).length} retirement / provident account(s)
          </CardContent>
        </Card>
      </div>

      {(fds?.dicgc_warnings ?? []).length > 0 && (
        <Card className="border-amber-500/40 bg-amber-500/5">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-amber-500">
              <AlertTriangle className="h-4 w-4" />
              DICGC ₹5 Lakh Bank Exposure Concentration Alert
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2 text-xs">
            {fds?.dicgc_warnings.map((w) => (
              <Badge key={`${w.holder_id}-${w.bank}`} variant="amber">
                {w.holder_name} @ {w.bank}:{" "}
                <span className={blur}>
                  {formatINR(w.total_exposure)} (+{formatINR(w.excess_above_5l)} uninsured)
                </span>
              </Badge>
            ))}
          </CardContent>
        </Card>
      )}

      {((fds?.deposits ?? []).length > 0 || (ppf?.timeline ?? []).length > 0) && (
        <div className="grid gap-4 lg:grid-cols-2">
          {(fds?.deposits ?? []).length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>FD Portfolio by Bank</CardTitle>
                <CardDescription>Principal, Maturity Value &amp; Annual Interest comparison</CardDescription>
              </CardHeader>
              <CardContent>
                <EChartBox option={fdBankOption} height={240} />
              </CardContent>
            </Card>
          )}
          {(ppf?.timeline ?? []).length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>PPF / EPF Corpus Growth Curve</CardTitle>
                <CardDescription>Cumulative Contributions vs. Tax-Free Interest Earned</CardDescription>
              </CardHeader>
              <CardContent>
                <EChartBox option={ppfTimelineOption} height={240} />
              </CardContent>
            </Card>
          )}
        </div>
      )}

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle>Fixed &amp; Recurring Deposits</CardTitle>
            <CardDescription>Cumulative, Monthly / Quarterly / Half-Yearly / Annual Payout, Tax Saver &amp; RD</CardDescription>
          </div>
          <Button size="sm" onClick={() => setShowAddFd(!showAddFd)}>
            <Plus className="h-3.5 w-3.5" />
            Add FD / RD
          </Button>
        </CardHeader>
        <CardContent className="space-y-4">
          {showAddFd && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setAddErr(null);
                const hid = Number(selectedHolderId ?? addHolderId);
                if (!hid) {
                  setAddErr("Please select which PAN holder owns this Fixed Deposit.");
                  return;
                }
                const isRd = newFd.fd_type === "RD";
                const amt = Number(isRd ? newFd.monthly_installment || newFd.principal : newFd.principal);
                if (!newFd.bank.trim() || !(amt > 0)) {
                  setAddErr("Please enter Bank and Principal / Installment amount.");
                  return;
                }
                const periodicVal = Number(newFd.periodic_payout);
                await createFixedDeposit({
                  holder_id: hid,
                  fd_type: newFd.fd_type,
                  payout_type: isRd ? "CUMULATIVE" : newFd.payout_type,
                  compounding_freq: newFd.compounding_freq,
                  bank: newFd.bank.trim(),
                  account_ref: newFd.account_ref.trim() || null,
                  principal: amt,
                  monthly_installment: isRd ? amt : 0,
                  interest_rate: Number(newFd.interest_rate),
                  periodic_payout: !isRd && newFd.payout_type !== "CUMULATIVE" && periodicVal > 0 ? periodicVal : null,
                  start_date: newFd.start_date,
                  maturity_date: newFd.maturity_date,
                  nominee: newFd.nominee.trim() || null,
                  auto_renew: newFd.auto_renew,
                  count: Math.max(1, Math.min(50, Number(newFd.count || 1))),
                });
                setNewFd((prev) => ({
                  ...prev,
                  bank: "",
                  account_ref: "",
                  principal: "",
                  monthly_installment: "",
                  periodic_payout: "",
                  count: "1",
                }));
                setShowAddFd(false);
                await load();
              }}
              className="grid gap-2 sm:grid-cols-4 rounded-lg border border-[var(--border)] bg-[var(--muted)]/20 p-3 text-xs"
            >
              {addErr && (
                <div className="sm:col-span-4">
                  <Badge variant="rose">{addErr}</Badge>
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
                  <option value="">— Select PAN Holder —</option>
                  {holders.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.name} ({h.pan})
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">Deposit Type</span>
                <select
                  value={newFd.fd_type}
                  onChange={(e) => {
                    const ft = e.target.value;
                    const defaultDays = ft === "TAX_SAVER" ? 1826 : Number(newFd.tenure_days || 365);
                    setNewFd((prev) => ({
                      ...prev,
                      fd_type: ft,
                      payout_type: ft === "RD" ? "CUMULATIVE" : prev.payout_type,
                      tenure_days: String(defaultDays),
                      maturity_date: addDaysISO(prev.start_date, defaultDays) || prev.maturity_date,
                    }));
                  }}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
                >
                  <option value="FD">Fixed Deposit (FD)</option>
                  <option value="TAX_SAVER">Tax Saver FD (5Y Sec 80C)</option>
                  <option value="FLEXI">Flexi / Auto-Sweep FD</option>
                  <option value="RD">Recurring Deposit (RD)</option>
                </select>
              </label>
              {newFd.fd_type !== "RD" && (
                <label className="space-y-1">
                  <span className="text-[10px] text-[var(--muted-foreground)]">Payout / Interest Mode</span>
                  <select
                    value={newFd.payout_type}
                    onChange={(e) => setNewFd({ ...newFd, payout_type: e.target.value })}
                    className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
                  >
                    <option value="CUMULATIVE">Cumulative (Reinvested till Maturity)</option>
                    <option value="MONTHLY_PAYOUT">Monthly Payout</option>
                    <option value="QUARTERLY_PAYOUT">Quarterly Payout</option>
                    <option value="HALF_YEARLY_PAYOUT">Half-Yearly Payout</option>
                    <option value="ANNUAL_PAYOUT">Annual Payout</option>
                  </select>
                </label>
              )}
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">Compounding Basis</span>
                <select
                  value={newFd.compounding_freq}
                  onChange={(e) => setNewFd({ ...newFd, compounding_freq: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
                >
                  <option value="QUARTERLY">Quarterly (Indian Bank Std)</option>
                  <option value="MONTHLY">Monthly</option>
                  <option value="HALF_YEARLY">Half-Yearly</option>
                  <option value="ANNUALLY">Annually</option>
                  <option value="SIMPLE">Simple Interest</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">Bank / Issuer *</span>
                <input
                  placeholder="e.g. HDFC Bank / SBI / Unity"
                  value={newFd.bank}
                  onChange={(e) => setNewFd({ ...newFd, bank: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">
                  {newFd.fd_type === "RD" ? "Monthly Installment ₹ *" : "Deposit Principal ₹ *"}
                </span>
                <input
                  type="number"
                  step="any"
                  placeholder={newFd.fd_type === "RD" ? "e.g. 10000" : "e.g. 50000"}
                  value={newFd.fd_type === "RD" ? newFd.monthly_installment : newFd.principal}
                  onChange={(e) =>
                    newFd.fd_type === "RD"
                      ? setNewFd({ ...newFd, monthly_installment: e.target.value, principal: e.target.value })
                      : setNewFd({ ...newFd, principal: e.target.value })
                  }
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">Interest Rate (% p.a.) *</span>
                <input
                  type="number"
                  step="0.01"
                  placeholder="e.g. 7.40"
                  value={newFd.interest_rate}
                  onChange={(e) => setNewFd({ ...newFd, interest_rate: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                />
              </label>
              {newFd.fd_type !== "RD" && newFd.payout_type !== "CUMULATIVE" && (
                <label className="space-y-1">
                  <span className="text-[10px] text-[var(--muted-foreground)]">
                    Exact Payout ₹/{PAYOUT_PERIOD_DIVISOR[newFd.payout_type] === 12 ? "mo" : PAYOUT_PERIOD_DIVISOR[newFd.payout_type] === 4 ? "qtr" : "period"} (Optional)
                  </span>
                  <input
                    type="number"
                    step="any"
                    placeholder="Auto if blank (e.g. 302)"
                    value={newFd.periodic_payout}
                    onChange={(e) => setNewFd({ ...newFd, periodic_payout: e.target.value })}
                    className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                  />
                </label>
              )}
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">Start Date</span>
                <DateInput
                  value={newFd.start_date}
                  onChange={(v) => {
                    const d = Number(newFd.tenure_days || 0);
                    setNewFd((prev) => ({
                      ...prev,
                      start_date: v,
                      maturity_date: d > 0 ? addDaysISO(v, d) || prev.maturity_date : prev.maturity_date,
                    }));
                  }}
                />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">Tenure (Days)</span>
                <input
                  type="number"
                  placeholder="e.g. 390"
                  value={newFd.tenure_days}
                  onChange={(e) => {
                    const daysStr = e.target.value;
                    const d = Number(daysStr);
                    setNewFd((prev) => ({
                      ...prev,
                      tenure_days: daysStr,
                      maturity_date: d > 0 ? addDaysISO(prev.start_date, d) || prev.maturity_date : prev.maturity_date,
                    }));
                  }}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">Maturity Date</span>
                <DateInput
                  value={newFd.maturity_date}
                  onChange={(v) =>
                    setNewFd((prev) => ({
                      ...prev,
                      maturity_date: v,
                      tenure_days: String(diffDaysISO(prev.start_date, v)),
                    }))
                  }
                />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">FD / Receipt Ref</span>
                <input
                  placeholder="Optional"
                  value={newFd.account_ref}
                  onChange={(e) => setNewFd({ ...newFd, account_ref: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">No. of identical FDs (Batch)</span>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={newFd.count}
                  onChange={(e) => setNewFd({ ...newFd, count: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">Nominee</span>
                <input
                  placeholder="Optional"
                  value={newFd.nominee}
                  onChange={(e) => setNewFd({ ...newFd, nominee: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
                />
              </label>
              <label className="flex items-center gap-2 self-end pb-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={newFd.auto_renew}
                  onChange={(e) => setNewFd({ ...newFd, auto_renew: e.target.checked })}
                />
                <span>Auto-Renew at Maturity</span>
              </label>
              {(() => {
                const pv = computeFdPreview({
                  principal: Number(newFd.principal),
                  ratePct: Number(newFd.interest_rate),
                  startDate: newFd.start_date,
                  maturityDate: newFd.maturity_date,
                  fdType: newFd.fd_type,
                  payoutType: newFd.payout_type,
                  compoundingFreq: newFd.compounding_freq,
                  monthlyInstallment: Number(newFd.monthly_installment),
                  periodicPayout: Number(newFd.periodic_payout),
                });
                if (!pv) return null;
                const batchCount = Math.max(1, Number(newFd.count || 1));
                return (
                  <div className="sm:col-span-4 rounded border border-emerald-500/30 bg-emerald-500/5 px-3 py-2 flex flex-wrap gap-4 text-[11px] font-mono-num">
                    <span>Tenure: <strong>{pv.days} days</strong></span>
                    <span>Maturity Value: <strong>{formatINR(pv.maturityValue)}</strong></span>
                    <span>Annual Interest: <strong className="text-emerald-500">{formatINR(pv.annualInterest)}/yr</strong></span>
                    {pv.payoutPerPeriod > 0 && (
                      <span>Est. Payout: <strong>{formatINR(pv.payoutPerPeriod)}/{PAYOUT_PERIOD_DIVISOR[newFd.payout_type] === 12 ? "mo" : "period"}</strong></span>
                    )}
                    <span>Eff. Yield: <strong>{pv.effYieldPct}%</strong></span>
                    {batchCount > 1 && (
                      <span className="text-amber-500">
                        Creating {batchCount} FDs = {formatINR(Number(newFd.principal || 0) * batchCount)} total ({formatINR(pv.annualInterest * batchCount)}/yr)
                      </span>
                    )}
                  </div>
                );
              })()}
              <div className="sm:col-span-4 flex justify-end pt-1">
                <Button type="submit" size="sm">
                  {Number(newFd.count || 1) > 1 ? `Add ${newFd.count} FDs` : newFd.fd_type === "RD" ? "Add RD" : "Add FD"}
                </Button>
              </div>
            </form>
          )}

          {editFd && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const isRd = editFd.fd_type === "RD";
                const amt = Number(isRd ? editFd.monthly_installment || editFd.principal : editFd.principal);
                const periodicVal = Number(editFd.periodic_payout || 0);
                await updateFixedDeposit(editFd.id, {
                  fd_type: editFd.fd_type,
                  payout_type: isRd ? "CUMULATIVE" : editFd.payout_type,
                  compounding_freq: editFd.compounding_freq,
                  bank: editFd.bank.trim(),
                  account_ref: editFd.account_ref.trim() || null,
                  principal: amt,
                  monthly_installment: isRd ? amt : 0,
                  interest_rate: Number(editFd.interest_rate),
                  periodic_payout: !isRd && editFd.payout_type !== "CUMULATIVE" && periodicVal > 0 ? periodicVal : 0,
                  start_date: editFd.start_date,
                  maturity_date: editFd.maturity_date,
                  nominee: editFd.nominee.trim() || null,
                  auto_renew: editFd.auto_renew,
                  is_closed: editFd.is_closed,
                });
                setEditFd(null);
                await load();
              }}
              className="grid gap-2 sm:grid-cols-4 rounded-lg border border-emerald-500/40 bg-emerald-500/5 p-3 text-xs"
            >
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">Deposit Type</span>
                <select value={editFd.fd_type} onChange={(e) => setEditFd({ ...editFd, fd_type: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2">
                  <option value="FD">Fixed Deposit (FD)</option>
                  <option value="TAX_SAVER">Tax Saver FD (5Y)</option>
                  <option value="FLEXI">Flexi / Auto-Sweep FD</option>
                  <option value="RD">Recurring Deposit (RD)</option>
                </select>
              </label>
              {editFd.fd_type !== "RD" && (
                <label className="space-y-1">
                  <span className="text-[10px] text-[var(--muted-foreground)]">Payout Mode</span>
                  <select value={editFd.payout_type} onChange={(e) => setEditFd({ ...editFd, payout_type: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2">
                    <option value="CUMULATIVE">Cumulative</option>
                    <option value="MONTHLY_PAYOUT">Monthly Payout</option>
                    <option value="QUARTERLY_PAYOUT">Quarterly Payout</option>
                    <option value="HALF_YEARLY_PAYOUT">Half-Yearly Payout</option>
                    <option value="ANNUAL_PAYOUT">Annual Payout</option>
                  </select>
                </label>
              )}
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">Compounding</span>
                <select value={editFd.compounding_freq} onChange={(e) => setEditFd({ ...editFd, compounding_freq: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2">
                  <option value="QUARTERLY">Quarterly</option>
                  <option value="MONTHLY">Monthly</option>
                  <option value="HALF_YEARLY">Half-Yearly</option>
                  <option value="ANNUALLY">Annually</option>
                  <option value="SIMPLE">Simple</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">Bank / Issuer</span>
                <input value={editFd.bank} onChange={(e) => setEditFd({ ...editFd, bank: e.target.value })} placeholder="Bank" className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2" />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">FD / Receipt Ref</span>
                <input value={editFd.account_ref} onChange={(e) => setEditFd({ ...editFd, account_ref: e.target.value })} placeholder="Ref" className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2" />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">
                  {editFd.fd_type === "RD" ? "Monthly Installment ₹" : "Principal ₹"}
                </span>
                <input
                  type="number"
                  step="any"
                  value={editFd.fd_type === "RD" ? editFd.monthly_installment : editFd.principal}
                  onChange={(e) =>
                    editFd.fd_type === "RD"
                      ? setEditFd({ ...editFd, monthly_installment: e.target.value, principal: e.target.value })
                      : setEditFd({ ...editFd, principal: e.target.value })
                  }
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">Rate %</span>
                <input type="number" step="0.01" value={editFd.interest_rate} onChange={(e) => setEditFd({ ...editFd, interest_rate: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
              </label>
              {editFd.fd_type !== "RD" && editFd.payout_type !== "CUMULATIVE" && (
                <label className="space-y-1">
                  <span className="text-[10px] text-[var(--muted-foreground)]">Exact Payout ₹/period</span>
                  <input type="number" step="any" placeholder="Auto" value={editFd.periodic_payout} onChange={(e) => setEditFd({ ...editFd, periodic_payout: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                </label>
              )}
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">Start Date</span>
                <DateInput
                  value={editFd.start_date}
                  onChange={(v) => {
                    const d = Number(editFd.tenure_days || 0);
                    setEditFd({
                      ...editFd,
                      start_date: v,
                      maturity_date: d > 0 ? addDaysISO(v, d) || editFd.maturity_date : editFd.maturity_date,
                    });
                  }}
                />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">Tenure (Days)</span>
                <input
                  type="number"
                  value={editFd.tenure_days}
                  onChange={(e) => {
                    const d = Number(e.target.value);
                    setEditFd({
                      ...editFd,
                      tenure_days: e.target.value,
                      maturity_date: d > 0 ? addDaysISO(editFd.start_date, d) || editFd.maturity_date : editFd.maturity_date,
                    });
                  }}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">Maturity Date</span>
                <DateInput
                  value={editFd.maturity_date}
                  onChange={(v) => setEditFd({ ...editFd, maturity_date: v, tenure_days: String(diffDaysISO(editFd.start_date, v)) })}
                />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">Nominee</span>
                <input value={editFd.nominee} onChange={(e) => setEditFd({ ...editFd, nominee: e.target.value })} placeholder="Nominee" className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2" />
              </label>
              <div className="flex items-center gap-4 self-end pb-1.5">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={editFd.auto_renew} onChange={(e) => setEditFd({ ...editFd, auto_renew: e.target.checked })} />
                  <span>Auto-Renew</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={editFd.is_closed} onChange={(e) => setEditFd({ ...editFd, is_closed: e.target.checked })} />
                  <span>Closed</span>
                </label>
              </div>
              <div className="sm:col-span-4 flex gap-2 pt-1">
                <Button type="submit" size="sm">Save Changes</Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => setEditFd(null)}>Cancel</Button>
              </div>
            </form>
          )}

          <DataTable data={fds?.deposits ?? []} columns={fdCols} exportFilename="koshx-fds.csv" stickyFirstColumn />
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle>PPF / EPF / VPF Accounts</CardTitle>
            <CardDescription>Log contributions, annual interest credits, or withdrawals</CardDescription>
          </div>
          <Button size="sm" variant="outline" onClick={() => setShowAddPpf(!showAddPpf)}>
            <Plus className="h-3.5 w-3.5" />
            Add PPF / EPF Account
          </Button>
        </CardHeader>
        <CardContent className="space-y-3 text-xs">
          {showAddPpf && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const hid = Number(selectedHolderId ?? addHolderId);
                if (!hid || !newPpf.institution.trim()) return;
                await createPpfAccount({
                  holder_id: hid,
                  account_type: newPpf.account_type,
                  institution: newPpf.institution.trim(),
                  account_number: newPpf.account_number.trim() || null,
                  start_date: newPpf.start_date,
                  interest_rate: Number(newPpf.interest_rate || 7.1),
                });
                setNewPpf({ ...newPpf, account_number: "" });
                setShowAddPpf(false);
                await load();
              }}
              className="grid gap-2 sm:grid-cols-5 rounded-lg border border-[var(--border)] bg-[var(--muted)]/20 p-3"
            >
              <select
                value={selectedHolderId ?? addHolderId}
                onChange={(e) => setAddHolderId(e.target.value ? Number(e.target.value) : "")}
                disabled={selectedHolderId !== null}
                className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2"
              >
                <option value="">— Select PAN —</option>
                {holders.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name} ({h.pan})
                  </option>
                ))}
              </select>
              <select
                value={newPpf.account_type}
                onChange={(e) => setNewPpf({ ...newPpf, account_type: e.target.value })}
                className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2"
              >
                <option value="PPF">PPF</option>
                <option value="EPF">EPF</option>
                <option value="VPF">VPF</option>
              </select>
              <input placeholder="Institution (e.g. SBI)" value={newPpf.institution} onChange={(e) => setNewPpf({ ...newPpf, institution: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2" />
              <input placeholder="Account No." value={newPpf.account_number} onChange={(e) => setNewPpf({ ...newPpf, account_number: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2" />
              <div className="flex gap-1">
                <DateInput value={newPpf.start_date} onChange={(v) => setNewPpf({ ...newPpf, start_date: v })} />
                <Button type="submit" size="sm">Add</Button>
              </div>
            </form>
          )}

          {(ppf?.accounts ?? []).length > 0 && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const aid = ppfEntry.account_id || ppf?.accounts[0]?.id;
                if (!aid || !ppfEntry.amount) return;
                await addPpfLedgerEntry({
                  account_id: aid,
                  date: ppfEntry.date,
                  entry_type: ppfEntry.entry_type,
                  amount: Number(ppfEntry.amount),
                });
                setPpfEntry({ ...ppfEntry, amount: "" });
                await load();
              }}
              className="grid gap-2 sm:grid-cols-4 pb-2 border-b border-[var(--border)]"
            >
              <select value={ppfEntry.account_id || ppf?.accounts[0]?.id || ""} onChange={(e) => setPpfEntry({ ...ppfEntry, account_id: Number(e.target.value) })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2">
                {(ppf?.accounts ?? []).map((pa) => <option key={pa.id} value={pa.id}>{pa.account_type} ({pa.institution})</option>)}
              </select>
              <select value={ppfEntry.entry_type} onChange={(e) => setPpfEntry({ ...ppfEntry, entry_type: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2">
                <option value="CONTRIBUTION">Contribution</option>
                <option value="INTEREST">Annual Interest</option>
                <option value="WITHDRAWAL">Withdrawal</option>
              </select>
              <DateInput value={ppfEntry.date} onChange={(v) => setPpfEntry({ ...ppfEntry, date: v })} />
              <div className="flex gap-1">
                <input type="number" placeholder="Amount ₹" value={ppfEntry.amount} onChange={(e) => setPpfEntry({ ...ppfEntry, amount: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                <Button type="submit" size="sm">Log</Button>
              </div>
            </form>
          )}

          <div className="divide-y divide-[var(--border)]">
            {(ppf?.accounts ?? []).map((pa) =>
              editPpf?.id === pa.id ? (
                <div key={pa.id} className="flex flex-wrap items-center gap-2 py-2.5">
                  <input value={editPpf.institution} onChange={(e) => setEditPpf({ ...editPpf, institution: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2" />
                  <input value={editPpf.account_number} onChange={(e) => setEditPpf({ ...editPpf, account_number: e.target.value })} placeholder="Account No." className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2" />
                  <input type="number" step="0.01" value={editPpf.interest_rate} onChange={(e) => setEditPpf({ ...editPpf, interest_rate: e.target.value })} className="h-8 w-20 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                  <Button size="sm" variant="outline" onClick={async () => { await updatePpfAccount(editPpf.id, { institution: editPpf.institution, account_number: editPpf.account_number || null, interest_rate: Number(editPpf.interest_rate) }); setEditPpf(null); await load(); }}>
                    <Check className="h-3.5 w-3.5 text-emerald-500" /> Save
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setEditPpf(null)}>
                    <X className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ) : (
                <div key={pa.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <div>
                    <div className="font-medium">{pa.account_type} &mdash; {pa.institution} ({pa.account_number})</div>
                    <div className="text-[10px] text-[var(--muted-foreground)]">{pa.holder_name} &bull; Rate {pa.interest_rate}%</div>
                  </div>
                  <div className="flex items-center gap-3 font-mono-num">
                    <span className={blur}>Contrib: {formatINR(pa.total_contributed)}</span>
                    <span className={cn("text-emerald-500", blur)}>Int: {formatINR(pa.total_interest)}</span>
                    <span className={cn("font-semibold", blur)}>Bal: {formatINR(pa.balance)}</span>
                    <Button size="icon" variant="ghost" aria-label={`Edit ${pa.institution}`} onClick={() => setEditPpf({ id: pa.id, institution: pa.institution, account_number: pa.account_number ?? "", interest_rate: String(pa.interest_rate) })}>
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button size="icon" variant="ghost" aria-label={`Delete ${pa.institution}`} onClick={() => deletePpfAccount(pa.id).then(load)}>
                      <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                    </Button>
                  </div>
                </div>
              ),
            )}
          </div>
        </CardContent>
      </Card>
    </AppShell>
  );
}
