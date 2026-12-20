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
import { SEGMENT_LIST_CLASS, TabList, TabPanel } from '@/app/components/ui/standard-tabs';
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
      refreshing={config.refreshing}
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

/**
 * 리포트 단추와 창. 열림 상태를 단추와 같은 컴포넌트에 둬, 리포트할 수 있는 탭이 없어져 단추가 사라지면 창도 함께 닫히고
 * 권한이 돌아와 단추가 다시 생겨도 창이 저절로 열리지 않는다.
 */
function ReportSnapshotControl({ listConfig, listTabLabels }: { listConfig: ListTabConfig | null; listTabLabels: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <Download size={16} aria-hidden="true" /> 리포트 스냅샷
      </Button>
      <MonitoringReportModal
        isOpen={open}
        listConfig={listConfig}
        listTabLabels={listTabLabels}
        onClose={() => setOpen(false)}
      />
    </>
  );
}

export default function MonitoringHubClient({ defaultTab = 'SECURITY' }: { defaultTab?: MonitoringTab }) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { user, loading: permissionPending } = useAuth();

  const fallbackTab = MONITORING_TABS.includes(defaultTab) ? defaultTab : 'SECURITY';
  const activeTab = parseMonitoringTab(searchParams.get('tab')) ?? fallbackTab;
  const page = parsePositivePage(searchParams.get('page'));

  const canAuditFiles = canPermission(user, 'FILE_AUDIT');
  // 탭마다 그 탭의 조회가 요구하는 서버 권한 — 감사 보기·시스템 로그는 /logs/system, 로그인 시도 이력은 /logs/login,
  // 가동 상태는 지표(/actuator/metrics). 화면의 노출과 조회 여부만 정하고, 인가는 서버가 요청마다 한다.
  const canReadTab: Record<MonitoringTab, boolean> = {
    SECURITY: canPermission(user, 'SYS_LOG_READ'),
    SYSTEM: canPermission(user, 'SYS_LOG_READ'),
    LOGIN: canPermission(user, 'LOGIN_LOG_READ'),
    OBSERVABILITY: canPermission(user, 'OPS_READ'),
  };
  // 탭은 그 탭을 조회할 수 있거나 지금 연 탭이면 그린다. 활성 탭은 주소만으로 정하고 권한으로 바꾸지 않는다.
  // 가동 상태 탭은 늘 둔다 — 그 안의 첨부 정합성 점검(FILE_AUDIT)은 상태 조회(OPS_READ)와 따로 주어지는 권한이라 탭 자체는 열어 두고 점검 버튼만 FILE_AUDIT 로 가린다.
  const navItems = MONITORING_NAV_ITEMS.filter((item) =>
    item.tab === activeTab || canReadTab[item.tab] || item.tab === 'OBSERVABILITY');
  // 목록·지표의 조회·표·총 건수·새로고침·선택 상세는 이 값 하나에서 나온다 — 활성 탭을 읽을 수 없으면 null 이라 조회하지 않는다.
  const readableTab: MonitoringTab | null = canReadTab[activeTab] ? activeTab : null;
  const activeLabel = MONITORING_NAV_ITEMS.find((item) => item.tab === activeTab)?.label ?? '시스템 모니터링';
  // 리포트는 화면이 받은 목록 쪽으로 만든다 — 조회 권한이 있는 목록 탭만 리포트 안내에 이름을 올린다.
  const reportableTabs = MONITORING_NAV_ITEMS.filter((item) => LIST_TABS.includes(item.tab) && canReadTab[item.tab]);

  const [isPending, startTransition] = useTransition();
  const [searchKeyword, setSearchKeyword] = useState('');
  const [period, setPeriod] = useState<PeriodValue>(EMPTY_PERIOD);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [selectedItemId, setSelectedItemId] = useState<string | number | null>(null);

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

  const { data: auditData, isPending: isAuditLoading, isPlaceholderData: isAuditPlaceholder, isFetching: isAuditFetching, error: auditError, refetch: refetchAudit } = useQuery({
    queryKey: [...monitoringKeys.auditLogsRoot, searchKeyword, page, pageSize, periodToParams(period)],
    queryFn: () => auditAdminService.getAuditLogs({
      page,
      size: pageSize,
      searchKeyword,
      ...periodToParams(period),
    }),
    enabled: readableTab === 'SECURITY',
  });
  const auditLogs = useMemo(() => auditData?.list || [], [auditData]);

  const { data: systemLogData, isPending: isSystemLoading, isPlaceholderData: isSystemPlaceholder, isFetching: isSystemFetching, error: systemLogError, refetch: refetchSystemLogs } = useQuery({
    queryKey: [...monitoringKeys.systemLogsRoot, searchKeyword, page, pageSize, periodToParams(period)],
    queryFn: () => systemLogAdminService.getSystemLogs({
      page,
      size: pageSize,
      searchWrd: searchKeyword,
      ...periodToParams(period),
    }),
    enabled: readableTab === 'SYSTEM',
  });
  const systemLogs = useMemo(() => systemLogData?.list || [], [systemLogData]);

  const { data: loginLogData, isPending: isLoginLoading, isPlaceholderData: isLoginPlaceholder, isFetching: isLoginFetching, error: loginLogError, refetch: refetchLoginLogs } = useQuery({
    queryKey: [...monitoringKeys.loginLogsRoot, searchKeyword, page, pageSize, periodToParams(period)],
    queryFn: () => systemLogAdminService.getLoginLogs({
      page,
      size: pageSize,
      searchWrd: searchKeyword,
      ...periodToParams(period),
    }),
    enabled: readableTab === 'LOGIN',
  });
  const loginLogs = useMemo(() => loginLogData?.list || [], [loginLogData]);

  const { data: healthData, error: healthError, isLoading: isHealthLoading, refetch: refetchHealth, dataUpdatedAt: healthUpdatedAt } = useQuery({
    ...monitoringQueryOptions.health(),
    enabled: readableTab === 'OBSERVABILITY',
  });

  // 조회하지 않은 상태를 실패로 말하지 않는다 — 읽을 수 있는 가동 상태 탭에서만 판정한다.
  const isActuatorUnavailable = readableTab === 'OBSERVABILITY' && !isHealthLoading && (Boolean(healthError) || !healthData);
  const healthStatus = typeof healthData?.status === 'string' && healthData.status ? healthData.status : null;
  const isHealthKnown = !isHealthLoading && !healthError && healthStatus !== null;

  const { data: cpuUsage = null } = useQuery({
    ...monitoringQueryOptions.cpu(),
    enabled: readableTab === 'OBSERVABILITY',
  });

  const { data: memUsage = null } = useQuery({
    ...monitoringQueryOptions.memory(),
    enabled: readableTab === 'OBSERVABILITY',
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
    if (readableTab === 'SECURITY') return auditLogs.find(l => String(l.sysLogSn) === idStr);
    if (readableTab === 'SYSTEM') return systemLogs.find(l => String(l.sysLogSn) === idStr);
    if (readableTab === 'LOGIN') return loginLogs.find(l => String(l.lgnSn) === idStr);
    return null;
  }, [selectedItemId, readableTab, auditLogs, systemLogs, loginLogs]);

  const listConfig: ListTabConfig | null = readableTab !== null && LIST_TABS.includes(readableTab)
    ? ((): ListTabConfig => {
        switch (readableTab) {
          case 'SYSTEM':
            return {
              kind: 'SYSTEM',
              columns: buildSystemLogColumns(selectedItemId),
              data: systemLogs,
              loading: isSystemLoading,
              isPlaceholderData: isSystemPlaceholder,
              refreshing: isSystemPlaceholder && isSystemFetching,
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
              isPlaceholderData: isLoginPlaceholder,
              refreshing: isLoginPlaceholder && isLoginFetching,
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
              isPlaceholderData: isAuditPlaceholder,
              refreshing: isAuditPlaceholder && isAuditFetching,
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
    if (readableTab === 'OBSERVABILITY') {
      void queryClient.invalidateQueries({ queryKey: monitoringKeys.health() });
      void queryClient.invalidateQueries({ queryKey: monitoringKeys.cpu() });
      void queryClient.invalidateQueries({ queryKey: monitoringKeys.memory() });
    }
  };

  const listTabLabels = reportableTabs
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
            <TabList
              aria-label="모니터링 허브 영역 선택"
              className={SEGMENT_LIST_CLASS}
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
            {reportableTabs.length > 0 && (
              <ReportSnapshotControl listConfig={listConfig} listTabLabels={listTabLabels} />
            )}
          </div>
        }
        // 조회 조건은 목록 탭이면 읽을 수 없어도 둔다 — 셸은 조건 영역의 저장한 접힘 상태를 마운트 때 한 번 복원하므로,
        // 목록 탭을 오가는 동안 영역이 그대로 있어야 한다.
        filter={
          LIST_TABS.includes(activeTab) ? (
            <KeywordFilter
              label={activeTab === 'LOGIN' ? '로그인 ID · 접속 IP' : '서비스명 · 요청ID'}
              placeholder={activeTab === 'LOGIN' ? '로그인 ID, 접속 IP 검색' : '서비스명, 요청ID 검색'}
              value={searchKeyword}
              onSearch={handleSearchKeywordChange}
              onReset={() => { handleSearchKeywordChange(''); setPeriod(EMPTY_PERIOD); setPage(1); }}
            >
              <PeriodFilter
                label={activeTab === 'LOGIN' ? '조회 기간(로그인 일자)' : '조회 기간(발생일자)'}
                value={period}
                onChange={(next) => { setPeriod(next); setPage(1); }}
              />
            </KeywordFilter>
          ) : undefined
        }
        toolbarActions={
          readableTab !== null ? (
            <Button
              variant="outline"
              size="sm"
              aria-label="현재 탭 새로고침"
              onClick={handleRefreshActiveTab}
            >
              <RefreshCcw size={16} aria-hidden="true" />
            </Button>
          ) : undefined
        }
      >
        <TabPanel
          id="monitoring-panel"
          aria-labelledby={`monitoring-tab-${activeTab}`}
          className="space-y-4"
        >
          {/* 권한을 아직 확인하는 동안에는 '권한이 없습니다'라고 말하지 않는다. */}
          {permissionPending ? (
            <div aria-busy="true" />
          ) : activeTab === 'OBSERVABILITY' ? (
            <MonitoringObservabilityPanel
              canViewStatus={readableTab === 'OBSERVABILITY'}
              canAuditFiles={canAuditFiles}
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
            <>
              {listConfig.kind === 'SYSTEM'
                ? renderLogTable(listConfig, { isPending, searchKeyword, period, onSelectRow: setSelectedItemId, pagination: tablePagination })
                : listConfig.kind === 'LOGIN'
                  ? renderLogTable(listConfig, { isPending, searchKeyword, period, onSelectRow: setSelectedItemId, pagination: tablePagination })
                  : renderLogTable(listConfig, { isPending, searchKeyword, period, onSelectRow: setSelectedItemId, pagination: tablePagination })}

              <MonitoringSelectedItemDetail
                selectedItem={selectedItem}
                selectedItemId={selectedItemId}
                onClose={() => setSelectedItemId(null)}
              />
            </>
          ) : (
            <p role="status" className="text-[length:var(--font-size-body)] text-muted-foreground">
              {activeLabel} 조회 권한이 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.
            </p>
          )}
        </TabPanel>
      </WorkListPage>
    </>
  );
}
