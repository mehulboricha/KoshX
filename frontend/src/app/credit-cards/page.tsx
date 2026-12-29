"use client";

import * as React from "react";
import Link from "next/link";
import { Calendar, CreditCard, Download, LayoutGrid, List, Pencil, Plus, Sparkles, Trash2, X } from "lucide-react";
import { EChartBox } from "@/components/charts/echart-box";
import { useGlobalFilters } from "@/components/filter-context";
import { AppShell } from "@/components/layout/app-shell";
import { useAppTheme } from "@/components/theme-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { MonthYearPicker } from "@/components/ui/month-year-picker";
import {
  batchUpsertCreditCardLogs,
  createCreditCard,
  deleteCreditCard,
  fetchCreditCardLogsByMonth,
  fetchCreditCardsSummary,
  onSwrUpdated,
  updateCreditCard,
  type CreditCardItem,
  type CreditCardsSummaryResponse,
} from "@/lib/api";
import { formatDateIN, formatINR, formatINRCompact, getCurrentYearMonthIST, getTodayIST } from "@/lib/format";
import { useUserPreferences } from "@/lib/user-prefs";
import { cn } from "@/lib/utils";

const CARD_COLORS: Record<string, string> = {
  emerald: "from-emerald-600/25 via-emerald-900/15 to-[var(--card)] border-emerald-500/30",
  amber: "from-amber-600/25 via-amber-900/15 to-[var(--card)] border-amber-500/30",
  blue: "from-sky-600/25 via-sky-900/15 to-[var(--card)] border-sky-500/30",
  violet: "from-violet-600/25 via-violet-900/15 to-[var(--card)] border-violet-500/30",
  rose: "from-rose-600/25 via-rose-900/15 to-[var(--card)] border-rose-500/30",
};

function PacingBadge({ pacing }: { pacing: CreditCardItem["pacing"] }) {
  if (pacing.status_badge === "LTF") return <Badge variant="emerald">LTF (Free)</Badge>;
  if (pacing.status_badge === "CLOSED") return <Badge variant="outline">Closed</Badge>;
  if (pacing.status_badge === "WAIVER_HIT") return <Badge variant="emerald">Waiver Hit</Badge>;
  if (pacing.status_badge === "ON_TRACK") return <Badge variant="emerald">On Track</Badge>;
  return <Badge variant="amber">Action Needed</Badge>;
}

const EMPTY_CARD_FORM = {
  holder_id: "",
  name: "",
  issuer_bank: "",
  network: "VISA",
  last_4_digits: "",
  issuance_or_renewal_date: getTodayIST(),
  statement_day: "",
  due_day: "",
  is_ltf: false,
  annual_fee: "500",
  include_gst_on_fee: true,
  annual_waiver_target: "100000",
  primary_reward_name: "Reward Points",
  primary_point_value_inr: "0.25",
  secondary_reward_name: "",
  secondary_point_value_inr: "",
  card_color: "emerald",
  notes: "",
  status: "ACTIVE" as "ACTIVE" | "CLOSED",
  closed_date: "",
  closed_reason: "",
};

type QuickRow = {
  existing: boolean;
  total_debits: string;
  reward_points_earned: string;
  secondary_coins_earned: string;
  cashback_earned_inr: string;
  reward_points_given_to_friends: string;
  annual_fee_charged_inr: string;
};

export default function CreditCardsPage() {
  const { selectedHolderId } = useGlobalFilters();
  const { privacyMode } = useAppTheme();
  const blur = privacyMode ? "privacy-blur" : "";

  const { prefs, updatePrefs } = useUserPreferences();
  const [statusTab, setStatusTab] = React.useState<"ACTIVE" | "CLOSED">("ACTIVE");
  const includeClosedTotals = prefs.cc_include_closed ?? true;
  const viewMode = prefs.cc_view_mode ?? "cards";
  const [data, setData] = React.useState<CreditCardsSummaryResponse | null>(null);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  const [cardModalOpen, setCardModalOpen] = React.useState(false);
  const [editingCardId, setEditingCardId] = React.useState<number | null>(null);
  const [cardForm, setCardForm] = React.useState({ ...EMPTY_CARD_FORM });
  const [deleteTarget, setDeleteTarget] = React.useState<CreditCardItem | null>(null);

  const [quickOpen, setQuickOpen] = React.useState(false);
  const [quickCards, setQuickCards] = React.useState<CreditCardItem[]>([]);
  const [quickYm, setQuickYm] = React.useState(() => getCurrentYearMonthIST());
  const [quickRows, setQuickRows] = React.useState<Record<number, QuickRow>>({});
  const [saving, setSaving] = React.useState(false);

  const load = React.useCallback(async () => {
    try {
      const res = await fetchCreditCardsSummary({
        status: statusTab,
        holderId: selectedHolderId,
        includeClosedInTotals: includeClosedTotals,
      });
      setData(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to load credit cards");
    }
  }, [statusTab, selectedHolderId, includeClosedTotals]);

  React.useEffect(() => {
    load();
  }, [load]);

  React.useEffect(() => onSwrUpdated(["/credit-cards"], () => void load()), [load]);

  React.useEffect(() => {
    if (!cardModalOpen && !deleteTarget && !quickOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (deleteTarget) setDeleteTarget(null);
      else if (cardModalOpen) setCardModalOpen(false);
      else if (quickOpen) setQuickOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cardModalOpen, deleteTarget, quickOpen]);

  const populateQuickMonth = React.useCallback(
    async (ym: string, activeCards: CreditCardItem[]) => {
      try {
        const res = await fetchCreditCardLogsByMonth(ym);
        const existingMap = res.logs ?? {};
        const next: Record<number, QuickRow> = {};
        for (const c of activeCards) {
          const ex = existingMap[String(c.id)];
          if (ex) {
            next[c.id] = {
              existing: true,
              total_debits: String(ex.total_debits),
              reward_points_earned: String(ex.reward_points_earned),
              secondary_coins_earned: String(ex.secondary_coins_earned),
              cashback_earned_inr: String(ex.cashback_earned_inr),
              reward_points_given_to_friends: String(ex.reward_points_given_to_friends),
              annual_fee_charged_inr: String(ex.annual_fee_charged_inr),
            };
          } else {
            next[c.id] = {
              existing: false,
              total_debits: "",
              reward_points_earned: "",
              secondary_coins_earned: "",
              cashback_earned_inr: "",
              reward_points_given_to_friends: "",
              annual_fee_charged_inr: "",
            };
          }
        }
        setQuickRows(next);
      } catch {
        // fallback blank
      }
    },
    [],
  );

  const openQuickMatrix = async () => {
    const res = await fetchCreditCardsSummary({ status: "ACTIVE", holderId: selectedHolderId });
    setQuickCards(res.cards);
    const ym = getCurrentYearMonthIST();
    setQuickYm(ym);
    await populateQuickMonth(ym, res.cards);
    setQuickOpen(true);
  };

  const handleQuickMonthChange = async (nextYm: string) => {
    setQuickYm(nextYm);
    await populateQuickMonth(nextYm, quickCards);
  };

  const openAddCard = () => {
    setEditingCardId(null);
    setCardForm({
      ...EMPTY_CARD_FORM,
      holder_id: selectedHolderId ? String(selectedHolderId) : "",
      issuance_or_renewal_date: getTodayIST(),
    });
    setCardModalOpen(true);
  };

  const openEditCard = (c: CreditCardItem, e?: React.MouseEvent) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    setEditingCardId(c.id);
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
      status: c.status,
      closed_date: c.closed_date ?? "",
      closed_reason: c.closed_reason ?? "",
    });
    setCardModalOpen(true);
  };

  const handleSaveCard = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErrorMsg(null);
    try {
      const payload: Record<string, unknown> = {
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
      };
      if (editingCardId !== null) {
        payload.status = cardForm.status;
        if (cardForm.status === "CLOSED") {
          payload.closed_date = cardForm.closed_date || getTodayIST();
          payload.closed_reason = cardForm.closed_reason.trim() || null;
        } else {
          payload.closed_date = null;
          payload.closed_reason = null;
        }
        await updateCreditCard(editingCardId, payload);
      } else {
        await createCreditCard(payload);
      }
      setCardModalOpen(false);
      await load();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to save credit card");
    } finally {
      setSaving(false);
    }
  };

  const handleBatchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErrorMsg(null);
    try {
      const entries = Object.entries(quickRows)
        .filter(([, r]) =>
          [
            r.total_debits,
            r.reward_points_earned,
            r.secondary_coins_earned,
            r.cashback_earned_inr,
            r.reward_points_given_to_friends,
            r.annual_fee_charged_inr,
          ].some((v) => v.trim() !== ""),
        )
        .map(([cid, r]) => ({
          card_id: Number(cid),
          total_debits: Number(r.total_debits || 0),
          reward_points_earned: Number(r.reward_points_earned || 0),
          secondary_coins_earned: Number(r.secondary_coins_earned || 0),
          cashback_earned_inr: Number(r.cashback_earned_inr || 0),
          reward_points_given_to_friends: Number(r.reward_points_given_to_friends || 0),
          annual_fee_charged_inr: Number(r.annual_fee_charged_inr || 0),
        }));
      if (entries.length > 0) {
        await batchUpsertCreditCardLogs({ year_month: quickYm, entries });
      }
      setQuickOpen(false);
      await load();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to save monthly matrix");
    } finally {
      setSaving(false);
    }
  };

  const trendOption = React.useMemo(() => {
    const pts = data?.monthly_trend ?? [];
    return {
      tooltip: {
        trigger: "axis" as const,
        formatter: (params: unknown) => {
          const arr = Array.isArray(params) ? params : [];
          if (!arr.length) return "";
          const idx = (arr[0] as { dataIndex?: number }).dataIndex ?? 0;
          const p = pts[idx];
          if (!p) return "";
          const fmt = (n: number) => (privacyMode ? "•••••" : formatINR(n));
          return [
            `<div style="font-weight:600;margin-bottom:4px">${p.year_month}</div>`,
            `<div>Spend: <b>${fmt(p.spend)}</b></div>`,
            `<div style="color:#10b981">Net Reward: <b>${fmt(p.net_reward_inr)}</b></div>`,
            `<div style="color:#f59e0b">Net ARR: <b>${p.net_arr_pct.toFixed(2)}%</b></div>`,
          ].join("");
        },
      },
      legend: { top: 0, textStyle: { fontSize: 11 } },
      grid: { left: 52, right: 48, top: 34, bottom: 26 },
      xAxis: { type: "category" as const, data: pts.map((p) => p.year_month), axisLabel: { fontSize: 10 } },
      yAxis: [
        {
          type: "value" as const,
          axisLabel: { fontSize: 10, formatter: (v: number) => (privacyMode ? "•••" : formatINRCompact(v)) },
        },
        {
          type: "value" as const,
          axisLabel: { fontSize: 10, formatter: (v: number) => `${v}%` },
        },
      ],
      series: [
        {
          name: "Monthly Spend",
          type: "bar" as const,
          data: pts.map((p) => p.spend),
          itemStyle: { color: "#3b82f6", borderRadius: [4, 4, 0, 0] },
        },
        {
          name: "Net ARR %",
          type: "line" as const,
          yAxisIndex: 1,
          smooth: true,
          data: pts.map((p) => p.net_arr_pct),
          itemStyle: { color: "#10b981" },
        },
      ],
    };
  }, [data?.monthly_trend, privacyMode]);

  const leaderboardOption = React.useMemo(() => {
    const sorted = [...(data?.cards ?? [])]
      .filter((c) => c.all_time_spend > 0)
      .sort((a, b) => a.all_time_arr_pct - b.all_time_arr_pct);
    return {
      tooltip: {
        trigger: "axis" as const,
        axisPointer: { type: "shadow" as const },
        formatter: (params: unknown) => {
          const arr = Array.isArray(params) ? params : [];
          if (!arr.length) return "";
          const idx = (arr[0] as { dataIndex?: number }).dataIndex ?? 0;
          const c = sorted[idx];
          if (!c) return "";
          const fmt = (n: number) => (privacyMode ? "•••••" : formatINR(n));
          return [
            `<div style="font-weight:600;margin-bottom:4px">${c.name} (•••• ${c.last_4_digits})</div>`,
            `<div>Net ARR: <b style="color:#10b981">${c.all_time_arr_pct.toFixed(2)}%</b></div>`,
            `<div>Spend: <b>${fmt(c.all_time_spend)}</b></div>`,
            `<div>Net Reward: <b>${fmt(c.all_time_net_reward_inr)}</b></div>`,
          ].join("");
        },
      },
      grid: { left: 130, right: 32, top: 14, bottom: 24 },
      xAxis: {
        type: "value" as const,
        axisLabel: { fontSize: 10, formatter: (v: number) => `${v}%` },
      },
      yAxis: {
        type: "category" as const,
        data: sorted.map((c) => `${c.name} (${c.last_4_digits})`),
        axisLabel: { fontSize: 10 },
      },
      series: [
        {
          name: "Net ARR %",
          type: "bar" as const,
          data: sorted.map((c) => c.all_time_arr_pct),
          itemStyle: { color: "#10b981", borderRadius: [0, 4, 4, 0] },
        },
      ],
    };
  }, [data?.cards, privacyMode]);

  const kpis = data?.kpis;
  const cards = data?.cards ?? [];

  const upcomingWaiverAlerts = React.useMemo(() => {
    const todayMs = Date.parse(getTodayIST());
    return cards.filter((c) => {
      if (c.status !== "ACTIVE" || c.is_ltf || c.pacing.remaining_waiver_spend <= 0) return false;
      const endMs = Date.parse(c.pacing.cycle_end);
      if (!Number.isFinite(endMs)) return false;
      const daysLeft = Math.ceil((endMs - todayMs) / 86_400_000);
      return daysLeft >= 0 && daysLeft <= 45;
    });
  }, [cards]);

  return (
    <AppShell onDataMutated={load}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-lg font-semibold">Credit Cards &amp; Reward Tracker</h1>
            <Badge variant="outline">Isolated Tracker</Badge>
          </div>
          <p className="text-xs text-[var(--muted-foreground)]">
            Track monthly spends, points/coins/cashback, friend deductions, fee waivers &amp; net ARR (excluded from Net Worth &amp; Tax)
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a href={`/api/credit-cards/export-summary-csv?status=${statusTab}${selectedHolderId ? `&holder_id=${selectedHolderId}` : ""}`}>
            <Button size="sm" variant="outline">
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </Button>
          </a>
          <Button size="sm" variant="outline" onClick={openQuickMatrix}>
            <Sparkles className="h-3.5 w-3.5 text-emerald-500" />
            Quick Log Month
          </Button>
          <Button size="sm" onClick={openAddCard}>
            <Plus className="h-3.5 w-3.5" />
            Add Card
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

      {upcomingWaiverAlerts.length > 0 && (
        <Card className="border-amber-500/40 bg-amber-500/10">
          <CardContent className="py-2.5 text-xs space-y-1">
            <div className="font-semibold text-amber-400">
              Upcoming Renewal &amp; Fee Waiver Alerts (next 45 days)
            </div>
            <div className="flex flex-wrap gap-3 text-[var(--foreground)]">
              {upcomingWaiverAlerts.map((c) => (
                <Link
                  key={c.id}
                  href={`/credit-cards/${c.id}`}
                  className="rounded border border-amber-500/30 bg-[var(--background)]/60 px-2.5 py-1 hover:border-amber-400"
                >
                  <strong>{c.name}</strong> (renews {formatDateIN(c.pacing.cycle_end)}):{" "}
                  <span className={cn("font-mono-num text-amber-400", blur)}>
                    {formatINR(c.pacing.remaining_waiver_spend)} left
                  </span>{" "}
                  <span className={blur}>({formatINR(c.pacing.required_monthly_spend)}/mo)</span>
                </Link>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      <div className="grid grid-cols-2 gap-2.5 sm:gap-4 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Total Card Spend (All-Time / FY)</CardDescription>
            <CardTitle className={cn("font-mono-num text-2xl", blur)}>
              {formatINR(kpis?.total_spend_all_time ?? 0)}
            </CardTitle>
          </CardHeader>
          <CardContent className={cn("text-xs text-[var(--muted-foreground)]", blur)}>
            FY Spend: {formatINR(kpis?.total_spend_fy ?? 0)} &bull; YTD: {formatINR(kpis?.total_spend_ytd ?? 0)}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Total Net Rewards</CardDescription>
            <CardTitle className={cn("font-mono-num text-2xl text-emerald-500", blur)}>
              {formatINR(kpis?.total_net_reward_inr ?? 0)}
            </CardTitle>
          </CardHeader>
          <CardContent className={cn("text-xs text-[var(--muted-foreground)]", blur)}>
            Gross {formatINR(kpis?.total_gross_reward_inr ?? 0)} &minus; Friends {formatINR(kpis?.total_friend_giveaway_inr ?? 0)} &minus; Fees {formatINR(kpis?.total_fees_inr ?? 0)}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Blended Net Reward Rate (ARR)</CardDescription>
            <CardTitle className="font-mono-num text-2xl text-emerald-500">
              {(kpis?.blended_net_arr_pct ?? 0).toFixed(2)}%
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-[var(--muted-foreground)]">
            Gross ARR: {(kpis?.blended_gross_arr_pct ?? 0).toFixed(2)}% before fees &amp; friend share
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Fee Waiver Progress (Active)</CardDescription>
            <CardTitle className="font-mono-num text-2xl">
              {kpis?.waivers_hit ?? 0} / {kpis?.waivers_total ?? 0}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-[var(--muted-foreground)]">
            Fee-bearing cards hitting annual waiver target
          </CardContent>
        </Card>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Button
            size="sm"
            variant={statusTab === "ACTIVE" ? "default" : "outline"}
            onClick={() => setStatusTab("ACTIVE")}
          >
            Active ({data?.counts.active ?? 0})
          </Button>
          <Button
            size="sm"
            variant={statusTab === "CLOSED" ? "default" : "outline"}
            onClick={() => setStatusTab("CLOSED")}
          >
            Closed ({data?.counts.closed ?? 0})
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-1.5 text-xs text-[var(--muted-foreground)] cursor-pointer">
            <input
              type="checkbox"
              checked={includeClosedTotals}
              onChange={(e) => updatePrefs({ cc_include_closed: e.target.checked })}
            />
            Include Closed Cards in All-Time Totals
          </label>
          <div className="flex items-center rounded-lg border border-[var(--border)] p-0.5">
            <Button
              size="sm"
              variant={viewMode === "cards" ? "secondary" : "ghost"}
              className="h-7 px-2"
              onClick={() => updatePrefs({ cc_view_mode: "cards" })}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
            </Button>
            <Button
              size="sm"
              variant={viewMode === "table" ? "secondary" : "ghost"}
              className="h-7 px-2"
              onClick={() => updatePrefs({ cc_view_mode: "table" })}
            >
              <List className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      </div>

      {cards.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-xs text-[var(--muted-foreground)] space-y-2">
            <CreditCard className="mx-auto h-7 w-7 opacity-40" />
            <p>No {statusTab.toLowerCase()} credit cards found. Click &ldquo;Add Card&rdquo; to start tracking spends &amp; rewards.</p>
          </CardContent>
        </Card>
      ) : viewMode === "cards" ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {cards.map((c) => {
            const target = c.annual_waiver_target ?? 0;
            const pct = target > 0 ? Math.min(100, (c.pacing.current_cycle_spend / target) * 100) : 100;
            const colorCls = CARD_COLORS[c.card_color ?? "emerald"] ?? CARD_COLORS.emerald;
            return (
              <Link key={c.id} href={`/credit-cards/${c.id}`} className="block group">
                <Card className={cn("h-full bg-gradient-to-br transition-all group-hover:border-emerald-500/50", colorCls)}>
                  <CardHeader className="pb-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[11px] text-[var(--muted-foreground)]">
                          {c.issuer_bank} &bull; {c.network}
                          {c.holder_name ? ` • ${c.holder_name}` : ""}
                        </div>
                        <CardTitle className="text-base truncate mt-0.5">{c.name}</CardTitle>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <PacingBadge pacing={c.pacing} />
                        <Button
                          size="icon"
                          variant="ghost"
                          className="h-6 w-6 opacity-70 hover:opacity-100"
                          title="Edit Card"
                          onClick={(e) => openEditCard(c, e)}
                        >
                          <Pencil className="h-3 w-3" />
                        </Button>
                      </div>
                    </div>
                    <div className="flex items-center justify-between text-xs font-mono-num text-[var(--muted-foreground)] pt-1">
                      <span>&bull;&bull;&bull;&bull; {c.last_4_digits}</span>
                      <span className="flex items-center gap-1">
                        <Calendar className="h-3 w-3" />
                        {c.status === "CLOSED" && c.closed_date
                          ? `Closed ${formatDateIN(c.closed_date)}`
                          : `Renews ${formatDateIN(c.pacing.cycle_end).slice(0, 5)}`}
                      </span>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-3 text-xs">
                    {!c.is_ltf && target > 0 && c.status === "ACTIVE" && (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-[var(--muted-foreground)]">
                            Cycle Spend:{" "}
                            <strong className={cn("font-mono-num text-[var(--foreground)]", blur)}>
                              {formatINR(c.pacing.current_cycle_spend)}
                            </strong>{" "}
                            / <span className={blur}>{formatINR(target)}</span>
                          </span>
                          <span className="font-mono-num font-medium">{pct.toFixed(0)}%</span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--muted)]">
                          <div
                            className={cn(
                              "h-full rounded-full transition-all",
                              c.pacing.status_badge === "WAIVER_HIT" ? "bg-emerald-500" : "bg-amber-500",
                            )}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        {c.pacing.remaining_waiver_spend > 0 ? (
                          <div className="text-[11px] text-amber-400 font-medium">
                            Spend <span className={cn("font-mono-num", blur)}>{formatINR(c.pacing.required_monthly_spend)}</span>/mo for next {c.pacing.months_remaining} mo to waive{" "}
                            <span className={blur}>{formatINR(c.pacing.effective_annual_fee_inr)}</span> fee
                          </div>
                        ) : (
                          <div className="text-[11px] text-emerald-500 font-medium">
                            Annual fee waiver achieved for this membership cycle
                          </div>
                        )}
                      </div>
                    )}

                    <div className="grid grid-cols-3 gap-2 rounded-lg border border-[var(--border)] bg-[var(--background)]/50 p-2.5">
                      <div>
                        <div className="text-[10px] text-[var(--muted-foreground)]">All-Time Spend</div>
                        <div className={cn("font-mono-num font-semibold", blur)}>{formatINRCompact(c.all_time_spend)}</div>
                      </div>
                      <div>
                        <div className="text-[10px] text-[var(--muted-foreground)]">Net Reward</div>
                        <div className={cn("font-mono-num font-semibold text-emerald-500", blur)}>
                          {formatINR(c.all_time_net_reward_inr)}
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="text-[10px] text-[var(--muted-foreground)]">Cycle / All ARR</div>
                        <div className="font-mono-num font-semibold text-emerald-500">
                          {c.current_cycle_arr_pct.toFixed(1)}% / {c.all_time_arr_pct.toFixed(1)}%
                        </div>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              </Link>
            );
          })}
        </div>
      ) : (
        <Card>
          <CardContent className="pt-4 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border)] text-[var(--muted-foreground)]">
                <tr>
                  <th className="py-2 pr-3">Card</th>
                  <th className="py-2 pr-3">Last 4</th>
                  <th className="py-2 pr-3">Renewal</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3 text-right">Cycle Spend</th>
                  <th className="py-2 pr-3 text-right">All-Time Spend</th>
                  <th className="py-2 pr-3 text-right">Net Reward</th>
                  <th className="py-2 pr-3 text-right">Net ARR</th>
                  <th className="py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {cards.map((c) => (
                  <tr key={c.id} className="hover:bg-[var(--muted)]/20">
                    <td className="py-2 pr-3 font-medium">
                      <Link href={`/credit-cards/${c.id}`} className="text-emerald-500 hover:underline">
                        {c.name}
                      </Link>
                      <div className="text-[10px] text-[var(--muted-foreground)]">{c.issuer_bank} &bull; {c.network}</div>
                    </td>
                    <td className="py-2 pr-3 font-mono-num">&bull;&bull;&bull;&bull; {c.last_4_digits}</td>
                    <td className="py-2 pr-3 font-mono-num">{formatDateIN(c.pacing.cycle_end)}</td>
                    <td className="py-2 pr-3"><PacingBadge pacing={c.pacing} /></td>
                    <td className={cn("py-2 pr-3 text-right font-mono-num", blur)}>{formatINR(c.pacing.current_cycle_spend)}</td>
                    <td className={cn("py-2 pr-3 text-right font-mono-num", blur)}>{formatINR(c.all_time_spend)}</td>
                    <td className={cn("py-2 pr-3 text-right font-mono-num text-emerald-500", blur)}>{formatINR(c.all_time_net_reward_inr)}</td>
                    <td className="py-2 pr-3 text-right font-mono-num font-semibold text-emerald-500">{c.all_time_arr_pct.toFixed(2)}%</td>
                    <td className="py-2 text-right whitespace-nowrap">
                      <Button size="icon" variant="ghost" title="Edit Card" onClick={() => openEditCard(c)}>
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button size="icon" variant="ghost" title="Delete Card" onClick={() => setDeleteTarget(c)}>
                        <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      {((data?.monthly_trend?.length ?? 0) > 0 || cards.some((c) => c.all_time_spend > 0)) && (
        <div className="grid gap-4 lg:grid-cols-2">
          {(data?.monthly_trend?.length ?? 0) > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Monthly Spend &amp; Blended Net ARR %</CardTitle>
                <CardDescription>
                  Aggregate card spend vs. effective net reward rate across {includeClosedTotals ? "active & closed cards" : "active portfolio"}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <EChartBox option={trendOption} height={240} />
              </CardContent>
            </Card>
          )}
          {cards.some((c) => c.all_time_spend > 0) && (
            <Card>
              <CardHeader>
                <CardTitle>Card-vs-Card Reward Rate Leaderboard</CardTitle>
                <CardDescription>All-time Net ARR % comparison across {statusTab.toLowerCase()} cards</CardDescription>
              </CardHeader>
              <CardContent>
                <EChartBox option={leaderboardOption} height={240} />
              </CardContent>
            </Card>
          )}
        </div>
      )}

      {cardModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 overflow-y-auto">
          <div className="w-full max-w-2xl rounded-xl border border-[var(--border)] bg-[var(--card)] p-5 shadow-xl space-y-4 my-auto">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">{editingCardId !== null ? "Edit Credit Card" : "Add Credit Card"}</h2>
              <Button size="icon" variant="ghost" onClick={() => setCardModalOpen(false)}>
                <X className="h-4 w-4" />
              </Button>
            </div>
            <form onSubmit={handleSaveCard} className="grid gap-3 sm:grid-cols-2 text-xs">
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Card Name *</span>
                <input
                  required
                  placeholder="e.g. BoB HPCL Energise"
                  value={cardForm.name}
                  onChange={(e) => setCardForm({ ...cardForm, name: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Issuer Bank *</span>
                <input
                  required
                  placeholder="e.g. HDFC / BoB / SBI"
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
                  placeholder="4860"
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
                <span className="text-[var(--muted-foreground)]">Holder (Optional)</span>
                <select
                  value={cardForm.holder_id}
                  onChange={(e) => setCardForm({ ...cardForm, holder_id: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
                >
                  <option value="">Unassigned</option>
                  {(data?.holders ?? []).map((h) => (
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
                  placeholder="Optional"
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
                  placeholder="Optional"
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
                    <span className="text-[var(--muted-foreground)]">Annual Waiver Spend Target (₹)</span>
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
                <span className="text-[var(--muted-foreground)]">Secondary Reward (e.g. Happy Coins)</span>
                <input
                  placeholder="Optional"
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
                  placeholder="e.g. 0.25"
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
                  placeholder="e.g. 5% on fuel, excl. rent"
                  value={cardForm.notes}
                  onChange={(e) => setCardForm({ ...cardForm, notes: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5"
                />
              </label>
              {editingCardId !== null && (
                <>
                  <label className="space-y-1">
                    <span className="text-[var(--muted-foreground)]">Card Status</span>
                    <select
                      value={cardForm.status}
                      onChange={(e) => setCardForm({ ...cardForm, status: e.target.value as "ACTIVE" | "CLOSED" })}
                      className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
                    >
                      <option value="ACTIVE">ACTIVE</option>
                      <option value="CLOSED">CLOSED</option>
                    </select>
                  </label>
                  {cardForm.status === "CLOSED" && (
                    <>
                      <label className="space-y-1">
                        <span className="text-[var(--muted-foreground)]">Closed Date</span>
                        <input
                          type="date"
                          value={cardForm.closed_date}
                          onChange={(e) => setCardForm({ ...cardForm, closed_date: e.target.value })}
                          className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                        />
                      </label>
                      <label className="space-y-1 sm:col-span-2">
                        <span className="text-[var(--muted-foreground)]">Closed Reason</span>
                        <input
                          placeholder="e.g. Upgraded / Annual fee not worth it"
                          value={cardForm.closed_reason}
                          onChange={(e) => setCardForm({ ...cardForm, closed_reason: e.target.value })}
                          className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5"
                        />
                      </label>
                    </>
                  )}
                </>
              )}
              <div className="sm:col-span-2 flex justify-between gap-2 pt-2">
                <div>
                  {editingCardId !== null && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="text-rose-500 border-rose-500/40 hover:bg-rose-500/10"
                      onClick={() => {
                        const found = cards.find((x) => x.id === editingCardId);
                        if (found) {
                          setCardModalOpen(false);
                          setDeleteTarget(found);
                        }
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Delete Card
                    </Button>
                  )}
                </div>
                <div className="flex gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={() => setCardModalOpen(false)}>Cancel</Button>
                  <Button type="submit" size="sm" disabled={saving}>
                    {saving ? "Saving..." : editingCardId !== null ? "Save Changes" : "Create Card"}
                  </Button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-xl border border-[var(--border)] bg-[var(--card)] p-5 shadow-xl space-y-4 text-xs">
            <h2 className="text-base font-semibold">Delete Credit Card?</h2>
            <p className="text-[var(--muted-foreground)]">
              This will permanently delete <strong>{deleteTarget.name} (&bull;&bull;&bull;&bull; {deleteTarget.last_4_digits})</strong> and all of its monthly logs, point value rules, and milestones.
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => setDeleteTarget(null)}>Cancel</Button>
              <Button
                size="sm"
                className="bg-rose-600 hover:bg-rose-700 text-white"
                onClick={async () => {
                  await deleteCreditCard(deleteTarget.id);
                  setDeleteTarget(null);
                  await load();
                }}
              >
                Delete Permanently
              </Button>
            </div>
          </div>
        </div>
      )}

      {quickOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 overflow-y-auto">
          <div className="w-full max-w-5xl rounded-xl border border-[var(--border)] bg-[var(--card)] p-5 shadow-xl space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold">Quick Log Month Matrix</h2>
                <p className="text-xs text-[var(--muted-foreground)]">
                  Pre-fills any existing entries for the selected month; leave blank to skip unchanged cards
                </p>
              </div>
              <div className="flex items-center gap-2">
                <MonthYearPicker value={quickYm} onChange={handleQuickMonthChange} />
                <Button size="icon" variant="ghost" onClick={() => setQuickOpen(false)}>
                  <X className="h-4 w-4" />
                </Button>
              </div>
            </div>
            <form onSubmit={handleBatchSubmit} className="space-y-3">
              <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[var(--muted)]/60 text-[var(--muted-foreground)] border-b border-[var(--border)]">
                    <tr>
                      <th className="px-2.5 py-2">Card</th>
                      <th className="px-2 py-2">Spend (₹)</th>
                      <th className="px-2 py-2">Points</th>
                      <th className="px-2 py-2">2nd Coins</th>
                      <th className="px-2 py-2">Cashback (₹)</th>
                      <th className="px-2 py-2">Friend Pts</th>
                      <th className="px-2 py-2">Fee Billed (₹)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {quickCards.map((c) => {
                      const row = quickRows[c.id] ?? {
                        existing: false,
                        total_debits: "",
                        reward_points_earned: "",
                        secondary_coins_earned: "",
                        cashback_earned_inr: "",
                        reward_points_given_to_friends: "",
                        annual_fee_charged_inr: "",
                      };
                      const upd = (field: Exclude<keyof QuickRow, "existing">, val: string) =>
                        setQuickRows((prev) => ({ ...prev, [c.id]: { ...row, [field]: val } }));
                      return (
                        <tr key={c.id}>
                          <td className="px-2.5 py-1.5 font-medium whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <span>{c.name}</span>
                              <span className="font-mono-num text-[var(--muted-foreground)]">({c.last_4_digits})</span>
                              {row.existing && <Badge variant="emerald">Existing</Badge>}
                            </div>
                          </td>
                          {(
                            [
                              "total_debits",
                              "reward_points_earned",
                              "secondary_coins_earned",
                              "cashback_earned_inr",
                              "reward_points_given_to_friends",
                              "annual_fee_charged_inr",
                            ] as const
                          ).map((f) => (
                            <td key={f} className="px-1.5 py-1.5">
                              <input
                                type="number"
                                step="any"
                                placeholder="0"
                                value={row[f]}
                                onChange={(e) => upd(f, e.target.value)}
                                className="h-7 w-24 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                              />
                            </td>
                          ))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setQuickOpen(false)}>Cancel</Button>
                <Button type="submit" size="sm" disabled={saving}>{saving ? "Saving..." : `Save ${quickYm} Logs`}</Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AppShell>
  );
}
