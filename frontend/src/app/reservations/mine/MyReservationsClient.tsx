'use client';

import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { WorkListPage } from '@/app/components/patterns/work-list-page';
import { SEGMENT_LIST_CLASS, segmentItemClass } from '@/app/components/ui/segment-styles';
import { StandardDataTable, type Column } from '@/app/components/ui/standard-data-table';
import { ReservationDetailDialog } from '@/components/business/reservation/ReservationDetailDialog';
import { ReservationNav } from '@/components/business/reservation/ReservationNav';
import { periodText, resourceTypeLabel } from '@/components/business/reservation/reservation-time';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { subscribeNotificationsChanged } from '@/lib/notifications/notification-sync';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { keepCachedPreviousPageData } from '@/lib/query/list-query-defaults';
import { reservationKeys, reservationService, type Reservation } from '@/services/business/reservation/reservationService';

const RANGES = [{ past: false, label: '앞으로' }, { past: true, label: '지난 예약' }] as const;

/** 내 예약. 취소된 예약도 언제 왜 취소됐는지 볼 수 있게 남긴다. */
export default function MyReservationsClient() {
  const queryClient = useQueryClient();
  const [past, setPast] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [openSn, setOpenSn] = useState<number | null>(null);
  const keyForPage = (next: number) => [...reservationKeys.mine(past), next, pageSize] as const;
  const mine = useQuery({
    queryKey: [...reservationKeys.mine(past), page, pageSize],
    queryFn: () => reservationService.getMine({ past, page, size: pageSize }),
    // 예약 담당자가 취소했다는 알림이 여는 화면이라 들어오거나 돌아올 때마다 다시 읽는다.
    staleTime: 0,
    refetchOnWindowFocus: true,
    // 쪽을 넘길 때만 앞 쪽을 남긴다. 앞으로의 예약을 지난 예약인 것처럼 잠시라도 보이지 않는다.
    placeholderData: (previous: Awaited<ReturnType<typeof reservationService.getMine>> | undefined, query) => (query?.queryKey[2] === past
      ? keepCachedPreviousPageData(queryClient, previous, query) : undefined),
    throwOnError: false,
  });
  // 이 화면을 보는 동안 취소 알림이 오거나 그 알림을 열어도 다시 읽는다. 같은 주소로 옮기면 화면이 다시 그려지지 않는다.
  useEffect(() => subscribeNotificationsChanged('center', () => {
    void queryClient.invalidateQueries({ queryKey: reservationKeys.root });
  }), [queryClient]);
  const recovering = useQueryPageClamp({ query: mine, page, size: pageSize, keyForPage, onPageChange: setPage });
  const total = mine.data?.total ?? 0;

  const columns: Column<Reservation>[] = [
    { header: '일시', accessor: (item) => <span className="tabular-nums">{periodText(item.rsvtBgngDt, item.rsvtEndDt)}</span> },
    {
      header: '회의실·차량',
      accessor: (item) => (
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-foreground">{item.rsrcNm}</span>
          <span className="text-xs text-muted-foreground">{resourceTypeLabel(item.rsrcSeCd)}</span>
        </span>
      ),
    },
    { header: '사용 목적', accessor: (item) => item.rsvtNm },
    { header: '상태', className: 'w-24', accessor: (item) => (item.rsvtRtrcnDt ? <Badge variant="outline">취소됨</Badge> : past ? '끝남' : item.started ? '사용 중' : '예약됨') },
    {
      header: '관리',
      className: 'w-28 text-right',
      accessor: (item) => (
        <Button type="button" variant="ghost" size="sm" onClick={() => setOpenSn(item.rsvtSn)}>
          <span className="sr-only">{`${item.rsrcNm} ${periodText(item.rsvtBgngDt, item.rsvtEndDt)}`}</span> 상세
        </Button>
      ),
    },
  ];

  return (
    <WorkListPage
      title="내 예약"
      description="예약한 회의실과 차량을 확인하고 바꾸거나 취소합니다."
      breadcrumbItems={[{ label: '나의 업무' }, { label: '회의실·차량 예약', href: '/reservations' }, { label: '내 예약' }]}
      totalCount={mine.data === undefined ? undefined : total}
      actions={<ReservationNav current="/reservations/mine" />}
      toolbarActions={(
        <div role="group" aria-label="기간" className={SEGMENT_LIST_CLASS}>
          {RANGES.map((range) => (
            <button key={range.label} type="button" aria-pressed={past === range.past} className={segmentItemClass(past === range.past)}
              onClick={() => { setPast(range.past); setPage(1); }}>
              {range.label}
            </button>
          ))}
        </div>
      )}
    >
      <StandardDataTable
        accessibleLabel="내 예약 목록"
        columns={columns}
        data={mine.data?.list ?? []}
        keyField="rsvtSn"
        loading={mine.isPending || recovering}
        error={mine.isError ? mine.error : null}
        onRetry={() => { void mine.refetch(); }}
        emptyMessage={past ? '지난 예약이 없습니다.' : '앞으로의 예약이 없습니다.'}
        pagination={{
          currentPage: page,
          totalPages: Math.ceil(total / pageSize),
          onPageChange: setPage,
          pageSize,
          onPageSizeChange: (size) => { setPageSize(size); setPage(1); },
        }}
      />
      {openSn !== null && <ReservationDetailDialog key={openSn} rsvtSn={openSn} onClose={() => setOpenSn(null)} />}
    </WorkListPage>
  );
}
