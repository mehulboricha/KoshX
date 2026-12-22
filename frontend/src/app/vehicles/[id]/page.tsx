"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ArrowLeft,
  Download,
  Pin,
  Plus,
  Trash2,
  Upload,
  Wrench,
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
  deleteFastagLog,
  deleteFuelLog,
  deleteServiceVisit,
  deleteVehicleAccessory,
  deleteVehicleNote,
  deleteVehicleReimbursement,
  fetchVehicleDetail,
  updateVehicleNote,
  type VehicleDetailResponse,
} from "@/lib/api";
import { formatDateIN, formatINR } from "@/lib/format";
import { cn } from "@/lib/utils";

type TabKey = "fuel" | "fastag" | "maintenance" | "accessories" | "recoveries" | "notes";

const COMPONENT_OPTIONS = [
  { key: "", label: "None / General" },
  { key: "engine_oil", label: "Engine Oil" },
  { key: "oil_filter", label: "Oil Filter" },
  { key: "air_filter", label: "Air Filter" },
  { key: "cabin_filter", label: "Cabin / AC Filter" },
  { key: "spark_plugs", label: "Spark Plugs" },
  { key: "brake_flush", label: "Brake Fluid Flush" },
  { key: "transfer_case_oil", label: "Transfer Case / Gear Oil" },
  { key: "battery", label: "Battery" },
  { key: "tyres", label: "Tyres / Alignment" },
];

export default function VehicleDetailPage() {
  const params = useParams<{ id: string }>();
  const vehicleId = Number(params.id);
  const { privacyMode } = useAppTheme();
  const blur = privacyMode ? "privacy-blur" : "";

  const [detail, setDetail] = React.useState<VehicleDetailResponse | null>(null);
  const [tab, setTab] = React.useState<TabKey>("fuel");
  const [summaryMode, setSummaryMode] = React.useState<"all_time" | "fy" | "yearly">("fy");
  const [warnings, setWarnings] = React.useState<string[]>([]);

  const [fuelForm, setFuelForm] = React.useState({
    date: new Date().toISOString().slice(0, 10),
    odometer: "",
    total_cost: "",
    litres: "",
    price_per_litre: "",
    is_full_tank: true,
    missed_previous_fill: false,
    notes: "",
  });

  const [ftForm, setFtForm] = React.useState({
    date: new Date().toISOString().slice(0, 10),
    entry_type: "TOLL",
    description: "",
    amount: "",
    pass_expiry_date: "",
  });

  const [svcForm, setSvcForm] = React.useState({
    date: new Date().toISOString().slice(0, 10),
    odometer: "",
    title: "",
    workshop: "",
    notes: "",
  });
  const [svcItems, setSvcItems] = React.useState<
    Array<{ component_key: string; item_type: string; description: string; amount: string }>
  >([{ component_key: "engine_oil", item_type: "PART", description: "", amount: "" }]);

  const [accForm, setAccForm] = React.useState({
    item_name: "",
    date: new Date().toISOString().slice(0, 10),
    amount: "",
    category: "",
  });

  const [reimbForm, setReimbForm] = React.useState({
    date: new Date().toISOString().slice(0, 10),
    payer_name: "",
    description: "",
    amount: "",
  });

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
    } catch {
      // ignore
    }
  }, [vehicleId]);

  React.useEffect(() => {
    load();
  }, [load]);

  const handleFuelCsv = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const fd = new FormData();
    fd.append("file", file);
    fd.append("dry_run", "true");
    const res = await fetch(`/api/vehicles/${vehicleId}/fuel-logs/import-csv`, { method: "POST", body: fd });
    if (res.ok) {
      const json = await res.json();
      setCsvPreview({ file, parsed_count: json.parsed_count, errors: json.errors ?? [] });
    }
  };

  const commitFuelCsv = async () => {
    if (!csvPreview) return;
    const fd = new FormData();
    fd.append("file", csvPreview.file);
    fd.append("dry_run", "false");
    const res = await fetch(`/api/vehicles/${vehicleId}/fuel-logs/import-csv`, { method: "POST", body: fd });
    if (res.ok) {
      setCsvPreview(null);
      await load();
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

  const v = detail?.vehicle;
  const tot = detail?.totals;
  const summaryBuckets = detail?.fuel_summaries?.[summaryMode] ?? [];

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
            </div>
            <p className="text-xs text-[var(--muted-foreground)]">
              {v?.make} {v?.model}{v?.year ? ` (${v.year})` : ""} &bull; Live Odo:{" "}
              <strong className="font-mono-num text-[var(--foreground)]">{detail?.live_odometer?.toLocaleString("en-IN") ?? 0} km</strong>
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a href={`/api/vehicles/${vehicleId}/export-csv`}>
            <Button size="sm" variant="outline">
              <Download className="h-3.5 w-3.5" />
              Export Fuel CSV
            </Button>
          </a>
          <label className="cursor-pointer">
            <input type="file" accept=".csv" className="hidden" onChange={handleFuelCsv} />
            <span className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--background)] px-3 text-xs font-medium hover:bg-[var(--muted)]">
              <Upload className="h-3.5 w-3.5" />
              Import Fuel CSV
            </span>
          </label>
        </div>
      </div>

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
          <CardContent className="py-2.5 text-xs text-amber-300">{warnings.join(" • ")}</CardContent>
        </Card>
      )}

      {tot && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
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
          <Card>
            <CardHeader>
              <CardTitle>Log Fuel (2-of-3 Auto-Calculator)</CardTitle>
              <CardDescription>Enter any two of Total Cost, Litres, and Price/L — the third is computed automatically</CardDescription>
            </CardHeader>
            <CardContent>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setWarnings([]);
                  const res = await addFuelLog(vehicleId, {
                    date: fuelForm.date,
                    odometer: Number(fuelForm.odometer),
                    total_cost: fuelForm.total_cost ? Number(fuelForm.total_cost) : null,
                    litres: fuelForm.litres ? Number(fuelForm.litres) : null,
                    price_per_litre: fuelForm.price_per_litre ? Number(fuelForm.price_per_litre) : null,
                    is_full_tank: fuelForm.is_full_tank,
                    missed_previous_fill: fuelForm.missed_previous_fill,
                    notes: fuelForm.notes.trim() || null,
                  });
                  if (res.warnings?.length) setWarnings(res.warnings);
                  setFuelForm((f) => ({ ...f, odometer: "", total_cost: "", litres: "", price_per_litre: "", notes: "" }));
                  await load();
                }}
                className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6 text-xs"
              >
                <input type="date" required value={fuelForm.date} onChange={(e) => setFuelForm({ ...fuelForm, date: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                <input type="number" step="any" required placeholder="Odometer (km)" value={fuelForm.odometer} onChange={(e) => setFuelForm({ ...fuelForm, odometer: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                <input type="number" step="any" placeholder="Total Cost (₹)" value={fuelForm.total_cost} onChange={(e) => setFuelForm({ ...fuelForm, total_cost: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                <input type="number" step="any" placeholder="Litres" value={fuelForm.litres} onChange={(e) => setFuelForm({ ...fuelForm, litres: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                <input type="number" step="any" placeholder="Price / L (₹)" value={fuelForm.price_per_litre} onChange={(e) => setFuelForm({ ...fuelForm, price_per_litre: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                <Button type="submit" size="sm"><Plus className="h-3.5 w-3.5" />Add Fill</Button>
                <div className="sm:col-span-3 lg:col-span-6 flex flex-wrap gap-4 items-center">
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
                {([["fy", "Indian FY"], ["yearly", "Yearly"], ["all_time", "All-Time"]] as const).map(([k, lbl]) => (
                  <Button key={k} size="sm" variant={summaryMode === k ? "default" : "outline"} className="h-7 px-2.5 text-xs" onClick={() => setSummaryMode(k)}>
                    {lbl}
                  </Button>
                ))}
              </div>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border)] text-[var(--muted-foreground)]">
                  <tr>
                    <th className="py-1.5">Period</th>
                    <th className="py-1.5 text-right">Distance</th>
                    <th className="py-1.5 text-right">Litres</th>
                    <th className="py-1.5 text-right">Fuel Cost</th>
                    <th className="py-1.5 text-right">Weighted km/L</th>
                    <th className="py-1.5 text-right">Fuel ₹/km</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {summaryBuckets.map((b) => (
                    <tr key={b.label}>
                      <td className="py-1.5 font-medium">{b.label}</td>
                      <td className="py-1.5 text-right font-mono-num">{b.total_distance_km.toLocaleString("en-IN")} km</td>
                      <td className="py-1.5 text-right font-mono-num">{b.total_litres.toFixed(2)} L</td>
                      <td className={cn("py-1.5 text-right font-mono-num", blur)}>{formatINR(b.total_cost)}</td>
                      <td className="py-1.5 text-right font-mono-num font-semibold text-emerald-500">
                        {b.weighted_mileage_kmpl !== null ? `${b.weighted_mileage_kmpl.toFixed(2)}` : "—"}
                      </td>
                      <td className="py-1.5 text-right font-mono-num">{b.cost_per_km !== null ? `₹${b.cost_per_km.toFixed(2)}` : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>

          {(detail?.monthly_chart?.length ?? 0) > 0 && (
            <Card>
              <CardHeader><CardTitle>Monthly Distance &amp; Mileage Trend</CardTitle></CardHeader>
              <CardContent><EChartBox option={chartOption} height={220} /></CardContent>
            </Card>
          )}

          <Card>
            <CardHeader><CardTitle>Fuel Ledger</CardTitle></CardHeader>
            <CardContent className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border)] text-[var(--muted-foreground)]">
                  <tr>
                    <th className="py-1.5">Date</th>
                    <th className="py-1.5 text-right">Odometer</th>
                    <th className="py-1.5 text-right">Litres</th>
                    <th className="py-1.5 text-right">Price/L</th>
                    <th className="py-1.5 text-right">Cost</th>
                    <th className="py-1.5 text-right">Trip km</th>
                    <th className="py-1.5 text-right">Mileage</th>
                    <th className="py-1.5">Flags</th>
                    <th className="py-1.5 text-right">Del</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {(detail?.fuel_logs ?? []).map((f) => (
                    <tr key={f.id}>
                      <td className="py-1.5 font-mono-num">{formatDateIN(f.date)}</td>
                      <td className="py-1.5 text-right font-mono-num">{f.odometer.toLocaleString("en-IN")}</td>
                      <td className="py-1.5 text-right font-mono-num">{f.litres.toFixed(2)}</td>
                      <td className="py-1.5 text-right font-mono-num">₹{f.price_per_litre.toFixed(2)}</td>
                      <td className={cn("py-1.5 text-right font-mono-num", blur)}>{formatINR(f.total_cost)}</td>
                      <td className="py-1.5 text-right font-mono-num">{f.distance_km !== null ? `${f.distance_km.toFixed(1)}` : "—"}</td>
                      <td className="py-1.5 text-right font-mono-num font-semibold text-emerald-500">
                        {f.mileage_kmpl !== null ? `${f.mileage_kmpl.toFixed(2)} km/L` : "—"}
                      </td>
                      <td className="py-1.5">
                        {!f.is_full_tank && <Badge variant="amber">Partial</Badge>}
                        {f.missed_previous_fill && <Badge variant="rose">Reset</Badge>}
                      </td>
                      <td className="py-1.5 text-right">
                        <Button size="icon" variant="ghost" onClick={async () => { await deleteFuelLog(vehicleId, f.id); await load(); }}>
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
          <CardHeader><CardTitle>FASTag, Tolls, Parking &amp; Annual Passes</CardTitle></CardHeader>
          <CardContent className="space-y-4 text-xs">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await addFastagLog(vehicleId, {
                  date: ftForm.date,
                  entry_type: ftForm.entry_type,
                  description: ftForm.description.trim(),
                  amount: Number(ftForm.amount),
                  pass_expiry_date: ftForm.pass_expiry_date || null,
                });
                setFtForm((f) => ({ ...f, description: "", amount: "", pass_expiry_date: "" }));
                await load();
              }}
              className="grid gap-2 sm:grid-cols-6"
            >
              <input type="date" required value={ftForm.date} onChange={(e) => setFtForm({ ...ftForm, date: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
              <select value={ftForm.entry_type} onChange={(e) => setFtForm({ ...ftForm, entry_type: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2">
                {["TOLL", "PARKING", "ANNUAL_PASS", "RECHARGE", "OTHER"].map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
              <input required placeholder="Description / Plaza" value={ftForm.description} onChange={(e) => setFtForm({ ...ftForm, description: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 sm:col-span-2" />
              <input type="number" step="any" required placeholder="Amount (₹)" value={ftForm.amount} onChange={(e) => setFtForm({ ...ftForm, amount: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
              <Button type="submit" size="sm"><Plus className="h-3.5 w-3.5" />Add</Button>
            </form>
            <div className="divide-y divide-[var(--border)]">
              {(detail?.fastag_logs ?? []).map((ft) => (
                <div key={ft.id} className="flex items-center justify-between py-2">
                  <div>
                    <Badge variant="outline" className="mr-2">{ft.entry_type}</Badge>
                    <span className="font-medium">{ft.description}</span>
                    <span className="ml-2 text-[var(--muted-foreground)] font-mono-num">{formatDateIN(ft.date)}</span>
                    {ft.pass_expiry_date && <span className="ml-2 text-amber-400">Exp: {formatDateIN(ft.pass_expiry_date)}</span>}
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={cn("font-mono-num font-semibold", blur)}>{formatINR(ft.amount)}</span>
                    <Button size="icon" variant="ghost" onClick={async () => { await deleteFastagLog(vehicleId, ft.id); await load(); }}>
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
            <CardHeader>
              <CardTitle>Add Service Visit (Itemized + Auto Intervals)</CardTitle>
              <CardDescription>Supports negative amounts for discounts, loyalty points, or insurance claim credits</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  await addServiceVisit(vehicleId, {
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
                  });
                  setSvcForm({ date: new Date().toISOString().slice(0, 10), odometer: "", title: "", workshop: "", notes: "" });
                  setSvcItems([{ component_key: "engine_oil", item_type: "PART", description: "", amount: "" }]);
                  await load();
                }}
                className="space-y-3"
              >
                <div className="grid gap-2 sm:grid-cols-4">
                  <input type="date" required value={svcForm.date} onChange={(e) => setSvcForm({ ...svcForm, date: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                  <input type="number" step="any" required placeholder="Odometer (km)" value={svcForm.odometer} onChange={(e) => setSvcForm({ ...svcForm, odometer: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
                  <input required placeholder="Visit Title (e.g. 20k Service)" value={svcForm.title} onChange={(e) => setSvcForm({ ...svcForm, title: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2" />
                  <input placeholder="Workshop (optional)" value={svcForm.workshop} onChange={(e) => setSvcForm({ ...svcForm, workshop: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2" />
                </div>
                <div className="space-y-1.5">
                  {svcItems.map((it, idx) => (
                    <div key={idx} className="grid gap-2 sm:grid-cols-5">
                      <select
                        value={it.component_key}
                        onChange={(e) => setSvcItems((arr) => arr.map((x, i) => (i === idx ? { ...x, component_key: e.target.value } : x)))}
                        className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2"
                      >
                        {COMPONENT_OPTIONS.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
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
                  <Button type="submit" size="sm"><Wrench className="h-3.5 w-3.5" />Save Service Visit</Button>
                </div>
              </form>
            </CardContent>
          </Card>

          {(detail?.service_visits ?? []).map((sv) => (
            <Card key={sv.id}>
              <CardHeader className="pb-2 flex flex-row items-center justify-between">
                <div>
                  <CardTitle className="text-sm">{sv.title}</CardTitle>
                  <CardDescription className="text-xs">
                    {formatDateIN(sv.date)} &bull; {sv.odometer.toLocaleString("en-IN")} km{sv.workshop ? ` • ${sv.workshop}` : ""}
                  </CardDescription>
                </div>
                <div className="flex items-center gap-2">
                  <span className={cn("font-mono-num font-semibold text-sm", blur)}>{formatINR(sv.visit_total)}</span>
                  <Button size="icon" variant="ghost" onClick={async () => { await deleteServiceVisit(vehicleId, sv.id); await load(); }}>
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
          <CardHeader><CardTitle>Accessories &amp; Upgrades</CardTitle></CardHeader>
          <CardContent className="space-y-4 text-xs">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await addVehicleAccessory(vehicleId, {
                  item_name: accForm.item_name.trim(),
                  date: accForm.date,
                  amount: Number(accForm.amount),
                  category: accForm.category.trim() || null,
                });
                setAccForm({ item_name: "", date: new Date().toISOString().slice(0, 10), amount: "", category: "" });
                await load();
              }}
              className="grid gap-2 sm:grid-cols-5"
            >
              <input required placeholder="Item Name (e.g. Dashcam)" value={accForm.item_name} onChange={(e) => setAccForm({ ...accForm, item_name: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 sm:col-span-2" />
              <input type="date" required value={accForm.date} onChange={(e) => setAccForm({ ...accForm, date: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
              <input type="number" step="any" required placeholder="Amount (₹)" value={accForm.amount} onChange={(e) => setAccForm({ ...accForm, amount: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
              <Button type="submit" size="sm"><Plus className="h-3.5 w-3.5" />Add</Button>
            </form>
            <div className="divide-y divide-[var(--border)]">
              {(detail?.accessories ?? []).map((a) => (
                <div key={a.id} className="flex items-center justify-between py-2">
                  <div>
                    <span className="font-medium">{a.item_name}</span>
                    <span className="ml-2 text-[var(--muted-foreground)] font-mono-num">{formatDateIN(a.date)}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={cn("font-mono-num font-semibold", blur)}>{formatINR(a.amount)}</span>
                    <Button size="icon" variant="ghost" onClick={async () => { await deleteVehicleAccessory(vehicleId, a.id); await load(); }}>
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
          <CardHeader>
            <CardTitle>Shared Trip Reimbursements &amp; Recoveries</CardTitle>
            <CardDescription>Deducted from Gross Total to calculate your Net Out-of-Pocket expense &amp; Net ₹/km</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 text-xs">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await addVehicleReimbursement(vehicleId, {
                  date: reimbForm.date,
                  payer_name: reimbForm.payer_name.trim() || null,
                  description: reimbForm.description.trim() || null,
                  amount: Number(reimbForm.amount),
                });
                setReimbForm({ date: new Date().toISOString().slice(0, 10), payer_name: "", description: "", amount: "" });
                await load();
              }}
              className="grid gap-2 sm:grid-cols-5"
            >
              <input type="date" required value={reimbForm.date} onChange={(e) => setReimbForm({ ...reimbForm, date: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
              <input placeholder="Payer (optional)" value={reimbForm.payer_name} onChange={(e) => setReimbForm({ ...reimbForm, payer_name: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2" />
              <input placeholder="Trip / Description" value={reimbForm.description} onChange={(e) => setReimbForm({ ...reimbForm, description: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2" />
              <input type="number" step="any" required placeholder="Amount (₹)" value={reimbForm.amount} onChange={(e) => setReimbForm({ ...reimbForm, amount: e.target.value })} className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num" />
              <Button type="submit" size="sm"><Plus className="h-3.5 w-3.5" />Add</Button>
            </form>
            <div className="divide-y divide-[var(--border)]">
              {(detail?.reimbursements ?? []).map((r) => (
                <div key={r.id} className="flex items-center justify-between py-2">
                  <div>
                    <span className="font-medium">{r.description || "Shared Trip"}</span>
                    {r.payer_name && <span className="ml-2 text-[var(--muted-foreground)]">({r.payer_name})</span>}
                    <span className="ml-2 text-[var(--muted-foreground)] font-mono-num">{formatDateIN(r.date)}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={cn("font-mono-num font-semibold text-emerald-500", blur)}>+{formatINR(r.amount)}</span>
                    <Button size="icon" variant="ghost" onClick={async () => { await deleteVehicleReimbursement(vehicleId, r.id); await load(); }}>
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
          <CardHeader>
            <CardTitle>Vehicle Notes (Firmware, Specs, Mods)</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4 text-xs">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await addVehicleNote(vehicleId, {
                  title: noteForm.title.trim(),
                  tag: noteForm.tag.trim() || null,
                  content: noteForm.content.trim(),
                  is_pinned: noteForm.is_pinned,
                });
                setNoteForm({ title: "", tag: "General", content: "", is_pinned: false });
                await load();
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
                <Button type="submit" size="sm"><Plus className="h-3.5 w-3.5" />Save Note</Button>
              </div>
            </form>
            <div className="grid gap-3 md:grid-cols-2">
              {(detail?.notes ?? []).map((n) => (
                <div key={n.id} className={cn("rounded-lg border p-3 space-y-1.5", n.is_pinned ? "border-emerald-500/40 bg-emerald-500/5" : "border-[var(--border)]")}>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-semibold">
                      {n.is_pinned && <Pin className="h-3 w-3 text-emerald-500" />}
                      <span>{n.title}</span>
                      {n.tag && <Badge variant="outline">{n.tag}</Badge>}
                    </div>
                    <div className="flex items-center gap-1">
                      <Button size="icon" variant="ghost" onClick={async () => { await updateVehicleNote(vehicleId, n.id, { is_pinned: !n.is_pinned }); await load(); }}>
                        <Pin className="h-3.5 w-3.5" />
                      </Button>
                      <Button size="icon" variant="ghost" onClick={async () => { await deleteVehicleNote(vehicleId, n.id); await load(); }}>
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
    </AppShell>
  );
}
