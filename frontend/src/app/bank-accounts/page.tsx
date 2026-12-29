"use client";

import * as React from "react";
import { Check, Pencil, Plus, Save, Trash2, X } from "lucide-react";
import { EChartBox } from "@/components/charts/echart-box";
import { useGlobalFilters } from "@/components/filter-context";
import { AppShell } from "@/components/layout/app-shell";
import { useAppTheme } from "@/components/theme-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  createBankAccount,
  deleteBankAccount,
  deleteBankFyBalance,
  fetchBankAccounts,
  updateBankAccount,
  updateBankCurrentBalance,
  updateBankFyBalance,
  type BankAccountsResponse,
} from "@/lib/api";
import { formatDateIN, formatINR, formatINRCompact } from "@/lib/format";
import { cn } from "@/lib/utils";

function formatFyLabelFromMar31(isoDate: string): string {
  const yr = Number(isoDate.slice(0, 4));
  if (!Number.isFinite(yr) || yr < 1950) return isoDate;
  return `FY ${yr - 1}-${String(yr).slice(2)}`;
}

export default function BankAccountsPage() {
  const { holders, selectedHolderId } = useGlobalFilters();
  const { privacyMode } = useAppTheme();
  const [data, setData] = React.useState<BankAccountsResponse | null>(null);
  const [showAdd, setShowAdd] = React.useState(false);
  const [addHolderId, setAddHolderId] = React.useState<number | "">(selectedHolderId ?? "");
  const [formErr, setFormErr] = React.useState<string | null>(null);
  const [statusMsg, setStatusMsg] = React.useState<string | null>(null);

  const [newBank, setNewBank] = React.useState({
    bank_name: "",
    account_number_masked: "",
    account_type: "SAVINGS",
    ifsc: "",
    nominee_name: "",
    is_liquid: true,
    balance: "",
  });

  const [editAccount, setEditAccount] = React.useState<{
    id: number;
    bank_name: string;
    account_number_masked: string;
    account_type: string;
    ifsc: string;
    nominee_name: string;
    is_liquid: boolean;
  } | null>(null);

  // Live current balances (keyed by account id)
  const [currInputs, setCurrInputs] = React.useState<Record<number, string>>({});
  const [savingCurrId, setSavingCurrId] = React.useState<number | null>(null);

  // Preceding FY March 31 balances (keyed by `${accountId}::${isoDate}`)
  const [fyInputs, setFyInputs] = React.useState<Record<string, string>>({});
  const [savingFyKey, setSavingFyKey] = React.useState<string | null>(null);
  const [extraFyYears, setExtraFyYears] = React.useState<number[]>([]);
  const [customFyYear, setCustomFyYear] = React.useState("");

  const load = React.useCallback(async () => {
    try {
      const res = await fetchBankAccounts(selectedHolderId);
      setData(res);
      const nextCurr: Record<number, string> = {};
      const nextFy: Record<string, string> = {};
      for (const a of res.accounts) {
        nextCurr[a.id] = String(a.latest_balance ?? 0);
        for (const [dt, bal] of Object.entries(a.fy_balances ?? {})) {
          nextFy[`${a.id}::${dt}`] = String(bal);
        }
      }
      setCurrInputs(nextCurr);
      setFyInputs(nextFy);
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

  const blur = privacyMode ? "privacy-blur" : "";

  const fyColumns = React.useMemo(() => {
    const base = new Map<string, { fy: string; date: string }>();
    for (const item of data?.preceding_fys ?? []) {
      base.set(item.date, item);
    }
    for (const yr of extraFyYears) {
      const iso = `${yr}-03-31`;
      if (!base.has(iso)) {
        base.set(iso, { fy: formatFyLabelFromMar31(iso), date: iso });
      }
    }
    return Array.from(base.values()).sort((a, b) => (a.date < b.date ? 1 : -1));
  }, [data?.preceding_fys, extraFyYears]);

  const handleSaveCurrentBalance = async (acctId: number) => {
    const val = Number(currInputs[acctId] ?? 0);
    if (!Number.isFinite(val) || val < 0) return;
    setSavingCurrId(acctId);
    setStatusMsg(null);
    try {
      await updateBankCurrentBalance(acctId, val);
      setStatusMsg("Current account balance updated.");
      await load();
    } finally {
      setSavingCurrId(null);
    }
  };

  const handleSaveFyCell = async (acctId: number, isoDate: string, fyLabel: string) => {
    const key = `${acctId}::${isoDate}`;
    const raw = (fyInputs[key] ?? "").trim();
    setSavingFyKey(key);
    setStatusMsg(null);
    try {
      if (raw === "") {
        await deleteBankFyBalance(acctId, isoDate);
        setStatusMsg(`Cleared ${fyLabel} (${formatDateIN(isoDate)}) balance.`);
      } else {
        const val = Number(raw);
        if (!Number.isFinite(val) || val < 0) return;
        await updateBankFyBalance(acctId, isoDate, val);
        setStatusMsg(`Saved 31 March balance for ${fyLabel}.`);
      }
      await load();
    } finally {
      setSavingFyKey(null);
    }
  };

  const accounts = data?.accounts ?? [];
  const liquidTotal = accounts.filter((a) => a.is_liquid).reduce((s, a) => s + a.latest_balance, 0);

  const bankDistOption = React.useMemo(() => {
    const byBank: Record<string, number> = {};
    for (const a of accounts) {
      byBank[a.bank_name] = (byBank[a.bank_name] ?? 0) + a.latest_balance;
    }
    const palette = ["#14b8a6", "#3b82f6", "#10b981", "#f59e0b", "#8b5cf6"];
    const slices = Object.entries(byBank)
      .filter(([, v]) => v > 0)
      .map(([name, val], i) => ({ name, value: Math.round(val), itemStyle: { color: palette[i % palette.length] } }));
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
          data: slices.length ? slices : [{ name: "Zero Balance", value: 1, itemStyle: { color: "#64748b" } }],
        },
      ],
    };
  }, [accounts, privacyMode]);

  const fyTrendOption = React.useMemo(() => {
    const ascCols = [...fyColumns].sort((a, b) => (a.date < b.date ? -1 : 1));
    const labels = [...ascCols.map((c) => c.fy), "Current"];
    const values = [
      ...ascCols.map((c) => accounts.reduce((s, a) => s + (a.fy_balances?.[c.date] ?? 0), 0)),
      accounts.reduce((s, a) => s + a.latest_balance, 0),
    ];
    return {
      tooltip: {
        trigger: "axis" as const,
        formatter: (params: unknown) => {
          const items = Array.isArray(params) ? params : [];
          if (!items.length) return "";
          const first = items[0] as { name?: string; value?: number };
          return `<div style="font-weight:600;margin-bottom:4px">${first.name}</div><div>Total Bank Balance: <b>${privacyMode ? "•••••" : formatINR(first.value ?? 0)}</b></div>`;
        },
      },
      grid: { left: 56, right: 16, top: 20, bottom: 28 },
      xAxis: { type: "category" as const, data: labels, axisLabel: { fontSize: 10 } },
      yAxis: {
        type: "value" as const,
        axisLabel: { fontSize: 10, formatter: (v: number) => (privacyMode ? "•••" : formatINRCompact(v)) },
      },
      series: [
        {
          name: "Bank Balance",
          type: "bar" as const,
          data: values.map((v) => Math.round(v)),
          itemStyle: { color: "#14b8a6", borderRadius: [4, 4, 0, 0] },
        },
      ],
    };
  }, [accounts, fyColumns, privacyMode]);

  return (
    <AppShell onDataMutated={load}>
      <div className="grid grid-cols-2 gap-2.5 sm:gap-4 sm:grid-cols-3">
        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Total Current Bank Balance</CardDescription>
            <CardTitle className={cn("font-mono-num text-lg sm:text-2xl truncate", blur)}>{formatINR(data?.total_balance ?? 0)}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-[var(--muted-foreground)]">
            {accounts.length} account{accounts.length === 1 ? "" : "s"} in view
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Liquid Cash (Emergency Pool)</CardDescription>
            <CardTitle className={cn("font-mono-num text-lg sm:text-2xl text-emerald-500 truncate", blur)}>{formatINR(liquidTotal)}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-[var(--muted-foreground)]">
            Included in Liquid Net Worth &amp; Emergency Runway
          </CardContent>
        </Card>
        <Card className="col-span-2 sm:col-span-1">
          <CardHeader className="pb-1">
            <CardDescription>Preceding FY History Tracked</CardDescription>
            <CardTitle className="font-mono-num text-lg sm:text-2xl">{fyColumns.length} FYs</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-[var(--muted-foreground)]">
            Powers 31 March FY-End Net Worth snapshots
          </CardContent>
        </Card>
      </div>

      {statusMsg && <Badge variant="emerald">{statusMsg}</Badge>}

      {accounts.length > 0 && (
        <div className="grid gap-4 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <CardHeader>
              <CardTitle>31 March Preceding FYs &amp; Current Savings Trajectory</CardTitle>
              <CardDescription>Combined bank balance progression across completed March 31 FY-ends</CardDescription>
            </CardHeader>
            <CardContent>
              <EChartBox option={fyTrendOption} height={220} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Share by Bank</CardTitle>
              <CardDescription>Current balance concentration</CardDescription>
            </CardHeader>
            <CardContent>
              <EChartBox option={bankDistOption} height={220} />
            </CardContent>
          </Card>
        </div>
      )}

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle>Bank Accounts &amp; Current Balances</CardTitle>
            <CardDescription>
              Edit any account&apos;s live current balance directly without creating daily snapshot clutter
            </CardDescription>
          </div>
          <Button size="sm" onClick={() => setShowAdd(!showAdd)}>
            <Plus className="h-3.5 w-3.5" />
            Add Bank Account
          </Button>
        </CardHeader>
        <CardContent className="space-y-4">
          {showAdd && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setFormErr(null);
                const hid = Number(selectedHolderId ?? addHolderId);
                if (!hid) {
                  setFormErr("Please select which PAN holder owns this bank account.");
                  return;
                }
                if (!newBank.bank_name.trim()) {
                  setFormErr("Bank name is required.");
                  return;
                }
                await createBankAccount({
                  holder_id: hid,
                  bank_name: newBank.bank_name.trim(),
                  account_number_masked: newBank.account_number_masked.trim(),
                  account_type: newBank.account_type,
                  ifsc: newBank.ifsc.trim() || null,
                  nominee_name: newBank.nominee_name.trim() || null,
                  is_liquid: newBank.is_liquid,
                  initial_balance: newBank.balance ? Number(newBank.balance) : 0,
                });
                setNewBank({
                  bank_name: "",
                  account_number_masked: "",
                  account_type: "SAVINGS",
                  ifsc: "",
                  nominee_name: "",
                  is_liquid: true,
                  balance: "",
                });
                setShowAdd(false);
                await load();
              }}
              className="grid gap-2 sm:grid-cols-4 rounded-lg border border-[var(--border)] bg-[var(--muted)]/20 p-3 text-xs"
            >
              {formErr && (
                <div className="sm:col-span-4">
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
                  <option value="">— Select PAN Holder —</option>
                  {holders.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.name} ({h.pan})
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">Bank Name *</span>
                <input
                  placeholder="e.g. HDFC Bank / SBI"
                  value={newBank.bank_name}
                  onChange={(e) => setNewBank({ ...newBank, bank_name: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">Account No. (Last 4)</span>
                <input
                  placeholder="e.g. XXXX1234"
                  value={newBank.account_number_masked}
                  onChange={(e) => setNewBank({ ...newBank, account_number_masked: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">Account Type</span>
                <select
                  value={newBank.account_type}
                  onChange={(e) => setNewBank({ ...newBank, account_type: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
                >
                  <option value="SAVINGS">Savings</option>
                  <option value="SALARY">Salary</option>
                  <option value="CURRENT">Current</option>
                  <option value="SWEEP">Sweep / Auto-FD</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">Current Balance ₹</span>
                <input
                  type="number"
                  step="any"
                  placeholder="0"
                  value={newBank.balance}
                  onChange={(e) => setNewBank({ ...newBank, balance: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">IFSC (Optional)</span>
                <input
                  placeholder="HDFC0000123"
                  value={newBank.ifsc}
                  onChange={(e) => setNewBank({ ...newBank, ifsc: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--muted-foreground)]">Nominee (Optional)</span>
                <input
                  placeholder="Nominee Name"
                  value={newBank.nominee_name}
                  onChange={(e) => setNewBank({ ...newBank, nominee_name: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
                />
              </label>
              <div className="flex items-end justify-between gap-2 pb-0.5">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newBank.is_liquid}
                    onChange={(e) => setNewBank({ ...newBank, is_liquid: e.target.checked })}
                  />
                  <span>Liquid Cash</span>
                </label>
                <Button type="submit" size="sm">Save Account</Button>
              </div>
            </form>
          )}

          {accounts.length === 0 ? (
            <p className="text-xs text-[var(--muted-foreground)]">
              No bank accounts added yet for this PAN view. Click &ldquo;Add Bank Account&rdquo; above.
            </p>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
              <table className="w-full text-left text-xs">
                <thead className="bg-[var(--muted)]/50 text-[var(--muted-foreground)]">
                  <tr>
                    <th className="px-3 py-2">Bank &amp; Account</th>
                    <th className="px-3 py-2">PAN Holder</th>
                    <th className="px-3 py-2">Type</th>
                    <th className="px-3 py-2">Current Balance (₹)</th>
                    <th className="px-3 py-2">Nominee</th>
                    <th className="px-3 py-2 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {accounts.map((a) => {
                    const inputVal = currInputs[a.id] ?? String(a.latest_balance ?? 0);
                    const isDirty = Number(inputVal) !== Number(a.latest_balance ?? 0);
                    return editAccount?.id === a.id ? (
                      <tr key={a.id} className="bg-emerald-500/5">
                        <td className="px-3 py-2 space-y-1">
                          <input
                            value={editAccount.bank_name}
                            onChange={(e) => setEditAccount({ ...editAccount, bank_name: e.target.value })}
                            placeholder="Bank Name"
                            className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
                          />
                          <input
                            value={editAccount.account_number_masked}
                            onChange={(e) => setEditAccount({ ...editAccount, account_number_masked: e.target.value })}
                            placeholder="Account No."
                            className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                          />
                        </td>
                        <td className="px-3 py-2 text-[var(--muted-foreground)]">
                          {a.holder_name} ({a.holder_pan})
                        </td>
                        <td className="px-3 py-2 space-y-1">
                          <select
                            value={editAccount.account_type}
                            onChange={(e) => setEditAccount({ ...editAccount, account_type: e.target.value })}
                            className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
                          >
                            <option value="SAVINGS">SAVINGS</option>
                            <option value="SALARY">SALARY</option>
                            <option value="CURRENT">CURRENT</option>
                            <option value="SWEEP">SWEEP</option>
                          </select>
                          <label className="flex items-center gap-1.5 text-[11px] cursor-pointer">
                            <input
                              type="checkbox"
                              checked={editAccount.is_liquid}
                              onChange={(e) => setEditAccount({ ...editAccount, is_liquid: e.target.checked })}
                            />
                            <span>Liquid</span>
                          </label>
                        </td>
                        <td className="px-3 py-2">
                          <input
                            value={editAccount.ifsc}
                            onChange={(e) => setEditAccount({ ...editAccount, ifsc: e.target.value })}
                            placeholder="IFSC"
                            className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                          />
                        </td>
                        <td className="px-3 py-2">
                          <input
                            value={editAccount.nominee_name}
                            onChange={(e) => setEditAccount({ ...editAccount, nominee_name: e.target.value })}
                            placeholder="Nominee"
                            className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
                          />
                        </td>
                        <td className="px-3 py-2 text-right">
                          <div className="flex justify-end gap-1">
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={async () => {
                                await updateBankAccount(editAccount.id, {
                                  bank_name: editAccount.bank_name,
                                  account_number_masked: editAccount.account_number_masked,
                                  account_type: editAccount.account_type,
                                  ifsc: editAccount.ifsc.trim() || null,
                                  nominee_name: editAccount.nominee_name.trim() || null,
                                  is_liquid: editAccount.is_liquid,
                                });
                                setEditAccount(null);
                                await load();
                              }}
                            >
                              <Check className="h-3.5 w-3.5 text-emerald-500" />
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => setEditAccount(null)}>
                              <X className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ) : (
                      <tr key={a.id} className="hover:bg-[var(--muted)]/20">
                        <td className="px-3 py-2.5">
                          <div className="font-medium">{a.bank_name}</div>
                          <div className="text-[10px] font-mono-num text-[var(--muted-foreground)]">
                            {a.account_number_masked || "—"}
                            {a.ifsc ? ` • ${a.ifsc}` : ""}
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          <div>{a.holder_name}</div>
                          <div className="text-[10px] font-mono-num text-[var(--muted-foreground)]">{a.holder_pan}</div>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex flex-wrap gap-1">
                            <Badge variant="outline">{a.account_type}</Badge>
                            {!a.is_liquid && <Badge variant="amber">Non-Liquid</Badge>}
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex items-center gap-1.5">
                            <input
                              type="number"
                              step="any"
                              aria-label={`Current balance for ${a.bank_name}`}
                              value={inputVal}
                              onChange={(e) => setCurrInputs({ ...currInputs, [a.id]: e.target.value })}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  handleSaveCurrentBalance(a.id);
                                }
                              }}
                              className={cn(
                                "h-8 w-36 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num",
                                blur,
                              )}
                            />
                            <Button
                              size="sm"
                              variant={isDirty ? "default" : "outline"}
                              disabled={savingCurrId === a.id}
                              onClick={() => handleSaveCurrentBalance(a.id)}
                            >
                              <Save className="h-3.5 w-3.5" />
                              {isDirty ? "Update" : "Save"}
                            </Button>
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          {a.nominee_name ? (
                            <span>{a.nominee_name}</span>
                          ) : (
                            <Badge variant="rose">Missing</Badge>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <div className="flex justify-end gap-1">
                            <Button
                              size="icon"
                              variant="ghost"
                              aria-label={`Edit ${a.bank_name}`}
                              onClick={() =>
                                setEditAccount({
                                  id: a.id,
                                  bank_name: a.bank_name,
                                  account_number_masked: a.account_number_masked,
                                  account_type: a.account_type,
                                  ifsc: a.ifsc ?? "",
                                  nominee_name: a.nominee_name ?? "",
                                  is_liquid: a.is_liquid,
                                })
                              }
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              size="icon"
                              variant="ghost"
                              aria-label={`Delete ${a.bank_name}`}
                              onClick={() => deleteBankAccount(a.id).then(load)}
                            >
                              <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle>31 March Balances — Preceding Financial Years</CardTitle>
            <CardDescription>
              Set or update closing balances strictly as of 31 March for each preceding FY (independent of live balance)
            </CardDescription>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const yr = Number(customFyYear.trim());
              if (Number.isInteger(yr) && yr >= 1990 && yr <= new Date().getFullYear()) {
                setExtraFyYears((prev) => (prev.includes(yr) ? prev : [...prev, yr]));
                setCustomFyYear("");
              }
            }}
            className="flex items-center gap-1.5 text-xs"
          >
            <input
              type="number"
              placeholder="Mar 31 Year (e.g. 2019)"
              value={customFyYear}
              onChange={(e) => setCustomFyYear(e.target.value)}
              className="h-8 w-44 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
            />
            <Button type="submit" size="sm" variant="outline">
              <Plus className="h-3.5 w-3.5" />
              Add FY Year
            </Button>
          </form>
        </CardHeader>
        <CardContent>
          {accounts.length === 0 ? (
            <p className="text-xs text-[var(--muted-foreground)]">Add a bank account first to enter 31 March FY balances.</p>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
              <table className="w-full text-left text-xs">
                <thead className="bg-[var(--muted)]/50 text-[var(--muted-foreground)]">
                  <tr>
                    <th className="sm:sticky sm:left-0 sm:bg-[var(--card)] px-3 py-2 sm:min-w-[200px] sm:border-r sm:border-[var(--border)]">
                      Bank Account / PAN
                    </th>
                    {fyColumns.map((col) => (
                      <th key={col.date} className="px-3 py-2 min-w-[175px]">
                        <div className="font-semibold text-[var(--foreground)]">{col.fy}</div>
                        <div className="text-[10px] font-mono-num">As of {formatDateIN(col.date)}</div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {accounts.map((a) => (
                    <tr key={a.id} className="hover:bg-[var(--muted)]/10">
                      <td className="sm:sticky sm:left-0 sm:bg-[var(--card)] px-3 py-2.5 sm:border-r sm:border-[var(--border)]">
                        <div className="font-medium">{a.bank_name}</div>
                        <div className="text-[10px] text-[var(--muted-foreground)]">
                          {a.holder_name} &bull; {a.account_number_masked || "—"}
                        </div>
                      </td>
                      {fyColumns.map((col) => {
                        const cellKey = `${a.id}::${col.date}`;
                        const savedVal = a.fy_balances?.[col.date];
                        const curInput = fyInputs[cellKey] ?? "";
                        const isDirty =
                          curInput.trim() === ""
                            ? savedVal !== undefined
                            : Number(curInput) !== Number(savedVal);
                        return (
                          <td key={col.date} className="px-3 py-2">
                            <div className="flex items-center gap-1">
                              <input
                                type="number"
                                step="any"
                                placeholder="Not set"
                                aria-label={`${a.bank_name} balance on ${formatDateIN(col.date)}`}
                                value={curInput}
                                onChange={(e) => setFyInputs({ ...fyInputs, [cellKey]: e.target.value })}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    e.preventDefault();
                                    handleSaveFyCell(a.id, col.date, col.fy);
                                  }
                                }}
                                className={cn(
                                  "h-7 w-28 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num text-[11px]",
                                  blur,
                                )}
                              />
                              <Button
                                size="sm"
                                variant={isDirty ? "default" : "ghost"}
                                disabled={savingFyKey === cellKey || (!isDirty && savedVal === undefined)}
                                onClick={() => handleSaveFyCell(a.id, col.date, col.fy)}
                                className="h-7 px-2 text-[11px]"
                              >
                                {savingFyKey === cellKey ? "..." : isDirty ? "Save" : savedVal !== undefined ? "✓" : "—"}
                              </Button>
                            </div>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </AppShell>
  );
}
