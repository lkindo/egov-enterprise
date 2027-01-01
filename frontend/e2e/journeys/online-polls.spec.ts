import { screenDate } from '../helpers/screen-date';
import {
  button,
  visibleText,
  labelled,
  click,
  readData,
  writeData,
  waitForAction,
  openScreen,
  uniqueSuffix,
  prefix,
  sys,
} from '../helpers/list-journey';
import { assertIsolatedTarget } from '../../../scripts/e2e-isolation.mjs';

import { randomUUID } from 'node:crypto';
import { expect,test } from '../fixtures/browser-test';
import { deleteOwnedVersionedFixture } from '../helpers/versioned-cleanup';
import { SurveyPage } from '../pages/SurveyPage';
/** 화면 동작이 부른 응답을 기다리는 상한 — 요청이 나가지 않으면 시험 제한 시간까지 매달리지 않고 실패해 정리가 돈다. */
const RESPONSE_WAIT = { timeout: 20_000 };
test.describe('Public Engagement & Experience', () => {
    test("온라인 투표 생성 → 일반 사용자 참여 → 관리자 목록 검색", async ({ adminPage, userPage }) => {
        const surveyTitle = `E2E Poll ${Date.now()}-${Math.floor(Math.random() * 1000)}`;
        const searchKeyword = surveyTitle;
        const adminSurvey = new SurveyPage(adminPage);
        const userSurvey = new SurveyPage(userPage);
        let pollSn: number;
        await test.step('Admin: Create and Publish Survey', async () => {
            console.log(`>>> Creating survey: ${surveyTitle}`);
            pollSn = await adminSurvey.createBasicSurvey(surveyTitle);
            console.log(`>>> Created pollSn: ${pollSn}`);
            // Verify in inventory
            await adminSurvey.gotoManage();
            await adminSurvey.searchAndWait(searchKeyword, surveyTitle);
            // 빈 결과 문구('"<검색어>"에 대한 검색 결과가 없습니다.')도 제목을 품는다 — 행만 갖는 이름 칸의 번호로 이 여론조사의 행을 찾는다.
            const surveyCell = adminPage.locator('td[data-label="여론조사 명칭"]').filter({ hasText: `번호: ${pollSn}` });
            await expect(surveyCell, '등록한 여론조사가 관리 목록에 한 행으로 보여야 한다').toHaveCount(1);
            await expect(surveyCell).toContainText(surveyTitle);
            // 서버가 검색어를 버리면 최근 등록 순 첫 쪽에 이 행이 그대로 남는다 — 없는 이름의 빈 결과로 거름을 확인한다.
            const missingKeyword = `${surveyTitle}-없음`;
            await adminSurvey.searchAndWait(missingKeyword);
            await expect(adminPage.getByText(`"${missingKeyword}"에 대한 검색 결과가 없습니다.`, { exact: true })).toBeVisible();
            await expect(surveyCell).toHaveCount(0);
        });
        await test.step('User: Vote via API (API-first, no UI flakiness)', async () => {
            console.log(`>>> Voting on survey pollSn: ${pollSn}`);
            // Navigate to ensure userPage has a valid session context with localStorage
            await userPage.goto('/admin/survey/polls/participate');
            await userPage.waitForLoadState('domcontentloaded');
            // Cast vote directly via API using userPage's auth context
            await userSurvey.voteByPollSn(pollSn);
            console.log(`>>> Vote completed for poll: ${pollSn}`);
        });
        await test.step('Admin: Verify Statistics', async () => {
            console.log(`>>> Verifying survey results`);
            await adminSurvey.checkResults(searchKeyword, surveyTitle);
        });
        await test.step('관리자: 결과 통계 탭에서 여론조사명으로 검색해 응답 수를 확인한다', async () => {
            await adminPage.goto('/admin/survey/hub?tab=stats');
            const main = adminPage.locator('main#main-content').filter({ visible: true });
            await expect(main.getByRole('heading', { level: 1, name: '여론조사 통계', exact: true })).toBeVisible({ timeout: 30000 });
            const searchStats = async (keyword: string) => {
                await main.getByRole('textbox', { name: '여론조사명', exact: true }).fill(keyword);
                const [listed] = await Promise.all([
                    adminPage.waitForResponse((response) => {
                        const url = new URL(response.url());
                        return url.pathname === '/api/v1/polls' && response.request().method() === 'GET'
                            && url.searchParams.get('kind') === 'SATISFACTION' && url.searchParams.get('keyword') === keyword;
                    }, RESPONSE_WAIT),
                    main.getByRole('button', { name: '조회', exact: true }).click(),
                ]);
                expect(listed.status(), '여론조사 통계 검색이 성공해야 한다').toBe(200);
            };
            const total = main.getByText('조건에 맞는 여론조사', { exact: true }).locator('xpath=following-sibling::p[1]');
            await searchStats(surveyTitle);
            const row = main.getByRole('row').filter({ hasText: surveyTitle });
            await expect(row, '검색한 여론조사 한 건만 남아야 한다').toHaveCount(1);
            await expect(row.locator('td[data-label="응답 수"]'), '사용자 한 명의 투표가 응답 수에 반영되어야 한다').toHaveText('1');
            await expect(total).toHaveText('1건');
            await searchStats(`${surveyTitle}-없음`);
            await expect(main.getByText(`"${surveyTitle}-없음"에 대한 검색 결과가 없습니다.`, { exact: true })).toBeVisible();
            await expect(total).toHaveText('0건');
        });
    });
    test('Business Logic: One Person One Vote', async ({ adminPage, userPage }) => {
        const surveyTitle = `E2E Duplicate Test ${Date.now()}-${Math.floor(Math.random() * 1000)}`;
        const adminSurvey = new SurveyPage(adminPage);
        const userSurvey = new SurveyPage(userPage);
        let pollSn: number;
        await test.step('Admin: Create Survey', async () => {
            pollSn = await adminSurvey.createBasicSurvey(surveyTitle);
        });
        await test.step('User: Vote Twice (Should Fail Second Time)', async () => {
            console.log(`>>> Voting first time for: ${surveyTitle} (pollSn: ${pollSn})`);
            // Navigate to participate page to establish context
            await userPage.goto('/admin/survey/polls/participate');
            await userPage.waitForLoadState('domcontentloaded');
            // First vote - use API for reliability
            await userSurvey.voteByPollSn(pollSn);
            console.log(`>>> First vote completed via API`);
            // Try to vote again via UI
            await userPage.goto('/admin/survey/polls/participate');
            // 사이드바 말단 메뉴의 즐겨찾기 버튼('투표 참여 즐겨찾기')도 이름에 '투표'가 있다 — 보이는 본문으로 좁힌다
            //   (셸을 다시 그리는 동안 숨은 서버 사본의 본문이 잠시 함께 있다).
            const content = userPage.locator('main#main-content').filter({ visible: true });
            // 이미 참여했는지는 서버가 목록에 실어 준다. 투표 화면이 열려도 항목을 고르기 전에는 제출 단추가 늘 비활성이라,
            //   단추 상태로는 차단을 증명하지 못한다 — 목록 카드의 참여 표지와 결과 보기로 열리는지를 본다.
            const surveyCard = content.getByRole('button').filter({ hasText: surveyTitle });
            await expect(surveyCard).toBeVisible({ timeout: 10000 });
            await expect(surveyCard, '이미 참여한 투표는 목록에서 참여 완료로 보여야 한다').toContainText('참여 완료 · 결과 보기');
            await surveyCard.click();
            await expect(content.getByText('집계 결과', { exact: true }), '이미 참여한 투표는 결과 보기로 열려야 한다').toBeVisible({ timeout: 10000 });
            await expect(content.getByText('참여 완료', { exact: true })).toBeVisible();
            await expect(content.getByRole('group', { name: '항목을 선택하세요' })).toHaveCount(0);
            await expect(content.getByRole('button', { name: '투표 제출하기', exact: true })).toHaveCount(0);
            console.log(`>>> Successfully verified duplicate vote protection`);
        });
    });
    test('온라인 투표: 관리 화면 등록·검색·새로고침 → 사용자 화면 투표 → 집계 결과 확인', async ({ adminPage, userPage, adminRequest }) => {
        const marker = `${Date.now()}-${randomUUID().slice(0, 8)}`;
        const title = `E2E 온라인 투표 ${marker}`;
        const choices = [`찬성 ${marker}`, `반대 ${marker}`] as const;
        const adminMain = adminPage.locator('main#main-content').filter({ visible: true });
        const userMain = userPage.locator('main#main-content').filter({ visible: true });
        // 빈 결과 행의 문구('"<검색어>"에 대한 검색 결과가 없습니다.')도 제목을 품는다 — 투표 행만 갖는 '설문 번호:' 칸으로 가른다.
        const pollRow = adminMain.getByRole('row').filter({ hasText: title }).filter({ hasText: '설문 번호:' });
        let pollSn: number | undefined;
        let version: number | undefined;
        // 관리 목록(온라인 투표 종류)의 이 검색어 조회 응답을 기다린다.
        const pollListResponse = (keyword: string) => adminPage.waitForResponse((response) => {
            const url = new URL(response.url());
            return url.pathname === '/api/v1/polls' && response.request().method() === 'GET'
                && url.searchParams.get('kind') === 'POLL' && url.searchParams.get('keyword') === keyword;
        }, RESPONSE_WAIT);
        const searchPolls = async (keyword: string) => {
            // 표의 '설문명' 열 머리도 같은 접근 이름(aria-label)을 가진다 — 조회 조건의 입력 칸으로 좁힌다.
            await adminMain.getByRole('textbox', { name: '설문명', exact: true }).fill(keyword);
            const [listed] = await Promise.all([
                pollListResponse(keyword),
                adminMain.getByRole('button', { name: '조회', exact: true }).click(),
            ]);
            expect(listed.status(), '온라인 투표 목록 검색이 성공해야 한다').toBe(200);
        };
        try {
            await test.step('관리자: 신규 설문 등록 대화상자로 온라인 투표를 등록한다', async () => {
                await adminPage.goto('/admin/survey/polls');
                await expect(adminMain.getByRole('heading', { name: '온라인 투표 관리', exact: true })).toBeVisible({ timeout: 30000 });
                await adminMain.getByRole('button', { name: '신규 설문 등록', exact: true }).click();
                const dialog = adminPage.getByRole('dialog', { name: '신규 설문 등록', exact: true });
                await dialog.getByRole('textbox', { name: '설문명', exact: true }).fill(title);
                await dialog.getByRole('textbox', { name: '선택 항목 1 내용', exact: true }).fill(choices[0]);
                await dialog.getByRole('textbox', { name: '선택 항목 2 내용', exact: true }).fill(choices[1]);
                const [created] = await Promise.all([
                    adminPage.waitForResponse((response) => new URL(response.url()).pathname === '/api/v1/polls'
                        && response.request().method() === 'POST', RESPONSE_WAIT),
                    dialog.getByRole('button', { name: '설문 등록', exact: true }).click(),
                ]);
                expect(created.status(), '화면에서 온라인 투표 등록이 성공해야 한다').toBe(201);
                pollSn = (await created.json()).data as number;
                expect(pollSn).toBeGreaterThan(0);
                await expect(dialog).toBeHidden();
                const stored = await adminRequest.get(`/api/v1/polls/${pollSn}`);
                expect(stored.status()).toBe(200);
                const storedPoll = (await stored.json()).data as { version: number; pollNm: string; pollKndCd: string; pollArticles: { pollArtclNm: string }[] };
                version = storedPoll.version;
                expect(storedPoll.pollNm).toBe(title);
                expect(storedPoll.pollKndCd).toBe('POLL01');
                expect(storedPoll.pollArticles.map(article => article.pollArtclNm).sort()).toEqual([...choices].sort());
            });
            await test.step('관리자: 검색하면 등록한 투표만 남고 없는 이름은 빈 결과가 된다', async () => {
                await searchPolls(title);
                await expect(pollRow, '검색한 온라인 투표 한 건만 남아야 한다').toHaveCount(1);
                await expect(pollRow).toContainText(`설문 번호: ${pollSn}`);
                await expect(pollRow.locator('td[data-label="참여 수"]')).toHaveText('0');
                await searchPolls(`${title}-없음`);
                await expect(adminMain.getByText(`"${title}-없음"에 대한 검색 결과가 없습니다.`, { exact: true })).toBeVisible();
                await expect(pollRow).toHaveCount(0);
                // 같은 검색어로 되돌리면 화면은 앞서 받은 결과(조회 캐시)를 다시 쓸 수 있어 새 요청이 나가지 않을 수 있다 — 화면만 본다.
                //   서버 재조회는 아래 새로고침 단계가 응답으로 확인한다.
                await adminMain.getByRole('textbox', { name: '설문명', exact: true }).fill(title);
                await adminMain.getByRole('button', { name: '조회', exact: true }).click();
                await expect(pollRow).toHaveCount(1);
            });
            await test.step('사용자: 투표 참여 화면에서 투표를 열고 항목을 골라 제출한 뒤 집계를 본다', async () => {
                await userPage.goto('/admin/survey/polls/participate');
                const card = userMain.getByRole('button').filter({ hasText: title });
                await expect(card, '진행 중인 온라인 투표가 참여 목록에 보여야 한다').toBeVisible({ timeout: 30000 });
                const [items] = await Promise.all([
                    userPage.waitForResponse((response) => new URL(response.url()).pathname === `/api/v1/polls/${pollSn}/items`
                        && response.request().method() === 'GET', RESPONSE_WAIT),
                    card.click(),
                ]);
                expect(items.status(), '투표 항목 조회가 성공해야 한다').toBe(200);
                await expect(userMain.getByRole('heading', { level: 2, name: title, exact: true })).toBeVisible();
                await expect(userMain.getByText('항목을 선택하세요', { exact: true })).toBeVisible();
                const options = userMain.getByRole('group', { name: '항목을 선택하세요' });
                const chosen = options.getByRole('radio', { name: choices[0], exact: true });
                const other = options.getByRole('radio', { name: choices[1], exact: true });
                await expect(chosen).toBeVisible();
                await expect(other).toBeVisible();
                await chosen.press('Space');
                await expect(chosen).toBeChecked();
                await chosen.press('ArrowDown');
                await expect(other).toBeChecked();
                await other.press('ArrowUp');
                await expect(chosen).toBeChecked();
                await userMain.getByRole('button', { name: '투표 제출하기', exact: true }).click();
                const confirmation = userPage.getByRole('dialog', { name: '투표 제출', exact: true });
                await expect(confirmation).toContainText(choices[0]);
                const [voted] = await Promise.all([
                    userPage.waitForResponse((response) => new URL(response.url()).pathname.startsWith(`/api/v1/polls/${pollSn}/vote/`)
                        && response.request().method() === 'POST', RESPONSE_WAIT),
                    confirmation.getByRole('button', { name: '투표 제출', exact: true }).click(),
                ]);
                expect(new URL(voted.url()).searchParams.get('version')).toBe(String(version));
                expect(voted.status(), '화면에서 투표 제출이 성공해야 한다').toBe(200);
                await expect(userMain.getByText('집계 결과', { exact: true })).toBeVisible();
                const results = userMain.getByRole('list', { name: '집계 결과' });
                const chosenResult = results.getByRole('listitem').filter({ hasText: choices[0] });
                const otherResult = results.getByRole('listitem').filter({ hasText: choices[1] });
                await expect(chosenResult, '고른 항목에 한 표가 집계되어야 한다').toContainText('1표');
                await expect(chosenResult).toContainText('100%');
                await expect(otherResult).toContainText('0표');
                await expect(results.getByRole('button')).toHaveCount(0);
                await expect(results.locator('[tabindex="0"]')).toHaveCount(0);
            });
            await test.step('관리자: 새로고침이 사용자의 투표를 참여 수에 반영한다', async () => {
                const [refreshed] = await Promise.all([
                    pollListResponse(title),
                    adminMain.getByRole('button', { name: '설문 목록 새로고침', exact: true }).click(),
                ]);
                expect(refreshed.status(), '온라인 투표 목록 새로고침이 성공해야 한다').toBe(200);
                await expect(pollRow.locator('td[data-label="참여 수"]'), '새로고침한 목록이 서버의 참여 수를 보여야 한다').toHaveText('1');
            });
        } finally {
            // 두 화면을 먼저 떠난 뒤 이 시험이 만든 투표만 지운다(투표 결과도 서버가 함께 정리한다).
            await userPage.goto('about:blank');
            await adminPage.goto('about:blank');
            if (pollSn !== undefined) {
                const cleanup = await deleteOwnedVersionedFixture(adminRequest, `/api/v1/polls/${pollSn}`);
                expect(cleanup.status(), '이 시험이 만든 온라인 투표를 정리한다').toBe(200);
            }
        }
    });

    test('여론조사를 등록하고 응답 전에 선택지를 고친 뒤 첫 응답과 집계가 보존되는지 확인한다', async ({ adminPage: page, adminRequest, userRequest }) => {
        const name = `의견 수렴 ${randomUUID().slice(0, 8)}`;
        const dialog = page.getByRole('dialog');
        const polls = '/api/v1/polls';
        const sent = (method: string, path: string) => page.waitForResponse(response =>
            new URL(response.url()).pathname === path && response.request().method() === method, RESPONSE_WAIT);
        // 상세 진입 직후 문서를 새로 고치므로 이전 문서의 공통 메뉴 조회를 먼저 끝낸다.
        const [bookmarkStatus] = await Promise.all([
            sent('GET', '/api/v1/menus/bookmarks/status'),
            page.goto('/admin/survey/hub?tab=manage'),
        ]);
        expect(bookmarkStatus.status()).toBe(200);
        expect(await bookmarkStatus.finished()).toBeNull();
        await page.getByRole('button', { name: '여론조사 등록' }).click();
        await dialog.locator('#pollNm').fill(name);
        const startDate = screenDate(-2);
        const endDate = screenDate(2);
        await dialog.locator('#pollBgngYmd').fill(startDate);
        await dialog.locator('#pollEndYmd').fill(endDate);
        const created = sent('POST', polls);
        await dialog.getByRole('button', { name: '설문 등록', exact: true }).click();
        const response = await created;
        expect(response.status()).toBe(201);
        const id = (await response.json()).data as number;
        expect(id).toBeGreaterThan(0);
        const api = `${polls}/${id}`;
        type Article = { pollArtclSn: number; pollArtclNm: string; pollIemCo: number };
        const read = async () => {
            const detail = await adminRequest.get(api);
            expect(detail.ok()).toBeTruthy();
            return (await detail.json()).data as { pollNm: string; version: number; pollArticles: Article[] };
        };
        let removed = false;
        try {
            await expect(dialog).toBeHidden();
            const search = page.getByPlaceholder('여론조사 제목으로 검색');
            await search.fill(name + '없음');
            await search.press('Enter');
            await expect(page.getByText(/검색 결과가 없습니다/).first()).toBeVisible();
            await search.fill(name);
            await search.press('Enter');
            const open = page.getByRole('button', { name: name + ' 여론조사 관리 열기' });
            await expect(open).toBeVisible();
            const refresh = sent('GET', polls);
            await page.getByRole('button', { name: '여론조사 목록 새로고침' }).click();
            expect((await (await refresh).json()).data).toMatchObject({ total: 1, list: [{ pollSn: id, pollNm: name }] });
            await open.click();
            await expect(page).toHaveURL(new RegExp('/survey/manage/' + id));
            await expect(page.getByText(name, { exact: true }).first()).toBeVisible();
            const detail = sent('GET', api);
            await page.reload();
            expect((await (await detail).json()).data.pollNm).toBe(name);
            const before = await read();
            expect(before.pollArticles).toHaveLength(4);
            const edit = page.getByTestId('poll-edit-button');
            await edit.click();
            await dialog.getByLabel('선택지 1', { exact: true }).fill('아주 좋음');
            await dialog.getByRole('button', { name: '선택지 4 삭제' }).click();
            await dialog.getByRole('button', { name: '선택지 추가' }).click();
            await dialog.getByLabel('선택지 4', { exact: true }).fill('개선 필요');
            const save = async () => {
                const saved = sent('PUT', api);
                await dialog.getByTestId('poll-submit-button').click();
                expect((await saved).ok()).toBeTruthy();
                await expect(dialog).toBeHidden();
            };
            await save();
            await expect(page.getByText('아주 좋음', { exact: true })).toBeVisible();
            const after = await read();
            expect(after.pollArticles.map(a => a.pollArtclNm)).toEqual(['아주 좋음', '만족', '보통', '개선 필요']);
            expect(after.pollArticles.slice(0, 3).map(a => a.pollArtclSn)).toEqual(before.pollArticles.slice(0, 3).map(a => a.pollArtclSn));
            expect(after.pollArticles[3]!.pollArtclSn).not.toBe(before.pollArticles[3]!.pollArtclSn);
            expect(after.version).toBeGreaterThan(before.version);

            // 같은 편집본을 연 사이에 다른 참여자가 첫 응답을 보내면 득표가 없는 선택지도 고칠 수 없다.
            await edit.click();
            await expect(dialog.getByLabel('선택지 2', { exact: true })).toBeVisible();
            const vote = await userRequest.post(`${api}/vote/${after.pollArticles[0]!.pollArtclSn}?version=${after.version}`);
            expect(vote.ok()).toBeTruthy();
            const current = await read();
            const locked = await adminRequest.put(api, { data: {
                pollNm: name, version: current.version, pollKndCd: '001', pollDsuseYn: 'N',
                pollBgngYmd: startDate.replaceAll('-', ''), pollEndYmd: endDate.replaceAll('-', ''),
                pollArticles: after.pollArticles.map(({ pollArtclSn, pollArtclNm }, i) =>
                    ({ pollArtclSn, pollArtclNm: i === 1 ? '변경 불가' : pollArtclNm })),
            } });
            expect(locked.status()).toBe(409);
            expect((await locked.json()).code).toBe('C014');
            await dialog.getByRole('button', { name: '취소', exact: true }).click();
            await page.reload();
            await expect(page.getByText('1표', { exact: true })).toBeVisible();
            await edit.click();
            await expect(dialog.getByLabel('선택지 2', { exact: true })).toHaveCount(0);
            await dialog.locator('#pollNm').fill(name + ' 수정');
            await save();
            const saved = await read();
            expect(saved.pollNm).toBe(name + ' 수정');
            expect(saved.pollArticles).toEqual(after.pollArticles.map((article, i) => ({ ...article, pollIemCo: i === 0 ? 1 : 0 })));
            const remove = page.getByRole('button', { name: '설문 삭제', exact: true });
            await remove.click();
            await dialog.getByRole('button', { name: '취소', exact: true }).click();
            expect((await read()).pollNm).toBe(saved.pollNm);
            await remove.click();
            const deleted = sent('DELETE', api);
            await dialog.getByRole('button', { name: '삭제', exact: true }).click();
            expect((await deleted).ok()).toBeTruthy();
            removed = true;
            expect((await adminRequest.get(api)).status()).toBe(404);
        } finally {
            if (!removed) expect((await deleteOwnedVersionedFixture(adminRequest, api)).ok()).toBeTruthy();
        }
    });
});

test.describe('응답 통계와 설문 선택', () => {
  test.beforeEach(async () => {
    await assertIsolatedTarget();
  });

  test('설문 현황을 갱신하고 응답 전 비공개와 제출 후 항목별 통계를 비교한다', async ({
    adminPage: page,
    userPage,
    adminRequest: adminApi,
  }) => {
    const url = sys + '/surveys',
      tag = 'SR' + uniqueSuffix(),
      title = '응답' + tag,
      q = '문항' + tag;
    await writeData(adminApi, url + '/templates', { srvyTmpltTypeCd: tag, srvyTmpltExpln: '격리 설문' });
    const tm = (await readData(adminApi, url + '/templates', { keyword: tag, page: 1, size: 10 })).list[0];
    const survey = { srvyTtl: title, srvyTmpltSn: tm.srvyTmpltSn, srvyBgngYmd: '20000101', srvyEndYmd: '29991231' };
    await writeData(adminApi, url, survey);
    const query = await readData(adminApi, url, { page: 1, size: 10 }),
      s = query.list.find((r: { srvyTtl: string }) => r.srvyTtl === title);
    const id = s.srvySn,
      api = url + '/' + id;
    let v = s.version;
    v = (await writeData(adminApi, api + '/questions', { qstnTypeCd: '1', qstnCn: q, maxChcCnt: 1, srvyVersion: v })).srvyVersion;
    const question = (await readData(adminApi, api + '/questions'))[0];
    for (const k of [1, 2])
      v = (
        await writeData(adminApi, url + '/questions/' + question.srvyQstnSn + '/items', {
          artclSn: k,
          artclCn: '답변' + k,
          etcAnsYn: 'N',
          srvyVersion: v,
        })
      ).srvyVersion;
    await writeData(adminApi, api, { ...survey, rlsYn: 'Y', version: v }, 'PUT');
    await openScreen(page, '/admin/survey/hub');
    const summary = page.locator('details').filter({ hasText: '등록된 설문지' });
    await summary.locator('summary').click();
    await expect(summary).toContainText('총 사용자');
    // 같은 묶음의 다른 시험도 설문을 만든다. 화면의 수는 열기 전과 뒤에 센 수 사이여야 한다.
    await expect(summary).toContainText(/등록된 설문지\d+건/);
    const shown = Number(/등록된 설문지(\d+)건/.exec((await summary.textContent()) ?? '')?.[1]);
    const after = (await readData(adminApi, url, { page: 1, size: 10 })).total;
    expect(shown, '등록된 설문지 수').toBeGreaterThanOrEqual(Math.min(query.total, after));
    expect(shown, '등록된 설문지 수').toBeLessThanOrEqual(Math.max(query.total, after));
    await waitForAction(page, sys + '/statistics/summary', () => page.reload());
    await summary.locator('summary').click();
    await expect(summary).toContainText('등록된 설문지');

    // 관리자는 전체 열람·수정 권한으로 진행 중에도 응답 전 통계를 바로 볼 수 있다.
    await openScreen(page, '/survey/' + id);
    await expect(page.locator('main').last()).toContainText(title);
    const adminSection = page.locator('section[aria-labelledby="survey-stats-heading"]');
    await expect(adminSection).toContainText(/0 명 .0%/);

    // 일반 사용자는 응답 전에 결과가 숨겨지고, 제출 후 항목별 통계를 볼 수 있다.
    await openScreen(userPage, '/survey/' + id);
    await expect(userPage.locator('main').last()).toContainText(title);
    const userSection = userPage.locator('section[aria-labelledby="survey-stats-heading"]');
    await expect(userSection).toContainText('응답한 뒤나 설문이 끝난 뒤');
    await userPage.getByRole('radio', { name: /답변1/ }).check();
    await waitForAction(userPage, prefix + '/surveys/' + id + '/responses', () => click(userPage, '응답 제출'), 'POST');
    await expect(userSection).toContainText(/1 명 .100%/);
    await expect(userSection).toContainText(/0 명 .0%/);
    await expect(button(userPage, '결과를 엑셀로 내려받기')).toBeVisible();
    await expect(visibleText(userPage, new RegExp(q)).last()).toBeVisible();

    await openScreen(page, '/survey/stats');
    const list = button(page, title);
    await expect(list).toBeVisible();
    const keyword = labelled(page, '설문 제목');
    await keyword.fill(tag + 'X');
    await expect(visibleText(page, '검색 결과가 없습니다.')).toBeVisible();
    await keyword.fill(tag);
    await list.click();
    await expect(page).toHaveURL(new RegExp('srvySn=' + id));
    await expect(visibleText(page, new RegExp(q)).last()).toBeVisible();
  });
});
