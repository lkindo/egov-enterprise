'use client';

import type { ComponentProps } from 'react';
import { Input } from '@/components/ui/input';
import { toDateInputValue } from '@/lib/format-date';
import { useTodayStorageYmd } from '@/lib/hooks/use-today-ymd';
import { AUTHORIZATION_REASON_MAX } from '@/lib/auth/authorization-management-contract';
import { cn } from '@/lib/utils';

type FieldProps = Omit<ComponentProps<typeof Input>, 'type' | 'value' | 'onChange' | 'className'> & {
  value: string;
  onValueChange: (value: string) => void;
  className?: string;
};

/** 권한을 바꾸는 사유 칸. 변경 이력에 그대로 남는다. 앞서 쓴 글을 채워 두지 않는다 — 그대로 넘기면 뜻 없는 기록이 된다. */
export function AuthorizationReasonField({ value, onValueChange, className, ...input }: FieldProps) {
  return (
    <label className={cn('flex min-w-0 items-center gap-2 text-sm', className)}>
      <span className="shrink-0">바꾸는 사유</span>
      <Input {...input} value={value} required autoComplete="off" maxLength={AUTHORIZATION_REASON_MAX} placeholder="변경 이력에 남습니다"
        onChange={(event) => onValueChange(event.target.value)} />
    </label>
  );
}

/** 배정의 종료일 칸. 이 날까지 쓸 수 있고 비우면 끝나는 날이 없다. */
export function AuthorizationEndDateField({ value, onValueChange, className, ...input }: FieldProps) {
  const today = useTodayStorageYmd();
  return (
    <label className={cn('flex items-center gap-2 text-sm', className)}>
      <span className="shrink-0">종료일</span>
      {/* 상한이 없으면 브라우저가 연도를 여섯 자리까지 받는다. */}
      <Input {...input} type="date" value={value} min={toDateInputValue(today) || undefined} max="9999-12-31" className="w-40"
        onChange={(event) => onValueChange(event.target.value)} />
    </label>
  );
}
