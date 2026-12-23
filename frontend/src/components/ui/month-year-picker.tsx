"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

const MONTHS = [
  { value: "01", label: "Jan" },
  { value: "02", label: "Feb" },
  { value: "03", label: "Mar" },
  { value: "04", label: "Apr" },
  { value: "05", label: "May" },
  { value: "06", label: "Jun" },
  { value: "07", label: "Jul" },
  { value: "08", label: "Aug" },
  { value: "09", label: "Sep" },
  { value: "10", label: "Oct" },
  { value: "11", label: "Nov" },
  { value: "12", label: "Dec" },
];

export interface MonthYearPickerProps {
  value: string; // YYYY-MM
  onChange: (next: string) => void;
  minYear?: number;
  maxYear?: number;
  disabled?: boolean;
  className?: string;
  selectClassName?: string;
}

export function MonthYearPicker({
  value,
  onChange,
  minYear = 2015,
  maxYear,
  disabled = false,
  className,
  selectClassName,
}: MonthYearPickerProps) {
  const currentYear = React.useMemo(() => {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
    }).formatToParts(new Date());
    return Number(parts.find((p) => p.type === "year")?.value ?? new Date().getFullYear());
  }, []);

  const topYear = maxYear ?? currentYear + 1;
  const [yrRaw, moRaw] = (value || "").split("-");
  const yrNum = Number(yrRaw) || currentYear;
  const moStr = /^\d{2}$/.test(moRaw || "") ? moRaw : "01";

  const years = React.useMemo(() => {
    const lo = Math.min(minYear, yrNum);
    const hi = Math.max(topYear, yrNum);
    const arr: number[] = [];
    for (let y = hi; y >= lo; y -= 1) {
      arr.push(y);
    }
    return arr;
  }, [minYear, topYear, yrNum]);

  const baseSelect = cn(
    "h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 text-xs font-mono-num disabled:opacity-60",
    selectClassName,
  );

  return (
    <div className={cn("flex items-center gap-1.5", className)}>
      <select
        aria-label="Month"
        disabled={disabled}
        value={moStr}
        onChange={(e) => onChange(`${String(yrNum).padStart(4, "0")}-${e.target.value}`)}
        className={baseSelect}
      >
        {MONTHS.map((m) => (
          <option key={m.value} value={m.value}>
            {m.label}
          </option>
        ))}
      </select>
      <select
        aria-label="Year"
        disabled={disabled}
        value={String(yrNum).padStart(4, "0")}
        onChange={(e) => onChange(`${e.target.value}-${moStr}`)}
        className={baseSelect}
      >
        {years.map((y) => (
          <option key={y} value={String(y)}>
            {y}
          </option>
        ))}
      </select>
    </div>
  );
}
