"use client";

import * as React from "react";
import Link from "next/link";
import { Car, Fuel, Gauge, Pencil, Plus, RotateCcw, SlidersHorizontal, Trash2, X } from "lucide-react";
import { AppShell } from "@/components/layout/app-shell";
import { useAppTheme } from "@/components/theme-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  addFuelLog,
  createVehicle,
  deleteVehicle,
  fetchVehicles,
  onSwrUpdated,
  updateVehicle,
  updateVehicleOdometer,
  type VehicleSummaryItem,
} from "@/lib/api";
import { formatDateIN, formatINR, getTodayIST } from "@/lib/format";
import { useUserPreferences } from "@/lib/user-prefs";
import {
  DEFAULT_VEHICLE_COMPONENTS,
  getVehicleComponents,
  slugifyComponentKey,
  type VehicleComponentOption,
} from "@/lib/vehicle-components";
import { cn } from "@/lib/utils";

const EMPTY_VEHICLE_FORM = {
  name: "",
  registration_no: "",
  make: "",
  model: "",
  year: String(new Date().getFullYear()),
  fuel_type: "PETROL",
  tank_capacity: "",
  purchase_date: getTodayIST(),
  purchase_odometer: "0",
  is_archived: false,
};

export default function VehiclesPage() {
  const { privacyMode } = useAppTheme();
  const blur = privacyMode ? "privacy-blur" : "";
  const { prefs, updatePrefs } = useUserPreferences();
  const components = React.useMemo(() => getVehicleComponents(prefs), [prefs]);

  const [compModalOpen, setCompModalOpen] = React.useState(false);
  const [newCompLabel, setNewCompLabel] = React.useState("");
  const [newCompKm, setNewCompKm] = React.useState("");
  const [newCompMonths, setNewCompMonths] = React.useState("");
  const [editingCompKey, setEditingCompKey] = React.useState<string | null>(null);
  const [editingCompLabel, setEditingCompLabel] = React.useState("");
  const [editingCompKm, setEditingCompKm] = React.useState("");
  const [editingCompMonths, setEditingCompMonths] = React.useState("");

  const [vehicles, setVehicles] = React.useState<VehicleSummaryItem[]>([]);
  const [includeArchived, setIncludeArchived] = React.useState(false);
  const [vehicleModalOpen, setVehicleModalOpen] = React.useState(false);
  const [editingVehicleId, setEditingVehicleId] = React.useState<number | null>(null);
  const [vForm, setVForm] = React.useState({ ...EMPTY_VEHICLE_FORM });
  const [deleteTarget, setDeleteTarget] = React.useState<VehicleSummaryItem | null>(null);
  const [odoTarget, setOdoTarget] = React.useState<VehicleSummaryItem | null>(null);
  const [odoVal, setOdoVal] = React.useState("");
  const [odoDate, setOdoDate] = React.useState(getTodayIST());

  const [quickOpen, setQuickOpen] = React.useState(false);

  React.useEffect(() => {
    if (!vehicleModalOpen && !deleteTarget && !quickOpen && !compModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (deleteTarget) setDeleteTarget(null);
      else if (compModalOpen) setCompModalOpen(false);
      else if (vehicleModalOpen) setVehicleModalOpen(false);
      else if (quickOpen) setQuickOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [vehicleModalOpen, deleteTarget, quickOpen, compModalOpen]);
  const [saving, setSaving] = React.useState(false);
  const [warnings, setWarnings] = React.useState<string[]>([]);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  const [refuel, setRefuel] = React.useState({
    vehicle_id: 0,
    date: getTodayIST(),
    odometer: "",
    total_cost: "",
    litres: "",
    price_per_litre: "",
    is_full_tank: true,
    missed_previous_fill: false,
    notes: "",
  });

  const load = React.useCallback(async () => {
    try {
      const res = await fetchVehicles(includeArchived);
      setVehicles(res.vehicles);
      if (res.vehicles.length > 0) {
        setRefuel((r) => (r.vehicle_id === 0 ? { ...r, vehicle_id: res.vehicles[0].id } : r));
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to load vehicles");
    }
  }, [includeArchived]);

  React.useEffect(() => {
    load();
  }, [load]);

  React.useEffect(() => onSwrUpdated(["/vehicles"], () => void load()), [load]);

  React.useEffect(() => {
    if (!vehicleModalOpen && !quickOpen && !compModalOpen && !odoTarget && !deleteTarget) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setVehicleModalOpen(false);
        setQuickOpen(false);
        setCompModalOpen(false);
        setOdoTarget(null);
        setDeleteTarget(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [vehicleModalOpen, quickOpen, compModalOpen, odoTarget, deleteTarget]);

  const openAddVehicle = () => {
    setEditingVehicleId(null);
    setVForm({ ...EMPTY_VEHICLE_FORM, purchase_date: getTodayIST() });
    setVehicleModalOpen(true);
  };

  const openEditVehicle = (v: VehicleSummaryItem, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setEditingVehicleId(v.id);
    setVForm({
      name: v.name,
      registration_no: v.registration_no,
      make: v.make,
      model: v.model,
      year: v.year !== null ? String(v.year) : "",
      fuel_type: v.fuel_type,
      tank_capacity: v.tank_capacity !== null ? String(v.tank_capacity) : "",
      purchase_date: v.purchase_date ?? "",
      purchase_odometer: String(v.purchase_odometer),
      is_archived: v.is_archived,
    });
    setVehicleModalOpen(true);
  };

  const openQuickRefuelFor = (vehicleId: number, e?: React.MouseEvent) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    setRefuel((r) => ({ ...r, vehicle_id: vehicleId, date: getTodayIST() }));
    setQuickOpen(true);
  };

  const handleSaveVehicle = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErrorMsg(null);
    try {
      const payload: Record<string, unknown> = {
        name: vForm.name.trim(),
        registration_no: vForm.registration_no.trim().toUpperCase(),
        make: vForm.make.trim(),
        model: vForm.model.trim(),
        year: vForm.year ? Number(vForm.year) : null,
        fuel_type: vForm.fuel_type,
        tank_capacity: vForm.tank_capacity ? Number(vForm.tank_capacity) : null,
        purchase_date: vForm.purchase_date || null,
        purchase_odometer: Number(vForm.purchase_odometer || 0),
      };
      if (editingVehicleId !== null) {
        payload.is_archived = vForm.is_archived;
        await updateVehicle(editingVehicleId, payload);
      } else {
        await createVehicle(payload);
      }
      setVehicleModalOpen(false);
      await load();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to save vehicle");
    } finally {
      setSaving(false);
    }
  };

  const computedHint = React.useMemo(() => {
    const c = Number(refuel.total_cost);
    const l = Number(refuel.litres);
    const p = Number(refuel.price_per_litre);
    if (c > 0 && l > 0 && !refuel.price_per_litre) return `Calc Price/L: ₹${(c / l).toFixed(2)}`;
    if (c > 0 && p > 0 && !refuel.litres) return `Calc Litres: ${(c / p).toFixed(3)} L`;
    if (l > 0 && p > 0 && !refuel.total_cost) return `Calc Total Cost: ₹${(l * p).toFixed(2)}`;
    return "Enter any 2 of Total Cost, Litres, and Price/L";
  }, [refuel.total_cost, refuel.litres, refuel.price_per_litre]);

  const handleQuickRefuel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!refuel.vehicle_id) return;
    setSaving(true);
    setWarnings([]);
    setErrorMsg(null);
    try {
      const res = await addFuelLog(refuel.vehicle_id, {
        date: refuel.date,
        odometer: Number(refuel.odometer),
        total_cost: refuel.total_cost ? Number(refuel.total_cost) : null,
        litres: refuel.litres ? Number(refuel.litres) : null,
        price_per_litre: refuel.price_per_litre ? Number(refuel.price_per_litre) : null,
        is_full_tank: refuel.is_full_tank,
        missed_previous_fill: refuel.missed_previous_fill,
        notes: refuel.notes.trim() || null,
      });
      if (res.warnings?.length) setWarnings(res.warnings);
      setQuickOpen(false);
      setRefuel((r) => ({ ...r, odometer: "", total_cost: "", litres: "", price_per_litre: "", notes: "" }));
      await load();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to save fuel log");
    } finally {
      setSaving(false);
    }
  };

  return (
    <AppShell onDataMutated={load}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-lg font-semibold">Garage &amp; Vehicle Logs</h1>
            <Badge variant="outline">Standalone</Badge>
          </div>
          <p className="text-xs text-[var(--muted-foreground)]">
            Tank-to-tank mileage, FASTag, itemized service intervals, accessories, recoveries &amp; notes (excluded from Net Worth)
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => setCompModalOpen(true)}>
            <SlidersHorizontal className="h-3.5 w-3.5" />
            Service Components
          </Button>
          {vehicles.length > 0 && (
            <Button size="sm" variant="outline" onClick={() => openQuickRefuelFor(refuel.vehicle_id || vehicles[0].id)}>
              <Fuel className="h-3.5 w-3.5 text-emerald-500" />
              Quick Refuel
            </Button>
          )}
          <Button size="sm" onClick={openAddVehicle}>
            <Plus className="h-3.5 w-3.5" />
            Add Vehicle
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

      <div className="flex items-center justify-end">
        <label className="flex items-center gap-1.5 text-xs text-[var(--muted-foreground)] cursor-pointer">
          <input
            type="checkbox"
            checked={includeArchived}
            onChange={(e) => setIncludeArchived(e.target.checked)}
          />
          Show Archived Vehicles
        </label>
      </div>

      {vehicles.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-xs text-[var(--muted-foreground)] space-y-3">
            <Car className="mx-auto h-8 w-8 opacity-40" />
            <div className="space-y-1">
              <p className="text-sm font-medium text-[var(--foreground)]">No vehicles in your Garage yet</p>
              <p>Track fuel mileage, FASTag tolls, service intervals, PUC expiry &amp; odometer readings.</p>
            </div>
            <Button size="sm" onClick={openAddVehicle}>
              <Plus className="h-3.5 w-3.5" />
              Add First Vehicle
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {vehicles.map((v) => (
            <Link key={v.id} href={`/vehicles/${v.id}`} className="block group">
              <Card className="h-full transition-colors group-hover:border-emerald-500/50">
                <CardHeader className="pb-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <CardTitle className="text-base truncate">{v.name}</CardTitle>
                        {v.is_archived && <Badge variant="outline">Archived</Badge>}
                      </div>
                      <CardDescription className="text-xs">
                        {v.make} {v.model}{v.year ? ` (${v.year})` : ""} &bull;{" "}
                        <span className="font-mono-num">{v.registration_no}</span>
                      </CardDescription>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <Badge variant="emerald">{v.fuel_type}</Badge>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-6 w-6 opacity-70 hover:opacity-100"
                        title="Update Odometer"
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setOdoTarget(v);
                          setOdoVal(String(v.live_odometer));
                          setOdoDate(getTodayIST());
                        }}
                      >
                        <Gauge className="h-3 w-3 text-sky-400" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-6 w-6 opacity-70 hover:opacity-100"
                        title="Quick Refuel"
                        onClick={(e) => openQuickRefuelFor(v.id, e)}
                      >
                        <Fuel className="h-3 w-3 text-emerald-500" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-6 w-6 opacity-70 hover:opacity-100"
                        title="Edit Vehicle"
                        onClick={(e) => openEditVehicle(v, e)}
                      >
                        <Pencil className="h-3 w-3" />
                      </Button>
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="space-y-3 text-xs">
                  <div className="grid grid-cols-2 gap-2 rounded-lg border border-[var(--border)] bg-[var(--muted)]/25 p-2.5">
                    <div>
                      <div className="text-[10px] text-[var(--muted-foreground)]">Live Odometer</div>
                      <div className="font-mono-num font-semibold">{v.live_odometer.toLocaleString("en-IN")} km</div>
                      <div className="text-[10px] text-[var(--muted-foreground)]">
                        +{v.distance_driven.toLocaleString("en-IN")} km driven
                        {v.km_per_day ? ` • ~${v.km_per_day} km/d` : ""}
                      </div>
                      {v.is_odometer_stale && v.estimated_odometer_today && (
                        <div className="text-[10px] text-amber-400">
                          Est. today: ~{Math.round(v.estimated_odometer_today).toLocaleString("en-IN")} km
                        </div>
                      )}
                    </div>
                    <div className="text-right">
                      <div className="text-[10px] text-[var(--muted-foreground)]">Weighted Mileage</div>
                      <div className="font-mono-num font-semibold text-emerald-500">
                        {v.weighted_mileage_kmpl !== null ? `${v.weighted_mileage_kmpl.toFixed(2)} km/L` : "—"}
                      </div>
                      <div className="text-[10px] text-[var(--muted-foreground)]">
                        {v.fuel_count} fills &bull; {v.service_count} services
                      </div>
                      {v.puc_expiry_date && (
                        <div className="text-[10px] text-[var(--muted-foreground)]">
                          PUC: {formatDateIN(v.puc_expiry_date)}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center justify-between text-[11px]">
                    <div>
                      <span className="text-[var(--muted-foreground)]">Gross: </span>
                      <span className={cn("font-mono-num font-medium", blur)}>{formatINR(v.gross_total)}</span>
                      {v.gross_ppkm !== null && (
                        <span className="text-[var(--muted-foreground)]"> (₹{v.gross_ppkm}/km)</span>
                      )}
                    </div>
                    <div>
                      <span className="text-[var(--muted-foreground)]">Net: </span>
                      <span className={cn("font-mono-num font-semibold text-emerald-500", blur)}>{formatINR(v.net_total)}</span>
                      {v.net_ppkm !== null && (
                        <span className="text-[var(--muted-foreground)]"> (₹{v.net_ppkm}/km)</span>
                      )}
                    </div>
                  </div>
                </CardContent>
              </Card>
            </Link>
          ))}
        </div>
      )}

      {vehicleModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 overflow-y-auto">
          <div className="w-full max-w-lg rounded-xl border border-[var(--border)] bg-[var(--card)] p-5 shadow-xl space-y-4 my-auto">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">{editingVehicleId !== null ? "Edit Vehicle" : "Add Vehicle"}</h2>
              <Button size="icon" variant="ghost" onClick={() => setVehicleModalOpen(false)}>
                <X className="h-4 w-4" />
              </Button>
            </div>
            <form onSubmit={handleSaveVehicle} className="grid gap-3 sm:grid-cols-2 text-xs">
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Nickname *</span>
                <input
                  required
                  placeholder="e.g. City Hybrid"
                  value={vForm.name}
                  onChange={(e) => setVForm({ ...vForm, name: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Registration No *</span>
                <input
                  required
                  placeholder="GJ01AB1234"
                  value={vForm.registration_no}
                  onChange={(e) => setVForm({ ...vForm, registration_no: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num uppercase"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Make *</span>
                <input
                  required
                  placeholder="Honda"
                  value={vForm.make}
                  onChange={(e) => setVForm({ ...vForm, make: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Model *</span>
                <input
                  required
                  placeholder="City e:HEV"
                  value={vForm.model}
                  onChange={(e) => setVForm({ ...vForm, model: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Fuel Type</span>
                <select
                  value={vForm.fuel_type}
                  onChange={(e) => setVForm({ ...vForm, fuel_type: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
                >
                  {["PETROL", "DIESEL", "CNG", "EV"].map((ft) => (
                    <option key={ft} value={ft}>{ft}</option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Year</span>
                <input
                  type="number"
                  value={vForm.year}
                  onChange={(e) => setVForm({ ...vForm, year: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Tank Capacity (L, optional)</span>
                <input
                  type="number"
                  step="any"
                  value={vForm.tank_capacity}
                  onChange={(e) => setVForm({ ...vForm, tank_capacity: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Purchase Date</span>
                <input
                  type="date"
                  value={vForm.purchase_date}
                  onChange={(e) => setVForm({ ...vForm, purchase_date: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--muted-foreground)]">Purchase Odometer (km)</span>
                <input
                  type="number"
                  step="any"
                  value={vForm.purchase_odometer}
                  onChange={(e) => setVForm({ ...vForm, purchase_odometer: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                />
              </label>
              {editingVehicleId !== null && (
                <label className="flex items-center gap-2 pt-5">
                  <input
                    type="checkbox"
                    checked={vForm.is_archived}
                    onChange={(e) => setVForm({ ...vForm, is_archived: e.target.checked })}
                  />
                  <span>Archived / Sold</span>
                </label>
              )}
              <div className="sm:col-span-2 flex justify-between gap-2 pt-2">
                <div>
                  {editingVehicleId !== null && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="text-rose-500 border-rose-500/40 hover:bg-rose-500/10"
                      onClick={() => {
                        const found = vehicles.find((x) => x.id === editingVehicleId);
                        if (found) {
                          setVehicleModalOpen(false);
                          setDeleteTarget(found);
                        }
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Delete
                    </Button>
                  )}
                </div>
                <div className="flex gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={() => setVehicleModalOpen(false)}>Cancel</Button>
                  <Button type="submit" size="sm" disabled={saving}>
                    {saving ? "Saving..." : editingVehicleId !== null ? "Save Changes" : "Add Vehicle"}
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
            <h2 className="text-base font-semibold">Delete Vehicle?</h2>
            <p className="text-[var(--muted-foreground)]">
              This will permanently delete <strong>{deleteTarget.name} ({deleteTarget.registration_no})</strong> and all fuel, FASTag, maintenance, accessory, recovery, and note logs.
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => setDeleteTarget(null)}>Cancel</Button>
              <Button
                size="sm"
                className="bg-rose-600 hover:bg-rose-700 text-white"
                onClick={async () => {
                  await deleteVehicle(deleteTarget.id);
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
          <div className="w-full max-w-md rounded-xl border border-[var(--border)] bg-[var(--card)] p-5 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">Quick Refuel (2-of-3 Calculator)</h2>
              <Button size="icon" variant="ghost" onClick={() => setQuickOpen(false)}>
                <X className="h-4 w-4" />
              </Button>
            </div>
            <form onSubmit={handleQuickRefuel} className="space-y-3 text-xs">
              <label className="block space-y-1">
                <span className="text-[var(--muted-foreground)]">Vehicle</span>
                <select
                  value={refuel.vehicle_id}
                  onChange={(e) => setRefuel({ ...refuel, vehicle_id: Number(e.target.value) })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
                >
                  {vehicles.map((v) => (
                    <option key={v.id} value={v.id}>{v.name} ({v.registration_no})</option>
                  ))}
                </select>
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="text-[var(--muted-foreground)]">Date *</span>
                  <input
                    type="date"
                    required
                    value={refuel.date}
                    onChange={(e) => setRefuel({ ...refuel, date: e.target.value })}
                    className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[var(--muted-foreground)]">Odometer (km) *</span>
                  <input
                    type="number"
                    step="any"
                    required
                    value={refuel.odometer}
                    onChange={(e) => setRefuel({ ...refuel, odometer: e.target.value })}
                    className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                  />
                </label>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <label className="space-y-1">
                  <span className="text-[var(--muted-foreground)]">Total Cost (₹)</span>
                  <input
                    type="number"
                    step="any"
                    placeholder="Auto"
                    value={refuel.total_cost}
                    onChange={(e) => setRefuel({ ...refuel, total_cost: e.target.value })}
                    className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[var(--muted-foreground)]">Litres</span>
                  <input
                    type="number"
                    step="any"
                    placeholder="Auto"
                    value={refuel.litres}
                    onChange={(e) => setRefuel({ ...refuel, litres: e.target.value })}
                    className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[var(--muted-foreground)]">Price / L (₹)</span>
                  <input
                    type="number"
                    step="any"
                    placeholder="Auto"
                    value={refuel.price_per_litre}
                    onChange={(e) => setRefuel({ ...refuel, price_per_litre: e.target.value })}
                    className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                  />
                </label>
              </div>
              <div className="text-[11px] text-emerald-500 font-mono-num">{computedHint}</div>
              <label className="block space-y-1">
                <span className="text-[var(--muted-foreground)]">Notes (Optional)</span>
                <input
                  placeholder="e.g. Highway trip"
                  value={refuel.notes}
                  onChange={(e) => setRefuel({ ...refuel, notes: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2"
                />
              </label>
              <div className="flex flex-wrap gap-4">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={refuel.is_full_tank}
                    onChange={(e) => setRefuel({ ...refuel, is_full_tank: e.target.checked })}
                  />
                  <span>Full Tank</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={refuel.missed_previous_fill}
                    onChange={(e) => setRefuel({ ...refuel, missed_previous_fill: e.target.checked })}
                  />
                  <span>Missed Previous Fill</span>
                </label>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setQuickOpen(false)}>Cancel</Button>
                <Button type="submit" size="sm" disabled={saving}>{saving ? "Saving..." : "Log Refuel"}</Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {compModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 overflow-y-auto">
          <div className="w-full max-w-lg rounded-xl border border-[var(--border)] bg-[var(--card)] p-5 shadow-xl space-y-4 my-auto text-xs">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold">Customize Service Components</h2>
                <p className="text-[var(--muted-foreground)]">
                  Used for Maintenance line items &amp; auto-calculated interval tracking
                </p>
              </div>
              <Button size="icon" variant="ghost" onClick={() => setCompModalOpen(false)}>
                <X className="h-4 w-4" />
              </Button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                const label = newCompLabel.trim();
                const key = slugifyComponentKey(label);
                if (!label || !key) return;
                if (components.some((c) => c.key === key)) {
                  setErrorMsg(`Component "${key}" already exists`);
                  return;
                }
                const next: VehicleComponentOption[] = [
                  ...components,
                  {
                    key,
                    label,
                    interval_km: newCompKm ? Number(newCompKm) : null,
                    interval_months: newCompMonths ? Number(newCompMonths) : null,
                  },
                ];
                updatePrefs({ veh_service_components: next });
                setNewCompLabel("");
                setNewCompKm("");
                setNewCompMonths("");
              }}
              className="grid gap-2 sm:grid-cols-4"
            >
              <input
                required
                placeholder="Component (e.g. Coolant)"
                value={newCompLabel}
                onChange={(e) => setNewCompLabel(e.target.value)}
                className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2.5 sm:col-span-2"
              />
              <input
                type="number"
                min={100}
                placeholder="Every km"
                value={newCompKm}
                onChange={(e) => setNewCompKm(e.target.value)}
                className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
              />
              <div className="flex gap-1.5">
                <input
                  type="number"
                  min={1}
                  placeholder="Months"
                  value={newCompMonths}
                  onChange={(e) => setNewCompMonths(e.target.value)}
                  className="h-8 w-20 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono-num"
                />
                <Button type="submit" size="sm">
                  <Plus className="h-3.5 w-3.5" />
                </Button>
              </div>
            </form>

            <div className="max-h-72 overflow-y-auto divide-y divide-[var(--border)] rounded-lg border border-[var(--border)]">
              {components.map((c) => (
                <div key={c.key} className="flex items-center justify-between gap-2 px-3 py-2">
                  {editingCompKey === c.key ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const lbl = editingCompLabel.trim();
                        if (!lbl) return;
                        const next = components.map((x) =>
                          x.key === c.key
                            ? {
                                ...x,
                                label: lbl,
                                interval_km: editingCompKm ? Number(editingCompKm) : null,
                                interval_months: editingCompMonths ? Number(editingCompMonths) : null,
                              }
                            : x,
                        );
                        updatePrefs({ veh_service_components: next });
                        setEditingCompKey(null);
                      }}
                      className="flex flex-1 flex-wrap items-center gap-1.5"
                    >
                      <input
                        autoFocus
                        value={editingCompLabel}
                        onChange={(e) => setEditingCompLabel(e.target.value)}
                        className="h-7 min-w-[120px] flex-1 rounded border border-[var(--border)] bg-[var(--background)] px-2"
                      />
                      <input
                        type="number"
                        min={100}
                        placeholder="km"
                        value={editingCompKm}
                        onChange={(e) => setEditingCompKm(e.target.value)}
                        className="h-7 w-20 rounded border border-[var(--border)] bg-[var(--background)] px-1.5 font-mono-num"
                      />
                      <input
                        type="number"
                        min={1}
                        placeholder="mo"
                        value={editingCompMonths}
                        onChange={(e) => setEditingCompMonths(e.target.value)}
                        className="h-7 w-16 rounded border border-[var(--border)] bg-[var(--background)] px-1.5 font-mono-num"
                      />
                      <Button type="submit" size="sm" className="h-7">Save</Button>
                      <Button type="button" size="sm" variant="ghost" className="h-7" onClick={() => setEditingCompKey(null)}>Cancel</Button>
                    </form>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                        <span className="font-medium truncate">{c.label}</span>
                        <Badge variant="outline" className="font-mono-num text-[10px]">{c.key}</Badge>
                        {(c.interval_km || c.interval_months) && (
                          <span className="text-[10px] text-[var(--muted-foreground)] font-mono-num">
                            ({c.interval_km ? `${c.interval_km.toLocaleString("en-IN")} km` : ""}
                            {c.interval_km && c.interval_months ? " / " : ""}
                            {c.interval_months ? `${c.interval_months} mo` : ""})
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <Button
                          size="icon"
                          variant="ghost"
                          className="h-7 w-7"
                          title="Edit Component"
                          onClick={() => {
                            setEditingCompKey(c.key);
                            setEditingCompLabel(c.label);
                            setEditingCompKm(c.interval_km ? String(c.interval_km) : "");
                            setEditingCompMonths(c.interval_months ? String(c.interval_months) : "");
                          }}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          className="h-7 w-7"
                          title="Delete Component"
                          onClick={() => {
                            const next = components.filter((x) => x.key !== c.key);
                            updatePrefs({ veh_service_components: next });
                          }}
                        >
                          <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                        </Button>
                      </div>
                    </>
                  )}
                </div>
              ))}
            </div>

            <div className="flex items-center justify-between pt-1">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => updatePrefs({ veh_service_components: DEFAULT_VEHICLE_COMPONENTS })}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset Defaults
              </Button>
              <Button type="button" size="sm" onClick={() => setCompModalOpen(false)}>Done</Button>
            </div>
          </div>
        </div>
      )}

      {odoTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-[var(--border)] bg-[var(--card)] p-5 shadow-2xl">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-base font-semibold">Update Odometer</h2>
              <button type="button" onClick={() => setOdoTarget(null)} className="rounded p-1 hover:bg-[var(--muted)]">
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-[var(--muted-foreground)] mb-3">
              {odoTarget.name} ({odoTarget.registration_no})
            </p>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await updateVehicleOdometer(odoTarget.id, {
                  odometer: Number(odoVal),
                  updated_at: odoDate,
                });
                setOdoTarget(null);
                await load();
              }}
              className="space-y-3 text-xs"
            >
              <div>
                <label className="block mb-1 text-[var(--muted-foreground)]">Current Odometer (km)</label>
                <input
                  type="number"
                  step="0.1"
                  inputMode="decimal"
                  required
                  value={odoVal}
                  onChange={(e) => setOdoVal(e.target.value)}
                  className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 font-mono-num"
                />
              </div>
              <div>
                <label className="block mb-1 text-[var(--muted-foreground)]">Reading Date</label>
                <input
                  type="date"
                  required
                  value={odoDate}
                  onChange={(e) => setOdoDate(e.target.value)}
                  className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 font-mono-num"
                />
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <Button type="button" variant="outline" onClick={() => setOdoTarget(null)}>
                  Cancel
                </Button>
                <Button type="submit">Save Odometer</Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AppShell>
  );
}
