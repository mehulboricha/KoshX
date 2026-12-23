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
  const { theme } = useAppTheme();

  React.useEffect(() => {
    if (!ref.current) return;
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

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      ro.disconnect();
      instance.dispose();
      chartRef.current = null;
    };
  }, [theme]);

  React.useEffect(() => {
    if (!chartRef.current) return;
    const rawSeries = Array.isArray(option.series)
      ? option.series
      : option.series
        ? [option.series]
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

    chartRef.current.setOption(
      {
        backgroundColor: "transparent",
        animation: false,
        ...(option as EChartsCoreOption),
        ...(optimizedSeries ? { series: optimizedSeries } : {}),
      },
      { notMerge: true, lazyUpdate: true },
    );
  }, [option, theme]);

  return <div ref={ref} style={{ height }} className={className ?? "w-full"} />;
}
