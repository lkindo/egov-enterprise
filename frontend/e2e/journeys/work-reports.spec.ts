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
