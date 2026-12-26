'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { WorkListPage } from '@/app/components/patterns/work-list-page';
import { SEGMENT_LIST_CLASS, segmentItemClass } from '@/app/components/ui/segment-styles';
import { StandardDataTable, type Column } from '@/app/components/ui/standard-data-table';
import { WorkRequestFormDialog } from '@/components/business/workrequest/WorkRequestFormDialog';
import { WorkRequestNav } from '@/components/business/workrequest/WorkRequestNav';
import { WorkRequestStatusBadge, ymdToInput } from '@/components/business/workrequest/work-request-status';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { canOpenPage } from '@/lib/auth/page-access';
import { canPermission } from '@/lib/auth/permissions';
import { toSeoulDisplayDateTime } from '@/lib/format-date';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { subscribeNotificationsChanged } from '@/lib/notifications/notification-sync';
import { keepCachedPreviousPageData } from '@/lib/query/list-query-defaults';
import { workRequestKeys, workRequestService, type WorkRequestFilter, type WorkRequestSummary } from '@/services/business/workrequest/workRequestService';

const FILTERS: readonly { value: WorkRequestFilter; label: string }[] = [
  { value: 'ALL', label: '전체' }, { value: 'OPEN', label: '끝나지 않음' }, { value: 'CLOSED', label: '끝남' },
];
const LIST_DEFAULTS = { status: 'ALL', page: 1, size: 20 };

/** 내가 한 요청. 상세에 다녀와도 고른 상태와 쪽이 그대로 남는다. */
export default function MyRequestsClient() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const canAsk = canPermission(user, 'TASK_DMND_CREATE');
  const [asking, setAsking] = useState(false);
  const [state, setState] = useSessionListState('work-requests:mine', LIST_DEFAULTS);
  const { page, size } = state;
  const status = FILTERS.find((filter) => filter.value === state.status)?.value ?? 'ALL';
  const desks = useQuery({ queryKey: workRequestKeys.desks, queryFn: () => workRequestService.getDesks(), throwOnError: false });
  const mine = useQuery({
    queryKey: [...workRequestKeys.mine(status), page, size],
    queryFn: () => workRequestService.getMine({ status, page, size }),
    staleTime: 0,
    refetchOnWindowFocus: true,
    placeholderData: (previous: Awaited<ReturnType<typeof workRequestService.getMine>> | undefined, query) => (query?.queryKey[2] === status
      ? keepCachedPreviousPageData(queryClient, previous, query) : undefined),
    throwOnError: false,
  });
  useEffect(() => subscribeNotificationsChanged('center', () => {
    void queryClient.invalidateQueries({ queryKey: workRequestKeys.root });
  }), [queryClient]);
  const recovering = useQueryPageClamp({
    query: mine, page, size, keyForPage: (next) => [...workRequestKeys.mine(status), next, size] as const, onPageChange: (next) => setState({ page: next }),
  });
  const total = mine.data?.total ?? 0;
  const noDesk = desks.data !== undefined && !desks.data.some((desk) => desk.accepting);

  const columns: Column<WorkRequestSummary>[] = [
    { header: '제목', className: 'min-w-[12rem]', accessor: (item) => <Link href={`/requests/${item.taskDmndSn}`} className="font-medium text-foreground underline-offset-4 hover:underline wrap-anywhere">{item.dmndTtl}</Link> },
    { header: '창구', className: 'break-keep lg:w-32', accessor: (item) => item.dmndCnterNm },
    { header: '상태', className: 'w-28', accessor: (item) => <WorkRequestStatusBadge status={item.dmndSttsCd} /> },
    { header: '담당자', className: 'w-32 break-keep', accessor: (item) => item.handlerNm ?? '-' },
    { header: '희망일', className: 'w-32', accessor: (item) => <span className="tabular-nums">{ymdToInput(item.hopeYmd) || '-'}</span> },
    { header: '요청한 때', className: 'w-40', accessor: (item) => <span className="tabular-nums">{toSeoulDisplayDateTime(item.crtDt).slice(0, 16)}</span> },
  ];

  return (
    <WorkListPage
      title="업무 요청"
      description="전산·시설처럼 일을 맡는 창구에 요청하고, 어디까지 처리됐는지 확인합니다."
      breadcrumbItems={[{ label: '나의 업무' }, { label: '업무 요청' }]}
      totalCount={mine.data === undefined ? undefined : total}
      actions={(
        <>
          {desks.data?.some((desk) => desk.inInbox) && <WorkRequestNav current="/requests" />}
          {canAsk && !noDesk && <Button type="button" size="sm" onClick={() => setAsking(true)}><Plus size={16} aria-hidden="true" /> 요청하기</Button>}
        </>
      )}
      scopeSettings={noDesk && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-muted px-4 py-3 text-sm">
          <p>지금 요청을 받는 창구가 없습니다.</p>
          {canOpenPage(user, '/admin/operation/request-desks') && <Link href="/admin/operation/request-desks" className="font-medium text-primary underline-offset-4 hover:underline">요청 창구 관리</Link>}
        </div>
      )}
      toolbarActions={(
        <div role="group" aria-label="상태" className={SEGMENT_LIST_CLASS}>
          {FILTERS.map((filter) => (
            <button key={filter.value} type="button" aria-pressed={status === filter.value} className={segmentItemClass(status === filter.value)}
              onClick={() => setState({ status: filter.value, page: 1 })}>
              {filter.label}
            </button>
          ))}
        </div>
      )}
    >
      <StandardDataTable
        accessibleLabel="내 업무 요청 목록"
        columns={columns}
        data={mine.data?.list ?? []}
        keyField="taskDmndSn"
        loading={mine.isPending || recovering}
        error={mine.isError ? mine.error : null}
        onRetry={() => { void mine.refetch(); }}
        emptyMessage={status === 'ALL' ? '아직 요청한 일이 없습니다.' : status === 'OPEN' ? '끝나지 않은 요청이 없습니다.' : '끝난 요청이 없습니다.'}
        pagination={{
          currentPage: page,
          totalPages: Math.ceil(total / size),
          onPageChange: (next) => setState({ page: next }),
          pageSize: size,
          onPageSizeChange: (next) => setState({ size: next, page: 1 }),
        }}
      />
      {asking && <WorkRequestFormDialog onClose={() => setAsking(false)} onCreated={(created) => router.push(`/requests/${created}`)} />}
    </WorkListPage>
  );
}
