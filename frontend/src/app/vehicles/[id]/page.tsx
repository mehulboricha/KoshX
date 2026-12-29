"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  Download,
  Gauge,
  Pencil,
  Pin,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
  Wrench,
  X,
} from "lucide-react";
import { EChartBox } from "@/components/charts/echart-box";
import { AppShell } from "@/components/layout/app-shell";
import { useAppTheme } from "@/components/theme-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  addFastagLog,
  addFuelLog,
  addServiceVisit,
  addVehicleAccessory,
  addVehicleNote,
  addVehicleReimbursement,
  createVehicleServiceRule,
  deleteFastagLog,
  deleteFuelLog,
  deleteServiceVisit,
  deleteVehicle,
  deleteVehicleAccessory,
  deleteVehicleNote,
  deleteVehicleReimbursement,
  deleteVehicleServiceRule,
  fetchVehicleDetail,
  updateFastagLog,
  updateFuelLog,
  updateServiceVisit,
  updateVehicle,
  updateVehicleAccessory,
  updateVehicleNote,
  updateVehicleOdometer,
  updateVehiclePuc,
  updateVehicleReimbursement,
  uploadVehicleFuelCsv,
  type VehicleDetailResponse,
} from "@/lib/api";
import { formatDateIN, formatINR, getTodayIST } from "@/lib/format";
import { useUserPreferences } from "@/lib/user-prefs";
import { getComponentOptionMap, getVehicleComponents } from "@/lib/vehicle-components";
import { cn } from "@/lib/utils";

type TabKey = "fuel" | "fastag" | "maintenance" | "accessories" | "recoveries" | "notes";
const VALID_TABS = new Set<TabKey>(["fuel", "fastag", "maintenance", "accessories", "recoveries", "notes"]);

export default function VehicleDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const vehicleId = Number(params.id);
  const { privacyMode } = useAppTheme();
  const blur = privacyMode ? "privacy-blur" : "";

  const urlTab = searchParams.get("tab") as TabKey | null;
  const tab: TabKey = urlTab && VALID_TABS.has(urlTab) ? urlTab : "fuel";
  const setTab = (next: TabKey) => {
    const sp = new URLSearchParams(searchParams.toString());
    sp.set("tab", next);
    router.replace(`${pathname}?${sp.toString()}`, { scroll: false });
  };

  const { prefs, updatePrefs } = useUserPreferences();
  const componentOptions = React.useMemo(
    () => [{ key: "", label: "None / General" }, ...getVehicleComponents(prefs)],
    [prefs],
  );
  const componentOptionMap = React.useMemo(() => getComponentOptionMap(prefs), [prefs]);
  const [detail, setDetail] = React.useState<VehicleDetailResponse | null>(null);
  const summaryMode = prefs.veh_summary_mode ?? "yearly";
  const [warnings, setWarnings] = React.useState<string[]>([]);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  const [fuelSearch, setFuelSearch] = React.useState("");
  const [svcSearch, setSvcSearch] = React.useState("");

  // Edit Vehicle Modal
  const [editVehicleOpen, setEditVehicleOpen] = React.useState(false);
  const [odoModalOpen, setOdoModalOpen] = React.useState(false);
  const [odoInput, setOdoInput] = React.useState("");
  const [odoDateInput, setOdoDateInput] = React.useState(getTodayIST());
  const [pucModalOpen, setPucModalOpen] = React.useState(false);
  const [pucDateInput, setPucDateInput] = React.useState(getTodayIST());
  const [pucNumInput, setPucNumInput] = React.useState("");
  const [ruleModalOpen, setRuleModalOpen] = React.useState(false);

  React.useEffect(() => {
    if (!editVehicleOpen && !odoModalOpen && !pucModalOpen && !ruleModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setEditVehicleOpen(false);
        setOdoModalOpen(false);
        setPucModalOpen(false);
        setRuleModalOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editVehicleOpen, odoModalOpen, pucModalOpen, ruleModalOpen]);
  const [ruleForm, setRuleForm] = React.useState({
    component_key: "engine_oil",
    label: "Engine Oil",
    interval_km: "10000",
    interval_months: "12",
    alert_days_before: "90",
    alert_km_before: "1000",
  });
  const [vForm, setVForm] = React.useState({
    name: "",
    registration_no: "",
    make: "",
    model: "",
    year: "",
    fuel_type: "PETROL",
    tank_capacity: "",
    purchase_date: "",
    purchase_odometer: "0",
    is_archived: false,
  });

  // Confirm-to-Delete state
  const [confirmDelete, setConfirmDelete] = React.useState<
    | { kind: "vehicle"; label: string }
    | { kind: "fuel"; id: number; label: string }
    | { kind: "fastag"; id: number; label: string }
    | { kind: "service"; id: number; label: string }
    | { kind: "accessory"; id: number; label: string }
    | { kind: "reimbursement"; id: number; label: string }
    | { kind: "note"; id: number; label: string }
    | null
  >(null);

  React.useEffect(() => {
    if (!editVehicleOpen && !confirmDelete) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (confirmDelete) setConfirmDelete(null);
      else if (editVehicleOpen) setEditVehicleOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editVehicleOpen, confirmDelete]);

  // Fuel add/edit
  const [editingFuelId, setEditingFuelId] = React.useState<number | null>(null);
  const [fuelForm, setFuelForm] = React.useState({
    date: getTodayIST(),
    odometer: "",
    total_cost: "",
    litres: "",
    price_per_litre: "",
    is_full_tank: true,
    missed_previous_fill: false,
    notes: "",
  });

  // FASTag add/edit
  const [editingFtId, setEditingFtId] = React.useState<number | null>(null);
  const [ftForm, setFtForm] = React.useState({
    date: getTodayIST(),
    entry_type: "TOLL",
    description: "",
    amount: "",
    pass_expiry_date: "",
    notes: "",
  });

  // Service visit add/edit
  const [editingSvcId, setEditingSvcId] = React.useState<number | null>(null);
  const [svcForm, setSvcForm] = React.useState({
    date: getTodayIST(),
    odometer: "",
    title: "",
    workshop: "",
    notes: "",
  });
  const [svcItems, setSvcItems] = React.useState<
    Array<{ component_key: string; item_type: string; description: string; amount: string }>
  >([{ component_key: "engine_oil", item_type: "PART", description: "", amount: "" }]);

  // Accessory add/edit
  const [editingAccId, setEditingAccId] = React.useState<number | null>(null);
  const [accForm, setAccForm] = React.useState({
    item_name: "",
    date: getTodayIST(),
    amount: "",
    category: "",
    notes: "",
  });

  // Reimbursement add/edit
  const [editingReimbId, setEditingReimbId] = React.useState<number | null>(null);
  const [reimbForm, setReimbForm] = React.useState({
    date: getTodayIST(),
    payer_name: "",
    description: "",
    amount: "",
    notes: "",
  });

  // Note add/edit
  const [editingNoteId, setEditingNoteId] = React.useState<number | null>(null);
  const [noteForm, setNoteForm] = React.useState({
    title: "",
    tag: "General",
    content: "",
    is_pinned: false,
  });

  const [csvPreview, setCsvPreview] = React.useState<{
    file: File;
    parsed_count: number;
    errors: string[];
  } | null>(null);

  const load = React.useCallback(async () => {
    if (!Number.isFinite(vehicleId)) return;
    try {
      setDetail(await fetchVehicleDetail(vehicleId));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to load vehicle");
    }
  }, [vehicleId]);

  React.useEffect(() => {
    load();
  }, [load]);

  const fuelComputedHint = React.useMemo(() => {
    const c = Number(fuelForm.total_cost);
    const l = Number(fuelForm.litres);
    const p = Number(fuelForm.price_per_litre);
    if (c > 0 && l > 0 && !fuelForm.price_per_litre) return `Calc Price/L: ₹${(c / l).toFixed(2)}`;
    if (c > 0 && p > 0 && !fuelForm.litres) return `Calc Litres: ${(c / p).toFixed(3)} L`;
    if (l > 0 && p > 0 && !fuelForm.total_cost) return `Calc Total Cost: ₹${(l * p).toFixed(2)}`;
    return "Enter any 2 of Total Cost, Litres, and Price/L (leave the 3rd blank to auto-calculate)";
  }, [fuelForm.total_cost, fuelForm.litres, fuelForm.price_per_litre]);

  const openEditVehicle = () => {
    if (!detail) return;
    const vh = detail.vehicle;
    setVForm({
      name: vh.name,
      registration_no: vh.registration_no,
      make: vh.make,
      model: vh.model,
      year: vh.year !== null ? String(vh.year) : "",
      fuel_type: vh.fuel_type,
      tank_capacity: vh.tank_capacity !== null ? String(vh.tank_capacity) : "",
      purchase_date: vh.purchase_date ?? "",
      purchase_odometer: String(vh.purchase_odometer),
      is_archived: vh.is_archived,
    });
    setEditVehicleOpen(true);
  };

  const handleFuelCsv = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const json = await uploadVehicleFuelCsv(vehicleId, file, true);
      setCsvPreview({ file, parsed_count: json.parsed_count, errors: json.errors ?? [] });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to parse CSV");
    } finally {
      e.target.value = "";
    }
  };

  const commitFuelCsv = async () => {
    if (!csvPreview) return;
    try {
      await uploadVehicleFuelCsv(vehicleId, csvPreview.file, false);
      setCsvPreview(null);
      await load();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to import CSV");
    }
  };

  const chartOption = React.useMemo(() => {
    const pts = detail?.monthly_chart ?? [];
    return {
      tooltip: { trigger: "axis" as const },
      legend: { top: 0, textStyle: { fontSize: 11 } },
      grid: { left: 48, right: 48, top: 34, bottom: 26 },
      xAxis: { type: "category" as const, data: pts.map((p) => p.year_month), axisLabel: { fontSize: 10 } },
      yAxis: [
        { type: "value" as const, axisLabel: { fontSize: 10, formatter: (v: number) => `${v} km` } },
        { type: "value" as const, axisLabel: { fontSize: 10, formatter: (v: number) => `${v} km/L` } },
      ],
      series: [
        { name: "Distance (km)", type: "bar" as const, data: pts.map((p) => p.distance_km), itemStyle: { color: "#3b82f6", borderRadius: [4, 4, 0, 0] } },
        { name: "Mileage (km/L)", type: "line" as const, yAxisIndex: 1, smooth: true, data: pts.map((p) => p.mileage_kmpl), itemStyle: { color: "#10b981" } },
      ],
    };
  }, [detail?.monthly_chart]);

  const spendBreakdownOption = React.useMemo(() => {
    const t = detail?.totals;
    if (!t) return null;
    const items = [
      { name: "Fuel", value: t.fuel_total, color: "#3b82f6" },
      { name: "Maintenance", value: t.maintenance_total, color: "#f59e0b" },
      { name: "FASTag", value: t.fastag_total, color: "#8b5cf6" },
      { name: "Accessories", value: t.accessories_total, color: "#10b981" },
      { name: "Recovered", value: t.reimbursements_total, color: "#06b6d4" },
    ];
    return {
      tooltip: {
        trigger: "axis" as const,
        axisPointer: { type: "shadow" as const },
        formatter: (params: unknown) => {
          const arr = Array.isArray(params) ? params : [];
          if (!arr.length) return "";
          const idx = (arr[0] as { dataIndex?: number }).dataIndex ?? 0;
          const it = items[idx];
          if (!it) return "";
          return `${it.name}: <b>${privacyMode ? "•••••" : formatINR(it.value)}</b>`;
        },
      },
      grid: { left: 90, right: 24, top: 14, bottom: 24 },
      xAxis: {
        type: "value" as const,
        axisLabel: { fontSize: 10, formatter: (v: number) => (privacyMode ? "•••" : formatINR(v)) },
      },
      yAxis: {
        type: "category" as const,
        data: items.map((i) => i.name),
        axisLabel: { fontSize: 11 },
      },
      series: [
        {
          type: "bar" as const,
          data: items.map((i) => ({ value: i.value, itemStyle: { color: i.color, borderRadius: [0, 4, 4, 0] } })),
        },
      ],
    };
  }, [detail?.totals, privacyMode]);

  const v = detail?.vehicle;
  const tot = detail?.totals;
  const summaryBuckets = detail?.fuel_summaries?.[summaryMode] ?? [];

  const filteredFuelLogs = React.useMemo(() => {
    const rows = detail?.fuel_logs ?? [];
    const q = fuelSearch.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (f) =>
        f.date.includes(q) ||
        formatDateIN(f.date).toLowerCase().includes(q) ||
        String(f.year).includes(q) ||
        f.fy.toLowerCase().includes(q) ||
        (f.notes ?? "").toLowerCase().includes(q),
    );
  }, [detail?.fuel_logs, fuelSearch]);

  const filteredServiceVisits = React.useMemo(() => {
    const rows = detail?.service_visits ?? [];
    const q = svcSearch.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (sv) =>
        sv.title.toLowerCase().includes(q) ||
        (sv.workshop ?? "").toLowerCase().includes(q) ||
        (sv.notes ?? "").toLowerCase().includes(q) ||
        sv.date.includes(q) ||
        sv.line_items.some(
          (li) =>
            li.description.toLowerCase().includes(q) ||
            (li.component_key ?? "").toLowerCase().includes(q),
        ),
    );
  }, [detail?.service_visits, svcSearch]);

  return (
    <AppShell onDataMutated={load}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <Link href="/vehicles">
            <Button size="sm" variant="outline">
              <ArrowLeft className="h-3.5 w-3.5" />
              Garage
            </Button>
          </Link>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-lg font-semibold">{v?.name ?? "Vehicle"}</h1>
              {v && <Badge variant="outline" className="font-mono-num">{v.registration_no}</Badge>}
              {v && <Badge variant="emerald">{v.fuel_type}</Badge>}
              {v?.is_archived && <Badge variant="outline">Archived</Badge>}
            </div>
            <p className="text-xs text-[var(--muted-foreground)]">
              {v?.make} {v?.model}{v?.year ? ` (${v.year})` : ""} &bull; Live Odo:{" "}
              <strong className="font-mono-num text-[var(--foreground)]">{detail?.live_odometer?.toLocaleString("en-IN") ?? 0} km</strong>
              {v?.purchase_date ? ` • Bought ${formatDateIN(v.purchase_date)}` : ""}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setOdoInput(String(detail?.live_odometer ?? 0));
              setOdoDateInput(getTodayIST());
              setOdoModalOpen(true);
            }}
          >
            <Gauge className="h-3.5 w-3.5" />
            Update Odo
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setPucDateInput(v?.puc_expiry_date ?? getTodayIST());
              setPucNumInput(v?.puc_number ?? "");
              setPucModalOpen(true);
            }}
          >
            Update PUC
          </Button>
          <Button size="sm" variant="outline" onClick={openEditVehicle}>
            <Pencil className="h-3.5 w-3.5" />
            Edit Vehicle
          </Button>
          <a href={`/api/vehicles/${vehicleId}/export-csv`}>
            <Button size="sm" variant="outline">
              <Download className="h-3.5 w-3.5" />
              Fuel CSV
            </Button>
          </a>
          <a href={`/api/vehicles/${vehicleId}/export-service-csv`}>
            <Button size="sm" variant="outline">
              <Download className="h-3.5 w-3.5" />
              Service CSV
            </Button>
          </a>
          <label className="cursor-pointer">
            <input type="file" accept=".csv" className="hidden" onChange={handleFuelCsv} />
            <span className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--background)] px-3 text-xs font-medium hover:bg-[var(--muted)]">
              <Upload className="h-3.5 w-3.5" />
              Import Fuel CSV
            </span>
          </label>
          <Button
            size="sm"
            variant="outline"
            className="text-rose-500 border-rose-500/30 hover:bg-rose-500/10"
            onClick={() => v && setConfirmDelete({ kind: "vehicle", label: `${v.name} (${v.registration_no})` })}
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
            <span>
              Dry-run parsed <strong>{csvPreview.parsed_count}</strong> fuel rows.
              {csvPreview.errors.length > 0 && ` (${csvPreview.errors.length} warnings)`}
            </span>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => setCsvPreview(null)}>Cancel</Button>
              <Button size="sm" onClick={commitFuelCsv}>Commit Import</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {warnings.length > 0 && (
        <Card className="border-amber-500/40 bg-amber-500/10">
          <CardContent className="py-2.5 text-xs text-amber-300 flex items-center justify-between">
            <span>{warnings.join(" • ")}</span>
            <Button size="icon" variant="ghost" onClick={() => setWarnings([])}>
              <X className="h-3.5 w-3.5" />
            </Button>
          </CardContent>
        </Card>
      )}

      {tot && (
        <div className="grid grid-cols-2 gap-2.5 sm:gap-4 lg:grid-cols-4">
          <Card>
            <CardHeader className="pb-1">
              <CardDescription>Gross Expense</CardDescription>
              <CardTitle className={cn("font-mono-num text-2xl", blur)}>{formatINR(tot.gross_total)}</CardTitle>
            </CardHeader>
            <CardContent className={cn("text-xs text-[var(--muted-foreground)]", blur)}>
              Fuel {formatINR(tot.fuel_total)} &bull; Maint {formatINR(tot.maintenance_total)} &bull; FASTag {formatINR(tot.fastag_total)} &bull; Acc {formatINR(tot.accessories_total)}
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-1">
              <CardDescription>Net Out-of-Pocket</CardDescription>
              <CardTitle className={cn("font-mono-num text-2xl text-emerald-500", blur)}>{formatINR(tot.net_total)}</CardTitle>
            </CardHeader>
            <CardContent className={cn("text-xs text-[var(--muted-foreground)]", blur)}>
              Recovered {formatINR(tot.reimbursements_total)} from shared trips
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-1">
              <CardDescription>Running Cost (Gross / Net)</CardDescription>
              <CardTitle className="font-mono-num text-2xl">
                {tot.gross_ppkm !== null ? `₹${tot.gross_ppkm}` : "—"} /{" "}
                <span className="text-emerald-500">{tot.net_ppkm !== null ? `₹${tot.net_ppkm}` : "—"}</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-[var(--muted-foreground)]">
              per km across {detail?.distance_driven.toLocaleString("en-IN")} km driven
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-1">
              <CardDescription>All-Time Weighted Mileage</CardDescription>
              <CardTitle className="font-mono-num text-2xl text-emerald-500">
                {detail?.fuel_summaries?.all_time?.[0]?.weighted_mileage_kmpl !== null &&
                detail?.fuel_summaries?.all_time?.[0]?.weighted_mileage_kmpl !== undefined
                  ? `${detail.fuel_summaries.all_time[0].weighted_mileage_kmpl.toFixed(2)} km/L`
                  : "—"}
              </CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-[var(--muted-foreground)]">
              Total KMs &divide; Total Litres (tank-to-tank)
            </CardContent>
          </Card>
        </div>
      )}

      {detail && (
        <div className="grid gap-3 md:grid-cols-2">
          <Card>
            <CardContent className="p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="space-y-0.5">
                <p className="text-[11px] font-medium text-[var(--muted-foreground)]">Odometer &amp; PUC Status</p>
                <p>
                  Recorded:{" "}
                  <strong className="font-mono-num">{detail.live_odometer.toLocaleString("en-IN")} km</strong>
                  {detail.effective_odometer_date ? ` (${formatDateIN(detail.effective_odometer_date)})` : ""}
                  {detail.km_per_day ? ` • ~${detail.km_per_day} km/day` : ""}
                </p>
                {detail.is_odometer_stale && detail.estimated_odometer_today && (
                  <p className="text-amber-400">
                    Est. today: ~{Math.round(detail.estimated_odometer_today).toLocaleString("en-IN")} km (reading is &gt;14d old)
                  </p>
                )}
                <p className="text-[var(--muted-foreground)]">
                  PUC Expiry:{" "}
                  {v?.puc_expiry_date ? (
                    <span className="font-mono-num text-[var(--foreground)]">
                      {formatDateIN(v.puc_expiry_date)}
                      {v.puc_number ? ` (#${v.puc_number})` : ""}
                    </span>
                  ) : (
                    "Not set"
                  )}
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setOdoInput(String(detail.live_odometer));
                    setOdoDateInput(getTodayIST());
                    setOdoModalOpen(true);
                  }}
                >
                  + Odo
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setPucDateInput(v?.puc_expiry_date ?? getTodayIST());
                    setPucNumInput(v?.puc_number ?? "");
                    setPucModalOpen(true);
                  }}
                >
                  PUC
                </Button>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              {detail.linked_insurance ? (
                <>
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-1.5">
                      <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                      <span className="font-semibold">{detail.linked_insurance.policy_name}</span>
                      <Badge variant={detail.linked_insurance.days_left <= 30 ? "rose" : detail.linked_insurance.days_left <= 90 ? "amber" : "emerald"}>
                        {detail.linked_insurance.days_left < 0
                          ? `Expired ${Math.abs(detail.linked_insurance.days_left)}d ago`
                          : `${detail.linked_insurance.days_left}d left`}
                      </Badge>
                    </div>
                    <p className="text-[var(--muted-foreground)]">
                      {detail.linked_insurance.insurer}
                      {detail.linked_insurance.policy_number ? ` • #${detail.linked_insurance.policy_number}` : ""}
                      {" • "}Expires {formatDateIN(detail.linked_insurance.expiry_date)}
                    </p>
                    <p className={cn("text-[var(--muted-foreground)]", blur)}>
                      IDV: {formatINR(detail.linked_insurance.sum_insured)} • Premium: {formatINR(detail.linked_insurance.premium_amount)}
                      {detail.linked_insurance.ncb_pct !== null ? ` • NCB ${detail.linked_insurance.ncb_pct}%` : ""}
                    </p>
                  </div>
                  <Link href="/insurance">
                    <Button size="sm" variant="outline">Manage</Button>
                  </Link>
                </>
              ) : (
                <>
                  <div className="space-y-0.5">
                    <p className="font-medium flex items-center gap-1.5">
                      <ShieldCheck className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
                      Motor Insurance
                    </p>
                    <p className="text-[var(--muted-foreground)]">No motor policy linked to this vehicle yet.</p>
                  </div>
                  <Link href="/insurance">
                    <Button size="sm" variant="outline">Link Policy</Button>
                  </Link>
                </>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      <div className="flex flex-wrap gap-1.5">
        {([
          ["fuel", `Fuel Logs (${detail?.fuel_logs.length ?? 0})`],
          ["fastag", `FASTag (${detail?.fastag_logs.length ?? 0})`],
          ["maintenance", `Maintenance (${detail?.service_visits.length ?? 0})`],
          ["accessories", `Accessories (${detail?.accessories.length ?? 0})`],
          ["recoveries", `Shared / Recoveries (${detail?.reimbursements.length ?? 0})`],
          ["notes", `Notes (${detail?.notes.length ?? 0})`],
        ] as const).map(([k, lbl]) => (
          <Button
            key={k}
            size="sm"
            variant={tab === k ? "default" : "outline"}
            onClick={() => setTab(k)}
          >
            {lbl}
          </Button>
        ))}
      </div>

      {tab === "fuel" && (
        <div className="space-y-4">
          <Card className={editingFuelId !== null ? "border-emerald-500/50 bg-emerald-500/5" : undefined}>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle>{editingFuelId !== null ? "Edit Fuel Fill" : "Log Fuel (2-of-3 Auto-Calculator)"}</CardTitle>
                <CardDescription>{fuelComputedHint}</CardDescription>
              </div>
              {editingFuelId !== null && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setEditingFuelId(null);
                    setFuelForm({
                      date: getTodayIST(),
                      odometer: "",
                      total_cost: "",
                      litres: "",
                      price_per_litre: "",
                      is_full_tank: true,
                      missed_previous_fill: false,
                      notes: "",
                    });
                  }}
                >
                  <X className="h-3.5 w-3.5" />
                  Cancel Edit
                </Button>
              )}
            </CardHeader>
            <CardContent>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setWarnings([]);
                  setErrorMsg(null);
                  const body = {
                    date: fuelForm.date,
                    odometer: Number(fuelForm.odometer),
                    total_cost: fuelForm.total_cost ? Number(fuelForm.total_cost) : null,
                    litres: fuelForm.litres ? Number(fuelForm.litres) : null,
                    price_per_litre: fuelForm.price_per_litre ? Number(fuelForm.price_per_litre) : null,
                    is_full_tank: fuelForm.is_full_tank,
                    missed_previous_fill: fuelForm.missed_previous_fill,
                    notes: fuelForm.notes.trim() || null,
                  };
                  try {
                    const res =
                      editingFuelId !== null
                        ? await updateFuelLog(vehicleId, editingFuelId, body)
                        : await addFuelLog(vehicleId, body);
                    if (res.warnings?.length) setWarnings(res.warnings);
                    setEditingFuelId(null);
                    setFuelForm({
                      date: getTodayIST(),
                      odometer: "",
                      total_cost: "",
                      litres: "",
                      price_per_litre: "",
                      is_full_tank: true,
                      missed_previous_fill: false,
                      notes: "",
                    });
                    await load();
                  } catch (err) {
                    setErrorMsg(err instanceof Error ? err.message : "Failed to save fuel log");
                  }
                }}
                className="grid gap-3 sm:grid-cols-3 lg:grid-cols-7 text-xs"
              >
                <input type="date" required value={fuelForm.date} onChange={(e) => setFuelForm({ ...fuelForm, date: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                <input type="number" step="any" required placeholder="Odometer (km)" value={fuelForm.odometer} onChange={(e) => setFuelForm({ ...fuelForm, odometer: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                <input type="number" step="any" placeholder="Total Cost (₹)" value={fuelForm.total_cost} onChange={(e) => setFuelForm({ ...fuelForm, total_cost: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                <input type="number" step="any" placeholder="Litres" value={fuelForm.litres} onChange={(e) => setFuelForm({ ...fuelForm, litres: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                <input type="number" step="any" placeholder="Price / L (₹)" value={fuelForm.price_per_litre} onChange={(e) => setFuelForm({ ...fuelForm, price_per_litre: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                <input placeholder="Notes (e.g. Trip)" value={fuelForm.notes} onChange={(e) => setFuelForm({ ...fuelForm, notes: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2" />
                <Button type="submit" size="sm">
                  {editingFuelId !== null ? <Pencil className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
                  {editingFuelId !== null ? "Update Fill" : "Add Fill"}
                </Button>
                <div className="sm:col-span-3 lg:col-span-7 flex flex-wrap gap-4 items-center">
                  <label className="flex items-center gap-1.5">
                    <input type="checkbox" checked={fuelForm.is_full_tank} onChange={(e) => setFuelForm({ ...fuelForm, is_full_tank: e.target.checked })} />
                    <span>Full Tank</span>
                  </label>
                  <label className="flex items-center gap-1.5">
                    <input type="checkbox" checked={fuelForm.missed_previous_fill} onChange={(e) => setFuelForm({ ...fuelForm, missed_previous_fill: e.target.checked })} />
                    <span>Missed Previous Fill (reset tank baseline)</span>
                  </label>
                </div>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
              <CardTitle>Weighted Mileage Summary</CardTitle>
              <div className="flex gap-1">
                {([["yearly", "Yearly"], ["fy", "Indian FY"], ["all_time", "All-Time"]] as const).map(([k, lbl]) => (
                  <Button key={k} size="sm" variant={summaryMode === k ? "default" : "outline"} className="h-7 px-2.5 text-xs" onClick={() => updatePrefs({ veh_summary_mode: k })}>
                    {lbl}
                  </Button>
                ))}
              </div>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border)] text-[var(--muted-foreground)]">
                  <tr>
                    <th className="px-3 py-2">Period</th>
                    <th className="px-3 py-2 text-right">Distance</th>
                    <th className="px-3 py-2 text-right">Litres</th>
                    <th className="px-3 py-2 text-right">Fuel Cost</th>
                    <th className="px-3 py-2 text-right">Weighted km/L</th>
                    <th className="px-3 py-2 text-right">Fuel ₹/km</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {summaryBuckets.map((b) => (
                    <tr key={b.label} className="hover:bg-[var(--muted)]/20">
                      <td className="px-3 py-2 font-medium whitespace-nowrap">{b.label}</td>
                      <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">{b.total_distance_km.toLocaleString("en-IN")} km</td>
                      <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">{b.total_litres.toFixed(2)} L</td>
                      <td className={cn("px-3 py-2 text-right font-mono-num whitespace-nowrap", blur)}>{formatINR(b.total_cost)}</td>
                      <td className="px-3 py-2 text-right font-mono-num font-semibold text-emerald-500 whitespace-nowrap">
                        {b.weighted_mileage_kmpl !== null ? `${b.weighted_mileage_kmpl.toFixed(2)}` : "—"}
                      </td>
                      <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">{b.cost_per_km !== null ? `₹${b.cost_per_km.toFixed(2)}` : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>

          {((detail?.monthly_chart?.length ?? 0) > 0 || spendBreakdownOption !== null) && (
            <div className="grid gap-4 lg:grid-cols-2">
              {(detail?.monthly_chart?.length ?? 0) > 0 && (
                <Card>
                  <CardHeader><CardTitle>Monthly Distance &amp; Mileage Trend</CardTitle></CardHeader>
                  <CardContent><EChartBox option={chartOption} height={220} /></CardContent>
                </Card>
              )}
              {spendBreakdownOption && (
                <Card>
                  <CardHeader><CardTitle>Expense Breakdown (Gross vs. Recovered)</CardTitle></CardHeader>
                  <CardContent><EChartBox option={spendBreakdownOption} height={220} /></CardContent>
                </Card>
              )}
            </div>
          )}

          <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
              <CardTitle>Fuel Ledger</CardTitle>
              <div className="relative">
                <Search className="h-3.5 w-3.5 absolute left-2 top-2 text-[var(--muted-foreground)]" />
                <input
                  placeholder="Filter date, year, or note..."
                  value={fuelSearch}
                  onChange={(e) => setFuelSearch(e.target.value)}
                  className="h-7 w-48 rounded border border-[var(--border)] bg-[var(--background)] pl-7 pr-2 text-xs"
                />
              </div>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border)] text-[var(--muted-foreground)]">
                  <tr>
                    <th className="px-3 py-2">Date</th>
                    <th className="px-3 py-2 text-right">Odometer</th>
                    <th className="px-3 py-2 text-right">Litres</th>
                    <th className="px-3 py-2 text-right">Price/L</th>
                    <th className="px-3 py-2 text-right">Cost</th>
                    <th className="px-3 py-2 text-right">Trip km</th>
                    <th className="px-3 py-2 text-right">Mileage</th>
                    <th className="px-3 py-2 pl-4">Flags</th>
                    <th className="px-3 py-2 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {filteredFuelLogs.map((f) => (
                    <tr
                      key={f.id}
                      className={cn("cv-auto hover:bg-[var(--muted)]/20", editingFuelId === f.id && "bg-emerald-500/10")}
                    >
                      <td className="px-3 py-2 font-mono-num whitespace-nowrap">
                        <div>{formatDateIN(f.date)}</div>
                        {f.notes && (
                          <div className="text-[10px] font-sans text-[var(--muted-foreground)] max-w-[180px] truncate" title={f.notes}>
                            {f.notes}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">{f.odometer.toLocaleString("en-IN")}</td>
                      <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">{f.litres.toFixed(2)}</td>
                      <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">₹{f.price_per_litre.toFixed(2)}</td>
                      <td className={cn("px-3 py-2 text-right font-mono-num whitespace-nowrap", blur)}>{formatINR(f.total_cost)}</td>
                      <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">{f.distance_km !== null ? `${f.distance_km.toFixed(1)}` : "—"}</td>
                      <td className="px-3 py-2 text-right font-mono-num font-semibold text-emerald-500 whitespace-nowrap">
                        {f.mileage_kmpl !== null ? `${f.mileage_kmpl.toFixed(2)} km/L` : "—"}
                      </td>
                      <td className="px-3 py-2 pl-4 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          {!f.is_full_tank && <Badge variant="amber">Partial</Badge>}
                          {f.missed_previous_fill && <Badge variant="rose">Reset</Badge>}
                          {f.is_full_tank && !f.missed_previous_fill && (
                            <span className="text-[var(--muted-foreground)]">—</span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2 text-right whitespace-nowrap">
                        <Button
                          size="icon"
                          variant="ghost"
                          title="Edit Fill"
                          onClick={() => {
                            setEditingFuelId(f.id);
                            setFuelForm({
                              date: f.date,
                              odometer: String(f.odometer),
                              total_cost: String(f.total_cost),
                              litres: String(f.litres),
                              price_per_litre: String(f.price_per_litre),
                              is_full_tank: f.is_full_tank,
                              missed_previous_fill: f.missed_previous_fill,
                              notes: f.notes ?? "",
                            });
                            window.scrollTo({ top: 0, behavior: "smooth" });
                          }}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          title="Delete Fill"
                          onClick={() =>
                            setConfirmDelete({
                              kind: "fuel",
                              id: f.id,
                              label: `Fuel fill on ${formatDateIN(f.date)} (${formatINR(f.total_cost)})`,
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
            </CardContent>
          </Card>
        </div>
      )}

      {tab === "fastag" && (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle>FASTag, Tolls, Parking &amp; Annual Passes</CardTitle>
            {editingFtId !== null && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setEditingFtId(null);
                  setFtForm({ date: getTodayIST(), entry_type: "TOLL", description: "", amount: "", pass_expiry_date: "", notes: "" });
                }}
              >
                Cancel Edit
              </Button>
            )}
          </CardHeader>
          <CardContent className="space-y-4 text-xs">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setErrorMsg(null);
                const body = {
                  date: ftForm.date,
                  entry_type: ftForm.entry_type,
                  description: ftForm.description.trim(),
                  amount: Number(ftForm.amount),
                  pass_expiry_date: ftForm.pass_expiry_date || null,
                  notes: ftForm.notes.trim() || null,
                };
                try {
                  if (editingFtId !== null) {
                    await updateFastagLog(vehicleId, editingFtId, body);
                  } else {
                    await addFastagLog(vehicleId, body);
                  }
                  setEditingFtId(null);
                  setFtForm({ date: getTodayIST(), entry_type: "TOLL", description: "", amount: "", pass_expiry_date: "", notes: "" });
                  await load();
                } catch (err) {
                  setErrorMsg(err instanceof Error ? err.message : "Failed to save FASTag entry");
                }
              }}
              className="grid gap-2 sm:grid-cols-6"
            >
              <input type="date" required value={ftForm.date} onChange={(e) => setFtForm({ ...ftForm, date: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
              <select value={ftForm.entry_type} onChange={(e) => setFtForm({ ...ftForm, entry_type: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2">
                {["TOLL", "PARKING", "ANNUAL_PASS", "RECHARGE", "OTHER"].map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
              <input required placeholder="Description / Plaza" value={ftForm.description} onChange={(e) => setFtForm({ ...ftForm, description: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 sm:col-span-2" />
              <input type="number" step="any" required placeholder="Amount (₹)" value={ftForm.amount} onChange={(e) => setFtForm({ ...ftForm, amount: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
              <Button type="submit" size="sm">
                {editingFtId !== null ? <Pencil className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
                {editingFtId !== null ? "Update" : "Add"}
              </Button>
              <input type="date" title="Pass Expiry Date (optional)" value={ftForm.pass_expiry_date} onChange={(e) => setFtForm({ ...ftForm, pass_expiry_date: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
              <input placeholder="Notes (optional)" value={ftForm.notes} onChange={(e) => setFtForm({ ...ftForm, notes: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 sm:col-span-5" />
            </form>
            <div className="divide-y divide-[var(--border)]">
              {(detail?.fastag_logs ?? []).map((ft) => (
                <div key={ft.id} className={cn("flex items-center justify-between py-2 px-1 rounded", editingFtId === ft.id && "bg-emerald-500/10")}>
                  <div>
                    <Badge variant="outline" className="mr-2">{ft.entry_type}</Badge>
                    <span className="font-medium">{ft.description}</span>
                    <span className="ml-2 text-[var(--muted-foreground)] font-mono-num">{formatDateIN(ft.date)}</span>
                    {ft.pass_expiry_date && <span className="ml-2 text-amber-400">Exp: {formatDateIN(ft.pass_expiry_date)}</span>}
                    {ft.notes && <span className="ml-2 text-[var(--muted-foreground)]">• {ft.notes}</span>}
                  </div>
                  <div className="flex items-center gap-1">
                    <span className={cn("font-mono-num font-semibold mr-2", blur)}>{formatINR(ft.amount)}</span>
                    <Button
                      size="icon"
                      variant="ghost"
                      onClick={() => {
                        setEditingFtId(ft.id);
                        setFtForm({
                          date: ft.date,
                          entry_type: ft.entry_type,
                          description: ft.description,
                          amount: String(ft.amount),
                          pass_expiry_date: ft.pass_expiry_date ?? "",
                          notes: ft.notes ?? "",
                        });
                      }}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      onClick={() => setConfirmDelete({ kind: "fastag", id: ft.id, label: ft.description })}
                    >
                      <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {tab === "maintenance" && (
        <div className="space-y-4">
          <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-2">
              <div>
                <CardTitle className="text-sm">Predictive Service Interval Rules</CardTitle>
                <CardDescription>
                  Tracks time OR estimated km (~{detail?.km_per_day ?? "—"} km/day) — whichever triggers first
                </CardDescription>
              </div>
              <Button size="sm" variant="outline" onClick={() => setRuleModalOpen(true)}>
                <Plus className="h-3.5 w-3.5" />
                Add Rule
              </Button>
            </CardHeader>
            <CardContent className="space-y-2 text-xs">
              {(detail?.service_predictions ?? []).length === 0 ? (
                <p className="text-[var(--muted-foreground)]">
                  No service interval rules configured yet. Add rules (e.g. Engine Oil every 10,000 km or 12 months) to get predictive alerts.
                </p>
              ) : (
                <div className="grid gap-2 md:grid-cols-2">
                  {(detail?.service_predictions ?? []).map((p) => (
                    <div
                      key={p.rule_id}
                      className="flex items-start justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--background)]/60 p-2.5"
                    >
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="font-semibold">{p.label}</span>
                          <Badge
                            variant={
                              p.severity === "OVERDUE"
                                ? "rose"
                                : p.severity === "DUE_SOON"
                                  ? "amber"
                                  : p.severity === "UPCOMING"
                                    ? "emerald"
                                    : "outline"
                            }
                          >
                            {p.severity.replace(/_/g, " ")}
                          </Badge>
                        </div>
                        <p className="text-[11px] text-[var(--muted-foreground)]">{p.explanation}</p>
                      </div>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-6 w-6 shrink-0 text-rose-400"
                        onClick={async () => {
                          await deleteVehicleServiceRule(vehicleId, p.rule_id);
                          await load();
                        }}
                        aria-label="Delete service rule"
                      >
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          <Card className={editingSvcId !== null ? "border-emerald-500/50 bg-emerald-500/5" : undefined}>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle>{editingSvcId !== null ? "Edit Service Visit" : "Add Service Visit (Itemized + Auto Intervals)"}</CardTitle>
                <CardDescription>Supports negative amounts for discounts, loyalty points, or insurance claim credits</CardDescription>
              </div>
              {editingSvcId !== null && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setEditingSvcId(null);
                    setSvcForm({ date: getTodayIST(), odometer: "", title: "", workshop: "", notes: "" });
                    setSvcItems([{ component_key: "engine_oil", item_type: "PART", description: "", amount: "" }]);
                  }}
                >
                  Cancel Edit
                </Button>
              )}
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setErrorMsg(null);
                  const body = {
                    date: svcForm.date,
                    odometer: Number(svcForm.odometer),
                    title: svcForm.title.trim(),
                    workshop: svcForm.workshop.trim() || null,
                    notes: svcForm.notes.trim() || null,
                    line_items: svcItems
                      .filter((i) => i.description.trim() && i.amount !== "")
                      .map((i) => ({
                        component_key: i.component_key || null,
                        item_type: i.item_type,
                        description: i.description.trim(),
                        amount: Number(i.amount),
                      })),
                  };
                  try {
                    if (editingSvcId !== null) {
                      await updateServiceVisit(vehicleId, editingSvcId, body);
                    } else {
                      await addServiceVisit(vehicleId, body);
                    }
                    setEditingSvcId(null);
                    setSvcForm({ date: getTodayIST(), odometer: "", title: "", workshop: "", notes: "" });
                    setSvcItems([{ component_key: "engine_oil", item_type: "PART", description: "", amount: "" }]);
                    await load();
                  } catch (err) {
                    setErrorMsg(err instanceof Error ? err.message : "Failed to save service visit");
                  }
                }}
                className="space-y-3"
              >
                <div className="grid gap-2 sm:grid-cols-5">
                  <input type="date" required value={svcForm.date} onChange={(e) => setSvcForm({ ...svcForm, date: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                  <input type="number" step="any" required placeholder="Odometer (km)" value={svcForm.odometer} onChange={(e) => setSvcForm({ ...svcForm, odometer: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                  <input required placeholder="Visit Title (e.g. 20k Service)" value={svcForm.title} onChange={(e) => setSvcForm({ ...svcForm, title: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2" />
                  <input placeholder="Workshop (optional)" value={svcForm.workshop} onChange={(e) => setSvcForm({ ...svcForm, workshop: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2" />
                  <input placeholder="Visit Notes (optional)" value={svcForm.notes} onChange={(e) => setSvcForm({ ...svcForm, notes: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2" />
                </div>
                <div className="space-y-1.5">
                  {svcItems.map((it, idx) => (
                    <div key={idx} className="grid gap-2 sm:grid-cols-6 items-center">
                      <select
                        value={it.component_key}
                        onChange={(e) => setSvcItems((arr) => arr.map((x, i) => (i === idx ? { ...x, component_key: e.target.value } : x)))}
                        className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2"
                      >
                        {componentOptions.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
                      </select>
                      <select
                        value={it.item_type}
                        onChange={(e) => setSvcItems((arr) => arr.map((x, i) => (i === idx ? { ...x, item_type: e.target.value } : x)))}
                        className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2"
                      >
                        {["PART", "LABOR", "DISCOUNT", "POINT_REDEMPTION", "INSURANCE_CLAIM", "DEDUCTIBLE", "INSURANCE_RENEWAL", "OTHER"].map((t) => (
                          <option key={t} value={t}>{t}</option>
                        ))}
                      </select>
                      <input
                        placeholder="Line description"
                        value={it.description}
                        onChange={(e) => setSvcItems((arr) => arr.map((x, i) => (i === idx ? { ...x, description: e.target.value } : x)))}
                        className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 sm:col-span-2"
                      />
                      <input
                        type="number"
                        step="any"
                        placeholder="Amount (₹, -ve ok)"
                        value={it.amount}
                        onChange={(e) => setSvcItems((arr) => arr.map((x, i) => (i === idx ? { ...x, amount: e.target.value } : x)))}
                        className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                      />
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        disabled={svcItems.length <= 1}
                        onClick={() => setSvcItems((arr) => arr.filter((_, i) => i !== idx))}
                      >
                        <X className="h-3.5 w-3.5 text-rose-500" />
                      </Button>
                    </div>
                  ))}
                </div>
                <div className="flex justify-between">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setSvcItems((arr) => [...arr, { component_key: "", item_type: "PART", description: "", amount: "" }])}
                  >
                    + Line Item
                  </Button>
                  <Button type="submit" size="sm">
                    <Wrench className="h-3.5 w-3.5" />
                    {editingSvcId !== null ? "Update Service Visit" : "Save Service Visit"}
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>

          {(detail?.component_summary?.length ?? 0) > 0 && (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">Component Service History</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-2 text-xs">
                {detail?.component_summary?.map((cs) => {
                  const cfg = componentOptionMap[cs.component_key];
                  const label = cfg?.label ?? cs.component_key;
                  const daysSince = Math.max(0, Math.round((Date.parse(getTodayIST()) - Date.parse(cs.last_date)) / 86_400_000));
                  const monthsSince = daysSince / 30.4375;
                  const kmPct = cfg?.interval_km ? cs.km_since_last / cfg.interval_km : 0;
                  const moPct = cfg?.interval_months ? monthsSince / cfg.interval_months : 0;
                  const maxPct = Math.max(kmPct, moPct);
                  const badgeVariant = maxPct >= 1 ? "rose" : maxPct >= 0.8 ? "amber" : "emerald";
                  const statusTxt = maxPct >= 1 ? " • Overdue" : maxPct >= 0.8 ? " • Due Soon" : "";
                  return (
                    <button
                      key={cs.component_key}
                      type="button"
                      onClick={() => setSvcSearch(svcSearch === cs.component_key ? "" : cs.component_key)}
                      className={cn(
                        "rounded-lg border px-2.5 py-1.5 text-left transition-colors",
                        svcSearch === cs.component_key
                          ? "border-emerald-500 bg-emerald-500/10"
                          : "border-[var(--border)] hover:bg-[var(--muted)]/40",
                      )}
                    >
                      <span className="font-semibold">{label}</span>{" "}
                      <Badge variant={badgeVariant} className="ml-1">
                        {cs.count}x{statusTxt}
                      </Badge>
                      <div className="text-[10px] text-[var(--muted-foreground)] font-mono-num mt-0.5">
                        Last: {formatDateIN(cs.last_date)} • {cs.km_since_last.toLocaleString("en-IN")} km ago
                      </div>
                    </button>
                  );
                })}
              </CardContent>
            </Card>
          )}

          <div className="flex justify-end">
            <div className="relative">
              <Search className="h-3.5 w-3.5 absolute left-2 top-2 text-[var(--muted-foreground)]" />
              <input
                placeholder="Filter service, workshop, or component..."
                value={svcSearch}
                onChange={(e) => setSvcSearch(e.target.value)}
                className="h-7 w-64 rounded border border-[var(--border)] bg-[var(--background)] pl-7 pr-2 text-xs"
              />
            </div>
          </div>

          {filteredServiceVisits.map((sv) => (
            <Card key={sv.id} className={editingSvcId === sv.id ? "border-emerald-500/50" : undefined}>
              <CardHeader className="pb-2 flex flex-row items-center justify-between">
                <div>
                  <CardTitle className="text-sm">{sv.title}</CardTitle>
                  <CardDescription className="text-xs">
                    {formatDateIN(sv.date)} &bull; {sv.odometer.toLocaleString("en-IN")} km{sv.workshop ? ` • ${sv.workshop}` : ""}
                    {sv.notes ? ` • ${sv.notes}` : ""}
                  </CardDescription>
                </div>
                <div className="flex items-center gap-1">
                  <span className={cn("font-mono-num font-semibold text-sm mr-2", blur)}>{formatINR(sv.visit_total)}</span>
                  <Button
                    size="icon"
                    variant="ghost"
                    title="Edit Service Visit"
                    onClick={() => {
                      setEditingSvcId(sv.id);
                      setSvcForm({
                        date: sv.date,
                        odometer: String(sv.odometer),
                        title: sv.title,
                        workshop: sv.workshop ?? "",
                        notes: sv.notes ?? "",
                      });
                      setSvcItems(
                        sv.line_items.length > 0
                          ? sv.line_items.map((li) => ({
                              component_key: li.component_key ?? "",
                              item_type: li.item_type,
                              description: li.description,
                              amount: String(li.amount),
                            }))
                          : [{ component_key: "", item_type: "PART", description: "", amount: "" }],
                      );
                      window.scrollTo({ top: 0, behavior: "smooth" });
                    }}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    title="Delete Service Visit"
                    onClick={() => setConfirmDelete({ kind: "service", id: sv.id, label: sv.title })}
                  >
                    <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="space-y-1.5 text-xs">
                {sv.line_items.map((li) => (
                  <div key={li.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-[var(--border)] px-2.5 py-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="outline">{li.item_type}</Badge>
                      <span>{li.description}</span>
                      {li.component_key && li.occurrence_no && (
                        <Badge variant="emerald">
                          {li.component_key} #{li.occurrence_no}
                          {li.km_since_prev !== null ? ` (+${li.km_since_prev.toLocaleString("en-IN")} km / ${li.days_since_prev}d)` : ""}
                        </Badge>
                      )}
                    </div>
                    <span className={cn("font-mono-num font-medium", li.amount < 0 ? "text-emerald-500" : "", blur)}>
                      {formatINR(li.amount)}
                    </span>
                  </div>
                ))}
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {tab === "accessories" && (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle>Accessories &amp; Upgrades</CardTitle>
            {editingAccId !== null && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setEditingAccId(null);
                  setAccForm({ item_name: "", date: getTodayIST(), amount: "", category: "", notes: "" });
                }}
              >
                Cancel Edit
              </Button>
            )}
          </CardHeader>
          <CardContent className="space-y-4 text-xs">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setErrorMsg(null);
                const body = {
                  item_name: accForm.item_name.trim(),
                  date: accForm.date,
                  amount: Number(accForm.amount),
                  category: accForm.category.trim() || null,
                  notes: accForm.notes.trim() || null,
                };
                try {
                  if (editingAccId !== null) {
                    await updateVehicleAccessory(vehicleId, editingAccId, body);
                  } else {
                    await addVehicleAccessory(vehicleId, body);
                  }
                  setEditingAccId(null);
                  setAccForm({ item_name: "", date: getTodayIST(), amount: "", category: "", notes: "" });
                  await load();
                } catch (err) {
                  setErrorMsg(err instanceof Error ? err.message : "Failed to save accessory");
                }
              }}
              className="grid gap-2 sm:grid-cols-6"
            >
              <input required placeholder="Item Name (e.g. Dashcam)" value={accForm.item_name} onChange={(e) => setAccForm({ ...accForm, item_name: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 sm:col-span-2" />
              <input type="date" required value={accForm.date} onChange={(e) => setAccForm({ ...accForm, date: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
              <input type="number" step="any" required placeholder="Amount (₹)" value={accForm.amount} onChange={(e) => setAccForm({ ...accForm, amount: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
              <input placeholder="Category (optional)" value={accForm.category} onChange={(e) => setAccForm({ ...accForm, category: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2" />
              <Button type="submit" size="sm">
                {editingAccId !== null ? <Pencil className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
                {editingAccId !== null ? "Update" : "Add"}
              </Button>
              <input placeholder="Notes (optional)" value={accForm.notes} onChange={(e) => setAccForm({ ...accForm, notes: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 sm:col-span-6" />
            </form>
            <div className="divide-y divide-[var(--border)]">
              {(detail?.accessories ?? []).map((a) => (
                <div key={a.id} className={cn("flex items-center justify-between py-2 px-1 rounded", editingAccId === a.id && "bg-emerald-500/10")}>
                  <div>
                    <span className="font-medium">{a.item_name}</span>
                    {a.category && <Badge variant="outline" className="ml-2">{a.category}</Badge>}
                    <span className="ml-2 text-[var(--muted-foreground)] font-mono-num">{formatDateIN(a.date)}</span>
                    {a.notes && <span className="ml-2 text-[var(--muted-foreground)]">• {a.notes}</span>}
                  </div>
                  <div className="flex items-center gap-1">
                    <span className={cn("font-mono-num font-semibold mr-2", blur)}>{formatINR(a.amount)}</span>
                    <Button
                      size="icon"
                      variant="ghost"
                      onClick={() => {
                        setEditingAccId(a.id);
                        setAccForm({
                          item_name: a.item_name,
                          date: a.date,
                          amount: String(a.amount),
                          category: a.category ?? "",
                          notes: a.notes ?? "",
                        });
                      }}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      onClick={() => setConfirmDelete({ kind: "accessory", id: a.id, label: a.item_name })}
                    >
                      <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {tab === "recoveries" && (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <div>
              <CardTitle>Shared Trip Reimbursements &amp; Recoveries</CardTitle>
              <CardDescription>Deducted from Gross Total to calculate your Net Out-of-Pocket expense &amp; Net ₹/km</CardDescription>
            </div>
            {editingReimbId !== null && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setEditingReimbId(null);
                  setReimbForm({ date: getTodayIST(), payer_name: "", description: "", amount: "", notes: "" });
                }}
              >
                Cancel Edit
              </Button>
            )}
          </CardHeader>
          <CardContent className="space-y-4 text-xs">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setErrorMsg(null);
                const body = {
                  date: reimbForm.date,
                  payer_name: reimbForm.payer_name.trim() || null,
                  description: reimbForm.description.trim() || null,
                  amount: Number(reimbForm.amount),
                  notes: reimbForm.notes.trim() || null,
                };
                try {
                  if (editingReimbId !== null) {
                    await updateVehicleReimbursement(vehicleId, editingReimbId, body);
                  } else {
                    await addVehicleReimbursement(vehicleId, body);
                  }
                  setEditingReimbId(null);
                  setReimbForm({ date: getTodayIST(), payer_name: "", description: "", amount: "", notes: "" });
                  await load();
                } catch (err) {
                  setErrorMsg(err instanceof Error ? err.message : "Failed to save recovery");
                }
              }}
              className="grid gap-2 sm:grid-cols-6"
            >
              <input type="date" required value={reimbForm.date} onChange={(e) => setReimbForm({ ...reimbForm, date: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
              <input placeholder="Payer (optional)" value={reimbForm.payer_name} onChange={(e) => setReimbForm({ ...reimbForm, payer_name: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2" />
              <input placeholder="Trip / Description" value={reimbForm.description} onChange={(e) => setReimbForm({ ...reimbForm, description: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 sm:col-span-2" />
              <input type="number" step="any" required placeholder="Amount (₹)" value={reimbForm.amount} onChange={(e) => setReimbForm({ ...reimbForm, amount: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
              <Button type="submit" size="sm">
                {editingReimbId !== null ? <Pencil className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
                {editingReimbId !== null ? "Update" : "Add"}
              </Button>
              <input placeholder="Notes (optional)" value={reimbForm.notes} onChange={(e) => setReimbForm({ ...reimbForm, notes: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 sm:col-span-6" />
            </form>
            <div className="divide-y divide-[var(--border)]">
              {(detail?.reimbursements ?? []).map((r) => (
                <div key={r.id} className={cn("flex items-center justify-between py-2 px-1 rounded", editingReimbId === r.id && "bg-emerald-500/10")}>
                  <div>
                    <span className="font-medium">{r.description || "Shared Trip"}</span>
                    {r.payer_name && <span className="ml-2 text-[var(--muted-foreground)]">({r.payer_name})</span>}
                    <span className="ml-2 text-[var(--muted-foreground)] font-mono-num">{formatDateIN(r.date)}</span>
                    {r.notes && <span className="ml-2 text-[var(--muted-foreground)]">• {r.notes}</span>}
                  </div>
                  <div className="flex items-center gap-1">
                    <span className={cn("font-mono-num font-semibold text-emerald-500 mr-2", blur)}>+{formatINR(r.amount)}</span>
                    <Button
                      size="icon"
                      variant="ghost"
                      onClick={() => {
                        setEditingReimbId(r.id);
                        setReimbForm({
                          date: r.date,
                          payer_name: r.payer_name ?? "",
                          description: r.description ?? "",
                          amount: String(r.amount),
                          notes: r.notes ?? "",
                        });
                      }}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      onClick={() => setConfirmDelete({ kind: "reimbursement", id: r.id, label: r.description || "Shared Trip" })}
                    >
                      <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {tab === "notes" && (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle>Vehicle Notes (Firmware, Specs, Mods)</CardTitle>
            {editingNoteId !== null && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setEditingNoteId(null);
                  setNoteForm({ title: "", tag: "General", content: "", is_pinned: false });
                }}
              >
                Cancel Edit
              </Button>
            )}
          </CardHeader>
          <CardContent className="space-y-4 text-xs">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setErrorMsg(null);
                const body = {
                  title: noteForm.title.trim(),
                  tag: noteForm.tag.trim() || null,
                  content: noteForm.content.trim(),
                  is_pinned: noteForm.is_pinned,
                };
                try {
                  if (editingNoteId !== null) {
                    await updateVehicleNote(vehicleId, editingNoteId, body);
                  } else {
                    await addVehicleNote(vehicleId, body);
                  }
                  setEditingNoteId(null);
                  setNoteForm({ title: "", tag: "General", content: "", is_pinned: false });
                  await load();
                } catch (err) {
                  setErrorMsg(err instanceof Error ? err.message : "Failed to save note");
                }
              }}
              className="space-y-2"
            >
              <div className="grid gap-2 sm:grid-cols-3">
                <input required placeholder="Title (e.g. Infotainment Firmware)" value={noteForm.title} onChange={(e) => setNoteForm({ ...noteForm, title: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 sm:col-span-2" />
                <input placeholder="Tag (Firmware / Specs / Mods)" value={noteForm.tag} onChange={(e) => setNoteForm({ ...noteForm, tag: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2" />
              </div>
              <textarea required rows={3} placeholder="Details..." value={noteForm.content} onChange={(e) => setNoteForm({ ...noteForm, content: e.target.value })} className="w-full rounded border border-[var(--border)] bg-[var(--background)] p-2" />
              <div className="flex items-center justify-between">
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={noteForm.is_pinned} onChange={(e) => setNoteForm({ ...noteForm, is_pinned: e.target.checked })} />
                  <span>Pin note</span>
                </label>
                <Button type="submit" size="sm">
                  {editingNoteId !== null ? <Pencil className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
                  {editingNoteId !== null ? "Update Note" : "Save Note"}
                </Button>
              </div>
            </form>
            <div className="grid gap-3 md:grid-cols-2">
              {(detail?.notes ?? []).map((n) => (
                <div key={n.id} className={cn("rounded-lg border p-3 space-y-1.5", n.is_pinned ? "border-emerald-500/40 bg-emerald-500/5" : "border-[var(--border)]", editingNoteId === n.id && "ring-1 ring-emerald-500")}>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-semibold">
                      {n.is_pinned && <Pin className="h-3 w-3 text-emerald-500" />}
                      <span>{n.title}</span>
                      {n.tag && <Badge variant="outline">{n.tag}</Badge>}
                    </div>
                    <div className="flex items-center gap-1">
                      <Button size="icon" variant="ghost" title="Pin / Unpin" onClick={async () => { await updateVehicleNote(vehicleId, n.id, { is_pinned: !n.is_pinned }); await load(); }}>
                        <Pin className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        title="Edit Note"
                        onClick={() => {
                          setEditingNoteId(n.id);
                          setNoteForm({
                            title: n.title,
                            tag: n.tag ?? "",
                            content: n.content,
                            is_pinned: n.is_pinned,
                          });
                        }}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        title="Delete Note"
                        onClick={() => setConfirmDelete({ kind: "note", id: n.id, label: n.title })}
                      >
                        <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                      </Button>
                    </div>
                  </div>
                  <p className="whitespace-pre-wrap text-[var(--muted-foreground)]">{n.content}</p>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {editVehicleOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 overflow-y-auto">
          <div className="w-full max-w-lg rounded-xl border border-[var(--border)] bg-[var(--card)] p-5 shadow-xl space-y-4 my-auto">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">Edit Vehicle</h2>
              <Button size="icon" variant="ghost" onClick={() => setEditVehicleOpen(false)}>
                <X className="h-4 w-4" />
              </Button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await updateVehicle(vehicleId, {
                  name: vForm.name.trim(),
                  registration_no: vForm.registration_no.trim().toUpperCase(),
                  make: vForm.make.trim(),
                  model: vForm.model.trim(),
                  year: vForm.year ? Number(vForm.year) : null,
                  fuel_type: vForm.fuel_type,
                  tank_capacity: vForm.tank_capacity ? Number(vForm.tank_capacity) : null,
                  purchase_date: vForm.purchase_date || null,
                  purchase_odometer: Number(vForm.purchase_odometer || 0),
                  is_archived: vForm.is_archived,
                });
                setEditVehicleOpen(false);
                await load();
              }}
              className="grid gap-3 sm:grid-cols-2 text-xs"
            >
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Nickname *</span>
                <input required value={vForm.name} onChange={(e) => setVForm({ ...vForm, name: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5" />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Registration No *</span>
                <input required value={vForm.registration_no} onChange={(e) => setVForm({ ...vForm, registration_no: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num uppercase" />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Make *</span>
                <input required value={vForm.make} onChange={(e) => setVForm({ ...vForm, make: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5" />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Model *</span>
                <input required value={vForm.model} onChange={(e) => setVForm({ ...vForm, model: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5" />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Fuel Type</span>
                <select value={vForm.fuel_type} onChange={(e) => setVForm({ ...vForm, fuel_type: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2">
                  {["PETROL", "DIESEL", "CNG", "EV"].map((ft) => <option key={ft} value={ft}>{ft}</option>)}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Year</span>
                <input type="number" value={vForm.year} onChange={(e) => setVForm({ ...vForm, year: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num" />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Tank Capacity (L)</span>
                <input type="number" step="any" value={vForm.tank_capacity} onChange={(e) => setVForm({ ...vForm, tank_capacity: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num" />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Purchase Date</span>
                <input type="date" value={vForm.purchase_date} onChange={(e) => setVForm({ ...vForm, purchase_date: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num" />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Purchase Odometer (km)</span>
                <input type="number" step="any" value={vForm.purchase_odometer} onChange={(e) => setVForm({ ...vForm, purchase_odometer: e.target.value })} className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num" />
              </label>
              <label className="flex items-center gap-2 pt-5">
                <input type="checkbox" checked={vForm.is_archived} onChange={(e) => setVForm({ ...vForm, is_archived: e.target.checked })} />
                <span>Archived / Sold</span>
              </label>
              <div className="sm:col-span-2 flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setEditVehicleOpen(false)}>Cancel</Button>
                <Button type="submit" size="sm">Save Changes</Button>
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
                  if (confirmDelete.kind === "vehicle") {
                    await deleteVehicle(vehicleId);
                    router.push("/vehicles");
                    return;
                  }
                  if (confirmDelete.kind === "fuel") await deleteFuelLog(vehicleId, confirmDelete.id);
                  else if (confirmDelete.kind === "fastag") await deleteFastagLog(vehicleId, confirmDelete.id);
                  else if (confirmDelete.kind === "service") await deleteServiceVisit(vehicleId, confirmDelete.id);
                  else if (confirmDelete.kind === "accessory") await deleteVehicleAccessory(vehicleId, confirmDelete.id);
                  else if (confirmDelete.kind === "reimbursement") await deleteVehicleReimbursement(vehicleId, confirmDelete.id);
                  else if (confirmDelete.kind === "note") await deleteVehicleNote(vehicleId, confirmDelete.id);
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

      {odoModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-[var(--border)] bg-[var(--card)] p-5 shadow-2xl">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-base font-semibold">Update Current Odometer</h2>
              <button type="button" onClick={() => setOdoModalOpen(false)} className="rounded p-1 hover:bg-[var(--muted)]">
                <X className="h-4 w-4" />
              </button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await updateVehicleOdometer(vehicleId, {
                  odometer: Number(odoInput),
                  updated_at: odoDateInput,
                });
                setOdoModalOpen(false);
                await load();
              }}
              className="space-y-3 text-xs"
            >
              <div>
                <label className="block mb-1 text-[var(--muted-foreground)]">Odometer Reading (km)</label>
                <input
                  type="number"
                  step="0.1"
                  inputMode="decimal"
                  required
                  value={odoInput}
                  onChange={(e) => setOdoInput(e.target.value)}
                  className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 font-mono-num"
                />
              </div>
              <div>
                <label className="block mb-1 text-[var(--muted-foreground)]">Reading Date</label>
                <input
                  type="date"
                  required
                  value={odoDateInput}
                  onChange={(e) => setOdoDateInput(e.target.value)}
                  className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 font-mono-num"
                />
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setOdoModalOpen(false)}>Cancel</Button>
                <Button type="submit">Save Odometer</Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {pucModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-[var(--border)] bg-[var(--card)] p-5 shadow-2xl">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-base font-semibold">Update PUC Details</h2>
              <button type="button" onClick={() => setPucModalOpen(false)} className="rounded p-1 hover:bg-[var(--muted)]">
                <X className="h-4 w-4" />
              </button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await updateVehiclePuc(vehicleId, {
                  puc_expiry_date: pucDateInput,
                  puc_number: pucNumInput.trim() || null,
                });
                setPucModalOpen(false);
                await load();
              }}
              className="space-y-3 text-xs"
            >
              <div>
                <label className="block mb-1 text-[var(--muted-foreground)]">PUC Expiry Date</label>
                <input
                  type="date"
                  required
                  value={pucDateInput}
                  onChange={(e) => setPucDateInput(e.target.value)}
                  className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 font-mono-num"
                />
              </div>
              <div>
                <label className="block mb-1 text-[var(--muted-foreground)]">PUC Certificate # (Optional)</label>
                <input
                  value={pucNumInput}
                  onChange={(e) => setPucNumInput(e.target.value)}
                  className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 font-mono-num"
                />
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setPucModalOpen(false)}>Cancel</Button>
                <Button type="submit">Save PUC</Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {ruleModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-md rounded-2xl border border-[var(--border)] bg-[var(--card)] p-5 shadow-2xl">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-base font-semibold">Add Service Interval Rule</h2>
              <button type="button" onClick={() => setRuleModalOpen(false)} className="rounded p-1 hover:bg-[var(--muted)]">
                <X className="h-4 w-4" />
              </button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await createVehicleServiceRule(vehicleId, {
                  component_key: ruleForm.component_key,
                  label: ruleForm.label.trim() || ruleForm.component_key,
                  interval_km: ruleForm.interval_km ? Number(ruleForm.interval_km) : null,
                  interval_months: ruleForm.interval_months ? Number(ruleForm.interval_months) : null,
                  alert_days_before: Number(ruleForm.alert_days_before || 90),
                  alert_km_before: Number(ruleForm.alert_km_before || 1000),
                  is_active: true,
                });
                setRuleModalOpen(false);
                await load();
              }}
              className="space-y-3 text-xs"
            >
              <div>
                <label className="block mb-1 text-[var(--muted-foreground)]">Component</label>
                <select
                  value={ruleForm.component_key}
                  onChange={(e) => {
                    const opt = componentOptions.find((o) => o.key === e.target.value);
                    setRuleForm({
                      ...ruleForm,
                      component_key: e.target.value,
                      label: opt?.label ?? e.target.value,
                    });
                  }}
                  className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5"
                >
                  {componentOptions
                    .filter((o) => o.key !== "")
                    .map((o) => (
                      <option key={o.key} value={o.key}>
                        {o.label}
                      </option>
                    ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block mb-1 text-[var(--muted-foreground)]">Interval (km)</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={ruleForm.interval_km}
                    onChange={(e) => setRuleForm({ ...ruleForm, interval_km: e.target.value })}
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                  />
                </div>
                <div>
                  <label className="block mb-1 text-[var(--muted-foreground)]">Interval (months)</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={ruleForm.interval_months}
                    onChange={(e) => setRuleForm({ ...ruleForm, interval_months: e.target.value })}
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                  />
                </div>
                <div>
                  <label className="block mb-1 text-[var(--muted-foreground)]">Alert Lead (days)</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={ruleForm.alert_days_before}
                    onChange={(e) => setRuleForm({ ...ruleForm, alert_days_before: e.target.value })}
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                  />
                </div>
                <div>
                  <label className="block mb-1 text-[var(--muted-foreground)]">Alert Lead (km)</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={ruleForm.alert_km_before}
                    onChange={(e) => setRuleForm({ ...ruleForm, alert_km_before: e.target.value })}
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setRuleModalOpen(false)}>Cancel</Button>
                <Button type="submit">Add Rule</Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AppShell>
  );
}
