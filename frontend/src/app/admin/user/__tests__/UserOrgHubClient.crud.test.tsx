/**
 * /admin/user/manage 허브(UserOrgHubClient)의 CRUD 배선 계약 테스트 (m-2).
 *
 * 백엔드 census(UserApiController · authorization-policies.json)와 정확히 짝을 이룬다:
 *   - GET  /admin/system/users        — searchKeyword + page(1부터)/size 만 읽는다(ADR-0036).
 *   - GET  /admin/system/users/{id}   — 전체 UserDto(ognzId·userSttsCd 포함). 목록 projection 에는 둘 다 없다.
 *   - POST/PUT/DELETE, PATCH /status  — 전부 ADMIN_OR_SYSTEM 경로 게이트.
 *
 * 검증 축:
 *   1) 목록 조회가 서버가 실제로 읽는 파라미터(page/size)로 나가는지 — 종전 {pageNo}는 무시되어
 *      몇 페이지를 눌러도 항상 첫 페이지가 왔다(死 페이저).
 *   2) 등록·수정·삭제·상태 일괄 변경이 서비스/액션에 실제 배선되는지.
 *   3) 인가 실패(403 등) 시 서버 메시지가 그대로 사용자에게 표시되는지 — 일반 문구로 뭉개지 않는다.
 *   4) 수정 폼·상세 패널이 상세 API 의 전체 레코드를 쓰는지 — 목록 행만 쓰면 ognzId='' 왕복으로
 *      부분수정 계약("" = 지움)에 따라 실제 소속 부서가 지워진다(UserService.updateUser 주석 참조).
 */
import { Suspense } from 'react';
import userEvent from '@testing-library/user-event';
import { act, render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import UserOrgHubClient from '../UserOrgHubClient';
import { userAdminService } from '@/services/foundation/system/UserAdminService';
import {
  bulkDeleteUsersAction,
  bulkMoveUserDeptAction,
  bulkUpdateUserStatusAction,
} from '@/app/actions/userActions';
import { saveDeptHierarchyAction } from '@/app/actions/deptActions';
import { ConfirmProvider } from '@/app/components/ui/confirm-modal';
import { keepInProjection } from '@/test-utils/projection';
import { userOrgKeys } from '@/queries/user-org-keys';

const { mockToast, mockConfirm, mockUserFormError, mockDeptFormError, mockPasswordFormError } = vi.hoisted(() => ({
  mockToast: vi.fn(),
  mockConfirm: vi.fn(),
  mockUserFormError: vi.fn(),
  mockDeptFormError: vi.fn(),
  mockPasswordFormError: vi.fn(),
}));

// 다른 관리 화면으로 가는 길은 라우트와 같은 판정(canOpenPage)으로 보인다 — 목적지 권한을 가진 관리자로 렌더한다.
// 쓰기 버튼은 그 동작의 기능 권한으로 보인다 — 기본은 모든 쓰기 권한을 가진 관리자이고, 표시 판정 테스트만 권한을 줄인다.
const READ_ONLY_PERMISSIONS = ['AUTHRT_READ', 'LOGIN_POL_READ', 'POLICY_READ'];
const FULL_PERMISSIONS = [...READ_ONLY_PERMISSIONS, 'USER_CREATE', 'USER_UPDATE', 'USER_PASSWORD', 'USER_STATUS', 'USER_DEPT', 'USER_DELETE', 'DEPT_CREATE', 'DEPT_UPDATE', 'DEPT_DELETE', 'ABSENCE_UPDATE'];
const auth = vi.hoisted(() => ({ permissions: [] as string[] }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { permissions: auth.permissions, authorizationVersion: 'v1' } }) }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/admin/user/manage',
  useSearchParams: () => new URLSearchParams(''),
}));

/*
  ⚠ 이 하네스는 **실제로 계층이 바뀌는** 드래그를 내야 한다.

  useDeptTree 는 잡았다 놓기만 한 경우(가로 이동 0)를 변경으로 보지 않는다 — 바꿀 것이 없는데
  저장 버튼을 켜면 안 되기 때문이다(GAP-DEPT-001). 따라서 start→end 만 누르면 저장이 열리지 않는다.

  끄는 대상이 D-100 이 아니라 **D-200** 인 이유: getDeptProjection 의 maxDepth 는 '바로 위 형제의
  depth+1' 이라 첫 노드는 언제나 0 으로 클램프된다. 두 번째 노드를 끌어야 상위가 생긴다
  (e2e 19 가 같은 이유로 두 번째 노드를 끈다). delta.x=24 는 INDENTATION_WIDTH 한 칸이다.
*/
vi.mock('@dnd-kit/core', () => ({
  DndContext: ({ children, onDragStart, onDragMove, onDragEnd }: any) => (
    <>
      <button type="button" onClick={() => onDragStart?.({ active: { id: 'D-200' } })}>test-drag-start</button>
      <button type="button" onClick={() => onDragMove?.({ delta: { x: 24 } })}>test-drag-move</button>
      <button type="button" onClick={() => onDragEnd?.({ active: { id: 'D-200' }, over: { id: 'D-200' } })}>test-drag-end</button>
      {children}
    </>
  ),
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
  useSortable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: vi.fn(),
    transform: null,
    transition: undefined,
    isDragging: false,
  }),
}));
vi.mock('@dnd-kit/utilities', () => ({ CSS: { Translate: { toString: () => '' } } }));

vi.mock('@/components/ui/input', () => ({ Input: (props: any) => <input {...props} /> }));
vi.mock('@/components/ui/button', () => ({
  Button: ({ children, onClick, disabled, type: _type, variant: _variant, size: _size, className: _className, ...rest }: any) => (
    <button type="button" onClick={onClick} disabled={disabled} {...rest}>{children}</button>
  ),
}));
vi.mock('@/components/ui/tooltip', () => ({
  TooltipProvider: ({ children }: any) => <>{children}</>,
  Tooltip: ({ children }: any) => <>{children}</>,
  TooltipTrigger: ({ children }: any) => <>{children}</>,
  TooltipContent: () => null,
}));
// [2026-08-26] 종전 목은 title 만 렌더해 actions 를 통째로 버렸다. 중복 헤더(HubHeader)를 걷고
// 주요 액션을 PageHeader 로 올리자 **실제로는 있는 버튼이 테스트에서만 사라졌다** — 목이 실제
// 컴포넌트 계약과 어긋나 있던 것이다. 목도 actions 를 렌더한다.
vi.mock('@/app/components/layout/page-header', () => ({
  PageHeader: ({ title, actions }: any) => (
    <div>
      <h1>{title}</h1>
      {actions}
    </div>
  ),
}));
vi.mock('@/components/ui/hub/HubSectionCard', () => ({
  HubSectionCard: ({ children }: any) => <section>{children}</section>,
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mockToast }) }));
// 미저장 닫기 확인의 실제 경로(공용 모달 → 화면의 닫기 가드 → 확인 창)를 보는 시험만 realUi.on 으로 실제 부품을 쓴다.
//   나머지 시험은 대역(mockConfirm·modal-close·user-form-*)으로 허브 배선만 본다.
const realUi = vi.hoisted(() => ({ on: false }));
vi.mock('@/app/components/ui/confirm-modal', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/app/components/ui/confirm-modal')>();
  return {
    ...actual,
    useConfirm: () => {
      const realConfirm = actual.useConfirm();
      return realUi.on ? realConfirm : mockConfirm;
    },
  };
});
vi.mock('@/app/components/ui/status-displays', () => ({
  ErrorStateDisplay: ({ error }: any) => <div role="alert">{String(error)}</div>,
}));
vi.mock('@/lib/hooks/use-debounced-value', () => ({ useDebouncedValue: (value: any) => value }));
// closeDisabled 는 속성으로만 드러낸다 — modal-close 는 잠그지 않고 눌러, 허브의 닫기 처리기 잠금을 따로 본다.
vi.mock('@/app/components/ui/standard-modal', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/app/components/ui/standard-modal')>();
  return {
    StandardModal: (props: any) => {
      if (realUi.on) return <actual.StandardModal {...props} />;
      const { isOpen, onClose, title, children, closeDisabled } = props;
      return isOpen ? (
        <div role="dialog" data-close-disabled={closeDisabled ? 'true' : undefined}>
          <h2>{title}</h2>
          <button type="button" onClick={onClose}>modal-close</button>
          {children}
        </div>
      ) : null;
    },
  };
});
vi.mock('@/app/components/ui/standard-data-table', () => ({
  StandardDataTable: (props: any) => (
    <div data-testid="standard-data-table">
      {(props.data ?? []).map((item: any) => (
        <button key={item.userId} type="button" onClick={() => props.onRowClick?.(item)}>
          {`row-${item.userId}`}
        </button>
      ))}
      {(props.bulkActions ?? []).map((action: any) => (
        <button
          key={action.label}
          type="button"
          aria-busy={action.ariaBusy || undefined}
          disabled={action.disabled}
          onClick={() => action.onClick(props.data ?? [])}
        >
          {action.ariaBusy && action.pendingLabel ? action.pendingLabel : `bulk-${action.label}`}
        </button>
      ))}
      <button type="button" onClick={() => props.pagination?.onPageChange(2)}>go-page-2</button>
    </div>
  ),
}));
vi.mock('@/components/admin/user/UserManageForm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/admin/user/UserManageForm')>();
  return {
    UserManageForm: (props: any) => {
      if (realUi.on) return <actual.UserManageForm {...props} />;
      const { mode, initialData, onSubmit, onCancel, isPending, externalBusy, onDirtyChange } = props;
      return (
        <div>
          <div data-testid="user-form-mode">{mode}</div>
          {/* 실제 폼은 입력이 연 때 값에서 바뀌면 이 콜백으로 알린다. */}
          <button type="button" onClick={() => onDirtyChange?.(true)}>user-form-make-dirty</button>
          <div data-testid="user-form-initial">{JSON.stringify(initialData ?? null)}</div>
          <button
            type="button"
            aria-busy={isPending || undefined}
            disabled={isPending || externalBusy}
            onClick={() => {
              void onSubmit({
                userId: initialData?.userId ?? 'newuser1',
                userNm: initialData?.userNm ?? '신규사용자',
                emlAddr: initialData?.emlAddr ?? '',
                mblTelno: initialData?.mblTelno ?? '',
                // 실제 폼과 동일한 왕복 계약: 시드에 없으면 '' 로 나간다("" = 지움).
                ognzId: initialData?.ognzId ?? '',
                pswd: mode === 'create' ? 'Password1!' : '',
              }).catch(mockUserFormError);
            }}
          >
            {isPending ? 'form-submit-pending' : 'form-submit'}
          </button>
          <button type="button" disabled={isPending || externalBusy} onClick={onCancel}>user-form-cancel</button>
        </div>
      );
    },
  };
});
vi.mock('@/components/admin/user/DepartmentForm', () => ({
  DepartmentForm: ({ onSubmit, onCancel, isPending, externalBusy }: any) => (
    <div>
      <button
        type="button"
        aria-busy={isPending || undefined}
        disabled={isPending || externalBusy}
        onClick={() => {
          void onSubmit({ ognzNm: '신규 부서', ognzExpln: '' }).catch(mockDeptFormError);
        }}
      >
        {isPending ? 'dept-form-submit-pending' : 'dept-form-submit'}
      </button>
      <button type="button" disabled={isPending || externalBusy} onClick={onCancel}>dept-form-cancel</button>
    </div>
  ),
}));
vi.mock('@/app/actions/deptActions', () => ({ saveDeptHierarchyAction: vi.fn() }));
vi.mock('@/app/actions/userActions', () => ({
  bulkUpdateUserStatusAction: vi.fn(),
  bulkMoveUserDeptAction: vi.fn(),
  bulkDeleteUsersAction: vi.fn(),
  bulkUpdateUserRoleAction: vi.fn(),
}));
vi.mock('@/services/foundation/system/UserAdminService', () => ({
  userAdminService: {
    getUserList: vi.fn(),
    getUser: vi.fn(),
    createUser: vi.fn(),
    updateUser: vi.fn(),
    deleteUser: vi.fn(),
    updatePassword: vi.fn(),
    unlockUser: vi.fn(),
    forceLogout: vi.fn(),
  },
}));
// 초기화 폼은 자기 테스트(AdminPasswordResetForm.test.tsx)가 있다. 여기서는 허브 배선만 본다.
vi.mock('@/components/admin/user/AdminPasswordResetForm', () => ({
  AdminPasswordResetForm: ({ targetLabel, onSubmit, onCancel, isPending, externalBusy }: any) => (
    <div>
      <div data-testid="password-form-target">{targetLabel}</div>
      <button
        type="button"
        aria-busy={isPending || undefined}
        disabled={isPending || externalBusy}
        onClick={() => { void onSubmit('NewPassword1!').catch(mockPasswordFormError); }}
      >
        {isPending ? 'password-form-submit-pending' : 'password-form-submit'}
      </button>
      <button type="button" disabled={isPending || externalBusy} onClick={onCancel}>password-form-cancel</button>
    </div>
  ),
}));
vi.mock('@/services/foundation/system/DeptAdminService', () => ({
  deptAdminService: {
    getDeptTree: vi.fn(),
    createDept: vi.fn(),
    updateDept: vi.fn(),
    deleteDept: vi.fn(),
  },
}));

import { deptAdminService } from '@/services/foundation/system/DeptAdminService';

/** 목록 API projection(UserRepositoryImpl 10필드)에는 ognzId·userSttsCd 가 없다 — 실제 응답 그대로. */
const listRow = {
  userId: 'user1',
  userNm: '홍길동',
  esntlId: 'E1',
  emlAddr: 'u1@test.com',
  mblTelno: '01011112222',
};

/** 상세 API(GET /admin/system/users/{id})만 전체 레코드를 돌려준다. */
const detailRecord = {
  ...listRow,
  ognzId: 'D-100',
  userSttsCd: 'P',
  emplNo: 'EMP-7',
  groups: ['ROLE_USER', 'ROLE_REPORTER'],
  // [V2_156] 상세 응답의 프로필 편집 버전 — 수정 저장이 연 때의 값을 그대로 돌려보낸다.
  version: 7,
};

const listPage = { list: [listRow], total: 1, page: 1, size: 10, totalPage: 3 };

/**
 * React `use()` 가 suspend 없이 동기적으로 읽을 수 있는 fulfilled thenable.
 * (테스트 act 환경에서 일반 Promise 는 fallback 에 갇힌다 — React 의 instrumented thenable fast-path 사용)
 */
function resolvedThenable<T>(value: T): Promise<T> {
  const thenable = Promise.resolve(value) as Promise<T> & { status?: string; value?: T };
  thenable.status = 'fulfilled';
  thenable.value = value;
  return thenable;
}

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason?: unknown) => void = () => undefined;
  const promise = new Promise<T>((next, fail) => {
    resolve = next;
    reject = fail;
  });
  return { promise, reject, resolve };
}

function renderHub(
  defaultTab: 'USERS' | 'DEPTS' = 'USERS',
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  return render(
    <QueryClientProvider client={queryClient}>
      <ConfirmProvider>
        <Suspense fallback={<div>loading</div>}>
          <UserOrgHubClient
            defaultTab={defaultTab}
            usersPromise={resolvedThenable(null)}
            deptsPromise={resolvedThenable(null)}
          />
        </Suspense>
      </ConfirmProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => { realUi.on = false; });

async function selectFirstRow() {
  renderHub();
  fireEvent.click(await screen.findByText('row-user1'));
}

describe('UserOrgHubClient CRUD 배선 (m-2)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.permissions = FULL_PERMISSIONS;
    vi.mocked(userAdminService.getUserList).mockResolvedValue(listPage as any);
    vi.mocked(userAdminService.getUser).mockResolvedValue(detailRecord as any);
    vi.mocked(deptAdminService.getDeptTree).mockResolvedValue([
      { ognzId: 'D-100', ognzNm: '기획부' },
      { ognzId: 'D-200', ognzNm: '개발부' },
    ]);
  });

  it('부서 route에만 A2 선택·방향키·상세 진입 계약을 적용한다', async () => {
    renderHub('DEPTS');

    const layout = await screen.findByTestId('master-detail-incremental-layout');
    expect(screen.getByRole('heading', { level: 1, name: '부서 및 조직 관리' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: '부서 조직 구조' })).toBeInTheDocument();
    // 상세는 lg 미만에서 목록 아래로 쌓인다 — 안내는 위치어 대신 대상 이름(조직 구조)으로 가리킨다.
    const emptySelection = within(layout).getByRole('status');
    expect(emptySelection).toHaveTextContent('조직 구조에서 확인하거나 편집할 부서를 선택하세요.');
    expect(emptySelection).not.toHaveTextContent(/왼쪽|오른쪽/);

    const saveButton = screen.getByRole('button', { name: '조직 계층 저장' });
    expect(saveButton).toBeDisabled();
    fireEvent.keyDown(layout, { key: 's', ctrlKey: true });
    expect(saveDeptHierarchyAction).not.toHaveBeenCalled();

    const planningButton = (await screen.findByText('기획부')).closest('button');
    const developmentButton = screen.getByText('개발부').closest('button');
    expect(planningButton).not.toBeNull();
    expect(developmentButton).not.toBeNull();
    expect(planningButton).toHaveAttribute('data-a2-master-item');
    expect(planningButton).toHaveAttribute('tabindex', '0');
    const dragHandle = screen.getByRole('button', { name: '기획부 (D-100) 순서 이동 핸들' });
    dragHandle.focus();
    fireEvent.keyDown(dragHandle, { key: 'ArrowDown' });
    expect(document.querySelector('[data-a2-master-item][aria-current="true"]')).toBeNull();
    expect(dragHandle).toHaveFocus();

    fireEvent.click(planningButton!);
    expect(planningButton).toHaveAttribute('aria-current', 'true');
    expect(screen.getByRole('heading', { level: 2, name: '기획부' })).toBeInTheDocument();

    fireEvent.keyDown(planningButton!, { key: 'ArrowDown' });
    await waitFor(() => {
      expect(developmentButton).toHaveAttribute('aria-current', 'true');
      expect(planningButton).not.toHaveAttribute('aria-current');
    });

    fireEvent.keyDown(developmentButton!, { key: 'Tab' });
    expect(screen.getByRole('button', { name: '정보 수정' })).toHaveFocus();
    expect(screen.getByRole('button', { name: '부서 삭제' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '권한 설정 열기' })).toBeNull();
  });

  it('부서 계층 저장을 동기 잠금하고 pending·실패 후 변경 상태 보존을 안내한다', async () => {
    const pending = deferred<{ success: boolean; message: string }>();
    vi.mocked(saveDeptHierarchyAction).mockReturnValueOnce(pending.promise);
    renderHub('DEPTS');

    await screen.findByTestId('master-detail-incremental-layout');
    await screen.findByText('기획부');
    fireEvent.click(screen.getByRole('button', { name: 'test-drag-start' }));
    // 가로 이동이 있어야 깊이가 실제로 바뀌고 저장이 열린다(제자리 드롭은 변경이 아니다).
    fireEvent.click(screen.getByRole('button', { name: 'test-drag-move' }));
    fireEvent.click(screen.getByRole('button', { name: 'test-drag-end' }));

    const saveButton = screen.getByRole('button', { name: '조직 계층 저장' });
    await waitFor(() => expect(saveButton).toBeEnabled());

    act(() => {
      saveButton.click();
      saveButton.click();
    });

    await waitFor(() => expect(saveDeptHierarchyAction).toHaveBeenCalledTimes(1));
    // [DIP C5] 저장은 서버에서 읽은 기준선을 함께 넘겨 달라진 부서만 보낸다.
    const [current, baseline] = vi.mocked(saveDeptHierarchyAction).mock.calls[0]!;
    expect(baseline).toBeDefined();
    expect(baseline!.map((dept) => dept.ognzId).sort()).toEqual(current.map((dept) => dept.ognzId).sort());
    const busy = screen.getByRole('button', { name: '조직 계층 저장 중…' });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');
    const remove = screen.getByRole('button', { name: '부서 삭제' });
    expect(remove).toBeDisabled();
    expect(remove).not.toHaveAttribute('aria-busy');

    await act(async () => pending.reject(new Error('계층 저장 API 장애')));
    // 원인 문구를 살린다(2026-11-25 품질 평가 — 종전에는 오류 객체를 버리고 고정 문구만 보였다).
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('계층 저장 API 장애', 'error'));
    expect(screen.getByRole('button', { name: '조직 계층 저장' })).toBeEnabled();
    // 저장이 실패해도 선택한 상세가 남아 있어야 한다. 드래그를 시작한 부서가 선택되므로
    // 대상은 하네스가 끄는 D-200(개발부)이다 — 이름이 아니라 '선택 유지'가 이 단언의 뜻이다.
    expect(screen.getByRole('heading', { level: 2, name: '개발부' })).toBeVisible();
  });

  it('목록 조회를 서버가 실제로 읽는 계약(page 1부터/size)으로 호출한다', async () => {
    renderHub();
    await screen.findByText('row-user1');
    expect(userAdminService.getUserList).toHaveBeenCalledWith({ page: 1, size: 10, searchKeyword: '' });

    fireEvent.click(screen.getByText('go-page-2'));
    await waitFor(() => {
      expect(userAdminService.getUserList).toHaveBeenCalledWith({ page: 2, size: 10, searchKeyword: '' });
    });
  });

  it('사용자 검색어는 입력만으로 조회하지 않고 조회(Enter)로 적용한다 (DIP C9)', async () => {
    renderHub();
    await waitFor(() => expect(userAdminService.getUserList).toHaveBeenCalled());
    const calls = vi.mocked(userAdminService.getUserList).mock.calls.length;

    fireEvent.change(screen.getByRole('textbox', { name: '사용자 검색' }), { target: { value: '홍길동' } });
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(userAdminService.getUserList).toHaveBeenCalledTimes(calls);

    // 이 파일의 Button 대역은 type="button" 이라 조회 버튼 대신 Enter 와 같은 폼 제출로 적용한다.
    fireEvent.submit(screen.getByRole('textbox', { name: '사용자 검색' }).closest('form')!);
    await waitFor(() => expect(userAdminService.getUserList).toHaveBeenLastCalledWith({ page: 1, size: 10, searchKeyword: '홍길동' }));
  });

  it('사용자 등록 버튼 → 폼 제출이 createUser 에 배선된다', async () => {
    vi.mocked(userAdminService.createUser).mockResolvedValue(undefined as any);
    renderHub();
    await screen.findByText('row-user1');

    fireEvent.click(screen.getByRole('button', { name: /사용자 등록/ }));
    await screen.findByText('신규 사용자 등록');
    expect(screen.getByTestId('user-form-mode').textContent).toBe('create');

    fireEvent.click(screen.getByText('form-submit'));
    await waitFor(() => {
      expect(userAdminService.createUser).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'newuser1', pswd: 'Password1!' }),
      );
    });
    expect(mockToast).toHaveBeenCalledWith('사용자가 성공적으로 등록되었습니다.', 'success');
  });

  it('등록 인가 실패(403) 시 서버 메시지를 그대로 표시한다', async () => {
    vi.mocked(userAdminService.createUser).mockRejectedValue(new Error('접근 권한이 없습니다.'));
    renderHub();
    await screen.findByText('row-user1');

    fireEvent.click(screen.getByRole('button', { name: /사용자 등록/ }));
    await screen.findByText('신규 사용자 등록');
    fireEvent.click(screen.getByText('form-submit'));

    await waitFor(() => {
      expect(mockToast).toHaveBeenCalledWith('접근 권한이 없습니다.', 'error');
    });
  });

  it('사용자 form submit은 parent action을 잠그고 서버 필드 오류 뒤 모달 상태를 복구한다', async () => {
    const serverError = {
      response: { data: { errors: [{ field: 'userId', message: '이미 사용 중인 아이디입니다.' }] } },
    };
    const pending = deferred<void>();
    vi.mocked(userAdminService.createUser).mockReturnValueOnce(pending.promise as any);
    renderHub();
    await screen.findByText('row-user1');

    fireEvent.click(screen.getByRole('button', { name: /사용자 등록/ }));
    const dialog = await screen.findByRole('dialog');
    const submit = within(dialog).getByRole('button', { name: 'form-submit' });
    const cancel = within(dialog).getByRole('button', { name: 'user-form-cancel' });
    act(() => {
      submit.click();
      submit.click();
    });

    await waitFor(() => expect(userAdminService.createUser).toHaveBeenCalledTimes(1));
    const busy = within(dialog).getByRole('button', { name: 'form-submit-pending' });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(cancel).toBeDisabled();
    // 저장하는 동안 Esc·배경·X 닫기도 막는다.
    expect(dialog).toHaveAttribute('data-close-disabled', 'true');
    const bulkDelete = screen.getByRole('button', { name: 'bulk-일괄 삭제' });
    expect(bulkDelete).toBeDisabled();
    expect(bulkDelete).not.toHaveAttribute('aria-busy');
    act(() => {
      bulkDelete.click();
      cancel.click();
      within(dialog).getByRole('button', { name: 'modal-close' }).click();
    });
    expect(bulkDeleteUsersAction).not.toHaveBeenCalled();
    expect(dialog).toBeInTheDocument();

    await act(async () => pending.reject(serverError));

    await waitFor(() => expect(mockUserFormError).toHaveBeenCalledWith(serverError));
    expect(mockToast).not.toHaveBeenCalledWith(expect.any(String), 'error');
    expect(dialog).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'form-submit' })).toBeEnabled();
    expect(cancel).toBeEnabled();
    expect(bulkDelete).toBeEnabled();
    expect(dialog).not.toHaveAttribute('data-close-disabled');
  });

  it('사용자 창은 바뀐 입력이 있으면 취소와 Esc·배경·X 닫기에 같은 미저장 확인을 묻고, 저장에 성공해 닫을 때는 묻지 않는다', async () => {
    // clearAllMocks 는 앞 시험이 남긴 1회용 응답을 지우지 않는다 — 확인 응답은 이 시험에서만 정한다.
    mockConfirm.mockReset();
    vi.mocked(userAdminService.createUser).mockResolvedValue(undefined as any);
    renderHub();
    await screen.findByText('row-user1');

    // 바뀐 입력이 없으면 묻지 않고 닫는다.
    fireEvent.click(screen.getByRole('button', { name: /사용자 등록/ }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'user-form-cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(mockConfirm).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /사용자 등록/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'user-form-make-dirty' }));

    mockConfirm.mockResolvedValueOnce(false);
    fireEvent.click(within(dialog).getByRole('button', { name: 'user-form-cancel' }));
    await waitFor(() => expect(mockConfirm).toHaveBeenCalledTimes(1));
    expect(mockConfirm).toHaveBeenLastCalledWith(expect.objectContaining({ variant: 'destructive' }));
    expect(dialog).toBeInTheDocument();

    // 모달 자체의 닫기 요청(Esc·배경·X)도 같은 확인을 한 번만 거친다.
    mockConfirm.mockResolvedValueOnce(false);
    fireEvent.click(within(dialog).getByRole('button', { name: 'modal-close' }));
    await waitFor(() => expect(mockConfirm).toHaveBeenCalledTimes(2));
    expect(dialog).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'form-submit' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(userAdminService.createUser).toHaveBeenCalledTimes(1);
    expect(mockConfirm).toHaveBeenCalledTimes(2);
  });

  // 공용 모달은 화면이 넘긴 닫기 함수가 이미 미저장 확인을 거치는지 그 함수 자체로 가려낸다 — 화면이 그 함수를 감싸 넘기면
  //   모달의 확인과 화면의 확인이 차례로 두 번 뜬다. 그래서 실제 폼·공용 모달·확인 창을 거쳐 Esc 로 닫아 본다.
  it('실제 사용자 폼과 공용 모달에서 값을 바꾸고 Esc 로 닫으면 미저장 확인이 한 번만 열리고, 버리면 창이 닫힌다', async () => {
    realUi.on = true;
    renderHub();
    await screen.findByText('row-user1');
    fireEvent.click(screen.getByRole('button', { name: /사용자 등록/ }));
    const modal = await screen.findByRole('dialog', { name: '신규 사용자 등록' });
    const userName = within(modal).getByPlaceholderText('예: 홍길동');
    fireEvent.change(userName, { target: { value: '작성 중 사용자' } });

    fireEvent.keyDown(modal, { key: 'Escape' });
    expect(await screen.findAllByRole('heading', { name: '저장하지 않은 변경' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '계속 편집' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: '저장하지 않은 변경' })).not.toBeInTheDocument());
    expect(screen.getByRole('dialog', { name: '신규 사용자 등록' })).toBeInTheDocument();
    expect(userName).toHaveValue('작성 중 사용자');

    fireEvent.keyDown(modal, { key: 'Escape' });
    expect(await screen.findAllByRole('heading', { name: '저장하지 않은 변경' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '변경 버리고 닫기' }));
    // 버린 뒤에는 두 번째 확인 없이 닫힌다.
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '신규 사용자 등록' })).not.toBeInTheDocument());
    expect(screen.queryByRole('heading', { name: '저장하지 않은 변경' })).not.toBeInTheDocument();
    expect(userAdminService.createUser).not.toHaveBeenCalled();
  });

  it('사용자 창에서 버리기를 확인하면 바뀐 입력이 있어도 닫는다', async () => {
    mockConfirm.mockReset();
    renderHub();
    await screen.findByText('row-user1');
    fireEvent.click(screen.getByRole('button', { name: /사용자 등록/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'user-form-make-dirty' }));

    mockConfirm.mockResolvedValueOnce(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'user-form-cancel' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(mockConfirm).toHaveBeenCalledTimes(1);
  });

  it('부서 form submit은 delete/edit을 잠그고 서버 필드 오류 뒤 모달 상태를 복구한다', async () => {
    const serverError = {
      response: { data: { errors: [{ field: 'ognzNm', message: '이미 사용 중인 부서명입니다.' }] } },
    };
    const pending = deferred<void>();
    vi.mocked(deptAdminService.createDept).mockReturnValueOnce(pending.promise as any);
    renderHub('DEPTS');
    const planning = (await screen.findByText('기획부')).closest('button');
    fireEvent.click(planning!);

    fireEvent.click(screen.getByRole('button', { name: '부서 등록' }));
    const dialog = await screen.findByRole('dialog');
    const submit = within(dialog).getByRole('button', { name: 'dept-form-submit' });
    const cancel = within(dialog).getByRole('button', { name: 'dept-form-cancel' });
    act(() => {
      submit.click();
      submit.click();
    });

    await waitFor(() => expect(deptAdminService.createDept).toHaveBeenCalledTimes(1));
    const busy = within(dialog).getByRole('button', { name: 'dept-form-submit-pending' });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(cancel).toBeDisabled();
    expect(dialog).toHaveAttribute('data-close-disabled', 'true');
    const remove = screen.getByRole('button', { name: '부서 삭제' });
    const edit = screen.getByRole('button', { name: '정보 수정' });
    expect(remove).toBeDisabled();
    expect(remove).not.toHaveAttribute('aria-busy');
    expect(edit).toBeDisabled();
    act(() => {
      remove.click();
      edit.click();
      cancel.click();
      within(dialog).getByRole('button', { name: 'modal-close' }).click();
    });
    expect(deptAdminService.deleteDept).not.toHaveBeenCalled();
    expect(dialog).toBeInTheDocument();

    await act(async () => pending.reject(serverError));

    await waitFor(() => expect(mockDeptFormError).toHaveBeenCalledWith(serverError));
    expect(mockToast).not.toHaveBeenCalledWith(expect.any(String), 'error');
    expect(dialog).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'dept-form-submit' })).toBeEnabled();
    expect(cancel).toBeEnabled();
    expect(remove).toBeEnabled();
    expect(dialog).not.toHaveAttribute('data-close-disabled');
  });

  it('[2026-11-25 V2_155] 부서 수정은 조직도에서 연 부서의 버전을 함께 보내고, 동시 수정 거절(409)은 서버 안내를 그대로 보인다', async () => {
    vi.mocked(deptAdminService.getDeptTree).mockResolvedValue([
      { ognzId: 'D-100', ognzNm: '기획부', version: 9 },
      { ognzId: 'D-200', ognzNm: '개발부' },
    ]);
    const conflict = '다른 사용자가 먼저 수정했습니다. 저장하지 않았으니 최신 내용을 다시 불러온 뒤 고쳐 주세요.';
    vi.mocked(deptAdminService.updateDept).mockRejectedValueOnce({ response: { status: 409, data: { success: false, message: conflict } } });
    renderHub('DEPTS');
    fireEvent.click((await screen.findByText('기획부')).closest('button')!);

    fireEvent.click(screen.getByRole('button', { name: '정보 수정' }));
    const dialog = await screen.findByRole('dialog');
    // 그사이 다른 관리자가 이름을 고쳐 서버의 버전은 10 이다 — 409 뒤 다시 읽는 조직도가 그 값을 준다.
    vi.mocked(deptAdminService.getDeptTree).mockResolvedValue([
      { ognzId: 'D-100', ognzNm: '기획조정부', version: 10 },
      { ognzId: 'D-200', ognzNm: '개발부' },
    ]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'dept-form-submit' }));

    await waitFor(() => expect(deptAdminService.updateDept).toHaveBeenCalledWith('D-100', expect.objectContaining({ version: 9 })));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith(conflict, 'error'));

    // 덮어쓰지 않았다 — 조직도를 다시 읽고 창을 닫는다. 옛 값을 새 버전으로 다시 보내면 상대가 고친 이름을 되돌린다.
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(deptAdminService.updateDept).toHaveBeenCalledTimes(1);

    // 다시 열면 최신 값과 새 버전으로 고친다 — 같은 409 가 되풀이되지 않고 상대의 변경도 남는다.
    fireEvent.click(screen.getByRole('button', { name: '정보 수정' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'dept-form-submit' }));
    await waitFor(() => expect(deptAdminService.updateDept).toHaveBeenLastCalledWith('D-100', expect.objectContaining({ version: 10 })));
  });

  it('부서 수정 409 뒤 조직도 다시 읽기마저 실패하면 다시 읽을 때까지 상세의 수정·삭제를 잠근다 — 옛 버전으로 다시 고치지 않는다', async () => {
    vi.mocked(deptAdminService.getDeptTree).mockResolvedValue([
      { ognzId: 'D-100', ognzNm: '기획부', version: 9 },
      { ognzId: 'D-200', ognzNm: '개발부' },
    ]);
    vi.mocked(deptAdminService.updateDept).mockRejectedValueOnce({ response: { status: 409, data: { success: false, message: '다른 사용자가 먼저 수정했습니다.' } } });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderHub('DEPTS', queryClient);
    fireEvent.click((await screen.findByText('기획부')).closest('button')!);
    fireEvent.click(screen.getByRole('button', { name: '정보 수정' }));
    const dialog = await screen.findByRole('dialog');

    // 409 뒤 다시 읽기는 503 으로 실패하고, 그 다음 다시 시도는 다른 관리자가 저장한 버전 10 을 준다.
    vi.mocked(deptAdminService.getDeptTree)
      .mockRejectedValueOnce({ response: { status: 503, data: { success: false } } })
      .mockResolvedValue([
        { ognzId: 'D-100', ognzNm: '기획조정부', version: 10 },
        { ognzId: 'D-200', ognzNm: '개발부' },
      ]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'dept-form-submit' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: '정보 수정' })).toBeDisabled();

    // 조직도 오류 표시의 다시 시도와 같다(이 시험의 오류 표시는 단추 없는 모의다).
    await act(async () => { await queryClient.refetchQueries(); });
    await waitFor(() => expect(screen.getByRole('button', { name: '정보 수정' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '정보 수정' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'dept-form-submit' }));
    await waitFor(() => expect(deptAdminService.updateDept).toHaveBeenLastCalledWith('D-100', expect.objectContaining({ version: 10 })));
    expect(deptAdminService.updateDept).toHaveBeenCalledTimes(2);
  });

  it('[2026-11-25 V2_155] 편집 창이 열린 동안 조직도가 다시 조회돼도 저장은 연 때의 버전을 보낸다 — 새 버전으로 남의 변경을 덮지 않는다', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.mocked(deptAdminService.getDeptTree).mockResolvedValue([
      { ognzId: 'D-100', ognzNm: '기획부', version: 9 },
      { ognzId: 'D-200', ognzNm: '개발부' },
    ]);
    vi.mocked(deptAdminService.updateDept).mockResolvedValue(undefined as never);
    renderHub('DEPTS', queryClient);
    fireEvent.click((await screen.findByText('기획부')).closest('button')!);
    fireEvent.click(screen.getByRole('button', { name: '정보 수정' }));
    const dialog = await screen.findByRole('dialog');

    // 다른 관리자가 고쳐 버전이 10 이 됐고, 이 화면의 조직도 조회가 그것을 다시 받았다.
    vi.mocked(deptAdminService.getDeptTree).mockResolvedValue([
      { ognzId: 'D-100', ognzNm: '기획부', version: 10 },
      { ognzId: 'D-200', ognzNm: '개발부' },
    ]);
    const calls = vi.mocked(deptAdminService.getDeptTree).mock.calls.length;
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ['admin-depts'] }); });
    await waitFor(() => expect(vi.mocked(deptAdminService.getDeptTree).mock.calls.length).toBeGreaterThan(calls));

    fireEvent.click(within(dialog).getByRole('button', { name: 'dept-form-submit' }));

    await waitFor(() => expect(deptAdminService.updateDept).toHaveBeenCalledWith('D-100', expect.objectContaining({ version: 9 })));
  });

  it('[2026-11-25 V2_155] 계층 저장이 성공하면 조직도를 다시 받아 옮긴 부서의 새 버전을 쓴다', async () => {
    vi.mocked(saveDeptHierarchyAction).mockResolvedValueOnce({ success: true, message: '조직 계층을 저장했습니다.' });
    renderHub('DEPTS');
    await screen.findByText('기획부');
    fireEvent.click(screen.getByRole('button', { name: 'test-drag-start' }));
    fireEvent.click(screen.getByRole('button', { name: 'test-drag-move' }));
    fireEvent.click(screen.getByRole('button', { name: 'test-drag-end' }));
    const saveButton = screen.getByRole('button', { name: '조직 계층 저장' });
    await waitFor(() => expect(saveButton).toBeEnabled());
    const calls = vi.mocked(deptAdminService.getDeptTree).mock.calls.length;

    fireEvent.click(saveButton);

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('조직 계층을 저장했습니다.', 'success'));
    await waitFor(() => expect(vi.mocked(deptAdminService.getDeptTree).mock.calls.length).toBeGreaterThan(calls));
  });

  it('계층 저장 뒤 조직도를 다시 받기 전에는 저장을 다시 열지 않는다 — 옛 버전으로 보내 자기 저장에 막히지 않게 한다', async () => {
    vi.mocked(saveDeptHierarchyAction).mockResolvedValue({ success: true, message: '조직 계층을 저장했습니다.' });
    renderHub('DEPTS');
    await screen.findByText('기획부');
    const drag = () => {
      fireEvent.click(screen.getByRole('button', { name: 'test-drag-start' }));
      fireEvent.click(screen.getByRole('button', { name: 'test-drag-move' }));
      fireEvent.click(screen.getByRole('button', { name: 'test-drag-end' }));
    };
    drag();
    const saveButton = screen.getByRole('button', { name: '조직 계층 저장' });
    await waitFor(() => expect(saveButton).toBeEnabled());
    const refetch = deferred<Awaited<ReturnType<typeof deptAdminService.getDeptTree>>>();
    vi.mocked(deptAdminService.getDeptTree).mockReturnValueOnce(refetch.promise);

    fireEvent.click(saveButton);
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('조직 계층을 저장했습니다.', 'success'));

    // 재조회를 기다리는 동안 저장은 아직 진행 중이다 — 단추는 '저장 중' 으로 잠겨 있다.
    expect(screen.getByRole('button', { name: '조직 계층 저장 중…' })).toBeDisabled();
    await act(async () => { refetch.resolve([{ ognzId: 'D-100', ognzNm: '기획부', version: 1 }, { ognzId: 'D-200', ognzNm: '개발부', version: 1 }] as never); });
    await waitFor(() => expect(screen.queryByRole('button', { name: '조직 계층 저장 중…' })).toBeNull());
  });

  it('상세 패널의 소속·상태는 상세 API 의 실데이터로 표시한다', async () => {
    await selectFirstRow();

    await waitFor(() => {
      expect(userAdminService.getUser).toHaveBeenCalledWith('user1');
    });
    // [DIP V9] 소속은 부서 ID 가 아니라 이름(ID)으로, 권한 그룹도 함께 보인다.
    await screen.findByText('기획부 (D-100)');
    // 배지만 본다 — 사용자 탭의 '계정 상태' 조건 선택지에도 '정상' 이 있다(DIP B5 F4).
    await screen.findByText('정상', { selector: 'span' });
    expect(screen.getByText('ROLE_USER, ROLE_REPORTER')).toBeInTheDocument();
  });

  describe('권한 그룹 칸은 상세를 받기 전·실패 뒤를 없음과 가른다', () => {
    // 목록 행에는 권한 그룹이 없다 — 상세가 오기 전에 '없음' 을 보이면 그룹이 있는 사용자를 그룹 없는 사용자로 말한다.
    const groupsValue = () => screen.getByText('권한 그룹', { selector: 'dt' }).nextElementSibling as HTMLElement;

    it('상세를 받는 동안에는 불러오는 중이라고 말하고, 받으면 그룹을 보인다', async () => {
      const detail = deferred<typeof detailRecord>();
      vi.mocked(userAdminService.getUser).mockReturnValueOnce(detail.promise as any);
      await selectFirstRow();

      await waitFor(() => expect(groupsValue()).toHaveTextContent('권한 그룹을 불러오는 중입니다.'));
      expect(within(groupsValue()).getByRole('status')).toHaveTextContent('권한 그룹을 불러오는 중입니다.');
      expect(groupsValue()).not.toHaveTextContent('없음');
      // 목록 행의 기본 정보는 상세를 기다리지 않고 그대로 보인다.
      expect(screen.getByRole('heading', { level: 2, name: '홍길동' })).toBeInTheDocument();

      await act(async () => detail.resolve(detailRecord));
      await waitFor(() => expect(groupsValue()).toHaveTextContent('ROLE_USER, ROLE_REPORTER'));
      expect(within(groupsValue()).queryByRole('status')).toBeNull();
    });

    it('상세 조회가 실패하면 확인하지 못했다고 말한다(없음으로 남지 않는다)', async () => {
      vi.mocked(userAdminService.getUser).mockRejectedValueOnce(
        Object.assign(new Error('사용자를 찾을 수 없습니다.'), { response: { status: 404 } }),
      );
      await selectFirstRow();

      await waitFor(() => expect(groupsValue()).toHaveTextContent('권한 그룹을 확인하지 못했습니다.'));
      expect(groupsValue()).not.toHaveTextContent('없음');
      expect(within(groupsValue()).queryByRole('status')).toBeNull();
    });

    it('상세에 그룹이 없으면 그때 없음이라고 말한다', async () => {
      vi.mocked(userAdminService.getUser).mockResolvedValueOnce({ ...detailRecord, groups: [] } as any);
      await selectFirstRow();

      await waitFor(() => expect(groupsValue()).toHaveTextContent(/^없음$/));
    });
  });

  it('[2026-10-18] 상세가 오기 전에는 수정을 열지 않는다 — 목록 행의 가린 연락처로 폼을 채우지 않는다', async () => {
    const detail = deferred<typeof detailRecord>();
    vi.mocked(userAdminService.getUserList).mockResolvedValue({
      ...listPage, list: [{ ...listRow, mblTelno: '010****2222', emlAddr: 'u1***@test.com' }],
    } as any);
    vi.mocked(userAdminService.getUser).mockReturnValueOnce(detail.promise as any);
    await selectFirstRow();

    const edit = await screen.findByRole('button', { name: '정보 수정' });
    expect(edit, '목록 행만 있을 때 수정이 열리면 가린 값이 저장된다').toBeDisabled();

    await act(async () => detail.resolve(detailRecord));
    await screen.findByText('기획부 (D-100)');
    expect(screen.getByRole('button', { name: '정보 수정' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '정보 수정' }));
    await screen.findByText('사용자 정보 수정');
    const seed = screen.getByTestId('user-form-initial').textContent ?? '';
    expect(seed).toContain('"mblTelno":"01011112222"');
    expect(seed).not.toContain('*');
  });

  it('수정 폼은 상세 API 전체 레코드를 시드로 받아 소속 부서를 보존한 채 updateUser 를 호출한다', async () => {
    vi.mocked(userAdminService.updateUser).mockResolvedValue(undefined as any);
    await selectFirstRow();

    // 상세가 도착한 뒤 수정 모달을 연다(실사용 순서와 동일).
    await screen.findByText('기획부 (D-100)');
    fireEvent.click(screen.getAllByRole('button', { name: /정보 수정/ })[0]!);
    await screen.findByText('사용자 정보 수정');
    expect(screen.getByTestId('user-form-mode').textContent).toBe('edit');
    expect(screen.getByTestId('user-form-initial').textContent).toContain('"ognzId":"D-100"');

    fireEvent.click(screen.getByText('form-submit'));
    await waitFor(() => {
      expect(userAdminService.updateUser).toHaveBeenCalledWith(
        'user1',
        expect.objectContaining({ ognzId: 'D-100', version: 7 }),
      );
    });
    expect(mockToast).toHaveBeenCalledWith('사용자 정보가 수정되었습니다.', 'success');
  });

  it('[V2_156] 동시 수정(409)으로 저장이 막히면 창을 닫고 목록과 상세(편집 버전)를 다시 읽는다 — 다시 연 창이 옛 버전을 또 보내지 않는다', async () => {
    const conflict = Object.assign(new Error('다른 사용자가 먼저 수정했습니다.'), { response: { status: 409 } });
    vi.mocked(userAdminService.updateUser).mockRejectedValue(conflict);
    await selectFirstRow();
    const listCallsBefore = vi.mocked(userAdminService.getUserList).mock.calls.length;

    await screen.findByText('기획부 (D-100)');
    expect(userAdminService.getUser).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getAllByRole('button', { name: /정보 수정/ })[0]!);
    await screen.findByText('사용자 정보 수정');
    fireEvent.click(screen.getByText('form-submit'));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('다른 사용자가 먼저 수정했습니다.', 'error'));
    await waitFor(() => expect(screen.queryByText('사용자 정보 수정')).not.toBeInTheDocument());
    await waitFor(() => expect(vi.mocked(userAdminService.getUserList).mock.calls.length).toBeGreaterThan(listCallsBefore));
    await waitFor(() => expect(userAdminService.getUser).toHaveBeenCalledTimes(2));
  });

  it('사용자 등록 중 409 충돌이 나면 입력 수정을 위해 등록 창을 열어 둔다', async () => {
    const conflict = Object.assign(new Error('이미 존재하는 사용자 ID입니다.'), { response: { status: 409 } });
    vi.mocked(userAdminService.createUser).mockRejectedValueOnce(conflict);
    renderHub('USERS');
    await screen.findByText('row-user1');
    fireEvent.click(screen.getByRole('button', { name: /사용자 등록/ }));
    await screen.findByText('신규 사용자 등록');
    fireEvent.click(screen.getByText('form-submit'));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('이미 존재하는 사용자 ID입니다.', 'error'));
    expect(screen.getByText('신규 사용자 등록')).toBeInTheDocument();
  });

  it('[V2_156] 상세를 다시 읽는 동안에는 수정 창을 열 수 없고, 다 읽은 뒤 연 창은 새 편집 버전으로 저장한다', async () => {
    const conflict = Object.assign(new Error('다른 사용자가 먼저 수정했습니다.'), { response: { status: 409 } });
    vi.mocked(userAdminService.updateUser).mockRejectedValueOnce(conflict).mockResolvedValueOnce(undefined);
    let releaseRefetch: (value: unknown) => void = () => {};
    vi.mocked(userAdminService.getUser)
      .mockResolvedValueOnce(detailRecord as any)
      .mockReturnValueOnce(new Promise(resolve => { releaseRefetch = resolve; }) as any);
    await selectFirstRow();

    await screen.findByText('기획부 (D-100)');
    fireEvent.click(screen.getAllByRole('button', { name: /정보 수정/ })[0]!);
    await screen.findByText('사용자 정보 수정');
    fireEvent.click(screen.getByText('form-submit'));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('다른 사용자가 먼저 수정했습니다.', 'error'));

    // 재조회가 끝나기 전 — 수정 버튼이 잠겨 옛 버전(7)을 잡을 수 없다.
    await waitFor(() => expect(userAdminService.getUser).toHaveBeenCalledTimes(2));
    for (const button of screen.getAllByRole('button', { name: /정보 수정/ })) expect(button).toBeDisabled();

    await act(async () => releaseRefetch({ ...detailRecord, version: 8 }));
    await waitFor(() => expect(screen.getAllByRole('button', { name: /정보 수정/ })[0]).toBeEnabled());
    fireEvent.click(screen.getAllByRole('button', { name: /정보 수정/ })[0]!);
    await screen.findByText('사용자 정보 수정');
    fireEvent.click(screen.getByText('form-submit'));
    await waitFor(() => expect(userAdminService.updateUser).toHaveBeenLastCalledWith('user1', expect.objectContaining({ version: 8 })));
  });

  it('수정 인가 실패(403) 시 서버 메시지를 그대로 표시한다', async () => {
    vi.mocked(userAdminService.updateUser).mockRejectedValue(new Error('접근 권한이 없습니다.'));
    await selectFirstRow();

    await screen.findByText('기획부 (D-100)');
    fireEvent.click(screen.getAllByRole('button', { name: /정보 수정/ })[0]!);
    await screen.findByText('사용자 정보 수정');
    fireEvent.click(screen.getByText('form-submit'));

    await waitFor(() => {
      expect(mockToast).toHaveBeenCalledWith('접근 권한이 없습니다.', 'error');
    });
  });

  it('사용자 삭제를 동기 잠금하고 pending·실패 피드백과 선택 상태를 보존한다', async () => {
    const pending = deferred<void>();
    mockConfirm.mockResolvedValue(true);
    vi.mocked(userAdminService.deleteUser).mockReturnValueOnce(pending.promise as any);
    await selectFirstRow();
    await screen.findByText('기획부 (D-100)');
    fireEvent.click(screen.getAllByRole('button', { name: /정보 수정/ })[0]!);
    const dialog = await screen.findByRole('dialog');
    const formSubmit = within(dialog).getByRole('button', { name: 'form-submit' });
    const formCancel = within(dialog).getByRole('button', { name: 'user-form-cancel' });

    const remove = await screen.findByRole('button', { name: '사용자 삭제' });
    act(() => {
      remove.click();
      remove.click();
    });

    await waitFor(() => expect(mockConfirm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(userAdminService.deleteUser).toHaveBeenCalledTimes(1));
    expect(userAdminService.deleteUser).toHaveBeenCalledWith('user1');
    // 삭제가 진행 중이면 자식 폼(사용자 수정·비밀번호 초기화)의 쓰기는 일어나지 않는다.
    expect(userAdminService.updatePassword).not.toHaveBeenCalled();
    expect(userAdminService.updateUser).not.toHaveBeenCalled();
    const busy = screen.getByRole('button', { name: '사용자 삭제 중…' });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(formSubmit).toBeDisabled();
    expect(screen.getByRole('button', { name: '비밀번호 초기화' })).toBeDisabled();
    expect(formSubmit).not.toHaveAttribute('aria-busy');
    expect(formCancel).toBeDisabled();
    screen.getAllByRole('button', { name: /정보 수정/ }).forEach((button) => expect(button).toBeDisabled());
    act(() => {
      formSubmit.click();
      formCancel.click();
      within(dialog).getByRole('button', { name: 'modal-close' }).click();
    });
    expect(userAdminService.updateUser).not.toHaveBeenCalled();
    expect(dialog).toBeInTheDocument();

    await act(async () => pending.reject(new Error('접근 권한이 없습니다.')));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('접근 권한이 없습니다.', 'error'));
    expect(screen.getByRole('heading', { level: 2, name: '홍길동' })).toBeVisible();
    expect(screen.getByRole('button', { name: '사용자 삭제' })).toBeEnabled();
    expect(within(dialog).getByRole('button', { name: 'form-submit' })).toBeEnabled();
    expect(formCancel).toBeEnabled();
  });

  it('부서 삭제는 조직도에서 받은 버전을 모르면 묻지도 보내지도 않고 조직도를 다시 불러온다', async () => {
    mockConfirm.mockResolvedValue(true);
    renderHub('DEPTS');
    fireEvent.click((await screen.findByText('기획부')).closest('button')!);
    const callsBefore = vi.mocked(deptAdminService.getDeptTree).mock.calls.length;
    fireEvent.click(await screen.findByRole('button', { name: '부서 삭제' }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('부서 정보를 다시 불러온 뒤 삭제해 주세요.', 'error'));
    expect(mockConfirm).not.toHaveBeenCalled();
    expect(deptAdminService.deleteDept).not.toHaveBeenCalled();
    await waitFor(() => expect(vi.mocked(deptAdminService.getDeptTree).mock.calls.length).toBeGreaterThan(callsBefore));
  });

  it('부서 삭제가 동시 수정(409)으로 거절되면 서버 안내를 보이고 조직도를 다시 읽는다 — 다음 시도가 옛 버전을 또 보내지 않는다', async () => {
    mockConfirm.mockResolvedValue(true);
    vi.mocked(deptAdminService.getDeptTree).mockResolvedValue([{ ognzId: 'D-100', ognzNm: '기획부', version: 4 }]);
    const conflict = Object.assign(new Error('다른 사용자가 먼저 수정했습니다.'), { response: { status: 409 } });
    vi.mocked(deptAdminService.deleteDept).mockRejectedValueOnce(conflict);
    renderHub('DEPTS');
    fireEvent.click((await screen.findByText('기획부')).closest('button')!);
    const callsBefore = vi.mocked(deptAdminService.getDeptTree).mock.calls.length;
    // 409 뒤 재조회가 끝나기 전에는 삭제를 다시 받지 않는다 — 받으면 옛 버전 4 를 또 보낸다.
    const reread = deferred<Awaited<ReturnType<typeof deptAdminService.getDeptTree>>>();
    vi.mocked(deptAdminService.getDeptTree).mockReturnValueOnce(reread.promise);
    fireEvent.click(await screen.findByRole('button', { name: '부서 삭제' }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('다른 사용자가 먼저 수정했습니다.', 'error'));
    expect(deptAdminService.deleteDept).toHaveBeenCalledWith('D-100', 4);
    await waitFor(() => expect(vi.mocked(deptAdminService.getDeptTree).mock.calls.length).toBeGreaterThan(callsBefore));
    expect(screen.getByRole('button', { name: '부서 삭제 중…' })).toBeDisabled();
    act(() => { screen.getByRole('button', { name: '부서 삭제 중…' }).click(); });
    expect(deptAdminService.deleteDept).toHaveBeenCalledTimes(1);

    await act(async () => reread.resolve([{ ognzId: 'D-100', ognzNm: '기획부', version: 5 }]));
    fireEvent.click(await screen.findByRole('button', { name: '부서 삭제' }));
    await waitFor(() => expect(deptAdminService.deleteDept).toHaveBeenCalledTimes(2));
    expect(deptAdminService.deleteDept).toHaveBeenLastCalledWith('D-100', 5);
  });

  it('부서 삭제를 동기 잠금하고 pending·실패 피드백과 선택 상태를 보존한다', async () => {
    const pending = deferred<void>();
    mockConfirm.mockResolvedValue(true);
    vi.mocked(deptAdminService.getDeptTree).mockResolvedValue([
      { ognzId: 'D-100', ognzNm: '기획부', version: 4 },
      { ognzId: 'D-200', ognzNm: '개발부', version: 1 },
    ]);
    vi.mocked(deptAdminService.deleteDept).mockReturnValueOnce(pending.promise as any);
    renderHub('DEPTS');
    const planningButton = (await screen.findByText('기획부')).closest('button');
    fireEvent.click(planningButton!);
    fireEvent.click(screen.getByRole('button', { name: '정보 수정' }));
    const dialog = await screen.findByRole('dialog');
    const formSubmit = within(dialog).getByRole('button', { name: 'dept-form-submit' });
    const formCancel = within(dialog).getByRole('button', { name: 'dept-form-cancel' });
    const remove = await screen.findByRole('button', { name: '부서 삭제' });

    act(() => {
      remove.click();
      remove.click();
    });

    await waitFor(() => expect(mockConfirm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(deptAdminService.deleteDept).toHaveBeenCalledTimes(1));
    expect(deptAdminService.deleteDept).toHaveBeenCalledWith('D-100', 4);
    const busy = screen.getByRole('button', { name: '부서 삭제 중…' });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(formSubmit).toBeDisabled();
    expect(formSubmit).not.toHaveAttribute('aria-busy');
    expect(formCancel).toBeDisabled();
    expect(screen.getByRole('button', { name: '정보 수정' })).toBeDisabled();
    const hierarchySave = screen.getByRole('button', { name: '조직 계층 저장' });
    expect(hierarchySave).toBeDisabled();
    expect(hierarchySave).not.toHaveAttribute('aria-busy');
    act(() => {
      formSubmit.click();
      formCancel.click();
      within(dialog).getByRole('button', { name: 'modal-close' }).click();
    });
    expect(deptAdminService.updateDept).not.toHaveBeenCalled();
    expect(dialog).toBeInTheDocument();

    await act(async () => pending.reject(new Error('소속 사용자가 남아 있습니다.')));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('소속 사용자가 남아 있습니다.', 'error'));
    expect(screen.getByRole('heading', { level: 2, name: '기획부' })).toBeVisible();
    expect(screen.getByRole('button', { name: '부서 삭제' })).toBeEnabled();
    expect(within(dialog).getByRole('button', { name: 'dept-form-submit' })).toBeEnabled();
    expect(formCancel).toBeEnabled();
  });

  it('사용자 삭제 확인은 실제로 일어나는 일과 되돌릴 수 있는 대안을 말한다', async () => {
    // 서버는 게시글·댓글을 시스템 관리자로 옮기고 주소록·알림과 수신 설정·커뮤니티 가입 정보·로그인 정책을 지운다. 로그인만 막는 비활성화가 같은
    //   화면에 있다. 기능별 낱말은 그 기능의 마커 블록에 있어, 블록과 함께 빠지는 기능 소유 파일로 기대 문장을 가른다(가이드 §4.2) —
    //   원본은 모든 기능이 있어 종전 문장 그대로다.
    const words = (pairs: readonly (readonly [string, string])[]) => keepInProjection(pairs, ([, file]) => file).map(([word]) => word);
    const reassigned = words([
      ['게시글', 'frontend/src/app/actions/boardActions.ts'],
      ['댓글', 'frontend/src/app/actions/commentActions.ts'],
    ]);
    const removed = [...words([
      ['주소록', 'frontend/src/extensions/addressbook/shell-links.ts'],
      ['알림·수신 설정', 'frontend/src/extensions/notification/delivery-channels.ts'],
      ['커뮤니티 가입 정보', 'frontend/src/app/admin/community/page.tsx'],
    ]), '로그인 정책'];
    mockConfirm.mockResolvedValue(false);
    await selectFirstRow();

    fireEvent.click(await screen.findByRole('button', { name: '사용자 삭제' }));
    await waitFor(() => expect(mockConfirm).toHaveBeenCalled());

    const { message } = mockConfirm.mock.calls[0]![0] as { message: string };
    // 앞 문장까지 붙여 본다 — 빠진 기능의 낱말이 앞에 남아도 뒷부분만으로 통과하지 않게 한다.
    expect(message).toContain(
      `영구히 삭제합니다. ${reassigned.length > 0 ? `작성한 ${reassigned.join('·')}은 시스템 관리자 계정으로 옮겨지고, ` : ''}${removed.join('·')}은 함께 삭제됩니다.`,
    );
    expect(message).toContain('로그인만 막으려면 삭제하지 말고 계정 상태를 비활성으로 바꾸세요');
  });

  it('삭제 확인을 거부하면 deleteUser 를 호출하지 않는다', async () => {
    mockConfirm.mockResolvedValue(false);
    await selectFirstRow();

    fireEvent.click(await screen.findByRole('button', { name: '사용자 삭제' }));
    await waitFor(() => {
      expect(mockConfirm).toHaveBeenCalled();
    });
    expect(userAdminService.deleteUser).not.toHaveBeenCalled();
  });

  it('삭제 인가 실패(403) 시 서버 메시지를 그대로 표시한다', async () => {
    mockConfirm.mockResolvedValue(true);
    vi.mocked(userAdminService.deleteUser).mockRejectedValue(new Error('접근 권한이 없습니다.'));
    await selectFirstRow();

    fireEvent.click(await screen.findByRole('button', { name: '사용자 삭제' }));
    await waitFor(() => {
      expect(mockToast).toHaveBeenCalledWith('접근 권한이 없습니다.', 'error');
    });
  });

  it('상태 일괄 변경을 동기 잠금하고 pending·실패 피드백과 모달을 보존한다', async () => {
    const pending = deferred<{ success: boolean; message: string }>();
    vi.mocked(bulkUpdateUserStatusAction).mockReturnValueOnce(pending.promise);
    renderHub();
    await screen.findByText('row-user1');

    fireEvent.click(screen.getByText('bulk-상태 변경'));
    await screen.findByText('사용자 상태 일괄 변경');
    const submit = screen.getByRole('button', { name: '상태 일괄 적용' });
    act(() => {
      submit.click();
      submit.click();
    });

    await waitFor(() => expect(bulkUpdateUserStatusAction).toHaveBeenCalledTimes(1));
    expect(bulkUpdateUserStatusAction).toHaveBeenCalledWith(['user1'], 'P');
    const busy = screen.getByRole('button', { name: '상태 일괄 적용 중…' });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('dialog')).toHaveAttribute('data-close-disabled', 'true');
    const bulkDelete = screen.getByRole('button', { name: 'bulk-일괄 삭제' });
    expect(bulkDelete).toBeDisabled();
    expect(bulkDelete).not.toHaveAttribute('aria-busy');

    await act(async () => pending.reject(new Error('상태 변경 API 장애')));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('상태 변경 API 장애', 'error'));
    expect(screen.getByText('사용자 상태 일괄 변경')).toBeVisible();
    expect(screen.getByRole('button', { name: '상태 일괄 적용' })).toBeEnabled();
    expect(screen.getByRole('dialog')).not.toHaveAttribute('data-close-disabled');
  });

  it('상태 일괄 변경 인가 실패 시 액션 실패 메시지를 error 로 표시한다', async () => {
    vi.mocked(bulkUpdateUserStatusAction).mockResolvedValue({
      success: false,
      message: '관리자 권한이 필요합니다.',
    });
    renderHub();
    await screen.findByText('row-user1');

    fireEvent.click(screen.getByText('bulk-상태 변경'));
    await screen.findByText('사용자 상태 일괄 변경');
    fireEvent.click(screen.getByRole('button', { name: '상태 일괄 적용' }));

    await waitFor(() => {
      expect(mockToast).toHaveBeenCalledWith('관리자 권한이 필요합니다.', 'error');
    });
  });

  it('일괄 삭제는 같은 tick 중복 실행을 막고 pending·실패 피드백을 제공한다', async () => {
    const pending = deferred<{ success: boolean; message: string }>();
    mockConfirm.mockResolvedValue(true);
    vi.mocked(bulkDeleteUsersAction).mockReturnValueOnce(pending.promise);
    renderHub();
    await screen.findByText('row-user1');

    const remove = screen.getByText('bulk-일괄 삭제');
    act(() => {
      remove.click();
      remove.click();
    });

    await waitFor(() => expect(mockConfirm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(bulkDeleteUsersAction).toHaveBeenCalledTimes(1));
    expect(bulkDeleteUsersAction).toHaveBeenCalledWith(['user1']);
    const busy = screen.getByRole('button', { name: '일괄 삭제 처리 중…' });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');

    await act(async () => pending.resolve({ success: false, message: '일괄 삭제 권한이 없습니다.' }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('일괄 삭제 권한이 없습니다.', 'error'));
  });

  it('부서 일괄 이동을 동기 잠금하고 pending·실패 피드백과 선택값을 보존한다', async () => {
    const pending = deferred<{ success: boolean; message: string }>();
    vi.mocked(bulkMoveUserDeptAction).mockReturnValueOnce(pending.promise);
    renderHub();
    await screen.findByText('row-user1');

    fireEvent.click(screen.getByText('bulk-부서 이동'));
    fireEvent.click(await screen.findByRole('radio', { name: /개발부/ }));
    const submit = screen.getByRole('button', { name: '부서 이동 실행' });
    act(() => {
      submit.click();
      submit.click();
    });

    await waitFor(() => expect(bulkMoveUserDeptAction).toHaveBeenCalledTimes(1));
    expect(bulkMoveUserDeptAction).toHaveBeenCalledWith(['user1'], 'D-200');
    const busy = screen.getByRole('button', { name: '부서 이동 실행 중…' });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('dialog')).toHaveAttribute('data-close-disabled', 'true');

    await act(async () => pending.reject(new Error('부서 이동 API 장애')));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('부서 이동 API 장애', 'error'));
    expect(screen.getByText('부서 일괄 이동')).toBeVisible();
    expect(screen.getByRole('radio', { name: /개발부/ })).toBeChecked();
    expect(screen.getByRole('button', { name: '부서 이동 실행' })).toBeEnabled();
    expect(screen.getByRole('dialog')).not.toHaveAttribute('data-close-disabled');
  });

  // 부서 상세의 소속 인원은 별도 조회다 — 사용자를 만들고·지우고·옮긴 뒤 그것만 다시 읽지 않으면 옛 인원이 남는다.
  describe('사용자 쓰기에 성공하면 부서 상세의 소속 인원도 다시 읽게 한다', () => {
    const watchInvalidations = () => {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
      const membersInvalidated = () => invalidate.mock.calls.some(([filters]) => JSON.stringify(filters?.queryKey) === JSON.stringify(userOrgKeys.deptMembers.all));
      return { queryClient, membersInvalidated };
    };

    it('사용자 등록', async () => {
      vi.mocked(userAdminService.createUser).mockResolvedValue(undefined as any);
      const { queryClient, membersInvalidated } = watchInvalidations();
      renderHub('USERS', queryClient);
      await screen.findByText('row-user1');
      fireEvent.click(screen.getByRole('button', { name: /사용자 등록/ }));
      await screen.findByText('신규 사용자 등록');
      fireEvent.click(screen.getByText('form-submit'));
      await waitFor(() => expect(mockToast).toHaveBeenCalledWith('사용자가 성공적으로 등록되었습니다.', 'success'));
      await waitFor(() => expect(membersInvalidated()).toBe(true));
    });

    it('사용자 한 명 삭제', async () => {
      mockConfirm.mockResolvedValue(true);
      vi.mocked(userAdminService.deleteUser).mockResolvedValue(undefined as any);
      const { queryClient, membersInvalidated } = watchInvalidations();
      renderHub('USERS', queryClient);
      fireEvent.click(await screen.findByText('row-user1'));
      fireEvent.click(await screen.findByRole('button', { name: '사용자 삭제' }));
      await waitFor(() => expect(userAdminService.deleteUser).toHaveBeenCalledWith('user1'));
      await waitFor(() => expect(membersInvalidated()).toBe(true));
    });

    it('일괄 삭제', async () => {
      mockConfirm.mockResolvedValue(true);
      vi.mocked(bulkDeleteUsersAction).mockResolvedValueOnce({ success: true, message: '삭제했습니다.' });
      const { queryClient, membersInvalidated } = watchInvalidations();
      renderHub('USERS', queryClient);
      fireEvent.click(await screen.findByText('row-user1'));
      expect(await screen.findByRole('heading', { level: 2, name: '홍길동' })).toBeVisible();
      const detailCallsBefore = vi.mocked(userAdminService.getUser).mock.calls.length;
      fireEvent.click(screen.getByText('bulk-일괄 삭제'));
      await waitFor(() => expect(mockToast).toHaveBeenCalledWith('삭제했습니다.', 'success'));
      await waitFor(() => expect(membersInvalidated()).toBe(true));
      await waitFor(() => expect(screen.queryByRole('heading', { level: 2, name: '홍길동' })).not.toBeInTheDocument());
      expect(userAdminService.getUser).toHaveBeenCalledTimes(detailCallsBefore);
    });

    it('부서 일괄 이동', async () => {
      vi.mocked(bulkMoveUserDeptAction).mockResolvedValueOnce({ success: true, message: '옮겼습니다.' });
      const { queryClient, membersInvalidated } = watchInvalidations();
      renderHub('USERS', queryClient);
      await screen.findByText('row-user1');
      fireEvent.click(screen.getByText('bulk-부서 이동'));
      fireEvent.click(await screen.findByRole('radio', { name: /개발부/ }));
      fireEvent.click(screen.getByRole('button', { name: '부서 이동 실행' }));
      await waitFor(() => expect(mockToast).toHaveBeenCalledWith('옮겼습니다.', 'success'));
      await waitFor(() => expect(membersInvalidated()).toBe(true));
    });
  });

  /**
   * [2026-09-05] 비밀번호 초기화 배선. API 와 서비스 메서드는 있었지만 호출부가 0건이었다.
   * 대상 식별은 삭제와 같은 축(selectedItemId = 목록 행의 userId)이다.
   */
  it('비밀번호 초기화 form submit은 parent action을 잠그고 서버 오류 뒤 모달 상태를 복구한다', async () => {
    const serverError = {
      response: { data: { errors: [{ field: 'newPassword', message: '최근 사용한 비밀번호입니다.' }] } },
    };
    const pending = deferred<void>();
    vi.mocked(userAdminService.updatePassword).mockReturnValueOnce(pending.promise as any);
    await selectFirstRow();

    fireEvent.click(await screen.findByRole('button', { name: '비밀번호 초기화' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: '비밀번호 초기화' })).toBeInTheDocument();
    expect(screen.getByTestId('password-form-target')).toHaveTextContent('홍길동(user1)');
    const submit = within(dialog).getByRole('button', { name: 'password-form-submit' });
    const cancel = within(dialog).getByRole('button', { name: 'password-form-cancel' });
    act(() => {
      submit.click();
      submit.click();
    });

    await waitFor(() => expect(userAdminService.updatePassword).toHaveBeenCalledTimes(1));
    expect(userAdminService.updatePassword).toHaveBeenCalledWith('user1', { newPassword: 'NewPassword1!' });
    const busy = within(dialog).getByRole('button', { name: 'password-form-submit-pending' });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(cancel).toBeDisabled();
    expect(dialog).toHaveAttribute('data-close-disabled', 'true');
    // 초기화가 진행 중이면 같은 화면의 삭제·일괄 작업도 잠긴다.
    expect(screen.getByRole('button', { name: '사용자 삭제' })).toBeDisabled();
    const bulkDelete = screen.getByRole('button', { name: 'bulk-일괄 삭제' });
    expect(bulkDelete).toBeDisabled();
    act(() => {
      bulkDelete.click();
      cancel.click();
      within(dialog).getByRole('button', { name: 'modal-close' }).click();
    });
    expect(bulkDeleteUsersAction).not.toHaveBeenCalled();
    expect(userAdminService.deleteUser).not.toHaveBeenCalled();
    expect(dialog).toBeInTheDocument();

    await act(async () => pending.reject(serverError));

    // 실패는 폼이 소유한다 — 허브는 error 토스트를 띄우지 않고 모달·선택 상태를 유지한다.
    await waitFor(() => expect(mockPasswordFormError).toHaveBeenCalledWith(serverError));
    expect(mockToast).not.toHaveBeenCalledWith(expect.any(String), 'error');
    expect(dialog).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: '홍길동' })).toBeVisible();
    expect(within(dialog).getByRole('button', { name: 'password-form-submit' })).toBeEnabled();
    expect(cancel).toBeEnabled();
    expect(screen.getByRole('button', { name: '사용자 삭제' })).toBeEnabled();
    expect(dialog).not.toHaveAttribute('data-close-disabled');
  });

  it('비밀번호 초기화 성공을 안내하고 모달을 닫는다', async () => {
    vi.mocked(userAdminService.updatePassword).mockResolvedValueOnce(undefined);
    await selectFirstRow();

    fireEvent.click(await screen.findByRole('button', { name: '비밀번호 초기화' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'password-form-submit' }));

    const listReads = vi.mocked(userAdminService.getUserList).mock.calls.length;
    const detailReads = vi.mocked(userAdminService.getUser).mock.calls.length;
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith(
      expect.stringContaining("'홍길동' 사용자의 비밀번호를 초기화했습니다"), 'success',
    ));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // 초기화는 서버에서 잠금을 풀고 버전을 올린다 — 목록의 잠금 열과 상세가 옛 값으로 남지 않는다.
    await waitFor(() => expect(vi.mocked(userAdminService.getUserList).mock.calls.length).toBeGreaterThan(listReads));
    await waitFor(() => expect(vi.mocked(userAdminService.getUser).mock.calls.length).toBeGreaterThan(detailReads));
  });

  it('상태 일괄 변경에 성공하면 목록과 열어 둔 상세를 함께 다시 읽는다', async () => {
    vi.mocked(bulkUpdateUserStatusAction).mockResolvedValue({ success: true, message: '1명의 상태를 변경했습니다.' });
    await selectFirstRow();
    await screen.findByRole('heading', { level: 2, name: '홍길동' });

    fireEvent.click(screen.getByText('bulk-상태 변경'));
    await screen.findByText('사용자 상태 일괄 변경');
    const listReads = vi.mocked(userAdminService.getUserList).mock.calls.length;
    const detailReads = vi.mocked(userAdminService.getUser).mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: '상태 일괄 적용' }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('1명의 상태를 변경했습니다.', 'success'));
    await waitFor(() => expect(vi.mocked(userAdminService.getUserList).mock.calls.length).toBeGreaterThan(listReads));
    await waitFor(() => expect(vi.mocked(userAdminService.getUser).mock.calls.length).toBeGreaterThan(detailReads));
  });

  it('잠금 해제 연타는 한 번만 보내고 실패를 알린 뒤 같은 계정에서 다시 시도할 수 있다', async () => {
    vi.mocked(userAdminService.getUser).mockResolvedValue({ ...detailRecord, lckYn: 'Y' } as any);
    const pending = deferred<void>();
    vi.mocked(userAdminService.unlockUser).mockReturnValueOnce(pending.promise);
    await selectFirstRow();
    const control = await screen.findByRole('button', { name: '잠금 해제' });
    act(() => { control.click(); control.click(); });
    await waitFor(() => expect(userAdminService.unlockUser).toHaveBeenCalledTimes(1));
    expect(control).toBeDisabled();
    expect(control).toHaveAttribute('aria-busy', 'true');
    await act(async () => { pending.reject(new Error('조치 실패')); });
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('조치 실패', 'error'));
    expect(control).toBeEnabled();
  });

  it('강제 로그아웃 연타는 한 번만 보내고 실패를 알린 뒤 같은 계정에서 다시 시도할 수 있다', async () => {
    mockConfirm.mockResolvedValue(true);
    const pending = deferred<void>();
    vi.mocked(userAdminService.forceLogout).mockReturnValueOnce(pending.promise);
    await selectFirstRow();
    const control = await screen.findByRole('button', { name: '강제 로그아웃' });
    act(() => { control.click(); control.click(); });
    await waitFor(() => expect(userAdminService.forceLogout).toHaveBeenCalledTimes(1));
    expect(control).toBeDisabled();
    expect(control).toHaveAttribute('aria-busy', 'true');
    await act(async () => { pending.reject(new Error('조치 실패')); });
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('조치 실패', 'error'));
    expect(control).toBeEnabled();
  });

  it('[DIP B4 P7] 잠긴 계정에만 잠김 표시와 잠금 해제를 보이고, 해제는 한 번만 보낸 뒤 상세와 목록을 다시 읽는다', async () => {
    vi.mocked(userAdminService.getUser).mockResolvedValue({ ...detailRecord, lckYn: 'Y' } as any);
    let resolveUnlock!: () => void;
    vi.mocked(userAdminService.unlockUser).mockReturnValueOnce(new Promise<void>((resolve) => { resolveUnlock = resolve; }));
    await selectFirstRow();

    expect(await screen.findByText('로그인 잠김')).toBeInTheDocument();
    const unlock = screen.getByRole('button', { name: '잠금 해제' });
    act(() => { unlock.click(); unlock.click(); });

    await waitFor(() => expect(userAdminService.unlockUser).toHaveBeenCalledTimes(1));
    expect(userAdminService.unlockUser).toHaveBeenCalledWith('user1');
    const detailReads = vi.mocked(userAdminService.getUser).mock.calls.length;
    const listReads = vi.mocked(userAdminService.getUserList).mock.calls.length;
    await act(async () => { resolveUnlock(); });
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('계정 잠금을 해제했습니다.', 'success'));
    await waitFor(() => expect(vi.mocked(userAdminService.getUser).mock.calls.length).toBeGreaterThan(detailReads));
    // 목록에도 잠금 열이 있다.
    await waitFor(() => expect(vi.mocked(userAdminService.getUserList).mock.calls.length).toBeGreaterThan(listReads));
  });

  it('[V2_153] 강제 로그아웃 은 확인 뒤 한 번만 보내고 처리 중 잠기며(aria-busy) 성공을 알린다', async () => {
    mockConfirm.mockResolvedValue(true);
    let resolveLogout!: () => void;
    vi.mocked(userAdminService.forceLogout).mockReturnValueOnce(new Promise<void>((resolve) => { resolveLogout = resolve; }));
    await selectFirstRow();

    const control = await screen.findByRole('button', { name: '강제 로그아웃' });
    act(() => { control.click(); control.click(); });

    await waitFor(() => expect(userAdminService.forceLogout).toHaveBeenCalledTimes(1));
    expect(userAdminService.forceLogout).toHaveBeenCalledWith('user1');
    expect(mockConfirm).toHaveBeenCalledTimes(1);
    expect(mockConfirm).toHaveBeenCalledWith(expect.objectContaining({
      title: '강제 로그아웃', message: expect.stringContaining('모든 로그인 세션을 지금 끊습니다'),
    }));
    expect(control).toBeDisabled();
    expect(control).toHaveAttribute('aria-busy', 'true');
    await act(async () => { resolveLogout(); });
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith("'홍길동' 사용자의 세션을 끊었습니다.", 'success'));
  });

  it('[V2_153] 강제 로그아웃 은 확인을 취소하면 보내지 않고, 실패하면 서버 문구로 알린다', async () => {
    mockConfirm.mockResolvedValueOnce(false);
    await selectFirstRow();
    const control = await screen.findByRole('button', { name: '강제 로그아웃' });
    fireEvent.click(control);
    await waitFor(() => expect(mockConfirm).toHaveBeenCalledTimes(1));
    expect(userAdminService.forceLogout).not.toHaveBeenCalled();
    await waitFor(() => expect(control).toBeEnabled());

    mockConfirm.mockResolvedValueOnce(true);
    vi.mocked(userAdminService.forceLogout).mockRejectedValueOnce(new Error('보호 계정은 바꿀 수 없습니다.'));
    fireEvent.click(control);
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('보호 계정은 바꿀 수 없습니다.', 'error'));
    expect(control).toBeEnabled();
  });

  it('[V2_153] 계정 상태 권한이 없으면 강제 로그아웃을 보이지 않는다', async () => {
    auth.permissions = FULL_PERMISSIONS.filter(code => code !== 'USER_STATUS');
    await selectFirstRow();
    await screen.findByRole('button', { name: '비밀번호 초기화' });
    expect(screen.queryByRole('button', { name: '강제 로그아웃' })).not.toBeInTheDocument();
  });

  it('상세에서 이 사람을 대상으로 권한 배정·이력·로그인 이력을 연다 — 대상은 URL 이 아니라 탭 세션으로 넘긴다 (2026-10-01)', async () => {
    auth.permissions = [...FULL_PERMISSIONS, 'AUTHRT_AUDIT', 'LOG_READ'];
    window.sessionStorage.clear();
    await selectFirstRow();

    await userEvent.click(await screen.findByRole('button', { name: '이 사용자 권한 배정' }));
    const handed = JSON.parse(window.sessionStorage.getItem('egov.target-handoff.v1:authority-user') ?? 'null');
    expect(handed).toMatchObject({ id: listRow.esntlId, loginId: listRow.userId });
    expect(screen.getByRole('button', { name: '권한 변경 이력' })).toBeInTheDocument();
    window.sessionStorage.clear();
  });

  it('권한 감사 권한이 없으면 권한 변경 이력으로 가는 버튼을 두지 않는다', async () => {
    await selectFirstRow();
    await screen.findByRole('button', { name: '이 사용자 권한 배정' });
    expect(screen.queryByRole('button', { name: '권한 변경 이력' })).not.toBeInTheDocument();
  });

  it('[DIP B4 P7] 잠기지 않은 계정에는 잠금 해제를 보이지 않는다', async () => {
    await selectFirstRow();
    await screen.findByRole('button', { name: '비밀번호 초기화' });
    expect(screen.queryByRole('button', { name: '잠금 해제' })).not.toBeInTheDocument();
    expect(screen.queryByText('로그인 잠김')).not.toBeInTheDocument();
  });

  /*
   * [2026-10-01] 쓰기 버튼은 그 동작의 기능 권한으로 보인다.
   * 이 화면은 USER_READ 만으로 들어올 수 있어, 종전에는 조회만 맡은 담당자에게도 등록·수정·초기화·삭제·일괄 작업이
   * 모두 보였고 폼을 다 채운 뒤에야 403 을 만났다.
   */
  it('쓰기 권한이 없는 조회 담당자에게는 사용자 등록·수정·초기화·삭제·일괄 작업을 보이지 않는다', async () => {
    auth.permissions = READ_ONLY_PERMISSIONS;
    vi.mocked(userAdminService.getUser).mockResolvedValue({ ...detailRecord, lckYn: 'Y' } as any);
    await selectFirstRow();

    // 상세는 그대로 읽힌다 — 가리는 것은 쓰기 동작뿐이다.
    expect(await screen.findByText('로그인 잠김')).toBeInTheDocument();
    for (const name of ['사용자 등록', '정보 수정', '비밀번호 초기화', '잠금 해제', '사용자 삭제']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    for (const label of ['bulk-상태 변경', 'bulk-부서 이동', 'bulk-일괄 삭제']) {
      expect(screen.queryByText(label)).not.toBeInTheDocument();
    }
  });

  it('권한은 동작마다 따로 본다 — 비밀번호 초기화 권한만 있으면 그 버튼만 보인다', async () => {
    auth.permissions = [...READ_ONLY_PERMISSIONS, 'USER_PASSWORD'];
    await selectFirstRow();

    expect(await screen.findByRole('button', { name: '비밀번호 초기화' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '정보 수정' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '사용자 삭제' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '사용자 등록' })).not.toBeInTheDocument();
  });

  it('부서 쓰기 권한이 없으면 부서 등록·수정·삭제·계층 저장과 끌기 핸들을 보이지 않는다', async () => {
    auth.permissions = READ_ONLY_PERMISSIONS;
    renderHub('DEPTS');

    fireEvent.click(await screen.findByRole('button', { name: /기획부/ }));
    expect(screen.queryByRole('button', { name: '부서 등록' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '정보 수정' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '부서 삭제' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /조직 계층 저장/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /순서 이동 핸들/ })).not.toBeInTheDocument();
    // 상세는 lg 미만에서 아래로 쌓인다 — 위치어 없이 말한다(문자열 getByText 는 전체 일치).
    expect(screen.getByText('부서를 선택하면 상세가 열립니다.')).toBeInTheDocument();
  });

  it('부서 조직 구조의 설명은 자르지 않아 끝의 키보드 대안 안내까지 보인다', async () => {
    renderHub('DEPTS');

    const description = await screen.findByText(/키보드로는 부서를 고른 뒤 상세의 부서 자리 바꾸기를 씁니다\.$/);
    expect(description).not.toHaveClass('truncate');
    expect(description).toHaveClass('break-keep');
  });

  // [2026-11-07 화면 용어 원장 검토] 빈 부서 목록이 권한과 관계없이 '오른쪽 위 부서 등록으로 첫 부서를 만듭니다' 라고
  //   안내했다 — 그 단추는 DEPT_CREATE 가 있을 때만 그린다(first-use-empty 의 mustNotImply).
  it('부서가 없을 때 첫 부서 등록 안내는 부서 등록 권한이 있을 때만 한다', async () => {
    vi.mocked(deptAdminService.getDeptTree).mockResolvedValue([]);
    auth.permissions = READ_ONLY_PERMISSIONS;
    const view = renderHub('DEPTS');

    expect(await screen.findByText('등록된 부서가 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText(/첫 부서를 만듭니다/)).not.toBeInTheDocument();
    view.unmount();

    auth.permissions = FULL_PERMISSIONS;
    renderHub('DEPTS');
    // 문자열 getByText 는 전체 일치다 — '오른쪽 위' 같은 위치어가 되살아나면 찾지 못한다(단추는 좁은 폭에서 제목 아래로 내려간다).
    expect(await screen.findByText('등록된 부서가 없습니다. 부서 등록 단추로 첫 부서를 만듭니다.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '부서 등록' })).toBeInTheDocument();
  });

  describe('상세 패널 구역 분리 · 닫기 · 스택 포커스 계약', () => {
    it('권한에 따라 보안·권한이력·위험 구역을 생략하고, 잠금 안내에는 alert 역할을 두지 않는다', async () => {
      vi.mocked(userAdminService.getUser).mockResolvedValue({ ...detailRecord, lckYn: 'Y' } as any);
      auth.permissions = ['USER_READ'];
      const view = renderHub();
      fireEvent.click(await screen.findByText('row-user1'));

      expect(await screen.findAllByText('로그인 잠김')).toHaveLength(1);
      expect(screen.queryByText('계정의 로그인이 잠겨 있습니다.')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '잠금 해제' })).not.toBeInTheDocument();
      expect(screen.queryByRole('heading', { level: 3, name: '보안 · 세션' })).not.toBeInTheDocument();
      expect(screen.queryByRole('heading', { level: 3, name: '권한 · 이력' })).not.toBeInTheDocument();
      expect(screen.queryByRole('heading', { level: 3, name: '되돌릴 수 없는 작업' })).not.toBeInTheDocument();
      view.unmount();

      auth.permissions = ['USER_READ', 'USER_PASSWORD'];
      const view2 = renderHub();
      fireEvent.click(await screen.findByText('row-user1'));
      expect(await screen.findByRole('heading', { level: 3, name: '보안 · 세션' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '비밀번호 초기화' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '강제 로그아웃' })).not.toBeInTheDocument();
      expect(screen.queryByRole('heading', { level: 3, name: '되돌릴 수 없는 작업' })).not.toBeInTheDocument();
      view2.unmount();

      auth.permissions = FULL_PERMISSIONS;
      renderHub();
      fireEvent.click(await screen.findByText('row-user1'));
      expect(await screen.findByText('계정의 로그인이 잠겨 있습니다.')).toBeInTheDocument();
      expect(screen.getAllByText('로그인 잠김')).toHaveLength(1);
      expect(screen.getAllByRole('button', { name: '잠금 해제' })).toHaveLength(1);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.getByRole('heading', { level: 3, name: '되돌릴 수 없는 작업' })).toBeInTheDocument();
    });

    it('권한·이력 이동 버튼은 정확한 접근 이름을 유지하고 설명은 aria-describedby 로 연결한다', async () => {
      auth.permissions = [...FULL_PERMISSIONS, 'AUTHRT_AUDIT', 'LOGIN_LOG_READ'];
      await selectFirstRow();

      const assignBtn = await screen.findByRole('button', { name: '이 사용자 권한 배정' });
      const historyBtn = screen.getByRole('button', { name: '권한 변경 이력' });
      const loginLogBtn = screen.getByRole('button', { name: '로그인 이력' });
      expect(assignBtn).toHaveAccessibleDescription('소속 권한 그룹을 확인하고 배정합니다.');
      expect(historyBtn).toHaveAccessibleDescription('권한 변경 내역을 확인합니다.');
      expect(loginLogBtn).toHaveAccessibleDescription('접속 시각과 실패 기록을 확인합니다.');
    });

    it('상세 닫기 버튼은 닫기 버튼에서 원래 행 버튼으로 포커스를 되돌리고, 쓰기 중에는 비활성화된다', async () => {
      renderHub();
      const rowBtn = await screen.findByText('row-user1');
      rowBtn.focus();
      fireEvent.click(rowBtn);

      const closeBtn = await screen.findByRole('button', { name: '상세 닫기' });
      expect(screen.getByRole('heading', { level: 2, name: '홍길동' })).toBeInTheDocument();

      // 닫기 버튼으로 초점이 이동한 상태에서 닫아야 복귀 동작을 실제로 검증할 수 있다.
      closeBtn.focus();
      expect(closeBtn).toHaveFocus();
      fireEvent.click(closeBtn);
      await waitFor(() => expect(screen.queryByRole('heading', { level: 2, name: '홍길동' })).not.toBeInTheDocument());
      await waitFor(() => expect(rowBtn).toHaveFocus());

      const pending = deferred<void>();
      mockConfirm.mockResolvedValue(true);
      vi.mocked(userAdminService.deleteUser).mockReturnValueOnce(pending.promise as any);
      fireEvent.click(rowBtn);
      const deleteBtn = await screen.findByRole('button', { name: '사용자 삭제' });
      fireEvent.click(deleteBtn);
      await waitFor(() => expect(userAdminService.deleteUser).toHaveBeenCalledTimes(1));
      expect(screen.getByRole('button', { name: '상세 닫기' })).toBeDisabled();

      await act(async () => pending.reject(new Error('삭제 취소')));
      await waitFor(() => expect(screen.getByRole('button', { name: '상세 닫기' })).toBeEnabled());
    });

    it('Escape 는 초점이 상세 안이나 그 상세를 연 행 단추에 있을 때 상세를 닫고, 쓰기 중에는 닫지 않는다', async () => {
      renderHub();
      const rowBtn = await screen.findByText('row-user1');

      // 상세 안에서 누른 Escape — 닫고 원래 행 단추로 초점을 되돌린다.
      rowBtn.focus();
      fireEvent.click(rowBtn);
      const closeBtn = await screen.findByRole('button', { name: '상세 닫기' });
      closeBtn.focus();
      fireEvent.keyDown(closeBtn, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('heading', { level: 2, name: '홍길동' })).not.toBeInTheDocument());
      await waitFor(() => expect(rowBtn).toHaveFocus());

      // 넓은 화면에서는 초점이 상세를 연 행 단추에 남는다 — 거기서 누른 Escape 도 닫는다.
      fireEvent.click(rowBtn);
      await screen.findByRole('heading', { level: 2, name: '홍길동' });
      fireEvent.keyDown(rowBtn, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('heading', { level: 2, name: '홍길동' })).not.toBeInTheDocument());

      // 쓰기 중에는 닫기 단추와 같은 잠금으로 Escape 도 막는다.
      const pending = deferred<void>();
      mockConfirm.mockResolvedValue(true);
      vi.mocked(userAdminService.deleteUser).mockReturnValueOnce(pending.promise as any);
      fireEvent.click(rowBtn);
      fireEvent.click(await screen.findByRole('button', { name: '사용자 삭제' }));
      await waitFor(() => expect(userAdminService.deleteUser).toHaveBeenCalledTimes(1));
      fireEvent.keyDown(screen.getByRole('button', { name: '상세 닫기' }), { key: 'Escape' });
      expect(screen.getByRole('heading', { level: 2, name: '홍길동' })).toBeInTheDocument();
      await act(async () => pending.reject(new Error('삭제 취소')));
    });

    it('스택 배치에서는 상세 열기 시 상세 제목(h2)으로 포커스를 옮긴다', async () => {
      renderHub();
      const rowBtn = await screen.findByText('row-user1');
      const tableRect = { top: 0, bottom: 300, height: 300, left: 0, right: 600, width: 600, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
      const detailRect = { top: 320, bottom: 720, height: 400, left: 0, right: 600, width: 600, x: 0, y: 320, toJSON: () => ({}) } as DOMRect;
      const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        if (this.querySelector(':scope > [data-testid="standard-data-table"]')) return tableRect;
        if (this.querySelector(':scope > section h2')) return detailRect;
        return tableRect;
      });

      try {
        fireEvent.click(rowBtn);
        const heading = await screen.findByRole('heading', { level: 2, name: '홍길동' });
        await waitFor(() => expect(heading).toHaveFocus());
      } finally {
        rectSpy.mockRestore();
      }
    });

    it('스택 진입 직전 목록이 다시 조회돼 effect 가 재실행돼도 상세 제목(h2) 포커스 이동을 잃지 않는다', async () => {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      renderHub('USERS', queryClient);
      const rowBtn = await screen.findByText('row-user1');
      const tableRect = { top: 0, bottom: 300, height: 300, left: 0, right: 600, width: 600, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
      const detailRect = { top: 320, bottom: 720, height: 400, left: 0, right: 600, width: 600, x: 0, y: 320, toJSON: () => ({}) } as DOMRect;
      const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        if (this.querySelector(':scope > [data-testid="standard-data-table"]')) return tableRect;
        if (this.querySelector(':scope > section h2')) return detailRect;
        return tableRect;
      });

      try {
        fireEvent.click(rowBtn);
        // 첫 rAF 가 돌기 전에 목록 재조회가 겹쳐 effect cleanup 이 일어나도, 다음 effect 에서 포커스가 이동해야 한다.
        vi.mocked(userAdminService.getUserList).mockResolvedValueOnce({ ...listPage, list: [{ ...listRow }] } as any);
        await act(async () => { await queryClient.invalidateQueries({ queryKey: userOrgKeys.users.all }); });
        const heading = await screen.findByRole('heading', { level: 2, name: '홍길동' });
        await waitFor(() => expect(heading).toHaveFocus());
      } finally {
        rectSpy.mockRestore();
      }
    });

    it('부서 탭에는 상세 닫기 버튼을 두지 않는다', async () => {
      renderHub('DEPTS');
      fireEvent.click((await screen.findByText('기획부')).closest('button')!);
      expect(await screen.findByRole('heading', { level: 2, name: '기획부' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '상세 닫기' })).not.toBeInTheDocument();
    });
  });
});
