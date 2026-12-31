'use client';

import { useState, useEffect, useId, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { PageHeader } from '@/app/components/layout/page-header';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { EmptyRecoveryBar } from '@/app/components/patterns/empty-recovery-bar';
import { pollUserService } from '@/services/business/user/poll/PollUserService';
import { OnlinePollManageDetailVO, OnlinePollItemVO } from '@/types/business/poll';
import {
  Vote,
  Calendar,
  ChevronRight,
  CheckCircle2,
  UserCheck,
  Target
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { toDisplayYmd } from '@/lib/format-date';
import { useSurveyToday } from '@/app/survey/use-survey-today';
import { getPollStatus, POLL_STATUS_LABEL, isPollActive } from '@/lib/poll-status';
import { useToast } from '@/app/components/ui/toast';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { isConflictError } from '@/lib/query/list-query-defaults';
import { summarizeError } from '@/lib/safe-error-log';
import { pollListKeys, surveyKeys } from '@/queries/survey-keys';
import { PagePagination } from '@/components/common/PagePagination';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';

type ParticipateStatusFilter = 'ALL' | 'ACTIVE' | 'SCHEDULED' | 'CLOSED';

/** 이미 참여한 투표의 재제출을 거부하는 서버 코드(PollErrorCode.ALREADY_VOTED). */
const POLL_ALREADY_VOTED = 'PL001';
const PAGE_SIZE = 20;
const PARTICIPATE_DEFAULTS = { keyword: '', status: 'ALL', page: 1 };
const PARTICIPATE_STATUS_OPTIONS: ReadonlyArray<{ value: ParticipateStatusFilter; label: string }> = [
  { value: 'ALL', label: '전체' },
  { value: 'ACTIVE', label: '진행중' },
  { value: 'SCHEDULED', label: '예정' },
  { value: 'CLOSED', label: '종료' },
];
const VALID_PARTICIPATE_STATUSES = new Set<string>(PARTICIPATE_STATUS_OPTIONS.map((item) => item.value));

export default function OnlinePollParticipateClient() {
  const toast = useToast();
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const { user, loading: authLoading } = useAuth();
  const mayVote = !authLoading && canPermission(user, 'POLL_VOTE');
  const choicesId = useId();
  /** 확인 대화상자가 열리기 전의 연속 클릭이 두 번째 확인·제출을 만들지 않게 하는 동기 잠금. */
  const voteLockRef = useRef(false);
  const [votedPollSns, setVotedPollSns] = useState<number[]>([]);
  const [selectedPoll, setSelectedPoll] = useState<OnlinePollManageDetailVO | null>(null);
  const [pollItems, setPollItems] = useState<OnlinePollItemVO[]>([]);
  const [selectedItemSn, setSelectedItemSn] = useState<number | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [isVoting, setIsVoting] = useState(false);
  /**
   * 참여 뒤 집계를 다시 읽는 상태. 참여는 이미 반영됐으므로 이 조회의 실패는 투표 실패가 아니고, 그동안 남은
   * 참여 전 항목(득표 null)을 '집계 비공개'로 읽히게 두지 않는다. 'ready' 일 때의 null 만 실제 비공개다.
   */
  const [countsState, setCountsState] = useState<'ready' | 'loading' | 'failed'>('ready');
  const [viewMode, setViewMode] = useState<'list' | 'vote' | 'result'>('list');
  const selectionRequestRef = useRef(0);
  const selectedPollSnRef = useRef<number | undefined>(undefined);
  const lifecycleRef = useRef(0);
  const completedPollsRef = useRef(new Set<number>());
  const completedPollItemsRef = useRef(new Map<number, { requestId: number; items: OnlinePollItemVO[] }>());
  /**
   * 끝나지 않았거나 실패한 집계 다시 읽기(투표별). requestId 는 다시 읽기를 시작할 때의 선택 요청 번호다 — 그보다 먼저 시작한
   * 선택 응답은 참여 전 집계라서, 늦게 와도 '불러오는 중'·'확인 못 함' 을 '준비됨'으로 덮지 않는다.
   */
  const countsRefreshRef = useRef(new Map<number, { requestId: number; state: 'loading' | 'failed' }>());
  const lastErrorAtRef = useRef(0);
  // 저장 포맷과 같은 'yyyyMMdd' 8자 기준일.
  const todayStr = useSurveyToday();

  const [listState, updateListState] = useSessionListState('survey-poll-participate', PARTICIPATE_DEFAULTS);
  const [resetToken, setResetToken] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const keyword = listState.keyword;
  const status: ParticipateStatusFilter = VALID_PARTICIPATE_STATUSES.has(listState.status)
    ? (listState.status as ParticipateStatusFilter)
    : 'ALL';
  const statusParam = status === 'ALL' ? undefined : status;
  const page = Number.isSafeInteger(listState.page) && listState.page > 0 ? listState.page : 1;

  const pollListQuery = useQuery({
    queryKey: surveyKeys.pollParticipateList(page, keyword, status, todayStr),
    queryFn: () => pollUserService.getPollList({
      page,
      size: PAGE_SIZE,
      ...(keyword ? { searchKeyword: keyword } : {}),
      ...(statusParam ? { status: statusParam } : {}),
    }),
    placeholderData: undefined,
    retry: false,
  });
  const recovering = useQueryPageClamp({
    query: pollListQuery,
    page,
    size: PAGE_SIZE,
    keyForPage: (targetPage) => surveyKeys.pollParticipateList(targetPage, keyword, status, todayStr),
    onPageChange: (nextPage) => updateListState({ page: nextPage }),
  });

  const handleResetAll = () => {
    setResetToken((token) => token + 1);
    updateListState({ keyword: '', status: 'ALL', page: 1 });
  };
  const clearKeyword = () => {
    setResetToken((token) => token + 1);
    updateListState({ keyword: '', page: 1 });
  };
  const clearStatus = () => {
    updateListState({ status: 'ALL', page: 1 });
  };
  const hasActiveFilter = keyword !== '' || status !== 'ALL';
  const recoveryActions = keyword !== '' && status !== 'ALL'
    ? [
        { id: 'clear-keyword', label: '검색어 없이 찾기', onClick: clearKeyword },
        { id: 'all-status', label: '전체 상태로 보기', onClick: clearStatus },
      ]
    : [];

  const polls: OnlinePollManageDetailVO[] = (pollListQuery.data?.list || []).map((poll) => (
    poll.pollSn !== undefined && votedPollSns.includes(poll.pollSn)
      ? { ...poll, hasVoted: true }
      : poll
  ));
  /** 조회 실패 사유. null 이면 정상 — 실패와 '없음' 을 같은 화면으로 그리지 않는다. */
  const loadError = pollListQuery.isError ? '투표 목록을 불러오지 못했습니다.' : null;
  const listLoading = recovering || pollListQuery.isPending || (!pollListQuery.data && pollListQuery.isFetching);
  const loading = viewMode === 'list' ? listLoading || detailLoading : detailLoading;

  useEffect(() => {
    if (
      pollListQuery.isError
      && pollListQuery.errorUpdatedAt > 0
      && pollListQuery.errorUpdatedAt !== lastErrorAtRef.current
    ) {
      lastErrorAtRef.current = pollListQuery.errorUpdatedAt;
      toast.error('투표 목록을 불러오지 못했습니다.');
    }
  }, [pollListQuery.isError, pollListQuery.errorUpdatedAt, toast]);

  const fetchPolls = async () => {
    await pollListQuery.refetch();
  };

  useEffect(() => {
    return () => {
      selectionRequestRef.current += 1;
      selectedPollSnRef.current = undefined;
      lifecycleRef.current += 1;
    };
  }, []);

  const handleSelectPoll = async (poll: OnlinePollManageDetailVO) => {
    const requestId = ++selectionRequestRef.current;
    selectedPollSnRef.current = poll.pollSn;
    setDetailLoading(true);
    try {
      const items = await pollUserService.getPollItemList(poll.pollSn!);
      if (requestId !== selectionRequestRef.current) return;
      // 선택 요청 중 제출이 완료됐으면, 요청 시작 때 캡처한 미참여 상태로 되돌리지 않는다.
      const resolvedPoll = { ...poll, hasVoted: poll.hasVoted || (poll.pollSn !== undefined && completedPollsRef.current.has(poll.pollSn)) };
      const completedItems = poll.pollSn !== undefined ? completedPollItemsRef.current.get(poll.pollSn) : undefined;
      const refresh = poll.pollSn !== undefined ? countsRefreshRef.current.get(poll.pollSn) : undefined;
      // 제출 후 조회보다 먼저 시작한 선택 응답은 당시의 비공개 집계로 되돌리지 않는다.
      const useCompleted = Boolean(completedItems && completedItems.requestId >= requestId);
      setPollItems(useCompleted && completedItems ? completedItems.items : items || []);
      setCountsState(!useCompleted && refresh && refresh.requestId >= requestId ? refresh.state : 'ready');
      setSelectedPoll(resolvedPoll);
      setSelectedItemSn(null);

      // 기간 밖이거나 판정 불가(손상 값)면 투표를 열지 않고 결과만 보여준다.
      // [2026-09-26 DIP V7] 이미 참여했으면 결과로 연다 — 종전에는 다시 투표 화면을 열었다가 제출 때 거부됐다.
      if (!resolvedPoll.hasVoted && isPollActive(poll.pollBgngYmd, poll.pollEndYmd, todayStr, poll.pollDsuseYn)) {
        setViewMode('vote');
      } else {
        setViewMode('result');
      }
    } catch {
      if (requestId !== selectionRequestRef.current) return;
      toast.error('투표 상세 정보를 불러오지 못했습니다.');
    } finally {
      if (requestId === selectionRequestRef.current) setDetailLoading(false);
    }
  };

  /** 목록 카드와 열린 투표 및 QueryClient 캐시에 참여 완료를 반영한다. 재마운트·목록 복귀 시에도 같은 투표를 또 열지 않게 한다. */
  const markVoted = (pollSn: number | undefined) => {
    if (pollSn !== undefined) {
      completedPollsRef.current.add(pollSn);
      setVotedPollSns((current) => (current.includes(pollSn) ? current : [...current, pollSn]));
      queryClient.setQueriesData<{ list?: OnlinePollManageDetailVO[] }>({ queryKey: surveyKeys.pollParticipateRoot }, (current) => (
        current?.list
          ? {
              ...current,
              list: current.list.map((poll) => (
                poll.pollSn === pollSn ? { ...poll, hasVoted: true } : poll
              )),
            }
          : current
      ));
      for (const queryKey of [...pollListKeys('ALL'), surveyKeys.pollDetail(pollSn)]) {
        void queryClient.invalidateQueries({ queryKey });
      }
    }
    setSelectedPoll((current) => (current && current.pollSn === pollSn ? { ...current, hasVoted: true } : current));
  };

  /**
   * [2026-10-19] 투표는 한 사람당 한 번이고 바꾸거나 취소하는 경로가 없다(서버가 두 번째 참여를 거부한다). 그래서 제출 전에
   * 고른 항목을 밝혀 확인을 받는다 — 종전에는 버튼 한 번에 바로 제출돼, 잘못 고른 항목을 되돌릴 길이 없었다.
   */
  const handleVote = async () => {
    if (!mayVote || !selectedPoll || !selectedItemSn || voteLockRef.current) return;
    voteLockRef.current = true;
    try {
      const itemName = pollItems.find((item) => item.pollArtclSn === selectedItemSn)?.pollArtclNm;
      const ok = await confirm({
        title: '투표 제출',
        message: `'${itemName ?? '선택한 항목'}'에 투표합니다. 제출한 투표는 바꾸거나 취소할 수 없습니다. 제출하시겠습니까?`,
        confirmText: '투표 제출',
      });
      if (!ok) return;
      // 확인 창이 열린 사이 한국 자정이 지나면 기존 렌더의 기준일은 이미 낡았다.
      if (getPollStatus(selectedPoll) !== 'active') {
        setViewMode('result');
        toast.error('투표 참여 기간이 아닙니다.');
        return;
      }
      await submitVote(selectedPoll, selectedItemSn);
    } finally {
      voteLockRef.current = false;
    }
  };

  /**
   * 참여가 반영된 투표의 집계를 다시 읽는다. GET 만 부르므로 '다시 불러오기'가 투표를 또 보내지 않는다.
   * 늦게 끝난 응답은 그 사이 다른 투표를 열었거나 목록으로 돌아갔으면 화면에 쓰지 않는다.
   */
  const reloadCounts = async (poll: OnlinePollManageDetailVO, lifecycle: number) => {
    const pollSn = poll.pollSn;
    if (pollSn === undefined) return;
    const refreshRequestId = selectionRequestRef.current;
    countsRefreshRef.current.set(pollSn, { requestId: refreshRequestId, state: 'loading' });
    if (selectedPollSnRef.current === pollSn) setCountsState('loading');
    try {
      const updatedItems = await pollUserService.getPollItemList(pollSn, { suppressErrorToast: true });
      if (lifecycle !== lifecycleRef.current) return;
      completedPollItemsRef.current.set(pollSn, { requestId: refreshRequestId, items: updatedItems });
      countsRefreshRef.current.delete(pollSn);
      if (selectedPollSnRef.current !== pollSn || refreshRequestId !== selectionRequestRef.current) return;
      setPollItems(updatedItems);
      setCountsState('ready');
    } catch {
      if (lifecycle !== lifecycleRef.current) return;
      countsRefreshRef.current.set(pollSn, { requestId: refreshRequestId, state: 'failed' });
      if (selectedPollSnRef.current !== pollSn || refreshRequestId !== selectionRequestRef.current) return;
      setCountsState('failed');
    }
  };

  const submitVote = async (selectedPoll: OnlinePollManageDetailVO, selectedItemSn: number) => {
    const selectionRequestId = selectionRequestRef.current;
    const lifecycle = lifecycleRef.current;

    setIsVoting(true);
    try {
      // 목록을 열 때의 버전을 유지한다. 그 뒤 선택지나 제목을 바꿨으면 서버가 재선택을 요구한다.
      if (selectedPoll.version == null) {
        toast.error('투표 버전을 확인하지 못했습니다. 목록을 새로고침해 주세요.');
        setIsVoting(false);
        return;
      }
      await pollUserService.participatePoll({
        version: selectedPoll.version,
        pollSn: selectedPoll.pollSn!,
        pollArtclSn: selectedItemSn
      });
    } catch (error: unknown) {
      if (lifecycle !== lifecycleRef.current) return;
      setIsVoting(false);
      if (isConflictError(error)) {
        if (selectionRequestId === selectionRequestRef.current) {
          selectedPollSnRef.current = undefined;
          setSelectedItemSn(null);
          setSelectedPoll(null);
          setViewMode('list');
          toast.error('투표가 변경되었습니다. 최신 내용을 확인하고 다시 선택해 주세요.');
        }
        void pollListQuery.refetch();
        return;
      }
      const msg = (error && typeof error === 'object' && 'response' in error)
        ? (error as { response?: { data?: { message?: string } } }).response?.data?.message || '투표 처리 중 오류가 발생했습니다.'
        : '투표 처리 중 오류가 발생했습니다.';
      const alreadyVoted = summarizeError(error).code === POLL_ALREADY_VOTED;
      if (alreadyVoted) markVoted(selectedPoll.pollSn);
      if (selectionRequestId === selectionRequestRef.current) {
        toast.error(msg);
        if (alreadyVoted) setViewMode('result');
      }
      // 다른 창에서 이미 참여했다 — 화면의 항목은 참여 전에 읽은 것이라 집계를 다시 읽는다. 그 사이 같은 투표를 다시 열었어도
      // 읽는다(다른 투표를 열었으면 reloadCounts 가 화면에 쓰지 않는다).
      if (alreadyVoted) void reloadCounts(selectedPoll, lifecycle);
      return;
    }
    if (lifecycle !== lifecycleRef.current) return;
    setIsVoting(false);
    toast.success('투표가 성공적으로 반영되었습니다.');
    // 제출한 투표의 참여 사실은 목록에 남기고, 집계는 현재 선택한 같은 투표에만 반영한다.
    markVoted(selectedPoll.pollSn);
    if (selectionRequestId === selectionRequestRef.current) setViewMode('result');
    // 집계 다시 읽기는 기다리지 않는다 — 제출 잠금(voteLockRef)은 참여 처리가 끝나면 풀려야 다른 투표의 제출 단추가 듣는다.
    void reloadCounts(selectedPoll, lifecycle);
  };

  // 항목 갱신의 응답 순서와 무관하게 참여가 확인된 상세 화면은 결과로만 표시한다.
  const eligiblePoll = viewMode === 'vote' && selectedPoll && !selectedPoll.hasVoted
    && getPollStatus(selectedPoll, todayStr) === 'active';
  const detailMode = eligiblePoll && mayVote ? 'vote' : 'result';
  // 서버가 득표를 비공개로 보낸 항목이 있으면 전체 집계를 숨긴다. 참여 뒤 다시 읽는 중이거나 읽지 못했으면 그렇다고 말한다.
  const countsHidden = countsState !== 'ready' || pollItems.some((item) => item.pollIemCo == null);
  const hiddenLabel = countsState === 'loading' ? '집계 불러오는 중' : countsState === 'failed' ? '집계 확인 못 함' : '집계 비공개';
  const totalVotes = pollItems.reduce((sum, item) => sum + (item.pollIemCo ?? 0), 0);
  const choices = pollItems.map((item, idx) => (
    <PollItem
      key={item.pollArtclSn || `poll-item-${idx}`}
      item={item}
      countsHidden={countsHidden}
      hiddenLabel={hiddenLabel}
      totalVotes={totalVotes}
      isSelected={selectedItemSn === item.pollArtclSn}
      onSelect={() => setSelectedItemSn(item.pollArtclSn!)}
      groupName={choicesId}
      mode={detailMode}
      index={idx}
      testId={`poll-item-${idx}`}
    />
  ));

  return (
    <div className="space-y-4 pb-8">
      <PageHeader
        title="투표 참여"
        breadcrumbs={[{ label: '커뮤니티' }, { label: '투표 참여' }]}
      />

      <div className="space-y-4">
        {viewMode === 'list' && (
          <div className="space-y-3">
            <div className="rounded-md border border-border bg-card px-query-x py-query-y">
              <KeywordFilter
                label="투표명"
                searchHint="투표명에서 대소문자 구분 없이 검색합니다."
                placeholder="투표명으로 검색"
                value={keyword}
                resetToken={resetToken}
                inputRef={searchInputRef}
                clearable
                resetOnEscape
                showDraftNotice
                leading={
                  <div role="group" aria-label="투표 상태" className="flex flex-wrap items-center gap-1">
                    {PARTICIPATE_STATUS_OPTIONS.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        aria-pressed={status === option.value}
                        onClick={() => updateListState({ status: option.value, page: 1 })}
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
                onSearch={(next) => updateListState({ keyword: next, page: 1 })}
                onReset={handleResetAll}
              />
            </div>

            {!loading && !loadError && pollListQuery.data !== undefined && (
              <p aria-live="polite" className="text-[length:var(--font-size-body)] text-muted-foreground">
                총 <span className="font-bold text-foreground">{(pollListQuery.data.total ?? 0).toLocaleString()}</span>건
              </p>
            )}

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <h2 className="sr-only">투표 목록</h2>
              {loading ? (
                <div role="status" className="col-span-full flex min-h-[200px] flex-col items-center justify-center gap-3 rounded-lg border border-border bg-card p-8">
                  <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" aria-hidden="true" />
                  <p className="text-[length:var(--font-size-body)] text-muted-foreground">투표를 불러오는 중입니다…</p>
                </div>
              ) : loadError ? (
                <div className="col-span-full flex flex-col items-center gap-3 rounded-lg border border-dashed border-border bg-card p-8 text-center">
                  <div className="space-y-2">
                    <h3 className="text-xl font-bold tracking-tight text-foreground">{loadError}</h3>
                    <p className="font-medium text-muted-foreground">
                      투표가 없는 것이 아니라 <strong>조회에 실패</strong>했습니다. 진행 중인 투표가 있을 수 있습니다.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => { void fetchPolls(); }}
                    className="h-[var(--control-h)] rounded-lg border border-border bg-card px-3 text-[length:var(--font-size-body)] font-medium transition-colors hover:bg-muted"
                  >
                    다시 시도
                  </button>
                </div>
              ) : (polls || []).length === 0 ? (
                <div className="col-span-full space-y-3">
                  <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-border bg-card p-8 text-center">
                    <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                      <Target size={18} aria-hidden="true" />
                    </div>
                    <div className="space-y-2">
                      <h3 className="text-xl font-bold tracking-tight text-foreground">
                        {hasActiveFilter
                          ? emptyResultMessage(keyword, '선택한 상태의 투표가 없습니다.')
                          : '등록된 투표가 없습니다'}
                      </h3>
                      <p className="font-medium text-muted-foreground">
                        {hasActiveFilter
                          ? '다른 검색어나 상태로 다시 찾아 보세요.'
                          : '새 투표가 등록되면 여기에 표시됩니다.'}
                      </p>
                    </div>
                  </div>
                  {hasActiveFilter && !pollListQuery.isPlaceholderData && (
                    <EmptyRecoveryBar
                      focusTargetRef={searchInputRef}
                      actions={recoveryActions}
                      onResetAll={handleResetAll}
                    />
                  )}
                </div>
              ) : (
                (polls || []).map((poll) => (
                  <PollCard key={poll.pollSn} poll={poll} todayStr={todayStr} onSelect={() => handleSelectPoll(poll)} />
                ))
              )}
            </div>
          </div>
        )}

        {viewMode === 'list' && !loading && !loadError && (
          <PagePagination total={pollListQuery.data?.total} page={page} size={PAGE_SIZE} onPageChange={(nextPage) => updateListState({ page: nextPage })} />
        )}

        {(viewMode === 'vote' || viewMode === 'result') && selectedPoll && (
          <div className="max-w-3xl mx-auto">
            <div className="bg-card rounded-lg overflow-hidden border border-border">
              <div className="bg-surface-inverse p-4 text-surface-inverse-foreground">
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <div className="px-2 py-0.5 rounded-lg border border-surface-inverse-border flex items-center">
                      <span className="text-xs font-semibold">{POLL_STATUS_LABEL[getPollStatus(selectedPoll, todayStr)]}</span>
                    </div>
                    {selectedPoll.hasVoted && (
                      <div className="px-2 py-0.5 rounded-lg border border-surface-inverse-border flex items-center">
                        <span className="text-xs font-semibold">참여 완료</span>
                      </div>
                    )}
                    <div className="px-2 py-0.5 rounded-lg border border-surface-inverse-border flex items-center gap-1.5">
                      <Calendar size={14} className="text-surface-inverse-muted" />
                      <span className="text-xs font-semibold tabular-nums">{toDisplayYmd(selectedPoll.pollBgngYmd)} - {toDisplayYmd(selectedPoll.pollEndYmd)}</span>
                    </div>
                  </div>
                  <h2 className="text-lg font-bold leading-tight">{selectedPoll.pollNm}</h2>
                  <p className="text-surface-inverse-muted text-[length:var(--font-size-body)] leading-relaxed">전사 의견 수렴을 위한 실시간 투표 세션입니다.</p>
                </div>
              </div>

              <div className="p-4 space-y-4">
                {eligiblePoll && !mayVote && (
                  <p role="status" className="text-[length:var(--font-size-body)] text-muted-foreground">
                    {authLoading ? '투표 참여 권한을 확인하고 있습니다.' : '투표 참여 권한이 없어 항목만 볼 수 있습니다.'}
                  </p>
                )}
                {detailMode === 'vote' ? (
                  <fieldset className="min-w-0 space-y-2">
                    <legend className="ml-1 mb-2 text-[length:var(--font-size-body)] font-semibold text-muted-foreground">
                      항목을 선택하세요
                    </legend>
                    {choices}
                  </fieldset>
                ) : (
                  <div className="space-y-2">
                    <h3 id={choicesId} className="ml-1 text-[length:var(--font-size-body)] font-semibold text-muted-foreground">
                      집계 결과
                    </h3>
                    {countsState === 'loading' && (
                      <p role="status" className="ml-1 text-[length:var(--font-size-body)] text-muted-foreground">집계를 불러오는 중입니다…</p>
                    )}
                    {countsState === 'failed' && (
                      <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-warning/15 p-3 text-[length:var(--font-size-body)] text-foreground">
                        <p>참여는 반영되어 있습니다. 집계를 불러오지 못했습니다.</p>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => { if (selectedPoll) void reloadCounts(selectedPoll, lifecycleRef.current); }}
                        >
                          집계 다시 불러오기
                        </Button>
                      </div>
                    )}
                    <ul aria-labelledby={choicesId} className="space-y-2">
                      {choices}
                    </ul>
                  </div>
                )}

                <div className="flex gap-2 pt-2">
                  <Button
                    variant="ghost"
                    onClick={() => {
                      selectionRequestRef.current += 1;
                      selectedPollSnRef.current = undefined;
                      setViewMode('list');
                    }}
                    className="h-[var(--control-h)] px-4 rounded-lg text-[length:var(--font-size-body)] font-medium border border-border"
                  >
                    목록으로
                  </Button>
                  {detailMode === 'vote' && (
                    <Button
                      disabled={!selectedItemSn || isVoting}
                      onClick={handleVote}
                      className="h-[var(--control-h)] flex-1 rounded-lg text-[length:var(--font-size-body)] font-semibold gap-2"
                    >
                      {isVoting ? <div className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin" /> : <UserCheck size={16} />}
                      투표 제출하기
                    </Button>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function PollCard({ poll, todayStr, onSelect }: { poll: OnlinePollManageDetailVO, todayStr: string, onSelect: () => void }) {
  const status = getPollStatus(poll, todayStr);
  const isLive = status === 'active';
  /*
    [2026-08-29] 'Live Now'·'Closed' 하드코딩 제거. 같은 상태를 화면마다 다른 어휘로 부르면
    사용자는 다른 것으로 읽는다. 판정도 표기도 poll-status SSOT 한 곳에서 온다.
  */
  const label = POLL_STATUS_LABEL[status];

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect();
        }
      }}
      className="group cursor-pointer bg-card rounded-lg p-4 border border-border hover:border-primary/40 hover:bg-accent/40 transition-colors"
    >
      <div className="flex justify-between items-start gap-2 mb-2">
        <div className="h-8 w-8 shrink-0 rounded-lg bg-surface-inverse flex items-center justify-center text-surface-inverse-foreground">
          <Vote size={16} />
        </div>
        <div className={cn(
          "px-2 py-0.5 rounded-lg border text-xs font-semibold",
          isLive
            ? "bg-success text-success-foreground border-transparent"
            : status === 'scheduled'
              ? "bg-warning text-warning-foreground border-transparent"
              : "bg-muted text-muted-foreground border-border"
        )}>
          {label}
        </div>
      </div>
      {poll.hasVoted && (
        <p className="mb-1 text-xs font-semibold text-muted-foreground">참여 완료 · 결과 보기</p>
      )}

      <div className="space-y-1">
        <h3 className="text-[length:var(--font-size-body)] font-semibold leading-snug group-hover:text-primary transition-colors">{poll.pollNm}</h3>
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
          <Calendar size={14} className="shrink-0" />
          {toDisplayYmd(poll.pollBgngYmd)} <span>/</span> {toDisplayYmd(poll.pollEndYmd)}
        </div>
      </div>

      {/*
        [2026-08-29] 'Ready for Interaction' 배지를 걷었다. 어떤 조건도 보지 않는 상수였고
        (이 카드는 status 를 상단 배지에만 쓴다) 초록 점의 animate-pulse 까지 붙어 지금
        참여할 수 있다는 뜻으로 읽혔다 — 같은 카드 상단이 '종료'·'중지' 를 표시하는 순간에도
        그대로 떴다. 실제로 종료된 설문을 누르면 참여가 아니라 결과 보기로 넘어간다.
        상태는 상단 배지 하나가 말한다.
      */}
      <div className="mt-2 pt-2 border-t border-border flex items-center justify-end">
        <ChevronRight size={16} className="text-muted-foreground group-hover:text-primary transition-colors" />
      </div>
    </div>
  );
}

interface PollItemProps {
  item: OnlinePollItemVO;
  totalVotes: number;
  countsHidden: boolean;
  /** 득표를 보이지 않는 까닭. 실제 비공개와 다시 읽는 중·읽지 못함을 같은 말로 부르지 않는다. */
  hiddenLabel: string;
  isSelected: boolean;
  onSelect: () => void;
  groupName: string;
  mode: 'vote' | 'result';
  index: number;
  testId?: string;
}

function PollItem({ item, totalVotes, countsHidden, hiddenLabel, isSelected, onSelect, groupName, mode, index, testId }: PollItemProps) {
  const optionTextId = `${groupName}-${index}`;
  const optionText = (
    <span className="flex items-center gap-3">
      <span aria-hidden="true" className={cn(
        'h-8 w-8 shrink-0 rounded-lg flex items-center justify-center font-semibold text-xs tabular-nums border transition-colors',
        isSelected ? 'bg-primary text-primary-foreground border-primary' : 'bg-card text-muted-foreground border-border'
      )}>
        {isSelected ? <CheckCircle2 size={16} /> : String(index + 1).padStart(2, '0')}
      </span>
      <span id={optionTextId} className={cn(
        'text-[length:var(--font-size-body)] font-semibold',
        isSelected ? 'text-primary' : 'text-foreground'
      )}>{item.pollArtclNm}</span>
    </span>
  );

  if (mode === 'vote') {
    return (
      <label data-testid={testId} className={cn(
        'block relative p-3 rounded-lg border transition-colors cursor-pointer focus-within:ring-2 focus-within:ring-ring',
        isSelected ? 'border-primary bg-primary/5' : 'border-border bg-muted/50 hover:border-primary/50 hover:bg-accent/40'
      )}>
        <input
          type="radio"
          name={groupName}
          aria-labelledby={optionTextId}
          checked={isSelected}
          onChange={onSelect}
          className="sr-only"
        />
        {optionText}
      </label>
    );
  }

  const percentage = !countsHidden && totalVotes > 0 ? Math.round(((item.pollIemCo ?? 0) / totalVotes) * 100) : 0;
  return (
    <li data-testid={testId} className="rounded-lg border border-border bg-card p-3">
      <div className="flex items-center justify-between gap-3">
        {optionText}
        <div className="shrink-0 text-right">
          {countsHidden ? (
            <span className="text-[length:var(--font-size-body)] text-muted-foreground">{hiddenLabel}</span>
          ) : (
            <>
              <span className="block text-[length:var(--font-size-body)] font-semibold tabular-nums leading-none text-foreground">{percentage}%</span>
              <span className="text-xs tabular-nums text-muted-foreground">{item.pollIemCo}표</span>
            </>
          )}
        </div>
      </div>

      {!countsHidden && (
        <div aria-hidden="true" className="mt-2 h-1.5 overflow-hidden rounded bg-muted">
          <div
            style={{ width: `${percentage}%` }}
            className="h-full bg-primary rounded-lg transition-[width] duration-300"
          />
        </div>
      )}
    </li>
  );
}
