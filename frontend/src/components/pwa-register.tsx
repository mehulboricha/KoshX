"use client";

import * as React from "react";

export function PwaRegister() {
  const [waitingWorker, setWaitingWorker] = React.useState<ServiceWorker | null>(null);

  React.useEffect(() => {
    if (typeof window === "undefined") return;

    let refreshing = false;
    const onControllerChange = () => {
      if (refreshing) return;
      refreshing = true;
      window.location.reload();
    };

    let regRef: ServiceWorkerRegistration | null = null;
    let lastUpdateCheck = 0;
    const onVisibilityUpdate = () => {
      if (document.visibilityState !== "visible" || !regRef) return;
      const now = Date.now();
      if (now - lastUpdateCheck < 30 * 60 * 1000) return;
      lastUpdateCheck = now;
      void regRef.update().catch(() => undefined);
    };

    if ("serviceWorker" in navigator && process.env.NODE_ENV === "production") {
      if (window.isSecureContext && navigator.storage?.persist) {
        void navigator.storage.persisted?.().then((already) => {
          if (!already) void navigator.storage.persist().catch(() => undefined);
        }).catch(() => undefined);
      }
      navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);
      document.addEventListener("visibilitychange", onVisibilityUpdate);
      navigator.serviceWorker
        .register("/sw.js", { scope: "/" })
        .then((reg) => {
          regRef = reg;
          lastUpdateCheck = Date.now();
          if (reg.waiting) {
            setWaitingWorker(reg.waiting);
          }
          reg.addEventListener("updatefound", () => {
            const installing = reg.installing;
            if (!installing) return;
            installing.addEventListener("statechange", () => {
              if (installing.state === "installed" && navigator.serviceWorker.controller) {
                setWaitingWorker(installing);
              }
            });
          });
        })
        .catch(() => {
          // Ignore SW registration failures on non-HTTPS local IP origins
        });
    }

    // Prevent accidental pinch-zoom on iOS Safari PWA and trackpad pinch in standalone PWA
    const preventGesture = (e: Event) => {
      e.preventDefault();
    };
    const isStandalonePwa = () =>
      window.matchMedia?.("(display-mode: standalone)").matches ||
      Boolean((window.navigator as Navigator & { standalone?: boolean }).standalone);
    const preventStandalonePinchWheel = (e: WheelEvent) => {
      if (e.ctrlKey && isStandalonePwa()) {
        e.preventDefault();
      }
    };

    document.addEventListener("gesturestart", preventGesture, { passive: false });
    document.addEventListener("gesturechange", preventGesture, { passive: false });
    document.addEventListener("gestureend", preventGesture, { passive: false });
    window.addEventListener("wheel", preventStandalonePinchWheel, { passive: false });

    return () => {
      if ("serviceWorker" in navigator) {
        navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
      }
      document.removeEventListener("visibilitychange", onVisibilityUpdate);
      document.removeEventListener("gesturestart", preventGesture);
      document.removeEventListener("gesturechange", preventGesture);
      document.removeEventListener("gestureend", preventGesture);
      window.removeEventListener("wheel", preventStandalonePinchWheel);
    };
  }, []);

  if (!waitingWorker) return null;

  return (
    <div
      className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] left-1/2 z-50 -translate-x-1/2 md:bottom-5"
      role="status"
      aria-live="polite"
    >
      <button
        type="button"
        onClick={() => {
          waitingWorker.postMessage({ type: "SKIP_WAITING" });
        }}
        className="flex items-center gap-2 rounded-full border border-emerald-500/40 bg-[var(--card)] px-4 py-2 text-xs font-medium text-emerald-500 shadow-lg transition hover:border-emerald-400 hover:bg-[var(--muted)] cursor-pointer"
      >
        <span className="h-2 w-2 rounded-full bg-emerald-400" />
        New version ready — Tap to update
      </button>
    </div>
  );
}
