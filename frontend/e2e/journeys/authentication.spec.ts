import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createVisualAdmin } from '../fixtures/visual-admin';
import { getAdminBearerToken } from '../utils/admin-token';
import { request as playwrightRequest, type APIRequestContext, type BrowserContext, type Locator, type Page, type Request as PlaywrightRequest, type Response as PlaywrightResponse } from '@playwright/test';
import { expect, test as browserTest } from '../fixtures/browser-test';
import { anonymousCsrfRequestState } from '../fixtures/csrf';
import { SITE_IDENTITY } from '../../src/config/site-identity';

type SessionCookie = Parameters<BrowserContext['addCookies']>[0][number];

// UI 재로그인과 비밀번호 실패 횟수가 다른 worker의 공용 세션에 영향을 주지 않도록 한다.
const test = browserTest.extend<{ loginActor: Awaited<ReturnType<typeof createVisualAdmin>> }>({
    loginActor: async ({ request, baseURL }, use) => {
        if (!baseURL) throw new Error('The verified browser base URL is required.');
        const actor = await createVisualAdmin(request, baseURL);
        try {
            await expectAccessTokenStatus(baseURL, actor.authorization, 200);
            await use(actor);
        } finally {
            await actor.dispose();
        }
    },
});

/**
 * 같은 탭의 세션 쿠키를 빈 틈 없이 다른 계정으로 바꾼다. 끝난 뒤의 쿠키 집합은 `clearCookies()` → `addCookies()` 와 같다.
 *
 * [2026-10-18 CI 39135731869] 지운 뒤 넣는 사이 6ms 동안 화면의 알림 조회가 쿠키 없이 나가 401 → 재발급 401 →
 * `/login?expired=true` 로 이동했고, 뒤이은 Ctrl+K 의 `/menus/head` 를 기다리던 단언이 180초 시간 초과했다.
 * 같은 이름·도메인·경로의 쿠키는 덮어써 언제나 유효한 한 계정의 토큰이 실리게 하고, 새 집합에 없는 쿠키만 그 뒤에 지운다.
 */
async function replaceSessionCookies(context: BrowserContext, cookies: SessionCookie[]): Promise<void> {
    await context.addCookies(cookies);
    const kept = new Set(cookies.map(cookie => `${cookie.name}\u0000${cookie.domain}\u0000${cookie.path}`));
    for (const cookie of await context.cookies()) {
        if (!kept.has(`${cookie.name}\u0000${cookie.domain}\u0000${cookie.path}`)) {
            await context.clearCookies({ name: cookie.name, domain: cookie.domain, path: cookie.path });
        }
    }
}

/** JWT 의 발급 시각(초)이 지날 때까지 기다린다 — 같은 초의 로그아웃은 그 토큰을 남기는 경계다(JwtTokenProvider). */
async function waitPastIssuedSecond(authorization: string) {
    const payload = authorization.replace(/^Bearer /, '').split('.')[1] ?? '';
    const issuedAt = Number(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')).iat);
    if (!Number.isFinite(issuedAt)) throw new Error('The access token has no issued-at claim.');
    while (Date.now() < (issuedAt + 1) * 1000) {
        await new Promise(resolve => setTimeout(resolve, 100));
    }
}

/**
 * 로그아웃 단추를 누르고 화면 서버의 로그아웃 응답까지 기다린다. 그 응답은 백엔드 로그아웃이 끝난 뒤에 온다(api/auth/logout/route.ts).
 *
 * [2026-11-03 Oracle 대표 E2E] 화면은 로그아웃 요청을 기다리지 않고 먼저 /login 으로 보낸다(AuthContext.logout).
 * 주소만 보고 이전 토큰을 물으면 서버가 로그아웃을 커밋하기 전이라 200 이 돌아올 수 있다 — 로그아웃 POST 가 333ms 걸리는 동안
 * 토큰 확인이 먼저 나가 'User Profile and Logout' 이 1건 실패했다.
 */
async function clickLogoutAndAwaitServer(page: Page, logoutButton: Locator) {
    const [logoutResponse] = await Promise.all([
        page.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/logout'
            && response.request().method() === 'POST', { timeout: 15000 }),
        logoutButton.click(),
    ]);
    expect(logoutResponse.status(), '화면 서버의 로그아웃 요청이 끝나야 한다').toBe(200);
    // HTTP 200 은 세 결과(confirmed·unconfirmed·not-requested)에 공통이다 — 평소의 로그아웃은 백엔드가 확인한 것까지 본다.
    expect((await logoutResponse.json())?.data?.serverLogout, '백엔드 로그아웃이 확인돼야 한다').toBe('confirmed');
}

/**
 * 로그아웃이나 재로그인 전의 access token 으로 보호 API의 세션 판정을 확인한다.
 * 쿠키 없는 새 요청 문맥을 쓴다 — 화면 서버 프록시는 accessToken 쿠키가 있으면 Authorization 을 그 값으로 바꾼다.
 */
async function expectAccessTokenStatus(baseURL: string | undefined, authorization: { Authorization: string }, status: 200 | 401) {
    if (!baseURL) throw new Error('The verified browser base URL is required.');
    const isolated = await playwrightRequest.newContext({ baseURL, ...anonymousCsrfRequestState(baseURL) });
    try {
        const response = await isolated.get('/api/v1/auth/me', { headers: authorization });
        expect(response.status(), '기존 세션으로 보호 API 접근').toBe(status);
    } finally {
        await isolated.dispose();
    }
}
test.describe('공통 셸과 인증', () => {
    test.describe('Core Base (Auth & Dashboard)', () => {
        // [2026-10-18] 로그아웃은 그 사용자의 모든 access token 을 서버에서 끊는다(최종로그아웃일시, V2_131).
        //   공유 storageState(admin.json·user.json)로 로그아웃하면 같은 계정을 쓰는 다른 테스트·worker 의 세션이 함께 죽으므로
        //   두 로그아웃 테스트는 이 테스트만의 일회용 주체로 로그인한다. 테스트 제목과 단계는 그대로다.
        test.describe('Dashboard Integrity (Session Preserved)', () => {
            test('Logout Redirection and Session Cleanup', async ({ actorPage, request, baseURL }) => {
                if (!baseURL) throw new Error('The verified browser base URL is required.');
                const fixture = await createVisualAdmin(request, baseURL);
                try {
                    const { page, context, guard } = await actorPage({ storageState: fixture.storageState });
                    guard.expectErrors([{
                            id: 'E2E-CORE-LOGOUT-ME-401',
                            specScope: 'authentication.spec.ts :: Logout Redirection and Session Cleanup',
                            channel: 'response',
                            urlPattern: /\/api\/v1\/auth\/me(?:\?|$)/,
                            messagePattern: null,
                            method: 'GET',
                            status: 401,
                            minOccurrences: 0,
                            maxOccurrences: 2,
                            reason: '로그아웃 후 보호 경로 재진입 시 /login 으로 튕겨나와 세션 유무를 확인하는 요청이다.',
                            expiresAt: '2026-12-31',
                        }]);
                    // CI 41282070271: 로그아웃은 진행 중인 이전 계정 조회를 취소한다. 초기 셸 조회를 끝낸 뒤 세션 종료를 검사한다.
                    const [bookmarkStatus] = await Promise.all([
                        page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/menus/bookmarks/status'
                            && response.request().method() === 'GET'),
                        page.goto('/admin'),
                    ]);
                    expect(bookmarkStatus.status(), '초기 즐겨찾기 상태 조회가 성공해야 한다').toBe(200);
                    expect(await bookmarkStatus.finished(), '로그아웃 전에 초기 즐겨찾기 조회가 완료되어야 한다').toBeNull();
                    // 로그아웃 시각은 초로 내려 발급 시각과 비교한다 — 같은 초에 발급된 토큰은 남는다(재로그인 보호 경계).
                    //   서버 무효화를 결정적으로 보려고 이 토큰의 발급 초가 지난 뒤에 로그아웃한다.
                    await waitPastIssuedSecond(fixture.authorization.Authorization);
                    console.log('>>> Step 1: Triggering User Menu');
                    const profileTrigger = page.locator('button[aria-label$="사용자 계정 메뉴"]').first();
                    await expect(profileTrigger).toBeVisible({ timeout: 15000 });
                    await profileTrigger.click();
                    console.log('>>> Step 2: Logout Action');
                    const logoutButton = page.getByRole('button', { name: /로그아웃|Logout/i });
                    await expect(logoutButton).toBeVisible();
                    await clickLogoutAndAwaitServer(page, logoutButton);
                    console.log('>>> Step 3: Redirection Check');
                    await expect(page).toHaveURL(/\/login/, { timeout: 15000 });
                    console.log('>>> Step 4: 세션 쿠키가 실제로 소멸했는지');
                    // 쿠키는 응답 처리 순서상 리다이렉트 직후 잠깐 남아 있을 수 있으므로 수렴을 기다린다.
                    await expect
                        .poll(async () => {
                        const cookies = await context.cookies();
                        return cookies.find((c) => c.name === 'accessToken')?.value ?? '';
                    }, { timeout: 10000, message: '로그아웃 후에도 accessToken 쿠키가 살아 있다' })
                        .toBe('');
                    console.log('>>> Step 5: 보호 경로 재진입이 차단되는지 (뒤로가기·URL 직접입력 재사용 방어)');
                    // 쿠키가 지워졌다면 미들웨어가 유효 토큰을 찾지 못해 /login 으로 되돌려야 한다.
                    await page.goto('/admin/work-hub');
                    await expect(page, '로그아웃 뒤에도 보호 경로에 진입할 수 있다 — 세션이 살아 있다')
                        .toHaveURL(/\/login/, { timeout: 15000 });
                    console.log('>>> Step 6: 로그아웃 전에 받은 access token 이 서버에서도 끊겼는지');
                    // 브라우저 쿠키가 지워져도 토큰 원문을 가진 다른 곳(복사된 토큰·다른 탭)은 만료까지 쓸 수 있었다.
                    await expectAccessTokenStatus(baseURL, fixture.authorization, 401);
                } finally {
                    await fixture.dispose();
                }
            });
        });
        test.describe('User Portal Integrity (Session Preserved)', () => {
            test('User Profile and Logout', async ({ actorPage, request, baseURL }) => {
                if (!baseURL) throw new Error('The verified browser base URL is required.');
                const fixture = await createVisualAdmin(request, baseURL, { group: 'ROLE_USER' });
                try {
                    const { page, guard } = await actorPage({ storageState: fixture.storageState });
                    guard.expectErrors([{
                            id: 'E2E-PORTAL-LOGOUT-ME-401',
                            specScope: 'authentication.spec.ts :: User Profile and Logout',
                            channel: 'response',
                            urlPattern: /\/api\/v1\/auth\/me(?:\?|$)/,
                            messagePattern: null,
                            method: 'GET',
                            status: 401,
                            minOccurrences: 0,
                            maxOccurrences: 2,
                            reason: '로그아웃 뒤 도착한 로그인 화면이 세션 유무를 확인하는 요청이다.',
                            expiresAt: '2026-12-31',
                        }]);
                    console.log('>>> Navigating to User Portal Home');
                    // 일반 사용자도 같은 셸 조회를 끝낸 뒤 로그아웃해야 의도적인 요청 취소와 경쟁하지 않는다.
                    const [bookmarkStatus] = await Promise.all([
                        page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/menus/bookmarks/status'
                            && response.request().method() === 'GET'),
                        page.goto('/'),
                    ]);
                    expect(bookmarkStatus.status(), '초기 즐겨찾기 상태 조회가 성공해야 한다').toBe(200);
                    expect(await bookmarkStatus.finished(), '로그아웃 전에 초기 즐겨찾기 조회가 완료되어야 한다').toBeNull();
                    await waitPastIssuedSecond(fixture.authorization.Authorization);
                    // [E2E 감사 B] isVisible 가드 제거 — 프로필 버튼이 없으면 실패시키고, 제목이 약속한 '로그아웃'을 실제 수행한다.
                    // (과거: 유일한 expect가 가드 안에 있어 버튼 부재 시 무단언 통과, 존재 시 가드 조건과 동일한 tautology였음)
                    console.log('>>> Step 1: Opening User Account Menu');
                    // 공유 헤더(header.tsx)의 계정 버튼 aria-label — 관리자 로그아웃 테스트와 동일 셀렉터로 정합.
                    const profileButton = page.locator('button[aria-label$="사용자 계정 메뉴"]').first();
                    await expect(profileButton).toBeVisible({ timeout: 15000 });
                    await profileButton.click();
                    console.log('>>> Step 2: Logout Action');
                    const logoutButton = page.getByRole('button', { name: /로그아웃|Logout/i }).first();
                    await expect(logoutButton).toBeVisible({ timeout: 10000 });
                    await clickLogoutAndAwaitServer(page, logoutButton);
                    console.log('>>> Step 3: Redirect to Login');
                    await expect(page).toHaveURL(/\/login/, { timeout: 15000 });
                    await expectAccessTokenStatus(baseURL, fixture.authorization, 401);
                } finally {
                    await fixture.dispose();
                }
            });
        });
    });
});
test.describe('세션과 전역 탐색', () => {
    test.describe('Common Security & UI Validation', () => {
        test.use({ storageState: 'playwright/.auth/admin.json' });
        test('Session Integrity: Handling Token Clearance', async ({ page, context, consoleGuard }) => {
            // [2026-08-19 정정] 종전 주석은 "알림·재발급 오류는 이 계약에 필요하지 않으므로 발생하면
            //   독립 결함으로 실패한다"였다. 그러나 이 테스트는 쿠키만 지우고 페이지는 마운트된 채로 두므로,
            //   그 401들은 부산물이 아니라 **복구 경로 자체의 인과 사슬**이다:
            //     살아있는 useNotifications 폴링이 401 → 인터셉터가 /api/auth/reissue 시도 → 401
            //     → client.ts 가 /login?expired=true 로 이동 → 로그인 화면이 /auth/me 로 세션 확인 → 401
            //   즉 이 401들이 없으면 앱은 세션 소실을 감지하지도, 로그인으로 보내지도 못한다.
            //   광역 무시로 되돌리지 않고 이 테스트 범위에서 endpoint·method·status·횟수를 못박아
            //   401 폭주 같은 회귀는 계속 잡히게 한다.
            const sessionLossProbe = (id: string, urlPattern: RegExp, method: string, maxOccurrences: number, reason: string) => ({
                id,
                specScope: 'authentication.spec.ts :: Session Integrity: Handling Token Clearance',
                channel: 'response' as const,
                urlPattern,
                messagePattern: null,
                method,
                status: 401,
                minOccurrences: 0,
                maxOccurrences,
                reason,
                expiresAt: '2026-12-31',
            });
            consoleGuard.expectErrors([
                sessionLossProbe('E2E-SESSION-CLEARED-NOTIFICATIONS-401', /\/api\/v1\/notifications(?:\?|$)/, 'GET', 3, '마운트된 알림 폴링이 세션 소실을 발견하는 지점이다.'),
                sessionLossProbe('E2E-SESSION-CLEARED-UNREAD-COUNT-401', /\/api\/v1\/notifications\/unread-count(?:\?|$)/, 'GET', 3, '알림 폴링과 같은 회차에 나가는 미읽음 수 조회다.'),
                sessionLossProbe('E2E-SESSION-CLEARED-REISSUE-401', /\/api\/auth\/reissue(?:\?|$)/, 'POST', 2, 'refreshToken 도 지워졌으므로 설계된 재발급 시도가 정상 실패한다.'),
                sessionLossProbe('E2E-SESSION-CLEARED-ME-401', /\/api\/v1\/auth\/me(?:\?|$)/, 'GET', 2, '재발급 실패로 도착한 로그인 화면의 세션 확인 요청이다.'),
                // SockJS 는 WebSocket 이 막히면 xhr_streaming/xhr_send 로 폴백해 계속 재시도한다.
                // 쿠키가 지워졌으므로 그 전송도 401 이며, 이는 콘솔 채널 항목과 같은 사슬의
                // **응답 채널** 표현이다. 재시도 횟수가 타이밍에 좌우돼 간헐적으로만 관측된다
                // (CI run 32283793284 shard 2 에서 이 항목 부재로 red).
                sessionLossProbe('E2E-SESSION-CLEARED-SOCKJS-401', /\/ws\//, 'POST', 5, '세션 소실 후 SockJS 폴백 전송이 인증 거부되는 지점이다.'),
                // SockJS 는 폴백 전송을 붙이기 전에 GET /ws/info 로 전송 능력부터 조회한다.
                // 쿠키 소실 뒤 재연결은 이 handshake 에서 시작하므로 위 POST 폴백과 같은 사슬의
                // 첫 요청이며, 쿠키 삭제와 로그인 리다이렉트 사이 창에 재연결이 걸릴 때만
                // 간헐 관측된다 (CI run 32573925248 shard 2 에서 이 항목 부재로 red — 위
                // POST 전용 항목이 GET 을 소비하지 못했다).
                sessionLossProbe('E2E-SESSION-CLEARED-SOCKJS-INFO-401', /\/ws\/info(?:\?|$)/, 'GET', 2, '세션 소실 후 SockJS 재연결 handshake(transport 조회)가 인증 거부되는 지점이다.'),
                // 이 테스트는 board-masters 화면을 마운트한 채 쿠키를 지운다. 그 화면 자신의 목록
                // 재조회(focus/refetch)가 리다이렉트 이전 창에 걸리면 401 이 되며, 이 역시 위 알림·
                // 재발급과 같은 "마운트된 페이지가 세션 소실을 발견하는 사슬"이다 (CI run 32616382252
                // attempt 1·2 연속 재현 — 이 항목 부재로 red).
                sessionLossProbe('E2E-SESSION-CLEARED-PAGE-DATA-401', /\/api\/v1\/admin\/system\/board-masters(?:\?|$)/, 'GET', 2, '쿠키 삭제 후 마운트된 board-masters 화면의 목록 재조회가 정상적으로 인증 거부되는 지점이다.'),
                {
                    id: 'E2E-SESSION-CLEARED-WS-ERROR',
                    specScope: 'authentication.spec.ts :: Session Integrity: Handling Token Clearance',
                    channel: 'console' as const,
                    urlPattern: null,
                    messagePattern: /HTTP Authentication failed|WebSocket connection to.*failed/,
                    method: null,
                    status: null,
                    minOccurrences: 0,
                    maxOccurrences: 3,
                    reason: '토큰 삭제 후 SockJS WebSocket 연결이 인증 거부되는 콘솔 에러다.',
                    expiresAt: '2026-12-31',
                },
                {
                    id: 'E2E-SESSION-CLEARED-NOTIF-CONSOLE-ERROR',
                    specScope: 'authentication.spec.ts :: Session Integrity: Handling Token Clearance',
                    channel: 'console' as const,
                    urlPattern: null,
                    messagePattern: /Failed to fetch notifications.*유효하지 않은 토큰입니다/,
                    method: null,
                    status: null,
                    minOccurrences: 0,
                    maxOccurrences: 3,
                    reason: '토큰 삭제 후 알림 폴링 실패 시 콘솔에 로깅되는 에러다.',
                    expiresAt: '2026-12-31',
                },
            ]);
            console.log('>>> Step 1: Navigating to a protected admin page');
            const authenticatedMenus = page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/menus/head'
                && response.request().method() === 'GET'
                && response.status() === 200);
            await page.goto('/admin/community/boards/master');
            await expect(page).toHaveURL(/.*master/);
            // main CI 34477985094: URL 도착 직후 쿠키를 지우면 첫 메뉴 조회가 hydration 뒤 401이 된다.
            await expect(page.getByRole('button', { name: /사용자 계정 메뉴$/ })).toBeVisible();
            await expect(page.getByRole('navigation', { name: '서비스 영역', exact: true }).getByRole('link').first()).toBeVisible();
            await expect(page.getByRole('heading', { name: '게시판 관리', exact: true })).toBeVisible();
            // SSR initialData가 메뉴 조회를 생략해도 실제 인증 상태를 확인할 수 있도록 같은 출처로 조회한다.
            const menuStatus = await page.evaluate(async () => (await fetch('/api/v1/menus/head', {
                credentials: 'same-origin', cache: 'no-store',
            })).status);
            expect(menuStatus, '세션 소실 전 메뉴 조회는 인증된 상태로 성공해야 한다').toBe(200);
            await authenticatedMenus;
            console.log('>>> Step 2: Clearing cookies and localStorage to simulate session expiration');
            // CI 34315391348 trace: 쿠키 삭제 뒤 GET /ws/083/zwtnev2m/eventsource가 401이고
            // 로그인 화면에는 정상 도착했다. 인증된 진입 후에만 이 세션 소실 응답 1회를 검증한다.
            consoleGuard.expectErrors([
                sessionLossProbe('E2E-SESSION-CLEARED-SOCKJS-EVENTSOURCE-401', /\/ws\/[0-9]{3}\/[A-Za-z0-9_-]+\/eventsource(?:\?|$)/, 'GET', 1, '쿠키 삭제 뒤 SockJS EventSource 전송도 인증 거부되어야 한다.'),
            ]);
            await context.clearCookies();
            await page.evaluate(() => localStorage.clear());
            const deniedEventSource = await context.request.get('/ws/000/expired0/eventsource');
            expect(deniedEventSource.status(), '세션 없는 EventSource 전송은 인증 거부되어야 함').toBe(401);
            console.log('>>> Step 3: Attempting a protected navigation');
            // API 인터셉터와 middleware가 모두 세션 소실을 감지할 수 있어 보호 경로 탐색은 다른
            // 로그인 탐색에 의해 중단될 수 있다. 시작한 탐색의 기대 중단만 허용하고, 특정 navigation의
            // load-state가 아니라 사용자가 최종적으로 도착한 URL과 로그인 화면을 검증한다.
            await page.goto('/admin/community/boards/master', { waitUntil: 'domcontentloaded' }).catch((error: unknown) => {
                const message = error instanceof Error ? error.message : String(error);
                if (!/net::ERR_ABORTED|interrupted by another navigation/i.test(message))
                    throw error;
            });
            await expect(page).toHaveURL(/\/login(?:\?|$)/, { timeout: 15000 });
            await expect(page.getByRole('heading', { name: SITE_IDENTITY.siteShortName, exact: true })).toBeVisible();
            console.log('>>> Correctly redirected to login after session loss');
        });
    });
});
test.describe('인증 경계', () => {
    // ───────── E0: 로그인 성공(회귀 방어) — 이중 프리픽스 파손(2026-07-17 확증) 재발 차단 ─────────
    // 배경: authService.login 이 baseURL('/api/v1') 전치로 '/api/v1/api/auth/login'(백엔드 401)을 호출해
    //       Next Route Handler(HttpOnly 쿠키 설정)에 도달하지 못하던 P0 회귀가 있었다. 전 티어가 auth.setup.ts
    //       의 백엔드 직결 로그인 storageState 를 재사용해 '성공 UI 로그인' 경로가 무검증이던 것이 원인.
    //       이 테스트는 실 LoginClient→authService→Route Handler 경로를 UI 로 구동해 그 공백을 메운다.
    test.describe('Login success (UI flow — anti-regression for double-prefix)', () => {
        test('valid credentials authenticate via Route Handler and set HttpOnly session cookie', async ({ loginActor, baseURL, page, context, consoleGuard }) => {
            // /login 초기 로드 시 AuthContext가 인증상태 확인차 /auth/me를 호출하는 401 한 건만 허용한다.
            consoleGuard.expectErrors([{
                    id: 'E2E-AUTH-LOGIN-PAGE-ME-401',
                    specScope: 'authentication.spec.ts :: valid credentials authenticate via Route Handler and set HttpOnly session cookie',
                    channel: 'response',
                    urlPattern: /\/api\/v1\/auth\/me(?:\?|$)/,
                    messagePattern: null,
                    method: 'GET',
                    status: 401,
                    maxOccurrences: 1,
                    reason: '비로그인 상태의 로그인 화면이 세션 유무를 확인하는 초기 요청이다.',
                    expiresAt: '2026-12-31',
                }]);
            await page.goto('/login');
            const idInput = page.getByRole('textbox', { name: '아이디', exact: true });
            const passwordInput = page.getByLabel('비밀번호', { exact: true });
            await idInput.fill(loginActor.userId);
            await loginActor.fillPassword(passwordInput);
            // Route Handler(/api/auth/login) 200 을 실제로 관측 — 이중 프리픽스면 이 응답이 오지 않는다.
            const [loginResp] = await Promise.all([
                page.waitForResponse((r) => r.url().includes('/api/auth/login') && r.request().method() === 'POST', { timeout: 20000 }),
                page.locator('button[type="submit"]').click(),
            ]);
            expect(loginResp.status(), 'UI 로그인이 Route Handler 200 을 받지 못함(이중 프리픽스 회귀 의심)').toBe(200);
            await expectAccessTokenStatus(baseURL, loginActor.authorization, 401);
            /*
              인증 성공 시 기본 착지로 이동하고 /login 을 벗어난다.
    
              [2026-09-12] 기본 착지가 `/admin/work-hub` 에서 `/` 로 바뀌었다 — 워크허브는 demo pack
              소유라 파생 제품에서 제거되는데, 그 값이면 **로그인 착지부터 404** 였다.
              그래서 `/admin` 정규식 대신 **기본 착지 자체**를 고정한다. `not.toHaveURL(/login/)` 만
              남기면 어디로 가든 통과하므로 착지 회귀를 못 잡는다.
            */
            // origin 바로 뒤가 끝이어야 한다 — `\/(?:\?.*)?$` 로는 `/admin/` 같은 경로도 통과한다.
            await expect(page).toHaveURL(/^https?:\/\/[^/]+\/(?:\?[^#]*)?(?:#.*)?$/, { timeout: 20000 });
            await expect(page).not.toHaveURL(/\/login/);
            // Route Handler가 accessToken을 제품 쿠키 속성으로 심었는지 확인한다.
            // required CI는 production build/start이므로 Secure도 직접 증명한다. 로컬 next dev의
            // 평문 loopback 예외에서는 Secure를 요구하지 않는다.
            const cookies = await context.cookies();
            const at = cookies.find((c) => c.name === 'accessToken');
            expect(at, 'accessToken 쿠키 미설정').toBeTruthy();
            expect(at?.httpOnly, 'accessToken 이 HttpOnly 가 아님').toBe(true);
            expect(at?.sameSite, 'accessToken 이 SameSite=Strict 가 아님').toBe('Strict');
            expect((await page.request.get('/api/v1/auth/me')).status(), '재로그인한 브라우저의 새 세션').toBe(200);
            if (process.env.CI === 'true') {
                expect(at?.secure, 'production CI의 accessToken 에 Secure가 없음').toBe(true);
            }
        });
    });
    // ───────────────────────── E2: 로그인 실패(잘못된 자격증명) ─────────────────────────
    test.describe('Login failure (negative auth)', () => {
        test('invalid password shows error and does NOT authenticate', async ({ loginActor, baseURL, page, consoleGuard }) => {
            // 초기 세션 확인 401과 의도적으로 잘못 보낸 로그인 401만 허용한다. 인증 거부는 사용자 오류
            // surface로 처리하며 AuthContext/LoginClient가 콘솔에 중복 오류를 남기지 않는 것이 현재 계약이다.
            consoleGuard.expectErrors([
                {
                    id: 'E2E-AUTH-INVALID-PAGE-ME-401',
                    specScope: 'authentication.spec.ts :: invalid password shows error and does NOT authenticate',
                    channel: 'response',
                    urlPattern: /\/api\/v1\/auth\/me(?:\?|$)/,
                    messagePattern: null,
                    method: 'GET',
                    status: 401,
                    maxOccurrences: 1,
                    reason: '비로그인 상태의 로그인 화면이 세션 유무를 확인하는 초기 요청이다.',
                    expiresAt: '2026-12-31',
                },
                {
                    id: 'E2E-AUTH-INVALID-CREDENTIALS-401',
                    specScope: 'authentication.spec.ts :: invalid password shows error and does NOT authenticate',
                    channel: 'response',
                    urlPattern: /\/api\/auth\/login(?:\?|$)/,
                    messagePattern: null,
                    method: 'POST',
                    status: 401,
                    maxOccurrences: 1,
                    reason: '잘못된 비밀번호를 제출해 인증 거부 UI와 접근성 계약을 검증한다.',
                    expiresAt: '2026-12-31',
                },
            ]);
            await page.goto('/login');
            const idInput = page.getByRole('textbox', { name: '아이디', exact: true });
            const passwordInput = page.getByLabel('비밀번호', { exact: true });
            await idInput.fill(loginActor.userId);
            await passwordInput.fill('definitely-wrong-pw-Zz9!');
            await page.locator('button[type="submit"]').click();
            // LoginClient는 실패 시 data-testid="login-error"로 오류를 표시하고 /admin으로 이동하지 않는다.
            const loginError = page.getByTestId('login-error');
            await expect(loginError).toBeVisible({ timeout: 15000 });
            await expect(page).not.toHaveURL(/\/admin/);
            await expect(page).toHaveURL(/\/login/);
            // [W1-24] 오류가 보조기술에 통보되는지 고정한다.
            //   role="alert" 는 aria-live="assertive" 를 함의한다. 이 블록은 조건부 렌더라 노드가 새로
            //   삽입되는 구조이고, 라이브 리전이 없으면 스크린리더에 아무 알림도 가지 않는다.
            await expect(loginError).toHaveAttribute('role', 'alert');
            // [W1-24] 실패 후 포커스가 아이디 입력으로 돌아오는지.
            //   종전에는 '로그인' 버튼에 머물러 키보드 사용자가 재입력 위치를 찾지 못했다.
            await expect(idInput).toBeFocused();
            // [W1-24] 死 컨트롤 2종이 사라졌는지. 특히 '비밀번호 찾기' 는 type 누락으로 form 을 제출해
            //   클릭 시 진짜 로그인 시도가 발사됐다(로그인 로그 오염·잠금 카운터 소모).
            await expect(page.getByText('비밀번호를 잊으셨나요?')).toHaveCount(0);
            await expect(page.locator('#remember')).toHaveCount(0);
            await expectAccessTokenStatus(baseURL, loginActor.authorization, 200);
        });
    });
    // ───────────── E1: 위조 토큰 거부 — 미들웨어 JWT 서명 검증(Web Crypto HMAC) ─────────────
    // Phase 1 하드닝: 미들웨어가 accessToken 의 서명·만료를 실제 검증한다. base64 페이로드만 디코드하던
    // 과거엔 서명 없는 위조 토큰(role=ADMIN·미래 exp)으로 관리자 UI 셸을 열람할 수 있었다 — 이를 차단한다.
    // ───────── 화면 로케일(ADR-0063) — 보이는 선택기·html[lang]·화면 단위 완결성·새로고침 유지 ─────────
    test.describe('Locale (ADR-0063)', () => {
        test('로그인 화면은 영어로 바꿀 수 있고 html lang·문구·검증 안내·새로고침이 함께 따른다', async ({ page, consoleGuard }) => {
            consoleGuard.expectErrors([{
                id: 'E2E-AUTH-LOCALE-PAGE-ME-401',
                specScope: 'authentication.spec.ts :: 로그인 화면은 영어로 바꿀 수 있고 html lang·문구·검증 안내·새로고침이 함께 따른다',
                channel: 'response',
                urlPattern: /\/api\/v1\/auth\/me(?:\?|$)/,
                messagePattern: null,
                method: 'GET',
                status: 401,
                maxOccurrences: 3,
                reason: '비로그인 상태의 로그인 화면이 세션 유무를 확인하는 초기 요청이다(첫 진입·새로고침).',
                expiresAt: '2026-12-31',
            }]);
            await page.goto('/login');
            await expect(page.locator('html')).toHaveAttribute('lang', 'ko');
            await page.getByRole('group', { name: '언어' }).getByRole('button', { name: 'English' }).click();
            await expect(page.locator('html')).toHaveAttribute('lang', 'en');
            // 문서 제목도 화면 로케일을 따른다(사이트 이름 접미사는 번역하지 않는 고유 이름이다).
            await expect(page).toHaveTitle(/^Sign in \| /);
            const signIn = page.getByRole('button', { name: 'Sign in', exact: true });
            await expect(signIn).toBeVisible();
            await expect(page.getByRole('textbox', { name: 'User ID', exact: true })).toBeVisible();
            // 번역을 마친 화면은 검증 안내까지 영어다 — 한 화면 안에서 언어가 섞이지 않는다(lang 표지 없는 한글이 없다).
            await signIn.click();
            await expect(page.getByText('Enter your user ID.').first()).toBeVisible();
            await expect(page.getByTestId('korean-only-notice')).toHaveCount(0);
            expect(await unmarkedHangul(page), '영어 로그인 화면에 lang 표지 없는 한글이 남았다').toEqual([]);
            // 이미 보이는 오류도 언어를 바꾸면 새 언어로 다시 그린다 — 화면을 다시 그려도 입력·오류 상태는 남는다.
            await page.getByLabel('Password', { exact: true }).fill('draft-secret');
            await page.getByRole('group', { name: 'Language' }).getByRole('button', { name: '한국어' }).click();
            await expect(page.locator('html')).toHaveAttribute('lang', 'ko');
            await expect(page.getByText('아이디를 입력해 주세요.').first()).toBeVisible();
            await expect(page.getByLabel('비밀번호', { exact: true })).toHaveValue('draft-secret');
            await page.getByRole('group', { name: '언어' }).getByRole('button', { name: 'English' }).click();
            await expect(page.getByText('Enter your user ID.').first()).toBeVisible();
            await page.reload();
            await expect(page.locator('html')).toHaveAttribute('lang', 'en');
            await page.getByRole('group', { name: 'Language' }).getByRole('button', { name: '한국어' }).click();
            await expect(page.locator('html')).toHaveAttribute('lang', 'ko');
            await expect(page.getByRole('button', { name: '로그인', exact: true })).toBeVisible();
        });
    });

    test.describe('Authenticated Home Locale (ADR-0063)', () => {
        test('업무 홈(/)에서 영어로 전환하면 쉘과 홈이 영어로 그려지고 DB 문구에만 lang="ko"가 남아 표지 없는 한글이 없다', async ({ actorPage, request, baseURL }) => {
            if (!baseURL) throw new Error('The verified browser base URL is required.');
            const fixture = await createVisualAdmin(request, baseURL, { group: 'ROLE_USER' });
            let actor: Awaited<ReturnType<typeof actorPage>> | undefined;
            try {
                actor = await actorPage({ storageState: fixture.storageState });
                const { page } = actor;
                await page.goto('/');
                await expect(page.getByRole('heading', { name: '업무 홈', exact: true })).toBeVisible();
                const switcher = page.getByRole('group', { name: /언어|Language/ }).first();
                await switcher.getByRole('button', { name: 'English', exact: true }).click();

                await expect(page.locator('html')).toHaveAttribute('lang', 'en', { timeout: 10000 });
                await expect(page.getByRole('heading', { name: 'Work home', exact: true })).toBeVisible();
                await expect(page).toHaveTitle(/^Work home \| /);
                await expect(page.getByTestId('korean-only-notice')).toHaveCount(0);
                expect(await unmarkedHangul(page), '영어 업무 홈(/)·쉘에 lang 표지 없는 한글이 남았다').toEqual([]);

                const restoreSwitcher = page.getByRole('group', { name: 'Language' }).first();
                await restoreSwitcher.getByRole('button', { name: '한국어', exact: true }).click();
                await expect(page.locator('html')).toHaveAttribute('lang', 'ko', { timeout: 10000 });
                await expect(page.getByRole('heading', { name: '업무 홈', exact: true })).toBeVisible();
            } finally {
                if (actor) await actor.context.close();
                await fixture.dispose();
            }
        });
    });

    test.describe('Locale on untranslated screens (ADR-0063)', () => {
        test.use({ storageState: 'playwright/.auth/admin.json' });
        test('영어 로케일에서 아직 번역하지 않은 화면은 한국어로 그리고(html lang=ko) 그 사실을 영어로 알리며, 입력을 지킨 채 한국어로 돌아간다', async ({ page, context, baseURL }) => {
            await context.addCookies([{ name: 'NEXT_LOCALE', value: 'en', url: baseURL ?? 'http://localhost:3001' }]);
            await page.goto('/search');
            const notice = page.getByTestId('korean-only-notice');
            await expect(notice).toHaveText('This page is available in Korean only.');
            await expect(notice).toHaveAttribute('lang', 'en');
            // 문서 언어가 한국어라 본문 밖에 그려지는 대화상자·토스트도 한국어로 읽힌다.
            await expect(page.locator('html')).toHaveAttribute('lang', 'ko');
            const query = page.getByRole('textbox', { name: '통합검색어', exact: true });
            await query.fill('작성 중인 검색어');
            // 선택기는 한국어 화면 안에 있어 묶음 이름은 한국어이고, 고른 언어(영어)가 눌려 있다.
            const switcher = page.getByRole('group', { name: '언어' });
            await expect(switcher.getByRole('button', { name: 'English' })).toHaveAttribute('aria-pressed', 'true');
            await switcher.getByRole('button', { name: '한국어' }).click();
            await expect(notice).toHaveCount(0);
            await expect(switcher.getByRole('button', { name: '한국어' })).toHaveAttribute('aria-pressed', 'true');
            await expect(query).toHaveValue('작성 중인 검색어');
        });
    });

    test.describe('Forged-token rejection (middleware signature verification)', () => {
        test.use({ storageState: 'playwright/.auth/admin.json' });
        // header=HS512, payload={role:ROLE_ADMIN, exp:먼 미래}, 서명='invalidsig'(위조). 과거 미들웨어는 통과시켰다.
        const FORGED_ADMIN_TOKEN = 'eyJhbGciOiJIUzUxMiJ9.eyJzdWIiOiJVU1JDTkZSTV8wMDAwMDAwMDAwMSIsInJvbGUiOiJST0xFX0FETUlOIiwiZXhwIjo5OTk5OTk5OTk5fQ.invalidsig';
        test('forged (bad-signature) admin token is rejected by middleware → /login', async ({ page, context, consoleGuard, baseURL }) => {
            // 미들웨어가 /login 으로 돌려보낸 뒤 AuthContext 가 세션 유무를 확인한다. 위조 토큰이므로 401 이
            // 나오는 것이 이 테스트가 증명하려는 거부 동작 자체다.
            consoleGuard.expectErrors([{
                    id: 'E2E-AUTH-FORGED-TOKEN-ME-401',
                    specScope: 'authentication.spec.ts :: forged (bad-signature) admin token is rejected by middleware → /login',
                    channel: 'response',
                    urlPattern: /\/api\/v1\/auth\/me(?:\?|$)/,
                    messagePattern: null,
                    method: 'GET',
                    status: 401,
                    // 미들웨어가 /login 으로 돌려보낸 뒤 AuthContext 가 세션 확인을 쏘기 전에 URL 단언이
                    // 끝나는 회차가 있다. 발생 여부가 타이밍에 좌우되므로 하한을 두지 않는다 —
                    // 하한 1을 유지하면 '예상 오류가 안 나서' 실패한다(CI run 32286417769 shard 3 실측).
                    // 이 테스트의 계약은 /login 리다이렉트이고, 401 은 그 뒤에 따라올 수도 있는 부산물이다.
                    minOccurrences: 0,
                    maxOccurrences: 2,
                    reason: '거부 후 도착한 로그인 화면이 세션 유무를 확인하는 초기 요청이다.',
                    expiresAt: '2026-12-31',
                }]);
            // 유효 세션 쿠키를 위조 토큰으로 덮어쓴다. 미들웨어가 서명 검증 실패로 로그인으로 돌려보내야 한다.
            await context.addCookies([
                { name: 'accessToken', value: FORGED_ADMIN_TOKEN, url: baseURL!, httpOnly: true, sameSite: 'Strict' },
            ]);
            await page.goto('/admin/system/menus');
            // 위조 토큰으로는 관리자 셸에 진입하지 못하고 /login 으로 리다이렉트된다.
            await expect(page).toHaveURL(/\/login/, { timeout: 20000 });
        });
        test('unknown-algorithm (alg=none style) token is rejected → /login', async ({ page, context, consoleGuard, baseURL }) => {
            consoleGuard.expectErrors([{
                    id: 'E2E-AUTH-NONE-ALG-TOKEN-ME-401',
                    specScope: 'authentication.spec.ts :: unknown-algorithm (alg=none style) token is rejected → /login',
                    channel: 'response',
                    urlPattern: /\/api\/v1\/auth\/me(?:\?|$)/,
                    messagePattern: null,
                    method: 'GET',
                    status: 401,
                    // 바로 위 forged-token 테스트와 구조가 같다 — URL 단언 직후 종료하므로 세션 확인
                    // 요청과 경합한다. 같은 이유로 하한을 두지 않는다.
                    // (a11y 계열은 axe 스캔이 뒤따라 결정적으로 발생하므로 하한 1을 유지한다.
                    //  minOccurrences:0 을 남발하면 stale 항목을 탐지하는 능력을 잃는다.)
                    minOccurrences: 0,
                    maxOccurrences: 2,
                    reason: '거부 후 도착한 로그인 화면이 세션 유무를 확인하는 초기 요청이다.',
                    expiresAt: '2026-12-31',
                }]);
            // alg 화이트리스트(ES256 하나 — ADR-0060 2차) 밖은 거부. header.alg='none'.
            const NONE_ALG_TOKEN = 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJhZG1pbiIsInJvbGUiOiJST0xFX0FETUlOIiwiZXhwIjo5OTk5OTk5OTk5fQ.';
            await context.addCookies([
                { name: 'accessToken', value: NONE_ALG_TOKEN, url: baseURL!, httpOnly: true, sameSite: 'Strict' },
            ]);
            await page.goto('/admin/system/menus');
            await expect(page).toHaveURL(/\/login/, { timeout: 20000 });
        });
    });
});


/** 문서 본문에서 `lang="ko"` 표지 없이 남은 한글(글자와 보조기술이 읽는 속성) — 화면 단위 완결성의 렌더 증거(ADR-0063). */
async function unmarkedHangul(page: Page): Promise<string[]> {
    return page.evaluate(() => {
        const hangul = /\p{Script=Hangul}/u;
        const language = (element: Element | null) => element?.closest('[lang]')?.getAttribute('lang') ?? '';
        // HTML `<title>` 은 화면 글자가 아니다 — 문서 제목은 호출하는 쪽의 `toHaveTitle` 이 본다. 언어를 바꾼 직후에는 스트리밍
        // 메타데이터가 본문에 넣은 옛 `<title>` 이 잠깐 남아, 이 요소를 세면 제목 갱신 시점에 따라 결과가 갈린다.
        // SVG `<title>` 은 보조기술이 읽는 이름이라 계속 센다.
        const skipped = (element: Element | null) =>
            !!element?.closest('script,style,noscript,template') || element instanceof HTMLTitleElement;
        const found: string[] = [];
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const text = node.textContent ?? '';
            if (hangul.test(text) && !skipped(node.parentElement) && language(node.parentElement) !== 'ko') found.push(text.trim().slice(0, 40));
        }
        for (const element of document.body.querySelectorAll('*')) {
            if (skipped(element)) continue;
            for (const attribute of ['aria-label', 'placeholder', 'title', 'alt']) {
                const value = element.getAttribute(attribute);
                if (value && hangul.test(value) && language(element) !== 'ko') found.push(`${attribute}: ${value.slice(0, 40)}`);
            }
        }
        return found;
    });
}

const AUTHORIZATION = '/api/v1/admin/authorization';
type NavigationEntry = { code: string; parentCode: string | null; route?: string | null; useYn?: string | null };
type GrantEntry = { type: 'OPERATION' | 'NAVIGATION'; code: string };

/**
 * 전용 그룹으로 메뉴 관리 화면의 메뉴 표시(NAVIGATION)를 준다. assign 이 돌려주는 함수는 그 화면의 표시만 뺀다.
 *
 * <p>[V2_153] 그룹 배정·기능권한 회수는 그 전에 받은 세션을 끊는다(다시 로그인해야 한다). 세션을 유지한 채 메뉴가 줄어드는
 * 회수는 메뉴 표시 회수뿐이라, 늦은 옛 메뉴 응답이 메뉴를 되살리지 못하는지는 이 회수로 본다. 배정 회수가 세션을 끊는 것은
 * security-administration 의 복수 그룹 여정이 401 로 본다. 정리는 사용자를 지운 뒤(배정이 함께 지워진다) 그룹을 지운다.
 */
async function createMenuManagementDisplay(request: APIRequestContext) {
    const administrator = { Authorization: `Bearer ${getAdminBearerToken()}` };
    const groupCode = `E2E_CMD_${randomBytes(4).toString('hex').toUpperCase()}`;
    const read = async <T>(path: string, label: string): Promise<T> => {
        const response = await request.get(path, { headers: administrator });
        expect(response.status(), label).toBe(200);
        return (await response.json()).data as T;
    };
    const replaceGrants = async (grants: GrantEntry[]) => {
        const group = await read<{ version: string }>(`${AUTHORIZATION}/groups/${groupCode}`, '명령 센터 전용 그룹 조회');
        const response = await request.put(`${AUTHORIZATION}/groups/${groupCode}/grants`, {
            headers: administrator, data: { grants, version: group.version, complete: true },
        });
        expect(response.status(), '명령 센터 전용 그룹 권한 변경').toBe(200);
    };
    const dispose = async () => {
        const group = await read<{ version: string }>(`${AUTHORIZATION}/groups/${groupCode}`, '명령 센터 전용 그룹 조회');
        const removed = await request.delete(`${AUTHORIZATION}/groups/${groupCode}`, {
            headers: administrator, params: { version: group.version },
        });
        expect(removed.status(), '명령 센터 전용 그룹 정리').toBe(200);
    };
    const created = await request.post(`${AUTHORIZATION}/groups`, {
        headers: administrator, data: { code: groupCode, name: `명령 센터 메뉴 ${groupCode}`, description: '명령 센터 권한 회수 여정 전용' },
    });
    expect(created.status(), '명령 센터 전용 그룹 생성').toBe(201);
    const assign = async (esntlId: string) => {
        const catalog = await read<{ navigation: NavigationEntry[] }>(`${AUTHORIZATION}/catalog`, '메뉴 카탈로그');
        const leaf = catalog.navigation.find(entry => entry.route === '/admin/system/menus' && entry.useYn !== 'N');
        if (!leaf) throw new Error('The canonical menu management leaf is missing.');
        const navigation: GrantEntry[] = [];
        const visited = new Set<string>();
        let node: NavigationEntry | undefined = leaf;
        while (node) {
            if (visited.has(node.code)) throw new Error('Navigation catalog contains a cycle.');
            visited.add(node.code);
            navigation.push({ type: 'NAVIGATION', code: node.code });
            if (!node.parentCode) break;
            const parentCode: string = node.parentCode;
            node = catalog.navigation.find(entry => entry.code === parentCode);
            if (!node) throw new Error('Navigation catalog has a missing ancestor.');
        }
        const grants: GrantEntry[] = [{ type: 'OPERATION', code: 'MENU_READ' }, ...navigation];
        await replaceGrants(grants);
        const membershipUrl = `${AUTHORIZATION}/users/${esntlId}/groups`;
        const membership = await read<{ groups: string[]; version: string }>(membershipUrl, '명령 센터 사용자 배정 조회');
        const assigned = await request.put(membershipUrl, {
            headers: administrator, data: { groups: [...membership.groups, groupCode], version: membership.version, complete: true },
        });
        expect(assigned.status(), '명령 센터 사용자에게 전용 그룹 배정(추가는 세션을 끊지 않는다)').toBe(200);
        return () => replaceGrants(grants.filter(grant => grant.type !== 'NAVIGATION' || grant.code !== leaf.code));
    };
    return { assign, dispose };
}

test.describe('명령 센터의 현재 계정·권한 경계', () => {
    test('권한 회수와 계정 전환은 늦은 메뉴 응답·재열기·뒤로가기에도 이전 메뉴를 복원하지 않는다', async ({ actorPage, request, baseURL }) => {
        if (!baseURL) throw new Error('The verified browser base URL is required.');
        const fixture = await createVisualAdmin(request, baseURL, { group: 'ROLE_USER' });
        let menuDisplay: Awaited<ReturnType<typeof createMenuManagementDisplay>> | undefined;
        let actor: Awaited<ReturnType<typeof actorPage>> | undefined;
        let releaseOldResponse: (() => void) | undefined;
        try {
            menuDisplay = await createMenuManagementDisplay(request);
            const revokeMenuDisplay = await menuDisplay.assign(fixture.esntlId);
            actor = await actorPage({ storageState: fixture.storageState });
            const { page, context, guard } = actor;
            guard.expectErrors([{
                id: 'E2E-COMMAND-AUTH-CANCELLED-GET',
                specScope: 'authentication.spec.ts :: 권한 회수와 계정 전환은 늦은 메뉴 응답·재열기·뒤로가기에도 이전 메뉴를 복원하지 않는다',
                channel: 'requestfailed', urlPattern: /\/api\/v1\/menus\/(?:head|bookmarks)(?:\?|$)/,
                messagePattern: /^net::ERR_ABORTED$/, method: 'GET', status: null,
                minOccurrences: 1, maxOccurrences: 6,
                reason: '권한·계정 변경에서 이전 주체의 실행 중 메뉴 조회를 AbortSignal로 취소하는 반례다.', expiresAt: '2026-12-31',
            }]);
            await page.goto('/');
            await expect(page.getByRole('button', { name: /사용자 계정 메뉴$/ })).toBeVisible();
            await page.waitForLoadState('networkidle');
            const dialog = page.getByRole('dialog', { name: '빠른 이동', exact: true });
            type Node = { menuNm: string; modernRoute?: string; url?: string; children?: Node[] };
            const settledMenus = async (action: () => Promise<unknown>): Promise<Node[]> => {
                const [head, bookmarks] = await Promise.all([
                    page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/menus/head'
                        && response.request().method() === 'GET' && response.status() === 200),
                    page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/menus/bookmarks'
                        && response.request().method() === 'GET' && response.status() === 200),
                    action(),
                ]);
                expect(bookmarks.status()).toBe(200);
                return (await head.json()).data.list as Node[];
            };
            const find = (nodes: Node[], parents: string[] = []): string | undefined => {
                for (const node of nodes) {
                    const names = [...parents, node.menuNm];
                    if ((node.modernRoute ?? node.url) === '/admin/system/menus') return names.join(' > ');
                    const nested = find(node.children ?? [], names);
                    if (nested) return nested;
                }
            };
            const firstAllowed = (nodes: Node[], parents: string[] = []): string | undefined => {
                for (const node of nodes) {
                    const names = [...parents, node.menuNm];
                    const child = firstAllowed(node.children ?? [], names);
                    if (child) return child;
                    if ((node.modernRoute ?? node.url)?.startsWith('/')) return names.join(' > ');
                }
            };
            const initialMenus = await settledMenus(async () => {
                // The command center loads dynamically after hydration. SSR account controls
                // and networkidle do not prove that its shortcut callback is registered.
                // Stop at the first accepted input so polling cannot toggle it closed again.
                await expect.poll(() => page.evaluate(() => {
                    const shortcut = new KeyboardEvent('keydown', {
                        key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true, cancelable: true,
                    });
                    window.dispatchEvent(shortcut);
                    return shortcut.defaultPrevented;
                }), { timeout: 20000, message: '명령 센터가 최초 Ctrl+K 입력을 수용해야 한다' }).toBe(true);
                await expect(dialog).toBeVisible();
            });
            await expect(dialog).toBeVisible();
            // Select the actual server-seeded title rather than assuming profile-specific labels.
            const adminMenuName = find(initialMenus);
            if (!adminMenuName) throw new Error('The isolated admin menu fixture has no registered menu-administration route.');
            const adminOption = dialog.getByRole('option', { name: adminMenuName, exact: true });
            const searchAdminMenu = () => dialog.getByRole('combobox', { name: '빠른 이동 검색어', exact: true }).fill(adminMenuName);
            // An empty query intentionally shows only the first ten suggestions.
            // Search the same target before both presence and absence assertions.
            await searchAdminMenu();
            await expect(adminOption.first()).toBeVisible();
            await page.keyboard.press('Escape');
            await expect(dialog).toBeHidden();

            let holdNext = true;
            let oldResponseCaptured: (() => void) | undefined;
            let oldResponseHandled: (() => void) | undefined;
            const captured = new Promise<void>(resolve => { oldResponseCaptured = resolve; });
            const release = new Promise<void>(resolve => { releaseOldResponse = resolve; });
            const handled = new Promise<void>(resolve => { oldResponseHandled = resolve; });
            await page.route('**/api/v1/menus/head', async route => {
                const response = await route.fetch();
                const held = holdNext;
                if (held) { holdNext = false; oldResponseCaptured?.(); await release; }
                try { await route.fulfill({ response }); }
                catch (error) {
                    if (!page.isClosed() && route.request().failure()?.errorText !== 'net::ERR_ABORTED') throw error;
                }
                finally { if (held) oldResponseHandled?.(); }
            });
            await page.keyboard.press('Control+k');
            await captured;
            await searchAdminMenu();
            // 메뉴 표시 회수는 세션을 끊지 않는다 — 같은 탭이 권한 변경 알림으로 메뉴를 다시 읽는다.
            await revokeMenuDisplay();
            const [, revokedMenus] = await Promise.all([
                page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/auth/me' && response.status() === 200),
                settledMenus(() => page.evaluate(() => window.dispatchEvent(new Event('authorization-changed')))),
            ]);
            expect(find(revokedMenus), '회수된 서버 메뉴에 관리자 대상이 없어야 한다').toBeUndefined();
            const allowedMenuName = firstAllowed(revokedMenus);
            if (!allowedMenuName) throw new Error('The revoked user fixture has no allowed menu for the positive control.');
            const assertRevokedMenuState = async () => {
                // A hidden loading list cannot satisfy the negative assertion: first require
                // an allowed server menu to render, then search the revoked target explicitly.
                await dialog.getByRole('combobox', { name: '빠른 이동 검색어', exact: true }).fill(allowedMenuName);
                await expect(dialog.getByRole('option', { name: allowedMenuName, exact: true }).first()).toBeVisible();
                await searchAdminMenu();
                await expect(adminOption).toHaveCount(0);
            };
            await assertRevokedMenuState();
            releaseOldResponse?.();
            await handled;
            await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
            await assertRevokedMenuState();
            for (let turn = 0; turn < 3; turn++) {
                await page.keyboard.press('Escape');
                await expect(dialog).toBeHidden();
                await settledMenus(() => page.keyboard.press('Control+k'));
                await expect(dialog).toBeVisible();
                await assertRevokedMenuState();
            }

            // Replace real browser cookies while the same AuthProvider remains mounted.
            const sharedAdmin = JSON.parse(readFileSync('playwright/.auth/admin.json', 'utf8'));
            await replaceSessionCookies(context, sharedAdmin.cookies);
            await Promise.all([
                page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/auth/me' && response.status() === 200),
                settledMenus(() => page.evaluate(() => window.dispatchEvent(new Event('authorization-changed')))),
            ]);
            await searchAdminMenu();
            await expect(adminOption.first()).toBeVisible();
            await page.keyboard.press('Escape');
            await page.evaluate(() => history.pushState({}, '', '/?command-cache-probe=1'));
            await page.goBack();
            await replaceSessionCookies(context, fixture.storageState.cookies);
            await Promise.all([
                page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/auth/me' && response.status() === 200),
                page.evaluate(() => window.dispatchEvent(new Event('authorization-changed'))),
            ]);
            await settledMenus(() => page.keyboard.press('Control+k'));
            await expect(dialog).toBeVisible();
            await assertRevokedMenuState();
        } finally {
            releaseOldResponse?.();
            if (actor) await actor.context.close();
            try { await fixture.dispose(); } finally { if (menuDisplay) await menuDisplay.dispose(); }
        }
    });

    test('그룹 배정 회수는 열린 탭의 세션을 끊는다 — 재발급도 거부되고 로그인 화면에 관리 메뉴가 남지 않는다', async ({ actorPage, request, baseURL }) => {
        if (!baseURL) throw new Error('The verified browser base URL is required.');
        // [V2_153] 배정 회수는 그 전에 받은 access·refresh token 을 모두 끊는다(세션차수). 옛 두 쿠키를 가진 열린 탭은
        //   다음 요청의 401 → 재발급 401 → 로그인 화면으로 가야 하고, 회수 전의 관리 메뉴를 남기지 않아야 한다.
        const specScope = 'authentication.spec.ts :: 그룹 배정 회수는 열린 탭의 세션을 끊는다 — 재발급도 거부되고 로그인 화면에 관리 메뉴가 남지 않는다';
        // 원장과 아래 수집기가 같은 주소만 본다 — 출처와 경로까지 고정해 잘못 붙은 경로(/api/v1/api/auth/reissue)는 받지 않는다.
        const reissueAt = new RegExp(`^${new URL('/api/auth/reissue', baseURL).href.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\?|$)`);
        const revokedProbe =(id: string, urlPattern: RegExp, method: string, maxOccurrences: number, reason: string) => ({
            id, specScope, channel: 'response' as const, urlPattern, messagePattern: null, method, status: 401,
            minOccurrences: 0, maxOccurrences, reason, expiresAt: '2026-12-31',
        });
        const hasRoute = (nodes: { modernRoute?: string; url?: string; children?: unknown[] }[], route: string): boolean =>
            nodes.some(node => (node.modernRoute ?? node.url) === route
                || hasRoute((node.children ?? []) as { modernRoute?: string; url?: string; children?: unknown[] }[], route));
        const fixture = await createVisualAdmin(request, baseURL);
        let actor: Awaited<ReturnType<typeof actorPage>> | undefined;
        try {
            if (!fixture.refreshToken) throw new Error('The fixture login did not set a refresh cookie.');
            const [accessCookie] = fixture.storageState.cookies;
            actor = await actorPage({ storageState: { ...fixture.storageState, cookies: [
                accessCookie!, { ...accessCookie!, name: 'refreshToken', value: fixture.refreshToken },
            ] } });
            const { page, guard } = actor;
            guard.expectErrors([
                // 회수된 세션에서는 화면의 모든 조회(현재 사용자·알림·홈 위젯·메뉴)가 거부되는 것이 맞는 동작이다. 어느 위젯이
                //   로그인 화면 이동 전에 다시 묻는지는 시점에 달려 있어 조회 401 을 한 항목으로 묶고, 상한이 401 폭주를 잡는다.
                //   쓰기 요청의 401 과 401 이 아닌 오류는 여전히 실패다.
                revokedProbe('E2E-REVOKED-SESSION-API-GET-401', /\/api\/v1\//, 'GET', 12, '끊긴 세션의 화면 조회와 도착한 로그인 화면의 세션 확인이 인증 거부되는 지점이다.'),
                revokedProbe('E2E-REVOKED-SESSION-REISSUE-401', reissueAt, 'POST', 2, '회수 전에 받은 refresh token 의 재발급이 거부되는 지점이다(이 시험이 단언한다).'),
                // 401 을 받은 재발급 요청이 로그인 문서로 넘어가는 사이 끊긴 것으로도 보고될 수 있다. 그 끊김 한 번만 받고, 401 을 받은
                //   재발급인지는 아래에서 단언한다 — 다른 재발급이 끊긴 것(단일 실행이 깨진 경우)을 가리지 않게 한다.
                {
                    id: 'E2E-REVOKED-SESSION-REISSUE-ABORTED', specScope, channel: 'requestfailed' as const,
                    urlPattern: reissueAt, messagePattern: /^net::ERR_ABORTED$/, method: 'POST', status: null,
                    minOccurrences: 0, maxOccurrences: 1, reason: '401 을 받은 재발급 요청이 로그인 문서 전환 중 끊긴 것으로 보고되는 지점이다.', expiresAt: '2027-03-31',
                },
                revokedProbe('E2E-REVOKED-SESSION-SOCKJS-401', /\/ws\//, 'POST', 5, '끊긴 세션의 SockJS 폴백 전송이 인증 거부되는 지점이다.'),
                revokedProbe('E2E-REVOKED-SESSION-SOCKJS-INFO-401', /\/ws\/info(?:\?|$)/, 'GET', 2, '끊긴 세션의 SockJS 재연결 handshake 가 인증 거부되는 지점이다.'),
                revokedProbe('E2E-REVOKED-SESSION-SOCKJS-EVENTSOURCE-401', /\/ws\/[0-9]{3}\/[A-Za-z0-9_-]+\/eventsource(?:\?|$)/, 'GET', 2, '끊긴 세션의 SockJS EventSource 전송이 인증 거부되는 지점이다.'),
                {
                    id: 'E2E-REVOKED-SESSION-WS-ERROR', specScope, channel: 'console' as const, urlPattern: null,
                    messagePattern: /HTTP Authentication failed|WebSocket connection to.*failed/, method: null, status: null,
                    minOccurrences: 0, maxOccurrences: 3, reason: '끊긴 세션의 SockJS WebSocket 연결이 인증 거부되는 콘솔 에러다.', expiresAt: '2026-12-31',
                },
                {
                    id: 'E2E-REVOKED-SESSION-NOTIF-CONSOLE-ERROR', specScope, channel: 'console' as const, urlPattern: null,
                    messagePattern: /Failed to fetch notifications.*유효하지 않은 토큰입니다/, method: null, status: null,
                    minOccurrences: 0, maxOccurrences: 3, reason: '끊긴 세션의 알림 폴링 실패가 콘솔에 남는 에러다.', expiresAt: '2026-12-31',
                },
            ]);
            const reissueResponses: PlaywrightResponse[] = [];
            const failedReissues: PlaywrightRequest[] = [];
            page.on('response', response => { if (reissueAt.test(response.url())) reissueResponses.push(response); });
            page.on('requestfailed', failed => { if (reissueAt.test(failed.url())) failedReissues.push(failed); });
            // 세션이 끊기면 앱은 진행 중인 조회를 취소한다(AuthContext.commitUser). 첫 화면의 셸 조회(늦게 하이드레이션되는 사이드바의
            //   즐겨찾기 상태)를 끝낸 뒤 회수해야 그 의도적인 취소와 경쟁하지 않는다 — 위 로그아웃 시험과 같은 동기화다.
            const [bookmarkStatus] = await Promise.all([
                page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/menus/bookmarks/status'
                    && response.request().method() === 'GET'),
                page.goto('/'),
            ]);
            expect(bookmarkStatus.status(), '초기 즐겨찾기 상태 조회가 성공해야 한다').toBe(200);
            expect(await bookmarkStatus.finished(), '회수 전에 초기 즐겨찾기 조회가 완료되어야 한다').toBeNull();
            await expect(page.getByRole('button', { name: /사용자 계정 메뉴$/ })).toBeVisible();
            const before = await page.evaluate(async () => {
                const response = await fetch('/api/v1/menus/head', { credentials: 'same-origin', cache: 'no-store' });
                return { status: response.status, body: await response.json() as { data?: { list?: unknown[] } } };
            });
            expect(before.status, '회수 전 메뉴 조회').toBe(200);
            expect(hasRoute((before.body.data?.list ?? []) as { modernRoute?: string; url?: string; children?: unknown[] }[], '/admin/system/menus'),
                '회수 전에는 관리 메뉴가 보인다').toBe(true);

            const administrator = { Authorization: `Bearer ${getAdminBearerToken()}` };
            const membershipUrl = `${AUTHORIZATION}/users/${fixture.esntlId}/groups`;
            const membership = await request.get(membershipUrl, { headers: administrator });
            expect(membership.status()).toBe(200);
            const snapshot = (await membership.json()).data as { version: string };
            const reissue = page.waitForResponse(response => reissueAt.test(response.url()) && response.request().method() === 'POST');
            expect((await request.put(membershipUrl, { headers: administrator, data: {
                groups: ['ROLE_USER'], version: snapshot.version, complete: true,
            } })).status(), '관리자 그룹 회수').toBe(200);
            expect((await request.get('/api/v1/auth/me', { headers: fixture.authorization })).status(), '회수 전에 받은 access token 은 끊긴다').toBe(401);
            const loginUrl = /\/login(?:\?|$)/;
            // 위젯의 401 처리로 이미 이동 중이면 로그인 화면과 재발급 거부를 같은 단언으로 확인한다.
            try {
                if (!loginUrl.test(page.url())) {
                    await page.evaluate(() => window.dispatchEvent(new Event('authorization-changed')));
                }
            } catch (error) {
                if (!(error instanceof Error) || !error.message.includes('Execution context was destroyed')) throw error;
            }
            expect((await reissue).status(), '회수 전에 받은 refresh token 의 재발급은 거부된다').toBe(401);
            await expect(page).toHaveURL(loginUrl, { timeout: 15000 });
            await expect(page.getByRole('heading', { name: SITE_IDENTITY.siteShortName, exact: true })).toBeVisible();
            for (const name of ['서비스 영역', '주 메뉴 탐색']) {
                await expect(page.getByRole('navigation', { name, exact: true }), '로그인 화면에 회수 전 메뉴가 남지 않는다').toHaveCount(0);
            }
            await expect(page.locator('a[href="/admin/system/menus"]')).toHaveCount(0);
            // 창을 닫아 관측을 끝낸 뒤 판정한다 — 판정 뒤에 온 끊김 보고를 원장이 조용히 받지 않게 한다.
            await actor.context.close();
            expect(reissueResponses.map(response => response.status()).filter(status => status !== 401), '재발급은 모두 거부된다').toEqual([]);
            expect(failedReissues.filter(failed => !reissueResponses.some(response => response.request() === failed)).map(failed => failed.url()),
                '끊긴 것으로 보고된 재발급은 401 을 받은 요청뿐이다').toEqual([]);
        } finally {
            if (actor) await actor.context.close();
            await fixture.dispose();
        }
    });
});
