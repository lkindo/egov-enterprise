'use client';

import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { systemLogAdminService } from '@/services/foundation/system/SystemLogAdminService';
import type { PageResponse, PrivacyLog } from '@/types/foundation/system';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { EmptyRecoveryBar, type EmptyRecoveryAction } from '@/app/components/patterns/empty-recovery-bar';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { PeriodFilter, EMPTY_PERIOD, periodToParams, hasAppliedPeriod, type PeriodValue } from '@/app/components/patterns/period-filter';
import { useRememberedListConditions } from '@/lib/hooks/use-remembered-list-conditions';
import { requestFullExport } from '@/app/components/patterns/full-result-export';
import { LogExportReasonDialog } from '@/app/components/patterns/log-export-reason-dialog';
import { exportPrivacyLogsOperation } from '@/types/generated-operations';
import { useToast } from '@/app/components/ui/toast';
import { StandardDataTable, Column, type ServerSortState } from '@/app/components/ui/standard-data-table';
import { Calendar, User, Tag } from 'lucide-react';
import { FullLogExportButton, useFullLogExportDialog } from '../full-log-export-control';
import { usePageParam } from '../use-log-url-state';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';

const DEFAULT_PAGE_SIZE = 10;
const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

const SystemLogsPrivacyClient = () => {
    const [page, setPage] = usePageParam();
    // [2026-09-26 DIP B5 F3] 기간 프리셋과 페이지당 건수는 이 화면에서 마지막으로 고른 값을 기억한다(이 브라우저에만).
    const { pageSize, setPageSize, period, setPeriod } = useRememberedListConditions('logs-privacy', {
      defaultPageSize: DEFAULT_PAGE_SIZE,
      pageSizeOptions: PAGE_SIZE_OPTIONS,
    });
    const [searchKeyword, setSearchKeyword] = useState('');
    // 반출은 주소 이동이라, 반출 권한이 없으면 사유까지 적은 뒤 서버의 거부 응답 화면으로 떠난다 — 그 단추를 내지 않는다.
    const { user } = useAuth();
    const canExport = canPermission(user, 'PRIVACY_EXPORT');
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
            nextSort.sortBy === 'inqDt' ? (nextSort.sortDir ?? '') : '',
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

    const { data, isPending: isListPending, error, refetch, isPlaceholderData, isFetching } = useQuery<PageResponse<PrivacyLog>>({
        queryKey: ['admin-logs-privacy', page, pageSize, searchKeyword, sort, periodToParams(period)],
        enabled: !awaitingPageReset,
        // 화면 번호(1부터)를 그대로 보낸다(ADR-0036). 종전의 옛 이름 전달은 무시돼 항상 1페이지가 조회됐다.
        queryFn: () => systemLogAdminService.getPrivacyLogs({
            page,
            size: pageSize,
            searchKeyword,
            ...periodToParams(period),
            ...(sort.sortBy === 'inqDt'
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

    /*
     * [2026-08-05] 컬럼을 tb_privacy_log 실물에 맞췄다.
     * 종전 컬럼(로그ID·대상명·대상구분·처리구분·요청자ID·등록일시)은 백엔드에 존재하지 않는
     * 필드를 참조하고 있어 어떤 값도 그릴 수 없었다. 실제 컬럼은 요청ID·조회일시·서비스명·
     * 조회대상정보·조회자ID·조회자IP 다.
     */

    /** 전체 결과 xlsx 요청. 상한 초과는 다운로드를 시작하지 않고 즉시 알린다(서버도 같은 상한으로 400). */
    const confirmFullExport = (reason: string) => {
        requestFullExport({
            operation: exportPrivacyLogsOperation,
            reason,
            totalCount,
            searchKeyword,
            period,
            onTooMany: (message) => toast(message, 'error'),
        });
    };

    const columns: Column<PrivacyLog>[] = [
        {
            header: '조회일시',
            serverSortKey: 'inqDt',
            accessor: (item: PrivacyLog) => (
                <div className="flex items-center gap-1.5 whitespace-nowrap font-mono text-xs font-bold text-muted-foreground tabular-nums">
                    <Calendar size={14} className="shrink-0 opacity-30" />
                    {item.inqDt ? item.inqDt.replace('T', ' ').substring(0, 19) : '-'}
                </div>
            ),
            className: 'whitespace-nowrap'
        },
        {
            header: '조회 대상 정보',
            className: 'min-w-[11rem] max-w-[15rem]',
            accessor: (item: PrivacyLog) => (
                <div className="flex items-center gap-2">
                    <User size={14} className="shrink-0 text-primary/40" />
                    <span className="break-keep text-xs font-bold leading-snug text-foreground">{item.inqInfo || '-'}</span>
                </div>
            )
        },
        {
            header: '정보주체 ID',
            accessor: (item: PrivacyLog) => (
                <div className="break-all font-mono text-xs font-bold text-muted-foreground tabular-nums">
                    {item.trprId || '-'}
                </div>
            ),
            className: 'max-w-[7rem]'
        },
        {
            header: '서비스명',
            sortKey: 'srvcNm',
            className: 'max-w-[10.5rem]',
            accessor: (item: PrivacyLog) => (
                <div className="flex items-center gap-1.5">
                    <Tag size={12} className="shrink-0 text-primary/40" />
                    <code className="break-all px-1.5 py-0.5 bg-hub-purple/10 text-hub-purple text-xs font-bold rounded border border-hub-purple/20">
                        {item.srvcNm}
                    </code>
                </div>
            )
        },
        {
            header: '조회자',
            sortKey: 'dmndUserId',
            accessor: (item: PrivacyLog) => (
                <div className="whitespace-nowrap px-2 py-0.5 bg-card border rounded-lg w-fit shadow-sm text-xs font-bold text-foreground">
                    {item.dmndUserId}
                </div>
            ),
            className: 'whitespace-nowrap'
        },
        {
            header: '조회자 IP',
            accessor: (item: PrivacyLog) => (
                <div className="whitespace-nowrap font-mono text-xs font-bold text-muted-foreground tabular-nums">
                    {item.dmndUserIpAddr || '-'}
                </div>
            ),
            className: 'whitespace-nowrap'
        }
    ];

    return (
        <WorkListPage
            title="개인정보 접근 로그"
            description="개인정보 접근 및 처리 이력을 조회일시 최신순으로 추적합니다."
            breadcrumbItems={[{ label: '시스템관리' }, { label: '로그관리' }, { label: '개인정보 접근 로그' }]}
            filterStateKey="system-logs-privacy"
            activeFilters={activeFilters}
            // 조회 실패 시 총 건수는 0 이 아니라 '알 수 없음'이다.
            totalCount={totalCount}
            toolbarActions={
                /* 전체 결과 xlsx — 서버 스트리밍 export. 조건 일치 전량이라 현재 페이지 반출과 다르다. */
                canExport ? <FullLogExportButton onClick={handleFullExport} disabled={totalCount === undefined}>전체 결과 엑셀 다운로드</FullLogExportButton> : undefined
            }
            filter={
                <KeywordFilter
                    label="조회 대상 정보"
                    placeholder="조회 대상 정보로 검색"
                    value={searchKeyword}
                    resetToken={resetToken}
                    inputRef={searchInputRef}
                    clearable
                    resetOnEscape
                    showDraftNotice
                    onSearch={(keyword) => { setSearchKeyword(keyword); resetToPageOne(makeFilterKey(keyword, period, pageSize, sort)); }}
                    onReset={() => { setSearchKeyword(''); setPeriod(EMPTY_PERIOD); setResetToken((token) => token + 1); resetToPageOne(makeFilterKey('', EMPTY_PERIOD, pageSize, sort)); }}
                >
                    <PeriodFilter
                        label="조회 기간(조회일시)"
                        value={period}
                        onChange={(next) => { setPeriod(next); resetToPageOne(makeFilterKey(searchKeyword, next, pageSize, sort)); }}
                    />
                </KeywordFilter>
            }
        >
            <StandardDataTable
                accessibleLabel="개인정보 접근 로그 목록"
                columns={columns}
                data={logs}
                loading={isListPending || awaitingPageReset}
                refreshing={(isPlaceholderData && isFetching) || awaitingPageReset}
                error={error}
                onRetry={() => refetch()}
                emptyMessage={emptyResultMessage(searchKeyword, '조회된 개인정보 접근 로그가 없습니다.', hasPeriod)}
                keyField="prvcLogSn"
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
                title="개인정보 접근 로그 내보내기"
                totalCount={totalCount}
                onConfirm={confirmFullExport}
            />
        </WorkListPage>
    );
};

export default SystemLogsPrivacyClient;
