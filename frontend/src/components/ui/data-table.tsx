"use client";

import * as React from "react";
import {
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
} from "@tanstack/react-table";
import { ArrowUpDown, Download, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface DataTableProps<TData> {
  data: TData[];
  columns: ColumnDef<TData, unknown>[];
  searchPlaceholder?: string;
  exportFilename?: string;
  onRowClick?: (row: TData) => void;
  stickyFirstColumn?: boolean;
}

export function DataTable<TData extends object>({
  data,
  columns,
  searchPlaceholder = "Search rows...",
  exportFilename = "koshx-export.csv",
  onRowClick,
  stickyFirstColumn = false,
}: DataTableProps<TData>) {
  const [sorting, setSorting] = React.useState<SortingState>([]);
  const [globalFilter, setGlobalFilter] = React.useState("");

  const table = useReactTable({
    data,
    columns,
    state: { sorting, globalFilter },
    onSortingChange: setSorting,
    onGlobalFilterChange: setGlobalFilter,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
  });

  const handleExportCsv = () => {
    const rows = table.getFilteredRowModel().rows;
    if (!rows.length) return;
    const firstObj = rows[0].original as Record<string, unknown>;
    const keys = Object.keys(firstObj);
    const escape = (val: unknown) => {
      const raw = val === null || val === undefined ? "" : String(val);
      const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
      return `"${safe.replace(/"/g, '""')}"`;
    };
    const csv = [
      keys.join(","),
      ...rows.map((r) =>
        keys.map((k) => escape((r.original as Record<string, unknown>)[k])).join(","),
      ),
    ].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = exportFilename;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="relative flex-1 min-w-0 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-[var(--muted-foreground)]" />
          <input
            type="text"
            value={globalFilter}
            onChange={(e) => setGlobalFilter(e.target.value)}
            placeholder={searchPlaceholder}
            className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] pl-9 pr-3 text-xs outline-none focus:border-emerald-500"
          />
        </div>
        <Button variant="outline" size="sm" onClick={handleExportCsv} className="shrink-0">
          <Download className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Export CSV</span>
          <span className="sm:hidden">CSV</span>
        </Button>
      </div>

      <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="bg-[var(--muted)]/60 text-[var(--muted-foreground)]">
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id} className="border-b border-[var(--border)]">
                {hg.headers.map((header, idx) => {
                  const meta = header.column.columnDef.meta as { thClassName?: string } | undefined;
                  const isSticky = stickyFirstColumn && idx === 0;
                  return (
                    <th
                      key={header.id}
                      className={cn(
                        meta?.thClassName ?? "whitespace-nowrap px-3 py-2.5 font-medium",
                        isSticky && "sm:sticky sm:left-0 sm:z-10 sm:bg-[var(--card)] sm:border-r sm:border-[var(--border)]/60",
                      )}
                    >
                      {header.isPlaceholder ? null : (
                        <button
                          type="button"
                          onClick={header.column.getToggleSortingHandler()}
                          className="inline-flex items-center gap-1 hover:text-[var(--foreground)] cursor-pointer"
                        >
                          {flexRender(header.column.columnDef.header, header.getContext())}
                          {header.column.getCanSort() && (
                            <ArrowUpDown className="h-3 w-3 opacity-60" />
                          )}
                        </button>
                      )}
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody className="divide-y divide-[var(--border)]">
            {table.getRowModel().rows.length === 0 ? (
              <tr>
                <td
                  colSpan={columns.length}
                  className="px-4 py-8 text-center text-[var(--muted-foreground)]"
                >
                  No matching records.
                </td>
              </tr>
            ) : (
              table.getRowModel().rows.map((row) => (
                <tr
                  key={row.id}
                  onClick={onRowClick ? () => onRowClick(row.original) : undefined}
                  className={
                    onRowClick
                      ? "cursor-pointer transition-colors hover:bg-[var(--muted)]/50"
                      : "transition-colors hover:bg-[var(--muted)]/30"
                  }
                >
                  {row.getVisibleCells().map((cell, idx) => {
                    const meta = cell.column.columnDef.meta as { tdClassName?: string } | undefined;
                    const isSticky = stickyFirstColumn && idx === 0;
                    return (
                      <td
                        key={cell.id}
                        className={cn(
                          meta?.tdClassName ?? "whitespace-nowrap px-3 py-2.5",
                          isSticky && "sm:sticky sm:left-0 sm:z-10 sm:bg-[var(--card)] sm:border-r sm:border-[var(--border)]/60",
                        )}
                      >
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </td>
                    );
                  })}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
