import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserInfo } from '@/services/foundation/auth/authService';
import type { MenuInfo } from '@/types/foundation/menu';
import { Header } from '../header';

/**
 * 👤 헤더 계정 메뉴의 내 정보 수정 경계 계약.
 *
 * [2026-09-08] 서버(`PUT /api/v1/users/me`)와 `userService.updateMe` 는 갖춰져 있었는데
 * 호출부가 0 이었다(operation-consumer-census 축 2 실측).
 *
 * 이 파일이 고정하는 것은 **합성 경계**다 — 검증·오류·입력 보존은 자식 폼(`ProfileEditForm`)이
 * 소유하고 헤더는 현재 값을 읽어 넘기고 저장을 부른다. 그래서 여기서는 자식이 저장을 부를 때의
 * 정확한 호출 횟수·인자·진행 중 잠금·실패 처리를 본다(폼 검증 census 의 composed 증거 요건).
 */
const testState = vi.hoisted(() => ({
  user: null as UserInfo | null,
  logout: vi.fn(async () => undefined),
  checkAuth: vi.fn(async () => undefined),
  getMe: vi.fn(),
  updateMe: vi.fn(),
  changePassword: vi.fn(),
  toast: vi.fn(),
  confirm: vi.fn(async () => true),
}));

// 미저장 확인이 언제 묻는지 센다 — 전역 대역은 렌더마다 새 함수라 호출을 관찰할 수 없다.
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => testState.confirm }));

vi.mock('next-themes', () => ({
  useTheme: () => ({ setTheme: vi.fn(), resolvedTheme: 'light' }),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: testState.user, logout: testState.logout, checkAuth: testState.checkAuth }),
}));

vi.mock('@/contexts/LayoutContext', () => ({
  useLayout: () => ({
    isSidebarOpen: false,
    toggleSidebar: vi.fn(),
    activeMenuNo: 1000000,
    setActiveMenuNo: vi.fn(),
  }),
}));

vi.mock('@/lib/hooks/use-notifications', () => ({
  useNotifications: () => ({
    notifications: [],
    unreadCount: 0,
    error: null,
    markAsRead: vi.fn(),
    markAllAsRead: vi.fn(),
    refresh: vi.fn(),
  }),
}));

vi.mock('../../ui/app-notification-drawer', () => ({
  AppNotificationDrawer: () => null,
}));

vi.mock('../HeaderSearchParamSync', () => ({
  HeaderSearchParamSync: () => null,
}));

vi.mock('@/app/components/ui/toast', () => ({
  useToast: () => ({ toast: testState.toast }),
}));

vi.mock('@/services/business/user/userService', () => ({
  userService: {
    getMe: (...args: unknown[]) => testState.getMe(...args),
    updateMe: (...args: unknown[]) => testState.updateMe(...args),
    changePassword: (...args: unknown[]) => testState.changePassword(...args),
  },
}));

const headMenus: MenuInfo[] = [
  {
    menuNo: 1000000,
    menuNm: '업무 공간',
    upperMenuId: 0,
    upMenuSn: 0,
    menuOrdr: 1,
    modernRoute: '/admin/work-hub',
  },
];

const CURRENT_USER: UserInfo = { id: 'staff-1', name: '홍길동', role: 'USER', userSe: 'USR', groups: ['USER'], permissions: [], authorizationVersion: 'v1' };

vi.mock('@/components/account/MyAttachments', () => ({ MyAttachments: () => <p>첨부 사용량 목록</p> }));

function renderHeader(currentUser: UserInfo = CURRENT_USER) {
  testState.user = currentUser;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <Header initialMenus={headMenus} />
    </QueryClientProvider>,
  );
}

async function openProfileDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: /사용자 계정 메뉴$/ }));
  await user.click(screen.getByRole('button', { name: '내 정보 수정' }));
  return screen.findByRole('button', { name: '저장' });
}

describe('Header 내 정보 수정 경계', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    testState.confirm.mockResolvedValue(true);
    testState.getMe.mockResolvedValue({
      userId: 'staff-1',
      userNm: '홍길동',
      emplNo: 'E-1001',
      mblTelno: '01012345678',
      version: 6,
    });
    testState.updateMe.mockResolvedValue(undefined);
  });

  it('파일 조회 권한이 있을 때만 계정 메뉴에서 내 첨부 사용량을 연다', async () => {
    const user = userEvent.setup();
    const denied = renderHeader();
    await user.click(await screen.findByRole('button', { name: /사용자 계정 메뉴$/ }));
    expect(screen.queryByRole('button', { name: '내 첨부 사용량' })).toBeNull();
    denied.unmount();
    renderHeader({ ...CURRENT_USER, permissions: ['FILE_READ'] });
    await user.click(await screen.findByRole('button', { name: /사용자 계정 메뉴$/ }));
    await user.click(screen.getByRole('button', { name: '내 첨부 사용량' }));
    expect(await screen.findByText('첨부 사용량 목록')).toBeVisible();
  });

  it('현재 값을 먼저 읽어 폼을 채운다 — 빈 폼을 지움 의도로 저장하게 두지 않는다', async () => {
    const user = userEvent.setup();
    renderHeader();
    await openProfileDialog(user);

    expect(testState.getMe).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText(/^이름/)).toHaveValue('홍길동');
    expect(screen.getByLabelText(/^사번/)).toHaveValue('E-1001');
  });

  // 머리글과 홈 인사말의 이름은 로그인 사용자 정보에서 온다 — 저장만 하고 다시 확인하지 않으면 바꾼 이름이 다음 확인까지 옛 이름으로 남는다.
  it('저장에 성공하면 로그인 사용자 정보를 다시 확인한다', async () => {
    const user = userEvent.setup();
    renderHeader();
    const saveButton = await openProfileDialog(user);

    const name = screen.getByLabelText(/^이름/);
    await user.clear(name);
    await user.type(name, '홍길순');
    expect(testState.checkAuth).not.toHaveBeenCalled();
    await user.click(saveButton);

    await waitFor(() => expect(testState.toast).toHaveBeenCalledWith(expect.any(String), 'success'));
    expect(testState.updateMe).toHaveBeenCalledWith(expect.objectContaining({ userNm: '홍길순', version: 6 }));
    expect(testState.checkAuth).toHaveBeenCalledTimes(1);
    // 일상 확인이다(인수 없음). 권한 변경 뒤의 강제 확인은 응답을 못 받으면 사용자를 비워 로그아웃처럼 보인다.
    expect(testState.checkAuth).toHaveBeenCalledWith();
  });

  it('저장 중에는 잠기고 실패해도 입력이 남으며 저장은 한 번만 나간다', async () => {
    const user = userEvent.setup();
    let reject: (error: unknown) => void = () => undefined;
    testState.updateMe.mockReturnValue(new Promise((_, next) => { reject = next; }));

    renderHeader();
    const saveButton = await openProfileDialog(user);

    const phone = screen.getByLabelText(/^휴대전화/);
    await user.clear(phone);
    await user.type(phone, '01099998888');
    await user.click(saveButton);

    await waitFor(() => expect(testState.updateMe).toHaveBeenCalledTimes(1));
    // 바꾼 필드만 나간다 — 서버가 null 을 '보내지 않음'(유지)으로 보기 때문이다.
    // [V2_156] 내 정보 조회가 준 편집 버전을 그대로 싣는다.
    expect(testState.updateMe).toHaveBeenCalledWith({ userNm: '홍길동', mblTelno: '01099998888', version: 6 });

    const pendingButton = screen.getByRole('button', { name: '저장 중…' });
    expect(pendingButton).toBeDisabled();
    expect(pendingButton).toHaveAttribute('aria-busy', 'true');
    await user.click(pendingButton);
    expect(testState.updateMe).toHaveBeenCalledTimes(1);

    reject(new Error('서버 오류'));
    await waitFor(() => expect(testState.toast).toHaveBeenCalledWith(expect.stringContaining('서버 오류'), 'error'));
    expect(testState.checkAuth).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/^휴대전화/)).toHaveValue('01099998888');
  });

  it('저장 중에는 Esc·닫기 단추로 창을 닫을 수 없고, 실패해 잠금이 풀리면 다시 닫을 수 있다', async () => {
    const user = userEvent.setup();
    let reject: (error: unknown) => void = () => undefined;
    testState.updateMe.mockReturnValue(new Promise((_, next) => { reject = next; }));

    renderHeader();
    const saveButton = await openProfileDialog(user);
    const phone = screen.getByLabelText(/^휴대전화/);
    await user.clear(phone);
    await user.type(phone, '01099998888');
    await user.click(saveButton);
    await waitFor(() => expect(testState.updateMe).toHaveBeenCalledTimes(1));

    const dialog = screen.getByRole('dialog', { name: '내 정보 수정' });
    expect(within(dialog).getByRole('button', { name: '닫기' })).toBeDisabled();
    // 초점이 잠긴 저장 단추에 남으면 시험 환경에서는 Esc 가 창에 닿지 않는다 — 실제 창이 열 때 초점을 두는 제목에서 누른다.
    act(() => within(dialog).getByRole('heading', { name: '내 정보 수정' }).focus());
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog', { name: '내 정보 수정' })).toBe(dialog);
    // 저장 중 Esc 는 닫기 요청 자체가 막힌다 — 미저장 확인도 묻지 않는다.
    expect(testState.confirm).not.toHaveBeenCalled();

    reject(new Error('서버 오류'));
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '닫기' })).toBeEnabled());

    // 실패 뒤 고친 입력이 남은 폼을 닫으면 한 번 묻고, 거절하면 창과 입력이 그대로다.
    testState.confirm.mockResolvedValueOnce(false);
    await user.click(within(dialog).getByRole('button', { name: '닫기' }));
    await waitFor(() => expect(testState.confirm).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('dialog', { name: '내 정보 수정' })).toBe(dialog);
    expect(screen.getByLabelText(/^휴대전화/)).toHaveValue('01099998888');

    // 승인하면 닫힌다.
    await user.click(within(dialog).getByRole('button', { name: '닫기' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '내 정보 수정' })).toBeNull());
    expect(testState.confirm).toHaveBeenCalledTimes(2);
  });

  it('현재 값을 읽지 못하면 다이얼로그를 열지 않고 이유를 말한다', async () => {
    const user = userEvent.setup();
    testState.getMe.mockRejectedValue(new Error('조회 실패'));

    renderHeader();
    await user.click(await screen.findByRole('button', { name: /사용자 계정 메뉴$/ }));
    await user.click(screen.getByRole('button', { name: '내 정보 수정' }));

    await waitFor(() => expect(testState.toast).toHaveBeenCalledWith(expect.stringContaining('조회 실패'), 'error'));
    expect(screen.queryByRole('button', { name: '저장' })).toBeNull();
    expect(testState.updateMe).not.toHaveBeenCalled();
  });
});

/**
 * [2026-09-14] 서버가 비밀번호 변경과 함께 refresh token 을 폐기한다. 헤더가 세션을 그대로 두면
 * access token 만료 시점에 사용자는 이유 없이 로그아웃되므로, 성공 즉시 알리고 로그아웃한다.
 * 실패하면 세션을 끊지 않는다 — 현재 비밀번호를 틀린 입력이 로그아웃으로 이어지면 안 된다.
 */
describe('Header 비밀번호 변경 뒤 세션 처리', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    testState.confirm.mockResolvedValue(true);
  });

  async function submitPasswordChange(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByRole('button', { name: /사용자 계정 메뉴$/ }));
    await user.click(screen.getByRole('button', { name: '비밀번호 변경' }));
    await user.type(await screen.findByLabelText('현재 비밀번호'), 'Oldpass1!');
    await user.type(screen.getByLabelText('새 비밀번호'), 'Newpass1!');
    await user.type(screen.getByLabelText('새 비밀번호 확인'), 'Newpass1!');
    const form = screen.getByRole('form', { name: '비밀번호 변경 폼' });
    await user.click(within(form).getByRole('button', { name: '비밀번호 변경' }));
  }

  it('성공하면 다시 로그인하라고 알리고 로그아웃한다', async () => {
    const user = userEvent.setup();
    testState.changePassword.mockResolvedValue(undefined);

    renderHeader();
    await submitPasswordChange(user);

    await waitFor(() => expect(testState.logout).toHaveBeenCalledTimes(1));
    expect(testState.changePassword).toHaveBeenCalledWith('Oldpass1!', 'Newpass1!');
    expect(testState.toast).toHaveBeenCalledWith(expect.stringContaining('다시 로그인'), 'success');
  });

  it('실패하면 로그아웃하지 않는다', async () => {
    const user = userEvent.setup();
    testState.changePassword.mockRejectedValue(new Error('현재 비밀번호가 일치하지 않습니다.'));

    renderHeader();
    await submitPasswordChange(user);

    await waitFor(() => expect(testState.toast).toHaveBeenCalledWith(expect.stringContaining('일치하지 않습니다'), 'error'));
    expect(testState.logout).not.toHaveBeenCalled();
  });

  it('변경 요청 중에는 Esc·닫기 단추로 창을 닫을 수 없고, 실패해 잠금이 풀리면 닫기 단추가 돌아온다', async () => {
    const user = userEvent.setup();
    let reject: (error: unknown) => void = () => undefined;
    testState.changePassword.mockReturnValue(new Promise((_, next) => { reject = next; }));

    renderHeader();
    await submitPasswordChange(user);
    await waitFor(() => expect(testState.changePassword).toHaveBeenCalledTimes(1));

    const dialog = screen.getByRole('dialog', { name: '비밀번호 변경' });
    expect(within(dialog).getByRole('button', { name: '닫기' })).toBeDisabled();
    act(() => within(dialog).getByRole('heading', { name: '비밀번호 변경' }).focus());
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog', { name: '비밀번호 변경' })).toBe(dialog);
    // 변경 요청 중 Esc 는 닫기 요청 자체가 막힌다 — 미저장 확인도 묻지 않는다.
    expect(testState.confirm).not.toHaveBeenCalled();

    reject(new Error('현재 비밀번호가 일치하지 않습니다.'));
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '닫기' })).toBeEnabled());
    expect(testState.logout).not.toHaveBeenCalled();

    // 실패 뒤 입력이 남은 폼을 닫으면 한 번 묻고, 거절하면 창이 남는다.
    testState.confirm.mockResolvedValueOnce(false);
    await user.click(within(dialog).getByRole('button', { name: '닫기' }));
    await waitFor(() => expect(testState.confirm).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('dialog', { name: '비밀번호 변경' })).toBe(dialog);
    // 남은 창은 쓰던 입력을 그대로 갖는다 — 거절한 폐기가 값을 비우지 않는다.
    expect(within(dialog).getByLabelText('현재 비밀번호')).toHaveValue('Oldpass1!');
    expect(within(dialog).getByLabelText('새 비밀번호')).toHaveValue('Newpass1!');
    expect(within(dialog).getByLabelText('새 비밀번호 확인')).toHaveValue('Newpass1!');
  });
});
