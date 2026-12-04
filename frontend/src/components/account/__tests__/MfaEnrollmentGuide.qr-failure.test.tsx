import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MfaChallengePanel } from '../MfaChallengePanel';
import { mfaService } from '@/services/foundation/auth/mfaService';

vi.mock('@/services/foundation/auth/mfaService', () => ({ mfaService: { verify: vi.fn(), prepare: vi.fn(), confirm: vi.fn() } }));
// QR 부호화기 조각을 받지 못한 상황 — 지연 로드가 거부된다.
vi.mock('qrcode.react', () => { throw new Error('chunk load failed'); });

describe('MFA enrollment when the QR code cannot be drawn', () => {
  it('keeps the setup key and the code form usable instead of failing the whole screen', async () => {
    const enrollment = { secret: 'ABCDEFGHIJKLMNOP', otpauthUri: 'otpauth://totp/fixture?secret=ABCDEFGHIJKLMNOP', expiresAt: '2026-12-31T00:00:00Z' };
    render(<MfaChallengePanel stage="ENROLLMENT_REQUIRED" enrollment={enrollment} onComplete={vi.fn()} onCancel={vi.fn()} />);
    expect(await screen.findByText('QR 코드를 표시하지 못했습니다. 등록 키를 인증앱에 직접 입력해 주세요.')).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: '인증앱 등록용 QR 코드' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /등록 키 직접 입력/ }));
    expect(screen.getByLabelText('인증앱 등록 키')).toHaveTextContent('ABCDEFGHIJKLMNOP');
    // 같은 도전으로 코드 확인까지 이어 갈 수 있어야 한다.
    vi.mocked(mfaService.confirm).mockResolvedValue({ role: 'ROLE_USER', groups: ['ROLE_USER'], permissions: [], authorizationVersion: 'v2', authenticationStage: 'AUTHENTICATED' });
    fireEvent.change(screen.getByLabelText('인증앱 코드'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: '코드 확인하고 등록 완료' }));
    await waitFor(() => expect(mfaService.confirm).toHaveBeenCalledWith('123456'));
  });
});
