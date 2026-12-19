#!/usr/bin/env node
/**
 * 도메인별 상세 매뉴얼 격리 캡처 러너(제품 도구).
 *
 * 일회성 PostgreSQL 17(--tmpfs) + 백엔드 bootJar(SPRING_PROFILES_ACTIVE=e2e) +
 * Next.js 프로덕션 서버 + loopback /verify 통제 서버를 기동하고,
 * assertIsolatedTarget() 통과 후에만 합성 한국어 데이터를 시드·로그인·캡처한다.
 *
 * 결과물(`<out>/*.png` + `<out>/manifest.json`)에는 쿠키·토큰·trace·비디오를 저장하지 않는다.
 *
 * 사용:
 *   node scripts/manual-capture.mjs [--module survey] [--out build/manual/captures]
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  closeSync,
  copyFileSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertIsolatedTarget,
  assertOwnedDatabase,
  rehearsesAuthorizationContract,
} from './e2e-isolation.mjs';
import { ensureQueued } from './heavy-run-queue.mjs';
import {
  assertBuildTarget,
  assertNoDotEnv,
  awaitChildExit,
  closedEnvironment,
  createIsolatedJwtEnvironment,
  createIsolatedMfaEnvironment,
  frontendStartArguments,
  onTermination,
  runCleanupSteps,
} from './run-isolated-e2e.mjs';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_OUT_REL = 'build/manual/captures';
const VIEWPORT = Object.freeze({ width: 1280, height: 800 });
const SAFE_SHOT_FILE_RE = /^[a-z0-9][a-z0-9._-]*\.png$/i;
const ADMIN_LOGIN_ATTEMPTS = 4;
const ADMIN_LOGIN_RETRY_MS = 5000;

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function fail(message) {
  return new Error(`manual-capture: ${message}`);
}

function kstYmd(offsetDays = 0) {
  const target = new Date(Date.now() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(target).replaceAll('-', '');
}

function assertContained(baseDir, candidate, label) {
  const base = path.resolve(baseDir);
  const resolved = path.resolve(candidate);
  const rel = path.relative(base, resolved);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw fail(`${label}가 허용 범위를 벗어났습니다.`);
  }
  return resolved;
}

function readJsonIfPresent(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

function backendLayout(projectRoot) {
  const lock = readJsonIfPresent(path.join(projectRoot, 'reusable-base-lock.json'));
  return lock?.layout === 'single-module' ? 'single-module' : 'multi-module';
}

function currentCommitSha(projectRoot) {
  try {
    return execFileSync('git', ['-C', projectRoot, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return 'unknown';
  }
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', () => reject(fail('사용 가능한 로컬 포트를 할당하지 못했습니다.')));
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function createApiClient(apiUrl) {
  const call = async (method, route, { token, body } = {}) => {
    const response = await fetch(`${apiUrl}${route}`, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    let json = null;
    if (text) {
      try { json = JSON.parse(text); } catch { json = null; }
    }
    if (!response.ok) {
      const code = typeof json?.code === 'string' ? ` (${json.code})` : '';
      const msg = typeof json?.message === 'string' ? `: ${json.message}` : '';
      throw fail(`API ${method} ${route} 실패 — HTTP ${response.status}${code}${msg}`);
    }
    return json;
  };

  const login = async (userId, password) => {
    for (let attempt = 1; attempt <= ADMIN_LOGIN_ATTEMPTS; attempt += 1) {
      try {
        const res = await call('POST', '/auth/login', { body: { userId, password } });
        const accessToken = res?.data?.accessToken;
        if (accessToken) return accessToken;
      } catch (error) {
        if (attempt === ADMIN_LOGIN_ATTEMPTS) throw error;
      }
      await pause(ADMIN_LOGIN_RETRY_MS);
    }
    throw fail(`로그인(${userId})에 실패했습니다.`);
  };

  return { call, login };
}

/** 합성 한국어 설문·여론조사·온라인 투표 데이터를 격리 DB 에만 시드한다(개인정보 0건). */
async function seedSurveyData(apiUrl, credentials) {
  const api = await createApiClient(apiUrl);
  const adminToken = await api.login(credentials.admin.id, credentials.admin.password);
  const userToken = await api.login(credentials.user.id, credentials.user.password);
  const beginYmd = kstYmd(0);
  const endYmd = kstYmd(30);

  // 1) 여론조사 1건 + 일반 사용자 1표
  const opinionTitle = '2026년 하반기 업무포털 만족도 여론조사';
  const opinionCreated = await api.call('POST', '/polls', {
    token: adminToken,
    body: {
      pollNm: opinionTitle,
      pollBgngYmd: beginYmd,
      pollEndYmd: endYmd,
      pollKndCd: '001',
      pollDsuseYn: 'N',
      pollArticles: [
        { pollArtclNm: '매우 만족' },
        { pollArtclNm: '만족' },
        { pollArtclNm: '보통' },
        { pollArtclNm: '불만족' },
      ],
    },
  });
  const opinionPollSn = opinionCreated?.data;
  if (!opinionPollSn) throw fail('여론조사 시드 ID 를 받지 못했습니다.');
  const opinionDetail = await api.call('GET', `/polls/${opinionPollSn}`, { token: userToken });
  const opinionFirstArticle = opinionDetail?.data?.pollArticles?.[0]?.pollArtclSn;
  const opinionVersion = opinionDetail?.data?.version;
  if (!opinionFirstArticle || opinionVersion == null) {
    throw fail('여론조사 상세(항목·버전) 조회 결과가 불완전합니다.');
  }
  await api.call('POST', `/polls/${opinionPollSn}/vote/${opinionFirstArticle}?version=${opinionVersion}`, {
    token: userToken,
  });

  // 2) 설문 템플릿 1건
  const templateCreated = await api.call('POST', '/admin/system/surveys/templates', {
    token: adminToken,
    body: {
      srvyTmpltTypeCd: 'STD_WORK',
      srvyTmpltExpln: '표준 업무환경 설문 템플릿',
    },
  });
  const templateSn = templateCreated?.data;
  if (!templateSn) throw fail('설문 템플릿 시드 ID 를 받지 못했습니다.');

  // 3) 문항형 설문 공개·진행 중 1건 (단일 + 복수 + 주관식)
  const activeSurveyTitle = '2026년 하반기 디지털 업무환경 설문조사';
  const activeSurveyBody = {
    srvyTtl: activeSurveyTitle,
    srvyPrps: '사내 협업 도구 및 업무 포털 만족도 조사',
    srvyWrtGdCn: '모든 문항에 응답한 뒤 제출해 주세요.',
    srvyBgngYmd: beginYmd,
    srvyEndYmd: endYmd,
    srvyTmpltSn: templateSn,
  };
  const activeCreated = await api.call('POST', '/admin/system/surveys', {
    token: adminToken,
    body: activeSurveyBody,
  });
  const activeSurveySn = activeCreated?.data;
  if (!activeSurveySn) throw fail('공개 설문 시드 ID 를 받지 못했습니다.');

  let activeVersion = (await api.call('GET', `/admin/system/surveys/${activeSurveySn}`, { token: adminToken }))?.data?.version;
  if (activeVersion == null) throw fail('공개 설문 초기 버전을 받지 못했습니다.');

  const addQuestionAndItems = async (qstn, items = []) => {
    const qRes = await api.call('POST', `/admin/system/surveys/${activeSurveySn}/questions`, {
      token: adminToken,
      body: { ...qstn, srvyVersion: activeVersion },
    });
    const qId = qRes?.data?.id;
    activeVersion = qRes?.data?.srvyVersion;
    if (!qId || activeVersion == null) throw fail('문항 시드 응답이 불완전합니다.');
    for (const [idx, artclCn] of items.entries()) {
      const iRes = await api.call('POST', `/admin/system/surveys/questions/${qId}/items`, {
        token: adminToken,
        body: { artclSn: idx + 1, artclCn, etcAnsYn: 'N', srvyVersion: activeVersion },
      });
      activeVersion = iRes?.data?.srvyVersion;
      if (activeVersion == null) throw fail('선택 항목 시드 응답이 불완전합니다.');
    }
    return qId;
  };

  await addQuestionAndItems(
    { qstnCn: '업무 포털의 전반적인 만족도는 어떠신가요?', qstnTypeCd: '1', qstnSn: 1, maxChcCnt: 1 },
    ['매우 만족', '만족', '보통'],
  );
  await addQuestionAndItems(
    { qstnCn: '가장 자주 이용하는 기능을 모두 골라 주세요.', qstnTypeCd: '1', qstnSn: 2, maxChcCnt: 2 },
    ['전자결재·업무허브', '게시판·지식 공유', '설문·투표 참여'],
  );
  // 주관식(qstnTypeCd='2')은 백엔드가 '자유 응답' 슬롯 항목을 자동 생성한다.
  await addQuestionAndItems(
    { qstnCn: '업무 환경 개선을 위해 바라는 점이 있다면 자유롭게 적어 주세요.', qstnTypeCd: '2', qstnSn: 3, maxChcCnt: 1 },
  );

  await api.call('PUT', `/admin/system/surveys/${activeSurveySn}`, {
    token: adminToken,
    body: { ...activeSurveyBody, rlsYn: 'Y', version: activeVersion },
  });

  // 4) 문항형 설문 초안 1건 (비공개 rlsYn='N')
  const draftSurveyTitle = '2027년 교육 수요 사전 설문(초안)';
  const draftCreated = await api.call('POST', '/admin/system/surveys', {
    token: adminToken,
    body: {
      srvyTtl: draftSurveyTitle,
      srvyBgngYmd: beginYmd,
      srvyEndYmd: endYmd,
      srvyTmpltSn: templateSn,
    },
  });
  const draftSurveySn = draftCreated?.data;
  if (!draftSurveySn) throw fail('초안 설문 시드 ID 를 받지 못했습니다.');
  let draftVersion = (await api.call('GET', `/admin/system/surveys/${draftSurveySn}`, { token: adminToken }))?.data?.version;
  const draftQ = await api.call('POST', `/admin/system/surveys/${draftSurveySn}/questions`, {
    token: adminToken,
    body: {
      qstnCn: '우선 개설을 희망하는 교육 과정을 선택해 주세요.',
      qstnTypeCd: '1',
      qstnSn: 1,
      maxChcCnt: 1,
      srvyVersion: draftVersion,
    },
  });
  draftVersion = draftQ?.data?.srvyVersion;
  const draftQId = draftQ?.data?.id;
  for (const [idx, artclCn] of ['직무 역량 강화', 'AI·데이터 활용'].entries()) {
    const iRes = await api.call('POST', `/admin/system/surveys/questions/${draftQId}/items`, {
      token: adminToken,
      body: { artclSn: idx + 1, artclCn, etcAnsYn: 'N', srvyVersion: draftVersion },
    });
    draftVersion = iRes?.data?.srvyVersion;
  }

  // 5) 온라인 투표 1건 (POLL01)
  const onlinePollTitle = '2026년 4분기 사내 세미나 주제 선정 투표';
  const onlinePollCreated = await api.call('POST', '/polls', {
    token: adminToken,
    body: {
      pollNm: onlinePollTitle,
      pollBgngYmd: beginYmd,
      pollEndYmd: endYmd,
      pollKndCd: 'POLL01',
      pollDsuseYn: 'N',
      pollArticles: [
        { pollArtclNm: '생성형 AI 업무 적용 사례' },
        { pollArtclNm: '클라우드 보안 아키텍처' },
        { pollArtclNm: '데이터 기반 의사결정' },
      ],
    },
  });
  const onlinePollSn = onlinePollCreated?.data;
  if (!onlinePollSn) throw fail('온라인 투표 시드 ID 를 받지 못했습니다.');

  return {
    opinionPollSn,
    opinionTitle,
    templateSn,
    activeSurveySn,
    activeSurveyTitle,
    draftSurveySn,
    draftSurveyTitle,
    onlinePollSn,
    onlinePollTitle,
  };
}

async function waitForStableRender(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

async function assertRouteState(page, { pathname, tab = null, heading = null, dialog = false }) {
  const url = new URL(page.url());
  if (url.pathname !== pathname) {
    throw fail(`기대 경로(${pathname})와 다릅니다: ${url.pathname}`);
  }
  if (tab !== null && url.searchParams.get('tab') !== tab) {
    throw fail(`기대 tab(${tab})과 다릅니다: ${url.searchParams.get('tab')}`);
  }
  if (heading) {
    await page.getByRole('heading', { level: 1, name: heading }).first().waitFor({ state: 'visible', timeout: 20_000 });
  }
  if (dialog) {
    await page.getByRole('dialog').last().waitFor({ state: 'visible', timeout: 20_000 });
  }
}

/**
 * 대상 요소의 정확한 개수를 검증한 뒤 최상단 z-index 번호 배지 오버레이를 그려 캡처하고 finally 에서 제거한다.
 */
async function captureShot(page, shotsDir, manifestShots, {
  id,
  file,
  caption,
  audience,
  route,
  expectRoute,
  badges = [],
  fullPage = false,
  cropLocator = null,
}) {
  if (!SAFE_SHOT_FILE_RE.test(file)) throw fail(`허용되지 않은 캡처 파일명: ${file}`);
  if (expectRoute) await assertRouteState(page, expectRoute);
  await waitForStableRender(page);

  const vp = page.viewportSize() ?? VIEWPORT;
  // 1패스: 모든 배지 대상이 보일 때까지 대기하고 필요한 경우 스크롤을 먼저 끝낸다.
  for (const badge of badges) {
    await badge.locator.first().waitFor({ state: 'visible', timeout: 15_000 });
    const count = await badge.locator.count();
    if (count !== 1) {
      throw fail(`배지 대상이 유일하지 않습니다(${id} ${badge.num} — count=${count}).`);
    }
    const visible = await badge.locator.isVisible();
    if (!visible) {
      throw fail(`배지 대상이 보이지 않습니다(${id} ${badge.num}).`);
    }
    if (!fullPage) {
      const box = await badge.locator.boundingBox();
      if (box && (box.y < 0 || box.y + box.height > vp.height)) {
        await badge.locator.scrollIntoViewIfNeeded().catch(() => {});
      }
    }
  }

  let clipRect = null;
  if (cropLocator) {
    await cropLocator.waitFor({ state: 'visible', timeout: 15_000 });
    await cropLocator.scrollIntoViewIfNeeded().catch(() => {});
  }

  await waitForStableRender(page);

  // 2패스: 스크롤이 끝난 뒤 모든 배지와 크롭 영역 좌표를 한 번에 측정한다.
  const badgeCoords = [];
  for (const badge of badges) {
    const box = await badge.locator.boundingBox();
    if (!box || box.width === 0 || box.height === 0) {
      throw fail(`배지 대상 좌표를 구할 수 없습니다(${id} ${badge.num}).`);
    }
    badgeCoords.push({
      num: badge.num,
      anchor: badge.anchor ?? 'top-left',
      offsetX: badge.offsetX ?? 0,
      offsetY: badge.offsetY ?? 0,
      rect: box,
    });
  }
  if (cropLocator) {
    const cbox = await cropLocator.boundingBox();
    if (!cbox || cbox.width === 0 || cbox.height === 0) {
      throw fail(`크롭 영역 좌표를 구할 수 없습니다(${id}).`);
    }
    clipRect = cbox;
  }

  await waitForStableRender(page);
  const overlayId = `manual-badge-overlay-${id}`;
  const outPath = assertContained(shotsDir, path.join(shotsDir, file), '캡처 파일');

  try {
    await page.evaluate(({ coords, idAttr, isFullPage }) => {
      const old = document.getElementById(idAttr);
      if (old) old.remove();
      const scrollX = isFullPage ? window.scrollX : 0;
      const scrollY = isFullPage ? window.scrollY : 0;
      const host = document.createElement('div');
      host.id = idAttr;
      host.setAttribute('aria-hidden', 'true');
      host.style.position = isFullPage ? 'absolute' : 'fixed';
      host.style.top = '0';
      host.style.left = '0';
      host.style.width = isFullPage ? `${document.documentElement.scrollWidth}px` : '100vw';
      host.style.height = isFullPage ? `${document.documentElement.scrollHeight}px` : '100vh';
      host.style.pointerEvents = 'none';
      host.style.zIndex = '2147483647';

      for (const item of coords) {
        const badge = document.createElement('div');
        badge.textContent = item.num;
        let x = item.rect.x + scrollX + item.offsetX;
        let y = item.rect.y + scrollY + item.offsetY;
        if (item.anchor === 'top-right') {
          x = item.rect.x + item.rect.width + scrollX - 18 + item.offsetX;
          y = item.rect.y + scrollY - 10 + item.offsetY;
        } else if (item.anchor === 'left') {
          x = item.rect.x + scrollX - 28 + item.offsetX;
          y = item.rect.y + scrollY + (item.rect.height / 2) - 12 + item.offsetY;
        } else if (item.anchor === 'right') {
          x = item.rect.x + item.rect.width + scrollX + 6 + item.offsetX;
          y = item.rect.y + scrollY + (item.rect.height / 2) - 12 + item.offsetY;
        } else {
          x = item.rect.x + scrollX - 10 + item.offsetX;
          y = item.rect.y + scrollY - 10 + item.offsetY;
        }
        x = Math.max(4, x);
        y = Math.max(4, y);
        badge.style.position = 'absolute';
        badge.style.left = `${x}px`;
        badge.style.top = `${y}px`;
        badge.style.width = '24px';
        badge.style.height = '24px';
        badge.style.borderRadius = '9999px';
        badge.style.background = '#dc2626';
        badge.style.color = '#ffffff';
        badge.style.border = '2px solid #ffffff';
        badge.style.boxShadow = '0 2px 6px rgba(15, 23, 42, 0.45)';
        badge.style.display = 'flex';
        badge.style.alignItems = 'center';
        badge.style.justifyContent = 'center';
        badge.style.fontSize = '13px';
        badge.style.fontWeight = '800';
        badge.style.lineHeight = '1';
        badge.style.fontFamily = "'Nuri Sans', 'Malgun Gothic', sans-serif";
        host.appendChild(badge);
      }
      document.body.appendChild(host);
    }, { coords: badgeCoords, idAttr: overlayId, isFullPage: fullPage });

    await waitForStableRender(page);
    if (cropLocator && clipRect) {
      const vp = page.viewportSize() ?? VIEWPORT;
      const pad = 16;
      const x = Math.max(0, Math.floor(clipRect.x - pad));
      const y = Math.max(0, Math.floor(clipRect.y - pad));
      const width = Math.min(vp.width - x, Math.ceil(clipRect.width + pad * 2));
      const height = Math.min(vp.height - y, Math.ceil(clipRect.height + pad * 2));
      await page.screenshot({ path: outPath, animations: 'disabled', clip: { x, y, width, height } });
    } else {
      await page.screenshot({ path: outPath, animations: 'disabled', fullPage });
    }
  } finally {
    await page.evaluate((idAttr) => {
      document.getElementById(idAttr)?.remove();
    }, overlayId).catch(() => {});
  }

  const bytes = readFileSync(outPath);
  manifestShots.push({
    id,
    file,
    caption,
    audience,
    route,
    sha256: sha256(bytes),
    sizeBytes: bytes.length,
    badgeCount: badges.length,
    fullPage,
  });
  console.log(`[manual-capture] shot ok: ${id} -> ${file} (${bytes.length}B, 배지 ${badges.length}개)`);
}

async function loginViaUi(page, webUrl, creds) {
  await page.goto(`${webUrl}/login`, { waitUntil: 'load' });
  await page.locator('input[name="userId"], #userId, input[autocomplete="username"]').first().waitFor({ state: 'visible', timeout: 30_000 });
  await page.locator('input[name="userId"], #userId, input[autocomplete="username"]').first().fill(creds.id);
  await page.locator('input[type="password"]').first().fill(creds.password);
  await page.locator('button[type="submit"]').first().click();
  await page.waitForURL((url) => url.pathname !== '/login', { timeout: 30_000 });
}

async function captureSurveyShots({ chromium, webUrl, credentials, seeded, shotsDir }) {
  const manifestShots = [];
  const browser = await chromium.launch({ headless: true });
  const browserVersion = browser.version();
  const contextOptions = {
    locale: 'ko-KR',
    timezoneId: 'Asia/Seoul',
    deviceScaleFactor: 1,
    viewport: VIEWPORT,
    reducedMotion: 'reduce',
  };

  try {
    // ───────── 일반 사용자(10장) ─────────
    const userCtx = await browser.newContext(contextOptions);
    await userCtx.addInitScript(() => {
      try { window.localStorage.setItem('egov_smart_tour_v1', 'true'); } catch { /* ignore */ }
    });
    const userPage = await userCtx.newPage();
    await loginViaUi(userPage, webUrl, credentials.user);

    // 1. survey-user-menu (목록 행이 로딩된 뒤 촬영해 스켈레톤 상태 캡처를 막는다)
    await userPage.goto(`${webUrl}/survey`, { waitUntil: 'load' });
    await userPage.getByRole('heading', { level: 1, name: '온라인 설문 조사' }).waitFor({ state: 'visible', timeout: 20_000 });
    const activeRow = userPage.getByRole('row').filter({ hasText: seeded.activeSurveyTitle });
    await activeRow.waitFor({ state: 'visible', timeout: 20_000 });
    const headerParticipation = userPage.locator('header').getByRole('button', { name: /^참여(?:\s|$)/ });
    await headerParticipation.click();
    const userSidebar = userPage.locator('#primary-sidebar');
    const sidebarSurveyLink = userSidebar.getByRole('link', { name: '설문 참여', exact: true });
    const sidebarPollLink = userSidebar.getByRole('link', { name: '투표 참여', exact: true });
    await sidebarSurveyLink.waitFor({ state: 'visible', timeout: 10_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'survey-user-menu',
      file: 'survey-user-menu.png',
      caption: '일반 사용자 참여 영역과 하위 메뉴',
      audience: 'user',
      route: '/survey',
      expectRoute: { pathname: '/survey', heading: '온라인 설문 조사' },
      badges: [
        { num: '①', locator: headerParticipation, anchor: 'top-right' },
        { num: '②', locator: sidebarSurveyLink, anchor: 'right' },
        { num: '③', locator: sidebarPollLink, anchor: 'right' },
      ],
    });

    // 2. survey-user-list
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'survey-user-list',
      file: 'survey-user-list.png',
      caption: '온라인 설문 조사 목록 화면',
      audience: 'user',
      route: '/survey',
      expectRoute: { pathname: '/survey', heading: '온라인 설문 조사' },
      badges: [
        { num: '①', locator: activeRow.getByText(seeded.activeSurveyTitle, { exact: true }) },
        { num: '②', locator: activeRow.locator('td').nth(1) },
        { num: '③', locator: activeRow.getByText('진행중', { exact: true }) },
        { num: '④', locator: activeRow.getByRole('button', { name: /상세 이동/ }), anchor: 'left' },
      ],
    });

    // 3. survey-user-detail-form (fullPage)
    await userPage.goto(`${webUrl}/survey/${seeded.activeSurveySn}`, { waitUntil: 'load' });
    await userPage.getByRole('heading', { level: 1, name: '설문 응답', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    await userPage.getByText(seeded.activeSurveyTitle, { exact: true }).first().waitFor({ state: 'visible', timeout: 20_000 });
    const q1Field = userPage.locator('fieldset').nth(0);
    const q2Field = userPage.locator('fieldset').nth(1);
    const q3Field = userPage.locator('fieldset').nth(2);
    const submitBtn = userPage.getByRole('button', { name: '응답 제출', exact: true });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'survey-user-detail-form',
      file: 'survey-user-detail-form.png',
      caption: '문항형 설문 응답 화면 전체 구성',
      audience: 'user',
      route: '/survey/[id]',
      expectRoute: { pathname: `/survey/${seeded.activeSurveySn}`, heading: '설문 응답' },
      fullPage: true,
      badges: [
        { num: '①', locator: userPage.getByRole('heading', { level: 1, name: '설문 응답', exact: true }), anchor: 'right', offsetX: 8 },
        { num: '②', locator: q1Field, anchor: 'left' },
        { num: '③', locator: q2Field, anchor: 'left' },
        { num: '④', locator: q3Field, anchor: 'left' },
        { num: '⑤', locator: submitBtn, anchor: 'top-right' },
      ],
    });

    // 4. survey-user-detail-form-zoom
    const submitWrap = userPage.locator('#survey-submit-hint');
    const q2Badge = q2Field.getByText(/복수 선택 가능/);
    const q3Textarea = q3Field.locator('textarea');
    await q2Field.scrollIntoViewIfNeeded();
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'survey-user-detail-form-zoom',
      file: 'survey-user-detail-form-zoom.png',
      caption: '복수 선택·주관식·응답 제출 영역',
      audience: 'user',
      route: '/survey/[id]',
      expectRoute: { pathname: `/survey/${seeded.activeSurveySn}` },
      badges: [
        { num: '①', locator: q2Badge, anchor: 'right' },
        { num: '②', locator: q3Textarea },
        { num: '③', locator: submitBtn, anchor: 'top-left' },
        { num: '④', locator: submitWrap, anchor: 'top-right' },
      ],
    });

    // 5. survey-user-detail-stats-hidden
    const hiddenStatsNotice = userPage.getByText('진행 중인 설문의 결과는 응답한 뒤나 설문이 끝난 뒤에 볼 수 있습니다.');
    await hiddenStatsNotice.scrollIntoViewIfNeeded();
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'survey-user-detail-stats-hidden',
      file: 'survey-user-detail-stats-hidden.png',
      caption: '진행 중 미응답자의 결과 통계 숨김 안내',
      audience: 'user',
      route: '/survey/[id]',
      expectRoute: { pathname: `/survey/${seeded.activeSurveySn}` },
      cropLocator: userPage.locator('section[aria-labelledby="survey-stats-heading"]'),
      badges: [
        { num: '①', locator: hiddenStatsNotice },
      ],
    });

    // 일반 사용자 설문 응답 제출 (이후 통계·관리자 응답 목록·상세 화면 캡처에 반영)
    await q1Field.getByRole('radio', { name: '만족', exact: true }).check();
    await q2Field.getByRole('checkbox', { name: '설문·투표 참여', exact: true }).check();
    await q3Textarea.fill('화면 안내와 응답 제출 절차가 명확해 사용하기 편했습니다.');
    await submitBtn.click();
    await userPage.getByRole('button', { name: '제출 완료', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });

    // 6. survey-user-stats-page
    await userPage.goto(`${webUrl}/survey/stats?srvySn=${seeded.activeSurveySn}`, { waitUntil: 'load' });
    await userPage.getByRole('heading', { level: 1, name: '설문 결과 통계' }).waitFor({ state: 'visible', timeout: 20_000 });
    const excelBtn = userPage.getByRole('button', { name: '결과를 엑셀로 내려받기' });
    await excelBtn.waitFor({ state: 'visible', timeout: 20_000 });
    const statsSummary = userPage.locator('details > summary');
    const firstStatCard = userPage.getByText('업무 포털의 전반적인 만족도는 어떠신가요?').first();
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'survey-user-stats-page',
      file: 'survey-user-stats-page.png',
      caption: '설문 결과 통계 및 엑셀 내려받기 화면',
      audience: 'user',
      route: '/survey/stats',
      expectRoute: { pathname: '/survey/stats', heading: '설문 결과 통계' },
      badges: [
        { num: '①', locator: statsSummary },
        { num: '②', locator: excelBtn, anchor: 'left' },
        { num: '③', locator: firstStatCard },
      ],
    });

    // 7. poll-user-list
    await userPage.goto(`${webUrl}/admin/survey/polls/participate`, { waitUntil: 'load' });
    const onlineCard = userPage.getByRole('button').filter({ hasText: seeded.onlinePollTitle });
    const opinionCard = userPage.getByRole('button').filter({ hasText: seeded.opinionTitle });
    await onlineCard.waitFor({ state: 'visible', timeout: 20_000 });
    await opinionCard.waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'poll-user-list',
      file: 'poll-user-list.png',
      caption: '온라인 투표 참여 목록 화면',
      audience: 'user',
      route: '/admin/survey/polls/participate',
      expectRoute: { pathname: '/admin/survey/polls/participate' },
      badges: [
        { num: '①', locator: onlineCard.getByText('진행중', { exact: true }) },
        { num: '②', locator: opinionCard.getByText('참여 완료 · 결과 보기', { exact: true }) },
        { num: '③', locator: onlineCard.locator('div.tabular-nums') },
        { num: '④', locator: onlineCard.locator('h3') },
      ],
    });

    // 8. poll-user-vote
    await onlineCard.click();
    const voteSubmitOpenBtn = userPage.getByRole('button', { name: '투표 제출하기' });
    await voteSubmitOpenBtn.waitFor({ state: 'visible', timeout: 20_000 });
    const firstPollOption = userPage.locator('label').filter({ hasText: '생성형 AI 업무 적용 사례' });
    const backToListBtn = userPage.getByRole('button', { name: '목록으로', exact: true });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'poll-user-vote',
      file: 'poll-user-vote.png',
      caption: '투표 항목 선택 화면',
      audience: 'user',
      route: '/admin/survey/polls/participate',
      expectRoute: { pathname: '/admin/survey/polls/participate' },
      badges: [
        { num: '①', locator: userPage.getByText(seeded.onlinePollTitle, { exact: true }).first() },
        { num: '②', locator: firstPollOption },
        { num: '③', locator: backToListBtn },
        { num: '④', locator: voteSubmitOpenBtn, anchor: 'top-right' },
      ],
    });

    // 9. poll-user-vote-confirm
    await firstPollOption.click();
    await voteSubmitOpenBtn.click();
    const voteConfirmDialog = userPage.getByRole('dialog').last();
    await voteConfirmDialog.waitFor({ state: 'visible', timeout: 10_000 });
    const voteConfirmBtn = voteConfirmDialog.getByRole('button', { name: '투표 제출', exact: true });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'poll-user-vote-confirm',
      file: 'poll-user-vote-confirm.png',
      caption: '투표 제출 확인 대화상자',
      audience: 'user',
      route: '/admin/survey/polls/participate',
      expectRoute: { pathname: '/admin/survey/polls/participate', dialog: true },
      badges: [
        { num: '①', locator: voteConfirmDialog.getByText(/바꾸거나 취소할 수 없습니다/) },
        { num: '②', locator: voteConfirmBtn },
      ],
    });

    // 10. poll-user-result
    await voteConfirmBtn.click();
    const resultBadge = userPage.getByText('참여 완료', { exact: true }).first();
    await resultBadge.waitFor({ state: 'visible', timeout: 20_000 });
    await userPage.getByText('1표', { exact: true }).first().waitFor({ state: 'visible', timeout: 20_000 });
    const firstResultRow = userPage.locator('li').filter({ hasText: '생성형 AI 업무 적용 사례' }).first();
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'poll-user-result',
      file: 'poll-user-result.png',
      caption: '투표 참여 완료 및 집계 결과 화면',
      audience: 'user',
      route: '/admin/survey/polls/participate',
      expectRoute: { pathname: '/admin/survey/polls/participate' },
      badges: [
        { num: '①', locator: resultBadge },
        { num: '②', locator: firstResultRow },
        { num: '③', locator: backToListBtn },
      ],
    });

    await userCtx.close();

    // ───────── 관리자·운영자(15장) ─────────
    const adminCtx = await browser.newContext(contextOptions);
    await adminCtx.addInitScript(() => {
      try { window.localStorage.setItem('egov_smart_tour_v1', 'true'); } catch { /* ignore */ }
    });
    const adminPage = await adminCtx.newPage();
    await loginViaUi(adminPage, webUrl, credentials.admin);

    // 11. survey-admin-menu
    await adminPage.goto(`${webUrl}/admin/survey/hub?tab=manage`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '여론조사 관리', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const adminHeaderBtn = adminPage.locator('header').getByRole('button', { name: /^관리 센터(?:\s|$)/ });
    await adminHeaderBtn.click();
    const adminSidebar = adminPage.locator('#primary-sidebar');
    const sidebarSurveyParent = adminSidebar.getByRole('link', { name: '설문·투표 관리', exact: true });
    await sidebarSurveyParent.waitFor({ state: 'visible', timeout: 10_000 });
    const sidebarStatsLink = adminSidebar.getByRole('link', { name: '설문 통계 및 결과 분석', exact: true });
    if (!(await sidebarStatsLink.isVisible())) {
      await adminSidebar.getByRole('button', { name: /^설문·투표 관리/ }).click();
      await sidebarStatsLink.waitFor({ state: 'visible', timeout: 10_000 });
    }
    const sidebarTemplatesLink = adminSidebar.getByRole('link', { name: '설문템플릿관리', exact: true });
    const sidebarQuestionsLink = adminSidebar.getByRole('link', { name: '질문관리', exact: true });
    const sidebarPollsLink = adminSidebar.getByRole('link', { name: '투표 관리', exact: true });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'survey-admin-menu',
      file: 'survey-admin-menu.png',
      caption: '관리자 관리 센터와 설문·투표 관리 메뉴',
      audience: 'admin',
      route: '/admin/survey/hub',
      expectRoute: { pathname: '/admin/survey/hub', tab: 'manage', heading: '여론조사 관리' },
      badges: [
        { num: '①', locator: adminHeaderBtn, anchor: 'top-right' },
        { num: '②', locator: sidebarSurveyParent, anchor: 'right' },
        { num: '③', locator: sidebarStatsLink, anchor: 'right' },
        { num: '④', locator: sidebarTemplatesLink, anchor: 'right' },
        { num: '⑤', locator: sidebarQuestionsLink, anchor: 'right' },
        { num: '⑥', locator: sidebarPollsLink, anchor: 'right' },
      ],
    });

    // 12. survey-admin-opinion-list
    const opinionTabList = adminPage.getByRole('tablist', { name: '설문조사 관리 탭' });
    const gotoPollsLink = adminPage.getByRole('link', { name: /온라인 투표 관리로 이동/ });
    const opinionSearchInput = adminPage.getByLabel('여론조사 제목');
    const createOpinionBtn = adminPage.getByRole('button', { name: /여론조사 등록/ }).first();
    const opinionTable = adminPage.getByRole('table', { name: '여론조사 목록' });
    await adminPage.getByText(seeded.opinionTitle, { exact: true }).first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'survey-admin-opinion-list',
      file: 'survey-admin-opinion-list.png',
      caption: '여론조사 관리 탭 화면',
      audience: 'admin',
      route: '/admin/survey/hub',
      expectRoute: { pathname: '/admin/survey/hub', tab: 'manage', heading: '여론조사 관리' },
      badges: [
        { num: '①', locator: opinionTabList },
        { num: '②', locator: gotoPollsLink },
        { num: '③', locator: opinionSearchInput },
        { num: '④', locator: createOpinionBtn, anchor: 'top-right' },
        { num: '⑤', locator: opinionTable },
      ],
    });

    // 13. survey-admin-opinion-create-modal
    await createOpinionBtn.click();
    const opinionDialog = adminPage.getByRole('dialog').last();
    await opinionDialog.waitFor({ state: 'visible', timeout: 10_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'survey-admin-opinion-create-modal',
      file: 'survey-admin-opinion-create-modal.png',
      caption: '여론조사 등록 모달',
      audience: 'admin',
      route: '/admin/survey/hub',
      expectRoute: { pathname: '/admin/survey/hub', tab: 'manage', dialog: true },
      badges: [
        { num: '①', locator: opinionDialog.locator('#pollNm') },
        { num: '②', locator: opinionDialog.locator('#pollBgngYmd') },
        { num: '③', locator: opinionDialog.locator('#poll-knd-cd') },
        { num: '④', locator: opinionDialog.locator('[data-testid="poll-submit-button"]') },
      ],
    });
    await opinionDialog.getByRole('button', { name: '취소', exact: true }).click();
    await opinionDialog.waitFor({ state: 'hidden', timeout: 10_000 });

    // 14. survey-admin-opinion-detail
    await adminPage.goto(`${webUrl}/admin/survey/manage/${seeded.opinionPollSn}`, { waitUntil: 'load' });
    await adminPage.getByText(seeded.opinionTitle, { exact: true }).first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'survey-admin-opinion-detail',
      file: 'survey-admin-opinion-detail.png',
      caption: '여론조사 상세 및 항목별 득표 화면',
      audience: 'admin',
      route: '/admin/survey/manage/[id]',
      expectRoute: { pathname: `/admin/survey/manage/${seeded.opinionPollSn}`, heading: '설문 상세' },
      badges: [
        { num: '①', locator: adminPage.getByText(seeded.opinionTitle, { exact: true }).first() },
        { num: '②', locator: adminPage.locator('[data-testid="poll-edit-button"]') },
        { num: '③', locator: adminPage.getByText('매우 만족', { exact: true }).first() },
      ],
    });

    // 15. survey-admin-opinion-stats
    await adminPage.goto(`${webUrl}/admin/survey/hub?tab=stats`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '여론조사 통계', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    await adminPage.getByText(seeded.opinionTitle, { exact: true }).first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'survey-admin-opinion-stats',
      file: 'survey-admin-opinion-stats.png',
      caption: '여론조사 통계 탭 화면',
      audience: 'admin',
      route: '/admin/survey/hub',
      expectRoute: { pathname: '/admin/survey/hub', tab: 'stats', heading: '여론조사 통계' },
      badges: [
        { num: '①', locator: adminPage.getByLabel('여론조사명') },
        { num: '②', locator: adminPage.getByText('전체 여론조사', { exact: true }).first() },
        { num: '③', locator: adminPage.getByRole('table', { name: '여론조사별 응답 집계' }) },
      ],
    });

    // 16. survey-admin-templates
    await adminPage.goto(`${webUrl}/admin/survey/hub?tab=templates`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '설문 템플릿 관리', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    await adminPage.getByText('STD_WORK', { exact: true }).first().waitFor({ state: 'visible', timeout: 20_000 });
    const templateTypeInput = adminPage.getByLabel('템플릿 유형 코드');
    const templateSubmitBtn = adminPage.getByRole('button', { name: '템플릿 추가' });
    const templateListBox = adminPage.getByText('STD_WORK', { exact: true }).first();
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'survey-admin-templates',
      file: 'survey-admin-templates.png',
      caption: '설문 템플릿 관리 탭 화면',
      audience: 'admin',
      route: '/admin/survey/hub',
      expectRoute: { pathname: '/admin/survey/hub', tab: 'templates', heading: '설문 템플릿 관리' },
      badges: [
        { num: '①', locator: templateTypeInput },
        { num: '②', locator: templateSubmitBtn, anchor: 'top-right' },
        { num: '③', locator: templateListBox },
      ],
    });

    // 17. survey-admin-questions-draft (fullPage)
    await adminPage.goto(`${webUrl}/admin/survey/hub?tab=questions`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '설문지·문항 관리', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const surveySelect = adminPage.locator('#questions-srvy');
    await surveySelect.waitFor({ state: 'visible', timeout: 20_000 });
    await surveySelect.selectOption(String(seeded.draftSurveySn));
    await adminPage.getByText('우선 개설을 희망하는 교육 과정을 선택해 주세요.').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'survey-admin-questions-draft',
      file: 'survey-admin-questions-draft.png',
      caption: '설문지·문항 관리 탭(초안 공개 전) 화면',
      audience: 'admin',
      route: '/admin/survey/hub',
      expectRoute: { pathname: '/admin/survey/hub', tab: 'questions', heading: '설문지·문항 관리' },
      fullPage: true,
      badges: [
        { num: '①', locator: surveySelect },
        { num: '②', locator: adminPage.getByRole('button', { name: /제목·기간 수정/ }).first() },
        { num: '③', locator: adminPage.getByRole('button', { name: /복제/ }).first() },
        { num: '④', locator: adminPage.getByRole('button', { name: '응답자에게 공개', exact: true }) },
        { num: '⑤', locator: adminPage.getByRole('button', { name: '설문지 삭제', exact: true }) },
        { num: '⑥', locator: adminPage.getByText('우선 개설을 희망하는 교육 과정을 선택해 주세요.').first() },
      ],
    });

    // 18. survey-admin-questions-create-zoom
    const newQInput = adminPage.getByLabel('새 문항 내용');
    const modeSelect = adminPage.getByLabel('선택 방식');
    await modeSelect.selectOption('multiple');
    const maxChcInput = adminPage.getByLabel('최대 선택 수');
    await maxChcInput.waitFor({ state: 'visible', timeout: 10_000 });
    const createTitleInput = adminPage.locator('#new-survey-title');
    const createBeginDate = adminPage.locator('form').filter({ has: createTitleInput }).locator('input[type="date"]').first();
    await createTitleInput.scrollIntoViewIfNeeded();
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'survey-admin-questions-create-zoom',
      file: 'survey-admin-questions-create-zoom.png',
      caption: '설문지 등록 폼 및 새 문항 추가 영역',
      audience: 'admin',
      route: '/admin/survey/hub',
      expectRoute: { pathname: '/admin/survey/hub', tab: 'questions', heading: '설문지·문항 관리' },
      fullPage: true,
      badges: [
        { num: '①', locator: createTitleInput },
        { num: '②', locator: createBeginDate },
        { num: '③', locator: newQInput },
        { num: '④', locator: modeSelect },
        { num: '⑤', locator: maxChcInput, anchor: 'top-right' },
      ],
    });

    // 19. survey-admin-copy-modal
    await adminPage.getByRole('button', { name: /복제/ }).first().click();
    const copyDialog = adminPage.getByRole('dialog').last();
    await copyDialog.waitFor({ state: 'visible', timeout: 10_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'survey-admin-copy-modal',
      file: 'survey-admin-copy-modal.png',
      caption: '설문 복제 모달',
      audience: 'admin',
      route: '/admin/survey/hub',
      expectRoute: { pathname: '/admin/survey/hub', tab: 'questions', dialog: true },
      badges: [
        { num: '①', locator: copyDialog.locator('#copy-srvyTtl') },
        { num: '②', locator: copyDialog.locator('#copy-srvyBgngYmd') },
        { num: '③', locator: copyDialog.locator('button[type="submit"]').first() },
      ],
    });
    await copyDialog.getByRole('button', { name: '취소', exact: true }).click();
    await copyDialog.waitFor({ state: 'hidden', timeout: 10_000 });

    // 20. survey-admin-response-list
    await adminPage.goto(`${webUrl}/survey/response`, { waitUntil: 'load' });
    const freeTextRow = adminPage.getByRole('row').filter({ hasText: '화면 안내와 응답 제출 절차가 명확해' }).first();
    await freeTextRow.waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'survey-admin-response-list',
      file: 'survey-admin-response-list.png',
      caption: '설문조사 응답 관리 목록 화면',
      audience: 'admin',
      route: '/survey/response',
      expectRoute: { pathname: '/survey/response', heading: '설문조사 응답 관리' },
      badges: [
        { num: '①', locator: adminPage.getByRole('link', { name: '통계 보기' }) },
        { num: '②', locator: adminPage.getByLabel('응답자 이름 검색') },
        { num: '③', locator: freeTextRow.getByRole('button', { name: new RegExp(seeded.activeSurveyTitle) }).or(freeTextRow.getByText(seeded.activeSurveyTitle)).first() },
        { num: '④', locator: freeTextRow.getByText(/화면 안내와 응답 제출 절차가 명확해/).first() },
        { num: '⑤', locator: freeTextRow.getByRole('link', { name: /응답 상세보기/ }), anchor: 'left' },
        { num: '⑥', locator: freeTextRow.getByRole('button', { name: /전체 제출 취소/ }), anchor: 'right' },
      ],
    });

    // 21. survey-admin-response-cancel-modal
    await freeTextRow.getByRole('button', { name: /전체 제출 취소/ }).click();
    const cancelDialog = adminPage.getByRole('dialog').last();
    await cancelDialog.waitFor({ state: 'visible', timeout: 10_000 });
    const keepBtn = cancelDialog.getByRole('button', { name: '그대로 두기', exact: true });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'survey-admin-response-cancel-modal',
      file: 'survey-admin-response-cancel-modal.png',
      caption: '전체 제출 취소 확인 대화상자',
      audience: 'admin',
      route: '/survey/response',
      expectRoute: { pathname: '/survey/response', dialog: true },
      badges: [
        { num: '①', locator: cancelDialog.getByText(/취소한 답변은 복구할 수 없습니다/) },
        { num: '②', locator: cancelDialog.getByRole('button', { name: '전체 제출 취소', exact: true }) },
        { num: '③', locator: keepBtn },
      ],
    });
    await keepBtn.click();
    await cancelDialog.waitFor({ state: 'hidden', timeout: 10_000 });

    // 22. survey-admin-response-detail
    await freeTextRow.getByRole('link', { name: /응답 상세보기/ }).click();
    await adminPage.getByRole('heading', { level: 1, name: '설문 응답 상세', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const detailPath = new URL(adminPage.url()).pathname;
    if (!/^\/survey\/response\/\d+$/.test(detailPath)) {
      throw fail(`예상치 못한 응답 상세 경로입니다: ${detailPath}`);
    }
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'survey-admin-response-detail',
      file: 'survey-admin-response-detail.png',
      caption: '설문 응답 상세 화면',
      audience: 'admin',
      route: '/survey/response/[id]',
      expectRoute: { pathname: detailPath, heading: '설문 응답 상세' },
      badges: [
        { num: '①', locator: adminPage.getByText('응답자 정보', { exact: true }).first() },
        { num: '②', locator: adminPage.getByText(/화면 안내와 응답 제출 절차가 명확해/).first() },
        { num: '④', locator: adminPage.getByRole('button', { name: '목록으로', exact: true }).last() },
      ],
    });

    // 23. poll-admin-list
    await adminPage.goto(`${webUrl}/admin/survey/polls`, { waitUntil: 'load' });
    const onlineAdminRow = adminPage.getByRole('row').filter({ hasText: seeded.onlinePollTitle }).first();
    await onlineAdminRow.waitFor({ state: 'visible', timeout: 20_000 });
    const addPollBtn = adminPage.getByRole('button', { name: /신규 설문 등록/ }).first();
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'poll-admin-list',
      file: 'poll-admin-list.png',
      caption: '온라인 투표 관리 목록 화면',
      audience: 'admin',
      route: '/admin/survey/polls',
      expectRoute: { pathname: '/admin/survey/polls', heading: '온라인 투표 관리' },
      badges: [
        { num: '①', locator: adminPage.getByRole('textbox', { name: '설문명' }) },
        { num: '②', locator: addPollBtn, anchor: 'top-right' },
        { num: '③', locator: adminPage.getByText(/조회된 \d+건 기준/) },
        { num: '④', locator: adminPage.getByRole('table', { name: '온라인 투표 목록' }) },
      ],
    });

    // 24. poll-admin-create-modal
    await addPollBtn.click();
    const pollCreateDialog = adminPage.getByRole('dialog').last();
    await pollCreateDialog.waitFor({ state: 'visible', timeout: 10_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'poll-admin-create-modal',
      file: 'poll-admin-create-modal.png',
      caption: '온라인 투표 신규 설문 등록 모달',
      audience: 'admin',
      route: '/admin/survey/polls',
      expectRoute: { pathname: '/admin/survey/polls', dialog: true },
      badges: [
        { num: '①', locator: pollCreateDialog.locator('#new-poll-name') },
        { num: '②', locator: pollCreateDialog.locator('#new-poll-begin') },
        { num: '③', locator: pollCreateDialog.getByRole('button', { name: /항목 추가/ }).first() },
        { num: '④', locator: pollCreateDialog.getByRole('button', { name: '설문 등록', exact: true }).first() },
      ],
    });
    await pollCreateDialog.getByRole('button', { name: '취소', exact: true }).click();
    await pollCreateDialog.waitFor({ state: 'hidden', timeout: 10_000 });

    // 25. poll-admin-edit-modal
    await onlineAdminRow.getByRole('button', { name: /수정/ }).first().click();
    const pollEditDialog = adminPage.getByRole('dialog').last();
    await pollEditDialog.waitFor({ state: 'visible', timeout: 10_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'poll-admin-edit-modal',
      file: 'poll-admin-edit-modal.png',
      caption: '온라인 투표 수정 모달',
      audience: 'admin',
      route: '/admin/survey/polls',
      expectRoute: { pathname: '/admin/survey/polls', dialog: true },
      badges: [
        { num: '①', locator: pollEditDialog.locator('#pollNm') },
        { num: '②', locator: pollEditDialog.locator('#poll-dsuse-yn') },
        { num: '③', locator: pollEditDialog.locator('[data-testid="poll-submit-button"]') },
      ],
    });

    await adminCtx.close();
  } finally {
    await browser.close();
  }
  return { manifestShots, browserVersion };
}

function parseCliArgs(argv) {
  let root = DEFAULT_ROOT;
  let moduleName = 'survey';
  let outDir = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--module') moduleName = argv[++i] ?? '';
    else if (arg.startsWith('--module=')) moduleName = arg.slice('--module='.length);
    else if (arg === '--out') outDir = argv[++i] ?? '';
    else if (arg.startsWith('--out=')) outDir = arg.slice('--out='.length);
    else if (arg === '--root') root = argv[++i] ?? '';
    else throw fail(`알 수 없는 인자: ${arg}`);
  }
  if (moduleName !== 'survey') {
    throw fail(`현재 Phase 0 캡처 러너는 'survey' 모듈만 지원합니다(입력: ${moduleName}).`);
  }
  const resolvedRoot = path.resolve(root);
  const resolvedOutDir = outDir ? path.resolve(outDir) : path.join(resolvedRoot, DEFAULT_OUT_REL);
  assertContained(path.join(resolvedRoot, 'build'), resolvedOutDir, '--out 출력 경로');
  return {
    root: resolvedRoot,
    moduleName,
    outDir: resolvedOutDir,
  };
}

function assertCaptureSupported(projectRoot, moduleName) {
  const lock = readJsonIfPresent(path.join(projectRoot, 'reusable-base-lock.json'));
  if (!lock) return;
  if (lock.vendorProjection?.vendor) {
    throw fail(`벤더 생성 프로젝트(${lock.vendorProjection.vendor})는 격리 PostgreSQL 캡처 러너를 지원하지 않습니다.`);
  }
  const domains = lock.composition?.resolvedDomains;
  if (Array.isArray(domains) && !domains.includes(moduleName)) {
    throw fail(`이 프로젝트 구성에 '${moduleName}' 기능이 포함돼 있지 않습니다.`);
  }
}

async function main(argv = process.argv.slice(2)) {
  const args = parseCliArgs(argv);
  const { root, outDir } = args;
  assertCaptureSupported(root, args.moduleName);
  const frontend = path.join(root, 'frontend');
  assertNoDotEnv(root);
  assertNoDotEnv(frontend);

  const startedAt = Date.now();
  const clean = closedEnvironment();
  const docker = (dockerArgs) => execFileSync('docker', dockerArgs, {
    env: clean,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const context = JSON.parse(docker(['context', 'inspect']))[0];
  if (!/^(npipe:\/\/|unix:\/\/)/.test(context?.Endpoints?.docker?.Host ?? '')) {
    throw fail('로컬 Docker 데몬이 필요합니다.');
  }

  const runId = randomBytes(12).toString('hex');
  const workDir = path.join(root, 'build', 'manual-capture', runId);
  mkdirSync(workDir, { recursive: true, mode: 0o700 });
  const manifestFile = path.join(workDir, 'runtime.json');
  const manifest = {
    version: 1,
    runId,
    token: randomBytes(32).toString('hex'),
    createdAt: Date.now(),
    databaseId: '',
  };
  const databaseName = `egov-manual-${runId}`;
  const children = new Set();
  let ownedDatabase = false;
  let api;
  let web;
  let control;
  let ready = false;
  let aborted = false;
  let abortCleanup;

  const assertActive = () => { if (aborted) throw fail('실행이 취소됐습니다.'); };
  const isAlive = (child) => child?.pid && child.exitCode === null && child.signalCode === null;
  const inspect = (id) => JSON.parse(docker(['inspect', id]))[0];
  const launch = (name, command, childArgs, cwd, environment) => {
    assertActive();
    const log = openSync(path.join(workDir, `${name}.log`), 'w', 0o600);
    const child = spawn(command, childArgs, {
      cwd,
      env: environment,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', log, log],
    });
    closeSync(log);
    children.add(child);
    child.on('error', () => { /* waitReady/awaitChildExit reports bounded failure */ });
    return child;
  };
  const run = async (name, command, childArgs, cwd, environment) => {
    await awaitChildExit(launch(name, command, childArgs, cwd, environment), name, () => aborted);
  };
  const waitReady = async (url, child, timeout = 180_000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      assertActive();
      if (child && !isAlive(child)) throw fail('기동 중인 격리 앱 프로세스가 종료됐습니다.');
      try {
        if ((await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(2000) })).ok) return;
      } catch { /* retry */ }
      await pause(500);
    }
    throw fail(`격리 앱 준비 제한 시간을 초과했습니다: ${url}`);
  };
  const stopChild = async (child) => {
    if (!isAlive(child)) return;
    const ended = new Promise((resolve) => child.once('exit', resolve));
    if (process.platform === 'win32') {
      try {
        execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
          timeout: 15_000,
        });
      } catch {
        if (isAlive(child)) child.kill();
      }
    } else {
      try { process.kill(-child.pid, 'SIGTERM'); } catch { if (isAlive(child)) child.kill(); }
    }
    await Promise.race([ended, pause(10_000)]);
    if (isAlive(child)) {
      try { process.kill(process.platform === 'win32' ? child.pid : -child.pid, 'SIGKILL'); } catch { /* exited */ }
      await Promise.race([ended, pause(5_000)]);
    }
  };
  const abort = () => {
    aborted = true;
    ready = false;
    abortCleanup = Promise.all([...children].map(stopChild));
  };
  const stopListening = onTermination(abort);

  try {
    const java = clean.JAVA_HOME
      ? path.join(clean.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java')
      : 'java';
    const singleModule = backendLayout(root) === 'single-module';
    const jarDir = path.join(root, singleModule ? 'build/libs' : 'api-server/build/libs');
    console.log('[manual-capture] 백엔드 bootJar 빌드 중...');
    await run('backend-build', java, [
      '-classpath', path.join(root, 'gradle/wrapper/gradle-wrapper.jar'),
      'org.gradle.wrapper.GradleWrapperMain',
      singleModule ? 'bootJar' : ':api-server:bootJar',
      '--no-daemon',
    ], root, clean);
    const jars = readdirSync(jarDir).filter((name) => name.endsWith('.jar') && !name.endsWith('-plain.jar'));
    if (jars.length !== 1) throw fail('bootJar 는 정확히 1개여야 합니다.');

    const rehearsal = rehearsesAuthorizationContract(root);
    const dbPassword = randomBytes(24).toString('hex');
    console.log('[manual-capture] 일회성 PostgreSQL 17(tmpfs) 기동 중...');
    manifest.databaseId = execFileSync('docker', [
      'run', '-d', '--rm', '--name', databaseName,
      '--label', 'egov.task=isolated-e2e',
      '--label', `egov.e2e.run=${runId}`,
      '--label', 'egov.purpose=manual-capture',
      '--tmpfs', '/var/lib/postgresql/data:rw',
      '-p', '127.0.0.1::5432',
      '-e', 'POSTGRES_PASSWORD',
      '-e', 'POSTGRES_DB=authz_e2e',
      '-e', 'POSTGRES_USER=egov',
      'postgres:17-alpine',
    ], {
      env: { ...clean, POSTGRES_PASSWORD: dbPassword },
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    ownedDatabase = true;

    const verifyRuntime = () => assertOwnedDatabase(inspect(manifest.databaseId), manifest);
    const databasePort = verifyRuntime();
    const dbDeadline = Date.now() + 60_000;
    while (true) {
      assertActive();
      try {
        docker(['exec', manifest.databaseId, 'pg_isready', '-U', 'egov', '-d', 'authz_e2e']);
        break;
      } catch {
        if (Date.now() > dbDeadline) throw fail('PostgreSQL 준비 제한 시간을 초과했습니다.');
        await pause(500);
      }
    }

    const apiPort = await freePort();
    const webPort = await freePort();
    const apiUrl = `http://127.0.0.1:${apiPort}/api/v1`;
    const webUrl = `http://127.0.0.1:${webPort}`;
    const isolatedJwt = createIsolatedJwtEnvironment();
    const apiEnvironment = {
      ...clean,
      SPRING_PROFILES_ACTIVE: 'e2e',
      ...createIsolatedMfaEnvironment(),
      DB_URL: `jdbc:postgresql://127.0.0.1:${databasePort}/authz_e2e`,
      DB_USERNAME: 'egov',
      DB_PASSWORD: dbPassword,
      ...(rehearsal ? {
        NURI_AUTHORIZATION_ISOLATED_CUTOVER: 'true',
        NURI_AUTHORIZATION_DISPOSABLE_DATABASE_ACK: 'CONFIRMED_DISPOSABLE_AUTHZ_DATABASE',
      } : {}),
      SERVER_ADDRESS: '127.0.0.1',
      SERVER_PORT: String(apiPort),
      ...isolatedJwt.api,
      CORS_ALLOWED_ORIGINS: webUrl,
      JWT_ACCESS_TOKEN_VALIDITY_MS: '21600000',
      ALGORITHM_KEY: randomBytes(24).toString('hex'),
      FILE_UPLOAD_PATH: path.join(workDir, 'uploads'),
      NURI_LOG_RETENTION_ENABLED: 'false',
      NURI_ATTACHMENT_INTEGRITY_ENABLED: 'false',
    };
    console.log('[manual-capture] 격리 백엔드 기동 중...');
    api = launch('backend', java, [
      '-jar', path.join(jarDir, jars[0]),
      '--spring.config.location=classpath:/',
      ...(rehearsal === false ? ['--nuri.e2e.cleanup-existing-data=false'] : []),
    ], workDir, apiEnvironment);
    await waitReady(`http://127.0.0.1:${apiPort}/actuator/health`, api);

    const feRequire = createRequire(path.join(frontend, 'package.json'));
    const next = feRequire.resolve('next/dist/bin/next');
    const feEnv = {
      ...clean,
      NODE_ENV: 'production',
      NODE_OPTIONS: '--max-old-space-size=8192',
      NEXT_PUBLIC_API_URL: apiUrl,
      BACKEND_API_URL: `${apiUrl}/`,
      BACKEND_ACTUATOR_URL: `http://127.0.0.1:${apiPort}/actuator`,
      NEXT_PUBLIC_WEB_URL: webUrl,
      JWT_VERIFY_KEYS_JSON: isolatedJwt.frontend.JWT_VERIFY_KEYS_JSON,
      NEXT_PUBLIC_APP_ENV: 'test',
      TRUSTED_EDGE_PROXY: '',
      ALLOW_INSECURE_LOOPBACK_AUTH_COOKIE: 'true',
      E2E_ISOLATION_MANIFEST: manifestFile,
      NO_PROXY: '127.0.0.1,localhost',
    };
    console.log('[manual-capture] Next.js 프로덕션 빌드 중...');
    await run('frontend-build', process.execPath, [next, 'build'], frontend, feEnv);
    assertBuildTarget(JSON.parse(readFileSync(path.join(frontend, '.next/routes-manifest.json'), 'utf8')), apiUrl);

    console.log('[manual-capture] Next.js 서버 기동 중...');
    web = launch('frontend', process.execPath, frontendStartArguments(next, webPort), frontend, feEnv);
    await waitReady(`${webUrl}/login`, web);

    control = createServer((req, res) => {
      const actual = Buffer.from(req.headers.authorization ?? '');
      const expected = Buffer.from(`Bearer ${manifest.token}`);
      try {
        const authorized = actual.length === expected.length && timingSafeEqual(actual, expected);
        if (!authorized || !ready || !isAlive(web) || !isAlive(api)) {
          throw fail('owner unavailable');
        }
        verifyRuntime();
        if (req.method !== 'POST' || req.url !== '/verify') {
          res.writeHead(404).end('{"ready":false}');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ready: true, runId, databaseId: manifest.databaseId }));
      } catch {
        res.writeHead(403).end('{"ready":false}');
      }
    });
    await new Promise((resolve) => control.listen(0, '127.0.0.1', resolve));
    Object.assign(manifest, {
      apiUrl,
      webUrl,
      controlUrl: `http://127.0.0.1:${control.address().port}/verify`,
    });
    writeFileSync(manifestFile, JSON.stringify(manifest), { flag: 'wx', mode: 0o600 });
    ready = true;

    // 모든 시드·로그인·캡처 전 격리 소유 증명 통과 필수
    await assertIsolatedTarget(feEnv);
    console.log('[manual-capture] 격리 소유 검증 통과 — 합성 데이터 시드 시작');

    const { TEST_CREDENTIALS } = await import('../frontend/e2e/synthetic-test-credentials.mjs');
    const seeded = await seedSurveyData(apiUrl, TEST_CREDENTIALS);

    const stagingDir = path.join(workDir, 'staged-captures');
    mkdirSync(stagingDir, { recursive: true, mode: 0o700 });
    const playwrightPkg = feRequire('@playwright/test');
    const playwrightVersion = feRequire('@playwright/test/package.json').version;
    const { manifestShots, browserVersion } = await captureSurveyShots({
      chromium: playwrightPkg.chromium,
      webUrl,
      credentials: TEST_CREDENTIALS,
      seeded,
      shotsDir: stagingDir,
    });

    const elapsedMs = Date.now() - startedAt;
    const captureManifest = {
      schemaVersion: 1,
      moduleId: args.moduleName,
      commit: currentCommitSha(root),
      capturedAt: new Date().toISOString(),
      elapsedMs,
      playwrightVersion,
      chromiumVersion: browserVersion,
      os: `${os.platform()}-${os.release()}-${os.arch()}`,
      viewport: VIEWPORT,
      deviceScaleFactor: 1,
      locale: 'ko-KR',
      timezoneId: 'Asia/Seoul',
      shotCount: manifestShots.length,
      shots: manifestShots,
    };
    writeFileSync(path.join(stagingDir, 'manifest.json'), `${JSON.stringify(captureManifest, null, 2)}\n`, 'utf8');

    // 모든 25장과 manifest 작성이 끝난 뒤에만 기존 outDir(build/ 하위 검증됨)을 교체한다.
    assertContained(path.join(root, 'build'), outDir, '--out 출력 경로');
    rmSync(outDir, { recursive: true, force: true });
    mkdirSync(outDir, { recursive: true });
    for (const shot of manifestShots) {
      copyFileSync(path.join(stagingDir, shot.file), path.join(outDir, shot.file));
    }
    copyFileSync(path.join(stagingDir, 'manifest.json'), path.join(outDir, 'manifest.json'));
    console.log(`[manual-capture] 완료: ${manifestShots.length}장 (${Math.round(elapsedMs / 1000)}초) -> ${path.relative(root, outDir).replaceAll('\\', '/')}`);
  } finally {
    ready = false;
    await runCleanupSteps([
      () => {
        try { unlinkSync(manifestFile); } catch (error) { if (error?.code !== 'ENOENT') throw error; }
      },
      async () => { if (control) await new Promise((resolve) => control.close(resolve)); },
      () => Promise.all([...children].map(stopChild)),
      () => abortCleanup,
      () => {
        if (ownedDatabase) {
          assertOwnedDatabase(inspect(manifest.databaseId), manifest);
          docker(['stop', manifest.databaseId]);
        }
      },
      stopListening,
    ]);
    console.log(`[manual-capture] 임시 실행 로그 위치: ${path.relative(root, workDir).replaceAll('\\', '/')}`);
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  try {
    const preflightArgs = parseCliArgs(process.argv.slice(2));
    assertCaptureSupported(preflightArgs.root, preflightArgs.moduleName);
  } catch (error) {
    console.error(`[manual-capture] 실패: ${error.message}`);
    process.exit(1);
  }
  ensureQueued('manual-capture');
  main().catch((error) => {
    console.error(`[manual-capture] 실패: ${error.message}`);
    process.exitCode = 1;
  });
}
