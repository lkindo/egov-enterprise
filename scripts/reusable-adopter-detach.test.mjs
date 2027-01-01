/**
 * 생성 프로젝트의 원본 결속 해제(ADR-0066) — 승계 포기 기록과 그 뒤의 검증 범위.
 * 해제는 승인 원장에 기록만 남기고 잠금을 고치지 않으며, 기록이 있을 때만 일반 검증(independent)으로 넘어간다.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { syncBuiltinESMExports } from 'node:module';
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import test from 'node:test';
import { adopterRegistrationSha256, createPendingAdoptionReview, generatedLockSha256, upstreamInheritanceErrors, upstreamRelinquished, validateAdoptionReview } from './adoption-review.mjs';
import { addIndependentDomain, adopterStatus, detachFromUpstream, extendIndependentJava, initializeAdopterProject, verifyCurrentProject } from './adopter-project.mjs';
import { HARNESS_SCAN_ROOTS, MANIFEST_PATH, computeHarnessBaselineEntries, renderHarnessBaselineManifest } from './harness-baseline-manifest.mjs';
import { HARNESS_PROFILE_PATH } from './reusable-adopter-project.mjs';
import { createHash } from 'node:crypto';
import { INDEPENDENT_SCOPE, verificationSteps, verifyReusableArtifact } from './verify-reusable-artifact.mjs';

const REVIEW = 'config/governance/adoption-review.json';
const NOW = new Date('2026-12-07T03:00:00.000Z');

function generatedProject(t) {
  const base = resolve(tmpdir());
  const root = mkdtempSync(join(base, 'egov-adopter-detach-'));
  t.after(() => {
    const back = relative(base, root);
    assert.ok(back.startsWith('egov-adopter-detach-') && !back.includes(sep));
    rmSync(root, { recursive: true, force: true });
  });
  writeFileSync(join(root, 'reusable-base-lock.json'), JSON.stringify({ profile: 'core', sourceCommit: '1'.repeat(40) }));
  mkdirSync(join(root, 'config/governance'), { recursive: true });
  writeFileSync(join(root, REVIEW), `${JSON.stringify(createPendingAdoptionReview({ product: 'online', profile: 'core' }), null, 2)}\n`);
  return root;
}
const review = root => JSON.parse(readFileSync(join(root, REVIEW), 'utf8'));

test('일반 검증은 원본 결속 검사 없이 컴파일·하네스·스키마·프런트 lint·빌드(타입 검사 포함)만 돈다', () => {
  for (const layout of ['multi-module', 'single-module']) {
    const steps = verificationSteps(INDEPENDENT_SCOPE, layout);
    assert.deepEqual(steps.map(step => step.id), ['backend', 'lint', 'build'], layout);
    assert.ok(steps[0].args.some(arg => arg.endsWith('harnessTest')) && steps[0].args.some(arg => arg.endsWith('schemaValidationTest')), layout);
    assert.ok(!steps.some(step => step.args.some(arg => /verify-reusable-governance|reusable-ui-governance|reusable-artifact-entrypoints/u.test(arg))), layout);
  }
  // 벤더 구성은 원본과 같은 벤더 통합·차등 경로를 쓴다.
  assert.deepEqual(verificationSteps(INDEPENDENT_SCOPE, 'multi-module', { vendor: 'oracle' }).map(step => step.id),
    ['backend', 'backend', 'backend', 'lint', 'build']);
});

test('해제는 승인 원장에 한 번만 기록하고 잠금과 나머지 승인 칸은 그대로 둔다', (t) => {
  const root = generatedProject(t);
  const lockBefore = readFileSync(join(root, 'reusable-base-lock.json'));
  const before = review(root);

  detachFromUpstream(root, { owner: '  기관 담당자  ', reason: ' 기관 업무 화면을 직접 개발한다 ', now: NOW });

  const after = review(root);
  assert.deepEqual(after.upstreamInheritance,
    { status: 'relinquished', relinquishedAt: '2026-12-07T03:00:00Z', owner: '기관 담당자', reason: '기관 업무 화면을 직접 개발한다',
      lockSha256: generatedLockSha256(root), registrationSha256: null });
  assert.match(after.upstreamInheritance.lockSha256, /^[a-f0-9]{64}$/);
  assert.deepEqual({ ...after, upstreamInheritance: before.upstreamInheritance }, before, '환경 승인 칸은 바뀌지 않는다');
  assert.deepEqual(readFileSync(join(root, 'reusable-base-lock.json')), lockBefore, '잠금은 고치지 않는다');
  assert.equal(upstreamRelinquished(root), true);
  assert.throws(() => detachFromUpstream(root, { owner: '다른 사람', reason: '다시', now: NOW }), /already relinquished/);
  assert.deepEqual(review(root).upstreamInheritance, after.upstreamInheritance, '두 번째 해제는 기록을 덮지 않는다');
});

test('해제는 생성 프로젝트 밖·책임자나 사유 없이·모양이 틀린 기록에서는 거부한다', (t) => {
  const root = generatedProject(t);
  assert.throws(() => detachFromUpstream(root, { reason: '사유', now: NOW }), /--owner/);
  assert.throws(() => detachFromUpstream(root, { owner: '담당자', reason: '   ', now: NOW }), /--reason/);

  const plain = generatedProject(t);
  rmSync(join(plain, 'reusable-base-lock.json'));
  assert.throws(() => detachFromUpstream(plain, { owner: '담당자', reason: '사유', now: NOW }), /generated project/);

  const malformed = generatedProject(t);
  writeFileSync(join(malformed, REVIEW), JSON.stringify({ ...review(malformed), upstreamInheritance: { status: 'inherited' } }));
  assert.throws(() => detachFromUpstream(malformed, { owner: '담당자', reason: '사유', now: NOW }), /Invalid upstream inheritance/);
  assert.throws(() => upstreamRelinquished(malformed), /invalid upstream inheritance/, '틀린 기록으로 검증 범위를 조용히 고르지 않는다');
});

test('CI·pre-push 검증은 해제 기록이 있을 때만 일반 검증으로 넘어간다', (t) => {
  const root = generatedProject(t);
  // 기록 없이 일반 검증을 직접 고르면 아무 단계도 돌지 않고 거부된다.
  assert.throws(() => verifyReusableArtifact({ root, scope: INDEPENDENT_SCOPE, run: () => assert.fail('ran a step') }), /relinquishment/);

  const inherited = [];
  verifyCurrentProject(root, { run: (command, args) => inherited.push(args.join(' ')) });
  assert.ok(inherited[0].includes('scripts/verify-reusable-governance.mjs'), '결속을 유지하면 원본 결속 검사부터 돈다');

  detachFromUpstream(root, { owner: '담당자', reason: '사유', now: NOW });
  const independent = [];
  const report = verifyCurrentProject(root, { run: (command, args) => independent.push(args.join(' ')) });
  assert.equal(report.scope, INDEPENDENT_SCOPE);
  assert.equal(report.authority, 'local-independent-verification');
  assert.equal(report.certificationEligible, false);
  assert.equal(report.upstreamInheritance, 'relinquished');
  assert.ok(!independent.some(command => command.includes('verify-reusable-governance')));
  assert.equal(JSON.parse(readFileSync(join(root, 'build/reports/reusable-base/independent.json'), 'utf8')).result, 'passed');
});

test('해제 기록은 이 생성물의 온라인 원장이어야 하고, 손으로 쓴 불완전한 기록으로는 결속 검사를 건너뛰지 못한다', (t) => {
  // 다른 구성의 원장을 옮겨 온 경우.
  const foreign = generatedProject(t);
  writeFileSync(join(foreign, REVIEW), JSON.stringify(createPendingAdoptionReview({ product: 'online', profile: 'demo' })));
  assert.throws(() => detachFromUpstream(foreign, { owner: '담당자', reason: '사유', now: NOW }), /profile differs/);
  writeFileSync(join(foreign, REVIEW), JSON.stringify({ ...createPendingAdoptionReview({ product: 'online', profile: 'demo' }),
    upstreamInheritance: { status: 'relinquished', relinquishedAt: '2026-12-07T03:00:00Z', owner: '담당자', reason: '사유', lockSha256: generatedLockSha256(foreign) } }));
  assert.throws(() => verifyReusableArtifact({ root: foreign, scope: INDEPENDENT_SCOPE, run: () => assert.fail('ran a step') }), /profile differs/);

  // 상태만 relinquished 로 바꾼 손편집.
  const partial = generatedProject(t);
  writeFileSync(join(partial, REVIEW), JSON.stringify({ ...review(partial),
    upstreamInheritance: { status: 'relinquished', relinquishedAt: null, owner: null, reason: null, lockSha256: null } }));
  assert.throws(() => verifyReusableArtifact({ root: partial, scope: INDEPENDENT_SCOPE, run: () => assert.fail('ran a step') }), /invalid upstream inheritance/);
  assert.throws(() => verifyCurrentProject(partial, { run: () => assert.fail('ran a step') }), /invalid upstream inheritance/);
});

test('같은 구성 이름의 다른 생성물에서 옮겨 온 해제 기록은 받지 않는다', (t) => {
  const source = generatedProject(t);
  detachFromUpstream(source, { owner: '담당자', reason: '사유', now: NOW });
  const other = generatedProject(t);
  // 구성 이름은 같고(core) 생성물만 다르다.
  writeFileSync(join(other, 'reusable-base-lock.json'), JSON.stringify({ profile: 'core', sourceCommit: '2'.repeat(40) }));
  writeFileSync(join(other, REVIEW), readFileSync(join(source, REVIEW)));
  assert.throws(() => upstreamRelinquished(other), /different generated project/);
  assert.throws(() => verifyReusableArtifact({ root: other, scope: INDEPENDENT_SCOPE, run: () => assert.fail('ran a step') }), /different generated project/);
});

test('검증 도중 해제가 끝나면 그 실행은 실패하고 인증 지문을 남기지 않는다', (t) => {
  const root = generatedProject(t);
  writeFileSync(join(root, 'reusable-base-lock.json'), JSON.stringify({ profile: 'core', sourceCommit: '1'.repeat(40), vendorProjection: { vendor: 'oracle' } }));
  const steps = verificationSteps('full', 'multi-module', { vendor: 'oracle' }).length;
  let ran = 0;
  assert.throws(() => verifyReusableArtifact({ root, scope: 'full', run: () => {
    ran += 1;
    if (ran === steps) detachFromUpstream(root, { owner: '담당자', reason: '사유', now: NOW });
  } }), /changed during verification/);
  const report = JSON.parse(readFileSync(join(root, 'build/reports/reusable-base/full.json'), 'utf8'));
  assert.equal(report.result, 'failed');
  assert.equal(report.artifactFingerprint, undefined);
});

test('해제한 프로젝트의 어떤 검증 보고서도 인증 적격이 아니다', (t) => {
  const root = generatedProject(t);
  detachFromUpstream(root, { owner: '담당자', reason: '사유', now: NOW });
  const report = verifyReusableArtifact({ root, scope: 'full', run: () => {} });
  assert.equal(report.certificationEligible, false);
  assert.equal(report.upstreamInheritance, 'relinquished');
  assert.equal(report.artifactFingerprint, undefined);
});

test('승계 칸이 없는 구형 원장은 승계 상태로 읽고, 해제할 때 온전한 기록을 쓴다', (t) => {
  const root = generatedProject(t);
  const legacy = review(root);
  delete legacy.upstreamInheritance;
  writeFileSync(join(root, REVIEW), JSON.stringify(legacy));
  assert.equal(upstreamRelinquished(root), false);
  assert.ok(!validateAdoptionReview(legacy, { repoRoot: root, product: 'online', profile: 'core', environmentId: 'x', scopeDigest: 'y', nowMs: NOW.getTime() })
    .some(error => error.includes('upstreamInheritance')));
  assert.deepEqual(adopterStatus(root), { generated: true, upstreamInheritance: 'inherited' });
  detachFromUpstream(root, { owner: '담당자', reason: '사유', now: NOW });
  assert.equal(review(root).upstreamInheritance.status, 'relinquished');
  assert.deepEqual(adopterStatus(root), { generated: true, upstreamInheritance: 'relinquished' });
});

test('해제는 남은 잠금 파일이 있으면 기록을 쓰지 않는다', (t) => {
  const root = generatedProject(t);
  writeFileSync(join(root, `${REVIEW}.detach-lock`), '');
  assert.throws(() => detachFromUpstream(root, { owner: '담당자', reason: '사유', now: NOW }), /in progress/);
  assert.equal(review(root).upstreamInheritance.status, 'inherited');

  // 같은 이름의 임시 파일이 남아 있으면 해제는 실패하되, 남은 파일을 지우지 않고 잠금은 푼다.
  const stale = generatedProject(t);
  const temporary = join(stale, `${REVIEW}.detach-${process.pid}`);
  writeFileSync(temporary, 'left by an interrupted run');
  assert.throws(() => detachFromUpstream(stale, { owner: '담당자', reason: '사유', now: NOW }), /EEXIST/);
  assert.equal(readFileSync(temporary, 'utf8'), 'left by an interrupted run');
  assert.equal(existsSync(join(stale, `${REVIEW}.detach-lock`)), false);
});

test('해제한 프로젝트는 추가분 등록을 쓰지 않는다', (t) => {
  const root = generatedProject(t);
  detachFromUpstream(root, { owner: '담당자', reason: '사유', now: NOW });
  assert.throws(() => initializeAdopterProject(root), /relinquished/);
  assert.throws(() => execFileSync(process.execPath, [fileURLToPath(new URL('./adopter-project.mjs', import.meta.url)),
    'register', '--root', root, '--from', join(root, 'missing'), '--reason', '해제 뒤 추가 등록은 가져오기 전에 거부한다'],
  { stdio: 'pipe' }), /inheritance is relinquished/);
});

function javaProject(t) {
  const root = generatedProject(t);
  const file = path => join(root, path);
  const get = path => readFileSync(file(path), 'utf8');
  const put = (path, content) => {
    mkdirSync(join(file(path), '..'), { recursive: true });
    writeFileSync(file(path), content);
  };
  const hash = path => createHash('sha256').update(get(path)).digest('hex');
  for (const path of HARNESS_SCAN_ROOTS) mkdirSync(file(path), { recursive: true });
  for (const path of ['frontend/src/proxy.ts', 'frontend/next.config.ts', 'build.gradle', 'settings.gradle', 'package.json',
    ...['foundation', 'business-core', 'business-app', 'api-server'].map(module => `${module}/build.gradle`)]) put(path, '');
  const java = name => `business-app/src/main/java/local/${name}.java`;
  const add = name => put(java(name), `package local; public record ${name}(String value) {}\n`);
  add('Core');
  const initial = { retained: [{ path: java('Core'), type: 'local.Core' }], removed: [{ path: java('Removed'), type: 'local.Removed' }],
    census: { productionSources: 1, permissionCatalog: 2 } };
  const initialProfileText = JSON.stringify(initial, null, 2) + '\n';
  put(HARNESS_PROFILE_PATH, initialProfileText);
  const manifest = () => renderHarnessBaselineManifest(computeHarnessBaselineEntries(root));
  put(MANIFEST_PATH, manifest());
  const lock = 'reusable-base-lock.json';
  put(lock, JSON.stringify({ ...JSON.parse(get(lock)), adopterBaseline: {
    harnessProfileSha256: hash(HARNESS_PROFILE_PATH), harnessManifestSha256: hash(MANIFEST_PATH) } }));
  const original = get(lock);
  return { root, file, get, put, java, add, hash, initialProfileText, manifest, lock, original };
}

test('업무 뼈대는 운영 자료형 세 개만 등록하고 서비스 시험까지 함께 만들거나 함께 철회한다', t => {
  const { root, file, get, put, java, add, manifest, lock, original } = javaProject(t);
  const testPath = 'business-app/src/test/java/local/expenseclaimdomain/ExpenseClaimServiceTest.java';
  const cli = fileURLToPath(new URL('./adopter-project.mjs', import.meta.url));
  const scaffold = (name, ...args) => JSON.parse(execFileSync(process.execPath,
    [cli, 'add-domain', '--root', root, '--scaffold', name, '--reason', '기관 경비 신청 업무의 초안과 서비스를 추가한다', ...args],
    { encoding: 'utf8', stdio: 'pipe' }));
  assert.throws(() => scaffold('ExpenseClaim'), /relinquishment/);
  detachFromUpstream(root, { owner: '담당자', reason: '기관 업무 개발', now: NOW });
  const before = [get(REVIEW), get(HARNESS_PROFILE_PATH), get(MANIFEST_PATH)];
  assert.throws(() => scaffold('../Escape'), /PascalCase/);
  assert.throws(() => scaffold('ExpenseClaim', '--from', root), /combine/);
  assert.throws(() => scaffold('ExpenseClaim', '--scaffold', 'Other'), /Usage/);
  add('Unrelated');
  assert.throws(() => scaffold('ExpenseClaim'), /unrelated/i);
  assert.equal(existsSync(file('business-app/src/main/java/local/expenseclaimdomain')), false);
  assert.equal(existsSync(file('business-app/src/test/java/local/expenseclaimdomain')), false);
  assert.deepEqual([get(REVIEW), get(HARNESS_PROFILE_PATH), get(MANIFEST_PATH)], before);
  rmSync(file(java('Unrelated')));
  const result = scaffold('ExpenseClaim');
  const paths = ['Draft', 'Repository', 'Service'].map(suffix => java('expenseclaimdomain/ExpenseClaim' + suffix));
  assert.deepEqual(result.addedSources.map(row => row.path).sort(), paths);
  assert.match(get(paths[0]), /public record ExpenseClaimDraft\(String title\)/);
  assert.match(get(paths[1]), /ExpenseClaimDraft save\(ExpenseClaimDraft draft\)/);
  assert.match(get(paths[2]), /repository.save\(new ExpenseClaimDraft\(title\)\)/);
  assert.deepEqual(result.addedTests, [testPath]);
  assert.match(get(testPath), /class ExpenseClaimServiceTest/);
  assert.match(get(testPath), /new ExpenseClaimService\(/);
  assert.match(get(testPath), /assertThrows\(IllegalArgumentException.class/);
  const collision = 'business-app/src/test/java/local/orderdomain/OrderServiceTest.java';
  put(collision, '// existing test');
  assert.throws(() => scaffold('Order'), /already exists/);
  assert.equal(get(collision), '// existing test');
  assert.equal(existsSync(file('business-app/src/main/java/local/orderdomain')), false);
  assert.equal(result.certificationEligible, false);
  assert.equal(result.environmentApproved, false);
  assert.throws(() => scaffold('ExpenseClaim'), /already exists/);
  assert.equal(get(MANIFEST_PATH), manifest());
  assert.equal(get(lock), original);
  assert.equal(get(REVIEW), before[0]);
});

test('결속 해제 뒤에는 기존 소스를 고치면서 새 Java를 차례로 더하되 다른 기준선은 바꾸지 않는다', t => {
  const { root, file, get, put, java, add, hash, initialProfileText, manifest, lock, original } = javaProject(t);
  const extend = () => extendIndependentJava(root, '기관 업무에 필요한 자료형을 추가한다');
  assert.throws(extend, /relinquishment/);
  detachFromUpstream(root, { owner: '담당자', reason: '기관 업무 개발', now: NOW });
  put(java('Core'), 'package local; public record Core(int id) {}');
  for (const name of ['Extra', 'Another']) {
    add(name);
    assert.equal(extend().addedSources.length, 1);
    assert.equal(get(MANIFEST_PATH), manifest());
  }
  const actual = JSON.parse(get(HARNESS_PROFILE_PATH));
  assert.deepEqual(actual.retained.map(row => row.type), ['local.Core', 'local.Extra', 'local.Another']);
  assert.deepEqual(actual.census, { productionSources: 3, permissionCatalog: 2 });
  assert.equal(get(lock), original);
  assert.equal(upstreamRelinquished(root), true);
  assert.throws(extend, /no new Java/i);

  const move = from => extendIndependentJava(root, '기관 신청서 자료형의 패키지를 옮긴다', from);
  const moved = java('forms/Extra');
  const unchanged = [get(HARNESS_PROFILE_PATH), get(MANIFEST_PATH)];
  assert.throws(() => move(java('Extra')), /still exists/);
  rmSync(file(java('Extra')));
  assert.throws(() => move(java('Core')), /independent source/);
  assert.throws(() => move(java('Extra')), /destination/);
  const wrongModule = moved.replace('business-app/', 'foundation/');
  put(wrongModule, 'package local.forms; public record Extra(String value) {}');
  assert.throws(() => move(java('Extra')), /same-module/);
  rmSync(file(wrongModule));
  put(moved, 'package local; public record Extra(String value) {}');
  assert.throws(extend, /cannot be removed/);
  assert.throws(() => move(java('Extra')), /package/);
  assert.deepEqual([get(HARNESS_PROFILE_PATH), get(MANIFEST_PATH)], unchanged);
  put(moved, 'package local.forms; public record Extra(String value) {}');
  const cli = fileURLToPath(new URL('./adopter-project.mjs', import.meta.url));
  const output = execFileSync(process.execPath, [cli, 'extend-java', '--root', root, '--move-from', java('Extra'),
    '--reason', '기관 신청서 자료형의 패키지를 옮긴다'], { encoding: 'utf8' });
  assert.equal(JSON.parse(output).addedSources[0].path, moved);
  const updated = JSON.parse(get(HARNESS_PROFILE_PATH));
  assert.deepEqual(updated.retained.map(row => row.type), ['local.Core', 'local.Another', 'local.forms.Extra']);
  assert.deepEqual(updated.census, actual.census);
  assert.equal(get(lock), original);
  assert.equal(get(MANIFEST_PATH), manifest());
  assert.throws(extend, /no new Java/i);
  const remove = path => extendIndependentJava(root, '독립 추가한 신청서 자료형을 제거한다', undefined, path);
  const afterMove = [get(HARNESS_PROFILE_PATH), get(MANIFEST_PATH)];
  assert.throws(() => remove(moved), /still exists/);
  assert.throws(() => remove(java('Core')), /independent source/);
  assert.throws(() => remove('../Extra.java'), /independent source/);
  rmSync(file(moved));
  assert.throws(extend, /cannot be removed/);
  add('Other');
  assert.throws(() => remove(moved), /another source/);
  rmSync(file(java('Other')));
  rmSync(file(java('Another')));
  assert.throws(() => remove(moved), /cannot be removed/);
  add('Another');
  const args = [cli, 'extend-java', '--root', root, '--remove', moved, '--reason', '독립 추가한 신청서 자료형을 제거한다'];
  assert.throws(() => execFileSync(process.execPath, [...args, '--move-from', moved], { stdio: 'pipe' }), /Cannot combine --move-from and --remove/);
  assert.deepEqual([get(HARNESS_PROFILE_PATH), get(MANIFEST_PATH)], afterMove);
  const result = JSON.parse(execFileSync(process.execPath, args, { encoding: 'utf8' }));
  assert.deepEqual(result, { addedSources: [], removedSource: moved, certificationEligible: false, environmentApproved: false });
  const reduced = JSON.parse(get(HARNESS_PROFILE_PATH));
  assert.deepEqual(reduced.retained, updated.retained.slice(0, 2));
  assert.deepEqual(reduced.census, { productionSources: 2, permissionCatalog: 2 });
  assert.equal(get(lock), original);
  assert.equal(get(MANIFEST_PATH), manifest());
  assert.throws(() => remove(moved), /independent source/);
  // 해제 직전 등록의 기준도 원본과 똑같이 보호한다. 등록된 타입에는 independentReason이 없다.
  add('Registered');
  const retained = [...reduced.retained, { path: java('Registered'), type: 'local.Registered' }];
  const registered = { ...reduced, retained, census: { ...reduced.census, productionSources: retained.length } };
  const anchor = { ...registered, retained: retained.filter(row => !row.independentReason),
    census: { ...registered.census, productionSources: retained.length - 1 } };
  put(HARNESS_PROFILE_PATH, JSON.stringify(anchor, null, 2) + '\n');
  put(MANIFEST_PATH, manifest());
  put('adopter-project.json', JSON.stringify({
    schemaVersion: 1,
    authority: 'adopter-project-registration',
    baseline: { lockSha256: hash(lock), profileText: initialProfileText },
    revision: { addedSources: [retained.at(-1)] },
    harnessProfileSha256: hash(HARNESS_PROFILE_PATH), harnessManifestSha256: hash(MANIFEST_PATH),
  }));
  // 해제 전 등록이 있던 시나리오를 모사하므로 승인 원장에도 등록 파일 digest 를 결속한다.
  const reviewWithReg = review(root);
  put(REVIEW, JSON.stringify({
    ...reviewWithReg,
    upstreamInheritance: { ...reviewWithReg.upstreamInheritance, registrationSha256: adopterRegistrationSha256(root) },
  }, null, 2) + '\n');
  put(HARNESS_PROFILE_PATH, JSON.stringify(registered, null, 2) + '\n');
  put(MANIFEST_PATH, manifest());
  rmSync(file(java('Registered')));
  assert.throws(() => remove(java('Registered')), /independent source/);
  assert.throws(() => move(java('Registered')), /independent source/);
  add('Registered');
  const importArgs = [cli, 'add-domain', '--root', root, '--from', file('incoming'), '--reason', '기관 신청 업무의 모델과 규칙을 함께 반영한다'];
  put('incoming/Application.java', 'package local.forms; public record Application(String title) {}');
  put('incoming/Period.java', 'package local.forms; public record Period(int days) {}');
  const importDomain = () => JSON.parse(execFileSync(process.execPath, importArgs, { encoding: 'utf8', stdio: 'pipe' }));
  const target = name => java('forms/' + name);
  add('Unrelated');
  const originalMetadata = [get(HARNESS_PROFILE_PATH), get(MANIFEST_PATH)];
  assert.throws(importDomain, /unrelated/i);
  assert.deepEqual([get(HARNESS_PROFILE_PATH), get(MANIFEST_PATH)], originalMetadata);
  assert.equal(existsSync(file(target('Application'))), false);
  rmSync(file(java('Unrelated')));
  // 프로필이 바뀐 다음 두 번째 쓰기만 실패시켜, 등록 원장과 복사한 파일이 함께 복구되는지 본다.
  const write = fs.writeFileSync;
  let injected = false;
  const fault = t.mock.method(fs, 'writeFileSync', (path, ...args) => {
    if (!injected && path === file(MANIFEST_PATH)) {
      assert.notEqual(get(HARNESS_PROFILE_PATH), originalMetadata[0]);
      injected = true;
      throw new Error('synthetic manifest write failure');
    }
    return write(path, ...args);
  });
  try {
    syncBuiltinESMExports();
    assert.throws(() => addIndependentDomain(root, file('incoming'), importArgs.at(-1)), /synthetic manifest write failure/);
  } finally {
    fault.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(injected, true);
  assert.deepEqual([get(HARNESS_PROFILE_PATH), get(MANIFEST_PATH)], originalMetadata);
  assert.equal(existsSync(file(target('Application'))), false);
  assert.equal(existsSync(file(target('Period'))), false);
  const added = importDomain();
  assert.deepEqual(added.addedSources.map(item => item.type).sort(), ['local.forms.Application', 'local.forms.Period']);
  assert.equal(get(target('Period')), get('incoming/Period.java'));
  assert.equal(get(lock), original);
  assert.equal(get(MANIFEST_PATH), manifest());
  assert.throws(importDomain, /exists/i);
  assert.equal(get(target('Application')), get('incoming/Application.java'));
  put('rules/Rule.java', 'package local.rules; public record Rule(int days) {}');
  put('queries/Lookup.java', 'package local.queries; public record Lookup(String query) {}');
  const batch = (...dirs) => JSON.parse(execFileSync(process.execPath,
    [cli, 'add-domain', '--root', root, ...dirs.flatMap(dir => ['--from', file(dir)]), '--reason', importArgs.at(-1)],
    { encoding: 'utf8', stdio: 'pipe' }));
  const saved = [get(HARNESS_PROFILE_PATH), get(MANIFEST_PATH)];
  assert.throws(() => batch(), /Specify --from/);
  assert.throws(() => batch('rules', 'rules'), /distinct Java packages/);
  const writes = t.mock.method(fs, 'writeFileSync');
  try {
    syncBuiltinESMExports();
    assert.throws(() => addIndependentDomain(root, [file('rules'), file('incoming')], importArgs.at(-1)), /exists/i);
    assert.equal(writes.mock.callCount(), 0, '뒤쪽 패키지가 겹치면 앞쪽 소스도 쓰지 않는다');
  } finally {
    writes.mock.restore();
    syncBuiltinESMExports();
  }
  assert.throws(() => batch('rules', 'incoming'), /already exists.*business-app.*local\.forms/);
  assert.equal(existsSync(file(java('rules/Rule'))), false);
  assert.deepEqual([get(HARNESS_PROFILE_PATH), get(MANIFEST_PATH)], saved);
  assert.deepEqual(batch('rules', 'queries').addedSources.map(row => row.type).sort(), ['local.queries.Lookup', 'local.rules.Rule']);
  assert.equal(get(java('rules/Rule')), get('rules/Rule.java'));
  assert.equal(get(java('queries/Lookup')), get('queries/Lookup.java'));
  assert.equal(get(MANIFEST_PATH), manifest());
  const revise = (flag, ...paths) => JSON.parse(execFileSync(process.execPath,
    [cli, 'extend-java', '--root', root, ...paths.flatMap(path => [flag, path]), '--reason', importArgs.at(-1)],
    { encoding: 'utf8', stdio: 'pipe' }));
  const oldPaths = [java('rules/Rule'), java('queries/Lookup')];
  const destinations = [java('revised/Rule'), java('revised/Lookup')];
  const priorBatch = [get(HARNESS_PROFILE_PATH), get(MANIFEST_PATH)];
  for (const [i, old] of oldPaths.entries()) {
    put(destinations[i], get(old).replace(/package local\.\w+;/, 'package local.revised;'));
    rmSync(file(old));
  }
  assert.throws(() => revise('--move-from', oldPaths[0]), /cannot be removed/);
  assert.throws(() => revise('--move-from', ...oldPaths, java('Core')), /independent source/);
  assert.deepEqual([get(HARNESS_PROFILE_PATH), get(MANIFEST_PATH)], priorBatch);
  assert.deepEqual(revise('--move-from', ...oldPaths).addedSources.map(row => row.path).sort(), [...destinations].sort());
  assert.equal(get(MANIFEST_PATH), manifest());
  for (const path of destinations) rmSync(file(path));
  assert.throws(() => revise('--remove', ...destinations, destinations[0]), /[Dd]uplicate/);
  assert.deepEqual(revise('--remove', ...destinations), { addedSources: [], removedSources: destinations,
    certificationEligible: false, environmentApproved: false });
  assert.equal(get(lock), original);
  assert.equal(get(MANIFEST_PATH), manifest());
  assert.ok(!JSON.parse(get(HARNESS_PROFILE_PATH)).retained.some(row => destinations.includes(row.path)));
  // 서비스·전송 자료형을 한 묶음으로 등록해도 권한과 초기 승인은 그대로 둔다.
  const importLayers = (module = 'api-server') => JSON.parse(execFileSync(process.execPath,
    [cli, 'add-domain', '--root', root, '--from-module', 'business-core=' + file('model'),
      '--from', file('service'), '--from-module', module + '=' + file('api'),
      '--reason', importArgs.at(-1)], { encoding: 'utf8', stdio: 'pipe' }));
  const profileBefore = get(HARNESS_PROFILE_PATH);
  const reviewBefore = get(REVIEW);
  mkdirSync(file('api-server/src/main/java'), { recursive: true });
  mkdirSync(file('business-core/src/main/java'), { recursive: true });
  put('model/RequestId.java', 'package local.model; public record RequestId(int value) {}');
  put('service/RequestFlow.java', 'package local.workflow; public class RequestFlow {}');
  put('api/Core.java', 'package local.api; public record Core(int id) {}');
  assert.throws(() => importLayers('../api-server'), /Expected --from-module/);
  assert.throws(() => importLayers(), /Ambiguous added Java/);
  assert.equal(existsSync(file('business-core/src/main/java/local/model/RequestId.java')), false);
  assert.equal(existsSync(file(java('workflow/RequestFlow'))), false);
  assert.equal(existsSync(file('api-server/src/main/java/local/api/Core.java')), false);
  assert.equal(get(HARNESS_PROFILE_PATH), profileBefore);
  rmSync(file('api/Core.java'));
  put('api/RequestView.java', 'package local.api; public record RequestView(int id) {}');
  const policy = 'config/governance/authorization-policies.json';
  put(policy, JSON.stringify({ operationBindings: [{ method: 'GET', path: '/api/requests', access: 'PUBLIC' }] }));
  assert.throws(() => importLayers(), /Existing harness baseline drift/);
  assert.equal(get(HARNESS_PROFILE_PATH), profileBefore);
  rmSync(file(policy));
  const layers = importLayers();
  assert.deepEqual(layers.addedSources.map(row => row.path).sort(),
    ['api-server/src/main/java/local/api/RequestView.java', java('workflow/RequestFlow'),
      'business-core/src/main/java/local/model/RequestId.java']);
  assert.equal(layers.environmentApproved, false);
  // 결속 해제 뒤 들여온 자료형은 패키지를 유지하면서 업무 모듈 사이에서 옮길 수도 있다.
  const sourceId = 'business-core/src/main/java/local/model/RequestId.java';
  const targetId = java('model/RequestId');
  const nested = java('other/src/main/java/local/model/RequestId');
  put(nested, get(sourceId));
  rmSync(file(sourceId));
  assert.throws(() => revise('--move-from', sourceId), /Move destination must match the new package/);
  put(targetId, get(nested));
  rmSync(file(nested));
  const movedId = revise('--move-from', sourceId);
  assert.deepEqual(movedId.addedSources.map(({ path, type }) => [path, type]), [[targetId, 'local.model.RequestId']]);
  assert.equal(movedId.certificationEligible, false);
  assert.equal(movedId.environmentApproved, false);
  const tree = 'tree-input';
  const importTree = (scope = '') => JSON.parse(execFileSync(process.execPath,
    [cli, 'add-domain', '--root', root, '--from-tree', 'business-core' + scope + '=' + file(tree),
      '--reason', importArgs.at(-1)], { encoding: 'utf8', stdio: 'pipe' }));
  put(tree + '/local/orders/Order.java', 'package local.orders; public record Order(int id) {}');
  put(tree + '/local/orders/detail/Line.java', 'package local.other; public record Line(int count) {}');
  const destination = 'business-core/src/main/java/local/orders';
  assert.throws(importTree, /package must match/i);
  assert.equal(existsSync(file(destination)), false);
  put(tree + '/local/orders/detail/Line.java', 'package local.orders.detail; public record Line(int count) {}');
  put(tree + '/local/orders/detail/notes.txt', 'not Java');
  assert.throws(importTree, /Java source files/);
  rmSync(file(tree + '/local/orders/detail/notes.txt'));
  const imported = importTree();
  assert.deepEqual(imported.addedSources.map(row => row.path).sort(),
    [destination + '/Order.java', destination + '/detail/Line.java']);
  assert.equal(imported.environmentApproved, false);
  assert.throws(importTree, /already exists/);
  // 같은 소스 루트의 이미 가져온 주문과 미완성 업무를 건드리지 않고 정산 패키지만 등록한다.
  put(tree + '/local/unfinished/notes.txt', 'not Java');
  put(tree + '/local/billing/Invoice.java', 'package local.billing; public record Invoice(int id) {}');
  put(tree + '/local/billing/line/Item.java', 'package local.wrong; public record Item(int id) {}');
  assert.throws(() => importTree(':local..billing'), /Expected --from-tree/);
  assert.throws(() => importTree(':local.billing'), /package must match/i);
  const billing = 'business-core/src/main/java/local/billing';
  assert.equal(existsSync(file(billing)), false);
  put(tree + '/local/billing/line/Item.java', 'package local.billing.line; public record Item(int id) {}');
  assert.deepEqual(importTree(':local.billing').addedSources.map(row => row.path).sort(),
    [billing + '/Invoice.java', billing + '/line/Item.java']);
  assert.throws(() => importTree(':local.billing'), /already exists/);
  assert.equal(get(REVIEW), reviewBefore);
  assert.equal(get(lock), original);
  assert.equal(get(MANIFEST_PATH), manifest());
  const before = [get(HARNESS_PROFILE_PATH), get(MANIFEST_PATH)];
  add('Removed');
  assert.throws(extend, /resurrected/);
  assert.deepEqual([get(HARNESS_PROFILE_PATH), get(MANIFEST_PATH)], before);
  put('config/governance/authorization-policies.json', '{}');
  assert.throws(extend, /baseline/);
  assert.deepEqual([get(HARNESS_PROFILE_PATH), get(MANIFEST_PATH)], before);
});

test('승계 기록은 일부만 채운 해제·앞날의 해제·잠금 digest 없는 해제·승계 상태의 해제 흔적을 거부한다', () => {
  const now = NOW.getTime();
  const digest = 'a'.repeat(64);
  const inherited = { status: 'inherited', relinquishedAt: null, owner: null, reason: null, lockSha256: null };
  const relinquished = { status: 'relinquished', relinquishedAt: '2026-12-07T03:00:00Z', owner: '담당자', reason: '사유', lockSha256: digest };
  assert.deepEqual(upstreamInheritanceErrors(inherited, { nowMs: now }), []);
  assert.deepEqual(upstreamInheritanceErrors(relinquished, { nowMs: now }), []);
  assert.ok(upstreamInheritanceErrors({ ...inherited, owner: '담당자' }, { nowMs: now }).length);
  assert.ok(upstreamInheritanceErrors({ ...relinquished, owner: '' }, { nowMs: now }).length);
  assert.ok(upstreamInheritanceErrors({ ...relinquished, relinquishedAt: '2027-01-01T00:00:00Z' }, { nowMs: now }).length);
  assert.ok(upstreamInheritanceErrors({ ...relinquished, lockSha256: null }, { nowMs: now }).length);
  assert.ok(upstreamInheritanceErrors({ ...inherited, status: 'detached' }, { nowMs: now }).length);
  // 환경 승인 검사도 같은 모양 검사를 쓴다.
  const pending = { ...createPendingAdoptionReview({ product: 'online', profile: 'core' }),
    upstreamInheritance: { ...relinquished, relinquishedAt: null } };
  const errors = validateAdoptionReview(pending, { repoRoot: '.', product: 'online', profile: 'core', environmentId: 'x', scopeDigest: 'y', nowMs: now });
  assert.ok(errors.includes('relinquishedAt must be an actual past UTC instant'), errors.join('\n'));
  // 이관 제품에는 결속 해제 경로가 없어 승계 칸이 없다.
  assert.equal(Object.hasOwn(createPendingAdoptionReview({ product: 'migration-tool', profile: null }), 'upstreamInheritance'), false);
});

test('결속 해제 뒤 다른 매니페스트 추적 파일을 정당 재동결해도 extend-java·add-domain 이 동작하고 미동결 drift·원본 프로필 변조는 거부한다', (t) => {
  const root = generatedProject(t);
  const file = path => join(root, path);
  const get = path => readFileSync(file(path), 'utf8');
  const put = (path, content) => {
    mkdirSync(join(file(path), '..'), { recursive: true });
    writeFileSync(file(path), content);
  };
  const hash = path => createHash('sha256').update(get(path)).digest('hex');
  for (const path of HARNESS_SCAN_ROOTS) mkdirSync(file(path), { recursive: true });
  for (const path of ['frontend/src/proxy.ts', 'frontend/next.config.ts', 'build.gradle', 'settings.gradle', 'package.json',
    ...['foundation', 'business-core', 'business-app', 'api-server'].map(module => `${module}/build.gradle`)]) put(path, '');
  const java = name => `business-app/src/main/java/local/${name}.java`;
  put(java('Core'), 'package local; public record Core(String value) {}\n');
  const waivers = 'config/governance/zdm-waivers.json';
  put(waivers, JSON.stringify({ waivers: [] }, null, 2) + '\n');
  const initial = { retained: [{ path: java('Core'), type: 'local.Core' }], removed: [],
    census: { productionSources: 1, permissionCatalog: 2 } };
  put(HARNESS_PROFILE_PATH, JSON.stringify(initial, null, 2) + '\n');
  const manifest = () => renderHarnessBaselineManifest(computeHarnessBaselineEntries(root));
  put(MANIFEST_PATH, manifest());
  const lock = 'reusable-base-lock.json';
  put(lock, JSON.stringify({ ...JSON.parse(get(lock)), adopterBaseline: {
    harnessProfileSha256: hash(HARNESS_PROFILE_PATH), harnessManifestSha256: hash(MANIFEST_PATH) } }));
  detachFromUpstream(root, { owner: '담당자', reason: '독립 운영 전환', now: NOW });

  // 정당한 재동결: 다른 추적 파일(zdm-waivers.json)을 수정하고 매니페스트를 갱신한다.
  put(waivers, JSON.stringify({ waivers: [{ id: 'ZDM-LOCAL-1' }] }, null, 2) + '\n');
  const refrozenManifest = manifest();
  put(MANIFEST_PATH, refrozenManifest);
  const waiverKey = `__registry.${waivers}`;
  const expectedWaiverHash = computeHarnessBaselineEntries(root).get(waiverKey);
  assert.ok(expectedWaiverHash);

  // extend-java 성공 및 재동결된 waiver 엔트리 보존.
  put(java('LocalExt'), 'package local; public record LocalExt(String id) {}\n');
  const ext = extendIndependentJava(root, '정당 재동결 뒤 독립 Java 자료형을 추가한다');
  assert.equal(ext.addedSources.length, 1);
  assert.equal(get(MANIFEST_PATH), manifest());
  assert.equal(computeHarnessBaselineEntries(root).get(waiverKey), expectedWaiverHash);

  // add-domain 성공 및 재동결된 waiver 엔트리 보존.
  put('incoming/LocalModel.java', 'package local.domain; public record LocalModel(int code) {}\n');
  const imp = addIndependentDomain(root, file('incoming'), '정당 재동결 뒤 독립 도메인 자료형을 추가한다');
  assert.equal(imp.addedSources.length, 1);
  assert.equal(get(MANIFEST_PATH), manifest());
  assert.equal(computeHarnessBaselineEntries(root).get(waiverKey), expectedWaiverHash);

  // 미동결 drift 는 여전히 차단되고 프로필·매니페스트를 바꾸지 않는다.
  const savedBeforeDrift = [get(HARNESS_PROFILE_PATH), get(MANIFEST_PATH)];
  put(waivers, JSON.stringify({ waivers: [{ id: 'ZDM-UNFROZEN' }] }, null, 2) + '\n');
  put(java('DriftBlocked'), 'package local; public record DriftBlocked(String v) {}\n');
  assert.throws(() => extendIndependentJava(root, '미동결 변경이 있는 상태에서 추가를 시도한다'), /Existing harness baseline drift/);
  assert.deepEqual([get(HARNESS_PROFILE_PATH), get(MANIFEST_PATH)], savedBeforeDrift);
  rmSync(file(java('DriftBlocked')));
  put(waivers, JSON.stringify({ waivers: [{ id: 'ZDM-LOCAL-1' }] }, null, 2) + '\n');
  put(MANIFEST_PATH, manifest());

  // 매니페스트를 재동결하더라도 원본(비독립) retained 행 변조는 계속 차단된다.
  const tampered = JSON.parse(get(HARNESS_PROFILE_PATH));
  tampered.retained[0] = { path: java('Core'), type: 'local.TamperedCore' };
  put(HARNESS_PROFILE_PATH, JSON.stringify(tampered, null, 2) + '\n');
  put(MANIFEST_PATH, manifest());
  put(java('TamperBlocked'), 'package local; public record TamperBlocked(String v) {}\n');
  assert.throws(() => extendIndependentJava(root, '원본 retained 변조 후 추가를 시도한다'), /Existing harness profile differs from its baseline/);
  rmSync(file(java('TamperBlocked')));

  // 등록 파일이 없는 상태로 해제한 뒤 위조 등록 파일을 끼워 넣으면 거부된다.
  put(HARNESS_PROFILE_PATH, JSON.stringify({ ...initial, retained: [...initial.retained], census: { ...initial.census } }, null, 2) + '\n');
  put(MANIFEST_PATH, manifest());
  put('adopter-project.json', JSON.stringify({ schemaVersion: 1, authority: 'adopter-project-registration' }));
  assert.throws(() => upstreamRelinquished(root), /registration digest differs/);
  rmSync(file('adopter-project.json'));

  // 구형 5필드 원장은 등록 파일이 없을 때만 계속 호환된다.
  const legacyReview = review(root);
  const { registrationSha256: _ignoredReg, ...legacyFiveKeys } = legacyReview.upstreamInheritance;
  put(REVIEW, JSON.stringify({ ...legacyReview, upstreamInheritance: legacyFiveKeys }, null, 2) + '\n');
  assert.equal(upstreamRelinquished(root), true);

  // 해제 전 등록이 있었던 프로젝트는 registrationSha256 이 승인 원장에 결속돼 등록 파일 재분류·삭제·위조를 모두 차단한다(B2).
  assert.equal(upstreamInheritanceErrors({
    status: 'relinquished', relinquishedAt: '2026-12-07T03:00:00Z', owner: '담당자', reason: '사유',
    lockSha256: 'a'.repeat(64), registrationSha256: 'not-a-digest',
  }, { nowMs: NOW.getTime() }).length > 0, true);

  const regRoot = generatedProject(t);
  const rf = path => join(regRoot, path);
  const rg = path => readFileSync(rf(path), 'utf8');
  const rp = (path, content) => {
    mkdirSync(join(rf(path), '..'), { recursive: true });
    writeFileSync(rf(path), content);
  };
  const rh = path => createHash('sha256').update(rg(path)).digest('hex');
  for (const path of HARNESS_SCAN_ROOTS) mkdirSync(rf(path), { recursive: true });
  for (const path of ['frontend/src/proxy.ts', 'frontend/next.config.ts', 'build.gradle', 'settings.gradle', 'package.json',
    ...['foundation', 'business-core', 'business-app', 'api-server'].map(module => `${module}/build.gradle`)]) rp(path, '');
  rp(java('Core'), 'package local; public record Core(String value) {}\n');
  rp(java('Registered'), 'package local; public record Registered(String v) {}\n');
  rp(waivers, JSON.stringify({ waivers: [] }, null, 2) + '\n');
  const regInitText = JSON.stringify(initial, null, 2) + '\n';
  rp(HARNESS_PROFILE_PATH, regInitText);
  const regManifest = () => renderHarnessBaselineManifest(computeHarnessBaselineEntries(regRoot));
  rp(MANIFEST_PATH, regManifest());
  rp(lock, JSON.stringify({ ...JSON.parse(rg(lock)), adopterBaseline: {
    harnessProfileSha256: rh(HARNESS_PROFILE_PATH), harnessManifestSha256: rh(MANIFEST_PATH) } }));
  const regOriginal = { ...initial, retained: [...initial.retained, { path: java('Registered'), type: 'local.Registered' }],
    census: { ...initial.census, productionSources: 2 } };
  rp(HARNESS_PROFILE_PATH, JSON.stringify(regOriginal, null, 2) + '\n');
  rp(MANIFEST_PATH, regManifest());
  const regJson = {
    schemaVersion: 1,
    authority: 'adopter-project-registration',
    baseline: { lockSha256: rh(lock), profileText: regInitText },
    revision: { addedSources: [regOriginal.retained[1]] },
    harnessProfileSha256: rh(HARNESS_PROFILE_PATH),
    harnessManifestSha256: rh(MANIFEST_PATH),
  };
  rp('adopter-project.json', JSON.stringify(regJson, null, 2) + '\n');
  detachFromUpstream(regRoot, { owner: '담당자', reason: '등록 후 독립 운영 전환', now: NOW });
  assert.equal(review(regRoot).upstreamInheritance.registrationSha256, adopterRegistrationSha256(regRoot));

  // 해제 뒤 다른 추적 파일 정당 재동결은 등록 프로젝트에서도 허용된다.
  rp(waivers, JSON.stringify({ waivers: [{ id: 'ZDM-REG-1' }] }, null, 2) + '\n');
  rp(MANIFEST_PATH, regManifest());
  rp(java('AfterReg'), 'package local; public record AfterReg(String x) {}\n');
  assert.equal(extendIndependentJava(regRoot, '등록 프로젝트 재동결 뒤 독립 Java 추가').addedSources.length, 1);

  // Astra R2 반례: 해제 전 등록 파일을 addedSources 에서 빼고 independentReason 을 부여한 뒤 해시·매니페스트를 재동결해 --remove 시도.
  const savedRegBytes = rg('adopter-project.json');
  const savedProfBytes = rg(HARNESS_PROFILE_PATH);
  const savedManBytes = rg(MANIFEST_PATH);
  const savedReviewBytes = rg(REVIEW);
  const reclassified = {
    ...JSON.parse(savedProfBytes),
    retained: [
      initial.retained[0],
      { ...regOriginal.retained[1], independentReason: '위조 재분류 사유입니다' },
      { path: java('AfterReg'), type: 'local.AfterReg', independentReason: '등록 프로젝트 재동결 뒤 독립 Java 추가' },
    ],
  };
  rp(HARNESS_PROFILE_PATH, JSON.stringify(reclassified, null, 2) + '\n');
  rp(MANIFEST_PATH, regManifest());
  // 독립 행을 제외한 프로필 해시를 맞춰 registrationSha256 검사만 순수하게 격리한다.
  const strippedForged = {
    ...reclassified,
    retained: [initial.retained[0]],
    census: { ...reclassified.census, productionSources: 1 },
  };
  const forgedReg = {
    ...regJson,
    revision: { addedSources: [] },
    harnessProfileSha256: createHash('sha256').update(JSON.stringify(strippedForged, null, 2) + '\n').digest('hex'),
    harnessManifestSha256: rh(MANIFEST_PATH),
  };
  rp('adopter-project.json', JSON.stringify(forgedReg, null, 2) + '\n');
  rmSync(rf(java('Registered')));
  assert.throws(() => extendIndependentJava(regRoot, '재분류한 등록 파일 삭제 시도', undefined, java('Registered')), /registration digest differs/);

  // 등록 파일 자체를 삭제하거나 원장에서 registrationSha256 을 빼도 차단된다.
  rmSync(rf('adopter-project.json'));
  assert.throws(() => upstreamRelinquished(regRoot), /registration digest differs/);
  rp('adopter-project.json', savedRegBytes);
  const stripped = JSON.parse(savedReviewBytes);
  delete stripped.upstreamInheritance.registrationSha256;
  rp(REVIEW, JSON.stringify(stripped, null, 2) + '\n');
  assert.throws(() => upstreamRelinquished(regRoot), /must record registrationSha256/);

  // 원복 뒤 등록 파일의 baseline.profileText 변조도 여전히 거부된다(registrationSha256 이 같지 않거나 잠금 해시 불일치).
  rp(HARNESS_PROFILE_PATH, savedProfBytes);
  rp(MANIFEST_PATH, savedManBytes);
  rp(REVIEW, savedReviewBytes);
  assert.equal(upstreamRelinquished(regRoot), true);
  rp('adopter-project.json', JSON.stringify({
    ...regJson,
    baseline: { lockSha256: rh(lock), profileText: JSON.stringify({ ...initial, retained: [{ path: java('Core'), type: 'local.TamperedCore' }] }, null, 2) + '\n' },
  }, null, 2) + '\n');
  assert.throws(() => extendIndependentJava(regRoot, 'baseline 스냅샷 변조 시도'), /registration digest differs/);
});

test('결속 해제 검증 뒤 등록 파일·잠금 파일이 바뀌거나 삭제돼도 동일 스냅샷만 사용한다 (B2 TOCTOU)', (t) => {
  for (const scenario of ['missing-between-reads', 'different-between-reads']) {
    const root = generatedProject(t);
    const rf = path => join(root, path);
    const rg = path => readFileSync(rf(path), 'utf8');
    const rp = (path, content) => {
      mkdirSync(join(rf(path), '..'), { recursive: true });
      writeFileSync(rf(path), content);
    };
    const rh = path => createHash('sha256').update(rg(path)).digest('hex');
    const java = name => `business-app/src/main/java/local/${name}.java`;
    for (const path of HARNESS_SCAN_ROOTS) mkdirSync(rf(path), { recursive: true });
    for (const path of ['frontend/src/proxy.ts', 'frontend/next.config.ts', 'build.gradle', 'settings.gradle', 'package.json',
      ...['foundation', 'business-core', 'business-app', 'api-server'].map(module => `${module}/build.gradle`)]) rp(path, '');
    rp(java('Core'), 'package local; public record Core(String value) {}\n');
    rp(java('Registered'), 'package local; public record Registered(String v) {}\n');
    const initial = { retained: [{ path: java('Core'), type: 'local.Core' }], removed: [],
      census: { productionSources: 1, permissionCatalog: 2 } };
    const initText = JSON.stringify(initial, null, 2) + '\n';
    rp(HARNESS_PROFILE_PATH, initText);
    const buildManifest = () => renderHarnessBaselineManifest(computeHarnessBaselineEntries(root));
    rp(MANIFEST_PATH, buildManifest());
    const lockPath = 'reusable-base-lock.json';
    rp(lockPath, JSON.stringify({ ...JSON.parse(rg(lockPath)), adopterBaseline: {
      harnessProfileSha256: rh(HARNESS_PROFILE_PATH), harnessManifestSha256: rh(MANIFEST_PATH) } }));
    const regProfile = { ...initial, retained: [...initial.retained, { path: java('Registered'), type: 'local.Registered' }],
      census: { ...initial.census, productionSources: 2 } };
    rp(HARNESS_PROFILE_PATH, JSON.stringify(regProfile, null, 2) + '\n');
    rp(MANIFEST_PATH, buildManifest());
    const regJson = {
      schemaVersion: 1,
      authority: 'adopter-project-registration',
      baseline: { lockSha256: rh(lockPath), profileText: initText },
      revision: { addedSources: [regProfile.retained[1]] },
      harnessProfileSha256: rh(HARNESS_PROFILE_PATH),
      harnessManifestSha256: rh(MANIFEST_PATH),
    };
    rp('adopter-project.json', JSON.stringify(regJson, null, 2) + '\n');
    detachFromUpstream(root, { owner: '담당자', reason: 'TOCTOU 검증', now: NOW });

    const reclassified = {
      ...regProfile,
      retained: [
        initial.retained[0],
        { ...regProfile.retained[1], independentReason: '위조 재분류 사유입니다' },
      ],
    };
    rp(HARNESS_PROFILE_PATH, JSON.stringify(reclassified, null, 2) + '\n');
    rp(MANIFEST_PATH, buildManifest());
    const forgedReg = {
      ...regJson,
      revision: { addedSources: [] },
      harnessProfileSha256: createHash('sha256').update(JSON.stringify(initial, null, 2) + '\n').digest('hex'),
      harnessManifestSha256: rh(MANIFEST_PATH),
    };
    rmSync(rf(java('Registered')));

    const origRead = fs.readFileSync;
    const regReal = fs.realpathSync(rf('adopter-project.json'));
    const lockReal = fs.realpathSync(rf(lockPath));
    let regReads = 0;
    let lockReads = 0;
    const spy = t.mock.method(fs, 'readFileSync', (target, ...args) => {
      const out = origRead(target, ...args);
      if (target === regReal) {
        regReads += 1;
        if (regReads === 1) {
          if (scenario === 'missing-between-reads') rmSync(rf('adopter-project.json'));
          else rp('adopter-project.json', JSON.stringify(forgedReg, null, 2) + '\n');
        }
      } else if (target === lockReal) {
        lockReads += 1;
      }
      return out;
    });
    try {
      syncBuiltinESMExports();
      assert.throws(() => extendIndependentJava(root, 'TOCTOU 재분류 삭제 시도', undefined, java('Registered')),
        /Existing harness profile differs from its baseline/, scenario);
    } finally {
      spy.mock.restore();
      syncBuiltinESMExports();
    }
    assert.equal(regReads, 1, `${scenario}: adopter-project.json must be read once`);
    assert.equal(lockReads, 1, `${scenario}: reusable-base-lock.json must be read once`);
  }
});
