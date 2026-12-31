'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { memoReportService, MemoReportInfo } from '@/services/business/memoreport/memoReportService';
import { Button } from '@/components/ui/button';
import { FilterToggle } from '@/app/components/patterns/filter-toggle';
import { Input } from '@/components/ui/input';
import { EmptyRecoveryBar, type EmptyRecoveryAction } from '@/app/components/patterns/empty-recovery-bar';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { StandardDataTable } from '@/app/components/ui/standard-data-table';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { hasDeliveryChannel } from '@/lib/delivery-channels';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { StandardFileUploader } from '@/app/components/ui/standard-file-uploader';
import { useToast } from '@/app/components/ui/toast';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import { isConflictError, keepCachedPreviousPageData } from '@/lib/query/list-query-defaults';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { fileService } from '@/services/foundation/file/FileService';
import { getTodayYmd } from '@/lib/date/today-ymd';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { useAppForm } from '@/hooks/useAppForm';
import {
  Form,
  FormControl,
  FormField as ShadcnFormField,
  FormItem,
  FormLabel,
  FormMessage,
  FormErrorSummary,
} from '@/components/ui/form';
import { pickAllowedParams } from '@/lib/navigation/allowlist-params';
import { parsePositivePage } from '@/lib/navigation/url-state-values';
import { MEMO_REPORT_TABS as TABS, parseMemoReportTab, type MemoReportTab as ReportTab } from './memo-report-tabs';
import { SEGMENT_LIST_CLASS, segmentItemClass, Tab, TabList, TabPanel } from '@/app/components/ui/standard-tabs';
import {
  COMPOSE_LABELS,
  DEFAULT_PAGE_SIZE,
  INSTRUCTION_LABELS,
  PAGE_SIZE_OPTIONS,
  TAB_LABELS,
  memoComposeSchema,
  memoInstructionSchema,
} from './memo-report-model';
import { buildMemoReportColumns } from './memo-report-columns';
import {
  MemoReportAttachmentsSection,
  MemoReportDetailMetadata,
  MemoReportInstructionNotice,
} from './MemoReportDetailSections';
import { MemoReportComposeModal, type MemoReportComposeModalHandle } from './MemoReportComposeModal';
import { useMemoReportDetailSession } from './useMemoReportDetailSession';

/**
 * 이 라우트가 URL 에 싣는 쿼리 키 전수. 탭과 페이지를 함께 읽는다.
 * (ui-url-state-census 가 파일 내부 상수 선언에서 허용 목록을 정적 해석하므로 이 파일에 둔다.)
 */
const LIST_PARAM_KEYS = ['page', 'tab'] as const;

const MEMO_REPORT_LIST_DEFAULTS = {
  searchKeyword: '',
  unreadOnly: 'N',
  instructed: '',
  pageUnit: DEFAULT_PAGE_SIZE,
};

export default function MemoReportManagementClient() {
  const { user } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  // '전체' 탭은 조직 전체의 비정형 보고를 조회하므로 관리자 전용이다.
  const isAdmin = canPermission(user, 'MEMO_RPT_READ_ALL');
  const canCreate = canPermission(user, 'MEMO_RPT_CREATE');
  const canDownloadAttachments = canPermission(user, 'FILE_DOWNLOAD');
  const canUploadAttachments = canPermission(user, 'FILE_UPLOAD');
  // 지시는 보고 수신자(rptrId)와 지시 기능 권한(MEMO_RPT_INSTRUCT)을 함께 가진 경우에만 노출한다.
  const canInstruct = useCallback((report: { rptrId?: string; instructable?: boolean | null } | null | undefined) =>
    typeof report?.instructable === 'boolean'
      ? report.instructable
      : canPermission(user, 'MEMO_RPT_INSTRUCT')
        && !!user?.esntlId && !!report?.rptrId && user.esntlId === report.rptrId, [user]);
  const { toast } = useToast();
  const confirm = useConfirm();

  const composeModalRef = useRef<MemoReportComposeModalHandle>(null);
  const [isSavingInstruction, setSavingInstruction] = useState(false);
  const savingInstructionRef = useRef(false);

  const [isEditing, setIsEditing] = useState(false);
  const editSessionRef = useRef(0);
  // 편집 진입 시점의 불변 기준선 — 최신 상세와 순수 파생 비교해 늦은 재조회·부분 파일 삭제 우회를 함께 막는다.
  const [editBaseline, setEditBaseline] = useState<{
    reportSn: number;
    version: number | null | undefined;
    atchFileSn: number | null;
    rptTtl: string;
    rptCn: string;
  } | null>(null);
  const [editReloadFailed, setEditReloadFailed] = useState(false);
  const [editConflictTriggered, setEditConflictTriggered] = useState(false);
  const [conflictAcknowledgedVersion, setConflictAcknowledgedVersion] = useState<number | null | undefined>(undefined);
  const conflictAcknowledgedVersionRef = useRef<number | null | undefined>(undefined);
  const [editAttachmentConfirmedSn, setEditAttachmentConfirmedSn] = useState<number | null | undefined>(undefined);
  const editAttachmentConfirmedSnRef = useRef<number | null | undefined>(undefined);
  const [conflictClearResetNotice, setConflictClearResetNotice] = useState(false);
  const editingRef = useRef(false);
  const [isEditPending, setEditPending] = useState(false);
  const editFilesRef = useRef<File[]>([]);
  const [editFilesCount, setEditFilesCount] = useState(0);
  const editFilesGenerationRef = useRef(0);
  const [editUploaderKey, setEditUploaderKey] = useState(0);
  const uploadedEditBundleRef = useRef<{ files: File[]; atchFileSn: number } | null>(null);
  const [clearExistingAttachmentSn, setClearExistingAttachmentSn] = useState<number | null>(null);
  const clearExistingAttachmentSnRef = useRef<number | null>(null);
  const queryClient = useQueryClient();
  const deleteReportRef = useRef(false);
  const [isDeletePending, setDeletePending] = useState(false);

  const editForm = useAppForm(memoComposeSchema, {
    defaultValues: { rptTtl: '', rptCn: '', rptrId: '' },
  });
  const instructionForm = useAppForm(memoInstructionSchema, {
    defaultValues: { drctnMttr: '' },
  });
  const resetEditForm = editForm.reset;
  const resetInstructionForm = instructionForm.reset;

  const updateConflictAcknowledgedVersion = useCallback((version: number | null | undefined) => {
    conflictAcknowledgedVersionRef.current = version;
    setConflictAcknowledgedVersion(version);
  }, [setConflictAcknowledgedVersion]);

  const updateEditAttachmentConfirmedSn = useCallback((sn: number | null | undefined) => {
    editAttachmentConfirmedSnRef.current = sn;
    setEditAttachmentConfirmedSn(sn);
  }, [setEditAttachmentConfirmedSn]);

  const setClearAttachmentTarget = useCallback((sn: number | null) => {
    clearExistingAttachmentSnRef.current = sn;
    setClearExistingAttachmentSn(sn);
  }, [setClearExistingAttachmentSn]);

  const clearSelectedNewFiles = useCallback(() => {
    editFilesGenerationRef.current += 1;
    editFilesRef.current = [];
    setEditFilesCount(0);
    uploadedEditBundleRef.current = null;
    updateEditAttachmentConfirmedSn(undefined);
    setEditUploaderKey((prev) => prev + 1);
  }, [setEditFilesCount, setEditUploaderKey, updateEditAttachmentConfirmedSn]);

  const resetEditAttachments = useCallback(() => {
    clearSelectedNewFiles();
    setClearAttachmentTarget(null);
    setConflictClearResetNotice(false);
  }, [clearSelectedNewFiles, setClearAttachmentTarget, setConflictClearResetNotice]);

  const handleEditFilesChange = useCallback((files: File[]) => {
    // 부분 삭제는 기준선·교체 확인 상태를 초기화하지 않는다(남은 파일이 1개 이상이면 기존 확인 의무를 유지).
    editFilesGenerationRef.current += 1;
    editFilesRef.current = files;
    setEditFilesCount(files.length);
  }, [setEditFilesCount]);

  const resetFormState = useCallback(() => {
    editSessionRef.current += 1;
    editingRef.current = false;
    setEditPending(false);
    setSavingInstruction(false);
    resetEditAttachments();
    setIsEditing(false);
    setEditBaseline(null);
    setEditReloadFailed(false);
    setEditConflictTriggered(false);
    updateConflictAcknowledgedVersion(undefined);
    resetEditForm({ rptTtl: '', rptCn: '', rptrId: '' });
    resetInstructionForm({ drctnMttr: '' });
  }, [
    resetEditAttachments,
    resetEditForm,
    resetInstructionForm,
    setEditBaseline,
    setEditConflictTriggered,
    setEditPending,
    setEditReloadFailed,
    updateConflictAcknowledgedVersion,
  ]);

  const {
    detailScope,
    detailTarget,
    detailSession,
    detail,
    fetchedDetail,
    detailError,
    refetchDetail,
    setDetailSnapshot,
    setInstructionRecovery,
    confirmInstructionReviewed,
    setLatestError,
    isLoadingLatest,
    downloadingFile,
    attachmentRestriction,
    hasInstructionSnapshot,
    instructionBlocked,
    instructionRecovery,
    latestError,
    isCurrentDetail,
    reloadLatest,
    downloadAttachment,
    openDetail,
    closeDetail,
  } = useMemoReportDetailSession({
    user,
    canDownloadAttachments,
    canInstruct,
    savingInstructionRef,
    onResetFormState: resetFormState,
  });

  const currentServerAtchSn = detail?.atchFileSn ?? null;
  const clearExistingAttachment = detail?.atchFileSn != null && clearExistingAttachmentSn === detail.atchFileSn;
  const serverDiverged = isEditing && editBaseline != null && detail != null
    && detail.memoRptSn === editBaseline.reportSn
    && (detail.version !== editBaseline.version
      || currentServerAtchSn !== editBaseline.atchFileSn
      || (detail.rptTtl ?? '') !== editBaseline.rptTtl
      || (detail.rptCn ?? '') !== editBaseline.rptCn
      || !detail.editable);
  const unreviewedBackgroundChange = serverDiverged && Boolean(detail?.editable)
    && conflictAcknowledgedVersion !== (detail?.version ?? null);
  const attachmentChangedSinceEditStart = isEditing && editBaseline != null && detail != null
    && detail.memoRptSn === editBaseline.reportSn
    && currentServerAtchSn !== editBaseline.atchFileSn;
  const attachmentReplaceRequiresConfirm = attachmentChangedSinceEditStart
    && editFilesCount > 0
    && editAttachmentConfirmedSn !== currentServerAtchSn;
  const showEditConflictBanner = isEditing
    && (editReloadFailed || editConflictTriggered || serverDiverged || attachmentReplaceRequiresConfirm);

  const isCurrentEdit = (session: number, scope: string, editGen: number) =>
    isCurrentDetail(session, scope) && editSessionRef.current === editGen;

  const refreshMemoReportList = async () => {
    await queryClient.cancelQueries({ queryKey: ['memo-reports'] });
    await queryClient.invalidateQueries({ queryKey: ['memo-reports'] });
  };

  const syncEditAfterReload = (
    session: number,
    scope: string,
    editGen: number,
    report: MemoReportInfo,
    acknowledgeVersion: boolean,
  ) => {
    if (!isCurrentEdit(session, scope, editGen)) return;
    setEditReloadFailed(false);
    const clearedTarget = clearExistingAttachmentSnRef.current;
    if (clearedTarget !== null && (report.atchFileSn ?? null) !== clearedTarget) {
      setClearAttachmentTarget(null);
      setConflictClearResetNotice(true);
    }
    if (acknowledgeVersion) {
      setEditConflictTriggered(true);
      updateConflictAcknowledgedVersion(report.version ?? null);
    }
  };

  const handleReloadLatest = async (source: 'instruction' | 'edit') => {
    const session = detailSession.current;
    const scope = detailScope;
    const editGen = editSessionRef.current;
    await reloadLatest({
      syncInstruction: source === 'instruction',
      onLoaded: (report) => syncEditAfterReload(session, scope, editGen, report, source === 'edit'),
      onFailed: () => {
        if (source === 'edit' && isCurrentEdit(session, scope, editGen)) {
          setEditReloadFailed(true);
          toast('최신 내용을 다시 불러오지 못했습니다. 작성 중인 수정 내용은 유지됩니다.', 'error');
        }
      },
    });
  };

  const openEdit = () => {
    if (editingRef.current || isEditPending || isLoadingLatest || deleteReportRef.current || detail == null) return;
    editSessionRef.current += 1;
    resetEditAttachments();
    setEditBaseline({
      reportSn: detail.memoRptSn,
      version: detail.version,
      atchFileSn: detail.atchFileSn ?? null,
      rptTtl: detail.rptTtl ?? '',
      rptCn: detail.rptCn ?? '',
    });
    setEditReloadFailed(false);
    setEditConflictTriggered(false);
    updateConflictAcknowledgedVersion(undefined);
    updateEditAttachmentConfirmedSn(undefined);
    editForm.reset({
      rptTtl: detail.rptTtl ?? '',
      rptCn: detail.rptCn ?? '',
      rptrId: detail.rptrId ?? '',
    });
    setIsEditing(true);
  };

  const cancelEdit = () => {
    editSessionRef.current += 1;
    editingRef.current = false;
    setEditPending(false);
    resetEditAttachments();
    setEditBaseline(null);
    setEditReloadFailed(false);
    setEditConflictTriggered(false);
    updateConflictAcknowledgedVersion(undefined);
    updateEditAttachmentConfirmedSn(undefined);
    setIsEditing(false);
  };

  const runEditSubmit = async (values: { rptTtl: string; rptCn: string; rptrId: string }) => {
    if (editingRef.current || isLoadingLatest || editReloadFailed
      || detailTarget == null || detail == null || editBaseline == null) return;
    if (!detail.editable) {
      setEditConflictTriggered(true);
      toast('지시사항이 등록되어 더 이상 수정할 수 없습니다.', 'error');
      return;
    }
    if (serverDiverged && conflictAcknowledgedVersionRef.current !== (detail.version ?? null)) return;
    const latestAtchSn = detail.atchFileSn ?? null;
    if (editFilesRef.current.length > 0 && latestAtchSn !== editBaseline.atchFileSn
      && editAttachmentConfirmedSnRef.current !== latestAtchSn) return;
    editingRef.current = true;
    const session = detailSession.current;
    const scope = detailScope;
    const editGen = editSessionRef.current;
    setEditPending(true);
    try {
      const files = editFilesRef.current;
      const shouldClearExisting = detail.atchFileSn != null && clearExistingAttachmentSnRef.current === detail.atchFileSn;
      let atchFileSn: number | undefined = shouldClearExisting ? undefined : (detail.atchFileSn ?? undefined);
      if (files.length > 0) {
        const filesGeneration = editFilesGenerationRef.current;
        const cached = uploadedEditBundleRef.current;
        if (cached && cached.files.length === files.length && cached.files.every((file, idx) => file === files[idx])) {
          atchFileSn = cached.atchFileSn;
        } else {
          let uploadedSn: number;
          try {
            uploadedSn = await fileService.uploadFiles(files);
          } catch (error: unknown) {
            if (isCurrentEdit(session, scope, editGen)) {
              toast(extractErrorMessage(error, '첨부파일을 올리지 못했습니다.'), 'error');
            }
            return;
          }
          if (!isCurrentEdit(session, scope, editGen)) return;
          if (editFilesGenerationRef.current !== filesGeneration) {
            toast('첨부파일 목록이 바뀌어 수정을 중단했습니다. 첨부파일을 확인한 뒤 다시 저장해 주세요.', 'error');
            return;
          }
          uploadedEditBundleRef.current = { files, atchFileSn: uploadedSn };
          atchFileSn = uploadedSn;
        }
      }
      await memoReportService.updateMemoReport(detailTarget.memoRptSn, {
        rptTtl: values.rptTtl,
        rptCn: values.rptCn,
        rptrId: values.rptrId,
        // 전체 치환이므로 화면이 묻지 않는 값도 상세에서 읽어 되돌려 보낸다.
        memoRptYmd: detail.memoRptYmd ?? getTodayYmd(),
        ...(atchFileSn !== undefined ? { atchFileSn } : {}),
        ...(detail.version != null ? { version: detail.version } : {}),
      });
      await refreshMemoReportList();
      if (!isCurrentEdit(session, scope, editGen)) return;
      // 후속 상세 재조회가 끝나기 전에 편집 잠금을 풀면 저장 직전 본문으로 재편집이 열릴 수 있다.
      const refreshed = await refetchDetail();
      if (!isCurrentEdit(session, scope, editGen)) return;
      if (refreshed.data?.memoRptSn === detailTarget.memoRptSn && !refreshed.error) {
        setDetailSnapshot({ scope, report: refreshed.data });
      } else {
        setDetailSnapshot(null);
      }
      editSessionRef.current += 1;
      editingRef.current = false;
      setEditPending(false);
      resetEditAttachments();
      setEditBaseline(null);
      setEditReloadFailed(false);
      setEditConflictTriggered(false);
      updateConflictAcknowledgedVersion(undefined);
      updateEditAttachmentConfirmedSn(undefined);
      setIsEditing(false);
      toast('보고를 수정했습니다.', 'success');
    } catch (error: unknown) {
      if (isConflictError(error)) {
        void refreshMemoReportList();
        // 닫혔거나 취소·재진입된 편집 세션의 늦은 409 는 현재 화면의 편집 상태를 건드리지 않는다.
        if (!isCurrentEdit(session, scope, editGen)) return;
        setEditReloadFailed(true);
        const reloaded = await reloadLatest({
          syncInstruction: false,
          onLoaded: (report) => syncEditAfterReload(session, scope, editGen, report, true),
          onFailed: () => {
            if (isCurrentEdit(session, scope, editGen)) setEditReloadFailed(true);
          },
        });
        if (!isCurrentEdit(session, scope, editGen)) return;
        const synced = reloaded !== null;
        toast(
          extractErrorMessage(
            error,
            synced
              ? reloaded.editable
                ? '다른 사용자가 먼저 수정했습니다. 작성 중인 제목·내용·첨부는 유지되며 최신 내용을 함께 표시했습니다.'
                : '지시사항이 등록되어 더 이상 수정할 수 없습니다. 작성 중인 내용은 복사할 수 있도록 유지했습니다.'
              : '다른 사용자가 먼저 수정했거나 지시사항이 등록되었습니다. 최신 내용을 다시 불러오지 못해 수정 내용을 유지했습니다.',
          ),
          'error',
        );
      } else if (isCurrentEdit(session, scope, editGen) && !editForm.applyServerErrors(error)) {
        toast('보고를 수정하지 못했습니다. 입력 내용은 유지됩니다.', 'error');
      }
    } finally {
      if (isCurrentEdit(session, scope, editGen)) {
        editingRef.current = false;
        setEditPending(false);
      }
    }
  };

  // useAppForm 제출 잠금이 네트워크 PUT 완료까지 유지되면, 보고 A 를 닫고 연 보고 B 의 첫 저장이 무시되므로 검증 직후 비동기 실행한다.
  const submitEdit = (event: React.FormEvent<HTMLFormElement>) => {
    void editForm.handleSubmit((values) => {
      void runEditSubmit(values);
    })(event);
  };

  const handleDeleteReport = async () => {
    if (deleteReportRef.current || editingRef.current || detailTarget == null || !detail) return;
    const session = detailSession.current;
    const scope = detailScope;
    const { version } = detail;
    if (typeof version !== 'number') {
      toast('보고 버전 정보를 확인할 수 없습니다. 보고를 다시 열어 주세요.', 'error');
      return;
    }
    deleteReportRef.current = true;
    setDeletePending(true);
    try {
      const ok = await confirm({
        title: '보고 삭제',
        message: `'${detail.rptTtl || `${detailTarget.memoRptSn}번 보고`}' 를 삭제합니다. 되돌릴 수 없습니다.`,
        confirmText: '삭제',
        variant: 'destructive',
      });
      if (!ok || !isCurrentDetail(session, scope)) return;

      await memoReportService.deleteMemoReport(detailTarget.memoRptSn, version);
      // 상세 화면을 떠났더라도 같은 보고가 있는 다른 탭과 쪽의 목록은 갱신해야 한다.
      void refreshMemoReportList();
      if (!isCurrentDetail(session, scope)) return;
      toast('보고를 삭제했습니다.', 'success');
      closeDetail();
    } catch (error: unknown) {
      if (isConflictError(error)) void refreshMemoReportList();
      if (!isCurrentDetail(session, scope)) return;
      toast(extractErrorMessage(error, '보고를 삭제하지 못했습니다.'), 'error');
      if (isConflictError(error)) {
        // 작성 중인 지시가 있으면 사용자가 최신 본문을 검토할 때까지 읽은 내용을 유지한다.
        if (canInstruct(detail)) {
          setInstructionRecovery('conflict');
        } else {
          const refreshed = await refetchDetail();
          if (isCurrentDetail(session, scope) && refreshed.data?.memoRptSn === detailTarget.memoRptSn && !refreshed.error) {
            setDetailSnapshot({ scope, report: refreshed.data });
          }
        }
      }
    } finally {
      deleteReportRef.current = false;
      setDeletePending(false);
    }
  };

  const submitInstruction = (event: React.FormEvent<HTMLFormElement>) => {
    void instructionForm.handleSubmit(async (values) => {
    if (savingInstructionRef.current || detailTarget == null || !detail || instructionBlocked || !canInstruct(detail)) return;
    const session = detailSession.current;
    const scope = detailScope;
    const reportId = detail.memoRptSn;
    const instructionReadToken = detail.instructionReadToken;
    if (typeof instructionReadToken !== 'string') return;
    savingInstructionRef.current = true;
    setSavingInstruction(true);
    try {
      // [2026-10-01] 이미 있는 지시를 다른 내용으로 바꾸면 먼저 묻는다 — 종전에는 확인 없이 덮어썼고, 작성자는 같은 제목의
      //   알림만 받아 새 지시인지 바뀐 지시인지 알 수 없었다(서버는 이제 '지시가 변경되었습니다' 로 알린다).
      const previous = detail?.drctnMttr?.trim();
      if (previous && previous !== values.drctnMttr.trim()) {
        const ok = await confirm({
          title: '지시 바꾸기',
          // [2026-10-16 GAP-COMPOSE-001] 알림 기능이 없는 구성에서는 보고한 사람에게 알린다고 말하지 않는다(서버 동작은 그대로다).
          message: hasDeliveryChannel('notification')
            ? '이전 지시를 새 지시로 바꿉니다. 이전 지시는 남지 않고, 보고한 사람에게 지시가 변경되었다고 알립니다.'
            : '이전 지시를 새 지시로 바꿉니다. 이전 지시는 남지 않습니다.',
          confirmText: '바꾸기',
        });
        if (!ok || !isCurrentDetail(session, scope)) return;
      }
      if (!isCurrentDetail(session, scope)) return;
      await memoReportService.updateDrctMatter(reportId, { drctnMttr: values.drctnMttr, instructionReadToken });
      void refreshMemoReportList();
      if (!isCurrentDetail(session, scope)) return;
      toast(previous ? '지시사항을 바꿨습니다.' : '지시사항을 등록했습니다.', 'success');
      instructionForm.reset({ drctnMttr: '' });
      const refreshed = await refetchDetail();
      if (isCurrentDetail(session, scope) && refreshed.data?.memoRptSn === reportId && !refreshed.error) {
        setDetailSnapshot({ scope, report: refreshed.data });
      }
    } catch (error: unknown) {
      if (isConflictError(error)) void refreshMemoReportList();
      if (!isCurrentDetail(session, scope)) return;
      if (isConflictError(error)) {
        setInstructionRecovery('conflict');
        setLatestError(null);
      } else if (!instructionForm.applyServerErrors(error)) {
        toast('지시사항을 등록하지 못했습니다. 입력 내용은 유지됩니다.', 'error');
      }
    } finally {
      if (isCurrentDetail(session, scope)) {
        savingInstructionRef.current = false;
        setSavingInstruction(false);
      }
    }
    })(event);
  };

  // 탭·페이지는 URL 파생값이다(공유·새로고침·뒤로가기 복원 + 사이드바 활성 유지).
  // ADR-0009는 URL 사용을 의무화하지 않는다. 이 화면은 검색어를 로컬 상태로 유지한다.
  const requestedTab = parseMemoReportTab(searchParams.get('tab')) ?? 'RECEIVED';
  const activeTab: ReportTab = requestedTab === 'ALL' && !isAdmin ? 'RECEIVED' : requestedTab;
  const page = parsePositivePage(searchParams.get('page'));

  // [2026-11-08] 바꾸지 않는 키도 화면이 실제로 쓰는 값(권한을 반영한 탭·1 이상의 정수 쪽)으로 다시 싣는다. 종전에는 페이지만 바꾸면
  //   주소의 원래 tab(형식이 아니거나 일반 사용자의 ALL)을 그대로 옮겨, 화면은 '받은 보고'를 보이는데 주소는 다른 값을 실었다.
  const updateUrl = useCallback((next: { tab?: ReportTab; page?: number }) => {
    const params = pickAllowedParams(searchParams, LIST_PARAM_KEYS);
    const tab = next.tab ?? activeTab;
    if (tab === 'RECEIVED') params.delete('tab');
    else params.set('tab', tab);
    const nextPage = next.page ?? page;
    if (nextPage <= 1) params.delete('page');
    else params.set('page', String(nextPage));
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }, [router, pathname, searchParams, activeTab, page]);

  const keywordInputRef = useRef<HTMLInputElement>(null);
  const [resetToken, setResetToken] = useState(0);
  const [pendingResetFilterKey, setPendingResetFilterKey] = useState<string | null>(null);
  const [listState, updateListState] = useSessionListState('operation-memo-reports', MEMO_REPORT_LIST_DEFAULTS);
  const searchKeyword = listState.searchKeyword;
  const unreadOnly = listState.unreadOnly === 'Y';
  const instructedFilter: 'Y' | 'N' | '' = listState.instructed === 'Y' || listState.instructed === 'N' ? listState.instructed : '';
  const instructed = instructedFilter === 'Y' ? true : instructedFilter === 'N' ? false : undefined;
  const pageUnit = listState.pageUnit;

  const makeFilterKey = (
    nextTab: ReportTab,
    nextKeyword: string,
    nextUnreadOnly: boolean,
    nextInstructed: 'Y' | 'N' | '',
    nextPageUnit: number,
  ) => JSON.stringify([nextTab, nextKeyword, nextUnreadOnly, nextInstructed, nextPageUnit]);
  const filterKey = makeFilterKey(activeTab, searchKeyword, unreadOnly, instructedFilter, pageUnit);
  if (page === 1 && pendingResetFilterKey !== null) {
    setPendingResetFilterKey(null);
  }
  const resetToPageOne = (nextFilterKey: string) => {
    if (page > 1) {
      setPendingResetFilterKey(nextFilterKey);
      updateUrl({ page: 1 });
    }
  };
  const awaitingPageReset = page > 1 && pendingResetFilterKey === filterKey;

  const applyListPatch = (patch: Partial<typeof MEMO_REPORT_LIST_DEFAULTS>) => {
    const nextKeyword = patch.searchKeyword ?? searchKeyword;
    const nextUnreadOnly = (patch.unreadOnly ?? listState.unreadOnly) === 'Y';
    const rawInstructed = patch.instructed ?? listState.instructed;
    const nextInstructed: 'Y' | 'N' | '' = rawInstructed === 'Y' || rawInstructed === 'N' ? rawInstructed : '';
    const nextPageUnit = patch.pageUnit ?? pageUnit;
    updateListState(patch);
    resetToPageOne(makeFilterKey(activeTab, nextKeyword, nextUnreadOnly, nextInstructed, nextPageUnit));
  };

  const handleTabChange = (tab: ReportTab) => {
    setPendingResetFilterKey(null);
    updateUrl({ tab, page: 1 });
  };

  const handleSearchChange = (value: string) => {
    applyListPatch({ searchKeyword: value });
  };

  const handleResetFilters = () => {
    setResetToken((prev) => prev + 1);
    applyListPatch({ searchKeyword: '', unreadOnly: 'N', instructed: '' });
  };

  // --- Data Fetching ---
  const keyForPage = (next: number) => ['memo-reports', activeTab, searchKeyword, unreadOnly, instructedFilter, next, pageUnit] as const;
  const reportsQuery = useQuery({
    queryKey: ['memo-reports', activeTab, searchKeyword, unreadOnly, instructedFilter, page, pageUnit],
    queryFn: () => {
      const params = {
        searchKeyword,
        ...(unreadOnly ? { unreadOnly: true } : {}),
        ...(instructed !== undefined ? { instructed } : {}),
        page,
        size: pageUnit,
      };
      if (activeTab === 'MY') return memoReportService.getMyReports(params);
      if (activeTab === 'RECEIVED') return memoReportService.getReceivedReports(params);
      return memoReportService.getMemoReports(params);
    },
    // 비관리자가 '전체'로 진입해 403 을 맞는 상황 자체를 만들지 않는다.
    enabled: (activeTab !== 'ALL' || isAdmin) && !awaitingPageReset,
    // 쪽·검색어를 바꾸는 동안은 이전 목록을 두되, 다른 탭의 행·건수를 이 탭의 것처럼 보이지 않게 한다.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === activeTab ? keepCachedPreviousPageData(queryClient, previous, previousQuery) : undefined,
  });
  const { data: reportsData, isPending: isListPending, isError, error, refetch, isPlaceholderData, isFetching } = reportsQuery;
  const recovering = useQueryPageClamp({
    query: reportsQuery,
    page,
    size: pageUnit,
    keyForPage,
    onPageChange: (next) => {
      setPendingResetFilterKey(null);
      updateUrl({ page: next });
    },
    enabled: (activeTab !== 'ALL' || isAdmin) && !awaitingPageReset,
  });
  if (recovering && pendingResetFilterKey !== null) {
    setPendingResetFilterKey(null);
  }

  // 받은 사람이 보고를 처음 열면 서버가 열람 시각을 남긴다. 목록의 그 행은 열기 전 값이라, 다시 읽지 않으면 방금 읽은 보고가
  // '미열람'으로 남는다. 연 행이 미열람이었고 상세에 열람 시각이 왔을 때 한 번 다시 읽는다.
  const openedRowUnread = detailTarget != null && !detailTarget.rptrInqDt;
  const detailReadAt = detail?.rptrInqDt;
  useEffect(() => {
    if (openedRowUnread && detailReadAt) void refetch();
  }, [openedRowUnread, detailReadAt, refetch]);

  const displayItems: MemoReportInfo[] = reportsData?.list ?? [];
  const totalItems = reportsData?.total ?? 0;
  const totalPages = Math.ceil(totalItems / pageUnit);
  const unreadOnPage = displayItems.filter((r) => !r.rptrInqDt).length;
  // 받은 목록이 없으면(첫 조회 중·오프라인 멈춤·실패) 총 건수도 미열람 수도 0 이 아니라 '알 수 없음'이다.
  // isLoading 이 아니라 data 로 본다 — 오프라인으로 멈춘 조회는 isLoading 이 false 다.
  const listCountsUnknown = isError || reportsData === undefined;
  const hasExtraFilter = unreadOnly || instructed !== undefined;
  const emptyMessage = searchKeyword.trim()
    ? (hasExtraFilter ? `"${searchKeyword.trim()}" 및 선택한 조건에 맞는 메모 보고가 없습니다.` : emptyResultMessage(searchKeyword, '등록된 메모 보고가 없습니다.'))
    : (hasExtraFilter ? '선택한 조건에 맞는 메모 보고가 없습니다.' : emptyResultMessage(searchKeyword, '등록된 메모 보고가 없습니다.'));
  const isEmptyRefreshing = isPlaceholderData && isFetching && displayItems.length === 0;

  const activeFilters: ActiveFilterChip[] = [];
  if (unreadOnly) {
    activeFilters.push({
      id: 'unreadOnly',
      label: '미열람만',
      onClear: () => applyListPatch({ unreadOnly: 'N' }),
    });
  }
  if (instructedFilter) {
    activeFilters.push({
      id: 'instructed',
      label: `지시: ${instructedFilter === 'Y' ? '지시 있음' : '지시 없음'}`,
      onClear: () => applyListPatch({ instructed: '' }),
    });
  }
  if (searchKeyword.trim()) {
    activeFilters.push({
      id: 'searchKeyword',
      label: `보고 제목: "${searchKeyword.trim()}"`,
      onClear: () => {
        setResetToken((prev) => prev + 1);
        applyListPatch({ searchKeyword: '' });
      },
    });
  }

  const recoveryActions: EmptyRecoveryAction[] = [];
  if (unreadOnly) {
    recoveryActions.push({
      id: 'clear-unread',
      label: '미열람만 해제',
      onClick: () => applyListPatch({ unreadOnly: 'N' }),
    });
  }
  if (instructed !== undefined) {
    recoveryActions.push({
      id: 'clear-instructed',
      label: '지시 여부 조건 해제',
      onClick: () => applyListPatch({ instructed: '' }),
    });
  }

  const detailDirty = (isEditing && (editForm.formState.isDirty || editFilesCount > 0 || clearExistingAttachment)) || instructionForm.formState.isDirty;
  const requestCloseDetail = useDirtyCloseGuard(detailDirty, closeDetail);

  const columns = buildMemoReportColumns();

  return (
    <WorkListPage
      title="메모 보고 관리"
      description={canCreate
        ? '보고를 작성하고, 수신·발신한 보고와 지시사항을 확인합니다.'
        : '수신·발신한 보고와 지시사항을 확인합니다.'}
      breadcrumbItems={[{ label: '운영 지원' }, { label: '메모 보고 관리' }]}
      filterStateKey="operation-memo-reports"
      activeFilters={activeFilters}
      // 조회 실패나 받은 값이 없을 때의 총 건수는 0 이 아니라 '알 수 없음'이다.
      totalCount={listCountsUnknown ? undefined : totalItems}
      actions={canCreate ? (
        <Button size="sm" onClick={() => composeModalRef.current?.openCompose()} className="gap-2">보고 작성</Button>
      ) : undefined}
      navigation={(
        <TabList className={SEGMENT_LIST_CLASS} aria-label="메모 보고 구분">
          {TABS.filter((tab) => tab !== 'ALL' || isAdmin).map((tab) => (
            <Tab
              key={tab}
              id={`memo-report-tab-${tab}`}
              selected={activeTab === tab}
              aria-controls="memo-report-tabpanel"
              className={segmentItemClass(activeTab === tab)}
              onClick={() => handleTabChange(tab)}
            >
              {TAB_LABELS[tab]}
            </Tab>
          ))}
        </TabList>
      )}
      filter={(
        <KeywordFilter
          label="보고 제목"
          placeholder="보고 제목으로 검색"
          value={searchKeyword}
          resetToken={resetToken}
          inputRef={keywordInputRef}
          clearable
          resetOnEscape
          showDraftNotice
          onSearch={handleSearchChange}
          onReset={handleResetFilters}
          leading={(
            <div className="flex flex-wrap items-center gap-2">
              <div role="group" aria-label="지시 여부" className={SEGMENT_LIST_CLASS}>
                {([['', '전체'], ['Y', '지시 있음'], ['N', '지시 없음']] as const).map(([value, label]) => (
                  <button
                    key={value || 'all'}
                    type="button"
                    aria-pressed={instructedFilter === value}
                    className={segmentItemClass(instructedFilter === value)}
                    onClick={() => applyListPatch({ instructed: value })}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <FilterToggle
                label="미열람만"
                checked={unreadOnly}
                onCheckedChange={(checked) => applyListPatch({ unreadOnly: checked ? 'Y' : 'N' })}
              />
            </div>
          )}
        />
      )}
      toolbarActions={listCountsUnknown ? undefined : (
        <span className="text-[length:var(--font-size-body)] text-muted-foreground">
          현재 페이지 미열람 <span className="font-bold text-foreground">{unreadOnPage}</span>건
          <span className="ml-2 text-xs">(수신자가 처음 열람한 시각을 기록합니다)</span>
        </span>
      )}
    >
      <TabPanel id="memo-report-tabpanel" aria-labelledby={`memo-report-tab-${activeTab}`}>
        <StandardDataTable
          accessibleLabel="메모 보고 목록"
          columns={columns}
          data={displayItems}
          loading={isListPending || recovering || awaitingPageReset}
          refreshing={(isPlaceholderData && isFetching) || awaitingPageReset}
          error={isError ? (error as Error) : null}
          onRetry={() => refetch()}
          emptyMessage={emptyMessage}
          onRowClick={openDetail}
          rowActionLabel={(report) => `${report.rptTtl || `${report.memoRptSn}번`} 보고 열기`}
          rowActionText="보고 열기"
          keyField="memoRptSn"
          pagination={{
            currentPage: page,
            totalPages: totalPages,
            // totalCount 는 셸 툴바가 소유한다(표 하단 중복 표기 방지).
            pageSize: pageUnit,
            onPageChange: (p) => {
              setPendingResetFilterKey(null);
              updateUrl({ page: p });
            },
            // 페이지당 건수는 URL 계약 밖의 화면 상태다 — 바꾸면 1페이지로 되돌린다.
            onPageSizeChange: (size) => applyListPatch({ pageUnit: size }),
            pageSizeOptions: PAGE_SIZE_OPTIONS,
          }}
        />
        {!isListPending && !recovering && !awaitingPageReset && !isError && !isEmptyRefreshing && displayItems.length === 0 && (Boolean(searchKeyword.trim()) || hasExtraFilter) && (
          <EmptyRecoveryBar
            actions={recoveryActions}
            onResetAll={handleResetFilters}
            focusTargetRef={keywordInputRef}
          />
        )}
      </TabPanel>

      {detailTarget !== null && (
        <StandardModal
          isOpen
          onClose={requestCloseDetail}
          closeDisabled={isEditPending || isSavingInstruction || isDeletePending}
          title={detail?.rptTtl || detailTarget.rptTtl || `${detailTarget.memoRptSn}번 보고`}
          maxWidth="2xl"
          footer={
            <div className="flex w-full gap-2">
              {/*
                서버는 기본 기능 권한과 작성자/대행 권한을 함께 판정한다.
                수정·삭제는 서로 다른 권한이므로 각각의 capability만 사용한다.
              */}
              {detail?.editable ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={openEdit}
                  disabled={isEditing || isEditPending || isLoadingLatest || isDeletePending}
                  className="flex-1"
                >
                  수정
                </Button>
              ) : null}
              {detail?.deletable ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => { void handleDeleteReport(); }}
                  disabled={isEditing || isDeletePending}
                  aria-busy={isDeletePending || undefined}
                  className="flex-1 text-destructive-emphasis hover:bg-destructive/10 hover:text-destructive-emphasis"
                >
                  {isDeletePending ? '삭제 중…' : '삭제'}
                </Button>
              ) : null}
              <Button type="button" variant="outline" onClick={requestCloseDetail} className="flex-1">
                닫기
              </Button>
            </div>
          }
        >
          {!detail && (detailError || (fetchedDetail && fetchedDetail.memoRptSn !== detailTarget.memoRptSn)) ? (
            <div className="space-y-3 py-4">
              <p className="text-sm font-medium text-destructive-emphasis">보고를 불러오지 못했습니다.</p>
              <Button type="button" variant="outline" size="sm" onClick={() => void refetchDetail()}>
                다시 시도
              </Button>
            </div>
          ) : !detail ? (
            <p className="py-6 text-sm text-muted-foreground">불러오는 중…</p>
          ) : (
            <div className="space-y-6 py-2">
              <MemoReportInstructionNotice
                attachmentRestriction={attachmentRestriction}
                instructionRecovery={instructionRecovery}
                latestError={latestError}
                detailError={detailError}
                canInstruct={canInstruct(detail)}
                hasInstructionSnapshot={hasInstructionSnapshot}
                isLoadingLatest={isLoadingLatest}
                isSavingInstruction={isSavingInstruction}
                onReloadLatest={() => void handleReloadLatest('instruction')}
                onConfirmReviewed={confirmInstructionReviewed}
              />
              <MemoReportDetailMetadata detail={detail} />

              <section aria-labelledby="memo-report-body-heading" className="space-y-2">
                <h3 id="memo-report-body-heading" className="text-sm font-bold text-foreground">보고 내용</h3>
                {isEditing ? (
                  /*
                    수정은 제목·내용만 다룬다 — 등록 뒤 수신자는 고정이며, 이 경로의 주 용도는
                    오타 정정이다. rptrId 는 상세에서 읽어 그대로 되돌려 보낸다(서버 update 가
                    전체 치환이라 보내지 않으면 지워진다).
                  */
                  <Form {...editForm}>
                    <form onSubmit={submitEdit} noValidate className="space-y-4">
                      {showEditConflictBanner ? (
                        <div role="alert" className="space-y-2 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm">
                          <p className="font-medium text-destructive-emphasis">
                            {editReloadFailed
                              ? '최신 내용을 불러오지 못해 저장을 잠시 막았습니다. 작성 중인 내용은 유지되며, 다시 불러온 뒤 계속해 주세요.'
                              : !detail.editable
                                ? '지시사항이 등록되어 더 이상 수정할 수 없습니다. 작성 중인 내용을 복사할 수 있도록 유지했습니다.'
                                : unreviewedBackgroundChange
                                  ? '편집 중 서버 내용이 변경되었습니다. 최신 내용을 확인한 뒤 계속 수정하거나 되돌려 주세요.'
                                  : '다른 사용자가 먼저 수정했습니다. 작성 중인 제목·내용·첨부는 유지되며, 다시 저장하면 최신 버전에 반영됩니다.'}
                          </p>
                          {conflictClearResetNotice ? (
                            <p className="text-xs font-medium text-destructive-emphasis">
                              다른 사용자가 첨부파일을 변경하여 기존 첨부 해제 선택을 초기화했습니다. 최신 첨부를 확인한 뒤 필요하면 다시 해제해 주세요.
                            </p>
                          ) : null}
                          {editReloadFailed ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={isEditPending || isLoadingLatest}
                              onClick={() => { void handleReloadLatest('edit'); }}
                            >
                              {isLoadingLatest ? '불러오는 중…' : '최신 내용 다시 불러오기'}
                            </Button>
                          ) : (
                            <>
                              <div className="rounded border border-border bg-card p-2 text-xs text-muted-foreground space-y-1">
                                <p className="font-semibold text-foreground">최신 서버 제목: {detail.rptTtl || '(제목 없음)'}</p>
                                <p className="whitespace-pre-wrap">{detail.rptCn || '내용이 없습니다.'}</p>
                              </div>
                              {attachmentReplaceRequiresConfirm && detail.editable ? (
                                <div className="space-y-2 rounded border border-destructive/30 bg-card p-2 text-xs">
                                  <p className="font-medium text-destructive-emphasis">
                                    다른 사용자가 첨부파일을 변경했습니다. 선택한 새 첨부파일로 최신 첨부를 교체할지 확인하거나 새 첨부를 취소해 주세요.
                                  </p>
                                  <div className="flex flex-wrap gap-2">
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      disabled={isEditPending || isLoadingLatest}
                                      onClick={() => {
                                        updateEditAttachmentConfirmedSn(currentServerAtchSn);
                                      }}
                                    >
                                      새 첨부로 교체 확인
                                    </Button>
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      disabled={isEditPending || isLoadingLatest}
                                      onClick={clearSelectedNewFiles}
                                    >
                                      선택한 새 첨부 취소
                                    </Button>
                                  </div>
                                </div>
                              ) : null}
                              <div className="flex flex-wrap gap-2">
                                {unreviewedBackgroundChange && detail.editable ? (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    disabled={isEditPending || isLoadingLatest}
                                    onClick={() => {
                                      setEditConflictTriggered(true);
                                      updateConflictAcknowledgedVersion(detail.version ?? null);
                                    }}
                                  >
                                    최신 버전 기준으로 계속 수정
                                  </Button>
                                ) : null}
                                {detail.editable ? (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    disabled={isEditPending || isLoadingLatest}
                                    onClick={() => {
                                      resetEditAttachments();
                                      setEditBaseline({
                                        reportSn: detail.memoRptSn,
                                        version: detail.version,
                                        atchFileSn: detail.atchFileSn ?? null,
                                        rptTtl: detail.rptTtl ?? '',
                                        rptCn: detail.rptCn ?? '',
                                      });
                                      setEditReloadFailed(false);
                                      setEditConflictTriggered(false);
                                      updateConflictAcknowledgedVersion(undefined);
                                      updateEditAttachmentConfirmedSn(undefined);
                                      editForm.reset({
                                        rptTtl: detail.rptTtl ?? '',
                                        rptCn: detail.rptCn ?? '',
                                        rptrId: detail.rptrId ?? '',
                                      });
                                    }}
                                  >
                                    최신 내용으로 되돌리기
                                  </Button>
                                ) : null}
                              </div>
                            </>
                          )}
                        </div>
                      ) : null}
                      <FormErrorSummary labels={COMPOSE_LABELS} onNavigate={editForm.focusError} />
                      <ShadcnFormField
                        control={editForm.control}
                        name="rptTtl"
                        required
                        render={({ field }) => (
                          <FormItem className="space-y-2">
                            <FormLabel className="text-sm font-bold text-foreground">제목</FormLabel>
                            <FormControl>
                              <Input {...field} maxLength={100} disabled={isEditPending} />
                            </FormControl>
                            <FormMessage className="text-xs font-bold text-destructive-emphasis" />
                          </FormItem>
                        )}
                      />
                      <ShadcnFormField
                        control={editForm.control}
                        name="rptrId"
                        render={({ field }) => (
                          <FormItem className="space-y-0">
                            <FormControl>
                              <input type="hidden" {...field} />
                            </FormControl>
                          </FormItem>
                        )}
                      />
                      <ShadcnFormField
                        control={editForm.control}
                        name="rptCn"
                        required
                        render={({ field }) => (
                          <FormItem className="space-y-2">
                            <FormLabel className="text-sm font-bold text-foreground">내용</FormLabel>
                            <FormControl>
                              <textarea
                                {...field}
                                maxLength={4000}
                                disabled={isEditPending}
                                className="w-full min-h-[160px] rounded-md border border-input bg-muted/40 p-4 text-sm outline-none focus:bg-card focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden transition-all resize-y"
                              />
                            </FormControl>
                            <FormMessage className="text-xs font-bold text-destructive-emphasis" />
                          </FormItem>
                        )}
                      />
                      {detail.atchFileSn != null ? (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/30 px-3 py-2">
                          <span className="text-xs text-muted-foreground">
                            {clearExistingAttachment
                              ? '저장 시 기존 첨부파일을 해제합니다.'
                              : `현재 첨부파일 ${detail.attachments?.length ?? 1}건이 연결되어 있습니다.`}
                          </span>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={isEditPending}
                            onClick={() => {
                              setConflictClearResetNotice(false);
                              setClearAttachmentTarget(clearExistingAttachment ? null : (detail.atchFileSn ?? null));
                            }}
                          >
                            {clearExistingAttachment ? '기존 첨부 유지' : '기존 첨부 해제'}
                          </Button>
                        </div>
                      ) : null}
                      {canUploadAttachments ? (
                        <div className="space-y-2">
                          <span className="text-sm font-bold text-foreground">
                            {detail.atchFileSn != null ? '새 첨부파일로 교체' : '첨부파일 추가'}
                          </span>
                          <StandardFileUploader
                            key={editUploaderKey}
                            disabled={isEditPending}
                            onFilesChange={handleEditFilesChange}
                          />
                          <p className="text-xs text-muted-foreground">
                            새 파일을 선택하면 저장 시 기존 첨부 대신 올라갑니다.
                          </p>
                        </div>
                      ) : null}
                      <div className="flex justify-end gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={cancelEdit}
                          disabled={isEditPending}
                        >
                          취소
                        </Button>
                        <Button type="submit" size="sm" disabled={isEditPending || isLoadingLatest || editReloadFailed || !detail.editable || unreviewedBackgroundChange || attachmentReplaceRequiresConfirm} aria-busy={isEditPending || undefined}>
                          {isEditPending ? '저장 중…' : '저장'}
                        </Button>
                      </div>
                    </form>
                  </Form>
                ) : (
                  <p className="whitespace-pre-wrap rounded-md border border-border p-4 text-sm text-foreground">
                    {detail?.rptCn || '내용이 없습니다.'}
                  </p>
                )}
              </section>

              <MemoReportAttachmentsSection
                detail={detail}
                canDownloadAttachments={canDownloadAttachments}
                downloadingFile={downloadingFile}
                onDownloadAttachment={(file) => void downloadAttachment(file)}
              />

              <section aria-labelledby="memo-report-instruction-heading" className="space-y-2">
                <h3 id="memo-report-instruction-heading" className="text-sm font-bold text-foreground">지시사항</h3>
                {detail?.drctnMttr ? (
                  <>
                    <p className="whitespace-pre-wrap rounded-md border border-border p-4 text-sm text-foreground">
                      {detail.drctnMttr}
                    </p>
                    {/* [2026-09-26 DIP B4 P9] 지시는 그때의 본문을 두고 내린 것이라, 달린 뒤에는 서버가 본문 수정을 막는다(409). */}
                    <p className="text-xs text-muted-foreground">지시가 달린 보고는 고칠 수 없습니다. 내용을 바꾸려면 새 보고로 올려 주세요.</p>
                  </>
                ) : (
                  <p className="rounded-md border border-dashed border-border p-4 text-sm text-muted-foreground">
                    등록된 지시사항이 없습니다.
                  </p>
                )}

                {/*
                  [2026-08-28] 지시사항 등록 배선. 서버는 PATCH /{sn}/instr-cn 을 갖췄고
                  프런트 서비스에도 updateDrctMatter 가 있었는데 호출부가 0건이었다 — 화면은
                  '남기는 기능은 아직 제공되지 않습니다' 라고 고지만 했다.
                  [2026-09-25 DIP I7] 지시는 수신자만 남긴다(2026-10-16 GAP-MEMO-001 — 관리자 우회 없음).
                  작성자·관리자에게는 입력을 보이지 않는다 — 보여 주면 누를 때마다 403 이 나는 죽은 어포던스가 된다.
                */}
                {(canInstruct(detail) || attachmentRestriction) && (
                <Form {...instructionForm}>
                  <form onSubmit={submitInstruction} noValidate className="space-y-2">
                    <p className="text-xs text-muted-foreground">저장할 때 지금 표시된 본문과 첨부가 변경되지 않았는지 확인합니다.</p>
                    <FormErrorSummary labels={INSTRUCTION_LABELS} onNavigate={instructionForm.focusError} />
                    <ShadcnFormField
                      control={instructionForm.control}
                      name="drctnMttr"
                      required
                      render={({ field }) => (
                        <FormItem className="space-y-2">
                          <FormLabel className="text-sm font-bold text-foreground">
                            {detail?.drctnMttr ? '지시사항 다시 남기기' : '지시사항 남기기'}
                          </FormLabel>
                          <FormControl>
                            <textarea
                              {...field}
                              maxLength={4000}
                              readOnly={!!attachmentRestriction}
                              placeholder="이 보고에 대한 지시사항을 입력하세요."
                              className="w-full min-h-[100px] rounded-md border border-input bg-muted/40 p-3 text-sm outline-none focus:bg-card focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden transition-all resize-y"
                            />
                          </FormControl>
                          <FormMessage className="text-xs font-bold text-destructive-emphasis" />
                        </FormItem>
                      )}
                    />
                    <div className="flex justify-end">
                      <Button
                        type="submit"
                        size="sm"
                        disabled={isSavingInstruction || instructionBlocked}
                        aria-busy={isSavingInstruction || undefined}
                      >
                        {isSavingInstruction ? '저장 중…' : detail?.drctnMttr ? '지시사항 바꾸기' : '지시사항 등록'}
                      </Button>
                    </div>
                  </form>
                </Form>
                )}
              </section>
            </div>
          )}
        </StandardModal>
      )}

      {canCreate && (
        <MemoReportComposeModal
          ref={composeModalRef}
          canUploadAttachments={canUploadAttachments}
          onCreated={async () => {
            handleTabChange('MY');
            await refreshMemoReportList();
          }}
        />
      )}
    </WorkListPage>
  );
}
