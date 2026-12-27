'use client';

import { useCallback, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Plus, RefreshCcw, RotateCw, Search, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { PagePagination } from '@/components/common/PagePagination';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { EmptyRecoveryBar, type EmptyRecoveryAction } from '@/app/components/patterns/empty-recovery-bar';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { MasterDetailPage } from '@/app/components/patterns/master-detail-page';
import { useToast } from '@/app/components/ui/toast';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import { mailService, type SentMail, MAIL_SEND_RESULT } from '@/services/business/mail/MailService';
import { cn } from '@/lib/utils';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { mailHistoryKeys } from '@/queries/mail-keys';

const PAGE_SIZE = 20;

/**
 * 대기 중인 메일이 보이면 결과가 반영될 때까지 다시 읽는 간격과 기한. 발송 직후·재발송 직후부터 기한까지만 돈다 —
 * 오래 멈춘 대기 이력이 있는 페이지를 연 채 두어도 영원히 조회하지 않게 한다.
 */
const PENDING_POLL_MS = 5_000;
const PENDING_POLL_WINDOW_MS = 2 * 60_000;

type ResultFilter = '' | (typeof MAIL_SEND_RESULT)[keyof typeof MAIL_SEND_RESULT];
const RESULT_FILTER_LABEL: Record<Exclude<ResultFilter, ''>, string> = { F: '실패', P: '대기', S: '성공', U: '미확정' };

function sendResultBadge(code?: string) {
  switch (code) {
    case MAIL_SEND_RESULT.SUCCESS:
      return {
        label: '성공',
        className: 'border-success bg-success text-success-foreground',
      };
    case MAIL_SEND_RESULT.UNCONFIRMED:
      return {
        label: '미확정',
        className: 'border-warning bg-warning text-warning-foreground',
      };
    case MAIL_SEND_RESULT.PENDING:
      return {
        label: '대기',
        className: 'border-warning bg-warning text-warning-foreground',
      };
    case MAIL_SEND_RESULT.FAILURE:
      return {
        label: '실패',
        className: 'border-destructive bg-destructive text-destructive-foreground',
      };
    default:
      return {
        label: '알 수 없음',
        className: 'border-border bg-muted text-muted-foreground',
      };
  }
}

function SendResultBadge({ code }: { code?: string }) {
  const badge = sendResultBadge(code);

  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center rounded-md border px-2 py-0.5 text-xs font-semibold',
        badge.className,
      )}
    >
      {badge.label}
    </span>
  );
}

export default function MailHistoryHubClient() {
  const router = useRouter();
  const listId = useId();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const confirm = useConfirm();
  // [2026-10-01] 발송·삭제 버튼은 그 동작의 기능 권한으로 보인다. 이 화면은 조회 권한만으로 이력을 볼 수 있어,
  //   종전에는 신규 발송·다시 보내기·이력 삭제가 모두 보였고 누른 뒤에야 403 을 만났다. 서버 인가는 그대로 집행된다(H3).
  const { user } = useAuth();
  const canSendMail = canPermission(user, 'MAIL_SEND');
  const canDeleteMail = canPermission(user, 'MAIL_DELETE');
  const searchInputRef = useRef<HTMLInputElement>(null);
  const mailButtonRefs = useRef(new Map<number, HTMLButtonElement>());
  const deleteRequestRef = useRef(false);
  const resendRequestRef = useRef(false);
  const [draftKeyword, setDraftKeyword] = useState('');
  const [appliedKeyword, setAppliedKeyword] = useState('');
  const [draftField, setDraftField] = useState<'1' | '2' | '3'>('1');
  const [appliedField, setAppliedField] = useState<'1' | '2' | '3'>('1');
  const [page, setPage] = useState(1);
  const [selectedMailId, setSelectedMailId] = useState<number | null>(null);
  // 결과 필터는 즉시 적용해 실패한 메일을 바로 좁힌다. 검색어·검색 대상은 명시 제출(조회/Enter) 시 함께 반영한다.
  const [resultFilter, setResultFilter] = useState<ResultFilter>('');
  const isSearchDirty = draftKeyword.trim() !== appliedKeyword.trim() || draftField !== appliedField;
  // 대기 이력을 다시 읽는 기한. 화면을 연 때와 다시 보낸 때부터 잰다.
  const pollUntilRef = useRef<number | null>(null);

  const keyForPage = (next: number) => mailHistoryKeys.list(appliedField, appliedKeyword, resultFilter, next);
  const history = useQuery({
    queryKey: keyForPage(page),
    queryFn: () => mailService.getSentMails({
      page,
      size: PAGE_SIZE,
      searchKeyword: appliedKeyword,
      // 백엔드 SentMailRepositoryImpl 계약상 '1'은 제목, '2'는 본문(발신자 한정), '3'은 발신자 검색이다.
      searchCondition: appliedField,
      ...(resultFilter ? { resultCode: resultFilter } : {}),
    }),
    // [2026-10-01] 발송은 비동기라 보낸 직후의 이력은 '대기' 다. 대기가 보이면 기한 안에서 다시 읽어 결과를 반영한다 —
    //   종전에는 새로고침을 눌러야 성공·실패가 보였다.
    refetchInterval: (query) => {
      const list = query.state.data?.list ?? [];
      if (!list.some((mail) => mail.sndngResultCode === MAIL_SEND_RESULT.PENDING)) return false;
      const now = Date.now();
      if (pollUntilRef.current === null) pollUntilRef.current = now + PENDING_POLL_WINDOW_MS;
      return now < pollUntilRef.current ? PENDING_POLL_MS : false;
    },
  });

  const { data: mailData, isFetching, isError, refetch } = history;
  const mails: SentMail[] = mailData?.list ?? [];
  const totalCount = mailData?.total ?? 0;
  const selectedMail = mails.find((mail) => mail.emlDsptchSn === selectedMailId) ?? null;
  const hasVisibleSelection = selectedMail !== null;
  const pageSuccess = mails.filter((mail) => mail.sndngResultCode === MAIL_SEND_RESULT.SUCCESS).length;
  const pagePending = mails.filter((mail) => mail.sndngResultCode === MAIL_SEND_RESULT.PENDING).length;
  const pageUnconfirmed = mails.filter((mail) => mail.sndngResultCode === MAIL_SEND_RESULT.UNCONFIRMED).length;
  const pageFailure = mails.filter((mail) => mail.sndngResultCode === MAIL_SEND_RESULT.FAILURE).length;

  const deleteMutation = useMutation({
    mutationFn: (emlDsptchSn: number) => mailService.deleteMail(emlDsptchSn),
    onSuccess: (_data, emlDsptchSn) => {
      toast('메일 이력이 삭제되었습니다.', 'success');
      setSelectedMailId((current) => (current === emlDsptchSn ? null : current));
      searchInputRef.current?.focus();
      void queryClient.invalidateQueries({ queryKey: mailHistoryKeys.all });
    },
    onError: () => {
      toast('메일 삭제에 실패했습니다.', 'error');
    },
  });

  /*
   * 과거의 실패 기록에도 전송 결과 미확정 건이 있어 재발송은 항상 확인한다. 가능 여부는 서버가 판정해
   * resendable 로 알린다. 다시 보내는 동안과 삭제하는 동안은 서로를 잠근다 — 지우는 중인 이력을 다시 보내지 않는다.
   */
  const resendMutation = useMutation({
    mutationFn: (emlDsptchSn: number) => mailService.resendMail(emlDsptchSn),
    onSuccess: () => {
      toast('메일 재발송을 접수했습니다. 결과는 잠시 뒤 이 목록에 반영됩니다.', 'success');
      pollUntilRef.current = Date.now() + PENDING_POLL_WINDOW_MS;
      void queryClient.invalidateQueries({ queryKey: mailHistoryKeys.all });
    },
    onError: (error) => {
      toast(extractErrorMessage(error, '메일을 다시 보내지 못했습니다.'), 'error');
      void queryClient.invalidateQueries({ queryKey: mailHistoryKeys.all });
    },
  });

  const handleResend = useCallback(async (mail: SentMail) => {
    if (resendRequestRef.current || deleteRequestRef.current || resendMutation.isPending) return;
    resendRequestRef.current = true;
    try {
      const confirmed = await confirm({
        title: '메일 다시 보내기',
        message: '이미 전달된 메일일 수 있습니다. 중복 발송을 피하려면 수신 여부를 먼저 확인해 주세요. 다시 보내시겠습니까?',
        confirmText: '다시 보내기',
        cancelText: '취소',
      });
      if (confirmed) await resendMutation.mutateAsync(mail.emlDsptchSn);
    } catch {
      // useMutation.onError 가 사용자 피드백을 소유한다.
    } finally {
      resendRequestRef.current = false;
    }
  }, [confirm, resendMutation]);

  const handleDelete = useCallback(async (mail: SentMail) => {
    if (deleteRequestRef.current || resendRequestRef.current || deleteMutation.isPending) return;
    deleteRequestRef.current = true;
    try {
    const confirmed = await confirm({
      title: '메일 이력 삭제',
      message: `'${mail.sj}' 발송 이력을 삭제합니다. 삭제한 이력은 복구할 수 없습니다.`,
      confirmText: '삭제',
      variant: 'destructive',
    });

      if (!confirmed) return;
      await deleteMutation.mutateAsync(mail.emlDsptchSn);
    } catch {
      // useMutation.onError가 사용자 피드백을 소유한다. action boundary 밖으로 예외를 흘리지 않는다.
    } finally {
      deleteRequestRef.current = false;
    }
  }, [confirm, deleteMutation]);

  const handleSubmitSearch = () => {
    const trimmed = draftKeyword.trim();
    const unchanged = trimmed === appliedKeyword && draftField === appliedField && page === 1;
    setDraftKeyword(trimmed);
    setAppliedKeyword(trimmed);
    setAppliedField(draftField);
    setPage(1);
    setSelectedMailId(null);
    if (unchanged) {
      void refetch();
    }
  };

  const handleReset = () => {
    setDraftKeyword('');
    setAppliedKeyword('');
    setDraftField('1');
    setAppliedField('1');
    setResultFilter('');
    setPage(1);
    setSelectedMailId(null);
  };

  const handleResultFilterChange = (value: string) => {
    setResultFilter(value === 'F' || value === 'P' || value === 'S' || value === 'U' ? value : '');
    setPage(1);
    setSelectedMailId(null);
  };

  const handlePageChange = (nextPage: number) => {
    setPage(nextPage);
    setSelectedMailId(null);
  };

  const recoveryActions: EmptyRecoveryAction[] = [
    ...(resultFilter ? [{
      id: 'clear-result',
      label: '결과 전체 보기',
      onClick: () => handleResultFilterChange(''),
    }] : []),
    ...(appliedField !== '1' && appliedKeyword ? [{
      id: 'switch-title',
      label: '제목으로 검색',
      onClick: () => {
        setDraftField('1');
        setAppliedField('1');
        setPage(1);
        setSelectedMailId(null);
      },
    }] : []),
  ];

  const recovering = useQueryPageClamp({
    query: history, page, size: PAGE_SIZE, keyForPage, onPageChange: handlePageChange,
  });
  const isLoading = history.isPending || recovering;

  const closeDetail = () => {
    const currentId = selectedMailId;
    setSelectedMailId(null);
    if (currentId !== null) {
      mailButtonRefs.current.get(currentId)?.focus();
    }
  };

  const masterDescription = isError
    ? '발신 이력을 불러오지 못했습니다.'
    : isLoading || history.isPlaceholderData
      ? '발신 이력을 조회하고 있습니다.'
      : resultFilter
        ? `${RESULT_FILTER_LABEL[resultFilter]} ${totalCount.toLocaleString()}건`
        : `전체 ${totalCount.toLocaleString()}건 · 현재 페이지 성공 ${pageSuccess} · 대기 ${pagePending} · 실패 ${pageFailure} · 미확정 ${pageUnconfirmed}`;

  return (
    <MasterDetailPage
      title="메일 발신 이력 관리"
      description="발송 결과를 조회하고 선택한 메일의 전송 정보를 확인합니다."
      breadcrumbItems={[
        { label: '소통·지식' },
        { label: '메시지·연락처' },
        { label: '메일 발송 이력' },
      ]}
      actions={(
        <>
          <Button
            type="button"
            variant="outline"
            aria-label="발신 이력 새로고침"
            disabled={isFetching}
            onClick={() => { void refetch(); }}
          >
            <RefreshCcw aria-hidden="true" className={cn(isFetching && 'animate-spin')} />
            새로고침
          </Button>
          {canSendMail && (
          <Button
            type="button"
            onClick={() => router.push('/admin/collaboration/mail-send')}
          >
            <Plus aria-hidden="true" />
            신규 발송
          </Button>
          )}
        </>
      )}
      masterTitle="발신 이력"
      masterDescription={masterDescription}
      masterTools={(
        <div role="search" aria-label="메일 발신 이력 검색" className="w-full min-w-52 space-y-2">
          <div className="relative">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              ref={searchInputRef}
              aria-label="메일 검색"
              value={draftKeyword}
              onChange={(event) => setDraftKeyword(event.target.value)}
              onKeyDown={(event) => {
                if (event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                if (event.key === 'Enter') {
                  event.preventDefault();
                  handleSubmitSearch();
                } else if (event.key === 'Escape') {
                  event.preventDefault();
                  handleReset();
                }
              }}
              className={draftKeyword ? 'pl-9 pr-8' : 'pl-9'}
              placeholder={draftField === '3' ? '발신자 이름 검색' : draftField === '2' ? '본문 검색(내 발송 건만)' : '메일 제목 검색'}
            />
            {draftKeyword && (
              <button
                type="button"
                aria-label="검색어 지우기"
                onClick={() => {
                  setDraftKeyword('');
                  searchInputRef.current?.focus();
                }}
                className="absolute right-1.5 top-1/2 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
          {/* 발신자 칸에 이름이 저장되므로 발신자로도 찾는다. 이전 이력은 식별자가 남아 있어 이름으로 찾아지지 않는다. */}
          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect
              aria-label="검색 대상"
              value={draftField}
              onChange={(event) => setDraftField(event.target.value === '3' ? '3' : event.target.value === '2' ? '2' : '1')}
              className="h-[var(--control-h-sm)] px-2 text-xs"
            >
              <option value="1">제목</option>
              <option value="2">본문(내 발송 건만)</option>
              <option value="3">발신자</option>
            </NativeSelect>
            <NativeSelect
              aria-label="발송 결과"
              value={resultFilter}
              onChange={(event) => handleResultFilterChange(event.target.value)}
              className="h-[var(--control-h-sm)] px-2 text-xs"
            >
              <option value="">결과 전체</option>
              <option value="F">실패만</option>
              <option value="U">미확정만</option>
              <option value="P">대기만</option>
              <option value="S">성공만</option>
            </NativeSelect>
            <Button
              type="button"
              size="sm"
              aria-describedby={isSearchDirty ? 'mail-history-draft-notice' : undefined}
              onClick={handleSubmitSearch}
              className={isSearchDirty ? 'gap-1.5' : undefined}
            >
              {isSearchDirty && (
                <span
                  aria-hidden="true"
                  className="size-2 shrink-0 rounded-full bg-warning ring-1 ring-primary-foreground"
                />
              )}
              조회
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={handleReset}>
              초기화
            </Button>
          </div>
          <p
            id="mail-history-draft-notice"
            role="status"
            className={
              isSearchDirty
                ? 'flex items-center gap-1.5 rounded-md border border-warning/40 bg-warning/15 px-2.5 py-1.5 text-xs font-medium text-foreground'
                : 'sr-only'
            }
          >
            {isSearchDirty && (
              <>
                <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
                아직 적용하지 않은 조건이 있습니다. 조회를 눌러 주세요.
              </>
            )}
          </p>
        </div>
      )}
      master={(
        <div className="space-y-3">
          {isLoading ? (
            <div role="status" className="rounded-md border border-border bg-muted/30 p-4 text-sm text-muted-foreground">
              발신 이력을 불러오는 중입니다.
            </div>
          ) : isError ? (
            <div role="alert" className="space-y-3 rounded-md border border-destructive/30 bg-destructive/10 p-4">
              <p className="text-sm font-semibold text-destructive-emphasis">
                발신 이력을 불러오지 못했습니다.
              </p>
              <p className="text-xs text-muted-foreground">
                네트워크 상태를 확인한 뒤 다시 시도해 주세요.
              </p>
              <Button type="button" variant="outline" size="sm" onClick={() => { void refetch(); }}>
                다시 시도
              </Button>
            </div>
          ) : mails.length === 0 ? (
            <div className="space-y-3">
              <div role="status" className="rounded-md border border-dashed border-border p-6 text-center">
                <p className="text-sm font-semibold text-foreground">
                  {emptyResultMessage(appliedKeyword, resultFilter ? '조건에 맞는 메일이 없습니다.' : '발신 이력이 없습니다.')}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {appliedKeyword || resultFilter ? '검색어나 발송 결과 조건을 바꿔 보세요.' : '메일을 발송하면 이곳에서 결과를 확인할 수 있습니다.'}
                </p>
              </div>
              {(Boolean(appliedKeyword) || Boolean(resultFilter)) && (
                <EmptyRecoveryBar
                  actions={recoveryActions}
                  onResetAll={handleReset}
                  focusTargetRef={searchInputRef}
                />
              )}
            </div>
          ) : (
            <ul aria-label="메일 발신 이력 목록" className="space-y-2">
              {mails.map((mail, index) => {
                const isSelected = selectedMail?.emlDsptchSn === mail.emlDsptchSn;
                return (
                  <li key={mail.emlDsptchSn} data-testid="mail-item">
                    <div
                      className={cn(
                        'relative w-full rounded-md border p-3 text-left transition-colors focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring',
                        isSelected
                          ? 'border-primary bg-primary/10'
                          : 'border-border bg-background hover:border-primary/50 hover:bg-muted/40',
                      )}
                    >
                      <span className="flex min-w-0 items-start justify-between gap-3">
                        <button
                          ref={(node) => {
                            if (node) mailButtonRefs.current.set(mail.emlDsptchSn, node);
                            else mailButtonRefs.current.delete(mail.emlDsptchSn);
                          }}
                          type="button"
                          data-a2-master-item
                          aria-current={isSelected ? 'true' : undefined}
                          aria-label={`${mail.sj} 발신 이력 상세 열기`}
                          tabIndex={isSelected || (!hasVisibleSelection && index === 0) ? 0 : -1}
                          onClick={() => setSelectedMailId(mail.emlDsptchSn)}
                          aria-describedby={`${listId}-result-${index} ${listId}-summary-${index}`}
                          className="min-w-0 cursor-pointer wrap-anywhere text-left text-sm font-semibold text-foreground after:absolute after:inset-0 focus-visible:outline-none"
                        >
                          {mail.sj}
                        </button>
                        <span id={`${listId}-result-${index}`}><SendResultBadge code={mail.sndngResultCode} /></span>
                      </span>
                      <div id={`${listId}-summary-${index}`}>
                        <span className="mt-2 block text-xs tabular-nums text-muted-foreground">
                          {mail.dsptchPerson ? `${mail.dsptchPerson} · ` : ''}{mail.sndngDe}
                        </span>
                        {/* [2026-09-26 DIP B5 F7] 여러 명에게 보낸 메일은 수신자마다 이력이 한 줄씩 생긴다. 받는 사람을
                            보이지 않으면 같은 제목·발신자·시각의 줄이 구분되지 않는다. */}
                        <span className="mt-1 block break-all text-xs text-muted-foreground">
                          받는 사람 {mail.recptnPerson || '-'}
                        </span>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {!isLoading && !isError && (
            <PagePagination
              total={totalCount}
              page={page}
              size={PAGE_SIZE}
              onPageChange={handlePageChange}
            />
          )}
        </div>
      )}
      detailTitle="발신 상세"
      detailDescription={selectedMail ? '선택한 메일의 발송 정보입니다.' : undefined}
      detailActions={selectedMail ? (
        <>
          <Button type="button" variant="outline" size="sm" aria-label="상세 패널 닫기" onClick={closeDetail}>
            <X aria-hidden="true" />
            닫기
          </Button>
          {selectedMail.resendable && canSendMail ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label={`선택한 메일 ${selectedMail.sj} ${resendMutation.isPending ? '다시 보내기 중' : '다시 보내기'}`}
              aria-busy={resendMutation.isPending || undefined}
              disabled={resendMutation.isPending || deleteMutation.isPending}
              onClick={() => { void handleResend(selectedMail); }}
            >
              <RotateCw aria-hidden="true" />
              {resendMutation.isPending ? '다시 보내는 중…' : '다시 보내기'}
            </Button>
          ) : null}
          {canDeleteMail && (
          <Button
            type="button"
            variant="destructive"
            size="sm"
            data-testid="mail-detail-delete-btn"
            aria-label={`선택한 메일 ${selectedMail.sj} 발송 이력 ${deleteMutation.isPending ? '삭제 중' : '삭제'}`}
            aria-busy={deleteMutation.isPending || undefined}
            disabled={deleteMutation.isPending || resendMutation.isPending}
            onClick={() => { void handleDelete(selectedMail); }}
          >
            <Trash2 aria-hidden="true" />
            {deleteMutation.isPending ? '삭제 중…' : '이력 삭제'}
          </Button>
          )}
        </>
      ) : undefined}
      detail={selectedMail ? (
        <div className="space-y-5">
          <h3 className="break-words text-base font-semibold text-foreground">
            {selectedMail.sj}
          </h3>
          <dl className="grid gap-4 sm:grid-cols-2">
            <div className="rounded-md border border-border bg-muted/20 p-4">
              <dt className="text-xs font-medium text-muted-foreground">발신자</dt>
              <dd className="mt-1 break-all text-sm font-semibold text-foreground">
                {selectedMail.dsptchPerson || '-'}
              </dd>
            </div>
            <div className="rounded-md border border-border bg-muted/20 p-4">
              <dt className="text-xs font-medium text-muted-foreground">수신자</dt>
              <dd className="mt-1 break-all text-sm font-semibold text-foreground">
                {selectedMail.recptnPerson}
              </dd>
            </div>
            <div className="rounded-md border border-border bg-muted/20 p-4">
              <dt className="text-xs font-medium text-muted-foreground">발송 일시</dt>
              <dd className="mt-1 text-sm font-semibold tabular-nums text-foreground">
                {selectedMail.sndngDe}
              </dd>
            </div>
            <div className="rounded-md border border-border bg-muted/20 p-4">
              <dt className="text-xs font-medium text-muted-foreground">발송 상태</dt>
              <dd className="mt-2">
                <SendResultBadge code={selectedMail.sndngResultCode} />
              </dd>
              {selectedMail.sndngResultCode === MAIL_SEND_RESULT.UNCONFIRMED ? (
                <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                  전송 결과를 확인할 수 없습니다. 다시 보내기 전에 수신 여부를 확인해 주세요.
                </p>
              ) : null}
              {selectedMail.sndngResultCode !== MAIL_SEND_RESULT.SUCCESS && !selectedMail.resendable ? (
                <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                  다시 보내기는 보낸 사람 본인이, 실패·미확정이거나 10분 넘게 대기 중인 메일에만 할 수 있습니다.
                </p>
              ) : null}
            </div>
            <div className="rounded-md border border-border bg-muted/20 p-4">
              <dt className="text-xs font-medium text-muted-foreground">발신 이력 번호</dt>
              <dd className="mt-1 text-sm font-semibold tabular-nums text-foreground">
                {selectedMail.emlDsptchSn}
              </dd>
            </div>
          </dl>

          {/*
            이 화면은 메일 본문·첨부를 표시하지 않는다.
            목록은 관리자에게 전 사용자의 발신 이력을 내려주는데(MailService#getSentMailList 는
            ADMIN/SYSTEM 이면 소유자 필터를 걸지 않는다), 같은 저장소가 발신 메일 첨부를
            `AttachmentSource.SENT_MAIL = PERSONAL` 로 분류해 **관리자의 열람을 명시적으로 거부**한다
            (FileAccessPolicy §5). 본문만 열면 첨부 정책이 지키는 프라이버시 경계를 옆으로 돌아가게 된다.
            본문이 필요하면 발신자 본인의 메일함에서 연다.
          */}
          <div className="rounded-md border border-border p-4">
            <p className="text-sm font-semibold text-foreground">본문 표시 안내</p>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              이 화면에서는 메일 본문과 첨부를 표시하지 않습니다. 발신 결과와 수신자만 확인할 수 있습니다.
            </p>
          </div>
        </div>
      ) : undefined}
      emptyDetailTitle="발신 이력을 선택하세요"
      emptyDetailDescription="목록에서 확인할 발신 이력을 선택하세요."
    />
  );
}
