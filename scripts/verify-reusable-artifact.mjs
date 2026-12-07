#!/usr/bin/env node
/** A generated product's checks. Upstream framework regression tests run in the producer repository. */
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { upstreamRelinquished } from './adoption-review.mjs';
import { compositionProfiles } from './composition-profiles.mjs';
import { normalizeBackendLayout } from './reusable-layout.mjs';

// 검증 단계 id 의 정본. 생성기 엔진·서버가 이 목록을 가져가 실패한 단계를 이름으로 말한다.
// 이 파일은 구성 이름 판정(composition-profiles.mjs, Node 내장만)·reusable-layout.mjs·승인 원장 판정(adoption-review.mjs) 밖의 생성기
// 모듈을 가져오지 않는다 — 이관 제품이 이 넷을 함께 복사한다(generate-migration-product.mjs).
export const VERIFICATION_STEP_IDS = Object.freeze(['governance', 'ui-governance', 'entrypoints', 'backend', 'typecheck', 'lint', 'build']);

/** 구성의 벤더. PostgreSQL 은 기본 단계표를 쓴다. */
export const verificationVendor = database => (database?.vendor && database.vendor !== 'postgresql' ? database.vendor : undefined);
/** 벤더 생성물이 통합 시험에 쓰는 번역 입력. */
export const vendorInputPath = vendor => `config/vendor/${vendor}/vendor-input.json`;

/** 벤더 스키마만 다시 보는 범위. 인증 주장이 없고 벤더 프로젝트에만 있다. */
export const VENDOR_SCHEMA_SCOPE = 'vendor-schema';
export const ADOPTER_SCOPE = 'adopter';
/**
 * 원본 승계 주장을 포기한 생성 프로젝트의 일반 검증(ADR-0066). 원본 결속 검사(거버넌스·UI 거버넌스·진입점 계약)를 돌지 않으므로
 * 승인 원장에 해제 기록이 있을 때만 받는다 — 결속을 유지한 프로젝트가 이 범위로 붉은 결속 검사를 건너뛰지 못하게 한다.
 */
export const INDEPENDENT_SCOPE = 'independent';
const GRADLE_OPTIONS = Object.freeze(['--no-daemon', '--warning-mode', 'fail', '--console=plain', '-Dfile.encoding=UTF-8']);
/** 생성물의 기준선과 도입자 마이그레이션을 실제 Flyway 로 적용한 DB 에서 대조하고, 카탈로그 시험과 시나리오를 돌린다. */
export const vendorIntegrationStep = (vendor, layout) => ({ id: 'backend', command: 'node', args: ['scripts/project-composer-vendor-integration.mjs', '--input', vendorInputPath(vendor), '--vendor', vendor, '--layout', layout,
  '--flyway', `classpath:db/vendor/${vendor}`] });

/**
 * 범위·배치에 맞는 검증 단계 표. 명령 목록(verificationCommands)도 이 표에서 만든다.
 * 벤더 생성물의 스키마 시험은 PostgreSQL 컨테이너 대신 그 벤더의 일회용 DB 에서 돈다(ADR-0047 D-10).
 */
export function verificationSteps(scope = 'full', layout = 'multi-module', { vendor } = {}) {
  if (!['contracts', 'backend', 'frontend', 'full', VENDOR_SCHEMA_SCOPE, ADOPTER_SCOPE, INDEPENDENT_SCOPE].includes(scope)) {
    throw new Error(`scope must be contracts, backend, frontend, full, ${ADOPTER_SCOPE}, ${INDEPENDENT_SCOPE} or ${VENDOR_SCHEMA_SCOPE}`);
  }
  normalizeBackendLayout(layout);
  const taskPrefix = layout === 'single-module' ? '' : ':api-server:';
  if (scope === VENDOR_SCHEMA_SCOPE && !vendor) throw new Error('vendor-schema 는 PostgreSQL 외 DB 로 생성한 프로젝트에서만 쓴다');
  // 생성물 인증(거버넌스 첫 단계)을 지나지 않는다. 첫 소스 변경 뒤 전체 검증이 거기서 멈춰도 벤더 스키마 신호는 받게 한다.
  if (scope === VENDOR_SCHEMA_SCOPE) return [
    { id: 'backend', command: 'gradle', args: ['compileJava', 'compileTestJava', `${taskPrefix}harnessTest`, ...GRADLE_OPTIONS] },
    vendorIntegrationStep(vendor, layout),
  ];
  const steps = scope === INDEPENDENT_SCOPE ? [] : [
    { id: 'governance', command: 'node', args: ['scripts/verify-reusable-governance.mjs', ...(scope === ADOPTER_SCOPE ? ['--adopter'] : [])] },
    { id: 'ui-governance', command: 'node', args: ['--test', 'scripts/reusable-ui-governance-contract.test.mjs'] },
    { id: 'entrypoints', command: 'node', args: ['--test', 'scripts/reusable-artifact-entrypoints-contract.test.mjs'] },
  ];
  if (['backend', 'full', ADOPTER_SCOPE, INDEPENDENT_SCOPE].includes(scope)) steps.push(
    { id: 'backend', command: 'gradle', args: ['compileJava', 'compileTestJava', `${taskPrefix}harnessTest`, ...(vendor ? [] : [`${taskPrefix}schemaValidationTest`]), ...GRADLE_OPTIONS] },
    ...(vendor ? [
      vendorIntegrationStep(vendor, layout),
      // 대체 분류 시험의 근거다. CHECK 는 같은 값을 PostgreSQL 과 대조하고, 트리거는 원본 함수의 기대 전이와 대조한다.
      { id: 'backend', command: 'node', args: ['scripts/project-composer-vendor-differential.mjs', '--input', vendorInputPath(vendor), '--vendor', vendor] },
    ] : []),
  );
  if (['frontend', 'full', ADOPTER_SCOPE, INDEPENDENT_SCOPE].includes(scope)) steps.push(
    // next typegen 이 라우트 타입과 next-env.d.ts 를 운영판으로 만든 뒤 tsc 를 돈다 — next-env.d.ts 는 추적하지 않는 Next 생성 파일이라 생성물에
    // 들어가지 않는다(2026-11-09, frontend/.gitignore). 원본 pre-push·verify·CI 와 같은 스크립트다.
    { id: 'typecheck', command: 'pnpm', args: ['-C', 'frontend', 'run', 'type-check'] },
    { id: 'lint', command: 'pnpm', args: ['-C', 'frontend', 'run', 'lint'] },
    { id: 'build', command: 'pnpm', args: ['-C', 'frontend', 'run', 'build'] },
  );
  return steps;
}

export function verificationCommands(scope = 'full', layout = 'multi-module', options = {}) {
  return verificationSteps(scope, layout, options).map(({ command, args }) => [command, args]);
}

export function runCommand(command, args, { root, env = process.env, capture = false } = {}) {
  const windows = process.platform === 'win32';
  const executable = command === 'node' ? process.execPath
    : command === 'gradle' ? (windows ? '.\\gradlew.bat' : './gradlew')
      : windows && ['npm', 'pnpm'].includes(command) ? `${command}.cmd` : command;
  // Only fixed .cmd/.bat commands use the Windows command processor; the root is passed as cwd.
  const result = spawnSync(executable, args, { cwd: root, env, windowsHide: true,
    shell: windows && /\.(?:cmd|bat)$/.test(executable),
    stdio: capture ? 'pipe' : 'inherit', encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
  if (result.error || result.status !== 0) {
    const error = new Error(`${command} failed (${result.status ?? 'spawn'}): ${result.error?.message ?? result.stderr ?? ''}`);
    throw Object.assign(error, { exitCode: result.status ?? null });
  }
  return result.stdout;
}

/**
 * 벤더 생성물의 파일 집합 지문. 인증 증거는 전체 검증을 통과한 그 파일로 돌아야 한다(project-composer-vendor-evidence.mjs). 생성 보고서는 검증 뒤에 결과를 다시 쓰므로 뺀다.
 * 자기 저장소가 아니면 null 이다. 상위 저장소의 목록은 이 폴더를 무시해 빈 집합의 값이 나온다. 도입자가 .git 없이 옮긴 폴더의 검증을 이 때문에 막지 않고, 값이 없으면 증거 기록만 거부된다.
 */
export function vendorArtifactFingerprint(root) {
  if (!existsSync(resolve(root, '.git'))) return null;
  const listed = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (listed.error || listed.status !== 0) return null;
  const hash = createHash('sha256');
  for (const file of listed.stdout.split('\0').filter(Boolean).sort()) {
    if (file === 'project-generation-report.json' || file.split('/').includes('build')) continue;
    let contents;
    try { contents = readFileSync(resolve(root, file)); } catch { contents = '[missing]'; }
    hash.update(`${file}\0`).update(contents).update('\0');
  }
  return hash.digest('hex');
}

/** 프런트엔드 프로세스는 JWT 개인 서명 키링도, 걷은 HMAC 서명 비밀(JWT_SECRET, ADR-0060 2차)도 상속받지 않는다. */
// 프런트 명령에 넘기지 않는 서명 비밀. 정본은 scripts/dev.mjs 의 FRONTEND_WITHHELD_SIGNING_ENV 이고 이 목록은 그 사본이다 —
// 생성물 검증이 개발 기동 스크립트(dev.mjs)에 기대지 않게 사본을 둔다. 두 목록이 같은지는 dev-remote-db-guard 시험이 본다.
// Windows 의 환경 변수 이름은 대소문자를 가리지 않으므로 대문자로 맞춰 거른다(2026-11-25 Codex 3차).
const FRONTEND_WITHHELD_SIGNING_ENV = ['JWT_SIGNING_ACTIVE_KID', 'JWT_SIGNING_KEYS_JSON', 'JWT_SECRET', 'JWT_ACCEPT_LEGACY_HMAC'];

export function stripJwtSigningEnv(env) {
  const withheld = new Set(FRONTEND_WITHHELD_SIGNING_ENV);
  return Object.fromEntries(Object.entries(env).filter(([name]) => !withheld.has(name.toUpperCase())));
}

/** 생성물 검증 단계가 받는 환경. 앱 문맥을 띄우는 시험이 비밀 값을 요구하므로 실행마다 만든다. */
export const artifactStepEnvironment = () => {
  const ephemeralPublicKey = process.env.JWT_VERIFY_KEYS_JSON
    || JSON.stringify({
      'artifact-es256': generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
        .publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    });
  return {
    ...stripJwtSigningEnv(process.env),
    TZ: 'Asia/Seoul',
    JWT_VERIFY_KEYS_JSON: ephemeralPublicKey,
  };
};

export function verifyReusableArtifact({ root, scope = 'full', run = runCommand } = {}) {
  root = resolve(root);
  const lock = JSON.parse(readFileSync(resolve(root, 'reusable-base-lock.json'), 'utf8'));
  if (!compositionProfiles().includes(lock.profile)) throw new Error('generated product lock is required');
  const layout = normalizeBackendLayout(lock.layout);
  // 해제 기록은 모양·대상까지 맞아야 한다(틀리면 여기서 실패한다). 해제한 프로젝트의 어떤 범위 보고서도 인증 증거가 아니다 —
  // 생성 당시 결속을 다시 검사하는 full 도 돌 수는 있지만 결과는 인증 부적격으로 남고 벤더 지문을 남기지 않는다.
  const relinquished = upstreamRelinquished(root);
  if (scope === INDEPENDENT_SCOPE && !relinquished) {
    throw new Error('independent verification requires the upstream relinquishment recorded by `node scripts/adopter-project.mjs detach`');
  }
  const steps = verificationSteps(scope, layout, { vendor: lock.vendorProjection?.vendor });
  const env = artifactStepEnvironment();
  const report = { schemaVersion: 1, authority: scope === VENDOR_SCHEMA_SCOPE ? 'local-vendor-schema-check' : 'local-product-technical-verification', profile: lock.profile,
    scope, layout, sourceCommit: lock.sourceCommit, checkedAt: new Date().toISOString(),
    result: 'started', environmentApproved: false, runtimeScenariosExecuted: false, steps: [],
    ...(scope === ADOPTER_SCOPE ? { certificationEligible: false, authority: 'local-adopter-technical-verification' } : {}),
    ...(scope === INDEPENDENT_SCOPE ? { authority: 'local-independent-verification' } : {}),
    ...(relinquished ? { certificationEligible: false, upstreamInheritance: 'relinquished' } : {}) };
  if (scope === ADOPTER_SCOPE) {
    const project = JSON.parse(readFileSync(resolve(root, 'adopter-project.json'), 'utf8'));
    report.adopterRevision = { codeScope: project.revision?.codeScope,
      registrationSha256: createHash('sha256').update(readFileSync(resolve(root, 'adopter-project.json'))).digest('hex') };
  }
  const reports = resolve(root, 'build/reports/reusable-base');
  mkdirSync(reports, { recursive: true });
  const save = () => writeFileSync(resolve(reports, `${scope}.json`), `${JSON.stringify(report, null, 2)}\n`);
  save();
  // 단계마다 단계 id·명령·결과·소요 시간을 남긴다. 실패하면 그 단계와 명령·종료 코드가 보고서의 failure 다.
  let step;
  try {
    for (const { id, command, args } of steps) {
      process.stdout.write(`[reusable-verify] ${lock.profile}/${layout}: ${command} ${args.join(' ')}\n`);
      step = { id, command: [command, ...args].join(' '), startedAt: Date.now() };
      const stepEnv = id === 'backend' ? env : stripJwtSigningEnv(env);
      run(command, args, { root, env: stepEnv });
      report.steps.push({ step: step.id, command: step.command, result: 'passed', durationMs: Date.now() - step.startedAt });
      step = undefined;
    }
    // 검증 도중 해제가 끝났으면 이 실행은 승계 상태의 증거가 아니다 — 지문을 남기지 않고 실패로 끝낸다.
    if (upstreamRelinquished(root) !== relinquished) throw new Error('upstream inheritance changed during verification; run it again');
    if (scope === 'full' && lock.vendorProjection && !relinquished) report.artifactFingerprint = vendorArtifactFingerprint(root);
    report.result = 'passed';
  } catch (error) {
    if (step) {
      report.failure = { step: step.id, command: step.command, exitCode: error.exitCode ?? null, durationMs: Date.now() - step.startedAt };
      report.steps.push({ ...report.failure, result: 'failed' });
    }
    report.result = 'failed'; throw error;
  }
  finally { save(); }
  return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    const options = { root: resolve(dirname(fileURLToPath(import.meta.url)), '..') };
    for (let index = 0; index < args.length; index += 2) {
      if (!['--root', '--scope'].includes(args[index]) || !args[index + 1]) throw new Error('usage: --root PATH --scope contracts|backend|frontend|full|adopter|independent|vendor-schema');
      options[args[index].slice(2)] = args[index + 1];
    }
    if (!existsSync(resolve(options.root, 'reusable-base-lock.json'))) throw new Error('run this command inside a generated reusable artifact');
    verifyReusableArtifact(options);
  } catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
}
