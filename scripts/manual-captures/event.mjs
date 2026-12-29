/**
 * 행사·외부인사(`event`) 도메인 매뉴얼 격리 캡처 플러그인(7장: 사용자 2장 + 관리자 5장).
 */
import {
  CONTEXT_OPTIONS,
  captureShot,
  createApiClient,
  dismissNoticePopups,
  fail,
  kstYmd,
  loginViaUi,
  pause,
} from './_shared.mjs';

export const moduleId = 'event';

function extractId(res, field) {
  if (typeof res?.data === 'string' || typeof res?.data === 'number') return res.data;
  if (res?.data && res.data[field] !== undefined) return res.data[field];
  return null;
}

async function seedEventData(apiUrl, credentials) {
  const api = await createApiClient(apiUrl);
  const adminToken = await api.login(credentials.admin.id, credentials.admin.password);
  const userToken = await api.login(credentials.user.id, credentials.user.password);

  const e1 = extractId(await api.call('POST', '/admin/operation/events', {
    token: adminToken,
    body: {
      evntNm: '2026 공공데이터 활용 워크숍',
      evntCn: '부서별 공공데이터 개방 사례를 공유하고 실습을 진행합니다.',
      bizYr: kstYmd(7).slice(0, 4),
      evntBgngYmd: kstYmd(7),
      evntEndYmd: kstYmd(8),
      evntUseCnt: 30,
      pscpNope: 2,
      aplyDdlnYmd: kstYmd(3),
      picNm: '운영지원팀 김담당',
      prepMttr: '개인 노트북 지참',
      evntTypeCd: 'EVT01',
    },
  }), 'evntSn');

  const e2 = extractId(await api.call('POST', '/admin/operation/events', {
    token: adminToken,
    body: {
      evntNm: '상반기 보안 인식 개선 세미나',
      evntCn: '전 직원 대상 정원 무제한 오픈 세미나입니다.',
      bizYr: kstYmd(10).slice(0, 4),
      evntBgngYmd: kstYmd(10),
      evntEndYmd: kstYmd(10),
      evntUseCnt: 100,
      aplyDdlnYmd: kstYmd(5),
      picNm: '보안팀 박담당',
      evntTypeCd: 'EVT01',
    },
  }), 'evntSn');

  await api.call('POST', '/admin/operation/events', {
    token: adminToken,
    body: {
      evntNm: '내부 운영진 사전 간담회(비노출)',
      evntCn: '신청 마감일 미지정 내부 전용 행사입니다.',
      bizYr: kstYmd(12).slice(0, 4),
      evntBgngYmd: kstYmd(12),
      evntEndYmd: kstYmd(12),
      evntUseCnt: 10,
      evntTypeCd: 'EVT01',
    },
  });

  if (!e1 || !e2) throw fail('행사 시드 ID 를 받지 못했습니다.');

  // TEST1 신청 2건: e1 승인 대기, e2 승인 완료
  await api.call('POST', `/events/${e1}/applications`, { token: userToken });
  const app2 = (await api.call('POST', `/events/${e2}/applications`, { token: userToken }))?.data;
  if (app2?.evntAplySn !== undefined) {
    await api.call('PUT', `/admin/operation/events/${e2}/applications/${app2.evntAplySn}/approval`, {
      token: adminToken,
      body: { version: app2.version ?? 0 },
    }).catch(() => null);
  }

  // 외부인사 2명 등록
  await api.call('POST', '/admin/operation/external-hr', {
    token: adminToken,
    body: {
      evntSn: e1,
      otsdHrId: 'HR-2026-001',
      otsdHrNm: '홍길동',
      ogdpInstNm: '한국인재개발원',
      areaNo: '02',
      mdTelno: '1234',
      endTelno: '5678',
      emlAddr: 'hong@example.com',
      brdtYmd: '19900101',
    },
  });
  await api.call('POST', '/admin/operation/external-hr', {
    token: adminToken,
    body: {
      evntSn: e1,
      otsdHrId: 'HR-2026-002',
      otsdHrNm: '김서윤',
      ogdpInstNm: '디지털정부지원단',
      areaNo: '02',
      mdTelno: '9876',
      endTelno: '5432',
      emlAddr: 'seoyun@example.com',
      brdtYmd: '19880512',
    },
  });
  return { e1 };
}

export async function run({ apiUrl, webUrl, chromium, credentials, shotsDir }) {
  await seedEventData(apiUrl, credentials);
  const manifestShots = [];
  const browser = await chromium.launch({ headless: true });
  const browserVersion = browser.version();
  try {
    // 1~2. 사용자: 행사 참가 목록, 취소 확인 모달
    const userCtx = await browser.newContext(CONTEXT_OPTIONS);
    const userPage = await userCtx.newPage();
    userPage.setDefaultTimeout(20_000);
    await loginViaUi(userPage, webUrl, credentials.user);
    await dismissNoticePopups(userPage);

    await userPage.goto(`${webUrl}/events`, { waitUntil: 'load' });
    await userPage.getByRole('heading', { level: 1, name: '행사 참가', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    await userPage.getByText('2026 공공데이터 활용 워크숍').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'evt-user-list',
      file: 'evt-user-list.png',
      caption: '행사 참가 카드 목록 화면',
      audience: 'user',
      route: '/events',
      expectRoute: { pathname: '/events', heading: '행사 참가' },
      fullPage: true,
      badges: [
        { num: '①', locator: userPage.getByRole('group', { name: '행사 범위', exact: true }) },
        { num: '②', locator: userPage.getByRole('heading', { name: '2026 공공데이터 활용 워크숍' }) },
        { num: '③', locator: userPage.getByRole('list', { name: '행사 목록' }).getByText('내 신청', { exact: true }).first() },
        { num: '④', locator: userPage.getByRole('button', { name: /신청 취소/ }).first(), anchor: 'top-right' },
      ],
    });

    await userPage.getByRole('button', { name: /신청 취소/ }).first().click();
    const cancelDlg = userPage.getByRole('dialog').last();
    await cancelDlg.waitFor({ state: 'visible', timeout: 10_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'evt-user-cancel-confirm',
      file: 'evt-user-cancel-confirm.png',
      caption: '행사 참가 신청 취소 확인 모달',
      audience: 'user',
      route: '/events',
      expectRoute: { pathname: '/events', dialog: true },
      badges: [],
    });
    await cancelDlg.getByRole('button', { name: '그대로 두기', exact: true }).click();
    await userCtx.close();

    // 3~7. 관리자: 행사 목록/등록 모달/신청자 모달, 외부인사 목록/수정 모달
    const adminCtx = await browser.newContext(CONTEXT_OPTIONS);
    const adminPage = await adminCtx.newPage();
    adminPage.setDefaultTimeout(20_000);
    await loginViaUi(adminPage, webUrl, credentials.admin);
    await dismissNoticePopups(adminPage);

    await adminPage.goto(`${webUrl}/admin/operation/events`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '행사 운영 센터', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const evtTable = adminPage.getByRole('table', { name: '행사 목록' });
    await evtTable.getByText('2026 공공데이터 활용 워크숍').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'evt-admin-list',
      file: 'evt-admin-list.png',
      caption: '행사 운영 센터 목록 화면',
      audience: 'admin',
      route: '/admin/operation/events',
      expectRoute: { pathname: '/admin/operation/events', heading: '행사 운영 센터' },
      fullPage: true,
      badges: [
        { num: '①', locator: adminPage.getByRole('textbox', { name: '행사 명칭 · 상세 내용', exact: true }) },
        { num: '②', locator: adminPage.getByRole('button', { name: '행사 등록', exact: true }), anchor: 'top-right' },
        { num: '③', locator: evtTable },
      ],
    });

    await adminPage.getByRole('button', { name: '행사 등록', exact: true }).click();
    const createDlg = adminPage.getByRole('dialog').last();
    await createDlg.waitFor({ state: 'visible', timeout: 10_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'evt-admin-create-modal',
      file: 'evt-admin-create-modal.png',
      caption: '신규 행사 등록 모달',
      audience: 'admin',
      route: '/admin/operation/events',
      expectRoute: { pathname: '/admin/operation/events', dialog: true },
      badges: [],
    });
    await createDlg.getByRole('button', { name: '취소', exact: true }).click();

    await evtTable.getByRole('button', { name: /2026 공공데이터 활용 워크숍 신청자/ }).first().click();
    const appDlg = adminPage.getByRole('dialog').last();
    await appDlg.getByText(/승인 대기/).first().waitFor({ state: 'visible', timeout: 15_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'evt-admin-applicants-modal',
      file: 'evt-admin-applicants-modal.png',
      caption: '행사 신청자 승인·반려 모달',
      audience: 'admin',
      route: '/admin/operation/events',
      expectRoute: { pathname: '/admin/operation/events', dialog: true },
      badges: [],
    });
    await appDlg.getByRole('button', { name: '닫기', exact: true }).first().click().catch(() => adminPage.keyboard.press('Escape'));

    await adminPage.goto(`${webUrl}/admin/operation/external-hr`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '행사 외부인사 관리', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const hrTable = adminPage.getByRole('table', { name: '외부 인사 목록' });
    await hrTable.getByText('홍길동').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'exthr-admin-list',
      file: 'exthr-admin-list.png',
      caption: '행사 외부인사 관리 목록(개인정보 마스킹)',
      audience: 'admin',
      route: '/admin/operation/external-hr',
      expectRoute: { pathname: '/admin/operation/external-hr', heading: '행사 외부인사 관리' },
      fullPage: true,
      badges: [],
    });

    await hrTable.getByRole('button', { name: /수정/ }).first().click();
    const hrDlg = adminPage.getByRole('dialog', { name: '외부 인사 정보 수정' });
    await hrDlg.waitFor({ state: 'visible', timeout: 10_000 });
    await pause(200);
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'exthr-admin-edit-modal',
      file: 'exthr-admin-edit-modal.png',
      caption: '외부인사 정보 수정 모달(식별자 잠금 및 원문 조회)',
      audience: 'admin',
      route: '/admin/operation/external-hr',
      expectRoute: { pathname: '/admin/operation/external-hr', dialog: true },
      badges: [],
    });
    await adminCtx.close();
  } finally {
    await browser.close();
  }
  return { manifestShots, browserVersion };
}
