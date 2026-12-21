#!/usr/bin/env node
/**
 * 도메인별 상세 사용자·관리자 매뉴얼 빌드 도구(제품 도구).
 *
 * 원천 Markdown(`docs/01-product/user-manual/<moduleId>/*.md`)과 저장소 원장
 * (`config/project-composer-menus.json`, `config/ui-route-capabilities.json`,
 * `config/governance/permission-catalog.json`), 격리 캡처 manifest 를 결합해
 * - 오프라인 HTML 패키지(`<out>/html/{index.html,user/,admin/}`)
 * - A4 PDF(`<out>/pdf/{user-manual.pdf,admin-manual.pdf}`)
 * 를 생성한다.
 *
 * 생성 프로젝트에서도 그대로 실행되므로 producer 전용 스크립트(`reusable-source-docs.mjs` 등)에 의존하지 않는다.
 *
 * 사용:
 *   node scripts/manual-build.mjs [--module all|core|survey|core,survey] [--format html|pdf|both]
 *     [--preview] [--allow-missing-shots] [--shots <dir>] [--out <dir>]
 */
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, extname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Marked } from 'marked';
import { BANNED_CLAIMS } from './export-deliverables.mjs';
import { canEnterMenuRoute, menuRouteKey, projectCompositionMenus } from './project-composer-db.mjs';

const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const MANUAL_SOURCE_REL = 'docs/01-product/user-manual';
export const DEFAULT_SHOTS_REL = 'build/manual/captures';
export const DEFAULT_OUT_REL = 'build/manual/dist';

const FORBIDDEN_INPUT_PREFIXES = Object.freeze([
  '.agent/memory/',
  'docs/archived/',
  '.env',
  'config/governance/upstream-review/',
]);

const SHOT_DIRECTIVE_RE = /^<!--\s*shot:\s*([a-z0-9][a-z0-9-]*)\s*-->$/;
const SAFE_SHOT_ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const SAFE_MODULE_ID_RE = /^[a-z][a-z0-9-]*$/;
const SAFE_IMAGE_FILE_RE = /^[a-z0-9][a-z0-9._-]*\.(?:png|webp|jpg|jpeg)$/i;
const VALID_AUDIENCES = new Set(['user', 'admin']);

function sha256(content) {
  return createHash('sha256').update(content).digest('hex');
}

function readUtf8IfPresent(filePath) {
  try {
    return readFileSync(filePath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

function readJsonIfPresent(filePath) {
  const raw = readUtf8IfPresent(filePath);
  if (raw === null) return null;
  return JSON.parse(raw);
}

function readDirIfPresent(dirPath) {
  try {
    return readdirSync(dirPath, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
}

export function assertSafeRelativeInput(relPath) {
  const normalized = String(relPath).replaceAll('\\', '/').replace(/^\.\//u, '');
  const folded = normalized.toLowerCase();
  if (normalized.includes('..') || isAbsolute(normalized)) {
    throw new Error(`허용되지 않은 입력 경로: ${normalized}`);
  }
  const hit = FORBIDDEN_INPUT_PREFIXES.find((prefix) => {
    const p = prefix.toLowerCase();
    return folded === p || folded.startsWith(p);
  });
  if (hit) throw new Error(`금지된 매뉴얼 입력 경로: ${normalized}`);
}

export function assertContainedPath(baseDir, candidatePath, label = '경로') {
  const base = resolve(baseDir);
  const candidate = resolve(candidatePath);
  const rel = relative(base, candidate);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`${label}가 허용 범위를 벗어났습니다: ${candidatePath}`);
  }
  return candidate;
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function assertSafeOutDir(outDir, root) {
  const resolvedOut = resolve(outDir);
  const resolvedRoot = resolve(root);
  const relFromOutToRoot = relative(resolvedOut, resolvedRoot);
  // outDir 가 root 자신이거나 root 의 상위 디렉터리이면 삭제하지 않는다.
  if (relFromOutToRoot === '' || (!relFromOutToRoot.startsWith(`..${sep}`) && relFromOutToRoot !== '..' && !isAbsolute(relFromOutToRoot))) {
    throw new Error(`--out 출력 경로가 저장소 루트 또는 상위 디렉터리입니다: ${outDir}`);
  }
  const hasGit = readDirIfPresent(resolvedOut).some((entry) => entry.name === '.git');
  if (hasGit) {
    throw new Error(`--out 출력 경로에 .git 이 있어 안전을 위해 거부했습니다: ${outDir}`);
  }
  return resolvedOut;
}

/** marked 토큰을 순회해 정규식 태그 제거·이중 언이스케이프 없이 검색용 평문을 추출한다. */
function tokenToPlainText(token) {
  if (!token) return '';
  if (token.type === 'html' || token.type === 'code' || token.type === 'space' || token.type === 'hr') return '';
  if (token.type === 'table') {
    const header = (token.header ?? []).map((cell) => (cell.tokens ?? []).map(tokenToPlainText).join('')).join(' ');
    const rows = (token.rows ?? []).map((row) =>
      row.map((cell) => (cell.tokens ?? []).map(tokenToPlainText).join('')).join(' '),
    ).join(' ');
    return `${header} ${rows}`;
  }
  if (Array.isArray(token.items)) {
    return token.items.map(tokenToPlainText).join(' ');
  }
  if (Array.isArray(token.tokens) && token.tokens.length > 0) {
    return token.tokens.map(tokenToPlainText).join(' ');
  }
  return typeof token.text === 'string' ? token.text : '';
}

export function extractPlainTextFromMarkdown(markdown, marked) {
  const cleaned = String(markdown ?? '').replace(/@@MANUAL_SHOT:[a-z0-9][a-z0-9-]*@@/g, ' ');
  const tokens = marked.lexer(cleaned);
  return tokens.map(tokenToPlainText).join(' ').replace(/\s+/g, ' ').trim();
}

function isSafeHref(rawHref) {
  const raw = String(rawHref ?? '');
  if (/[\u0000-\u001f\u007f]/.test(raw)) return false;
  let decoded;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return false;
  }
  if (/[\u0000-\u001f\u007f]/.test(decoded)) return false;
  const href = decoded.trim();
  if (!href) return false;
  if (href.startsWith('#')) return true;
  if (/^(?:https:|mailto:|tel:)/i.test(href)) return true;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href)) return false;
  if (href.startsWith('//')) return false;
  return true;
}

/** 코드 펜스(백틱/틸드)와 인라인 코드를 마스킹해 서술 텍스트만 남긴다. */
export function maskMarkdownCode(source) {
  let fence = null;
  const lines = source.replaceAll('\r\n', '\n').replaceAll('\r', '\n').split('\n');
  const out = lines.map((line) => {
    const marker = /^(?: {0,3}>[ \t]?)* {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence.char && marker[1].length >= fence.length && marker[2].trim() === '') {
        fence = null;
      }
      return '';
    }
    if (marker) {
      fence = { char: marker[1][0], length: marker[1].length };
      return '';
    }
    return line.replace(/(`+)([^`]*?)\1/g, '');
  });
  return out.join('\n');
}

/** 금지 과장 표현(`BANNED_CLAIMS`)을 서술 텍스트에서만 검사한다(CSS·코드 제외). */
export function assertNoProseBannedClaims(markdownBody, where) {
  const prose = maskMarkdownCode(markdownBody);
  const found = BANNED_CLAIMS.filter((claim) => prose.includes(claim));
  if (found.length) {
    throw new Error(`금지된 과장 표현이 서술 문구에 있습니다(${where}): ${found.join(', ')}`);
  }
}

/** 최소 YAML frontmatter 파서(문자열 스칼라와 `- item` 목록만 지원). */
export function parseManualFrontmatter(source, fileLabel = 'manual.md') {
  const normalized = source.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized);
  if (!match) {
    throw new Error(`${fileLabel}: YAML frontmatter(--- ... ---)가 필요합니다.`);
  }
  const meta = {};
  let listKey = null;
  for (const rawLine of match[1].split('\n')) {
    if (!rawLine.trim() || rawLine.trimStart().startsWith('#')) continue;
    const item = /^\s+-\s+(.+)$/.exec(rawLine);
    if (item && listKey) {
      meta[listKey].push(item[1].trim().replace(/^['"]|['"]$/g, ''));
      continue;
    }
    const field = /^([a-zA-Z_][a-zA-Z0-9_]*):\s*(.*)$/.exec(rawLine);
    if (!field) {
      throw new Error(`${fileLabel}: 해석할 수 없는 frontmatter 행: ${rawLine}`);
    }
    const [, key, rawValue] = field;
    const cleaned = rawValue.replace(/\s+#.*$/, '').trim().replace(/^['"]|['"]$/g, '');
    if (cleaned === '') {
      meta[key] = [];
      listKey = key;
    } else {
      meta[key] = cleaned;
      listKey = null;
    }
  }
  const body = normalized.slice(match[0].length);
  return { meta, body };
}

/**
 * 코드 펜스 밖의 `<!-- shot: <shotId> -->` 지시자만 고유 토큰으로 바꾼다.
 * 코드 펜스 안에 예시로 적힌 주석은 그대로 보존한다.
 */
export function extractShotPlaceholders(body) {
  let fence = null;
  const shotIds = [];
  const lines = body.replaceAll('\r\n', '\n').replaceAll('\r', '\n').split('\n');
  const rewritten = lines.map((line) => {
    const marker = /^(?: {0,3}>[ \t]?)* {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence.char && marker[1].length >= fence.length && marker[2].trim() === '') {
        fence = null;
      }
      return line;
    }
    if (marker) {
      fence = { char: marker[1][0], length: marker[1].length };
      return line;
    }
    const trimmedLine = line.trim();
    const shotMatch = SHOT_DIRECTIVE_RE.exec(trimmedLine);
    if (shotMatch) {
      const shotId = shotMatch[1];
      shotIds.push(shotId);
      return `\n@@MANUAL_SHOT:${shotId}@@\n`;
    }
    if (/^<!--\s*shot:/i.test(trimmedLine)) {
      throw new Error(`유효하지 않은 캡처 지시자 형식입니다: ${trimmedLine}`);
    }
    return line;
  });
  return { text: rewritten.join('\n'), shotIds };
}

export function parseManualDocument({ source, moduleId, filePath, relPath }) {
  if (!SAFE_MODULE_ID_RE.test(moduleId)) {
    throw new Error(`유효하지 않은 moduleId 디렉터리: ${moduleId}`);
  }
  const { meta, body } = parseManualFrontmatter(source, relPath);
  const audience = String(meta.audience ?? '').trim();
  if (!VALID_AUDIENCES.has(audience)) {
    throw new Error(`${relPath}: audience 는 'user' 또는 'admin' 이어야 합니다(현재: ${audience}).`);
  }
  const workflow = String(meta.workflow ?? '').trim();
  if (!SAFE_SHOT_ID_RE.test(workflow)) {
    throw new Error(`${relPath}: workflow 식별자가 유효하지 않습니다(${workflow}).`);
  }
  const title = String(meta.title ?? '').trim();
  if (!title) throw new Error(`${relPath}: title 이 필요합니다.`);
  const order = Number.parseInt(String(meta.order ?? '100'), 10);
  const routes = Array.isArray(meta.routes) ? meta.routes.filter(Boolean) : [];
  if (routes.length === 0) {
    throw new Error(`${relPath}: routes 배열에 최소 1개 라우트가 필요합니다.`);
  }
  const tabs = Array.isArray(meta.tabs)
    ? meta.tabs.map((v) => String(v).trim()).filter(Boolean)
    : [];
  assertNoProseBannedClaims(body, relPath);
  const { text: bodyWithTokens, shotIds } = extractShotPlaceholders(body);
  return {
    moduleId,
    audience,
    workflow,
    title,
    order: Number.isFinite(order) ? order : 100,
    routes,
    tabs,
    filePath,
    relPath,
    slug: `${moduleId}-${workflow}`,
    bodyWithTokens,
    rawBody: body,
    shotIds,
  };
}

function manualHref(href, doc, documents, print) {
  const match = /^((?!\/)[^:?#\\]+\.md)(#.*)?$/i.exec(href);
  if (!match) return href;
  const target = documents.get(posix.join(posix.dirname(doc.relPath), match[1]));
  // 일부 모듈만 배포하거나 독자별 PDF에서 다른 권을 가리킬 때는 링크 문구만 남긴다.
  if (!target) return null;
  if (print) return doc.audience === target.audience ? `#chapter-${target.slug}` : null;
  const prefix = doc.audience === target.audience ? '' : `../${target.audience}/`;
  return `${prefix}${target.slug}.html${match[2] ?? ''}`;
}

function createSafeMarked(resolveLink = href => href) {
  const marked = new Marked({ gfm: true, breaks: false });
  marked.use({
    renderer: {
      html({ text }) {
        return escapeHtml(text);
      },
      link({ href, title, tokens }) {
        const label = this.parser.parseInline(tokens);
        if (!isSafeHref(href)) return label;
        const resolved = resolveLink(href);
        if (!resolved) return label;
        const safeHref = escapeHtml(resolved);
        const safeTitle = title ? ` title="${escapeHtml(title)}"` : '';
        return `<a href="${safeHref}"${safeTitle}>${label}</a>`;
      },
      image({ text }) {
        throw new Error(`원천 매뉴얼에는 직접 이미지 링크(![]())를 쓸 수 없습니다. <!-- shot: id --> 를 사용해 주세요: ${text}`);
      },
    },
  });
  return marked;
}

/** 7열 입력 제약표를 A4 인쇄 시 가로 넘침 없이 읽히도록 4열 + 4열 두 표로 분할한다. */
export function splitSevenColumnTablesForPrint(html) {
  return String(html).replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (fullTable, inner) => {
    const theadMatch = /<thead\b[^>]*>([\s\S]*?)<\/thead>/i.exec(inner);
    const tbodyMatch = /<tbody\b[^>]*>([\s\S]*?)<\/tbody>/i.exec(inner);
    if (!theadMatch || !tbodyMatch) return fullTable;
    const headerCells = [...theadMatch[1].matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi)].map((m) => m[1]);
    if (headerCells.length !== 7) return fullTable;
    const rows = [...tbodyMatch[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((rowMatch) =>
      [...rowMatch[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => c[1]),
    );
    if (rows.length === 0 || rows.some((r) => r.length !== 7)) return fullTable;

    const buildHalf = (caption, indices) => {
      const ths = indices.map((i) => `<th>${headerCells[i]}</th>`).join('');
      const trs = rows.map((r) => `<tr>${indices.map((i) => `<td>${r[i]}</td>`).join('')}</tr>`).join('');
      return `<div class="print-split-table"><p class="print-split-caption">${escapeHtml(caption)}</p><table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`;
    };
    return buildHalf('기본 입력 제약 (1/2)', [0, 1, 2, 3])
      + buildHalf('수정 조건 및 오류 대응 (2/2)', [0, 4, 5, 6]);
  });
}

function renderShotBlock({ shotId, shotMap, imagePrefix, allowMissingShots }) {
  const shot = shotMap.get(shotId);
  if (!shot) {
    if (!allowMissingShots) {
      throw new Error(`캡처 manifest에 등록되지 않은 shotId 입니다: ${shotId}`);
    }
    return `<figure class="manual-shot manual-shot-missing" data-shot-id="${escapeHtml(shotId)}">`
      + `<div class="shot-placeholder">미촬영 화면 (${escapeHtml(shotId)}) — <code>npm run manual:capture</code> 실행 후 반영됩니다.</div>`
      + `</figure>`;
  }
  const src = `${imagePrefix}${encodeURIComponent(shot.file)}`;
  const alt = escapeHtml(shot.caption || shotId);
  return `<figure class="manual-shot" data-shot-id="${escapeHtml(shotId)}">`
    + `<img src="${escapeHtml(src)}" alt="${alt}" loading="eager" />`
    + `</figure>`;
}

function renderDocumentBody(doc, { marked, shotMap, imagePrefix, allowMissingShots }) {
  let html = marked.parse(doc.bodyWithTokens);
  // 굵은 캡션 문단을 그림 바로 뒤에 붙여 figure 와 함께 묶이도록 한다.
  html = html.replace(/<p>@@MANUAL_SHOT:([a-z0-9][a-z0-9-]*)@@<\/p>/g, (_m, shotId) =>
    renderShotBlock({ shotId, shotMap, imagePrefix, allowMissingShots }),
  );
  html = html.replace(/@@MANUAL_SHOT:([a-z0-9][a-z0-9-]*)@@/g, (_m, shotId) =>
    renderShotBlock({ shotId, shotMap, imagePrefix, allowMissingShots }),
  );
  // 인쇄 시 캡처와 바로 뒤의 캡션 문단이 갈라지지 않도록 묶는다.
  html = html.replace(
    /(<figure class="manual-shot[^"]*"[^>]*>[\s\S]*?<\/figure>)\s*(<p><strong>그림 [^<]+<\/strong><\/p>)/g,
    '<div class="figure-block">$1$2</div>',
  );
  return html;
}

/** 오류 해결 절 표에서 오류 색인 항목을 추출한다. */
function extractErrorEntries(doc) {
  const entries = [];
  const lines = doc.rawBody.split('\n');
  let inErrorSection = false;
  for (const line of lines) {
    if (/^###?\s+.*오류/.test(line)) {
      inErrorSection = true;
      continue;
    }
    if (/^###?\s+/.test(line) && inErrorSection) {
      inErrorSection = false;
      continue;
    }
    if (!inErrorSection) continue;
    const trimmed = line.trim();
    if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) continue;
    const cells = trimmed.slice(1, -1).split('|').map((c) => c.trim());
    if (cells.length < 4 || cells[0] === '증상' || /^[-:\s]+$/.test(cells[0])) continue;
    entries.push({
      symptom: cells[0].replaceAll('`', ''),
      cause: cells[1].replaceAll('`', ''),
      action: (cells[4] ?? cells[3] ?? '').replaceAll('`', ''),
      docSlug: doc.slug,
      docTitle: doc.title,
    });
  }
  return entries;
}

/** 원장(`projectCompositionMenus`, `permission-catalog`, `ui-route-capabilities`) 로드. */
export function loadManualLedgers(root) {
  const menusPath = 'config/project-composer-menus.json';
  const routesPath = 'config/ui-route-capabilities.json';
  const permsPath = 'config/governance/permission-catalog.json';
  const lockPath = 'reusable-base-lock.json';
  for (const rel of [menusPath, routesPath, permsPath]) assertSafeRelativeInput(rel);

  const menusData = readJsonIfPresent(join(root, menusPath));
  const routesData = readJsonIfPresent(join(root, routesPath));
  const permsData = readJsonIfPresent(join(root, permsPath));
  if (!menusData || !routesData || !permsData) {
    throw new Error('매뉴얼 원장 파일(project-composer-menus.json, ui-route-capabilities.json, permission-catalog.json)이 없습니다.');
  }
  const lockData = readJsonIfPresent(join(root, lockPath));
  const excludedMenuTabs = Array.isArray(lockData?.composition?.excludedMenuTabs)
    ? lockData.composition.excludedMenuTabs
    : [];

  const routeMap = new Map(routesData.routes.map((row) => [row.route, row]));
  const menuRoutes = [...new Set(routesData.routes.map((row) => menuRouteKey(row.route).path))];
  const { menus: projectedMenus } = projectCompositionMenus({
    menus: menusData.menus,
    menuRoutes,
    excludedMenuTabs,
  });

  const navByMenu = new Map();
  const retainedSn = new Set(projectedMenus.map((m) => m.menu_sn));
  for (const row of menusData.navigation ?? []) {
    if (!retainedSn.has(row.menu_sn)) continue;
    const list = navByMenu.get(row.menu_sn) ?? [];
    list.push(row.authrt_cd);
    navByMenu.set(row.menu_sn, list);
  }

  const permNameByCode = new Map((permsData.permissions ?? []).map((p) => [p.code, p.name]));
  const pagePermissions = permsData.pagePermissions ?? {};
  const pagePermissionModes = permsData.pagePermissionModes ?? {};

  const menuBySn = new Map(projectedMenus.map((m) => [m.menu_sn, m]));
  const menuPathLabel = (menu) => {
    const parts = [];
    let cur = menu;
    const seen = new Set();
    while (cur && !seen.has(cur.menu_sn)) {
      seen.add(cur.menu_sn);
      parts.unshift(cur.menu_nm);
      cur = cur.up_menu_sn ? menuBySn.get(cur.up_menu_sn) : null;
    }
    return parts.join(' → ');
  };

  const menusByRoutePath = new Map();
  for (const menu of projectedMenus) {
    if (!menu.modern_route) continue;
    const key = menuRouteKey(menu.modern_route);
    const entry = {
      menuSn: menu.menu_sn,
      name: menu.menu_nm,
      route: menu.modern_route,
      path: key.path,
      tab: key.tab,
      breadcrumb: menuPathLabel(menu),
      groups: [...new Set(navByMenu.get(menu.menu_sn) ?? [])].sort(),
    };
    const list = menusByRoutePath.get(key.path) ?? [];
    list.push(entry);
    menusByRoutePath.set(key.path, list);
  }

  const defaultGrantedByGroup = new Map();
  for (const perm of permsData.permissions ?? []) {
    for (const group of perm.defaultGroups ?? []) {
      const set = defaultGrantedByGroup.get(group) ?? new Set();
      set.add(perm.code);
      defaultGrantedByGroup.set(group, set);
    }
  }

  return {
    projectedMenus,
    menuBySn,
    routeMap,
    permNameByCode,
    pagePermissions,
    pagePermissionModes,
    menusByRoutePath,
    defaultGrantedByGroup,
    isRouteEnterableByGroup(route, group) {
      const granted = defaultGrantedByGroup.get(group) ?? new Set();
      return canEnterMenuRoute(route, granted, { pagePermissions, pagePermissionModes });
    },
  };
}

function matchesMenuTab(doc, menu, allDocsForRoute = []) {
  if (!menu.tab) return true;
  if (doc.tabs.length > 0) return doc.tabs.includes(menu.tab);
  return !allDocsForRoute.some((other) => other.tabs.includes(menu.tab));
}

function loadModuleLabels(root) {
  const labels = new Map([['core', '공통 기반']]);
  const modDir = join(root, 'config/modules');
  for (const entry of readDirIfPresent(modDir)) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    if (entry.name === '_schema.json' || entry.name === 'presets.json' || entry.name === 'core.json') continue;
    try {
      const data = readJsonIfPresent(join(modDir, entry.name));
      if (data?.id && typeof data?.label === 'string' && data.label.trim()) {
        labels.set(data.id, data.label.trim());
      }
    } catch {
      // ignore unreadable optional module descriptor
    }
  }
  return labels;
}

function compareModuleId(a, b) {
  if (a === b) return 0;
  if (a === 'core') return -1;
  if (b === 'core') return 1;
  return a.localeCompare(b);
}

function buildLedgerMetaHtml(doc, ledgers, captureInfo, allDocs = [], manifestByModule = null) {
  const menuItems = [];
  const seenMenuSn = new Set();
  const routeItems = [];
  for (const route of doc.routes) {
    const info = ledgers.routeMap.get(route);
    const perms = ledgers.pagePermissions[route] ?? [];
    const mode = ledgers.pagePermissionModes[route] ?? 'ANY';
    const permText = perms.length
      ? `${perms.map((c) => `${ledgers.permNameByCode.get(c) ?? c}(${c})`).join(', ')} [${mode}]`
      : '로그인 사용자(별도 페이지 권한 없음)';
    routeItems.push(`<li><code>${escapeHtml(route)}</code> — ${escapeHtml(info?.visibleLabel ?? '')} · 진입 권한: ${escapeHtml(permText)}</li>`);

    const docsForRoute = allDocs.filter((d) => d.routes.includes(route));
    for (const m of ledgers.menusByRoutePath.get(route) ?? []) {
      if (seenMenuSn.has(m.menuSn)) continue;
      if (!matchesMenuTab(doc, m, docsForRoute)) continue;
      seenMenuSn.add(m.menuSn);
      const grp = m.groups.length ? m.groups.join(', ') : '기본 배정 없음';
      menuItems.push(`<li>${escapeHtml(m.breadcrumb)} (<code>${escapeHtml(m.route)}</code>, 기본 표시: ${escapeHtml(grp)})</li>`);
    }
  }
  const effectiveCapture = manifestByModule?.get(doc.moduleId) ?? captureInfo;
  const captureLine = effectiveCapture
    ? `캡처 기준: ${escapeHtml(String(effectiveCapture.commit ?? '').slice(0, 12) || '로컬')} · ${escapeHtml(effectiveCapture.capturedAt ?? '')}`
    : '캡처 기준: 미리보기';
  return `<section class="ledger-card" aria-label="원장 자동 요약">`
    + `<div class="ledger-row"><strong>대상</strong><span>${doc.audience === 'admin' ? '관리자·운영자' : '일반 사용자'}</span></div>`
    + `<div class="ledger-row"><strong>메뉴 경로</strong><ul>${menuItems.length ? menuItems.join('') : '<li>연결된 활성 메뉴 없음(직접 주소 진입)</li>'}</ul></div>`
    + `<div class="ledger-row"><strong>화면 ID 및 진입 권한</strong><ul>${routeItems.join('')}</ul></div>`
    + `<div class="ledger-foot">${captureLine}</div>`
    + `</section>`;
}

export function buildMenuTreeHtml(docs, ledgers, audience, { anchorMode = false } = {}) {
  const docByRoute = new Map();
  for (const doc of docs) {
    for (const route of doc.routes) {
      const list = docByRoute.get(route) ?? [];
      list.push(doc);
      docByRoute.set(route, list);
    }
  }
  const targetGroup = audience === 'user' ? 'ROLE_USER' : 'ROLE_ADMIN';
  const relevantMenus = ledgers.projectedMenus.filter((m) => {
    if (!m.modern_route) return false;
    const key = menuRouteKey(m.modern_route);
    if (!docByRoute.has(key.path)) return false;
    const groups = ledgers.menusByRoutePath.get(key.path)?.find((x) => x.menuSn === m.menu_sn)?.groups ?? [];
    return groups.includes(targetGroup) || audience === 'admin';
  });

  if (relevantMenus.length === 0) {
    return '<p class="muted">표시할 메뉴 항목이 없습니다.</p>';
  }
  const rows = relevantMenus.map((m) => {
    const key = menuRouteKey(m.modern_route);
    const linkedDocs = docByRoute.get(key.path) ?? [];
    const primary = (key.tab ? linkedDocs.find((d) => d.tabs.includes(key.tab)) : null)
      ?? linkedDocs.find((d) => d.tabs.length === 0)
      ?? linkedDocs[0];
    const href = anchorMode ? `#chapter-${primary.slug}` : `${primary.slug}.html`;
    const breadcrumb = ledgers.menusByRoutePath.get(key.path)?.find((x) => x.menuSn === m.menu_sn)?.breadcrumb ?? m.menu_nm;
    return `<li><a href="${escapeHtml(href)}">${escapeHtml(breadcrumb)}</a> <span class="muted">(${escapeHtml(m.modern_route)})</span></li>`;
  });
  return `<ul class="index-list">${rows.join('\n')}</ul>`;
}

const SHARED_CSS = `
:root {
  --bg: #f8fafc;
  --surface: #ffffff;
  --border: #e2e8f0;
  --text: #0f172a;
  --muted: #475569;
  --primary: #1d4ed8;
  --primary-soft: #eff6ff;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  font-family: 'Nuri Sans', 'Malgun Gothic', system-ui, sans-serif;
  background: var(--bg);
  color: var(--text);
  line-height: 1.65;
  font-size: 15px;
}
a { color: var(--primary); text-decoration: none; }
a:hover { text-decoration: underline; }
code {
  background: #f1f5f9;
  border: 1px solid #e2e8f0;
  border-radius: 4px;
  padding: 0.08em 0.35em;
  font-size: 0.9em;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
}
.layout { display: grid; grid-template-columns: 280px 1fr; min-height: 100vh; }
.sidebar {
  background: var(--surface);
  border-right: 1px solid var(--border);
  padding: 20px 16px;
  position: sticky;
  top: 0;
  height: 100vh;
  overflow-y: auto;
}
.brand { font-size: 16px; font-weight: 700; margin: 0 0 4px; }
.brand-sub { font-size: 12px; color: var(--muted); margin: 0 0 16px; }
.search-box { width: 100%; padding: 8px 10px; border: 1px solid var(--border); border-radius: 6px; font-size: 13px; margin-bottom: 10px; }
.search-results { list-style: none; padding: 0; margin: 0 0 14px; display: flex; flex-direction: column; gap: 6px; }
.search-results li { border: 1px solid var(--border); border-radius: 6px; padding: 6px 8px; background: var(--bg); font-size: 12px; }
.search-results li a { font-weight: 600; display: block; }
.nav-section { font-size: 11px; font-weight: 700; color: var(--muted); text-transform: uppercase; letter-spacing: 0.05em; margin: 16px 0 6px; }
.nav-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 4px; }
.nav-list a { display: block; padding: 6px 8px; border-radius: 6px; color: var(--text); font-size: 13px; }
.nav-list a.active, .nav-list a:hover { background: var(--primary-soft); color: var(--primary); font-weight: 600; }
.content { padding: 32px 40px; max-width: 1040px; width: 100%; }
.article { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 32px 36px; }
.article h1 { margin-top: 0; font-size: 26px; border-bottom: 2px solid var(--border); padding-bottom: 10px; }
.article h2 { margin-top: 32px; font-size: 19px; border-bottom: 1px solid var(--border); padding-bottom: 6px; }
.article h3 { margin-top: 22px; font-size: 16px; }
.ledger-card {
  background: var(--primary-soft);
  border: 1px solid #bfdbfe;
  border-radius: 8px;
  padding: 14px 16px;
  margin: 16px 0 24px;
  font-size: 13px;
}
.ledger-row { display: grid; grid-template-columns: 120px 1fr; gap: 8px; margin-bottom: 6px; }
.ledger-row ul { margin: 0; padding-left: 18px; }
.ledger-foot { margin-top: 8px; font-size: 12px; color: var(--muted); border-top: 1px solid #dbeafe; padding-top: 6px; }
table { width: 100%; border-collapse: collapse; margin: 12px 0 18px; font-size: 13px; }
th, td { border: 1px solid var(--border); padding: 8px 10px; text-align: left; vertical-align: top; word-break: keep-all; overflow-wrap: anywhere; }
th { background: #f1f5f9; font-weight: 700; }
.manual-shot { margin: 14px 0 6px; border: 1px solid var(--border); border-radius: 8px; overflow: hidden; background: #ffffff; }
.manual-shot img { display: block; width: 100%; height: auto; }
.shot-placeholder { padding: 28px 16px; text-align: center; color: var(--muted); background: #f8fafc; border: 2px dashed #cbd5e1; font-size: 13px; }
.index-list { padding-left: 18px; }
.muted { color: var(--muted); font-size: 13px; }
.card-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 16px; margin-top: 20px; }
.hub-card { display: block; background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 20px; color: var(--text); }
.hub-card:hover { border-color: var(--primary); text-decoration: none; }
.hub-card h2 { margin: 0 0 8px; font-size: 18px; color: var(--primary); border: none; }
.launcher { max-width: 820px; margin: 60px auto; padding: 0 20px; }
@media (max-width: 900px) {
  .layout { grid-template-columns: 1fr; }
  .sidebar { position: static; height: auto; border-right: none; border-bottom: 1px solid var(--border); }
  .content { padding: 20px 16px; }
  .article { padding: 20px; }
}
`;

const PRINT_CSS = `
@page { size: A4 portrait; margin: 16mm 14mm 18mm 14mm; }
body { background: #ffffff; font-size: 9.5pt; line-height: 1.5; word-break: keep-all; overflow-wrap: break-word; }
.cover { page-break-after: always; padding: 60mm 10mm 20mm; border-bottom: 4px solid #1d4ed8; }
.cover h1 { font-size: 28pt; margin: 0 0 10mm; color: #0f172a; }
.cover .meta { font-size: 10pt; color: #334155; border-top: 1px solid #cbd5e1; padding-top: 6mm; margin-top: 20mm; }
.toc { page-break-after: always; }
.chapter { page-break-before: always; }
.chapter:first-of-type { page-break-before: auto; }
.article { border: none; padding: 0; }
.article h1 { font-size: 18pt; }
.article h2 { font-size: 13pt; break-after: avoid; }
.article h3 { font-size: 11pt; break-after: avoid; }
table { font-size: 8.2pt; }
thead { display: table-header-group; }
tr { break-inside: avoid; }
th, td { padding: 4px 6px; }
.print-split-table { margin: 8px 0 14px; }
.print-split-caption { font-size: 8.5pt; font-weight: 700; color: #334155; margin: 0 0 3px; break-after: avoid; }
.figure-block { break-inside: avoid; page-break-inside: avoid; margin: 10px 0; }
.manual-shot { break-inside: avoid; margin: 8px 0 4px; }
.ledger-card { break-inside: avoid; font-size: 8.5pt; }
a { color: #0f172a; text-decoration: none; }
`;

const SEARCH_JS = `
(function () {
  var input = document.getElementById('manual-search-input');
  var list = document.getElementById('manual-search-results');
  if (!input || !list || !Array.isArray(window.__MANUAL_SEARCH_DATA__)) return;
  function norm(v) { return String(v || '').toLowerCase().replace(/\\s+/g, ''); }
  function render(items) {
    while (list.firstChild) list.removeChild(list.firstChild);
    items.slice(0, 12).forEach(function (item) {
      var li = document.createElement('li');
      var a = document.createElement('a');
      a.setAttribute('href', item.href);
      a.textContent = item.title;
      var p = document.createElement('div');
      p.textContent = item.snippet;
      li.appendChild(a);
      li.appendChild(p);
      list.appendChild(li);
    });
  }
  input.addEventListener('input', function () {
    var q = norm(input.value);
    if (!q) { render([]); return; }
    var matched = window.__MANUAL_SEARCH_DATA__.filter(function (entry) {
      return norm(entry.searchText).indexOf(q) >= 0;
    });
    render(matched);
  });
})();
`;

function buildFontsCss(root, targetAssetsDir) {
  const sourceCss = readUtf8IfPresent(join(root, 'frontend/src/app/fonts/nuri-sans.css'));
  if (!sourceCss) return { css: '', files: [] };
  const fontSrcDir = join(root, 'frontend/src/app/fonts/nuri-sans');
  const fontDstDir = join(targetAssetsDir, 'fonts/nuri-sans');
  mkdirSync(fontDstDir, { recursive: true });
  const files = [];
  for (const entry of readDirIfPresent(fontSrcDir)) {
    if (entry.isFile() && entry.name.endsWith('.woff2')) {
      const dst = join(fontDstDir, entry.name);
      copyFileSync(join(fontSrcDir, entry.name), dst);
      files.push({ route: `/fonts/nuri-sans/${entry.name}`, filePath: dst });
    }
  }
  const css = sourceCss
    .replaceAll('font-display: optional;', 'font-display: block;')
    .replaceAll('./nuri-sans/', './fonts/nuri-sans/');
  return { css, files };
}

function copyFontLicense(root, targetDir) {
  const licensePath = join(root, 'frontend/public/fonts/OFL.txt');
  const text = readUtf8IfPresent(licensePath);
  if (!text) return false;
  mkdirSync(join(targetDir, 'licenses'), { recursive: true });
  writeFileSync(join(targetDir, 'licenses/OFL.txt'), text, 'utf8');
  return true;
}

function htmlShell({ title, audienceLabel, docs, currentSlug, bodyHtml, moduleLabels = new Map() }) {
  const groups = new Map();
  for (const doc of docs) {
    const list = groups.get(doc.moduleId) ?? [];
    list.push(doc);
    groups.set(doc.moduleId, list);
  }
  const orderedModules = [...groups.keys()].sort(compareModuleId);
  const navSections = orderedModules.map((modId) => {
    const label = moduleLabels.get(modId) ?? (modId === 'core' ? '공통 기반' : modId);
    const links = groups.get(modId).map((d) =>
      `<li><a href="${escapeHtml(d.slug)}.html"${d.slug === currentSlug ? ' class="active"' : ''}>${escapeHtml(d.title)}</a></li>`,
    ).join('\n');
    return `<div class="nav-section">${escapeHtml(label)}</div>\n      <ul class="nav-list">${links}</ul>`;
  }).join('\n      ');
  return `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} — ${escapeHtml(audienceLabel)}</title>
  <link rel="stylesheet" href="assets/styles.css" />
</head>
<body>
  <div class="layout">
    <aside class="sidebar" aria-label="매뉴얼 탐색">
      <p class="brand">${escapeHtml(audienceLabel)}</p>
      <p class="brand-sub"><a href="../index.html">전체 매뉴얼</a> · <a href="index.html">목차·찾아보기</a></p>
      <label for="manual-search-input" class="muted">검색(제목·메뉴·오류 문구)</label>
      <input id="manual-search-input" class="search-box" type="search" placeholder="예: 로그인, 권한, 409, 설문" autocomplete="off" />
      <ul id="manual-search-results" class="search-results" aria-live="polite"></ul>
      ${navSections}
    </aside>
    <main class="content">
      <article class="article">${bodyHtml}</article>
    </main>
  </div>
  <script src="assets/search-data.js"></script>
  <script src="assets/search.js"></script>
</body>
</html>`;
}

function loadShotsManifest(shotsDir, allowMissingShots) {
  const sources = [];
  const flatManifest = readJsonIfPresent(join(shotsDir, 'manifest.json'));
  if (flatManifest) {
    sources.push({ dir: shotsDir, manifest: flatManifest });
  }
  const subdirs = readDirIfPresent(shotsDir)
    .filter((entry) => entry.isDirectory() && SAFE_MODULE_ID_RE.test(entry.name))
    .sort((a, b) => compareModuleId(a.name, b.name));
  for (const subdir of subdirs) {
    const subDirAbs = join(shotsDir, subdir.name);
    const subManifest = readJsonIfPresent(join(subDirAbs, 'manifest.json'));
    if (subManifest) {
      sources.push({ dir: subDirAbs, manifest: subManifest, dirModuleId: subdir.name });
    }
  }
  if (sources.length === 0) {
    if (allowMissingShots) return { info: null, shotMap: new Map(), manifestByModule: new Map() };
    throw new Error(`캡처 manifest가 없습니다: ${join(shotsDir, 'manifest.json')} (또는 <moduleId>/manifest.json)`);
  }

  const shotMap = new Map();
  const seenFiles = new Map();
  const manifestByModule = new Map();
  for (const { dir, manifest, dirModuleId } of sources) {
    const modKey = typeof manifest?.moduleId === 'string' && SAFE_MODULE_ID_RE.test(manifest.moduleId)
      ? manifest.moduleId
      : (dirModuleId ?? null);
    if (modKey) {
      manifestByModule.set(modKey, manifest);
    }
    for (const shot of manifest.shots ?? []) {
      if (!SAFE_SHOT_ID_RE.test(shot?.id ?? '') || !SAFE_IMAGE_FILE_RE.test(shot?.file ?? '')) {
        throw new Error(`유효하지 않은 캡처 항목: ${JSON.stringify(shot)}`);
      }
      if (shotMap.has(shot.id)) {
        throw new Error(`중복된 shotId 가 여러 캡처 manifest에 존재합니다: ${shot.id}`);
      }
      const foldedFile = shot.file.toLowerCase();
      const prevOwner = seenFiles.get(foldedFile);
      if (prevOwner && prevOwner !== shot.id) {
        throw new Error(`캡처 파일명 충돌(${shot.file}): ${prevOwner} 와 ${shot.id}`);
      }
      seenFiles.set(foldedFile, shot.id);
      shotMap.set(shot.id, { ...shot, sourceDir: dir });
    }
  }
  return {
    info: sources[0].manifest,
    shotMap,
    manifestByModule,
  };
}

function normalizeModuleFilter(moduleFilter) {
  if (!moduleFilter) return null;
  if (Array.isArray(moduleFilter)) {
    const list = moduleFilter.map((v) => String(v).trim()).filter(Boolean);
    return list.length > 0 ? list : null;
  }
  const raw = String(moduleFilter).trim();
  if (!raw || raw === 'all') return null;
  return raw.split(',').map((v) => v.trim()).filter(Boolean);
}

function collectManualDocuments(root, moduleFilter) {
  const manualBase = join(root, MANUAL_SOURCE_REL);
  const dirs = readDirIfPresent(manualBase).filter((d) => d.isDirectory() && SAFE_MODULE_ID_RE.test(d.name));
  const requested = normalizeModuleFilter(moduleFilter);
  let targetDirs;
  if (requested) {
    const dirMap = new Map(dirs.map((d) => [d.name, d]));
    targetDirs = [];
    for (const id of requested) {
      if (!SAFE_MODULE_ID_RE.test(id)) {
        throw new Error(`유효하지 않은 moduleId 입니다: ${id}`);
      }
      const found = dirMap.get(id);
      if (!found) {
        throw new Error(`지정한 모듈 매뉴얼 디렉터리가 없습니다: ${MANUAL_SOURCE_REL}/${id}`);
      }
      if (!targetDirs.includes(found)) targetDirs.push(found);
    }
  } else {
    targetDirs = dirs;
  }
  const docs = [];
  const seenSlugs = new Set();
  for (const dir of targetDirs.sort((a, b) => compareModuleId(a.name, b.name))) {
    const dirAbs = join(manualBase, dir.name);
    for (const entry of readDirIfPresent(dirAbs).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      const relPath = `${MANUAL_SOURCE_REL}/${dir.name}/${entry.name}`;
      assertSafeRelativeInput(relPath);
      const filePath = join(dirAbs, entry.name);
      const source = readFileSync(filePath, 'utf8');
      const parsed = parseManualDocument({ source, moduleId: dir.name, filePath, relPath });
      if (seenSlugs.has(parsed.slug)) {
        throw new Error(`중복된 매뉴얼 slug 입니다(${parsed.slug}): ${relPath}`);
      }
      seenSlugs.add(parsed.slug);
      docs.push(parsed);
    }
  }
  docs.sort((a, b) => compareModuleId(a.moduleId, b.moduleId) || a.order - b.order || a.slug.localeCompare(b.slug));
  return docs;
}

function buildAudienceHtmlBundle({ root, audience, docs, ledgers, documents, shotsDir, shotInfo, shotMap, manifestByModule, moduleLabels, outDir, allowMissingShots }) {
  const audienceLabel = audience === 'admin' ? '관리자·운영자 매뉴얼' : '사용자 매뉴얼';
  const targetDir = assertContainedPath(outDir, join(outDir, 'html', audience), '출력 경로');
  const assetsDir = join(targetDir, 'assets');
  const imagesDir = join(assetsDir, 'images');
  mkdirSync(imagesDir, { recursive: true });

  const { css: fontCss } = buildFontsCss(root, assetsDir);
  writeFileSync(join(assetsDir, 'styles.css'), `${fontCss}\n${SHARED_CSS}`, 'utf8');
  writeFileSync(join(assetsDir, 'search.js'), SEARCH_JS, 'utf8');
  copyFontLicense(root, targetDir);

  const usedShots = new Set();
  const searchEntries = [];
  const errorIndex = [];
  const routeIndexRows = [];

  for (const doc of docs) {
    for (const shotId of doc.shotIds) {
      if (shotMap.has(shotId)) usedShots.add(shotId);
    }
    const marked = createSafeMarked(href => manualHref(href, doc, documents, false));
    const bodyCore = renderDocumentBody(doc, {
      marked,
      shotMap,
      imagePrefix: 'assets/images/',
      allowMissingShots,
    });
    const fullHtml = `<h1>${escapeHtml(doc.title)}</h1>`
      + buildLedgerMetaHtml(doc, ledgers, shotInfo, docs, manifestByModule)
      + bodyCore;
    writeFileSync(
      join(targetDir, `${doc.slug}.html`),
      htmlShell({ title: doc.title, audienceLabel, docs, currentSlug: doc.slug, bodyHtml: fullHtml, moduleLabels }),
      'utf8',
    );

    const plainText = extractPlainTextFromMarkdown(doc.bodyWithTokens, marked);
    const menuText = doc.routes.flatMap((r) => {
      const docsForRoute = docs.filter((d) => d.routes.includes(r));
      return (ledgers.menusByRoutePath.get(r) ?? [])
        .filter((m) => matchesMenuTab(doc, m, docsForRoute))
        .map((m) => `${m.name} ${m.breadcrumb}`);
    }).join(' ');
    searchEntries.push({
      title: doc.title,
      href: `${doc.slug}.html`,
      snippet: plainText.slice(0, 120),
      searchText: `${doc.title} ${doc.routes.join(' ')} ${menuText} ${plainText}`,
    });

    for (const err of extractErrorEntries(doc)) errorIndex.push(err);
    for (const route of doc.routes) {
      const label = ledgers.routeMap.get(route)?.visibleLabel ?? doc.title;
      routeIndexRows.push(`<li><a href="${escapeHtml(doc.slug)}.html">${escapeHtml(label)}</a> <code>${escapeHtml(route)}</code> — ${escapeHtml(doc.title)}</li>`);
    }
  }

  // 화이트리스트: 이 권의 문서가 실제 참조하는 승인 캡처 파일만 복사한다.
  const copiedImages = [];
  for (const shotId of [...usedShots].sort()) {
    const shot = shotMap.get(shotId);
    const shotBaseDir = shot.sourceDir ?? shotsDir;
    const src = assertContainedPath(shotBaseDir, join(shotBaseDir, shot.file), '캡처 이미지');
    const data = readFileSync(src);
    writeFileSync(join(imagesDir, shot.file), data);
    copiedImages.push({ id: shotId, file: shot.file, sha256: sha256(data) });
  }

  const searchJsPayload = `window.__MANUAL_SEARCH_DATA__ = ${JSON.stringify(searchEntries).replaceAll('<', '\\u003c')};\n`;
  writeFileSync(join(assetsDir, 'search-data.js'), searchJsPayload, 'utf8');

  const taskRows = docs.map((d) => `<li><a href="${escapeHtml(d.slug)}.html">${escapeHtml(d.title)}</a></li>`).join('\n');
  const errRows = errorIndex.length
    ? errorIndex.map((e) => `<li><a href="${escapeHtml(e.docSlug)}.html">${escapeHtml(e.symptom)}</a> — ${escapeHtml(e.cause)} (${escapeHtml(e.docTitle)})</li>`).join('\n')
    : '<li class="muted">등록된 오류 색인이 없습니다.</li>';

  const indexBody = `<h1>${escapeHtml(audienceLabel)}</h1>`
    + `<p>오프라인 환경에서도 추가 서버 없이 열람·검색할 수 있습니다. 각 항목을 선택하면 해당 업무 절차와 제약조건으로 이동합니다.</p>`
    + `<h2>1. 메뉴 트리 목차</h2>${buildMenuTreeHtml(docs, ledgers, audience)}`
    + `<h2>2. 업무별 찾아보기</h2><ul class="index-list">${taskRows}</ul>`
    + `<h2>3. 화면별 찾아보기</h2><ul class="index-list">${routeIndexRows.join('\n')}</ul>`
    + `<h2>4. 오류별 찾아보기</h2><ul class="index-list">${errRows}</ul>`;

  writeFileSync(
    join(targetDir, 'index.html'),
    htmlShell({ title: '목차 및 찾아보기', audienceLabel, docs, currentSlug: '', bodyHtml: indexBody, moduleLabels }),
    'utf8',
  );

  const manifest = {
    schemaVersion: 1,
    audience,
    documentCount: docs.length,
    documents: docs.map((d) => ({ slug: d.slug, moduleId: d.moduleId, title: d.title, routes: d.routes, shotCount: d.shotIds.length })),
    images: copiedImages,
    captureCommit: shotInfo?.commit ?? null,
  };
  writeFileSync(join(targetDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return manifest;
}

const PRINT_MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
});

/** 미리 등록한 허용 목록(Map) 안의 정적 파일만 서빙한다(경로 주입 방지). */
async function startTempStaticServer(allowlist) {
  const server = createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return;
    }
    let reqPath;
    try {
      const rawUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      reqPath = decodeURIComponent(rawUrl.pathname);
    } catch {
      res.writeHead(400).end();
      return;
    }
    const key = reqPath === '/' ? '/index.html' : reqPath;
    const entry = allowlist.get(key);
    if (!entry) {
      res.writeHead(404).end();
      return;
    }
    let data;
    try {
      data = readFileSync(entry.filePath);
    } catch (error) {
      if (error?.code === 'ENOENT') {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(500).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': entry.contentType, 'Cache-Control': 'no-store' });
    if (req.method === 'HEAD') res.end();
    else res.end(data);
  });
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => resolveListen());
  });
  const addr = server.address();
  return {
    port: addr.port,
    close: () => new Promise((resolveClose) => server.close(() => resolveClose())),
  };
}

async function buildAudiencePdf({ root, audience, docs, ledgers, documents, shotsDir, shotInfo, shotMap, manifestByModule, outDir, allowMissingShots, chromium }) {
  const audienceLabel = audience === 'admin' ? '관리자·운영자 매뉴얼' : '사용자 매뉴얼';
  const pdfDir = assertContainedPath(outDir, join(outDir, 'pdf'), 'PDF 출력 경로');
  const tmpDir = join(pdfDir, `.print-${audience}`);
  mkdirSync(tmpDir, { recursive: true });
  const { css: fontCss, files: fontFiles } = buildFontsCss(root, tmpDir);
  const absTmpImages = join(tmpDir, 'images');
  mkdirSync(absTmpImages, { recursive: true });

  const allowlist = new Map();
  for (const ff of fontFiles) {
    allowlist.set(ff.route, { filePath: ff.filePath, contentType: 'font/woff2' });
  }

  const usedShots = new Set();
  for (const doc of docs) {
    for (const shotId of doc.shotIds) {
      if (shotMap.has(shotId)) usedShots.add(shotId);
    }
  }
  for (const shotId of usedShots) {
    const shot = shotMap.get(shotId);
    const shotBaseDir = shot.sourceDir ?? shotsDir;
    const src = assertContainedPath(shotBaseDir, join(shotBaseDir, shot.file), '캡처 이미지');
    const dst = join(absTmpImages, shot.file);
    copyFileSync(src, dst);
    const contentType = PRINT_MIME_TYPES[extname(shot.file).toLowerCase()] ?? 'application/octet-stream';
    allowlist.set(`/images/${shot.file}`, { filePath: dst, contentType });
  }

  const tocItems = docs.map((d, idx) =>
    `<li><a href="#chapter-${escapeHtml(d.slug)}">${idx + 1}. ${escapeHtml(d.title)}</a> <span class="muted">(${escapeHtml(d.routes.join(', '))})</span></li>`,
  ).join('\n');
  const chapters = docs.map((doc, idx) => {
    const bodyCore = splitSevenColumnTablesForPrint(renderDocumentBody(doc, {
      marked: createSafeMarked(href => manualHref(href, doc, documents, true)),
      shotMap,
      imagePrefix: 'images/',
      allowMissingShots,
    }));
    return `<section id="chapter-${escapeHtml(doc.slug)}" class="chapter article"><h1>${idx + 1}. ${escapeHtml(doc.title)}</h1>`
      + buildLedgerMetaHtml(doc, ledgers, shotInfo, docs, manifestByModule)
      + bodyCore
      + `</section>`;
  }).join('\n');

  const todayKst = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());
  const printHtml = `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(audienceLabel)}</title>
  <style>${fontCss}\n${SHARED_CSS}\n${PRINT_CSS}</style>
</head>
<body>
  <section class="cover">
    <p class="muted">Nuri SDLC · 도메인 상세 매뉴얼</p>
    <h1>${escapeHtml(audienceLabel)}</h1>
    <p>메뉴·화면 구성, 단계별 사용 절차, 입력 및 업무 제약조건, 오류 복구 안내를 수록합니다.</p>
    <div class="meta">
      <p>발행일: ${escapeHtml(todayKst)} (KST)</p>
      <p>수록 업무: ${docs.length}개</p>
      <p>기준 커밋: ${escapeHtml(shotInfo?.commit ? shotInfo.commit.slice(0, 12) : '로컬 작업본')}</p>
      <p>지원 환경: 데스크톱 웹 브라우저 (ko-KR, Asia/Seoul)</p>
    </div>
  </section>
  <section class="toc">
    <h1>목차</h1>
    <h2>업무 흐름 목록</h2>
    <ul class="index-list">${tocItems}</ul>
    <h2>메뉴 트리 요약</h2>
    ${buildMenuTreeHtml(docs, ledgers, audience, { anchorMode: true })}
  </section>
  ${chapters}
</body>
</html>`;

  const htmlFile = join(tmpDir, 'index.html');
  writeFileSync(htmlFile, printHtml, 'utf8');
  allowlist.set('/index.html', { filePath: htmlFile, contentType: 'text/html; charset=utf-8' });
  const pdfFile = join(pdfDir, `${audience}-manual.pdf`);
  const staticServer = await startTempStaticServer(allowlist);
  let browser;
  try {
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(`http://127.0.0.1:${staticServer.port}/index.html`, { waitUntil: 'load' });
    const hasNuriSans = await page.evaluate(async () => {
      await document.fonts.ready;
      return document.fonts.check('16px "Nuri Sans"');
    });
    if (fontCss && !hasNuriSans) {
      throw new Error(`Nuri Sans 웹폰트가 PDF 렌더링에 로드되지 않았습니다(${audience}).`);
    }
    await page.pdf({
      path: pdfFile,
      format: 'A4',
      printBackground: true,
      outline: true,
      tagged: true,
      displayHeaderFooter: true,
      headerTemplate: `<div style="font-size:8px;color:#64748b;width:100%;padding:0 14mm;display:flex;justify-content:space-between;"><span>${escapeHtml(audienceLabel)}</span><span>Nuri SDLC</span></div>`,
      footerTemplate: '<div style="font-size:8px;color:#64748b;width:100%;padding:0 14mm;display:flex;justify-content:center;"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
      margin: { top: '16mm', right: '14mm', bottom: '18mm', left: '14mm' },
    });
  } finally {
    if (browser) {
      try { await browser.close(); } catch { /* ensure server/tmp cleanup */ }
    }
    try { await staticServer.close(); } catch { /* ensure tmp cleanup */ }
    try { rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best-effort tmp cleanup */ }
  }
  return pdfFile;
}

export async function buildManualSite({
  root = DEFAULT_ROOT,
  moduleFilter = null,
  format = 'both',
  shotsDir = join(root, DEFAULT_SHOTS_REL),
  outDir = join(root, DEFAULT_OUT_REL),
  allowMissingShots = false,
  chromiumLoader = null,
} = {}) {
  const safeOutDir = assertSafeOutDir(outDir, root);
  const docs = collectManualDocuments(root, moduleFilter);
  if (docs.length === 0) {
    if (moduleFilter) {
      throw new Error(`지정한 모듈에 빌드할 매뉴얼 원천 문서가 없습니다: ${moduleFilter}`);
    }
    const result = { html: {}, pdf: {}, documentCount: 0 };
    mkdirSync(safeOutDir, { recursive: true });
    if (format === 'html' || format === 'both') {
      const htmlRoot = assertContainedPath(safeOutDir, join(safeOutDir, 'html'), 'HTML 출력 경로');
      rmSync(htmlRoot, { recursive: true, force: true });
      mkdirSync(htmlRoot, { recursive: true });
      const launcher = `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Nuri SDLC 상세 매뉴얼</title>
  <style>${SHARED_CSS}</style>
</head>
<body>
  <main class="launcher">
    <h1>Nuri SDLC 사용자·관리자 상세 매뉴얼</h1>
    <p class="muted">수록 업무 0개 — 현재 선택된 모듈에 작성된 매뉴얼 원천 문서가 없습니다.</p>
  </main>
</body>
</html>`;
      writeFileSync(join(htmlRoot, 'index.html'), launcher, 'utf8');
      writeFileSync(
        join(htmlRoot, 'manifest.json'),
        `${JSON.stringify({ schemaVersion: 1, documentCount: 0, documents: [], images: [] }, null, 2)}\n`,
        'utf8',
      );
    }
    if (format === 'pdf' || format === 'both') {
      const pdfRoot = assertContainedPath(safeOutDir, join(safeOutDir, 'pdf'), 'PDF 출력 경로');
      for (const audience of ['user', 'admin']) {
        rmSync(join(pdfRoot, `${audience}-manual.pdf`), { force: true });
      }
    }
    return result;
  }
  const ledgers = loadManualLedgers(root);
  for (const doc of docs) {
    for (const route of doc.routes) {
      if (!ledgers.routeMap.has(route)) {
        throw new Error(`${doc.relPath}: 원장에 등록되지 않은 route 입니다: ${route}`);
      }
    }
  }
  const { info: shotInfo, shotMap, manifestByModule } = loadShotsManifest(shotsDir, allowMissingShots);
  const moduleLabels = loadModuleLabels(root);
  for (const doc of docs) {
    for (const shotId of doc.shotIds) {
      const shot = shotMap.get(shotId);
      if (!shot) {
        if (!allowMissingShots) {
          throw new Error(`${doc.relPath}: 캡처 manifest에 없는 shotId 입니다: ${shotId}`);
        }
        continue;
      }
      if (shot.audience && shot.audience !== doc.audience) {
        throw new Error(`${doc.relPath}: ${doc.audience} 문서가 ${shot.audience} 캡처(${shotId})를 참조할 수 없습니다.`);
      }
    }
  }

  const documents = new Map(docs.map(doc => [doc.relPath, doc]));
  mkdirSync(safeOutDir, { recursive: true });
  const byAudience = {
    user: docs.filter((d) => d.audience === 'user'),
    admin: docs.filter((d) => d.audience === 'admin'),
  };

  const result = { html: {}, pdf: {} };
  if (format === 'html' || format === 'both') {
    const htmlRoot = assertContainedPath(safeOutDir, join(safeOutDir, 'html'), 'HTML 출력 경로');
    rmSync(htmlRoot, { recursive: true, force: true });
    mkdirSync(htmlRoot, { recursive: true });
    const cards = [];
    for (const audience of ['user', 'admin']) {
      if (byAudience[audience].length === 0) continue;
      result.html[audience] = buildAudienceHtmlBundle({
        root,
        audience,
        docs: byAudience[audience],
        ledgers,
        documents,
        shotsDir,
        shotInfo,
        shotMap,
        manifestByModule,
        moduleLabels,
        outDir: safeOutDir,
        allowMissingShots,
      });
      const label = audience === 'admin' ? '관리자·운영자 매뉴얼' : '사용자 매뉴얼';
      const desc = audience === 'admin'
        ? '업무 설정, 데이터·권한 관리, 통계 및 응답 관리 절차를 안내합니다.'
        : '일반 사용자가 메뉴를 찾아 업무를 수행하고 결과를 확인하는 절차를 안내합니다.';
      cards.push(`<a class="hub-card" href="${audience}/index.html"><h2>${label}</h2><p>${desc}</p><p class="muted">수록 업무 ${byAudience[audience].length}개</p></a>`);
    }
    const launcher = `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Nuri SDLC 상세 매뉴얼</title>
  <style>${SHARED_CSS}</style>
</head>
<body>
  <main class="launcher">
    <h1>Nuri SDLC 사용자·관리자 상세 매뉴얼</h1>
    <p class="muted">열람할 매뉴얼을 선택해 주세요. 사용자용과 관리자용은 파일·이미지·검색 색인이 물리적으로 분리돼 있습니다.</p>
    <div class="card-grid">${cards.join('\n')}</div>
  </main>
</body>
</html>`;
    writeFileSync(join(htmlRoot, 'index.html'), launcher, 'utf8');
  }

  if (format === 'pdf' || format === 'both') {
    const pdfRoot = assertContainedPath(safeOutDir, join(safeOutDir, 'pdf'), 'PDF 출력 경로');
    for (const audience of ['user', 'admin']) {
      if (byAudience[audience].length === 0) {
        rmSync(join(pdfRoot, `${audience}-manual.pdf`), { force: true });
      }
    }
    const loadChromium = chromiumLoader ?? (async () => {
      const req = createRequire(join(root, 'frontend/package.json'));
      return req('@playwright/test').chromium;
    });
    const chromium = await loadChromium();
    for (const audience of ['user', 'admin']) {
      if (byAudience[audience].length === 0) continue;
      result.pdf[audience] = await buildAudiencePdf({
        root,
        audience,
        docs: byAudience[audience],
        ledgers,
        documents,
        shotsDir,
        shotInfo,
        shotMap,
        manifestByModule,
        outDir: safeOutDir,
        allowMissingShots,
        chromium,
      });
    }
  }
  return result;
}

function parseCliArgs(argv) {
  const options = {
    root: DEFAULT_ROOT,
    moduleFilter: null,
    format: 'both',
    shotsDir: null,
    outDir: null,
    allowMissingShots: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--module') options.moduleFilter = argv[++i] ?? '';
    else if (arg.startsWith('--module=')) options.moduleFilter = arg.slice('--module='.length);
    else if (arg === '--format') options.format = argv[++i] ?? '';
    else if (arg.startsWith('--format=')) options.format = arg.slice('--format='.length);
    else if (arg === '--shots') options.shotsDir = argv[++i] ?? '';
    else if (arg.startsWith('--shots=')) options.shotsDir = arg.slice('--shots='.length);
    else if (arg === '--out') options.outDir = argv[++i] ?? '';
    else if (arg.startsWith('--out=')) options.outDir = arg.slice('--out='.length);
    else if (arg === '--root') options.root = argv[++i] ?? '';
    else if (arg === '--allow-missing-shots') options.allowMissingShots = true;
    else if (arg === '--preview') options.allowMissingShots = true;
    else throw new Error(`알 수 없는 인자: ${arg}`);
  }
  if (!['html', 'pdf', 'both'].includes(options.format)) {
    throw new Error(`--format 은 html, pdf, both 중 하나여야 합니다: ${options.format}`);
  }
  let parsedModuleFilter = null;
  if (options.moduleFilter !== null) {
    const trimmed = String(options.moduleFilter).trim();
    if (!trimmed) throw new Error('--module 값이 비어 있습니다.');
    if (trimmed !== 'all') {
      const rawIds = trimmed.split(',').map((s) => s.trim());
      if (rawIds.some((id) => !id)) {
        throw new Error(`--module 인자에 빈 모듈 ID가 있습니다: ${options.moduleFilter}`);
      }
      const seen = new Set();
      parsedModuleFilter = [];
      for (const id of rawIds) {
        if (!SAFE_MODULE_ID_RE.test(id)) throw new Error(`유효하지 않은 모듈 ID 입니다: ${id}`);
        if (seen.has(id)) throw new Error(`중복된 모듈 ID 입니다: ${id}`);
        seen.add(id);
        parsedModuleFilter.push(id);
      }
    }
  }
  const root = resolve(options.root);
  const outDir = options.outDir ? resolve(options.outDir) : join(root, DEFAULT_OUT_REL);
  assertContainedPath(join(root, 'build'), outDir, '--out 출력 경로');
  return {
    root,
    moduleFilter: parsedModuleFilter,
    format: options.format,
    shotsDir: options.shotsDir ? resolve(options.shotsDir) : join(root, DEFAULT_SHOTS_REL),
    outDir,
    allowMissingShots: options.allowMissingShots,
  };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const args = parseCliArgs(process.argv.slice(2));
  const started = Date.now();
  buildManualSite(args)
    .then((result) => {
      const elapsed = Date.now() - started;
      console.log(`[manual-build] 완료 (${elapsed}ms)`);
      for (const [aud, info] of Object.entries(result.html)) {
        console.log(`  HTML ${aud}: 문서 ${info.documentCount}건, 이미지 ${info.images.length}장`);
      }
      for (const [aud, pdfPath] of Object.entries(result.pdf)) {
        console.log(`  PDF ${aud}: ${relative(args.root, pdfPath).replaceAll('\\', '/')}`);
      }
    })
    .catch((error) => {
      console.error(`[manual-build] 실패: ${error.message}`);
      process.exitCode = 1;
    });
}
