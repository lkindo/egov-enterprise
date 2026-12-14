#!/usr/bin/env node
import { spawn, execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { constants, fstatSync, lstatSync, realpathSync, mkdirSync, openSync, closeSync, readFileSync, writeFileSync, readdirSync, existsSync, unlinkSync } from 'node:fs';
import { createServer } from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { assertLoopbackUrl, assertOwnedDatabase, assertOwnedComposeRuntime, assertOwnedVendorDatabase, assertRemovableVendorDatabase } from './e2e-isolation.mjs';
import { validatePlaywrightResult } from './playwright-result-contract.mjs';
import { reusableRuntimePlan, reusableRuntimeProject, runtimeReceiptPath, runtimeTestCases, verifyExcludedMail, verifyRuntimeTestOutcomes } from './reusable-runtime-scenarios.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const frontend = path.join(root, 'frontend');
const require = createRequire(path.join(frontend, 'package.json'));
const fail = message => new Error(`Isolated E2E: ${message}`);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const LAB_CONFIG = '--config=playwright.enterprise-task-lab.config.ts';
const LAB_INPUTS = Object.freeze(['scripts/run-isolated-e2e.mjs', 'scripts/e2e-isolation.mjs',
  'scripts/run-isolated-release-smoke.mjs', 'scripts/historical-release-fixture.mjs',
  'frontend/playwright.enterprise-task-lab.config.ts', 'frontend/e2e/enterprise-task-lab/enterprise-task-quality.spec.ts',
  'frontend/e2e/helpers/enterprise-task-observation.ts']);

export function isEnterpriseTaskLabSelection(arguments_) {
  if (!arguments_.includes(LAB_CONFIG)) return false;
  const expected = [LAB_CONFIG, '--project=full-suite', '--workers=1'];
  if (arguments_.length !== expected.length || new Set(arguments_).size !== expected.length
      || expected.some(argument => !arguments_.includes(argument))) throw fail('enterprise task lab requires its complete serial selection.');
  return true;
}

export function createEnterpriseTaskLabBuildReceipt({ runId, source, inputSha256, backendJarSha256, nextBuildId, frontendBuildSha256, diagnostic = false }) {
  const hashPattern = /^[a-f0-9]{64}$/u;
  if (typeof diagnostic !== 'boolean' || !/^[a-f0-9]{24}$/u.test(runId ?? '') || !/^[a-f0-9]{40}$/u.test(source?.revision ?? '')
      || typeof source?.dirty !== 'boolean' || !hashPattern.test(source?.sourceTreeSha256 ?? '')
      || !hashPattern.test(backendJarSha256 ?? '') || !/^[A-Za-z0-9_-]{1,128}$/u.test(nextBuildId ?? '')
      || !inputSha256 || Object.keys(inputSha256).length !== LAB_INPUTS.length
      || LAB_INPUTS.some(file => !hashPattern.test(inputSha256[file] ?? ''))
      || !frontendBuildSha256 || Object.keys(frontendBuildSha256).length !== 2
      || ['routes-manifest.json', 'build-manifest.json'].some(file => !hashPattern.test(frontendBuildSha256[file] ?? ''))) {
    throw fail('enterprise task lab build identity is incomplete.');
  }
  return { schemaVersion: 1, evidenceKind: diagnostic ? 'enterprise-task-lab-diagnostic-build' : 'enterprise-task-lab-build', runId,
    source: { revision: source.revision, dirty: source.dirty, sourceTreeSha256: source.sourceTreeSha256 },
    inputSha256: Object.fromEntries(LAB_INPUTS.map(file => [file, inputSha256[file]])), backendJarSha256,
    nextBuildId, frontendBuildSha256, runtime: { backendProfile: 'e2e', frontend: 'next-start-production', database: 'owned-disposable-postgresql-17' },
    operationalValidation: false };
}

export function safeInputHash(relative) {
  const target = path.resolve(root, relative); const outside = file => file === '..' || file.startsWith(`..${path.sep}`) || path.isAbsolute(file);
  if (outside(path.relative(root, target))) throw fail('enterprise task lab input escapes its worktree.');
  const descriptor = openSync(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = fstatSync(descriptor);
    const current = lstatSync(target);
    if (!opened.isFile() || current.isSymbolicLink() || current.dev !== opened.dev || current.ino !== opened.ino
        || outside(path.relative(realpathSync(root), realpathSync(target)))) throw fail('enterprise task lab input escapes its worktree.');
    return sha256(readFileSync(descriptor));
  } finally { closeSync(descriptor); }
}

export function closedEnvironment(source = process.env) {
  return Object.fromEntries(Object.entries(source).filter(([key]) =>
    /^(PATH|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|TEMP|TMP|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES|PROGRAMW6432|JAVA_HOME|GRADLE_USER_HOME|CI|GITHUB_ACTIONS|GITHUB_RUN_ID|GITHUB_RUN_ATTEMPT|PLAYWRIGHT_BROWSERS_PATH|PLAYWRIGHT_JSON_OUTPUT_FILE|PLAYWRIGHT_HTML_OUTPUT_DIR|DOCKER_CONFIG|DOCKER_CONTEXT)$/i.test(key)));
}

/** A new keyring belongs only to this disposable API run; never read inherited MFA settings. */
export function createIsolatedMfaEnvironment() {
  return { MFA_ACTIVE_KEY_ID: 'e2e', MFA_KEYS_JSON: JSON.stringify({ e2e: randomBytes(32).toString('base64') }),
    MFA_REQUIRE_PROTECTED: 'false' };
}

/** Fresh P-256 signing/verify keyring for isolated E2E: API signs with PKCS#8, frontend verifies with SPKI only. */
export function createIsolatedJwtEnvironment() {
  const kid = 'e2e-es256';
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const privateB64 = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
  const publicB64 = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  // ADR-0060 2차: HMAC 서명 비밀은 어느 쪽에도 주지 않는다.
  return {
    api: {
      JWT_SIGNING_ACTIVE_KID: kid,
      JWT_SIGNING_KEYS_JSON: JSON.stringify({ [kid]: privateB64 }),
    },
    frontend: {
      JWT_VERIFY_KEYS_JSON: JSON.stringify({ [kid]: publicB64 }),
    },
  };
}

export function assertNoDotEnv(directory) {
  // Check names only. Never parse or temporarily rename another user's environment files.
  if (readdirSync(directory).some(name => /^\.env(?:$|\.(?!example$|sample$|template$))/.test(name))) {
    throw fail('environment files are present; use a clean isolated worktree.');
  }
}

export function assertBuildTarget(routes, apiUrl) {
  const rewrites = Array.isArray(routes.rewrites) ? routes.rewrites : Object.values(routes.rewrites ?? {}).flat();
  const expected = new Map([
    ['/api/v1/:path*', `${apiUrl}/:path*`],
    ['/actuator/:path*', `${apiUrl.replace(/api\/v1$/, '')}actuator/:path*`],
    ['/ws/:path*', `${apiUrl.replace(/api\/v1$/, '')}ws/:path*`],
  ]);
  if (rewrites.length !== expected.size || new Set(rewrites.map(rule => rule.source)).size !== expected.size) {
    throw fail('production rewrites contain an unexpected or duplicate target.');
  }
  for (const [source, destination] of expected) {
    if (!rewrites.some(rule => rule.source === source && rule.destination === destination)) throw fail('production rewrites do not match the owned API.');
  }
}

async function freePort(preferred = 0) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', () => reject(fail('requested port is already in use; no existing process was stopped.')));
    server.listen(preferred, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)); });
  });
}

export function discoveryArguments(selection, fullInventory = false) {
  // CI selection is verified against discovery of both complete projects. In
  // particular, a mistakenly narrowed execution filter must not narrow its oracle.
  return [...(fullInventory ? ['--project=api-contract', '--project=full-suite'] : selection), '--list', '--reporter=json'];
}

// [GAP-FE-002] Playwright 1.63 request contexts use `new http.Agent({ keepAlive: true })` without a
// timeout, and a Node 22 agent without a timeout ignores the server's Keep-Alive hint: an idle socket lives as long
// as its context, i.e. at most one run. Next's Node server closes idle sockets after 5 s (+1 s buffer), so a context
// that rested ~6 s sent its next request into the closing socket (ECONNRESET). The server must outlive every client
// idle period, so its idle timeout exceeds the longest possible run (the CI e2e job limit is checked by a contract).
export const E2E_WEB_KEEP_ALIVE_TIMEOUT_MS = 3_600_000;

export function frontendStartArguments(next, webPort) {
  return [next, 'start', '--hostname', '127.0.0.1', '--port', String(webPort),
    '--keepAliveTimeout', String(E2E_WEB_KEEP_ALIVE_TIMEOUT_MS)];
}

/** 대표 묶음의 인자. 시험을 좁히면 발견과 실행이 함께 좁아져 초록이 되므로 엔진 선택 말고는 받지 않는다. */
export function parseRepresentativeArguments(arguments_) {
  if (arguments_[0] !== '--representative') return { enabled: false };
  const [, option, ...rest] = arguments_;
  if (rest.length || (option !== undefined && !/^--vendor-engine=[a-z0-9]+$/.test(option))) {
    throw fail('대표 묶음은 원장이 시험을 고정한다. --vendor-engine=<엔진> 외의 인자를 받지 않는다.');
  }
  return { enabled: true, engineId: option?.slice('--vendor-engine='.length) };
}

export function readRepresentativeBundle(projectRoot) {
  const bundle = JSON.parse(readFileSync(path.join(projectRoot, 'config/governance/vendor-test-ledger.json'), 'utf8')).representativeE2e;
  const specs = Array.isArray(bundle?.specs) ? bundle.specs.map(row => row?.spec) : [];
  if (specs.length === 0 || new Set(specs).size !== specs.length || specs.some(spec => !/^e2e\/(?:contracts|journeys)\/[a-z0-9-]+\.spec\.ts$/.test(spec ?? ''))
      || !Array.isArray(bundle.requiredDomains) || bundle.requiredDomains.length === 0 || typeof bundle.layout !== 'string') {
    throw fail('벤더 시험 원장의 대표 묶음이 올바르지 않다.');
  }
  return { specs, requiredDomains: bundle.requiredDomains, layout: bundle.layout };
}

export const representativeSelection = specs => ['--project=api-contract', '--project=full-suite', ...specs];

/**
 * 벤더 프로젝트의 앱은 이 실행기의 PostgreSQL 에 붙지 못하므로 벤더 DB 를 띄우는 대표 묶음만 연다.
 * 다른 실행 방식은 기동 실패로 끝나 원인을 알기 어렵게 되지 않도록 먼저 멈춘다.
 * 대표 묶음은 정리·클렌징·전체 메뉴 계약이 원장의 기능 전부를 전제하므로 구성이 모자라면 시작하지 않는다.
 */
export function assertIsolatedRunnerSupportsProject(projectRoot, { representative = false } = {}) {
  let lock;
  try { lock = JSON.parse(readFileSync(path.join(projectRoot, 'reusable-base-lock.json'), 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  const vendor = lock.vendorProjection?.vendor ?? null;
  if (vendor && !representative) throw fail(`${vendor} 프로젝트는 대표 묶음(--representative)만 실행할 수 있다. 다른 실행 방식은 PostgreSQL 을 띄운다.`);
  if (representative) {
    const bundle = readRepresentativeBundle(projectRoot);
    if (lock.layout !== bundle.layout) throw fail(`대표 묶음은 ${bundle.layout} 생성물에서만 실행할 수 있다(현재 ${lock.layout}).`);
    const present = new Set(lock.composition?.resolvedDomains ?? []);
    const missing = bundle.requiredDomains.filter(domain => !present.has(domain));
    if (missing.length) throw fail(`대표 묶음에 필요한 기능이 이 구성에 없다: ${missing.join(', ')}`);
  }
  return vendor;
}

const MIGRATION_DIRECTORIES = Object.freeze(['api-server/src/main/resources/db/migration', 'src/main/resources/db/migration']);

/**
 * 권한 전환 리허설(IsolatedAuthorizationRehearsalConfig)은 V2 체인의 Contract 를 target 2.99 로 일회용 DB 에서 재연한다. 재사용 생성물은 V2 체인 대신
 * 전환을 마친 기준선 번들(V1_0)로 시작해 그 버전이 없다 — 리허설을 켜면 'No migration with a target version 2.99' 로 기동이 멈췄다(GAP-COMPOSE-003).
 * 그런 프로젝트는 리허설 없이 띄운다. 권한 스키마 경계 검사(AuthorizationSchemaBarrierConfig)는 일반 기동에서 그대로 돈다. 둘 중 하나로 정해지지
 * 않으면 멈춘다 — V2 체인에서 V2_99 가 사라졌을 때 리허설이 조용히 꺼지지 않게 한다.
 */
export function rehearsesAuthorizationContract(projectRoot) {
  const directories = MIGRATION_DIRECTORIES.map(relative => path.join(projectRoot, relative)).filter(candidate => existsSync(candidate));
  if (!directories.length) throw fail('Flyway 마이그레이션 폴더를 찾지 못했다.');
  // 두 배치가 함께 있으면 어느 쪽이 앱의 체인인지 정할 수 없다 — 한쪽만 보고 다른 쪽의 V2 체인을 놓치지 않는다.
  if (directories.length > 1) throw fail('Flyway 마이그레이션 폴더가 둘이다(멀티모듈·단일모듈 배치가 함께 있다).');
  return rehearsesAuthorizationMigrations(directories[0]);
}

/** 위 판정의 파일 이름 규칙. 마이그레이션 폴더를 직접 받는 도구(복원 훈련의 --migrations)는 실제로 적용할 폴더로 정한다. */
export function rehearsesAuthorizationMigrations(directory) {
  const names = readdirSync(directory);
  const contract = names.some(name => /^V2_99__.+\.sql$/.test(name));
  const bundle = names.some(name => /^V1_0__.+\.sql$/.test(name));
  if (contract && !bundle) return true;
  if (bundle && !contract) return false;
  throw fail(`권한 전환 리허설을 켤지 정하지 못했다(V2_99 ${contract ? '있음' : '없음'}, V1_0 기준선 ${bundle ? '있음' : '없음'}).`);
}

export function resolveVendorEngine(vendor, requested, engines) {
  const id = requested ?? vendor;
  const engine = engines[id];
  if (!engine?.integration || (engine.vendor ?? id) !== vendor) throw fail(`${vendor} 프로젝트의 대표 묶음을 ${id} 엔진으로 실행할 수 없다.`);
  return { id, engine };
}

/** 벤더 앱의 DB 값. 인가 전환 값은 PostgreSQL 전용 구성을 켜 기동을 실패시키므로 넣지 않는다. */
export function vendorDatabaseEnvironment(engine, port, password, adminPassword) {
  return { DB_URL: engine.integration.url(port), DB_USERNAME: engine.integration.username, DB_PASSWORD: password, ADMIN_INITIAL_PASSWORD: adminPassword };
}

/**
 * 지우기 전 판정이 실패하면 남의 컨테이너일 수 있어 로그도 읽지 않고 지우지도 않는다.
 * 앞선 실패를 가리지 않도록 던지지 않고 알린다.
 */
export function removeVendorDatabase({ inspect, remove, saveLog = () => {}, manifest, engineId, report }) {
  try {
    assertRemovableVendorDatabase(inspect(manifest.databaseId), manifest, engineId);
    saveLog(manifest.databaseId);
    if (remove(manifest.databaseId).status !== 0) throw fail('docker rm failed');
  } catch {
    report(`Isolated E2E: 벤더 DB 컨테이너를 지우지 못했다: ${manifest.databaseId}`);
  }
}

// 기동 실패의 원인은 로그 끝부분에 있다.
const VENDOR_LOG_TAIL_LINES = '2000';

/** 지우면 원인 근거도 함께 사라진다. 로그를 못 남겨도 컨테이너는 지워야 하므로 던지지 않는다. */
export function saveVendorDatabaseLog({ runDocker, id, file, password, warn }) {
  try {
    const logs = runDocker(['logs', '--tail', VENDOR_LOG_TAIL_LINES, id]);
    if (logs.status !== 0) throw fail('docker logs failed');
    // 이미지가 환경값을 출력해도 실행 근거 폴더에 비밀번호를 남기지 않는다.
    writeFileSync(file, `${logs.stdout ?? ''}${logs.stderr ?? ''}`.replaceAll(password, '[password]'), { flag: 'wx', mode: 0o600 });
  } catch {
    warn('Isolated E2E: 벤더 DB 로그를 남기지 못했다.');
  }
}

/**
 * 동기 호출이 돌아오지 않으면 취소·소유·시한을 볼 수 없어 호출마다 제한을 둔다. 시간 초과는 실패 상태로 돌아와 준비 판정은 준비 안 됨, 정리는 기존 경고·보고로 끝난다.
 * docker run 은 별도 pull 단계 없이 이미지를 받으므로 짧게 묶지 않고, rm 은 쓰기 레이어와 익명 볼륨을 지우므로 넉넉히 둔다.
 * 19c 준비 판정의 sqlplus 도 30초를 받는다. 소요는 재지 않았고, 넘기면 다음 차례에 다시 돈다. 실제 값은 다음 19c 실측에서 본다.
 */
const VENDOR_RUN_TIMEOUT_MS = 3_600_000;
const VENDOR_REMOVE_TIMEOUT_MS = 300_000;
const VENDOR_CALL_TIMEOUT_MS = 30_000;
const vendorDockerTimeout = command => (command === 'run' ? VENDOR_RUN_TIMEOUT_MS : command === 'rm' ? VENDOR_REMOVE_TIMEOUT_MS : VENDOR_CALL_TIMEOUT_MS);
export const boundedVendorDocker = runDocker => (args, options) => runDocker(args, { timeout: vendorDockerTimeout(args[0]), ...options });

/**
 * 벤더 DB 를 띄우고 판정·대기·정리를 돌려준다. 컨테이너가 생긴 뒤부터 정리 범위이므로 대기는 호출자가 정리를 받은 다음에 시작한다.
 */
export function launchIsolatedVendorDatabase({ runtime, runId, clean, manifest, inspect, logFile, report, warn }) {
  const { module: engines, id: engineId, engine } = runtime;
  const { port } = engine.integration;
  const runDocker = boundedVendorDocker(engines.dockerIn(clean));
  let handle;
  try {
    handle = engines.launchVendorContainer(engineId, { publishPort: port, runDocker, baseEnvironment: clean, requireContainerId: true,
      extraLabels: ['--label', 'egov.task=isolated-e2e', '--label', `egov.e2e.run=${runId}`] });
  } catch (error) { throw fail(error.message); }
  manifest.databaseId = handle.containerId;
  const expected = { engineId, image: engine.image, port,
    environment: Object.entries(engine.environment(handle.password)).map(([key, value]) => `${key}=${value}`) };
  const verify = () => assertOwnedVendorDatabase(inspect(manifest.databaseId), manifest, expected);
  return {
    password: handle.password,
    verify,
    cleanUp: () => removeVendorDatabase({ inspect, manifest, engineId, report, remove: id => runDocker(['rm', '-f', '-v', id]),
      saveLog: id => saveVendorDatabaseLog({ runDocker, id, file: logFile, password: handle.password, warn }) }),
    // 첫 기동이 수십 분 걸릴 수 있어 기다리는 동안에도 취소와 소유를 본다. 19c 의 준비 판정은 CREATE USER·GRANT 를 쓰므로 소유를 먼저 보고,
    // 이름은 다른 컨테이너로 옮겨 갈 수 있어 판정한 ID 로만 부른다.
    waitReady: async (assertActive, { wait = pause, now = Date.now } = {}) => {
      const deadline = now() + engine.maxWaitSeconds * 1000;
      for (;;) {
        assertActive();
        const databasePort = verify();
        if (engine.ready(manifest.databaseId, runDocker)) return databasePort;
        if (now() > deadline) throw fail(`${engineId} 가 ${engine.maxWaitSeconds}초 안에 준비되지 않았다.`);
        await wait(2000);
      }
    },
  };
}

const TERMINATION_SIGNALS = Object.freeze(['SIGINT', 'SIGTERM', 'SIGHUP']);

/**
 * once 는 첫 신호 뒤 빠져서, 정리 중의 두 번째 신호가 프로세스를 죽이고 벤더 DB 를 남긴다. 그래서 on 으로 계속 받고 중단은 한 번만 시작한다.
 * 돌려준 함수가 등록을 걷는다. 강제 종료는 여기서 막지 못한다(e2e-test-guide 의 수동 정리).
 */
export function onTermination(abort, target = process) {
  let started = false;
  const handler = () => { if (!started) { started = true; abort(); } };
  for (const signal of TERMINATION_SIGNALS) target.on(signal, handler);
  return () => { for (const signal of TERMINATION_SIGNALS) target.removeListener(signal, handler); };
}

/**
 * 취소가 자식을 죽이면 그 종료 코드는 실패가 아니라 취소의 결과다. 종료 코드보다 취소를 먼저 봐야
 * 'run was cancelled.' 가 '<이름> failed' 에 가려지지 않는다.
 */
export function awaitChildExit(child, name, isCancelled) {
  return new Promise((resolve, reject) => {
    child.once('error', () => reject(fail(`${name} could not start.`)));
    child.once('exit', code => (isCancelled() ? reject(fail('run was cancelled.'))
      : code === 0 ? resolve() : reject(fail(`${name} failed; inspect its private run log.`))));
  });
}

/** 앞 단계가 던져도 벤더 DB 정리까지 돌게 끝까지 돌고, 첫 실패를 던진다. */
export async function runCleanupSteps(steps) {
  const failures = [];
  for (const step of steps) {
    try { await step(); } catch (error) { failures.push(error); }
  }
  if (failures.length) throw failures[0];
}

// 잠금 임계(연속 5회 실패)에 닿지 않아야 뒤따르는 인증 준비가 잠긴 계정을 만나지 않는다.
const ADMIN_LOGIN_ATTEMPTS = 4;
const ADMIN_LOGIN_RETRY_MS = 5000;
const REPRESENTATIVE_ADMIN_GRANTS = Object.freeze(['NOTICE_EDIT', 'FAQ_EDIT']);

/**
 * 벤더 프로젝트에는 개발 시드가 없다. 시드가 주던 일반 계정과 관리자의 공지·FAQ 권한을 시험 대상 API 로 만든다.
 * 기준선 번들로 시작하는 PostgreSQL 생성물은 개발 시드로 계정이 있지만, 원본에서 관리자의 공지·FAQ 권한을 주던 권한 전환 리허설을 돌지 않는다 —
 * 그때는 일반 계정({@code user})을 넘기지 않고 관리자 권한만 같은 길로 준다(GAP-COMPOSE-003).
 * 쿠키를 싣지 않으면 CSRF 대상이 아니다. 관리자 비밀번호는 health 뒤의 ApplicationReady 에서 설정되므로 로그인은 횟수를 제한해 다시 시도한다.
 * 통제 서버가 뜨기 전이라 쓰기마다 직접 소유를 증명한다.
 */
export async function provisionRepresentativeAccounts({ apiUrl, admin, user = null, verifyOwner, request = fetch, wait = pause }) {
  assertLoopbackUrl(apiUrl, '/api/v1');
  const call = async (method, target, { token, body } = {}) => {
    const response = await request(`${apiUrl}${target}`, { method, redirect: 'error', signal: AbortSignal.timeout(30000),
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, envelope: await response.json().catch(() => null) };
  };
  const expectStatus = (result, status, label) => {
    if (result.status === status) return;
    const code = /^[A-Z0-9_]{1,64}$/.test(result.envelope?.code ?? '') ? `, ${result.envelope.code}` : '';
    throw fail(`${label} 실패(HTTP ${result.status}${code}).`);
  };
  let token;
  for (let attempt = 1; attempt <= ADMIN_LOGIN_ATTEMPTS && !token; attempt++) {
    verifyOwner();
    const login = await call('POST', '/auth/login', { body: { userId: admin.id, password: admin.password } }).catch(() => null);
    token = login?.status === 200 ? login.envelope?.data?.accessToken : undefined;
    if (!token && attempt < ADMIN_LOGIN_ATTEMPTS) await wait(ADMIN_LOGIN_RETRY_MS);
  }
  if (!token) throw fail(`대표 묶음 픽스처: 관리자 로그인이 ${ADMIN_LOGIN_ATTEMPTS}회 모두 실패했다.`);
  if (user) {
    verifyOwner();
    expectStatus(await call('POST', '/admin/system/users', { token, body: { userId: user.id, pswd: user.password, userNm: '일반사용자', role: 'USER' } }), 201, '대표 묶음 픽스처: 일반 계정 생성');
  }
  // 리허설(contentEditorPermissions)처럼 이 구성의 권한 카탈로그에 있는 것만 준다 — 게시판이 없는 구성에는 공지·FAQ 권한이 없다.
  const catalog = await call('GET', '/admin/authorization/catalog', { token });
  expectStatus(catalog, 200, '대표 묶음 픽스처: 권한 카탈로그 조회');
  const operations = catalog.envelope?.data?.operations;
  if (!Array.isArray(operations) || !operations.every(operation => typeof operation?.code === 'string')) throw fail('대표 묶음 픽스처: 권한 카탈로그 응답이 목록이 아니다.');
  const wanted = REPRESENTATIVE_ADMIN_GRANTS.filter(code => operations.some(operation => operation.code === code));
  if (!wanted.length) return token;
  const groupUrl = '/admin/authorization/groups/ROLE_ADMIN';
  const before = await call('GET', groupUrl, { token });
  expectStatus(before, 200, '대표 묶음 픽스처: 관리자 그룹 조회');
  const snapshot = before.envelope?.data;
  if (snapshot?.complete !== true || !/^[a-f0-9]{64}$/.test(snapshot?.version ?? '') || !Array.isArray(snapshot?.grants)) throw fail('대표 묶음 픽스처: 관리자 그룹 응답이 전체 목록이 아니다.');
  const holds = (grants, code) => grants.some(grant => grant.type === 'OPERATION' && grant.code === code);
  const grants = [...snapshot.grants, ...wanted.filter(code => !holds(snapshot.grants, code)).map(code => ({ type: 'OPERATION', code }))];
  verifyOwner();
  expectStatus(await call('PUT', `${groupUrl}/grants`, { token, body: { grants, version: snapshot.version, complete: true } }), 200, '대표 묶음 픽스처: 관리자 권한 변경');
  const after = await call('GET', groupUrl, { token });
  expectStatus(after, 200, '대표 묶음 픽스처: 관리자 그룹 재조회');
  if (!wanted.every(code => holds(after.envelope?.data?.grants ?? [], code))) throw fail('대표 묶음 픽스처: 관리자 권한이 반영되지 않았다.');
  return token;
}

/** 대표 묶음은 원장이 계획이다. 발견 결과로 계획을 만들면 사라진 spec 이 계획에서도 빠져 붉어지지 않는다. */
export function validateLocalRun(report, inventory, { representativeSpecs, cwd = frontend, platform = process.platform } = {}) {
  const planned = new Set();
  const visit = suites => { for (const suite of suites) {
    for (const spec of suite.specs ?? []) if (spec.file.endsWith('.spec.ts')) planned.add(`e2e/${spec.file.replaceAll('\\', '/')}`);
    if (suite.suites) visit(suite.suites);
  } };
  visit(inventory.suites);
  return validatePlaywrightResult(report, representativeSpecs ?? [...planned], { cwd, inventory, platform,
    ...(representativeSpecs ? { fullInventorySpecs: representativeSpecs } : {}) });
}

/** 인증 증거의 대표 E2E 원본. 결과 계약과 실행이 모두 통과한 뒤에만 쓴다. 벤더 프로젝트 안의 경로라 인자로 받지 않는다. */
export function writeRepresentativeReport(projectRoot, { vendor, engineId, image, specs, summary }) {
  const file = path.join(projectRoot, 'build', 'reports', 'vendor-evidence', engineId, 'representative-e2e.json');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ vendor, engine: engineId, image, specs: specs.length, expected: summary?.expected, unexpected: summary?.unexpected, flaky: summary?.flaky, skipped: summary?.skipped }, null, 2)}\n`);
  return file;
}

async function loadVendorRuntime(vendor, engineId) {
  const module = await import('./project-composer-vendor-engine.mjs');
  const { TEST_CREDENTIALS } = await import('../frontend/e2e/synthetic-test-credentials.mjs');
  return { module, ...resolveVendorEngine(vendor, engineId, module.VENDOR_ENGINES), admin: TEST_CREDENTIALS.admin,
    user: { id: TEST_CREDENTIALS.user.id, password: `E2e1!${randomBytes(16).toString('hex')}` } };
}

export async function main(arguments_ = process.argv.slice(2)) {
  const representative = parseRepresentativeArguments(arguments_);
  const runtimeArgument = arguments_[0]?.startsWith('--reusable-runtime=');
  if (runtimeArgument && arguments_.length !== 1) throw fail('the generated runtime scenario does not accept other options.');
  const runtimeMode = runtimeArgument ? arguments_[0].slice('--reusable-runtime='.length) : undefined;
  const runtime = runtimeArgument ? reusableRuntimePlan(runtimeMode) : null;
  const runtimeProject = runtime ? reusableRuntimeProject(root, runtimeMode) : null;
  if (runtime && existsSync(runtimeReceiptPath(root))) throw fail('the generated runtime scenario requires a fresh artifact.');
  const vendor = assertIsolatedRunnerSupportsProject(root, { representative: representative.enabled });
  if (!vendor && representative.engineId) throw fail('PostgreSQL 실행은 엔진을 고르지 않는다.');
  const bundle = representative.enabled ? readRepresentativeBundle(root) : null;
  const ciCompose = arguments_[0] === '--ci-compose';
  const enterpriseTaskDiagnostic = arguments_[0] === '--enterprise-task-diagnostic';
  const fullInventory = ciCompose && arguments_[1] === '--full-inventory';
  const options = ciCompose || enterpriseTaskDiagnostic ? arguments_.slice(fullInventory ? 2 : 1) : bundle || runtime ? [] : arguments_;
  if (options.length && options[0] !== '--') throw fail('use --representative [--vendor-engine=<engine>] or [--ci-compose [--full-inventory] | --enterprise-task-diagnostic] -- <Playwright test arguments>.');
  const runtimeSpecs = runtime?.tests.map(([file]) => `e2e/${file}`);
  const testArguments = runtime ? ['--config=playwright.reusable-runtime.config.ts', '--project=full-suite', ...runtimeSpecs]
    : bundle ? representativeSelection(bundle.specs) : options.slice(1);
  const enterpriseTaskLab = isEnterpriseTaskLabSelection(testArguments);
  if (enterpriseTaskDiagnostic && !enterpriseTaskLab) throw fail('enterprise task diagnostic requires the complete serial task selection.');
  if (enterpriseTaskLab && ciCompose) throw fail('enterprise task lab requires its own fresh production frontend build.');
  assertNoDotEnv(root); assertNoDotEnv(frontend);
  const vendorRuntime = vendor ? await loadVendorRuntime(vendor, representative.engineId) : null;
  const captureSource = enterpriseTaskLab ? (await import('./run-isolated-release-smoke.mjs')).captureReleaseSmokeSource : undefined;
  const sourceBeforeBuild = captureSource?.();
  const labInputSha256 = enterpriseTaskLab ? Object.fromEntries(LAB_INPUTS.map(file => [file, safeInputHash(file)])) : undefined;
  const assertLabInputsUnchanged = () => {
    if (enterpriseTaskLab && (JSON.stringify(captureSource()) !== JSON.stringify(sourceBeforeBuild)
        || LAB_INPUTS.some(file => safeInputHash(file) !== labInputSha256[file]))) throw fail('enterprise task lab source changed during the run.');
  };
  const clean = closedEnvironment();
  const docker = args => execFileSync('docker', args, { env: clean, encoding: 'utf8', windowsHide: true,
    timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] });
  const context = JSON.parse(docker(['context', 'inspect']))[0];
  if (!/^(npipe:\/\/|unix:\/\/)/.test(context?.Endpoints?.docker?.Host ?? '')) throw fail('a local Docker daemon is required.');
  const runId = randomBytes(12).toString('hex');
  const output = path.join(root, 'build', 'isolated-e2e', runId);
  let runtimeReceipt;
  let runtimeAdministratorToken;
  mkdirSync(output, { recursive: true, mode: 0o700 });
  const manifestFile = path.join(output, 'runtime.json');
  const manifest = { version: 1, runId, token: randomBytes(32).toString('hex'), createdAt: Date.now(), databaseId: '' };
  const databaseName = `egov-e2e-${runId}`;
  let ownedDatabase = false;
  let cleanUpVendorDatabase;
  // 로컬 PostgreSQL 실행에서만 정한다(true/false). compose·벤더 실행에서는 정하지 않는다(undefined).
  let rehearsal;
  let api;
  let web;
  let control;
  let ready = false;
  let aborted = false;
  let verifyRuntime;
  let backendJarSha256;
  const children = new Set();
  const assertActive = () => { if (aborted) throw fail('run was cancelled.'); };
  const launch = (name, command, args, cwd, environment, outputFile) => {
    assertActive();
    const log = openSync(outputFile ?? path.join(output, `${name}.log`), 'w', 0o600);
    const child = spawn(command, args, { cwd, env: environment, windowsHide: true,
      detached: process.platform !== 'win32', stdio: ['ignore', log, log] });
    closeSync(log);
    children.add(child);
    child.on('error', () => { /* run/waitReady reports a bounded failure without raw environment */ });
    return child;
  };
  const run = async (name, command, args, cwd, environment, outputFile) => {
    await awaitChildExit(launch(name, command, args, cwd, environment, outputFile), name, () => aborted);
  };
  const inspect = id => JSON.parse(docker(['inspect', id]))[0];
  const isAlive = child => child?.pid && child.exitCode === null && child.signalCode === null;
  const waitReady = async (url, child, timeout = 180000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      assertActive();
      if (child && !isAlive(child)) throw fail('owned application process exited during startup.');
      try { if ((await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(2000) })).ok) return; } catch { /* bounded readiness retry */ }
      await pause(500);
    }
    throw fail('owned application readiness deadline exceeded.');
  };
  const stopChild = async child => {
    if (!isAlive(child)) return;
    const ended = new Promise(resolve => child.once('exit', resolve));
    // Target only a child created by this run, including its browser/build workers.
    if (process.platform === 'win32') {
      try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 15000 }); }
      catch { if (isAlive(child)) child.kill(); }
    } else {
      try { process.kill(-child.pid, 'SIGTERM'); } catch { if (isAlive(child)) child.kill(); }
    }
    await Promise.race([ended, pause(10000)]);
    if (isAlive(child)) {
      try { process.kill(process.platform === 'win32' ? child.pid : -child.pid, 'SIGKILL'); } catch { /* already exited */ }
      await Promise.race([ended, pause(5000)]);
    }
  };
  let abortCleanup;
  const abort = () => { aborted = true; ready = false; abortCleanup = Promise.all([...children].map(stopChild)); };
  const stopListening = onTermination(abort);
  try {
    let jwtVerifyKeysJson;
    let apiPort;
    const webPort = await freePort(ciCompose ? 3001 : 0);
    const webUrl = `http://127.0.0.1:${webPort}`;
    if (ciCompose) {
      const environment = { ...clean, COMPOSE_PROJECT_NAME: process.env.COMPOSE_PROJECT_NAME };
      const rawVerifyKeys = process.env.JWT_VERIFY_KEYS_JSON;
      if (!rawVerifyKeys) throw fail('CI compose E2E requires JWT_VERIFY_KEYS_JSON.');
      let parsedVerify;
      try { parsedVerify = JSON.parse(rawVerifyKeys); } catch { throw fail('CI compose JWT_VERIFY_KEYS_JSON is invalid JSON.'); }
      if (!parsedVerify || typeof parsedVerify !== 'object' || Array.isArray(parsedVerify) || !Object.keys(parsedVerify).length) {
        throw fail('CI compose JWT_VERIFY_KEYS_JSON must be a non-empty object.');
      }
      jwtVerifyKeysJson = rawVerifyKeys;
      const ids = service => docker(['ps', '-q', '--filter', `label=com.docker.compose.project=${environment.COMPOSE_PROJECT_NAME}`,
        '--filter', `label=com.docker.compose.service=${service}`]).trim().split(/\s+/).filter(Boolean);
      const databaseIds = ids('db'); const apiIds = ids('api');
      if (databaseIds.length !== 1 || apiIds.length !== 1) throw fail('CI must own exactly one database and API container.');
      verifyRuntime = () => {
        const database = inspect(databaseIds[0]); const apiContainer = inspect(apiIds[0]);
        const networkName = Object.keys(database.NetworkSettings.Networks ?? {})[0];
        const volume = JSON.parse(docker(['volume', 'inspect', `${environment.COMPOSE_PROJECT_NAME}-database`]))[0];
        const network = JSON.parse(docker(['network', 'inspect', networkName]))[0];
        return assertOwnedComposeRuntime(database, apiContainer, volume, network, environment);
      };
      const runtime = verifyRuntime();
      manifest.databaseId = runtime.databaseId;
      apiPort = 8080;
    } else {
      const java = clean.JAVA_HOME ? path.join(clean.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java') : 'java';
      const singleModule = runtimeProject?.layout === 'single-module';
      const jarDirectory = path.join(root, singleModule ? 'build/libs' : 'api-server/build/libs');
      console.log('Building the backend for a fresh isolated E2E runtime.');
      await run('backend-build', java, ['-classpath', path.join(root, 'gradle/wrapper/gradle-wrapper.jar'),
        'org.gradle.wrapper.GradleWrapperMain', singleModule ? 'bootJar' : ':api-server:bootJar', '--no-daemon'], root, clean);
      const jars = readdirSync(jarDirectory).filter(name => name.endsWith('.jar') && !name.endsWith('-plain.jar'));
      if (jars.length !== 1) throw fail('exactly one bootJar is required.');
      if (enterpriseTaskLab) backendJarSha256 = safeInputHash(`api-server/build/libs/${jars[0]}`);
      assertActive();
      let databaseEnvironment;
      if (vendorRuntime) {
        const database = launchIsolatedVendorDatabase({ runtime: vendorRuntime, runId, clean, manifest, inspect, logFile: path.join(output, 'database.log'),
          report: message => { console.error(message); process.exitCode = 1; }, warn: message => console.error(message) });
        cleanUpVendorDatabase = database.cleanUp;
        verifyRuntime = database.verify;
        const databasePort = await database.waitReady(assertActive);
        databaseEnvironment = vendorDatabaseEnvironment(vendorRuntime.engine, databasePort, database.password, vendorRuntime.admin.password);
      } else {
        // 컨테이너를 만들기 전에 정한다 — 정하지 못하면 아무것도 띄우지 않고 멈춘다.
        rehearsal = rehearsesAuthorizationContract(root);
        const password = randomBytes(24).toString('hex');
        // Only a brand-new container with tmpfs storage; no existing name/volume is reused.
        manifest.databaseId = execFileSync('docker', ['run', '-d', '--rm', '--name', databaseName,
          '--label', 'egov.task=isolated-e2e', '--label', `egov.e2e.run=${runId}`,
          '--tmpfs', '/var/lib/postgresql/data:rw', '-p', '127.0.0.1::5432',
          '-e', 'POSTGRES_PASSWORD', '-e', 'POSTGRES_DB=authz_e2e', '-e', 'POSTGRES_USER=egov', 'postgres:17-alpine'],
        { env: { ...clean, POSTGRES_PASSWORD: password }, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
        ownedDatabase = true;
        verifyRuntime = () => assertOwnedDatabase(inspect(manifest.databaseId), manifest);
        const databasePort = verifyRuntime();
        const deadline = Date.now() + 60000;
        while (true) {
          assertActive();
          try { docker(['exec', manifest.databaseId, 'pg_isready', '-U', 'egov', '-d', 'authz_e2e']); break; }
          catch { if (Date.now() > deadline) throw fail('database readiness deadline exceeded.'); await pause(500); }
        }
        databaseEnvironment = { DB_URL: `jdbc:postgresql://127.0.0.1:${databasePort}/authz_e2e`, DB_USERNAME: 'egov', DB_PASSWORD: password,
          ...(rehearsal ? { NURI_AUTHORIZATION_ISOLATED_CUTOVER: 'true', NURI_AUTHORIZATION_DISPOSABLE_DATABASE_ACK: 'CONFIRMED_DISPOSABLE_AUTHZ_DATABASE' } : {}) };
      }
      apiPort = await freePort();
      const isolatedJwt = createIsolatedJwtEnvironment();
      jwtVerifyKeysJson = isolatedJwt.frontend.JWT_VERIFY_KEYS_JSON;
      const apiEnvironment = { ...clean, SPRING_PROFILES_ACTIVE: 'e2e',
        ...createIsolatedMfaEnvironment(),
        ...databaseEnvironment,
        SERVER_ADDRESS: '127.0.0.1', SERVER_PORT: String(apiPort), ...isolatedJwt.api,
        CORS_ALLOWED_ORIGINS: webUrl,
        JWT_ACCESS_TOKEN_VALIDITY_MS: '21600000', ALGORITHM_KEY: randomBytes(24).toString('hex'),
        FILE_UPLOAD_PATH: path.join(output, 'uploads'), NURI_LOG_RETENTION_ENABLED: 'false', NURI_ATTACHMENT_INTEGRITY_ENABLED: 'false' };
      // A generated runtime owns a fresh database and may omit tables used by ongoing E2E fixture cleanup.
      api = launch('backend', java, ['-jar', path.join(jarDirectory, jars[0]), '--spring.config.location=classpath:/',
        ...(runtime ? ['--nuri.e2e.cleanup-existing-data=false'] : [])], output, apiEnvironment);
    }
    const apiUrl = `http://127.0.0.1:${apiPort}/api/v1`;
    // 벤더 기준선은 앱 기동 때 Flyway 로 적용되므로 엔진 대기 상한을 그대로 쓴다.
    await waitReady(`http://127.0.0.1:${apiPort}/actuator/health`, api, vendorRuntime ? vendorRuntime.engine.maxWaitSeconds * 1000 : undefined);
    if (vendorRuntime) {
      await provisionRepresentativeAccounts({ apiUrl, admin: vendorRuntime.admin, user: vendorRuntime.user,
        verifyOwner: () => { assertActive(); verifyRuntime(); } });
    } else if (rehearsal === false) {
      const { TEST_CREDENTIALS } = await import('../frontend/e2e/synthetic-test-credentials.mjs');
      runtimeAdministratorToken = await provisionRepresentativeAccounts({ apiUrl, admin: TEST_CREDENTIALS.admin,
        verifyOwner: () => { assertActive(); verifyRuntime(); } });
    }
    // Next 빌드와 서버는 이 값을 받지 않는다.
    const testAccountEnvironment = vendorRuntime ? { E2E_TEST_USER_PASSWORD: vendorRuntime.user.password }
      : runtime ? { E2E_REUSABLE_RUNTIME: runtimeMode } : {};
    const environment = { ...clean, NODE_ENV: 'production', NODE_OPTIONS: '--max-old-space-size=8192',
      NEXT_PUBLIC_API_URL: apiUrl, BACKEND_API_URL: `${apiUrl}/`, BACKEND_ACTUATOR_URL: `http://127.0.0.1:${apiPort}/actuator`,
      NEXT_PUBLIC_WEB_URL: webUrl, JWT_VERIFY_KEYS_JSON: jwtVerifyKeysJson,
      NEXT_PUBLIC_APP_ENV: 'test', TRUSTED_EDGE_PROXY: '',
      ALLOW_INSECURE_LOOPBACK_AUTH_COOKIE: 'true',
      E2E_ISOLATION_MANIFEST: manifestFile, NO_PROXY: '127.0.0.1,localhost' };
    const next = require.resolve('next/dist/bin/next');
    if (!ciCompose) {
      console.log('Building the frontend against the owned API.');
      await run('frontend-build', process.execPath, [next, 'build'], frontend, environment);
    }
    assertBuildTarget(JSON.parse(readFileSync(path.join(frontend, '.next/routes-manifest.json'), 'utf8')), apiUrl);
    if (enterpriseTaskLab) {
      assertLabInputsUnchanged();
      const receipt = createEnterpriseTaskLabBuildReceipt({ runId, source: sourceBeforeBuild, inputSha256: labInputSha256, diagnostic: enterpriseTaskDiagnostic,
        backendJarSha256, nextBuildId: readFileSync(path.join(frontend, '.next/BUILD_ID'), 'utf8').trim(),
        frontendBuildSha256: Object.fromEntries(['routes-manifest.json', 'build-manifest.json']
          .map(file => [file, safeInputHash(`frontend/.next/${file}`)])) });
      environment.E2E_ENTERPRISE_LAB_RECEIPT = path.join(output, 'enterprise-task-lab-build.json');
      environment.E2E_ENTERPRISE_LAB_OUTPUT_DIR = path.join(output, 'enterprise-task-lab');
      if (enterpriseTaskDiagnostic) environment.E2E_ENTERPRISE_LAB_DIAGNOSTIC = 'true';
      mkdirSync(environment.E2E_ENTERPRISE_LAB_OUTPUT_DIR, { mode: 0o700 });
      writeFileSync(environment.E2E_ENTERPRISE_LAB_RECEIPT, JSON.stringify(receipt, null, 2), { flag: 'wx', mode: 0o600 });
    }
    web = launch('frontend', process.execPath, frontendStartArguments(next, webPort), frontend, environment);
    await waitReady(`${webUrl}/login`, web);
    const excludedMail = runtime ? await verifyExcludedMail({ apiUrl, webUrl, administratorToken: runtimeAdministratorToken,
      verifyOwner: () => { assertActive(); verifyRuntime(); } }) : undefined;
    control = createServer((request, response) => {
      const actualToken = Buffer.from(request.headers.authorization ?? '');
      const expectedToken = Buffer.from(`Bearer ${manifest.token}`);
      try {
        if (request.method !== 'POST' || request.url !== '/verify' || !ready || !isAlive(web) || (!ciCompose && !isAlive(api))
            || actualToken.length !== expectedToken.length || !timingSafeEqual(actualToken, expectedToken)) throw fail('owner is unavailable.');
        verifyRuntime();
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ ready: true, runId, databaseId: manifest.databaseId }));
      } catch { response.writeHead(403); response.end('{"ready":false}'); }
    });
    await new Promise(resolve => control.listen(0, '127.0.0.1', resolve));
    Object.assign(manifest, { apiUrl, webUrl, controlUrl: `http://127.0.0.1:${control.address().port}/verify` });
    writeFileSync(manifestFile, JSON.stringify(manifest), { flag: 'wx', mode: 0o600 });
    ready = true;
    console.log(`Running Playwright on the owned disposable runtime (${runId}).`);
    const inventoryPath = ciCompose ? '/tmp/e2e-inventory.json' : path.join(output, 'inventory.json');
    const reportPath = ciCompose ? '/tmp/e2e-results.json' : path.join(output, 'results.json');
    const selection = testArguments.filter((arg, index, args) => !arg.startsWith('--reporter=') && arg !== '--reporter' && args[index - 1] !== '--reporter');
    await run('discovery', process.execPath, [require.resolve('@playwright/test/cli'), 'test', ...discoveryArguments(selection, fullInventory)], frontend,
      { ...environment, ...testAccountEnvironment, PLAYWRIGHT_JSON_OUTPUT_FILE: inventoryPath });
    let executionFailure;
    let localResult;
    try {
      await run('playwright', process.execPath, [require.resolve('@playwright/test/cli'), 'test', ...selection,
        `--reporter=${ciCompose ? 'blob,line,json' : 'line,json'}`], frontend,
      { ...environment, ...testAccountEnvironment, PLAYWRIGHT_JSON_OUTPUT_FILE: reportPath });
    } catch (error) { executionFailure = error; }
    // 취소가 playwright 를 죽였으면 결과 파일이 없거나 반쯤 쓰였다. 읽기 전에 취소로 끝내야 사유가 결과 파일 오류에 가려지지 않는다.
    assertActive();
    assertLabInputsUnchanged();
    // CI invokes the same result contract explicitly in its required step.
    if (!ciCompose) {
      const inventory = JSON.parse(readFileSync(inventoryPath, 'utf8'));
      const report = JSON.parse(readFileSync(reportPath, 'utf8'));
      const result = validateLocalRun(report, inventory, { representativeSpecs: runtimeSpecs ?? bundle?.specs });
      console.log(`E2E result: ${result.summary?.expected ?? 0} expected, ${result.summary?.skipped ?? 0} platform skips, ${result.summary?.flaky ?? 0} flaky.`);
      if (result.errors.length) throw fail(`result contract failed: ${result.errors.join('; ')}`);
      if (runtime) {
        verifyRuntimeTestOutcomes(runtimeMode, report);
        if (JSON.stringify(reusableRuntimeProject(root, runtimeMode)) !== JSON.stringify(runtimeProject)) {
          throw fail('generated project provenance changed during runtime verification.');
        }
        runtimeReceipt = { schemaVersion: 1, result: 'passed', scenario: runtimeMode,
          runtime: 'owned-disposable-postgresql-17', runId, project: runtimeProject,
          testsPassed: result.summary.expected, tests: runtimeTestCases(runtimeMode), excludedMail };
      }
      localResult = result;
    }
    if (executionFailure) throw executionFailure;
    if (bundle && vendorRuntime) writeRepresentativeReport(root, { vendor, engineId: vendorRuntime.id, image: vendorRuntime.engine.image, specs: bundle.specs, summary: localResult.summary });
  } finally {
    console.log(`E2E evidence: ${path.relative(root, output).replaceAll('\\', '/')}`);
    ready = false;
    await runCleanupSteps([
      () => { if (existsSync(manifestFile)) unlinkSync(manifestFile); },
      async () => { if (control) await new Promise(resolve => control.close(resolve)); },
      () => Promise.all([...children].map(stopChild)),
      () => abortCleanup,
      () => {
        if (cleanUpVendorDatabase) cleanUpVendorDatabase();
        else if (ownedDatabase) { assertOwnedDatabase(inspect(manifest.databaseId), manifest); docker(['stop', manifest.databaseId]); }
      },
      stopListening,
    ]);
  }
  if (runtimeReceipt) {
    const receiptPath = runtimeReceiptPath(root);
    mkdirSync(path.dirname(receiptPath), { recursive: true });
    writeFileSync(receiptPath, `${JSON.stringify(runtimeReceipt, null, 2)}\n`, { flag: 'wx' });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message?.startsWith('Isolated E2E:') ? error.message : 'Isolated E2E failed; inspect private run evidence.'); process.exitCode = 1; });
}
