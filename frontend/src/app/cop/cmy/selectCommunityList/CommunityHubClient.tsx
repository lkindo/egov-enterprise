'use client';

import { useState, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { WorkListPage } from '@/app/components/patterns/work-list-page';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { StandardDataTable, Column } from '@/app/components/ui/standard-data-table';
;
import { Button } from '@/components/ui/button';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { RefreshCcw, Calendar, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { communityUserService } from '@/services/business/user/community/CommunityUserService';
import { CommunityVO } from '@/types/business/community';
import Link from 'next/link';
import { useAuth } from '@/contexts/AuthContext';
import { PageResponse } from '@/types/foundation/system';
import { communityKeys } from '@/queries/community-keys';

export default function CommunityHubClient({ 
  initialData 
}: { 
  initialData: PageResponse<CommunityVO>;
}) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const [page, setPage] = useState(1);
  /** 페이지당 건수(A1 필수). URL 에는 싣지 않는다. */
  const [pageSize, setPageSize] = useState(10);
  const [searchKeyword, setSearchKeyword] = useState('');
  // 'managed' = 내가 개설한 커뮤니티. 서버에 소유자 필터 파라미터가 없어
  // 현재 조회된 페이지 안에서만 추리는 클라이언트 필터다.
  // 'joined' = 내가 승인된 회원인 커뮤니티(GAP-CMTY-001). 서버가 거르므로 페이지·건수가 그 결과 기준이다.
  const [filter, setFilter] = useState<'all' | 'managed' | 'joined'>('all');
  const joinedOnly = filter === 'joined';
  const authorizationScope = `${user?.id ?? ''}:${user?.esntlId ?? ''}:${user?.authorizationVersion ?? ''}`;
  const [initialAuthorizationScope] = useState(authorizationScope);

  const { data, isPending: isListPending, error, refetch } = useQuery({
    queryKey: [...communityKeys.listRoot, authorizationScope, searchKeyword, page, pageSize, joinedOnly] as const,
    /*
     * [2026-08-25 실측 수정] 종전에는 `pageIndex`·`searchKeyword` 를 보냈는데
     * CommunityApiController 는 **page(1부터, ADR-0036) / size** 와
     * `searchCnd`·`searchWrd` 를 읽는다. ApiService 의 매핑도 `page → pageIndex` 한 방향뿐이라
     * 두 값 모두 서버에 닿지 않았다 — 페이지를 넘겨도 같은 목록이 오고, 검색어는 무시됐다.
     * 서버가 이름 검색을 `searchCnd === '0'` 분기로만 지원하므로 그 값을 함께 보낸다.
     */
    queryFn: () => communityUserService.getCommunityList({
      page,
      size: pageSize,
      searchCnd: '0',
      searchWrd: searchKeyword,
      ...(joinedOnly ? { joined: true } : {}),
    }),
    initialData: (authorizationScope === initialAuthorizationScope && page === 1 && !searchKeyword && pageSize === 10 && !joinedOnly) ? initialData : undefined,
    placeholderData: undefined,
  });

  const communities = useMemo(() => {
    const list = (data?.list || []) as CommunityVO[];
    if (filter === 'managed') {
      return list.filter((item) => item.createdByMe === true);
    }
    return list;
  }, [data, filter]);

  const columns: Column<CommunityVO>[] = [
    {
      header: '커뮤니티',
      accessor: (item) => (
        <div className="flex items-center gap-6 py-2">
          <div className="w-14 h-11 rounded-[var(--radius-hub-item)] bg-surface-inverse flex items-center justify-center text-surface-inverse-foreground font-bold text-xs shadow-lg">
            CM
          </div>
          <div className="space-y-1">
            <h4 className="text-md font-bold tracking-tighter leading-none text-foreground group-hover:text-primary transition-colors">
              {item.cmntyNm}
            </h4>
            <p className="text-xs font-bold tracking-tight text-muted-foreground">
              SN_{item.cmntySn}
            </p>
          </div>
        </div>
      )
    },
    {
      header: '소개',
      accessor: (item) => (
        <p className="text-sm text-muted-foreground font-bold line-clamp-1 max-w-md">
          &quot;{item.cmntyIntroCn || '등록된 소개 정보가 없습니다.'}&quot;
        </p>
      )
    },
    // 서버가 제공하지 않는 관리자 표시명은 추측하지 않는다. 개설자 필터는 createdByMe를 사용한다.
    {
      header: '개설일',
      accessor: (item) => (
        <div className="flex items-center gap-3 text-muted-foreground font-bold text-xs tracking-tight">
          <Calendar size={14} /> {item.crtDt?.substring(0, 10)}
        </div>
      )
    },
    {
      header: '이동',
      accessor: (item) => (
        <Button asChild size="icon" className="rounded-[var(--radius-hub-item)] bg-muted border border-border/60 text-foreground hover:bg-surface-inverse hover:text-surface-inverse-foreground transition-all group">
          <Link href={`/cop/cmy/selectCommunityDetail/${item.cmntySn}`} aria-label={`${item.cmntyNm || '커뮤니티'} 상세 보기`}>
            <ChevronRight size={18} aria-hidden="true" />
          </Link>
        </Button>
      )
    }
  ];

  return (
    /*
      [정직성] 종전 좌측 지표 카드의 '일일 상호작용 1.2k+'·'지식 자산 건수 4.8k+' 는 계측 원천이
      없는 고정 문구였고(ADR-0003 위장 금지), 'AI 추천 커뮤니티 탐색'·'커뮤니티 개설 신청' 은
      onClick 이 없는 死버튼이었다(카탈로그 G10). 근거 없는 값과 죽은 컨트롤을 제거한다.
    */
    <WorkListPage
      title="커뮤니티 목록"
      description="전사 소모임과 지식 공유 커뮤니티를 조회합니다."
      breadcrumbItems={[{ label: '협업 서비스' }, { label: '커뮤니티 공간' }]}
      filterStateKey="cop-community-list"
      totalCount={error || filter === 'managed' ? undefined : data?.total}
      actions={
        <Button
          variant="outline"
          size="sm"
          aria-label="커뮤니티 목록 새로고침"
          onClick={() => queryClient.invalidateQueries({ queryKey: communityKeys.listRoot })}
          className="gap-2"
        >
          <RefreshCcw size={16} className={cn(isListPending && "animate-spin")} aria-hidden="true" />
          새로고침
        </Button>
      }
      filter={
        <div className="space-y-[var(--form-gap)]">
          {/* [2026-10-01] 조회 시점은 '조회'·Enter 다(카탈로그 G2) — 종전에는 글자마다 서버를 조회하고 페이지를
              1로 돌리지 않아, 3페이지에서 검색하면 빈 화면이 나올 수 있었다. */}
          <KeywordFilter
            label="커뮤니티명"
            placeholder="커뮤니티 검색"
            value={searchKeyword}
            onSearch={(keyword) => { setSearchKeyword(keyword); setPage(1); }}
          />
          <div role="group" aria-label="조회 범위" className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant={filter === 'all' ? 'default' : 'outline'}
              aria-pressed={filter === 'all'}
              onClick={() => { setFilter('all'); setPage(1); }}
            >
              전체 목록
            </Button>
            <Button
              type="button"
              size="sm"
              variant={filter === 'managed' ? 'default' : 'outline'}
              aria-pressed={filter === 'managed'}
              onClick={() => { setFilter('managed'); setPage(1); }}
              title="내가 개설한 커뮤니티만 현재 페이지에서 추립니다"
            >
              관리 중인 공간
            </Button>
            {/* [GAP-CMTY-001] 가입 여부는 tb_cmnty_user_map 에만 있다 — 서버가 승인 회원(P)인 커뮤니티로 거른다(joined=true). */}
            <Button
              type="button"
              size="sm"
              variant={filter === 'joined' ? 'default' : 'outline'}
              aria-pressed={filter === 'joined'}
              onClick={() => { setFilter('joined'); setPage(1); }}
            >
              내 가입 커뮤니티
            </Button>
            {filter === 'managed' && (
              <span className="text-xs text-muted-foreground">현재 페이지에서 내가 개설한 공간만 표시합니다.</span>
            )}
          </div>
        </div>
      }
    >
      <StandardDataTable<CommunityVO>
        accessibleLabel="커뮤니티 목록"
        columns={columns}
        data={communities}
        loading={isListPending}
        error={error as Error | null}
        onRetry={() => refetch()}
        keyField="cmntySn"
        emptyMessage={filter === 'managed'
          ? "이 페이지에는 내가 개설한 커뮤니티가 없습니다."
          : filter === 'joined'
            ? emptyResultMessage(searchKeyword, '가입한 커뮤니티가 없습니다.')
            : emptyResultMessage(searchKeyword, '등록된 커뮤니티가 없습니다.')}
        pagination={{
          currentPage: page,
          totalPages: data?.totalPage || 1,
          pageSize,
          onPageSizeChange: (size) => { setPageSize(size); setPage(1); },
          onPageChange: (p) => setPage(p)
        }}
      />
    </WorkListPage>
  );
}
