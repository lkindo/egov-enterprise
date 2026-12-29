#!/usr/bin/env node
/**
 * 도메인별 상세 매뉴얼 격리 캡처 러너(제품 도구).
 *
 * 일회성 PostgreSQL 17(--tmpfs) + 백엔드 bootJar(SPRING_PROFILES_ACTIVE=e2e) +
 * Next.js 프로덕션 서버 + loopback /verify 통제 서버를 한 번만 기동하고,
 * assertIsolatedTarget() 통과 후에만 `scripts/manual-captures/<moduleId>.mjs` 플러그인들을
 * 순차 실행해 합성 한국어 데이터를 시드·로그인·캡처한다.
 *
 * 결과물(`<out>/<moduleId>/*.png` + `<out>/<moduleId>/manifest.json`)에는 쿠키·토큰·trace·비디오를 저장하지 않는다.
 *
 * 사용:
 *   node scripts/manual-capture.mjs [--module all|core|survey|core,survey] [--out build/manual/captures]
 */
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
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
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  assertIsolatedTarget,
  assertOwnedDatabase,
  rehearsesAuthorizationContract,
} from './e2e-isolation.mjs';
import { ensureQueued } from './heavy-run-queue.mjs';
import {
  SAFE_MODULE_ID_RE,
  VIEWPORT,
  assertContained,
  fail,
  pause,
  readJsonIfPresent,
} from './manual-captures/_shared.mjs';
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
const CAPTURES_PLUGIN_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'manual-captures');
const DEFAULT_OUT_REL = 'build/manual/captures';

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

function discoverCaptureModules(pluginDir = CAPTURES_PLUGIN_DIR) {
  let entries;
  try {
    entries = readdirSync(pluginDir, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
  return entries
    .filter((entry) => entry.isFile() && !entry.name.startsWith('_') && entry.name.endsWith('.mjs'))
    .map((entry) => entry.name.slice(0, -'.mjs'.length))
    .filter((id) => SAFE_MODULE_ID_RE.test(id))
    .sort((a, b) => {
      if (a === 'core') return -1;
      if (b === 'core') return 1;
      return a.localeCompare(b);
    });
}

function parseCliArgs(argv) {
  let root = DEFAULT_ROOT;
  let moduleSpec = 'all';
  let outDir = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--module') moduleSpec = argv[++i] ?? '';
    else if (arg.startsWith('--module=')) moduleSpec = arg.slice('--module='.length);
    else if (arg === '--out') outDir = argv[++i] ?? '';
    else if (arg.startsWith('--out=')) outDir = arg.slice('--out='.length);
    else if (arg === '--root') root = argv[++i] ?? '';
    else throw fail(`알 수 없는 인자: ${arg}`);
  }
  const available = discoverCaptureModules();
  if (available.length === 0) {
    throw fail('사용 가능한 캡처 모듈 플러그인이 없습니다(scripts/manual-captures/).');
  }
  const trimmedSpec = String(moduleSpec).trim();
  const isAll = trimmedSpec === '' || trimmedSpec === 'all';
  let modules;
  if (isAll) {
    modules = [...available];
  } else {
    const rawIds = trimmedSpec.split(',').map((s) => s.trim());
    if (rawIds.some((id) => !id)) {
      throw fail(`--module 인자에 빈 모듈 ID가 있습니다: ${moduleSpec}`);
    }
    const seen = new Set();
    modules = [];
    for (const id of rawIds) {
      if (!SAFE_MODULE_ID_RE.test(id)) {
        throw fail(`유효하지 않은 모듈 ID 입니다: ${id}`);
      }
      if (seen.has(id)) {
        throw fail(`중복된 모듈 ID 입니다: ${id}`);
      }
      if (!available.includes(id)) {
        throw fail(`지원하지 않는 캡처 모듈입니다: ${id} (가능: ${available.join(', ')})`);
      }
      seen.add(id);
      modules.push(id);
    }
  }
  const resolvedRoot = path.resolve(root);
  const resolvedOutDir = outDir ? path.resolve(outDir) : path.join(resolvedRoot, DEFAULT_OUT_REL);
  assertContained(path.join(resolvedRoot, 'build'), resolvedOutDir, '--out 출력 경로');
  return {
    root: resolvedRoot,
    modules,
    isAll,
    outDir: resolvedOutDir,
  };
}

function assertCaptureSupported(projectRoot, requestedModules, isAll) {
  const lock = readJsonIfPresent(path.join(projectRoot, 'reusable-base-lock.json'));
  if (!lock) return requestedModules;
  if (lock.vendorProjection?.vendor) {
    throw fail(`벤더 생성 프로젝트(${lock.vendorProjection.vendor})는 격리 PostgreSQL 캡처 러너를 지원하지 않습니다.`);
  }
  const domains = lock.composition?.resolvedDomains;
  if (!Array.isArray(domains)) return requestedModules;
  const isInstalled = (id) => id === 'core' || domains.includes(id);
  if (isAll) {
    const filtered = requestedModules.filter(isInstalled);
    if (filtered.length === 0) {
      throw fail('이 프로젝트 구성에서 캡처 가능한 매뉴얼 모듈이 없습니다.');
    }
    return filtered;
  }
  for (const id of requestedModules) {
    if (!isInstalled(id)) {
      throw fail(`이 프로젝트 구성에 '${id}' 기능이 포함돼 있지 않습니다.`);
    }
  }
  return requestedModules;
}

async function main(argv = process.argv.slice(2)) {
  const args = parseCliArgs(argv);
  const { root, outDir } = args;
  const targetModules = assertCaptureSupported(root, args.modules, args.isAll);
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
    console.log(`[manual-capture] 대상 모듈: ${targetModules.join(', ')}`);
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
    console.log('[manual-capture] 격리 소유 검증 통과 — 모듈별 캡처 시작');

    const { TEST_CREDENTIALS } = await import('../frontend/e2e/synthetic-test-credentials.mjs');
    const playwrightPkg = feRequire('@playwright/test');
    const playwrightVersion = feRequire('@playwright/test/package.json').version;
    const commit = currentCommitSha(root);
    const osLabel = `${os.platform()}-${os.release()}-${os.arch()}`;
    let totalShots = 0;

    const { nameDemoUser } = await import('./manual-captures/_shared.mjs');
    await nameDemoUser(apiUrl, TEST_CREDENTIALS);
    // 언어를 지정하지 않으면 날짜 입력 칸이 미국식(mm/dd/yyyy)으로 그려진다.
    const chromium = { launch: (options) => playwrightPkg.chromium.launch({ ...options, args: ['--lang=ko-KR'] }) };
    const failures = [];
    for (const modId of targetModules) {
      assertActive();
      try {
        const modStartedAt = Date.now();
        const pluginPath = path.join(CAPTURES_PLUGIN_DIR, `${modId}.mjs`);
        const plugin = await import(pathToFileURL(pluginPath).href);
        if (plugin.moduleId !== modId || typeof plugin.run !== 'function') {
          throw fail(`캡처 플러그인 인터페이스가 유효하지 않습니다: ${modId}`);
        }
        const stagingDir = path.join(workDir, 'staged-captures', modId);
        mkdirSync(stagingDir, { recursive: true, mode: 0o700 });
        console.log(`[manual-capture] 모듈 캡처 시작: ${modId}`);

        const { manifestShots, browserVersion } = await plugin.run({
          apiUrl,
          webUrl,
          chromium,
          credentials: TEST_CREDENTIALS,
          shotsDir: stagingDir,
        });

        const modElapsedMs = Date.now() - modStartedAt;
        const captureManifest = {
          schemaVersion: 1,
          moduleId: modId,
          commit,
          capturedAt: new Date().toISOString(),
          elapsedMs: modElapsedMs,
          playwrightVersion,
          chromiumVersion: browserVersion,
          os: osLabel,
          viewport: VIEWPORT,
          deviceScaleFactor: 1,
          locale: 'ko-KR',
          timezoneId: 'Asia/Seoul',
          shotCount: manifestShots.length,
          shots: manifestShots,
        };
        writeFileSync(path.join(stagingDir, 'manifest.json'), `${JSON.stringify(captureManifest, null, 2)}\n`, 'utf8');

        // 해당 모듈 모든 장과 manifest 작성이 끝난 뒤에만 기존 <out>/<modId> 를 교체한다.
        const moduleOutDir = assertContained(path.join(root, 'build'), path.join(outDir, modId), `--out/${modId} 출력 경로`);
        rmSync(moduleOutDir, { recursive: true, force: true });
        mkdirSync(moduleOutDir, { recursive: true });
        for (const shot of manifestShots) {
          copyFileSync(path.join(stagingDir, shot.file), path.join(moduleOutDir, shot.file));
        }
        copyFileSync(path.join(stagingDir, 'manifest.json'), path.join(moduleOutDir, 'manifest.json'));
        totalShots += manifestShots.length;
        console.log(`[manual-capture] 모듈 완료: ${modId} ${manifestShots.length}장 (${Math.round(modElapsedMs / 1000)}초) -> ${path.relative(root, moduleOutDir).replaceAll('\\', '/')}`);
      } catch (error) {
        // 한 기능의 실패로 앞의 빌드를 버리지 않도록 나머지를 마저 찍고 끝에 모아 알린다.
        failures.push(`${modId}: ${error.message}`);
        console.error(`[manual-capture] 모듈 실패: ${modId} — ${error.message}`);
      }
    }
    if (failures.length > 0) throw fail(`찍지 못한 기능 ${failures.length}개\n${failures.join('\n')}`);

    const elapsedMs = Date.now() - startedAt;
    console.log(`[manual-capture] 전체 완료: ${targetModules.length}개 모듈 · ${totalShots}장 (${Math.round(elapsedMs / 1000)}초)`);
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
    assertCaptureSupported(preflightArgs.root, preflightArgs.modules, preflightArgs.isAll);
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
