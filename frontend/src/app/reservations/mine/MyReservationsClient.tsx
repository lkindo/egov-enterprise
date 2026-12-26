'use client';

import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { EmptyRecoveryBar, type EmptyRecoveryAction } from '@/app/components/patterns/empty-recovery-bar';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { SEGMENT_LIST_CLASS, segmentItemClass } from '@/app/components/ui/segment-styles';
import { StandardDataTable, type Column } from '@/app/components/ui/standard-data-table';
import { ReservationDetailDialog } from '@/components/business/reservation/ReservationDetailDialog';
import { ReservationNav } from '@/components/business/reservation/ReservationNav';
import { RESOURCE_TYPES, periodText, resourceTypeLabel } from '@/components/business/reservation/reservation-time';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { subscribeNotificationsChanged } from '@/lib/notifications/notification-sync';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { keepCachedPreviousPageData } from '@/lib/query/list-query-defaults';
import { reservationKeys, reservationService, type Reservation } from '@/services/business/reservation/reservationService';

const RANGES = [{ past: false, label: '앞으로' }, { past: true, label: '지난 예약' }] as const;
const MY_RESERVATIONS_SESSION_DEFAULTS = { pageUnit: 20 };

/** 내 예약. 취소된 예약도 언제 왜 취소됐는지 볼 수 있게 남긴다. */
export default function MyReservationsClient() {
  const queryClient = useQueryClient();
  const keywordInputRef = useRef<HTMLInputElement>(null);
  const [resetToken, setResetToken] = useState(0);
  // 상세가 대화상자이고 알림이 대상 번호 없이 이 화면을 열므로 페이지당 건수만 세션에 남기고 조건과 쪽 번호는 매번 기본값으로 연다.
  const [past, setPast] = useState(false);
  const [rsrcSeCd, setRsrcSeCd] = useState<'ROOM' | 'VHCL' | ''>('');
  const [cancelledFilter, setCancelledFilter] = useState<'Y' | 'N' | ''>('');
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [listState, updateListState] = useSessionListState('reservations-mine', MY_RESERVATIONS_SESSION_DEFAULTS);
  const cancelled = cancelledFilter === 'Y' ? true : cancelledFilter === 'N' ? false : undefined;
  const pageUnit = listState.pageUnit;
  const [openSn, setOpenSn] = useState<number | null>(null);
  const keyForPage = (next: number) => [...reservationKeys.mine(past), rsrcSeCd, cancelledFilter, keyword, next, pageUnit] as const;
  const mine = useQuery({
    queryKey: [...reservationKeys.mine(past), rsrcSeCd, cancelledFilter, keyword, page, pageUnit],
    queryFn: () => reservationService.getMine({
      past,
      ...(rsrcSeCd ? { rsrcSeCd } : {}),
      ...(cancelled !== undefined ? { cancelled } : {}),
      ...(keyword.trim() ? { searchKeyword: keyword.trim() } : {}),
      page,
      size: pageUnit,
    }),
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
  const recovering = useQueryPageClamp({ query: mine, page, size: pageUnit, keyForPage, onPageChange: setPage });
  const total = mine.data?.total ?? 0;
  const rows = mine.data?.list ?? [];
  const hasExtraFilter = Boolean(rsrcSeCd) || cancelled !== undefined;
  const baseEmpty = past ? '지난 예약이 없습니다.' : '앞으로의 예약이 없습니다.';
  const emptyMessage = keyword.trim()
    ? (hasExtraFilter ? `"${keyword.trim()}" 및 선택한 조건에 맞는 예약이 없습니다.` : emptyResultMessage(keyword, baseEmpty))
    : (hasExtraFilter ? '선택한 조건에 맞는 예약이 없습니다.' : emptyResultMessage(keyword, baseEmpty));
  const isEmptyRefreshing = mine.isPlaceholderData && mine.isFetching && rows.length === 0;

  const handleReset = () => {
    setPast(false);
    setRsrcSeCd('');
    setCancelledFilter('');
    setKeyword('');
    setPage(1);
    setResetToken((prev) => prev + 1);
  };

  const activeFilters: ActiveFilterChip[] = [];
  if (past) {
    activeFilters.push({ id: 'past', label: '기간: 지난 예약', onClear: () => { setPast(false); setPage(1); } });
  }
  if (rsrcSeCd) {
    activeFilters.push({ id: 'rsrcSeCd', label: `구분: ${resourceTypeLabel(rsrcSeCd)}`, onClear: () => { setRsrcSeCd(''); setPage(1); } });
  }
  if (cancelledFilter) {
    activeFilters.push({
      id: 'cancelled',
      label: `예약 상태: ${cancelledFilter === 'Y' ? '취소 예약' : '유효 예약'}`,
      onClear: () => { setCancelledFilter(''); setPage(1); },
    });
  }
  if (keyword.trim()) {
    activeFilters.push({
      id: 'keyword',
      label: `자원·목적: "${keyword.trim()}"`,
      onClear: () => {
        setKeyword('');
        setPage(1);
        setResetToken((prev) => prev + 1);
      },
    });
  }

  const recoveryActions: EmptyRecoveryAction[] = [];
  if (rsrcSeCd) {
    recoveryActions.push({ id: 'clear-type', label: '전체 구분에서 찾기', onClick: () => { setRsrcSeCd(''); setPage(1); } });
  }
  if (cancelled !== undefined) {
    recoveryActions.push({ id: 'clear-cancelled', label: '예약 상태 조건 해제', onClick: () => { setCancelledFilter(''); setPage(1); } });
  }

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
      filterStateKey="reservations-mine"
      activeFilters={activeFilters}
      totalCount={mine.data === undefined ? undefined : total}
      navigation={<ReservationNav current="/reservations/mine" />}
      filter={(
        <KeywordFilter
          label="자원·목적"
          placeholder="자원명 또는 사용 목적 검색"
          maxLength={100}
          value={keyword}
          resetToken={resetToken}
          inputRef={keywordInputRef}
          clearable
          resetOnEscape
          showDraftNotice
          onSearch={(next) => { setKeyword(next); setPage(1); }}
          onReset={handleReset}
          leading={(
            <div className="flex flex-wrap items-center gap-2">
              <div role="group" aria-label="기간" className={SEGMENT_LIST_CLASS}>
                {RANGES.map((range) => (
                  <button
                    key={range.label}
                    type="button"
                    aria-pressed={past === range.past}
                    className={segmentItemClass(past === range.past)}
                    onClick={() => { setPast(range.past); setPage(1); }}
                  >
                    {range.label}
                  </button>
                ))}
              </div>
              <div role="group" aria-label="자원 구분" className={SEGMENT_LIST_CLASS}>
                {([{ value: '', label: '전체 구분' }, ...RESOURCE_TYPES] as const).map((option) => (
                  <button
                    key={option.value || 'all'}
                    type="button"
                    aria-pressed={rsrcSeCd === option.value}
                    className={segmentItemClass(rsrcSeCd === option.value)}
                    onClick={() => { setRsrcSeCd(option.value); setPage(1); }}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <div role="group" aria-label="예약 상태" className={SEGMENT_LIST_CLASS}>
                {([['', '전체 상태'], ['N', '유효 예약'], ['Y', '취소 예약']] as const).map(([value, label]) => (
                  <button
                    key={value || 'all'}
                    type="button"
                    aria-pressed={cancelledFilter === value}
                    className={segmentItemClass(cancelledFilter === value)}
                    onClick={() => { setCancelledFilter(value); setPage(1); }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}
        />
      )}
    >
      <StandardDataTable
        accessibleLabel="내 예약 목록"
        columns={columns}
        data={rows}
        keyField="rsvtSn"
        loading={mine.isPending || recovering}
        refreshing={mine.isPlaceholderData && mine.isFetching}
        error={mine.isError ? mine.error : null}
        onRetry={() => { void mine.refetch(); }}
        emptyMessage={emptyMessage}
        pagination={{
          currentPage: page,
          totalPages: Math.ceil(total / pageUnit),
          onPageChange: setPage,
          pageSize: pageUnit,
          onPageSizeChange: (size) => { updateListState({ pageUnit: size }); setPage(1); },
        }}
      />
      {!mine.isPending && !recovering && !mine.isError && !isEmptyRefreshing && rows.length === 0 && (Boolean(keyword.trim()) || hasExtraFilter) && (
        <EmptyRecoveryBar
          actions={recoveryActions}
          onResetAll={handleReset}
          focusTargetRef={keywordInputRef}
        />
      )}
      {openSn !== null && <ReservationDetailDialog key={openSn} rsvtSn={openSn} onClose={() => setOpenSn(null)} />}
    </WorkListPage>
  );
}
