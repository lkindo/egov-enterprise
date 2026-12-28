'use client';

import { useMemo, useRef, useState, use } from 'react';
import { useQuery } from '@tanstack/react-query';
import { systemLogAdminService } from '@/services/foundation/system/SystemLogAdminService';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { EmptyRecoveryBar, type EmptyRecoveryAction } from '@/app/components/patterns/empty-recovery-bar';
import { PeriodFilter, EMPTY_PERIOD, periodToParams, hasAppliedPeriod, type PeriodValue } from '@/app/components/patterns/period-filter';
import { useRememberedListConditions } from '@/lib/hooks/use-remembered-list-conditions';
import { exportCapExceededMessage, isOverExportCap, requestFullExport } from '@/app/components/patterns/full-result-export';
import { LogExportReasonDialog } from '@/app/components/patterns/log-export-reason-dialog';
import { useToast } from '@/app/components/ui/toast';
import {
  exportLoginLogsOperation,
  exportSystemLogsOperation,
  exportUserLogsOperation,
  exportWebLogsOperation,
} from '@/types/generated-operations';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { StandardDataTable, Column } from '@/app/components/ui/standard-data-table';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { Terminal, Lock, Globe, UserCheck, RefreshCcw, FileDown } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import type {
  LoginLog,
  PageResponse,
  SysLog,
  UserLog,
  WebLog,
} from '@/types/foundation/system';
import { usePageParam, useTabParam } from './use-log-url-state';
import Link from 'next/link';
import { useAuth } from '@/contexts/AuthContext';
import { canOpenPage } from '@/lib/auth/page-access';
import { canPermission } from '@/lib/auth/permissions';
import { keepPreviousPageData } from '@/lib/query/list-query-defaults';
import { loginMethodLabel } from '@/lib/login-method-label';
import { toDisplayYmd, toSeoulDisplayDateTime } from '@/lib/format-date';
import { SEGMENT_LIST_CLASS, segmentItemClass, Tab, TabList, TabPanel } from '@/app/components/ui/standard-tabs';

const logCategories = [
  { id: 'SYS', label: '시스템로그', scope: '서비스명 또는 요청 ID', icon: <Terminal size={20} />, description: '서비스 및 메소드 수행 이력' },
  { id: 'LGN', label: '로그인로그', scope: '로그인 ID 또는 접속 IP', icon: <Lock size={20} />, description: '사용자 접속 및 인증 기록' },
  { id: 'USR', label: '사용자 활동', scope: '요청자명', icon: <UserCheck size={20} />, description: '데이터 변경 및 권한 추적' },
  { id: 'WEB', label: '웹 로그', scope: 'URL 또는 IP', icon: <Globe size={20} />, description: 'HTTP 요청 및 처리 분석' },
] as const;

type LogCategoryId = (typeof logCategories)[number]['id'];

type IntegratedLogRow =
  Partial<Pick<SysLog, 'sysLogSn' | 'dmndId' | 'srvcNm' | 'methodNm' | 'dmndUserId' | 'rqesterIp' | 'ocrnYmd'>>
  & Partial<Pick<LoginLog, 'lgnSn' | 'loginId' | 'loginIp' | 'loginMthd' | 'creatDt'>>
  & Partial<Pick<UserLog, 'ocrnYmd' | 'dmndUserId' | 'userNm' | 'srvcNm' | 'mthdNm'>>
  & Partial<Pick<WebLog, 'webLogSn' | 'url' | 'dmndUserId' | 'dmndUserIpAddr' | 'occrYmd'>>
  & { prcsTm?: SysLog['prcsTm'] | WebLog['prcsTm'] };

const CATEGORY_IDS = logCategories.map((c) => c.id);

/** 기본 SYS는 query에서 생략하고, root dashboard의 비기본 category만 page 변경 때 보존한다. */
const PAGE_PRESERVED_PARAMS = [{
  name: 'cat',
  allowedValues: CATEGORY_IDS.filter((id) => id !== 'SYS'),
}] as const;
/** 카테고리 전환 시 페이지 번호를 URL 에서 함께 제거한다(3페이지에서 탭 전환 시 빈 화면 방지) */
const TAB_RESET_PARAMS = ['page'] as const;

/** 페이지당 건수 기본값(A1 필수 — 사용자가 바꿀 수 있다). URL 에는 싣지 않는다. */
const DEFAULT_PAGE_SIZE = 10;
const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

/**
 * 서버 컴포넌트가 넘겨주는 첫 페이지 프리페치 결과.
 * 실패를 빈 목록으로 바꾸면 화면이 "데이터 0건"이라고 거짓말하므로,
 * 성공/실패를 구분해 전달하고 실패 시에는 initialData 를 주지 않아 클라이언트가 다시 조회하고
 * 실제 오류를 표면화하도록 한다.
 */
export type InitialSystemLogs =
  | { ok: true; data: PageResponse<SysLog> }
  | { ok: false; message: string };

function getOccurredAt(row: IntegratedLogRow, category: LogCategoryId): string {
  if (category === 'LGN') return toSeoulDisplayDateTime(row.creatDt);
  if (category === 'WEB') return toDisplayYmd(row.occrYmd);
  return toDisplayYmd(row.ocrnYmd);
}

function getLogIdentifier(row: IntegratedLogRow, category: LogCategoryId): string {
  if (category === 'LGN') return row.lgnSn != null ? String(row.lgnSn) : '-';
  if (category === 'WEB') return row.webLogSn != null ? String(row.webLogSn) : '-';
  if (category === 'SYS') return row.dmndId || '-';

  const parts = [row.ocrnYmd, row.dmndUserId, row.srvcNm, row.mthdNm];
  return parts.every(Boolean) ? parts.join('/') : '-';
}

export default function LogDashboardClient({
  systemLogsPromise,
}: {
  systemLogsPromise: Promise<InitialSystemLogs>;
}) {
  const initialSystemLogs = use(systemLogsPromise);
  const { user, loading: permissionPending } = useAuth();
  // 분류마다 반출 권한이 따로다(서버의 export operation 과 같은 권한). 화면 등록부가 읽도록 권한 코드를 리터럴로 적는다.
  const canExportByCategory: Record<LogCategoryId, boolean> = {
    SYS: canPermission(user, 'SYS_LOG_EXPORT'),
    LGN: canPermission(user, 'LOGIN_LOG_EXPORT'),
    USR: canPermission(user, 'USER_LOG_EXPORT'),
    WEB: canPermission(user, 'WEB_LOG_EXPORT'),
  };
  // 조회 권한도 분류마다 따로다(서버의 목록 operation 과 같은 권한).
  const canReadByCategory: Record<LogCategoryId, boolean> = {
    SYS: canPermission(user, 'SYS_LOG_READ'),
    LGN: canPermission(user, 'LOGIN_LOG_READ'),
    USR: canPermission(user, 'USER_LOG_READ'),
    WEB: canPermission(user, 'WEB_LOG_READ'),
  };
  // 활성 분류는 주소만으로 정한다 — 권한이 바뀌어도 다른 분류로 옮겨 가지 않는다.
  const [activeCategory, setActiveCategory] = useTabParam<LogCategoryId>(CATEGORY_IDS, 'SYS', {
    paramName: 'cat',
    resetParams: TAB_RESET_PARAMS,
  });
  // 탭 노출: 그 분류에서 할 수 있는 일(조회 또는 반출)이 있거나 지금 연 분류다. 연 분류는 늘 목록에 남는다.
  // 노출 판정일 뿐이고 조회·반출의 인가는 서버가 요청마다 한다.
  const visibleCategories = logCategories.filter(
    (cat) => cat.id === activeCategory || canReadByCategory[cat.id] || canExportByCategory[cat.id],
  );
  // 목록 상태(조회·표·총 건수·새로고침·반출 건수)는 이 값 하나에서 나온다. 읽을 수 없으면 조회하지 않고 권한을 안내한다.
  const readableCategory: LogCategoryId | null = canReadByCategory[activeCategory] ? activeCategory : null;
  const [page, setPage] = usePageParam('page', PAGE_PRESERVED_PARAMS);
  // [2026-09-26 DIP B5 F3] 기간 프리셋과 페이지당 건수는 이 화면에서 마지막으로 고른 값을 기억한다(이 브라우저에만).
  const { pageSize, setPageSize, period, setPeriod } = useRememberedListConditions('logs-integrated', {
    defaultPageSize: DEFAULT_PAGE_SIZE,
    pageSizeOptions: PAGE_SIZE_OPTIONS,
  });
  const [searchKeyword, setSearchKeyword] = useState('');
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [resetToken, setResetToken] = useState(0);
  const [pendingResetFilterKey, setPendingResetFilterKey] = useState<string | null>(null);
  const [syncedCategory, setSyncedCategory] = useState<LogCategoryId>(activeCategory);
  const [pendingNavigationCategory, setPendingNavigationCategory] = useState<LogCategoryId | null>(null);
  if (activeCategory !== syncedCategory) {
    setSyncedCategory(activeCategory);
    setPendingNavigationCategory(null);
  }
  const makeFilterKey = (nextCategory: LogCategoryId, nextKeyword: string, nextPeriod: PeriodValue, nextSize: number) =>
    JSON.stringify([
      nextCategory,
      nextKeyword,
      nextPeriod.from && nextPeriod.to ? nextPeriod.from : '',
      nextPeriod.from && nextPeriod.to ? nextPeriod.to : '',
      nextSize,
    ]);
  const filterKey = makeFilterKey(activeCategory, searchKeyword, period, pageSize);
  if (page === 1 && pendingResetFilterKey !== null) {
    setPendingResetFilterKey(null);
  }
  const resetToPageOne = (nextFilterKey: string) => {
    setPendingNavigationCategory(null);
    if (page > 1) setPendingResetFilterKey(nextFilterKey);
    setPage(1);
  };
  const awaitingCategorySwitch = pendingNavigationCategory !== null && pendingNavigationCategory !== activeCategory;
  const awaitingPageReset = page > 1 && pendingResetFilterKey === filterKey;
  const handleSelectCategory = (nextCategory: LogCategoryId) => {
    if (nextCategory === activeCategory) {
      if (pendingNavigationCategory !== null) {
        setPendingNavigationCategory(null);
        // setActiveCategory 가 TAB_RESET_PARAMS(['page']) 로 page=1 로 되돌리므로 2쪽 이상에서는 대기 잠금을 맞춘다.
        if (page > 1) setPendingResetFilterKey(filterKey);
        setActiveCategory(nextCategory);
      }
      return;
    }
    setPendingResetFilterKey(null);
    setPendingNavigationCategory(nextCategory);
    setActiveCategory(nextCategory);
  };
  const { toast } = useToast();
  const exportScope = JSON.stringify([user?.id, filterKey]);
  const [openExportScope, setOpenExportScope] = useState<string | null>(null);
  const exportOpen = openExportScope === exportScope && canExportByCategory[activeCategory];
  if (openExportScope !== null && !exportOpen) setOpenExportScope(null);
  const [selectedLog, setSelectedLog] = useState<{
    category: LogCategoryId;
    row: IntegratedLogRow;
  } | null>(null);

  const { data: queriedData, isPending: isListPending, isFetching, isPlaceholderData, error, refetch } = useQuery<PageResponse<IntegratedLogRow>>({
    queryKey: ['admin-logs-integrated', activeCategory, page, searchKeyword, pageSize, periodToParams(period)],
    enabled: readableCategory !== null && !awaitingPageReset && !awaitingCategorySwitch,
    queryFn: async () => {
      // 시스템/로그인 로그 서비스는 `searchWrd`, 나머지는 `searchKeyword` 를 읽는다.
      // 둘 다 실어 보내야 카테고리 전환 후에도 검색어가 유실되지 않는다.
      const apiParams = { page, size: pageSize, searchWrd: searchKeyword, searchKeyword, ...periodToParams(period) };
      switch (activeCategory) {
        case 'LGN':
          return systemLogAdminService.getLoginLogs(apiParams);
        case 'USR':
          return systemLogAdminService.getUserLogs(apiParams);
        case 'WEB':
          return systemLogAdminService.getWebLogs(apiParams);
        case 'SYS':
        default:
          return systemLogAdminService.getSystemLogs(apiParams);
      }
    },
    // 서버 렌더는 SYS 첫 쪽을 10건으로 가져온다(page.tsx). 쪽당 건수가 다르면 그 10건을 새 키에 채우지 않는다
    // — 채우면 신선한 값으로 남아 다시 조회하지 않고, 기억된 건수로 들어올 때마다 11번째 행부터 빠진다.
    initialData:
      activeCategory === 'SYS' && page === 1 && pageSize === 10 && !searchKeyword && !period.from && !period.to && initialSystemLogs.ok
        ? initialSystemLogs.data
        : undefined,
    // 쪽·검색어·기간을 바꾸는 동안은 이전 목록을 두되, 다른 분류의 행을 이 분류의 열로 그리지 않는다(상세도 이 분류로 열린다).
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === activeCategory ? keepPreviousPageData(previous) : undefined,
  });
  // 읽을 수 없는 분류에서는 관찰자가 쥔 직전 자료·서버 초기값을 표·총 건수·반출 건수에 쓰지 않는다.
  const data = readableCategory === null ? undefined : queriedData;

  const switching = awaitingPageReset || awaitingCategorySwitch;
  const totalCount = switching || error || isPlaceholderData ? undefined : data?.total;
  // 반출 전용 계정은 조회를 하지 않는다. 이때는 건수를 표시하지 않고 서버가 상한을 확인한다.
  const exportBlocked = switching || (readableCategory !== null && totalCount === undefined);
  const handleFullExport = () => {
    if (exportBlocked) return;
    if (totalCount !== undefined && isOverExportCap(totalCount)) {
      toast(exportCapExceededMessage(totalCount), 'error');
      return;
    }
    setOpenExportScope(exportScope);
  };

  // 분류마다 생성 descriptor 를 직접 넘긴다 — 생성 경계 census 가 호출마다 어떤 operation 인지 정적으로 확인한다.
  const confirmFullExport = (reason: string) => {
    const request = {
      reason,
      totalCount,
      searchKeyword,
      period,
      onTooMany: (message: string) => toast(message, 'error'),
    };
    switch (activeCategory) {
      case 'LGN':
        requestFullExport({ operation: exportLoginLogsOperation, ...request });
        return;
      case 'USR':
        requestFullExport({ operation: exportUserLogsOperation, ...request });
        return;
      case 'WEB':
        requestFullExport({ operation: exportWebLogsOperation, ...request });
        return;
      case 'SYS':
      default:
        requestFullExport({ operation: exportSystemLogsOperation, ...request });
    }
  };

  const logs = useMemo(() => (data?.list ?? []).map(row => {
    const id = activeCategory === 'USR'
      ? [row.ocrnYmd, row.dmndUserId, row.srvcNm, row.mthdNm]
      : activeCategory === 'LGN' ? row.lgnSn : activeCategory === 'WEB' ? row.webLogSn : row.sysLogSn;
    return { ...row, rowKey: JSON.stringify([activeCategory, id]) };
  }), [activeCategory, data?.list]);
  const totalPages = Number(data?.totalPage || 1);
  const category = logCategories.find((c) => c.id === activeCategory);
  const activeLabel = category?.label ?? '';
  const hasPeriod = hasAppliedPeriod(period);
  const hasActiveFilter = Boolean(searchKeyword || hasPeriod);
  const handleResetAll = () => {
    setSearchKeyword('');
    setPeriod(EMPTY_PERIOD);
    setResetToken((token) => token + 1);
    resetToPageOne(makeFilterKey(activeCategory, '', EMPTY_PERIOD, pageSize));
  };
  const activeFilters: ActiveFilterChip[] = [
    ...(searchKeyword ? [{
      id: 'keyword',
      label: `검색어: ${searchKeyword}`,
      onClear: () => {
        setSearchKeyword('');
        setResetToken((token) => token + 1);
        resetToPageOne(makeFilterKey(activeCategory, '', period, pageSize));
      },
    }] : []),
    ...(hasPeriod ? [{
      id: 'period',
      label: `기간: ${period.from} ~ ${period.to}`,
      onClear: () => {
        setPeriod(EMPTY_PERIOD);
        resetToPageOne(makeFilterKey(activeCategory, searchKeyword, EMPTY_PERIOD, pageSize));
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
            resetToPageOne(makeFilterKey(activeCategory, '', period, pageSize));
          },
        },
        {
          id: 'clear-period',
          label: '기간 필터 해제',
          onClick: () => {
            setPeriod(EMPTY_PERIOD);
            resetToPageOne(makeFilterKey(activeCategory, searchKeyword, EMPTY_PERIOD, pageSize));
          },
        },
      ]
    : [];

  const columns = useMemo(() => {
    const commonCols: Column<IntegratedLogRow>[] = [
      {
        /*
          [2026-08-29] 분류마다 값의 정밀도가 다르다 — 로그인 로그만 creatDt(일시)이고
          시스템·사용자·웹·개인정보 로그는 yyyyMMdd(날짜)다. 하나의 '발생 시각' 으로
          부르면 없는 정밀도를 약속한다.
        */
        header: activeCategory === 'LGN' ? '발생 일시' : '발생일자',
        accessor: (item: IntegratedLogRow) => (
          <span className="text-[length:var(--font-size-body)] tabular-nums text-muted-foreground">{getOccurredAt(item, activeCategory)}</span>
        ),
        className: 'w-48'
      }
    ];

    if (activeCategory === 'LGN') {
      return [
        ...commonCols,
        {
          header: '요청자',
          accessor: (item: IntegratedLogRow) => (
            <span className="text-[length:var(--font-size-body)] font-medium text-foreground">{item.loginId || '-'}</span>
          ),
          className: ''
        },
        {
          header: '접속 IP',
          accessor: (item: IntegratedLogRow) => (
            <span className="font-mono text-[length:var(--font-size-body)] tabular-nums text-muted-foreground">{item.loginIp || '-'}</span>
          ),
          className: ''
        },
        {
          header: '접속 방법',
          accessor: (item: IntegratedLogRow) => (
            <span className="inline-flex w-fit items-center rounded border border-border bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
              {item.loginMthd ? loginMethodLabel(item.loginMthd) : '-'}
            </span>
          ),
          className: ''
        }
      ];
    }

    const activityColumns: Column<IntegratedLogRow>[] = [
      ...commonCols,
      {
        header: '요청자',
        className: 'w-32',
        accessor: (item: IntegratedLogRow) => (
          <span className="text-[length:var(--font-size-body)] font-medium text-foreground">
            {activeCategory === 'USR' ? item.userNm || item.dmndUserId || '-' : item.dmndUserId || '-'}
          </span>
        )
      },
      {
        header: '수행 내역',
        accessor: (item: IntegratedLogRow) => (
          <div className="min-w-0 max-w-md">
            <p className="truncate text-[length:var(--font-size-body)] font-medium leading-tight text-foreground">
              {activeCategory === 'WEB' ? item.url || '-' : item.srvcNm || '-'}
            </p>
            {activeCategory !== 'WEB' && (
              <p className="truncate font-mono text-xs leading-tight text-muted-foreground">
                {activeCategory === 'SYS' ? item.methodNm || '-' : item.mthdNm || '-'}
              </p>
            )}
          </div>
        ),
        className: ''
      },
      ...(activeCategory !== 'USR' ? [{
        header: '접속 정보',
        accessor: (item: IntegratedLogRow) => (
          <span className="font-mono text-[length:var(--font-size-body)] tabular-nums text-muted-foreground">
            {activeCategory === 'WEB' ? item.dmndUserIpAddr || '-' : item.rqesterIp || '-'}
          </span>
        ),
        className: ''
      }] : [])
    ];

    if (activeCategory === 'WEB') {
      activityColumns.splice(3, 0, {
        header: '처리 시간',
        accessor: (item: IntegratedLogRow) => (
          <div className="flex items-center justify-end gap-1 text-[length:var(--font-size-body)] tabular-nums text-muted-foreground">
            <span>{item.prcsTm ?? '-'}</span>
            {item.prcsTm != null ? <span>ms</span> : null}
          </div>
        ),
        className: 'w-24 text-right',
      });
    }

    return activityColumns;
  }, [activeCategory]);

  return (
    <WorkListPage
      title="로그 통합 조회"
      description="보안·접속·행동·웹 요청 로그를 한 화면에서 조회합니다."
      breadcrumbItems={[{ label: '시스템관리' }, { label: '로그관리' }]}
      filterStateKey="system-logs-dashboard"
      activeFilters={activeFilters}
      totalCount={totalCount}
      navigation={
        <TabList
          aria-label="로그 카테고리"
          id="log-categories"
          className={SEGMENT_LIST_CLASS}
        >
          {visibleCategories.map((cat) => (
            <Tab
              key={cat.id}
              id={`log-tab-${cat.id}`}
              selected={activeCategory === cat.id}
              aria-controls="log-tabpanel"
              onClick={() => handleSelectCategory(cat.id)}
              className={segmentItemClass(activeCategory === cat.id)}
            >
              {cat.label}
            </Tab>
          ))}
        </TabList>
      }
      actions={
        <>
          {/* refetch() 는 enabled 를 보지 않고 요청한다 — 읽을 수 없는 분류에서는 새로고침 단추를 두지 않는다. */}
          {readableCategory !== null && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => refetch()}
              disabled={isFetching || awaitingPageReset || awaitingCategorySwitch}
              className="gap-2"
            >
              <RefreshCcw size={16} className={cn(isFetching && 'animate-spin')} aria-hidden="true" /> 새로고침
            </Button>
          )}
          {/* 반출은 주소 이동이라, 지금 분류의 반출 권한이 없으면 사유까지 적은 뒤 서버의 거부 응답 화면으로 떠난다 — 그 단추를 내지 않는다. */}
          {canExportByCategory[activeCategory] && (
            <Button
              variant="outline"
              size="sm"
              onClick={handleFullExport}
              disabled={exportBlocked}
              className="gap-2"
            >
              <FileDown size={16} aria-hidden="true" /> 전체 결과 엑셀 다운로드
            </Button>
          )}
          {/* 민감 작업 감사 원장·후속 작업 상태는 권한이 따로 있어 들어갈 수 있을 때만 보인다. */}
          {canOpenPage(user, '/admin/system/logs/audit') && (
            <Button asChild variant="outline" size="sm">
              <Link href="/admin/system/logs/audit">민감 작업 감사 원장</Link>
            </Button>
          )}
          {canOpenPage(user, '/admin/system/durable-jobs') && (
            <Button asChild variant="outline" size="sm">
              <Link href="/admin/system/durable-jobs">후속 작업 상태</Link>
            </Button>
          )}
        </>
      }
      filter={
        <KeywordFilter
          label={`${activeLabel} 검색어`}
          searchHint={category?.scope}
          value={searchKeyword}
          resetToken={resetToken}
          inputRef={searchInputRef}
          clearable
          resetOnEscape
          showDraftNotice
          onSearch={(keyword) => { setSearchKeyword(keyword); resetToPageOne(makeFilterKey(activeCategory, keyword, period, pageSize)); }}
          onReset={() => { setSearchKeyword(''); setPeriod(EMPTY_PERIOD); setResetToken((token) => token + 1); resetToPageOne(makeFilterKey(activeCategory, '', EMPTY_PERIOD, pageSize)); }}
        >
          <PeriodFilter
            label={activeCategory === 'LGN' ? '조회 기간(로그인 일자)' : '조회 기간(발생일자)'}
            value={period}
            onChange={(next) => { setPeriod(next); resetToPageOne(makeFilterKey(activeCategory, searchKeyword, next, pageSize)); }}
          />
        </KeywordFilter>
      }
    >
      <TabPanel id="log-tabpanel" aria-labelledby={`log-tab-${activeCategory}`}>
        {/*
          조회 실패를 "데이터 없음"으로 위장하지 않는다 — error/onRetry 를 전달해
          실패는 오류 상태 + 다시 시도 버튼으로 노출한다.
        */}
        {readableCategory !== null ? (
          <>
            <StandardDataTable<IntegratedLogRow & { rowKey: string }>
              keyField="rowKey"
              accessibleLabel={`${activeLabel} 목록`}
              columns={columns}
              data={logs}
              loading={isListPending || awaitingPageReset || awaitingCategorySwitch}
              refreshing={(isPlaceholderData && isFetching) || awaitingPageReset || awaitingCategorySwitch}
              error={error}
              onRetry={() => refetch()}
              onRowClick={({ rowKey: _rowKey, ...row }) => setSelectedLog({ category: activeCategory, row })}
              rowActionLabel={(item) => `${activeLabel} ${getLogIdentifier(item, activeCategory)} 상세 열기`}
              rowActionText="상세 열기"
              // 분류 이름 끝의 받침이 섞여 있어(사용자 활동·웹 로그) 조사를 이름에 붙이지 않는다.
              emptyMessage={emptyResultMessage(searchKeyword, `조회된 ${activeLabel} 기록이 없습니다.`, hasPeriod)}
              pagination={{
                currentPage: page,
                totalPages: Math.max(totalPages, 1),
                onPageChange: (nextPage) => {
                  setPendingResetFilterKey(null);
                  setPendingNavigationCategory(null);
                  setPage(nextPage);
                },
                pageSize,
                onPageSizeChange: (size) => {
                  setPageSize(size);
                  resetToPageOne(makeFilterKey(activeCategory, searchKeyword, period, size));
                },
              }}
            />
            {readableCategory !== null && !isListPending && !error && !awaitingPageReset && !awaitingCategorySwitch && data !== undefined && logs.length === 0 && totalCount === 0 && hasActiveFilter && (
              <EmptyRecoveryBar
                actions={recoveryActions}
                onResetAll={handleResetAll}
                focusTargetRef={searchInputRef}
                className="mt-3"
              />
            )}
          </>
        ) : permissionPending ? (
          // 사용자를 확인하는 동안에는 권한을 아직 모른다 — 권한이 없다고 말하지 않는다.
          <div aria-busy="true" />
        ) : (
          <p role="status" className="text-[length:var(--font-size-body)] text-muted-foreground">
            {activeLabel} 조회 권한이 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.
          </p>
        )}
      </TabPanel>

      {/* 로그 상세 인스펙터 */}
      <StandardModal
        isOpen={!!selectedLog}
        onClose={() => setSelectedLog(null)}
        title="로그 상세 정보"
        maxWidth="2xl"
        footer={
          <Button type="button" variant="outline" onClick={() => setSelectedLog(null)}>
            닫기
          </Button>
        }
      >
        <div className="space-y-4 text-left">
          <div className="rounded-md border border-border bg-muted/50 px-3 py-2">
            <p className="text-xs text-muted-foreground">식별자</p>
            <p className="mt-0.5 font-mono text-[length:var(--font-size-body)] text-foreground">
              {selectedLog ? getLogIdentifier(selectedLog.row, selectedLog.category) : '-'}
            </p>
          </div>

          <div className="space-y-2">
            <h4 className="text-[length:var(--font-size-body)] font-semibold text-foreground">원본 데이터</h4>
            <div className="max-h-[360px] overflow-auto rounded-md border border-border bg-muted p-3">
              <pre className="whitespace-pre-wrap font-mono text-xs leading-relaxed text-foreground">{JSON.stringify(selectedLog?.row, null, 2)}</pre>
            </div>
          </div>
        </div>
      </StandardModal>

      <LogExportReasonDialog
        key={exportScope}
        isOpen={exportOpen}
        blocked={exportBlocked}
        onClose={() => setOpenExportScope(null)}
        title={`${activeLabel} 내보내기`}
        totalCount={totalCount}
        onConfirm={confirmFullExport}
      />
    </WorkListPage>
  );
}
