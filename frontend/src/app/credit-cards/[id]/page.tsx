"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, ChevronDown, ChevronRight, Download, Plus, RotateCcw, Trash2, Upload } from "lucide-react";
import { AppShell } from "@/components/layout/app-shell";
import { useAppTheme } from "@/components/theme-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  createCreditCardMilestone,
  deleteCreditCardLog,
  deleteCreditCardMilestone,
  deleteCreditCardPointValue,
  fetchCreditCardDetail,
  updateCreditCard,
  upsertCreditCardLog,
  upsertCreditCardPointValue,
  type CreditCardDetailResponse,
} from "@/lib/api";
import { formatDateIN, formatINR } from "@/lib/format";
import { cn } from "@/lib/utils";

export default function CreditCardDetailPage() {
  const params = useParams<{ id: string }>();
  const cardId = Number(params.id);
  const { privacyMode } = useAppTheme();
  const blur = privacyMode ? "privacy-blur" : "";

  const [detail, setDetail] = React.useState<CreditCardDetailResponse | null>(null);
  const [groupMode, setGroupMode] = React.useState<"fy" | "calendar_year" | "membership_year">("fy");
  const [collapsedGroups, setCollapsedGroups] = React.useState<Record<string, boolean>>({});
  const [saving, setSaving] = React.useState(false);

  const [logForm, setLogForm] = React.useState({
    year_month: new Date().toISOString().slice(0, 7),
    total_debits: "",
    reward_points_earned: "",
    secondary_coins_earned: "",
    cashback_earned_inr: "",
    reward_points_given_to_friends: "",
    cashback_given_to_friends_inr: "",
    annual_fee_charged_inr: "",
    notes: "",
  });

  const [pvForm, setPvForm] = React.useState({
    currency_slot: "PRIMARY",
    value_inr: "",
    effective_from_month: new Date().toISOString().slice(0, 7),
  });

  const [msForm, setMsForm] = React.useState({
    label: "",
    target_spend: "",
    period_type: "MEMBERSHIP_YEAR",
    reward_description: "",
  });

  const [csvPreview, setCsvPreview] = React.useState<{
    file: File;
    parsed_count: number;
    errors: string[];
  } | null>(null);

  const load = React.useCallback(async () => {
    if (!Number.isFinite(cardId)) return;
    try {
      setDetail(await fetchCreditCardDetail(cardId));
    } catch {
      // ignore
    }
  }, [cardId]);

  React.useEffect(() => {
    load();
  }, [load]);

  const handleSaveLog = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await upsertCreditCardLog(cardId, {
        year_month: logForm.year_month,
        total_debits: Number(logForm.total_debits || 0),
        reward_points_earned: Number(logForm.reward_points_earned || 0),
        secondary_coins_earned: Number(logForm.secondary_coins_earned || 0),
        cashback_earned_inr: Number(logForm.cashback_earned_inr || 0),
        reward_points_given_to_friends: Number(logForm.reward_points_given_to_friends || 0),
        cashback_given_to_friends_inr: Number(logForm.cashback_given_to_friends_inr || 0),
        annual_fee_charged_inr: Number(logForm.annual_fee_charged_inr || 0),
        notes: logForm.notes.trim() || null,
      });
      setLogForm((f) => ({
        ...f,
        total_debits: "",
        reward_points_earned: "",
        secondary_coins_earned: "",
        cashback_earned_inr: "",
        reward_points_given_to_friends: "",
        cashback_given_to_friends_inr: "",
        annual_fee_charged_inr: "",
        notes: "",
      }));
      await load();
    } finally {
      setSaving(false);
    }
  };

  const handleToggleStatus = async () => {
    if (!detail) return;
    const next = detail.card.status === "ACTIVE" ? "CLOSED" : "ACTIVE";
    await updateCreditCard(cardId, { status: next });
    await load();
  };

  const handleCsvFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const fd = new FormData();
    fd.append("file", file);
    fd.append("dry_run", "true");
    const res = await fetch(`/api/credit-cards/${cardId}/import-csv`, { method: "POST", body: fd });
    if (res.ok) {
      const json = await res.json();
      setCsvPreview({ file, parsed_count: json.parsed_count, errors: json.errors ?? [] });
    }
  };

  const commitCsvImport = async () => {
    if (!csvPreview) return;
    const fd = new FormData();
    fd.append("file", csvPreview.file);
    fd.append("dry_run", "false");
    const res = await fetch(`/api/credit-cards/${cardId}/import-csv`, { method: "POST", body: fd });
    if (res.ok) {
      setCsvPreview(null);
      await load();
    }
  };

  const groups = detail?.grouped?.[groupMode] ?? [];
  const card = detail?.card;
  const pacing = detail?.pacing;

  return (
    <AppShell onDataMutated={load}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <Link href="/credit-cards">
            <Button size="sm" variant="outline">
              <ArrowLeft className="h-3.5 w-3.5" />
              All Cards
            </Button>
          </Link>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-lg font-semibold">{card?.name ?? "Credit Card"}</h1>
              {card && <Badge variant="outline" className="font-mono-num">&bull;&bull;&bull;&bull; {card.last_4_digits}</Badge>}
              {card && <Badge variant={card.status === "ACTIVE" ? "emerald" : "outline"}>{card.status}</Badge>}
            </div>
            <p className="text-xs text-[var(--muted-foreground)]">
              {card?.issuer_bank} &bull; {card?.network}
              {card?.holder_name ? ` • ${card.holder_name}` : ""}
              {pacing ? ` • Cycle ${formatDateIN(pacing.cycle_start)} → ${formatDateIN(pacing.cycle_end)}` : ""}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a href={`/api/credit-cards/${cardId}/export-csv`}>
            <Button size="sm" variant="outline">
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </Button>
          </a>
          <label className="cursor-pointer">
            <input type="file" accept=".csv" className="hidden" onChange={handleCsvFile} />
            <span className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--background)] px-3 text-xs font-medium hover:bg-[var(--muted)]">
              <Upload className="h-3.5 w-3.5" />
              Import CSV
            </span>
          </label>
          <Button size="sm" variant="outline" onClick={handleToggleStatus}>
            <RotateCcw className="h-3.5 w-3.5" />
            {card?.status === "ACTIVE" ? "Mark Closed" : "Reopen Card"}
          </Button>
        </div>
      </div>

      {csvPreview && (
        <Card className="border-emerald-500/40 bg-emerald-500/5">
          <CardContent className="py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div>
              Dry-run parsed <strong>{csvPreview.parsed_count}</strong> monthly rows.
              {csvPreview.errors.length > 0 && (
                <span className="text-rose-400 ml-2">({csvPreview.errors.length} warnings: {csvPreview.errors[0]})</span>
              )}
            </div>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => setCsvPreview(null)}>Cancel</Button>
              <Button size="sm" onClick={commitCsvImport}>Commit Import</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {detail && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Card>
            <CardHeader className="pb-1">
              <CardDescription>All-Time Spend</CardDescription>
              <CardTitle className={cn("font-mono-num text-2xl", blur)}>
                {formatINR(detail.grand_total.spend)}
              </CardTitle>
            </CardHeader>
            <CardContent className={cn("text-xs text-[var(--muted-foreground)]", blur)}>
              Active Cycle ({pacing?.cycle_start_ym} → {pacing?.cycle_end_ym}): {formatINR(pacing?.current_cycle_spend ?? 0)}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-1">
              <CardDescription>Grand Total Net Reward</CardDescription>
              <CardTitle className={cn("font-mono-num text-2xl text-emerald-500", blur)}>
                {formatINR(detail.grand_total.net_reward_inr)}
              </CardTitle>
            </CardHeader>
            <CardContent className={cn("text-xs text-[var(--muted-foreground)]", blur)}>
              Gross {formatINR(detail.grand_total.gross_reward_inr)} &minus; Friends {formatINR(detail.grand_total.friend_giveaway_inr)} &minus; Fees {formatINR(detail.grand_total.annual_fee_charged_inr)}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-1">
              <CardDescription>All-Time Net ARR</CardDescription>
              <CardTitle className="font-mono-num text-2xl text-emerald-500">
                {detail.grand_total.net_arr_pct.toFixed(2)}%
              </CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-[var(--muted-foreground)]">
              {card?.primary_reward_name} @ ₹{card?.primary_point_value_inr}/pt
              {card?.secondary_reward_name ? ` • ${card.secondary_reward_name} @ ₹${card.secondary_point_value_inr}` : ""}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-1">
              <CardDescription>Waiver Pacing</CardDescription>
              <CardTitle className="font-mono-num text-lg">
                {pacing?.status_badge === "LTF"
                  ? "Lifetime Free"
                  : pacing?.remaining_waiver_spend === 0
                    ? "Waiver Achieved"
                    : `${formatINR(pacing?.required_monthly_spend ?? 0)} / mo`}
              </CardTitle>
            </CardHeader>
            <CardContent className={cn("text-xs text-[var(--muted-foreground)]", blur)}>
              {pacing?.status_badge === "LTF"
                ? "Zero annual renewal fee"
                : pacing && pacing.remaining_waiver_spend > 0
                  ? `${formatINR(pacing.remaining_waiver_spend)} left over ${pacing.months_remaining} mo to waive ${formatINR(pacing.effective_annual_fee_inr)}`
                  : `Fee ${formatINR(pacing?.effective_annual_fee_inr ?? 0)} waived`}
            </CardContent>
          </Card>
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Log / Update Month</CardTitle>
          <CardDescription>
            Upserts by YYYY-MM; click any row in the ledger below to load it here for quick edits
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSaveLog} className="grid gap-3 sm:grid-cols-4 lg:grid-cols-8 text-xs">
            <label className="space-y-1">
              <span className="text-[var(--muted-foreground)]">Month *</span>
              <input
                type="month"
                required
                value={logForm.year_month}
                onChange={(e) => setLogForm({ ...logForm, year_month: e.target.value })}
                className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[var(--muted-foreground)]">Spend (₹)</span>
              <input
                type="number"
                step="any"
                placeholder="0"
                value={logForm.total_debits}
                onChange={(e) => setLogForm({ ...logForm, total_debits: e.target.value })}
                className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[var(--muted-foreground)]">{card?.primary_reward_name ?? "Points"}</span>
              <input
                type="number"
                step="any"
                placeholder="0"
                value={logForm.reward_points_earned}
                onChange={(e) => setLogForm({ ...logForm, reward_points_earned: e.target.value })}
                className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[var(--muted-foreground)]">{card?.secondary_reward_name ?? "2nd Coins"}</span>
              <input
                type="number"
                step="any"
                placeholder="0"
                value={logForm.secondary_coins_earned}
                onChange={(e) => setLogForm({ ...logForm, secondary_coins_earned: e.target.value })}
                className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[var(--muted-foreground)]">Cashback (₹)</span>
              <input
                type="number"
                step="any"
                placeholder="0"
                value={logForm.cashback_earned_inr}
                onChange={(e) => setLogForm({ ...logForm, cashback_earned_inr: e.target.value })}
                className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[var(--muted-foreground)]">Friend Pts</span>
              <input
                type="number"
                step="any"
                placeholder="0"
                value={logForm.reward_points_given_to_friends}
                onChange={(e) => setLogForm({ ...logForm, reward_points_given_to_friends: e.target.value })}
                className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[var(--muted-foreground)]">Fee Billed (₹)</span>
              <input
                type="number"
                step="any"
                placeholder="0"
                value={logForm.annual_fee_charged_inr}
                onChange={(e) => setLogForm({ ...logForm, annual_fee_charged_inr: e.target.value })}
                className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
              />
            </label>
            <div className="flex items-end">
              <Button type="submit" size="sm" className="w-full" disabled={saving}>
                <Plus className="h-3.5 w-3.5" />
                Save
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle>Monthly Ledger</CardTitle>
            <CardDescription>Grouped with subtotals &amp; net ARR %</CardDescription>
          </div>
          <div className="flex flex-wrap gap-1">
            {([
              ["fy", "Indian FY"],
              ["calendar_year", "Calendar Year"],
              ["membership_year", "Membership Year"],
            ] as const).map(([k, lbl]) => (
              <Button
                key={k}
                size="sm"
                variant={groupMode === k ? "default" : "outline"}
                className="h-7 px-2.5 text-xs"
                onClick={() => setGroupMode(k)}
              >
                {lbl}
              </Button>
            ))}
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {groups.length === 0 ? (
            <p className="text-xs text-[var(--muted-foreground)] py-4 text-center">No monthly logs recorded yet.</p>
          ) : (
            groups.map((grp) => {
              const isCollapsed = !!collapsedGroups[grp.label];
              return (
                <div key={grp.label} className="rounded-lg border border-[var(--border)] overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setCollapsedGroups((p) => ({ ...p, [grp.label]: !isCollapsed }))}
                    className="w-full flex flex-wrap items-center justify-between gap-2 bg-[var(--muted)]/50 px-3 py-2 text-xs font-semibold hover:bg-[var(--muted)]/80"
                  >
                    <span className="flex items-center gap-1.5">
                      {isCollapsed ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                      {grp.label} ({grp.logs.length} mo)
                    </span>
                    <span className="flex flex-wrap items-center gap-3 font-mono-num">
                      <span className={blur}>Spent: {formatINR(grp.spend)}</span>
                      <span className={cn("text-emerald-500", blur)}>Net Reward: {formatINR(grp.net_reward_inr)}</span>
                      <Badge variant="emerald">{grp.net_arr_pct.toFixed(2)}% ARR</Badge>
                    </span>
                  </button>
                  {!isCollapsed && (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-[var(--border)] text-[var(--muted-foreground)]">
                          <tr>
                            <th className="px-3 py-1.5">Month</th>
                            <th className="px-3 py-1.5 text-right">Spend</th>
                            <th className="px-3 py-1.5 text-right">Pts / Coins</th>
                            <th className="px-3 py-1.5 text-right">Cashback</th>
                            <th className="px-3 py-1.5 text-right">Friends / Fee</th>
                            <th className="px-3 py-1.5 text-right">Net Reward</th>
                            <th className="px-3 py-1.5 text-right">Net ARR</th>
                            <th className="px-3 py-1.5 text-right">Del</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border)]">
                          {grp.logs.map((lg) => (
                            <tr
                              key={lg.id}
                              onClick={() =>
                                setLogForm({
                                  year_month: lg.year_month,
                                  total_debits: String(lg.total_debits),
                                  reward_points_earned: String(lg.reward_points_earned),
                                  secondary_coins_earned: String(lg.secondary_coins_earned),
                                  cashback_earned_inr: String(lg.cashback_earned_inr),
                                  reward_points_given_to_friends: String(lg.reward_points_given_to_friends),
                                  cashback_given_to_friends_inr: String(lg.cashback_given_to_friends_inr),
                                  annual_fee_charged_inr: String(lg.annual_fee_charged_inr),
                                  notes: lg.notes ?? "",
                                })
                              }
                              className="hover:bg-[var(--muted)]/20 cursor-pointer"
                            >
                              <td className="px-3 py-1.5 font-mono-num font-medium">{lg.year_month}</td>
                              <td className={cn("px-3 py-1.5 text-right font-mono-num", blur)}>{formatINR(lg.total_debits)}</td>
                              <td className={cn("px-3 py-1.5 text-right font-mono-num", blur)}>
                                {lg.reward_points_earned}
                                {lg.secondary_coins_earned > 0 ? ` + ${lg.secondary_coins_earned}` : ""}
                              </td>
                              <td className={cn("px-3 py-1.5 text-right font-mono-num", blur)}>{formatINR(lg.cashback_earned_inr)}</td>
                              <td className={cn("px-3 py-1.5 text-right font-mono-num text-rose-400", blur)}>
                                {lg.friend_giveaway_inr + lg.annual_fee_charged_inr > 0
                                  ? `-${formatINR(lg.friend_giveaway_inr + lg.annual_fee_charged_inr)}`
                                  : "—"}
                              </td>
                              <td className={cn("px-3 py-1.5 text-right font-mono-num font-semibold text-emerald-500", blur)}>
                                {formatINR(lg.net_reward_inr)}
                              </td>
                              <td className="px-3 py-1.5 text-right font-mono-num">{lg.net_arr_pct.toFixed(2)}%</td>
                              <td className="px-3 py-1.5 text-right" onClick={(e) => e.stopPropagation()}>
                                <Button
                                  size="icon"
                                  variant="ghost"
                                  onClick={async () => {
                                    await deleteCreditCardLog(cardId, lg.id);
                                    await load();
                                  }}
                                >
                                  <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                                </Button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Point Value Devaluation History</CardTitle>
            <CardDescription>Preserves older months when a card devalues its point value</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!pvForm.value_inr) return;
                await upsertCreditCardPointValue(cardId, {
                  currency_slot: pvForm.currency_slot,
                  value_inr: Number(pvForm.value_inr),
                  effective_from_month: pvForm.effective_from_month,
                });
                setPvForm((f) => ({ ...f, value_inr: "" }));
                await load();
              }}
              className="flex flex-wrap gap-2"
            >
              <select
                value={pvForm.currency_slot}
                onChange={(e) => setPvForm({ ...pvForm, currency_slot: e.target.value })}
                className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2"
              >
                <option value="PRIMARY">Primary</option>
                <option value="SECONDARY">Secondary</option>
              </select>
              <input
                type="month"
                required
                value={pvForm.effective_from_month}
                onChange={(e) => setPvForm({ ...pvForm, effective_from_month: e.target.value })}
                className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
              />
              <input
                type="number"
                step="any"
                required
                placeholder="₹/pt (e.g. 0.25)"
                value={pvForm.value_inr}
                onChange={(e) => setPvForm({ ...pvForm, value_inr: e.target.value })}
                className="h-8 w-28 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
              />
              <Button type="submit" size="sm">Add Rule</Button>
            </form>
            {(detail?.point_value_history ?? []).map((pv) => (
              <div key={pv.id} className="flex items-center justify-between rounded border border-[var(--border)] px-3 py-1.5">
                <span>
                  <Badge variant="outline" className="mr-2">{pv.currency_slot}</Badge>
                  <span className="font-mono-num">From {pv.effective_from_month}</span> &rarr; <strong>₹{pv.value_inr}</strong>
                </span>
                <Button
                  size="icon"
                  variant="ghost"
                  onClick={async () => {
                    await deleteCreditCardPointValue(cardId, pv.id);
                    await load();
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                </Button>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Spend Milestones</CardTitle>
            <CardDescription>Track bonus vouchers or milestone rewards per cycle/quarter</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!msForm.label || !msForm.target_spend) return;
                await createCreditCardMilestone(cardId, {
                  label: msForm.label.trim(),
                  target_spend: Number(msForm.target_spend),
                  period_type: msForm.period_type,
                  reward_description: msForm.reward_description.trim() || null,
                });
                setMsForm({ label: "", target_spend: "", period_type: "MEMBERSHIP_YEAR", reward_description: "" });
                await load();
              }}
              className="grid gap-2 sm:grid-cols-2"
            >
              <input
                required
                placeholder="Milestone label"
                value={msForm.label}
                onChange={(e) => setMsForm({ ...msForm, label: e.target.value })}
                className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2"
              />
              <input
                required
                type="number"
                step="any"
                placeholder="Target Spend (₹)"
                value={msForm.target_spend}
                onChange={(e) => setMsForm({ ...msForm, target_spend: e.target.value })}
                className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
              />
              <select
                value={msForm.period_type}
                onChange={(e) => setMsForm({ ...msForm, period_type: e.target.value })}
                className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2"
              >
                <option value="MEMBERSHIP_YEAR">Membership Year</option>
                <option value="CALENDAR_YEAR">Calendar Year</option>
                <option value="QUARTER">Current Quarter</option>
              </select>
              <div className="flex gap-2">
                <input
                  placeholder="Reward (e.g. ₹500 Voucher)"
                  value={msForm.reward_description}
                  onChange={(e) => setMsForm({ ...msForm, reward_description: e.target.value })}
                  className="h-8 flex-1 rounded border border-[var(--border)] bg-[var(--background)] px-2"
                />
                <Button type="submit" size="sm">Add</Button>
              </div>
            </form>
            {(detail?.milestones ?? []).map((ms) => (
              <div key={ms.id} className="rounded border border-[var(--border)] p-2.5 space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-medium">{ms.label}</span>
                  <div className="flex items-center gap-2">
                    <Badge variant={ms.achieved ? "emerald" : "outline"}>{ms.progress_pct}%</Badge>
                    <Button
                      size="icon"
                      variant="ghost"
                      onClick={async () => {
                        await deleteCreditCardMilestone(cardId, ms.id);
                        await load();
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                    </Button>
                  </div>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--muted)]">
                  <div className="h-full bg-emerald-500" style={{ width: `${ms.progress_pct}%` }} />
                </div>
                <div className="text-[11px] text-[var(--muted-foreground)]">
                  <span className={blur}>{formatINR(ms.current_spend)} / {formatINR(ms.target_spend)}</span>
                  {ms.reward_description ? ` • ${ms.reward_description}` : ""}
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    </AppShell>
  );
}
