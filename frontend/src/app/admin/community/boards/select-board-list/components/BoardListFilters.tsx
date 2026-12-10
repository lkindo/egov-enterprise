'use client';

import React, { useRef, useState } from 'react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Search, ArrowUpDown, X } from "lucide-react";
import { fromDateInputValue, parseStorageYmd, toDateInputValue, toStorageYmd } from "@/lib/format-date";
import { cn } from "@/lib/utils";

const PERIOD_INPUT_CLASS = "!h-[var(--filter-control-h)] rounded-lg border border-input bg-card text-sm font-bold shadow-sm";

/** 날짜 칸의 값('yyyy-MM-dd')을 Date 로 읽는다. 빈 값과 연도를 다 치기 전의 값('0002-…')은 날짜가 아니다. */
function parseDateField(text: string): Date | undefined {
  if (!/^[1-9]/.test(text)) return undefined;
  return parseStorageYmd(fromDateInputValue(text)) ?? undefined;
}

function dateFieldValue(date: Date | undefined): string {
  return date ? toDateInputValue(toStorageYmd(date)) : '';
}

/**
 * 칸에 무언가 보이지만 날짜로 읽을 수 없는 상태. 그대로 조회하면 그 쪽 기간이 조용히 빠진다(빈 칸은 의도한 '한쪽 기간'이라 해당 없다).
 * 일부 구간만 채운 네이티브 칸은 value 가 '' 이고 input 이벤트도 내지 않아 제출 때 validity.badInput 으로만 알 수 있다.
 */
function isIncompleteDateField(text: string, input: HTMLInputElement | null): boolean {
  return (text !== '' && parseDateField(text) === undefined) || input?.validity.badInput === true;
}

type PeriodField = 'start' | 'end';
const PERIOD_FIELD_LABEL: Record<PeriodField, string> = { start: '시작일', end: '종료일' };
const NO_INCOMPLETE_PERIOD: Record<PeriodField, boolean> = { start: false, end: false };

/**
 * 날짜 칸 하나의 글자 상태. 칸이 준 문자열을 그대로 든다 — 치는 중인 값을 Date 로 바꿨다 되돌려 쓰면 칸이 지워진다.
 * 온전한 날짜나 빈 값이 될 때만 부모의 Date 가 바뀌고, 부모 값이 밖에서 바뀌면(주소 이동) 칸을 그 값으로 맞춘다.
 */
function useDateField(date: Date | undefined, setDate: (date?: Date) => void) {
  const committed = dateFieldValue(date);
  const [text, setText] = useState(committed);
  const [seenCommitted, setSeenCommitted] = useState(committed);
  if (committed !== seenCommitted) {
    setSeenCommitted(committed);
    if (dateFieldValue(parseDateField(text)) !== committed) setText(committed);
  }
  return {
    text,
    change: (next: string) => { setText(next); setDate(parseDateField(next)); },
    clear: () => setText(''),
  };
}

interface BoardListFiltersProps {
  searchWrd: string;
  setSearchWrd: (val: string) => void;
  searchCnd: string;
  setSearchCnd: (val: string) => void;
  orderBy: string;
  setOrderBy: (val: string) => void;
  startDate?: Date;
  setStartDate: (date?: Date) => void;
  endDate?: Date;
  setEndDate: (date?: Date) => void;
  onSearch: (e: React.FormEvent) => void;
  onReset: () => void;
  /**
   * 기간 선택을 보일지(기본 보임). [2026-10-26 ADR-0043 UX-13] 캘린더 템플릿은 달 이동이 곧 기간이라 끈다 — 기간 선택의 시작일이
   * 보이는 달을 바꿔 두 조작이 서로 덮었다.
   */
  showPeriod?: boolean;
}

export const BoardListFilters = ({
  searchWrd,
  setSearchWrd,
  searchCnd,
  setSearchCnd,
  orderBy,
  setOrderBy,
  startDate,
  setStartDate,
  endDate,
  setEndDate,
  onSearch,
  onReset,
  showPeriod = true,
}: BoardListFiltersProps) => {
  const start = useDateField(startDate, setStartDate);
  const end = useDateField(endDate, setEndDate);
  const startInputRef = useRef<HTMLInputElement>(null);
  const endInputRef = useRef<HTMLInputElement>(null);
  const [incompletePeriod, setIncompletePeriod] = useState(NO_INCOMPLETE_PERIOD);
  const clearIncomplete = (field: PeriodField) =>
    setIncompletePeriod((prev) => (prev[field] ? { ...prev, [field]: false } : prev));
  const periodNoticeId = (field: PeriodField) => `board-period-${field}-notice`;

  const handleSearchSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    if (showPeriod) {
      const next = {
        start: isIncompleteDateField(start.text, startInputRef.current),
        end: isIncompleteDateField(end.text, endInputRef.current),
      };
      if (next.start || next.end) {
        event.preventDefault();
        setIncompletePeriod(next);
        (next.start ? startInputRef.current : endInputRef.current)?.focus();
        return;
      }
    }
    onSearch(event);
  };

  return (
    <div className="flex flex-row items-center gap-3 mb-4 bg-muted/50 p-6 rounded-lg border border-border shadow-inner">
      <form onSubmit={handleSearchSubmit} className="flex flex-col gap-3 w-full">
        <div className="flex flex-col md:flex-row items-center gap-3 w-full">
          <Select value={searchCnd} onValueChange={setSearchCnd}>
              <SelectTrigger className="w-full md:w-[220px] !h-[var(--filter-control-h)] rounded-lg border border-input bg-card font-bold shadow-sm flex items-center leading-none" aria-label="검색 조건 선택">
                <SelectValue placeholder="검색 조건" />
              </SelectTrigger>
              {/*
                [2026-09-05 규범 확정] '작성자' 모드(searchCnd=2)를 유지한다(ADR-0009).
                이 모드를 쓰면 짝인 `searchWrd` 에 **사람 이름이 URL 에 실린다** — 부작용이 아니라
                그 모드의 정의다. 그 사실이 알려진 채 URL 유지가 승인됐다.
                ⚠ `searchWrd` 를 URL 에서 걷게 되면 `searchCnd` 도 홀로 남을 이유가 없어 함께 제거해야 한다.
              */}
              <SelectContent>
                <SelectItem value="0">제목</SelectItem>
                <SelectItem value="1">내용</SelectItem>
                <SelectItem value="2">작성자</SelectItem>
              </SelectContent>
          </Select>
          <div className="relative flex-1 group !h-[var(--filter-control-h)]">
            <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground z-10 group-focus-within:text-primary transition-colors" />
            <Input
              id="board-search-input"
              data-testid="board-search-input"
              type="text"
              className="pl-12 pr-10 !h-[var(--filter-control-h)] text-sm border border-input bg-card shadow-sm rounded-lg focus-visible:ring-primary/20 transition-all font-bold leading-none flex items-center"
              placeholder="어떤 정보를 찾으시나요?"
              value={searchWrd}
              onChange={(e) => setSearchWrd(e.target.value)}
              aria-label="검색어 입력"
            />
            {/* [2026-10-01] '⌘K' 배지를 걷었다 — 그 단축키는 이 검색칸이 아니라 전역 명령 센터를 연다. */}
            {searchWrd && (
              <button
                type="button"
                onClick={() => setSearchWrd("")}
                className="absolute right-4 top-1/2 -translate-y-1/2 p-1 text-muted-foreground hover:text-muted-foreground transition-colors"
                aria-label="검색어 초기화"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-col md:flex-row items-center gap-3 w-full">
          <div className="flex flex-wrap items-center gap-2 flex-1 w-full">
            {showPeriod && (
            // 시작일·종료일은 따로 비워 둘 수 있다 — 한쪽만 고르면 그 날짜 이후(또는 이전) 전부를 조회한다.
            <div
              role="group"
              aria-label="기간"
              className={cn(
                'flex w-full flex-col gap-2 md:w-auto md:flex-row md:items-center',
                // 안내가 있을 때만 줄을 넘겨 칸 아래에 둔다 — 안내가 없으면 높이·배치가 그대로다.
                (incompletePeriod.start || incompletePeriod.end) && 'md:flex-wrap',
              )}
            >
              <label htmlFor="board-period-start" className="sr-only">시작일</label>
              <Input
                ref={startInputRef}
                id="board-period-start"
                type="date"
                value={start.text}
                onChange={(e) => { clearIncomplete('start'); start.change(e.target.value); }}
                aria-describedby={incompletePeriod.start ? periodNoticeId('start') : undefined}
                className={`${PERIOD_INPUT_CLASS} w-full md:w-40`}
              />
              <span className="flex items-center gap-2">
                <span aria-hidden="true" className="text-muted-foreground">~</span>
                <label htmlFor="board-period-end" className="sr-only">종료일</label>
                <Input
                  ref={endInputRef}
                  id="board-period-end"
                  type="date"
                  value={end.text}
                  onChange={(e) => { clearIncomplete('end'); end.change(e.target.value); }}
                  aria-describedby={incompletePeriod.end ? periodNoticeId('end') : undefined}
                  className={`${PERIOD_INPUT_CLASS} min-w-0 flex-1 md:w-40 md:flex-none`}
                />
              </span>
              {(['start', 'end'] as const).map((field) => (incompletePeriod[field] ? (
                <p key={field} id={periodNoticeId(field)} role="status" className="w-full text-xs font-bold text-destructive-emphasis md:basis-full">
                  {PERIOD_FIELD_LABEL[field]}을 끝까지 입력하거나 비워 주세요.
                </p>
              ) : null))}
            </div>
            )}

            <Select value={orderBy} onValueChange={setOrderBy}>
                <SelectTrigger data-testid="board-sort-select" className="w-full md:w-[140px] !h-[var(--filter-control-h)] rounded-lg border border-input bg-card font-bold shadow-sm text-sm flex items-center leading-none" aria-label="정렬 방식 선택">
                  <ArrowUpDown className="mr-2 h-3.5 w-3.5 text-primary opacity-50 shrink-0" />
                  <SelectValue placeholder="정렬 방식" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="date">최신순</SelectItem>
                  <SelectItem value="views">조회수순</SelectItem>
                  <SelectItem value="comments">댓글순</SelectItem>
                </SelectContent>
            </Select>
          </div>

          <div className="flex gap-2 w-full md:w-auto">
             {/* 다 치지 않은 날짜는 부모 상태에 없으므로 칸의 글자도 여기서 비운다. */}
             <Button type="button" variant="outline" size="lg" onClick={() => { start.clear(); end.clear(); setIncompletePeriod(NO_INCOMPLETE_PERIOD); onReset(); }} className="!h-[var(--filter-control-h)] px-6 gap-2 border-border font-bold rounded-lg" aria-label="필터 초기화">
               초기화
             </Button>
             <Button type="submit" size="lg" className="flex-1 md:flex-none !h-[var(--filter-control-h)] px-10 gap-2 bg-surface-inverse border border-surface-inverse-border shadow-xl transition-colors font-bold text-surface-inverse-foreground rounded-lg flex items-center leading-none" aria-label="검색 수행">
               <Search className="w-4 h-4 shrink-0" /> 조회
             </Button>
          </div>
        </div>
      </form>
    </div>
  );
};
