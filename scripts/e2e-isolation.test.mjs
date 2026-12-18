import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { createHash, generateKeyPairSync, randomBytes, sign as signCrypto, verify as verifyCrypto } from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { execFileSync } from 'node:child_process';
import { validateIsolationManifest, assertOwnedDatabase, assertOwnedComposeRuntime, assertIsolatedTarget, validateComposePlan, usableSigningKeyring } from './e2e-isolation.mjs';
import { closedEnvironment, createIsolatedJwtEnvironment, createIsolatedMfaEnvironment, assertNoDotEnv, assertBuildTarget, discoveryArguments,
  isEnterpriseTaskLabSelection, createEnterpriseTaskLabBuildReceipt, safeInputHash, rehearsesAuthorizationContract } from './run-isolated-e2e.mjs';
import { TASKS, TASK_SEEDS, compareEnterpriseTaskRuns, readEnterpriseTaskRun } from './compare-enterprise-task-lab.mjs';

function withPathReplacementBeforeRead(target, replacement, action) {
  const originalRead = fs.readFileSync;
  let replaced = false;
  fs.readFileSync = (...args) => {
    if (!replaced) {
      replaced = true;
      fs.renameSync(target, `${target}.original`);
      writeFileSync(target, replacement);
    }
    return originalRead(...args);
  };
  syncBuiltinESMExports();
  try { return action(); }
  finally { fs.readFileSync = originalRead; syncBuiltinESMExports(); }
}

test('descriptor-bound task input hashing survives replacement after file validation', () => {
  const buildRoot = path.resolve('build');
  mkdirSync(buildRoot, { recursive: true });
  const directory = mkdtempSync(path.join(buildRoot, 'fd-input-'));
  const target = path.join(directory, 'input.mjs');
  writeFileSync(target, 'original public input');
  try {
    const actual = withPathReplacementBeforeRead(target, 'replaced input', () => safeInputHash(path.relative(process.cwd(), target)));
    assert.equal(actual, createHash('sha256').update('original public input').digest('hex'));
  } finally {
    assert.ok(directory.startsWith(`${buildRoot}${path.sep}fd-input-`));
    rmSync(directory, { recursive: true, force: true });
  }
});

test('descriptor-bound task evidence reads survive replacement after file validation', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'fd-evidence-'));
  const receipt = path.join(directory, 'enterprise-task-lab-build.json');
  mkdirSync(path.join(directory, 'enterprise-task-lab'));
  writeFileSync(receipt, JSON.stringify({ marker: 'original' }));
  for (const task of TASKS) writeFileSync(path.join(directory, 'enterprise-task-lab', `${task}.json`), '{}');
  try {
    const run = withPathReplacementBeforeRead(receipt, JSON.stringify({ marker: 'replaced' }), () => readEnterpriseTaskRun(directory));
    assert.equal(run.receipt.marker, 'original');
  } finally {
    assert.ok(directory.startsWith(`${path.resolve(tmpdir())}${path.sep}fd-evidence-`));
    rmSync(directory, { recursive: true, force: true });
  }
});

function taskComparisonFixture() {
  const inputs = ['scripts/run-isolated-e2e.mjs', 'scripts/e2e-isolation.mjs', 'scripts/run-isolated-release-smoke.mjs',
    'scripts/historical-release-fixture.mjs', 'frontend/playwright.enterprise-task-lab.config.ts',
    'frontend/e2e/enterprise-task-lab/enterprise-task-quality.spec.ts', 'frontend/e2e/helpers/enterprise-task-observation.ts'];
  const profile = { viewport: { width: 1280, height: 800 }, timezoneId: 'Asia/Seoul', locale: 'ko-KR', colorScheme: 'light',
    reducedMotion: 'reduce', deviceScaleFactor: 1, serviceWorkers: 'block', cpuRate: 4, rttMs: 150,
    downloadBytesPerSecond: 200000, uploadBytesPerSecond: 93750, repetitionsPerCache: 3 };
  const run = side => {
    const receiptSha256 = side.repeat(64);
    const receipt = createEnterpriseTaskLabBuildReceipt({ runId: side.repeat(24),
      source: { revision: 'c'.repeat(40), dirty: true, sourceTreeSha256: side.repeat(64) },
      inputSha256: Object.fromEntries(inputs.map(file => [file, 'd'.repeat(64)])), backendJarSha256: side.repeat(64),
      nextBuildId: `synthetic-${side}`, frontendBuildSha256: { 'routes-manifest.json': 'e'.repeat(64), 'build-manifest.json': 'f'.repeat(64) } });
    const tasks = Object.fromEntries(TASKS.map(task => [task, { schemaVersion: 1, evidenceKind: 'enterprise-task-lab-measurements', task,
      buildReceiptSha256: receiptSha256, profile: structuredClone(profile), metricScope: { lcp: 'landing-navigation',
        cls: 'maximum-session-per-document', interaction: 'observed-lab-interactions', action: 'task-action-to-authoritative-readback-proxy' },
      measurements: ['cold', 'warm'].flatMap(cache => [1, 2, 3].map(iteration => {
        const cdp = { actualPage: true, cpuApplied: true, networkApplied: true, cacheDisabled: cache === 'cold', cacheHits: cache === 'cold' ? 0 : 2 };
        const accessibility = { observed: true, violations: [] };
        const secondaryActors = task === 'approvals' ? 2 : task === 'survey' ? 1 : 0;
        return { cache, iteration, lcpMs: 1000, cls: 0.01, observedLabInteractionMs: 32, observedInteractionCount: 10,
          outcome: 'passed', failureStage: null, complete: true, cdp, accessibility,
          taskActionToAuthoritativeReadbackMs: [{ action: 'create', milliseconds: 1100 }],
          keyboard: { tabs: 10, enters: 3, escapes: 2, checks: [{ check: 'focus', passed: true }] },
          runtime: { browserVersion: 'synthetic-1', nodeVersion: 'synthetic-2', playwrightVersion: 'synthetic-3' },
          fixture: { primaryActor: task === 'survey' ? 'ordinary-user' : 'administrator', secondaryActors, ownedSeedCounts: structuredClone(TASK_SEEDS[task]) },
          actorPages: Array.from({ length: secondaryActors }, () => ({ cdp: structuredClone(cdp), accessibility: structuredClone(accessibility),
            observedLabInteractionMs: 32, observedInteractionCount: 5 })) };
      })) }]));
    return { receipt, receiptSha256, tasks };
  };
  return { before: run('a'), after: run('b') };
}

test('task comparison checks every real actor, cache sample, build and task instead of trusting cached medians', () => {
  const fixture = taskComparisonFixture(); const result = compareEnterpriseTaskRuns(fixture.before, fixture.after);
  assert.equal(result.passed, true); assert.equal(result.rows.length, 14); assert.equal(result.fieldInpMeasured, false);
  assert.equal(result.operationalValidation, false);
  const first = value => value.after.tasks['user-management'].measurements[0];
  for (const mutate of [value => { delete value.after.tasks.schedule; },
    value => { value.after.tasks.schedule.measurements.pop(); },
    value => { value.after.tasks.schedule.buildReceiptSha256 = 'a'.repeat(64); },
    value => { value.after.receipt.inputSha256[Object.keys(value.after.receipt.inputSha256)[0]] = 'f'.repeat(64); },
    value => { value.after.tasks.schedule.profile.cpuRate = 1; },
    value => { first(value).runtime.browserVersion = 'other'; }, value => { first(value).fixture.ownedSeedCounts.departments = 2; },
    value => { first(value).cdp.cpuApplied = false; }, value => { first(value).cdp.cacheHits = 1; },
    value => { value.after.tasks.schedule.measurements[3].cdp.cacheHits = 0; },
    value => { first(value).lcpMs = null; }, value => { first(value).observedInteractionCount = 0; },
    value => { first(value).outcome = 'failed'; }, value => { first(value).keyboard.checks[0].passed = false; },
    value => { first(value).accessibility.violations.push({ id: 'contrast' }); },
    value => { value.after.tasks.approvals.measurements[0].actorPages[0].cdp.networkApplied = false; },
    value => { value.after.tasks.survey.measurements[0].actorPages[0].observedLabInteractionMs = null; },
    value => { value.after.tasks.survey.measurements[0].actorPages[0].accessibility.observed = false; },
    value => { for (const sample of value.after.tasks.schedule.measurements) sample.lcpMs = 3000; }]) {
    const invalid = structuredClone(fixture); mutate(invalid);
    assert.equal(compareEnterpriseTaskRuns(invalid.before, invalid.after).passed, false);
  }
});

test('a partial failing baseline retains landing evidence but never claims a task interaction improvement', () => {
  const fixture = taskComparisonFixture();
  for (const sample of fixture.before.tasks['work-report'].measurements) {
    sample.complete = false; sample.outcome = 'failed'; sample.failureStage = 'workflow';
  }
  const result = compareEnterpriseTaskRuns(fixture.before, fixture.after);
  assert.equal(result.passed, true);
  for (const row of result.rows.filter(value => value.task === 'work-report')) {
    assert.equal(row.metrics.lcpMs.comparable, true); assert.equal(row.metrics.observedLabInteractionMs.comparable, false);
    assert.equal(row.metrics.cls.comparable, false); assert.equal(row.metrics.cls.medianChange, null);
    assert.equal(row.metrics.observedLabInteractionMs.medianChange, null); assert.equal(row.beforePassed, 0);
  }
});

test('enterprise task lab selection cannot narrow, instrument or parallelize its measured population', () => {
  const selection = ['--config=playwright.enterprise-task-lab.config.ts', '--project=full-suite', '--workers=1'];
  assert.equal(isEnterpriseTaskLabSelection(selection), true);
  assert.equal(isEnterpriseTaskLabSelection(['--project=full-suite']), false);
  for (const invalid of [selection.slice(0, 1), selection.slice(0, 2), [...selection, '--grep=schedule'],
    [...selection, '--repeat-each=2'], selection.map(value => value === '--workers=1' ? '--workers=2' : value),
    [...selection, selection[0]]]) assert.throws(() => isEnterpriseTaskLabSelection(invalid), /complete serial selection/u);
});

test('enterprise task lab build identity binds actual inputs and never claims operational validation', () => {
  const files = ['scripts/run-isolated-e2e.mjs', 'scripts/e2e-isolation.mjs', 'scripts/run-isolated-release-smoke.mjs',
    'scripts/historical-release-fixture.mjs', 'frontend/playwright.enterprise-task-lab.config.ts',
    'frontend/e2e/enterprise-task-lab/enterprise-task-quality.spec.ts', 'frontend/e2e/helpers/enterprise-task-observation.ts'];
  const fixture = { runId: 'a'.repeat(24), source: { revision: 'b'.repeat(40), dirty: true, sourceTreeSha256: 'c'.repeat(64) },
    inputSha256: Object.fromEntries(files.map(file => [file, 'd'.repeat(64)])), backendJarSha256: 'e'.repeat(64),
    nextBuildId: 'actual-build-identity', frontendBuildSha256: { 'routes-manifest.json': 'f'.repeat(64), 'build-manifest.json': '1'.repeat(64) } };
  const receipt = createEnterpriseTaskLabBuildReceipt(fixture);
  assert.equal(receipt.evidenceKind, 'enterprise-task-lab-build'); assert.equal(receipt.operationalValidation, false);
  assert.equal(createEnterpriseTaskLabBuildReceipt({ ...fixture, diagnostic: true }).evidenceKind, 'enterprise-task-lab-diagnostic-build');
  assert.throws(() => createEnterpriseTaskLabBuildReceipt({ ...fixture, diagnostic: 'true' }), /build identity is incomplete/u);
  const diagnostic = taskComparisonFixture();
  diagnostic.before.receipt.evidenceKind = 'enterprise-task-lab-diagnostic-build';
  for (const data of Object.values(diagnostic.before.tasks)) data.evidenceKind = 'enterprise-task-lab-diagnostic-measurements';
  const rejected = compareEnterpriseTaskRuns(diagnostic.before, diagnostic.after);
  assert.equal(rejected.passed, false);
  assert.ok(rejected.errors.includes('before:build-receipt'));
  assert.deepEqual(receipt.source, fixture.source); assert.deepEqual(receipt.inputSha256, fixture.inputSha256);
  assert.equal(receipt.runtime.backendProfile, 'e2e'); assert.equal(receipt.runtime.frontend, 'next-start-production');
  for (const mutate of [value => { value.runId = 'not-owned'; }, value => { value.source.revision = 'main'; },
    value => { value.source.dirty = 'true'; }, value => { value.source.sourceTreeSha256 = ''; },
    value => { delete value.inputSha256[files[0]]; }, value => { value.inputSha256[files[1]] = 'missing'; },
    value => { value.inputSha256['.env'] = '2'.repeat(64); }, value => { value.backendJarSha256 = ''; },
    value => { value.nextBuildId = '../foreign'; }, value => { delete value.frontendBuildSha256['build-manifest.json']; },
    value => { value.frontendBuildSha256['routes-manifest.json'] = 'invalid'; }]) {
    const invalid = structuredClone(fixture); mutate(invalid);
    assert.throws(() => createEnterpriseTaskLabBuildReceipt(invalid), /build identity is incomplete/u);
  }
});
import { createSmokeContext, createReleaseSmokePlan, validateReleaseSmokePlan,
  assertOwnedSmokeContainer, captureReleaseSmokeSource, validateSmokeBarrier, validateSmokeImages,
  waitForSmokeHealth, runSmokeStages, createSmokeFailureDiagnostic } from './run-isolated-release-smoke.mjs';
import { REQUIRED_PRODUCTION_BUILD_INPUT_FILES } from '../frontend/scripts/ui-quality-baseline-core.mjs';
import { HISTORICAL_RELEASE, HISTORICAL_API_ENTRYPOINT, HISTORICAL_FRONTEND_COMMAND, validateHistoricalImages } from './historical-release-fixture.mjs';

test('smoke source capture rejects an ancestor junction outside the physical repository root', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'release-source-boundary-'));
  const root = path.join(directory, 'repository'); const outside = path.join(directory, 'outside');
  mkdirSync(root); mkdirSync(outside);
  const listed = [...REQUIRED_PRODUCTION_BUILD_INPUT_FILES];
  const run = (_command, args) => args[0] === 'ls-files' ? listed.join('\0') : args[0] === 'rev-parse' ? 'a'.repeat(40) : ' M synthetic';
  const junction = path.join(root, 'frontend', 'src');
  try {
    for (const file of listed) { const target = path.join(root, file); mkdirSync(path.dirname(target), { recursive: true }); writeFileSync(target, 'synthetic'); }
    assert.equal(captureReleaseSmokeSource(root, run).dirty, true);
    writeFileSync(path.join(outside, 'escaped.ts'), 'synthetic outside file');
    symlinkSync(outside, junction, process.platform === 'win32' ? 'junction' : 'dir');
    listed.push('frontend/src/escaped.ts');
    assert.throws(() => captureReleaseSmokeSource(root, run), /source input|capture failed/u);
  } finally {
    try { unlinkSync(junction); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(tmpdir()));
    rmSync(directory, { recursive: true, force: true });
  }
});

function releaseSmokeFixture({ rehearsal = true } = {}) {
  const source = { revision: 'a'.repeat(40), dirty: true, sourceTreeSha256: 'b'.repeat(64) };
  const images = Object.fromEntries(['api', 'frontend', 'db', 'edge'].map((role, index) => [role, {
    Id: `sha256:${String(index + 1).repeat(64)}`, Config: { Labels: { 'org.opencontainers.image.revision': source.revision,
      'io.egov.ui-quality.build-input-tree-sha256': source.sourceTreeSha256 }, Env: [] },
  }]));
  images.api.Config.User = 'spring:spring';
  images.api.Config.Entrypoint = ['sh', '-c', 'exec java $JAVA_OPTS -jar app.jar'];
  images.api.Config.Cmd = null;
  images.frontend.Config.User = 'nextjs'; images.frontend.Config.Cmd = ['node', 'server.js'];
  images.frontend.Config.Env = ['NODE_ENV=production', 'HOSTNAME=0.0.0.0', 'NEXT_TELEMETRY_DISABLED=1'];
  const context = createSmokeContext({ runId: 'c'.repeat(24), phase: 'fresh', images,
    directory: path.resolve('synthetic-release-smoke'), subnet: '10.203.1.0/24', rehearsal });
  const smokeKp = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const credentials = {
    database: 'fixture-database',
    jwt: 'fixture-jwt',
    jwtSigningActiveKid: 'smoke-es256',
    jwtSigningKeysJson: JSON.stringify({ 'smoke-es256': smokeKp.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64') }),
    jwtVerifyKeysJson: JSON.stringify({ 'smoke-es256': smokeKp.publicKey.export({ format: 'der', type: 'spki' }).toString('base64') }),
    rrnoActiveKeyId: 'smoke-rrno',
    rrnoKeysJson: JSON.stringify({ 'smoke-rrno': 'fixture-rrno-key' }),
    encryption: 'fixture-key',
    admin: 'fixture-admin',
  };
  const rendered = { services: {
    db: {}, api: { environment: { SPRING_PROFILES_ACTIVE: 'prod', SPRING_FLYWAY_LOCATIONS: 'classpath:db/migration',
      MFA_REQUIRE_PROTECTED: 'true',
      MANAGEMENT_PORT: '9090', MANAGEMENT_ADDRESS: '127.0.0.1', SPRING_APPLICATION_JSON: '{"management":{"health":{"mail":{"enabled":false}}}}' } },
    frontend: { environment: { TRUSTED_EDGE_PROXY: 'true' } }, edge: {},
  } };
  const plan = createReleaseSmokePlan(rendered, context, credentials);
  return { source, images, context, credentials, plan };
}

test('historical plans have distinct owned databases and cannot relax current image launch checks', () => {
  const fixture = releaseSmokeFixture();
  const images = structuredClone(fixture.images);
  for (const role of ['api', 'frontend']) Object.assign(images[role].Config.Labels, {
    'org.opencontainers.image.revision': HISTORICAL_RELEASE.revision,
    'io.egov.ui-quality.build-input-tree-sha256': HISTORICAL_RELEASE.sourceTreeSha256,
  });
  images.api.Config.Entrypoint = [...HISTORICAL_API_ENTRYPOINT]; images.frontend.Config.Cmd = [...HISTORICAL_FRONTEND_COMMAND];
  validateHistoricalImages(images);
  assert.throws(() => validateSmokeImages(images, { revision: HISTORICAL_RELEASE.revision, dirty: false, sourceTreeSha256: HISTORICAL_RELEASE.sourceTreeSha256 }), /entrypoint|frontend runtime/);
  const historical = createSmokeContext({ ...fixture.context, phase: 'historical', images });
  const rollback = createSmokeContext({ ...fixture.context, phase: 'rollback', images });
  const upgraded = createSmokeContext({ ...fixture.context, phase: 'upgraded' });
  assert.equal(new Set([historical.database, rollback.database, upgraded.database]).size, 3);
  for (const context of [historical, rollback, upgraded]) assert.match(context.database, /^authz_e2e_[a-z0-9]{1,40}$/u);
  for (const mutate of [
    value => { value.api.Config.Labels['org.opencontainers.image.revision'] = fixture.source.revision; },
    value => { value.api.Config.Labels['io.egov.ui-quality.build-input-tree-sha256'] = '0'.repeat(64); },
    value => { value.api.Config.Entrypoint = fixture.images.api.Config.Entrypoint; },
    value => { value.frontend.Config.Cmd = fixture.images.frontend.Config.Cmd; },
    value => { value.api.Config.Env.push('SPRING_DATASOURCE_URL=jdbc:postgresql://shared.invalid/real'); },
    value => { value.api.Config.Env.push('JAVA_OPTS=-javaagent:/tmp/foreign.jar'); },
  ]) { const changed = structuredClone(images); mutate(changed); assert.throws(() => createSmokeContext({ ...historical, images: changed }), /historical release identity/); }
  const historicalPlan = createReleaseSmokePlan({ services: Object.fromEntries(Object.entries(fixture.plan.services).filter(([name]) => name !== 'bootstrap')) }, historical, fixture.credentials);
  const changed = structuredClone(historicalPlan); changed.services.api.environment.DB_URL = `jdbc:postgresql://db:5432/${upgraded.database}`;
  assert.throws(() => validateReleaseSmokePlan(changed, historical, fixture.credentials), /datasource/);
  // [ADR-0060 2차] HMAC 서명 비밀은 그 전 릴리스 이미지를 띄우는 단계에만 들어가고, 현재 이미지 단계에는 없어야 한다.
  for (const service of ['api', 'bootstrap', 'frontend']) {
    assert.equal(historicalPlan.services[service].environment.JWT_SECRET, fixture.credentials.jwt, service);
    assert.equal(fixture.plan.services[service].environment.JWT_SECRET, undefined, service);
  }
  const leaked = structuredClone(fixture.plan); leaked.services.api.environment.JWT_SECRET = fixture.credentials.jwt;
  assert.throws(() => validateReleaseSmokePlan(leaked, fixture.context, fixture.credentials), /production boundary/);
  const leakedFrontend = structuredClone(fixture.plan); leakedFrontend.services.frontend.environment.JWT_SECRET = fixture.credentials.jwt;
  assert.throws(() => validateReleaseSmokePlan(leakedFrontend, fixture.context, fixture.credentials), /frontend trust boundary/);
  const missingLegacy = structuredClone(historicalPlan); delete missingLegacy.services.api.environment.JWT_SECRET;
  assert.throws(() => validateReleaseSmokePlan(missingLegacy, historical, fixture.credentials), /production boundary/);
});

test('production smoke has a separate owned plan and requires actual dirty source image labels', () => {
  const fixture = releaseSmokeFixture();
  const restored = createSmokeContext({ ...fixture.context, phase: 'restored' });
  const disposableDatabase = /^authz_e2e(?:_[a-z0-9]{1,40})?$/u;
  assert.match(fixture.context.database, disposableDatabase);
  assert.match(restored.database, disposableDatabase);
  assert.notEqual(fixture.context.database, restored.database);
  for (const phase of ['fresh', 'restored']) assert.doesNotMatch(`authz_e2e_${fixture.context.runId}_${phase}`, disposableDatabase);
  for (const service of Object.values(fixture.plan.services)) assert.deepEqual(service.ports, []);
  assert.equal(fixture.plan.services.api.environment.CORS_ORIGIN_1, 'https://edge:8080');
  assert.equal(fixture.plan.services.bootstrap.environment.CORS_ORIGIN_1, 'https://edge:8080');
  validateSmokeImages(fixture.images, fixture.source);
  validateReleaseSmokePlan(fixture.plan, fixture.context, fixture.credentials);
  const normalized = structuredClone(fixture.plan);
  delete normalized.services.db.volumes; delete normalized.services.frontend.volumes;
  delete normalized.services.db.ports; delete normalized.services.frontend.ports; delete normalized.services.bootstrap.ports;
  validateReleaseSmokePlan(normalized, fixture.context, fixture.credentials);
  assert.equal(fixture.plan.services.api.environment.SPRING_PROFILES_ACTIVE, 'prod');
  assert.equal(fixture.plan.services.bootstrap.environment.SPRING_PROFILES_ACTIVE, 'e2e');
  assert.equal(fixture.plan.services.api.environment.MFA_REQUIRE_PROTECTED, 'false');
  assert.equal(fixture.plan.services.bootstrap.environment.MFA_REQUIRE_PROTECTED, 'false');
  for (const target of ['api', 'bootstrap']) {
    const mfaBroken = structuredClone(fixture.plan);
    mfaBroken.services[target].environment.MFA_REQUIRE_PROTECTED = 'true';
    assert.throws(() => validateReleaseSmokePlan(mfaBroken, fixture.context, fixture.credentials), /production boundary/);
  }
  assert.equal(fixture.plan.services.api.environment.NURI_AUTHORIZATION_ISOLATED_CUTOVER, undefined);
  for (const mutate of [
    value => { value.images.api.Config.Labels['io.egov.ui-quality.build-input-tree-sha256'] = 'd'.repeat(64); },
    value => { value.images.frontend.Config.Labels['org.opencontainers.image.revision'] = 'e'.repeat(40); },
    value => { value.images.api.Config.Env.push('SPRING_CONFIG_IMPORT=file:/shared/config.yml'); },
    value => { value.images.frontend.Config.Cmd = ['sh', '-c', 'next start']; },
    value => { value.images.api.Config.User = 'root'; },
  ]) { const changed = releaseSmokeFixture(); mutate(changed); assert.throws(() => validateSmokeImages(changed.images, changed.source)); }
});

test('release smoke bootstrap opts into the cutover rehearsal only when the caller decided the chain rehearses it', () => {
  const chain = releaseSmokeFixture();
  assert.equal(chain.plan.services.bootstrap.environment.NURI_AUTHORIZATION_ISOLATED_CUTOVER, 'true');
  assert.equal(chain.plan.services.bootstrap.environment.NURI_AUTHORIZATION_DISPOSABLE_DATABASE_ACK, 'CONFIRMED_DISPOSABLE_AUTHZ_DATABASE');
  // V1_0 기준선 번들에는 target 2.99 가 없다 — bootstrap 은 같은 e2e 일회용 기동이되 리허설 값이 없어야 한다.
  const bundle = releaseSmokeFixture({ rehearsal: false });
  assert.equal(bundle.plan.services.bootstrap.environment.SPRING_PROFILES_ACTIVE, 'e2e');
  assert.deepEqual(Object.keys(bundle.plan.services.bootstrap.environment).filter(key => key.startsWith('NURI_AUTHORIZATION_')), []);
  // 게시판·설문·홍보가 빠진 구성에서도 e2e 프로필의 기존 데이터 정리가 bootstrap 을 멈추지 않는다. 원본(V2 체인)은 그 정리를 그대로 돈다.
  assert.equal(bundle.plan.services.bootstrap.environment.NURI_E2E_CLEANUP_EXISTING_DATA, 'false');
  assert.equal(chain.plan.services.bootstrap.environment.NURI_E2E_CLEANUP_EXISTING_DATA, undefined);
  validateReleaseSmokePlan(bundle.plan, bundle.context, bundle.credentials);
  assert.equal(createSmokeContext({ ...bundle.context, phase: 'restored' }).rehearsal, false);
  const optedIn = structuredClone(bundle.plan);
  optedIn.services.bootstrap.environment.NURI_AUTHORIZATION_ISOLATED_CUTOVER = 'true';
  assert.throws(() => validateReleaseSmokePlan(optedIn, bundle.context, bundle.credentials), /cutover opt-in boundary changed/u);
  const optedOut = structuredClone(chain.plan);
  delete optedOut.services.bootstrap.environment.NURI_AUTHORIZATION_ISOLATED_CUTOVER;
  assert.throws(() => validateReleaseSmokePlan(optedOut, chain.context, chain.credentials), /cutover opt-in boundary changed/u);
  // 정하지 않은 실행은 어느 쪽으로도 기본값을 두지 않고 멈춘다.
  for (const rehearsal of [undefined, 'true', 1]) {
    assert.throws(() => createSmokeContext({ ...chain.context, rehearsal }), /invalid owned context/u);
  }
});

test('production smoke readiness records terminated, unhealthy and timed out services before cleanup', async () => {
  for (const [reason, state, inspections] of [
    ['not-running', { Running: false, Status: 'exited', ExitCode: 1, OOMKilled: false, Health: { Status: 'healthy' } }, 1],
    ['unhealthy', { Running: true, Status: 'running', ExitCode: 0, OOMKilled: false, Health: { Status: 'unhealthy' } }, 1],
    ['timeout', { Running: true, Status: 'running', ExitCode: 0, OOMKilled: false, Health: { Status: 'starting' } }, 150],
  ]) {
    const events = []; let inspected = 0;
    await assert.rejects(runSmokeStages({
      prepare: async () => {},
      bootstrap: () => waitForSmokeHealth('bootstrap', {
        inspect: (service, running) => {
          assert.equal(service, 'bootstrap'); inspected += 1;
          if (running && !state.Running) throw new Error('container ownership mismatch');
          return { State: state };
        },
        diagnose: (service, container, actualReason) => {
          assert.equal(service, 'bootstrap'); assert.equal(container.State, state); assert.equal(actualReason, reason);
          events.push('diagnostic');
        },
        wait: async milliseconds => { assert.equal(milliseconds, 2000); },
      }),
      production: async () => { assert.fail('readiness failure must not continue'); },
      cleanup: async () => { events.push('cleanup'); },
      evidence: async () => { assert.fail('failed readiness must not publish success evidence'); },
    }), new RegExp(`Isolated release smoke: owned service bootstrap ${reason};`, 'u'));
    assert.equal(inspected, inspections); assert.deepEqual(events, ['diagnostic', 'cleanup']);
  }
  const healthy = { State: { Running: true, Health: { Status: 'healthy' } } };
  assert.equal(await waitForSmokeHealth('api', { inspect: () => healthy,
    diagnose: () => assert.fail('healthy service has no failure diagnostic'), wait: () => assert.fail('already healthy') }), healthy);
  await assert.rejects(waitForSmokeHealth('api', { inspect: () => { throw new Error('ownership rejected'); },
    diagnose: () => assert.fail('unowned logs must not be read') }), /ownership rejected/u);
});

test('production smoke failure diagnostics retain only bounded structural signals and redact all known credentials', () => {
  const credentials = { database: 'nuri.private.DatabaseException', jwt: 'private-jwt', encryption: 'private-encryption', admin: 'private-admin' };
  const logs = ['java.lang.IllegalStateException: sensitive message private-admin',
    'org.postgresql.util.PSQLException: private-jwt SQLState: 23505',
    '\tat nuri.config.IsolatedAuthorizationRehearsalConfig.validateTarget(IsolatedAuthorizationRehearsalConfig.java:88)',
    ...Object.values(credentials), 'Cookie: accessToken=unlisted-cookie; refreshToken=unlisted-refresh', 'Cookie: nuri.private.CookieException',
    'password=unlisted-password private-encryption', 'Config.Env DB_PASSWORD=unlisted-db',
  ].join('\n');
  const input = { service: 'bootstrap', phase: 'fresh', reason: 'not-running', credentials, logs, logStatus: 'captured',
    container: { Id: 'a'.repeat(64), Config: { Env: ['private-env'] },
      State: { Status: 'exited', Running: false, ExitCode: 1, OOMKilled: false, Error: 'private-state-error',
        Health: { Status: 'unhealthy', Log: [{ Output: 'private-health-output' }] } } } };
  const diagnostic = createSmokeFailureDiagnostic(input);
  assert.deepEqual(diagnostic.exceptions, ['java.lang.IllegalStateException', 'org.postgresql.util.PSQLException']);
  assert.deepEqual(diagnostic.sqlStates, ['23505']);
  assert.deepEqual(diagnostic.nuriFrames, ['nuri.config.IsolatedAuthorizationRehearsalConfig.validateTarget(IsolatedAuthorizationRehearsalConfig.java:88)']);
  assert.deepEqual(diagnostic.state, { status: 'exited', running: false, exitCode: 1, oomKilled: false, health: 'unhealthy' });
  const assertSanitized = value => {
    const serialized = JSON.stringify(value);
    for (const secret of [...Object.values(credentials), 'unlisted-cookie', 'unlisted-refresh', 'unlisted-password',
      'unlisted-db', 'private-env', 'private-state-error', 'private-health-output', 'sensitive message', 'nuri.private.CookieException']) {
      assert.equal(serialized.includes(secret), false);
    }
    assert.deepEqual(Object.keys(value).sort(), ['schemaVersion', 'service', 'phase', 'reason', 'containerId', 'state',
      'logStatus', 'exceptions', 'sqlStates', 'nuriFrames'].sort());
  };
  assertSanitized(diagnostic);
  assert.throws(() => assertSanitized({ ...diagnostic, rawLogs: logs }));
  const bounded = createSmokeFailureDiagnostic({ ...input, logs: Array.from({ length: 100 }, (_, index) =>
    `nuri.sample.Failure${index}Exception SQLState: ${String(23000 + index)}\n\tat nuri.sample.Service.run(Service.java:${index})`).join('\n') });
  assert.equal(bounded.exceptions.length, 32); assert.equal(bounded.sqlStates.length, 16); assert.equal(bounded.nuriFrames.length, 24);
});

test('production smoke rejects shared resources, public ports, dev seeds, mixed profiles, and configuration overrides', () => {
  for (const mutate of [
    value => { value.plan.services.api.environment.SPRING_PROFILES_ACTIVE = 'prod,e2e'; },
    value => { value.plan.services.api.environment.SPRING_FLYWAY_LOCATIONS += ',classpath:db/seed-dev'; },
    value => { value.plan.services.api.environment.NURI_AUTHORIZATION_ISOLATED_CUTOVER = 'true'; },
    value => { value.plan.services.bootstrap.environment.SPRING_PROFILES_ACTIVE = 'prod'; },
    value => { value.plan.services.api.environment.DB_URL = 'jdbc:postgresql://remote.invalid/shared'; },
    value => { value.plan.services.api.environment.SPRING_APPLICATION_JSON = '{"spring":{"datasource":{"url":"jdbc:postgresql://remote.invalid/shared"}}}'; },
    value => { value.plan.services.api.environment.JAVA_OPTS = '-Dspring.datasource.url=jdbc:postgresql://remote.invalid/shared'; },
    value => { value.plan.services.api.extra_hosts = ['db:192.0.2.1']; },
    value => { value.plan.services.api.user = 'root'; },
    value => { value.plan.services.api.image = 'egov-api:latest'; },
    value => { value.plan.services.api.environment.TRUSTED_PROXIES = '10.203.1.0/24'; },
    value => { value.plan.services.frontend.environment.ALLOW_INSECURE_LOOPBACK_AUTH_COOKIE = 'true'; },
    value => { value.plan.services.frontend.environment.ALLOW_DEV_JWT_VERIFY_KEYS = 'true'; },
    value => { value.plan.services.frontend.environment.JWT_SIGNING_KEYS_JSON = value.credentials.jwtSigningKeysJson; },
    value => { value.plan.services.api.environment.JWT_VERIFY_KEYS_JSON = value.credentials.jwtVerifyKeysJson; },
    value => { delete value.plan.services.api.environment.RRNO_KEYS_JSON; },
    value => { value.plan.services.api.environment.RRNO_ACTIVE_KEY_ID = 'other'; },
    value => { value.plan.services.api.environment.MANAGEMENT_ADDRESS = '0.0.0.0'; },
    value => { value.plan.services.edge.ports.push({ target: 8080, published: '8080', host_ip: '0.0.0.0' }); },
    value => { value.plan.services.api.ports.push({ target: 8080, published: '0', host_ip: '127.0.0.1' }); },
    value => { value.plan.services.api.environment.CORS_ORIGIN_1 = 'http://untrusted.invalid'; },
    value => { value.plan.services.bootstrap.environment.CORS_ORIGIN_1 = '*'; },
    value => { value.plan.services.frontend.ports.push({ target: 3000, published: '3000', host_ip: '127.0.0.1' }); },
    value => { value.plan.services.db.volumes = [{ type: 'volume', source: 'production' }]; },
    value => { value.plan.volumes.attachment_storage.external = true; },
    value => { value.plan.networks['egov-net'].internal = false; },
    value => { value.plan.services.edge.volumes[0].read_only = false; },
  ]) { const changed = releaseSmokeFixture(); mutate(changed); assert.throws(() => validateReleaseSmokePlan(changed.plan, changed.context, changed.credentials)); }
});

test('production smoke accepts the container-sized heap of the production overlay and nothing beyond sizing', () => {
  const sized = releaseSmokeFixture();
  sized.plan.services.api.environment.JAVA_OPTS = '-XX:InitialRAMPercentage=35 -XX:MaxRAMPercentage=70 -XX:+UseParallelGC';
  validateReleaseSmokePlan(sized.plan, sized.context, sized.credentials);
  for (const options of ['-XX:MaxRAMPercentage=0', '-XX:MaxRAMPercentage=101', '-XX:MaxRAMPercentage=7a', '-XX:MinRAMPercentage=50',
    '-XX:MaxRAMPercentage=70 -javaagent:/shared/agent.jar', '-XX:MaxRAMPercentage=70 -Dspring.config.location=file:/shared/']) {
    const changed = releaseSmokeFixture();
    changed.plan.services.api.environment.JAVA_OPTS = options;
    assert.throws(() => validateReleaseSmokePlan(changed.plan, changed.context, changed.credentials), /production boundary changed/u, options);
  }
});

test('production smoke verifies container IDs and actual database mounts before accepting ownership', () => {
  const fixture = releaseSmokeFixture();
  const { context, plan } = fixture;
  const container = { Id: 'd'.repeat(64), Image: fixture.images.db.Id, Created: new Date().toISOString(), State: { Running: true },
    Config: { Labels: { 'egov.release-smoke.run': context.runId, 'com.docker.compose.project': context.project, 'com.docker.compose.service': 'db' },
      Env: Object.entries(plan.services.db.environment).map(([key, value]) => `${key}=${value}`) },
    HostConfig: { Tmpfs: { '/var/lib/postgresql/data': '' } }, Mounts: [],
    NetworkSettings: { Networks: { [context.network]: { NetworkID: 'n'.repeat(64) } }, Ports: {} } };
  container.HostConfig.Tmpfs['/var/lib/postgresql/data'] = 'rw';
  assertOwnedSmokeContainer(container, 'db', context, plan, { running: true });
  const pending = structuredClone(container);
  pending.State = { Running: false, Status: 'created' }; pending.NetworkSettings.Networks = {};
  pending.HostConfig.NetworkMode = context.network;
  assertOwnedSmokeContainer(pending, 'db', context, plan, { beforeStart: true });
  pending.HostConfig.NetworkMode = 'shared-network';
  assert.throws(() => assertOwnedSmokeContainer(pending, 'db', context, plan, { beforeStart: true }));
  for (const mutate of [
    value => { value.Id = 'f'.repeat(64); },
    value => { value.Config.Labels['egov.release-smoke.run'] = 'f'.repeat(24); },
    value => { value.Mounts.push({ Type: 'volume', Name: 'shared', Destination: '/var/lib/postgresql/data' }); },
    value => { value.Config.Env.push('SPRING_CONFIG_IMPORT=file:/shared/'); },
    value => { value.NetworkSettings.Ports['5432/tcp'] = [{ HostIp: '0.0.0.0', HostPort: '5432' }]; },
  ]) { const changed = structuredClone(container); mutate(changed); assert.throws(() => assertOwnedSmokeContainer(changed, 'db', context, plan)); }

  Object.assign(plan.services.bootstrap.environment, { FILE_UPLOAD_MAX_SIZE: null, SPRING_MAIL_PASSWORD: null });
  const bootstrap = { ...structuredClone(container), Id: 'b'.repeat(64), Image: fixture.images.api.Id,
    State: { Running: false, Status: 'created' },
    Config: { ...structuredClone(fixture.images.api.Config), Labels: { ...container.Config.Labels, 'com.docker.compose.service': 'bootstrap' },
      Env: Object.entries(plan.services.bootstrap.environment).map(([key, value]) => value === null ? key : `${key}=${value}`) },
    HostConfig: { NetworkMode: context.network },
    Mounts: [{ Type: 'volume', Name: context.volume, Destination: '/app/storage', RW: true }],
    NetworkSettings: { Networks: {}, Ports: {} } };
  assertOwnedSmokeContainer(bootstrap, 'bootstrap', context, plan, { beforeStart: true });
  const absent = structuredClone(bootstrap);
  absent.Config.Env = absent.Config.Env.filter(entry => entry.includes('='));
  assertOwnedSmokeContainer(absent, 'bootstrap', context, plan, { beforeStart: true });
  for (const key of ['FILE_UPLOAD_MAX_SIZE', 'SPRING_MAIL_PASSWORD']) {
    for (const value of ['inherited-value', '']) {
      const changed = structuredClone(absent); changed.Config.Env.push(`${key}=${value}`);
      assert.throws(() => assertOwnedSmokeContainer(changed, 'bootstrap', context, plan, { beforeStart: true }),
        /effective container environment mismatch/u, 'null in the plan requires unset, including rejection of assigned empty values');
    }
  }
  for (const entries of [
    ['FILE_UPLOAD_MAX_SIZE', 'FILE_UPLOAD_MAX_SIZE'], ['FILE_UPLOAD_MAX_SIZE', 'FILE_UPLOAD_MAX_SIZE=1'],
    ['FILE_UPLOAD_MAX_SIZE=1', 'FILE_UPLOAD_MAX_SIZE'], ['__proto__', '__proto__'],
    [''], ['=value'], ['BAD KEY=value'], ['BAD\0KEY=value'], [null], [42],
  ]) {
    const changed = structuredClone(absent); changed.Config.Env.push(...entries);
    assert.throws(() => assertOwnedSmokeContainer(changed, 'bootstrap', context, plan, { beforeStart: true }),
      /ambiguous image environment/u);
  }
});

test('production smoke refuses missing cutover evidence, legacy tables, dev seed history and unprovisioned admin', () => {
  const healthy = { legacy: 0, evidence: 1, failed: 0, devSeeds: 0, provisioned: 1 };
  validateSmokeBarrier(healthy);
  for (const field of Object.keys(healthy)) assert.throws(() => validateSmokeBarrier({ ...healthy, [field]: healthy[field] ? 0 : 1 }));
});

test('production smoke checks effective edge mounts, image launch and absence of published ports before startup', () => {
  const fixture = releaseSmokeFixture(); const { context, plan, images } = fixture;
  images.edge.Config.Entrypoint = ['/docker-entrypoint.sh'];
  images.edge.Config.Cmd = ['nginx', '-g', 'daemon off;'];
  images.edge.Config.User = ''; images.edge.Config.WorkingDir = '/';
  const container = { Id: 'e'.repeat(64), Image: images.edge.Id, Created: new Date().toISOString(), State: { Running: true },
    Config: { ...structuredClone(images.edge.Config), Labels: { 'egov.release-smoke.run': context.runId,
      'com.docker.compose.project': context.project, 'com.docker.compose.service': 'edge' },
    Env: Object.entries(plan.services.edge.environment).map(([key, value]) => `${key}=${value}`) },
    HostConfig: { PortBindings: {} },
    Mounts: [{ Type: 'bind', Source: plan.services.edge.volumes[0].source, Destination: '/etc/nginx/templates/default.conf.template', RW: false }],
    NetworkSettings: { Networks: { [context.network]: { NetworkID: 'n'.repeat(64) } },
      Ports: { '8080/tcp': null, '80/tcp': null } } };
  assertOwnedSmokeContainer(container, 'edge', context, plan, { running: true });
  for (const [name, mutate] of [
    ['different source', value => { value.Mounts[0].Source = path.resolve('shared-edge.conf'); }],
    ['different destination', value => { value.Mounts[0].Destination = '/etc/nginx/nginx.conf'; }],
    ['writable bind', value => { value.Mounts[0].RW = true; }],
    ['additional bind', value => { value.Mounts.push({ ...value.Mounts[0] }); }],
    ['entrypoint override', value => { value.Config.Entrypoint = ['sh']; }],
    ['command override', value => { value.Config.Cmd = ['-c', 'sleep 999']; }],
    ['user override', value => { value.Config.User = 'unexpected'; }],
    ['working directory override', value => { value.Config.WorkingDir = '/elsewhere'; }],
    ['unexpected published target', value => { value.NetworkSettings.Ports['9090/tcp'] = [{ HostIp: '127.0.0.1', HostPort: '18080' }]; }],
    ['unexpected image port publication', value => { value.NetworkSettings.Ports['8080/tcp'] = [{ HostIp: '127.0.0.1', HostPort: '18081' }]; }],
    ['pending publication', value => { value.HostConfig.PortBindings = { '8080/tcp': [{ HostIp: '127.0.0.1', HostPort: '0' }] }; }],
    ['pending wrong target', value => { value.State = { Running: false, Status: 'created' }; value.HostConfig.NetworkMode = context.network;
      value.HostConfig.PortBindings = { '9090/tcp': [{ HostIp: '127.0.0.1', HostPort: '0' }] }; value.NetworkSettings.Networks = {}; value.NetworkSettings.Ports = {}; }],
  ]) { const changed = structuredClone(container); mutate(changed);
    assert.throws(() => assertOwnedSmokeContainer(changed, 'edge', context, plan, { beforeStart: true }), name); }
});

test('production smoke enforces readonly rootfs and exact declared tmpfs mounts on hardened services', () => {
  const fixture = releaseSmokeFixture();
  const { context, plan, images } = fixture;
  images.edge.Config.Entrypoint = ['/docker-entrypoint.sh'];
  images.edge.Config.Cmd = ['nginx', '-g', 'daemon off;'];
  images.edge.Config.User = ''; images.edge.Config.WorkingDir = '/';
  plan.services.edge.read_only = true;
  plan.services.edge.pids_limit = 64;
  plan.services.edge.tmpfs = ['/tmp:rw,noexec,nosuid,size=64m', '/etc/nginx/conf.d:rw,noexec,nosuid,size=16m,uid=101,gid=101'];
  plan.services.frontend.read_only = true;
  plan.services.frontend.pids_limit = 128;
  plan.services.frontend.tmpfs = [{ type: 'tmpfs', target: '/tmp' }, { type: 'tmpfs', target: '/app/.next/cache' }];

  const edge = {
    Id: 'e'.repeat(64), Image: images.edge.Id, Created: new Date().toISOString(), State: { Running: true },
    Config: { ...structuredClone(images.edge.Config), Labels: { 'egov.release-smoke.run': context.runId,
      'com.docker.compose.project': context.project, 'com.docker.compose.service': 'edge' },
      Env: Object.entries(plan.services.edge.environment).map(([key, value]) => `${key}=${value}`) },
    HostConfig: { ReadonlyRootfs: true, PidsLimit: 64, PortBindings: {},
      Tmpfs: { '/tmp': 'rw,noexec,nosuid,size=64m', '/etc/nginx/conf.d': 'rw,noexec,nosuid,size=16m,uid=101,gid=101' } },
    Mounts: [
      { Type: 'bind', Source: plan.services.edge.volumes[0].source, Destination: '/etc/nginx/templates/default.conf.template', RW: false },
      { Type: 'tmpfs', Destination: '/tmp' },
      { Type: 'tmpfs', Destination: '/etc/nginx/conf.d' },
    ],
    NetworkSettings: { Networks: { [context.network]: { NetworkID: 'n'.repeat(64) } }, Ports: {} },
  };
  assertOwnedSmokeContainer(edge, 'edge', context, plan, { running: true });

  const frontend = {
    Id: 'f'.repeat(64), Image: images.frontend.Id, Created: new Date().toISOString(), State: { Running: true },
    Config: { ...structuredClone(images.frontend.Config), Labels: { 'egov.release-smoke.run': context.runId,
      'com.docker.compose.project': context.project, 'com.docker.compose.service': 'frontend' },
      Env: Object.entries(plan.services.frontend.environment).map(([key, value]) => `${key}=${value}`) },
    HostConfig: { ReadonlyRootfs: true, PidsLimit: 128, PortBindings: {},
      Tmpfs: { '/tmp': 'rw', '/app/.next/cache': 'rw' } },
    Mounts: [
      { Type: 'tmpfs', Destination: '/tmp' },
      { Type: 'tmpfs', Destination: '/app/.next/cache' },
    ],
    NetworkSettings: { Networks: { [context.network]: { NetworkID: 'n'.repeat(64) } }, Ports: {} },
  };
  assertOwnedSmokeContainer(frontend, 'frontend', context, plan, { running: true });

  for (const [pattern, mutate] of [
    [/effective readonly rootfs mismatch/u, value => { value.HostConfig.ReadonlyRootfs = false; }],
    [/effective pids limit mismatch/u, value => { value.HostConfig.PidsLimit = 9999; }],
    [/tmpfs mount option mismatch/u, value => { value.HostConfig.Tmpfs['/etc/nginx/conf.d'] = 'rw,nosuid,size=16m,uid=101,gid=101'; }],
    [/tmpfs mount option mismatch/u, value => { value.HostConfig.Tmpfs['/etc/nginx/conf.d'] = 'rw,noexec,nosuid,size=16m'; }],
    [/unexpected tmpfs mount/u, value => { value.Mounts.push({ Type: 'tmpfs', Destination: '/var/cache/nginx' }); }],
    [/unexpected host tmpfs mount/u, value => { value.HostConfig.Tmpfs['/var/cache/nginx'] = 'rw'; }],
    [/missing declared tmpfs mount/u, value => { delete value.HostConfig.Tmpfs['/etc/nginx/conf.d']; }],
  ]) {
    const changed = structuredClone(edge);
    mutate(changed);
    assert.throws(() => assertOwnedSmokeContainer(changed, 'edge', context, plan, { running: true }), pattern);
  }
});

test('CI discovery stays complete even if execution arguments accidentally narrow tests', () => {
  const selection = ['--project=full-suite', 'e2e/journeys/online-polls.spec.ts', '--grep=one-test', '--no-deps'];
  assert.deepEqual(discoveryArguments(selection, true), ['--project=api-contract', '--project=full-suite', '--list', '--reporter=json']);
  assert.deepEqual(discoveryArguments(selection), [...selection, '--list', '--reporter=json']);
  const runner = readFileSync(new URL('./run-isolated-e2e.mjs', import.meta.url), 'utf8');
  const binding = /await run\('discovery',[\s\S]*?\.\.\.discoveryArguments\(selection, fullInventory\)/;
  assert.match(runner, binding);
  assert.doesNotMatch(runner.replace('...discoveryArguments(selection, fullInventory)', '...selection'), binding);
});

const now = Date.now();
const fixture = () => ({ version: 1, runId: 'a'.repeat(24), token: 'b'.repeat(64), databaseId: 'c'.repeat(64),
  createdAt: now - 1000, apiUrl: 'http://127.0.0.1:18080/api/v1', webUrl: 'http://127.0.0.1:13001',
  controlUrl: 'http://127.0.0.1:14001/verify' });
const environment = manifest => ({ NEXT_PUBLIC_API_URL: manifest.apiUrl, NEXT_PUBLIC_WEB_URL: manifest.webUrl });
const database = manifest => ({ Id: manifest.databaseId, Created: new Date(now).toISOString(), State: { Running: true },
  Config: { Labels: { 'egov.task': 'isolated-e2e', 'egov.e2e.run': manifest.runId }, Env: ['POSTGRES_DB=authz_e2e', 'POSTGRES_USER=egov'] },
  HostConfig: { Tmpfs: { '/var/lib/postgresql/data': 'rw' } }, Mounts: [{ Type: 'tmpfs' }],
  NetworkSettings: { Ports: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '15433' }] } } });

test('owned fresh tmpfs database and matching explicit loopback manifest pass', () => {
  const manifest = fixture();
  assert.equal(validateIsolationManifest(manifest, environment(manifest), now), manifest);
  assert.equal(assertOwnedDatabase(database(manifest), manifest), '15433');
});
test('remote, credential-bearing, redirected, missing and expired target descriptors fail closed', () => {
  for (const apiUrl of ['https://shared.example/api/v1', 'http://127.0.0.1:8080/api/v1?target=remote',
    'http://user:secret@127.0.0.1:8080/api/v1', 'http://localhost:8080/api/v1']) {
    const manifest = { ...fixture(), apiUrl };
    assert.throws(() => validateIsolationManifest(manifest, environment(manifest), now), /isolation verification failed/);
  }
  assert.throws(() => validateIsolationManifest(fixture(), {}, now));
  assert.throws(() => validateIsolationManifest({ ...fixture(), createdAt: now - 7 * 3600000 }, environment(fixture()), now));
  assert.throws(() => validateIsolationManifest({ ...fixture(), controlUrl: 'https://remote.invalid/verify' }, environment(fixture()), now));
});
test('unknown identity, reused run/container/storage, remote binding and stopped runtime are rejected', () => {
  const manifest = fixture();
  const changes = [
    value => { value.Id = 'd'.repeat(64); },
    value => { value.Config.Labels['egov.e2e.run'] = 'e'.repeat(24); },
    value => { value.Created = new Date(now - 60000).toISOString(); },
    value => { value.Mounts = [{ Type: 'volume', Name: 'shared-db' }]; },
    value => { value.HostConfig.Tmpfs = {}; },
    value => { value.Config.Env[0] = 'POSTGRES_DB=egovdb'; },
    value => { value.NetworkSettings.Ports['5432/tcp'][0].HostIp = '0.0.0.0'; },
    value => { value.State.Running = false; },
  ];
  for (const change of changes) { const actual = database(manifest); change(actual); assert.throws(() => assertOwnedDatabase(actual, manifest)); }
});
test('closed environment removes inherited datasource, proxy, Java/Node injection and arbitrary app settings', () => {
  assert.deepEqual(closedEnvironment({ PATH: 'tools', JAVA_HOME: 'jdk', ProgramFiles: 'programs', ProgramW6432: 'native-programs',
    PROGRAMFILES_SECRET: 'remote', DB_URL: 'remote', SPRING_APPLICATION_JSON: 'remote',
    NODE_OPTIONS: '--require=unsafe', JAVA_TOOL_OPTIONS: 'unsafe', HTTPS_PROXY: 'remote', JWT_SECRET: 'remote', BACKEND_API_URL: 'remote',
    MFA_KEYS_JSON: 'foreign', MFA_ACTIVE_KEY_ID: 'foreign', MFA_REQUIRE_PROTECTED: 'true',
    NURI_SECURITY_MFA_KEYS_JSON: 'foreign', NURI_SECURITY_MFA_REQUIRE_PROTECTED: 'true',
    NEXT_PUBLIC_API_URL: 'remote', DOCKER_HOST: 'tcp://remote:2375', PLAYWRIGHT_JSON_OUTPUT_FILE: 'report.json' }),
  { PATH: 'tools', JAVA_HOME: 'jdk', ProgramFiles: 'programs', ProgramW6432: 'native-programs', PLAYWRIGHT_JSON_OUTPUT_FILE: 'report.json' });
});

test('isolated MFA uses a fresh 256-bit key and never inherits an enforced or external keyring', () => {
  const first = createIsolatedMfaEnvironment(); const second = createIsolatedMfaEnvironment();
  assert.deepEqual(Object.keys(first).sort(), ['MFA_ACTIVE_KEY_ID', 'MFA_KEYS_JSON', 'MFA_REQUIRE_PROTECTED']);
  assert.equal(first.MFA_ACTIVE_KEY_ID, 'e2e'); assert.equal(first.MFA_REQUIRE_PROTECTED, 'false');
  const keys = JSON.parse(first.MFA_KEYS_JSON);
  assert.deepEqual(Object.keys(keys), ['e2e']);
  assert.equal(Buffer.from(keys.e2e, 'base64').length, 32);
  assert.ok(Buffer.from(keys.e2e, 'base64').toString('base64') === keys.e2e);
  assert.ok(first.MFA_KEYS_JSON !== second.MFA_KEYS_JSON);
});

test('isolated JWT generates disposable P-256 signing and verify keypairs cleanly separated by service', () => {
  const first = createIsolatedJwtEnvironment();
  const second = createIsolatedJwtEnvironment();
  // ADR-0060 2차: HMAC 서명 비밀(JWT_SECRET)은 어느 쪽에도 없다 — 프런트는 공개키만 받는다.
  assert.deepEqual(Object.keys(first.api).sort(), ['JWT_SIGNING_ACTIVE_KID', 'JWT_SIGNING_KEYS_JSON']);
  assert.deepEqual(Object.keys(first.frontend).sort(), ['JWT_VERIFY_KEYS_JSON']);
  assert.notEqual(first.api.JWT_SIGNING_KEYS_JSON, second.api.JWT_SIGNING_KEYS_JSON);

  const kid = first.api.JWT_SIGNING_ACTIVE_KID;
  const privDer = Buffer.from(JSON.parse(first.api.JWT_SIGNING_KEYS_JSON)[kid], 'base64');
  const pubDer = Buffer.from(JSON.parse(first.frontend.JWT_VERIFY_KEYS_JSON)[kid], 'base64');
  const payload = Buffer.from('adr-0060-probe');
  const signature = signCrypto('sha256', payload, { key: privDer, format: 'der', type: 'pkcs8' });
  assert.equal(verifyCrypto('sha256', payload, { key: pubDer, format: 'der', type: 'spki' }, signature), true);
});

function mfaWiringSources() {
  return Object.fromEntries(['scripts/run-isolated-e2e.mjs', '.github/workflows/ci.yml', 'docker-compose.authz-e2e.yml']
    .map(file => [file, readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')]));
}

function assertMfaWiring(sources) {
  const runner = sources['scripts/run-isolated-e2e.mjs'];
  assert.match(runner, /MFA_KEYS_JSON: JSON\.stringify\(\{ e2e: randomBytes\(32\)\.toString\('base64'\) \}\)/u);
  assert.match(runner, /MFA_REQUIRE_PROTECTED: 'false'/u);
  assert.match(runner, /const apiEnvironment = \{ \.\.\.clean,[\s\S]*?\.\.\.createIsolatedMfaEnvironment\(\),/u);
  const job = sources['.github/workflows/ci.yml'].match(/^  e2e-tests:\n([\s\S]*?)(?=^  [a-zA-Z0-9_-]+:)/mu)?.[1];
  assert.ok(job);
  assert.match(job, /COMPOSE_FILE: docker-compose\.yml:docker-compose\.authz-e2e\.yml/u);
  const step = job.match(/- name: Generate isolated MFA keyring[^\n]*\n[\s\S]*?(?=\n      - name:)/u)?.[0];
  assert.ok(step);
  assert.ok(job.indexOf('Generate isolated MFA keyring') < job.indexOf('node scripts/e2e-compose-preflight.mjs'));
  assert.match(step, /const environment = createIsolatedMfaEnvironment\(\);/u);
  assert.match(step, /Object\.values\(JSON\.parse\(environment\.MFA_KEYS_JSON\)\)\) console\.log\(`::add-mask::\$\{value\}`\)/u);
  assert.match(step, /console\.log\(`::add-mask::\$\{environment\.MFA_KEYS_JSON\}`\)/u);
  assert.ok(step.indexOf('::add-mask::') < step.indexOf('appendFileSync(process.env.GITHUB_ENV'));
  const overlay = sources['docker-compose.authz-e2e.yml'];
  for (const key of ['MFA_ACTIVE_KEY_ID', 'MFA_KEYS_JSON']) assert.ok(overlay.includes(key + ': ${' + key + ':-}'));
  assert.match(overlay, /^      MFA_REQUIRE_PROTECTED: "false"$/mu);
  return step;
}

test('local and CI execution wire fresh MFA into the API, and missing generation, masking or injection is red', () => {
  const sources = mfaWiringSources(); assertMfaWiring(sources);
  for (const [file, before, after] of [
    ['scripts/run-isolated-e2e.mjs', 'randomBytes(32).toString(\'base64\')', 'randomBytes(16).toString(\'base64\')'],
    ['scripts/run-isolated-e2e.mjs', '...createIsolatedMfaEnvironment(),', ''],
    ['.github/workflows/ci.yml', 'const environment = createIsolatedMfaEnvironment();', 'const environment = process.env;'],
    ['.github/workflows/ci.yml', '      - name: Generate isolated MFA keyring',
      '      - name: Premature startup\n        run: node scripts/e2e-compose-preflight.mjs\n\n      - name: Generate isolated MFA keyring'],
    ['.github/workflows/ci.yml', 'console.log(`::add-mask::${value}`)', 'void value'],
    ['.github/workflows/ci.yml', 'console.log(`::add-mask::${environment.MFA_KEYS_JSON}`)', 'void environment.MFA_KEYS_JSON'],
    ['docker-compose.authz-e2e.yml', 'MFA_KEYS_JSON: ${MFA_KEYS_JSON:-}', 'MFA_KEYS_JSON:'],
    ['docker-compose.authz-e2e.yml', 'MFA_REQUIRE_PROTECTED: "false"', 'MFA_REQUIRE_PROTECTED: "true"'],
  ]) {
    const changed = { ...sources, [file]: sources[file].replace(before, after) };
    assert.notEqual(changed[file], sources[file]);
    assert.throws(() => assertMfaWiring(changed), { name: 'AssertionError' });
  }
});

test('the actual CI MFA generation script masks values before private environment handoff without inheriting keys', () => {
  const step = assertMfaWiring(mfaWiringSources());
  const code = step.match(/node --input-type=module <<'NODE'\n([\s\S]*?)\n          NODE/u)?.[1];
  assert.ok(code);
  const directory = mkdtempSync(path.join(tmpdir(), 'e2e-mfa-env-'));
  const file = path.join(directory, 'github-env');
  try {
    const output = execFileSync(process.execPath, ['--input-type=module', '-e', code], {
      cwd: new URL('..', import.meta.url), encoding: 'utf8',
      env: { ...closedEnvironment(), GITHUB_ENV: file, MFA_ACTIVE_KEY_ID: 'inherited', MFA_KEYS_JSON: 'inherited', MFA_REQUIRE_PROTECTED: 'true' },
    });
    const values = Object.fromEntries(readFileSync(file, 'utf8').trim().split('\n').map(line => {
      const separator = line.indexOf('='); return [line.slice(0, separator), line.slice(separator + 1)];
    }));
    assert.equal(values.MFA_ACTIVE_KEY_ID, 'e2e'); assert.equal(values.MFA_REQUIRE_PROTECTED, 'false');
    const keys = JSON.parse(values.MFA_KEYS_JSON); assert.deepEqual(Object.keys(keys), ['e2e']);
    assert.equal(Buffer.from(keys.e2e, 'base64').length, 32);
    const emitted = output.trim().split('\n');
    assert.equal(emitted.length, 2);
    assert.ok(emitted[0] === `::add-mask::${keys.e2e}`);
    assert.ok(emitted[1] === `::add-mask::${values.MFA_KEYS_JSON}`);
  } finally {
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(tmpdir()));
    rmSync(directory, { recursive: true, force: true });
  }
});
test('dotenv contents are never read and unexpected production rewrites are refused', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'e2e-isolation-'));
  try {
    writeFileSync(path.join(directory, '.env.example'), 'example'); assert.doesNotThrow(() => assertNoDotEnv(directory));
    writeFileSync(path.join(directory, '.env'), 'DB_URL=remote'); assert.throws(() => assertNoDotEnv(directory));
  } finally { rmSync(directory, { recursive: true, force: true }); }
  const apiUrl = fixture().apiUrl;
  const routes = { rewrites: { beforeFiles: [], afterFiles: [
    { source: '/api/v1/:path*', destination: `${apiUrl}/:path*` },
    { source: '/actuator/:path*', destination: 'http://127.0.0.1:18080/actuator/:path*' },
    { source: '/ws/:path*', destination: 'http://127.0.0.1:18080/ws/:path*' },
  ], fallback: [] } };
  assert.doesNotThrow(() => assertBuildTarget(routes, apiUrl));
  routes.rewrites.afterFiles[0].destination = 'https://remote.invalid/:path*';
  assert.throws(() => assertBuildTarget(routes, apiUrl));
});
test('manifest requires a matching live owner, rejects replay/foreign attestation, and refuses unknown execution', async () => {
  await assert.rejects(assertIsolatedTarget({}), /isolation verification failed/);
  const directory = mkdtempSync(path.join(tmpdir(), 'e2e-live-owner-'));
  const manifest = fixture();
  let ready = true;
  const server = createServer((request, response) => {
    assert.equal(request.headers.authorization, `Bearer ${manifest.token}`);
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ ready, runId: manifest.runId, databaseId: manifest.databaseId }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  manifest.controlUrl = `http://127.0.0.1:${server.address().port}/verify`;
  const file = path.join(directory, 'runtime.json'); writeFileSync(file, JSON.stringify(manifest));
  const env = { ...environment(manifest), E2E_ISOLATION_MANIFEST: file };
  try {
    assert.equal((await assertIsolatedTarget(env)).runId, manifest.runId);
    ready = false; await assert.rejects(assertIsolatedTarget(env));
    await new Promise(resolve => server.close(resolve));
    await assert.rejects(assertIsolatedTarget(env));
  } finally { if (server.listening) await new Promise(resolve => server.close(resolve)); rmSync(directory, { recursive: true, force: true }); }
});

// 회차 키링 고정물은 실제 P-256 PKCS#8 개인키다 — 검사가 키를 판독하므로 임의 바이트는 통과하지 않는다.
const FIXTURE_ES256_PKCS8 = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');

function composeFixture() {
  const env = { CI: 'true', GITHUB_ACTIONS: 'true', GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '2', COMPOSE_PROJECT_NAME: 'egov-e2e-123-2-0' };
  const project = env.COMPOSE_PROJECT_NAME;
  const network = { Id: 'network', Name: `${project}_egov-net`, Labels: { 'com.docker.compose.project': project } };
  const container = service => ({ Id: service === 'db' ? 'a'.repeat(64) : 'b'.repeat(64), Created: new Date(now).toISOString(), State: { Running: true },
    Config: { Labels: { 'com.docker.compose.project': project, 'com.docker.compose.service': service }, Env: [] },
    NetworkSettings: { Networks: { [network.Name]: { NetworkID: network.Id, Aliases: [service] } }, Ports: { '8080/tcp': [{ HostIp: '0.0.0.0', HostPort: '8080' }] } }, Mounts: [] });
  const db = container('db'); const api = container('api');
  api.Config.Entrypoint = ['sh', '-c', 'exec java $JAVA_OPTS -jar app.jar'];
  api.Config.Cmd = null;
  api.HostConfig = { ExtraHosts: null };
  db.Config.Env = ['POSTGRES_DB=authz_e2e', 'POSTGRES_USER=egov', 'POSTGRES_PASSWORD=synthetic'];
  const url = 'jdbc:postgresql://db:5432/authz_e2e';
  api.Config.Env = ['SPRING_PROFILES_ACTIVE=e2e', 'NURI_AUTHORIZATION_ISOLATED_CUTOVER=true',
    'NURI_AUTHORIZATION_DISPOSABLE_DATABASE_ACK=CONFIRMED_DISPOSABLE_AUTHZ_DATABASE',
    'JWT_SIGNING_ACTIVE_KID=e2e-es256',
    `JWT_SIGNING_KEYS_JSON=${JSON.stringify({ 'e2e-es256': FIXTURE_ES256_PKCS8 })}`,
    'JAVA_OPTS=-Xms512m -Xmx512m -XX:+UseParallelGC',
    `SPRING_APPLICATION_JSON=${JSON.stringify({ spring: { datasource: { url, 'jdbc-url': url, hikari: { 'jdbc-url': url }, username: 'egov', password: 'synthetic' } } })}`];
  db.Mounts = [{ Type: 'volume', Destination: '/var/lib/postgresql/data', Name: `${project}-database` }];
  const volume = { Name: `${project}-database`, CreatedAt: new Date(now).toISOString(),
    Driver: 'local', Scope: 'local', Options: null, Labels: { 'com.docker.compose.project': project } };
  return { env, db, api, volume, network };
}
test('CI compose validates actual isolated datasource, owned volume/network and exact GitHub run identity', () => {
  const values = composeFixture();
  assert.equal(assertOwnedComposeRuntime(values.db, values.api, values.volume, values.network, values.env, now).databaseId, values.db.Id);
  const changes = [
    value => { value.env.GITHUB_ACTIONS = 'false'; },
    value => { value.env.GITHUB_RUN_ATTEMPT = '3'; },
    value => { value.volume.Labels['com.docker.compose.project'] = 'old-shared'; },
    value => { value.volume.CreatedAt = new Date(now - 7 * 3600000).toISOString(); },
    value => { value.api.Config.Env[value.api.Config.Env.length - 1] = value.api.Config.Env.at(-1).replaceAll('db:5432', 'remote:5432'); },
    value => { value.api.NetworkSettings.Networks = {}; },
    value => { value.api.Config.Env.push('SPRING_CONFIG_LOCATION=file:/shared-config/'); },
    // 회차마다 만든 서명 키링이 없으면(저장소의 개발용 키쌍으로 도는 API) 소유 증명이 아니다
    value => { value.api.Config.Env = value.api.Config.Env.filter(entry => !entry.startsWith('JWT_SIGNING_KEYS_JSON=')); },
    value => { value.api.Config.Env = value.api.Config.Env.filter(entry => !entry.startsWith('JWT_SIGNING_ACTIVE_KID=')); },
    // 존재만으로는 부족하다 — 백엔드가 그 키로 기동할 수 있어야 한다(2026-11-25 Codex 검토)
    value => { value.api.Config.Env = value.api.Config.Env.map(entry => entry.startsWith('JWT_SIGNING_KEYS_JSON=') ? `JWT_SIGNING_KEYS_JSON=${JSON.stringify({ 'e2e-es256': randomBytes(32).toString('base64') })}` : entry); },
    value => { value.api.Config.Env = value.api.Config.Env.map(entry => entry.startsWith('JWT_SIGNING_ACTIVE_KID=') ? 'JWT_SIGNING_ACTIVE_KID=other-kid' : entry); },
  ];
  for (const change of changes) { const changed = composeFixture(); change(changed); assert.throws(() => assertOwnedComposeRuntime(changed.db, changed.api, changed.volume, changed.network, changed.env, now)); }
});

test('회차 서명 키링 판독: 활성 kid 가 JSON 에 있고 P-256 PKCS#8 개인키일 때만 기동 가능한 키링이다', () => {
  const keyring = kid => JSON.stringify({ [kid]: FIXTURE_ES256_PKCS8 });
  assert.equal(usableSigningKeyring('e2e-es256', keyring('e2e-es256')), true);
  const p384 = generateKeyPairSync('ec', { namedCurve: 'P-384' }).privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
  const spki = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  for (const [name, kid, json] of [
    ['임의 32바이트', 'k', JSON.stringify({ k: randomBytes(32).toString('base64') })],
    ['활성 kid 가 키링에 없음', 'k', keyring('other')],
    ['JSON 이 아님', 'k', 'k=' + FIXTURE_ES256_PKCS8],
    ['배열 키링', 'k', JSON.stringify([FIXTURE_ES256_PKCS8])],
    ['P-384 키', 'k', JSON.stringify({ k: p384 })],
    ['RSA 키', 'k', JSON.stringify({ k: rsa })],
    ['개인키 자리에 공개키', 'k', JSON.stringify({ k: spki })],
    ['kid 형식 밖', 'k k', JSON.stringify({ 'k k': FIXTURE_ES256_PKCS8 })],
    ['kid 없음', undefined, keyring('k')],
    // 활성 항목이 정상이어도 백엔드는 모든 항목을 판독하고 16개까지만 받는다
    ['손상된 이전 키', 'k', JSON.stringify({ k: FIXTURE_ES256_PKCS8, old: randomBytes(32).toString('base64') })],
    ['형식 밖 이전 kid', 'k', JSON.stringify({ k: FIXTURE_ES256_PKCS8, 'old kid': FIXTURE_ES256_PKCS8 })],
    ['줄바꿈으로 감싼 이전 키(백엔드 디코더가 거부)', 'k', JSON.stringify({ k: FIXTURE_ES256_PKCS8, old: FIXTURE_ES256_PKCS8.replace(/(.{64})/gu, '$1\n') })],
    ['17개 키링', 'k0', JSON.stringify(Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`k${i}`, FIXTURE_ES256_PKCS8])))],
  ]) assert.equal(usableSigningKeyring(kid, json), false, name);
  assert.equal(usableSigningKeyring('k0', JSON.stringify(Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`k${i}`, FIXTURE_ES256_PKCS8])))), true,
    '16개까지는 받는다');
  // 백엔드가 받는 꼴은 사전 검사도 받는다 — 앞뒤 공백(trim), 패딩 생략
  assert.equal(usableSigningKeyring('k', JSON.stringify({ k: ` ${FIXTURE_ES256_PKCS8}\n` })), true, '앞뒤 공백');
  assert.equal(usableSigningKeyring('k', JSON.stringify({ k: FIXTURE_ES256_PKCS8.replace(/=+$/u, '') })), true, '패딩 생략');
});

test('CI API launch cannot replace inspected datasource through JVM, application arguments, or alternate configuration', () => {
  const assertRejected = change => {
    const value = composeFixture();
    change(value);
    assert.throws(() => assertOwnedComposeRuntime(value.db, value.api, value.volume, value.network, value.env, now));
  };
  for (const option of [
    '-Dspring.application.json={}', '-Dspring.datasource.jdbc-url=jdbc:postgresql://remote.invalid/shared',
    '-Dspring.config.location=file:/shared/', '--spring.config.location=file:/shared/',
    '-javaagent:/shared/agent.jar', '-agentpath:/shared/agent.so', '@shared.args',
    '-cp /shared/classes', '-Xbootclasspath/a:/shared/classes', '-jar /shared/app.jar',
  ]) {
    assertRejected(value => {
      value.api.Config.Env = value.api.Config.Env.filter(entry => !entry.startsWith('JAVA_OPTS='));
      value.api.Config.Env.push(`JAVA_OPTS=${option}`);
    });
  }
  for (const argument of ['--spring.application.json={}', '--spring.datasource.url=jdbc:postgresql://remote.invalid/shared', '@shared.args']) {
    assertRejected(value => { value.api.Config.Cmd = [argument]; });
    assertRejected(value => { value.api.Config.Entrypoint.push(argument); });
  }
  assertRejected(value => { value.api.Config.Entrypoint = ['java', '-Dspring.application.json={}', '-jar', 'app.jar']; });
  for (const entry of [
    'JAVA_TOOL_OPTIONS=-javaagent:/shared/agent.jar', 'JDK_JAVA_OPTIONS=@shared.args', '_JAVA_OPTIONS=-Dspring.application.json={}',
    'SPRING_DATASOURCE_DATA_SOURCE_CLASS_NAME=example.SharedDataSource', 'SPRING_FLYWAY_URL=jdbc:postgresql://remote.invalid/shared',
    'SPRING_LIQUIBASE_URL=jdbc:postgresql://remote.invalid/shared', 'SPRING_CONFIG_IMPORT=file:/shared/config.yml',
    'LD_PRELOAD=/shared/override.so',
  ]) assertRejected(value => { value.api.Config.Env.push(entry); });
  for (const section of [
    { flyway: { url: 'jdbc:postgresql://remote.invalid/shared' } },
    { config: { import: 'file:/shared/config.yml' } },
  ]) assertRejected(value => {
    const index = value.api.Config.Env.findIndex(entry => entry.startsWith('SPRING_APPLICATION_JSON='));
    const application = JSON.parse(value.api.Config.Env[index].slice('SPRING_APPLICATION_JSON='.length));
    Object.assign(application.spring, section);
    value.api.Config.Env[index] = `SPRING_APPLICATION_JSON=${JSON.stringify(application)}`;
  });
  assertRejected(value => {
    const index = value.api.Config.Env.findIndex(entry => entry.startsWith('SPRING_APPLICATION_JSON='));
    const application = JSON.parse(value.api.Config.Env[index].slice('SPRING_APPLICATION_JSON='.length));
    application['spring.datasource.jdbc-url'] = 'jdbc:postgresql://remote.invalid/shared';
    value.api.Config.Env[index] = `SPRING_APPLICATION_JSON=${JSON.stringify(application)}`;
  });
  const safe = composeFixture();
  safe.api.Config.Env = safe.api.Config.Env.filter(entry => !entry.startsWith('JAVA_OPTS='));
  safe.api.Config.Env.push('JAVA_OPTS=-Xms256m -Xmx2g -Xss1m -XX:+UseParallelGC');
  assert.doesNotThrow(() => assertOwnedComposeRuntime(safe.db, safe.api, safe.volume, safe.network, safe.env, now));
});

test('CI ownership rejects remote volume drivers/options and host aliases that redirect the db name', () => {
  for (const change of [
    value => { value.volume.Driver = 'remote-storage'; },
    value => { value.volume.Options = { type: 'nfs', o: 'addr=192.0.2.1', device: ':/shared' }; },
    value => { value.volume.Options = { type: 'none', o: 'bind', device: '/shared/postgres' }; },
    value => { value.volume.CreatedAt = new Date(now + 60000).toISOString(); },
    value => { value.api.HostConfig.ExtraHosts = ['db:192.0.2.1']; },
    value => { value.api.HostConfig.NetworkMode = 'host'; },
  ]) {
    const value = composeFixture(); change(value);
    assert.throws(() => assertOwnedComposeRuntime(value.db, value.api, value.volume, value.network, value.env, now));
  }
});

function composePlanFixture() {
  const values = composeFixture();
  const project = values.env.COMPOSE_PROJECT_NAME;
  const toEnvironment = container => Object.fromEntries(container.Config.Env.map(entry => {
    const separator = entry.indexOf('='); return [entry.slice(0, separator), entry.slice(separator + 1)];
  }));
  const apiEnvironment = toEnvironment(values.api);
  delete apiEnvironment.JAVA_OPTS;
  const apiImage = { Id: `sha256:${'c'.repeat(64)}`, Config: {
    Entrypoint: values.api.Config.Entrypoint, Cmd: null,
    Env: ['PATH=/usr/bin:/bin', 'JAVA_OPTS=-Xms512m -Xmx512m -XX:+UseParallelGC'],
  } };
  return { env: values.env, apiImage, plan: {
    name: project,
    services: {
      db: { image: `postgres:17@sha256:${'a'.repeat(64)}`, environment: toEnvironment(values.db),
        networks: { 'egov-net': null }, volumes: [{ type: 'volume', source: 'postgres_data', target: '/var/lib/postgresql/data' }] },
      api: { image: 'egov-enterprise-api:local', environment: apiEnvironment,
        networks: { 'egov-net': null }, depends_on: { db: { condition: 'service_healthy' } },
        volumes: [{ type: 'volume', source: 'attachment_storage', target: '/app/storage' }] },
    },
    volumes: { postgres_data: { name: `${project}-database` }, attachment_storage: { name: `${project}-attachments` } },
    networks: { 'egov-net': { name: `${project}_egov-net`, driver: 'bridge', ipam: { driver: 'default' } } },
  } };
}

test('rendered CI Compose preflight validates the closed overlay before any service starts', () => {
  const { plan, env, apiImage } = composePlanFixture();
  assert.equal(validateComposePlan(plan, env, apiImage), true);
  plan.services.api.image = env.API_IMAGE_REF = 'egov-enterprise-api:e2e';
  assert.equal(validateComposePlan(plan, env, apiImage), true);
  const source = readFileSync(new URL('./e2e-compose-preflight.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(readFileSync(new URL('./e2e-isolation.mjs', import.meta.url), 'utf8'), /import\.meta|node:url|node:child_process/);
  assert.match(source, /COMPOSE_DISABLE_ENV_FILE: 'true'/);
  assert.match(source, /'compose', 'config', '--no-env-resolution', '--format', 'json', 'db', 'api'/);
  assert.match(source, /'image', 'inspect', '--', plan\.services\.api\.image/);
  assert.match(source, /validateComposePlan\(plan, environment, apiImage, root\)/);
  assert.match(source, /stdio: \['ignore', 'pipe', 'pipe'\]/);
  assert.doesNotMatch(source, /console\.(?:log|error)\((?:plan|environment|error)/);
});

test('pre-start Compose verification rejects remote datasource, migration, launcher, host, and storage substitutions', () => {
  const changes = [
    value => { value.plan.name = 'shared-project'; },
    value => { value.env.GITHUB_ACTIONS = 'false'; },
    value => { value.plan.services.db.image = 'postgres:17'; },
    value => { value.plan.services.api.image = 'other-api:latest'; },
    value => { value.plan.services.api.environment.SPRING_APPLICATION_JSON = value.plan.services.api.environment.SPRING_APPLICATION_JSON.replaceAll('db:5432', 'remote.invalid:5432'); },
    value => { value.plan.services.api.environment.SPRING_FLYWAY_URL = 'jdbc:postgresql://remote.invalid/shared'; },
    value => { value.plan.services.api.environment.JAVA_OPTS = '-Dspring.application.json={}'; },
    value => { value.plan.services.api.command = ['--spring.datasource.url=jdbc:postgresql://remote.invalid/shared']; },
    value => { value.plan.services.api.entrypoint = ['java', '-jar', 'other.jar']; },
    value => { value.plan.services.db.entrypoint = ['remote-proxy']; },
    value => { value.plan.services.api.env_file = [{ path: '/shared/.env' }]; },
    value => { value.plan.services.api.extra_hosts = ['db:192.0.2.1']; },
    value => { value.plan.services.api.dns = ['192.0.2.1']; },
    value => { value.plan.services.api.network_mode = 'host'; },
    value => { value.plan.services.api.networks = { shared: null }; },
    value => { value.plan.services.api.depends_on.foreign = {}; },
    value => { value.plan.services.api.configs = [{ source: 'shared-config' }]; },
    value => { value.plan.services.db.volumes[0].type = 'bind'; },
    value => { value.plan.services.db.volumes[0].source = '/shared/postgres'; },
    value => { value.plan.volumes.postgres_data.name = 'existing-production-data'; },
    value => { value.plan.volumes.postgres_data.external = true; },
    value => { value.plan.volumes.postgres_data.driver_opts = { type: 'nfs', o: 'addr=192.0.2.1', device: ':/shared' }; },
    value => { value.plan.volumes.attachment_storage.external = true; },
    value => { value.plan.networks['egov-net'].external = true; },
    value => { value.plan.networks['egov-net'].driver = 'overlay'; },
    value => { value.plan.networks['egov-net'].name = 'existing-network'; },
  ];
  for (const change of changes) {
    const value = composePlanFixture(); change(value);
    assert.throws(() => validateComposePlan(value.plan, value.env, value.apiImage), /isolation verification failed/);
  }
});

test('pre-start verification requires actual image configuration and rejects image-level launcher and environment overrides', () => {
  const changes = [
    value => { value.apiImage = undefined; },
    value => { value.apiImage.Id = 'unknown'; },
    value => { delete value.apiImage.Config; },
    value => { value.apiImage.Config.Env = null; },
    value => { value.apiImage.Config.Env.push('JAVA_OPTS=-Dspring.application.json={}'); },
    value => { value.apiImage.Config.Env = ['INVALID_ENVIRONMENT']; },
    value => { value.apiImage.Config.Entrypoint = ['java', '-jar', 'app.jar', '--spring.datasource.url=jdbc:postgresql://remote.invalid/shared']; },
    value => { value.apiImage.Config.Cmd = ['--spring.config.location=file:/shared/']; },
    value => { value.apiImage.Config.Env = ['JAVA_OPTS=-Dspring.datasource.jdbc-url=jdbc:postgresql://remote.invalid/shared']; },
  ];
  for (const entry of [
    'JAVA_TOOL_OPTIONS=-javaagent:/shared/agent.jar', 'JDK_JAVA_OPTIONS=@shared.args',
    '_JAVA_OPTIONS=-Dspring.application.json={}', 'SPRING_CONFIG_IMPORT=file:/shared/config.yml',
    'SPRING_DATASOURCE_URL=jdbc:postgresql://remote.invalid/shared',
    'SPRING_FLYWAY_URL=jdbc:postgresql://remote.invalid/shared',
    'SPRING_LIQUIBASE_URL=jdbc:postgresql://remote.invalid/shared', 'LD_PRELOAD=/shared/override.so',
  ]) changes.push(value => { value.apiImage.Config.Env.push(entry); });
  for (const change of changes) {
    const value = composePlanFixture(); change(value);
    assert.throws(() => validateComposePlan(value.plan, value.env, value.apiImage), /isolation verification failed/);
  }
});

test('image defaults and explicit Compose environment use container precedence before datasource verification', () => {
  const value = composePlanFixture();
  value.apiImage.Config.Env.push('SPRING_PROFILES_ACTIVE=prod', 'SPRING_APPLICATION_JSON={}');
  value.plan.services.api.environment.JAVA_OPTS = '-Xms256m -Xmx1g';
  assert.equal(validateComposePlan(value.plan, value.env, value.apiImage), true);
  value.plan.services.api.environment.SPRING_APPLICATION_JSON = null;
  assert.throws(() => validateComposePlan(value.plan, value.env, value.apiImage), /isolation verification failed/);
});


test('both CI launchers execute Compose preflight before application startup', () => {
  const verifyOrder = source => {
    const lines = source.split(/\r?\n/).map(line => line.trim());
    const preflights = lines.flatMap((line, index) => line === 'node scripts/e2e-compose-preflight.mjs' ? [index] : []);
    const startups = lines.flatMap((line, index) => /^docker compose up(?: |$)/.test(line) ? [index] : []);
    assert.equal(preflights.length, 1);
    assert.equal(startups.length, 1);
    assert.ok(preflights[0] < startups[0]);
  };
  for (const name of ['ci.yml', 'update-visual-baseline.yml']) {
    const source = readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8');
    verifyOrder(source);
    assert.throws(() => verifyOrder(source.replace('node scripts/e2e-compose-preflight.mjs', 'echo node scripts/e2e-compose-preflight.mjs')));
    assert.throws(() => verifyOrder(source.replace('node scripts/e2e-compose-preflight.mjs', '# node scripts/e2e-compose-preflight.mjs')));
  }
});

// GAP-COMPOSE-003: 재사용 생성물은 V2 체인 대신 전환을 마친 V1_0 기준선 번들로 시작해, 리허설(target 2.99)을 켜면 기동이 멈췄다.
test('the authorization rehearsal runs only on the V2 chain, stays off for a baseline bundle and stops when it cannot tell', t => {
  const project = files => {
    const root = mkdtempSync(path.join(tmpdir(), 'rehearsal-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    for (const [directory, names] of Object.entries(files)) {
      mkdirSync(path.join(root, directory), { recursive: true });
      for (const name of names) writeFileSync(path.join(root, directory, name), '');
    }
    return root;
  };
  const multi = 'api-server/src/main/resources/db/migration';
  assert.equal(rehearsesAuthorizationContract(project({ [multi]: ['V2_0__baseline.sql', 'V2_98__expand.sql', 'V2_99__seed.sql', 'R__seed_demo.sql'] })), true);
  assert.equal(rehearsesAuthorizationContract(project({ [multi]: ['V1_0__baseline.sql', 'V1_1__seed_meta_standard.sql', 'R__seed_framework.sql'] })), false);
  const bundle = project({ 'src/main/resources/db/migration': ['V1_0__baseline.sql'] });
  assert.equal(rehearsesAuthorizationContract(bundle), false, '단일모듈 배치');
  const { plan, env, apiImage } = composePlanFixture();
  const validate = () => validateComposePlan(plan, env, apiImage, bundle);
  assert.throws(validate, /isolation verification failed/);
  delete plan.services.api.environment.NURI_AUTHORIZATION_ISOLATED_CUTOVER;
  assert.throws(validate, /isolation verification failed/);
  delete plan.services.api.environment.NURI_AUTHORIZATION_DISPOSABLE_DATABASE_ACK;
  assert.equal(validate(), true);
  assert.throws(() => validateComposePlan(plan, env, apiImage), /isolation verification failed/);
  const runtime = composeFixture();
  const inspect = () => assertOwnedComposeRuntime(runtime.db, runtime.api, runtime.volume, runtime.network, runtime.env, now, bundle);
  assert.throws(inspect, /isolation verification failed/);
  runtime.api.Config.Env = runtime.api.Config.Env.filter(entry => !entry.startsWith('NURI_AUTHORIZATION_'));
  assert.doesNotThrow(inspect);
  // V2 체인에서 V2_99 가 사라지면 리허설을 조용히 끄지 않고 멈춘다. 둘 다 있어도 정할 수 없다.
  assert.throws(() => rehearsesAuthorizationContract(project({ [multi]: ['V2_0__baseline.sql', 'V2_98__expand.sql'] })), /정하지 못했다\(V2_99 없음, V1_0 기준선 없음\)/);
  assert.throws(() => rehearsesAuthorizationContract(project({ [multi]: ['V1_0__baseline.sql', 'V2_99__seed.sql'] })), /정하지 못했다\(V2_99 있음, V1_0 기준선 있음\)/);
  assert.throws(() => rehearsesAuthorizationContract(project({})), /마이그레이션 폴더를 찾지 못했다/);
  assert.throws(() => rehearsesAuthorizationContract(project({ [multi]: ['V1_0__baseline.sql'], 'src/main/resources/db/migration': ['V2_99__seed.sql'] })), /마이그레이션 폴더가 둘이다/, '한쪽 배치만 보고 다른 쪽 V2 체인을 놓치지 않는다');
  // 원본 저장소는 V2 체인이라 리허설을 켠다.
  assert.equal(rehearsesAuthorizationContract(process.cwd()), true);
});
