'use client';

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { FilterSelect } from '@/app/components/patterns/filter-select';
import { Textarea } from '@/components/ui/textarea';
import { FormErrorSummary } from '@/components/ui/form';
import { Check, Copy, MessageSquareReply, PencilLine, Plus, Printer, Trash2, X } from 'lucide-react';
import { useToast } from '@/app/components/ui/toast';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { useManualFormValidation } from '@/hooks/useManualFormValidation';
import { useUnsavedChanges } from '@/contexts/UnsavedChangesContext';
import { useAuth } from '@/contexts/AuthContext';
import {
  SANCTION_STATUS,
  type InformalSanctionDto,
  type SanctionStatusCode,
} from '@/services/business/user/approval/ApprovalUserService';
import { usePageClamp } from '@/lib/hooks/use-page-clamp';
import { MasterDetailPage } from '@/app/components/patterns/master-detail-page';
import { TabPanel } from '@/app/components/ui/standard-tabs';
import { EmptyRecoveryBar, type EmptyRecoveryAction } from '@/app/components/patterns/empty-recovery-bar';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { ResultSort } from '@/app/components/patterns/result-sort';
import { PeriodFilter, EMPTY_PERIOD, hasAppliedPeriod, type PeriodValue } from '@/app/components/patterns/period-filter';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { ApprovalDraftDialog } from './ApprovalDraftDialog';
import { ApprovalHubNavigation, ApprovalHubToolbar } from './ApprovalHubNavigation';
import { ApprovalQueueList } from './ApprovalQueueList';
import { ApprovalDetailNotices, ApprovalDocumentView } from './ApprovalDocumentSections';
import { ApprovalPrintDocument } from './ApprovalPrintDocument';
import { useApprovalPrint } from './useApprovalPrint';
import { APPROVAL_UNDO_MS } from './approval-undo-queue';
import { useApprovalUndoQueue } from './useApprovalUndoQueue';
import { useApprovalFocusMode } from './useApprovalFocusMode';
import { useApprovalBulkSelection } from './useApprovalBulkSelection';
import { useApprovalDocumentActions } from './useApprovalDocumentActions';
import { APPROVAL_DECISION_LABELS, approvalDecisionSchema } from './approval-decision-schema';
import {
  approvalKeys,
  approvalMutationOptions,
  approvalQueryOptions,
  type ApprovalTab,
} from '@/queries/approval-query-options';
import { keepCachedPreviousPageData } from '@/lib/query/list-query-defaults';
import { canPermission } from '@/lib/auth/permissions';
import { getAuthorizationRequestEpoch } from '@/lib/auth/authorization-state';
import { linkedTab } from './approval-tabs';
import { documentLabel, isAgreementStage } from './approval-decision';
import {
  APPROVAL_QUEUE_PANEL_ID,
  EMPTY_APPROVALS,
  EMPTY_MESSAGES,
  PAGE_SIZE,
  STATUS_FILTER_OPTIONS,
  NO_QUEUED,
  approvalTabId,
  isReadOnlyReference,
  linkedDocument,
  sanctionKey,
  type ApprovalPendingAction,
  type QueuedApproval,
} from './approval-hub-model';

const EMPTY_QUEUED_DOCS: Record<number, QueuedApproval> = {};

const TAB_LABELS: Record<ApprovalTab, string> = {
  PENDING: '대기 중인 결재',
  SUBMITTED: '내가 올린 결재',
  PROCESSED: '내가 처리한 결재',
  REFERENCED: '참조된 결재',
};

type Navigate = ReturnType<typeof useUnsavedChanges>;

/**
 * 결재 허브의 대기열 — 탭·페이지·조회 조건·고른 문서, 알림 링크, 목록·상세 질의(2026-10-18 허브 분해 때 허브 안에서 나눴다 —
 * 상태·질의·판정 그대로). 탭·조건·페이지를 옮기는 일은 작성 중 의견 확인(navigate)을 거치고 처리 결정을 비운다(resetDecision).
 */
function useApprovalQueue({
  queryClient,
  navigate,
  resetDecision,
  pendingActionRef,
  rejectReason,
  opinionDocument,
  setRejectReason,
  setOpinionDocument,
  canReadApprovals,
  authKey,
  authScopeKey,
}: {
  queryClient: QueryClient;
  navigate: Navigate;
  resetDecision: () => void;
  pendingActionRef: MutableRefObject<boolean>;
  rejectReason: string;
  opinionDocument: InformalSanctionDto | null;
  setRejectReason: (reason: string) => void;
  setOpinionDocument: (item: InformalSanctionDto | null) => void;
  canReadApprovals: boolean;
  authKey: string;
  authScopeKey: string;
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const tabParam = linkedTab(searchParams?.get('tab') ?? null);
  const docParam = linkedDocument(searchParams?.get('doc') ?? null);
  const [activeTab, setActiveTab] = useState<ApprovalTab>(tabParam ?? 'PENDING');
  const [page, setPage] = useState(1);
  // [2026-09-26 DIP B5 F4] 제목·요청일 기간·문서 상태로 좁힌다. 조건은 서버가 적용한다.
  const [keyword, setKeyword] = useState('');
  const [period, setPeriod] = useState<PeriodValue>(EMPTY_PERIOD);
  const [statusFilter, setStatusFilter] = useState<'' | SanctionStatusCode>('');
  // [Wave 4 GAP-UI-001] 결재번호 정렬 — 서버가 목록 전체를 정렬한다(결재번호만 받는다). 비우면 최신 결재번호 순이다.
  const [sortDir, setSortDir] = useState<'' | 'asc' | 'desc'>('');
  const [selectedItemId, setSelectedItemId] = useState<string | null>(docParam);
  // 알림으로 연 문서. 목록의 현재 페이지에 없어도 상세를 연다.
  const [linkedId, setLinkedId] = useState<string | null>(docParam);
  const [appliedLink, setAppliedLink] = useState(`${tabParam}|${docParam}`);
  const [prevAuthKey, setPrevAuthKey] = useState(authKey);
  const [bulkSelected, setBulkSelected] = useState<string[]>([]);
  const [now] = useState(() => Date.now());
  if (prevAuthKey !== authKey) {
    setPrevAuthKey(authKey);
    setSelectedItemId(null);
    setLinkedId(null);
    setBulkSelected([]);
    setRejectReason('');
    setOpinionDocument(null);
  }
  if (appliedLink !== `${tabParam}|${docParam}`) {
    // 같은 화면에서 다른 알림을 눌렀을 때. 렌더 중 상태 조정이라 effect 로 한 번 더 그리지 않는다.
    setAppliedLink(`${tabParam}|${docParam}`);
    if (tabParam) setActiveTab(tabParam);
    if (docParam) { setSelectedItemId(docParam); setLinkedId(docParam); setPage(1); }
    // 작성 중 의견이 있었다면 이동 전에 '변경 버리고 이동' 을 이미 확인받았다. 의견을 그대로 두면 그 문서가 계속
    // 선택되어 링크 문서가 열리지 않는다.
    if (tabParam || docParam) { setRejectReason(''); setOpinionDocument(null); }
  }

  /*
    알림 링크는 연 뒤 주소에서 지운다. 주소가 그대로면 같은 링크(예: 같은 문서의 재알림)를 다시 눌러도 주소가 바뀌지
    않아 아무 일도 일어나지 않았다 — 다른 탭·문서로 옮겨 가 있었어도 그 자리에 머물렀다. 처음 연 뒤의 링크는
    그 문서와 목록을 다시 읽는다(알림이 왔다는 것은 무언가 바뀌었다는 뜻이다).
    useRouter 는 미저장 변경 보호를 거쳐 작성 중 의견이 있으면 이동 확인을 한 번 더 띄운다 — 주소만 고치는 history API 를
    쓴다(App Router 가 useSearchParams 와 맞춘다).
  */
  const linkRunRef = useRef(false);
  useEffect(() => {
    const first = !linkRunRef.current;
    linkRunRef.current = true;
    if (!tabParam && !docParam) return;
    if (!first) void queryClient.invalidateQueries({ queryKey: approvalKeys.all });
    window.history.replaceState(null, '', pathname || '/approvals');
  }, [tabParam, docParam, pathname, queryClient]);

  const listFilters = {
    ...(keyword ? { keyword } : {}),
    ...(hasAppliedPeriod(period) ? { fromYmd: period.from.replace(/-/g, ''), toYmd: period.to.replace(/-/g, '') } : {}),
    ...(activeTab !== 'PENDING' && statusFilter ? { status: statusFilter } : {}),
    ...(sortDir ? { sortDir } : {}),
  };
  // 정렬은 조건이 아니다 — 빈 목록 문구가 '조건에 맞는 문서가 없다' 로 바뀌지 않게 센 수에서 뺀다.
  const hasListFilter = Object.keys(listFilters).some((key) => key !== 'sortDir');
  const { data: approvalData, dataUpdatedAt, isPending: isLoading, isFetching, isPlaceholderData, error: approvalsError, refetch: refetchApprovals } = useQuery({
    ...approvalQueryOptions.list(activeTab, { page, size: PAGE_SIZE, ...listFilters }, authScopeKey),
    enabled: canReadApprovals,
    // 쪽·조건을 바꾸는 동안은 이전 목록을 두되, 다른 결재함·다른 인증 주체의 문서와 건수를 보이지 않게 한다.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[approvalKeys.lists().length] === activeTab
      && previousQuery?.queryKey[previousQuery.queryKey.length - 1] === authScopeKey
        ? keepCachedPreviousPageData(queryClient, previous, previousQuery)
        : undefined,
  });
  // 대기 탭의 건수 배지 — 조건과 무관한 전체 대기 건수다. 처리하면 목록 무효화와 함께 다시 읽힌다.
  const { data: pendingTotal } = useQuery({
    ...approvalQueryOptions.list('PENDING', { page: 1, size: 1 }, authScopeKey),
    enabled: canReadApprovals,
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[previousQuery.queryKey.length - 1] === authScopeKey
        ? keepCachedPreviousPageData(queryClient, previous, previousQuery)
        : undefined,
    select: (response) => response.total ?? 0,
  });

  // 권한이 회수되면 QueryObserver 의 placeholderData 와 이전 건수·선택 문서·상세를 모두 즉시 가린다.
  const list = canReadApprovals ? (approvalData?.list || EMPTY_APPROVALS) : EMPTY_APPROVALS;
  const isEmptyRefreshing = Boolean(isPlaceholderData && isFetching && list.length === 0);
  const effectivePendingTotal = canReadApprovals ? pendingTotal : undefined;
  /*
    [2026-08-29] '총 N건' 이 전체가 아니라 **불러온 한 페이지의 길이**였다. 서버 응답에는 전체
    건수가 이미 들어 있다(PageResponse.total). [2026-09-05] 페이저를 붙여 나머지 페이지에도
    도달할 수 있게 했다.
  */
  const total = canReadApprovals ? (approvalData?.total ?? list.length) : 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  // [2026-09-26 DIP C4] 마지막 페이지의 마지막 문서를 처리하면 그 페이지가 빈다. 한 페이지로 줄면 페이저도
  //   사라져 빈 대기함에 갇혔다 — 목록을 다시 읽은 뒤 마지막 페이지로 되돌린다.
  usePageClamp({
    page,
    totalPages,
    ready: canReadApprovals && approvalData !== undefined && !isFetching && !approvalsError,
    onPageChange: (nextPage) => {
      setPage(nextPage);
      setSelectedItemId(null);
    },
  });
  const selectedListItem = useMemo(() => {
    if (!canReadApprovals) return null;
    // 목록의 순서나 처리 상태가 새로고침되어도 작성 중 의견을 다른 문서로 옮기지 않는다.
    if (rejectReason.trim() && opinionDocument) return list.find(item => sanctionKey(item) === sanctionKey(opinionDocument)) ?? opinionDocument;
    const found = list.find(item => sanctionKey(item) === selectedItemId);
    if (found) return found;
    // 알림으로 연 문서는 목록의 이 페이지에 없어도 상세를 불러온다.
    if (selectedItemId && selectedItemId === linkedId) return { ifmlAtrzSn: Number(selectedItemId) } as InformalSanctionDto;
    return list[0] ?? null;
  }, [canReadApprovals, list, selectedItemId, rejectReason, opinionDocument, linkedId]);
  const detailQuery = useQuery({
    ...approvalQueryOptions.detail(selectedListItem?.ifmlAtrzSn ?? 0, authScopeKey),
    enabled: canReadApprovals && selectedListItem?.ifmlAtrzSn !== undefined,
    placeholderData: undefined,
  });
  const selectedItem = canReadApprovals ? (detailQuery.data ?? selectedListItem) : null;
  const hasVisibleSelection = list.some(item => sanctionKey(item) === selectedItemId);
  // 단계가 시작된 날을 목록을 읽은 시각 기준으로 센다 — 화면을 오래 열어 두어도 다시 읽으면 날짜가 따라온다.
  const turnReference = dataUpdatedAt || now;

  /** 조건이 바뀌면 1페이지로 돌아가고 선택을 푼다 — 작성 중인 반려 사유가 있으면 탭 전환과 같은 확인을 거친다. */
  const applyListFilter = (apply: () => void) => {
    if (pendingActionRef.current) return;
    void navigate(() => {
      apply();
      setPage(1);
      setSelectedItemId(null);
      setBulkSelected([]);
      resetDecision();
    });
  };

  const handleTabChange = (tab: ApprovalTab) => {
    if (pendingActionRef.current || tab === activeTab) return;
    void navigate(() => {
      setActiveTab(tab);
      setPage(1);
      // 다른 대기열의 문서 식별자를 들고 넘어가면 첫 항목이 아니라 빈 상세가 남는다.
      setSelectedItemId(null);
      setLinkedId(null);
      setBulkSelected([]);
      resetDecision();
    });
  };

  /** 페이지를 넘기면 이전 페이지의 선택은 stale 이므로 해제한다(메일 이력 A2 와 같은 규칙). */
  const handlePageChange = (nextPage: number) => {
    if (pendingActionRef.current || nextPage === page) return;
    void navigate(() => {
      setPage(nextPage);
      setSelectedItemId(null);
      setBulkSelected([]);
      resetDecision();
    });
  };

  /** 상신 직후에는 방금 올린 문서가 보이는 '내가 올린 결재' 첫 페이지로 옮겨 저장됐음을 눈으로 확인시킨다. */
  const handleDraftCreated = (ifmlAtrzSn: number) => {
    setActiveTab('SUBMITTED');
    setPage(1);
    setSelectedItemId(String(ifmlAtrzSn));
    setLinkedId(String(ifmlAtrzSn));
    setBulkSelected([]);
    resetDecision();
  };

  return {
    activeTab, page, keyword, setKeyword, period, setPeriod, statusFilter, setStatusFilter, sortDir, setSortDir, setSelectedItemId, linkedId,
    bulkSelected, setBulkSelected, hasListFilter, list, total, totalPages, isLoading, isFetching, isEmptyRefreshing, approvalsError, refetchApprovals,
    pendingTotal: effectivePendingTotal, selectedListItem, detailQuery, selectedItem, hasVisibleSelection, turnReference,
    applyListFilter, handleTabChange, handlePageChange, handleDraftCreated,
  };
}

/**
 * 결재 허브 — A2(마스터-디테일) archetype.
 *
 * 정본 스펙: docs/02-architecture/work-screen-grammar-catalog.md §5 A2.
 *
 * 이 화면의 과업은 **왼쪽에서 문서를 고르고 오른쪽에서 결재선·의견을 보고 처리**하는 마스터-디테일이다.
 *
 * [2026-10-03 결재 동선 개선] 세 동선을 다시 짰다.
 * - 처리: 의견 칸 바로 옆에 승인·반려·보완 요청을 둔다. 단건 승인은 확인 대화상자 대신 10초 동안 되돌릴 수
 *   있다(useApprovalUndoQueue). 반려는 되돌릴 수 없어 확인을 거친다. 여러 건은 고른 뒤 한 번 확인하고
 *   보낸다(업무 구분별로 한꺼번에 고를 수 있다). 키보드만으로 처리하는 집중 모드가 있다.
 * - 추적: 목록이 지금 차례인 사람과 기다린 날을 보이고, 기안자는 재알림·결재자 바꾸기·보완 답변을 상세에서 한다.
 * - 진입: 알림 링크(`?tab=…&doc=…`)가 그 문서를 바로 연다.
 */
export default function ApprovalHubClient() {
  const statusFilterId = useId();
  const { toast } = useToast();
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const { user, loading: permissionPending } = useAuth();
  const canReadApprovals = canPermission(user, 'APPROVAL_READ');
  const canDraft = canPermission(user, 'APPROVAL_CREATE');
  const canApprovePermission = canPermission(user, 'APPROVAL_APPROVE');
  const canCancelPermission = canPermission(user, 'APPROVAL_CANCEL');
  const authScopeKey = `${user?.id ?? ''}:${user?.esntlId ?? ''}:${user?.authorizationVersion ?? ''}`;
  const authKey = `${authScopeKey}:${canReadApprovals ? '1' : '0'}:${canDraft ? '1' : '0'}:${canApprovePermission ? '1' : '0'}:${canCancelPermission ? '1' : '0'}`;
  const [prevAuthScopeKey, setPrevAuthScopeKey] = useState(authScopeKey);
  const [prevAuthKey, setPrevAuthKey] = useState(authKey);
  const [isDraftOpen, setDraftOpen] = useState(false);
  const [resubmission, setResubmission] = useState<InformalSanctionDto | undefined>();
  const [draftTemplate, setDraftTemplate] = useState<InformalSanctionDto | undefined>();
  const [rejectReason, setRejectReason] = useState('');
  const [opinionDocument, setOpinionDocument] = useState<InformalSanctionDto | null>(null);
  const [pendingAction, setPendingAction] = useState<ApprovalPendingAction | null>(null);
  const [actionError, setActionError] = useState('');
  const [needsActionReview, setNeedsActionReview] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  if (prevAuthKey !== authKey) {
    const scopeChanged = prevAuthScopeKey !== authScopeKey;
    setPrevAuthScopeKey(authScopeKey);
    setPrevAuthKey(authKey);
    setRejectReason('');
    setOpinionDocument(null);
    setActionError('');
    setNeedsActionReview(false);
    setAnnouncement('');
    if (
      scopeChanged
      || !canDraft
      || (!canReadApprovals && (resubmission !== undefined || draftTemplate !== undefined))
    ) {
      setDraftOpen(false);
      setResubmission(undefined);
      setDraftTemplate(undefined);
    }
  }
  const pendingActionRef = useRef(false);
  const unmountedRef = useRef(false);
  const confirmAbortRef = useRef<AbortController | null>(null);
  const liveAuthRef = useRef({
    authScopeKey,
    canReadApprovals,
    canApprovePermission,
    canCancelPermission,
    canDraft,
  });
  useLayoutEffect(() => {
    liveAuthRef.current = {
      authScopeKey,
      canReadApprovals,
      canApprovePermission,
      canCancelPermission,
      canDraft,
    };
  }, [authScopeKey, canReadApprovals, canApprovePermission, canCancelPermission, canDraft]);
  const createConfirmSignal = () => {
    confirmAbortRef.current?.abort();
    const controller = new AbortController();
    confirmAbortRef.current = controller;
    return controller.signal;
  };
  const itemButtonRefs = useRef(new Map<string, HTMLButtonElement>());
  const keywordInputRef = useRef<HTMLInputElement>(null);
  const [resetToken, setResetToken] = useState(0);
  const rejectReasonRef = useRef<HTMLTextAreaElement>(null);
  // 집중 모드에서 R·Q 로 의견 칸에 들어왔을 때 Ctrl+Enter 로 마칠 동작.
  const focusIntent = useRef<'REJECT' | 'ASK' | null>(null);
  const decisionValidation = useManualFormValidation(approvalDecisionSchema, {
    focusTargets: { reason: () => rejectReasonRef.current },
    labels: APPROVAL_DECISION_LABELS,
  });
  const navigate = useUnsavedChanges({ dirty: Boolean(rejectReason.trim()), pending: pendingAction !== null });
  const confirmMutation = useMutation(approvalMutationOptions.confirm(queryClient));
  const cancelMutation = useMutation(approvalMutationOptions.cancel(queryClient));
  const supplementMutation = useMutation(approvalMutationOptions.requestSupplement(queryClient));

  const resetDecision = () => {
    setRejectReason('');
    setOpinionDocument(null);
    decisionValidation.setFormErrors({}, false);
    setActionError('');
    setNeedsActionReview(false);
    setAnnouncement('');
    focusIntent.current = null;
  };
  useEffect(() => {
    focusIntent.current = null;
    confirmAbortRef.current?.abort();
    confirmAbortRef.current = null;
  }, [authKey]);
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      confirmAbortRef.current?.abort();
      confirmAbortRef.current = null;
    };
  }, []);

  const {
    activeTab, page, keyword, setKeyword, period, setPeriod, statusFilter, setStatusFilter, sortDir, setSortDir, setSelectedItemId, linkedId,
    bulkSelected, setBulkSelected, hasListFilter, list, total, totalPages, isLoading, isFetching, isEmptyRefreshing, approvalsError, refetchApprovals,
    pendingTotal, selectedListItem, detailQuery, selectedItem, hasVisibleSelection, turnReference,
    applyListFilter, handleTabChange, handlePageChange, handleDraftCreated,
  } = useApprovalQueue({ queryClient, navigate, resetDecision, pendingActionRef, rejectReason, opinionDocument, setRejectReason, setOpinionDocument, canReadApprovals, authKey, authScopeKey });
  const isActionPending = pendingAction !== null;
  const {
    moveAfter, reportDecisionFailure, handleSupplementRequest, handleBulkApprove, handleCancelDraft, handleWithdrawAndRevise, openDraft,
  } = useApprovalDocumentActions({
    queryClient, toast, confirm, confirmMutation, cancelMutation, supplementMutation, decisionValidation, pendingActionRef,
    setPendingAction, isActionPending, rejectReason, setRejectReason, setActionError, setNeedsActionReview, activeTab, list,
    setSelectedItemId, setBulkSelected, itemButtonRefs, navigate, setResubmission, setDraftTemplate, setDraftOpen,
    liveAuthRef, createConfirmSignal,
  });

  // 단계와 참여자 권한은 서버가 판정한다. 목록 탭이나 전체 문서 상태만으로 추론하지 않는다.
  const selectedKey = selectedItem ? sanctionKey(selectedItem) : '';
  const { queued, committingIds, queuedDocs, queueNotice, setQueueNotice, queueButtonRefs, scheduleApprove, undoApprove, commitNow } = useApprovalUndoQueue({
    confirmMutation, queryClient, toast, activeTab, list, selectedListItem, selectedKey, rejectReason, opinionDocument, setRejectReason,
    setOpinionDocument, setSelectedItemId, setBulkSelected, setActionError, setAnnouncement, itemButtonRefs, moveAfter, reportDecisionFailure,
    clearDecisionErrors: () => decisionValidation.setFormErrors({}, false),
    authScopeKey, canReadApprovals, canApprovePermission,
  });
  const hasListedDocument = list.some(item => sanctionKey(item) === selectedKey) || (selectedKey !== '' && selectedKey === linkedId);
  const selectedQueued = selectedItem?.ifmlAtrzSn !== undefined && (queued.includes(selectedItem.ifmlAtrzSn) || committingIds.includes(selectedItem.ifmlAtrzSn));
  // [2026-10-01] 서버 힌트는 참여 조건과 기능 권한을 함께 본다. 화면도 같은 권한으로 한 번 더 가린다 — 권한이 방금
  //   회수돼 캐시된 상세가 낡았더라도 버튼이 남지 않는다. 표시 판정일 뿐이며 서버 인가는 그대로다.
  const detailFresh = !needsActionReview && !detailQuery.isError && !detailQuery.isFetching;
  const canDecide = Boolean(detailQuery.data?.canApprove) && canApprovePermission && hasListedDocument && detailFresh;
  const canAsk = canDecide && Boolean(detailQuery.data?.canRequestSupplement);
  const canCancel = Boolean(detailQuery.data?.canWithdraw) && canCancelPermission && detailFresh;
  const canResubmit = Boolean(detailQuery.data?.canResubmit) && canDraft && detailFresh;
  const canClone = canDraft && Boolean(detailQuery.data) && detailQuery.data?.aplcntId === user?.esntlId && Boolean(detailQuery.data?.stages?.length);
  const { print, printing, printData } = useApprovalPrint({
    queryClient, toast, authScopeKey, shown: canReadApprovals ? detailQuery.data : undefined, printedBy: user?.name || user?.id || '',
  });
  // 기안 권한이 없으면 없는 버튼을 가리키지 않는다.
  const emptyMessage = activeTab === 'SUBMITTED' && !canDraft ? '올린 결재가 없습니다.' : EMPTY_MESSAGES[activeTab];
  const isAgreement = selectedItem ? isAgreementStage(selectedItem) : false;
  const decisionDisabled = isActionPending || selectedQueued;
  const rejectReasonFieldProps = decisionValidation.fieldProps('reason');
  const rejectReasonDescribedBy = [
    'reject-reason-help',
    rejectReasonFieldProps['aria-describedby'],
  ].filter(Boolean).join(' ');
  const { bulkEligible, taskGroups, bulkTargets, visibleBulkSelected } = useApprovalBulkSelection({
    activeTab, canApprovePermission, list, queued, committingIds, bulkSelected,
  });

  const handleAction = async (
    item: InformalSanctionDto,
    aprvYn: Extract<SanctionStatusCode, 'C' | 'R'>,
  ) => {
    const isReject = aprvYn === SANCTION_STATUS.REJECTED;
    const actionNm = isReject ? '반려' : isAgreementStage(item) ? '동의' : '승인';

    if (item.ifmlAtrzSn === undefined) {
      toast('문서 번호를 확인할 수 없어 처리할 수 없습니다.', 'error');
      return;
    }
    const version = item.version;
    if (typeof version !== 'number') {
      toast('문서 버전을 확인할 수 없어 처리할 수 없습니다. 목록을 새로 고쳐 주세요.', 'error');
      return;
    }

    const validatedDecision = decisionValidation.validate({
      status: aprvYn,
      reason: rejectReason || undefined,
    });
    if (!validatedDecision) return;

    if (pendingActionRef.current) return;
    if (!isReject) {
      scheduleApprove(item, actionNm, validatedDecision.reason);
      return;
    }

    // 반려는 되돌릴 수 없어 확인을 거친다. confirm 모달이 열려 있는 동안에는 mutation.isPending 이 아직 false다.
    // 같은 tick의 연속 클릭도 즉시 차단하도록 await 전에 동기 선점하고, 취소·실패를 포함해 finally에서 푼다.
    const originAuthScopeKey = liveAuthRef.current.authScopeKey;
    const originEpoch = getAuthorizationRequestEpoch();
    const isSameRejectContext = () => (
      !unmountedRef.current
      && liveAuthRef.current.authScopeKey === originAuthScopeKey
      && getAuthorizationRequestEpoch() === originEpoch
      && liveAuthRef.current.canReadApprovals
      && liveAuthRef.current.canApprovePermission
    );
    pendingActionRef.current = true;
    setPendingAction(aprvYn);
    try {
      const isConfirmed = await confirm({
        title: `결재 ${actionNm}`,
        message: `‘${documentLabel(item)}’ 문서 전체를 반려합니다. 반려하면 되돌릴 수 없으며 남은 모든 결재는 종료되고 사유가 기안자에게 전달됩니다. 보완만 필요하면 반려 대신 보완 요청을 쓰세요.`,
        confirmText: `결재 ${actionNm}`,
        variant: 'destructive',
        signal: createConfirmSignal(),
      });
      if (!isConfirmed || !isSameRejectContext()) return;

      await confirmMutation.mutateAsync({
        ifmlAtrzSn: item.ifmlAtrzSn,
        status: validatedDecision.status,
        reason: validatedDecision.reason,
        version,
        onBehalfOf: item.onBehalfOfId ?? undefined,
      });
      if (!isSameRejectContext()) return;
      toast(`성공적으로 ${actionNm}되었습니다.`, 'success');
      setRejectReason('');
      setActionError('');
      moveAfter(item);
    } catch (error) {
      if (!isSameRejectContext()) return;
      reportDecisionFailure(error, actionNm);
    } finally {
      pendingActionRef.current = false;
      if (!unmountedRef.current) setPendingAction(null);
    }
  };

  /** 작성 중 의견 확인을 거쳐 다른 문서를 고른다(목록 행·집중 모드의 J·K). */
  const selectDocument = (key: string) => { void navigate(() => { setSelectedItemId(key); resetDecision(); }); };
  const { focusMode, toggleFocusMode } = useApprovalFocusMode({
    activeTab, isDraftOpen, list, selectedKey, selectedItem, canDecide, canAsk, decisionDisabled, rejectReason, rejectReasonRef,
    focusIntentRef: focusIntent, itemButtonRefs, pendingActionRef, setAnnouncement, selectDocument, handleAction, handleSupplementRequest,
  });

  return (
    <>
    <MasterDetailPage
      title="결재 허브"
      description="결재를 올리고, 나에게 온 결재를 승인·반려하며, 올린 결재·처리한 결재·참조로 받은 결재를 조회합니다."
      breadcrumbItems={[{ label: '업무지원' }, { label: '전자결재' }]}
      actions={(
        <>
          {canReadApprovals && (
          <ApprovalHubToolbar
            isFetching={isFetching}
            onRefresh={() => { void refetchApprovals(); }}
            showFocusMode={activeTab === 'PENDING' && canApprovePermission}
            focusMode={focusMode}
            onToggleFocusMode={toggleFocusMode}
          />
          )}
          {/*
            [2026-09-05] 종전에는 `/approvals/draft` 로 가는 링크였다. 그 화면은 하드코딩 양식 목업이라
            상신을 저장하지 않았고(demo-isolated 승인), demo 밖 프로필에서는 사라진 라우트였다.
            상신은 같은 화면의 다이얼로그가 실제 API 로 수행한다 — 페이지 이동이 없으므로 button 이다.
          */}
          {canDraft && (
          <Button type="button" disabled={isActionPending} onClick={() => {
            const originAuthScopeKey = liveAuthRef.current.authScopeKey;
            const originEpoch = getAuthorizationRequestEpoch();
            void navigate(() => {
              if (
                unmountedRef.current
                || liveAuthRef.current.authScopeKey !== originAuthScopeKey
                || getAuthorizationRequestEpoch() !== originEpoch
                || !liveAuthRef.current.canDraft
              ) return;
              setRejectReason('');
              decisionValidation.setFormErrors({}, false);
              setResubmission(undefined);
              setDraftTemplate(undefined);
              setDraftOpen(true);
            });
          }}>
            <Plus aria-hidden="true" />
            새 결재 기안
          </Button>
          )}
        </>
      )}
      navigation={(
        <ApprovalHubNavigation
          tabLabels={TAB_LABELS}
          activeTab={activeTab}
          pendingTotal={pendingTotal}
          isActionPending={isActionPending}
          onTabChange={handleTabChange}
          focusMode={focusMode}
          announcement={announcement}
          queueNotice={canReadApprovals ? queueNotice : ''}
          onDismissNotice={() => setQueueNotice('')}
          queued={canReadApprovals && canApprovePermission ? queued : NO_QUEUED}
          queuedDocs={canReadApprovals && canApprovePermission ? queuedDocs : EMPTY_QUEUED_DOCS}
          list={list}
          queueButtonRefs={queueButtonRefs}
          onUndo={undoApprove}
          onCommitNow={commitNow}
        />
      )}
      masterTitle={TAB_LABELS[activeTab]}
      masterTools={canReadApprovals && (
        <ResultSort
          label="결재 문서 정렬"
          value={sortDir === 'asc' ? 'asc' : ''}
          options={[
            { value: '', label: '최신순' },
            { value: 'asc', label: '오래된순' },
          ]}
          onChange={(next) => applyListFilter(() => setSortDir(next))}
        />
      )}
      masterDescription={
        !canReadApprovals
          ? undefined
          : totalPages > 1
            ? `총 ${total.toLocaleString()}건 · ${page}/${totalPages} 페이지`
            : `총 ${total.toLocaleString()}건`
      }
      master={(
        // 탭이 고르는 것은 이 대기열(조회 조건·목록·페이지)이다. 상세는 고른 문서를 따른다.
        <TabPanel id={APPROVAL_QUEUE_PANEL_ID} aria-labelledby={approvalTabId(activeTab)} className="space-y-3">
          {!permissionPending && !canReadApprovals ? (
            <p role="status" className="rounded-md border border-border bg-muted/30 p-6 text-center text-sm text-muted-foreground">
              결재 문서 조회 권한이 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.
            </p>
          ) : (
          <>
          <KeywordFilter
            label="제목·번호"
            placeholder="결재 문서 제목 또는 번호"
            value={keyword}
            resetToken={resetToken}
            inputRef={keywordInputRef}
            clearable
            resetOnEscape
            showDraftNotice
            onSearch={(next) => applyListFilter(() => setKeyword(next))}
            onReset={() => applyListFilter(() => {
              setKeyword('');
              setPeriod(EMPTY_PERIOD);
              setStatusFilter('');
              setSortDir('');
              setResetToken((prev) => prev + 1);
            })}
          >
            <PeriodFilter label="요청일" value={period} onChange={(next) => applyListFilter(() => setPeriod(next))} />
            {activeTab !== 'PENDING' && (
              <FilterSelect
                label="문서 상태"
                id={statusFilterId}
                value={statusFilter}
                onChange={(event) => {
                  const next = event.target.value as '' | SanctionStatusCode;
                  applyListFilter(() => setStatusFilter(next));
                }}
              >
                {STATUS_FILTER_OPTIONS.map((option) => (
                  <option key={option.value || 'all'} value={option.value}>{option.label}</option>
                ))}
              </FilterSelect>
            )}
          </KeywordFilter>
          {bulkEligible.length > 1 && (
            <section className="space-y-2 rounded-md border border-border p-3" aria-label="여러 건 승인">
              <div className="flex flex-wrap items-center gap-2">
                {taskGroups.map(group => (
                  <Button key={group.label} type="button" size="sm" variant="outline" disabled={isActionPending}
                    onClick={() => setBulkSelected(group.keys)}>
                    {group.label} {group.keys.length}건 고르기
                  </Button>
                ))}
                {visibleBulkSelected.length > 0 && (
                  <Button type="button" size="sm" variant="ghost" disabled={isActionPending} onClick={() => setBulkSelected([])}>선택 해제</Button>
                )}
              </div>
              <Button type="button" size="sm" disabled={visibleBulkSelected.length === 0 || isActionPending}
                aria-busy={pendingAction === 'BULK' || undefined}
                onClick={() => { void handleBulkApprove(bulkTargets); }}>
                <Check aria-hidden="true" /> 선택한 {visibleBulkSelected.length}건 승인
              </Button>
            </section>
          )}
          <ApprovalQueueList
            listLabel={TAB_LABELS[activeTab]}
            showTurn={activeTab !== 'PENDING'}
            isLoading={isLoading}
            hasError={Boolean(approvalsError)}
            onRetry={() => { void refetchApprovals(); }}
            emptyText={keyword
              ? emptyResultMessage(keyword, emptyMessage)
              : hasListFilter ? '조건에 맞는 결재가 없습니다.' : emptyMessage}
            list={list}
            selectedKey={selectedKey}
            hasVisibleSelection={hasVisibleSelection}
            turnReference={turnReference}
            queued={queued}
            bulkEligible={bulkEligible}
            visibleBulkSelected={visibleBulkSelected}
            isActionPending={isActionPending}
            viewerId={user?.esntlId}
            itemButtonRefs={itemButtonRefs}
            onSelect={(key) => {
              if (key === selectedKey || pendingActionRef.current) return;
              selectDocument(key);
            }}
            onToggleBulk={(key, checked) => setBulkSelected(current => (checked
              ? [...current, key] : current.filter(entry => entry !== key)))}
            total={total}
            page={page}
            totalPages={totalPages}
            onPageChange={handlePageChange}
          />
          {!isLoading && !approvalsError && !isEmptyRefreshing && list.length === 0 && total === 0 && hasListFilter && (() => {
            const recoveryActions: EmptyRecoveryAction[] = [
              ...(hasAppliedPeriod(period) ? [{
                id: 'clear-period',
                label: '기간 해제',
                onClick: () => applyListFilter(() => setPeriod(EMPTY_PERIOD)),
              }] : []),
              ...(activeTab !== 'PENDING' && statusFilter ? [{
                id: 'clear-status',
                label: '전체 상태 보기',
                onClick: () => applyListFilter(() => setStatusFilter('')),
              }] : []),
            ];
            return (
              <EmptyRecoveryBar
                actions={recoveryActions}
                onResetAll={() => applyListFilter(() => {
                  setKeyword('');
                  setPeriod(EMPTY_PERIOD);
                  setStatusFilter('');
                  setSortDir('');
                  setResetToken((prev) => prev + 1);
                })}
                focusTargetRef={keywordInputRef}
              />
            );
          })()}
          </>
          )}
        </TabPanel>
      )}
      selectedItemLabel={selectedItem?.ifmlAtrzSn !== undefined ? `#${selectedItem.ifmlAtrzSn}` : undefined}
      detailTitle={selectedItem?.docTtl || selectedItem?.taskSeNm || selectedItem?.taskSeCd || '결재 문서'}
      detailDescription={
        selectedItem && (selectedItem.aplcntNm || selectedItem.aplcntId)
          ? `기안자 ${selectedItem.aplcntNm || selectedItem.aplcntId}`
          : undefined
      }
      emptyDetailTitle={!permissionPending && !canReadApprovals ? '결재 문서 조회 권한이 없습니다' : '결재 문서를 선택하세요'}
      emptyDetailDescription={!permissionPending && !canReadApprovals
        ? '결재 문서 조회 권한이 필요합니다. 시스템 관리자에게 문의해 주세요.'
        : '목록에서 문서를 고르면 결재선과 처리 의견이 표시됩니다.'}
      detail={canReadApprovals && selectedItem ? (
        <div className="space-y-6">
          <ApprovalDetailNotices
            isPending={detailQuery.isPending}
            isError={detailQuery.isError}
            onRetryDetail={() => { void detailQuery.refetch(); }}
            showUnlistedOpinion={!hasListedDocument && rejectReason.length > 0}
            readOnlyReference={Boolean(detailQuery.data && isReadOnlyReference(detailQuery.data, user?.esntlId))}
            actionError={actionError}
            reviewDisabled={detailQuery.isFetching || isActionPending}
            onReview={() => { void detailQuery.refetch().then(result => { if (!result.isError) setNeedsActionReview(false); }); }}
          />

          {(canDecide || rejectReason.length > 0) && (
            <section aria-label="결재 처리" className="space-y-3 rounded-md border border-primary/40 p-4">
              <FormErrorSummary
                errors={decisionValidation.errors}
                labels={APPROVAL_DECISION_LABELS}
                onNavigate={decisionValidation.focusError}
              />
              <label htmlFor="reject-reason" className="text-[length:var(--font-size-body)] font-semibold text-foreground">
                결재 의견 (반려·보완 요청 시 필수)
              </label>
              {/* 서버가 공백 사유를 거부하므로 반려에는 필수다. 종전에는 입력란 자체가 없어
                  반려 요청이 서버에 닿아도 실패했고, 기안자는 반려 이유를 볼 수 없었다. */}
              <p id="reject-reason-help" className="text-xs text-muted-foreground">
                승인 의견은 선택입니다. 반려하면 문서 전체가 종료되고, 보완 요청은 문서를 진행 중으로 둔 채 기안자에게 묻습니다. 입력한 의견은 문서 이력에 남습니다.
              </p>
              <Textarea
                id="reject-reason"
                ref={rejectReasonRef}
                {...rejectReasonFieldProps}
                aria-label="결재 의견 (반려·보완 요청 시 필수)"
                aria-describedby={rejectReasonDescribedBy}
                value={rejectReason}
                disabled={isActionPending}
                readOnly={!canDecide}
                onChange={(event) => {
                  decisionValidation.clearError('reason');
                  setOpinionDocument(selectedItem);
                  setRejectReason(event.target.value);
                }}
                maxLength={4000}
                rows={3}
                className="w-full"
                placeholder="검토 의견을 적어 주세요. 반려나 보완 요청은 무엇을 고쳐야 하는지 알려 주세요."
              />
              {decisionValidation.errors.reason ? (
                <p {...decisionValidation.messageProps('reason')} className="text-xs font-bold text-destructive-emphasis" />
              ) : null}
              {canDecide && (
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    disabled={decisionDisabled}
                    aria-busy={(selectedItem.ifmlAtrzSn !== undefined && committingIds.includes(selectedItem.ifmlAtrzSn)) || undefined}
                    onClick={() => { void handleAction(selectedItem, SANCTION_STATUS.APPROVED); }}
                  >
                    <Check aria-hidden="true" /> {isAgreement ? '합의 동의' : '결재 승인'}
                  </Button>
                  <Button
                    type="button"
                    variant="destructive"
                    disabled={decisionDisabled}
                    aria-busy={pendingAction === SANCTION_STATUS.REJECTED || undefined}
                    onClick={() => { void handleAction(selectedItem, SANCTION_STATUS.REJECTED); }}
                  >
                    <X aria-hidden="true" /> 결재 반려
                  </Button>
                  {canAsk && (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={decisionDisabled}
                      aria-busy={pendingAction === 'ASK' || undefined}
                      onClick={() => { void handleSupplementRequest(selectedItem); }}
                    >
                      <MessageSquareReply aria-hidden="true" /> 보완 요청
                    </Button>
                  )}
                </div>
              )}
              {canDecide && <p className="text-xs text-muted-foreground">승인은 누른 뒤 {APPROVAL_UNDO_MS / 1000}초 동안 되돌릴 수 있습니다.</p>}
            </section>
          )}

          <div className="flex flex-wrap gap-2">
          {canCancel && (
        <Button
          type="button"
          variant="outline"
          disabled={isActionPending || cancelMutation.isPending}
          aria-busy={pendingAction === 'CANCEL' || cancelMutation.isPending || undefined}
          onClick={() => { void handleCancelDraft(selectedItem); }}
        >
          <Trash2 aria-hidden="true" /> 결재 회수
        </Button>
          )}
          {canCancel && canDraft && (
            <Button type="button" variant="outline" disabled={isActionPending} aria-busy={pendingAction === 'REVISE' || undefined}
              onClick={() => { void handleWithdrawAndRevise(selectedItem); }}>
              <PencilLine aria-hidden="true" /> 고쳐서 다시 올리기
            </Button>
          )}
          {canResubmit && <Button type="button" disabled={isActionPending} onClick={() => openDraft({ resubmission: selectedItem })}>수정 후 재상신</Button>}
          {canClone && <Button type="button" variant="ghost" disabled={isActionPending} onClick={() => openDraft({ template: selectedItem })}>
            <Copy aria-hidden="true" /> 복제해서 새로 기안
          </Button>}
          {detailQuery.data && <Button type="button" variant="ghost" disabled={printing || !detailFresh} aria-busy={printing || undefined} onClick={() => { void print(); }}>
            <Printer aria-hidden="true" /> 인쇄
          </Button>}
          </div>
          <ApprovalDocumentView
            document={selectedItem}
            detail={detailQuery.data}
            selectedKey={selectedKey}
            canWrite={canDraft}
            collaborationDisabled={isActionPending || !detailFresh}
            referenceDisabled={isActionPending || !detailFresh || selectedQueued || !hasListedDocument}
            currentUserId={user?.esntlId}
            authScopeKey={authScopeKey}
          />
        </div>
      ) : undefined}
    />
    {printData && <ApprovalPrintDocument data={printData} />}
    {/* 열릴 때만 마운트한다 — 닫았다 다시 열면 폼이 빈 상태로 시작한다. */}
    {isDraftOpen ? (
      <ApprovalDraftDialog
        isOpen
        onClose={() => { setDraftOpen(false); setResubmission(undefined); setDraftTemplate(undefined); }}
        onCreated={handleDraftCreated}
        resubmission={resubmission}
        template={draftTemplate}
      />
    ) : null}
    </>
  );
}
