import type { Page } from '@playwright/test';
import { buildSpecScope } from '../fixtures/error-detector';
import {
  endpoint,
  readAction,
  button,
  visibleText,
  labelled,
  dialog,
  textbox,
  click,
  search,
  nextPage,
  readData,
  writeData,
  waitForAction,
  openScreen,
  uniqueSuffix,
  sys,
  auth,
} from '../helpers/list-journey';
import { assertIsolatedTarget } from '../../../scripts/e2e-isolation.mjs';

import { expect,test } from '../fixtures/browser-test';
import { waitForHydration } from '../fixtures/hydration';
import { OpsGovernancePage } from '../pages/OpsGovernancePage';
test.describe('조직과 메뉴 설정', () => {
    /**
     * Ops Governance
     * 시스템의 보안과 운영 효율성을 극대화하는 영역 검증
     */
    test.describe('Ops Governance', () => {
        test.use({ viewport: { width: 1920, height: 1080 } });
        test("관리자 그룹을 선택하면 그 그룹에 배정된 메뉴 트리를 표시한다", async ({ adminPage }) => {
            const opsPage = new OpsGovernancePage(adminPage);
            await test.step('Admin: Navigate to Menu By Authority', async () => {
                await opsPage.gotoMenuByAuthority();
            });
            await test.step('Admin: Verify Role-based Menu Tree Generation', async () => {
                await opsPage.selectRole('ROLE_ADMIN');
                // 다른 그룹의 트리를 돌려줘도 노드는 그려진다 — 관리자 그룹에만 배정된 영역 이름까지 본다.
                await expect(opsPage.menuNode('관리 센터').first()).toBeVisible();
            });
            await test.step('Admin: Another group shows its own tree', async () => {
                // 그룹 코드를 버리고 모든 그룹에 같은 트리를 주는 결함은 관리자 그룹만으로는 드러나지 않는다.
                await opsPage.selectRole('ROLE_USER');
                await expect(opsPage.menuNode('관리 센터')).toHaveCount(0);
            });
        });
    });
});
test.describe('계층 편집', () => {
    test.describe('Modernization: Hierarchical Interface Verification', () => {
        test.use({ storageState: 'playwright/.auth/admin.json' });
        test('Menu Management Tree Interface', async ({ page }) => {
            console.log('\n>>> Testing Menu Management Tree');
            await page.goto('/admin/system/menus');
            await expect(page.getByRole('heading', { level: 1, name: '시스템 메뉴 관리' })).toBeVisible({ timeout: 20000 });
            // [2026-10-02 D1] 마스터는 보드다 — 영역(최상위 메뉴) 탭 → 2단계 카드 → 3단계 줄.
            await expect(page.getByText('메뉴 구조', { exact: true })).toHaveCount(1);
            await expect(page.getByRole('textbox', { name: '메뉴 검색' })).toHaveCount(1);
            await expect(page.getByTestId('master-detail-master')).toHaveCount(1);
            await expect(page.getByTestId('master-detail-detail')).toHaveCount(1);
            await expect(page.getByText('메뉴를 선택하세요', { exact: true })).toBeVisible();
            const areaTabs = page.getByRole('tablist', { name: '메뉴 영역' }).getByRole('tab');
            await expect(areaTabs.first()).toHaveAttribute('aria-selected', 'true');
            // [2026-10-05 2차 리뷰] 흔한 노트북 해상도(사이드바 펼침)에서 보드 첫 줄이 마스터 칸 안에 보인다 — 칸 머리·탭 줄·상태
            //   줄만 남고 보드가 0줄이던 회귀(Chromium 실측 1366×768·1280×720)를 배치로 잰다. click·toBeVisible 은 자동 스크롤과
            //   상자 존재만 보므로 이 회귀를 잡지 못했다. 마지막 크기는 이 여정의 기본 크기(1280×720)라 아래 단계는 그대로다.
            for (const viewport of [{ width: 1366, height: 768 }, { width: 1280, height: 720 }]) {
                await page.setViewportSize(viewport);
                await page.evaluate(() => window.scrollTo(0, 0));
                const pane = page.getByTestId('master-detail-master');
                const firstLine = page.locator('[data-menu-board-scroll] section[data-menu-card] [data-a2-master-item]').first();
                await expect(firstLine).toBeVisible();
                const paneBox = await pane.boundingBox();
                const lineBox = await firstLine.boundingBox();
                expect(paneBox, `${viewport.width}x${viewport.height} 마스터 칸`).not.toBeNull();
                expect(lineBox, `${viewport.width}x${viewport.height} 보드 첫 줄`).not.toBeNull();
                expect(lineBox!.y, '보드 첫 줄이 마스터 칸 위로 벗어났다').toBeGreaterThanOrEqual(paneBox!.y);
                expect(lineBox!.y + lineBox!.height, '보드 첫 줄이 마스터 칸 아래로 밀려났다').toBeLessThanOrEqual(paneBox!.y + paneBox!.height);
                expect(lineBox!.y + lineBox!.height, '보드 첫 줄이 화면 아래로 밀려났다').toBeLessThanOrEqual(viewport.height);
            }
            // [2026-10-05] 보드 줄은 한 줄이다 — 'ID: n' 은 화면 글자가 아니라 줄의 접근 이름에 있다(번호·경로는 title 과 상세).
            const nodes = page.getByRole('button', { name: / ID: \d+/ });
            await expect(nodes.first()).toBeVisible({ timeout: 15000 });
            const firstMenu = page.locator('[data-a2-master-item]').first();
            await firstMenu.click();
            await expect(firstMenu).toHaveAttribute('aria-current', 'true');
            // 상세는 즉시 저장 수정 창이 아니라 초안에 바로 반영되는 편집 칸이다.
            await expect(page.getByRole('textbox', { name: '메뉴 이름' })).toBeVisible();
            // 구조 초안: 끌지 않고 옮긴 결과는 저장 전까지 화면에만 있다. 같은 DB 를 쓰는 다른 shard 가 시드 메뉴 순서에
            //   기대므로 저장하지 않고 '모두 되돌리기' 로 끝낸다(useUnsavedChanges 도 비운다).
            const saveStructure = page.getByRole('button', { name: '변경 저장' });
            await expect(saveStructure).toBeDisabled();
            await expect(page.getByRole('button', { name: '한 칸 아래로' })).toBeVisible();
            // '다른 곳으로 옮기기' 대화상자는 열었다 닫아도 아무것도 바꾸지 않는다.
            const moveOpener = page.getByRole('button', { name: '다른 곳으로 옮기기…' });
            await moveOpener.click();
            const moveDialog = page.getByRole('dialog', { name: '다른 곳으로 옮기기' });
            await expect(moveDialog.getByRole('button', { name: '선택한 위치로 메뉴 옮기기' })).toBeDisabled();
            await moveDialog.getByRole('button', { name: '옮기기 취소' }).click();
            await expect(moveDialog).toHaveCount(0);
            // [2026-10-07] 닫힌 대화상자는 대화상자를 내린 뒤 다음 차례(Radix FocusScope 의 setTimeout)에 여는 단추로
            //   포커스를 되돌린다. 그 복귀를 기다리지 않고 아래 Alt+ArrowDown 을 누르면, 늦게 도착한 복귀가 옮긴 메뉴의
            //   포커스를 가져가 toBeFocused 가 흔들렸다(main CI run 37530322956 첫 시도 실패·재시도 통과, 닫힘 25ms 뒤 키 입력).
            await expect(moveOpener).toBeFocused();
            await expect(saveStructure).toBeDisabled();
            const firstMenuNo = await firstMenu.getAttribute('data-menu-no');
            const movedMenu = page.locator(`[data-a2-master-item][data-menu-no="${firstMenuNo}"]`);
            await movedMenu.press('Alt+ArrowDown');
            const changeToggle = page.getByRole('button', { name: '변경 1건', exact: true });
            await expect(changeToggle).toBeVisible();
            await expect(saveStructure).toBeEnabled();
            // 옮긴 메뉴는 선택과 포커스를 유지한다 — 항목이 자리를 바꿔도 키보드 사용자가 자리를 잃지 않는다.
            await expect(movedMenu).toHaveAttribute('aria-current', 'true');
            await expect(movedMenu).toBeFocused();
            await expect(page.getByRole('tab', { name: /1건 변경$/ })).toBeVisible();
            await changeToggle.click();
            await page.getByRole('button', { name: '모두 되돌리기', exact: true }).click();
            await page.getByRole('dialog').getByRole('button', { name: '모두 되돌리기', exact: true }).click();
            // '변경 n건' 단추는 늘 그려 도구 줄 폭을 고정한다 — 되돌린 뒤에는 사라지는 것이 아니라 '변경 0건' 으로 막힌다
            //   (2차 리뷰: 종전 단언 toHaveCount(0) 은 이름만 바뀌어 통과해 무엇을 확인하는지 흐렸다).
            await expect(page.getByRole('button', { name: '변경 0건', exact: true })).toBeDisabled();
            await expect(saveStructure).toBeDisabled();
            await expect(page.locator('[data-a2-master-item]').first()).toHaveAttribute('data-menu-no', firstMenuNo ?? '');
            // 찾기는 목록을 거르지 않고, Enter 가 일치 메뉴를 골라 그 영역 탭을 연다.
            const search = page.getByRole('textbox', { name: '메뉴 검색' });
            await search.fill('권한 그룹 관리');
            await search.press('Enter');
            await expect(page.locator('[data-a2-master-item][aria-current="true"]')).toContainText('권한 그룹 관리');
            await expect(page.getByRole('tab', { name: /^관리 센터/ })).toHaveAttribute('aria-selected', 'true');
            await search.fill('');
            // [2026-08-10 제거] 'data-driven modern routes' 블록을 걷어낸다. 세 겹으로 무의미했다:
            //   ① 셀렉터가 `a[href^="/admin/"]` 인데 단언이 `href` 가 `/^\/admin\/.+/` 인지 — 즉
            //      **셀렉터가 이미 보장한 것을 다시 묻는 동어반복**이었다(추가로 증명되는 것은
            //      '/admin/' 뒤에 한 글자 이상 있다' 뿐).
            //   ② 그 셀렉터는 페이지 전역이라 메뉴 트리가 아니라 **좌측 사이드바 링크**를 잡는다.
            //      트리에 링크가 하나도 없어도 사이드바 덕분에 통과한다 — 검증 대상 오인이다.
            //   ③ `if (isVisible)` 가드 안에 있어, 매칭이 없으면 아무것도 검사하지 않았다.
            //   메뉴 트리의 실질 계약(비활성 메뉴가 LNB 에 새지 않는가)은 바로 아래
            //   'Menu useYn State Filtering' 이 API 응답을 재귀 검증하며 소유한다.
            // Real seeded IA: pure folders select an area, and the canonical authority page
            // has one current leaf across the same sidebar tree after the legacy redirect.
            await page.setViewportSize({ width: 1440, height: 1000 });
            const areas = page.getByRole('navigation', { name: '서비스 영역', exact: true });
            await expect(areas.getByRole('link', { name: '나의 업무', exact: true })).toBeVisible();
            for (const name of ['소통·지식', '참여', '관리 센터']) {
                await expect(areas.getByRole('button', { name: `${name} 메뉴 보기`, exact: true })).toBeVisible();
            }
            await areas.getByRole('button', { name: '참여 메뉴 보기', exact: true }).click();
            await expect(page).toHaveURL(/\/admin\/system\/menus$/);
            const sidebar = page.getByRole('navigation', { name: '주 메뉴 탐색', exact: true });
            await expect(sidebar.getByRole('link', { name: '설문 참여', exact: true })).toBeVisible();
            await expect(sidebar.getByRole('link', { name: '투표 참여', exact: true })).toBeVisible();
            await page.goto('/admin/security/role');
            await expect(page).toHaveURL(/\/admin\/security\/authority$/);
            await expect(areas.getByRole('button', { name: '관리 센터 메뉴 보기', exact: true })).toHaveAttribute('aria-pressed', 'true');
            await expect(sidebar.locator('[aria-current="page"]')).toHaveCount(1);
            await expect(sidebar.locator('[aria-current="page"]')).toHaveText('권한 그룹 관리');
            await expect(sidebar.getByRole('link', { name: '롤관리', exact: true })).toHaveCount(0);
            // 나의 업무의 묶음은 펼친 채로 시작하고, 접은 묶음은 새로 고쳐도 접혀 있다(ADR-0091).
            await page.goto('/smart-toolkit/dept-job');
            const approvals = sidebar.getByRole('button', { name: /^결재·보고/ });
            await expect(sidebar.getByRole('button', { expanded: true })).toHaveText([/^업무·일정/, /^결재·보고/, /^회의·문서/, /^알림·찾기/]);
            await expect(sidebar.getByRole('link', { name: '내 결재함', exact: true })).toBeVisible();
            await waitForHydration(approvals);
            await approvals.click();
            await expect(sidebar.getByRole('link', { name: '내 결재함', exact: true })).toHaveCount(0);
            await page.reload();
            await expect(approvals).toHaveAttribute('aria-expanded', 'false');
            await expect(sidebar.getByRole('link', { name: '업무 관리', exact: true })).toHaveAttribute('aria-current', 'page');
            console.log('>>> Menu Tree UI: PASS');
        });
    });
});

test.describe('메뉴 변경과 화면 목록', () => {
  test.beforeEach(async () => {
    await assertIsolatedTarget();
  });

  test('트리에서 없는 메뉴를 검색한 뒤 초기화하고 다른 메뉴의 이름을 확인한다', async ({ adminPage: page }) => {
    await openScreen(page, '/admin/system/menus');
    const nodes = page.getByRole('button', { name: /메뉴 ID:/ });
    // 화면의 main이 먼저 보일 수 있어 검색 전에도 초기화 후와 같은 트리 준비 조건을 기다린다.
    await expect.poll(() => nodes.count()).toBeGreaterThan(1);
    const field = labelled(page, '메뉴 검색');
    await field.fill('절대미존재' + uniqueSuffix());
    await expect(page.locator('[data-search-count]')).toContainText('일치 0개');
    await field.fill('내 스크랩');
    await expect(page.locator('[data-search-count]')).not.toContainText('일치 0개');
    await field.fill('');
    await expect.poll(() => nodes.count()).toBeGreaterThan(1);
    await nodes.nth(1).click();
    await expect(textbox(page, '메뉴 이름')).not.toHaveValue('');
  });

  test('메뉴 섹션의 이름과 그룹 노출과 정렬 순서를 저장하고 다시 읽은 뒤 삭제한다', async ({
    adminPage: page,
    adminRequest: request,
  }) => {
    const code = 'ROLE_X' + uniqueSuffix().toUpperCase(),
      gn = '메뉴그룹' + uniqueSuffix(),
      tag = '섹션' + uniqueSuffix(),
      api = sys + '/menus/structure';
    await writeData(request, auth + '/groups', { code, name: gn, description: '메뉴 시험용' });
    await openScreen(page, '/admin/system/menus');
    await labelled(page, '그룹 미리보기').selectOption(code);
    await expect(visibleText(page, new RegExp(gn + ' 그룹 미리보기')).first()).toBeVisible();
    await labelled(page, '그룹 미리보기').selectOption('');

    const save = async () => {
      await click(page, '변경 저장');
      await waitForAction(page, api, () => click(dialog(page), '변경 저장'), 'PUT');
      await expect(dialog(page)).toHaveCount(0);
      await expect(button(page, '변경 저장')).toBeDisabled();
    };

    const present = async (key: string) => JSON.stringify(await readData(request, api)).includes(key);
    const select = async (key: string) => {
      await search(labelled(page, '메뉴 검색'), key);
      await expect(textbox(page, '메뉴 이름')).toHaveValue(key);
    };
    await button(page, /섹션 추가/)
      .first()
      .click();
    await textbox(page, '메뉴 이름').fill(tag);
    expect(await present(tag)).toBe(false);
    await save();
    expect(await present(tag)).toBe(true);
    await openScreen(page, '/admin/system/menus');
    await select(tag);

    const changed = tag + '편집';
    await textbox(page, '메뉴 이름').fill(changed);
    const checkbox = page.getByRole('checkbox', { name: new RegExp(gn + ' 메뉴 표시') });
    await checkbox.check();
    const before = await readData(request, auth + '/groups/' + code);
    expect(before.grants).toHaveLength(0);
    await save();
    expect(await present(changed)).toBe(true);
    const updated = await readData(request, auth + '/groups/' + code);
    expect(updated.grants.some((g: { type: string }) => g.type === 'NAVIGATION')).toBe(true);
    await openScreen(page, '/admin/system/menus');
    await select(changed);
    await expect(checkbox).toBeChecked();

    const position = async () => {
      const menus = (await readData(request, api)).menus as { menuNm: string; menuOrdr: number; upMenuSn: number }[];
      const target = menus.find((t) => t.menuNm === changed)!;
      return menus.filter((t) => t.upMenuSn === target.upMenuSn && t.menuOrdr < target.menuOrdr).length;
    };
    const loc = await position();
    expect(loc).toBeGreaterThan(0);
    await click(page, '한 칸 위로');
    await expect(button(page, '변경 저장')).toBeEnabled();
    await save();
    expect(await position()).toBe(loc - 1);
    await openScreen(page, '/admin/system/menus');
    await select(changed);
    await expect(button(page, '한 칸 아래로')).toBeEnabled();

    await checkbox.uncheck();
    await save();
    await select(changed);
    await click(page, '메뉴 삭제');
    await save();
    expect(await present(changed)).toBe(false);
  });

  test('관리자 권한에 배정한 메뉴 트리를 다시 불러온다', async ({ adminPage: page }) => {
    await openScreen(page, '/admin/system/menus/by-authority');
    await labelled(page, '권한 그룹').first().click();
    await waitForAction(page, /\/authorities\/ROLE_ADMIN\/menus$/, () =>
      page.getByRole('option', { name: /\(ROLE_ADMIN\)$/ }).click(),
    );
    await expect(visibleText(page, '관리 센터').first()).toBeVisible();
    await waitForAction(page, /\/authorities\/ROLE_ADMIN\/menus$/, () => click(page, '권한 목록과 메뉴 트리 새로고침'));
    await expect(visibleText(page, '관리 센터').first()).toBeVisible();
  });

  test('화면 목록에서 쪽 크기와 경로 정렬을 바꾸고 다음 쪽을 확인한다', async ({ adminPage: page }) => {
    await openScreen(page, '/admin/system/programs');
    await click(page, /^전체 \d+/);
    await labelled(page, '페이지당 항목 수').last().click();
    await page.getByRole('option', { name: /^10개/ }).first().click();
    const body = page.locator('tbody:visible').first(),
      r = body.getByRole('row');
    const top = async () => r.first().innerText();
    const first = await top();
    expect(await r.count()).toBeGreaterThan(2);
    await nextPage(page);
    await expect.poll(top).not.toBe(first);
    const routes = () => body.locator('tr td:nth-child(2)').allTextContents();
    const before = await routes();
    expect(before.length).toBe(10);
    await click(page, '경로');
    const sortedPaths = await routes();
    await click(page, '경로');
    await expect.poll(routes).toEqual([...sortedPaths].reverse());
    expect(sortedPaths).not.toEqual([...sortedPaths].reverse());
    expect([...before].sort()).toEqual([...sortedPaths].sort());
  });

  test('화면 검색어를 지우면 전체 목록이 다시 나타난다', async ({ adminPage: page }) => {
    await openScreen(page, '/admin/system/programs');
    const r = page.locator('tbody:visible').first().getByRole('row');
    await click(page, /^동적 경로/);
    await expect(r.first()).toContainText('[');
    await click(page, /^전체 \d+/);
    await search(page.getByPlaceholder('화면 이름 또는 경로로 검색'), '/admin/security/login-policy');
    await expect(r).toHaveCount(1);
    await expect(r.first()).toContainText('/admin/security/login-policy');
  });

  test('메뉴에 없는 화면에서 메뉴 관리로 이동한다', async ({ adminPage: page }) => {
    await openScreen(page, '/admin/system/programs');
    await click(page, /^메뉴에 없는 화면/);
    await button(page, /메뉴에 추가:/)
      .first()
      .click();
    await expect(page).toHaveURL(/\/admin\/system\/menus/);
  });
});

test('두 관리자의 메뉴 저장이 충돌하면 초안을 유지하고 최신 섹션을 다시 불러온다', async ({
  actorPage,
  adminPage: otherPage,
  adminRequest: adminApi,
}, info) => {
  await assertIsolatedTarget();
  const { page, guard } = await actorPage({ storageState: 'playwright/.auth/admin.json' });
  const api = sys + '/menus/structure',
    tag = '확정' + uniqueSuffix(),
    draft = '초안' + uniqueSuffix();
  guard.expectErrors([
    {
      id: 'E2E-MENU-CONFLICT',
      specScope: buildSpecScope(info.file, info.title),
      channel: 'response',
      urlPattern: /\/admin\/system\/menus\/structure(?:\?|$)/,
      messagePattern: null,
      method: 'PUT',
      status: 409,
      minOccurrences: 1,
      maxOccurrences: 1,
      reason: '메뉴 두 세션에서 각기 새 섹션을 저장하여 낡은 버전의 충돌과 다시 불러오기를 확인한다.',
      expiresAt: '2027-06-30',
    },
  ]);
  const add = async (z: Page, label: string) => {
    await button(z, /섹션 추가/)
      .first()
      .click();
    await textbox(z, '메뉴 이름').fill(label);
    await click(z, '변경 저장');
  };
  await openScreen(page, '/admin/system/menus');
  await openScreen(otherPage, '/admin/system/menus');
  await add(page, draft);
  await add(otherPage, tag);
  await waitForAction(otherPage, api, () => click(dialog(otherPage), '변경 저장'), 'PUT');
  await expect(dialog(otherPage)).toHaveCount(0);
  const [conflict] = await Promise.all([
    page.waitForResponse((r) => endpoint(r) === api && r.request().method() === 'PUT'),
    click(dialog(page), '변경 저장'),
  ]);
  expect(conflict.status()).toBe(409);
  await expect(textbox(page, '메뉴 이름')).toHaveValue(draft);
  const state = await readAction(page, api, () => click(page, '다시 불러오기'));
  expect(JSON.stringify(state)).toContain(tag);
  expect(JSON.stringify(state)).not.toContain(draft);
  await expect(button(page, '다시 불러오기')).toHaveCount(0);
  await expect(button(page, '변경 저장')).toBeDisabled();
  await search(labelled(page, '메뉴 검색'), tag);
  await expect(textbox(page, '메뉴 이름')).toHaveValue(tag);
  const final = JSON.stringify(await readData(adminApi, api));
  expect(final).toContain(tag);
  expect(final).not.toContain(draft);

  await click(page, '메뉴 삭제');
  await click(page, '변경 저장');
  await waitForAction(page, api, () => click(dialog(page), '변경 저장'), 'PUT');
  expect(JSON.stringify(await readData(adminApi, api))).not.toContain(tag);
});
