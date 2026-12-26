import { isolatedSample } from '../helpers/isolated-sample';
import { downloaded } from '../helpers/journey-download';
import { createOperator } from '../helpers/screen-operator';
import {
  button,
  visibleText,
  labelled,
  dialog,
  tab,
  click,
  search,
  nextPage,
  readData,
  writeData,
  waitForAction,
  readAction,
  readPage,
  openScreen,
  uniqueSuffix,
  prefix,
  sys,
  users,
  endpoint,
} from '../helpers/list-journey';
import { assertIsolatedTarget } from '../../../scripts/e2e-isolation.mjs';

import { randomBytes } from 'node:crypto';
import { type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { expect,test } from '../fixtures/browser-test';
import { waitForHydration } from '../fixtures/hydration';
import { screenDate, screenYmd } from '../helpers/screen-date';
import { ObservabilityPage } from '../pages/ObservabilityPage';
test.describe('System Observability & Intelligence', () => {
    test.use({ storageState: 'playwright/.auth/admin.json' });
    let obsPage: ObservabilityPage;
    test.beforeEach(async ({ page }) => {
        obsPage = new ObservabilityPage(page);
        await obsPage.navigate();
    });
    test("모니터링 제목과 CPU·메모리 지표를 표시한다", async () => {
        await obsPage.verifyHeader();
        await obsPage.verifyMetrics();
        // Verify specific metrics are visible
        const page = obsPage['page'];
        // 모니터링 허브 가동 상태 탭의 지표 제목
        await expect(page.getByText('CPU 사용률', { exact: false }).first()).toBeVisible();
        await expect(page.getByText('메모리 사용률', { exact: false }).first()).toBeVisible();
        // 제목 글자만 보면 액추에이터 응답과 파서가 어긋나 '측정값 없음'이 떠도 통과한다(그 조회는 HTTP 200 이라 오류 감시도 조용하다).
        //   게이지의 접근 이름이 실제 측정값(정수 %)을 말하는지 본다.
        await expect(page.getByRole('img', { name: /^CPU 사용률: \d+%$/ }), 'CPU 사용률이 측정값으로 보여야 한다').toBeVisible({ timeout: 15000 });
        await expect(page.getByRole('img', { name: /^메모리 사용률: \d+%$/ }), '메모리 사용률이 측정값으로 보여야 한다').toBeVisible({ timeout: 15000 });
        // NETWORK_TRAFFIC 는 고정 배열 표본이라 가동 상태 탭의 실측 지표가 아니다 — 기다리지 않는다.
    });
    test("모니터링 새로고침 후 현재 조회 결과 반출 dialog를 연다", async () => {
        await obsPage.refresh();
        await obsPage.exportData();
        // exportData()가 연 '리포트 스냅샷' 모달 검증 (허브 실제 UI — 구 footer 브랜딩은 라우트 통합으로 제거됨)
        const page = obsPage['page'];
        const dialog = page.getByRole('dialog', { name: '현재 조회 결과 반출' });
        await expect(dialog).toBeVisible();
        // 가동 상태 탭에는 목록이 없다 — 창은 반출 단추 대신 반출할 수 없는 이유와 목록 탭에서 실행하라는 안내를 보인다.
        //   목록 탭의 실제 반출은 이 시험의 범위가 아니다.
        await expect(dialog).toContainText(/현재 탭은 목록 데이터가 없어 반출할 수 없습니다\. \S.* 탭에서 실행해 주세요\./);
        await expect(dialog.getByText('반출할 데이터가 없습니다.', { exact: true })).toBeVisible();
        await expect(dialog.getByRole('button', { name: /엑셀 내보내기/ })).toHaveCount(0);
    });
});

/*
 * [2026-11-10] 로그 조회 여정 — 알려진 행동(권한 없는 요청)을 하고, 그 행동이 남긴 실패 요청 기록을 로그 화면이 조건대로 찾는지 본다.
 * 보안 필터가 거부한 요청은 핸들러가 없어 서비스 칸에 요청 경로가 남는다. 경로에 이 실행만의 표지를 넣어 다른 시험의 행과 섞이지
 * 않게 한다. 기록은 비동기 리스너가 쓰므로 API 로 도착을 기다린 뒤 화면을 연다. 로그는 지우는 경로가 없다(폐기용 DB 에 남는다).
 * 감사 여정(audit-log.spec.ts)은 벤더 증거 입력이라 같은 흐름을 여기 따로 둔다.
 */
test.describe('로그 조회 — 거부된 요청을 기록에서 찾는다', () => {
    test.use({ storageState: 'playwright/.auth/admin.json' });

    test('통합 로그에서 거부된 요청을 찾아 상세를 열고 새로고침하고 분류를 바꾼다', async ({ page, userRequest, adminRequest }) => {
        const marker = `E2ELOG${randomBytes(4).toString('hex').toUpperCase()}`;
        // 새로고침 단계에서 생기는 두 번째 기록 — 같은 검색어(marker)에 걸리고 이름으로 첫 기록과 갈린다.
        const later = `${marker}LATER`;
        await recordDeniedRequest(userRequest, adminRequest, marker);

        await page.goto('/admin/system/logs');
        await expect(page.getByRole('heading', { level: 1, name: '로그 통합 조회', exact: true })).toBeVisible({ timeout: 15000 });

        // 검색 — 시스템로그 분류에서 표지로 찾으면 서버가 그 조건으로 다시 읽고, 표에는 그 표지의 행만 남는다.
        const keyword = page.getByLabel('시스템로그 검색어');
        await waitForHydration(keyword);
        await keyword.fill(marker);
        await Promise.all([logsLoaded(page, 'system', marker), keyword.press('Enter')]);
        const rows = dataRows(page, '시스템로그 목록');
        const deniedRow = rows.filter({ hasText: deniedPath(marker) });
        await expect(deniedRow.first()).toBeVisible({ timeout: 20000 });
        await expect(rows.filter({ hasNotText: marker })).toHaveCount(0);

        // 상세 — 행의 상세 단추가 그 기록의 원본(서버가 준 값)을 보인다.
        await deniedRow.first().getByRole('button', { name: /^시스템로그 .+ 상세 열기$/ }).click();
        const detail = page.getByRole('dialog', { name: '로그 상세 정보' });
        await expect(detail).toContainText(deniedPath(marker));
        await expect(detail).toContainText(/"rspnsCd": "?403"?/);
        await page.keyboard.press('Escape');
        await expect(detail).toBeHidden();

        // 새로고침 — 화면을 연 뒤 생긴 기록은 새로고침 단추가 서버에 다시 물어야 표에 들어온다.
        await recordDeniedRequest(userRequest, adminRequest, later);
        await expect(rows.filter({ hasText: deniedPath(later) })).toHaveCount(0);
        await Promise.all([logsLoaded(page, 'system', marker), page.getByRole('button', { name: '새로고침', exact: true }).click()]);
        await expect(rows.filter({ hasText: deniedPath(later) }).first()).toBeVisible();
        await expect(rows.filter({ hasNotText: marker })).toHaveCount(0);

        // 분류 바꾸기 — 로그인로그로 바꾸면 그 분류의 API 로 다시 읽는다. 관리자 아이디로 찾으면 인증 준비가 남긴 관리자 로그인 기록이 나온다.
        const categories = page.getByRole('tablist', { name: '로그 카테고리' });
        await Promise.all([logsLoaded(page, 'login', marker), categories.getByRole('tab', { name: '로그인로그', exact: true }).click()]);
        await expect(categories.getByRole('tab', { name: '로그인로그', exact: true })).toHaveAttribute('aria-selected', 'true');
        const loginKeyword = page.getByLabel('로그인로그 검색어');
        await loginKeyword.fill('webmaster');
        await Promise.all([logsLoaded(page, 'login', 'webmaster'), loginKeyword.press('Enter')]);
        const loginRows = dataRows(page, '로그인로그 목록');
        await expect(loginRows.filter({ hasText: 'webmaster' }).first()).toBeVisible({ timeout: 20000 });
        await expect(loginRows.filter({ hasNotText: 'webmaster' })).toHaveCount(0);

        // 웹 로그도 이 화면의 분류다 — 탭을 바꾸면 검색어를 유지한 채 웹 로그 API 로 다시 읽는다.
        const [webLoaded] = await Promise.all([logsLoaded(page, 'web', 'webmaster'), categories.getByRole('tab', { name: '웹 로그', exact: true }).click()]);
        await expect(categories.getByRole('tab', { name: '웹 로그', exact: true })).toHaveAttribute('aria-selected', 'true');
        // 탭을 바꾼 직후 화면이 서버가 준 건수대로 표 또는 빈 결과를 그리는지 본다 — webmaster 의 웹 로그는 이 실행에 있다고 장담할 수 없다.
        const webTotal = Number((await webLoaded.json()).data?.total ?? 0);
        const webOutcome = webTotal > 0
            ? dataRows(page, '웹 로그 목록').first()
            : page.getByText('"webmaster"에 대한 검색 결과가 없습니다.', { exact: true }).first();
        await expect(webOutcome, '웹 로그 분류가 서버가 준 결과를 보여야 한다').toBeVisible({ timeout: 20000 });
        // 보안 필터가 거부한 요청도 감사 이벤트로 웹 로그에 적재된다(요청 주소 칸). 그 적재 배선을 실제 서버에서 보는 층은
        //   이 여정뿐이므로, 앞서 남긴 표지 요청이 웹 로그에 도착하는지 기다린 뒤 표지로 찾는다.
        await waitForWebLog(adminRequest, marker);
        const webKeyword = page.getByLabel('웹 로그 검색어');
        await webKeyword.fill(marker);
        await Promise.all([logsLoaded(page, 'web', marker), webKeyword.press('Enter')]);
        const webRows = dataRows(page, '웹 로그 목록');
        // 검색어는 경로 일부로도 맞는다(앞 시험 단계가 남긴 표지+LATER 요청) — 수행 내역 칸에 그린 요청 주소를 정확히 비교한다.
        const deniedWebRow = webRows.filter({ has: page.locator('td[data-label="수행 내역"]').getByText(deniedPath(marker), { exact: true }) });
        await expect(deniedWebRow.first(), '거부된 표지 요청이 웹 로그에 남아야 한다').toBeVisible({ timeout: 20000 });
        await expect(webRows.filter({ hasNotText: marker })).toHaveCount(0);
    });

    test('실패 요청 로그를 검색하고 발생일자 기간으로 거르면 기간 밖에서는 빠진다', async ({ page, userRequest, adminRequest }) => {
        const marker = `E2ESYS${randomBytes(4).toString('hex').toUpperCase()}`;
        await recordDeniedRequest(userRequest, adminRequest, marker);

        await page.goto('/admin/system/logs/system');
        await expect(page.getByRole('heading', { level: 1, name: '시스템 로그', exact: true })).toBeVisible({ timeout: 15000 });

        // 검색 — 표지로 찾으면 그 기록이 경로·응답 코드와 함께 보이고, 표지가 없는 행은 없다.
        const search = page.getByLabel('서비스 설명 · 요청ID');
        await waitForHydration(search);
        await search.fill(marker);
        await Promise.all([logsLoaded(page, 'system', marker), search.press('Enter')]);
        const rows = dataRows(page, '시스템 로그 목록');
        const deniedRow = rows.filter({ hasText: deniedPath(marker) });
        await expect(deniedRow.first()).toBeVisible({ timeout: 20000 });
        await expect(deniedRow.first()).toContainText('403');
        await expect(rows.filter({ hasNotText: marker })).toHaveCount(0);

        // 기간 — 기록은 오늘(한국 날짜) 생겼다. 지난 사흘로 거르면 빠지고, 오늘로 거르면 돌아온다. 시작일이 종료일보다 늦은 순간을
        //   만들지 않도록 앞으로 옮길 때는 종료일을 먼저 바꾼다.
        const start = page.getByLabel('조회 기간(발생일자) 시작일');
        const end = page.getByLabel('조회 기간(발생일자) 종료일');
        await start.fill(screenDate(-9));
        await Promise.all([logsLoaded(page, 'system', marker, [screenYmd(-9), screenYmd(-7)]), end.fill(screenDate(-7))]);
        await expect(deniedRow).toHaveCount(0);
        await Promise.all([logsLoaded(page, 'system', marker, [screenYmd(-9), screenYmd(0)]), end.fill(screenDate(0))]);
        await Promise.all([logsLoaded(page, 'system', marker, [screenYmd(0), screenYmd(0)]), start.fill(screenDate(0))]);
        await expect(deniedRow.first()).toBeVisible();
        await expect(rows.filter({ hasNotText: marker })).toHaveCount(0);
    });
});

/** 보안 필터가 거부한 요청이 실패 요청 로그의 서비스 칸에 남기는 경로. */
function deniedPath(marker: string): string {
    return `/api/v1/admin/system/codes/cmmn/${marker}`;
}

/** 일반 사용자의 권한 없는 공통코드 조회(403)를 남기고, 실패 요청 로그에 도착할 때까지 기다린다. */
async function recordDeniedRequest(userRequest: APIRequestContext, adminRequest: APIRequestContext, marker: string) {
    const denied = await userRequest.get(deniedPath(marker));
    expect(denied.status(), '권한 없는 공통코드 조회').toBe(403);
    await expect.poll(async () => {
        const response = await adminRequest.get('/api/v1/admin/system/logs/system', { params: { searchKeyword: marker, page: 1, size: 10 } });
        if (response.status() !== 200) return -1;
        const list = ((await response.json()) as { data?: { list?: { srvcNm?: string }[] } }).data?.list ?? [];
        return list.filter(row => row.srvcNm === deniedPath(marker)).length;
    }, { message: '실패 요청 로그 도착', timeout: 30_000 }).toBeGreaterThanOrEqual(1);
}

/** 그 표지의 거부된 요청이 웹 로그(비동기 적재)에 도착할 때까지 기다린다. */
async function waitForWebLog(adminRequest: APIRequestContext, marker: string) {
    await expect.poll(async () => {
        const response = await adminRequest.get('/api/v1/admin/system/logs/web', { params: { searchKeyword: marker, page: 1, size: 10 } });
        if (response.status() !== 200) return -1;
        const list = ((await response.json()) as { data?: { list?: { url?: string }[] } }).data?.list ?? [];
        return list.filter(row => row.url === deniedPath(marker)).length;
    }, { message: '웹 로그 도착', timeout: 30_000 }).toBeGreaterThanOrEqual(1);
}

/** 표의 데이터 행(머리글 행 제외). */
function dataRows(page: Page, table: string): Locator {
    return page.getByRole('table', { name: table }).getByRole('row').filter({ has: page.getByRole('cell') });
}

/** 그 분류의 로그 목록을 그 검색어(와 기간 yyyyMMdd)로 다시 읽은 응답. */
function logsLoaded(page: Page, kind: 'system' | 'login' | 'web', keyword: string, period?: [string, string]) {
    return page.waitForResponse((response) => {
        const url = new URL(response.url());
        return url.pathname === `/api/v1/admin/system/logs/${kind}`
            && url.searchParams.get('searchKeyword') === keyword
            && (!period || (url.searchParams.get('searchKeywordFrom') === period[0] && url.searchParams.get('searchKeywordTo') === period[1]))
            && response.ok();
    });
}

test.describe('운영 신호와 활동 기록', () => {
  test.beforeEach(async () => {
    await assertIsolatedTarget();
  });

  test('통합 로그에서 사용자 활동을 검색하고 초기화해 상세를 연다', async ({ adminPage: page, adminRequest: adminApi }) => {
    await readData(adminApi, prefix + '/users/me');
    await openScreen(page, '/admin/system/logs');
    await tab(page, '사용자 활동');
    const fld = page.getByRole('textbox', { name: '사용자 활동 검색어', exact: true });
    await expect(button(page, /상세 열기/).first()).toBeVisible();
    await search(fld, 'rv' + uniqueSuffix());
    await expect(button(page, /상세 열기/)).toHaveCount(0);
    await click(page, '초기화');
    await button(page, /상세 열기/)
      .first()
      .click();
    await expect(dialog(page)).toContainText('로그 상세 정보');
  });

  test('실패 요청의 기간과 검색 조건을 바꾸고 상세와 리포트 스냅샷을 확인한다', async ({
    adminPage: page,
    adminRequest: adminApi,
    userRequest: participantApi,
  }) => {
    const tag = 'rv' + uniqueSuffix();
    expect((await participantApi.get(users + '/' + tag)).status()).toBe(403);
    await readData(adminApi, prefix + '/users/me');
    await openScreen(page, '/admin/system/monitoring/hub');
    const f = page.getByPlaceholder('서비스명, 요청ID 검색');
    await expect(button(page, /상세 열기/).first()).toBeVisible();
    await search(f, '없는검색어' + uniqueSuffix());
    await expect(button(page, /상세 열기/)).toHaveCount(0);
    await click(page, '초기화');
    await click(page, '최근 1주');
    await click(page, '조회');
    await expect(button(page, /상세 열기/).first()).toBeVisible();
    await waitForAction(page, /logs\/system|monitoring\/.*log/, () => click(page, '현재 탭 새로고침'));
    await button(page, /상세 열기/)
      .first()
      .click();
    await expect(labelled(page, '선택 항목 상세')).toContainText('식별자');
    await click(page, '닫기');

    await click(page, '리포트 스냅샷');
    await downloaded(page, () => click(dialog(page), /엑셀 내보내기/));
  });

  test('가동 상태를 갱신해 CPU와 메모리 사용률을 확인한다', async ({ adminPage: page }) => {
    await openScreen(page, '/admin/system/monitoring/hub');
    await tab(page, '가동 상태');
    await expect(page.getByRole('img', { name: /CPU 사용률/ })).toBeVisible();
    await click(page, '현재 탭 새로고침');
    await expect(page.getByRole('img', { name: /메모리 사용률/ })).toBeVisible();
  });

  test('가동 상태에서 점검을 실행한 뒤 다시 실행할 수 있다', async ({ adminPage: page }) => {
    await openScreen(page, '/admin/system/monitoring/hub');
    await tab(page, '가동 상태');
    await waitForAction(page, /integrity/, () => click(page, '점검 실행'));
    await expect(button(page, '점검 실행')).toBeEnabled();
  });

  test('관리 현황의 최근 실패 요청과 운영 신호의 관측 시각을 대조한다', async ({
    adminPage: page,
    adminRequest: adminApi,
    userRequest: participantApi,
  }) => {
    const id = 'rv' + uniqueSuffix();
    expect((await participantApi.get(users + '/' + id)).status()).toBe(403);
    await readData(adminApi, prefix + '/users/me');
    await openScreen(page, '/admin');
    await expect(page.locator('#admin-operational-signals')).toContainText('운영 신호');
    const [res, lg] = await Promise.all([
      readAction(page, /operational-signals$/, () => click(page, '관리 현황 새로고침')),
      page.waitForResponse((r) => endpoint(r).endsWith('/logs/system'), { timeout: 8000 }),
    ]);
    expect(lg.ok()).toBeTruthy();
    expect((await lg.json()).data.total).toBeGreaterThan(0);
    expect(res.signals.length).toBeGreaterThan(0);
    await expect(page.locator('section[aria-labelledby="admin-operational-signals"] time')).toBeVisible();
    await expect(page.locator('section[aria-labelledby="admin-operational-signals"] time')).toHaveAttribute(
      'datetime',
      res.observedAt,
    );
    await expect(visibleText(page, '최근 실패 요청')).toBeVisible();
    await expect(
      page
        .getByPlaceholder(/실패 요청 기록 검색/)
        .or(labelled(page, '실패 요청 기록 검색'))
        .first(),
    ).toBeVisible();
    await expect(page.locator('main').last()).not.toContainText('표시할 실패 요청 기록이 없습니다.');
  });

  test('후속 작업을 다음 쪽까지 읽고 실패한 작업만 조회한다', async ({
    adminRequest: adminApi,
    actorPage,
    baseURL,
    userRequest: participantApi,
  }) => {
    const actor = await createOperator(adminApi, baseURL!, '/admin/system/durable-jobs');
    try {
      const page = (await actorPage({ storageState: actor.storageState })).page;
      const api = sys + '/durable-jobs';
      const approver = await readData(participantApi, prefix + '/users/me');
      const app = prefix + '/approvals';
      const code = 'D' + uniqueSuffix().toUpperCase();
      await writeData(adminApi, sys + '/codes/detail', {
        cdId: 'COM075',
        dtlCd: code,
        dtlCdNm: '점검' + code,
        dtlCdExpln: '격리',
        useYn: 'Y',
      });
      for (let j = 0; j < 22; j++)
        await writeData(adminApi, app, {
          taskSeCd: code,
          docTtl: '후속작업' + uniqueSuffix(),
          stages: [{ kind: 'APPROVAL', approverIds: [approver.esntlId] }],
        });
      await openScreen(page, '/admin/system/durable-jobs');
      const tr = page.locator('tbody tr');
      await expect(tr).toHaveCount(20);
      const current = await readPage(page, api, () => click(page, '목록 새로고침'), 1);
      expect(current.total).toBeGreaterThan(20);
      await expect(tr).toHaveCount(current.list.length);
      const second = await readPage(page, api, () => nextPage(page), 2);
      expect(second.list[0].id).not.toBe(current.list[0].id);
      await expect(tr).toHaveCount(second.list.length);
      await expect(tr.first().locator('td').first()).toHaveText(String(second.list[0].id));
      await expect(page).toHaveURL(/page=2/);
      const failed = await readPage(page, api, () => labelled(page, '처리 상태').selectOption('FAILED'), 1, 'FAILED');
      expect(failed.list.every((x: { status: string }) => x.status === 'FAILED')).toBeTruthy();
      await expect(button(page, '다시 처리')).toHaveCount(failed.list.filter((x: { retryable: boolean }) => x.retryable).length);
    } finally {
      await actor.dispose();
    }
  });
});

test('실패한 작업 한 건만 다시 처리하고 성공 여부와 감사 기록을 확인한다', async ({ adminRequest, actorPage, baseURL }) => {
  const route = '/admin/system/durable-jobs';
  const actor = await createOperator(adminRequest, baseURL!, route);
  try {
    const page = (await actorPage({ storageState: actor.storageState })).page;

    const api = sys + '/durable-jobs',
      before = await isolatedSample('seed-jobs'),
      audits = Number(await isolatedSample('audit-count'));
    const [id, control] = before.split('\n').map((x) => x.split(':')[0]!);
    expect(before).toBe(id + ':FAILED:8\n' + control + ':FAILED:8');
    await openScreen(page, route);
    const failed = await readAction(page, api, () => labelled(page, '처리 상태').selectOption('FAILED'));
    const item = failed.list.find((t: { id: string }) => t.id === id);
    expect(item.retryable).toBe(true);
    expect(item.attempts).toBe(8);
    const record = page
      .locator('tbody tr')
      .filter({ has: page.locator('td:first-child').filter({ hasText: new RegExp('^' + id + '$') }) });
    await expect(record).toHaveCount(1);
    await click(record, '다시 처리');
    await expect(dialog(page)).toContainText('번호 ' + id);
    await click(dialog(page), '취소');
    expect(await isolatedSample('jobs')).toBe(before);
    await click(record, '다시 처리');
    await waitForAction(page, api + '/' + id + '/retry', () => click(dialog(page), '다시 처리'), 'POST');
    await expect(record).toHaveCount(0);
    await expect
      .poll(() => isolatedSample('jobs'), { timeout: 17000, intervals: [500, 1200, 2200] })
      .toBe(id + ':SUCCEEDED:1\n' + control + ':FAILED:8');
    expect(Number(await isolatedSample('audit-count'))).toBe(audits + 1);
    const success = await readAction(page, api, () => labelled(page, '처리 상태').selectOption('SUCCEEDED'));
    const done = success.list.find((t: { id: string }) => t.id === id);
    expect(done.attempts).toBe(1);
    expect(done.retryable).toBe(false);
    await expect(record).toHaveCount(1);
    await expect(button(record, '다시 처리')).toHaveCount(0);
  } finally {
    await actor.dispose();
  }
});
