/**
 * 공통 기반(`core`) 전반(인증·업무 홈/허브·통합 검색·부서 업무·사용자/조직/부재/분류 그룹·권한·정책)
 * 도메인 매뉴얼 격리 캡처 플러그인(28장: 사용자 12장 + 관리자 16장).
 */
import { randomBytes } from 'node:crypto';
import {
  CONTEXT_OPTIONS,
  captureShot,
  createApiClient,
  dismissNoticePopups,
  fail,
  kstYmd,
  loginViaUi,
} from './_shared.mjs';

export const moduleId = 'core';

function extractId(res, field) {
  if (typeof res?.data === 'string' || typeof res?.data === 'number') return res.data;
  if (res?.data && res.data[field] !== undefined) return res.data[field];
  return null;
}

/** 합성 한국어 조직·사용자·업무·부재·권한·정책·미연결 첨부 데이터를 격리 DB 에만 시드한다. */
async function seedCoreData(apiUrl, credentials) {
  const api = await createApiClient(apiUrl);
  const adminToken = await api.login(credentials.admin.id, credentials.admin.password);
  const userToken = await api.login(credentials.user.id, credentials.user.password);

  // 1) 부서 3건 (루트 1 + 하위 2)
  const rootDeptRes = await api.call('POST', '/admin/system/departments', {
    token: adminToken,
    body: { ognzNm: '정보화기획국', ognzExpln: '정보화 전략 및 포털 총괄 부서', sortOrdr: 1 },
  });
  const rootDeptId = extractId(rootDeptRes, 'ognzId');
  if (!rootDeptId) throw fail('루트 부서 시드 ID 를 받지 못했습니다.');

  const serviceDeptRes = await api.call('POST', '/admin/system/departments', {
    token: adminToken,
    body: { ognzNm: '디지털서비스과', ognzExpln: '업무 포털 및 대민 서비스 운영', upOgnzId: rootDeptId, sortOrdr: 1 },
  });
  const serviceDeptId = extractId(serviceDeptRes, 'ognzId');
  if (!serviceDeptId) throw fail('디지털서비스과 시드 ID 를 받지 못했습니다.');

  const secDeptRes = await api.call('POST', '/admin/system/departments', {
    token: adminToken,
    body: { ognzNm: '정보보안운영과', ognzExpln: '인증·권한·보안 정책 운영', upOgnzId: rootDeptId, sortOrdr: 2 },
  });
  const secDeptId = extractId(secDeptRes, 'ognzId');
  if (!secDeptId) throw fail('정보보안운영과 시드 ID 를 받지 못했습니다.');

  // 2) 기존 TEST1 사용자를 디지털서비스과로 이동(낙관적 잠금 version 사용)
  const testUserDetail = (await api.call('GET', `/admin/system/users/${encodeURIComponent(credentials.user.id)}`, { token: adminToken }))?.data;
  if (!testUserDetail || testUserDetail.version == null) {
    throw fail('기본 사용자(TEST1) 상세 조회 결과를 받지 못했습니다.');
  }
  await api.call('PUT', `/admin/system/users/${encodeURIComponent(credentials.user.id)}`, {
    token: adminToken,
    body: {
      userNm: testUserDetail.userNm,
      ognzId: serviceDeptId,
      version: testUserDetail.version,
    },
  });

  // 3) 합성 사용자 2명 등록 (PasswordPolicy 를 만족하는 회차별 임시 난수 사용)
  const syntheticSeedPass = () => `Aa1!${randomBytes(9).toString('hex')}`;
  const kimId = 'manual_kim';
  const kimName = '김서연';
  const leeId = 'manual_lee';
  const leeName = '이도현';
  await api.call('POST', '/admin/system/users', {
    token: adminToken,
    body: {
      userId: kimId,
      userNm: kimName,
      pswd: syntheticSeedPass(),
      role: 'USER',
      ognzId: serviceDeptId,
      emlAddr: 'manual.kim@example.invalid',
      mblTelno: '01012345678',
      ofcpsNm: '주무관',
    },
  });
  await api.call('POST', '/admin/system/users', {
    token: adminToken,
    body: {
      userId: leeId,
      userNm: leeName,
      pswd: syntheticSeedPass(),
      role: 'USER',
      ognzId: secDeptId,
      emlAddr: 'manual.lee@example.invalid',
      mblTelno: '01098765432',
      ofcpsNm: '책임',
    },
  });
  const kimEsntlId = (await api.call('GET', `/admin/system/users/${kimId}`, { token: adminToken }))?.data?.esntlId;
  const leeEsntlId = (await api.call('GET', `/admin/system/users/${leeId}`, { token: adminToken }))?.data?.esntlId;
  if (!kimEsntlId || !leeEsntlId) throw fail('합성 사용자 esntlId 를 받지 못했습니다.');

  // 4) 사용자 분류 그룹 1건
  const classGroupId = 'GRP_PORTAL_OPS';
  const classGroupName = '포털 운영 담당자';
  await api.call('POST', '/admin/system/groups', {
    token: adminToken,
    body: {
      groupId: classGroupId,
      groupNm: classGroupName,
      groupDc: '업무 포털 운영 및 매뉴얼 점검 대상 분류 그룹',
    },
  });

  // 5) 부서 업무함 1건 + 부서 업무 2건 (TEST1 본인 담당)
  const boxName = '디지털서비스 운영함';
  const boxRes = await api.call('POST', '/dept-jobs/boxes', {
    token: adminToken,
    body: { deptTaskBoxNm: boxName, deptId: serviceDeptId, sortOrdr: 1 },
  });
  const boxSn = extractId(boxRes, 'deptTaskBoxSn');
  if (!boxSn) throw fail('부서 업무함 시드 ID 를 받지 못했습니다.');

  const primaryJobTitle = '2026년 4분기 포털 접근성 점검';
  const primaryJobRes = await api.call('POST', '/dept-jobs', {
    token: userToken,
    body: {
      deptTaskBoxSn: boxSn,
      deptTaskNm: primaryJobTitle,
      deptTaskCn: '주요 업무 화면의 키보드 초점 이동과 대체 텍스트 누락 여부를 점검합니다.',
      prrtyRnk: '1',
    },
  });
  const primaryJobSn = extractId(primaryJobRes, 'deptTaskSn');
  if (!primaryJobSn) throw fail('대표 부서 업무 시드 ID 를 받지 못했습니다.');

  await api.call('POST', '/dept-jobs', {
    token: userToken,
    body: {
      deptTaskBoxSn: boxSn,
      deptTaskNm: '부서별 업무 매뉴얼 현행화',
      deptTaskCn: '화면 변경 사항과 오류 안내 문구를 최신 버전 기준으로 맞춥니다.',
      prrtyRnk: '2',
    },
  });

  // 6) 부재·대리결재 1건 (이도현 부재 -> 김서연 대리결재)
  await api.call('PUT', `/admin/system/user-absences/${encodeURIComponent(leeEsntlId)}`, {
    token: adminToken,
    body: {
      userId: leeEsntlId,
      userAbsnYn: 'Y',
      sbtAprvrId: kimEsntlId,
      absnBgngYmd: kstYmd(0),
      absnEndYmd: kstYmd(3),
    },
  });

  // 7) 사용자 정의 권한 그룹 1건
  const customAuthCode = 'ROLE_PORTAL_AUDIT';
  const customAuthName = '포털 감사 열람';
  await api.call('POST', '/admin/authorization/groups', {
    token: adminToken,
    body: {
      code: customAuthCode,
      name: customAuthName,
      description: '로그 및 운영 현황 열람 전용 사용자 정의 그룹',
    },
  });

  // 8) 로그인 보안 정책 1건 — 반드시 합성 계정(manual_lee)에만 지정해 TEST1·webmaster 로그인을 방해하지 않는다.
  await api.call('POST', `/admin/system/login-policies/${leeId}`, {
    token: adminToken,
    body: {
      userId: leeId,
      ipAddr: '192.168.10.25',
      lmtYn: 'N',
      bgngTm: '09:00',
      endTm: '18:00',
      otpUseYn: 'N',
    },
  });

  // 9) 시스템 정책 2건 (PRIVACY, TERMS)
  await api.call('POST', '/admin/system/policies/PRIVACY', {
    token: adminToken,
    body: {
      plcyTtl: '개인정보 처리방침',
      plcyCn: '<p>본 기관은 개인정보 보호법에 따라 이용자의 개인정보를 안전하게 처리합니다.</p>',
    },
  });
  await api.call('POST', '/admin/system/policies/TERMS', {
    token: adminToken,
    body: {
      plcyTtl: '서비스 이용약관',
      plcyCn: '<p>본 약관은 내부 업무 포털의 이용 조건과 절차를 규정합니다.</p>',
    },
  });

  // 10) 미연결 첨부파일 1건 업로드 (TEST1 소유 — '내 첨부 사용량' 모달에서 회수 가능 행 표시)
  await api.uploadFile('/files', {
    token: userToken,
    fieldName: 'files',
    filename: 'manual-sample-note.txt',
    content: '매뉴얼 캡처용 미연결 샘플 파일입니다.',
    contentType: 'text/plain; charset=utf-8',
  });

  return {
    rootDeptId,
    serviceDeptId,
    secDeptId,
    kimId,
    kimName,
    leeId,
    leeName,
    classGroupId,
    classGroupName,
    boxName,
    primaryJobSn,
    primaryJobTitle,
    customAuthCode,
    customAuthName,
  };
}

async function captureCoreShots({ chromium, webUrl, credentials, seeded, shotsDir }) {
  const manifestShots = [];
  const browser = await chromium.launch({ headless: true });
  const browserVersion = browser.version();

  try {
    // ───────── 비로그인(1장) ─────────
    const anonCtx = await browser.newContext(CONTEXT_OPTIONS);
    const anonPage = await anonCtx.newPage();
    await anonPage.goto(`${webUrl}/login`, { waitUntil: 'load' });
    await anonPage.locator('#login-title').waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(anonPage, shotsDir, manifestShots, {
      id: 'core-user-login',
      file: 'core-user-login.png',
      caption: '로그인 화면',
      audience: 'user',
      route: '/login',
      expectRoute: { pathname: '/login' },
      badges: [
        { num: '①', locator: anonPage.locator('#id') },
        { num: '②', locator: anonPage.locator('#password') },
        { num: '③', locator: anonPage.getByRole('button', { name: '로그인', exact: true }), anchor: 'top-right' },
      ],
    });
    await anonCtx.close();

    // ───────── 일반 사용자(11장) ─────────
    const userCtx = await browser.newContext(CONTEXT_OPTIONS);
    await userCtx.addInitScript(() => {
      try { window.localStorage.setItem('egov_smart_tour_v1', 'true'); } catch { /* ignore */ }
    });
    const userPage = await userCtx.newPage();
    await loginViaUi(userPage, webUrl, credentials.user);

    // 2. core-user-work-home
    await userPage.goto(`${webUrl}/`, { waitUntil: 'load' });
    await userPage.getByRole('heading', { level: 1, name: '업무 홈', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    await dismissNoticePopups(userPage);
    await userPage.getByRole('link', { name: /내 담당 업무/ }).waitFor({ state: 'visible', timeout: 20_000 });
    await userPage.getByRole('heading', { level: 2, name: '업무게시판 최근 글' }).waitFor({ state: 'visible', timeout: 20_000 });
    await userPage.getByText('통계 수신 대기 중').first().waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {});
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'core-user-work-home',
      file: 'core-user-work-home.png',
      caption: '업무 홈 화면',
      audience: 'user',
      route: '/',
      expectRoute: { pathname: '/', heading: '업무 홈' },
      badges: [
        { num: '①', locator: userPage.getByRole('link', { name: '새 게시글 작성', exact: true }), anchor: 'top-right' },
        { num: '②', locator: userPage.getByRole('link', { name: /내 담당 업무/ }) },
        { num: '③', locator: userPage.getByRole('heading', { level: 2, name: '업무게시판 최근 글' }) },
        { num: '④', locator: userPage.getByRole('heading', { level: 2, name: '최근 공지사항' }) },
      ],
    });

    // 3. core-user-account-menu
    const accountMenuBtn = userPage.getByRole('button', { name: /사용자 계정 메뉴$/ });
    await accountMenuBtn.click();
    const accountPopover = userPage.getByRole('dialog', { name: '사용자 계정 메뉴', exact: true });
    await accountPopover.waitFor({ state: 'visible', timeout: 10_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'core-user-account-menu',
      file: 'core-user-account-menu.png',
      caption: '상단 계정 메뉴 팝오버',
      audience: 'user',
      route: '/login',
      expectRoute: { pathname: '/', dialog: true },
      badges: [
        { num: '①', locator: accountMenuBtn, anchor: 'left' },
        { num: '②', locator: accountPopover.getByRole('button', { name: '내 정보 수정', exact: true }), anchor: 'left' },
        { num: '③', locator: accountPopover.getByRole('button', { name: '내 첨부 사용량', exact: true }), anchor: 'left' },
        { num: '④', locator: accountPopover.getByRole('button', { name: '추가 인증 관리', exact: true }), anchor: 'left' },
      ],
    });

    // 4. core-user-profile-modal
    await accountPopover.getByRole('button', { name: '내 정보 수정', exact: true }).click();
    const profileDialog = userPage.getByRole('dialog', { name: '내 정보 수정', exact: true });
    await profileDialog.waitFor({ state: 'visible', timeout: 15_000 });
    await profileDialog.locator('#account-profile-userNm').waitFor({ state: 'visible', timeout: 15_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'core-user-profile-modal',
      file: 'core-user-profile-modal.png',
      caption: '내 정보 수정 모달',
      audience: 'user',
      route: '/login',
      expectRoute: { pathname: '/', dialog: true },
      badges: [
        { num: '①', locator: profileDialog.locator('#account-profile-userNm') },
        { num: '②', locator: profileDialog.locator('#account-profile-emlAddr') },
        { num: '③', locator: profileDialog.getByRole('button', { name: '저장', exact: true }), anchor: 'top-right' },
      ],
    });
    await profileDialog.getByRole('button', { name: '취소', exact: true }).click();
    await profileDialog.waitFor({ state: 'hidden', timeout: 10_000 });

    // 5. core-user-mfa-modal
    await accountMenuBtn.click();
    await accountPopover.waitFor({ state: 'visible', timeout: 10_000 });
    await accountPopover.getByRole('button', { name: '추가 인증 관리', exact: true }).click();
    const mfaDialog = userPage.getByRole('dialog', { name: '추가 인증 관리', exact: true });
    await mfaDialog.waitFor({ state: 'visible', timeout: 15_000 });
    await mfaDialog.getByRole('button', { name: '인증앱 등록', exact: true }).waitFor({ state: 'visible', timeout: 15_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'core-user-mfa-modal',
      file: 'core-user-mfa-modal.png',
      caption: '추가 인증 관리 모달',
      audience: 'user',
      route: '/login',
      expectRoute: { pathname: '/', dialog: true },
      badges: [
        { num: '①', locator: mfaDialog.getByText(/인증앱을 아직 등록하지 않았습니다/).first() },
        { num: '②', locator: mfaDialog.getByLabel('현재 비밀번호') },
        { num: '③', locator: mfaDialog.getByRole('button', { name: '인증앱 등록', exact: true }), anchor: 'top-right' },
      ],
    });
    await mfaDialog.getByRole('button', { name: '닫기', exact: true }).first().click();
    await mfaDialog.waitFor({ state: 'hidden', timeout: 10_000 });

    // 6. core-user-attachments-modal
    await accountMenuBtn.click();
    await accountPopover.waitFor({ state: 'visible', timeout: 10_000 });
    await accountPopover.getByRole('button', { name: '내 첨부 사용량', exact: true }).click();
    const attachDialog = userPage.getByRole('dialog', { name: '내 첨부 사용량', exact: true });
    await attachDialog.waitFor({ state: 'visible', timeout: 15_000 });
    await attachDialog.getByText('manual-sample-note.txt').first().waitFor({ state: 'visible', timeout: 15_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'core-user-attachments-modal',
      file: 'core-user-attachments-modal.png',
      caption: '내 첨부 사용량 모달',
      audience: 'user',
      route: '/login',
      expectRoute: { pathname: '/', dialog: true },
      badges: [
        { num: '①', locator: attachDialog.getByRole('status').first() },
        { num: '②', locator: attachDialog.getByText('manual-sample-note.txt').first() },
        { num: '③', locator: attachDialog.getByRole('button', { name: /manual-sample-note\.txt 삭제/ }).first(), anchor: 'top-right' },
      ],
    });
    await attachDialog.getByRole('button', { name: '닫기', exact: true }).first().click();
    await attachDialog.waitFor({ state: 'hidden', timeout: 10_000 });

    // 7. core-user-work-hub
    await userPage.goto(`${webUrl}/admin/work-hub`, { waitUntil: 'load' });
    await userPage.getByRole('heading', { level: 1, name: '업무 관리', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    await userPage.getByRole('table', { name: '부서 업무 목록' }).getByText(seeded.primaryJobTitle).first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'core-user-work-hub',
      file: 'core-user-work-hub.png',
      caption: '나의 업무 허브 화면',
      audience: 'user',
      route: '/admin/work-hub',
      expectRoute: { pathname: '/admin/work-hub', heading: '업무 관리' },
      badges: [
        { num: '①', locator: userPage.getByRole('tablist', { name: '업무 영역 선택' }) },
        { num: '②', locator: userPage.getByRole('button', { name: '업무 등록', exact: true }), anchor: 'top-right' },
        { num: '③', locator: userPage.getByRole('group', { name: '조회 범위', exact: true }) },
        { num: '④', locator: userPage.getByRole('table', { name: '부서 업무 목록' }) },
      ],
    });

    // 8. core-user-collaboration-hub
    await userPage.goto(`${webUrl}/admin/collaboration?tab=MESSAGES`, { waitUntil: 'load' });
    await userPage.getByRole('heading', { level: 1, name: '협업 및 네트워크 허브', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    await userPage.getByRole('tablist', { name: '협업 데이터 구분' }).waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'core-user-collaboration-hub',
      file: 'core-user-collaboration-hub.png',
      caption: '협업 및 네트워크 허브 화면',
      audience: 'user',
      route: '/admin/collaboration',
      expectRoute: { pathname: '/admin/collaboration', tab: 'MESSAGES', heading: '협업 및 네트워크 허브' },
      badges: [
        { num: '①', locator: userPage.getByRole('tablist', { name: '협업 데이터 구분' }) },
        { num: '②', locator: userPage.getByRole('link', { name: '주소록 관리', exact: true }), anchor: 'top-right' },
        { num: '③', locator: userPage.getByLabel('쪽지 제목·내용') },
        { num: '④', locator: userPage.locator('#collab-tabpanel') },
      ],
    });

    // 9. core-user-unified-search
    await userPage.goto(`${webUrl}/search?q=%EC%97%85%EB%AC%B4`, { waitUntil: 'load' });
    await userPage.getByRole('heading', { level: 1, name: '통합 검색', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    await userPage.locator('.animate-pulse').first().waitFor({ state: 'hidden', timeout: 20_000 }).catch(() => {});
    await userPage.getByRole('heading', { level: 2, name: '도움말' }).waitFor({ state: 'visible', timeout: 20_000 });
    await userPage.getByText('업무 관리').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'core-user-unified-search',
      file: 'core-user-unified-search.png',
      caption: '통합 검색 화면',
      audience: 'user',
      route: '/search',
      expectRoute: { pathname: '/search', heading: '통합 검색' },
      badges: [
        { num: '①', locator: userPage.getByRole('button', { name: '검색 실행', exact: true }), anchor: 'top-right' },
        { num: '②', locator: userPage.getByRole('tablist', { name: '검색 결과 구분' }) },
        { num: '③', locator: userPage.locator('#search-results-panel') },
        { num: '④', locator: userPage.getByRole('heading', { level: 2, name: '도움말' }) },
      ],
    });

    // 10. core-user-dept-job-list
    await userPage.goto(`${webUrl}/smart-toolkit/dept-job`, { waitUntil: 'load' });
    await userPage.getByRole('heading', { level: 1, name: '업무 관리', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    await userPage.getByRole('table', { name: '부서 업무 목록' }).getByText(seeded.primaryJobTitle).first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'core-user-dept-job-list',
      file: 'core-user-dept-job-list.png',
      caption: '부서 업무 목록 화면',
      audience: 'user',
      route: '/smart-toolkit/dept-job',
      expectRoute: { pathname: '/smart-toolkit/dept-job', heading: '업무 관리' },
      badges: [
        { num: '①', locator: userPage.getByRole('button', { name: '업무함 관리', exact: true }), anchor: 'top-left' },
        { num: '②', locator: userPage.getByRole('button', { name: '업무 등록', exact: true }), anchor: 'top-right' },
        { num: '③', locator: userPage.getByRole('group', { name: '조회 범위', exact: true }) },
        { num: '④', locator: userPage.getByRole('table', { name: '부서 업무 목록' }) },
      ],
    });

    // 11. core-user-dept-job-create
    await userPage.goto(`${webUrl}/smart-toolkit/dept-job/create`, { waitUntil: 'load' });
    await userPage.getByRole('heading', { level: 1, name: '부서 업무 등록', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    await userPage.locator('input[name="deptTaskNm"]').waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'core-user-dept-job-create',
      file: 'core-user-dept-job-create.png',
      caption: '부서 업무 등록 화면',
      audience: 'user',
      route: '/smart-toolkit/dept-job/create',
      expectRoute: { pathname: '/smart-toolkit/dept-job/create', heading: '부서 업무 등록' },
      fullPage: true,
      badges: [
        { num: '①', locator: userPage.locator('input[name="deptTaskNm"]') },
        { num: '②', locator: userPage.getByRole('combobox', { name: '우선 순위', exact: true }) },
        { num: '③', locator: userPage.getByRole('combobox', { name: '업무함', exact: true }) },
        { num: '④', locator: userPage.getByRole('button', { name: '업무 등록', exact: true }), anchor: 'top-right' },
      ],
    });

    // 12. core-user-dept-job-detail
    await userPage.goto(`${webUrl}/smart-toolkit/dept-job/${seeded.primaryJobSn}`, { waitUntil: 'load' });
    await userPage.getByRole('heading', { level: 1, name: seeded.primaryJobTitle, exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'core-user-dept-job-detail',
      file: 'core-user-dept-job-detail.png',
      caption: '부서 업무 상세 화면',
      audience: 'user',
      route: '/smart-toolkit/dept-job/[id]',
      expectRoute: { pathname: `/smart-toolkit/dept-job/${seeded.primaryJobSn}`, heading: seeded.primaryJobTitle },
      badges: [
        { num: '①', locator: userPage.getByRole('heading', { level: 1, name: seeded.primaryJobTitle, exact: true }), anchor: 'right', offsetX: 8 },
        { num: '②', locator: userPage.getByRole('button', { name: '수정', exact: true }), anchor: 'left' },
        { num: '③', locator: userPage.getByRole('heading', { level: 3, name: '업무 내용' }) },
        { num: '④', locator: userPage.getByRole('button', { name: '목록으로', exact: true }).last(), anchor: 'top-right' },
      ],
    });

    await userCtx.close();

    // ───────── 관리자·운영자(16장) ─────────
    const adminCtx = await browser.newContext(CONTEXT_OPTIONS);
    await adminCtx.addInitScript(() => {
      try { window.localStorage.setItem('egov_smart_tour_v1', 'true'); } catch { /* ignore */ }
    });
    const adminPage = await adminCtx.newPage();
    await loginViaUi(adminPage, webUrl, credentials.admin);

    // 13. core-admin-user-list
    await adminPage.goto(`${webUrl}/admin/user/manage`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '계정 및 사용자 관리', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const userTable = adminPage.getByRole('table', { name: '사용자 목록' });
    await userTable.getByText(seeded.kimName).first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'core-admin-user-list',
      file: 'core-admin-user-list.png',
      caption: '계정 및 사용자 관리 목록 화면',
      audience: 'admin',
      route: '/admin/user/manage',
      expectRoute: { pathname: '/admin/user/manage', heading: '계정 및 사용자 관리' },
      fullPage: true,
      badges: [
        { num: '①', locator: adminPage.getByRole('navigation', { name: '사용자 및 조직 관리 화면 전환' }) },
        { num: '②', locator: adminPage.getByRole('button', { name: '사용자 등록', exact: true }), anchor: 'top-right' },
        { num: '③', locator: adminPage.getByRole('textbox', { name: '사용자 검색', exact: true }) },
        { num: '④', locator: userTable },
      ],
    });

    // 14. core-admin-user-detail
    await adminPage.getByRole('button', { name: `${seeded.kimName} 상세 열기`, exact: true }).click();
    const detailHeading = adminPage.getByRole('heading', { level: 2, name: seeded.kimName, exact: true });
    await detailHeading.waitFor({ state: 'visible', timeout: 15_000 });
    const editUserBtn = adminPage.getByRole('button', { name: '정보 수정', exact: true });
    await editUserBtn.waitFor({ state: 'visible', timeout: 15_000 });
    await adminPage.getByRole('button', { name: '비밀번호 초기화', exact: true }).waitFor({ state: 'visible', timeout: 15_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'core-admin-user-detail',
      file: 'core-admin-user-detail.png',
      caption: '사용자 상세 패널',
      audience: 'admin',
      route: '/admin/user/manage',
      expectRoute: { pathname: '/admin/user/manage', heading: '계정 및 사용자 관리' },
      fullPage: true,
      badges: [
        { num: '①', locator: editUserBtn, anchor: 'left' },
        { num: '②', locator: adminPage.getByRole('button', { name: '비밀번호 초기화', exact: true }), anchor: 'left' },
        { num: '③', locator: adminPage.getByRole('button', { name: '이 사용자 권한 배정', exact: true }), anchor: 'left' },
        { num: '④', locator: adminPage.getByRole('button', { name: '사용자 삭제', exact: true }), anchor: 'left' },
      ],
    });
    await adminPage.getByRole('button', { name: '상세 닫기', exact: true }).click();

    // 15. core-admin-user-create-modal
    await adminPage.getByRole('button', { name: '사용자 등록', exact: true }).click();
    const createUserDialog = adminPage.getByRole('dialog', { name: '신규 사용자 등록' });
    await createUserDialog.waitFor({ state: 'visible', timeout: 10_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'core-admin-user-create-modal',
      file: 'core-admin-user-create-modal.png',
      caption: '신규 사용자 등록 모달',
      audience: 'admin',
      route: '/admin/user/manage',
      expectRoute: { pathname: '/admin/user/manage', dialog: true },
      badges: [
        { num: '①', locator: createUserDialog.locator('input[name="userId"]') },
        { num: '②', locator: createUserDialog.locator('input[name="userNm"]') },
        { num: '③', locator: createUserDialog.locator('input[name="pswd"]') },
        { num: '④', locator: createUserDialog.getByRole('button', { name: '신규 등록', exact: true }), anchor: 'top-right' },
      ],
    });
    await createUserDialog.getByRole('button', { name: '취소', exact: true }).click();
    await createUserDialog.waitFor({ state: 'hidden', timeout: 10_000 });

    // 16. core-admin-dept-tree
    await adminPage.goto(`${webUrl}/admin/user/departments`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '부서 및 조직 관리', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const deptNode = adminPage.locator('[data-a2-master-item]', { hasText: '디지털서비스과' }).first();
    await deptNode.waitFor({ state: 'visible', timeout: 20_000 });
    await deptNode.click();
    await adminPage.locator('section[aria-label="부서 자리 바꾸기"]').waitFor({ state: 'visible', timeout: 15_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'core-admin-dept-tree',
      file: 'core-admin-dept-tree.png',
      caption: '부서 및 조직 관리 화면',
      audience: 'admin',
      route: '/admin/user/departments',
      expectRoute: { pathname: '/admin/user/departments', heading: '부서 및 조직 관리' },
      fullPage: true,
      badges: [
        { num: '①', locator: adminPage.getByRole('button', { name: '부서 등록', exact: true }), anchor: 'top-right' },
        { num: '②', locator: adminPage.getByRole('button', { name: '조직 계층 저장', exact: true }), anchor: 'top-right' },
        { num: '③', locator: adminPage.getByRole('region', { name: '부서 조직 구조' }) },
        { num: '④', locator: adminPage.locator('section[aria-label="부서 자리 바꾸기"]') },
      ],
    });

    // 17. core-admin-absences
    await adminPage.goto(`${webUrl}/admin/user/absences`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '부재 상태 관리', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const absenceTable = adminPage.getByRole('table', { name: '사용자 목록' });
    await absenceTable.getByText(seeded.leeName).first().waitFor({ state: 'visible', timeout: 20_000 });
    const leeAbsenceRow = absenceTable.getByRole('row').filter({ hasText: seeded.leeName }).first();
    await leeAbsenceRow.getByText('부재', { exact: true }).first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'core-admin-absences',
      file: 'core-admin-absences.png',
      caption: '부재 상태 관리 목록 화면',
      audience: 'admin',
      route: '/admin/user/absences',
      expectRoute: { pathname: '/admin/user/absences', heading: '부재 상태 관리' },
      fullPage: true,
      badges: [
        { num: '①', locator: adminPage.getByRole('note').first() },
        { num: '②', locator: adminPage.getByRole('textbox', { name: '사용자 검색', exact: true }) },
        { num: '③', locator: leeAbsenceRow.getByText('부재', { exact: true }).first(), anchor: 'left' },
        { num: '④', locator: leeAbsenceRow.getByRole('button', { name: `${seeded.leeName} 대리결재 지정`, exact: true }), anchor: 'left' },
      ],
    });

    // 18. core-admin-absence-delegation-modal
    await leeAbsenceRow.getByRole('button', { name: `${seeded.leeName} 대리결재 지정`, exact: true }).click();
    const delegationDialog = adminPage.getByRole('dialog', { name: `${seeded.leeName} 대리결재 지정`, exact: true });
    await delegationDialog.waitFor({ state: 'visible', timeout: 10_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'core-admin-absence-delegation-modal',
      file: 'core-admin-absence-delegation-modal.png',
      caption: '대리결재 지정 모달',
      audience: 'admin',
      route: '/admin/user/absences',
      expectRoute: { pathname: '/admin/user/absences', dialog: true },
      badges: [
        { num: '①', locator: delegationDialog.getByRole('button', { name: /대리결재자 고르기|다른 사람 고르기/ }).first() },
        { num: '②', locator: delegationDialog.locator('#absence-delegation-from') },
        { num: '③', locator: delegationDialog.getByRole('button', { name: '저장', exact: true }), anchor: 'top-right' },
      ],
    });
    await delegationDialog.getByRole('button', { name: '취소', exact: true }).click();
    await delegationDialog.waitFor({ state: 'hidden', timeout: 10_000 });

    // 19. core-admin-security-group
    await adminPage.goto(`${webUrl}/admin/security/group`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '사용자 분류 그룹', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const groupTable = adminPage.getByRole('table', { name: '사용자 분류 그룹 목록' });
    await groupTable.getByText(seeded.classGroupName).first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'core-admin-security-group',
      file: 'core-admin-security-group.png',
      caption: '사용자 분류 그룹 화면',
      audience: 'admin',
      route: '/admin/security/group',
      expectRoute: { pathname: '/admin/security/group', heading: '사용자 분류 그룹' },
      badges: [
        { num: '①', locator: adminPage.getByRole('button', { name: '분류 그룹 등록', exact: true }), anchor: 'top-right' },
        { num: '②', locator: adminPage.getByLabel('분류 그룹 이름') },
        { num: '③', locator: groupTable },
      ],
    });

    // 20. core-admin-authority-screen
    await adminPage.goto(`${webUrl}/admin/security/authority`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '권한 그룹 관리', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const authEditor = adminPage.getByRole('region', { name: /권한 설정$/ }).first();
    await authEditor.waitFor({ state: 'visible', timeout: 20_000 });
    await authEditor.getByRole('group', { name: '화면별 권한 선택', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'core-admin-authority-screen',
      file: 'core-admin-authority-screen.png',
      caption: '권한 그룹 관리 — 화면별 권한 탭',
      audience: 'admin',
      route: '/admin/security/authority',
      expectRoute: { pathname: '/admin/security/authority', heading: '권한 그룹 관리' },
      badges: [
        { num: '①', locator: adminPage.getByRole('navigation', { name: '권한 관리 영역' }) },
        { num: '②', locator: adminPage.getByRole('button', { name: '그룹 추가', exact: true }), anchor: 'top-right' },
        { num: '③', locator: authEditor.getByRole('tablist', { name: '그룹 설정 영역' }) },
        { num: '④', locator: authEditor.getByRole('button', { name: '권한 묶음 적용', exact: true }), anchor: 'top-right' },
      ],
    });

    // 21. core-admin-authority-ops
    await authEditor.getByRole('tab', { name: /^기능별 권한/ }).click();
    const opsToolbar = authEditor.getByRole('group', { name: '기능별 권한 선택', exact: true });
    await opsToolbar.waitFor({ state: 'visible', timeout: 15_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'core-admin-authority-ops',
      file: 'core-admin-authority-ops.png',
      caption: '권한 그룹 관리 — 기능별 권한 탭',
      audience: 'admin',
      route: '/admin/security/authority',
      expectRoute: { pathname: '/admin/security/authority', heading: '권한 그룹 관리' },
      fullPage: true,
      badges: [
        { num: '①', locator: opsToolbar },
        { num: '②', locator: authEditor.getByRole('table').first() },
        { num: '③', locator: authEditor.getByRole('button', { name: '권한 변경 저장', exact: true }), anchor: 'top-right' },
      ],
    });

    // 22. core-admin-authority-assign
    await adminPage.getByRole('navigation', { name: '권한 관리 영역' }).getByRole('button', { name: '사용자 배정', exact: true }).click();
    const assignUserHeading = adminPage.getByRole('heading', { level: 2, name: '사용자 찾기' });
    await assignUserHeading.waitFor({ state: 'visible', timeout: 15_000 });
    const assignSearch = adminPage.getByLabel('사용자 이름·로그인 ID');
    await assignSearch.fill(seeded.kimName);
    await adminPage.getByRole('button', { name: '조회', exact: true }).click();
    const kimItem = adminPage.getByRole('list', { name: '사용자 검색 결과' }).getByRole('button', { name: new RegExp(seeded.kimName) }).first();
    await kimItem.waitFor({ state: 'visible', timeout: 15_000 });
    await kimItem.click();
    const assignPanel = adminPage.getByRole('region', { name: '사용자 권한 그룹 배정', exact: true });
    await assignPanel.getByRole('list', { name: '배정 가능한 권한 그룹' }).waitFor({ state: 'visible', timeout: 15_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'core-admin-authority-assign',
      file: 'core-admin-authority-assign.png',
      caption: '권한 그룹 관리 — 사용자 배정 영역',
      audience: 'admin',
      route: '/admin/security/authority',
      expectRoute: { pathname: '/admin/security/authority', heading: '권한 그룹 관리' },
      badges: [
        { num: '①', locator: assignUserHeading },
        { num: '②', locator: assignPanel.getByRole('list', { name: '배정 가능한 권한 그룹' }) },
        { num: '③', locator: assignPanel.getByRole('button', { name: '메뉴 미리보기', exact: true }), anchor: 'top-right' },
      ],
    });

    // 23. core-admin-dept-authority
    await adminPage.goto(`${webUrl}/admin/security/dept-authority`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '부서별 그룹 배정', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const deptMaster = adminPage.getByRole('region', { name: '부서 목록', exact: true });
    const serviceDeptBtn = deptMaster.locator('button[data-a2-master-item]', { hasText: '디지털서비스과' }).first();
    await serviceDeptBtn.waitFor({ state: 'visible', timeout: 20_000 });
    await serviceDeptBtn.click();
    const deptAuthDetail = adminPage.getByRole('region', { name: '부서 구성원 그룹 배정', exact: true });
    await deptAuthDetail.getByRole('list', { name: '부서 전체 구성원', exact: true }).waitFor({ state: 'visible', timeout: 15_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'core-admin-dept-authority',
      file: 'core-admin-dept-authority.png',
      caption: '부서별 그룹 배정 화면',
      audience: 'admin',
      route: '/admin/security/dept-authority',
      expectRoute: { pathname: '/admin/security/dept-authority', heading: '부서별 그룹 배정' },
      badges: [
        { num: '①', locator: adminPage.getByRole('textbox', { name: '부서 검색', exact: true }) },
        { num: '②', locator: deptAuthDetail.getByRole('combobox', { name: '권한 그룹', exact: true }) },
        { num: '③', locator: deptAuthDetail.getByRole('list', { name: '부서 전체 구성원', exact: true }) },
        { num: '④', locator: deptAuthDetail.getByRole('button', { name: /^선택한 \d+명에게 적용$/ }), anchor: 'top-right' },
      ],
    });

    // 24. core-admin-menus-by-authority
    await adminPage.goto(`${webUrl}/admin/system/menus/by-authority`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '그룹별 메뉴 현황', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    await adminPage.locator('#authority-select').click();
    await adminPage.getByRole('option', { name: /\(ROLE_ADMIN\)$/ }).first().click();
    const menuSection = adminPage.locator('section[aria-labelledby="menu-hierarchy-title"]');
    const firstExpand = menuSection.getByRole('button', { name: /하위 메뉴 펼치기$/ }).first();
    await firstExpand.waitFor({ state: 'visible', timeout: 20_000 });
    await firstExpand.click();
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'core-admin-menus-by-authority',
      file: 'core-admin-menus-by-authority.png',
      caption: '그룹별 메뉴 현황 화면',
      audience: 'admin',
      route: '/admin/system/menus/by-authority',
      expectRoute: { pathname: '/admin/system/menus/by-authority', heading: '그룹별 메뉴 현황' },
      fullPage: true,
      badges: [
        { num: '①', locator: adminPage.locator('#authority-select') },
        { num: '②', locator: adminPage.getByRole('button', { name: '권한 그룹 관리', exact: true }), anchor: 'top-right' },
        { num: '③', locator: menuSection },
      ],
    });

    // 25. core-admin-login-policy
    await adminPage.goto(`${webUrl}/admin/security/login-policy`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '로그인 보안 정책 관리', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const policyTable = adminPage.getByRole('table', { name: '로그인 정책 목록' });
    await policyTable.getByText(seeded.leeName).first().waitFor({ state: 'visible', timeout: 20_000 });
    await adminPage.getByTestId('mfa-site-policy').waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'core-admin-login-policy',
      file: 'core-admin-login-policy.png',
      caption: '로그인 보안 정책 관리 화면',
      audience: 'admin',
      route: '/admin/security/login-policy',
      expectRoute: { pathname: '/admin/security/login-policy', heading: '로그인 보안 정책 관리' },
      fullPage: true,
      badges: [
        { num: '①', locator: adminPage.getByTestId('mfa-site-policy') },
        { num: '②', locator: adminPage.getByLabel('사용자 ID 또는 성명 검색') },
        { num: '③', locator: policyTable },
      ],
    });

    // 26. core-admin-login-policy-modal (합성 사용자 manual_lee 행)
    await policyTable.getByRole('button', { name: `${seeded.leeName} 로그인 정책 수정`, exact: true }).click();
    const policyDialog = adminPage.getByRole('dialog').last();
    await policyDialog.waitFor({ state: 'visible', timeout: 10_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'core-admin-login-policy-modal',
      file: 'core-admin-login-policy-modal.png',
      caption: '사용자별 로그인 정책 등록·수정 모달',
      audience: 'admin',
      route: '/admin/security/login-policy',
      expectRoute: { pathname: '/admin/security/login-policy', dialog: true },
      badges: [
        { num: '①', locator: policyDialog.getByLabel('접속 제한 IP') },
        { num: '②', locator: policyDialog.getByLabel('접속 허용 시작 시간') },
        { num: '③', locator: policyDialog.getByRole('switch', { name: '계정 접속 전면 제한' }) },
        { num: '④', locator: policyDialog.getByRole('button', { name: '정책 저장', exact: true }), anchor: 'top-right' },
      ],
    });
    await policyDialog.getByRole('button', { name: '취소', exact: true }).click();
    await policyDialog.waitFor({ state: 'hidden', timeout: 10_000 });

    // 27. core-admin-system-policies
    await adminPage.goto(`${webUrl}/admin/system/policies`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '시스템 정책 관리', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const sysPolicyTable = adminPage.getByRole('table', { name: '시스템 정책 목록' });
    await sysPolicyTable.getByText('개인정보 처리방침').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'core-admin-system-policies',
      file: 'core-admin-system-policies.png',
      caption: '시스템 정책 관리 화면',
      audience: 'admin',
      route: '/admin/system/policies',
      expectRoute: { pathname: '/admin/system/policies', heading: '시스템 정책 관리' },
      badges: [
        { num: '①', locator: adminPage.getByRole('button', { name: '새 정책 등록', exact: true }), anchor: 'top-right' },
        { num: '②', locator: sysPolicyTable },
      ],
    });

    // 28. core-admin-org-policy-panel
    await adminPage.goto(`${webUrl}/admin/user/indvdl-info-policy`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '조직 정책', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const loginPolicyCard = adminPage.getByRole('button', { name: /로그인 정책 관리/ }).first();
    await loginPolicyCard.waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'core-admin-org-policy-panel',
      file: 'core-admin-org-policy-panel.png',
      caption: '조직 정책 안내 허브 화면',
      audience: 'admin',
      route: '/admin/user/indvdl-info-policy',
      expectRoute: { pathname: '/admin/user/indvdl-info-policy', heading: '조직 정책' },
      badges: [
        { num: '①', locator: adminPage.getByRole('navigation', { name: '사용자 및 조직 관리 화면 전환' }) },
        { num: '②', locator: loginPolicyCard },
      ],
    });

    await adminCtx.close();
  } finally {
    await browser.close();
  }
  return { manifestShots, browserVersion };
}

export async function run({ apiUrl, webUrl, chromium, credentials, shotsDir }) {
  const seeded = await seedCoreData(apiUrl, credentials);
  return captureCoreShots({ chromium, webUrl, credentials, seeded, shotsDir });
}
