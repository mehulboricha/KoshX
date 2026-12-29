"use client";

import * as React from "react";
import Link from "next/link";
import { Check, Download, Pencil, Plus, Save, Trash2, X } from "lucide-react";
import { useGlobalFilters } from "@/components/filter-context";
import { AppShell } from "@/components/layout/app-shell";
import { useAppTheme } from "@/components/theme-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DataTable } from "@/components/ui/data-table";
import { KpiSkeletonGrid } from "@/components/ui/skeleton";
import { DateInput } from "@/components/ui/date-input";
import {
  addTaxPaid,
  deleteTaxPaid,
  fetchCapitalGainsMatrix,
  fetchTaxesPaidHistory,
  fetchTaxSummary,
  saveTaxManualIncome,
  updateTaxPaid,
  type CapitalGainsMatrixResponse,
  type CapitalGainsMatrixRow,
  type TaxesPaidHistoryResponse,
  type TaxSummaryResponse,
} from "@/lib/api";
import { type ColumnDef } from "@tanstack/react-table";
import { formatDateIN, formatINR, getIndianFY, getTodayIST } from "@/lib/format";
import { useUrlParam } from "@/lib/url-state";
import { cn } from "@/lib/utils";

const FYS = [
  "FY 2026-27",
  "FY 2025-26",
  "FY 2024-25",
  "FY 2023-24",
  "FY 2022-23",
  "FY 2021-22",
  "FY 2020-21",
  "FY 2019-20",
  "FY 2018-19",
];

function defaultDateForFy(fyStr: string, todayIso: string): string {
  if (fyStr === getIndianFY()) return todayIso;
  const yr = Number(fyStr.replace("FY", "").trim().split("-")[0]);
  if (!Number.isFinite(yr)) return todayIso;
  return `${yr + 1}-03-15`;
}

function TaxCenterInner() {
  const { holders, selectedHolderId } = useGlobalFilters();
  const { privacyMode } = useAppTheme();
  const todayIso = React.useMemo(() => getTodayIST(), []);
  const currentFy = React.useMemo(() => getIndianFY(), []);
  const [tab, setTab] = useUrlParam<"capital_gains" | "history" | "calculator">("tab", "capital_gains", [
    "capital_gains",
    "history",
    "calculator",
  ]);
  const [holderParam, setHolderParam] = useUrlParam<string>("holder", "");
  const holderId = holderParam && Number.isFinite(Number(holderParam)) ? Number(holderParam) : null;
  const [fy, setFy] = useUrlParam<string>("fy", currentFy, FYS);
  const [data, setData] = React.useState<TaxSummaryResponse | null>(null);
  const [cgMatrix, setCgMatrix] = React.useState<CapitalGainsMatrixResponse | null>(null);
  const [cgFilterFy, setCgFilterFy] = React.useState<string>("ALL");
  const [selectedCgCell, setSelectedCgCell] = React.useState<CapitalGainsMatrixRow | null>(null);
  const [paidHistory, setPaidHistory] = React.useState<TaxesPaidHistoryResponse | null>(null);
  const [histFilterFy, setHistFilterFy] = React.useState<string>("ALL");
  const [msg, setMsg] = React.useState<string | null>(null);

  const [histForm, setHistForm] = React.useState<{
    holder_id: number | "";
    fy: string;
    date: string;
    tax_type: string;
    source_or_challan: string;
    bsr_code: string;
    amount: string;
  }>({
    holder_id: selectedHolderId ?? "",
    fy: "FY 2025-26",
    date: "2026-03-15",
    tax_type: "ADVANCE_TAX",
    source_or_challan: "",
    bsr_code: "",
    amount: "",
  });

  const [editPaid, setEditPaid] = React.useState<{
    id: number;
    holder_id: number;
    fy: string;
    date: string;
    tax_type: string;
    source_or_challan: string;
    bsr_code: string;
    amount: string;
  } | null>(null);

  const [manual, setManual] = React.useState({
    savings_interest: 0,
    salary_income: 0,
    pension_income: 0,
    gross_rent: 0,
    municipal_tax: 0,
    home_loan_interest_24b: 0,
    is_house_self_occupied: true,
    other_income: 0,
    deduction_80c: 0,
    deduction_80d: 0,
    deduction_80ccd_1b: 0,
    deduction_80ccd_2: 0,
    deduction_80tta_ttb: 0,
    other_deductions: 0,
    bf_stcl: 0,
    bf_ltcl: 0,
  });

  const [paidForm, setPaidForm] = React.useState({
    date: getTodayIST(),
    tax_type: "ADVANCE_TAX",
    source_or_challan: "",
    amount: "",
  });

  const activeHolderId = selectedHolderId ?? holderId ?? holders[0]?.id ?? null;

  const loadReqRef = React.useRef(0);
  const load = React.useCallback(async () => {
    const reqId = ++loadReqRef.current;
    try {
      const [histRes, cgRes] = await Promise.all([
        fetchTaxesPaidHistory(selectedHolderId),
        fetchCapitalGainsMatrix(selectedHolderId),
      ]);
      if (reqId !== loadReqRef.current) return;
      setPaidHistory(histRes);
      setCgMatrix(cgRes);
    } catch {
      // ignore
    }
    if (!activeHolderId) return;
    try {
      const res = await fetchTaxSummary(activeHolderId, fy);
      if (reqId !== loadReqRef.current) return;
      setData(res);
      setManual({
        savings_interest: res.manual_income.savings_interest,
        salary_income: res.manual_income.salary_income,
        pension_income: res.manual_income.pension_income,
        gross_rent: res.manual_income.gross_rent,
        municipal_tax: res.manual_income.municipal_tax,
        home_loan_interest_24b: res.manual_income.home_loan_interest_24b,
        is_house_self_occupied: res.manual_income.is_house_self_occupied,
        other_income: res.manual_income.other_income,
        deduction_80c: res.manual_income.deduction_80c,
        deduction_80d: res.manual_income.deduction_80d,
        deduction_80ccd_1b: res.manual_income.deduction_80ccd_1b,
        deduction_80ccd_2: res.manual_income.deduction_80ccd_2,
        deduction_80tta_ttb: res.manual_income.deduction_80tta_ttb,
        other_deductions: res.manual_income.other_deductions,
        bf_stcl: res.manual_income.bf_stcl,
        bf_ltcl: res.manual_income.bf_ltcl,
      });
    } catch {
      // ignore
    }
  }, [activeHolderId, fy, selectedHolderId]);

  React.useEffect(() => {
    load();
  }, [load]);

  React.useEffect(() => {
    if (selectedHolderId) {
      setHistForm((prev) => ({ ...prev, holder_id: selectedHolderId }));
    } else if (holders.length > 0 && histForm.holder_id === "") {
      setHistForm((prev) => ({ ...prev, holder_id: holders[0].id }));
    }
  }, [selectedHolderId, holders, histForm.holder_id]);

  const handleSaveManual = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeHolderId) return;
    await saveTaxManualIncome({ holder_id: activeHolderId, fy, ...manual });
    setMsg(`Saved manual incomes & deductions for ${fy}.`);
    await load();
  };

  const handleAddPaid = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeHolderId || !paidForm.amount) return;
    await addTaxPaid({
      holder_id: activeHolderId,
      fy,
      date: paidForm.date,
      tax_type: paidForm.tax_type,
      source_or_challan: paidForm.source_or_challan || paidForm.tax_type,
      amount: Number(paidForm.amount),
    });
    setPaidForm({ ...paidForm, source_or_challan: "", amount: "" });
    await load();
  };

  const handleAddHistPaid = async (e: React.FormEvent) => {
    e.preventDefault();
    const hid = Number(selectedHolderId ?? histForm.holder_id);
    const amt = Number(histForm.amount);
    if (!hid || !(amt > 0)) return;
    await addTaxPaid({
      holder_id: hid,
      fy: histForm.fy,
      date: histForm.date,
      tax_type: histForm.tax_type,
      source_or_challan: histForm.source_or_challan || histForm.tax_type,
      bsr_code: histForm.bsr_code.trim() || null,
      amount: amt,
    });
    setMsg(`Recorded ${formatINR(amt)} (${histForm.tax_type}) for ${histForm.fy}.`);
    setHistForm((prev) => ({ ...prev, source_or_challan: "", bsr_code: "", amount: "" }));
    await load();
  };

  const blur = privacyMode ? "privacy-blur" : "";
  const cmp = data?.comparison;

  const filteredHistEntries = React.useMemo(() => {
    const entries = paidHistory?.entries ?? [];
    if (histFilterFy === "ALL") return entries;
    return entries.filter((e) => e.fy === histFilterFy);
  }, [paidHistory, histFilterFy]);

  type PaidEntryRow = TaxesPaidHistoryResponse["entries"][number];
  const paidHistCols = React.useMemo<ColumnDef<PaidEntryRow, unknown>[]>(
    () => [
      { accessorKey: "fy", header: "Financial Year" },
      {
        accessorKey: "holder_name",
        header: "PAN Holder",
        cell: ({ row }) => (
          <div>
            <div className="font-medium">{row.original.holder_name}</div>
            <div className="text-[10px] font-mono-num text-[var(--muted-foreground)]">{row.original.holder_pan}</div>
          </div>
        ),
      },
      { accessorKey: "date", header: "Date", cell: ({ getValue }) => formatDateIN(String(getValue())) },
      {
        accessorKey: "tax_type",
        header: "Type",
        cell: ({ getValue }) => <Badge variant="outline">{String(getValue())}</Badge>,
      },
      {
        accessorKey: "source_or_challan",
        header: "Source / Challan",
        cell: ({ row }) => (
          <div>
            <span>{row.original.source_or_challan || "—"}</span>
            {row.original.bsr_code && (
              <div className="text-[10px] font-mono-num text-[var(--muted-foreground)]">BSR {row.original.bsr_code}</div>
            )}
          </div>
        ),
      },
      {
        accessorKey: "amount",
        header: "Amount",
        cell: ({ getValue }) => <span className={cn("font-mono-num font-semibold", blur)}>{formatINR(Number(getValue()))}</span>,
      },
      {
        id: "actions",
        header: "Actions",
        cell: ({ row }) => (
          <div className="flex gap-1">
            <Button
              size="icon"
              variant="ghost"
              aria-label={`Edit tax paid ${row.original.id}`}
              onClick={() =>
                setEditPaid({
                  id: row.original.id,
                  holder_id: row.original.holder_id,
                  fy: row.original.fy,
                  date: row.original.date,
                  tax_type: row.original.tax_type,
                  source_or_challan: row.original.source_or_challan,
                  bsr_code: row.original.bsr_code ?? "",
                  amount: String(row.original.amount),
                })
              }
            >
              <Pencil className="h-3.5 w-3.5" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              aria-label={`Delete tax paid ${row.original.id}`}
              onClick={() => deleteTaxPaid(row.original.id).then(load)}
            >
              <Trash2 className="h-3.5 w-3.5 text-rose-500" />
            </Button>
          </div>
        ),
      },
    ],
    [blur, load],
  );

  const visibleHoldersMatrix = React.useMemo(
    () =>
      selectedHolderId
        ? (paidHistory?.holders ?? []).filter((h) => h.id === selectedHolderId)
        : (paidHistory?.holders ?? []),
    [paidHistory, selectedHolderId],
  );

  const cgVisibleFys = React.useMemo(() => {
    const fysList = cgMatrix?.fys ?? [];
    if (cgFilterFy === "ALL") return fysList;
    return fysList.filter((f) => f === cgFilterFy);
  }, [cgMatrix, cgFilterFy]);

  const cgActiveTotals = React.useMemo(() => {
    if (!cgMatrix) return { debt_stcg: 0, debt_ltcg: 0, equity_stcg: 0, equity_ltcg: 0, dividend: 0, total: 0 };
    if (cgFilterFy === "ALL") return cgMatrix.grand_total;
    return cgMatrix.fy_totals[cgFilterFy] ?? { debt_stcg: 0, debt_ltcg: 0, equity_stcg: 0, equity_ltcg: 0, dividend: 0, total: 0 };
  }, [cgMatrix, cgFilterFy]);

  const exportCgCsv = React.useCallback(() => {
    const rows = (cgMatrix?.rows ?? []).filter((r) => cgVisibleFys.includes(r.fy));
    const lines = [
      ["FY", "Holder", "PAN", "Debt STCG", "Debt LTCG", "Equity STCG", "Equity LTCG", "Dividend", "Total"].join(","),
      ...rows.map((r) =>
        [
          `"${r.fy}"`,
          `"${r.holder_name.replace(/"/g, '""')}"`,
          `"${r.holder_pan}"`,
          r.debt_stcg,
          r.debt_ltcg,
          r.equity_stcg,
          r.equity_ltcg,
          r.dividend,
          r.total,
        ].join(","),
      ),
    ];
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "koshx-capital-gains-dividend.csv";
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [cgMatrix, cgVisibleFys]);

  return (
    <AppShell onDataMutated={load}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">Indian Income Tax Center</h1>
          <p className="text-xs text-[var(--muted-foreground)]">
            Realized Capital Gains &amp; Dividend Matrix, Multi-PAN Taxes Paid History &amp; Regime Calculator
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant={tab === "capital_gains" ? "default" : "outline"}
            onClick={() => setTab("capital_gains")}
          >
            Capital Gains &amp; Dividend
          </Button>
          <Button
            size="sm"
            variant={tab === "history" ? "default" : "outline"}
            onClick={() => setTab("history")}
          >
            Taxes Paid (All FYs &amp; PANs)
          </Button>
          <Button
            size="sm"
            variant={tab === "calculator" ? "default" : "outline"}
            onClick={() => setTab("calculator")}
          >
            Income Tax Calculator
          </Button>
          <Link
            href="/tax/recurring-incomes"
            className="inline-flex h-9 md:h-8 items-center rounded-md border border-[var(--border)] px-3 text-xs font-medium hover:bg-[var(--accent)] transition-colors"
          >
            Recurring Incomes →
          </Link>
          {tab === "calculator" && (
            <>
              <select
                value={activeHolderId ?? ""}
                onChange={(e) => setHolderParam(e.target.value, undefined, "replace")}
                className="h-9 rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 text-xs"
              >
                {holders.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name} ({h.pan})
                  </option>
                ))}
              </select>
              <select
                value={fy}
                onChange={(e) => setFy(e.target.value, undefined, "replace")}
                className="h-9 rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 text-xs"
              >
                {FYS.map((f) => (
                  <option key={f} value={f}>{f}</option>
                ))}
              </select>
            </>
          )}
        </div>
      </div>

      {msg && <Badge variant="emerald">{msg}</Badge>}

      {tab === "capital_gains" ? (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {([
              ["Debt STCG", cgActiveTotals.debt_stcg],
              ["Debt LTCG", cgActiveTotals.debt_ltcg],
              ["Equity STCG", cgActiveTotals.equity_stcg],
              ["Equity LTCG", cgActiveTotals.equity_ltcg],
              ["Dividend (IDCW)", cgActiveTotals.dividend],
            ] as const).map(([label, val]) => (
              <Card key={label}>
                <CardHeader className="pb-1">
                  <CardDescription>{label} ({cgFilterFy === "ALL" ? "All FYs" : cgFilterFy})</CardDescription>
                  <CardTitle
                    className={cn(
                      "font-mono-num text-xl",
                      val > 0 ? "text-emerald-500" : val < 0 ? "text-rose-500" : "",
                      blur,
                    )}
                  >
                    {formatINR(val)}
                  </CardTitle>
                </CardHeader>
              </Card>
            ))}
          </div>

          <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle>Capital Gains &amp; Dividend Breakdown (FY &times; PAN Holder)</CardTitle>
                <CardDescription>
                  FIFO realized STCG / LTCG (with Jan 31, 2018 grandfathering, Sec 50AA debt rule, 36m/24m pre/post Jul 23 2024 rules) + IDCW payouts. Click any row to inspect trades.
                </CardDescription>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={cgFilterFy}
                  onChange={(e) => setCgFilterFy(e.target.value)}
                  className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs"
                >
                  <option value="ALL">All Financial Years</option>
                  {(cgMatrix?.fys ?? []).map((f) => (
                    <option key={f} value={f}>{f}</option>
                  ))}
                </select>
                <Button size="sm" variant="outline" className="h-8" onClick={exportCgCsv}>
                  <Download className="h-3.5 w-3.5" />
                  Export CSV
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[var(--muted)]/50 text-[var(--muted-foreground)]">
                    <tr>
                      <th className="px-3 py-2">FY</th>
                      <th className="px-3 py-2">Holder</th>
                      <th className="px-3 py-2 text-right">Debt STCG</th>
                      <th className="px-3 py-2 text-right">Debt LTCG</th>
                      <th className="px-3 py-2 text-right">Equity STCG</th>
                      <th className="px-3 py-2 text-right">Equity LTCG</th>
                      <th className="px-3 py-2 text-right">Dividend</th>
                      <th className="px-3 py-2 text-right">FY Net Total</th>
                    </tr>
                  </thead>
                  {cgVisibleFys.map((fyKey) => {
                    const fyRows = (cgMatrix?.rows ?? []).filter((r) => r.fy === fyKey);
                    const fyTot = cgMatrix?.fy_totals[fyKey];
                    const amtClass = (n: number) =>
                      cn(
                        "px-3 py-2 text-right font-mono-num",
                        n < 0 ? "text-rose-500" : n > 0 ? "text-emerald-500" : "text-[var(--muted-foreground)]",
                        blur,
                      );
                    return (
                      <tbody key={fyKey} className="divide-y divide-[var(--border)] border-t-2 border-[var(--border)]">
                        {fyRows.map((r, idx) => {
                          const isSelected =
                            selectedCgCell?.fy === r.fy && selectedCgCell?.holder_id === r.holder_id;
                          return (
                            <tr
                              key={`${r.fy}-${r.holder_id}`}
                              onClick={() =>
                                setSelectedCgCell((prev) =>
                                  prev?.fy === r.fy && prev?.holder_id === r.holder_id ? null : r,
                                )
                              }
                              className={cn(
                                "cursor-pointer hover:bg-[var(--muted)]/30",
                                isSelected && "bg-emerald-500/10",
                              )}
                            >
                              <td className="px-3 py-2 font-mono-num font-semibold">
                                {idx === 0 ? r.fy : ""}
                              </td>
                              <td className="px-3 py-2">
                                <span className="font-medium">{r.holder_name}</span>
                                <span className="ml-1.5 text-[10px] font-mono-num text-[var(--muted-foreground)]">
                                  ({r.holder_pan})
                                </span>
                              </td>
                              <td className={amtClass(r.debt_stcg)}>{formatINR(r.debt_stcg)}</td>
                              <td className={amtClass(r.debt_ltcg)}>{formatINR(r.debt_ltcg)}</td>
                              <td className={amtClass(r.equity_stcg)}>{formatINR(r.equity_stcg)}</td>
                              <td className={amtClass(r.equity_ltcg)}>{formatINR(r.equity_ltcg)}</td>
                              <td className={amtClass(r.dividend)}>{formatINR(r.dividend)}</td>
                              <td className={cn("px-3 py-2 text-right font-mono-num font-semibold", blur)}>
                                {formatINR(r.total)}
                              </td>
                            </tr>
                          );
                        })}
                        {fyTot && fyRows.length > 1 && (
                          <tr className="bg-[var(--muted)]/30 font-semibold">
                            <td className="px-3 py-1.5 text-[var(--muted-foreground)]">{fyKey} Total</td>
                            <td className="px-3 py-1.5 text-[var(--muted-foreground)]">Consolidated ({fyRows.length} PANs)</td>
                            <td className={amtClass(fyTot.debt_stcg)}>{formatINR(fyTot.debt_stcg)}</td>
                            <td className={amtClass(fyTot.debt_ltcg)}>{formatINR(fyTot.debt_ltcg)}</td>
                            <td className={amtClass(fyTot.equity_stcg)}>{formatINR(fyTot.equity_stcg)}</td>
                            <td className={amtClass(fyTot.equity_ltcg)}>{formatINR(fyTot.equity_ltcg)}</td>
                            <td className={amtClass(fyTot.dividend)}>{formatINR(fyTot.dividend)}</td>
                            <td className={cn("px-3 py-1.5 text-right font-mono-num", blur)}>{formatINR(fyTot.total)}</td>
                          </tr>
                        )}
                      </tbody>
                    );
                  })}
                  <tfoot className="border-t-2 border-[var(--border)] bg-[var(--muted)]/50 font-semibold">
                    <tr>
                      <td className="px-3 py-2">Grand Total</td>
                      <td className="px-3 py-2 text-[var(--muted-foreground)]">
                        {cgFilterFy === "ALL" ? "All Years" : cgFilterFy}
                      </td>
                      <td className={cn("px-3 py-2 text-right font-mono-num", blur)}>{formatINR(cgActiveTotals.debt_stcg)}</td>
                      <td className={cn("px-3 py-2 text-right font-mono-num", blur)}>{formatINR(cgActiveTotals.debt_ltcg)}</td>
                      <td className={cn("px-3 py-2 text-right font-mono-num", blur)}>{formatINR(cgActiveTotals.equity_stcg)}</td>
                      <td className={cn("px-3 py-2 text-right font-mono-num", blur)}>{formatINR(cgActiveTotals.equity_ltcg)}</td>
                      <td className={cn("px-3 py-2 text-right font-mono-num", blur)}>{formatINR(cgActiveTotals.dividend)}</td>
                      <td className={cn("px-3 py-2 text-right font-mono-num text-emerald-500", blur)}>
                        {formatINR(cgActiveTotals.total)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>

              {selectedCgCell && (
                <div className="space-y-2 rounded-lg border border-emerald-500/40 bg-emerald-500/5 p-3">
                  <div className="flex items-center justify-between text-xs">
                    <div className="font-semibold">
                      Itemized Breakdown: {selectedCgCell.holder_name} ({selectedCgCell.fy}) &mdash;{" "}
                      {selectedCgCell.details.length} event(s)
                    </div>
                    <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setSelectedCgCell(null)}>
                      <X className="h-3.5 w-3.5" />
                      Close
                    </Button>
                  </div>
                  {selectedCgCell.details.length === 0 ? (
                    <p className="text-xs text-[var(--muted-foreground)]">No realized capital gains or dividends recorded for this FY.</p>
                  ) : (
                    <div className="overflow-x-auto rounded border border-[var(--border)] bg-[var(--card)]">
                      <table className="w-full text-left text-[11px]">
                        <thead className="bg-[var(--muted)]/50 text-[var(--muted-foreground)]">
                          <tr>
                            <th className="px-2.5 py-1.5">Date</th>
                            <th className="px-2.5 py-1.5">Scheme / Asset</th>
                            <th className="px-2.5 py-1.5">Category</th>
                            <th className="px-2.5 py-1.5">Buy Date</th>
                            <th className="px-2.5 py-1.5 text-right">Units</th>
                            <th className="px-2.5 py-1.5 text-right">Cost</th>
                            <th className="px-2.5 py-1.5 text-right">Proceeds / Payout</th>
                            <th className="px-2.5 py-1.5 text-right">Gain / Dividend</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border)]">
                          {selectedCgCell.details.map((d, i) => (
                            <tr key={`${d.asset_id}-${d.date}-${i}`}>
                              <td className="px-2.5 py-1.5 font-mono-num">{formatDateIN(d.date)}</td>
                              <td className="px-2.5 py-1.5 max-w-[260px] truncate" title={d.asset_name}>
                                {d.asset_name}
                              </td>
                              <td className="px-2.5 py-1.5">
                                <Badge
                                  variant={
                                    d.category.includes("LTCG")
                                      ? "emerald"
                                      : d.category === "Dividend"
                                        ? "outline"
                                        : "amber"
                                  }
                                >
                                  {d.category}
                                </Badge>
                              </td>
                              <td className="px-2.5 py-1.5 font-mono-num">{d.buy_date ? formatDateIN(d.buy_date) : "—"}</td>
                              <td className={cn("px-2.5 py-1.5 text-right font-mono-num", blur)}>{d.units > 0 ? d.units.toFixed(3) : "—"}</td>
                              <td className={cn("px-2.5 py-1.5 text-right font-mono-num", blur)}>{d.cost > 0 ? formatINR(d.cost) : "—"}</td>
                              <td className={cn("px-2.5 py-1.5 text-right font-mono-num", blur)}>{formatINR(d.proceeds)}</td>
                              <td
                                className={cn(
                                  "px-2.5 py-1.5 text-right font-mono-num font-semibold",
                                  d.amount >= 0 ? "text-emerald-500" : "text-rose-500",
                                  blur,
                                )}
                              >
                                {formatINR(d.amount, { showSign: true })}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      ) : tab === "history" ? (
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Log Previous &amp; Current FY Taxes Paid (Per PAN)</CardTitle>
              <CardDescription>
                Enter historical Advance Tax, TDS, TCS, or Self-Assessment Tax for any PAN holder across any Financial Year
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleAddHistPaid} className="grid gap-2.5 sm:grid-cols-3 lg:grid-cols-7 text-xs">
                <label className="space-y-1">
                  <span className="text-[10px] text-[var(--muted-foreground)]">PAN Holder *</span>
                  <select
                    value={selectedHolderId ?? histForm.holder_id}
                    onChange={(e) => setHistForm({ ...histForm, holder_id: Number(e.target.value) })}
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
                  <span className="text-[10px] text-[var(--muted-foreground)]">Financial Year *</span>
                  <select
                    value={histForm.fy}
                    onChange={(e) =>
                      setHistForm({
                        ...histForm,
                        fy: e.target.value,
                        date: defaultDateForFy(e.target.value, todayIso),
                      })
                    }
                    className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
                  >
                    {Array.from(new Set([...FYS, ...(paidHistory?.fys ?? [])])).sort().reverse().map((f) => (
                      <option key={f} value={f}>{f}</option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-[10px] text-[var(--muted-foreground)]">Payment Date *</span>
                  <DateInput value={histForm.date} onChange={(v) => setHistForm({ ...histForm, date: v })} />
                </label>
                <label className="space-y-1">
                  <span className="text-[10px] text-[var(--muted-foreground)]">Tax Type *</span>
                  <select
                    value={histForm.tax_type}
                    onChange={(e) => setHistForm({ ...histForm, tax_type: e.target.value })}
                    className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
                  >
                    <option value="ADVANCE_TAX">Advance Tax</option>
                    <option value="TDS">TDS</option>
                    <option value="TCS">TCS</option>
                    <option value="SELF_ASSESSMENT">Self Assessment Tax</option>
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-[10px] text-[var(--muted-foreground)]">Challan / Deductor</span>
                  <input
                    placeholder="e.g. Challan 280 / Employer"
                    value={histForm.source_or_challan}
                    onChange={(e) => setHistForm({ ...histForm, source_or_challan: e.target.value })}
                    className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[10px] text-[var(--muted-foreground)]">BSR Code (opt.)</span>
                  <input
                    placeholder="7-digit BSR"
                    value={histForm.bsr_code}
                    onChange={(e) => setHistForm({ ...histForm, bsr_code: e.target.value })}
                    className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[10px] text-[var(--muted-foreground)]">Amount ₹ *</span>
                  <div className="flex gap-1.5">
                    <input
                      type="number"
                      step="any"
                      min="1"
                      placeholder="e.g. 45000"
                      value={histForm.amount}
                      onChange={(e) => setHistForm({ ...histForm, amount: e.target.value })}
                      className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                    />
                    <Button type="submit" size="sm" className="h-8 shrink-0">
                      <Plus className="h-3.5 w-3.5" />
                      Add
                    </Button>
                  </div>
                </label>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>FY &times; PAN Taxes Paid Matrix</CardTitle>
              <CardDescription>
                Click any cell to pre-select that PAN Holder &amp; FY above; click a row&apos;s FY badge to filter entries below
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[var(--muted)]/50 text-[var(--muted-foreground)]">
                    <tr>
                      <th className="px-3 py-2">Financial Year</th>
                      {visibleHoldersMatrix.map((h) => (
                        <th key={h.id} className="px-3 py-2 text-right">
                          <div>{h.name}</div>
                          <div className="text-[10px] font-mono-num font-normal">{h.pan}</div>
                        </th>
                      ))}
                      <th className="px-3 py-2 text-right">Family Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {(paidHistory?.matrix ?? []).map((row) => (
                      <tr key={row.fy} className="hover:bg-[var(--muted)]/20">
                        <td className="px-3 py-2">
                          <button
                            type="button"
                            onClick={() => {
                              setHistFilterFy((prev) => (prev === row.fy ? "ALL" : row.fy));
                              setHistForm((prev) => ({
                                ...prev,
                                fy: row.fy,
                                date: defaultDateForFy(row.fy, todayIso),
                              }));
                            }}
                            className={cn(
                              "font-mono-num font-medium hover:text-emerald-500 cursor-pointer",
                              histFilterFy === row.fy && "text-emerald-500 underline",
                            )}
                          >
                            {row.fy}
                          </button>
                        </td>
                        {visibleHoldersMatrix.map((h) => {
                          const amt = row.by_holder[String(h.id)] ?? 0;
                          return (
                            <td key={h.id} className="px-3 py-2 text-right font-mono-num">
                              <button
                                type="button"
                                onClick={() =>
                                  setHistForm((prev) => ({
                                    ...prev,
                                    holder_id: selectedHolderId ?? h.id,
                                    fy: row.fy,
                                    date: defaultDateForFy(row.fy, todayIso),
                                  }))
                                }
                                className={cn(
                                  "hover:text-emerald-500 cursor-pointer",
                                  amt > 0 ? "font-medium" : "text-[var(--muted-foreground)]",
                                  blur,
                                )}
                              >
                                {amt > 0 ? formatINR(amt) : "—"}
                              </button>
                            </td>
                          );
                        })}
                        <td className={cn("px-3 py-2 text-right font-mono-num font-semibold text-emerald-500", blur)}>
                          {row.total > 0 ? formatINR(row.total) : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="border-t border-[var(--border)] bg-[var(--muted)]/40 font-semibold">
                    <tr>
                      <td className="px-3 py-2">All-Time Total</td>
                      {visibleHoldersMatrix.map((h) => (
                        <td key={h.id} className={cn("px-3 py-2 text-right font-mono-num", blur)}>
                          {formatINR(paidHistory?.grand_total_by_holder[String(h.id)] ?? 0)}
                        </td>
                      ))}
                      <td className={cn("px-3 py-2 text-right font-mono-num text-emerald-500", blur)}>
                        {formatINR(paidHistory?.grand_total ?? 0)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle>All Taxes Paid Entries ({filteredHistEntries.length})</CardTitle>
                <CardDescription>Search, edit, delete, or export challan/TDS entries across all FYs</CardDescription>
              </div>
              <select
                value={histFilterFy}
                onChange={(e) => setHistFilterFy(e.target.value)}
                className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs"
              >
                <option value="ALL">All Financial Years</option>
                {(paidHistory?.fys ?? FYS).map((f) => (
                  <option key={f} value={f}>{f}</option>
                ))}
              </select>
            </CardHeader>
            <CardContent className="space-y-3">
              {editPaid && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    await updateTaxPaid(editPaid.id, {
                      holder_id: editPaid.holder_id,
                      fy: editPaid.fy,
                      date: editPaid.date,
                      tax_type: editPaid.tax_type,
                      source_or_challan: editPaid.source_or_challan,
                      bsr_code: editPaid.bsr_code.trim() || null,
                      amount: Number(editPaid.amount),
                    });
                    setEditPaid(null);
                    setMsg("Tax entry updated.");
                    await load();
                  }}
                  className="grid gap-2 sm:grid-cols-3 lg:grid-cols-7 rounded-lg border border-emerald-500/40 bg-emerald-500/5 p-3 text-xs"
                >
                  <select
                    value={editPaid.holder_id}
                    onChange={(e) => setEditPaid({ ...editPaid, holder_id: Number(e.target.value) })}
                    className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2"
                  >
                    {holders.map((h) => (
                      <option key={h.id} value={h.id}>{h.name}</option>
                    ))}
                  </select>
                  <select
                    value={editPaid.fy}
                    onChange={(e) => setEditPaid({ ...editPaid, fy: e.target.value })}
                    className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2"
                  >
                    {Array.from(new Set([...FYS, editPaid.fy])).sort().reverse().map((f) => (
                      <option key={f} value={f}>{f}</option>
                    ))}
                  </select>
                  <DateInput value={editPaid.date} onChange={(v) => setEditPaid({ ...editPaid, date: v })} />
                  <select
                    value={editPaid.tax_type}
                    onChange={(e) => setEditPaid({ ...editPaid, tax_type: e.target.value })}
                    className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2"
                  >
                    <option value="ADVANCE_TAX">Advance Tax</option>
                    <option value="TDS">TDS</option>
                    <option value="TCS">TCS</option>
                    <option value="SELF_ASSESSMENT">Self Assessment</option>
                  </select>
                  <input
                    value={editPaid.source_or_challan}
                    onChange={(e) => setEditPaid({ ...editPaid, source_or_challan: e.target.value })}
                    placeholder="Challan / Deductor"
                    className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2"
                  />
                  <input
                    type="number"
                    step="any"
                    value={editPaid.amount}
                    onChange={(e) => setEditPaid({ ...editPaid, amount: e.target.value })}
                    placeholder="Amount"
                    className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                  />
                  <div className="flex gap-1">
                    <Button type="submit" size="sm" className="h-8">
                      <Check className="h-3.5 w-3.5" />
                      Save
                    </Button>
                    <Button type="button" size="sm" variant="ghost" className="h-8" onClick={() => setEditPaid(null)}>
                      <X className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </form>
              )}
              <DataTable
                data={filteredHistEntries}
                columns={paidHistCols}
                searchPlaceholder="Search PAN, FY, challan, or type..."
                exportFilename="koshx-taxes-paid-history.csv"
                stickyFirstColumn
              />
            </CardContent>
          </Card>
        </div>
      ) : !activeHolderId ? (
        <Card>
          <CardHeader>
            <CardTitle>No PAN Holder Selected</CardTitle>
            <CardDescription>Add a family holder in Settings or click &ldquo;Seed Demo Family&rdquo; in the top bar.</CardDescription>
          </CardHeader>
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2.5 sm:gap-4 lg:grid-cols-4">
            <Card>
              <CardHeader className="pb-1">
                <CardDescription>Auto Equity Gains (STCG / LTCG)</CardDescription>
                <CardTitle className={cn("font-mono-num text-lg", blur)}>
                  {formatINR(data?.auto_income.equity_stcg ?? 0)} / {formatINR(data?.auto_income.equity_ltcg ?? 0)}
                </CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-[var(--muted-foreground)]">FIFO + Jan 31, 2018 grandfathering</CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-1">
                <CardDescription>Auto SGB + FD + IDCW Interest</CardDescription>
                <CardTitle className={cn("font-mono-num text-lg", blur)}>
                  {formatINR(
                    (data?.auto_income.sgb_interest ?? 0) +
                      (data?.auto_income.fd_interest ?? 0) +
                      (data?.auto_income.idcw_income ?? 0),
                  )}
                </CardTitle>
              </CardHeader>
              <CardContent className={cn("text-xs text-[var(--muted-foreground)]", blur)}>
                SGB {formatINR(data?.auto_income.sgb_interest ?? 0)} &bull; FD {formatINR(data?.auto_income.fd_interest ?? 0)}
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-1">
                <CardDescription>Recommended Regime ({fy})</CardDescription>
                <CardTitle className="text-xl text-emerald-500">
                  {cmp?.recommended_regime ?? "—"} REGIME
                </CardTitle>
              </CardHeader>
              <CardContent className={cn("text-xs text-[var(--muted-foreground)] font-mono-num", blur)}>
                Saves {formatINR(cmp?.tax_savings ?? 0)} vs. alternate
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-1">
                <CardDescription>Net Tax Payable / (Refund)</CardDescription>
                <CardTitle
                  className={cn(
                    "font-mono-num text-xl",
                    (data?.reconciliation.net_tax_payable ?? 0) > 0 ? "text-amber-500" : "text-emerald-500",
                    blur,
                  )}
                >
                  {formatINR(data?.reconciliation.net_tax_payable ?? 0)}
                </CardTitle>
              </CardHeader>
              <CardContent className={cn("text-xs text-[var(--muted-foreground)] font-mono-num", blur)}>
                Paid: {formatINR(data?.reconciliation.total_taxes_paid ?? 0)}
                {(data?.reconciliation.estimated_234c_interest ?? 0) > 0 && (
                  <span className="ml-2 text-amber-500">
                    &bull; Est. 234C: {formatINR(data?.reconciliation.estimated_234c_interest ?? 0)}
                  </span>
                )}
              </CardContent>
            </Card>
          </div>

          {((data?.warnings?.length ?? 0) > 0 || (data?.carry_forward && (data.carry_forward.stcl > 0 || data.carry_forward.ltcl > 0))) && (
            <Card className="border-amber-500/40 bg-amber-500/10">
              <CardContent className="py-2.5 text-xs space-y-1 text-amber-300">
                {data?.carry_forward && (data.carry_forward.stcl > 0 || data.carry_forward.ltcl > 0) && (
                  <div className={blur}>
                    <strong>Carry-Forward Capital Losses (8-yr ITR):</strong>{" "}
                    STCL {formatINR(data.carry_forward.stcl)} &bull; LTCL {formatINR(data.carry_forward.ltcl)}
                  </div>
                )}
                {(data?.warnings ?? []).map((w, i) => (
                  <div key={i}>&bull; {w}</div>
                ))}
              </CardContent>
            </Card>
          )}

          <div className="grid gap-4 lg:grid-cols-2">
            {(["new_regime", "old_regime"] as const).map((key) => {
              const reg = cmp?.[key];
              if (!reg) return null;
              const isBest = cmp?.recommended_regime === reg.regime;
              return (
                <Card key={key} className={isBest ? "border-emerald-500/40" : ""}>
                  <CardHeader className="flex flex-row items-center justify-between">
                    <div>
                      <CardTitle>{reg.regime} Tax Regime</CardTitle>
                      <CardDescription>Taxable Normal Income: <span className={blur}>{formatINR(reg.normal_taxable_income)}</span></CardDescription>
                    </div>
                    {isBest && <Badge variant="emerald">Optimal</Badge>}
                  </CardHeader>
                  <CardContent className="space-y-2 text-xs">
                    <div className="flex justify-between"><span>Slab Tax</span><span className={cn("font-mono-num", blur)}>{formatINR(reg.slab_tax)}</span></div>
                    <div className="flex justify-between"><span>Sec 87A Rebate</span><span className={cn("font-mono-num text-emerald-500", blur)}>-{formatINR(reg.rebate_87a)}</span></div>
                    <div className="flex justify-between"><span>STCG + LTCG Tax</span><span className={cn("font-mono-num", blur)}>{formatINR(reg.stcg_tax + reg.ltcg_tax)}</span></div>
                    {(reg.basic_exemption_shift_used ?? 0) > 0 && (
                      <div className="flex justify-between text-[var(--muted-foreground)]">
                        <span>Basic Exemption Shifted to CG</span>
                        <span className={cn("font-mono-num", blur)}>{formatINR(reg.basic_exemption_shift_used ?? 0)}</span>
                      </div>
                    )}
                    <div className="flex justify-between"><span>Surcharge + 4% Cess</span><span className={cn("font-mono-num", blur)}>{formatINR(reg.surcharge + reg.cess_4pct)}</span></div>
                    <div className="flex justify-between border-t border-[var(--border)] pt-2 font-semibold text-sm">
                      <span>Total Tax Liability</span>
                      <span className={cn("font-mono-num", blur)}>{formatINR(reg.total_tax_liability)}</span>
                    </div>
                    <details className="pt-2">
                      <summary className="cursor-pointer text-[var(--muted-foreground)] hover:text-[var(--foreground)]">
                        View Slab Breakdown ({reg.slab_breakdown.length} slabs)
                      </summary>
                      <div className="mt-2 overflow-x-auto rounded border border-[var(--border)]">
                        <table className="w-full text-left text-[11px]">
                          <thead className="bg-[var(--muted)]/50 text-[var(--muted-foreground)]">
                            <tr>
                              <th className="px-2 py-1.5">Slab</th>
                              <th className="px-2 py-1.5">Rate</th>
                              <th className="px-2 py-1.5">Income in Slab</th>
                              <th className="px-2 py-1.5 text-right">Tax</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--border)]">
                            {reg.slab_breakdown.map((sb) => (
                              <tr key={sb.slab}>
                                <td className="px-2 py-1 font-mono-num">{sb.slab}</td>
                                <td className="px-2 py-1 font-mono-num">{sb.rate_pct}%</td>
                                <td className={cn("px-2 py-1 font-mono-num", blur)}>{formatINR(sb.taxable_in_slab)}</td>
                                <td className={cn("px-2 py-1 text-right font-mono-num", blur)}>{formatINR(sb.tax)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </details>
                  </CardContent>
                </Card>
              );
            })}
          </div>

          <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle>Manual Income, Rental (30% NAV Deduction) &amp; Old-Regime Deductions</CardTitle>
                <CardDescription>
                  Savings interest auto-links to 80TTA (₹10k) / 80TTB (₹50k senior citizen). Active{" "}
                  <a href="/tax/recurring-incomes" className="text-emerald-500 underline underline-offset-2">
                    Recurring Incomes
                  </a>{" "}
                  (<span className={blur}>{formatINR(data?.recurring_income?.total ?? 0)}</span> in {fy}) are added automatically.
                </CardDescription>
              </div>
              {(data?.recurring_income?.total ?? 0) > 0 && (
                <Badge variant="emerald" className={blur}>
                  + {formatINR(data?.recurring_income?.total ?? 0)} Recurring Included
                </Badge>
              )}
            </CardHeader>
            <CardContent>
              <form onSubmit={handleSaveManual} className="grid gap-3 sm:grid-cols-3 lg:grid-cols-4 text-xs">
                {([
                  ["salary_income", "Salary Income (₹)"],
                  ["pension_income", "Pension Income (₹)"],
                  ["savings_interest", "Savings Interest (₹)"],
                  ["gross_rent", "Gross Rent (₹)"],
                  ["municipal_tax", "Municipal Tax (₹)"],
                  ["home_loan_interest_24b", "Home Loan Int Sec 24b (₹)"],
                  ["other_income", "Other Income (₹)"],
                  ["deduction_80c", "Sec 80C (max ₹1.5L)"],
                  ["deduction_80d", "Sec 80D Health Ins."],
                  ["deduction_80ccd_1b", "Sec 80CCD(1B) Self NPS"],
                  ["deduction_80ccd_2", "Sec 80CCD(2) Employer NPS"],
                  ["deduction_80tta_ttb", "80TTA/80TTB Override (0=Auto)"],
                  ["bf_stcl", "Brought-Forward STCL (₹)"],
                  ["bf_ltcl", "Brought-Forward LTCL (₹)"],
                ] as const).map(([field, label]) => {
                  const recAdd =
                    field === "salary_income"
                      ? data?.recurring_income?.salary_income ?? 0
                      : field === "pension_income"
                        ? data?.recurring_income?.pension_income ?? 0
                        : field === "gross_rent"
                          ? data?.recurring_income?.gross_rent ?? 0
                          : field === "other_income"
                            ? data?.recurring_income?.other_income ?? 0
                            : 0;
                  return (
                    <label key={field} className="space-y-1">
                      <span className="text-[var(--muted-foreground)]">{label}</span>
                      <input
                        type="number"
                        value={manual[field]}
                        onChange={(e) => setManual({ ...manual, [field]: Number(e.target.value) })}
                        className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                      />
                      {recAdd > 0 && (
                        <span className={cn("block text-[10px] text-emerald-500 font-mono-num", blur)}>
                          + {formatINR(recAdd)} recurring auto-added
                        </span>
                      )}
                    </label>
                  );
                })}
                <label className="flex items-center gap-2 pt-5">
                  <input
                    type="checkbox"
                    checked={manual.is_house_self_occupied}
                    onChange={(e) => setManual({ ...manual, is_house_self_occupied: e.target.checked })}
                  />
                  <span>Self-Occupied Property</span>
                </label>
                <div className="sm:col-span-3 lg:col-span-4 flex items-center justify-between pt-2">
                  <span className="text-[var(--muted-foreground)]">
                    Computed Net Rental (Old/New): <span className={cn("font-mono-num", blur)}>{formatINR(data?.manual_income.net_rental_old ?? 0)} / {formatINR(data?.manual_income.net_rental_new ?? 0)}</span>
                  </span>
                  <Button type="submit" size="sm">
                    <Save className="h-3.5 w-3.5" />
                    Recalculate Tax
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Advance Tax Milestone Tracker</CardTitle>
                <CardDescription>Jun 15 (15%) &bull; Sep 15 (45%) &bull; Dec 15 (75%) &bull; Mar 15 (100%)</CardDescription>
              </CardHeader>
              <CardContent className="space-y-2 text-xs">
                {(data?.advance_tax_milestones ?? []).map((m) => (
                  <div key={m.milestone} className="flex items-center justify-between rounded border border-[var(--border)] px-3 py-2">
                    <div>
                      <span className="font-semibold">{m.milestone} ({m.cumulative_pct}%)</span>
                      <span className="ml-2 text-[var(--muted-foreground)]">{formatDateIN(m.due_date)}</span>
                    </div>
                    <div className="flex items-center gap-3 font-mono-num">
                      <span className={blur}>Req: {formatINR(m.required_cumulative)}</span>
                      <Badge variant={m.status === "MET" ? "emerald" : m.status === "DUE" ? "rose" : "outline"}>
                        {m.status}
                      </Badge>
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Taxes Paid Ledger (TDS, TCS, Advance &amp; Self-Assessment)</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <form onSubmit={handleAddPaid} className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                  <DateInput value={paidForm.date} onChange={(v) => setPaidForm({ ...paidForm, date: v })} />
                  <select value={paidForm.tax_type} onChange={(e) => setPaidForm({ ...paidForm, tax_type: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2">
                    <option value="ADVANCE_TAX">Advance Tax</option>
                    <option value="TDS">TDS</option>
                    <option value="TCS">TCS</option>
                    <option value="SELF_ASSESSMENT">Self Assessment</option>
                  </select>
                  <input placeholder="Source / Challan" value={paidForm.source_or_challan} onChange={(e) => setPaidForm({ ...paidForm, source_or_challan: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2" />
                  <div className="flex gap-1">
                    <input type="number" placeholder="₹ Amount" value={paidForm.amount} onChange={(e) => setPaidForm({ ...paidForm, amount: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                    <Button type="submit" size="sm"><Plus className="h-3.5 w-3.5" /></Button>
                  </div>
                </form>

                <div className="divide-y divide-[var(--border)] text-xs">
                  {(data?.taxes_paid ?? []).map((p) => (
                    <div key={p.id} className="flex items-center justify-between py-2">
                      <div>
                        <Badge variant="outline" className="mr-2">{p.tax_type}</Badge>
                        <span>{p.source_or_challan}</span>
                        <span className="ml-2 text-[var(--muted-foreground)]">{formatDateIN(p.date)}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className={cn("font-mono-num font-medium", blur)}>{formatINR(p.amount)}</span>
                        <Button variant="ghost" size="icon" onClick={() => deleteTaxPaid(p.id).then(load)}>
                          <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </AppShell>
  );
}

export default function TaxCenterPage() {
  return (
    <React.Suspense fallback={<AppShell><KpiSkeletonGrid /></AppShell>}>
      <TaxCenterInner />
    </React.Suspense>
  );
}
