/**
 * 스크랩(`scrap`) 도메인 매뉴얼 격리 캡처 플러그인(5장: 사용자 5장).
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

export const moduleId = 'scrap';

function extractId(res, field) {
  if (typeof res?.data === 'string' || typeof res?.data === 'number') return res.data;
  if (res?.data && res.data[field] !== undefined) return res.data[field];
  return null;
}

async function seedScrapData(apiUrl, credentials) {
  const api = await createApiClient(apiUrl);
  const userToken = await api.login(credentials.user.id, credentials.user.password);

  // 활성 게시글(스크랩 버튼 시연용)
  const activePostSn = extractId(await api.call('POST', '/boards/posts', {
    token: userToken,
    body: {
      bbsId: 'BBSMSTR_DDDDDDDDDDDD',
      pstTtl: '연차 신청 절차 안내(스크랩 시연)',
      pstCn: '<p>게시글 상세의 스크랩 버튼을 확인하기 위한 안내 글입니다.</p>',
      useYn: 'Y',
    },
  }), 'pstSn');
  if (!activePostSn) throw fail('스크랩 시연용 게시글 ID 를 받지 못했습니다.');

  // 삭제 예정 게시글 → 스크랩 저장 후 삭제해 targetAvailable === false 상태 생성
  const doomedPostSn = extractId(await api.call('POST', '/boards/posts', {
    token: userToken,
    body: {
      bbsId: 'BBSMSTR_DDDDDDDDDDDD',
      pstTtl: '지난 분기 임시 안내(원본 삭제 예시)',
      pstCn: '<p>원본 삭제 경고를 확인하기 위한 임시 글입니다.</p>',
      useYn: 'Y',
    },
  }), 'pstSn');
  if (doomedPostSn) {
    await api.call('POST', '/scraps', {
      token: userToken,
      body: {
        scrapNm: '지난 분기 임시 안내',
        scrapUrl: `/admin/community/boards/detail?bbsId=BBSMSTR_DDDDDDDDDDDD&pstSn=${doomedPostSn}`,
        scrapExpln: 'Q&A 게시판 - 원본 삭제 후 경고 확인용',
        useYn: 'Y',
      },
    }).catch(() => null);
    await api.call('DELETE', `/boards/BBSMSTR_DDDDDDDDDDDD/posts/${doomedPostSn}`, { token: userToken }).catch(() => null);
  }

  // 외부 URL 스크랩
  await api.call('POST', '/scraps', {
    token: userToken,
    body: {
      scrapNm: '전자정부 표준프레임워크 포털',
      scrapUrl: 'https://www.egovframe.go.kr',
      scrapExpln: '공통 컴포넌트 가이드 참고용',
      useYn: 'Y',
    },
  }).catch(() => null);

  return { activePostSn };
}

export async function run({ apiUrl, webUrl, chromium, credentials, shotsDir }) {
  const seeded = await seedScrapData(apiUrl, credentials);
  const manifestShots = [];
  const browser = await chromium.launch({ headless: true });
  const browserVersion = browser.version();
  try {
    const userCtx = await browser.newContext(CONTEXT_OPTIONS);
    const userPage = await userCtx.newPage();
    userPage.setDefaultTimeout(20_000);
    await loginViaUi(userPage, webUrl, credentials.user);
    await dismissNoticePopups(userPage);

    // 1. scrap-01-board-detail-action
    await userPage.goto(`${webUrl}/admin/community/boards/detail?bbsId=BBSMSTR_DDDDDDDDDDDD&pstSn=${seeded.activePostSn}`, { waitUntil: 'load' });
    await userPage.getByText('연차 신청 절차 안내(스크랩 시연)').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'scrap-01-board-detail-action',
      file: 'scrap-01-board-detail-action.png',
      caption: '게시글 상세 — 스크랩 버튼',
      audience: 'user',
      route: '/admin/community/boards/detail',
      expectRoute: { pathname: '/admin/community/boards/detail' },
      cropLocator: userPage.getByRole('button', { name: /게시글 스크랩/ }).locator('xpath=ancestor::div[1]'),
      badges: [],
    });

    // 2. scrap-03-hub-tab
    await userPage.goto(`${webUrl}/admin/collaboration/scraps`, { waitUntil: 'load' });
    await userPage.getByText('전자정부 표준프레임워크 포털').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'scrap-03-hub-tab',
      file: 'scrap-03-hub-tab.png',
      caption: '협업 및 네트워크 허브 — 스크랩 탭',
      audience: 'user',
      route: '/admin/collaboration/scraps',
      expectRoute: { pathname: '/admin/collaboration/scraps' },
      fullPage: true,
      badges: [
        { num: '①', locator: userPage.locator('#collab-tab-SCRAPS') },
        { num: '②', locator: userPage.getByRole('button', { name: '스크랩 등록', exact: true }), anchor: 'top-right' },
        { num: '③', locator: userPage.getByRole('table', { name: '스크랩 목록' }) },
      ],
    });

    // 3. scrap-04-create-modal
    await userPage.getByRole('button', { name: '스크랩 등록', exact: true }).click();
    const createDlg = userPage.getByRole('dialog', { name: '스크랩 등록' });
    await createDlg.waitFor({ state: 'visible', timeout: 10_000 });
    await createDlg.locator('#scrapNm').fill('디지털정부 가이드라인');
    await createDlg.locator('#scrapUrl').fill('https://www.mois.go.kr');
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'scrap-04-create-modal',
      file: 'scrap-04-create-modal.png',
      caption: '스크랩 등록 모달',
      audience: 'user',
      route: '/admin/collaboration/scraps',
      expectRoute: { pathname: '/admin/collaboration/scraps', dialog: true },
      badges: [],
    });
    await createDlg.getByRole('button', { name: '취소', exact: true }).click();
    await pause(200);
    const discardBtn = userPage.getByRole('button', { name: /버리기|확인|닫기/ }).last();
    if (await discardBtn.isVisible().catch(() => false)) await discardBtn.click().catch(() => null);

    // 4. scrap-05-list-page
    await userPage.goto(`${webUrl}/admin/collaboration/scraps/selectScrapList`, { waitUntil: 'load' });
    await userPage.getByRole('heading', { level: 1, name: '스크랩 목록', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    await userPage.getByText(/원본 글을 지금은 열 수 없습니다/).first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'scrap-05-list-page',
      file: 'scrap-05-list-page.png',
      caption: '스크랩 전체 목록 화면(원본 삭제 경고 포함)',
      audience: 'user',
      route: '/admin/collaboration/scraps/selectScrapList',
      expectRoute: { pathname: '/admin/collaboration/scraps/selectScrapList', heading: '스크랩 목록' },
      fullPage: true,
      badges: [],
    });

    // 5. scrap-06-edit-modal
    await userPage.getByRole('button', { name: /수정$/ }).first().click();
    const editDlg = userPage.getByRole('dialog', { name: '스크랩 수정' });
    await editDlg.waitFor({ state: 'visible', timeout: 10_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'scrap-06-edit-modal',
      file: 'scrap-06-edit-modal.png',
      caption: '스크랩 수정 모달',
      audience: 'user',
      route: '/admin/collaboration/scraps/selectScrapList',
      expectRoute: { pathname: '/admin/collaboration/scraps/selectScrapList', dialog: true },
      badges: [],
    });
    await userCtx.close();
  } finally {
    await browser.close();
  }
  return { manifestShots, browserVersion };
}
