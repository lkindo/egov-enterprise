import { expect, test } from '../fixtures/browser-test';
import { anonymousCsrfRequestState } from '../fixtures/csrf';
import { waitForHydration } from '../fixtures/hydration';
import { createVisualAdmin } from '../fixtures/visual-admin';
import { screenDate } from '../helpers/screen-date';

const DOCUMENT_API = '/api/v1/documents';
const BOX_API = '/api/v1/document-boxes';
const ADMIN_API = '/api/v1/admin/operation/document-boxes';
const RESPONSE_WAIT = { timeout: 20_000 };
const text = (name: string, body: string) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(body) });

test.describe('문서함', () => {
  test.use({ storageState: 'playwright/.auth/admin.json', viewport: { width: 1440, height: 1000 } });

  test('관리자가 문서함을 열어 주면 문서와 새 버전을 올리고, 지운 문서를 되돌리거나 영구 삭제한다', async ({ page, adminRequest, actorPage, baseURL, playwright }) => {
    const stamp = Date.now();
    const boxName = `E2E28_영업자료_${stamp}`;
    const title = `E2E28_계약서_${stamp}`;
    const memberRequest = await playwright.request.newContext({ baseURL, ...anonymousCsrfRequestState(baseURL) });
    const cleanups: (() => Promise<unknown>)[] = [() => memberRequest.dispose()];
    let docBoxSn = 0;
    try {
      const join = async () => {
        const person = await createVisualAdmin(memberRequest, baseURL!, { group: 'ROLE_USER' });
        cleanups.push(person.dispose);
        return { ...person, page: (await actorPage({ storageState: person.storageState })).page };
      };
      const writer = await join();
      const reader = await join();
      // 도중에 멈춰도 올린 문서를 모두 지운 뒤 문서함을 지운다.
      cleanups.push(async () => {
        if (!docBoxSn || (await adminRequest.get(`${ADMIN_API}/${docBoxSn}`)).status() === 404) return;
        for (const trash of [false, true]) {
          const { data } = await (await memberRequest.get(DOCUMENT_API, { headers: writer.authorization, params: { docBoxSn, trash, size: 100 } })).json();
          for (const document of data.list as { kpngDocSn: number; version: number }[]) {
            if (!trash) await memberRequest.delete(`${DOCUMENT_API}/${document.kpngDocSn}`, { headers: writer.authorization, params: { version: document.version } });
            const purged = await memberRequest.delete(`${DOCUMENT_API}/${document.kpngDocSn}/permanent`, { headers: writer.authorization, params: { version: trash ? document.version : document.version + 1 } });
            expect(purged.ok(), '이 시험이 올린 문서를 지운다').toBeTruthy();
          }
        }
        const { data } = await (await adminRequest.get(`${ADMIN_API}/${docBoxSn}`)).json();
        expect((await adminRequest.delete(`${ADMIN_API}/${docBoxSn}`, { params: { version: data.version } })).ok(), '이 시험이 만든 문서함을 지운다').toBeTruthy();
      });
      const saved = (target: typeof page, method: string, path: string) => target.waitForResponse((response) =>
        new URL(response.url()).pathname === path && response.request().method() === method, RESPONSE_WAIT);
      const press = async (target: typeof page, name: string, method: string, path: string, status = 200) => {
        const [response] = await Promise.all([saved(target, method, path), target.getByRole('dialog').last().getByRole('button', { name, exact: true }).click()]);
        expect(response.status(), `${name} 저장이 성공해야 한다`).toBe(status);
        await expect(target.getByRole('dialog')).toHaveCount(0);
        return response;
      };

      // 관리자 — 한 사람에게는 올리기까지, 다른 사람에게는 읽기만 연다.
      await page.goto('/admin/operation/document-boxes');
      const register = page.getByRole('button', { name: '문서함 등록', exact: true });
      await waitForHydration(register);
      await register.click();
      const form = page.getByRole('dialog', { name: '문서함 등록', exact: true });
      await form.getByLabel(/^문서함 이름/).fill(boxName);
      const invite = async (esntlId: string) => {
        await form.getByRole('button', { name: '사람 추가', exact: true }).click();
        const picker = page.getByRole('dialog', { name: '볼 사람 검색', exact: true });
        await picker.getByRole('textbox', { name: '사용자 검색어 입력' }).fill('최고관리자');
        await picker.getByRole('button', { name: '검색', exact: true }).click();
        await picker.getByRole('button').filter({ has: page.getByText(`고유 ID: ${esntlId}`, { exact: true }) }).click();
      };
      const targets = form.getByRole('list', { name: '볼 대상 목록', exact: true }).getByRole('listitem');
      await invite(writer.esntlId);
      await targets.first().getByRole('combobox').selectOption('WRITE');
      await invite(reader.esntlId);
      await expect(targets).toHaveCount(2);
      const created = await press(page, '등록', 'POST', ADMIN_API, 201);
      docBoxSn = (await created.json()).data as number;
      await expect(page.getByRole('row').filter({ hasText: boxName })).toContainText('2곳');

      // 올리는 사람 — 폴더를 만들고 그 안에 문서를 올린다.
      await writer.page.goto('/documents');
      const boxLink = writer.page.getByRole('link', { name: boxName, exact: true });
      await waitForHydration(boxLink);
      await boxLink.click();
      await writer.page.getByRole('button', { name: '폴더 만들기', exact: true }).click();
      await writer.page.getByRole('dialog', { name: '폴더 만들기', exact: true }).getByLabel(/^폴더 이름/).fill('계약');
      await press(writer.page, '만들기', 'POST', `${BOX_API}/${docBoxSn}/folders`, 201);
      await writer.page.getByRole('list', { name: '맨 위 폴더의 폴더', exact: true }).getByRole('button', { name: /^계약/ }).click();
      await expect(writer.page.getByRole('navigation', { name: '폴더 위치', exact: true }).getByText('계약', { exact: true })).toHaveAttribute('aria-current', 'location');
      await writer.page.getByRole('button', { name: '문서 올리기', exact: true }).click();
      const uploading = writer.page.getByRole('dialog', { name: '문서 올리기', exact: true });
      await uploading.getByLabel('파일 첨부 선택').setInputFiles(text(`${title}.txt`, '첫 계약서'));
      await expect(uploading.getByLabel(/^제목/)).toHaveValue(title);
      const uploaded = await press(writer.page, '올리기', 'POST', `${DOCUMENT_API}/with-file`, 201);
      const kpngDocSn = (await uploaded.json()).data as number;
      const documentPath = `${DOCUMENT_API}/${kpngDocSn}`;

      // 새 버전 — 지난 버전도 받을 수 있다.
      await writer.page.getByRole('link', { name: title, exact: true }).click();
      await expect(writer.page).toHaveURL(new RegExp(`/documents/${kpngDocSn}$`), { timeout: 30_000 });
      await writer.page.getByRole('button', { name: '새 버전 올리기', exact: true }).click();
      const versioning = writer.page.getByRole('dialog', { name: '새 버전 올리기', exact: true });
      await versioning.getByLabel('파일 첨부 선택').setInputFiles(text(`${title}_2.txt`, '고친 계약서'));
      await versioning.getByLabel(/^바뀐 점/).fill('금액 고침');
      await press(writer.page, '올리기', 'POST', `${documentPath}/versions/with-file`, 201);
      await expect(writer.page.getByRole('heading', { name: '버전 (2개)', exact: true })).toBeVisible();
      await expect(writer.page.getByText('금액 고침', { exact: true })).toBeVisible();

      // 읽는 사람 — 제목으로 찾아 받기만 한다. 대상이 아닌 관리자에게는 없는 문서다.
      await reader.page.goto('/documents');
      const finder = reader.page.getByRole('textbox', { name: /문서 찾기/ });
      await waitForHydration(finder);
      await finder.fill(title);
      await finder.press('Enter');
      await reader.page.getByRole('link', { name: title, exact: true }).click();
      await expect(reader.page.getByRole('heading', { name: '버전 (2개)', exact: true })).toBeVisible({ timeout: 30_000 });
      for (const name of ['새 버전 올리기', '고치기', '지우기']) await expect(reader.page.getByRole('button', { name, exact: true }), `${name} 는 읽는 사람에게 없다`).toHaveCount(0);
      const [download] = await Promise.all([reader.page.waitForEvent('download'), reader.page.getByRole('button', { name: '버전 1 내려받기', exact: true }).click()]);
      expect(download.suggestedFilename()).toBe(`${title}.txt`);
      expect((await adminRequest.get(documentPath)).status(), '대상이 아닌 사람은 관리자여도 볼 수 없다').toBe(404);

      // 지우기 — 휴지통에서 되돌리면 있던 폴더로 온다.
      const discard = async () => {
        await writer.page.getByRole('button', { name: '지우기', exact: true }).click();
        await press(writer.page, '휴지통으로', 'DELETE', documentPath);
        await expect(writer.page.getByText(new RegExp(`^휴지통에 있는 문서입니다\\. ${screenDate(30)}`))).toBeVisible();
      };
      await discard();
      expect((await memberRequest.get(documentPath, { headers: reader.authorization })).status(), '휴지통의 문서는 읽는 사람에게 없다').toBe(404);
      const [restored] = await Promise.all([saved(writer.page, 'PATCH', `${documentPath}/restore`), writer.page.getByRole('button', { name: `${title} 되돌리기`, exact: true }).click()]);
      expect(restored.status(), '되돌리는 저장이 성공해야 한다').toBe(200);
      await expect(writer.page.getByText('맨 위 폴더 › 계약', { exact: true })).toBeVisible();
      await discard();

      // 영구 삭제 — 휴지통 목록에서 지우면 문서함이 빈다.
      await writer.page.goto(`/documents/boxes/${docBoxSn}`);
      const trash = writer.page.getByRole('button', { name: '휴지통', exact: true });
      await waitForHydration(trash);
      await trash.click();
      await writer.page.getByRole('button', { name: `${title} 영구 삭제`, exact: true }).click();
      await press(writer.page, '영구 삭제', 'DELETE', `${documentPath}/permanent`);
      await expect(writer.page.getByText('휴지통이 비어 있습니다.')).toBeVisible();

      // 관리자 — 빈 문서함은 폴더와 함께 지운다.
      await page.getByRole('button', { name: `${boxName} 수정`, exact: true }).click();
      await page.getByRole('dialog', { name: '문서함 수정', exact: true }).getByRole('button', { name: '문서함 삭제', exact: true }).click();
      await press(page, '삭제', 'DELETE', `${ADMIN_API}/${docBoxSn}`);
      await expect(page.getByRole('row').filter({ hasText: boxName })).toHaveCount(0);
    }
    finally {
      const failures: unknown[] = [];
      for (const cleanup of cleanups.reverse()) await cleanup().catch((error: unknown) => failures.push(error));
      expect(failures, '이 시험이 만든 자료를 모두 지운다').toEqual([]);
    }
  });
});
