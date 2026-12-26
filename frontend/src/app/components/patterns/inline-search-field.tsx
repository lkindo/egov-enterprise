'use client';

import type { ReactNode } from 'react';
import { Info, Search, X } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

const iconButton = 'inline-flex h-full w-8 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring';

export function ClearSearchButton({ onClear }: { onClear: () => void }) {
  return (
    <button type="button" aria-label="검색어 지우기" onClick={onClear} className={iconButton}>
      <X className="size-3.5" aria-hidden="true" />
    </button>
  );
}

/** 검색어 한 칸을 감싼다. 제출·즉시 검색·입력 제한은 각 화면의 Input이 소유한다. */
export function InlineSearchField({
  inputId, label, hint, onClear, className, children,
}: {
  inputId: string;
  label: string;
  hint?: string;
  onClear?: () => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn(
      'relative flex items-center [&>input]:pl-9',
      onClear ? '[&>input]:pr-[4.5rem]' : '[&>input]:pr-10',
      className,
    )}>
      <label htmlFor={inputId} className="sr-only">{label}</label>
      <Search aria-hidden="true" className="pointer-events-none absolute left-3 size-4 text-muted-foreground" />
      {children}
      {hint && <span id={`${inputId}-hint`} className="sr-only">{hint}</span>}
      <div className="absolute inset-y-0.5 right-1 flex items-center">
        {onClear && <ClearSearchButton onClear={onClear} />}
        <Popover>
          <PopoverTrigger asChild>
            <button type="button" aria-label="검색 범위 안내" className={iconButton}>
              <Info aria-hidden="true" className="size-4" />
            </button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            collisionPadding={8}
            aria-label="검색 범위"
            className="w-fit max-w-[min(18rem,calc(100vw-1rem))] space-y-1 break-keep p-3 text-sm"
          >
            <p className="font-semibold">검색 범위</p>
            <p>{hint ?? label}</p>
          </PopoverContent>
        </Popover>
      </div>
    </div>
  );
}
