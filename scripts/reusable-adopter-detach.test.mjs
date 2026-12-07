/**
 * 생성 프로젝트의 원본 결속 해제(ADR-0066) — 승계 포기 기록과 그 뒤의 검증 범위.
 * 해제는 승인 원장에 기록만 남기고 잠금을 고치지 않으며, 기록이 있을 때만 일반 검증(independent)으로 넘어간다.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import test from 'node:test';
import { createPendingAdoptionReview, upstreamInheritanceErrors, upstreamRelinquished, validateAdoptionReview } from './adoption-review.mjs';
import { detachFromUpstream, initializeAdopterProject, verifyCurrentProject } from './adopter-project.mjs';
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

test('일반 검증은 원본 결속 검사 없이 컴파일·하네스·스키마·프런트 타입·lint·빌드만 돈다', () => {
  for (const layout of ['multi-module', 'single-module']) {
    const steps = verificationSteps(INDEPENDENT_SCOPE, layout);
    assert.deepEqual(steps.map(step => step.id), ['backend', 'typecheck', 'lint', 'build'], layout);
    assert.ok(steps[0].args.some(arg => arg.endsWith('harnessTest')) && steps[0].args.some(arg => arg.endsWith('schemaValidationTest')), layout);
    assert.ok(!steps.some(step => step.args.some(arg => /verify-reusable-governance|reusable-ui-governance|reusable-artifact-entrypoints/u.test(arg))), layout);
  }
  // 벤더 구성은 원본과 같은 벤더 통합·차등 경로를 쓴다.
  assert.deepEqual(verificationSteps(INDEPENDENT_SCOPE, 'multi-module', { vendor: 'oracle' }).map(step => step.id),
    ['backend', 'backend', 'backend', 'typecheck', 'lint', 'build']);
});

test('해제는 승인 원장에 한 번만 기록하고 잠금과 나머지 승인 칸은 그대로 둔다', (t) => {
  const root = generatedProject(t);
  const lockBefore = readFileSync(join(root, 'reusable-base-lock.json'));
  const before = review(root);

  detachFromUpstream(root, { owner: '  기관 담당자  ', reason: ' 기관 업무 화면을 직접 개발한다 ', now: NOW });

  const after = review(root);
  assert.deepEqual(after.upstreamInheritance,
    { status: 'relinquished', relinquishedAt: '2026-12-07T03:00:00Z', owner: '기관 담당자', reason: '기관 업무 화면을 직접 개발한다' });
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

test('해제한 프로젝트는 추가분 등록을 쓰지 않는다', (t) => {
  const root = generatedProject(t);
  detachFromUpstream(root, { owner: '담당자', reason: '사유', now: NOW });
  assert.throws(() => initializeAdopterProject(root), /relinquished/);
});

test('승계 기록은 일부만 채운 해제·앞날의 해제·승계 상태의 해제 흔적을 거부한다', () => {
  const now = NOW.getTime();
  assert.deepEqual(upstreamInheritanceErrors({ status: 'inherited', relinquishedAt: null, owner: null, reason: null }, { nowMs: now }), []);
  assert.ok(upstreamInheritanceErrors({ status: 'inherited', relinquishedAt: null, owner: '담당자', reason: null }, { nowMs: now }).length);
  assert.ok(upstreamInheritanceErrors({ status: 'relinquished', relinquishedAt: '2026-12-07T03:00:00Z', owner: '', reason: '사유' }, { nowMs: now }).length);
  assert.ok(upstreamInheritanceErrors({ status: 'relinquished', relinquishedAt: '2027-01-01T00:00:00Z', owner: '담당자', reason: '사유' }, { nowMs: now }).length);
  assert.ok(upstreamInheritanceErrors({ status: 'detached', relinquishedAt: null, owner: null, reason: null }, { nowMs: now }).length);
  // 환경 승인 검사도 같은 모양 검사를 쓴다.
  const pending = { ...createPendingAdoptionReview({ product: 'online', profile: 'core' }),
    upstreamInheritance: { status: 'relinquished', relinquishedAt: null, owner: '담당자', reason: '사유' } };
  const errors = validateAdoptionReview(pending, { repoRoot: '.', product: 'online', profile: 'core', environmentId: 'x', scopeDigest: 'y', nowMs: now });
  assert.ok(errors.includes('relinquishedAt must be an actual past UTC instant'), errors.join('\n'));
  // 이관 제품에는 결속 해제 경로가 없어 승계 칸이 없다.
  assert.equal(Object.hasOwn(createPendingAdoptionReview({ product: 'migration-tool', profile: null }), 'upstreamInheritance'), false);
});
