'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { systemLogAdminService } from '@/services/foundation/system/SystemLogAdminService';
import type { PageResponse, WebLog } from '@/types/foundation/system';
import { WorkListPage } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { PeriodFilter, EMPTY_PERIOD, periodToParams, hasAppliedPeriod } from '@/app/components/patterns/period-filter';
import { useRememberedListConditions } from '@/lib/hooks/use-remembered-list-conditions';
import { exportCapExceededMessage, isOverExportCap, requestFullExport } from '@/app/components/patterns/full-result-export';
import { LogExportReasonDialog } from '@/app/components/patterns/log-export-reason-dialog';
import { exportWebLogsOperation } from '@/types/generated-operations';
import { FileDown } from 'lucide-react';
import { useToast } from '@/app/components/ui/toast';
import { StandardDataTable, Column, type ServerSortState } from '@/app/components/ui/standard-data-table';
import { Button } from '@/components/ui/button';
import { Globe, Clock, Terminal, Link } from 'lucide-react';
import { usePageParam } from '../use-log-url-state';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';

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
    const [exportOpen, setExportOpen] = useState(false);
    // 반출은 주소 이동이라, 반출 권한이 없으면 사유까지 적은 뒤 서버의 거부 응답 화면으로 떠난다 — 그 단추를 내지 않는다.
    const canExport = canPermission(useAuth().user, 'WEB_LOG_EXPORT');
    const [sort, setSort] = useState<ServerSortState>({});
    const { toast } = useToast();

    const { data, isPending: isListPending, error, refetch, isPlaceholderData, isFetching } = useQuery<PageResponse<WebLog>>({
        queryKey: ['admin-logs-web', page, pageSize, searchKeyword, sort, periodToParams(period)],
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
    const totalCount = Number(data?.total || 0);

    /** 전체 결과 xlsx 요청. 상한 초과는 다운로드를 시작하지 않고 즉시 알린다(서버도 같은 상한으로 400). */
    const handleFullExport = () => {
        if (isOverExportCap(totalCount)) {
            toast(exportCapExceededMessage(totalCount), 'error');
            return;
        }
        setExportOpen(true);
    };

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
                    {item.occrYmd || '-'}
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
            // 조회 실패 시 총 건수는 0 이 아니라 '알 수 없음'이다.
            totalCount={error || data === undefined ? undefined : totalCount}
            toolbarActions={
                /* 전체 결과 xlsx — 서버 스트리밍 export. 조건 일치 전량이라 현재 페이지 반출과 다르다. */
                canExport ? (
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleFullExport}
                    className="gap-2 border-primary/40 text-xs font-bold text-primary hover:bg-primary/5 hover:text-primary"
                >
                    <FileDown size={16} aria-hidden="true" />
                    전체 결과 엑셀 다운로드
                </Button>
                ) : undefined
            }
            filter={
                <KeywordFilter
                    label="URL · IP"
                    placeholder="URL, IP 검색"
                    value={searchKeyword}
                    onSearch={(keyword: string) => { setSearchKeyword(keyword); setPage(1); }}
                    // [2026-09-26 DIP C6] 초기화는 기간도 지운다 — 종전에는 검색어만 비우고 기간이 남아, 비운 줄 안 조건이 계속 걸렸다.
                    onReset={() => { setSearchKeyword(''); setPeriod(EMPTY_PERIOD); setPage(1); }}
                >
                    <PeriodFilter
                        label="조회 기간(발생일자)"
                        value={period}
                        onChange={(next) => { setPeriod(next); setPage(1); }}
                    />
                </KeywordFilter>
            }
        >
            <StandardDataTable
                accessibleLabel="웹 로그 목록"
                columns={columns}
                data={logs}
                loading={isListPending}
                refreshing={isPlaceholderData && isFetching}
                error={error}
                onRetry={() => refetch()}
                emptyMessage={emptyResultMessage(searchKeyword, '조회된 웹 로그가 없습니다.', hasAppliedPeriod(period))}
                keyField="webLogSn"
                serverSort={{
                    ...sort,
                    onSortChange: (next) => {
                        setSort(next);
                        setPage(1);
                    },
                }}
                pagination={{
                    currentPage: page,
                    totalPages: totalPageCount,
                    onPageChange: setPage,
                    // totalCount 는 셸 툴바가 소유한다(표 하단 중복 표기 방지).
                    pageSize,
                    // 페이지 크기 변경 시 1페이지로 복귀 — 줄어든 총 페이지 밖에 남지 않게 한다.
                    onPageSizeChange: (size: number) => { setPageSize(size); setPage(1); },
                    pageSizeOptions: PAGE_SIZE_OPTIONS,
                }}
            />

            <LogExportReasonDialog
                isOpen={exportOpen}
                onClose={() => setExportOpen(false)}
                title="웹 로그 내보내기"
                totalCount={totalCount}
                onConfirm={confirmFullExport}
            />
        </WorkListPage>
    );
};

export default SystemLogsWebClient;
