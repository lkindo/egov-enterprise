/**
 * 🧭 사용자 목록 조건·열·부서 소속 인원 계약 — /admin/user/manage (DIP B5 F4, 2026-09-26).
 *
 * 검증 축:
 *   1) 사용자 탭은 계정 상태·소속 부서·로그인 잠금 열을 보이고, 서버가 싣는 값을 그대로 말한다.
 *   2) 세 조건은 서버 쿼리 이름 그대로 나가며, 조건이 바뀌면 1페이지(page 0)로 돌아가고 초기화는 조건을 모두 푼다.
 *   3) 조건 결과가 없으면 '데이터 없음' 이 아니라 '조건에 맞는 사용자가 없습니다' 다(G15).
 *   4) 부재 탭에는 사용자 탭의 상태·잠금 조건을 두지 않는다.
 *   5) 부서 상세는 직속 소속 인원 수와 앞 20명의 이름을 보이고, 나머지는 '외 N명' 으로 말한다.
 */
import { Suspense } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import UserOrgHubClient from '../UserOrgHubClient';
import { OrgPolicyPanel } from '../UserOrgHubParts';
import { userAdminService } from '@/services/foundation/system/UserAdminService';
import { userAbsenceAdminService } from '@/services/foundation/system/UserAbsenceAdminService';
import { userOrgKeys } from '@/queries/user-org-keys';

const { mockToast, mockConfirm, mockSearch } = vi.hoisted(() => ({
  mockToast: vi.fn(),
  mockConfirm: vi.fn(),
  mockSearch: { query: '' },
}));

// 다른 관리 화면으로 가는 길은 라우트와 같은 판정(canOpenPage)으로 보인다 — 목적지 권한을 가진 관리자로 렌더한다.
const policyView = vi.hoisted(() => ({ permissions: undefined as string[] | undefined }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { permissions: policyView.permissions ?? ['AUTHRT_READ', 'LOGIN_POL_READ', 'POLICY_READ', 'USER_CREATE', 'USER_UPDATE', 'USER_PASSWORD', 'USER_STATUS', 'USER_DEPT', 'USER_DELETE', 'DEPT_CREATE', 'DEPT_UPDATE', 'DEPT_DELETE', 'ABSENCE_UPDATE'], authorizationVersion: 'v1' } }) }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/admin/user/manage',
  useSearchParams: () => new URLSearchParams(mockSearch.query),
}));

vi.mock('@dnd-kit/core', () => ({
  DndContext: ({ children }: any) => <>{children}</>,
  DragOverlay: () => null,
  KeyboardSensor: function KeyboardSensor() {},
  PointerSensor: function PointerSensor() {},
  useSensor: () => ({}),
  useSensors: () => [],
  closestCenter: vi.fn(),
  defaultDropAnimationSideEffects: () => ({}),
  MeasuringStrategy: { Always: 'always' },
}));
vi.mock('@dnd-kit/sortable', () => ({
  arrayMove: (items: any[]) => items,
  SortableContext: ({ children }: any) => <>{children}</>,
  sortableKeyboardCoordinates: vi.fn(),
  verticalListSortingStrategy: {},
  useSortable: () => ({ attributes: {}, listeners: {}, setNodeRef: vi.fn(), transform: null, transition: undefined, isDragging: false }),
}));
vi.mock('@dnd-kit/utilities', () => ({ CSS: { Translate: { toString: () => '' } } }));

vi.mock('@/components/ui/input', () => ({ Input: (props: any) => <input {...props} /> }));
vi.mock('@/components/ui/button', () => ({
  Button: ({ children, onClick, disabled, type: _t, variant: _v, size: _s, className: _c, ...rest }: any) => (
    <button type="button" onClick={onClick} disabled={disabled} {...rest}>{children}</button>
  ),
}));
vi.mock('@/components/ui/tooltip', () => ({
  TooltipProvider: ({ children }: any) => <>{children}</>,
  Tooltip: ({ children }: any) => <>{children}</>,
  TooltipTrigger: ({ children }: any) => <>{children}</>,
  TooltipContent: () => null,
}));
vi.mock('@/app/components/layout/page-header', () => ({
  PageHeader: ({ title, actions }: any) => <div><h1>{title}</h1>{actions}</div>,
}));
vi.mock('@/components/ui/hub/HubSectionCard', () => ({
  HubSectionCard: ({ children }: any) => <section>{children}</section>,
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mockToast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mockConfirm }));
vi.mock('@/app/components/ui/status-displays', () => ({
  ErrorStateDisplay: ({ error }: any) => <div role="alert">{String(error)}</div>,
}));
vi.mock('@/lib/hooks/use-debounced-value', () => ({ useDebouncedValue: (value: any) => value }));
vi.mock('@/app/components/ui/standard-modal', () => ({ StandardModal: () => null }));

// 부재 상태·조치는 표의 열 accessor 안에 산다 — 열을 실제로 렌더하는 표 mock 이어야 보인다.
vi.mock('@/app/components/ui/standard-data-table', () => ({
  StandardDataTable: ({ columns, data, emptyMessage, accessibleLabel, onRowClick, rowActionLabel, rowActionText, selectionScope, serverSort }: any) => (
    <div data-testid="table-wrap" data-selection-scope={selectionScope ?? ''}>
    {serverSort ? (
      <button type="button" data-testid="mock-sort-name" onClick={() => serverSort.onSortChange({ sortBy: 'userNm', sortDir: 'asc' })}>
        이름 정렬
      </button>
    ) : null}
    <table aria-label={accessibleLabel}>
      <thead>
        <tr>{(columns ?? []).map((column: any, index: number) => <th key={index}>{column.header}</th>)}</tr>
      </thead>
      <tbody>
        {(data ?? []).length === 0 && <tr><td>{emptyMessage}</td></tr>}
        {(data ?? []).map((item: any, rowIndex: number) => (
          <tr key={item.userId ?? rowIndex}>
            {(columns ?? []).map((column: any, columnIndex: number) => (
              <td key={columnIndex}>
                {typeof column.accessor === 'function'
                  ? column.accessor(item, rowIndex)
                  : String(item[column.accessor] ?? '')}
              </td>
            ))}
            {onRowClick ? (
              <td>
                <button
                  type="button"
                  aria-label={typeof rowActionLabel === 'function' ? rowActionLabel(item, rowIndex) : rowActionLabel}
                  onClick={() => onRowClick(item)}
                >
                  {typeof rowActionText === 'function' ? rowActionText(item, rowIndex) : (rowActionText ?? rowActionLabel)}
                </button>
              </td>
            ) : null}
          </tr>
        ))}
      </tbody>
    </table>
    </div>
  ),
}));

vi.mock('@/components/admin/user/UserManageForm', () => ({ UserManageForm: () => null }));
vi.mock('@/components/admin/user/DepartmentForm', () => ({ DepartmentForm: () => null }));
vi.mock('@/components/admin/user/AdminPasswordResetForm', () => ({ AdminPasswordResetForm: () => null }));
vi.mock('@/app/actions/deptActions', () => ({ saveDeptHierarchyAction: vi.fn() }));
vi.mock('@/app/actions/userActions', () => ({
  bulkUpdateUserStatusAction: vi.fn(),
  bulkMoveUserDeptAction: vi.fn(),
  bulkDeleteUsersAction: vi.fn(),
  bulkUpdateUserRoleAction: vi.fn(),
}));
vi.mock('@/services/foundation/system/UserAdminService', () => ({
  userAdminService: { getUserList: vi.fn(), getUser: vi.fn() },
}));
vi.mock('@/services/foundation/system/DeptAdminService', () => ({
  deptAdminService: { getDeptTree: vi.fn() },
}));
vi.mock('@/services/foundation/system/UserAbsenceAdminService', async (importOriginal) => {
  // ABSENT/PRESENT 상수는 실제 모듈 값을 그대로 쓴다 — 테스트가 어휘를 따로 지어내면
  // 서버 계약이 바뀌어도 이 테스트만 green 으로 남는다.
  const actual = await importOriginal<typeof import('@/services/foundation/system/UserAbsenceAdminService')>();
  return {
    ...actual,
    userAbsenceAdminService: { getAbsences: vi.fn(), getAbsence: vi.fn(), updateAbsence: vi.fn(), getAbsentToday: vi.fn() },
  };
});

import { deptAdminService } from '@/services/foundation/system/DeptAdminService';

const LOCKED_PENDING = { userId: 'kim01', userNm: '김대기', esntlId: 'E-1', userSttsCd: 'A', ognzId: 'ORG_B', lckYn: 'Y' };
const ACTIVE_NO_DEPT = { userId: 'lee02', userNm: '이정상', esntlId: 'E-2', userSttsCd: 'P', lckYn: 'N' };
const listPage = { list: [LOCKED_PENDING, ACTIVE_NO_DEPT], total: 2, page: 1, size: 10, totalPage: 1 };
const DEPTS = [{ ognzId: 'ORG_B', ognzNm: '기획팀' }];

function resolvedThenable<T>(value: T): Promise<T> {
  const thenable = Promise.resolve(value) as Promise<T> & { status?: string; value?: T };
  thenable.status = 'fulfilled';
  thenable.value = value;
  return thenable;
}

function renderHub(defaultTab: 'USERS' | 'DEPTS' | 'ABSENCES' = 'USERS') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <Suspense fallback={<div>loading</div>}>
        <UserOrgHubClient
          defaultTab={defaultTab}
          usersPromise={resolvedThenable(null)}
          deptsPromise={resolvedThenable(null)}
        />
      </Suspense>
    </QueryClientProvider>,
  );
}

function lastListQuery() {
  const calls = vi.mocked(userAdminService.getUserList).mock.calls;
  return calls[calls.length - 1]?.[0];
}

describe('UserOrgHubClient — 사용자 목록 조건·열·부서 소속 인원 (DIP B5 F4)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSearch.query = '';
    vi.mocked(userAdminService.getUserList).mockResolvedValue(listPage as any);
    vi.mocked(deptAdminService.getDeptTree).mockResolvedValue(DEPTS);
    vi.mocked(userAbsenceAdminService.getAbsences).mockResolvedValue([] as any);
    vi.mocked(userAbsenceAdminService.getAbsentToday).mockResolvedValue({ ymd: '20261224', userIds: [] });
  });

  it('조직 정책은 열 수 있는 화면만 안내하고 권한이 없으면 빈 상태를 보인다', async () => {
    policyView.permissions = ['LOGIN_POL_READ'];
    try {
      const onNavigate = vi.fn();
      const { rerender } = render(<OrgPolicyPanel onNavigate={onNavigate} />);
      expect(screen.getAllByRole('button')).toHaveLength(1);
      await userEvent.click(screen.getByRole('button', { name: /로그인 정책 관리/ }));
      expect(onNavigate).toHaveBeenCalledWith('/admin/security/login-policy');
      policyView.permissions = [];
      rerender(<OrgPolicyPanel onNavigate={onNavigate} />);
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent('열 수 있는 정책 화면이 없습니다');
    } finally {
      policyView.permissions = undefined;
    }
  });

  it('사용자 탭은 계정 상태·부서·잠금 열을 서버 값대로 보인다', async () => {
    renderHub();

    const lockedRow = (await screen.findByText('김대기')).closest('tr') as HTMLElement;
    await waitFor(() => expect(within(lockedRow).getByText('기획팀 (ORG_B)')).toBeInTheDocument());
    expect(within(lockedRow).getByText('승인 대기')).toBeInTheDocument();
    expect(within(lockedRow).getByText('로그인 잠김')).toBeInTheDocument();

    const activeRow = screen.getByText('이정상').closest('tr') as HTMLElement;
    expect(within(activeRow).getByText('정상')).toBeInTheDocument();
    expect(within(activeRow).getByText('미지정')).toBeInTheDocument();
    expect(within(activeRow).queryByText('로그인 잠김')).toBeNull();

    // 열이 많은 표는 칸을 최소 폭까지 줄인다 — 짧은 고정 라벨은 음절 사이에서 꺾이지 않게 한 줄로 둔다.
    for (const label of ['승인 대기', '로그인 잠김']) expect(within(lockedRow).getByText(label)).toHaveClass('whitespace-nowrap');
    for (const label of ['정상', '미지정']) expect(within(activeRow).getByText(label)).toHaveClass('whitespace-nowrap');
  });

  it('사용자 목록 표는 화면에 맞는 이름을 갖는다', async () => {
    renderHub();

    expect(await screen.findByRole('table', { name: '사용자 목록' })).toBeInTheDocument();
  });

  it('선택 상자 안의 항목명을 누르면 해당 조건으로 초점이 이동한다', async () => {
    const user = userEvent.setup();
    renderHub();
    await screen.findByText('김대기');

    for (const name of ['계정 상태', '소속 부서', '로그인 잠금']) {
      const select = screen.getByRole('combobox', { name });
      const label = within(select.parentElement!).getByText(name);
      expect(label).toHaveAttribute('for', select.id);
      expect(label).toBeVisible();
      expect(select.parentElement).toHaveClass('flex', 'items-center', 'border-input');
      expect(select).toHaveDisplayValue('전체');
      await user.click(label);
      expect(select).toHaveFocus();
    }

    const search = screen.getByRole('textbox', { name: '사용자 검색' });
    expect(search).toHaveAttribute('placeholder', '이름·로그인 ID');
    expect(search).toHaveAccessibleDescription('사용자 이름·로그인 ID');
  });

  it('조건은 서버 쿼리 이름 그대로 나가고 1페이지로 돌아가며, 초기화는 조건을 모두 푼다', async () => {
    const user = userEvent.setup();
    renderHub();
    await screen.findByText('김대기');
    await waitFor(() => expect(screen.getByRole('option', { name: '기획팀' })).toBeInTheDocument());

    await user.selectOptions(screen.getByLabelText('계정 상태'), 'A');
    await waitFor(() => expect(lastListQuery()).toMatchObject({ page: 1, userSttsCd: 'A' }));

    await user.selectOptions(screen.getByLabelText('소속 부서'), 'ORG_B');
    await user.selectOptions(screen.getByLabelText('로그인 잠금'), 'Y');
    await waitFor(() => expect(lastListQuery()).toMatchObject({ page: 1, userSttsCd: 'A', ognzId: 'ORG_B', lckYn: 'Y' }));
    for (const [name, value] of [['계정 상태', '승인 대기'], ['소속 부서', '기획팀'], ['로그인 잠금', '잠김']] as const) {
      const select = screen.getByRole('combobox', { name });
      expect(select).toHaveDisplayValue(value);
      if (name === '소속 부서') expect(select).toHaveAttribute('title', '기획팀 (ORG_B)');
      expect(within(select.parentElement!).getByText(name)).toBeVisible();
    }

    await user.click(screen.getByRole('button', { name: '초기화' }));
    await waitFor(() => {
      const query = lastListQuery() as Record<string, unknown>;
      expect(query).not.toHaveProperty('userSttsCd');
      expect(query).not.toHaveProperty('ognzId');
      expect(query).not.toHaveProperty('lckYn');
    });
    expect(screen.getByLabelText('계정 상태')).toHaveValue('');
    expect(screen.getByLabelText('소속 부서')).toHaveDisplayValue('전체');
    expect(screen.getByLabelText('로그인 잠금')).toHaveDisplayValue('전체');
  });

  it('조건 결과가 없으면 데이터가 없다고 말하지 않는다(G15)', async () => {
    const user = userEvent.setup();
    renderHub();
    await screen.findByText('김대기');
    vi.mocked(userAdminService.getUserList).mockResolvedValue({ list: [], total: 0, page: 1, size: 10, totalPage: 0 } as any);

    await user.selectOptions(screen.getByLabelText('로그인 잠금'), 'Y');

    expect(await screen.findByText('조건에 맞는 사용자가 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText('데이터가 존재하지 않습니다.')).toBeNull();
  });

  it('부재 탭에는 사용자 탭의 상태·잠금 조건과 권한 없는 부재 필터를 두지 않는다', async () => {
    renderHub('ABSENCES');
    await screen.findByText('김대기');

    expect(screen.queryByRole('checkbox', { name: '부재자만 보기' })).toBeNull();
    expect(screen.queryByLabelText('계정 상태')).toBeNull();
    expect(screen.queryByLabelText('로그인 잠금')).toBeNull();
  });

  it('부서 상세는 직속 소속 인원 수와 앞 20명의 이름을 보이고 나머지를 외 N명으로 말한다', async () => {
    const members = Array.from({ length: 20 }, (_, index) => ({ userId: 'm' + (index + 1), userNm: '구성원' + (index + 1) }));
    vi.mocked(userAdminService.getUserList).mockImplementation(async (params: any) => (
      params?.ognzId === 'ORG_B'
        ? { list: members, total: 22, page: 1, size: 20, totalPage: 2 }
        : listPage
    ) as any);
    const user = userEvent.setup();
    renderHub('DEPTS');

    const deptButton = (await screen.findByText('기획팀')).closest('button') as HTMLElement;
    await user.click(deptButton);

    await waitFor(() => expect(userAdminService.getUserList).toHaveBeenCalledWith({ page: 1, size: 20, ognzId: 'ORG_B' }));
    expect(await screen.findByText(/^22명 — 구성원1, .*구성원20 외 2명$/)).toBeInTheDocument();
  });

  it('새로고침은 부서 상세의 소속 인원도 다시 읽는다 — 사용자·부서만 다시 읽으면 옛 인원이 남는다', async () => {
    let members = [{ userId: 'm1', userNm: '구성원1' }];
    vi.mocked(userAdminService.getUserList).mockImplementation(async (params: any) => (
      params?.ognzId === 'ORG_B'
        ? { list: members, total: members.length, page: 1, size: 20, totalPage: 1 }
        : listPage
    ) as any);
    const user = userEvent.setup();
    renderHub('DEPTS');
    await user.click((await screen.findByText('기획팀')).closest('button') as HTMLElement);
    expect(await screen.findByText('1명 — 구성원1')).toBeInTheDocument();

    members = [{ userId: 'm1', userNm: '구성원1' }, { userId: 'm2', userNm: '구성원2' }];
    await user.click(screen.getByRole('button', { name: '새로고침' }));

    expect(await screen.findByText('2명 — 구성원1, 구성원2')).toBeInTheDocument();
  });

  it('0건 검색 뒤 다음 검색어의 응답을 기다리는 동안 새 검색어에 대해 없다고 말하지 않는다', async () => {
    // 부서 트리는 검색어가 바뀌는 동안 이전 결과를 유지한다. 이전 결과가 0건이면 그 빈 목록이
    // 새 검색어의 결과처럼 보이므로, 응답 전에는 조회 중임을 알린다(G15).
    let resolveNext: (value: typeof DEPTS) => void = () => {};
    vi.mocked(deptAdminService.getDeptTree).mockImplementation(async (keyword?: string) => {
      if (keyword === '없는부서') return [];
      if (keyword === '기획') return new Promise((resolve) => { resolveNext = resolve; });
      return DEPTS;
    });
    const user = userEvent.setup();
    renderHub('DEPTS');
    await screen.findByText('기획팀');

    const search = screen.getByRole('textbox', { name: '부서 검색' });
    await user.type(search, '없는부서{Enter}');
    expect(await screen.findByText("'없는부서' 에 해당하는 부서가 없습니다.")).toBeInTheDocument();

    await user.clear(search);
    await user.type(search, '기획{Enter}');
    await waitFor(() => expect(deptAdminService.getDeptTree).toHaveBeenCalledWith('기획'));
    expect(await screen.findByText('부서를 불러오는 중…')).toHaveAttribute('role', 'status');
    expect(screen.queryByText("'기획' 에 해당하는 부서가 없습니다.")).not.toBeInTheDocument();

    await act(async () => { resolveNext(DEPTS); });
    expect(await screen.findByText('기획팀')).toBeInTheDocument();
    expect(screen.queryByText('부서를 불러오는 중…')).not.toBeInTheDocument();
  });

  it('소속 인원이 없으면 없음, 조회에 실패하면 불러오지 못했다고 말한다', async () => {
    vi.mocked(userAdminService.getUserList).mockImplementation(async (params: any) => (
      params?.ognzId === 'ORG_B' ? { list: [], total: 0, page: 1, size: 20, totalPage: 0 } : listPage
    ) as any);
    const user = userEvent.setup();
    const view = renderHub('DEPTS');
    await user.click((await screen.findByText('기획팀')).closest('button') as HTMLElement);
    expect(await screen.findByText('없음')).toBeInTheDocument();
    view.unmount();

    vi.mocked(userAdminService.getUserList).mockImplementation(async (params: any) => {
      if (params?.ognzId === 'ORG_B') throw new Error('boom');
      return listPage as any;
    });
    renderHub('DEPTS');
    await user.click((await screen.findByText('기획팀')).closest('button') as HTMLElement);
    expect(await screen.findByText('불러오지 못했습니다')).toBeInTheDocument();
  });

  it('적용된 조회 조건이 요약 칩으로 노출되고 × 해제 시 1페이지로 재조회한다', async () => {
    const user = userEvent.setup();
    renderHub('USERS');
    await screen.findByText('김대기');

    await user.selectOptions(screen.getByLabelText('계정 상태'), 'A');
    await user.selectOptions(screen.getByLabelText('로그인 잠금'), 'Y');

    const details = screen.getByTestId('work-list-filter') as HTMLDetailsElement;
    await user.click(details.querySelector('summary')!);
    expect(details.open).toBe(false);

    const chipList = screen.getByTestId('work-list-active-filters');
    expect(within(chipList).getByText('계정 상태: 승인 대기')).toBeInTheDocument();
    expect(within(chipList).getByText('로그인 잠금: 잠김')).toBeInTheDocument();

    const clearStatusBtn = within(chipList).getByRole('button', { name: '계정 상태: 승인 대기 해제' });
    await user.click(clearStatusBtn);

    await waitFor(() => {
      expect(within(screen.getByTestId('work-list-active-filters')).queryByText('계정 상태: 승인 대기')).not.toBeInTheDocument();
      const query = lastListQuery() as Record<string, unknown>;
      expect(query).toMatchObject({ page: 1, lckYn: 'Y' });
      expect(query).not.toHaveProperty('userSttsCd');
    });
  });

  it('상세 패널을 열면 목록 표를 핵심 열로 축약하고, 닫으면 전체 열을 복원한다', async () => {
    const user = userEvent.setup();
    renderHub('USERS');
    await screen.findByText('김대기');

    const table = screen.getByRole('table', { name: '사용자 목록' });
    expect(within(table).getByRole('columnheader', { name: '부서 · 직함' })).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: '연락처 · 이메일' })).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: '등록일' })).toBeInTheDocument();

    await user.click(within(table).getByRole('button', { name: '김대기 상세 열기' }));

    expect(within(table).getByRole('columnheader', { name: '이름' })).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: '사용자 ID' })).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: '상태' })).toBeInTheDocument();
    expect(within(table).queryByRole('columnheader', { name: '부서 · 직함' })).not.toBeInTheDocument();
    expect(within(table).queryByRole('columnheader', { name: '연락처 · 이메일' })).not.toBeInTheDocument();
    expect(within(table).queryByRole('columnheader', { name: '등록일' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '상세 닫기' }));

    expect(within(table).getByRole('columnheader', { name: '부서 · 직함' })).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: '연락처 · 이메일' })).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: '등록일' })).toBeInTheDocument();
  });

  it('이름·사용자 ID·부재 열의 줄바꿈이 막히지 않는다(whitespace-nowrap 미적용)', async () => {
    renderHub('USERS');
    await screen.findByText('김대기');
    const nameText = screen.getByText('김대기');
    const idText = screen.getByText('kim01');
    expect(nameText).not.toHaveClass('whitespace-nowrap');
    expect(idText).toHaveClass('break-all');
    expect(idText).not.toHaveClass('whitespace-nowrap');
  });

  it('USERS 탭은 showDraftNotice 와 USER_FILTER_LAYOUT 5열 그리드 배치를 함께 유지한다', async () => {
    const user = userEvent.setup();
    renderHub('USERS');
    await screen.findByText('김대기');

    const form = screen.getByRole('search');
    const row = form.firstElementChild as HTMLElement;
    expect(row).toHaveClass('grid');
    expect(row).toContainElement(screen.getByRole('textbox', { name: '사용자 검색' }));
    expect(row).toContainElement(screen.getByRole('combobox', { name: '계정 상태' }));
    const status = screen.getByRole('status');
    expect(status).toBeEmptyDOMElement();
    await user.type(screen.getByRole('textbox', { name: '사용자 검색' }), 'kim');
    expect(status).toHaveTextContent('아직 적용하지 않은 조건이 있습니다. 조회를 눌러 주세요.');
  });

  it('필터·정렬이 바뀌면 selectionScope 가 바뀌고, 검색어와 필터가 함께 0건이면 원클릭 복구 막대를 보인다', async () => {
    const user = userEvent.setup();
    renderHub('USERS');
    await screen.findByText('김대기');

    const scope = () => screen.getByTestId('table-wrap').getAttribute('data-selection-scope');
    const initial = scope();
    await user.click(screen.getByTestId('mock-sort-name'));
    await waitFor(() => expect(lastListQuery()).toMatchObject({ sortBy: 'userNm', sortDir: 'asc' }));
    expect(scope()).not.toBe(initial);

    vi.mocked(userAdminService.getUserList).mockResolvedValue({ list: [], total: 0, page: 1, size: 10, totalPage: 0 } as any);
    await user.selectOptions(screen.getByLabelText('로그인 잠금'), 'Y');
    await user.type(screen.getByRole('textbox', { name: '사용자 검색' }), '없는사용자{Enter}');

    const bar = await screen.findByTestId('empty-recovery-bar');
    expect(await within(bar).findByRole('button', { name: '검색어만 해제' })).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: '필터 조건만 해제' })).toBeInTheDocument();
    await user.click(within(bar).getByRole('button', { name: '조건 모두 지우기' }));
    await waitFor(() => {
      const q = lastListQuery() as Record<string, unknown>;
      expect(q.searchKeyword).toBe('');
      expect(q).not.toHaveProperty('lckYn');
    });
  });

  it('삭제된 소속 부서 필터는 부서 목록 갱신 뒤 자동으로 해제한다', async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <Suspense fallback={<div>loading</div>}>
          <UserOrgHubClient defaultTab="USERS" usersPromise={resolvedThenable(null)} deptsPromise={resolvedThenable(null)} />
        </Suspense>
      </QueryClientProvider>,
    );
    await screen.findByText('김대기');
    await waitFor(() => expect(screen.getByRole('option', { name: '기획팀' })).toBeInTheDocument());

    await user.selectOptions(screen.getByLabelText('소속 부서'), 'ORG_B');
    await waitFor(() => expect(lastListQuery()).toMatchObject({ ognzId: 'ORG_B' }));

    vi.mocked(deptAdminService.getDeptTree).mockResolvedValue([{ ognzId: 'ORG_C', ognzNm: '총무팀' }]);
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: userOrgKeys.depts.all });
    });

    await waitFor(() => expect(lastListQuery()).not.toHaveProperty('ognzId'));
    expect(screen.getByLabelText('소속 부서')).toHaveValue('');
  });

  it('필터를 한 번 사용한 뒤 기본 조건으로 돌아오면 오래된 SSR initialData 대신 서버를 다시 조회한다', async () => {
    const user = userEvent.setup();
    const staleSsr = { list: [{ userId: 'old01', userNm: '오래된초기사용자', esntlId: 'E-OLD', userSttsCd: 'P', lckYn: 'N' }], total: 1, page: 1, size: 10, totalPage: 1 };
    const freshList = { list: [{ userId: 'new01', userNm: '최신서버사용자', esntlId: 'E-NEW', userSttsCd: 'P', lckYn: 'N' }], total: 1, page: 1, size: 10, totalPage: 1 };
    vi.mocked(userAdminService.getUserList).mockResolvedValue(freshList as any);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000, gcTime: 0 } } });
    render(
      <QueryClientProvider client={queryClient}>
        <Suspense fallback={<div>loading</div>}>
          <UserOrgHubClient defaultTab="USERS" usersPromise={resolvedThenable(staleSsr as any)} deptsPromise={resolvedThenable(null)} />
        </Suspense>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('오래된초기사용자')).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText('로그인 잠금'), 'Y');
    await waitFor(() => expect(lastListQuery()).toMatchObject({ lckYn: 'Y' }));

    await user.selectOptions(screen.getByLabelText('로그인 잠금'), '');
    await waitFor(() => expect(screen.getByText('최신서버사용자')).toBeInTheDocument());
    expect(screen.queryByText('오래된초기사용자')).toBeNull();
  });

  it.each(['2.5', '1e3'])('형식이 아닌 ?page=%s 는 1쪽으로 조회한다', async (raw) => {
    mockSearch.query = `page=${raw}`;
    renderHub('USERS');
    await waitFor(() => expect(userAdminService.getUserList).toHaveBeenCalled());
    expect(vi.mocked(userAdminService.getUserList).mock.calls.every(([params]) => params?.page === 1)).toBe(true);
  });

  it('같은 경로에서 ?page= 가 바뀌면 현재 쪽을 주소와 맞춘다', async () => {
    vi.mocked(userAdminService.getUserList).mockResolvedValue({ ...listPage, total: 30, totalPage: 3 } as any);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const tree = () => (
      <QueryClientProvider client={queryClient}>
        <Suspense fallback={<div>loading</div>}>
          <UserOrgHubClient defaultTab="USERS" usersPromise={resolvedThenable(null)} deptsPromise={resolvedThenable(null)} />
        </Suspense>
      </QueryClientProvider>
    );
    const view = render(tree());
    await waitFor(() => expect(lastListQuery()).toMatchObject({ page: 1 }));

    mockSearch.query = 'page=3';
    view.rerender(tree());
    await waitFor(() => expect(lastListQuery()).toMatchObject({ page: 3 }));

    mockSearch.query = '';
    view.rerender(tree());
    await waitFor(() => expect(lastListQuery()).toMatchObject({ page: 1 }));
  });
});
