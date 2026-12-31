'use client';

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Download } from 'lucide-react';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { LogExportReasonDialog } from '@/app/components/patterns/log-export-reason-dialog';
import { WorkListPage } from '@/app/components/patterns/work-list-page';
import { SEGMENT_LIST_CLASS, segmentItemClass } from '@/app/components/ui/segment-styles';
import { StandardDataTable, type Column } from '@/app/components/ui/standard-data-table';
import { useToast } from '@/app/components/ui/toast';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { canPermission } from '@/lib/auth/permissions';
import { toDisplayYmd, toSeoulDisplayDateTime } from '@/lib/format-date';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { useReturnToList } from '@/lib/navigation/use-return-to-list';
import { getHttpStatus } from '@/lib/query/list-query-defaults';
import { failureMessage } from '@/lib/safe-error-log';
import { saveBlob } from '@/lib/save-blob';
import {
  acceptAccessReview, accessReviewKeys, accessReviewService,
  type AccessReviewDecision, type AccessReviewDetail, type AccessReviewTarget,
} from '@/services/foundation/system/AccessReviewAdminService';
import { DECISION_LABELS, groupLabel, isSettled, REVIEW_TYPE_LABELS, remainingTargets, ReviewStatusBadge, targetName } from '../access-review-text';
import { decidedMessage, ReviewTextDialog, type ReviewTextTask } from './ReviewTextDialog';

const moment = (value: string | null | undefined) => (value ? toSeoulDisplayDateTime(value).slice(0, 16) : '기록 없음');

function DecisionCell({ target }: { target: AccessReviewTarget }) {
  if (!target.decision) return <span className="text-muted-foreground">판정 전</span>;
  return (
    <div className="space-y-1">
      <p className="flex flex-wrap items-center gap-1">
        <Badge variant={target.decision === 'CHECK' ? 'warning-soft' : 'outline'}>{DECISION_LABELS[target.decision]}</Badge>
        {target.self && <Badge variant="outline" size="sm">본인 판정</Badge>}
        {target.changed && <Badge variant="outline" size="sm">시작 뒤 바뀜</Badge>}
      </p>
      <p className="text-xs text-muted-foreground">{target.decidedBy} · <span className="tabular-nums">{moment(target.decidedAt)}</span></p>
      {target.reason && <p className="text-xs wrap-anywhere">{target.reason}</p>}
      {target.decision === 'CHECK' && <p className="text-xs wrap-anywhere">{target.action ? `조치: ${target.action}` : '조치를 적지 않았습니다.'}</p>}
    </div>
  );
}

function Person({ target }: { target: AccessReviewTarget }) {
  return (
    <div className="wrap-anywhere">
      <p className="font-medium">{targetName(target)}</p>
      <p className="text-xs text-muted-foreground">{[target.departmentName, target.userName && target.userStatus !== 'P' ? '쓸 수 없는 계정' : null].filter(Boolean).join(' · ')}</p>
    </div>
  );
}

const columnsFor = (privacy: boolean): Column<AccessReviewTarget>[] => [
  { header: '사람', className: 'min-w-[11rem]', accessor: (item) => <Person target={item} /> },
  ...(privacy ? [
    { header: '조회', className: 'w-20 text-right', accessor: (item) => <span className="tabular-nums">{item.views}</span> },
    { header: '내려받기', className: 'w-24 text-right', accessor: (item) => <span className="tabular-nums">{item.downloads}</span> },
    { header: '업무 시간 밖', className: 'w-28 text-right', accessor: (item) => <span className="tabular-nums">{item.outOfHours}</span> },
    { header: '구분 전', className: 'w-24 text-right', accessor: (item) => <span className="tabular-nums">{item.unclassified}</span> },
  ] satisfies Column<AccessReviewTarget>[] : [
    { header: '그룹', className: 'min-w-[8rem] wrap-anywhere', accessor: (item) => groupLabel(item.groupName, item.groupCode) },
    { header: '종료일', className: 'w-28', accessor: (item) => <span className="tabular-nums">{item.endYmd ? toDisplayYmd(item.endYmd) : '없음'}</span> },
    { header: '마지막 로그인', className: 'w-40', accessor: (item) => <span className="tabular-nums">{moment(item.lastLoginAt)}</span> },
  ] satisfies Column<AccessReviewTarget>[]),
  { header: '판정', className: 'min-w-[12rem]', accessor: (item) => <DecisionCell target={item} /> },
];

/** 정기 점검 하나. 시작한 때의 사본을 보고 줄마다 판정한다. */
export default function AccessReviewClient({ id }: { id: number }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { user } = useAuth();
  const returnToList = useReturnToList({ fallback: '/admin/security/reviews', origins: ['/admin/security/reviews'] });
  const [onlyRemaining, setOnlyRemaining] = useState(true);
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(50);
  /** 글을 받는 창. 연 때의 점검을 함께 둔다 — 그사이 바뀐 점검에 옛 선택을 저장하지 않는다. */
  const [opened, setOpened] = useState<{ task: ReviewTextTask; review: AccessReviewDetail } | null>(null);
  const [exporting, setExporting] = useState(false);
  const deciding = useSingleFlight();
  const detail = useQuery({ queryKey: accessReviewKeys.detail(id), queryFn: () => accessReviewService.get(id), throwOnError: false });
  const review = detail.data;
  const open = review?.summary.status === 'DOING';
  const pending = open && onlyRemaining;
  // 버전이 바뀌면 줄도 새로 읽는다. 앞 버전의 줄을 보고 고른 판정이 새 버전으로 저장되지 않게 한다.
  const targetsKey = [...accessReviewKeys.targets(id), review?.version, pending, keyword, size] as const;
  const targets = useQuery({
    queryKey: [...accessReviewKeys.targets(id), review?.version, pending, keyword, size, page],
    queryFn: () => accessReviewService.getTargets(id, { pending, ...(keyword ? { keyword } : {}), page, size }),
    enabled: review !== undefined,
    throwOnError: false,
  });
  const recovering = useQueryPageClamp({ query: targets, page, size, keyForPage: (next) => [...targetsKey, next] as const, onPageChange: setPage });

  if (detail.isError && (!review || getHttpStatus(detail.error) === 404 || getHttpStatus(detail.error) === 403)) {
    const status = getHttpStatus(detail.error);
    const missing = status === 404;
    const forbidden = status === 403;
    return (
      <div className="space-y-4 p-10 text-center">
        <h1 className="text-base font-semibold">
          {missing ? '점검을 볼 수 없습니다.' : forbidden ? '점검을 볼 권한이 없습니다.' : '점검을 불러오지 못했습니다.'}
        </h1>
        <p className="text-sm text-muted-foreground">
          {missing ? '없는 점검이거나, 볼 수 없는 종류의 점검입니다.' : forbidden ? '접근 권한이 없거나 변경되었습니다.' : '잠시 뒤 다시 시도해 주세요.'}
        </p>
        <div className="flex justify-center gap-2">
          {!missing && !forbidden && <Button type="button" variant="outline" disabled={detail.isFetching} onClick={() => { void detail.refetch(); }}>다시 불러오기</Button>}
          <Button type="button" variant="outline" onClick={returnToList}>목록으로</Button>
        </div>
      </div>
    );
  }
  if (!review) {
    return (
      <div className="space-y-4 p-6 md:p-10" role="status">
        <h1 className="sr-only">점검을 불러오는 중입니다</h1>
        <div className="h-8 w-64 animate-pulse rounded bg-muted" />
        <div className="h-48 animate-pulse rounded bg-muted" />
      </div>
    );
  }

  const { summary } = review;
  const privacy = summary.type === 'PRIVACY';
  const canChange = open && canPermission(user, 'ACS_CHCK_UPDATE');
  const canRevoke = canPermission(user, 'AUTHRT_READ') && canPermission(user, 'AUTHRT_ASSIGN');
  const canExport = summary.status === 'DONE' && (!privacy || canPermission(user, 'PRIVACY_EXPORT'));
  const remaining = remainingTargets(summary);

  const handleSaved = (next: AccessReviewDetail, message: string) => {
    acceptAccessReview(queryClient, next);
    toast(message, 'success');
    setOpened(null);
  };
  /** 화면을 다시 읽어 앞선 사람의 저장을 보인다. */
  const handleFailed = (error: unknown) => {
    toast(failureMessage(error, '저장하지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
    void queryClient.invalidateQueries({ queryKey: accessReviewKeys.detail(id) });
    void queryClient.invalidateQueries({ queryKey: accessReviewKeys.targets(id) });
  };

  const openTask = (task: ReviewTextTask) => setOpened({ task, review });
  const decide = (decision: AccessReviewDecision, chosen: AccessReviewTarget[]) => {
    const selected = chosen.filter((target) => !isSettled(target));
    if (selected.length === 0) {
      toast('이미 회수한 줄은 판정을 바꿀 수 없습니다.', 'info');
      return;
    }
    const changing = selected.some((target) => target.decision);
    if (changing || (decision !== 'KEEP' && decision !== 'CLEAR')) {
      openTask({ kind: 'decide', decision, targets: selected });
      return;
    }
    void deciding.run(async () => {
      try {
        handleSaved(await accessReviewService.decide(id, { version: review.version, targetIds: selected.map((target) => target.id), decision }),
          decidedMessage(selected.length, decision));
      } catch (error) {
        handleFailed(error);
      }
    });
  };

  const { counts } = summary;
  const facts: [string, string][] = [
    [privacy ? '기간' : '대상', summary.scope],
    [summary.status === 'DONE' ? '완료한 사람' : '시작한 사람', summary.manager],
    ['시작', moment(summary.startedAt)],
    ...(summary.completedAt ? [['완료', moment(summary.completedAt)] as [string, string]] : []),
    ...(summary.cancelledAt ? [['취소', moment(summary.cancelledAt)] as [string, string]] : []),
    ['판정', [`${summary.targets}줄`, ...(open ? [`남은 줄 ${remaining}`] : []),
      ...(privacy ? [`이상 없음 ${counts.clear}`, `확인 필요 ${counts.check}`] : [`유지 ${counts.keep}`, `회수 ${counts.revoke}`, `이미 회수됨 ${counts.gone}`]),
      ...(counts.self ? [`본인 판정 ${counts.self}`] : [])].join(' · ')],
    ...(review.opinion ? [['종합 의견', review.opinion] as [string, string]] : []),
    ...(review.cancelReason ? [['취소 사유', review.cancelReason] as [string, string]] : []),
    ...(review.hash ? [['확인값', review.hash] as [string, string]] : []),
  ];
  const total = targets.data?.total ?? 0;

  return (
    <WorkListPage
      title={summary.name}
      breadcrumbItems={[{ label: '관리 센터' }, { label: '권한·보안' }, { label: '정기 점검', href: '/admin/security/reviews' }, { label: '점검 상세' }]}
      totalCount={targets.data === undefined ? undefined : total}
      actions={(
        <>
          {canChange && <Button type="button" size="sm" disabled={remaining > 0} aria-describedby={remaining > 0 ? 'access-review-remaining' : undefined} onClick={() => openTask({ kind: 'complete' })}>점검 완료</Button>}
          {canChange && <Button type="button" size="sm" variant="outline" onClick={() => openTask({ kind: 'cancel' })}>점검 취소</Button>}
          {canExport && <Button type="button" size="sm" variant="outline" onClick={() => setExporting(true)}><Download size={16} aria-hidden="true" /> 증적 받기</Button>}
        </>
      )}
      scopeSettings={(
        <div className="space-y-3 rounded-md border border-border p-4 text-sm">
          <p className="flex flex-wrap items-center gap-2"><Badge variant="outline">{REVIEW_TYPE_LABELS[summary.type]}</Badge><ReviewStatusBadge status={summary.status} /></p>
          <dl className="grid gap-x-8 gap-y-3 lg:grid-cols-2">
            {facts.map(([label, value]) => (
              <div key={label} className="flex gap-3">
                <dt className="w-24 shrink-0 text-muted-foreground">{label}</dt>
                <dd className="min-w-0 whitespace-pre-wrap wrap-anywhere">{value}</dd>
              </div>
            ))}
          </dl>
          {canChange && remaining > 0 && <p id="access-review-remaining" className="text-muted-foreground">{`모든 줄을 판정하고 확인 필요마다 조치를 적으면 완료할 수 있습니다. ${remaining}줄이 남았습니다.`}</p>}
          {privacy && (
            <p className="text-muted-foreground">
              개인정보를 담은 응답을 준비한 때의 기록입니다. 상대가 받았는지는 알 수 없고 거절된 시도는 들어 있지 않습니다. 업무 시간 밖은 토·일요일과 평일 20시부터 다음 날 7시까지이며 공휴일은 가리지 못합니다.
            </p>
          )}
          {canChange && !privacy && !canRevoke && <p className="text-muted-foreground">권한을 회수하려면 권한 조회와 권한 그룹 배정 권한이 있어야 합니다. 회수할 줄은 그 권한이 있는 사람에게 부탁하세요.</p>}
        </div>
      )}
      filter={<KeywordFilter label="줄 찾기" placeholder={privacy ? '이름, 로그인 ID, 부서' : '이름, 로그인 ID, 부서, 그룹'} value={keyword} clearable
        onSearch={(next) => { setKeyword(next.trim()); setPage(1); }} />}
      toolbarActions={open && (
        <div role="group" aria-label="보기" className={SEGMENT_LIST_CLASS}>
          {([[true, '남은 줄'], [false, '전체']] as const).map(([value, label]) => (
            <button key={label} type="button" aria-pressed={onlyRemaining === value} className={segmentItemClass(onlyRemaining === value)}
              onClick={() => { setOnlyRemaining(value); setPage(1); }}>{label}</button>
          ))}
        </div>
      )}
    >
      <StandardDataTable
        accessibleLabel="점검할 줄"
        columns={[...columnsFor(privacy), ...(canChange && privacy ? [{ header: '조치', className: 'w-24 text-right', accessor: (item) => item.decision === 'CHECK' && (
          <Button type="button" variant="ghost" size="sm" disabled={targets.isPlaceholderData} onClick={() => openTask({ kind: 'action', target: item })}><span className="sr-only">{targetName(item)}</span> {item.action ? '조치 수정' : '조치 적기'}</Button>
        ) } satisfies Column<AccessReviewTarget>] : [])]}
        data={targets.data?.list ?? []}
        keyField="id"
        loading={targets.isPending || recovering}
        error={targets.isError ? targets.error : null}
        onRetry={() => { void targets.refetch(); }}
        emptyMessage={emptyResultMessage(keyword, pending && summary.targets > 0 ? '남은 줄이 없습니다. 점검을 완료할 수 있습니다.' : privacy ? '이 기간에 개인정보를 조회한 기록이 없습니다.' : '점검할 줄이 없습니다.')}
        enableSelection={canChange && !targets.isPlaceholderData}
        selectionLabel={(item) => `${targetName(item)}${item.groupCode ? ` ${groupLabel(item.groupName, item.groupCode)}` : ''} 선택`}
        selectionScope={`${review.version}/${pending}`}
        bulkActions={!canChange ? [] : privacy ? [
          { label: '이상 없음', disabled: deciding.pending, onClick: (items) => decide('CLEAR', items) },
          { label: '확인 필요', variant: 'outline', disabled: deciding.pending, onClick: (items) => decide('CHECK', items) },
        ] : [
          { label: '유지', disabled: deciding.pending, onClick: (items) => decide('KEEP', items) },
          ...(canRevoke ? [{ label: '회수', variant: 'destructive' as const, disabled: deciding.pending, onClick: (items: AccessReviewTarget[]) => decide('REVOKE', items) }] : []),
        ]}
        pagination={{
          currentPage: page, totalPages: Math.ceil(total / size), onPageChange: setPage,
          pageSize: size, onPageSizeChange: (next) => { setSize(next); setPage(1); },
        }}
      />

      <Button type="button" variant="ghost" onClick={returnToList}><ArrowLeft size={16} aria-hidden="true" /> 목록으로</Button>

      {opened && <ReviewTextDialog {...opened} stale={opened.review.version !== review.version} onClose={() => setOpened(null)} onSaved={handleSaved} onFailed={handleFailed} />}
      <LogExportReasonDialog isOpen={exporting} onClose={() => setExporting(false)} title="점검 증적 받기"
        description="점검 결과와 모든 줄을 xlsx 파일로 내려받습니다. 받는 사유는 감사 원장에 남습니다."
        onConfirm={async (reason) => { saveBlob(await accessReviewService.exportEvidence(id, reason), `access-review-${id}.xlsx`); }} />
    </WorkListPage>
  );
}
