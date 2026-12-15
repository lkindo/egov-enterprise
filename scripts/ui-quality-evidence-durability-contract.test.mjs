import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  assertBaselineIndex,
  assertCanonicalJsonBytes,
  assertRepositoryIndexAppendOnly,
  canonicalJsonBytes,
} from './ui-quality-evidence-durability.mjs';
import { SCENARIO_CONTRACT_SOURCES, scenarioContractSourceHash } from './ui-quality-scenario-contract-hash.mjs';

const POLICY_ROOT_KEYS = [
  'schemaVersion', 'decisionId', 'status', 'storeMode', 'artifactProvider',
  'retentionDays', 'readers', 'publishers', 'trackedIndexPath', 'indexSchema',
  'redactionReviewers', 'replacementPolicy', 'expiryAndLegalHold',
];
const REQUIRED_INDEX_ENTRY_FIELDS = [
  'schemaVersion', 'baselineRunId', 'evidenceScope', 'buildSha', 'protocolVersion',
  'protocolHash', 'protocolHashStatus', 'buildInputTreeHash', 'dirtyBuildInputDiffHash',
  'executionScenarioManifestHash', 'executionPlanHash',
  'runnerHash', 'coreHash', 'runnerContractHash', 'scenarioContractHash',
  'routeTruthHash', 'privacyRuleHash', 'sourceArtifactAggregateDigest', 'artifactDigest',
  'jsonFileCount', 'automatedJsonFileCount',
  'diagnosticJsonFileCount', 'manualEvidenceCount', 'mediaType',
  'immutableObjectIdentity', 'createdAt', 'retentionExpiry', 'redactionStatus',
  'status', 'supersedes',
];

function assertExactKeys(value, expected, label) {
  assert.equal(value && typeof value === 'object' && !Array.isArray(value), true, `${label} must be an object`);
  assert.deepEqual(Object.keys(value).sort(), [...expected].sort(), `${label} must use the closed key set`);
}

function assertAcceptedPolicy(policy) {
  assertExactKeys(policy, POLICY_ROOT_KEYS, 'durability policy');
  assert.equal(policy.schemaVersion, 1);
  assert.equal(policy.decisionId, 'PD-UIQ-001');
  assert.equal(policy.status, 'accepted');
  assert.equal(policy.storeMode, 'versioned-compact-summary');
  assert.equal(policy.artifactProvider, 'git-tracked-versioned-file-with-git-blob-identity-and-sha256-readback');
  assert.equal(policy.retentionDays, 3650);
  assert.deepEqual(policy.readers, ['public']);
  assert.deepEqual(policy.publishers, ['repository-maintainer-via-main-required-ci']);
  assert.equal(policy.trackedIndexPath, 'config/ui-quality-baseline-index.json');

  assertExactKeys(policy.indexSchema, ['summaryPathTemplate', 'requiredFields'], 'indexSchema');
  assert.equal(
    policy.indexSchema.summaryPathTemplate,
    'config/ui-quality-baseline/summaries/sha256-{artifactDigest}.json',
  );
  assert.deepEqual(policy.indexSchema.requiredFields, REQUIRED_INDEX_ENTRY_FIELDS);

  assertExactKeys(policy.redactionReviewers, ['roles', 'quorum', 'reReviewWhen'], 'redactionReviewers');
  assert.deepEqual(policy.redactionReviewers.roles, ['quality-engineering', 'repository-governance']);
  assert.equal(policy.redactionReviewers.quorum, 1);
  assert.deepEqual(policy.redactionReviewers.reReviewWhen, [
    'summary-schema-change', 'source-evidence-digest-change', 'privacy-rule-change',
    'manual-evidence-addition', 'allowlist-expansion',
  ]);

  assertExactKeys(
    policy.replacementPolicy,
    ['mode', 'currentPointer', 'overwriteExistingSummary', 'requireExactPredecessor'],
    'replacementPolicy',
  );
  assert.equal(policy.replacementPolicy.mode, 'append-new-digest-and-supersedes');
  assert.equal(policy.replacementPolicy.currentPointer, 'currentDigest');
  assert.equal(policy.replacementPolicy.overwriteExistingSummary, false);
  assert.equal(policy.replacementPolicy.requireExactPredecessor, true);

  assertExactKeys(
    policy.expiryAndLegalHold,
    ['automaticDeletion', 'minimumRetentionDays', 'expiryAction', 'legalHoldAction', 'providerWormClaimed'],
    'expiryAndLegalHold',
  );
  assert.equal(policy.expiryAndLegalHold.automaticDeletion, false);
  assert.equal(policy.expiryAndLegalHold.minimumRetentionDays, 3650);
  assert.equal(policy.expiryAndLegalHold.expiryAction, 'explicit-governance-approval-and-append-tombstone');
  assert.equal(policy.expiryAndLegalHold.legalHoldAction, 'block-removal-and-history-rewrite');
  assert.equal(policy.expiryAndLegalHold.providerWormClaimed, false);
}

function assertPublishedHistoricalIndex(index, policy) {
  assertExactKeys(index, ['schemaVersion', 'decisionId', 'storeMode', 'currentDigest', 'entries'], 'index');
  assert.equal(index.schemaVersion, 1);
  assert.equal(index.decisionId, policy.decisionId);
  assert.equal(index.storeMode, policy.storeMode);
  assert.match(index.currentDigest, /^[0-9a-f]{64}$/u);
  assert.equal(index.entries.length, 2, 'UA-04 r12 이력 entry 뒤에 UA-05 r13 결합 entry 하나만 덧붙인다');
  const [historical, current] = index.entries;
  const readSummary = (digest) => assertCanonicalJsonBytes(readFileSync(new URL(
    `../config/ui-quality-baseline/summaries/sha256-${digest}.json`,
    import.meta.url,
  )));
  assert.equal(historical.baselineRunId, 'r12');
  assert.equal(historical.evidenceScope, 'automated-only');
  assert.equal(historical.manualEvidenceCount, 0);
  assert.equal(historical.redactionStatus, 'approved');
  assert.equal(historical.status, 'published');
  assert.equal(historical.supersedes, null);
  const historicalSummary = readSummary(historical.artifactDigest);
  assert.deepEqual(historicalSummary.redaction.approvedByRoles, ['repository-governance']);
  assert.equal(historicalSummary.manual.completedEvidenceCount, 0);
  assert.equal(historicalSummary.promotion.eligible, false);

  assert.equal(current.artifactDigest, index.currentDigest);
  assert.equal(current.baselineRunId, 'r13');
  assert.equal(current.evidenceScope, 'combined');
  assert.equal(current.manualEvidenceCount, 48);
  assert.equal(current.protocolHashStatus, 'recorded');
  assert.equal(current.redactionStatus, 'approved');
  assert.equal(current.status, 'published');
  assert.equal(current.supersedes, historical.artifactDigest);
  const summary = readSummary(index.currentDigest);
  assert.equal(summary.redaction.status, 'approved');
  assert.equal(summary.manual.completedEvidenceCount, 48);
  assert.equal(summary.promotion.status, 'measured');
  assert.equal(summary.promotion.eligible, true);
  assertBaselineIndex(index, new Map([
    [historical.artifactDigest, historicalSummary],
    [index.currentDigest, summary],
  ]));
}

function runGit(root, args) {
  const result = spawnSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(result.status, 0, result.stderr || `git ${args.join(' ')} must succeed`);
  return result.stdout.trim();
}

function writeCanonicalIndex(root, value) {
  const target = join(root, 'config', 'ui-quality-baseline-index.json');
  mkdirSync(join(root, 'config'), { recursive: true });
  writeFileSync(target, canonicalJsonBytes(value));
}

function fixtureIndex(entries) {
  return {
    currentDigest: entries.at(-1)?.artifactDigest ?? null,
    decisionId: 'PD-UIQ-001',
    entries,
    schemaVersion: 1,
    storeMode: 'versioned-compact-summary',
  };
}

test('accepted policy keeps r12 as history and records the measured r13 combined publication', () => {
  const policy = JSON.parse(readFileSync(
    new URL('../config/ui-quality-evidence-policy.json', import.meta.url), 'utf8',
  ));
  const index = JSON.parse(readFileSync(
    new URL('../config/ui-quality-baseline-index.json', import.meta.url), 'utf8',
  ));
  const decisions = readFileSync(
    new URL('../docs/04-operations/pending-decisions.md', import.meta.url), 'utf8',
  );
  const adr = readFileSync(
    new URL('../docs/02-architecture/decisions/ADR-0005-ui-quality-durable-evidence.md', import.meta.url), 'utf8',
  );
  const protocol = readFileSync(
    new URL('../docs/04-operations/ui-ux-baseline-protocol.md', import.meta.url), 'utf8',
  );
  const runbook = readFileSync(
    new URL('../docs/04-operations/ui-ux-modernization-user-action-runbook.md', import.meta.url), 'utf8',
  );
  const plan = readFileSync(
    new URL('../docs/02-architecture/ui-ux-modernization-plan.md', import.meta.url), 'utf8',
  );
  const manifest = JSON.parse(readFileSync(
    new URL('../config/ui-quality-scenarios.json', import.meta.url), 'utf8',
  ));

  assertAcceptedPolicy(policy);
  assertPublishedHistoricalIndex(index, policy);
  assert.doesNotMatch(decisions, /^\| PD-UIQ-001 \|/mu);
  assert.doesNotMatch(decisions, /^### PD-UIQ-001 durable evidence 승인 입력$/mu);
  assert.match(adr, /\*\*Status:\*\* Accepted/u);
  assert.match(adr, /versioned-compact-summary/u);
  assert.match(runbook, /\| 3 \| UA-03 [^\n]*\| `DONE` \|/u);
  assert.match(runbook, /\| 4 \| UA-04 [^\n]*\| `DONE` \|/u);
  // UA-05 는 r13 결합 요약 발행으로 끝났다. 뒤 단계는 각자의 해제 조건이 따로 있어 잠금을 유지한다.
  assert.match(runbook, /\| 5 \| UA-05 [^\n]*\| `DONE` \|/u);
  for (const locked of ['6 \\| UA-06', '7 \\| UA-07', '8 \\| UA-08', '9 \\| UA-09', '10 \\| UA-10']) {
    assert.match(
      runbook,
      new RegExp(`\\| ${locked} [^\\n]*\\| \`LOCKED\` \\|`, 'u'),
      'UA-05 완료가 뒤 단계의 잠금을 대신 해제하지 않는다',
    );
  }
  assert.doesNotMatch(
    runbook,
    /현재 실행 중인 대상은 \*\*UA-05/u,
    '§12 가 UA-05 를 실행 중이라고 계속 주장하면 보류 기록이 문서 안에서 자기모순이 된다',
  );
  assert.match(runbook, /f39ba9930df973710318088ccb00a2800643d9a3/u);
  assert.match(runbook, /32502622801/u);
  assert.match(runbook, /32504902346/u);
  assert.match(runbook, /32504902338/u);
  assert.match(protocol, /f39ba9930df973710318088ccb00a2800643d9a3/u);
  assert.match(protocol, /32502622801/u);
  assert.match(protocol, /32504902346/u);
  assert.match(protocol, /32504902338/u);
  assert.match(plan, /32502622801/u);
  assert.match(plan, /32504902346/u);
  assert.match(plan, /32504902338/u);
  assert.doesNotMatch(runbook, /UA-04 required CI(?:도|가)? (?:남아|완료 및)/u);
  assert.doesNotMatch(runbook, /push와 required CI는 수행하지 않았다/u);
  assert.doesNotMatch(protocol, /required CI readback(?:은)? 아직 남아/u);
  assert.doesNotMatch(protocol, /status=measured[^\n]*파일이 실제로 존재해야/u);
  assert.match(protocol, /tracked current combined summary의 exact 8 scenario·96 state·48 performance·48 manual projection/u);
  assert.match(protocol, /ui-quality-baseline-attempts\/\.staging-<executionId>/u);
  assert.match(protocol, /283번째 파일 `automated-run-seal\.json`/u);
  assert.match(protocol, /worktree raw bytes와 실행 commit의 Git blob bytes가 일치/u);
  assert.match(runbook, /production input dirty fingerprint가 `null`인 clean committed snapshot/u);
  assert.match(plan, /r13 evidence readiness/u);
  assert.doesNotMatch(plan, /merge commit `f39ba9930df973710318088ccb00a2800643d9a3`의 required CI/u);
  assert.match(protocol, /baseline-artifact-durability` \| `unmeasured`/u);
  // 실행 계약 문서는 r13 실행 전 상태로 동결된다. 현재 상태는 매니페스트가 말한다.
  assert.deepEqual(manifest.executionBlockers, [], 'r13 결합 요약이 measured 로 검증된 뒤에는 실행 차단 항목이 남지 않는다');
  assert.ok(manifest.scenarios.every(({ currentBaseline }) => currentBaseline.status === 'measured'));
});

test('policy field removal, widening, and false immutability are reproducible red', () => {
  const policy = JSON.parse(readFileSync(
    new URL('../config/ui-quality-evidence-policy.json', import.meta.url), 'utf8',
  ));
  assertAcceptedPolicy(policy);
  for (const field of POLICY_ROOT_KEYS) {
    const missing = structuredClone(policy);
    delete missing[field];
    assert.throws(() => assertAcceptedPolicy(missing), /closed key set/u);
  }
  assert.throws(() => assertAcceptedPolicy({ ...policy, unexpected: true }), /closed key set/u);
  assert.throws(() => assertAcceptedPolicy({ ...policy, readers: ['public', 'raw-link'] }));
  assert.throws(() => assertAcceptedPolicy({ ...policy, retentionDays: 0 }));
  assert.throws(() => assertAcceptedPolicy({
    ...policy,
    expiryAndLegalHold: { ...policy.expiryAndLegalHold, providerWormClaimed: true },
  }));
});

test('published historical index cannot drop or forge its current entry', () => {
  const policy = JSON.parse(readFileSync(
    new URL('../config/ui-quality-evidence-policy.json', import.meta.url), 'utf8',
  ));
  const index = JSON.parse(readFileSync(
    new URL('../config/ui-quality-baseline-index.json', import.meta.url), 'utf8',
  ));
  assertPublishedHistoricalIndex(index, policy);
  assert.throws(() => assertPublishedHistoricalIndex({ ...index, currentDigest: null }, policy));
  assert.throws(() => assertPublishedHistoricalIndex({ ...index, entries: [] }, policy));
  assert.throws(() => assertPublishedHistoricalIndex({ ...index, rawPath: 'forbidden' }, policy), /closed key set/u);
});

test('ignored baseline JSON is not bulk-tracked as repository evidence', () => {
  const result = spawnSync('git', ['ls-files', '--', 'build/reports/ui-quality-baseline'], {
    encoding: 'utf8', windowsHide: true,
  });
  assert.equal(result.status, 0, 'git tracked-evidence census must execute');
  assert.equal(result.stdout.trim(), '', 'ignored baseline JSON must not be copied into tracked source');
});

test('current index preserves the exact committed append-only prefix', () => {
  assert.doesNotThrow(() => assertRepositoryIndexAppendOnly({
    repoRoot: fileURLToPath(new URL('..', import.meta.url)),
  }));
});

test('required CI compares the whole range: a push against its event base, a manual main run against every main-line change', () => {
  const root = mkdtempSync(join(tmpdir(), 'ui-quality-index-range-'));
  const manual = repoRoot => assertRepositoryIndexAppendOnly({
    repoRoot, githubActions: true, eventName: 'workflow_dispatch', ref: 'refs/heads/main',
  });
  const commit = (message, entries) => {
    if (entries) writeCanonicalIndex(root, fixtureIndex(entries));
    else writeFileSync(join(root, `${message}.txt`), 'unrelated\n', 'utf8');
    runGit(root, ['add', '-A']);
    runGit(root, ['commit', '-q', '-m', message]);
  };
  try {
    runGit(root, ['init', '-b', 'main']);
    // 되돌리기·병합이 작업 트리의 원장을 다시 쓸 때 줄 끝을 바꾸지 않게 한다.
    runGit(root, ['config', 'core.autocrlf', 'false']);
    runGit(root, ['config', 'user.email', 'ui-quality-contract@example.invalid']);
    runGit(root, ['config', 'user.name', 'UI Quality Contract']);
    const first = { artifactDigest: 'a'.repeat(64), supersedes: null };
    const second = { artifactDigest: 'b'.repeat(64), supersedes: first.artifactDigest };
    const rewritten = [{ ...first, artifactDigest: 'c'.repeat(64) }, second];
    commit('publish', [first]);
    commit('one');
    commit('append', [first, second]);
    commit('two');
    const valid = runGit(root, ['rev-parse', 'HEAD']);
    assert.deepEqual(manual(root).entries, [first, second], 'an append-only main history passes');

    // 커밋하지 않은 작업 트리의 원장도 이력의 끝과 이어져야 한다.
    writeCanonicalIndex(root, fixtureIndex(rewritten));
    assert.throws(() => manual(root), /historical entry prefix/u);
    runGit(root, ['reset', '-q', '--hard', valid]);

    // 얕은 복제는 원장을 바꾼 커밋 목록이 조용히 짧아진다.
    const shallow = `${root}-shallow`;
    try {
      runGit(root, ['clone', '-q', '-c', 'core.autocrlf=false', '--depth', '1', pathToFileURL(root).href, shallow]);
      assert.throws(() => manual(shallow), /complete clone/u);
    } finally {
      rmSync(shallow, { recursive: true, force: true });
    }

    // 앞 커밋이 이력을 잘라 내고 뒤 커밋이 원장을 건드리지 않으면, 직전 커밋과의 비교는 통과한다.
    commit('truncate', [{ ...second, supersedes: null }]);
    commit('three');
    assert.doesNotThrow(() => assertRepositoryIndexAppendOnly({ repoRoot: root, previousRevision: 'HEAD^' }),
      'the former last-parent comparison reproduces the false green');
    assert.throws(() => assertRepositoryIndexAppendOnly({
      repoRoot: root, githubActions: true, eventName: 'push', eventBaseRevision: valid,
    }), /preserve history/u);
    assert.throws(() => manual(root), /preserve history/u);

    // 훼손이 병합 커밋의 둘째 부모로 들어와도 main 줄의 변경으로 잡힌다.
    runGit(root, ['reset', '-q', '--hard', valid]);
    runGit(root, ['switch', '-q', '-c', 'side']);
    commit('rewrite', rewritten);
    runGit(root, ['switch', '-q', 'main']);
    runGit(root, ['merge', '-q', '--no-ff', '-m', 'merge side', 'side']);
    commit('four');
    assert.throws(() => manual(root), /historical entry prefix/u);

    // 원장을 지운 이력은 덧붙이기가 아니다.
    runGit(root, ['reset', '-q', '--hard', valid]);
    runGit(root, ['rm', '-q', 'config/ui-quality-baseline-index.json']);
    runGit(root, ['commit', '-q', '-m', 'delete']);
    commit('restore', [first, second]);
    assert.throws(() => manual(root), /must be an object/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('required CI fails closed for missing, zero, unresolvable, and manual-dispatch bases', () => {
  const root = mkdtempSync(join(tmpdir(), 'ui-quality-index-base-'));
  try {
    runGit(root, ['init']);
    runGit(root, ['config', 'user.email', 'ui-quality-contract@example.invalid']);
    runGit(root, ['config', 'user.name', 'UI Quality Contract']);
    writeCanonicalIndex(root, fixtureIndex([]));
    runGit(root, ['add', 'config/ui-quality-baseline-index.json']);
    runGit(root, ['commit', '-m', 'prepared evidence index']);

    for (const eventBaseRevision of ['', '0'.repeat(40), 'f'.repeat(40)]) {
      assert.throws(() => assertRepositoryIndexAppendOnly({
        repoRoot: root,
        githubActions: true,
        eventName: 'push',
        eventBaseRevision,
      }), /event base revision/u);
    }
    // main 밖의 수동 실행을 받으면 PR 머리 커밋에 필수 체크의 초록을 만들어 병합 판정을 대신할 수 있다.
    for (const ref of ['', 'refs/heads/feature', 'refs/heads/main-2', 'refs/pull/1/merge', 'refs/tags/v1.0.0']) {
      assert.throws(() => assertRepositoryIndexAppendOnly({
        repoRoot: root,
        githubActions: true,
        eventName: 'workflow_dispatch',
        eventBaseRevision: runGit(root, ['rev-parse', 'HEAD']),
        ref,
      }), /workflow_dispatch/u, ref);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('required operational CI passes the immutable event base to the append-only validator', () => {
  const workflow = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  assert.match(
    workflow,
    /UI_QUALITY_INDEX_BASE_SHA:\s*\$\{\{ github\.event\.pull_request\.base\.sha \|\| github\.event\.before \}\}/u,
  );
});

test('scenario provenance binds the validator, original regression tests and hash algorithm', () => {
  assert.deepEqual(SCENARIO_CONTRACT_SOURCES, [
    'scripts/ui-quality-scenarios-contract.test.mjs',
    'scripts/ui-quality-scenarios-contract.mjs',
    'scripts/ui-quality-scenario-contract-hash.mjs',
  ]);
  const files = Object.fromEntries(SCENARIO_CONTRACT_SOURCES.map(path => [path,
    createHash('sha256').update(readFileSync(new URL(`../${path}`, import.meta.url))).digest('hex')]));
  const initial = scenarioContractSourceHash(path => files[path]);
  for (const changed of SCENARIO_CONTRACT_SOURCES) {
    assert.notEqual(scenarioContractSourceHash(path => path === changed ? '0'.repeat(64) : files[path]), initial, changed);
  }
  assert.throws(() => scenarioContractSourceHash(() => undefined), /Invalid scenario contract source hash/);
  const runner = readFileSync(new URL('../frontend/scripts/ui-quality-baseline-runner.mjs', import.meta.url), 'utf8');
  const readback = readFileSync(new URL('./ui-quality-evidence-durability.mjs', import.meta.url), 'utf8');
  assert.match(runner, /scenarioContractSourceHash\(relativePath => boundSourceFileHash\(buildSha, relativePath\)\)/);
  assert.match(readback, /hashKey === 'scenarioContractHash'[\s\S]*?scenarioContractSourceHash\(readHash\)/);
});
