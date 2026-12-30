"use client";

import * as React from "react";
import { RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { fetchSyncStatus, triggerSyncAll, type SyncStatusResponse } from "@/lib/api";

interface SystemTabProps {
  onMessage: (msg: string | null) => void;
  onError: (err: string | null) => void;
}

export function SystemTab({ onMessage, onError }: SystemTabProps) {
  const [syncStatus, setSyncStatus] = React.useState<SyncStatusResponse | null>(null);
  const [syncing, setSyncing] = React.useState(false);

  const load = React.useCallback(async () => {
    try {
      const sync = await fetchSyncStatus();
      setSyncStatus(sync);
    } catch {
      // ignore
    }
  }, []);

  React.useEffect(() => {
    load();
  }, [load]);

  const handleSyncNow = async () => {
    setSyncing(true);
    onMessage(null);
    onError(null);
    try {
      await triggerSyncAll();
      await load();
      onMessage("Market price sync completed.");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to trigger price sync.");
    } finally {
      setSyncing(false);
    }
  };

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <div>
          <CardTitle>Price Sync Engine Logs</CardTitle>
          <CardDescription>
            {syncStatus?.schedule ?? "Daily at 23:00 IST (Asia/Kolkata)"} &bull; Shared NAVs &amp; market prices across all users (30-min cooldown between manual syncs)
          </CardDescription>
        </div>
        <Button size="sm" variant="outline" disabled={syncing} onClick={handleSyncNow}>
          <RefreshCw className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} />
          {syncing ? "Syncing..." : "Sync Prices Now"}
        </Button>
      </CardHeader>
      <CardContent>
        <div className="space-y-2 text-xs">
          {(syncStatus?.sources ?? []).length > 0 ? (
            (syncStatus?.sources ?? []).map((s) => (
              <div key={s.source} className="flex items-center justify-between gap-2 rounded border border-[var(--border)] px-3 py-2">
                <div className="min-w-0">
                  <span className="font-medium">{s.source}</span>
                  {s.error_message && <p className="text-[11px] text-rose-500 truncate">{s.error_message}</p>}
                </div>
                <span className="text-[var(--muted-foreground)] shrink-0">
                  Updated {s.assets_updated} assets / {s.prices_inserted} prices
                </span>
                <Badge variant={s.status === "SUCCESS" ? "emerald" : s.status === "PARTIAL" ? "amber" : "rose"}>
                  {s.status}
                </Badge>
              </div>
            ))
          ) : (
            <p className="text-[var(--muted-foreground)]">No price syncs recorded yet. Click &ldquo;Sync Prices Now&rdquo; above.</p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
