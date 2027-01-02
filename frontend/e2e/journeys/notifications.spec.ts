import { APIRequestContext,APIResponse } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { expect,test } from '../fixtures/browser-test';
import { trackApiRequests, waitForHydration } from '../fixtures/hydration';
import { createVisualAdmin } from '../fixtures/visual-admin';
import { NotificationPage } from '../pages/NotificationPage';
// [2026-07-28 정정] 백엔드 주소를 세 곳에 하드코딩하고 있었다. auth.setup.ts·cleanup-db.ts 는 이미
//   `process.env.NEXT_PUBLIC_API_URL || 기본값` 패턴을 쓰는데 이 파일만 예외였다. 백엔드를 다른
//   포트에 띄우면 시드 POST 가 엉뚱한 서비스로 새어 알림이 생성되지 않고, 그 뒤 UI 단언이 전부
//   무너진다(실측 3건 red). 저장소 표준 패턴에 맞춘다.
const API_BASE = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8080/api/v1').replace(/\/$/, '');
test.describe('Notification & Communication Intelligence', () => {
    test.use({ storageState: path.join(__dirname, '..', '..', 'playwright', '.auth', 'admin.json') });
    let notificationPage: NotificationPage;
    let adminToken: string;
    test.beforeAll(async () => {
        // Load admin token for API calls
        const authPath = path.join(__dirname, '..', '..', 'playwright', '.auth', 'admin.json');
        console.log(`>>> Loading auth from: ${authPath}`);
        if (fs.existsSync(authPath)) {
            const authData = JSON.parse(fs.readFileSync(authPath, 'utf-8'));
            adminToken = authData.cookies.find((c: { name: string; value?: string }) => c.name === 'accessToken')?.value;
            console.log(`>>> Admin token loaded: ${adminToken ? 'SUCCESS' : 'FAILED'}`);
        }
    });
    test.beforeEach(async ({ page }) => {
        notificationPage = new NotificationPage(page);
        await page.goto('/');
        await page.waitForLoadState('networkidle');
    });
    /**
     * 이 spec 이 만든 알림을 지운다.
     *
     * <p>⚠ [2026-09-01 신설] 종전에는 세 테스트가 알림을 API 로 만들고 **아무것도 지우지 않았다.**
     * globalTeardown 도 도와주지 못한다 — `e2e/scripts/cleanup-db.ts` 의 카테고리 목록에
     * 알림 축이 아예 없어서(실측 0건) 잔존분이 영구히 남는다.
     *
     * <p>남은 알림은 조용히 다른 단언을 오염시킨다. 읽지 않은 알림 건수는 **다른 테스트가 남긴 알림으로도
     * 0보다 크므로**, 실시간 전달 시험은 건수를 발행 전후의 증가로 본다.
     * 같은 계열의 사고가 이미 실측됐다 — 05-public-experience 는 배너가 7건 누적되자
     * 격리 실행에서도 100% 실패했다(그 파일 :81-85 기록).
     *
     * <p>삭제 실패는 테스트를 깨뜨리지 않는다(정리는 계약이 아니다). 다만 조용히 넘기지 않고
     * 로그로 남겨, 잔존이 쌓이는 상황을 사람이 볼 수 있게 한다.
     */
    async function deleteNotification(request: APIRequestContext, notiSn: unknown): Promise<void> {
        if (notiSn === undefined || notiSn === null || notiSn === '')
            return;
        const res = await request.delete(`${API_BASE}/notifications/${notiSn}`, {
            headers: { 'Authorization': `Bearer ${adminToken}` },
        });
        if (!res.ok()) {
            console.warn(`>>> [cleanup] 알림 ${notiSn} 삭제 실패(${res.status()}) — 잔존분이 누적됩니다.`);
        }
    }
    /** 생성 응답에서 알림 식별자를 꺼낸다. 래퍼(`data`)와 평문 양쪽을 받는다. */
    async function createdNotificationId(response: APIResponse): Promise<unknown> {
        try {
            const body = await response.json();
            return body?.data?.notiSn ?? body?.data ?? body?.notiSn ?? null;
        }
        catch {
            return null;
        }
    }
    test('Notification: Real-time Delivery and Read Flow', async ({ request, page }) => {
        const testTitle = `E2E_Notif_${Date.now()}`;
        const testMessage = 'System integrity check required for the communication node.';
        console.log('>>> Waiting for WebSocket connection...');
        const headerApi = trackApiRequests(page);
        // [2026-09-25] 연결 상태 문구는 연결만 말한다('실시간 연결됨' | '연결 끊김'). 종전 문구는 집계
        //   가용 여부까지 섞어('통계 수신 중'·'통계 수신 대기 중'·'일부 통계 확인 불가') 게시글·알림 집계가
        //   실패하면 연결이 멀쩡해도 이 대기가 실패했다. 집계 상태는 이 여정이 보는 대상이 아니다.
        await expect(page.getByRole('status').filter({ hasText: /^실시간 연결됨$/ })).toBeVisible({ timeout: 15000 });
        // 남은 알림으로도 건수는 0보다 크다 — 발행 전 건수를 읽어 두고 새 알림이 건수를 늘리는지 본다. 연결되면 머리글이 건수를
        //   다시 읽으므로 그 조회가 끝난 뒤에 읽는다(진행 중인 조회가 발행 뒤 끝나면 실시간 반영 없이도 건수가 는다).
        await headerApi.settled(page.locator('#e2e-bell-button'));
        const unreadBefore = await notificationPage.getUnreadCount();
        console.log('>>> Step 1: Creating notification via API');
        // Create notification for the current user (webmaster)
        const response = await request.post(`${API_BASE}/notifications`, {
            headers: {
                'Authorization': `Bearer ${adminToken}`,
                'Content-Type': 'application/json'
            },
            data: {
                notiTtlNm: testTitle,
                notiCn: testMessage,
                readYn: 'N',
                rcvrId: 'webmaster'
            }
        });
        console.log(`>>> API Response Status: ${response.status()}`);
        if (!response.ok()) {
            const errorText = await response.text();
            console.log(`>>> API Error Body: ${errorText}`);
        }
        expect(response.ok()).toBeTruthy();
        const createdId = await createdNotificationId(response);
        try {
            console.log('>>> Step 2: Verifying real-time badge update');
            // Wait for WebSocket delivery or polling update
            await expect(async () => {
                const count = await notificationPage.getUnreadCount();
                console.log(`>>> Current Unread Count: ${count}`);
                // 다른 작업자가 같은 계정에 알림을 더할 수 있어 정확히 +1 이 아니라 증가를 본다.
                expect(count, '새 알림이 읽지 않은 건수에 더해져야 한다').toBeGreaterThan(unreadBefore);
            }).toPass({ timeout: 15000 });
            console.log('>>> Step 3: Inspecting notification drawer');
            await notificationPage.openNotificationDrawer();
            await notificationPage.verifyNotificationExists(testTitle);
            console.log('>>> Step 4: Marking notification as read');
            await notificationPage.markNotificationAsRead(testTitle);
            console.log('>>> Step 5: Verifying read status persistence');
            // Refresh page to ensure state is saved in DB
            await page.reload();
            await page.waitForLoadState('networkidle');
            await notificationPage.openNotificationDrawer();
            await notificationPage.expectNotificationRead(testTitle);
            await notificationPage.closeNotificationDrawer();
            console.log('>>> Notification workflow verified successfully!');
        }
        finally {
            await deleteNotification(request, createdId);
        }
    });
    test('Notification: Long Content and UI Stability', async ({ request }) => {
        const testTitle = `Looong_Title_${Date.now()}`;
        const testMessage = 'A'.repeat(500) + ' [END]'; // Very long content
        console.log('>>> Step 1: Creating long notification');
        const longRes = await request.post(`${API_BASE}/notifications`, {
            headers: { 'Authorization': `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
            data: { notiTtlNm: testTitle, notiCn: testMessage, rcvrId: 'webmaster' }
        });
        const longId = await createdNotificationId(longRes);
        try {
            console.log('>>> Step 2: Verifying UI stability in drawer');
            await notificationPage.openNotificationDrawer();
            // 화면에서 말줄임되더라도 접근 가능한 제목과 카드 상태 계약은 전체 제목을 유지한다.
            const partialTitle = testTitle.substring(0, 15);
            const notificationItem = notificationPage.getUnreadNotificationCard(new RegExp(partialTitle));
            await expect(notificationItem).toBeVisible({ timeout: 10000 });
            // Verify content is visible
            const contentLocator = notificationItem.locator('p');
            await expect(contentLocator).toBeVisible();
            // 화면은 두 줄로 말줄임할 뿐 본문을 자르지 않는다 — 끝 표지까지 전체 본문이 실려야 한다.
            await expect(contentLocator).toHaveText(testMessage);
            // 종전 LayoutBreathingGuard는 임의 보정계수로 밀도를 계산한 뒤 경고만 남겨 항상 green이었다.
            // 긴 단어가 실제 카드 폭을 넘지 않는다는 사용자 관찰 가능 계약을 직접 검증한다.
            const { scrollWidth, clientWidth } = await notificationItem.evaluate((element) => ({
                scrollWidth: element.scrollWidth,
                clientWidth: element.clientWidth,
            }));
            expect(scrollWidth, `긴 알림이 카드 너비를 넘침 (scrollWidth=${scrollWidth}, clientWidth=${clientWidth})`).toBeLessThanOrEqual(clientWidth + 1);
            await notificationPage.closeNotificationDrawer();
        }
        finally {
            await deleteNotification(request, longId);
        }
    });
    test('Notification: Hub Search and Filter Verification', async ({ request, page }) => {
        // [E2E 감사 B] isVisible 가드 + count>=0(수학적 항상참) 제거 —
        // 고유 태그 알림을 seed한 뒤 검색해 실제로 필터링되어 노출되는지 단언한다.
        // [2026-11-10] 검색·읽음 조건이 결과를 실제로 바꾸는지 본다. 종전에는 seed 한 알림(가장 최근)이 보이는지만 봐서, 거르지
        //   않아도 첫 쪽에 있는 그 알림으로 통과했다. 이제 태그가 다른 알림이 검색 뒤 빠지고, 읽은 알림이 '읽지 않은 알림' 에서
        //   빠지는 것을 그 조건으로 다시 읽은 서버 응답과 함께 확인한다.
        const uniqueTag = `HubSearch_${Date.now()}`;
        const unreadTitle = `${uniqueTag}_unread`;
        const seenTitle = `${uniqueTag}_seen`;
        const otherTitle = `HubOther_${Date.now()}`;
        const headers = { 'Authorization': `Bearer ${adminToken}`, 'Content-Type': 'application/json' };
        const seedIds: unknown[] = [];
        const seed = async (title: string) => {
            const seedRes = await request.post(`${API_BASE}/notifications`, {
                headers,
                data: { notiTtlNm: title, notiCn: 'Hub search filter validation payload.', readYn: 'N', rcvrId: 'webmaster' }
            });
            expect(seedRes.ok(), `알림 seed 실패: ${seedRes.status()}`).toBeTruthy();
            const id = await createdNotificationId(seedRes);
            seedIds.push(id);
            return id;
        };
        // seed 는 열린 홈의 머리글 알림에 실시간으로 닿아 재조회를 부를 수 있다 — 그 조회가 끝난 뒤 홈을 떠난다.
        const homeApi = trackApiRequests(page);
        try {
            await seed(unreadTitle);
            const seenId = await seed(seenTitle);
            await seed(otherTitle);
            const read = await request.post(`${API_BASE}/notifications/${seenId}/read`, { headers });
            expect(read.ok(), `알림 읽음 처리 실패: ${read.status()}`).toBeTruthy();
            await homeApi.settled(page.getByRole('heading', { level: 1, name: '업무 홈' }));
            console.log('>>> Navigating to Notification Hub');
            const api = trackApiRequests(page);
            await page.goto('/admin/notifications');
            const heading = page.getByRole('heading', { level: 1, name: '알림 센터' });
            await expect(heading).toBeVisible({ timeout: 15000 });
            const rows = page.getByRole('table', { name: '받은 알림 목록' }).getByRole('row');
            // 거르기 전에는 셋 다 첫 쪽에 있다(받은 순서의 최신이다).
            for (const title of [unreadTitle, seenTitle, otherTitle]) {
                await expect(rows.filter({ hasText: title })).toHaveCount(1, { timeout: 15000 });
            }
            const searchInput = page.getByLabel('알림 검색어');
            await waitForHydration(searchInput);
            await searchInput.fill(uniqueTag);
            await Promise.all([
                page.waitForResponse(response => listedWith(response.url(), { searchWrd: uniqueTag, readYn: null }) && response.ok()),
                searchInput.press('Enter'),
            ]);
            // 검색 결과에 seed한 항목이 반드시 나타나야 하고, 태그가 다른 알림은 빠진다.
            await expect(rows.filter({ hasText: unreadTitle })).toHaveCount(1);
            await expect(rows.filter({ hasText: seenTitle })).toHaveCount(1);
            await expect(rows.filter({ hasText: otherTitle })).toHaveCount(0);
            // 읽음 조건 — '읽지 않은 알림' 은 서버에 readYn=N 으로 다시 묻고, 읽은 알림은 빠진다.
            const readFilter = page.getByRole('group', { name: '읽음 조건' });
            await Promise.all([
                page.waitForResponse(response => listedWith(response.url(), { searchWrd: uniqueTag, readYn: 'N' }) && response.ok()),
                readFilter.getByRole('button', { name: /^읽지 않은 알림/ }).click(),
            ]);
            await expect(readFilter.getByRole('button', { name: /^읽지 않은 알림/ })).toHaveAttribute('aria-pressed', 'true');
            await expect(rows.filter({ hasText: unreadTitle })).toHaveCount(1);
            await expect(rows.filter({ hasText: seenTitle })).toHaveCount(0);
            // '전체 알림' 으로 돌아가면 읽은 알림이 다시 보인다(같은 조건의 앞선 응답을 다시 쓴다 — 조회 캐시 60초).
            await readFilter.getByRole('button', { name: '전체 알림', exact: true }).click();
            await expect(rows.filter({ hasText: seenTitle })).toHaveCount(1);
            await api.settled(heading);
        }
        finally {
            await page.goto('about:blank');
            for (const id of seedIds) await deleteNotification(request, id);
        }
    });
    /*
     * [2026-11-10] 관리자 발송 — 화면에서 수신자를 고르고 보내면 서버가 수신자마다 알림을 만든다. 수신자는 일반 사용자
     * (TEST1)이고, 그 사람의 알림함은 그 사람의 자격(userRequest)으로 읽는다. 수신자 로그인을 새로 하지 않는다(공유 세션 보존).
     */
    test('Notification: 관리자가 화면에서 보낸 알림이 수신자 알림함에 남는다', async ({ page, userRequest }) => {
        const meRes = await userRequest.get('/api/v1/users/me');
        expect(meRes.status(), '수신자 프로필 조회').toBe(200);
        const recipient = (await meRes.json()).data as { esntlId: string; userNm: string };
        expect(recipient.esntlId).toBeTruthy();
        expect(recipient.userNm?.length ?? 0, '수신자 찾기는 이름 두 글자 이상으로 찾는다').toBeGreaterThanOrEqual(2);
        const title = `E2E_Dispatch_${Date.now()}`;
        const inbox = async () => {
            const response = await userRequest.get('/api/v1/notifications', { params: { searchWrd: title, page: 1, size: 10 } });
            expect(response.status(), '수신자 알림함 조회').toBe(200);
            return ((await response.json()).data?.list ?? []) as { notiSn: number; notiTtlNm: string }[];
        };
        try {
            await page.goto('/admin/notifications');
            await expect(page.getByRole('heading', { level: 1, name: '알림 센터' })).toBeVisible({ timeout: 15000 });
            await page.getByRole('button', { name: '알림 보내기', exact: true }).click();
            const dialog = page.getByRole('dialog', { name: '알림 보내기' });
            await expect(dialog).toBeVisible();
            await dialog.getByRole('button', { name: '수신자 찾기', exact: true }).click();
            const picker = page.getByRole('dialog', { name: '알림 수신자 찾기' });
            await picker.getByLabel('사용자 검색어 입력').fill(recipient.userNm);
            await picker.getByRole('button', { name: '검색', exact: true }).click();
            // 같은 이름의 다른 계정이 있어도 수신자의 내부 식별자로 그 사람을 고른다.
            await picker.getByRole('checkbox', { name: `${recipient.userNm} 선택`, exact: true })
                .and(picker.locator(`[id="recipient-user-${recipient.esntlId}"]`))
                .check();
            await picker.getByRole('button', { name: /^선택 추가/ }).click();
            await expect(picker).toBeHidden();
            await expect(dialog.getByRole('list', { name: '선택된 수신자' })).toContainText(recipient.userNm);
            await dialog.getByRole('textbox', { name: '제목 (필수)', exact: true }).fill(title);
            await dialog.getByRole('textbox', { name: '내용 (필수)', exact: true }).fill('관리자 화면 발송 여정이 보낸 알림입니다.');
            const [dispatched] = await Promise.all([
                page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/admin/notifications/dispatch'
                    && response.request().method() === 'POST'),
                dialog.getByRole('button', { name: '알림 보내기 (1명)', exact: true }).click(),
            ]);
            expect(dispatched.status(), '알림 발송').toBe(200);
            expect((await dispatched.json()).data, '한 명에게 보냈다').toBe(1);
            await expect(dialog).toBeHidden();
            // 수신자의 알림함에 정확히 그 알림 하나가 있다.
            await expect.poll(async () => (await inbox()).map(item => item.notiTtlNm), { timeout: 15000 }).toEqual([title]);
        }
        finally {
            for (const item of await inbox()) {
                const removed = await userRequest.delete(`/api/v1/notifications/${item.notiSn}`);
                expect(removed.status(), '수신자 알림 정리').toBe(200);
            }
        }
    });
});

test('Notification: 일반 사용자 알림함의 페이지 이동·갱신·읽음·열기·삭제가 서버 상태에 반영된다', async ({ adminRequest, request, actorPage, baseURL }) => {
    if (!baseURL) throw new Error('알림 여정에는 격리 브라우저 URL이 필요합니다.');
    const recipient = await createVisualAdmin(adminRequest, baseURL, { group: 'ROLE_USER' });
    const keyword = '수신함 검증 알림';
    const title = (index: number) => `${keyword} ${index}`;
    const inbox = async () => {
        const response = await request.get(`${API_BASE}/notifications`, {
            headers: recipient.authorization,
            params: { searchWrd: keyword, page: 1, size: 50 },
        });
        expect(response.status(), '일반 사용자 본인의 알림 조회').toBe(200);
        return (await response.json()).data.list as { notiTtlNm: string; readYn: string }[];
    };
    try {
        for (let index = 1; index <= 11; index++) {
            const sent = await adminRequest.post('/api/v1/admin/notifications/dispatch', {
                data: {
                    recipients: [{ esntlId: recipient.esntlId }],
                    notiTtlNm: title(index),
                    notiCn: '알림 동작 검증용 내용',
                    linkUrl: '/',
                },
            });
            expect(sent.status(), '전용 수신자에게 알림 준비').toBe(200);
            expect((await sent.json()).data).toBe(1);
        }
        const { page } = await actorPage({ storageState: recipient.storageState });
        await page.goto('/admin/notifications');
        const table = page.getByRole('table', { name: '받은 알림 목록' });
        const row = (index: number) => table.getByRole('row').filter({
            has: page.getByText(title(index), { exact: true }),
        });
        const search = page.getByLabel('알림 검색어');
        await waitForHydration(search);
        await search.fill(keyword);
        await Promise.all([
            page.waitForResponse(response => listedWith(response.url(), { searchWrd: keyword, readYn: null }) && response.ok()),
            search.press('Enter'),
        ]);
        await expect(row(11)).toBeVisible();
        await expect(row(1)).toBeVisible();
        await page.getByRole('combobox', { name: '페이지당 항목 수' }).click();
        await page.getByRole('option', { name: '10개씩' }).click();
        await expect(row(1)).toHaveCount(0);
        await page.getByRole('button', { name: '다음 페이지' }).click();
        await expect(row(1)).toBeVisible();
        await expect(row(11)).toHaveCount(0);

        const [refreshed] = await Promise.all([
            page.waitForResponse(response => {
                const url = new URL(response.url());
                return listedWith(response.url(), { searchWrd: keyword, readYn: null }) && url.searchParams.get('page') === '2';
            }),
            page.getByRole('button', { name: '알림 목록 새로고침' }).click(),
        ]);
        expect(refreshed.status(), '같은 알림 페이지를 다시 조회').toBe(200);
        await expect(row(1)).toBeVisible();

        await row(1).getByRole('button', { name: `${title(1)} 읽음 처리` }).click();
        await expect.poll(async () => (await inbox()).find(item => item.notiTtlNm === title(1))?.readYn).toBe('Y');
        await expect(row(1).getByRole('button', { name: `${title(1)} 읽음 처리` })).toHaveCount(0);
        await page.getByRole('button', { name: '이전 페이지' }).click();
        await row(11).getByRole('button', { name: `${title(11)} 열기` }).click();
        await expect(page.getByRole('heading', { level: 1, name: '업무 홈' })).toBeVisible();
        await expect.poll(async () => (await inbox()).find(item => item.notiTtlNm === title(11))?.readYn).toBe('Y');

        const api = trackApiRequests(page);
        await page.goto('/admin/notifications');
        await expect(row(11)).toBeVisible();
        await expect(page.getByRole('button', { name: '알림 보내기', exact: true })).toHaveCount(0);
        await page.getByRole('button', { name: '받은 알림 모두 읽음', exact: true }).click();
        await expect.poll(async () => (await inbox()).filter(item => item.readYn === 'Y').length).toBe(11);
        await expect(page.getByRole('button', { name: '받은 알림 모두 읽음', exact: true })).toBeDisabled();

        await row(11).getByRole('button', { name: `${title(11)} 삭제` }).click();
        await page.getByRole('dialog', { name: '알림 삭제' }).getByRole('button', { name: '삭제', exact: true }).click();
        // 대화상자가 표를 숨긴 동안에도 행이 0개로 보인다. 삭제 응답과 목록 갱신이 끝난 뒤 확인한다.
        await api.settled(search);
        await expect(row(11)).toHaveCount(0);
        await expect.poll(async () => (await inbox()).map(item => item.notiTtlNm)).not.toContain(title(11));
        await page.goto('about:blank');
    } finally {
        await recipient.dispose();
    }
});

test('Notification: 참조 알림을 끄면 벨에 오지 않고 참조함에는 남으며, 결재 차례 알림은 그대로 온다', async ({ adminRequest, request, actorPage, baseURL }) => {
    if (!baseURL) throw new Error('알림 여정에는 격리 브라우저 URL이 필요합니다.');
    const recipient = await createVisualAdmin(adminRequest, baseURL, { group: 'ROLE_USER' });
    const approver = await createVisualAdmin(adminRequest, baseURL, { group: 'ROLE_USER' });
    const taskCode = 'E2ETASK';
    const marker = `수신 설정 ${recipient.userId}`;
    const submit = async (title: string, data: Record<string, unknown>) => {
        const submitted = await adminRequest.post('/api/v1/approvals', { data: { taskSeCd: taskCode, docTtl: `${marker} ${title}`, ...data } });
        expect(submitted.status(), `${title} 상신`).toBe(201);
    };
    /** 결재는 알림을 같은 트랜잭션에 저장하므로, 상신 응답을 받은 뒤 빠진 것은 늦은 것이 아니라 만들지 않은 것이다. */
    const inbox = async () => {
        const response = await request.get(`${API_BASE}/notifications`, {
            headers: recipient.authorization, params: { searchWrd: marker, page: 1, size: 50 },
        });
        expect(response.status(), '받은 알림 조회').toBe(200);
        const list = (await response.json()).data.list as { notiTtlNm: string; notiSeNm: string }[];
        return list.map(item => `${item.notiSeNm}: ${item.notiTtlNm}`);
    };
    try {
        await adminRequest.post('/api/v1/admin/system/codes/detail', {
            data: { cdId: 'COM075', dtlCd: taskCode, dtlCdNm: 'E2E 업무', dtlCdExpln: 'e2e 결재 완주용', useYn: 'Y' },
        });
        const { page } = await actorPage({ storageState: recipient.storageState });
        await page.goto('/admin/notifications');
        const openSettings = page.getByRole('button', { name: '수신 설정', exact: true });
        await waitForHydration(openSettings);
        await openSettings.click();
        const dialog = page.getByRole('dialog', { name: '알림 수신 설정' });
        const references = dialog.getByRole('switch', { name: '참조 문서' });
        await expect(references).toBeChecked();
        await expect(dialog.getByRole('region', { name: '항상 받는 알림' })).toContainText('내가 처리할 결재');
        // 스위치는 저장 전에 바뀔 수 있다. 다음 상신은 서버가 설정을 저장한 뒤에 보낸다.
        const toggleReferences = async () => {
            const [saved] = await Promise.all([
                page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/notifications/settings' && response.request().method() === 'PUT'),
                references.click(),
            ]);
            expect(saved.status(), '수신 설정 저장').toBe(200);
            await expect(references).toHaveAttribute('aria-busy', 'false');
        };
        await toggleReferences();
        await expect(references).not.toBeChecked();

        await submit('참조로 지정', { stages: [{ kind: 'APPROVAL', approverIds: [approver.esntlId] }], references: [recipient.esntlId] });
        expect(await inbox()).toEqual([]);
        await submit('결재 차례', { stages: [{ kind: 'APPROVAL', approverIds: [recipient.esntlId] }] });
        expect(await inbox()).toEqual(['내가 처리할 결재: 결재 순서 도래']);

        // 벨에는 결재 차례 하나만 온다. 새 계정이라 읽지 않은 알림이 이것뿐이다.
        await page.reload();
        const bell = page.getByRole('button', { name: '알림, 읽지 않음 1건' });
        await expect(bell).toBeVisible();
        await waitForHydration(bell);
        await bell.click();
        const drawer = page.getByRole('dialog', { name: '알림 센터' });
        await expect(drawer).toContainText('결재 순서 도래');
        await expect(drawer).not.toContainText('참조로 지정되었습니다');
        await page.keyboard.press('Escape');
        await expect(drawer).toHaveCount(0);

        // 다시 열어도 꺼져 있고, 분류로 거르면 결재 차례 알림만 보인다.
        const table = page.getByRole('table', { name: '받은 알림 목록' });
        const turn = table.getByRole('row').filter({ hasText: `${marker} 결재 차례` });
        await expect(turn).toContainText('내가 처리할 결재');
        await waitForHydration(openSettings);
        const category = page.getByRole('combobox', { name: '알림 분류' });
        await expect(category).toBeEnabled();
        await category.click();
        await page.getByRole('option', { name: '쪽지', exact: true }).click();
        await expect(table).toContainText('이 분류에 알림이 없습니다.');
        await category.click();
        await page.getByRole('option', { name: '결재', exact: true }).click();
        await expect(turn).toBeVisible();

        await openSettings.click();
        await expect(references).not.toBeChecked();
        await toggleReferences();
        await expect(references).toBeChecked();
        await submit('다시 켠 뒤 참조', { stages: [{ kind: 'APPROVAL', approverIds: [approver.esntlId] }], references: [recipient.esntlId] });
        expect((await inbox()).sort()).toEqual(['내가 처리할 결재: 결재 순서 도래', '참조 문서: 참조로 지정되었습니다']);

        const api = trackApiRequests(page);
        await dialog.getByRole('button', { name: '닫기', exact: true }).last().click();
        await expect(dialog).toHaveCount(0);
        await api.settled(openSettings);
        // 알림을 끈 동안 지정된 문서도 참조함에는 그대로 있다.
        await page.goto('/approvals?tab=REFERENCED');
        await expect(page.getByRole('tab', { name: '참조된 결재' })).toHaveAttribute('aria-selected', 'true');
        await expect(page.getByText(`${marker} 참조로 지정`, { exact: true }).first()).toBeVisible();
        await page.goto('about:blank');
    } finally {
        await approver.dispose();
        await recipient.dispose();
    }
});

/** 알림 센터 목록 조회의 조건이 기대와 같은가. readYn 이 null 이면 읽음 조건 없이(전체) 물은 조회다. */
function listedWith(url: string, expected: { searchWrd: string; readYn: string | null }): boolean {
    const parsed = new URL(url);
    return parsed.pathname === '/api/v1/notifications'
        && parsed.searchParams.get('searchWrd') === expected.searchWrd
        && parsed.searchParams.get('readYn') === expected.readYn;
}
