'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { WorkListPage } from '@/app/components/patterns/work-list-page';
import { SEGMENT_LIST_CLASS, segmentItemClass } from '@/app/components/ui/segment-styles';
import { StandardDataTable, type Column } from '@/app/components/ui/standard-data-table';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { toSeoulDisplayDateTime } from '@/lib/format-date';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import {
  acceptAccessReview, accessReviewKeys, accessReviewService,
  type AccessReviewDetail, type AccessReviewStatus, type AccessReviewSummary, type AccessReviewType,
} from '@/services/foundation/system/AccessReviewAdminService';
import { StartAuthorizationReviewDialog } from './StartAuthorizationReviewDialog';
import { StartPrivacyReviewDialog } from './StartPrivacyReviewDialog';
import { REVIEW_STATUS_LABELS, REVIEW_TYPE_LABELS, remainingTargets, ReviewStatusBadge } from './access-review-text';

const FILTERS: readonly { value: '' | AccessReviewStatus; label: string }[] = [
  { value: '', label: '전체' }, { value: 'DOING', label: REVIEW_STATUS_LABELS.DOING }, { value: 'DONE', label: REVIEW_STATUS_LABELS.DONE },
  { value: 'RTRCN', label: REVIEW_STATUS_LABELS.RTRCN },
];
const LIST_DEFAULTS = { status: '', page: 1, size: 20 };
const moment = (value: string | null | undefined) => (value ? toSeoulDisplayDateTime(value).slice(0, 16) : '-');

/** 정기 점검의 목록. 개인정보 조회 점검은 그 기록을 볼 수 있는 사람에게만 서버가 싣는다. */
export default function AccessReviewsClient() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const canStart = canPermission(user, 'ACS_CHCK_UPDATE');
  const [starting, setStarting] = useState<AccessReviewType | null>(null);
  const [state, setState] = useSessionListState('access-reviews', LIST_DEFAULTS);
  const { page, size } = state;
  const status = FILTERS.find((filter) => filter.value === state.status)?.value ?? '';
  const reviews = useQuery({
    queryKey: [...accessReviewKeys.list, status, page, size],
    queryFn: () => accessReviewService.getReviews({ ...(status ? { status } : {}), page, size }),
    throwOnError: false,
  });
  const lastCompletions = useQuery({ queryKey: accessReviewKeys.lastCompletions, queryFn: () => accessReviewService.getLastCompletions(), throwOnError: false });
  const recovering = useQueryPageClamp({
    query: reviews, page, size, keyForPage: (next) => [...accessReviewKeys.list, status, next, size] as const, onPageChange: (next) => setState({ page: next }),
  });
  const total = reviews.data?.total ?? 0;
  // 볼 수 있는 종류가 곧 시작할 수 있는 종류다. 시스템 운영 그룹처럼 권한만으로 갈리지 않는 제외까지 서버가 판정한 결과다.
  const canStartPrivacy = canStart && Boolean(lastCompletions.data?.some((entry) => entry.type === 'PRIVACY'));

  const handleStarted = (review: AccessReviewDetail) => {
    acceptAccessReview(queryClient, review);
    router.push(`/admin/security/reviews/${review.summary.id}`);
  };

  const columns: Column<AccessReviewSummary>[] = [
    { header: '점검', className: 'min-w-[12rem]', accessor: (item) => (
      <Link href={`/admin/security/reviews/${item.id}`} className="font-medium text-foreground underline-offset-4 hover:underline wrap-anywhere">{item.name}</Link>
    ) },
    { header: '종류', className: 'w-40 break-keep', accessor: (item) => REVIEW_TYPE_LABELS[item.type] },
    { header: '상태', className: 'w-24', accessor: (item) => <ReviewStatusBadge status={item.status} /> },
    { header: '남은 줄', className: 'w-32', accessor: (item) => (
      <span className="tabular-nums">{item.status === 'DOING' ? `${remainingTargets(item)} / ${item.targets}` : `${item.targets}줄`}</span>
    ) },
    { header: '담당', className: 'w-40 wrap-anywhere', accessor: (item) => item.manager },
    { header: '시작', className: 'w-40', accessor: (item) => <span className="tabular-nums">{moment(item.startedAt)}</span> },
    { header: '끝난 때', className: 'w-40', accessor: (item) => <span className="tabular-nums">{moment(item.completedAt ?? item.cancelledAt)}</span> },
  ];

  return (
    <WorkListPage
      title="정기 점검"
      description="권한 배정과 개인정보 조회 기록을 때마다 점검하고, 완료한 점검을 증적으로 받습니다."
      breadcrumbItems={[{ label: '관리 센터' }, { label: '권한·보안' }, { label: '정기 점검' }]}
      totalCount={reviews.data === undefined ? undefined : total}
      actions={canStart && (
        <>
          <Button type="button" size="sm" onClick={() => setStarting('AUTHRT')}><Plus size={16} aria-hidden="true" /> 권한 점검 시작</Button>
          {canStartPrivacy && <Button type="button" size="sm" variant="outline" onClick={() => setStarting('PRIVACY')}><Plus size={16} aria-hidden="true" /> 개인정보 조회 점검 시작</Button>}
        </>
      )}
      scopeSettings={lastCompletions.data && (
        <dl aria-label="마지막 완료" className="flex flex-wrap gap-x-8 gap-y-1 text-sm">
          {lastCompletions.data.map((entry) => (
            <div key={entry.type} className="flex gap-2">
              <dt className="text-muted-foreground">마지막 {REVIEW_TYPE_LABELS[entry.type]} 완료</dt>
              <dd className="tabular-nums">{entry.completedAt ? moment(entry.completedAt) : '없음'}</dd>
            </div>
          ))}
        </dl>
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
        accessibleLabel="정기 점검 목록"
        columns={columns}
        data={reviews.data?.list ?? []}
        keyField="id"
        loading={reviews.isPending || recovering}
        error={reviews.isError ? reviews.error : null}
        onRetry={() => { void reviews.refetch(); }}
        emptyMessage={status ? '이 상태의 점검이 없습니다.' : '아직 시작한 점검이 없습니다.'}
        pagination={{
          currentPage: page,
          totalPages: Math.ceil(total / size),
          onPageChange: (next) => setState({ page: next }),
          pageSize: size,
          onPageSizeChange: (next) => setState({ size: next, page: 1 }),
        }}
      />
      {starting === 'AUTHRT' && <StartAuthorizationReviewDialog onClose={() => setStarting(null)} onStarted={handleStarted} />}
      {starting === 'PRIVACY' && <StartPrivacyReviewDialog onClose={() => setStarting(null)} onStarted={handleStarted} />}
    </WorkListPage>
  );
}
