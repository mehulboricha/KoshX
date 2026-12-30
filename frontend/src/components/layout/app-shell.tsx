"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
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
  PanelLeftClose,
  PanelLeftOpen,
  ReceiptIndianRupee,
  RefreshCw,
  Scissors,
  Search,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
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
import { PinLockScreen } from "@/components/layout/pin-lock-screen";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ToastHost, showToast } from "@/components/ui/toast";
import {
  apiFetch,
  checkConnectivityNow,
  clearApiClientCache,
  fetchActionCenter,
  fetchConnectivityStatus,
  prefetchCommonRoutes,
  seedDemoData,
  triggerSyncAll,
  type ConnectivityStatus,
  type JobStatusResponse,
} from "@/lib/api";
import { getIndianFY } from "@/lib/format";
import { useUserPreferences } from "@/lib/user-prefs";
import { cn } from "@/lib/utils";

interface NavItem {
  href: string;
  label: string;
  shortLabel?: string;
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
      { href: "/insurance", label: "Insurance", icon: ShieldCheck },
    ],
  },
  {
    section: "Lifestyle",
    items: [
      { href: "/credit-cards", label: "Cards", icon: CreditCard },
      { href: "/vehicles", label: "Garage", icon: Car },
    ],
  },
  {
    section: "Tax",
    items: [
      { href: "/mutual-funds/harvesting", label: "LTCG Harvesting", icon: Scissors },
      { href: "/tax", label: "Tax Center", icon: ReceiptIndianRupee },
      { href: "/fy-snapshots", label: "FY-Wise Wealth", icon: CalendarClock },
    ],
  },
  {
    section: "Account",
    items: [
      { href: "/settings", label: "Settings", icon: Settings },
      { href: "/manage", label: "Manage", icon: SlidersHorizontal, adminOnly: true },
    ],
  },
];

const MOBILE_SHORT_LABELS: Record<string, string> = {
  "/": "Dashboard",
  "/alerts": "Alerts",
  "/mutual-funds": "MF",
  "/gold": "Gold",
  "/nps": "NPS",
  "/fixed-deposits": "FD & PPF",
  "/bank-accounts": "Banks",
  "/loans": "Loans",
  "/mutual-funds/explore": "Research",
  "/calculators": "Calc",
  "/goals": "Goals",
  "/nominees": "Nominees",
  "/credit-cards": "Cards",
  "/vehicles": "Garage",
  "/insurance": "Insurance",
  "/mutual-funds/harvesting": "LTCG",
  "/tax": "Tax",
  "/tax/recurring-incomes": "Incomes",
  "/fy-snapshots": "FY Wealth",
  "/settings": "Settings",
  "/manage": "Manage",
};

const DEFAULT_SLOT2_HREF = "/mutual-funds";
const DEFAULT_SLOT4_HREF = "/tax";

const MOBILE_FIXED_DASHBOARD: NavItem = { href: "/", label: "Dashboard", shortLabel: "Dashboard", icon: LayoutDashboard };
const MOBILE_FIXED_ALERTS: NavItem = { href: "/alerts", label: "Alerts", shortLabel: "Alerts", icon: Bell };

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
  const router = useRouter();
  const { authLoading, authenticated, user, impersonating, impersonator, pinLocked, unlockPin, lockNow, signOut, exitImpersonation } = useAuth();
  const { theme, toggleTheme, privacyMode, togglePrivacyMode, alwaysBlur, setAlwaysBlur } = useAppTheme();
  const { holders, selectedHolderId, setSelectedHolderId, liquidOnly, setLiquidOnly, refreshHolders } =
    useGlobalFilters();
  const { prefs, updatePrefs } = useUserPreferences();
  const [syncing, setSyncing] = React.useState(false);
  const [syncProgress, setSyncProgress] = React.useState<JobStatusResponse | null>(null);
  const [seeding, setSeeding] = React.useState(false);
  const [moreOpen, setMoreOpen] = React.useState(false);
  const [customizingNav, setCustomizingNav] = React.useState(false);
  const [cmdOpen, setCmdOpen] = React.useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = React.useState(false);
  const [isOffline, setIsOffline] = React.useState(false);
  const [serverUnreachable, setServerUnreachable] = React.useState(false);
  const [connectivity, setConnectivity] = React.useState<ConnectivityStatus | null>(null);
  const [checkingWan, setCheckingWan] = React.useState(false);
  const [lanBannerDismissed, setLanBannerDismissed] = React.useState(false);
  const [urgentAlertCount, setUrgentAlertCount] = React.useState(0);
  const [totalAlertCount, setTotalAlertCount] = React.useState(0);
  const [pullDistance, setPullDistance] = React.useState(0);
  const [pullRefreshing, setPullRefreshing] = React.useState(false);
  const pullTouchRef = React.useRef<{ y: number; x: number; active: boolean }>({ y: 0, x: 0, active: false });
  const wasPinLockedRef = React.useRef(pinLocked);

  React.useEffect(() => {
    setMoreOpen(false);
  }, [pathname]);

  React.useEffect(() => {
    if (typeof prefs.always_blur_values === "boolean" && prefs.always_blur_values !== alwaysBlur) {
      setAlwaysBlur(prefs.always_blur_values);
    }
  }, [prefs.always_blur_values, alwaysBlur, setAlwaysBlur]);

  React.useEffect(() => {
    const wasLocked = wasPinLockedRef.current;
    wasPinLockedRef.current = pinLocked;
    if (wasLocked && !pinLocked && typeof prefs.post_unlock_page === "string" && prefs.post_unlock_page) {
      if (pathname !== prefs.post_unlock_page) {
        router.replace(prefs.post_unlock_page);
      }
    }
  }, [pinLocked, prefs.post_unlock_page, pathname, router]);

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
    try {
      setSidebarCollapsed(window.localStorage.getItem("koshx:sidebar_collapsed") === "1");
    } catch {
      // ignore storage errors
    }
  }, []);

  const toggleSidebarCollapsed = React.useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem("koshx:sidebar_collapsed", next ? "1" : "0");
      } catch {
        // ignore storage errors
      }
      return next;
    });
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
    if (!authenticated || pinLocked || isOffline || serverUnreachable) return;
    if (typeof window === "undefined") return;
    let cancelled = false;
    const warmRoutes = () => {
      if (cancelled || document.hidden) return;
      const targets = [
        "/action-center?status=active",
        "/portfolio/mf-holdings?include_exited=true&include_equity=true&timeframe=ALL",
        "/portfolio/gold?timeframe=ALL",
        "/insurance?status=ACTIVE",
        "/credit-cards/summary?include_closed=true",
        "/vehicles",
      ];
      void (async () => {
        for (const path of targets) {
          if (cancelled || document.hidden) break;
          try {
            await apiFetch(path);
          } catch {
            // best-effort idle prefetch
          }
        }
      })();
    };
    const w = window as unknown as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof w.requestIdleCallback === "function") {
      const idleId = w.requestIdleCallback(warmRoutes, { timeout: 3000 });
      return () => {
        cancelled = true;
        w.cancelIdleCallback?.(idleId);
      };
    }
    const timer = window.setTimeout(warmRoutes, 2000);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [authenticated, pinLocked, isOffline, serverUnreachable]);

  React.useEffect(() => {
    if (!moreOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMoreOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [moreOpen]);

  const selectableMobileTabs = React.useMemo(() => {
    const items: NavItem[] = [];
    for (const g of NAV_GROUPS) {
      for (const item of g.items) {
        if (item.adminOnly || item.href === "/" || item.href === "/alerts") continue;
        items.push({ ...item, shortLabel: MOBILE_SHORT_LABELS[item.href] ?? item.label });
      }
    }
    return items;
  }, []);

  const mobilePrimaryTabs = React.useMemo(() => {
    const slot2 =
      selectableMobileTabs.find((t) => t.href === prefs.mobile_nav_slot2) ??
      selectableMobileTabs.find((t) => t.href === DEFAULT_SLOT2_HREF)!;
    const slot4 =
      selectableMobileTabs.find((t) => t.href === prefs.mobile_nav_slot4) ??
      selectableMobileTabs.find((t) => t.href === DEFAULT_SLOT4_HREF)!;
    return [MOBILE_FIXED_DASHBOARD, slot2, MOBILE_FIXED_ALERTS, slot4];
  }, [selectableMobileTabs, prefs.mobile_nav_slot2, prefs.mobile_nav_slot4]);

  const isPrimaryTabActive = React.useMemo(
    () => mobilePrimaryTabs.some((t) => isNavHrefActive(pathname, t.href)),
    [mobilePrimaryTabs, pathname],
  );

  const navGroups = React.useMemo(
    () =>
      NAV_GROUPS.filter((g) => !(prefs.hide_lifestyle_nav && g.section === "Lifestyle"))
        .map((g) => ({
          ...g,
          items: g.items.filter((item) => !item.adminOnly || user?.role === "ADMIN"),
        }))
        .filter((g) => g.items.length > 0),
    [user?.role, prefs.hide_lifestyle_nav],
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
    return <PinLockScreen user={user} onUnlock={unlockPin} onSignOut={signOut} />;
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

  const handlePullTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length !== 1 || moreOpen || cmdOpen || pinLocked || pullRefreshing) return;
    if (typeof window !== "undefined" && window.scrollY > 2) return;
    const t = e.touches[0];
    pullTouchRef.current = { y: t.clientY, x: t.clientX, active: true };
  };

  const handlePullTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    const st = pullTouchRef.current;
    if (!st.active || e.touches.length !== 1) return;
    if (typeof window !== "undefined" && window.scrollY > 2) {
      st.active = false;
      setPullDistance(0);
      return;
    }
    const t = e.touches[0];
    const dy = t.clientY - st.y;
    const dx = t.clientX - st.x;
    if (dy > 14 && dy > Math.abs(dx) * 1.5) {
      setPullDistance(Math.min(88, Math.round((dy - 14) * 0.5)));
    } else if (dy <= 0) {
      setPullDistance(0);
    }
  };

  const handlePullTouchEnd = () => {
    const st = pullTouchRef.current;
    st.active = false;
    if (pullDistance >= 52 && !pullRefreshing) {
      setPullRefreshing(true);
      setPullDistance(44);
      clearApiClientCache();
      onDataMutated?.();
      router.refresh();
      window.setTimeout(() => {
        setPullRefreshing(false);
        setPullDistance(0);
        showToast("Refreshed", "success");
      }, 650);
    } else {
      setPullDistance(0);
    }
  };

  return (
    <div
      className="min-h-screen bg-[var(--background)] text-[var(--foreground)] flex flex-col md:flex-row"
      onTouchStart={handlePullTouchStart}
      onTouchMove={handlePullTouchMove}
      onTouchEnd={handlePullTouchEnd}
    >
      <aside
        className={cn(
          "hidden md:flex md:sticky md:top-0 md:h-screen shrink-0 border-r border-[var(--border)] bg-[var(--card)] flex-col transition-[width] duration-200",
          sidebarCollapsed ? "md:w-[68px]" : "md:w-60",
        )}
      >
        <div
          className={cn(
            "flex items-center border-b border-[var(--border)] py-3.5",
            sidebarCollapsed ? "justify-center px-2" : "justify-between px-4",
          )}
        >
          <Link href="/" className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-1">
              <img src="/logo.png" alt="KoshX" className="h-6 w-6 object-contain" />
            </div>
            {!sidebarCollapsed && (
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="text-sm font-semibold tracking-tight">KoshX</span>
                  <Badge variant="emerald">{getIndianFY()}</Badge>
                </div>
                <p className="text-[10px] text-[var(--muted-foreground)]">Family Wealth OS</p>
              </div>
            )}
          </Link>
          {!sidebarCollapsed && (
            <button
              type="button"
              onClick={toggleSidebarCollapsed}
              title="Collapse sidebar"
              aria-label="Collapse sidebar"
              className="rounded-md p-1.5 text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)] transition-colors cursor-pointer"
            >
              <PanelLeftClose className="h-4 w-4" />
            </button>
          )}
        </div>

        <nav className="flex-1 overflow-y-auto overflow-x-hidden overscroll-contain flex flex-col gap-1 p-2.5">
          {sidebarCollapsed && (
            <button
              type="button"
              onClick={toggleSidebarCollapsed}
              title="Expand sidebar"
              aria-label="Expand sidebar"
              className="mb-1 flex items-center justify-center rounded-lg py-2 text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)] transition-colors cursor-pointer"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
          )}
          {navGroups.map((group, gi) => (
            <div key={group.section ?? `group-${gi}`} className="flex flex-col gap-1 shrink-0">
              {group.section && !sidebarCollapsed && (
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
                    title={sidebarCollapsed ? item.label : undefined}
                    className={cn(
                      "relative flex items-center rounded-lg py-2 text-xs font-medium whitespace-nowrap transition-colors select-none",
                      sidebarCollapsed ? "justify-center px-2" : "justify-between gap-2 px-3",
                      active
                        ? "bg-emerald-500/15 text-emerald-500"
                        : "text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)]",
                    )}
                  >
                    <span className={cn("flex items-center", sidebarCollapsed ? "justify-center" : "gap-2.5")}>
                      <Icon className="h-4 w-4 shrink-0" />
                      {!sidebarCollapsed && item.label}
                    </span>
                    {item.href === "/alerts" && totalAlertCount > 0 && !sidebarCollapsed && (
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
                    {item.href === "/alerts" && totalAlertCount > 0 && sidebarCollapsed && (
                      <span
                        className={cn(
                          "absolute top-1.5 right-2 h-2 w-2 rounded-full",
                          urgentAlertCount > 0 ? "bg-rose-500" : "bg-amber-500",
                        )}
                      />
                    )}
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>

        {user && (
          <div className="flex flex-col gap-2 border-t border-[var(--border)] p-3 text-xs shrink-0">
            {!sidebarCollapsed && (
              <div className="flex items-center justify-between gap-2 min-w-0">
                <div className="min-w-0">
                  <p className="font-medium truncate">{user.name}</p>
                  <p className="text-[11px] text-[var(--muted-foreground)] truncate font-mono-num">{user.email}</p>
                </div>
                <Badge variant={user.role === "ADMIN" ? "amber" : "outline"}>{user.role}</Badge>
              </div>
            )}
            <div className={cn("flex items-center gap-1.5", sidebarCollapsed && "flex-col")}>
              {user.pin_enabled && !impersonating && (
                <Button
                  type="button"
                  size={sidebarCollapsed ? "icon" : "sm"}
                  variant="outline"
                  className={sidebarCollapsed ? "h-8 w-8" : "flex-1 justify-start"}
                  onClick={lockNow}
                  title="Lock"
                  aria-label="Lock"
                >
                  <Lock className="h-3.5 w-3.5" />
                  {!sidebarCollapsed && "Lock"}
                </Button>
              )}
              <Button
                type="button"
                size={sidebarCollapsed ? "icon" : "sm"}
                variant="outline"
                className={sidebarCollapsed ? "h-8 w-8" : "flex-1 justify-start"}
                onClick={signOut}
                title="Sign Out"
                aria-label="Sign Out"
              >
                <LogOut className="h-3.5 w-3.5" />
                {!sidebarCollapsed && "Sign Out"}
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
        <header className="sticky top-0 z-20 border-b border-[var(--border)] bg-[var(--card)] pt-[var(--pwa-top-inset)] md:pt-0">
          <div className="flex items-center justify-between gap-2 px-3 py-2 sm:px-6 md:py-2.5">
            <div className="flex items-center gap-2 min-w-0">
              <Link
                href="/"
                className="md:hidden flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-1"
                aria-label="KoshX Home"
              >
                <img src="/logo.png" alt="KoshX" className="h-6 w-6 object-contain" />
              </Link>
              <select
                aria-label="Filter by PAN Holder"
                value={selectedHolderId ?? ""}
                onChange={(e) => setSelectedHolderId(e.target.value ? Number(e.target.value) : null)}
                className="h-9 md:h-8 min-w-0 max-w-[175px] sm:max-w-[260px] truncate rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs outline-none focus:border-emerald-500"
              >
                <option value="">Family ({holders.length} PAN)</option>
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
                  "hidden md:inline-flex items-center h-8 rounded-lg border px-2.5 text-xs font-medium transition-colors cursor-pointer shrink-0",
                  liquidOnly
                    ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-500"
                    : "border-[var(--border)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
                )}
              >
                {liquidOnly ? "Liquid Net Worth" : "Total Net Worth"}
              </button>
            </div>

            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
              <Link
                href="/alerts"
                className="relative inline-flex h-9 w-9 md:h-8 md:w-8 items-center justify-center rounded-lg border border-[var(--border)] text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)] transition-colors select-none"
                title="Alerts Center"
                aria-label="Alerts Center"
              >
                <Bell className="h-4 w-4 md:h-3.5 md:w-3.5" />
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
              <Button variant="outline" size="sm" onClick={() => setCmdOpen(true)} title="Quick Jump (⌘K)" className="px-2.5">
                <Search className="h-4 w-4 md:h-3.5 md:w-3.5" />
                <span className="hidden lg:inline text-[var(--muted-foreground)]">Quick Jump</span>
                <kbd className="hidden xl:inline rounded border border-[var(--border)] px-1 text-[10px] font-mono-num text-[var(--muted-foreground)]">⌘K</kbd>
              </Button>
              {holders.length === 0 && (
                <Button variant="secondary" size="sm" onClick={handleSeed} disabled={seeding} className="hidden md:inline-flex">
                  <Database className="h-3.5 w-3.5" />
                  {seeding ? "Seeding..." : "Seed Demo Family"}
                </Button>
              )}
              <Button variant="outline" size="sm" onClick={handleSync} disabled={syncing} className="hidden md:inline-flex">
                <RefreshCw className={cn("h-3.5 w-3.5", syncing && "animate-spin")} />
                <span>
                  {syncing ? `Syncing (${syncProgress?.percent ?? 0}%)...` : "Sync Prices"}
                </span>
              </Button>
              <Button variant="outline" size="sm" onClick={togglePrivacyMode} className="px-2.5" aria-label={privacyMode ? "Show amounts" : "Blur amounts"}>
                {privacyMode ? <Eye className="h-4 w-4 md:h-3.5 md:w-3.5" /> : <EyeOff className="h-4 w-4 md:h-3.5 md:w-3.5" />}
                <span className="hidden sm:inline">{privacyMode ? "Show ₹" : "Blur ₹"}</span>
              </Button>
              <Button variant="outline" size="icon" onClick={toggleTheme} aria-label="Toggle theme" className="hidden md:inline-flex md:h-8 md:w-8">
                {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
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

        {(pullDistance > 8 || pullRefreshing) && (
          <div
            className="md:hidden flex items-center justify-center overflow-hidden transition-[height] duration-150 bg-[var(--background)]"
            style={{ height: `${pullRefreshing ? 40 : pullDistance}px` }}
            aria-live="polite"
          >
            <div className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--card)] px-3 py-1 text-[11px] font-medium text-emerald-500 shadow-sm">
              <RefreshCw className={cn("h-3 w-3", (pullRefreshing || pullDistance >= 52) && "animate-spin")} />
              <span>
                {pullRefreshing
                  ? "Refreshing..."
                  : pullDistance >= 52
                    ? "Release to refresh"
                    : "Pull to refresh"}
              </span>
            </div>
          </div>
        )}

        <main className="flex-1 p-3 pb-[calc(5rem+env(safe-area-inset-bottom))] md:pb-6 sm:p-6 space-y-4 sm:space-y-6 max-w-[1440px] 2xl:max-w-[1840px] w-full mx-auto">{children}</main>
      </div>

      <ToastHost />

      {/* Mobile Fixed Bottom Tab Bar & "More" Drawer */}
      <nav
        aria-label="Mobile navigation"
        className="fixed bottom-0 inset-x-0 z-30 border-t border-[var(--border)] bg-[var(--card)] pb-[env(safe-area-inset-bottom)] md:hidden"
      >
        <div className="grid grid-cols-5 h-14">
          {mobilePrimaryTabs.map((tab, idx) => {
            const Icon = tab.icon;
            const active = !moreOpen && isNavHrefActive(pathname, tab.href);
            return (
              <Link
                key={`${idx}-${tab.href}`}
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
                <span className="truncate max-w-[64px]">{tab.shortLabel ?? tab.label}</span>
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
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant={customizingNav ? "secondary" : "outline"}
                  onClick={() => setCustomizingNav((v) => !v)}
                  className="h-8 px-2.5 text-[11px]"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  Customize
                </Button>
                <Button type="button" size="icon" variant="ghost" onClick={() => setMoreOpen(false)} aria-label="Close menu">
                  <X className="h-4 w-4" />
                </Button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              {customizingNav && (
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3 space-y-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-emerald-500">Customize App</span>
                    <button
                      type="button"
                      onClick={() => {
                        updatePrefs({
                          mobile_nav_slot2: DEFAULT_SLOT2_HREF,
                          mobile_nav_slot4: DEFAULT_SLOT4_HREF,
                          post_unlock_page: "",
                          always_blur_values: false,
                        });
                        setAlwaysBlur(false);
                      }}
                      className="text-[11px] text-[var(--muted-foreground)] hover:text-[var(--foreground)] underline cursor-pointer"
                    >
                      Reset
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="space-y-1">
                      <span className="text-[10px] text-[var(--muted-foreground)]">Bottom Tab 2</span>
                      <select
                        value={mobilePrimaryTabs[1]?.href ?? DEFAULT_SLOT2_HREF}
                        onChange={(e) => updatePrefs({ mobile_nav_slot2: e.target.value })}
                        className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 text-xs"
                      >
                        {selectableMobileTabs.map((item) => (
                          <option key={item.href} value={item.href}>
                            {item.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span className="text-[10px] text-[var(--muted-foreground)]">Bottom Tab 4</span>
                      <select
                        value={mobilePrimaryTabs[3]?.href ?? DEFAULT_SLOT4_HREF}
                        onChange={(e) => updatePrefs({ mobile_nav_slot4: e.target.value })}
                        className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 text-xs"
                      >
                        {selectableMobileTabs.map((item) => (
                          <option key={item.href} value={item.href}>
                            {item.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <label className="block space-y-1">
                    <span className="text-[10px] text-[var(--muted-foreground)]">After Unlock Open</span>
                    <select
                      value={typeof prefs.post_unlock_page === "string" ? prefs.post_unlock_page : ""}
                      onChange={(e) => updatePrefs({ post_unlock_page: e.target.value })}
                      className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 text-xs"
                    >
                      <option value="">Stay on Current Page</option>
                      <option value="/">Dashboard</option>
                      <option value="/alerts">Alerts</option>
                      {selectableMobileTabs.map((item) => (
                        <option key={item.href} value={item.href}>
                          {item.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--background)]/60 px-2.5 py-2 cursor-pointer">
                    <div>
                      <div className="font-medium text-[var(--foreground)]">Always Blur Values</div>
                      <div className="text-[10px] text-[var(--muted-foreground)]">
                        Start every session with ₹, weights &amp; units blurred
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={alwaysBlur}
                      onChange={(e) => {
                        const next = e.target.checked;
                        setAlwaysBlur(next);
                        updatePrefs({ always_blur_values: next });
                      }}
                    />
                  </label>
                  <label className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--background)]/60 px-2.5 py-2 cursor-pointer">
                    <div>
                      <div className="font-medium text-[var(--foreground)]">Hide Lifestyle Section</div>
                      <div className="text-[10px] text-[var(--muted-foreground)]">
                        Hide Cards &amp; Garage from navigation menus
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={Boolean(prefs.hide_lifestyle_nav)}
                      onChange={(e) => updatePrefs({ hide_lifestyle_nav: e.target.checked })}
                    />
                  </label>
                </div>
              )}
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => setLiquidOnly(!liquidOnly)}
                  className={cn(
                    "flex flex-col items-center justify-center gap-1 rounded-xl border p-2.5 text-[11px] font-medium transition-colors cursor-pointer",
                    liquidOnly
                      ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-500"
                      : "border-[var(--border)] bg-[var(--background)]/60 text-[var(--foreground)]",
                  )}
                >
                  <Wallet className="h-4 w-4" />
                  <span className="truncate">{liquidOnly ? "Liquid Only" : "Total NW"}</span>
                </button>
                <button
                  type="button"
                  disabled={syncing}
                  onClick={() => {
                    void handleSync();
                    setMoreOpen(false);
                  }}
                  className="flex flex-col items-center justify-center gap-1 rounded-xl border border-[var(--border)] bg-[var(--background)]/60 p-2.5 text-[11px] font-medium text-[var(--foreground)] hover:bg-[var(--muted)] transition-colors cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={cn("h-4 w-4", syncing && "animate-spin")} />
                  <span className="truncate">{syncing ? `${syncProgress?.percent ?? 0}%` : "Sync Prices"}</span>
                </button>
                <button
                  type="button"
                  onClick={toggleTheme}
                  className="flex flex-col items-center justify-center gap-1 rounded-xl border border-[var(--border)] bg-[var(--background)]/60 p-2.5 text-[11px] font-medium text-[var(--foreground)] hover:bg-[var(--muted)] transition-colors cursor-pointer"
                >
                  {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
                  <span>{theme === "dark" ? "Light Mode" : "Dark Mode"}</span>
                </button>
              </div>
              {holders.length === 0 && (
                <Button
                  type="button"
                  variant="secondary"
                  className="w-full"
                  disabled={seeding}
                  onClick={() => {
                    void handleSeed();
                    setMoreOpen(false);
                  }}
                >
                  <Database className="h-4 w-4" />
                  {seeding ? "Seeding Demo Family..." : "Seed Demo Family"}
                </Button>
              )}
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
