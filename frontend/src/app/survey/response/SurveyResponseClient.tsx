'use client';

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { surveyResponseStaleKeys } from '@/queries/survey-query-options';
import { surveyKeys } from '@/queries/survey-keys';
import { getQustnrRespondInfoList, cancelSurveySubmission } from '@/lib/api/survey';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from '@/components/ui/table';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle
} from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import {
  Loader2,
  RotateCcw,
  ChevronLeft,
  ChevronRight,
  Eye,
  Trash2,
  BarChart3
} from 'lucide-react';
import { useToast } from '@/app/components/ui/toast';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { keepPreviousPageData } from '@/lib/query/list-query-defaults';
import type { QustnrRespondInfo } from '@/types/business/survey';

/** 지워진 설문의 응답은 제목이 없다 — 그때도 어느 설문인지는 번호로 가린다. */
function surveyTitle(item: Pick<QustnrRespondInfo, 'srvyTtl'>): string {
  return item.srvyTtl?.trim() || '제목 없는 설문';
}

export default function SurveyResponseClient() {
  const toast = useToast();
  const { user } = useAuth();
  const canCancel = canPermission(user, 'SURVEY_RSP_DELETE');
  const [pageNo, setPageNo] = useState(1);
  const [searchKeyword, setSearchKeyword] = useState('');
  // 설문 목록 조회 권한 없이도 좁힐 수 있게, 목록에 나온 행의 설문으로 좁힌다.
  const [surveyFilter, setSurveyFilter] = useState<{ srvySn: number; title: string } | null>(null);
  // 좁히는 단추는 행 안에, 푸는 단추는 좁힌 동안에만 있다 — 누른 단추가 사라지므로 초점을 다음 자리로 옮긴다.
  const clearFilterRef = useRef<HTMLButtonElement>(null);
  const listTitleRef = useRef<HTMLDivElement>(null);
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

  // ⚠ `as any` 를 걷어냈다. 종전에는 이 한 줄이 타입 검사를 통째로 무력화해서
  //   ① 백엔드가 `PageResponse{list,total,...}` 를 주는데 화면이 `content`/`totalElements`
  //      (Spring Page 형태)를 읽어 **항상 0건**으로 렌더됐고,
  //   ② 응답 항목 필드도 실재하지 않는 이름(`respondNm`·`respondAnswerCn`·`qestnrQesitmId`)을
  //      읽고 있었는데 tsc 가 아무것도 잡지 못했다.
  const surveyFilterSn = surveyFilter?.srvySn ?? null;
  const { data, isPending, isError, refetch, isFetching } = useQuery({
    queryKey: [...surveyKeys.myResponsesRoot, pageNo, searchKeyword, surveyFilterSn],
    // [ADR-0036] 서버 page 가 화면과 같은 1부터다 — 화면 번호를 그대로 보낸다.
    //   [2026-08-29] 서버가 0부터 세던 때 이 화면만 1-base 번호를 그대로 실어 **첫 화면이 곧 2페이지 요청**이었다
    //   (표는 비고 머리말만 '총 N건' 이라 말했다). 그때는 `- 1` 로 맞췄고, 이제는 변환할 것이 없다.
    queryFn: () => getQustnrRespondInfoList({
      page: pageNo,
      size: 10,
      keyword: searchKeyword,
      ...(surveyFilter ? { srvySn: surveyFilter.srvySn } : {}),
    }),
    // 설문 조건이 바뀌면 새 조건의 응답이 올 때까지 이전 행을 남기지 않는다 — '이 설문의 응답만' 안내 아래 다른 설문의 행과
    //   취소 단추가 보이면 안 된다. 같은 설문 조건 안에서 쪽·검색어를 바꿀 때는 공통 규칙대로 이전 쪽을 유지한다.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[previousQuery.queryKey.length - 1] === surveyFilterSn ? keepPreviousPageData(previous) : undefined,
    retry: false,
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
      await Promise.all(keys.map(queryKey => queryClient.cancelQueries({ queryKey })));
      for (const queryKey of keys) void queryClient.invalidateQueries({ queryKey });
      setPageNo(1);
      toast.success('전체 제출을 취소했습니다.');
    },
    onError: () => {
      // 오류 원문을 붙이지 않는다 — 서버 문구는 API 공통 토스트가 이미 알리고,
      //   원문이 transport 문구면 사용자 문장이 아니다. 여기서는 실패한 작업과 다음 행동만 말한다.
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

  // 조건이 바뀌면 첫 쪽부터 다시 본다 — 좁힌 결과에 없는 쪽 번호가 남지 않는다.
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

  const handleDelete = async (item: QustnrRespondInfo) => {
    const { srvyRspnsSn } = item;
    if (!canCancel || deletingResponseIdRef.current !== null) return;
    deletingResponseIdRef.current = srvyRspnsSn;
    // 네이티브 confirm → useConfirm 모달. 동기 잠금(ref)은 확인 대기 중에도 유지된다.
    const ok = await confirm({
      title: '전체 제출 취소',
      // 여러 설문의 응답이 한 목록에 섞인다 — 어느 설문의 제출을 지우는지 확인창이 말한다.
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

  return (
    <div className="container mx-auto py-8 max-w-6xl space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:justify-between sm:items-end">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">설문조사 응답 관리</h1>
          <p className="text-muted-foreground mt-1">
            여러 설문의 문항별 답변을 조회합니다. 취소하면 같은 사람이 그 설문에 낸 전체 답변이 삭제됩니다.
          </p>
        </div>
        <div className="flex space-x-2">
          <Button asChild variant="outline" size="sm">
            <Link href="/survey/stats">
              <BarChart3 className="mr-2 h-4 w-4" aria-hidden="true" />
              통계 보기
            </Link>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => refetch()}
            disabled={isFetching}
          >
            <RotateCcw className={`mr-2 h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} />
            새로고침
          </Button>
        </div>
      </div>

      <Card className="gap-0 pt-0 shadow-sm">
        <CardHeader className="grid-rows-[auto] px-query-x py-query-y">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <CardTitle ref={listTitleRef} tabIndex={-1} className="text-lg font-medium">응답 목록</CardTitle>
            <div className="w-full sm:w-auto">
              {/* 입력할 때마다가 아니라 조회·Enter 로 찾는다 — 글자마다 요청을 보내지 않는다. */}
              <KeywordFilter
                label="응답자 이름 검색"
                placeholder="응답자 이름"
                value={searchKeyword}
                onSearch={handleSearch}
              />
            </div>
          </div>
          <CardDescription>
            {/* 조회 실패·아직 받지 못한 조회의 총 건수는 0 이 아니라 모르는 값이다. 받았는지는 isPending 으로 본다 — 연결이 끊겨
                멈춘 조회는 '읽는 중'(isLoading)이 아니어서, 그것으로 가르면 받지 못한 목록을 0건이라고 말한다. */}
            {isError ? '응답 수를 확인하지 못했습니다.' : isPending ? '응답 수를 확인하는 중…' : `총 ${totalCount}건의 응답이 조회되었습니다.`}
          </CardDescription>
          {surveyFilter ? (
            <div className="flex flex-wrap items-center gap-2 pt-1 text-sm">
              <p className="min-w-0 [overflow-wrap:anywhere]">
                <span className="font-medium text-foreground">{filterTitle}</span>
                <span className="text-muted-foreground"> (설문 번호 {surveyFilter.srvySn})의 응답만 보고 있습니다.</span>
              </p>
              <Button ref={clearFilterRef} type="button" variant="outline" size="sm" onClick={clearSurveyFilter}>
                전체 설문 보기
              </Button>
            </div>
          ) : null}
        </CardHeader>
        <CardContent className="px-query-x">
          <div className="rounded-md border bg-card overflow-hidden">
            <Table scrollRegionLabel="설문 응답 표 스크롤 영역" scrollHint="표를 좌우로 움직여 응답 내용과 관리 항목을 확인하세요.">
              <TableHeader>
                <TableRow className="bg-muted/50">
                  <TableHead className="w-[220px] min-w-40 font-semibold">설문</TableHead>
                  <TableHead className="w-[150px] font-semibold">응답자</TableHead>
                  <TableHead className="min-w-40 font-semibold">응답 내용</TableHead>
                  <TableHead className="w-[180px] font-semibold">등록 일시</TableHead>
                  <TableHead className="w-[120px] font-semibold text-center">관리</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isPending ? (
                  <TableRow>
                    <TableCell colSpan={5} className="h-48 text-center">
                      <div className="flex flex-col items-center justify-center space-y-2">
                        <Loader2 className="h-8 w-8 animate-spin text-primary" />
                        <p className="text-muted-foreground">데이터를 불러오는 중입니다...</p>
                      </div>
                    </TableCell>
                  </TableRow>
                ) : isError ? (
                  <TableRow>
                    <TableCell colSpan={5} className="h-48 text-center">
                      {/* 전송 오류 원문을 붙이지 않는다 — 실패한 작업과 다음 행동만 말한다. */}
                      <div className="flex flex-col items-center gap-3">
                        <p className="text-destructive-emphasis">응답 목록을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.</p>
                        <Button type="button" variant="outline" size="sm" onClick={() => { void refetch(); }}>
                          다시 불러오기
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ) : responses.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5} className="h-48 text-center text-muted-foreground">
                      {emptyResultMessage(searchKeyword, surveyFilter ? '이 설문에 등록된 응답이 없습니다.' : '등록된 응답이 없습니다.')}
                    </TableCell>
                  </TableRow>
                ) : (
                  responses.map((item) => (
                    <TableRow key={item.srvyRspnsSn} className="transition-colors hover:bg-muted/30">
                      <TableCell className="whitespace-normal [overflow-wrap:anywhere]">
                        {/* 이미 한 설문으로 좁혔으면 모든 행이 그 설문이라 좁히는 단추를 두지 않는다. */}
                        {surveyFilter ? (
                          <span className="line-clamp-2 font-medium">{surveyTitle(item)}</span>
                        ) : (
                          <Button
                            type="button"
                            variant="link"
                            className="h-auto max-w-full justify-start whitespace-normal p-0 text-left"
                            onClick={() => filterBySurvey(item)}
                          >
                            <span className="line-clamp-2">
                              {surveyTitle(item)}
                              {/* 제목이 같은 설문도 단추 이름으로 가려지게 번호를 함께 읽는다. */}
                              <span className="sr-only">, 설문 번호 {item.srvySn}의 응답만 보기</span>
                            </span>
                          </Button>
                        )}
                        <span className="block text-xs text-muted-foreground">설문 번호 {item.srvySn}</span>
                      </TableCell>
                      {/* [2026-09-26 DIP V8] 이름은 이제 서버가 제출 시 채운다. 그 전에 쌓인 응답은 이름이 비어 있다. */}
                      <TableCell className="font-medium">{item.rspnsNm || '이름 없음(이전 응답)'}</TableCell>
                      {/* 항목 이름이 앞에 붙어 길어질 수 있다 — 표 폭을 넘기지 않고 한 줄로 줄인다. */}
                      <TableCell className="whitespace-normal [overflow-wrap:anywhere] text-muted-foreground">
                        {/* 선택 내용은 응답 조회 권한 안에서 서버가 보강한다. 기존 자유답·기타 답의 우선순위는 유지한다.
                            기타 답 앞에는 고른 항목을 붙인다 — 한 문항에 '기타' 항목이 여럿이면 글만으로는 어느 항목의 답인지 모른다. */}
                        <span className="line-clamp-1">
                          {item.rspdntAnsCn?.trim() ? item.rspdntAnsCn
                            : item.etcAnsCn?.trim() ? `${item.artclCn?.trim() || '기타'}: ${item.etcAnsCn}`
                              : item.srvyArtclSn > 0 ? '선택 항목을 확인할 수 없습니다.' : '-'}
                        </span>
                      </TableCell>
                      <TableCell className="text-sm font-mono text-muted-foreground">
                        {item.crtDt}
                      </TableCell>
                      <TableCell>
                        <div className="flex justify-center space-x-1">
                          <Button asChild variant="ghost" size="icon-sm">
                            <Link href={`/survey/response/${item.srvyRspnsSn}`} aria-label={`${item.rspnsNm || '설문'} 응답 상세보기`}>
                              <Eye className="h-4 w-4" aria-hidden="true" />
                            </Link>
                          </Button>
                          {canCancel && <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`${item.rspnsNm || '설문'} 전체 제출 ${deletingResponseId === item.srvyRspnsSn ? '취소 중' : '취소'}`}
                            aria-busy={deletingResponseId === item.srvyRspnsSn || undefined}
                            disabled={deletingResponseId !== null}
                            className="text-destructive-emphasis hover:text-destructive-emphasis hover:bg-destructive/10"
                            onClick={() => { void handleDelete(item); }}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>

          {/* Pagination */}
          <div className="mt-4 flex items-center justify-between">
            <p className="text-sm text-muted-foreground">
              {pageNo} / {totalPage} 페이지
            </p>
            <div className="flex items-center space-x-2">
              <Button
                variant="outline"
                size="sm"
                disabled={pageNo === 1 || isFetching}
                onClick={() => setPageNo(p => Math.max(1, p - 1))}
              >
                <ChevronLeft className="h-4 w-4 mr-1" /> 이전
              </Button>
              <Button
                variant="outline"
                size="sm"
                // 종전엔 "현재 페이지가 10건 미만이면 마지막" 이라는 추정이었다.
                // 봉투에 totalPage 가 실려 오므로 추정할 이유가 없다.
                disabled={pageNo >= totalPage || isFetching}
                onClick={() => setPageNo(p => p + 1)}
              >
                다음 <ChevronRight className="h-4 w-4 ml-1" />
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
