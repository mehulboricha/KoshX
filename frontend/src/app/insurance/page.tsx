"use client";

import * as React from "react";
import Link from "next/link";
import {
  Car,
  CheckCircle2,
  Download,
  History,
  Pencil,
  Phone,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  UserCheck,
  X,
} from "lucide-react";
import { useGlobalFilters } from "@/components/filter-context";
import { AppShell } from "@/components/layout/app-shell";
import { useAppTheme } from "@/components/theme-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  createInsurancePolicy,
  deleteInsurancePolicy,
  exportInsuranceCsvUrl,
  fetchInsurancePolicies,
  onSwrUpdated,
  renewInsurancePolicy,
  updateInsurancePolicy,
  type InsuranceFrequency,
  type InsuranceListResponse,
  type InsurancePolicyItem,
  type InsurancePolicyType,
} from "@/lib/api";
import { formatDateIN, formatINR, formatINRCompact, getTodayIST } from "@/lib/format";
import { cn } from "@/lib/utils";

const POLICY_TYPES: Array<{ value: InsurancePolicyType; label: string }> = [
  { value: "HEALTH", label: "Health" },
  { value: "TERM_LIFE", label: "Term Life" },
  { value: "LIFE_ENDOWMENT", label: "Life / Endowment" },
  { value: "MOTOR", label: "Motor (Car / Bike)" },
  { value: "HOME", label: "Home" },
  { value: "PERSONAL_ACCIDENT", label: "Personal Accident" },
  { value: "TRAVEL", label: "Travel" },
  { value: "OTHER", label: "Other" },
];

const FREQUENCIES: Array<{ value: InsuranceFrequency; label: string }> = [
  { value: "ANNUAL", label: "Annual" },
  { value: "SEMI_ANNUAL", label: "Semi-Annual" },
  { value: "QUARTERLY", label: "Quarterly" },
  { value: "MONTHLY", label: "Monthly" },
  { value: "MULTI_YEAR", label: "Multi-Year" },
  { value: "SINGLE", label: "Single / One-Time" },
];

function stateBadge(p: InsurancePolicyItem) {
  if (p.computed_state === "EXPIRED") {
    return <Badge variant="rose">Expired {Math.abs(p.days_left)}d ago</Badge>;
  }
  if (p.computed_state === "GRACE_PERIOD") {
    return <Badge variant="rose">Grace Period ({Math.abs(p.days_left)}d past)</Badge>;
  }
  if (p.computed_state === "EXPIRING_SOON") {
    return (
      <Badge variant="amber">
        {p.days_left === 0 ? "Expires Today" : `Due in ${p.days_left}d`}
      </Badge>
    );
  }
  if (p.computed_state === "ARCHIVED") {
    return <Badge variant="outline">Archived</Badge>;
  }
  return <Badge variant="emerald">{p.days_left}d left</Badge>;
}

function addOneYearISO(isoDate: string): string {
  const parts = isoDate.split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return isoDate;
  const [y, m, d] = parts;
  const nextY = y + 1;
  const maxDay = new Date(nextY, m, 0).getDate();
  const safeD = Math.min(d, maxDay);
  return `${nextY}-${String(m).padStart(2, "0")}-${String(safeD).padStart(2, "0")}`;
}

export default function InsurancePage() {
  const { selectedHolderId } = useGlobalFilters();
  const { privacyMode } = useAppTheme();

  const [tab, setTab] = React.useState<"ACTIVE" | "ARCHIVED">("ACTIVE");
  const [policyTypeFilter, setPolicyTypeFilter] = React.useState<string>("");
  const [searchQuery, setSearchQuery] = React.useState("");
  const [debouncedQuery, setDebouncedQuery] = React.useState("");

  const [data, setData] = React.useState<InsuranceListResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [err, setErr] = React.useState<string | null>(null);
  const [expandedHistoryId, setExpandedHistoryId] = React.useState<number | null>(null);

  const [modalOpen, setModalOpen] = React.useState(false);
  const [editingPolicy, setEditingPolicy] = React.useState<InsurancePolicyItem | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [form, setForm] = React.useState({
    holder_id: "",
    vehicle_id: "",
    policy_type: "HEALTH" as InsurancePolicyType,
    policy_name: "",
    insurer: "",
    policy_number: "",
    covered_members: "",
    sum_insured: "",
    premium_amount: "",
    premium_frequency: "ANNUAL" as InsuranceFrequency,
    start_date: getTodayIST(),
    expiry_date: addOneYearISO(getTodayIST()),
    grace_period_days: "0",
    alert_days_before: "90",
    nominee_name: "",
    ncb_pct: "",
    tpa_or_helpline: "",
    status: "ACTIVE" as "ACTIVE" | "EXPIRED" | "ARCHIVED",
    notes: "",
  });

  const [renewTarget, setRenewTarget] = React.useState<InsurancePolicyItem | null>(null);
  const [renewForm, setRenewForm] = React.useState({
    renewal_date: getTodayIST(),
    new_expiry_date: "",
    premium_paid: "",
    sum_insured: "",
    ncb_pct: "",
    notes: "",
  });
  const [renewing, setRenewing] = React.useState(false);

  React.useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(searchQuery.trim()), 200);
    return () => window.clearTimeout(t);
  }, [searchQuery]);

  const load = React.useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const res = await fetchInsurancePolicies({
        status: tab,
        policy_type: policyTypeFilter || undefined,
        holder_id: selectedHolderId,
        q: debouncedQuery || undefined,
      });
      setData(res);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to load insurance policies");
    } finally {
      setLoading(false);
    }
  }, [tab, policyTypeFilter, selectedHolderId, debouncedQuery]);

  React.useEffect(() => {
    void load();
  }, [load]);

  React.useEffect(() => onSwrUpdated(["/insurance"], () => void load()), [load]);

  React.useEffect(() => {
    if (!modalOpen && !renewTarget) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setModalOpen(false);
        setRenewTarget(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [modalOpen, renewTarget]);

  const openAdd = () => {
    setEditingPolicy(null);
    const today = getTodayIST();
    setForm({
      holder_id: selectedHolderId ? String(selectedHolderId) : "",
      vehicle_id: "",
      policy_type: "HEALTH",
      policy_name: "",
      insurer: "",
      policy_number: "",
      covered_members: "",
      sum_insured: "",
      premium_amount: "",
      premium_frequency: "ANNUAL",
      start_date: today,
      expiry_date: addOneYearISO(today),
      grace_period_days: "0",
      alert_days_before: "90",
      nominee_name: "",
      ncb_pct: "",
      tpa_or_helpline: "",
      status: "ACTIVE",
      notes: "",
    });
    setModalOpen(true);
  };

  const openEdit = (p: InsurancePolicyItem) => {
    setEditingPolicy(p);
    setForm({
      holder_id: p.holder_id ? String(p.holder_id) : "",
      vehicle_id: p.vehicle_id ? String(p.vehicle_id) : "",
      policy_type: p.policy_type,
      policy_name: p.policy_name,
      insurer: p.insurer,
      policy_number: p.policy_number,
      covered_members: p.covered_members ?? "",
      sum_insured: String(p.sum_insured),
      premium_amount: String(p.premium_amount),
      premium_frequency: p.premium_frequency,
      start_date: p.start_date,
      expiry_date: p.expiry_date,
      grace_period_days: String(p.grace_period_days),
      alert_days_before: String(p.alert_days_before),
      nominee_name: p.nominee_name ?? "",
      ncb_pct: p.ncb_pct !== null ? String(p.ncb_pct) : "",
      tpa_or_helpline: p.tpa_or_helpline ?? "",
      status: p.status,
      notes: p.notes ?? "",
    });
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErr(null);
    try {
      const payload = {
        holder_id: form.holder_id ? Number(form.holder_id) : null,
        vehicle_id: form.vehicle_id ? Number(form.vehicle_id) : null,
        policy_type: form.policy_type,
        policy_name: form.policy_name.trim(),
        insurer: form.insurer.trim(),
        policy_number: form.policy_number.trim(),
        covered_members: form.covered_members.trim() || null,
        sum_insured: Number(form.sum_insured || 0),
        premium_amount: Number(form.premium_amount || 0),
        premium_frequency: form.premium_frequency,
        start_date: form.start_date,
        expiry_date: form.expiry_date,
        grace_period_days: Number(form.grace_period_days || 0),
        alert_days_before: Number(form.alert_days_before || 90),
        nominee_name: form.nominee_name.trim() || null,
        ncb_pct: form.ncb_pct.trim() ? Number(form.ncb_pct) : null,
        tpa_or_helpline: form.tpa_or_helpline.trim() || null,
        status: form.status,
        notes: form.notes.trim() || null,
      };
      if (editingPolicy) {
        await updateInsurancePolicy(editingPolicy.id, payload);
      } else {
        await createInsurancePolicy(payload);
      }
      setModalOpen(false);
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to save policy");
    } finally {
      setSaving(false);
    }
  };

  const openRenew = (p: InsurancePolicyItem) => {
    setRenewTarget(p);
    setRenewForm({
      renewal_date: getTodayIST(),
      new_expiry_date: addOneYearISO(p.expiry_date),
      premium_paid: String(p.premium_amount),
      sum_insured: String(p.sum_insured),
      ncb_pct: p.ncb_pct !== null ? String(p.ncb_pct) : "",
      notes: "",
    });
  };

  const handleRenew = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renewTarget) return;
    setRenewing(true);
    setErr(null);
    try {
      await renewInsurancePolicy(renewTarget.id, {
        renewal_date: renewForm.renewal_date,
        new_expiry_date: renewForm.new_expiry_date,
        premium_paid: Number(renewForm.premium_paid || 0),
        sum_insured: renewForm.sum_insured ? Number(renewForm.sum_insured) : null,
        ncb_pct: renewForm.ncb_pct.trim() ? Number(renewForm.ncb_pct) : null,
        notes: renewForm.notes.trim() || null,
      });
      setRenewTarget(null);
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to renew policy");
    } finally {
      setRenewing(false);
    }
  };

  const handleDelete = async (p: InsurancePolicyItem) => {
    if (!window.confirm(`Delete insurance policy "${p.policy_name}"?`)) return;
    try {
      await deleteInsurancePolicy(p.id);
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to delete policy");
    }
  };

  const kpis = data?.kpis;
  const policies = data?.policies ?? [];

  return (
    <AppShell onDataMutated={() => void load()}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight">Insurance Vault</h1>
            <Badge variant="outline">Isolated Tracker</Badge>
          </div>
          <p className="text-xs text-[var(--muted-foreground)]">
            Health, Term Life, Motor &amp; family policies with renewal alerts (excluded from Net Worth &amp; Tax)
          </p>
        </div>
        <div className="flex items-center gap-2">
          <a
            href={exportInsuranceCsvUrl()}
            className="inline-flex h-9 md:h-8 items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 text-xs font-medium hover:bg-[var(--muted)] transition-colors"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </a>
          <Button size="sm" onClick={openAdd}>
            <Plus className="h-3.5 w-3.5" />
            Add Policy
          </Button>
        </div>
      </div>

      {err && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-400">
          {err}
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3">
        <Card>
          <CardContent className="p-3.5 sm:p-4">
            <p className="text-[11px] text-[var(--muted-foreground)]">Active Policies</p>
            <p className="mt-1 text-lg sm:text-2xl font-bold font-mono-num">{kpis?.active_count ?? 0}</p>
            <p className="mt-1 text-[11px] text-[var(--muted-foreground)]">
              {kpis?.expiring_90d_count ? (
                <span className="text-amber-400 font-medium">{kpis.expiring_90d_count} expiring within 90d</span>
              ) : (
                "All renewals on track"
              )}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3.5 sm:p-4">
            <p className="text-[11px] text-[var(--muted-foreground)]">Annualized Premium</p>
            <p className={cn("mt-1 text-lg sm:text-2xl font-bold font-mono-num truncate", privacyMode && "privacy-blur")}>
              {formatINR(kpis?.annualized_premium ?? 0)}
            </p>
            <p className="mt-1 text-[11px] text-[var(--muted-foreground)]">Across active policies</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3.5 sm:p-4">
            <p className="text-[11px] text-[var(--muted-foreground)]">Health Cover Total</p>
            <p className={cn("mt-1 text-lg sm:text-2xl font-bold font-mono-num text-emerald-500 truncate", privacyMode && "privacy-blur")}>
              {formatINRCompact(kpis?.health_cover_total ?? 0)}
            </p>
            <p className="mt-1 text-[11px] text-[var(--muted-foreground)]">Sum insured (Health)</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3.5 sm:p-4">
            <p className="text-[11px] text-[var(--muted-foreground)]">Term Life Cover</p>
            <p className={cn("mt-1 text-lg sm:text-2xl font-bold font-mono-num text-sky-400 truncate", privacyMode && "privacy-blur")}>
              {formatINRCompact(kpis?.term_cover_total ?? 0)}
            </p>
            <p className="mt-1 text-[11px] text-[var(--muted-foreground)]">Sum assured (Term)</p>
          </CardContent>
        </Card>
      </div>

      {/* Tabs & Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setTab("ACTIVE")}
            className={cn(
              "rounded-lg px-3 py-1.5 text-xs font-medium border transition-colors select-none",
              tab === "ACTIVE"
                ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-400"
                : "border-[var(--border)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
            )}
          >
            Active ({kpis?.active_count ?? 0})
          </button>
          <button
            type="button"
            onClick={() => setTab("ARCHIVED")}
            className={cn(
              "rounded-lg px-3 py-1.5 text-xs font-medium border transition-colors select-none",
              tab === "ARCHIVED"
                ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-400"
                : "border-[var(--border)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
            )}
          >
            Archived / Expired ({kpis?.archived_count ?? 0})
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--muted-foreground)]" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search policy, insurer, #..."
              className="h-8 rounded-lg border border-[var(--border)] bg-[var(--background)] pl-8 pr-3 text-xs outline-none focus:border-emerald-500"
            />
          </div>
          <select
            value={policyTypeFilter}
            onChange={(e) => setPolicyTypeFilter(e.target.value)}
            className="h-8 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs outline-none focus:border-emerald-500"
          >
            <option value="">All Types</option>
            {POLICY_TYPES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Policies List */}
      {loading && !data ? (
        <Card>
          <CardContent className="p-8 text-center text-xs text-[var(--muted-foreground)]">
            Loading insurance policies...
          </CardContent>
        </Card>
      ) : policies.length === 0 ? (
        <Card>
          <CardContent className="p-10 text-center space-y-2">
            <ShieldCheck className="mx-auto h-8 w-8 text-[var(--muted-foreground)]" />
            <p className="text-sm font-medium">No insurance policies found</p>
            <p className="text-xs text-[var(--muted-foreground)]">
              Add your Health, Term Life, or Motor policies to track renewals and expiry alerts.
            </p>
            <Button size="sm" onClick={openAdd} className="mt-2">
              <Plus className="h-3.5 w-3.5" />
              Add First Policy
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          {policies.map((p) => (
            <Card key={p.id} className="cv-auto">
              <CardContent className="p-4 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="outline">{p.policy_type.replace(/_/g, " ")}</Badge>
                      {stateBadge(p)}
                      {p.holder_name && <Badge variant="outline">{p.holder_name}</Badge>}
                      {p.vehicle_id && (
                        <Link
                          href={`/vehicles/${p.vehicle_id}`}
                          className="inline-flex items-center gap-1 rounded-full border border-sky-500/40 bg-sky-500/10 px-2 py-0.5 text-[10px] font-medium text-sky-400 hover:bg-sky-500/20"
                        >
                          <Car className="h-3 w-3" />
                          {p.vehicle_name} ({p.vehicle_registration_no})
                        </Link>
                      )}
                    </div>
                    <h3 className="text-sm font-semibold truncate">{p.policy_name}</h3>
                    <p className="text-xs text-[var(--muted-foreground)]">
                      {p.insurer}
                      {p.policy_number ? (
                        <>
                          {" · "}
                          <span className="font-mono-num select-text">#{p.policy_number}</span>
                        </>
                      ) : null}
                    </p>
                  </div>

                  <div className="flex items-center gap-1">
                    <Button size="sm" variant="outline" onClick={() => openRenew(p)} title="Renew Policy">
                      <RefreshCw className="h-3.5 w-3.5" />
                      Renew
                    </Button>
                    <Button size="icon" variant="ghost" onClick={() => openEdit(p)} aria-label="Edit Policy">
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button size="icon" variant="ghost" onClick={() => handleDelete(p)} aria-label="Delete Policy">
                      <Trash2 className="h-3.5 w-3.5 text-rose-400" />
                    </Button>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2 rounded-lg border border-[var(--border)] bg-[var(--background)]/60 p-2.5 text-xs">
                  <div>
                    <p className="text-[10px] text-[var(--muted-foreground)]">
                      {p.policy_type === "MOTOR" ? "IDV / Cover" : "Sum Insured"}
                    </p>
                    <p className={cn("font-mono-num font-semibold", privacyMode && "privacy-blur")}>
                      {formatINR(p.sum_insured)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[10px] text-[var(--muted-foreground)]">
                      Premium ({p.premium_frequency.replace(/_/g, " ")})
                    </p>
                    <p className={cn("font-mono-num font-semibold", privacyMode && "privacy-blur")}>
                      {formatINR(p.premium_amount)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[10px] text-[var(--muted-foreground)]">Expiry Date</p>
                    <p className="font-mono-num font-semibold">{formatDateIN(p.expiry_date)}</p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[var(--muted-foreground)]">
                  {p.covered_members && <span>Members: {p.covered_members}</span>}
                  {p.nominee_name && (
                    <span className="inline-flex items-center gap-1">
                      <UserCheck className="h-3 w-3 text-emerald-400" />
                      Nominee: {p.nominee_name}
                    </span>
                  )}
                  {p.ncb_pct !== null && <span>NCB: {p.ncb_pct}%</span>}
                  {p.tpa_or_helpline && (
                    <span className="inline-flex items-center gap-1">
                      <Phone className="h-3 w-3" />
                      {p.tpa_or_helpline}
                    </span>
                  )}
                  {p.renewals.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setExpandedHistoryId(expandedHistoryId === p.id ? null : p.id)}
                      className="inline-flex items-center gap-1 text-emerald-400 hover:underline"
                    >
                      <History className="h-3 w-3" />
                      {p.renewals.length} Renewal{p.renewals.length > 1 ? "s" : ""}
                    </button>
                  )}
                </div>

                {p.notes && (
                  <p className="text-[11px] text-[var(--muted-foreground)] border-t border-[var(--border)] pt-2">
                    {p.notes}
                  </p>
                )}

                {expandedHistoryId === p.id && p.renewals.length > 0 && (
                  <div className="border-t border-[var(--border)] pt-2 space-y-1">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
                      Renewal History
                    </p>
                    {p.renewals.map((r) => (
                      <div
                        key={r.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded border border-[var(--border)] px-2.5 py-1.5 text-[11px]"
                      >
                        <span className="font-mono-num">
                          {formatDateIN(r.renewal_date)} → {formatDateIN(r.new_expiry_date)}
                        </span>
                        <span className={cn("font-mono-num font-medium", privacyMode && "privacy-blur")}>
                          Paid {formatINR(r.premium_paid)}
                          {r.ncb_pct !== null ? ` · NCB ${r.ncb_pct}%` : ""}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {/* Add / Edit Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 overflow-y-auto">
          <div className="w-full max-w-2xl rounded-2xl border border-[var(--border)] bg-[var(--card)] p-5 shadow-2xl my-8">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-base font-semibold">
                {editingPolicy ? "Edit Insurance Policy" : "Add Insurance Policy"}
              </h2>
              <button type="button" onClick={() => setModalOpen(false)} className="rounded p-1 hover:bg-[var(--muted)]">
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSave} className="space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block mb-1 text-[var(--muted-foreground)]">Policy Type</label>
                  <select
                    value={form.policy_type}
                    onChange={(e) => setForm({ ...form, policy_type: e.target.value as InsurancePolicyType })}
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5"
                  >
                    {POLICY_TYPES.map((t) => (
                      <option key={t.value} value={t.value}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block mb-1 text-[var(--muted-foreground)]">PAN Holder (Optional)</label>
                  <select
                    value={form.holder_id}
                    onChange={(e) => setForm({ ...form, holder_id: e.target.value })}
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5"
                  >
                    <option value="">Family / Unassigned</option>
                    {(data?.holders ?? []).map((h) => (
                      <option key={h.id} value={h.id}>
                        {h.name} ({h.pan})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block mb-1 text-[var(--muted-foreground)]">Policy Name *</label>
                  <input
                    required
                    value={form.policy_name}
                    onChange={(e) => setForm({ ...form, policy_name: e.target.value })}
                    placeholder="e.g. HDFC Ergo Optima Secure"
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5"
                  />
                </div>
                <div>
                  <label className="block mb-1 text-[var(--muted-foreground)]">Insurer *</label>
                  <input
                    required
                    value={form.insurer}
                    onChange={(e) => setForm({ ...form, insurer: e.target.value })}
                    placeholder="e.g. HDFC ERGO"
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5"
                  />
                </div>
                <div>
                  <label className="block mb-1 text-[var(--muted-foreground)]">Policy Number</label>
                  <input
                    value={form.policy_number}
                    onChange={(e) => setForm({ ...form, policy_number: e.target.value })}
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                  />
                </div>
                <div>
                  <label className="block mb-1 text-[var(--muted-foreground)]">Link Vehicle (Optional)</label>
                  <select
                    value={form.vehicle_id}
                    onChange={(e) => setForm({ ...form, vehicle_id: e.target.value })}
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5"
                  >
                    <option value="">None</option>
                    {(data?.vehicles ?? []).map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name} ({v.registration_no})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block mb-1 text-[var(--muted-foreground)]">Sum Insured / IDV (₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    inputMode="decimal"
                    value={form.sum_insured}
                    onChange={(e) => setForm({ ...form, sum_insured: e.target.value })}
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block mb-1 text-[var(--muted-foreground)]">Premium (₹)</label>
                    <input
                      type="number"
                      step="0.01"
                      inputMode="decimal"
                      value={form.premium_amount}
                      onChange={(e) => setForm({ ...form, premium_amount: e.target.value })}
                      className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                    />
                  </div>
                  <div>
                    <label className="block mb-1 text-[var(--muted-foreground)]">Frequency</label>
                    <select
                      value={form.premium_frequency}
                      onChange={(e) => setForm({ ...form, premium_frequency: e.target.value as InsuranceFrequency })}
                      className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2"
                    >
                      {FREQUENCIES.map((f) => (
                        <option key={f.value} value={f.value}>
                          {f.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block mb-1 text-[var(--muted-foreground)]">Start Date *</label>
                  <input
                    type="date"
                    required
                    value={form.start_date}
                    onChange={(e) => setForm({ ...form, start_date: e.target.value })}
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                  />
                </div>
                <div>
                  <label className="block mb-1 text-[var(--muted-foreground)]">Expiry Date *</label>
                  <input
                    type="date"
                    required
                    value={form.expiry_date}
                    onChange={(e) => setForm({ ...form, expiry_date: e.target.value })}
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                  />
                </div>
                <div>
                  <label className="block mb-1 text-[var(--muted-foreground)]">Covered Members</label>
                  <input
                    value={form.covered_members}
                    onChange={(e) => setForm({ ...form, covered_members: e.target.value })}
                    placeholder="e.g. Self, Spouse, Parents"
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5"
                  />
                </div>
                <div>
                  <label className="block mb-1 text-[var(--muted-foreground)]">Nominee Name</label>
                  <input
                    value={form.nominee_name}
                    onChange={(e) => setForm({ ...form, nominee_name: e.target.value })}
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5"
                  />
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block mb-1 text-[var(--muted-foreground)]">Alert (Days)</label>
                    <input
                      type="number"
                      inputMode="numeric"
                      value={form.alert_days_before}
                      onChange={(e) => setForm({ ...form, alert_days_before: e.target.value })}
                      className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                    />
                  </div>
                  <div>
                    <label className="block mb-1 text-[var(--muted-foreground)]">Grace (Days)</label>
                    <input
                      type="number"
                      inputMode="numeric"
                      value={form.grace_period_days}
                      onChange={(e) => setForm({ ...form, grace_period_days: e.target.value })}
                      className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                    />
                  </div>
                  <div>
                    <label className="block mb-1 text-[var(--muted-foreground)]">NCB %</label>
                    <input
                      type="number"
                      step="0.5"
                      inputMode="decimal"
                      value={form.ncb_pct}
                      onChange={(e) => setForm({ ...form, ncb_pct: e.target.value })}
                      className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                    />
                  </div>
                </div>
                <div>
                  <label className="block mb-1 text-[var(--muted-foreground)]">TPA / Helpline / Agent</label>
                  <input
                    value={form.tpa_or_helpline}
                    onChange={(e) => setForm({ ...form, tpa_or_helpline: e.target.value })}
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5"
                  />
                </div>
              </div>

              {editingPolicy && (
                <div>
                  <label className="block mb-1 text-[var(--muted-foreground)]">Status</label>
                  <select
                    value={form.status}
                    onChange={(e) => setForm({ ...form, status: e.target.value as "ACTIVE" | "EXPIRED" | "ARCHIVED" })}
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5"
                  >
                    <option value="ACTIVE">Active</option>
                    <option value="EXPIRED">Expired</option>
                    <option value="ARCHIVED">Archived</option>
                  </select>
                </div>
              )}

              <div>
                <label className="block mb-1 text-[var(--muted-foreground)]">Notes</label>
                <textarea
                  rows={2}
                  value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] p-2.5"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" onClick={() => setModalOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={saving}>
                  {saving ? "Saving..." : editingPolicy ? "Update Policy" : "Create Policy"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Renew Modal */}
      {renewTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-md rounded-2xl border border-[var(--border)] bg-[var(--card)] p-5 shadow-2xl">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-base font-semibold">Renew Policy</h2>
              <button type="button" onClick={() => setRenewTarget(null)} className="rounded p-1 hover:bg-[var(--muted)]">
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-[var(--muted-foreground)] mb-4">
              {renewTarget.policy_name} ({renewTarget.insurer})
            </p>
            <form onSubmit={handleRenew} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block mb-1 text-[var(--muted-foreground)]">Renewal Date</label>
                  <input
                    type="date"
                    required
                    value={renewForm.renewal_date}
                    onChange={(e) => setRenewForm({ ...renewForm, renewal_date: e.target.value })}
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                  />
                </div>
                <div>
                  <label className="block mb-1 text-[var(--muted-foreground)]">New Expiry Date</label>
                  <input
                    type="date"
                    required
                    value={renewForm.new_expiry_date}
                    onChange={(e) => setRenewForm({ ...renewForm, new_expiry_date: e.target.value })}
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                  />
                </div>
                <div>
                  <label className="block mb-1 text-[var(--muted-foreground)]">Premium Paid (₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    inputMode="decimal"
                    required
                    value={renewForm.premium_paid}
                    onChange={(e) => setRenewForm({ ...renewForm, premium_paid: e.target.value })}
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                  />
                </div>
                <div>
                  <label className="block mb-1 text-[var(--muted-foreground)]">Sum Insured / IDV (₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    inputMode="decimal"
                    value={renewForm.sum_insured}
                    onChange={(e) => setRenewForm({ ...renewForm, sum_insured: e.target.value })}
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                  />
                </div>
              </div>
              {renewTarget.policy_type === "MOTOR" && (
                <div>
                  <label className="block mb-1 text-[var(--muted-foreground)]">Updated NCB %</label>
                  <input
                    type="number"
                    step="0.5"
                    inputMode="decimal"
                    value={renewForm.ncb_pct}
                    onChange={(e) => setRenewForm({ ...renewForm, ncb_pct: e.target.value })}
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                  />
                </div>
              )}
              <div>
                <label className="block mb-1 text-[var(--muted-foreground)]">Notes</label>
                <input
                  value={renewForm.notes}
                  onChange={(e) => setRenewForm({ ...renewForm, notes: e.target.value })}
                  className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" onClick={() => setRenewTarget(null)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={renewing}>
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {renewing ? "Renewing..." : "Confirm Renewal"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AppShell>
  );
}
