'use client';

import { useId } from 'react';
import { Input } from '@/components/ui/input';
import { koreanToday } from '@/lib/date/today-ymd';
import { cn } from '@/lib/utils';

/**
 * A6 조회 기간 — 프리셋 + 직접 입력.
 *
 * 정본 스펙: docs/02-architecture/work-screen-grammar-catalog.md §5 A6.
 *
 * [왜 필요한가 — 2026-08-26 실측]
 * 로그 저장소 5종(system·login·user·web·privacy)은 **처음부터** `searchBgnDe`/`searchEndDe`
 * 기간 조건을 구현하고 있었고, 컨트롤러의 `BaseSearchDto` 도 `searchKeywordFrom`/`searchKeywordTo`
 * 로 그 값을 받는다. 그런데 화면이 그 값을 한 번도 보내지 않아, 조사자는 기간을 좁힐 수단 없이
 * 전체를 페이지로 훑어야 했다 — 기능이 없던 게 아니라 **전달되지 않았다**.
 *
 * ⚠ 이 컴포넌트를 쓰는 로그 화면은 기간을 URL 에 싣지 않는 화면별 계약을 유지한다. ADR-0009가
 *   업무 검색어의 URL 사용을 허용해도 모든 필터의 URL 동기화를 의무화하지는 않는다.
 *
 * ⚠ 값 형식은 `YYYY-MM-DD` 다. 서버는 저장소에 따라 하이픈을 제거해 `YYYYMMDD` 컬럼과 비교하거나
 *   (UserLog) 문자열 그대로 비교한다(SysLog `ocrnYmd`) — 이 컴포넌트는 표시 형식만 소유하고
 *   변환은 서버 계약에 맡긴다.
 */
export type PeriodPreset = '1d' | '1w' | '1m' | 'all';

export interface PeriodValue {
  /** `YYYY-MM-DD`. 빈 문자열이면 조건 없음. */
  from: string;
  to: string;
}

export const EMPTY_PERIOD: PeriodValue = { from: '', to: '' };

/** 프리셋 라벨. 순서가 화면 간 드리프트하지 않도록 여기서 고정한다. */
const PRESETS: Array<{ key: PeriodPreset; label: string; days: number | null }> = [
  { key: '1d', label: '최근 1일', days: 1 },
  { key: '1w', label: '최근 1주', days: 7 },
  { key: '1m', label: '최근 1개월', days: 30 },
  { key: 'all', label: '전체', days: null },
];

function toYmd(date: Date): string {
  const month = `${date.getMonth() + 1}`.padStart(2, '0');
  const day = `${date.getDate()}`.padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

/**
 * 프리셋을 실제 기간으로 바꾼다.
 *
 * ⚠ `today` 를 인자로 받는다 — 컴포넌트가 `new Date()` 를 직접 부르면 서버 렌더와 클라이언트
 *   렌더가 자정 경계에서 갈라진다. 호출 시점(클릭 핸들러)에만 현재 시각을 읽는다.
 */
export function presetToPeriod(preset: PeriodPreset, today: Date): PeriodValue {
  const found = PRESETS.find((item) => item.key === preset);
  if (!found || found.days === null) return EMPTY_PERIOD;

  const from = new Date(today);
  // '최근 1일' 은 오늘 하루다(어제부터가 아니다) — days-1 만큼 거슬러 올라간다.
  from.setDate(from.getDate() - (found.days - 1));
  return { from: toYmd(from), to: toYmd(today) };
}

export interface PeriodFilterProps {
  value: PeriodValue;
  onChange: (next: PeriodValue) => void;
  /** 조회 조건 라벨. 화면마다 기준 컬럼이 다르므로 무엇의 기간인지 적는다(예: `발생일자`). */
  label: string;
  /**
   * 보일 프리셋(기본: 전부). '전체'(조건 없음)가 그 화면에서 전체 기간을 뜻하지 않을 때 뺀다 — 예: 통계 API 는 기간이
   * 없으면 서버 기본값(최근 1개월)을 집계하므로 '전체' 라는 이름이 거짓이 된다(2026-09-26 DIP B5 F6).
   */
  presets?: PeriodPreset[];
}

/**
 * 지금 값이 어느 프리셋과 같은가(2026-09-26 DIP C6).
 *
 * 종전에는 '전체' 만 판정해 '최근 1주' 를 눌러도 어떤 버튼도 눌린 상태로 보이지 않았다. 값이 비어 있지 않은
 * 경우는 사용자가 클라이언트에서 누른 뒤이므로 여기서 현재 시각을 읽어도 서버 렌더와 갈라지지 않는다.
 */
export function activePresetOf(value: PeriodValue, today: Date): PeriodPreset | null {
  if (value.from === '' && value.to === '') return 'all';
  const match = PRESETS.find((preset) => {
    if (preset.days === null) return false;
    const period = presetToPeriod(preset.key, today);
    return period.from === value.from && period.to === value.to;
  });
  return match?.key ?? null;
}

/** 입력이 기간 조건으로 성립하지 않는 이유. 성립하면 null. */
export function periodProblem(value: PeriodValue): string | null {
  if ((value.from === '') !== (value.to === '')) return '시작일과 종료일을 모두 입력해야 기간이 적용됩니다.';
  if (value.from && value.to && value.from > value.to) return '시작일이 종료일보다 늦습니다. 기간을 다시 입력해 주세요.';
  return null;
}

export function PeriodFilter({ value, onChange, label, presets }: PeriodFilterProps) {
  const fromId = useId();
  const toId = useId();
  const hintId = useId();
  const activePreset = activePresetOf(value, koreanToday());
  const problem = periodProblem(value);

  return (
    <div className="space-y-1">
      <span className="block text-[length:var(--font-size-body)] font-medium">{label}</span>
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label={`${label} 프리셋`} className="flex flex-wrap rounded-md border border-border p-0.5">
          {PRESETS.filter((preset) => !presets || presets.includes(preset.key)).map((preset) => (
            <button
              key={preset.key}
              type="button"
              aria-pressed={activePreset === preset.key}
              onClick={() => onChange(presetToPeriod(preset.key, koreanToday()))}
              className={cn(
                'flex h-[var(--control-h-sm)] items-center rounded px-3 text-xs font-bold transition-colors',
                activePreset === preset.key ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {preset.label}
            </button>
          ))}
        </div>

        <label htmlFor={fromId} className="sr-only">{`${label} 시작일`}</label>
        <Input
          id={fromId}
          type="date"
          className="w-40"
          value={value.from}
          max={value.to || undefined}
          onChange={(event) => onChange({ ...value, from: event.target.value })}
          aria-describedby={problem ? hintId : undefined}
        />
        {/* '~' 가 시작일 뒤에 홀로 남지 않도록 종료일과 한 묶음으로 줄을 바꾼다. 시작~종료 전체를 묶으면 좁은 칸에서 넘친다. */}
        <span className="flex items-center gap-2">
          <span aria-hidden="true" className="text-muted-foreground">~</span>
          <label htmlFor={toId} className="sr-only">{`${label} 종료일`}</label>
          <Input
            id={toId}
            type="date"
            className="w-40"
            value={value.to}
            min={value.from || undefined}
            onChange={(event) => onChange({ ...value, to: event.target.value })}
            aria-describedby={problem ? hintId : undefined}
          />
        </span>
      </div>
      {problem && (
        <p id={hintId} role="status" className="text-xs text-destructive-emphasis">{problem}</p>
      )}
    </div>
  );
}

/**
 * 서버 요청 파라미터로 바꾼다.
 *
 * [형식 — 2026-08-26 백엔드 통일 이후]
 * 종전에는 엔드포인트마다 파싱 형식이 달랐고(system 은 8자리 문자열 비교, login 은 `yyyyMMdd`,
 * privacy 는 `yyyy-MM-dd`), **틀리면 오류가 아니라 조용한 무시나 빈 결과**가 됐다. 백엔드가
 * `LogSearchPeriod` 로 두 형식을 모두 받고 해석 불가 값은 400 으로 실패시키도록 통일됐으므로,
 * 프런트는 저장소 컬럼 표준과 같은 8자리 형식 하나만 보낸다.
 *
 * ⚠ 한쪽만 입력된 기간은 **보내지 않는다** — 저장소가 `between` 을 쓰므로 한쪽만 주면 조건이
 *   통째로 무시되어, 화면은 좁혀졌다고 보여 주는데 결과는 전체인 상태가 된다.
 */
/** 조회에 실제로 실리는 기간인가 — 양쪽을 다 고른 기간만 서버로 간다(periodToParams 와 같은 판정). */
export function hasAppliedPeriod(period: PeriodValue): boolean {
  return Object.keys(periodToParams(period)).length > 0;
}

export function periodToParams(
  period: PeriodValue,
): { searchKeywordFrom?: string; searchKeywordTo?: string } {
  if (!period.from || !period.to) return {};
  const compact = (value: string) => value.replace(/-/g, '');
  return { searchKeywordFrom: compact(period.from), searchKeywordTo: compact(period.to) };
}
