/**
 * 비공식 결재(`informalsanction`) 도메인 매뉴얼 격리 캡처 플러그인(6장: 사용자 6장).
 * 주의: COM075 상세 코드(MANUAL_TASK)를 먼저 멱등 등록하고, 대리결재 설정은 browser.close() 후 finally 에서 반드시 해제한다.
 */
import {
  CONTEXT_OPTIONS,
  captureShot,
  createApiClient,
  createSyntheticUserWithToken,
  dismissNoticePopups,
  fail,
  kstYmd,
  loginViaUi,
  pause,
} from './_shared.mjs';

export const moduleId = 'informalsanction';

function extractId(res, field) {
  if (typeof res?.data === 'string' || typeof res?.data === 'number') return res.data;
  if (res?.data && res.data[field] !== undefined) return res.data[field];
  return null;
}

async function ensureCom075Task(api, adminToken) {
  const existing = (await api.call('GET', '/admin/system/codes/detail?cdId=COM075&page=1&size=20', { token: adminToken }))?.data?.list ?? [];
  if (existing.some((d) => d.dtlCd === 'MANUAL_TASK')) return;
  await api.call('POST', '/admin/system/codes/detail', {
    token: adminToken,
    body: {
      cdId: 'COM075',
      dtlCd: 'MANUAL_TASK',
      dtlCdNm: '일반 업무',
      dtlCdExpln: '배경:\n요청 사항:\n일정/예산:',
      useYn: 'Y',
    },
  }).catch(() => null);
}

async function seedApprovalData(api, adminToken, userToken, credentials) {
  await ensureCom075Task(api, adminToken);
  const test1Info = (await api.call('GET', `/admin/system/users/${encodeURIComponent(credentials.user.id)}`, { token: adminToken }))?.data;
  const adminInfo = (await api.call('GET', `/admin/system/users/${encodeURIComponent(credentials.admin.id)}`, { token: adminToken }))?.data;
  if (!test1Info?.esntlId || !adminInfo?.esntlId) throw fail('사용자 esntlId 를 받지 못했습니다.');

  const stamp = Date.now().toString().slice(-5);
  const drafter = await createSyntheticUserWithToken(api, adminToken, {
    userId: `san_drf_${stamp}`,
    userNm: '김기안',
    email: 'san.drf@example.invalid',
  });
  const principal = await createSyntheticUserWithToken(api, adminToken, {
    userId: `san_pri_${stamp}`,
    userNm: '이부재',
    email: 'san.pri@example.invalid',
  });

  // TEST1 대기 문서 2건(일괄 승인 바 노출용) — 1건은 보완 요청 없음, 1건은 2단계 합의+참조 포함
  await api.call('POST', '/approvals', {
    token: drafter.token,
    body: {
      taskSeCd: 'MANUAL_TASK',
      docTtl: '2027년 상반기 출장 계획 승인 요청',
      docCn: '출장 일정 및 소요 예산 검토를 요청합니다.',
      reqYmd: kstYmd(0),
      stages: [
        { kind: 'APPROVAL', approverIds: [test1Info.esntlId] },
        { kind: 'AGREEMENT', approverIds: [adminInfo.esntlId] },
      ],
      references: [principal.esntlId],
    },
  });
  await api.call('POST', '/approvals', {
    token: drafter.token,
    body: {
      taskSeCd: 'MANUAL_TASK',
      docTtl: '보안 점검 장비 구입 품의',
      docCn: '점검용 장비 추가 구입을 요청합니다.',
      reqYmd: kstYmd(0),
      stages: [{ kind: 'APPROVAL', approverIds: [test1Info.esntlId] }],
    },
  });

  // TEST1 이 올린 문서 + 보완 요청 1건
  const submittedSn = extractId(await api.call('POST', '/approvals', {
    token: userToken,
    body: {
      taskSeCd: 'MANUAL_TASK',
      docTtl: '신규 교육 과정 운영 계획',
      docCn: '상반기 사용자 교육 일정을 상신합니다.',
      reqYmd: kstYmd(0),
      stages: [{ kind: 'APPROVAL', approverIds: [adminInfo.esntlId] }],
    },
  }), 'ifmlAtrzSn');
  if (submittedSn) {
    await api.call('POST', `/approvals/${submittedSn}/supplement-requests`, {
      token: adminToken,
      body: { question: '예상 참석 인원과 장소 정보를 보완해 주세요.', version: 0 },
    }).catch(() => null);
  }

  // TEST1 참조 전용 문서 1건
  await api.call('POST', '/approvals', {
    token: drafter.token,
    body: {
      taskSeCd: 'MANUAL_TASK',
      docTtl: '전사 업무 매뉴얼 배포 공유(참조)',
      docCn: '최종 배포본 공유를 위한 참조 문서입니다.',
      reqYmd: kstYmd(0),
      stages: [{ kind: 'APPROVAL', approverIds: [adminInfo.esntlId] }],
      references: [test1Info.esntlId],
    },
  });

  // TEST1 임시저장 기안 1건 + 나의 결재선 1건
  await api.call('POST', '/approvals/temporary-drafts', {
    token: userToken,
    body: {
      taskSeCd: 'MANUAL_TASK',
      docTtl: '임시저장 예시 기안',
      docCn: '작성 중인 내용입니다.',
      stages: [{ kind: 'APPROVAL', approverIds: [adminInfo.esntlId] }],
      references: [],
    },
  }).catch(() => null);
  await api.call('POST', '/approvals/saved-lines', {
    token: userToken,
    body: {
      aplnNm: '기본 결재선(관리자 승인)',
      stages: [{ kind: 'APPROVAL', approverIds: [adminInfo.esntlId] }],
    },
  }).catch(() => null);

  // 대리결재: principal(이부재) 부재 → TEST1 대리 지정 + principal 차례 문서 1건
  await api.call('PUT', `/admin/system/user-absences/${encodeURIComponent(principal.esntlId)}`, {
    token: adminToken,
    body: {
      userId: principal.esntlId,
      userAbsnYn: 'Y',
      sbtAprvrId: test1Info.esntlId,
      absnBgngYmd: kstYmd(0),
      absnEndYmd: kstYmd(1),
    },
  });
  await api.call('POST', '/approvals', {
    token: drafter.token,
    body: {
      taskSeCd: 'MANUAL_TASK',
      docTtl: '부재자 대리결재 시연 문서',
      docCn: '원결재자 부재 기간 중 대리결재 배너 확인용 문서입니다.',
      reqYmd: kstYmd(0),
      stages: [{ kind: 'APPROVAL', approverIds: [principal.esntlId] }],
    },
  });

  return { principalEsntlId: principal.esntlId, submittedSn };
}

export async function run({ apiUrl, webUrl, chromium, credentials, shotsDir }) {
  const api = await createApiClient(apiUrl);
  const adminToken = await api.login(credentials.admin.id, credentials.admin.password);
  const userToken = await api.login(credentials.user.id, credentials.user.password);
  const seeded = await seedApprovalData(api, adminToken, userToken, credentials);
  const manifestShots = [];
  const browser = await chromium.launch({ headless: true });
  const browserVersion = browser.version();
  try {
    const userCtx = await browser.newContext(CONTEXT_OPTIONS);
    const userPage = await userCtx.newPage();
    userPage.setDefaultTimeout(20_000);
    await loginViaUi(userPage, webUrl, credentials.user);
    await dismissNoticePopups(userPage);

    // 1. appr-01-inbox-pending
    await userPage.goto(`${webUrl}/approvals?tab=PENDING`, { waitUntil: 'load' });
    await userPage.getByRole('heading', { level: 1, name: '결재 허브', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    await userPage.getByText('2027년 상반기 출장 계획 승인 요청').first().waitFor({ state: 'visible', timeout: 20_000 });
    await userPage.getByText('2027년 상반기 출장 계획 승인 요청').first().click();
    await userPage.getByRole('button', { name: '결재 승인', exact: true }).first().waitFor({ state: 'visible', timeout: 15_000 });
    // 문서를 고르면 목록이 그 줄로 내려가 위의 조회 조건이 가려진다.
    await userPage.getByRole('textbox', { name: '제목·번호', exact: true }).scrollIntoViewIfNeeded();
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'appr-01-inbox-pending',
      file: 'appr-01-inbox-pending.png',
      caption: '결재 허브 — 대기 중인 결재 및 상세 처리',
      audience: 'user',
      route: '/approvals',
      expectRoute: { pathname: '/approvals' },
      fullPage: true,
      badges: [
        { num: '①', locator: userPage.getByRole('tab', { name: /대기 중인 결재/ }).first() },
        { num: '②', locator: userPage.getByRole('textbox', { name: '제목·번호', exact: true }) },
        { num: '③', locator: userPage.getByRole('button', { name: '새 결재 기안', exact: true }), anchor: 'top-right' },
        { num: '④', locator: userPage.getByRole('button', { name: '결재 승인', exact: true }).first(), anchor: 'top-left' },
      ],
    });

    // 2. appr-10-substitute (대리결재 배너 노출)
    await userPage.getByText('부재자 대리결재 시연 문서').first().click();
    await userPage.getByText(/대신 결재합니다/).first().waitFor({ state: 'visible', timeout: 15_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'appr-10-substitute',
      file: 'appr-10-substitute.png',
      caption: '대리결재 배너 노출 화면',
      audience: 'user',
      route: '/approvals',
      expectRoute: { pathname: '/approvals' },
      fullPage: true,
      badges: [],
    });

    // 3. appr-03-draft-step0 & 4. appr-04-draft-step1-line
    await userPage.getByRole('button', { name: '새 결재 기안', exact: true }).click();
    const dlg = userPage.getByRole('dialog').last();
    await dlg.waitFor({ state: 'visible', timeout: 10_000 });
    await dlg.getByText(/임시저장한 기안/).first().waitFor({ state: 'visible', timeout: 15_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'appr-03-draft-step0',
      file: 'appr-03-draft-step0.png',
      caption: '새 결재 기안 — 1단계 내용 작성',
      audience: 'user',
      route: '/approvals',
      expectRoute: { pathname: '/approvals', dialog: true },
      badges: [],
    });

    await dlg.getByRole('textbox', { name: /제목/ }).first().fill('결재 기안 시연 문서');
    await dlg.locator('#approval-draft-task-type').click();
    await userPage.getByRole('option', { name: /일반 업무/ }).first().click();
    await dlg.getByRole('button', { name: '다음', exact: true }).click();
    await dlg.getByText(/나의 결재선/).first().waitFor({ state: 'visible', timeout: 15_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'appr-04-draft-step1-line',
      file: 'appr-04-draft-step1-line.png',
      caption: '새 결재 기안 — 2단계 결재선 지정',
      audience: 'user',
      route: '/approvals',
      expectRoute: { pathname: '/approvals', dialog: true },
      badges: [],
    });
    await dlg.getByRole('button', { name: '취소', exact: true }).click();
    await pause(200);
    const discardBtn = userPage.getByRole('button', { name: /버리기|닫기|확인/ }).last();
    if (await discardBtn.isVisible().catch(() => false)) await discardBtn.click().catch(() => null);

    // 5. appr-06-submitted-track
    await userPage.goto(`${webUrl}/approvals?tab=SUBMITTED`, { waitUntil: 'load' });
    await userPage.getByText('신규 교육 과정 운영 계획').first().waitFor({ state: 'visible', timeout: 20_000 });
    await userPage.getByText('신규 교육 과정 운영 계획').first().click();
    await userPage.getByText(/보완 요청/).first().waitFor({ state: 'visible', timeout: 15_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'appr-06-submitted-track',
      file: 'appr-06-submitted-track.png',
      caption: '내가 올린 결재 — 보완 답변 및 결재 진행 관리',
      audience: 'user',
      route: '/approvals',
      expectRoute: { pathname: '/approvals' },
      fullPage: true,
      badges: [],
    });

    // 6. appr-09-referenced
    await userPage.goto(`${webUrl}/approvals?tab=REFERENCED`, { waitUntil: 'load' });
    await userPage.getByText('전사 업무 매뉴얼 배포 공유(참조)').first().waitFor({ state: 'visible', timeout: 20_000 });
    await userPage.getByText('전사 업무 매뉴얼 배포 공유(참조)').first().click();
    await userPage.getByText(/참조로 받은 문서입니다/).first().waitFor({ state: 'visible', timeout: 15_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'appr-09-referenced',
      file: 'appr-09-referenced.png',
      caption: '참조된 결재(읽기 전용)',
      audience: 'user',
      route: '/approvals',
      expectRoute: { pathname: '/approvals' },
      fullPage: true,
      badges: [],
    });
    await userCtx.close();
  } finally {
    await browser.close();
    // 후속 모듈에 대리결재 상태가 남지 않도록 반드시 해제한다.
    try {
      const freshAdminToken = await api.login(credentials.admin.id, credentials.admin.password);
      await api.call('PUT', `/admin/system/user-absences/${encodeURIComponent(seeded.principalEsntlId)}`, {
        token: freshAdminToken,
        body: { userId: seeded.principalEsntlId, userAbsnYn: 'N', sbtAprvrId: null, absnBgngYmd: null, absnEndYmd: null },
      });
    } catch {
      // 격리 스택 종료 전 최선 노력 정리
    }
  }
  return { manifestShots, browserVersion };
}
