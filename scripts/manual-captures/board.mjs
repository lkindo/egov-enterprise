/**
 * 게시판·지식(`board`) 도메인 매뉴얼 격리 캡처 플러그인(12장: 사용자 7장 + 관리자 5장).
 * board-admin-ops-access 는 NOTICE_EDIT/FAQ_EDIT 부여 전에 찍어 미배정 경고를 그대로 기록한다.
 */
import {
  CONTEXT_OPTIONS,
  captureShot,
  createApiClient,
  dismissNoticePopups,
  ensureOperationGrants,
  fail,
  kstYmd,
  loginViaUi,
  pause,
} from './_shared.mjs';

export const moduleId = 'board';

function extractId(res, field) {
  if (typeof res?.data === 'string' || typeof res?.data === 'number') return res.data;
  if (res?.data && res.data[field] !== undefined) return res.data[field];
  return null;
}

async function seedBoardData(apiUrl, credentials) {
  const api = await createApiClient(apiUrl);
  const adminToken = await api.login(credentials.admin.id, credentials.admin.password);
  const userToken = await api.login(credentials.user.id, credentials.user.password);

  // 커스텀 갤러리 게시판 생성 후 활성 전환 (재실행·--module all 안전)
  const existingList = (await api.call('GET', '/admin/system/board-masters?searchKeyword=2026%EB%85%84%20%ED%96%89%EC%82%AC%20%EA%B0%A4%EB%9F%AC%EB%A6%AC&page=1&size=10', { token: adminToken }))?.data?.list ?? [];
  let galleryBbsId = existingList.find((b) => b.bbsTtl === '2026년 행사 갤러리')?.bbsId ?? null;
  if (!galleryBbsId) {
    const res = await api.call('POST', '/admin/system/board-masters', {
      token: adminToken,
      body: {
        bbsTtl: '2026년 행사 갤러리',
        bbsExpln: '사내 행사 사진 및 안내 자료를 공유하는 갤러리 게시판입니다.',
        bbsTypeCd: 'BBST03',
        bbsAtrbCd: 'BBSA01',
        tmpltId: 'TMPLT_GALLERY',
        useYn: 'N',
        ansYn: 'Y',
        stsfdgYn: 'Y',
        fileAtchPsbltyYn: 'Y',
        atchPsbltyFileQty: 5,
        atchPsbltyFileSz: 0,
        rsvtPstgPsbltyYn: 'Y',
        upendFixPsbltyYn: 'Y',
        upendFixUplmtNocs: 5,
        upendFixBscDayCnt: 30,
        prvtPstPlcyCd: 'OPTIONAL',
        rcmdtnUseYn: 'Y',
      },
    });
    galleryBbsId = extractId(res, 'bbsId');
    if (!galleryBbsId) throw fail('갤러리 게시판 ID 를 받지 못했습니다.');
    await api.call('POST', '/admin/system/board-masters/batch/status', {
      token: adminToken,
      body: { bbsIds: [galleryBbsId], useYn: 'Y' },
    });
  }

  // 기본 업무/커뮤니티 게시판(BBSMSTR_CCCCCCCCCCCC) 글
  const taskPostRes = await api.call('POST', '/boards/posts', {
    token: userToken,
    body: {
      bbsId: 'BBSMSTR_CCCCCCCCCCCC',
      pstTtl: '포털 매뉴얼 작성 협업 안내',
      pstCn: '<p>부서별 매뉴얼 검토 일정과 참고 자료를 공유합니다.</p>',
      useYn: 'Y',
    },
  });
  const taskPostSn = extractId(taskPostRes, 'pstSn');
  await api.call('POST', '/boards/posts', {
    token: adminToken,
    body: {
      bbsId: 'BBSMSTR_CCCCCCCCCCCC',
      pstTtl: '분기별 보안 점검 체크리스트 배포',
      pstCn: '<p>정기 점검 전 필수 확인 항목을 첨부 기준으로 점검해 주세요.</p>',
      useYn: 'Y',
    },
  });

  // Q&A 게시판(BBSMSTR_DDDDDDDDDDDD) — 미해결 1 + 해결됨 1 + 비밀글 1
  const qnaOpenRes = await api.call('POST', '/boards/posts', {
    token: userToken,
    body: {
      bbsId: 'BBSMSTR_DDDDDDDDDDDD',
      pstTtl: '게시물 상단 고정은 어떤 권한이 필요한가요?',
      pstCn: '<p>관리자 화면에서 상단 고정 버튼이 보이지 않아 권한을 확인하고 싶습니다.</p>',
      qnaSttsCd: 'OPEN',
      scrtYn: 'N',
      useYn: 'Y',
    },
  });
  const qnaOpenSn = extractId(qnaOpenRes, 'pstSn');
  await api.call('POST', '/boards/posts', {
    token: userToken,
    body: {
      bbsId: 'BBSMSTR_DDDDDDDDDDDD',
      pstTtl: '첨부파일 업로드 용량 제한 기준 문의',
      pstCn: '<p>파일 1개당 최대 크기와 1회 업로드 제한을 안내해 주세요.</p>',
      qnaSttsCd: 'SOLVED',
      scrtYn: 'N',
      useYn: 'Y',
    },
  });
  await api.call('POST', '/boards/posts', {
    token: userToken,
    body: {
      bbsId: 'BBSMSTR_DDDDDDDDDDDD',
      pstTtl: '부서 계정 권한 조정 비공개 문의',
      pstCn: '<p>비공개 문의 내용입니다.</p>',
      qnaSttsCd: 'OPEN',
      scrtYn: 'Y',
      useYn: 'Y',
    },
  });

  // 일정/위키 게시판(BBSMSTR_EEEEEEEEEEEE)
  const todayIso = `${kstYmd(0).slice(0, 4)}-${kstYmd(0).slice(4, 6)}-${kstYmd(0).slice(6, 8)}`;
  const nextIso = `${kstYmd(3).slice(0, 4)}-${kstYmd(3).slice(4, 6)}-${kstYmd(3).slice(6, 8)}`;
  await api.call('POST', '/boards/posts', {
    token: adminToken,
    body: {
      bbsId: 'BBSMSTR_EEEEEEEEEEEE',
      pstTtl: '월간 운영 점검 회의',
      pstCn: '<p>포털 운영 현황 및 개선 과제를 점검합니다.</p>',
      evntDt: todayIso,
      useYn: 'Y',
    },
  });
  await api.call('POST', '/boards/posts', {
    token: adminToken,
    body: {
      bbsId: 'BBSMSTR_EEEEEEEEEEEE',
      pstTtl: '신규 담당자 온보딩 워크숍',
      pstCn: '<p>공통 기능 및 권한 체계 실습 세션입니다.</p>',
      evntDt: nextIso,
      useYn: 'Y',
    },
  });

  // 갤러리 게시판 글 2건 (일반 + 예약 게시)
  const galPostRes = await api.call('POST', '/boards/posts', {
    token: adminToken,
    body: {
      bbsId: galleryBbsId,
      pstTtl: '2026년 상반기 워크숍 현장 스케치',
      pstCn: '<p>부서 협업 세션 및 우수 사례 발표 사진 모음입니다.</p>',
      useYn: 'Y',
    },
  });
  const galPostSn = extractId(galPostRes, 'pstSn');
  await api.call('POST', '/boards/posts', {
    token: adminToken,
    body: {
      bbsId: galleryBbsId,
      pstTtl: '하반기 타운홀 안내(예약 게시)',
      pstCn: '<p>예정된 타운홀 안내 게시물입니다.</p>',
      pstBgngYmd: kstYmd(5),
      pstEndYmd: kstYmd(30),
      useYn: 'Y',
    },
  });

  // 추천 1건
  if (taskPostSn) {
    await api.call('PATCH', `/boards/BBSMSTR_CCCCCCCCCCCC/posts/${taskPostSn}/like`, { token: adminToken }).catch(() => null);
  }
  return { api, adminToken, galleryBbsId, taskPostSn, qnaOpenSn, galPostSn };
}

export async function run({ apiUrl, webUrl, chromium, credentials, shotsDir }) {
  const seeded = await seedBoardData(apiUrl, credentials);
  const manifestShots = [];
  const browser = await chromium.launch({ headless: true });
  const browserVersion = browser.version();
  try {
    // ───────── 일반 사용자 캡처 (4장 + 3장 = 7장) ─────────
    const userCtx = await browser.newContext(CONTEXT_OPTIONS);
    const userPage = await userCtx.newPage();
    userPage.setDefaultTimeout(20_000);
    await loginViaUi(userPage, webUrl, credentials.user);
    await dismissNoticePopups(userPage);

    // 1. board-user-knowledge-qna
    await userPage.goto(`${webUrl}/admin/help/faq?tab=QNA`, { waitUntil: 'load' });
    await userPage.getByText('게시물 상단 고정은 어떤 권한이 필요한가요?').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'board-user-knowledge-qna',
      file: 'board-user-knowledge-qna.png',
      caption: '지식 허브 — 질의응답 탭',
      audience: 'user',
      route: '/admin/help/faq',
      expectRoute: { pathname: '/admin/help/faq', tab: 'QNA' },
      fullPage: true,
      badges: [
        { num: '①', locator: userPage.getByRole('tablist', { name: '지식 카테고리' }) },
        { num: '②', locator: userPage.getByRole('link', { name: '이 게시판 전체 화면으로 보기' }).first(), anchor: 'top-right' },
        { num: '③', locator: userPage.getByRole('textbox', { name: '지식 검색어', exact: true }) },
        { num: '④', locator: userPage.getByRole('table').first() },
      ],
    });

    // 2. board-user-knowledge-faq
    await userPage.goto(`${webUrl}/admin/help/faq?tab=FAQ`, { waitUntil: 'load' });
    await userPage.getByText(/질의응답 탭/).first().waitFor({ state: 'visible', timeout: 20_000 });
    const statsSummary = userPage.locator('summary', { hasText: '게시판 이용 현황' }).first();
    if ((await statsSummary.count()) > 0) await statsSummary.click();
    await pause(200);
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'board-user-knowledge-faq',
      file: 'board-user-knowledge-faq.png',
      caption: '지식 허브 — 자주 묻는 질문 탭',
      audience: 'user',
      route: '/admin/help/faq',
      expectRoute: { pathname: '/admin/help/faq', tab: 'FAQ' },
      fullPage: true,
      badges: [
        { num: '①', locator: userPage.getByText(/도움말 1:1 문의/).first() },
        { num: '②', locator: userPage.locator('summary', { hasText: '게시판 이용 현황' }).first() },
      ],
    });

    // 3. board-user-community-all
    await userPage.goto(`${webUrl}/admin/community/board`, { waitUntil: 'load' });
    await userPage.getByRole('heading', { level: 1, name: '게시글 모아보기', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    await userPage.getByLabel('게시판 선택', { exact: true }).selectOption('BBSMSTR_CCCCCCCCCCCC').catch(() => null);
    await userPage.getByText('포털 매뉴얼 작성 협업 안내').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'board-user-community-all',
      file: 'board-user-community-all.png',
      caption: '게시글 모아보기 화면',
      audience: 'user',
      route: '/admin/community/board',
      expectRoute: { pathname: '/admin/community/board', heading: '게시글 모아보기' },
      fullPage: true,
      badges: [
        { num: '①', locator: userPage.getByLabel('게시판 선택', { exact: true }) },
        { num: '②', locator: userPage.getByRole('textbox', { name: '제목', exact: true }).first() },
        { num: '③', locator: userPage.getByRole('button', { name: /새 게시글/ }).first(), anchor: 'top-right' },
        { num: '④', locator: userPage.getByRole('group', { name: '결과 도구', exact: true }) },
      ],
    });

    // 4. board-user-list-default
    await userPage.goto(`${webUrl}/admin/community/boards/select-board-list?bbsId=BBSMSTR_CCCCCCCCCCCC`, { waitUntil: 'load' });
    await userPage.getByText('포털 매뉴얼 작성 협업 안내').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'board-user-list-default',
      file: 'board-user-list-default.png',
      caption: '게시글 목록 화면(기본 목록형)',
      audience: 'user',
      route: '/admin/community/boards/select-board-list',
      expectRoute: { pathname: '/admin/community/boards/select-board-list' },
      fullPage: true,
      badges: [
        { num: '①', locator: userPage.getByRole('link', { name: '글쓰기' }).first(), anchor: 'top-right' },
        { num: '②', locator: userPage.getByRole('textbox', { name: '검색어 입력' }).first() },
        { num: '③', locator: userPage.getByRole('table').first() },
      ],
    });

    // 5. board-user-list-gallery
    await userPage.goto(`${webUrl}/admin/community/boards/select-board-list?bbsId=${seeded.galleryBbsId}`, { waitUntil: 'load' });
    await userPage.getByText('2026년 상반기 워크숍 현장 스케치').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'board-user-list-gallery',
      file: 'board-user-list-gallery.png',
      caption: '게시글 목록 화면(갤러리형)',
      audience: 'user',
      route: '/admin/community/boards/select-board-list',
      expectRoute: { pathname: '/admin/community/boards/select-board-list' },
      fullPage: true,
      badges: [],
    });

    // 6. board-user-list-calendar
    await userPage.goto(`${webUrl}/admin/community/boards/select-board-list?bbsId=BBSMSTR_EEEEEEEEEEEE`, { waitUntil: 'load' });
    await userPage.getByText('월간 운영 점검 회의').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'board-user-list-calendar',
      file: 'board-user-list-calendar.png',
      caption: '게시글 목록 화면(캘린더형)',
      audience: 'user',
      route: '/admin/community/boards/select-board-list',
      expectRoute: { pathname: '/admin/community/boards/select-board-list' },
      fullPage: true,
      badges: [],
    });

    // 7. board-user-detail-qna
    await userPage.goto(`${webUrl}/admin/community/boards/detail?bbsId=BBSMSTR_DDDDDDDDDDDD&pstSn=${seeded.qnaOpenSn}`, { waitUntil: 'load' });
    await userPage.getByText('게시물 상단 고정은 어떤 권한이 필요한가요?').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'board-user-detail-qna',
      file: 'board-user-detail-qna.png',
      caption: '게시글 상세 화면(Q&A 글 예시)',
      audience: 'user',
      route: '/admin/community/boards/detail',
      expectRoute: { pathname: '/admin/community/boards/detail' },
      fullPage: true,
      badges: [
        { num: '①', locator: userPage.getByRole('button', { name: '목록으로' }).first() },
        { num: '②', locator: userPage.getByRole('button', { name: /게시글 추천/ }).first(), anchor: 'top-right' },
        { num: '③', locator: userPage.getByText('관리자 화면에서 상단 고정 버튼이 보이지 않아').first() },
        { num: '④', locator: userPage.locator('dl').first() },
      ],
    });

    // 8. board-user-write-picker
    await userPage.goto(`${webUrl}/admin/community/boards/insert-board-article`, { waitUntil: 'load' });
    await userPage.getByText('글을 쓸 게시판 고르기').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'board-user-write-picker',
      file: 'board-user-write-picker.png',
      caption: '글을 쓸 게시판 고르기 화면',
      audience: 'user',
      route: '/admin/community/boards/insert-board-article',
      expectRoute: { pathname: '/admin/community/boards/insert-board-article' },
      fullPage: true,
      badges: [],
    });

    // 9. board-user-write-form
    await userPage.goto(`${webUrl}/admin/community/boards/insert-board-article?bbsId=BBSMSTR_CCCCCCCCCCCC`, { waitUntil: 'load' });
    await userPage.getByRole('textbox', { name: /제목/ }).first().waitFor({ state: 'visible', timeout: 20_000 });
    const periodSummary = userPage.locator('summary', { hasText: '게시 기간 설정' }).first();
    if ((await periodSummary.count()) > 0) await periodSummary.click();
    await pause(200);
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'board-user-write-form',
      file: 'board-user-write-form.png',
      caption: '게시글 작성 폼(게시 기간 설정 펼침)',
      audience: 'user',
      route: '/admin/community/boards/insert-board-article',
      expectRoute: { pathname: '/admin/community/boards/insert-board-article' },
      fullPage: true,
      badges: [
        { num: '①', locator: userPage.getByRole('textbox', { name: /제목/ }).first() },
        { num: '②', locator: userPage.getByRole('toolbar', { name: /서식 도구$/ }) },
        { num: '③', locator: userPage.getByText(/첨부파일/).first() },
        { num: '④', locator: periodSummary },
      ],
    });
    await userCtx.close();

    // ───────── 관리자 캡처 (6장) ─────────
    const adminCtx = await browser.newContext(CONTEXT_OPTIONS);
    const adminPage = await adminCtx.newPage();
    adminPage.setDefaultTimeout(20_000);
    await loginViaUi(adminPage, webUrl, credentials.admin);
    await dismissNoticePopups(adminPage);

    // 10. board-admin-master-list
    await adminPage.goto(`${webUrl}/admin/community/boards/master`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '게시판 관리', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const masterTable = adminPage.getByRole('table').first();
    await masterTable.getByText('2026년 행사 갤러리').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'board-admin-master-list',
      file: 'board-admin-master-list.png',
      caption: '게시판 관리 목록 화면',
      audience: 'admin',
      route: '/admin/community/boards/master',
      expectRoute: { pathname: '/admin/community/boards/master', heading: '게시판 관리' },
      fullPage: true,
      badges: [
        { num: '①', locator: adminPage.getByRole('button', { name: '게시판 만들기' }).first(), anchor: 'top-right' },
        { num: '②', locator: adminPage.getByRole('textbox', { name: '게시판명', exact: true }) },
        { num: '③', locator: masterTable },
      ],
    });

    // 11. board-admin-maker-step2 + 12. board-admin-maker-result
    await adminPage.goto(`${webUrl}/admin/community/boards/maker`, { waitUntil: 'load' });
    await adminPage.getByRole('textbox', { name: /게시판 명칭/ }).first().waitFor({ state: 'visible', timeout: 20_000 });
    const makerName = `매뉴얼시연게시판_${Date.now().toString().slice(-4)}`;
    await adminPage.getByRole('textbox', { name: /게시판 명칭/ }).first().fill(makerName);
    await adminPage.getByRole('button', { name: '다음 단계로', exact: true }).first().click();
    await adminPage.getByText('화면 유형').first().waitFor({ state: 'visible', timeout: 15_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'board-admin-maker-step2',
      file: 'board-admin-maker-step2.png',
      caption: '게시판 만들기 마법사 — 2단계 화면·기능',
      audience: 'admin',
      route: '/admin/community/boards/maker',
      expectRoute: { pathname: '/admin/community/boards/maker' },
      fullPage: true,
      badges: [],
    });
    await adminPage.getByRole('button', { name: '다음 단계로', exact: true }).first().click();
    await adminPage.getByRole('button', { name: '게시판 만들기', exact: true }).first().waitFor({ state: 'visible', timeout: 15_000 });
    await adminPage.getByRole('button', { name: '게시판 만들기', exact: true }).first().click();
    await adminPage.getByText('게시판 만들기 완료').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'board-admin-maker-result',
      file: 'board-admin-maker-result.png',
      caption: '게시판 만들기 완료 화면',
      audience: 'admin',
      route: '/admin/community/boards/maker',
      expectRoute: { pathname: '/admin/community/boards/maker' },
      fullPage: true,
      badges: [],
    });

    // 13. board-admin-ops-access (미배정 NOTICE_EDIT/FAQ_EDIT 경고 상태에서 촬영!)
    await adminPage.goto(`${webUrl}/admin/community/boards/master/BBSMSTR_AAAAAAAAAAAA?tab=access`, { waitUntil: 'load' });
    await adminPage.getByText('공개 준비 점검').first().waitFor({ state: 'visible', timeout: 20_000 });
    await pause(300);
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'board-admin-ops-access',
      file: 'board-admin-ops-access.png',
      caption: '게시판 운영 — 메뉴·접근 탭',
      audience: 'admin',
      route: '/admin/community/boards/master/[id]',
      expectRoute: { pathname: '/admin/community/boards/master/BBSMSTR_AAAAAAAAAAAA', tab: 'access' },
      fullPage: true,
      badges: [
        { num: '①', locator: adminPage.getByText('공개 준비 점검').first() },
        { num: '②', locator: adminPage.getByText('이용자가 이미 닿는 길').first() },
        { num: '③', locator: adminPage.getByRole('table').first() },
      ],
    });

    await adminCtx.close();

    // 이제 NOTICE_EDIT, FAQ_EDIT, BOARD_PIN 부여 (후속 help/상단 고정 동작 보장)
    // 단일 세션 교체를 피하기 위해 브라우저 컨텍스트를 닫고 새 API 토큰으로 부여한 뒤 다시 로그인한다.
    const freshAdminToken = await seeded.api.login(credentials.admin.id, credentials.admin.password);
    await ensureOperationGrants(seeded.api, freshAdminToken, {
      groupCode: 'ROLE_PORTAL_AUDIT',
      groupName: '포털 감사 열람',
      description: '로그·운영 및 매뉴얼 점검용 권한 그룹',
      operationCodes: ['NOTICE_EDIT', 'FAQ_EDIT', 'BOARD_PIN'],
      assignUserIds: [credentials.admin.id],
    });
    if (seeded.galPostSn) {
      await seeded.api.call('PATCH', `/admin/system/board-masters/${seeded.galleryBbsId}/posts/${seeded.galPostSn}/pin`, {
        token: freshAdminToken,
        body: { upendFixYn: 'Y', upendFixEndYmd: kstYmd(30) },
      }).catch(() => null);
    }

    const adminCtx2 = await browser.newContext(CONTEXT_OPTIONS);
    const adminPage2 = await adminCtx2.newPage();
    adminPage2.setDefaultTimeout(20_000);
    await loginViaUi(adminPage2, webUrl, credentials.admin);
    await dismissNoticePopups(adminPage2);

    // 14. board-admin-ops-posts
    await adminPage2.goto(`${webUrl}/admin/community/boards/master/${seeded.galleryBbsId}?tab=posts`, { waitUntil: 'load' });
    await adminPage2.getByText('2026년 상반기 워크숍 현장 스케치').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage2, shotsDir, manifestShots, {
      id: 'board-admin-ops-posts',
      file: 'board-admin-ops-posts.png',
      caption: '게시판 운영 — 게시물 탭',
      audience: 'admin',
      route: '/admin/community/boards/master/[id]',
      expectRoute: { pathname: `/admin/community/boards/master/${seeded.galleryBbsId}`, tab: 'posts' },
      fullPage: true,
      badges: [
        { num: '①', locator: adminPage2.getByRole('button', { name: '변경 이력' }).first(), anchor: 'top-right' },
        { num: '②', locator: adminPage2.getByRole('textbox', { name: '검색어', exact: true }) },
        { num: '③', locator: adminPage2.getByRole('table').first() },
      ],
    });

    // 15. board-admin-ops-settings
    await adminPage2.goto(`${webUrl}/admin/community/boards/master/BBSMSTR_AAAAAAAAAAAA?tab=settings`, { waitUntil: 'load' });
    await adminPage2.getByText('영구 삭제').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage2, shotsDir, manifestShots, {
      id: 'board-admin-ops-settings',
      file: 'board-admin-ops-settings.png',
      caption: '게시판 운영 — 설정 탭',
      audience: 'admin',
      route: '/admin/community/boards/master/[id]',
      expectRoute: { pathname: '/admin/community/boards/master/BBSMSTR_AAAAAAAAAAAA', tab: 'settings' },
      fullPage: true,
      badges: [],
    });

    // 16. board-admin-stats
    await adminPage2.goto(`${webUrl}/admin/stats/board`, { waitUntil: 'load' });
    await adminPage2.getByText('콘텐츠 지표').first().waitFor({ state: 'visible', timeout: 20_000 });
    await adminPage2.getByRole('group', { name: '일자별 추이 영역 차트' }).waitFor({ state: 'visible', timeout: 15_000 }).catch(() => null);
    await pause(200);
    await captureShot(adminPage2, shotsDir, manifestShots, {
      id: 'board-admin-stats',
      file: 'board-admin-stats.png',
      caption: '게시물통계(콘텐츠 지표 탭)',
      audience: 'admin',
      route: '/admin/stats/board',
      expectRoute: { pathname: '/admin/stats/board' },
      fullPage: true,
      badges: [],
    });

    await adminCtx2.close();
  } finally {
    await browser.close();
  }
  return { manifestShots, browserVersion };
}
