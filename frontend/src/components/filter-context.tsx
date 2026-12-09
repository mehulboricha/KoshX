"use client";

import * as React from "react";
import { useAuth } from "@/components/auth-context";
import { fetchHolders, type Holder } from "@/lib/api";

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
  const [selectedHolderId, setSelectedHolderId] = React.useState<number | null>(null);
  const [liquidOnly, setLiquidOnly] = React.useState(false);

  const refreshHolders = React.useCallback(async () => {
    if (!authenticated) {
      setHolders([]);
      return;
    }
    try {
      const list = await fetchHolders();
      setHolders(list);
    } catch {
      // Backend might not be running during static build/offline
    }
  }, [authenticated]);

  React.useEffect(() => {
    setSelectedHolderId(null);
    if (authenticated) {
      refreshHolders();
    } else {
      setHolders([]);
    }
  }, [authenticated, user?.id, refreshHolders]);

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
