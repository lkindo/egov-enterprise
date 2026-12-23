import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MfaChallengePanel, RecoveryCodes } from '../MfaChallengePanel';
import { mfaService } from '@/services/foundation/auth/mfaService';

vi.mock('@/services/foundation/auth/mfaService', () => ({ mfaService: { verify: vi.fn(), prepare: vi.fn(), confirm: vi.fn() } }));
const authenticated = { role: 'ROLE_USER', groups: ['ROLE_USER'], permissions: [], authorizationVersion: 'v2', authenticationStage: 'AUTHENTICATED' as const };

describe('MFA challenge workflow', () => {
  beforeEach(() => vi.clearAllMocks());

  it('preserves a leading zero and completes only after second-factor verification', async () => {
    vi.mocked(mfaService.verify).mockResolvedValue(authenticated);
    const onComplete = vi.fn();
    render(<MfaChallengePanel stage="MFA_REQUIRED" onComplete={onComplete} onCancel={vi.fn()} />);
    expect(onComplete).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('인증앱 코드'), { target: { value: '012345' } });
    fireEvent.click(screen.getByRole('button', { name: '인증 확인' }));
    await waitFor(() => expect(onComplete).toHaveBeenCalledOnce());
    expect(mfaService.verify).toHaveBeenCalledWith({ code: '012345' });
  });

  it('does not send malformed OTP or expose upstream error details', async () => {
    vi.mocked(mfaService.verify).mockRejectedValue(new Error('private challenge value'));
    render(<MfaChallengePanel stage="MFA_REQUIRED" onComplete={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('인증앱 코드'), { target: { value: '123' } });
    fireEvent.click(screen.getByRole('button', { name: '인증 확인' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('6자리');
    await waitFor(() => expect(screen.getByLabelText('인증앱 코드')).toHaveFocus());
    expect(mfaService.verify).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('인증앱 코드'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: '인증 확인' }));
    expect(await screen.findByRole('alert')).not.toHaveTextContent('private challenge value');
  });

  it('locks duplicate verification synchronously and retains the entered value after failure', async () => {
    let reject!: (reason: Error) => void;
    vi.mocked(mfaService.verify).mockReturnValue(new Promise((_, failure) => { reject = failure; }));
    render(<MfaChallengePanel stage="MFA_REQUIRED" onComplete={vi.fn()} onCancel={vi.fn()} />);
    const input = screen.getByLabelText('인증앱 코드');
    fireEvent.change(input, { target: { value: '012345' } });
    const form = input.closest('form')!;
    fireEvent.submit(form); fireEvent.submit(form);
    expect(mfaService.verify).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: '확인 중…' })).toBeDisabled();
    expect(screen.getByRole('region', { name: '추가 인증' })).toHaveAttribute('aria-busy', 'true');
    await act(async () => reject(new Error('private material')));
    expect(await screen.findByRole('alert')).toHaveTextContent('완료하지 못했습니다');
    expect(input).toHaveValue('012345');
    expect(screen.getByRole('button', { name: '인증 확인' })).toBeEnabled();
  });

  it('points to signing in again, not to the code, when the site-wide setting changed under the challenge', async () => {
    // 꺼진 동안 서버가 거부하는 입력은 복구 코드다 — 인증앱 코드는 꺼져 있어도 받는다.
    vi.mocked(mfaService.verify).mockRejectedValue({ response: { status: 409 } });
    render(<MfaChallengePanel stage="MFA_REQUIRED" onComplete={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '분실 시 복구 코드 사용' }));
    fireEvent.change(screen.getByLabelText('복구 코드'), { target: { value: 'r'.repeat(22) } });
    fireEvent.click(screen.getByRole('button', { name: '인증 확인' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('2단계 인증 설정이 바뀌어 이 단계를 이어갈 수 없습니다.');
    expect(alert).not.toHaveTextContent('코드와 유효 시간을 확인');
    expect(screen.getByRole('button', { name: '취소하고 다시 로그인' })).toBeEnabled();
  });

  it('recovery requires re-enrollment and one-time codes acknowledgement before navigation', async () => {
    vi.mocked(mfaService.verify).mockResolvedValue({ authenticationStage: 'ENROLLMENT_REQUIRED', mfaChallengeExpiresAt: '2026-12-31T00:00:00Z' });
    vi.mocked(mfaService.prepare).mockResolvedValue({ secret: 'LOCAL-SETUP-KEY', otpauthUri: 'otpauth://totp/fixture', expiresAt: '2026-12-31T00:00:00Z' });
    vi.mocked(mfaService.confirm).mockResolvedValue({ ...authenticated, recoveryCodes: ['recovery-fixture-1', 'recovery-fixture-2'] });
    const onComplete = vi.fn();
    render(<MfaChallengePanel stage="MFA_REQUIRED" onComplete={onComplete} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '분실 시 복구 코드 사용' }));
    fireEvent.change(screen.getByLabelText('복구 코드'), { target: { value: 'r'.repeat(22) } });
    fireEvent.click(screen.getByRole('button', { name: '인증 확인' }));
    fireEvent.click(await screen.findByRole('button', { name: '인증앱을 준비했습니다 · 등록 시작' }));
    fireEvent.click(await screen.findByRole('button', { name: /등록 키 직접 입력/ }));
    expect(screen.getByLabelText('인증앱 등록 키')).toHaveTextContent('LOCAL-SETUP-KEY');
    expect(onComplete).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('인증앱 코드'), { target: { value: '023456' } });
    fireEvent.click(screen.getByRole('button', { name: '코드 확인하고 등록 완료' }));
    expect(await screen.findByRole('list', { name: '일회용 복구 코드' })).toHaveTextContent('recovery-fixture-1');
    expect(screen.queryByLabelText('인증앱 등록 키')).not.toBeInTheDocument();
    expect(onComplete).not.toHaveBeenCalled();
    // 누른 단추가 사라진 뒤에도 초점이 이 단계의 제목에 남는다.
    await waitFor(() => expect(screen.getByRole('heading', { name: '복구 코드를 안전한 곳에 보관해 주세요' })).toHaveFocus());
    // 보관을 확인하기 전에는 다음으로 넘어갈 수 없다.
    expect(screen.getByRole('button', { name: '보관을 확인하면 계속할 수 있습니다' })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /안전한 곳에 보관했습니다/ }));
    fireEvent.click(screen.getByRole('button', { name: '계속' }));
    expect(onComplete).toHaveBeenCalledOnce();
  });
});

describe('MFA enrollment guidance', () => {
  const otpauthUri = 'otpauth://totp/eGov%20Enterprise:fixture-user?secret=ABCDEFGHIJKLMNOP&issuer=eGov%20Enterprise';
  const enrollment = { secret: 'ABCDEFGHIJKLMNOP', otpauthUri, expiresAt: '2026-12-31T00:00:00Z' };
  const writeText = vi.fn();
  const narrowViewport = (narrow: boolean) => vi.mocked(window.matchMedia).mockImplementation(query => ({
    matches: narrow, media: query, onchange: null, addListener: vi.fn(), removeListener: vi.fn(),
    addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
  }));

  beforeEach(() => {
    vi.clearAllMocks();
    narrowViewport(false);
    writeText.mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  });

  it('tells the user an authenticator app is needed before registration starts', () => {
    render(<MfaChallengePanel stage="ENROLLMENT_REQUIRED" onComplete={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByRole('heading', { name: '휴대전화에 인증앱이 필요합니다' })).toBeInTheDocument();
    const apps = screen.getByRole('list', { name: '인증앱 예시' });
    expect(apps).toHaveTextContent('Google Authenticator');
    expect(apps).toHaveTextContent('Microsoft Authenticator');
    const steps = screen.getByRole('list', { name: '등록 단계' });
    expect(steps.querySelector('[aria-current="step"]')).toHaveTextContent('준비');
    // 등록 키와 QR 은 준비를 마치고 서버에 요청한 뒤에만 나온다.
    expect(screen.queryByRole('img', { name: '인증앱 등록용 QR 코드' })).not.toBeInTheDocument();
    expect(mfaService.prepare).not.toHaveBeenCalled();
  });

  it('shows the QR code first and keeps the setup key behind a disclosure with a copy action', async () => {
    render(<MfaChallengePanel stage="ENROLLMENT_REQUIRED" enrollment={enrollment} onComplete={vi.fn()} onCancel={vi.fn()} />);
    expect(await screen.findByRole('img', { name: '인증앱 등록용 QR 코드' })).toBeInTheDocument();
    expect(screen.getByText('인증앱에 표시될 이름: eGov Enterprise:fixture-user')).toBeInTheDocument();
    expect(screen.getByRole('list', { name: '등록 단계' }).querySelector('[aria-current="step"]')).toHaveTextContent('인증앱 등록');
    expect(screen.queryByLabelText('인증앱 등록 키')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '인증앱에서 바로 열기' })).not.toBeInTheDocument();
    const toggle = screen.getByRole('button', { name: /등록 키 직접 입력/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    // 네 글자씩 끊어 보여도 글자 사이에 공백 문자를 넣지 않는다 — 선택해 복사한 값이 그대로 키다.
    expect(screen.getByLabelText('인증앱 등록 키').textContent).toBe('ABCDEFGHIJKLMNOP');
    fireEvent.click(screen.getByRole('button', { name: '키 복사' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('ABCDEFGHIJKLMNOP'));
    expect(await screen.findByRole('button', { name: '복사했습니다' })).toBeInTheDocument();
    // 화면이 넓어도 인증앱이 이 기기에 있을 수 있어, 같은 기기용 링크는 키 입력 안내 안에 남겨 둔다.
    expect(screen.getByRole('link', { name: '인증앱에서 바로 열기' })).toHaveAttribute('href', otpauthUri);
  });

  it('reports a failed copy instead of claiming success', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    render(<MfaChallengePanel stage="ENROLLMENT_REQUIRED" enrollment={enrollment} onComplete={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /등록 키 직접 입력/ }));
    fireEvent.click(screen.getByRole('button', { name: '키 복사' }));
    expect(await screen.findByText('복사하지 못했습니다. 직접 선택해 복사해 주세요.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '복사했습니다' })).not.toBeInTheDocument();
  });

  it('on a phone opens the authenticator app directly and offers the key before the QR code', async () => {
    narrowViewport(true);
    render(<MfaChallengePanel stage="ENROLLMENT_REQUIRED" enrollment={enrollment} onComplete={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByRole('link', { name: '인증앱에서 바로 열기' })).toHaveAttribute('href', otpauthUri);
    expect(screen.getByLabelText('인증앱 등록 키')).toHaveTextContent('ABCDEFGHIJKLMNOP');
    expect(screen.queryByRole('img', { name: '인증앱 등록용 QR 코드' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /QR 코드 보기/ }));
    expect(await screen.findByRole('img', { name: '인증앱 등록용 QR 코드' })).toBeInTheDocument();
  });

  it('counts down a plausible challenge expiry and hides one the device clock cannot be trusted for', () => {
    const soon = new Date(Date.now() + 4 * 60_000 + 45_000).toISOString();
    const view = render(<MfaChallengePanel stage="ENROLLMENT_REQUIRED" expiresAt={soon} onComplete={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByText(/^남은 시간 약 5분/)).toBeInTheDocument();
    view.unmount();
    // 서버가 정한 만료가 이 기기 시계로는 이미 지났거나 유효 시간보다 훨씬 멀면 시계가 어긋난 것이다 — 틀린 시간을 보여 주지 않는다.
    for (const skewed of [new Date(Date.now() - 60_000).toISOString(), '2099-12-31T00:00:00Z']) {
      const skewedView = render(<MfaChallengePanel stage="ENROLLMENT_REQUIRED" expiresAt={skewed} onComplete={vi.fn()} onCancel={vi.fn()} />);
      expect(screen.queryByText(/남은 시간/)).not.toBeInTheDocument();
      expect(screen.queryByText(/유효 시간이 지났/)).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: '인증앱을 준비했습니다 · 등록 시작' })).toBeEnabled();
      skewedView.unmount();
    }
  });

  // 남은 시간은 이 기기 시계로 어림한 값이다 — 다 된 것으로 보여도 서버에는 시간이 남았을 수 있으므로 만료를 단정하지 않고 제출도 막지 않는다.
  it('treats the remaining time as an estimate: once it runs out the code can still be submitted', () => {
    vi.useFakeTimers();
    try {
      vi.mocked(mfaService.confirm).mockResolvedValue(authenticated);
      const soon = new Date(Date.now() + 100_000).toISOString();
      render(<MfaChallengePanel stage="ENROLLMENT_REQUIRED" enrollment={{ ...enrollment, expiresAt: soon }} onComplete={vi.fn()} onCancel={vi.fn()} />);
      expect(screen.getByText(/^남은 시간 약 2분/)).toBeInTheDocument();
      // 정확히 1분이 남은 순간은 아직 '1분 미만'이 아니다.
      act(() => { vi.advanceTimersByTime(40_000); });
      expect(screen.getByText(/^남은 시간 약 1분/)).toBeInTheDocument();
      act(() => { vi.advanceTimersByTime(5_000); });
      expect(screen.getByText(/1분이 채 되지 않습니다/)).toBeInTheDocument();
      act(() => { vi.advanceTimersByTime(55_000); });
      expect(screen.getByText(/유효 시간이 지났을 수 있습니다/)).toBeInTheDocument();
      expect(screen.queryByText(/유효 시간이 지났습니다/)).not.toBeInTheDocument();
      const submit = screen.getByRole('button', { name: '코드 확인하고 등록 완료' });
      expect(submit).toBeEnabled();
      fireEvent.change(screen.getByLabelText('인증앱 코드'), { target: { value: '123456' } });
      fireEvent.click(submit);
      expect(mfaService.confirm).toHaveBeenCalledWith('123456');
    } finally {
      vi.useRealTimers();
    }
  });

  it('copies every recovery code and saves them to a file only when asked', async () => {
    const saved: Array<{ name: string; href: string }> = [];
    let blob: Blob | undefined;
    const createObjectURL = vi.fn((value: Blob) => { blob = value; return 'blob:recovery-fixture'; });
    const revokeObjectURL = vi.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved.push({ name: this.download, href: this.href });
    });
    try {
      const onContinue = vi.fn();
      render(<RecoveryCodes codes={['code-one', 'code-two']} onContinue={onContinue} />);
      // 등록 흐름 밖(복구 코드 재발급)에서는 등록 단계와 완료 안내를 그리지 않는다.
      expect(screen.queryByRole('list', { name: '등록 단계' })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '모두 복사' }));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith('code-one\ncode-two'));
      // 누르기 전에는 파일을 만들지 않는다.
      expect(createObjectURL).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: '텍스트 파일로 저장' }));
      expect(saved).toEqual([{ name: 'recovery-codes.txt', href: 'blob:recovery-fixture' }]);
      // 내려받기가 주소를 읽을 수 있게, 누른 직후에는 아직 해제하지 않는다.
      expect(revokeObjectURL).not.toHaveBeenCalled();
      const text = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsText(blob!);
      });
      expect(text).toBe('code-one\ncode-two\n');
      // 내려받기에 쓴 임시 주소는 남기지 않는다.
      await waitFor(() => expect(revokeObjectURL).toHaveBeenCalledWith('blob:recovery-fixture'), { timeout: 3000 });
      expect(revokeObjectURL).toHaveBeenCalledTimes(1);
      expect(onContinue).not.toHaveBeenCalled();
    } finally {
      click.mockRestore();
    }
  });
});
