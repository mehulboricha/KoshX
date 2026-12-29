"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlarmClock,
  ArrowUpRight,
  Bell,
  Check,
  CheckCheck,
  Gauge,
  RefreshCw,
  SlidersHorizontal,
  Undo2,
  X,
} from "lucide-react";
import { useGlobalFilters } from "@/components/filter-context";
import { AppShell } from "@/components/layout/app-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  fetchActionCenter,
  onSwrUpdated,
  markActionCenterRead,
  markActionCenterUnread,
  renewInsurancePolicy,
  snoozeAlerts,
  unsnoozeAlerts,
  updateAlertPreferences,
  updateVehicleOdometer,
  updateVehiclePuc,
  type ActionCenterAlert,
  type ActionCenterResponse,
  type AlertPreferences,
} from "@/lib/api";
import { formatDateIN, getTodayIST } from "@/lib/format";
import { cn } from "@/lib/utils";

function addOneYearISO(isoDate: string): string {
  const parts = isoDate.split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return isoDate;
  const [y, m, d] = parts;
  const nextY = y + 1;
  const maxDay = new Date(nextY, m, 0).getDate();
  return `${nextY}-${String(m).padStart(2, "0")}-${String(Math.min(d, maxDay)).padStart(2, "0")}`;
}

export default function AlertsPage() {
  const { selectedHolderId } = useGlobalFilters();

  const [data, setData] = React.useState<ActionCenterResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [err, setErr] = React.useState<string | null>(null);

  const [statusTab, setStatusTab] = React.useState<"ACTIVE" | "SNOOZED" | "READ">("ACTIVE");
  const [categoryFilter, setCategoryFilter] = React.useState<string>("ALL");
  const [severityFilter, setSeverityFilter] = React.useState<string>("ALL");

  const [prefsOpen, setPrefsOpen] = React.useState(false);
  const [prefs, setPrefs] = React.useState<AlertPreferences | null>(null);
  const [savingPrefs, setSavingPrefs] = React.useState(false);

  // Quick-action inline modals
  const [odoAlert, setOdoAlert] = React.useState<ActionCenterAlert | null>(null);
  const [odoVal, setOdoVal] = React.useState("");
  const [pucAlert, setPucAlert] = React.useState<ActionCenterAlert | null>(null);
  const [pucDate, setPucDate] = React.useState(addOneYearISO(getTodayIST()));
  const [pucNumber, setPucNumber] = React.useState("");
  const [renewAlert, setRenewAlert] = React.useState<ActionCenterAlert | null>(null);
  const [renewPremium, setRenewPremium] = React.useState("");
  const [renewExpiry, setRenewExpiry] = React.useState("");
  const [submittingAction, setSubmittingAction] = React.useState(false);

  const load = React.useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const res = await fetchActionCenter(selectedHolderId);
      setData(res);
      if (res.preferences) setPrefs(res.preferences);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to load alerts");
    } finally {
      setLoading(false);
    }
  }, [selectedHolderId]);

  React.useEffect(() => {
    void load();
  }, [load]);

  React.useEffect(() => onSwrUpdated(["/action-center"], () => void load()), [load]);

  React.useEffect(() => {
    if (!prefsOpen && !odoAlert && !pucAlert && !renewAlert) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPrefsOpen(false);
        setOdoAlert(null);
        setPucAlert(null);
        setRenewAlert(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [prefsOpen, odoAlert, pucAlert, renewAlert]);

  const activeAlerts = data?.alerts ?? [];
  const snoozedAlerts = data?.snoozed_alerts ?? [];
  const readAlerts = data?.read_alerts ?? [];

  const criticalCount = activeAlerts.filter(
    (a) => a.severity === "rose" || (typeof a.days_left === "number" && a.days_left < 0),
  ).length;
  const dueSoonCount = activeAlerts.filter(
    (a) => a.severity === "amber" || (typeof a.days_left === "number" && a.days_left >= 0 && a.days_left <= 30),
  ).length;
  const upcomingCount = Math.max(0, activeAlerts.length - criticalCount - dueSoonCount);

  const currentList =
    statusTab === "ACTIVE" ? activeAlerts : statusTab === "SNOOZED" ? snoozedAlerts : readAlerts;

  const categories = React.useMemo(() => {
    const s = new Set<string>();
    for (const a of [...activeAlerts, ...snoozedAlerts, ...readAlerts]) {
      s.add(a.category);
    }
    return Array.from(s).sort();
  }, [activeAlerts, snoozedAlerts, readAlerts]);

  const filtered = currentList.filter((a) => {
    if (categoryFilter !== "ALL" && a.category !== categoryFilter) return false;
    if (severityFilter !== "ALL" && a.severity !== severityFilter) return false;
    return true;
  });

  const handleMarkRead = async (alert: ActionCenterAlert) => {
    if (!data) return;
    const prev = data;
    setData({
      ...data,
      count: Math.max(0, data.count - 1),
      alerts: data.alerts.filter((x) => x.id !== alert.id),
      read_count: data.read_count + 1,
      read_alerts: [{ ...alert, read_at: new Date().toISOString() }, ...data.read_alerts],
    });
    try {
      await markActionCenterRead([alert.id]);
    } catch {
      setData(prev);
    }
  };

  const handleMarkUnread = async (alert: ActionCenterAlert) => {
    if (!data) return;
    const prev = data;
    setData({
      ...data,
      read_count: Math.max(0, data.read_count - 1),
      read_alerts: data.read_alerts.filter((x) => x.id !== alert.id),
      count: data.count + 1,
      alerts: [alert, ...data.alerts],
    });
    try {
      await markActionCenterUnread([alert.id]);
    } catch {
      setData(prev);
    }
  };

  const handleSnooze = async (alert: ActionCenterAlert, days: number) => {
    if (!data) return;
    const prev = data;
    setData({
      ...data,
      count: Math.max(0, data.count - 1),
      alerts: data.alerts.filter((x) => x.id !== alert.id),
      snoozed_count: (data.snoozed_count ?? 0) + 1,
      snoozed_alerts: [alert, ...(data.snoozed_alerts ?? [])],
    });
    try {
      await snoozeAlerts({ alert_ids: [alert.id], days });
    } catch {
      setData(prev);
    }
  };

  const handleUnsnooze = async (alert: ActionCenterAlert) => {
    if (!data) return;
    const prev = data;
    setData({
      ...data,
      snoozed_count: Math.max(0, (data.snoozed_count ?? 0) - 1),
      snoozed_alerts: (data.snoozed_alerts ?? []).filter((x) => x.id !== alert.id),
      count: data.count + 1,
      alerts: [alert, ...data.alerts],
    });
    try {
      await unsnoozeAlerts([alert.id]);
    } catch {
      setData(prev);
    }
  };

  const openQuickAction = (a: ActionCenterAlert) => {
    if (a.action_type === "UPDATE_ODOMETER" && a.entity_id) {
      setOdoVal(String((a.metadata?.current_odometer as number | undefined) ?? ""));
      setOdoAlert(a);
    } else if (a.action_type === "UPDATE_PUC" && a.entity_id) {
      setPucDate(addOneYearISO(getTodayIST()));
      setPucNumber("");
      setPucAlert(a);
    } else if (a.action_type === "RENEW_POLICY" && a.entity_id) {
      setRenewPremium(String((a.metadata?.premium_amount as number | undefined) ?? ""));
      const curExp = String((a.metadata?.expiry_date as string | undefined) ?? getTodayIST());
      setRenewExpiry(addOneYearISO(curExp));
      setRenewAlert(a);
    }
  };

  return (
    <AppShell onDataMutated={() => void load()}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight">Alerts &amp; Action Center</h1>
            {(data?.urgent_count ?? 0) > 0 && (
              <Badge variant="rose">{data?.urgent_count} Urgent</Badge>
            )}
          </div>
          <p className="text-xs text-[var(--muted-foreground)]">
            Insurance renewals, Vehicle PUC &amp; predictive service reminders, Tax, FD &amp; SGB deadlines
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => setPrefsOpen(true)}>
            <SlidersHorizontal className="h-3.5 w-3.5" />
            Alert Windows
          </Button>
          <Button variant="outline" size="sm" onClick={() => void load()}>
            <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
            Refresh
          </Button>
        </div>
      </div>

      {err && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-400">
          {err}
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Card>
          <CardContent className="p-4">
            <p className="text-[11px] text-[var(--muted-foreground)]">Overdue / Critical</p>
            <p className="mt-1 text-2xl font-bold font-mono-num text-rose-400">{criticalCount}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-[11px] text-[var(--muted-foreground)]">Due Soon (&le;30d)</p>
            <p className="mt-1 text-2xl font-bold font-mono-num text-amber-400">{dueSoonCount}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-[11px] text-[var(--muted-foreground)]">Upcoming (31–90d)</p>
            <p className="mt-1 text-2xl font-bold font-mono-num text-emerald-400">{upcomingCount}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-[11px] text-[var(--muted-foreground)]">Snoozed</p>
            <p className="mt-1 text-2xl font-bold font-mono-num">{data?.snoozed_count ?? 0}</p>
          </CardContent>
        </Card>
      </div>

      {/* Filter Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          {(
            [
              { id: "ACTIVE", label: `Active (${data?.count ?? 0})` },
              { id: "SNOOZED", label: `Snoozed (${data?.snoozed_count ?? 0})` },
              { id: "READ", label: `Read (${data?.read_count ?? 0})` },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setStatusTab(t.id)}
              className={cn(
                "rounded-lg px-3 py-1.5 text-xs font-medium border transition-colors select-none",
                statusTab === t.id
                  ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-400"
                  : "border-[var(--border)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
              )}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="h-8 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs"
          >
            <option value="ALL">All Categories</option>
            {categories.map((c) => (
              <option key={c} value={c}>
                {c.replace(/_/g, " ")}
              </option>
            ))}
          </select>
          <select
            value={severityFilter}
            onChange={(e) => setSeverityFilter(e.target.value)}
            className="h-8 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs"
          >
            <option value="ALL">All Severities</option>
            <option value="rose">Critical / Overdue</option>
            <option value="amber">Warning / Due Soon</option>
            <option value="emerald">Info / Opportunity</option>
          </select>
        </div>
      </div>

      {/* Alert Cards */}
      {loading && !data ? (
        <Card>
          <CardContent className="p-8 text-center text-xs text-[var(--muted-foreground)]">
            Evaluating alerts across your portfolio, insurance, and vehicles...
          </CardContent>
        </Card>
      ) : filtered.length === 0 ? (
        <Card>
          <CardContent className="p-10 text-center space-y-2">
            <Bell className="mx-auto h-8 w-8 text-[var(--muted-foreground)]" />
            <p className="text-sm font-medium">All caught up!</p>
            <p className="text-xs text-[var(--muted-foreground)]">
              No alerts match the current filter in {statusTab.toLowerCase()}.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {filtered.map((a) => (
            <Card key={a.id} className="cv-auto">
              <CardContent className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant={a.severity}>{a.category.replace(/_/g, " ")}</Badge>
                    {typeof a.days_left === "number" && (
                      <Badge variant="outline">
                        {a.days_left < 0
                          ? `${Math.abs(a.days_left)}d overdue`
                          : a.days_left === 0
                            ? "Due today"
                            : `In ${a.days_left}d`}
                      </Badge>
                    )}
                    {a.due_date && (
                      <span className="text-[11px] font-mono-num text-[var(--muted-foreground)]">
                        {formatDateIN(a.due_date)}
                      </span>
                    )}
                    {a.snoozed_until && (
                      <span className="text-[11px] text-amber-400">
                        Snoozed until {formatDateIN(a.snoozed_until)}
                      </span>
                    )}
                  </div>
                  <p className="text-sm font-semibold">{a.title}</p>
                  <p className="text-xs text-[var(--muted-foreground)]">{a.detail}</p>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  {a.action_type === "UPDATE_ODOMETER" && a.entity_id && (
                    <Button size="sm" variant="secondary" onClick={() => openQuickAction(a)}>
                      <Gauge className="h-3.5 w-3.5" />
                      Update Odo
                    </Button>
                  )}
                  {a.action_type === "UPDATE_PUC" && a.entity_id && (
                    <Button size="sm" variant="secondary" onClick={() => openQuickAction(a)}>
                      Update PUC
                    </Button>
                  )}
                  {a.action_type === "RENEW_POLICY" && a.entity_id && (
                    <Button size="sm" variant="secondary" onClick={() => openQuickAction(a)}>
                      Renew Policy
                    </Button>
                  )}
                  <Link
                    href={a.href}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 text-xs font-medium hover:bg-[var(--muted)]"
                  >
                    View
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </Link>

                  {statusTab === "ACTIVE" && (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => void handleSnooze(a, 7)}
                        title="Snooze 7 days"
                      >
                        <AlarmClock className="h-3.5 w-3.5" />
                        7d
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => void handleSnooze(a, 30)}
                        title="Snooze 30 days"
                      >
                        30d
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        onClick={() => void handleMarkRead(a)}
                        title="Mark Read"
                        aria-label="Mark Read"
                      >
                        <Check className="h-4 w-4 text-emerald-400" />
                      </Button>
                    </>
                  )}
                  {statusTab === "SNOOZED" && (
                    <Button size="sm" variant="outline" onClick={() => void handleUnsnooze(a)}>
                      <Undo2 className="h-3.5 w-3.5" />
                      Unsnooze
                    </Button>
                  )}
                  {statusTab === "READ" && (
                    <Button size="sm" variant="outline" onClick={() => void handleMarkUnread(a)}>
                      <CheckCheck className="h-3.5 w-3.5" />
                      Mark Unread
                    </Button>
                  )}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {/* Alert Preferences Modal */}
      {prefsOpen && prefs && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-md rounded-2xl border border-[var(--border)] bg-[var(--card)] p-5 shadow-2xl">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-base font-semibold">Alert Lead Windows</h2>
              <button type="button" onClick={() => setPrefsOpen(false)} className="rounded p-1 hover:bg-[var(--muted)]">
                <X className="h-4 w-4" />
              </button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setSavingPrefs(true);
                try {
                  const updated = await updateAlertPreferences(prefs);
                  setPrefs(updated);
                  setPrefsOpen(false);
                  await load();
                } finally {
                  setSavingPrefs(false);
                }
              }}
              className="space-y-3 text-xs"
            >
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block mb-1 text-[var(--muted-foreground)]">Vehicle PUC (days)</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={prefs.puc_alert_days}
                    onChange={(e) => setPrefs({ ...prefs, puc_alert_days: Number(e.target.value || 90) })}
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                  />
                </div>
                <div>
                  <label className="block mb-1 text-[var(--muted-foreground)]">FASTag Pass (days)</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={prefs.fastag_alert_days}
                    onChange={(e) => setPrefs({ ...prefs, fastag_alert_days: Number(e.target.value || 90) })}
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                  />
                </div>
                <div>
                  <label className="block mb-1 text-[var(--muted-foreground)]">FD Maturity (days)</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={prefs.fd_alert_days}
                    onChange={(e) => setPrefs({ ...prefs, fd_alert_days: Number(e.target.value || 30) })}
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                  />
                </div>
                <div>
                  <label className="block mb-1 text-[var(--muted-foreground)]">LTCG Window (days)</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={prefs.ltcg_alert_days}
                    onChange={(e) => setPrefs({ ...prefs, ltcg_alert_days: Number(e.target.value || 60) })}
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                  />
                </div>
                <div className="col-span-2">
                  <label className="block mb-1 text-[var(--muted-foreground)]">Card Waiver Window (days)</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={prefs.cc_alert_days}
                    onChange={(e) => setPrefs({ ...prefs, cc_alert_days: Number(e.target.value || 60) })}
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                  />
                </div>
              </div>
              <label className="flex items-center gap-2 pt-1">
                <input
                  type="checkbox"
                  checked={prefs.include_credit_cards}
                  onChange={(e) => setPrefs({ ...prefs, include_credit_cards: e.target.checked })}
                />
                <span>Show credit card fee waiver pacing alerts</span>
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" onClick={() => setPrefsOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={savingPrefs}>
                  {savingPrefs ? "Saving..." : "Save Preferences"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Quick Action: Update Odometer */}
      {odoAlert && odoAlert.entity_id && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-[var(--border)] bg-[var(--card)] p-5 shadow-2xl">
            <h2 className="text-base font-semibold mb-1">Update Current Odometer</h2>
            <p className="text-xs text-[var(--muted-foreground)] mb-3">{odoAlert.title}</p>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setSubmittingAction(true);
                try {
                  await updateVehicleOdometer(odoAlert.entity_id!, {
                    odometer: Number(odoVal),
                    updated_at: getTodayIST(),
                  });
                  setOdoAlert(null);
                  await load();
                } finally {
                  setSubmittingAction(false);
                }
              }}
              className="space-y-3 text-xs"
            >
              <input
                type="number"
                step="0.1"
                inputMode="decimal"
                required
                value={odoVal}
                onChange={(e) => setOdoVal(e.target.value)}
                placeholder="Current odometer (km)"
                className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 font-mono-num"
              />
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setOdoAlert(null)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={submittingAction}>
                  {submittingAction ? "Saving..." : "Save Odometer"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Quick Action: Update PUC */}
      {pucAlert && pucAlert.entity_id && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-[var(--border)] bg-[var(--card)] p-5 shadow-2xl">
            <h2 className="text-base font-semibold mb-1">Update PUC Expiry</h2>
            <p className="text-xs text-[var(--muted-foreground)] mb-3">{pucAlert.title}</p>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setSubmittingAction(true);
                try {
                  await updateVehiclePuc(pucAlert.entity_id!, {
                    puc_expiry_date: pucDate,
                    puc_number: pucNumber.trim() || null,
                  });
                  setPucAlert(null);
                  await load();
                } finally {
                  setSubmittingAction(false);
                }
              }}
              className="space-y-3 text-xs"
            >
              <div>
                <label className="block mb-1 text-[var(--muted-foreground)]">New PUC Expiry Date</label>
                <input
                  type="date"
                  required
                  value={pucDate}
                  onChange={(e) => setPucDate(e.target.value)}
                  className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 font-mono-num"
                />
              </div>
              <div>
                <label className="block mb-1 text-[var(--muted-foreground)]">PUC Certificate # (Optional)</label>
                <input
                  value={pucNumber}
                  onChange={(e) => setPucNumber(e.target.value)}
                  className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 font-mono-num"
                />
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setPucAlert(null)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={submittingAction}>
                  {submittingAction ? "Saving..." : "Save PUC"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Quick Action: Renew Insurance */}
      {renewAlert && renewAlert.entity_id && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-[var(--border)] bg-[var(--card)] p-5 shadow-2xl">
            <h2 className="text-base font-semibold mb-1">Renew Insurance Policy</h2>
            <p className="text-xs text-[var(--muted-foreground)] mb-3">{renewAlert.title}</p>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setSubmittingAction(true);
                try {
                  await renewInsurancePolicy(renewAlert.entity_id!, {
                    renewal_date: getTodayIST(),
                    new_expiry_date: renewExpiry,
                    premium_paid: Number(renewPremium || 0),
                  });
                  setRenewAlert(null);
                  await load();
                } finally {
                  setSubmittingAction(false);
                }
              }}
              className="space-y-3 text-xs"
            >
              <div>
                <label className="block mb-1 text-[var(--muted-foreground)]">New Expiry Date</label>
                <input
                  type="date"
                  required
                  value={renewExpiry}
                  onChange={(e) => setRenewExpiry(e.target.value)}
                  className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 font-mono-num"
                />
              </div>
              <div>
                <label className="block mb-1 text-[var(--muted-foreground)]">Premium Paid (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  inputMode="decimal"
                  required
                  value={renewPremium}
                  onChange={(e) => setRenewPremium(e.target.value)}
                  className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 font-mono-num"
                />
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setRenewAlert(null)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={submittingAction}>
                  {submittingAction ? "Renewing..." : "Confirm Renewal"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AppShell>
  );
}
