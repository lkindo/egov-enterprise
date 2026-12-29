/**
 * 도메인별 상세 매뉴얼 격리 캡처 공용 유틸리티(제품 도구).
 *
 * 개별 모듈 캡처 플러그인(`scripts/manual-captures/<moduleId>.mjs`)이 공유한다.
 * import 시 부수 효과가 없으며 producer 전용 스크립트에 의존하지 않는다.
 */
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

export const VIEWPORT = Object.freeze({ width: 1280, height: 800 });
export const SAFE_SHOT_FILE_RE = /^[a-z0-9][a-z0-9._-]*\.png$/i;
export const SAFE_MODULE_ID_RE = /^[a-z][a-z0-9-]*$/;
export const ADMIN_LOGIN_ATTEMPTS = 4;
export const ADMIN_LOGIN_RETRY_MS = 5000;

export const CONTEXT_OPTIONS = Object.freeze({
  locale: 'ko-KR',
  timezoneId: 'Asia/Seoul',
  deviceScaleFactor: 1,
  viewport: VIEWPORT,
  reducedMotion: 'reduce',
});

/** 사진에 나오는 일반 사용자의 이름. 시드 계정의 시험용 이름을 독자가 보지 않게 바꿔 찍는다. */
export const DEMO_USER_NAME = '한도윤';

export const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

export function fail(message) {
  return new Error(`manual-capture: ${message}`);
}

export function kstYmd(offsetDays = 0) {
  const target = new Date(Date.now() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(target).replaceAll('-', '');
}

export function assertContained(baseDir, candidate, label) {
  const base = path.resolve(baseDir);
  const resolved = path.resolve(candidate);
  const rel = path.relative(base, resolved);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw fail(`${label}가 허용 범위를 벗어났습니다.`);
  }
  return resolved;
}

export function readJsonIfPresent(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

export async function createApiClient(apiUrl) {
  const parseResponse = async (method, route, response) => {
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
    return parseResponse(method, route, response);
  };

  const uploadFile = async (route, { token, fieldName = 'files', filename, content, contentType = 'text/plain; charset=utf-8', json = {} } = {}) => {
    const form = new FormData();
    for (const [name, value] of Object.entries(json)) form.append(name, new Blob([JSON.stringify(value)], { type: 'application/json' }));
    form.append(fieldName, new Blob([content], { type: contentType }), filename);
    const response = await fetch(`${apiUrl}${route}`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: form,
    });
    return parseResponse('POST', route, response);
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

  return { call, uploadFile, login };
}

export async function waitForStableRender(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

/** 화면에 남은 불러오기 표지. 사진에 담기면 독자가 멈춘 화면으로 읽는다. */
function pendingSigns() {
  const shown = (el) => { const box = el.getBoundingClientRect(); return box.width > 0 && box.height > 0 && el.checkVisibility(); };
  // 연결 표시등은 늘 깜빡이고, 확인 창을 띄운 단추는 답을 기다리는 동안 바쁨으로 남는다.
  const signs = [...document.querySelectorAll('.animate-spin, .animate-pulse:not(.w-2), [aria-busy="true"]:not(button)')].filter(shown).map((el) => el.className || el.tagName);
  const text = document.body.innerText.match(/[^\n]*(불러오는 중|확인하는 중|확인 중|수신 대기 중)[^\n]*/);
  if (text) signs.push(text[0]);
  if ([...document.querySelectorAll('button[role="combobox"]')].some((el) => shown(el) && !el.textContent.trim())) signs.push('빈 선택 칸');
  if ([...document.images].some((img) => shown(img) && !img.complete)) signs.push('받지 못한 그림');
  return signs;
}

/** 불러오기가 끝나고 그림이 멎을 때까지 기다린다. 끝나지 않는 화면은 찍되 이름을 남긴다. */
async function waitForSettledScreen(page, id) {
  let signs = [];
  for (let attempt = 0; attempt < 40; attempt += 1) {
    signs = await page.evaluate(pendingSigns);
    if (signs.length === 0) break;
    await pause(250);
  }
  if (signs.length > 0) console.warn(`[manual-capture] 불러오는 중에 찍음: ${id} — ${signs.slice(0, 3).join(' | ')}`);
  let previous = null;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const current = sha256(await page.screenshot({ animations: 'disabled' }));
    if (current === previous) return;
    previous = current;
    await pause(300);
  }
}

export async function assertRouteState(page, { pathname, tab = null, heading = null, dialog = false }) {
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
export async function captureShot(page, shotsDir, manifestShots, {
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
  await waitForSettledScreen(page, id);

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

  if (fullPage) {
    await page.evaluate(() => window.scrollTo(0, 0));
  }

  await waitForStableRender(page);

  // 2패스: 스크롤이 끝난 뒤 모든 배지와 크롭 영역 좌표를 한 번에 측정한다.
  const badgeCoords = [];
  for (const badge of badges) {
    const box = await badge.locator.boundingBox();
    if (!box || box.width === 0 || box.height === 0) {
      throw fail(`배지 대상 좌표를 구할 수 없습니다(${id} ${badge.num}).`);
    }
    if (!fullPage && (box.y < 0 || box.y + box.height > vp.height)) {
      throw fail(`배지 대상이 뷰포트 밖에 있습니다(${id} ${badge.num}, y=${Math.round(box.y)}) — fullPage: true 를 사용해 주세요.`);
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
        // 동그라미 숫자를 그대로 쓰면 빨간 원 안에 원이 또 생겨 숫자를 읽을 수 없다.
        badge.textContent = item.num.normalize('NFKC');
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
      const vpNow = page.viewportSize() ?? VIEWPORT;
      const pad = 16;
      const x = Math.max(0, Math.floor(clipRect.x - pad));
      const y = Math.max(0, Math.floor(clipRect.y - pad));
      const width = Math.min(vpNow.width - x, Math.ceil(clipRect.width + pad * 2));
      const height = Math.min(vpNow.height - y, Math.ceil(clipRect.height + pad * 2));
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

export async function loginViaUi(page, webUrl, creds) {
  await page.goto(`${webUrl}/login`, { waitUntil: 'load' });
  const idInput = page.locator('input[name="userId"], #id, #userId, input[autocomplete="username"]').first();
  await idInput.waitFor({ state: 'visible', timeout: 30_000 });
  await idInput.fill(creds.id);
  await page.locator('input[type="password"]').first().fill(creds.password);
  await page.locator('button[type="submit"]').first().click();
  await page.waitForURL((url) => url.pathname !== '/login', { timeout: 30_000 });
}

export async function dismissNoticePopups(page) {
  for (let i = 0; i < 5; i += 1) {
    const dialog = page.locator('[data-testid="notice-popup-dialog"]');
    if ((await dialog.count()) === 0 || !(await dialog.first().isVisible())) return;
    const closeBtn = dialog.first().getByRole('button', { name: /^(닫기|다음 공지)$/ }).first();
    if ((await closeBtn.count()) === 0) return;
    await closeBtn.click();
    await pause(200);
  }
}

/**
 * 사용자 정의 권한 그룹을 확보하고 기존 grant 를 보존한 채 지정 OPERATION 권한을 추가 부여한다.
 * 단독 실행과 --module all 연속 실행 모두 멱등하게 동작한다.
 */
export async function ensureOperationGrants(api, adminToken, {
  groupCode,
  groupName,
  description,
  operationCodes,
  assignUserIds = [],
}) {
  let snap = await api.call('GET', `/admin/authorization/groups/${encodeURIComponent(groupCode)}`, { token: adminToken })
    .then((r) => r?.data)
    .catch(() => null);
  if (!snap) {
    await api.call('POST', '/admin/authorization/groups', {
      token: adminToken,
      body: { code: groupCode, name: groupName, description },
    }).catch(() => null);
    snap = (await api.call('GET', `/admin/authorization/groups/${encodeURIComponent(groupCode)}`, { token: adminToken }))?.data;
  }
  if (!snap?.version) throw fail(`권한 그룹(${groupCode}) 스냅샷을 받지 못했습니다.`);
  const existing = Array.isArray(snap.grants) ? snap.grants : [];
  const mergedMap = new Map(existing.map((g) => [`${g.type}:${g.code}`, { type: g.type, code: g.code }]));
  let changed = false;
  for (const code of operationCodes) {
    const key = `OPERATION:${code}`;
    if (!mergedMap.has(key)) {
      mergedMap.set(key, { type: 'OPERATION', code });
      changed = true;
    }
  }
  if (changed) {
    await api.call('PUT', `/admin/authorization/groups/${encodeURIComponent(groupCode)}/grants`, {
      token: adminToken,
      body: { grants: [...mergedMap.values()], reason: '사용자 설명서 화면 준비', version: snap.version, complete: true },
    });
  }
  const toAdd = [];
  for (const userId of assignUserIds) {
    const u = (await api.call('GET', `/admin/system/users/${encodeURIComponent(userId)}`, { token: adminToken }))?.data;
    if (!u?.esntlId) continue;
    const mem = (await api.call('GET', `/admin/authorization/users/${encodeURIComponent(u.esntlId)}/groups`, { token: adminToken }))?.data;
    const currentGroups = Array.isArray(mem?.groups) ? mem.groups : [];
    if (!currentGroups.includes(groupCode)) {
      toAdd.push(u.esntlId);
    }
  }
  if (toAdd.length > 0) {
    await api.call('PATCH', `/admin/authorization/groups/${encodeURIComponent(groupCode)}/members`, {
      token: adminToken,
      body: { add: toAdd, remove: [], reason: '사용자 설명서 화면 준비', complete: true },
    });
  }
}

/** 로그인한 화면 하나를 열어 촬영한다. 화면마다 이동·제목 확인·촬영이 같으므로 `shoot` 하나로 줄인다. */
export async function withCapturePage({ chromium, webUrl, shotsDir, manifestShots, credentials, audience }, work) {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext(CONTEXT_OPTIONS);
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    await loginViaUi(page, webUrl, credentials);
    await dismissNoticePopups(page);
    const open = async (pathname, heading) => {
      await page.goto(`${webUrl}${pathname}`, { waitUntil: 'load' });
      await page.getByRole('heading', { level: 1, name: heading, exact: true }).waitFor({ state: 'visible' });
    };
    const shoot = (id, caption, route, options = {}) => captureShot(page, shotsDir, manifestShots, {
      id, file: `${id}.png`, caption, audience, route, fullPage: true, ...options,
    });
    await work({ page, open, shoot });
    return browser.version();
  } finally {
    await browser.close();
  }
}

/** 고르기 창에서 이름을 검색해 결과가 보이게 한다. */
export async function searchInPicker(page, title, name) {
  const dialog = page.getByRole('dialog', { name: title, exact: true });
  await dialog.waitFor({ state: 'visible' });
  await dialog.getByRole('textbox').first().fill(name);
  await dialog.getByRole('button', { name: '검색', exact: true }).click();
  await dialog.getByText(name, { exact: true }).first().waitFor({ state: 'visible' });
  return dialog;
}

/** 시드 계정에 사진용 이름을 붙인다. */
export async function nameDemoUser(apiUrl, credentials) {
  const api = await createApiClient(apiUrl);
  const token = await api.login(credentials.admin.id, credentials.admin.password);
  const route = `/admin/system/users/${encodeURIComponent(credentials.user.id)}`;
  const { ognzId, version } = (await api.call('GET', route, { token })).data;
  await api.call('PUT', route, { token, body: { userNm: DEMO_USER_NAME, ognzId, version } });
}

/** 로그인 ID 로 고유 ID 를 찾는다. */
export async function esntlIdOf(api, adminToken, userId) {
  const esntlId = (await api.call('GET', `/admin/system/users/${encodeURIComponent(userId)}`, { token: adminToken }))?.data?.esntlId;
  if (!esntlId) throw fail(`사용자(${userId}) 고유 ID 를 받지 못했습니다.`);
  return esntlId;
}

/**
 * 플러그인 전용 합성 일반 사용자를 생성(이미 존재하면 스킵 후 비밀번호는 caller 가 재사용하지 않음)하고
 * 토큰과 esntlId 를 돌려준다. 매 실행마다 고유 prefix 나 전용 userId 를 사용해 충돌을 피한다.
 */
export async function createSyntheticUserWithToken(api, adminToken, {
  userId,
  userNm,
  email,
  phone = '01012345678',
  ofcpsNm = '주무관',
  ognzId = undefined,
}) {
  const password = `Aa1!${randomBytes(9).toString('hex')}`;
  await api.call('POST', '/admin/system/users', {
    token: adminToken,
    body: {
      userId,
      userNm,
      pswd: password,
      role: 'USER',
      ...(ognzId ? { ognzId } : {}),
      emlAddr: email,
      mblTelno: phone,
      ofcpsNm,
    },
  });
  const detail = (await api.call('GET', `/admin/system/users/${encodeURIComponent(userId)}`, { token: adminToken }))?.data;
  if (!detail?.esntlId) throw fail(`합성 사용자(${userId}) esntlId 를 받지 못했습니다.`);
  const token = await api.login(userId, password);
  return { userId, userNm, esntlId: detail.esntlId, token, password };
}
