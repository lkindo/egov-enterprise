'use client';

import { useState, useEffect, useRef } from 'react';
import {
  PieChart,
  Pie,
  Cell,
  ResponsiveContainer,
  type ResponsiveContainerProps,
} from 'recharts';
import { cn } from '@/lib/utils';
// Recharts 는 grid/axis 색을 SVG presentation attribute 로 방출해 `var()` 가 해석되지 않는다 — 차트 색은
// 디자인 토큰을 런타임에 읽는 SSOT 훅에서 받는다(브랜드 프로필·라이트/다크를 함께 따른다).
import { useChartColors } from '@/lib/hooks/useChartColors';

/**
 * Recharts의 'width(-1)' 경고를 방지하기 위해 컨테이너 크기가 0보다 클 때만 렌더링하는 안전한 래퍼
 */
export const SafeResponsiveContainer = ({ children, ...props }: ResponsiveContainerProps) => {
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 });
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!containerRef.current) return;
    
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          setDimensions({ width, height });
        }
      }
    });

    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={containerRef} className="w-full h-full min-h-[inherit]">
      {dimensions.width > 0 && dimensions.height > 0 && (
        <ResponsiveContainer {...props} width="100%" height="100%">
          {children}
        </ResponsiveContainer>
      )}
    </div>
  );
};

/**
 * 1. GaugeChart
 * DB 커넥션 및 리소스 사용률을 계기판 형태로 시각화합니다.
 */
interface GaugeChartProps {
 value: number | null; // 0 to 100, null = 측정값 없음
 title: string;
 unit?: string;
 color?: string;
 className?: string;
}

export function GaugeChart({ value, title, unit = '%', color, className }: GaugeChartProps) {
  const c = useChartColors();
  const activeColor = color ?? c.accent;
  // 조회 실패·미측정을 0% 로 그리지 않는다(formatRules.number.unknownAsZero).
  const measured = typeof value === 'number' && Number.isFinite(value) ? value : null;

  const data = [
    { value: measured ?? 0 },
    { value: measured === null ? 100 : 100 - measured }
  ];

  return (
    <div className={cn("flex flex-col items-center justify-center relative p-6 bg-card border rounded-lg shadow-sm overflow-hidden group", className)}>
      <div className="absolute top-0 right-0 p-4 opacity-10 group-hover:opacity-100 transition-opacity">
        <div className="w-2 h-2 rounded-full bg-primary animate-ping" />
      </div>
      <div className="w-full h-[180px] relative">
        <SafeResponsiveContainer>
          <PieChart>
            <Pie
              data={data}
              cx="50%"
              cy="75%"
              startAngle={180}
              endAngle={0}
              innerRadius={60}
              outerRadius={80}
              paddingAngle={0}
              dataKey="value"
              stroke="none"
            >
              <Cell key="gauge-active" fill={activeColor} className="drop-shadow-[0_0_8px_rgba(59,130,246,0.5)]" />
              <Cell key="gauge-muted" fill={c.muted} />
            </Pie>
          </PieChart>
        </SafeResponsiveContainer>
        <div className="absolute inset-x-0 bottom-[20%] flex flex-col items-center justify-center">
          {measured === null
            ? <span className="text-lg font-bold tracking-tight text-muted-foreground">측정값 없음</span>
            : <span className="text-3xl font-bold tracking-tighter text-foreground">{Math.round(measured)}{unit}</span>}
          <span className="text-xs font-bold text-muted-foreground tracking-tight">{title}</span>
        </div>
      </div>
      {measured !== null && measured > 90 && (
        <div className="mt-2 px-3 py-1 bg-destructive/10 text-destructive-emphasis text-xs font-bold rounded-lg animate-pulse">
          CRITICAL THRESHOLD
        </div>
      )}
    </div>
  );
}

