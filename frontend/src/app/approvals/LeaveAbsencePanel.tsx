'use client';

import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { useToast } from '@/app/components/ui/toast';
import { Button } from '@/components/ui/button';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import { approvalKeys, approvalMutationOptions } from '@/queries/approval-query-options';

/** 승인된 휴가의 부재 표시를 신청자가 거둔다. 서버가 거둘 수 있다고 한 문서에만 그린다. */
export function LeaveAbsencePanel({ ifmlAtrzSn, disabled }: { ifmlAtrzSn: number; disabled: boolean }) {
  const confirm = useConfirm();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const endLeaveAbsence = useMutation(approvalMutationOptions.endAbsence());
  const pendingRef = useRef(false);
  const [pending, setPending] = useState(false);

  const handleEnd = async () => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    try {
      const ok = await confirm({
        title: '부재 표시 거두기',
        message: '이 문서로 표시된 부재를 거둡니다. 되돌릴 수 없습니다. 승인된 결재 문서와 관리자가 따로 적은 부재, 대리결재 지정은 바뀌지 않습니다.',
        confirmText: '거두기',
        cancelText: '닫기',
        variant: 'destructive',
      });
      if (!ok) return;
      setPending(true);
      await endLeaveAbsence.mutateAsync(ifmlAtrzSn);
      toast('부재 표시를 거두었습니다.', 'success');
    } catch (error: unknown) {
      toast(extractErrorMessage(error, '부재 표시를 거두지 못했습니다.'), 'error');
    } finally {
      pendingRef.current = false;
      setPending(false);
      // 관리자가 먼저 끝냈을 때도 단추를 지금 상태로 맞춘다.
      void queryClient.invalidateQueries({ queryKey: approvalKeys.detail(ifmlAtrzSn) });
    }
  };

  return (
    <section aria-label="부재 표시" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border p-4">
      <p className="min-w-0 text-sm text-foreground">승인된 휴가 기간에 부재 중으로 표시됩니다. 휴가를 미뤘거나 나와서 일하면 거두어 주세요.</p>
      <Button type="button" variant="outline" size="sm" disabled={disabled || pending} aria-busy={pending || undefined} onClick={() => { void handleEnd(); }}>
        {pending ? '거두는 중…' : '부재 표시 거두기'}
      </Button>
    </section>
  );
}
