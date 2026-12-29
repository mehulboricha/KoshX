"use client";

import * as React from "react";
import { type ColumnDef } from "@tanstack/react-table";
import { useGlobalFilters } from "@/components/filter-context";
import { AppShell } from "@/components/layout/app-shell";
import { useAppTheme } from "@/components/theme-provider";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DataTable } from "@/components/ui/data-table";
import { fetchLtcgHarvesting, type LtcgHarvestingData } from "@/lib/api";
import { formatDateIN, formatINR } from "@/lib/format";
import { cn } from "@/lib/utils";

export default function LtcgHarvestingPage() {
  const { selectedHolderId } = useGlobalFilters();
  const { privacyMode } = useAppTheme();
  const [data, setData] = React.useState<LtcgHarvestingData | null>(null);

  const load = React.useCallback(async () => {
    try {
      setData(await fetchLtcgHarvesting(selectedHolderId));
    } catch {
      // ignore
    }
  }, [selectedHolderId]);

  React.useEffect(() => {
    load();
  }, [load]);

  const blur = privacyMode ? "privacy-blur" : "";

  type EligRow = LtcgHarvestingData["eligible_lots"][number];
  const eligCols = React.useMemo<ColumnDef<EligRow, unknown>[]>(
    () => [
      { accessorKey: "scheme_name", header: "Scheme" },
      { accessorKey: "holder_name", header: "Holder" },
      { accessorKey: "purchase_date", header: "Purchase Date", cell: ({ getValue }) => formatDateIN(String(getValue())) },
      { accessorKey: "units", header: "Units", cell: ({ getValue }) => <span className={cn("font-mono-num", blur)}>{Number(getValue()).toFixed(3)}</span> },
      { accessorKey: "unrealized_ltcg", header: "Unrealized LTCG", cell: ({ getValue }) => <span className={cn("font-mono-num text-emerald-500", blur)}>{formatINR(Number(getValue()))}</span> },
      {
        accessorKey: "is_elss_locked",
        header: "Status",
        cell: ({ row }) =>
          row.original.is_elss_locked ? (
            <Badge variant="rose">ELSS 3Y Locked ({formatDateIN(row.original.elss_unlock_date)})</Badge>
          ) : (
            <Badge variant="emerald">Redeemable</Badge>
          ),
      },
    ],
    [blur],
  );

  type SugRow = LtcgHarvestingData["harvest_suggestions"][number];
  const sugCols = React.useMemo<ColumnDef<SugRow, unknown>[]>(
    () => [
      { accessorKey: "scheme_name", header: "Scheme" },
      { accessorKey: "holder_name", header: "Holder" },
      { accessorKey: "folio", header: "Folio" },
      { accessorKey: "purchase_date", header: "Lot Date", cell: ({ getValue }) => formatDateIN(String(getValue())) },
      { accessorKey: "units_to_redeem", header: "Units to Redeem", cell: ({ getValue }) => <span className={cn("font-mono-num", blur)}>{Number(getValue()).toFixed(3)}</span> },
      { accessorKey: "redeem_amount", header: "Redeem ₹", cell: ({ getValue }) => <span className={cn("font-mono-num", blur)}>{formatINR(Number(getValue()))}</span> },
      {
        accessorKey: "harvested_ltcg",
        header: "Tax-Free LTCG Harvested",
        cell: ({ getValue }) => <span className={cn("font-mono-num text-emerald-500 font-semibold", blur)}>{formatINR(Number(getValue()))}</span>,
      },
    ],
    [blur],
  );

  type UpcRow = LtcgHarvestingData["upcoming_ltcg_lots"][number];
  const upcCols = React.useMemo<ColumnDef<UpcRow, unknown>[]>(
    () => [
      { accessorKey: "scheme_name", header: "Scheme" },
      { accessorKey: "holder_name", header: "Holder" },
      { accessorKey: "purchase_date", header: "Purchase Date", cell: ({ getValue }) => formatDateIN(String(getValue())) },
      { accessorKey: "ltcg_eligibility_date", header: "Becomes LTCG On", cell: ({ getValue }) => formatDateIN(String(getValue())) },
      {
        accessorKey: "days_until_ltcg",
        header: "Days Left",
        cell: ({ getValue }) => <Badge variant="amber">{String(getValue())}d</Badge>,
      },
      { accessorKey: "units", header: "Units", cell: ({ getValue }) => <span className={cn("font-mono-num", blur)}>{Number(getValue()).toFixed(3)}</span> },
      {
        accessorKey: "unrealized_ltcg",
        header: "Projected Gain",
        cell: ({ getValue }) => <span className={cn("font-mono-num text-emerald-500", blur)}>{formatINR(Number(getValue()))}</span>,
      },
    ],
    [blur],
  );

  return (
    <AppShell onDataMutated={load}>
      <div className="grid grid-cols-2 gap-2.5 sm:gap-4 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-1">
            <CardDescription>{data?.fy ?? "Current FY"} LTCG Exemption</CardDescription>
            <CardTitle className={cn("font-mono-num text-lg sm:text-2xl truncate", blur)}>
              {formatINR(data?.exemption_limit ?? 125000)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-[var(--muted-foreground)]">Sec 112A annual tax-free limit</CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Realized LTCG (Booked in FY)</CardDescription>
            <CardTitle className={cn("font-mono-num text-lg sm:text-2xl truncate", blur)}>
              {formatINR(data?.realized_ltcg_in_fy ?? 0)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-[var(--muted-foreground)]">From redemptions in current FY</CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Remaining Tax-Free Headroom</CardDescription>
            <CardTitle className={cn("font-mono-num text-lg sm:text-2xl text-emerald-500 truncate", blur)}>
              {formatINR(data?.remaining_exemption ?? 0)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-[var(--muted-foreground)]">Available to harvest tax-free</CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Total Eligible LTCG (&gt;12m)</CardDescription>
            <CardTitle className={cn("font-mono-num text-lg sm:text-2xl truncate", blur)}>
              {formatINR(data?.total_eligible_ltcg ?? 0)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-[var(--muted-foreground)]">
            {data?.eligible_lots.length ?? 0} eligible FIFO lots
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Recommended Tax-Free LTCG Harvest Plan</CardTitle>
          <CardDescription>
            Redeem and immediately reinvest to step up cost basis without paying 12.5% LTCG tax
          </CardDescription>
        </CardHeader>
        <CardContent>
          <DataTable
            data={data?.harvest_suggestions ?? []}
            columns={sugCols}
            searchPlaceholder="Search scheme..."
            exportFilename="koshx-ltcg-harvest-plan.csv"
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>All &gt;12 Month LTCG Lots (Including ELSS Lock-In Check)</CardTitle>
          <CardDescription>ELSS funds require 36 calendar months before redemption even after crossing 12 months LTCG</CardDescription>
        </CardHeader>
        <CardContent>
          <DataTable
            data={data?.eligible_lots ?? []}
            columns={eligCols}
            searchPlaceholder="Search eligible lots..."
            exportFilename="koshx-eligible-ltcg-lots.csv"
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Upcoming LTCG Calendar (Next 60 Days)</CardTitle>
          <CardDescription>Lots crossing strictly &gt;12 calendar months anniversary soon</CardDescription>
        </CardHeader>
        <CardContent>
          <DataTable
            data={data?.upcoming_ltcg_lots ?? []}
            columns={upcCols}
            searchPlaceholder="Search upcoming lots..."
            exportFilename="koshx-upcoming-ltcg.csv"
          />
        </CardContent>
      </Card>
    </AppShell>
  );
}
