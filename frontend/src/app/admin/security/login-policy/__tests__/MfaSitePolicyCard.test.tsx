import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import { MfaSitePolicyCard } from '../MfaSitePolicyCard';
import { mfaService } from '@/services/foundation/auth/mfaService';

vi.mock('@/services/foundation/auth/mfaService', () => ({ mfaService: { sitePolicy: vi.fn(), status: vi.fn(), changeSitePolicy: vi.fn() } }));
const auth = vi.hoisted(() => ({ permissions: [] as string[], logout: vi.fn() }));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { permissions: auth.permissions, authorizationVersion: 'v1' }, logout: auth.logout }),
}));
const toast = vi.hoisted(() => vi.fn());
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast }) }));

const ADMIN = ['LOGIN_POL_READ', 'LOGIN_POL_UPDATE', 'AUTHRT_GRANT', 'AUTHRT_ASSIGN'];
const on = { enabled: true, protectedRequired: true, available: true, enrolledAccounts: 3, requiredAccounts: 2, requiredNotEnrolled: 1, changedAt: null, changedBy: null };
const off = { ...on, enabled: false, changedAt: '2026-12-04T06:10:00Z', changedBy: 'policy.admin' };
const own = (enabled: boolean) => ({ enabled, required: false, available: true, recoveryCodesRemaining: enabled ? 10 : 0, siteEnabled: true });

function renderCard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><MfaSitePolicyCard /></QueryClientProvider>);
}

describe('사이트 전체 2단계 인증 카드', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    auth.permissions = ADMIN;
    vi.mocked(mfaService.sitePolicy).mockResolvedValue(on);
    vi.mocked(mfaService.status).mockResolvedValue(own(true));
  });

  it('켜진 상태의 적용 대상과 등록 현황을 보이고, 끄려면 비밀번호와 인증앱 코드를 함께 받는다', async () => {
    vi.mocked(mfaService.changeSitePolicy).mockResolvedValue(off);
    renderCard();

    const toggle = await screen.findByRole('switch', { name: '2단계 인증 사용' });
    expect(toggle).toBeChecked();
    expect(screen.getByTestId('mfa-site-policy-state')).toHaveTextContent('켜짐');
    const card = screen.getByRole('region', { name: '2단계 인증' });
    expect(card).toHaveTextContent('필수 대상 계정2명');
    expect(card).toHaveTextContent('인증앱을 등록한 계정3명');
    expect(card).toHaveTextContent('필수인데 아직 등록하지 않은 계정1명');
    expect(card).toHaveTextContent('아직 변경한 적이 없습니다');

    fireEvent.click(toggle);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: '2단계 인증을 끄시겠습니까?' })).toBeVisible();
    // 스위치는 서버가 바꾼 뒤에만 움직인다.
    expect(toggle).toBeChecked();
    fireEvent.change(within(dialog).getByLabelText('비밀번호'), { target: { value: 'test-password' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '2단계 인증 끄기' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('인증앱 코드 6자리');
    expect(mfaService.changeSitePolicy).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText('인증앱 코드 6자리'), { target: { value: '012345' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '2단계 인증 끄기' }));
    await waitFor(() => expect(mfaService.changeSitePolicy).toHaveBeenCalledWith({ enabled: false, password: 'test-password', code: '012345' }));

    await waitFor(() => expect(screen.getByTestId('mfa-site-policy-state')).toHaveTextContent('꺼짐'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('switch', { name: '2단계 인증 사용' })).not.toBeChecked();
    expect(card).toHaveTextContent('지금은 모든 계정이 아이디와 비밀번호만으로 로그인합니다.');
    expect(card).toHaveTextContent('보존 중인 인증앱 등록3명');
    expect(card).toHaveTextContent('마지막 변경 2026-12-04 15:10:00 · policy.admin');
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('2단계 인증을 껐습니다'), 'success');
    expect(auth.logout).not.toHaveBeenCalled();
  });

  it('끄는 조건이 빠지면 스위치를 잠그고 무엇이 필요한지 말한다', async () => {
    for (const [permissions, enrolled, reason] of [
      [['LOGIN_POL_READ'], true, '로그인 정책 수정 권한이 필요합니다'],
      [['LOGIN_POL_READ', 'LOGIN_POL_UPDATE', 'AUTHRT_GRANT'], true, '배정 권한도 함께 있어야 합니다'],
      [ADMIN, false, '본인 계정에 인증앱이 등록되어 있어야 합니다'],
    ] as const) {
      auth.permissions = [...permissions];
      vi.mocked(mfaService.status).mockResolvedValue(own(enrolled));
      const view = renderCard();
      const toggle = await screen.findByRole('switch', { name: '2단계 인증 사용' });
      expect(toggle).toBeDisabled();
      expect(toggle).toHaveAccessibleDescription(expect.stringContaining(reason));
      view.unmount();
    }
  });

  it('꺼진 상태에서는 비밀번호만으로 켜고, 이 세션이 거부되면 로그인으로 보낸다', async () => {
    // 켜는 데는 보호 관리 권한도 본인 인증앱도 필요 없다 — 꺼진 동안 등록하지 못한 관리자도 다시 켤 수 있어야 한다.
    auth.permissions = ['LOGIN_POL_READ', 'LOGIN_POL_UPDATE'];
    vi.mocked(mfaService.sitePolicy).mockResolvedValue(off);
    vi.mocked(mfaService.status).mockResolvedValueOnce(own(false)).mockRejectedValueOnce({ response: { status: 401 } });
    vi.mocked(mfaService.changeSitePolicy).mockResolvedValue({ ...on, changedAt: '2026-12-04T06:20:00Z', changedBy: 'policy.admin' });
    auth.logout.mockResolvedValue(undefined);
    const location = window.location;
    Object.defineProperty(window, 'location', { configurable: true, value: { ...location, replace: vi.fn() } });
    onTestFinished(() => { Object.defineProperty(window, 'location', { configurable: true, value: location }); });
    renderCard();

    const toggle = await screen.findByRole('switch', { name: '2단계 인증 사용' });
    expect(toggle).toBeEnabled();
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: '2단계 인증을 켜시겠습니까?' })).toBeVisible();
    expect(within(dialog).queryByLabelText('인증앱 코드 6자리')).not.toBeInTheDocument();
    expect(dialog).toHaveTextContent('꺼져 있는 동안 비밀번호만으로 로그인한 대상 계정은 다시 로그인해야 합니다.');
    expect(dialog).toHaveTextContent('아직 등록하지 않은 필수 대상 계정 1명');
    fireEvent.change(within(dialog).getByLabelText('비밀번호'), { target: { value: 'test-password' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '2단계 인증 켜기' }));

    await waitFor(() => expect(mfaService.changeSitePolicy).toHaveBeenCalledWith({ enabled: true, password: 'test-password' }));
    await waitFor(() => expect(window.location.replace).toHaveBeenCalledWith('/login'));
    expect(auth.logout).toHaveBeenCalledOnce();
    expect(vi.mocked(auth.logout).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(window.location.replace).mock.invocationCallOrder[0]!);
    expect(toast).toHaveBeenCalledWith('2단계 인증을 켰습니다. 다시 로그인해 주세요.', 'success');
  });

  it('보관 키가 없는 서버에서는 켜지 못하게 잠그고 이유를 말한다', async () => {
    vi.mocked(mfaService.sitePolicy).mockResolvedValue({ ...off, available: false });
    renderCard();

    const toggle = await screen.findByRole('switch', { name: '2단계 인증 사용' });
    expect(toggle).not.toBeChecked();
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAccessibleDescription(expect.stringContaining('보관 키가 설정되어 있지 않아 켤 수 없습니다'));
  });

  it('본인 확인이 거부되면 대화상자에 남아 입력을 비우고, 그사이 설정이 바뀌었으면 닫고 다시 불러온다', async () => {
    vi.mocked(mfaService.changeSitePolicy)
      .mockRejectedValueOnce({ response: { status: 401 } })
      .mockRejectedValueOnce({ response: { status: 409 } });
    renderCard();

    fireEvent.click(await screen.findByRole('switch', { name: '2단계 인증 사용' }));
    const dialog = await screen.findByRole('dialog');
    const fill = () => {
      fireEvent.change(within(dialog).getByLabelText('비밀번호'), { target: { value: 'test-password' } });
      fireEvent.change(within(dialog).getByLabelText('인증앱 코드 6자리'), { target: { value: '012345' } });
      fireEvent.click(within(dialog).getByRole('button', { name: '2단계 인증 끄기' }));
    };
    fill();
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('비밀번호와 인증앱의 새 코드를 확인해 주세요');
    expect(within(dialog).getByLabelText('비밀번호')).toHaveValue('');
    expect(within(dialog).getByLabelText('인증앱 코드 6자리')).toHaveValue('');
    expect(screen.getByTestId('mfa-site-policy-state')).toHaveTextContent('켜짐');
    expect(auth.logout).not.toHaveBeenCalled();

    vi.mocked(mfaService.sitePolicy).mockResolvedValue(off);
    fill();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('mfa-site-policy-state')).toHaveTextContent('꺼짐'));
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('다른 변경과 겹쳐'), 'info');
  });

  it('충돌 뒤 현재 상태를 다시 읽지 못하면 낡은 스위치 대신 조회 실패와 다시 불러오기를 보인다', async () => {
    vi.mocked(mfaService.changeSitePolicy).mockRejectedValueOnce({ response: { status: 409 } });
    renderCard();

    fireEvent.click(await screen.findByRole('switch', { name: '2단계 인증 사용' }));
    const dialog = await screen.findByRole('dialog');
    vi.mocked(mfaService.sitePolicy).mockRejectedValue(new Error('offline'));
    fireEvent.change(within(dialog).getByLabelText('비밀번호'), { target: { value: 'test-password' } });
    fireEvent.change(within(dialog).getByLabelText('인증앱 코드 6자리'), { target: { value: '012345' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '2단계 인증 끄기' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('2단계 인증 상태를 불러오지 못했습니다.');
    expect(screen.queryByRole('switch', { name: '2단계 인증 사용' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('mfa-site-policy-state')).not.toBeInTheDocument();

    vi.mocked(mfaService.sitePolicy).mockResolvedValue(off);
    fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(screen.getByTestId('mfa-site-policy-state')).toHaveTextContent('꺼짐'));
  });

  it('첫 조회가 5xx 로 실패해도 로그인 정책 화면을 오류 경계로 바꾸지 않고 카드 안에서 다시 불러오게 한다', async () => {
    vi.mocked(mfaService.sitePolicy).mockRejectedValue(Object.assign(new Error('Request failed with status code 503'), { isAxiosError: true, response: { status: 503 } }));
    // 앱 전역 QueryClient — 데이터 없는 첫 조회의 5xx 를 (한 번 재시도한 뒤) 오류 경계로 올리는 기본 규칙이 켜져 있다.
    render(<QueryClientProvider client={createAppQueryClient()}><MfaSitePolicyCard /></QueryClientProvider>);

    expect(await screen.findByRole('alert', {}, { timeout: 5000 })).toHaveTextContent('2단계 인증 상태를 불러오지 못했습니다.');
    vi.mocked(mfaService.sitePolicy).mockResolvedValue(on);
    fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
    expect(await screen.findByRole('switch', { name: '2단계 인증 사용' })).toBeChecked();
  });

  it('상태를 불러오지 못하면 스위치를 내지 않고 다시 불러오게 한다', async () => {
    vi.mocked(mfaService.sitePolicy).mockRejectedValueOnce(new Error('unavailable'));
    renderCard();

    expect(await screen.findByRole('alert')).toHaveTextContent('2단계 인증 상태를 불러오지 못했습니다.');
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
    expect(await screen.findByRole('switch', { name: '2단계 인증 사용' })).toBeChecked();
  });
});
