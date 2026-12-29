"use client";

import * as React from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { EChartBox } from "@/components/charts/echart-box";
import { useGlobalFilters } from "@/components/filter-context";
import { AppShell } from "@/components/layout/app-shell";
import { useAppTheme } from "@/components/theme-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DateInput } from "@/components/ui/date-input";
import {
  addGoalAllocation,
  createGoal,
  deleteGoal,
  fetchFixedDeposits,
  fetchGoals,
  fetchPpfEpf,
  updateGoal,
  type FixedDepositsResponse,
  type GoalsResponse,
  type PpfEpfResponse,
} from "@/lib/api";
import { formatDateIN, formatINR, formatINRCompact } from "@/lib/format";
import { cn } from "@/lib/utils";

export default function GoalsPage() {
  const { holders, selectedHolderId } = useGlobalFilters();
  const { privacyMode } = useAppTheme();
  const [goals, setGoals] = React.useState<GoalsResponse | null>(null);
  const [fds, setFds] = React.useState<FixedDepositsResponse | null>(null);
  const [ppf, setPpf] = React.useState<PpfEpfResponse | null>(null);
  const [showAdd, setShowAdd] = React.useState(false);
  const [addHolderId, setAddHolderId] = React.useState<number | "">(selectedHolderId ?? "");
  const [newGoal, setNewGoal] = React.useState({
    name: "",
    target_corpus: "",
    target_date: new Date(Date.now() + 5 * 365 * 86400000).toISOString().slice(0, 10),
  });
  const [editGoal, setEditGoal] = React.useState<{ id: number; name: string; target_corpus: string; target_date: string } | null>(null);
  const [goalTag, setGoalTag] = React.useState({
    goal_id: 0,
    allocation_type: "FD" as "FD" | "PPF_EPF",
    target_id: 0,
    allocation_pct: "100",
  });

  const load = React.useCallback(async () => {
    try {
      const [g, f, p] = await Promise.all([
        fetchGoals(),
        fetchFixedDeposits(selectedHolderId),
        fetchPpfEpf(selectedHolderId),
      ]);
      setGoals(g);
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
  }, [selectedHolderId]);

  const blur = privacyMode ? "privacy-blur" : "";
  const totalTarget = (goals?.goals ?? []).reduce((s, g) => s + g.target_corpus, 0);
  const totalFunded = (goals?.goals ?? []).reduce((s, g) => s + g.current_funded, 0);

  const goalsChartOption = React.useMemo(() => {
    const list = goals?.goals ?? [];
    return {
      tooltip: {
        trigger: "axis" as const,
        formatter: (params: unknown) => {
          const items = Array.isArray(params) ? params : [];
          if (!items.length) return "";
          const idx = (items[0] as { dataIndex?: number }).dataIndex ?? 0;
          const g = list[idx];
          if (!g) return "";
          const fmt = (v: number) => (privacyMode ? "•••••" : formatINR(v));
          return [
            `<div style="font-weight:600;margin-bottom:4px">${g.name} (${g.progress_pct}%)</div>`,
            `<div style="color:#10b981">Funded: <b>${fmt(g.current_funded)}</b></div>`,
            `<div>Target (${formatDateIN(g.target_date)}): <b>${fmt(g.target_corpus)}</b></div>`,
          ].join("");
        },
      },
      legend: { top: 0, textStyle: { fontSize: 11 } },
      grid: { left: 56, right: 16, top: 34, bottom: 28 },
      xAxis: { type: "category" as const, data: list.map((g) => g.name), axisLabel: { fontSize: 10 } },
      yAxis: {
        type: "value" as const,
        axisLabel: { fontSize: 10, formatter: (v: number) => (privacyMode ? "•••" : formatINRCompact(v)) },
      },
      series: [
        { name: "Current Funded", type: "bar" as const, data: list.map((g) => Math.round(g.current_funded)), itemStyle: { color: "#10b981" } },
        { name: "Target Corpus", type: "bar" as const, data: list.map((g) => Math.round(g.target_corpus)), itemStyle: { color: "#64748b" } },
      ],
    };
  }, [goals?.goals, privacyMode]);

  return (
    <AppShell onDataMutated={load}>
      <div className="grid grid-cols-2 gap-2.5 sm:gap-4 sm:grid-cols-3">
        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Total Goal Corpus Target</CardDescription>
            <CardTitle className={cn("font-mono-num text-lg sm:text-2xl truncate", blur)}>{formatINR(totalTarget)}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-[var(--muted-foreground)]">{(goals?.goals ?? []).length} goal(s) tracked</CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Total Funded So Far</CardDescription>
            <CardTitle className={cn("font-mono-num text-lg sm:text-2xl text-emerald-500 truncate", blur)}>{formatINR(totalFunded)}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-[var(--muted-foreground)]">
            {totalTarget > 0 ? `${Math.round((totalFunded / totalTarget) * 100)}% overall progress` : "Link assets to fund goals"}
          </CardContent>
        </Card>
        <Card className="col-span-2 sm:col-span-1">
          <CardHeader className="pb-1 flex flex-row items-center justify-between gap-2">
            <div>
              <CardDescription>New Milestone</CardDescription>
              <CardTitle className="text-lg">Plan Target</CardTitle>
            </div>
            <Button size="sm" onClick={() => setShowAdd(!showAdd)}>
              <Plus className="h-3.5 w-3.5" />
              Add Goal
            </Button>
          </CardHeader>
        </Card>
      </div>

      {showAdd && (
        <Card>
          <CardHeader><CardTitle>Create Financial Goal</CardTitle></CardHeader>
          <CardContent>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!newGoal.name.trim() || !newGoal.target_corpus) return;
                const hid = selectedHolderId ?? (addHolderId ? Number(addHolderId) : null);
                await createGoal({
                  name: newGoal.name.trim(),
                  holder_id: hid,
                  target_corpus: Number(newGoal.target_corpus),
                  target_date: newGoal.target_date,
                });
                setNewGoal({ ...newGoal, name: "", target_corpus: "" });
                setShowAdd(false);
                await load();
              }}
              className="grid gap-2 sm:grid-cols-5 text-xs"
            >
              <select
                value={selectedHolderId ?? addHolderId}
                onChange={(e) => setAddHolderId(e.target.value ? Number(e.target.value) : "")}
                disabled={selectedHolderId !== null}
                className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2"
              >
                <option value="">Consolidated Family</option>
                {holders.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name} ({h.pan})
                  </option>
                ))}
              </select>
              <input placeholder="Goal Name (e.g. Retirement / Child Edu)" value={newGoal.name} onChange={(e) => setNewGoal({ ...newGoal, name: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2" />
              <input type="number" placeholder="Target Corpus ₹" value={newGoal.target_corpus} onChange={(e) => setNewGoal({ ...newGoal, target_corpus: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
              <DateInput value={newGoal.target_date} onChange={(v) => setNewGoal({ ...newGoal, target_date: v })} />
              <Button type="submit" size="sm">Create Goal</Button>
            </form>
          </CardContent>
        </Card>
      )}

      {(goals?.goals ?? []).length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Goal Progress Visualization</CardTitle>
            <CardDescription>Funded corpus vs. target milestone across goals</CardDescription>
          </CardHeader>
          <CardContent>
            <EChartBox option={goalsChartOption} height={230} />
          </CardContent>
        </Card>
      )}

      {(goals?.over_allocated_assets ?? []).length > 0 && (
        <Card className="border-amber-500/40 bg-amber-500/10">
          <CardContent className="py-2.5 text-xs text-amber-300">
            <strong>Over-Allocated Goal Assets:</strong>{" "}
            {(goals?.over_allocated_assets ?? [])
              .map((o) => `${o.allocation_type} (${o.total_pct}%)`)
              .join(" • ")}{" "}
            exceed 100% total allocation across goals.
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Financial Goals</CardTitle>
          <CardDescription>Progress against tagged folios, Fixed Deposits, PPF/EPF, and Bank Cash (incl. 6% inflation-adjusted target &amp; required monthly SIP)</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {(goals?.goals ?? []).length > 0 && ((fds?.deposits ?? []).length > 0 || (ppf?.accounts ?? []).length > 0) && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const gid = goalTag.goal_id || goals?.goals[0]?.id;
                const tid =
                  goalTag.target_id ||
                  (goalTag.allocation_type === "FD" ? fds?.deposits[0]?.id : ppf?.accounts[0]?.id);
                if (!gid || !tid) return;
                await addGoalAllocation(gid, {
                  allocation_type: goalTag.allocation_type,
                  fixed_deposit_id: goalTag.allocation_type === "FD" ? tid : null,
                  ppf_epf_account_id: goalTag.allocation_type === "PPF_EPF" ? tid : null,
                  allocation_pct: Number(goalTag.allocation_pct || 100),
                });
                await load();
              }}
              className="grid gap-2 sm:grid-cols-4 text-xs pb-3 border-b border-[var(--border)]"
            >
              <select value={goalTag.goal_id || goals?.goals[0]?.id || ""} onChange={(e) => setGoalTag({ ...goalTag, goal_id: Number(e.target.value) })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2">
                {(goals?.goals ?? []).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
              </select>
              <select value={goalTag.allocation_type} onChange={(e) => setGoalTag({ ...goalTag, allocation_type: e.target.value as "FD" | "PPF_EPF", target_id: 0 })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2">
                <option value="FD">Fixed Deposit</option>
                <option value="PPF_EPF">PPF / EPF</option>
              </select>
              <select
                value={goalTag.target_id || (goalTag.allocation_type === "FD" ? fds?.deposits[0]?.id : ppf?.accounts[0]?.id) || ""}
                onChange={(e) => setGoalTag({ ...goalTag, target_id: Number(e.target.value) })}
                className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2"
              >
                {goalTag.allocation_type === "FD"
                  ? (fds?.deposits ?? []).map((d) => <option key={d.id} value={d.id}>{d.bank} ({formatINR(d.current_value)})</option>)
                  : (ppf?.accounts ?? []).map((p) => <option key={p.id} value={p.id}>{p.account_type} {p.institution}</option>)}
              </select>
              <Button type="submit" size="sm" variant="outline">Link to Goal</Button>
            </form>
          )}

          <div className="space-y-3">
            {(goals?.goals ?? []).length === 0 ? (
              <p className="text-xs text-[var(--muted-foreground)]">No goals created yet. Click &ldquo;Add Goal&rdquo; above.</p>
            ) : (
              (goals?.goals ?? []).map((g) =>
                editGoal?.id === g.id ? (
                  <div key={g.id} className="grid gap-2 sm:grid-cols-4 rounded-lg border border-emerald-500/40 bg-emerald-500/5 p-3 text-xs">
                    <input value={editGoal.name} onChange={(e) => setEditGoal({ ...editGoal, name: e.target.value })} placeholder="Goal Name" className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2" />
                    <input type="number" value={editGoal.target_corpus} onChange={(e) => setEditGoal({ ...editGoal, target_corpus: e.target.value })} placeholder="Target ₹" className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                    <DateInput value={editGoal.target_date} onChange={(v) => setEditGoal({ ...editGoal, target_date: v })} />
                    <div className="flex gap-1">
                      <Button size="sm" onClick={async () => { await updateGoal(editGoal.id, { name: editGoal.name, target_corpus: Number(editGoal.target_corpus), target_date: editGoal.target_date }); setEditGoal(null); await load(); }}>Save</Button>
                      <Button size="sm" variant="ghost" onClick={() => setEditGoal(null)}>Cancel</Button>
                    </div>
                  </div>
                ) : (
                  <div key={g.id} className="rounded-lg border border-[var(--border)] p-3.5 space-y-2 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-sm">{g.name}</span>
                      <div className="flex items-center gap-2">
                        <span className="text-[var(--muted-foreground)]">Target {formatDateIN(g.target_date)}</span>
                        <Button size="icon" variant="ghost" aria-label={`Edit ${g.name}`} onClick={() => setEditGoal({ id: g.id, name: g.name, target_corpus: String(g.target_corpus), target_date: g.target_date })}>
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                        <Button size="icon" variant="ghost" aria-label={`Delete ${g.name}`} onClick={() => deleteGoal(g.id).then(load)}>
                          <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                        </Button>
                      </div>
                    </div>
                    <div className="h-2 w-full rounded-full bg-[var(--secondary)] overflow-hidden">
                      <div className="h-full bg-emerald-500" style={{ width: `${g.progress_pct}%` }} />
                    </div>
                    <div className="flex flex-wrap justify-between gap-2 font-mono-num">
                      <span className={blur}>Funded: {formatINR(g.current_funded)} ({g.progress_pct}%)</span>
                      <span className={blur}>
                        Target: {formatINR(g.target_corpus)}
                        {g.inflation_adjusted_target && g.inflation_adjusted_target > g.target_corpus * 1.01 && (
                          <span className="ml-1.5 text-[11px] text-amber-400">
                            (Infl. adj: {formatINR(g.inflation_adjusted_target)})
                          </span>
                        )}
                      </span>
                    </div>
                    {(g.required_monthly_sip ?? 0) > 0 && (
                      <div className={cn("text-[11px] text-[var(--muted-foreground)] font-mono-num", blur)}>
                        Est. Monthly SIP @ 10%: <strong className="text-emerald-500">{formatINR(g.required_monthly_sip ?? 0)}/mo</strong>
                        {(g.required_monthly_sip_inflation_adj ?? 0) > (g.required_monthly_sip ?? 0) && (
                          <span className="ml-2">
                            ({formatINR(g.required_monthly_sip_inflation_adj ?? 0)}/mo inflation-adj.)
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                ),
              )
            )}
          </div>
        </CardContent>
      </Card>
    </AppShell>
  );
}
