import { expect, test } from '../fixtures/browser-test';
import { anonymousCsrfRequestState } from '../fixtures/csrf';
import { waitForHydration } from '../fixtures/hydration';
import { createVisualAdmin } from '../fixtures/visual-admin';
import { screenYmd } from '../helpers/screen-date';
import { deleteOwnedVersionedFixture } from '../helpers/versioned-cleanup';

const REPORT_API = '/api/v1/work-reports';
const MEMO_API = '/api/v1/memo-reports';
const RESPONSE_WAIT = { timeout: 20_000 };

test.describe('보고함', () => {
  test.use({ storageState: 'playwright/.auth/admin.json', viewport: { width: 1440, height: 1000 } });

  test('업무 보고를 보내면 받은 사람이 알림에서 열어 의견을 남기고, 작성자는 의견을 보되 더는 고치지 못한다', async ({ page, adminRequest, actorPage, baseURL, playwright }) => {
    const title = `E2E25_보고함_${Date.now()}`;
    const memberRequest = await playwright.request.newContext({ baseURL, ...anonymousCsrfRequestState(baseURL) });
    const member = await createVisualAdmin(memberRequest, baseURL!, { group: 'ROLE_USER' });
    const { page: memberPage } = await actorPage({ storageState: member.storageState });
    let reportSn = 0;
    let memoSn = 0;
    try {
      // 작성자 — 받는 사람을 정해 업무 보고를 등록한다.
      await page.goto('/smart-toolkit/work-report');
      const register = page.getByRole('button', { name: '보고 등록', exact: true });
      await waitForHydration(register);
      await register.click();
      const form = page.getByRole('dialog', { name: '업무 보고 등록', exact: true });
      await form.getByLabel(/^보고 제목/).fill(title);
      await form.getByLabel(/^보고 내용/).fill('이번 주에 한 일입니다.');
      await form.getByRole('button', { name: '받는 사람 추가', exact: true }).click();
      const picker = page.getByRole('dialog', { name: '받는 사람 검색', exact: true });
      await picker.getByRole('textbox', { name: '사용자 검색어 입력' }).fill('최고관리자');
      await picker.getByRole('button', { name: '검색', exact: true }).click();
      await picker.getByRole('button').filter({ has: page.getByText(`고유 ID: ${member.esntlId}`, { exact: true }) }).click();
      await expect(form.getByRole('group', { name: '받는 사람 (1명)', exact: true })).toBeVisible();
      const [registered] = await Promise.all([
        page.waitForResponse((response) => new URL(response.url()).pathname === REPORT_API && response.request().method() === 'POST', RESPONSE_WAIT),
        form.getByRole('button', { name: '보고 등록', exact: true }).click(),
      ]);
      expect(registered.status(), '받는 사람이 있는 보고 등록이 성공해야 한다').toBe(201);
      reportSn = (await registered.json()).data as number;

      // 메모 보고도 같은 보고함에 온다.
      const memo = await adminRequest.post(MEMO_API, { data: { rptTtl: `${title}_메모`, memoRptYmd: screenYmd(), rptrId: member.esntlId, rptCn: '메모 내용' } });
      expect(memo.status(), await memo.text()).toBe(201);
      memoSn = (await memo.json()).data as number;

      // 받은 사람 — 도착 알림이 보고함을 열고, 안 읽은 두 보고가 함께 보인다.
      await memberPage.goto('/admin/notifications');
      const notice = memberPage.getByRole('button', { name: '업무 보고가 도착했습니다 열기' });
      await waitForHydration(notice);
      await notice.click();
      await expect(memberPage).toHaveURL(/\/reports$/, { timeout: 30_000 });
      const row = (target: typeof page, name: string) => target.getByRole('row').filter({ has: target.getByRole('cell', { name, exact: true }) });
      await expect(row(memberPage, title)).toContainText('안 읽음');
      await expect(row(memberPage, `${title}_메모`)).toContainText('메모 보고');
      // 안 읽은 것만 두고 제목으로 찾는다. 두 보고의 제목이 같은 글로 시작한다.
      await memberPage.getByRole('checkbox', { name: '안 읽은 것만', exact: true }).click();
      await memberPage.getByRole('textbox', { name: '제목', exact: true }).fill(`${title}_메`);
      const [found] = await Promise.all([
        memberPage.waitForResponse((response) => { const url = new URL(response.url()); return url.pathname === '/api/v1/report-box' && url.searchParams.get('unread') === 'true' && url.searchParams.get('searchKeyword') === `${title}_메`; }, RESPONSE_WAIT),
        memberPage.getByRole('button', { name: '조회', exact: true }).click(),
      ]);
      expect(found.status(), '받은 보고를 조건으로 찾는다').toBe(200);
      await expect(row(memberPage, `${title}_메모`)).toBeVisible();
      await expect(row(memberPage, title)).toHaveCount(0);
      await memberPage.getByRole('button', { name: '초기화', exact: true }).click();
      // 초기화는 안 읽은 것만 필터까지 함께 해제한다.
      await expect(memberPage.getByRole('checkbox', { name: '안 읽은 것만', exact: true })).not.toBeChecked();
      await row(memberPage, title).getByRole('button', { name: `업무 보고 ${title} 열기`, exact: true }).click();
      const opened = memberPage.getByRole('dialog', { name: title, exact: true });
      await expect(opened.getByText('이번 주에 한 일입니다.', { exact: true })).toBeVisible();
      await opened.getByLabel(/^의견/).fill('잘 보았습니다.');
      const [answered] = await Promise.all([
        memberPage.waitForResponse((response) => new URL(response.url()).pathname === `/api/v1/report-box/WORK/${reportSn}/opinion`, RESPONSE_WAIT),
        opened.getByRole('button', { name: '의견 남기기', exact: true }).click(),
      ]);
      expect(answered.status(), '받은 사람의 의견이 저장돼야 한다').toBe(200);
      await expect(row(memberPage, title)).toContainText('의견 남김');
      expect((await memberRequest.get(`${REPORT_API}/${reportSn}`, { headers: member.authorization })).status(), '업무 보고 화면의 주소로는 남의 보고를 열지 못한다').toBe(403);

      // 작성자 — 보낸 보고에서 의견을 보고, 업무 보고 화면에는 고치는 단추가 없다.
      await page.goto('/reports/sent');
      await expect(row(page, title)).toContainText('의견 있음', { timeout: 30_000 });
      const open = row(page, title).getByRole('button', { name: `업무 보고 ${title} 열기`, exact: true });
      await waitForHydration(open);
      await open.click();
      const sent = page.getByRole('dialog', { name: title, exact: true });
      await expect(sent.getByRole('region', { name: '받는 사람', exact: true })).toContainText('잘 보았습니다.');
      await expect(sent.getByRole('button', { name: '의견 남기기', exact: true })).toHaveCount(0);
      const stored = (await (await adminRequest.get(`${REPORT_API}/${reportSn}`)).json()).data as { version: number; answered: boolean; editable: boolean };
      expect(stored).toMatchObject({ answered: true, editable: false });
      const refused = await adminRequest.put(`${REPORT_API}/${reportSn}`, { data: { rptTtl: `${title}_고침`, version: stored.version, receiverIds: [member.esntlId] } });
      expect(refused.status(), '의견이 달린 보고는 고칠 수 없다').toBe(409);
    }
    finally {
      try {
        for (const target of [page, memberPage]) await target.goto('about:blank');
        // 의견이 달린 보고는 전체 삭제 권한이 있는 관리자만 지운다.
        if (reportSn) expect((await deleteOwnedVersionedFixture(adminRequest, `${REPORT_API}/${reportSn}`)).status(), '이 시험이 만든 업무 보고를 지운다').toBe(200);
        if (memoSn) expect((await deleteOwnedVersionedFixture(adminRequest, `${MEMO_API}/${memoSn}`)).status(), '이 시험이 만든 메모 보고를 지운다').toBe(200);
      }
      finally {
        try { await member.dispose(); }
        finally { await memberRequest.dispose(); }
      }
    }
  });
});
