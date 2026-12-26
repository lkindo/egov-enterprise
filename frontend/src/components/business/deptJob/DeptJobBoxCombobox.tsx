'use client';

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, ChevronDown, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { deptJobKeys } from '@/queries/dept-job-keys';
import { deptJobUserService } from '@/services/business/user/deptJob/DeptJobUserService';
import type { DeptJobBxVO } from '@/types/business/deptJob';
import { cn } from '@/lib/utils';
import { UNASSIGNED_BOX_SN } from './dept-job-list-state';

const BOX_PAGE_SIZE = 100;

export interface DeptJobBoxComboboxProps {
  /** 0=전체 업무함, -1=업무함 미지정, 양수=특정 업무함 번호 */
  value: number;
  /** 선택된 업무함의 표시 캐시(목록에서 태그 클릭·저장값 검증으로 채워질 수 있음) */
  selectedLabel?: string;
  /** 현재 선택(또는 초안) 부서 ID. 비어 있으면 부서 제한 없음(서버 인가 기준). */
  deptId?: string;
  /** 전체 수정 권한자(DEPT_JOB_UPDATE_ALL) 여부 — 표시 라벨에 부서명을 함께 표기할지 결정한다. */
  isDeptJobAdmin: boolean;
  /** DEPT_BOX_READ 권한 보유 여부. 없으면 검색 없이 전체/미지정만 선택한다. */
  canReadBoxes: boolean;
  /** 라벨 연결용 trigger id */
  id?: string;
  onChange: (boxSn: number, meta?: DeptJobBxVO | null) => void;
}

export function DeptJobBoxCombobox({
  value,
  selectedLabel,
  deptId = '',
  isDeptJobAdmin,
  canReadBoxes,
  id,
  onChange,
}: DeptJobBoxComboboxProps) {
  const [open, setOpen] = useState(false);
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) {
      setSearchInput('');
      setDebouncedSearch('');
      setPage(1);
    }
  };

  useEffect(() => {
    const trimmed = searchInput.trim();
    const timer = setTimeout(() => {
      setDebouncedSearch((prev) => {
        if (prev === trimmed) return prev;
        setPage(1);
        return trimmed;
      });
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const { data, isFetching, isError, refetch } = useQuery({
    queryKey: deptJobKeys.boxesAssignable(debouncedSearch, page, deptId),
    queryFn: ({ signal }) =>
      deptJobUserService.getDeptJobBoxes(
        {
          page,
          size: BOX_PAGE_SIZE,
          assignableOnly: true,
          ...(deptId ? { deptId } : {}),
          ...(debouncedSearch ? { searchWrd: debouncedSearch } : {}),
        },
        { signal, suppressErrorToast: true },
      ),
    enabled: open && canReadBoxes,
    staleTime: 30_000,
    placeholderData: () => undefined,
    throwOnError: false,
  });

  const boxes = (data?.list ?? []).filter(
    (box): box is DeptJobBxVO => typeof box.deptTaskBoxSn === 'number',
  );
  const totalPages = Math.max(1, data?.totalPage ?? 1);

  const matched = value > 0 ? boxes.find((box) => box.deptTaskBoxSn === value) : undefined;
  const triggerText = value === 0
    ? '전체 업무함'
    : value === UNASSIGNED_BOX_SN
      ? '업무함 미지정'
      : matched?.deptTaskBoxNm || selectedLabel || `업무함 (#${value})`;

  const formatLabel = (box: DeptJobBxVO) =>
    isDeptJobAdmin && !deptId && (box.deptNm || box.deptId)
      ? `${box.deptTaskBoxNm ?? box.deptTaskBoxSn} (${box.deptNm || box.deptId})`
      : String(box.deptTaskBoxNm ?? box.deptTaskBoxSn);

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          id={id}
          type="button"
          aria-haspopup="listbox"
          aria-expanded={open}
          data-testid="dept-job-box-combobox"
          className={cn(
            'inline-flex h-[var(--control-h)] min-w-[11rem] max-w-[16rem] items-center justify-between gap-2 rounded-md border border-input bg-background px-3 text-[length:var(--font-size-body)] font-medium text-foreground shadow-xs transition-colors',
            'hover:bg-muted focus-visible:outline-hidden focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]',
          )}
        >
          <span className="truncate">{triggerText}</span>
          <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" aria-label="업무함 선택" className="w-72 p-2" onKeyDown={(event) => event.stopPropagation()}>
        <div className="space-y-2">
          {canReadBoxes && (
            <div className="relative flex items-center">
              <Input
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') event.preventDefault();
                }}
                placeholder="업무함 이름 검색"
                aria-label="업무함 이름 검색"
                autoComplete="off"
                className="h-[var(--control-h-sm)] pr-8 text-xs"
              />
              {searchInput && (
                <button
                  type="button"
                  aria-label="업무함 검색어 지우기"
                  onClick={() => setSearchInput('')}
                  className="absolute right-1.5 inline-flex size-6 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <X className="size-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          )}

          <ul role="listbox" aria-label="업무함 목록" className="max-h-56 space-y-0.5 overflow-y-auto">
            <li role="none">
              <button
                type="button"
                role="option"
                aria-selected={value === 0}
                onClick={() => { onChange(0, null); handleOpenChange(false); }}
                className={cn(
                  'flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-muted hover:text-foreground',
                  value === 0 ? 'bg-primary/10 font-bold text-foreground' : 'font-medium text-foreground',
                )}
              >
                <span>전체 업무함</span>
                {value === 0 && <Check className="size-3.5 shrink-0 text-primary" aria-hidden="true" />}
              </button>
            </li>
            <li role="none">
              <button
                type="button"
                role="option"
                aria-selected={value === UNASSIGNED_BOX_SN}
                onClick={() => { onChange(UNASSIGNED_BOX_SN, null); handleOpenChange(false); }}
                className={cn(
                  'flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-muted hover:text-foreground',
                  value === UNASSIGNED_BOX_SN ? 'bg-primary/10 font-bold text-foreground' : 'font-medium text-foreground',
                )}
              >
                <span>업무함 미지정</span>
                {value === UNASSIGNED_BOX_SN && <Check className="size-3.5 shrink-0 text-primary" aria-hidden="true" />}
              </button>
            </li>

            {canReadBoxes && !isError && boxes.map((box) => {
              const selected = value === box.deptTaskBoxSn;
              return (
                <li key={box.deptTaskBoxSn} role="none">
                  <button
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onClick={() => { onChange(box.deptTaskBoxSn, box); handleOpenChange(false); }}
                    className={cn(
                      'flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-muted hover:text-foreground',
                      selected ? 'bg-primary/10 font-bold text-foreground' : 'font-medium text-foreground',
                    )}
                  >
                    <span className="truncate">{formatLabel(box)}</span>
                    {selected && <Check className="size-3.5 shrink-0 text-primary" aria-hidden="true" />}
                  </button>
                </li>
              );
            })}
          </ul>

          {canReadBoxes && isFetching && boxes.length === 0 && (
            <p role="status" className="px-2.5 py-2 text-xs text-muted-foreground">불러오는 중…</p>
          )}

          {canReadBoxes && isError && (
            <div role="alert" className="flex items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-2 text-xs text-foreground">
              <span>업무함 목록을 불러오지 못했습니다.</span>
              <Button type="button" variant="outline" size="sm" className="h-[var(--control-h-sm)] px-2 text-xs" onClick={() => void refetch()}>
                다시 시도
              </Button>
            </div>
          )}

          {canReadBoxes && !isFetching && !isError && boxes.length === 0 && (
            <p role="status" className="px-2.5 py-2 text-xs text-muted-foreground">일치하는 업무함이 없습니다.</p>
          )}

          {canReadBoxes && totalPages > 1 && (
            <div className="flex items-center justify-between border-t border-border pt-2 text-xs text-muted-foreground">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-[var(--control-h-sm)] px-2 text-xs"
                disabled={isFetching || page <= 1}
                onClick={() => setPage((prev) => Math.max(1, prev - 1))}
              >
                이전
              </Button>
              <span className="tabular-nums">{page} / {totalPages}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-[var(--control-h-sm)] px-2 text-xs"
                disabled={isFetching || page >= totalPages}
                onClick={() => setPage((prev) => Math.min(totalPages, prev + 1))}
              >
                다음
              </Button>
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
