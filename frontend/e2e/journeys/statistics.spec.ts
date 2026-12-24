import { downloaded } from '../helpers/journey-download';
import {
  visibleText,
  click,
  nextPage,
  readData,
  writeData,
  readAction,
  openScreen,
  uniqueSuffix,
  sys,
} from '../helpers/list-journey';
import { assertIsolatedTarget } from '../../../scripts/e2e-isolation.mjs';

import { type APIRequestContext, type Download, type Locator, type Page } from '@playwright/test';
import { expect,test } from '../fixtures/browser-test';
import { trackApiRequests, waitForHydration } from '../fixtures/hydration';
import { screenDate } from '../helpers/screen-date';

/** 일반 게시판(Q&A 템플릿) — 다른 여정도 합성 글을 만들고 지우는 게시판이다. */
const GENERAL_BOARD_ID = 'BBSMSTR_DDDDDDDDDDDD';
test.describe('협업 도구', () => {
    /**
     * Advanced Collaboration & Intelligence
     * 실제 UI 상호작용을 통한 협업 도구 및 지능형 분석 기능 검증
     */
    test.describe('Advanced Collaboration & Intelligence', () => {
        test.use({
            storageState: 'playwright/.auth/admin.json',
            viewport: { width: 1920, height: 1080 }
        });
        test("접속 통계 차트를 새로고침하고 CSV를 내려받는다", async ({ statsPage, page }) => {
            console.log('\n>>> Starting Intelligence: Dashboard Validation');
            const openedOn = screenDate(0);
            await statsPage.goto();
            await statsPage.verifyChartsVisible();
            // [2026-07-27] 종전의 `changePeriod('MONTHLY_BATCH (30D)')` 를 걷어냈다 — 그 셀렉트는
            // onChange 없는 장식 컨트롤이었고 감사 P0(4dcee3014)에서 제거됐다. 상세는 StatsPage 주석.
            await statsPage.refresh();
            // 엑셀 내보내기 검증
            console.log('>>> Verifying Excel Export capability');
            // 내용은 화면 표와 같은 서버 계열(최근 1개월, 빈 날 0)이다. 새로고침이 끝난 뒤의 표를 모든 쪽에서 읽어 파일 전체와 행 단위로
            //   비교한다 — 오늘 값은 다른 시험의 로그인으로 바뀌므로 API 를 따로 읽지 않는다. 이 실행의 로그인이 집계된 날(보통 오늘,
            //   자정을 넘겼으면 어제)이 있어야 값이 전부 0 인 파일을 가른다. 격리 E2E 는 매 실행 새 DB 라 실행 전의 날은 0 이다.
            const days = Number(/집계 일수 (\d+)일/.exec(await page.getByTestId('report-basis').textContent() ?? '')?.[1]);
            expect(days, '최근 1개월의 날을 빼지 않는다').toBeGreaterThanOrEqual(28);
            const pager = page.getByRole('navigation', { name: '페이지 탐색' });
            const shownRows: string[] = [];
            for (let pageNo = 1; pageNo <= Math.ceil(days / 10); pageNo++) {
                if (pageNo > 1) {
                    await pager.getByRole('button', { name: '다음 페이지', exact: true }).click();
                    await expect(pager.getByRole('button', { name: `${pageNo} 페이지`, exact: true })).toHaveAttribute('aria-current', 'page');
                }
                for (const row of await sourceRows(page).all()) {
                    const [date, value] = (await row.getByRole('cell').allTextContents()).map(text => text.trim());
                    shownRows.push(`"${date}","${(value ?? '').replace(/,/g, '')}"`);
                }
            }
            expect(shownRows, '표의 모든 쪽이 집계 일수만큼의 날이다').toHaveLength(days);
            expect(shownRows.some(line => !line.endsWith(',"0"')), '이 실행의 로그인이 집계된 날이 있다').toBe(true);
            const download = await statsPage.exportExcel();
            // 산출물은 `system_connect_stats_YYYY-MM-DD.csv` 다(AdminStatsClient 의 DataExportExcel filename).
            expect(download.suggestedFilename()).toMatch(/^system_connect_stats_\d{4}-\d{2}-\d{2}\.csv$/);
            const lines = (await downloadedText(download)).split('\n');
            expect(lines, '파일은 머리글 뒤에 화면 표의 행을 그대로 싣는다').toEqual(['"집계 일자","성공 로그인 건수"', ...shownRows]);
            expect([openedOn, screenDate(0)].map(date => `"${date}",`), '마지막 행은 화면의 오늘이다')
                .toContain(lines[lines.length - 1]!.replace(/"\d+"$/, ''));
            for (const quiet of [screenDate(-9), screenDate(-8), screenDate(-7)]) {
                expect(lines, `${quiet} 은 실행 전의 날이라 0 이다`).toContain(`"${quiet}","0"`);
            }
        });
    });
});
test.describe('운영 관측', () => {
    test.describe('System Observability & Intelligence', () => {
        test.use({ storageState: 'playwright/.auth/admin.json' });
        test("사용자 통계와 콘텐츠 지표 화면 제목을 표시한다", async ({ page }) => {
            console.log('>>> [Observability] Navigating to Visitor Stats');
            await page.goto('/admin/stats/user');
            await expect(page.getByRole('heading', { level: 1, name: '사용자 통계 분석', exact: true })).toBeVisible({ timeout: 15000 });
            console.log('>>> [Observability] Navigating to Content Stats');
            await page.goto('/admin/stats/board');
            await expect(page.getByRole('heading', { level: 1, name: '콘텐츠 지표 분석', exact: true })).toBeVisible({ timeout: 15000 });
        });

        /*
         * [2026-10-20] 통계 시계열은 서버가 {date, value} 오름차순으로 내고, 측정하는 계열은 기간의 빈 날을 0 으로 채운다. 이 여정은 화면
         * 값을 단언한다 — 기간을 바꾸면 원본 표·차트 축·요약이 그 기간으로 바뀌고, 기록이 없는 날은 행이 빠지지 않고 0 으로 보인다.
         *
         * 근거 데이터: 격리 E2E 는 매 실행 새 DB 를 만든다(CTX-020) — 로그인 기록·사용자 활동은 이 실행의 인증 준비(auth.setup)와 시험들이
         * 남긴 것뿐이라 실행 전의 날(7~9일 전)은 반드시 0 이다. 오늘 값은 다른 시험이 같은 DB 에 동시에 로그인·요청할 수 있어(CI workers=2)
         * 고정 수를 단언하지 않고, 같은 순간의 API 응답과 화면이 같아질 때까지 새로고침해 대조한다.
         * 날짜는 앱과 같은 Asia/Seoul 기준이다 — 러너(UTC)의 날짜로 만들면 KST 자정~09시에 하루가 갈린다.
         */
        test("기간을 바꾸면 성공 로그인·사용자 활동의 표와 차트가 그 기간으로 바뀌고 기록이 없는 날은 0 이다", async ({ page, adminRequest }) => {
            const quiet = [screenDate(-9), screenDate(-8), screenDate(-7)];
            const today = screenDate(0);

            await page.goto('/admin/stats/screen');
            await expect(page.getByRole('heading', { level: 1, name: '시스템 활성 지표', exact: true })).toBeVisible({ timeout: 15000 });

            // 1) 실행 전의 사흘 — 기록이 없는 날도 행이 있고 값은 0 이다.
            await applyPeriod(page, quiet[0]!, quiet[2]!);
            await expectRows(page, quiet.map((date) => [date, '0']));
            await expect(summaryValue(page, '기간 합계')).toHaveText('0');
            await expect(summaryValue(page, '가장 많은 날')).toHaveText('없음');
            await expect(page.getByTestId('report-basis')).toContainText(`집계 구간: ${quiet[0]} ~ ${quiet[2]}`);
            // 차트는 표와 같은 계열 하나를 그린다 — 가로축 눈금이 서버가 채운 그 사흘이다. 축 눈금의 순서·형식은 단위
            //   시험(IntelligenceHubClient.time-axis)이 보고, 여기서는 차트 내부 클래스 이름에 기대지 않고 SVG 글자만 읽는다.
            await expectChartDays(page, quiet);
            // [2026-11-10] 내보내기는 지금 표(서버가 준 사흘)를 그대로 파일로 낸다.
            await expectExport(page, 'stats_system_stats', '성공 로그인', quiet.map((date) => [date, '0']));
            // 쪽 — 12일은 두 쪽(쪽당 10행)이고 둘째 쪽은 마지막 이틀이다. 실행 전의 날이라 0 이다.
            await openSecondPage(page, screenDate(-21), screenDate(-10));
            await expectRows(page, [[screenDate(-11), '0'], [screenDate(-10), '0']]);

            // 2) 오늘 — 같은 순간의 API 응답과 화면의 표·요약이 같다.
            await applyPeriod(page, today, today);
            await expectMatchesApi(page, adminRequest, '/api/v1/admin/system/statistics/connect', today, (data) => data);

            // 3) 사용자 활동 — 요청 구분을 고르면 표가 그 계열이다. 실행 전의 날은 어느 계열이든 0 이다.
            await page.getByRole('navigation', { name: '통계 분석 뷰' }).getByRole('button', { name: /사용자 통계$/ }).click();
            await expect(page.getByRole('heading', { level: 1, name: '사용자 통계 분석', exact: true })).toBeVisible({ timeout: 15000 });
            await applyPeriod(page, quiet[0]!, quiet[2]!);
            const picker = page.getByRole('group', { name: '요청 구분' });
            await picker.getByRole('button', { name: '수정 요청', exact: true }).click();
            await expect(picker.getByRole('button', { name: '수정 요청', exact: true })).toHaveAttribute('aria-pressed', 'true');
            await expect(page.getByRole('columnheader', { name: '수정 요청 건수' })).toBeVisible();
            await expectRows(page, quiet.map((date) => [date, '0']));
            await expectChartDays(page, quiet);
            await expectExport(page, 'stats_user_stats', '수정 요청', quiet.map((date) => [date, '0']));
            await openSecondPage(page, screenDate(-21), screenDate(-10));
            await expectRows(page, [[screenDate(-11), '0'], [screenDate(-10), '0']]);
            await picker.getByRole('button', { name: '조회 요청', exact: true }).click();
            await applyPeriod(page, today, today);
            await expectMatchesApi(page, adminRequest, '/api/v1/admin/system/statistics/user', today,
                (data) => (data as { inqCnt: unknown }).inqCnt);

            // 4) 통계 개요로 되돌아간다 — 같은 내비게이션이 개요에도 있다.
            await page.getByRole('navigation', { name: '통계 분석 뷰' }).getByRole('button', { name: /통계 개요$/ }).click();
            await expect(page.getByRole('heading', { level: 1, name: '관리자 통계', exact: true })).toBeVisible({ timeout: 15000 });
            await expect(page.getByRole('navigation', { name: '통계 분석 뷰' }).getByRole('button', { name: /통계 개요$/ }))
                .toHaveAttribute('aria-current', 'page');
        });

        /*
         * [2026-11-10] 콘텐츠 지표(게시글 등록 건수, 작성일 기준) — 이 시험이 오늘 글을 하나 써 두면 오늘 하루의 값은 1 이상이고, 요약·표가
         * 같은 순간의 API 응답과 같다(새로고침 단추가 서버에 다시 묻는 것을 응답으로 확인한다). 다른 시험도 같은 날 글을 쓰고 지우므로
         * 오늘 값을 고정하지 않고, 지난 날은 값이 아니라 서버가 채운 날짜만 본다.
         */
        test('콘텐츠 지표에서 방금 쓴 글이 오늘 등록 건수에 잡히고 쪽·차트·내보내기·새로고침이 같은 계열을 따른다', async ({ page, adminRequest }) => {
            const today = screenDate(0);
            const quiet = [screenDate(-9), screenDate(-8), screenDate(-7)];
            const pstSn = await createPost(adminRequest, '콘텐츠 지표');
            try {
                const api = trackApiRequests(page);
                await page.goto('/admin/stats/board');
                const heading = page.getByRole('heading', { level: 1, name: '콘텐츠 지표 분석', exact: true });
                await expect(heading).toBeVisible({ timeout: 15000 });

                // 1) 오늘 — 방금 쓴 글이 등록 건수에 잡힌다. 표·요약이 새로고침 뒤 같은 순간의 API 응답과 같다.
                await applyPeriod(page, today, today);
                const value = await expectMatchesApi(page, adminRequest, '/api/v1/admin/system/statistics/bbs', today, (data) => data);
                expect(value, '이 시험이 오늘 쓴 글을 센다').toBeGreaterThanOrEqual(1);
                // 2) 내보내기 — 지금 표의 행(서버가 준 오늘 값)을 그대로 파일로 낸다.
                await expectExport(page, 'stats_content_stats', '등록(작성일 기준)', [[today, String(value)]]);
                // 3) 차트 — 사흘을 고르면 표는 세 행이고 가로축은 서버가 채운 그 사흘이다.
                await applyPeriod(page, quiet[0]!, quiet[2]!);
                await expect(sourceRows(page)).toHaveCount(quiet.length);
                await expectChartDays(page, quiet);
                // 4) 쪽 — 12일은 두 쪽이고 둘째 쪽은 마지막 이틀이다(날짜만 본다).
                await openSecondPage(page, screenDate(-21), screenDate(-10));
                await expect(sourceRows(page)).toHaveCount(2);
                await expect(sourceRows(page).nth(0).getByRole('cell').first()).toHaveText(screenDate(-11));
                await expect(sourceRows(page).nth(1).getByRole('cell').first()).toHaveText(screenDate(-10));
                await api.settled(heading);
            } finally {
                await page.goto('about:blank');
                expect((await adminRequest.delete(`/api/v1/boards/${GENERAL_BOARD_ID}/posts/${pstSn}`)).status(), '합성 글 정리').toBe(200);
            }
        });

        /*
         * [2026-11-10] 통계 개요의 요약(누적 사용자·금일 성공 로그인·전체 등록 건수)은 서버가 그린 값이다. 다른 시험이 같은 순간에 사용자·
         * 로그인·글을 늘리므로, 화면의 새로고침 단추로 다시 그리게 하고 같은 순간의 요약 API 와 같아질 때까지 대조한다. 이 시험이 쓴 글이
         * 있으므로 전체 등록 건수는 1 이상이다.
         */
        test('통계 개요 요약 칸이 같은 순간의 서버 요약과 같다', async ({ page, adminRequest }) => {
            const pstSn = await createPost(adminRequest, '통계 개요 요약');
            try {
                const api = trackApiRequests(page);
                await page.goto('/admin/stats');
                const heading = page.getByRole('heading', { level: 1, name: '관리자 통계', exact: true });
                await expect(heading).toBeVisible({ timeout: 15000 });
                await expect(async () => {
                    await page.getByRole('button', { name: '새로고침', exact: true }).click();
                    const response = await adminRequest.get('/api/v1/admin/system/statistics/summary');
                    expect(response.status()).toBe(200);
                    const summary = (await response.json()).data as { totalUsers: number; todayConnects: number; totalPosts: number };
                    expect(summary.totalPosts, '이 시험이 쓴 글을 센다').toBeGreaterThanOrEqual(1);
                    await expect(summaryValue(page, '누적 사용자')).toHaveText(Number(summary.totalUsers).toLocaleString('en-US'), { timeout: 5000 });
                    await expect(summaryValue(page, '금일 성공 로그인')).toHaveText(Number(summary.todayConnects).toLocaleString('en-US'), { timeout: 5000 });
                    await expect(summaryValue(page, '전체 등록 건수')).toHaveText(Number(summary.totalPosts).toLocaleString('en-US'), { timeout: 5000 });
                }).toPass({ timeout: 60_000 });
                await api.settled(heading);
            } finally {
                await page.goto('about:blank');
                expect((await adminRequest.delete(`/api/v1/boards/${GENERAL_BOARD_ID}/posts/${pstSn}`)).status(), '합성 글 정리').toBe(200);
            }
        });
    });
});

/**
 * 집계 기간을 직접 입력하고 화면이 그 기간을 집계 구간으로 말할 때까지 기다린다. 같은 기간을 이미 받아 두었으면(화면을 열 때의
 * '최근 1일'이 곧 오늘 하루다) 새 요청이 나가지 않으므로 네트워크 응답을 기다리지 않는다 — 값은 뒤의 표·API 대조가 본다.
 */
async function applyPeriod(page: Page, from: string, to: string) {
    const start = page.getByLabel('집계 기간 시작일');
    await waitForHydration(start);
    await start.fill(from);
    await page.getByLabel('집계 기간 종료일').fill(to);
    await expect(page.getByTestId('report-basis')).toContainText(`집계 구간: ${from} ~ ${to}`, { timeout: 20_000 });
}

/** 원본 표의 [일자, 건수] 행. */
function sourceRows(page: Page): Locator {
    return page.getByTestId('report-source-table').getByRole('table').getByRole('row').filter({ has: page.getByRole('cell') });
}

async function expectRows(page: Page, rows: string[][]) {
    await expect(sourceRows(page)).toHaveCount(rows.length);
    for (const [index, cells] of rows.entries()) {
        await expect(sourceRows(page).nth(index).getByRole('cell')).toHaveText(cells);
    }
}

function summaryValue(page: Page, title: string): Locator {
    return page.getByTestId('report-summary').getByText(title, { exact: true }).locator('xpath=following-sibling::*[1]');
}

/**
 * 오늘 하루의 화면 값이 같은 순간의 API 응답과 같다. 다른 시험이 동시에 로그인·요청하면 두 읽기 사이에 값이 늘 수 있으므로,
 * 새로고침해 다시 읽고 같아질 때까지 기다린다. 오늘은 기간 안이라 행이 정확히 하나다(빈 날 채우기는 오늘에서 멈춘다).
 * [2026-11-10] 새로고침 단추가 서버에 그 계열을 다시 물었는지(응답)를 확인한 뒤 대조한다 — 종전에는 누르기만 했다. 대조한 값을 돌려준다.
 */
async function expectMatchesApi(
    page: Page,
    adminRequest: APIRequestContext,
    apiPath: string,
    today: string,
    series: (data: unknown) => unknown,
): Promise<number> {
    let matched = Number.NaN;
    await expect(async () => {
        await Promise.all([
            page.waitForResponse((response) => new URL(response.url()).pathname === apiPath && response.ok(), { timeout: 10_000 }),
            page.getByRole('button', { name: /통계 새로고침$/ }).click(),
        ]);
        const response = await adminRequest.get(apiPath, { params: { fromDate: today, toDate: today } });
        expect(response.status()).toBe(200);
        const points = series((await response.json()).data) as { date: string; value: number }[];
        expect(points).toEqual([{ date: today, value: expect.any(Number) }]);
        const value = points[0]!.value.toLocaleString('en-US');
        await expect(sourceRows(page)).toHaveCount(1, { timeout: 3000 });
        await expect(sourceRows(page).first().getByRole('cell')).toHaveText([today, value], { timeout: 3000 });
        await expect(summaryValue(page, '기간 합계')).toHaveText(value, { timeout: 3000 });
        matched = points[0]!.value;
    }).toPass({ timeout: 45_000 });
    return matched;
}

/** 기간을 고르고 원본 표의 둘째 쪽으로 간다(쪽당 10행). 기간을 바꾸면 표는 첫 쪽으로 돌아가므로 기간을 먼저 정한다. */
async function openSecondPage(page: Page, from: string, to: string) {
    await applyPeriod(page, from, to);
    const pager = page.getByRole('navigation', { name: '페이지 탐색' });
    await pager.getByRole('button', { name: '2 페이지', exact: true }).click();
    await expect(pager.getByRole('button', { name: '2 페이지', exact: true })).toHaveAttribute('aria-current', 'page');
}

/** 차트(구역 '일자별 추이')의 가로축 눈금이 그 날들(MM-DD)이다 — 눈금은 서버가 준 계열의 날짜에서 나온다. */
async function expectChartDays(page: Page, dates: string[]) {
    const chart = page.getByRole('region', { name: '일자별 추이', exact: true });
    for (const date of dates) {
        await expect(chart.locator('svg text').filter({ hasText: new RegExp(`^${date.slice(5)}$`) })).toBeVisible();
    }
}

/** 내려받은 파일을 끝까지 읽는다(UTF-8 BOM 은 뗀다). */
async function downloadedText(download: Download): Promise<string> {
    expect(await download.failure(), '내려받기가 끝나야 한다').toBeNull();
    const chunks: Buffer[] = [];
    for await (const chunk of await download.createReadStream()) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks).toString('utf8').replace(/^﻿/, '');
}

/** '엑셀 내보내기' 가 지금 표의 행을 그대로 CSV 로 낸다 — 머리글 [집계 일자, <계열> 건수] 와 [일자, 건수] 행. */
async function expectExport(page: Page, filePrefix: string, seriesName: string, rows: string[][]) {
    const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name: '엑셀 내보내기', exact: true }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(new RegExp(`^${filePrefix}_\\d{4}-\\d{2}-\\d{2}\\.csv$`));
    const lines = (await downloadedText(download)).split('\n');
    expect(lines).toEqual([
        `"집계 일자","${seriesName} 건수"`,
        ...rows.map((cells) => cells.map((cell) => `"${cell}"`).join(',')),
    ]);
}

/** 이 시험만의 글을 관리자 API 로 쓴다(작성일은 오늘). 지우는 것은 호출자의 finally 다. */
async function createPost(adminRequest: APIRequestContext, label: string): Promise<number> {
    const created = await adminRequest.post('/api/v1/boards/posts', {
        data: { bbsId: GENERAL_BOARD_ID, pstTtl: `E2E ${label} ${Date.now()}`, pstCn: '<p>통계 여정이 만든 합성 글</p>' },
    });
    expect(created.status(), '합성 글 등록').toBe(201);
    const pstSn = (await created.json()).data as number;
    expect(Number.isSafeInteger(pstSn) && pstSn > 0).toBe(true);
    return pstSn;
}

test.describe('지표 조회와 파일', () => {
  test.beforeEach(async () => {
    await assertIsolatedTarget();
  });

  test('게시물 통계의 설문조사 분석 목록에서 합성 설문을 찾아 파일을 내려받는다', async ({
    adminPage: page,
    adminRequest: adminApi,
  }) => {
    const url = sys + '/surveys',
      tag = 'SQ' + uniqueSuffix(),
      title = '통계' + tag;
    await writeData(adminApi, url + '/templates', { srvyTmpltTypeCd: tag, srvyTmpltExpln: '통계 설문' });
    const tm = (await readData(adminApi, url + '/templates', { keyword: tag, page: 1, size: 10 })).list[0];
    await writeData(adminApi, url, {
      srvyTtl: title,
      srvyTmpltSn: tm.srvyTmpltSn,
      srvyBgngYmd: '20000101',
      srvyEndYmd: '29991231',
    });
    await openScreen(page, '/admin/stats/board');
    await click(page, /설문조사 분석/);
    await expect(visibleText(page, title).first()).toBeVisible();
    await downloaded(page, () => click(page, '엑셀 내보내기'), title);
  });

  test('성공 로그인 통계의 기간 합계와 표의 다음 쪽을 확인하고 갱신 후 파일을 내려받는다', async ({ adminPage: page }) => {
    await openScreen(page, '/admin/stats/screen');
    const body = page.locator('tbody').first(),
      top = body.locator('tr').first();
    await expect(top).toBeVisible();
    await expect(page.locator('main svg text').first()).toBeVisible();
    await expect(visibleText(page, '기간 합계').first()).toBeVisible();
    const before = await top.innerText();
    await nextPage(page);
    await expect.poll(() => top.innerText()).not.toBe(before);
    const api = sys + '/statistics/connect';
    const summary = await readAction(page, api, () => click(page, '통계 새로고침'));
    expect(summary).toBeTruthy();
    await expect(top).toBeVisible();

    await downloaded(page, () => click(page, '엑셀 내보내기'));
  });

  test('사용자 활동 통계의 기간 합계와 표의 다음 쪽을 확인하고 갱신 후 파일을 내려받는다', async ({ adminPage: page }) => {
    await openScreen(page, '/admin/stats/user');
    const body = page.locator('tbody').first(),
      top = body.locator('tr').first();
    await expect(top).toBeVisible();
    await expect(page.locator('main svg text').first()).toBeVisible();
    await expect(visibleText(page, '기간 합계').first()).toBeVisible();
    const before = await top.innerText();
    await nextPage(page);
    await expect.poll(() => top.innerText()).not.toBe(before);
    const api = sys + '/statistics/user';
    const summary = await readAction(page, api, () => click(page, '통계 새로고침'));
    expect(summary).toBeTruthy();
    await expect(top).toBeVisible();

    await downloaded(page, () => click(page, '엑셀 내보내기'));
  });
});
