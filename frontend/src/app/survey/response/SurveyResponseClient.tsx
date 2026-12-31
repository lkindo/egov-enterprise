'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BarChart3, Eye, RotateCcw, Trash2 } from 'lucide-react';
import { surveyResponseStaleKeys } from '@/queries/survey-query-options';
import { surveyKeys } from '@/queries/survey-keys';
import { cancelSurveySubmission, getQustnrRespondInfoList } from '@/lib/api/survey';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { EmptyRecoveryBar } from '@/app/components/patterns/empty-recovery-bar';
import { StandardDataTable, type Column } from '@/app/components/ui/standard-data-table';
import { Button } from '@/components/ui/button';
import { useToast } from '@/app/components/ui/toast';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { toSeoulDisplayDateTime } from '@/lib/format-date';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { keepCachedPreviousPageData } from '@/lib/query/list-query-defaults';
import { cn } from '@/lib/utils';
import type { QustnrRespondInfo } from '@/types/business/survey';

const DEFAULT_PAGE_SIZE = 10;
const PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;

/** 지워진 설문의 응답은 제목이 없다 — 그때도 어느 설문인지는 번호로 가린다. */
function surveyTitle(item: Pick<QustnrRespondInfo, 'srvyTtl'>): string {
  return item.srvyTtl?.trim() || '제목 없는 설문';
}

export default function SurveyResponseClient() {
  const toast = useToast();
  const { user } = useAuth();
  const canCancel = canPermission(user, 'SURVEY_RSP_DELETE');
  // PII 화면(@PrivacyAccess): 응답자 이름 검색어와 필터 조건은 sessionStorage 에 저장하지 않고 메모리 상태로만 유지한다.
  const [pageNo, setPageNo] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [searchKeyword, setSearchKeyword] = useState('');
  const [resetToken, setResetToken] = useState(0);
  // 설문 목록 조회 권한 없이도 좁힐 수 있게, 목록에 나온 행의 설문으로 좁힌다.
  const [surveyFilter, setSurveyFilter] = useState<{ srvySn: number; title: string } | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  // 좁히는 단추는 행 안에, 푸는 단추는 좁힌 동안에만 있다 — 누른 단추가 사라지므로 초점을 다음 자리로 옮긴다.
  const clearFilterRef = useRef<HTMLButtonElement>(null);
  const listTitleRef = useRef<HTMLHeadingElement>(null);
  const pendingFocusRef = useRef<'clear' | 'list' | null>(null);
  useEffect(() => {
    if (pendingFocusRef.current === 'clear') clearFilterRef.current?.focus();
    if (pendingFocusRef.current === 'list') listTitleRef.current?.focus();
    pendingFocusRef.current = null;
  }, [surveyFilter]);
  const [deletingResponseId, setDeletingResponseId] = useState<number | null>(null);
  const deletingResponseIdRef = useRef<number | null>(null);
  const queryClient = useQueryClient();
  const confirm = useConfirm();

  const surveyFilterSn = surveyFilter?.srvySn ?? null;
  const responseQuery = useQuery({
    // surveyFilterSn 을 마지막 원소로 유지해 설문 전환 시 이전 설문 행 잔류를 막는 placeholderData 가드를 보존한다.
    queryKey: [...surveyKeys.myResponsesRoot, pageNo, searchKeyword, pageSize, surveyFilterSn],
    queryFn: () => getQustnrRespondInfoList({
      page: pageNo,
      size: pageSize,
      keyword: searchKeyword,
      ...(surveyFilter ? { srvySn: surveyFilter.srvySn } : {}),
    }),
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[previousQuery.queryKey.length - 1] === surveyFilterSn ? keepCachedPreviousPageData(queryClient, previous, previousQuery) : undefined,
    retry: false,
  });
  const { data, isPending, isError, refetch, isFetching, isPlaceholderData } = responseQuery;
  const isClamping = useQueryPageClamp({
    query: responseQuery,
    page: pageNo,
    size: pageSize,
    keyForPage: (targetPage) => [...surveyKeys.myResponsesRoot, targetPage, searchKeyword, pageSize, surveyFilterSn],
    onPageChange: setPageNo,
  });

  const responses = data?.list ?? [];
  const totalCount = data?.total ?? 0;
  const totalPage = data?.totalPage ?? 1;
  // 좁힌 뒤 설문 제목이 바뀌면 행의 제목을 따른다 — 안내와 행이 서로 다른 제목을 말하지 않는다.
  const filteredRow = surveyFilter ? responses.find((item) => item.srvySn === surveyFilter.srvySn) : undefined;
  const filterTitle = filteredRow ? surveyTitle(filteredRow) : surveyFilter?.title;

  const deleteMutation = useMutation({
    mutationFn: (srvyRspnsSn: number) => cancelSurveySubmission(srvyRspnsSn),
    onSuccess: async () => {
      // 취소보다 먼저 떠난 목록 조회가 늦게 도착하면 지운 행을 되살린다 — 진행 중인 조회를 버린 뒤 다시 읽는다.
      const keys = [...surveyResponseStaleKeys(null), surveyKeys.responseDetailRoot];
      await Promise.all(keys.map((queryKey) => queryClient.cancelQueries({ queryKey })));
      for (const queryKey of keys) void queryClient.invalidateQueries({ queryKey });
      setPageNo(1);
      toast.success('전체 제출을 취소했습니다.');
    },
    onError: () => {
      toast.error('전체 제출을 취소하지 못했습니다. 응답 상태와 권한을 확인해 주세요.');
    },
    onSettled: () => {
      deletingResponseIdRef.current = null;
      setDeletingResponseId(null);
    },
  });

  const handleSearch = (keyword: string) => {
    setSearchKeyword(keyword);
    setPageNo(1);
  };
  const clearKeyword = () => {
    setResetToken((token) => token + 1);
    setSearchKeyword('');
    setPageNo(1);
  };
  const filterBySurvey = (item: QustnrRespondInfo) => {
    pendingFocusRef.current = 'clear';
    setSurveyFilter({ srvySn: item.srvySn, title: surveyTitle(item) });
    setPageNo(1);
  };
  const clearSurveyFilter = () => {
    pendingFocusRef.current = 'list';
    setSurveyFilter(null);
    setPageNo(1);
  };
  const handleResetAll = () => {
    setResetToken((token) => token + 1);
    setSearchKeyword('');
    setSurveyFilter(null);
    setPageNo(1);
  };

  const handleDelete = async (item: QustnrRespondInfo) => {
    const { srvyRspnsSn } = item;
    if (!canCancel || deletingResponseIdRef.current !== null) return;
    deletingResponseIdRef.current = srvyRspnsSn;
    const ok = await confirm({
      title: '전체 제출 취소',
      message: `${item.rspnsNm || '선택한 응답자'}님이 '${surveyTitle(item)}'(설문 번호 ${item.srvySn})에 낸 모든 문항·선택 답변을 함께 취소합니다. 취소한 답변은 복구할 수 없습니다. 설문 기간 안이고 참여 권한이 있으면 다시 제출할 수 있습니다.`,
      confirmText: '전체 제출 취소',
      cancelText: '그대로 두기',
      variant: 'destructive',
    });
    if (!ok) {
      deletingResponseIdRef.current = null;
      return;
    }
    setDeletingResponseId(srvyRspnsSn);
    deleteMutation.mutate(srvyRspnsSn);
  };

  const activeFilters: ActiveFilterChip[] = [
    ...(searchKeyword ? [{ id: 'keyword', label: `응답자 이름: ${searchKeyword}`, onClear: clearKeyword }] : []),
    ...(surveyFilter ? [{ id: 'survey', label: `설문: ${filterTitle} (#${surveyFilter.srvySn})`, onClear: clearSurveyFilter }] : []),
  ];
  const hasActiveFilter = Boolean(searchKeyword) || Boolean(surveyFilter);
  const showRecovery = !isPending && !isClamping && !isPlaceholderData && !isError
    && data !== undefined && responses.length === 0 && hasActiveFilter;
  const recoveryActions = searchKeyword && surveyFilter
    ? [
        { id: 'clear-keyword', label: '검색어 없이 찾기', onClick: clearKeyword },
        { id: 'all-surveys', label: '전체 설문 보기', onClick: clearSurveyFilter },
      ]
    : [];

  const columns: Column<QustnrRespondInfo>[] = [
    {
      header: '설문',
      className: 'w-[220px] min-w-40',
      accessor: (item) => (
        <div className="whitespace-normal [overflow-wrap:anywhere]">
          {surveyFilter ? (
            <span className="line-clamp-2 font-medium text-foreground">{surveyTitle(item)}</span>
          ) : (
            <Button
              type="button"
              variant="link"
              className="h-auto max-w-full justify-start whitespace-normal p-0 text-left"
              onClick={() => filterBySurvey(item)}
            >
              <span className="line-clamp-2">
                {surveyTitle(item)}
                <span className="sr-only">, 설문 번호 {item.srvySn}의 응답만 보기</span>
              </span>
            </Button>
          )}
          <span className="block text-xs text-muted-foreground">설문 번호 {item.srvySn}</span>
        </div>
      ),
    },
    {
      header: '응답자',
      className: 'w-[150px]',
      accessor: (item) => (
        <span className="font-medium text-foreground">{item.rspnsNm || '이름 없음(이전 응답)'}</span>
      ),
    },
    {
      header: '응답 내용',
      className: 'min-w-40',
      accessor: (item) => (
        <span className="line-clamp-1 whitespace-normal [overflow-wrap:anywhere] text-muted-foreground">
          {item.rspdntAnsCn?.trim() ? item.rspdntAnsCn
            : item.etcAnsCn?.trim() ? `${item.artclCn?.trim() || '기타'}: ${item.etcAnsCn}`
              : item.srvyArtclSn > 0 ? '선택 항목을 확인할 수 없습니다.' : '-'}
        </span>
      ),
    },
    {
      header: '등록 일시',
      className: 'w-[180px]',
      accessor: (item) => (
        <span className="font-mono text-sm tabular-nums text-muted-foreground">{toSeoulDisplayDateTime(item.crtDt)}</span>
      ),
    },
    {
      header: '관리',
      className: 'w-[120px] text-center',
      accessor: (item) => (
        <div className="flex justify-center space-x-1">
          <Button asChild variant="ghost" size="icon-sm">
            <Link href={`/survey/response/${item.srvyRspnsSn}`} aria-label={`${item.rspnsNm || '설문'} 응답 상세보기`}>
              <Eye className="h-4 w-4" aria-hidden="true" />
            </Link>
          </Button>
          {canCancel && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`${item.rspnsNm || '설문'} 전체 제출 ${deletingResponseId === item.srvyRspnsSn ? '취소 중' : '취소'}`}
              aria-busy={deletingResponseId === item.srvyRspnsSn || undefined}
              disabled={deletingResponseId !== null}
              className="text-destructive-emphasis hover:bg-destructive/10 hover:text-destructive-emphasis"
              onClick={() => { void handleDelete(item); }}
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
            </Button>
          )}
        </div>
      ),
    },
  ];

  return (
    <WorkListPage
      title="설문조사 응답 관리"
      description="여러 설문의 문항별 답변을 조회합니다. 취소하면 같은 사람이 그 설문에 낸 전체 답변이 삭제됩니다."
      breadcrumbItems={[{ label: '설문관리' }, { label: '설문 응답 관리' }]}
      filterStateKey="survey-responses"
      activeFilters={activeFilters}
      totalCount={isError || isPending || data === undefined ? undefined : totalCount}
      actions={
        <>
          <Button asChild variant="outline" size="sm">
            <Link href="/survey/stats">
              <BarChart3 className="h-4 w-4" aria-hidden="true" />
              통계 보기
            </Link>
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => { void refetch(); }}
            disabled={isFetching}
          >
            <RotateCcw className={cn('h-4 w-4', isFetching && 'animate-spin')} aria-hidden="true" />
            새로고침
          </Button>
        </>
      }
      filter={
        <KeywordFilter
          label="응답자 이름 검색"
          searchHint="응답자 이름에서 대소문자를 구분해 검색합니다."
          placeholder="응답자 이름"
          value={searchKeyword}
          resetToken={resetToken}
          inputRef={searchInputRef}
          clearable
          resetOnEscape
          showDraftNotice
          onSearch={handleSearch}
          onReset={handleResetAll}
        />
      }
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2
            ref={listTitleRef}
            tabIndex={-1}
            className="text-sm font-semibold text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            응답 목록
          </h2>
          {surveyFilter ? (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <p className="min-w-0 [overflow-wrap:anywhere]">
                <span className="font-medium text-foreground">{filterTitle}</span>
                <span className="text-muted-foreground"> (설문 번호 {surveyFilter.srvySn})의 응답만 보고 있습니다.</span>
              </p>
              <Button ref={clearFilterRef} type="button" variant="outline" size="sm" onClick={clearSurveyFilter}>
                전체 설문 보기
              </Button>
            </div>
          ) : null}
        </div>

        {isError ? (
          <div role="alert" className="flex flex-col items-center justify-center gap-3 rounded-md border border-destructive/40 bg-destructive/5 px-4 py-10 text-center">
            <p className="text-[length:var(--font-size-body)] text-destructive-emphasis">
              응답 목록을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.
            </p>
            <Button type="button" variant="outline" size="sm" onClick={() => { void refetch(); }}>
              다시 불러오기
            </Button>
          </div>
        ) : (
          <StandardDataTable<QustnrRespondInfo>
            accessibleLabel="설문 응답 목록"
            columns={columns}
            data={responses}
            keyField="srvyRspnsSn"
            loading={isPending || isClamping}
            refreshing={isPlaceholderData && isFetching}
            emptyMessage={emptyResultMessage(
              searchKeyword,
              surveyFilter ? '이 설문에 등록된 응답이 없습니다.' : '등록된 응답이 없습니다.',
            )}
            pagination={{
              currentPage: pageNo,
              totalPages: totalPage,
              pageSize,
              pageSizeOptions: [...PAGE_SIZE_OPTIONS],
              onPageChange: (nextPage) => setPageNo(nextPage),
              onPageSizeChange: (nextSize) => {
                setPageSize(nextSize);
                setPageNo(1);
              },
            }}
          />
        )}

        {showRecovery && (
          <EmptyRecoveryBar
            focusTargetRef={searchInputRef}
            actions={recoveryActions}
            onResetAll={handleResetAll}
          />
        )}
      </div>
    </WorkListPage>
  );
}
