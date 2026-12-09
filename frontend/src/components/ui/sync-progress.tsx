"use client";

import * as React from "react";
import { RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { JobStatusResponse } from "@/lib/api";

export function SyncProgressBanner({
  job,
  active,
}: {
  job: JobStatusResponse | null;
  active: boolean;
}) {
  if (!active && !job) return null;
  const pct = job?.percent ?? 5;
  return (
    <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 px-4 py-3 text-xs space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <RefreshCw className="h-3.5 w-3.5 text-emerald-500 animate-spin shrink-0" />
          <Badge variant="emerald">{job?.stage ?? "SYNCING"}</Badge>
          <span className="text-[var(--foreground)] truncate">
            {job?.message ?? "Fetching latest market prices & recalculating XIRR..."}
          </span>
        </div>
        <span className="font-mono-num font-semibold text-emerald-500 shrink-0">
          {pct}%
          {job && job.total > 0 ? ` (${job.processed}/${job.total})` : ""}
        </span>
      </div>
      <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--muted)]">
        <div
          className="h-full bg-emerald-500 transition-all duration-300"
          style={{ width: `${Math.max(5, pct)}%` }}
        />
      </div>
    </div>
  );
}
