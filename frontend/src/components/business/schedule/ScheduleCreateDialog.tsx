'use client';

import { useCallback, useRef, useState } from 'react';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { useToast } from '@/app/components/ui/toast';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { createDeptSchedule } from '@/services/business/schedule/deptScheduleService';
import { ScheduleCreateForm, type ScheduleFormValues } from './ScheduleCreateForm';

const CLEAN = { dirty: false, pending: false };

interface ScheduleCreateDialogProps {
  /** 창을 열 때의 시작일(yyyyMMdd). null 이면 닫혀 있다. */
  defaultYmd: string | null;
  onClose: () => void;
  /** 저장한 뒤 화면을 다시 읽는다. */
  onCreated: () => Promise<unknown>;
  departmentOnly?: boolean;
  canShareCompanyWide?: boolean;
}

/** 일정 등록 창. 달력과 부서 일정 화면이 함께 쓴다. */
export function ScheduleCreateDialog({ defaultYmd, onClose, onCreated, departmentOnly, canShareCompanyWide }: ScheduleCreateDialogProps) {
  const { toast } = useToast();
  const pendingRef = useRef(false);
  const [pending, setPending] = useState(false);
  // 첨부를 올리는 동안은 아직 저장을 부르지 않았어도 폼이 pending 을 알린다. 그때 닫으면 올린 뒤의 저장이 뒤에서 나간다.
  const [editState, setEditState] = useState(CLEAN);
  const close = useCallback(() => {
    setEditState(CLEAN);
    onClose();
  }, [onClose]);
  const requestClose = useDirtyCloseGuard(editState.dirty, close);

  // 저장 오류는 ScheduleCreateForm 이 필드에 잇거나 서버 사유로 알린다.
  const handleCreateSchedule = async (values: ScheduleFormValues) => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    try {
      await createDeptSchedule(values as Parameters<typeof createDeptSchedule>[0]);
      toast('일정이 등록되었습니다.', 'success');
      close();
      await onCreated();
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };

  return (
    <StandardModal isOpen={defaultYmd !== null} onClose={requestClose} closeDisabled={pending || editState.pending} title="일정 등록" maxWidth="lg">
      <ScheduleCreateForm
        defaultYmd={defaultYmd ?? ''}
        departmentOnly={departmentOnly}
        canShareCompanyWide={canShareCompanyWide}
        onSubmit={handleCreateSchedule}
        onCancel={requestClose}
        onEditStateChange={setEditState}
        isPending={pending}
      />
    </StandardModal>
  );
}
