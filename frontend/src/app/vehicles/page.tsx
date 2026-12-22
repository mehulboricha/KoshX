"use client";

import * as React from "react";
import Link from "next/link";
import { Car, Fuel, Plus, X } from "lucide-react";
import { AppShell } from "@/components/layout/app-shell";
import { useAppTheme } from "@/components/theme-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  addFuelLog,
  createVehicle,
  fetchVehicles,
  type VehicleSummaryItem,
} from "@/lib/api";
import { formatINR } from "@/lib/format";
import { cn } from "@/lib/utils";

export default function VehiclesPage() {
  const { privacyMode } = useAppTheme();
  const blur = privacyMode ? "privacy-blur" : "";

  const [vehicles, setVehicles] = React.useState<VehicleSummaryItem[]>([]);
  const [includeArchived, setIncludeArchived] = React.useState(false);
  const [addOpen, setAddOpen] = React.useState(false);
  const [quickOpen, setQuickOpen] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [warnings, setWarnings] = React.useState<string[]>([]);

  const [vForm, setVForm] = React.useState({
    name: "",
    registration_no: "",
    make: "",
    model: "",
    year: String(new Date().getFullYear()),
    fuel_type: "PETROL",
    tank_capacity: "",
    purchase_date: new Date().toISOString().slice(0, 10),
    purchase_odometer: "0",
  });

  const [refuel, setRefuel] = React.useState({
    vehicle_id: 0,
    date: new Date().toISOString().slice(0, 10),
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
      if (res.vehicles.length > 0 && refuel.vehicle_id === 0) {
        setRefuel((r) => ({ ...r, vehicle_id: res.vehicles[0].id }));
      }
    } catch {
      // ignore
    }
  }, [includeArchived, refuel.vehicle_id]);

  React.useEffect(() => {
    load();
  }, [load]);

  const handleCreateVehicle = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await createVehicle({
        name: vForm.name.trim(),
        registration_no: vForm.registration_no.trim().toUpperCase(),
        make: vForm.make.trim(),
        model: vForm.model.trim(),
        year: vForm.year ? Number(vForm.year) : null,
        fuel_type: vForm.fuel_type,
        tank_capacity: vForm.tank_capacity ? Number(vForm.tank_capacity) : null,
        purchase_date: vForm.purchase_date || null,
        purchase_odometer: Number(vForm.purchase_odometer || 0),
      });
      setAddOpen(false);
      setVForm((f) => ({ ...f, name: "", registration_no: "", make: "", model: "" }));
      await load();
    } finally {
      setSaving(false);
    }
  };

  // Live 2-of-3 hint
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
          {vehicles.length > 0 && (
            <Button size="sm" variant="outline" onClick={() => setQuickOpen(true)}>
              <Fuel className="h-3.5 w-3.5 text-emerald-500" />
              Quick Refuel
            </Button>
          )}
          <Button size="sm" onClick={() => setAddOpen(true)}>
            <Plus className="h-3.5 w-3.5" />
            Add Vehicle
          </Button>
        </div>
      </div>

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
        <label className="flex items-center gap-1.5 text-xs text-[var(--muted-foreground)]">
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
          <CardContent className="py-10 text-center text-xs text-[var(--muted-foreground)] space-y-2">
            <Car className="mx-auto h-7 w-7 opacity-40" />
            <p>No vehicles in your Garage yet. Click &ldquo;Add Vehicle&rdquo; to start logging fuel, FASTag &amp; service history.</p>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {vehicles.map((v) => (
            <Link key={v.id} href={`/vehicles/${v.id}`} className="block group">
              <Card className="h-full transition-colors group-hover:border-emerald-500/50">
                <CardHeader className="pb-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <CardTitle className="text-base">{v.name}</CardTitle>
                      <CardDescription className="text-xs">
                        {v.make} {v.model}{v.year ? ` (${v.year})` : ""} &bull;{" "}
                        <span className="font-mono-num">{v.registration_no}</span>
                      </CardDescription>
                    </div>
                    <Badge variant="emerald">{v.fuel_type}</Badge>
                  </div>
                </CardHeader>
                <CardContent className="space-y-3 text-xs">
                  <div className="grid grid-cols-2 gap-2 rounded-lg border border-[var(--border)] bg-[var(--muted)]/25 p-2.5">
                    <div>
                      <div className="text-[10px] text-[var(--muted-foreground)]">Live Odometer</div>
                      <div className="font-mono-num font-semibold">{v.live_odometer.toLocaleString("en-IN")} km</div>
                      <div className="text-[10px] text-[var(--muted-foreground)]">
                        +{v.distance_driven.toLocaleString("en-IN")} km driven
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-[10px] text-[var(--muted-foreground)]">Weighted Mileage</div>
                      <div className="font-mono-num font-semibold text-emerald-500">
                        {v.weighted_mileage_kmpl !== null ? `${v.weighted_mileage_kmpl.toFixed(2)} km/L` : "—"}
                      </div>
                      <div className="text-[10px] text-[var(--muted-foreground)]">
                        {v.fuel_count} fills &bull; {v.service_count} services
                      </div>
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

      {addOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 overflow-y-auto">
          <div className="w-full max-w-lg rounded-xl border border-[var(--border)] bg-[var(--card)] p-5 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">Add Vehicle</h2>
              <Button size="icon" variant="ghost" onClick={() => setAddOpen(false)}>
                <X className="h-4 w-4" />
              </Button>
            </div>
            <form onSubmit={handleCreateVehicle} className="grid gap-3 sm:grid-cols-2 text-xs">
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
                <span className="text-[var(--muted-foreground)]">Purchase Odometer (km)</span>
                <input
                  type="number"
                  step="any"
                  value={vForm.purchase_odometer}
                  onChange={(e) => setVForm({ ...vForm, purchase_odometer: e.target.value })}
                  className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                />
              </label>
              <div className="sm:col-span-2 flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setAddOpen(false)}>Cancel</Button>
                <Button type="submit" size="sm" disabled={saving}>{saving ? "Saving..." : "Add Vehicle"}</Button>
              </div>
            </form>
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
    </AppShell>
  );
}
