"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Car, Compass, CreditCard, EyeOff, Search, Sun, X } from "lucide-react";
import { useAuth } from "@/components/auth-context";
import { useAppTheme } from "@/components/theme-provider";
import { fetchCreditCardsSummary, fetchVehicles } from "@/lib/api";

interface QuickTarget {
  id: string;
  label: string;
  sublabel?: string;
  href: string;
  kind: "page" | "card" | "vehicle" | "action";
  adminOnly?: boolean;
  action?: () => void;
}

const STATIC_PAGES: QuickTarget[] = [
  { id: "p-dash", label: "Dashboard", sublabel: "Net Worth & Action Center", href: "/", kind: "page" },
  { id: "p-alerts", label: "Alerts Center", sublabel: "Insurance, Vehicle PUC/Service, Tax & SGB", href: "/alerts", kind: "page" },
  { id: "p-mf", label: "Mutual Funds", sublabel: "Holdings & XIRR", href: "/mutual-funds", kind: "page" },
  { id: "p-gold", label: "Gold", sublabel: "SGB, ETF & Physical Gold", href: "/gold", kind: "page" },
  { id: "p-nps", label: "NPS", sublabel: "National Pension System", href: "/nps", kind: "page" },
  { id: "p-fd", label: "Fixed Deposits & PPF", sublabel: "FD, RD, PPF & EPF", href: "/fixed-deposits", kind: "page" },
  { id: "p-bank", label: "Bank Accounts", sublabel: "Liquid & Savings", href: "/bank-accounts", kind: "page" },
  { id: "p-loans", label: "Loans", sublabel: "EMI & Prepayments", href: "/loans", kind: "page" },
  { id: "p-mfr", label: "MF Research", sublabel: "Screener, Quant & Comparator", href: "/mutual-funds/explore", kind: "page" },
  { id: "p-calc", label: "Calculators", sublabel: "SIP, SWP, Loan, Buy vs Rent", href: "/calculators", kind: "page" },
  { id: "p-goals", label: "Goals", sublabel: "Goal Allocation", href: "/goals", kind: "page" },
  { id: "p-nom", label: "Nominee Matrix", sublabel: "Coverage Audit", href: "/nominees", kind: "page" },
  { id: "p-cc", label: "Cards", sublabel: "Credit Cards & Reward Tracker", href: "/credit-cards", kind: "page" },
  { id: "p-veh", label: "Garage", sublabel: "Vehicles, Fuel & Maintenance", href: "/vehicles", kind: "page" },
  { id: "p-ins", label: "Insurance", sublabel: "Health, Term Life & Motor Policies", href: "/insurance", kind: "page" },
  { id: "p-ltcg", label: "LTCG Harvesting", sublabel: "Tax-Loss / Gain Harvesting", href: "/mutual-funds/harvesting", kind: "page" },
  { id: "p-tax", label: "Tax Center", sublabel: "Old vs New Regime", href: "/tax", kind: "page" },
  { id: "p-rec", label: "Recurring Incomes", sublabel: "Rent, Pension & Salary", href: "/tax/recurring-incomes", kind: "page" },
  { id: "p-fy", label: "FY-Wise Wealth", sublabel: "March 31 Snapshots & Benchmarks", href: "/fy-snapshots", kind: "page" },
  { id: "p-set", label: "Settings", sublabel: "Holders, Allocation, Security & Personal Data", href: "/settings", kind: "page" },
  { id: "p-mng", label: "Manage", sublabel: "Admin: Users, Backups & Sync Logs", href: "/manage", kind: "page", adminOnly: true },
  { id: "p-mng-u", label: "Manage → Users & Access", sublabel: "Create Users, Impersonate & Audit Log", href: "/manage?tab=users", kind: "page", adminOnly: true },
  { id: "p-mng-b", label: "Manage → Backups & Storage", sublabel: "SQLite/JSON Backups & Schedule", href: "/manage?tab=backups", kind: "page", adminOnly: true },
  { id: "p-mng-h", label: "Manage → HTTPS / TLS", sublabel: "Local Root CA, SAN URLs & HTTPS-Only", href: "/manage?tab=https", kind: "page", adminOnly: true },
  { id: "p-mng-s", label: "Manage → Sync & System", sublabel: "Price Sync Engine Logs & Trigger", href: "/manage?tab=system", kind: "page", adminOnly: true },
];

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const { user } = useAuth();
  const { togglePrivacyMode, toggleTheme } = useAppTheme();
  const [query, setQuery] = React.useState("");
  const [selectedIdx, setSelectedIdx] = React.useState(0);
  const [dynamicTargets, setDynamicTargets] = React.useState<QuickTarget[]>([]);

  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  React.useEffect(() => {
    if (!open) return;
    setQuery("");
    setSelectedIdx(0);
    let cancelled = false;
    Promise.allSettled([
      fetchCreditCardsSummary({ status: "ALL" }),
      fetchVehicles(true),
    ]).then(([ccRes, vehRes]) => {
      if (cancelled) return;
      const items: QuickTarget[] = [];
      if (ccRes.status === "fulfilled") {
        for (const c of ccRes.value.cards) {
          items.push({
            id: `cc-${c.id}`,
            label: `${c.name} (•••• ${c.last_4_digits})`,
            sublabel: `${c.issuer_bank} • ${c.status}`,
            href: `/credit-cards/${c.id}`,
            kind: "card",
          });
        }
      }
      if (vehRes.status === "fulfilled") {
        for (const v of vehRes.value.vehicles) {
          items.push({
            id: `veh-${v.id}`,
            label: `${v.name} (${v.registration_no})`,
            sublabel: `${v.make} ${v.model}`,
            href: `/vehicles/${v.id}`,
            kind: "vehicle",
          });
        }
      }
      setDynamicTargets(items);
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const results = React.useMemo(() => {
    const quickActions: QuickTarget[] = [
      {
        id: "act-privacy",
        label: "Toggle Privacy Blur",
        sublabel: "Blur or reveal ₹ amounts, weights & units",
        href: "#",
        kind: "action",
        action: togglePrivacyMode,
      },
      {
        id: "act-theme",
        label: "Toggle Dark / Light Theme",
        sublabel: "Switch appearance mode",
        href: "#",
        kind: "action",
        action: toggleTheme,
      },
    ];
    const q = query.trim().toLowerCase();
    const visiblePages = STATIC_PAGES.filter((p) => !p.adminOnly || user?.role === "ADMIN");
    const all = [...visiblePages, ...quickActions, ...dynamicTargets];
    if (!q) return all.slice(0, 12);
    return all
      .filter(
        (t) =>
          t.label.toLowerCase().includes(q) ||
          (t.sublabel ?? "").toLowerCase().includes(q),
      )
      .slice(0, 14);
  }, [query, dynamicTargets, togglePrivacyMode, toggleTheme, user?.role]);

  if (!open) return null;

  const activateTarget = (target: QuickTarget) => {
    onClose();
    if (target.action) {
      target.action();
    } else {
      router.push(target.href);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 p-3 pt-[calc(1rem+var(--pwa-top-inset))] sm:p-4 sm:pt-[12vh]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Quick command palette"
        className="w-full max-w-lg rounded-xl border border-[var(--border)] bg-[var(--card)] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-[var(--border)] px-3 py-2.5">
          <Search className="h-4 w-4 text-[var(--muted-foreground)] shrink-0" />
          <input
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") onClose();
              else if (e.key === "ArrowDown" && results.length > 0) {
                e.preventDefault();
                setSelectedIdx((i) => (i + 1) % results.length);
              } else if (e.key === "ArrowUp" && results.length > 0) {
                e.preventDefault();
                setSelectedIdx((i) => (i - 1 + results.length) % results.length);
              } else if (e.key === "Enter" && results.length > 0) {
                const target = results[selectedIdx] ?? results[0];
                if (target) activateTarget(target);
              }
            }}
            placeholder="Jump to page, Credit Card, or Vehicle..."
            className="flex-1 bg-transparent text-xs outline-none placeholder:text-[var(--muted-foreground)]"
          />
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)] cursor-pointer"
            aria-label="Close command palette"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="max-h-[55dvh] sm:max-h-80 overflow-y-auto divide-y divide-[var(--border)]/50">
          {results.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              onMouseEnter={() => setSelectedIdx(idx)}
              onClick={() => activateTarget(item)}
              className={`w-full flex items-center justify-between gap-2 px-3.5 py-2 text-left text-xs transition-colors ${
                idx === selectedIdx ? "bg-[var(--muted)]/80" : "hover:bg-[var(--muted)]/50"
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                {item.kind === "card" ? (
                  <CreditCard className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                ) : item.kind === "vehicle" ? (
                  <Car className="h-3.5 w-3.5 text-sky-500 shrink-0" />
                ) : item.id === "act-privacy" ? (
                  <EyeOff className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                ) : item.id === "act-theme" ? (
                  <Sun className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                ) : (
                  <Compass className="h-3.5 w-3.5 text-[var(--muted-foreground)] shrink-0" />
                )}
                <div className="min-w-0">
                  <div className="font-medium truncate">{item.label}</div>
                  {item.sublabel && (
                    <div className="text-[10px] text-[var(--muted-foreground)] truncate">{item.sublabel}</div>
                  )}
                </div>
              </div>
              <span className="text-[10px] font-mono-num text-[var(--muted-foreground)] shrink-0">
                {item.href}
              </span>
            </button>
          ))}
          {query.trim().length > 1 && (
            <button
              type="button"
              onClick={() => {
                onClose();
                router.push(`/mutual-funds/explore?q=${encodeURIComponent(query.trim())}`);
              }}
              className="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs text-emerald-500 hover:bg-emerald-500/10"
            >
              <span>Search &ldquo;{query.trim()}&rdquo; in MF Research Screener &rarr;</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
