import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserInfo } from '@/services/foundation/auth/authService';
import { StandardErrorBoundary } from '@/app/components/ui/standard-error-boundary';
import { HeaderNotifications } from '../header-notifications';

const testState = vi.hoisted(() => ({
  user: null as UserInfo | null,
  failDrawer: false,
  throwInDrawerRender: false,
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: testState.user }),
}));

vi.mock('@/lib/hooks/use-notifications', () => ({
  useNotifications: () => ({
    notifications: [],
    unreadCount: 0,
    error: null,
    isLoading: false,
    markAsRead: vi.fn(),
    markAllAsRead: vi.fn(),
    removeNotification: vi.fn(),
    refresh: vi.fn(),
  }),
}));

vi.mock('../../ui/app-notification-drawer', () => ({
  get AppNotificationDrawer() {
    if (testState.failDrawer) {
      throw new Error('ChunkLoadError: notification drawer');
    }
    return function MockNotificationDrawer({ isOpen }: { isOpen: boolean }) {
      if (testState.throwInDrawerRender) {
        throw new Error('Render crash in notification drawer');
      }
      return isOpen ? <div role="dialog" aria-label="알림 목록">알림 목록</div> : null;
    };
  },
}));

function renderNotificationsShell() {
  testState.user = {
    id: 'staff-1',
    name: '홍길동',
    role: 'USER',
    userSe: 'USR',
    groups: ['USER'],
    permissions: ['NOTI_READ'],
    authorizationVersion: 'v1',
  };

  return render(
    <StandardErrorBoundary>
      <HeaderNotifications />
      <main>
        <label>
          본문 초안
          <input id="draft-input" defaultValue="작성 중" aria-label="본문 초안" />
        </label>
      </main>
    </StandardErrorBoundary>,
  );
}

describe('알림 드로어 지연 청크 실패 격리와 복구', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    testState.failDrawer = false;
    testState.throwInDrawerRender = false;
  });

  it('드로어 청크가 실패해도 본문 입력을 유지하고 다시 시도로 복구한다', async () => {
    const user = userEvent.setup();
    testState.failDrawer = true;

    renderNotificationsShell();
    const draftInput = screen.getByLabelText('본문 초안') as HTMLInputElement;
    await user.type(draftInput, ' 계속');

    await user.click(screen.getByRole('button', { name: '알림' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('알림 창을 불러오지 못했습니다.');
    expect(screen.getByRole('button', { name: '다시 시도' })).toHaveFocus();
    expect(draftInput).toHaveValue('작성 중 계속');

    testState.failDrawer = false;
    await user.click(screen.getByRole('button', { name: '다시 시도' }));

    expect(await screen.findByRole('dialog', { name: '알림 목록' })).toBeInTheDocument();
    expect(draftInput).toHaveValue('작성 중 계속');
  });

  it('드로어 렌더 오류가 반복돼도 닫기를 누르면 경고가 사라지고 벨 단추로 포커스가 돌아온다', async () => {
    const user = userEvent.setup();
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      testState.throwInDrawerRender = true;
      renderNotificationsShell();

      const bellButton = screen.getByRole('button', { name: '알림' });
      await user.click(bellButton);

      expect(await screen.findByRole('alert')).toHaveTextContent('알림 창을 불러오지 못했습니다.');
      await user.click(screen.getByRole('button', { name: '닫기' }));

      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(bellButton).toHaveFocus();

      testState.throwInDrawerRender = false;
      await user.click(bellButton);
      expect(await screen.findByRole('dialog', { name: '알림 목록' })).toBeInTheDocument();
      expect(screen.getByLabelText('본문 초안')).toHaveValue('작성 중');
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });
});
