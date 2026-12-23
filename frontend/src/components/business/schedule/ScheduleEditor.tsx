'use client';

import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { Button } from '@/components/ui/button';
import { useToast } from '@/app/components/ui/toast';
import { useAuth } from '@/contexts/AuthContext';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { canPermission } from '@/lib/auth/permissions';
import { isConflictError } from '@/lib/query/list-query-defaults';
import { toDisplayTime } from '@/lib/format-date';
import { failureMessage } from '@/lib/safe-error-log';
import { deleteDeptSchedule, deleteFollowingDeptSchedules, updateDeptSchedule, updateFollowingDeptSchedules } from '@/services/business/schedule/deptScheduleService';
import type { DeptSchedule } from '@/types/business/schedule';
import { ScheduleCreateForm, type ScheduleFormValues } from './ScheduleCreateForm';
import { scheduleDetailQuery } from './ScheduleDetail';
import { displayDate, summarizeDates } from './schedule-repeat';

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
  const [removing, setRemoving] = useState<DeptSchedule | null>(null);
  const [pendingAction, setPendingAction] = useState<{ type: 'open' | 'delete'; id: number } | null>(null);
  const pendingRef = useRef(false);

  // 보는 사람이나 권한이 바뀌면 조회해서 연 수정 창을 닫는다.
  const viewer = `${user?.id ?? ''}:${user?.authorizationVersion ?? ''}:${canPermission(user, 'SCHEDULE_READ')}`;
  const [previousViewer, setPreviousViewer] = useState(viewer);
  if (previousViewer !== viewer) {
    setPreviousViewer(viewer);
    setEditing(null);
    setRemoving(null);
  }
  // 상세를 읽는 사이 보는 사람이 바뀌었거나 화면을 떠났으면 창을 열지 않는다.
  const viewerRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    viewerRef.current = viewer;
    return () => { viewerRef.current = null; };
  }, [viewer]);

  const closeEdit = useCallback(() => setEditing(null), []);
  const closeRemove = useCallback(() => setRemoving(null), []);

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
      if (item.repeated) {
        // 이후 회차도 함께 지울지 고르게 한다. 목록 행에는 이후 회차가 없어 상세를 읽는다.
        const openedBy = viewerRef.current;
        const { schedule, refusal } = await queryClient.fetchQuery(scheduleDetailQuery(item.schdlSn));
        if (openedBy === null || viewerRef.current !== openedBy) return;
        if (!schedule) {
          toast(refusal ?? '일정을 불러오지 못했습니다. 잠시 뒤 다시 시도해 주세요.', 'error');
          await onChanged();
          return;
        }
        if (schedule.version !== item.version) {
          // 목록에서 본 날짜와 다를 수 있다. 지금 값으로 창을 열면 보지 않은 일정을 지우게 된다.
          toast('그 사이 일정이 바뀌었습니다. 바뀐 내용을 확인한 뒤 다시 삭제해 주세요.', 'error');
          await onChanged();
          return;
        }
        if (schedule.following?.length) {
          setRemoving(schedule);
          return;
        }
      }
      if (typeof item.version !== 'number') {
        toast('일정 버전 정보를 확인할 수 없습니다. 목록을 새로고침한 뒤 다시 시도해 주세요.', 'error');
        await onChanged();
        return;
      }
      const ok = await confirm({
        title: '일정 삭제',
        // 반복의 다른 회차와 헷갈리지 않게 언제인지 함께 적는다.
        message: `'${item.schdlNm || '제목 없음'}' ${item.repeated ? `${whenOf(item)} ` : ''}일정을 삭제합니다. 삭제한 일정은 복구할 수 없으며, 함께 보던 부서원과 참석자의 달력에서도 사라집니다.`,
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
    removing,
    closeRemove,
    onDeleted,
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

interface TogetherChoiceProps {
  legend: string;
  together: boolean;
  onChange: (together: boolean) => void;
  disabled: boolean;
  label: string;
  hint: string;
}

/** 이 일정만 바꿀지 이후 회차도 함께 바꿀지 고른다. */
function TogetherChoice({ legend, together, onChange, disabled, label, hint }: TogetherChoiceProps) {
  const name = useId();
  const hintId = `${name}-hint`;
  return (
    <fieldset disabled={disabled} className="space-y-2 rounded-lg border border-border bg-muted/40 px-4 py-3 text-left">
      <legend className="px-1 text-xs font-bold tracking-tight text-foreground">{legend}</legend>
      {[{ value: false, text: '이 일정만', help: '' }, { value: true, text: label, help: hint }].map((option) => (
        <label key={String(option.value)} className="flex cursor-pointer items-start gap-3">
          <input
            type="radio"
            name={name}
            aria-label={option.text}
            aria-describedby={option.help ? hintId : undefined}
            className="mt-0.5 h-4 w-4 accent-primary"
            checked={together === option.value}
            onChange={() => onChange(option.value)}
          />
          <span className="text-xs">
            <span className="block font-bold tracking-tight text-foreground">{option.text}</span>
            {option.help && <span id={hintId} className="block text-muted-foreground">{option.help}</span>}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

const CLEAN = { dirty: false, pending: false };

interface ScheduleEditDialogProps {
  editor: Pick<ReturnType<typeof useScheduleEditor>, 'editing' | 'departmentOnly' | 'onChanged' | 'closeEdit'>;
  canShareCompanyWide?: boolean;
}

/** 일정 수정 창. {@link useScheduleEditor} 가 다시 읽은 상세로 연다. */
export function ScheduleEditDialog({ editor, canShareCompanyWide }: ScheduleEditDialogProps) {
  const { editing, departmentOnly, onChanged, closeEdit } = editor;
  // 고른 것을 연 일정에 묶는다. 창이 어떻게 닫혔든 다음 일정은 '이 일정만'으로 시작한다.
  const [chosenFor, setChosenFor] = useState<DeptSchedule | null>(null);
  const together = editing !== null && chosenFor === editing;
  // 내용이 다른 회차에 새 내용을 쓰면 따로 적어 둔 것이 사라지고 볼 수 없던 사람에게 열린다. 서버도 같은 내용만 받는다.
  const alike = editing?.following?.filter((row) => row.sameContents) ?? [];
  const different = (editing?.following?.length ?? 0) - alike.length;
  const { toast } = useToast();
  const pendingRef = useRef(false);
  const [pending, setPending] = useState(false);
  // 첨부를 올리는 동안은 아직 저장을 부르지 않았어도 폼이 pending 을 알린다. 그때 닫으면 올린 뒤의 저장이 뒤에서 나간다.
  const [editState, setEditState] = useState(CLEAN);
  const close = () => {
    setEditState(CLEAN);
    closeEdit();
  };
  const requestClose = useDirtyCloseGuard(editState.dirty, close);

  const handleUpdateSchedule = async (values: ScheduleFormValues) => {
    if (pendingRef.current || !editing) return;
    pendingRef.current = true;
    setPending(true);
    try {
      // 창을 열 때 읽은 버전을 보낸다 — 그 사이 다른 사람이 고쳤으면 서버가 409 로 거부해 덮어쓰지 않는다.
      const schedule = { ...values, version: editing.version } as Parameters<typeof updateDeptSchedule>[1];
      if (together && alike.length > 0) {
        await updateFollowingDeptSchedules(editing.schdlSn, schedule, alike);
        toast(`이후 일정 ${alike.length}건까지 함께 수정했습니다.`, 'success');
      } else {
        await updateDeptSchedule(editing.schdlSn, schedule);
        toast('일정이 수정되었습니다.', 'success');
      }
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
      {alike.length > 0 && (
        <TogetherChoice
          legend="수정할 일정"
          together={together}
          onChange={(next) => setChosenFor(next ? editing : null)}
          disabled={pending || editState.pending}
          label={`내용이 같은 이후 일정 ${alike.length}건도 함께`}
          hint={`${summarizeDates(alike.map((row) => row.schdlBgngYmd))}. 시작일을 옮기면 같은 날수만큼 옮깁니다.${different > 0 ? ` 내용이 다른 ${different}건은 바꾸지 않습니다.` : ''}`}
        />
      )}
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

interface ScheduleDeleteDialogProps {
  editor: Pick<ReturnType<typeof useScheduleEditor>, 'removing' | 'onChanged' | 'onDeleted' | 'closeRemove'>;
}

const whenOf = (schedule: Pick<DeptSchedule, 'schdlBgngYmd' | 'schdlBgngHm'> | null) =>
  `${displayDate(schedule?.schdlBgngYmd ?? '')} ${toDisplayTime(schedule?.schdlBgngHm) || '종일'}`;

/** 반복 일정을 지우는 창. 이후 회차도 함께 지울지 고르고, 지울 날짜를 모두 보인다. */
export function ScheduleDeleteDialog({ editor }: ScheduleDeleteDialogProps) {
  const { removing, onChanged, onDeleted, closeRemove } = editor;
  const { toast } = useToast();
  const pendingRef = useRef(false);
  const [pendingAction, setPendingAction] = useState(false);
  const [chosenFor, setChosenFor] = useState<DeptSchedule | null>(null);
  const together = removing !== null && chosenFor === removing;
  const following = removing?.following ?? [];

  const handleDelete = async () => {
    if (pendingRef.current || !removing || typeof removing.version !== 'number') return;
    pendingRef.current = true;
    setPendingAction(true);
    try {
      if (together) await deleteFollowingDeptSchedules(removing.schdlSn, removing.version, following);
      else await deleteDeptSchedule(removing.schdlSn, removing.version);
      toast(together ? `일정 ${following.length + 1}건이 삭제되었습니다.` : '일정이 삭제되었습니다.', 'success');
      closeRemove();
      await onDeleted();
    } catch (error) {
      toast(failureMessage(error, '일정 삭제 중 오류가 발생했습니다.'), 'error');
      // 그 사이 바뀐 회차가 있으면 보여 준 날짜가 낡았다. 창을 닫고 다시 읽어 처음부터 고르게 한다.
      if (isConflictError(error)) {
        closeRemove();
        await onChanged();
      }
    } finally {
      pendingRef.current = false;
      setPendingAction(false);
    }
  };

  return (
    <StandardModal
      isOpen={removing !== null}
      onClose={closeRemove}
      closeDisabled={pendingAction}
      title="반복 일정 삭제"
      maxWidth="md"
      footer={(
        <>
          <Button type="button" variant="ghost" disabled={pendingAction} onClick={closeRemove}>취소</Button>
          <Button type="button" variant="destructive" disabled={pendingAction} aria-busy={pendingAction || undefined} onClick={() => { void handleDelete(); }}>
            {pendingAction ? '삭제 중…' : together ? `${following.length + 1}건 삭제` : '삭제'}
          </Button>
        </>
      )}
    >
      <div className="space-y-4 text-sm">
        <p>{`'${removing?.schdlNm || '제목 없음'}' ${whenOf(removing)} 일정을 삭제합니다. 삭제한 일정은 복구할 수 없으며, 함께 보던 부서원과 참석자의 달력에서도 사라집니다.`}</p>
        <TogetherChoice
          legend="삭제할 일정"
          together={together}
          onChange={(next) => setChosenFor(next ? removing : null)}
          disabled={pendingAction}
          label={`이후 일정 ${following.length}건도 함께`}
          hint="장소나 시각을 따로 고친 일정도 함께 지웁니다. 이미 끝난 일정은 남깁니다."
        />
        {together && (
          <ul aria-label="삭제할 일정" tabIndex={0} className="max-h-40 space-y-1 overflow-y-auto rounded-md border border-border px-4 py-2 text-xs text-foreground">
            <li>{whenOf(removing)}</li>
            {following.map((row) => (
              <li key={row.schdlSn}>
                {whenOf(row)}
                {!row.sameContents && <span className="text-muted-foreground"> · 내용이 다름</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </StandardModal>
  );
}
