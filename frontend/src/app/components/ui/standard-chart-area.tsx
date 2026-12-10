'use client';

import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { SafeResponsiveContainer } from '@/app/components/ui/observability-charts';
import { useChartColors } from '@/lib/hooks/useChartColors';

export interface StandardChartKindProps {
  data: unknown[];
  dataKeys: string[];
}

interface ChartPoint {
  x: number;
  y: number;
  value: number;
}

/** 기준 좌표 폭. 이보다 넓은 칸은 이 좌표계를 비례로 늘린다. */
const VIEW_WIDTH = 640;
const VIEW_HEIGHT = 280;
const PLOT_LEFT = 52;
/** 그림 영역의 오른쪽 여백 — 기준 폭에서 그림 영역은 52~624 다. */
const PLOT_RIGHT_GAP = 16;
const PLOT_TOP = 16;
const PLOT_BOTTOM = 244;
const PLOT_HEIGHT = PLOT_BOTTOM - PLOT_TOP;
/** X축 눈금 사이 최소 간격(좌표 단위). 기준 폭(그림 영역 572)에서는 '10개 넘으면 8개 안팎' 규칙이 늘 더 성겨 눈금 수가 그대로다. */
const MIN_TICK_GAP = 48;
/** 마지막 눈금과 바로 앞 눈금의 최소 간격 — 'MM-DD'(10 단위 굵게) 두 글자가 겹치지 않는 폭. */
const MIN_LAST_TICK_GAP = 32;

function asRecord(row: unknown): Record<string, unknown> {
  return row && typeof row === 'object' ? (row as Record<string, unknown>) : {};
}

function toFiniteNumber(raw: unknown): number {
  const num = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(num) ? Math.max(0, num) : 0;
}

/** 보기 좋은 Y축 상한을 계산해 눈금 숫자가 정수로 떨어지게 한다. */
function niceYMax(maxVal: number): number {
  if (maxVal <= 0) return 4;
  const rawStep = maxVal / 4;
  const mag = 10 ** Math.floor(Math.log10(rawStep));
  const norm = rawStep / mag;
  const niceNorm = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  return niceNorm * mag * 4;
}

/** Fritsch-Carlson 단조 3차 보간으로 0 아래로 과도하게 꺾이지 않는 부드러운 SVG 경로를 생성한다. */
function buildMonotonePaths(points: ChartPoint[]): { linePath: string; areaPath: string } {
  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last) {
    return { linePath: '', areaPath: '' };
  }
  if (points.length === 1) {
    const linePath = `M ${first.x.toFixed(1)} ${first.y.toFixed(1)}`;
    return { linePath, areaPath: '' };
  }

  const n = points.length;
  const dx: number[] = [];
  const slopes: number[] = [];
  for (let i = 0; i < n - 1; i += 1) {
    const curr = points[i];
    const next = points[i + 1];
    if (!curr || !next) continue;
    const stepX = next.x - curr.x;
    dx.push(stepX);
    slopes.push(stepX === 0 ? 0 : (next.y - curr.y) / stepX);
  }

  const tangents = new Array<number>(n).fill(0);
  tangents[0] = slopes[0] ?? 0;
  tangents[n - 1] = slopes[n - 2] ?? 0;
  for (let i = 1; i < n - 1; i += 1) {
    const prev = slopes[i - 1] ?? 0;
    const next = slopes[i] ?? 0;
    if (prev * next <= 0) {
      tangents[i] = 0;
    } else {
      const avg = (prev + next) / 2;
      const limit = 3 * Math.min(Math.abs(prev), Math.abs(next));
      tangents[i] = Math.sign(avg) * Math.min(Math.abs(avg), limit);
    }
  }

  const segments: string[] = [`M ${first.x.toFixed(1)} ${first.y.toFixed(1)}`];
  for (let i = 0; i < n - 1; i += 1) {
    const p0 = points[i];
    const p1 = points[i + 1];
    if (!p0 || !p1) continue;
    const thirdDx = (dx[i] ?? 0) / 3;
    const m0 = tangents[i] ?? 0;
    const m1 = tangents[i + 1] ?? 0;
    const c1x = p0.x + thirdDx;
    const c1y = Math.max(PLOT_TOP, Math.min(PLOT_BOTTOM, p0.y + m0 * thirdDx));
    const c2x = p1.x - thirdDx;
    const c2y = Math.max(PLOT_TOP, Math.min(PLOT_BOTTOM, p1.y - m1 * thirdDx));
    segments.push(
      `C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`,
    );
  }

  const linePath = segments.join(' ');
  const areaPath = `${linePath} L ${last.x.toFixed(1)} ${PLOT_BOTTOM} L ${first.x.toFixed(1)} ${PLOT_BOTTOM} Z`;
  return { linePath, areaPath };
}

export function StandardChartArea({ data, dataKeys }: StandardChartKindProps) {
  const c = useChartColors();
  const gradientId = useId().replace(/[^a-zA-Z0-9]/g, '');
  const areaGradientId = `area-${gradientId}`;
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  const hitRefs = useRef<Array<SVGRectElement | null>>([]);
  // 칸은 컨테이너가 자기 크기를 잰 뒤에야 그려진다 — 첫 커밋에는 없으므로 ref 가 아니라 칸이 붙는 순간을 상태로 받아 그때 관찰을 건다.
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  // 좌표 폭: 기준 폭보다 좁은 칸은 잰 폭(px)을 좌표 폭으로 써 축 글자가 10px 아래로 줄지 않게 한다.
  // 첫 출력은 재기 전 기준 폭이라 어디서나 같고, 상태는 관찰 콜백에서만 바꾼다(react-hooks/set-state-in-effect).
  const [viewWidth, setViewWidth] = useState(VIEW_WIDTH);
  useLayoutEffect(() => {
    if (!frame || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? 0;
      if (width > 0) setViewWidth(Math.min(VIEW_WIDTH, Math.round(width)));
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, [frame]);
  const plotRight = viewWidth - PLOT_RIGHT_GAP;
  const plotWidth = plotRight - PLOT_LEFT;

  const records = useMemo(() => (Array.isArray(data) ? data.map(asRecord) : []), [data]);
  const keys = useMemo(() => dataKeys || [], [dataKeys]);

  const yMax = useMemo(() => {
    let maxVal = 0;
    for (const row of records) {
      for (const key of keys) {
        maxVal = Math.max(maxVal, toFiniteNumber(row[key]));
      }
    }
    return niceYMax(maxVal);
  }, [records, keys]);

  const yTicks = useMemo(() => {
    const rawValues = yMax <= 4
      ? Array.from({ length: yMax + 1 }, (_, i) => i)
      : [0, 0.25, 0.5, 0.75, 1].map((r) => Math.round(yMax * r));
    const uniqueValues = [...new Set(rawValues)];
    return uniqueValues.map((value) => ({
      value,
      y: PLOT_BOTTOM - (value / yMax) * PLOT_HEIGHT,
    }));
  }, [yMax]);

  const xPositions = useMemo(() => {
    const count = records.length;
    if (count === 0) return [];
    if (count === 1) return [PLOT_LEFT + plotWidth / 2];
    return records.map((_, idx) => PLOT_LEFT + (idx / (count - 1)) * plotWidth);
  }, [records, plotWidth]);

  const seriesList = useMemo(() => keys.map((key, seriesIdx) => {
    const color = seriesIdx === 0 ? c.accent : (c.series[seriesIdx % c.series.length] ?? c.accent);
    const points: ChartPoint[] = records.map((row, idx) => {
      const value = toFiniteNumber(row[key]);
      const y = PLOT_BOTTOM - (value / yMax) * PLOT_HEIGHT;
      return { x: xPositions[idx] ?? PLOT_LEFT, y, value };
    });
    return {
      key,
      color,
      points,
      ...buildMonotonePaths(points),
    };
  }), [keys, records, xPositions, yMax, c.accent, c.series]);

  const xLabels = useMemo(
    () => records.map((row) => String(row.name ?? '')),
    [records],
  );

  // X축 눈금: 10개를 넘으면 8개 안팎으로 간추리고, 좁은 칸에서는 눈금 사이가 MIN_TICK_GAP 아래로 내려가지 않게 더 건너뛴다.
  // 첫·마지막 눈금은 남기고, 마지막 눈금에 MIN_LAST_TICK_GAP 보다 붙은 바로 앞 눈금만 뺀다(글자 겹침).
  const lastIdx = xLabels.length - 1;
  const tickStep = Math.max(
    xLabels.length > 10 ? Math.ceil(xLabels.length / 8) : 1,
    lastIdx > 0 ? Math.ceil(lastIdx / Math.max(1, Math.floor(plotWidth / MIN_TICK_GAP))) : 1,
  );
  const tickGap = lastIdx > 0 ? plotWidth / lastIdx : 0;

  const activeRecord = activeIdx !== null && activeIdx >= 0 && activeIdx < records.length
    ? (records[activeIdx] ?? null)
    : null;
  const activeLabel = activeIdx !== null ? (xLabels[activeIdx] ?? '') : '';
  const activePos = activeIdx !== null ? xPositions[activeIdx] : undefined;
  const activeLeftPct = activePos !== undefined
    ? ((activePos - PLOT_LEFT) / plotWidth) * 100
    : 50;

  return (
    <SafeResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={0}>
      <div ref={setFrame} className="relative w-full h-full select-none">
        <ol className="sr-only" aria-label="차트 X축 순서">
          {xLabels.map((label, idx) => (
            <li key={`${label}-${idx}`}>{label}</li>
          ))}
        </ol>

        <svg
          viewBox={`0 0 ${viewWidth} ${VIEW_HEIGHT}`}
          className="w-full h-full overflow-visible"
          role="group"
          aria-label="일자별 추이 영역 차트"
          onMouseLeave={() => {
            // 키보드 초점이 남아 있는 점이 있으면 표시와 로빙 정지점을 그 점으로 되돌린다.
            const focused = hitRefs.current.findIndex((el) => el !== null && el === document.activeElement);
            setActiveIdx(focused >= 0 ? focused : null);
          }}
        >
          <defs>
            <linearGradient id={areaGradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor={c.accent} stopOpacity={0.3} />
              <stop offset="95%" stopColor={c.accent} stopOpacity={0} />
            </linearGradient>
          </defs>

          {yTicks.map((tick, idx) => (
            <g key={`${tick.value}-${idx}`}>
              <line
                x1={PLOT_LEFT}
                y1={tick.y}
                x2={plotRight}
                y2={tick.y}
                stroke={c.grid}
                strokeDasharray="3 3"
              />
              <text
                x={PLOT_LEFT - 8}
                y={tick.y + 3}
                textAnchor="end"
                fill={c.tick}
                fontSize={10}
                fontWeight={800}
                aria-hidden="true"
              >
                {tick.value.toLocaleString()}
              </text>
            </g>
          ))}

          <line
            x1={PLOT_LEFT}
            y1={PLOT_BOTTOM}
            x2={plotRight}
            y2={PLOT_BOTTOM}
            stroke={c.axis}
          />

          {xLabels.map((label, idx) => {
            const shouldShow = idx === lastIdx
              || (idx % tickStep === 0 && (lastIdx - idx) * tickGap >= MIN_LAST_TICK_GAP);
            if (!shouldShow) return null;
            const x = xPositions[idx] ?? PLOT_LEFT;
            return (
              <text
                key={`${label}-${idx}`}
                x={x}
                y={PLOT_BOTTOM + 16}
                textAnchor="middle"
                fill={c.tick}
                fontSize={10}
                fontWeight={800}
                aria-hidden="true"
              >
                {label}
              </text>
            );
          })}

          {activePos !== undefined ? (
            <line
              x1={activePos}
              y1={PLOT_TOP}
              x2={activePos}
              y2={PLOT_BOTTOM}
              stroke={c.axis}
              strokeWidth={1}
            />
          ) : null}

          {seriesList.map((series, idx) => (
            <g key={series.key}>
              {series.areaPath ? (
                <path
                  d={series.areaPath}
                  fill={idx === 0 ? `url(#${areaGradientId})` : series.color}
                  fillOpacity={idx === 0 ? 1 : 0.12}
                />
              ) : null}
              {series.linePath ? (
                <path
                  d={series.linePath}
                  fill="none"
                  stroke={series.color}
                  strokeWidth={3}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              ) : null}
              {series.points.map((pt, pointIdx) => (
                <circle
                  key={`${series.key}-${pointIdx}`}
                  cx={pt.x}
                  cy={pt.y}
                  r={activeIdx === pointIdx || series.points.length === 1 ? 4.5 : 2.5}
                  fill={series.color}
                  stroke={c.surface}
                  strokeWidth={1.5}
                />
              ))}
            </g>
          ))}

          {records.map((_, idx) => {
            const count = records.length;
            const centerX = xPositions[idx] ?? PLOT_LEFT;
            const prevX = idx > 0 ? (xPositions[idx - 1] ?? PLOT_LEFT) : PLOT_LEFT;
            const nextX = idx < count - 1 ? (xPositions[idx + 1] ?? plotRight) : plotRight;
            const hitLeft = idx === 0 ? PLOT_LEFT : (prevX + centerX) / 2;
            const hitRight = idx === count - 1 ? plotRight : (centerX + nextX) / 2;
            const bandWidth = Math.max(8, hitRight - hitLeft);
            const rovingIdx = activeIdx !== null && activeIdx < count ? activeIdx : 0;

            return (
              <rect
                key={`hit-${idx}`}
                ref={(el) => { hitRefs.current[idx] = el; }}
                x={hitLeft}
                y={PLOT_TOP}
                width={bandWidth}
                height={PLOT_HEIGHT}
                fill="transparent"
                className="cursor-pointer outline-none"
                tabIndex={idx === rovingIdx ? 0 : -1}
                role="img"
                aria-label={`${xLabels[idx]}: ${keys.map((k) => `${k} ${toFiniteNumber(records[idx]?.[k]).toLocaleString()}`).join(', ')}`}
                onMouseEnter={() => setActiveIdx(idx)}
                onFocus={() => setActiveIdx(idx)}
                onBlur={() => setActiveIdx((prev) => (prev === idx ? null : prev))}
                onKeyDown={(e) => {
                  let next: number | null = null;
                  if (e.key === 'ArrowRight') next = Math.min(count - 1, idx + 1);
                  else if (e.key === 'ArrowLeft') next = Math.max(0, idx - 1);
                  else if (e.key === 'Home') next = 0;
                  else if (e.key === 'End') next = count - 1;
                  if (next === null) return;
                  e.preventDefault();
                  setActiveIdx(next);
                  hitRefs.current[next]?.focus();
                }}
              />
            );
          })}
        </svg>

        {activeRecord ? (
          <CustomTooltip
            active
            label={activeLabel}
            leftPct={activeLeftPct}
            payload={keys.map((key, idx) => ({
              name: key,
              value: toFiniteNumber(activeRecord[key]),
              color: idx === 0 ? c.accent : (c.series[idx % c.series.length] ?? c.accent),
            }))}
          />
        ) : null}
      </div>
    </SafeResponsiveContainer>
  );
}

interface TooltipPayloadItem {
  name?: string;
  value?: number | string;
  color?: string;
  fill?: string;
}

function CustomTooltip({
  active,
  payload,
  label,
  leftPct = 50,
}: {
  active?: boolean;
  payload?: TooltipPayloadItem[];
  label?: string;
  leftPct?: number;
}) {
  if (active && payload && payload.length) {
    const clampedPct = Math.max(15, Math.min(85, leftPct));
    return (
      <div
        role="status"
        className="pointer-events-none absolute top-2 -translate-x-1/2 bg-background/95 backdrop-blur-sm border shadow-2xl rounded-lg p-3 min-w-[120px] z-10"
        style={{ left: `${clampedPct}%` }}
      >
        <p className="text-xs font-bold text-muted-foreground mb-1 tracking-tighter">{label}</p>
        <div className="space-y-1">
          {payload.map((p, idx) => (
            <div key={`tooltip-item-${idx}`} className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-2">
                <div className="w-2 h-2 rounded-full" style={{ backgroundColor: p.color || p.fill }} />
                <span className="text-sm font-bold text-foreground">{p.name}</span>
              </div>
              <span className="text-sm font-bold text-primary">
                {typeof p.value === 'number' ? p.value.toLocaleString() : (p.value ?? 0)}
              </span>
            </div>
          ))}
        </div>
      </div>
    );
  }
  return null;
}
