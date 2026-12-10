"use client";

import * as React from "react";
import { useAuth } from "@/components/auth-context";
import { fetchHolders, type Holder } from "@/lib/api";
import { ensureUserPrefsHydrated, patchUserPrefs, readLocalUserPrefs } from "@/lib/user-prefs";

interface FilterContextValue {
  holders: Holder[];
  selectedHolderId: number | null;
  setSelectedHolderId: (id: number | null) => void;
  liquidOnly: boolean;
  setLiquidOnly: (val: boolean) => void;
  refreshHolders: () => Promise<void>;
}

const FilterContext = React.createContext<FilterContextValue>({
  holders: [],
  selectedHolderId: null,
  setSelectedHolderId: () => {},
  liquidOnly: false,
  setLiquidOnly: () => {},
  refreshHolders: async () => {},
});

export function FilterProvider({ children }: { children: React.ReactNode }) {
  const { authenticated, user } = useAuth();
  const [holders, setHolders] = React.useState<Holder[]>([]);
  const [selectedHolderId, setSelectedHolderIdState] = React.useState<number | null>(null);
  const [liquidOnly, setLiquidOnlyState] = React.useState(false);

  const refreshHolders = React.useCallback(async () => {
    if (!authenticated) {
      setHolders([]);
      return;
    }
    try {
      const list = await fetchHolders();
      setHolders(list);
      setSelectedHolderIdState((prev) => (prev !== null && !list.some((h) => h.id === prev) ? null : prev));
    } catch {
      // Backend might not be running during static build/offline
    }
  }, [authenticated]);

  const storageKey = user?.id ? `koshx_global_filters_u${user.id}` : null;

  const setSelectedHolderId = React.useCallback(
    (id: number | null) => {
      setSelectedHolderIdState(id);
      if (user?.id) {
        patchUserPrefs(user.id, { selectedHolderId: id });
      }
      if (storageKey && typeof window !== "undefined") {
        try {
          window.sessionStorage.setItem(storageKey, JSON.stringify({ holderId: id, liquidOnly }));
        } catch {
          // ignore storage quota errors
        }
      }
    },
    [liquidOnly, storageKey, user?.id],
  );

  const setLiquidOnly = React.useCallback(
    (val: boolean) => {
      setLiquidOnlyState(val);
      if (user?.id) {
        patchUserPrefs(user.id, { liquidOnly: val });
      }
      if (storageKey && typeof window !== "undefined") {
        try {
          window.sessionStorage.setItem(storageKey, JSON.stringify({ holderId: selectedHolderId, liquidOnly: val }));
        } catch {
          // ignore
        }
      }
    },
    [selectedHolderId, storageKey, user?.id],
  );

  React.useEffect(() => {
    let cancelled = false;
    if (authenticated && user?.id && typeof window !== "undefined") {
      const local = readLocalUserPrefs(user.id);
      if (typeof local.selectedHolderId === "number" || local.selectedHolderId === null) {
        setSelectedHolderIdState(local.selectedHolderId ?? null);
      } else if (storageKey) {
        try {
          const raw = window.sessionStorage.getItem(storageKey);
          if (raw) {
            const parsed = JSON.parse(raw) as { holderId?: number | null; liquidOnly?: boolean };
            setSelectedHolderIdState(typeof parsed.holderId === "number" ? parsed.holderId : null);
            setLiquidOnlyState(Boolean(parsed.liquidOnly));
          } else {
            setSelectedHolderIdState(null);
          }
        } catch {
          setSelectedHolderIdState(null);
        }
      }
      if (typeof local.liquidOnly === "boolean") {
        setLiquidOnlyState(local.liquidOnly);
      }

      ensureUserPrefsHydrated(user.id).then((prefs) => {
        if (cancelled) return;
        if (typeof prefs.selectedHolderId === "number" || prefs.selectedHolderId === null) {
          setSelectedHolderIdState(prefs.selectedHolderId ?? null);
        }
        if (typeof prefs.liquidOnly === "boolean") {
          setLiquidOnlyState(prefs.liquidOnly);
        }
      });

      refreshHolders();
    } else {
      setSelectedHolderIdState(null);
      setLiquidOnlyState(false);
      setHolders([]);
    }
    return () => {
      cancelled = true;
    };
  }, [authenticated, user?.id, storageKey, refreshHolders]);

  return (
    <FilterContext.Provider
      value={{
        holders,
        selectedHolderId,
        setSelectedHolderId,
        liquidOnly,
        setLiquidOnly,
        refreshHolders,
      }}
    >
      {children}
    </FilterContext.Provider>
  );
}

export function useGlobalFilters() {
  return React.useContext(FilterContext);
}
