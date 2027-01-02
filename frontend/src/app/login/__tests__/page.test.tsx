import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import LoginPage, { resolveInternalRedirect } from '../LoginClient';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { forgetShownSignOutNotices, rememberSignOutNotice, takeSignOutNotices } from '@/lib/auth/before-sign-out';
import { LOGIN_RATE_LIMITED_MESSAGE, LOGIN_UNAVAILABLE_MESSAGE } from '@/lib/auth/login-error';
import { SITE_IDENTITY } from '@/config/site-identity';

// 화면에 보이는 문구(번역 카탈로그). 서버 경로가 던지는 오류 메시지는 종류를 가르는 비교값이라 따로 둔다.
const LOGIN_ERROR_COPY = '로그인에 실패했습니다. 아이디 또는 비밀번호를 확인해 주세요.';

// Mock Modules
const mockLogin = vi.fn();
let signingOut = false;
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    login: mockLogin,
    signingOut,
    user: null,
    loading: false,
  }),
}));

// 종전 mock 은 어떤 키를 물어도 '/admin/work-hub' 를 돌려줬다. 그래서 `expired` 같은 다른 키의
// 동작을 시험할 수 없었다(무엇을 넣어도 같은 값이 나온다). 키를 구분하는 mock 으로 바꾸고
// 기존 기대값인 redirect 는 beforeEach 에서 그대로 채운다.
const { mockSearchParams } = vi.hoisted(() => ({
  mockSearchParams: new Map<string, string>(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
  }),
  useSearchParams: () => ({
    get: (key: string) => mockSearchParams.get(key) ?? null,
  }),
}));

// Mock sonner
vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

describe('LoginPage Component', () => {

  beforeEach(() => {
    vi.clearAllMocks();
    signingOut = false;
    mockSearchParams.clear();
    mockSearchParams.set('redirect', '/admin/work-hub');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    document.querySelector('[data-login-test-shell]')?.remove();
  });

  it('로그아웃이 끝날 때까지 단추와 폼 제출을 막고 입력은 유지한다', () => {
    signingOut = true;
    const { rerender } = render(<LoginPage />);
    const id = screen.getByRole('textbox', { name: '아이디' });
    fireEvent.change(id, { target: { value: 'next' } });
    fireEvent.change(screen.getByLabelText('비밀번호'), { target: { value: 'fixture' } });
    expect(screen.getByRole('button', { name: /로그인/ })).toBeDisabled();
    fireEvent.submit(id.closest('form')!);
    expect(mockLogin).not.toHaveBeenCalled();
    signingOut = false;
    rerender(<LoginPage />);
    expect(screen.getByRole('button', { name: /로그인/ })).toBeEnabled();
    expect(id).toHaveValue('next');
  });

  it('renders login page correctly', () => {
    vi.stubEnv('NEXT_PUBLIC_ENABLE_I18N', undefined);
    render(<LoginPage />);
    expect(screen.queryByRole('group', { name: '언어' })).not.toBeInTheDocument();
    expect(screen.getByText(SITE_IDENTITY.siteShortName)).toBeInTheDocument();
    expect(screen.getByText(/아이디/i)).toBeInTheDocument();
    expect(screen.getAllByText(/비밀번호/i).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /로그인/i })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '아이디' })).toHaveAttribute('aria-required', 'true');
    expect(screen.getByRole('textbox', { name: '아이디' })).toHaveAttribute('maxlength', '20');
    expect(screen.getByLabelText('비밀번호')).toHaveAttribute('aria-required', 'true');
  });

  it('비밀번호 보기 단추는 값과 필드 이름을 지키며 칸을 드러내고 다시 가리고, 로그인을 시도하지 않는다', () => {
    render(<LoginPage />);
    // 아이디까지 채워 둔다 — 비어 있으면 단추가 폼을 제출해도 필수 검증이 먼저 막아 로그인 시도가 드러나지 않는다.
    fireEvent.change(screen.getByRole('textbox', { name: '아이디' }), { target: { value: 'admin' } });
    const field = screen.getByLabelText('비밀번호');
    fireEvent.change(field, { target: { value: 'Secret1!' } });
    expect(field).toHaveAttribute('type', 'password');

    fireEvent.click(screen.getByRole('button', { name: '비밀번호 표시' }));
    expect(field).toHaveAttribute('type', 'text');
    expect(field).toHaveValue('Secret1!');
    expect(field).toHaveAttribute('name', 'password');

    fireEvent.click(screen.getByRole('button', { name: '비밀번호 숨기기' }));
    expect(field).toHaveAttribute('type', 'password');
    expect(mockLogin).not.toHaveBeenCalled();
  });

  it('필수 자격증명이 비어 있으면 인증 요청 없이 첫 오류로 이동하고 필드별 안내를 제공한다', async () => {
    render(<LoginPage />);
    const idInput = screen.getByRole('textbox', { name: '아이디' });

    fireEvent.click(screen.getByRole('button', { name: /로그인/ }));

    expect(mockLogin).not.toHaveBeenCalled();
    expect(await screen.findByText('아이디를 입력해 주세요.')).toBeInTheDocument();
    expect(screen.getByText('비밀번호를 입력해 주세요.')).toBeInTheDocument();
    expect(screen.getByTestId('login-validation-summary')).toHaveTextContent('입력 오류 2개');
    expect(idInput).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(idInput).toHaveFocus());
  });

  it('아이디 20자 상한을 넘으면 값을 보존하고 인증 요청을 차단한다', async () => {
    render(<LoginPage />);
    const idInput = screen.getByRole('textbox', { name: '아이디' });
    fireEvent.change(idInput, { target: { value: 'u'.repeat(21) } });
    fireEvent.change(screen.getByLabelText('비밀번호'), { target: { value: 'password' } });

    fireEvent.click(screen.getByRole('button', { name: /로그인/ }));

    expect(mockLogin).not.toHaveBeenCalled();
    expect(await screen.findByText('아이디: 최대 20자까지 입력할 수 있습니다.')).toBeInTheDocument();
    expect(idInput).toHaveValue('u'.repeat(21));
    await waitFor(() => expect(idInput).toHaveFocus());
  });

  it('비밀번호 뒤 추가 인증 단계에서는 이동하지 않고 OTP 입력 화면으로 전환한다', async () => {
    mockLogin.mockResolvedValueOnce({ authenticationStage: 'MFA_REQUIRED', mfaChallengeExpiresAt: '2026-12-31T00:00:00Z' });
    render(<LoginPage />);
    fireEvent.change(screen.getByRole('textbox', { name: '아이디' }), { target: { value: 'testuser' } });
    fireEvent.change(screen.getByLabelText('비밀번호'), { target: { value: 'password123' } });
    fireEvent.click(screen.getByRole('button', { name: /로그인/ }));
    expect(await screen.findByLabelText('인증앱 코드')).toBeVisible();
    expect(screen.queryByLabelText('비밀번호')).not.toBeInTheDocument();
    expect(screen.queryByText('인증 완료')).not.toBeInTheDocument();
    expect(mockLogin).toHaveBeenCalledOnce();
  });

  it('calls login service once and locks the form for same-tick duplicate submits', async () => {
    mockLogin.mockImplementationOnce(() => new Promise(() => undefined));
    render(<LoginPage />);
    
    const idInput = screen.getByPlaceholderText(/아이디를 입력하세요/i);
    const pwInput = screen.getByPlaceholderText(/비밀번호를 입력하세요/i);
    const submitButton = screen.getByRole('button', { name: /로그인/i });

    fireEvent.change(idInput, { target: { value: 'testuser' } });
    fireEvent.change(pwInput, { target: { value: 'password123' } });
    const form = submitButton.closest('form');
    expect(form).not.toBeNull();
    act(() => {
      fireEvent.submit(form!);
      fireEvent.submit(form!);
    });

    await waitFor(() => {
      expect(mockLogin).toHaveBeenCalledWith({ id: 'testuser', password: 'password123' });
      expect(mockLogin).toHaveBeenCalledTimes(1);
    });
    expect(submitButton).toBeDisabled();
    expect(form).toHaveAttribute('inert');
  });

  it('shows error message on login failure', async () => {
    const privateError = 'connect ECONNREFUSED http://internal-auth:8080/users/42';
    mockLogin.mockRejectedValueOnce(new Error(privateError));
    
    render(<LoginPage />);
    
    const idInput = screen.getByPlaceholderText(/아이디를 입력하세요/i);
    const pwInput = screen.getByPlaceholderText(/비밀번호를 입력하세요/i);
    const submitButton = screen.getByRole('button', { name: /로그인/i });

    fireEvent.change(idInput, { target: { value: 'baduser' } });
    fireEvent.change(pwInput, { target: { value: 'wrongpass' } });
    fireEvent.click(submitButton);

    await waitFor(() => {
      const alert = screen.getByTestId('login-error');
      expect(alert).toHaveAttribute('role', 'alert');
      expect(alert).toHaveTextContent(LOGIN_ERROR_COPY);
      // 카드는 불투명한 공용 Card 면이다. 오류 면은 옅은 위험 틴트(/5)로 두어 작은 굵은 글자의 대비 여유를 지킨다(두 프로필·두 모드 5.59:1 이상).
      expect(alert).toHaveClass('text-destructive-emphasis', 'bg-destructive/5');
      expect(alert).not.toHaveClass('bg-destructive/10');
      // 오류문은 본문 글꼴 그대로 읽힌다 — 고정폭 글꼴에는 한글이 없고, 대문자 변환은 영어 문장 전체를 대문자로 만든다.
      expect(alert).not.toHaveClass('uppercase');
      expect(alert).not.toHaveClass('font-mono');
      expect(screen.queryByText(privateError, { exact: false })).not.toBeInTheDocument();
    });
  });

  it.each([
    [LOGIN_RATE_LIMITED_MESSAGE, '로그인 요청이 많습니다. 잠시 후 다시 시도해 주세요.'],
    [LOGIN_UNAVAILABLE_MESSAGE, '로그인 서비스에 일시적으로 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.'],
  ])('요청 제한·서비스 장애는 비밀번호 탓으로 말하지 않는다 (DIP D2): %s', async (thrown, message) => {
    mockLogin.mockRejectedValueOnce(new Error(thrown));
    render(<LoginPage />);

    fireEvent.change(screen.getByPlaceholderText(/아이디를 입력하세요/i), { target: { value: 'user01' } });
    fireEvent.change(screen.getByPlaceholderText(/비밀번호를 입력하세요/i), { target: { value: 'pass1234' } });
    fireEvent.click(screen.getByRole('button', { name: /로그인/i }));

    await waitFor(() => {
      const alert = screen.getByTestId('login-error');
      expect(alert).toHaveTextContent(message);
      expect(alert).not.toHaveTextContent(LOGIN_ERROR_COPY);
    });
  });

  it('restores focus only after the failed-login form is no longer inert', async () => {
    vi.stubEnv('NEXT_PUBLIC_ENABLE_I18N', 'true');
    let rejectLogin: ((reason?: unknown) => void) | undefined;
    mockLogin.mockImplementationOnce(() => new Promise<void>((_, reject) => {
      rejectLogin = reject;
    }));
    const nativeFocus = HTMLElement.prototype.focus;
    vi.spyOn(HTMLInputElement.prototype, 'focus').mockImplementation(function focusWhenInteractive(
      this: HTMLInputElement,
      options?: FocusOptions,
    ) {
      if (this.closest('[inert]')) return;
      nativeFocus.call(this, options);
    });

    render(<LoginPage />);
    const idInput = screen.getByRole('textbox', { name: '아이디' });
    fireEvent.change(idInput, { target: { value: 'baduser' } });
    fireEvent.change(screen.getByLabelText('비밀번호'), { target: { value: 'wrongpass' } });
    fireEvent.click(screen.getByRole('button', { name: /로그인/ }));

    const progress = await screen.findByRole('status');
    const form = progress.closest('[data-login-card]')?.querySelector('form');
    expect(progress).toHaveFocus();
    expect(form).toHaveAttribute('inert');

    await act(async () => {
      rejectLogin?.(new Error('synthetic login rejection'));
      await Promise.resolve();
    });

    expect(await screen.findByTestId('login-error')).toBeVisible();
    await waitFor(() => {
      expect(form).not.toHaveAttribute('inert');
      expect(idInput).toHaveFocus();
    });
    // 머리의 언어 선택기 잠금도 폼과 같은 렌더에서 풀린다.
    for (const button of within(screen.getByRole('group', { name: '언어' })).getAllByRole('button')) {
      expect(button.closest('[inert]')).toBeNull();
    }
  });

  it('renders authentication as a page without hiding other page landmarks', () => {
    render(<><main data-testid="login-main"><LoginPage /></main><footer data-testid="login-footer">도움말</footer></>);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: SITE_IDENTITY.siteShortName })).toBeVisible();
    for (const id of ['login-main', 'login-footer']) {
      expect(screen.getByTestId(id)).not.toHaveAttribute('inert');
      expect(screen.getByTestId(id)).not.toHaveAttribute('aria-hidden');
    }
    expect(screen.getByRole('textbox', { name: '아이디' })).toHaveFocus();
  });

  it('allows Tab to leave the login form for the public footer', async () => {
    const user = userEvent.setup();
    render(<><LoginPage /><a href="/help">공개 도움말</a></>);
    screen.getByRole('button', { name: /로그인/ }).focus();
    await user.tab();
    expect(screen.getByRole('link', { name: '공개 도움말' })).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: /로그인/ })).toHaveFocus();
  });

  it('announces submission progress and makes the covered form inert', async () => {
    vi.stubEnv('NEXT_PUBLIC_ENABLE_I18N', 'true');
    mockLogin.mockImplementationOnce(() => new Promise(() => undefined));
    render(<LoginPage />);
    const localeButtons = within(screen.getByRole('group', { name: '언어' })).getAllByRole('button');
    for (const button of localeButtons) expect(button.closest('[inert]')).toBeNull();

    fireEvent.change(screen.getByRole('textbox', { name: '아이디' }), { target: { value: 'testuser' } });
    fireEvent.change(screen.getByLabelText('비밀번호'), { target: { value: 'password123' } });
    fireEvent.click(screen.getByRole('button', { name: /로그인/ }));

    const progress = await screen.findByRole('status');
    const form = progress.closest('[data-login-card]')?.querySelector('form');
    expect(progress).toHaveTextContent('로그인 정보를 확인하는 중');
    expect(progress).toHaveFocus();
    expect(form).toHaveAttribute('inert');
    expect(form).toHaveAttribute('aria-hidden', 'true');
    // 언어 선택기도 덮개 아래에 있다 — Tab 초점이 덮개 밑으로 숨지 않게 함께 잠긴다.
    expect(localeButtons).toHaveLength(2);
    for (const button of localeButtons) expect(button.closest('[inert]')).not.toBeNull();
  });

  function expectNoHiddenAncestor(element: Element, boundary: Element) {
    let current: Element | null = element;
    while (current) {
      expect(current).not.toHaveClass('opacity-0');
      expect(current).not.toHaveClass('invisible');
      expect(current).not.toHaveClass('hidden');
      if (current instanceof HTMLElement) {
        expect(current.style.opacity).not.toBe('0');
        expect(current.style.display).not.toBe('none');
      }
      if (current === boundary) break;
      current = current.parentElement;
    }
  }

  it('[2026-11-14] 카드·제목·입력 칸·로그인 단추는 진입 애니메이션이나 opacity-0 없이 처음부터 보인다 — 첫 화면(LCP)이 JS 를 기다리지 않게', async () => {
    const { container } = render(<LoginPage />);

    const card = container.querySelector('[data-login-card]');
    expect(card).toBeInTheDocument();
    const heading = screen.getByRole('heading', { level: 1 });
    const idInput = screen.getByRole('textbox', { name: '아이디' });
    const passwordInput = screen.getByLabelText('비밀번호');
    const submitButton = screen.getByRole('button', { name: /로그인/i });

    for (const target of [card!, heading, idInput, passwordInput, submitButton]) {
      expectNoHiddenAncestor(target, container);
      expect(target).toBeVisible();
    }
  });

  it('로그인 카드·입력·라벨은 공용 Card·Input·Label 의 기본 면·경계·곡률·그림자를 덮어쓰지 않는다', () => {
    const { container } = render(<LoginPage />);

    // 같은 축의 클래스를 덧붙이면 cn(twMerge)이 공용 기본 클래스를 지운다 — 기본 클래스가 남아 있는지로 본다.
    const card = container.querySelector('[data-login-card]');
    expect(card).toHaveClass('bg-card', 'border', 'rounded-[var(--radius)]', 'shadow-sm');

    for (const input of [screen.getByRole('textbox', { name: '아이디' }), screen.getByLabelText('비밀번호')]) {
      expect(input).toHaveClass('bg-transparent', 'rounded-md', 'shadow-xs', 'transition-[color,box-shadow]');
    }

    for (const label of [container.querySelector('label[for="id"]'), container.querySelector('label[for="password"]')]) {
      expect(label).toHaveClass('font-medium');
      expect(label).not.toHaveClass('tracking-tight');
      expect(label).not.toHaveClass('text-muted-foreground');
      expect(label).not.toHaveClass('ml-1');
    }
  });

  it('로그인 단추는 호버·누름 때 크기·위치·그림자를 바꾸지 않고 색만 바꾼다', () => {
    render(<LoginPage />);
    const submitButton = screen.getByRole('button', { name: /로그인/ });
    const motionTokens = (element: Element) =>
      element.className.split(/\s+/).filter((token) => /(?:^|:)-?(?:scale|translate-[xy])-|^shadow-(?:lg|xl|2xl)$/.test(token));

    expect(motionTokens(submitButton)).toEqual([]);
    expect(submitButton).toHaveClass('transition-colors');
    expect(submitButton).not.toHaveClass('transition-all');
    expect(motionTokens(within(submitButton).getByTestId('icon-login'))).toEqual([]);
  });

  it('LoginClient 는 framer-motion 런타임 진입 애니메이션에 의존하지 않는다', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const source = fs.readFileSync(path.resolve(process.cwd(), 'src/app/login/LoginClient.tsx'), 'utf8');
    expect(source).not.toContain('framer-motion');
  });

  /*
    [2026-09-12] 안전 착지가 '/admin/work-hub' 에서 '/' 로 바뀌었다 — 워크허브는 demo pack 소유라
    파생 제품(core·collaboration)에서 제거되고, 그 값이면 **로그인 착지부터 404** 였다.

    ⚠ 이 표가 보는 것은 목적지 문자열이 아니라 **외부 출처·CRLF·traversal 을 거부하고 안전 착지로
      떨어진다**는 성질이다. 그 성질은 무변경이며, 마지막 행은 정상 내부 경로가 그대로 통과하는지를
      보는 대조군이라 목적지가 바뀌어도 값이 유지된다(있는 그대로의 경로를 돌려줘야 한다).
  */
  const SAFE_LANDING = '/';

  it.each([
    ['https://evil.example/path', SAFE_LANDING],
    ['//evil.example/path', SAFE_LANDING],
    ['/\\evil.example/path', SAFE_LANDING],
    ['/%0A/evil.example', SAFE_LANDING],
    ['/%0D/evil.example', SAFE_LANDING],
    ['/%09/evil.example', SAFE_LANDING],
    ['/\n/evil.example', SAFE_LANDING],
    ['/\r/evil.example', SAFE_LANDING],
    ['/\t/evil.example', SAFE_LANDING],
    ['/%2e%2e//evil.example', SAFE_LANDING],
    ['/.%2e//evil.example', SAFE_LANDING],
    ['/a/..//evil.example', SAFE_LANDING],
    // 화면이 아닌 서버 경로로는 보내지 않는다 — 대소문자·인코딩·점 경로로 바꿔 써도 같다.
    ['/api', SAFE_LANDING],
    ['/api/v1/files/1', SAFE_LANDING],
    ['/API/v1/files/1', SAFE_LANDING],
    ['/%61pi/v1/files/1', SAFE_LANDING],
    ['/a/%2e%2e/api/v1/files/1', SAFE_LANDING],
    ['/api%2Fv1/files/1', SAFE_LANDING],
    ['/ws', SAFE_LANDING],
    ['/ws/info', SAFE_LANDING],
    ['/actuator', SAFE_LANDING],
    ['/actuator/health', SAFE_LANDING],
    // Next 는 /_next/data 요청을 원래 경로로 풀어 서버로 넘길 수 있다. `_` 로 시작하는 화면은 없다.
    ['/_next/data/build/api/v1/files/1.json', SAFE_LANDING],
    ['/__edge/health', SAFE_LANDING],
    ['/%zz', SAFE_LANDING],
    // 앞 글자만 같은 화면 경로는 그대로 되살린다.
    ['/approvals', '/approvals'],
    ['/apis-guide', '/apis-guide'],
    // [2026-10-01 결정 17] 자리를 가리키는 구조 키만 형식을 맞춰 되살린다. fragment 와 자유 입력은 버린다.
    ['/admin/work-hub?tab=my#pending', '/admin/work-hub?tab=my'],
    ['/admin/community/boards/select-board-list?bbsId=B1&searchWrd=%ED%99%8D', '/admin/community/boards/select-board-list?bbsId=B1'],
    ['/admin/work-hub?tab=%ED%99%8D', '/admin/work-hub'],
    // 자료 번호가 든 경로는 그대로 되살린다 — 세션이 끊긴 사람이 보던 문서로 돌아간다.
    ['/documents/123', '/documents/123'],
    // 로그인 화면을 겹쳐 가리켜도 안쪽 redirect 를 버려 되풀이되지 않는다.
    ['/login?redirect=%2Flogin', '/login'],
  ])('only accepts a canonical same-origin redirect path: %j', (rawRedirect, expected) => {
    expect(resolveInternalRedirect(rawRedirect)).toBe(expected);
  });
});

/**
 * 세션 만료 안내 (PD-UX-002 Q4).
 *
 * 종전에는 `?expired=true` 를 **쓰기만 하고 아무도 읽지 않았다** — producer 7곳(API 401 처리기,
 * 만료 경고 모달, 서버 컴포넌트 리다이렉트 5)에 consumer 0. 같은 URL 의 `redirect` 는 읽으므로
 * 사용자는 원래 자리로 되돌아가긴 해도 왜 로그인 화면인지는 듣지 못했다.
 *
 * ⚠ 이 테스트가 red 인데 안내 문구를 지워 통과시키는 것은 수정이 아니다. producer 7곳을 함께
 *   걷어내야 '쓰고 안 읽는' 상태로 되돌아가지 않는다.
 */
describe('세션 만료 안내', () => {
  // 위 describe 의 beforeEach 는 이 블록에 적용되지 않는다. 없으면 앞 테스트가 넣은 expired 값이
  // 그대로 새어 들어와 '파라미터가 없을 때' 를 시험할 수 없다(실제로 그렇게 red 가 났다).
  beforeEach(() => {
    vi.clearAllMocks();
    mockSearchParams.clear();
    mockSearchParams.set('redirect', '/admin/work-hub');
  });

  it('expired=true 는 종료 원인을 단정하지 않고 재로그인을 안내한다', async () => {
    mockSearchParams.set('expired', 'true');

    await act(async () => { render(<LoginPage />); });

    const banner = screen.getByTestId('login-session-expired');
    expect(banner).toHaveTextContent('세션이 종료되었습니다. 다시 로그인해 주세요.');
    expect(banner).not.toHaveTextContent('만료');
    expect(banner).not.toHaveTextContent('다른 곳');
    expect(banner).toHaveClass('text-secondary-foreground');
    expect(banner).not.toHaveClass('text-secondary');
    // 진입 초점은 아이디 칸이다 — 처음부터 있는 status 는 낭독되지 않을 수 있어 그 칸의 설명으로 잇는다.
    expect(screen.getByRole('textbox', { name: '아이디' })).toHaveAccessibleDescription(/세션/);
  });

  it('expired=replaced 로 들어오면 다른 곳 로그인으로 종료됐다는 사유를 말한다', async () => {
    mockSearchParams.set('expired', 'replaced');

    await act(async () => { render(<LoginPage />); });

    const banner = screen.getByTestId('login-session-expired');
    expect(banner.querySelector('strong')).toHaveTextContent('다른 곳에서 같은 계정으로 로그인했습니다');
    expect(banner).toHaveTextContent('이 기기의 세션이 종료되었습니다. 계속하려면 다시 로그인해 주세요.');
    expect(screen.getByRole('textbox', { name: '아이디' })).toHaveAccessibleDescription(/다른 곳에서 같은 계정으로 로그인했습니다/);
    expect(banner).toHaveAttribute('role', 'status');
    expect(screen.getByRole('textbox', { name: '아이디' })).toHaveAccessibleDescription(/세션/);
  });

  it('만료 안내와 아이디 검증 오류는 서로 덮지 않고 함께 아이디 칸의 설명이 된다', async () => {
    mockSearchParams.set('expired', 'true');

    await act(async () => { render(<LoginPage />); });
    const idInput = screen.getByRole('textbox', { name: '아이디' });
    fireEvent.click(screen.getByRole('button', { name: /로그인/ }));

    await screen.findByText('아이디를 입력해 주세요.');
    expect(screen.getByTestId('login-session-expired')).toBeInTheDocument();
    expect(idInput).toHaveAccessibleDescription(/아이디를 입력해 주세요\./);
    expect(idInput).toHaveAccessibleDescription(/세션/);
  });

  it('만료 파라미터가 없고 안내도 없으면 아이디 칸에 빈 설명 연결을 남기지 않는다', async () => {
    forgetShownSignOutNotices();
    await act(async () => { render(<LoginPage />); });

    expect(screen.getByRole('textbox', { name: '아이디' })).not.toHaveAttribute('aria-describedby');
  });

  it('[2026-11-25] 세션이 끝나며 보내지 못한 일의 안내를 한 번 보이고 지운다', async () => {
    rememberSignOutNotice('signOut.unsentApprovals', { count: 1 });

    await act(async () => { render(<LoginPage />); });

    expect(screen.getByTestId('login-sign-out-notices')).toHaveTextContent('보내지 못한 승인이 1건');
    expect(screen.getByRole('textbox', { name: '아이디' })).toHaveAccessibleDescription(/보내지 못한 승인이 1건/);
    expect(takeSignOutNotices()).toEqual([]);
    forgetShownSignOutNotices();
  });

  it('[ADR-0063] 카탈로그에 없는 안내 키만 남았으면 빈 상태 영역도 그리지 않는다', async () => {
    forgetShownSignOutNotices();
    window.sessionStorage.setItem('egov.sign-out-notices.v2', JSON.stringify([{ key: 'signOut.future', values: { count: 1 } }]));
    try {
      await act(async () => { render(<LoginPage />); });

      expect(screen.queryByTestId('login-sign-out-notices')).toBeNull();
    } finally {
      // 꺼내 고정한 안내가 다음 시험의 로그인 화면으로 넘어가지 않게 한다.
      forgetShownSignOutNotices();
    }
  });

  it('만료 파라미터가 없으면 안내하지 않는다 — 평상시 로그인은 사고가 아니다', async () => {
    await act(async () => { render(<LoginPage />); });

    expect(screen.queryByTestId('login-session-expired')).toBeNull();
  });

  it("'true' 가 아닌 값은 만료로 읽지 않는다", async () => {
    // 존재만 보면 `?expired=false` 도 만료로 읽힌다.
    mockSearchParams.set('expired', 'false');

    await act(async () => { render(<LoginPage />); });

    expect(screen.queryByTestId('login-session-expired')).toBeNull();
  });

  it('보조기술에 알리되 첫 탐색을 끊지 않는다 — status(polite) 이고 alert 가 아니다', async () => {
    mockSearchParams.set('expired', 'true');

    await act(async () => { render(<LoginPage />); });

    const notice = screen.getByTestId('login-session-expired');
    expect(notice).toHaveAttribute('role', 'status');
    // role="alert" 는 assertive 를 함의한다. 진입 시점에 이미 있는 정보라 그렇게 끊을 이유가 없다.
    expect(notice.getAttribute('role')).not.toBe('alert');
  });

  it('제출 오류가 나면 더 구체적인 그쪽이 이긴다 — 두 문구를 겹쳐 쌓지 않는다', async () => {
    mockSearchParams.set('expired', 'true');
    mockLogin.mockRejectedValueOnce(new Error('bad credentials'));

    await act(async () => { render(<LoginPage />); });

    fireEvent.change(screen.getByRole('textbox', { name: '아이디' }), { target: { value: 'tester' } });
    fireEvent.change(screen.getByLabelText('비밀번호'), { target: { value: 'pw123456!' } });
    fireEvent.click(screen.getByRole('button', { name: /로그인/ }));

    await waitFor(() => { expect(screen.getByTestId('login-error')).toBeInTheDocument(); });
    expect(screen.queryByTestId('login-session-expired')).toBeNull();
  });

  /*
   * [2026-09-23 ZAP 10024] method 를 빼면 HTML 기본값이 GET 이라, 하이드레이션 전에 제출되면
   * 아이디·비밀번호가 주소창과 접근 로그에 실린다. 주간 스캔이 실제로 그 URL 을 만들어 냈다.
   * 소스 단언인 이유: jsdom 은 method 기본값을 'get' 으로 채워 주므로 렌더 결과만 보면
   * "명시했는데 지워진 것" 과 "원래 없던 것" 이 구분되지 않는다.
   */
  it('로그인 폼이 POST 로 제출된다', () => {
    const source = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), '..', 'LoginClient.tsx'),
      'utf8',
    );
    const formTag = source.match(/<form[\s\S]*?>/)?.[0] ?? '';
    expect(formTag, '로그인 폼 여는 태그를 찾지 못했습니다 — 추출이 깨지면 이 계약은 vacuous 합니다')
      .toContain('onSubmit');
    expect(
      formTag,
      'method 가 없으면 HTML 기본값 GET 이라 하이드레이션 전 제출이 자격증명을 URL 에 싣습니다',
    ).toContain('method="post"');
  });

});
