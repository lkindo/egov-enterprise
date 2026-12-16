'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { systemLogAdminService } from '@/services/foundation/system/SystemLogAdminService';
import type { LoginLog, PageResponse } from '@/types/foundation/system';
import { WorkListPage } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { PeriodFilter, EMPTY_PERIOD, periodToParams, hasAppliedPeriod } from '@/app/components/patterns/period-filter';
import { useRememberedListConditions } from '@/lib/hooks/use-remembered-list-conditions';
import { clearTargetHandoff, useTargetHandoff } from '@/lib/navigation/target-handoff';
import { StandardDataTable, Column, type ServerSortState } from '@/app/components/ui/standard-data-table';
import { DataExportExcel } from '@/app/components/ui/data-export-excel';
import { Button } from '@/components/ui/button';
import { useToast } from '@/app/components/ui/toast';
import { exportCapExceededMessage, isOverExportCap, requestFullExport } from '@/app/components/patterns/full-result-export';
import { LogExportReasonDialog } from '@/app/components/patterns/log-export-reason-dialog';
import { exportLoginLogsOperation } from '@/types/generated-operations';
import { FileDown } from 'lucide-react';
import { usePageParam } from '../use-log-url-state';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { loginMethodLabel } from '@/lib/login-method-label';

const DEFAULT_PAGE_SIZE = 10;
const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];


// 반출 파일의 값은 원문 코드다(화면 표기로 바꾸지 않는다) — 머리글 이름만 화면 열과 같다.
const EXPORT_HEADERS = [
    { label: '로그인 일련번호', key: 'lgnSn' },
    { label: '발생시점', key: 'creatDt' },
    { label: '사용자ID', key: 'loginId' },
    { label: '접속IP', key: 'loginIp' },
    { label: '접속 방법', key: 'loginMthd' },
    { label: '오류여부', key: 'errOccrrAt' },
    { label: '오류코드', key: 'errorCode' },
];

/**
 * 로그인 실패 사유(서버 LoginFailureReason 의 감사 코드)를 관리자가 읽을 말로 옮긴다(2026-09-25 DIP S6 ⑤).
 * 로그인 API 는 사유와 무관하게 같은 401 을 돌려주고, 사유는 이 감사 기록에만 남는다.
 * 모르는 코드는 원문을 그대로 보인다 — 없는 뜻을 지어내지 않는다.
 */
const LOGIN_FAILURE_LABELS: Readonly<Record<string, string>> = {
    BAD_CRED: '아이디·비밀번호 불일치',
    LOCKED: '계정 잠김',
    DISABLED: '비활성 계정',
    ACCT_EXPIRED: '계정 만료',
    PW_EXPIRED: '비밀번호 만료',
    POLICY_BLOCK: '정책: 접속 제한',
    POLICY_IP: '정책: 허용되지 않은 IP',
    POLICY_TIME: '정책: 허용 시간 밖',
    OTP_MISSING: '2단계 인증 번호 없음',
    OTP_INVALID: '2단계 인증 번호 불일치',
    AUTH_SERVICE: '인증 서비스 오류',
    RFSH_REUSE: '재발급 토큰 재사용으로 세션 종료',
    AUTH_FAILED: '인증 실패',
};

function loginFailureLabel(code: string | null | undefined): string {
    if (!code) return '오류';
    return LOGIN_FAILURE_LABELS[code] ?? code;
}

const SystemLogsLoginClient = () => {
    const [page, setPage] = usePageParam();
    // [2026-09-26 DIP B5 F3] 기간 프리셋과 페이지당 건수는 이 화면에서 마지막으로 고른 값을 기억한다(이 브라우저에만).
    const { pageSize, setPageSize, period, setPeriod } = useRememberedListConditions('logs-login', {
      defaultPageSize: DEFAULT_PAGE_SIZE,
      pageSizeOptions: PAGE_SIZE_OPTIONS,
    });
    // [2026-10-01] 사용자 상세에서 넘어오면 그 사람의 로그인 ID 로 조회해 연다(탭 세션 인계, URL 비노출).
    //   사용자가 조건을 직접 바꾸면 인계를 지운다.
    const handedUser = useTargetHandoff('login-log-user');
    const [chosenKeyword, setChosenKeyword] = useState<string | null>(null);
    const searchKeyword = chosenKeyword ?? handedUser?.loginId ?? '';
    const setSearchKeyword = (next: string) => { clearTargetHandoff('login-log-user'); setChosenKeyword(next); };
    const { error: toastError } = useToast();
    const [exportOpen, setExportOpen] = useState(false);
    // 반출은 주소 이동이라, 반출 권한이 없으면 사유까지 적은 뒤 서버의 거부 응답 화면으로 떠난다 — 그 단추를 내지 않는다.
    const canExport = canPermission(useAuth().user, 'LOGIN_LOG_EXPORT');
    // [Wave 4 GAP-UI-001] 발생시점 열은 서버가 접속일시로 목록 전체를 정렬한다(인덱스가 받치는 열). 비우면 최신순이다.
    const [sort, setSort] = useState<ServerSortState>({});

    const { data, isPending: isListPending, isError, isPlaceholderData, error, refetch, isFetching } = useQuery<PageResponse<LoginLog>>({
        queryKey: ['admin-logs-login', page, pageSize, searchKeyword, sort, periodToParams(period)],
        queryFn: () => systemLogAdminService.getLoginLogs({
            page,
            size: pageSize,
            searchWrd: searchKeyword,
            ...periodToParams(period),
            ...(sort.sortBy === 'crtDt' ? { sortDir: sort.sortDir ?? 'asc' } : {}),
        }),
    });

    const logs = data?.list ?? [];
    const totalPageCount = data?.totalPage || 1;
    const totalCount = Number(data?.total || 0);

    /**
     * 전체 결과 xlsx 다운로드 — 사유를 입력받은 뒤 현재 검색 조건을 그대로 실어 보낸다.
     * 서버는 페이지 파라미터를 무시하고 조건 일치 전량을 스트리밍하므로
     * page/size 는 부치지 않는다(검색어만 서버 계약 키 searchKeyword 로 전달).
     */
    const handleFullExport = () => {
        if (isOverExportCap(totalCount)) {
            toastError(exportCapExceededMessage(totalCount));
            return;
        }
        setExportOpen(true);
    };

    const confirmFullExport = (reason: string) => {
        requestFullExport({
            operation: exportLoginLogsOperation,
            reason,
            totalCount,
            searchKeyword,
            period,
            onTooMany: (message) => toastError(message),
        });
    };

    const columns: Column<LoginLog>[] = [
        {
            header: '로그인 일련번호',
            accessor: (item: LoginLog) => (
                <div className="flex items-center gap-2 font-mono text-xs font-bold text-muted-foreground tabular-nums">
                    {item.lgnSn}
                </div>
            ),
            className: 'w-40'
        },
        {
            header: '발생시점',
            // [Wave 4] 서버 정렬 — 접속일시(ix_tb_login_log_crt_dt)로 목록 전체를 정렬한다.
            serverSortKey: 'crtDt',
            accessor: (item: LoginLog) => (
                <div className="flex items-center gap-2 font-mono text-xs font-bold text-muted-foreground tabular-nums">
                    {item.creatDt ? item.creatDt.substring(0, 19).replace('T', ' ') : '-'}
                </div>
            ),
            className: 'w-52'
        },
        {
            header: '사용자ID',
            sortKey: 'loginId',
            accessor: (item: LoginLog) => (
                <span className="text-xs font-medium text-foreground">{item.loginId || '-'}</span>
            ),
            className: 'w-48'
        },
        {
            header: '접속IP',
            accessor: (item: LoginLog) => (
                <div className="flex items-center gap-2 font-mono text-xs font-bold text-muted-foreground tabular-nums">
                    {item.loginIp || '-'}
                </div>
            ),
            className: 'w-40'
        },
        {
            header: '접속 방법',
            sortKey: 'loginMthd',
            // 가운데 정렬은 표 모드(md 이상)에서만 — md 미만 카드에서는 다른 칸처럼 값이 라벨 옆 왼쪽에 붙는다.
            accessor: (item: LoginLog) => (
                <div className="flex items-center md:justify-center">
                    <span className={`px-2 py-0.5 rounded-md text-xs font-bold border tracking-tighter ${
                        item.loginMthd === 'LOGIN' ? 'bg-hub-indigo/10 text-hub-indigo border-hub-indigo/20' : 'bg-muted text-muted-foreground border-border'
                    }`}>
                        {item.loginMthd ? loginMethodLabel(item.loginMthd) : '-'}
                    </span>
                </div>
            ),
            className: 'w-24'
        },
        {
            // 계약에 존재하는 실제 값(errOccrrAt/errorCode)만 표기한다.
            header: '오류',
            accessor: (item: LoginLog) => (
                <div className="flex items-center md:justify-center">
                    {item.errOccrrAt === 'Y' ? (
                        <span
                            className="px-2 py-0.5 rounded-md text-xs font-bold border bg-destructive/10 text-destructive-emphasis border-destructive/40"
                            title={item.errorCode || undefined}
                        >
                            {loginFailureLabel(item.errorCode)}
                        </span>
                    ) : (
                        <span className="text-xs font-bold text-muted-foreground">-</span>
                    )}
                </div>
            ),
            className: 'w-28'
        }
    ];

    return (
        <WorkListPage
            title="로그인 로그"
            description="시스템 로그인 성공·실패 이력을 접속일시 최신순으로 조회합니다."
            breadcrumbItems={[{ label: '시스템관리' }, { label: '로그관리' }, { label: '로그인 로그' }]}
            filterStateKey="system-logs-login"
            // 조회 실패 시 총 건수는 0 이 아니라 '알 수 없음'이다.
            totalCount={error || data === undefined ? undefined : totalCount}
            filter={
                <KeywordFilter
                    label="로그인 ID · 접속 IP"
                    placeholder="로그인 ID, 접속 IP 검색"
                    value={searchKeyword}
                    onSearch={(keyword: string) => { setSearchKeyword(keyword); setPage(1); }}
                    // [2026-09-26 DIP C6] 초기화는 기간도 지운다 — 종전에는 검색어만 비우고 기간이 남아, 비운 줄 안 조건이 계속 걸렸다.
                    onReset={() => { setSearchKeyword(''); setPeriod(EMPTY_PERIOD); setPage(1); }}
                >
                    <PeriodFilter
                        label="조회 기간(접속일시)"
                        value={period}
                        onChange={(next) => { setPeriod(next); setPage(1); }}
                    />
                </KeywordFilter>
            }
            toolbarActions={
                <>
                    {/* 현재 페이지 CSV(기존 자산) — 전체 결과 xlsx 와 라벨로 범위를 구분한다.
                        첫 조회 중·실패·이전 쪽 자리표시 데이터일 때는 잠근다 — 실패가 0행 파일로, 이전 쪽 행이 지금 쪽으로 나간다.
                        확인된 0건은 잠그지 않는다. */}
                    <DataExportExcel
            scope="page"
                        data={logs}
                        headers={EXPORT_HEADERS}
                        filename="로그인로그"
                        disabled={isPlaceholderData || data === undefined || isError}
                        className="flex h-[var(--control-h-sm)] items-center gap-2 rounded-md border border-border px-3 text-xs font-bold text-muted-foreground transition-colors hover:text-primary disabled:opacity-40"
                    />
                    {/* 전체 결과 xlsx — 로그 5종 공통 서버 스트리밍 export. */}
                    {canExport ? (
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
                    ) : null}
                </>
            }
        >
            <StandardDataTable
                accessibleLabel="로그인 로그 목록"
                columns={columns}
                data={logs}
                loading={isListPending}
                refreshing={isPlaceholderData && isFetching}
                error={error}
                onRetry={() => refetch()}
                emptyMessage={emptyResultMessage(searchKeyword, '조회된 로그인 로그가 없습니다.', hasAppliedPeriod(period))}
                keyField="lgnSn"
                serverSort={{
                    ...sort,
                    onSortChange: (next) => { setSort(next); setPage(1); },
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
                title="로그인 로그 내보내기"
                totalCount={totalCount}
                onConfirm={confirmFullExport}
            />
        </WorkListPage>
    );
};

export default SystemLogsLoginClient;
