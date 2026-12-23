"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type * as echarts from "echarts";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Calendar,
  CheckCircle2,
  Coins,
  Compass,
  ExternalLink,
  GitCompare,
  History,
  Info,
  Layers,
  RefreshCw,
  Scale,
  Search,
  ShieldAlert,
  Sparkles,
  Star,
  TrendingUp,
  Upload,
} from "lucide-react";
import { EChartBox } from "@/components/charts/echart-box";
import { useGlobalFilters } from "@/components/filter-context";
import { AppShell } from "@/components/layout/app-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DateInput } from "@/components/ui/date-input";
import {
  addMfWatchlist,
  compareMfSchemes,
  enqueueFilteredMfEnrich,
  enqueueMfScreenerEnrich,
  fetchHeldPortfolioOverlap,
  fetchMfFactsheet,
  fetchMfResearchFilters,
  fetchMfScreener,
  fetchMfScreenerEnrichStatus,
  importMfHoldings,
  removeMfWatchlist,
  runMfBacktest,
  syncMfResearchCatalog,
  type MfBacktestResponse,
  type MfCatalogScheme,
  type MfCompareResponse,
  type MfFactsheetResponse,
  type MfPortfolioOverlapResponse,
  type MfResearchFilters,
} from "@/lib/api";
import { formatDateIN, formatINR, formatINRCompact, getTodayIST } from "@/lib/format";
import { useUrlParam } from "@/lib/url-state";
import { cn } from "@/lib/utils";

type TabId = "screener" | "factsheet" | "compare" | "backtest";

function fmtPct(v: number | null | undefined, signed = true): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  return `${signed && v > 0 ? "+" : ""}${v.toFixed(2)}%`;
}

function fmtNum(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  return v.toFixed(digits);
}

const COMPARE_COLORS = ["#10b981", "#38bdf8", "#f59e0b", "#a78bfa"];

function MutualFundExploreInner() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { selectedHolderId } = useGlobalFilters();
  const [tab, setTab] = useUrlParam<TabId>("tab", "screener", ["screener", "factsheet", "compare", "backtest"]);
  const [filtersMeta, setFiltersMeta] = React.useState<MfResearchFilters | null>(null);
  const [syncingCatalog, setSyncingCatalog] = React.useState(false);
  const [syncMsg, setSyncMsg] = React.useState<string | null>(null);

  const updateSearchParams = React.useCallback(
    (updates: Record<string, string | null>, historyMode: "push" | "replace" = "replace") => {
      const params = new URLSearchParams(searchParams.toString());
      for (const [k, v] of Object.entries(updates)) {
        if (v === null || v === "") params.delete(k);
        else params.set(k, v);
      }
      const qs = params.toString();
      const url = qs ? `${pathname}?${qs}` : pathname;
      if (historyMode === "push") router.push(url, { scroll: false });
      else router.replace(url, { scroll: false });
    },
    [pathname, router, searchParams],
  );

  // Screener query state backed by URL params
  const urlQ = searchParams.get("q") ?? "";
  const [q, setQ] = React.useState(urlQ);
  React.useEffect(() => {
    setQ(urlQ);
  }, [urlQ]);
  React.useEffect(() => {
    if (q === urlQ) return;
    const t = setTimeout(() => {
      updateSearchParams({ q: q.trim() ? q : null, offset: null }, "replace");
    }, 250);
    return () => clearTimeout(t);
  }, [q, updateSearchParams, urlQ]);

  const broadCat = searchParams.get("broad") ?? "";
  const sebiCat = searchParams.get("sebi") ?? "";
  const amc = searchParams.get("amc") ?? "";
  const plan = searchParams.get("plan") ?? "DIRECT";
  const option = searchParams.get("opt") ?? "GROWTH";
  const watchlistOnly = searchParams.get("watch") === "1";
  const heldOnly = searchParams.get("held") === "1";
  const sortBy = searchParams.get("sort") ?? "return_3y";
  const sortDir: "desc" | "asc" = searchParams.get("dir") === "asc" ? "asc" : "desc";
  const offset = Math.max(0, Number(searchParams.get("offset") ?? "0") || 0);

  const [screenerTotal, setScreenerTotal] = React.useState(0);
  const [screenerScoredCount, setScreenerScoredCount] = React.useState(0);
  const [schemes, setSchemes] = React.useState<MfCatalogScheme[]>([]);
  const [loadingScreener, setLoadingScreener] = React.useState(false);
  const [refreshIntervalDays, setRefreshIntervalDays] = React.useState(7);
  const [batchEnriching, setBatchEnriching] = React.useState(false);
  const batchScoringActiveRef = React.useRef(false);
  const [pendingEnrichCodes, setPendingEnrichCodes] = React.useState<Set<string>>(() => new Set());
  const [trackedEnrichCodes, setTrackedEnrichCodes] = React.useState<string[]>([]);
  const screenerBodyRef = React.useRef<HTMLTableSectionElement | null>(null);
  const viewportQueueBufRef = React.useRef<Set<string>>(new Set());
  const viewportFlushTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const sentEnrichSessionRef = React.useRef<Set<string>>(new Set());

  // Factsheet state backed by ?code=
  const activeCode = searchParams.get("code") || searchParams.get("scheme") || "122639";
  const [factsheet, setFactsheet] = React.useState<MfFactsheetResponse | null>(null);
  const [loadingFactsheet, setLoadingFactsheet] = React.useState(false);
  const [factsheetErr, setFactsheetErr] = React.useState<string | null>(null);
  const [rollingWin, setRollingWin] = React.useState<"1Y" | "3Y" | "5Y">("3Y");
  const [idcwTaxSlab, setIdcwTaxSlab] = React.useState<0 | 10 | 20 | 30>(30);

  // Holdings import state
  const [showHoldingsModal, setShowHoldingsModal] = React.useState(false);
  const [holdingsText, setHoldingsText] = React.useState("");
  const [holdingsBusy, setHoldingsBusy] = React.useState(false);
  const [holdingsErr, setHoldingsErr] = React.useState<string | null>(null);

  // Compare state backed by ?codes=
  const urlCodesParam = searchParams.get("codes") ?? "";
  const compareCodes = React.useMemo(
    () =>
      urlCodesParam
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 4),
    [urlCodesParam],
  );
  const [compareData, setCompareData] = React.useState<MfCompareResponse | null>(null);
  const [compareBusy, setCompareBusy] = React.useState(false);
  const [compareErr, setCompareErr] = React.useState<string | null>(null);
  const [heldOverlap, setHeldOverlap] = React.useState<MfPortfolioOverlapResponse | null>(null);

  // Backtest state
  const [btCode, setBtCode] = React.useState<string>(activeCode);
  React.useEffect(() => {
    const paramCode = searchParams.get("code") || searchParams.get("scheme");
    if (paramCode) setBtCode(paramCode);
  }, [searchParams]);
  const [btMode, setBtMode] = React.useState<"SIP" | "LUMPSUM">("SIP");
  const [btAmount, setBtAmount] = React.useState(10000);
  const [btStart, setBtStart] = React.useState("2021-01-01");
  const [btEnd, setBtEnd] = React.useState(() => getTodayIST());
  const [btStepUp, setBtStepUp] = React.useState(10);
  const [btRes, setBtRes] = React.useState<MfBacktestResponse | null>(null);
  const [btBusy, setBtBusy] = React.useState(false);
  const [btErr, setBtErr] = React.useState<string | null>(null);

  // Cache AMFI code -> scheme_name so badges & selectors show human-friendly fund names everywhere
  const [schemeNamesCache, setSchemeNamesCache] = React.useState<Record<string, string>>({});
  React.useEffect(() => {
    const additions: Record<string, string> = {};
    for (const s of schemes) {
      if (s.scheme_code && s.scheme_name) additions[s.scheme_code] = s.scheme_name;
    }
    if (factsheet?.scheme?.scheme_code && factsheet.scheme.scheme_name) {
      additions[factsheet.scheme.scheme_code] = factsheet.scheme.scheme_name;
    }
    for (const p of factsheet?.category_peers ?? []) {
      if (p.scheme_code && p.scheme_name) additions[p.scheme_code] = p.scheme_name;
    }
    for (const f of factsheet?.held_portfolio_fit ?? []) {
      if (f.scheme_code && f.scheme_name) additions[f.scheme_code] = f.scheme_name;
    }
    if (factsheet?.growth_counterpart?.scheme_code && factsheet.growth_counterpart.scheme_name) {
      additions[factsheet.growth_counterpart.scheme_code] = factsheet.growth_counterpart.scheme_name;
    }
    for (const s of compareData?.schemes ?? []) {
      if (s.scheme_code && s.scheme_name) additions[s.scheme_code] = s.scheme_name;
    }
    for (const s of heldOverlap?.schemes ?? []) {
      if (s.scheme_code && s.scheme_name) additions[s.scheme_code] = s.scheme_name;
    }
    if (btRes?.scheme_code && btRes.scheme_name) {
      additions[btRes.scheme_code] = btRes.scheme_name;
    }
    if (Object.keys(additions).length === 0) return;
    setSchemeNamesCache((prev) => {
      let changed = false;
      for (const [k, v] of Object.entries(additions)) {
        if (prev[k] !== v) {
          changed = true;
          break;
        }
      }
      return changed ? { ...prev, ...additions } : prev;
    });
  }, [schemes, factsheet, compareData, heldOverlap, btRes]);

  const loadFilters = React.useCallback(async () => {
    try {
      const m = await fetchMfResearchFilters(broadCat);
      setFiltersMeta(m);
    } catch {
      // ignore
    }
  }, [broadCat]);

  const loadScreener = React.useCallback(async () => {
    setLoadingScreener(true);
    try {
      const res = await fetchMfScreener({
        q,
        broad_category: broadCat,
        sebi_category: sebiCat,
        amc,
        plan,
        option,
        watchlist_only: watchlistOnly,
        held_only: heldOnly,
        holder_id: selectedHolderId,
        sort_by: sortBy,
        sort_dir: sortDir,
        limit: 50,
        offset,
      });
      setScreenerTotal(res.total);
      setScreenerScoredCount(res.scored_count ?? res.items.filter((i) => i.quant_score !== null).length);
      setSchemes(res.items);
      if (res.refresh_interval_days) setRefreshIntervalDays(res.refresh_interval_days);
    } catch {
      // keep existing items if screener refresh fails transiently
    } finally {
      setLoadingScreener(false);
    }
  }, [amc, broadCat, heldOnly, offset, option, plan, q, sebiCat, selectedHolderId, sortBy, sortDir, watchlistOnly]);

  React.useEffect(() => {
    loadFilters();
  }, [loadFilters]);

  React.useEffect(() => {
    const t = setTimeout(() => {
      loadScreener();
    }, 180);
    return () => clearTimeout(t);
  }, [loadScreener]);

  // Queue visible Screener rows missing or older than weekly TTL for async TER + Quant calculation
  React.useEffect(() => {
    if (tab !== "screener" || !schemes.length) return;
    const tbody = screenerBodyRef.current;
    if (!tbody) return;

    const flushBatch = async () => {
      const batch = Array.from(viewportQueueBufRef.current).slice(0, 50);
      viewportQueueBufRef.current.clear();
      if (!batch.length) return;
      batch.forEach((c) => sentEnrichSessionRef.current.add(c));
      setTrackedEnrichCodes((prev) => Array.from(new Set([...batch, ...prev])).slice(0, 60));
      setPendingEnrichCodes((prev) => {
        const next = new Set(prev);
        batch.forEach((c) => next.add(c));
        return next;
      });
      try {
        const res = await enqueueMfScreenerEnrich(batch);
        if (res.refresh_interval_days) setRefreshIntervalDays(res.refresh_interval_days);
        const pendingSet = new Set(res.pending_codes);
        if (batch.some((c) => !pendingSet.has(c))) {
          const st = await fetchMfScreenerEnrichStatus(batch, selectedHolderId);
          if (st.items.length) {
            const byCode = new Map(st.items.map((it) => [it.scheme_code, it]));
            setSchemes((prev) => prev.map((r) => byCode.get(r.scheme_code) ?? r));
          }
        }
        setPendingEnrichCodes((prev) => {
          const next = new Set(prev);
          batch.forEach((c) => {
            if (!pendingSet.has(c)) next.delete(c);
            else next.add(c);
          });
          return next;
        });
      } catch {
        setPendingEnrichCodes((prev) => {
          const next = new Set(prev);
          batch.forEach((c) => next.delete(c));
          return next;
        });
      }
    };

    const obs = new IntersectionObserver(
      (entries) => {
        let added = false;
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const el = entry.target as HTMLElement;
          const code = el.dataset.schemeCode;
          if (!code || sentEnrichSessionRef.current.has(code)) continue;
          viewportQueueBufRef.current.add(code);
          added = true;
        }
        if (added) {
          if (viewportFlushTimerRef.current) clearTimeout(viewportFlushTimerRef.current);
          viewportFlushTimerRef.current = setTimeout(() => {
            void flushBatch();
          }, 220);
        }
      },
      { rootMargin: "120px 0px" },
    );

    tbody.querySelectorAll<HTMLElement>('tr[data-needs-quant="1"]').forEach((el) => obs.observe(el));
    return () => {
      obs.disconnect();
      if (viewportFlushTimerRef.current) clearTimeout(viewportFlushTimerRef.current);
    };
  }, [schemes, selectedHolderId, tab]);

  // Poll live status while background TER / Quant workers are running for visible rows
  const trackedCodesKey = trackedEnrichCodes.join(",");
  const pendingEnrichCount = pendingEnrichCodes.size;
  React.useEffect(() => {
    if (tab !== "screener" || pendingEnrichCount === 0 || !trackedCodesKey) return;
    const trackedList = trackedCodesKey.split(",").filter(Boolean);
    let polls = 0;
    let inFlight = false;
    let cancelled = false;
    const timer = setInterval(async () => {
      if (inFlight || cancelled) return;
      inFlight = true;
      polls += 1;
      try {
        const res = await fetchMfScreenerEnrichStatus(trackedList, selectedHolderId);
        if (cancelled) return;
        if (res.items.length) {
          const byCode = new Map(res.items.map((it) => [it.scheme_code, it]));
          setSchemes((prev) => prev.map((r) => byCode.get(r.scheme_code) ?? r));
        }
        const stillPending = new Set(res.pending_codes);
        setPendingEnrichCodes(stillPending);
        if (stillPending.size === 0 || polls >= 120) {
          clearInterval(timer);
          if (polls >= 120) setPendingEnrichCodes(new Set());
          const shouldResort =
            batchScoringActiveRef.current ||
            sortBy === "quant_score" ||
            sortBy === "expense_ratio" ||
            sortBy === "aum_cr";
          batchScoringActiveRef.current = false;
          setBatchEnriching(false);
          if (shouldResort) {
            void loadScreener();
          }
        }
      } catch {
        if (polls >= 10) {
          clearInterval(timer);
          setPendingEnrichCodes(new Set());
          batchScoringActiveRef.current = false;
          setBatchEnriching(false);
        }
      } finally {
        inFlight = false;
      }
    }, 1200);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [loadScreener, pendingEnrichCount, selectedHolderId, sortBy, tab, trackedCodesKey]);

  const handleScoreRemaining = React.useCallback(async () => {
    setBatchEnriching(true);
    batchScoringActiveRef.current = true;
    try {
      const res = await enqueueFilteredMfEnrich({
        q,
        broad_category: broadCat,
        sebi_category: sebiCat,
        amc,
        plan,
        option,
        watchlist_only: watchlistOnly,
        held_only: heldOnly,
        holder_id: selectedHolderId,
        max_items: 150,
      });
      if (res.refresh_interval_days) setRefreshIntervalDays(res.refresh_interval_days);
      const targets = res.target_codes ?? [];
      targets.forEach((c) => sentEnrichSessionRef.current.add(c));
      if (targets.length) {
        setTrackedEnrichCodes((prev) => Array.from(new Set([...targets, ...prev])).slice(0, 180));
      }
      const pending = new Set(res.pending_codes);
      setPendingEnrichCodes(pending);
      if (pending.size === 0) {
        batchScoringActiveRef.current = false;
        setBatchEnriching(false);
        await loadScreener();
      }
    } catch {
      batchScoringActiveRef.current = false;
      setBatchEnriching(false);
    }
  }, [amc, broadCat, heldOnly, loadScreener, option, plan, q, sebiCat, selectedHolderId, watchlistOnly]);

  const handleSyncCatalog = async (force = false) => {
    setSyncingCatalog(true);
    setSyncMsg(null);
    try {
      const r = await syncMfResearchCatalog(force);
      if (r.status === "SUCCESS") {
        setSyncMsg(`Synced ${r.catalog_count?.toLocaleString("en-IN")} AMFI schemes (${r.matched_kuvera?.toLocaleString("en-IN")} matched with returns & volatility).`);
      } else if (r.status === "SKIPPED_COOLDOWN") {
        setSyncMsg(`Catalog already up to date (${r.catalog_count?.toLocaleString("en-IN")} schemes).`);
      } else {
        setSyncMsg(r.message ?? "Sync failed");
      }
      await loadFilters();
      await loadScreener();
    } catch (e) {
      setSyncMsg(e instanceof Error ? e.message : "Catalog sync error");
    } finally {
      setSyncingCatalog(false);
    }
  };

  const loadedFactsheetRef = React.useRef<string | null>(null);
  const loadFactsheetData = React.useCallback(async (schemeCode: string, refresh = false) => {
    const cacheKey = `${schemeCode}:${selectedHolderId ?? "all"}`;
    loadedFactsheetRef.current = cacheKey;
    setBtCode(schemeCode);
    setLoadingFactsheet(true);
    setFactsheetErr(null);
    try {
      const data = await fetchMfFactsheet(schemeCode, refresh, selectedHolderId);
      setFactsheet(data);
    } catch (e) {
      loadedFactsheetRef.current = null;
      setFactsheetErr(e instanceof Error ? e.message : "Failed to load scheme factsheet");
    } finally {
      setLoadingFactsheet(false);
    }
  }, [selectedHolderId]);

  const openFactsheet = React.useCallback(
    async (schemeCode: string, refresh = false) => {
      if (refresh) {
        await loadFactsheetData(schemeCode, true);
        return;
      }
      setTab("factsheet", { code: schemeCode }, "push");
    },
    [loadFactsheetData, setTab],
  );

  React.useEffect(() => {
    if (tab !== "factsheet") return;
    const desiredKey = `${activeCode}:${selectedHolderId ?? "all"}`;
    if (loadedFactsheetRef.current === desiredKey && factsheet?.scheme.scheme_code === activeCode) {
      return;
    }
    loadFactsheetData(activeCode, false);
  }, [activeCode, factsheet?.scheme.scheme_code, loadFactsheetData, selectedHolderId, tab]);

  const toggleWatchlist = async (row: MfCatalogScheme, e?: React.MouseEvent) => {
    e?.stopPropagation();
    try {
      if (row.is_watched) {
        await removeMfWatchlist(row.scheme_code);
      } else {
        await addMfWatchlist(row.scheme_code);
      }
      await loadScreener();
      await loadFilters();
      if (factsheet && factsheet.scheme.scheme_code === row.scheme_code) {
        setFactsheet({ ...factsheet, scheme: { ...factsheet.scheme, is_watched: !row.is_watched } });
      }
    } catch {
      // ignore
    }
  };

  const toggleCompareCode = (code: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    const next = compareCodes.includes(code)
      ? compareCodes.filter((c) => c !== code)
      : compareCodes.length >= 4
        ? [...compareCodes.slice(1), code]
        : [...compareCodes, code];
    updateSearchParams({ codes: next.length ? next.join(",") : null }, "replace");
  };

  const loadedCompareKeyRef = React.useRef<string>("");
  const loadCompareData = React.useCallback(async (list: string[]) => {
    if (list.length < 2) {
      setCompareErr("Select 2 to 4 funds from the Screener to compare side-by-side.");
      return;
    }
    const key = list.join(",");
    loadedCompareKeyRef.current = key;
    setCompareBusy(true);
    setCompareErr(null);
    try {
      const res = await compareMfSchemes(list);
      setCompareData(res);
    } catch (e) {
      loadedCompareKeyRef.current = "";
      setCompareErr(e instanceof Error ? e.message : "Comparison failed");
    } finally {
      setCompareBusy(false);
    }
  }, []);

  const runCompare = React.useCallback(
    async (codesToRun?: string[]) => {
      const list = codesToRun ?? compareCodes;
      if (list.length < 2) {
        setCompareErr("Select 2 to 4 funds from the Screener to compare side-by-side.");
        return;
      }
      const nextCodesParam = list.join(",");
      if (tab === "compare" && urlCodesParam === nextCodesParam) {
        await loadCompareData(list);
      } else {
        setTab("compare", { codes: nextCodesParam }, "push");
      }
    },
    [compareCodes, loadCompareData, setTab, tab, urlCodesParam],
  );

  React.useEffect(() => {
    if (tab !== "compare") return;
    if (compareCodes.length < 2) return;
    const key = compareCodes.join(",");
    if (loadedCompareKeyRef.current === key && compareData) return;
    loadCompareData(compareCodes);
  }, [compareCodes, compareData, loadCompareData, tab]);

  const loadPortfolioOverlap = React.useCallback(async () => {
    try {
      setHeldOverlap(await fetchHeldPortfolioOverlap(selectedHolderId));
    } catch {
      // ignore
    }
  }, [selectedHolderId]);

  React.useEffect(() => {
    if (tab === "compare") {
      loadPortfolioOverlap();
    }
  }, [loadPortfolioOverlap, tab]);

  const handleBacktest = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setBtBusy(true);
    setBtErr(null);
    try {
      const res = await runMfBacktest(btCode, {
        mode: btMode,
        amount: btAmount,
        start_date: btStart,
        end_date: btEnd,
        step_up_pct: btMode === "SIP" ? btStepUp : 0,
      });
      setBtRes(res);
    } catch (err) {
      setBtErr(err instanceof Error ? err.message : "Backtest failed");
    } finally {
      setBtBusy(false);
    }
  };

  const handleImportHoldings = async () => {
    if (!factsheet || !holdingsText.trim()) return;
    setHoldingsBusy(true);
    setHoldingsErr(null);
    try {
      const updated = await importMfHoldings(factsheet.scheme.scheme_code, { raw_text: holdingsText });
      setFactsheet({ ...factsheet, holdings: updated, scheme: { ...factsheet.scheme, has_holdings: true } });
      setShowHoldingsModal(false);
      setHoldingsText("");
    } catch (err) {
      setHoldingsErr(err instanceof Error ? err.message : "Failed to parse holdings");
    } finally {
      setHoldingsBusy(false);
    }
  };

  // ECharts options
  const growth10kOption = React.useMemo<echarts.EChartsOption>(() => {
    if (!factsheet?.chart_series.length) return {};
    return {
      tooltip: { trigger: "axis" },
      legend: { type: "scroll", top: 0, textStyle: { fontSize: 11 } },
      grid: { left: 60, right: 18, top: 38, bottom: 28 },
      xAxis: {
        type: "category",
        data: factsheet.chart_series.map((p) => formatDateIN(p.date)),
        axisLabel: { fontSize: 10, hideOverlap: true },
      },
      yAxis: { type: "value", axisLabel: { formatter: (v: number) => formatINRCompact(v) } },
      series: [
        {
          name: factsheet.scheme.scheme_name,
          type: "line",
          smooth: true,
          areaStyle: { opacity: 0.14 },
          data: factsheet.chart_series.map((p) => p.fund_10k),
          itemStyle: { color: "#10b981" },
          symbol: "none",
        },
        ...(factsheet.chart_series.some((p) => p.bench_10k !== null)
          ? [
              {
                name: factsheet.benchmark_name,
                type: "line" as const,
                smooth: true,
                lineStyle: { type: "dashed" as const },
                data: factsheet.chart_series.map((p) => p.bench_10k),
                itemStyle: { color: "#38bdf8" },
                symbol: "none",
              },
            ]
          : []),
      ],
    };
  }, [factsheet]);

  const rollingChartOption = React.useMemo<echarts.EChartsOption>(() => {
    const roll = factsheet?.rolling_returns?.[rollingWin];
    if (!roll?.series?.length) return {};
    return {
      tooltip: { trigger: "axis" },
      legend: { type: "scroll", top: 0, textStyle: { fontSize: 11 } },
      grid: { left: 54, right: 18, top: 38, bottom: 28 },
      xAxis: {
        type: "category",
        data: roll.series.map((p) => formatDateIN(p.date)),
        axisLabel: { fontSize: 10, hideOverlap: true },
      },
      yAxis: { type: "value", axisLabel: { formatter: (v: number) => `${v}%` } },
      series: [
        {
          name: `${rollingWin} Rolling CAGR`,
          type: "line",
          smooth: true,
          areaStyle: { opacity: 0.12 },
          data: roll.series.map((p) => p.fund_pct),
          itemStyle: { color: "#10b981" },
          symbol: "none",
        },
        ...(roll.series.some((p) => p.benchmark_pct !== null)
          ? [
              {
                name: `${factsheet?.benchmark_name ?? "Benchmark"} ${rollingWin} Rolling`,
                type: "line" as const,
                smooth: true,
                lineStyle: { type: "dashed" as const },
                data: roll.series.map((p) => p.benchmark_pct),
                itemStyle: { color: "#f59e0b" },
                symbol: "none",
              },
            ]
          : []),
      ],
    };
  }, [factsheet, rollingWin]);

  const sectorChartOption = React.useMemo<echarts.EChartsOption>(() => {
    const secs = factsheet?.holdings?.sectors ?? [];
    if (!secs.length) return {};
    return {
      tooltip: { trigger: "item", formatter: "{b}: {c}%" },
      series: [
        {
          type: "pie",
          radius: ["45%", "72%"],
          data: secs.slice(0, 8).map((s) => ({ name: s.sector, value: s.weight_pct })),
          label: { fontSize: 11 },
        },
      ],
    };
  }, [factsheet]);

  const idcwFyChartOption = React.useMemo<echarts.EChartsOption>(() => {
    const rows = [...(factsheet?.idcw_analysis?.fy_breakdown ?? [])].reverse();
    if (!rows.length) return {};
    return {
      tooltip: { trigger: "axis" },
      legend: { type: "scroll", top: 0, textStyle: { fontSize: 11 } },
      grid: { left: 48, right: 18, top: 38, bottom: 28 },
      xAxis: {
        type: "category",
        data: rows.map((r) => (r.is_ytd ? `${r.fy} (YTD)` : r.fy)),
        axisLabel: { fontSize: 10, hideOverlap: true },
      },
      yAxis: { type: "value", axisLabel: { formatter: (v: number) => `${v}%` } },
      series: [
        {
          name: "IDCW Payout Yield %",
          type: "bar",
          data: rows.map((r) => r.annual_payout_yield_pct),
          itemStyle: { color: "#f59e0b", borderRadius: [3, 3, 0, 0] },
        },
        {
          name: "NAV Price Change %",
          type: "bar",
          data: rows.map((r) => r.nav_change_pct),
          itemStyle: { color: "#38bdf8", borderRadius: [3, 3, 0, 0] },
        },
        {
          name: "True Total Return %",
          type: "line",
          smooth: true,
          data: rows.map((r) => r.total_return_pct),
          itemStyle: { color: "#10b981" },
          lineStyle: { width: 2 },
        },
      ],
    };
  }, [factsheet]);

  const compare10kOption = React.useMemo<echarts.EChartsOption>(() => {
    if (!compareData?.rebased_series?.length) return {};
    return {
      tooltip: { trigger: "axis" },
      legend: { type: "scroll", top: 0, textStyle: { fontSize: 11 } },
      grid: { left: 60, right: 18, top: 38, bottom: 28 },
      xAxis: {
        type: "category",
        data: compareData.rebased_series.map((r) => formatDateIN(String(r.date))),
        axisLabel: { fontSize: 10, hideOverlap: true },
      },
      yAxis: { type: "value", axisLabel: { fontSize: 10, formatter: (v: number) => formatINRCompact(v) } },
      series: compareData.schemes.map((s, idx) => ({
        name: s.scheme_name,
        type: "line" as const,
        smooth: true,
        connectNulls: true,
        symbol: "none",
        itemStyle: { color: COMPARE_COLORS[idx % COMPARE_COLORS.length] },
        data: compareData.rebased_series.map((r) => (typeof r[s.scheme_code] === "number" ? (r[s.scheme_code] as number) : null)),
      })),
    };
  }, [compareData]);

  const compareRollingOption = React.useMemo<echarts.EChartsOption>(() => {
    if (!compareData?.rolling_3y_series?.length) return {};
    return {
      tooltip: { trigger: "axis" },
      legend: { type: "scroll", top: 0, textStyle: { fontSize: 11 } },
      grid: { left: 54, right: 18, top: 38, bottom: 28 },
      xAxis: {
        type: "category",
        data: compareData.rolling_3y_series.map((r) => formatDateIN(String(r.date))),
        axisLabel: { fontSize: 10, hideOverlap: true },
      },
      yAxis: { type: "value", axisLabel: { fontSize: 10, formatter: (v: number) => `${v}%` } },
      series: compareData.schemes.map((s, idx) => ({
        name: s.scheme_name,
        type: "line" as const,
        smooth: true,
        connectNulls: true,
        symbol: "none",
        itemStyle: { color: COMPARE_COLORS[idx % COMPARE_COLORS.length] },
        data: compareData.rolling_3y_series.map((r) =>
          typeof r[s.scheme_code] === "number" ? (r[s.scheme_code] as number) : null,
        ),
      })),
    };
  }, [compareData]);

  const btChartOption = React.useMemo<echarts.EChartsOption>(() => {
    if (!btRes?.curve?.length) return {};
    return {
      tooltip: { trigger: "axis" },
      legend: { type: "scroll", top: 0, textStyle: { fontSize: 11 } },
      grid: { left: 64, right: 18, top: 38, bottom: 28 },
      xAxis: {
        type: "category",
        data: btRes.curve.map((p) => formatDateIN(p.date)),
        axisLabel: { fontSize: 10, hideOverlap: true },
      },
      yAxis: { type: "value", axisLabel: { formatter: (v: number) => formatINRCompact(v) } },
      series: [
        {
          name: "Total Invested",
          type: "line",
          lineStyle: { type: "dashed" },
          data: btRes.curve.map((p) => p.invested),
          itemStyle: { color: "#94a3b8" },
          symbol: "none",
        },
        {
          name: "Portfolio Value",
          type: "line",
          smooth: true,
          areaStyle: { opacity: 0.16 },
          data: btRes.curve.map((p) => p.value),
          itemStyle: { color: "#10b981" },
          symbol: "none",
        },
      ],
    };
  }, [btRes]);

  return (
    <AppShell>
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Compass className="h-5 w-5 text-emerald-500" />
            <h1 className="text-xl font-semibold tracking-tight">Mutual Fund Research &amp; Quant Lab</h1>
          </div>
          <p className="text-xs text-[var(--muted-foreground)]">
            All-India AMFI Screener, TER &amp; AUM, Rolling Returns, Risk/Alpha Ratios, KoshX Quant Score, Overlap &amp; Real-NAV Backtester
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {compareCodes.length > 0 && (
            <Button size="sm" variant="default" onClick={() => runCompare()}>
              <GitCompare className="h-3.5 w-3.5" />
              Compare ({compareCodes.length})
            </Button>
          )}
          <Button size="sm" variant="outline" disabled={syncingCatalog} onClick={() => handleSyncCatalog(false)}>
            <RefreshCw className={cn("h-3.5 w-3.5", syncingCatalog && "animate-spin")} />
            {syncingCatalog ? "Syncing Catalog..." : filtersMeta?.catalog_count ? `Sync Catalog (${filtersMeta.catalog_count.toLocaleString("en-IN")})` : "Sync AMFI + Kuvera Catalog"}
          </Button>
        </div>
      </div>

      {syncMsg && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-400">
          {syncMsg}
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--card)] p-1.5">
        {(
          [
            ["screener", "Screener", Search],
            ["factsheet", "Factsheet & Quant", BarChart3],
            ["compare", `Comparator (${compareCodes.length})`, GitCompare],
            ["backtest", "SIP Backtester", History],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => {
              if (id === "factsheet") {
                setTab("factsheet", { code: activeCode }, "push");
              } else if (id === "backtest") {
                setTab("backtest", { code: btCode || activeCode }, "push");
              } else if (id === "compare") {
                setTab("compare", compareCodes.length ? { codes: compareCodes.join(",") } : undefined, "push");
              } else {
                setTab(id, undefined, "push");
              }
            }}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer",
              tab === id
                ? "bg-emerald-500/15 text-emerald-400 border border-emerald-500/30"
                : "text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)]",
            )}
          >
            <Icon className="h-3.5 w-3.5" />
            {label}
          </button>
        ))}
      </div>

      {/* TAB 1: SCREENER */}
      {tab === "screener" && (
        <div className="space-y-4">
          {filtersMeta && filtersMeta.catalog_count === 0 && (
            <Card className="border-amber-500/40 bg-amber-500/5">
              <CardContent className="p-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-medium">All-India AMFI Scheme Catalog Not Synced Yet</p>
                  <p className="text-xs text-[var(--muted-foreground)]">
                    Sync once to index all active Indian mutual fund schemes with 1Y/3Y/5Y CAGR, volatility, and Direct/Regular pairs (~1.5 MB).
                  </p>
                </div>
                <Button size="sm" onClick={() => handleSyncCatalog(false)} disabled={syncingCatalog}>
                  <RefreshCw className={cn("h-3.5 w-3.5", syncingCatalog && "animate-spin")} />
                  Sync Catalog Now
                </Button>
              </CardContent>
            </Card>
          )}

          {/* Filter Strip */}
          <Card>
            <CardContent className="p-3.5 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
                <div className="lg:col-span-2 relative">
                  <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-[var(--muted-foreground)]" />
                  <input
                    value={q}
                    onChange={(e) => setQ(e.target.value)}
                    placeholder="Search scheme, AMFI code, or AMC..."
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] pl-9 pr-3 text-xs outline-none focus:border-emerald-500"
                  />
                </div>
                <select
                  value={broadCat}
                  onChange={(e) => {
                    updateSearchParams({
                      broad: e.target.value || null,
                      sebi: null,
                      offset: null,
                    });
                  }}
                  className="h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs outline-none"
                >
                  <option value="">All Broad Categories</option>
                  {(filtersMeta?.broad_categories ?? []).map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
                <select
                  value={sebiCat}
                  onChange={(e) => {
                    updateSearchParams({
                      sebi: e.target.value || null,
                      offset: null,
                    });
                  }}
                  className="h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs outline-none"
                >
                  <option value="">All SEBI Sub-Categories</option>
                  {(filtersMeta?.sebi_categories ?? []).map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
                <select
                  value={amc}
                  onChange={(e) => {
                    updateSearchParams({
                      amc: e.target.value || null,
                      offset: null,
                    });
                  }}
                  className="h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs outline-none"
                >
                  <option value="">All AMCs</option>
                  {(filtersMeta?.amcs ?? []).map((a) => (
                    <option key={a} value={a}>{a}</option>
                  ))}
                </select>
                <select
                  value={`${sortBy}:${sortDir}`}
                  onChange={(e) => {
                    const [sb, sd] = e.target.value.split(":");
                    updateSearchParams({
                      sort: sb === "return_3y" ? null : sb,
                      dir: sd === "desc" ? null : sd,
                      offset: null,
                    });
                  }}
                  className="h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs outline-none"
                >
                  <option value="return_3y:desc">Sort: 3Y CAGR (High → Low)</option>
                  <option value="return_5y:desc">Sort: 5Y CAGR (High → Low)</option>
                  <option value="return_1y:desc">Sort: 1Y Return (High → Low)</option>
                  <option value="quant_score:desc">Sort: KoshX Quant Score</option>
                  <option value="aum_cr:desc">Sort: AUM (High → Low)</option>
                  <option value="expense_ratio:asc">Sort: TER (Low → High)</option>
                  <option value="volatility:asc">Sort: Volatility (Low → High)</option>
                  <option value="scheme_name:asc">Sort: Name (A → Z)</option>
                </select>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={plan}
                    onChange={(e) => {
                      updateSearchParams({
                        plan: e.target.value === "DIRECT" ? null : e.target.value,
                        offset: null,
                      });
                    }}
                    className="h-7 rounded border border-[var(--border)] bg-[var(--background)] px-2 text-xs"
                  >
                    <option value="DIRECT">Direct Plan</option>
                    <option value="REGULAR">Regular Plan</option>
                    <option value="ALL">All Plans</option>
                  </select>
                  <select
                    value={option}
                    onChange={(e) => {
                      updateSearchParams({
                        opt: e.target.value === "GROWTH" ? null : e.target.value,
                        offset: null,
                      });
                    }}
                    className="h-7 rounded border border-[var(--border)] bg-[var(--background)] px-2 text-xs"
                  >
                    <option value="GROWTH">Growth Option</option>
                    <option value="IDCW">IDCW / Dividend</option>
                    <option value="ALL">All Options</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      updateSearchParams({
                        watch: watchlistOnly ? null : "1",
                        offset: null,
                      });
                    }}
                    className={cn(
                      "inline-flex items-center gap-1 rounded border px-2.5 py-1 text-xs cursor-pointer",
                      watchlistOnly ? "border-amber-500/40 bg-amber-500/15 text-amber-400" : "border-[var(--border)] text-[var(--muted-foreground)]",
                    )}
                  >
                    <Star className="h-3 w-3" />
                    Watchlist ({filtersMeta?.watchlist_count ?? 0})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const turningOn = !heldOnly;
                      updateSearchParams({
                        held: turningOn ? "1" : null,
                        ...(turningOn && plan === "DIRECT" && option === "GROWTH"
                          ? { plan: "ALL", opt: "ALL" }
                          : {}),
                        offset: null,
                      });
                    }}
                    title="Filter strictly to mutual fund schemes you currently hold (excludes exited schemes)"
                    className={cn(
                      "inline-flex items-center gap-1 rounded border px-2.5 py-1 text-xs cursor-pointer",
                      heldOnly ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-400" : "border-[var(--border)] text-[var(--muted-foreground)]",
                    )}
                  >
                    <CheckCircle2 className="h-3 w-3" />
                    My Current Holdings
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-[var(--muted-foreground)] font-mono-num">
                  {pendingEnrichCount > 0 && (
                    <span className="inline-flex items-center gap-1 rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-400">
                      <RefreshCw className="h-3 w-3 animate-spin" />
                      Calculating TER &amp; Score ({pendingEnrichCount}) • {refreshIntervalDays}d cache
                    </span>
                  )}
                  {screenerTotal > 0 && (
                    <Badge variant={screenerScoredCount >= screenerTotal ? "emerald" : "outline"}>
                      {screenerScoredCount.toLocaleString("en-IN")} / {screenerTotal.toLocaleString("en-IN")} scored
                    </Badge>
                  )}
                  {screenerScoredCount < screenerTotal && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={batchEnriching}
                      onClick={handleScoreRemaining}
                      className="h-7 px-2.5 text-[11px]"
                    >
                      <Sparkles className="h-3 w-3 text-emerald-400" />
                      {batchEnriching
                        ? "Scoring Batch..."
                        : screenerTotal - screenerScoredCount > 150
                          ? "Score Top 150 Unscored"
                          : `Score Remaining (${(screenerTotal - screenerScoredCount).toLocaleString("en-IN")})`}
                    </Button>
                  )}
                  <span>
                    {loadingScreener ? "Loading..." : `${screenerTotal.toLocaleString("en-IN")} matching schemes`}
                  </span>
                </div>
              </div>
            </CardContent>
          </Card>

          {(sortBy === "quant_score" || sortBy === "expense_ratio" || sortBy === "aum_cr") &&
            screenerTotal > 0 &&
            screenerScoredCount < screenerTotal && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3.5 py-2 text-xs">
                <span className="text-[var(--muted-foreground)]">
                  <strong className="text-amber-400">{screenerScoredCount.toLocaleString("en-IN")}</strong> of{" "}
                  <strong className="text-[var(--foreground)]">{screenerTotal.toLocaleString("en-IN")}</strong> matching schemes have Quant Score / TER computed yet (unscored funds rank at the bottom; nightly pre-warming refreshes Direct Growth schemes every {refreshIntervalDays} days).
                </span>
                <Button size="sm" variant="outline" disabled={batchEnriching} onClick={handleScoreRemaining} className="h-7 text-[11px]">
                  <Sparkles className="h-3 w-3 text-emerald-400" />
                  {batchEnriching ? "Scoring & Re-sorting..." : "Score Remaining & Re-Sort"}
                </Button>
              </div>
            )}

          {/* Screener Table */}
          <Card>
            <CardContent className="p-0 overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="border-b border-[var(--border)] bg-[var(--muted)]/40 text-[var(--muted-foreground)]">
                  <tr>
                    <th className="px-3 py-2.5 text-left font-medium w-16">Watch/Cmp</th>
                    <th className="px-3 py-2.5 text-left font-medium">Scheme</th>
                    <th className="px-3 py-2.5 text-left font-medium">Category</th>
                    <th className="px-3 py-2.5 text-right font-medium">NAV</th>
                    <th className="px-3 py-2.5 text-right font-medium">1Y</th>
                    <th className="px-3 py-2.5 text-right font-medium">3Y CAGR</th>
                    <th className="px-3 py-2.5 text-right font-medium">5Y CAGR</th>
                    <th className="px-3 py-2.5 text-right font-medium">Vol</th>
                    <th className="px-3 py-2.5 text-right font-medium">TER / Score</th>
                  </tr>
                </thead>
                <tbody ref={screenerBodyRef} className="divide-y divide-[var(--border)]">
                  {schemes.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="px-4 py-8 text-center text-[var(--muted-foreground)]">
                        {loadingScreener ? "Searching catalog..." : "No schemes match these filters."}
                      </td>
                    </tr>
                  ) : (
                    schemes.map((row) => {
                      const inCmp = compareCodes.includes(row.scheme_code);
                      const isEnriching = pendingEnrichCodes.has(row.scheme_code);
                      const needsQuant = row.quant_score === null || Boolean(row.quant_stale);
                      return (
                        <tr
                          key={row.scheme_code}
                          data-scheme-code={row.scheme_code}
                          data-needs-quant={needsQuant ? "1" : "0"}
                          onClick={() => openFactsheet(row.scheme_code)}
                          className="hover:bg-[var(--muted)]/30 cursor-pointer transition-colors"
                        >
                          <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                title={row.is_watched ? "Remove from watchlist" : "Add to watchlist"}
                                onClick={(e) => toggleWatchlist(row, e)}
                                className={cn(
                                  "cursor-pointer",
                                  row.is_watched ? "text-amber-400" : "text-[var(--muted-foreground)] hover:text-amber-400",
                                )}
                              >
                                <Star className={cn("h-3.5 w-3.5", row.is_watched && "fill-amber-400")} />
                              </button>
                              <input
                                type="checkbox"
                                title="Select to compare (up to 4)"
                                checked={inCmp}
                                onChange={() => {}}
                                onClick={(e) => toggleCompareCode(row.scheme_code, e)}
                                className="h-3.5 w-3.5 accent-emerald-500 cursor-pointer"
                              />
                            </div>
                          </td>
                          <td className="px-3 py-2.5 max-w-[360px]">
                            <div className="font-medium leading-snug">{row.full_scheme_name || row.scheme_name}</div>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--muted-foreground)]">
                              <Badge variant={row.plan === "DIRECT" ? "emerald" : "amber"}>
                                {row.plan === "DIRECT" ? "Direct" : "Regular"}
                              </Badge>
                              <Badge variant={row.option === "GROWTH" ? "outline" : "amber"}>
                                {row.option_label || (row.option === "GROWTH" ? "Growth Option" : "IDCW Option")}
                              </Badge>
                              {row.is_held && <Badge variant="emerald">Held</Badge>}
                              <span className="font-mono-num">{row.scheme_code}</span>
                              {row.amc && <span>• {row.amc}</span>}
                            </div>
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="text-[11px]">{row.sebi_category ?? "—"}</div>
                            <div className="text-[10px] text-[var(--muted-foreground)]">{row.broad_category ?? ""}</div>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono-num">
                            {row.latest_nav !== null ? `₹${row.latest_nav.toFixed(2)}` : "—"}
                          </td>
                          <td className={cn("px-3 py-2.5 text-right font-mono-num", (row.return_1y ?? 0) >= 0 ? "text-emerald-500" : "text-rose-500")}>
                            {fmtPct(row.return_1y)}
                          </td>
                          <td className={cn("px-3 py-2.5 text-right font-mono-num font-medium", (row.return_3y ?? 0) >= 0 ? "text-emerald-500" : "text-rose-500")}>
                            {fmtPct(row.return_3y)}
                          </td>
                          <td className={cn("px-3 py-2.5 text-right font-mono-num", (row.return_5y ?? 0) >= 0 ? "text-emerald-500" : "text-rose-500")}>
                            {fmtPct(row.return_5y)}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono-num text-[var(--muted-foreground)]">
                            {row.volatility !== null ? `${row.volatility.toFixed(1)}%` : "—"}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono-num">
                            {isEnriching ? (
                              <div className="inline-flex flex-col items-end gap-0.5">
                                <span className="inline-flex items-center gap-1 text-[11px] text-emerald-400">
                                  <RefreshCw className="h-3 w-3 animate-spin" />
                                  Calculating...
                                </span>
                                {row.quant_score !== null && (
                                  <Badge variant={row.quant_score >= 70 ? "emerald" : row.quant_score >= 50 ? "amber" : "rose"}>
                                    Score {row.quant_score.toFixed(0)}
                                  </Badge>
                                )}
                              </div>
                            ) : (
                              <>
                                <div className={row.expense_ratio === null && row.quant_score !== null ? "text-[11px] text-[var(--muted-foreground)]" : ""}>
                                  {row.expense_ratio !== null
                                    ? `${row.expense_ratio.toFixed(2)}% TER`
                                    : row.quant_score !== null
                                      ? "TER N/A"
                                      : "Click for Quant"}
                                </div>
                                {row.quant_score !== null && (
                                  <Badge
                                    title={
                                      row.quant_computed_at
                                        ? `Cached ${formatDateIN(row.quant_computed_at.slice(0, 10))} (auto-refreshes every ${refreshIntervalDays} days)`
                                        : `Auto-refreshes every ${refreshIntervalDays} days`
                                    }
                                    variant={row.quant_score >= 70 ? "emerald" : row.quant_score >= 50 ? "amber" : "rose"}
                                  >
                                    Score {row.quant_score.toFixed(0)}
                                  </Badge>
                                )}
                              </>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </CardContent>
          </Card>

          {screenerTotal > 50 && (
            <div className="flex items-center justify-between text-xs text-[var(--muted-foreground)]">
              <span>Showing {offset + 1}–{Math.min(offset + 50, screenerTotal)} of {screenerTotal}</span>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={offset === 0}
                  onClick={() => {
                    const next = Math.max(0, offset - 50);
                    updateSearchParams({ offset: next === 0 ? null : String(next) });
                  }}
                >
                  Previous
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={offset + 50 >= screenerTotal}
                  onClick={() => updateSearchParams({ offset: String(offset + 50) })}
                >
                  Next
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: DEEP FACTSHEET & QUANT LAB */}
      {tab === "factsheet" && (
        <div className="space-y-5">
          {loadingFactsheet && (
            <Card>
              <CardContent className="p-8 text-center text-xs text-[var(--muted-foreground)]">
                Fetching historical daily NAVs, TER, AUM, Fund Manager info, and running Quant Analytics for AMFI {activeCode}...
              </CardContent>
            </Card>
          )}
          {factsheetErr && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-400">
              {factsheetErr}
            </div>
          )}

          {!loadingFactsheet && factsheet && (
            <>
              {/* Scheme Title & Quick Actions */}
              <Card>
                <CardContent className="p-4 flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-1.5 max-w-3xl">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="outline">{factsheet.scheme.sebi_category ?? factsheet.scheme.broad_category}</Badge>
                      <Badge variant={factsheet.scheme.plan === "DIRECT" ? "emerald" : "amber"}>
                        {factsheet.scheme.plan} {factsheet.scheme.option}
                      </Badge>
                      {factsheet.scheme.crisil_rating && <Badge variant="outline">{factsheet.scheme.crisil_rating}</Badge>}
                      {factsheet.scheme.fund_rating && (
                        <Badge variant="amber">{"★".repeat(factsheet.scheme.fund_rating)}</Badge>
                      )}
                      {factsheet.scheme.is_held && <Badge variant="emerald">In Your Current Portfolio</Badge>}
                      {factsheet.is_total_return_adjusted && (
                        <Badge variant="emerald">Total Return (IDCW Reinvested)</Badge>
                      )}
                    </div>
                    <h2 className="text-lg font-semibold">
                      {factsheet.meta.full_scheme_name || factsheet.scheme.scheme_name}
                    </h2>
                    <p className="text-xs text-[var(--muted-foreground)]">
                      AMFI <span className="font-mono-num">{factsheet.scheme.scheme_code}</span>
                      {factsheet.scheme.isin_growth && <> • ISIN <span className="font-mono-num">{factsheet.scheme.isin_growth}</span></>}
                      {factsheet.scheme.amc && <> • {factsheet.scheme.amc}</>}
                      {factsheet.scheme.inception_date && <> • Inception {formatDateIN(factsheet.scheme.inception_date)}</>}
                      {factsheet.growth_counterpart && (
                        <>
                          {" • "}
                          <button
                            type="button"
                            onClick={() => openFactsheet(factsheet.growth_counterpart!.scheme_code)}
                            className="text-emerald-400 hover:underline cursor-pointer"
                          >
                            View Growth Twin ({factsheet.growth_counterpart.scheme_code})
                          </button>
                        </>
                      )}
                    </p>
                    {factsheet.scheme.fund_manager && (
                      <p className="text-xs">
                        <span className="text-[var(--muted-foreground)]">Fund Managers:</span> {factsheet.scheme.fund_manager}
                      </p>
                    )}
                    {factsheet.meta.investment_objective && (
                      <p className="text-[11px] text-[var(--muted-foreground)] leading-relaxed">
                        {factsheet.meta.investment_objective}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-col items-end gap-2">
                    <div className="text-right">
                      <p className="text-[11px] text-[var(--muted-foreground)]">
                        Latest NAV {factsheet.scheme.nav_date ? `(${formatDateIN(factsheet.scheme.nav_date)})` : ""}
                      </p>
                      <p className="text-2xl font-bold font-mono-num">
                        {factsheet.scheme.latest_nav !== null ? `₹${factsheet.scheme.latest_nav.toFixed(4)}` : "—"}
                      </p>
                    </div>
                    <div className="flex flex-wrap justify-end gap-1.5">
                      {factsheet.held_asset_id && (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => router.push(`/mutual-funds/${factsheet.held_asset_id}`)}
                        >
                          <TrendingUp className="h-3.5 w-3.5 text-emerald-400" />
                          Switch to Portfolio Holding
                        </Button>
                      )}
                      <Button size="sm" variant="outline" onClick={() => toggleWatchlist(factsheet.scheme)}>
                        <Star className={cn("h-3.5 w-3.5", factsheet.scheme.is_watched && "fill-amber-400 text-amber-400")} />
                        {factsheet.scheme.is_watched ? "Watched" : "Watch"}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          const next = compareCodes.includes(factsheet.scheme.scheme_code)
                            ? compareCodes
                            : [...compareCodes, factsheet.scheme.scheme_code].slice(-4);
                          if (next.length >= 2) {
                            runCompare(next);
                          } else {
                            updateSearchParams({ codes: next.join(",") }, "replace");
                          }
                        }}
                      >
                        <GitCompare className="h-3.5 w-3.5" />
                        {compareCodes.length >= 1 && !compareCodes.includes(factsheet.scheme.scheme_code) ? "Compare Now" : "Add to Compare"}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setBtCode(factsheet.scheme.scheme_code);
                          setTab("backtest", { code: factsheet.scheme.scheme_code }, "push");
                        }}
                      >
                        <History className="h-3.5 w-3.5" />
                        Backtest
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => openFactsheet(factsheet.scheme.scheme_code, true)}>
                        <RefreshCw className="h-3.5 w-3.5" />
                      </Button>
                      {factsheet.meta.detail_info && /^https?:\/\//i.test(factsheet.meta.detail_info) && (
                        <a
                          href={factsheet.meta.detail_info}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 text-xs hover:bg-[var(--muted)]"
                        >
                          SID/KIM <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                  </div>
                </CardContent>
              </Card>

              {/* Key Fundamentals + KoshX Quant Score + Decision Signals */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                <Card className="lg:col-span-5">
                  <CardHeader className="pb-2">
                    <div className="flex items-center justify-between">
                      <div>
                        <CardTitle className="flex items-center gap-1.5">
                          <Sparkles className="h-4 w-4 text-emerald-500" />
                          KoshX Quant Score
                        </CardTitle>
                        <CardDescription>Transparent 100-pt consistency, risk-adjusted &amp; fee score</CardDescription>
                      </div>
                      <div className="text-right">
                        <span
                          className={cn(
                            "text-3xl font-bold font-mono-num",
                            factsheet.quant_score.total >= 70
                              ? "text-emerald-500"
                              : factsheet.quant_score.total >= 50
                                ? "text-amber-500"
                                : "text-rose-500",
                          )}
                        >
                          {factsheet.quant_score.total.toFixed(0)}
                        </span>
                        <span className="text-xs text-[var(--muted-foreground)]">/100</span>
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-2.5 text-xs">
                    {[
                      ["Rolling Beat Consistency", factsheet.quant_score.consistency, 30],
                      ["Risk-Adjusted (Sortino + Alpha)", factsheet.quant_score.risk_adjusted, 25],
                      ["Downside & Drawdown Defense", factsheet.quant_score.downside_protection, 20],
                      ["Cost Efficiency (TER / Direct)", factsheet.quant_score.cost_efficiency, 15],
                      ["Track Record Longevity", factsheet.quant_score.track_record, 10],
                    ].map(([label, score, max]) => (
                      <div key={String(label)} className="space-y-1">
                        <div className="flex justify-between">
                          <span className="text-[var(--muted-foreground)]">{label}</span>
                          <span className="font-mono-num">{Number(score).toFixed(1)} / {max}</span>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-[var(--muted)] overflow-hidden">
                          <div
                            className="h-full bg-emerald-500 rounded-full"
                            style={{ width: `${Math.min(100, (Number(score) / Number(max)) * 100)}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </CardContent>
                </Card>

                <Card className="lg:col-span-7">
                  <CardHeader className="pb-2">
                    <CardTitle>Wise Investment Decision Checklist</CardTitle>
                    <CardDescription>Automated checks across fees, closet-indexing, bear protection &amp; consistency</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-2">
                    {factsheet.signals.length === 0 ? (
                      <p className="text-xs text-[var(--muted-foreground)]">Balanced metrics with no extreme anomalies detected.</p>
                    ) : (
                      factsheet.signals.map((sig, i) => (
                        <div
                          key={i}
                          className={cn(
                            "flex items-start gap-2.5 rounded-lg border px-3 py-2 text-xs",
                            sig.level === "GOOD"
                              ? "border-emerald-500/30 bg-emerald-500/5"
                              : sig.level === "CAUTION"
                                ? "border-rose-500/30 bg-rose-500/5"
                                : "border-amber-500/30 bg-amber-500/5",
                          )}
                        >
                          {sig.level === "GOOD" ? (
                            <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0 mt-0.5" />
                          ) : sig.level === "CAUTION" ? (
                            <ShieldAlert className="h-4 w-4 text-rose-500 shrink-0 mt-0.5" />
                          ) : (
                            <AlertTriangle className="h-4 w-4 text-amber-500 shrink-0 mt-0.5" />
                          )}
                          <div>
                            <div className="font-medium">{sig.title}</div>
                            <div className="text-[11px] text-[var(--muted-foreground)]">{sig.detail}</div>
                          </div>
                        </div>
                      ))
                    )}

                    {/* Quick Facts Strip */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-2">
                      <div className="rounded-lg border border-[var(--border)] p-2.5">
                        <div className="text-[10px] text-[var(--muted-foreground)]">AUM</div>
                        <div className="text-sm font-semibold font-mono-num">
                          {factsheet.scheme.aum_cr !== null ? `₹${factsheet.scheme.aum_cr.toLocaleString("en-IN")} Cr` : "—"}
                        </div>
                      </div>
                      <div className="rounded-lg border border-[var(--border)] p-2.5">
                        <div className="text-[10px] text-[var(--muted-foreground)]">Expense Ratio (TER)</div>
                        <div className="text-sm font-semibold font-mono-num">
                          {factsheet.scheme.expense_ratio !== null ? `${factsheet.scheme.expense_ratio.toFixed(2)}%` : "—"}
                        </div>
                      </div>
                      <div className="rounded-lg border border-[var(--border)] p-2.5">
                        <div className="text-[10px] text-[var(--muted-foreground)]">Portfolio Turnover</div>
                        <div className="text-sm font-semibold font-mono-num">
                          {factsheet.scheme.portfolio_turnover !== null ? `${factsheet.scheme.portfolio_turnover.toFixed(1)}%` : "—"}
                        </div>
                      </div>
                      <div className="rounded-lg border border-[var(--border)] p-2.5">
                        <div className="text-[10px] text-[var(--muted-foreground)]">Min SIP / Lumpsum</div>
                        <div className="text-sm font-semibold font-mono-num">
                          {factsheet.meta.sip_min ? formatINR(factsheet.meta.sip_min) : "—"} / {factsheet.meta.lump_min ? formatINR(factsheet.meta.lump_min) : "—"}
                        </div>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              </div>

              {/* IDCW Deep Suitability, Payout Frequency, Yield & Tax Drag Engine */}
              {factsheet.scheme.option === "IDCW" && factsheet.idcw_analysis?.available && (() => {
                const idcw = factsheet.idcw_analysis!;
                const freq = idcw.frequency!;
                const pstats = idcw.payout_stats!;
                const attr = idcw.return_attribution!;
                const suit = idcw.suitability!;
                const taxCmp = idcw.tax_comparison;
                const activeSlabRow = taxCmp?.slabs?.find((s) => s.slab_pct === idcwTaxSlab) ?? taxCmp?.slabs?.[0];

                return (
                  <Card className="border-amber-500/30">
                    <CardHeader className="pb-3">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <CardTitle className="flex items-center gap-2">
                            <Coins className="h-4 w-4 text-amber-400" />
                            IDCW Payout Sustainability &amp; Worth-It Analyzer
                          </CardTitle>
                          <CardDescription>
                            Reconstructed ex-date payouts ({idcw.detection_method === "GROWTH_PAIR" ? "exact daily NAV delta vs Growth twin" : "NAV ex-dividend drops"}), payout frequency, % of NAV per payout, annual yield &amp; SWP tax comparison
                          </CardDescription>
                        </div>
                        <Badge
                          variant={
                            suit.verdict === "AVOID" || suit.verdict === "NO_PAYOUTS"
                              ? "rose"
                              : suit.verdict === "WORTH_FOR_LOW_TAX_SLAB"
                                ? "emerald"
                                : "amber"
                          }
                        >
                          {suit.label}
                        </Badge>
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-5">
                      {/* Decision Verdict Banner */}
                      <div
                        className={cn(
                          "rounded-xl border p-3.5 space-y-2 text-xs",
                          suit.verdict === "AVOID" || suit.verdict === "NO_PAYOUTS"
                            ? "border-rose-500/40 bg-rose-500/5"
                            : suit.verdict === "WORTH_FOR_LOW_TAX_SLAB"
                              ? "border-emerald-500/40 bg-emerald-500/5"
                              : "border-amber-500/40 bg-amber-500/5",
                        )}
                      >
                        <div className="font-medium text-sm">{suit.summary}</div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5 pt-1">
                          {suit.reasons.map((r, idx) => (
                            <div key={idx} className="flex items-start gap-2 text-[11px] text-[var(--muted-foreground)]">
                              {r.tone === "positive" ? (
                                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0 mt-0.5" />
                              ) : r.tone === "negative" ? (
                                <ShieldAlert className="h-3.5 w-3.5 text-rose-500 shrink-0 mt-0.5" />
                              ) : r.tone === "warning" ? (
                                <AlertTriangle className="h-3.5 w-3.5 text-amber-500 shrink-0 mt-0.5" />
                              ) : (
                                <Info className="h-3.5 w-3.5 text-sky-400 shrink-0 mt-0.5" />
                              )}
                              <span>{r.text}</span>
                            </div>
                          ))}
                        </div>
                      </div>

                      {/* 6 Key IDCW Metrics */}
                      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
                        <div className="rounded-lg border border-[var(--border)] p-2.5">
                          <div className="text-[10px] text-[var(--muted-foreground)] flex items-center gap-1">
                            <Calendar className="h-3 w-3" /> Payout Frequency
                          </div>
                          <div className="mt-0.5 text-sm font-semibold">{freq.label}</div>
                          <div className="text-[10px] text-[var(--muted-foreground)] font-mono-num">
                            {freq.payouts_12m} in 12M • {freq.consistency_3y_pct.toFixed(0)}% 3Y reg
                            {freq.median_interval_days ? ` • ~${freq.median_interval_days.toFixed(0)}d` : ""}
                          </div>
                        </div>

                        <div className="rounded-lg border border-[var(--border)] p-2.5">
                          <div className="text-[10px] text-[var(--muted-foreground)]">Avg % of NAV / Payout</div>
                          <div className="mt-0.5 text-sm font-semibold font-mono-num text-amber-400">
                            {pstats.avg_payout_pct_nav !== null ? `${pstats.avg_payout_pct_nav.toFixed(2)}%` : "—"}
                          </div>
                          <div className="text-[10px] text-[var(--muted-foreground)] font-mono-num">
                            {pstats.min_payout_pct_nav !== null && pstats.max_payout_pct_nav !== null
                              ? `${pstats.min_payout_pct_nav.toFixed(2)}%–${pstats.max_payout_pct_nav.toFixed(2)}%`
                              : "—"}{" "}
                            {pstats.avg_payout_per_unit !== null ? `(₹${pstats.avg_payout_per_unit.toFixed(3)})` : ""}
                          </div>
                        </div>

                        <div className="rounded-lg border border-[var(--border)] p-2.5">
                          <div className="text-[10px] text-[var(--muted-foreground)]">Annual Payout Yield (TTM)</div>
                          <div className="mt-0.5 text-sm font-semibold font-mono-num text-emerald-400">
                            {pstats.ttm_payout_yield_pct.toFixed(2)}%
                          </div>
                          <div className="text-[10px] text-[var(--muted-foreground)] font-mono-num">
                            ₹{pstats.ttm_payout_per_unit.toFixed(3)}/u • 3Y Avg{" "}
                            {pstats.avg_annual_yield_3y_pct !== null ? `${pstats.avg_annual_yield_3y_pct.toFixed(2)}%` : "—"}
                          </div>
                        </div>

                        <div className="rounded-lg border border-[var(--border)] p-2.5">
                          <div className="text-[10px] text-[var(--muted-foreground)]">Last Payout &amp; Recency</div>
                          <div className="mt-0.5 text-sm font-semibold font-mono-num">
                            {idcw.last_payout ? `₹${idcw.last_payout.payout_per_unit.toFixed(3)}` : "—"}
                          </div>
                          <div className="text-[10px] text-[var(--muted-foreground)] font-mono-num">
                            {idcw.last_payout
                              ? `${formatDateIN(idcw.last_payout.date)} (${idcw.last_payout.payout_pct_nav.toFixed(2)}% • ${idcw.last_payout.days_since}d ago)`
                              : "None"}
                          </div>
                        </div>

                        <div className="rounded-lg border border-[var(--border)] p-2.5">
                          <div className="text-[10px] text-[var(--muted-foreground)]">NAV vs Total Return ({attr.window})</div>
                          <div className="mt-0.5 text-sm font-semibold font-mono-num">
                            <span className={(attr.nav_price_cagr_pct ?? 0) >= 0 ? "text-sky-400" : "text-rose-400"}>
                              {fmtPct(attr.nav_price_cagr_pct)}
                            </span>
                            <span className="text-[var(--muted-foreground)]"> / </span>
                            <span className="text-emerald-400">{fmtPct(attr.total_return_cagr_pct)}</span>
                          </div>
                          <div className="text-[10px] text-[var(--muted-foreground)]">{attr.nav_sustainability}</div>
                        </div>

                        <div className="rounded-lg border border-[var(--border)] p-2.5">
                          <div className="text-[10px] text-[var(--muted-foreground)]">Payout Stability</div>
                          <div className="mt-0.5 text-sm font-semibold">{pstats.payout_stability}</div>
                          <div className="text-[10px] text-[var(--muted-foreground)] font-mono-num">
                            {pstats.total_events_detected} payouts detected • 5Y Avg{" "}
                            {pstats.avg_annual_yield_5y_pct !== null ? `${pstats.avg_annual_yield_5y_pct.toFixed(2)}%` : "—"}
                          </div>
                        </div>
                      </div>

                      {/* FY Chart + Tax Efficiency Comparison */}
                      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                        <div className="lg:col-span-6 rounded-xl border border-[var(--border)] p-3.5">
                          <div className="mb-2 flex items-center justify-between">
                            <div>
                              <h4 className="text-xs font-semibold">FY Annual Payout Yield vs. NAV Growth</h4>
                              <p className="text-[10px] text-[var(--muted-foreground)]">
                                Healthy IDCW funds keep NAV Price Change ≥ 0% while paying annual yield
                              </p>
                            </div>
                          </div>
                          {idcw.fy_breakdown && idcw.fy_breakdown.length > 0 ? (
                            <EChartBox option={idcwFyChartOption} height={250} />
                          ) : (
                            <p className="py-12 text-center text-xs text-[var(--muted-foreground)]">Insufficient FY history</p>
                          )}
                        </div>

                        <div className="lg:col-span-6 rounded-xl border border-[var(--border)] p-3.5 space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <h4 className="text-xs font-semibold flex items-center gap-1.5">
                                <Scale className="h-3.5 w-3.5 text-emerald-400" />
                                IDCW vs. Growth + Identical SWP (Per ₹10 Lakh)
                              </h4>
                              <p className="text-[10px] text-[var(--muted-foreground)]">
                                {taxCmp?.available
                                  ? `Actual historical cashflows (${formatDateIN(taxCmp.window_start!)} → ${formatDateIN(taxCmp.window_end!)}, ${taxCmp.window_years} yrs)`
                                  : "Growth counterpart required for tax-drag simulation"}
                              </p>
                            </div>
                            {taxCmp?.available && (
                              <div className="flex items-center gap-1 rounded-lg border border-[var(--border)] p-0.5 text-[11px]">
                                {([0, 10, 20, 30] as const).map((slab) => (
                                  <button
                                    key={slab}
                                    type="button"
                                    onClick={() => setIdcwTaxSlab(slab)}
                                    className={cn(
                                      "rounded px-2 py-0.5 font-mono-num cursor-pointer",
                                      idcwTaxSlab === slab
                                        ? "bg-emerald-500/15 text-emerald-400 font-semibold"
                                        : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
                                    )}
                                  >
                                    {slab}% Slab
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>

                          {taxCmp?.available && activeSlabRow ? (
                            <>
                              <table className="w-full text-xs">
                                <thead className="border-b border-[var(--border)] text-[var(--muted-foreground)]">
                                  <tr>
                                    <th className="py-1.5 text-left font-medium">Per ₹10,00,000 Invested</th>
                                    <th className="py-1.5 text-right font-medium">IDCW Option</th>
                                    <th className="py-1.5 text-right font-medium text-emerald-400">Growth + SWP</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-[var(--border)] font-mono-num">
                                  <tr>
                                    <td className="py-1.5 font-sans text-[var(--muted-foreground)]">Gross Cash Withdrawn</td>
                                    <td className="py-1.5 text-right">{formatINR(activeSlabRow.idcw_gross_cash)}</td>
                                    <td className="py-1.5 text-right">{formatINR(activeSlabRow.idcw_gross_cash)}</td>
                                  </tr>
                                  <tr>
                                    <td className="py-1.5 font-sans text-[var(--muted-foreground)]">Total Tax Paid (incl. 4% Cess)</td>
                                    <td className="py-1.5 text-right text-rose-400">{formatINR(activeSlabRow.idcw_tax_paid)}</td>
                                    <td className="py-1.5 text-right text-emerald-400">{formatINR(activeSlabRow.swp_tax_paid)}</td>
                                  </tr>
                                  <tr>
                                    <td className="py-1.5 font-sans text-[var(--muted-foreground)]">Post-Tax Cash Received</td>
                                    <td className="py-1.5 text-right">{formatINR(activeSlabRow.idcw_net_cash)}</td>
                                    <td className="py-1.5 text-right text-emerald-400">{formatINR(activeSlabRow.swp_net_cash)}</td>
                                  </tr>
                                  <tr>
                                    <td className="py-1.5 font-sans text-[var(--muted-foreground)]">Ending Corpus Value</td>
                                    <td className="py-1.5 text-right">{formatINR(activeSlabRow.idcw_end_corpus)}</td>
                                    <td className="py-1.5 text-right">{formatINR(activeSlabRow.swp_end_corpus)}</td>
                                  </tr>
                                  <tr>
                                    <td className="py-1.5 font-sans font-medium">Effective Post-Tax XIRR</td>
                                    <td className="py-1.5 text-right font-semibold">
                                      {activeSlabRow.idcw_post_tax_xirr_pct !== null ? `${activeSlabRow.idcw_post_tax_xirr_pct.toFixed(2)}%` : "—"}
                                    </td>
                                    <td className="py-1.5 text-right font-semibold text-emerald-400">
                                      {activeSlabRow.swp_post_tax_xirr_pct !== null ? `${activeSlabRow.swp_post_tax_xirr_pct.toFixed(2)}%` : "—"}
                                    </td>
                                  </tr>
                                </tbody>
                              </table>
                              <div className="rounded-lg border border-[var(--border)] bg-[var(--muted)]/30 p-2.5 text-[11px] flex flex-wrap items-center justify-between gap-2">
                                <span className="text-[var(--muted-foreground)]">
                                  After-tax IDCW cash yield: <strong className="font-mono-num text-[var(--foreground)]">{activeSlabRow.post_tax_yield_pct.toFixed(2)}% p.a.</strong>
                                </span>
                                {activeSlabRow.tax_saved_with_swp > 0 ? (
                                  <span className="text-emerald-400 font-medium font-mono-num">
                                    Growth+SWP saves {formatINR(activeSlabRow.tax_saved_with_swp)} ({formatINR(activeSlabRow.annual_tax_saved_per_10l)}/yr)
                                  </span>
                                ) : (
                                  <span className="text-emerald-400 font-medium">Zero tax drag at 0% slab</span>
                                )}
                              </div>
                              {taxCmp.tax_regime_note && (
                                <p className="text-[10px] text-[var(--muted-foreground)] leading-relaxed">
                                  {taxCmp.tax_regime_note}
                                </p>
                              )}
                            </>
                          ) : (
                            <p className="py-8 text-center text-xs text-[var(--muted-foreground)]">
                              Insufficient overlapping Growth NAV history to simulate SWP vs IDCW tax drag.
                            </p>
                          )}
                        </div>
                      </div>

                      {/* FY Breakdown Table + Payout Event Log */}
                      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                        <div className="lg:col-span-7 rounded-xl border border-[var(--border)] overflow-hidden">
                          <div className="border-b border-[var(--border)] px-3.5 py-2.5">
                            <h4 className="text-xs font-semibold">FY-by-FY Payout Yield &amp; Capital Sustainability</h4>
                          </div>
                          <div className="max-h-72 overflow-y-auto overflow-x-auto">
                            <table className="w-full text-xs">
                              <thead className="sticky top-0 bg-[var(--card)] border-b border-[var(--border)] text-[var(--muted-foreground)]">
                                <tr>
                                  <th className="px-3 py-2 text-left">FY</th>
                                  <th className="px-2 py-2 text-right">Payouts</th>
                                  <th className="px-2 py-2 text-right">₹/Unit</th>
                                  <th className="px-2 py-2 text-right">Annual Yield %</th>
                                  <th className="px-2 py-2 text-right">NAV Chg</th>
                                  <th className="px-2 py-2 text-right">Total Ret</th>
                                  <th className="px-3 py-2 text-right">Source</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-[var(--border)] font-mono-num">
                                {(idcw.fy_breakdown ?? []).map((fyRow) => (
                                  <tr key={fyRow.fy}>
                                    <td className="px-3 py-1.5 font-sans font-medium">
                                      {fyRow.fy}{fyRow.is_ytd ? " (YTD)" : ""}
                                    </td>
                                    <td className="px-2 py-1.5 text-right">{fyRow.payout_count}</td>
                                    <td className="px-2 py-1.5 text-right">₹{fyRow.total_payout_per_unit.toFixed(3)}</td>
                                    <td className="px-2 py-1.5 text-right text-amber-400 font-medium">
                                      {fyRow.annual_payout_yield_pct.toFixed(2)}%
                                    </td>
                                    <td className={cn("px-2 py-1.5 text-right", fyRow.nav_change_pct >= 0 ? "text-sky-400" : "text-rose-400")}>
                                      {fmtPct(fyRow.nav_change_pct)}
                                    </td>
                                    <td className={cn("px-2 py-1.5 text-right font-medium", fyRow.total_return_pct >= 0 ? "text-emerald-400" : "text-rose-400")}>
                                      {fmtPct(fyRow.total_return_pct)}
                                    </td>
                                    <td className="px-3 py-1.5 text-right font-sans">
                                      <Badge
                                        variant={
                                          fyRow.payout_source === "Funded by Gains"
                                            ? "emerald"
                                            : fyRow.payout_source === "Capital Erosion"
                                              ? "rose"
                                              : fyRow.payout_source === "Partly from Capital"
                                                ? "amber"
                                                : "outline"
                                        }
                                      >
                                        {fyRow.payout_source}
                                      </Badge>
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>

                        <div className="lg:col-span-5 rounded-xl border border-[var(--border)] overflow-hidden">
                          <div className="border-b border-[var(--border)] px-3.5 py-2.5 flex items-center justify-between">
                            <h4 className="text-xs font-semibold">Detected Ex-Date Payout Log (Recent {idcw.recent_payouts?.length ?? 0})</h4>
                          </div>
                          <div className="max-h-72 overflow-y-auto overflow-x-auto">
                            <table className="w-full text-xs">
                              <thead className="sticky top-0 bg-[var(--card)] border-b border-[var(--border)] text-[var(--muted-foreground)]">
                                <tr>
                                  <th className="px-3 py-2 text-left">Ex-Date</th>
                                  <th className="px-2 py-2 text-right">Ex-NAV</th>
                                  <th className="px-2 py-2 text-right">Payout ₹/u</th>
                                  <th className="px-3 py-2 text-right">% of NAV</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-[var(--border)] font-mono-num">
                                {(idcw.recent_payouts ?? []).map((ev) => (
                                  <tr key={ev.date}>
                                    <td className="px-3 py-1.5">{formatDateIN(ev.date)}</td>
                                    <td className="px-2 py-1.5 text-right text-[var(--muted-foreground)]">₹{ev.ex_nav.toFixed(2)}</td>
                                    <td className="px-2 py-1.5 text-right text-emerald-400">₹{ev.payout_per_unit.toFixed(4)}</td>
                                    <td className="px-3 py-1.5 text-right text-amber-400 font-medium">{ev.payout_pct_nav.toFixed(2)}%</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                );
              })()}

              {/* Rebased 10K Chart + Trailing & FY Returns */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                <Card className="lg:col-span-7">
                  <CardHeader>
                    <CardTitle>₹10,000 Growth vs. {factsheet.benchmark_name}</CardTitle>
                    <CardDescription>
                      Actual daily NAV history ({factsheet.meta.nav_start_date ? formatDateIN(factsheet.meta.nav_start_date) : ""} → {factsheet.meta.nav_end_date ? formatDateIN(factsheet.meta.nav_end_date) : ""})
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    <EChartBox option={growth10kOption} height={310} />
                  </CardContent>
                </Card>

                <Card className="lg:col-span-5">
                  <CardHeader className="pb-2">
                    <CardTitle>Trailing CAGR &amp; Benchmark Comparison</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <table className="w-full text-xs">
                      <thead className="border-b border-[var(--border)] text-[var(--muted-foreground)]">
                        <tr>
                          <th className="py-1.5 text-left font-medium">Horizon</th>
                          <th className="py-1.5 text-right font-medium">Scheme</th>
                          <th className="py-1.5 text-right font-medium">{factsheet.benchmark_name}</th>
                          <th className="py-1.5 text-right font-medium">Alpha</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border)] font-mono-num">
                        {["1M", "3M", "6M", "1Y", "3Y", "5Y", "10Y", "INCEPTION"].map((k) => {
                          const fv = factsheet.trailing_returns[k];
                          const bv = factsheet.benchmark_trailing[k];
                          const diff = fv !== null && fv !== undefined && bv !== null && bv !== undefined ? fv - bv : null;
                          return (
                            <tr key={k}>
                              <td className="py-1.5 font-medium">{k}</td>
                              <td className="py-1.5 text-right">{fmtPct(fv)}</td>
                              <td className="py-1.5 text-right text-[var(--muted-foreground)]">{fmtPct(bv)}</td>
                              <td className={cn("py-1.5 text-right font-medium", (diff ?? 0) >= 0 ? "text-emerald-500" : "text-rose-500")}>
                                {fmtPct(diff)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>

                    {factsheet.counterpart_plan && (
                      <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-xs space-y-1">
                        <div className="font-medium flex items-center justify-between">
                          <span>Direct vs. Regular Counterpart</span>
                          {factsheet.counterpart_plan.annual_drag_pct !== null && (
                            <Badge variant="amber">{factsheet.counterpart_plan.annual_drag_pct.toFixed(2)}%/yr Commission Drag</Badge>
                          )}
                        </div>
                        <p className="text-[11px] text-[var(--muted-foreground)]">
                          {factsheet.counterpart_plan.scheme_name} ({factsheet.counterpart_plan.plan}): 3Y{" "}
                          <span className="font-mono-num">{fmtPct(factsheet.counterpart_plan.return_3y)}</span>, 5Y{" "}
                          <span className="font-mono-num">{fmtPct(factsheet.counterpart_plan.return_5y)}</span>
                        </p>
                      </div>
                    )}
                  </CardContent>
                </Card>
              </div>

              {/* Risk & Quant Ratios + Rolling Returns */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                <Card className="lg:col-span-5">
                  <CardHeader>
                    <CardTitle className="flex items-center gap-1.5">
                      <Activity className="h-4 w-4 text-emerald-500" />
                      3Y Risk &amp; Capture Scorecard
                    </CardTitle>
                    <CardDescription>Calculated directly from monthly NAVs vs {factsheet.benchmark_name} (6.5% risk-free)</CardDescription>
                  </CardHeader>
                  <CardContent className="grid grid-cols-2 gap-2.5 text-xs">
                    {[
                      ["Annual Volatility", fmtPct(factsheet.risk_metrics.volatility_pct, false)],
                      ["Sharpe Ratio", fmtNum(factsheet.risk_metrics.sharpe_ratio)],
                      ["Sortino Ratio", fmtNum(factsheet.risk_metrics.sortino_ratio)],
                      ["Jensen's Alpha", fmtPct(factsheet.risk_metrics.alpha_pct)],
                      ["Beta", fmtNum(factsheet.risk_metrics.beta)],
                      ["R² (Index Hug)", factsheet.risk_metrics.r_squared_pct !== null && factsheet.risk_metrics.r_squared_pct !== undefined ? `${factsheet.risk_metrics.r_squared_pct}%` : "—"],
                      ["Up-Capture Ratio", factsheet.risk_metrics.up_capture_pct !== null && factsheet.risk_metrics.up_capture_pct !== undefined ? `${factsheet.risk_metrics.up_capture_pct}%` : "—"],
                      ["Down-Capture Ratio", factsheet.risk_metrics.down_capture_pct !== null && factsheet.risk_metrics.down_capture_pct !== undefined ? `${factsheet.risk_metrics.down_capture_pct}%` : "—"],
                      ["Tracking Error", fmtPct(factsheet.risk_metrics.tracking_error_pct, false)],
                      ["Information Ratio", fmtNum(factsheet.risk_metrics.information_ratio)],
                      ["Max Drawdown", fmtPct(factsheet.risk_metrics.max_drawdown_pct)],
                      [
                        "Recovery Time",
                        factsheet.risk_metrics.recovery_days !== null && factsheet.risk_metrics.recovery_days !== undefined
                          ? `${factsheet.risk_metrics.recovery_days} days`
                          : "—",
                      ],
                    ].map(([k, v]) => (
                      <div key={String(k)} className="rounded-lg border border-[var(--border)] p-2.5">
                        <div className="text-[10px] text-[var(--muted-foreground)]">{k}</div>
                        <div className="text-sm font-semibold font-mono-num">{v}</div>
                      </div>
                    ))}
                  </CardContent>
                </Card>

                <Card className="lg:col-span-7">
                  <CardHeader className="flex flex-row items-center justify-between gap-2">
                    <div>
                      <CardTitle>Rolling Returns Distribution ({rollingWin})</CardTitle>
                      <CardDescription>Eliminates start/end date bias across every {rollingWin} holding period</CardDescription>
                    </div>
                    <div className="inline-flex rounded-lg border border-[var(--border)] p-0.5 text-xs">
                      {(["1Y", "3Y", "5Y"] as const).map((w) => (
                        <button
                          key={w}
                          type="button"
                          onClick={() => setRollingWin(w)}
                          className={cn(
                            "rounded-md px-2.5 py-1 font-medium cursor-pointer",
                            rollingWin === w ? "bg-emerald-500/15 text-emerald-400" : "text-[var(--muted-foreground)]",
                          )}
                        >
                          {w}
                        </button>
                      ))}
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    {factsheet.rolling_returns[rollingWin]?.observations > 0 ? (
                      <>
                        <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 text-xs">
                          {[
                            ["Min", fmtPct(factsheet.rolling_returns[rollingWin].min_pct)],
                            ["Median", fmtPct(factsheet.rolling_returns[rollingWin].median_pct)],
                            ["Mean", fmtPct(factsheet.rolling_returns[rollingWin].mean_pct)],
                            ["Max", fmtPct(factsheet.rolling_returns[rollingWin].max_pct)],
                            ["> 12%", `${factsheet.rolling_returns[rollingWin].pct_above_12 ?? 0}%`],
                            ["Beat Index", factsheet.rolling_returns[rollingWin].pct_beat_benchmark !== null ? `${factsheet.rolling_returns[rollingWin].pct_beat_benchmark}%` : "—"],
                          ].map(([l, val]) => (
                            <div key={String(l)} className="rounded border border-[var(--border)] p-2">
                              <div className="text-[10px] text-[var(--muted-foreground)]">{l}</div>
                              <div className="font-mono-num font-semibold">{val}</div>
                            </div>
                          ))}
                        </div>
                        <EChartBox option={rollingChartOption} height={240} />
                      </>
                    ) : (
                      <p className="py-10 text-center text-xs text-[var(--muted-foreground)]">
                        Fund history shorter than {rollingWin}; switch to 1Y or 3Y.
                      </p>
                    )}
                  </CardContent>
                </Card>
              </div>

              {/* FY Returns + Portfolio Fit + Stock Holdings / Sector Split / P/E */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                <Card className="lg:col-span-5">
                  <CardHeader>
                    <CardTitle>FY-by-FY Return Consistency</CardTitle>
                    <CardDescription>April 1 – March 31 Indian Financial Year returns vs {factsheet.benchmark_name}</CardDescription>
                  </CardHeader>
                  <CardContent className="p-0 overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead className="border-y border-[var(--border)] text-[var(--muted-foreground)]">
                        <tr>
                          <th className="px-4 py-2 text-left">FY</th>
                          <th className="px-4 py-2 text-right">Scheme</th>
                          <th className="px-4 py-2 text-right">Benchmark</th>
                          <th className="px-4 py-2 text-right">Alpha</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border)] font-mono-num">
                        {factsheet.fy_returns.map((r) => (
                          <tr key={r.fy}>
                            <td className="px-4 py-2">{r.fy}{r.is_ytd ? " (YTD)" : ""}</td>
                            <td className={cn("px-4 py-2 text-right", r.fund_return_pct >= 0 ? "text-emerald-500" : "text-rose-500")}>
                              {fmtPct(r.fund_return_pct)}
                            </td>
                            <td className="px-4 py-2 text-right text-[var(--muted-foreground)]">{fmtPct(r.benchmark_return_pct)}</td>
                            <td className={cn("px-4 py-2 text-right", (r.alpha_pct ?? 0) >= 0 ? "text-emerald-500" : "text-rose-500")}>
                              {fmtPct(r.alpha_pct)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </CardContent>
                </Card>

                <Card className="lg:col-span-7">
                  <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
                    <div>
                      <CardTitle className="flex items-center gap-1.5">
                        <Layers className="h-4 w-4 text-emerald-500" />
                        Underlying Holdings, Sector Split, P/E &amp; Portfolio Fit
                      </CardTitle>
                      <CardDescription>
                        Live return correlation vs your held funds + optional AMC portfolio CSV for stock overlap &amp; P/E
                      </CardDescription>
                    </div>
                    <Button size="sm" variant="outline" onClick={() => setShowHoldingsModal(true)}>
                      <Upload className="h-3.5 w-3.5" />
                      Import Portfolio CSV
                    </Button>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    {factsheet.held_portfolio_fit.length > 0 && (
                      <div className="space-y-1.5">
                        <p className="text-[11px] font-medium text-[var(--muted-foreground)]">
                          Correlation &amp; Overlap vs. Your Currently Held MFs
                        </p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {factsheet.held_portfolio_fit.map((hf) => (
                            <div key={hf.scheme_code} className="rounded-lg border border-[var(--border)] px-3 py-2 text-xs flex items-center justify-between gap-2">
                              <span className="truncate">{hf.scheme_name}</span>
                              <div className="flex items-center gap-1.5 shrink-0 font-mono-num">
                                <Badge variant={(hf.correlation ?? 0) > 0.9 ? "amber" : "outline"}>
                                  r={hf.correlation !== null ? hf.correlation.toFixed(2) : "—"}
                                </Badge>
                                {hf.stock_overlap_pct !== null && (
                                  <Badge variant="emerald">{hf.stock_overlap_pct.toFixed(1)}% overlap</Badge>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {factsheet.holdings.has_holdings ? (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                          <div className="flex items-center justify-between text-xs mb-2">
                            <span className="font-medium">Top Stocks ({factsheet.holdings.total_stocks} total)</span>
                            {factsheet.holdings.weighted_pe !== null && (
                              <Badge variant="outline">Portfolio P/E: {factsheet.holdings.weighted_pe}</Badge>
                            )}
                          </div>
                          <div className="space-y-1 max-h-56 overflow-y-auto text-xs">
                            {factsheet.holdings.top_holdings.map((st, idx) => (
                              <div key={idx} className="flex items-center justify-between py-1 border-b border-[var(--border)]/50">
                                <span className="truncate pr-2">{st.name}</span>
                                <span className="font-mono-num shrink-0">{st.weight_pct.toFixed(2)}%</span>
                              </div>
                            ))}
                          </div>
                        </div>
                        <div>
                          <p className="text-xs font-medium mb-1">Sector Allocation</p>
                          <EChartBox option={sectorChartOption} height={220} />
                        </div>
                      </div>
                    ) : (
                      <div className="rounded-lg border border-dashed border-[var(--border)] p-4 text-xs text-[var(--muted-foreground)] flex items-start gap-2">
                        <Info className="h-4 w-4 shrink-0 mt-0.5 text-amber-500" />
                        <span>
                          Stock-by-stock portfolio CSVs are disclosed monthly on AMC factsheets (not exposed in free AMFI/MFapi feeds). Click <strong>Import Portfolio CSV</strong> above to paste or upload this fund&apos;s holdings CSV (`Name, ISIN, Sector, Weight %, PE`) to unlock exact Sector Split, Weighted P/E, and Stock Overlap %.
                        </span>
                      </div>
                    )}
                  </CardContent>
                </Card>
              </div>

              {/* Top Category Peers & Quick Compare */}
              {(factsheet.category_peers?.length ?? 0) > 0 && (
                <Card>
                  <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
                    <div>
                      <CardTitle className="flex items-center gap-1.5">
                        <GitCompare className="h-4 w-4 text-emerald-500" />
                        Top Funds in {factsheet.scheme.sebi_category || factsheet.scheme.broad_category || "Same Category"}
                      </CardTitle>
                      <CardDescription>
                        Same category, plan ({factsheet.scheme.plan}) &amp; option ({factsheet.scheme.option}) ranked by Quant Score &amp; 3Y CAGR
                      </CardDescription>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        const base = factsheet.scheme.scheme_code;
                        const others = compareCodes.filter((c) => c !== base);
                        const targets = others.length >= 1
                          ? [base, ...others].slice(0, 4)
                          : [base, ...factsheet.category_peers!.slice(0, 2).map((p) => p.scheme_code)];
                        runCompare(targets);
                      }}
                    >
                      <GitCompare className="h-3.5 w-3.5 text-emerald-400" />
                      {compareCodes.some((c) => c !== factsheet.scheme.scheme_code)
                        ? `Compare Selected (${Math.min(4, 1 + compareCodes.filter((c) => c !== factsheet.scheme.scheme_code).length)})`
                        : "Compare Top 3 in Category"}
                    </Button>
                  </CardHeader>
                  <CardContent className="p-0 overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead className="border-y border-[var(--border)] text-[var(--muted-foreground)]">
                        <tr>
                          <th className="px-4 py-2 text-left font-medium">Scheme</th>
                          <th className="px-3 py-2 text-right font-medium">1Y</th>
                          <th className="px-3 py-2 text-right font-medium">3Y CAGR</th>
                          <th className="px-3 py-2 text-right font-medium">5Y CAGR</th>
                          <th className="px-3 py-2 text-right font-medium">TER</th>
                          <th className="px-3 py-2 text-right font-medium">AUM</th>
                          <th className="px-3 py-2 text-right font-medium">Quant Score</th>
                          <th className="px-4 py-2 text-right font-medium">Compare</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border)]">
                        {factsheet.category_peers!.map((peer) => {
                          const inCmp = compareCodes.includes(peer.scheme_code);
                          return (
                            <tr key={peer.scheme_code} className="hover:bg-[var(--muted)]/30">
                              <td className="px-4 py-2.5 max-w-[320px]">
                                <button
                                  type="button"
                                  onClick={() => openFactsheet(peer.scheme_code)}
                                  className="text-left font-medium hover:text-emerald-400 hover:underline truncate block max-w-full cursor-pointer"
                                  title={peer.scheme_name}
                                >
                                  {peer.scheme_name}
                                </button>
                                <div className="flex flex-wrap items-center gap-1.5 mt-0.5 text-[10px] text-[var(--muted-foreground)]">
                                  <span className="font-mono-num">{peer.scheme_code}</span>
                                  {peer.amc && <span>• {peer.amc}</span>}
                                  {peer.is_held && <Badge variant="emerald">Held</Badge>}
                                </div>
                              </td>
                              <td className={cn("px-3 py-2.5 text-right font-mono-num", (peer.return_1y ?? 0) >= 0 ? "text-emerald-500" : "text-rose-500")}>
                                {fmtPct(peer.return_1y)}
                              </td>
                              <td className={cn("px-3 py-2.5 text-right font-mono-num", (peer.return_3y ?? 0) >= 0 ? "text-emerald-500" : "text-rose-500")}>
                                {fmtPct(peer.return_3y)}
                              </td>
                              <td className={cn("px-3 py-2.5 text-right font-mono-num", (peer.return_5y ?? 0) >= 0 ? "text-emerald-500" : "text-rose-500")}>
                                {fmtPct(peer.return_5y)}
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono-num text-[var(--muted-foreground)]">
                                {peer.expense_ratio !== null ? `${peer.expense_ratio.toFixed(2)}%` : "—"}
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono-num text-[var(--muted-foreground)]">
                                {peer.aum_cr !== null ? `₹${Math.round(peer.aum_cr).toLocaleString("en-IN")} Cr` : "—"}
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono-num">
                                {peer.quant_score !== null ? (
                                  <Badge variant={peer.quant_score >= 70 ? "emerald" : peer.quant_score >= 50 ? "amber" : "outline"}>
                                    {Math.round(peer.quant_score)}/100
                                  </Badge>
                                ) : (
                                  <span className="text-[var(--muted-foreground)]">—</span>
                                )}
                              </td>
                              <td className="px-4 py-2.5 text-right whitespace-nowrap">
                                <div className="inline-flex items-center gap-1.5">
                                  <Button
                                    size="sm"
                                    variant={inCmp ? "secondary" : "outline"}
                                    onClick={() => {
                                      // Ensure current scheme stays in compare queue when adding peer
                                      const base = factsheet.scheme.scheme_code;
                                      if (!compareCodes.includes(base) && !inCmp && compareCodes.length < 3) {
                                        updateSearchParams({ codes: [base, ...compareCodes, peer.scheme_code].join(",") }, "replace");
                                      } else {
                                        toggleCompareCode(peer.scheme_code);
                                      }
                                    }}
                                  >
                                    {inCmp ? "✓ Selected" : "+ Select"}
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    title={`Compare ${factsheet.scheme.scheme_name} vs ${peer.scheme_name}`}
                                    onClick={() => runCompare([factsheet.scheme.scheme_code, peer.scheme_code])}
                                  >
                                    vs This
                                  </Button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </CardContent>
                </Card>
              )}
            </>
          )}
        </div>
      )}

      {/* TAB 3: FUND COMPARATOR */}
      {tab === "compare" && (
        <div className="space-y-5">
          <Card>
            <CardContent className="p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-medium">Selected Funds ({compareCodes.length}/4):</span>
                {compareCodes.length === 0 ? (
                  <span className="text-[var(--muted-foreground)]">Select 2–4 schemes from Screener checkboxes</span>
                ) : (
                  compareCodes.map((c) => {
                    const label = schemeNamesCache[c];
                    return (
                      <Badge key={c} variant="outline" className="gap-1.5 max-w-[260px]" title={label ? `${label} (${c})` : `AMFI ${c}`}>
                        <button
                          type="button"
                          onClick={() => openFactsheet(c)}
                          className="truncate hover:text-emerald-400 cursor-pointer text-left"
                        >
                          {label || c}
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleCompareCode(c)}
                          className="text-rose-400 shrink-0 cursor-pointer"
                          aria-label={`Remove ${label || c}`}
                        >
                          ×
                        </button>
                      </Badge>
                    );
                  })
                )}
              </div>
              <Button size="sm" disabled={compareBusy || compareCodes.length < 2} onClick={() => runCompare()}>
                <GitCompare className="h-3.5 w-3.5" />
                {compareBusy ? "Comparing..." : "Run Side-by-Side Comparison"}
              </Button>
            </CardContent>
          </Card>

          {compareErr && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-400">
              {compareErr}
            </div>
          )}

          {compareData && (
            <>
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                <Card>
                  <CardHeader><CardTitle>Rebased ₹10,000 Growth Overlay</CardTitle></CardHeader>
                  <CardContent><EChartBox option={compare10kOption} height={300} /></CardContent>
                </Card>
                <Card>
                  <CardHeader><CardTitle>3-Year Rolling CAGR Comparison</CardTitle></CardHeader>
                  <CardContent><EChartBox option={compareRollingOption} height={300} /></CardContent>
                </Card>
              </div>

              <Card>
                <CardHeader><CardTitle>Quant Scorecard Comparison</CardTitle></CardHeader>
                <CardContent className="p-0 overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="border-y border-[var(--border)] text-[var(--muted-foreground)]">
                      <tr>
                        <th className="px-4 py-2 text-left">Metric</th>
                        {compareData.schemes.map((s) => (
                          <th key={s.scheme_code} className="px-4 py-2 text-right max-w-[200px] truncate">{s.scheme_name}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border)] font-mono-num">
                      {[
                        ["KoshX Quant Score", (s: MfCompareResponse["schemes"][number]) => `${s.quant_score_detail.total}/100`],
                        ["Expense Ratio (TER)", (s: MfCompareResponse["schemes"][number]) => (s.expense_ratio !== null ? `${s.expense_ratio}%` : "—")],
                        ["AUM", (s: MfCompareResponse["schemes"][number]) => (s.aum_cr !== null ? `₹${s.aum_cr.toLocaleString("en-IN")} Cr` : "—")],
                        ["1Y Return", (s: MfCompareResponse["schemes"][number]) => fmtPct(s.trailing_returns["1Y"])],
                        ["3Y CAGR", (s: MfCompareResponse["schemes"][number]) => fmtPct(s.trailing_returns["3Y"])],
                        ["5Y CAGR", (s: MfCompareResponse["schemes"][number]) => fmtPct(s.trailing_returns["5Y"])],
                        ["3Y Rolling Median", (s: MfCompareResponse["schemes"][number]) => fmtPct(s.rolling_3y_summary.median_pct)],
                        ["3Y Beat Benchmark", (s: MfCompareResponse["schemes"][number]) => (s.rolling_3y_summary.pct_beat_benchmark !== null && s.rolling_3y_summary.pct_beat_benchmark !== undefined ? `${s.rolling_3y_summary.pct_beat_benchmark}%` : "—")],
                        ["Sharpe / Sortino", (s: MfCompareResponse["schemes"][number]) => `${fmtNum(s.risk_metrics.sharpe_ratio)} / ${fmtNum(s.risk_metrics.sortino_ratio)}`],
                        ["Alpha / R²", (s: MfCompareResponse["schemes"][number]) => `${fmtPct(s.risk_metrics.alpha_pct)} / ${s.risk_metrics.r_squared_pct ?? "—"}%`],
                        ["Max Drawdown", (s: MfCompareResponse["schemes"][number]) => fmtPct(s.risk_metrics.max_drawdown_pct)],
                        ["Up / Down Capture", (s: MfCompareResponse["schemes"][number]) => `${s.risk_metrics.up_capture_pct ?? "—"}% / ${s.risk_metrics.down_capture_pct ?? "—"}%`],
                      ].map(([label, fn]) => (
                        <tr key={String(label)}>
                          <td className="px-4 py-2 font-sans font-medium">{String(label)}</td>
                          {compareData.schemes.map((s) => (
                            <td key={s.scheme_code} className="px-4 py-2 text-right">
                              {(fn as (x: MfCompareResponse["schemes"][number]) => string)(s)}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </CardContent>
              </Card>

              {/* Pairwise Correlation & Stock Overlap */}
              <Card>
                <CardHeader>
                  <CardTitle>Return Correlation &amp; Stock Overlap Matrix</CardTitle>
                  <CardDescription>Values &gt; 0.90 indicate the two funds move almost identically; stock overlap shows exact weight shared if CSVs imported</CardDescription>
                </CardHeader>
                <CardContent className="p-0 overflow-x-auto">
                  <table className="w-full text-xs font-mono-num">
                    <thead className="border-y border-[var(--border)] text-[var(--muted-foreground)]">
                      <tr>
                        <th className="px-4 py-2 text-left font-sans">Fund</th>
                        {compareData.schemes.map((s) => (
                          <th
                            key={s.scheme_code}
                            title={`${s.scheme_name} (${s.scheme_code})`}
                            className="px-3 py-2 text-right font-sans min-w-[120px] max-w-[180px] whitespace-normal leading-tight"
                          >
                            {s.scheme_name}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border)]">
                      {compareData.schemes.map((r1, i) => (
                        <tr key={r1.scheme_code}>
                          <td className="px-4 py-2 font-sans font-medium truncate max-w-[240px]">{r1.scheme_name}</td>
                          {compareData.schemes.map((r2, j) => {
                            const corr = compareData.correlation.matrix[i]?.[j];
                            const ov = compareData.stock_overlap_matrix[i]?.[j];
                            return (
                              <td key={r2.scheme_code} className="px-4 py-2 text-right">
                                <span className={cn(i !== j && (corr ?? 0) > 0.9 ? "text-amber-400 font-semibold" : "")}>
                                  {corr !== null && corr !== undefined ? `r=${corr.toFixed(2)}` : "—"}
                                </span>
                                {ov !== null && ov !== undefined && (
                                  <div className="text-[10px] text-emerald-400">{ov.toFixed(1)}% stock</div>
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </CardContent>
              </Card>
            </>
          )}

          {/* Held Portfolio Overlap Analyzer */}
          {heldOverlap && heldOverlap.schemes.length >= 2 && (
            <Card>
              <CardHeader>
                <CardTitle>Your Current Portfolio Correlation Matrix</CardTitle>
                <CardDescription>Spot redundant funds you already own across your family PANs</CardDescription>
              </CardHeader>
              <CardContent className="p-0 overflow-x-auto">
                <table className="w-full text-xs font-mono-num">
                  <thead className="border-y border-[var(--border)] text-[var(--muted-foreground)]">
                    <tr>
                      <th className="px-4 py-2 text-left font-sans">Owned Scheme</th>
                      {heldOverlap.schemes.map((s) => (
                        <th
                          key={s.scheme_code}
                          title={`${s.scheme_name} (${s.scheme_code})`}
                          className="px-3 py-2 text-right font-sans min-w-[115px] max-w-[165px] whitespace-normal leading-tight"
                        >
                          {s.scheme_name}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {heldOverlap.schemes.map((r1, i) => (
                      <tr key={r1.scheme_code}>
                        <td className="px-4 py-2 font-sans truncate max-w-[240px]">{r1.scheme_name}</td>
                        {heldOverlap.schemes.map((r2, j) => {
                          const c = heldOverlap.correlation.matrix[i]?.[j];
                          const ov = heldOverlap.stock_overlap_matrix[i]?.[j];
                          return (
                            <td key={r2.scheme_code} className="px-4 py-2 text-right">
                              <span className={cn(i !== j && (c ?? 0) > 0.92 ? "text-amber-400 font-semibold" : "")}>
                                {c !== null && c !== undefined ? c.toFixed(2) : "—"}
                              </span>
                              {ov !== null && ov !== undefined && (
                                <div className="text-[10px] text-emerald-400">{ov.toFixed(1)}% ov</div>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </CardContent>
            </Card>
          )}
        </div>
      )}

      {/* TAB 4: HISTORICAL SIP / LUMPSUM BACKTESTER */}
      {tab === "backtest" && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <Card className="lg:col-span-4">
            <CardHeader>
              <CardTitle>Real-NAV Historical Backtester</CardTitle>
              <CardDescription>Simulates actual past purchases on historical `mfapi.in` daily NAVs</CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleBacktest} className="space-y-3">
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-[var(--muted-foreground)]">AMFI Scheme Code</label>
                  <input
                    value={btCode}
                    onChange={(e) => setBtCode(e.target.value)}
                    placeholder="e.g. 122639"
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-xs font-mono-num"
                  />
                  {schemeNamesCache[btCode.trim()] && (
                    <p className="text-[11px] text-emerald-400 truncate" title={schemeNamesCache[btCode.trim()]}>
                      {schemeNamesCache[btCode.trim()]}
                    </p>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {(["SIP", "LUMPSUM"] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setBtMode(m)}
                      className={cn(
                        "h-9 rounded-lg border text-xs font-medium cursor-pointer",
                        btMode === m ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-400" : "border-[var(--border)] text-[var(--muted-foreground)]",
                      )}
                    >
                      {m}
                    </button>
                  ))}
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-[var(--muted-foreground)]">
                    {btMode === "SIP" ? "Monthly SIP Amount (₹)" : "Lumpsum Amount (₹)"}
                  </label>
                  <input
                    type="number"
                    min={100}
                    value={btAmount}
                    onChange={(e) => setBtAmount(Number(e.target.value) || 0)}
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-xs font-mono-num"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-[var(--muted-foreground)]">Start Date</label>
                    <DateInput value={btStart} onChange={setBtStart} />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-[var(--muted-foreground)]">End Date</label>
                    <DateInput value={btEnd} onChange={setBtEnd} />
                  </div>
                </div>
                {btMode === "SIP" && (
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-[var(--muted-foreground)]">Annual SIP Step-Up (%)</label>
                    <input
                      type="number"
                      min={0}
                      max={50}
                      value={btStepUp}
                      onChange={(e) => setBtStepUp(Number(e.target.value) || 0)}
                      className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-xs font-mono-num"
                    />
                  </div>
                )}
                <Button type="submit" className="w-full" disabled={btBusy}>
                  <TrendingUp className="h-3.5 w-3.5" />
                  {btBusy ? "Running Backtest..." : "Run Historical Backtest"}
                </Button>
                {btErr && <p className="text-xs text-rose-400">{btErr}</p>}
              </form>
            </CardContent>
          </Card>

          <div className="lg:col-span-8 space-y-5">
            {btRes ? (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <Card><CardHeader className="pb-2"><CardDescription>Invested</CardDescription><CardTitle className="font-mono-num text-lg">{formatINRCompact(btRes.invested)}</CardTitle></CardHeader></Card>
                  <Card><CardHeader className="pb-2"><CardDescription>Final Value</CardDescription><CardTitle className="font-mono-num text-lg text-emerald-500">{formatINRCompact(btRes.current_value)}</CardTitle></CardHeader></Card>
                  <Card><CardHeader className="pb-2"><CardDescription>Profit</CardDescription><CardTitle className="font-mono-num text-lg text-emerald-500">{formatINRCompact(btRes.profit)}</CardTitle></CardHeader></Card>
                  <Card><CardHeader className="pb-2"><CardDescription>Historical XIRR</CardDescription><CardTitle className="font-mono-num text-lg text-emerald-500">{fmtPct(btRes.xirr_pct)}</CardTitle></CardHeader></Card>
                </div>
                <Card>
                  <CardHeader>
                    <CardTitle>{btRes.scheme_name} ({btRes.mode})</CardTitle>
                    <CardDescription>
                      {formatDateIN(btRes.effective_start)} → {formatDateIN(btRes.effective_end)} • {btRes.units.toFixed(2)} units @ ₹{btRes.latest_nav.toFixed(4)}
                    </CardDescription>
                  </CardHeader>
                  <CardContent><EChartBox option={btChartOption} height={310} /></CardContent>
                </Card>
              </>
            ) : (
              <Card>
                <CardContent className="p-10 text-center text-xs text-[var(--muted-foreground)]">
                  Enter an AMFI scheme code (or open any scheme in Screener → Backtest) and click <strong>Run Historical Backtest</strong>.
                </CardContent>
              </Card>
            )}
          </div>
        </div>
      )}

      {/* Modal: Import AMC Portfolio Holdings CSV/JSON */}
      {showHoldingsModal && factsheet && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowHoldingsModal(false);
          }}
        >
          <Card className="w-full max-w-lg" onClick={(e) => e.stopPropagation()}>
            <CardHeader>
              <CardTitle>Import Stock Holdings CSV / JSON</CardTitle>
              <CardDescription>
                Paste CSV rows (`Name,ISIN,Sector,Weight %,PE,Market Cap`) for {factsheet.scheme.scheme_name}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <textarea
                rows={8}
                value={holdingsText}
                onChange={(e) => setHoldingsText(e.target.value)}
                placeholder={"Name,ISIN,Sector,Weight %,PE,Market Cap\nHDFC Bank,INE040A01034,Financials,8.25,18.4,Large Cap\nCoal India,INE522F01014,Energy,6.10,9.2,Large Cap"}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] p-2.5 font-mono-num text-xs outline-none focus:border-emerald-500"
              />
              {holdingsErr && <p className="text-xs text-rose-400">{holdingsErr}</p>}
              <div className="flex justify-end gap-2">
                <Button variant="outline" size="sm" onClick={() => setShowHoldingsModal(false)}>Cancel</Button>
                <Button size="sm" disabled={holdingsBusy} onClick={handleImportHoldings}>
                  {holdingsBusy ? "Importing..." : "Save & Compute Overlap"}
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </AppShell>
  );
}

export default function MutualFundExplorePage() {
  return (
    <React.Suspense fallback={<AppShell><div className="p-8 text-xs text-[var(--muted-foreground)]">Loading MF Research...</div></AppShell>}>
      <MutualFundExploreInner />
    </React.Suspense>
  );
}
