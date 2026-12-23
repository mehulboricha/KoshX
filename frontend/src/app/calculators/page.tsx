"use client";

import * as React from "react";
import {
  ArrowDownUp,
  Calculator,
  Coins,
  CreditCard,
  Download,
  Home,
  Landmark,
  Repeat,
  Scale,
  TrendingUp,
} from "lucide-react";
import type * as echarts from "echarts";
import { EChartBox } from "@/components/charts/echart-box";
import { AppShell } from "@/components/layout/app-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  calculateIdcw,
  calculateLoan,
  calculateLumpsum,
  calculateSip,
  calculateSwp,
  compareBuyVsRent,
  compareSwpVsLoan,
  type SwpLoanTaxMode,
} from "@/lib/calculators";
import { formatINR, formatINRCompact, formatPercent } from "@/lib/format";
import { useUrlParam } from "@/lib/url-state";
import { cn } from "@/lib/utils";

type TabId = "lumpsum" | "sip" | "swp" | "idcw" | "loan" | "swp-vs-loan" | "buy-vs-rent";

const TABS: { id: TabId; label: string; icon: React.ElementType; tag?: string }[] = [
  { id: "lumpsum", label: "Lumpsum", icon: Landmark },
  { id: "sip", label: "SIP (+ Lumpsum)", icon: TrendingUp },
  { id: "swp", label: "SWP & Ledger", icon: Repeat },
  { id: "idcw", label: "IDCW vs Growth", icon: Coins },
  { id: "loan", label: "Loan EMI", icon: CreditCard },
  { id: "swp-vs-loan", label: "SWP vs Loan", icon: Scale, tag: "Strategy" },
  { id: "buy-vs-rent", label: "Home vs Rent", icon: Home, tag: "Strategy" },
];

function downloadCsv(filename: string, headers: string[], rows: (string | number)[][]) {
  const esc = (v: string | number) => {
    const raw = String(v);
    const s = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = [headers.map(esc).join(","), ...rows.map((r) => r.map(esc).join(","))].join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function NumField({
  label,
  value,
  onChange,
  step = "any",
  min = 0,
  max,
  suffix,
  hint,
}: {
  label: string;
  value: number;
  onChange: (n: number) => void;
  step?: string | number;
  min?: number;
  max?: number;
  suffix?: string;
  hint?: string;
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <label className="text-[11px] font-medium text-[var(--muted-foreground)]">{label}</label>
        {hint && <span className="text-[10px] font-mono-num text-[var(--muted-foreground)]">{hint}</span>}
      </div>
      <div className="relative flex items-center">
        <input
          type="number"
          step={step}
          min={min}
          max={max}
          value={Number.isFinite(value) ? value : 0}
          onChange={(e) => {
            const parsed = Number(e.target.value);
            onChange(Number.isFinite(parsed) ? parsed : 0);
          }}
          className={cn(
            "h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-sm font-mono-num tabular-nums outline-none focus:border-emerald-500",
            suffix && "pr-12",
          )}
        />
        {suffix && (
          <span className="pointer-events-none absolute right-3 text-xs text-[var(--muted-foreground)]">
            {suffix}
          </span>
        )}
      </div>
    </div>
  );
}

function MetricCard({
  label,
  value,
  sub,
  tone = "neutral",
}: {
  label: string;
  value: string;
  sub?: string;
  tone?: "neutral" | "emerald" | "rose" | "amber";
}) {
  const toneClass =
    tone === "emerald"
      ? "text-emerald-500"
      : tone === "rose"
        ? "text-rose-500"
        : tone === "amber"
          ? "text-amber-500"
          : "text-[var(--foreground)]";
  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--background)]/60 p-3.5">
      <p className="text-[11px] text-[var(--muted-foreground)]">{label}</p>
      <p className={cn("mt-1 text-lg font-semibold font-mono-num tabular-nums", toneClass)}>{value}</p>
      {sub && <p className="mt-0.5 text-[11px] text-[var(--muted-foreground)] font-mono-num">{sub}</p>}
    </div>
  );
}

function CalculatorsInner() {
  const [tab, setTab] = useUrlParam<TabId>("tab", "swp-vs-loan", [
    "lumpsum",
    "sip",
    "swp",
    "idcw",
    "loan",
    "swp-vs-loan",
    "buy-vs-rent",
  ]);

  // 1. Lumpsum state
  const [lsPrincipal, setLsPrincipal] = React.useState(500000);
  const [lsRate, setLsRate] = React.useState(12);
  const [lsYears, setLsYears] = React.useState(10);
  const [lsFreq, setLsFreq] = React.useState(12);
  const [lsInflation, setLsInflation] = React.useState(6);

  // 2. SIP (+ optional Lumpsum Before SIP matching user sheet) state
  const [sipLumpsum, setSipLumpsum] = React.useState(1000);
  const [sipMonthly, setSipMonthly] = React.useState(5000);
  const [sipRate, setSipRate] = React.useState(12);
  const [sipYears, setSipYears] = React.useState(10);
  const [sipStepUp, setSipStepUp] = React.useState(0);
  const [sipAtStart, setSipAtStart] = React.useState(true);
  const [sipInflation, setSipInflation] = React.useState(0);

  // 3. SWP (+ Ledger) state — defaults match user spreadsheet screenshot
  const [swpInitial, setSwpInitial] = React.useState(1000000);
  const [swpRate, setSwpRate] = React.useState(18);
  const [swpWithdrawal, setSwpWithdrawal] = React.useState(31707);
  const [swpMonths, setSwpMonths] = React.useState(36);
  const [swpStepUp, setSwpStepUp] = React.useState(0);
  const [swpTaxPct, setSwpTaxPct] = React.useState(0);

  // 4. IDCW state — defaults match user spreadsheet screenshot
  const [idcwInitial, setIdcwInitial] = React.useState(1000000);
  const [idcwGrowthRate, setIdcwGrowthRate] = React.useState(12);
  const [idcwYield, setIdcwYield] = React.useState(7);
  const [idcwYears, setIdcwYears] = React.useState(10);
  const [idcwTaxSlab, setIdcwTaxSlab] = React.useState(30);

  // 5. Loan EMI state
  const [loanPrincipal, setLoanPrincipal] = React.useState(1000000);
  const [loanRate, setLoanRate] = React.useState(8.8);
  const [loanMonths, setLoanMonths] = React.useState(36);
  const [loanExtraEmi, setLoanExtraEmi] = React.useState(0);
  const [loanAnnualPrepay, setLoanAnnualPrepay] = React.useState(0);

  // 6. SWP vs Loan Comparator state
  const [cmpAssetCost, setCmpAssetCost] = React.useState(1000000);
  const [cmpCapital, setCmpCapital] = React.useState(1000000);
  const [cmpDownPct, setCmpDownPct] = React.useState(0);
  const [cmpLoanRate, setCmpLoanRate] = React.useState(8.8);
  const [cmpTenureMonths, setCmpTenureMonths] = React.useState(36);
  const [cmpSwpReturn, setCmpSwpReturn] = React.useState(18);
  const [cmpProcFee, setCmpProcFee] = React.useState(0);
  const [cmpTaxMode, setCmpTaxMode] = React.useState<SwpLoanTaxMode>("PRE_TAX");
  const [cmpSlabPct, setCmpSlabPct] = React.useState(30);

  // 7. Buy Home (Loan) vs Rent + Invest state
  const [brPropertyPrice, setBrPropertyPrice] = React.useState(10000000);
  const [brDownPct, setBrDownPct] = React.useState(20);
  const [brStampPct, setBrStampPct] = React.useState(7);
  const [brInterior, setBrInterior] = React.useState(500000);
  const [brLoanRate, setBrLoanRate] = React.useState(8.5);
  const [brLoanYears, setBrLoanYears] = React.useState(20);
  const [brAppreciation, setBrAppreciation] = React.useState(6.5);
  const [brRent, setBrRent] = React.useState(30000);
  const [brRentEsc, setBrRentEsc] = React.useState(6);
  const [brDepositMonths, setBrDepositMonths] = React.useState(6);
  const [brMaint, setBrMaint] = React.useState(5000);
  const [brInvReturn, setBrInvReturn] = React.useState(12);
  const [brHorizonYears, setBrHorizonYears] = React.useState(20);
  const [brInflation, setBrInflation] = React.useState(6);
  const [brExitTax, setBrExitTax] = React.useState(true);
  const [brSec24b, setBrSec24b] = React.useState(false);
  const [brSlabPct, setBrSlabPct] = React.useState(30);
  const [brChartMode, setBrChartMode] = React.useState<"WEALTH" | "OUTFLOW">("WEALTH");

  // Computed outputs
  const lsRes = React.useMemo(
    () =>
      calculateLumpsum({
        principal: lsPrincipal,
        annualRatePct: lsRate,
        years: lsYears,
        compoundingPerYear: lsFreq,
        inflationPct: lsInflation,
      }),
    [lsPrincipal, lsRate, lsYears, lsFreq, lsInflation],
  );

  const sipRes = React.useMemo(
    () =>
      calculateSip({
        initialLumpsum: sipLumpsum,
        monthlySip: sipMonthly,
        annualRatePct: sipRate,
        years: sipYears,
        stepUpPct: sipStepUp,
        investAtStart: sipAtStart,
        inflationPct: sipInflation,
      }),
    [sipLumpsum, sipMonthly, sipRate, sipYears, sipStepUp, sipAtStart, sipInflation],
  );

  const swpRes = React.useMemo(
    () =>
      calculateSwp({
        initialInvestment: swpInitial,
        annualRatePct: swpRate,
        monthlyWithdrawal: swpWithdrawal,
        months: swpMonths,
        stepUpPct: swpStepUp,
        taxPct: swpTaxPct,
      }),
    [swpInitial, swpRate, swpWithdrawal, swpMonths, swpStepUp, swpTaxPct],
  );

  const idcwRes = React.useMemo(
    () =>
      calculateIdcw({
        initialInvestment: idcwInitial,
        growthReturnPct: idcwGrowthRate,
        idcwYieldPct: idcwYield,
        years: idcwYears,
        taxSlabPct: idcwTaxSlab,
      }),
    [idcwInitial, idcwGrowthRate, idcwYield, idcwYears, idcwTaxSlab],
  );

  const loanRes = React.useMemo(
    () =>
      calculateLoan({
        principal: loanPrincipal,
        annualRatePct: loanRate,
        tenureMonths: loanMonths,
        extraMonthlyEmi: loanExtraEmi,
        annualPrepayment: loanAnnualPrepay,
      }),
    [loanPrincipal, loanRate, loanMonths, loanExtraEmi, loanAnnualPrepay],
  );

  const cmpRes = React.useMemo(
    () =>
      compareSwpVsLoan({
        assetCost: cmpAssetCost,
        availableCapital: cmpCapital,
        downPaymentPct: cmpDownPct,
        loanRatePct: cmpLoanRate,
        tenureMonths: cmpTenureMonths,
        swpReturnPct: cmpSwpReturn,
        processingFee: cmpProcFee,
        taxMode: cmpTaxMode,
        slabTaxPct: cmpSlabPct,
      }),
    [
      cmpAssetCost,
      cmpCapital,
      cmpDownPct,
      cmpLoanRate,
      cmpTenureMonths,
      cmpSwpReturn,
      cmpProcFee,
      cmpTaxMode,
      cmpSlabPct,
    ],
  );

  const brRes = React.useMemo(
    () =>
      compareBuyVsRent({
        propertyPrice: brPropertyPrice,
        downPaymentPct: brDownPct,
        stampDutyPct: brStampPct,
        interiorAndClosingCost: brInterior,
        loanRatePct: brLoanRate,
        loanTenureYears: brLoanYears,
        propertyAppreciationPct: brAppreciation,
        monthlyRent: brRent,
        rentEscalationPct: brRentEsc,
        securityDepositMonths: brDepositMonths,
        monthlyMaintenance: brMaint,
        investmentReturnPct: brInvReturn,
        horizonYears: brHorizonYears,
        inflationPct: brInflation,
        includeExitTaxAndBrokerage: brExitTax,
        useOldRegimeSec24b: brSec24b,
        marginalTaxSlabPct: brSlabPct,
      }),
    [
      brPropertyPrice,
      brDownPct,
      brStampPct,
      brInterior,
      brLoanRate,
      brLoanYears,
      brAppreciation,
      brRent,
      brRentEsc,
      brDepositMonths,
      brMaint,
      brInvReturn,
      brHorizonYears,
      brInflation,
      brExitTax,
      brSec24b,
      brSlabPct,
    ],
  );

  // Chart options
  const lsChartOption = React.useMemo<echarts.EChartsOption>(() => {
    return {
      tooltip: { trigger: "axis" },
      legend: { bottom: 0, textStyle: { fontSize: 11 } },
      grid: { left: 64, right: 18, top: 20, bottom: 42 },
      xAxis: { type: "category", data: lsRes.schedule.map((r) => `Yr ${r.year}`) },
      yAxis: {
        type: "value",
        axisLabel: { formatter: (v: number) => formatINRCompact(v) },
      },
      series: [
        {
          name: "Principal Invested",
          type: "line",
          data: lsRes.schedule.map((r) => Math.round(r.invested)),
          lineStyle: { type: "dashed", color: "#94a3b8" },
          itemStyle: { color: "#94a3b8" },
          symbol: "none",
        },
        {
          name: "Nominal Value",
          type: "line",
          smooth: true,
          areaStyle: { opacity: 0.18 },
          data: lsRes.schedule.map((r) => Math.round(r.closingBalance)),
          itemStyle: { color: "#10b981" },
          symbol: "none",
        },
        ...(lsInflation > 0
          ? [
              {
                name: `Inflation-Adj (${lsInflation}%)`,
                type: "line" as const,
                smooth: true,
                data: lsRes.schedule.map((r) => Math.round(r.realBalance)),
                itemStyle: { color: "#f59e0b" },
                symbol: "none",
              },
            ]
          : []),
      ],
    };
  }, [lsRes, lsInflation]);

  const sipChartOption = React.useMemo<echarts.EChartsOption>(() => {
    return {
      tooltip: { trigger: "axis" },
      legend: { bottom: 0, textStyle: { fontSize: 11 } },
      grid: { left: 64, right: 18, top: 20, bottom: 42 },
      xAxis: { type: "category", data: sipRes.schedule.map((r) => `Yr ${r.year}`) },
      yAxis: {
        type: "value",
        axisLabel: { formatter: (v: number) => formatINRCompact(v) },
      },
      series: [
        {
          name: "Total Invested",
          type: "bar",
          stack: "wealth",
          data: sipRes.schedule.map((r) => Math.round(r.cumulativeInvested)),
          itemStyle: { color: "#64748b" },
        },
        {
          name: "Est. Wealth Gain",
          type: "bar",
          stack: "wealth",
          data: sipRes.schedule.map((r) => Math.max(0, Math.round(r.closingBalance - r.cumulativeInvested))),
          itemStyle: { color: "#10b981" },
        },
      ],
    };
  }, [sipRes]);

  const swpChartOption = React.useMemo<echarts.EChartsOption>(() => {
    return {
      tooltip: { trigger: "axis" },
      legend: { bottom: 0, textStyle: { fontSize: 11 } },
      grid: { left: 64, right: 18, top: 20, bottom: 42 },
      xAxis: { type: "category", data: swpRes.ledger.map((r) => `M${r.month}`) },
      yAxis: {
        type: "value",
        axisLabel: { formatter: (v: number) => formatINRCompact(v) },
      },
      series: [
        {
          name: "Corpus Balance",
          type: "line",
          smooth: true,
          areaStyle: { opacity: 0.18 },
          data: swpRes.ledger.map((r) => Math.round(r.closingBalance)),
          itemStyle: { color: "#10b981" },
          symbol: "none",
        },
        {
          name: "Cumulative Withdrawn",
          type: "line",
          smooth: true,
          data: swpRes.ledger.map((r) => Math.round(r.cumulativeWithdrawn)),
          itemStyle: { color: "#f59e0b" },
          symbol: "none",
        },
        {
          name: "Cumulative Interest",
          type: "line",
          smooth: true,
          lineStyle: { type: "dashed" },
          data: swpRes.ledger.map((r) => Math.round(r.cumulativeInterest)),
          itemStyle: { color: "#38bdf8" },
          symbol: "none",
        },
      ],
    };
  }, [swpRes]);

  const idcwChartOption = React.useMemo<echarts.EChartsOption>(() => {
    return {
      tooltip: { trigger: "axis" },
      legend: { bottom: 0, textStyle: { fontSize: 11 } },
      grid: { left: 64, right: 18, top: 20, bottom: 42 },
      xAxis: { type: "category", data: idcwRes.schedule.map((r) => `Yr ${r.year}`) },
      yAxis: {
        type: "value",
        axisLabel: { formatter: (v: number) => formatINRCompact(v) },
      },
      series: [
        {
          name: "Growth / Reinvest Value",
          type: "line",
          smooth: true,
          areaStyle: { opacity: 0.15 },
          data: idcwRes.schedule.map((r) => Math.round(r.reinvestCorpus)),
          itemStyle: { color: "#10b981" },
          symbol: "none",
        },
        {
          name: "IDCW Corpus + Payouts Received",
          type: "line",
          smooth: true,
          data: idcwRes.schedule.map((r) => Math.round(r.payoutTotalWealth)),
          itemStyle: { color: "#38bdf8" },
          symbol: "none",
        },
        {
          name: "IDCW Remaining Corpus Only",
          type: "line",
          smooth: true,
          lineStyle: { type: "dashed" },
          data: idcwRes.schedule.map((r) => Math.round(r.payoutCorpus)),
          itemStyle: { color: "#f59e0b" },
          symbol: "none",
        },
      ],
    };
  }, [idcwRes]);

  const loanChartOption = React.useMemo<echarts.EChartsOption>(() => {
    return {
      tooltip: { trigger: "axis" },
      legend: { bottom: 0, textStyle: { fontSize: 11 } },
      grid: { left: 64, right: 18, top: 20, bottom: 42 },
      xAxis: { type: "category", data: loanRes.schedule.map((r) => `M${r.month}`) },
      yAxis: {
        type: "value",
        axisLabel: { formatter: (v: number) => formatINRCompact(v) },
      },
      series: [
        {
          name: "Outstanding Principal",
          type: "line",
          smooth: true,
          areaStyle: { opacity: 0.15 },
          data: loanRes.schedule.map((r) => Math.round(r.closingBalance)),
          itemStyle: { color: "#f43f5e" },
          symbol: "none",
        },
        {
          name: "Monthly Principal Paid",
          type: "bar",
          data: loanRes.schedule.map((r) => Math.round(r.principalPaid + r.extraPaid)),
          itemStyle: { color: "#10b981" },
        },
        {
          name: "Monthly Interest Paid",
          type: "bar",
          data: loanRes.schedule.map((r) => Math.round(r.interestPaid)),
          itemStyle: { color: "#f59e0b" },
        },
      ],
    };
  }, [loanRes]);

  const cmpChartOption = React.useMemo<echarts.EChartsOption>(() => {
    return {
      tooltip: { trigger: "axis" },
      legend: { bottom: 0, textStyle: { fontSize: 11 } },
      grid: { left: 64, right: 18, top: 20, bottom: 42 },
      xAxis: { type: "category", data: cmpRes.ledger.map((r) => `M${r.month}`) },
      yAxis: {
        type: "value",
        axisLabel: { formatter: (v: number) => formatINRCompact(v) },
      },
      series: [
        {
          name: "SWP Corpus Balance",
          type: "line",
          smooth: true,
          areaStyle: { opacity: 0.16 },
          data: cmpRes.ledger.map((r) => Math.round(r.swpClosing)),
          itemStyle: { color: "#10b981" },
          symbol: "none",
        },
        {
          name: "Remaining Loan Principal",
          type: "line",
          smooth: true,
          areaStyle: { opacity: 0.12 },
          data: cmpRes.ledger.map((r) => Math.round(r.loanClosing)),
          itemStyle: { color: "#f43f5e" },
          symbol: "none",
        },
        {
          name: "Net Surplus (SWP − Loan)",
          type: "line",
          smooth: true,
          lineStyle: { type: "dashed" },
          data: cmpRes.ledger.map((r) => Math.round(r.netPosition)),
          itemStyle: { color: "#38bdf8" },
          symbol: "none",
        },
      ],
    };
  }, [cmpRes]);

  const brChartOption = React.useMemo<echarts.EChartsOption>(() => {
    const labels = brRes.schedule.map((r) => `Yr ${r.year}`);
    if (brChartMode === "OUTFLOW") {
      return {
        tooltip: { trigger: "axis" },
        legend: { bottom: 0, textStyle: { fontSize: 11 } },
        grid: { left: 64, right: 18, top: 20, bottom: 42 },
        xAxis: { type: "category", data: labels },
        yAxis: {
          type: "value",
          axisLabel: { formatter: (v: number) => formatINRCompact(v) },
        },
        series: [
          {
            name: "Buy Monthly Outflow (Net EMI + Maint)",
            type: "line",
            smooth: true,
            areaStyle: { opacity: 0.14 },
            data: brRes.schedule.map((r) => Math.round(r.monthlyBuyOutflowEnd)),
            itemStyle: { color: "#10b981" },
            symbol: "none",
          },
          {
            name: "Monthly Rent (Escalating)",
            type: "line",
            smooth: true,
            areaStyle: { opacity: 0.14 },
            data: brRes.schedule.map((r) => Math.round(r.monthlyRentOutflowEnd)),
            itemStyle: { color: "#f59e0b" },
            symbol: "none",
          },
        ],
      };
    }
    return {
      tooltip: { trigger: "axis" },
      legend: { bottom: 0, textStyle: { fontSize: 11 } },
      grid: { left: 64, right: 18, top: 20, bottom: 42 },
      xAxis: { type: "category", data: labels },
      yAxis: {
        type: "value",
        axisLabel: { formatter: (v: number) => formatINRCompact(v) },
      },
      series: [
        {
          name: "Buy Home Net Worth",
          type: "line",
          smooth: true,
          areaStyle: { opacity: 0.15 },
          data: brRes.schedule.map((r) => Math.round(r.buyerEvalWealth)),
          itemStyle: { color: "#10b981" },
          symbol: "none",
        },
        {
          name: "Rent + Invest Net Worth",
          type: "line",
          smooth: true,
          areaStyle: { opacity: 0.15 },
          data: brRes.schedule.map((r) => Math.round(r.renterEvalWealth)),
          itemStyle: { color: "#f59e0b" },
          symbol: "none",
        },
        {
          name: "Buy Advantage (Buy − Rent)",
          type: "line",
          smooth: true,
          lineStyle: { type: "dashed" },
          data: brRes.schedule.map((r) => Math.round(r.netAdvantageBuy)),
          itemStyle: { color: "#38bdf8" },
          symbol: "none",
        },
      ],
    };
  }, [brRes, brChartMode]);

  return (
    <AppShell>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Calculator className="h-5 w-5 text-emerald-500" />
            <h1 className="text-xl font-semibold tracking-tight">Wealth & Arbitrage Calculators</h1>
          </div>
          <p className="text-xs text-[var(--muted-foreground)] mt-0.5">
            Lumpsum, SIP, SWP with monthly ledger, IDCW vs Growth, Loan EMI, and Capital-in-Hand SWP vs Loan analysis.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--card)] p-1">
          {TABS.map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={cn(
                  "flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer",
                  active
                    ? "bg-emerald-500/15 text-emerald-500"
                    : "text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--muted)]/50",
                )}
              >
                <Icon className="h-3.5 w-3.5" />
                {t.label}
                {t.tag && (
                  <span className="rounded bg-amber-500/15 px-1 py-0.5 text-[9px] font-semibold text-amber-500">
                    {t.tag}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* 1. LUMPSUM */}
      {tab === "lumpsum" && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <Card className="lg:col-span-4">
            <CardHeader>
              <CardTitle>Lumpsum Calculator</CardTitle>
              <CardDescription>One-time investment compounding with inflation lens</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <NumField label="Investment Amount" value={lsPrincipal} onChange={setLsPrincipal} suffix="₹" />
              <NumField label="Expected Annual Return" value={lsRate} onChange={setLsRate} step={0.25} suffix="%" />
              <NumField label="Investment Period (Years)" value={lsYears} onChange={setLsYears} max={60} suffix="Yrs" />
              <div className="space-y-1">
                <label className="text-[11px] font-medium text-[var(--muted-foreground)]">Compounding Frequency</label>
                <select
                  value={lsFreq}
                  onChange={(e) => setLsFreq(Number(e.target.value))}
                  className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-sm outline-none focus:border-emerald-500"
                >
                  <option value={12}>Monthly (12/yr)</option>
                  <option value={4}>Quarterly (4/yr)</option>
                  <option value={2}>Half-Yearly (2/yr)</option>
                  <option value={1}>Annual (1/yr)</option>
                </select>
              </div>
              <NumField
                label="Expected Inflation (for Real Value)"
                value={lsInflation}
                onChange={setLsInflation}
                step={0.5}
                suffix="%"
              />
            </CardContent>
          </Card>

          <div className="lg:col-span-8 space-y-5">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <MetricCard label="Invested Amount" value={formatINR(lsRes.invested)} />
              <MetricCard
                label="Estimated Future Value"
                value={formatINR(Math.round(lsRes.futureValue))}
                sub={formatINRCompact(lsRes.futureValue)}
                tone="emerald"
              />
              <MetricCard
                label="Est. Wealth Gained"
                value={formatINR(Math.round(lsRes.wealthGained))}
                sub={formatPercent(lsRes.absoluteReturnPct, 1, true)}
                tone="emerald"
              />
              <MetricCard
                label="Inflation-Adj Value"
                value={formatINR(Math.round(lsRes.realFutureValue))}
                sub={lsInflation > 0 ? `@ ${lsInflation}% p.a.` : "No inflation"}
                tone="amber"
              />
            </div>

            <Card>
              <CardHeader>
                <CardTitle>Compounding Trajectory</CardTitle>
              </CardHeader>
              <CardContent>
                <EChartBox option={lsChartOption} height={300} />
              </CardContent>
            </Card>
          </div>
        </div>
      )}

      {/* 2. SIP (+ Lumpsum Before SIP) */}
      {tab === "sip" && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <Card className="lg:col-span-4">
            <CardHeader>
              <CardTitle>Lumpsum / SIP Calculator</CardTitle>
              <CardDescription>Matches monthly annuity-due SIP compounding (Monthly RoR = Annual / 12)</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3.5">
              <NumField label="Lumpsum Before SIP (Optional)" value={sipLumpsum} onChange={setSipLumpsum} suffix="₹" />
              <NumField label="Monthly Investment (SIP)" value={sipMonthly} onChange={setSipMonthly} suffix="₹" />
              <NumField
                label="Expected Annual Return"
                value={sipRate}
                onChange={setSipRate}
                step={0.25}
                suffix="%"
                hint={`Monthly ${(sipRate / 12).toFixed(2)}%`}
              />
              <NumField
                label="Investment Period (Years)"
                value={sipYears}
                onChange={setSipYears}
                max={50}
                suffix="Yrs"
                hint={`${sipRes.totalMonths} months`}
              />
              <NumField label="Annual SIP Step-Up" value={sipStepUp} onChange={setSipStepUp} step={1} suffix="%" />
              <NumField label="Inflation (Real Value)" value={sipInflation} onChange={setSipInflation} step={0.5} suffix="%" />
              <label className="flex items-center gap-2 text-xs text-[var(--muted-foreground)] cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={sipAtStart}
                  onChange={(e) => setSipAtStart(e.target.checked)}
                  className="accent-emerald-500"
                />
                Invest at start of each month (Annuity Due)
              </label>
            </CardContent>
          </Card>

          <div className="lg:col-span-8 space-y-5">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <MetricCard label="Total Invested Amount" value={formatINR(Math.round(sipRes.totalInvested))} />
              <MetricCard
                label="Estimated Future Value"
                value={formatINR(Math.round(sipRes.futureValue))}
                sub={formatINRCompact(sipRes.futureValue)}
                tone="emerald"
              />
              <MetricCard
                label="Est. Returns"
                value={formatINR(Math.round(sipRes.wealthGained))}
                sub={formatPercent(sipRes.absoluteReturnPct, 1, true)}
                tone="emerald"
              />
              <MetricCard
                label={sipInflation > 0 ? "Inflation-Adj Value" : "Monthly RoR"}
                value={
                  sipInflation > 0
                    ? formatINR(Math.round(sipRes.realFutureValue))
                    : `${sipRes.monthlyRatePct.toFixed(2)}%`
                }
                sub={sipInflation > 0 ? `@ ${sipInflation}% inflation` : `${sipRes.totalMonths} months`}
                tone="amber"
              />
            </div>

            <Card>
              <CardHeader>
                <CardTitle>Invested Principal vs. Compounded Wealth</CardTitle>
              </CardHeader>
              <CardContent>
                <EChartBox option={sipChartOption} height={300} />
              </CardContent>
            </Card>
          </div>
        </div>
      )}

      {/* 3. SWP WITH LEDGER */}
      {tab === "swp" && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <Card className="lg:col-span-4">
              <CardHeader>
                <CardTitle>SWP Calculator</CardTitle>
                <CardDescription>Systematic Withdrawal Plan with month-by-month ledger</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3.5">
                <NumField label="Initial Investment" value={swpInitial} onChange={setSwpInitial} suffix="₹" />
                <NumField
                  label="Expected Annual Return"
                  value={swpRate}
                  onChange={setSwpRate}
                  step={0.25}
                  suffix="%"
                  hint={`Monthly ${(swpRate / 12).toFixed(2)}%`}
                />
                <NumField label="Monthly Withdrawal" value={swpWithdrawal} onChange={setSwpWithdrawal} suffix="₹" />
                <NumField label="Number of Months" value={swpMonths} onChange={setSwpMonths} max={600} suffix="Mo" />
                <NumField
                  label="Annual Withdrawal Step-Up"
                  value={swpStepUp}
                  onChange={setSwpStepUp}
                  step={1}
                  suffix="%"
                />
                <NumField
                  label="Est. Tax Rate on Gain Portion"
                  value={swpTaxPct}
                  onChange={setSwpTaxPct}
                  step={0.5}
                  suffix="%"
                />
                <Button
                  variant="outline"
                  size="sm"
                  className="w-full"
                  onClick={() => {
                    setCmpCapital(swpInitial);
                    setCmpAssetCost(swpInitial);
                    setCmpSwpReturn(swpRate);
                    setCmpTenureMonths(swpMonths);
                    setTab("swp-vs-loan");
                  }}
                >
                  <ArrowDownUp className="h-3.5 w-3.5" />
                  Compare Against a Loan
                </Button>
              </CardContent>
            </Card>

            <div className="lg:col-span-8 space-y-5">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <MetricCard
                  label="Closing Balance"
                  value={formatINR(Math.round(swpRes.closingBalance))}
                  sub={
                    swpRes.depletedMonth
                      ? `Depleted in Month ${swpRes.depletedMonth}`
                      : swpRes.sustainabilityMonths === null
                        ? "Perpetual (50+ yrs)"
                        : `Lasts ~${swpRes.sustainabilityMonths} months`
                  }
                  tone={swpRes.depletedMonth ? "rose" : "emerald"}
                />
                <MetricCard
                  label="Total Withdrawn"
                  value={formatINR(Math.round(swpRes.totalWithdrawn))}
                  sub={
                    swpRes.totalShortfall > 0
                      ? `Shortfall ${formatINR(Math.round(swpRes.totalShortfall))}`
                      : `${swpMonths} payouts`
                  }
                />
                <MetricCard
                  label="Total Interest Earned"
                  value={formatINR(Math.round(swpRes.totalInterestEarned))}
                  tone="emerald"
                />
                <MetricCard
                  label={swpTaxPct > 0 ? "Est. Tax on Gains" : "Monthly Rate"}
                  value={
                    swpTaxPct > 0
                      ? formatINR(Math.round(swpRes.totalTaxPaid))
                      : `${swpRes.monthlyRatePct.toFixed(2)}%`
                  }
                  sub={
                    swpTaxPct > 0
                      ? `Net cash ${formatINR(Math.round(swpRes.totalWithdrawn - swpRes.totalTaxPaid))}`
                      : `From ${swpRate}% p.a.`
                  }
                  tone="amber"
                />
              </div>

              <Card>
                <CardHeader>
                  <CardTitle>SWP Balance & Cumulative Payouts</CardTitle>
                </CardHeader>
                <CardContent>
                  <EChartBox option={swpChartOption} height={290} />
                </CardContent>
              </Card>
            </div>
          </div>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-2">
              <div>
                <CardTitle>SWP Ledger ({swpRes.ledger.length} Months)</CardTitle>
                <CardDescription>Opening + Monthly Interest Earned − Withdrawal = Closing Balance</CardDescription>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  downloadCsv(
                    "koshx-swp-ledger.csv",
                    ["Month", "Opening Balance", "Interest Earned", "Withdrawal", "Tax", "Closing Balance", "Shortfall"],
                    swpRes.ledger.map((r) => [
                      r.month,
                      Math.round(r.openingBalance),
                      Math.round(r.interestEarned),
                      Math.round(r.actualWithdrawal),
                      Math.round(r.taxDeducted),
                      Math.round(r.closingBalance),
                      Math.round(r.shortfall),
                    ]),
                  )
                }
              >
                <Download className="h-3.5 w-3.5" />
                Export CSV
              </Button>
            </CardHeader>
            <CardContent className="p-0 overflow-x-auto max-h-[440px]">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-[var(--card)] border-y border-[var(--border)] text-[var(--muted-foreground)]">
                  <tr>
                    <th className="px-4 py-2.5 text-left font-medium">Month</th>
                    <th className="px-4 py-2.5 text-right font-medium">Opening Balance</th>
                    <th className="px-4 py-2.5 text-right font-medium">Interest Earned</th>
                    <th className="px-4 py-2.5 text-right font-medium">Withdrawal</th>
                    {swpTaxPct > 0 && <th className="px-4 py-2.5 text-right font-medium">Est. Tax</th>}
                    <th className="px-4 py-2.5 text-right font-medium">Closing Balance</th>
                    {swpRes.totalShortfall > 0 && <th className="px-4 py-2.5 text-right font-medium">Shortfall</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)] font-mono-num tabular-nums">
                  {swpRes.ledger.map((row) => (
                    <tr key={row.month} className="hover:bg-[var(--muted)]/30">
                      <td className="px-4 py-2 text-left">{row.month}</td>
                      <td className="px-4 py-2 text-right">{formatINR(Math.round(row.openingBalance))}</td>
                      <td className="px-4 py-2 text-right text-emerald-500">
                        {formatINR(Math.round(row.interestEarned))}
                      </td>
                      <td className="px-4 py-2 text-right text-amber-500">
                        {formatINR(Math.round(row.actualWithdrawal))}
                      </td>
                      {swpTaxPct > 0 && (
                        <td className="px-4 py-2 text-right text-rose-500">{formatINR(Math.round(row.taxDeducted))}</td>
                      )}
                      <td
                        className={cn(
                          "px-4 py-2 text-right font-medium",
                          row.closingBalance <= 0 && "text-rose-500",
                        )}
                      >
                        {formatINR(Math.round(row.closingBalance))}
                      </td>
                      {swpRes.totalShortfall > 0 && (
                        <td className="px-4 py-2 text-right text-rose-500">
                          {row.shortfall > 0 ? formatINR(Math.round(row.shortfall)) : "—"}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </div>
      )}

      {/* 4. IDCW CALCULATOR */}
      {tab === "idcw" && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <Card className="lg:col-span-4">
            <CardHeader>
              <CardTitle>IDCW Calculator</CardTitle>
              <CardDescription>Compare IDCW Payout vs Growth / Reinvest option with tax slab impact</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3.5">
              <NumField label="Initial Investment" value={idcwInitial} onChange={setIdcwInitial} suffix="₹" />
              <NumField
                label="Expected Return in Growth Option"
                value={idcwGrowthRate}
                onChange={setIdcwGrowthRate}
                step={0.25}
                suffix="%"
                hint={`Monthly ${(idcwGrowthRate / 12).toFixed(2)}%`}
              />
              <NumField
                label="Expected IDCW Yield"
                value={idcwYield}
                onChange={setIdcwYield}
                step={0.25}
                suffix="%"
                hint={`Monthly ${(idcwYield / 12).toFixed(2)}%`}
              />
              <NumField
                label="Investment Period (Years)"
                value={idcwYears}
                onChange={setIdcwYears}
                max={50}
                suffix="Yrs"
                hint={`${idcwRes.totalMonths} months`}
              />
              <NumField
                label="Marginal Tax Slab on IDCW"
                value={idcwTaxSlab}
                onChange={setIdcwTaxSlab}
                step={5}
                max={30}
                suffix="%"
                hint="+ 4% cess"
              />
            </CardContent>
          </Card>

          <div className="lg:col-span-8 space-y-5">
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              <MetricCard label="Monthly Payout (Gross)" value={formatINR(Math.round(idcwRes.monthlyPayout))} />
              <MetricCard label="Annual Payout (Gross)" value={formatINR(Math.round(idcwRes.annualPayout))} />
              <MetricCard label="Total Payout Received" value={formatINR(Math.round(idcwRes.totalPayout))} tone="amber" />
              <MetricCard
                label="Est. Future Value (Payout)"
                value={formatINR(Math.round(idcwRes.futureValuePayout))}
                sub={`+ Payouts = ${formatINRCompact(idcwRes.totalWealthPayoutOption)}`}
              />
              <MetricCard
                label="Est. Future Value (Reinvest)"
                value={formatINR(Math.round(idcwRes.futureValueReinvest))}
                sub={`Advantage ${formatINRCompact(idcwRes.futureValueReinvest - idcwRes.totalWealthPayoutOption)}`}
                tone="emerald"
              />
              <MetricCard
                label={`Post-Tax Growth vs IDCW (${idcwTaxSlab}%)`}
                value={formatINRCompact(idcwRes.postTaxReinvestWealth)}
                sub={`vs IDCW ${formatINRCompact(idcwRes.postTaxPayoutTotalWealth)}`}
                tone="emerald"
              />
            </div>

            <Card>
              <CardHeader>
                <CardTitle>IDCW Payout vs Growth Reinvestment Curve</CardTitle>
              </CardHeader>
              <CardContent>
                <EChartBox option={idcwChartOption} height={310} />
              </CardContent>
            </Card>
          </div>
        </div>
      )}

      {/* 5. LOAN EMI CALCULATOR */}
      {tab === "loan" && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <Card className="lg:col-span-4">
              <CardHeader>
                <CardTitle>Loan EMI Calculator</CardTitle>
                <CardDescription>Reducing balance amortization with extra EMI & prepayment savings</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3.5">
                <NumField label="Loan Principal" value={loanPrincipal} onChange={setLoanPrincipal} suffix="₹" />
                <NumField label="Interest Rate (p.a.)" value={loanRate} onChange={setLoanRate} step={0.1} suffix="%" />
                <NumField
                  label="Tenure (Months)"
                  value={loanMonths}
                  onChange={setLoanMonths}
                  min={1}
                  max={480}
                  suffix="Mo"
                  hint={`${(loanMonths / 12).toFixed(1)} yrs`}
                />
                <NumField
                  label="Extra Monthly Prepayment"
                  value={loanExtraEmi}
                  onChange={setLoanExtraEmi}
                  suffix="₹"
                />
                <NumField
                  label="Annual Lump-Sum Prepayment"
                  value={loanAnnualPrepay}
                  onChange={setLoanAnnualPrepay}
                  suffix="₹"
                />
                <Button
                  variant="outline"
                  size="sm"
                  className="w-full"
                  onClick={() => {
                    setCmpAssetCost(loanPrincipal);
                    setCmpCapital(loanPrincipal);
                    setCmpLoanRate(loanRate);
                    setCmpTenureMonths(loanMonths);
                    setTab("swp-vs-loan");
                  }}
                >
                  <ArrowDownUp className="h-3.5 w-3.5" />
                  Test in SWP vs Loan
                </Button>
              </CardContent>
            </Card>

            <div className="lg:col-span-8 space-y-5">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <MetricCard label="Monthly EMI" value={formatINR(Math.round(loanRes.emi))} />
                <MetricCard
                  label="Total Interest Payable"
                  value={formatINR(Math.round(loanRes.totalInterest))}
                  sub={`Total paid ${formatINRCompact(loanRes.totalPayment)}`}
                  tone="rose"
                />
                <MetricCard
                  label="Effective Tenure"
                  value={`${loanRes.effectiveMonths} Mo`}
                  sub={loanRes.monthsSaved > 0 ? `Saved ${loanRes.monthsSaved} months` : "Standard schedule"}
                />
                <MetricCard
                  label="Interest Saved"
                  value={formatINR(Math.round(loanRes.interestSaved))}
                  tone={loanRes.interestSaved > 0 ? "emerald" : "neutral"}
                />
              </div>

              <Card>
                <CardHeader>
                  <CardTitle>Loan Balance & Principal vs. Interest Split</CardTitle>
                </CardHeader>
                <CardContent>
                  <EChartBox option={loanChartOption} height={290} />
                </CardContent>
              </Card>
            </div>
          </div>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-2">
              <div>
                <CardTitle>Amortization Schedule ({loanRes.schedule.length} Months)</CardTitle>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  downloadCsv(
                    "koshx-loan-schedule.csv",
                    ["Month", "Opening", "EMI", "Principal", "Interest", "Extra Prepay", "Closing"],
                    loanRes.schedule.map((r) => [
                      r.month,
                      Math.round(r.openingBalance),
                      Math.round(r.emi),
                      Math.round(r.principalPaid),
                      Math.round(r.interestPaid),
                      Math.round(r.extraPaid),
                      Math.round(r.closingBalance),
                    ]),
                  )
                }
              >
                <Download className="h-3.5 w-3.5" />
                Export CSV
              </Button>
            </CardHeader>
            <CardContent className="p-0 overflow-x-auto max-h-[380px]">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-[var(--card)] border-y border-[var(--border)] text-[var(--muted-foreground)]">
                  <tr>
                    <th className="px-4 py-2.5 text-left font-medium">Month</th>
                    <th className="px-4 py-2.5 text-right font-medium">Opening</th>
                    <th className="px-4 py-2.5 text-right font-medium">EMI</th>
                    <th className="px-4 py-2.5 text-right font-medium">Principal</th>
                    <th className="px-4 py-2.5 text-right font-medium">Interest</th>
                    <th className="px-4 py-2.5 text-right font-medium">Extra Paid</th>
                    <th className="px-4 py-2.5 text-right font-medium">Closing</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)] font-mono-num tabular-nums">
                  {loanRes.schedule.map((row) => (
                    <tr key={row.month} className="hover:bg-[var(--muted)]/30">
                      <td className="px-4 py-2">{row.month}</td>
                      <td className="px-4 py-2 text-right">{formatINR(Math.round(row.openingBalance))}</td>
                      <td className="px-4 py-2 text-right">{formatINR(Math.round(row.emi))}</td>
                      <td className="px-4 py-2 text-right text-emerald-500">
                        {formatINR(Math.round(row.principalPaid))}
                      </td>
                      <td className="px-4 py-2 text-right text-amber-500">{formatINR(Math.round(row.interestPaid))}</td>
                      <td className="px-4 py-2 text-right">
                        {row.extraPaid > 0 ? formatINR(Math.round(row.extraPaid)) : "—"}
                      </td>
                      <td className="px-4 py-2 text-right font-medium">{formatINR(Math.round(row.closingBalance))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </div>
      )}

      {/* 6. SWP vs LOAN COMPARATOR */}
      {tab === "swp-vs-loan" && (
        <div className="space-y-5">
          {/* Verdict Banner */}
          <Card
            className={cn(
              "border",
              cmpRes.winner === "LOAN_SWP"
                ? "border-emerald-500/40 bg-emerald-500/5"
                : cmpRes.winner === "PAY_CASH"
                  ? "border-rose-500/40 bg-rose-500/5"
                  : "border-[var(--border)]",
            )}
          >
            <CardContent className="p-4 flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <Badge variant={cmpRes.winner === "LOAN_SWP" ? "emerald" : cmpRes.winner === "PAY_CASH" ? "rose" : "default"}>
                    {cmpRes.winner === "LOAN_SWP"
                      ? "Recommended: Take Loan + Run SWP"
                      : cmpRes.winner === "PAY_CASH"
                        ? "Recommended: Pay Cash Outright"
                        : "Break-Even"}
                  </Badge>
                  <span className="text-xs text-[var(--muted-foreground)] font-mono-num">
                    Break-Even SWP Return: {cmpRes.breakEvenSwpReturnPct.toFixed(2)}% p.a.
                  </span>
                </div>
                <p className="text-sm font-medium">
                  {cmpRes.winner === "LOAN_SWP"
                    ? `Keeping your capital invested and withdrawing ${formatINR(Math.round(cmpRes.monthlyEmi))}/mo to pay the loan leaves a debt-free surplus of ${formatINR(Math.round(cmpRes.finalSwpBalance))} after ${cmpTenureMonths} months.`
                    : `At ${cmpSwpReturn}% expected return (after fees/tax), your SWP corpus depletes in Month ${cmpRes.depletedMonth ?? cmpTenureMonths} leaving ${formatINR(Math.round(cmpRes.totalShortfall))} unpaid EMI shortfall — paying cash is better.`}
                </p>
              </div>
              <div className="text-right">
                <p className="text-[11px] text-[var(--muted-foreground)]">Net Surplus vs Paying Cash</p>
                <p
                  className={cn(
                    "text-2xl font-bold font-mono-num tabular-nums",
                    cmpRes.netAdvantageLoanSwp >= 0 ? "text-emerald-500" : "text-rose-500",
                  )}
                >
                  {formatINR(Math.round(cmpRes.netAdvantageLoanSwp), { showSign: true })}
                </p>
              </div>
            </CardContent>
          </Card>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <Card className="lg:col-span-4">
              <CardHeader>
                <CardTitle>Capital & Loan Parameters</CardTitle>
                <CardDescription>Same capital on Day 1, ₹0 out-of-pocket monthly cash</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <NumField label="Purchase / Asset Cost" value={cmpAssetCost} onChange={setCmpAssetCost} suffix="₹" />
                <NumField label="Capital You Currently Hold" value={cmpCapital} onChange={setCmpCapital} suffix="₹" />
                <NumField
                  label="Down Payment (%)"
                  value={cmpDownPct}
                  onChange={setCmpDownPct}
                  max={100}
                  suffix="%"
                  hint={cmpDownPct > 0 ? formatINR(Math.round(cmpRes.downPayment)) : "0%"}
                />
                <NumField
                  label="Loan Interest Rate (p.a.)"
                  value={cmpLoanRate}
                  onChange={setCmpLoanRate}
                  step={0.1}
                  suffix="%"
                />
                <NumField
                  label="Loan Tenure (Months)"
                  value={cmpTenureMonths}
                  onChange={setCmpTenureMonths}
                  min={1}
                  max={360}
                  suffix="Mo"
                  hint={`${(cmpTenureMonths / 12).toFixed(1)} yrs`}
                />
                <NumField
                  label="Expected SWP Investment Return"
                  value={cmpSwpReturn}
                  onChange={setCmpSwpReturn}
                  step={0.25}
                  suffix="%"
                />
                <NumField
                  label="Loan Processing Fee + GST"
                  value={cmpProcFee}
                  onChange={setCmpProcFee}
                  suffix="₹"
                />

                <div className="space-y-1 pt-1">
                  <label className="text-[11px] font-medium text-[var(--muted-foreground)]">
                    Indian Tax Modeling on SWP Gains
                  </label>
                  <select
                    value={cmpTaxMode}
                    onChange={(e) => setCmpTaxMode(e.target.value as SwpLoanTaxMode)}
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-xs outline-none focus:border-emerald-500"
                  >
                    <option value="PRE_TAX">Pre-Tax (Gross Return / Excel Equivalent)</option>
                    <option value="EQUITY_MF">Post-Tax Equity MF (20% STCG ≤12m, 12.5% LTCG &gt;₹1.25L/yr)</option>
                    <option value="SLAB_TAX">Post-Tax Debt / Slab Rate (Grossed-Up)</option>
                  </select>
                </div>
                {cmpTaxMode === "SLAB_TAX" && (
                  <NumField label="Marginal Income Tax Slab" value={cmpSlabPct} onChange={setCmpSlabPct} max={45} suffix="%" />
                )}
              </CardContent>
            </Card>

            <div className="lg:col-span-8 space-y-5">
              {/* Side-by-side Option Cards */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <Card className={cmpRes.winner === "PAY_CASH" ? "border-emerald-500/40" : undefined}>
                  <CardHeader className="pb-2">
                    <CardTitle className="flex items-center justify-between">
                      <span>Option A: Pay Cash Outright</span>
                      <Badge variant="outline">Zero Debt</Badge>
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-2 text-xs">
                    <div className="flex justify-between">
                      <span className="text-[var(--muted-foreground)]">Cash Paid Upfront</span>
                      <span className="font-mono-num">{formatINR(Math.round(Math.min(cmpCapital, cmpAssetCost)))}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--muted-foreground)]">Loan Interest + Fees</span>
                      <span className="font-mono-num">₹0</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--muted-foreground)]">Monthly Outflow Required</span>
                      <span className="font-mono-num">₹0 / mo</span>
                    </div>
                    <div className="border-t border-[var(--border)] pt-2 flex justify-between font-semibold">
                      <span>Investment Corpus Left at End</span>
                      <span className="font-mono-num">{formatINR(Math.round(Math.max(0, cmpCapital - cmpAssetCost)))}</span>
                    </div>
                    <p className="text-[11px] text-[var(--muted-foreground)] pt-1">
                      If you instead SIP the saved EMI ({formatINR(Math.round(cmpRes.monthlyEmi))}/mo) from salary @ {cmpSwpReturn}%:{" "}
                      <span className="font-mono-num text-[var(--foreground)] font-medium">
                        {formatINR(Math.round(cmpRes.savedEmiSipValue))}
                      </span>
                    </p>
                  </CardContent>
                </Card>

                <Card className={cmpRes.winner === "LOAN_SWP" ? "border-emerald-500/40" : undefined}>
                  <CardHeader className="pb-2">
                    <CardTitle className="flex items-center justify-between">
                      <span>Option B: Loan + Self-Funded SWP</span>
                      <Badge variant={cmpRes.winner === "LOAN_SWP" ? "emerald" : "rose"}>
                        EMI {formatINR(Math.round(cmpRes.monthlyEmi))}/mo
                      </Badge>
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-2 text-xs">
                    <div className="flex justify-between">
                      <span className="text-[var(--muted-foreground)]">SWP Starting Corpus (after Down Pay & Fee)</span>
                      <span className="font-mono-num">{formatINR(Math.round(cmpRes.swpInitialCorpus))}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--muted-foreground)]">Total SWP Interest Earned</span>
                      <span className="font-mono-num text-emerald-500">
                        +{formatINR(Math.round(cmpRes.totalSwpInterest))}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--muted-foreground)]">Total Loan Interest Paid</span>
                      <span className="font-mono-num text-rose-500">
                        -{formatINR(Math.round(cmpRes.totalLoanInterest))}
                      </span>
                    </div>
                    {cmpTaxMode !== "PRE_TAX" && (
                      <div className="flex justify-between">
                        <span className="text-[var(--muted-foreground)]">Est. Tax Gross-Up Paid</span>
                        <span className="font-mono-num text-amber-500">
                          -{formatINR(Math.round(cmpRes.totalSwpTax))}
                        </span>
                      </div>
                    )}
                    <div className="border-t border-[var(--border)] pt-2 flex justify-between font-semibold">
                      <span>Closing Surplus After Loan Paid Off</span>
                      <span
                        className={cn(
                          "font-mono-num",
                          cmpRes.netAdvantageLoanSwp >= 0 ? "text-emerald-500" : "text-rose-500",
                        )}
                      >
                        {formatINR(Math.round(cmpRes.netAdvantageLoanSwp), { showSign: true })}
                      </span>
                    </div>
                  </CardContent>
                </Card>
              </div>

              <Card>
                <CardHeader>
                  <CardTitle>SWP Corpus vs. Remaining Loan Principal</CardTitle>
                  <CardDescription>
                    Blue dashed line tracks net debt-free position (SWP Balance − Remaining Loan) every month
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <EChartBox option={cmpChartOption} height={300} />
                </CardContent>
              </Card>
            </div>
          </div>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-2">
              <div>
                <CardTitle>Month-by-Month SWP vs Loan Ledger ({cmpRes.ledger.length} Months)</CardTitle>
                <CardDescription>Net cash out-of-pocket every month = ₹0 while SWP balance holds</CardDescription>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  downloadCsv(
                    "koshx-swp-vs-loan-ledger.csv",
                    [
                      "Month",
                      "SWP Opening",
                      "SWP Interest",
                      "SWP Gross Withdrawal",
                      "Tax",
                      "SWP Closing",
                      "Loan EMI",
                      "Loan Closing",
                      "Net Position",
                    ],
                    cmpRes.ledger.map((r) => [
                      r.month,
                      Math.round(r.swpOpening),
                      Math.round(r.swpInterest),
                      Math.round(r.swpWithdrawal),
                      Math.round(r.swpTax),
                      Math.round(r.swpClosing),
                      Math.round(r.emiPaid),
                      Math.round(r.loanClosing),
                      Math.round(r.netPosition),
                    ]),
                  )
                }
              >
                <Download className="h-3.5 w-3.5" />
                Export CSV
              </Button>
            </CardHeader>
            <CardContent className="p-0 overflow-x-auto max-h-[420px]">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-[var(--card)] border-y border-[var(--border)] text-[var(--muted-foreground)]">
                  <tr>
                    <th className="px-3 py-2.5 text-left font-medium">Mo</th>
                    <th className="px-3 py-2.5 text-right font-medium">SWP Opening</th>
                    <th className="px-3 py-2.5 text-right font-medium">SWP Return</th>
                    <th className="px-3 py-2.5 text-right font-medium">SWP Outflow</th>
                    {cmpTaxMode !== "PRE_TAX" && <th className="px-3 py-2.5 text-right font-medium">Tax</th>}
                    <th className="px-3 py-2.5 text-right font-medium">SWP Closing</th>
                    <th className="px-3 py-2.5 text-right font-medium">Loan EMI</th>
                    <th className="px-3 py-2.5 text-right font-medium">Loan Left</th>
                    <th className="px-3 py-2.5 text-right font-medium">Net (SWP − Loan)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)] font-mono-num tabular-nums">
                  {cmpRes.ledger.map((r) => (
                    <tr key={r.month} className="hover:bg-[var(--muted)]/30">
                      <td className="px-3 py-2">{r.month}</td>
                      <td className="px-3 py-2 text-right">{formatINR(Math.round(r.swpOpening))}</td>
                      <td className="px-3 py-2 text-right text-emerald-500">{formatINR(Math.round(r.swpInterest))}</td>
                      <td className="px-3 py-2 text-right text-amber-500">{formatINR(Math.round(r.swpWithdrawal))}</td>
                      {cmpTaxMode !== "PRE_TAX" && (
                        <td className="px-3 py-2 text-right text-rose-500">{formatINR(Math.round(r.swpTax))}</td>
                      )}
                      <td className="px-3 py-2 text-right font-medium">{formatINR(Math.round(r.swpClosing))}</td>
                      <td className="px-3 py-2 text-right">{formatINR(Math.round(r.emiPaid))}</td>
                      <td className="px-3 py-2 text-right text-rose-500">{formatINR(Math.round(r.loanClosing))}</td>
                      <td
                        className={cn(
                          "px-3 py-2 text-right font-semibold",
                          r.netPosition >= 0 ? "text-emerald-500" : "text-rose-500",
                        )}
                      >
                        {formatINR(Math.round(r.netPosition), { showSign: true })}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </div>
      )}

      {/* 7. HOME (VIA LOAN) vs RENT COMPARATOR */}
      {tab === "buy-vs-rent" && (
        <div className="space-y-5">
          <Card
            className={cn(
              "border",
              brRes.winner === "BUY"
                ? "border-emerald-500/40 bg-emerald-500/5"
                : brRes.winner === "RENT"
                  ? "border-amber-500/40 bg-amber-500/5"
                  : "border-[var(--border)]",
            )}
          >
            <CardContent className="p-4 flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={brRes.winner === "BUY" ? "emerald" : brRes.winner === "RENT" ? "amber" : "default"}>
                    {brRes.winner === "BUY"
                      ? "Financial Winner: Buy Home via Loan"
                      : brRes.winner === "RENT"
                        ? "Financial Winner: Rent + Invest Surplus"
                        : "Financial Tie"}
                  </Badge>
                  <span className="text-xs text-[var(--muted-foreground)] font-mono-num">
                    Break-Even Home Appreciation: {brRes.breakEvenAppreciationPct.toFixed(2)}% p.a.
                  </span>
                  <span className="text-xs text-[var(--muted-foreground)] font-mono-num">
                    • Gross Rental Yield: {brRes.grossRentalYieldPct.toFixed(2)}%
                  </span>
                </div>
                <p className="text-sm font-medium">
                  {brRes.winner === "BUY"
                    ? `Buying beats renting by ${formatINRCompact(brRes.netAdvantageBuy)} after ${brHorizonYears} yrs${brRes.crossoverYear ? ` (crosses ahead in Year ${brRes.crossoverYear})` : ""}.`
                    : `Renting + investing the upfront & monthly EMI gap builds ${formatINRCompact(Math.abs(brRes.netAdvantageBuy))} more wealth over ${brHorizonYears} yrs unless property appreciates above ${brRes.breakEvenAppreciationPct.toFixed(2)}% p.a.`}
                </p>
              </div>
              <div className="text-right">
                <p className="text-[11px] text-[var(--muted-foreground)]">
                  Buy Net Advantage ({brExitTax ? "Post-Tax Exit" : "Gross"})
                </p>
                <p
                  className={cn(
                    "text-2xl font-bold font-mono-num tabular-nums",
                    brRes.netAdvantageBuy >= 0 ? "text-emerald-500" : "text-amber-500",
                  )}
                >
                  {formatINRCompact(brRes.netAdvantageBuy)}
                </p>
              </div>
            </CardContent>
          </Card>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <Card className="lg:col-span-4">
              <CardHeader className="pb-2">
                <CardTitle>Home, Loan & Rent Assumptions</CardTitle>
                <CardDescription>Symmetric Day-0 & monthly budget cash-flow model</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <p className="text-[10px] uppercase tracking-wider font-semibold text-[var(--muted-foreground)]">
                  Property & Home Loan
                </p>
                <NumField
                  label="Property Price"
                  value={brPropertyPrice}
                  onChange={setBrPropertyPrice}
                  suffix="₹"
                  hint={formatINRCompact(brPropertyPrice)}
                />
                <div className="grid grid-cols-2 gap-2.5">
                  <NumField
                    label="Down Payment"
                    value={brDownPct}
                    onChange={setBrDownPct}
                    max={100}
                    suffix="%"
                    hint={formatINRCompact(brRes.downPayment)}
                  />
                  <NumField
                    label="Stamp Duty & Reg"
                    value={brStampPct}
                    onChange={setBrStampPct}
                    max={25}
                    step={0.5}
                    suffix="%"
                    hint={formatINRCompact(brRes.stampDutyCost)}
                  />
                </div>
                <NumField
                  label="Interiors, Brokerage & Loan Fees"
                  value={brInterior}
                  onChange={setBrInterior}
                  suffix="₹"
                />
                <div className="grid grid-cols-2 gap-2.5">
                  <NumField label="Home Loan Rate" value={brLoanRate} onChange={setBrLoanRate} step={0.1} suffix="%" />
                  <NumField label="Loan Tenure" value={brLoanYears} onChange={setBrLoanYears} min={1} max={35} suffix="Yrs" />
                </div>
                <NumField
                  label="Expected Home Appreciation (p.a.)"
                  value={brAppreciation}
                  onChange={setBrAppreciation}
                  step={0.25}
                  suffix="%"
                />

                <div className="border-t border-[var(--border)] pt-2.5 space-y-3">
                  <p className="text-[10px] uppercase tracking-wider font-semibold text-[var(--muted-foreground)]">
                    Rent & Ongoing Costs
                  </p>
                  <div className="grid grid-cols-2 gap-2.5">
                    <NumField
                      label="Monthly Rent"
                      value={brRent}
                      onChange={setBrRent}
                      suffix="₹"
                      hint={`${brRes.grossRentalYieldPct.toFixed(1)}% yield`}
                    />
                    <NumField label="Rent Escalation/yr" value={brRentEsc} onChange={setBrRentEsc} step={0.5} suffix="%" />
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <NumField label="Maint + Prop Tax/mo" value={brMaint} onChange={setBrMaint} suffix="₹" />
                    <NumField label="Security Deposit" value={brDepositMonths} onChange={setBrDepositMonths} max={24} suffix="Mo" />
                  </div>
                </div>

                <div className="border-t border-[var(--border)] pt-2.5 space-y-3">
                  <p className="text-[10px] uppercase tracking-wider font-semibold text-[var(--muted-foreground)]">
                    Investment, Horizon & Tax
                  </p>
                  <div className="grid grid-cols-3 gap-2">
                    <NumField label="SIP/Inv Return" value={brInvReturn} onChange={setBrInvReturn} step={0.25} suffix="%" />
                    <NumField label="Horizon" value={brHorizonYears} onChange={setBrHorizonYears} min={3} max={35} suffix="Yrs" />
                    <NumField label="Inflation" value={brInflation} onChange={setBrInflation} step={0.5} suffix="%" />
                  </div>

                  <label className="flex items-center justify-between gap-2 text-xs cursor-pointer pt-1">
                    <span className="text-[var(--muted-foreground)]">Include Exit Brokerage (1%) &amp; 12.5% LTCG</span>
                    <input
                      type="checkbox"
                      checked={brExitTax}
                      onChange={(e) => setBrExitTax(e.target.checked)}
                      className="h-4 w-4 accent-emerald-500"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-2 text-xs cursor-pointer">
                    <span className="text-[var(--muted-foreground)]">Old Regime Sec 24(b) Interest Benefit (₹2L/yr)</span>
                    <input
                      type="checkbox"
                      checked={brSec24b}
                      onChange={(e) => setBrSec24b(e.target.checked)}
                      className="h-4 w-4 accent-emerald-500"
                    />
                  </label>
                  {brSec24b && (
                    <NumField label="Income Tax Slab (+ 4% cess)" value={brSlabPct} onChange={setBrSlabPct} max={45} suffix="%" />
                  )}
                </div>
              </CardContent>
            </Card>

            <div className="lg:col-span-8 space-y-5">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <Card className={brRes.winner === "BUY" ? "border-emerald-500/40" : undefined}>
                  <CardHeader className="pb-2">
                    <CardTitle className="flex items-center justify-between">
                      <span>Option A: Buy Home via Loan</span>
                      <Badge variant="emerald">EMI {formatINR(Math.round(brRes.monthlyEmi))}/mo</Badge>
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-2 text-xs">
                    <div className="flex justify-between">
                      <span className="text-[var(--muted-foreground)]">Upfront Cash (Down + Stamp + Setup)</span>
                      <span className="font-mono-num">{formatINRCompact(brRes.upfrontBuyCash)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--muted-foreground)]">Home Loan Taken</span>
                      <span className="font-mono-num">{formatINRCompact(brRes.loanPrincipal)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--muted-foreground)]">Total Interest + Maintenance Paid</span>
                      <span className="font-mono-num text-rose-500">
                        -{formatINRCompact(brRes.totalInterestPaid + brRes.totalMaintenancePaid)}
                      </span>
                    </div>
                    {brSec24b && (
                      <div className="flex justify-between">
                        <span className="text-[var(--muted-foreground)]">Sec 24(b) Tax Saved</span>
                        <span className="font-mono-num text-emerald-500">+{formatINRCompact(brRes.totalSec24bTaxSaved)}</span>
                      </div>
                    )}
                    <div className="flex justify-between">
                      <span className="text-[var(--muted-foreground)]">Home Value @ Yr {brHorizonYears}</span>
                      <span className="font-mono-num font-medium">{formatINRCompact(brRes.finalHomeValue)}</span>
                    </div>
                    {brRes.finalBuyerSideCorpus > 0 && (
                      <div className="flex justify-between">
                        <span className="text-[var(--muted-foreground)]">Invested Post-EMI / Rent Surplus</span>
                        <span className="font-mono-num text-emerald-500">+{formatINRCompact(brRes.finalBuyerSideCorpus)}</span>
                      </div>
                    )}
                    {brRes.finalLoanRemaining > 0 && (
                      <div className="flex justify-between">
                        <span className="text-[var(--muted-foreground)]">Remaining Loan Balance</span>
                        <span className="font-mono-num text-rose-500">-{formatINRCompact(brRes.finalLoanRemaining)}</span>
                      </div>
                    )}
                    <div className="border-t border-[var(--border)] pt-2 flex justify-between font-semibold">
                      <span>{brExitTax ? "Post-Tax Realizable Net Worth" : "Gross Net Worth"}</span>
                      <span className="font-mono-num text-emerald-500">{formatINRCompact(brRes.buyerEvalWealth)}</span>
                    </div>
                    {brInflation > 0 && (
                      <p className="text-[11px] text-[var(--muted-foreground)]">
                        Today&apos;s purchasing power (@ {brInflation}% CPI):{" "}
                        <span className="font-mono-num text-[var(--foreground)] font-medium">
                          {formatINRCompact(brRes.buyerRealWealth)}
                        </span>
                      </p>
                    )}
                  </CardContent>
                </Card>

                <Card className={brRes.winner === "RENT" ? "border-amber-500/40" : undefined}>
                  <CardHeader className="pb-2">
                    <CardTitle className="flex items-center justify-between">
                      <span>Option B: Rent + Invest Surplus</span>
                      <Badge variant="amber">Rent {formatINR(Math.round(brRent))}/mo →</Badge>
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-2 text-xs">
                    <div className="flex justify-between">
                      <span className="text-[var(--muted-foreground)]">Day-0 Invested Corpus (excl. Deposit)</span>
                      <span className="font-mono-num">{formatINRCompact(brRes.renterInitialCorpus)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--muted-foreground)]">Refundable Security Deposit</span>
                      <span className="font-mono-num">{formatINRCompact(brRes.securityDeposit)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--muted-foreground)]">Total Rent Paid ({brHorizonYears} Yrs)</span>
                      <span className="font-mono-num text-rose-500">-{formatINRCompact(brRes.totalRentPaid)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--muted-foreground)]">Gross Equity / Portfolio Corpus</span>
                      <span className="font-mono-num font-medium">{formatINRCompact(brRes.finalRenterCorpus)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--muted-foreground)]">Gross Net Worth (+ Deposit)</span>
                      <span className="font-mono-num">{formatINRCompact(brRes.renterGrossNetWorth)}</span>
                    </div>
                    <div className="border-t border-[var(--border)] pt-2 flex justify-between font-semibold">
                      <span>{brExitTax ? "Post-Tax Realizable Net Worth" : "Gross Net Worth"}</span>
                      <span className="font-mono-num text-amber-500">{formatINRCompact(brRes.renterEvalWealth)}</span>
                    </div>
                    {brInflation > 0 && (
                      <p className="text-[11px] text-[var(--muted-foreground)]">
                        Today&apos;s purchasing power (@ {brInflation}% CPI):{" "}
                        <span className="font-mono-num text-[var(--foreground)] font-medium">
                          {formatINRCompact(brRes.renterRealWealth)}
                        </span>
                      </p>
                    )}
                  </CardContent>
                </Card>
              </div>

              <Card>
                <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
                  <div>
                    <CardTitle>
                      {brChartMode === "WEALTH"
                        ? "Net Worth Trajectory: Buying vs. Renting + Investing"
                        : "Monthly Outflow Comparison: Net Buy Outflow vs. Rent"}
                    </CardTitle>
                    <CardDescription>
                      {brChartMode === "WEALTH"
                        ? "Tracks net realizable equity vs investment corpus with symmetric monthly cash budgets"
                        : "See when escalating rent overtakes fixed EMI or drops after loan payoff"}
                    </CardDescription>
                  </div>
                  <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setBrChartMode("WEALTH")}
                      className={cn(
                        "rounded-md px-2.5 py-1 font-medium cursor-pointer",
                        brChartMode === "WEALTH"
                          ? "bg-emerald-500/15 text-emerald-400"
                          : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
                      )}
                    >
                      Net Worth
                    </button>
                    <button
                      type="button"
                      onClick={() => setBrChartMode("OUTFLOW")}
                      className={cn(
                        "rounded-md px-2.5 py-1 font-medium cursor-pointer",
                        brChartMode === "OUTFLOW"
                          ? "bg-amber-500/15 text-amber-400"
                          : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
                      )}
                    >
                      Monthly Outflow
                    </button>
                  </div>
                </CardHeader>
                <CardContent>
                  <EChartBox option={brChartOption} height={310} />
                </CardContent>
              </Card>
            </div>
          </div>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-2">
              <div>
                <CardTitle>Year-by-Year Buy vs. Rent Ledger ({brRes.schedule.length} Years)</CardTitle>
                <CardDescription>
                  Includes post-loan / post-crossover surplus SIP into Buyer Side Corpus for apples-to-apples parity
                </CardDescription>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  downloadCsv(
                    "koshx-buy-vs-rent.csv",
                    [
                      "Year",
                      "Home Value",
                      "Loan Left",
                      "Annual EMI",
                      "Annual Maint",
                      "Annual Rent",
                      "Buyer Side Corpus",
                      "Renter Corpus",
                      "Buy Net Worth",
                      "Rent Net Worth",
                      "Buy Advantage",
                    ],
                    brRes.schedule.map((r) => [
                      r.year,
                      Math.round(r.homeValue),
                      Math.round(r.loanRemaining),
                      Math.round(r.annualEmiPaid),
                      Math.round(r.annualMaintPaid),
                      Math.round(r.annualRentPaid),
                      Math.round(r.buyerSideCorpus),
                      Math.round(r.renterCorpus),
                      Math.round(r.buyerEvalWealth),
                      Math.round(r.renterEvalWealth),
                      Math.round(r.netAdvantageBuy),
                    ]),
                  )
                }
              >
                <Download className="h-3.5 w-3.5" />
                Export CSV
              </Button>
            </CardHeader>
            <CardContent className="p-0 overflow-x-auto max-h-[420px]">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-[var(--card)] border-y border-[var(--border)] text-[var(--muted-foreground)]">
                  <tr>
                    <th className="px-3 py-2.5 text-left font-medium">Yr</th>
                    <th className="px-3 py-2.5 text-right font-medium">Home Value</th>
                    <th className="px-3 py-2.5 text-right font-medium">Loan Left</th>
                    <th className="px-3 py-2.5 text-right font-medium">Annual Rent</th>
                    <th className="px-3 py-2.5 text-right font-medium">Buyer Side Inv</th>
                    <th className="px-3 py-2.5 text-right font-medium">Renter Portfolio</th>
                    <th className="px-3 py-2.5 text-right font-medium">Buy Net Worth</th>
                    <th className="px-3 py-2.5 text-right font-medium">Rent Net Worth</th>
                    <th className="px-3 py-2.5 text-right font-medium">Advantage (Buy − Rent)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)] font-mono-num tabular-nums">
                  {brRes.schedule.map((r) => (
                    <tr key={r.year} className="hover:bg-[var(--muted)]/30">
                      <td className="px-3 py-2">{r.year}</td>
                      <td className="px-3 py-2 text-right">{formatINRCompact(r.homeValue)}</td>
                      <td className="px-3 py-2 text-right text-rose-500">{formatINRCompact(r.loanRemaining)}</td>
                      <td className="px-3 py-2 text-right text-amber-500">{formatINRCompact(r.annualRentPaid)}</td>
                      <td className="px-3 py-2 text-right">{formatINRCompact(r.buyerSideCorpus)}</td>
                      <td className="px-3 py-2 text-right">{formatINRCompact(r.renterCorpus)}</td>
                      <td className="px-3 py-2 text-right font-medium text-emerald-500">
                        {formatINRCompact(r.buyerEvalWealth)}
                      </td>
                      <td className="px-3 py-2 text-right font-medium text-amber-500">
                        {formatINRCompact(r.renterEvalWealth)}
                      </td>
                      <td
                        className={cn(
                          "px-3 py-2 text-right font-semibold",
                          r.netAdvantageBuy >= 0 ? "text-emerald-500" : "text-amber-500",
                        )}
                      >
                        {formatINRCompact(r.netAdvantageBuy)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </div>
      )}
    </AppShell>
  );
}

export default function CalculatorsPage() {
  return (
    <React.Suspense fallback={<AppShell><div className="p-8 text-xs text-[var(--muted-foreground)]">Loading Calculators...</div></AppShell>}>
      <CalculatorsInner />
    </React.Suspense>
  );
}
