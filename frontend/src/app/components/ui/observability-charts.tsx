'use client';

import { useState, useEffect, useRef, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
// SVG 차트는 CSS var()가 presentation attribute 로 직접 해석되지 않는 경로를 피하려고
// 디자인 토큰을 런타임에 읽는 SSOT 훅에서 구체 색 문자열을 받는다.
import { useChartColors } from '@/lib/hooks/useChartColors';

export interface SafeResponsiveContainerProps {
  children?: ReactNode;
  width?: number | string;
  height?: number | string;
  minWidth?: number | string;
  minHeight?: number | string;
  className?: string;
}

/**
 * 차트 컨테이너 크기가 0보다 클 때만 자식을 마운트하는 안전한 래퍼.
 * 접힌 패널이나 레이아웃 확정 전 단계에서 0px 렌더를 피한다.
 */
export const SafeResponsiveContainer = ({ children, className }: SafeResponsiveContainerProps) => {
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
    <div ref={containerRef} className={cn('w-full h-full min-h-[inherit]', className)}>
      {dimensions.width > 0 && dimensions.height > 0 ? children : null}
    </div>
  );
};

interface GaugeChartProps {
  value: number | null; // 0 to 100, null = 측정값 없음
  title: string;
  unit?: string;
  color?: string;
  className?: string;
}

const GAUGE_CENTER_X = 100;
const GAUGE_CENTER_Y = 100;
const GAUGE_RADIUS = 80;
const GAUGE_TRACK_PATH = `M ${GAUGE_CENTER_X - GAUGE_RADIUS} ${GAUGE_CENTER_Y} A ${GAUGE_RADIUS} ${GAUGE_RADIUS} 0 0 1 ${GAUGE_CENTER_X + GAUGE_RADIUS} ${GAUGE_CENTER_Y}`;

function gaugeArcPath(percentage: number): string | null {
  if (percentage <= 0) return null;
  const clamped = Math.min(100, percentage);
  const theta = Math.PI * (1 - clamped / 100);
  const endX = GAUGE_CENTER_X + GAUGE_RADIUS * Math.cos(theta);
  const endY = GAUGE_CENTER_Y - GAUGE_RADIUS * Math.sin(theta);
  return `M ${GAUGE_CENTER_X - GAUGE_RADIUS} ${GAUGE_CENTER_Y} A ${GAUGE_RADIUS} ${GAUGE_RADIUS} 0 0 1 ${endX.toFixed(2)} ${endY.toFixed(2)}`;
}

/**
 * 1. GaugeChart
 * DB 커넥션 및 리소스 사용률을 계기판 형태로 시각화합니다.
 */
export function GaugeChart({ value, title, unit = '%', color, className }: GaugeChartProps) {
  const c = useChartColors();
  const activeColor = color ?? c.accent;
  // 조회 실패·미측정을 0% 로 그리지 않는다(formatRules.number.unknownAsZero).
  const measured = typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.min(100, value))
    : null;
  const activeArc = measured === null ? null : gaugeArcPath(measured);
  const ariaLabel = measured === null
    ? `${title}: 측정값 없음`
    : `${title}: ${Math.round(measured)}${unit}`;

  return (
    <div className={cn('flex flex-col items-center justify-center relative p-6 bg-card border rounded-lg shadow-sm overflow-hidden group', className)}>
      <div className="absolute top-0 right-0 p-4 opacity-10 group-hover:opacity-100 transition-opacity">
        <div className="w-2 h-2 rounded-full bg-primary animate-ping" />
      </div>
      <div className="w-full h-[180px] relative flex items-center justify-center">
        <svg
          viewBox="0 0 200 115"
          className="w-full h-full max-w-[240px] overflow-visible"
          role="img"
          aria-label={ariaLabel}
        >
          <path
            d={GAUGE_TRACK_PATH}
            fill="none"
            stroke={c.muted}
            strokeWidth={18}
            strokeLinecap="butt"
          />
          {activeArc ? (
            <path
              d={activeArc}
              fill="none"
              stroke={activeColor}
              strokeWidth={18}
              strokeLinecap="butt"
            />
          ) : null}
        </svg>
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
