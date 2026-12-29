import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { takeSsoFlow } from '@/lib/auth/sso-flow';
import { SsoLinkSettings } from '../SsoLinkSettings';

const mocks = vi.hoisted(() => ({ link: vi.fn(), startLink: vi.fn(), unlink: vi.fn(), logout: vi.fn(), assign: vi.fn(), replace: vi.fn() }));
vi.mock('@/services/foundation/auth/ssoService', () => ({ ssoService: { link: mocks.link, startLink: mocks.startLink, unlink: mocks.unlink } }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ logout: mocks.logout }) }));

const show = (onCloseLockChange = vi.fn()) => {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><SsoLinkSettings onCloseLockChange={onCloseLockChange} /></QueryClientProvider>);
  return onCloseLockChange;
};
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('통합로그인 연결', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    window.sessionStorage.clear();
    vi.stubGlobal('location', { ...window.location, assign: mocks.assign, replace: mocks.replace });
    mocks.link.mockResolvedValue({ linked: false, linkedAt: null, codeRequired: false });
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('비밀번호로 본인을 확인한 뒤 인증 서버로 옮겨 가고, 가는 동안 창을 닫지 못한다', async () => {
    mocks.startLink.mockResolvedValue({ authorizationUrl: 'https://idp.example.test/authorize' });
    const lock = show();
    const submit = await screen.findByRole('button', { name: '통합로그인 잇기' });
    fireEvent.click(submit);
    expect(await screen.findByLabelText(/현재 비밀번호/)).toHaveAttribute('aria-invalid', 'true');
    expect(mocks.startLink).not.toHaveBeenCalled();
    expect(screen.queryByLabelText(/인증 코드|코드/)).not.toBeInTheDocument();
    type(/현재 비밀번호/, 'fixture');
    fireEvent.click(submit);
    fireEvent.submit(submit.closest('form')!);
    await waitFor(() => expect(mocks.assign).toHaveBeenCalledWith('https://idp.example.test/authorize'));
    expect(mocks.startLink).toHaveBeenCalledTimes(1);
    expect(mocks.startLink).toHaveBeenCalledWith({ password: 'fixture' });
    expect(takeSsoFlow()).toEqual({ kind: 'link' });
    expect(lock).toHaveBeenLastCalledWith(true);
    expect(screen.getByLabelText(/현재 비밀번호/)).toHaveValue('');
  });

  it('2단계 인증을 쓰면 인증앱 코드도 받고, 끊으면 다시 로그인하게 한다', async () => {
    mocks.link.mockResolvedValue({ linked: true, linkedAt: '2026-12-28T10:20:30', codeRequired: true });
    mocks.unlink.mockResolvedValue({ completed: true });
    const lock = show();
    expect(await screen.findByText(/2026-12-28 10:20/)).toBeInTheDocument();
    type(/현재 비밀번호/, 'fixture');
    fireEvent.click(screen.getByRole('button', { name: '통합로그인 끊기' }));
    expect(mocks.unlink).not.toHaveBeenCalled();
    type(/코드/, '012345');
    fireEvent.click(screen.getByRole('button', { name: '통합로그인 끊기' }));
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith('/login'));
    expect(mocks.unlink).toHaveBeenCalledWith({ password: 'fixture', code: '012345' });
    expect(mocks.logout).toHaveBeenCalledWith({ localOnly: true });
    // 저장하지 않은 편집이 있어 브라우저의 이탈 확인에서 취소했다.
    expect(screen.queryByRole('button', { name: '통합로그인 끊기' })).not.toBeInTheDocument();
    await waitFor(() => expect(lock).toHaveBeenLastCalledWith(false));
    fireEvent.click(screen.getByRole('button', { name: '로그인 화면으로' }));
    expect(mocks.replace).toHaveBeenCalledTimes(2);
    expect(mocks.unlink).toHaveBeenCalledTimes(1);
  });

  it.each([[401, '본인을 확인하지 못했습니다'], [429, '지금은 처리할 수 없습니다'], [502, '지금은 처리할 수 없습니다'], [undefined, '지금은 처리할 수 없습니다']])('거절(%s)되면 까닭을 알리고 다시 시도할 수 있다', async (status, message) => {
    mocks.startLink.mockRejectedValue(Object.assign(new Error('x'), status ? { response: { status } } : { isAxiosError: true }));
    const lock = show();
    const submit = await screen.findByRole('button', { name: '통합로그인 잇기' });
    type(/현재 비밀번호/, 'fixture');
    fireEvent.click(submit);
    expect(await screen.findByText(new RegExp(message))).toBeInTheDocument();
    expect(submit).toBeEnabled();
    expect(screen.getByLabelText(/현재 비밀번호/)).toHaveValue('');
    await waitFor(() => expect(lock).toHaveBeenLastCalledWith(false));
    expect(takeSsoFlow()).toBeNull();
  });

  it('상태를 불러오지 못하면 다시 불러올 수 있다', async () => {
    mocks.link.mockRejectedValueOnce(new Error('offline'));
    show();
    fireEvent.click(await screen.findByRole('button', { name: '다시 불러오기' }));
    expect(await screen.findByRole('button', { name: '통합로그인 잇기' })).toBeInTheDocument();
  });
});
