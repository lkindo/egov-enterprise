/**
 * 템플릿(`template`) 도메인 매뉴얼 격리 캡처 플러그인(2장: 관리자 2장).
 */
import {
  CONTEXT_OPTIONS,
  captureShot,
  createApiClient,
  dismissNoticePopups,
  loginViaUi,
} from './_shared.mjs';

export const moduleId = 'template';

async function seedTemplateData(apiUrl, credentials) {
  const api = await createApiClient(apiUrl);
  const adminToken = await api.login(credentials.admin.id, credentials.admin.password);
  const rows = [
    { tmpltId: 'TMPLT_BRD_W3', tmpltNm: '공지형 원장 템플릿', tmpltSeCd: 'TMPT01', tmpltPath: '/templates/board/notice-ref', useYn: 'Y' },
    { tmpltId: 'TMPLT_CMNTY_W3', tmpltNm: '표준 커뮤니티 템플릿(시연)', tmpltSeCd: 'TMPT02', tmpltPath: '/templates/community/standard', useYn: 'Y' },
    { tmpltId: 'TMPLT_OLD_W3', tmpltNm: '구버전 일반 템플릿', tmpltSeCd: 'TMPT03', tmpltPath: '/templates/general/legacy', useYn: 'N' },
  ];
  for (const body of rows) {
    await api.call('POST', '/admin/system/templates', { token: adminToken, body }).catch(() => null);
  }
}

export async function run({ apiUrl, webUrl, chromium, credentials, shotsDir }) {
  await seedTemplateData(apiUrl, credentials);
  const manifestShots = [];
  const browser = await chromium.launch({ headless: true });
  const browserVersion = browser.version();
  try {
    const adminCtx = await browser.newContext(CONTEXT_OPTIONS);
    const adminPage = await adminCtx.newPage();
    adminPage.setDefaultTimeout(20_000);
    await loginViaUi(adminPage, webUrl, credentials.admin);
    await dismissNoticePopups(adminPage);

    await adminPage.goto(`${webUrl}/admin/community/templates`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '템플릿 관리', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const tmpltTable = adminPage.getByRole('table', { name: '템플릿 목록' });
    await tmpltTable.getByText('TMPLT_BRD_W3').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'template-admin-list',
      file: 'template-admin-list.png',
      caption: '템플릿 관리 목록 화면',
      audience: 'admin',
      route: '/admin/community/templates',
      expectRoute: { pathname: '/admin/community/templates', heading: '템플릿 관리' },
      fullPage: true,
      badges: [
        { num: '①', locator: adminPage.getByRole('note').first() },
        { num: '②', locator: adminPage.getByRole('button', { name: '신규 템플릿 등록', exact: true }), anchor: 'top-right' },
        { num: '③', locator: tmpltTable },
      ],
    });

    await adminPage.getByRole('button', { name: '신규 템플릿 등록', exact: true }).click();
    const dlg = adminPage.getByRole('dialog', { name: '신규 템플릿 원장 등록' });
    await dlg.waitFor({ state: 'visible', timeout: 10_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'template-admin-create-dialog',
      file: 'template-admin-create-dialog.png',
      caption: '신규 템플릿 원장 등록 모달',
      audience: 'admin',
      route: '/admin/community/templates',
      expectRoute: { pathname: '/admin/community/templates', dialog: true },
      badges: [],
    });
    await dlg.getByRole('button', { name: '취소', exact: true }).click();
    await adminCtx.close();
  } finally {
    await browser.close();
  }
  return { manifestShots, browserVersion };
}
