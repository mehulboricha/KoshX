"use client";

import * as React from "react";
import { Calculator, Pencil, Plus, Trash2 } from "lucide-react";
import { EChartBox } from "@/components/charts/echart-box";
import { useGlobalFilters } from "@/components/filter-context";
import { AppShell } from "@/components/layout/app-shell";
import { useAppTheme } from "@/components/theme-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DateInput } from "@/components/ui/date-input";
import {
  addLoanPrepayment,
  addLoanRateChange,
  createLoan,
  deleteLoan,
  deleteLoanPrepayment,
  deleteLoanRateChange,
  fetchLoans,
  simulateLoanPrepayment,
  updateLoan,
  type LoanSimulationResponse,
  type LoansResponse,
} from "@/lib/api";
import { formatDateIN, formatINR, formatINRCompact, getTodayIST } from "@/lib/format";
import { cn } from "@/lib/utils";

export default function LoansPage() {
  const { holders, selectedHolderId } = useGlobalFilters();
  const { privacyMode } = useAppTheme();
  const [loans, setLoans] = React.useState<LoansResponse | null>(null);
  const [showAdd, setShowAdd] = React.useState(false);
  const [addHolderId, setAddHolderId] = React.useState<number | "">(selectedHolderId ?? "");
  const [formErr, setFormErr] = React.useState<string | null>(null);

  const [newLoan, setNewLoan] = React.useState({
    loan_type: "CAR",
    account_ref: "",
    lender: "",
    principal: "",
    interest_rate: "8.80",
    tenure_months: "36",
    start_date: getTodayIST(),
    first_emi_date: "",
    emi_day: "28",
    emi_amount: "",
    rate_reset_mode: "REDUCE_TENURE",
  });

  const [editLoan, setEditLoan] = React.useState<{
    id: number;
    loan_type: string;
    account_ref: string;
    lender: string;
    principal: string;
    interest_rate: string;
    tenure_months: string;
    start_date: string;
    first_emi_date: string;
    emi_day: string;
    emi_amount: string;
    rate_reset_mode: string;
  } | null>(null);

  const [simLoanId, setSimLoanId] = React.useState<number | null>(null);
  const [extraEmi, setExtraEmi] = React.useState(5000);
  const [stepUp, setStepUp] = React.useState(5);
  const [lumpSum, setLumpSum] = React.useState(200000);
  const [simResult, setSimResult] = React.useState<LoanSimulationResponse | null>(null);

  const [rateForm, setRateForm] = React.useState({
    effective_date: getTodayIST(),
    interest_rate: "8.25",
  });
  const [prepayForm, setPrepayForm] = React.useState({
    date: getTodayIST(),
    amount: "",
    mode: "REDUCE_TENURE",
  });

  const load = React.useCallback(async () => {
    try {
      const l = await fetchLoans(selectedHolderId);
      setLoans(l);
      setSimLoanId((prev) =>
        prev !== null && l.loans.some((ln) => ln.id === prev) ? prev : (l.loans[0]?.id ?? null),
      );
    } catch {
      // ignore
    }
  }, [selectedHolderId]);

  React.useEffect(() => {
    load();
  }, [load]);

  React.useEffect(() => {
    setAddHolderId(selectedHolderId ?? "");
    setFormErr(null);
  }, [selectedHolderId]);

  const calcLoanPreview = React.useMemo(() => {
    const p = Number(newLoan.principal);
    const r = Number(newLoan.interest_rate);
    const n = Number(newLoan.tenure_months);
    if (!Number.isFinite(p) || p <= 0 || !Number.isFinite(n) || n <= 0) return null;
    const mr = r / 100 / 12;
    const emi = mr > 0 ? (p * mr * Math.pow(1 + mr, n)) / (Math.pow(1 + mr, n) - 1) : p / n;
    let firstInt = p * mr;
    let days = 30;
    if (newLoan.start_date && newLoan.first_emi_date) {
      const sd = new Date(`${newLoan.start_date}T00:00:00Z`);
      const fd = new Date(`${newLoan.first_emi_date}T00:00:00Z`);
      const diff = Math.round((fd.getTime() - sd.getTime()) / 86400000);
      if (diff > 0) {
        days = diff;
        firstInt = p * (r / 100) * (diff / 365);
      }
    }
    return { emi: Math.round(emi), firstInt: Math.round(firstInt), days };
  }, [newLoan]);

  const selectedLoan = React.useMemo(
    () => (loans?.loans ?? []).find((l) => l.id === simLoanId) ?? (loans?.loans ?? [])[0] ?? null,
    [loans?.loans, simLoanId],
  );

  const handleRunSim = async () => {
    const targetId = selectedLoan?.id;
    if (!targetId) return;
    const res = await simulateLoanPrepayment(targetId, {
      extra_monthly_emi: extraEmi,
      annual_step_up_pct: stepUp,
      lump_sum_amount: lumpSum,
      mode: "REDUCE_TENURE",
    });
    setSimResult(res);
  };

  const blur = privacyMode ? "privacy-blur" : "";
  const totalMonthlyEmi = (loans?.loans ?? []).reduce((s, l) => s + l.emi, 0);

  const loanChartOption = React.useMemo(() => {
    const sched = selectedLoan?.schedule_preview ?? [];
    const fmt = (v: number) => (privacyMode ? "•••••" : formatINR(v));
    return {
      tooltip: {
        trigger: "axis" as const,
        formatter: (params: unknown) => {
          const items = Array.isArray(params) ? params : [];
          if (!items.length) return "";
          const idx = (items[0] as { dataIndex?: number }).dataIndex ?? 0;
          const row = sched[idx];
          if (!row) return "";
          return [
            `<div style="font-weight:600;margin-bottom:4px">Month ${row.month} (${formatDateIN(row.date)})</div>`,
            `<div>EMI: <b>${fmt(row.emi)}</b> (${row.rate_pct ?? selectedLoan?.interest_rate ?? ""}% p.a.)</div>`,
            `<div style="color:#10b981">Principal Paid: <b>${fmt(row.principal)}</b></div>`,
            `<div style="color:#f43f5e">Interest Paid: <b>${fmt(row.interest)}</b></div>`,
            `<div>Remaining Balance: <b>${fmt(row.closing)}</b></div>`,
          ].join("");
        },
      },
      legend: { top: 0, textStyle: { fontSize: 11 } },
      grid: { left: 56, right: 56, top: 34, bottom: 28 },
      xAxis: {
        type: "category" as const,
        data: sched.map((r) => r.date),
        axisLabel: { fontSize: 10, formatter: (v: string) => formatDateIN(v) },
      },
      yAxis: [
        {
          type: "value" as const,
          name: "EMI",
          axisLabel: { fontSize: 10, formatter: (v: number) => (privacyMode ? "•••" : formatINRCompact(v)) },
        },
        {
          type: "value" as const,
          name: "Balance",
          axisLabel: { fontSize: 10, formatter: (v: number) => (privacyMode ? "•••" : formatINRCompact(v)) },
        },
      ],
      series: [
        { name: "Principal", type: "bar" as const, stack: "emi", yAxisIndex: 0, itemStyle: { color: "#10b981" }, data: sched.map((r) => r.principal) },
        { name: "Interest", type: "bar" as const, stack: "emi", yAxisIndex: 0, itemStyle: { color: "#f43f5e" }, data: sched.map((r) => r.interest) },
        { name: "Balance", type: "line" as const, yAxisIndex: 1, showSymbol: false, smooth: true, lineStyle: { width: 2.5, color: "#3b82f6" }, itemStyle: { color: "#3b82f6" }, data: sched.map((r) => r.closing) },
      ],
    };
  }, [selectedLoan, privacyMode]);

  return (
    <AppShell onDataMutated={load}>
      <div className="grid grid-cols-2 gap-2.5 sm:gap-4 sm:grid-cols-3">
        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Total Loan Outstanding</CardDescription>
            <CardTitle className={cn("font-mono-num text-lg sm:text-2xl text-rose-500 truncate", blur)}>{formatINR(loans?.total_outstanding ?? 0)}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-[var(--muted-foreground)]">
            {(loans?.loans ?? []).length} active loan(s)
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Total Monthly EMI Outflow</CardDescription>
            <CardTitle className={cn("font-mono-num text-lg sm:text-2xl truncate", blur)}>{formatINR(totalMonthlyEmi)}/mo</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-[var(--muted-foreground)]">Combined across active facilities</CardContent>
        </Card>
        <Card className="col-span-2 sm:col-span-1">
          <CardHeader className="pb-1 flex flex-row items-center justify-between gap-2">
            <div>
              <CardDescription>Manage Facilities</CardDescription>
              <CardTitle className="text-lg">Add / Track Loan</CardTitle>
            </div>
            <Button size="sm" onClick={() => setShowAdd(!showAdd)}>
              <Plus className="h-3.5 w-3.5" />
              Add Loan
            </Button>
          </CardHeader>
        </Card>
      </div>

      {showAdd && (
        <Card>
          <CardHeader><CardTitle>Add Loan (Car / Home / Personal / Education)</CardTitle></CardHeader>
          <CardContent>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setFormErr(null);
                const hid = Number(selectedHolderId ?? addHolderId);
                if (!hid) {
                  setFormErr("Please select which PAN holder holds this Loan.");
                  return;
                }
                if (!newLoan.lender.trim() || !newLoan.principal) {
                  setFormErr("Please enter Bank / Lender and Principal Amount.");
                  return;
                }
                await createLoan({
                  holder_id: hid,
                  loan_type: newLoan.loan_type,
                  account_ref: newLoan.account_ref.trim() || null,
                  lender: newLoan.lender.trim(),
                  principal: Number(newLoan.principal),
                  interest_rate: Number(newLoan.interest_rate),
                  tenure_months: Number(newLoan.tenure_months),
                  start_date: newLoan.start_date,
                  first_emi_date: newLoan.first_emi_date || null,
                  emi_day: Number(newLoan.emi_day || 5),
                  emi_amount: newLoan.emi_amount ? Number(newLoan.emi_amount) : null,
                  rate_reset_mode: newLoan.rate_reset_mode,
                });
                setShowAdd(false);
                await load();
              }}
              className="space-y-3 text-xs"
            >
              {formErr && <Badge variant="rose">{formErr}</Badge>}
              <div className="grid gap-2 sm:grid-cols-4">
                <label className="space-y-1">
                  <span className="text-[var(--muted-foreground)]">PAN Holder *</span>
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
                  <span className="text-[var(--muted-foreground)]">Loan Type</span>
                  <select value={newLoan.loan_type} onChange={(e) => setNewLoan({ ...newLoan, loan_type: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2">
                    <option value="CAR">Car Loan</option>
                    <option value="HOME">Home Loan</option>
                    <option value="TWO_WHEELER">Two-Wheeler Loan</option>
                    <option value="PERSONAL">Personal Loan</option>
                    <option value="EDUCATION">Education Loan</option>
                    <option value="GOLD">Gold Loan</option>
                    <option value="OTHER">Other Loan</option>
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-[var(--muted-foreground)]">Loan Name / Label</span>
                  <input placeholder="e.g. Honda City Car Loan" value={newLoan.account_ref} onChange={(e) => setNewLoan({ ...newLoan, account_ref: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2" />
                </label>
                <label className="space-y-1">
                  <span className="text-[var(--muted-foreground)]">Bank / Lender *</span>
                  <input placeholder="e.g. HDFC Bank / SBI" value={newLoan.lender} onChange={(e) => setNewLoan({ ...newLoan, lender: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2" />
                </label>
                <label className="space-y-1">
                  <span className="text-[var(--muted-foreground)]">Loan Amount (₹) *</span>
                  <input type="number" placeholder="e.g. 1000000" value={newLoan.principal} onChange={(e) => setNewLoan({ ...newLoan, principal: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                </label>
                <label className="space-y-1">
                  <span className="text-[var(--muted-foreground)]">Initial Interest Rate (% p.a.)</span>
                  <input type="number" step="0.01" placeholder="8.80" value={newLoan.interest_rate} onChange={(e) => setNewLoan({ ...newLoan, interest_rate: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                </label>
                <label className="space-y-1">
                  <span className="text-[var(--muted-foreground)]">Tenure (Months)</span>
                  <input type="number" placeholder="36" value={newLoan.tenure_months} onChange={(e) => setNewLoan({ ...newLoan, tenure_months: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                </label>
                <label className="space-y-1">
                  <span className="text-[var(--muted-foreground)]">Disbursement Date</span>
                  <DateInput value={newLoan.start_date} onChange={(v) => setNewLoan({ ...newLoan, start_date: v })} />
                </label>
                <label className="space-y-1">
                  <span className="text-[var(--muted-foreground)]">1st EMI Date (Broken-Period Auto)</span>
                  <DateInput
                    value={newLoan.first_emi_date}
                    onChange={(v) => {
                      const dPart = v ? Number(v.slice(8, 10)) : Number(newLoan.emi_day);
                      setNewLoan({
                        ...newLoan,
                        first_emi_date: v,
                        emi_day: dPart >= 1 && dPart <= 28 ? String(dPart) : newLoan.emi_day,
                      });
                    }}
                    placeholder="DD-MM-YYYY (optional)"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[var(--muted-foreground)]">Monthly EMI Day (1-28)</span>
                  <input type="number" min={1} max={28} value={newLoan.emi_day} onChange={(e) => setNewLoan({ ...newLoan, emi_day: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                </label>
                <label className="space-y-1">
                  <span className="text-[var(--muted-foreground)]">Bank EMI Override (₹, optional)</span>
                  <input type="number" step="any" placeholder={calcLoanPreview ? `Auto: ₹${calcLoanPreview.emi}` : "Auto"} value={newLoan.emi_amount} onChange={(e) => setNewLoan({ ...newLoan, emi_amount: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                </label>
                <label className="space-y-1">
                  <span className="text-[var(--muted-foreground)]">When Floating Rate Changes</span>
                  <select value={newLoan.rate_reset_mode} onChange={(e) => setNewLoan({ ...newLoan, rate_reset_mode: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2">
                    <option value="REDUCE_TENURE">Keep EMI Constant &amp; Adjust Tenure</option>
                    <option value="REDUCE_EMI">Keep Tenure Constant &amp; Recalculate EMI</option>
                  </select>
                </label>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-[var(--border)] bg-[var(--muted)]/40 px-3 py-2">
                <div className="font-mono-num text-[11px] text-[var(--muted-foreground)]">
                  {calcLoanPreview ? (
                    <>
                      Estimated EMI: <b className="text-[var(--foreground)]">{formatINR(calcLoanPreview.emi)}/mo</b> &bull;{" "}
                      1st EMI Interest ({calcLoanPreview.days}d): <b className="text-[var(--foreground)]">{formatINR(calcLoanPreview.firstInt)}</b>
                    </>
                  ) : (
                    "Enter loan amount, rate & tenure to preview EMI and 1st-month interest"
                  )}
                </div>
                <Button type="submit" size="sm">Save Loan</Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {(selectedLoan?.schedule_preview ?? []).length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>
              Amortization Trajectory &mdash; {selectedLoan?.account_ref || selectedLoan?.lender}
            </CardTitle>
            <CardDescription>Monthly Principal vs. Interest breakdown alongside Remaining Loan Balance</CardDescription>
          </CardHeader>
          <CardContent>
            <EChartBox option={loanChartOption} height={260} />
          </CardContent>
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Active Loans &amp; Floating Rate History</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            {(loans?.loans ?? []).length === 0 ? (
              <p className="text-[var(--muted-foreground)]">No loans added yet. Click &ldquo;Add Loan&rdquo; above to start.</p>
            ) : (
              (loans?.loans ?? []).map((ln) =>
                editLoan?.id === ln.id ? (
                  <div key={ln.id} className="rounded-lg border border-emerald-500/40 bg-emerald-500/5 p-3 space-y-2">
                    <div className="grid gap-2 sm:grid-cols-3">
                      <select value={editLoan.loan_type} onChange={(e) => setEditLoan({ ...editLoan, loan_type: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2">
                        <option value="CAR">Car Loan</option>
                        <option value="HOME">Home Loan</option>
                        <option value="TWO_WHEELER">Two-Wheeler Loan</option>
                        <option value="PERSONAL">Personal Loan</option>
                        <option value="EDUCATION">Education Loan</option>
                        <option value="GOLD">Gold Loan</option>
                        <option value="OTHER">Other Loan</option>
                      </select>
                      <input value={editLoan.account_ref} onChange={(e) => setEditLoan({ ...editLoan, account_ref: e.target.value })} placeholder="Loan Name / Label" className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2" />
                      <input value={editLoan.lender} onChange={(e) => setEditLoan({ ...editLoan, lender: e.target.value })} placeholder="Lender" className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2" />
                      <input type="number" value={editLoan.principal} onChange={(e) => setEditLoan({ ...editLoan, principal: e.target.value })} placeholder="Principal ₹" className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                      <input type="number" step="0.01" value={editLoan.interest_rate} onChange={(e) => setEditLoan({ ...editLoan, interest_rate: e.target.value })} placeholder="Initial Rate %" className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                      <input type="number" value={editLoan.tenure_months} onChange={(e) => setEditLoan({ ...editLoan, tenure_months: e.target.value })} placeholder="Tenure (m)" className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                      <DateInput value={editLoan.start_date} onChange={(v) => setEditLoan({ ...editLoan, start_date: v })} aria-label="Disbursement Date" />
                      <DateInput value={editLoan.first_emi_date} onChange={(v) => setEditLoan({ ...editLoan, first_emi_date: v })} placeholder="1st EMI Date (DD-MM-YYYY)" />
                      <input type="number" step="any" value={editLoan.emi_amount} onChange={(e) => setEditLoan({ ...editLoan, emi_amount: e.target.value })} placeholder="EMI ₹ (optional)" className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                      <select value={editLoan.rate_reset_mode} onChange={(e) => setEditLoan({ ...editLoan, rate_reset_mode: e.target.value })} className="h-8 sm:col-span-2 rounded border border-[var(--border)] bg-[var(--background)] px-2">
                        <option value="REDUCE_TENURE">Keep EMI Constant &amp; Adjust Tenure</option>
                        <option value="REDUCE_EMI">Keep Tenure Constant &amp; Recalculate EMI</option>
                      </select>
                    </div>
                    <div className="flex gap-1.5">
                      <Button
                        size="sm"
                        onClick={async () => {
                          await updateLoan(editLoan.id, {
                            loan_type: editLoan.loan_type,
                            account_ref: editLoan.account_ref.trim() || null,
                            lender: editLoan.lender.trim(),
                            principal: Number(editLoan.principal),
                            interest_rate: Number(editLoan.interest_rate),
                            tenure_months: Number(editLoan.tenure_months),
                            start_date: editLoan.start_date,
                            first_emi_date: editLoan.first_emi_date || null,
                            emi_day: editLoan.first_emi_date ? Number(editLoan.first_emi_date.slice(8, 10)) : Number(editLoan.emi_day || 5),
                            ...(editLoan.emi_amount ? { emi_amount: Number(editLoan.emi_amount) } : {}),
                            rate_reset_mode: editLoan.rate_reset_mode,
                          });
                          setEditLoan(null);
                          await load();
                        }}
                      >
                        Save Loan
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setEditLoan(null)}>Cancel</Button>
                    </div>
                  </div>
                ) : (
                  <div key={ln.id} className="rounded-lg border border-[var(--border)] p-3.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-1.5 font-semibold">
                          <span>{ln.account_ref || ln.lender}</span>
                          <Badge variant="outline">{ln.loan_type} LOAN</Badge>
                        </div>
                        <div className="text-[var(--muted-foreground)]">
                          {ln.lender} &bull; {ln.holder_name} &bull; Rate {ln.interest_rate}% &bull; Disbursed {formatDateIN(ln.start_date)}
                          {ln.first_emi_date ? ` • 1st EMI ${formatDateIN(ln.first_emi_date)}` : ""}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <Badge variant="rose" className={blur}>Out: {formatINR(ln.outstanding)}</Badge>
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={`Edit ${ln.lender}`}
                          onClick={() =>
                            setEditLoan({
                              id: ln.id,
                              loan_type: ln.loan_type,
                              account_ref: ln.account_ref ?? "",
                              lender: ln.lender,
                              principal: String(ln.principal),
                              interest_rate: String(ln.initial_rate ?? ln.interest_rate),
                              tenure_months: String(ln.tenure_months),
                              start_date: ln.start_date,
                              first_emi_date: ln.first_emi_date ?? "",
                              emi_day: String(ln.emi_day ?? 5),
                              emi_amount: String(ln.emi),
                              rate_reset_mode: ln.rate_reset_mode ?? "REDUCE_TENURE",
                            })
                          }
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                        <Button size="icon" variant="ghost" aria-label={`Delete ${ln.lender}`} onClick={() => deleteLoan(ln.id).then(load)}>
                          <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                        </Button>
                      </div>
                    </div>
                    <div className="flex flex-wrap justify-between gap-2 text-[var(--muted-foreground)] font-mono-num">
                      <span className={blur}>EMI: {formatINR(ln.emi)}/mo</span>
                      <span className={blur}>Principal Paid: {formatINR(ln.principal_paid_to_date ?? 0)}</span>
                      <span>Payoff: {formatDateIN(ln.payoff_date)} ({ln.payoff_months}m)</span>
                    </div>
                    {ln.rate_changes.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        {ln.rate_changes.map((rc, rIdx) => (
                          <span key={rc.id ?? rIdx} className="inline-flex items-center gap-1 rounded border border-[var(--border)] px-2 py-0.5 text-[10px] font-mono-num">
                            {formatDateIN(rc.effective_date)}: {rc.interest_rate}%
                            {rc.id && (
                              <button
                                type="button"
                                onClick={() => deleteLoanRateChange(ln.id, rc.id!).then(load)}
                                className="text-rose-500 hover:opacity-80 cursor-pointer"
                                aria-label="Remove rate change"
                              >
                                ×
                              </button>
                            )}
                          </span>
                        ))}
                      </div>
                    )}
                    {(ln.prepayments?.length ?? 0) > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        {ln.prepayments?.map((pp, pIdx) => (
                          <span key={pp.id ?? pIdx} className="inline-flex items-center gap-1 rounded border border-emerald-500/30 px-2 py-0.5 text-[10px] font-mono-num text-emerald-500">
                            Prepay {formatDateIN(pp.date)}: <span className={blur}>{formatINR(pp.amount)}</span>
                            {pp.id && (
                              <button
                                type="button"
                                onClick={() => deleteLoanPrepayment(ln.id, pp.id!).then(load)}
                                className="text-rose-500 hover:opacity-80 cursor-pointer"
                                aria-label="Remove prepayment"
                              >
                                ×
                              </button>
                            )}
                          </span>
                        ))}
                      </div>
                    )}
                    {ln.schedule_preview && ln.schedule_preview.length > 0 && (
                      <details className="pt-1">
                        <summary className="cursor-pointer text-[var(--muted-foreground)] hover:text-[var(--foreground)]">
                          Amortization Schedule ({ln.schedule_preview.length} months)
                        </summary>
                        <div className="mt-2 max-h-60 overflow-auto rounded border border-[var(--border)]">
                          <table className="w-full text-left text-[11px]">
                            <thead className="sticky top-0 bg-[var(--muted)] text-[var(--muted-foreground)]">
                              <tr>
                                <th className="px-2 py-1">#</th>
                                <th className="px-2 py-1">Payment Date</th>
                                <th className="px-2 py-1">Rate</th>
                                <th className="px-2 py-1">EMI</th>
                                <th className="px-2 py-1">Interest</th>
                                <th className="px-2 py-1">Principal</th>
                                <th className="px-2 py-1">Balance</th>
                                <th className="px-2 py-1">Cum. Int.</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-[var(--border)] font-mono-num">
                              {ln.schedule_preview.map((row) => (
                                <tr key={row.month}>
                                  <td className="px-2 py-1">{row.month}</td>
                                  <td className="px-2 py-1">{formatDateIN(row.date)}</td>
                                  <td className="px-2 py-1">{row.rate_pct !== undefined ? `${row.rate_pct}%` : "—"}</td>
                                  <td className={cn("px-2 py-1", blur)}>{formatINR(row.emi)}</td>
                                  <td className={cn("px-2 py-1 text-rose-400", blur)}>{formatINR(row.interest)}</td>
                                  <td className={cn("px-2 py-1 text-emerald-500", blur)}>{formatINR(row.principal)}</td>
                                  <td className={cn("px-2 py-1", blur)}>{formatINR(row.closing)}</td>
                                  <td className={cn("px-2 py-1 text-[var(--muted-foreground)]", blur)}>{formatINR(row.cumulative_interest)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </details>
                    )}
                  </div>
                ),
              )
            )}
            {(loans?.loans ?? []).length > 0 && (
              <div className="pt-2 border-t border-[var(--border)] space-y-2">
                <div className="flex items-center gap-2">
                  <span className="text-[var(--muted-foreground)]">Selected Loan:</span>
                  <select
                    value={simLoanId ?? ""}
                    onChange={(e) => setSimLoanId(Number(e.target.value))}
                    className="h-8 flex-1 rounded border border-[var(--border)] bg-[var(--background)] px-2"
                  >
                    {(loans?.loans ?? []).map((ln) => (
                      <option key={ln.id} value={ln.id}>
                        {ln.account_ref || ln.lender} ({ln.loan_type}) &mdash; {formatINR(ln.outstanding)}
                      </option>
                    ))}
                  </select>
                </div>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!simLoanId) return;
                    await addLoanRateChange(simLoanId, {
                      effective_date: rateForm.effective_date,
                      interest_rate: Number(rateForm.interest_rate),
                    });
                    await load();
                  }}
                  className="grid grid-cols-3 gap-1.5"
                >
                  <DateInput value={rateForm.effective_date} onChange={(v) => setRateForm({ ...rateForm, effective_date: v })} />
                  <input type="number" step="0.01" placeholder="New Rate %" value={rateForm.interest_rate} onChange={(e) => setRateForm({ ...rateForm, interest_rate: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                  <Button type="submit" size="sm" variant="outline">Log Rate Change</Button>
                </form>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!simLoanId || !prepayForm.amount) return;
                    await addLoanPrepayment(simLoanId, {
                      date: prepayForm.date,
                      amount: Number(prepayForm.amount),
                      mode: prepayForm.mode,
                    });
                    setPrepayForm({ ...prepayForm, amount: "" });
                    await load();
                  }}
                  className="grid grid-cols-3 gap-1.5"
                >
                  <DateInput value={prepayForm.date} onChange={(v) => setPrepayForm({ ...prepayForm, date: v })} />
                  <input type="number" placeholder="Prepay ₹" value={prepayForm.amount} onChange={(e) => setPrepayForm({ ...prepayForm, amount: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                  <Button type="submit" size="sm" variant="outline">Log Prepayment</Button>
                </form>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Calculator className="h-4 w-4 text-emerald-500" />
              Prepayment &amp; EMI Step-Up Simulator
            </CardTitle>
            <CardDescription>Test recurring extra EMI, annual step-up %, and lump-sum prepayments</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            <div className="grid grid-cols-3 gap-2">
              <label className="space-y-1">
                <span>Extra EMI (₹/mo)</span>
                <input type="number" value={extraEmi} onChange={(e) => setExtraEmi(Number(e.target.value))} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
              </label>
              <label className="space-y-1">
                <span>Annual Step-Up %</span>
                <input type="number" value={stepUp} onChange={(e) => setStepUp(Number(e.target.value))} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
              </label>
              <label className="space-y-1">
                <span>Lump Sum (₹)</span>
                <input type="number" value={lumpSum} onChange={(e) => setLumpSum(Number(e.target.value))} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
              </label>
            </div>
            <Button size="sm" onClick={handleRunSim} disabled={!simLoanId}>Run Prepayment Simulation</Button>
            {simResult && (
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3 space-y-1.5">
                <div className="flex justify-between">
                  <span>Interest Saved</span>
                  <span className={cn("font-mono-num font-semibold text-emerald-500", blur)}>{formatINR(simResult.interest_saved)}</span>
                </div>
                <div className="flex justify-between">
                  <span>Tenure Reduced</span>
                  <span className="font-mono-num font-semibold">{simResult.months_saved} months ({formatDateIN(simResult.simulated_payoff_date)})</span>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </AppShell>
  );
}
