import { randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test } from '../fixtures/browser-test';
import { anonymousCsrfRequestState } from '../fixtures/csrf';
import { waitForHydration } from '../fixtures/hydration';
import { createVisualAdmin } from '../fixtures/visual-admin';
import { auth, readData, writeData } from '../helpers/list-journey';
import { createOperator } from '../helpers/screen-operator';

const RESPONSE_WAIT = { timeout: 20_000 };

test.describe('정기 점검', () => {
  test.use({ storageState: 'playwright/.auth/admin.json', viewport: { width: 1440, height: 1000 } });

  test('권한 점검을 시작해 한 사람은 유지하고 한 사람은 회수한 뒤 완료하고 증적을 받는다', async ({ adminRequest, actorPage, baseURL, playwright }) => {
    const code = `E2E_RV_${randomInt(100_000_000, 1_000_000_000)}`;
    const name = `E2E 점검 ${code}`;
    const memberRequest = await playwright.request.newContext({ baseURL, ...anonymousCsrfRequestState(baseURL) });
    const cleanups: (() => Promise<unknown>)[] = [() => memberRequest.dispose()];
    try {
      await writeData(adminRequest, `${auth}/groups`, { code, name: `점검 대상 ${code}`, description: '일회용 점검' });
      cleanups.push(async () => {
        const removed = await adminRequest.delete(`${auth}/groups/${code}`, { params: { version: (await readData(adminRequest, `${auth}/groups/${code}`)).version } });
        expect(removed.ok(), '점검 대상 그룹 정리').toBeTruthy();
      });
      const join = async () => {
        const person = await createVisualAdmin(memberRequest, baseURL!, { group: 'ROLE_USER' });
        cleanups.push(person.dispose);
        const groups = `${auth}/users/${person.esntlId}/groups`;
        await writeData(adminRequest, groups, {
          assignments: ['ROLE_USER', code].map((group) => ({ code: group, endYmd: null })), reason: 'E2E 권한 준비', version: (await readData(adminRequest, groups)).version, complete: true,
        }, 'PUT');
        return { ...person, assigned: async () => (await readData(adminRequest, groups)).groups as string[] };
      };
      const [kept, revoked] = [await join(), await join()];
      const operator = await createOperator(adminRequest, baseURL!, '/admin/security/reviews');
      cleanups.push(operator.dispose);
      const { page } = await actorPage({ storageState: operator.storageState });
      const saved = (method: string, path: RegExp) => page.waitForResponse((response) =>
        path.test(new URL(response.url()).pathname) && response.request().method() === method, RESPONSE_WAIT);

      // 민감한 그룹이 먼저 골라져 있다. 이 시험이 만든 그룹만 남긴다.
      await page.goto('/admin/security/reviews');
      const start = page.getByRole('button', { name: '권한 점검 시작', exact: true });
      await waitForHydration(start);
      await expect(page.getByRole('button', { name: '개인정보 조회 점검 시작' }), '개인정보 조회 기록을 볼 수 없으면 그 점검도 없다').toHaveCount(0);
      await start.click();
      const starting = page.getByRole('dialog', { name: '권한 점검 시작', exact: true });
      const chosen = starting.getByRole('checkbox', { checked: true });
      await expect(chosen.first(), '민감한 그룹을 먼저 골라 둔다').toBeVisible();
      for (let left = await chosen.count(); left > 0; left -= 1) {
        await chosen.first().click();
        await expect(chosen).toHaveCount(left - 1);
      }
      await starting.getByRole('checkbox', { name: new RegExp(code) }).click();
      await starting.getByLabel(/^점검 이름/).fill(name);
      const [started] = await Promise.all([saved('POST', /\/access-reviews\/authorization$/), starting.getByRole('button', { name: '점검 시작', exact: true }).click()]);
      expect(started.status(), '점검 시작이 성공해야 한다').toBe(201);
      const id = (await started.json()).data.summary.id as number;
      await expect(page).toHaveURL(new RegExp(`/admin/security/reviews/${id}$`), { timeout: 30_000 });
      await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
      const complete = page.getByRole('button', { name: '점검 완료', exact: true });
      await expect(complete, '판정하지 않은 줄이 있으면 완료할 수 없다').toBeDisabled();

      const rowOf = (loginId: string) => page.getByRole('row').filter({ hasText: loginId });
      const decided = new RegExp(`/access-reviews/${id}/targets$`);
      await rowOf(kept.userId).getByRole('checkbox').click();
      const [keeping] = await Promise.all([saved('PATCH', decided), page.getByRole('button', { name: /^유지/ }).click()]);
      expect(keeping.status(), '유지 판정이 성공해야 한다').toBe(200);
      await expect(rowOf(kept.userId), '판정한 줄은 남은 줄에서 빠진다').toHaveCount(0);

      await rowOf(revoked.userId).getByRole('checkbox').click();
      await page.getByRole('button', { name: /^회수/ }).click();
      const revoking = page.getByRole('dialog', { name: '권한 회수', exact: true });
      await revoking.getByLabel(/^회수하는 사유/).fill('부서를 옮겨 더 쓰지 않음');
      const [taken] = await Promise.all([saved('PATCH', decided), revoking.getByRole('button', { name: '지금 회수', exact: true }).click()]);
      expect(taken.status(), '회수가 성공해야 한다').toBe(200);
      expect(await revoked.assigned(), '회수한 배정은 실제로 없어진다').toEqual(['ROLE_USER']);
      expect((await kept.assigned()).toSorted(), '유지한 배정은 그대로다').toEqual([code, 'ROLE_USER'].toSorted());

      await expect(complete).toBeEnabled();
      await complete.click();
      const completing = page.getByRole('dialog', { name: '점검 완료', exact: true });
      await completing.getByLabel(/^종합 의견/).fill('한 사람의 권한을 거두었다.');
      const [done] = await Promise.all([saved('PATCH', new RegExp(`/access-reviews/${id}/complete$`)), completing.getByRole('button', { name: '점검 완료', exact: true }).click()]);
      expect(done.status(), '완료가 성공해야 한다').toBe(200);
      await expect(page.getByText('한 사람의 권한을 거두었다.', { exact: true })).toBeVisible();
      await expect(complete).toHaveCount(0);
      expect((await adminRequest.get(`/api/v1/admin/access-reviews/${id}`)).status(), '기본 관리자에게는 점검 권한이 없다').toBe(403);

      await page.getByRole('button', { name: '증적 받기', exact: true }).click();
      const exporting = page.getByRole('dialog', { name: '점검 증적 받기', exact: true });
      await exporting.getByLabel('내보내기 사유').fill('E2E 증적 확인');
      const [download] = await Promise.all([page.waitForEvent('download'), exporting.getByRole('button', { name: '내보내기', exact: true }).click()]);
      expect(download.suggestedFilename()).toBe(`access-review-${id}.xlsx`);
      expect((await readFile(await download.path())).subarray(0, 2).toString('latin1'), '받은 파일은 xlsx 다').toBe('PK');
    } finally {
      for (const cleanup of cleanups.reverse()) await cleanup();
    }
  });
});
