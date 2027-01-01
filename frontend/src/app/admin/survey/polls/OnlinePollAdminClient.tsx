'use client';

import { useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { EmptyRecoveryBar } from '@/app/components/patterns/empty-recovery-bar';
import { StandardDataTable, type Column } from '@/app/components/ui/standard-data-table';
// 관리 화면도 /api/v1/polls 를 쓴다 — 같은 서비스를 감싸던 /admin/system/polls 컨트롤러는 제거됐다.
import { pollUserService } from '@/services/business/user/poll/PollUserService';
import type { OnlinePollDto } from '@/types/business/poll';
import {
  Vote,
  Plus,
  Zap,
  RefreshCcw,
  XCircle,
  Trash2,
  Clock,
  Pencil,
  Loader2,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
// sonner 직접 호출 대신 useToast 로 수렴(문자열 정규화 페일세이프 — '[object Object]' 방지, P2)
import { useToast } from '@/app/components/ui/toast';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { useSingleFlight } from '@/hooks/use-single-flight';
import {
  fromDateInputValue,
  parseStorageYmd,
  toDateInputValue,
  toDisplayYmd,
  toStorageYmd,
  todayStorageYmd,
} from '@/lib/format-date';
import { useSurveyToday } from '@/app/survey/use-survey-today';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { koreanDaysFromNow } from '@/lib/date/today-ymd';
import { getPollStatus, POLL_STATUS_LABEL, type PollStatus } from '@/lib/poll-status';
import { FormErrorSummary } from '@/components/ui/form';
import { useManualFormValidation } from '@/hooks/useManualFormValidation';
import { extractFieldErrors } from '@/app/actions/actionUtils';
import { adminPollFormSchema } from '../manage/poll-form-validation';
import { SurveyFormDialog } from '../manage/SurveyFormDialog';
import { pickAllowedParams } from '@/lib/navigation/allowlist-params';
import { useAuth } from '@/contexts/AuthContext';
import { canManagePoll } from '../poll-permissions';
import { failureMessage } from '@/lib/safe-error-log';
import { isConflictError } from '@/lib/query/list-query-defaults';
import { pollListKeys, pollStatusDay, surveyKeys } from '@/queries/survey-keys';

/**
 * 이 라우트가 URL 에 싣는 쿼리 키 전수. 페이지 하나만 읽는다.
 *
 * 종전에는 들어온 쿼리를 통째로 복사해 재발행했다 — 모르는 이름이 한 번 들어오면 이동마다
 * 다시 붙는 캐리어였다. 새 파라미터를 도입하면 이 목록에 함께 넣어야 하고,
 * 빠뜨리면 이동 시 조용히 사라진다.
 */
const LIST_PARAM_KEYS = ['page'] as const;

type PollStatusFilter = 'ALL' | 'ACTIVE' | 'SCHEDULED' | 'CLOSED' | 'SUSPENDED';

/** 페이지당 건수 기본값(A1 필수 — 사용자가 바꿀 수 있다). URL 에는 싣지 않는다. */
const DEFAULT_PAGE_SIZE = 10;
const PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;
const ONLINE_POLL_DEFAULTS = { keyword: '', status: 'ALL', size: DEFAULT_PAGE_SIZE };
const STATUS_OPTIONS: ReadonlyArray<{ value: PollStatusFilter; label: string }> = [
  { value: 'ALL', label: '전체' },
  { value: 'ACTIVE', label: '진행중' },
  { value: 'SCHEDULED', label: '예정' },
  { value: 'CLOSED', label: '종료' },
  { value: 'SUSPENDED', label: '중지' },
];
const STATUS_LABEL_MAP: Record<Exclude<PollStatusFilter, 'ALL'>, string> = {
  ACTIVE: '진행중',
  SCHEDULED: '예정',
  CLOSED: '종료',
  SUSPENDED: '중지',
};
const VALID_STATUSES = new Set<string>(STATUS_OPTIONS.map((item) => item.value));

/**
 * 이 화면이 만드는 투표의 유형 코드. 서버는 유형이 여론조사(001·002)가 아니면 온라인 투표로 가른다 — 유형이 비어 있는 옛 투표를
 * 이 화면에서 고쳐 저장하면 이 코드가 실리고, 목록 구분에서는 같은 쪽에 남는다.
 */
const ONLINE_POLL_KIND_CODE = 'POLL01';

/** 설문 1건의 총 득표수 = 항목별 pollIemCo 합계 */
function totalVotesOf(poll: OnlinePollDto): number {
  return poll.pollArticles?.reduce((sum, item) => sum + (item.pollIemCo || 0), 0) ?? 0;
}

export default function OnlinePollAdminClient() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { success, error: toastError } = useToast();
  const { user } = useAuth();
  const canCreate = canManagePoll(user, 'POLL_CREATE');
  const canUpdate = canManagePoll(user, 'POLL_UPDATE');
  const canDelete = canManagePoll(user, 'POLL_DELETE');
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const [listState, updateListState] = useSessionListState('survey-polls', ONLINE_POLL_DEFAULTS);
  const [resetToken, setResetToken] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const keyword = listState.keyword;
  const status: PollStatusFilter = VALID_STATUSES.has(listState.status) ? (listState.status as PollStatusFilter) : 'ALL';
  const statusParam = status === 'ALL' ? undefined : status;
  const pageSize = (PAGE_SIZE_OPTIONS as readonly number[]).includes(listState.size)
    ? listState.size
    : DEFAULT_PAGE_SIZE;

  // 페이지는 URL 파생값이다 — 공유·새로고침·뒤로가기에서 위치가 복원된다(P1-7).
  // ADR-0009는 URL 사용을 의무화하지 않는다. 이 화면은 검색어를 세션 상태로 유지한다.
  // [ADR-0036] `?page=` 는 1부터다.
  const pageParam = Number(searchParams.get('page') ?? '1');
  const page = Number.isFinite(pageParam) && pageParam >= 1 ? Math.floor(pageParam) : 1;

  const setPage = (next: number) => {
    const params = pickAllowedParams(searchParams, LIST_PARAM_KEYS);
    if (next <= 1) params.delete('page');
    else params.set('page', String(next));
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  };

  const [isAddOpen, setIsAddOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [pendingResetFilterKey, setPendingResetFilterKey] = useState<string | null>(null);
  if (page === 1 && pendingResetFilterKey !== null) setPendingResetFilterKey(null);
  const filterKey = `${keyword}|${status}|${pageSize}`;
  // URL ?page=1 이동이 비동기라 조건 변경 직후 낡은 ?page=3 으로 조회·보정이 먼저 나가지 않게 막는다.
  const awaitingPageReset = page !== 1 && pendingResetFilterKey === filterKey;

  // 기간 기준일. 저장 포맷과 동일한 'yyyyMMdd' 문자열로 비교해야 상태 판정이 맞는다.
  const todayYmd = useSurveyToday();
  const statusDay = pollStatusDay(status, todayYmd);

  const pollQuery = useQuery({
    queryKey: [...surveyKeys.adminOnlinePollsRoot, page, keyword, pageSize, status, ...statusDay],
    // 온라인 투표만 — 여론조사는 여론조사 관리 화면이 소유한다.
    queryFn: () => pollUserService.getPollList({ searchKeyword: keyword, page, size: pageSize, kind: 'POLL', status: statusParam }),
    enabled: !awaitingPageReset,
  });
  const { data, isPending: isListPending, isError, error, refetch, isPlaceholderData, isFetching } = pollQuery;
  const isClamping = useQueryPageClamp({
    query: pollQuery,
    page,
    size: pageSize,
    keyForPage: (targetPage) => [...surveyKeys.adminOnlinePollsRoot, targetPage, keyword, pageSize, status, ...statusDay],
    onPageChange: setPage,
    enabled: !awaitingPageReset,
  });

  const polls: OnlinePollDto[] = data?.list || [];
  const totalCount = data?.total || 0;
  // 받은 목록이 없으면(첫 조회 중·오프라인 멈춤·실패) 총 건수도 진행중·조회된 건수도 0 이 아니라 '알 수 없음'이다.
  const listCountsUnknown = isError || data === undefined;
  // 진행률 막대의 분모.
  const maxVotesOnPage = polls.reduce((max, poll) => Math.max(max, totalVotesOf(poll)), 0);

  /** 검색어 변경 시 항상 1페이지로 되돌린다(P1-8) */
  const handleKeywordChange = (value: string) => {
    updateListState({ keyword: value });
    if (page !== 1) {
      setPendingResetFilterKey(`${value}|${status}|${pageSize}`);
      setPage(1);
    }
  };
  const clearKeyword = () => {
    setResetToken((token) => token + 1);
    updateListState({ keyword: '' });
    if (page !== 1) {
      setPendingResetFilterKey(`|${status}|${pageSize}`);
      setPage(1);
    }
  };
  const clearStatus = () => {
    updateListState({ status: 'ALL' });
    if (page !== 1) {
      setPendingResetFilterKey(`${keyword}|ALL|${pageSize}`);
      setPage(1);
    }
  };
  const handleResetAll = () => {
    setResetToken((token) => token + 1);
    updateListState({ keyword: '', status: 'ALL' });
    if (page !== 1) {
      setPendingResetFilterKey(`|ALL|${pageSize}`);
      setPage(1);
    }
  };
  const activeFilters: ActiveFilterChip[] = [
    ...(keyword ? [{ id: 'keyword', label: `설문명: ${keyword}`, onClear: clearKeyword }] : []),
    ...(status !== 'ALL' ? [{ id: 'status', label: `상태: ${STATUS_LABEL_MAP[status]}`, onClear: clearStatus }] : []),
  ];
  const hasActiveFilter = activeFilters.length > 0;
  const showRecovery = !isListPending && !isClamping && !isPlaceholderData && !isError
    && data !== undefined && polls.length === 0 && hasActiveFilter;
  const recoveryActions = activeFilters.length >= 2
    ? [
        ...(keyword ? [{ id: 'clear-keyword', label: '검색어 없이 찾기', onClick: clearKeyword }] : []),
        ...(status !== 'ALL' ? [{ id: 'all-status', label: '전체 상태로 보기', onClick: clearStatus }] : []),
      ]
    : [];

  // 날짜는 varchar(8) / @Size(max = 8) 라 'yyyyMMdd' 8자로 저장한다(10자 전송은 400).
  // 등록 폼은 선택지 이름만 입력한다. 서버가 반환하는 비공개 득표수(null)는 입력값에 포함하지 않는다.
  const emptyPoll = () => ({
    pollNm: '',
    pollBgngYmd: todayStorageYmd(),
    pollEndYmd: toStorageYmd(koreanDaysFromNow(7)),
    pollKndCd: ONLINE_POLL_KIND_CODE,
    pollDsuseYn: 'N',
    pollArticles: [{ pollArtclNm: '' }, { pollArtclNm: '' }],
  });
  const [newPoll, setNewPoll] = useState(emptyPoll);
  const savingRef = useRef(false);
  const validationLabels = {
    pollNm: '설문명',
    pollBgngYmd: '시작일',
    pollEndYmd: '종료일',
    pollKndCd: '설문 유형',
    pollDsuseYn: '사용 여부',
    ...newPoll.pollArticles.reduce<Record<string, string>>((labels, _item, index) => {
      labels[`pollArticles.${index}.pollArtclNm`] = `선택 항목 ${index + 1}`;
      return labels;
    }, {}),
  };
  const validation = useManualFormValidation(adminPollFormSchema, { labels: validationLabels });

  const handleAddItem = () => {
    setNewPoll(prev => ({
      ...prev,
      pollArticles: [...prev.pollArticles, { pollArtclNm: '' }]
    }));
  };

  const handleRemoveItem = (index: number) => {
    setNewPoll(prev => ({
      ...prev,
      pollArticles: prev.pollArticles.filter((_, i) => i !== index)
    }));
  };

  /** 등록·이름·기간·폐기 여부·삭제가 바뀌면 관리 목록과 참여 목록이 함께 낡는다. */
  const refreshPollLists = () => Promise.all(
    pollListKeys('POLL').map(queryKey => queryClient.invalidateQueries({ queryKey })),
  );

  const handleAdd = async () => {
    if (savingRef.current || !canCreate) return;
    const validated = validation.validate(newPoll);
    if (!validated) return;

    savingRef.current = true;
    setIsSaving(true);
    try {
      await pollUserService.createPoll(validated);
      success('새 설문을 등록했습니다.');
      setIsAddOpen(false);
      setNewPoll(emptyPoll());
      validation.setFormErrors({}, false);
      await refreshPollLists();
    } catch (e) {
      const fieldErrors = extractFieldErrors(e);
      if (fieldErrors) validation.setFormErrors(fieldErrors);
      else toastError(failureMessage(e, '설문 등록에 실패했습니다.'));
    } finally {
      savingRef.current = false;
      setIsSaving(false);
    }
  };

  // 수정 모달은 열릴 때만 마운트한다 — 폼 상태가 props 를 초기값으로 한 번만 읽어, 상시 마운트하면 먼저 연 투표의 값이 남는다.
  const [editing, setEditing] = useState<OnlinePollDto | null>(null);
  const deleteFlight = useSingleFlight<number>();
  // 토스트는 사라진다 — 되돌릴 수 없는 동작이 왜 실패했는지는 화면에도 남긴다.
  const [deleteError, setDeleteError] = useState<string | null>(null);

  /**
   * 투표 삭제. 되돌릴 수 없다 — 서버가 투표 결과를 먼저 지운다(OnlinePollService#deletePoll). 진행을 멈추기만 하려면
   * 수정의 '폐기'로 충분하고 그쪽은 되돌릴 수 있어, 수정할 수 있는 사람에게는 확인 문구가 두 길을 함께 말한다.
   */
  const handleDelete = async (poll: OnlinePollDto) => {
    const pollSn = poll.pollSn;
    if (pollSn === undefined || !canDelete || editing) return;
    const { version } = poll;
    if (typeof version !== 'number') {
      toastError('투표 버전 정보를 확인할 수 없습니다. 목록을 새로고침한 뒤 다시 시도해 주세요.');
      return;
    }
    await deleteFlight.runFor(pollSn, async () => {
      setDeleteError(null);
      try {
        const ok = await confirm({
          title: '투표 삭제',
          message: `'${poll.pollNm}' 투표를 삭제하시겠습니까? 이미 모인 투표 결과도 함께 삭제되며 되돌릴 수 없습니다.${
            canUpdate ? " 진행을 멈추기만 하려면 '수정'에서 '폐기'를 사용하세요." : ''}`,
          confirmText: '삭제',
          variant: 'destructive',
        });
        if (!ok) return;
        await pollUserService.deletePoll(pollSn, version);
        success('투표를 삭제했습니다.');
        await refreshPollLists();
      } catch (e) {
        if (isConflictError(e)) void refreshPollLists();
        const message = failureMessage(e, '투표 삭제에 실패했습니다.');
        setDeleteError(`'${poll.pollNm}' 투표를 삭제하지 못했습니다. ${message}`);
        toastError(message);
      }
    });
  };

  const columns: Column<OnlinePollDto>[] = [
    {
      header: '설문명',
      accessor: (item) => (
        <div className="flex items-center gap-2">
          <Vote size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          <div className="min-w-0">
            <span className="block text-[length:var(--font-size-body)] font-medium text-foreground">{item.pollNm}</span>
            <span className="text-xs tabular-nums text-muted-foreground">설문 번호: {item.pollSn}</span>
          </div>
        </div>
      )
    },
    {
      header: '기간',
      accessor: (item) => (
        <span className="text-[length:var(--font-size-body)] tabular-nums text-muted-foreground">
          {toDisplayYmd(item.pollBgngYmd)} <span className="mx-1">~</span> {toDisplayYmd(item.pollEndYmd)}
        </span>
      )
    },
    {
      header: '참여 수',
      accessor: (item) => {
        const totalVotes = totalVotesOf(item);
        const ratio = maxVotesOnPage > 0 ? (totalVotes / maxVotesOnPage) * 100 : 0;
        return (
          <div className="flex min-w-40 items-center gap-2">
            {/* 막대는 '현재 페이지 최다 득표 대비' 상대치다(절대 목표치가 없으므로 백분율로 표기하지 않는다). */}
            <div className="h-1.5 flex-1 overflow-hidden rounded bg-muted">
              <div className="h-full rounded bg-primary" style={{ width: `${ratio}%` }} />
            </div>
            <span className="shrink-0 text-[length:var(--font-size-body)] tabular-nums text-foreground">{totalVotes.toLocaleString()}</span>
          </div>
        );
      }
    },
    {
      header: '상태',
      accessor: (item) => {
        // 종전에는 10자 'yyyy-MM-dd' 기준일과 8자 저장값을 문자열 비교해 전건 오판정이었다.
        // 판정은 poll-status 유틸(8자 기준)로 단일화한다.
        const status: PollStatus = getPollStatus(item, todayYmd);

        return (
          <span className={cn(
            "inline-flex w-fit items-center gap-1.5 rounded border px-1.5 py-0.5 text-xs",
            status === 'active' && "border-success/40 bg-success/15 text-foreground",
            status === 'scheduled' && "border-warning/40 bg-warning/15 text-foreground",
            status === 'unknown' && "border-destructive/40 bg-destructive/10 text-foreground",
            (status === 'closed' || status === 'suspended') && "border-border bg-muted text-muted-foreground"
          )}>
            {status === 'active' && <Zap size={12} aria-hidden="true" />}
            {status === 'scheduled' && <Clock size={12} aria-hidden="true" />}
            {(status === 'closed' || status === 'suspended' || status === 'unknown') && <XCircle size={12} aria-hidden="true" />}
            {POLL_STATUS_LABEL[status]}
          </span>
        );
      }
    },
    // 할 수 있는 동작이 없으면 빈 열을 그리지 않는다.
    ...(canUpdate || canDelete ? [{
      header: '관리',
      className: 'w-24 text-right',
      accessor: (item: OnlinePollDto) => {
        const isDeleting = item.pollSn !== undefined && deleteFlight.pendingKey === item.pollSn;
        return (
          <div className="flex items-center justify-end gap-1">
            {canUpdate && (
              <Button
                variant="ghost"
                size="icon-sm"
                disabled={deleteFlight.pendingKey !== null}
                aria-label={`${item.pollNm} 수정`}
                onClick={() => setEditing(item)}
                className="text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <Pencil size={16} aria-hidden="true" />
              </Button>
            )}
            {canDelete && (
              <Button
                variant="ghost"
                size="icon-sm"
                disabled={deleteFlight.pendingKey !== null}
                aria-busy={isDeleting}
                aria-label={isDeleting ? `${item.pollNm} 삭제 중` : `${item.pollNm} 삭제`}
                onClick={() => { void handleDelete(item); }}
                className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive-emphasis"
              >
                {isDeleting
                  ? <Loader2 size={16} className="animate-spin" aria-hidden="true" />
                  : <Trash2 size={16} aria-hidden="true" />}
              </Button>
            )}
          </div>
        );
      },
    } satisfies Column<OnlinePollDto>] : []),
  ];

  return (
    <WorkListPage
      title="온라인 투표 관리"
      description="항목 하나를 고르는 온라인 투표를 조회·등록하고 참여 현황을 확인합니다. 문항형 설문조사는 설문 허브에서 관리합니다."
      breadcrumbItems={[{ label: '설문조사' }, { label: '온라인 투표 관리' }]}
      filterStateKey="survey-polls"
      activeFilters={activeFilters}
      totalCount={listCountsUnknown ? undefined : totalCount}
      actions={
        <>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void refetch()}
            aria-label="설문 목록 새로고침"
            className="gap-2"
          >
            <RefreshCcw size={16} className={cn(isListPending && "animate-spin")} aria-hidden="true" /> 새로고침
          </Button>
          {canCreate && <Button
            size="sm"
            onClick={() => {
              validation.setFormErrors({}, false);
              setIsAddOpen(true);
            }}
            className="gap-2"
          >
            <Plus size={16} aria-hidden="true" /> 신규 설문 등록
          </Button>}
        </>
      }
      filter={
        <KeywordFilter
          label="설문명"
          searchHint="설문명에서 대소문자 구분 없이 검색합니다."
          placeholder="설문명으로 검색"
          value={keyword}
          resetToken={resetToken}
          inputRef={searchInputRef}
          clearable
          resetOnEscape
          showDraftNotice
          leading={
            <div role="group" aria-label="투표 상태" className="flex flex-wrap items-center gap-1">
              {STATUS_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={status === option.value}
                  onClick={() => {
                    updateListState({ status: option.value });
                    if (page !== 1) {
                      setPendingResetFilterKey(`${keyword}|${option.value}|${pageSize}`);
                      setPage(1);
                    }
                  }}
                  className={cn(
                    'h-[var(--control-h)] whitespace-nowrap rounded-md border px-2.5 text-xs font-medium transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring',
                    status === option.value
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground',
                  )}
                >
                  {option.label}
                </button>
              ))}
            </div>
          }
          onSearch={handleKeywordChange}
          onReset={handleResetAll}
        />
      }
      toolbarActions={
        /* 지표는 서버가 준 값만 남긴다. 카드 2장(180px 배경 아이콘·hover scale)을 한 줄로 수렴한다.
           삭제 이력: '분석 노드'(현재 페이지 길이를 다른 의미로 표기한 거짓 지표),
           'SYSTEM STATUS: NOMINAL'(근거 없는 상태 배지) — 감사 P1-5. */
        listCountsUnknown ? undefined : (
        <span className="text-[length:var(--font-size-body)] text-muted-foreground">
          진행중 <span className="font-bold text-foreground">
            {todayYmd ? polls.filter(p => getPollStatus(p, todayYmd) === 'active').length : 0}
          </span>건 · 조회된 {polls.length}건 기준
        </span>
        )
      }
    >
      {deleteError ? (
        <p role="alert" className="mb-2 text-sm font-medium text-destructive-emphasis">{deleteError}</p>
      ) : null}
      <StandardDataTable
        accessibleLabel="온라인 투표 목록"
        columns={columns}
        data={polls}
        loading={isListPending || isClamping}
        refreshing={isPlaceholderData && isFetching}
        // 조회 실패를 '등록된 온라인 설문이 없습니다'로 위장하지 않는다(P1-1).
        error={isError ? error : null}
        onRetry={() => void refetch()}
        keyField="pollSn"
        emptyMessage={emptyResultMessage(
          keyword,
          status !== 'ALL' ? '선택한 상태의 온라인 투표가 없습니다.' : '등록된 온라인 투표가 없습니다.',
        )}
        className="border-none bg-transparent"
        pagination={{
          currentPage: page,
          totalPages: Math.ceil(totalCount / pageSize),
          onPageChange: (p) => {
            if (pendingResetFilterKey !== null) setPendingResetFilterKey(null);
            setPage(p);
          },
          // totalCount 는 셸 툴바가 소유한다(표 하단 중복 표기 방지).
          pageSize,
          pageSizeOptions: [...PAGE_SIZE_OPTIONS],
          onPageSizeChange: (nextSize) => {
            updateListState({ size: nextSize });
            if (page !== 1) {
              setPendingResetFilterKey(`${keyword}|${status}|${nextSize}`);
              setPage(1);
            }
          },
        }}
      />
      {showRecovery && (
        <EmptyRecoveryBar
          className="mt-3"
          focusTargetRef={searchInputRef}
          actions={recoveryActions}
          onResetAll={handleResetAll}
        />
      )}

      <Dialog
        open={isAddOpen && canCreate}
        onOpenChange={(open) => {
          if (!open && savingRef.current) return;
          setIsAddOpen(open);
        }}
      >
        <DialogContent className="sm:max-w-[560px] max-h-[85vh] overflow-y-auto overflow-x-hidden rounded-lg bg-card p-6">

          <DialogHeader className="space-y-1">
            <DialogTitle className="text-base font-bold tracking-tight text-foreground">신규 설문 등록</DialogTitle>
            <DialogDescription className="text-[length:var(--font-size-body)] text-muted-foreground">
              설문명·기간·선택 항목을 입력하세요
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-4">
            <FormErrorSummary
              errors={validation.errors}
              labels={validationLabels}
              onNavigate={(name) => { validation.focusError(name); }}
            />
            <section className="space-y-1.5">
              <label htmlFor="new-poll-name" className="block text-[length:var(--font-size-body)] font-medium text-foreground">
                설문명
              </label>
              <Input
                id="new-poll-name"
                {...validation.fieldProps('pollNm')}
                placeholder="설문명..."
                value={newPoll.pollNm}
                onChange={(e) => {
                  validation.clearError('pollNm');
                  setNewPoll(prev => ({ ...prev, pollNm: e.target.value }));
                }}
                required
                maxLength={100}
                className="text-[length:var(--font-size-body)]"
              />
              {validation.errors.pollNm ? (
                <p {...validation.messageProps('pollNm')} className="text-sm text-destructive-emphasis" />
              ) : null}
            </section>

            <section className="grid grid-cols-2 gap-[var(--form-gap)]">
              <div className="space-y-1.5">
                <label htmlFor="new-poll-begin" className="block text-[length:var(--font-size-body)] font-medium text-foreground">시작일 (필수)</label>
                <div className="relative">
                  {/* input[type=date] 는 'yyyy-MM-dd' 를 요구하고 저장은 'yyyyMMdd' 다 — 경계에서 변환한다. */}
                  <Input
                    id="new-poll-begin"
                    {...validation.fieldProps('pollBgngYmd')}
                    type="date"
                    value={toDateInputValue(newPoll.pollBgngYmd)}
                    onChange={(e) => {
                      validation.clearError('pollBgngYmd');
                      setNewPoll(prev => ({ ...prev, pollBgngYmd: fromDateInputValue(e.target.value) }));
                    }}
                    required
                    className="text-[length:var(--font-size-body)]"
                  />
                </div>
                {validation.errors.pollBgngYmd ? (
                  <p {...validation.messageProps('pollBgngYmd')} className="text-sm text-destructive-emphasis" />
                ) : null}
              </div>
              <div className="space-y-1.5">
                <label htmlFor="new-poll-end" className="block text-[length:var(--font-size-body)] font-medium text-foreground">종료일 (필수)</label>
                <div className="relative">
                  <Input
                    id="new-poll-end"
                    {...validation.fieldProps('pollEndYmd')}
                    type="date"
                    value={toDateInputValue(newPoll.pollEndYmd)}
                    onChange={(e) => {
                      validation.clearError('pollEndYmd');
                      setNewPoll(prev => ({ ...prev, pollEndYmd: fromDateInputValue(e.target.value) }));
                    }}
                    required
                    className="text-[length:var(--font-size-body)]"
                  />
                </div>
                {validation.errors.pollEndYmd ? (
                  <p {...validation.messageProps('pollEndYmd')} className="text-sm text-destructive-emphasis" />
                ) : null}
              </div>
            </section>

            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[length:var(--font-size-body)] font-medium text-foreground">
                  선택 항목
                </span>
                <button
                  type="button"
                  onClick={handleAddItem}
                  className="inline-flex h-[var(--control-h-sm)] items-center gap-1.5 rounded-md border border-border px-3 text-[length:var(--font-size-body)] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  <Plus size={14} aria-hidden="true" /> 항목 추가
                </button>
              </div>
              <div className="space-y-2">
                {newPoll.pollArticles.map((item, index) => (
                  <div
                    key={index}
                    className="flex items-center gap-2"
                  >
                    <div className="flex w-14 shrink-0 items-center gap-1 text-[length:var(--font-size-body)] text-muted-foreground">
                      <span>항목</span>
                      <span className="tabular-nums text-foreground">{String(index + 1).padStart(2, '0')}</span>
                    </div>
                    <div className="flex-1 relative">
                      <label htmlFor={`new-poll-article-${index}`} className="sr-only">{`선택 항목 ${index + 1} 내용`}</label>
                      <Input
                        id={`new-poll-article-${index}`}
                        {...validation.fieldProps(`pollArticles.${index}.pollArtclNm`)}
                        placeholder={`항목 ${index + 1} 내용...`}
                        value={item.pollArtclNm}
                        onChange={(e) => {
                          const value = e.target.value;
                          validation.clearError(`pollArticles.${index}.pollArtclNm`);
                          setNewPoll(prev => ({
                            ...prev,
                            pollArticles: prev.pollArticles.map((article, i) =>
                              i === index ? { ...article, pollArtclNm: value } : article
                            ),
                          }));
                        }}
                        required
                        maxLength={100}
                        className="text-[length:var(--font-size-body)]"
                      />
                      {validation.errors[`pollArticles.${index}.pollArtclNm`] ? (
                        <p
                          {...validation.messageProps(`pollArticles.${index}.pollArtclNm`)}
                          className="mt-1 text-sm text-destructive-emphasis"
                        />
                      ) : null}
                    </div>
                    {index > 1 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        onClick={() => handleRemoveItem(index)}
                        aria-label={`선택 항목 ${index + 1} 삭제`}
                        className="shrink-0 text-destructive-emphasis hover:bg-destructive/10 hover:text-destructive-emphasis"
                      >
                        <Trash2 size={14} aria-hidden="true" />
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            </section>
          </div>

          <DialogFooter className="mt-4 gap-2">
            <Button
              variant="outline"
              onClick={() => setIsAddOpen(false)}
              disabled={isSaving}
            >
              취소
            </Button>
            <Button
              onClick={handleAdd}
              disabled={isSaving}
            >
              {isSaving ? <RefreshCcw size={16} className="animate-spin" aria-hidden="true" /> : <Plus size={16} aria-hidden="true" />}
              {isSaving ? '등록 중…' : '설문 등록'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {editing && editing.pollSn !== undefined && canUpdate ? (
        <SurveyFormDialog
          isOpen
          mode="edit"
          kindFixed
          pollSn={editing.pollSn}
          initialValues={{
            pollNm: editing.pollNm ?? '',
            pollKndCd: editing.pollKndCd,
            pollDsuseYn: editing.pollDsuseYn ?? 'N',
            // 저장 포맷이 손상된 날짜는 '미선택'으로 뜬다 — 임의 보정하지 않고, 다시 고르지 않으면 저장이 막힌다.
            beginDate: parseStorageYmd(editing.pollBgngYmd) ?? undefined,
            endDate: parseStorageYmd(editing.pollEndYmd) ?? undefined,
            version: editing.version,
          }}
          onClose={() => setEditing(null)}
          onSaved={() => { void refreshPollLists(); }}
          onConflict={() => { void refreshPollLists(); }}
        />
      ) : null}
    </WorkListPage>
  );
}
