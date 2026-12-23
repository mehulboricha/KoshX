"use client";

import * as React from "react";
import { Calendar } from "lucide-react";
import { formatDateIN, parseDateINToISO } from "@/lib/format";
import { cn } from "@/lib/utils";

interface DateInputProps {
  value: string;
  onChange: (isoDate: string) => void;
  placeholder?: string;
  className?: string;
  required?: boolean;
  "aria-label"?: string;
}

export function DateInput({
  value,
  onChange,
  placeholder = "DD-MM-YYYY",
  className,
  required,
  "aria-label": ariaLabel,
}: DateInputProps) {
  const [text, setText] = React.useState(() => (value ? formatDateIN(value) : ""));
  const pickerRef = React.useRef<HTMLInputElement | null>(null);

  React.useEffect(() => {
    setText(value ? formatDateIN(value) : "");
  }, [value]);

  const commitText = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      if (!required) onChange("");
      else setText(value ? formatDateIN(value) : "");
      return;
    }
    const iso = parseDateINToISO(trimmed);
    if (iso) {
      onChange(iso);
      setText(formatDateIN(iso));
    } else {
      setText(value ? formatDateIN(value) : "");
    }
  };

  return (
    <div className="relative flex items-center w-full">
      <input
        type="text"
        inputMode="numeric"
        value={text}
        placeholder={placeholder}
        aria-label={ariaLabel ?? placeholder}
        required={required}
        onChange={(e) => {
          const val = e.target.value;
          setText(val);
          const iso = parseDateINToISO(val);
          if (iso) onChange(iso);
        }}
        onBlur={() => commitText(text)}
        className={cn(
          "h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] pl-2 pr-7 text-xs font-mono-num",
          className,
        )}
      />
      <button
        type="button"
        tabIndex={-1}
        aria-label="Open calendar picker"
        onClick={() => {
          const el = pickerRef.current;
          if (!el) return;
          try {
            if (typeof el.showPicker === "function") el.showPicker();
            else el.click();
          } catch {
            el.click();
          }
        }}
        className="absolute right-1.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)] cursor-pointer"
      >
        <Calendar className="h-3.5 w-3.5" />
      </button>
      <input
        ref={pickerRef}
        type="date"
        tabIndex={-1}
        aria-hidden="true"
        value={/^\d{4}-\d{2}-\d{2}$/.test(value) ? value : ""}
        onChange={(e) => {
          if (e.target.value) {
            onChange(e.target.value);
            setText(formatDateIN(e.target.value));
          }
        }}
        className="sr-only"
      />
    </div>
  );
}
