import { randomUUID } from 'node:crypto';
import { expect, test } from '../fixtures/browser-test';
import { trackApiRequests } from '../fixtures/hydration';
import { screenDate, screenYmd } from '../helpers/screen-date';
import { deleteOwnedVersionedFixture } from '../helpers/versioned-cleanup';
import { SearchPage } from '../pages/SearchPage';

test.describe('전역 검색', () => {
    const ADMIN_STORAGE_STATE = 'playwright/.auth/admin.json';
    test.use({ storageState: ADMIN_STORAGE_STATE });
    test.describe('Admin Observability & Workspace Intelligence', () => {
        test('전역 검색어가 URL에 반영되고 결과 없음 안내를 표시한다', async ({ page }) => {
            const search = new SearchPage(page);
            const entryRequests = trackApiRequests(page);
            await search.navigate();
            await entryRequests.settled(page.getByLabel('통합검색어'));
            const resultRequests = trackApiRequests(page);
            console.log('>>> Searching for non-existent keyword');
            await search.performSearch('XYZ_NON_EXISTENT_KEYWORD_123');
            console.log('>>> Verifying empty state message');
            await search.verifyNoResults();
            await resultRequests.settled(page.getByLabel('통합검색어'));
        });

        test('본문에만 있는 말과 일정·보고를 함께 찾아 그 자료를 바로 연다', async ({ page, adminRequest, userRequest }) => {
            const bbsId = 'BBSMSTR_DDDDDDDDDDDD';
            const marker = `찾기${randomUUID().slice(0, 8)}`;
            const postTitle = `E2E 본문검색 ${Date.now()}`;
            const owned: { path: string; versioned: boolean }[] = [];
            const create = async (path: string, data: object) => {
                const response = await adminRequest.post(path, { data });
                expect(response.status(), await response.text()).toBe(201);
                return (await response.json()).data as number;
            };
            const section = (name: string) => page.locator('section').filter({ has: page.getByRole('heading', { name, exact: true }) });
            const searchAgain = async (keyword: string) => {
                await page.goto(`/search?q=${encodeURIComponent(keyword)}`);
            };
            try {
                // 서식이 낱말 가운데를 가르고, 태그 이름과 링크 주소가 본문에 있다.
                const post = await create('/api/v1/boards/posts', { bbsId, pstTtl: postTitle,
                    pstCn: `<p>회의실 <strong>${marker.slice(0, 4)}</strong>${marker.slice(4)} 규정은 <a href="https://example.com/hidden-${marker}">여기</a></p>` });
                owned.push({ path: `/api/v1/boards/${bbsId}/posts/${post}`, versioned: false });
                const schedule = await create('/api/v1/schedules', { schdlNm: `일정 ${marker}`, schdlSeCd: '2', schdlBgngYmd: screenYmd() });
                owned.push({ path: `/api/v1/schedules/${schedule}`, versioned: true });
                const receiver = (await (await userRequest.get('/api/v1/users/me')).json()).data as { esntlId: string };
                const memo = await create('/api/v1/memo-reports', { rptTtl: `보고 ${marker}`, memoRptYmd: screenYmd(), rptrId: receiver.esntlId, rptCn: '메모 내용' });
                owned.push({ path: `/api/v1/memo-reports/${memo}`, versioned: true });

                await searchAgain(`${marker} 규정`);
                const found = section('게시글').getByRole('link').filter({ hasText: postTitle });
                await expect(found).toContainText(`회의실 ${marker} 규정은 여기`);
                for (const name of ['업무', '일정', '결재', '보고']) await expect(page.getByRole('tab', { name: new RegExp(`^${name} \\d+ ?건$`) })).toBeVisible();
                await searchAgain(`hidden-${marker}`);
                await expect(page.getByText('일치하는 결과가 없습니다.')).toBeVisible();

                await searchAgain(marker);
                const event = section('일정').getByRole('link').filter({ hasText: `일정 ${marker}` });
                await expect(event).toContainText(screenDate());
                await expect(event).toHaveAttribute('href', `/smart-toolkit/schedule/${schedule}`);
                await section('보고').getByRole('link').filter({ hasText: `보고 ${marker}` }).click();
                await expect(page.getByRole('dialog', { name: `보고 ${marker}`, exact: true })).toContainText('메모 내용');
                await expect(page).toHaveURL(/\/reports\/sent$/);
            } finally {
                await page.goto('about:blank');
                for (const { path, versioned } of owned.reverse()) {
                    const removed = versioned ? await deleteOwnedVersionedFixture(adminRequest, path) : await adminRequest.delete(path);
                    expect(removed.status(), `이 시험이 만든 자료를 지운다: ${path}`).toBe(200);
                }
            }
        });

        test('통합 검색에서 게시글·임직원·권한 범위 메뉴 바로가기를 조회하고 이동한다', async ({ page, userPage, adminRequest }) => {
            const bbsId = 'BBSMSTR_DDDDDDDDDDDD';
            const marker = randomUUID().slice(0, 8);
            const postTitle = `E2E 통합검색 게시글 ${marker}`;
            let pstSn: number | undefined;

            try {
                const meRes = await adminRequest.get('/api/v1/users/me');
                expect(meRes.status()).toBe(200);
                const me = (await meRes.json()).data as { userNm?: string };
                expect(me.userNm && me.userNm.trim().length >= 2).toBe(true);

                const created = await adminRequest.post('/api/v1/boards/posts', {
                    data: { bbsId, pstTtl: postTitle, pstCn: '<p>통합 검색 E2E 왕복 본문입니다.</p>' },
                });
                expect(created.status()).toBe(201);
                pstSn = (await created.json()).data as number;
                expect(Number.isSafeInteger(pstSn) && pstSn > 0).toBe(true);

                await test.step('게시글 키워드 검색 후 상세 화면으로 이동한다', async () => {
                    const articleEntryRequests = trackApiRequests(page);
                    await page.goto('/search');
                    const input = page.getByLabel('통합검색어');
                    // 검색은 native GET 문서 이동이다. 떠나는 문서의 요청을 먼저 끝내고 다음 문서를 별도로 추적한다.
                    await articleEntryRequests.settled(input);
                    const articleSearchRequests = trackApiRequests(page);
                    const [articleRes] = await Promise.all([
                        page.waitForResponse(res => new URL(res.url()).pathname === '/api/v1/boards/search'
                            && res.request().method() === 'GET'),
                        (async () => {
                            await input.fill(postTitle);
                            await page.getByRole('button', { name: '검색 실행', exact: true }).click();
                        })(),
                    ]);
                    expect(articleRes.status()).toBe(200);
                    const articleSection = page.locator('section').filter({
                        has: page.getByRole('heading', { name: '게시글', exact: true }),
                    });
                    await expect(articleSection).toBeVisible();
                    const postLink = articleSection.getByRole('link').filter({ hasText: postTitle });
                    await expect(postLink).toBeVisible();
                    await articleSearchRequests.settled(postLink);
                    const articleNavRequests = trackApiRequests(page);
                    await postLink.click();
                    await expect(page).toHaveURL(new RegExp(`/admin/community/boards/detail\\?bbsId=${bbsId}&pstSn=${pstSn}`));
                    const detailHeading = page.getByRole('heading', { name: postTitle, exact: true });
                    await expect(detailHeading).toBeVisible();
                    await articleNavRequests.settled(detailHeading);
                });

                await test.step('임직원 성명 키워드 검색 결과를 표시한다', async () => {
                    const userEntryRequests = trackApiRequests(page);
                    await page.goto('/search');
                    const input = page.getByLabel('통합검색어');
                    await userEntryRequests.settled(input);
                    const userSearchRequests = trackApiRequests(page);
                    const [userRes] = await Promise.all([
                        page.waitForResponse(res => new URL(res.url()).pathname === '/api/v1/users/search'
                            && res.request().method() === 'GET'),
                        (async () => {
                            await input.fill(me.userNm!);
                            await page.getByRole('button', { name: '검색 실행', exact: true }).click();
                        })(),
                    ]);
                    expect(userRes.status()).toBe(200);
                    const userSection = page.locator('section').filter({
                        has: page.getByRole('heading', { name: '임직원', exact: true }),
                    });
                    await expect(userSection).toBeVisible();
                    await expect(userSection).toContainText(me.userNm!);
                    await userSearchRequests.settled(input);
                });

                await test.step('메뉴 바로가기는 사용자 권한 범위로 거르고 선택 시 해당 화면으로 이동한다', async () => {
                    const userEntryRequests = trackApiRequests(userPage);
                    await userPage.goto('/search');
                    const userInput = userPage.getByLabel('통합검색어');
                    await userEntryRequests.settled(userInput);
                    const userRequests = trackApiRequests(userPage);
                    await userInput.fill('포상');
                    await userPage.getByRole('button', { name: '검색 실행', exact: true }).click();
                    await expect(userPage).toHaveURL(/\/search\?q=/);
                    await userRequests.settled(userPage.getByLabel('통합검색어'));
                    await expect(userPage.locator('a[href="/admin/operation/rewards"]')).toHaveCount(0);

                    const adminEntryRequests = trackApiRequests(page);
                    await page.goto('/search');
                    const adminInput = page.getByLabel('통합검색어');
                    await adminEntryRequests.settled(adminInput);
                    const adminSearchRequests = trackApiRequests(page);
                    await adminInput.fill('포상');
                    await page.getByRole('button', { name: '검색 실행', exact: true }).click();
                    const menuSection = page.locator('section').filter({
                        has: page.getByRole('heading', { name: '바로가기', exact: true }),
                    });
                    await expect(menuSection).toBeVisible();
                    const rewardShortcut = menuSection.locator('a[href="/admin/operation/rewards"]');
                    await expect(rewardShortcut).toBeVisible();
                    await adminSearchRequests.settled(rewardShortcut);
                    const adminRequests = trackApiRequests(page);
                    await rewardShortcut.click();
                    await expect(page).toHaveURL(/\/admin\/operation\/rewards/);
                    await expect(page.getByRole('heading', { name: '포상 기록 관리', exact: true })).toBeVisible();
                    await adminRequests.settled(page.getByRole('button', { name: '포상 목록 새로고침', exact: true }));
                });
            } finally {
                try {
                    await Promise.allSettled([page.goto('about:blank'), userPage.goto('about:blank')]);
                } finally {
                    if (pstSn !== undefined && Number.isSafeInteger(pstSn) && pstSn > 0) {
                        expect((await adminRequest.delete(`/api/v1/boards/${bbsId}/posts/${pstSn}`)).status()).toBe(200);
                    }
                }
            }
        });
    });
});
