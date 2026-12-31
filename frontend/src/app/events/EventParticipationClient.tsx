'use client';

import { useRef, useState } from 'react';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { operationKeys } from '@/queries/operation-keys';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, RefreshCcw, Users } from 'lucide-react';
import { PageHeader } from '@/app/components/layout/page-header';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { EmptyRecoveryBar } from '@/app/components/patterns/empty-recovery-bar';
import { Button } from '@/components/ui/button';
import { useToast } from '@/app/components/ui/toast';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import { toDisplayYmd } from '@/lib/format-date';
import { cn } from '@/lib/utils';
import { PagePagination } from '@/components/common/PagePagination';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { useKoreanToday } from '@/lib/hooks/use-korean-today';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import {
  EVENT_APPLICATION_STATUS_LABELS,
  eventParticipationService,
  type EventApplicationStatus,
  type OpenEvent,
} from '@/services/foundation/operation/eventParticipationService';

type EventScopeFilter = 'ALL' | 'OPEN' | 'MINE';

const openEventsKey = operationKeys.openEvents;
const PAGE_SIZE = 20;
const EVENTS_DEFAULTS = { keyword: '', scope: 'ALL', page: 1 };
const SCOPE_OPTIONS: ReadonlyArray<{ value: EventScopeFilter; label: string }> = [
  { value: 'ALL', label: '전체' },
  { value: 'OPEN', label: '신청 기간 중' },
  { value: 'MINE', label: '내 신청' },
];
const VALID_SCOPES = new Set<string>(SCOPE_OPTIONS.map((option) => option.value));

/**
 * 신청 기간 중에도 자리가 없을 수 있다. 단추의 활성 여부는 서버 판정을 따르고 자리 수는 마감 사유를 알릴 때 쓴다.
 */
export default function EventParticipationClient() {
  const { toast } = useToast();
  const askConfirm = useConfirm();
  const queryClient = useQueryClient();
  const requestFlight = useSingleFlight<number>();
  // 같은 프레임의 두 번 누름도 한 번만 보낸다 — 상태 갱신은 다음 렌더에야 보이므로 ref 로 먼저 잠근다.
  const [listState, updateListState] = useSessionListState('events-participation', EVENTS_DEFAULTS);
  const [resetToken, setResetToken] = useState(0);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const keyword = listState.keyword;
  const scope: EventScopeFilter = VALID_SCOPES.has(listState.scope) ? (listState.scope as EventScopeFilter) : 'ALL';
  const scopeParam = scope === 'ALL' ? undefined : scope;
  const page = Number.isSafeInteger(listState.page) && listState.page > 0 ? listState.page : 1;

  const today = useKoreanToday();
  const keyForPage = (next: number) => [...openEventsKey, next, keyword, scope, today] as const;
  const events = useQuery({
    queryKey: keyForPage(page),
    // 같은 검색어·범위·날짜의 쪽 이동에서만 이전 쪽과 페이지네이션 초점을 유지한다. 조건이나 날짜가 바뀌면 이전 결과를 즉시 지운다.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[3] === keyword
      && previousQuery?.queryKey[4] === scope
      && previousQuery?.queryKey[5] === today
        ? previous
        : undefined,
    queryFn: () => eventParticipationService.getOpenEvents({
      page,
      size: PAGE_SIZE,
      ...(keyword ? { keyword } : {}),
      ...(scopeParam ? { scope: scopeParam } : {}),
    }),
  });
  const recovering = useQueryPageClamp({
    query: events,
    page,
    size: PAGE_SIZE,
    keyForPage,
    onPageChange: (nextPage) => updateListState({ page: nextPage }),
  });
  const refresh = (_data: unknown, _error: unknown, evntSn: number) => Promise.all([
    queryClient.invalidateQueries({ queryKey: openEventsKey }),
    queryClient.invalidateQueries({ queryKey: operationKeys.eventsRoot }),
    queryClient.invalidateQueries({ queryKey: operationKeys.eventApplications(evntSn) }),
  ]);
  const apply = useMutation({ mutationFn: (evntSn: number) => eventParticipationService.apply(evntSn), onSettled: refresh });
  const cancel = useMutation({ mutationFn: (evntSn: number) => eventParticipationService.cancel(evntSn), onSettled: refresh });

  const handleResetAll = () => {
    setResetToken((token) => token + 1);
    updateListState({ keyword: '', scope: 'ALL', page: 1 });
  };
  const clearKeyword = () => {
    setResetToken((token) => token + 1);
    updateListState({ keyword: '', page: 1 });
  };
  const clearScope = () => {
    updateListState({ scope: 'ALL', page: 1 });
  };
  const hasActiveFilter = keyword !== '' || scope !== 'ALL';
  const recoveryActions = keyword !== '' && scope !== 'ALL'
    ? [
        { id: 'clear-keyword', label: '검색어 없이 찾기', onClick: clearKeyword },
        { id: 'all-scope', label: '전체 행사 보기', onClick: clearScope },
      ]
    : [];

  const run = async (event: OpenEvent, action: 'apply' | 'cancel') => {
    const { evntSn } = event;
    if (requestFlight.isRunning() || typeof evntSn !== 'number') return;
    const name = event.evntNm || '행사';
    await requestFlight.runFor(evntSn, async () => {
      if (action === 'cancel' && !(await askConfirm({
        title: '신청 취소', message: `‘${name}’ 참가 신청을 취소합니다. 마감 전이면 다시 신청할 수 있습니다.`,
        confirmText: '신청 취소', cancelText: '그대로 두기', variant: 'destructive',
      }).catch(() => false))) return;
      try {
        if (action === 'apply') await apply.mutateAsync(evntSn);
        else await cancel.mutateAsync(evntSn);
        toast(action === 'apply' ? `‘${name}’ 참가를 신청했습니다.` : `‘${name}’ 참가 신청을 취소했습니다.`, 'success');
      } catch (error) {
        toast(extractErrorMessage(error, action === 'apply' ? '신청하지 못했습니다. 다시 시도해 주세요.' : '취소하지 못했습니다. 다시 시도해 주세요.'), 'error');
      }
    });
  };

  const list = events.data?.list ?? [];
  const isListLoading = events.isPending || recovering;
  const showRecovery = !isListLoading && !events.isPlaceholderData && !events.isError
    && events.data !== undefined && list.length === 0 && hasActiveFilter;
  return (
    <div className="space-y-4">
      <PageHeader title="행사 참가" breadcrumbs={[{ label: '참여' }, { label: '행사 참가' }]} />
      <div className="rounded-md border border-border bg-card px-query-x py-query-y">
        <KeywordFilter
          label="행사명 · 내용"
          searchHint="행사명과 내용에서 대소문자 구분 없이 검색합니다."
          placeholder="행사명 또는 내용으로 검색"
          value={keyword}
          resetToken={resetToken}
          inputRef={searchInputRef}
          clearable
          resetOnEscape
          showDraftNotice
          leading={
            <div role="group" aria-label="행사 범위" className="flex flex-wrap items-center gap-1">
              {SCOPE_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={scope === option.value}
                  onClick={() => updateListState({ scope: option.value, page: 1 })}
                  className={cn(
                    'h-[var(--control-h)] whitespace-nowrap rounded-md border px-2.5 text-xs font-medium transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring',
                    scope === option.value
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground',
                  )}
                >
                  {option.label}
                </button>
              ))}
            </div>
          }
          onSearch={(next) => updateListState({ keyword: next, page: 1 })}
          onReset={handleResetAll}
        />
      </div>
      <p
        aria-live="polite"
        className={!isListLoading && !events.isError && events.data !== undefined
          ? 'text-[length:var(--font-size-body)] text-muted-foreground'
          : 'sr-only'}
      >
        {!isListLoading && !events.isError && events.data !== undefined && (
          <>총 <span className="font-bold text-foreground">{(events.data.total ?? 0).toLocaleString('ko-KR')}</span>건</>
        )}
      </p>
      {isListLoading ? (
        <p role="status" className="rounded-md border border-border bg-card p-6 text-sm text-muted-foreground">
          행사 목록을 불러오는 중입니다.
        </p>
      ) : events.isError ? (
        <div role="alert" className="space-y-2 rounded-md border border-destructive/30 p-4 text-sm">
          <p>행사 목록을 불러오지 못했습니다.</p>
          <Button type="button" variant="outline" onClick={() => void events.refetch()}><RefreshCcw aria-hidden="true" /> 다시 시도</Button>
        </div>
      ) : list.length === 0 ? (
        <div className="space-y-3">
          <p className="rounded-md border border-border p-6 text-sm text-muted-foreground">
            {hasActiveFilter
              ? emptyResultMessage(keyword, '선택한 조건에 맞는 행사가 없습니다.')
              : '표시할 행사가 없습니다.'}
          </p>
          {showRecovery && (
            <EmptyRecoveryBar
              focusTargetRef={searchInputRef}
              actions={recoveryActions}
              onResetAll={handleResetAll}
            />
          )}
        </div>
      ) : (
        <ul className="grid gap-4 md:grid-cols-2" aria-label="행사 목록">
          {list.map(event => {
            const status = event.myStatus as EventApplicationStatus | null | undefined;
            const holdsSeat = status === 'APPLIED' || status === 'APPROVED';
            const name = event.evntNm || '행사';
            const expandable = (event.evntCn?.length ?? 0) > 80;
            const expanded = expandedId === event.evntSn;
            const full = event.pscpNope != null && event.pscpNope > 0 && (event.seatsTaken ?? 0) >= event.pscpNope;
            const seats = event.pscpNope ? `${event.seatsTaken ?? 0}/${event.pscpNope}명` : `${event.seatsTaken ?? 0}명 신청 · 정원 없음`;
            return (
              <li key={event.evntSn} className="space-y-3 rounded-md border border-border bg-card p-4" aria-label={name}>
                <div className="space-y-1">
                  <h2 className="text-[length:var(--font-size-body)] font-semibold text-foreground">{name}</h2>
                  {event.evntCn && (
                    <div>
                      <p className={`${expandable && !expanded ? 'line-clamp-3 ' : ''}whitespace-pre-wrap wrap-anywhere text-sm text-muted-foreground`}>{event.evntCn}</p>
                      {expandable && (
                        <button type="button" aria-expanded={expanded} className="text-xs text-primary hover:underline" onClick={() => setExpandedId(expanded ? null : (event.evntSn ?? null))}>
                          {expanded ? '접기' : '상세 보기'}
                        </button>
                      )}
                    </div>
                  )}
                </div>
                <dl className="grid grid-cols-2 gap-2 text-sm">
                  <div><dt className="flex items-center gap-1 text-xs text-muted-foreground"><CalendarDays size={14} aria-hidden="true" /> 기간</dt><dd>{toDisplayYmd(event.evntBgngYmd)} ~ {toDisplayYmd(event.evntEndYmd)}</dd></div>
                  <div><dt className="flex items-center gap-1 text-xs text-muted-foreground"><Users size={14} aria-hidden="true" /> 자리</dt><dd>{seats}</dd></div>
                  <div><dt className="text-xs text-muted-foreground">신청 마감</dt><dd>{toDisplayYmd(event.aplyDdlnYmd)}</dd></div>
                  <div><dt className="text-xs text-muted-foreground">내 신청</dt><dd>{status ? EVENT_APPLICATION_STATUS_LABELS[status] : '신청 안 함'}</dd></div>
                </dl>
                <div className="flex justify-end gap-2">
                  {holdsSeat && event.cancellable === false ? (
                    // 취소는 시작일 당일까지다(서버 판정) — 누를 수 있게 두면 확인까지 거친 뒤에야 거절을 만난다.
                    <p className="text-sm text-muted-foreground">행사 시작일이 지나 신청을 취소할 수 없습니다.</p>
                  ) : holdsSeat ? (
                    <Button type="button" variant="outline" disabled={requestFlight.pendingKey !== null} aria-busy={requestFlight.pendingKey === event.evntSn || undefined}
                      onClick={() => void run(event, 'cancel')}>
                      <span className="sr-only">{name}</span>{' '}신청 취소
                    </Button>
                  ) : status === 'REJECTED' ? (
                    <p className="text-sm text-muted-foreground">
                      반려된 신청입니다. 행사 담당자{event.picNm ? `(${event.picNm})` : ''}에게 문의해 주세요.
                    </p>
                  ) : (
                    <Button type="button" disabled={requestFlight.pendingKey !== null || !event.acceptingApplications} aria-busy={requestFlight.pendingKey === event.evntSn || undefined}
                      onClick={() => void run(event, 'apply')}>
                      <span className="sr-only">{name}</span>{' '}{event.acceptingApplications ? '참가 신청' : full ? '정원 마감' : '신청 마감'}
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {!isListLoading && !events.isError && (
        <PagePagination total={events.data?.total ?? 0} page={page} size={PAGE_SIZE} onPageChange={(nextPage) => updateListState({ page: nextPage })} />
      )}
    </div>
  );
}
