import type { UserUiPreferences } from "@/lib/api";

export interface VehicleComponentOption {
  key: string;
  label: string;
  interval_km?: number | null;
  interval_months?: number | null;
}

export const DEFAULT_VEHICLE_COMPONENTS: VehicleComponentOption[] = [
  { key: "engine_oil", label: "Engine Oil", interval_km: 10000, interval_months: 12 },
  { key: "air_filter", label: "Air Filter", interval_km: 15000, interval_months: 18 },
  { key: "cabin_filter", label: "Cabin / AC Filter", interval_km: 15000, interval_months: 12 },
  { key: "spark_plugs", label: "Spark Plugs", interval_km: 30000, interval_months: 36 },
  { key: "brake_flush", label: "Brake Fluid Flush", interval_km: 30000, interval_months: 24 },
  { key: "transfer_case_oil", label: "Transfer Case Oil", interval_km: 40000, interval_months: 48 },
  { key: "transmission_oil", label: "Transmission Oil", interval_km: 40000, interval_months: 48 },
  { key: "differential_oil", label: "Differential Oil", interval_km: 40000, interval_months: 48 },
  { key: "battery", label: "Battery", interval_km: null, interval_months: 48 },
  { key: "tyres", label: "Tyres / Alignment", interval_km: 10000, interval_months: 12 },
];

export function slugifyComponentKey(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60);
}

export function getVehicleComponents(prefs?: UserUiPreferences): VehicleComponentOption[] {
  const custom = prefs?.veh_service_components;
  if (Array.isArray(custom) && custom.length > 0) {
    return custom.filter((c) => c && typeof c.key === "string" && typeof c.label === "string" && c.key.trim() !== "");
  }
  return DEFAULT_VEHICLE_COMPONENTS;
}

export function getComponentOptionMap(prefs?: UserUiPreferences): Record<string, VehicleComponentOption> {
  const map: Record<string, VehicleComponentOption> = {};
  for (const c of DEFAULT_VEHICLE_COMPONENTS) {
    map[c.key] = c;
  }
  for (const c of getVehicleComponents(prefs)) {
    map[c.key] = c;
  }
  return map;
}
