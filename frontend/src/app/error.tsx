"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";

export default function GlobalAppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="min-h-screen bg-[var(--background)] text-[var(--foreground)] flex items-center justify-center p-6">
      <div className="max-w-md w-full rounded-xl border border-[var(--border)] bg-[var(--card)] p-6 space-y-4 text-center">
        <h1 className="text-lg font-semibold">Something went wrong</h1>
        <p className="text-xs text-[var(--muted-foreground)] break-words">
          {error?.message || "An unexpected client error occurred."}
        </p>
        <div className="flex items-center justify-center gap-2">
          <Button size="sm" onClick={() => reset()}>
            Try Again
          </Button>
          <Button size="sm" variant="outline" onClick={() => window.location.assign("/")}>
            Go to Dashboard
          </Button>
        </div>
      </div>
    </div>
  );
}
