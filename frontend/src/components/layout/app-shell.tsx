"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Bell,
  Briefcase,
  Calculator,
  CalendarClock,
  Car,
  Coins,
  Compass,
  CreditCard,
  Database,
  Eye,
  EyeOff,
  Landmark,
  LayoutDashboard,
  LayoutGrid,
  Lock,
  LogOut,
  Moon,
  ReceiptIndianRupee,
  RefreshCw,
  Scissors,
  Search,
  Settings,
  ShieldCheck,
  Sun,
  Target,
  TrendingUp,
  UserCheck,
  Users,
  Wallet,
  WifiOff,
  X,
} from "lucide-react";
import { useAuth } from "@/components/auth-context";
import { useGlobalFilters } from "@/components/filter-context";
import { useAppTheme } from "@/components/theme-provider";
import { CommandPalette } from "@/components/layout/command-palette";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  checkConnectivityNow,
  fetchActionCenter,
  fetchConnectivityStatus,
  prefetchCommonRoutes,
  seedDemoData,
  triggerSyncAll,
  type ConnectivityStatus,
  type JobStatusResponse,
} from "@/lib/api";
import { getIndianFY } from "@/lib/format";
import { cn } from "@/lib/utils";

interface NavItem {
  href: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  adminOnly?: boolean;
}

interface NavGroup {
  section?: string;
  items: NavItem[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    items: [
      { href: "/", label: "Dashboard", icon: LayoutDashboard },
      { href: "/alerts", label: "Alerts", icon: Bell },
    ],
  },
  {
    section: "Holdings",
    items: [
      { href: "/mutual-funds", label: "Mutual Funds", icon: TrendingUp },
      { href: "/gold", label: "Gold", icon: Coins },
      { href: "/nps", label: "NPS", icon: Briefcase },
      { href: "/fixed-deposits", label: "Fixed Deposits & PPF", icon: Landmark },
      { href: "/bank-accounts", label: "Bank Accounts", icon: Wallet },
    ],
  },
  {
    section: "Liabilities",
    items: [{ href: "/loans", label: "Loans", icon: CreditCard }],
  },
  {
    section: "Other",
    items: [
      { href: "/mutual-funds/explore", label: "MF Research", icon: Compass },
      { href: "/calculators", label: "Calculators", icon: Calculator },
      { href: "/goals", label: "Goals", icon: Target },
      { href: "/nominees", label: "Nominee Matrix", icon: UserCheck },
      { href: "/credit-cards", label: "Cards", icon: CreditCard },
      { href: "/vehicles", label: "Garage", icon: Car },
      { href: "/insurance", label: "Insurance", icon: ShieldCheck },
    ],
  },
  {
    section: "Tax",
    items: [
      { href: "/mutual-funds/harvesting", label: "LTCG Harvesting", icon: Scissors },
      { href: "/tax", label: "Tax Center", icon: ReceiptIndianRupee },
      { href: "/tax/recurring-incomes", label: "Recurring Incomes", icon: CalendarClock },
      { href: "/fy-snapshots", label: "FY-Wise Wealth", icon: CalendarClock },
    ],
  },
  {
    section: "Account",
    items: [
      { href: "/users", label: "Users", icon: Users, adminOnly: true },
      { href: "/settings", label: "Settings", icon: Settings },
    ],
  },
];

const MOBILE_PRIMARY_TABS: NavItem[] = [
  { href: "/", label: "Dashboard", icon: LayoutDashboard },
  { href: "/mutual-funds", label: "MF", icon: TrendingUp },
  { href: "/alerts", label: "Alerts", icon: Bell },
  { href: "/tax", label: "Tax", icon: ReceiptIndianRupee },
];

function isNavHrefActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  if (href === "/mutual-funds") {
    return (
      pathname === "/mutual-funds" ||
      (pathname.startsWith("/mutual-funds/") &&
        !pathname.startsWith("/mutual-funds/harvesting") &&
        !pathname.startsWith("/mutual-funds/explore"))
    );
  }
  return pathname.startsWith(href);
}

export function AppShell({
  children,
  onDataMutated,
}: {
  children: React.ReactNode;
  onDataMutated?: () => void;
}) {
  const pathname = usePathname();
  const { authLoading, authenticated, user, impersonating, impersonator, pinLocked, unlockPin, lockNow, signOut, exitImpersonation } = useAuth();
  const { theme, toggleTheme, privacyMode, togglePrivacyMode } = useAppTheme();
  const { holders, selectedHolderId, setSelectedHolderId, liquidOnly, setLiquidOnly, refreshHolders } =
    useGlobalFilters();
  const [syncing, setSyncing] = React.useState(false);
  const [syncProgress, setSyncProgress] = React.useState<JobStatusResponse | null>(null);
  const [seeding, setSeeding] = React.useState(false);
  const [moreOpen, setMoreOpen] = React.useState(false);
  const [cmdOpen, setCmdOpen] = React.useState(false);
  const [isOffline, setIsOffline] = React.useState(false);
  const [serverUnreachable, setServerUnreachable] = React.useState(false);
  const [connectivity, setConnectivity] = React.useState<ConnectivityStatus | null>(null);
  const [checkingWan, setCheckingWan] = React.useState(false);
  const [lanBannerDismissed, setLanBannerDismissed] = React.useState(false);
  const [urgentAlertCount, setUrgentAlertCount] = React.useState(0);
  const [totalAlertCount, setTotalAlertCount] = React.useState(0);
  const [pinInput, setPinInput] = React.useState("");
  const [pinErr, setPinErr] = React.useState<string | null>(null);
  const [pinUnlocking, setPinUnlocking] = React.useState(false);

  React.useEffect(() => {
    setMoreOpen(false);
  }, [pathname]);

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    setIsOffline(!window.navigator.onLine);
    const onOffline = () => setIsOffline(true);
    const onOnline = () => setIsOffline(false);
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }, []);

  React.useEffect(() => {
    if (!authenticated || pinLocked) return;
    prefetchCommonRoutes();
    let cancelled = false;
    const poll = async () => {
      if (typeof document !== "undefined" && document.hidden) return;
      let connFailed = false;
      try {
        const [conn, ac] = await Promise.all([
          fetchConnectivityStatus().catch(() => {
            connFailed = true;
            return null;
          }),
          fetchActionCenter().catch(() => null),
        ]);
        if (cancelled) return;
        if (conn) {
          setServerUnreachable(false);
          setConnectivity(conn);
          if (conn.wan_online) setLanBannerDismissed(false);
        } else if (connFailed) {
          setServerUnreachable(true);
        }
        if (ac) {
          const urgent = ac.urgent_count ?? ac.count ?? 0;
          setUrgentAlertCount(urgent);
          setTotalAlertCount(ac.count ?? 0);
          if (typeof navigator !== "undefined" && "setAppBadge" in navigator) {
            const nav = navigator as Navigator & {
              setAppBadge?: (n: number) => Promise<void>;
              clearAppBadge?: () => Promise<void>;
            };
            if (urgent > 0) {
              void nav.setAppBadge?.(urgent).catch(() => {});
            } else {
              void nav.clearAppBadge?.().catch(() => {});
            }
          }
        }
      } catch {
        // ignore polling errors
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 60_000);
    const onVis = () => {
      if (!document.hidden) void poll();
    };
    const onAlertsDirty = () => {
      void fetchActionCenter()
        .then((ac) => {
          if (cancelled || !ac) return;
          const urgent = ac.urgent_count ?? ac.count ?? 0;
          setUrgentAlertCount(urgent);
          setTotalAlertCount(ac.count ?? 0);
        })
        .catch(() => {});
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("koshx:alerts-dirty", onAlertsDirty);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("koshx:alerts-dirty", onAlertsDirty);
    };
  }, [authenticated, pinLocked]);

  React.useEffect(() => {
    if (!authenticated || pinLocked) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [authenticated, pinLocked]);

  React.useEffect(() => {
    if (!moreOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMoreOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [moreOpen]);

  const isPrimaryTabActive = React.useMemo(
    () => MOBILE_PRIMARY_TABS.some((t) => isNavHrefActive(pathname, t.href)),
    [pathname],
  );

  const navGroups = React.useMemo(
    () =>
      NAV_GROUPS.map((g) => ({
        ...g,
        items: g.items.filter((item) => !item.adminOnly || user?.role === "ADMIN"),
      })).filter((g) => g.items.length > 0),
    [user?.role],
  );

  if (authLoading || !authenticated) {
    return (
      <div className="min-h-screen bg-[var(--background)] text-[var(--foreground)] flex items-center justify-center p-4 pt-[calc(1rem+var(--pwa-top-inset))] pb-[calc(1rem+env(safe-area-inset-bottom))]">
        <div className="flex items-center gap-2 text-xs text-[var(--muted-foreground)]">
          <ShieldCheck className="h-4 w-4 text-emerald-500 animate-pulse" />
          Checking authentication...
        </div>
      </div>
    );
  }

  if (user?.pin_enabled && !impersonating && pinLocked) {
    return (
      <div className="min-h-screen bg-[var(--background)] text-[var(--foreground)] flex items-center justify-center p-4 pt-[calc(1rem+var(--pwa-top-inset))] pb-[calc(1rem+env(safe-area-inset-bottom))]">
        <div className="w-full max-w-sm rounded-xl border border-[var(--border)] bg-[var(--card)] p-6 shadow-xl space-y-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-500">
              <Lock className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h1 className="text-base font-semibold">KoshX PIN Locked</h1>
              <p className="text-xs text-[var(--muted-foreground)] truncate">
                {user.name} ({user.email})
              </p>
            </div>
          </div>
          <p className="text-xs text-[var(--muted-foreground)]">
            Enter your personal 4–8 digit PIN to unlock this device for the next 30 minutes.
          </p>
          {pinErr && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-400">
              {pinErr}
            </div>
          )}
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setPinErr(null);
              setPinUnlocking(true);
              try {
                await unlockPin(pinInput);
                setPinInput("");
              } catch (err) {
                setPinErr(err instanceof Error ? err.message : "Invalid PIN");
              } finally {
                setPinUnlocking(false);
              }
            }}
            className="space-y-3"
          >
            <input
              type="password"
              inputMode="numeric"
              autoFocus
              required
              minLength={4}
              maxLength={8}
              value={pinInput}
              onChange={(e) => setPinInput(e.target.value.replace(/\D+/g, ""))}
              placeholder="Enter 4–8 digit PIN"
              className="h-10 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-center text-base font-mono-num tracking-[0.35em] outline-none focus:border-emerald-500"
            />
            <div className="flex items-center gap-2">
              <Button type="submit" size="sm" className="flex-1" disabled={pinUnlocking || pinInput.length < 4}>
                {pinUnlocking ? "Verifying..." : "Unlock (30 min)"}
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={signOut}>
                Sign Out
              </Button>
            </div>
          </form>
        </div>
      </div>
    );
  }

  const handleSync = async () => {
    setSyncing(true);
    setSyncProgress(null);
    try {
      await triggerSyncAll((job) => setSyncProgress(job));
      onDataMutated?.();
    } catch {
      // keep shell responsive on cooldown (429) or transient network errors
    } finally {
      setSyncing(false);
      setSyncProgress(null);
    }
  };

  const handleSeed = async () => {
    setSeeding(true);
    try {
      await seedDemoData();
      await refreshHolders();
      onDataMutated?.();
    } catch {
      // keep shell responsive if demo seed fails
    } finally {
      setSeeding(false);
    }
  };

  return (
    <div className="min-h-screen bg-[var(--background)] text-[var(--foreground)] flex flex-col md:flex-row">
      <div
        className="fixed top-0 inset-x-0 z-30 h-[var(--pwa-top-inset)] bg-[var(--card)] md:hidden pointer-events-none"
        aria-hidden="true"
      />
      <aside className="w-full md:w-60 shrink-0 border-b md:border-b-0 md:border-r border-[var(--border)] bg-[var(--card)] flex flex-col pt-[var(--pwa-top-inset)] md:pt-0">
        <div className="flex items-center justify-between px-4 py-3.5 border-b border-[var(--border)]">
          <Link href="/" className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-1">
              <img src="/logo.png" alt="KoshX" className="h-6 w-6 object-contain" />
            </div>
            <div>
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-semibold tracking-tight">KoshX</span>
                <Badge variant="emerald">{getIndianFY()}</Badge>
              </div>
              <p className="text-[10px] text-[var(--muted-foreground)]">Family Wealth OS</p>
            </div>
          </Link>
        </div>

        <nav className="hidden md:flex md:flex-col gap-1 p-2.5 flex-1">
          {navGroups.map((group, gi) => (
            <div key={group.section ?? `group-${gi}`} className="flex md:flex-col gap-1 shrink-0">
              {group.section && (
                <div className="px-3 pt-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]/75">
                  {group.section}
                </div>
              )}
              {group.items.map((item) => {
                const Icon = item.icon;
                const active = isNavHrefActive(pathname, item.href);

                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={cn(
                      "flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs font-medium whitespace-nowrap transition-colors select-none",
                      active
                        ? "bg-emerald-500/15 text-emerald-500"
                        : "text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)]",
                    )}
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon className="h-4 w-4 shrink-0" />
                      {item.label}
                    </span>
                    {item.href === "/alerts" && totalAlertCount > 0 && (
                      <span
                        className={cn(
                          "rounded-full px-1.5 py-0.5 text-[10px] font-mono-num font-semibold",
                          urgentAlertCount > 0
                            ? "bg-rose-500/20 text-rose-400"
                            : "bg-amber-500/20 text-amber-400",
                        )}
                      >
                        {totalAlertCount}
                      </span>
                    )}
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>

        {user && (
          <div className="hidden md:flex flex-col gap-2 border-t border-[var(--border)] p-3 text-xs">
            <div className="flex items-center justify-between gap-2 min-w-0">
              <div className="min-w-0">
                <p className="font-medium truncate">{user.name}</p>
                <p className="text-[11px] text-[var(--muted-foreground)] truncate font-mono-num">{user.email}</p>
              </div>
              <Badge variant={user.role === "ADMIN" ? "amber" : "outline"}>{user.role}</Badge>
            </div>
            <div className="flex items-center gap-1.5">
              {user.pin_enabled && !impersonating && (
                <Button type="button" size="sm" variant="outline" className="flex-1 justify-start" onClick={lockNow}>
                  <Lock className="h-3.5 w-3.5" />
                  Lock
                </Button>
              )}
              <Button type="button" size="sm" variant="outline" className="flex-1 justify-start" onClick={signOut}>
                <LogOut className="h-3.5 w-3.5" />
                Sign Out
              </Button>
            </div>
          </div>
        )}
      </aside>

      <div className="flex-1 min-w-0 flex flex-col">
        {impersonating && (
          <div className="bg-amber-500/15 border-b border-amber-500/40 px-4 py-2 sm:px-6 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-amber-300 font-medium">
              Impersonating <span className="font-semibold text-white">{user?.name}</span> ({user?.email})
            </span>
            <Button size="sm" variant="outline" onClick={exitImpersonation} className="h-7 text-xs">
              Return to Admin ({impersonator?.email})
            </Button>
          </div>
        )}
        <header className="sticky top-[var(--pwa-top-inset)] md:top-0 z-20 border-b border-[var(--border)] bg-[var(--card)]">
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 sm:px-6">
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Filter by PAN Holder"
                value={selectedHolderId ?? ""}
                onChange={(e) => setSelectedHolderId(e.target.value ? Number(e.target.value) : null)}
                className="h-8 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs outline-none focus:border-emerald-500"
              >
                <option value="">Consolidated Family ({holders.length} PAN)</option>
                {holders.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name} ({h.pan})
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={() => setLiquidOnly(!liquidOnly)}
                className={cn(
                  "h-8 rounded-lg border px-2.5 text-xs font-medium transition-colors cursor-pointer",
                  liquidOnly
                    ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-500"
                    : "border-[var(--border)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
                )}
              >
                {liquidOnly ? "Liquid Net Worth" : "Total Net Worth"}
              </button>
            </div>

            <div className="flex items-center gap-2">
              <Link
                href="/alerts"
                className="relative inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border)] text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)] transition-colors select-none"
                title="Alerts Center"
                aria-label="Alerts Center"
              >
                <Bell className="h-3.5 w-3.5" />
                {totalAlertCount > 0 && (
                  <span
                    className={cn(
                      "absolute -top-1 -right-1 flex h-4 min-w-[16px] items-center justify-center rounded-full px-1 text-[9px] font-mono-num font-bold text-white",
                      urgentAlertCount > 0 ? "bg-rose-500" : "bg-amber-500",
                    )}
                  >
                    {totalAlertCount > 99 ? "99+" : totalAlertCount}
                  </span>
                )}
              </Link>
              <Button variant="outline" size="sm" onClick={() => setCmdOpen(true)} title="Quick Jump (⌘K)">
                <Search className="h-3.5 w-3.5" />
                <span className="hidden lg:inline text-[var(--muted-foreground)]">Quick Jump</span>
                <kbd className="hidden xl:inline rounded border border-[var(--border)] px-1 text-[10px] font-mono-num text-[var(--muted-foreground)]">⌘K</kbd>
              </Button>
              {holders.length === 0 && (
                <Button variant="secondary" size="sm" onClick={handleSeed} disabled={seeding}>
                  <Database className="h-3.5 w-3.5" />
                  {seeding ? "Seeding..." : "Seed Demo Family"}
                </Button>
              )}
              <Button variant="outline" size="sm" onClick={handleSync} disabled={syncing}>
                <RefreshCw className={cn("h-3.5 w-3.5", syncing && "animate-spin")} />
                <span className="hidden sm:inline">
                  {syncing ? `Syncing (${syncProgress?.percent ?? 0}%)...` : "Sync Prices"}
                </span>
              </Button>
              <Button variant="outline" size="sm" onClick={togglePrivacyMode}>
                {privacyMode ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                <span className="hidden sm:inline">{privacyMode ? "Show ₹" : "Blur ₹"}</span>
              </Button>
              <Button variant="outline" size="icon" onClick={toggleTheme} aria-label="Toggle theme">
                {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </Button>
              {user?.pin_enabled && !impersonating && (
                <Button variant="outline" size="icon" onClick={lockNow} className="md:hidden" aria-label="Lock app">
                  <Lock className="h-4 w-4" />
                </Button>
              )}
              <Button variant="outline" size="icon" onClick={signOut} className="md:hidden" aria-label="Sign out">
                <LogOut className="h-4 w-4" />
              </Button>
            </div>
          </div>
          {(isOffline || serverUnreachable) && (
            <div className="border-t border-rose-500/40 bg-rose-500/10 px-4 py-1.5 text-center text-[11px] font-medium text-rose-400">
              Offline · Server Unreachable — cached pages remain viewable, but live sync and edits require a connection.
            </div>
          )}
          {!isOffline && !serverUnreachable && connectivity && !connectivity.wan_online && !lanBannerDismissed && (
            <div className="border-t border-amber-500/40 bg-amber-500/10 px-4 py-1.5 sm:px-6 flex flex-wrap items-center justify-between gap-2 text-[11px] text-amber-300">
              <span className="flex items-center gap-2">
                <WifiOff className="h-3.5 w-3.5 shrink-0" />
                <span>
                  <strong>LAN Only · Internet Offline</strong> — local portfolio, cards, garage, insurance &amp; backups work normally
                  {connectivity.last_successful_sync_at ? ` · Last price sync: ${connectivity.last_successful_sync_at.slice(0, 10)}` : ""}
                </span>
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={checkingWan}
                  onClick={async () => {
                    setCheckingWan(true);
                    try {
                      const next = await checkConnectivityNow();
                      setConnectivity(next);
                      if (next.wan_online) setLanBannerDismissed(false);
                    } finally {
                      setCheckingWan(false);
                    }
                  }}
                  className="rounded border border-amber-400/40 px-2 py-0.5 text-[10px] font-semibold hover:bg-amber-500/20"
                >
                  {checkingWan ? "Checking..." : "Check Internet"}
                </button>
                <button
                  type="button"
                  onClick={() => setLanBannerDismissed(true)}
                  className="rounded p-0.5 hover:bg-amber-500/20"
                  aria-label="Dismiss"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
          {syncing && syncProgress && (
            <div className="border-t border-[var(--border)] px-4 py-1.5 sm:px-6 bg-[var(--background)]/70">
              <div className="flex items-center justify-between text-[11px] mb-1">
                <span className="text-[var(--muted-foreground)] truncate pr-4">
                  <span className="font-semibold text-emerald-500 mr-1.5">{syncProgress.stage}</span>
                  {syncProgress.message}
                </span>
                <span className="font-mono-num shrink-0 font-semibold">{syncProgress.percent}%</span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--muted)]">
                <div
                  className="h-full bg-emerald-500 transition-all duration-300"
                  style={{ width: `${Math.max(4, syncProgress.percent)}%` }}
                />
              </div>
            </div>
          )}
        </header>

        <main className="flex-1 p-4 pb-[calc(5rem+env(safe-area-inset-bottom))] md:pb-6 sm:p-6 space-y-6 max-w-[1440px] 2xl:max-w-[1840px] w-full mx-auto">{children}</main>
      </div>

      {/* Mobile Fixed Bottom Tab Bar & "More" Drawer */}
      <nav
        aria-label="Mobile navigation"
        className="fixed bottom-0 inset-x-0 z-30 border-t border-[var(--border)] bg-[var(--card)] pb-[env(safe-area-inset-bottom)] md:hidden"
      >
        <div className="grid grid-cols-5 h-14">
          {MOBILE_PRIMARY_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = !moreOpen && isNavHrefActive(pathname, tab.href);
            return (
              <Link
                key={tab.href}
                href={tab.href}
                onClick={() => setMoreOpen(false)}
                className={cn(
                  "relative flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors select-none active:scale-[0.97]",
                  active ? "text-emerald-500" : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
                )}
              >
                <span className="relative">
                  <Icon className="h-5 w-5" />
                  {tab.href === "/alerts" && totalAlertCount > 0 && (
                    <span
                      className={cn(
                        "absolute -top-1 -right-2 flex h-3.5 min-w-[14px] items-center justify-center rounded-full px-1 text-[8px] font-mono-num font-bold text-white",
                        urgentAlertCount > 0 ? "bg-rose-500" : "bg-amber-500",
                      )}
                    >
                      {totalAlertCount > 99 ? "99+" : totalAlertCount}
                    </span>
                  )}
                </span>
                <span>{tab.label}</span>
              </Link>
            );
          })}
          <button
            type="button"
            onClick={() => setMoreOpen((prev) => !prev)}
            aria-expanded={moreOpen}
            aria-label="More navigation options"
            className={cn(
              "flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors cursor-pointer select-none active:scale-[0.97]",
              moreOpen || !isPrimaryTabActive
                ? "text-emerald-500"
                : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
            )}
          >
            <LayoutGrid className="h-5 w-5" />
            <span>More</span>
          </button>
        </div>
      </nav>

      <CommandPalette open={cmdOpen} onClose={() => setCmdOpen(false)} />
      {moreOpen && (
        <div className="fixed inset-0 z-40 md:hidden" role="dialog" aria-modal="true" aria-label="More sections">
          <button
            type="button"
            aria-label="Close navigation menu"
            onClick={() => setMoreOpen(false)}
            className="absolute inset-0 bg-black/60"
          />
          <div className="absolute inset-x-0 bottom-0 max-h-[82dvh] rounded-t-2xl border-t border-[var(--border)] bg-[var(--card)] flex flex-col shadow-2xl pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
            <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border)]">
              <div className="min-w-0">
                <p className="text-sm font-semibold">All Sections</p>
                {user && (
                  <p className="text-[11px] text-[var(--muted-foreground)] truncate">
                    {user.name} &bull; {user.role}
                  </p>
                )}
              </div>
              <Button type="button" size="icon" variant="ghost" onClick={() => setMoreOpen(false)} aria-label="Close menu">
                <X className="h-4 w-4" />
              </Button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              {navGroups
                .filter((g) => g.section)
                .map((group) => (
                  <div key={group.section} className="space-y-1.5">
                    <div className="px-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]/80">
                      {group.section}
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {group.items.map((item) => {
                        const Icon = item.icon;
                        const active = isNavHrefActive(pathname, item.href);
                        return (
                          <Link
                            key={item.href}
                            href={item.href}
                            onClick={() => setMoreOpen(false)}
                            className={cn(
                              "flex items-center gap-2 rounded-lg border px-3 py-2.5 text-xs font-medium transition-colors",
                              active
                                ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-500"
                                : "border-[var(--border)] bg-[var(--background)]/50 text-[var(--foreground)] hover:bg-[var(--muted)]",
                            )}
                          >
                            <Icon className="h-4 w-4 shrink-0" />
                            <span className="truncate">{item.label}</span>
                          </Link>
                        );
                      })}
                    </div>
                  </div>
                ))}
            </div>

            {user && (
              <div className="flex items-center gap-2 border-t border-[var(--border)] px-4 pt-3">
                {user.pin_enabled && !impersonating && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="flex-1"
                    onClick={() => {
                      setMoreOpen(false);
                      lockNow();
                    }}
                  >
                    <Lock className="h-3.5 w-3.5" />
                    Lock App
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="flex-1"
                  onClick={() => {
                    setMoreOpen(false);
                    signOut();
                  }}
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Sign Out
                </Button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
