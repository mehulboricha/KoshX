"use client";

import * as React from "react";
import { type ColumnDef } from "@tanstack/react-table";
import { Check, Pencil, Printer, X } from "lucide-react";
import { useGlobalFilters } from "@/components/filter-context";
import { AppShell } from "@/components/layout/app-shell";
import { useAppTheme } from "@/components/theme-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DataTable } from "@/components/ui/data-table";
import { KpiSkeletonGrid } from "@/components/ui/skeleton";
import { fetchNominees, updateNominee, type NomineesResponse } from "@/lib/api";
import { formatINR } from "@/lib/format";
import { useUrlParam } from "@/lib/url-state";
import { cn } from "@/lib/utils";

type StatusFilter = "ALL" | "MISSING" | "VERIFIED";

function NomineesInner() {
  const { selectedHolderId } = useGlobalFilters();
  const { privacyMode } = useAppTheme();
  const blur = privacyMode ? "privacy-blur" : "";
  const [data, setData] = React.useState<NomineesResponse | null>(null);
  const [drafts, setDrafts] = React.useState<Record<string, string>>({});
  const [editingKey, setEditingKey] = React.useState<string | null>(null);
  const [savingKey, setSavingKey] = React.useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useUrlParam<StatusFilter>("status", "ALL", ["ALL", "MISSING", "VERIFIED"]);

  const load = React.useCallback(async () => {
    try {
      setData(await fetchNominees(selectedHolderId));
    } catch {
      // ignore
    }
  }, [selectedHolderId]);

  React.useEffect(() => {
    load();
  }, [load]);

  const handleAssign = React.useCallback(async (row: NomineesResponse["entries"][number]) => {
    if (row.entity_type === "INSURANCE") return;
    const key = `${row.entity_type}-${row.entity_id}`;
    const name = (drafts[key] ?? "").trim();
    if (!name) return;
    setSavingKey(key);
    try {
      await updateNominee({ entity_type: row.entity_type, entity_id: row.entity_id, nominee_name: name });
      setEditingKey(null);
      await load();
    } finally {
      setSavingKey(null);
    }
  }, [drafts, load]);

  const totalCount = data?.total_count ?? 0;
  const missingCount = data?.missing_count ?? 0;
  const verifiedCount = totalCount - missingCount;

  const filteredEntries = React.useMemo(() => {
    const entries = data?.entries ?? [];
    if (statusFilter === "MISSING") return entries.filter((e) => e.is_missing);
    if (statusFilter === "VERIFIED") return entries.filter((e) => !e.is_missing);
    return entries;
  }, [data?.entries, statusFilter]);

  type NRow = NomineesResponse["entries"][number];
  const cols = React.useMemo<ColumnDef<NRow, unknown>[]>(
    () => [
      {
        accessorKey: "holder_name",
        header: "Holder",
        meta: { tdClassName: "px-3 py-2.5 font-medium whitespace-nowrap" },
      },
      {
        accessorKey: "category",
        header: "Type",
        cell: ({ getValue }) => <Badge variant="outline">{String(getValue())}</Badge>,
      },
      {
        accessorKey: "account_or_folio",
        header: "Account / Folio",
        meta: {
          thClassName: "px-3 py-2.5 font-medium",
          tdClassName: "px-3 py-2.5 whitespace-normal break-words max-w-[360px] leading-snug",
        },
      },
      {
        accessorKey: "value_inr",
        header: "Value at Risk",
        cell: ({ getValue }) => (
          <span className={cn("font-mono-num font-medium", blur)}>
            {formatINR(Number(getValue() ?? 0))}
          </span>
        ),
      },
      {
        accessorKey: "is_missing",
        header: "Nominee Coverage",
        meta: {
          thClassName: "whitespace-nowrap px-3 py-2.5 font-medium",
          tdClassName: "px-3 py-2.5 whitespace-nowrap",
        },
        cell: ({ row }) => {
          const key = `${row.original.entity_type}-${row.original.entity_id}`;
          const isEditing = editingKey === key;
          const isSaving = savingKey === key;

          if (!row.original.is_missing && !isEditing) {
            return (
              <div className="flex items-center gap-2">
                <Badge variant="emerald">{row.original.nominee_name}</Badge>
                <button
                  type="button"
                  title="Edit nominee"
                  onClick={() => {
                    setDrafts((prev) => ({ ...prev, [key]: row.original.nominee_name ?? "" }));
                    setEditingKey(key);
                  }}
                  className="rounded p-1 text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)] cursor-pointer"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          }

          return (
            <div className="flex items-center gap-1.5">
              {row.original.is_missing && <Badge variant="rose">Missing</Badge>}
              <input
                placeholder="Assign nominee..."
                value={drafts[key] ?? ""}
                onChange={(e) => setDrafts((prev) => ({ ...prev, [key]: e.target.value }))}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleAssign(row.original);
                }}
                className="h-7 w-40 rounded border border-[var(--border)] bg-[var(--background)] px-2 text-xs outline-none focus:border-emerald-500"
              />
              <Button
                size="sm"
                variant="outline"
                disabled={isSaving || !(drafts[key] ?? "").trim()}
                onClick={() => handleAssign(row.original)}
                className="h-7 px-2 text-xs"
              >
                <Check className="h-3 w-3" />
                Save
              </Button>
              {isEditing && (
                <button
                  type="button"
                  title="Cancel"
                  onClick={() => setEditingKey(null)}
                  className="rounded p-1 text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)] cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          );
        },
      },
    ],
    [drafts, editingKey, handleAssign, savingKey],
  );

  return (
    <AppShell onDataMutated={load}>
      <div className="grid gap-4 sm:grid-cols-3">
        <button
          type="button"
          onClick={() => setStatusFilter("ALL")}
          className={cn("text-left transition-all cursor-pointer rounded-xl", statusFilter === "ALL" && "ring-1 ring-emerald-500/60")}
        >
          <Card>
            <CardHeader className="pb-2">
              <CardDescription>Tracked Active Accounts &amp; Folios</CardDescription>
              <CardTitle className="font-mono-num text-2xl">{totalCount}</CardTitle>
            </CardHeader>
          </Card>
        </button>
        <button
          type="button"
          onClick={() => setStatusFilter("VERIFIED")}
          className={cn("text-left transition-all cursor-pointer rounded-xl", statusFilter === "VERIFIED" && "ring-1 ring-emerald-500/60")}
        >
          <Card>
            <CardHeader className="pb-2">
              <CardDescription>Nominee Verified</CardDescription>
              <CardTitle className="font-mono-num text-2xl text-emerald-500">{verifiedCount}</CardTitle>
            </CardHeader>
          </Card>
        </button>
        <button
          type="button"
          onClick={() => setStatusFilter("MISSING")}
          className={cn("text-left transition-all cursor-pointer rounded-xl", statusFilter === "MISSING" && "ring-1 ring-rose-500/60")}
        >
          <Card>
            <CardHeader className="pb-2">
              <CardDescription>Missing Nominee (Click to Filter)</CardDescription>
              <CardTitle className="font-mono-num text-2xl text-rose-500">{missingCount}</CardTitle>
              {(data?.total_unassigned_value_inr ?? 0) > 0 && (
                <CardDescription className={cn("font-mono-num text-rose-400", blur)}>
                  {formatINR(data?.total_unassigned_value_inr ?? 0)} unassigned
                </CardDescription>
              )}
            </CardHeader>
          </Card>
        </button>
      </div>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle>Family Nominee Registry &amp; ICE Brief</CardTitle>
              <CardDescription>
                Ranked by value at risk across Bank Accounts, FDs, PPF/EPF, MF/SGB/Equity Folios &amp; Active Insurance Policies.
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => window.print()}
                className="print:hidden"
              >
                <Printer className="h-3.5 w-3.5" />
                Print ICE Brief
              </Button>
              <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5 text-xs print:hidden">
              {(
                [
                  ["ALL", `All (${totalCount})`],
                  ["MISSING", `Missing (${missingCount})`],
                  ["VERIFIED", `Verified (${verifiedCount})`],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setStatusFilter(id)}
                  className={cn(
                    "rounded-md px-2.5 py-1 font-medium transition-colors cursor-pointer",
                    statusFilter === id
                      ? id === "MISSING"
                        ? "bg-rose-500/15 text-rose-400"
                        : "bg-emerald-500/15 text-emerald-400"
                      : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
                  )}
                >
                  {label}
                </button>
              ))}
              </div>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <DataTable
            data={filteredEntries}
            columns={cols}
            searchPlaceholder="Search holder, account, or nominee..."
            exportFilename="koshx-nominees.csv"
            stickyFirstColumn
          />
        </CardContent>
      </Card>
    </AppShell>
  );
}

export default function NomineesPage() {
  return (
    <React.Suspense fallback={<AppShell><KpiSkeletonGrid /></AppShell>}>
      <NomineesInner />
    </React.Suspense>
  );
}
