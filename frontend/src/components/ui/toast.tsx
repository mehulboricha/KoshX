"use client";

import * as React from "react";
import { CheckCircle2, Info, X, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";

export type ToastTone = "success" | "error" | "info";

interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
}

const TOAST_EVENT = "koshx:toast";

export function showToast(message: string, tone: ToastTone = "info") {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(TOAST_EVENT, { detail: { message, tone } }));
}

export function ToastHost() {
  const [items, setItems] = React.useState<ToastItem[]>([]);
  const nextIdRef = React.useRef(1);

  React.useEffect(() => {
    const onToast = (e: Event) => {
      const detail = (e as CustomEvent<{ message?: string; tone?: ToastTone }>).detail;
      if (!detail?.message) return;
      const id = nextIdRef.current++;
      const tone = detail.tone ?? "info";
      setItems((prev) => [...prev.slice(-2), { id, message: detail.message!, tone }]);
      window.setTimeout(() => {
        setItems((prev) => prev.filter((item) => item.id !== id));
      }, 3600);
    };
    window.addEventListener(TOAST_EVENT, onToast);
    return () => window.removeEventListener(TOAST_EVENT, onToast);
  }, []);

  if (items.length === 0) return null;

  return (
    <div
      className="fixed right-3 left-3 sm:left-auto sm:right-5 bottom-[calc(4.25rem+env(safe-area-inset-bottom))] md:bottom-5 z-50 flex flex-col gap-2 sm:w-80 pointer-events-none"
      aria-live="polite"
    >
      {items.map((item) => (
        <div
          key={item.id}
          className={cn(
            "pointer-events-auto flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-xs shadow-lg",
            item.tone === "success" && "border-emerald-500/40 bg-[var(--card)] text-emerald-400",
            item.tone === "error" && "border-rose-500/40 bg-[var(--card)] text-rose-400",
            item.tone === "info" && "border-[var(--border)] bg-[var(--card)] text-[var(--foreground)]",
          )}
        >
          <span className="flex items-center gap-2 min-w-0">
            {item.tone === "success" ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : item.tone === "error" ? (
              <XCircle className="h-4 w-4 shrink-0" />
            ) : (
              <Info className="h-4 w-4 shrink-0 text-sky-400" />
            )}
            <span className="truncate">{item.message}</span>
          </span>
          <button
            type="button"
            onClick={() => setItems((prev) => prev.filter((t) => t.id !== item.id))}
            aria-label="Dismiss notification"
            className="rounded p-0.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)] cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
