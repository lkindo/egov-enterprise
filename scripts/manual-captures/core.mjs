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
  ensureOperationGrants,
  fail,
  kstYmd,
  loginViaUi,
  pause,
  withCapturePage,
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

  // 7) 사용자 정의 권한 그룹 1건 + 명시 부여 전용 권한(ADT_LOG_READ, DWORK_READ, DWORK_RETRY) 배정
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
  const auditGroupSnap = (await api.call('GET', `/admin/authorization/groups/${customAuthCode}`, { token: adminToken }))?.data;
  if (!auditGroupSnap?.version) throw fail('사용자 정의 권한 그룹 스냅샷을 받지 못했습니다.');
  await api.call('PUT', `/admin/authorization/groups/${customAuthCode}/grants`, {
    token: adminToken,
    body: {
      grants: [
        { type: 'OPERATION', code: 'ADT_LOG_READ' },
        { type: 'OPERATION', code: 'DWORK_READ' },
        { type: 'OPERATION', code: 'DWORK_RETRY' },
      ],
      version: auditGroupSnap.version,
      reason: '사용자 설명서 화면 준비',
      complete: true,
    },
  });
  const adminEsntlId = (await api.call('GET', `/admin/system/users/${encodeURIComponent(credentials.admin.id)}`, { token: adminToken }))?.data?.esntlId;
  if (!adminEsntlId) throw fail('관리자 esntlId 를 받지 못했습니다.');
  await api.call('PATCH', `/admin/authorization/groups/${customAuthCode}/members`, {
    token: adminToken,
    body: { add: [adminEsntlId], remove: [], reason: '사용자 설명서 화면 준비', complete: true },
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

  // 11) Wave 2: 표준 상세 코드 3건 (COM009 게시판 속성 — '제품이 읽음' 그룹)
  for (const [dtlCd, dtlCdNm, dtlCdExpln] of [
    ['BBSA01', '유효게시판', '일반 목록형 게시판 속성'],
    ['BBSA02', '갤러리', '이미지 중심 갤러리 속성'],
    ['BBSA03', '일반게시판', '표준 업무 게시판 속성'],
  ]) {
    await api.call('POST', '/admin/system/codes/detail', {
      token: adminToken,
      body: { cdId: 'COM009', dtlCd, dtlCdNm, dtlCdExpln, useYn: 'Y' },
    });
  }

  // 12) Wave 2: 행정 구역 코드 3건 (서울특별시 → 종로구 → 청운효자동)
  await api.call('POST', '/admin/system/codes/administ', {
    token: adminToken,
    body: { admdstCd: '1100000000', admdstSeCd: '1', admdstZoneNm: '서울특별시', useYn: 'Y' },
  });
  await api.call('POST', '/admin/system/codes/administ', {
    token: adminToken,
    body: { admdstCd: '1111000000', admdstSeCd: '1', admdstZoneNm: '서울특별시 종로구', upAdmdstCd: '1100000000', useYn: 'Y' },
  });
  await api.call('POST', '/admin/system/codes/administ', {
    token: adminToken,
    body: { admdstCd: '1111051500', admdstSeCd: '2', admdstZoneNm: '서울특별시 종로구 청운효자동', upAdmdstCd: '1111000000', useYn: 'Y' },
  });

  // 13) Wave 2: 실제 FILE_DELETE 후속 작업 1건 생성(2번째 미연결 파일 업로드 후 즉시 삭제)
  await api.uploadFile('/files', {
    token: userToken,
    fieldName: 'files',
    filename: 'manual-delete-job-sample.txt',
    content: '후속 작업(FILE_DELETE) 캡처용 임시 파일입니다.',
    contentType: 'text/plain; charset=utf-8',
  });
  const myFiles = (await api.call('GET', '/me/attachments?page=1&size=10', { token: userToken }))?.data?.list ?? [];
  const delTarget = myFiles.find((f) => f.originalName === 'manual-delete-job-sample.txt');
  if (!delTarget?.detailId) throw fail('삭제용 임시 첨부파일 detailId 를 찾지 못했습니다.');
  await api.call('DELETE', `/me/attachments/${encodeURIComponent(delTarget.detailId)}`, { token: userToken });

  // 14) Wave 2: 실제 403 시스템 로그 1건 + 합성 계정 1회 실패 로그인 로그 1건(잠금 임계치 5회 미만)
  await fetch(`${apiUrl}/admin/system/codes/cl`, {
    method: 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
    headers: { Authorization: `Bearer ${userToken}` },
  }).catch(() => {});
  await fetch(`${apiUrl}/auth/login`, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId: kimId, password: `wrong-${randomBytes(4).toString('hex')}` }),
  }).catch(() => {});

  return {
    adminToken,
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

async function captureCoreShots({ apiUrl, chromium, webUrl, credentials, seeded, shotsDir }) {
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
        { num: '③', locator: userPage.getByRole('heading', { level: 2, name: '업무 내용' }) },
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

    // ───────── Wave 2: 메뉴·화면·코드·로그·모니터링·후속작업·대시보드·통계(17장) ─────────
    // 29. core-admin-menus-board
    await adminPage.goto(`${webUrl}/admin/system/menus`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '시스템 메뉴 관리', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const firstMenuItem = adminPage.locator('[data-a2-master-item]').first();
    await firstMenuItem.waitFor({ state: 'visible', timeout: 20_000 });
    await firstMenuItem.click();
    await adminPage.getByRole('button', { name: '다른 곳으로 옮기기…' }).waitFor({ state: 'visible', timeout: 15_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'core-admin-menus-board',
      file: 'core-admin-menus-board.png',
      caption: '시스템 메뉴 관리 보드 및 상세 패널',
      audience: 'admin',
      route: '/admin/system/menus',
      expectRoute: { pathname: '/admin/system/menus', heading: '시스템 메뉴 관리' },
      fullPage: true,
      badges: [
        { num: '①', locator: adminPage.getByRole('tablist', { name: '메뉴 영역' }) },
        { num: '②', locator: adminPage.getByLabel('메뉴 검색') },
        { num: '③', locator: adminPage.locator('[data-menu-board]').first() },
        { num: '④', locator: adminPage.getByRole('button', { name: '변경 저장', exact: true }), anchor: 'top-right' },
      ],
    });

    // 30. core-admin-menus-move-dialog
    await adminPage.getByRole('button', { name: '다른 곳으로 옮기기…' }).click();
    const moveDialog = adminPage.getByRole('dialog', { name: '다른 곳으로 옮기기' });
    await moveDialog.waitFor({ state: 'visible', timeout: 10_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'core-admin-menus-move-dialog',
      file: 'core-admin-menus-move-dialog.png',
      caption: '다른 곳으로 옮기기 모달',
      audience: 'admin',
      route: '/admin/system/menus',
      expectRoute: { pathname: '/admin/system/menus', dialog: true },
      badges: [
        { num: '①', locator: moveDialog.getByRole('list').first() },
        { num: '②', locator: moveDialog.getByRole('group', { name: '놓을 순서' }) },
        { num: '③', locator: moveDialog.getByRole('button', { name: '선택한 위치로 메뉴 옮기기', exact: true }), anchor: 'top-right' },
      ],
    });
    await moveDialog.getByRole('button', { name: '옮기기 취소', exact: true }).click();
    await moveDialog.waitFor({ state: 'hidden', timeout: 10_000 });

    // 31. core-admin-programs-list
    await adminPage.goto(`${webUrl}/admin/system/programs`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '화면 관리', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const progTable = adminPage.getByRole('table', { name: '화면 목록' });
    await progTable.getByRole('button', { name: '메뉴에 추가' }).first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'core-admin-programs-list',
      file: 'core-admin-programs-list.png',
      caption: '화면 관리 목록 화면',
      audience: 'admin',
      route: '/admin/system/programs',
      expectRoute: { pathname: '/admin/system/programs', heading: '화면 관리' },
      fullPage: true,
      badges: [
        { num: '①', locator: adminPage.getByRole('group', { name: '화면 목록 보기' }), anchor: 'top-left' },
        { num: '②', locator: adminPage.getByLabel('화면 이름 · 경로') },
        { num: '③', locator: adminPage.getByRole('button', { name: '집계 기준', exact: true }), anchor: 'top-right' },
        { num: '④', locator: progTable },
      ],
    });

    // 32. core-admin-common-code-hub
    await adminPage.goto(`${webUrl}/admin/system/common-code`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '코드 관리', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const com009Node = adminPage.locator('[data-a2-master-item][data-a2-master-item-type="group"]').filter({ hasText: 'COM009' }).first();
    await com009Node.waitFor({ state: 'visible', timeout: 20_000 });
    await com009Node.click();
    const detailCodeTable = adminPage.getByRole('table', { name: '상세 코드 목록' });
    await detailCodeTable.getByText('BBSA01').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'core-admin-common-code-hub',
      file: 'core-admin-common-code-hub.png',
      caption: '통합 코드 관리 허브(표준 코드 탭)',
      audience: 'admin',
      route: '/admin/system/common-code',
      expectRoute: { pathname: '/admin/system/common-code', heading: '코드 관리' },
      fullPage: true,
      badges: [
        { num: '①', locator: adminPage.getByRole('tablist', { name: '코드 유형 전환' }) },
        { num: '②', locator: adminPage.getByRole('button', { name: '분류 등록', exact: true }), anchor: 'top-left' },
        { num: '③', locator: com009Node },
        { num: '④', locator: detailCodeTable },
      ],
    });

    // 33. core-admin-common-code-detail-modal
    await adminPage.getByRole('button', { name: '신규 상세 코드 등록', exact: true }).click();
    const codeDetailDialog = adminPage.getByRole('dialog', { name: '상세 코드 등록' });
    await codeDetailDialog.waitFor({ state: 'visible', timeout: 10_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'core-admin-common-code-detail-modal',
      file: 'core-admin-common-code-detail-modal.png',
      caption: '상세 코드 등록 모달',
      audience: 'admin',
      route: '/admin/system/common-code',
      expectRoute: { pathname: '/admin/system/common-code', dialog: true },
      badges: [
        { num: '①', locator: codeDetailDialog.getByLabel('코드 식별자') },
        { num: '②', locator: codeDetailDialog.getByLabel('표기 레이블') },
        { num: '③', locator: codeDetailDialog.getByLabel('사용 여부') },
        { num: '④', locator: codeDetailDialog.getByRole('button', { name: '저장', exact: true }), anchor: 'top-right' },
      ],
    });
    await codeDetailDialog.getByRole('button', { name: '취소', exact: true }).click();
    await codeDetailDialog.waitFor({ state: 'hidden', timeout: 10_000 });

    // 34. core-admin-administ-codes
    await adminPage.goto(`${webUrl}/admin/system/codes/administ`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '행정 구역 코드 관리', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const administTable = adminPage.getByRole('table', { name: '행정 구역 코드 목록' });
    await administTable.getByText('서울특별시').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'core-admin-administ-codes',
      file: 'core-admin-administ-codes.png',
      caption: '행정 구역 코드 관리 화면',
      audience: 'admin',
      route: '/admin/system/codes/administ',
      expectRoute: { pathname: '/admin/system/codes/administ', heading: '행정 구역 코드 관리' },
      fullPage: true,
      badges: [
        { num: '①', locator: adminPage.getByRole('button', { name: '신규 등록', exact: true }), anchor: 'top-right' },
        { num: '②', locator: adminPage.getByRole('textbox', { name: '행정구역명', exact: true }) },
        { num: '③', locator: administTable },
      ],
    });

    // 35. core-admin-institution-codes
    await adminPage.goto(`${webUrl}/admin/system/codes/institution`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '공공기관 코드 관리', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const instTable = adminPage.getByRole('table', { name: '공공기관 코드 목록' });
    await instTable.getByText(/등록된 기관 코드가 없습니다/).waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'core-admin-institution-codes',
      file: 'core-admin-institution-codes.png',
      caption: '공공기관 코드 관리 화면',
      audience: 'admin',
      route: '/admin/system/codes/institution',
      expectRoute: { pathname: '/admin/system/codes/institution', heading: '공공기관 코드 관리' },
      fullPage: true,
      badges: [
        { num: '①', locator: adminPage.getByRole('tablist', { name: '기관코드 화면 전환' }) },
        { num: '②', locator: adminPage.getByRole('textbox', { name: '기관명 · 코드', exact: true }) },
        { num: '③', locator: adminPage.getByRole('button', { name: '현재 페이지 엑셀 내보내기', exact: true }), anchor: 'top-right' },
        { num: '④', locator: instTable },
      ],
    });

    // 36. core-admin-logs-integrated
    await adminPage.goto(`${webUrl}/admin/system/logs`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '로그 통합 조회', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const intLogTable = adminPage.getByRole('table', { name: '시스템로그 목록' });
    await intLogTable.getByRole('button', { name: /상세 열기$/ }).first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'core-admin-logs-integrated',
      file: 'core-admin-logs-integrated.png',
      caption: '로그 통합 조회 화면',
      audience: 'admin',
      route: '/admin/system/logs',
      expectRoute: { pathname: '/admin/system/logs', heading: '로그 통합 조회' },
      fullPage: true,
      badges: [
        { num: '①', locator: adminPage.getByRole('tablist', { name: '로그 카테고리' }) },
        { num: '②', locator: adminPage.getByRole('button', { name: '전체 결과 엑셀 다운로드', exact: true }), anchor: 'top-right' },
        { num: '③', locator: adminPage.getByRole('textbox', { name: '시스템로그 검색어', exact: true }) },
        { num: '④', locator: intLogTable },
      ],
    });

    // 37. core-admin-logs-audit
    await adminPage.goto(`${webUrl}/admin/system/logs/audit`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '민감 작업 감사 원장', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const auditTable = adminPage.getByRole('table', { name: '민감 작업 감사 원장' });
    await auditTable.locator('tbody code').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'core-admin-logs-audit',
      file: 'core-admin-logs-audit.png',
      caption: '민감 작업 감사 원장 화면',
      audience: 'admin',
      route: '/admin/system/logs/audit',
      expectRoute: { pathname: '/admin/system/logs/audit', heading: '민감 작업 감사 원장' },
      fullPage: true,
      badges: [
        { num: '①', locator: adminPage.getByRole('textbox', { name: '행위자 로그인 ID', exact: true }) },
        { num: '②', locator: adminPage.getByRole('button', { name: '전체 결과 내보내기', exact: true }), anchor: 'top-right' },
        { num: '③', locator: auditTable },
      ],
    });

    // 38. core-admin-logs-login-privacy
    await adminPage.goto(`${webUrl}/admin/system/logs/privacy`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '개인정보 접근 로그', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const privacyTable = adminPage.getByRole('table', { name: '개인정보 접근 로그 목록' });
    await privacyTable.locator('tbody code').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'core-admin-logs-login-privacy',
      file: 'core-admin-logs-login-privacy.png',
      caption: '개인정보 접근 로그 화면',
      audience: 'admin',
      route: '/admin/system/logs/privacy',
      expectRoute: { pathname: '/admin/system/logs/privacy', heading: '개인정보 접근 로그' },
      fullPage: true,
      badges: [
        { num: '①', locator: adminPage.getByRole('textbox', { name: '조회 대상 정보', exact: true }) },
        { num: '②', locator: adminPage.getByRole('button', { name: '전체 결과 엑셀 다운로드', exact: true }), anchor: 'top-right' },
        { num: '③', locator: privacyTable },
      ],
    });

    // 39. core-admin-monitoring-observability
    await adminPage.goto(`${webUrl}/admin/system/monitoring/hub?tab=observability`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '가동 상태', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const statusHeading = adminPage.getByRole('heading', { level: 2, name: /^시스템 상태/ });
    await statusHeading.waitFor({ state: 'visible', timeout: 20_000 });
    await adminPage.getByRole('img', { name: /^CPU 사용률: \d+%$/ }).waitFor({ state: 'visible', timeout: 15_000 }).catch(() => null);
    const cpuGauge = adminPage.getByRole('img', { name: /^CPU 사용률:/ }).first();
    await cpuGauge.waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'core-admin-monitoring-observability',
      file: 'core-admin-monitoring-observability.png',
      caption: '모니터링 허브(가동 상태 탭)',
      audience: 'admin',
      route: '/admin/system/monitoring/hub',
      expectRoute: { pathname: '/admin/system/monitoring/hub', tab: 'observability', heading: '가동 상태' },
      fullPage: true,
      badges: [
        { num: '①', locator: adminPage.getByRole('tablist', { name: '모니터링 허브 영역 선택' }) },
        { num: '②', locator: adminPage.getByRole('button', { name: '점검 실행', exact: true }), anchor: 'top-right' },
        { num: '③', locator: cpuGauge },
        { num: '④', locator: statusHeading },
      ],
    });

    // 40. core-admin-durable-jobs
    await adminPage.goto(`${webUrl}/admin/system/durable-jobs`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '후속 작업 상태', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const durableTable = adminPage.getByRole('table', { name: '후속 작업 목록' });
    await durableTable.getByText('첨부 파일 삭제').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'core-admin-durable-jobs',
      file: 'core-admin-durable-jobs.png',
      caption: '후속 작업 상태 화면',
      audience: 'admin',
      route: '/admin/system/durable-jobs',
      expectRoute: { pathname: '/admin/system/durable-jobs', heading: '후속 작업 상태' },
      fullPage: true,
      badges: [
        { num: '①', locator: adminPage.locator('#durable-job-status-filter') },
        { num: '②', locator: durableTable },
      ],
    });

    // 41. core-admin-dashboard
    await adminPage.goto(`${webUrl}/admin`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '관리자 업무 현황', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    await adminPage.locator('#admin-operational-signals').waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'core-admin-dashboard',
      file: 'core-admin-dashboard.png',
      caption: '관리자 업무 현황 화면',
      audience: 'admin',
      route: '/admin',
      expectRoute: { pathname: '/admin', heading: '관리자 업무 현황' },
      fullPage: true,
      badges: [
        { num: '①', locator: adminPage.getByRole('button', { name: '관리 현황 새로고침', exact: true }), anchor: 'top-right' },
        { num: '②', locator: adminPage.getByRole('link', { name: /등록 사용자/ }).first() },
        { num: '③', locator: adminPage.locator('section[aria-labelledby="admin-operational-signals"]'), anchor: 'top-left' },
        { num: '④', locator: adminPage.getByRole('heading', { level: 2, name: '최근 실패 요청' }), anchor: 'top-left' },
      ],
    });

    // 42. core-admin-stats-overview
    await adminPage.goto(`${webUrl}/admin/stats`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '관리자 통계', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    await adminPage.getByRole('table', { name: '일자별 성공 로그인 통계' }).waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'core-admin-stats-overview',
      file: 'core-admin-stats-overview.png',
      caption: '관리자 통계 개요 화면',
      audience: 'admin',
      route: '/admin/stats',
      expectRoute: { pathname: '/admin/stats', heading: '관리자 통계' },
      fullPage: true,
      badges: [
        { num: '①', locator: adminPage.getByRole('navigation', { name: '통계 분석 뷰' }) },
        { num: '②', locator: adminPage.getByRole('button', { name: '엑셀 내보내기', exact: true }), anchor: 'top-right' },
        { num: '③', locator: adminPage.getByTestId('report-summary') },
        { num: '④', locator: adminPage.getByRole('table', { name: '일자별 성공 로그인 통계' }) },
      ],
    });

    // 43. core-admin-stats-screen
    await adminPage.goto(`${webUrl}/admin/stats/screen`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '시스템 활성 지표', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    await adminPage.getByRole('table', { name: '일자별 성공 로그인 건수' }).waitFor({ state: 'visible', timeout: 20_000 });
    await adminPage.getByRole('group', { name: '일자별 추이 영역 차트' }).waitFor({ state: 'visible', timeout: 15_000 });
    await pause(200);
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'core-admin-stats-screen',
      file: 'core-admin-stats-screen.png',
      caption: '시스템 활성 지표 화면',
      audience: 'admin',
      route: '/admin/stats/screen',
      expectRoute: { pathname: '/admin/stats/screen', heading: '시스템 활성 지표' },
      fullPage: true,
      badges: [
        { num: '①', locator: adminPage.getByRole('button', { name: '엑셀 내보내기', exact: true }), anchor: 'top-right' },
        { num: '②', locator: adminPage.getByRole('group', { name: '집계 기간 프리셋' }) },
        { num: '③', locator: adminPage.getByRole('table', { name: '일자별 성공 로그인 건수' }) },
      ],
    });

    // UserActivityLogAggregator 60초 플러시 대기 후 사용자 로그·사용자 통계 촬영
    const userLogApi = await createApiClient(apiUrl);
    for (let i = 0; i < 15; i += 1) {
      const res = await userLogApi.call('GET', '/admin/system/logs/user?page=1&size=5', { token: seeded.adminToken }).catch(() => null);
      if ((res?.data?.total ?? 0) > 0) break;
      await pause(5_000);
    }

    // 44. core-admin-logs-system-web-user
    await adminPage.goto(`${webUrl}/admin/system/logs/user`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '사용자 로그', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const userLogTable = adminPage.getByRole('table', { name: '사용자 로그 목록' });
    await userLogTable.locator('tbody code').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'core-admin-logs-system-web-user',
      file: 'core-admin-logs-system-web-user.png',
      caption: '사용자 로그 화면',
      audience: 'admin',
      route: '/admin/system/logs/user',
      expectRoute: { pathname: '/admin/system/logs/user', heading: '사용자 로그' },
      fullPage: true,
      badges: [
        { num: '①', locator: adminPage.getByRole('textbox', { name: '요청자명', exact: true }) },
        { num: '②', locator: adminPage.getByRole('button', { name: '전체 결과 엑셀 다운로드', exact: true }), anchor: 'top-right' },
        { num: '③', locator: userLogTable },
      ],
    });

    // 45. core-admin-stats-user
    await adminPage.goto(`${webUrl}/admin/stats/user`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '사용자 통계 분석', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const userStatsTable = adminPage.getByRole('table', { name: '일자별 조회 요청 건수' });
    await userStatsTable.waitFor({ state: 'visible', timeout: 20_000 });
    await adminPage.getByRole('group', { name: '일자별 추이 영역 차트' }).waitFor({ state: 'visible', timeout: 15_000 });
    await pause(200);
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'core-admin-stats-user',
      file: 'core-admin-stats-user.png',
      caption: '사용자 통계 분석 화면',
      audience: 'admin',
      route: '/admin/stats/user',
      expectRoute: { pathname: '/admin/stats/user', heading: '사용자 통계 분석' },
      fullPage: true,
      badges: [
        { num: '①', locator: adminPage.getByRole('group', { name: '요청 구분' }) },
        { num: '②', locator: adminPage.getByRole('group', { name: '집계 기간 프리셋' }) },
        { num: '③', locator: adminPage.getByTestId('report-summary') },
        { num: '④', locator: userStatsTable },
      ],
    });

    await adminCtx.close();
  } finally {
    await browser.close();
  }
  return { manifestShots, browserVersion };
}

/** 정기 점검(46·47). 점검 권한을 새로 배정하면 앞의 로그인이 무효가 되므로 나머지를 모두 찍은 뒤 새로 로그인한다. */
async function captureAccessReviews({ apiUrl, credentials, ...context }) {
  const api = await createApiClient(apiUrl);
  await ensureOperationGrants(api, await api.login(credentials.admin.id, credentials.admin.password), {
    groupCode: 'MANUAL_ACCESS_REVIEW', groupName: '정기 점검 담당', description: '권한과 개인정보 조회 기록의 정기 점검',
    operationCodes: ['ACS_CHCK_READ', 'ACS_CHCK_UPDATE'], assignUserIds: [credentials.admin.id],
  });
  const token = await api.login(credentials.admin.id, credentials.admin.password);
  const { summary } = (await api.call('POST', '/admin/access-reviews/authorization', {
    token, body: { name: '관리 권한 정기 점검', groupCodes: ['ROLE_ADMIN', 'MANUAL_ACCESS_REVIEW'], departmentId: null },
  })).data;
  await withCapturePage({ ...context, credentials: credentials.admin, audience: 'admin' }, async ({ page, open, shoot }) => {
    await open('/admin/security/reviews', '정기 점검');
    await page.getByRole('row').filter({ hasText: summary.name }).waitFor();
    await shoot('core-admin-access-reviews', '정기 점검 목록 화면', '/admin/security/reviews');

    await open(`/admin/security/reviews/${summary.id}`, summary.name);
    await page.getByRole('table', { name: '점검할 줄' }).getByRole('row').nth(1).waitFor();
    await shoot('core-admin-access-review-detail', '권한 점검 상세 화면', '/admin/security/reviews/[id]');
  });
}

export async function run({ apiUrl, webUrl, chromium, credentials, shotsDir }) {
  const seeded = await seedCoreData(apiUrl, credentials);
  const result = await captureCoreShots({ apiUrl, chromium, webUrl, credentials, seeded, shotsDir });
  await captureAccessReviews({ apiUrl, webUrl, chromium, credentials, shotsDir, manifestShots: result.manifestShots });
  return result;
}
