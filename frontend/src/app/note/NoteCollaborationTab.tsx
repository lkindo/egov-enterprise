'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { RefreshCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SEGMENT_LIST_CLASS, segmentItemClass } from '@/app/components/ui/segment-styles';
import { noteService, type Note } from '@/services/business/user/NoteService';
import { StandardDataTable, type Column } from '@/app/components/ui/standard-data-table';
import { EmptyRecoveryBar, type EmptyRecoveryAction } from '@/app/components/patterns/empty-recovery-bar';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { CollaborationHubFrame, type ActiveFilterChip } from '@/app/admin/collaboration/collaboration-hub-frame';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { toSeoulDisplayDateTime } from '@/lib/format-date';
import { UNKNOWN_USER } from './note-helpers';
import { noteListKey } from './note-query-keys';

/**
 * 협업 허브의 쪽지 탭(쪽지 소유 hub-tabs-collaboration 기여의 뷰, 허브 분해 H1). 받은 쪽지 목록을 조회하고 제목을 고르면 쪽지함으로 간다.
 * 조회 조건은 이 뷰의 로컬 상태다 — 탭을 바꾸면 뷰가 다시 마운트되어 비워진다.
 */
export function NoteCollaborationTab() {
  const router = useRouter();
  const keywordInputRef = useRef<HTMLInputElement>(null);
  const [searchKeyword, setSearchKeyword] = useState('');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [resetToken, setResetToken] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const keyForPage = useCallback(
    (targetPage: number) => [...noteListKey('received', targetPage, pageSize, searchKeyword, unreadOnly)] as const,
    [pageSize, searchKeyword, unreadOnly],
  );
  const notesQuery = useQuery({
    queryKey: [...noteListKey('received', page, pageSize, searchKeyword, unreadOnly)],
    queryFn: () => noteService.getReceivedNotes({
      page,
      size: pageSize,
      searchWrd: searchKeyword,
      ...(unreadOnly ? { unreadOnly: true } : {}),
    }),
  });
  const recovering = useQueryPageClamp({ query: notesQuery, page, size: pageSize, keyForPage, onPageChange: setPage });
  const notes: Note[] = notesQuery.data?.list ?? [];
  /** 조회 실패를 "데이터 없음"으로 위장하지 않기 위해 테이블에 그대로 전달한다(P1-1). */
  const tableError = notesQuery.error as Error | null;
  const refetch = notesQuery.refetch;
  const handleRetry = useCallback(() => { void refetch(); }, [refetch]);
  const isEmptyRefreshing = notesQuery.isPlaceholderData && notesQuery.isFetching && notes.length === 0;

  const handleReset = useCallback(() => {
    setSearchKeyword('');
    setUnreadOnly(false);
    setPage(1);
    setResetToken((prev) => prev + 1);
  }, []);

  const emptyMessage = unreadOnly
    ? (searchKeyword.trim()
      ? `"${searchKeyword.trim()}" 조건의 안 읽은 쪽지가 없습니다.`
      : '안 읽은 쪽지가 없습니다.')
    : emptyResultMessage(searchKeyword, '받은 쪽지가 없습니다.');

  const activeFilters: ActiveFilterChip[] = [];
  if (unreadOnly) {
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
  if (unreadOnly) {
    recoveryActions.push({
      id: 'clear-unread',
      label: '전체 쪽지 보기',
      onClick: () => { setUnreadOnly(false); setPage(1); },
    });
  }

  const columns: Column<Note>[] = useMemo(() => [
    {
      header: '쪽지 제목',
      accessor: (item) => (
        <div className="flex items-center gap-2 py-1">
          {item.openYn !== 'Y' && (
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary"><span className="sr-only">읽지 않음</span></span>
          )}
          <span className="text-sm font-bold text-foreground transition-colors group-hover:text-primary">{item.noteSj}</span>
        </div>
      ),
    },
    {
      header: '발신자',
      accessor: (item) => <span className="text-xs font-bold text-muted-foreground">{item.trnsmiterNm || UNKNOWN_USER}</span>,
      className: 'w-32',
    },
    {
      header: '발신일시',
      accessor: (item) => <span className="text-xs font-bold text-muted-foreground tabular-nums">{toSeoulDisplayDateTime(item.crtDt)}</span>,
      className: 'w-48',
    },
  ], []);

  return (
    <CollaborationHubFrame
      description="내가 받은 쪽지를 조회합니다. 제목을 선택하면 쪽지함으로 이동합니다."
      totalCount={tableError || notesQuery.data === undefined ? undefined : notesQuery.data?.total}
      activeFilters={activeFilters}
      filter={
        <KeywordFilter
          label="쪽지 제목·내용"
          placeholder="쪽지 검색어를 입력하세요"
          value={searchKeyword}
          resetToken={resetToken}
          inputRef={keywordInputRef}
          clearable
          resetOnEscape
          showDraftNotice
          onSearch={(keyword) => { setSearchKeyword(keyword); setPage(1); }}
          onReset={handleReset}
          leading={(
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
          )}
        />
      }
      toolbarActions={
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" aria-label="현재 목록 새로고침" onClick={handleRetry}>
            <RefreshCcw size={16} aria-hidden="true" />
          </Button>
        </div>
      }
    >
      <StandardDataTable<Note>
        columns={columns}
        data={notes}
        accessibleLabel="받은 쪽지 목록"
        keyField="noteSn"
        loading={notesQuery.isLoading || recovering}
        refreshing={notesQuery.isPlaceholderData && notesQuery.isFetching}
        error={tableError}
        onRetry={handleRetry}
        onRowClick={() => router.push('/note')}
        rowActionLabel="쪽지함 열기"
        emptyMessage={emptyMessage}
        pagination={{
          currentPage: page,
          totalPages: Math.max(1, notesQuery.data?.totalPage ?? 1),
          pageSize,
          onPageSizeChange: (size) => { setPageSize(size); setPage(1); },
          onPageChange: (next) => setPage(next),
        }}
      />
      {!notesQuery.isLoading && !recovering && !tableError && !isEmptyRefreshing && notes.length === 0 && (Boolean(searchKeyword.trim()) || unreadOnly) && (
        <EmptyRecoveryBar
          actions={recoveryActions}
          onResetAll={handleReset}
          focusTargetRef={keywordInputRef}
        />
      )}
    </CollaborationHubFrame>
  );
}
