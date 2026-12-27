import { assertIsolatedTarget } from '../../../scripts/e2e-isolation.mjs';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, test } from '../fixtures/browser-test';
test.describe('Admin System (Core Management)', () => {
    test.use({ storageState: 'playwright/.auth/admin.json' });
    test.describe('Advanced Operations & Analytics', () => {
        test('Event Operations: Full Event Lifecycle', async ({ opsDetailPage, page, adminRequest }) => {
            const events = '/api/v1/admin/operation/events';
            const eventName = `E2E Event ${Math.random().toString(36).substring(7)}`;
            const description = 'Automated E2E Test Event Description';
            await opsDetailPage.goto();
            // 1. Create Event
            const created = page.waitForResponse(response => new URL(response.url()).pathname === events
                && response.request().method() === 'POST');
            await opsDetailPage.createEvent({
                name: eventName,
                desc: description,
                capacity: 100,
                startDate: '2026-05-01',
                endDate: '2026-05-03'
            });
            const createResponse = await created;
            expect(createResponse.status()).toBe(201);
            const eventId = (await createResponse.json() as { data: number }).data;
            const detail = await adminRequest.get(`${events}/${eventId}`);
            expect(detail.status()).toBe(200);
            // [2026-10-19] 행사 승인 흐름이 없어 승인 여부·승인일을 계약에서 걷었다 — 응답이 대기 상태를 말하지 않는다.
            const detailData = (await detail.json()).data;
            expect(detailData).not.toHaveProperty('evntAprvYn');
            expect(detailData).not.toHaveProperty('evntAprvYmd');
            // 화면에 넣은 값이 그대로 저장된다 — 날짜 입력(YYYY-MM-DD)은 저장형(YYYYMMDD)으로 바뀌고, 행사 연도는 시작일의 연도다.
            const registered = {
                evntNm: eventName,
                bizYr: '2026',
                evntCn: description,
                evntBgngYmd: '20260501',
                evntEndYmd: '20260503',
                evntUseCnt: 100,
            };
            expect(detailData).toMatchObject(registered);
            await opsDetailPage.searchEvents(eventName);
            await page.getByRole('button', { name: `${eventName} 수정`, exact: true }).click();
            const dialog = page.getByRole('dialog');
            await expect(dialog.getByLabel('행사 명칭', { exact: true })).toHaveValue(eventName);
            await expect(dialog.getByLabel(/승인/)).toHaveCount(0);
            const corrected = `${eventName} corrected`;
            await dialog.getByLabel('행사 명칭', { exact: true }).fill(corrected);
            const updated = page.waitForResponse(response => new URL(response.url()).pathname === `${events}/${eventId}`
                && response.request().method() === 'PUT');
            await dialog.getByRole('button', { name: '변경 사항 저장', exact: true }).click();
            expect((await updated).status()).toBe(200);
            const saved = await adminRequest.get(`${events}/${eventId}`);
            const savedData = (await saved.json()).data;
            // 수정은 행 전체를 바꾼다 — 이름만 고쳐도 나머지 값은 등록한 값 그대로다.
            expect(savedData).toMatchObject({ ...registered, evntNm: corrected });
            expect(savedData).not.toHaveProperty('evntAprvYn');
            await opsDetailPage.deleteEvent(corrected);
            // 알림만으로는 서버가 행을 남긴 삭제도 통과한다 — 상세를 다시 읽고, 목록에서도 빠졌는지 본다.
            expect((await adminRequest.get(`${events}/${eventId}`)).status(), '삭제한 행사 상세').toBe(404);
            await expect(page.getByRole('button', { name: `${corrected} 수정`, exact: true })).toHaveCount(0);
        });
    });
});

test.describe('행사 목록과 신청 결과', () => {
  test.beforeEach(async () => {
    await assertIsolatedTarget();
  });
  const root = '/api/v1/admin/operation/events';
  const day = (n: number) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' })
      .format(new Date(Date.now() + 86400000 * n))
      .replace(/-/g, '');
  async function create(admin: APIRequestContext, name: string, n: number) {
    const r = await admin.post(root, {
      data: {
        evntNm: name,
        evntCn: '격리 검증용 행사',
        bizYr: day(2).slice(0, 4),
        evntBgngYmd: day(2),
        evntEndYmd: day(2),
        evntUseCnt: 1,
        pscpNope: n,
        aplyDdlnYmd: day(1),
      },
    });
    expect(r.status()).toBe(201);
    return (await r.json()).data as number;
  }
  async function list(admin: APIRequestContext, id: number) {
    const r = await admin.get(root + '/' + id + '/applications?size=100');
    expect(r.ok()).toBe(true);
    return (await r.json()).data.list as Array<{ evntAplySn: number; aplySttsCd: string; version: number }>;
  }
  async function cleanup(admin: APIRequestContext, id: number) {
    for (const a of await list(admin, id)) {
      if (['APPLIED', 'APPROVED'].includes(a.aplySttsCd))
        expect(
          (
            await admin.put(root + '/' + id + '/applications/' + a.evntAplySn + '/rejection', { data: { version: a.version } })
          ).ok(),
        ).toBe(true);
    }
    const detail = await admin.get(root + '/' + id);
    expect(detail.ok()).toBe(true);
    const version = (await detail.json()).data.version;
    expect((await admin.delete(root + '/' + id, { params: { version } })).ok()).toBe(true);
  }
  async function openPanel(page: Page, name: string) {
    await page.goto('/admin/operation/events');
    await page.getByRole('textbox', { name: '행사 명칭 · 상세 내용', exact: true }).fill(name);
    await page.getByRole('button', { name: '조회', exact: true }).click();
    await page.getByRole('button', { name: name + ' 신청자', exact: true }).click();
    const region = page.getByRole('dialog').getByRole('region', { name: name + ' 신청자' });
    await expect(region).toContainText('승인 대기');
    return region;
  }
  test('행사 검색 결과의 두 번째 쪽에서 다른 제목을 검색하면 첫 쪽 한 건으로 돌아온다', async ({
    adminPage: page,
    adminRequest: admin,
  }) => {
    const marker = '회차' + Date.now();
    const ids: number[] = [];
    try {
      for (let k = 0; k < 11; k++) ids.push(await create(admin, marker + ' 건' + k, 1));
      await page.goto('/admin/operation/events');
      const field = page.getByRole('textbox', { name: '행사 명칭 · 상세 내용', exact: true });
      const search = page.getByRole('button', { name: '조회', exact: true });
      await field.fill(marker);
      await search.click();
      const buttons = page.getByRole('button', { name: new RegExp(marker + ' 건[0-9]+ 수정$') });
      await expect(buttons).toHaveCount(10);
      const next = page.getByRole('button', { name: /^다음 페이지/ });
      const [second] = await Promise.all([
        page.waitForResponse((r) => new URL(r.url()).pathname === root && new URL(r.url()).searchParams.get('page') === '2'),
        next.click(),
      ]);
      expect(second.ok()).toBe(true);
      await expect(buttons).toHaveCount(1);
      const item = (await second.json()).data.list[0];
      expect(ids).toContain(item.evntSn);
      await expect(page.getByRole('button', { name: item.evntNm + ' 수정', exact: true })).toBeVisible();
      await field.fill(marker + ' 건8');
      const [reset] = await Promise.all([
        page.waitForResponse(
          (r) => {
            const u = new URL(r.url());
            return u.pathname === root && u.searchParams.get('page') === '1' && u.searchParams.get('searchWrd') === marker + ' 건8';
          },
          { timeout: 18000 },
        ),
        search.click(),
      ]);
      expect(reset.ok()).toBe(true);
      const data = (await reset.json()).data;
      expect(data.total).toBe(1);
      expect(data.list[0].evntSn).toBe(ids[8]);
      await expect(page.getByRole('button', { name: marker + ' 건8 수정', exact: true })).toBeVisible();
      await expect(next).toHaveCount(0);
    } finally {
      for (const id of ids) await cleanup(admin, id);
    }
  });
  test('승인 대기 신청을 반려하면 신청자 화면과 알림에 결과가 반영된다', async ({
    adminPage,
    userPage,
    adminRequest,
    userRequest,
  }) => {
    await rejectApplication(adminPage, userPage, adminRequest, userRequest, false);
  });
  test('승인한 신청을 반려한 뒤 이전 버전으로는 다시 승인할 수 없다', async ({
    adminPage,
    userPage,
    adminRequest,
    userRequest,
  }) => {
    await rejectApplication(adminPage, userPage, adminRequest, userRequest, true);
  });
  async function rejectApplication(ap: Page, up: Page, admin: APIRequestContext, user: APIRequestContext, approved: boolean) {
    const name = '종단 행사 ' + Date.now();
    const id = await create(admin, name, 1);
    const notices = async (client: APIRequestContext) => {
      const res = await client.get('/api/v1/notifications', { params: { page: 1, size: 50 } });
      expect(res.ok()).toBe(true);
      return (await res.json()).data.list
        .filter((n: { notiCn?: string }) => n.notiCn?.includes(name))
        .map((n: { notiTtlNm: string }) => n.notiTtlNm);
    };
    try {
      const apply = '/api/v1/events/' + id + '/applications';
      await up.goto('/events');
      const card = up.getByRole('listitem', { name, exact: true });
      await card.getByRole('button', { name: name + ' 참가 신청', exact: true }).click();
      await expect(card).toContainText('승인 대기');
      const initial = await list(admin, id);
      expect(initial).toHaveLength(1);
      expect(initial[0]!.aplySttsCd).toBe('APPLIED');
      const base = root + '/' + id + '/applications/' + initial[0]!.evntAplySn;
      const old = { data: { version: initial[0]!.version } };
      await test.step('일반 참여자는 상태를 변경할 수 없다', async () => {
        for (const op of ['approval', 'rejection']) expect((await user.put(base + '/' + op, old)).status()).toBe(403);
        expect(await list(admin, id)).toEqual(initial);
        expect(await notices(user)).toHaveLength(0);
      });
      const panel = await openPanel(ap, name);
      if (approved) {
        await panel.getByRole('list').getByRole('button', { name: /승인$/ }).click();
        await expect.poll(async () => (await list(admin, id))[0]?.aplySttsCd).toBe('APPROVED');
        await expect(panel.getByRole('list').getByRole('button', { name: /승인$/ })).toHaveCount(0);
      }
      const reject = panel.getByRole('list').getByRole('button', { name: /반려$/ });
      await reject.focus();
      await expect(reject).toBeFocused();
      await reject.press('Enter');
      const confirm = ap.getByRole('button', { name: '반려', exact: true });
      await expect(confirm).toBeVisible();
      const [r] = await Promise.all([
        ap.waitForResponse((v) => new URL(v.url()).pathname === base + '/rejection' && v.request().method() === 'PUT'),
        confirm.click(),
      ]);
      expect(r.ok()).toBe(true);
      const rejected = await list(admin, id);
      expect(rejected).toHaveLength(1);
      expect(rejected[0]!.aplySttsCd).toBe('REJECTED');
      expect(rejected[0]!.version).toBeGreaterThan(initial[0]!.version);
      await test.step('이전 버전의 변경은 거절한다', async () => {
        expect((await admin.put(base + '/approval', old)).status()).toBe(409);
        expect(await list(admin, id)).toEqual(rejected);
      });
      await up.reload();
      await expect(card.getByText('반려', { exact: true })).toBeVisible();
      await expect(card).toContainText('반려된 신청입니다');
      await expect(card.getByRole('button', { name: /참가 신청$/ })).toHaveCount(0);
      expect((await user.post(apply)).status()).toBe(409);
      expect(await list(admin, id)).toEqual(rejected);
      const expected = ['행사 참가 신청이 반려되었습니다'];
      if (approved) expected.push('행사 참가 신청이 승인되었습니다');
      await expect.poll(async () => (await notices(user)).sort()).toEqual(expected.sort());
      expect(await notices(admin)).toHaveLength(0);
    } finally {
      await cleanup(admin, id);
    }
  }
});
