'use client';

import { useId, useRef, useState, type FormEvent } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Download, RefreshCcw } from 'lucide-react';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { EmptyRecoveryBar, type EmptyRecoveryAction } from '@/app/components/patterns/empty-recovery-bar';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { PeriodFilter, EMPTY_PERIOD, hasAppliedPeriod, type PeriodValue } from '@/app/components/patterns/period-filter';
import { MAX_EXPORT_ROWS } from '@/app/components/patterns/full-result-export';
import {
  EXPORT_REASON_MAX,
  EXPORT_REASON_MIN,
  normalizeExportReason,
} from '@/app/components/patterns/log-export-reason-dialog';
import { StandardDataTable, type Column, type ServerSortState } from '@/app/components/ui/standard-data-table';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { useToast } from '@/app/components/ui/toast';
import { Button } from '@/components/ui/button';
import { FormErrorSummary } from '@/components/ui/form';
import { FilterSelect } from '@/app/components/patterns/filter-select';
import { Textarea } from '@/components/ui/textarea';
import { extractFieldErrors } from '@/app/actions/actionUtils';
import { useManualFormValidation } from '@/hooks/useManualFormValidation';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { toSeoulDisplayDateTime } from '@/lib/format-date';
import { pickAllowedParams } from '@/lib/navigation/allowlist-params';
import { parsePositivePage } from '@/lib/navigation/url-state-values';
import { failureMessage } from '@/lib/safe-error-log';
import { z } from 'zod';
import {
  operationsRecordAdminService,
  type AuditJournalEntry,
  type AuditJournalSortBy,
  type AuditJournalSortDir,
  type AuditJournalStage,
} from '@/services/foundation/system/OperationsRecordAdminService';

// 첫 선택지가 기본 쪽 크기다 — 비어 있지 않은 목록임을 타입으로 둔다.
const PAGE_SIZE_OPTIONS: [number, ...number[]] = [20, 50, 100];

export { EXPORT_REASON_MAX, EXPORT_REASON_MIN, normalizeExportReason };

/** 원장의 단계 이름을 사람이 읽는 말로 옮긴다. 모르는 값은 원문으로 보인다. */
const STAGE_LABELS: Record<AuditJournalStage, string> = {
  ATTEMPTED: '시도',
  PREPARED: '응답 준비',
  COMMITTED: '반영',
  SUCCEEDED: '성공',
  FAILED: '실패',
  DENIED: '거부',
  INTERRUPTED: '중단',
  NOT_MODIFIED: '변경 없음',
};

const AUDIT_STAGE_OPTIONS = Object.entries(STAGE_LABELS) as Array<[AuditJournalStage, string]>;
const isAuditJournalStage = (value: string): value is AuditJournalStage => value in STAGE_LABELS;
const isAuditJournalSortBy = (value: string): value is AuditJournalSortBy => value === 'adtDt' || value === 'logSn';
const isAuditJournalSortDir = (value: string): value is AuditJournalSortDir => value === 'asc' || value === 'desc';

const AUDIT_PARAM_KEYS = ['page'] as const;
const formatDateTime = (value?: string | null) => toSeoulDisplayDateTime(value);


const EXPORT_REASON_MESSAGE = `사유를 ${EXPORT_REASON_MIN}~${EXPORT_REASON_MAX}자로 입력하세요.`;
/**
 * 내보내기 사유 — 요청 본문 DTO 가 아니라 내보내기 연산의 query 값이라 생성 zod 스키마가 없다. MFA 코드 폼처럼
 * 로컬 strict 스키마로 두고, 서버와 같은 정규화 뒤 길이를 본다. 서버 감사 경계가 최종 판정자다.
 */
const exportReasonSchema = z.strictObject({
  reason: z.string().transform(normalizeExportReason)
    .pipe(z.string().min(EXPORT_REASON_MIN, EXPORT_REASON_MESSAGE).max(EXPORT_REASON_MAX, EXPORT_REASON_MESSAGE)),
});
const EXPORT_LABELS = { reason: '내보내기 사유' };
/** 서버의 Content-Disposition 과 같은 이름 — 인증 요청으로 받은 파일은 브라우저가 이름을 모른다. */
const EXPORT_FILE_NAME = 'audit-journal.xlsx';

function saveBlobAs(blob: Blob, fileName: string) {
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // 클릭 직후 회수하면 저장이 시작되기 전에 주소가 사라질 수 있어 다음 차례로 미룬다.
  setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
}

/**
 * 민감 작업 감사 원장(2026-10-01 결정 19).
 *
 * 비밀번호 초기화·권한 변경·개인정보 조회처럼 민감한 작업은 요청마다 원장에 단계별로 남는다. 종전에는 읽을
 * 화면이 없어 DB 를 직접 열어야 했다. 열람 권한(ADT_LOG_READ)은 기본 그룹에 없고, 이 화면을 연 것도 원장에
 * 남는다.
 *
 * 작업 종류는 원장에 실제로 남은 작업 이름이다. 내보내기는 목록과 같은 조건(행위자·작업·단계·기간)으로 서버가
 * 전량을 xlsx 로 만든다 — 사유가 필수이고, 내보내기와 사유가 원장에 남는다. 권한은 열람과 같은 ADT_LOG_READ 다.
 * 사유 폼은 표준 폼 검증(zod·첫 오류 초점·제출 잠금)을 따르고, 파일은 인증 요청으로 받아 서버 거부를 폼이 그대로
 * 말한다(입력한 사유는 남는다).
 */
export default function AuditJournalClient() {
  const { toast } = useToast();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const operationId = useId();
  const stageId = useId();
  const reasonId = useId();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const page = parsePositivePage(searchParams.get('page'));
  const setPage = (nextPage: number) => {
    const params = pickAllowedParams(searchParams, AUDIT_PARAM_KEYS);
    if (nextPage <= 1) params.delete('page');
    else params.set('page', String(nextPage));
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };
  // 행위자·작업·단계·기간은 민감 조회 조건이라 저장하지 않고 비개인정보 보기 설정(쪽 크기·정렬)만 세션에 유지한다.
  const [listState, updateListState] = useSessionListState('system-logs-audit', {
    size: PAGE_SIZE_OPTIONS[0],
    sortBy: '' as '' | AuditJournalSortBy,
    sortDir: '' as '' | AuditJournalSortDir,
  });
  const pageSize = PAGE_SIZE_OPTIONS.includes(listState.size) ? listState.size : PAGE_SIZE_OPTIONS[0];
  const sortBy: '' | AuditJournalSortBy = isAuditJournalSortBy(listState.sortBy) ? listState.sortBy : '';
  const sortDir: '' | AuditJournalSortDir = sortBy && isAuditJournalSortDir(listState.sortDir) ? listState.sortDir : '';
  const [actorId, setActorId] = useState('');
  const [operation, setOperation] = useState('');
  const [stage, setStage] = useState<'' | AuditJournalStage>('');
  const [period, setPeriod] = useState<PeriodValue>(EMPTY_PERIOD);
  const [resetToken, setResetToken] = useState(0);
  const [pendingResetFilterKey, setPendingResetFilterKey] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const pendingExportRef = useRef(false);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const exportValidation = useManualFormValidation(exportReasonSchema, {
    labels: EXPORT_LABELS,
    focusTargets: { reason: () => reasonRef.current },
  });
  const appliedPeriod = period.from && period.to ? { fromDate: period.from, toDate: period.to } : {};
  const makeFilterKey = (
    nextActorId: string,
    nextOperation: string,
    nextStage: '' | AuditJournalStage,
    nextPeriod: PeriodValue,
    nextSize: number,
    nextSortBy: '' | AuditJournalSortBy,
    nextSortDir: '' | AuditJournalSortDir,
  ) => JSON.stringify([
    nextActorId,
    nextOperation,
    nextStage,
    nextPeriod.from && nextPeriod.to ? nextPeriod.from : '',
    nextPeriod.from && nextPeriod.to ? nextPeriod.to : '',
    nextSize,
    nextSortBy,
    nextSortBy ? nextSortDir : '',
  ]);
  const filterKey = makeFilterKey(actorId, operation, stage, period, pageSize, sortBy, sortDir);
  if (page === 1 && pendingResetFilterKey !== null) {
    setPendingResetFilterKey(null);
  }
  const resetToPageOne = (nextFilterKey: string) => {
    if (page > 1) {
      setPendingResetFilterKey(nextFilterKey);
      setPage(1);
    }
  };
  const awaitingPageReset = page > 1 && pendingResetFilterKey === filterKey;

  const auditQuery = useQuery({
    queryKey: [
      'admin-audit-journal',
      page,
      pageSize,
      actorId,
      operation,
      stage,
      appliedPeriod.fromDate ?? '',
      appliedPeriod.toDate ?? '',
      sortBy,
      sortDir,
    ],
    queryFn: () => operationsRecordAdminService.getAuditJournal({
      actorId,
      ...(operation ? { operation } : {}),
      ...(stage ? { stage } : {}),
      ...appliedPeriod,
      ...(sortBy ? { sortBy } : {}),
      ...(sortBy && sortDir ? { sortDir } : {}),
      page,
      size: pageSize,
    }),
    enabled: !awaitingPageReset,
  });
  const { data, isPending: isListPending, error, refetch, isPlaceholderData, isFetching } = auditQuery;
  const isClamping = useQueryPageClamp({
    query: auditQuery,
    page,
    size: pageSize,
    enabled: !awaitingPageReset,
    keyForPage: (p) => [
      'admin-audit-journal',
      p,
      pageSize,
      actorId,
      operation,
      stage,
      appliedPeriod.fromDate ?? '',
      appliedPeriod.toDate ?? '',
      sortBy,
      sortDir,
    ],
    onPageChange: (nextPage) => {
      setPendingResetFilterKey(null);
      setPage(nextPage);
    },
  });
  if (isClamping && pendingResetFilterKey !== null) {
    setPendingResetFilterKey(null);
  }
  const { data: operations = [] } = useQuery({
    queryKey: ['admin-audit-journal-operations'],
    queryFn: () => operationsRecordAdminService.getAuditJournalOperations(),
  });
  const total = data?.total ?? 0;
  // 고른 값이 원장에서 사라져도(보존 정리) 선택지에서 빠지지 않게 지금 값을 남긴다.
  const operationOptions = operation && !operations.includes(operation) ? [operation, ...operations] : operations;
  const hasActiveFilter = Boolean(actorId || operation || stage || hasAppliedPeriod(period));
  const emptyMessage = actorId
    ? emptyResultMessage(actorId, '')
    : operation || stage || hasAppliedPeriod(period)
      ? '선택한 조건에 해당하는 기록이 없습니다. 조건을 넓히거나 초기화해 보세요.'
      : '기록된 민감 작업이 없습니다.';

  const handleResetAll = () => {
    setActorId('');
    setOperation('');
    setStage('');
    setPeriod(EMPTY_PERIOD);
    setResetToken((token) => token + 1);
    resetToPageOne(makeFilterKey('', '', '', EMPTY_PERIOD, pageSize, sortBy, sortDir));
  };

  const handleSortChange = (next: ServerSortState) => {
    const nextSortBy: '' | AuditJournalSortBy = next.sortBy && isAuditJournalSortBy(next.sortBy) ? next.sortBy : '';
    const nextSortDir: '' | AuditJournalSortDir = nextSortBy && next.sortDir && isAuditJournalSortDir(next.sortDir)
      ? next.sortDir
      : '';
    updateListState({ sortBy: nextSortBy, sortDir: nextSortDir });
    resetToPageOne(makeFilterKey(actorId, operation, stage, period, pageSize, nextSortBy, nextSortDir));
  };

  const activeFilters: ActiveFilterChip[] = [
    ...(actorId ? [{
      id: 'actorId',
      label: `행위자: ${actorId}`,
      onClear: () => {
        setActorId('');
        setResetToken((token) => token + 1);
        resetToPageOne(makeFilterKey('', operation, stage, period, pageSize, sortBy, sortDir));
      },
    }] : []),
    ...(operation ? [{
      id: 'operation',
      label: `작업 종류: ${operation}`,
      onClear: () => {
        setOperation('');
        resetToPageOne(makeFilterKey(actorId, '', stage, period, pageSize, sortBy, sortDir));
      },
    }] : []),
    ...(stage ? [{
      id: 'stage',
      label: `단계: ${STAGE_LABELS[stage]}`,
      onClear: () => {
        setStage('');
        resetToPageOne(makeFilterKey(actorId, operation, '', period, pageSize, sortBy, sortDir));
      },
    }] : []),
    ...(hasAppliedPeriod(period) ? [{
      id: 'period',
      label: `기간: ${period.from} ~ ${period.to}`,
      onClear: () => {
        setPeriod(EMPTY_PERIOD);
        resetToPageOne(makeFilterKey(actorId, operation, stage, EMPTY_PERIOD, pageSize, sortBy, sortDir));
      },
    }] : []),
  ];

  const recoveryActions: EmptyRecoveryAction[] = [
    ...(operation ? [{
      id: 'clear-operation',
      label: '전체 작업으로 보기',
      onClick: () => {
        setOperation('');
        resetToPageOne(makeFilterKey(actorId, '', stage, period, pageSize, sortBy, sortDir));
      },
    }] : []),
    ...(stage ? [{
      id: 'clear-stage',
      label: '전체 단계로 보기',
      onClick: () => {
        setStage('');
        resetToPageOne(makeFilterKey(actorId, operation, '', period, pageSize, sortBy, sortDir));
      },
    }] : []),
    ...(hasAppliedPeriod(period) ? [{
      id: 'clear-period',
      label: '기간 필터 해제',
      onClick: () => {
        setPeriod(EMPTY_PERIOD);
        resetToPageOne(makeFilterKey(actorId, operation, stage, EMPTY_PERIOD, pageSize, sortBy, sortDir));
      },
    }] : []),
  ];

  const columns: Column<AuditJournalEntry>[] = [
    {
      header: '일시',
      serverSortKey: 'adtDt',
      accessor: (row) => <span className="whitespace-nowrap font-mono text-xs tabular-nums">{formatDateTime(row.occurredAt)}</span>,
      className: 'whitespace-nowrap',
    },
    {
      header: '작업',
      className: 'max-w-[13.5rem]',
      // 설명은 사람이 읽는 작업 이름(내보내기는 사유 포함)이고, 작업 이름은 조건 검색의 값이다.
      accessor: (row) => (
        <div className="flex min-w-0 flex-col gap-0.5">
          {row.description ? <span className="break-keep text-xs leading-snug text-foreground">{row.description}</span> : null}
          <code className="break-all text-xs font-semibold text-muted-foreground">{row.operation ?? '-'}</code>
        </div>
      ),
    },
    { header: '단계', accessor: (row) => (row.stage && isAuditJournalStage(row.stage) ? STAGE_LABELS[row.stage] : row.stage ?? '-'), className: 'whitespace-nowrap' },
    { header: '행위자', accessor: (row) => row.actorId ?? '-', className: 'whitespace-nowrap text-xs' },
    {
      header: '대상',
      className: 'max-w-[7rem]',
      accessor: (row) => (
        <span className="block break-all font-mono text-xs tabular-nums">
          {row.targetId ?? '-'}
        </span>
      ),
    },
    { header: '접속 IP', accessor: (row) => <span className="whitespace-nowrap font-mono text-xs tabular-nums">{row.clientIp ?? '-'}</span>, className: 'whitespace-nowrap' },
    { header: '응답', accessor: (row) => (row.httpStatus ?? '-'), className: 'whitespace-nowrap tabular-nums text-xs' },
  ];

  const openExport = () => {
    if (total > MAX_EXPORT_ROWS) {
      toast(`전체 결과가 ${total.toLocaleString('ko-KR')}건으로 내보내기 상한(${MAX_EXPORT_ROWS.toLocaleString('ko-KR')}건)을 넘습니다. 조건이나 기간을 좁혀 다시 시도하세요.`, 'error');
      return;
    }
    setReason('');
    exportValidation.clearError('reason');
    setExportError('');
    setExportOpen(true);
  };

  const closeExport = () => {
    if (pendingExportRef.current) return;
    setExportOpen(false);
  };

  const submitExport = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pendingExportRef.current) return;
    const validated = exportValidation.validate({ reason });
    if (!validated) return;
    pendingExportRef.current = true;
    setExporting(true);
    setExportError('');
    try {
      // 화면에서 좁힌 조건과 같은 조건을 싣는다 — 다르면 파일과 화면이 어긋난다.
      const file = await operationsRecordAdminService.exportAuditJournal({
        ...(actorId ? { actorId } : {}),
        ...(operation ? { operation } : {}),
        ...(stage ? { stage } : {}),
        ...appliedPeriod,
        reason: validated.reason,
      });
      saveBlobAs(file, EXPORT_FILE_NAME);
      setExportOpen(false);
      toast('감사 원장을 내려받았습니다. 내보내기와 사유는 감사 원장에 남습니다.', 'success');
    } catch (failure) {
      const fieldErrors = extractFieldErrors(failure);
      if (fieldErrors) exportValidation.setFormErrors(fieldErrors);
      setExportError(`${failureMessage(failure, '감사 원장을 내보내지 못했습니다.')} 입력한 사유는 유지됩니다.`);
    } finally {
      pendingExportRef.current = false;
      setExporting(false);
    }
  };

  return (
    <WorkListPage
      title="민감 작업 감사 원장"
      description="비밀번호 초기화·권한 변경·개인정보 조회 같은 민감 작업을 요청 단계별로 표시합니다(기본은 최신순). 이 화면의 열람과 내보내기도 원장에 남습니다."
      breadcrumbItems={[{ label: '시스템관리' }, { label: '로그관리' }, { label: '민감 작업 감사 원장' }]}
      filterStateKey="system-logs-audit"
      activeFilters={activeFilters}
      // 받은 값이 없거나 조회가 실패하면 총 건수는 0 이 아니라 '알 수 없음'이다.
      totalCount={error || data === undefined ? undefined : total}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" size="sm" aria-label="목록 새로고침" onClick={() => { void refetch(); }} disabled={isFetching || awaitingPageReset}>
            <RefreshCcw size={16} aria-hidden="true" />
          </Button>
          {/* 받은 총 건수가 없으면(오프라인으로 멈춘 조회 포함) 상한 검사와 대화상자의 'N건' 이 0 으로 돌지 않게 잠근다. */}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="gap-2"
            onClick={openExport}
            disabled={Boolean(error) || data === undefined || isPlaceholderData || awaitingPageReset}
          >
            <Download size={16} aria-hidden="true" /> 전체 결과 내보내기
          </Button>
        </div>
      }
      filter={
        <KeywordFilter
          label="행위자 로그인 ID"
          placeholder="행위자 로그인 ID(일치)"
          searchHint="행위자의 로그인 ID와 정확히 일치하는 기록을 검색합니다. 최대 20자까지 입력할 수 있습니다."
          maxLength={20}
          value={actorId}
          resetToken={resetToken}
          inputRef={searchInputRef}
          clearable
          resetOnEscape
          showDraftNotice
          onSearch={(keyword) => {
            const nextActorId = keyword.trim();
            setActorId(nextActorId);
            resetToPageOne(makeFilterKey(nextActorId, operation, stage, period, pageSize, sortBy, sortDir));
          }}
          onReset={handleResetAll}
        >
          <FilterSelect
            label="작업 종류"
            className="max-w-[min(20rem,100%)]"
            id={operationId}
            value={operation}
            onChange={(event) => {
              const nextOperation = event.target.value;
              setOperation(nextOperation);
              resetToPageOne(makeFilterKey(actorId, nextOperation, stage, period, pageSize, sortBy, sortDir));
            }}
          >
            <option value="">전체 작업</option>
            {operationOptions.map((name) => <option key={name} value={name}>{name}</option>)}
          </FilterSelect>
          <FilterSelect
            label="단계"
            className="w-full sm:w-36"
            id={stageId}
            value={stage}
            onChange={(event) => {
              const raw = event.target.value;
              const nextStage: '' | AuditJournalStage = isAuditJournalStage(raw) ? raw : '';
              setStage(nextStage);
              resetToPageOne(makeFilterKey(actorId, operation, nextStage, period, pageSize, sortBy, sortDir));
            }}
          >
            <option value="">전체 단계</option>
            {AUDIT_STAGE_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </FilterSelect>
          <PeriodFilter
            label="기간(작업 일시)"
            value={period}
            onChange={(next) => {
              setPeriod(next);
              resetToPageOne(makeFilterKey(actorId, operation, stage, next, pageSize, sortBy, sortDir));
            }}
          />
        </KeywordFilter>
      }
    >
      <StandardDataTable
        accessibleLabel="민감 작업 감사 원장"
        columns={columns}
        data={data?.list ?? []}
        loading={isListPending || awaitingPageReset}
        refreshing={(isPlaceholderData && isFetching) || awaitingPageReset}
        error={error}
        onRetry={() => refetch()}
        emptyMessage={emptyMessage}
        keyField="id"
        serverSort={{
          sortBy: sortBy || undefined,
          sortDir: sortDir || undefined,
          onSortChange: handleSortChange,
        }}
        pagination={{
          currentPage: page,
          totalPages: Math.max(1, Math.ceil(total / pageSize)),
          onPageChange: (nextPage) => {
            setPendingResetFilterKey(null);
            setPage(nextPage);
          },
          pageSize,
          onPageSizeChange: (size: number) => {
            updateListState({ size });
            resetToPageOne(makeFilterKey(actorId, operation, stage, period, size, sortBy, sortDir));
          },
          pageSizeOptions: PAGE_SIZE_OPTIONS,
        }}
      />
      {!isListPending && !error && !isClamping && !awaitingPageReset && (data?.list ?? []).length === 0 && hasActiveFilter && (
        <EmptyRecoveryBar
          actions={recoveryActions}
          onResetAll={handleResetAll}
          focusTargetRef={searchInputRef}
          className="mt-3"
        />
      )}

      <StandardModal
        isOpen={exportOpen}
        onClose={closeExport}
        title="감사 원장 내보내기"
        maxWidth="lg"
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button type="button" variant="outline" onClick={closeExport} disabled={exporting}>취소</Button>
            <Button type="submit" form={`${reasonId}-export-form`} className="gap-2" disabled={exporting} aria-busy={exporting || undefined}>
              <Download size={16} aria-hidden="true" /> {exporting ? '내보내는 중…' : '내보내기'}
            </Button>
          </div>
        }
      >
        <form
          id={`${reasonId}-export-form`}
          noValidate
          aria-label="감사 원장 내보내기"
          className="space-y-3 pt-2"
          onSubmit={(event) => { void submitExport(event); }}
        >
          <FormErrorSummary errors={exportValidation.errors} labels={EXPORT_LABELS} onNavigate={exportValidation.focusError} />
          {exportError ? <p role="alert" className="text-sm text-destructive-emphasis">{exportError}</p> : null}
          <p className="text-sm text-muted-foreground">
            지금 조건에 맞는 {total.toLocaleString('ko-KR')}건을 xlsx 파일로 내려받습니다. 내보내기와 그 사유는 감사 원장에 남습니다.
          </p>
          <div className="space-y-1">
            <label htmlFor={reasonId} className="text-sm font-medium">내보내기 사유</label>
            <Textarea
              id={reasonId}
              ref={reasonRef}
              {...exportValidation.fieldProps('reason')}
              aria-describedby={[`${reasonId}-hint`, exportValidation.fieldProps('reason')['aria-describedby']].filter(Boolean).join(' ')}
              value={reason}
              maxLength={EXPORT_REASON_MAX}
              rows={3}
              disabled={exporting}
              onChange={(event) => { exportValidation.clearError('reason'); setReason(event.target.value); }}
            />
            <p id={`${reasonId}-hint`} className="text-xs text-muted-foreground">
              {EXPORT_REASON_MIN}~{EXPORT_REASON_MAX}자. 예: 월간 접속기록 점검. 사유는 원장에 그대로 남으므로 개인정보를 적지 마세요.
            </p>
            {exportValidation.errors.reason ? <p {...exportValidation.messageProps('reason')} className="text-xs font-bold text-destructive-emphasis" /> : null}
          </div>
        </form>
      </StandardModal>
    </WorkListPage>
  );
}
