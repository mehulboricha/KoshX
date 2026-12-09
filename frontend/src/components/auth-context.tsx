"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  fetchAuthMe,
  logoutUser,
  stopImpersonation as apiStopImpersonation,
  type AuthUser,
} from "@/lib/api";

interface AuthContextValue {
  authLoading: boolean;
  authenticated: boolean;
  setupRequired: boolean;
  user: AuthUser | null;
  impersonating: boolean;
  impersonator: AuthUser | null;
  refreshAuth: () => Promise<void>;
  signOut: () => Promise<void>;
  exitImpersonation: () => Promise<void>;
}

const AuthContext = React.createContext<AuthContextValue>({
  authLoading: true,
  authenticated: false,
  setupRequired: false,
  user: null,
  impersonating: false,
  impersonator: null,
  refreshAuth: async () => {},
  signOut: async () => {},
  exitImpersonation: async () => {},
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

  const refreshAuth = React.useCallback(async () => {
    try {
      const res = await fetchAuthMe();
      setAuthenticated(res.authenticated);
      setSetupRequired(res.setup_required);
      setUser(res.user);
      setImpersonating(res.impersonating);
      setImpersonator(res.impersonator);
    } catch {
      setAuthenticated(false);
      setUser(null);
      setImpersonating(false);
      setImpersonator(null);
    } finally {
      setAuthLoading(false);
    }
  }, []);

  React.useEffect(() => {
    refreshAuth();
  }, [refreshAuth]);

  React.useEffect(() => {
    if (authLoading) return;
    if (!authenticated && pathname !== "/login") {
      router.replace("/login");
    } else if (authenticated && pathname === "/login") {
      router.replace("/");
    }
  }, [authLoading, authenticated, pathname, router]);

  const signOut = React.useCallback(async () => {
    await logoutUser();
    setAuthenticated(false);
    setUser(null);
    setImpersonating(false);
    setImpersonator(null);
    router.replace("/login");
  }, [router]);

  const exitImpersonation = React.useCallback(async () => {
    await apiStopImpersonation();
    await refreshAuth();
    window.location.href = "/users";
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
        refreshAuth,
        signOut,
        exitImpersonation,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return React.useContext(AuthContext);
}
