import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserInfo } from '@/services/foundation/auth/authService';
import type { MenuInfo } from '@/types/foundation/menu';
import { StandardErrorBoundary } from '@/app/components/ui/standard-error-boundary';
import { Header } from '../header';

const testState = vi.hoisted(() => ({
  user: null as UserInfo | null,
  logout: vi.fn(async () => undefined),
  failPasswordForm: false,
  failModalChunk: false,
  throwInModalRender: false,
}));

vi.mock('next-themes', () => ({
  useTheme: () => ({ setTheme: vi.fn(), resolvedTheme: 'light' }),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: testState.user, logout: testState.logout }),
}));

vi.mock('@/contexts/LayoutContext', () => ({
  useLayout: () => ({
    isSidebarOpen: false,
    toggleSidebar: vi.fn(),
    activeMenuNo: 1000000,
    setActiveMenuNo: vi.fn(),
  }),
}));

vi.mock('../HeaderSearchParamSync', () => ({
  HeaderSearchParamSync: () => null,
}));

vi.mock('@/app/components/ui/standard-modal', () => ({
  get StandardModal() {
    if (testState.failModalChunk) {
      throw new Error('ChunkLoadError: standard modal');
    }
    return function MockStandardModal({
      isOpen,
      title,
      children,
    }: {
      isOpen: boolean;
      title: string;
      children: React.ReactNode;
    }) {
      if (testState.throwInModalRender) {
        throw new Error('Persistent render crash in modal');
      }
      return isOpen ? (
        <div role="dialog" aria-label={title}>
          {children}
        </div>
      ) : null;
    };
  },
}));

vi.mock('@/components/account/ChangePasswordForm', () => ({
  get ChangePasswordForm() {
    if (testState.failPasswordForm) {
      throw new Error('ChunkLoadError: change password form');
    }
    return function MockChangePasswordForm() {
      return (
        <form aria-label="비밀번호 변경 폼">
          <label>
            현재 비밀번호
            <input id="mock-current-password" type="password" aria-label="현재 비밀번호" />
          </label>
        </form>
      );
    };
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

function renderCoreHeaderShell() {
  testState.user = {
    id: 'staff-1',
    name: '홍길동',
    role: 'USER',
    userSe: 'USR',
    groups: ['USER'],
    permissions: [],
    authorizationVersion: 'v1',
  };
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <StandardErrorBoundary>
        <Header initialMenus={headMenus} />
        <main>
          <label>
            본문 초안
            <input id="draft-input" defaultValue="작성 중" aria-label="본문 초안" />
          </label>
        </main>
      </StandardErrorBoundary>
    </QueryClientProvider>,
  );
}

describe('헤더 계정 지연 청크 실패 격리와 키보드 복구', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    testState.failPasswordForm = false;
    testState.failModalChunk = false;
    testState.throwInModalRender = false;
  });

  it('비밀번호 변경 청크가 실패해도 본문 입력을 유지하고 다시 시도로 복구한다', async () => {
    const user = userEvent.setup();
    testState.failPasswordForm = true;

    renderCoreHeaderShell();
    const draftInput = screen.getByLabelText('본문 초안') as HTMLInputElement;
    await user.type(draftInput, ' 계속');

    await user.click(await screen.findByRole('button', { name: /사용자 계정 메뉴$/ }));
    await user.click(screen.getByRole('button', { name: '비밀번호 변경' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('비밀번호 변경 화면을 불러오지 못했습니다.');
    expect(draftInput).toHaveValue('작성 중 계속');

    testState.failPasswordForm = false;
    await user.click(screen.getByRole('button', { name: '다시 시도' }));

    expect(await screen.findByLabelText('현재 비밀번호')).toBeInTheDocument();
    expect(screen.getByLabelText('본문 초안')).toHaveValue('작성 중 계속');
  });

  it('대화상자 청크가 실패하면 계정 메뉴를 닫고 키보드 Tab 으로 닫기까지 이동한 뒤 메뉴 단추로 포커스를 되돌린다', async () => {
    const user = userEvent.setup();
    testState.failModalChunk = true;

    renderCoreHeaderShell();
    const menuTrigger = await screen.findByRole('button', { name: /사용자 계정 메뉴$/ });
    await user.click(menuTrigger);
    await user.click(screen.getByRole('button', { name: '비밀번호 변경' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('대화상자를 불러오지 못했습니다.');
    expect(screen.queryByRole('dialog', { name: '사용자 계정 메뉴' })).not.toBeInTheDocument();

    const retryButton = screen.getByRole('button', { name: '다시 시도' });
    const closeButton = screen.getByRole('button', { name: '닫기' });
    expect(retryButton).toHaveFocus();

    await user.tab();
    expect(closeButton).toHaveFocus();

    await user.click(closeButton);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(menuTrigger).toHaveFocus();
    expect(screen.getByLabelText('본문 초안')).toHaveValue('작성 중');
  });

  it('대화상자 렌더 예외가 반복돼도 닫기를 누르면 경고가 화면에 남지 않는다', async () => {
    const user = userEvent.setup();
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      testState.throwInModalRender = true;
      renderCoreHeaderShell();

      const menuTrigger = await screen.findByRole('button', { name: /사용자 계정 메뉴$/ });
      await user.click(menuTrigger);
      await user.click(screen.getByRole('button', { name: '비밀번호 변경' }));

      expect(await screen.findByRole('alert')).toHaveTextContent('계정 대화상자를 표시하지 못했습니다.');
      await user.click(screen.getByRole('button', { name: '닫기' }));

      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(menuTrigger).toHaveFocus();
      expect(screen.getByLabelText('본문 초안')).toHaveValue('작성 중');
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });
});
