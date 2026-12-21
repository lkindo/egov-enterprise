'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { memoReportService, MemoReportInfo } from '@/services/business/memoreport/memoReportService';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { WorkListPage } from '@/app/components/patterns/work-list-page';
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
import { isConflictError, keepPreviousPageData } from '@/lib/query/list-query-defaults';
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
  const editingRef = useRef(false);
  const [isEditPending, setEditPending] = useState(false);
  const editFilesRef = useRef<File[]>([]);
  const editFilesGenerationRef = useRef(0);
  const [editUploaderKey, setEditUploaderKey] = useState(0);
  const uploadedEditBundleRef = useRef<{ files: File[]; atchFileSn: number } | null>(null);
  const [clearExistingAttachment, setClearExistingAttachment] = useState(false);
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

  const resetEditAttachments = useCallback(() => {
    editFilesGenerationRef.current += 1;
    editFilesRef.current = [];
    uploadedEditBundleRef.current = null;
    setClearExistingAttachment(false);
    setEditUploaderKey((prev) => prev + 1);
  }, [setClearExistingAttachment, setEditUploaderKey]);

  const handleEditFilesChange = useCallback((files: File[]) => {
    editFilesGenerationRef.current += 1;
    editFilesRef.current = files;
  }, []);

  const resetFormState = useCallback(() => {
    setSavingInstruction(false);
    resetEditAttachments();
    setIsEditing(false);
    resetEditForm({ rptTtl: '', rptCn: '', rptrId: '' });
    resetInstructionForm({ drctnMttr: '' });
  }, [resetEditAttachments, resetEditForm, resetInstructionForm]);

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

  const openEdit = () => {
    if (editingRef.current || deleteReportRef.current || detail == null) return;
    resetEditAttachments();
    editForm.reset({
      rptTtl: detail.rptTtl ?? '',
      rptCn: detail.rptCn ?? '',
      rptrId: detail.rptrId ?? '',
    });
    setIsEditing(true);
  };

  const cancelEdit = () => {
    resetEditAttachments();
    setIsEditing(false);
  };

  const submitEdit = (event: React.FormEvent<HTMLFormElement>) => {
    void editForm.handleSubmit(async (values) => {
    if (editingRef.current || detailTarget == null || detail == null) return;
    editingRef.current = true;
    const session = detailSession.current;
    const scope = detailScope;
    setEditPending(true);
    try {
      const files = editFilesRef.current;
      let atchFileSn: number | undefined = clearExistingAttachment ? undefined : (detail.atchFileSn ?? undefined);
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
            if (isCurrentDetail(session, scope)) {
              toast(extractErrorMessage(error, '첨부파일을 올리지 못했습니다.'), 'error');
            }
            return;
          }
          if (!isCurrentDetail(session, scope)) return;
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
      resetEditAttachments();
      if (!isCurrentDetail(session, scope)) return;
      toast('보고를 수정했습니다.', 'success');
      setIsEditing(false);
      const refreshed = await refetchDetail();
      if (isCurrentDetail(session, scope) && refreshed.data?.memoRptSn === detailTarget.memoRptSn && !refreshed.error) {
        setDetailSnapshot({ scope, report: refreshed.data });
      }
      await refetch();
    } catch (error: unknown) {
      if (isConflictError(error)) {
        const refreshed = await refetchDetail();
        if (!isCurrentDetail(session, scope)) return;
        const synced = refreshed.data?.memoRptSn === detailTarget.memoRptSn && !refreshed.error;
        if (synced && refreshed.data) {
          setDetailSnapshot({ scope, report: refreshed.data });
          setIsEditing(false);
          resetEditAttachments();
        }
        void refetch();
        toast(
          extractErrorMessage(
            error,
            synced
              ? '다른 사용자가 먼저 수정했거나 지시사항이 등록되었습니다. 최신 내용을 다시 불러왔습니다.'
              : '다른 사용자가 먼저 수정했거나 지시사항이 등록되었습니다. 최신 내용을 다시 불러오지 못해 수정 내용을 유지했습니다.',
          ),
          'error',
        );
      } else if (!editForm.applyServerErrors(error)) {
        toast('보고를 수정하지 못했습니다. 입력 내용은 유지됩니다.', 'error');
      }
    } finally {
      editingRef.current = false;
      setEditPending(false);
    }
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
      void queryClient.invalidateQueries({ queryKey: ['memo-reports'] });
      if (!isCurrentDetail(session, scope)) return;
      toast('보고를 삭제했습니다.', 'success');
      closeDetail();
    } catch (error: unknown) {
      if (isConflictError(error)) void queryClient.invalidateQueries({ queryKey: ['memo-reports'] });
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
      if (!isCurrentDetail(session, scope)) return;
      toast(previous ? '지시사항을 바꿨습니다.' : '지시사항을 등록했습니다.', 'success');
      instructionForm.reset({ drctnMttr: '' });
      const refreshed = await refetchDetail();
      if (isCurrentDetail(session, scope) && refreshed.data?.memoRptSn === reportId && !refreshed.error) {
        setDetailSnapshot({ scope, report: refreshed.data });
      }
    } catch (error: unknown) {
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

  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  // [2026-09-26 DIP C9] 검색어는 `조회`/Enter 로 적용된 값이다(카탈로그 G2). 종전에는 타이핑을 디바운스해 조회했다.
  const [searchKeyword, setSearchKeyword] = useState('');

  const handleTabChange = (tab: ReportTab) => updateUrl({ tab, page: 1 });

  const handleSearchChange = (value: string) => {
    setSearchKeyword(value);
    // 3페이지에서 검색해 빈 화면이 되는 것을 막는다.
    if (page !== 1) updateUrl({ page: 1 });
  };

  // --- Data Fetching ---
  const { data: reportsData, isPending: isListPending, isError, error, refetch, isPlaceholderData, isFetching } = useQuery({
    queryKey: ['memo-reports', activeTab, searchKeyword, page, pageSize],
    queryFn: () => {
      const params = { searchKeyword, page, size: pageSize };
      if (activeTab === 'MY') return memoReportService.getMyReports(params);
      if (activeTab === 'RECEIVED') return memoReportService.getReceivedReports(params);
      return memoReportService.getMemoReports(params);
    },
    // 비관리자가 '전체'로 진입해 403 을 맞는 상황 자체를 만들지 않는다.
    enabled: activeTab !== 'ALL' || isAdmin,
    // 쪽·검색어를 바꾸는 동안은 이전 목록을 두되, 다른 탭의 행·건수를 이 탭의 것처럼 보이지 않게 한다.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === activeTab ? keepPreviousPageData(previous) : undefined,
  });

  // 받은 사람이 보고를 처음 열면 서버가 열람 시각을 남긴다. 목록의 그 행은 열기 전 값이라, 다시 읽지 않으면 방금 읽은 보고가
  // '미열람'으로 남는다. 연 행이 미열람이었고 상세에 열람 시각이 왔을 때 한 번 다시 읽는다.
  const openedRowUnread = detailTarget != null && !detailTarget.rptrInqDt;
  const detailReadAt = detail?.rptrInqDt;
  useEffect(() => {
    if (openedRowUnread && detailReadAt) void refetch();
  }, [openedRowUnread, detailReadAt, refetch]);

  const displayItems: MemoReportInfo[] = reportsData?.list ?? [];
  const totalItems = reportsData?.total ?? 0;
  const totalPages = Math.ceil(totalItems / pageSize);
  const unreadOnPage = displayItems.filter((r) => !r.rptrInqDt).length;
  // [2026-11-08 화면 용어 원장 후속] 받은 목록이 없으면(첫 조회 중·오프라인 멈춤·실패) 총 건수도 미열람 수도 0 이 아니라 '알 수 없음'이다.
  //   isLoading 이 아니라 data 로 본다 — 오프라인으로 멈춘 조회는 isLoading 이 false 다.
  const listCountsUnknown = isError || reportsData === undefined;

  const detailDirty = (isEditing && editForm.formState.isDirty) || instructionForm.formState.isDirty;
  const requestCloseDetail = useDirtyCloseGuard(detailDirty, closeDetail);

  const columns = buildMemoReportColumns(page, pageSize);

  return (
    <WorkListPage
      title="메모 보고 관리"
      description={canCreate
        ? '보고를 작성하고, 수신·발신한 보고와 지시사항을 확인합니다.'
        : '수신·발신한 보고와 지시사항을 확인합니다.'}
      breadcrumbItems={[{ label: '운영 지원' }, { label: '메모 보고 관리' }]}
      filterStateKey="operation-memo-reports"
      // 조회 실패나 받은 값이 없을 때의 총 건수는 0 이 아니라 '알 수 없음'이다.
      totalCount={listCountsUnknown ? undefined : totalItems}
      actions={
        <>
        {canCreate && (
          <Button size="sm" onClick={() => composeModalRef.current?.openCompose()} className="gap-2">보고 작성</Button>
        )}
        {/* 탭은 조회 조건이 아니라 조회 범위 전환이라 헤더에 둔다(수신함·발신함·전체). */}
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
        </>
      }
      filter={
        /*
          [2026-08-29] '작성자' 축을 걷는다. 서버의 검색 술어는 제목뿐이다 —
          관리자 목록은 `rptTtl LIKE`(MemoReportRepository.searchByTitle), 발신함·수신함은
          이번에 추가한 `findBy…AndRptTtlContaining` 이다. 게다가 MemoReportMapper 가
          wrterNm·rptrNm 을 ignore 해 DTO 의 작성자명 자체가 null 이라, 작성자 축은 만들
          데이터도 없다.
        */
        <KeywordFilter
          label="보고 제목"
          placeholder="보고 제목으로 검색"
          value={searchKeyword}
          onSearch={handleSearchChange}
        />
      }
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
          loading={isListPending}
          refreshing={isPlaceholderData && isFetching}
          error={isError ? (error as Error) : null}
          onRetry={() => refetch()}
          emptyMessage={emptyResultMessage(searchKeyword, '등록된 메모 보고가 없습니다.')}
          onRowClick={openDetail}
          rowActionLabel={(report) => `${report.rptTtl || `${report.memoRptSn}번`} 보고 열기`}
          rowActionText="보고 열기"
          keyField="memoRptSn"
          pagination={{
            currentPage: page,
            totalPages: totalPages,
            // totalCount 는 셸 툴바가 소유한다(표 하단 중복 표기 방지).
            pageSize,
            onPageChange: (p) => updateUrl({ page: p }),
            // 페이지당 건수는 URL 계약 밖의 화면 상태다 — 바꾸면 1페이지로 되돌린다.
            onPageSizeChange: (size) => { setPageSize(size); updateUrl({ page: 1 }); },
            pageSizeOptions: PAGE_SIZE_OPTIONS,
          }}
        />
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
                  disabled={isEditing || isDeletePending}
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
                onReloadLatest={() => void reloadLatest()}
                onConfirmReviewed={() => setInstructionRecovery(null)}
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
                            onClick={() => setClearExistingAttachment((prev) => !prev)}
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
                        <Button type="submit" size="sm" disabled={isEditPending} aria-busy={isEditPending || undefined}>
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
            await refetch();
          }}
        />
      )}
    </WorkListPage>
  );
}
