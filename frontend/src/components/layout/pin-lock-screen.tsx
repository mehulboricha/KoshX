"use client";

import * as React from "react";
import { Delete, Lock, LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { AuthUser } from "@/lib/api";
import { cn } from "@/lib/utils";

const PIN_LENGTH = 6;
const KEYPAD_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "CLR", "0", "DEL"] as const;

export function PinLockScreen({
  user,
  onUnlock,
  onSignOut,
}: {
  user: AuthUser;
  onUnlock: (pin: string) => Promise<void>;
  onSignOut: () => Promise<void>;
}) {
  const [digits, setDigits] = React.useState("");
  const [err, setErr] = React.useState<string | null>(null);
  const [verifying, setVerifying] = React.useState(false);
  const [shake, setShake] = React.useState(false);
  const submittingRef = React.useRef(false);

  const submitPin = React.useCallback(
    async (pinValue: string) => {
      if (submittingRef.current || pinValue.length !== PIN_LENGTH) return;
      submittingRef.current = true;
      setVerifying(true);
      setErr(null);
      try {
        await onUnlock(pinValue);
        setDigits("");
      } catch (e) {
        setErr(e instanceof Error ? e.message : "Invalid 6-digit PIN");
        setDigits("");
        setShake(true);
        window.setTimeout(() => setShake(false), 380);
      } finally {
        setVerifying(false);
        submittingRef.current = false;
      }
    },
    [onUnlock],
  );

  const appendDigit = React.useCallback(
    (d: string) => {
      if (verifying || submittingRef.current) return;
      setErr(null);
      setDigits((prev) => {
        if (prev.length >= PIN_LENGTH) return prev;
        const next = prev + d;
        if (next.length === PIN_LENGTH) {
          void submitPin(next);
        }
        return next;
      });
    },
    [submitPin, verifying],
  );

  const backspace = React.useCallback(() => {
    if (verifying || submittingRef.current) return;
    setErr(null);
    setDigits((prev) => prev.slice(0, -1));
  }, [verifying]);

  const clearAll = React.useCallback(() => {
    if (verifying || submittingRef.current) return;
    setErr(null);
    setDigits("");
  }, [verifying]);

  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (/^[0-9]$/.test(e.key)) {
        e.preventDefault();
        appendDigit(e.key);
      } else if (e.key === "Backspace") {
        e.preventDefault();
        backspace();
      } else if (e.key === "Escape") {
        e.preventDefault();
        clearAll();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [appendDigit, backspace, clearAll]);

  return (
    <div className="min-h-screen bg-[var(--background)] text-[var(--foreground)] flex items-center justify-center p-4 pt-[calc(1rem+var(--pwa-top-inset))] pb-[calc(1rem+env(safe-area-inset-bottom))] select-none">
      <div className="w-full max-w-[360px] rounded-2xl border border-[var(--border)] bg-[var(--card)] p-6 shadow-2xl space-y-6">
        <div className="flex flex-col items-center text-center space-y-2.5">
          <div className="relative flex h-12 w-12 items-center justify-center rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-2">
            <img src="/logo.png" alt="KoshX" className="h-8 w-8 object-contain" />
            <span className="absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full border border-[var(--card)] bg-emerald-500 text-white">
              <Lock className="h-2.5 w-2.5" />
            </span>
          </div>
          <div>
            <h1 className="text-base font-semibold tracking-tight">Unlock KoshX</h1>
            <p className="text-xs text-[var(--muted-foreground)] mt-0.5">
              {user.name} <span className="opacity-70">({user.email})</span>
            </p>
          </div>
        </div>

        <div className="space-y-3">
          <div
            className={cn(
              "flex items-center justify-center gap-3.5 py-2 transition-transform",
              shake && "animate-[shake_0.35s_ease-in-out]",
            )}
            aria-label={`PIN digits entered: ${digits.length} of ${PIN_LENGTH}`}
          >
            {Array.from({ length: PIN_LENGTH }).map((_, idx) => {
              const filled = idx < digits.length;
              return (
                <span
                  key={idx}
                  className={cn(
                    "h-3.5 w-3.5 rounded-full border transition-all duration-150",
                    filled
                      ? "scale-110 border-emerald-500 bg-emerald-500 shadow-[0_0_10px_rgba(16,185,129,0.45)]"
                      : "border-[var(--border)] bg-[var(--background)]",
                  )}
                />
              );
            })}
          </div>

          <div className="min-h-[20px] text-center text-xs">
            {verifying ? (
              <span className="text-emerald-500 font-medium">Verifying PIN...</span>
            ) : err ? (
              <span className="text-rose-400 font-medium">{err}</span>
            ) : (
              <span className="text-[var(--muted-foreground)]">
                Enter your 6-digit PIN (auto-unlocks)
              </span>
            )}
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2.5">
          {KEYPAD_KEYS.map((key) => {
            if (key === "CLR") {
              return (
                <button
                  key={key}
                  type="button"
                  disabled={verifying || digits.length === 0}
                  onClick={clearAll}
                  className="h-13 rounded-xl border border-transparent text-xs font-medium text-[var(--muted-foreground)] hover:bg-[var(--muted)]/60 active:scale-95 disabled:opacity-35 transition-all cursor-pointer"
                >
                  Clear
                </button>
              );
            }
            if (key === "DEL") {
              return (
                <button
                  key={key}
                  type="button"
                  disabled={verifying || digits.length === 0}
                  onClick={backspace}
                  aria-label="Backspace"
                  className="h-13 rounded-xl border border-transparent flex items-center justify-center text-[var(--muted-foreground)] hover:bg-[var(--muted)]/60 active:scale-95 disabled:opacity-35 transition-all cursor-pointer"
                >
                  <Delete className="h-5 w-5" />
                </button>
              );
            }
            return (
              <button
                key={key}
                type="button"
                disabled={verifying}
                onClick={() => appendDigit(key)}
                className="h-13 rounded-xl border border-[var(--border)] bg-[var(--background)]/70 text-lg font-semibold font-mono-num hover:bg-[var(--muted)] active:scale-95 active:bg-emerald-500/15 active:border-emerald-500/50 disabled:opacity-50 transition-all cursor-pointer"
              >
                {key}
              </button>
            );
          })}
        </div>

        <div className="pt-1 flex justify-center">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onSignOut}
            className="text-xs text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign Out
          </Button>
        </div>
      </div>
    </div>
  );
}
