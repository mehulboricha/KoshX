"use client";

import * as React from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { useGlobalFilters } from "@/components/filter-context";
import { AppShell } from "@/components/layout/app-shell";
import { useAppTheme } from "@/components/theme-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  createRecurringIncome,
  deleteRecurringIncome,
  fetchRecurringIncomes,
  updateRecurringIncome,
  type RecurringIncomeItem,
  type RecurringIncomesResponse,
} from "@/lib/api";
import { formatDateIN, formatINR, getIndianFY } from "@/lib/format";
import { cn } from "@/lib/utils";

const INCOME_TYPE_LABELS: Record<string, string> = {
  RENT: "Rental Income (30% Sec 24a applies)",
  PENSION: "Pension",
  SALARY: "Salary",
  OTHER_INCOME: "Other Recurring Income",
};

const FREQ_LABELS: Record<string, string> = {
  MONTHLY: "Monthly",
  QUARTERLY: "Quarterly",
  HALF_YEARLY: "Half-Yearly",
  ANNUAL: "Annual",
};

export default function RecurringIncomesPage() {
  const { selectedHolderId, holders } = useGlobalFilters();
  const { privacyMode } = useAppTheme();
  const blur = privacyMode ? "privacy-blur" : "";

  const [fy, setFy] = React.useState(getIndianFY());
  const [data, setData] = React.useState<RecurringIncomesResponse | null>(null);
  const [editingId, setEditingId] = React.useState<number | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const [form, setForm] = React.useState({
    holder_id: 0,
    title: "",
    income_type: "RENT",
    frequency: "MONTHLY",
    amount: "",
    start_date: `${new Date().getFullYear()}-04-01`,
    end_date: "",
    is_active: true,
    notes: "",
  });

  React.useEffect(() => {
    if (selectedHolderId) {
      setForm((f) => ({ ...f, holder_id: selectedHolderId }));
    } else if (holders.length > 0 && form.holder_id === 0) {
      setForm((f) => ({ ...f, holder_id: holders[0].id }));
    }
  }, [selectedHolderId, holders, form.holder_id]);

  const load = React.useCallback(async () => {
    try {
      setData(await fetchRecurringIncomes(selectedHolderId, fy));
    } catch {
      // ignore
    }
  }, [selectedHolderId, fy]);

  React.useEffect(() => {
    load();
  }, [load]);

  const fyOptions = React.useMemo(() => {
    const curYr = Number(getIndianFY().replace("FY", "").trim().split("-")[0]);
    const list: string[] = [];
    for (let yr = curYr + 1; yr >= 2022; yr--) {
      list.push(`FY ${yr}-${String((yr + 1) % 100).padStart(2, "0")}`);
    }
    return list;
  }, []);

  const resetForm = () => {
    setEditingId(null);
    setForm({
      holder_id: selectedHolderId ?? holders[0]?.id ?? 0,
      title: "",
      income_type: "RENT",
      frequency: "MONTHLY",
      amount: "",
      start_date: `${new Date().getFullYear()}-04-01`,
      end_date: "",
      is_active: true,
      notes: "",
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!form.holder_id || !form.title.trim() || !form.amount) return;
    setSaving(true);
    try {
      const payload = {
        holder_id: Number(form.holder_id),
        title: form.title.trim(),
        income_type: form.income_type,
        frequency: form.frequency,
        amount: Number(form.amount),
        start_date: form.start_date,
        end_date: form.end_date.trim() ? form.end_date.trim() : null,
        is_active: form.is_active,
        notes: form.notes.trim() || null,
      };
      if (editingId) {
        await updateRecurringIncome(editingId, payload);
      } else {
        await createRecurringIncome(payload);
      }
      resetForm();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save recurring income");
    } finally {
      setSaving(false);
    }
  };

  const handleEdit = (item: RecurringIncomeItem) => {
    setEditingId(item.id);
    setForm({
      holder_id: item.holder_id,
      title: item.title,
      income_type: item.income_type,
      frequency: item.frequency,
      amount: String(item.amount),
      start_date: item.start_date,
      end_date: item.end_date ?? "",
      is_active: item.is_active,
      notes: item.notes ?? "",
    });
  };

  const handleToggleActive = async (item: RecurringIncomeItem) => {
    await updateRecurringIncome(item.id, { is_active: !item.is_active });
    await load();
  };

  const handleDelete = async (id: number) => {
    await deleteRecurringIncome(id);
    if (editingId === id) resetForm();
    await load();
  };

  return (
    <AppShell onDataMutated={load}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold">Recurring Incomes</h1>
          <p className="text-xs text-[var(--muted-foreground)]">
            Configure recurring Rent, Pension, Salary &amp; Other income streams — automatically included in Tax Center &amp; Advance Tax calculations
          </p>
        </div>
        <select
          value={fy}
          onChange={(e) => setFy(e.target.value)}
          className="h-8 rounded-md border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs font-mono-num"
        >
          {fyOptions.map((f) => (
            <option key={f} value={f}>
              {f}
            </option>
          ))}
        </select>
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:gap-4 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Total Recurring ({fy})</CardDescription>
            <CardTitle className={cn("font-mono-num text-2xl text-emerald-500", blur)}>
              {formatINR(data?.grand_total_fy ?? 0)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-[var(--muted-foreground)]">
            Auto-added into Tax Center for active streams
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Rental Income ({fy})</CardDescription>
            <CardTitle className={cn("font-mono-num text-2xl", blur)}>
              {formatINR(data?.totals_by_type?.RENT ?? 0)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-[var(--muted-foreground)]">
            Eligible for 30% Sec 24(a) standard deduction
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Pension ({fy})</CardDescription>
            <CardTitle className={cn("font-mono-num text-2xl", blur)}>
              {formatINR(data?.totals_by_type?.PENSION ?? 0)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-[var(--muted-foreground)]">
            Taxed under Salary/Pension head
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Salary &amp; Other ({fy})</CardDescription>
            <CardTitle className={cn("font-mono-num text-2xl", blur)}>
              {formatINR((data?.totals_by_type?.SALARY ?? 0) + (data?.totals_by_type?.OTHER_INCOME ?? 0))}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-[var(--muted-foreground)]">
            Combined recurring salary &amp; retainers
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{editingId ? "Edit Recurring Income" : "Add Recurring Income"}</CardTitle>
          <CardDescription>
            Prorated automatically by payment dates falling inside each Financial Year (April 1 – March 31)
          </CardDescription>
        </CardHeader>
        <CardContent>
          {error && (
            <div className="mb-3 rounded border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-400">
              {error}
            </div>
          )}
          <form onSubmit={handleSubmit} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs">
            <label className="space-y-1">
              <span className="text-[var(--muted-foreground)]">PAN Holder</span>
              <select
                required
                value={form.holder_id}
                onChange={(e) => setForm({ ...form, holder_id: Number(e.target.value) })}
                className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
              >
                {holders.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name} ({h.pan})
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[var(--muted-foreground)]">Description / Title</span>
              <input
                required
                placeholder="e.g. Flat 402 Monthly Rent"
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5"
              />
            </label>

            <label className="space-y-1">
              <span className="text-[var(--muted-foreground)]">Tax Head / Type</span>
              <select
                value={form.income_type}
                onChange={(e) => setForm({ ...form, income_type: e.target.value })}
                className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
              >
                {Object.entries(INCOME_TYPE_LABELS).map(([k, lbl]) => (
                  <option key={k} value={k}>
                    {lbl}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[var(--muted-foreground)]">Frequency</span>
              <select
                value={form.frequency}
                onChange={(e) => setForm({ ...form, frequency: e.target.value })}
                className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
              >
                {Object.entries(FREQ_LABELS).map(([k, lbl]) => (
                  <option key={k} value={k}>
                    {lbl}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[var(--muted-foreground)]">Per-Period Amount (₹)</span>
              <input
                type="number"
                step="any"
                min="1"
                required
                placeholder="e.g. 25000"
                value={form.amount}
                onChange={(e) => setForm({ ...form, amount: e.target.value })}
                className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
              />
            </label>

            <label className="space-y-1">
              <span className="text-[var(--muted-foreground)]">Start Date</span>
              <input
                type="date"
                required
                value={form.start_date}
                onChange={(e) => setForm({ ...form, start_date: e.target.value })}
                className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
              />
            </label>

            <label className="space-y-1">
              <span className="text-[var(--muted-foreground)]">End Date (Optional)</span>
              <input
                type="date"
                value={form.end_date}
                onChange={(e) => setForm({ ...form, end_date: e.target.value })}
                className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
              />
            </label>

            <label className="space-y-1">
              <span className="text-[var(--muted-foreground)]">Notes (Optional)</span>
              <input
                placeholder="Tenant, bank ref, etc."
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
                className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5"
              />
            </label>

            <div className="sm:col-span-2 lg:col-span-4 flex flex-wrap items-center justify-between gap-2 pt-1">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={form.is_active}
                  onChange={(e) => setForm({ ...form, is_active: e.target.checked })}
                />
                <span>Active (include in tax calculations)</span>
              </label>
              <div className="flex items-center gap-2">
                {editingId && (
                  <Button type="button" size="sm" variant="outline" onClick={resetForm}>
                    Cancel
                  </Button>
                )}
                <Button type="submit" size="sm" disabled={saving || !holders.length}>
                  <Plus className="h-3.5 w-3.5" />
                  {saving ? "Saving..." : editingId ? "Update Income" : "Add Recurring Income"}
                </Button>
              </div>
            </div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Configured Recurring Streams ({data?.items.length ?? 0})</CardTitle>
          <CardDescription>Showing prorated totals for {fy}</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
            <table className="w-full text-left text-xs">
              <thead className="bg-[var(--muted)]/60 text-[var(--muted-foreground)] border-b border-[var(--border)]">
                <tr>
                  <th className="px-3 py-2">Title</th>
                  <th className="px-3 py-2">Holder</th>
                  <th className="px-3 py-2">Type</th>
                  <th className="px-3 py-2">Frequency</th>
                  <th className="px-3 py-2 text-right">Amount</th>
                  <th className="px-3 py-2">Window</th>
                  <th className="px-3 py-2 text-right">{fy} Total</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {(data?.items ?? []).length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-3 py-6 text-center text-[var(--muted-foreground)]">
                      No recurring incomes configured yet. Add Rent, Pension, or Salary above.
                    </td>
                  </tr>
                ) : (
                  (data?.items ?? []).map((item) => (
                    <tr key={item.id} className="hover:bg-[var(--muted)]/20">
                      <td className="px-3 py-2 font-medium">
                        <div>{item.title}</div>
                        {item.notes && <div className="text-[10px] text-[var(--muted-foreground)]">{item.notes}</div>}
                      </td>
                      <td className="px-3 py-2">
                        <div>{item.holder_name}</div>
                        <div className="text-[10px] font-mono-num text-[var(--muted-foreground)]">{item.holder_pan}</div>
                      </td>
                      <td className="px-3 py-2">
                        <Badge variant="outline">{item.income_type.replace("_", " ")}</Badge>
                      </td>
                      <td className="px-3 py-2">{FREQ_LABELS[item.frequency] ?? item.frequency}</td>
                      <td className={cn("px-3 py-2 text-right font-mono-num", blur)}>{formatINR(item.amount)}</td>
                      <td className="px-3 py-2 font-mono-num text-[var(--muted-foreground)]">
                        {formatDateIN(item.start_date)} &rarr; {item.end_date ? formatDateIN(item.end_date) : "Ongoing"}
                      </td>
                      <td className={cn("px-3 py-2 text-right font-mono-num font-semibold text-emerald-500", blur)}>
                        {formatINR(item.fy_total)}
                        <div className="text-[10px] font-normal text-[var(--muted-foreground)]">
                          {item.occurrences_in_fy}x in {fy}
                        </div>
                      </td>
                      <td className="px-3 py-2">
                        <button type="button" onClick={() => handleToggleActive(item)}>
                          <Badge variant={item.is_active ? "emerald" : "outline"}>
                            {item.is_active ? "Active" : "Paused"}
                          </Badge>
                        </button>
                      </td>
                      <td className="px-3 py-2 text-right">
                        <div className="inline-flex items-center gap-1">
                          <Button size="icon" variant="ghost" onClick={() => handleEdit(item)} aria-label="Edit">
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                          <Button size="icon" variant="ghost" onClick={() => handleDelete(item.id)} aria-label="Delete">
                            <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </AppShell>
  );
}
