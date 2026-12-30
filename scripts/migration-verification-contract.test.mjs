import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

import {
  buildMigrationShardPlan,
  discoverMigrationTestClasses,
  hasDisabledWithoutDocker,
  loadMigrationDurationProfile,
  migrationShardGradleArguments,
  parseShard,
  validateMigrationDurationProfile,
  verifyMigrationShardArtifacts,
  verifyMigrationShardResults,
  verifyMigrationTestSourcesNoDockerSkip,
} from './migration-test-shard.mjs';
import { parseWorkflowJobs, reviewedActionPin } from './required-checks-contract.mjs';
import { verifySourceMigrationProfileProvenance } from './migration-profile-provenance.mjs';

const runner = readFileSync(new URL('./verify.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
// [2026-09-22] workflow 도 같은 정규화를 받는다. `.gitattributes` 의 `* text=auto` 와 Windows
//   core.autocrlf=true 가 체크아웃에서 CRLF 로 바꾸는데 아래 단언들이 \n 앵커라, 이 계약이
//   Windows 에서만 붉었다(기준선 305dcecc5 에서 변경 0건으로 재현). 검사 대상은 내용이지 줄바꿈이 아니다.
const workflow = readFileSync(new URL('../.github/workflows/migration-tool.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
// Exact negative-fixture replacements must behave the same after LF or CRLF checkout.
const moduleBuild = readFileSync(new URL('../migration-tool/build.gradle', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const contractCommand = 'node --test scripts/migration-verification-contract.test.mjs';
const moduleTasks = ':migration-tool:compileJava :migration-tool:compileTestJava :migration-tool:test :migration-tool:bootJar jacocoMigrationCoverageVerification';
const shardedModuleTasks = ':migration-tool:compileJava :migration-tool:bootJar jacocoMigrationCoverageVerification -PmigrationShardExecutionRoot=build/migration-shards';
const gradleOptions = '--no-daemon --warning-mode fail --console=plain -Dfile.encoding=UTF-8';
const standaloneProduct = existsSync(new URL('../migration-product-lock.json', import.meta.url));
const provenanceRoot = fileURLToPath(new URL('../', import.meta.url));


const childOnlyTests = [
  'nuri.migration.EtlMySqlCrashRecoveryIntegrationTest',
  'nuri.migration.MySqlPackagedCliIntegrationTest',
  'nuri.migration.EtlMariaDbCrashRecoveryIntegrationTest',
  'nuri.migration.MariaDbPackagedCliIntegrationTest',
  'nuri.migration.EtlSqlServerCrashRecoveryIntegrationTest',
  'nuri.migration.SqlServerPackagedCliIntegrationTest',
  'nuri.migration.EtlOracleCrashRecoveryIntegrationTest',
  'nuri.migration.OraclePackagedCliIntegrationTest',
  'nuri.migration.state.BoundedMigrationStateTest',
  'nuri.migration.verify.BoundedMigrationVerifierTest',
];
const childOnlyScopes = [
  ['nuri.migration.transform.TransformerRegistry'],
  ['nuri.migration.transform.TypeConverter', 'nuri.migration.transform.CodeTranslator'],
  ['nuri.migration.validate.*'],
  ['nuri.migration.verify.*'],
];
const ordinaryDrillConfiguration = `
tasks.named('test', Test) {
    dependsOn tasks.named('bootJar')
    inputs.files(rootProject.files(
            'tools/migration-workspace/engine.mjs',
            'tools/migration-workspace/store.mjs',
            'tools/migration-workspace/inputs.mjs'))
            .withPropertyName('migrationWorkspaceEngine')
            .withPathSensitivity(PathSensitivity.RELATIVE)
    inputs.file(tasks.named('bootJar').flatMap { it.archiveFile })
            .withPropertyName('migrationDrillJar')
            .withPathSensitivity(PathSensitivity.NONE)
    doFirst {
        systemProperty 'migration.drill.classpath', classpath.asPath
        systemProperty 'migration.drill.jar', tasks.named('bootJar').get().archiveFile.get().asFile.absolutePath
    }
}
tasks.named('pitest') { dependsOn tasks.named('bootJar') }
pitest {
    jvmArgs.add(providers.provider {
        "-Dmigration.drill.classpath=\${sourceSets.test.runtimeClasspath.asPath}".toString()
    })
    jvmArgs.add(providers.provider {
        "-Dmigration.drill.jar=\${tasks.named('bootJar').get().archiveFile.get().asFile.absolutePath}".toString()
    })
}
`;

// Keep quoted Groovy values intact while comments and string decoys cannot supply executable markers.
function gradleCode(source, maskStrings = false) {
  const tokens = source.match(/"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\/[^\n]*|\/\*[\s\S]*?\*\/|[^"'/]+|./g) ?? [];
  return tokens.map((token) => token.startsWith('//') || token.startsWith('/*')
    || (maskStrings && /^["']/.test(token)) ? token.replace(/[^\r\n]/g, ' ') : token).join('');
}

function closeDelimiter(mask, opening, left, right) {
  let depth = 0;
  for (let index = opening; index < mask.length; index++) {
    if (mask[index] === left) depth++;
    if (mask[index] === right && --depth === 0) return index;
  }
  return -1;
}

function sameSet(left, right) {
  return JSON.stringify([...new Set(left)].sort()) === JSON.stringify([...new Set(right)].sort());
}

function readGradleClassList(source, name) {
  const executable = gradleCode(source);
  const mask = gradleCode(executable, true);
  const markers = [...mask.matchAll(new RegExp(`\\b${name}\\s*=\\s*\\[`, 'g'))];
  if (markers.length !== 1) return { error: 'expected one executable literal class list' };
  const opening = mask.indexOf('[', markers[0].index);
  const closing = closeDelimiter(mask, opening, '[', ']');
  const literal = executable.slice(opening, closing + 1);
  // Class globs are ASCII literals; expressions, interpolation and unquoted entries cannot supply evidence.
  if (!/^\[\s*(?:(?:'[A-Za-z0-9_.*]+'|"[A-Za-z0-9_.*]+")(?:\s*,\s*(?:'[A-Za-z0-9_.*]+'|"[A-Za-z0-9_.*]+"))*\s*)?\]$/.test(literal)) {
    return { error: 'expected only quoted literal class globs' };
  }
  return { exclude: [...literal.matchAll(/['"]([A-Za-z0-9_.*]+)['"]/g)].map((match) => match[1]) };
}

function validateDrillBuild(source) {
  const errors = [];
  const executable = gradleCode(source);
  const mask = gradleCode(executable, true);
  const readExclusions = (text) => readGradleClassList(text, 'excludedTestClasses');
  const exclusions = readExclusions(source);
  if (exclusions.error || JSON.stringify(exclusions.exclude) !== JSON.stringify(childOnlyTests)
      || [...mask.matchAll(/\bexcludedTestClasses\b/g)].length !== 1) {
    errors.push('PIT may exclude only the registered exact child-only probes');
  }
  if (/\b(?:exclude|include|filter|onlyIf|ignoreFailures)\b/.test(mask)) {
    errors.push('ordinary migration Test must retain the complete integration test population');
  }

  const conditions = [...mask.matchAll(/\bif\s*\(/g)];
  if (conditions.length !== 1) return [...errors, 'child-only PIT exclusion needs one bounded target scope condition'];
  const marker = conditions[0];
  const opening = mask.indexOf('(', marker.index);
  const closing = closeDelimiter(mask, opening, '(', ')');
  const bodyOpening = mask.indexOf('{', closing + 1);
  const bodyClosing = closeDelimiter(mask, bodyOpening, '{', '}');
  if (closing < 0 || bodyOpening < 0 || bodyClosing < 0) {
    return [...errors, 'child-only PIT condition must have a complete executable body'];
  }
  const body = readExclusions(executable.slice(bodyOpening + 1, bodyClosing));
  const normalize = (text) => text.replace(/\s+/g, ' ').trim();
  const expectedBody = `excludedTestClasses = [ ${childOnlyTests.map((name) => `'${name}'`).join(', ')} ]`;
  if (body.error || JSON.stringify(body.exclude) !== JSON.stringify(childOnlyTests)
      || normalize(executable.slice(bodyOpening + 1, bodyClosing)) !== normalize(expectedBody)) {
    errors.push('the registered PIT exclusions must remain inside the target scope condition');
  }

  // Evaluate the actual supported Groovy boolean expression for exact, broader, and unrelated target sets.
  const sets = [];
  const expression = executable.slice(opening + 1, closing).replace(
    /targetClasses\.get\(\)\.toSet\(\)\s*==\s*(\[[^\]]*\])\.toSet\(\)/g,
    (_, array) => {
      const parsed = readGradleClassList(`scope = ${array}`, 'scope');
      if (parsed.error) return 'INVALID';
      sets.push(parsed.exclude);
      return `B${sets.length - 1}`;
    },
  );
  if (!/^(?:\s|B\d+|true|false|\(|\)|\|\||&&|!)+$/.test(expression)) {
    errors.push('PIT condition must compare complete target sets without broad pattern matching');
  } else {
    const script = expression.replace(/B(\d+)/g, 'values[$1]');
    for (const targets of [...childOnlyScopes, [...childOnlyScopes[1]].reverse(),
      [], ['nuri.*'], ['nuri.migration.*'], ['nuri.migration.verify.*'], ['nuri.migration.validate.*'],
      [...childOnlyScopes[0], 'nuri.migration.artifact.*'],
      [...childOnlyScopes[1], 'nuri.migration.artifact.*']]) {
      try {
        const selected = runInNewContext(script, { values: sets.map((scope) => sameSet(scope, targets)) }, { timeout: 1000 });
        if (selected !== childOnlyScopes.some((scope) => sameSet(scope, targets))) {
          errors.push(`PIT child-only scope drift for ${targets.join(',') || '(empty)'}`);
        }
      } catch {
        errors.push('PIT target scope condition must evaluate without hidden dependencies');
      }
    }
  }

  const normalMarkers = [...mask.matchAll(/\btasks\.named\s*\(/g)].filter((match) =>
    /^tasks\.named\('test'[,)]/.test(executable.slice(match.index)));
  const normal = normalMarkers[0];
  const remaining = normal ? executable.slice(normal.index, marker.index) + executable.slice(bodyClosing + 1) : '';
  if (normalMarkers.length !== 1 || /\btasks\.withType\s*\(\s*Test\s*\)|\btest\s*\{/.test(mask)
      || normalize(remaining) !== normalize(ordinaryDrillConfiguration)) {
    errors.push('ordinary Test and PIT must keep unconditional bootJar and real child runtime paths');
  }
  return errors;
}

// Execute the actual dispatch and helper calls while replacing only process I/O.
// A command in a comment, an uncalled helper, or a different scope cannot count.
function observeMigrationCommands(source, os, failCommand, extraEnv = {}) {
  const commands = [];
  const exits = [];
  const executable = source.replace(/^import [^\r\n]+ from '(?:node:[^']+|\.\/heavy-run-queue\.mjs)';\r?$/gm, '');
  runInNewContext(executable, {
    execSync: (command) => {
      commands.push(command);
      if (command === failCommand) throw new Error('deliberate verification failure');
    },
    platform: () => os,
    randomBytes: () => { throw new Error('frontend build environment must not run'); },
    // 대기열 진입은 pre-push 계약이 순서를 본다 — 여기서는 명령 목록만 본다.
    ensureQueued: () => 'direct',
    process: {
      argv: ['node', 'scripts/verify.mjs', 'migration'],
      env: extraEnv,
      cwd: () => '/migration-contract',
      exit: (code) => exits.push(code),
    },
    console: { log() {}, warn() {}, error() {} },
  }, { timeout: 1000 });
  return { commands, exits };
}

function validateShardedRunner(source, os = 'linux') {
  const expectedGradlew = os === 'win32' ? '.\\gradlew.bat' : './gradlew';
  const { commands, exits } = observeMigrationCommands(source, os, undefined, {
    MIGRATION_SHARD_EXECUTION_ROOT: 'build/migration-shards',
  });
  return JSON.stringify(commands) === JSON.stringify([
    contractCommand,
    'node scripts/migration-test-shard.mjs --verify-artifacts build/migration-shards',
    `${expectedGradlew} ${shardedModuleTasks} ${gradleOptions}`,
  ]) && exits.length === 0 ? [] : ['sharded migration execution must verify the exact artifacts before merged coverage'];
}

function validateRunner(source, os = 'linux') {
  const expectedGradlew = os === 'win32' ? '.\\gradlew.bat' : './gradlew';
  const { commands, exits } = observeMigrationCommands(source, os);
  return JSON.stringify(commands) === JSON.stringify([
    contractCommand,
    `${expectedGradlew} ${moduleTasks} ${gradleOptions}`,
  ]) && exits.length === 0 ? [] : ['migration execution must run only its contract and exact module compile/test/bootJar tasks'];
}

function validateWorkflow(source) {
  const errors = [];
  const executable = source.replace(/\r\n/g, '\n').replace(/^\s*#.*$/gm, '');
  const permissions = executable.match(/^permissions:\n([\s\S]*?)(?=^\S|(?![\s\S]))/m)?.[1]?.trim();
  if (permissions !== 'contents: read'
      || /^ {4}permissions:/m.test(executable)) errors.push('workflow must keep contents read-only without a job override');
  const jobs = parseWorkflowJobs(executable);
  const job = jobs.get('migration-tool') ?? '';
  if (jobs.size !== 1 || !job) errors.push('workflow must have exactly the independent migration-tool job');
  if (/^ {4}if:/m.test(job) || job.includes('continue-on-error:') || job.includes('secrets.')) {
    errors.push('migration verification may not be skipped or forgive failures');
  }
  if (!/^    runs-on: ubuntu-latest\s*$/m.test(job)
      || !/^    timeout-minutes: 60\s*$/m.test(job)) errors.push('migration verification needs its bounded Docker-capable runner');
  const steps = job.split(/(?=^      - )/m).slice(1);
  // 프로필 출처(위 duration profile 시험의 cat-file·merge-base)는 profile.source.commit 까지의 이력이 있어야 닿는다.
  // 얕은 checkout 이면 Gradle 회귀 전에 계약이 붉다 — 2026-10-04~25 주간 실행 4회가 그렇게 멈췄다(ci.yml 이관 두 잡과 같은 규칙).
  const checkout = steps.find((step) => /^      - uses: actions\/checkout@/m.test(step)) ?? '';
  if (!/^          fetch-depth: 0\s*$/m.test(checkout)) {
    errors.push('migration checkout must fetch the full history that binds the duration profile provenance');
  }
  const runSteps = steps.filter((step) => /^        run:/m.test(step));
  const commands = runSteps.map((step) => step.match(/^        run: (.*)$/m)?.[1]?.trim());
  if (JSON.stringify(commands) !== JSON.stringify(['chmod +x gradlew',
    ...(standaloneProduct ? ['node --test scripts/adoption-execute.test.mjs'] : []), 'node scripts/verify.mjs migration'])
      || /^ {4}defaults:/m.test(job)
      || runSteps.some((step) => /^        (?:if|shell):/m.test(step)
        || step.includes('continue-on-error:') || step.includes('working-directory:'))) {
    errors.push('CI must execute the same migration scope unconditionally without npm, frontend, or load commands');
  }
  const actions = [...job.matchAll(/^\s+(?:-\s+)?uses:\s*([^\s#]+)/gm)].map((match) => match[1]);
  const expectedActionNames = [
    'actions/checkout', 'actions/setup-node', 'actions/setup-java', 'gradle/actions/setup-gradle',
    'actions/upload-artifact', 'actions/upload-artifact',
  ];
  if (JSON.stringify(actions.map((action) => action.split('@')[0])) !== JSON.stringify(expectedActionNames)
      || actions.some((action) => !/@[a-f0-9]{40}$/.test(action))) errors.push('workflow actions must be the pinned verification-only action set');
  const gradleSetup = steps.find(step => step.includes('uses: gradle/actions/setup-gradle@')) ?? '';
  const cacheInputs = [...gradleSetup.matchAll(/^ {10}([a-z-]+): ([^\n]+)$/gm)]
    .map(([, key, value]) => [key, value.trim()]);
  // 검토 핀은 REVIEWED_ACTION_PINS 한 곳이 정본이다 — 독립 이관 제품도 required-checks-contract.mjs 를 함께 복사한다.
  if (!gradleSetup.includes(`uses: ${reviewedActionPin('gradle/actions/setup-gradle')}`)
      || JSON.stringify(cacheInputs) !== JSON.stringify([
        ['cache-provider', 'basic'], ['cache-read-only', standaloneProduct ? 'false' : 'true'],
      ]) || /^\s*(?:-\s*)?(?:if|continue-on-error):/m.test(gradleSetup)) {
    errors.push('migration cache must preserve the pinned basic provider and its producer reader or standalone writer');
  }
  if (!/^          node-version: '22'\s*$/m.test(job)
      || !/^          java-version: '25'\s*$/m.test(job)
      || !/^          distribution: temurin\s*$/m.test(job)) errors.push('migration verification requires Node 22 and Temurin JDK 25');
  const artifact = steps.find((step) => step.includes('uses: actions/upload-artifact@')) ?? '';
  if (!/^          path: migration-tool\/build\/libs\/\*\.jar\s*$/m.test(artifact)
      || !/^          if-no-files-found: error\s*$/m.test(artifact)
      || /^        if:/m.test(artifact) || artifact.includes('continue-on-error:')) {
    errors.push('verified bootJar artifact must be retained and missing output must fail');
  }

  if (standaloneProduct) {
    if (!/^  push:\n    branches: \[main, master\]\s*$/m.test(executable)
        || !/^  pull_request:\s*$/m.test(executable)
        || /^    paths(?:-ignore)?:/m.test(executable)) {
      errors.push('standalone product must verify every push and PR without producer CI');
    }
  } else if (/^  (?:push|pull_request):/m.test(executable)) {
    errors.push('automatic change verification belongs to ci.yml; no duplicate migration workflow');
  }
  if (!/^  schedule:\n    - cron: '23 18 \* \* 0'\s*$/m.test(executable)) {
    errors.push('weekly full migration regression must remain scheduled');
  }
  if (!/^  workflow_dispatch:\s*$/m.test(executable)) errors.push('independent verification must allow workflow_dispatch');
  return errors;
}

test('migration scope executes only its independent contracts and module tasks on Windows and Linux', () => {
  assert.deepEqual(validateRunner(runner, 'win32'), []);
  assert.deepEqual(validateRunner(runner, 'linux'), []);
  assert.deepEqual(validateShardedRunner(runner, 'win32'), []);
  assert.deepEqual(validateShardedRunner(runner, 'linux'), []);
  assert.doesNotMatch(moduleBuild, /\b(?:api|implementation|testImplementation)\s+project\(/);
});

test('migration duration profile exactly covers source tests and produces three balanced disjoint shards', () => {
  const profile = loadMigrationDurationProfile();
  const classes = discoverMigrationTestClasses();
  assert.deepEqual(validateMigrationDurationProfile(profile, classes), []);
  assert.equal(classes.length, 201);
  assert.equal(profile.source.classMeasurements?.['nuri.migration.MigrationWorkspacePackagedCliIntegrationTest']?.kind, 'local-junit');
  const plan = buildMigrationShardPlan(profile, classes);
  assert.equal(plan.length, 3);
  assert.deepEqual(plan.flatMap(({ classes: selected }) => selected).sort(), classes);
  assert.equal(new Set(plan.flatMap(({ classes: selected }) => selected)).size, classes.length);
  assert.ok(Math.max(...plan.map(({ durationMs }) => durationMs)) - Math.min(...plan.map(({ durationMs }) => durationMs)) <= 1);
  for (const shard of plan) {
    const args = migrationShardGradleArguments(shard.shard, profile, classes);
    const selected = args.flatMap((value, index) => args[index - 1] === '--tests' ? [value] : []);
    assert.deepEqual(selected, shard.classes);
  }
  assert.throws(() => parseShard('1/2', 3), /invalid migration shard/);
});

test('migration duration profile provenance matches its verification boundary', () => {
  const profile = loadMigrationDurationProfile();
  // Export replaces this exact call and its import after producer Git verification.
  // A product lock in the producer checkout cannot select the exported boundary.
  verifySourceMigrationProfileProvenance(profile, provenanceRoot);
});

test('migration shard profile and evidence drift are reproducible reds', (t) => {
  const profile = loadMigrationDurationProfile();
  const classes = discoverMigrationTestClasses();
  const missing = structuredClone(profile);
  delete missing.durationsMs[classes[0]];
  assert.match(validateMigrationDurationProfile(missing, classes).join('\n'), /missing test classes/);
  const stale = structuredClone(profile);
  stale.durationsMs['nuri.migration.StaleTest'] = 1;
  assert.match(validateMigrationDurationProfile(stale, classes).join('\n'), /stale test classes/);
  const invalid = structuredClone(profile);
  invalid.durationsMs[classes[0]] = 0;
  assert.match(validateMigrationDurationProfile(invalid, classes).join('\n'), /positive integer/);
  const measurement = { kind: 'local-junit', baseCommit: profile.source.commit, measuredAt: '2026-10-30T00:00:00Z' };
  for (const [name, record, expected] of [
    ['nuri.migration.StaleTest', measurement, /no duration/],
    [classes[0], { ...measurement, kind: 'unmeasured' }, /kind must be local-junit/],
    [classes[0], { ...measurement, baseCommit: 'short' }, /full lowercase SHA/],
    [classes[0], { ...measurement, measuredAt: 'not-a-date' }, /timestamp/],
    [classes[0], { ...measurement, junitSha256: 'f'.repeat(64) }, /contain only/],
    [classes[0], null, /contain only/],
  ]) {
    const changed = structuredClone(profile);
    changed.source.classMeasurements = { [name]: record };
    assert.match(validateMigrationDurationProfile(changed, classes).join('\n'), expected);
  }
  for (const records of [null, []]) {
    const changed = structuredClone(profile);
    changed.source.classMeasurements = records;
    assert.match(validateMigrationDurationProfile(changed, classes).join('\n'), /must be an object/);
  }

  const suiteXml = (className, count = 1, { skipped = 0, failures = 0, errors = 0 } = {}) => {
    const cases = Array.from({ length: count }, (_, i) => `<testcase classname="${className}" name="case${i}" />`).join('');
    return `<testsuite tests="${count}" skipped="${skipped}" failures="${failures}" errors="${errors}">${cases}</testsuite>`;
  };
  const root = mkdtempSync(join(tmpdir(), 'migration-shards-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const plan = buildMigrationShardPlan(profile, classes);
  for (const [index, shard] of plan.entries()) {
    const buildRoot = join(root, `migration-test-shard-${index}`, 'migration-tool', 'build');
    const resultRoot = join(buildRoot, 'test-results', 'test');
    mkdirSync(join(buildRoot, 'jacoco'), { recursive: true });
    mkdirSync(resultRoot, { recursive: true });
    writeFileSync(join(buildRoot, 'jacoco', 'test.exec'), `exec-${index}`);
    for (const className of shard.classes) {
      writeFileSync(join(resultRoot, `TEST-${className}.xml`), suiteXml(className, 1));
    }
    writeFileSync(join(buildRoot, 'migration-shard-manifest.json'), JSON.stringify({
      schemaVersion: 1, shard: shard.shard, profileCommit: profile.source.commit, classes: shard.classes,
    }));
  }
  assert.deepEqual(verifyMigrationShardArtifacts(root, profile, classes), []);
  writeFileSync(join(root, 'migration-test-shard-0', 'migration-tool', 'build', 'jacoco', 'test.exec'), '');
  assert.match(verifyMigrationShardArtifacts(root, profile, classes).join('\n'), /empty JaCoCo exec|no nonempty bound/);

  const results = join(root, 'results');
  mkdirSync(results);
  const selected = plan[0].classes.slice(0, 2);
  selected.forEach((className) => writeFileSync(join(results, `TEST-${className}.xml`), suiteXml(className, 1)));
  assert.deepEqual(verifyMigrationShardResults(selected, results), selected);
  writeFileSync(join(results, `TEST-${selected[0]}.xml`), suiteXml(selected[0], 1, { skipped: 1 }));
  assert.throws(() => verifyMigrationShardResults(selected, results), /skipped tests/);
  writeFileSync(join(results, `TEST-${selected[0]}.xml`), '<testsuite tests="0" skipped="0" failures="0" errors="0"/>');
  assert.throws(() => verifyMigrationShardResults(selected, results), /executed no tests/);
  writeFileSync(join(results, `TEST-${selected[0]}$Nested.xml`), suiteXml(`${selected[0]}$Nested`, 2));
  assert.deepEqual(verifyMigrationShardResults(selected, results), selected);
  writeFileSync(join(results, `TEST-${selected[0]}$Nested.xml`), suiteXml(`${selected[0]}$Nested`, 2, { skipped: 1 }));
  assert.throws(() => verifyMigrationShardResults(selected, results), /skipped tests/);
  rmSync(join(results, `TEST-${selected[0]}$Nested.xml`));
  writeFileSync(join(results, `TEST-${selected[0]}.xml`), suiteXml(selected[0], 1, { failures: 1 }));
  assert.throws(() => verifyMigrationShardResults(selected, results), /has failures/);
  writeFileSync(join(results, `TEST-${selected[0]}.xml`), suiteXml(selected[0], 1, { errors: 1 }));
  assert.throws(() => verifyMigrationShardResults(selected, results), /has failures/);
  writeFileSync(join(results, `TEST-${selected[0]}.xml`), '<testsuite tests="1" skipped="0" errors="0"/>');
  assert.throws(() => verifyMigrationShardResults(selected, results), /missing valid 'failures' count/);
  writeFileSync(join(results, `TEST-${selected[0]}.xml`), '<testsuite tests="1" skipped="0" failures="0"/>');
  assert.throws(() => verifyMigrationShardResults(selected, results), /missing valid 'errors' count/);
  writeFileSync(join(results, `TEST-${selected[0]}.xml`), '<testsuite/>');
  assert.throws(() => verifyMigrationShardResults(selected, results), /missing valid 'tests' count/);
  writeFileSync(join(results, `TEST-${selected[0]}.xml`), '<testsuite tests="1" skipped="0" failures="0" errors="0"/>');
  assert.throws(() => verifyMigrationShardResults(selected, results), /does not match actual <testcase> count 0/);
  writeFileSync(join(results, `TEST-${selected[0]}.xml`),
    `<testsuite tests="2" skipped="0" failures="0" errors="0"><testcase classname="${selected[0]}" name="onlyOne" /></testsuite>`);
  assert.throws(() => verifyMigrationShardResults(selected, results), /does not match actual <testcase> count 1/);
  writeFileSync(join(results, `TEST-${selected[0]}.xml`), suiteXml(selected[0], 1));
  writeFileSync(join(results, 'TEST-nuri.migration.UnexpectedTest.xml'), suiteXml('nuri.migration.UnexpectedTest', 1));
  assert.throws(() => verifyMigrationShardResults(selected, results), /result census mismatch/);
  rmSync(join(results, 'TEST-nuri.migration.UnexpectedTest.xml'));
  writeFileSync(join(results, `TEST-${selected[0]}.xml`),
    '<testsuites><testsuite tests="1" skipped="0" failures="0" errors="0"/><testsuite tests="1" skipped="1" failures="0" errors="0"/></testsuites>');
  assert.throws(() => verifyMigrationShardResults(selected, results), /root must be a single <testsuite>/);
  writeFileSync(join(results, `TEST-${selected[0]}.xml`),
    '<testsuite tests="1" data-skipped="0" skipped="1" failures="0" errors="0"/>');
  assert.throws(() => verifyMigrationShardResults(selected, results), /skipped tests/);
  writeFileSync(join(results, `TEST-${selected[0]}.xml`),
    '<!-- <testsuite tests="1" skipped="0" failures="0" errors="0"/> --><testsuite tests="1" skipped="1" failures="0" errors="0"/>');
  assert.throws(() => verifyMigrationShardResults(selected, results), /skipped tests/);
  writeFileSync(join(results, `TEST-${selected[0]}.xml`),
    `<testsuite tests="1" skipped="0" failures="0" errors="0"><testcase name="a" classname="${selected[0]}"/>`);
  assert.throws(() => verifyMigrationShardResults(selected, results), /unclosed/);
  writeFileSync(join(results, `TEST-${selected[0]}.xml`),
    `<testsuite tests="1" skipped="0" failures="0" errors="0"><testcase name="a" classname="${selected[0]}"></testsuite>`);
  assert.throws(() => verifyMigrationShardResults(selected, results), /mismatched or unclosed/);
  writeFileSync(join(results, `TEST-${selected[0]}.xml`),
    '<testsuite tests="1" skipped="0" failures="0" errors="0"><testsuite tests="1" skipped="0" failures="0" errors="0"/></testsuite>');
  assert.throws(() => verifyMigrationShardResults(selected, results), /nested or multiple <testsuite>/);
  writeFileSync(join(results, `TEST-${selected[0]}.xml`),
    `<testsuite tests="1" skipped="0" failures="0" errors="0"><testcase name="x" classname="nuri.migration.OtherTest"/></testsuite>`);
  assert.throws(() => verifyMigrationShardResults(selected, results), /does not match/);
  writeFileSync(join(results, `TEST-${selected[0]}.xml`),
    `<testsuite tests="1" skipped="0" failures="0" errors="0"><testcase classname="${selected[0]}" name="ok" /><system-out><![CDATA[<!--]]></system-out><skipped/><system-err><![CDATA[-->]]></system-err></testsuite>`);
  assert.throws(() => verifyMigrationShardResults(selected, results), /<skipped>/);
  writeFileSync(join(results, `TEST-${selected[0]}.xml`),
    `<testsuite tests="1" skipped="0" failures="0" errors="0"><testcase classname="${selected[0]}" name="ok" /><system-out><![CDATA[<!--]]></system-out><testcase classname="nuri.migration.OtherTest" name="x" /><system-err><![CDATA[-->]]></system-err></testsuite>`);
  assert.throws(() => verifyMigrationShardResults(selected, results), /does not match/);
  writeFileSync(join(results, `TEST-${selected[0]}.xml`),
    `<testsuite tests="1" skipped="0" failures="0" errors="0"><testcase classname="${selected[0]}" name="ok" /><system-out><![CDATA[<skipped/>]]></system-out></testsuite>`);
  assert.deepEqual(verifyMigrationShardResults(selected, results), selected);
});

test('migration test sources cannot skip PostgreSQL tests with disabledWithoutDocker', (t) => {
  const repoRoot = fileURLToPath(new URL('..', import.meta.url));
  verifyMigrationTestSourcesNoDockerSkip(repoRoot);
  assert.equal(hasDisabledWithoutDocker('@org.testcontainers.junit.jupiter.Testcontainers(disabledWithoutDocker = true) class T {}'), true);
  assert.equal(hasDisabledWithoutDocker('@ Testcontainers(disabledWithoutDocker = true) class T {}'), true);
  assert.equal(hasDisabledWithoutDocker('@/* comment */Testcontainers(disabledWithoutDocker = true) class T {}'), true);
  assert.equal(hasDisabledWithoutDocker('@Testcontainers(disabledWithout\\u0044ocker = true) class T {}'), true);
  assert.equal(hasDisabledWithoutDocker('@Testcontainers(disabledWithoutDocker = (true)) class T {}'), true);
  assert.equal(hasDisabledWithoutDocker('@Testcontainers(parallel = (true), disabledWithoutDocker = true) class T {}'), true);
  assert.equal(hasDisabledWithoutDocker('@Testcontainers(disabledWithoutDocker = FLAG) class T {}'), true);
  assert.equal(hasDisabledWithoutDocker('@Testcontainers class T {}'), false);
  assert.equal(hasDisabledWithoutDocker('@Testcontainers(disabledWithoutDocker = false) class T {}'), false);
  const root = mkdtempSync(join(tmpdir(), 'migration-docker-skip-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const targetDir = join(root, 'migration-tool', 'src', 'test', 'java', 'nuri', 'migration');
  mkdirSync(targetDir, { recursive: true });
  const original = readFileSync(join(repoRoot, 'migration-tool', 'src', 'test', 'java', 'nuri', 'migration', 'EtlSequenceResetPostgresIntegrationTest.java'), 'utf8');
  writeFileSync(join(targetDir, 'EtlSequenceResetPostgresIntegrationTest.java'),
    original.replace('@Testcontainers', '@Testcontainers(disabledWithoutDocker = true)'));
  assert.throws(() => verifyMigrationTestSourcesNoDockerSkip(root), /disabledWithoutDocker/);
});

test('child-only PIT probes are excluded only from the four exact CI target scopes while ordinary Test retains them', () => {
  assert.deepEqual(validateDrillBuild(moduleBuild), []);
  assert.deepEqual(validateDrillBuild(moduleBuild.replace(/\n/g, '\r\n')), []);
  assert.deepEqual(validateRunner(runner, 'win32'), []);
  assert.deepEqual(validateRunner(runner, 'linux'), []);
  assert.deepEqual(validateWorkflow(workflow), []);
});

test('broad PIT exclusions, unregistered engine probes, and ordinary Test filters turn red', () => {
  for (const mutate of [
    (source) => source.replace(childOnlyTests[0], 'nuri.migration.*IntegrationTest'),
    (source) => source.replace(`,\n                '${childOnlyTests[3]}'`, ''),
    (source) => source.replace(`,\n                '${childOnlyTests[4]}'`, ''),
    (source) => source.replace(`,\n                '${childOnlyTests[5]}'`, ''),
    (source) => source.replace(`,\n                '${childOnlyTests[6]}'`, ''),
    (source) => source.replace(`'${childOnlyTests[1]}'`, `'${childOnlyTests[1]}',\n                'nuri.migration.EtlOraclePostgresIntegrationTest'`),
    (source) => source.replace("tasks.named('test', Test) {", "tasks.named('test', Test) {\n    exclude '**/*IntegrationTest*'"),
    (source) => source.replace("tasks.named('test', Test) {", "tasks.named('test', Test) {\n    onlyIf { false }"),
    (source) => `tasks.named('test') { enabled = false }\n${source}`,
    (source) => `tasks.withType(Test) { enabled = false }\n${source}`,
    (source) => source.replace("dependsOn tasks.named('bootJar')", "// dependsOn tasks.named('bootJar')"),
    ...['tools/migration-workspace/engine.mjs', 'tools/migration-workspace/store.mjs',
      'tools/migration-workspace/inputs.mjs'].map(file => source => source.replace(file, `${file}.missing`)),
    (source) => source.replace("inputs.file(tasks.named('bootJar').flatMap { it.archiveFile })",
      "inputs.file('fake-application.jar')"),
    (source) => source.replace('    inputs.files(rootProject.files(', '    /* inputs.files(rootProject.files(')
      .replace(".withPropertyName('migrationWorkspaceEngine')", ".withPropertyName('migrationWorkspaceEngine') */"),
    (source) => source.replace('    inputs.files(rootProject.files(', '    doFirst {\n    inputs.files(rootProject.files(')
      .replace('    doFirst {\n        systemProperty', '        systemProperty'),
    (source) => source.replace("systemProperty 'migration.drill.classpath', classpath.asPath",
      "systemProperty 'migration.drill.classpath', 'fake-classpath'"),
    (source) => source.replace("systemProperty 'migration.drill.jar', tasks.named('bootJar').get().archiveFile.get().asFile.absolutePath",
      "systemProperty 'migration.drill.jar', 'fake-application.jar'"),
  ]) {
    const changed = mutate(moduleBuild);
    assert.notEqual(changed, moduleBuild);
    assert.ok(validateDrillBuild(changed).length);
    assert.ok(validateDrillBuild(changed.replace(/\n/g, '\r\n')).length);
  }
});

test('unconditional, broadened, disabled, and comment or quoted-string PIT policies turn red', () => {
  for (const mutate of [
    (source) => source.replace('if (targetClasses.get()', 'if (true || targetClasses.get()'),
    (source) => source.replace('if (targetClasses.get()', 'if (false && targetClasses.get()'),
    (source) => source.replace("['nuri.migration.transform.TransformerRegistry'].toSet()", "['nuri.*'].toSet()"),
    (source) => source.replace('excludedTestClasses = [', '// excludedTestClasses = ['),
    (source) => source.replace('    if (targetClasses.get()', '    /* if (targetClasses.get()')
      .replace('    jvmArgs.add(providers.provider {', '    */\n    jvmArgs.add(providers.provider {'),
    (source) => source.replace('    if (targetClasses.get()', "    def decoy = '''if (targetClasses.get()")
      .replace('    jvmArgs.add(providers.provider {', "    '''\n    jvmArgs.add(providers.provider {"),
  ]) {
    const changed = mutate(moduleBuild);
    assert.notEqual(changed, moduleBuild);
    assert.ok(validateDrillBuild(changed).length);
  }
});

test('online coupling, removed commands, unqualified Gradle tasks, and load invocation turn red', () => {
  for (const mutate of [
    (source) => source.replace("scope === 'migration'", "scope === 'missing-migration'"),
    (source) => source.replace(`run('${contractCommand}');`, `// run('${contractCommand}');`),
    (source) => source.replace(`run('${contractCommand}');`, `runRepositoryContracts();\n    run('${contractCommand}');`),
    (source) => source.replace(':migration-tool:test :migration-tool:bootJar', 'test :migration-tool:bootJar'),
    (source) => source.replace(':migration-tool:bootJar', ':migration-tool:bootRun'),
    (source) => source.replace(' jacocoMigrationCoverageVerification', ''),
    (source) => source.replace('jacocoMigrationCoverageVerification', 'jacocoRootCoverageVerification'),
    (source) => source.replace(`run('${contractCommand}');`, `run('java -jar migration-tool.jar load');\n    run('${contractCommand}');`),
  ]) {
    const changed = mutate(runner);
    assert.notEqual(changed, runner);
    assert.ok(validateRunner(changed).length > 0 || validateShardedRunner(changed).length > 0);
  }
});

test('migration scope propagates contract and Gradle failure before claiming completion', () => {
  const contractFailure = observeMigrationCommands(runner, 'linux', contractCommand);
  assert.deepEqual(contractFailure.commands, [contractCommand]);
  assert.deepEqual(contractFailure.exits, [1]);
  const gradleFailure = observeMigrationCommands(runner, 'linux', `./gradlew ${moduleTasks} ${gradleOptions}`);
  assert.deepEqual(gradleFailure.exits, [1]);
});

test('migration CI binds the real runner without online dependencies or operational publication', () => {
  assert.deepEqual(validateWorkflow(workflow), []);
  // 얕은 checkout 은 프로필 출처 커밋을 받지 못한다 — 줄 삭제·깊이 1·주석 처리·다른 단계로 옮기기 모두 같은 문구로 붉다.
  for (const changed of [
    workflow.replace('          fetch-depth: 0\n', ''),
    workflow.replace('          fetch-depth: 0', '          fetch-depth: 1'),
    workflow.replace('          fetch-depth: 0', '          # fetch-depth: 0'),
    workflow.replace('          fetch-depth: 0\n', '').replace('          if-no-files-found: error\n',
      '          if-no-files-found: error\n          fetch-depth: 0\n'),
  ]) {
    assert.notEqual(changed, workflow);
    assert.ok(validateWorkflow(changed).some((error) => error.includes('duration profile provenance')));
  }
});

test('migration cache rejects missing, inverted, disabled or overridden reader/writer roles', () => {
  const expectedReadOnly = standaloneProduct ? 'false' : 'true';
  for (const mutate of [
    source => source.replace(`          cache-read-only: ${expectedReadOnly}\n`, ''),
    source => source.replace(`cache-read-only: ${expectedReadOnly}`, `cache-read-only: ${standaloneProduct ? 'true' : 'false'}`),
    source => source.replace('cache-provider: basic', 'cache-provider: enhanced'),
    source => source.replace('cache-provider: basic', 'cache-provider: basic\n          cache-write-only: true'),
    source => source.replace('cache-provider: basic', 'cache-provider: basic\n          cache-disabled: true'),
    source => source.replace('      - uses: gradle/actions/setup-gradle@', '      - if: false\n        uses: gradle/actions/setup-gradle@'),
  ]) {
    const changed = mutate(workflow);
    assert.notEqual(changed, workflow);
    assert.ok(validateWorkflow(changed).some(error => error.includes('migration cache')));
  }
});

test('missing or conditional execution, broad dependencies, write permissions, and missing artifacts turn red', () => {
  for (const mutate of [
    (source) => source.replace('run: node scripts/verify.mjs migration', '# run: node scripts/verify.mjs migration'),
    (source) => source.replace('run: node scripts/verify.mjs migration', "if: false\n        run: node scripts/verify.mjs migration"),
    (source) => source.replace('run: node scripts/verify.mjs migration', 'run: npm run verify'),
    (source) => source.replace('run: node scripts/verify.mjs migration', 'run: java -jar migration-tool.jar load'),
    (source) => source.replace('contents: read', 'contents: write'),
    (source) => source.replace('contents: read', 'contents: read\n  actions: write'),
    (source) => source.replace('run: node scripts/verify.mjs migration', 'shell: echo {0}\n        run: node scripts/verify.mjs migration'),
    (source) => source.replace("cron: '23 18 * * 0'", "cron: '23 18 * * 1'"),
    (source) => standaloneProduct
      ? source.replace('  pull_request:\n', '')
      : source.replace('  workflow_dispatch:', '  push:\n  workflow_dispatch:'),
    (source) => source.replace('if-no-files-found: error', 'if-no-files-found: ignore'),
    (source) => source.replace(/actions\/checkout@[a-f0-9]{40}/, 'actions/checkout@main'),
  ]) {
    const changed = mutate(workflow);
    assert.notEqual(changed, workflow, 'negative workflow fixture must change its input');
    assert.notDeepEqual(validateWorkflow(changed), []);
  }
});

test('job, command and artifact guards keep rejecting nested bypass tokens after splitting anchored checks', () => {
  for (const [before, after, message] of [
    ['    runs-on:', '    if: false\n    runs-on:', 'migration verification may not be skipped'],
    ['    steps:', '    continue-on-error: true\n    steps:', 'migration verification may not be skipped'],
    ['    steps:', "    env:\n      TOKEN: '${{ secrets.DEPLOY_TOKEN }}'\n    steps:", 'migration verification may not be skipped'],
    ['run: node scripts/verify.mjs migration', 'continue-on-error: true\n        run: node scripts/verify.mjs migration', 'CI must execute the same migration scope'],
    ['run: node scripts/verify.mjs migration', 'working-directory: another-product\n        run: node scripts/verify.mjs migration', 'CI must execute the same migration scope'],
    ['if-no-files-found: error', 'if-no-files-found: error\n        continue-on-error: true', 'verified bootJar artifact must be retained'],
  ]) {
    const changed = workflow.replace(before, after);
    assert.notEqual(changed, workflow);
    assert.ok(validateWorkflow(changed).some(error => error.includes(message)), message);
  }
});
