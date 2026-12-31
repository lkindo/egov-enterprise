/**
 * 메모 보고(`memoreport`) 도메인 매뉴얼 격리 캡처 플러그인(4장: 사용자 4장).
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

export const moduleId = 'memoreport';

function extractId(res, field) {
  if (typeof res?.data === 'string' || typeof res?.data === 'number') return res.data;
  if (res?.data && res.data[field] !== undefined) return res.data[field];
  return null;
}

async function seedMemoReportData(apiUrl, credentials) {
  const api = await createApiClient(apiUrl);
  const adminToken = await api.login(credentials.admin.id, credentials.admin.password);
  const userToken = await api.login(credentials.user.id, credentials.user.password);

  const adminInfo = (await api.call('GET', `/admin/system/users/${encodeURIComponent(credentials.admin.id)}`, { token: adminToken }))?.data;
  const userInfo = (await api.call('GET', `/admin/system/users/${encodeURIComponent(credentials.user.id)}`, { token: adminToken }))?.data;
  if (!adminInfo?.esntlId || !userInfo?.esntlId) throw fail('사용자 esntlId 를 받지 못했습니다.');

  // admin -> TEST1 (미열람 1건)
  await api.call('POST', '/memo-reports', {
    token: adminToken,
    body: {
      rptTtl: '민원 응대 지연 건 현황 보고',
      rptCn: '처리 현황과 추가 조치 방안을 보고드립니다.',
      rptrId: userInfo.esntlId,
      memoRptYmd: kstYmd(0),
    },
  });

  // TEST1 -> admin (수신자가 열람 후 instructionReadToken 으로 지시 등록)
  const sentSn = extractId(await api.call('POST', '/memo-reports', {
    token: userToken,
    body: {
      rptTtl: '보안 패치 적용 결과 보고',
      rptCn: '금주 정기 패치 대상 시스템 모두 정상 반영했습니다.',
      rptrId: adminInfo.esntlId,
      memoRptYmd: kstYmd(0),
    },
  }), 'memoRptSn');

  if (sentSn) {
    const detail = (await api.call('GET', `/memo-reports/${sentSn}`, { token: adminToken }))?.data;
    if (detail?.instructionReadToken) {
      await api.call('PATCH', `/memo-reports/${sentSn}/instr-cn`, {
        token: adminToken,
        body: {
          drctnMttr: '확인했습니다. 다음 주 재점검 결과를 함께 보고해 주세요.',
          instructionReadToken: detail.instructionReadToken,
        },
      }).catch(() => null);
    }
  }
}

export async function run({ apiUrl, webUrl, chromium, credentials, shotsDir }) {
  await seedMemoReportData(apiUrl, credentials);
  const manifestShots = [];
  const browser = await chromium.launch({ headless: true });
  const browserVersion = browser.version();
  try {
    const userCtx = await browser.newContext(CONTEXT_OPTIONS);
    const userPage = await userCtx.newPage();
    userPage.setDefaultTimeout(20_000);
    await loginViaUi(userPage, webUrl, credentials.user);
    await dismissNoticePopups(userPage);

    // 1. memo-01-received-list (나의 업무 > 결재·보고 > 메모보고 관리)
    await userPage.goto(`${webUrl}/admin/operation/memo-reports`, { waitUntil: 'load' });
    await userPage.getByRole('heading', { level: 1, name: '메모 보고 관리', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const memoTable = userPage.getByRole('table', { name: '메모 보고 목록' });
    await memoTable.getByText('민원 응대 지연 건 현황 보고').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'memo-01-received-list',
      file: 'memo-01-received-list.png',
      caption: '메모 보고 관리 — 수신함 목록 화면',
      audience: 'user',
      route: '/admin/operation/memo-reports',
      expectRoute: { pathname: '/admin/operation/memo-reports', heading: '메모 보고 관리' },
      fullPage: true,
      badges: [
        { num: '①', locator: userPage.getByRole('tablist', { name: '메모 보고 구분', exact: true }) },
        { num: '②', locator: userPage.getByRole('button', { name: '보고 작성', exact: true }), anchor: 'top-right' },
        { num: '③', locator: userPage.getByRole('textbox', { name: '보고 제목', exact: true }) },
        { num: '④', locator: memoTable },
      ],
    });

    // 2. memo-02-compose-modal
    await userPage.getByRole('button', { name: '보고 작성', exact: true }).click();
    const composeDlg = userPage.getByRole('dialog', { name: '보고 작성' });
    await composeDlg.waitFor({ state: 'visible', timeout: 10_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'memo-02-compose-modal',
      file: 'memo-02-compose-modal.png',
      caption: '메모 보고 작성 모달',
      audience: 'user',
      route: '/admin/operation/memo-reports',
      expectRoute: { pathname: '/admin/operation/memo-reports', dialog: true },
      badges: [],
    });
    await composeDlg.getByRole('button', { name: '취소', exact: true }).click();

    // 3. memo-03-recipient-detail (수신함 → 보고 열기 → 지시사항 남기기)
    await memoTable.getByRole('button', { name: /보고 열기/ }).first().click();
    const recvDlg = userPage.getByRole('dialog').last();
    await recvDlg.getByText(/지시사항 남기기/).first().waitFor({ state: 'visible', timeout: 15_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'memo-03-recipient-detail',
      file: 'memo-03-recipient-detail.png',
      caption: '수신자 상세 모달(열람 기록 및 지시사항 남기기)',
      audience: 'user',
      route: '/admin/operation/memo-reports',
      expectRoute: { pathname: '/admin/operation/memo-reports', dialog: true },
      badges: [],
    });
    await recvDlg.getByRole('button', { name: '닫기', exact: true }).first().click();

    // 4. memo-04-sent-instructed (발신함 → 지시 달린 보고 상세)
    await userPage.goto(`${webUrl}/admin/operation/memo-reports?tab=MY`, { waitUntil: 'load' });
    await memoTable.getByText('보안 패치 적용 결과 보고').first().waitFor({ state: 'visible', timeout: 20_000 });
    await memoTable.getByRole('button', { name: /보고 열기/ }).first().click();
    const sentDlg = userPage.getByRole('dialog').last();
    await sentDlg.getByText(/지시가 달린 보고는 고칠 수 없습니다/).first().waitFor({ state: 'visible', timeout: 15_000 });
    await pause(200);
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'memo-04-sent-instructed',
      file: 'memo-04-sent-instructed.png',
      caption: '지시가 달린 보고 상세(수정·삭제 잠금 안내)',
      audience: 'user',
      route: '/admin/operation/memo-reports',
      expectRoute: { pathname: '/admin/operation/memo-reports', tab: 'MY', dialog: true },
      badges: [],
    });
    await userCtx.close();
  } finally {
    await browser.close();
  }
  return { manifestShots, browserVersion };
}
