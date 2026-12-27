'use client';

import React from 'react';
import dynamic from 'next/dynamic';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { AlertCircle, Calendar as CalendarIcon, Search, X } from "lucide-react";
import { formatYmdDash } from "@/lib/date-format";
import { cn } from "@/lib/utils";

const Calendar = dynamic(() => import("@/components/ui/calendar").then((m) => m.Calendar), { ssr: false });

const SEARCH_CND_LABELS: Record<string, string> = { '0': '제목', '1': '내용', '2': '작성자' };

interface BoardListFiltersProps {
  searchWrd: string;
  setSearchWrd: (val: string) => void;
  searchCnd: string;
  setSearchCnd: (val: string) => void;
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
  /** 즉시 적용 토글·세그먼트 영역(폼 상단 슬림 줄). */
  leading?: React.ReactNode;
  /** 아직 '조회'/Enter 로 적용되지 않은 검색어·조건·기간 변경 여부. */
  hasPendingDraft?: boolean;
  /** 복구 액션 뒤 검색 입력창 초점 이동용 ref. */
  searchInputRef?: React.RefObject<HTMLInputElement | null>;
}

export const BoardListFilters = ({
  searchWrd,
  setSearchWrd,
  searchCnd,
  setSearchCnd,
  startDate,
  setStartDate,
  endDate,
  setEndDate,
  onSearch,
  onReset,
  showPeriod = true,
  leading,
  hasPendingDraft = false,
  searchInputRef,
}: BoardListFiltersProps) => {
  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (
      event.key === 'Escape'
      && !event.defaultPrevented
      && !event.nativeEvent.isComposing
      && event.nativeEvent.keyCode !== 229
    ) {
      event.preventDefault();
      onReset();
    }
  };

  return (
    <div className="mb-3 rounded-md border border-border bg-card px-query-x py-query-y">
      <form onSubmit={onSearch} className="flex flex-col gap-2">
        {leading ? (
          <div className="flex flex-wrap items-center gap-2 border-b border-border/60 pb-2">
            {leading}
          </div>
        ) : null}
        <div className="flex flex-col gap-2 md:flex-row md:flex-wrap">
        <div className="flex min-w-0 flex-col items-center gap-2 md:flex-[1_1_21rem] md:flex-row">
          <Select value={searchCnd} onValueChange={setSearchCnd}>
              <SelectTrigger className="w-full md:w-28 !h-[var(--filter-control-h)] rounded-md border border-input bg-background font-medium flex items-center leading-none" aria-label="검색 조건 선택">
                <SelectValue placeholder="검색 조건">{SEARCH_CND_LABELS[searchCnd]}</SelectValue>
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
          <div className="relative w-full min-w-0 md:flex-1 group !h-[var(--filter-control-h)]">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground z-10 group-focus-within:text-primary transition-colors" aria-hidden="true" />
            <Input
              ref={searchInputRef}
              id="board-search-input"
              data-testid="board-search-input"
              type="text"
              className="pl-10 pr-10 !h-[var(--filter-control-h)] text-sm border border-input bg-background rounded-md focus-visible:ring-primary/20 transition-all leading-none flex items-center"
              placeholder="어떤 정보를 찾으시나요?"
              value={searchWrd}
              onChange={(e) => setSearchWrd(e.target.value)}
              onKeyDown={handleKeyDown}
              aria-label="검색어 입력"
            />
            {/* [2026-10-01] '⌘K' 배지를 걷었다 — 그 단축키는 이 검색칸이 아니라 전역 명령 센터를 연다. */}
            {searchWrd && (
              <button
                type="button"
                onClick={() => setSearchWrd("")}
                className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-muted-foreground hover:text-foreground transition-colors"
                aria-label="검색어 초기화"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        <div className="flex min-w-0 flex-col items-center gap-2 md:flex-row">
          {showPeriod && (
            <Popover>
                <PopoverTrigger asChild>
                  <Button
                    variant="outline"
                    className={cn(
                      "!h-[var(--filter-control-h)] px-3 justify-start text-left font-medium rounded-md border border-border bg-background w-full md:w-60 flex items-center leading-none",
                      !startDate && "text-muted-foreground"
                    )}
                    aria-label="기간 선택"
                  >
                    <CalendarIcon className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
                    <span className="text-sm truncate">
                      {startDate ? (
                        endDate ? (
                          `${formatYmdDash(startDate)} - ${formatYmdDash(endDate)}`
                        ) : (
                          formatYmdDash(startDate)
                        )
                      ) : (
                        "기간 선택"
                      )}
                    </span>
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0 rounded-lg overflow-hidden border border-border shadow-lg" align="start">
                  <div className="p-3 bg-card border-b flex items-center justify-between">
                    <span className="font-semibold text-foreground text-sm">기간 설정</span>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => { setStartDate(undefined); setEndDate(undefined); }}
                      className="!h-[var(--control-h-sm)] px-2 text-xs font-medium text-muted-foreground hover:text-destructive-emphasis"
                      aria-label="기간 초기화"
                    >
                      <X size={12} className="mr-1" aria-hidden="true" /> 초기화
                    </Button>
                  </div>
                  {/*
                    [2026-10-26 ADR-0043 UX-15] 두 달력에 무엇을 고르는지 제목을 단다 — 종전에는 같은 모양의 달력 둘이 이름 없이 나란히
                    있어 어느 쪽이 시작일인지 알 수 없었다. 처음 초점은 시작일 달력 하나에만 둔다(둘 다 autoFocus 면 뒤의 것이 가져간다).
                  */}
                  <div className="flex flex-col md:flex-row divide-y md:divide-y-0 md:divide-x">
                    <div role="group" aria-labelledby="board-period-start-label">
                      <p id="board-period-start-label" className="px-3 pt-3 text-xs font-semibold text-foreground">시작일</p>
                      <Calendar
                        mode="single"
                        selected={startDate}
                        onSelect={setStartDate}
                        autoFocus
                        className="p-3"
                      />
                    </div>
                    <div role="group" aria-labelledby="board-period-end-label">
                      <p id="board-period-end-label" className="px-3 pt-3 text-xs font-semibold text-foreground">종료일</p>
                      <Calendar
                        mode="single"
                        selected={endDate}
                        onSelect={setEndDate}
                        className="p-3"
                      />
                    </div>
                  </div>
                </PopoverContent>
            </Popover>
          )}

          <div className="flex gap-2 w-full md:w-auto">
             {/* 색·호버는 다른 화면의 조회 막대(KeywordFilter)와 같은 버튼 변형이 정한다 — 높이만 이 막대의 입력 칸에 맞춘다. */}
             <Button type="button" variant="outline" size="lg" onClick={onReset} className="!h-[var(--filter-control-h)] px-4" aria-label="필터 초기화">
               초기화
             </Button>
             <Button type="submit" size="lg" className="relative flex-1 md:flex-none !h-[var(--filter-control-h)] px-4">
               <Search className="w-4 h-4 shrink-0" aria-hidden="true" /> 조회
               {hasPendingDraft ? (
                 <span aria-hidden="true" className="ml-0.5 size-1.5 rounded-full bg-primary-foreground" />
               ) : null}
             </Button>
          </div>
        </div>
        </div>
        <p
          role="status"
          className={hasPendingDraft ? 'flex items-center gap-1.5 text-xs text-muted-foreground' : 'sr-only'}
        >
          {hasPendingDraft ? (
            <>
              <AlertCircle className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
              변경된 조회 조건이 아직 적용되지 않았습니다. ‘조회’ 또는 Enter로 적용하세요.
            </>
          ) : null}
        </p>
      </form>
    </div>
  );
};
