/**
 * 댓글(`comment`) 도메인 매뉴얼 격리 캡처 플러그인(4장: 사용자 2장 + 관리자 2장).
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

export const moduleId = 'comment';

function extractId(res, field) {
  if (typeof res?.data === 'string' || typeof res?.data === 'number') return res.data;
  if (res?.data && res.data[field] !== undefined) return res.data[field];
  return null;
}

async function seedCommentData(apiUrl, credentials) {
  const api = await createApiClient(apiUrl);
  const adminToken = await api.login(credentials.admin.id, credentials.admin.password);
  const userToken = await api.login(credentials.user.id, credentials.user.password);

  const postRes = await api.call('POST', '/boards/posts', {
    token: userToken,
    body: {
      bbsId: 'BBSMSTR_CCCCCCCCCCCC',
      pstTtl: '댓글·만족도 매뉴얼 시연 게시글',
      pstCn: '<p>댓글 작성·수정·삭제와 익명 만족도 별점 평가를 확인하는 예시 글입니다.</p>',
      useYn: 'Y',
    },
  });
  const pstSn = extractId(postRes, 'pstSn');
  if (!pstSn) throw fail('댓글 시연용 게시글 ID 를 받지 못했습니다.');

  await api.call('POST', '/comments', {
    token: userToken,
    body: { bbsId: 'BBSMSTR_CCCCCCCCCCCC', pstSn, ansCn: '초안 검토 후 추가 의견을 남기겠습니다.' },
  });
  await api.call('POST', '/comments', {
    token: adminToken,
    body: { bbsId: 'BBSMSTR_CCCCCCCCCCCC', pstSn, ansCn: '확인했습니다. 일정에 맞춰 진행해 주세요.' },
  });
  await api.call('POST', `/boards/BBSMSTR_CCCCCCCCCCCC/posts/${pstSn}/satisfactions`, {
    token: userToken,
    body: { dgstfnScr: 5, dgstfnCn: '정리된 안내가 업무에 큰 도움이 됐습니다.', useYn: 'Y' },
  });
  await api.call('POST', `/boards/BBSMSTR_CCCCCCCCCCCC/posts/${pstSn}/satisfactions`, {
    token: adminToken,
    body: { dgstfnScr: 4, dgstfnCn: '세부 절차 항목이 명확합니다.', useYn: 'Y' },
  });
  return { pstSn };
}

export async function run({ apiUrl, webUrl, chromium, credentials, shotsDir }) {
  const seeded = await seedCommentData(apiUrl, credentials);
  const manifestShots = [];
  const browser = await chromium.launch({ headless: true });
  const browserVersion = browser.version();
  try {
    // 1~2. 사용자: 댓글 구역 / 만족도 구역 크롭
    const userCtx = await browser.newContext(CONTEXT_OPTIONS);
    const userPage = await userCtx.newPage();
    userPage.setDefaultTimeout(20_000);
    await loginViaUi(userPage, webUrl, credentials.user);
    await dismissNoticePopups(userPage);

    await userPage.goto(`${webUrl}/admin/community/boards/detail?bbsId=BBSMSTR_CCCCCCCCCCCC&pstSn=${seeded.pstSn}`, { waitUntil: 'load' });
    await userPage.getByText('초안 검토 후 추가 의견을 남기겠습니다.').first().waitFor({ state: 'visible', timeout: 20_000 });
    const commentHeading = userPage.getByRole('heading', { name: '댓글', exact: true }).first();
    const commentSection = commentHeading.locator('xpath=ancestor::div[contains(@class,"space-y-3")][1]');
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'comment-user-section',
      file: 'comment-user-section.png',
      caption: '게시글 상세 — 댓글 구역',
      audience: 'user',
      route: '/admin/community/boards/detail',
      expectRoute: { pathname: '/admin/community/boards/detail' },
      cropLocator: commentSection,
      badges: [
        { num: '①', locator: commentHeading },
        { num: '②', locator: commentSection.getByText('초안 검토 후 추가 의견을 남기겠습니다.').first() },
        { num: '③', locator: commentSection.getByRole('button', { name: '댓글 등록', exact: true }), anchor: 'top-right' },
      ],
    });

    await userPage.getByText('정리된 안내가 업무에 큰 도움이 됐습니다.').first().waitFor({ state: 'visible', timeout: 20_000 });
    const satisfyHeading = userPage.getByRole('heading', { name: /^만족도/ }).first();
    const satisfySection = satisfyHeading.locator('xpath=ancestor::section[1]');
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'comment-user-satisfaction',
      file: 'comment-user-satisfaction.png',
      caption: '게시글 상세 — 만족도 평가 구역',
      audience: 'user',
      route: '/admin/community/boards/detail',
      expectRoute: { pathname: '/admin/community/boards/detail' },
      cropLocator: satisfySection,
      badges: [
        { num: '①', locator: satisfyHeading },
        { num: '②', locator: satisfySection.getByRole('button', { name: '만족도 등록', exact: true }), anchor: 'top-right' },
        { num: '③', locator: satisfySection.getByText('세부 절차 항목이 명확합니다.').first() },
      ],
    });
    await userCtx.close();

    // 3~4. 관리자: 댓글 및 평가 관리 목록 + 상세 패널
    const adminCtx = await browser.newContext(CONTEXT_OPTIONS);
    const adminPage = await adminCtx.newPage();
    adminPage.setDefaultTimeout(20_000);
    await loginViaUi(adminPage, webUrl, credentials.admin);
    await dismissNoticePopups(adminPage);

    await adminPage.goto(`${webUrl}/admin/system/comments`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '댓글 및 평가 관리', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const commentTable = adminPage.getByRole('table').first();
    await commentTable.getByText('초안 검토 후 추가 의견을 남기겠습니다.').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'comment-admin-list',
      file: 'comment-admin-list.png',
      caption: '댓글 및 평가 관리 목록 화면',
      audience: 'admin',
      route: '/admin/system/comments',
      expectRoute: { pathname: '/admin/system/comments', heading: '댓글 및 평가 관리' },
      fullPage: true,
      badges: [
        { num: '①', locator: adminPage.getByRole('combobox').first() },
        { num: '②', locator: adminPage.getByRole('button', { name: '현재 페이지 엑셀 내보내기', exact: true }), anchor: 'top-right' },
        { num: '③', locator: commentTable },
      ],
    });

    await commentTable.getByRole('button', { name: /상세 열기/ }).first().click();
    await adminPage.getByRole('heading', { name: '선택한 댓글 상세', exact: true }).waitFor({ state: 'visible', timeout: 15_000 });
    await pause(200);
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'comment-admin-detail',
      file: 'comment-admin-detail.png',
      caption: '선택한 댓글 상세 패널',
      audience: 'admin',
      route: '/admin/system/comments',
      expectRoute: { pathname: '/admin/system/comments', heading: '댓글 및 평가 관리' },
      fullPage: true,
      badges: [],
    });
    await adminCtx.close();
  } finally {
    await browser.close();
  }
  return { manifestShots, browserVersion };
}
