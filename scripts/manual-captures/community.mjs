/**
 * 커뮤니티(`community`) 도메인 매뉴얼 격리 캡처 플러그인(5장: 사용자 3장 + 관리자 2장).
 */
import {
  CONTEXT_OPTIONS,
  captureShot,
  createApiClient,
  createSyntheticUserWithToken,
  dismissNoticePopups,
  fail,
  loginViaUi,
  pause,
} from './_shared.mjs';

export const moduleId = 'community';

function extractId(res, field) {
  if (typeof res?.data === 'string' || typeof res?.data === 'number') return res.data;
  if (res?.data && res.data[field] !== undefined) return res.data[field];
  return null;
}

async function seedCommunityData(apiUrl, credentials) {
  const api = await createApiClient(apiUrl);
  const adminToken = await api.login(credentials.admin.id, credentials.admin.password);
  const userToken = await api.login(credentials.user.id, credentials.user.password);
  const test1EsntlId = (await api.call('GET', `/admin/system/users/${encodeURIComponent(credentials.user.id)}`, { token: adminToken }))?.data?.esntlId;
  if (!test1EsntlId) throw fail('TEST1 esntlId 를 받지 못했습니다.');

  // 전용 템플릿 ID (template.mjs 와 충돌 방지)
  const tmpltId = 'TMPLT_CMNTY_W3';
  await api.call('POST', '/admin/system/templates', {
    token: adminToken,
    body: {
      tmpltId,
      tmpltNm: '표준 커뮤니티 템플릿(시연)',
      tmpltSeCd: 'TMPT02',
      tmpltPath: '/templates/community/standard',
      useYn: 'Y',
    },
  }).catch(() => null);

  const c1Res = await api.call('POST', '/admin/content/community', {
    token: adminToken,
    body: {
      cmntyNm: '디지털서비스 연구회',
      cmntyIntroCn: '업무 포털 개선과 사용자 경험 사례를 공유하는 모임입니다.',
      tmpltId,
      useYn: 'Y',
    },
  });
  const cmnty1Sn = extractId(c1Res, 'cmntySn');

  const c2Res = await api.call('POST', '/admin/content/community', {
    token: adminToken,
    body: {
      cmntyNm: '정보보안 실무 협의체',
      cmntyIntroCn: '접근통제·개인정보 보호 기준과 점검 사례를 논의합니다.',
      useYn: 'Y',
    },
  });
  const cmnty2Sn = extractId(c2Res, 'cmntySn');

  const c3Res = await api.call('POST', '/admin/content/community', {
    token: adminToken,
    body: {
      cmntyNm: '2025 포털 개편 TF',
      cmntyIntroCn: '개편 완료 후 종료된 임시 협의 공간입니다.',
      useYn: 'Y',
    },
  });
  const cmnty3Sn = extractId(c3Res, 'cmntySn');
  if (cmnty3Sn) {
    // 방금 만든 커뮤니티라 버전은 0 이다.
    await api.call('DELETE', `/admin/content/community/${cmnty3Sn}?version=0`, { token: adminToken }).catch(() => null);
  }

  if (!cmnty1Sn || !cmnty2Sn) throw fail('커뮤니티 시드 ID 를 받지 못했습니다.');

  // 회원 전용 게시판 연결
  await api.call('POST', '/admin/system/board-masters', {
    token: adminToken,
    body: {
      bbsTtl: '디지털서비스 자료실',
      bbsExpln: '디지털서비스 연구회 승인 회원 전용 게시판',
      bbsTypeCd: 'BBST01',
      bbsAtrbCd: 'BBSA01',
      atchPsbltyFileSz: 0,
      useYn: 'Y',
      cmntySn: cmnty1Sn,
      tmpltId: 'TMPLT_LIST',
    },
  }).catch(() => null);

  // TEST1 을 cmnty1 의 운영자로 지정, cmnty2 에 가입 대기
  await api.call('POST', `/communities/${cmnty1Sn}/join`, { token: userToken }).catch(() => null);
  await api.call('PATCH', `/admin/content/community/${cmnty1Sn}/members/${test1EsntlId}/approve`, { token: adminToken }).catch(() => null);
  await api.call('PUT', `/communities/${cmnty1Sn}/operator/members/${test1EsntlId}/manager`, {
    token: adminToken,
    body: { manager: true },
  }).catch(() => null);
  await api.call('POST', `/communities/${cmnty2Sn}/join`, { token: userToken }).catch(() => null);

  // 전용 합성 신청자(가입 대기 1명) & 일반 회원 1명
  const reqUser = await createSyntheticUserWithToken(api, adminToken, {
    userId: `cmy_req_${Date.now().toString().slice(-5)}`,
    userNm: '박지훈',
    email: 'cmy.req@example.invalid',
  });
  await api.call('POST', `/communities/${cmnty1Sn}/join`, { token: reqUser.token }).catch(() => null);

  const memberUser = await createSyntheticUserWithToken(api, adminToken, {
    userId: `cmy_mbr_${Date.now().toString().slice(-5)}`,
    userNm: '최수빈',
    email: 'cmy.mbr@example.invalid',
  });
  await api.call('POST', `/communities/${cmnty1Sn}/join`, { token: memberUser.token }).catch(() => null);
  await api.call('PATCH', `/admin/content/community/${cmnty1Sn}/members/${memberUser.esntlId}/approve`, { token: adminToken }).catch(() => null);

  return { cmnty1Sn, cmnty2Sn };
}

export async function run({ apiUrl, webUrl, chromium, credentials, shotsDir }) {
  const seeded = await seedCommunityData(apiUrl, credentials);
  const manifestShots = [];
  const browser = await chromium.launch({ headless: true });
  const browserVersion = browser.version();
  try {
    // 1~3. 사용자: 목록, 대기 상세, 운영자 상세
    const userCtx = await browser.newContext(CONTEXT_OPTIONS);
    const userPage = await userCtx.newPage();
    userPage.setDefaultTimeout(20_000);
    await loginViaUi(userPage, webUrl, credentials.user);
    await dismissNoticePopups(userPage);

    await userPage.goto(`${webUrl}/cop/cmy/selectCommunityList`, { waitUntil: 'load' });
    await userPage.getByRole('heading', { level: 1, name: '커뮤니티 목록', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const cmyTable = userPage.getByRole('table', { name: '커뮤니티 목록' });
    await cmyTable.getByText('디지털서비스 연구회').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'community-user-list',
      file: 'community-user-list.png',
      caption: '커뮤니티 목록 화면',
      audience: 'user',
      route: '/cop/cmy/selectCommunityList',
      expectRoute: { pathname: '/cop/cmy/selectCommunityList', heading: '커뮤니티 목록' },
      fullPage: true,
      badges: [
        { num: '①', locator: userPage.getByRole('textbox', { name: '커뮤니티명', exact: true }) },
        { num: '②', locator: userPage.getByRole('group', { name: '조회 범위' }), anchor: 'top-left' },
        { num: '③', locator: cmyTable },
      ],
    });

    await userPage.goto(`${webUrl}/cop/cmy/selectCommunityDetail/${seeded.cmnty2Sn}`, { waitUntil: 'load' });
    await userPage.getByText('가입 승인 대기 중').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'community-user-detail-requested',
      file: 'community-user-detail-requested.png',
      caption: '커뮤니티 상세(가입 승인 대기 상태)',
      audience: 'user',
      route: '/cop/cmy/selectCommunityDetail/[id]',
      expectRoute: { pathname: `/cop/cmy/selectCommunityDetail/${seeded.cmnty2Sn}` },
      fullPage: true,
      badges: [],
    });

    await userPage.goto(`${webUrl}/cop/cmy/selectCommunityDetail/${seeded.cmnty1Sn}`, { waitUntil: 'load' });
    await userPage.getByText('커뮤니티 운영').first().waitFor({ state: 'visible', timeout: 20_000 });
    await userPage.getByText('박지훈').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'community-user-detail-operator',
      file: 'community-user-detail-operator.png',
      caption: '커뮤니티 상세 및 운영자 패널',
      audience: 'user',
      route: '/cop/cmy/selectCommunityDetail/[id]',
      expectRoute: { pathname: `/cop/cmy/selectCommunityDetail/${seeded.cmnty1Sn}` },
      fullPage: true,
      badges: [
        { num: '①', locator: userPage.getByRole('button', { name: '커뮤니티 탈퇴', exact: true }).first(), anchor: 'top-right' },
        { num: '②', locator: userPage.getByText('커뮤니티 게시판').first() },
        { num: '③', locator: userPage.getByRole('group', { name: '회원 상태 필터' }).first(), anchor: 'top-left' },
        { num: '④', locator: userPage.getByRole('button', { name: '소개 저장', exact: true }).first(), anchor: 'top-right' },
      ],
    });
    await userCtx.close();

    // 4~5. 관리자: 커뮤니티 관리 대화상자 & 회원 관리 패널
    const adminCtx = await browser.newContext(CONTEXT_OPTIONS);
    const adminPage = await adminCtx.newPage();
    adminPage.setDefaultTimeout(20_000);
    await loginViaUi(adminPage, webUrl, credentials.admin);
    await dismissNoticePopups(adminPage);

    await adminPage.goto(`${webUrl}/admin/help?tab=COMMUNITY`, { waitUntil: 'load' });
    const manageBtn = adminPage.getByRole('button', { name: '커뮤니티 관리', exact: true });
    await manageBtn.waitFor({ state: 'visible', timeout: 20_000 });
    await manageBtn.click();
    const dlg = adminPage.getByRole('dialog', { name: '커뮤니티 관리' });
    await dlg.getByText('디지털서비스 연구회').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'community-admin-manage-dialog',
      file: 'community-admin-manage-dialog.png',
      caption: '커뮤니티 관리 대화상자',
      audience: 'admin',
      route: '/admin/help',
      expectRoute: { pathname: '/admin/help', tab: 'COMMUNITY', dialog: true },
      badges: [
        { num: '①', locator: dlg.getByRole('list', { name: '커뮤니티 목록' }) },
        { num: '②', locator: dlg.getByRole('textbox', { name: /커뮤니티 이름/ }).first() },
        { num: '③', locator: dlg.getByRole('button', { name: '커뮤니티 등록', exact: true }), anchor: 'top-right' },
      ],
    });

    await dlg.getByRole('button', { name: /디지털서비스 연구회 회원 관리/ }).first().click();
    await dlg.getByText('박지훈').first().waitFor({ state: 'visible', timeout: 20_000 });
    await pause(200);
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'community-admin-members-panel',
      file: 'community-admin-members-panel.png',
      caption: '커뮤니티 관리 — 회원 관리 패널',
      audience: 'admin',
      route: '/admin/help',
      expectRoute: { pathname: '/admin/help', tab: 'COMMUNITY', dialog: true },
      badges: [],
    });
    await adminCtx.close();
  } finally {
    await browser.close();
  }
  return { manifestShots, browserVersion };
}
