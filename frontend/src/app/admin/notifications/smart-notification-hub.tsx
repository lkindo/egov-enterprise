'use client';

import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCheck, ExternalLink, RefreshCw, Trash2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useNotificationSettings } from '@/hooks/api/use-notification-settings';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { getHttpStatus } from '@/lib/query/list-query-defaults';
import { toSeoulDisplayDateTime } from '@/lib/format-date';
import { Button } from '@/components/ui/button';
import { ResultSort } from '@/app/components/patterns/result-sort';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { StandardDataTable, Column } from '@/app/components/ui/standard-data-table';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { EmptyRecoveryBar, type EmptyRecoveryAction } from '@/app/components/patterns/empty-recovery-bar';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { SEGMENT_LIST_CLASS, segmentItemClass } from '@/app/components/ui/segment-styles';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { useToast } from '@/app/components/ui/toast';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import { executeGeneratedOperation } from '@/lib/api/generated-api-client';
import { getAuthorizationRequestEpoch } from '@/lib/auth/authorization-state';
import { normalizeNotification, type Notification } from '@/lib/hooks/use-notifications';
import { announceNotificationsChanged, subscribeNotificationsChanged } from '@/lib/notifications/notification-sync';
import { notificationKeys } from '@/queries/notification-keys';
import {
  deleteNotificationOperation,
  getNotificationsOperation,
  getUnreadCountOperation,
  markAllAsReadOperation,
  markAsReadOperation,
} from '@/types/generated-operations';

/**
 * 알림 센터 목록 — 받은 알림을 서버 페이지로 조회하고, 행에서 이동·읽음·삭제를 한다.
 *
 * 실시간 구독은 헤더 한 곳만 갖고, 이 화면은 서버 페이지·검색어·읽음·분류·정렬 조건으로 조회한다. 불러온 페이지 안에서 거르면 그 밖의
 * 알림을 볼 수 없다. 양쪽의 읽음·삭제·새 알림은 notification-sync 신호로 서로 다시 읽는다.
 *
 * '받은 알림 모두 읽음' 과 읽지 않은 건수는 거른 목록이 아니라 받은 알림 전체에 걸린다.
 */
type ReadFilter = 'all' | 'unread' | 'read';
type SortDir = 'desc' | 'asc';

const READ_FILTERS: ReadonlyArray<{ id: ReadFilter; label: string }> = [
  { id: 'all', label: '전체 알림' },
  { id: 'unread', label: '읽지 않은 알림' },
  { id: 'read', label: '읽은 알림' },
];

/** 고르는 칸에는 빈 값을 둘 수 없다. */
const ANY_CATEGORY = 'all';

const NOTIFICATION_LIST_DEFAULTS = {
  readFilter: 'all',
  category: ANY_CATEGORY,
  keyword: '',
  sortDir: 'desc',
  page: 1,
  pageUnit: 20,
};

function normalizeReadFilter(value: unknown): ReadFilter {
  return value === 'unread' || value === 'read' ? value : 'all';
}

function normalizeSortDir(value: unknown): SortDir {
  return value === 'asc' ? 'asc' : 'desc';
}

function normalizePositiveInt(value: unknown, fallback: number, max?: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) return fallback;
  return max !== undefined && value > max ? fallback : value;
}

/** 이 구성에 있는 분류로 거른다. 분류를 읽지 못하면 고를 수 없게 두고 목록은 그대로 보인다. */
function CategoryFilter({
  value,
  settings,
  onChange,
}: {
  value: string;
  settings: ReturnType<typeof useNotificationSettings>;
  onChange: (category: string) => void;
}) {
  return (
    <Select value={value} disabled={!settings.data} onValueChange={onChange}>
      <SelectTrigger className="w-40" aria-label="알림 분류">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ANY_CATEGORY}>{settings.isError ? '분류를 불러오지 못함' : '모든 분류'}</SelectItem>
        {settings.data?.map((group) => (
          <SelectItem key={group.category} value={group.category}>{group.categoryNm}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export interface SmartNotificationHubProps {
  /** 헤더 우측 주요 액션(수신 설정·관리자 알림 보내기). 단독 테스트 렌더에서는 생략할 수 있다. */
  headerActions?: React.ReactNode;
}

export function SmartNotificationHub({ headerActions }: SmartNotificationHubProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const { toast } = useToast();
  const settings = useNotificationSettings();
  const keywordInputRef = useRef<HTMLInputElement>(null);
  const [resetToken, setResetToken] = useState(0);

  const [listState, updateListState] = useSessionListState('notifications-center', NOTIFICATION_LIST_DEFAULTS);
  const readFilter = normalizeReadFilter(listState.readFilter);
  const category = typeof listState.category === 'string' && listState.category ? listState.category : ANY_CATEGORY;
  const keyword = typeof listState.keyword === 'string' ? listState.keyword : '';
  const sortDir = normalizeSortDir(listState.sortDir);
  const page = normalizePositiveInt(listState.page, 1);
  const pageSize = normalizePositiveInt(listState.pageUnit, 20, 100);

  /** 한 번에 한 가지 변경만 보낸다 — 같은 틱의 중복 클릭도 막는다(동기 잠금). */
  const actionLockRef = useRef(false);
  const [pendingAction, setPendingAction] = useState<string | null>(null);

  const listQuery = useQuery({
    queryKey: [...notificationKeys.center, 'list', readFilter, category, keyword, sortDir, page, pageSize],
    queryFn: async () => {
      const response = await executeGeneratedOperation(getNotificationsOperation, {
        query: {
          ...(keyword ? { searchWrd: keyword } : {}),
          ...(readFilter === 'unread' ? { readYn: 'N' } : readFilter === 'read' ? { readYn: 'Y' } : {}),
          ...(category === ANY_CATEGORY ? {} : { category }),
          ...(sortDir === 'asc' ? { sortBy: 'crtDt', sortDir: 'asc' } : {}),
          page,
          size: pageSize,
        },
        config: { suppressErrorToast: true },
      });
      const items: Notification[] = [];
      for (const candidate of Array.isArray(response.list) ? response.list : []) {
        const item = normalizeNotification(candidate);
        if (!item) throw new Error('알림 응답 형식이 올바르지 않습니다.');
        items.push(item);
      }
      return { list: items, total: typeof response.total === 'number' ? response.total : items.length };
    },
  });

  // 세션에 남은 분류가 구성에서 사라졌거나 서버가 400 으로 거부하면 자동 해제해 화면이 영구 오류/빈 목록에 갇히지 않게 한다.
  useEffect(() => {
    if (category === ANY_CATEGORY) return;
    const rejectedByServer = listQuery.isError && getHttpStatus(listQuery.error) === 400;
    const missingInSettings = Boolean(settings.data && !settings.data.some((group) => group.category === category));
    if (!rejectedByServer && !missingInSettings) return;
    updateListState({ category: ANY_CATEGORY, page: 1 });
    toast('선택한 알림 분류를 찾을 수 없어 조건을 해제했습니다.', 'info');
  }, [category, listQuery.isError, listQuery.error, settings.data, toast, updateListState]);

  // 목록 조회 실패는 빈 목록이 아니라 오류다 — 표가 오류와 '다시 시도' 를 보이고, 새로고침은 목록과 미읽음 수를 함께 다시 읽는다.
  const error = listQuery.isError ? listQuery.error : null;
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: notificationKeys.center });
  };
  const unreadQuery = useQuery({
    queryKey: [...notificationKeys.center, 'unread-count'],
    queryFn: () => executeGeneratedOperation(getUnreadCountOperation, {}),
  });

  // 헤더에서 읽음·삭제·새 알림이 생기면 다시 읽는다. 이 화면은 스스로 구독·폴링하지 않는다.
  useEffect(() => subscribeNotificationsChanged('center', () => {
    void queryClient.invalidateQueries({ queryKey: notificationKeys.center });
  }), [queryClient]);

  const items = listQuery.data?.list ?? [];
  const total = listQuery.data?.total ?? 0;
  const unreadCount = typeof unreadQuery.data === 'number' ? unreadQuery.data : null;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const recovering = useQueryPageClamp({
    query: listQuery,
    page,
    size: pageSize,
    enabled: !error,
    keyForPage: (nextPage) => [...notificationKeys.center, 'list', readFilter, category, keyword, sortDir, nextPage, pageSize],
    onPageChange: (nextPage) => updateListState({ page: nextPage }),
  });
  const latestListStateRef = useRef({ readFilter, page });
  useEffect(() => {
    latestListStateRef.current = { readFilter, page };
  }, [readFilter, page]);

  const runAction = async (key: string, action: () => Promise<void | false>, failure: string, refreshList = true) => {
    if (actionLockRef.current) return;
    actionLockRef.current = true;
    setPendingAction(key);
    try {
      const result = await action();
      if (result === false) return;
      announceNotificationsChanged('center');
      if (refreshList) await queryClient.invalidateQueries({ queryKey: notificationKeys.center });
    } catch (actionError) {
      toast(extractErrorMessage(actionError, failure), 'error');
    } finally {
      actionLockRef.current = false;
      setPendingAction(null);
    }
  };

  const handleMarkRead = (item: Notification) => runAction(`read:${item.notiSn}`, async () => {
    await executeGeneratedOperation(markAsReadOperation, { path: { notiSn: item.notiSn } });
  }, '알림을 읽음 처리하지 못했습니다.');

  const handleDelete = (item: Notification) =>
    runAction(`delete:${item.notiSn}`, async () => {
      const confirmed = await confirm({
        title: '알림 삭제',
        message: `'${item.notiTtlNm}' 알림을 삭제합니다. 되돌릴 수 없습니다.`,
        confirmText: '삭제',
        variant: 'destructive',
      });
      if (!confirmed) return false;
      await executeGeneratedOperation(deleteNotificationOperation, { path: { notiSn: item.notiSn } });
      toast('알림을 삭제했습니다.', 'success');
    }, '알림을 삭제하지 못했습니다.');

  const handleMarkAllRead = () => runAction('read-all', async () => {
    const updated = await executeGeneratedOperation(markAllAsReadOperation, {});
    if (latestListStateRef.current.readFilter === 'unread' && latestListStateRef.current.page > 1) {
      updateListState({ page: 1 });
    }
    toast(typeof updated === 'number' ? `알림 ${updated}건을 읽음 처리했습니다.` : '알림을 모두 읽음 처리했습니다.', 'success');
  }, '알림을 모두 읽음 처리하지 못했습니다.');

  /**
   * 목적지가 있는 알림은 읽음 처리 뒤 이동한다. 읽음 처리가 실패해도 이동은 막지 않는다. 다만 기다리는 사이 계정이나 권한이 바뀌었으면
   * (인증 세대) 이전 사용자가 고른 이동이라 버린다 — 화면을 내려도 이 함수는 끝까지 돌아, 그대로 옮기면 새 계정의 문서에서 이전 계정의
   * 목적지로 간다.
   */
  const openNotification = async (item: Notification) => {
    if (!item.linkUrl || actionLockRef.current) return;
    const originEpoch = getAuthorizationRequestEpoch();
    if (item.readYn === 'N') {
      await runAction(`open:${item.notiSn}`, async () => {
        await executeGeneratedOperation(markAsReadOperation, { path: { notiSn: item.notiSn } });
      }, '알림을 읽음 처리하지 못했습니다.', false);
    }
    if (getAuthorizationRequestEpoch() !== originEpoch) return;
    router.push(item.linkUrl);
  };

  const handleResetFilters = () => {
    updateListState({
      readFilter: 'all',
      category: ANY_CATEGORY,
      keyword: '',
      page: 1,
    });
    setResetToken((prev) => prev + 1);
  };

  const columns: Column<Notification>[] = [
    {
      header: '알림',
      accessor: (item) => (
        <div className="flex flex-col gap-1 py-1">
          <div className="flex items-center gap-2">
            {item.readYn === 'N' && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" aria-hidden="true" />}
            {item.linkUrl ? (
              <button
                type="button"
                aria-label={`${item.notiTtlNm} 열기`}
                disabled={pendingAction !== null}
                aria-busy={pendingAction === `open:${item.notiSn}`}
                onClick={() => void openNotification(item)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-sm text-left text-[length:var(--font-size-body)] text-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-60',
                  item.readYn === 'N' && 'font-semibold',
                )}
              >
                <span>{item.notiTtlNm}</span>
                <ExternalLink size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
              </button>
            ) : (
              <span className={cn('text-[length:var(--font-size-body)] text-foreground', item.readYn === 'N' && 'font-semibold')}>
                {item.notiTtlNm}
              </span>
            )}
            {item.readYn === 'N' && <span className="sr-only">(읽지 않음)</span>}
          </div>
          <p className="max-w-md truncate text-xs text-muted-foreground">{item.notiCn}</p>
        </div>
      ),
    },
    {
      header: '분류',
      accessor: (item) => (item.categoryNm ? (
        <div className="space-y-1">
          <span className="inline-flex items-center rounded bg-muted px-2 py-0.5 text-xs font-semibold text-muted-foreground">
            {item.categoryNm}
          </span>
          <span className="block break-keep text-xs text-muted-foreground">{item.notiSeNm}</span>
        </div>
      ) : <span className="text-xs text-muted-foreground">분류 없음</span>),
      className: 'lg:w-36',
    },
    {
      header: '발생 일시',
      accessor: (item) => <span className="whitespace-nowrap text-xs text-muted-foreground tabular-nums">{toSeoulDisplayDateTime(item.notiDt)}</span>,
      className: 'w-44 whitespace-nowrap',
    },
    {
      header: '관리',
      accessor: (item) => {
        const busy = pendingAction !== null;
        return (
          <div className="flex items-center justify-end gap-1">
            {item.readYn === 'N' && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`${item.notiTtlNm} 읽음 처리`}
                disabled={busy}
                aria-busy={pendingAction === `read:${item.notiSn}`}
                onClick={() => void handleMarkRead(item)}
              >
                <CheckCheck size={16} aria-hidden="true" />
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={`${item.notiTtlNm} 삭제`}
              disabled={busy}
              aria-busy={pendingAction === `delete:${item.notiSn}`}
              onClick={() => void handleDelete(item)}
            >
              <Trash2 size={16} aria-hidden="true" />
            </Button>
          </div>
        );
      },
      className: 'w-32 text-right',
    },
  ];

  const categoryLabel = settings.data?.find((group) => group.category === category)?.categoryNm ?? category;
  const activeFilterChips: ActiveFilterChip[] = [];
  if (readFilter !== 'all') {
    activeFilterChips.push({
      id: 'readFilter',
      label: `읽음: ${readFilter === 'unread' ? '읽지 않은 알림' : '읽은 알림'}`,
      onClear: () => updateListState({ readFilter: 'all', page: 1 }),
    });
  }
  if (category !== ANY_CATEGORY) {
    activeFilterChips.push({
      id: 'category',
      label: `분류: ${categoryLabel}`,
      onClear: () => updateListState({ category: ANY_CATEGORY, page: 1 }),
    });
  }
  if (keyword) {
    activeFilterChips.push({
      id: 'keyword',
      label: `검색어: ${keyword}`,
      onClear: () => updateListState({ keyword: '', page: 1 }),
    });
  }

  const emptyKind = readFilter === 'unread'
    ? '읽지 않은 알림이'
    : readFilter === 'read'
      ? '읽은 알림이'
      : category === ANY_CATEGORY
        ? '받은 알림이'
        : '알림이';
  const emptyText = `${category === ANY_CATEGORY ? '' : '이 분류에 '}${emptyKind} 없습니다.`;

  const hasAnyFilter = Boolean(keyword || readFilter !== 'all' || category !== ANY_CATEGORY);
  const recoveryActions: EmptyRecoveryAction[] = [];
  if (readFilter !== 'all') {
    recoveryActions.push({
      id: 'all-read-states',
      label: '전체 알림에서 찾기',
      onClick: () => updateListState({ readFilter: 'all', page: 1 }),
    });
  }
  if (category !== ANY_CATEGORY) {
    recoveryActions.push({
      id: 'all-categories',
      label: '모든 분류에서 찾기',
      onClick: () => updateListState({ category: ANY_CATEGORY, page: 1 }),
    });
  }
  if (keyword) {
    recoveryActions.push({
      id: 'clear-keyword',
      label: '검색어 없이 찾기',
      onClick: () => {
        updateListState({ keyword: '', page: 1 });
        setResetToken((prev) => prev + 1);
      },
    });
  }

  const showEmptyRecovery = !listQuery.isPending
    && !recovering
    && !error
    && !(listQuery.isPlaceholderData && listQuery.isFetching)
    && items.length === 0
    && total === 0
    && hasAnyFilter;

  return (
    <WorkListPage
      title="알림 센터"
      breadcrumbItems={[{ label: '나의 업무' }, { label: '알림 센터' }]}
      actions={headerActions}
      filterStateKey="notifications"
      activeFilters={activeFilterChips}
      totalCount={listQuery.data ? total : undefined}
      filter={(
        <KeywordFilter
          label="알림 검색어"
          searchHint="알림 제목 또는 내용"
          placeholder="알림 제목 또는 내용 검색"
          value={keyword}
          resetToken={resetToken}
          inputRef={keywordInputRef}
          clearable
          resetOnEscape
          showDraftNotice
          onSearch={(next) => updateListState({ keyword: next.trim(), page: 1 })}
          onReset={handleResetFilters}
          leading={(
            <div className="flex flex-wrap items-center gap-2">
              <div className={SEGMENT_LIST_CLASS} role="group" aria-label="읽음 조건">
                {READ_FILTERS.map((filter) => (
                  <button
                    key={filter.id}
                    type="button"
                    aria-pressed={readFilter === filter.id}
                    className={segmentItemClass(readFilter === filter.id)}
                    onClick={() => updateListState({ readFilter: filter.id, page: 1 })}
                  >
                    {filter.label}
                    {filter.id === 'unread' && unreadCount !== null && ` ${unreadCount.toLocaleString()}건`}
                  </button>
                ))}
              </div>
              <CategoryFilter
                value={category}
                settings={settings}
                onChange={(next) => updateListState({ category: next, page: 1 })}
              />
            </div>
          )}
        />
      )}
      toolbarActions={(
        <div className="flex flex-wrap items-center gap-2">
          <ResultSort
            label="정렬 기준"
            value={sortDir}
            options={[
              { value: 'desc', label: '최신순' },
              { value: 'asc', label: '오래된순' },
            ]}
            onChange={(next) => updateListState({ sortDir: next, page: 1 })}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="gap-2"
              disabled={pendingAction !== null || unreadCount === 0}
              aria-busy={pendingAction === 'read-all'}
              onClick={() => void handleMarkAllRead()}
            >
              <CheckCheck size={16} aria-hidden="true" /> 받은 알림 모두 읽음
            </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="outline"
              aria-label="알림 목록 새로고침"
              onClick={refresh}
            >
              <RefreshCw size={16} aria-hidden="true" />
            </Button>
          </div>
        </div>
      )}
    >
      <StandardDataTable
        accessibleLabel="받은 알림 목록"
        keyField="notiSn"
        columns={columns}
        data={items}
        stickyHeader={false}
        loading={listQuery.isPending || recovering}
        refreshing={listQuery.isPlaceholderData && listQuery.isFetching}
        error={error}
        onRetry={refresh}
        emptyMessage={emptyResultMessage(keyword, emptyText)}
        pagination={{
          currentPage: page,
          totalPages,
          onPageChange: (next) => updateListState({ page: next }),
          pageSize,
          onPageSizeChange: (size) => updateListState({ pageUnit: size, page: 1 }),
        }}
      />
      {showEmptyRecovery && (
        <EmptyRecoveryBar
          actions={recoveryActions}
          onResetAll={handleResetFilters}
          focusTargetRef={keywordInputRef}
          className="mt-3"
        />
      )}
    </WorkListPage>
  );
}
