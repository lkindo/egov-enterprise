'use client';

import { useEffect, useLayoutEffect, useState, useCallback, useRef } from 'react';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { keepPreviousPageData } from '@/lib/query/list-query-defaults';
import { WorkListPage } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { StandardDataTable } from '@/app/components/ui/standard-data-table';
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

export default function NoteHubClient() {
  const { toast } = useToast();
  const confirm = useConfirm();
  const queryClient = useQueryClient();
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

  const [tab, setTab] = useState<NoteTab>('received');
  /*
   * [2026-09-05] 종전에는 `{ page: 0, size: 20 }` 한 페이지만 받고 페이저가 없어 21번째 쪽지부터
   * 영구히 도달 불가였다. 서버(NoteApiController)는 처음부터 Pageable 을 받는다.
   * 페이지 상태는 URL 에 싣지 않는다 — 쪽지 페이지는 승인된 URL-state 부류가 아니다(헌법 제4조 2항).
   */
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  // [2026-09-06 감사 D09-01 후속] 서버는 제목·내용 부분일치(searchWrd)를 받는데 페이징만 붙어 있었다. 로컬 상태다(URL 미승인).
  const [searchKeyword, setSearchKeyword] = useState('');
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

  const listQuery = useQuery({
    // 키는 읽음 반영(setQueryData)과 같은 팩토리에서 만든다. 배열로 펼쳐 적어 페이지 크기 census 가 크기 결속을 본다.
    queryKey: [...noteListKey(tab, page, pageSize, searchKeyword)],
    queryFn: async () => {
      const query = searchKeyword
        ? { page, size: pageSize, searchWrd: searchKeyword }
        : { page, size: pageSize };
      return tab === 'received'
        ? noteService.getReceivedNotes(query)
        : noteService.getSentNotes(query);
    },
    // 쪽·검색어를 바꾸는 동안은 이전 목록을 두되, 다른 쪽지함의 행을 이 쪽지함의 것처럼 보이지 않게 한다.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[2] === tab ? keepPreviousPageData(previous) : undefined,
    retry: false,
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
    closeDetailModal();
    setTab(nextTab);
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
        const scopeOf = (key: readonly unknown[]) => JSON.stringify(key.slice(4)); // [쪽 크기, 검색어]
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
      breadcrumbItems={[{ label: '협업지원' }, { label: '쪽지관리' }]}
      totalCount={knownTotal}
      filter={
        <KeywordFilter
          label="제목·내용"
          placeholder="제목 또는 내용으로 검색"
          value={searchKeyword}
          onSearch={handleSearch}
        />
      }
      actions={
        <>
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
          {/* [2026-09-26 DIP V3] 받은 쪽지 미읽음 수. tablist 에는 탭만 두므로 바깥에 둔다. 조회 실패(null)는 0 으로 말하지 않는다. */}
          {unreadCount !== null && unreadCount > 0 && (
            <span className="self-center text-xs font-semibold text-primary" aria-live="polite">
              읽지 않음 {unreadCount}건
            </span>
          )}
          {canSend && (
            <Button size="sm" onClick={() => composeRef.current?.openNewCompose()} className="gap-2">
              <SendHorizonal size={16} aria-hidden="true" /> 새 쪽지 쓰기
            </Button>
          )}
        </>
      }
    >
      <TabPanel id={NOTE_TABPANEL_ID} aria-labelledby={noteTabId(tab)}>
        <StandardDataTable
          accessibleLabel={tab === 'received' ? '받은 쪽지 목록' : '보낸 쪽지 목록'}
          columns={columns}
          data={notes}
          loading={loading}
          refreshing={listQuery.isPlaceholderData && listQuery.isFetching}
          error={listError}
          onRetry={() => { void loadNotes(); }}
          onRowClick={handleDetail}
          rowActionLabel={(item) => `${item.noteSj || `${item.noteSn}번`} 쪽지 열기`}
          rowActionText="쪽지 열기"
          emptyMessage={emptyResultMessage(searchKeyword, tab === 'received' ? '받은 쪽지가 없습니다.' : '보낸 쪽지가 없습니다.')}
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
              setPageSize(size);
              setPage(1);
            },
          }}
        />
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
