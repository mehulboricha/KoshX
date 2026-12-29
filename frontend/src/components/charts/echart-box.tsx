"use client";

import * as React from "react";
import * as echarts from "echarts/core";
import { BarChart, LineChart, PieChart } from "echarts/charts";
import {
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  MarkPointComponent,
  TitleComponent,
  TooltipComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import type { EChartsOption } from "echarts";
import type { EChartsCoreOption } from "echarts/core";
import { useAppTheme } from "@/components/theme-provider";

echarts.use([
  LineChart,
  BarChart,
  PieChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  TitleComponent,
  MarkPointComponent,
  MarkLineComponent,
  CanvasRenderer,
]);

interface EChartBoxProps {
  option: EChartsOption;
  height?: number;
  className?: string;
  onLegendSelectChanged?: (selected: Record<string, boolean>) => void;
}

export function EChartBox({ option, height = 320, className, onLegendSelectChanged }: EChartBoxProps) {
  const ref = React.useRef<HTMLDivElement | null>(null);
  const chartRef = React.useRef<echarts.ECharts | null>(null);
  const onLegendSelectChangedRef = React.useRef(onLegendSelectChanged);
  onLegendSelectChangedRef.current = onLegendSelectChanged;
  const optionRef = React.useRef(option);
  optionRef.current = option;
  const pendingOptionRef = React.useRef(false);
  const [isVisible, setIsVisible] = React.useState(false);
  const { theme } = useAppTheme();

  React.useEffect(() => {
    const el = ref.current;
    if (!el || isVisible) return;
    if (typeof IntersectionObserver === "undefined") {
      setIsVisible(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setIsVisible(true);
          io.disconnect();
        }
      },
      { rootMargin: "200px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [isVisible]);

  const applyOption = React.useCallback((instance: echarts.ECharts, opt: EChartsCoreOption) => {
    const rawSeries = Array.isArray(opt.series)
      ? opt.series
      : opt.series
        ? [opt.series]
        : null;
    const optimizedSeries = rawSeries
      ? rawSeries.map((s) => {
          if (
            s &&
            typeof s === "object" &&
            (s as { type?: string }).type === "line" &&
            !(s as { stack?: string }).stack &&
            Array.isArray((s as { data?: unknown[] }).data) &&
            (s as { data: unknown[] }).data.length > 250 &&
            !(s as { sampling?: string }).sampling
          ) {
            return { ...s, sampling: "lttb" as const };
          }
          return s;
        })
      : undefined;

    const mergedTooltip =
      opt.tooltip && typeof opt.tooltip === "object" && !Array.isArray(opt.tooltip)
        ? { confine: true, ...opt.tooltip }
        : opt.tooltip;

    const hasObjectLegend =
      opt.legend && typeof opt.legend === "object" && !Array.isArray(opt.legend);
    const rawLegend = hasObjectLegend ? (opt.legend as Record<string, unknown>) : null;
    const normalizedLegend = rawLegend
      ? {
          type: "scroll",
          left: 4,
          right: 4,
          pageIconSize: 10,
          pageButtonItemGap: 4,
          pageTextStyle: { fontSize: 10 },
          ...rawLegend,
        }
      : opt.legend;

    const hasObjectGrid =
      opt.grid && typeof opt.grid === "object" && !Array.isArray(opt.grid);
    let normalizedGrid = opt.grid;
    if (hasObjectGrid && rawLegend) {
      const g = { ...(opt.grid as Record<string, unknown>) };
      if (rawLegend.bottom !== undefined) {
        g.bottom = typeof g.bottom === "number" ? Math.max(g.bottom, 44) : g.bottom ?? 44;
      } else {
        g.top = typeof g.top === "number" ? Math.max(g.top, 44) : g.top ?? 44;
      }
      normalizedGrid = g;
    }

    instance.setOption(
      {
        backgroundColor: "transparent",
        animation: false,
        ...opt,
        ...(mergedTooltip ? { tooltip: mergedTooltip } : {}),
        ...(normalizedLegend ? { legend: normalizedLegend } : {}),
        ...(normalizedGrid ? { grid: normalizedGrid } : {}),
        ...(optimizedSeries ? { series: optimizedSeries } : {}),
      },
      { notMerge: true, lazyUpdate: true },
    );
  }, []);

  React.useEffect(() => {
    if (!ref.current || !isVisible) return;
    const dpr = typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, 2) : 1;
    const instance = echarts.init(ref.current, theme === "dark" ? "dark" : undefined, {
      renderer: "canvas",
      devicePixelRatio: dpr,
    });
    chartRef.current = instance;

    instance.on("legendselectchanged", (params: unknown) => {
      const p = params as { selected?: Record<string, boolean> } | null;
      if (p?.selected && onLegendSelectChangedRef.current) {
        onLegendSelectChangedRef.current(p.selected);
      }
    });

    let lastW = ref.current.clientWidth;
    let lastH = ref.current.clientHeight;
    let rafId = 0;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      const w = rect ? Math.round(rect.width) : (ref.current?.clientWidth ?? 0);
      const h = rect ? Math.round(rect.height) : (ref.current?.clientHeight ?? 0);
      if (w === lastW && h === lastH) return;
      lastW = w;
      lastH = h;
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        instance.resize();
      });
    });
    ro.observe(ref.current);
    if (typeof document === "undefined" || !document.hidden) {
      applyOption(instance, optionRef.current);
      pendingOptionRef.current = false;
    } else {
      pendingOptionRef.current = true;
    }

    const onVisibility = () => {
      if (!document.hidden && pendingOptionRef.current && chartRef.current) {
        applyOption(chartRef.current, optionRef.current);
        pendingOptionRef.current = false;
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      if (rafId) cancelAnimationFrame(rafId);
      ro.disconnect();
      instance.dispose();
      chartRef.current = null;
    };
  }, [theme, isVisible, applyOption]);

  React.useEffect(() => {
    if (!chartRef.current) return;
    if (typeof document !== "undefined" && document.hidden) {
      pendingOptionRef.current = true;
      return;
    }
    applyOption(chartRef.current, option);
    pendingOptionRef.current = false;
  }, [option, theme, applyOption]);

  return <div ref={ref} style={{ height }} className={className ?? "w-full"} />;
}
