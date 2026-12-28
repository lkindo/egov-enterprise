'use client';

import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { systemLogAdminService } from '@/services/foundation/system/SystemLogAdminService';
import type { PageResponse, UserLog } from '@/types/foundation/system';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { EmptyRecoveryBar, type EmptyRecoveryAction } from '@/app/components/patterns/empty-recovery-bar';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { PeriodFilter, EMPTY_PERIOD, periodToParams, hasAppliedPeriod, type PeriodValue } from '@/app/components/patterns/period-filter';
import { useRememberedListConditions } from '@/lib/hooks/use-remembered-list-conditions';
import { requestFullExport } from '@/app/components/patterns/full-result-export';
import { LogExportReasonDialog } from '@/app/components/patterns/log-export-reason-dialog';
import { exportUserLogsOperation } from '@/types/generated-operations';
import { useToast } from '@/app/components/ui/toast';
import { StandardDataTable, Column, type ServerSortState } from '@/app/components/ui/standard-data-table';
import { Terminal, FileText, Calendar } from 'lucide-react';
import { FullLogExportButton, useFullLogExportDialog } from '../full-log-export-control';
import { usePageParam } from '../use-log-url-state';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { toDisplayYmd } from '@/lib/format-date';

const DEFAULT_PAGE_SIZE = 10;
const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

type UserLogTableRow = UserLog & { rowKey: string };

const SystemLogsUserClient = () => {
    const [page, setPage] = usePageParam();
    // [2026-09-26 DIP B5 F3] 기간 프리셋과 페이지당 건수는 이 화면에서 마지막으로 고른 값을 기억한다(이 브라우저에만).
    const { pageSize, setPageSize, period, setPeriod } = useRememberedListConditions('logs-user', {
      defaultPageSize: DEFAULT_PAGE_SIZE,
      pageSizeOptions: PAGE_SIZE_OPTIONS,
    });
    const [searchKeyword, setSearchKeyword] = useState('');
    // 반출은 주소 이동이라, 반출 권한이 없으면 사유까지 적은 뒤 서버의 거부 응답 화면으로 떠난다 — 그 단추를 내지 않는다.
    const { user } = useAuth();
    const canExport = canPermission(user, 'USER_LOG_EXPORT');
    const [sort, setSort] = useState<ServerSortState>({});
    const searchInputRef = useRef<HTMLInputElement>(null);
    const [resetToken, setResetToken] = useState(0);
    const [pendingResetFilterKey, setPendingResetFilterKey] = useState<string | null>(null);
    const { toast } = useToast();
    const makeFilterKey = (nextKeyword: string, nextPeriod: PeriodValue, nextSize: number, nextSort: ServerSortState) =>
        JSON.stringify([
            nextKeyword,
            nextPeriod.from && nextPeriod.to ? nextPeriod.from : '',
            nextPeriod.from && nextPeriod.to ? nextPeriod.to : '',
            nextSize,
            nextSort.sortBy === 'ocrnYmd' ? (nextSort.sortDir ?? '') : '',
        ]);
    const filterKey = makeFilterKey(searchKeyword, period, pageSize, sort);
    if (page === 1 && pendingResetFilterKey !== null) {
        setPendingResetFilterKey(null);
    }
    const resetToPageOne = (nextFilterKey: string) => {
        if (page > 1) setPendingResetFilterKey(nextFilterKey);
        setPage(1);
    };
    const awaitingPageReset = page > 1 && pendingResetFilterKey === filterKey;

    const { data, isPending: isListPending, error, refetch, isPlaceholderData, isFetching } = useQuery<PageResponse<UserLog>>({
        queryKey: ['admin-logs-user', page, pageSize, searchKeyword, sort, periodToParams(period)],
        enabled: !awaitingPageReset,
        // 화면 번호(1부터)를 그대로 보낸다(ADR-0036). 종전의 옛 이름 전달은 무시돼 항상 1페이지가 조회됐다.
        queryFn: () => systemLogAdminService.getUserLogs({
            page,
            size: pageSize,
            searchKeyword,
            ...periodToParams(period),
            ...(sort.sortBy === 'ocrnYmd'
                ? { sortBy: sort.sortBy, sortDir: sort.sortDir }
                : {}),
        }),
        // 이 목록은 StandardDataTable이 검색어를 유지한 채 오류와 scoped retry를 직접 제공한다.
        // 전역 5xx 승격을 적용하면 route boundary가 폼을 unmount해 filter/recovery 맥락을 잃는다.
        throwOnError: false,
    });

    const logs: UserLogTableRow[] = (data?.list ?? []).map((item, index) => {
        const keyParts = [item.ocrnYmd, item.dmndUserId, item.srvcNm, item.mthdNm];
        return {
            ...item,
            rowKey: keyParts.every(Boolean) ? keyParts.join(':') : `user-log-${index}`,
        };
    });
    const totalPageCount = data?.totalPage || 1;
    const totalCount = error || isPlaceholderData || awaitingPageReset ? undefined : data?.total;
    const hasPeriod = hasAppliedPeriod(period);
    const hasActiveFilter = Boolean(searchKeyword || hasPeriod);
    const handleResetAll = () => {
        setSearchKeyword('');
        setPeriod(EMPTY_PERIOD);
        setResetToken((token) => token + 1);
        resetToPageOne(makeFilterKey('', EMPTY_PERIOD, pageSize, sort));
    };
    const activeFilters: ActiveFilterChip[] = [
        ...(searchKeyword ? [{
            id: 'keyword',
            label: `검색어: ${searchKeyword}`,
            onClear: () => {
                setSearchKeyword('');
                setResetToken((token) => token + 1);
                resetToPageOne(makeFilterKey('', period, pageSize, sort));
            },
        }] : []),
        ...(hasPeriod ? [{
            id: 'period',
            label: `기간: ${period.from} ~ ${period.to}`,
            onClear: () => {
                setPeriod(EMPTY_PERIOD);
                resetToPageOne(makeFilterKey(searchKeyword, EMPTY_PERIOD, pageSize, sort));
            },
        }] : []),
    ];
    const recoveryActions: EmptyRecoveryAction[] = searchKeyword && hasPeriod
        ? [
            {
                id: 'clear-keyword',
                label: '검색어 지우기',
                onClick: () => {
                    setSearchKeyword('');
                    setResetToken((token) => token + 1);
                    resetToPageOne(makeFilterKey('', period, pageSize, sort));
                },
            },
            {
                id: 'clear-period',
                label: '기간 필터 해제',
                onClick: () => {
                    setPeriod(EMPTY_PERIOD);
                    resetToPageOne(makeFilterKey(searchKeyword, EMPTY_PERIOD, pageSize, sort));
                },
            },
        ]
        : [];
    const { exportScope, exportOpen, openExport: handleFullExport, closeExport } = useFullLogExportDialog({
        totalCount, userId: user?.id, filterKey, canExport,
        onError: (message) => toast(message, 'error'),
    });

    /** 전체 결과 xlsx 요청. 상한 초과는 다운로드를 시작하지 않고 즉시 알린다(서버도 같은 상한으로 400). */
    const confirmFullExport = (reason: string) => {
        requestFullExport({
            operation: exportUserLogsOperation,
            reason,
            totalCount,
            searchKeyword,
            period,
            onTooMany: (message) => toast(message, 'error'),
        });
    };


    const columns: Column<UserLogTableRow>[] = [
        {
            header: '발생일자',
            // 복합 기본키(pk_tb_user_log) 선두 열 — 서버가 네 키를 같은 방향으로 함께 정렬한다.
            serverSortKey: 'ocrnYmd',
            accessor: (item: UserLogTableRow) => (
                <div className="flex items-center gap-2 font-mono text-xs font-bold text-muted-foreground tabular-nums">
                    <Calendar size={14} className="opacity-30 text-primary" />
                    {toDisplayYmd(item.ocrnYmd)}
                </div>
            ),
            className: 'w-40'
        },
        {
            header: '서비스설명',
            sortKey: 'srvcNm',
            accessor: (item: UserLogTableRow) => (
                <div className="flex items-center gap-2">
                    <FileText size={14} className="text-primary/40" />
                    <span className="font-bold text-foreground tracking-tight text-left">{item.srvcNm}</span>
                </div>
            )
        },
        {
            header: '메소드명',
            accessor: (item: UserLogTableRow) => (
                <div className="text-left">
                    <code className="px-2 py-1 bg-muted rounded border font-mono text-xs text-muted-foreground">
                        {item.mthdNm}
                    </code>
                </div>
            )
        },
        {
            header: '요청자',
            // 표시값은 userNm 우선이지만 정렬 키는 항상 존재하는 계정 ID 다(결측 없는 안정 정렬).
            sortKey: 'dmndUserId',
            accessor: (item: UserLogTableRow) => (
                <div className="flex items-center gap-2 px-3 py-1 bg-card border rounded-lg w-fit shadow-sm">
                    <span className="text-xs font-bold text-foreground">{item.userNm || item.dmndUserId}</span>
                </div>
            ),
            className: 'w-40'
        },
        {
            /*
             * [2026-08-05] '등록일시' 컬럼을 행위 카운터로 교체했다.
             * tb_user_log 에는 등록일시 컬럼이 없어 종전 화면은 항상 '-' 를 그렸고, 정작 이 테이블의
             * 값인 카운터 6종(생성·수정·조회·삭제·출력·오류)은 어디에도 표시되지 않았다.
             * 이 로그는 개별 요청 기록이 아니라 사용자×서비스×메서드×일자 집계이므로 카운터가 본체다.
             */
            // [2026-09-02] '출력' 은 측정되지 않는다 — 집계기가 HTTP 메서드로 처리구분을 판정하는데
            //   다운로드·엑셀 내보내기는 GET 이라 조회와 구분되지 않는다(ProcessTypeCode 에 OUTPUT
            //   매핑이 없다). 그 값을 숫자 0 으로 그리면 "출력이 한 번도 없었다" 로 읽힌다.
            //   측정하지 않는 값은 0 이 아니라 '측정 안 함' 으로 말한다.
            header: '행위 (생성/수정/조회/삭제/출력·미측정/오류)',
            accessor: (item: UserLogTableRow) => (
                <div className="flex items-center gap-1.5 font-mono text-xs tabular-nums">
                    <Terminal size={12} className="opacity-30" />
                    {/* palette-frozen: text-emerald-600 -- 동결 부채: 시맨틱 토큰 이행 전(종전 색 동결표 승계) */}
                    <span className="text-emerald-600 font-bold">{item.crtCnt ?? 0}</span>
                    <span className="text-muted-foreground/40" aria-hidden="true">/</span>
                    <span className="text-primary font-bold">{item.mdfcnCnt ?? 0}</span>
                    <span className="text-muted-foreground/40" aria-hidden="true">/</span>
                    <span className="text-muted-foreground font-bold">{item.inqCnt ?? 0}</span>
                    <span className="text-muted-foreground/40" aria-hidden="true">/</span>
                    <span className="text-destructive-emphasis font-bold">{item.delCnt ?? 0}</span>
                    <span className="text-muted-foreground/40" aria-hidden="true">/</span>
                    {/* 역할 없는 span 에는 aria-label 을 붙일 수 없어, 보이는 '–' 는 숨기고 같은 뜻을 화면 낭독 글자로 둔다. */}
                    <span
                        className="text-muted-foreground font-bold"
                        title="출력 건수는 현재 측정하지 않습니다. 다운로드·내보내기는 HTTP 메서드만으로 조회와 구분되지 않습니다."
                        aria-hidden="true"
                    >
                        –
                    </span>
                    <span className="sr-only">출력 건수 측정 안 함</span>
                    <span className="text-muted-foreground/40" aria-hidden="true">/</span>
                    {/* palette-frozen: text-rose-600 -- 동결 부채: 시맨틱 토큰 이행 전(종전 색 동결표 승계) */}
                    <span className={(item.errCnt ?? 0) > 0 ? 'text-rose-600 font-black' : 'text-muted-foreground font-bold'}>
                        {item.errCnt ?? 0}
                    </span>
                </div>
            ),
            className: 'w-64'
        }
    ];

    return (
        <WorkListPage
            title="사용자 로그"
            description="사용자의 서비스 모듈별 작업 수행 이력을 발생일자 최신순으로 조회합니다."
            breadcrumbItems={[{ label: '시스템관리' }, { label: '로그관리' }, { label: '사용자 로그' }]}
            filterStateKey="system-logs-user"
            activeFilters={activeFilters}
            // 조회 실패 시 총 건수는 0 이 아니라 '알 수 없음'이다.
            totalCount={totalCount}
            toolbarActions={
                /* 전체 결과 xlsx — 서버 스트리밍 export. 조건 일치 전량이라 현재 페이지 반출과 다르다. */
                canExport ? <FullLogExportButton onClick={handleFullExport} disabled={totalCount === undefined}>전체 결과 엑셀 다운로드</FullLogExportButton> : undefined
            }
            filter={
                <KeywordFilter
                    label="요청자명"
                    placeholder="요청자명으로 검색"
                    value={searchKeyword}
                    resetToken={resetToken}
                    inputRef={searchInputRef}
                    clearable
                    resetOnEscape
                    showDraftNotice
                    onSearch={(keyword: string) => { setSearchKeyword(keyword); resetToPageOne(makeFilterKey(keyword, period, pageSize, sort)); }}
                    onReset={() => { setSearchKeyword(''); setPeriod(EMPTY_PERIOD); setResetToken((token) => token + 1); resetToPageOne(makeFilterKey('', EMPTY_PERIOD, pageSize, sort)); }}
                >
                    <PeriodFilter
                        label="조회 기간(발생일자)"
                        value={period}
                        onChange={(next) => { setPeriod(next); resetToPageOne(makeFilterKey(searchKeyword, next, pageSize, sort)); }}
                    />
                </KeywordFilter>
            }
        >
            <StandardDataTable
                accessibleLabel="사용자 로그 목록"
                columns={columns}
                data={logs}
                loading={isListPending || awaitingPageReset}
                refreshing={(isPlaceholderData && isFetching) || awaitingPageReset}
                error={error}
                onRetry={() => refetch()}
                emptyMessage={emptyResultMessage(searchKeyword, '조회된 사용자 로그가 없습니다.', hasPeriod)}
                keyField="rowKey"
                serverSort={{
                    ...sort,
                    onSortChange: (next) => {
                        setSort(next);
                        resetToPageOne(makeFilterKey(searchKeyword, period, pageSize, next));
                    },
                }}
                pagination={{
                    currentPage: page,
                    totalPages: totalPageCount,
                    onPageChange: (nextPage) => {
                        setPendingResetFilterKey(null);
                        setPage(nextPage);
                    },
                    // totalCount 는 셸 툴바가 소유한다(표 하단 중복 표기 방지).
                    pageSize,
                    // 페이지 크기 변경 시 1페이지로 복귀 — 줄어든 총 페이지 밖에 남지 않게 한다.
                    onPageSizeChange: (size: number) => {
                        setPageSize(size);
                        resetToPageOne(makeFilterKey(searchKeyword, period, size, sort));
                    },
                    pageSizeOptions: PAGE_SIZE_OPTIONS,
                }}
            />
            {!isListPending && !error && !awaitingPageReset && data !== undefined && logs.length === 0 && totalCount === 0 && hasActiveFilter && (
                <EmptyRecoveryBar
                    actions={recoveryActions}
                    onResetAll={handleResetAll}
                    focusTargetRef={searchInputRef}
                    className="mt-3"
                />
            )}

            <LogExportReasonDialog
                key={exportScope}
                isOpen={exportOpen}
                blocked={totalCount === undefined}
                onClose={closeExport}
                title="사용자 로그 내보내기"
                totalCount={totalCount}
                onConfirm={confirmFullExport}
            />
        </WorkListPage>
    );
};

export default SystemLogsUserClient;
