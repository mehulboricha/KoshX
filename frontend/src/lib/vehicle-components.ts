import type { UserUiPreferences } from "@/lib/api";

export interface VehicleComponentOption {
  key: string;
  label: string;
}

export const DEFAULT_VEHICLE_COMPONENTS: VehicleComponentOption[] = [
  { key: "engine_oil", label: "Engine Oil" },
  { key: "air_filter", label: "Air Filter" },
  { key: "cabin_filter", label: "Cabin / AC Filter" },
  { key: "spark_plugs", label: "Spark Plugs" },
  { key: "brake_flush", label: "Brake Fluid Flush" },
  { key: "transfer_case_oil", label: "Transfer Case Oil" },
  { key: "transmission_oil", label: "Transmission Oil" },
  { key: "differential_oil", label: "Differential Oil" },
  { key: "battery", label: "Battery" },
  { key: "tyres", label: "Tyres / Alignment" },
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

export function getComponentLabelMap(prefs?: UserUiPreferences): Record<string, string> {
  const map: Record<string, string> = {};
  for (const c of DEFAULT_VEHICLE_COMPONENTS) {
    map[c.key] = c.label;
  }
  for (const c of getVehicleComponents(prefs)) {
    map[c.key] = c.label;
  }
  return map;
}
