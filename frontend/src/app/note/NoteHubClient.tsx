'use client';

import { useEffect, useLayoutEffect, useState, useCallback, useRef } from 'react';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { keepCachedPreviousPageData } from '@/lib/query/list-query-defaults';
import { EmptyRecoveryBar, type EmptyRecoveryAction } from '@/app/components/patterns/empty-recovery-bar';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { segmentItemClass } from '@/app/components/ui/segment-styles';
import { StandardDataTable } from '@/app/components/ui/standard-data-table';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { noteService, type Note } from '@/services/business/user/NoteService';
import { useToast } from '@/app/components/ui/toast';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { Inbox, Send, MailOpen, Mail, Trash2, SendHorizonal, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  invalidateNoteUnreadCount,
  NOTE_HUB_UNREAD_COUNT_ROOT,
  NOTE_LIST_ROOT,
  noteHubUnreadCountKey,
  noteListKey,
  noteListTabKey,
} from './note-query-keys';
import { SEGMENT_LIST_CLASS, TabList, TabPanel } from '@/app/components/ui/standard-tabs';
import { useOptionalAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { toSeoulDisplayDateTime } from '@/lib/format-date';
import {
  UNKNOWN_USER,
  recipientSummary,
  type NoteDetailTarget,
  type NoteTab,
} from './note-helpers';
import { NoteComposeModal, type NoteComposeModalHandle } from './NoteComposeModal';
import { NoteDetailModal } from './NoteDetailModal';
import { NOTE_TABPANEL_ID, noteTabId, TabButton } from './NoteTabButton';

const NOTE_HUB_SESSION_DEFAULTS = { pageUnit: 20 };

export default function NoteHubClient() {
  const { toast } = useToast();
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const keywordInputRef = useRef<HTMLInputElement>(null);
  const user = useOptionalAuth()?.user;
  const canSend = canPermission(user, 'NOTE_SEND');
  const canDelete = canPermission(user, 'NOTE_DELETE');
  const deleteGuardRef = useRef({
    canDelete,
    userId: user?.id,
    authVersion: user?.authorizationVersion,
  });
  useLayoutEffect(() => {
    deleteGuardRef.current = {
      canDelete,
      userId: user?.id,
      authVersion: user?.authorizationVersion,
    };
  }, [canDelete, user?.id, user?.authorizationVersion]);
  const canUploadAttachments = canPermission(user, 'FILE_UPLOAD');

  // 알림이 대상 번호 없이 쪽지함을 열고 상세가 모달이므로 페이지당 건수만 세션에 남기고 탭·조건·쪽 번호는 매번 기본값으로 연다.
  const [tab, setTab] = useState<NoteTab>('received');
  const [page, setPage] = useState(1);
  const [sessionState, updateSessionState] = useSessionListState('note-hub', NOTE_HUB_SESSION_DEFAULTS);
  const pageSize = Number.isInteger(sessionState.pageUnit) && sessionState.pageUnit > 0
    ? sessionState.pageUnit
    : NOTE_HUB_SESSION_DEFAULTS.pageUnit;
  const [searchKeyword, setSearchKeyword] = useState('');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [resetToken, setResetToken] = useState(0);
  const effectiveUnreadOnly = tab === 'received' && unreadOnly;
  const [unreadEnabled, setUnreadEnabled] = useState(false);
  const unreadEnabledRef = useRef(false);
  const lastUnreadSyncAtRef = useRef(0);
  const lastListErrorAtRef = useRef(0);

  const [isDetailModalOpen, setDetailOpen] = useState(false);
  const [selectedNote, setSelectedNote] = useState<Note | null>(null);
  const [detailTarget, setDetailTarget] = useState<NoteDetailTarget | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<Error | null>(null);
  const detailRequestRef = useRef(0);
  const composeRef = useRef<NoteComposeModalHandle>(null);
  const deleteFlight = useSingleFlight<number>();

  const keyForPage = useCallback(
    (targetPage: number) => [...noteListKey(tab, targetPage, pageSize, searchKeyword, effectiveUnreadOnly)] as const,
    [tab, pageSize, searchKeyword, effectiveUnreadOnly],
  );
  const listQuery = useQuery({
    // 키는 읽음 반영(setQueryData)과 같은 팩토리에서 만든다. 배열로 펼쳐 적어 페이지 크기 census 가 크기 결속을 본다.
    queryKey: [...noteListKey(tab, page, pageSize, searchKeyword, effectiveUnreadOnly)],
    queryFn: async () => {
      const baseQuery = searchKeyword
        ? { page, size: pageSize, searchWrd: searchKeyword }
        : { page, size: pageSize };
      return tab === 'received'
        ? noteService.getReceivedNotes(effectiveUnreadOnly ? { ...baseQuery, unreadOnly: true } : baseQuery)
        : noteService.getSentNotes(baseQuery);
    },
    // 쪽·검색어를 바꾸는 동안은 이전 목록을 두되, 다른 쪽지함의 행을 이 쪽지함의 것처럼 보이지 않게 한다.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[2] === tab ? keepCachedPreviousPageData(queryClient, previous, previousQuery) : undefined,
    retry: false,
  });
  const recovering = useQueryPageClamp({
    query: listQuery,
    page,
    size: pageSize,
    keyForPage,
    onPageChange: setPage,
    enabled: !listQuery.isPending && !listQuery.isError,
  });

  const unreadQuery = useQuery({
    queryKey: noteHubUnreadCountKey(user?.esntlId),
    queryFn: () => noteService.getUnreadReceivedCount(),
    enabled: unreadEnabled,
    retry: false,
  });

  // 골격은 보여 줄 목록이 아직 없을 때만 그린다 — 지우거나 읽은 뒤의 다시 읽기 동안에도 표를 비우지 않는다.
  const loading = listQuery.isPending;
  const listError = !listQuery.isFetching && listQuery.isError
    ? new Error('쪽지 목록을 불러오지 못했습니다.')
    : null;
  const notes = listQuery.isError ? [] : (listQuery.data?.list ?? []);
  const total = listQuery.data
    ? (typeof listQuery.data.total === 'number' ? listQuery.data.total : (listQuery.data.list?.length ?? 0))
    : 0;
  // [2026-09-26 DIP V3] 받은 쪽지함의 미읽음 수. null 은 조회 실패이며 0 으로 말하지 않는다.
  const unreadCount = unreadQuery.isSuccess ? unreadQuery.data : null;

  useEffect(() => {
    if (
      tab === 'received'
      && listQuery.isSuccess
      && !listQuery.isFetching
      && listQuery.dataUpdatedAt > 0
      && listQuery.dataUpdatedAt !== lastUnreadSyncAtRef.current
    ) {
      lastUnreadSyncAtRef.current = listQuery.dataUpdatedAt;
      if (!unreadEnabledRef.current) {
        unreadEnabledRef.current = true;
        setUnreadEnabled(true);
      } else {
        void queryClient.invalidateQueries({ queryKey: NOTE_HUB_UNREAD_COUNT_ROOT });
      }
      void invalidateNoteUnreadCount(queryClient);
    }
  }, [tab, listQuery.isSuccess, listQuery.isFetching, listQuery.dataUpdatedAt, queryClient]);

  useEffect(() => {
    if (
      listQuery.isError
      && !listQuery.isFetching
      && listQuery.errorUpdatedAt > 0
      && listQuery.errorUpdatedAt !== lastListErrorAtRef.current
    ) {
      lastListErrorAtRef.current = listQuery.errorUpdatedAt;
      toast('쪽지 목록을 불러오지 못했습니다.', 'error');
    }
  }, [listQuery.isError, listQuery.isFetching, listQuery.errorUpdatedAt, toast]);

  const loadNotes = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: NOTE_LIST_ROOT });
  }, [queryClient]);

  const refreshUnreadCount = useCallback(async () => {
    if (!unreadEnabledRef.current) {
      unreadEnabledRef.current = true;
      setUnreadEnabled(true);
    } else {
      await queryClient.invalidateQueries({ queryKey: NOTE_HUB_UNREAD_COUNT_ROOT });
    }
    await invalidateNoteUnreadCount(queryClient);
  }, [queryClient]);

  const closeDetailModal = () => {
    detailRequestRef.current += 1;
    setDetailOpen(false);
    setSelectedNote(null);
    setDetailTarget(null);
    setDetailLoading(false);
    setDetailError(null);
  };

  const handleTabChange = (nextTab: NoteTab) => {
    if (nextTab === tab) return;
    setPage(1);
    setUnreadOnly(false);
    closeDetailModal();
    setTab(nextTab);
  };

  const handleReset = () => {
    setSearchKeyword('');
    setUnreadOnly(false);
    setPage(1);
    setResetToken((prev) => prev + 1);
  };

  const handleSearch = (keyword: string) => {
    const applied = keyword.trim();
    if (applied === searchKeyword) {
      void listQuery.refetch();
      return;
    }
    // 3페이지에서 검색해 빈 화면이 되는 것을 막는다.
    if (page !== 1) setPage(1);
    setSearchKeyword(applied);
  };

  const loadNoteDetail = useCallback(async (target: NoteDetailTarget) => {
    const requestId = ++detailRequestRef.current;
    setSelectedNote(null);
    setDetailError(null);
    setDetailLoading(true);

    try {
      const detail = await noteService.getNote(target.note.noteSn, {
        type: target.type,
        relationSn: target.relationSn,
      });
      // 상세를 먼저 닫아도 서버는 읽음 처리한다. 협업 허브와 검색 결과에는 읽음만 반영하고 상세 본문은 복사하지 않는다.
      if (target.type === 'received') {
        const currentRequest = requestId === detailRequestRef.current;
        if (currentRequest) void refreshUnreadCount();
        else void invalidateNoteUnreadCount(queryClient);
        const matches = (item: Note) => item.noteRcptnSn === target.relationSn && item.openYn !== 'Y';
        const received = { queryKey: noteListTabKey('received') };
        const cached = queryClient.getQueriesData<{ list?: Note[] }>(received);
        for (const [key, page] of cached) {
          if (!page?.list?.some(matches)) continue;
          // 목록 갱신 시각을 보존하고, 진행 중이던 조회는 읽음 처리 이후의 상태로 다시 받는다.
          const state = queryClient.getQueryState(key);
          queryClient.setQueryData(key, {
            ...page,
            list: page.list.map(item => matches(item) ? { ...item, openYn: 'Y' as const } : item),
          }, { updatedAt: state?.dataUpdatedAt });
          if (state?.fetchStatus === 'fetching') void queryClient.refetchQueries({ queryKey: key, exact: true });
        }
        // 미열람 필터 목록에서는 방금 읽은 행이 빠져야 한다 — setQueryData 뒤에 무효화해야 무효화 표시가 남는다.
        void queryClient.invalidateQueries({
          queryKey: noteListTabKey('received'),
          predicate: (query) => query.queryKey[6] === true,
        });
      }
      if (requestId !== detailRequestRef.current) return;

      const resolvedDetail: Note = {
        ...target.note,
        ...detail,
        ...(target.type === 'received' ? { openYn: 'Y' } : {}),
      };
      setSelectedNote(resolvedDetail);
    } catch {
      if (requestId !== detailRequestRef.current) return;
      setDetailError(new Error('쪽지 상세 정보를 불러오지 못했습니다.'));
    } finally {
      if (requestId === detailRequestRef.current) setDetailLoading(false);
    }
  }, [refreshUnreadCount, queryClient]);

  const handleDetail = (note: Note) => {
    const relationSn = tab === 'received' ? note.noteRcptnSn : note.noteSndngSn;
    if (relationSn == null) {
      toast('상세 조회 대상 식별자를 찾을 수 없습니다.', 'error');
      return;
    }

    const target = { note, type: tab, relationSn };
    setDetailTarget(target);
    setDetailOpen(true);
    void loadNoteDetail(target);
  };

  const handleDelete = async (note: Note) => {
    if (!canDelete) return;
    const originUserId = user?.id;
    const originAuthVersion = user?.authorizationVersion;
    const deleteTab = tab;
    // 관계 일련번호 소스는 탭별로 다르다 — 수신함=noteRcptnSn, 발신함=noteSndngSn
    const relationSn = deleteTab === 'received' ? note.noteRcptnSn : note.noteSndngSn;
    if (!relationSn) {
      toast('삭제 대상 식별자를 찾을 수 없습니다.', 'error');
      return;
    }
    await deleteFlight.runFor(relationSn, async () => {
      try {
        const ok = await confirm({
          title: '쪽지 삭제',
          message: deleteTab === 'received'
            ? '이 쪽지를 받은 편지함에서 삭제하시겠습니까? (보낸 사람의 사본은 유지됩니다)'
            : '이 쪽지를 보낸 편지함에서 삭제하시겠습니까? (받은 사람의 사본은 유지됩니다)',
          confirmText: '삭제',
          variant: 'destructive',
        });
        if (
          !ok
          || !deleteGuardRef.current.canDelete
          || deleteGuardRef.current.userId !== originUserId
          || deleteGuardRef.current.authVersion !== originAuthVersion
        ) return;
        await noteService.deleteNote(relationSn, { type: deleteTab });
        // 안 읽은 받은 쪽지를 지우면 홈 카드의 수가 줄어든다 — 탭을 바꿔 아래 목록 재조회를 건너뛰어도 무효화한다.
        if (deleteTab === 'received') void invalidateNoteUnreadCount(queryClient);
        // 다시 읽는 동안에도 표가 남으므로, 지운 행은 응답을 기다리지 않고 바로 뺀다 — 남겨 두면 열었을 때 404 다.
        // 진행 중인 조회를 먼저 멈춘다(삭제 전에 보낸 조회가 늦게 도착해 행을 되살리지 않게). 그 행이 있던 쪽과 같은
        // 크기·검색어의 다른 쪽도 총 건수를 함께 줄인다.
        await queryClient.cancelQueries({ queryKey: noteListTabKey(deleteTab) });
        const isDeletedRow = (row: Note) => (deleteTab === 'received' ? row.noteRcptnSn : row.noteSndngSn) === relationSn;
        const cached = queryClient.getQueriesData<{ list?: Note[]; total?: number }>({ queryKey: noteListTabKey(deleteTab) });
        const scopeOf = (key: readonly unknown[]) => JSON.stringify(key.slice(4)); // [쪽 크기, 검색어, 미열람 필터]
        const scopes = new Set(cached.filter(([, page]) => page?.list?.some(isDeletedRow)).map(([key]) => scopeOf(key)));
        for (const [key, page] of cached) {
          if (!page?.list || !scopes.has(scopeOf(key))) continue;
          queryClient.setQueryData(key, {
            ...page,
            list: page.list.filter((row) => !isDeletedRow(row)),
            total: typeof page.total === 'number' ? Math.max(0, page.total - 1) : page.total,
          });
        }
        toast('삭제되었습니다.', 'success');
        await queryClient.invalidateQueries({ queryKey: noteListTabKey(deleteTab) });
      } catch {
        toast('삭제 중 오류가 발생했습니다.', 'error');
      }
    });
  };

  // 이 보기의 목록 응답을 받기 전(불러오는 중)이나 실패했으면 총 건수를 0 으로 말하지 않는다 — 표도 그동안 비운다.
  const knownTotal = loading || listError ? undefined : total;
  const isEmptyRefreshing = listQuery.isPlaceholderData && listQuery.isFetching && notes.length === 0;
  const baseEmpty = tab === 'received' ? '받은 쪽지가 없습니다.' : '보낸 쪽지가 없습니다.';
  const emptyMessage = effectiveUnreadOnly
    ? (searchKeyword.trim()
      ? `"${searchKeyword.trim()}" 조건의 안 읽은 쪽지가 없습니다.`
      : '안 읽은 쪽지가 없습니다.')
    : emptyResultMessage(searchKeyword, baseEmpty);

  const activeFilters: ActiveFilterChip[] = [];
  if (effectiveUnreadOnly) {
    activeFilters.push({
      id: 'unreadOnly',
      label: '읽음 상태: 안 읽은 쪽지만',
      onClear: () => { setUnreadOnly(false); setPage(1); },
    });
  }
  if (searchKeyword.trim()) {
    activeFilters.push({
      id: 'keyword',
      label: `제목·내용: "${searchKeyword.trim()}"`,
      onClear: () => {
        setSearchKeyword('');
        setPage(1);
        setResetToken((prev) => prev + 1);
      },
    });
  }

  const recoveryActions: EmptyRecoveryAction[] = [];
  if (effectiveUnreadOnly) {
    recoveryActions.push({
      id: 'clear-unread',
      label: '전체 받은 쪽지 보기',
      onClick: () => { setUnreadOnly(false); setPage(1); },
    });
  }

  const columns = [
    /*
      [2026-08-29] '상태'(읽음/안읽음) 열은 **받은 쪽지함에만** 둔다.

      보낸 쪽지함의 DTO 는 openYn 을 담지 않는다 — NoteService.convertToDto(NoteTrnsmit) 이
      그 필드를 설정하지 않는다(수신 목록용 convertToDto(NoteRecptn) 만 채운다).
    */
    ...(tab === 'received' ? [{
      header: '상태',
      accessor: (item: Note) => (
        <span className="inline-flex items-center">
          {item.openYn === 'Y'
            ? <MailOpen size={16} className="text-muted-foreground" aria-hidden="true" />
            : <Mail size={16} className="text-primary" aria-hidden="true" />}
          <span className="sr-only">{item.openYn === 'Y' ? '읽음' : '읽지 않음'}</span>
        </span>
      ),
      className: 'w-16',
    }] : []),
    {
      header: '제목',
      accessor: (item: Note) => <span className="text-[length:var(--font-size-body)] font-medium text-foreground">{item.noteSj}</span>,
    },
    {
      header: tab === 'received' ? '발신자' : '수신자',
      accessor: (item: Note) => (
        <div className="flex items-center gap-2">
          <span className="text-[length:var(--font-size-body)] text-muted-foreground">
            {tab === 'received' ? (item.trnsmiterNm || UNKNOWN_USER) : recipientSummary(item.recipients)}
          </span>
        </div>
      ),
    },
    {
      header: '일시',
      accessor: (item: Note) => <span className="text-[length:var(--font-size-body)] tabular-nums text-muted-foreground">{toSeoulDisplayDateTime(item.crtDt)}</span>,
    },
    ...(canDelete ? [{
      header: '관리',
      accessor: (item: Note) => {
        const relationSn = tab === 'received' ? item.noteRcptnSn : item.noteSndngSn;
        const isDeleting = deleteFlight.pendingKey === relationSn;
        return (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); void handleDelete(item); }}
            disabled={deleteFlight.pendingKey !== null}
            aria-busy={isDeleting}
            aria-label={isDeleting ? `${item.noteSj || '쪽지'} 삭제 중` : `${item.noteSj || '쪽지'} 삭제`}
            className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive-emphasis disabled:opacity-50"
          >
            {isDeleting
              ? <Loader2 size={16} className="animate-spin" aria-hidden="true" />
              : <Trash2 size={16} aria-hidden="true" />}
          </button>
        );
      },
    }] : []),
  ];

  return (
    <WorkListPage
      title="쪽지함"
      description={canSend ? '받은 쪽지와 보낸 쪽지를 조회하고 새 쪽지를 보냅니다.' : '받은 쪽지와 보낸 쪽지를 조회합니다.'}
      breadcrumbItems={[{ label: '소통·지식' }, { label: '메시지·연락처' }, { label: '쪽지함' }]}
      filterStateKey="note-hub"
      activeFilters={activeFilters}
      totalCount={knownTotal}
      navigation={(
        <div className="flex flex-wrap items-center gap-3">
          <TabList aria-label="쪽지함 구분" className={SEGMENT_LIST_CLASS}>
            <TabButton
              id={noteTabId('received')}
              active={tab === 'received'}
              onClick={() => handleTabChange('received')}
              icon={<Inbox size={16} aria-hidden="true" />}
              label="받은 쪽지함"
              count={tab === 'received' ? knownTotal : undefined}
            />
            <TabButton
              id={noteTabId('sent')}
              active={tab === 'sent'}
              onClick={() => handleTabChange('sent')}
              icon={<Send size={16} aria-hidden="true" />}
              label="보낸 쪽지함"
              count={tab === 'sent' ? knownTotal : undefined}
            />
          </TabList>
          {/* 받은 쪽지 미읽음 수. tablist 에는 탭만 두므로 바깥에 둔다. 조회 실패(null)는 0 으로 말하지 않는다. */}
          {unreadCount !== null && unreadCount > 0 && (
            <span className="self-center text-xs font-semibold text-primary" aria-live="polite">
              읽지 않음 {unreadCount}건
            </span>
          )}
        </div>
      )}
      filter={
        <KeywordFilter
          label="제목·내용"
          placeholder="제목 또는 내용으로 검색"
          value={searchKeyword}
          resetToken={resetToken}
          inputRef={keywordInputRef}
          clearable
          resetOnEscape
          showDraftNotice
          onSearch={handleSearch}
          onReset={handleReset}
          leading={tab === 'received' ? (
            <div role="group" aria-label="읽음 상태" className={SEGMENT_LIST_CLASS}>
              <button
                type="button"
                aria-pressed={!unreadOnly}
                className={segmentItemClass(!unreadOnly)}
                onClick={() => { setUnreadOnly(false); setPage(1); }}
              >
                전체
              </button>
              <button
                type="button"
                aria-pressed={unreadOnly}
                className={segmentItemClass(unreadOnly)}
                onClick={() => { setUnreadOnly(true); setPage(1); }}
              >
                안 읽은 쪽지만
              </button>
            </div>
          ) : undefined}
        />
      }
      actions={canSend ? (
        <Button size="sm" onClick={() => composeRef.current?.openNewCompose()} className="gap-2">
          <SendHorizonal size={16} aria-hidden="true" /> 새 쪽지 쓰기
        </Button>
      ) : undefined}
    >
      <TabPanel id={NOTE_TABPANEL_ID} aria-labelledby={noteTabId(tab)}>
        <StandardDataTable
          accessibleLabel={tab === 'received' ? '받은 쪽지 목록' : '보낸 쪽지 목록'}
          keyField="noteSn"
          columns={columns}
          data={notes}
          loading={loading || recovering}
          refreshing={listQuery.isPlaceholderData && listQuery.isFetching}
          error={listError}
          onRetry={() => { void loadNotes(); }}
          onRowClick={handleDetail}
          rowActionLabel={(item) => `${item.noteSj || `${item.noteSn}번`} 쪽지 열기`}
          rowActionText="쪽지 열기"
          emptyMessage={emptyMessage}
          pagination={{
            currentPage: page,
            totalPages: Math.max(1, Math.ceil(total / pageSize)),
            onPageChange: (nextPage) => {
              if (nextPage === page) return;
              setPage(nextPage);
            },
            // totalCount 는 셸 툴바가 소유한다(표 하단 중복 표기 방지).
            pageSize,
            onPageSizeChange: (size) => {
              if (size === pageSize && page === 1) return;
              updateSessionState({ pageUnit: size });
              setPage(1);
            },
          }}
        />
        {!loading && !recovering && !listError && !isEmptyRefreshing && notes.length === 0 && (Boolean(searchKeyword.trim()) || effectiveUnreadOnly) && (
          <EmptyRecoveryBar
            actions={recoveryActions}
            onResetAll={handleReset}
            focusTargetRef={keywordInputRef}
          />
        )}
      </TabPanel>

      {canSend && <NoteComposeModal ref={composeRef} canUploadAttachments={canUploadAttachments} />}

      <NoteDetailModal
        canSend={canSend}
        isOpen={isDetailModalOpen}
        tab={tab}
        detailLoading={detailLoading}
        detailError={detailError}
        detailTarget={detailTarget}
        selectedNote={selectedNote}
        onClose={closeDetailModal}
        onRetry={(target) => { void loadNoteDetail(target); }}
        onForward={(note, sourceTab) => {
          closeDetailModal();
          composeRef.current?.openForwardCompose(note, sourceTab);
        }}
        onReply={(note) => {
          closeDetailModal();
          composeRef.current?.openReplyCompose(note);
        }}
      />
    </WorkListPage>
  );
}
