'use client';

import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { systemLogAdminService } from '@/services/foundation/system/SystemLogAdminService';
import type { PageResponse, SysLog } from '@/types/foundation/system';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { EmptyRecoveryBar, type EmptyRecoveryAction } from '@/app/components/patterns/empty-recovery-bar';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { PeriodFilter, EMPTY_PERIOD, periodToParams, hasAppliedPeriod, type PeriodValue } from '@/app/components/patterns/period-filter';
import { useRememberedListConditions } from '@/lib/hooks/use-remembered-list-conditions';
import { requestFullExport } from '@/app/components/patterns/full-result-export';
import { LogExportReasonDialog } from '@/app/components/patterns/log-export-reason-dialog';
import { exportSystemLogsOperation } from '@/types/generated-operations';
import { useToast } from '@/app/components/ui/toast';
import { StandardDataTable, Column, type ServerSortState } from '@/app/components/ui/standard-data-table';
import { DataExportExcel } from '@/app/components/ui/data-export-excel';
import { Clock, Terminal, FileText } from 'lucide-react';
import { FullLogExportButton, useFullLogExportDialog } from '../full-log-export-control';
import { usePageParam } from '../use-log-url-state';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { toDisplayYmd } from '@/lib/format-date';

const DEFAULT_PAGE_SIZE = 10;
const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

const EXPORT_HEADERS = [
    { label: '시스템 로그 일련번호', key: 'sysLogSn' },
    { label: '요청ID', key: 'dmndId' },
    { label: '발생일자', key: 'ocrnYmd' },
    { label: '서비스설명', key: 'srvcNm' },
    { label: '메소드명', key: 'methodNm' },
    { label: '응답시간(ms)', key: 'prcsTm' },
    { label: '처리구분', key: 'prcsSeCd' },
    { label: '응답코드', key: 'rspnsCd' },
    { label: '오류구분', key: 'errSeCd' },
    { label: '요청자ID', key: 'dmndUserId' },
    { label: '요청자IP', key: 'rqesterIp' },
];

const SystemLogsSystemClient = () => {
    const [page, setPage] = usePageParam();
    // [2026-09-26 DIP B5 F3] 기간 프리셋과 페이지당 건수는 이 화면에서 마지막으로 고른 값을 기억한다(이 브라우저에만).
    const { pageSize, setPageSize, period, setPeriod } = useRememberedListConditions('logs-system', {
      defaultPageSize: DEFAULT_PAGE_SIZE,
      pageSizeOptions: PAGE_SIZE_OPTIONS,
    });
    const [searchKeyword, setSearchKeyword] = useState('');
    // 반출은 주소 이동이라, 반출 권한이 없으면 사유까지 적은 뒤 서버의 거부 응답 화면으로 떠난다 — 그 단추를 내지 않는다.
    const { user } = useAuth();
    const canExport = canPermission(user, 'SYS_LOG_EXPORT');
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
            nextSort.sortBy === 'ocrnYmd' || nextSort.sortBy === 'dmndId' ? `${nextSort.sortBy}:${nextSort.sortDir ?? ''}` : '',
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

    const { data, isPending: isListPending, isError, isPlaceholderData, error, refetch, isFetching } = useQuery<PageResponse<SysLog>>({
        queryKey: ['admin-logs-system', page, pageSize, searchKeyword, sort, periodToParams(period)],
        enabled: !awaitingPageReset,
        queryFn: () => systemLogAdminService.getSystemLogs({
            page,
            size: pageSize,
            searchWrd: searchKeyword,
            ...periodToParams(period),
            ...(sort.sortBy === 'ocrnYmd' || sort.sortBy === 'dmndId'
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
            operation: exportSystemLogsOperation,
            reason,
            totalCount: totalCount,
            searchKeyword,
            period,
            onTooMany: (message) => toast(message, 'error'),
        });
    };


    const columns: Column<SysLog>[] = [
        {
            header: '요청ID',
            serverSortKey: 'dmndId',
            accessor: (item: SysLog) => (
                <div className="flex items-center gap-2 font-mono text-xs font-bold text-muted-foreground tabular-nums text-left">
                    <Terminal size={12} className="opacity-30" />
                    {item.dmndId}
                </div>
            ),
            className: 'w-40'
        },
        {
            header: '발생일자',
            serverSortKey: 'ocrnYmd',
            accessor: (item: SysLog) => (
                <div className="flex items-center gap-2 font-mono text-xs font-bold text-muted-foreground tabular-nums">
                    {toDisplayYmd(item.ocrnYmd)}
                </div>
            ),
            className: 'w-52'
        },
        {
            header: '서비스설명',
            sortKey: 'srvcNm',
            accessor: (item: SysLog) => (
                <div className="flex items-center gap-2">
                    <FileText size={14} className="text-primary/40" />
                    <span className="font-bold text-foreground tracking-tight text-left">{item.srvcNm}</span>
                </div>
            )
        },
        {
            header: '메소드명',
            accessor: (item: SysLog) => (
                <div className="text-left">
                    <code className="px-2 py-1 bg-muted rounded border font-mono text-xs text-muted-foreground">
                        {item.methodNm}
                    </code>
                </div>
            )
        },
        {
            header: '응답시간',
            accessor: (item: SysLog) => (
                <div className="flex items-center gap-1.5 font-bold text-muted-foreground">
                    <Clock size={12} className="opacity-30" />
                    <span className="text-xs">{item.prcsTm || '-'}</span>
                    {item.prcsTm ? <span className="text-xs text-muted-foreground font-medium">ms</span> : null}
                </div>
            ),
            className: 'w-24'
        },
        {
            // 기존 '상태' 열은 데이터와 무관하게 전 행에 SUCCESS 배지를 찍는 거짓 지표였다.
            // 실제 값인 처리구분(prcsSeCd)을 노출한다.
            header: '처리구분',
            sortKey: 'prcsSeCd',
            // 가운데 정렬은 표 모드(md 이상)에서만 — md 미만 카드에서는 다른 칸처럼 값이 라벨 옆 왼쪽에 붙는다.
            accessor: (item: SysLog) => (
                <div className="flex items-center md:justify-center">
                    <span className="px-2 py-0.5 bg-muted text-muted-foreground text-xs font-bold rounded-md border border-border tracking-tighter">
                        {item.prcsSeCd || '-'}
                    </span>
                </div>
            ),
            className: 'w-28'
        },
        {
            // [2026-09-02] 이 표는 이제 **실패 요청 전용**이다(SystemErrorLogListener 가 4xx 이상만
            //   기록한다). 그런데 리스너가 쓰는 응답코드·오류구분이 DTO 에 없어 어느 화면도 못 읽었다 —
            //   "무엇이 실패했는가" 를 보여 줘야 할 표가 정작 그 값을 숨기고 있었다.
            //   서버 오류(5xx)와 클라이언트 오류(4xx)는 조사 주체가 다르므로 색으로도 가른다.
            header: '응답',
            sortKey: 'rspnsCd',
            accessor: (item: SysLog) => (
                <div className="flex items-center gap-1.5 md:justify-center">
                    <span className={
                        item.errSeCd === 'SERVER'
                            ? 'px-2 py-0.5 rounded-md border text-xs font-bold tabular-nums bg-destructive/10 text-destructive-emphasis border-destructive/30'
                            : 'px-2 py-0.5 rounded-md border text-xs font-bold tabular-nums bg-warning/10 text-foreground border-warning/30'
                    }>
                        {item.rspnsCd || '-'}
                    </span>
                    <span className="text-xs text-muted-foreground">
                        {item.errSeCd === 'SERVER' ? '서버' : item.errSeCd === 'CLIENT' ? '요청' : ''}
                    </span>
                </div>
            ),
            className: 'w-32'
        }
    ];

    return (
        <WorkListPage
            title="시스템 로그"
            description="실패한 API 요청(4xx·5xx)을 발생일자 최신순으로 조회합니다. 정상 요청 이력은 웹 로그에 있습니다."
            breadcrumbItems={[{ label: '시스템관리' }, { label: '로그관리' }, { label: '시스템 로그' }]}
            filterStateKey="system-logs-system"
            activeFilters={activeFilters}
            // 조회 실패 시 총 건수는 0 이 아니라 '알 수 없음'이다.
            totalCount={totalCount}
            filter={
                <KeywordFilter
                    label="서비스 설명 · 요청ID"
                    placeholder="서비스설명, 요청ID 검색"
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
            toolbarActions={
                <div className="flex items-center gap-2">
                    {/* 검증된 CSV(BOM 포함) 반출 — 현재 페이지 범위다.
                        첫 조회 중·실패·이전 쪽 자리표시 데이터·쪽 복귀 대기 중에는 잠근다(확인된 0건은 잠그지 않는다). */}
                    <DataExportExcel
                        scope="page"
                        data={logs}
                        headers={EXPORT_HEADERS}
                        filename="시스템로그"
                        disabled={isPlaceholderData || data === undefined || isError || awaitingPageReset}
                        className="flex h-[var(--control-h-sm)] items-center gap-2 rounded-md border border-border px-3 text-xs font-bold text-muted-foreground transition-colors hover:text-primary disabled:opacity-40"
                    />

                    {/* 전체 결과 xlsx — 서버 스트리밍 export. 조건 일치 전량이라 위 버튼과 범위가 다르다. */}
                    {canExport ? <FullLogExportButton onClick={handleFullExport} disabled={totalCount === undefined}>전체 결과 엑셀 다운로드</FullLogExportButton> : null}
                </div>
            }
        >
            <StandardDataTable
                accessibleLabel="시스템 로그 목록"
                columns={columns}
                data={logs}
                loading={isListPending || awaitingPageReset}
                refreshing={(isPlaceholderData && isFetching) || awaitingPageReset}
                error={error}
                onRetry={() => refetch()}
                emptyMessage={emptyResultMessage(searchKeyword, '조회된 시스템 로그가 없습니다.', hasPeriod)}
                keyField="sysLogSn"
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
                title="시스템 로그 내보내기"
                totalCount={totalCount}
                onConfirm={confirmFullExport}
            />
        </WorkListPage>
    );
};

export default SystemLogsSystemClient;
