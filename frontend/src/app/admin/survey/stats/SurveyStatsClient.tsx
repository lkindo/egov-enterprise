'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ReportPage } from '@/app/components/patterns/report-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { pollUserService } from '@/services/business/user/poll/PollUserService';
import type { OnlinePollDto } from '@/types/business/poll';
import { StandardDataTable, Column } from '@/app/components/ui/standard-data-table';
import { toDisplayYmd } from '@/lib/format-date';
import { useTodayStorageYmd } from '@/lib/hooks/use-today-ymd';
import { getPollStatus, POLL_STATUS_LABEL } from '@/lib/poll-status';
import { surveyKeys } from '@/queries/survey-keys';

const PAGE_SIZE = 10;

/** 비공개 항목이 하나라도 있으면 부분 합계를 전체 응답 수로 표시할 수 없다. */
function sumVisibleCounts(counts: readonly (number | null | undefined)[]): number | null {
  let total = 0;
  for (const count of counts) {
    if (count == null) return null;
    total += count;
  }
  return total;
}

function totalResponses(poll: OnlinePollDto): number | null {
  return poll.pollArticles ? sumVisibleCounts(poll.pollArticles.map(item => item.pollIemCo)) : null;
}

export default function SurveyStatsClient({ embedded = false }: { embedded?: boolean }) {
  const [page, setPage] = useState(1); // 1부터 (표·서버 page 와 같은 번호, ADR-0036)
  // 검색어는 KeywordFilter 의 `조회`/Enter 로 확정된다 — 디바운스를 더하면 조회가 늦고, 2쪽 이상에서는 옛 검색어로 1쪽을 한 번 더 부른다.
  const [keyword, setKeyword] = useState('');

  // 상태 판정 기준일은 저장 포맷과 같은 'yyyyMMdd' 8자.
  const todayYmd = useTodayStorageYmd();

  const { data, isPending: isListPending, isError, error, refetch, isPlaceholderData, isFetching } = useQuery({
    queryKey: surveyKeys.adminSurveyStats(page, keyword),
    // [결정 21] 여론조사 통계는 여론조사(유형 001·002)만 센다.
    queryFn: () => pollUserService.getPollList({ searchKeyword: keyword, page, size: PAGE_SIZE, kind: 'SATISFACTION' }),
  });

  const polls: OnlinePollDto[] = data?.list || [];
  const totalCount = data?.total ?? 0;
  const showSummary = data?.total != null && !isError && !isPlaceholderData;
  const pageResponseSum = sumVisibleCounts(polls.map(totalResponses));

  /** 검색 시 항상 1페이지로 되돌린다 — 3페이지에서 검색하면 빈 화면이 되던 결함(P1-8). */
  const handleKeywordChange = (value: string) => {
    setKeyword(value);
    setPage(1);
  };

  const columns: Column<OnlinePollDto>[] = [
    {
      header: '번호',
      accessor: (_, index) => (
        <span className="font-mono text-xs font-bold text-muted-foreground">
          {(index !== undefined ? index + 1 + (page - 1) * PAGE_SIZE : 0)}
        </span>
      ),
      className: 'w-20 text-center',
    },
    {
      header: '여론조사 주제',
      accessor: (poll) => (
        // palette-frozen: text-amber-600 -- 동결 부채: 시맨틱 토큰 이행 전(종전 색 동결표 승계)
        <span className="text-sm font-bold text-foreground group-hover:text-amber-600 transition-colors tracking-tight">
          {poll.pollNm}
        </span>
      ),
    },
    {
      header: '응답 수',
      accessor: (poll) => (
        <span className="font-mono font-bold text-foreground tabular-nums">
          {totalResponses(poll)?.toLocaleString('ko-KR') ?? '집계 비공개'}
        </span>
      ),
      className: 'w-32 text-center',
    },
    {
      header: '조사 기간',
      accessor: (poll) => (
        <span className="text-xs font-bold text-muted-foreground tabular-nums tracking-tighter">
          {toDisplayYmd(poll.pollBgngYmd)} ~ {toDisplayYmd(poll.pollEndYmd)}
        </span>
      ),
      className: 'w-56 text-center',
    },
    {
      header: '진행 상태',
      accessor: (poll) => {
        // 종전에는 전 행에 '집계중' 배지를 고정 렌더했다 — 종료된 여론조사도 집계중으로 보였다(P1-5).
        const status = getPollStatus(poll, todayYmd);
        const tone =
          status === 'active'
            // palette-frozen: bg-emerald-500/10 text-emerald-600 border-emerald-500/20 -- 동결 부채: 시맨틱 토큰 이행 전(종전 색 동결표 승계)
            ? 'bg-emerald-500/10 text-emerald-600 border-emerald-500/20'
            : status === 'scheduled'
              // palette-frozen: bg-amber-500/10 text-amber-600 border-amber-500/20 -- 동결 부채: 시맨틱 토큰 이행 전(종전 색 동결표 승계)
              ? 'bg-amber-500/10 text-amber-600 border-amber-500/20'
              : 'bg-muted text-muted-foreground border-border';
        return (
          <span className={`inline-flex items-center rounded-md border px-3 py-1 text-[10px] font-bold tracking-widest ${tone}`}>
            {POLL_STATUS_LABEL[status]}
          </span>
        );
      },
      className: 'w-32 text-center',
    },
  ];

  return (
    <ReportPage
      title="여론조사 통계"
      headingLevel={embedded ? 2 : 1}
      showBreadcrumb={!embedded}
      description="등록된 여론조사별 응답 수와 진행 상태를 확인합니다."
      breadcrumbItems={[{ label: '설문관리' }, { label: '여론조사 통계' }]}
      // A7 필수 — 값의 범위를 화면에서 밝힌다. 응답 합계는 서버 전체가 아니라 현재 페이지 기준이다.
      basis={showSummary
        ? `집계 기준: 등록된 여론조사 ${totalCount.toLocaleString('ko-KR')}건 · 응답 합계는 현재 페이지 ${polls.length}건 기준 · 출처: 여론조사 응답 집계 API`
        : '집계 기준: 현재 페이지의 여론조사 응답 합계 · 출처: 여론조사 응답 집계 API'}
      filter={
        <KeywordFilter
          label="여론조사명"
          placeholder="분석할 여론조사명을 입력하세요"
          value={keyword}
          onSearch={(next) => handleKeywordChange(next)}
        />
      }
      summary={showSummary && (
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="rounded-md border border-border bg-card px-4 py-3">
            <p className="text-[length:var(--font-size-body)] text-muted-foreground">전체 여론조사</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-foreground">{totalCount.toLocaleString('ko-KR')}건</p>
          </div>
          <div className="rounded-md border border-border bg-card px-4 py-3">
            <p className="text-[length:var(--font-size-body)] text-muted-foreground">현재 페이지 응답 합계</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-foreground">
              {pageResponseSum == null ? '집계 비공개' : `${pageResponseSum.toLocaleString('ko-KR')}건`}
            </p>
          </div>
        </div>
      )}
      tableTitle="여론조사별 응답 집계"
    >
      <StandardDataTable
        accessibleLabel="여론조사별 응답 집계"
        columns={columns}
        data={polls}
        loading={isListPending}
        refreshing={isPlaceholderData && isFetching}
        // 조회 실패를 '통계 데이터가 존재하지 않습니다'로 위장하지 않는다(P1-1).
        error={isError ? error : null}
        onRetry={() => void refetch()}
        keyField="pollSn"
        emptyMessage={emptyResultMessage(keyword, '집계할 여론조사가 없습니다.')}
        pagination={{
          currentPage: page,
          totalPages: Math.ceil(totalCount / PAGE_SIZE),
          onPageChange: (p) => setPage(p),
          pageSize: PAGE_SIZE,
        }}
      />
    </ReportPage>
  );
}
