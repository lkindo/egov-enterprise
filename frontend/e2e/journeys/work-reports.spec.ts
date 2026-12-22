import {
  visibleText,
  labelled,
  dialog,
  textbox,
  tab,
  click,
  row,
  search,
  nextPage,
  readData,
  writeData,
  waitForAction,
  readAction,
  createUser,
  openScreen,
  uniqueSuffix,
  readPage,
  prefix,
} from '../helpers/list-journey';
import { assertIsolatedTarget } from '../../../scripts/e2e-isolation.mjs';
import type { APIRequestContext } from '@playwright/test';

import { expect,test } from '../fixtures/browser-test';
import { trackApiRequests } from '../fixtures/hydration';
import { screenYmd } from '../helpers/screen-date';
import { workReportData } from '../helpers/work-report-data';
import { DeptJobPage } from '../pages/DeptJobPage';
import { getAdminBearerToken } from '../utils/admin-token';
const REPORT_API = '/api/v1/work-reports';
/** 이 스펙이 만든 자원만 지우기 위한 접두사. 다른 tier·cleanup 정책과 겹치지 않는 고유값을 쓴다. */
const PREFIX = 'E2E25_';
/** 업무 보고 목록의 페이지 크기(WorkReportClient 의 size 기본값). 페이저를 띄우려면 이보다 많아야 한다. */
const UI_PAGE_UNIT = 10;
test.describe('부서 업무 ↔ 업무 보고 사슬', () => {
    // UI 검증은 저장된 관리자 세션을 재사용한다. 이 선언이 없으면 미인증 상태로 로그인 화면이 뜬다.
    test.use({ storageState: 'playwright/.auth/admin.json' });
    let auth: Record<string, string>;
    test.beforeAll(() => {
        auth = { Authorization: `Bearer ${getAdminBearerToken()}` };
    });
    // ─────────────────────────────────────────────────────────────────────────
    // 업무 보고 (WorkReport)
    // ─────────────────────────────────────────────────────────────────────────
    test.describe('업무 보고', () => {
        test('목록에 페이저가 있고 다음 페이지로 이동한다', async ({ page, request }) => {
            const { seedReports, purgeByTag, tagFor } = workReportData(auth);
            // 종전에는 work-hub 가 pagination prop 을 전달하지 않아 첫 페이지 밖의 데이터에
            // 도달할 방법이 아예 없었다. 페이저가 '렌더되는' 조건(totalPages > 1)을 실제로
            // 성립시키려면 목록 페이지 크기보다 많아야 하므로 11건을 만든다.
            // (if-visible 같은 조건부 검증은 기능이 사라져도 조용히 통과하므로 쓰지 않는다.)
            const REPORT_COUNT = UI_PAGE_UNIT + 1;
            const tag = tagFor('Pager');
            await seedReports(request, tag, REPORT_COUNT);
            const deptJobPage = new DeptJobPage(page);
            try {
                await deptJobPage.gotoReportList();
                await deptJobPage.search(tag);
                // 11건이므로 1페이지 10행 / 2페이지 1행이다.
                // ⚠ "몇 번 보고가 1페이지에 있는가"로 단언하지 않는다 — 서버 정렬 순서에 의존해
                //    정렬만 바뀌어도 깨지는 취약한 단언이 된다. 행 '수'는 순서와 무관하다.
                await expect(deptJobPage.rows, '1페이지에는 페이지 크기만큼 행이 있어야 한다')
                    .toHaveCount(UI_PAGE_UNIT, { timeout: 30000 });
                await expect(deptJobPage.nextPageButton, '페이저가 렌더되어야 한다 (pagination prop 미전달 회귀)').toBeVisible({ timeout: 20000 });
                await deptJobPage.nextPageButton.click();
                await expect(deptJobPage.rows, '2페이지에는 나머지 1행이 있어야 한다')
                    .toHaveCount(REPORT_COUNT - UI_PAGE_UNIT, { timeout: 20000 });
                await expect(deptJobPage.prevPageButton, '2페이지에서는 이전 버튼이 활성이어야 한다').toBeEnabled();
            }
            finally {
                await purgeByTag(request, tag);
            }
        });
        test('행의 수정·삭제가 살아 있다 (종전엔 死버튼)', async ({ page, request }) => {
            // 검색으로 이 한 건만 남기므로 다른 테스트의 건수와 섞이지 않는다.
            const title = `${PREFIX}RowOps_${Date.now()}`;
            const createRes = await request.post(REPORT_API, {
                headers: auth,
                data: { rptTtl: title, rptCn: '행 조작 검증', rptYmd: '20260720', rptSeCd: '1' },
            });
            expect(createRes.ok()).toBeTruthy();
            const listRes = await request.get(`${REPORT_API}?searchKeyword=${encodeURIComponent(title)}&page=1&size=10`, { headers: auth });
            const rptpSn = ((await listRes.json()).data.list as Array<{ rptpSn?: number }>)[0]?.rptpSn;
            expect(rptpSn, '등록한 보고를 검색으로 되찾을 수 있어야 한다').toBeTruthy();
            let deleted = false;
            const deptJobPage = new DeptJobPage(page);
            try {
                await deptJobPage.gotoReportList();
                await deptJobPage.search(title);
                await expect(deptJobPage.row(title)).toBeVisible({ timeout: 30000 });
                // 수정 — 모달이 기존 값을 싣고 열려야 한다.
                await deptJobPage.rowEditButton(title).click();
                await expect(deptJobPage.reportTitleInput, '수정 폼에 기존 제목이 실려야 한다').toHaveValue(title, { timeout: 20000 });
                const editedTitle = `${title}_edited`;
                await deptJobPage.reportTitleInput.fill(editedTitle);
                await page.getByRole('button', { name: '수정 저장' }).click();
                // 저장은 비동기(모달 닫힘 → invalidate)라 서버 상태를 폴링으로 확인한다.
                await expect
                    .poll(async () => {
                    const r = await request.get(`${REPORT_API}/${rptpSn}`, { headers: auth });
                    return (await r.json()).data?.rptTtl;
                }, { timeout: 20000, message: 'UI 수정이 서버에 반영되어야 한다' })
                    .toBe(editedTitle);
                // 서버는 내용·구분을 요청 값 그대로 덮어쓰므로(일자만 비어 오면 보존한다), 제목만 고쳐도 폼이 나머지 칸을 그대로 실어 보내야 한다.
                const stored = await request.get(`${REPORT_API}/${rptpSn}`, { headers: auth });
                expect((await stored.json()).data, '고치지 않은 내용·구분·일자는 그대로여야 한다').toMatchObject({
                    rptCn: '행 조작 검증',
                    rptSeCd: '1',
                    rptYmd: '20260720',
                });
                // 삭제 — useConfirm 확인 후 서버에서도 사라져야 한다.
                await deptJobPage.search(editedTitle);
                await expect(deptJobPage.row(editedTitle)).toBeVisible({ timeout: 20000 });
                await deptJobPage.rowDeleteButton(editedTitle).click();
                await deptJobPage.confirmDialogButton('삭제').click();
                // WorkReportService.getReport 는 없는 id 에 대해 RESOURCE_NOT_FOUND(404)를 던진다 — 403·500 은 성공으로 치지 않는다.
                await expect
                    .poll(async () => {
                    const r = await request.get(`${REPORT_API}/${rptpSn}`, { headers: auth });
                    return r.status();
                }, { timeout: 20000, message: 'UI 삭제가 실제 삭제로 이어져야 한다' })
                    .toBe(404);
                deleted = true;
            }
            finally {
                if (!deleted) {
                    const route = `${REPORT_API}/${rptpSn}`;
                    const detail = await request.get(route, { headers: auth });
                    if (detail.status() !== 404) {
                        expect(detail.status()).toBe(200);
                        const version = (await detail.json()).data.version as number;
                        expect((await request.delete(route, { headers: auth, params: { version } })).status()).toBe(200);
                    }
                }
            }
        });
        test('보고 등록 모달로 새 업무 보고를 작성해 서버에 저장한다', async ({ page, request }) => {
            const { purgeByTag, tagFor } = workReportData(auth);
            const tag = tagFor('CreateModal');
            const title = `${tag}_01`;
            const content = `UI 등록 모달 검증 본문 ${title}`;
            const deptJobPage = new DeptJobPage(page);
            const tracker = trackApiRequests(page);
            // 등록 창의 기본 일자는 화면을 그린 날의 오늘이다 — 자정을 걸친 실행을 위해 화면을 열기 전 날짜도 받는다.
            const dayBeforeOpen = screenYmd();
            try {
                await deptJobPage.gotoReportList();
                await page.getByRole('button', { name: '보고 등록', exact: true }).click();
                const createDialog = page.getByRole('dialog', { name: '업무 보고 등록', exact: true });
                await expect(createDialog).toBeVisible();
                await createDialog.getByRole('textbox', { name: /보고 제목/ }).fill(title);
                await createDialog.getByRole('textbox', { name: /보고 내용/ }).fill(content);
                const [savedRes] = await Promise.all([
                    page.waitForResponse(res => new URL(res.url()).pathname === REPORT_API
                        && res.request().method() === 'POST'),
                    createDialog.getByRole('button', { name: '보고 등록', exact: true }).click(),
                ]);
                expect(savedRes.ok()).toBe(true);
                const requested = savedRes.request().postDataJSON() as { rptYmd?: string; rptSeCd?: string };
                expect([dayBeforeOpen, screenYmd()], '등록 창은 화면의 오늘을 보고 일자로 보내야 한다').toContain(requested.rptYmd);
                await expect(createDialog).toBeHidden();

                await deptJobPage.search(title);
                await expect(deptJobPage.row(title)).toBeVisible({ timeout: 20000 });

                const listRes = await request.get(`${REPORT_API}?searchKeyword=${encodeURIComponent(title)}&page=1&size=10`, { headers: auth });
                expect(listRes.ok()).toBe(true);
                const row = ((await listRes.json()).data.list as Array<{ rptpSn?: number; rptTtl?: string; rptCn?: string; rptYmd?: string; rptSeCd?: string | null }>)[0];
                expect(row?.rptTtl).toBe(title);
                expect(row?.rptCn).toBe(content);
                expect(row?.rptpSn).toBeTruthy();
                // 일자·구분은 등록 창이 보낸 값 그대로 저장되어야 한다(구분은 이 창이 묻지 않아 보내지 않으면 비어 있다).
                expect(row?.rptYmd, '보고 일자가 요청 값 그대로 저장되어야 한다').toBe(requested.rptYmd);
                expect(row?.rptSeCd ?? null, '보고 구분이 요청 값 그대로 저장되어야 한다').toBe(requested.rptSeCd ?? null);
                await tracker.settled(page.locator('body'));
            } finally {
                try {
                    await page.goto('about:blank');
                } finally {
                    await purgeByTag(request, tag);
                }
            }
        });
    });
});

test.describe('외부 인사와 보고 수신자', () => {
  test.beforeEach(async () => {
    await assertIsolatedTarget();
  });
  const dateK = () => new Date(Date.now() + 32400000).toISOString().slice(0, 10).replaceAll('-', '');
  const hr = prefix + '/admin/operation/external-hr',
    memos = prefix + '/memo-reports';
  const event = (adminApi: APIRequestContext) =>
    writeData(adminApi, prefix + '/admin/operation/events', {
      evntNm: '인사행사' + uniqueSuffix(),
      evntCn: '합성행사',
      bizYr: dateK().slice(0, 4),
      evntBgngYmd: dateK(),
      evntEndYmd: dateK(),
      evntUseCnt: 1,
    });

  test('행사 외부 인사를 검색하고 다음 쪽의 이름과 등록 정보를 대조한다', async ({ adminPage: page, adminRequest: adminApi }) => {
    const id = await event(adminApi),
      tag = 'hr' + uniqueSuffix();
    for (let i = 0; i < 11; i++) await writeData(adminApi, hr, { evntSn: id, otsdHrId: tag + i, otsdHrNm: tag + i });
    await openScreen(page, '/admin/operation/external-hr');
    const input = page.getByPlaceholder('인사 성명으로 검색');
    await search(input, tag);
    await expect(page.locator('tbody tr')).toHaveCount(10);
    const res = await readPage(page, hr, () => nextPage(page));
    expect(res.total).toBe(11);
    await expect(page.locator('tbody tr')).toHaveCount(1);
    const after = await readAction(page, hr, () => click(page, '외부 인사 목록 새로고침'));
    expect(after.list[0].otsdHrId).toBe(res.list[0].otsdHrId);
    await expect(page.locator('tbody')).toContainText(after.list[0].otsdHrNm);
  });

  test('외부 인사 등록과 수정 뒤 해당 행사에서 삭제한다', async ({ adminPage: page, adminRequest: adminApi }) => {
    const id = await event(adminApi),
      tag = 'hr' + uniqueSuffix(),
      name = '검토' + uniqueSuffix(),
      api = hr + '/' + id + '/' + tag;
    await openScreen(page, '/admin/operation/external-hr');
    await click(page, '인사 등록');
    const d = dialog(page);
    await d.locator('select').first().selectOption(String(id));
    for (const [field, value] of Object.entries({
      otsdHrId: tag,
      otsdHrNm: name,
      ogdpInstNm: '시험기관',
      areaNo: '000',
      mdTelno: '0000',
      endTelno: '0000',
      emlAddr: tag + '@example.invalid',
      brdtYmd: '19900101',
    }))
      await d.locator('[name="' + field + '"]').fill(value);
    await waitForAction(page, hr, () => click(d, '최종 등록'), 'POST');
    expect((await readData(adminApi, api)).otsdHrNm).toBe(name);
    await expect(d).toHaveCount(0);
    await search(page.getByPlaceholder('인사 성명으로 검색'), name);
    await click(row(page, name), /수정$/);
    await d.locator('[name="otsdHrNm"]').fill(name + '수정');
    await waitForAction(page, api, () => click(d, '수정 저장'), 'PUT');
    expect((await readData(adminApi, api)).otsdHrNm).toBe(name + '수정');
    await expect(d).toHaveCount(0);
    await search(page.getByPlaceholder('인사 성명으로 검색'), name + '수정');
    await click(row(page, name + '수정'), /삭제$/);
    await waitForAction(page, api, () => click(d, '삭제'), 'DELETE');
    await expect(page.locator('td[data-label="성명"]')).toHaveCount(0);
    await expect(visibleText(page, /검색 결과가 없습니다/).first()).toBeVisible();
    expect((await adminApi.get(api)).status()).toBe(404);
  });

  test('보고 제목으로 보고함을 좁히고 받은 보고와 보낸 보고를 구분한다', async ({
    adminPage: page,
    adminRequest: adminApi,
    userRequest: participantApi,
  }) => {
    const to = (await readData(participantApi, prefix + '/users/me')).esntlId,
      tag = '보고' + uniqueSuffix();
    for (let i = 0; i < 11; i++)
      await writeData(adminApi, memos, { rptTtl: tag + i, rptCn: '점검', rptrId: to, memoRptYmd: dateK() });
    await openScreen(page, '/admin/operation/memo-reports');
    const input = page.getByPlaceholder('보고 제목으로 검색');
    await tab(page, '수신함');
    const received = await readPage(page, /\/memo-reports\/received$/, () => search(input, tag), 1, tag);
    expect(received.total).toBe(0);
    await tab(page, '발신함');
    const sent = await readPage(page, /\/memo-reports\/my$/, () => search(input, tag), 1, tag);
    expect(sent.total).toBe(11);
    await expect(page.locator('tbody tr')).toHaveCount(10);
    const last = await readPage(page, /\/memo-reports\/my$/, () => nextPage(page));
    expect(last.total).toBe(11);
    await expect(page.locator('tbody tr')).toHaveCount(1);
    await expect(page.locator('tbody')).toContainText(last.list[0].rptTtl);
  });

  test('선택한 수신자가 보고 수정 후에도 유지되고 삭제 후 목록에서 사라진다', async ({
    adminPage: page,
    adminRequest: adminApi,
  }) => {
    const to = await createUser(adminApi, uniqueSuffix()),
      title = '작성' + uniqueSuffix(),
      d = dialog(page);
    await openScreen(page, '/admin/operation/memo-reports');
    await click(page, '보고 작성');
    await d.getByPlaceholder('보고 제목').fill(title);
    await click(d, '받는 사람 선택');
    await search(labelled(page, '사용자 검색어 입력'), to.userNm);
    await click(page, '사용자 선택: ' + to.userNm);
    await d.locator('textarea').first().fill('본문');
    const id = await readAction(page, memos, () => click(d, '보고 등록'), 'POST');
    const api = memos + '/' + id;
    expect((await readData(adminApi, api)).rptrId).toBe(to.esntlId);
    await openScreen(page, '/admin/operation/memo-reports');
    await tab(page, '발신함');
    await search(page.getByPlaceholder('보고 제목으로 검색'), title);
    await click(page, title + ' 보고 열기');
    await click(d, '수정');
    await textbox(d, '제목 (필수)').fill(title + '수정');
    await waitForAction(page, api, () => click(d, '저장'), 'PUT');
    expect(await readData(adminApi, api)).toMatchObject({ rptrId: to.esntlId, rptTtl: title + '수정', rptrInqDt: null });
    await click(d, '삭제');
    await waitForAction(page, api, () => click(dialog(page), '삭제'), 'DELETE');
    expect((await adminApi.get(api)).status()).toBe(404);
  });
});

test('메모 보고의 발신함과 수신함 및 관리자 전체 탭의 조회 범위를 대조한다', async ({
  adminPage: p,
  userPage: u,
  adminRequest: a,
  userRequest: b,
}) => {
  await assertIsolatedTarget();
  const api = prefix + '/memo-reports',
    tag = 'E2E 메모확인' + uniqueSuffix();
  const recipient = (await readData(b, prefix + '/users/me')).esntlId;
  expect(recipient).toBeTruthy();
  const title = tag + 'abcde';
  const id = await writeData(a, api, { rptTtl: title, rptCn: '탭 전환 검증', rptrId: recipient, memoRptYmd: screenYmd() });
  expect(typeof id).toBe('number');
  for (const page of [p, u]) {
    await page.goto('/admin/operation/memo-reports');
    const tabs = page.getByRole('tablist', { name: '메모 보고 구분' });
    await expect(tabs).toBeVisible();
    await expect(tabs.getByRole('tab', { name: '전체', exact: true })).toHaveCount(page === p ? 1 : 0);
    const checkTab = async (label: string, part: string, keyword: string, include: boolean) => {
      const tab = tabs.getByRole('tab', { name: label, exact: true });
      await tab.click();
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      const input = page.getByPlaceholder('보고 제목으로 검색');
      await input.fill(keyword);
      const [res] = await Promise.all([
        page.waitForResponse(
          (r) => new URL(r.url()).pathname === api + part && new URL(r.url()).searchParams.get('searchKeyword') === keyword,
          { timeout: 9000 },
        ),
        input.press('Enter'),
      ]);
      expect(res.ok()).toBe(true);
      const all = (await res.json()).data;
      expect(all.total).toBe(include ? 1 : 0);
      expect(all.list.map((x: { rptTtl: string }) => x.rptTtl)).toEqual(include ? [title] : []);
      const row = page.getByRole('row').filter({ hasText: title });
      await expect(row).toHaveCount(include ? 1 : 0);
      await expect(page.getByRole('row').filter({ has: page.getByRole('button', { name: /보고 열기$/ }) })).toHaveCount(all.total);
      await expect(tabs.getByRole('tab', { selected: true })).toHaveCount(1);
    };
    await checkTab('발신함', '/my', tag, page === p);
    await checkTab('수신함', '/received', tag + 'a', page === u);
    if (page === p) {
      await checkTab('전체', '', tag + 'ab', true);
      await checkTab('수신함', '/received', tag + 'abc', false);
    }
    await checkTab('발신함', '/my', tag + 'abcd', page === p);
    await expect(tabs.getByRole('tab', { name: '전체', exact: true })).toHaveCount(page === p ? 1 : 0);
  }
});
