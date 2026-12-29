/**
 * 회의실·차량 예약(`reservation`) 도메인 매뉴얼 격리 캡처 플러그인.
 */
import { createApiClient, kstYmd, withCapturePage } from './_shared.mjs';

export const moduleId = 'reservation';

const dashed = (ymd) => `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6)}`;

async function seed(apiUrl, credentials, day) {
  const api = await createApiClient(apiUrl);
  const admin = await api.login(credentials.admin.id, credentials.admin.password);
  const resource = async (rsrcSeCd, rsrcNm, rsrcPstnNm, actcNope) => (await api.call('POST', '/admin/operation/resources', {
    token: admin, body: { rsrcSeCd, rsrcNm, rsrcPstnNm, actcNope, rsrcExpln: '', useYn: 'Y' },
  })).data;
  const small = await resource('ROOM', '소회의실', '본관 3층', 8);
  const large = await resource('ROOM', '대회의실', '본관 5층', 40);
  const car = await resource('VHCL', '업무용 승용차 1호', '지하 1층 주차장', 5);
  const user = await api.login(credentials.user.id, credentials.user.password);
  const book = (token, rsrcSn, rsvtNm, from, to) => api.call('POST', '/reservations', {
    token, body: { rsrcSn, rsvtNm, rsvtBgngDt: `${day}T${from}:00`, rsvtEndDt: `${day}T${to}:00` },
  });
  await book(user, small, '주간 업무 회의', '10:00', '11:00');
  await book(admin, small, '사업 설명회 준비', '14:00', '16:00');
  await book(admin, large, '전 직원 교육', '09:00', '12:00');
  await book(user, car, '현장 점검 출장', '13:00', '17:00');
}

export async function run({ credentials, ...context }) {
  // 지난 시각은 예약할 수 없으므로 언제 찍어도 되는 다음 날로 채운다.
  const day = dashed(kstYmd(1));
  await seed(context.apiUrl, credentials, day);
  const manifestShots = [];
  await withCapturePage({ ...context, manifestShots, credentials: credentials.user, audience: 'user' }, async ({ page, open, shoot }) => {
    await open('/reservations', '회의실·차량 예약');
    const date = page.getByLabel('조회할 날짜', { exact: true });
    // 화면이 반응하기 전에 넣은 날짜는 버려진다.
    await page.waitForFunction((input) => Object.keys(input).some((key) => key.startsWith('__reactProps')), await date.elementHandle());
    await date.fill(day);
    // 넓은 화면의 예약 막대는 목록 밖으로 띄워 그려 목록 자체는 높이가 0이다. 막대로 기다린다.
    await page.getByText('주간 업무 회의').first().waitFor();
    await shoot('reservation-timetable', '회의실·차량 시간표 화면', '/reservations');

    await page.getByRole('button', { name: '예약', exact: true }).first().click();
    await page.getByRole('dialog').last().waitFor();
    await shoot('reservation-form', '예약 창', '/reservations', { fullPage: false });

    await open('/reservations/mine', '내 예약');
    await page.getByRole('row').filter({ hasText: '주간 업무 회의' }).waitFor();
    await shoot('reservation-mine', '내 예약 화면', '/reservations/mine');
  });
  const browserVersion = await withCapturePage({ ...context, manifestShots, credentials: credentials.admin, audience: 'admin' }, async ({ page, open, shoot }) => {
    await open('/admin/operation/resources', '예약 자원 관리');
    await page.getByRole('row').filter({ hasText: '소회의실' }).waitFor();
    await shoot('reservation-admin-resources', '예약 자원 관리 화면', '/admin/operation/resources');
  });
  return { manifestShots, browserVersion };
}
