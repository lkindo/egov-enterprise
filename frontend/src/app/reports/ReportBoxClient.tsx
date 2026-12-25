'use client';

import { useEffect, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { WorkListPage } from '@/app/components/patterns/work-list-page';
import { StandardDataTable, type Column } from '@/app/components/ui/standard-data-table';
import { ReportBoxDetailDialog, opinionLabel } from '@/components/business/report/ReportBoxDetailDialog';
import { ReportBoxNav } from '@/components/business/report/ReportBoxNav';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { toDisplayYmd } from '@/lib/format-date';
import { subscribeNotificationsChanged } from '@/lib/notifications/notification-sync';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { linkedReport, reportKey, reportKindLabel } from '@/services/business/report/report-reference';
import { reportBoxKeys, reportBoxService, type ReportBox, type ReportBoxItem, type ReportReference } from '@/services/business/report/reportBoxService';

/** 서버(ReportBoxService)가 앞에서부터 넘겨 주는 건수의 한도. */
const MAX_DEPTH = 10_000;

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
  const received = box === 'RECEIVED';
  const [keyword, setKeyword] = useState('');
  const [unread, setUnread] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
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
  const condition = { box, unread, searchKeyword: keyword || undefined };
  const keyForPage = (next: number) => [...reportBoxKeys.list(condition), next, pageSize] as const;
  const reports = useQuery({
    queryKey: [...reportBoxKeys.list(condition), page, pageSize],
    queryFn: () => reportBoxService.getReports({ ...condition, page, size: pageSize }),
    // 도착 알림이 여는 화면이라 들어오거나 돌아올 때마다 다시 읽는다.
    staleTime: 0,
    refetchOnWindowFocus: true,
    throwOnError: false,
  });
  // 이 화면을 보는 동안 도착 알림이 오거나 그 알림을 열어도 다시 읽는다. 같은 주소로 옮기면 화면이 다시 그려지지 않는다.
  useEffect(() => subscribeNotificationsChanged('center', () => {
    void queryClient.invalidateQueries({ queryKey: reportBoxKeys.lists });
  }), [queryClient]);
  const recovering = useQueryPageClamp({ query: reports, page, size: pageSize, keyForPage, onPageChange: setPage });
  const total = reports.data?.total ?? 0;
  const beyondDepth = total > MAX_DEPTH;
  // 번호는 종류 안에서만 하나다.
  const rows = (reports.data?.list ?? []).map((item) => ({ ...item, rowId: reportKey(item) }));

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
    const shown = [reportBoxKeys.lists, ...(opened?.kind === 'MEMO' ? reportBoxKeys.memoScreens : [])];
    for (const queryKey of shown) void queryClient.invalidateQueries({ queryKey });
    setOpened(null);
  };

  return (
    <WorkListPage
      title={received ? '받은 보고' : '보낸 보고'}
      description={received ? '나에게 온 업무 보고와 메모 보고를 읽고 의견을 남깁니다.' : '받는 사람을 정해 보낸 보고를 누가 읽었고 무엇을 남겼는지 봅니다.'}
      breadcrumbItems={[{ label: '나의 업무' }, { label: '보고함', href: received ? undefined : '/reports' }, ...(received ? [] : [{ label: '보낸 보고' }])]}
      filterStateKey="report-box"
      totalCount={reports.data === undefined ? undefined : total}
      actions={<ReportBoxNav current={received ? '/reports' : '/reports/sent'} />}
      filter={<KeywordFilter label="제목" placeholder="제목으로 검색" value={keyword} onSearch={(next) => { setPage(1); setKeyword(next); }} />}
      toolbarActions={received && (
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={unread} onCheckedChange={(checked) => { setPage(1); setUnread(checked === true); }} />
          안 읽은 것만
        </label>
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
        emptyMessage={emptyResultMessage(keyword, received ? (unread ? '안 읽은 보고가 없습니다.' : '받은 보고가 없습니다.') : '받는 사람을 정해 보낸 보고가 없습니다.')}
        pagination={{
          currentPage: page,
          totalPages: beyondDepth ? Math.floor(MAX_DEPTH / pageSize) : Math.ceil(total / pageSize),
          onPageChange: setPage,
          pageSize,
          onPageSizeChange: (size) => { setPageSize(size); setPage(1); },
        }}
      />
      {beyondDepth && <p className="text-xs text-muted-foreground">최근 1만 건까지만 넘겨 볼 수 있습니다. 그보다 오래된 보고는 제목으로 찾아 주세요.</p>}
      {opened && <ReportBoxDetailDialog key={reportKey(opened)} reference={opened} onClose={close} />}
    </WorkListPage>
  );
}
