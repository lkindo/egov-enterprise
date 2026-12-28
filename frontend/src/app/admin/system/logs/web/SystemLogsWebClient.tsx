'use client';

import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { systemLogAdminService } from '@/services/foundation/system/SystemLogAdminService';
import type { PageResponse, WebLog } from '@/types/foundation/system';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { EmptyRecoveryBar, type EmptyRecoveryAction } from '@/app/components/patterns/empty-recovery-bar';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { PeriodFilter, EMPTY_PERIOD, periodToParams, hasAppliedPeriod, type PeriodValue } from '@/app/components/patterns/period-filter';
import { useRememberedListConditions } from '@/lib/hooks/use-remembered-list-conditions';
import { requestFullExport } from '@/app/components/patterns/full-result-export';
import { LogExportReasonDialog } from '@/app/components/patterns/log-export-reason-dialog';
import { exportWebLogsOperation } from '@/types/generated-operations';
import { useToast } from '@/app/components/ui/toast';
import { StandardDataTable, Column, type ServerSortState } from '@/app/components/ui/standard-data-table';
import { Globe, Clock, Terminal, Link } from 'lucide-react';
import { FullLogExportButton, useFullLogExportDialog } from '../full-log-export-control';
import { usePageParam } from '../use-log-url-state';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { toDisplayYmd } from '@/lib/format-date';

const DEFAULT_PAGE_SIZE = 10;
const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

const SystemLogsWebClient = () => {
    const [page, setPage] = usePageParam();
    // [2026-09-26 DIP B5 F3] 기간 프리셋과 페이지당 건수는 이 화면에서 마지막으로 고른 값을 기억한다(이 브라우저에만).
    const { pageSize, setPageSize, period, setPeriod } = useRememberedListConditions('logs-web', {
      defaultPageSize: DEFAULT_PAGE_SIZE,
      pageSizeOptions: PAGE_SIZE_OPTIONS,
    });
    const [searchKeyword, setSearchKeyword] = useState('');
    // 반출은 주소 이동이라, 반출 권한이 없으면 사유까지 적은 뒤 서버의 거부 응답 화면으로 떠난다 — 그 단추를 내지 않는다.
    const { user } = useAuth();
    const canExport = canPermission(user, 'WEB_LOG_EXPORT');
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
            nextSort.sortBy === 'occrYmd' || nextSort.sortBy === 'webLogSn' ? `${nextSort.sortBy}:${nextSort.sortDir ?? ''}` : '',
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

    const { data, isPending: isListPending, error, refetch, isPlaceholderData, isFetching } = useQuery<PageResponse<WebLog>>({
        queryKey: ['admin-logs-web', page, pageSize, searchKeyword, sort, periodToParams(period)],
        enabled: !awaitingPageReset,
        // 화면 번호(1부터)를 그대로 보낸다(ADR-0036). 종전의 옛 이름 전달은 무시돼 항상 1페이지가 조회됐다.
        queryFn: () => systemLogAdminService.getWebLogs({
            page,
            size: pageSize,
            searchKeyword,
            ...periodToParams(period),
            ...(sort.sortBy === 'occrYmd' || sort.sortBy === 'webLogSn'
                ? { sortBy: sort.sortBy, sortDir: sort.sortDir }
                : {}),
        }),
    });

    const logs = data?.list ?? [];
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
            operation: exportWebLogsOperation,
            reason,
            totalCount,
            searchKeyword,
            period,
            onTooMany: (message) => toast(message, 'error'),
        });
    };


    const columns: Column<WebLog>[] = [
        {
            header: '웹 로그 일련번호',
            serverSortKey: 'webLogSn',
            accessor: (item: WebLog) => (
                <div className="flex items-center gap-2 font-mono text-xs font-bold text-muted-foreground tabular-nums text-left">
                    <Terminal size={12} className="opacity-30" />
                    {item.webLogSn ?? '-'}
                </div>
            ),
            className: 'w-40'
        },
        {
            header: '요청 URL',
            accessor: (item: WebLog) => (
                <div className="flex items-center gap-2">
                    <Link size={12} className="text-primary/40 shrink-0" />
                    <span className="font-mono text-xs text-muted-foreground truncate max-w-[240px]">{item.url}</span>
                </div>
            )
        },
        {
            header: '요청자',
            // 현재 페이지 범위 클라이언트 정렬(opt-in).
            sortKey: 'dmndUserId',
            accessor: (item: WebLog) => (
                <span className="text-xs font-bold text-foreground">{item.dmndUserId || '-'}</span>
            ),
            className: 'w-32'
        },
        {
            header: '응답시간',
            // 숫자 필드라 수치 정렬이 그대로 성립한다(느린 요청 탐색용).
            sortKey: 'prcsTm',
            accessor: (item: WebLog) => (
                <div className="flex items-center gap-1.5 font-bold text-muted-foreground">
                    <Clock size={12} className="opacity-30" />
                    <span className="text-xs tabular-nums">{item.prcsTm ?? '-'}</span>
                    {item.prcsTm != null ? <span className="text-xs text-muted-foreground">ms</span> : null}
                </div>
            ),
            className: 'w-28'
        },
        {
            header: '요청자IP',
            accessor: (item: WebLog) => (
                <div className="flex items-center gap-2 font-mono text-xs font-bold text-muted-foreground tabular-nums">
                    <Globe size={12} className="opacity-30" />
                    {item.dmndUserIpAddr || '-'}
                </div>
            ),
            className: 'w-40'
        },
        {
            header: '발생일자',
            serverSortKey: 'occrYmd',
            accessor: (item: WebLog) => (
                <div className="font-mono text-xs text-muted-foreground tabular-nums">
                    {toDisplayYmd(item.occrYmd)}
                </div>
            ),
            className: 'w-44'
        }
    ];

    return (
        <WorkListPage
            title="웹 로그"
            description="HTTP 요청·응답 이력을 발생일자 최신순으로 조회합니다."
            breadcrumbItems={[{ label: '시스템관리' }, { label: '로그관리' }, { label: '웹 로그' }]}
            filterStateKey="system-logs-web"
            activeFilters={activeFilters}
            // 조회 실패 시 총 건수는 0 이 아니라 '알 수 없음'이다.
            totalCount={totalCount}
            toolbarActions={
                /* 전체 결과 xlsx — 서버 스트리밍 export. 조건 일치 전량이라 현재 페이지 반출과 다르다. */
                canExport ? <FullLogExportButton onClick={handleFullExport} disabled={totalCount === undefined}>전체 결과 엑셀 다운로드</FullLogExportButton> : undefined
            }
            filter={
                <KeywordFilter
                    label="URL · IP"
                    placeholder="URL, IP 검색"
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
                accessibleLabel="웹 로그 목록"
                columns={columns}
                data={logs}
                loading={isListPending || awaitingPageReset}
                refreshing={(isPlaceholderData && isFetching) || awaitingPageReset}
                error={error}
                onRetry={() => refetch()}
                emptyMessage={emptyResultMessage(searchKeyword, '조회된 웹 로그가 없습니다.', hasPeriod)}
                keyField="webLogSn"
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
                title="웹 로그 내보내기"
                totalCount={totalCount}
                onConfirm={confirmFullExport}
            />
        </WorkListPage>
    );
};

export default SystemLogsWebClient;
