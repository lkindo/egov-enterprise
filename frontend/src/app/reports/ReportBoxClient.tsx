'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { EmptyRecoveryBar, type EmptyRecoveryAction } from '@/app/components/patterns/empty-recovery-bar';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { SEGMENT_LIST_CLASS, segmentItemClass } from '@/app/components/ui/segment-styles';
import { StandardDataTable, type Column } from '@/app/components/ui/standard-data-table';
import { ReportBoxDetailDialog, opinionLabel } from '@/components/business/report/ReportBoxDetailDialog';
import { ReportBoxNav } from '@/components/business/report/ReportBoxNav';
import { Badge } from '@/components/ui/badge';
import { FilterToggle } from '@/app/components/patterns/filter-toggle';
import { useAuth } from '@/contexts/AuthContext';
import { canOpenPage } from '@/lib/auth/page-access';
import { toDisplayYmd } from '@/lib/format-date';
import { subscribeNotificationsChanged } from '@/lib/notifications/notification-sync';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { linkedReport, reportKey, reportKindLabel } from '@/services/business/report/report-reference';
import { reportBoxKeys, reportBoxService, type ReportBox, type ReportBoxItem, type ReportReference } from '@/services/business/report/reportBoxService';

/** 서버(ReportBoxService)가 앞에서부터 넘겨 주는 건수의 한도. */
const MAX_DEPTH = 10_000;

const REPORT_BOX_DEFAULTS = {
  keyword: '',
  unread: 'N',
  kind: '',
  answered: '',
  page: 1,
  pageUnit: 20,
};

function statusOf(item: ReportBoxItem, box: ReportBox) {
  if (box === 'RECEIVED' && !item.read) return <Badge>안 읽음</Badge>;
  if (item.answered) return `${opinionLabel(item.kind)} ${box === 'RECEIVED' ? '남김' : '있음'}`;
  if (box === 'RECEIVED') return '읽음';
  if (item.receiverCount === 0) return '받는 사람 없음';
  return item.read ? '모두 읽음' : '보냄';
}

/** 받은 보고함과 보낸 보고함. 업무 보고와 메모 보고가 등록한 순서로 섞여 보인다. */
export default function ReportBoxClient({ box }: { box: ReportBox }) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const canReadMemo = canOpenPage(user, '/admin/operation/memo-reports');
  const received = box === 'RECEIVED';
  const keywordInputRef = useRef<HTMLInputElement>(null);
  const [resetToken, setResetToken] = useState(0);
  const [listState, updateListState] = useSessionListState(`report-box:${box}`, REPORT_BOX_DEFAULTS);
  const keyword = listState.keyword;
  const unread = received && listState.unread === 'Y';
  const effectiveKind: 'WORK' | 'MEMO' | '' = canReadMemo && (listState.kind === 'WORK' || listState.kind === 'MEMO')
    ? listState.kind
    : '';
  const answeredFilter: 'Y' | 'N' | '' = listState.answered === 'Y' || listState.answered === 'N' ? listState.answered : '';
  const answered = answeredFilter === 'Y' ? true : answeredFilter === 'N' ? false : undefined;
  const page = listState.page;
  const pageUnit = listState.pageUnit;
  const pathname = usePathname();
  const link = useSearchParams()?.get('report') ?? null;
  const [opened, setOpened] = useState<ReportReference | null>(() => linkedReport(link));
  const [appliedLink, setAppliedLink] = useState(link);
  if (appliedLink !== link) {
    // 같은 화면에서 다른 보고의 주소로 옮겨 왔을 때. 열어 둔 창은 바꾸지 않는다 — 쓰던 의견이 확인 없이 사라진다.
    setAppliedLink(link);
    if (!opened) setOpened(linkedReport(link));
  }
  // 연 뒤에는 주소에서 지운다. 남겨 두면 새로고침할 때마다 다시 열리고, 같은 보고를 다시 찾아 눌러도 주소가 그대로라 열리지 않는다.
  useEffect(() => {
    if (link !== null) window.history.replaceState(null, '', pathname ?? '/reports');
  }, [link, pathname]);
  const condition = {
    box,
    unread,
    ...(effectiveKind ? { kind: effectiveKind } : {}),
    ...(answered !== undefined ? { answered } : {}),
    searchKeyword: keyword || undefined,
  };
  const keyForPage = (next: number) => [...reportBoxKeys.list(condition), next, pageUnit] as const;
  const reports = useQuery({
    queryKey: [...reportBoxKeys.list(condition), page, pageUnit],
    queryFn: () => reportBoxService.getReports({ ...condition, page, size: pageUnit }),
    // 도착 알림이 여는 화면이라 들어오거나 돌아올 때마다 다시 읽는다.
    staleTime: 0,
    refetchOnWindowFocus: true,
    throwOnError: false,
  });
  // 이 화면을 보는 동안 도착 알림이 오거나 그 알림을 열어도 다시 읽는다. 같은 주소로 옮기면 화면이 다시 그려지지 않는다.
  useEffect(() => subscribeNotificationsChanged('center', () => {
    void queryClient.invalidateQueries({ queryKey: reportBoxKeys.lists });
  }), [queryClient]);
  const recovering = useQueryPageClamp({ query: reports, page, size: pageUnit, keyForPage, onPageChange: (next) => updateListState({ page: next }) });
  const total = reports.data?.total ?? 0;
  const beyondDepth = total > MAX_DEPTH;
  // 번호는 종류 안에서만 하나다.
  const rows = (reports.data?.list ?? []).map((item) => ({ ...item, rowId: reportKey(item) }));

  const answeredGroupLabel = canReadMemo ? '의견·지시 여부' : '의견 여부';
  const answeredYesLabel = canReadMemo ? '의견·지시 있음' : '의견 있음';
  const answeredNoLabel = canReadMemo ? '의견·지시 없음' : '의견 없음';
  const hasExtraFilter = unread || Boolean(effectiveKind) || answered !== undefined;
  const baseEmpty = received
    ? (unread ? '안 읽은 보고가 없습니다.' : '받은 보고가 없습니다.')
    : '받는 사람을 정해 보낸 보고가 없습니다.';
  const emptyMessage = keyword.trim()
    ? (hasExtraFilter ? `"${keyword.trim()}" 및 선택한 조건에 맞는 보고가 없습니다.` : emptyResultMessage(keyword, baseEmpty))
    : (hasExtraFilter ? '선택한 조건에 맞는 보고가 없습니다.' : emptyResultMessage(keyword, baseEmpty));
  const isEmptyRefreshing = reports.isPlaceholderData && reports.isFetching && rows.length === 0;

  const handleReset = () => {
    updateListState({ keyword: '', unread: 'N', kind: '', answered: '', page: 1 });
    setResetToken((prev) => prev + 1);
  };

  const activeFilters: ActiveFilterChip[] = [];
  if (unread) {
    activeFilters.push({ id: 'unread', label: '안 읽은 것만', onClear: () => updateListState({ unread: 'N', page: 1 }) });
  }
  if (effectiveKind) {
    activeFilters.push({ id: 'kind', label: `종류: ${reportKindLabel(effectiveKind)}`, onClear: () => updateListState({ kind: '', page: 1 }) });
  }
  if (answeredFilter) {
    activeFilters.push({
      id: 'answered',
      label: `${answeredGroupLabel}: ${answeredFilter === 'Y' ? answeredYesLabel : answeredNoLabel}`,
      onClear: () => updateListState({ answered: '', page: 1 }),
    });
  }
  if (keyword.trim()) {
    activeFilters.push({ id: 'keyword', label: `제목: "${keyword.trim()}"`, onClear: () => { updateListState({ keyword: '', page: 1 }); setResetToken((prev) => prev + 1); } });
  }

  const recoveryActions: EmptyRecoveryAction[] = [];
  if (unread) {
    recoveryActions.push({ id: 'clear-unread', label: '안 읽은 것만 해제', onClick: () => updateListState({ unread: 'N', page: 1 }) });
  }
  if (effectiveKind) {
    recoveryActions.push({ id: 'clear-kind', label: '전체 종류에서 찾기', onClick: () => updateListState({ kind: '', page: 1 }) });
  }
  if (answered !== undefined) {
    recoveryActions.push({
      id: 'clear-answered',
      label: canReadMemo ? '의견·지시 조건 해제' : '의견 조건 해제',
      onClick: () => updateListState({ answered: '', page: 1 }),
    });
  }

  const columns: Column<ReportBoxItem & { rowId: string }>[] = [
    { header: '종류', className: 'whitespace-nowrap lg:w-28', accessor: (item) => reportKindLabel(item.kind) },
    { header: '제목', accessor: (item) => <span className={received && !item.read ? 'font-semibold text-foreground' : 'text-foreground'}>{item.title}</span> },
    {
      header: received ? '보낸 사람' : '받는 사람',
      className: 'break-keep lg:w-40',
      accessor: (item) => {
        const name = item.personNm || '알 수 없는 사용자';
        return !received && item.receiverCount > 1 ? `${name} 외 ${item.receiverCount - 1}명` : name;
      },
    },
    { header: '보고 일자', className: 'whitespace-nowrap lg:w-32', accessor: (item) => <span className="tabular-nums">{toDisplayYmd(item.reportYmd)}</span> },
    { header: '상태', className: 'whitespace-nowrap lg:w-28', accessor: (item) => statusOf(item, box) },
  ];

  const close = () => {
    // 열면 읽음이 되므로 목록의 표시를 맞춘다.
    const shown = [
      reportBoxKeys.lists,
      ...(opened?.kind === 'MEMO' ? reportBoxKeys.memoScreens : []),
      ...(opened?.kind === 'WORK' ? reportBoxKeys.workScreens : []),
    ];
    for (const queryKey of shown) void queryClient.invalidateQueries({ queryKey });
    setOpened(null);
  };

  return (
    <WorkListPage
      title={received ? '받은 보고' : '보낸 보고'}
      description={received ? '나에게 온 업무 보고와 메모 보고를 읽고 의견을 남깁니다.' : '받는 사람을 정해 보낸 보고를 누가 읽었고 무엇을 남겼는지 봅니다.'}
      breadcrumbItems={[{ label: '나의 업무' }, { label: '보고함', href: received ? undefined : '/reports' }, ...(received ? [] : [{ label: '보낸 보고' }])]}
      filterStateKey={`report-box:${box}`}
      activeFilters={activeFilters}
      totalCount={reports.data === undefined ? undefined : total}
      navigation={<ReportBoxNav current={received ? '/reports' : '/reports/sent'} />}
      filter={(
        <KeywordFilter
          label="제목"
          placeholder="제목으로 검색"
          maxLength={255}
          value={keyword}
          resetToken={resetToken}
          inputRef={keywordInputRef}
          clearable
          resetOnEscape
          showDraftNotice
          onSearch={(next) => updateListState({ keyword: next, page: 1 })}
          onReset={handleReset}
          leading={(
            <div className="flex flex-wrap items-center gap-2">
              {canReadMemo && (
                <div role="group" aria-label="보고 종류" className={SEGMENT_LIST_CLASS}>
                  {([['', '전체 종류'], ['WORK', '업무 보고'], ['MEMO', '메모 보고']] as const).map(([value, label]) => (
                    <button
                      key={value || 'all'}
                      type="button"
                      aria-pressed={effectiveKind === value}
                      className={segmentItemClass(effectiveKind === value)}
                      onClick={() => updateListState({ kind: value, page: 1 })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
              <div role="group" aria-label={answeredGroupLabel} className={SEGMENT_LIST_CLASS}>
                {([['', '전체 상태'], ['Y', answeredYesLabel], ['N', answeredNoLabel]] as const).map(([value, label]) => (
                  <button
                    key={value || 'all'}
                    type="button"
                    aria-pressed={answeredFilter === value}
                    className={segmentItemClass(answeredFilter === value)}
                    onClick={() => updateListState({ answered: value, page: 1 })}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {received && (
                <FilterToggle
                  label="안 읽은 것만"
                  checked={unread}
                  onCheckedChange={(checked) => updateListState({ unread: checked ? 'Y' : 'N', page: 1 })}
                />
              )}
            </div>
          )}
        />
      )}
    >
      <StandardDataTable
        accessibleLabel={received ? '받은 보고 목록' : '보낸 보고 목록'}
        columns={columns}
        data={rows}
        keyField="rowId"
        loading={reports.isPending || recovering}
        refreshing={reports.isPlaceholderData && reports.isFetching}
        error={reports.isError ? reports.error : null}
        onRetry={() => { void reports.refetch(); }}
        onRowClick={(item) => setOpened(item)}
        rowActionLabel={(item) => `${reportKindLabel(item.kind)} ${item.title ?? ''} 열기`}
        rowActionText="열기"
        emptyMessage={emptyMessage}
        pagination={{
          currentPage: page,
          totalPages: beyondDepth ? Math.floor(MAX_DEPTH / pageUnit) : Math.ceil(total / pageUnit),
          onPageChange: (next) => updateListState({ page: next }),
          pageSize: pageUnit,
          onPageSizeChange: (size) => updateListState({ pageUnit: size, page: 1 }),
        }}
      />
      {!reports.isPending && !recovering && !reports.isError && !isEmptyRefreshing && rows.length === 0 && (Boolean(keyword.trim()) || hasExtraFilter) && (
        <EmptyRecoveryBar
          actions={recoveryActions}
          onResetAll={handleReset}
          focusTargetRef={keywordInputRef}
        />
      )}
      {beyondDepth && <p className="text-xs text-muted-foreground">최근 1만 건까지만 넘겨 볼 수 있습니다. 그보다 오래된 보고는 제목으로 찾아 주세요.</p>}
      {opened && <ReportBoxDetailDialog key={reportKey(opened)} reference={opened} onClose={close} />}
    </WorkListPage>
  );
}
