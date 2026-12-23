"use client";

import * as React from "react";
import { useAuth } from "@/components/auth-context";
import { fetchUserPreferences, saveUserPreferences, type UserUiPreferences } from "@/lib/api";

const PREF_EVENT = "koshx-ui-prefs-changed";

const memoryPrefs = new Map<number, UserUiPreferences>();
const hydratedUsers = new Set<number>();
const hydratingUsers = new Map<number, Promise<UserUiPreferences>>();
const pendingPatches = new Map<number, Partial<UserUiPreferences>>();
const flushTimers = new Map<number, ReturnType<typeof setTimeout>>();

export function resetUserPrefsMemory(): void {
  for (const t of flushTimers.values()) {
    clearTimeout(t);
  }
  flushTimers.clear();
  pendingPatches.clear();
  hydratingUsers.clear();
  hydratedUsers.clear();
  memoryPrefs.clear();
}

function storageKey(userId: number): string {
  return `koshx_ui_prefs_u${userId}`;
}

export function readLocalUserPrefs(userId: number): UserUiPreferences {
  if (memoryPrefs.has(userId)) {
    return memoryPrefs.get(userId)!;
  }
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(storageKey(userId));
    if (raw) {
      const parsed = JSON.parse(raw) as UserUiPreferences;
      if (parsed && typeof parsed === "object") {
        memoryPrefs.set(userId, parsed);
        return parsed;
      }
    }
  } catch {
    // ignore invalid localStorage data
  }
  return {};
}

function writeLocalUserPrefs(userId: number, prefs: UserUiPreferences): void {
  memoryPrefs.set(userId, prefs);
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(storageKey(userId), JSON.stringify(prefs));
    } catch {
      // ignore storage quota errors
    }
    window.dispatchEvent(new CustomEvent(PREF_EVENT, { detail: { userId } }));
  }
}

export async function ensureUserPrefsHydrated(userId: number): Promise<UserUiPreferences> {
  if (hydratedUsers.has(userId)) {
    return readLocalUserPrefs(userId);
  }
  const existing = hydratingUsers.get(userId);
  if (existing) return existing;

  const task = (async () => {
    try {
      const res = await fetchUserPreferences();
      const serverPrefs = res?.preferences ?? {};
      const merged: UserUiPreferences = { ...readLocalUserPrefs(userId), ...serverPrefs };
      hydratedUsers.add(userId);
      writeLocalUserPrefs(userId, merged);
      return merged;
    } catch {
      return readLocalUserPrefs(userId);
    } finally {
      hydratingUsers.delete(userId);
    }
  })();
  hydratingUsers.set(userId, task);
  return task;
}

export function patchUserPrefs(userId: number, patch: Partial<UserUiPreferences>): void {
  const next = { ...readLocalUserPrefs(userId), ...patch };
  writeLocalUserPrefs(userId, next);

  const prevQueued = pendingPatches.get(userId) ?? {};
  pendingPatches.set(userId, { ...prevQueued, ...patch });

  const oldTimer = flushTimers.get(userId);
  if (oldTimer) clearTimeout(oldTimer);

  const timer = setTimeout(() => {
    flushTimers.delete(userId);
    const body = pendingPatches.get(userId);
    pendingPatches.delete(userId);
    if (body && Object.keys(body).length > 0) {
      saveUserPreferences(body).catch(() => {
        // local copy already persisted cleanly even if offline
      });
    }
  }, 250);
  flushTimers.set(userId, timer);
}

/**
 * Subscribe to persisted per-user UI preferences (chart timeframes, legend toggles, overlays, filters).
 * Hydrates synchronously from per-user localStorage and synchronizes cleanly with the backend DB.
 */
export function useUserPreferences() {
  const { authenticated, user } = useAuth();
  const userId = authenticated && user?.id ? user.id : null;
  const [prefs, setPrefs] = React.useState<UserUiPreferences>(() =>
    userId ? readLocalUserPrefs(userId) : {},
  );
  const [prefsReady, setPrefsReady] = React.useState(false);

  React.useEffect(() => {
    if (!userId) {
      setPrefs({});
      setPrefsReady(false);
      return;
    }
    setPrefs(readLocalUserPrefs(userId));
    let cancelled = false;
    ensureUserPrefsHydrated(userId).then((loaded) => {
      if (!cancelled) {
        setPrefs(loaded);
        setPrefsReady(true);
      }
    });

    const onUpdate = (e: Event) => {
      const detail = (e as CustomEvent<{ userId: number }>).detail;
      if (detail?.userId === userId) {
        setPrefs(readLocalUserPrefs(userId));
      }
    };
    window.addEventListener(PREF_EVENT, onUpdate);
    return () => {
      cancelled = true;
      window.removeEventListener(PREF_EVENT, onUpdate);
    };
  }, [userId]);

  const updatePrefs = React.useCallback(
    (patch: Partial<UserUiPreferences>) => {
      if (!userId) return;
      patchUserPrefs(userId, patch);
    },
    [userId],
  );

  return { userId, prefs, prefsReady, updatePrefs };
}
