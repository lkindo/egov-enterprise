import {
  button,
  labelled,
  dialog as confirmation,
  textbox,
  click,
  row,
  search,
  readData,
  writeData,
  waitForAction, readPage,
  readAction,
  openScreen,
  uniqueSuffix,
  prefix,
} from '../helpers/list-journey';
import { assertIsolatedTarget } from '../../../scripts/e2e-isolation.mjs';

import { expect,test } from '../fixtures/browser-test';
import { CommunityPage } from '../pages/CommunityPage';
import { randomUUID } from 'node:crypto';
import { trackApiRequests, waitForHydration } from '../fixtures/hydration';
import { deleteOwnedVersionedFixture } from '../helpers/versioned-cleanup';
test.describe('Board & Community (Business Flow)', () => {
    // [2026-08-10 제거] `test.describe.configure({ mode: 'parallel' })`.
    //   playwright.config 는 `workers: 1` 이라(공유 DB 오염·OOM 방지) 이 선언은 **아무 효과가 없었다**.
    //   그럼에도 "병렬 실행 최적화" 라는 주석이 붙어 있어, 아래 테스트들이 워커 격리를 전제로
    //   쓰여 있다는 잘못된 인상을 준다(실제로 `TEST_WORKER_INDEX` 를 이름에 섞는 코드가 그 인상 위에 있다).
    //   워커를 늘리려면 config 의 `workers` 를 바꾸고 **공유 DB 상태를 쓰는 스펙부터 격리**해야 한다 —
    //   그 판단 없이 이 한 줄만 두면 "병렬로 돌고 있다"는 착각만 남는다.
    test.use({ storageState: 'playwright/.auth/admin.json' });
    test('Community of Practice (COP) Matrix Verification', async ({ page, adminRequest }) => {
        // 커뮤니티 탭이 보여 주는 게시판(업무게시판)에 이 시험만의 글을 넣어, 탭이 그 게시판의 글을 실제로 그리는지 본다.
        const communityBoardId = 'BBSMSTR_CCCCCCCCCCCC';
        const title = `E2E COP ${randomUUID().replaceAll('-', '').slice(0, 10)}`;
        const created = await adminRequest.post('/api/v1/boards/posts', {
            data: { bbsId: communityBoardId, pstTtl: title, pstCn: '<p>커뮤니티 탭 목록 확인용 합성 글</p>' },
        });
        expect(created.status(), '합성 글 등록').toBe(201);
        const pstSn = (await created.json()).data as number;
        expect(Number.isSafeInteger(pstSn) && pstSn > 0).toBe(true);
        try {
            const communityPage = new CommunityPage(page);
            await communityPage.goto();
            await communityPage.selectCategory('COMMUNITY');
            await communityPage.verifyCOPList(title);
            await communityPage.gotoMaster();
        } finally {
            expect((await adminRequest.delete(`/api/v1/boards/${communityBoardId}/posts/${pstSn}`)).status(), '합성 글 정리').toBe(200);
        }
    });
    test('신규 사용자는 가입 신청·관리자 승인 뒤 게시판을 보고 탈퇴하면 접근이 끊긴다', async ({ actorPage, adminPage, adminRequest, baseURL }, testInfo) => {
        const suffix = randomUUID().replaceAll('-', '').slice(0, 10);
        const users = '/api/v1/admin/system/users';
        const communities = '/api/v1/admin/content/community';
        const masters = '/api/v1/admin/system/board-masters';
        const userId = `E2E_CM_${suffix}`;
        const userName = `E2E Community ${suffix}`;
        const communityName = `E2E membership ${suffix}`;
        const boardName = `E2E member board ${suffix}`;
        const password = `Aa1!${randomUUID()}`;
        const actor = await actorPage({ storageState: { cookies: [], origins: [] } });
        let userCreated = false;
        let communityId: number | undefined;
        let boardId: string | undefined;
        let primaryFailure: unknown;
        try {
            const createdUser = await adminRequest.post(users, { data: { userId, userNm: userName, pswd: password, role: 'USER' } });
            userCreated = createdUser.ok();
            expect(createdUser.status()).toBe(201);
            const ownedUser = (await (await adminRequest.get(`${users}/${userId}`)).json()).data;
            expect(ownedUser).toMatchObject({ userId, userNm: userName });
            const login = await adminRequest.post('/api/v1/auth/login', { data: { userId, password } });
            expect(login.status()).toBe(200);
            const token: unknown = (await login.json()).data.accessToken;
            if (typeof token !== 'string' || !token || !baseURL) throw new Error('전용 커뮤니티 사용자 인증 준비에 실패했습니다.');
            // 정상 로그인으로 받은 자격증명을 이 전용 브라우저와 API 검증에서만 사용한다.
            // backend는 쿠키 인증을 하지 않으므로 사후 API 조회에는 Bearer를 명시한다.
            const auth = { Authorization: `Bearer ${token}` };
            await actor.context.addCookies([{ name: 'accessToken', value: token, domain: new URL(baseURL).hostname,
                path: '/', httpOnly: true, secure: true, sameSite: 'Strict' }]);
            await actor.context.addInitScript(() => localStorage.setItem('egov_smart_tour_v1', 'true'));
            const createdCommunity = await adminRequest.post(communities, {
                data: { cmntyNm: communityName, cmntyIntroCn: 'Owned membership browser journey', useYn: 'Y' },
            });
            expect(createdCommunity.status()).toBe(201);
            communityId = (await createdCommunity.json()).data.cmntySn;
            expect(typeof communityId).toBe('number');
            const createdBoard = await adminRequest.post(masters, { data: {
                bbsTtl: boardName, bbsExpln: 'Owned member-only board', bbsTypeCd: 'BBST01', bbsAtrbCd: 'BBSA01',
                atchPsbltyFileSz: 0, useYn: 'Y', cmntySn: communityId, tmpltId: 'TMPLT_LIST',
            } });
            expect(createdBoard.status()).toBe(201);
            boardId = (await createdBoard.json()).data;
            expect(typeof boardId).toBe('string');
            const memberApi = `/api/v1/communities/${communityId}`;
            const memberPath = `/cop/cmy/selectCommunityDetail/${communityId}`;
            const readMembership = async () => {
                const response = await actor.context.request.get(`${memberApi}/membership`, { headers: auth });
                expect(response.status()).toBe(200);
                return (await response.json()).data.status as string;
            };
            const listRequests = trackApiRequests(actor.page);
            await actor.page.goto('/cop/cmy/selectCommunityList');
            const search = actor.page.getByRole('textbox', { name: '커뮤니티명', exact: true });
            await waitForHydration(search);
            await search.fill(communityName);
            await search.press('Enter');
            const detail = actor.page.getByRole('link', { name: `${communityName} 상세 보기`, exact: true });
            await expect(detail).toHaveAttribute('href', memberPath);
            await expect(detail.getByRole('button')).toHaveCount(0);
            const originalViewport = actor.page.viewportSize()!;
            const html = actor.page.locator('html');
            const originalDark = await html.evaluate(element => element.classList.contains('dark'));
            await actor.page.emulateMedia({ reducedMotion: 'reduce' });
            for (const dark of [false, true]) {
                if (await html.evaluate(element => element.classList.contains('dark')) !== dark) {
                    await actor.page.getByRole('button', { name: '테마 변경', exact: true }).click();
                    await expect.poll(() => html.evaluate(element => element.classList.contains('dark'))).toBe(dark);
                }
                for (const viewport of [{ width: 1280, height: 900 }, { width: 768, height: 1024 }, { width: 375, height: 812 }]) {
                    await actor.page.setViewportSize(viewport);
                    await detail.scrollIntoViewIfNeeded();
                    await detail.focus();
                    await actor.page.keyboard.press('Shift+Tab');
                    await expect(detail).not.toBeFocused();
                    await expect(detail).not.toHaveCSS('box-shadow', /0px 0px 0px [1-9]\d*(?:\.\d+)?px/);
                    const unfocusedShadow = await detail.evaluate(element => getComputedStyle(element).boxShadow);
                    await actor.page.keyboard.press('Tab');
                    await expect(detail).toBeFocused();
                    await expect(detail).toBeInViewport();
                    await expect(detail).toHaveCSS('box-shadow', /0px 0px 0px [1-9]\d*(?:\.\d+)?px/);
                    await expect(detail).not.toHaveCSS('box-shadow', unfocusedShadow);
                    const name = `community-link-${dark ? 'dark' : 'light'}-${viewport.width}.png`;
                    const path = testInfo.outputPath(name);
                    await actor.page.screenshot({ path, fullPage: true, animations: 'disabled' });
                    await testInfo.attach(name, { path, contentType: 'image/png' });
                }
            }
            await actor.page.setViewportSize(originalViewport);
            if (await html.evaluate(element => element.classList.contains('dark')) !== originalDark) {
                await actor.page.getByRole('button', { name: '테마 변경', exact: true }).click();
            }
            await listRequests.settled(search);
            await detail.focus();
            await actor.page.keyboard.press('Enter');
            await expect(actor.page).toHaveURL(new RegExp(`${memberPath}$`));
            await expect(actor.page.getByRole('heading', { name: communityName, exact: true })).toBeVisible();
            await expect(actor.page.getByRole('link', { name: boardName, exact: false })).toHaveCount(0);
            expect(await readMembership()).toBe('NONE');
            expect((await actor.context.request.get(`${memberApi}/boards`, { headers: auth })).status()).toBe(403);
            const joined = actor.page.waitForResponse(response => new URL(response.url()).pathname === `${memberApi}/join`
                && response.request().method() === 'POST');
            await actor.page.getByRole('button', { name: '커뮤니티 가입 신청', exact: true }).click();
            expect((await joined).status()).toBe(200);
            await expect(actor.page.getByRole('status').filter({ hasText: '가입 승인 대기 중' })).toBeVisible();
            expect(await readMembership()).toBe('REQUESTED');

            await adminPage.goto('/admin/help?tab=COMMUNITY');
            const listed = adminPage.waitForResponse(response => new URL(response.url()).pathname === communities
                && response.request().method() === 'GET');
            await adminPage.getByRole('button', { name: '커뮤니티 관리', exact: true }).click();
            const dialog = adminPage.getByRole('dialog', { name: '커뮤니티 관리', exact: true });
            const pages = (await (await listed).json()).data.totalPage as number;
            // [2026-10-01 결정 20] 승인을 기다리는 신청 수가 버튼 이름에 실린다 — 방금 넣은 신청 1건이 보여야 한다.
            const manageMembers = dialog.getByRole('button', { name: `${communityName} 회원 관리 (가입 신청 1건)`, exact: true });
            await expect(dialog.getByRole('list', { name: '커뮤니티 목록', exact: true })).toBeVisible();
            for (let page = 1; page < pages && await manageMembers.count() === 0; page++) {
                const next = adminPage.waitForResponse(response => new URL(response.url()).pathname === communities
                    && new URL(response.url()).searchParams.get('page') === String(page));
                await dialog.getByRole('button', { name: '다음 페이지로 이동', exact: true }).click();
                expect((await next).status()).toBe(200);
                await expect(dialog.locator('[aria-current="page"]')).toHaveText(String(page + 1));
            }
            await manageMembers.click();
            await expect(dialog.getByRole('heading', { name: `${communityName} 회원 관리`, exact: true })).toBeVisible();
            const approved = adminPage.waitForResponse(response => new URL(response.url()).pathname.startsWith(`${communities}/${communityId}/members/`)
                && new URL(response.url()).pathname.endsWith('/approve') && response.request().method() === 'PATCH');
            await dialog.getByRole('button', { name: `${userName} 가입 승인`, exact: true }).click();
            expect((await approved).status()).toBe(200);
            expect(await readMembership()).toBe('MEMBER');
            await actor.page.reload();
            const boardLink = actor.page.getByRole('link', { name: boardName, exact: false });
            await expect(boardLink).toBeVisible();
            const boards = await actor.context.request.get(`${memberApi}/boards`, { headers: auth });
            expect(boards.status()).toBe(200);
            expect((await boards.json()).data).toEqual(expect.arrayContaining([expect.objectContaining({ bbsId: boardId })]));
            await boardLink.click();
            await expect(actor.page).toHaveURL(new RegExp(`/admin/community/boards/select-board-list\\?bbsId=${boardId}$`));
            await expect(actor.page.getByRole('heading', { name: boardName, exact: true })).toBeVisible();
            await actor.page.goto(memberPath);
            await actor.page.getByRole('button', { name: '커뮤니티 탈퇴', exact: true }).click();
            const left = actor.page.waitForResponse(response => new URL(response.url()).pathname === `${memberApi}/membership`
                && response.request().method() === 'DELETE');
            await actor.page.getByRole('dialog', { name: '커뮤니티 탈퇴', exact: true }).getByRole('button', { name: '탈퇴', exact: true }).click();
            expect((await left).status()).toBe(200);
            await expect(actor.page.getByRole('button', { name: '다시 가입 신청', exact: true })).toBeVisible();
            await expect(actor.page.getByRole('link', { name: boardName, exact: false })).toHaveCount(0);
            expect(await readMembership()).toBe('WITHDRAWN');
            expect((await actor.context.request.get(`${memberApi}/boards`, { headers: auth })).status()).toBe(403);
            expect((await actor.context.request.get(`/api/v1/boards/${boardId}`, { headers: auth })).status()).toBe(403);
        } catch (error) {
            primaryFailure = error;
            throw error;
        } finally {
            try {
                await actor.context.close();
                if (boardId !== undefined) {
                    const owned = (await (await adminRequest.get(`${masters}/${boardId}`)).json()).data;
                    expect(owned).toMatchObject({ bbsTtl: boardName, cmntySn: communityId });
                    expect((await adminRequest.delete(`${masters}/${boardId}`)).status()).toBe(200);
                    expect((await adminRequest.delete(`${masters}/${boardId}/physical`)).status()).toBe(200);
                }
                if (communityId !== undefined) {
                    const owned = (await (await adminRequest.get(`${communities}/${communityId}`)).json()).data;
                    expect(owned.cmntyNm).toBe(communityName);
                    expect((await deleteOwnedVersionedFixture(adminRequest, `${communities}/${communityId}`)).status()).toBe(200);
                }
                if (userCreated) {
                    const owned = (await (await adminRequest.get(`${users}/${userId}`)).json()).data;
                    expect(owned).toMatchObject({ userId, userNm: userName });
                    expect((await adminRequest.delete(`${users}/${userId}`)).status()).toBe(200);
                }
            } catch (cleanupFailure) {
                if (primaryFailure !== undefined) {
                    throw new AggregateError([primaryFailure, cleanupFailure], 'Community lifecycle and owned fixture cleanup failed');
                }
                throw cleanupFailure;
            }
        }
    });
    test('커뮤니티 새 템플릿은 활성 원장만 선택하고 기존 비활성 참조는 정정에서 유지한다', async ({ adminPage, adminRequest }) => {
        const templates = '/api/v1/admin/system/templates';
        const communities = '/api/v1/admin/content/community';
        const suffix = randomUUID().replaceAll('-', '').slice(0, 10);
        const active = { tmpltId: `E2ET_A_${suffix}`, tmpltNm: `E2E active ${suffix}`, tmpltSeCd: 'TMPT02', tmpltPath: '/e2e/metadata-only', useYn: 'Y' };
        const inactive = { ...active, tmpltId: `E2ET_N_${suffix}`, tmpltNm: `E2E inactive ${suffix}`, useYn: 'N' };
        const name = `E2E template community ${suffix}`;
        let communityId: number | undefined;
        const createdTemplates: typeof active[] = [];
        try {
            for (const template of [active, inactive]) {
                expect((await adminRequest.post(templates, { data: template })).status()).toBe(201);
                createdTemplates.push(template);
            }
            await adminPage.goto('/admin/help?tab=COMMUNITY');
            await adminPage.getByRole('button', { name: '커뮤니티 관리', exact: true }).click();
            const dialog = adminPage.getByRole('dialog', { name: '커뮤니티 관리', exact: true });
            await dialog.getByRole('combobox', { name: '템플릿', exact: true }).click();
            await expect(adminPage.getByRole('option', { name: active.tmpltNm, exact: true })).toBeVisible();
            await expect(adminPage.getByRole('option', { name: inactive.tmpltNm, exact: true })).toHaveCount(0);
            await adminPage.getByRole('option', { name: active.tmpltNm, exact: true }).click();
            await dialog.getByRole('textbox', { name: '커뮤니티 이름 (필수)', exact: true }).fill(name);
            await dialog.getByLabel('소개', { exact: true }).fill('Metadata reference browser regression');
            const created = adminPage.waitForResponse(response => new URL(response.url()).pathname === communities
                && response.request().method() === 'POST');
            await dialog.getByRole('button', { name: '커뮤니티 등록', exact: true }).click();
            const response = await created;
            expect(response.status()).toBe(201);
            const community = (await response.json()).data;
            communityId = community.cmntySn;
            expect(community.tmpltId).toBe(active.tmpltId);
            const activePersisted = (await (await adminRequest.get(`${templates}/${active.tmpltId}`)).json()).data;
            expect((await adminRequest.put(`${templates}/${active.tmpltId}`, {
                data: { ...active, useYn: 'N', version: activePersisted.version },
            })).status()).toBe(200);

            // 새 브라우저 조회로 캐시를 비운 뒤 기존 참조의 보존을 검증한다.
            await adminPage.reload();
            const listed = adminPage.waitForResponse(result => new URL(result.url()).pathname === communities
                && result.request().method() === 'GET');
            await adminPage.getByRole('button', { name: '커뮤니티 관리', exact: true }).click();
            const pages = (await (await listed).json()).data.totalPage as number;
            const edit = dialog.getByRole('button', { name: `${name} 수정`, exact: true });
            await expect(dialog.getByRole('list', { name: '커뮤니티 목록', exact: true })).toBeVisible();
            for (let page = 1; page < pages && await edit.count() === 0; page++) {
                const next = adminPage.waitForResponse(result => new URL(result.url()).pathname === communities
                    && new URL(result.url()).searchParams.get('page') === String(page));
                await dialog.getByRole('button', { name: '다음 페이지로 이동', exact: true }).click();
                expect((await next).status()).toBe(200);
                await expect(dialog.locator('[aria-current="page"]')).toHaveText(String(page + 1));
            }
            await edit.click();
            await expect(dialog.getByRole('combobox', { name: '템플릿', exact: true })).toContainText(active.tmpltId);
            await dialog.getByRole('combobox', { name: '템플릿', exact: true }).click();
            const retained = adminPage.getByRole('option', { name: `${active.tmpltId} (기존 선택 유지·사용 상태 확인 필요)`, exact: true });
            await expect(retained).toBeVisible();
            await expect(adminPage.getByRole('option', { name: inactive.tmpltNm, exact: true })).toHaveCount(0);
            await retained.click();
            await dialog.getByLabel('소개', { exact: true }).fill('Corrected while keeping the existing inactive template');
            const updated = adminPage.waitForResponse(result => new URL(result.url()).pathname === `${communities}/${communityId}`
                && result.request().method() === 'PUT');
            await dialog.getByRole('button', { name: '수정 저장', exact: true }).click();
            expect((await updated).status()).toBe(200);
            const persisted = await adminRequest.get(`${communities}/${communityId}`);
            expect((await persisted.json()).data).toMatchObject({ tmpltId: active.tmpltId,
                cmntyIntroCn: 'Corrected while keeping the existing inactive template' });
            expect((await deleteOwnedVersionedFixture(adminRequest, `${templates}/${active.tmpltId}`)).status()).toBe(409);
        } finally {
            if (communityId !== undefined) {
                const owned = (await (await adminRequest.get(`${communities}/${communityId}`)).json()).data;
                expect(owned.cmntyNm).toBe(name);
                expect((await adminRequest.put(`${communities}/${communityId}`, {
                    data: { cmntyNm: name, cmntyIntroCn: owned.cmntyIntroCn, tmpltId: null, useYn: 'N', version: owned.version },
                })).status()).toBe(200);
                expect((await deleteOwnedVersionedFixture(adminRequest, `${communities}/${communityId}`)).status()).toBe(200);
            }
            for (const template of createdTemplates) {
                const owned = await adminRequest.get(`${templates}/${template.tmpltId}`);
                expect((await owned.json()).data.tmpltNm).toBe(template.tmpltNm);
                expect((await deleteOwnedVersionedFixture(adminRequest, `${templates}/${template.tmpltId}`)).status()).toBe(200);
            }
        }
    });
    test.describe('Community Supplementary Services Smoke Check', () => {
        // [E2E 감사 Phase0] 동일 URL(/admin/collaboration) 3중 중복 스모크(Community Hub/Smart Scrap/
        // Corporate Addressbook)를 1개로 축약. 실제 협업 거동은 08(collab)·13(mail)이 검증한다.
        // 'Online Polls'(/admin/survey/manage)는 05-public-experience의 설문 생명주기가 소유하므로 제외.
        // 종료한 워크플로우 목업의 가용성 검사는 제거한다. 실제 전자결재는 approvals 여정이 검증한다.
        const services = [
            { name: 'Collaboration Hub', url: '/admin/collaboration' },
        ];
        for (const service of services) {
            test(`Service Availability: ${service.name}`, async ({ page }) => {
                await page.goto(service.url, { waitUntil: 'domcontentloaded' });
                await expect(page.locator('main, .main-content, #content').first()).toBeVisible();
            });
        }
    });
});

test.describe('가입 처리와 검색', () => {
  test.beforeEach(async () => {
    await assertIsolatedTarget();
  });
  const communities = prefix + '/admin/content/community';

  test('모임을 등록하고 가입 신청 반려와 재신청 승인 뒤 탈퇴와 폐쇄를 확인한다', async ({
    adminPage: page,
    userRequest: participantApi,
  }) => {
    const name = '모임' + uniqueSuffix(),
      who = await readData(participantApi, prefix + '/users/me');
    await openScreen(page, '/admin/help' + '?tab=COMMUNITY');
    await click(page, '커뮤니티 관리');
    const dialog = page.getByRole('dialog', { name: '커뮤니티 관리', exact: true });
    const form = dialog.locator('form').filter({ has: textbox(page, /커뮤니티 이름/) });
    await textbox(dialog, /커뮤니티 이름/).fill(name);
    await form.locator('textarea').fill('합성 모임');
    const c = await readAction(page, communities, () => click(dialog, '커뮤니티 등록'), 'POST');
    const cid = c.cmntySn,
      api = communities + '/' + cid;
    await expect(labelled(dialog, '커뮤니티 목록')).toContainText(name);
    await click(dialog, name + ' 수정');
    await textbox(dialog, /커뮤니티 이름/).fill(name + '변경');
    await waitForAction(page, api, () => click(dialog, '수정 저장'), 'PUT');
    await expect(labelled(dialog, '커뮤니티 목록')).toContainText(name + '변경');

    const join = async () => {
      await writeData(participantApi, prefix + '/communities/' + cid + '/join', {});
      await openScreen(page, '/admin/help' + '?tab=COMMUNITY');
      await click(page, '커뮤니티 관리');
      await click(dialog, new RegExp(name + '변경 회원 관리.*가입 신청 1건'));
    };
    await join();
    await click(dialog, who.userNm + ' 가입 반려');
    await click(confirmation(page), '반려');
    await expect(button(dialog, who.userNm + ' 가입 승인')).toHaveCount(0);

    await join();
    await click(dialog, who.userNm + ' 가입 승인');
    await expect(button(dialog, who.userNm + ' 가입 승인')).toHaveCount(0);
    await click(dialog, '회원');
    await click(dialog, who.userNm + ' 탈퇴 처리');
    await click(confirmation(page), '탈퇴 처리');
    await expect(button(dialog, who.userNm + ' 탈퇴 처리')).toHaveCount(0);

    await click(dialog, '커뮤니티 목록으로');
    await click(dialog, name + '변경 폐쇄');
    await waitForAction(page, api, () => click(confirmation(page), '폐쇄'), 'DELETE');
    await openScreen(page, '/cop/cmy/selectCommunityList');
    const field = page.getByPlaceholder('커뮤니티 검색');
    await waitForHydration(field);
    const matches = await readPage(page, /\/communities$/, () => search(field, name), 1, name);
    expect(matches.total).toBe(0);
    expect(matches.list).toEqual([]);
    // 빈 결과 안내 행에도 검색어가 들어가므로 실제 상세 링크와 안내를 각각 확인한다.
    const table = page.getByRole('table', { name: '커뮤니티 목록' });
    await expect(table.getByTestId('empty-table-msg')).toContainText(name);
    await expect(table.getByRole('link', { name: name + '변경 상세 보기', exact: true })).toHaveCount(0);
  });

  test('커뮤니티를 검색하고 가입 상태와 검색 해제를 확인한다', async ({ adminPage: page, adminRequest: adminApi }) => {
    const api = prefix + '/admin/content/community',
      name = '공간' + uniqueSuffix(),
      other = '비교' + uniqueSuffix();
    const make = (cmntyNm: string) => writeData(adminApi, api, { cmntyNm, cmntyIntroCn: '일회용 합성 공간', useYn: 'Y' });
    await make(other);
    const sn = (await make(name)).cmntySn;
    expect(sn).toBeGreaterThan(0);
    await openScreen(page, '/cop/cmy/selectCommunityList');
    await expect(row(page, name)).toBeVisible();
    await expect(row(page, other)).toBeVisible();
    const field = page.getByPlaceholder('커뮤니티 검색');
    const matches = await readPage(page, /\/communities$/, () => search(field, name), 1, name);
    expect(matches.total).toBe(1);
    await expect(row(page, other)).toHaveCount(0);
    await expect(row(page, name)).toBeVisible();
    const refreshed = await readPage(page, /\/communities$/, () => click(page, '커뮤니티 목록 새로고침'), 1, name);
    expect(refreshed.total).toBe(1);
    await expect(row(page, name)).toBeVisible();
    await click(page, '내 가입 커뮤니티');
    await expect(button(page, '내 가입 커뮤니티')).toHaveAttribute('aria-pressed', 'true');
    await click(page, '전체 목록');
    await expect(row(page, name)).toBeVisible();
    await row(page, name)
      .getByRole('link', { name: name + ' 상세 보기' })
      .click();
    await expect(page).toHaveURL(new RegExp('/selectCommunityDetail/' + sn + '$'));
    await expect(page.locator('main').last()).toContainText(name);
  });
});
