"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  clearApiClientCache,
  clearSwUserCaches,
  fetchBootstrap,
  logoutUser,
  setApiCacheUser,
  stopImpersonation as apiStopImpersonation,
  verifyUserPin,
  type AuthUser,
} from "@/lib/api";
import { resetUserPrefsMemory } from "@/lib/user-prefs";

const PIN_TIMEOUT_MS = 30 * 60 * 1000;

function pinStorageKey(userId: number): string {
  return `koshx:pin_unlock:u${userId}`;
}

function pinTabKey(userId: number): string {
  return `koshx:pin_tab_active:u${userId}`;
}

function readPinUnlockedAt(userId: number): number | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(pinStorageKey(userId));
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

function writePinUnlockedAt(userId: number, ts: number | null): void {
  if (typeof window === "undefined") return;
  try {
    if (ts === null) {
      window.localStorage.removeItem(pinStorageKey(userId));
      window.sessionStorage.removeItem(pinTabKey(userId));
    } else {
      window.localStorage.setItem(pinStorageKey(userId), String(ts));
      window.sessionStorage.setItem(pinTabKey(userId), "1");
    }
  } catch {
    // ignore storage quota errors
  }
}

function isDevicePinExpired(userId: number): boolean {
  if (typeof window === "undefined") return true;
  try {
    if (window.sessionStorage.getItem(pinTabKey(userId)) !== "1") {
      return true;
    }
  } catch {
    return true;
  }
  const ts = readPinUnlockedAt(userId);
  if (ts === null) return true;
  return Date.now() - ts >= PIN_TIMEOUT_MS;
}

interface AuthContextValue {
  authLoading: boolean;
  authenticated: boolean;
  setupRequired: boolean;
  user: AuthUser | null;
  impersonating: boolean;
  impersonator: AuthUser | null;
  pinLocked: boolean;
  refreshAuth: () => Promise<void>;
  signOut: () => Promise<void>;
  exitImpersonation: () => Promise<void>;
  unlockPin: (pin: string) => Promise<void>;
  lockNow: () => void;
  recordPinUnlock: () => void;
}

const AuthContext = React.createContext<AuthContextValue>({
  authLoading: true,
  authenticated: false,
  setupRequired: false,
  user: null,
  impersonating: false,
  impersonator: null,
  pinLocked: false,
  refreshAuth: async () => {},
  signOut: async () => {},
  exitImpersonation: async () => {},
  unlockPin: async () => {},
  lockNow: () => {},
  recordPinUnlock: () => {},
});

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [authLoading, setAuthLoading] = React.useState(true);
  const [authenticated, setAuthenticated] = React.useState(false);
  const [setupRequired, setSetupRequired] = React.useState(false);
  const [user, setUser] = React.useState<AuthUser | null>(null);
  const [impersonating, setImpersonating] = React.useState(false);
  const [impersonator, setImpersonator] = React.useState<AuthUser | null>(null);
  const [pinLocked, setPinLocked] = React.useState(false);

  const syncPinLockState = React.useCallback((nextUser: AuthUser | null, isImp: boolean) => {
    if (!nextUser || !nextUser.pin_enabled || isImp) {
      setPinLocked(false);
      return;
    }
    setPinLocked(isDevicePinExpired(nextUser.id));
  }, []);

  const refreshAuth = React.useCallback(async () => {
    try {
      const res = await fetchBootstrap();
      setApiCacheUser(res.user?.id ?? null);
      setAuthenticated(res.authenticated);
      setSetupRequired(res.setup_required);
      setUser(res.user);
      setImpersonating(res.impersonating);
      setImpersonator(res.impersonator);
      syncPinLockState(res.user, res.impersonating);
    } catch {
      setApiCacheUser(null);
      setAuthenticated(false);
      setUser(null);
      setImpersonating(false);
      setImpersonator(null);
      setPinLocked(false);
    } finally {
      setAuthLoading(false);
    }
  }, [syncPinLockState]);

  React.useEffect(() => {
    refreshAuth();
    if (typeof window === "undefined") return;
    const onUnauth = () => {
      setApiCacheUser(null);
      clearApiClientCache();
      clearSwUserCaches();
      resetUserPrefsMemory();
      setAuthenticated(false);
      setUser(null);
      setImpersonating(false);
      setImpersonator(null);
      setPinLocked(false);
    };
    window.addEventListener("koshx:unauthorized", onUnauth);
    return () => window.removeEventListener("koshx:unauthorized", onUnauth);
  }, [refreshAuth]);

  React.useEffect(() => {
    if (authLoading) return;
    if (!authenticated && pathname !== "/login") {
      router.replace("/login");
    } else if (authenticated && pathname === "/login") {
      router.replace("/");
    }
  }, [authLoading, authenticated, pathname, router]);

  React.useEffect(() => {
    if (!authenticated || !user?.pin_enabled || impersonating) {
      setPinLocked(false);
      return;
    }
    const check = () => {
      if (isDevicePinExpired(user.id)) {
        setPinLocked(true);
      }
    };
    check();
    const timer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      check();
    }, 15_000);
    const onFocus = () => check();
    const onVis = () => {
      if (document.visibilityState === "visible") check();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [authenticated, user?.id, user?.pin_enabled, impersonating]);

  const recordPinUnlock = React.useCallback(() => {
    if (user?.id) {
      writePinUnlockedAt(user.id, Date.now());
    }
    setPinLocked(false);
  }, [user?.id]);

  const unlockPin = React.useCallback(
    async (pin: string) => {
      await verifyUserPin(pin);
      if (user?.id) {
        writePinUnlockedAt(user.id, Date.now());
      }
      setPinLocked(false);
    },
    [user?.id],
  );

  const lockNow = React.useCallback(() => {
    if (user?.id) {
      writePinUnlockedAt(user.id, null);
    }
    setPinLocked(true);
  }, [user?.id]);

  const signOut = React.useCallback(async () => {
    try {
      await logoutUser();
    } catch {
      // clear client session state even if network/server fails
    } finally {
      setApiCacheUser(null);
      clearApiClientCache();
      clearSwUserCaches();
      resetUserPrefsMemory();
      if (user?.id) {
        writePinUnlockedAt(user.id, null);
      }
      if (typeof navigator !== "undefined" && "clearAppBadge" in navigator) {
        void (navigator as Navigator & { clearAppBadge?: () => Promise<void> })
          .clearAppBadge?.()
          .catch(() => {});
      }
      setAuthenticated(false);
      setUser(null);
      setImpersonating(false);
      setImpersonator(null);
      setPinLocked(false);
      router.replace("/login");
    }
  }, [router, user?.id]);

  const exitImpersonation = React.useCallback(async () => {
    try {
      await apiStopImpersonation();
    } finally {
      setApiCacheUser(null);
      clearApiClientCache();
      clearSwUserCaches();
      resetUserPrefsMemory();
      if (typeof navigator !== "undefined" && "clearAppBadge" in navigator) {
        void (navigator as Navigator & { clearAppBadge?: () => Promise<void> })
          .clearAppBadge?.()
          .catch(() => {});
      }
      await refreshAuth();
      window.location.href = "/manage?tab=users";
    }
  }, [refreshAuth]);

  return (
    <AuthContext.Provider
      value={{
        authLoading,
        authenticated,
        setupRequired,
        user,
        impersonating,
        impersonator,
        pinLocked,
        refreshAuth,
        signOut,
        exitImpersonation,
        unlockPin,
        lockNow,
        recordPinUnlock,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return React.useContext(AuthContext);
}
