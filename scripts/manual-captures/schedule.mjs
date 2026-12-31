/**
 * 일정(`schedule`) 도메인 매뉴얼 격리 캡처 플러그인(4장: 사용자 4장 — sched-04 는 관리자 권한으로 전사 공유 옵션 노출 촬영).
 */
import {
  CONTEXT_OPTIONS,
  captureShot,
  createApiClient,
  dismissNoticePopups,
  kstYmd,
  loginViaUi,
} from './_shared.mjs';

export const moduleId = 'schedule';

function extractId(res, field) {
  if (typeof res?.data === 'string' || typeof res?.data === 'number') return res.data;
  if (res?.data && res.data[field] !== undefined) return res.data[field];
  return null;
}

async function seedScheduleData(apiUrl, credentials) {
  const api = await createApiClient(apiUrl);
  const adminToken = await api.login(credentials.admin.id, credentials.admin.password);
  const userToken = await api.login(credentials.user.id, credentials.user.password);

  let atchFileSn = null;
  try {
    const up = await api.uploadFile('/files', {
      token: userToken,
      filename: 'schedule-agenda.txt',
      content: '부서 주간 회의 안건 메모입니다.\n',
    });
    atchFileSn = extractId(up, 'atchFileSn');
  } catch {
    atchFileSn = null;
  }

  await api.call('POST', '/schedules', {
    token: userToken,
    body: {
      schdlNm: '주간 업무 정리(개인)',
      schdlBgngYmd: kstYmd(0),
      schdlEndYmd: kstYmd(0),
      schdlPlcNm: '개인 좌석',
      schdlCn: '월간 추진 자료 취합',
      schdlSeCd: '2',
    },
  });
  await api.call('POST', '/schedules', {
    token: userToken,
    body: {
      schdlNm: '부서 주간 회의',
      schdlBgngYmd: kstYmd(0),
      schdlEndYmd: kstYmd(0),
      schdlBgngHm: '1000',
      schdlEndHm: '1100',
      schdlPlcNm: '대회의실',
      schdlCn: '분기 추진 현황 공유 및 안건 검토',
      schdlSeCd: '1',
      ...(atchFileSn ? { atchFileSn } : {}),
    },
  });
  // 달력은 한 달만 보인다. 달 끝에 찍을 때는 앞선 날짜로 넣어 세 일정이 한 화면에 나오게 한다.
  const workshopStart = kstYmd(2).slice(0, 6) === kstYmd(0).slice(0, 6) ? 1 : -2;
  await api.call('POST', '/schedules', {
    token: adminToken,
    body: {
      schdlNm: '전사 보안 교육 워크숍',
      schdlBgngYmd: kstYmd(workshopStart),
      schdlEndYmd: kstYmd(workshopStart + 1),
      schdlPlcNm: '본관 강당',
      schdlCn: '전 직원 대상 정보보안 교육',
      schdlSeCd: '3',
    },
  });
}

export async function run({ apiUrl, webUrl, chromium, credentials, shotsDir }) {
  await seedScheduleData(apiUrl, credentials);
  const manifestShots = [];
  const browser = await chromium.launch({ headless: true });
  const browserVersion = browser.version();
  try {
    // 1~3. 사용자: 캘린더 개요, 상세 모달, 직접 URL 부서 일정 관리
    const userCtx = await browser.newContext(CONTEXT_OPTIONS);
    const userPage = await userCtx.newPage();
    userPage.setDefaultTimeout(20_000);
    await loginViaUi(userPage, webUrl, credentials.user);
    await dismissNoticePopups(userPage);

    await userPage.goto(`${webUrl}/smart-toolkit/schedule`, { waitUntil: 'load' });
    await userPage.getByRole('heading', { level: 1, name: '일정', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    await userPage.getByText('부서 주간 회의').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'sched-01-calendar-overview',
      file: 'sched-01-calendar-overview.png',
      caption: '일정 월간 캘린더 화면',
      audience: 'user',
      route: '/smart-toolkit/schedule',
      expectRoute: { pathname: '/smart-toolkit/schedule', heading: '일정' },
      fullPage: true,
      badges: [
        { num: '①', locator: userPage.getByRole('tablist', { name: '업무 영역 선택', exact: true }) },
        { num: '②', locator: userPage.getByRole('button', { name: '일정 등록', exact: true }), anchor: 'top-right' },
        { num: '③', locator: userPage.getByRole('group', { name: '내 일정과 함께 보기', exact: true }) },
        { num: '④', locator: userPage.getByRole('grid').first() },
        { num: '⑤', locator: userPage.getByRole('table', { name: '일정 목록' }).first() },
      ],
    });

    await userPage.getByRole('button', { name: /부서 주간 회의 일정 상세 보기/ }).first().click();
    const detailDlg = userPage.getByRole('dialog', { name: '부서 주간 회의' });
    await detailDlg.waitFor({ state: 'visible', timeout: 10_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'sched-03-detail-modal',
      file: 'sched-03-detail-modal.png',
      caption: '일정 상세 정보 모달',
      audience: 'user',
      route: '/smart-toolkit/schedule',
      expectRoute: { pathname: '/smart-toolkit/schedule', dialog: true },
      badges: [],
    });
    await detailDlg.getByRole('button', { name: '닫기', exact: true }).first().click();

    await userPage.goto(`${webUrl}/smart-toolkit/schedule/dept`, { waitUntil: 'load' });
    await userPage.getByRole('heading', { level: 1, name: '부서 일정 관리', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    await userPage.getByText('부서 주간 회의').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'sched-05-dept-list',
      file: 'sched-05-dept-list.png',
      caption: '부서 일정 관리 화면(/smart-toolkit/schedule/dept)',
      audience: 'user',
      route: '/smart-toolkit/schedule/dept',
      expectRoute: { pathname: '/smart-toolkit/schedule/dept', heading: '부서 일정 관리' },
      fullPage: true,
      badges: [],
    });
    await userCtx.close();

    // 4. 관리자 권한으로 전사 공유 옵션 포함 일정 등록 모달 촬영 (user 매뉴얼 인용 -> audience: 'user')
    const adminCtx = await browser.newContext(CONTEXT_OPTIONS);
    const adminPage = await adminCtx.newPage();
    adminPage.setDefaultTimeout(20_000);
    await loginViaUi(adminPage, webUrl, credentials.admin);
    await dismissNoticePopups(adminPage);

    await adminPage.goto(`${webUrl}/smart-toolkit/schedule`, { waitUntil: 'load' });
    await adminPage.getByRole('button', { name: '일정 등록', exact: true }).click();
    const createDlg = adminPage.getByRole('dialog').last();
    await createDlg.waitFor({ state: 'visible', timeout: 10_000 });
    await createDlg.getByText('전사 일정으로 공유').first().waitFor({ state: 'visible', timeout: 10_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'sched-04-create-modal-admin',
      file: 'sched-04-create-modal-admin.png',
      caption: '일정 등록 모달(전사 공유 옵션 포함, 관리자 뷰)',
      audience: 'user',
      route: '/smart-toolkit/schedule',
      expectRoute: { pathname: '/smart-toolkit/schedule', dialog: true },
      badges: [],
    });
    await adminCtx.close();
  } finally {
    await browser.close();
  }
  return { manifestShots, browserVersion };
}
