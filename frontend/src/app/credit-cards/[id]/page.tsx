"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Download,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { AppShell } from "@/components/layout/app-shell";
import { useAppTheme } from "@/components/theme-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { MonthYearPicker } from "@/components/ui/month-year-picker";
import {
  createCreditCardLog,
  createCreditCardMilestone,
  deleteCreditCard,
  deleteCreditCardLog,
  deleteCreditCardMilestone,
  deleteCreditCardPointValue,
  fetchCreditCardDetail,
  updateCreditCard,
  updateCreditCardLog,
  updateCreditCardMilestone,
  updateCreditCardPointValue,
  uploadCreditCardCsv,
  upsertCreditCardPointValue,
  type CreditCardDetailResponse,
  type CreditCardLogRow,
} from "@/lib/api";
import { formatDateIN, formatINR, formatYearMonthIN, getCurrentYearMonthIST, getTodayIST } from "@/lib/format";
import { useUserPreferences } from "@/lib/user-prefs";
import { cn } from "@/lib/utils";

function formatCycleLabel(label: string, mode: "fy" | "calendar_year" | "membership_year"): string {
  if (mode !== "membership_year" || !label.includes("→")) return label;
  const [a, b] = label.split("→").map((s) => s.trim());
  return `${formatYearMonthIN(a)} → ${formatYearMonthIN(b)}`;
}

export default function CreditCardDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const cardId = Number(params.id);
  const { privacyMode } = useAppTheme();
  const blur = privacyMode ? "privacy-blur" : "";

  const { prefs, updatePrefs } = useUserPreferences();
  const [detail, setDetail] = React.useState<CreditCardDetailResponse | null>(null);
  const groupMode = prefs.cc_group_mode ?? "membership_year";
  const [collapsedGroups, setCollapsedGroups] = React.useState<Record<string, boolean>>({});
  const [ledgerSearch, setLedgerSearch] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  // Add / Edit Monthly Log state
  const [editingLogId, setEditingLogId] = React.useState<number | null>(null);
  const [logForm, setLogForm] = React.useState({
    year_month: getCurrentYearMonthIST(),
    total_debits: "",
    reward_points_earned: "",
    secondary_coins_earned: "",
    cashback_earned_inr: "",
    reward_points_given_to_friends: "",
    cashback_given_to_friends_inr: "",
    annual_fee_charged_inr: "",
    notes: "",
  });

  // Edit Card modal
  const [editCardOpen, setEditCardOpen] = React.useState(false);
  const [cardForm, setCardForm] = React.useState({
    holder_id: "",
    name: "",
    issuer_bank: "",
    network: "VISA",
    last_4_digits: "",
    issuance_or_renewal_date: "",
    statement_day: "",
    due_day: "",
    is_ltf: false,
    annual_fee: "0",
    include_gst_on_fee: true,
    annual_waiver_target: "",
    primary_reward_name: "Reward Points",
    primary_point_value_inr: "0.25",
    secondary_reward_name: "",
    secondary_point_value_inr: "",
    card_color: "emerald",
    notes: "",
  });

  // Close Card modal & Delete Card confirm
  const [closeModalOpen, setCloseModalOpen] = React.useState(false);
  const [closeForm, setCloseForm] = React.useState({ closed_date: getTodayIST(), closed_reason: "" });
  const [confirmDelete, setConfirmDelete] = React.useState<
    | { kind: "card"; label: string }
    | { kind: "log"; id: number; label: string }
    | { kind: "pv"; id: number; label: string }
    | { kind: "ms"; id: number; label: string }
    | null
  >(null);

  React.useEffect(() => {
    if (!editCardOpen && !closeModalOpen && !confirmDelete) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (confirmDelete) setConfirmDelete(null);
      else if (closeModalOpen) setCloseModalOpen(false);
      else if (editCardOpen) setEditCardOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editCardOpen, closeModalOpen, confirmDelete]);

  // Point value rule add/edit
  const [editingPvId, setEditingPvId] = React.useState<number | null>(null);
  const [pvForm, setPvForm] = React.useState({
    currency_slot: "PRIMARY",
    value_inr: "",
    effective_from_month: getCurrentYearMonthIST(),
  });

  // Milestone add/edit
  const [editingMsId, setEditingMsId] = React.useState<number | null>(null);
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
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to load card details");
    }
  }, [cardId]);

  React.useEffect(() => {
    load();
  }, [load]);

  const existingForSelectedMonth = React.useMemo(() => {
    if (!detail) return undefined;
    return detail.logs.find((l) => l.year_month === logForm.year_month);
  }, [detail, logForm.year_month]);

  const loadLogIntoForm = (lg: CreditCardLogRow) => {
    setEditingLogId(lg.id);
    setErrorMsg(null);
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
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const resetLogForm = () => {
    setEditingLogId(null);
    setLogForm({
      year_month: getCurrentYearMonthIST(),
      total_debits: "",
      reward_points_earned: "",
      secondary_coins_earned: "",
      cashback_earned_inr: "",
      reward_points_given_to_friends: "",
      cashback_given_to_friends_inr: "",
      annual_fee_charged_inr: "",
      notes: "",
    });
  };

  const handleSaveLog = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErrorMsg(null);
    const body = {
      year_month: logForm.year_month,
      total_debits: Number(logForm.total_debits || 0),
      reward_points_earned: Number(logForm.reward_points_earned || 0),
      secondary_coins_earned: Number(logForm.secondary_coins_earned || 0),
      cashback_earned_inr: Number(logForm.cashback_earned_inr || 0),
      reward_points_given_to_friends: Number(logForm.reward_points_given_to_friends || 0),
      cashback_given_to_friends_inr: Number(logForm.cashback_given_to_friends_inr || 0),
      annual_fee_charged_inr: Number(logForm.annual_fee_charged_inr || 0),
      notes: logForm.notes.trim() || null,
    };
    try {
      if (editingLogId !== null) {
        await updateCreditCardLog(cardId, editingLogId, body);
      } else {
        await createCreditCardLog(cardId, body);
      }
      resetLogForm();
      await load();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to save monthly log");
    } finally {
      setSaving(false);
    }
  };

  const openEditCard = () => {
    if (!detail) return;
    const c = detail.card;
    setCardForm({
      holder_id: c.holder_id ? String(c.holder_id) : "",
      name: c.name,
      issuer_bank: c.issuer_bank,
      network: c.network,
      last_4_digits: c.last_4_digits,
      issuance_or_renewal_date: c.issuance_or_renewal_date,
      statement_day: c.statement_day !== null ? String(c.statement_day) : "",
      due_day: c.due_day !== null ? String(c.due_day) : "",
      is_ltf: c.is_ltf,
      annual_fee: String(c.annual_fee),
      include_gst_on_fee: c.include_gst_on_fee,
      annual_waiver_target: c.annual_waiver_target !== null ? String(c.annual_waiver_target) : "",
      primary_reward_name: c.primary_reward_name,
      primary_point_value_inr: String(c.primary_point_value_inr),
      secondary_reward_name: c.secondary_reward_name ?? "",
      secondary_point_value_inr: c.secondary_point_value_inr !== null ? String(c.secondary_point_value_inr) : "",
      card_color: c.card_color ?? "emerald",
      notes: c.notes ?? "",
    });
    setEditCardOpen(true);
  };

  const handleSaveCard = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErrorMsg(null);
    try {
      await updateCreditCard(cardId, {
        holder_id: cardForm.holder_id ? Number(cardForm.holder_id) : null,
        name: cardForm.name.trim(),
        issuer_bank: cardForm.issuer_bank.trim(),
        network: cardForm.network,
        last_4_digits: cardForm.last_4_digits.trim(),
        issuance_or_renewal_date: cardForm.issuance_or_renewal_date,
        statement_day: cardForm.statement_day ? Number(cardForm.statement_day) : null,
        due_day: cardForm.due_day ? Number(cardForm.due_day) : null,
        is_ltf: cardForm.is_ltf,
        annual_fee: cardForm.is_ltf ? 0 : Number(cardForm.annual_fee || 0),
        include_gst_on_fee: cardForm.include_gst_on_fee,
        annual_waiver_target:
          cardForm.is_ltf || !cardForm.annual_waiver_target ? null : Number(cardForm.annual_waiver_target),
        primary_reward_name: cardForm.primary_reward_name.trim() || "Reward Points",
        primary_point_value_inr: Number(cardForm.primary_point_value_inr || 0),
        secondary_reward_name: cardForm.secondary_reward_name.trim() || null,
        secondary_point_value_inr: cardForm.secondary_point_value_inr
          ? Number(cardForm.secondary_point_value_inr)
          : null,
        card_color: cardForm.card_color,
        notes: cardForm.notes.trim() || null,
      });
      setEditCardOpen(false);
      await load();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to update credit card");
    } finally {
      setSaving(false);
    }
  };

  const handleToggleStatus = async () => {
    if (!detail) return;
    if (detail.card.status === "ACTIVE") {
      setCloseForm({ closed_date: getTodayIST(), closed_reason: detail.card.closed_reason ?? "" });
      setCloseModalOpen(true);
    } else {
      await updateCreditCard(cardId, { status: "ACTIVE", closed_reason: null });
      await load();
    }
  };

  const handleCsvFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const json = await uploadCreditCardCsv(cardId, file, true);
      setCsvPreview({ file, parsed_count: json.parsed_count, errors: json.errors ?? [] });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to parse CSV");
    } finally {
      e.target.value = "";
    }
  };

  const commitCsvImport = async () => {
    if (!csvPreview) return;
    try {
      await uploadCreditCardCsv(cardId, csvPreview.file, false);
      setCsvPreview(null);
      await load();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to import CSV");
    }
  };

  const rawGroups = detail?.grouped?.[groupMode] ?? [];
  const query = ledgerSearch.trim().toLowerCase();
  const groups = React.useMemo(() => {
    if (!query) return rawGroups;
    return rawGroups
      .map((g) => ({
        ...g,
        logs: g.logs.filter(
          (l) =>
            l.year_month.toLowerCase().includes(query) ||
            formatYearMonthIN(l.year_month).toLowerCase().includes(query) ||
            (l.notes ?? "").toLowerCase().includes(query),
        ),
      }))
      .filter((g) => g.logs.length > 0);
  }, [rawGroups, query]);

  const card = detail?.card;
  const pacing = detail?.pacing;
  const duplicateConflict = editingLogId === null && existingForSelectedMonth !== undefined;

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
          <Button size="sm" variant="outline" onClick={openEditCard}>
            <Pencil className="h-3.5 w-3.5" />
            Edit Card
          </Button>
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
          <Button
            size="sm"
            variant="outline"
            className="text-rose-500 border-rose-500/30 hover:bg-rose-500/10"
            onClick={() => card && setConfirmDelete({ kind: "card", label: `${card.name} (•••• ${card.last_4_digits})` })}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {errorMsg && (
        <Card className="border-rose-500/40 bg-rose-500/10">
          <CardContent className="py-2.5 text-xs text-rose-400 flex items-center justify-between">
            <span>{errorMsg}</span>
            <Button size="icon" variant="ghost" onClick={() => setErrorMsg(null)}>
              <X className="h-3.5 w-3.5" />
            </Button>
          </CardContent>
        </Card>
      )}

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
        <div className="grid grid-cols-2 gap-2.5 sm:gap-4 lg:grid-cols-4">
          <Card>
            <CardHeader className="pb-1">
              <CardDescription>All-Time Spend</CardDescription>
              <CardTitle className={cn("font-mono-num text-2xl", blur)}>
                {formatINR(detail.grand_total.spend)}
              </CardTitle>
            </CardHeader>
            <CardContent className={cn("text-xs text-[var(--muted-foreground)]", blur)}>
              Active Cycle ({formatYearMonthIN(pacing?.cycle_start_ym)} → {formatYearMonthIN(pacing?.cycle_end_ym)}):{" "}
              {formatINR(pacing?.current_cycle_spend ?? 0)}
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
              <CardTitle
                className={cn(
                  "font-mono-num text-lg",
                  pacing && pacing.status_badge !== "CLOSED" && pacing.status_badge !== "LTF" && pacing.remaining_waiver_spend > 0
                    ? blur
                    : "",
                )}
              >
                {pacing?.status_badge === "CLOSED"
                  ? "Closed"
                  : pacing?.status_badge === "LTF"
                    ? "Lifetime Free"
                    : pacing?.remaining_waiver_spend === 0
                      ? "Waiver Achieved"
                      : `${formatINR(pacing?.required_monthly_spend ?? 0)} / mo`}
              </CardTitle>
            </CardHeader>
            <CardContent className={cn("text-xs text-[var(--muted-foreground)]", blur)}>
              {pacing?.status_badge === "CLOSED"
                ? card?.closed_reason || (card?.closed_date ? `Closed ${formatDateIN(card.closed_date)}` : "Card closed")
                : pacing?.status_badge === "LTF"
                  ? "Zero annual renewal fee"
                  : pacing && pacing.remaining_waiver_spend > 0
                    ? `${formatINR(pacing.remaining_waiver_spend)} left over ${pacing.months_remaining} mo to waive ${formatINR(pacing.effective_annual_fee_inr)}`
                    : `Fee ${formatINR(pacing?.effective_annual_fee_inr ?? 0)} waived`}
            </CardContent>
          </Card>
        </div>
      )}

      {card?.notes && (
        <Card className="border-[var(--border)] bg-[var(--muted)]/20">
          <CardContent className="py-2.5 text-xs flex items-center justify-between gap-2">
            <div>
              <span className="font-semibold text-[var(--foreground)] mr-2">Card Notes / Caps:</span>
              <span className="text-[var(--muted-foreground)]">{card.notes}</span>
            </div>
            <Button size="sm" variant="ghost" className="h-7 px-2" onClick={openEditCard}>
              <Pencil className="h-3 w-3" />
            </Button>
          </CardContent>
        </Card>
      )}

      <Card className={editingLogId !== null ? "border-emerald-500/50 bg-emerald-500/5" : undefined}>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle>
              {editingLogId !== null ? `Edit Entry — ${formatYearMonthIN(logForm.year_month)}` : "Add Monthly Entry"}
            </CardTitle>
            <CardDescription>
              Strictly 1 entry per month per card. Click the edit button on any row below to update it.
            </CardDescription>
          </div>
          {editingLogId !== null && (
            <Button size="sm" variant="outline" onClick={resetLogForm}>
              <X className="h-3.5 w-3.5" />
              Cancel Edit
            </Button>
          )}
        </CardHeader>
        <CardContent className="space-y-3">
          {duplicateConflict && existingForSelectedMonth && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
              <span>
                An entry for <strong>{formatYearMonthIN(logForm.year_month)}</strong> already exists (Spend{" "}
                {formatINR(existingForSelectedMonth.total_debits)}). Only 1 entry per month is allowed.
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => loadLogIntoForm(existingForSelectedMonth)}
              >
                <Pencil className="h-3 w-3" />
                Load Existing to Edit
              </Button>
            </div>
          )}

          <form onSubmit={handleSaveLog} className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5 text-xs">
            <div className="space-y-1">
              <span className="text-[var(--muted-foreground)] block">Month &amp; Year *</span>
              <MonthYearPicker
                value={logForm.year_month}
                onChange={(ym) => setLogForm({ ...logForm, year_month: ym })}
              />
            </div>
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
              <span className="text-[var(--muted-foreground)]">Friend Points</span>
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
              <span className="text-[var(--muted-foreground)]">Friend Cashback (₹)</span>
              <input
                type="number"
                step="any"
                placeholder="0"
                value={logForm.cashback_given_to_friends_inr}
                onChange={(e) => setLogForm({ ...logForm, cashback_given_to_friends_inr: e.target.value })}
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
            <label className="space-y-1">
              <span className="text-[var(--muted-foreground)]">Notes (Optional)</span>
              <input
                placeholder="e.g. Fee waiver / gift card"
                value={logForm.notes}
                onChange={(e) => setLogForm({ ...logForm, notes: e.target.value })}
                className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
              />
            </label>
            <div className="flex items-end">
              <Button
                type="submit"
                size="sm"
                className="w-full"
                disabled={saving || duplicateConflict}
              >
                {editingLogId !== null ? <Pencil className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
                {saving ? "Saving..." : editingLogId !== null ? "Update Entry" : "Add Entry"}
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
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="h-3.5 w-3.5 absolute left-2 top-2 text-[var(--muted-foreground)]" />
              <input
                placeholder="Filter month or note..."
                value={ledgerSearch}
                onChange={(e) => setLedgerSearch(e.target.value)}
                className="h-7 w-44 rounded border border-[var(--border)] bg-[var(--background)] pl-7 pr-2 text-xs"
              />
            </div>
            <div className="flex flex-wrap gap-1">
              {([
                ["membership_year", "Membership Year"],
                ["fy", "Indian FY"],
                ["calendar_year", "Calendar Year"],
              ] as const).map(([k, lbl]) => (
                <Button
                  key={k}
                  size="sm"
                  variant={groupMode === k ? "default" : "outline"}
                  className="h-7 px-2.5 text-xs"
                  onClick={() => updatePrefs({ cc_group_mode: k })}
                >
                  {lbl}
                </Button>
              ))}
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {groups.length === 0 ? (
            <p className="text-xs text-[var(--muted-foreground)] py-4 text-center">No monthly logs found.</p>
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
                      <span>{formatCycleLabel(grp.label, groupMode)} ({grp.logs.length} mo)</span>
                      {grp.is_current && <Badge variant="emerald">Current Cycle</Badge>}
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
                            <th className="px-3 py-1.5 text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border)]">
                          {grp.logs.map((lg) => (
                            <tr
                              key={lg.id}
                              className={cn(
                                "hover:bg-[var(--muted)]/20",
                                editingLogId === lg.id && "bg-emerald-500/10",
                              )}
                            >
                              <td className="px-3 py-1.5 font-mono-num font-medium">
                                <div>{formatYearMonthIN(lg.year_month)}</div>
                                {lg.notes && (
                                  <div className="text-[10px] font-sans font-normal text-[var(--muted-foreground)] max-w-[220px] truncate" title={lg.notes}>
                                    {lg.notes}
                                  </div>
                                )}
                              </td>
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
                              <td className="px-3 py-1.5 text-right whitespace-nowrap">
                                <Button
                                  size="icon"
                                  variant="ghost"
                                  title="Edit Entry"
                                  onClick={() => loadLogIntoForm(lg)}
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </Button>
                                <Button
                                  size="icon"
                                  variant="ghost"
                                  title="Delete Entry"
                                  onClick={() =>
                                    setConfirmDelete({
                                      kind: "log",
                                      id: lg.id,
                                      label: formatYearMonthIN(lg.year_month),
                                    })
                                  }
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
          <CardHeader className="flex flex-row items-center justify-between">
            <div>
              <CardTitle>Point Value Devaluation History</CardTitle>
              <CardDescription>Preserves older months when a card devalues its point value</CardDescription>
            </div>
            {editingPvId !== null && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setEditingPvId(null);
                  setPvForm({ currency_slot: "PRIMARY", value_inr: "", effective_from_month: getCurrentYearMonthIST() });
                }}
              >
                Cancel
              </Button>
            )}
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!pvForm.value_inr) return;
                setErrorMsg(null);
                try {
                  const body = {
                    currency_slot: pvForm.currency_slot,
                    value_inr: Number(pvForm.value_inr),
                    effective_from_month: pvForm.effective_from_month,
                  };
                  if (editingPvId !== null) {
                    await updateCreditCardPointValue(cardId, editingPvId, body);
                  } else {
                    await upsertCreditCardPointValue(cardId, body);
                  }
                  setEditingPvId(null);
                  setPvForm({ currency_slot: "PRIMARY", value_inr: "", effective_from_month: getCurrentYearMonthIST() });
                  await load();
                } catch (err) {
                  setErrorMsg(err instanceof Error ? err.message : "Failed to save point value rule");
                }
              }}
              className="flex flex-wrap items-center gap-2"
            >
              <select
                value={pvForm.currency_slot}
                onChange={(e) => setPvForm({ ...pvForm, currency_slot: e.target.value })}
                className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2"
              >
                <option value="PRIMARY">Primary</option>
                <option value="SECONDARY">Secondary</option>
              </select>
              <MonthYearPicker
                value={pvForm.effective_from_month}
                onChange={(ym) => setPvForm({ ...pvForm, effective_from_month: ym })}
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
              <Button type="submit" size="sm">{editingPvId !== null ? "Update Rule" : "Add Rule"}</Button>
            </form>
            {(detail?.point_value_history ?? []).map((pv) => (
              <div key={pv.id} className="flex items-center justify-between rounded border border-[var(--border)] px-3 py-1.5">
                <span>
                  <Badge variant="outline" className="mr-2">{pv.currency_slot}</Badge>
                  <span className="font-mono-num">From {formatYearMonthIN(pv.effective_from_month)}</span> &rarr; <strong>₹{pv.value_inr}</strong>
                </span>
                <div className="flex items-center gap-1">
                  <Button
                    size="icon"
                    variant="ghost"
                    onClick={() => {
                      setEditingPvId(pv.id);
                      setPvForm({
                        currency_slot: pv.currency_slot,
                        value_inr: String(pv.value_inr),
                        effective_from_month: pv.effective_from_month,
                      });
                    }}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    onClick={() =>
                      setConfirmDelete({
                        kind: "pv",
                        id: pv.id,
                        label: `${pv.currency_slot} from ${formatYearMonthIN(pv.effective_from_month)}`,
                      })
                    }
                  >
                    <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                  </Button>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <div>
              <CardTitle>Spend Milestones</CardTitle>
              <CardDescription>Track bonus vouchers or milestone rewards per cycle/quarter</CardDescription>
            </div>
            {editingMsId !== null && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setEditingMsId(null);
                  setMsForm({ label: "", target_spend: "", period_type: "MEMBERSHIP_YEAR", reward_description: "" });
                }}
              >
                Cancel
              </Button>
            )}
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!msForm.label || !msForm.target_spend) return;
                const body = {
                  label: msForm.label.trim(),
                  target_spend: Number(msForm.target_spend),
                  period_type: msForm.period_type,
                  reward_description: msForm.reward_description.trim() || null,
                };
                if (editingMsId !== null) {
                  await updateCreditCardMilestone(cardId, editingMsId, body);
                } else {
                  await createCreditCardMilestone(cardId, body);
                }
                setEditingMsId(null);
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
                <Button type="submit" size="sm">{editingMsId !== null ? "Update" : "Add"}</Button>
              </div>
            </form>
            {(detail?.milestones ?? []).map((ms) => (
              <div key={ms.id} className="rounded border border-[var(--border)] p-2.5 space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-medium">{ms.label}</span>
                  <div className="flex items-center gap-1">
                    <Badge variant={ms.achieved ? "emerald" : "outline"}>{ms.progress_pct}%</Badge>
                    <Button
                      size="icon"
                      variant="ghost"
                      onClick={() => {
                        setEditingMsId(ms.id);
                        setMsForm({
                          label: ms.label,
                          target_spend: String(ms.target_spend),
                          period_type: ms.period_type,
                          reward_description: ms.reward_description ?? "",
                        });
                      }}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      onClick={() => setConfirmDelete({ kind: "ms", id: ms.id, label: ms.label })}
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

      {editCardOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 overflow-y-auto">
          <div className="w-full max-w-2xl rounded-xl border border-[var(--border)] bg-[var(--card)] p-5 shadow-xl space-y-4 my-auto">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">Edit Credit Card</h2>
              <Button size="icon" variant="ghost" onClick={() => setEditCardOpen(false)}>
                <X className="h-4 w-4" />
              </Button>
            </div>
            <form onSubmit={handleSaveCard} className="grid gap-3 sm:grid-cols-2 text-xs">
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Card Name *</span>
                <input
                  required
                  value={cardForm.name}
                  onChange={(e) => setCardForm({ ...cardForm, name: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Issuer Bank *</span>
                <input
                  required
                  value={cardForm.issuer_bank}
                  onChange={(e) => setCardForm({ ...cardForm, issuer_bank: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Last 4 Digits *</span>
                <input
                  required
                  maxLength={4}
                  pattern="\d{4}"
                  value={cardForm.last_4_digits}
                  onChange={(e) => setCardForm({ ...cardForm, last_4_digits: e.target.value.replace(/\D/g, "").slice(0, 4) })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Network</span>
                <select
                  value={cardForm.network}
                  onChange={(e) => setCardForm({ ...cardForm, network: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
                >
                  {["VISA", "MASTERCARD", "RUPAY", "AMEX", "DINERS", "OTHER"].map((n) => (
                    <option key={n} value={n}>{n}</option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Issuance / Renewal Date *</span>
                <input
                  type="date"
                  required
                  value={cardForm.issuance_or_renewal_date}
                  onChange={(e) => setCardForm({ ...cardForm, issuance_or_renewal_date: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Holder</span>
                <select
                  value={cardForm.holder_id}
                  onChange={(e) => setCardForm({ ...cardForm, holder_id: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
                >
                  <option value="">Unassigned</option>
                  {(detail?.holders ?? []).map((h) => (
                    <option key={h.id} value={h.id}>{h.name}</option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Statement Day (1-31)</span>
                <input
                  type="number"
                  min={1}
                  max={31}
                  value={cardForm.statement_day}
                  onChange={(e) => setCardForm({ ...cardForm, statement_day: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Due Day (1-31)</span>
                <input
                  type="number"
                  min={1}
                  max={31}
                  value={cardForm.due_day}
                  onChange={(e) => setCardForm({ ...cardForm, due_day: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                />
              </label>
              <div className="sm:col-span-2 flex flex-wrap items-center gap-6 pt-1">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={cardForm.is_ltf}
                    onChange={(e) => setCardForm({ ...cardForm, is_ltf: e.target.checked })}
                  />
                  <span>Lifetime Free (LTF)</span>
                </label>
                {!cardForm.is_ltf && (
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={cardForm.include_gst_on_fee}
                      onChange={(e) => setCardForm({ ...cardForm, include_gst_on_fee: e.target.checked })}
                    />
                    <span>Include 18% GST on Annual Fee</span>
                  </label>
                )}
              </div>
              {!cardForm.is_ltf && (
                <>
                  <label className="space-y-1">
                    <span className="text-[var(--muted-foreground)]">Annual Fee (₹)</span>
                    <input
                      type="number"
                      step="any"
                      value={cardForm.annual_fee}
                      onChange={(e) => setCardForm({ ...cardForm, annual_fee: e.target.value })}
                      className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[var(--muted-foreground)]">Annual Waiver Target (₹)</span>
                    <input
                      type="number"
                      step="any"
                      value={cardForm.annual_waiver_target}
                      onChange={(e) => setCardForm({ ...cardForm, annual_waiver_target: e.target.value })}
                      className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                    />
                  </label>
                </>
              )}
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Primary Reward Name</span>
                <input
                  value={cardForm.primary_reward_name}
                  onChange={(e) => setCardForm({ ...cardForm, primary_reward_name: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Primary Point Value (₹)</span>
                <input
                  type="number"
                  step="any"
                  required
                  value={cardForm.primary_point_value_inr}
                  onChange={(e) => setCardForm({ ...cardForm, primary_point_value_inr: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Secondary Reward</span>
                <input
                  value={cardForm.secondary_reward_name}
                  onChange={(e) => setCardForm({ ...cardForm, secondary_reward_name: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Secondary Coin Value (₹)</span>
                <input
                  type="number"
                  step="any"
                  value={cardForm.secondary_point_value_inr}
                  onChange={(e) => setCardForm({ ...cardForm, secondary_point_value_inr: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Theme Accent</span>
                <select
                  value={cardForm.card_color}
                  onChange={(e) => setCardForm({ ...cardForm, card_color: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
                >
                  <option value="emerald">Emerald</option>
                  <option value="amber">Gold / Amber</option>
                  <option value="blue">Sapphire Blue</option>
                  <option value="violet">Violet</option>
                  <option value="rose">Ruby</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Notes / Caps / Exclusions</span>
                <input
                  value={cardForm.notes}
                  onChange={(e) => setCardForm({ ...cardForm, notes: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5"
                />
              </label>
              <div className="sm:col-span-2 flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setEditCardOpen(false)}>Cancel</Button>
                <Button type="submit" size="sm" disabled={saving}>{saving ? "Saving..." : "Save Changes"}</Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {closeModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-xl border border-[var(--border)] bg-[var(--card)] p-5 shadow-xl space-y-4 text-xs">
            <h2 className="text-base font-semibold">Mark Card as Closed</h2>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await updateCreditCard(cardId, {
                  status: "CLOSED",
                  closed_date: closeForm.closed_date || getTodayIST(),
                  closed_reason: closeForm.closed_reason.trim() || null,
                });
                setCloseModalOpen(false);
                await load();
              }}
              className="space-y-3"
            >
              <label className="block space-y-1">
                <span className="text-[var(--muted-foreground)]">Closed Date</span>
                <input
                  type="date"
                  required
                  value={closeForm.closed_date}
                  onChange={(e) => setCloseForm({ ...closeForm, closed_date: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[var(--muted-foreground)]">Reason (Optional)</span>
                <input
                  placeholder="e.g. Upgraded / Fee not waived"
                  value={closeForm.closed_reason}
                  onChange={(e) => setCloseForm({ ...closeForm, closed_reason: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5"
                />
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setCloseModalOpen(false)}>Cancel</Button>
                <Button type="submit" size="sm">Confirm Close</Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {confirmDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-xl border border-[var(--border)] bg-[var(--card)] p-5 shadow-xl space-y-4 text-xs">
            <h2 className="text-base font-semibold">Confirm Delete</h2>
            <p className="text-[var(--muted-foreground)]">
              Are you sure you want to permanently delete <strong>{confirmDelete.label}</strong>?
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => setConfirmDelete(null)}>Cancel</Button>
              <Button
                size="sm"
                className="bg-rose-600 hover:bg-rose-700 text-white"
                onClick={async () => {
                  if (confirmDelete.kind === "card") {
                    await deleteCreditCard(cardId);
                    router.push("/credit-cards");
                    return;
                  }
                  if (confirmDelete.kind === "log") {
                    await deleteCreditCardLog(cardId, confirmDelete.id);
                    if (editingLogId === confirmDelete.id) resetLogForm();
                  } else if (confirmDelete.kind === "pv") {
                    await deleteCreditCardPointValue(cardId, confirmDelete.id);
                  } else if (confirmDelete.kind === "ms") {
                    await deleteCreditCardMilestone(cardId, confirmDelete.id);
                  }
                  setConfirmDelete(null);
                  await load();
                }}
              >
                Delete
              </Button>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
