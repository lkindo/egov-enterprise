import { expect, test } from '../fixtures/browser-test';
import { randomUUID } from 'node:crypto';
import { OpsGovernancePage } from '../pages/OpsGovernancePage';
/**
 * Ops Governance
 * 시스템의 보안과 운영 효율성을 극대화하는 영역 검증
 */
test.describe('Ops Governance', () => {
    test.use({ viewport: { width: 1920, height: 1080 } });
    test("조직 정책 별칭이 정본 화면으로 이동하고 조직 정책 탭이 선택된다", async ({ adminPage }) => {
        const opsPage = new OpsGovernancePage(adminPage);
        await test.step('Admin: Navigate to Login Policy Hub', async () => {
            await opsPage.gotoLoginPolicy();
        });
        await test.step('Admin: Verify Policies Tab Accessibility', async () => {
            await opsPage.verifyPolicyTab();
        });
    });
    test('새 정책을 화면에서 등록하고 다시 열어 업무 키와 내용을 확인한다', async ({ adminPage, adminRequest, userPage, userRequest }) => {
        const code = `E2E${randomUUID().replaceAll('-', '').slice(0, 9).toUpperCase()}`;
        const title = `E2E policy ${code}`;
        const content = `Policy created through the browser ${code}`;
        await adminPage.goto('/admin/system/policies');
        await adminPage.getByRole('button', { name: '새 정책 등록', exact: true }).click();
        const dialog = adminPage.getByRole('dialog');
        await dialog.getByRole('textbox', { name: '정책 유형 코드 (필수)', exact: true }).fill(code);
        await dialog.getByRole('textbox', { name: '정책 제목 (필수)', exact: true }).fill(title);
        await dialog.locator('.ProseMirror').fill(content);
        const created = adminPage.waitForResponse(response => new URL(response.url()).pathname === `/api/v1/admin/system/policies/${code}`
            && response.request().method() === 'POST');
        await dialog.getByRole('button', { name: '정책 등록하기', exact: true }).click();
        expect((await created).status()).toBe(201);
        await expect(dialog).toBeHidden();
        const persisted = await adminRequest.get(`/api/v1/admin/system/policies/${code}`);
        expect(persisted.status()).toBe(200);
        const saved = (await persisted.json()).data;
        expect(saved).toMatchObject({ plcyTypeCd: code, plcyTtl: title });
        expect(saved.plcyCn).toContain(content);
        await adminPage.reload();
        await adminPage.getByRole('button', { name: `${title} 정책 수정`, exact: true }).click();
        await expect(dialog.getByRole('textbox', { name: '정책 제목 (필수)', exact: true })).toHaveValue(title);
        await expect(dialog.locator('.ProseMirror')).toContainText(content);
        await expect(dialog.getByRole('textbox', { name: '정책 유형 코드 (필수)', exact: true })).toHaveCount(0);
        await expect(dialog).toContainText(code);
        const updatedTitle = `${title} updated`;
        const updatedContent = `Policy updated through the browser ${code}`;
        await dialog.getByRole('textbox', { name: '정책 제목 (필수)', exact: true }).fill(updatedTitle);
        await dialog.locator('.ProseMirror').fill(updatedContent);
        const updated = adminPage.waitForResponse(response => new URL(response.url()).pathname === `/api/v1/admin/system/policies/${code}`
            && response.request().method() === 'PUT');
        await dialog.getByRole('button', { name: '변경 사항 반영하기', exact: true }).click();
        expect((await updated).status()).toBe(200);
        await expect(dialog).toBeHidden();
        const reread = await adminRequest.get(`/api/v1/admin/system/policies/${code}`);
        expect(reread.status()).toBe(200);
        const modified = (await reread.json()).data;
        expect(modified).toMatchObject({ plcyTypeCd: code, plcyTtl: updatedTitle });
        expect(modified.plcyCn).toContain(updatedContent);
        // [2026-11-25 V2_155] 화면 저장이 버전을 실어 보냈고 서버가 하나 올렸다(등록 0 → 수정 1).
        expect(modified.version).toBe(1);
        // [2026-11-10] 새로고침 — 화면 밖(API)에서 바뀐 제목은 목록의 새로고침 단추가 서버에 다시 물어야 보인다. 저장 뒤 목록 재조회가
        //   끝나(수정한 제목이 보인 뒤) 바꾸므로, 그 다음에 보이는 새 제목은 새로고침이 받아 온 값이다.
        await expect(adminPage.getByRole('button', { name: `${updatedTitle} 정책 수정`, exact: true })).toBeVisible();
        const refreshedTitle = `${title} refreshed`;
        // 다른 관리자의 저장 — 이 화면이 연 뒤의 버전을 싣는다. 열어 둔 화면의 옛 버전으로 저장하면 409 다.
        const stale = await adminRequest.put(`/api/v1/admin/system/policies/${code}`, {
            data: { plcyTtl: refreshedTitle, plcyCn: `<p>${updatedContent}</p>`, version: 0 },
        });
        expect(stale.status()).toBe(409);
        const changed = await adminRequest.put(`/api/v1/admin/system/policies/${code}`, {
            data: { plcyTtl: refreshedTitle, plcyCn: `<p>${updatedContent}</p>`, version: modified.version },
        });
        expect(changed.status()).toBe(200);
        const [refreshed] = await Promise.all([
            adminPage.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/admin/system/policies'
                && response.request().method() === 'GET'),
            adminPage.getByRole('button', { name: '새로고침', exact: true }).click(),
        ]);
        expect(refreshed.status()).toBe(200);
        await expect(adminPage.getByRole('button', { name: `${refreshedTitle} 정책 수정`, exact: true })).toBeVisible();
        await expect(adminPage.getByRole('button', { name: `${updatedTitle} 정책 수정`, exact: true })).toHaveCount(0);
        await adminPage.reload();
        await expect(adminPage.getByRole('button', { name: `${refreshedTitle} 정책 수정`, exact: true })).toBeVisible();
        const detail = adminPage.getByRole('button', { name: `${refreshedTitle} 정책 상세`, exact: true });
        await detail.press('Enter');
        await expect(dialog.getByText(updatedContent)).toBeVisible();
        await adminPage.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        await expect(detail).toBeFocused();

        const userReadable = await userRequest.get(`/api/v1/policies/${code.toLowerCase()}`);
        expect(userReadable.status()).toBe(200);
        const publicData = (await userReadable.json()).data;
        expect(publicData).toMatchObject({ plcyTypeCd: code, plcyTtl: refreshedTitle });
        expect(publicData).not.toHaveProperty('version');
        expect(publicData).not.toHaveProperty('lastMdfrId');

        await userPage.goto('/help');
        const policyLinks = userPage.getByRole('navigation', { name: '이용 정책' });
        await policyLinks.getByRole('link', { name: '개인정보 처리 방침' }).click();
        await expect(userPage).toHaveURL(/\/help\/policies\/PRIVACY$/);
        const userMain = userPage.locator('main#main-content').filter({ visible: true });
        await expect(userMain.getByRole('heading', { level: 1 })).toBeVisible();

        await userPage.goto(`/help/policies/${code.toLowerCase()}`);
        await expect(userMain.getByRole('heading', { name: refreshedTitle, exact: true })).toBeVisible();
        // 제목만 바꾼 직전 판도 같은 본문이라, 접힌 이전 방침 안에 숨은 사본이 하나 더 있다. 보이는 것은 지금 정책의 본문 하나다.
        await expect(userMain.getByText(updatedContent, { exact: true }).filter({ visible: true })).toHaveCount(1);
        // 이전 방침은 지금 판을 빼고 최근 판부터 보인다 — 등록·수정·제목 변경으로 판이 셋이니 이전 판은 둘이다.
        const previous = userMain.getByRole('region', { name: '이전 방침', exact: true });
        const previousSummaries = previous.locator('summary');
        await expect(previousSummaries).toHaveCount(2);
        await expect(previousSummaries.nth(0)).toHaveText(new RegExp(` · ${updatedTitle}$`));
        await expect(previousSummaries.nth(1)).toHaveText(new RegExp(` · ${title}$`));
        await expect(previous.getByText(content, { exact: true })).toBeHidden();
        await previousSummaries.nth(1).click();
        await expect(previous.getByText(content, { exact: true })).toBeVisible();
        expect((await userRequest.get(`/api/v1/policies/NOSUCH_${code.slice(0, 5)}`)).status()).toBe(404);
    });
});
