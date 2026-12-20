'use client';

import { useState, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import {
  Plus, Eye,
  ChevronRight, MessageSquare,
  User, Layers, Sparkles, AlertTriangle, RefreshCcw
} from 'lucide-react';
import { boardUserService } from '@/services/business/user/board/BoardUserService';
import { BoardPost } from '@/types/business/board';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import { cn } from '@/lib/utils';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { HubListSkeleton } from '@/components/ui/hub/HubSkeleton';
import { PagePagination } from '@/components/common/PagePagination';
import { NOTICE_BOARD_ID } from '@/config/board-ids';
import { useBoardOptions } from '@/hooks/api/use-board-options';
import { normalizeRouteKey } from '@/lib/navigation/url-state-values';
import { usePageClamp } from '@/lib/hooks/use-page-clamp';
import { communityKeys } from '@/queries/community-keys';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { failureMessage } from '@/lib/safe-error-log';
import { keepPreviousPageData } from '@/lib/query/list-query-defaults';

const DEFAULT_BBS_ID = NOTICE_BOARD_ID; // 공지사항 기본값

const PAGE_SIZE = 10;

function CommunityBoardContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user } = useAuth();
  const canCreatePost = canPermission(user, 'BOARD_CREATE');

  const [searchWrd, setSearchWrd] = useState('');
  // [2026-11-08] 주소의 게시판 ID 는 형식이 맞을 때만 쓰고, 다시 실을 때는 인코딩한다(URL 상태 소급 확인).
  const [bbsId, setBbsId] = useState(normalizeRouteKey(searchParams.get('bbsId')) ?? DEFAULT_BBS_ID);
  // 선택지는 서버의 사용자 선택지 API 에서 채운다(ADR-0040 결정 11 — 사용 중이고 내가 열 수 있는 게시판만). 하드코딩 목록에는
  // 시드에 없는 게시판이 섞여 있었고 라벨도 실제 게시판명과 어긋나 있었다(같은 ID 를 '갤러리 게시판'/'업무게시판' 으로 각각 표기).
  const {
    options: boardOptions,
    isLoading: boardOptionsLoading,
    error: boardOptionsError,
    refetch: refetchBoardOptions,
  } = useBoardOptions();
  const [page, setPage] = useState(1); // 1부터 (서버 page 와 같은 번호, ADR-0036)

  // 조회 시점은 `조회` 또는 Enter 다(카탈로그 G2, Phase 2 커뮤니티 후속 C1b). 종전에는 입력을 300ms 디바운스해
  // 타이핑 도중에도 조회했다. searchWrd 는 적용된 검색어이고, 입력 중인 값은 KeywordFilter 가 갖는다.
  // 감사 P1-1: isError/error/refetch 를 구조분해해 조회 실패를 "게시글 0건"으로 위장하지 않는다.
  const { data: boardData, isPending: boardPending, isError, error, refetch, isFetching } = useQuery({
    queryKey: [...communityKeys.boardPostsRoot, bbsId, searchWrd, page],
    queryFn: () => boardUserService.getPosts(bbsId, {
      page: page,
      size: PAGE_SIZE,
      searchWrd,
      searchCnd: '0'
    }),
    // 쪽·검색어를 바꾸는 동안은 이전 목록을 두되, 다른 게시판의 글을 이 게시판의 것처럼 보이지 않게 한다.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[communityKeys.boardPostsRoot.length] === bbsId ? keepPreviousPageData(previous) : undefined,
  });

  const posts = boardData?.list || [];
  const totalCount = boardData?.total || 0;
  // 보던 쪽이 없어지면(다른 사람이 글을 지워 전체가 줄었을 때) 마지막 쪽으로 옮긴다 — 한 쪽뿐이면 쪽 번호를 그리지 않으므로
  // 빈 쪽에 남으면 돌아갈 단추가 없다.
  usePageClamp({
    page,
    totalPages: Math.ceil(totalCount / PAGE_SIZE),
    ready: boardData !== undefined && !isFetching && !isError,
    onPageChange: setPage,
  });

  const handleRowClick = (item: BoardPost) => {
    router.push(`/admin/community/boards/detail?bbsId=${encodeURIComponent(item.bbsId || bbsId)}&pstSn=${item.pstSn}`);
  };

  return (
    <div className="space-y-12 pb-24">
      {/* 1. Hub Header Matrix */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-10 px-2">
        <div className="space-y-3">
          <h1 className="text-xl font-bold tracking-tight text-foreground">
            게시글 <span className="text-primary">모아보기</span>
          </h1>
          <p className="text-sm font-bold text-muted-foreground max-w-lg leading-relaxed">
            게시판을 선택해 조직 내 공지와 게시글을 한 곳에서 확인합니다.
          </p>
        </div>
        <div className="flex items-center gap-4">
          {canCreatePost && (
            <button
              onClick={() => router.push(`/admin/community/boards/insert-board-article?bbsId=${encodeURIComponent(bbsId)}`)}
              className="h-[var(--control-h)] px-10 rounded-lg bg-surface-inverse text-surface-inverse-foreground dark:bg-primary dark:text-primary-foreground hover:bg-primary hover:text-primary-foreground transition-colors font-bold tracking-widest text-xs shadow-2xl flex items-center gap-3 group"
            >
              <Plus className="w-5 h-5" aria-hidden="true" /> 새 게시글
            </button>
          )}
        </div>
      </div>

      {/* 2. Search & Filter Matrix */}
      <div className="px-2">
        <div className="hub-glass-premium p-8 rounded-lg border-2 border-border/50 shadow-2xl">
          <KeywordFilter
            label="제목"
            placeholder="제목으로 게시글 검색"
            value={searchWrd}
            onSearch={(keyword) => {
              setSearchWrd(keyword);
              // 감사 P1-8: 3페이지에서 검색하면 빈 화면이 되던 결함 — 조회하면 첫 페이지로 되돌린다.
              setPage(1);
            }}
          >
            <div className="flex items-end gap-3">
              <NativeSelect
                value={bbsId}
                onChange={(e) => {
                  setBbsId(e.target.value);
                  setPage(1);
                }}
                className="px-8 bg-card border-2 rounded-lg font-bold text-xs tracking-widest focus:border-ring transition-all shadow-sm"
                aria-label="게시판 선택"
              >
                {/* 현재 선택값(주소의 bbsId·기본값)이 선택지에 없으면 선택이 풀린 것처럼 보이므로 그 값을 남겨 둔다.
     선택지가 비었거나 불러오지 못한 사실은 아래 안내가 따로 말한다. */}
                {!boardOptions.some((option) => option.value === bbsId) && (
                  <option value={bbsId}>{bbsId}</option>
                )}
                {boardOptions.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </NativeSelect>
              {/* 감사 P1-6: 핸들러가 없던 '상세 필터' 버튼은 삭제하고, 실제로 동작하는 새로고침(refetch)만 남긴다. */}
              <Button
                type="button"
                variant="outline"
                onClick={() => void refetch()}
                disabled={isFetching}
                size="icon"
                className="rounded-lg border-2 border-border shadow-sm"
                aria-label="목록 새로고침"
                title="목록 새로고침"
              >
                <RefreshCcw size={20} className={cn(isFetching && 'animate-spin')} aria-hidden="true" />
              </Button>
            </div>
          </KeywordFilter>
          {/* [2026-10-23 ADR-0040 결정 11] 선택지가 비었거나 실패하면 폴백으로 덮지 않고 사실대로 알린다. */}
          {!boardOptionsLoading && boardOptionsError ? (
            <p role="status" className="mt-4 flex items-center gap-2 text-sm font-medium text-destructive-emphasis">
              게시판 목록을 불러오지 못했습니다.
              <Button type="button" variant="link" className="h-auto p-0" onClick={() => void refetchBoardOptions()}>
                다시 불러오기
              </Button>
            </p>
          ) : !boardOptionsLoading && boardOptions.length === 0 ? (
            <p role="status" className="mt-4 text-sm font-medium text-muted-foreground">
              지금 이용할 수 있는 게시판이 없습니다.
            </p>
          ) : null}
        </div>
      </div>

      {/* 3. Knowledge Streams Matrix (List) */}
      <div className="px-2">
        {boardPending ? (
          <HubListSkeleton />
        ) : isError ? (
          /* 감사 P1-1: 조회 실패를 빈 목록으로 위장하지 않고, 사유와 재시도를 화면에 노출한다. */
          <div
            role="alert"
            className="hub-glass-premium p-16 rounded-lg border-2 border-destructive/30 flex flex-col items-center justify-center text-center space-y-6"
          >
            <AlertTriangle size={48} className="text-destructive-emphasis" aria-hidden="true" />
            <div className="space-y-2">
              <h3 className="text-xl font-bold text-foreground tracking-tight">게시글을 불러오지 못했습니다</h3>
              <p className="text-sm font-medium text-muted-foreground max-w-md mx-auto leading-relaxed">
                {failureMessage(error, '네트워크 또는 서버 오류로 목록 조회에 실패했습니다.')}
              </p>
            </div>
            <Button type="button" onClick={() => void refetch()} className="gap-2">
              <RefreshCcw size={16} aria-hidden="true" /> 다시 시도
            </Button>
          </div>
        ) : posts.length === 0 ? (
          <div className="hub-glass-premium p-32 rounded-lg border-4 border-dashed border-border flex flex-col items-center justify-center text-center space-y-8">
            <Layers size={64} className="text-muted-foreground/40" aria-hidden="true" />
            <div className="space-y-4">
              <h3 className="text-2xl font-bold text-foreground tracking-tight">표시할 게시글이 없습니다</h3>
              <p className="text-sm font-medium text-muted-foreground max-w-xs mx-auto leading-relaxed">
                {emptyResultMessage(searchWrd, '선택한 게시판에 등록된 게시글이 없습니다.')}
              </p>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {posts.map((item, idx) => (
              <div
                key={item.pstSn}
                onClick={() => handleRowClick(item)}
                /* 감사 P1-10: onClick 만 있던 비인터랙티브 div → 키보드(Enter/Space) 조작과 포커스 이동이 가능하도록 보강 */
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleRowClick(item);
                  }
                }}
                tabIndex={0}
                className="group flex flex-col md:flex-row md:items-center justify-between p-8 bg-card border-2 border-border rounded-lg hover:border-primary/20 transition-colors cursor-pointer relative overflow-hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
                role="button"
                aria-label={`${item.pstTtl} 게시글 보기`}
              >
                <div className="absolute top-0 right-0 p-8 opacity-[0.02] grayscale group-hover:grayscale-0 group-hover:opacity-10 pointer-events-none">
                  <MessageSquare size={120} className="text-primary" />
                </div>
                <div className="flex gap-8 items-start md:items-center relative z-10 flex-1">
                  <div className="w-16 h-11 rounded-lg bg-muted flex flex-col items-center justify-center border border-border group-hover:bg-primary/5 transition-colors shrink-0">
                    {/*
 감사 P1-5/死코드: 과거 `(item as any).noticeYn === 'Y'` 분기는 BoardDto(generated-api.d.ts)에
 존재하지 않는 필드를 캐스팅으로 읽어 항상 false 였다(= 공지 배지가 한 번도 렌더되지 않음).
 계약에 없는 값을 화면 표시의 근거로 삼지 않도록 분기를 제거하고 번호만 표기한다.
 */}
                    <span className="text-xs font-bold text-muted-foreground leading-none mb-1">번호</span>
                    <span className="text-xl font-bold text-foreground font-mono">{idx + 1 + (page - 1) * PAGE_SIZE}</span>
                  </div>
                  <div className="space-y-3 flex-1">
                    <div className="flex items-center gap-3">
                      <span className="text-xs font-bold text-muted-foreground tracking-widest">{item.crtDt?.substring(0, 10)}</span>
                    </div>
                    <h3 className="text-xl md:text-2xl font-bold text-foreground tracking-tighter leading-tight group-hover:text-primary transition-colors ">
                      {item.pstTtl}
                    </h3>
                    {/* 감사 P1-5: 'Access Granted'(권한과 무관한 고정 문구)는 근거 없는 표시라 제거하고, 실제 값만 남긴다. */}
                    <div className="flex flex-wrap items-center gap-6 text-xs font-bold text-muted-foreground tracking-tight">
                      <span className="flex items-center gap-2 bg-muted px-3 py-1 rounded-lg"><User size={12} className="text-primary" aria-hidden="true" /> {item.userNm}</span>
                      <span className="flex items-center gap-2"><Eye size={12} aria-hidden="true" /> 조회 {item.inqCnt ?? 0}</span>
                      <span className="flex items-center gap-2"><MessageSquare size={12} aria-hidden="true" /> 댓글 {item.commentCnt ?? 0}</span>
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-4 mt-6 md:mt-0 relative z-10">
                  <div className="w-12 h-12 rounded-lg border-2 border-border flex items-center justify-center group-hover:border-primary/30 group-hover:bg-primary/5 transition-colors">
                    <ChevronRight size={20} className="text-muted-foreground/50 group-hover:text-primary transition-colors" aria-hidden="true" />
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 4. Footer Matrix */}
      {/* 받은 값이 없으면(첫 조회 중·오프라인 멈춤) 총 건수를 모른다 — '총 0건'으로 단정하지 않는다. 실패면 모른다고 말한다. */}
      {isError || boardData !== undefined ? (
        <div className="flex justify-center pt-10">
          <div className="inline-flex flex-wrap items-center justify-center gap-6 px-10 py-4 bg-muted rounded-lg border border-border shadow-xl">
            <div className="flex items-center gap-3">
              <Sparkles size={16} className="text-primary" aria-hidden="true" />
              {isError ? (
                <span className="text-xs font-bold text-muted-foreground">게시글 수를 확인할 수 없습니다.</span>
              ) : (
                <span className="text-xs font-bold text-muted-foreground tracking-widest">총 <span className="text-foreground font-mono">{totalCount.toLocaleString()}</span>건</span>
              )}
            </div>
            {/* 쪽 번호는 공용 컴포넌트의 창(현재 쪽 둘레 5칸·처음·끝)으로 그린다. 전체 쪽 수만큼 단추를 만들면 글이 많은
                게시판에서 단추가 수만 개가 된다. 한 쪽뿐이면 그리지 않는다. */}
            {totalCount > PAGE_SIZE ? (
              <>
                <div className="w-px h-6 bg-border" />
                {/* 공용 컴포넌트의 위 여백은 표 아래에 둘 때를 위한 것이다 — 이 줄에서는 총 건수와 높이를 맞춘다. 쪽 번호는 좁은
                    화면에서 줄을 바꾼다 — 이 줄은 좌우 여백이 커서 한 줄로 두면 넘친다. */}
                <div className="[&>div]:mt-0 [&_ul]:flex-wrap [&_ul]:justify-center">
                  <PagePagination total={totalCount} page={page} size={PAGE_SIZE} onPageChange={setPage} />
                </div>
              </>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default function CommunityBoardClient() {
  return (
    <Suspense fallback={
      <div className="space-y-6 max-w-7xl mx-auto px-4 md:px-0 py-8 animate-pulse">
        <h1 className="sr-only">게시글을 불러오는 중</h1>
        {/* PageHeader 1:1 스켈레톤 */}
        <div className="flex justify-between items-center pb-6 border-b border-border">
          <div className="space-y-2 w-1/3">
            <div className="h-8 bg-muted rounded-lg w-3/4" />
            <div className="h-4 bg-muted/80 rounded-lg w-1/2" />
          </div>
          <div className="h-10 bg-muted rounded-lg w-28" />
        </div>
        {/* 조회 조건(검색어·게시판 선택) 영역 스켈레톤 */}
        <div className="h-16 bg-muted/80 rounded-xl border border-border" />
        {/* StandardDataTable 1:1 스켈레톤 */}
        <div className="space-y-3">
          <div className="h-12 bg-muted/80 rounded-lg" />
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="h-16 bg-muted/50 rounded-lg border border-border" />
          ))}
        </div>
      </div>
    }>
      <CommunityBoardContent />
    </Suspense>
  );
}
