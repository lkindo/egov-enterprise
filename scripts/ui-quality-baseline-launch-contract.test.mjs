import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { createBaselineBuildAttestation } from './ui-quality-baseline-build.mjs';
import {
  stableJson,
} from '../frontend/scripts/ui-quality-baseline-core.mjs';
import {
  BASELINE_LAUNCH_RUNTIME_DIRECTORY,
  createBaselineComposeSpecification,
  createClosedBaselineRunnerEnvironment,
  defaultBaselineRuntimeRoot,
  launchAttestedBaseline,
  ownerPrivateDirectory,
  parseBaselineLaunchArguments,
  recoverAttestedBaseline,
  verifyBaselineAuthenticationTarget,
} from './ui-quality-baseline-launch.mjs';
import { authenticateBaseline } from '../frontend/scripts/ui-quality-baseline-auth.mjs';
import { TEST_CREDENTIALS } from '../frontend/e2e/synthetic-test-credentials.mjs';

const BUILD_SHA = 'a'.repeat(40);
const BUILD_INPUT_TREE_HASH = 'b'.repeat(64);
const COMMIT_TREE_ID = 'c'.repeat(40);
const API_IMAGE_ID = `sha256:${'d'.repeat(64)}`;
const FRONTEND_IMAGE_ID = `sha256:${'e'.repeat(64)}`;
const API_CONTAINER_ID = '1'.repeat(64);
const FRONTEND_CONTAINER_ID = '2'.repeat(64);
const RUN_SUFFIX = '11'.repeat(16);
const PROJECT = `egov-uiux-baseline-r13-${RUN_SUFFIX}`;
const NETWORK = `${PROJECT}-net`;
const API_CONTAINER = `${PROJECT}-api`;
const FRONTEND_CONTAINER = `${PROJECT}-frontend`;
const WEB_PORT = 31_013;
const API_PORT = 18_091;
const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const externalAttestationPath = path.join(
  path.parse(repositoryRoot).root,
  'outside',
  'attestation.json',
);

const temporaryRoots = [];
test.afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    rmSync(root, { force: true, recursive: true });
  }
});

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

// 실행기는 격리 E2E 실행기와 같은 판정으로 권한 전환 리허설을 고른다 — 기본 고정물은 원본의 V2 체인이다.
function createFixture({ migration = 'V2_99__seed_explicit_operation_grants.sql' } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'uiq-launch-contract-'));
  temporaryRoots.push(root);
  const repositoryRoot = path.join(root, 'repository');
  const externalRoot = path.join(root, 'external');
  const runtimeRoot = path.join(root, BASELINE_LAUNCH_RUNTIME_DIRECTORY);
  mkdirSync(repositoryRoot);
  mkdirSync(externalRoot);
  const migrations = path.join(repositoryRoot, 'api-server/src/main/resources/db/migration');
  mkdirSync(migrations, { recursive: true });
  writeFileSync(path.join(migrations, migration), '-- fixture\n');
  const attestationPath = path.join(externalRoot, 'build-attestation.json');
  const attestation = createBaselineBuildAttestation({
    buildSha: BUILD_SHA,
    buildInputTreeHash: BUILD_INPUT_TREE_HASH,
    commitTreeId: COMMIT_TREE_ID,
    apiImageId: API_IMAGE_ID,
    frontendImageId: FRONTEND_IMAGE_ID,
  });
  const attestationBytes = Buffer.from(`${stableJson(attestation)}\n`, 'utf8');
  writeFileSync(attestationPath, attestationBytes);
  return {
    repositoryRoot,
    runtimeRoot,
    attestationPath,
    attestationSha256: sha256(attestationBytes),
  };
}

function executionEnvironment() {
  return {
    PATH: 'safe-path',
    ProgramFiles: 'C:\\SyntheticProgramFiles',
    ProgramW6432: 'C:\\SyntheticProgramW6432',
    DOCKER_CONTEXT: 'baseline-closed-context',
    UI_BASELINE_DB_NAME: 'authz_e2e',
    UI_BASELINE_DB_USER: 'egov',
    UI_BASELINE_DB_PASSWORD: 'private-db-password',
    UI_BASELINE_JWT_SECRET: 'private-jwt-secret',
    UI_BASELINE_ADMIN_ID: 'private-admin-id',
    UI_BASELINE_ADMIN_SECRET: 'private-admin-secret',
    UNRELATED_PRIVATE_VALUE: 'must-not-reach-any-child',
    GITHUB_TOKEN: 'synthetic-excluded-token',
    NODE_OPTIONS: 'synthetic-excluded-node-options',
  };
}

function assertClosedWindowsSystemEnvironment(environment) {
  assert.equal(environment.ProgramFiles, 'C:\\SyntheticProgramFiles');
  assert.equal(environment.ProgramW6432, 'C:\\SyntheticProgramW6432');
  assert.equal(environment.UNRELATED_PRIVATE_VALUE, undefined);
  assert.equal(environment.GITHUB_TOKEN, undefined);
  assert.equal(environment.NODE_OPTIONS, undefined);
}

function containerProjection(role, mutation = {}) {
  const frontend = role === 'frontend';
  const privatePort = frontend ? '3000/tcp' : '8080/tcp';
  const projection = {
    Id: frontend ? FRONTEND_CONTAINER_ID : API_CONTAINER_ID,
    Name: `/${frontend ? FRONTEND_CONTAINER : API_CONTAINER}`,
    Image: frontend ? FRONTEND_IMAGE_ID : API_IMAGE_ID,
    State: {
      Running: true,
      Status: 'running',
      Health: { Status: 'healthy' },
    },
    RestartCount: 0,
    Ports: {
      [privatePort]: [{
        HostIp: '127.0.0.1',
        HostPort: String(frontend ? WEB_PORT : API_PORT),
      }],
    },
    Labels: {
      ComposeProject: PROJECT,
      ComposeService: frontend ? 'frontend' : 'api',
    },
    NetworkPresent: true,
  };
  if (mutation.path) {
    let target = projection;
    for (const segment of mutation.path.slice(0, -1)) target = target[segment];
    target[mutation.path.at(-1)] = mutation.value;
  }
  return Buffer.from(JSON.stringify(projection), 'utf8');
}

function imageProjection(role, mutation = {}) {
  const frontend = role === 'frontend';
  const projection = {
    Id: frontend ? FRONTEND_IMAGE_ID : API_IMAGE_ID,
    Labels: {
      BuildSha: BUILD_SHA,
      BuildInputTreeHash: BUILD_INPUT_TREE_HASH,
    },
  };
  if (mutation.path) {
    let target = projection;
    for (const segment of mutation.path.slice(0, -1)) target = target[segment];
    target[mutation.path.at(-1)] = mutation.value;
  }
  return Buffer.from(JSON.stringify(projection), 'utf8');
}

function fakeExecutor({ containerMutation, imageMutation, failAt } = {}) {
  const calls = [];
  const composeSnapshots = new Map();
  const execute = (invocation) => {
    calls.push(invocation);
    const { command, args } = invocation;
    const joined = [command, ...args].join(' ');
    if (failAt && joined.includes(failAt)) throw new Error('private command failure detail');

    if (command === 'git') {
      if (args.includes('--show-toplevel')) return Buffer.from(`${invocation.cwd}\n`);
      if (args.includes('HEAD^{commit}')) return Buffer.from(`${BUILD_SHA}\n`);
      if (args.includes('--format=%T')) return Buffer.from(`${COMMIT_TREE_ID}\n`);
      if (args.includes('--porcelain=v1')) return Buffer.alloc(0);
    }
    if (command === 'docker' && args[0] === 'compose') {
      if (args.includes('config')) {
        assert.equal(args[args.indexOf('--file') + 1], '-');
        assert.ok(Buffer.isBuffer(invocation.input));
        composeSnapshots.set(invocation.runtimeDescriptorPath, invocation.input.toString('utf8'));
      }
      if (args.includes('ps')) {
        const service = args.at(-1);
        return Buffer.from(`${service === 'frontend' ? FRONTEND_CONTAINER_ID : API_CONTAINER_ID}\n`);
      }
      return Buffer.alloc(0);
    }
    if (command === 'docker' && args[0] === 'inspect') {
      const id = args.at(-1);
      const role = id === FRONTEND_CONTAINER_ID ? 'frontend' : 'backend';
      return containerProjection(role, containerMutation?.[role]);
    }
    if (command === 'docker' && args[0] === 'image') {
      const id = args.at(-1);
      const role = id === FRONTEND_IMAGE_ID ? 'frontend' : 'backend';
      return imageProjection(role, imageMutation?.[role]);
    }
    if (command === process.execPath) return Buffer.alloc(0);
    throw new Error(`unexpected command in contract double: ${joined}`);
  };
  return { calls, composeSnapshots, execute };
}

function launchInput(fixture) {
  return {
    ...fixture,
    webPort: WEB_PORT,
    apiPort: API_PORT,
    environment: executionEnvironment(),
  };
}

function launchDependencies(executor) {
  return {
    executeCommand: executor.execute,
    randomBytes: () => Buffer.from(RUN_SUFFIX, 'hex'),
  };
}

function findCall(calls, predicate) {
  const call = calls.find(predicate);
  assert.ok(call, 'expected command invocation was not observed');
  return call;
}

test('compose specification binds immutable images, run-scoped names/network and loopback-only ports without secret values', () => {
  const specification = createBaselineComposeSpecification({
    projectName: PROJECT,
    networkName: NETWORK,
    apiContainerName: API_CONTAINER,
    frontendContainerName: FRONTEND_CONTAINER,
    databaseContainerName: `${PROJECT}-db`,
    apiImageId: API_IMAGE_ID,
    frontendImageId: FRONTEND_IMAGE_ID,
    webPort: WEB_PORT,
    apiPort: API_PORT,
  });
  assert.equal(specification.services.api.image, API_IMAGE_ID);
  assert.equal(specification.services.frontend.image, FRONTEND_IMAGE_ID);
  assert.equal(specification.services.api.container_name, API_CONTAINER);
  assert.equal(specification.services.frontend.container_name, FRONTEND_CONTAINER);
  assert.deepEqual(specification.services.api.ports, [`127.0.0.1:${API_PORT}:8080`]);
  assert.deepEqual(specification.services.frontend.ports, [`127.0.0.1:${WEB_PORT}:3000`]);
  assert.equal(specification.networks.baseline.name, NETWORK);
  assert.equal(
    specification.services.db.healthcheck.test[1],
    'pg_isready -h 127.0.0.1 -U "$$POSTGRES_USER" -d "$$POSTGRES_DB"',
  );
  assert.deepEqual(specification.services.frontend.healthcheck, {
    test: ['CMD-SHELL', 'wget --spider -q http://127.0.0.1:3000/login || exit 1'],
    interval: '10s', timeout: '10s', retries: 24, start_period: '20s',
  });
  assert.equal(JSON.stringify(specification).includes('private-'), false);
  assert.deepEqual(specification.services.api.environment, [
    'CORS_ALLOWED_ORIGINS',
    'JWT_ACCESS_TOKEN_VALIDITY_MS',
    'JWT_SIGNING_ACTIVE_KID',
    'JWT_SIGNING_KEYS_JSON',
    'MANAGEMENT_HEALTH_MAIL_ENABLED',
    'NURI_AUTHORIZATION_DISPOSABLE_DATABASE_ACK',
    'NURI_AUTHORIZATION_ISOLATED_CUTOVER',
    'SPRING_DATASOURCE_JDBC_URL',
    'SPRING_DATASOURCE_PASSWORD',
    'SPRING_DATASOURCE_URL',
    'SPRING_DATASOURCE_USERNAME',
    'SPRING_FLYWAY_LOCATIONS',
    'SPRING_JPA_HIBERNATE_DDL_AUTO',
    'SPRING_PROFILES_ACTIVE',
  ]);
  // e2e 정리를 끄는 생성물 명세는 그 이름 하나만 더한다.
  const optOut = createBaselineComposeSpecification({ projectName: PROJECT, networkName: NETWORK, apiContainerName: API_CONTAINER,
    frontendContainerName: FRONTEND_CONTAINER, databaseContainerName: `${PROJECT}-db`, apiImageId: API_IMAGE_ID,
    frontendImageId: FRONTEND_IMAGE_ID, webPort: WEB_PORT, apiPort: API_PORT, cleanupOptOut: true });
  const names = [...specification.services.api.environment];
  names.splice(names.indexOf('NURI_AUTHORIZATION_ISOLATED_CUTOVER') + 1, 0, 'NURI_E2E_CLEANUP_EXISTING_DATA');
  assert.deepEqual(optOut, { ...specification, services: { ...specification.services, api: { ...specification.services.api, environment: names } } });
  assert.deepEqual(specification.services.frontend.environment, [
    'ALLOW_DEV_JWT_VERIFY_KEYS',
    'BACKEND_API_URL',
    'JWT_VERIFY_KEYS_JSON',
    'NEXT_PUBLIC_API_URL',
  ]);
});

test('root package and protocol expose the exact contract-first launch and bounded recovery commands', () => {
  const rootPackage = JSON.parse(readFileSync(path.join(repositoryRoot, 'package.json'), 'utf8'));
  assert.equal(
    rootPackage.scripts['ui-quality:baseline:launch'],
    'node scripts/ui-quality-baseline-launch.mjs',
  );
  const protocol = readFileSync(
    path.join(repositoryRoot, 'docs/04-operations/ui-ux-baseline-protocol.md'),
    'utf8',
  );
  assert.match(protocol, /--backend-api-url http:\/\/api:8080\/api\/v1 --public-api-url http:\/\/api:8080\/api\/v1/u);
  assert.doesNotMatch(protocol, /--backend-api-url http:\/\/egov-uiux-r13-api:8080/u);
  assert.match(protocol, /npm run ui-quality:baseline:launch -- --attestation <absolute-outside-repository-attestation-path> --attestation-sha256 <64-lowercase-hex> --web-port <loopback-host-port> --api-port <different-loopback-host-port> --execute confirmed/u);
  assert.match(protocol, /npm run ui-quality:baseline:launch -- --recover-project egov-uiux-baseline-r13-<32-lowercase-hex> --execute confirmed/u);
  for (const name of [
    'UI_BASELINE_DB_PASSWORD',
    'UI_BASELINE_ADMIN_ID',
    'UI_BASELINE_ADMIN_SECRET',
  ]) assert.match(protocol, new RegExp(`\\b${name}\\b`, 'u'));
  // ADR-0060 2차: HMAC 서명 비밀은 걷었다 — 실행 비밀로 요구하지 않는다.
  assert.doesNotMatch(protocol, /\bUI_BASELINE_JWT_SECRET\b/u);

  const launcherSource = readFileSync(
    path.join(repositoryRoot, 'scripts/ui-quality-baseline-launch.mjs'),
    'utf8',
  );
  for (const contractPath of [
    'scripts/ui-quality-scenarios-contract.test.mjs',
    'scripts/ui-quality-baseline-runner-contract.test.mjs',
    'scripts/ui-quality-baseline-launch-contract.test.mjs',
  ]) assert.match(launcherSource, new RegExp(contractPath.replaceAll('.', '\\.'), 'u'));
  assert.doesNotMatch(launcherSource, /\bexecSync\s*\(/u);
  assert.doesNotMatch(launcherSource, /shell\s*:\s*true/u);
});

test('runner environment is a closed allowlist and does not inherit database, JWT or unrelated secrets', () => {
  const environment = createClosedBaselineRunnerEnvironment({
    sourceEnvironment: executionEnvironment(),
    attestationPath: externalAttestationPath,
    attestationSha256: 'f'.repeat(64),
    frontendContainerId: FRONTEND_CONTAINER_ID,
    backendContainerId: API_CONTAINER_ID,
    frontendBuildId: FRONTEND_IMAGE_ID,
    backendBuildId: API_IMAGE_ID,
    frontendContainerName: FRONTEND_CONTAINER,
    backendContainerName: API_CONTAINER,
    dockerProject: PROJECT,
    dockerNetwork: NETWORK,
    webOrigin: `http://127.0.0.1:${WEB_PORT}`,
    apiOrigin: `http://127.0.0.1:${API_PORT}`,
    syntheticSeedLabel: 'isolated-fixture-v1',
  });
  assert.equal(environment.UI_BASELINE_ADMIN_ID, 'private-admin-id');
  assert.equal(environment.UI_BASELINE_ADMIN_SECRET, 'private-admin-secret');
  assert.equal(environment.UI_BASELINE_DB_PASSWORD, undefined);
  assert.equal(environment.UI_BASELINE_JWT_SECRET, undefined);
  assert.equal(environment.UNRELATED_PRIVATE_VALUE, undefined);
  assert.equal(environment.UI_BASELINE_STACK_CLASSIFICATION, 'isolated-synthetic');
  assert.equal(environment.UI_BASELINE_SYNTHETIC_SEED_LABEL, 'isolated-fixture-v1');
  assert.equal(environment.NEXT_PUBLIC_API_URL, `http://127.0.0.1:${API_PORT}/api/v1`);
  assertClosedWindowsSystemEnvironment(environment);
});

test('launch runs contracts before Compose, validates exact stack, passes a closed runner env and always cleans up', () => {
  const fixture = createFixture();
  const executor = fakeExecutor();
  const result = launchAttestedBaseline(launchInput(fixture), launchDependencies(executor));

  assert.deepEqual(result, {
    status: 'completed',
    projectName: PROJECT,
    webOrigin: `http://127.0.0.1:${WEB_PORT}`,
    apiOrigin: `http://127.0.0.1:${API_PORT}`,
    cleanup: 'complete',
  });
  const contractCallIndex = executor.calls.findIndex(({ command, args }) => (
    command === process.execPath && args[0] === '--test'
  ));
  const upCallIndex = executor.calls.findIndex(({ command, args }) => (
    command === 'docker' && args.includes('up')
  ));
  assert.ok(contractCallIndex >= 0 && contractCallIndex < upCallIndex);

  const configCall = findCall(executor.calls, ({ command, args }) => (
    command === 'docker' && args.includes('config')
  ));
  const composeFile = configCall.runtimeDescriptorPath;
  const serializedCompose = executor.composeSnapshots.get(composeFile);
  assert.equal(typeof serializedCompose, 'string');
  assert.equal(
    configCall.env.SPRING_DATASOURCE_JDBC_URL,
    'jdbc:postgresql://db:5432/authz_e2e',
  );
  for (const secret of ['private-db-password', 'private-jwt-secret', 'private-admin-secret']) {
    assert.equal(serializedCompose.includes(secret), false);
  }

  const runnerCall = findCall(executor.calls, ({ command, args }) => (
    command === process.execPath
      && args.includes('frontend/scripts/ui-quality-baseline-runner.mjs')
  ));
  assert.equal(runnerCall.env.UI_BASELINE_ADMIN_SECRET, 'private-admin-secret');
  assert.equal(runnerCall.env.UI_BASELINE_DB_PASSWORD, undefined);
  assert.equal(runnerCall.env.UI_BASELINE_JWT_SECRET, undefined);
  assert.equal(runnerCall.env.UNRELATED_PRIVATE_VALUE, undefined);

  const authCall = findCall(executor.calls, ({ command, args }) => (
    command === process.execPath && args.includes('frontend/scripts/ui-quality-baseline-auth.mjs')
  ));
  assert.deepEqual(authCall.args, ['frontend/scripts/ui-quality-baseline-auth.mjs']);
  assert.equal(authCall.cwd, fixture.repositoryRoot);
  assert.deepEqual(authCall.env, runnerCall.env);
  assert.ok(executor.calls.indexOf(authCall) < executor.calls.indexOf(runnerCall));
  assert.equal(authCall.env.UI_BASELINE_DB_PASSWORD, undefined);
  assert.equal(authCall.env.E2E_ISOLATION_MANIFEST, undefined);
  assert.equal(executor.calls.some(({ args }) => args.includes('--project=setup')), false);

  const downCall = findCall(executor.calls, ({ command, args }) => (
    command === 'docker' && args.includes('down')
  ));
  assert.ok(downCall.args.includes('--volumes'));
  assert.ok(downCall.args.includes('--remove-orphans'));
  for (const dockerCall of executor.calls.filter(({ command }) => command === 'docker')) {
    assert.equal(dockerCall.env.DOCKER_CONTEXT, 'baseline-closed-context');
    assertClosedWindowsSystemEnvironment(dockerCall.env);
  }
  assert.equal(existsSync(path.dirname(composeFile)), false);
});

test('baseline startup opts into exactly the disposable authorization rehearsal and ignores ambient overrides', () => {
  for (const databaseName of [undefined, 'authz_e2e_baseline']) {
    const fixture = createFixture();
    const executor = fakeExecutor();
    const environment = { ...executionEnvironment(),
      SPRING_PROFILES_ACTIVE: 'prod,mock-security', SPRING_DATASOURCE_URL: 'jdbc:postgresql://remote/shared',
      SPRING_JPA_HIBERNATE_DDL_AUTO: 'create-drop', SPRING_FLYWAY_LOCATIONS: 'classpath:db/unsafe',
      NURI_AUTHORIZATION_ISOLATED_CUTOVER: 'false', NURI_AUTHORIZATION_DISPOSABLE_DATABASE_ACK: 'untrusted',
    };
    delete environment.UI_BASELINE_DB_NAME;
    if (databaseName) environment.UI_BASELINE_DB_NAME = databaseName;
    launchAttestedBaseline({ ...launchInput(fixture), environment }, launchDependencies(executor));
    const compose = findCall(executor.calls, ({ command, args }) => command === 'docker' && args.includes('config'));
    assert.equal(compose.env.POSTGRES_DB, databaseName ?? 'authz_e2e');
    assert.equal(compose.env.SPRING_PROFILES_ACTIVE, 'e2e');
    assert.equal(compose.env.NURI_AUTHORIZATION_ISOLATED_CUTOVER, 'true');
    assert.equal(compose.env.NURI_AUTHORIZATION_DISPOSABLE_DATABASE_ACK, 'CONFIRMED_DISPOSABLE_AUTHZ_DATABASE');
    assert.equal(compose.env.NURI_E2E_CLEANUP_EXISTING_DATA, undefined, '원본은 e2e 프로필의 기존 데이터 정리를 그대로 돈다');
    assert.equal(compose.env.SPRING_DATASOURCE_URL, `jdbc:postgresql://db:5432/${databaseName ?? 'authz_e2e'}`);
    assert.equal(compose.env.SPRING_DATASOURCE_JDBC_URL, compose.env.SPRING_DATASOURCE_URL);
    assert.equal(compose.env.SPRING_JPA_HIBERNATE_DDL_AUTO, 'validate');
    assert.equal(compose.env.SPRING_FLYWAY_LOCATIONS, 'classpath:db/migration,classpath:db/seed-dev');
  }
});

test('baseline startup of a V1_0 baseline bundle leaves the rehearsal opt-in unset, even when the ambient environment sets it, and skips the e2e cleanup', () => {
  const fixture = createFixture({ migration: 'V1_0__baseline.sql' });
  const executor = fakeExecutor();
  const environment = { ...executionEnvironment(),
    NURI_AUTHORIZATION_ISOLATED_CUTOVER: 'true', NURI_AUTHORIZATION_DISPOSABLE_DATABASE_ACK: 'CONFIRMED_DISPOSABLE_AUTHZ_DATABASE' };
  launchAttestedBaseline({ ...launchInput(fixture), environment }, launchDependencies(executor));
  const compose = findCall(executor.calls, ({ command, args }) => command === 'docker' && args.includes('config'));
  assert.equal(compose.env.SPRING_PROFILES_ACTIVE, 'e2e');
  assert.equal(compose.env.SPRING_FLYWAY_LOCATIONS, 'classpath:db/migration,classpath:db/seed-dev');
  assert.deepEqual(Object.keys(compose.env).filter(key => key.startsWith('NURI_AUTHORIZATION_')), []);
  assert.equal(compose.env.NURI_E2E_CLEANUP_EXISTING_DATA, 'false', '게시판·설문·홍보가 빠진 구성에서 정리가 기동을 멈추지 않는다');
});

test('baseline launch stops before Docker when the migration chain does not decide the rehearsal', () => {
  for (const migration of ['V2_98__expand.sql', 'R__seed_framework.sql']) {
    const fixture = createFixture({ migration });
    const executor = fakeExecutor();
    assert.throws(() => launchAttestedBaseline(launchInput(fixture), launchDependencies(executor)), /권한 전환 리허설을 켤지 정하지 못했다/u);
    assert.equal(executor.calls.some(({ command }) => command === 'docker'), false);
  }
});

test('baseline rejects non-disposable database names before creating a runtime descriptor or invoking Docker', () => {
  for (const databaseName of ['egovdb', 'shared', 'AUTHZ_E2E', 'authz_e2e_', `authz_e2e_${'a'.repeat(41)}`, 'authz_e2e_x?currentSchema=private']) {
    const fixture = createFixture();
    const executor = fakeExecutor();
    assert.throws(() => launchAttestedBaseline({ ...launchInput(fixture),
      environment: { ...executionEnvironment(), UI_BASELINE_DB_NAME: databaseName },
    }, launchDependencies(executor)), /database identity is invalid/);
    assert.equal(executor.calls.some(({ command }) => command === 'docker'), false);
    assert.equal(existsSync(fixture.runtimeRoot), false);
  }
});

test('default runtime root is the per-user cache, not the shared OS temp directory', () => {
  const root = defaultBaselineRuntimeRoot();
  assert.equal(root, path.join(homedir(), '.cache', BASELINE_LAUNCH_RUNTIME_DIRECTORY));
  assert.equal(path.resolve(root).startsWith(path.resolve(tmpdir()) + path.sep), false);
});

test('POSIX runtime root must be owned by the current user and not writable by group or others', () => {
  assert.equal(ownerPrivateDirectory({ uid: 1000, mode: 0o40700 }, 'linux', 1000), true);
  assert.equal(ownerPrivateDirectory({ uid: 1000, mode: 0o40755 }, 'linux', 1000), true);
  assert.equal(ownerPrivateDirectory({ uid: 1000, mode: 0o40770 }, 'linux', 1000), false);
  assert.equal(ownerPrivateDirectory({ uid: 1000, mode: 0o40702 }, 'linux', 1000), false);
  assert.equal(ownerPrivateDirectory({ uid: 1001, mode: 0o40700 }, 'linux', 1000), false);
  // Windows 는 POSIX 소유자·모드 비트가 없다 — 경로·심볼릭 링크·저장소 밖 검사가 그대로 지킨다.
  assert.equal(ownerPrivateDirectory({ uid: 0, mode: 0o40777 }, 'win32', undefined), true);
});

test('cleanup leaves the recovery descriptor intact when the bounded runtime directory is not empty', () => {
  const fixture = createFixture();
  const executor = fakeExecutor();
  const wrapped = {
    execute(invocation) {
      const result = executor.execute(invocation);
      if (invocation.command === 'docker' && invocation.args.includes('down')) {
        const composePath = invocation.runtimeDescriptorPath;
        writeFileSync(path.join(path.dirname(composePath), 'unexpected-entry'), 'sentinel');
      }
      return result;
    },
  };
  assert.throws(
    () => launchAttestedBaseline(launchInput(fixture), launchDependencies(wrapped)),
    /cleanup failed/,
  );
  assert.equal(
    existsSync(path.join(fixture.runtimeRoot, PROJECT, 'compose.json')),
    true,
  );
});

const hostileContainerCases = [
  ['wrong full container ID', { path: ['Id'], value: '3'.repeat(64) }, /container identity/],
  ['wrong image binding', { path: ['Image'], value: `sha256:${'9'.repeat(64)}` }, /image binding/],
  ['wrong published port', { path: ['Ports', '3000/tcp', 0, 'HostPort'], value: '39999' }, /port binding/],
  ['wrong project label', { path: ['Labels', 'ComposeProject'], value: `${PROJECT}-other` }, /stack provenance/],
  ['wrong service label', { path: ['Labels', 'ComposeService'], value: 'api' }, /stack provenance/],
  ['wrong network membership', { path: ['NetworkPresent'], value: false }, /stack provenance/],
  ['unhealthy container', { path: ['State', 'Health', 'Status'], value: 'unhealthy' }, /runtime state/],
  ['restarted container', { path: ['RestartCount'], value: 1 }, /runtime state/],
];

for (const [name, mutation, expected] of hostileContainerCases) {
  test(`launch rejects ${name} and still tears the project down`, () => {
    const fixture = createFixture();
    const executor = fakeExecutor({ containerMutation: { frontend: mutation } });
    assert.throws(
      () => launchAttestedBaseline(launchInput(fixture), launchDependencies(executor)),
      expected,
    );
    assert.ok(executor.calls.some(({ command, args }) => command === 'docker' && args.includes('down')));
    assert.equal(executor.calls.some(({ command, args }) => (
      command === process.execPath
        && args.includes('frontend/scripts/ui-quality-baseline-runner.mjs')
    )), false);
  });
}

test('launch rejects image provenance mismatch', () => {
  const fixture = createFixture();
  const executor = fakeExecutor({
    imageMutation: {
      frontend: { path: ['Labels', 'BuildSha'], value: '9'.repeat(40) },
    },
  });
  assert.throws(
    () => launchAttestedBaseline(launchInput(fixture), launchDependencies(executor)),
    /build provenance/,
  );
  assert.ok(executor.calls.some(({ command, args }) => command === 'docker' && args.includes('down')));
});

test('missing attestation fails before any Docker command', () => {
  const fixture = createFixture();
  rmSync(fixture.attestationPath);
  const executor = fakeExecutor();
  assert.throws(
    () => launchAttestedBaseline(launchInput(fixture), launchDependencies(executor)),
    /attestation file is invalid/,
  );
  assert.equal(executor.calls.some(({ command }) => command === 'docker'), false);
});

test('Compose command failure is redacted and cleanup is attempted', () => {
  const fixture = createFixture();
  const executor = fakeExecutor({ failAt: 'up --detach' });
  assert.throws(
    () => launchAttestedBaseline(launchInput(fixture), launchDependencies(executor)),
    (error) => {
      assert.match(error.message, /baseline Compose up failed/);
      assert.equal(error.message.includes('private command failure detail'), false);
      return true;
    },
  );
  assert.ok(executor.calls.some(({ command, args }) => command === 'docker' && args.includes('down')));
});

for (const migration of ['V2_99__seed_explicit_operation_grants.sql', 'V1_0__baseline.sql']) test(`runner failure is redacted, cleanup failure leaves a bounded recovery file, and recovery removes it (${migration})`, () => {
  const fixture = createFixture({ migration });
  let failRunner = true;
  let failDown = true;
  const executor = fakeExecutor();
  const wrapped = {
    calls: executor.calls,
    execute(invocation) {
      if (invocation.command === process.execPath
        && invocation.args.includes('frontend/scripts/ui-quality-baseline-runner.mjs')
        && failRunner) throw new Error('private runner failure detail');
      if (invocation.command === 'docker' && invocation.args.includes('down') && failDown) {
        throw new Error('private cleanup failure detail');
      }
      return executor.execute(invocation);
    },
  };
  assert.throws(
    () => launchAttestedBaseline(launchInput(fixture), launchDependencies(wrapped)),
    (error) => {
      assert.match(error.message, /cleanup failed/);
      assert.equal(error.message.includes('private'), false);
      assert.match(error.message, new RegExp(PROJECT));
      return true;
    },
  );
  const composePath = path.join(fixture.runtimeRoot, PROJECT, 'compose.json');
  // 남은 복구 파일을 바로 읽는다 — 없으면 ENOENT 로 실패한다(확인한 뒤 같은 경로를 다시 열지 않는다).
  const serialized = readFileSync(composePath, 'utf8');
  assert.equal(serialized.includes('private-'), false);
  assert.equal(serialized.includes('NURI_E2E_CLEANUP_EXISTING_DATA'), migration.startsWith('V1_0'), 'only the generated bundle names the cleanup opt-out');

  failRunner = false;
  failDown = false;
  // 정본 두 형태 밖의 이름을 더한 descriptor 는 Docker 에 닿기 전에 거부한다.
  const recoveryInput = { repositoryRoot: fixture.repositoryRoot, runtimeRoot: fixture.runtimeRoot, projectName: PROJECT, environment: executionEnvironment() };
  writeFileSync(composePath, serialized.replace('"SPRING_DATASOURCE_JDBC_URL"', '"NURI_UNEXPECTED","SPRING_DATASOURCE_JDBC_URL"'));
  const callsBeforeTamper = executor.calls.length;
  assert.throws(() => recoverAttestedBaseline(recoveryInput, { executeCommand: wrapped.execute }), /Compose descriptor is invalid/);
  assert.equal(executor.calls.length, callsBeforeTamper);
  writeFileSync(composePath, serialized);
  const recovery = recoverAttestedBaseline({
    repositoryRoot: fixture.repositoryRoot,
    runtimeRoot: fixture.runtimeRoot,
    projectName: PROJECT,
    environment: executionEnvironment(),
  }, { executeCommand: wrapped.execute });
  assert.deepEqual(recovery, { status: 'recovered', projectName: PROJECT, cleanup: 'complete' });
  const recoveryCall = executor.calls.at(-1);
  assert.equal(recoveryCall.command, 'docker');
  assert.ok(recoveryCall.args.includes('down'));
  assertClosedWindowsSystemEnvironment(recoveryCall.env);
  assert.equal(existsSync(path.dirname(composePath)), false);
});

test('CLI parser requires exact launch/recovery arguments and rejects injection-shaped ports/projects', () => {
  assert.deepEqual(parseBaselineLaunchArguments([
    '--attestation', externalAttestationPath,
    '--attestation-sha256', 'f'.repeat(64),
    '--web-port', String(WEB_PORT),
    '--api-port', String(API_PORT),
    '--execute', 'confirmed',
  ], { repositoryRoot }), {
    mode: 'launch',
    repositoryRoot,
    attestationPath: externalAttestationPath,
    attestationSha256: 'f'.repeat(64),
    webPort: WEB_PORT,
    apiPort: API_PORT,
  });
  assert.deepEqual(parseBaselineLaunchArguments([
    '--recover-project', PROJECT,
    '--execute', 'confirmed',
  ], { repositoryRoot }), {
    mode: 'recover',
    repositoryRoot,
    projectName: PROJECT,
  });
  assert.throws(() => parseBaselineLaunchArguments([
    '--attestation', externalAttestationPath,
    '--attestation-sha256', 'f'.repeat(64),
    '--web-port', `${WEB_PORT};docker rm -f victim`,
    '--api-port', String(API_PORT),
    '--execute', 'confirmed',
  ], { repositoryRoot }), /arguments are invalid/);
  assert.throws(() => parseBaselineLaunchArguments([
    '--recover-project', `${PROJECT};docker rm -f victim`,
    '--execute', 'confirmed',
  ], { repositoryRoot }), /arguments are invalid/);
});

function authenticationEnvironment(fixture) {
  return createClosedBaselineRunnerEnvironment({
    sourceEnvironment: executionEnvironment(),
    attestationPath: fixture.attestationPath,
    attestationSha256: fixture.attestationSha256,
    frontendContainerId: FRONTEND_CONTAINER_ID, backendContainerId: API_CONTAINER_ID,
    frontendBuildId: FRONTEND_IMAGE_ID, backendBuildId: API_IMAGE_ID,
    frontendContainerName: FRONTEND_CONTAINER, backendContainerName: API_CONTAINER,
    dockerProject: PROJECT, dockerNetwork: NETWORK,
    webOrigin: `http://127.0.0.1:${WEB_PORT}`, apiOrigin: `http://127.0.0.1:${API_PORT}`,
    syntheticSeedLabel: 'isolated-fixture-v1',
  });
}

test('authentication child rechecks immutable attestation and running container/image proof', () => {
  const fixture = createFixture();
  const executor = fakeExecutor();
  assert.deepEqual(verifyBaselineAuthenticationTarget(authenticationEnvironment(fixture), {
    repositoryRoot: fixture.repositoryRoot, executeCommand: executor.execute,
  }), { webUrl: `http://127.0.0.1:${WEB_PORT}`, apiUrl: `http://127.0.0.1:${API_PORT}/api/v1` });
  assert.equal(executor.calls.filter(call => call.command === 'docker' && call.args[0] === 'inspect').length, 2);
  assert.equal(executor.calls.filter(call => call.command === 'docker' && call.args[0] === 'image').length, 2);
});

test('authentication child writes both private states at the frontend path independently of launcher cwd', async () => {
  const fixture = createFixture();
  const executor = fakeExecutor();
  const posts = [];
  let contexts = 0;
  let disposed = 0;
  await authenticateBaseline({ environment: authenticationEnvironment(fixture), root: fixture.repositoryRoot }, {
    executeCommand: executor.execute,
    createRequestContext: async () => {
      contexts += 1;
      // 실제 문맥처럼 앞 응답의 refreshToken 쿠키를 다음 요청에 싣고, API 는 그 쓰기를 CSRF 토큰 없이 403 으로 거부한다.
      let carriesCredentialCookie = false;
      return {
        post: async (url, options) => {
          posts.push({ url, options, verificationCount: executor.calls.filter(call => call.command === 'docker' && call.args[0] === 'inspect').length });
          if (carriesCredentialCookie) return { ok: () => false, status: () => 403 };
          carriesCredentialCookie = true;
          return { ok: () => true, json: async () => ({ data: { accessToken: 'synthetic-access' } }),
            headers: () => ({ 'set-cookie': 'refreshToken=synthetic-refresh; HttpOnly; SameSite=Strict' }) };
        },
        dispose: async () => { disposed += 1; },
      };
    },
  });
  assert.equal(posts.length, 2);
  assert.equal(contexts, 2, 'each account must log in from a fresh request context without the previous credential cookie');
  assert.deepEqual(posts.map(post => post.url), Array(2).fill(`http://127.0.0.1:${API_PORT}/api/v1/auth/login`));
  assert.ok(posts.every(post => post.options.maxRedirects === 0));
  assert.deepEqual(posts.map(post => post.verificationCount), [4, 6]);
  assert.deepEqual(posts.map(post => post.options.data.userId),
    [executionEnvironment().UI_BASELINE_ADMIN_ID, TEST_CREDENTIALS.user.id]);
  assert.equal(disposed, 2);
  for (const actor of ['admin', 'user']) {
    const state = JSON.parse(readFileSync(path.join(fixture.repositoryRoot, 'frontend/playwright/.auth', `${actor}.json`), 'utf8'));
    assert.equal(state.origins[0].origin, `http://127.0.0.1:${WEB_PORT}`);
    assert.deepEqual(state.cookies.map(cookie => [cookie.name, cookie.httpOnly, cookie.secure, cookie.sameSite]),
      [['accessToken', true, true, 'Strict'], ['refreshToken', true, true, 'Strict']]);
    assert.equal(state.cookies[1].value, 'synthetic-refresh');
  }
  assert.equal(existsSync(path.join(fixture.repositoryRoot, 'playwright')), false);
});

test('authentication grants the catalog content-editor permissions before any login on a V1_0 baseline bundle, never on the V2 chain', async () => {
  const { UI_BASELINE_ADMIN_ID: adminId, UI_BASELINE_ADMIN_SECRET: adminSecret } = executionEnvironment();
  for (const [migration, provisioned] of [['V1_0__baseline.sql', true], ['V2_99__seed_explicit_operation_grants.sql', false]]) {
    const fixture = createFixture({ migration });
    const events = [];
    await authenticateBaseline({ environment: authenticationEnvironment(fixture), root: fixture.repositoryRoot }, {
      executeCommand: fakeExecutor().execute,
      createRequestContext: async () => ({
        post: async () => { events.push('login'); return { ok: () => true, json: async () => ({ data: { accessToken: 'synthetic-access' } }),
          headers: () => ({ 'set-cookie': 'refreshToken=synthetic-refresh; HttpOnly; SameSite=Strict' }) }; },
        dispose: async () => {},
      }),
      provisionContentEditors: async ({ apiUrl, admin, verifyOwner }) => { verifyOwner(); events.push(['provision', apiUrl, admin.id, admin.password]); },
    });
    assert.deepEqual(events, [...(provisioned ? [['provision', `http://127.0.0.1:${API_PORT}/api/v1`, adminId, adminSecret]] : []), 'login', 'login'], migration);
  }
});

test('authentication rejects flag-only authorization, remote origins, stale attestation and foreign runtimes before creating a client', async () => {
  const cases = [
    { change: value => { value.UI_BASELINE_BUILD_ATTESTATION_PATH = ''; } },
    { change: value => { value.UI_BASELINE_API_URL = 'https://remote.invalid'; } },
    { change: value => { value.NEXT_PUBLIC_API_URL = 'http://127.0.0.1:8080/api/v1'; } },
    { change: value => { value.UI_BASELINE_BUILD_ATTESTATION_SHA256 = '0'.repeat(64); } },
    { change: value => { value.UI_BASELINE_FRONTEND_BUILD_ID = `sha256:${'0'.repeat(64)}`; } },
    { containerMutation: { frontend: { path: ['NetworkPresent'], value: false } } },
    { containerMutation: { backend: { path: ['State', 'Running'], value: false } } },
    { imageMutation: { backend: { path: ['Labels', 'BuildSha'], value: '0'.repeat(40) } } },
  ];
  for (const scenario of cases) {
    const fixture = createFixture();
    const environment = { ...authenticationEnvironment(fixture) };
    scenario.change?.(environment);
    const executor = fakeExecutor(scenario);
    let clients = 0;
    await assert.rejects(authenticateBaseline({ environment, root: fixture.repositoryRoot }, {
      executeCommand: executor.execute,
      createRequestContext: async () => { clients += 1; throw new Error('must not create request client'); },
    }));
    assert.equal(clients, 0);
    assert.equal(existsSync(path.join(fixture.repositoryRoot, 'frontend/playwright/.auth')), false);
  }
});

test('authentication rechecks ownership after client creation and disposes the client when proof changes', async () => {
  const fixture = createFixture();
  const executor = fakeExecutor();
  let revoke = false;
  let requests = 0;
  let disposed = false;
  await assert.rejects(authenticateBaseline({ environment: authenticationEnvironment(fixture), root: fixture.repositoryRoot }, {
    executeCommand: invocation => {
      if (revoke && invocation.command === 'docker') throw new Error('synthetic runtime removed');
      return executor.execute(invocation);
    },
    createRequestContext: async () => {
      revoke = true;
      return { post: async () => { requests += 1; }, dispose: async () => { disposed = true; } };
    },
  }), /inspection failed/);
  assert.equal(requests, 0);
  assert.equal(disposed, true);
});

test('authentication entrypoint failure prevents baseline scenarios and still disposes the owned stack', () => {
  const fixture = createFixture();
  const executor = fakeExecutor({ failAt: 'frontend/scripts/ui-quality-baseline-auth.mjs' });
  assert.throws(() => launchAttestedBaseline(launchInput(fixture), launchDependencies(executor)), /baseline authentication setup failed/);
  assert.equal(executor.calls.some(call => call.args.includes('frontend/scripts/ui-quality-baseline-runner.mjs')), false);
  assert.ok(executor.calls.some(call => call.command === 'docker' && call.args.includes('down')));
});

test('the real auth-only CLI resolves from repository cwd and rejects missing proof before I/O', () => {
  const result = spawnSync(process.execPath, ['frontend/scripts/ui-quality-baseline-auth.mjs'], {
    cwd: repositoryRoot, env: {}, encoding: 'utf8', windowsHide: true, timeout: 15000,
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr.trim(), 'Baseline authentication failed; storage state was not authorized for baseline execution.');
  assert.doesNotMatch(result.stderr, /Project\(s\)|SyntaxError|ERR_MODULE_NOT_FOUND/);
});
