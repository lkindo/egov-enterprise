/**
 * 도움말·온라인 매뉴얼(`help`) 도메인 매뉴얼 격리 캡처 플러그인(8장: 사용자 4장 + 관리자 4장).
 * FAQ 시드 작성 전에 NOTICE_EDIT/FAQ_EDIT 를 멱등하게 보장한다.
 */
import {
  CONTEXT_OPTIONS,
  captureShot,
  createApiClient,
  dismissNoticePopups,
  ensureOperationGrants,
  loginViaUi,
  pause,
} from './_shared.mjs';

export const moduleId = 'help';

async function seedHelpData(apiUrl, credentials) {
  const api = await createApiClient(apiUrl);
  const adminToken = await api.login(credentials.admin.id, credentials.admin.password);
  const userToken = await api.login(credentials.user.id, credentials.user.password);

  await ensureOperationGrants(api, adminToken, {
    groupCode: 'ROLE_PORTAL_AUDIT',
    groupName: '포털 감사 열람',
    description: '로그·운영 및 매뉴얼 점검용 권한 그룹',
    operationCodes: ['NOTICE_EDIT', 'FAQ_EDIT'],
    assignUserIds: [credentials.admin.id],
  });

  // 공개 FAQ 2건 (BBSMSTR_AAAAAAAAAAAA)
  await api.call('POST', '/boards/posts', {
    token: adminToken,
    body: {
      bbsId: 'BBSMSTR_AAAAAAAAAAAA',
      pstTtl: '비밀번호를 잊어버렸을 때 어떻게 초기화하나요?',
      pstCn: '<p>로그인 실패 5회로 잠긴 계정이나 분실 계정은 권한 관리자에게 초기화를 요청해 주세요.</p>',
      scrtYn: 'N',
      useYn: 'Y',
    },
  }).catch(() => null);
  await api.call('POST', '/boards/posts', {
    token: adminToken,
    body: {
      bbsId: 'BBSMSTR_AAAAAAAAAAAA',
      pstTtl: '권한 그룹은 어디에서 확인하나요?',
      pstCn: '<p>관리 센터의 권한 그룹 관리 화면에서 그룹별 권한과 배정 현황을 조회할 수 있습니다.</p>',
      scrtYn: 'N',
      useYn: 'Y',
    },
  }).catch(() => null);

  // 1:1 비밀 문의 1건 (일반 사용자)
  await api.call('POST', '/boards/posts', {
    token: userToken,
    body: {
      bbsId: 'BBSMSTR_DDDDDDDDDDDD',
      pstTtl: '신규 부서 메뉴 표시 여부 비공개 문의',
      pstCn: '<p>부서 이동 후 업무 메뉴 노출 시점을 비공개로 문의드립니다.</p>',
      scrtYn: 'Y',
      useYn: 'Y',
    },
  }).catch(() => null);

  // HPCM 도움말 2건
  await api.call('POST', '/help/hpcm', {
    token: adminToken,
    body: {
      hlpSeCd: 'GNR',
      hlpDfn: '로그인 및 계정 잠금 해제 안내',
      hlpExpln: '비밀번호 5회 오류 시 관리자에게 초기화를 요청하세요.\n임시 비밀번호로 로그인하면 즉시 새 비밀번호로 변경합니다.',
    },
  }).catch(() => null);
  await api.call('POST', '/help/hpcm', {
    token: adminToken,
    body: {
      hlpSeCd: 'BBS',
      hlpDfn: '게시판 첨부파일 허용 기준 안내',
      hlpExpln: '파일 1개당 기본 10MB, 1회 요청당 50MB·20개까지 첨부할 수 있습니다.',
    },
  }).catch(() => null);

  // 온라인 매뉴얼 2건
  await api.call('POST', '/help/manuals', {
    token: adminToken,
    body: {
      onlnMnlNm: '전자결재 기안·승인 매뉴얼',
      onlnMnlSeCd: 'GNR',
      onlnMnlDfn: '/approvals',
      onlnMnlExpln: '1. 내 결재함으로 이동합니다.\n2. 새 결재 기안을 눌러 단계와 결재자를 지정하고 상신합니다.',
    },
  }).catch(() => null);
  await api.call('POST', '/help/manuals', {
    token: adminToken,
    body: {
      onlnMnlNm: '시스템 정책 관리 매뉴얼',
      onlnMnlSeCd: 'GNR',
      onlnMnlDfn: '/admin/system/policies',
      onlnMnlExpln: '개인정보 처리방침 및 서비스 이용약관 버전을 관리합니다.',
    },
  }).catch(() => null);
}

export async function run({ apiUrl, webUrl, chromium, credentials, shotsDir }) {
  await seedHelpData(apiUrl, credentials);
  const manifestShots = [];
  const browser = await chromium.launch({ headless: true });
  const browserVersion = browser.version();
  try {
    // 1~4. 사용자: FAQ, 도움말(guide), 1:1 Q&A, 1:1 문의 모달
    const userCtx = await browser.newContext(CONTEXT_OPTIONS);
    const userPage = await userCtx.newPage();
    userPage.setDefaultTimeout(20_000);
    await loginViaUi(userPage, webUrl, credentials.user);
    await dismissNoticePopups(userPage);

    await userPage.goto(`${webUrl}/help`, { waitUntil: 'load' });
    await userPage.getByRole('heading', { level: 1, name: '도움말', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    await userPage.getByText('비밀번호를 잊어버렸을 때 어떻게 초기화하나요?').first().waitFor({ state: 'visible', timeout: 20_000 });
    await userPage.getByText('비밀번호를 잊어버렸을 때 어떻게 초기화하나요?').first().click();
    await pause(300);
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'help-user-faq',
      file: 'help-user-faq.png',
      caption: '도움말 센터 — FAQ 자주 묻는 질문 탭',
      audience: 'user',
      route: '/help',
      expectRoute: { pathname: '/help', heading: '도움말' },
      fullPage: true,
      badges: [
        { num: '①', locator: userPage.getByRole('link', { name: '개인정보 처리 방침' }).first() },
        { num: '②', locator: userPage.getByRole('tablist').first(), anchor: 'top-left' },
        { num: '③', locator: userPage.getByRole('textbox', { name: '도움말 키워드 검색', exact: true }).first() },
        { num: '④', locator: userPage.getByText('권한 그룹은 어디에서 확인하나요?').first() },
      ],
    });

    await userPage.getByRole('tab', { name: '도움말', exact: true }).click();
    await userPage.getByText('로그인 및 계정 잠금 해제 안내').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'help-user-guide',
      file: 'help-user-guide.png',
      caption: '도움말 센터 — 도움말 탭',
      audience: 'user',
      route: '/help',
      expectRoute: { pathname: '/help', heading: '도움말' },
      fullPage: true,
      badges: [],
    });

    await userPage.getByRole('tab', { name: '1:1 Q&A 문의', exact: true }).click();
    await userPage.getByText('신규 부서 메뉴 표시 여부 비공개 문의').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'help-user-qna',
      file: 'help-user-qna.png',
      caption: '도움말 센터 — 1:1 Q&A 문의 탭',
      audience: 'user',
      route: '/help',
      expectRoute: { pathname: '/help', heading: '도움말' },
      fullPage: true,
      badges: [],
    });

    await userPage.getByRole('button', { name: '새로운 문의 작성', exact: true }).click();
    const qnaDlg = userPage.getByRole('dialog', { name: '1:1 문의 작성' });
    await qnaDlg.waitFor({ state: 'visible', timeout: 10_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'help-user-qna-modal',
      file: 'help-user-qna-modal.png',
      caption: '1:1 문의 작성 모달',
      audience: 'user',
      route: '/help',
      expectRoute: { pathname: '/help', dialog: true },
      badges: [],
    });
    await qnaDlg.getByRole('button', { name: '취소', exact: true }).click();
    await userCtx.close();

    // 5~8. 관리자: HPCM 목록·모달, 온라인 매뉴얼 목록·모달
    const adminCtx = await browser.newContext(CONTEXT_OPTIONS);
    const adminPage = await adminCtx.newPage();
    adminPage.setDefaultTimeout(20_000);
    await loginViaUi(adminPage, webUrl, credentials.admin);
    await dismissNoticePopups(adminPage);

    await adminPage.goto(`${webUrl}/admin/system/hpcm`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: /도움말 콘텐츠 관리/ }).waitFor({ state: 'visible', timeout: 20_000 });
    const hpcmTable = adminPage.getByRole('table', { name: '도움말 콘텐츠 목록' });
    await hpcmTable.getByText('로그인 및 계정 잠금 해제 안내').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'help-admin-hpcm-list',
      file: 'help-admin-hpcm-list.png',
      caption: '도움말 콘텐츠 관리 목록 화면',
      audience: 'admin',
      route: '/admin/system/hpcm',
      expectRoute: { pathname: '/admin/system/hpcm' },
      fullPage: true,
      badges: [
        { num: '①', locator: adminPage.getByRole('button', { name: '콘텐츠 등록', exact: true }), anchor: 'top-right' },
        { num: '②', locator: adminPage.getByRole('textbox', { name: '도움말 명칭', exact: true }) },
        { num: '③', locator: hpcmTable },
      ],
    });

    await adminPage.getByRole('button', { name: '콘텐츠 등록', exact: true }).click();
    const hpcmDlg = adminPage.getByRole('dialog', { name: '도움말 콘텐츠 등록' });
    await hpcmDlg.waitFor({ state: 'visible', timeout: 10_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'help-admin-hpcm-modal',
      file: 'help-admin-hpcm-modal.png',
      caption: '도움말 콘텐츠 등록 모달',
      audience: 'admin',
      route: '/admin/system/hpcm',
      expectRoute: { pathname: '/admin/system/hpcm', dialog: true },
      badges: [],
    });
    await hpcmDlg.getByRole('button', { name: '취소', exact: true }).click();

    await adminPage.goto(`${webUrl}/admin/uss/olh/online-manual`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '온라인 매뉴얼 관리', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const manualTable = adminPage.getByRole('table', { name: '온라인 매뉴얼 목록' });
    await manualTable.getByText('전자결재 기안·승인 매뉴얼').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'help-admin-manual-list',
      file: 'help-admin-manual-list.png',
      caption: '온라인 매뉴얼 관리 목록 화면',
      audience: 'admin',
      route: '/admin/uss/olh/online-manual',
      expectRoute: { pathname: '/admin/uss/olh/online-manual', heading: '온라인 매뉴얼 관리' },
      fullPage: true,
      badges: [
        { num: '①', locator: adminPage.getByRole('button', { name: '새 매뉴얼 등록', exact: true }), anchor: 'top-right' },
        { num: '②', locator: adminPage.getByRole('textbox', { name: '매뉴얼 명', exact: true }) },
        { num: '③', locator: manualTable },
      ],
    });

    await adminPage.getByRole('button', { name: '새 매뉴얼 등록', exact: true }).click();
    const manualDlg = adminPage.getByRole('dialog', { name: '매뉴얼 등록' });
    await manualDlg.waitFor({ state: 'visible', timeout: 10_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'help-admin-manual-modal',
      file: 'help-admin-manual-modal.png',
      caption: '온라인 매뉴얼 등록 모달',
      audience: 'admin',
      route: '/admin/uss/olh/online-manual',
      expectRoute: { pathname: '/admin/uss/olh/online-manual', dialog: true },
      badges: [],
    });
    await adminCtx.close();
  } finally {
    await browser.close();
  }
  return { manifestShots, browserVersion };
}
