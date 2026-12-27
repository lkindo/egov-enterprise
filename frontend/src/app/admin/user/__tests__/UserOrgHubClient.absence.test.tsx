/**
 * 🚪 부재(자리비움) 배선 계약 — /admin/user/absences (ABSENCES 탭).
 *
 * [2026-09-07] 백엔드 3본(GET 목록·GET 상세·PUT)은 완비돼 있었는데 프런트 호출부가 0 이라
 * 이 탭은 전체 사용자를 그린 뒤 "부재 정보는 아직 이 화면에 연동되지 않았습니다" 라고 고지만
 * 했다. operation-consumer-census 가 그 부채 3건을 `unwired` 로 드러냈고 이 계약이 배선을 고정한다.
 *
 * 검증 축:
 *   1) 조인 축이 esntlId 다 — tb_user_absn.user_id 는 이름과 달리 로그인 ID 가 아니라 사용자 PK 이고
 *      FK 도 tb_user_info(esntl_id) 를 가리킨다(V2_14). 반면 허브의 selectedItemId 는 userId 다.
 *      loginId 로 맞추면 어떤 행도 매칭되지 않은 채 **조용히 전원 정상**으로 보인다.
 *   2) '기록 없음' 과 'N' 은 둘 다 정상이고, **조회 실패는 정상이 아니라 '알 수 없음'** 이다.
 *   3) 토글은 반대 값으로 한 번만 부르고, pending 동안 잠기며(disabled·aria-busy), 실패는 드러난다.
 */
import { Suspense } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import UserOrgHubClient from '../UserOrgHubClient';
import { AbsenceActionCell, absenceStaticColumns, approvalDelegationAvailable } from '../UserOrgAbsenceColumns';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import { inProjection } from '@/test-utils/projection';
import { userAdminService } from '@/services/foundation/system/UserAdminService';
import { userAbsenceAdminService } from '@/services/foundation/system/UserAbsenceAdminService';

const { mockToast, mockConfirm } = vi.hoisted(() => ({
  mockToast: vi.fn(),
  mockConfirm: vi.fn(),
}));

// 다른 관리 화면으로 가는 길은 라우트와 같은 판정(canOpenPage)으로 보인다 — 목적지 권한을 가진 관리자로 렌더한다.
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { permissions: ['AUTHRT_READ', 'LOGIN_POL_READ', 'POLICY_READ', 'USER_CREATE', 'USER_UPDATE', 'USER_PASSWORD', 'USER_STATUS', 'USER_DEPT', 'USER_DELETE', 'DEPT_CREATE', 'DEPT_UPDATE', 'DEPT_DELETE', 'ABSENCE_READ', 'ABSENCE_UPDATE'], authorizationVersion: 'v1' } }) }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/admin/user/absences',
  useSearchParams: () => new URLSearchParams(''),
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
// 조회 조건의 체크 표시와 선택 스타일은 실제 아이콘과 Button으로 확인한다.
vi.unmock('lucide-react');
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
  StandardDataTable: ({ columns, data, serverSort }: any) => (
    <div>
    {serverSort ? (
      <>
        <button type="button" data-testid="absence-sort-name" onClick={() => serverSort.onSortChange({ sortBy: 'userNm', sortDir: 'asc' })}>이름 정렬</button>
        <button type="button" data-testid="absence-sort-crt" onClick={() => serverSort.onSortChange({ sortBy: 'crtDt', sortDir: 'desc' })}>등록일 정렬</button>
      </>
    ) : null}
    <table>
      <tbody>
        {(data ?? []).map((item: any, rowIndex: number) => (
          <tr key={item.userId ?? rowIndex}>
            {(columns ?? []).map((column: any, columnIndex: number) => (
              <td key={columnIndex}>
                {typeof column.accessor === 'function'
                  ? column.accessor(item, rowIndex)
                  : String(item[column.accessor] ?? '')}
              </td>
            ))}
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
    userAbsenceAdminService: { getAbsences: vi.fn(), getAbsence: vi.fn(), updateAbsence: vi.fn(), getAbsentToday: vi.fn(), endAbsencePeriod: vi.fn() },
  };
});

import { deptAdminService } from '@/services/foundation/system/DeptAdminService';

/** 목록 projection 은 esntlId 를 싣는다(UserRepositoryImpl Projections.constructor). */
const ABSENT_USER = { userId: 'kim01', userNm: '김부재', esntlId: 'E-ABSENT' };
const RETURNED_USER = { userId: 'lee02', userNm: '이복귀', esntlId: 'E-RETURNED' };
const NORECORD_USER = { userId: 'park03', userNm: '박무기록', esntlId: 'E-NONE' };

const listPage = {
  list: [ABSENT_USER, RETURNED_USER, NORECORD_USER],
  total: 3, page: 1, size: 10, totalPage: 1,
};

function resolvedThenable<T>(value: T): Promise<T> {
  const thenable = Promise.resolve(value) as Promise<T> & { status?: string; value?: T };
  thenable.status = 'fulfilled';
  thenable.value = value;
  return thenable;
}

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason?: unknown) => void = () => undefined;
  const promise = new Promise<T>((next, fail) => { resolve = next; reject = fail; });
  return { promise, resolve, reject };
}

/** 서버가 부재를 판정한 날. 이 PC 의 오늘과 일부러 다르게 둔다. */
const SERVER_TODAY = '20260102';

function renderAbsenceTab(queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return render(
    <QueryClientProvider client={queryClient}>
      <Suspense fallback={<div>loading</div>}>
        <UserOrgHubClient
          defaultTab="ABSENCES"
          usersPromise={resolvedThenable(null)}
          deptsPromise={resolvedThenable(null)}
        />
      </Suspense>
    </QueryClientProvider>,
  );
}

function rowOf(name: string) {
  return screen.getByText(name).closest('tr') as HTMLElement;
}

/**
 * 사용자 목록과 부재 목록은 서로 다른 쿼리다 — getAbsences 호출만 기다리면 표가 아직 비어 있다.
 * 행이 실제로 그려진 시점을 동기화 지점으로 삼는다.
 */
async function waitForRows() {
  await screen.findByText('김부재');
  await waitFor(() => expect(userAbsenceAdminService.getAbsences).toHaveBeenCalledTimes(1));
}

describe('UserOrgHubClient 부재 관리 배선', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(userAdminService.getUserList).mockResolvedValue(listPage as never);
    vi.mocked(userAdminService.getUser).mockResolvedValue(ABSENT_USER as never);
    vi.mocked(deptAdminService.getDeptTree).mockResolvedValue([]);
    // 서버는 '기록이 있는 사용자' 만 돌려준다 — 박무기록은 아예 없다.
    vi.mocked(userAbsenceAdminService.getAbsences).mockResolvedValue([
      { userId: 'E-ABSENT', userAbsnYn: 'Y' },
      { userId: 'E-RETURNED', userAbsnYn: 'N' },
    ] as never);
    vi.mocked(userAbsenceAdminService.updateAbsence).mockResolvedValue(undefined as never);
    vi.mocked(userAbsenceAdminService.getAbsentToday).mockResolvedValue({ ymd: SERVER_TODAY, userIds: [] });
    vi.mocked(userAbsenceAdminService.endAbsencePeriod).mockResolvedValue(undefined as never);
  });

  it('부재자 필터를 서버에 보내고 해제하면 전체 사용자로 돌아간다', async () => {
    const user = userEvent.setup();
    renderAbsenceTab();
    await waitForRows();
    const toggle = screen.getByRole('checkbox', { name: '부재자만 보기' });
    expect(toggle).toHaveTextContent('부재자만 보기');
    expect(toggle).toHaveAttribute('type', 'button');
    expect(toggle).not.toBeChecked();
    expect(toggle.querySelector('svg')).toHaveClass('lucide-square');
    await user.click(toggle);
    expect(toggle).toBeChecked();
    expect(toggle.querySelector('svg')).toHaveClass('lucide-square-check');
    expect(toggle).toHaveClass('bg-primary/10', 'font-bold', 'text-foreground');
    await waitFor(() => expect(userAdminService.getUserList).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, absentOnly: true }),
    ));
    expect(screen.queryByText('전체 사용자')).not.toBeInTheDocument();
    expect(toggle).toHaveFocus();
    await user.keyboard(' ');
    expect(toggle).not.toBeChecked();
    expect(toggle).not.toHaveClass('bg-primary/10');
    await waitFor(() => expect(userAdminService.getUserList).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ absentOnly: true }),
    ));
    expect(screen.getByText('전체 사용자')).toBeInTheDocument();
  });

  it('표에 있는 사용자 ID만 부재 상태 요청에 보낸다', async () => {
    renderAbsenceTab();

    await waitForRows();

    expect(userAbsenceAdminService.getAbsences).toHaveBeenCalledWith(['E-ABSENT', 'E-NONE', 'E-RETURNED']);
  });

  it('부재 상태를 esntlId 로 조인한다 — 기록 없음과 N 은 모두 정상이다', async () => {
    renderAbsenceTab();

    await waitForRows();

    expect(within(rowOf('김부재')).getByText('부재')).toBeInTheDocument();
    expect(within(rowOf('이복귀')).getByText('정상')).toBeInTheDocument();
    expect(within(rowOf('박무기록')).getByText('정상')).toBeInTheDocument();
  });

  it('로그인 ID 로 조인하지 않는다 — 같은 값이 loginId 축에 있어도 부재로 읽히면 안 된다', async () => {
    // 서버가 loginId 를 담아 보내는 상황을 흉내 낸다. esntlId 축으로만 읽으므로 아무도 부재가 아니어야 한다.
    vi.mocked(userAbsenceAdminService.getAbsences).mockResolvedValue([
      { userId: 'kim01', userAbsnYn: 'Y' },
    ] as never);
    renderAbsenceTab();

    await waitForRows();
    // 상태 셀과 조치 버튼을 함께 본다 — 아무도 부재가 아니면 모든 버튼이 '부재 처리'(복귀가 아니다)다.
    for (const name of ['김부재', '이복귀', '박무기록']) {
      expect(within(rowOf(name)).getByText('정상')).toBeInTheDocument();
      expect(within(rowOf(name)).getByRole('button', { name: `${name} 부재 처리` })).toBeInTheDocument();
    }
  });

  it('조회가 실패하면 전원 정상으로 위장하지 않고 알 수 없음으로 드러낸다', async () => {
    vi.mocked(userAbsenceAdminService.getAbsences).mockRejectedValue(new Error('절단'));
    renderAbsenceTab();

    await screen.findByText('김부재');
    expect(await screen.findByRole('alert')).toHaveTextContent(/부재 상태를 불러오지 못했습니다/);
    expect(within(rowOf('김부재')).getByText('알 수 없음')).toBeInTheDocument();
    // 조치 버튼도 내지 않는다 — 무엇으로 바꿀지 모르는 상태에서 토글을 열면 값을 지어내게 된다.
    expect(within(rowOf('김부재')).queryByRole('button')).toBeNull();
  });

  // [2026-11-07 화면 용어 원장 검토] 실패만 걸러, 조회가 끝나기 전에는 모든 행이 '정상' 이고 '부재 처리' 단추가 켜져 있었다.
  it('부재 조회가 끝나기 전에는 정상이라고 말하지 않고 조치 단추도 내지 않는다', async () => {
    vi.mocked(userAbsenceAdminService.getAbsences).mockReturnValue(new Promise(() => undefined) as never);
    renderAbsenceTab();

    await screen.findByText('김부재');
    await waitFor(() => expect(userAbsenceAdminService.getAbsences).toHaveBeenCalledTimes(1));
    for (const name of ['김부재', '이복귀', '박무기록']) {
      expect(within(rowOf(name)).getByText('알 수 없음')).toBeInTheDocument();
      expect(within(rowOf(name)).queryByText('정상')).toBeNull();
      expect(within(rowOf(name)).queryByRole('button')).toBeNull();
    }
  });

  it('조회 실패 경고는 axios 의 전송 원문을 덧붙이지 않는다', async () => {
    vi.mocked(userAbsenceAdminService.getAbsences).mockRejectedValue(
      Object.assign(new Error('Request failed with status code 502'), { isAxiosError: true, response: { status: 502, data: {} } }),
    );
    renderAbsenceTab();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/부재 상태를 불러오지 못했습니다/);
    expect(alert).not.toHaveTextContent('status code');
    expect(alert.textContent).not.toMatch(/\(\s*\)/);
  });

  it('부재 표시는 반대 값으로 한 번만 부르고, pending 동안 잠기며(aria-busy), 실패는 토스트로 드러낸다', async () => {
    const user = userEvent.setup();
    const gate = deferred<void>();
    vi.mocked(userAbsenceAdminService.updateAbsence).mockReturnValue(gate.promise as never);
    renderAbsenceTab();

    await waitForRows();
    const toggle = within(rowOf('박무기록')).getByRole('button', { name: '박무기록 부재 처리' });

    await user.click(toggle);
    await waitFor(() => expect(userAbsenceAdminService.updateAbsence).toHaveBeenCalledTimes(1));
    // 기록이 없던 사용자를 부재(Y)로 — esntlId 로 보낸다.
    expect(userAbsenceAdminService.updateAbsence).toHaveBeenCalledWith('E-NONE', 'Y');

    const busy = within(rowOf('박무기록')).getByRole('button', { name: '박무기록 부재 처리 중' });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');
    // 잠금 중 다른 행의 버튼도 함께 잠긴다 — 동시 변경으로 목록이 어긋나지 않게 한다.
    // [V2_151] 행마다 대리결재 지정 단추도 함께 잠긴다.
    for (const button of within(rowOf('김부재')).getAllByRole('button')) expect(button).toBeDisabled();

    await user.click(busy);
    expect(userAbsenceAdminService.updateAbsence).toHaveBeenCalledTimes(1);

    gate.reject(new Error('부재 서버 오류'));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('부재 서버 오류', 'error'));
  });

  it('이미 부재인 사용자는 복귀(N)로 되돌린다', async () => {
    const user = userEvent.setup();
    renderAbsenceTab();

    await waitForRows();
    await user.click(within(rowOf('김부재')).getByRole('button', { name: '김부재 복귀 처리' }));

    await waitFor(() => expect(userAbsenceAdminService.updateAbsence).toHaveBeenCalledTimes(1));
    expect(userAbsenceAdminService.updateAbsence).toHaveBeenCalledWith('E-ABSENT', 'N');
    expect(mockToast).toHaveBeenCalledWith('김부재님을 복귀 처리했습니다.', 'success');
  });

  // 부재 기간은 결재가 확정한다. 결재가 빠진 구성에는 기간이 없어 묻지 않는다.
  it('승인된 부재 기간이 오늘이면 부재로 보이고, 복귀 처리와 따로 기간을 끝낸다', async () => {
    const user = userEvent.setup();
    vi.mocked(userAbsenceAdminService.getAbsentToday).mockResolvedValue({ ymd: SERVER_TODAY, userIds: ['E-NONE'] });
    mockConfirm.mockResolvedValueOnce(false).mockResolvedValue(true);
    renderAbsenceTab();
    await waitForRows();
    if (!approvalDelegationAvailable) {
      expect(userAbsenceAdminService.getAbsentToday).not.toHaveBeenCalled();
      return;
    }
    const row = () => rowOf('박무기록');
    expect(await within(row()).findByText('부재')).toBeInTheDocument();
    // 관리자가 적은 부재는 없으므로 그 조치는 여전히 '부재 처리' 다.
    expect(within(row()).getByRole('button', { name: '박무기록 부재 처리' })).toBeInTheDocument();
    expect(within(rowOf('김부재')).queryByRole('button', { name: /부재 기간 끝내기/ })).toBeNull();
    expect(screen.getByRole('note')).toHaveTextContent(/부재로 표시된 사용자는 2명/);

    const end = within(row()).getByRole('button', { name: '박무기록 부재 기간 끝내기' });
    await user.click(end);
    expect(mockConfirm).toHaveBeenCalledWith(expect.objectContaining({ confirmText: '끝내기', variant: 'destructive' }));
    expect(userAbsenceAdminService.endAbsencePeriod).not.toHaveBeenCalled();

    vi.mocked(userAbsenceAdminService.getAbsentToday).mockResolvedValue({ ymd: SERVER_TODAY, userIds: [] });
    await user.click(end);
    // 서버가 부재를 판정한 날을 그대로 보낸다. 이 PC 의 시계로 만들면 시계가 어긋났을 때 다른 날의 기간을 끝낸다.
    await waitFor(() => expect(userAbsenceAdminService.endAbsencePeriod).toHaveBeenCalledWith('E-NONE', SERVER_TODAY));
    expect(await within(row()).findByText('정상')).toBeInTheDocument();
    expect(userAbsenceAdminService.updateAbsence).not.toHaveBeenCalled();
  });

  it('부재 기간만 확인하지 못하면 정상이라고 말하지 않고, 관리자가 적은 부재는 계속 다룬다', async () => {
    vi.mocked(userAbsenceAdminService.getAbsentToday).mockRejectedValue({ response: { status: 500 } });
    renderAbsenceTab(createAppQueryClient());
    await waitForRows();
    if (!approvalDelegationAvailable) {
      expect(within(rowOf('박무기록')).getByText('정상')).toBeInTheDocument();
      return;
    }
    // 앱의 조회 기본값은 서버 오류를 한 번 다시 시도한다.
    expect(await screen.findByRole('alert', {}, { timeout: 5_000 })).toHaveTextContent(/부재 상태를 불러오지 못했습니다/);
    expect(within(rowOf('박무기록')).getByText('알 수 없음')).toBeInTheDocument();
    // 관리자가 적은 부재는 확인했으므로 부재다.
    expect(within(rowOf('김부재')).getByText('부재')).toBeInTheDocument();
    expect(within(rowOf('김부재')).getByRole('button', { name: '김부재 복귀 처리' })).toBeEnabled();
  });

  it('"연동되지 않았습니다" 고지는 사라지고, 목록이 전체 사용자라는 사실은 계속 말한다', async () => {
    renderAbsenceTab();

    await waitForRows();
    expect(screen.queryByText(/아직 이 화면에 연동되지 않았습니다/)).toBeNull();
    const note = screen.getByRole('note');
    expect(note).toHaveTextContent(/전체 사용자/);
    expect(note).toHaveTextContent(/부재로 표시된 사용자는 1명/);
  });

  it('사용자 탭에는 부재 열을 만들지 않는다 — 탭별 열 구성이 섞이지 않는다', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <Suspense fallback={<div>loading</div>}>
          <UserOrgHubClient
            defaultTab="USERS"
            usersPromise={resolvedThenable(null)}
            deptsPromise={resolvedThenable(null)}
          />
        </Suspense>
      </QueryClientProvider>,
    );

    expect(await screen.findByText('김부재')).toBeInTheDocument();
    // 표 안만 본다 — 사용자 탭의 '계정 상태' 조건 선택지에도 '정상' 이 있다(DIP B5 F4).
    const table = screen.getByRole('table');
    expect(within(table).queryByText('부재')).toBeNull();
    expect(within(table).queryByText('정상')).toBeNull();
    expect(userAbsenceAdminService.getAbsences).not.toHaveBeenCalled();
  });

  it('부재 탭은 userId·userNm 서버 정렬만 전달하고 crtDt 는 제외하며 부재자만 0건 시 전체 사용자 복구를 제공한다', async () => {
    const user = userEvent.setup();
    renderAbsenceTab();
    await waitForRows();

    await user.click(screen.getByTestId('absence-sort-name'));
    await waitFor(() => expect(userAdminService.getUserList).toHaveBeenLastCalledWith(
      expect.objectContaining({ sortBy: 'userNm', sortDir: 'asc' }),
    ));

    await user.click(screen.getByTestId('absence-sort-crt'));
    await waitFor(() => {
      const last = vi.mocked(userAdminService.getUserList).mock.calls.at(-1)?.[0];
      expect(last).not.toHaveProperty('sortBy');
    });

    vi.mocked(userAdminService.getUserList).mockResolvedValue({ list: [], total: 0, page: 1, size: 10, totalPage: 0 } as never);
    await user.click(screen.getByRole('checkbox', { name: '부재자만 보기' }));
    const bar = await screen.findByTestId('empty-recovery-bar');
    await user.click(within(bar).getByRole('button', { name: '전체 사용자에서 찾기' }));
    await waitFor(() => expect(userAdminService.getUserList).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ absentOnly: true }),
    ));
  });
});

describe('대리결재 지정 단추', () => {
  const toggle = vi.fn(async () => undefined);

  // 표지는 결재 기능의 마커 블록과 함께 남거나 빠진다. 그 블록과 함께 빠지는 결재 소유 파일로 구성을 가른다(가이드 §4.2) — 원본은 늘 있다.
  const approvalInProjection = inProjection('frontend/src/app/components/dashboard/ApprovalHome.tsx');

  it('지정 단추 표지는 결재가 있는 구성에서만 켜진다', () => {
    expect(approvalDelegationAvailable).toBe(approvalInProjection);
  });

  // 결재가 없는 구성에는 대리결재가 없다 — 지정 기록이 남아 있어도 부재 표시는 대리결재자를 말하지 않는다.
  it('부재 표시는 결재가 있는 구성에서만 대리결재자와 기간을 보인다', () => {
    const absence = absenceStaticColumns({
      isAbsentNow: () => true,
      delegationOf: () => ({ sbtAprvrId: 'E-DLGT', absnBgngYmd: '20261201', absnEndYmd: '20261231' }),
      nameOf: () => '이대리',
    }).find((column) => column.header === '부재 여부');
    if (typeof absence?.accessor !== 'function') throw new Error('부재 여부 열이 없다');
    render(<>{absence.accessor(ABSENT_USER as never)}</>);
    expect(screen.getByText('부재')).toBeInTheDocument();
    // 결재가 없으면 대리결재 낱말 자체가 없어야 한다 — 이름 대신 번호로 남는 표시도 잡는다.
    expect(screen.queryByText(approvalInProjection ? '대리결재 이대리 · 12.01~12.31' : /대리결재/) !== null).toBe(approvalInProjection);
  });

  it('처리 중이라는 표시는 누른 단추에만 붙는다', () => {
    const cell = (action: 'toggle' | 'end-period') => (
      <AbsenceActionCell user={ABSENT_USER as never} absenceState="Y" absencePending={{ esntlId: ABSENT_USER.esntlId, action }} handleToggleAbsence={toggle} onPeriodToday handleEndAbsencePeriod={toggle} />
    );
    const { rerender } = render(cell('end-period'));
    expect(screen.getByRole('button', { name: '김부재 부재 기간 끝내기 중' })).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', { name: '김부재 복귀 처리' })).toHaveAttribute('aria-busy', 'false');
    rerender(cell('toggle'));
    expect(screen.getByRole('button', { name: '김부재 복귀 처리 중' })).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', { name: '김부재 부재 기간 끝내기' })).not.toHaveAttribute('aria-busy', 'true');
  });

  it('지정 처리기가 있으면 지정 단추를 둔다', () => {
    render(<AbsenceActionCell user={ABSENT_USER as never} absenceState="Y" absencePending={null} onEditDelegation={vi.fn()} handleToggleAbsence={toggle} onPeriodToday={false} handleEndAbsencePeriod={toggle} />);
    expect(screen.getByRole('button', { name: '김부재 대리결재 지정' })).toBeInTheDocument();
  });

  it('결재가 빠진 구성(지정 처리기 없음)에서는 지정 단추 없이 부재·복귀 처리만 둔다', () => {
    render(<AbsenceActionCell user={ABSENT_USER as never} absenceState="Y" absencePending={null} handleToggleAbsence={toggle} onPeriodToday={false} handleEndAbsencePeriod={toggle} />);
    expect(screen.queryByRole('button', { name: /대리결재 지정/ })).toBeNull();
    expect(screen.getByRole('button', { name: '김부재 복귀 처리' })).toBeInTheDocument();
  });
});
