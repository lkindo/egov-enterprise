import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { REVIEWED_ON, queryConsumerContractErrors, validateUiQuality } from './ui-quality-scenarios-contract.mjs';
import { verifyDurableEvidenceFromRepository } from './ui-quality-evidence-durability.mjs';
import { lockedUiQualityScenarioIds } from './reusable-governance-integrity.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = join(repoRoot, 'config', 'ui-quality-scenarios.json');
const routeTruthPath = join(repoRoot, 'config', 'ui-route-capabilities.json');
const urlStateCensusPath = join(repoRoot, 'config', 'ui-url-state-census.json');
const e2eRoot = join(repoRoot, 'frontend', 'e2e');
// 원본은 여덟 시나리오 전부를 본다. 생성물은 잠금 파일에 묶인 투영 범위의 시나리오만 잰다. 원본 결속과 기능 소유 재도출은 생성물
//   검증의 UI 거버넌스 계약이 본다.
const isArtifact = existsSync(join(repoRoot, 'reusable-base-lock.json'));
const scenarioIds = lockedUiQualityScenarioIds(repoRoot) ?? undefined;

// Upstream measured-evidence regression explicitly supplies its eight-scenario reader.
// Artifact source validation has no runtime evidence reader or import-time plan execution.
function validateManifest(manifest, routeTruth, artifactRoot = repoRoot, reader = verifyDurableEvidenceFromRepository) {
  return validateUiQuality(manifest, routeTruth, artifactRoot, reader, { scenarioIds });
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function clone(value) {
  return structuredClone(value);
}

function collectFiles(root, predicate) {
  const files = [];
  for (const entry of readdirSync(root)) {
    const absolute = join(root, entry);
    if (statSync(absolute).isDirectory()) files.push(...collectFiles(absolute, predicate));
    else if (predicate(absolute)) files.push(absolute);
  }
  return files;
}

function disablesColorContrast(source) {
  return /\.disableRules\s*\(\s*\[[^\]]*['"]color-contrast['"][^\]]*\]\s*\)/s.test(source);
}

function validateTemporaryFixture(mutator, durableEvidenceReader) {
  const fixtureRoot = mkdtempSync(join(tmpdir(), 'ui-quality-scenarios-'));
  try {
    const fixtureConfig = join(fixtureRoot, 'config');
    mkdirSync(fixtureConfig, { recursive: true });
    const fixturePath = join(fixtureConfig, 'ui-quality-scenarios.json');
    const fixture = clone(readJson(manifestPath));
    mutator(fixture, fixtureRoot);
    writeFileSync(fixturePath, `${JSON.stringify(fixture, null, 2)}\n`, 'utf8');
    return validateManifest(
      readJson(fixturePath),
      readJson(routeTruthPath),
      fixtureRoot,
      durableEvidenceReader,
    );
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true });
  }
}

test('current UI quality scenario manifest has exact schema and repository population', () => {
  const errors = validateManifest(readJson(manifestPath), readJson(routeTruthPath));
  assert.deepEqual(errors, []);
});

test('UI quality technical evidence stays unchanged when its review plan becomes overdue', (t) => {
  const manifest = readJson(manifestPath);
  const routeTruth = readJson(routeTruthPath);
  const baseline = validateManifest(manifest, routeTruth);
  assert.deepEqual(baseline, []);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(`${REVIEWED_ON}T12:00:00Z`) });
  for (const timestamp of [
    `${REVIEWED_ON}T12:00:00Z`,
    '2026-12-07T15:00:00Z',
    '2036-01-01T00:00:00Z',
  ]) {
    t.mock.timers.setTime(Date.parse(timestamp));
    assert.deepEqual(validateManifest(manifest, routeTruth), baseline, timestamp);
  }
});

test('scenario query templates are consumed by their current route and unknown keys turn red', () => {
  const manifest = readJson(manifestPath);
  const census = readJson(urlStateCensusPath);
  assert.deepEqual(queryConsumerContractErrors(manifest, census), []);

  const fixture = clone(manifest);
  fixture.scenarios[0].journeySteps[0].queryTemplate = '?unknownIntent={safeRelativeRoute}';
  assert.match(
    queryConsumerContractErrors(fixture, census).join('\n'),
    /query 'unknownIntent' has no current route consumer/,
  );
});

test('temporary fixtures prove schema, duplicate ID and route population violations turn red', () => {
  const cases = [
    {
      name: 'unknown schema field',
      mutate: (fixture) => { fixture.scenarios[0].surprise = true; },
      expected: /unknown key 'surprise'/,
    },
    {
      name: 'duplicate scenario ID',
      mutate: (fixture) => { fixture.scenarios.push(clone(fixture.scenarios[0])); },
      expected: /duplicate scenario id/,
    },
    {
      name: 'missing first-use onboarding scenario',
      mutate: (fixture) => {
        fixture.scenarios = fixture.scenarios.filter(({ id }) => id !== 'first-use-onboarding');
      },
      expected: isArtifact && scenarioIds.length < 8 ? /applicable baseline archetype/ : /eight baseline archetypes/,
    },
    {
      name: 'duplicate journey step ID',
      mutate: (fixture) => {
        fixture.scenarios[0].journeySteps[1].id = fixture.scenarios[0].journeySteps[0].id;
      },
      expected: /duplicate step id/,
    },
    {
      name: 'unknown mutation task evidence ID',
      mutate: (fixture) => {
        const scenario = fixture.scenarios.find(({ id }) => id === 'user-management-hub');
        scenario.journeySteps[0].requiredTaskEvidenceId = 'unreviewed-mutation-evidence';
      },
      expected: /requiredTaskEvidenceId.*(?:approved scenario-step|unknown)/,
    },
    {
      name: 'duplicate mutation task evidence ID',
      mutate: (fixture) => {
        const scenario = fixture.scenarios.find(({ id }) => id === 'user-management-hub');
        scenario.journeySteps[1].requiredTaskEvidenceId = scenario.journeySteps[0].requiredTaskEvidenceId;
      },
      expected: /requiredTaskEvidenceId.*(?:approved scenario-step|duplicates)/,
    },
    {
      name: 'mutation task evidence moved to the wrong scenario-step',
      mutate: (fixture) => {
        const sourceId = isArtifact && !scenarioIds.includes('board-maker-wizard') ? 'user-management-hub' : 'board-maker-wizard';
        const source = fixture.scenarios.find(({ id }) => id === sourceId).journeySteps[0];
        const target = fixture.scenarios.find(({ id }) => id === 'auth-login').journeySteps[0];
        target.requiredTaskEvidenceId = source.requiredTaskEvidenceId;
        delete source.requiredTaskEvidenceId;
      },
      expected: /requiredTaskEvidenceId.*(?:not approved|approved scenario-step)/,
    },
    {
      name: 'stale parallel board route',
      requires: 'board-article-composer',
      mutate: (fixture) => {
        const scenario = fixture.scenarios.find(({ id }) => id === 'board-article-composer');
        scenario.journeySteps[0].route = '/admin/community/boards/write';
        scenario.journeySteps[0].source = 'frontend/src/app/admin/community/boards/write/page.tsx';
      },
      expected: /route population must exactly|current production-evidenced/,
    },
  ];

  for (const fixtureCase of cases) {
    if (isArtifact && fixtureCase.requires && !scenarioIds.includes(fixtureCase.requires)) continue;
    const errors = validateTemporaryFixture(fixtureCase.mutate).join('\n');
    assert.match(errors, fixtureCase.expected, `${fixtureCase.name} fixture did not turn red`);
  }
});

test('temporary fixtures prove disabled contrast and weakened measurement coverage turn red', () => {
  const contrastDisabled = validateTemporaryFixture((fixture) => {
    fixture.automation.axe.disabledRules.push('color-contrast');
  }).join('\n');
  assert.match(contrastDisabled, /disabledRules must remain empty/);

  const nonDeterministic = validateTemporaryFixture((fixture) => {
    fixture.automation.axe.deterministic = false;
  }).join('\n');
  assert.match(nonDeterministic, /deterministic mode must be true/);

  const missingTaskMetric = validateTemporaryFixture((fixture) => {
    fixture.scenarios[0].taskMetricIds.pop();
  }).join('\n');
  assert.match(missingTaskMetric, /missing a required task metric/);

  const missingPerformanceMetric = validateTemporaryFixture((fixture) => {
    fixture.scenarios[0].performanceMetricIds.pop();
  }).join('\n');
  assert.match(missingPerformanceMetric, /missing route JS\/LCP\/CLS\/interaction evidence/);
});

test('executable axe specs keep color contrast enabled and a disabled-rule fixture turns red', () => {
  assert.equal(
    disablesColorContrast("new AxeBuilder({ page }).disableRules(['color-contrast']).analyze()"),
    true,
    'the deliberate disabled-rule fixture must be detected',
  );
  // [2026-10-28 감사 D6-7] AxeBuilder 는 spec 이 아니라 공용 fixture(frontend/e2e/fixtures/accessibility.ts)가 만든다 — spec 만 보면
  //   그 fixture 에서 끈 color-contrast 를 놓친다. fixture·helper 를 포함한 e2e 의 모든 TS 를 본다.
  const offenders = collectFiles(e2eRoot, (path) => path.endsWith('.ts'))
    .filter((path) => disablesColorContrast(readFileSync(path, 'utf8')))
    .map((path) => relative(repoRoot, path).replaceAll('\\', '/'));
  assert.deepEqual(offenders, [], `color-contrast is disabled in executable E2E sources: ${offenders.join(', ')}`);
});

// 기한·소유자 검사는 measured 가 아닌 기준선과 실행 차단 목록에만 걸린다. 현재 매니페스트가 measured 라도
// 이 부정 사례들이 계속 발화하도록 고정물을 미측정 상태로 되돌린 뒤 변형한다.
function validateUnmeasuredFixture(mutator) {
  return validateTemporaryFixture((fixture, fixtureRoot) => {
    for (const { currentBaseline, journeySteps } of fixture.scenarios) {
      if (currentBaseline.status !== 'measured') continue;
      for (const step of journeySteps) step.truth.status = currentBaseline.routeStatusByStep[step.id];
      delete currentBaseline.routeStatusByStep;
      currentBaseline.status = 'unmeasured';
    }
    fixture.executionBlockers = [{
      id: 'baseline-runtime-evidence',
      status: 'unmeasured',
      reason: '부정 사례 고정물: 미측정 기준선을 명시하는 차단 항목이다.',
      owner: 'quality engineering',
      reviewBy: '2027-02-06',
    }];
    mutator(fixture, fixtureRoot);
  });
}

test('temporary fixtures prove malformed or unbounded unknown evidence turns red', () => {
  const unknown = validateUnmeasuredFixture((fixture) => {
    fixture.scenarios[0].currentBaseline.status = 'unknown';
  }).join('\n');
  assert.match(unknown, /baseline status is unknown or unbounded/);

  const predatesReview = validateUnmeasuredFixture((fixture) => {
    fixture.scenarios[0].currentBaseline.reviewBy = '2026-08-20';
  }).join('\n');
  assert.match(predatesReview, /reviewBy predates its evidence review/);

  // 기한 상한은 미검토(unverified) truth 에만 걸린다. 첫 단계의 라우트가 검토돼 partial 이 되어도
  // 이 검사가 발화하도록 상태를 fixture 안에서 명시한다.
  const unbounded = validateUnmeasuredFixture((fixture) => {
    fixture.scenarios[0].journeySteps[0].truth.status = 'unverified';
    fixture.scenarios[0].journeySteps[0].truth.reviewBy = '2027-08-21';
  }).join('\n');
  assert.match(unbounded, /reviewBy is unbounded beyond 90 days/);

  for (const mutate of [
    (fixture) => { fixture.scenarios[0].currentBaseline.reviewBy = '2026-11-31'; },
    (fixture) => { fixture.executionBlockers[0].reviewBy = '2026-11-31'; },
    (fixture) => { fixture.dimensions.brandThemes[0].reviewBy = '2026-11-31'; },
  ]) {
    assert.match(validateUnmeasuredFixture(mutate).join('\n'), /reviewBy is not a real calendar date/);
  }
  const missingOwner = validateUnmeasuredFixture((fixture) => {
    fixture.scenarios[0].journeySteps[0].truth.status = 'unverified';
    delete fixture.scenarios[0].journeySteps[0].truth.owner;
  }).join('\n');
  assert.match(missingOwner, /owner must be bounded and non-empty/);

  const widenedPolicy = validateUnmeasuredFixture((fixture) => {
    fixture.unknownPolicy.maxReviewDays = 900;
  }).join('\n');
  assert.match(widenedPolicy, /maxReviewDays must remain exactly 90/);

  // 재검토일 상수와 다른 asOf 는 붉다 — 날짜는 상수에서 계산해, 정기 재검토가 상수를 옮겨도 이 부정 사례가 살아 있다.
  const dayAfterReview = new Date(Date.parse(`${REVIEWED_ON}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const silentlyRenewed = validateUnmeasuredFixture((fixture) => {
    fixture.asOf = dayAfterReview;
  }).join('\n');
  assert.match(silentlyRenewed, new RegExp(`asOf must be the reviewed date ${REVIEWED_ON}`));

  // 차단 목록을 비우는 것은 모든 시나리오가 measured 일 때만 받는다.
  const emptiedBlockers = validateUnmeasuredFixture((fixture) => {
    fixture.executionBlockers = [];
  }).join('\n');
  assert.match(emptiedBlockers, /executionBlockers must make unmeasured\/blocked-external evidence explicit/);
});

test('temporary fixtures prove missing evidence paths and privacy-forbidden keys turn red', () => {
  const missingPath = validateTemporaryFixture((fixture) => {
    delete fixture.scenarios[0].currentBaseline.artifactPath;
  }).join('\n');
  assert.match(missingPath, /missing required key 'artifactPath'|missing evidence artifactPath/);

  const falseMeasured = validateTemporaryFixture((fixture) => {
    fixture.scenarios[0].currentBaseline.status = 'measured';
    fixture.scenarios[0].currentBaseline.artifactPath =
      'build/reports/ui-quality-baseline/auth-login/nonexistent-result.json';
  }).join('\n');
  assert.doesNotMatch(falseMeasured, /marked measured but the evidence file is missing/);
  assert.match(falseMeasured, /verified current combined durable summary/);

  const leakedIdentity = validateTemporaryFixture((fixture) => {
    fixture.scenarios[0].currentBaseline.userId = 'synthetic-decoy';
  }).join('\n');
  assert.match(leakedIdentity, /privacy-forbidden artifact\/data key/);

  const leakedMeasuredArtifact = validateTemporaryFixture((fixture, fixtureRoot) => {
    const baseline = fixture.scenarios[0].currentBaseline;
    baseline.status = 'measured';
    const absolute = join(fixtureRoot, ...baseline.artifactPath.split('/'));
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, `${JSON.stringify({
      scenarioId: fixture.scenarios[0].id,
      userId: 'synthetic-decoy',
    })}\n`, 'utf8');
  }).join('\n');
  assert.doesNotMatch(leakedMeasuredArtifact, /measured artifact\.userId is a privacy-forbidden artifact\/data key/);
  assert.match(leakedMeasuredArtifact, /verified current combined durable summary/);
});

// 생성 프로젝트는 미측정 상태로 배포된다. 측정을 모의할 때만 해당 프로젝트의 단계별 등급을 채운다.
function useMeasuredFixture(fixture) {
  for (const { currentBaseline, journeySteps } of fixture.scenarios) {
    if (currentBaseline.status === 'measured') continue;
    currentBaseline.routeStatusByStep = Object.fromEntries(journeySteps.map(({ id, truth }) => [id, truth.status]));
    currentBaseline.status = 'measured';
  }
}

function verifiedCombinedProjection(fixture) {
  const scenarioEvidence = fixture.scenarios
    .map((scenario) => ({
      scenarioId: scenario.id,
      status: 'measured',
      plannedStateCaseCount: scenario.journeySteps.length * 6,
      observedStateCaseCount: scenario.journeySteps.length * 6,
      invalidStateCaseCount: 0,
      plannedPerformanceCaseCount: 6,
      observedPerformanceCaseCount: 6,
      invalidPerformanceCaseCount: 0,
      automatedFindingCount: 0,
      manualFindingCount: 0,
      findingCount: 0,
    }))
    .sort((left, right) => left.scenarioId.localeCompare(right.scenarioId));
  return {
    verified: true,
    reasonCode: 'durable-combined-summary-measured-eligible',
    baselineRunId: 'r13',
    executionId: '123e4567-e89b-42d3-a456-426614174000',
    currentDigest: 'a'.repeat(64),
    scenarioEvidence,
  };
}

test('measured scenarios use the verified tracked combined projection without ignored raw files', () => {
  let projection;
  const errors = validateTemporaryFixture((fixture) => {
    useMeasuredFixture(fixture);
    projection = verifiedCombinedProjection(fixture);
  }, () => projection);

  assert.deepEqual(errors, []);
});

test('measured current route statuses must match every step and the live ledger', () => {
  const fixture = readJson(manifestPath);
  const truth = readJson(routeTruthPath);
  useMeasuredFixture(fixture);
  const { currentBaseline, journeySteps: [step] } = fixture.scenarios[0];
  const statuses = currentBaseline.routeStatusByStep;
  const errors = () => validateManifest(fixture, truth, repoRoot, () => verifiedCombinedProjection(fixture)).join('\n');
  statuses[step.id] = statuses[step.id] === 'live' ? 'partial' : 'live';
  assert.match(errors(), /current route status is stale/);
  statuses[step.id] = 'unverified';
  truth.routes.find(({ route }) => route === step.route).status = 'unverified';
  currentBaseline.reviewBy = '2027-08-21';
  assert.match(errors(), /currentBaseline.reviewBy is unbounded/);
  delete statuses[step.id];
  assert.match(errors(), /routeStatusByStep is missing required key/);
  statuses.unexpected = 'live';
  assert.match(errors(), /routeStatusByStep has unknown key/);
});

test('measured scenarios reject missing, duplicate, and substituted durable projections', () => {
  for (const mutateProjection of [
    (projection) => projection.scenarioEvidence.pop(),
    (projection) => projection.scenarioEvidence.push(structuredClone(projection.scenarioEvidence[0])),
    (projection) => { projection.scenarioEvidence[0].scenarioId = 'substituted-scenario'; },
  ]) {
    let projection;
    const errors = validateTemporaryFixture((fixture) => {
      useMeasuredFixture(fixture);
      projection = verifiedCombinedProjection(fixture);
      mutateProjection(projection);
    }, () => projection).join('\n');

    assert.match(errors, /exact eight-scenario durable projection/);
  }
});
