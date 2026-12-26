'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { WorkListPage } from '@/app/components/patterns/work-list-page';
import { SEGMENT_LIST_CLASS, segmentItemClass } from '@/app/components/ui/segment-styles';
import { StandardDataTable, type Column } from '@/app/components/ui/standard-data-table';
import { WorkRequestNav } from '@/components/business/workrequest/WorkRequestNav';
import { personName, WorkRequestStatusBadge, ymdToInput } from '@/components/business/workrequest/work-request-status';
import { NativeSelect } from '@/components/ui/native-select';
import { toSeoulDisplayDateTime } from '@/lib/format-date';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { subscribeNotificationsChanged } from '@/lib/notifications/notification-sync';
import { keepCachedPreviousPageData } from '@/lib/query/list-query-defaults';
import { workRequestKeys, workRequestService, type WorkRequestFilter, type WorkRequestSummary } from '@/services/business/workrequest/workRequestService';

const FILTERS: readonly { value: WorkRequestFilter; label: string }[] = [
  { value: 'OPEN', label: '처리할 요청' }, { value: 'WAIT', label: '접수 대기' }, { value: 'DOING', label: '진행 중' }, { value: 'CLOSED', label: '끝남' }, { value: 'ALL', label: '전체' },
];
const EMPTY: Record<WorkRequestFilter, string> = {
  OPEN: '처리할 요청이 없습니다.', WAIT: '접수를 기다리는 요청이 없습니다.', DOING: '진행 중인 요청이 없습니다.', CLOSED: '끝난 요청이 없습니다.', ALL: '들어온 요청이 없습니다.',
};
const LIST_DEFAULTS = { status: 'OPEN', desk: 0, page: 1, size: 20 };

/** 내가 담당하는 창구의 요청. 끝나지 않은 것은 오래 기다린 것부터 보인다. */
export default function RequestInboxClient() {
  const queryClient = useQueryClient();
  const [state, setState] = useSessionListState('work-requests:inbox', LIST_DEFAULTS);
  const { page, size } = state;
  const status = FILTERS.find((filter) => filter.value === state.status)?.value ?? 'OPEN';
  const desks = useQuery({ queryKey: workRequestKeys.desks, queryFn: () => workRequestService.getDesks(), throwOnError: false });
  const mine = (desks.data ?? []).filter((desk) => desk.inInbox);
  // 담당에서 빠진 창구를 기억하고 있으면 전체로 되돌린다.
  const desk = desks.data === undefined || mine.some((item) => item.dmndCnterSn === state.desk) ? state.desk : 0;
  const inbox = useQuery({
    queryKey: [...workRequestKeys.inbox(desk, status), page, size],
    queryFn: () => workRequestService.getInbox({ status, page, size, ...(desk > 0 ? { dmndCnterSn: desk } : {}) }),
    staleTime: 0,
    refetchOnWindowFocus: true,
    placeholderData: (previous: Awaited<ReturnType<typeof workRequestService.getInbox>> | undefined, query) => (query?.queryKey[2] === desk && query.queryKey[3] === status
      ? keepCachedPreviousPageData(queryClient, previous, query) : undefined),
    throwOnError: false,
  });
  useEffect(() => subscribeNotificationsChanged('center', () => {
    void queryClient.invalidateQueries({ queryKey: workRequestKeys.root });
  }), [queryClient]);
  const recovering = useQueryPageClamp({
    query: inbox, page, size, keyForPage: (next) => [...workRequestKeys.inbox(desk, status), next, size] as const, onPageChange: (next) => setState({ page: next }),
  });
  const total = inbox.data?.total ?? 0;

  const columns: Column<WorkRequestSummary>[] = [
    { header: '제목', className: 'min-w-[12rem]', accessor: (item) => <Link href={`/requests/${item.taskDmndSn}`} className="font-medium text-foreground underline-offset-4 hover:underline wrap-anywhere">{item.dmndTtl}</Link> },
    ...(mine.length > 1 ? [{ header: '창구', className: 'break-keep lg:w-32', accessor: (item: WorkRequestSummary) => item.dmndCnterNm }] : []),
    { header: '상태', className: 'w-28', accessor: (item) => <WorkRequestStatusBadge status={item.dmndSttsCd} /> },
    { header: '요청한 사람', className: 'break-keep lg:w-36', accessor: (item) => (item.requesterDeptNm ? `${personName(item.requesterNm)} (${item.requesterDeptNm})` : personName(item.requesterNm)) },
    { header: '담당자', className: 'w-32 break-keep', accessor: (item) => (item.handling ? <span className="font-semibold">나</span> : item.handlerNm ?? '-') },
    { header: '희망일', className: 'w-32', accessor: (item) => <span className="tabular-nums">{ymdToInput(item.hopeYmd) || '-'}</span> },
    { header: '요청한 때', className: 'w-40', accessor: (item) => <span className="tabular-nums">{toSeoulDisplayDateTime(item.crtDt).slice(0, 16)}</span> },
  ];

  return (
    <WorkListPage
      title="업무 요청 접수함"
      description="담당하는 창구에 온 요청을 맡아 처리합니다."
      breadcrumbItems={[{ label: '나의 업무' }, { label: '업무 요청', href: '/requests' }, { label: '접수함' }]}
      totalCount={inbox.data === undefined ? undefined : total}
      actions={<WorkRequestNav current="/requests/desk" />}
      toolbarActions={(
        <div className="flex flex-wrap items-center gap-2">
          {mine.length > 1 && (
            <NativeSelect aria-label="창구" value={String(desk)} onChange={(event) => setState({ desk: Number(event.target.value), page: 1 })}>
              <option value="0">모든 창구</option>
              {mine.map((item) => <option key={item.dmndCnterSn} value={item.dmndCnterSn}>{item.dmndCnterNm}</option>)}
            </NativeSelect>
          )}
          <div role="group" aria-label="상태" className={SEGMENT_LIST_CLASS}>
            {FILTERS.map((filter) => (
              <button key={filter.value} type="button" aria-pressed={status === filter.value} className={segmentItemClass(status === filter.value)}
                onClick={() => setState({ status: filter.value, page: 1 })}>
                {filter.label}
              </button>
            ))}
          </div>
        </div>
      )}
    >
      <StandardDataTable
        accessibleLabel="접수함 목록"
        columns={columns}
        data={inbox.data?.list ?? []}
        keyField="taskDmndSn"
        loading={inbox.isPending || recovering}
        error={inbox.isError ? inbox.error : null}
        onRetry={() => { void inbox.refetch(); }}
        emptyMessage={desks.data !== undefined && mine.length === 0 ? '담당하는 창구가 없습니다.' : EMPTY[status]}
        pagination={{
          currentPage: page,
          totalPages: Math.ceil(total / size),
          onPageChange: (next) => setState({ page: next }),
          pageSize: size,
          onPageSizeChange: (next) => setState({ size: next, page: 1 }),
        }}
      />
    </WorkListPage>
  );
}
