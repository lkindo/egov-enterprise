import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, openSync, closeSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import net from 'node:net';
import { hasPageResponse } from '../test/load-tests/response-contracts.mjs';
import { detectGeneratedComposition } from './composer-modules.mjs';
import { rehearsesAuthorizationContract } from './run-isolated-e2e.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (process.argv.slice(2).some(arg => arg !== '--recovery-only')) throw new Error('Unknown isolated drill option');
const recoveryOnly = process.argv.includes('--recovery-only');
const output = path.join(root, 'build/readiness-followups');
mkdirSync(output, { recursive: true });
const classpath = readFileSync(path.join(output, 'runtime-classpath.txt'), 'utf8').trim();
const username = process.env.TEST_USERNAME;
const password = process.env.TEST_PASSWORD;
if (!username || !password) throw new Error('Supply disposable seed credentials through TEST_USERNAME/TEST_PASSWORD');
// V1_0 기준선 번들로 시작하는 생성물에는 리허설의 target 2.99 가 없다 — 격리 E2E 실행기와 같은 판정으로 고르고, DB 를 띄우기 전에 정한다.
const rehearsal = rehearsesAuthorizationContract(root);
// 혼합 부하(test/load-tests/scenarios/mixed-workload.js)는 대시보드와 일정 API 를 부른다 — 그 기능을 뺀 생성물에서는 k6 기준을 넘을 수 없으니
// 아무것도 띄우기 전에 멈추고, 회복 단계만 재현하는 --recovery-only 로 안내한다.
const composition = detectGeneratedComposition(root);
const missingFeatures = composition.projection ? ['dashboard', 'schedule'].filter(domain => !composition.domains.includes(domain)) : [];
if (!recoveryOnly && missingFeatures.length) {
  throw new Error(`This composition has no ${missingFeatures.join(' or ')} feature for the mixed workload; rerun with --recovery-only`);
}
const name = `egov-readiness-${randomBytes(6).toString('hex')}`;
const label = 'readiness-followups';
const databaseName = 'authz_e2e_readiness';
const dbPassword = randomBytes(24).toString('hex');
const java = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java') : 'java';
const k6 = process.env.K6_BINARY || 'k6';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
let api;
let apiOrigin;
let dbCreated = false;
let dbPaused = false;
let locker;

function docker(args, extra = {}) {
  return execFileSync('docker', args, { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000, ...extra });
}
function assertOwned() {
  const actual = docker(['inspect', '--format', '{{index .Config.Labels "egov.task"}}', name]).trim();
  if (actual !== label) throw new Error('Disposable database ownership mismatch');
}
function sql(statement) {
  assertOwned();
  return docker(['exec', name, 'psql', '-U', 'drill', '-d', databaseName, '-At', '-v', 'ON_ERROR_STOP=1', '-c', statement]).trim();
}
async function waitUntil(predicate, timeout = 60000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try { if (await predicate()) return; } catch { /* retry transient startup/recovery errors */ }
    await pause(250);
  }
  throw new Error('Disposable runtime readiness deadline exceeded');
}
// 고정 포트는 다른 주소(0.0.0.0)에 묶인 서비스와 겹쳐도 127.0.0.1 바인드가 통과해, 그 서비스의 health 200 을 이 API 로 읽는다.
// 운영체제가 고른 빈 포트를 쓴다.
async function freeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', () => reject(new Error('No free loopback port for the disposable API')));
    server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
}
async function stopApi() {
  if (!api || api.exitCode !== null) return;
  const ended = new Promise(resolve => api.once('exit', resolve));
  api.kill();
  await Promise.race([ended, pause(10000)]);
  if (api.exitCode === null) { api.kill('SIGKILL'); await ended; }
}
function runK6(scenario) {
  return new Promise((resolve, reject) => {
    const log = openSync(path.join(output, `mixed-${scenario}.log`), 'w');
    const child = spawn(k6, ['run', 'test/load-tests/scenarios/mixed-workload.js'], {
      cwd: root, windowsHide: true,
      env: { ...process.env, BASE_URL: apiOrigin, K6_SCENARIO: scenario,
        NO_PROXY: '127.0.0.1,localhost',
        K6_SUMMARY_PATH: `build/readiness-followups/mixed-${scenario}.json` },
      stdio: ['ignore', log, log],
    });
    closeSync(log);
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error('Mixed workload threshold failed')));
  });
}

try {
  const apiPort = await freeLoopbackPort();
  apiOrigin = `http://127.0.0.1:${apiPort}`;
  docker(['run', '-d', '--rm', '--name', name, '--label', `egov.task=${label}`, '-p', '127.0.0.1::5432',
    '-e', 'POSTGRES_PASSWORD', '-e', 'POSTGRES_USER=drill', '-e', `POSTGRES_DB=${databaseName}`, 'postgres:17-alpine'],
  { env: { ...process.env, POSTGRES_PASSWORD: dbPassword } });
  dbCreated = true;
  await waitUntil(() => { docker(['exec', name, 'pg_isready', '-U', 'drill', '-d', databaseName]); return true; });
  const port = JSON.parse(docker(['inspect', '--format', '{{json .NetworkSettings.Ports}}', name]))['5432/tcp'][0].HostPort;
  const args = path.join(output, 'readiness-java.args');
  // 메인 클래스를 '\n' 바로 뒤에 붙여 쓰지 않는다 — rename-project.ps1 은 식별자 문자 바로 뒤의 구명칭을 바꾸지 않는다.
  const mainClass = 'nuri.ApiServerApplication';
  writeFileSync(args, `-cp\n"${classpath.replaceAll('\\', '/')}"\n${mainClass}\n`);
  const inheritedEnvironment = Object.fromEntries(Object.entries(process.env)
    .filter(([key]) => !/^(SPRING_|DB_|NURI_|GLOBALS_|JWT_|ALGORITHM_|MAIL_|SMS_|MANAGEMENT_)/i.test(key)));
  const environment = {
    ...inheritedEnvironment, DB_URL: `jdbc:postgresql://127.0.0.1:${port}/${databaseName}?socketTimeout=3&connectTimeout=3&ApplicationName=readiness-api`,
    DB_USERNAME: 'drill', DB_PASSWORD: dbPassword, SPRING_PROFILES_ACTIVE: 'e2e', SERVER_ADDRESS: '127.0.0.1', SERVER_PORT: String(apiPort),
    ALGORITHM_KEY: randomBytes(24).toString('hex'),
    NURI_LOG_RETENTION_ENABLED: 'false', NURI_ATTACHMENT_INTEGRITY_ENABLED: 'false',
    // 생성물은 게시판·설문·홍보가 빠진 구성일 수 있다 — 새 DB 에서는 할 일이 없는 e2e 프로필의 기존 데이터 정리를 끈다(격리 E2E 실행기와 같은 판정).
    ...(rehearsal ? { NURI_AUTHORIZATION_ISOLATED_CUTOVER: 'true', NURI_AUTHORIZATION_DISPOSABLE_DATABASE_ACK: 'CONFIRMED_DISPOSABLE_AUTHZ_DATABASE' }
      : { NURI_E2E_CLEANUP_EXISTING_DATA: 'false' }),
    GLOBALS_FILE_STOREPATH: path.join(output, 'runtime-uploads'),
    // 풀은 application.yml 이 여는 DB_POOL_* 자리로 조정한다. SPRING_DATASOURCE_HIKARI_CONNECTION_TIMEOUT 처럼 Spring 키를 환경 변수로 덮으면
    // 그 이름이 hikari.connection.* 으로 풀려 바인딩 중에 풀이 먼저 열리고, 기동이 'pool is sealed' 로 멈춘다.
    DB_POOL_CONNECTION_TIMEOUT_MS: '1000',
  };
  async function startApi(poolSize) {
    const log = openSync(path.join(output, `readiness-api-pool-${poolSize}.log`), 'w');
    api = spawn(java, [`@${args}`], { cwd: root, windowsHide: true,
      env: { ...environment, DB_POOL_MAX_SIZE: String(poolSize), DB_POOL_MIN_IDLE: String(poolSize) },
      stdio: ['ignore', log, log] });
    closeSync(log);
    await waitUntil(async () => {
      if (api.exitCode !== null) throw new Error('Disposable API exited');
      return (await fetch(`${apiOrigin}/actuator/health`, { signal: AbortSignal.timeout(2000) })).ok;
    }, 120000);
  }
  if (!recoveryOnly) {
    await startApi(10);
    console.log('Disposable API ready; running mixed smoke workload');
    await runK6('smoke');
    console.log('Mixed smoke passed; running 100 VU workload');
    await runK6('users-100');
    await stopApi();
  }
  console.log('Verifying pool exhaustion and database recovery');
  await startApi(2);
  // 합성 일정은 혼합 부하만 만든다 — 회복 단계만 재현하는 실행은 일정 기능이 없는 구성에서도 돌도록 일정 표를 읽지 않는다.
  const leftovers = recoveryOnly ? null : Number(sql("SELECT count(*) FROM tb_schdl_info WHERE schdl_nm LIKE 'k6-%'"));
  if (leftovers !== null && leftovers !== 0) throw new Error('Synthetic schedule cleanup did not complete');
  const login = await fetch(`${apiOrigin}/api/v1/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId: username, password }), signal: AbortSignal.timeout(6000),
  });
  const token = (await login.json())?.data?.accessToken;
  if (!login.ok || typeof token !== 'string') throw new Error('Disposable authentication failed');
  async function requestUsers() {
    const started = Date.now();
    try {
      const response = await fetch(`${apiOrigin}/api/v1/admin/system/users?page=1&size=10`, {
        headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000),
      });
      // Persist only fixed diagnostic categories, never raw response headers/content.
      const status = response.status === 200 ? 200 : response.status === 503 ? 503 : response.status === 401 ? 401 : 0;
      return { status, durationMs: Date.now() - started,
        retryAfterFiveSeconds: response.headers.get('Retry-After') === '5', validPage: hasPageResponse(await response.text()) };
    } catch { return { status: 0, durationMs: Date.now() - started }; }
  }
  const control = await requestUsers();
  if (control.status !== 200 || !control.validPage) throw new Error('Recovery control request failed');
  assertOwned();
  locker = spawn('docker', ['exec', '-i', name, 'psql', '-U', 'drill', '-d', databaseName, '-At', '-v', 'ON_ERROR_STOP=1'],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let lockReady = false;
  locker.stdout.on('data', chunk => { if (chunk.toString().includes('READINESS_LOCKED')) lockReady = true; });
  locker.stdin.write("BEGIN; LOCK TABLE tb_user_info IN ACCESS EXCLUSIVE MODE; SELECT 'READINESS_LOCKED';\n");
  await waitUntil(() => lockReady, 10000);
  const blocked = [requestUsers(), requestUsers()];
  await waitUntil(() => Number(sql("SELECT count(*) FROM pg_stat_activity WHERE application_name='readiness-api' AND wait_event_type='Lock'")) >= 2, 5000);
  const exhausted = await requestUsers();
  if (exhausted.status !== 503 || !exhausted.retryAfterFiveSeconds || exhausted.durationMs > 6000) throw new Error('Pool exhaustion did not return retryable 503 within the HTTP budget');
  locker.stdin.end('ROLLBACK;\n');
  await new Promise(resolve => locker.once('exit', resolve));
  locker = null;
  await Promise.all(blocked);
  await waitUntil(async () => (await requestUsers()).status === 200, 15000);
  const poolRecovered = await requestUsers();
  assertOwned(); docker(['pause', name]); dbPaused = true;
  const unavailable = await requestUsers();
  assertOwned(); docker(['unpause', name]); dbPaused = false;
  if (unavailable.status !== 503 || !unavailable.retryAfterFiveSeconds || unavailable.durationMs > 9000) throw new Error('Database interruption did not return retryable 503 within the client budget');
  await waitUntil(async () => (await requestUsers()).status === 200, 20000);
  const databaseRecovered = await requestUsers();
  if (!poolRecovered.validPage || !databaseRecovered.validPage) throw new Error('Recovered response contract failed');
  writeFileSync(path.join(output, 'resilience-summary.json'), JSON.stringify({
    isolated: true, mixedWorkloadRan: !recoveryOnly, poolSize: 2, exhausted, poolRecovered, unavailable, databaseRecovered, syntheticSchedulesRemaining: leftovers,
  }, null, 2));
  console.log(`Pool and database recovery checks passed${recoveryOnly ? '' : '; synthetic schedules remaining: 0'}`);
} catch {
  console.error('Isolated readiness drill failed; inspect bounded local evidence files.');
  writeFileSync(path.join(output, 'readiness-failure.json'), JSON.stringify({ outcome: 'FAILED' }));
  process.exitCode = 1;
} finally {
  if (locker) { locker.stdin.end('ROLLBACK;\n'); locker.kill(); }
  if (dbCreated) {
    if (dbPaused) { assertOwned(); docker(['unpause', name]); }
    await stopApi();
    assertOwned(); docker(['stop', name]);
  }
}
