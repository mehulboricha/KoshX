"use client";

import * as React from "react";
import * as echarts from "echarts";
import { useAppTheme } from "@/components/theme-provider";

interface EChartBoxProps {
  option: echarts.EChartsOption;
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
    const instance = echarts.init(ref.current, theme === "dark" ? "dark" : undefined, {
      renderer: "canvas",
    });
    chartRef.current = instance;

    instance.on("legendselectchanged", (params: unknown) => {
      const p = params as { selected?: Record<string, boolean> } | null;
      if (p?.selected && onLegendSelectChangedRef.current) {
        onLegendSelectChangedRef.current(p.selected);
      }
    });

    const ro = new ResizeObserver(() => instance.resize());
    ro.observe(ref.current);

    return () => {
      ro.disconnect();
      instance.dispose();
      chartRef.current = null;
    };
  }, [theme]);

  React.useEffect(() => {
    if (!chartRef.current) return;
    chartRef.current.setOption(
      {
        backgroundColor: "transparent",
        ...option,
      },
      { notMerge: true },
    );
  }, [option, theme]);

  return <div ref={ref} style={{ height }} className={className ?? "w-full"} />;
}
