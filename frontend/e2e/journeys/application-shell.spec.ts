import { randomBytes } from 'node:crypto';
import { type APIRequestContext, type Locator } from '@playwright/test';
import { expect,test } from '../fixtures/browser-test';
import { createVisualAdmin } from '../fixtures/visual-admin';
import { trackApiRequests } from '../fixtures/hydration';
import { screenYmd } from '../helpers/screen-date';
import { deleteOwnedVersionedFixture } from '../helpers/versioned-cleanup';
import { SITE_IDENTITY } from '../../src/config/site-identity';

/** 업무게시판(config/board-ids 의 TASK_BOARD_ID) — 업무 홈 '업무게시판 최근 글' 의 원천이다. */
const TASK_BOARD_ID = 'BBSMSTR_CCCCCCCCCCCC';
/** 일반 게시판(Q&A 템플릿) — 다른 여정도 합성 글을 만들고 지우는 게시판이다. */
const GENERAL_BOARD_ID = 'BBSMSTR_DDDDDDDDDDDD';

/** 이 시험만의 글을 관리자 API 로 쓴다. 지우는 것은 호출자의 finally 다. */
async function createPost(adminRequest: APIRequestContext, bbsId: string, title: string): Promise<number> {
    const created = await adminRequest.post('/api/v1/boards/posts', {
        data: { bbsId, pstTtl: title, pstCn: '<p>업무 홈 여정이 만든 합성 글</p>' },
    });
    expect(created.status(), '합성 글 등록').toBe(201);
    const pstSn = (await created.json()).data as number;
    expect(Number.isSafeInteger(pstSn) && pstSn > 0).toBe(true);
    return pstSn;
}

/** 실시간 상태 카드의 값 — 카드 제목 바로 앞의 값 문단(RealTimeStatCard). 서버 방송 전에는 '—' 다. */
function realtimeValue(region: Locator, title: string): Locator {
    return region.getByText(title, { exact: true }).locator('xpath=preceding-sibling::p[1]');
}

test.describe('공통 셸과 인증', () => {
    test.describe('Core Base (Auth & Dashboard)', () => {
        test.describe('Dashboard Integrity (Session Preserved)', () => {
            test.use({ storageState: 'playwright/.auth/admin.json' });
            test.beforeEach(async ({ page }) => {
                await page.goto('/admin');
            });
            test("관리자 대시보드를 새로고침하면 서버 집계를 표시한다", async ({ page, adminRequest }) => {
                const cards = [
                    { label: '등록 사용자', endpoint: '/api/v1/admin/system/users', size: '1', suffix: '' },
                    { label: '권한 그룹', endpoint: '/api/v1/admin/system/authorities', size: '1', suffix: '개 그룹' },
                    { label: '실패 요청 로그', endpoint: '/api/v1/admin/system/logs/system', size: '5', suffix: '' },
                ];
                const refresh = page.getByRole('button', { name: '관리 현황 새로고침' });
                await expect(refresh).toBeEnabled();
                const authorityTotal = page.getByRole('link', { name: /^권한 그룹.*상세 화면으로 이동$/ })
                    .getByText(/^[\d,]+개 그룹$/);
                await expect(authorityTotal).toBeVisible();
                const previousTotal = await authorityTotal.innerText();
                const groups = '/api/v1/admin/authorization/groups';
                const code = `E2E_DASH_${randomBytes(5).toString('hex').toUpperCase()}`;
                expect((await adminRequest.post(groups, { data: { code, name: `대시보드 확인 ${code}` } })).status()).toBe(201);
                try {
                    const responses = cards.map(({ endpoint, size }) => page.waitForResponse(response => {
                        const url = new URL(response.url());
                        return response.request().method() === 'GET' && url.pathname === endpoint &&
                            url.searchParams.get('page') === '1' && url.searchParams.get('size') === size;
                    }));
                    await refresh.click();
                    const results = await Promise.all(responses);
                    for (const [index, { label, suffix }] of cards.entries()) {
                        const response = results[index];
                        expect(response!.status()).toBe(200);
                        const { data } = await response!.json();
                        expect(Number.isSafeInteger(data.total)).toBe(true);
                        const shown = data.total.toLocaleString('ko-KR') + suffix;
                        if (label === '권한 그룹') expect(shown).not.toBe(previousTotal);
                        const card = page.getByRole('link', { name: new RegExp(`^${label} .*상세 화면으로 이동$`) });
                        await expect(card.getByText(shown, { exact: true })).toBeVisible();
                    }
                } finally {
                    const created = await adminRequest.get(`${groups}/${code}`);
                    await expect(created).toBeOK();
                    const { version } = (await created.json()).data;
                    await expect(await adminRequest.delete(`${groups}/${code}`, { params: { version } })).toBeOK();
                }
                console.log('>>> Step 2: Verifying Audit Intelligence Widget');
                // [2026-07-27 정정] 종전에는 `.recharts-surface` 를 기다렸으나 **대시보드에는 recharts 가 없다**.
                // 저장소 전수 확인 결과 recharts 사용처는 admin/stats/IntelligenceHubClient 하나뿐이며,
                // 차트 렌더 검증은 그 페이지의 스펙이 담당한다. 대시보드가 실제로 렌더하는 것은
                // 감사 인텔리전스 타임라인 위젯이므로 그것을 단언한다.
                // [2026-10-20] 그 목록은 시스템 로그(4xx 이상 실패 요청)라 '보안 감사' 가 아니라 '최근 실패 요청' 이다.
                await expect(page.getByRole('heading', { name: '최근 실패 요청' })).toBeVisible({ timeout: 15000 });
                console.log('>>> Step 3: Verifying Stat Card Set');
                // [2026-07-27 정정] '활동 인텔리전스' 는 **코드베이스 어디에도 없는 문구**였다(UI 개편 잔재).
                // 실재하는 통계 카드 제목으로 교체한다. 카드는 리다이렉트 스텁이 아니라 시스템 로그 화면으로 간다.
                // [2026-10-28] 카드 이름은 aria-label 이 아니라 내용(제목·값·설명)과 화면 밖 '상세 화면으로 이동'이다(axe 4.14).
                await expect(page.getByRole('link', { name: /^실패 요청 로그.*상세 화면으로 이동$/ })).toHaveAttribute('href', '/admin/system/logs/system');
                // 운영 신호 — 관리자 기본 그룹은 사용자·시스템 로그 조회 권한이 있어 잠긴 계정·오늘 실패 요청이 실린다.
                const signals = page.getByRole('region', { name: '운영 신호' });
                await expect(signals).toBeVisible({ timeout: 15000 });
                await expect(signals.getByText('잠긴 계정', { exact: true })).toBeVisible();
                await expect(signals.getByText('오늘 실패 요청', { exact: true })).toBeVisible();
                await expect(page.getByText(/보안 감사/)).toHaveCount(0);
                // 오늘 실패 요청 — 이 시험이 낸 실패 요청 하나가 오늘 건수에 더해진다. 다른 시험도 실패 요청을 더할 뿐 지우지 않으므로
                //   '최소 하나 늘었다' 로 보고, 화면 값은 새로고침이 받은 신호 응답의 건수와 정확히 같아야 한다. 기록은 비동기 리스너가
                //   쓰므로 API 로 도착을 기다린 뒤 새로고침한다. 갱신 중의 단추는 누름을 무시하므로 누를 수 있게 된 뒤 한 번 누르고, 화면의
                //   관측 시각이 그 응답의 것으로 바뀐 뒤 건수를 읽는다(직전 화면 값이 대신 맞지 않게 — 60초 자동 조회가 누름과 겹치는 드문
                //   경우는 가르지 못하며, 수동 재조회 배선은 AdminDashboardClient 단위 시험이 본다).
                //   오늘 건수는 KST 자정에 새로 시작하므로, 기다리는 중에라도 날이 바뀌면 그 회차를 접고 한 번 다시 잰다.
                const signalsPath = '/api/v1/admin/dashboard/operational-signals';
                type Signals = { observedAt: string; signals: Array<{ kind: string; count: number | null }> };
                const failedCount = (data: Signals) => data.signals.find(signal => signal.kind === 'FAILED_REQUESTS_TODAY')?.count;
                const failedRequestsToday = async () => {
                    const response = await adminRequest.get(signalsPath);
                    expect(response.status()).toBe(200);
                    return failedCount((await response.json()).data as Signals);
                };
                const failedTodayValue = signals.getByText('오늘 실패 요청', { exact: true }).locator('xpath=following-sibling::p[1]');
                for (let attempt = 1; attempt <= 2; attempt++) {
                    const measuredOn = screenYmd();
                    const failedBefore = await failedRequestsToday();
                    expect(Number.isSafeInteger(failedBefore), '오늘 실패 요청 건수').toBe(true);
                    expect((await adminRequest.get('/api/v1/admin/operation/events/0')).status(), '없는 행사 조회').toBe(404);
                    const dayChanged = () => screenYmd() !== measuredOn;
                    await expect.poll(async () => (dayChanged() ? Number.POSITIVE_INFINITY : await failedRequestsToday()),
                        { message: '이 시험의 실패 요청이 오늘 건수에 더해진다', timeout: 30_000 })
                        .toBeGreaterThanOrEqual(failedBefore! + 1);
                    await expect(refresh, '갱신이 끝나 새로고침을 받는다').toHaveAttribute('aria-disabled', 'false');
                    const [refreshed] = await Promise.all([
                        page.waitForResponse(response => new URL(response.url()).pathname === signalsPath
                            && response.request().method() === 'GET' && response.ok(), { timeout: 10_000 }),
                        refresh.click(),
                    ]);
                    if (attempt === 1 && dayChanged())
                        continue;
                    const shown = (await refreshed.json()).data as Signals;
                    await expect(signals.locator('time'), '화면이 이 새로고침 응답을 그렸다').toHaveAttribute('datetime', shown.observedAt);
                    expect(failedCount(shown), '새로고침이 받은 오늘 실패 요청').toBeGreaterThanOrEqual(failedBefore! + 1);
                    await expect(failedTodayValue, '화면은 받은 건수를 그대로 보인다').toHaveText(`${failedCount(shown)!.toLocaleString('ko-KR')}건`);
                    break;
                }
            });
            test('Global Layout & Navigation Mapping', async ({ page }) => {
                console.log('>>> Step 1: Sidebar Visibility');
                const sidebar = page.locator('aside').first();
                await expect(sidebar).toBeVisible();
                console.log('>>> Step 2: Sidebar Menu Interaction');
                const menuTrigger = page.locator('nav a[href*="/admin/"]').first();
                await expect(menuTrigger).toBeVisible();
                // [E2E 감사 B] 조건부 breadcrumb 단언 제거 — /admin 루트에서 breadcrumb는 선택적이라
                // if(isVisible) 가드가 항상 스킵되던 false-green 스텝이었음. 위 사이드바/네비 단언으로 레이아웃 무결성 검증.
            });
        });
        test.describe('User Portal Integrity (Session Preserved)', () => {
            test.use({ storageState: 'playwright/.auth/user.json' });
            test.beforeEach(async ({ page }) => {
                console.log('>>> Navigating to User Portal Home');
                await page.goto('/');
            });
            test('User Unified Dashboard Rendering', async ({ page }) => {
                console.log('>>> Step 1: Verifying User Layout & Global Navigation');
                const header = page.locator('header').first();
                await expect(header).toBeVisible();
                console.log('>>> Step 2: Verifying Main User Elements');
                // User Portal 특정 대시보드 또는 위젯 텍스트 확인 (일반적으로 나타나는 요소)
                await expect(page.getByText(SITE_IDENTITY.brandName).first()).toBeVisible();
            });
            // [2026-10-20] 업무 홈의 처리 대기 카드 — 일반 사용자 기본 그룹은 네 조회 권한(MEMO_RPT_READ·SCHEDULE_READ·SURVEY_READ·
            //   DEPT_JOB_READ)을 모두 가진다. 카드는 셀 수 있는 값(n건)을 말하고 각 업무 화면으로 잇는다. 늘 비어 있던 활동 구역과
            //   모든 사용자의 미읽음 합계 카드는 없다.
            test('업무 홈 처리 대기 카드가 값을 보이고 각 업무 화면으로 잇는다', async ({ page }) => {
                await expect(page.getByRole('heading', { level: 1, name: '업무 홈' })).toBeVisible({ timeout: 30000 });
                const cards: Array<[label: string, href: string]> = [
                    ['읽지 않은 받은 보고', '/admin/operation/memo-reports'],
                    ['오늘 일정', '/smart-toolkit/schedule'],
                    ['미응답 설문', '/survey'],
                    ['내 담당 업무', '/smart-toolkit/dept-job'],
                ];
                for (const [label, href] of cards) {
                    const link = page.getByRole('link', { name: new RegExp(`^${label}`) });
                    await expect(link).toHaveAttribute('href', href);
                    await expect(link).toContainText(/\d+건$/, { timeout: 15000 });
                }
                await expect(page.getByRole('heading', { name: '최근 활동' })).toHaveCount(0);
                await expect(page.getByText('전체 미읽음 알림')).toHaveCount(0);
                await page.getByRole('link', { name: /^내 담당 업무/ }).click();
                await expect(page).toHaveURL(/\/smart-toolkit\/dept-job$/);
            });
        });
        /*
         * [2026-11-10] 업무 홈이 서버가 준 자료를 그리는지 이 시험이 만든 자료로 확인한다. 화면을 열기 전에 자료를 만든다 — 열린 홈을
         * 다시 읽으면(reload) 진행 중인 카드 조회가 끊겨 오류 감시가 실패로 잡는다. 떠나기 전에 홈의 /api 요청이 끝나기를 기다린다.
         */
        test.describe('Work Home Server Data', () => {
            test.use({ storageState: 'playwright/.auth/user.json' });
            test('업무 홈 업무게시판 최근 글에 방금 쓴 글이 보인다', async ({ page, adminRequest }) => {
                const title = `E2E 업무 홈 최근 글 ${Date.now()}-${randomBytes(3).toString('hex')}`;
                const pstSn = await createPost(adminRequest, TASK_BOARD_ID, title);
                try {
                    const api = trackApiRequests(page);
                    await page.goto('/');
                    const heading = page.getByRole('heading', { level: 1, name: '업무 홈' });
                    await expect(heading).toBeVisible({ timeout: 30000 });
                    // 최근 글 목록은 업무 홈 대시보드 API 가 주는 업무게시판 최신 5건이다 — 방금 쓴 글이 그 상세로 가는 링크로 보인다.
                    const recent = page.getByRole('region', { name: '업무게시판 최근 글' });
                    const link = recent.getByRole('link', { name: title, exact: true });
                    await expect(link).toBeVisible({ timeout: 15000 });
                    await expect(link).toHaveAttribute('href', `/admin/community/boards/detail?bbsId=${TASK_BOARD_ID}&pstSn=${pstSn}`);
                    await api.settled(heading);
                }
                finally {
                    await page.goto('about:blank');
                    expect((await adminRequest.delete(`/api/v1/boards/${TASK_BOARD_ID}/posts/${pstSn}`)).status(), '합성 글 정리').toBe(200);
                }
            });
            test('업무 홈 읽지 않은 받은 보고 카드가 방금 받은 보고를 센다', async ({ page, adminRequest, userRequest }) => {
                // 카드는 받은 사람이 아직 열지 않은 보고를 세고 최근 두 건의 제목을 보인다. 이 시험이 보낸 보고는 아무도 열지 않으므로
                //   값은 1 이상이고 제목이 목록에 있다(다른 시험이 같은 사람에게 동시에 보내는 보고는 한 건을 넘지 않는다).
                const memos = '/api/v1/memo-reports';
                const me = await userRequest.get('/api/v1/auth/me');
                expect(me.status()).toBe(200);
                const recipient = (await me.json()).data.esntlId as string;
                expect(recipient).toBeTruthy();
                const title = `E2E 업무 홈 받은 보고 ${Date.now()}-${randomBytes(3).toString('hex')}`;
                const created = await adminRequest.post(memos, { data: {
                    rptTtl: title, rptCn: '업무 홈 여정이 만든 합성 보고', rptrId: recipient, memoRptYmd: screenYmd(),
                } });
                expect(created.status(), '합성 보고 등록').toBe(201);
                const memoId = (await created.json()).data as number;
                try {
                    const api = trackApiRequests(page);
                    await page.goto('/');
                    const heading = page.getByRole('heading', { level: 1, name: '업무 홈' });
                    await expect(heading).toBeVisible({ timeout: 30000 });
                    const card = page.getByRole('link', { name: /^읽지 않은 받은 보고/ });
                    await expect(card).toHaveText(/^읽지 않은 받은 보고[1-9][\d,]*건$/, { timeout: 15000 });
                    const recent = page.getByRole('list', { name: '읽지 않은 받은 보고 최근 항목', exact: true });
                    await expect(recent.getByText(title, { exact: true })).toBeVisible();
                    await api.settled(heading);
                }
                finally {
                    await page.goto('about:blank');
                    expect((await deleteOwnedVersionedFixture(adminRequest, `${memos}/${memoId}`)).status(), '합성 보고 정리').toBe(200);
                }
            });
            test('업무 홈 실시간 상태가 서버가 방송한 통계를 보인다', async ({ page, adminRequest }) => {
                // '오늘 등록된 글' 은 작성일이 오늘인 글 수다 — 이 시험이 오늘 글을 하나 써 두면 서버 값은 1 이상이다.
                const pstSn = await createPost(adminRequest, GENERAL_BOARD_ID, `E2E 실시간 상태 ${Date.now()}-${randomBytes(3).toString('hex')}`);
                try {
                    const api = trackApiRequests(page);
                    await page.goto('/');
                    const heading = page.getByRole('heading', { level: 1, name: '업무 홈' });
                    await expect(heading).toBeVisible({ timeout: 30000 });
                    const realtime = page.getByRole('region', { name: '실시간 상태' });
                    await expect(realtime.getByRole('status')).toHaveText('실시간 연결됨', { timeout: 30000 });
                    // 값은 웹소켓 방송(/topic/dashboard/stats, 5초 주기)으로만 온다 — 방송 전에는 '—' 다.
                    await expect(realtimeValue(realtime, '실시간 연결 세션(이 서버)')).toHaveText(/^\d[\d,]*$/, { timeout: 20000 });
                    await expect(realtimeValue(realtime, '새 연결(이 서버, 1분마다 초기화)')).toHaveText(/^\d[\d,]*$/);
                    // 서버는 오늘 글 수를 30초까지 재사용한다 — 그보다 길게 기다린다.
                    await expect(realtimeValue(realtime, '오늘 등록된 글')).toHaveText(/^[1-9][\d,]*$/, { timeout: 45000 });
                    await api.settled(heading);
                }
                finally {
                    await page.goto('about:blank');
                    expect((await adminRequest.delete(`/api/v1/boards/${GENERAL_BOARD_ID}/posts/${pstSn}`)).status(), '합성 글 정리').toBe(200);
                }
            });
        });
    });
});
test.describe('세션과 전역 탐색', () => {
    test.describe('Common Security & UI Validation', () => {
        test.use({ storageState: 'playwright/.auth/admin.json' });
        test('Navigation Integrity: 관리 화면 연속 진입 후에도 셸과 헤딩이 렌더된다', async ({ page }) => {
            const menus = [
                { url: '/admin/system/programs', heading: '화면 관리' },
                { url: '/admin/system/menus', heading: '시스템 메뉴 관리' },
            ];
            for (const { url, heading } of menus) {
                await page.goto(url);
                await expect(page.locator('aside, nav, header').first(), `${url}: 관리 셸이 렌더되지 않음`).toBeVisible();
                // 불러오는 동안의 자리(Suspense)도 sr-only h1('…를 불러오는 중')을 그린다 — 화면 제목을 정확히 짚어 자리에 멈춘 화면을 통과시키지 않는다.
                await expect(page.getByRole('heading', { level: 1, name: heading, exact: true }), `${url}: 페이지 헤딩이 렌더되지 않음`).toBeVisible();
            }
        });
    });
});

test('로그인 후 업무 홈이 열리고 새로고침해도 업무 카드가 유지된다', async ({ page, request, baseURL, consoleGuard }) => {
    if (!baseURL) throw new Error('격리 실행 주소가 필요합니다.');
    const actor = await createVisualAdmin(request, baseURL);
    const failures: unknown[] = [];
    try {
        consoleGuard.expectErrors([{
            id: 'E2E-HOME-BEFORE-LOGIN-ME-401',
            specScope: 'application-shell.spec.ts :: 로그인 후 업무 홈이 열리고 새로고침해도 업무 카드가 유지된다',
            channel: 'response', urlPattern: /\/api\/v1\/auth\/me(?:\?|$)/, method: 'GET', status: 401,
            messagePattern: null, maxOccurrences: 1, expiresAt: '2027-06-30',
            reason: '로그인 화면에서 최초 한 번 비로그인 상태를 확인한다.',
        }]);
        await page.goto('/login');
        await page.getByRole('textbox', { name: '아이디', exact: true }).fill(actor.userId);
        await actor.fillPassword(page.getByLabel('비밀번호', { exact: true }));
        const loggedIn = page.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/login'
            && response.request().method() === 'POST');
        await page.locator('button[type="submit"]').click();
        expect((await loggedIn).status()).toBe(200);
        await expect(page).toHaveURL(url => url.pathname === '/');
        const home = page.getByRole('heading', { name: '업무 홈', level: 1 });
        await expect(home).toBeVisible();
        const card = page.getByRole('link', { name: /^내 담당 업무/ });
        await expect(card).toBeVisible();
        await page.reload();
        await expect(home).toBeVisible();
        await expect(card).toHaveAttribute('href', '/smart-toolkit/dept-job');
    } catch (failure) {
        failures.push(failure);
    }
    // 새로고침한 화면의 알림 조회가 진행 중일 때 계정을 지우면 그 조회가 403 을 받는다 — 화면을 먼저 내린다.
    try { await page.goto('about:blank'); } catch (failure) { failures.push(failure); }
    try { await actor.dispose(); } catch (failure) { failures.push(failure); }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, '업무 홈 새로고침 시험과 전용 계정 정리가 함께 실패했다.');
});
