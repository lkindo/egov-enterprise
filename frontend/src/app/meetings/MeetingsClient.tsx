'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { WorkListPage } from '@/app/components/patterns/work-list-page';
import { SEGMENT_LIST_CLASS, segmentItemClass } from '@/app/components/ui/segment-styles';
import { StandardDataTable, type Column } from '@/app/components/ui/standard-data-table';
import { MeetingStartDialog } from '@/components/business/meeting/MeetingStartDialog';
import { MeetingTodoButton } from '@/components/business/meeting/MeetingTodoButton';
import { MeetingStatusBadge, meetingWhen, personName, todoProgress } from '@/components/business/meeting/meeting-text';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { toDisplayYmd } from '@/lib/format-date';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { meetingKeys, meetingService, type MeetingFilter, type MeetingMyTodo, type MeetingSummary } from '@/services/business/meeting/meetingService';

const VIEWS = [{ value: 'mine', label: '회의록' }, { value: 'todos', label: '내 할 일' }, { value: 'everyone', label: '모든 회의록' }] as const;
type View = (typeof VIEWS)[number]['value'];
const FILTERS: readonly { value: MeetingFilter; label: string }[] = [
  { value: 'ALL', label: '전체' }, { value: 'DRAFT', label: '작성 중' }, { value: 'CFMTN', label: '확정' },
];
const LIST_DEFAULTS = { view: 'mine', status: 'ALL', keyword: '', page: 1, size: 20 };
const TODO_DEFAULTS = { state: 'OPEN', page: 1, size: 20 };

const MEETING_COLUMNS: Column<MeetingSummary>[] = [
  { header: '제목', className: 'min-w-[12rem]', accessor: (item) => <Link href={`/meetings/${item.mtgSn}`} className="font-medium text-foreground underline-offset-4 hover:underline wrap-anywhere">{item.mtgNm}</Link> },
  { header: '때', className: 'w-48', accessor: (item) => <span className="tabular-nums">{meetingWhen(item)}</span> },
  { header: '장소', className: 'break-keep wrap-anywhere lg:w-40', accessor: (item) => item.mtgPlcNm || '-' },
  { header: '쓴 사람', className: 'w-32 break-keep', accessor: (item) => (item.mine ? '나' : personName(item.authorNm)) },
  { header: '상태', className: 'w-24', accessor: (item) => <MeetingStatusBadge status={item.mtgSttsCd} /> },
  { header: '확인', className: 'w-24 text-right', accessor: (item) => <span className="tabular-nums">{item.mtgSttsCd === 'CFMTN' ? `${item.acknowledged}/${item.attendees}` : '-'}</span> },
];

function Segments<T extends string>({ label, items, value, onChange }: { label: string; items: readonly { value: T; label: string }[]; value: T; onChange: (next: T) => void }) {
  return (
    <div role="group" aria-label={label} className={SEGMENT_LIST_CLASS}>
      {items.map((item) => (
        <button key={item.value} type="button" aria-pressed={value === item.value} className={segmentItemClass(value === item.value)} onClick={() => onChange(item.value)}>{item.label}</button>
      ))}
    </div>
  );
}

/** 내가 적었거나 참석한 회의록과 회의에서 맡은 할 일. 상세에 다녀와도 고른 조건이 그대로 남는다. */
export default function MeetingsClient() {
  const router = useRouter();
  const { user } = useAuth();
  const [starting, setStarting] = useState(false);
  const [state, setState] = useSessionListState('meetings:list', LIST_DEFAULTS);
  const views = VIEWS.filter((view) => view.value !== 'everyone' || canPermission(user, 'MTG_READ_ALL'));
  const view: View = views.find((candidate) => candidate.value === state.view)?.value ?? 'mine';
  const status = FILTERS.find((filter) => filter.value === state.status)?.value ?? 'ALL';
  const switcher = <Segments label="보기" items={views} value={view} onChange={(next) => setState({ view: next, page: 1 })} />;
  const actions = (
    <>
      {switcher}
      {/* 만든 뒤 이어서 적어야 하므로 고칠 권한까지 있어야 시작한다. */}
      {canPermission(user, 'MTG_CREATE') && canPermission(user, 'MTG_UPDATE') && <Button type="button" size="sm" onClick={() => setStarting(true)}><Plus size={16} aria-hidden="true" /> 회의록 쓰기</Button>}
    </>
  );
  const dialog = starting && <MeetingStartDialog onClose={() => setStarting(false)} onCreated={(created) => router.push(`/meetings/${created}`)} />;
  if (view === 'todos') return <MyTodos actions={actions} dialog={dialog} />;
  return (
    <MeetingList everyone={view === 'everyone'} status={status} keyword={state.keyword} page={state.page} size={state.size} actions={actions} dialog={dialog}
      onChange={setState} />
  );
}

interface FrameProps { actions: React.ReactNode; dialog: React.ReactNode }

function MeetingList({ everyone, status, keyword, page, size, actions, dialog, onChange }: FrameProps & {
  everyone: boolean; status: MeetingFilter; keyword: string; page: number; size: number; onChange: (next: Partial<typeof LIST_DEFAULTS>) => void;
}) {
  const meetings = useQuery({
    queryKey: [...meetingKeys.list, everyone, status, keyword, size, page],
    queryFn: () => meetingService.search({ everyone, status, ...(keyword ? { keyword } : {}), page, size }),
    staleTime: 0,
    refetchOnWindowFocus: true,
    throwOnError: false,
  });
  const recovering = useQueryPageClamp({ query: meetings, page, size, keyForPage: (next) => [...meetingKeys.list, everyone, status, keyword, size, next] as const, onPageChange: (next) => onChange({ page: next }) });
  const total = meetings.data?.total ?? 0;
  return (
    <WorkListPage
      title="회의록"
      description="회의에서 정한 일과 맡은 일을 남깁니다. 쓴 사람과 참석자만 볼 수 있습니다."
      breadcrumbItems={[{ label: '나의 업무' }, { label: '회의록' }]}
      totalCount={meetings.data === undefined ? undefined : total}
      actions={actions}
      filter={<KeywordFilter label="회의록 찾기" placeholder="제목" value={keyword} clearable onSearch={(next) => onChange({ keyword: next.trim(), page: 1 })} />}
      toolbarActions={<Segments label="상태" items={FILTERS} value={status} onChange={(next) => onChange({ status: next, page: 1 })} />}
    >
      <StandardDataTable
        accessibleLabel={everyone ? '모든 회의록' : '내 회의록'}
        columns={MEETING_COLUMNS}
        data={meetings.data?.list ?? []}
        keyField="mtgSn"
        loading={meetings.isPending || recovering}
        error={meetings.isError ? meetings.error : null}
        onRetry={() => { void meetings.refetch(); }}
        emptyMessage={emptyResultMessage(keyword, status === 'ALL' ? '아직 회의록이 없습니다.' : `${status === 'CFMTN' ? '확정한' : '작성 중인'} 회의록이 없습니다.`)}
        pagination={{
          currentPage: page, totalPages: Math.ceil(total / size), onPageChange: (next) => onChange({ page: next }),
          pageSize: size, onPageSizeChange: (next) => onChange({ size: next, page: 1 }),
        }}
      />
      {dialog}
    </WorkListPage>
  );
}

const TODO_FILTERS = [
  { value: 'OPEN', label: '남은 일', empty: '남은 일이 없습니다.' }, { value: 'JOB', label: '부서 업무로 만든 일', empty: '부서 업무로 만든 일이 없습니다.' },
  { value: 'DONE', label: '끝낸 일', empty: '끝낸 일이 없습니다.' },
] as const;

function MyTodos({ actions, dialog }: FrameProps) {
  const [{ state, page, size }, setState] = useSessionListState('meetings:todos', TODO_DEFAULTS);
  const filter = TODO_FILTERS.find((candidate) => candidate.value === state) ?? TODO_FILTERS[0];
  const todos = useQuery({
    queryKey: [...meetingKeys.todos, filter.value, size, page],
    queryFn: () => meetingService.getMyTodos({ state: filter.value, page, size }),
    staleTime: 0,
    refetchOnWindowFocus: true,
    throwOnError: false,
  });
  const recovering = useQueryPageClamp({ query: todos, page, size, keyForPage: (next) => [...meetingKeys.todos, filter.value, size, next] as const, onPageChange: (next) => setState({ page: next }) });
  const total = todos.data?.total ?? 0;
  const columns: Column<MeetingMyTodo>[] = [
    { header: '할 일', className: 'min-w-[12rem] wrap-anywhere', accessor: (item) => item.todoNm },
    { header: '기한', className: 'w-28', accessor: (item) => <span className="tabular-nums">{item.ddlnYmd ? toDisplayYmd(item.ddlnYmd) : '-'}</span> },
    { header: '회의', className: 'min-w-[10rem]', accessor: (item) => <Link href={`/meetings/${item.mtgSn}`} className="underline-offset-4 hover:underline wrap-anywhere">{item.mtgNm}</Link> },
    { header: '진행', className: 'w-36', accessor: (item) => (item.job?.deptTaskSn
      ? <Link href={`/smart-toolkit/dept-job/${item.job.deptTaskSn}`} className="text-primary underline-offset-4 hover:underline">{todoProgress(item)}</Link> : todoProgress(item)) },
    { header: '표시', className: 'w-28 text-right', accessor: (item) => <MeetingTodoButton todo={item} mtgSn={item.mtgSn} cfmtnCycl={item.cfmtnCycl} /> },
  ];
  return (
    <WorkListPage
      title="회의록"
      description="확정된 회의록에서 내가 맡은 할 일입니다. 부서 업무로 만든 할 일은 그 업무에서 완료합니다."
      breadcrumbItems={[{ label: '나의 업무' }, { label: '회의록' }]}
      totalCount={todos.data === undefined ? undefined : total}
      actions={actions}
      toolbarActions={<Segments label="할 일 상태" items={TODO_FILTERS} value={filter.value} onChange={(next) => setState({ state: next, page: 1 })} />}
    >
      <StandardDataTable
        accessibleLabel="내 할 일"
        columns={columns}
        data={todos.data?.list ?? []}
        keyField="mtgTodoSn"
        loading={todos.isPending || recovering}
        error={todos.isError ? todos.error : null}
        onRetry={() => { void todos.refetch(); }}
        emptyMessage={filter.empty}
        pagination={{
          currentPage: page, totalPages: Math.ceil(total / size), onPageChange: (next) => setState({ page: next }),
          pageSize: size, onPageSizeChange: (next) => setState({ size: next, page: 1 }),
        }}
      />
      {dialog}
    </WorkListPage>
  );
}
