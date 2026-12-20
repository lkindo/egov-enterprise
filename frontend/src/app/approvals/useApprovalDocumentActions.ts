'use client';

import { useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { extractFieldErrors } from '@/app/actions/actionUtils';
import type { useToast } from '@/app/components/ui/toast';
import type { useConfirm } from '@/app/components/ui/confirm-modal';
import type { ManualFormErrors } from '@/hooks/useManualFormValidation';
import type { useUnsavedChanges } from '@/contexts/UnsavedChangesContext';
import {
  SANCTION_STATUS,
  type InformalSanctionDto,
} from '@/services/business/user/approval/ApprovalUserService';
import {
  approvalKeys,
  approvalQueryOptions,
  type ApprovalDecision,
  type ApprovalTab,
} from '@/queries/approval-query-options';
import { hasDeliveryChannel } from '@/lib/delivery-channels';
import { failureMessage } from '@/lib/safe-error-log';
import { isConflictError } from '@/lib/query/list-query-defaults';
import { getAuthorizationRequestEpoch } from '@/lib/auth/authorization-state';
import { claimBulkApproval } from './approval-undo-queue';
import { documentLabel, isAgreementStage } from './approval-decision';
import { sanctionKey, type ApprovalPendingAction } from './approval-hub-model';

type Navigate = ReturnType<typeof useUnsavedChanges>;

/**
 * 상세의 처리 동작 — 처리한 뒤 다음 문서로 옮기기, 처리 실패 안내, 보완 요청·여러 건 승인·회수·고쳐서 다시 올리기·기안 열기.
 * 진행 중인 처리(pendingAction)와 동기 잠금(pendingActionRef)은 허브의 것이고, 이 처리기들이 같은 이름으로 잡고 푼다.
 */
export function useApprovalDocumentActions({
  queryClient,
  toast,
  confirm,
  confirmMutation,
  cancelMutation,
  supplementMutation,
  decisionValidation,
  pendingActionRef,
  setPendingAction,
  isActionPending,
  rejectReason,
  setRejectReason,
  setActionError,
  setNeedsActionReview,
  activeTab,
  list,
  setSelectedItemId,
  setBulkSelected,
  itemButtonRefs,
  navigate,
  setResubmission,
  setDraftTemplate,
  setDraftOpen,
  liveAuthRef,
  createConfirmSignal,
}: {
  queryClient: QueryClient;
  toast: ReturnType<typeof useToast>['toast'];
  confirm: ReturnType<typeof useConfirm>;
  confirmMutation: { mutateAsync: (decision: ApprovalDecision) => Promise<unknown> };
  cancelMutation: { mutateAsync: (variables: { ifmlAtrzSn: number; version: number }) => Promise<unknown> };
  supplementMutation: { mutateAsync: (variables: { ifmlAtrzSn: number; question: string; version: number }) => Promise<unknown> };
  decisionValidation: { setFormErrors: (errors: ManualFormErrors, focus?: boolean) => void };
  pendingActionRef: MutableRefObject<boolean>;
  setPendingAction: (action: ApprovalPendingAction | null) => void;
  isActionPending: boolean;
  rejectReason: string;
  setRejectReason: (reason: string) => void;
  setActionError: (message: string) => void;
  setNeedsActionReview: (value: boolean) => void;
  activeTab: ApprovalTab;
  list: InformalSanctionDto[];
  setSelectedItemId: (id: string | null) => void;
  setBulkSelected: Dispatch<SetStateAction<string[]>>;
  itemButtonRefs: MutableRefObject<Map<string, HTMLButtonElement>>;
  navigate: Navigate;
  setResubmission: (item: InformalSanctionDto | undefined) => void;
  setDraftTemplate: (item: InformalSanctionDto | undefined) => void;
  setDraftOpen: (open: boolean) => void;
  liveAuthRef: MutableRefObject<{
    authScopeKey: string;
    canReadApprovals: boolean;
    canApprovePermission: boolean;
    canCancelPermission: boolean;
    canDraft: boolean;
  }>;
  createConfirmSignal: () => AbortSignal;
}) {
  const unmountedRef = useRef(false);
  useEffect(() => {
    unmountedRef.current = false;
    return () => { unmountedRef.current = true; };
  }, []);

  /** 처리한 문서의 바로 다음 문서(마지막이었으면 바로 앞)로 옮긴다. 대기함에서만 옮긴다. */
  const moveAfter = (item: InformalSanctionDto) => {
    const processedIndex = list.findIndex(entry => sanctionKey(entry) === sanctionKey(item));
    const next = processedIndex >= 0
      ? (list[processedIndex + 1] ?? list[processedIndex - 1])
      : list.find(entry => sanctionKey(entry) !== sanctionKey(item));
    if (activeTab === 'PENDING' && next) {
      setSelectedItemId(sanctionKey(next));
      requestAnimationFrame(() => itemButtonRefs.current.get(sanctionKey(next))?.focus());
    } else requestAnimationFrame(() => itemButtonRefs.current.get(sanctionKey(item))?.focus());
  };

  /** 처리 실패의 필드 오류·충돌 후속을 반영하고, 화면 안에 보일 사유 문장을 돌려준다. */
  const decisionFailureMessage = (error: unknown, actionNm: string) => {
    const fieldErrors = extractFieldErrors(error);
    if (fieldErrors) decisionValidation.setFormErrors(fieldErrors);
    // [2026-10-01] 충돌(409)은 먼저 일어난 다른 처리다 — 다른 결재자의 반려, 신청자의 회수, 다른 탭에서의 처리.
    //   서버가 무슨 일이 있었는지 말하므로 그 문구를 그대로 보이고, 목록·상세를 다시 읽어 사라진 문서를 걷는다.
    if (isConflictError(error)) {
      setNeedsActionReview(true);
      void queryClient.invalidateQueries({ queryKey: approvalKeys.all });
    }
    return isConflictError(error)
      ? `${failureMessage(error, '다른 사용자가 문서를 변경했습니다.')} 입력한 의견은 유지됩니다.`
      : `${failureMessage(error, `${actionNm} 처리 중 오류가 발생했습니다.`)} 입력한 의견은 유지됩니다.`;
  };

  const reportDecisionFailure = (error: unknown, actionNm: string) => {
    setActionError(decisionFailureMessage(error, actionNm));
    // 사유는 위 화면 안 안내가 말한다. 토스트는 무엇을 못 했는지만 알린다(실패 1회 = 토스트 1개).
    toast(`결재를 ${actionNm}하지 못했습니다.`, 'error');
  };

  /** 보완 요청 — 의견 칸의 글이 질문이 된다. 문서는 진행 중으로 남고 기안자가 답하면 같은 결재자가 이어서 처리한다. */
  const handleSupplementRequest = async (item: InformalSanctionDto) => {
    if (
      !liveAuthRef.current.canReadApprovals
      || !liveAuthRef.current.canApprovePermission
      || item.ifmlAtrzSn === undefined
      || item.version === undefined
      || pendingActionRef.current
    ) return;
    const question = rejectReason.trim();
    if (!question) {
      decisionValidation.setFormErrors({ reason: '보완을 요청할 내용을 의견 칸에 적어 주세요.' });
      return;
    }
    pendingActionRef.current = true;
    setPendingAction('ASK');
    try {
      await supplementMutation.mutateAsync({ ifmlAtrzSn: item.ifmlAtrzSn, question, version: item.version });
      // [2026-10-16 GAP-COMPOSE-001] 알림 기능이 없는 구성에서는 답하면 알림이 온다고 말하지 않는다.
      toast(hasDeliveryChannel('notification') ? '보완을 요청했습니다. 기안자가 답하면 알림이 옵니다.' : '보완을 요청했습니다.', 'success');
      // 답을 기다리는 문서는 여러 건 승인에서 뺀다 — 답을 받기 전에 승인되지 않게 한다.
      setBulkSelected(current => current.filter(entry => entry !== sanctionKey(item)));
      setRejectReason('');
      setActionError('');
      moveAfter(item);
    } catch (error) {
      setActionError(decisionFailureMessage(error, '보완 요청'));
      toast('결재를 보완 요청하지 못했습니다.', 'error');
    } finally {
      pendingActionRef.current = false;
      setPendingAction(null);
    }
  };

  /**
   * 고른 여러 건을 한 번 확인한 뒤 차례로 승인한다. 일부가 실패하면 실패한 문서와 사유를 밝힌다.
   *
   * [2026-10-03] 보내는 문서(targets)는 **지금 승인할 수 있는 것**(bulkEligible)과 고른 것의 교집합이다. 종전에는 고른
   * 목록을 그대로 써서, 단건 승인으로 이미 되돌리기 대기열에 오른 문서·보완 요청을 보낸 문서·승인 힌트가 꺼진 문서까지
   * 다시 보냈다(대기열의 '되돌리기' 가 이미 승인된 문서를 되돌렸다고 말했다). 확인 문구의 건수도 이 교집합이다.
   */
  const handleBulkApprove = async (targets: InformalSanctionDto[]) => {
    if (
      targets.length === 0
      || pendingActionRef.current
      || !liveAuthRef.current.canReadApprovals
      || !liveAuthRef.current.canApprovePermission
    ) return;
    const originAuthScopeKey = liveAuthRef.current.authScopeKey;
    const originEpoch = getAuthorizationRequestEpoch();
    const canContinueBulk = () => (
      !unmountedRef.current
      && liveAuthRef.current.authScopeKey === originAuthScopeKey
      && getAuthorizationRequestEpoch() === originEpoch
      && liveAuthRef.current.canReadApprovals
      && liveAuthRef.current.canApprovePermission
    );
    pendingActionRef.current = true;
    setPendingAction('BULK');
    try {
      const agreements = targets.filter(isAgreementStage).length;
      const ok = await confirm({
        title: '선택한 결재 승인',
        message: `선택한 ${targets.length}건을 의견 없이 승인합니다${agreements > 0 ? `(합의 단계 ${agreements}건은 동의)` : ''}. `
          + '각 문서는 결재선에 따라 다음 단계로 넘어가거나, 같은 단계의 다른 결재자를 기다리거나, 마지막 단계면 완료됩니다.',
        confirmText: `${targets.length}건 승인`,
        signal: createConfirmSignal(),
      });
      if (!ok || !canContinueBulk()) return;
      const failures: string[] = [];
      let succeeded = 0;
      for (const item of targets) {
        if (!canContinueBulk()) return;
        // 버전 없이 보내지 않는다 — 서버가 필수로 대조한다.
        if (typeof item.version !== 'number') {
          failures.push(`‘${documentLabel(item)}’: 문서 버전을 확인할 수 없어 보내지 않았습니다. 목록을 새로 고쳐 주세요.`);
          continue;
        }
        // 확인이나 앞 문서의 응답을 기다리는 사이 알림에서 단건 승인을 시작할 수 있다.
        const release = claimBulkApproval(item.ifmlAtrzSn as number);
        if (!release) {
          failures.push(`‘${documentLabel(item)}’: 이미 처리 예정이거나 처리 중이어서 보내지 않았습니다.`);
          continue;
        }
        try {
          await confirmMutation.mutateAsync({ ifmlAtrzSn: item.ifmlAtrzSn as number, status: SANCTION_STATUS.APPROVED, version: item.version, onBehalfOf: item.onBehalfOfId ?? undefined });
          succeeded += 1;
        } catch (error) {
          if (!canContinueBulk()) return;
          failures.push(`‘${documentLabel(item)}’: ${failureMessage(error, '처리하지 못했습니다.')}`);
        } finally {
          release();
        }
      }
      if (!canContinueBulk()) return;
      setBulkSelected([]);
      // 합의 단계가 섞이면 '승인' 하나로 부르지 않는다.
      const doneNm = agreements > 0 ? '처리' : '승인';
      if (failures.length === 0) {
        toast(`${succeeded}건을 ${doneNm}했습니다.`, 'success');
        setActionError('');
      } else {
        void queryClient.invalidateQueries({ queryKey: approvalKeys.all });
        setActionError(`${succeeded}건은 ${doneNm}했고 ${failures.length}건은 처리하지 못했습니다. ${failures.join(' ')}`);
        toast(`${failures.length}건을 승인하지 못했습니다.`, 'error');
      }
    } catch (error) {
      if (!canContinueBulk()) return;
      // 문서별 실패는 위에서 모은다. 여기는 확인 대화상자나 목록 갱신처럼 승인 밖에서 난 실패다 — 고른 문서는 그대로 둔다.
      void queryClient.invalidateQueries({ queryKey: approvalKeys.all });
      setActionError(failureMessage(error, '선택한 결재를 승인하지 못했습니다. 최신 상태를 확인한 뒤 다시 시도해 주세요.'));
      toast('선택한 결재를 승인하지 못했습니다.', 'error');
    } finally {
      pendingActionRef.current = false;
      if (!unmountedRef.current) setPendingAction(null);
    }
  };

  const handleCancelDraft = async (item: InformalSanctionDto) => {
    if (
      !item.ifmlAtrzSn
      || isActionPending
      || pendingActionRef.current
      || !liveAuthRef.current.canReadApprovals
      || !liveAuthRef.current.canCancelPermission
    ) return;
    const originAuthScopeKey = liveAuthRef.current.authScopeKey;
    const originEpoch = getAuthorizationRequestEpoch();
    const isSameCancelContext = () => (
      !unmountedRef.current
      && liveAuthRef.current.authScopeKey === originAuthScopeKey
      && getAuthorizationRequestEpoch() === originEpoch
      && liveAuthRef.current.canReadApprovals
      && liveAuthRef.current.canCancelPermission
    );
    pendingActionRef.current = true;
    setPendingAction('CANCEL');

    try {
      // [2026-11-25] 회수는 읽은 버전이 필수다 — 버전이 없는 항목(지난 차수 보기 등)은 최신 상태를 다시 읽게 한다.
      const version = item.version;
      if (typeof version !== 'number') {
        setActionError('문서의 최신 상태를 불러오지 못했습니다. 목록을 새로 고친 뒤 다시 시도해 주세요.');
        void queryClient.invalidateQueries({ queryKey: approvalKeys.all });
        return;
      }
      const ok = await confirm({
        title: '결재 회수',
        message: `‘${documentLabel(item)}’ 문서를 회수하면 진행 중인 결재와 남은 결재가 종료됩니다. 문서와 처리 이력은 보존되고 수정 후 새 차수로 재상신할 수 있습니다.`,
        confirmText: '결재 회수',
        variant: 'destructive',
        signal: createConfirmSignal(),
      });
      if (!ok || !isSameCancelContext()) return;

      await cancelMutation.mutateAsync({ ifmlAtrzSn: item.ifmlAtrzSn, version });
      if (!isSameCancelContext()) return;
      toast('문서를 회수했습니다. 처리 이력은 보존됩니다.', 'success');
      setActionError('');
    } catch (error) {
      if (!isSameCancelContext()) return;
      // 회수하려는 사이에 결재가 끝났을 수 있다 — 서버가 말한 사유를 보이고 최신 상태를 다시 읽는다.
      if (isConflictError(error)) void queryClient.invalidateQueries({ queryKey: approvalKeys.all });
      setActionError(failureMessage(error, '문서를 회수하지 못했습니다. 최신 상태를 확인한 뒤 다시 시도해 주세요.'));
      toast('결재를 회수하지 못했습니다.', 'error');
    } finally {
      pendingActionRef.current = false;
      if (!unmountedRef.current) setPendingAction(null);
    }
  };

  /** 고쳐서 다시 올리기 — 회수와 재상신 편집을 한 동작으로 잇는다. 편집을 닫으면 문서는 회수된 채로 남는다. */
  const handleWithdrawAndRevise = async (item: InformalSanctionDto) => {
    if (
      !item.ifmlAtrzSn
      || pendingActionRef.current
      || !liveAuthRef.current.canReadApprovals
      || !liveAuthRef.current.canCancelPermission
      || !liveAuthRef.current.canDraft
    ) return;
    const originAuthScopeKey = liveAuthRef.current.authScopeKey;
    const originEpoch = getAuthorizationRequestEpoch();
    const isSameReviseContext = (requireCancel = false) => (
      !unmountedRef.current
      && liveAuthRef.current.authScopeKey === originAuthScopeKey
      && getAuthorizationRequestEpoch() === originEpoch
      && liveAuthRef.current.canReadApprovals
      && liveAuthRef.current.canDraft
      && (!requireCancel || liveAuthRef.current.canCancelPermission)
    );
    pendingActionRef.current = true;
    setPendingAction('REVISE');
    try {
      // [2026-11-25] 회수는 읽은 버전이 필수다 — 버전이 없는 항목(지난 차수 보기 등)은 최신 상태를 다시 읽게 한다.
      const version = item.version;
      if (typeof version !== 'number') {
        setActionError('문서의 최신 상태를 불러오지 못했습니다. 목록을 새로 고친 뒤 다시 시도해 주세요.');
        void queryClient.invalidateQueries({ queryKey: approvalKeys.all });
        return;
      }
      const ok = await confirm({
        title: '고쳐서 다시 올리기',
        message: `‘${documentLabel(item)}’ 문서를 회수하고 바로 고쳐 새 차수로 올립니다. 편집을 닫으면 문서는 회수된 채로 남고, 나중에 ‘수정 후 재상신’ 으로 올릴 수 있습니다.`,
        confirmText: '회수하고 고치기',
        signal: createConfirmSignal(),
      });
      if (!ok || !isSameReviseContext(true)) return;
      await cancelMutation.mutateAsync({ ifmlAtrzSn: item.ifmlAtrzSn, version });
      if (!isSameReviseContext()) return;
      let latest: InformalSanctionDto;
      try {
        latest = await queryClient.fetchQuery(approvalQueryOptions.detail(item.ifmlAtrzSn, originAuthScopeKey));
      } catch {
        if (!isSameReviseContext()) return;
        // [2026-11-24] 회수는 이미 끝났다 — 이어서 최신 문서를 읽지 못한 것을 회수 실패로 말하지 않는다(종전에는 아래 catch 로 떨어져
        //   '회수하지 못했습니다' 라고 안내했다). 문서는 회수된 채로 남고 '수정 후 재상신' 으로 이어 올릴 수 있다.
        void queryClient.invalidateQueries({ queryKey: approvalKeys.all });
        setActionError('문서를 회수했지만 최신 문서를 불러오지 못해 편집을 열지 못했습니다. 문서를 다시 열어 ‘수정 후 재상신’ 으로 올려 주세요.');
        toast('문서를 회수했습니다. 편집은 열지 못했습니다.', 'info');
        return;
      }
      if (!isSameReviseContext()) return;
      if (!latest.canResubmit) {
        setActionError('문서를 회수했지만 지금은 다시 올릴 수 없습니다. 최신 상태를 확인해 주세요.');
        return;
      }
      setActionError('');
      setDraftTemplate(undefined);
      setResubmission(latest);
      setDraftOpen(true);
    } catch (error) {
      if (!isSameReviseContext()) return;
      if (isConflictError(error)) void queryClient.invalidateQueries({ queryKey: approvalKeys.all });
      setActionError(failureMessage(error, '문서를 회수하지 못했습니다. 최신 상태를 확인한 뒤 다시 시도해 주세요.'));
      toast('결재를 회수하지 못했습니다.', 'error');
    } finally {
      pendingActionRef.current = false;
      if (!unmountedRef.current) setPendingAction(null);
    }
  };

  const openDraft = (options: { resubmission?: InformalSanctionDto; template?: InformalSanctionDto }) => {
    const originAuthScopeKey = liveAuthRef.current.authScopeKey;
    const originEpoch = getAuthorizationRequestEpoch();
    void navigate(() => {
      if (
        unmountedRef.current
        || liveAuthRef.current.authScopeKey !== originAuthScopeKey
        || getAuthorizationRequestEpoch() !== originEpoch
        || !liveAuthRef.current.canDraft
        || ((options.resubmission !== undefined || options.template !== undefined) && !liveAuthRef.current.canReadApprovals)
      ) return;
      setRejectReason('');
      decisionValidation.setFormErrors({}, false);
      setResubmission(options.resubmission);
      setDraftTemplate(options.template);
      setDraftOpen(true);
    });
  };

  return {
    moveAfter, reportDecisionFailure, handleSupplementRequest, handleBulkApprove, handleCancelDraft, handleWithdrawAndRevise, openDraft,
  };
}
