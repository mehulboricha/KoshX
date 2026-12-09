"use client";

import * as React from "react";
import { type ColumnDef } from "@tanstack/react-table";
import { useGlobalFilters } from "@/components/filter-context";
import { AppShell } from "@/components/layout/app-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DataTable } from "@/components/ui/data-table";
import { fetchNominees, updateNominee, type NomineesResponse } from "@/lib/api";

export default function NomineesPage() {
  const { selectedHolderId } = useGlobalFilters();
  const [data, setData] = React.useState<NomineesResponse | null>(null);
  const [drafts, setDrafts] = React.useState<Record<string, string>>({});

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

  const handleAssign = async (row: NomineesResponse["entries"][number]) => {
    const key = `${row.entity_type}-${row.entity_id}`;
    const name = drafts[key]?.trim();
    if (!name) return;
    await updateNominee({ entity_type: row.entity_type, entity_id: row.entity_id, nominee_name: name });
    await load();
  };

  type NRow = NomineesResponse["entries"][number];
  const cols = React.useMemo<ColumnDef<NRow, unknown>[]>(
    () => [
      { accessorKey: "holder_name", header: "Holder" },
      { accessorKey: "category", header: "Asset / Account Type", cell: ({ getValue }) => <Badge variant="outline">{String(getValue())}</Badge> },
      { accessorKey: "account_or_folio", header: "Account / Folio" },
      {
        accessorKey: "nominee_name",
        header: "Nominee Coverage",
        cell: ({ row }) => {
          const key = `${row.original.entity_type}-${row.original.entity_id}`;
          if (!row.original.is_missing) {
            return <Badge variant="emerald">{row.original.nominee_name}</Badge>;
          }
          return (
            <div className="flex items-center gap-1.5">
              <Badge variant="rose">Missing</Badge>
              <input
                placeholder="Assign nominee..."
                value={drafts[key] ?? ""}
                onChange={(e) => setDrafts({ ...drafts, [key]: e.target.value })}
                className="h-7 w-36 rounded border border-[var(--border)] bg-[var(--background)] px-2 text-xs"
              />
              <Button size="sm" variant="outline" onClick={() => handleAssign(row.original)}>Save</Button>
            </div>
          );
        },
      },
    ],
    [drafts],
  );

  return (
    <AppShell onDataMutated={load}>
      <div className="grid gap-4 sm:grid-cols-3">
        <Card><CardHeader className="pb-1"><CardDescription>Tracked Accounts &amp; Folios</CardDescription><CardTitle className="font-mono-num text-2xl">{data?.total_count ?? 0}</CardTitle></CardHeader></Card>
        <Card><CardHeader className="pb-1"><CardDescription>Nominee Verified</CardDescription><CardTitle className="font-mono-num text-2xl text-emerald-500">{(data?.total_count ?? 0) - (data?.missing_count ?? 0)}</CardTitle></CardHeader></Card>
        <Card><CardHeader className="pb-1"><CardDescription>Missing Nominee</CardDescription><CardTitle className="font-mono-num text-2xl text-rose-500">{data?.missing_count ?? 0}</CardTitle></CardHeader></Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Family Nominee Registry Matrix</CardTitle>
          <CardDescription>Audit and assign nominees across Bank Accounts, Fixed Deposits, PPF/EPF, and Mutual Fund / SGB / NPS Folios</CardDescription>
        </CardHeader>
        <CardContent>
          <DataTable data={data?.entries ?? []} columns={cols} searchPlaceholder="Search holder, account, or nominee..." exportFilename="koshx-nominees.csv" />
        </CardContent>
      </Card>
    </AppShell>
  );
}
