#!/usr/bin/env node
/** A local-only transport over the same composition engine used by the CLI. */
import { createServer } from 'node:http';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ComposerError } from './project-composer-errors.mjs';
import { NAME_RULE_MESSAGE, projectNameIsValid } from './project-composer-name.mjs';
import { classifyRecipeFailure } from './project-composer-recipe.mjs';
import { ABSOLUTE_PATH, TOOL_MESSAGES, count, dense, files, identifier, keys, knownTool, line, plain, safeDetails }
  from './project-composer-server-shape.mjs';
import { GENERATION_FAILED_MESSAGE, VERIFY_STEP_LABELS, applyJobProgress, failJob, jobView, requestCancel, startJob, succeedJob }
  from './project-composer-server-job.mjs';

export { VERIFY_STEP_LABELS };

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = resolve(ROOT, 'tools/project-composer/public');
const LIMIT = 32 * 1024;
const MESSAGES = Object.freeze({
  LAUNCH_REQUIRED: '생성기를 실행한 터미널에 나온 주소로 다시 열어 주세요.',
  BAD_REQUEST: '요청 형식을 확인해 주세요.', FORBIDDEN: '이 생성기 화면에서 다시 시도해 주세요.',
  NOT_FOUND: '요청한 항목을 찾을 수 없습니다.', METHOD_NOT_ALLOWED: '지원하지 않는 요청 방식입니다.',
  BODY_TOO_LARGE: '선택 정보가 너무 큽니다. 기능 선택을 다시 확인해 주세요.',
  INVALID_NAME: NAME_RULE_MESSAGE,
  INVALID_RECIPE: '선택한 구성을 지금 원본에서 만들 수 없습니다. 원본이 바뀌었을 수 있으니 기능 목록을 다시 불러온 뒤 확인해 주세요.',
  SOURCE_CHANGED: '화면을 연 뒤 원본 저장소가 바뀌었습니다. 기능 목록을 새 원본으로 다시 불러온 뒤 확인해 주세요.',
  MENU_SNAPSHOT_STALE: '메뉴 미리보기 자료가 원본 DB 변경을 따라가지 못했습니다. 아래 명령으로 메뉴 자료를 갱신한 뒤 다시 확인해 주세요.',
  CATALOG_DRIFT: '기능 선언이 원본 코드와 맞지 않아 구성을 계산할 수 없습니다. 개발자 정보의 위반을 고친 뒤 다시 확인해 주세요.',
  TOOL_UNAVAILABLE: '생성에 필요한 도구를 실행하지 못했습니다. 설치와 PATH 를 확인한 뒤 생성기를 다시 시작해 주세요.',
  BUSY: '다른 프로젝트를 생성하고 있습니다. 완료 후 다시 시도해 주세요.',
  REQUEST_CONFLICT: '이미 사용한 요청입니다. 구성을 확인한 뒤 다시 시도해 주세요.',
  NOT_RUNNING: '이미 끝난 작업이라 취소할 수 없습니다. 작업 결과를 확인해 주세요.',
  // 원인을 나누지 못한 생성 실패. Docker 를 단정하지 않는다(린트·소스 구성 같은 다른 단계 실패에도 이 문장이 나간다).
  GENERATION_FAILED: GENERATION_FAILED_MESSAGE,
  PREFLIGHT_FAILED: '생성 환경을 점검하지 못했습니다. 잠시 후 다시 점검해 주세요.',
  DEEP_FAILED: '소스 정밀 점검 결과를 확인하지 못했습니다. 다시 점검해 주세요.',
  INTERNAL_ERROR: '요청을 처리하지 못했습니다. 입력은 유지됩니다. 잠시 후 다시 시도해 주세요.',
});

/*
 * 요청 오류 허용 목록(설계서 14.2, E4). 코드마다 HTTP 상태와 화면 행동, 화면이 표시할 입력 칸을 정한다. 문장은 MESSAGES 다.
 * 엔진 오류는 이 목록의 코드가 붙은 ComposerError 일 때만 그 코드로 답하고, 그 밖의 오류는 일반 문장으로 답한다.
 */
const REQUEST_ERRORS = Object.freeze({
  INVALID_NAME: { status: 400, action: 'focus-name', field: 'project.name' },
  INVALID_RECIPE: { status: 400, action: 'reload-source' },
  SOURCE_CHANGED: { status: 409, action: 'reload-source' },
  MENU_SNAPSHOT_STALE: { status: 409, action: 'copy-command' },
  CATALOG_DRIFT: { status: 500, action: 'show-violations' },
  TOOL_UNAVAILABLE: { status: 503 },
});


class HttpError extends Error {
  constructor(status, code, details = {}) { super(code); this.status = status; this.code = code; this.details = details; }
}

/**
 * Reject extra input channels before invoking an engine or creating any output.
 * selectable 은 엔진이 원장에서 읽은 벤더다. COMPOSER_PREVIEW_VENDOR 는 도구 실행 전용이라 여기에 들어오지 않는다.
 */
export function validateComposerRequestRecipe(recipe, selectable = ['postgresql']) {
  if (!keys(recipe, ['schemaVersion', 'project', 'sourceRef', 'selection', 'database', 'backendLayout'])
    || recipe.schemaVersion !== 1 || !keys(recipe.project, ['name']) || typeof recipe.project.name !== 'string'
    || typeof recipe.sourceRef !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,159}$/.test(recipe.sourceRef)
    || recipe.sourceRef.includes('..') || !keys(recipe.database, ['vendor']) || !selectable.includes(recipe.database.vendor)
    || !['multi-module', 'single-module'].includes(recipe.backendLayout)
    || !keys(recipe.selection, ['preset', 'domains'])) throw new HttpError(400, 'INVALID_RECIPE');
  // 이름은 화면이 칸을 짚어 알려 줄 수 있는 입력이다. 형식 오류와 구분한다(해석기·화면과 같은 규칙).
  if (!projectNameIsValid(recipe.project.name)) throw new HttpError(400, 'INVALID_NAME');
  const selection = recipe.selection;
  const preset = Object.hasOwn(selection, 'preset');
  const capabilities = Object.hasOwn(selection, 'domains');
  if (preset === capabilities || (preset && !identifier(selection.preset))
    || (capabilities && (!Array.isArray(selection.domains) || selection.domains.length > 100
      || !selection.domains.every(identifier) || new Set(selection.domains).size !== selection.domains.length))) {
    throw new HttpError(400, 'INVALID_RECIPE');
  }
  return recipe;
}

function secureHeaders(response) {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'");
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
}
function json(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}
async function body(request) {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers['content-type'] ?? '')) throw new HttpError(400, 'BAD_REQUEST');
  if (Number(request.headers['content-length'] ?? 0) > LIMIT) throw new HttpError(413, 'BODY_TOO_LARGE');
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > LIMIT) throw new HttpError(413, 'BODY_TOO_LARGE');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new HttpError(400, 'BAD_REQUEST'); }
}
function safeResult(value, recipe) {
  // Raw child-process output and arbitrary error fields are never sent to a browser.
  const result = { recipe, verified: value?.verified === true };
  for (const key of ['projectDirectory', 'databaseDirectory', 'reportPath']) {
    if (typeof value?.[key] === 'string' && value[key].length <= 2048 && !/[\r\n\0]/.test(value[key])) result[key] = value[key];
  }
  return result;
}

const PREFLIGHT_STATUSES = Object.freeze(['pass', 'warn', 'block']);
/**
 * 생성 전 점검 항목은 정해진 모양만 넘긴다. 모양이 어긋난 항목이 하나라도 있으면 결과 전체를 버린다
 * (차단 항목 하나를 빠뜨린 결과는 생성할 수 있다고 말하게 된다). 차단 여부는 서버가 항목에서 다시 센다.
 */
function safePreflight(value) {
  const checks = Array.isArray(value?.checks) ? value.checks : [];
  const valid = check => plain(check) && identifier(check.id) && PREFLIGHT_STATUSES.includes(check.status) && line(check.label, 200)
    && (check.detail === undefined || line(check.detail, 40)) && (check.code === undefined || /^[A-Z][A-Z_]{2,39}$/.test(check.code));
  if (!checks.length || checks.length > 20 || !checks.every(valid)) throw new HttpError(500, 'PREFLIGHT_FAILED');
  const safe = checks.map(({ id, status, label, detail, code }) => ({ id, status, label, ...(detail ? { detail } : {}), ...(code ? { code } : {}) }));
  return { checks: safe, blocked: safe.some(check => check.status === 'block') };
}

/**
 * 소스 정밀 점검 결과도 정해진 모양만 넘긴다. 차단 사유 하나라도 모양이 어긋나면 결과 전체를 버린다
 * (빠진 차단 사유는 생성할 수 있다고 말하게 된다). 파일 목록은 저장소 기준 경로이고 차단 사유마다 앞 200개만 보낸다.
 */
const removal = value => value === null || (plain(value) && count(value.removedFiles) && count(value.cascadeFiles) && value.cascadeFiles <= value.removedFiles);
function safeDeep(value) {
  const blockers = dense(value?.blockers) ? value.blockers : null;
  const validBlocker = blocker => plain(blocker) && /^[A-Z][A-Z_]{2,39}$/.test(blocker.code) && line(blocker.label, 200)
    && (blocker.files === undefined || (files(blocker.files) && blocker.files.length > 0))
    && (blocker.message === undefined || typeof blocker.message === 'string');
  // 투영 결과가 비었으면 그 투영의 차단 사유가 함께 있어야 한다. 없으면 계산하지 않은 결과를 통과로 말하게 된다.
  const explained = (projection, code) => projection !== null || blockers.some(blocker => blocker.code === code);
  if (!plain(value) || !blockers || blockers.length > 20 || !blockers.every(validBlocker) || !removal(value.java) || !removal(value.frontend)
    || !explained(value.java, 'JAVA_PROJECTION') || !explained(value.frontend, 'FRONTEND_PROJECTION')
    || !files(value.removedGates) || !line(value.summary, 200) || !count(value.durationMs)
    || (value.vendorRemoval !== undefined && !(plain(value.vendorRemoval) && count(value.vendorRemoval.gates) && count(value.vendorRemoval.assets)))) throw new HttpError(500, 'DEEP_FAILED');
  return {
    java: value.java && { removedFiles: value.java.removedFiles, cascadeFiles: value.java.cascadeFiles },
    frontend: value.frontend && { removedFiles: value.frontend.removedFiles, cascadeFiles: value.frontend.cascadeFiles },
    removedGates: value.removedGates,
    ...(value.vendorRemoval ? { vendorRemoval: { gates: value.vendorRemoval.gates, assets: value.vendorRemoval.assets } } : {}),
    blockers: blockers.map(({ code, label, files: list, message }) => ({ code, label,
      ...(list ? { files: list.slice(0, 200), fileCount: list.length } : {}),
      ...(message ? { message: message.replace(/[\r\n\0]+/g, ' ').replace(ABSOLUTE_PATH, '<로컬 경로>').slice(0, 500) } : {}) })),
    blocked: blockers.length > 0,
    summary: value.summary,
    durationMs: value.durationMs,
  };
}

/** 엔진 오류를 요청 응답으로 바꾼다. 허용 목록 코드가 붙은 ComposerError(해석기 오류는 분류해서)만 그 코드로, 나머지는 fallback 이다. */
function requestFailure(error, fallback) {
  if (error instanceof HttpError) return error;
  const classified = classifyRecipeFailure(error);
  if (!(classified instanceof ComposerError) || !Object.hasOwn(REQUEST_ERRORS, classified.code)) return fallback;
  return new HttpError(REQUEST_ERRORS[classified.code].status, classified.code, safeDetails(classified));
}
function errorBody({ code, details = {} }) {
  const rule = Object.hasOwn(REQUEST_ERRORS, code) ? REQUEST_ERRORS[code] : undefined;
  const message = code === 'TOOL_UNAVAILABLE' && knownTool(details.tool) ? TOOL_MESSAGES[details.tool] : MESSAGES[code];
  return { code, message, ...(rule?.action ? { action: rule.action } : {}), ...(rule?.field ? { field: rule.field } : {}),
    ...(Object.keys(details).length ? { details } : {}) };
}


function launchSecretMatches(supplied, expected) {
  return typeof supplied === 'string' && Buffer.byteLength(supplied) === Buffer.byteLength(expected)
    && timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
}

export function createComposerServer({ engine, publicDirectory = PUBLIC } = {}) {
  if (!engine || ['catalog', 'plan', 'generate'].some(method => typeof engine[method] !== 'function')) throw new TypeError('catalog, plan and generate engine methods are required');
  const csrfToken = randomBytes(32).toString('hex');
  // 터미널에 출력하는 주소의 조각(#launch=)에만 싣는다. 같은 PC의 다른 계정·프로세스나 브라우저 밖 클라이언트는 이 비밀 없이
  // 요청 토큰을 받을 수 없다(이관 작업공간과 같은 경계). 이 도구는 이 컴퓨터에서 명령을 띄운다.
  const launchSecret = randomBytes(32).toString('base64url');
  const jobs = new Map();
  const requests = new Map();
  // 진행 중인 생성 작업의 취소 신호와 끝을 기다릴 약속(E6b). 작업이 정리를 마치면 지운다.
  const controllers = new Map();
  const runs = new Set();
  let active;
  let latest;
  // 점검은 명령 여러 개를 띄운다. 같은 원본 커밋·벤더를 묻는 겹친 요청은 진행 중인 점검 하나를 함께 기다린다.
  const preflightRuns = new Map();
  const readSelectableVendors = () => {
    try { return engine.selectableVendors?.(); } catch (error) { throw requestFailure(error, new HttpError(500, 'INTERNAL_ERROR')); }
  };
  const server = createServer(async (request, response) => {
    secureHeaders(response);
    try {
      const authority = `127.0.0.1:${server.address().port}`;
      const origin = `http://${authority}`;
      // Opening the published local link is safe; cross-site API/subresource reads remain blocked.
      const initialNavigation = request.method === 'GET' && request.url === '/'
        && request.headers['sec-fetch-mode'] === 'navigate' && request.headers['sec-fetch-dest'] === 'document';
      const hostCount = request.rawHeaders.filter((_, index) => index % 2 === 0 && request.rawHeaders[index].toLowerCase() === 'host').length;
      if (hostCount !== 1 || request.headers.host !== authority
        || !['127.0.0.1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress)
        || ['forwarded', 'x-forwarded-host', 'x-forwarded-proto'].some(key => request.headers[key] !== undefined)
        || (request.headers.origin !== undefined && request.headers.origin !== origin)
        || (request.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(request.headers['sec-fetch-site']) && !initialNavigation)) throw new HttpError(403, 'FORBIDDEN');
      if (!request.url?.startsWith('/') || request.url.startsWith('//')) throw new HttpError(400, 'BAD_REQUEST');
      const url = new URL(request.url, origin);
      if (url.search || url.hash) throw new HttpError(400, 'BAD_REQUEST');
      const path = url.pathname;
      // 생성 전 점검도 이 컴퓨터에서 명령을 띄우므로 계획·생성과 같은 출처·CSRF 경계를 지난다.
      const cancelPath = /^\/api\/jobs\/[0-9a-f-]{36}\/cancel$/.test(path);
      const mutation = cancelPath || ['/api/plan', '/api/plan/diff', '/api/plan/deep', '/api/preflight', '/api/jobs'].includes(path);
      if (request.method !== (mutation ? 'POST' : 'GET')) throw new HttpError(405, 'METHOD_NOT_ALLOWED');
      if (mutation) {
        const supplied = request.headers['x-composer-csrf'];
        if (request.headers.origin !== origin || typeof supplied !== 'string' || !/^[a-f0-9]{64}$/.test(supplied)
          || !timingSafeEqual(Buffer.from(supplied), Buffer.from(csrfToken))) throw new HttpError(403, 'FORBIDDEN');
      }
      if (path === '/api/session') {
        if (!launchSecretMatches(request.headers['x-composer-launch'], launchSecret)) throw new HttpError(403, 'LAUNCH_REQUIRED');
        let catalog;
        try { catalog = await engine.catalog(); } catch (error) { throw requestFailure(error, new HttpError(500, 'INTERNAL_ERROR')); }
        json(response, 200, { csrfToken, catalog, job: latest ? jobView(jobs.get(latest)) : null });
      } else if (mutation) {
        // 계획 차이는 선택 기능이다. 엔진이 제공하지 않으면 없는 경로로 답한다.
        if (path === '/api/plan/diff' && typeof engine.diff !== 'function') throw new HttpError(404, 'NOT_FOUND');
        if (path === '/api/preflight' && typeof engine.preflight !== 'function') throw new HttpError(404, 'NOT_FOUND');
        if (path === '/api/plan/deep' && typeof engine.deep !== 'function') throw new HttpError(404, 'NOT_FOUND');
        const input = await body(request);
        if (cancelPath) {
          // 취소(E6b). 본문은 빈 객체다. 취소를 받으면 202 로 '취소하는 중' 작업을 돌려주고, 작업은 정리를 마친 뒤 취소로 끝난다.
          if (!keys(input, [])) throw new HttpError(400, 'BAD_REQUEST');
          const job = jobs.get(path.split('/')[3]);
          if (!job) throw new HttpError(404, 'NOT_FOUND');
          if (!requestCancel(job)) throw new HttpError(409, 'NOT_RUNNING');
          controllers.get(job.id)?.abort();
          json(response, 202, { job: jobView(job) });
          return;
        }
        if (path === '/api/preflight') {
          // 원본 비교는 점검을 요청한 화면이 카탈로그를 받은 때의 커밋과 한다(탭마다 다를 수 있다).
          if (!keys(input, ['sourceCommit', 'vendor']) || typeof input.sourceCommit !== 'string' || !/^[a-f0-9]{40}$/.test(input.sourceCommit)) {
            throw new HttpError(400, 'BAD_REQUEST');
          }
          const { sourceCommit, vendor } = input;
          // 고를 수 없는 벤더는 점검하지 않는다. 판정은 생성 요청과 같은 원장이다. 이름이 있는 벤더의 거부는 화면을 연 뒤 원장이 바뀐 것이라
          // 계획 요청과 같은 코드로 답해 다시 불러오기를 보인다. 원본 변경이 겹쳐도 다시 불러오면 함께 풀린다.
          if (vendor !== undefined && !(readSelectableVendors() ?? ['postgresql']).includes(vendor)) throw new HttpError(400, typeof vendor === 'string' && vendor ? 'INVALID_RECIPE' : 'BAD_REQUEST');
          const run = JSON.stringify([sourceCommit, vendor ?? null]);
          if (!preflightRuns.has(run)) {
            preflightRuns.set(run, Promise.resolve().then(() => engine.preflight({ sourceCommit, ...(vendor === undefined ? {} : { vendor }) }))
              .finally(() => preflightRuns.delete(run)));
          }
          let result;
          try { result = await preflightRuns.get(run); } catch { throw new HttpError(500, 'PREFLIGHT_FAILED'); }
          json(response, 200, { preflight: safePreflight(result) });
          return;
        }
        const allowed = { '/api/jobs': ['recipe', 'requestId'], '/api/plan/diff': ['recipe', 'domain'] }[path] ?? ['recipe'];
        if (!keys(input, allowed)) throw new HttpError(400, 'BAD_REQUEST');
        const recipe = validateComposerRequestRecipe(input.recipe, readSelectableVendors());
        if (path === '/api/plan/deep') {
          let deep;
          // 코드가 붙은 오류(입력·원본 변경·선언 불일치 등)는 그 코드로, 그 밖의 엔진 오류는 점검 실패로 답한다(내용은 숨긴다).
          try { deep = await engine.deep(recipe); } catch (error) { throw requestFailure(error, new HttpError(500, 'DEEP_FAILED')); }
          json(response, 200, { deep: safeDeep(deep) });
        } else if (path === '/api/plan/diff') {
          if (!identifier(input.domain)) throw new HttpError(400, 'BAD_REQUEST');
          let diff;
          try { diff = await engine.diff(recipe, input.domain); } catch (error) { throw requestFailure(error, new HttpError(500, 'INTERNAL_ERROR')); }
          json(response, 200, { diff });
        } else if (path === '/api/plan') {
          let plan;
          try { plan = await engine.plan(recipe); } catch (error) { throw requestFailure(error, new HttpError(500, 'INTERNAL_ERROR')); }
          json(response, 200, { plan });
        } else {
          if (typeof input.requestId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.requestId)) throw new HttpError(400, 'BAD_REQUEST');
          const previous = requests.get(input.requestId);
          if (previous) {
            if (previous.recipe !== JSON.stringify(recipe)) throw new HttpError(409, 'REQUEST_CONFLICT');
            json(response, 200, { job: jobView(jobs.get(previous.id)) });
            return;
          }
          if (active) throw new HttpError(409, 'BUSY');
          // Reserve before async planning, so simultaneous requests cannot both start.
          const id = randomUUID();
          active = id;
          try { await engine.plan(recipe); } catch (error) { active = undefined; throw requestFailure(error, new HttpError(500, 'INTERNAL_ERROR')); }
          const job = startJob({ id, requestId: input.requestId, recipe });
          latest = id;
          jobs.set(id, job);
          requests.set(input.requestId, { id, recipe: JSON.stringify(recipe) });
          // A short in-memory history supports retries without creating a persistent job service.
          while (jobs.size > 20) {
            const oldest = jobs.keys().next().value;
            jobs.delete(oldest);
            for (const [key, record] of requests) if (record.id === oldest) requests.delete(key);
          }
          json(response, 202, { job: jobView(job) });
          const controller = new AbortController();
          controllers.set(id, controller);
          const run = Promise.resolve().then(() => engine.generate(recipe, { onProgress: event => applyJobProgress(job, event), signal: controller.signal }))
            .then(result => succeedJob(job, safeResult(result, recipe)), error => failJob(job, error))
            .finally(() => { controllers.delete(id); runs.delete(run); if (active === id) active = undefined; });
          runs.add(run);
        }
      } else if (/^\/api\/jobs\/[0-9a-f-]{36}$/.test(path)) {
        if (!launchSecretMatches(request.headers['x-composer-launch'], launchSecret)) throw new HttpError(403, 'LAUNCH_REQUIRED');
        const job = jobs.get(path.slice('/api/jobs/'.length));
        if (!job) throw new HttpError(404, 'NOT_FOUND');
        json(response, 200, { job: jobView(job) });
      } else {
        const assets = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/confirm.js': ['confirm.js', 'text/javascript'],
          '/job.js': ['job.js', 'text/javascript'], '/name-rule.js': ['name-rule.js', 'text/javascript'],
          '/inclusion-change.js': ['inclusion-change.js', 'text/javascript'], '/inclusions.js': ['inclusions.js', 'text/javascript'],
          '/menu-tree.js': ['menu-tree.js', 'text/javascript'], '/recipe-file.js': ['recipe-file.js', 'text/javascript'],
          '/sticky-summary.js': ['sticky-summary.js', 'text/javascript'], '/styles.css': ['styles.css', 'text/css'] };
        if (!Object.hasOwn(assets, path)) throw new HttpError(404, 'NOT_FOUND');
        const [file, type] = assets[path];
        const content = await readFile(resolve(publicDirectory, file));
        response.writeHead(200, { 'Content-Type': `${type}; charset=utf-8` });
        response.end(content);
      }
    } catch (error) {
      if (response.headersSent) { response.end(); return; }
      const failure = error instanceof HttpError ? error : new HttpError(500, 'INTERNAL_ERROR');
      json(response, failure.status, { error: errorBody(failure) });
    }
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;
  // Never expose a caller-controlled host option: this tool can only bind IPv4 loopback.
  return {
    server,
    launchSecret,
    async listen(port = 3100) {
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw new TypeError('invalid local port');
      await new Promise((accept, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => { server.off('error', reject); accept(); });
      });
      return `http://127.0.0.1:${server.address().port}`;
    },
    async close() {
      server.closeAllConnections();
      if (!server.listening) return; // 종료(shutdown)가 이미 닫았다.
      await new Promise((accept, reject) => server.close(error => error ? reject(error) : accept()));
    },
    /**
     * 종료(E6b). 새 요청을 받지 않고, 진행 중인 생성을 취소한 뒤 정리를 마칠 때까지 기다린다. 정리가 `timeoutMs` 를 넘기면
     * 더 기다리지 않는다(남은 자원은 다음 기동의 정리가 맡는다). 정리를 마치지 못한 작업이 있으면 false 다.
     */
    async shutdown({ timeoutMs = 60_000 } = {}) {
      if (server.listening) server.close();
      server.closeAllConnections();
      for (const [id, controller] of controllers) { const job = jobs.get(id); if (job) requestCancel(job); controller.abort(); }
      let timer;
      const waited = await Promise.race([Promise.allSettled([...runs]).then(() => true),
        new Promise(accept => { timer = setTimeout(() => accept(false), timeoutMs); })]);
      clearTimeout(timer);
      return waited;
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (args.length && (args.length !== 2 || args[0] !== '--port' || !/^\d+$/.test(args[1]))) throw new Error('usage');
    const { createComposerEngine } = await import('./project-composer.mjs');
    const engine = await createComposerEngine();
    // 지난번에 끝나지 않았거나 정리를 마치지 못한 작업의 임시 DB·소스 폴더를 정리한다(E6b). 정리하지 못해도 생성기는 시작한다.
    try {
      const recovered = await engine.recover();
      if (recovered.some(item => item.database !== 'none' || item.staging !== 'none')) {
        const touched = recovered.filter(item => item.database !== 'none' || item.staging !== 'none');
        const left = touched.filter(item => item.database === 'failed' || item.staging === 'failed').length;
        process.stdout.write(`[project-composer] 지난 생성 작업 ${touched.length}개의 임시 자원을 정리했습니다${left ? ` (${left}개는 정리하지 못해 다음 기동에 다시 봅니다)` : ''}.\n`);
      }
    } catch { process.stderr.write('[project-composer] 지난 생성 작업의 임시 자원을 정리하지 못했습니다. 다음 기동에 다시 봅니다.\n'); }
    const application = createComposerServer({ engine });
    const origin = await application.listen(args.length ? Number(args[1]) : 3100);
    // 주소의 조각은 브라우저가 서버로 보내지 않아 요청 기록·Referer 에 남지 않는다.
    process.stdout.write(`[project-composer] ${origin}/#launch=${application.launchSecret}\n`);
    // Ctrl+C·종료 신호는 진행 중인 생성을 취소하고 정리를 마친 뒤 끝낸다. 두 번째 신호는 기다리지 않고 끝낸다.
    let stopping = false;
    const stop = () => {
      if (stopping) process.exit(130);
      stopping = true;
      process.stderr.write('[project-composer] 종료합니다. 진행 중인 생성이 있으면 취소하고 정리합니다…\n');
      application.shutdown().then(done => {
        if (!done) process.stderr.write('[project-composer] 정리를 마치지 못했습니다. 다음 기동에 다시 정리합니다.\n');
      }).finally(() => process.exit(0));
    };
    // 터미널을 닫거나 접속이 끊길 때(SIGHUP)도 같다. 작업 명령은 따로 떨어진 프로세스 그룹이라 그 신호를 받지 못한다.
    for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(name, stop);
  } catch {
    process.stderr.write('[project-composer] 로컬 생성기를 시작하지 못했습니다. 포트 사용 여부와 --port 값을 확인해 주세요.\n');
    process.exitCode = 1;
  }
}
