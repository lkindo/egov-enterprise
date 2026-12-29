/**
 * 메일(`mail`) 도메인 매뉴얼 격리 캡처 플러그인(3장: 사용자 3장).
 * 격리 스택에는 SMTP 미설정(LoggingEmailSender)이므로 발송 요청은 201 후 'F'(실패)로 기록된다.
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

export const moduleId = 'mail';

async function seedMailData(apiUrl, credentials) {
  const api = await createApiClient(apiUrl);
  const adminToken = await api.login(credentials.admin.id, credentials.admin.password);
  const userToken = await api.login(credentials.user.id, credentials.user.password);

  // 시드 사용자에 이메일이 없으므로 본인 프로필 PUT (version 포함) 로 등록한다.
  const me = (await api.call('GET', '/users/me', { token: userToken }))?.data;
  if (me && !me.emlAddr) {
    await api.call('PUT', '/users/me', {
      token: userToken,
      body: { userNm: me.userNm, emlAddr: 'test1@example.go.kr', version: me.version },
    });
  }
  const userDetail = (await api.call('GET', `/admin/system/users/${encodeURIComponent(credentials.user.id)}`, { token: adminToken }))?.data;
  if (!userDetail?.esntlId) throw fail('TEST1 esntlId 를 받지 못했습니다.');

  // 단독 실행(--module mail) 대비 개인 주소록 1건 멱등 확보
  const existingBooks = (await api.call('GET', '/address-books?page=1&size=10', { token: userToken }))?.data?.list ?? [];
  if (!existingBooks.some((b) => b.adbkNm === '메일수신자 예시 주소록')) {
    await api.call('POST', '/address-books', {
      token: userToken,
      body: {
        adbkNm: '메일수신자 예시 주소록',
        rlsScopeCd: 'G',
        adbkMan: [
          { nm: '김민수', emlAddr: 'minsu.kim@example.go.kr', mblTelno: '01012345678' },
          { nm: '이메일없음', emlAddr: '', mblTelno: '01099990000' },
        ],
      },
    });
  }

  // 총 2건(수신자 2명, 시간당 30건 한도 미만) 발송 → 비동기 'F' 전환 대기
  await api.call('POST', '/mails', {
    token: userToken,
    body: {
      recipients: [{ emlAddr: 'minsu.kim@example.go.kr' }],
      sj: '[안내] 2026년 4분기 정기 보안점검 일정 안내',
      emailCn: '점검 대상 시스템의 사전 체크리스트를 확인해 주세요.',
    },
  });
  await api.call('POST', '/mails', {
    token: userToken,
    body: {
      recipients: [{ esntlId: userDetail.esntlId }],
      sj: '[공지] 주간 회의 자료 확인 요청',
      emailCn: '첨부 없는 평문 안내 메일입니다.',
    },
  });
  await pause(1800);
}

export async function run({ apiUrl, webUrl, chromium, credentials, shotsDir }) {
  await seedMailData(apiUrl, credentials);
  const manifestShots = [];
  const browser = await chromium.launch({ headless: true });
  const browserVersion = browser.version();
  try {
    const userCtx = await browser.newContext(CONTEXT_OPTIONS);
    const userPage = await userCtx.newPage();
    userPage.setDefaultTimeout(20_000);
    await loginViaUi(userPage, webUrl, credentials.user);
    await dismissNoticePopups(userPage);

    // 1. mail-send
    await userPage.goto(`${webUrl}/admin/collaboration/mail-send`, { waitUntil: 'load' });
    await userPage.getByRole('heading', { level: 1, name: '메일 작성', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    await userPage.getByText(/메일 발송 설정\(SMTP\)이 없어/).first().waitFor({ state: 'visible', timeout: 15_000 });
    await userPage.locator('#mail-recipient-search').fill('minsu.kim@example.go.kr');
    await userPage.getByRole('button', { name: '추가', exact: true }).click();
    await userPage.locator('#mail-subject').fill('[안내] 시스템 정기 점검 사전 공지');
    await userPage.locator('#mail-content').fill('점검 시간 동안 일부 기능이 일시 중단될 수 있습니다. 업무에 참고해 주세요.');
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'mail-send',
      file: 'mail-send.png',
      caption: '메일 작성 화면(SMTP 미설정 안내 배너 포함)',
      audience: 'user',
      route: '/admin/collaboration/mail-send',
      expectRoute: { pathname: '/admin/collaboration/mail-send', heading: '메일 작성' },
      fullPage: true,
      badges: [
        { num: '①', locator: userPage.getByRole('status').filter({ hasText: /SMTP/ }).first() },
        { num: '②', locator: userPage.getByRole('button', { name: '수신자 찾기', exact: true }), anchor: 'top-right' },
        { num: '③', locator: userPage.locator('#mail-subject') },
      ],
    });

    // 2. mail-recipient-picker-addressbook
    await userPage.getByRole('button', { name: '수신자 찾기', exact: true }).click();
    const pickerDlg = userPage.getByRole('dialog').last();
    await pickerDlg.waitFor({ state: 'visible', timeout: 10_000 });
    const adbkTab = pickerDlg.getByRole('tab', { name: /주소록/ }).first();
    if ((await adbkTab.count()) > 0) {
      await adbkTab.click();
      await pickerDlg.getByText('메일수신자 예시 주소록').first().waitFor({ state: 'visible', timeout: 15_000 }).catch(() => null);
      await pickerDlg.getByText('메일수신자 예시 주소록').first().click().catch(() => null);
      await pause(300);
    }
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'mail-recipient-picker-addressbook',
      file: 'mail-recipient-picker-addressbook.png',
      caption: '메일 수신자 찾기 모달(주소록 탭)',
      audience: 'user',
      route: '/admin/collaboration/mail-send',
      expectRoute: { pathname: '/admin/collaboration/mail-send', dialog: true },
      badges: [],
    });
    await pickerDlg.getByRole('button', { name: '취소', exact: true }).click().catch(() => userPage.keyboard.press('Escape'));

    // 3. mail-history-list-detail
    await userPage.goto(`${webUrl}/admin/collaboration/mail-history`, { waitUntil: 'load' });
    await userPage.getByRole('heading', { level: 1, name: '메일 발신 이력 관리', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    await userPage.getByText('2026년 4분기 정기 보안점검 일정 안내').first().waitFor({ state: 'visible', timeout: 20_000 });
    await userPage.getByText('2026년 4분기 정기 보안점검 일정 안내').first().click();
    await userPage.getByText('본문 표시 안내').first().waitFor({ state: 'visible', timeout: 15_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'mail-history-list-detail',
      file: 'mail-history-list-detail.png',
      caption: '메일 발신 이력 목록 및 발신 상세',
      audience: 'user',
      route: '/admin/collaboration/mail-history',
      expectRoute: { pathname: '/admin/collaboration/mail-history', heading: '메일 발신 이력 관리' },
      fullPage: true,
      badges: [
        { num: '①', locator: userPage.getByRole('textbox', { name: '메일 검색', exact: true }) },
        { num: '②', locator: userPage.getByText('주간 회의 자료 확인 요청').first() },
        { num: '③', locator: userPage.getByText('본문 표시 안내').first() },
      ],
    });
    await userCtx.close();
  } finally {
    await browser.close();
  }
  return { manifestShots, browserVersion };
}
