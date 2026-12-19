/**
 * 포상 기록(`reward`) 도메인 매뉴얼 격리 캡처 플러그인(3장: 관리자 3장).
 */
import {
  CONTEXT_OPTIONS,
  captureShot,
  createApiClient,
  dismissNoticePopups,
  fail,
  loginViaUi,
  pause,
} from './_shared.mjs';

export const moduleId = 'reward';

async function seedRewardData(apiUrl, credentials) {
  const api = await createApiClient(apiUrl);
  const adminToken = await api.login(credentials.admin.id, credentials.admin.password);
  const userInfo = (await api.call('GET', `/admin/system/users/${encodeURIComponent(credentials.user.id)}`, { token: adminToken }))?.data;
  if (!userInfo?.esntlId) throw fail('TEST1 esntlId 를 받지 못했습니다.');

  await api.call('POST', '/admin/operation/rewards', {
    token: adminToken,
    body: {
      rwardNm: '모범 사원상',
      rwardwnrId: userInfo.esntlId,
      rwardCode: 'R01',
      rwardDe: '20260515',
      pblenCn: '사내 인프라 아키텍처 개선 및 현대화 프로젝트 공헌',
    },
  });
  await api.call('POST', '/admin/operation/rewards', {
    token: adminToken,
    body: {
      rwardNm: '정보보안 우수 기여상',
      rwardwnrId: userInfo.esntlId,
      rwardCode: 'R02',
      rwardDe: '20261120',
      pblenCn: '정기 취약점 점검 및 개선 활동 우수 수행',
    },
  });
}

export async function run({ apiUrl, webUrl, chromium, credentials, shotsDir }) {
  await seedRewardData(apiUrl, credentials);
  const manifestShots = [];
  const browser = await chromium.launch({ headless: true });
  const browserVersion = browser.version();
  try {
    const adminCtx = await browser.newContext(CONTEXT_OPTIONS);
    const adminPage = await adminCtx.newPage();
    adminPage.setDefaultTimeout(20_000);
    await loginViaUi(adminPage, webUrl, credentials.admin);
    await dismissNoticePopups(adminPage);

    // 1. rwd-admin-list
    await adminPage.goto(`${webUrl}/admin/operation/rewards`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '포상 기록 관리', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const rwdTable = adminPage.getByRole('table', { name: '포상 기록 목록' });
    await rwdTable.getByText('모범 사원상').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'rwd-admin-list',
      file: 'rwd-admin-list.png',
      caption: '포상 기록 관리 목록 화면',
      audience: 'admin',
      route: '/admin/operation/rewards',
      expectRoute: { pathname: '/admin/operation/rewards', heading: '포상 기록 관리' },
      fullPage: true,
      badges: [
        { num: '①', locator: adminPage.getByRole('textbox', { name: '포상 명칭', exact: true }) },
        { num: '②', locator: adminPage.getByRole('button', { name: '포상 기록 등록', exact: true }), anchor: 'top-right' },
        { num: '③', locator: rwdTable },
      ],
    });

    // 2. rwd-admin-create-modal
    await adminPage.getByRole('button', { name: '포상 기록 등록', exact: true }).click();
    const createDlg = adminPage.getByRole('dialog', { name: '포상 기록 등록' });
    await createDlg.waitFor({ state: 'visible', timeout: 10_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'rwd-admin-create-modal',
      file: 'rwd-admin-create-modal.png',
      caption: '포상 기록 등록 모달',
      audience: 'admin',
      route: '/admin/operation/rewards',
      expectRoute: { pathname: '/admin/operation/rewards', dialog: true },
      badges: [],
    });

    // 3. rwd-admin-user-picker
    await createDlg.getByRole('button', { name: '수상자 선택', exact: true }).click();
    const pickerDlg = adminPage.getByRole('dialog').last();
    await pickerDlg.waitFor({ state: 'visible', timeout: 10_000 });
    await pickerDlg.getByRole('textbox').first().fill('일반');
    await pickerDlg.getByRole('button', { name: '검색', exact: true }).click();
    await pause(500);
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'rwd-admin-user-picker',
      file: 'rwd-admin-user-picker.png',
      caption: '수상자 검색 및 선택 모달(UserPicker)',
      audience: 'admin',
      route: '/admin/operation/rewards',
      expectRoute: { pathname: '/admin/operation/rewards', dialog: true },
      badges: [],
    });
    await adminCtx.close();
  } finally {
    await browser.close();
  }
  return { manifestShots, browserVersion };
}
