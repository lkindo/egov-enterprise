import { expect, test } from '../fixtures/browser-test';
import { anonymousCsrfRequestState } from '../fixtures/csrf';
import { buildSpecScope } from '../fixtures/error-detector';
import { waitForHydration } from '../fixtures/hydration';
import { createVisualAdmin } from '../fixtures/visual-admin';
import { screenDate } from '../helpers/screen-date';
import { createOperator } from '../helpers/screen-operator';

const RESERVATION_API = '/api/v1/reservations';
const RESOURCE_API = '/api/v1/admin/operation/resources';
const RESPONSE_WAIT = { timeout: 20_000 };

test.describe('회의실·차량 예약', () => {
  test.use({ storageState: 'playwright/.auth/admin.json', viewport: { width: 1440, height: 1000 } });

  test('관리자가 등록한 회의실을 예약하고, 겹친 시간은 거절되며, 담당자의 취소 사유가 예약자에게 전해진다', async ({ page, consoleGuard, adminRequest, actorPage, baseURL, playwright }, info) => {
    consoleGuard.expectErrors([{
      id: 'E2E-RESERVATION-OVERLAP',
      specScope: buildSpecScope(info.file, info.title),
      channel: 'response',
      urlPattern: /\/api\/v1\/reservations(?:\?|$)/,
      messagePattern: null,
      method: 'POST',
      status: 409,
      minOccurrences: 1,
      maxOccurrences: 1,
      reason: '이미 예약된 시간과 겹치는 예약이 거절되는지 확인한다.',
      expiresAt: '2027-06-30',
    }]);
    const room = `E2E24_회의실_${Date.now()}`;
    const memberRequest = await playwright.request.newContext({ baseURL, ...anonymousCsrfRequestState(baseURL) });
    const member = await createVisualAdmin(memberRequest, baseURL!, { group: 'ROLE_USER' });
    const operator = await createOperator(adminRequest, baseURL!, '/reservations');
    const { page: memberPage } = await actorPage({ storageState: member.storageState });
    const { page: operatorPage } = await actorPage({ storageState: operator.storageState });
    let rsrcSn = 0;
    try {
      // 관리자 — 회의실을 등록한다.
      await page.goto('/admin/operation/resources');
      const register = page.getByRole('button', { name: '예약 자원 등록', exact: true });
      await waitForHydration(register);
      await register.click();
      const resourceDialog = page.getByRole('dialog', { name: '예약 자원 등록', exact: true });
      await resourceDialog.getByLabel(/^이름/).fill(room);
      await resourceDialog.getByLabel(/^위치/).fill('본관 3층');
      await resourceDialog.getByLabel(/^수용 인원/).fill('12');
      const [registered] = await Promise.all([
        page.waitForResponse((response) => new URL(response.url()).pathname === RESOURCE_API && response.request().method() === 'POST', RESPONSE_WAIT),
        resourceDialog.getByRole('button', { name: '등록', exact: true }).click(),
      ]);
      expect(registered.status(), '회의실 등록이 성공해야 한다').toBe(201);
      rsrcSn = (await registered.json()).data as number;
      await expect(page.getByRole('cell', { name: room, exact: true })).toBeVisible();
      await page.getByRole('button', { name: `${room} 수정`, exact: true }).click();
      const editResource = page.getByRole('dialog', { name: '예약 자원 수정', exact: true });
      await expect(editResource.getByLabel(/^구분/)).toBeDisabled();
      await editResource.getByLabel(/^위치/).fill('본관 4층');
      const [edited] = await Promise.all([
        page.waitForResponse((response) => new URL(response.url()).pathname === `${RESOURCE_API}/${rsrcSn}` && response.request().method() === 'PUT', RESPONSE_WAIT),
        editResource.getByRole('button', { name: '수정 저장', exact: true }).click(),
      ]);
      expect(edited.status(), '위치를 고친 저장이 성공해야 한다').toBe(200);
      await expect(page.getByRole('cell', { name: '본관 4층', exact: true })).toBeVisible();

      // 사용자 — 내일 시간표에서 그 회의실을 10시부터 11시 30분까지 예약한다.
      await memberPage.goto('/reservations');
      const day = memberPage.getByLabel('조회할 날짜', { exact: true });
      await waitForHydration(day);
      await day.fill(screenDate(1));
      const row = (target: typeof page) => target.getByRole('listitem', { name: room, exact: true });
      await row(memberPage).getByRole('button', { name: `${room} 예약`, exact: true }).click();
      const bookingDialog = memberPage.getByRole('dialog', { name: '예약', exact: true });
      await expect(bookingDialog.getByLabel(/^회의실·차량/)).toHaveValue(String(rsrcSn));
      await expect(bookingDialog.getByText('시작일에 다른 예약이 없습니다.', { exact: true })).toBeVisible();
      await bookingDialog.getByLabel(/^시작 시각/).fill('10:00');
      await bookingDialog.getByLabel(/^종료 시각/).fill('11:30');
      await bookingDialog.getByLabel(/^사용 목적/).fill('분기 점검 회의');
      const [booked] = await Promise.all([
        memberPage.waitForResponse((response) => new URL(response.url()).pathname === RESERVATION_API && response.request().method() === 'POST', RESPONSE_WAIT),
        bookingDialog.getByRole('button', { name: '예약하기', exact: true }).click(),
      ]);
      expect(booked.status(), '예약이 성공해야 한다').toBe(201);
      const rsvtSn = (await booked.json()).data as number;
      await row(memberPage).getByRole('button', { name: '10:00~11:30 내 예약 · 분기 점검 회의', exact: true }).click();

      // 예약자가 끝나는 시각을 늦춘다. 자기 예약과는 겹치지 않는다.
      await memberPage.getByRole('dialog', { name: '회의실 예약', exact: true }).getByRole('button', { name: '변경', exact: true }).click();
      const changing = memberPage.getByRole('dialog', { name: '예약 변경', exact: true });
      await expect(changing.getByText('시작일에 다른 예약이 없습니다.', { exact: true })).toBeVisible();
      await changing.getByLabel(/^종료 시각/).fill('12:00');
      const [changed] = await Promise.all([
        memberPage.waitForResponse((response) => new URL(response.url()).pathname === `${RESERVATION_API}/${rsvtSn}` && response.request().method() === 'PUT', RESPONSE_WAIT),
        changing.getByRole('button', { name: '변경 저장', exact: true }).click(),
      ]);
      expect(changed.status(), '예약자의 변경이 성공해야 한다').toBe(200);
      await expect(row(memberPage).getByRole('button', { name: '10:00~12:00 내 예약 · 분기 점검 회의', exact: true })).toBeVisible();

      // 겹친 시간은 거절되고 이유가 보인다. 권한이 없는 사람에게는 예약된 시간만 보인다.
      await page.goto('/reservations');
      const adminDay = page.getByLabel('조회할 날짜', { exact: true });
      await waitForHydration(adminDay);
      await adminDay.fill(screenDate(1));
      await expect(row(page).getByRole('list', { name: `${room} 예약`, exact: true }).getByRole('listitem')).toHaveText('10:00~12:00 예약됨');
      expect((await adminRequest.get(`${RESERVATION_API}/${rsvtSn}`)).status(), '전체 조회 권한이 없으면 없는 예약과 같다').toBe(404);
      await row(page).getByRole('button', { name: `${room} 예약`, exact: true }).click();
      const overlapping = page.getByRole('dialog', { name: '예약', exact: true });
      await expect(overlapping.getByText('시작일에 이미 예약된 시간: 10:00~12:00', { exact: true })).toBeVisible();
      await overlapping.getByLabel(/^시작 시각/).fill('11:00');
      await overlapping.getByLabel(/^종료 시각/).fill('13:00');
      await overlapping.getByLabel(/^사용 목적/).fill('겹친 회의');
      const [refused] = await Promise.all([
        page.waitForResponse((response) => new URL(response.url()).pathname === RESERVATION_API && response.request().method() === 'POST', RESPONSE_WAIT),
        overlapping.getByRole('button', { name: '예약하기', exact: true }).click(),
      ]);
      expect(refused.status()).toBe(409);
      await expect(page.getByText('그 시간에 다른 예약이 있습니다. 비어 있는 시간을 골라 주세요.', { exact: true })).toBeVisible();
      await expect(overlapping, '거절돼도 입력한 창은 남는다').toBeVisible();

      // 담당자 — 예약자와 목적을 보고 사유를 적어 취소한다.
      await operatorPage.goto('/reservations');
      const operatorDay = operatorPage.getByLabel('조회할 날짜', { exact: true });
      await waitForHydration(operatorDay);
      await operatorDay.fill(screenDate(1));
      await row(operatorPage).getByRole('button', { name: /^10:00~12:00 최고관리자.* · 분기 점검 회의$/ }).click();
      const detail = operatorPage.getByRole('dialog', { name: '회의실 예약', exact: true });
      await detail.getByRole('button', { name: '예약 취소', exact: true }).click();
      const cancelling = operatorPage.getByRole('dialog', { name: '예약 취소', exact: true });
      await cancelling.getByLabel(/^취소 사유/).fill('냉방 공사');
      const [cancelled] = await Promise.all([
        operatorPage.waitForResponse((response) => new URL(response.url()).pathname === `${RESERVATION_API}/${rsvtSn}/cancel`, RESPONSE_WAIT),
        cancelling.getByRole('button', { name: '예약 취소', exact: true }).click(),
      ]);
      expect(cancelled.status(), '담당자의 취소가 성공해야 한다').toBe(200);
      await expect(row(operatorPage).getByText('이날 예약이 없습니다.', { exact: true })).toBeVisible();

      // 예약자 — 알림을 열면 내 예약이 뜨고 사유를 볼 수 있다.
      await memberPage.goto('/admin/notifications');
      const notice = memberPage.getByRole('button', { name: '예약이 취소되었습니다 열기' });
      await waitForHydration(notice);
      await notice.click();
      await expect(memberPage).toHaveURL(/\/reservations\/mine$/, { timeout: 30_000 });
      const mine = memberPage.getByRole('row').filter({ hasText: room });
      await expect(mine).toContainText('취소됨');
      await mine.getByRole('button', { name: /상세$/ }).click();
      await expect(memberPage.getByRole('dialog', { name: '회의실 예약', exact: true }).getByText('냉방 공사', { exact: true })).toBeVisible();
    }
    finally {
      try {
        for (const target of [page, memberPage, operatorPage]) await target.goto('about:blank');
        if (rsrcSn) {
          // 자원은 지우는 기능이 없다. 다른 시험의 시간표에 나오지 않게 사용하지 않음으로 바꾼다.
          const listed = await adminRequest.get(RESOURCE_API, { params: { rsrcNm: room } });
          const { version } = (await listed.json()).data.list[0] as { version: number };
          const closed = await adminRequest.put(`${RESOURCE_API}/${rsrcSn}`, { data: { rsrcSeCd: 'ROOM', rsrcNm: room, useYn: 'N', version } });
          expect(closed.status(), '이 시험이 만든 회의실을 닫는다').toBe(200);
        }
      }
      finally {
        try { await operator.dispose(); }
        finally {
          try { await member.dispose(); }
          finally { await memberRequest.dispose(); }
        }
      }
    }
  });
});
