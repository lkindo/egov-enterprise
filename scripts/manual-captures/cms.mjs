/**
 * 콘텐츠 페이지(`cms`) 도메인 매뉴얼 격리 캡처 플러그인(6장: 사용자 2장 + 관리자 4장).
 * HOME_INTRO 전역 상태를 바꾸지 않으며, 재실행/--module all 시 멱등하게 동작한다.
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

export const moduleId = 'cms';

function extractId(res, field) {
  if (typeof res?.data === 'string' || typeof res?.data === 'number') return res.data;
  if (res?.data && res.data[field] !== undefined) return res.data[field];
  return null;
}

function buildDoc(headingText, bodyText, extraLinks = null) {
  const section1 = {
    id: 's-cms-1',
    label: '안내 본문',
    layout: extraLinks ? 'two' : 'one',
    tone: 'default',
    spacing: 'normal',
    cells: [
      {
        kind: 'rich',
        doc: {
          type: 'doc',
          content: [
            { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: headingText }] },
            { type: 'paragraph', content: [{ type: 'text', text: bodyText }] },
          ],
        },
      },
      ...(extraLinks ? [{ kind: 'links', items: extraLinks }] : []),
    ],
  };
  return { schemaVersion: 1, sections: [section1] };
}

async function seedCmsData(apiUrl, credentials) {
  const api = await createApiClient(apiUrl);
  const adminToken = await api.login(credentials.admin.id, credentials.admin.password);

  const existing = (await api.call('GET', '/admin/system/content-pages?keyword=portal-guide-w3&page=1&size=10', { token: adminToken }))?.data?.list ?? [];
  let pubSn = existing.find((p) => p.contsPathNm === 'portal-guide-w3')?.contsSn ?? null;
  if (!pubSn) {
    const createPub = await api.call('POST', '/admin/system/content-pages', {
      token: adminToken,
      body: {
        contsPathNm: 'portal-guide-w3',
        contsTtl: '포털 이용 안내',
        contsExpln: '신규 사용자를 위한 기본 업무 안내 페이지입니다.',
        document: buildDoc('업무 포털 시작하기', '상단 메뉴에서 나의 업무와 소통·지식 메뉴를 바로 열 수 있습니다.'),
      },
    });
    pubSn = extractId(createPub, 'contsSn');
    if (!pubSn) throw fail('게시 안내 페이지 ID 를 받지 못했습니다.');
    await api.call('POST', `/admin/system/content-pages/${pubSn}/publish`, {
      token: adminToken,
      body: { version: 0, rvsnRsn: '최초 게시' },
    });
    const detail1 = (await api.call('GET', `/admin/system/content-pages/${pubSn}`, { token: adminToken }))?.data;
    await api.call('PUT', `/admin/system/content-pages/${pubSn}/draft`, {
      token: adminToken,
      body: {
        contsPathNm: 'portal-guide-w3',
        contsTtl: '포털 이용 안내',
        contsExpln: '신규 사용자를 위한 기본 업무 안내 페이지입니다.',
        version: detail1.version,
        document: buildDoc(
          '업무 포털 시작하기',
          '자주 쓰는 도움말과 안내 페이지 목록을 오른쪽 바로가기에서 확인해 주세요.',
          [
            { title: '도움말 센터', url: '/help' },
            { title: '전체 안내 페이지', url: '/pages' },
          ],
        ),
      },
    });
    const detail2 = (await api.call('GET', `/admin/system/content-pages/${pubSn}`, { token: adminToken }))?.data;
    await api.call('POST', `/admin/system/content-pages/${pubSn}/publish`, {
      token: adminToken,
      body: { version: detail2.version, rvsnRsn: '바로가기 영역 추가' },
    });
  }

  // 초안 페이지 (게시 모달 시연용)
  const existingDraft = (await api.call('GET', '/admin/system/content-pages?keyword=draft-sample-w3&page=1&size=10', { token: adminToken }))?.data?.list ?? [];
  let draftSn = existingDraft.find((p) => p.contsPathNm === 'draft-sample-w3')?.contsSn ?? null;
  if (!draftSn) {
    const createDraft = await api.call('POST', '/admin/system/content-pages', {
      token: adminToken,
      body: {
        contsPathNm: 'draft-sample-w3',
        contsTtl: '작성 중인 안내 페이지',
        contsExpln: '게시 전 검토 중인 초안 샘플입니다.',
        document: buildDoc('작성 중 안내', '검토가 끝나면 게시하기 버튼으로 사용자에게 공개할 수 있습니다.'),
      },
    });
    draftSn = extractId(createDraft, 'contsSn');
  }

  return { pubSn, draftSn };
}

export async function run({ apiUrl, webUrl, chromium, credentials, shotsDir }) {
  await seedCmsData(apiUrl, credentials);
  const manifestShots = [];
  const browser = await chromium.launch({ headless: true });
  const browserVersion = browser.version();
  try {
    // 1~2. 사용자: 목록·상세
    const userCtx = await browser.newContext(CONTEXT_OPTIONS);
    const userPage = await userCtx.newPage();
    userPage.setDefaultTimeout(20_000);
    await loginViaUi(userPage, webUrl, credentials.user);
    await dismissNoticePopups(userPage);

    await userPage.goto(`${webUrl}/pages`, { waitUntil: 'load' });
    await userPage.getByRole('heading', { level: 1, name: '안내 페이지', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    await userPage.getByText('포털 이용 안내').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'cms-user-list',
      file: 'cms-user-list.png',
      caption: '안내 페이지 목록 화면',
      audience: 'user',
      route: '/pages',
      expectRoute: { pathname: '/pages', heading: '안내 페이지' },
      fullPage: true,
      badges: [
        { num: '①', locator: userPage.getByRole('textbox', { name: '제목·요약', exact: true }) },
        { num: '②', locator: userPage.getByRole('link', { name: '포털 이용 안내' }).first() },
      ],
    });

    await userPage.goto(`${webUrl}/pages/portal-guide-w3`, { waitUntil: 'load' });
    await userPage.getByRole('heading', { level: 1, name: '포털 이용 안내', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'cms-user-detail',
      file: 'cms-user-detail.png',
      caption: '안내 페이지 상세 화면',
      audience: 'user',
      route: '/pages/[slug]',
      expectRoute: { pathname: '/pages/portal-guide-w3', heading: '포털 이용 안내' },
      fullPage: true,
      badges: [],
    });
    await userCtx.close();

    // 3~6. 관리자: 목록·편집기, 새 페이지 모달, 게시 모달, 이력 모달
    const adminCtx = await browser.newContext(CONTEXT_OPTIONS);
    const adminPage = await adminCtx.newPage();
    adminPage.setDefaultTimeout(20_000);
    await loginViaUi(adminPage, webUrl, credentials.admin);
    await dismissNoticePopups(adminPage);

    await adminPage.goto(`${webUrl}/admin/system/content-pages`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '콘텐츠 페이지', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const pubItem = adminPage.getByRole('button', { name: /포털 이용 안내/ }).first();
    await pubItem.waitFor({ state: 'visible', timeout: 20_000 });
    await pubItem.click();
    await adminPage.getByRole('button', { name: /게시 이력/ }).first().waitFor({ state: 'visible', timeout: 15_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'cms-admin-list-editor',
      file: 'cms-admin-list-editor.png',
      caption: '콘텐츠 페이지 목록 및 편집기',
      audience: 'admin',
      route: '/admin/system/content-pages',
      expectRoute: { pathname: '/admin/system/content-pages', heading: '콘텐츠 페이지' },
      fullPage: true,
      badges: [
        { num: '①', locator: adminPage.getByRole('button', { name: '새 페이지', exact: true }), anchor: 'top-right' },
        { num: '②', locator: adminPage.getByRole('textbox', { name: /제목 또는 주소/ }).first() },
        { num: '③', locator: adminPage.getByRole('button', { name: '초안 저장', exact: true }).first(), anchor: 'top-left' },
        { num: '④', locator: adminPage.getByText('메뉴에 추가', { exact: true }).first(), anchor: 'top-right' },
      ],
    });

    await adminPage.getByRole('button', { name: '새 페이지', exact: true }).click();
    const createDlg = adminPage.getByRole('dialog', { name: '새 콘텐츠 페이지' });
    await createDlg.waitFor({ state: 'visible', timeout: 10_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'cms-admin-create-dialog',
      file: 'cms-admin-create-dialog.png',
      caption: '새 콘텐츠 페이지 모달',
      audience: 'admin',
      route: '/admin/system/content-pages',
      expectRoute: { pathname: '/admin/system/content-pages', dialog: true },
      badges: [],
    });
    await createDlg.getByRole('button', { name: '취소', exact: true }).click();
    await createDlg.waitFor({ state: 'hidden', timeout: 10_000 });

    // 게시 이력 모달
    await adminPage.getByRole('button', { name: /게시 이력/ }).first().click();
    const revDlg = adminPage.getByRole('dialog', { name: '게시 이력' });
    await revDlg.waitFor({ state: 'visible', timeout: 10_000 });
    await pause(200);
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'cms-admin-revisions-dialog',
      file: 'cms-admin-revisions-dialog.png',
      caption: '게시 이력 모달',
      audience: 'admin',
      route: '/admin/system/content-pages',
      expectRoute: { pathname: '/admin/system/content-pages', dialog: true },
      badges: [],
    });
    await adminPage.keyboard.press('Escape');
    await revDlg.waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => null);

    // 초안 선택 → 게시 모달
    const draftItem = adminPage.getByRole('button', { name: /작성 중인 안내 페이지/ }).first();
    await draftItem.click();
    await adminPage.getByRole('button', { name: '게시하기', exact: true }).first().waitFor({ state: 'visible', timeout: 15_000 });
    await adminPage.getByRole('button', { name: '게시하기', exact: true }).first().click();
    const pubDlg = adminPage.getByRole('dialog', { name: /초안 게시|게시/ }).last();
    await pubDlg.waitFor({ state: 'visible', timeout: 10_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'cms-admin-publish-dialog',
      file: 'cms-admin-publish-dialog.png',
      caption: '저장한 초안 게시 모달',
      audience: 'admin',
      route: '/admin/system/content-pages',
      expectRoute: { pathname: '/admin/system/content-pages', dialog: true },
      badges: [],
    });
    await adminCtx.close();
  } finally {
    await browser.close();
  }
  return { manifestShots, browserVersion };
}
