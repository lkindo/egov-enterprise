import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UserSsoLink } from '../UserSsoLink';

const mocks = vi.hoisted(() => ({ linkOfUser: vi.fn(), unlinkUser: vi.fn(), confirm: vi.fn(), toast: vi.fn(), permissions: [] as string[] }));
vi.mock('@/services/foundation/auth/ssoService', () => ({ ssoService: { linkOfUser: mocks.linkOfUser, unlinkUser: mocks.unlinkUser } }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'admin', authorizationVersion: '1', permissions: mocks.permissions } }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));

const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><UserSsoLink userId="user1" userName="사용자1" /></QueryClientProvider>);

describe('사용자 상세의 통합로그인', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.permissions = ['USER_READ', 'USER_UPDATE'];
    mocks.linkOfUser.mockResolvedValue({ linked: true, linkedAt: '2026-12-28T10:20:30', codeRequired: false });
    document.documentElement.setAttribute('data-sso-label', '통합로그인');
  });
  afterEach(() => { document.documentElement.removeAttribute('data-sso-label'); });

  it('쓰지 않는 배포에서는 그리지도 조회하지도 않는다', () => {
    document.documentElement.removeAttribute('data-sso-label');
    expect(show().container).toBeEmptyDOMElement();
    expect(mocks.linkOfUser).not.toHaveBeenCalled();
  });

  it('확인한 뒤에만 끊고, 처리하는 동안 다시 보내지 않으며, 끝나면 상태를 다시 읽는다', async () => {
    let settle: () => void = () => {};
    mocks.unlinkUser.mockReturnValue(new Promise<void>((resolve) => { settle = resolve; }));
    mocks.confirm.mockResolvedValueOnce(false).mockResolvedValue(true);
    show();
    const cut = await screen.findByRole('button', { name: '통합로그인 끊기' });
    fireEvent.click(cut);
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(mocks.unlinkUser).not.toHaveBeenCalled();
    await waitFor(() => expect(cut).toBeEnabled());
    fireEvent.click(cut);
    await waitFor(() => expect(mocks.unlinkUser).toHaveBeenCalledWith('user1'));
    expect(cut).toBeDisabled();
    fireEvent.click(cut);
    mocks.linkOfUser.mockResolvedValue({ linked: false, linkedAt: null, codeRequired: false });
    settle();
    await waitFor(() => expect(screen.queryByRole('button', { name: '통합로그인 끊기' })).not.toBeInTheDocument());
    expect(mocks.unlinkUser).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'success');
  });

  it('끊지 못하면 알리고, 고칠 권한이 없으면 상태만 보인다', async () => {
    mocks.confirm.mockResolvedValue(true);
    mocks.unlinkUser.mockRejectedValue(new Error('x'));
    const { unmount } = show();
    fireEvent.click(await screen.findByRole('button', { name: '통합로그인 끊기' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'error'));
    unmount();
    mocks.permissions = ['USER_READ'];
    show();
    expect(await screen.findByText(/2026-12-28 10:20/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '통합로그인 끊기' })).not.toBeInTheDocument();
  });
});
