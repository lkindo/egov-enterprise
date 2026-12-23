'use client';

import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { useToast } from '@/app/components/ui/toast';
import { useAuth } from '@/contexts/AuthContext';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { canPermission } from '@/lib/auth/permissions';
import { isConflictError } from '@/lib/query/list-query-defaults';
import { failureMessage } from '@/lib/safe-error-log';
import { deleteDeptSchedule, updateDeptSchedule } from '@/services/business/schedule/deptScheduleService';
import type { DeptSchedule } from '@/types/business/schedule';
import { ScheduleCreateForm, type ScheduleFormValues } from './ScheduleCreateForm';
import { scheduleDetailQuery } from './ScheduleDetail';

interface ScheduleEditorOptions {
  /** 부서 일정 화면이면 부서 공유 일정만 고친다. */
  departmentOnly?: boolean;
  /** 저장·삭제했거나 화면에 있는 내용이 낡았을 때 다시 읽는다. */
  onChanged: () => Promise<unknown>;
  /** 지운 뒤에 할 일. 없으면 onChanged 를 부른다. */
  onDeleted?: () => Promise<unknown>;
}

/**
 * 달력·부서 일정·상세 화면이 함께 쓰는 수정 창 열기와 삭제.
 *
 * 수정 창은 목록 행이 아니라 다시 읽은 상세로 연다. 참석자는 상세에만 있고, 부서로 고정된 창이 그 사이 개인으로 바뀐 일정을 다시
 * 부서에 공개하지 않게 공유 범위도 그때 확인한다.
 */
export function useScheduleEditor({ departmentOnly = false, onChanged, onDeleted = onChanged }: ScheduleEditorOptions) {
  const { toast } = useToast();
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const canUpdate = canPermission(user, 'SCHEDULE_UPDATE');
  const canDelete = canPermission(user, 'SCHEDULE_DELETE');
  const [editing, setEditing] = useState<DeptSchedule | null>(null);
  const [pendingAction, setPendingAction] = useState<{ type: 'open' | 'delete'; id: number } | null>(null);
  const pendingRef = useRef(false);

  // 보는 사람이나 권한이 바뀌면 조회해서 연 수정 창을 닫는다.
  const viewer = `${user?.id ?? ''}:${user?.authorizationVersion ?? ''}:${canPermission(user, 'SCHEDULE_READ')}`;
  const [previousViewer, setPreviousViewer] = useState(viewer);
  if (previousViewer !== viewer) {
    setPreviousViewer(viewer);
    setEditing(null);
  }
  // 상세를 읽는 사이 보는 사람이 바뀌었거나 화면을 떠났으면 창을 열지 않는다.
  const viewerRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    viewerRef.current = viewer;
    return () => { viewerRef.current = null; };
  }, [viewer]);

  const closeEdit = useCallback(() => setEditing(null), []);

  const openEdit = async (item: DeptSchedule) => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPendingAction({ type: 'open', id: item.schdlSn });
    const openedBy = viewerRef.current;
    const stillHere = () => openedBy !== null && viewerRef.current === openedBy;
    try {
      const { schedule, refusal } = await queryClient.fetchQuery(scheduleDetailQuery(item.schdlSn));
      if (!stillHere()) return;
      const scopeChanged = departmentOnly && schedule?.schdlSeCd !== '1';
      if (!schedule || scopeChanged || !schedule.editable) {
        toast(refusal ?? (scopeChanged
          ? '부서 공유가 아닌 일정으로 바뀌어 여기에서 고칠 수 없습니다. 목록을 새로 불러왔습니다.'
          : '이 일정을 고칠 권한이 없습니다. 목록을 새로 불러왔습니다.'), 'error');
        await onChanged();
        return;
      }
      setEditing(schedule);
    } catch (error) {
      if (!stillHere()) return;
      toast(failureMessage(error, '일정을 불러오지 못해 수정 창을 열지 않았습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
    } finally {
      pendingRef.current = false;
      setPendingAction(null);
    }
  };

  const handleRemove = async (item: DeptSchedule) => {
    if (!item.schdlSn || pendingRef.current) return;
    pendingRef.current = true;
    setPendingAction({ type: 'delete', id: item.schdlSn });
    try {
      if (typeof item.version !== 'number') {
        toast('일정 버전 정보를 확인할 수 없습니다. 목록을 새로고침한 뒤 다시 시도해 주세요.', 'error');
        await onChanged();
        return;
      }
      const ok = await confirm({
        title: '일정 삭제',
        message: `'${item.schdlNm || '제목 없음'}' 일정을 삭제합니다. 삭제한 일정은 복구할 수 없으며, 함께 보던 부서원과 참석자의 달력에서도 사라집니다.`,
        variant: 'destructive',
        confirmText: '삭제',
      });
      if (!ok) return;
      await deleteDeptSchedule(item.schdlSn, item.version);
      toast('일정이 삭제되었습니다.', 'success');
      await onDeleted();
    } catch (error) {
      if (isConflictError(error)) await onChanged();
      toast(failureMessage(error, '일정 삭제 중 오류가 발생했습니다.'), 'error');
    } finally {
      pendingRef.current = false;
      setPendingAction(null);
    }
  };

  return {
    editing,
    pendingAction,
    departmentOnly,
    onChanged,
    closeEdit,
    openEdit,
    handleRemove,
    // 어느 일정에 쓸 수 있는지는 서버가 준 값이 정하고, 권한이 회수되면 다시 읽기 전에도 단추를 거둔다.
    canEdit: (schedule: DeptSchedule) => canUpdate && schedule.editable === true,
    canRemove: (schedule: DeptSchedule) => canDelete && schedule.deletable === true,
  };
}

const CLEAN = { dirty: false, pending: false };

interface ScheduleEditDialogProps {
  editor: Pick<ReturnType<typeof useScheduleEditor>, 'editing' | 'departmentOnly' | 'onChanged' | 'closeEdit'>;
  canShareCompanyWide?: boolean;
}

/** 일정 수정 창. {@link useScheduleEditor} 가 다시 읽은 상세로 연다. */
export function ScheduleEditDialog({ editor, canShareCompanyWide }: ScheduleEditDialogProps) {
  const { editing, departmentOnly, onChanged, closeEdit } = editor;
  const { toast } = useToast();
  const pendingRef = useRef(false);
  const [pending, setPending] = useState(false);
  // 첨부를 올리는 동안은 아직 저장을 부르지 않았어도 폼이 pending 을 알린다. 그때 닫으면 올린 뒤의 저장이 뒤에서 나간다.
  const [editState, setEditState] = useState(CLEAN);
  const close = useCallback(() => {
    setEditState(CLEAN);
    closeEdit();
  }, [closeEdit]);
  const requestClose = useDirtyCloseGuard(editState.dirty, close);

  const handleUpdateSchedule = async (values: ScheduleFormValues) => {
    if (pendingRef.current || !editing) return;
    pendingRef.current = true;
    setPending(true);
    try {
      // 창을 열 때 읽은 버전을 보낸다 — 그 사이 다른 사람이 고쳤으면 서버가 409 로 거부해 덮어쓰지 않는다.
      await updateDeptSchedule(editing.schdlSn, { ...values, version: editing.version } as Parameters<typeof updateDeptSchedule>[1]);
      toast('일정이 수정되었습니다.', 'success');
      close();
      await onChanged();
    } catch (error) {
      // 안내는 ScheduleCreateForm 이 서버 사유로 한다. 화면만 새로 읽어 다음 수정이 최신 내용으로 열리게 한다.
      if (isConflictError(error)) void onChanged();
      throw error;
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };

  return (
    <StandardModal isOpen={editing !== null} onClose={requestClose} closeDisabled={pending || editState.pending} title="일정 수정" maxWidth="lg">
      <ScheduleCreateForm
        key={editing?.schdlSn}
        mode="edit"
        initialData={editing ?? undefined}
        departmentOnly={departmentOnly}
        canShareCompanyWide={canShareCompanyWide}
        defaultYmd={editing?.schdlBgngYmd ?? ''}
        onSubmit={handleUpdateSchedule}
        onCancel={requestClose}
        onEditStateChange={setEditState}
        isPending={pending}
      />
    </StandardModal>
  );
}
