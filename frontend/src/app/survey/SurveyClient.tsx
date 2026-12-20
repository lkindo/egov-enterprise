'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { WorkListPage } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { StandardDataTable } from '@/app/components/ui/standard-data-table';
import { surveyListOptions } from '@/queries/survey-query-options';
import { Survey } from '@/types/business/survey';
import { Badge } from '@/components/ui/badge';
import { useSurveyToday } from './use-survey-today';
import { SURVEY_STATUS_LABEL, displaySurveyYmd, getSurveyStatus } from '@/lib/survey-status';
import { Calendar, ArrowRight } from 'lucide-react';

export default function SurveyClient() {
  const router = useRouter();
  const [page, setPage] = useState(1); // 1부터 (표·서버 page 와 같은 번호, ADR-0036)
  const [pageSize, setPageSize] = useState(10);
  const [keyword, setKeyword] = useState('');
  const { data, isPending, isFetching, isError, error, refetch } = useQuery(surveyListOptions(page, pageSize, keyword));
  const today = useSurveyToday();
  // 행 동작의 보이는 글자와 접근 이름이 같은 판정을 쓰게 한 곳에서 정한다.
  const rowAction = (item: Survey) => {
    const status = getSurveyStatus(item, today);
    if (status === 'draft' || (status === 'active' && item.responded !== true)) return '상세 보기';
    return '결과 보기';
  };

  const columns = [

    {
      header: '설문 제목',
      accessor: (item: Survey) => (
        <div className="font-bold text-foreground group-hover:text-primary transition-colors">
          {item.srvyTtl}
        </div>
      )
    },
    {
      header: '참여 기간',
      accessor: (item: Survey) => (
        <div className="flex items-center gap-2 text-sm text-muted-foreground tabular-nums">
          <Calendar size={12} aria-hidden="true" />
          {displaySurveyYmd(item.srvyBgngYmd) || '시작일 없음'} ~ {displaySurveyYmd(item.srvyEndYmd) || '종료일 없음'}
        </div>
      )
    },
    {
      header: '상태',
      accessor: (item: Survey) => {
        const status = getSurveyStatus(item, today);
        return (
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge
              variant={status === 'active' ? 'success-soft' : status === 'closed' ? 'secondary' : 'outline'}
              className="text-xs font-bold"
            >
              {SURVEY_STATUS_LABEL[status]}
            </Badge>
            {item.responded === true && (
              <Badge variant="outline" className="text-xs font-bold">응답 완료</Badge>
            )}
          </div>
        );
      }
    },
    {
      header: '상세',
      hideHeader: true,
      className: 'text-right',
      accessor: (item: Survey) => (
        <button
          onClick={(e) => {
            e.stopPropagation();
            router.push(`/survey/${item.srvySn}`);
          }}
          aria-label={`${item.srvyTtl || '설문'} 상세 이동`}
          className="p-2 hover:bg-primary/10 text-primary rounded-lg transition-all"
        >
          <ArrowRight size={18} />
        </button>
      )
    }
  ];

  return (
    /*
      종전 이 화면의 검색 필터는 onSearch 가 `console.log` 뿐인 **동작하지 않는 컨트롤**이었다
      (카탈로그 G10 금지). 서버 검색 계약을 새로 만드는 것은 이 이행의 범위가 아니므로
      거짓 어포던스를 제거한다 — 검색이 필요해지면 조회 조건을 서버 파라미터와 함께 되살린다.
    */
    <WorkListPage
      title="온라인 설문 조사"
      description="설문 상세에서 응답 가능 여부를 확인하고, 종료된 설문은 결과 통계를 볼 수 있습니다."
      breadcrumbItems={[{ label: '업무지원' }, { label: '설문조사' }]}
      totalCount={isError ? undefined : data?.total}
      filter={
        <KeywordFilter
          label="설문 제목"
          placeholder="설문 제목으로 검색"
          value={keyword}
          onSearch={(next) => { setKeyword(next); setPage(1); }}
        />
      }
    >
      <StandardDataTable<Survey>
        accessibleLabel="설문 조사 목록"
        columns={columns}
        keyField="srvySn"
        data={data?.list ?? []}
        loading={isPending || isFetching}
        error={isError ? error : null}
        onRetry={() => void refetch()}
        onRowClick={(item) => router.push(`/survey/${item.srvySn}`)}
        rowActionLabel={(item) => `${item.srvyTtl || `${item.srvySn}번`} 설문 ${rowAction(item)}`}
        rowActionText={rowAction}
        emptyMessage={emptyResultMessage(keyword, '등록된 설문 조사가 없습니다.')}
        pagination={{
          currentPage: page,
          totalPages: data?.totalPage ?? 0,
          pageSize,
          onPageChange: (next) => setPage(next),
          onPageSizeChange: (size) => { setPageSize(size); setPage(1); },
        }}
      />
    </WorkListPage>
  );
}
