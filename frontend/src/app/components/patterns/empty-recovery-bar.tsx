'use client';

import type React from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface EmptyRecoveryAction {
  readonly id: string;
  readonly label: string;
  readonly onClick: () => void;
}

export interface EmptyRecoveryBarProps {
  /** 원인별 조건 완화 액션(예: 전체 범위에서 찾기, 본문으로 찾기). */
  actions?: readonly EmptyRecoveryAction[];
  /** 전체 조건 초기화 콜백. 지정 시 기본 문구 `조건 모두 지우기` 버튼을 끝에 둔다. */
  onResetAll?: () => void;
  /** 초기화 버튼 문구. 조회 바의 `초기화` 와 strict 선택자 충돌을 피하려고 기본값을 분리한다. */
  resetLabel?: string;
  /** 복구 실행으로 이 막대가 언마운트될 때 포커스를 옮길 대상(예: 검색 입력창). */
  focusTargetRef?: React.RefObject<HTMLElement | null>;
  /** 그룹 접근성 이름. */
  ariaLabel?: string;
  className?: string;
}

/**
 * G15 — 0건 결과 아래에 노출하는 원클릭 조건 완화·복구 막대.
 *
 * opt-in 컴포넌트다. 기본 버튼 문구 `조건 모두 지우기` 는 로그 화면 E2E 가 정확히 찾는
 * 조회 바 `초기화` 버튼과 이름이 겹치지 않도록 의도적으로 다르게 둔다.
 */
export function EmptyRecoveryBar({
  actions = [],
  onResetAll,
  resetLabel = '조건 모두 지우기',
  focusTargetRef,
  ariaLabel = '조회 조건 넓히기',
  className,
}: EmptyRecoveryBarProps) {
  if (actions.length === 0 && !onResetAll) return null;

  const runWithFocusRestore = (callback: () => void) => {
    callback();
    if (focusTargetRef) {
      requestAnimationFrame(() => {
        const target = focusTargetRef.current;
        const summary = target?.closest('details:not([open])')?.querySelector<HTMLElement>('summary');
        (summary ?? target)?.focus();
      });
    }
  };

  return (
    <div
      role="group"
      aria-label={ariaLabel}
      data-testid="empty-recovery-bar"
      className={cn(
        'flex flex-wrap items-center justify-center gap-2 rounded-md border border-dashed border-border bg-muted/30 px-4 py-3',
        className,
      )}
    >
      {actions.map((action) => (
        <Button
          key={action.id}
          type="button"
          variant="outline"
          size="sm"
          onClick={() => runWithFocusRestore(action.onClick)}
        >
          {action.label}
        </Button>
      ))}
      {onResetAll && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => runWithFocusRestore(onResetAll)}
        >
          {resetLabel}
        </Button>
      )}
    </div>
  );
}
