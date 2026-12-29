/**
 * 알림(`notification`) 도메인 매뉴얼 격리 캡처 플러그인(6장: 사용자 4장 + 관리자 2장).
 */
import {
  CONTEXT_OPTIONS,
  DEMO_USER_NAME,
  captureShot,
  createApiClient,
  dismissNoticePopups,
  fail,
  loginViaUi,
  pause,
  searchInPicker,
} from './_shared.mjs';

export const moduleId = 'notification';

async function seedNotificationData(apiUrl, credentials) {
  const api = await createApiClient(apiUrl);
  const adminToken = await api.login(credentials.admin.id, credentials.admin.password);
  const userInfo = (await api.call('GET', `/admin/system/users/${encodeURIComponent(credentials.user.id)}`, { token: adminToken }))?.data;
  if (!userInfo?.esntlId) throw fail('TEST1 esntlId 를 받지 못했습니다.');

  const notices = [
    {
      recipients: [{ esntlId: userInfo.esntlId }],
      notiTtlNm: '보안 점검 일정 사전 안내',
      notiCn: '2026년 12월 26일 새벽 정기 보안 점검이 진행됩니다.',
      linkUrl: '/admin/notifications',
    },
    {
      recipients: [{ esntlId: userInfo.esntlId }],
      notiTtlNm: '시스템 업데이트 완료 안내',
      notiCn: '알림 센터 실시간 연결 안정성이 개선되었습니다.',
      linkUrl: '/',
    },
    {
      recipients: [{ esntlId: userInfo.esntlId }],
      notiTtlNm: '주간 업무 보고 마감 리마인드',
      notiCn: '이번 주 업무 보고를 금요일 오후 5시까지 작성해 주세요.',
    },
  ];
  for (const body of notices) {
    await api.call('POST', '/admin/notifications/dispatch', { token: adminToken, body });
  }
}

export async function run({ apiUrl, webUrl, chromium, credentials, shotsDir }) {
  await seedNotificationData(apiUrl, credentials);
  const manifestShots = [];
  const browser = await chromium.launch({ headless: true });
  const browserVersion = browser.version();
  try {
    // 1~4. 사용자: 헤더 벨, 알림 드로어, 알림 센터 목록, 삭제 확인 모달
    const userCtx = await browser.newContext(CONTEXT_OPTIONS);
    const userPage = await userCtx.newPage();
    userPage.setDefaultTimeout(20_000);
    await loginViaUi(userPage, webUrl, credentials.user);
    await dismissNoticePopups(userPage);

    await userPage.goto(`${webUrl}/`, { waitUntil: 'load' });
    const bell = userPage.locator('#e2e-bell-button');
    await bell.waitFor({ state: 'visible', timeout: 20_000 });
    await pause(500);
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'noti-01-bell-unread',
      file: 'noti-01-bell-unread.png',
      caption: '상단 헤더 알림 벨(읽지 않음 배지)',
      audience: 'user',
      route: '/',
      expectRoute: { pathname: '/' },
      cropLocator: userPage.locator('header').first(),
      badges: [],
    });

    await bell.click();
    const drawer = userPage.getByRole('dialog').last();
    await drawer.waitFor({ state: 'visible', timeout: 10_000 });
    await drawer.getByText('보안 점검 일정 사전 안내').first().waitFor({ state: 'visible', timeout: 15_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'noti-02-drawer-list',
      file: 'noti-02-drawer-list.png',
      caption: '알림 드로어(전체·읽지 않음 필터 및 바로 처리)',
      audience: 'user',
      route: '/',
      expectRoute: { pathname: '/', dialog: true },
      badges: [
        { num: '①', locator: drawer.getByRole('button', { name: '전체', exact: true }) },
        { num: '②', locator: drawer.getByText('주간 업무 보고 마감 리마인드').first() },
        { num: '③', locator: drawer.getByRole('button', { name: /보안 점검 일정 사전 안내 삭제/ }).first(), anchor: 'top-right' },
        { num: '④', locator: drawer.locator('[data-testid="read-all-broadcasts-btn"]') },
      ],
    });

    // 헤더 알림 드로어의 링크로 진입(일반 사용자 사이드바 메뉴 2030400 도 함께 활성화)
    await drawer.getByRole('link', { name: '알림 센터에서 전체 보기', exact: true }).click();
    await userPage.waitForURL('**/admin/notifications', { timeout: 20_000 });
    await userPage.getByRole('heading', { level: 1, name: '알림 센터', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    await userPage.getByText('보안 점검 일정 사전 안내').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'noti-03-hub-list',
      file: 'noti-03-hub-list.png',
      caption: '알림 센터 전체 목록 화면',
      audience: 'user',
      route: '/admin/notifications',
      expectRoute: { pathname: '/admin/notifications', heading: '알림 센터' },
      fullPage: true,
      badges: [
        { num: '①', locator: userPage.getByRole('group', { name: '읽음 조건' }) },
        { num: '②', locator: userPage.getByRole('combobox', { name: '알림 분류', exact: true }) },
        { num: '③', locator: userPage.getByRole('button', { name: '받은 알림 모두 읽음', exact: true }), anchor: 'top-right' },
        { num: '④', locator: userPage.getByRole('textbox', { name: '알림 검색어', exact: true }) },
        { num: '⑤', locator: userPage.getByRole('table', { name: '받은 알림 목록' }) },
      ],
    });

    await userPage.getByRole('button', { name: /보안 점검 일정 사전 안내 삭제/ }).first().click();
    const delDlg = userPage.getByRole('dialog', { name: '알림 삭제' });
    await delDlg.waitFor({ state: 'visible', timeout: 10_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'noti-05-hub-delete-confirm',
      file: 'noti-05-hub-delete-confirm.png',
      caption: '알림 센터 단건 삭제 확인 모달',
      audience: 'user',
      route: '/admin/notifications',
      expectRoute: { pathname: '/admin/notifications', dialog: true },
      badges: [],
    });
    await delDlg.getByRole('button', { name: '취소', exact: true }).click();
    await userCtx.close();

    // 5~6. 관리자: 알림 보내기 모달 & 수신자 찾기
    const adminCtx = await browser.newContext(CONTEXT_OPTIONS);
    const adminPage = await adminCtx.newPage();
    adminPage.setDefaultTimeout(20_000);
    await loginViaUi(adminPage, webUrl, credentials.admin);
    await dismissNoticePopups(adminPage);

    await adminPage.goto(`${webUrl}/admin/notifications`, { waitUntil: 'load' });
    await adminPage.getByRole('button', { name: '알림 보내기', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    await adminPage.getByRole('button', { name: '알림 보내기', exact: true }).click();
    const dispatchDlg = adminPage.getByRole('dialog', { name: '알림 보내기' });
    await dispatchDlg.waitFor({ state: 'visible', timeout: 10_000 });
    await dispatchDlg.getByRole('textbox', { name: /제목/ }).first().fill('긴급 점검 공지');
    await dispatchDlg.getByRole('textbox', { name: /내용/ }).first().fill('잠시 후 시스템 재기동이 예정되어 있습니다.');
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'noti-06-admin-dispatch',
      file: 'noti-06-admin-dispatch.png',
      caption: '관리자 알림 보내기 모달',
      audience: 'admin',
      route: '/admin/notifications',
      expectRoute: { pathname: '/admin/notifications', dialog: true },
      badges: [
        { num: '①', locator: dispatchDlg.getByRole('button', { name: '수신자 찾기', exact: true }), anchor: 'top-right' },
        { num: '②', locator: dispatchDlg.getByRole('textbox', { name: /제목/ }).first() },
        { num: '③', locator: dispatchDlg.getByRole('textbox', { name: /링크/ }) },
        { num: '④', locator: dispatchDlg.getByRole('button', { name: /^알림 보내기/ }), anchor: 'top-right' },
      ],
    });

    await dispatchDlg.getByRole('button', { name: '수신자 찾기', exact: true }).click();
    await searchInPicker(adminPage, '알림 수신자 찾기', DEMO_USER_NAME);
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'noti-07-admin-recipient-picker',
      file: 'noti-07-admin-recipient-picker.png',
      caption: '알림 수신자 찾기 피커 모달',
      audience: 'admin',
      route: '/admin/notifications',
      expectRoute: { pathname: '/admin/notifications', dialog: true },
      badges: [],
    });
    await adminCtx.close();
  } finally {
    await browser.close();
  }
  return { manifestShots, browserVersion };
}
