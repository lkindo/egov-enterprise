/**
 * 업무 보고(`report`) 도메인 매뉴얼 격리 캡처 플러그인(5장: 사용자 5장).
 */
import {
  CONTEXT_OPTIONS,
  captureShot,
  createApiClient,
  dismissNoticePopups,
  esntlIdOf,
  kstYmd,
  loginViaUi,
} from './_shared.mjs';

export const moduleId = 'report';

function extractId(res, field) {
  if (typeof res?.data === 'string' || typeof res?.data === 'number') return res.data;
  if (res?.data && res.data[field] !== undefined) return res.data[field];
  return null;
}

async function seedReportData(apiUrl, credentials) {
  const api = await createApiClient(apiUrl);
  const userToken = await api.login(credentials.user.id, credentials.user.password);

  let atchFileSn = null;
  try {
    const up = await api.uploadFile('/files', {
      token: userToken,
      filename: 'work-report-sample.txt',
      content: '주간 개인 업무 보고 첨부 파일 예시입니다.\n',
    });
    atchFileSn = extractId(up, 'atchFileSn');
  } catch {
    atchFileSn = null;
  }

  await api.call('POST', '/work-reports', {
    token: userToken,
    body: {
      rptTtl: '2026년 12월 3주차 개인 업무 보고',
      rptCn: '주요 업무 추진 현황 및 차주 계획을 정리한 개인 기록입니다.',
      rptYmd: kstYmd(0),
      rptSeCd: '1',
      ...(atchFileSn ? { atchFileSn } : {}),
    },
  });
  await api.call('POST', '/work-reports', {
    token: userToken,
    body: {
      rptTtl: '연말 점검 준비 현황 정리',
      rptCn: '체크리스트 초안 작성을 완료했습니다.',
      rptYmd: kstYmd(-1),
      rptSeCd: '1',
    },
  });

  // 보고함 — 관리자가 보낸 보고를 사용자가 받는다.
  const adminToken = await api.login(credentials.admin.id, credentials.admin.password);
  const receiver = await esntlIdOf(api, adminToken, credentials.user.id);
  for (const [rptTtl, rptCn] of [['12월 시스템 운영 결과 보고', '장애 없이 운영했고 정기 점검을 마쳤습니다.'], ['내년도 교육 계획 보고', '분기마다 한 번씩 보안 교육을 엽니다.']]) {
    await api.call('POST', '/work-reports', { token: adminToken, body: { rptTtl, rptCn, rptYmd: kstYmd(0), rptSeCd: '1', receiverIds: [receiver] } });
  }
}

export async function run({ apiUrl, webUrl, chromium, credentials, shotsDir }) {
  await seedReportData(apiUrl, credentials);
  const manifestShots = [];
  const browser = await chromium.launch({ headless: true });
  const browserVersion = browser.version();
  try {
    const userCtx = await browser.newContext(CONTEXT_OPTIONS);
    const userPage = await userCtx.newPage();
    userPage.setDefaultTimeout(20_000);
    await loginViaUi(userPage, webUrl, credentials.user);
    await dismissNoticePopups(userPage);

    // 1. rpt-01-list
    await userPage.goto(`${webUrl}/smart-toolkit/work-report`, { waitUntil: 'load' });
    await userPage.getByRole('heading', { level: 1, name: '업무 보고', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const rptTable = userPage.getByRole('table', { name: '업무 보고 목록' });
    await rptTable.getByText('2026년 12월 3주차 개인 업무 보고').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'rpt-01-list',
      file: 'rpt-01-list.png',
      caption: '업무 보고 목록 화면',
      audience: 'user',
      route: '/smart-toolkit/work-report',
      expectRoute: { pathname: '/smart-toolkit/work-report', heading: '업무 보고' },
      fullPage: true,
      badges: [
        { num: '①', locator: userPage.getByRole('tablist', { name: '업무 영역 선택', exact: true }) },
        { num: '②', locator: userPage.getByRole('textbox', { name: '보고 제목', exact: true }) },
        { num: '③', locator: userPage.getByRole('button', { name: '보고 등록', exact: true }), anchor: 'top-right' },
        { num: '④', locator: rptTable },
      ],
    });

    // 2. rpt-02-create-modal
    await userPage.getByRole('button', { name: '보고 등록', exact: true }).click();
    const createDlg = userPage.getByRole('dialog', { name: '업무 보고 등록' });
    await createDlg.waitFor({ state: 'visible', timeout: 10_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'rpt-02-create-modal',
      file: 'rpt-02-create-modal.png',
      caption: '업무 보고 등록 모달',
      audience: 'user',
      route: '/smart-toolkit/work-report',
      expectRoute: { pathname: '/smart-toolkit/work-report', dialog: true },
      badges: [],
    });
    await createDlg.getByRole('button', { name: '취소', exact: true }).click();

    // 3. rpt-03-detail-modal
    await rptTable.getByRole('button', { name: /상세 보기/ }).first().click();
    const detailDlg = userPage.getByRole('dialog').last();
    await detailDlg.waitFor({ state: 'visible', timeout: 10_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'rpt-03-detail-modal',
      file: 'rpt-03-detail-modal.png',
      caption: '업무 보고 상세 모달',
      audience: 'user',
      route: '/smart-toolkit/work-report',
      expectRoute: { pathname: '/smart-toolkit/work-report', dialog: true },
      badges: [],
    });
    // 4·5. 보고함
    await userPage.goto(`${webUrl}/reports`, { waitUntil: 'load' });
    const received = userPage.getByRole('table', { name: '받은 보고 목록' });
    await received.getByText('12월 시스템 운영 결과 보고').first().waitFor({ state: 'visible' });
    const reportBox = { audience: 'user', route: '/reports', badges: [] };
    await captureShot(userPage, shotsDir, manifestShots, { ...reportBox, id: 'rpt-04-box-list', file: 'rpt-04-box-list.png', caption: '받은 보고 목록 화면', fullPage: true });
    await received.getByRole('button', { name: /12월 시스템 운영 결과 보고/ }).first().click();
    await userPage.getByRole('dialog').last().getByText('장애 없이 운영했고 정기 점검을 마쳤습니다.').waitFor({ state: 'visible' });
    await captureShot(userPage, shotsDir, manifestShots, { ...reportBox, id: 'rpt-05-box-detail', file: 'rpt-05-box-detail.png', caption: '받은 보고 상세 창' });
    await userCtx.close();
  } finally {
    await browser.close();
  }
  return { manifestShots, browserVersion };
}
