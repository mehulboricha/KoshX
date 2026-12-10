"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

export function useUrlParam<T extends string>(
  key: string,
  defaultValue: T,
  allowed?: readonly T[],
): [T, (next: T, extraUpdates?: Record<string, string | null>, historyMode?: "push" | "replace") => void] {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const raw = searchParams.get(key);
  const value = (raw !== null && (!allowed || allowed.includes(raw as T)) ? raw : defaultValue) as T;

  const setValue = React.useCallback(
    (next: T, extraUpdates?: Record<string, string | null>, historyMode: "push" | "replace" = "push") => {
      const sp = new URLSearchParams(searchParams.toString());
      if (next === defaultValue) {
        sp.delete(key);
      } else {
        sp.set(key, next);
      }
      if (extraUpdates) {
        for (const [k, v] of Object.entries(extraUpdates)) {
          if (v === null || v === "") sp.delete(k);
          else sp.set(k, v);
        }
      }
      const qs = sp.toString();
      const target = qs ? `${pathname}?${qs}` : pathname;
      if (historyMode === "replace") {
        router.replace(target, { scroll: false });
      } else {
        router.push(target, { scroll: false });
      }
    },
    [defaultValue, key, pathname, router, searchParams],
  );

  return [value, setValue];
}
