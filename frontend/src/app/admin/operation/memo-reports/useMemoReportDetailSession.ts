'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';
import { useQuery } from '@tanstack/react-query';
import { memoReportService, type MemoReportInfo } from '@/services/business/memoreport/memoReportService';
import { fileService } from '@/services/foundation/file/FileService';
import { canPermission } from '@/lib/auth/permissions';
import { getHttpStatus } from '@/lib/query/list-query-defaults';
import { useToast } from '@/app/components/ui/toast';
import { isCompleteInstructionSnapshot } from './memo-report-model';

interface UserIdentity {
  id?: string | null;
  esntlId?: string | null;
  permissions?: readonly string[];
  authorizationVersion?: string | null;
}

export function useMemoReportDetailSession({
  user,
  canDownloadAttachments,
  canInstruct,
  savingInstructionRef,
  onResetFormState,
}: {
  user: UserIdentity | null | undefined;
  canDownloadAttachments: boolean;
  canInstruct: (report: { rptrId?: string; instructable?: boolean | null } | null | undefined) => boolean;
  savingInstructionRef: MutableRefObject<boolean>;
  onResetFormState: () => void;
}) {
  const { toast } = useToast();
  const detailScope = JSON.stringify([user?.id ?? null, user?.esntlId ?? null, user?.authorizationVersion ?? null]);
  const currentDetailScope = useRef(detailScope);
  const [detailTarget, setDetailTarget] = useState<MemoReportInfo | null>(null);
  const detailSession = useRef(0);
  const [detailSnapshot, setDetailSnapshot] = useState<{ scope: string; report: MemoReportInfo } | null>(null);
  const [instructionRecovery, setInstructionRecovery] = useState<'conflict' | 'review' | null>(null);
  const instructionRecoveryRef = useRef<'conflict' | 'review' | null>(null);
  // 첨부 열람 제한 응답을 중간에 거쳐도 이미 발생한 지시 재확인 의무는 읽을 수 있는 최신 판을 확인할 때까지 유지한다.
  const [instructionReviewRequired, setInstructionReviewRequired] = useState(false);
  const instructionReviewRequiredRef = useRef(false);
  const [latestError, setLatestError] = useState<string | null>(null);
  const latestErrorRef = useRef<string | null>(null);
  const [isLoadingLatest, setLoadingLatest] = useState(false);
  const loadingLatestRef = useRef(false);
  const [downloadingFile, setDownloadingFile] = useState<string | null>(null);
  const downloadingFileRef = useRef<string | null>(null);

  const setReviewRequired = useCallback((next: boolean) => {
    instructionReviewRequiredRef.current = next;
    setInstructionReviewRequired(next);
  }, [setInstructionReviewRequired]);

  const updateInstructionRecovery = useCallback((next: 'conflict' | 'review' | null) => {
    instructionRecoveryRef.current = next;
    if (next === 'conflict') setReviewRequired(true);
    setInstructionRecovery(next);
  }, [setInstructionRecovery, setReviewRequired]);

  const confirmInstructionReviewed = useCallback(() => {
    setReviewRequired(false);
    instructionRecoveryRef.current = null;
    setInstructionRecovery(null);
  }, [setInstructionRecovery, setReviewRequired]);

  const updateLatestError = useCallback((next: string | null) => {
    latestErrorRef.current = next;
    setLatestError(next);
  }, [setLatestError]);

  const attachmentInstructionRestriction = useCallback((report: MemoReportInfo | undefined): string | null => {
    const subject = user
      ? { permissions: user.permissions, authorizationVersion: user.authorizationVersion ?? undefined }
      : null;
    if (!report || report.atchFileSn == null || report.attachments !== null
      || !user?.esntlId || user.esntlId !== report.rptrId || !canPermission(subject, 'MEMO_RPT_INSTRUCT')) return null;
    return !canPermission(subject, 'FILE_READ') && !canPermission(subject, 'FILE_READ_ALL')
      ? '첨부 목록 열람 권한이 없어 지시를 저장할 수 없습니다. 권한 담당자에게 문의해 주세요.'
      : '첨부를 열람할 수 없어 지시를 저장할 수 없습니다. 보고 작성자나 권한 담당자에게 문의해 주세요.';
  }, [user]);

  const applyDetailSnapshot = useCallback((
    next: { scope: string; report: MemoReportInfo } | null,
    options?: { explicitInstructionReload?: boolean },
  ) => {
    setDetailSnapshot(next);
    if (!next) return;
    // 응답 적용 시점의 최신 ref 로 재확인 의무를 판정해, 저장 성공·초기 로드 경로가 열람 제한 중간 판을 건너뛰지 않는다.
    const explicitInstructionReload = options?.explicitInstructionReload ?? false;
    const shouldApplyInstruction = explicitInstructionReload
      || instructionReviewRequiredRef.current
      || instructionRecoveryRef.current !== null
      || latestErrorRef.current !== null;
    if (!shouldApplyInstruction) return;
    updateLatestError(null);
    if (attachmentInstructionRestriction(next.report)) {
      updateInstructionRecovery(null);
    } else if (!isCompleteInstructionSnapshot(next.report)) {
      updateInstructionRecovery(null);
      updateLatestError('보고의 본문과 첨부를 확인하는 정보가 올바르지 않습니다. 다시 불러와 주세요.');
    } else if (canInstruct(next.report)) {
      updateInstructionRecovery('review');
    } else {
      setReviewRequired(false);
      updateInstructionRecovery(null);
    }
  }, [attachmentInstructionRestriction, canInstruct, setReviewRequired, updateInstructionRecovery, updateLatestError]);

  const {
    data: fetchedDetail,
    isFetching: isDetailLoading,
    error: detailError,
    refetch: refetchDetail,
  } = useQuery({
    queryKey: ['memo-report-detail', detailScope, detailTarget?.memoRptSn],
    enabled: detailTarget?.memoRptSn != null,
    queryFn: () => memoReportService.getMemoReport(detailTarget!.memoRptSn),
  });

  const detail = detailSnapshot?.scope === detailScope && detailSnapshot.report.memoRptSn === detailTarget?.memoRptSn
    ? detailSnapshot.report : undefined;

  useEffect(() => {
    if (!detailSnapshot && !isDetailLoading && !detailError && fetchedDetail
      && fetchedDetail.memoRptSn === detailTarget?.memoRptSn && currentDetailScope.current === detailScope) {
      applyDetailSnapshot({ scope: detailScope, report: fetchedDetail });
    }
  }, [detailSnapshot, isDetailLoading, detailError, fetchedDetail, detailTarget?.memoRptSn, detailScope, applyDetailSnapshot]);

  const resetDetailSessionState = useCallback(() => {
    detailSession.current += 1;
    setDetailSnapshot(null);
    setReviewRequired(false);
    updateInstructionRecovery(null);
    updateLatestError(null);
    loadingLatestRef.current = false;
    setLoadingLatest(false);
    savingInstructionRef.current = false;
    downloadingFileRef.current = null;
    setDownloadingFile(null);
    onResetFormState();
  }, [onResetFormState, savingInstructionRef, setReviewRequired, updateInstructionRecovery, updateLatestError]);

  useLayoutEffect(() => {
    if (currentDetailScope.current !== detailScope) {
      currentDetailScope.current = detailScope;
      setDetailTarget(null);
      resetDetailSessionState();
    }
  }, [detailScope, resetDetailSessionState]);

  // 화면을 떠난 뒤에 도착한 상세 작업의 결과를 다음 화면에 표시하지 않는다.
  useLayoutEffect(() => () => {
    detailSession.current += 1;
  }, []);

  const isCurrentDetail = (session: number, scope: string) =>
    detailSession.current === session && currentDetailScope.current === scope;

  const attachmentRestriction = attachmentInstructionRestriction(detail);
  const hasInstructionSnapshot = isCompleteInstructionSnapshot(detail);
  const instructionBlocked = !canInstruct(detail) || !hasInstructionSnapshot || !!instructionRecovery || instructionReviewRequired || isDetailLoading || !!detailError || !!latestError || isLoadingLatest;

  const reloadLatest = async (options?: {
    syncInstruction?: boolean;
    onLoaded?: (report: MemoReportInfo) => void;
    onFailed?: () => void;
  }): Promise<MemoReportInfo | null> => {
    const explicitInstructionReload = options?.syncInstruction ?? true;
    if (loadingLatestRef.current || detailTarget == null) return null;
    if (explicitInstructionReload && (savingInstructionRef.current || attachmentRestriction)) return null;
    const session = detailSession.current;
    const reportId = detailTarget.memoRptSn;
    const scope = detailScope;
    loadingLatestRef.current = true;
    setLoadingLatest(true);
    if (explicitInstructionReload) {
      updateInstructionRecovery('conflict');
      updateLatestError(null);
    }
    try {
      const result = await refetchDetail({ throwOnError: true });
      if (!isCurrentDetail(session, scope)) return null;
      if (!result.data || result.data.memoRptSn !== reportId) throw new Error('보고 응답이 요청과 다릅니다.');
      applyDetailSnapshot({ scope, report: result.data }, { explicitInstructionReload });
      options?.onLoaded?.(result.data);
      return result.data;
    } catch (error: unknown) {
      if (!isCurrentDetail(session, scope)) return null;
      const shouldReportInstructionError = explicitInstructionReload
        || instructionReviewRequiredRef.current
        || instructionRecoveryRef.current !== null
        || latestErrorRef.current !== null;
      if (shouldReportInstructionError) {
        const status = getHttpStatus(error);
        updateLatestError(status === 401 ? '로그인을 다시 확인한 뒤 최신 내용을 불러와 주세요.'
          : status === 403 ? '이 보고를 확인할 권한이 없습니다. 작성 중인 지시는 유지됩니다.'
            : status === 404 ? '보고를 찾을 수 없습니다. 작성 중인 지시는 유지됩니다.'
              : '최신 내용을 불러오지 못했습니다. 작성 중인 지시는 유지됩니다. 다시 시도해 주세요.');
      }
      options?.onFailed?.();
      return null;
    } finally {
      if (isCurrentDetail(session, scope)) {
        loadingLatestRef.current = false;
        setLoadingLatest(false);
      }
    }
  };

  const downloadAttachment = async (file: NonNullable<MemoReportInfo['attachments']>[number]) => {
    if (!canDownloadAttachments || downloadingFileRef.current || file.atchFileSn == null || file.fileSn == null || !detail) return;
    const session = detailSession.current;
    const scope = detailScope;
    const key = `${file.atchFileSn}:${file.fileSn}`;
    downloadingFileRef.current = key;
    setDownloadingFile(key);
    try {
      await fileService.downloadFile(file.atchFileSn, file.fileSn, file.orignlFileNm ?? undefined);
    } catch {
      if (isCurrentDetail(session, scope)) toast('첨부파일을 내려받지 못했습니다. 파일과 권한을 확인한 뒤 다시 시도해 주세요.', 'error');
    } finally {
      if (isCurrentDetail(session, scope)) {
        downloadingFileRef.current = null;
        setDownloadingFile(null);
      }
    }
  };

  const closeDetail = () => {
    setDetailTarget(null);
    resetDetailSessionState();
  };

  const openDetail = (report: MemoReportInfo) => {
    resetDetailSessionState();
    setDetailTarget(report);
  };

  return {
    detailScope,
    detailTarget,
    detailSession,
    detail,
    fetchedDetail,
    isDetailLoading,
    detailError,
    refetchDetail,
    setDetailSnapshot: applyDetailSnapshot,
    instructionRecovery,
    setInstructionRecovery: updateInstructionRecovery,
    confirmInstructionReviewed,
    latestError,
    setLatestError: updateLatestError,
    isLoadingLatest,
    downloadingFile,
    attachmentRestriction,
    hasInstructionSnapshot,
    instructionBlocked,
    isCurrentDetail,
    reloadLatest,
    downloadAttachment,
    openDetail,
    closeDetail,
  };
}
