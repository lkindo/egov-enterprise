'use client';

import { useState, useMemo, useTransition, type ComponentProps } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { RefreshCcw, Download } from 'lucide-react';
import { auditAdminService } from '@/services/foundation/system/AuditAdminService';
import { systemLogAdminService } from '@/services/foundation/system/SystemLogAdminService';
import { monitoringKeys, monitoringQueryOptions } from '@/queries/monitoring-query-options';
import { attachmentIntegrityService } from '@/services/foundation/system/AttachmentIntegrityService';
import type { SysLog, LoginLog } from '@/types/foundation/system';
import type { AuditLog } from '@/services/foundation/system/AuditAdminService';
import { WorkListPage } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { PeriodFilter, EMPTY_PERIOD, hasAppliedPeriod, periodToParams, type PeriodValue } from '@/app/components/patterns/period-filter';
import { StandardDataTable } from '@/app/components/ui/standard-data-table';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { NavButton } from './components/MonitoringPanels';
import { LOGIN_LOG_EXPORT_HEADERS } from './log-export-headers';
import { pickAllowedParams } from '@/lib/navigation/allowlist-params';
import { parsePositivePage } from '@/lib/navigation/url-state-values';
import { MONITORING_TABS, parseMonitoringTab, type MonitoringTab } from './monitoring-tabs';
import { TabList, TabPanel } from '@/app/components/ui/standard-tabs';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { MonitoringObservabilityPanel } from './components/MonitoringObservabilityPanel';
import { MonitoringReportModal, MonitoringSelectedItemDetail } from './components/MonitoringReportModal';
import {
  MONITORING_NAV_ITEMS,
  SYS_LOG_EXPORT_HEADERS,
  TAB_DESCRIPTION,
  buildAuditColumns,
  buildLoginLogColumns,
  buildSystemLogColumns,
  type BaseListTabConfig,
  type ListTabConfig,
} from './components/monitoring-list-columns';

function renderLogTable<T extends object>(
  config: BaseListTabConfig<T>,
  opts: {
    isPending: boolean;
    searchKeyword: string;
    period: PeriodValue;
    onSelectRow: (id: string | number) => void;
    pagination: ComponentProps<typeof StandardDataTable<T>>['pagination'];
  },
) {
  return (
    <StandardDataTable
      accessibleLabel={`${config.label} 목록`}
      columns={config.columns}
      data={config.data}
      loading={config.loading || opts.isPending}
      error={config.error}
      onRetry={config.refetch}
      onRowClick={(item) => opts.onSelectRow(config.rowId(item))}
      rowActionLabel={(item) => `${config.label} ${String(config.rowId(item))} 상세 열기`}
      rowActionText="상세 열기"
      keyField={config.keyField}
      emptyMessage={config.searchable
        ? emptyResultMessage(opts.searchKeyword, config.emptyMessage, hasAppliedPeriod(opts.period))
        : config.emptyMessage}
      pagination={opts.pagination}
    />
  );
}

/** 이 라우트가 URL 에 싣는 쿼리 키 전수 (`tab`·`page`). */
const HUB_PARAM_KEYS = ['tab', 'page'] as const;

/** 목록 탭(서버 데이터 조회 + 페이저를 쓰는 탭) 여부 */
const LIST_TABS: readonly string[] = ['SECURITY', 'SYSTEM', 'LOGIN'];

/** 페이지당 건수 기본값. 사용자가 바꾸면 화면 상태가 이긴다(A1 필수 — 페이지당 건수 선택). */
const DEFAULT_PAGE_SIZE = 50;

export default function MonitoringHubClient({ defaultTab = 'SECURITY' }: { defaultTab?: MonitoringTab }) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const { user, loading: permissionPending } = useAuth();
  const fallbackTab = MONITORING_TABS.includes(defaultTab) ? defaultTab : 'SECURITY';
  // 탭은 그 탭이 부르는 조회의 서버 권한이 있을 때만 그린다 — 감사 보기·시스템 로그는 /logs/system(SYS_LOG_READ), 로그인 시도 이력은
  // /logs/login(LOGIN_LOG_READ), 가동 상태의 지표는 /actuator/metrics(OPS_READ). 노출 판정일 뿐이고 인가는 서버가 조회마다 한다.
  const readableTabs: Record<MonitoringTab, boolean> = {
    SECURITY: canPermission(user, 'SYS_LOG_READ'),
    SYSTEM: canPermission(user, 'SYS_LOG_READ'),
    LOGIN: canPermission(user, 'LOGIN_LOG_READ'),
    OBSERVABILITY: canPermission(user, 'OPS_READ'),
  };
  const navItems = MONITORING_NAV_ITEMS.filter((item) => readableTabs[item.tab]);
  const requestedTab = parseMonitoringTab(searchParams.get('tab')) ?? fallbackTab;
  // 숨긴 탭을 주소로 요청하면 기본 탭을, 그것도 숨겼으면 보이는 첫 탭을 연다. 보이는 탭이 없으면 요청한 탭을 두되 조회하지 않는다.
  // 첫 탭은 모듈 상수(MONITORING_TABS, 탭 목록과 같은 순서)를 색인으로 읽는다 — 렌더 중 호출 결과를 그대로 쓰면 React Compiler 가
  // 바뀔 수 있는 값으로 보고 아래 useMemo 를 건너뛴다.
  const activeTab: MonitoringTab = readableTabs[requestedTab] ? requestedTab
    : readableTabs[fallbackTab] ? fallbackTab
      : MONITORING_TABS[MONITORING_TABS.findIndex((tab) => readableTabs[tab])] ?? requestedTab;
  const tabReadable = readableTabs[activeTab];
  const page = parsePositivePage(searchParams.get('page'));

  const [isPending, startTransition] = useTransition();
  const [searchKeyword, setSearchKeyword] = useState('');
  const [period, setPeriod] = useState<PeriodValue>(EMPTY_PERIOD);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [selectedItemId, setSelectedItemId] = useState<string | number | null>(null);
  const [isReportModalOpen, setIsReportModalOpen] = useState(false);

  const updateQuery = (updates: Record<string, string | null>) => {
    const params = pickAllowedParams(searchParams, HUB_PARAM_KEYS);
    if (activeTab === fallbackTab) params.delete('tab');
    else params.set('tab', activeTab.toLowerCase());
    if (page <= 1) params.delete('page');
    else params.set('page', String(page));
    Object.entries(updates).forEach(([key, value]) => {
      if (value === null) params.delete(key);
      else params.set(key, value);
    });
    const queryString = params.toString();
    startTransition(() => {
      router.replace(queryString ? `${pathname}?${queryString}` : pathname, { scroll: false });
    });
  };

  const setActiveTab = (tab: string) => {
    setSelectedItemId(null);
    setSearchKeyword('');
    setPeriod(EMPTY_PERIOD);
    updateQuery({ tab: tab.toUpperCase() === fallbackTab ? null : tab.toLowerCase(), page: null });
  };

  const setPage = (nextPage: number) => {
    updateQuery({ page: nextPage <= 1 ? null : String(nextPage) });
  };

  const handleSearchKeywordChange = (value: string) => {
    setSearchKeyword(value);
    if (page !== 1) setPage(1);
  };

  const { data: auditData, isLoading: isAuditLoading, error: auditError, refetch: refetchAudit } = useQuery({
    queryKey: [...monitoringKeys.auditLogsRoot, searchKeyword, page, pageSize, periodToParams(period)],
    queryFn: () => auditAdminService.getAuditLogs({
      page,
      size: pageSize,
      searchKeyword,
      ...periodToParams(period),
    }),
    enabled: tabReadable && activeTab === 'SECURITY',
  });
  const auditLogs = useMemo(() => auditData?.list || [], [auditData]);

  const { data: systemLogData, isLoading: isSystemLoading, error: systemLogError, refetch: refetchSystemLogs } = useQuery({
    queryKey: [...monitoringKeys.systemLogsRoot, searchKeyword, page, pageSize, periodToParams(period)],
    queryFn: () => systemLogAdminService.getSystemLogs({
      page,
      size: pageSize,
      searchWrd: searchKeyword,
      ...periodToParams(period),
    }),
    enabled: tabReadable && activeTab === 'SYSTEM',
  });
  const systemLogs = useMemo(() => systemLogData?.list || [], [systemLogData]);

  const { data: loginLogData, isLoading: isLoginLoading, error: loginLogError, refetch: refetchLoginLogs } = useQuery({
    queryKey: [...monitoringKeys.loginLogsRoot, searchKeyword, page, pageSize, periodToParams(period)],
    queryFn: () => systemLogAdminService.getLoginLogs({
      page,
      size: pageSize,
      searchWrd: searchKeyword,
      ...periodToParams(period),
    }),
    enabled: tabReadable && activeTab === 'LOGIN',
  });
  const loginLogs = useMemo(() => loginLogData?.list || [], [loginLogData]);

  const { data: healthData, error: healthError, isLoading: isHealthLoading, refetch: refetchHealth, dataUpdatedAt: healthUpdatedAt } = useQuery({
    ...monitoringQueryOptions.health(),
    enabled: tabReadable && activeTab === 'OBSERVABILITY',
  });

  const isActuatorUnavailable = activeTab === 'OBSERVABILITY' && !isHealthLoading && (Boolean(healthError) || !healthData);
  const healthStatus = typeof healthData?.status === 'string' && healthData.status ? healthData.status : null;
  const isHealthKnown = !isHealthLoading && !healthError && healthStatus !== null;

  const { data: cpuUsage = null } = useQuery({
    ...monitoringQueryOptions.cpu(),
    enabled: tabReadable && activeTab === 'OBSERVABILITY',
  });

  const { data: memUsage = null } = useQuery({
    ...monitoringQueryOptions.memory(),
    enabled: tabReadable && activeTab === 'OBSERVABILITY',
  });

  /** 첨부 정합성 점검 — 전량을 훑으므로 누를 때만 실행한다. */
  const {
    data: integrityReport,
    error: integrityError,
    isFetching: isIntegrityRunning,
    refetch: runIntegrityScan,
  } = useQuery({
    queryKey: monitoringKeys.attachmentIntegrity,
    queryFn: () => attachmentIntegrityService.scan(),
    enabled: false,
    retry: false,
    // 실패는 관측 패널이 인라인으로 알린다 — 첫 점검의 5xx 가 감시 허브 전체를 오류 경계로 바꾸지 않게 한다.
    throwOnError: false,
    gcTime: 0,
  });

  const selectedItem = useMemo(() => {
    if (!selectedItemId) return null;
    const idStr = String(selectedItemId);
    if (activeTab === 'SECURITY') return auditLogs.find(l => String(l.sysLogSn) === idStr);
    if (activeTab === 'SYSTEM') return systemLogs.find(l => String(l.sysLogSn) === idStr);
    if (activeTab === 'LOGIN') return loginLogs.find(l => String(l.lgnSn) === idStr);
    return null;
  }, [selectedItemId, activeTab, auditLogs, systemLogs, loginLogs]);

  const listConfig: ListTabConfig | null = tabReadable && LIST_TABS.includes(activeTab)
    ? ((): ListTabConfig => {
        switch (activeTab) {
          case 'SYSTEM':
            return {
              kind: 'SYSTEM',
              columns: buildSystemLogColumns(selectedItemId),
              data: systemLogs,
              loading: isSystemLoading,
              error: systemLogError,
              refetch: () => { void refetchSystemLogs(); },
              keyField: 'sysLogSn',
              rowId: (item: SysLog) => item.sysLogSn ?? 0,
              totalPage: systemLogData?.totalPage || 1,
              totalCount: systemLogData?.total,
              searchable: true,
              emptyMessage: '기록된 시스템 로그가 없습니다.',
              exportName: '시스템로그',
              exportHeaders: SYS_LOG_EXPORT_HEADERS,
              label: '시스템 로그',
            };
          case 'LOGIN':
            return {
              kind: 'LOGIN',
              columns: buildLoginLogColumns(selectedItemId),
              data: loginLogs,
              loading: isLoginLoading,
              error: loginLogError,
              refetch: () => { void refetchLoginLogs(); },
              keyField: 'lgnSn',
              rowId: (item: LoginLog) => item.lgnSn ?? 0,
              totalPage: loginLogData?.totalPage || 1,
              totalCount: loginLogData?.total,
              searchable: true,
              emptyMessage: '기록된 로그인 시도 이력이 없습니다.',
              exportName: '로그인시도이력',
              exportHeaders: LOGIN_LOG_EXPORT_HEADERS,
              label: '로그인 시도 이력',
            };
          case 'SECURITY':
          default:
            return {
              kind: 'SECURITY',
              columns: buildAuditColumns(selectedItemId),
              data: auditLogs,
              loading: isAuditLoading,
              error: auditError,
              refetch: () => { void refetchAudit(); },
              keyField: 'sysLogSn',
              rowId: (item: AuditLog) => item.sysLogSn ?? 0,
              totalPage: auditData?.totalPage || 1,
              totalCount: auditData?.total,
              searchable: true,
              emptyMessage: '기록된 감사 로그가 없습니다.',
              exportName: '시스템로그-감사보기',
              exportHeaders: SYS_LOG_EXPORT_HEADERS,
              label: '시스템 로그(감사 보기)',
            };
        }
      })()
    : null;

  const handleRefreshActiveTab = () => {
    if (listConfig) {
      listConfig.refetch();
      return;
    }
    if (activeTab === 'OBSERVABILITY') {
      void queryClient.invalidateQueries({ queryKey: monitoringKeys.health() });
      void queryClient.invalidateQueries({ queryKey: monitoringKeys.cpu() });
      void queryClient.invalidateQueries({ queryKey: monitoringKeys.memory() });
    }
  };

  const listTabLabels = MONITORING_NAV_ITEMS
    .filter((item) => LIST_TABS.includes(item.tab))
    .map((item) => item.label)
    .join('·');

  const tablePagination = listConfig ? {
    currentPage: page,
    totalPages: listConfig.totalPage,
    pageSize,
    onPageSizeChange: (size: number) => { setPageSize(size); setPage(1); },
    onPageChange: setPage,
  } : undefined;

  return (
    <>
      <WorkListPage
        title={MONITORING_NAV_ITEMS.find((item) => item.tab === activeTab)?.label ?? '시스템 모니터링'}
        description={TAB_DESCRIPTION[activeTab]}
        breadcrumbItems={[{ label: '시스템관리' }, { label: MONITORING_NAV_ITEMS.find((item) => item.tab === activeTab)?.label ?? '시스템 모니터링' }]}
        filterStateKey="system-monitoring"
        totalCount={listConfig && !listConfig.error ? listConfig.totalCount : undefined}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {/* 보이는 탭이 없으면 탭 목록을 그리지 않는다 — 자식 없는 tablist 를 만들지 않는다. */}
            {navItems.length > 0 && (
              <TabList
                aria-label="모니터링 허브 영역 선택"
                className="flex flex-wrap rounded-md border border-border p-0.5"
              >
                {navItems.map((item) => (
                  <NavButton
                    key={item.tab}
                    tab={item.tab}
                    icon={item.icon}
                    label={item.label}
                    active={activeTab === item.tab}
                    onClick={() => setActiveTab(item.tab)}
                  />
                ))}
              </TabList>
            )}
            <Button variant="outline" size="sm" onClick={() => setIsReportModalOpen(true)}>
              <Download size={16} aria-hidden="true" /> 리포트 스냅샷
            </Button>
          </div>
        }
        filter={
          listConfig?.searchable ? (
            <KeywordFilter
              label={activeTab === 'LOGIN' ? '로그인 ID · 접속 IP' : '서비스명 · 요청ID'}
              placeholder={activeTab === 'LOGIN' ? '로그인 ID, 접속 IP 검색' : '서비스명, 요청ID 검색'}
              value={searchKeyword}
              onSearch={handleSearchKeywordChange}
              onReset={() => { handleSearchKeywordChange(''); setPeriod(EMPTY_PERIOD); setPage(1); }}
            >
              <PeriodFilter
                label="조회 기간(발생일자)"
                value={period}
                onChange={(next) => { setPeriod(next); setPage(1); }}
              />
            </KeywordFilter>
          ) : undefined
        }
        toolbarActions={
          <Button
            variant="outline"
            size="sm"
            aria-label="현재 탭 새로고침"
            onClick={handleRefreshActiveTab}
          >
            <RefreshCcw size={16} aria-hidden="true" />
          </Button>
        }
      >
        {navItems.length > 0 ? (
          <TabPanel
            id="monitoring-panel"
            aria-labelledby={`monitoring-tab-${activeTab}`}
            className="space-y-4"
          >
            {activeTab === 'OBSERVABILITY' ? (
              <MonitoringObservabilityPanel
                isActuatorUnavailable={isActuatorUnavailable}
                isHealthKnown={isHealthKnown}
                healthStatus={healthStatus}
                healthUpdatedAt={healthUpdatedAt}
                healthData={healthData}
                cpuUsage={cpuUsage}
                memUsage={memUsage}
                integrityReport={integrityReport}
                integrityError={integrityError}
                isIntegrityRunning={isIntegrityRunning}
                onRetryHealth={() => { void refetchHealth(); }}
                onRunIntegrityScan={() => { void runIntegrityScan(); }}
              />
            ) : listConfig ? (
              listConfig.kind === 'SYSTEM'
                ? renderLogTable(listConfig, { isPending, searchKeyword, period, onSelectRow: setSelectedItemId, pagination: tablePagination })
                : listConfig.kind === 'LOGIN'
                  ? renderLogTable(listConfig, { isPending, searchKeyword, period, onSelectRow: setSelectedItemId, pagination: tablePagination })
                  : renderLogTable(listConfig, { isPending, searchKeyword, period, onSelectRow: setSelectedItemId, pagination: tablePagination })
            ) : null}

            <MonitoringSelectedItemDetail
              selectedItem={selectedItem}
              selectedItemId={selectedItemId}
              onClose={() => setSelectedItemId(null)}
            />
          </TabPanel>
        ) : permissionPending ? (
          <div aria-busy="true" />
        ) : (
          <p role="status" className="text-[length:var(--font-size-body)] text-muted-foreground">
            로그·가동 상태 조회 권한이 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.
          </p>
        )}
      </WorkListPage>

      <MonitoringReportModal
        isOpen={isReportModalOpen}
        listConfig={listConfig}
        listTabLabels={listTabLabels}
        onClose={() => setIsReportModalOpen(false)}
      />
    </>
  );
}
