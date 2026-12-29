/**
 * 쪽지(`note`) 도메인 매뉴얼 격리 캡처 플러그인(5장: 사용자 4장 + 관리자 1장).
 */
import {
  CONTEXT_OPTIONS,
  captureShot,
  createApiClient,
  dismissNoticePopups,
  fail,
  loginViaUi,
  pause,
  searchInPicker,
} from './_shared.mjs';

export const moduleId = 'note';

function extractId(res, field) {
  if (typeof res?.data === 'string' || typeof res?.data === 'number') return res.data;
  if (res?.data && res.data[field] !== undefined) return res.data[field];
  return null;
}

async function seedNoteData(apiUrl, credentials) {
  const api = await createApiClient(apiUrl);
  const adminToken = await api.login(credentials.admin.id, credentials.admin.password);
  const userToken = await api.login(credentials.user.id, credentials.user.password);

  const adminInfo = (await api.call('GET', `/admin/system/users/${encodeURIComponent(credentials.admin.id)}`, { token: adminToken }))?.data;
  const userInfo = (await api.call('GET', `/admin/system/users/${encodeURIComponent(credentials.user.id)}`, { token: adminToken }))?.data;
  if (!adminInfo?.esntlId || !userInfo?.esntlId) throw fail('사용자 esntlId 를 받지 못했습니다.');

  // 첨부파일 1건 업로드
  let atchFileSn = null;
  try {
    const uploadRes = await api.uploadFile('/files', {
      token: adminToken,
      filename: 'weekly-note-guide.txt',
      content: '주간 업무 보고 참고 자료 안내 파일입니다.\n',
    });
    atchFileSn = extractId(uploadRes, 'atchFileSn');
  } catch {
    atchFileSn = null;
  }

  // admin -> TEST1 (읽음 처리용 + 안 읽음용)
  await api.call('POST', '/notes', {
    token: adminToken,
    body: {
      rcverId: userInfo.esntlId,
      noteSj: '주간 업무 보고 자료 검토 요청',
      noteCn: '오후 3시 전까지 확인 후 회신 부탁드립니다.',
      ...(atchFileSn ? { atchFileSn } : {}),
    },
  });
  await api.call('POST', '/notes', {
    token: adminToken,
    body: {
      rcverId: userInfo.esntlId,
      noteSj: '[긴급] 회의실 변경 안내',
      noteCn: '금일 14시 회의가 3층 중회의실로 변경되었습니다.',
    },
  });

  // 1건 읽음 처리 (TEST1)
  const recvList = (await api.call('GET', '/notes/received?page=1&size=10', { token: userToken }))?.data?.list ?? [];
  const readTarget = recvList.find((n) => n.noteSj === '주간 업무 보고 자료 검토 요청');
  if (readTarget?.noteSn && readTarget?.noteRcptnSn) {
    await api.call('GET', `/notes/${readTarget.noteSn}?type=received&relationSn=${readTarget.noteRcptnSn}`, { token: userToken }).catch(() => null);
  }
}

export async function run({ apiUrl, webUrl, chromium, credentials, shotsDir }) {
  await seedNoteData(apiUrl, credentials);
  const manifestShots = [];
  const browser = await chromium.launch({ headless: true });
  const browserVersion = browser.version();
  try {
    // 1~4. 사용자: 목록, 작성 모달, 받는 사람 선택, 받은 쪽지 상세
    const userCtx = await browser.newContext(CONTEXT_OPTIONS);
    const userPage = await userCtx.newPage();
    userPage.setDefaultTimeout(20_000);
    await loginViaUi(userPage, webUrl, credentials.user);
    await dismissNoticePopups(userPage);

    await userPage.goto(`${webUrl}/note`, { waitUntil: 'load' });
    await userPage.getByRole('heading', { level: 1, name: '쪽지함', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    await userPage.getByText('주간 업무 보고 자료 검토 요청').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'note-received-list',
      file: 'note-received-list.png',
      caption: '쪽지함 — 받은 쪽지함 목록 화면',
      audience: 'user',
      route: '/note',
      expectRoute: { pathname: '/note', heading: '쪽지함' },
      fullPage: true,
      badges: [
        { num: '①', locator: userPage.getByRole('tablist', { name: '쪽지함 구분' }) },
        { num: '②', locator: userPage.getByRole('button', { name: '새 쪽지 쓰기', exact: true }), anchor: 'top-right' },
        { num: '③', locator: userPage.getByPlaceholder('제목 또는 내용으로 검색') },
        { num: '④', locator: userPage.getByRole('table').first() },
      ],
    });

    await userPage.getByRole('button', { name: '새 쪽지 쓰기', exact: true }).click();
    const composeDlg = userPage.getByRole('dialog', { name: '쪽지 쓰기' });
    await composeDlg.waitFor({ state: 'visible', timeout: 10_000 });
    await composeDlg.locator('#noteSj').fill('회의 자료 공유드립니다');
    await composeDlg.locator('#noteCn').fill('검토 의견 있으시면 답장 부탁드립니다.');
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'note-compose-modal',
      file: 'note-compose-modal.png',
      caption: '쪽지 쓰기 모달',
      audience: 'user',
      route: '/note',
      expectRoute: { pathname: '/note', dialog: true },
      badges: [],
    });

    await composeDlg.locator('#note-recipient-picker-button').click();
    await searchInPicker(userPage, '쪽지 받는 사람 선택', '최고관리자');
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'note-recipient-picker',
      file: 'note-recipient-picker.png',
      caption: '쪽지 받는 사람 선택 모달',
      audience: 'user',
      route: '/note',
      expectRoute: { pathname: '/note', dialog: true },
      badges: [],
    });
    await userPage.keyboard.press('Escape');
    await pause(200);
    if (await composeDlg.isVisible()) {
      await composeDlg.getByRole('button', { name: '취소', exact: true }).click().catch(() => userPage.keyboard.press('Escape'));
      const discardBtn = userPage.getByRole('button', { name: /버리기|닫기|확인/ }).last();
      if (await discardBtn.isVisible().catch(() => false)) await discardBtn.click().catch(() => null);
    }

    await userPage.goto(`${webUrl}/note`, { waitUntil: 'load' });
    await userPage.getByText('주간 업무 보고 자료 검토 요청').first().waitFor({ state: 'visible', timeout: 20_000 });
    await userPage.getByRole('button', { name: /주간 업무 보고 자료 검토 요청.*쪽지 열기/ }).first().click()
      .catch(async () => {
        await userPage.getByRole('button', { name: /쪽지 열기/ }).nth(1).click();
      });
    const detailDlg = userPage.getByRole('dialog', { name: '쪽지 상세 정보' });
    await detailDlg.waitFor({ state: 'visible', timeout: 15_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'note-detail-received',
      file: 'note-detail-received.png',
      caption: '받은 쪽지 상세 모달(쪽지 상세 정보)',
      audience: 'user',
      route: '/note',
      expectRoute: { pathname: '/note', dialog: true },
      badges: [],
    });
    await userCtx.close();

    // 5. 관리자: 보낸 쪽지함 상세(수신자별 읽음 여부)
    const adminCtx = await browser.newContext(CONTEXT_OPTIONS);
    const adminPage = await adminCtx.newPage();
    adminPage.setDefaultTimeout(20_000);
    await loginViaUi(adminPage, webUrl, credentials.admin);
    await dismissNoticePopups(adminPage);

    await adminPage.goto(`${webUrl}/note`, { waitUntil: 'load' });
    await adminPage.getByRole('tab', { name: '보낸 쪽지함', exact: true }).click();
    await adminPage.getByText('주간 업무 보고 자료 검토 요청').first().waitFor({ state: 'visible', timeout: 20_000 });
    await adminPage.getByRole('button', { name: /쪽지 열기/ }).first().click();
    const sentDlg = adminPage.getByRole('dialog', { name: '쪽지 상세 정보' });
    await sentDlg.waitFor({ state: 'visible', timeout: 15_000 });
    await pause(200);
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'note-sent-detail',
      file: 'note-sent-detail.png',
      caption: '보낸 쪽지 상세 모달(수신자별 읽음 여부)',
      audience: 'user',
      route: '/note',
      expectRoute: { pathname: '/note', dialog: true },
      badges: [],
    });
    await adminCtx.close();
  } finally {
    await browser.close();
  }
  return { manifestShots, browserVersion };
}
