/**
 * 문자 발송(`sms`) 도메인 매뉴얼 격리 캡처 플러그인(4장: 관리자 4장).
 * 수신자 총 3명(시간당 30명 기본 한도 미만). 격리 스택(nuri.sms.provider=none)에서는 비동기 'F' 로 기록된다.
 */
import {
  CONTEXT_OPTIONS,
  captureShot,
  createApiClient,
  dismissNoticePopups,
  loginViaUi,
  pause,
} from './_shared.mjs';

export const moduleId = 'sms';

async function seedSmsData(apiUrl, credentials) {
  const api = await createApiClient(apiUrl);
  const adminToken = await api.login(credentials.admin.id, credentials.admin.password);

  await api.call('POST', '/admin/operation/sms', {
    token: adminToken,
    body: {
      sndngTelno: '02-1234-5678',
      sndngCn: '[안내] 시스템 정기 점검 예정입니다.',
      recipients: [{ rcptnTelno: '010-1234-5678' }, { rcptnTelno: '010-2345-6789' }],
    },
  });
  await api.call('POST', '/admin/operation/sms', {
    token: adminToken,
    body: {
      sndngTelno: '02-1234-5678',
      sndngCn: '보안 체크리스트 제출 마감 안내입니다.',
      recipients: [{ rcptnTelno: '010-3456-7890' }],
    },
  });
  await pause(1800);
}

export async function run({ apiUrl, webUrl, chromium, credentials, shotsDir }) {
  await seedSmsData(apiUrl, credentials);
  const manifestShots = [];
  const browser = await chromium.launch({ headless: true });
  const browserVersion = browser.version();
  try {
    const adminCtx = await browser.newContext(CONTEXT_OPTIONS);
    const adminPage = await adminCtx.newPage();
    adminPage.setDefaultTimeout(20_000);
    await loginViaUi(adminPage, webUrl, credentials.admin);
    await dismissNoticePopups(adminPage);

    // 1. sms-01-list-banner
    await adminPage.goto(`${webUrl}/admin/uss/ion/sms`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '문자 메시지 발송 관리', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    await adminPage.getByText(/문자 게이트웨이가 연동되어 있지 않아/).first().waitFor({ state: 'visible', timeout: 15_000 });
    const smsTable = adminPage.getByRole('table', { name: '문자 발송 이력' });
    await smsTable.getByText('시스템 정기 점검 예정입니다').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'sms-01-list-banner',
      file: 'sms-01-list-banner.png',
      caption: '문자 메시지 발송 관리 목록 화면(미연동 안내 포함)',
      audience: 'admin',
      route: '/admin/uss/ion/sms',
      expectRoute: { pathname: '/admin/uss/ion/sms', heading: '문자 메시지 발송 관리' },
      fullPage: true,
      badges: [
        { num: '①', locator: adminPage.getByText(/문자 게이트웨이가 연동되어 있지 않아/).first() },
        { num: '②', locator: adminPage.getByRole('textbox', { name: '문자 발송 이력 검색어', exact: true }) },
        { num: '③', locator: adminPage.getByRole('button', { name: '새 메시지 구성', exact: true }), anchor: 'top-right' },
        { num: '④', locator: smsTable },
      ],
    });

    // 2. sms-07-recipient-results-sender
    await smsTable.getByRole('button', { name: '수신자 결과', exact: true }).first().click();
    const resDlg = adminPage.getByRole('dialog', { name: '수신자 전달 결과' });
    await resDlg.waitFor({ state: 'visible', timeout: 10_000 });
    await resDlg.getByText(/전달 실패|대기·미확정/).first().waitFor({ state: 'visible', timeout: 15_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'sms-07-recipient-results-sender',
      file: 'sms-07-recipient-results-sender.png',
      caption: '수신자 전달 결과 모달',
      audience: 'admin',
      route: '/admin/uss/ion/sms',
      expectRoute: { pathname: '/admin/uss/ion/sms', dialog: true },
      badges: [],
    });
    await resDlg.getByRole('button', { name: '닫기', exact: true }).first().click();

    // 3. sms-03-compose-modal
    await adminPage.getByRole('button', { name: '새 메시지 구성', exact: true }).click();
    const composeDlg = adminPage.getByRole('dialog').last();
    await composeDlg.waitFor({ state: 'visible', timeout: 10_000 });
    const senderInput = composeDlg.getByPlaceholder('02-000-0000').first();
    if (await senderInput.isVisible().catch(() => false)) {
      const val = await senderInput.inputValue();
      if (!val) await senderInput.fill('02-1234-5678');
    }
    await composeDlg.getByPlaceholder('010-0000-0000').first().fill('010-5555-6666');
    await composeDlg.getByRole('button', { name: '수신 번호 추가', exact: true }).click();
    await composeDlg.locator('textarea').first().fill('[안내] 내일 오전 9시~10시 사이 정기 보안 점검이 진행되어 일부 메뉴 접속이 지연될 수 있으니 미리 확인 부탁드립니다.');
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'sms-03-compose-modal',
      file: 'sms-03-compose-modal.png',
      caption: '메시지 작성 모달(바이트 카운터 포함)',
      audience: 'admin',
      route: '/admin/uss/ion/sms',
      expectRoute: { pathname: '/admin/uss/ion/sms', dialog: true },
      badges: [],
    });

    // 4. sms-04-recipient-picker-users
    await composeDlg.locator('[data-testid="sms-recipient-picker-btn"]').click();
    const pickerDlg = adminPage.getByRole('dialog').last();
    await pickerDlg.waitFor({ state: 'visible', timeout: 10_000 });
    const searchInput = pickerDlg.getByRole('textbox').first();
    await searchInput.fill('일반').catch(() => null);
    await pause(500);
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'sms-04-recipient-picker-users',
      file: 'sms-04-recipient-picker-users.png',
      caption: '문자 수신자 찾기 모달',
      audience: 'admin',
      route: '/admin/uss/ion/sms',
      expectRoute: { pathname: '/admin/uss/ion/sms', dialog: true },
      badges: [],
    });
    await adminCtx.close();
  } finally {
    await browser.close();
  }
  return { manifestShots, browserVersion };
}
