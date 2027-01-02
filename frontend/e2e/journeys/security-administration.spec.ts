import { APIRequestContext,APIResponse,type Locator } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { expect,test } from '../fixtures/browser-test';
import { getAdminBearerToken } from '../utils/admin-token';
import { anonymousCsrfRequestState, CSRF_COOKIE, CSRF_HEADER } from '../fixtures/csrf';
import { deleteDepartment } from '../helpers/department-delete';
import { screenYmd } from '../helpers/screen-date';
import { assertIsolatedTarget } from '../../../scripts/e2e-isolation.mjs';
/**
 * [2026-10-05 반박 리뷰 반영 — blocker 회귀 방지] 단추 중심의 맨 위 요소가 단추 자신(또는 그 안)인가. 창이 낮을 때(기본 뷰포트
 * 1280×720 포함) 권한 표 상자가 편집기 안에서 넘쳐 저장 막대를 덮으면 클릭이 표 칸에 떨어진다('td intercepts pointer events').
 * 클릭이 시간 초과로 끝나기 전에 무엇이 덮었는지 이름 붙여 말한다.
 */
async function expectUncovered(button: Locator, label: string) {
    await button.scrollIntoViewIfNeeded();
    await expect.poll(() => button.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return hit === null ? 'null' : element.contains(hit) ? 'button' : `${hit.tagName.toLowerCase()}${hit.id ? `#${hit.id}` : ''}`;
    }), label).toBe('button');
}
test.describe('사용자와 권한 관리', () => {
    test.describe('Admin System (Core Management)', () => {
        test.use({ storageState: 'playwright/.auth/admin.json' });
        test.describe('Security & Authority Management', () => {
            const suffix = Math.random().toString(36).substring(7);
            const authCode = `ROLE_E2E_${suffix.toUpperCase()}`;
            const groupId = `GROUP_E2E_${suffix.toUpperCase()}`;
            test('권한 그룹·사용자 분류 그룹 등록과 퇴역 롤 경로 이동', async ({ securityAdminPage }) => {
                console.log('\n>>> Starting Security & Authority CRUD Flow');
                // 1. Authority Management
                await securityAdminPage.gotoAuthorities();
                await securityAdminPage.createAuthority(authCode, `E2E Auth ${suffix}`);
                // 2. Group Management
                await securityAdminPage.gotoGroups();
                await securityAdminPage.createGroup(groupId, `E2E Group ${suffix}`);
                // 3. Role Management
                await securityAdminPage.gotoRoles();
                console.log('>>> Security & Authority CRUD Completed');
            });
        });
    });
});
test.describe('권한 변경과 충돌 제어', () => {
    const AUTHORIZATION = '/api/v1/admin/authorization';
    const USERS = '/api/v1/admin/system/users';
    const MENUS = '/api/v1/admin/system/menus';
    // [2026-10-04 프로그램 목록 퇴역] 합집합·회수 탐침을 프로그램 목록 조회(PROGRAM_READ)에서 행정 코드 조회(ADMCODE_READ)로
    //   옮겼다. 둘 다 ROLE_USER 에 없는 단일 READ 권한 하나로만 열리는 조회다(권한 원장 defaultGroups: ADMIN·SYSTEM).
    const ADMCODES = '/api/v1/admin/system/codes/administ';
    type Headers = Record<string, string>;
    type Grant = {
        type: 'OPERATION' | 'NAVIGATION';
        code: string;
    };
    type Group = {
        code: string;
        name: string;
        description: string | null;
        grants: Grant[];
        version: string;
        complete: boolean;
    };
    type Membership = {
        userId: string;
        groups: string[];
        version: string;
        complete: boolean;
    };
    type CurrentUser = {
        id: string;
        esntlId: string;
        groups: string[];
        permissions: string[];
        authorizationVersion: string;
    };
    type Navigation = {
        code: string;
        name: string;
        parentCode: string | null;
        route?: string | null;
        useYn?: string;
    };
    type MenuNode = {
        id: number;
        children: MenuNode[];
    };
    async function data<T>(response: APIResponse, label: string, expectedStatus = 200): Promise<T> {
        // Assert status only: response headers, credentials and login bodies are never diagnostic output.
        expect(response.status(), label).toBe(expectedStatus);
        const envelope = await response.json() as {
            data: T;
        };
        if (envelope.data === null || envelope.data === undefined)
            throw new Error(`${label}: response data is missing`);
        return envelope.data;
    }
    async function group(request: APIRequestContext, headers: Headers, code: string): Promise<Group> {
        const snapshot = await data<Group>(await request.get(`${AUTHORIZATION}/groups/${code}`, { headers }), '그룹 전체 조회');
        expect(snapshot.code).toBe(code);
        expect(snapshot.complete).toBe(true);
        expect(snapshot.version).toMatch(/^[a-f0-9]{64}$/);
        return snapshot;
    }
    async function membership(request: APIRequestContext, headers: Headers, userId: string): Promise<Membership> {
        const snapshot = await data<Membership>(await request.get(`${AUTHORIZATION}/users/${userId}/groups`, { headers }), '사용자 전체 배정 조회');
        expect(snapshot.userId).toBe(userId);
        expect(snapshot.complete).toBe(true);
        expect(snapshot.version).toMatch(/^[a-f0-9]{64}$/);
        return snapshot;
    }
    async function replaceGrants(request: APIRequestContext, headers: Headers, code: string, grants: Grant[]) {
        const before = await group(request, headers, code);
        const response = await request.put(`${AUTHORIZATION}/groups/${code}/grants`, {
            headers, data: { grants, reason: 'E2E 권한 준비', version: before.version, complete: true },
        });
        expect(response.status(), '임시 그룹 기능권한 변경').toBe(200);
        return group(request, headers, code);
    }
    async function replaceGroups(request: APIRequestContext, headers: Headers, userId: string, groups: string[]) {
        const before = await membership(request, headers, userId);
        const response = await request.put(`${AUTHORIZATION}/users/${userId}/groups`, {
            headers, data: { assignments: groups.map((code) => ({ code, endYmd: '' })), reason: 'E2E 권한 준비', version: before.version, complete: true },
        });
        expect(response.status(), '임시 사용자 그룹 배정 변경').toBe(200);
        return membership(request, headers, userId);
    }
    test('즐겨찾기는 권한 회수 때 보존되고 모바일 확인 후에만 정리된다', async ({ adminRequest, actorPage, playwright, baseURL }) => {
        if (!baseURL || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseURL).hostname)) {
            throw new Error('Bookmark fixtures require the isolated loopback E2E stack.');
        }
        const suffix = randomBytes(4).toString('hex');
        const userId = `e2e_bm_${suffix}`;
        const groupCode = `ROLE_E2E_${suffix.toUpperCase()}`;
        const password = `Bookmark1!${randomBytes(16).toString('hex')}`;
        const loginRequest = await playwright.request.newContext({ baseURL, ...anonymousCsrfRequestState(baseURL) });
        let groupCreated = false;
        let userCreated = false;
        let actor: Awaited<ReturnType<typeof actorPage>> | undefined;
        let menuNo: number | undefined;
        let primaryFailure: unknown;
        try {
            const createdGroup = await adminRequest.post(`${AUTHORIZATION}/groups`, {
                data: { code: groupCode, name: `즐겨찾기 검증 ${suffix}`, description: '이 시험만 사용하는 그룹' },
            });
            groupCreated = createdGroup.ok();
            expect(createdGroup.status()).toBe(201);
            const createdUser = await adminRequest.post(USERS, {
                data: { userId, pswd: password, userNm: '즐겨찾기 검증 사용자', role: 'USER' },
            });
            userCreated = createdUser.ok();
            expect(createdUser.status()).toBe(201);
            expect((await loginRequest.post('/api/v1/auth/login', { data: { userId, password } })).status()).toBe(200);
            const me = await data<CurrentUser>(await loginRequest.get('/api/v1/auth/me'), '즐겨찾기 사용자 확인');
            expect(me.id).toBe(userId);
            expect(me.esntlId).not.toBe(userId);
            const catalog = await data<{ navigation: Navigation[] }>(await adminRequest.get(`${AUTHORIZATION}/catalog`), '메뉴 카탈로그');
            const leaf = catalog.navigation.find(entry => entry.route === '/admin/system/menus' && entry.useYn !== 'N');
            if (!leaf) throw new Error('The canonical menu management leaf is missing.');
            menuNo = Number(leaf.code);
            expect(Number.isSafeInteger(menuNo) && menuNo > 0).toBe(true);
            const navigation: Grant[] = [];
            const visited = new Set<string>();
            let node: Navigation | undefined = leaf;
            while (node) {
                if (visited.has(node.code)) throw new Error('Navigation catalog contains a cycle.');
                visited.add(node.code);
                navigation.push({ type: 'NAVIGATION', code: node.code });
                if (!node.parentCode) break;
                const parentCode: string = node.parentCode;
                node = catalog.navigation.find(entry => entry.code === parentCode);
                if (!node) throw new Error('Navigation catalog has a missing ancestor.');
            }
            const grants: Grant[] = [{ type: 'OPERATION', code: 'MENU_READ' }, ...navigation];
            const hiddenGrants = grants.filter(grant => grant.type !== 'NAVIGATION' || grant.code !== leaf.code);
            await replaceGrants(adminRequest, {}, groupCode, grants);
            await replaceGroups(adminRequest, {}, me.esntlId, [groupCode]);
            // [V2_153] 기본 그룹(ROLE_USER) 회수는 그 전에 받은 세션을 끊는다 — 옛 세션은 401 이고 다시 로그인한 세션으로 잇는다.
            //   아래의 메뉴 표시(NAVIGATION) 회수는 세션을 끊지 않으므로 같은 화면에서 즐겨찾기 보존을 본다.
            expect((await loginRequest.get('/api/v1/auth/me')).status(), '그룹 회수 전에 받은 세션은 끊긴다').toBe(401);
            // 로그인은 CSRF 쿠키를 교체하므로 익명 컨텍스트의 고정 헤더 대신 현재 쿠키와 맞춘다.
            const relogin = (await loginRequest.storageState()).cookies.find(cookie => cookie.name === CSRF_COOKIE)?.value;
            if (!relogin) throw new Error('Bookmark relogin requires the current CSRF cookie.');
            expect((await loginRequest.post('/api/v1/auth/login', { data: { userId, password }, headers: { [CSRF_HEADER]: relogin } })).status()).toBe(200);
            actor = await actorPage({ storageState: await loginRequest.storageState(), viewport: { width: 1440, height: 1000 } });
            const actorBrowser = actor.page;
            await actorBrowser.goto('/admin/system/menus');
            const sidebar = actorBrowser.getByRole('navigation', { name: '주 메뉴 탐색', exact: true });
            const toggle = sidebar.getByRole('button', { name: `${leaf.name} 즐겨찾기`, exact: true });
            const added = actorBrowser.waitForResponse(response => new URL(response.url()).pathname === `/api/v1/menus/bookmarks/${menuNo}` && response.request().method() === 'PUT');
            await toggle.click();
            expect((await added).status()).toBe(200);
            await expect(toggle).toHaveAttribute('aria-pressed', 'true');
            const favorites = actorBrowser.getByRole('group', { name: '즐겨찾기', exact: true });
            await expect(favorites.getByRole('link', { name: leaf.name, exact: true })).toBeVisible();
            type BookmarkStatus = { bookmarks: { menuNo: number; menuNm: string }[]; unavailableCount: number };
            const status = () => loginRequest.get('/api/v1/menus/bookmarks/status').then(response => data<BookmarkStatus>(response, '즐겨찾기 상태'));

            await replaceGrants(adminRequest, {}, groupCode, hiddenGrants);
            await actorBrowser.reload();
            expect(await status()).toEqual({ bookmarks: [], unavailableCount: 1 });
            await expect(favorites.getByRole('link', { name: leaf.name, exact: true })).toHaveCount(0);
            await expect(favorites).toContainText('사용할 수 없는 즐겨찾기 1개가 보관되어 있습니다.');
            await replaceGrants(adminRequest, {}, groupCode, grants);
            await actorBrowser.reload();
            await expect(favorites.getByRole('link', { name: leaf.name, exact: true })).toBeVisible();
            expect((await status()).unavailableCount).toBe(0);

            await replaceGrants(adminRequest, {}, groupCode, hiddenGrants);
            await actorBrowser.reload();
            await actorBrowser.setViewportSize({ width: 390, height: 844 });
            await actorBrowser.getByRole('button', { name: '주 메뉴 열기', exact: true }).click();
            const cleanup = favorites.getByRole('button', { name: '사용할 수 없는 즐겨찾기 삭제', exact: true });
            let cleanupRequests = 0;
            actorBrowser.on('request', request => {
                if (new URL(request.url()).pathname === '/api/v1/menus/bookmarks/cleanup' && request.method() === 'POST') cleanupRequests++;
            });
            await cleanup.click();
            const confirmation = actorBrowser.getByRole('dialog', { name: '사용할 수 없는 즐겨찾기 삭제', exact: true });
            await expect(confirmation).toBeVisible();
            await expect(confirmation.getByRole('button', { name: '취소', exact: true })).toBeFocused();
            await test.info().attach('bookmark-cleanup-mobile', { body: await actorBrowser.screenshot(), contentType: 'image/png' });
            await actorBrowser.keyboard.press('Escape');
            await expect(confirmation).toHaveCount(0);
            await expect(sidebar).toBeVisible();
            await expect(cleanup).toBeFocused();
            expect((await status()).unavailableCount).toBe(1);
            expect(cleanupRequests).toBe(0);
            await cleanup.click();
            const cleaned = actorBrowser.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/menus/bookmarks/cleanup' && response.request().method() === 'POST');
            await confirmation.getByRole('button', { name: '삭제', exact: true }).click();
            expect((await cleaned).status()).toBe(200);
            expect(cleanupRequests).toBe(1);
            expect(await status()).toEqual({ bookmarks: [], unavailableCount: 0 });
            await replaceGrants(adminRequest, {}, groupCode, grants);
            await actorBrowser.setViewportSize({ width: 1440, height: 1000 });
            await actorBrowser.reload();
            await expect(toggle).toHaveAttribute('aria-pressed', 'false');
            const readded = actorBrowser.waitForResponse(response => new URL(response.url()).pathname === `/api/v1/menus/bookmarks/${menuNo}` && response.request().method() === 'PUT');
            await toggle.click();
            expect((await readded).status()).toBe(200);
            await expect(favorites.getByRole('link', { name: leaf.name, exact: true })).toBeVisible();
        } catch (error) {
            primaryFailure = error;
            throw error;
        } finally {
            const cleanupFailures: unknown[] = [];
            if (actor) {
                try { await actor.context.close(); } catch (error) { cleanupFailures.push(error); }
            }
            if (menuNo !== undefined) {
                try {
                    // 로그인은 CSRF 쿠키를 교체하므로 익명 컨텍스트의 고정 헤더 대신 현재 쿠키와 맞춘다.
                    const csrf = (await loginRequest.storageState()).cookies.find(cookie => cookie.name === CSRF_COOKIE)?.value;
                    if (!csrf) throw new Error('Bookmark cleanup requires the current CSRF cookie.');
                    expect((await loginRequest.delete(`/api/v1/menus/bookmarks/${menuNo}`, {
                        headers: { [CSRF_HEADER]: csrf },
                    })).status()).toBe(200);
                }
                catch (error) { cleanupFailures.push(error); }
            }
            if (userCreated) {
                try { expect((await adminRequest.delete(`${USERS}/${userId}`)).status()).toBe(200); }
                catch (error) { cleanupFailures.push(error); }
            }
            if (groupCreated) {
                try {
                    const current = await group(adminRequest, {}, groupCode);
                    expect((await adminRequest.delete(`${AUTHORIZATION}/groups/${groupCode}`, { params: { version: current.version } })).status()).toBe(200);
                } catch (error) { cleanupFailures.push(error); }
            }
            await loginRequest.dispose();
            if (cleanupFailures.length) throw new AggregateError(primaryFailure === undefined ? cleanupFailures : [primaryFailure, ...cleanupFailures], 'Bookmark fixture cleanup failed');
        }
    });

    type DepartmentMember = Membership & {
        loginId: string;
        userName: string;
    };
    type DepartmentSnapshot = {
        departmentId: string;
        users: DepartmentMember[];
        version: string;
        complete: boolean;
    };
    const DEPT_API = '/api/v1/admin/system/departments';
    async function departmentSnapshot(request: APIRequestContext, headers: Headers, departmentId: string) {
        const snapshot = await data<DepartmentSnapshot>(await request.get(`${AUTHORIZATION}/departments/${departmentId}/memberships`, { headers }), '부서 전체 배정 조회');
        expect(snapshot.departmentId).toBe(departmentId);
        expect(snapshot.complete).toBe(true);
        expect(snapshot.version).toMatch(/^[a-f0-9]{64}$/);
        for (const member of snapshot.users) {
            expect(member.complete).toBe(true);
            expect(member.version).toMatch(/^[a-f0-9]{64}$/);
        }
        return snapshot;
    }
    /** 전용 사용자와 부서에서 선택 사용자만 변경하고, 다른 그룹과 미선택 구성원의 배정을 보존한다. */
    test.describe('보안 관리 쓰기 경로', () => {
        test.use({ storageState: 'playwright/.auth/admin.json' });
        test('부서 그룹 추가·회수는 선택한 사용자에게만 적용하고 다른 그룹을 보존한다', async ({ page, playwright, baseURL }) => {
            if (!baseURL || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseURL).hostname)) {
                throw new Error('Department authorization fixtures require the isolated loopback E2E stack.');
            }
            // Own this context so a browser timeout cannot dispose the API before fixture cleanup.
            const request = await playwright.request.newContext({ baseURL, ...anonymousCsrfRequestState(baseURL) });
            const auth = { Authorization: `Bearer ${getAdminBearerToken()}` };
            const suffix = randomBytes(4).toString('hex');
            const departmentName = `E2E26 Dept ${suffix}`;
            const groupCode = `ROLE_E2E_${suffix.toUpperCase()}`;
            const userA = `e2e26_${suffix}a`;
            const userB = `e2e26_${suffix}b`;
            const createdUsers: string[] = [];
            let departmentId: string | undefined;
            let groupCreated = false;
            let primaryFailure: unknown;
            try {
                const department = await request.post(DEPT_API, { headers: auth, data: { ognzNm: departmentName } });
                departmentId = await data<string>(department, '전용 부서 생성', 201);
                const createdGroup = await request.post(`${AUTHORIZATION}/groups`, {
                    headers: auth, data: { code: groupCode, name: `E2E26 그룹 ${suffix}`, description: '부서 선택 배정 검증 전용' },
                });
                groupCreated = createdGroup.ok();
                expect(createdGroup.status(), '전용 그룹 생성').toBe(201);
                for (const [userId, userNm] of [[userA, '부서선택사용자'], [userB, '부서보존사용자']]) {
                    const created = await request.post(USERS, {
                        headers: auth,
                        data: { userId, userNm, pswd: `Dept1!${randomBytes(16).toString('hex')}`, role: 'USER', ognzId: departmentId },
                    });
                    if (created.ok())
                        createdUsers.push(userId!);
                    expect(created.status(), '전용 부서 사용자 생성').toBe(201);
                }
                const before = await departmentSnapshot(request, auth, departmentId);
                expect(before.users.map(member => member.loginId).sort()).toEqual([userA, userB]);
                expect(before.users.every(member => member.groups.length === 1 && member.groups[0] === 'ROLE_USER')).toBe(true);
                const selected = before.users.find(member => member.loginId === userA);
                if (!selected)
                    throw new Error('The selected fixture user is missing from its department.');
                const rejected = await request.put(`${AUTHORIZATION}/departments/${departmentId}/memberships`, {
                    headers: auth,
                    data: { userIds: [selected.userId], groupCode: `MISSING_${suffix}`, action: 'ADD', reason: 'E2E 권한 준비', version: before.version, complete: true },
                });
                expect(rejected.status(), '존재하지 않는 그룹은 추가할 수 없음').toBe(404);
                expect(await departmentSnapshot(request, auth, departmentId)).toEqual(before);
                await page.goto('/admin/security/dept-authority');
                await expect(page).toHaveURL(/\/admin\/security\/dept-authority$/);
                const departmentSearch = page.getByRole('textbox', { name: '부서 검색', exact: true });
                await departmentSearch.fill(departmentName);
                // [DIP C9] 검색어는 조회/Enter 로 적용한다.
                await departmentSearch.press('Enter');
                await page.getByRole('region', { name: '부서 목록', exact: true }).getByRole('button', { name: departmentName, exact: true }).click();
                const editor = page.getByRole('region', { name: '부서 구성원 그룹 배정', exact: true });
                await expect(editor.getByRole('heading', { name: '전체 구성원 2명', exact: true })).toBeVisible();
                await expect(editor.getByRole('button', { name: '선택한 0명에게 적용', exact: true })).toBeDisabled();
                await expect(editor.getByText('선택한 사용자에게 지정한 그룹만 추가합니다. 다른 그룹 배정은 유지됩니다.', { exact: true })).toBeVisible();
                await editor.getByRole('combobox', { name: '권한 그룹', exact: true }).selectOption(groupCode);
                await editor.getByRole('list', { name: '부서 전체 구성원', exact: true }).getByRole('listitem')
                    .filter({ hasText: userA }).getByRole('checkbox').check();
                await editor.getByRole('textbox', { name: '바꾸는 사유', exact: true }).fill('부서 담당 업무 조정');
                await editor.getByRole('button', { name: '선택한 1명에게 적용', exact: true }).click();
                const confirmation = page.getByRole('dialog', { name: '부서 사용자 그룹 변경', exact: true });
                await expect(confirmation.getByText(/다른 그룹은 유지됩니다/)).toBeVisible();
                const saved = page.waitForResponse(response => new URL(response.url()).pathname === `${AUTHORIZATION}/departments/${departmentId}/memberships`
                    && response.request().method() === 'PUT');
                await confirmation.getByRole('button', { name: '그룹 배정', exact: true }).click();
                expect((await saved).status(), '선택 구성원 그룹 추가 UI 저장').toBe(200);
                const added = await departmentSnapshot(request, auth, departmentId);
                expect(added.users.find(member => member.loginId === userA)?.groups).toEqual([groupCode, 'ROLE_USER']);
                expect(added.users.find(member => member.loginId === userB)).toEqual(before.users.find(member => member.loginId === userB));
                expect(added.version).not.toBe(before.version);
                const stale = await request.put(`${AUTHORIZATION}/departments/${departmentId}/memberships`, {
                    headers: auth,
                    data: { userIds: [selected.userId], groupCode, action: 'REMOVE', reason: 'E2E 권한 준비', version: before.version, complete: true },
                });
                expect(stale.status(), '오래된 부서 명부는 최신 배정을 덮어쓸 수 없음').toBe(409);
                expect(await departmentSnapshot(request, auth, departmentId)).toEqual(added);
                await editor.getByRole('combobox', { name: '변경 방식', exact: true }).selectOption('REMOVE');
                await editor.getByRole('combobox', { name: '권한 그룹', exact: true }).selectOption(groupCode);
                await editor.getByRole('list', { name: '부서 전체 구성원', exact: true }).getByRole('listitem')
                    .filter({ hasText: userA }).getByRole('checkbox').check();
                await editor.getByRole('textbox', { name: '바꾸는 사유', exact: true }).fill('부서 담당 업무 조정');
                await editor.getByRole('button', { name: '선택한 1명에게 적용', exact: true }).click();
                await expect(confirmation.getByText(/회수합니다/)).toBeVisible();
                const [removed] = await Promise.all([
                    page.waitForResponse(response => new URL(response.url()).pathname === `${AUTHORIZATION}/departments/${departmentId}/memberships`
                        && response.request().method() === 'PUT'),
                    confirmation.getByRole('button', { name: '권한 회수', exact: true }).click(),
                ]);
                expect(removed.status(), '선택 구성원 그룹 회수 UI 저장').toBe(200);
                const after = await departmentSnapshot(request, auth, departmentId);
                expect(after.users.find(member => member.loginId === userA)?.groups).toEqual(['ROLE_USER']);
                expect(after.users.find(member => member.loginId === userB)).toEqual(before.users.find(member => member.loginId === userB));
                await page.goto('/');
            }
            catch (error) {
                primaryFailure = error;
                throw error;
            }
            finally {
                const cleanupFailures: string[] = [];
                for (const userId of createdUsers) {
                    try {
                        const removed = await request.delete(`${USERS}/${userId}`, { headers: auth });
                        if (removed.status() !== 200)
                            cleanupFailures.push(`department fixture user cleanup status=${removed.status()}`);
                    }
                    catch {
                        cleanupFailures.push('department fixture user cleanup request failed');
                    }
                }
                if (groupCreated) {
                    try {
                        const snapshot = await group(request, auth, groupCode);
                        const removed = await request.delete(`${AUTHORIZATION}/groups/${groupCode}`, { headers: auth, params: { version: snapshot.version } });
                        if (removed.status() !== 200)
                            cleanupFailures.push(`department fixture group cleanup status=${removed.status()}`);
                    }
                    catch {
                        cleanupFailures.push('department fixture group cleanup request failed');
                    }
                }
                if (departmentId) {
                    try {
                        const removed = await deleteDepartment(request, departmentId, auth);
                        if (removed.status() !== 200)
                            cleanupFailures.push(`department fixture cleanup status=${removed.status()}`);
                    }
                    catch {
                        cleanupFailures.push('department fixture cleanup request failed');
                    }
                }
                await request.dispose();
                if (cleanupFailures.length > 0) {
                    const cleanupError = new Error(cleanupFailures.join('; '));
                    if (primaryFailure !== undefined)
                        throw new AggregateError([primaryFailure, cleanupError], 'Department authorization test and fixture cleanup failed');
                    throw cleanupError;
                }
            }
        });
        test('로그인 보안 정책 화면이 정본 경로에서 살아 있다', async ({ page }) => {
            // ⚠ 이 단언의 핵심은 "리다이렉트되지 않는다" 이다. 2026-08-27 이전에는 next.config 의
            //   config redirect 가 이 경로를 삼켜 424줄 화면과 API 5개가 전 경로에서 도달 불가였고,
            //   메뉴 9020120 의 modern_route 가 이 경로를 정본으로 선언하는데도 그랬다.
            await page.goto('/admin/security/login-policy');
            await expect(page).toHaveURL(/\/admin\/security\/login-policy/, { timeout: 20000 });
            // 목록 화면의 조작 수단이 실제로 렌더돼야 한다 — 셸만 살아 있는 것으로는 부족하다.
            await expect(page.getByLabel('사용자 ID 또는 성명 검색'), '로그인 정책 화면에는 대상 사용자를 찾는 검색이 있어야 한다').toBeVisible({ timeout: 20000 });
            await expect(page.getByLabel('로그인 정책 목록 새로고침')).toBeVisible();
            // 정책 수정 진입점(사용자별)이 노출되는지 — 없으면 화면이 읽기 전용으로 죽은 것이다.
            //
            // ⚠ `count()` 는 **즉시 평가**라 목록이 아직 도착하지 않았으면 0 을 돌려준다. 검색창이
            //   보인다고 목록까지 온 것은 아니다 — 그 둘은 다른 시점이다. 2026-09-02 CI 에서 정확히
            //   이 이유로 red 가 났다(`getByLabel(검색)` 은 통과, 그 다음 `count()` 가 0).
            //   비동기 목록에는 `toBeVisible` 로 **기다리며** 단언해야 한다.
            const editButtons = page.getByRole('button', { name: /로그인 정책 수정$/ });
            await expect(editButtons.first(), '로그인 정책 대상 사용자가 최소 1명은 조회돼야 한다(목록이 비면 이 화면은 조작 불가다)').toBeVisible({ timeout: 20000 });
        });
    });
    test.describe('복수 권한 그룹의 실제 API와 편집 화면', () => {
        test.use({ storageState: 'playwright/.auth/admin.json' });
        test('그룹 합집합·부분/완전 회수·403·오래된 버전 409와 검색 중 전체 선택 보존', async ({ page, actorPage, playwright, baseURL }) => {
            if (!baseURL || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseURL).hostname)) {
                throw new Error('Authorization fixtures require the isolated loopback E2E stack.');
            }
            const request = await playwright.request.newContext({ baseURL, ...anonymousCsrfRequestState(baseURL) });
            const administrator = { Authorization: `Bearer ${getAdminBearerToken()}` };
            const suffix = randomBytes(4).toString('hex');
            const userId = `e2e_authz_${suffix}`;
            const password = `Authz1!${randomBytes(16).toString('hex')}`;
            const groupA = `ROLE_E2E_${suffix.toUpperCase()}_A`;
            const groupB = `ROLE_E2E_${suffix.toUpperCase()}_B`;
            const groupNameA = `E2E 권한 A ${suffix}`;
            const createdGroups: string[] = [];
            let userCreated = false;
            let primaryFailure: unknown;
            try {
                for (const [code, name] of [[groupA, groupNameA], [groupB, `E2E 권한 B ${suffix}`]]) {
                    const response = await request.post(`${AUTHORIZATION}/groups`, {
                        headers: administrator, data: { code, name, description: '이 테스트에서만 사용하는 권한 그룹' },
                    });
                    if (response.ok())
                        createdGroups.push(code!);
                    expect(response.status(), '전용 그룹 생성').toBe(201);
                }
                const created = await request.post(USERS, {
                    headers: administrator, data: { userId, pswd: password, userNm: 'E2E 권한 사용자', role: 'USER' },
                });
                userCreated = created.ok();
                expect(created.status(), '전용 사용자 생성').toBe(201);
                // Keep the BFF's login cookie out of the context that alternates explicit bearer subjects.
                const signIn = async () => {
                    const loginRequest = await playwright.request.newContext({ baseURL, ...anonymousCsrfRequestState(baseURL) });
                    let issued: string | undefined;
                    try {
                        const login = await loginRequest.post('/api/v1/auth/login', { data: { userId, password } });
                        expect(login.status(), '전용 사용자 로그인').toBe(200);
                        issued = (login.headers()['set-cookie'] ?? '').split('\n')
                            .map(line => /^accessToken=([^;]+)/.exec(line.trim())?.[1]).find(Boolean);
                    } finally {
                        await loginRequest.dispose();
                    }
                    if (!issued)
                        throw new Error('Fixture login did not set an access cookie.');
                    return issued;
                };
                // 권한 추가와 메뉴 표시(NAVIGATION) 변경은 같은 토큰의 다음 요청부터 반영된다(요청마다 현재 권한을 읽는다).
                // [V2_153] 그룹·기능권한 회수는 그 전에 받은 토큰을 끊는다(세션차수) — 회수 뒤에는 옛 토큰이 401 인지 보고 다시 로그인한다.
                let token = await signIn();
                let user = { Authorization: `Bearer ${token}` };
                const current = () => request.get('/api/v1/auth/me', { headers: user }).then(response => data<CurrentUser>(response, '현재 사용자 권한 조회'));
                const reloginAfterRevocation = async (label: string) => {
                    expect((await request.get('/api/v1/auth/me', { headers: user })).status(), `${label}: 회수 전에 받은 토큰은 끊긴다`).toBe(401);
                    token = await signIn();
                    user = { Authorization: `Bearer ${token}` };
                };
                const initial = await current();
                expect(initial.id).toBe(userId);
                expect(initial.groups).toEqual(['ROLE_USER']);
                const esntlId = initial.esntlId;
                if (!esntlId)
                    throw new Error('Fixture user has no internal identifier.');
                const catalog = await data<{
                    navigation: Navigation[];
                }>(await request.get(`${AUTHORIZATION}/catalog`, { headers: administrator }), '권한 카탈로그 조회');
                const menu = catalog.navigation.find(entry => entry.parentCode === null)?.code;
                if (!menu)
                    throw new Error('The migrated menu catalog is empty.');
                const grantsA: Grant[] = [{ type: 'OPERATION', code: 'MENU_READ' }, { type: 'NAVIGATION', code: menu }];
                const grantsB: Grant[] = [{ type: 'OPERATION', code: 'MENU_READ' }, { type: 'OPERATION', code: 'ADMCODE_READ' }];
                const beforeUi = await replaceGrants(request, administrator, groupA, grantsA);
                await replaceGrants(request, administrator, groupB, grantsB);
                await test.step('그룹 편집 UI는 검색 밖의 기존 기능권한과 메뉴 선택을 보존한다', async () => {
                    // 앱 안에서 들어와야 Back 이 같은 문서 안의 이동이 된다(미저장 확인은 앱 라우터 이동을 가로챈다).
                    await page.goto('/admin');
                    await page.getByRole('main').getByRole('link', { name: '권한 그룹 관리', exact: true }).click();
                    await expect(page).toHaveURL(/\/admin\/security\/authority$/);
                    await expect(page.getByRole('heading', { name: '권한 그룹 관리', exact: true })).toBeVisible();
                    // [2026-10-05] 처음 들어오면 첫 그룹의 작업대가 바로 열린다 — 그룹을 고르기 전에도 화면별 권한 표가 보인다.
                    const firstEditor = page.getByRole('region', { name: /권한 설정$/ });
                    await expect(firstEditor).toBeVisible();
                    await expect(firstEditor.getByRole('group', { name: '화면별 권한 선택', exact: true })).toBeVisible();
                    await page.getByRole('textbox', { name: '그룹 검색', exact: true }).fill(groupA);
                    await page.getByRole('region', { name: '권한 그룹 목록', exact: true }).getByRole('button').filter({ hasText: groupA }).click();
                    const editor = page.getByRole('region', { name: `${groupNameA} 권한 설정`, exact: true });
                    await expect(editor).toBeVisible();
                    // [2026-10-02 2단계] 기본 탭은 '화면별 권한'(메뉴 트리 × 메뉴 표시·화면 진입·등록·수정·삭제·그 밖의 기능)이다.
                    // 기능권한을 영역 × 행위로 보려면 '기능별 권한' 탭을 연다. 칸의 이름은 '영역 × 행위 (코드)'다.
                    await expect(editor.getByRole('tab', { name: /^화면별 권한/ })).toHaveAttribute('aria-selected', 'true');
                    await editor.getByRole('tab', { name: /^기능별 권한/ }).click();
                    await editor.getByRole('textbox', { name: '기능 검색', exact: true }).fill('ADMCODE_READ');
                    const admcode = editor.getByRole('checkbox', { name: /\(ADMCODE_READ\)$/ });
                    await expect(admcode).not.toBeChecked();
                    await admcode.check();
                    // 탭 전환은 화면 안 상태라 이탈 확인 없이 편집을 유지하고 URL 도 바꾸지 않는다.
                    // Back/다른 화면 이동을 취소하면 같은 편집기와 선택이 남아야 한다.
                    await editor.getByRole('tab', { name: /^화면별 권한/ }).click();
                    await expect(editor.getByRole('group', { name: '화면별 권한 선택', exact: true })).toBeVisible();
                    await expect(page).toHaveURL(/\/admin\/security\/authority$/);
                    await expect(page.getByRole('dialog', { name: '저장하지 않은 변경' })).toHaveCount(0);
                    await page.evaluate(() => history.back());
                    const discard = page.getByRole('dialog', { name: '저장하지 않은 변경' });
                    await expect(discard).toBeVisible();
                    await discard.getByRole('button', { name: '계속 편집', exact: true }).click();
                    await expect(page).toHaveURL(/\/admin\/security\/authority$/);
                    await expect(editor.getByRole('tab', { name: /^화면별 권한/ })).toHaveAttribute('aria-selected', 'true');
                    await editor.getByRole('tab', { name: /^기능별 권한/ }).click();
                    await expect(admcode).toBeChecked();
                    // 머리글의 검색 링크다 — 같은 이름의 메뉴 링크(나의 업무·즐겨찾기)와 가른다.
                    await page.getByRole('banner').getByRole('link', { name: '통합 검색', exact: true }).click();
                    await expect(discard).toBeVisible();
                    await discard.getByRole('button', { name: '계속 편집', exact: true }).click();
                    await expect(admcode).toBeChecked();
                    const saved = page.waitForResponse(response => new URL(response.url()).pathname === `${AUTHORIZATION}/groups/${groupA}/grants`
                        && response.request().method() === 'PUT');
                    await editor.getByRole('textbox', { name: '바꾸는 사유', exact: true }).fill('업무 담당 변경');
                    await expectUncovered(editor.getByRole('button', { name: '권한 변경 저장', exact: true }), '기능별 권한 탭의 저장 단추를 표 상자가 덮지 않는다');
                    await editor.getByRole('button', { name: '권한 변경 저장', exact: true }).click();
                    expect((await saved).status(), '그룹 편집 UI 저장').toBe(200);
                    const afterUi = await group(request, administrator, groupA);
                    expect(afterUi.grants).toEqual(expect.arrayContaining([...grantsA, { type: 'OPERATION', code: 'ADMCODE_READ' }]));
                    expect(afterUi.grants).toHaveLength(3);
                    const stale = await request.put(`${AUTHORIZATION}/groups/${groupA}/grants`, {
                        headers: administrator, data: { grants: [], reason: 'E2E 권한 준비', version: beforeUi.version, complete: true },
                    });
                    expect(stale.status(), '오래된 그룹 버전은 다른 변경을 덮어쓸 수 없음').toBe(409);
                    expect(await group(request, administrator, groupA)).toEqual(afterUi);
                    await page.goto('/');
                });
                await replaceGrants(request, administrator, groupA, grantsA);
                const combined = await replaceGroups(request, administrator, esntlId, [groupA, groupB]);
                expect(combined.groups).toEqual([groupA, groupB]);
                await reloginAfterRevocation('기본 그룹(ROLE_USER) 회수');
                const union = await current();
                expect(union.groups).toEqual([groupA, groupB]);
                expect(union.permissions).toEqual(['ADMCODE_READ', 'MENU_READ']);
                expect(union.authorizationVersion).not.toBe(initial.authorizationVersion);
                expect((await request.get(MENUS, { headers: user })).status()).toBe(200);
                expect((await request.get(ADMCODES, { headers: user })).status()).toBe(200);
                expect((await request.get(`${AUTHORIZATION}/groups`, { headers: user })).status(), '업무 그룹은 권한관리 조회 불가').toBe(403);
                const protectedGroup = await group(request, administrator, groupA);
                expect((await request.put(`${AUTHORIZATION}/groups/${groupA}/grants`, {
                    headers: user, data: { grants: [], reason: 'E2E 권한 준비', version: protectedGroup.version, complete: true },
                })).status(), '업무 그룹은 권한관리 변경 불가').toBe(403);
                expect(await group(request, administrator, groupA)).toEqual(protectedGroup);
                await test.step('메뉴 계층 회수는 하위 표시까지 제거하고 기능 권한과 직접 URL 인가는 별도로 유지한다', async () => {
                    const visible = await data<{
                        list: MenuNode[];
                    }>(await request.get('/api/v1/menus/head', { headers: administrator }), '관리자 메뉴 트리 조회');
                    const visibleRoot = visible.list.find(entry => entry.children.length > 0);
                    if (!visibleRoot)
                        throw new Error('A visible parent and child are required for the hierarchy fixture.');
                    const visibleChild = visibleRoot.children[0];
                    const leaf = visibleChild!.children[0] ?? visibleChild;
                    const rootMenu = catalog.navigation.find(entry => entry.code === String(visibleRoot.id));
                    if (!rootMenu)
                        throw new Error('Visible root is missing from the complete navigation catalog.');
                    await replaceGrants(request, administrator, groupA, [{ type: 'OPERATION', code: 'MENU_READ' }]);
                    await page.goto('/admin/security/authority');
                    await page.getByRole('textbox', { name: '그룹 검색', exact: true }).fill(groupA);
                    await page.getByRole('region', { name: '권한 그룹 목록', exact: true }).getByRole('button').filter({ hasText: groupA }).click();
                    const editor = page.getByRole('region', { name: `${groupNameA} 권한 설정`, exact: true });
                    // [2026-10-02 2단계] 메뉴 표시는 '화면별 권한' 표의 '메뉴 표시' 칸이다. 칸 이름은 '메뉴 × 메뉴 표시 (메뉴 번호)'다.
                    const screensTab = editor.getByRole('tab', { name: /^화면별 권한/ });
                    await screensTab.click();
                    const table = editor.getByRole('group', { name: '화면별 권한 선택', exact: true });
                    const menuCellName = (id: number) => new RegExp(` × 메뉴 표시 \\(${id}\\)$`);
                    const menuCell = (id: number) => table.getByRole('checkbox', { name: menuCellName(id) });
                    // filter({ has }) 의 내부 locator 는 그 줄 안에서 상대로 찾는다 — 편집기·표부터 시작하는 locator 를 넣으면 어떤 줄도 맞지 않는다.
                    const rowOf = (id: number) => table.getByRole('row').filter({ has: page.getByRole('checkbox', { name: menuCellName(id) }) });
                    const rootCheckbox = menuCell(visibleRoot.id);
                    const leafCheckbox = menuCell(leaf!.id);
                    // 처음에는 영역만 펼친다 — 3단계 화면은 그 섹션을 펼쳐야 보인다(진입 권한 문제가 있는 섹션은 펼친 채 시작한다).
                    if (leaf !== visibleChild) {
                        const sectionToggle = rowOf(visibleChild!.id).getByRole('button', { name: /하위 메뉴 (펼치기|접기)$/ });
                        if (await sectionToggle.getAttribute('aria-expanded') === 'false')
                            await sectionToggle.click();
                    }
                    // [2026-10-05 사용자 승인] 영역·섹션 줄의 메뉴 표시 칸은 그 아래 메뉴의 집계이고, 누르면 아래 메뉴 전체를 켜고 끈다.
                    // 그래서 상위 줄의 상태는 켜짐(true)·일부(mixed)·꺼짐(false) 가운데 하나로 본다(aria-checked).
                    await expect(rootCheckbox).toHaveAttribute('aria-checked', 'false');
                    await leafCheckbox.check();
                    await expect(rootCheckbox, '하위 선택은 필요한 모든 상위 선택을 함께 추가한다').not.toHaveAttribute('aria-checked', 'false');
                    await expect(menuCell(visibleChild!.id)).not.toHaveAttribute('aria-checked', 'false');
                    const rootRow = rowOf(visibleRoot.id);
                    await rootRow.getByRole('button', { name: `${rootMenu.name} 하위 메뉴 접기`, exact: true }).click();
                    await expect(rootRow.getByRole('button', { name: `${rootMenu.name} 하위 메뉴 펼치기`, exact: true })).toHaveAttribute('aria-expanded', 'false');
                    // 일부만 켜진 영역 줄은 한 번 누르면 아래 전체를 켜고, 다시 누르면 아래 전체를 끈다.
                    if (await rootCheckbox.getAttribute('aria-checked') !== 'true')
                        await rootCheckbox.click();
                    await expect(rootCheckbox).toHaveAttribute('aria-checked', 'true');
                    await rootCheckbox.click();
                    await expect(rootCheckbox).toHaveAttribute('aria-checked', 'false');
                    await rootRow.getByRole('button', { name: `${rootMenu.name} 하위 메뉴 펼치기`, exact: true }).click();
                    await expect(leafCheckbox, '접혀 있던 하위 선택도 부모와 함께 회수된다').not.toBeChecked();
                    // Leave a leaf (and so its ancestors) selected and then revoke it so the persisted change is observable.
                    await leafCheckbox.check();
                    const saveSelected = page.waitForResponse(response => new URL(response.url()).pathname === `${AUTHORIZATION}/groups/${groupA}/grants` && response.request().method() === 'PUT');
                    await editor.getByRole('textbox', { name: '바꾸는 사유', exact: true }).fill('업무 담당 변경');
                    await expectUncovered(editor.getByRole('button', { name: '권한 변경 저장', exact: true }), '화면별 권한 탭의 저장 단추를 표 상자가 덮지 않는다');
                    await editor.getByRole('button', { name: '권한 변경 저장', exact: true }).click();
                    expect((await saveSelected).status()).toBe(200);
                    const selectedSnapshot = await group(request, administrator, groupA);
                    const withNavigation = selectedSnapshot.grants.filter(grant => grant.type === 'NAVIGATION').map(grant => grant.code);
                    expect(withNavigation, '하위만 켜도 모든 상위가 명시적으로 저장된다').toEqual(expect.arrayContaining([String(visibleRoot.id), String(visibleChild!.id), String(leaf!.id)]));
                    // 과다 부여를 막는다. 하위 하나를 켜면 그 메뉴와 상위 전부만 켜진다(toggleNavigationPermission). 고른 줄에 하위 메뉴가
                    //   있으면 그 줄은 아래 메뉴 전체를 켜므로 그 아래도 함께다. 집합은 화면과 같은 카탈로그 계층으로 계산한다.
                    const parentOf = new Map(catalog.navigation.map(entry => [entry.code, entry.parentCode] as const));
                    const lineage = (code: string) => {
                        const chain: string[] = [];
                        let current: string | null | undefined = code;
                        while (current && !chain.includes(current)) {
                            chain.push(current);
                            current = parentOf.get(current);
                        }
                        return chain;
                    };
                    const leafCode = String(leaf!.id);
                    const expectedNavigation = catalog.navigation.map(entry => entry.code)
                        .filter(code => lineage(code).includes(leafCode) || lineage(leafCode).includes(code));
                    expect([...withNavigation].sort(), '고른 메뉴와 그 상위(고른 줄의 하위) 밖의 메뉴 표시가 함께 저장되지 않는다').toEqual([...expectedNavigation].sort());
                    expect(selectedSnapshot.grants.filter(grant => grant.type === 'OPERATION'), '메뉴 표시만 바꿨으니 기능권한은 그대로다').toEqual([{ type: 'OPERATION', code: 'MENU_READ' }]);
                    // [A2] 저장 뒤에도 잠기지 않는다 — 응답 스냅샷이 새 기준선이라 '최신 정보 적용' 없이 이어서 편집한다.
                    await expect(screensTab).toHaveAttribute('aria-selected', 'true');
                    await expect(rootCheckbox).not.toHaveAttribute('aria-checked', 'false');
                    await expect(rootCheckbox).toBeEnabled();
                    if (await rootCheckbox.getAttribute('aria-checked') !== 'true')
                        await rootCheckbox.click();
                    await rootCheckbox.click();
                    await expect(rootCheckbox).toHaveAttribute('aria-checked', 'false');
                    const saveRevoked = page.waitForResponse(response => new URL(response.url()).pathname === `${AUTHORIZATION}/groups/${groupA}/grants` && response.request().method() === 'PUT');
                    await editor.getByRole('textbox', { name: '바꾸는 사유', exact: true }).fill('업무 담당 변경');
                    await editor.getByRole('button', { name: '권한 변경 저장', exact: true }).click();
                    expect((await saveRevoked).status()).toBe(200);
                    const withoutNavigation = await group(request, administrator, groupA);
                    expect(withoutNavigation.grants).toEqual([{ type: 'OPERATION', code: 'MENU_READ' }]);
                    expect((await data<{
                        list: MenuNode[];
                    }>(await request.get('/api/v1/menus/head', { headers: user }), '회수 후 메뉴 조회')).list).toEqual([]);
                    expect((await data<{
                        list: MenuNode[];
                    }>(await request.get('/api/v1/menus/left', { headers: user, params: { menuNo: visibleRoot.id } }), '숨긴 상위의 하위 메뉴 직접 조회')).list).toEqual([]);
                    expect((await request.get(MENUS, { headers: user })).status(), '메뉴 표시 회수는 기능권한을 회수하지 않는다').toBe(200);
                    const directPage = await request.get('/admin/system/menus', { headers: { Cookie: `accessToken=${token}` }, maxRedirects: 0 });
                    expect(directPage.status(), '기능권한 보유자는 메뉴를 숨겨도 등록 화면 URL에 접근할 수 있다').toBe(200);
                    const orphan = await request.put(`${AUTHORIZATION}/groups/${groupA}/grants`, {
                        headers: administrator, data: { grants: [...withoutNavigation.grants, { type: 'NAVIGATION', code: String(leaf!.id) }], reason: 'E2E 권한 준비', version: withoutNavigation.version, complete: true },
                    });
                    expect(orphan.status(), '상위 없이 하위만 부여하는 직접 API 요청은 거절한다').toBe(400);
                    expect(await group(request, administrator, groupA)).toEqual(withoutNavigation);
                    await replaceGrants(request, administrator, groupA, grantsA);
                    await page.goto('/');
                });
                await test.step('투표 관리는 두 조회 권한을 모두 요구하고 등록 권한을 별도로 검사한다', async () => {
                    const routes = ['/admin/survey/polls', '/admin/survey/polls/manage'];
                    for (const permissions of [['POLL_READ'], ['POLL_READ_ALL'], ['POLL_CREATE']]) {
                        await replaceGrants(request, administrator, groupA,
                            permissions.map(code => ({ type: 'OPERATION', code })));
                        await reloginAfterRevocation(`A 를 ${permissions.join('+')} 로 좁힘`);
                        for (const route of routes) {
                            const denied = await request.get(route, { headers: { Cookie: `accessToken=${token}` }, maxRedirects: 0 });
                            expect(denied.status(), `${permissions.join('+')}만으로 관리 화면 진입 불가`).toBe(307);
                            expect(new URL(denied.headers().location!, baseURL).searchParams.get('auth_error')).toBe('unauthorized');
                        }
                        const directWrite = await request.post('/api/v1/polls', {
                            headers: user,
                            data: { pollNm: `E2E AND ${suffix}`, pollBgngYmd: '20990101', pollEndYmd: '20990102',
                                pollKndCd: 'POLL01', pollDsuseYn: 'N', pollArticles: [{ pollArtclNm: 'A' }, { pollArtclNm: 'B' }] },
                        });
                        expect(directWrite.status(), '조회 권한이나 등록 권한 일부만 가진 직접 쓰기도 거부').toBe(403);
                    }
                    const reads: Grant[] = ['POLL_READ', 'POLL_READ_ALL'].map(code => ({ type: 'OPERATION', code }));
                    await replaceGrants(request, administrator, groupA, reads);
                    await reloginAfterRevocation('A 에서 POLL_CREATE 회수');
                    const actor = await actorPage({ storageState: { cookies: [], origins: [] } });
                    try {
                        await actor.context.addCookies([{ name: 'accessToken', value: token, url: baseURL, httpOnly: true, sameSite: 'Strict' }]);
                        await actor.page.goto(routes[0]!);
                        await expect(actor.page.getByRole('heading', { name: '온라인 투표 관리', exact: true })).toBeVisible();
                        await expect(actor.page.getByRole('button', { name: '알림', exact: true })).toHaveCount(0);
                        await expect(actor.page.getByRole('button', { name: '신규 설문 등록', exact: true })).toHaveCount(0);
                        await replaceGrants(request, administrator, groupA, [...reads, { type: 'OPERATION', code: 'POLL_CREATE' }]);
                        await actor.page.reload();
                        await actor.page.getByRole('button', { name: '신규 설문 등록', exact: true }).click();
                        await expect(actor.page.getByRole('dialog', { name: '신규 설문 등록', exact: true })).toBeVisible();
                        await actor.page.keyboard.press('Escape');
                        await actor.page.goto('/');
                        await expect(actor.page.getByRole('heading', { name: '업무 홈', exact: true })).toBeVisible();
                        await expect(actor.page.getByRole('status').filter({
                            hasText: '업무 홈 대시보드에 접근할 권한이 없습니다.',
                        })).toBeVisible();
                    } finally {
                        await actor.context.close();
                    }
                    await replaceGrants(request, administrator, groupA, grantsA);
                    await reloginAfterRevocation('A 의 투표 권한 회수');
                });
                // 두 그룹이 함께 주던 권한은 한쪽에서 회수해도 다른 쪽으로 남는다(회수는 세션을 끊고, 새 세션은 합집합을 받는다).
                await replaceGrants(request, administrator, groupB, [{ type: 'OPERATION', code: 'ADMCODE_READ' }]);
                await reloginAfterRevocation('B 에서 MENU_READ 회수');
                expect((await current()).permissions).toEqual(['ADMCODE_READ', 'MENU_READ']);
                expect((await request.get(MENUS, { headers: user })).status(), 'A에 남은 공유 조회 권한 보존').toBe(200);
                const onlyB = await replaceGroups(request, administrator, esntlId, [groupB]);
                expect(onlyB.groups).toEqual([groupB]);
                await reloginAfterRevocation('그룹 A 회수');
                expect((await current()).permissions).toEqual(['ADMCODE_READ']);
                expect((await request.get(MENUS, { headers: user })).status(), 'A 회수 뒤 새 세션에도 A 의 권한은 없다').toBe(403);
                const revokedPage = await request.get('/admin/system/menus', { headers: { Cookie: `accessToken=${token}` }, maxRedirects: 0 });
                expect(revokedPage.status(), '기능권한 회수 후 새 토큰으로 직접 URL 진입도 거절한다').toBe(307);
                expect(new URL(revokedPage.headers().location!, baseURL).searchParams.get('auth_error')).toBe('unauthorized');
                expect((await request.get(ADMCODES, { headers: user })).status(), '다른 그룹 B의 권한 보존').toBe(200);
                const staleMembership = await request.put(`${AUTHORIZATION}/users/${esntlId}/groups`, {
                    headers: administrator, data: { assignments: [], reason: 'E2E 권한 준비', version: combined.version, complete: true },
                });
                expect(staleMembership.status(), '오래된 전체 배정은 현재 B를 지울 수 없음').toBe(409);
                expect(await membership(request, administrator, esntlId)).toEqual(onlyB);
                await replaceGroups(request, administrator, esntlId, []);
                expect((await request.get('/api/v1/auth/me', { headers: user })).status(), '그룹 B 회수(완전 회수): 회수 전에 받은 토큰은 끊긴다').toBe(401);
                // 그룹이 하나도 없는 사용자는 역할이 없어 화면 로그인(BFF)이 세션을 만들지 않는다 — 백엔드에 직접 로그인해
                //   새 세션에도 USER 권한이 암묵적으로 생기지 않는지 본다(일정 계약 시험과 같은 직접 호출).
                const apiUrl = (await assertIsolatedTarget()).apiUrl;
                const direct = await playwright.request.newContext({ baseURL: `${apiUrl}/`, ...anonymousCsrfRequestState(`${apiUrl}/`) });
                try {
                    const login = await direct.post('/api/v1/auth/login', { data: { userId, password } });
                    expect(login.status(), '그룹 없는 사용자의 직접 로그인').toBe(200);
                    const issued = (await login.json() as { data?: { accessToken?: string } }).data?.accessToken;
                    if (!issued)
                        throw new Error('Direct login returned no access token.');
                    token = issued;
                    user = { Authorization: `Bearer ${token}` };
                } finally {
                    await direct.dispose();
                }
                const empty = await current();
                expect(empty.groups).toEqual([]);
                expect(empty.permissions).toEqual([]);
                expect((await request.get(ADMCODES, { headers: user })).status(), '완전 회수 후 USER 권한이 암묵적으로 복구되지 않음').toBe(403);
            }
            catch (error) {
                primaryFailure = error;
                throw error;
            }
            finally {
                const cleanupFailures: string[] = [];
                if (userCreated) {
                    try {
                        const removed = await request.delete(`${USERS}/${userId}`, { headers: administrator });
                        if (removed.status() !== 200)
                            cleanupFailures.push(`fixture user cleanup status=${removed.status()}`);
                    }
                    catch {
                        cleanupFailures.push('fixture user cleanup request failed');
                    }
                }
                for (const code of createdGroups) {
                    try {
                        const snapshot = await group(request, administrator, code);
                        const removed = await request.delete(`${AUTHORIZATION}/groups/${code}`, {
                            headers: administrator, params: { version: snapshot.version },
                        });
                        if (removed.status() !== 200)
                            cleanupFailures.push(`fixture group cleanup status=${removed.status()}`);
                    }
                    catch {
                        cleanupFailures.push('fixture group cleanup request failed');
                    }
                }
                await request.dispose();
                if (cleanupFailures.length > 0) {
                    const cleanupError = new Error(cleanupFailures.join('; '));
                    if (primaryFailure !== undefined)
                        throw new AggregateError([primaryFailure, cleanupError], 'Authorization test and fixture cleanup failed');
                    throw cleanupError;
                }
            }
        });
    });
    /**
     * [2026-10-02 2단계 D6·A6] 그룹 쪽에서 구성원을 한꺼번에 추가·회수하고, 그룹을 복제한다. 구성원 변경은 그룹 버전을 바꾸지
     * 않으므로 열려 있던 권한 초안이 그대로 저장된다(S1). 정리는 ROLE_E2E_ 코드 그룹을 구성원 해제 뒤 지운다.
     */
    test.describe('그룹 구성원 일괄 변경과 그룹 복제', () => {
        test.use({ storageState: 'playwright/.auth/admin.json' });
        type UserChoice = {
            id: string;
            userId: string;
            userNm: string;
        };
        type Change = {
            group: string | null;
            reason: string | null;
        };
        test('구성원 추가·회수는 권한 초안을 흔들지 않고, 복제한 그룹은 원본 권한과 사유를 남긴다', async ({ page, playwright, baseURL, consoleGuard }) => {
            if (!baseURL || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseURL).hostname)) {
                throw new Error('Authorization fixtures require the isolated loopback E2E stack.');
            }
            const request = await playwright.request.newContext({ baseURL, ...anonymousCsrfRequestState(baseURL) });
            const auth = { Authorization: `Bearer ${getAdminBearerToken()}` };
            const suffix = randomBytes(4).toString('hex').toUpperCase();
            const groupCode = `ROLE_E2E_${suffix}`;
            const copyCode = `ROLE_E2E_${suffix}_C`;
            const groupName = `E2E 구성원 그룹 ${suffix}`;
            const copyName = `E2E 복제 그룹 ${suffix}`;
            const loginId = `e2e_member_${suffix.toLowerCase()}`;
            const userName = `E2E 구성원 ${suffix}`;
            const createdGroups: string[] = [];
            let userCreated = false;
            let primaryFailure: unknown;
            const members = async (code: string) => data<{ list: UserChoice[]; total: number }>(
                await request.get(`${AUTHORIZATION}/groups/${code}/members`, { headers: auth, params: { page: 1, size: 100 } }), '그룹 구성원 조회');
            const choices = async (keyword: string) => (await data<{ list: UserChoice[] }>(
                await request.get(`${AUTHORIZATION}/users`, { headers: auth, params: { keyword, page: 1, size: 100 } }), '배정 대상 사용자 조회')).list;
            try {
                const createdGroup = await request.post(`${AUTHORIZATION}/groups`, { headers: auth, data: { code: groupCode, name: groupName, description: '구성원 일괄 변경 검증 전용' } });
                if (createdGroup.ok())
                    createdGroups.push(groupCode);
                expect(createdGroup.status(), '전용 그룹 생성').toBe(201);
                const initial = await replaceGrants(request, auth, groupCode, [{ type: 'OPERATION', code: 'MENU_READ' }]);
                const createdUser = await request.post(USERS, {
                    headers: auth, data: { userId: loginId, userNm: userName, pswd: `Member1!${randomBytes(16).toString('hex')}`, role: 'USER' },
                });
                userCreated = createdUser.ok();
                expect(createdUser.status(), '전용 사용자 생성').toBe(201);
                const own = (await choices(loginId)).find(choice => choice.userId === loginId);
                if (!own) throw new Error('전용 사용자가 배정 대상 목록에 없습니다.');

                await page.goto('/admin/security/authority');
                await page.getByRole('textbox', { name: '그룹 검색', exact: true }).fill(groupCode);
                await page.getByRole('region', { name: '권한 그룹 목록', exact: true }).getByRole('button').filter({ hasText: groupCode }).click();
                const editor = page.getByRole('region', { name: `${groupName} 권한 설정`, exact: true });
                await expect(editor).toBeVisible();
                // 권한 초안을 하나 만들어 둔다 — 구성원을 바꿔도 그대로 남아 같은 버전으로 저장되어야 한다.
                await editor.getByRole('tab', { name: /^기능별 권한/ }).click();
                await editor.getByRole('textbox', { name: '기능 검색', exact: true }).fill('ADMCODE_READ');
                await editor.getByRole('checkbox', { name: /\(ADMCODE_READ\)$/ }).check();

                await editor.getByRole('tab', { name: /^구성원/ }).click();
                // 추가 창은 열리자마자 전체 사용자 첫 20명의 그룹을 읽는다. 그 사이 병렬 시험이 자기 임시 사용자를 지우면 그 사람만 404 다.
                // 이 시험의 사용자는 허용에서 빼고, 허용한 사람은 한 번씩만 404 였는지와 정말 지워졌는지를 끝에서 확인한다.
                const foreignGroups = new RegExp(`^https?://[^/]+${AUTHORIZATION}/users/(?!${own.id}/)(USR_[0-9A-F]+)/groups$`);
                const missing: string[] = [];
                page.on('response', response => {
                    const id = foreignGroups.exec(response.url())?.[1];
                    if (id && response.status() === 404) missing.push(id);
                });
                consoleGuard.expectErrors([{
                    id: 'E2E-MEMBER-ADD-FOREIGN-USER-404',
                    specScope: 'security-administration.spec.ts :: 구성원 추가·회수는 권한 초안을 흔들지 않고, 복제한 그룹은 원본 권한과 사유를 남긴다',
                    channel: 'response', urlPattern: foreignGroups, method: 'GET', status: 404,
                    messagePattern: null, minOccurrences: 0, maxOccurrences: 20, expiresAt: '2027-06-30',
                    reason: '병렬 시험이 지운 임시 사용자의 그룹 조회만 허용한다.',
                }]);
                const firstChoices = page.waitForResponse(response => new URL(response.url()).pathname === `${AUTHORIZATION}/users` && response.request().method() === 'GET');
                await editor.getByRole('button', { name: '구성원 추가', exact: true }).click();
                const shown = (await (await firstChoices).json() as { data: { list: UserChoice[] } }).data.list;
                const addDialog = page.getByRole('dialog', { name: `'${groupName}' 구성원 추가`, exact: true });
                await addDialog.getByRole('textbox', { name: '추가할 사용자 이름·로그인 ID', exact: true }).fill(loginId);
                await addDialog.getByRole('button', { name: '조회', exact: true }).click();
                const candidate = addDialog.getByRole('list', { name: '사용자 검색 결과', exact: true }).getByRole('checkbox', { name: `${userName} · ${loginId}`, exact: true });
                await expect(candidate).toBeEnabled();
                await candidate.check();
                const added = page.waitForResponse(response => new URL(response.url()).pathname === `${AUTHORIZATION}/groups/${groupCode}/members` && response.request().method() === 'PATCH');
                await expect(addDialog.getByRole('button', { name: '1명 추가', exact: true }), '사유 없이는 추가하지 못한다').toBeDisabled();
                const lastDay = `${Number(screenYmd().slice(0, 4)) + 1}-01-31`;
                await addDialog.getByLabel('종료일', { exact: true }).fill(lastDay);
                await addDialog.getByRole('textbox', { name: '바꾸는 사유', exact: true }).fill('파견 기간 동안 배정');
                await addDialog.getByRole('button', { name: '1명 추가', exact: true }).click();
                expect((await added).status(), '구성원 일괄 추가 UI 저장').toBe(200);
                await expect(addDialog).toHaveCount(0);
                const afterAdd = await members(groupCode);
                expect(afterAdd.list.map(member => member.userId)).toEqual([loginId]);
                await expect(editor.getByRole('list', { name: '배정된 사용자 목록', exact: true })).toContainText(`${lastDay}까지`);
                expect((await group(request, auth, groupCode)).version, '구성원 변경은 그룹 버전을 바꾸지 않는다').toBe(initial.version);

                await editor.getByRole('checkbox', { name: `${userName} (${loginId}) 선택`, exact: true }).check();
                await editor.getByRole('textbox', { name: '바꾸는 사유', exact: true }).fill('업무 담당 변경');
                await editor.getByRole('button', { name: '선택한 1명 회수', exact: true }).click();
                const revoked = page.waitForResponse(response => new URL(response.url()).pathname === `${AUTHORIZATION}/groups/${groupCode}/members` && response.request().method() === 'PATCH');
                const confirmation = page.getByRole('dialog', { name: '구성원 회수', exact: true });
                await expect(confirmation.getByText(/다른 그룹 배정은 그대로 유지됩니다/)).toBeVisible();
                await confirmation.getByRole('button', { name: '1명 회수', exact: true }).click();
                expect((await revoked).status(), '구성원 일괄 회수 UI 저장').toBe(200);
                expect((await members(groupCode)).list).toEqual([]);

                // 구성원을 두 번 바꿨어도 권한 초안은 남아 있고, 처음 읽은 버전으로 저장된다.
                await editor.getByRole('tab', { name: /^기능별 권한/ }).click();
                await expect(editor.getByRole('checkbox', { name: /\(ADMCODE_READ\)$/ })).toBeChecked();
                const savedGrants = page.waitForResponse(response => new URL(response.url()).pathname === `${AUTHORIZATION}/groups/${groupCode}/grants` && response.request().method() === 'PUT');
                await editor.getByRole('textbox', { name: '바꾸는 사유', exact: true }).fill('업무 담당 변경');
                await editor.getByRole('button', { name: '권한 변경 저장', exact: true }).click();
                expect((await savedGrants).status(), '구성원 변경 뒤 권한 초안 저장').toBe(200);
                const source = await group(request, auth, groupCode);
                expect(source.grants).toEqual(expect.arrayContaining([{ type: 'OPERATION', code: 'MENU_READ' }, { type: 'OPERATION', code: 'ADMCODE_READ' }]));

                // [2026-10-05] 편집기 머리를 한 줄로 줄이며 복제를 '더보기' 안으로 옮겼다(팝오버는 문서 끝에 그려져 편집기 밖에서 찾는다).
                await editor.getByRole('button', { name: '더보기', exact: true }).click();
                await page.getByRole('dialog', { name: `${groupName} 더보기`, exact: true }).getByRole('button', { name: '이 그룹으로 새 그룹 만들기', exact: true }).click();
                const copyDialog = page.getByRole('dialog', { name: '이 그룹으로 새 그룹 만들기', exact: true });
                await copyDialog.getByRole('textbox', { name: '그룹 코드', exact: true }).fill(copyCode);
                await copyDialog.getByRole('textbox', { name: '그룹명', exact: true }).fill(copyName);
                const copied = page.waitForResponse(response => new URL(response.url()).pathname === `${AUTHORIZATION}/groups/${groupCode}/copies` && response.request().method() === 'POST');
                await copyDialog.getByRole('button', { name: '새 그룹 만들기', exact: true }).click();
                const copyResponse = await copied;
                if (copyResponse.ok())
                    createdGroups.push(copyCode);
                expect(copyResponse.status(), '그룹 복제 UI 저장').toBe(201);
                await expect(page.getByRole('region', { name: `${copyName} 권한 설정`, exact: true })).toBeVisible();
                const copy = await group(request, auth, copyCode);
                expect([...copy.grants].sort((a, b) => a.code.localeCompare(b.code))).toEqual([...source.grants].sort((a, b) => a.code.localeCompare(b.code)));
                expect((await members(copyCode)).list, '구성원은 복사하지 않는다').toEqual([]);
                const history = await data<{ list: Change[] }>(await request.get(`${AUTHORIZATION}/history`, { headers: auth, params: { groupCode: copyCode, page: 1, size: 20 } }), '복제 그룹 이력 조회');
                expect(history.list.some(change => change.reason?.includes(groupCode)), '이력 사유에 복제 원본이 남는다').toBe(true);
                await page.goto('/');
                expect(new Set(missing).size, '같은 사용자의 그룹 조회가 되풀이해 404 였다').toBe(missing.length);
                for (const id of missing) {
                    const target = shown.find(choice => choice.id === id);
                    expect(target, '첫 목록에 없던 사용자의 그룹 조회가 404 였다').toBeDefined();
                    expect((await choices(target!.userId)).map(choice => choice.id), '지워지지 않은 사용자의 그룹 조회가 404 였다').not.toContain(id);
                }
            }
            catch (error) {
                primaryFailure = error;
                throw error;
            }
            finally {
                const cleanupFailures: string[] = [];
                // 구성원을 먼저 해제한다 — 구성원이 남은 그룹은 지울 수 없다(409).
                for (const code of createdGroups) {
                    try {
                        const remaining = await members(code);
                        if (remaining.list.length > 0) {
                            const released = await request.patch(`${AUTHORIZATION}/groups/${code}/members`, {
                                headers: auth, data: { add: [], remove: remaining.list.map(member => member.id), reason: 'E2E 권한 준비', complete: true },
                            });
                            if (released.status() !== 200)
                                cleanupFailures.push(`fixture member cleanup status=${released.status()}`);
                        }
                    }
                    catch {
                        cleanupFailures.push('fixture member cleanup request failed');
                    }
                }
                if (userCreated) {
                    try {
                        const removed = await request.delete(`${USERS}/${loginId}`, { headers: auth });
                        if (removed.status() !== 200)
                            cleanupFailures.push(`fixture user cleanup status=${removed.status()}`);
                    }
                    catch {
                        cleanupFailures.push('fixture user cleanup request failed');
                    }
                }
                for (const code of [...createdGroups].reverse()) {
                    try {
                        const snapshot = await group(request, auth, code);
                        const removed = await request.delete(`${AUTHORIZATION}/groups/${code}`, { headers: auth, params: { version: snapshot.version } });
                        if (removed.status() !== 200)
                            cleanupFailures.push(`fixture group cleanup status=${removed.status()}`);
                    }
                    catch {
                        cleanupFailures.push('fixture group cleanup request failed');
                    }
                }
                await request.dispose();
                if (cleanupFailures.length > 0) {
                    const cleanupError = new Error(cleanupFailures.join('; '));
                    if (primaryFailure !== undefined)
                        throw new AggregateError([primaryFailure, cleanupError], 'Group member and copy test and fixture cleanup failed');
                    throw cleanupError;
                }
            }
        });
    });
    /**
     * [2026-10-02 3단계 G2·G3] 권한 묶음은 저장하지 않은 변경에만 더하고 기존 '권한 변경 저장'이 저장한다 — 더한 메뉴 표시는
     * 상위 메뉴까지 명시적이다(묵시 배정 없음). 그룹 비교는 읽기 전용이고, 편집 버튼이 그 그룹 편집기의 탭으로 옮긴다.
     * 정리는 ROLE_E2E_ 코드 그룹을 지운다(구성원을 두지 않는다).
     */
    test.describe('권한 묶음 적용과 그룹 비교', () => {
        test.use({ storageState: 'playwright/.auth/admin.json' });
        const BUNDLE_NAME = '배너·팝업·도움말 관리';
        test('묶음을 더해 저장하면 기능권한과 상위 메뉴까지의 메뉴 표시가 저장되고, 비교가 그 그룹의 편집기로 옮긴다', async ({ page, playwright, baseURL }) => {
            if (!baseURL || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseURL).hostname)) {
                throw new Error('Authorization fixtures require the isolated loopback E2E stack.');
            }
            const request = await playwright.request.newContext({ baseURL, ...anonymousCsrfRequestState(baseURL) });
            const auth = { Authorization: `Bearer ${getAdminBearerToken()}` };
            const suffix = randomBytes(4).toString('hex').toUpperCase();
            const groupCode = `ROLE_E2E_${suffix}_B`;
            const groupName = `E2E 묶음 그룹 ${suffix}`;
            let created = false;
            let primaryFailure: unknown;
            try {
                const createdGroup = await request.post(`${AUTHORIZATION}/groups`, { headers: auth, data: { code: groupCode, name: groupName, description: '권한 묶음 적용 검증 전용' } });
                created = createdGroup.ok();
                expect(createdGroup.status(), '전용 그룹 생성').toBe(201);

                await page.goto('/admin/security/authority');
                await page.getByRole('textbox', { name: '그룹 검색', exact: true }).fill(groupCode);
                await page.getByRole('region', { name: '권한 그룹 목록', exact: true }).getByRole('button').filter({ hasText: groupCode }).click();
                const editor = page.getByRole('region', { name: `${groupName} 권한 설정`, exact: true });
                await expect(editor).toBeVisible();
                await editor.getByRole('button', { name: '권한 묶음 적용', exact: true }).click();
                const dialog = page.getByRole('dialog', { name: '권한 묶음 적용', exact: true });
                await dialog.getByRole('radio', { name: BUNDLE_NAME, exact: true }).check();
                // 메뉴 표시도 1개 이상 더한다 — 0개를 받아들이면 메뉴 판정이 깨져도 이 검증이 통과한다.
                const bundlePreview = dialog.getByRole('region', { name: '묶음 미리보기', exact: true });
                await expect(bundlePreview).toContainText(/기능권한 추가 [1-9]\d*개\(이미 있음 0개\) · 메뉴 표시 추가 [1-9]\d*개/);
                // 새 그룹은 권한 없이 시작하므로 미리보기가 알린 메뉴 표시 수가 곧 저장될 메뉴 표시 수다.
                const previewedNavigation = /메뉴 표시 추가 (\d+)개/.exec(await bundlePreview.textContent() ?? '')?.[1];
                expect(previewedNavigation, '묶음 미리보기의 메뉴 표시 수').toMatch(/^[1-9]\d*$/);
                await dialog.getByRole('button', { name: '선택한 묶음을 초안에 추가', exact: true }).click();
                await expect(dialog).toHaveCount(0);
                // 초안에 더했을 뿐이다 — 저장 전 요약이 늘어난 수를 보인다.
                // [2026-10-05] 저장 막대는 늘 보이는 한 줄 요약이다.
                await expect(editor.getByText(/^저장 전 변경: 추가 [1-9]\d* · 회수 0$/)).toBeVisible();
                const saved = page.waitForResponse(response => new URL(response.url()).pathname === `${AUTHORIZATION}/groups/${groupCode}/grants` && response.request().method() === 'PUT');
                await editor.getByRole('textbox', { name: '바꾸는 사유', exact: true }).fill('업무 담당 변경');
                await editor.getByRole('button', { name: '권한 변경 저장', exact: true }).click();
                expect((await saved).status(), '묶음을 더한 권한 저장').toBe(200);

                const snapshot = await group(request, auth, groupCode);
                const operations = snapshot.grants.filter(grant => grant.type === 'OPERATION').map(grant => grant.code);
                expect(operations).toEqual(expect.arrayContaining(['BANNER_READ', 'BANNER_CREATE', 'POPUP_READ', 'HELP_READ']));
                const catalog = await data<{ navigation: Navigation[]; operations: { code: string }[] }>(await request.get(`${AUTHORIZATION}/catalog`, { headers: auth }), '권한 카탈로그 조회');
                // 과다 부여를 막는다 — 저장된 기능권한은 묶음 원장의 권한 가운데 현재 기능 목록에 있는 것과 정확히 같아야 한다
                //   (permission-bundle-model.previewBundle 이 목록에 없는 코드는 더하지 않는다).
                // 경로는 리터럴 하나로 둔다 — 조각으로 이으면 변경 범위 계약이 중간 접두(config/governance)를 폴더째 읽기로 센다.
                const bundleLedger = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../config/governance/permission-bundles.json'), 'utf8')) as {
                    bundles: { name: string; permissions: string[] }[];
                };
                const bundle = bundleLedger.bundles.find(entry => entry.name === BUNDLE_NAME);
                if (!bundle)
                    throw new Error(`Permission bundle ledger has no '${BUNDLE_NAME}'.`);
                const catalogOperations = new Set(catalog.operations.map(operation => operation.code));
                expect([...operations].sort(), '묶음 밖의 기능권한이 함께 저장되지 않는다').toEqual(bundle.permissions.filter(code => catalogOperations.has(code)).sort());
                const navigation = new Set(snapshot.grants.filter(grant => grant.type === 'NAVIGATION').map(grant => grant.code));
                expect(navigation.size, '미리보기가 알린 메뉴 표시 수만큼만 저장된다').toBe(Number(previewedNavigation));
                // 상위 메뉴 검사는 빈 집합에서도 통과하므로, 묶음 화면(배너 및 팝업 관리)의 메뉴가 실제로 저장됐는지 먼저 확인한다.
                const bannerMenus = catalog.navigation.filter(entry => entry.route === '/admin/system/banner' && entry.useYn === 'Y');
                expect(bannerMenus.length, '배너 화면을 여는 사용 중 메뉴가 카탈로그에 있다').toBeGreaterThan(0);
                expect(bannerMenus.some(entry => navigation.has(entry.code)), '묶음이 배너 화면 메뉴의 메뉴 표시를 저장한다').toBe(true);
                for (const code of navigation) {
                    const parent = catalog.navigation.find(entry => entry.code === code)?.parentCode ?? null;
                    if (parent !== null)
                        expect(navigation.has(parent), `메뉴 ${code}의 상위 메뉴 ${parent}도 명시적으로 저장된다`).toBe(true);
                }

                // 편집기의 저장은 응답 뒤 다시 읽기까지 끝나야 끝난다 — 그 전에 영역을 옮기면 '저장 중' 안내만 뜨고 옮겨지지 않는다.
                await expect(editor.getByRole('button', { name: '권한 변경 저장', exact: true }), '저장과 다시 읽기가 끝났다').toHaveAttribute('aria-busy', 'false');
                await page.getByRole('button', { name: '그룹 비교', exact: true }).click();
                const comparison = page.getByRole('region', { name: '그룹 비교', exact: true });
                await comparison.getByRole('combobox', { name: /^A 그룹/ }).selectOption(groupCode);
                await comparison.getByRole('combobox', { name: /^B 그룹/ }).selectOption('ROLE_USER');
                await expect(comparison.getByText(/^A에만 [1-9]\d* · B에만 \d+/)).toBeVisible();
                await comparison.getByRole('tab', { name: '기능별', exact: true }).click();
                await comparison.getByRole('button', { name: `${groupName}에서 편집 (배너)`, exact: true }).click();
                await expect(editor.getByRole('tab', { name: /^기능별 권한/ })).toHaveAttribute('aria-selected', 'true');
                await page.goto('/');
            }
            catch (error) {
                primaryFailure = error;
                throw error;
            }
            finally {
                const cleanupFailures: string[] = [];
                if (created) {
                    try {
                        const snapshot = await group(request, auth, groupCode);
                        const removed = await request.delete(`${AUTHORIZATION}/groups/${groupCode}`, { headers: auth, params: { version: snapshot.version } });
                        if (removed.status() !== 200)
                            cleanupFailures.push(`fixture group cleanup status=${removed.status()}`);
                    }
                    catch {
                        cleanupFailures.push('fixture group cleanup request failed');
                    }
                }
                await request.dispose();
                if (cleanupFailures.length > 0) {
                    const cleanupError = new Error(cleanupFailures.join('; '));
                    if (primaryFailure !== undefined)
                        throw new AggregateError([primaryFailure, cleanupError], 'Permission bundle test and fixture cleanup failed');
                    throw cleanupError;
                }
            }
        });
    });
});
