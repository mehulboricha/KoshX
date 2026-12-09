"use client";

import * as React from "react";
import * as echarts from "echarts";
import { useAppTheme } from "@/components/theme-provider";

interface EChartBoxProps {
  option: echarts.EChartsOption;
  height?: number;
  className?: string;
}

export function EChartBox({ option, height = 320, className }: EChartBoxProps) {
  const ref = React.useRef<HTMLDivElement | null>(null);
  const chartRef = React.useRef<echarts.ECharts | null>(null);
  const { theme } = useAppTheme();

  React.useEffect(() => {
    if (!ref.current) return;
    const instance = echarts.init(ref.current, theme === "dark" ? "dark" : undefined, {
      renderer: "canvas",
    });
    chartRef.current = instance;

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
