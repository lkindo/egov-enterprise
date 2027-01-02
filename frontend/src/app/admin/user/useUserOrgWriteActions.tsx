'use client';

import { useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { saveDeptHierarchyAction } from '@/app/actions/deptActions';
import {
  bulkDeleteUsersAction,
  bulkMoveUserDeptAction,
  bulkUpdateUserStatusAction,
} from '@/app/actions/userActions';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { useToast } from '@/app/components/ui/toast';
import { isConflictError } from '@/lib/query/list-query-defaults';
import { failureMessage } from '@/lib/safe-error-log';
import { userOrgKeys } from '@/queries/user-org-keys';
import { deptAdminService, type Department } from '@/services/foundation/system/DeptAdminService';
import { ABSENT, PRESENT, userAbsenceAdminService } from '@/services/foundation/system/UserAbsenceAdminService';
import { userAdminService } from '@/services/foundation/system/UserAdminService';
import type { UserManage } from '@/types/foundation/user';
import type { useDeptTree } from './useDeptTree';
import type { useUserOrgDialogs } from './useUserOrgDialogs';
import { USER_DELETE_CONSEQUENCE, type UserOrgWriteOperation } from './user-org-hub-model';

/** 지금 처리 중인 부재 동작. 누른 단추에만 처리 중이라고 알린다. */
export interface AbsencePending { esntlId: string; action: 'toggle' | 'end-period' }

/** 상세·일괄 쓰기 동작. 실패는 서버 문구로 알리고 화면 상태를 지운다(토스트 하나). */
export function useUserOrgWriteActions({
  actionRequestRef, setActiveWriteOperation, selectedItemId, setSelectedItemId,
  selectedItem, selectedDept, absenceOf, periodsSeenYmd, refetchUsers, refetchDepts, dialogs, dept,
}: {
  actionRequestRef: MutableRefObject<UserOrgWriteOperation | null>;
  setActiveWriteOperation: Dispatch<SetStateAction<UserOrgWriteOperation | null>>;
  selectedItemId: string | number | null;
  setSelectedItemId: (value: string | number | null) => void;
  selectedItem: UserManage | Department | null;
  selectedDept: Department | undefined;
  absenceOf: (user: UserManage) => string | null;
  /** 오늘의 부재 기간을 읽은 날. 아직 읽지 못했으면 없다. */
  periodsSeenYmd: string | undefined;
  refetchUsers: () => unknown;
  refetchDepts: () => unknown;
  dialogs: ReturnType<typeof useUserOrgDialogs>;
  dept: Pick<ReturnType<typeof useDeptTree>, 'hasDeptChanges' | 'flattenedDepts' | 'baselineDepts' | 'markDeptChangesSaved'>;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const confirm = useConfirm();
  const router = useRouter();
  const { selectedBulkItems, targetStatus, targetDeptId, setIsBulkStatusModalOpen, setIsBulkMoveModalOpen, isDeptModalOpen } = dialogs;
  const { hasDeptChanges, flattenedDepts, baselineDepts, markDeptChangesSaved } = dept;
  const [absencePending, setAbsencePending] = useState<AbsencePending | null>(null);
  const absencePendingRef = useRef(false);

  const beginNonFormAction = (operation: UserOrgWriteOperation) => {
    if (actionRequestRef.current) return false;
    actionRequestRef.current = operation;
    setActiveWriteOperation(operation);
    return true;
  };
  const finishNonFormAction = (operation: UserOrgWriteOperation) => {
    if (actionRequestRef.current !== operation) return;
    actionRequestRef.current = null;
    setActiveWriteOperation(null);
  };

  const handleToggleAbsence = async (user: UserManage) => {
    const esntlId = user?.esntlId;
    if (absencePendingRef.current || !esntlId) return;
    const current = absenceOf(user);
    if (current === null) return;
    const next = current === ABSENT ? PRESENT : ABSENT;
    absencePendingRef.current = true;
    setAbsencePending({ esntlId, action: 'toggle' });
    try {
      await userAbsenceAdminService.updateAbsence(esntlId, next);
      toast(next === ABSENT ? `${user.userNm ?? user.userId}님을 부재로 표시했습니다.` : `${user.userNm ?? user.userId}님을 복귀 처리했습니다.`, 'success');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: userOrgKeys.absences.all }),
        queryClient.invalidateQueries({ queryKey: userOrgKeys.users.all }),
      ]);
    } catch (error) { toast(failureMessage(error, '부재 상태를 변경하지 못했습니다.'), 'error'); }
    finally { absencePendingRef.current = false; setAbsencePending(null); }
  };

  /** 결재로 확정된 부재 기간 가운데 오늘을 포함한 것을 끝낸다. 되돌릴 수 없어 먼저 묻는다. */
  const handleEndAbsencePeriod = async (user: UserManage) => {
    const esntlId = user?.esntlId;
    if (absencePendingRef.current || !esntlId || !periodsSeenYmd) return;
    absencePendingRef.current = true;
    const name = user.userNm ?? user.userId;
    try {
      const ok = await confirm({
        title: '부재 기간 끝내기', confirmText: '끝내기', cancelText: '닫기', variant: 'destructive',
        message: `${name}님이 오늘을 포함해 승인받은 부재 기간을 모두 끝냅니다. 남은 날에도 부재로 표시되지 않으며 되돌릴 수 없습니다. 승인된 결재 문서와 관리자가 적은 부재는 바뀌지 않습니다.`,
      });
      if (!ok) return;
      setAbsencePending({ esntlId, action: 'end-period' });
      await userAbsenceAdminService.endAbsencePeriod(esntlId, periodsSeenYmd);
      toast(`${name}님의 부재 기간을 끝냈습니다.`, 'success');
    } catch (error) { toast(failureMessage(error, '부재 기간을 끝내지 못했습니다.'), 'error'); }
    finally {
      absencePendingRef.current = false; setAbsencePending(null);
      // 본인이나 다른 관리자가 먼저 거두었을 때도 지금 상태로 맞춘다.
      void queryClient.invalidateQueries({ queryKey: userOrgKeys.absences.all });
      void queryClient.invalidateQueries({ queryKey: userOrgKeys.users.all });
    }
  };

  const handleUnlockUser = async () => {
    const operation = 'unlock-user' as const;
    if (!selectedItemId || !beginNonFormAction(operation)) return;
    try {
      await userAdminService.unlockUser(selectedItemId as string);
      toast('계정 잠금을 해제했습니다.', 'success');
      await queryClient.invalidateQueries({ queryKey: userOrgKeys.userDetail.detail(selectedItemId) });
      // 목록에도 잠금 열과 잠금 필터가 있다.
      refetchUsers();
    } catch (error) { toast(failureMessage(error, '계정 잠금을 해제하지 못했습니다.'), 'error'); }
    finally { finishNonFormAction(operation); }
  };

  const handleForceLogout = async () => {
    const operation = 'force-logout' as const;
    if (!selectedItemId || !beginNonFormAction(operation)) return;
    try {
      const targetName = (selectedItem as UserManage)?.userNm ?? String(selectedItemId);
      const ok = await confirm({
        title: '강제 로그아웃', confirmText: '강제 로그아웃', cancelText: '취소', variant: 'destructive',
        message: `'${targetName}(${selectedItemId})' 사용자의 모든 로그인 세션을 지금 끊습니다. 계정 상태와 비밀번호는 바뀌지 않아 다시 로그인할 수 있습니다.`,
      });
      if (!ok) return;
      await userAdminService.forceLogout(selectedItemId as string);
      toast(`'${targetName}' 사용자의 세션을 끊었습니다.`, 'success');
    } catch (error) { toast(failureMessage(error, '강제 로그아웃하지 못했습니다.'), 'error'); }
    finally { finishNonFormAction(operation); }
  };

  const handleDeleteUser = async () => {
    const operation = 'delete-user' as const;
    if (!selectedItemId || !beginNonFormAction(operation)) return;
    try {
      const targetName = (selectedItem as UserManage)?.userNm ?? String(selectedItemId);
      const ok = await confirm({
        title: '사용자 삭제', variant: 'destructive', confirmText: '삭제',
        message: `'${targetName}(${selectedItemId})' 사용자의 계정과 접근 권한을 영구히 삭제합니다. ${USER_DELETE_CONSEQUENCE}`,
      });
      if (ok) {
        await userAdminService.deleteUser(selectedItemId as string); toast(`'${targetName}' 사용자를 삭제했습니다.`, 'success'); setSelectedItemId(null); refetchUsers();
        // 부서 상세의 소속 인원도 지운 사용자를 세고 있다.
        void queryClient.invalidateQueries({ queryKey: userOrgKeys.deptMembers.all });
      }
    } catch (error) { toast(failureMessage(error, '사용자 삭제 중 오류가 발생했습니다.'), 'error'); }
    finally { finishNonFormAction(operation); }
  };

  const handleDeleteDept = async () => {
    const operation = 'delete-dept' as const;
    if (!selectedItemId || !beginNonFormAction(operation)) return;
    try {
      const targetName = (selectedItem as Department)?.ognzNm ?? String(selectedItemId);
      // 서버는 조직도에서 받은 버전과 지금 버전이 같을 때만 지운다. 버전을 모르면 묻지 않고 다시 불러온다.
      const version = (selectedItem as Department | null)?.version;
      if (typeof version !== 'number') {
        toast('부서 정보를 다시 불러온 뒤 삭제해 주세요.', 'error');
        refetchDepts();
        return;
      }
      const ok = await confirm({
        title: '부서 삭제', variant: 'destructive', confirmText: '삭제',
        message: `'${targetName}(${selectedItemId})' 부서를 삭제합니다. 삭제한 부서는 되돌릴 수 없으며, 소속 사용자나 하위 부서가 남아 있으면 삭제할 수 없습니다.`,
      });
      if (ok) { await deptAdminService.deleteDept(selectedItemId as string, version); toast(`'${targetName}' 부서를 삭제했습니다.`, 'success'); setSelectedItemId(null); refetchDepts(); }
    } catch (error) {
      toast(failureMessage(error, '부서 삭제 중 오류가 발생했습니다.'), 'error');
      // 409 는 그사이 다른 관리자가 고쳤거나(버전) 하위 부서·소속 사용자가 남은 것이다 — 조직도를 다시 읽어 다음 시도가 옛 버전을 또 보내지 않게 한다.
      //   다시 읽기가 끝날 때까지 잠금을 쥔다. 먼저 풀면 그 사이 누른 삭제가 옛 버전을 다시 잡는다.
      if (isConflictError(error)) await refetchDepts();
    }
    finally { finishNonFormAction(operation); }
  };

  const handleBulkDelete = async (items: (UserManage | Department)[]) => {
    const operation = 'bulk-delete' as const;
    if (!beginNonFormAction(operation)) return;
    const userItems = items as UserManage[];
    const names = userItems.map(u => u.userNm).filter(Boolean);
    const preview = names.slice(0, 5).join(', ') + (names.length > 5 ? ` 외 ${names.length - 5}명` : '');
    try {
      const ok = await confirm({
        title: '사용자 일괄 삭제', variant: 'destructive', confirmText: '삭제',
        message: `${userItems.length}명의 계정과 접근 권한을 영구히 삭제합니다. ${USER_DELETE_CONSEQUENCE}\n대상: ${preview}`,
      });
      if (ok) {
        const res = await bulkDeleteUsersAction(userItems.map(u => u.userId));
        toast(res.message, res.success ? 'success' : 'error');
        if (res.success) {
          if (selectedItemId != null && userItems.some(u => u.userId === String(selectedItemId))) {
            setSelectedItemId(null);
          }
          refetchUsers();
          void queryClient.invalidateQueries({ queryKey: userOrgKeys.deptMembers.all });
        }
      }
    } catch (error) { toast(failureMessage(error, '일괄 삭제 중 오류가 발생했습니다.'), 'error'); }
    finally { finishNonFormAction(operation); }
  };

  const handleBulkStatusUpdate = async () => {
    const operation = 'bulk-status' as const;
    if (!beginNonFormAction(operation)) return;
    try {
      const res = await bulkUpdateUserStatusAction(selectedBulkItems.map(u => u.userId), targetStatus);
      toast(res.message, res.success ? 'success' : 'error');
      // 열어 둔 상세도 같은 사용자의 상태와 버전을 쥐고 있다 — 목록만 읽으면 상세가 옛 상태를 보이고 수정이 옛 버전을 보낸다.
      if (res.success) { refetchUsers(); void queryClient.invalidateQueries({ queryKey: userOrgKeys.userDetail.all }); setIsBulkStatusModalOpen(false); }
    } catch (error) { toast(failureMessage(error, '상태 변경 중 오류가 발생했습니다.'), 'error'); }
    finally { finishNonFormAction(operation); }
  };

  const handleBulkDeptMove = async () => {
    if (!targetDeptId) { toast('이동할 부서를 선택해 주세요.', 'error'); return; }
    const operation = 'bulk-move' as const;
    if (!beginNonFormAction(operation)) return;
    try {
      const res = await bulkMoveUserDeptAction(selectedBulkItems.map(u => u.userId), targetDeptId);
      toast(res.message, res.success ? 'success' : 'error');
      // 옮긴 사람은 떠난 부서와 들어간 부서의 소속 인원을 함께 바꾼다.
      if (res.success) {
        refetchUsers(); void queryClient.invalidateQueries({ queryKey: userOrgKeys.userDetail.all });
        void queryClient.invalidateQueries({ queryKey: userOrgKeys.deptMembers.all }); setIsBulkMoveModalOpen(false);
      }
    } catch (error) { toast(failureMessage(error, '부서 이동 중 오류가 발생했습니다.'), 'error'); }
    finally { finishNonFormAction(operation); }
  };

  const handleSaveDeptHierarchy = async () => {
    const operation = 'dept-hierarchy' as const;
    if (!selectedDept || !hasDeptChanges || isDeptModalOpen || !beginNonFormAction(operation)) return;
    try {
      const res = await saveDeptHierarchyAction(flattenedDepts, baselineDepts);
      toast(res.message, res.success ? 'success' : 'error');
      if (res.success) { markDeptChangesSaved(); await queryClient.invalidateQueries({ queryKey: userOrgKeys.depts.all }); router.refresh(); }
    } catch (error) { toast(failureMessage(error, '구조 저장 중 오류가 발생했습니다.'), 'error'); }
    finally { finishNonFormAction(operation); }
  };

  return {
    absencePending,
    handleToggleAbsence, handleEndAbsencePeriod, handleUnlockUser, handleForceLogout,
    handleDeleteUser, handleDeleteDept, handleBulkDelete,
    handleBulkStatusUpdate, handleBulkDeptMove, handleSaveDeptHierarchy,
  };
}
