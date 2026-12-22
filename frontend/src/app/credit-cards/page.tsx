"use client";

import * as React from "react";
import Link from "next/link";
import { Calendar, CreditCard, LayoutGrid, List, Plus, Sparkles, X } from "lucide-react";
import { EChartBox } from "@/components/charts/echart-box";
import { useGlobalFilters } from "@/components/filter-context";
import { AppShell } from "@/components/layout/app-shell";
import { useAppTheme } from "@/components/theme-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  batchUpsertCreditCardLogs,
  createCreditCard,
  fetchCreditCardsSummary,
  type CreditCardItem,
  type CreditCardsSummaryResponse,
} from "@/lib/api";
import { formatDateIN, formatINR, formatINRCompact } from "@/lib/format";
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

export default function CreditCardsPage() {
  const { selectedHolderId } = useGlobalFilters();
  const { privacyMode } = useAppTheme();
  const blur = privacyMode ? "privacy-blur" : "";

  const [statusTab, setStatusTab] = React.useState<"ACTIVE" | "CLOSED">("ACTIVE");
  const [includeClosedTotals, setIncludeClosedTotals] = React.useState(false);
  const [viewMode, setViewMode] = React.useState<"cards" | "table">("cards");
  const [data, setData] = React.useState<CreditCardsSummaryResponse | null>(null);

  const [addOpen, setAddOpen] = React.useState(false);
  const [quickOpen, setQuickOpen] = React.useState(false);
  const [saving, setSaving] = React.useState(false);

  const defaultYm = React.useMemo(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  }, []);
  const [quickYm, setQuickYm] = React.useState(defaultYm);
  const [quickRows, setQuickRows] = React.useState<
    Record<
      number,
      {
        total_debits: string;
        reward_points_earned: string;
        secondary_coins_earned: string;
        cashback_earned_inr: string;
        reward_points_given_to_friends: string;
        annual_fee_charged_inr: string;
      }
    >
  >({});

  const [cardForm, setCardForm] = React.useState({
    holder_id: "",
    name: "",
    issuer_bank: "",
    network: "VISA",
    last_4_digits: "",
    issuance_or_renewal_date: new Date().toISOString().slice(0, 10),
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
  });

  const load = React.useCallback(async () => {
    try {
      const res = await fetchCreditCardsSummary({
        status: statusTab,
        holderId: selectedHolderId,
        includeClosedInTotals: includeClosedTotals,
      });
      setData(res);
    } catch {
      // ignore
    }
  }, [statusTab, selectedHolderId, includeClosedTotals]);

  React.useEffect(() => {
    load();
  }, [load]);

  const openQuickMatrix = async () => {
    const res = await fetchCreditCardsSummary({ status: "ACTIVE", holderId: selectedHolderId });
    const init: typeof quickRows = {};
    for (const c of res.cards) {
      init[c.id] = {
        total_debits: "",
        reward_points_earned: "",
        secondary_coins_earned: "",
        cashback_earned_inr: "",
        reward_points_given_to_friends: "",
        annual_fee_charged_inr: "",
      };
    }
    setQuickRows(init);
    setQuickOpen(true);
  };

  const handleCreateCard = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await createCreditCard({
        holder_id: cardForm.holder_id ? Number(cardForm.holder_id) : selectedHolderId || null,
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
      setAddOpen(false);
      setCardForm((f) => ({ ...f, name: "", issuer_bank: "", last_4_digits: "", notes: "" }));
      await load();
    } finally {
      setSaving(false);
    }
  };

  const handleBatchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const entries = Object.entries(quickRows)
        .filter(([, r]) =>
          Object.values(r).some((v) => v.trim() !== ""),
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

  const kpis = data?.kpis;
  const cards = data?.cards ?? [];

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
          <Button size="sm" variant="outline" onClick={openQuickMatrix}>
            <Sparkles className="h-3.5 w-3.5 text-emerald-500" />
            Quick Log Month
          </Button>
          <Button size="sm" onClick={() => setAddOpen(true)}>
            <Plus className="h-3.5 w-3.5" />
            Add Card
          </Button>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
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
          <label className="flex items-center gap-1.5 text-xs text-[var(--muted-foreground)]">
            <input
              type="checkbox"
              checked={includeClosedTotals}
              onChange={(e) => setIncludeClosedTotals(e.target.checked)}
            />
            Include Closed Cards in All-Time Totals
          </label>
          <div className="flex items-center rounded-lg border border-[var(--border)] p-0.5">
            <Button
              size="sm"
              variant={viewMode === "cards" ? "secondary" : "ghost"}
              className="h-7 px-2"
              onClick={() => setViewMode("cards")}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
            </Button>
            <Button
              size="sm"
              variant={viewMode === "table" ? "secondary" : "ghost"}
              className="h-7 px-2"
              onClick={() => setViewMode("table")}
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
                      <PacingBadge pacing={c.pacing} />
                    </div>
                    <div className="flex items-center justify-between text-xs font-mono-num text-[var(--muted-foreground)] pt-1">
                      <span>&bull;&bull;&bull;&bull; {c.last_4_digits}</span>
                      <span className="flex items-center gap-1">
                        <Calendar className="h-3 w-3" />
                        Renews {formatDateIN(c.pacing.cycle_end).slice(0, 5)}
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
                  <th className="py-2 text-right">Net ARR</th>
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
                    <td className="py-2 text-right font-mono-num font-semibold text-emerald-500">{c.all_time_arr_pct.toFixed(2)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      {(data?.monthly_trend?.length ?? 0) > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Monthly Spend &amp; Blended Net ARR %</CardTitle>
            <CardDescription>Aggregate card spend vs. effective net reward rate across active portfolio</CardDescription>
          </CardHeader>
          <CardContent>
            <EChartBox option={trendOption} height={240} />
          </CardContent>
        </Card>
      )}

      {addOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 overflow-y-auto">
          <div className="w-full max-w-2xl rounded-xl border border-[var(--border)] bg-[var(--card)] p-5 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">Add Credit Card</h2>
              <Button size="icon" variant="ghost" onClick={() => setAddOpen(false)}>
                <X className="h-4 w-4" />
              </Button>
            </div>
            <form onSubmit={handleCreateCard} className="grid gap-3 sm:grid-cols-2 text-xs">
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
              <label className="flex items-center gap-2 sm:col-span-2 pt-1">
                <input
                  type="checkbox"
                  checked={cardForm.is_ltf}
                  onChange={(e) => setCardForm({ ...cardForm, is_ltf: e.target.checked })}
                />
                <span>Lifetime Free (LTF)</span>
              </label>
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
              <div className="sm:col-span-2 flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setAddOpen(false)}>Cancel</Button>
                <Button type="submit" size="sm" disabled={saving}>{saving ? "Saving..." : "Create Card"}</Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {quickOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 overflow-y-auto">
          <div className="w-full max-w-5xl rounded-xl border border-[var(--border)] bg-[var(--card)] p-5 shadow-xl space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold">Quick Log Month Matrix</h2>
                <p className="text-xs text-[var(--muted-foreground)]">Enter monthly spend &amp; rewards across all active cards in one pass</p>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="month"
                  value={quickYm}
                  onChange={(e) => setQuickYm(e.target.value)}
                  className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs font-mono-num"
                />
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
                    {cards.filter((c) => c.status === "ACTIVE").map((c) => {
                      const row = quickRows[c.id] ?? {
                        total_debits: "",
                        reward_points_earned: "",
                        secondary_coins_earned: "",
                        cashback_earned_inr: "",
                        reward_points_given_to_friends: "",
                        annual_fee_charged_inr: "",
                      };
                      const upd = (field: keyof typeof row, val: string) =>
                        setQuickRows((prev) => ({ ...prev, [c.id]: { ...row, [field]: val } }));
                      return (
                        <tr key={c.id}>
                          <td className="px-2.5 py-1.5 font-medium whitespace-nowrap">
                            {c.name} <span className="font-mono-num text-[var(--muted-foreground)]">({c.last_4_digits})</span>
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
