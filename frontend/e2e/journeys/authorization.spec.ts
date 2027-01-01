import { request as browserRequest, type APIRequestContext } from '@playwright/test';
import { anonymousCsrfRequestState } from '../fixtures/csrf';
import {
  button,
  visibleText,
  labelled,
  dialog,
  textbox,
  tab,
  click,
  row,
  search,
  nextPage,
  ready,
  readData,
  writeData,
  waitForAction,
  readAction,
  createUser,
  randomPassword,
  openScreen,
  uniqueSuffix,
  readPage,
  sys,
  auth,
  prefix,
  users,
  groups,
  endpoint,
} from '../helpers/list-journey';
import { assertIsolatedTarget } from '../../../scripts/e2e-isolation.mjs';
import { createVisualAdmin } from '../fixtures/visual-admin';

import path from 'path';
import { expect,test } from '../fixtures/browser-test';
import { deleteOwnedVersionedFixture } from '../helpers/versioned-cleanup';
const USER_AUTH = path.join(__dirname, '..', '..', 'playwright', '.auth', 'user.json');
// ── 브라우저 카나리아: 실제 브라우저 쿠키가 미들웨어까지 도달하는가 ────────────────
// 위 매트릭스는 Cookie 헤더를 직접 실어 미들웨어 '판정 로직'을 검증한다. 그 로직이 옳아도
// 브라우저가 쿠키를 싣지 못하면(SameSite·path·HttpOnly 설정 사고) 사용자는 여전히 튕긴다.
// 배선 자체는 층이 다르므로 최소 1건을 실제 브라우저로 남긴다.
test.describe('브라우저 쿠키와 미들웨어의 권한 판정 연결', () => {
    test.use({ storageState: USER_AUTH });
    test('실제 브라우저 세션의 일반 사용자는 관리 콘솔에서 차단되고 허용 경로는 통과한다', async ({ page }) => {
        await page.goto('/admin/community/boards/master');
        await expect(page).toHaveURL(/auth_error=unauthorized/, { timeout: 15000 });
        await page.goto('/admin/collaboration');
        await expect(page).not.toHaveURL(/auth_error=unauthorized/);
    });
    /**
     * 레거시 별칭이 설정 리다이렉트를 거쳐 **최종적으로도** 차단되는지.
     *
     * `next.config.redirects()` 는 미들웨어보다 **먼저** 실행되므로, 별칭 경로는 인증 게이트에
     * 도달하지 않는다. 그 자체는 정상이지만 — **별칭이 게이트 없는 곳으로 착지하면 그것이 우회로다.**
     * 위 E4 매트릭스는 단일 홉(maxRedirects:0)만 보므로 이 축을 원리적으로 잡지 못한다.
     *
     * 브라우저로 검증하는 이유는 편의가 아니라 **필요** 다: APIRequestContext 는 수동 `Cookie` 헤더를
     * 다음 홉으로 전달하지 않아(실증 완료) 체인 도중 세션을 잃는다. 브라우저는 쿠키 저장소를 쓰므로
     * 모든 홉에 세션이 실린다 — 실제 사용자가 겪는 경로와 같다.
     *
     * 사슬: /admin/system/audit → (config redirect) /admin/system/monitoring/hub?tab=system
     *       → (middleware, 비관리자) /?auth_error=unauthorized
     */
    test('레거시 별칭은 설정 리다이렉트를 거쳐도 최종적으로 차단된다', async ({ page }) => {
        await page.goto('/admin/system/audit');
        await expect(page, '레거시 별칭이 인증 게이트를 우회해 착지했다')
            .toHaveURL(/auth_error=unauthorized/, { timeout: 15000 });
    });
});

test.describe('계정과 권한의 변경 결과', () => {
  test.beforeEach(async () => {
    await assertIsolatedTarget();
  });

  test('사용자 ID로 로그인 정책을 설정하고 수정과 해제 뒤 목록 두 번째 쪽을 확인한다', async ({
    adminPage: page,
    adminRequest: admin,
    userRequest: user,
    baseURL,
  }) => {
    const extra = [];
    const subject = await createVisualAdmin(admin, baseURL!, { group: 'ROLE_USER' });
    const api = '/api/v1/admin/system/login-policies';
    const target = api + '/' + subject.userId;
    let added = false;
    try {
      // 다른 워커가 만든 사용자는 시험 도중 삭제될 수 있다. 두 쪽 분량을 이 시험의 계정만으로 보장한다.
      for (let i = 0; i < 10; i++) extra.push(await createVisualAdmin(admin, baseURL!, { group: 'ROLE_USER' }));
      const denied = await user.get(api, { params: { page: 1, size: 10, searchKeyword: subject.userId } });
      expect(denied.status()).toBe(403);
      expect((await denied.json()).code).toBe('C010');
      const noMatch = await admin.get(api, { params: { page: 1, size: 10, searchKeyword: subject.userId + 'x' } });
      expect(noMatch.ok()).toBe(true);
      expect((await noMatch.json()).data).toMatchObject({ list: [], total: 0 });
      await page.goto('/admin/security/login-policy');
      const keyword = page.getByLabel('사용자 ID 또는 성명 검색');
      const refresh = page.getByLabel('로그인 정책 목록 새로고침');
      const edit = page.getByRole('button', { name: /로그인 정책 수정$/ });
      const release = page.getByRole('button', { name: /로그인 정책 해제$/ });
      const dialog = page.getByRole('dialog');
      const start = dialog.getByLabel('접속 허용 시작 시간');
      const finish = dialog.getByLabel('접속 허용 종료 시간');
      const findSubject = async () => {
        await keyword.fill(subject.userId);
        const [r] = await Promise.all([
          page.waitForResponse(
            (r) => new URL(r.url()).pathname === api && new URL(r.url()).searchParams.get('searchKeyword') === subject.userId,
          ),
          keyword.press('Enter'),
        ]);
        expect(r.ok()).toBe(true);
        const body = (await r.json()).data;
        expect(body.total).toBe(1);
        expect(body.list.map((member: { userId: string }) => member.userId)).toEqual([subject.userId]);
        await expect(edit).toHaveCount(1);
        await expect(page.getByText(subject.userId, { exact: true }).first()).toBeVisible();
      };
      await findSubject();
      await expect(release).toHaveCount(0);
      for (const [method, from, to] of [
        ['POST', '01:05', '21:15'],
        ['PUT', '02:05', '22:15'],
      ] as const) {
        await edit.click();
        await expect(dialog).toContainText(subject.userId);
        if (method === 'PUT') await expect(start).toHaveValue('01:05');
        await start.fill(from);
        await finish.fill(to);
        const [saved] = await Promise.all([
          page.waitForResponse((r) => new URL(r.url()).pathname === target && r.request().method() === method),
          dialog.getByRole('button', { name: '정책 저장', exact: true }).click(),
        ]);
        expect(saved.ok()).toBe(true);
        added = true;
        await expect(dialog).toHaveCount(0);
        await expect(release).toHaveCount(1);
        const [loaded] = await Promise.all([
          page.waitForResponse((r) => new URL(r.url()).pathname === api && r.request().method() === 'GET'),
          refresh.click(),
        ]);
        expect(loaded.ok()).toBe(true);
        await edit.click();
        await expect(start).toHaveValue(from);
        await expect(finish).toHaveValue(to);
        await dialog.getByRole('button', { name: '취소', exact: true }).click();
      }
      await release.click();
      const [removed] = await Promise.all([
        page.waitForResponse((r) => new URL(r.url()).pathname === target && r.request().method() === 'DELETE'),
        page.getByRole('button', { name: '해제', exact: true }).click(),
      ]);
      expect(removed.ok()).toBe(true);
      added = false;
      await expect(release).toHaveCount(0);
      await expect(edit).toHaveCount(1);
      await page.getByRole('button', { name: '초기화', exact: true }).click();
      await expect(keyword).toHaveValue('');
      await page.reload();
      await findSubject();
      await expect(release).toHaveCount(0);
      await page.getByRole('button', { name: '초기화', exact: true }).click();
      await expect(page.getByRole('button', { name: /로그인 정책 수정$/ })).toHaveCount(10);
      const result = await readPage(page, api, () => page.getByRole('button', { name: /^다음 페이지/ }).click(), 2);
      expect(result.page).toBe(2);
      expect(result.list.length).toBeGreaterThan(0);
      for (const entry of result.list) await expect(page.getByText(entry.userId, { exact: true }).first()).toBeVisible();
    } finally {
      if (added) await deleteOwnedVersionedFixture(admin, target);
      await subject.dispose();
      for (const actor of extra) await actor.dispose();
    }
  });

  // 추가 창은 로그인 ID 순 첫 20명의 그룹을 연달아 읽는다. 병렬 시험이 정리하는 e2e_ 계정보다
  // 앞에 오는 페이지 이동용 계정을 이 작업자에서 한 번만 준비한다. 두 시험은 단독 실행도 가능하다.
  const memberSeed = uniqueSuffix();
  const people: { userId: string; esntlId: string }[] = [];
  async function prepareMemberCandidates(adminApi: APIRequestContext) {
    for (let i = people.length; i < 21; i++) {
      people.push(await createUser(adminApi, memberSeed + String(i).padStart(2, '0'), 'a0'));
    }
  }

  test('권한 그룹 검색과 삭제 후 목록 갱신은 삭제한 그룹을 다시 조회하지 않는다', async ({
    adminPage: page,
    adminRequest: adminApi,
    userRequest: participantApi,
  }) => {
    const code = 'ROLE_X' + uniqueSuffix().toUpperCase(),
      name = '격리그룹' + code.slice(-5),
      api = auth + '/groups';
    await prepareMemberCandidates(adminApi);
    await writeData(adminApi, api, { code, name, description: '점검용 빈 그룹' });
    expect((await participantApi.get(api)).status()).toBe(403);
    await openScreen(page, '/admin/security/authority');
    const list = page.getByRole('region', { name: '권한 그룹 목록' });
    await textbox(page, '그룹 검색').fill(code);
    const choose = list.getByRole('button').filter({ hasText: code });
    await expect(choose).toHaveCount(1);
    await expect(visibleText(list, 'ROLE_ADMIN')).toHaveCount(0);
    await choose.click();
    const e = page.getByRole('region', { name: name + ' 권한 설정' });
    await expect(e).toBeVisible();

    await click(e, '메뉴 미리보기');
    await expect(dialog(page)).toContainText(/미리보기/);
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    await tab(e, '구성원');
    const candidates = await readAction(page, auth + '/users', () => click(e, '구성원 추가'));
    expect(candidates.list.map((user: { userId: string }) => user.userId)).toEqual(people.slice(0, 20).map(user => user.userId));
    await textbox(dialog(page), '추가할 사용자 이름·로그인 ID').fill('rvnone' + uniqueSuffix());
    await click(dialog(page), '조회');
    await expect(dialog(page)).toContainText(/없습니다|없어요|0명|없음/);
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    await tab(e, /기본 정보/);
    await click(e, '그룹 삭제');
    await click(dialog(page), '취소');
    await expect(e).toBeVisible();
    const deletedReads: number[] = [];
    page.on('request', (r) => {
      const key = new URL(r.url()).pathname;
      if (r.method() === 'GET' && (key === api + '/' + code || key === api + '/' + code + '/members')) deletedReads.push(1);
    });
    const groupsRefresh = page.waitForResponse((r) => r.request().method() === 'GET' && endpoint(r) === api && r.ok(), {
      timeout: 9000,
    });
    await click(e, '그룹 삭제');
    await waitForAction(page, api + '/' + code, () => click(dialog(page), '그룹 삭제'), 'DELETE');
    await groupsRefresh;
    await expect(choose).toHaveCount(0);
    await ready(page);
    expect(deletedReads).toHaveLength(0);
    expect((await adminApi.get(api + '/' + code)).status()).toBe(404);
  });

  test('두 그룹의 기능별 권한을 비교하고 차이만 표시한다', async ({ adminPage: page }) => {
    await openScreen(page, '/admin/security/authority');
    await click(page, '그룹 비교');
    const box = page.getByRole('region', { name: '그룹 비교' });
    await box.locator('select').nth(0).selectOption('ROLE_ADMIN');
    await box.locator('select').nth(1).selectOption('ROLE_USER');
    await expect(box.getByRole('row').nth(1)).toBeVisible();
    await tab(box, '기능별');
    await expect(box.getByRole('row').nth(2)).toBeVisible();
    const chk = labelled(box, '차이만 보기');
    const first = await box.getByRole('row').count();
    const was = await chk.isChecked();
    await chk.click();
    await expect(chk).toBeChecked({ checked: !was });
    await expect.poll(() => box.getByRole('row').count(), { timeout: 4000 }).not.toBe(first);
  });

  test('사용자 배정과 구성원 목록의 다음 쪽에서 동일한 권한 변경과 이력을 확인한다', async ({
    adminPage: page,
    adminRequest: adminApi,
  }) => {
    const code = 'ROLE_X' + uniqueSuffix().toUpperCase(),
      name = '격리그룹' + code.slice(-5);
    await writeData(adminApi, auth + '/groups', { code, name, description: '배정 검증용' });
    await prepareMemberCandidates(adminApi);
    const person = people[0];
    if (!person) throw new Error('배정할 전용 사용자를 준비하지 못했습니다.');
    const path = auth + '/users/' + person.esntlId + '/groups';
    const orig = await readData(adminApi, path);
    expect(orig.groups).toEqual(['ROLE_USER']);
    await openScreen(page, '/admin/security/authority');
    await click(page, '사용자 배정');
    const l = textbox(page, '사용자 이름·로그인 ID');
    await waitForAction(page, auth + '/users', () => search(l, 'a0' + memberSeed));
    await expect(labelled(page, '사용자 검색 결과').getByRole('button')).toHaveCount(20);
    const results = labelled(page, '사용자 검색 결과');
    const [page2] = await Promise.all([
      page.waitForResponse((r) => endpoint(r) === auth + '/users' && new URL(r.url()).searchParams.get('page') === '2', {
        timeout: 7000,
      }),
      nextPage(page),
    ]);
    const r2 = (await page2.json()).data;
    expect(r2.total).toBe(21);
    await expect(results.getByRole('button')).toHaveCount(1);
    await expect(results).toContainText(r2.list[0].userId);
    await waitForAction(page, auth + '/users', () => search(l, person.userId));
    await expect(results.getByRole('button')).toHaveCount(1);
    await results.getByRole('button').filter({ hasText: person.userId }).click();
    const area = page.getByRole('region', { name: '사용자 권한 그룹 배정' });
    const box = area.getByRole('checkbox', { name: new RegExp(name) });
    await expect(box).not.toBeChecked();
    await box.check();

    await click(area, '메뉴 미리보기');
    await expect(dialog(page)).toContainText(/미리보기/);
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    expect((await readData(adminApi, path)).groups).toEqual(orig.groups);
    await textbox(area, '바꾸는 사유').fill('조회 업무 배정');
    await waitForAction(page, path, () => click(area, '사용자 그룹 저장'), 'PUT');
    expect((await readData(adminApi, path)).groups.sort()).toEqual(['ROLE_USER', code].sort());

    for (const other of people.slice(1)) {
      const path2 = auth + '/users/' + other.esntlId + '/groups',
        snap = await readData(adminApi, path2);
      await writeData(adminApi, path2, { assignments: [...snap.groups, code].map((group: string) => ({ code: group, endYmd: '' })), reason: 'E2E 권한 준비', complete: true, version: snap.version }, 'PUT');
    }
    await openScreen(page, '/admin/security/authority');
    await textbox(page, '그룹 검색').fill(code);
    await page.getByRole('region', { name: '권한 그룹 목록' }).getByRole('button').filter({ hasText: code }).click();
    await tab(page, '구성원');
    const members = labelled(page, '배정된 사용자 목록');
    await expect(members.getByRole('listitem')).toHaveCount(20);
    const last = await readAction(page, /\/members$/, () => nextPage(page));
    expect(last.total).toBe(21);
    await expect(members).toContainText(last.list[0].userId);
    await expect(members.getByRole('listitem')).toHaveCount(1);
    await click(page, '구성원 추가');
    await textbox(dialog(page), '추가할 사용자 이름·로그인 ID').fill(person.userId);
    await click(dialog(page), '조회');
    await expect(dialog(page)).toContainText(person.userId);
    await page.keyboard.press('Escape');

    await click(page.getByRole('navigation', { name: '권한 관리 영역' }), '변경 이력');
    const h = auth + '/history';
    await labelled(page, '그룹 코드').fill(code);
    const hx = await readPage(page, h, () => click(page, '이력 조회'), 1, code);
    expect(hx.total).toBeGreaterThan(20);
    await expect(page.locator('tbody tr').first()).toContainText(code);
    const end = await readPage(page, h, () => nextPage(page), 2, code);
    expect(end.total).toBe(hx.total);
    await expect(page.locator('tbody tr')).toHaveCount(hx.total - 20);
  });

  test('부서 검색으로 명부를 선택하고 새로 조회한 부서와 버전이 일치한다', async ({ adminPage: page, adminRequest: adminApi }) => {
    const name = '격리부서' + uniqueSuffix(),
      id = await writeData(adminApi, sys + '/departments', { ognzNm: name });
    await openScreen(page, '/admin/security/dept-authority');
    const list = labelled(page, '부서 목록');
    await expect(button(list, name)).toBeVisible();
    const field = labelled(page, '부서 검색');
    await field.fill(name + 'X');
    await expect(button(list, name)).toHaveCount(0);
    await field.fill(name);
    await expect(list.getByRole('button')).toHaveCount(1);
    const roster = auth + '/departments/' + id + '/memberships';
    const v = await readAction(page, roster, () => click(list, name));
    expect(v.departmentId).toBe(id);
    await expect(visibleText(page, /전체 구성원 0명/)).toBeVisible();
    const latest = await readAction(page, roster, () => click(page, '새로 조회'));
    expect(latest.version).toBe(v.version);
    await expect(button(list, name)).toHaveAttribute('aria-pressed', 'true');
  });

  test('사용자 분류 그룹의 마지막 쪽에서 수정과 삭제 후 두 그룹만 선택해 삭제한다', async ({
    adminPage: page,
    adminRequest: adminApi,
  }) => {
    const tag = 'RV' + uniqueSuffix().toUpperCase();
    const name = (i: number) => tag + 'N' + String(i).padStart(2, '0');
    for (let i = 0; i < 11; i++) await writeData(adminApi, groups, { groupId: name(i), groupNm: name(i), groupDc: '검증용 그룹' });
    await openScreen(page, '/admin/security/group');
    const find = labelled(page, '분류 그룹 이름');
    const searchResult = await readPage(page, groups, () => search(find, tag), 1, tag);
    expect(searchResult.total).toBe(11);
    await expect(page.locator('tbody tr')).toHaveCount(10);
    const res = await readPage(page, groups, () => nextPage(page), 2, tag);
    expect(res.total).toBe(11);
    await expect(page.locator('tbody tr')).toHaveCount(1);
    const last = res.list[0].groupId;
    await expect(row(page, last)).toBeVisible();
    const re = await readPage(page, groups, () => click(page, '사용자 분류 그룹 목록 새로고침'), 2, tag);
    expect(re.list[0].groupId).toBe(last);

    await click(page, last + ' 그룹 수정');
    await page.locator('#groupNm').fill(last + '수정');
    await waitForAction(page, groups + '/' + last, () => click(dialog(page), '그룹 수정'), 'PUT');
    await expect(button(page, last + '수정 그룹 삭제')).toBeVisible();
    expect((await readData(adminApi, groups + '/' + last)).groupNm).toBe(last + '수정');
    await click(page, last + '수정 그룹 삭제');
    await click(dialog(page), '취소');
    expect((await readData(adminApi, groups + '/' + last)).groupNm).toBe(last + '수정');
    await click(page, last + '수정 그룹 삭제');
    await waitForAction(page, groups + '/' + last, () => click(dialog(page), '삭제'), 'DELETE');
    await expect(page.locator('tbody tr')).toHaveCount(10);
    const remaining = async () =>
      (await readData(adminApi, groups, { searchKeyword: tag, page: 1, size: 20 })).list.map(
        (x: { groupId: string }) => x.groupId,
      ) as string[];
    const before = await remaining();
    expect(before).toHaveLength(10);
    expect(before).not.toContain(last);

    for (const id of before.slice(0, 2)) await row(page, id).getByRole('checkbox').check();
    await click(page, /선택 그룹 삭제/);
    await waitForAction(page, /\/system\/groups/, () => click(dialog(page), '삭제'), 'DELETE');
    await expect(page.locator('tbody tr')).toHaveCount(8);
    expect((await remaining()).sort()).toEqual(before.slice(2).sort());
  });

  test('선택한 두 사용자만 부서 이동과 상태 변경과 일괄 삭제에 반영한다', async ({ adminPage: page, adminRequest: adminApi }) => {
    const tag = uniqueSuffix().slice(0, 5),
      x = await createUser(adminApi, tag + 'a'),
      y = await createUser(adminApi, tag + 'b'),
      z = await createUser(adminApi, tag + 'c'),
      name = '이동부서' + uniqueSuffix(),
      dept = await writeData(adminApi, sys + '/departments', { ognzNm: name });
    const pick = async () => {
      await openScreen(page, '/admin/user/manage');
      await search(page.getByRole('textbox', { name: '사용자 검색', exact: true }), '실측' + tag);
      await expect(row(page, z.userNm)).toBeVisible();
      for (const user of [x, y]) await row(page, user.userNm).getByRole('checkbox').check();
    };
    const load = (member: typeof x) => readData(adminApi, users + '/' + member.userId);
    await pick();
    await click(page, /부서 이동/);
    await dialog(page)
      .getByRole('radio', { name: new RegExp(name) })
      .click();
    await waitForAction(page, '/admin/user/manage', () => click(dialog(page), '부서 이동 실행'), 'POST');
    for (const user of [x, y]) expect((await load(user)).ognzId).toBe(dept);
    expect((await load(z)).ognzId).not.toBe(dept);

    await pick();
    await click(page, /상태 변경/);
    await dialog(page).getByRole('radio', { name: '비활성' }).click();
    await waitForAction(page, '/admin/user/manage', () => click(dialog(page), '상태 일괄 적용'), 'POST');
    for (const user of [x, y]) expect((await load(user)).userSttsCd).toBe('D');
    expect((await load(z)).userSttsCd).toBe('P');

    await pick();
    await click(page, /일괄 삭제/);
    await click(dialog(page), '취소');
    expect((await load(x)).userId).toBe(x.userId);
    await click(page, /일괄 삭제/);
    await waitForAction(page, '/admin/user/manage', () => click(dialog(page), '삭제'), 'POST');
    for (const user of [x, y]) expect((await adminApi.get(users + '/' + user.userId)).status()).toBe(404);
    expect((await load(z)).userId).toBe(z.userId);
  });
});

test('관리자 초기화 후 합성 사용자가 새 비밀번호로 처음 로그인한다', async ({ adminPage: page, adminRequest: adminApi, baseURL }) => {
  await assertIsolatedTarget();
  const x = await createUser(adminApi, uniqueSuffix());
  try {
    await openScreen(page, '/admin/user/manage');
    await search(page.getByRole('textbox', { name: '사용자 검색', exact: true }), x.userId);
    await expect(row(page, x.userNm)).toBeVisible();
    await click(row(page, x.userNm), /상세 열기/);
    await click(page, '비밀번호 초기화');
    const newValue = randomPassword();
    await page.locator('#admin-password-reset-new').fill(newValue);
    await page.locator('#admin-password-reset-confirm').fill(newValue);
    await waitForAction(page, users + '/' + x.userId + '/password', () => click(dialog(page), '비밀번호 초기화'), 'PATCH');
    await expect(page.locator('#admin-password-reset-new')).toHaveCount(0);
    expect((await readData(adminApi, users + '/' + x.userId)).userId).toBe(x.userId);
    if (!baseURL) throw new Error('격리 주소를 확인할 수 없습니다.');
    const ctx = await browserRequest.newContext({ baseURL, ...anonymousCsrfRequestState(baseURL) });
    try {
      const ok = await ctx.post(prefix + '/auth/login', { data: { userId: x.userId, password: newValue } });
      expect(ok.status()).toBe(200);
      expect((await ok.json()).data).toBeTruthy();
    } finally {
      await ctx.dispose();
    }
  } finally {
    expect((await adminApi.delete(users + '/' + x.userId)).ok()).toBeTruthy();
  }
});
