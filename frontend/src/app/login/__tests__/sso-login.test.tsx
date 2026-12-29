import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOGIN_RATE_LIMITED_MESSAGE } from '@/lib/auth/login-error';
import { rememberSsoFlow, takeSsoFlow } from '@/lib/auth/sso-flow';
import LoginPage from '../page';
import SsoCallbackClient from '../SsoCallbackClient';
import { SsoLoginButton } from '../SsoLoginButton';

const mocks = vi.hoisted(() => ({ completeSsoLogin: vi.fn(), logout: vi.fn(), startLogin: vi.fn(), completeLink: vi.fn(), assign: vi.fn(), replace: vi.fn() }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ completeSsoLogin: mocks.completeSsoLogin, logout: mocks.logout }) }));
vi.mock('@/services/foundation/auth/ssoService', () => ({ ssoService: { startLogin: mocks.startLogin, completeLink: mocks.completeLink } }));
vi.mock('@/i18n/server-locale', () => ({ serverTranslator: async () => (key: string) => key }));
vi.mock('@/lib/auth/server-user', () => ({ getServerUser: async () => null }));
vi.mock('@/components/account/MfaChallengePanel', () => ({ MfaChallengePanel: ({ stage, onComplete, onCancel }: { stage: string; onComplete: () => void; onCancel: () => void }) => (
  <><button type="button" onClick={onComplete}>{stage}</button><button type="button" onClick={onCancel}>취소</button></>
) }));

const done = { authenticationStage: 'AUTHENTICATED', groups: [], permissions: [], authorizationVersion: 'v1' };
const returnWith = (query: string) => {
  window.history.replaceState(null, '', `/login${query}`);
  vi.stubGlobal('location', { ...window.location, search: query, pathname: '/login', assign: mocks.assign, replace: mocks.replace });
};

describe('통합로그인', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    window.sessionStorage.clear();
    returnWith('?code=c1&state=s1');
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it('켠 배포에서만 단추를 보이고, 인증 서버의 답이 실린 주소만 돌아온 화면으로 연다', async () => {
    const answer = Promise.resolve({ state: 's1', code: 'c1' });
    expect((await LoginPage({ searchParams: answer })).props).toEqual({ ssoLabel: null });
    vi.stubEnv('SSO_ENABLED', 'true');
    vi.stubEnv('SSO_BUTTON_LABEL', '기관 로그인');
    expect((await LoginPage({ searchParams: Promise.resolve({}) })).props).toEqual({ ssoLabel: '기관 로그인' });
    expect((await LoginPage({ searchParams: Promise.resolve({ code: 'c1' }) })).type).not.toBe(SsoCallbackClient);
    expect((await LoginPage({ searchParams: answer })).type).toBe(SsoCallbackClient);
    expect((await LoginPage({ searchParams: Promise.resolve({ state: 's1', error: 'access_denied' }) })).type).toBe(SsoCallbackClient);
  });

  it('단추는 하던 일을 적어 두고 인증 서버로 옮겨 가며, 뒤로 돌아오거나 옮겨 가지 못했으면 다시 누를 수 있다', async () => {
    const onBusyChange = vi.fn();
    mocks.startLogin.mockResolvedValue({ authorizationUrl: 'https://idp.example.test/authorize' });
    render(<SsoLoginButton label="기관 로그인" redirect="/work" disabled={false} onBusyChange={onBusyChange} />);
    const button = screen.getByRole('button', { name: '기관 로그인' });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(mocks.assign).toHaveBeenCalledWith('https://idp.example.test/authorize'));
    expect(mocks.startLogin).toHaveBeenCalledTimes(1);
    expect(button).toBeDisabled();
    expect(onBusyChange).toHaveBeenLastCalledWith(true);
    expect(takeSsoFlow()).toEqual({ kind: 'login', redirect: '/work' });
    const restored = new Event('pageshow');
    Object.defineProperty(restored, 'persisted', { value: true });
    act(() => { window.dispatchEvent(restored); });
    expect(button).toBeEnabled();
    expect(onBusyChange).toHaveBeenLastCalledWith(false);

    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fireEvent.click(button);
      await vi.waitFor(() => expect(mocks.assign).toHaveBeenCalledTimes(2));
      expect(button).toBeDisabled();
      act(() => { vi.advanceTimersByTime(10_000); });
      expect(button).toBeEnabled();
    } finally { vi.useRealTimers(); }
  });

  it('시작하지 못하면 까닭을 알리고 하던 일을 남기지 않는다', async () => {
    mocks.startLogin.mockRejectedValue(Object.assign(new Error('x'), { response: { status: 429 } }));
    render(<SsoLoginButton label="기관 로그인" redirect="/" disabled={false} onBusyChange={() => {}} />);
    fireEvent.click(screen.getByRole('button'));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(takeSsoFlow()).toBeNull();
    expect(screen.getByRole('button')).toBeEnabled();
  });

  it('돌아오면 주소의 값을 지우고 로그인을 끝낸 뒤 가려던 화면을 새로 연다', async () => {
    rememberSsoFlow({ kind: 'login', redirect: '/work?tab=1' });
    mocks.completeSsoLogin.mockResolvedValue(done);
    render(<SsoCallbackClient />);
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith('/work?tab=1'));
    expect(mocks.completeSsoLogin).toHaveBeenCalledWith({ code: 'c1', state: 's1' });
    expect(window.history.length).toBeGreaterThan(0);
    expect(document.URL).not.toContain('code=');
    expect(takeSsoFlow()).toBeNull();
  });

  it('이 탭이 시작하지 않은 답이나 밖으로 나가는 주소는 받지 않는다', async () => {
    render(<SsoCallbackClient />);
    expect(await screen.findByRole('alert')).toHaveTextContent('비밀번호로 로그인하거나');
    expect(mocks.completeSsoLogin).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '로그인 화면으로' }));
    expect(mocks.replace).toHaveBeenCalledWith('/login');
  });

  it('밖의 주소로 돌아가려는 기록은 첫 화면으로 바꾼다', async () => {
    rememberSsoFlow({ kind: 'login', redirect: 'https://evil.example.test/' });
    mocks.completeSsoLogin.mockResolvedValue(done);
    render(<SsoCallbackClient />);
    await waitFor(() => expect(mocks.replace).toHaveBeenCalled());
    expect(mocks.replace.mock.calls[0]?.[0]).toMatch(/^\/(?!\/)/);
  });

  it('인증 서버가 거절했거나 서버가 받지 않으면 같은 문구로 알린다', async () => {
    returnWith('?error=access_denied&state=s1');
    rememberSsoFlow({ kind: 'login', redirect: '/work' });
    const { unmount } = render(<SsoCallbackClient />);
    const refused = (await screen.findByRole('alert')).textContent;
    expect(mocks.completeSsoLogin).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button'));
    expect(mocks.replace).toHaveBeenCalledWith('/login?redirect=%2Fwork');
    unmount();
    returnWith('?code=c1&state=s1');
    rememberSsoFlow({ kind: 'login', redirect: '/' });
    mocks.completeSsoLogin.mockRejectedValue(new Error('rejected'));
    const second = render(<SsoCallbackClient />);
    expect((await screen.findByRole('alert')).textContent).toBe(refused);
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
    second.unmount();
    rememberSsoFlow({ kind: 'login', redirect: '/' });
    mocks.completeSsoLogin.mockRejectedValue(new Error(LOGIN_RATE_LIMITED_MESSAGE));
    render(<SsoCallbackClient />);
    expect((await screen.findByRole('alert')).textContent).not.toBe(refused);
  });

  it('2단계 인증이 남았으면 마친 뒤에 가려던 화면을 연다', async () => {
    rememberSsoFlow({ kind: 'login', redirect: '/work' });
    mocks.completeSsoLogin.mockResolvedValue({ ...done, authenticationStage: 'MFA_REQUIRED', mfaChallengeExpiresAt: '2026-12-31T00:00:00Z' });
    render(<SsoCallbackClient />);
    const panel = await screen.findByRole('button', { name: 'MFA_REQUIRED' });
    expect(mocks.replace).not.toHaveBeenCalled();
    fireEvent.click(panel);
    expect(mocks.replace).toHaveBeenCalledWith('/work');
    mocks.replace.mockClear();
    mocks.logout.mockResolvedValue(undefined);
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith('/login?redirect=%2Fwork'));
  });

  it('서버에 닿지 못했으면 잇기를 거절했다고 하지 않는다', async () => {
    rememberSsoFlow({ kind: 'link' });
    mocks.completeLink.mockRejectedValue(Object.assign(new Error('Network Error'), { isAxiosError: true }));
    render(<SsoCallbackClient />);
    expect(await screen.findByRole('alert')).not.toHaveTextContent('잇지 못했습니다');
  });

  it('잇기를 마치면 업무 화면으로 돌아가고, 이미 쓰는 신원이면 까닭을 알린다', async () => {
    rememberSsoFlow({ kind: 'link' });
    mocks.completeLink.mockResolvedValue({ completed: true });
    const first = render(<SsoCallbackClient />);
    expect(await screen.findByRole('heading', { name: '통합로그인을 이었습니다' })).toBeInTheDocument();
    expect(mocks.completeSsoLogin).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '업무 화면으로' }));
    expect(mocks.replace).toHaveBeenCalledWith('/');
    first.unmount();
    rememberSsoFlow({ kind: 'link' });
    mocks.completeLink.mockRejectedValue(Object.assign(new Error('x'), { response: { status: 409 } }));
    render(<SsoCallbackClient />);
    expect(await screen.findByRole('alert')).toHaveTextContent('이을 수 없습니다');
  });
});
