'use client';

import { useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCcw, RotateCcw } from 'lucide-react';
import { WorkListPage } from '@/app/components/patterns/work-list-page';
import { StandardDataTable, type Column } from '@/app/components/ui/standard-data-table';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { useToast } from '@/app/components/ui/toast';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { hasDeliveryChannel } from '@/lib/delivery-channels';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import { toSeoulDisplayDateTime } from '@/lib/format-date';
import { pickAllowedParams } from '@/lib/navigation/allowlist-params';
import { parsePositivePage } from '@/lib/navigation/url-state-values';
import { operationsRecordAdminService, type DurableJobStatus } from '@/services/foundation/system/OperationsRecordAdminService';

// 첫 선택지가 기본 쪽 크기다 — 비어 있지 않은 목록임을 타입으로 둔다.
const PAGE_SIZE_OPTIONS: [number, ...number[]] = [20, 50, 100];

const TYPE_LABELS: Record<string, string> = {
  NOTIFICATION_DELIVERY: '알림 전달',
  FILE_DELETE: '첨부 파일 삭제',
  MAIL_DELIVERY: '메일 발송',
  SMS_DELIVERY: '문자 발송',
  SMS_EXHAUSTION_NOTICE: '문자 발송 중단 알림',
  SANCTION_EXTERNAL_NOTIFICATION: '결재 결과 문자·메일 요청',
};

const STATUS_LABELS: Record<string, string> = {
  PENDING: '대기',
  RETRY: '재시도 대기',
  RUNNING: '실행 중',
  SUCCEEDED: '완료',
  FAILED: '실패',
};

const DURABLE_JOBS_PARAM_KEYS = ['status', 'page'] as const;
const formatDateTime = (value?: string | null) => toSeoulDisplayDateTime(value);

/** 주소의 상태 값은 어휘 안의 것만 받는다 — 모르는 값으로 거르면 서버가 400 으로 거부한다. */
function parseStatusFilter(raw: string | null): string | undefined {
  return raw && Object.hasOwn(STATUS_LABELS, raw) ? raw : undefined;
}

/*
 * 화면 설명의 작업 예시와 재처리 한계. 알림·메일이 빠진 구성에는 그 작업이 없으므로 말하지 않는다 — 메일 문장은 메일이 있는 구성에서만
 * 마커 블록이 남는다(재사용 투영).
 */
const MAIL_RETRY_LIMIT: readonly string[] = [
  /* reusable-base:mail:start */
  '수신 주소를 지운 메일 발송은 다시 처리할 수 없어 메일 이력에서 새로 보내야 합니다.',
  /* reusable-base:mail:end */
];
const DURABLE_JOBS_DESCRIPTION = [
  `${hasDeliveryChannel('notification') ? '알림 전달·첨부 파일 삭제처럼' : '첨부 파일 삭제처럼'} 업무 처리 뒤에 이어지는 작업의 상태를 최신순으로 표시합니다.`,
  '여러 번 시도해도 실패한 작업은 다시 처리할 수 있습니다.',
  ...MAIL_RETRY_LIMIT,
].join(' ');

/**
 * 후속 작업 상태(2026-10-01 결정 19).
 *
 * 알림 전달·첨부 파일 삭제처럼 업무 처리 뒤에 이어지는 작업은 최대 8회까지 다시 시도하고, 그래도 실패하면
 * '실패' 로 멈춘다. 종전에는 그 실패를 볼 화면도 다시 처리할 방법도 없었다. 재처리는 실패한 작업만, 권한
 * DWORK_RETRY 가 있을 때만 할 수 있고 원장에 남는다. 작업 내용(본문·수신자)은 보이지 않는다.
 *
 * 재처리 단추는 서버의 `retryable` 판정으로만 보인다(2026-10-18). 메일 발송은 끝나면 암호화한 수신 주소를
 * 지우므로(ADR-0033) 실패해도 다시 처리할 수 없다 — 상태가 '실패' 라는 것만으로 단추를 두면 누를 때마다 거절된다.
 */
export default function DurableJobsClient() {
  const { user } = useAuth();
  const { toast } = useToast();
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const canRetry = canPermission(user, 'DWORK_RETRY');
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  // 상태 필터는 주소 파생값이다 — 관리자 홈의 '실패한 후속 작업' 신호가 ?status=FAILED 로 이 목록을 연다.
  const statusFilter = parseStatusFilter(searchParams.get('status'));
  const page = parsePositivePage(searchParams.get('page'));
  const [pageSize, setPageSize] = useState(PAGE_SIZE_OPTIONS[0]);
  const retryLockRef = useRef(false);
  const [pendingRetryId, setPendingRetryId] = useState<string | null>(null);

  const { data, isPending: isListPending, error, refetch, isPlaceholderData, isFetching } = useQuery({
    queryKey: ['admin-durable-jobs', statusFilter ?? 'ALL', page, pageSize],
    queryFn: () => operationsRecordAdminService.getDurableJobs(page, pageSize, statusFilter),
  });
  const total = data?.total ?? 0;

  const setPage = (nextPage: number) => {
    const params = pickAllowedParams(searchParams, DURABLE_JOBS_PARAM_KEYS);
    if (nextPage <= 1) params.delete('page');
    else params.set('page', String(nextPage));
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };

  const changeStatusFilter = (next: string) => {
    const params = new URLSearchParams();
    if (next) params.set('status', next);
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };

  const handleRetry = async (job: DurableJobStatus) => {
    if (!job.id || retryLockRef.current) return;
    retryLockRef.current = true;
    try {
      const notice = job.type === 'SMS_DELIVERY'
        ? ' 미시도 문자가 발송될 수 있습니다. 알림만 복구하려면 문자 발송 중단 알림 작업을 선택하세요.'
        : job.type === 'SMS_EXHAUSTION_NOTICE' ? ' 알림만 처리하며 문자를 다시 보내지 않습니다.' : '';
      const ok = await confirm({
        title: '후속 작업 다시 처리',
        message: `${TYPE_LABELS[job.type ?? ''] ?? job.type ?? '작업'} 작업(번호 ${job.id})을 처음부터 다시 시도합니다. 시도 횟수는 0으로 돌아갑니다.${notice}`,
        confirmText: '다시 처리',
      });
      if (!ok) return;
      setPendingRetryId(job.id);
      await operationsRecordAdminService.retryDurableJob(job.id);
      toast('작업을 다시 처리 대기로 돌렸습니다.', 'success');
      await queryClient.invalidateQueries({ queryKey: ['admin-durable-jobs'] });
    } catch (retryError: unknown) {
      toast(extractErrorMessage(retryError, '작업을 다시 처리하지 못했습니다.'), 'error');
    } finally {
      retryLockRef.current = false;
      setPendingRetryId(null);
    }
  };

  const columns: Column<DurableJobStatus>[] = [
    { header: '번호', accessor: (row) => <span className="font-mono text-xs tabular-nums">{row.id ?? '-'}</span>, className: 'w-24' },
    { header: '작업', accessor: (row) => (row.type ? TYPE_LABELS[row.type] ?? row.type : '-') },
    {
      header: '상태',
      accessor: (row) => (row.status === 'FAILED'
        ? <span className="rounded bg-destructive/10 px-1.5 py-0.5 text-xs font-semibold text-destructive-emphasis">실패</span>
        : (row.status ? STATUS_LABELS[row.status] ?? row.status : '-')),
      className: 'w-24',
    },
    { header: '시도 횟수', accessor: (row) => (row.attempts ?? '-'), className: 'w-20' },
    // 다음 시도는 처리를 기다리는 작업(대기·재시도 대기)에만 있다. 끝난 작업에도 마지막 예약 시각이 남지만 다시 돌지 않는다.
    { header: '다음 시도', accessor: (row) => <span className="font-mono text-xs tabular-nums">{row.status === 'PENDING' || row.status === 'RETRY' ? formatDateTime(row.availableAt) : '-'}</span>, className: 'w-44' },
    { header: '완료', accessor: (row) => <span className="font-mono text-xs tabular-nums">{formatDateTime(row.completedAt)}</span>, className: 'w-44' },
    ...(canRetry ? [{
      header: '처리',
      accessor: (row: DurableJobStatus) => (row.retryable === true ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="gap-1"
          disabled={pendingRetryId !== null}
          aria-busy={pendingRetryId === row.id || undefined}
          onClick={() => void handleRetry(row)}
        >
          <RotateCcw size={14} aria-hidden="true" /> 다시 처리
        </Button>
      ) : (row.status === 'FAILED'
        ? <span className="text-xs text-muted-foreground">새로 보내야 함</span>
        : null)),
      className: 'w-28',
    }] : []),
  ];

  return (
    <WorkListPage
      title="후속 작업 상태"
      description={DURABLE_JOBS_DESCRIPTION}
      breadcrumbItems={[{ label: '관리 센터' }, { label: '후속 작업 상태' }]}
      // 받은 값이 없거나 조회가 실패하면 총 건수는 0 이 아니라 '알 수 없음'이다.
      totalCount={error || data === undefined ? undefined : total}
      actions={
        <Button type="button" variant="outline" size="sm" aria-label="목록 새로고침" onClick={() => { void refetch(); }} disabled={isFetching}>
          <RefreshCcw size={16} aria-hidden="true" />
        </Button>
      }
      filter={
        <div className="min-w-48 space-y-1">
          <label htmlFor="durable-job-status-filter" className="text-[length:var(--font-size-body)] font-medium">
            처리 상태
          </label>
          <NativeSelect
            id="durable-job-status-filter"
            value={statusFilter ?? ''}
            onChange={(event) => changeStatusFilter(event.target.value)}
            className="w-full rounded-lg text-sm"
          >
            <option value="">전체 상태</option>
            {Object.entries(STATUS_LABELS).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </NativeSelect>
        </div>
      }
    >
      <StandardDataTable
        accessibleLabel="후속 작업 목록"
        columns={columns}
        data={data?.list ?? []}
        loading={isListPending}
        refreshing={isPlaceholderData && isFetching}
        error={error}
        onRetry={() => refetch()}
        emptyMessage={statusFilter ? `${STATUS_LABELS[statusFilter]} 상태인 후속 작업이 없습니다.` : '기록된 후속 작업이 없습니다.'}
        keyField="id"
        pagination={{
          currentPage: page,
          totalPages: Math.max(1, data?.totalPages ?? 1),
          onPageChange: setPage,
          pageSize,
          onPageSizeChange: (size: number) => { setPageSize(size); setPage(1); },
          pageSizeOptions: PAGE_SIZE_OPTIONS,
        }}
      />
    </WorkListPage>
  );
}
