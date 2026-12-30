"use client";

import * as React from "react";
import { Download, Trash2, Upload } from "lucide-react";
import { useAuth } from "@/components/auth-context";
import { useGlobalFilters } from "@/components/filter-context";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  deleteNightlyBackup,
  fetchBackupConfig,
  fetchSystemStorage,
  optimizeSystemCache,
  restoreJsonBackup,
  restoreSqliteBackup,
  runBackupNow,
  updateBackupConfig,
  verifyLatestBackup,
  type SystemBackupConfig,
  type SystemStorageResponse,
} from "@/lib/api";

interface BackupsTabProps {
  onMessage: (msg: string | null) => void;
  onError: (err: string | null) => void;
}

export function BackupsTab({ onMessage, onError }: BackupsTabProps) {
  const { refreshAuth } = useAuth();
  const { refreshHolders } = useGlobalFilters();
  const restoreRef = React.useRef<HTMLInputElement | null>(null);
  const restoreSqliteRef = React.useRef<HTMLInputElement | null>(null);

  const [sqliteRestoring, setSqliteRestoring] = React.useState(false);
  const [storage, setStorage] = React.useState<SystemStorageResponse | null>(null);
  const [optimizingCache, setOptimizingCache] = React.useState(false);
  const [backupCfg, setBackupCfg] = React.useState<SystemBackupConfig>({
    enabled: true,
    frequency: "DAILY",
    hour: 23,
    minute: 15,
    day_of_week: "sun",
    interval_hours: 24,
    keep_last: 14,
  });
  const [savingBackupCfg, setSavingBackupCfg] = React.useState(false);
  const [runningBackupNow, setRunningBackupNow] = React.useState(false);
  const [verifyingBackup, setVerifyingBackup] = React.useState(false);
  const [deletingBackup, setDeletingBackup] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    try {
      const [st, cfg] = await Promise.all([fetchSystemStorage(), fetchBackupConfig()]);
      setStorage(st);
      setBackupCfg(cfg);
    } catch {
      // ignore
    }
  }, []);

  React.useEffect(() => {
    load();
  }, [load]);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Admin System Backup &amp; Restore</CardTitle>
        <CardDescription>
          Full multi-user SQLite (.db) snapshot (fast binary restore for SQLite instances) &amp; portable JSON archive
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <a href="/api/system/backup/sqlite" download="koshx-backup.db">
            <Button size="sm" variant="outline"><Download className="h-3.5 w-3.5" />SQLite .db Backup</Button>
          </a>
          <input
            ref={restoreSqliteRef}
            type="file"
            accept=".db,.gz,.sqlite,.sqlite3"
            className="hidden"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file) return;
              onMessage(null);
              onError(null);
              setSqliteRestoring(true);
              try {
                const res = await restoreSqliteBackup(file);
                await refreshAuth();
                if (res.reauth_required) {
                  onMessage("SQLite backup restored. Please sign in with your restored account.");
                  return;
                }
                await refreshHolders();
                await load();
                onMessage(`SQLite backup restored (${(res.size_bytes / (1024 * 1024)).toFixed(2)} MB).`);
              } catch (err) {
                onError(err instanceof Error ? err.message : "Failed to restore SQLite backup.");
              } finally {
                setSqliteRestoring(false);
              }
            }}
          />
          <Button size="sm" disabled={sqliteRestoring} onClick={() => restoreSqliteRef.current?.click()}>
            <Upload className="h-3.5 w-3.5" />
            {sqliteRestoring ? "Restoring .db..." : "Restore SQLite (.db)"}
          </Button>
          <a href="/api/system/backup/json" download="koshx-backup.json">
            <Button size="sm" variant="outline"><Download className="h-3.5 w-3.5" />Full JSON Backup</Button>
          </a>
          <input
            ref={restoreRef}
            type="file"
            accept=".json"
            className="hidden"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file) return;
              onMessage(null);
              onError(null);
              try {
                const res = await restoreJsonBackup(file);
                await refreshAuth();
                if (res.reauth_required) {
                  onMessage("JSON backup restored. Please sign in with your restored account.");
                  return;
                }
                await refreshHolders();
                await load();
                onMessage("JSON backup restored.");
              } catch (err) {
                onError(err instanceof Error ? err.message : "Failed to restore JSON backup.");
              }
            }}
          />
          <Button size="sm" variant="outline" onClick={() => restoreRef.current?.click()}>
            <Upload className="h-3.5 w-3.5" />Restore JSON
          </Button>
        </div>

        {storage && (
          <div className="mt-3 rounded-lg border border-[var(--border)] bg-[var(--background)]/60 p-3 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-4">
                <div>
                  <span className="text-[var(--muted-foreground)]">Config DB: </span>
                  <strong className="font-mono-num">{(storage.config_db_bytes / (1024 * 1024)).toFixed(2)} MB</strong>
                </div>
                <div>
                  <span className="text-[var(--muted-foreground)]">Cache DB: </span>
                  <strong className="font-mono-num">{(storage.cache_db_bytes / (1024 * 1024)).toFixed(2)} MB</strong>
                </div>
                <div>
                  <span className="text-[var(--muted-foreground)]">Nightly Backups ({storage.backup_count}): </span>
                  <strong className="font-mono-num">{(storage.backup_total_bytes / (1024 * 1024)).toFixed(2)} MB</strong>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {storage.backups.length > 0 && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={verifyingBackup}
                    onClick={async () => {
                      setVerifyingBackup(true);
                      onMessage(null);
                      onError(null);
                      try {
                        const res = await verifyLatestBackup();
                        setStorage(res);
                        if (res.verified) {
                          onMessage(`Integrity check passed for ${res.verification.filename}.`);
                        } else {
                          onError(`Integrity check failed for ${res.verification.filename}: ${res.verification.detail}`);
                        }
                      } catch (err) {
                        onError(err instanceof Error ? err.message : "Failed to verify backup.");
                      } finally {
                        setVerifyingBackup(false);
                      }
                    }}
                  >
                    {verifyingBackup ? "Verifying..." : "Verify Latest"}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={optimizingCache}
                  onClick={async () => {
                    setOptimizingCache(true);
                    onMessage(null);
                    onError(null);
                    try {
                      const res = await optimizeSystemCache();
                      setStorage(res);
                      onMessage("Response cache cleared and SQLite PRAGMA optimize + WAL checkpoint completed.");
                    } catch (err) {
                      onError(err instanceof Error ? err.message : "Failed to optimize caches.");
                    } finally {
                      setOptimizingCache(false);
                    }
                  }}
                >
                  {optimizingCache ? "Optimizing..." : "Optimize & Trim Cache"}
                </Button>
              </div>
            </div>

            {storage.last_verification && (
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <Badge variant={storage.last_verification.ok ? "emerald" : "rose"}>
                  {storage.last_verification.ok ? "Integrity OK" : "Integrity Failed"}
                </Badge>
                <span className="font-mono-num text-[var(--muted-foreground)]">
                  {storage.last_verification.filename}
                </span>
                <span className="text-[var(--muted-foreground)]">
                  checked {storage.last_verification.checked_at.slice(0, 19).replace("T", " ")} IST
                </span>
              </div>
            )}

            {storage.backups.length > 0 ? (
              <div className="max-h-44 overflow-y-auto divide-y divide-[var(--border)] rounded border border-[var(--border)]">
                {storage.backups.map((b) => (
                  <div key={b.filename} className="flex items-center justify-between px-2.5 py-1.5">
                    <span className="font-mono-num">{b.filename}</span>
                    <div className="flex items-center gap-3">
                      <span className="text-[var(--muted-foreground)] font-mono-num">
                        {(b.size_bytes / (1024 * 1024)).toFixed(2)} MB
                      </span>
                      <a href={`/api/system/backups/${encodeURIComponent(b.filename)}`} download={b.filename}>
                        <Button size="sm" variant="ghost" className="h-6 px-2 text-xs">
                          <Download className="h-3 w-3 mr-1" />
                          Download
                        </Button>
                      </a>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-6 px-2 text-xs text-rose-400 hover:text-rose-300"
                        disabled={deletingBackup === b.filename}
                        onClick={async () => {
                          if (!window.confirm(`Delete backup snapshot ${b.filename}?`)) return;
                          setDeletingBackup(b.filename);
                          onMessage(null);
                          onError(null);
                          try {
                            const res = await deleteNightlyBackup(b.filename);
                            setStorage(res);
                            onMessage(`Deleted snapshot ${res.deleted}.`);
                          } catch (err) {
                            onError(err instanceof Error ? err.message : "Failed to delete snapshot.");
                          } finally {
                            setDeletingBackup(null);
                          }
                        }}
                        title={`Delete ${b.filename}`}
                      >
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-[var(--muted-foreground)]">
                No snapshots found yet. Configure the automated schedule below or run one now.
              </p>
            )}

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setSavingBackupCfg(true);
                onMessage(null);
                onError(null);
                try {
                  const saved = await updateBackupConfig(backupCfg);
                  setBackupCfg(saved);
                  onMessage("Automated backup schedule updated.");
                } catch (err) {
                  onError(err instanceof Error ? err.message : "Failed to save backup schedule.");
                } finally {
                  setSavingBackupCfg(false);
                }
              }}
              className="border-t border-[var(--border)] pt-3 space-y-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="flex items-center gap-2 font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={backupCfg.enabled}
                    onChange={(e) => setBackupCfg({ ...backupCfg, enabled: e.target.checked })}
                  />
                  <span>Enable Automated Scheduled Backups (Gzip .db.gz)</span>
                </label>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={runningBackupNow}
                  onClick={async () => {
                    setRunningBackupNow(true);
                    onMessage(null);
                    onError(null);
                    try {
                      const res = await runBackupNow();
                      setStorage(res);
                      onMessage(`Created snapshot ${res.created}.`);
                    } catch (err) {
                      onError(err instanceof Error ? err.message : "Failed to run backup.");
                    } finally {
                      setRunningBackupNow(false);
                    }
                  }}
                >
                  {runningBackupNow ? "Backing up..." : "Run Backup Now"}
                </Button>
              </div>

              <div className="grid gap-2 sm:grid-cols-5">
                <label className="space-y-1">
                  <span className="text-[11px] text-[var(--muted-foreground)]">Frequency</span>
                  <select
                    value={backupCfg.frequency}
                    onChange={(e) =>
                      setBackupCfg({
                        ...backupCfg,
                        frequency: e.target.value as SystemBackupConfig["frequency"],
                      })
                    }
                    className="h-8 w-full rounded border border-[var(--border)] bg-[var(--card)] px-2"
                  >
                    <option value="DAILY">Daily (IST)</option>
                    <option value="WEEKLY">Weekly (IST)</option>
                    <option value="INTERVAL_HOURS">Every N Hours</option>
                  </select>
                </label>

                {backupCfg.frequency === "INTERVAL_HOURS" ? (
                  <label className="space-y-1">
                    <span className="text-[11px] text-[var(--muted-foreground)]">Interval (Hours)</span>
                    <input
                      type="number"
                      min={1}
                      max={168}
                      value={backupCfg.interval_hours}
                      onChange={(e) =>
                        setBackupCfg({ ...backupCfg, interval_hours: Number(e.target.value || 24) })
                      }
                      className="h-8 w-full rounded border border-[var(--border)] bg-[var(--card)] px-2 font-mono-num"
                    />
                  </label>
                ) : (
                  <>
                    {backupCfg.frequency === "WEEKLY" && (
                      <label className="space-y-1">
                        <span className="text-[11px] text-[var(--muted-foreground)]">Day</span>
                        <select
                          value={backupCfg.day_of_week}
                          onChange={(e) =>
                            setBackupCfg({
                              ...backupCfg,
                              day_of_week: e.target.value as SystemBackupConfig["day_of_week"],
                            })
                          }
                          className="h-8 w-full rounded border border-[var(--border)] bg-[var(--card)] px-2"
                        >
                          <option value="sun">Sunday</option>
                          <option value="mon">Monday</option>
                          <option value="tue">Tuesday</option>
                          <option value="wed">Wednesday</option>
                          <option value="thu">Thursday</option>
                          <option value="fri">Friday</option>
                          <option value="sat">Saturday</option>
                        </select>
                      </label>
                    )}
                    <label className="space-y-1">
                      <span className="text-[11px] text-[var(--muted-foreground)]">Hour (0-23 IST)</span>
                      <input
                        type="number"
                        min={0}
                        max={23}
                        value={backupCfg.hour}
                        onChange={(e) => setBackupCfg({ ...backupCfg, hour: Number(e.target.value || 0) })}
                        className="h-8 w-full rounded border border-[var(--border)] bg-[var(--card)] px-2 font-mono-num"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-[11px] text-[var(--muted-foreground)]">Minute (0-59)</span>
                      <input
                        type="number"
                        min={0}
                        max={59}
                        value={backupCfg.minute}
                        onChange={(e) => setBackupCfg({ ...backupCfg, minute: Number(e.target.value || 0) })}
                        className="h-8 w-full rounded border border-[var(--border)] bg-[var(--card)] px-2 font-mono-num"
                      />
                    </label>
                  </>
                )}

                <label className="space-y-1">
                  <span className="text-[11px] text-[var(--muted-foreground)]">Keep Last (Files)</span>
                  <input
                    type="number"
                    min={1}
                    max={90}
                    value={backupCfg.keep_last}
                    onChange={(e) => setBackupCfg({ ...backupCfg, keep_last: Number(e.target.value || 14) })}
                    className="h-8 w-full rounded border border-[var(--border)] bg-[var(--card)] px-2 font-mono-num"
                  />
                </label>

                <div className="flex items-end">
                  <Button type="submit" size="sm" className="w-full" disabled={savingBackupCfg}>
                    {savingBackupCfg ? "Saving..." : "Save Schedule"}
                  </Button>
                </div>
              </div>
            </form>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
