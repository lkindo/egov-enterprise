'use client';

import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { helpKeys } from '@/queries/help-keys';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { EmptyRecoveryBar } from '@/app/components/patterns/empty-recovery-bar';
import { helpUserService, FAQ, QNA, type HelpGuide } from '@/services/business/user/help/HelpUserService';
import type { PageResponse } from '@/types/foundation/system';
import { isQnaSolved, QNA_STATUS_LABELS } from '@/lib/board/qna-status';
import { QNA_BOARD_ID } from '@/config/board-ids';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { useToast } from '@/app/components/ui/toast';
import { useOptionalAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { HelpCircle, MessageCircle, ChevronDown, PlusCircle, BookOpen, FileText } from 'lucide-react';
import { HelpGuideList, GUIDE_TAB_COPY, type GuideTab } from './HelpGuideList';
import { ManualLibrary } from './ManualLibrary';
import { openHelpChat } from './chat/help-chat-channel';
import { cn } from '@/lib/utils';
import { StandardDataTable } from '@/app/components/ui/standard-data-table';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { InlineSearchField } from '@/app/components/patterns/inline-search-field';
import { PagePagination } from '@/components/common/PagePagination';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { EmptyStateDisplay, ErrorStateDisplay } from '@/app/components/ui/status-displays';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { z } from 'zod';
import { BoardSaveRequestSchema } from '@/types/generated-zod';
import { useAppForm } from '@/hooks/useAppForm';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  FormErrorSummary,
} from '@/components/ui/form';
import { SEGMENT_LIST_CLASS, segmentItemClass, Tab, TabList, TabPanel } from '@/app/components/ui/standard-tabs';

const StandardModal = dynamic(
  () => import('@/app/components/ui/standard-modal').then((mod) => mod.StandardModal),
  { ssr: false },
);

type FaqDetailState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'success'; answer: string };

/**
 * 문의 등록 스키마.
 *
 * Q&A 는 통합 게시판(BBS) 위에 올라가므로 길이 상한의 SSOT 는 `BoardSaveRequest` 다.
 * 상한을 직접 적으면 서버가 바뀔 때 화면만 낡아, 사용자는 다 쓴 뒤 서버 오류로 되돌아온다.
 * 그래서 값은 생성 스키마에서 읽고 문구만 화면이 정한다.
 *
 * 생성 필드를 그대로 이어 붙이지는 않는다 — `pstTtl` 에는 이미 메시지 없는 `min(1)` 이
 * 걸려 있어, 빈 값일 때 그 기본 영문 메시지가 먼저 나온다(실측). 필수 안내는 화면의 몫이다.
 */
const TITLE_MAX = BoardSaveRequestSchema.shape.pstTtl.maxLength ?? 100;
const CONTENT_MAX = BoardSaveRequestSchema.shape.pstCn.maxLength ?? 4000;

const askSchema = BoardSaveRequestSchema.pick({ pstTtl: true, pstCn: true }).extend({
  pstTtl: z.string().trim()
    .min(1, '제목을 입력해 주세요.')
    .max(TITLE_MAX, `제목은 ${TITLE_MAX.toLocaleString()}자까지 입력할 수 있습니다.`),
  pstCn: z.string().trim()
    .min(1, '문의 내용을 입력해 주세요.')
    .max(CONTENT_MAX, `문의 내용은 ${CONTENT_MAX.toLocaleString()}자까지 입력할 수 있습니다.`),
});

type AskFormValues = z.infer<typeof askSchema>;

const ASK_FORM_LABELS = { pstTtl: '제목', pstCn: '내용' };

/**
 * 도움말 센터의 탭. 도움말·온라인 매뉴얼은 관리 화면(/admin/system/hpcm·/admin/uss/olh/online-manual)이 등록한 것을
 * 읽기만 한다(2026-10-19). 종전에는 등록만 되고 일반 사용자가 읽는 화면이 없었다.
 */
type HelpTab = 'faq' | 'qna' | GuideTab;
const HELP_TABS: readonly HelpTab[] = ['faq', 'qna', 'guide', 'manual'];
const isHelpTab = (value: string): value is HelpTab => (HELP_TABS as readonly string[]).includes(value);

/**
 * [2026-10-26 ADR-0043 UX-04] 탭·쪽·검색어는 이 탭이 살아 있는 동안 기억한다(useSessionListState — URL·서버로 나가지 않는다).
 * 1:1 문의 내역의 행을 열면 게시글 상세로 가고, 상세의 '목록으로' 는 뒤로 가기로 돌아온다. 이 화면은 그때 새로 마운트되므로
 * 컴포넌트 상태에만 두면 늘 자주 묻는 질문 탭 1쪽으로 돌아와, 방금 보던 문의 내역을 다시 찾아야 했다.
 */
const HELP_LIST_STATE_DEFAULTS = { tab: 'faq', page: 1, keyword: '' };

/**
 * 1:1 문의 내역 한 건의 구분(2026-11-11 GAP-HELP-001).
 * 게시판 목록 질의는 내부 식별자 노출을 막기 위해 작성자 ID(userId)를 싣지 않으므로 서버의 열람 경계(scrtYn)만으로 구분한다.
 * 일반 사용자에게 보이는 비밀글은 BoardPredicate 상 본인이 남긴 1:1 문의뿐이며, 전체 열람 권한(BOARD_READ_ALL) 보유자는 모든 1:1 문의를 함께 열람한다.
 */
function qnaKindLabel(item: QNA): string {
  return item.scrtYn === 'Y' ? '1:1 문의' : '공개 질문';
}

/** 1:1 문의·공개 질문은 Q&A 게시판의 글이다 — 상세는 게시글 상세 화면이 연다(댓글로 단 답변도 거기서 읽는다). */
const qnaDetailHref = (item: QNA) =>
  `/admin/community/boards/detail?bbsId=${encodeURIComponent(QNA_BOARD_ID)}&pstSn=${encodeURIComponent(item.qaId)}`;

export default function HelpClient() {
  const user = useOptionalAuth()?.user;
  const canAsk = canPermission(user, 'BOARD_CREATE');
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [listState, updateListState] = useSessionListState('help-center', HELP_LIST_STATE_DEFAULTS);
  const tab: HelpTab = isHelpTab(listState.tab) ? listState.tab : 'faq';
  const page = Number.isSafeInteger(listState.page) && listState.page > 0 ? listState.page : 1;
  const searchKeyword = listState.keyword;
  const setPage = (nextPage: number) => updateListState({ page: nextPage });
  const [requestSize, setRequestSize] = useState(10);
  const [expandedFaq, setExpandedFaq] = useState<string | null>(null);
  const [faqDetails, setFaqDetails] = useState<Record<string, FaqDetailState>>({});

  const [askOpen, setAskOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const askingRef = useRef(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const askForm = useAppForm(askSchema, { defaultValues: { pstTtl: '', pstCn: '' } });

  const [debouncedQuery, setDebouncedQuery] = useState<{
    tab: HelpTab;
    page: number;
    size: number;
    keyword: string;
  } | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery({ tab, page, size: requestSize, keyword: searchKeyword });
    }, 300); // Debounce
    return () => clearTimeout(timer);
  }, [tab, page, requestSize, searchKeyword]);

  const isWaitingForDebounce = !debouncedQuery
    || debouncedQuery.tab !== tab
    || debouncedQuery.page !== page
    || debouncedQuery.size !== requestSize
    || debouncedQuery.keyword !== searchKeyword;

  const listKey = (params: typeof debouncedQuery) => [...helpKeys.listRoot, params] as const;
  const listQuery = useQuery<PageResponse<FAQ> | PageResponse<QNA> | PageResponse<HelpGuide>>({
    queryKey: listKey(debouncedQuery),
    enabled: debouncedQuery !== null,
    retry: false,
    // 실패는 그 탭 안에서 알린다. 탭을 바꾼 직후에는 떠난 탭의 조회가 아직 붙어 있어, 화면 전체 오류로 올리면 새 탭까지 가린다.
    throwOnError: false,
    placeholderData: undefined,
    queryFn: async () => {
      const current = debouncedQuery!;
      const query = { page: current.page, size: current.size, keyword: current.keyword };
      if (current.tab === 'faq') {
        return helpUserService.getFaqs(query);
      }
      if (current.tab === 'qna') {
        return helpUserService.getQnas(query);
      }
      return current.tab === 'guide'
        ? helpUserService.getHelpGuides(query)
        : helpUserService.getOnlineManuals({ ...query, keyword: current.keyword.trim() });
    },
  });

  const pageSize = listQuery.data && listQuery.data.size > 0 ? listQuery.data.size : requestSize;
  const changePage = (next: number) => {
    if (next === page) return;
    setPage(next);
    setRequestSize(pageSize);
    setExpandedFaq(null);
  };
  const recovering = useQueryPageClamp({
    query: listQuery, page, size: pageSize, enabled: !isWaitingForDebounce,
    keyForPage: (next) => listKey({ tab, page: next, size: pageSize, keyword: searchKeyword }),
    onPageChange: changePage,
  });
  const loading = isWaitingForDebounce || listQuery.isPending || listQuery.isFetching || recovering;
  const activeData = !loading && !listQuery.isError && debouncedQuery?.tab === tab ? listQuery.data : null;
  const faqs: FAQ[] = tab === 'faq' && activeData ? ((activeData.list as FAQ[] | undefined) ?? []) : [];
  const qnas: QNA[] = tab === 'qna' && activeData ? ((activeData.list as QNA[] | undefined) ?? []) : [];
  const guides: HelpGuide[] = (tab === 'guide' || tab === 'manual') && activeData
    ? ((activeData.list as HelpGuide[] | undefined) ?? [])
    : [];
  const trimmedKeyword = searchKeyword.trim();

  // 온라인 매뉴얼 탭은 두 목록을 보인다 — 서버와 함께 배포되는 사용 매뉴얼과 관리자가 등록한 매뉴얼.
  const libraryQuery = useQuery({
    queryKey: helpKeys.manualDocuments,
    enabled: tab === 'manual',
    retry: false,
    throwOnError: false,
    queryFn: () => helpUserService.getManualDocuments(),
  });
  // 등록된 매뉴얼의 서버 검색과 같이 제목에서 대소문자를 구분해 찾는다.
  const libraryManuals = libraryQuery.data?.filter((manual) => manual.title.includes(trimmedKeyword));
  const libraryCount = tab === 'manual' ? libraryManuals?.length ?? 0 : 0;
  /** 사용 매뉴얼을 아직 못 받았거나(조회 중·실패) 찾은 것이 있다. */
  const showLibrary = tab === 'manual' && (!libraryManuals || libraryCount > 0);
  const handleClearSearch = () => {
    updateListState({ keyword: '', page: 1 });
    setExpandedFaq(null);
    searchInputRef.current?.focus();
  };
  const activeFilters: ActiveFilterChip[] = trimmedKeyword
    ? [{ id: 'keyword', label: `검색어: ${trimmedKeyword}`, onClear: handleClearSearch }]
    : [];
  // 도움말·매뉴얼 API 는 제목 Contains(대소문자 구분)를 쓰고 FAQ·Q&A 는 대소문자 구분 없이 찾는다.
  const caseSensitiveSearch = tab === 'guide' || tab === 'manual';

  const changeTab = (nextTab: HelpTab) => {
    if (nextTab === tab) return;
    updateListState({ tab: nextTab, page: 1 });
    setRequestSize(10);
    setExpandedFaq(null);
  };

  const retryLoad = () => {
    void listQuery.refetch();
  };
  // 탭을 바꾼 직후 300ms 지연 조회가 시작되기 전에도 다른 탭의 실패를 보이지 않는다.
  const currentLoadError = !isWaitingForDebounce && listQuery.isError && debouncedQuery?.tab === tab
    ? (tab === 'faq'
      ? '자주 묻는 질문을 불러오지 못했습니다.'
      : tab === 'qna'
        ? 'Q&A 문의 내역을 불러오지 못했습니다.'
        : GUIDE_TAB_COPY[tab].loadError)
    : null;
  const currentListLength = tab === 'faq' ? faqs.length : tab === 'qna' ? qnas.length : guides.length;
  const listIsEmpty = !loading && !currentLoadError && activeData !== null && currentListLength === 0;
  // 두 목록이 모두 비었다고 확인된 때만 없다고 말한다. 그 밖에는 빈 등록 목록이 자리를 차지하지 않는다.
  const showRegistered = !(listIsEmpty && showLibrary);
  const showRecovery = listIsEmpty && showRegistered && trimmedKeyword !== '';

  const openAsk = () => {
    askForm.reset({ pstTtl: '', pstCn: '' });
    setAskOpen(true);
  };

  const closeAsk = () => {
    // 제출 중에는 닫지 않는다 — 닫으면 진행 중인 등록의 결과를 사용자가 볼 수 없다.
    if (!askingRef.current) setAskOpen(false);
  };

  const submitAsk = (event: React.FormEvent<HTMLFormElement>) => {
    void askForm.handleSubmit(async (values: AskFormValues) => {
    // 동기 lock — 제출 중 재클릭이 두 번째 문의를 만들지 못하게 한다.
    if (!canAsk || askingRef.current) return;
    askingRef.current = true;
    setAsking(true);
    try {
      await helpUserService.createQna({ qstnTtl: values.pstTtl, qstnCn: values.pstCn });
      toast('문의를 등록했습니다.', 'success');
      setAskOpen(false);
      // 방금 쓴 글이 목록에 보여야 등록됐다는 것을 사용자가 확인할 수 있다.
      setPage(1);
      void queryClient.invalidateQueries({ queryKey: helpKeys.listRoot });
    } catch (error: unknown) {
      /*
        구조적 필드 오류는 해당 입력으로 되돌리고, 그 밖의 실패는 토스트로 알린다.
        어느 쪽이든 입력값은 지우지 않는다 — 지우면 실패가 곧 글 손실이 된다.
      */
      if (!askForm.applyServerErrors(error)) {
        toast('문의를 등록하지 못했습니다. 입력 내용은 유지됩니다.', 'error');
      }
    } finally {
      askingRef.current = false;
      setAsking(false);
    }
    })(event);
  };

  /*
    [2026-10-26 ADR-0043 UX-04 / 2026-11-11 GAP-HELP-001] 종전 문의 내역은 행을 열 수 없어 1:1 문의에 달린 답을 읽을 길이 없었고,
    비밀 문의와 공개 질문이 같은 모양이었다. 제목으로 게시글 상세를 열고, 구분 열이 '1:1 문의'·'공개 질문' 을 말한다(서버 값 scrtYn).
    등록일은 yyyy-MM-dd 다. 상태 이름은 게시판 정본(QNA_STATUS_LABELS)을 쓴다 — '답변 대기' 는 답이 달려도 해결로 표시하기 전까지
    남는 상태라 실제 의미와 달랐다(UX-05).
  */
  const qnaColumns = [
    {
      header: '구분',
      accessor: (item: QNA) => (
        <span className="whitespace-nowrap rounded border border-border px-2 py-0.5 text-xs text-muted-foreground">
          {qnaKindLabel(item)}
        </span>
      ),
    },
    {
      header: '제목',
      accessor: (item: QNA) => (
        <Link
          href={qnaDetailHref(item)}
          className="font-bold text-foreground/80 hover:text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          {item.qstnTtl}
        </Link>
      ),
    },
    {
      header: '작성자',
      accessor: (item: QNA) => <span className="text-muted-foreground font-medium">{item.wrterNm}</span>
    },
    {
      header: '등록일',
      accessor: (item: QNA) => <span className="text-muted-foreground tabular-nums text-xs">{item.writngDe || '-'}</span>
    },
    {
      header: '상태',
      // 표 칸이라 연한 변형으로 그린다(badge.tsx) — StatusBadge 는 채움이다.
      accessor: (item: QNA) => {
        const solved = isQnaSolved(item.qnaSttsCd);
        return (
          <Badge variant={solved ? 'success-soft' : 'info-soft'} className="px-2.5 font-semibold">
            {solved ? QNA_STATUS_LABELS.SOLVED : QNA_STATUS_LABELS.OPEN}
          </Badge>
        );
      },
    }
  ];

  const loadFaqDetail = async (faqId: string) => {
    setFaqDetails((current) => ({ ...current, [faqId]: { status: 'loading' } }));
    try {
      const detail = await helpUserService.getFaqDetail(faqId);
      setFaqDetails((current) => ({
        ...current,
        [faqId]: { status: 'success', answer: detail.ansCn },
      }));
    } catch {
      setFaqDetails((current) => ({ ...current, [faqId]: { status: 'error' } }));
    }
  };

  const toggleFaq = (faqId: string) => {
    if (expandedFaq === faqId) {
      setExpandedFaq(null);
      return;
    }

    setExpandedFaq(faqId);
    if (!faqDetails[faqId]) void loadFaqDetail(faqId);
  };

  return (
    <WorkListPage
      title="도움말"
      description="자주 묻는 질문·도움말·온라인 매뉴얼을 읽거나 1:1 문의 내역을 조회합니다."
      breadcrumbItems={[{ label: '지원서비스' }, { label: '도움말' }]}
      filterStateKey="help-center"
      activeFilters={activeFilters}
      totalCount={loading || currentLoadError || !activeData || (tab === 'manual' && !libraryManuals) ? undefined : activeData.total + libraryCount}
      actions={user ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="md:hidden gap-1.5"
          aria-haspopup="dialog"
          onClick={(event) => openHelpChat(event.currentTarget)}
        >
          <MessageCircle size={16} aria-hidden="true" /> 매뉴얼 도우미
        </Button>
      ) : undefined}
      navigation={
        <TabList aria-label="도움말 구분" className={SEGMENT_LIST_CLASS}>
          <TabButton
            id={helpTabId('faq')}
            active={tab === 'faq'}
            onClick={() => changeTab('faq')}
            icon={<HelpCircle size={16} aria-hidden="true" />}
            label="FAQ 자주 묻는 질문"
          />
          <TabButton
            id={helpTabId('qna')}
            active={tab === 'qna'}
            onClick={() => changeTab('qna')}
            icon={<MessageCircle size={16} aria-hidden="true" />}
            label="1:1 Q&A 문의"
          />
          <TabButton
            id={helpTabId('guide')}
            active={tab === 'guide'}
            onClick={() => changeTab('guide')}
            icon={<BookOpen size={16} aria-hidden="true" />}
            label={GUIDE_TAB_COPY.guide.label}
          />
          <TabButton
            id={helpTabId('manual')}
            active={tab === 'manual'}
            onClick={() => changeTab('manual')}
            icon={<FileText size={16} aria-hidden="true" />}
            label={GUIDE_TAB_COPY.manual.label}
          />
        </TabList>
      }
      filter={
        <InlineSearchField
          inputId="help-search"
          label="도움말 키워드"
          hint={caseSensitiveSearch ? '제목에서 대소문자를 구분해 검색합니다.' : '제목에서 대소문자 구분 없이 검색합니다.'}
          onClear={searchKeyword.length > 0 ? handleClearSearch : undefined}
          className="min-w-[min(15rem,100%)] max-w-xl"
        >
          <Input
            ref={searchInputRef}
            id="help-search"
            type="text"
            aria-label="도움말 키워드 검색"
            aria-describedby="help-search-hint"
            placeholder={caseSensitiveSearch ? '제목 검색(대소문자 구분)' : '제목 검색'}
            value={searchKeyword}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
              updateListState({ keyword: e.target.value, page: 1 });
              setExpandedFaq(null);
            }}
            onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => {
              if (
                e.key === 'Escape'
                && !e.defaultPrevented
                && !e.nativeEvent.isComposing
                && e.nativeEvent.keyCode !== 229
              ) {
                e.preventDefault();
                handleClearSearch();
              }
            }}
          />
        </InlineSearchField>
      }
    >
      <nav aria-label="이용 정책" className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <Button asChild variant="link" size="sm" className="px-0">
          <Link href="/help/policies/PRIVACY">개인정보 처리 방침</Link>
        </Button>
        <Button asChild variant="link" size="sm" className="px-0">
          <Link href="/help/policies/COPYRIGHT">저작권 정책</Link>
        </Button>
      </nav>
      <TabPanel id={HELP_TABPANEL_ID} aria-labelledby={helpTabId(tab)} className="space-y-6">
        {tab === 'guide' || tab === 'manual' ? (
          <div key={`${tab}-content`} className="space-y-6">
            {showLibrary && (
              <ManualLibrary
                manuals={libraryManuals}
                failed={libraryQuery.isError}
                onRetry={() => { void libraryQuery.refetch(); }}
              />
            )}
            {tab === 'manual' && showRegistered && (
              <h2 className="text-lg font-bold text-foreground">등록된 온라인 매뉴얼</h2>
            )}
            {(tab === 'guide' || showRegistered) && (
              <HelpGuideList
                tab={tab}
                guides={guides}
                loading={loading}
                error={currentLoadError}
                onRetry={retryLoad}
                searchKeyword={searchKeyword}
              />
            )}
          </div>
        ) : tab === 'faq' ? (
          <div key="faq-content" className="space-y-6">
            {currentLoadError ? (
              <ErrorStateDisplay error={currentLoadError} onRetry={retryLoad} className="bg-card border border-dashed border-border" />
            ) : loading ? (
              <p role="status" className="py-12 text-center text-sm text-muted-foreground">자주 묻는 질문을 불러오는 중…</p>
            ) : faqs.length === 0 ? (
              <EmptyStateDisplay message={emptyResultMessage(searchKeyword, "등록된 자주 묻는 질문이 없습니다.")} className="bg-card border border-dashed border-border" />
            ) : (
              faqs.map((faq) => (
                <div key={faq.faqId} className="overflow-hidden rounded-lg border border-border bg-card transition-colors hover:border-primary/40">
                  <button
                    id={`faq-question-${faq.faqId}`}
                    aria-controls={`faq-answer-${faq.faqId}`}
                    aria-expanded={expandedFaq === faq.faqId}
                    onClick={() => toggleFaq(faq.faqId)}
                    className="group flex w-full items-center justify-between gap-4 px-5 py-4 text-left"
                  >
                    <span className="flex items-start gap-3 text-base font-semibold text-foreground transition-colors group-hover:text-primary sm:text-lg">
                      <span className="text-primary text-3xl">Q.</span> {faq.qstnTtl}
                    </span>
                    <div className={cn("flex size-9 shrink-0 items-center justify-center rounded-md transition-all", expandedFaq === faq.faqId ? "rotate-180 bg-primary text-primary-foreground" : "bg-muted text-muted-foreground group-hover:bg-accent")}>
                      <ChevronDown size={20} aria-hidden="true" />
                    </div>
                  </button>
                  {expandedFaq === faq.faqId && (
                    <div
                      id={`faq-answer-${faq.faqId}`}
                      role="region"
                      aria-labelledby={`faq-question-${faq.faqId}`}
                      className="px-5 pb-5 pt-1"
                    >
                      <div
                        className="flex items-start gap-3 rounded-md border border-border bg-accent/30 p-4 text-sm leading-relaxed text-foreground sm:text-base"
                      >
                        <span className="text-primary text-3xl font-bold shrink-0 pt-0.5">A.</span>
                        <FaqAnswer
                          state={faqDetails[faq.faqId] ?? { status: 'loading' }}
                          onRetry={() => void loadFaqDetail(faq.faqId)}
                        />
                      </div>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        ) : (
          <div
            key="qna-content"
            className="space-y-4 overflow-hidden rounded-lg border border-border bg-card p-5"
          >
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-4">
                  <div className="space-y-1">
                      {/*
                        종전 제목은 '나의 문의 내역' 이었다. 목록은 그렇게 좁혀지지 않는다 —
                        서버는 이 게시판의 공개 글 전체에 내 비밀 글을 더해 돌려준다
                        (BoardPredicate: scrtYn='N' OR userId=나). 개인 목록으로 부르면
                        남의 공개 문의가 내 것처럼 읽힌다.
                      */}
                      <h3 className="text-lg font-semibold tracking-tight">문의 내역</h3>
                      <p className="text-xs font-medium text-muted-foreground">
                        내가 남긴 1:1 문의와 공개된 문의를 함께 보여 줍니다. 1:1 문의는 작성자와 관리자만 볼 수 있습니다.
                        제목을 누르면 문의와 답변을 봅니다.
                      </p>
                      {/*
                        [2026-10-26 ADR-0043 UX-04·NAV-11] 같은 Q&A 게시판에 입구가 둘이다 — 여기(나만 볼 1:1 문의)와 지식 허브 질의응답
                        (모두가 보는 공개 질문). 지식 허브가 이 화면을 안내하듯 이 화면도 그쪽을 안내한다. 도움말 기능은 게시판 기능을
                        요구하므로(config/modules/help.json) 이 링크는 도움말이 있는 구성에서 늘 닿는다.
                      */}
                      <p className="text-xs font-medium text-muted-foreground">
                        모두에게 묻고 답하려면{' '}
                        <Link href="/admin/help/qna" className="text-primary underline underline-offset-2 hover:text-primary/80">
                          지식 허브 질의응답
                        </Link>
                        을 이용하세요.
                      </p>
                  </div>
                  {canAsk && (
                    <Button size="sm" onClick={openAsk} className="gap-2 shrink-0">
                      <PlusCircle size={16} aria-hidden="true" /> 새로운 문의 작성
                    </Button>
                  )}
              </div>
              <StandardDataTable
                columns={qnaColumns}
                data={qnas}
                accessibleLabel="문의 내역"
                keyField="qaId"
                loading={loading}
                error={currentLoadError}
                onRetry={retryLoad}
                emptyMessage={emptyResultMessage(searchKeyword, "등록된 Q&A 문의 내역이 없습니다.")}
                className="border-none shadow-none rounded-none"
              />

              <StandardModal isOpen={askOpen} onClose={closeAsk} closeDisabled={asking} title="1:1 문의 작성" maxWidth="xl">
                <Form {...askForm}>
                  {/* noValidate — 브라우저 기본 말풍선 대신 요약·인라인·첫 오류 포커스가 소유한다. */}
                  <form onSubmit={submitAsk} noValidate className="space-y-6 text-left">
                    <FormErrorSummary labels={ASK_FORM_LABELS} onNavigate={askForm.focusError} />

                    <FormField
                      control={askForm.control}
                      name="pstTtl"
                      required
                      render={({ field }) => (
                        <FormItem className="space-y-2">
                          <FormLabel className="text-sm font-bold text-foreground">제목</FormLabel>
                          <FormControl>
                            <Input {...field} maxLength={TITLE_MAX} placeholder="무엇을 도와드릴까요?" />
                          </FormControl>
                          <FormMessage className="text-xs font-bold text-destructive-emphasis" />
                        </FormItem>
                      )}
                    />

                    <FormField
                      control={askForm.control}
                      name="pstCn"
                      required
                      render={({ field }) => (
                        <FormItem className="space-y-2">
                          <FormLabel className="text-sm font-bold text-foreground">내용</FormLabel>
                          <FormControl>
                            <textarea
                              {...field}
                              maxLength={CONTENT_MAX}
                              placeholder="문의 내용을 입력해 주세요."
                              className="w-full min-h-[180px] rounded-lg border border-input bg-muted/40 p-4 focus:bg-card focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden transition-all resize-y"
                            />
                          </FormControl>
                          <p className="text-xs text-muted-foreground">
                            등록한 문의는 작성자와 관리자만 볼 수 있습니다.
                          </p>
                          <FormMessage className="text-xs font-bold text-destructive-emphasis" />
                        </FormItem>
                      )}
                    />

                    <p role="status" className={canAsk ? 'sr-only' : 'text-sm text-destructive-emphasis'}>
                      {!canAsk && '문의 등록 권한이 없습니다.'}
                    </p>
                    <div className="flex justify-end gap-3 pt-2">
                      <Button type="button" variant="outline" onClick={closeAsk} disabled={asking}>
                        취소
                      </Button>
                      <Button type="submit" disabled={!canAsk || asking} aria-busy={asking}>
                        {asking ? '등록 중…' : '문의 등록'}
                      </Button>
                    </div>
                  </form>
                </Form>
              </StandardModal>
          </div>
        )}
        {showRecovery && (
          <EmptyRecoveryBar
            className="mt-3"
            focusTargetRef={searchInputRef}
            onResetAll={handleClearSearch}
          />
        )}
        {!loading && !currentLoadError && (
          <PagePagination
            total={activeData?.total}
            page={page}
            size={pageSize}
            onPageChange={changePage}
          />
        )}
      </TabPanel>
    </WorkListPage>
  );
}

function FaqAnswer({ state, onRetry }: { state: FaqDetailState; onRetry: () => void }) {
  if (state.status === 'loading') {
    return <p role="status" className="whitespace-pre-line">답변을 불러오는 중입니다.</p>;
  }

  if (state.status === 'error') {
    return (
      <div className="space-y-4">
        <p role="alert">답변을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.</p>
        <Button type="button" variant="outline" onClick={onRetry}>
          답변 다시 불러오기
        </Button>
      </div>
    );
  }

  return (
    <p className="whitespace-pre-line">
      {state.answer || '등록된 답변 내용이 없습니다.'}
    </p>
  );
}

/** 두 탭이 고르는 패널(하나)과 탭 id. */
const HELP_TABPANEL_ID = 'help-tabpanel';
const helpTabId = (value: string) => `help-tab-${value}`;

interface TabButtonProps {
  id: string;
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
}

function TabButton({ id, active, onClick, icon, label }: TabButtonProps) {
  return (
    <Tab
      id={id}
      selected={active}
      aria-controls={HELP_TABPANEL_ID}
      onClick={onClick}
      className={segmentItemClass(active)}
    >
      {icon}
      {label}
    </Tab>
  );
}
