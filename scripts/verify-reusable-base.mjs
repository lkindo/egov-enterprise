#!/usr/bin/env node
/** Generates and validates a new profile in an owned disposable PostgreSQL container. */
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { presetIds } from './composition-profiles.mjs';
import { runCommand, verifyReusableArtifact } from './verify-reusable-artifact.mjs';
import { normalizeBackendLayout } from './reusable-layout.mjs';
import { projectionLedgerCoverageErrors } from './reusable-projection-ledger.mjs';
import { isCopyableSourceFile, trackedAndUntrackedFiles } from './reusable-source-tree.mjs';
import { COMPOSER_POSTGRES_IMAGE, ownedContainerId } from './project-composer-postgres.mjs';
import { ensureQueued } from './heavy-run-queue.mjs';
import { verifyReusableRuntime } from './reusable-runtime-scenarios.mjs';

/** 생성 직후 원본 쪽에서 원장이 생성기가 지운 파일을 빠짐없이 적었는지 본다(Phase 2 D6). */
export function assertProjectionLedgerCoverage(root, output) {
  const copied = trackedAndUntrackedFiles().filter((rel) => isCopyableSourceFile(rel, root));
  const errors = projectionLedgerCoverageErrors(output, copied);
  if (errors.length) throw new Error(`projection ledger: ${errors.join('; ')}`);
}

/** 공식 생성 검증은 인증 시작 구성만 받는다(presets.json, 11단계 C8). 직접 선택은 verify-project-composer 가 검증한다. */
function assertPresetProfile(profile) {
  const ids = presetIds();
  if (!ids.includes(profile)) throw new Error(`profile must be one of ${ids.join(', ')}`);
}

export function parseBaseVerificationArgs(argv) {
  const options = { layout: 'multi-module' };
  const seen = new Set();
  for (let index = 0; index < argv.length; index += 2) {
    const option = argv[index];
    if (!['--profile', '--layout', '--runtime'].includes(option) || !argv[index + 1] || seen.has(option)) {
      throw new Error(`usage: --profile ${presetIds().join('|')} [--layout multi-module|single-module] [--runtime core]`);
    }
    seen.add(option);
    options[option.slice(2)] = argv[index + 1];
  }
  assertPresetProfile(options.profile);
  normalizeBackendLayout(options.layout);
  assertRuntimeScope(options);
  return options;
}

function assertRuntimeScope({ profile, layout, runtime }) {
  if (runtime !== undefined && (runtime !== 'core' || profile !== 'core' || layout !== 'multi-module')) {
    throw new Error('runtime core requires the core/multi-module PostgreSQL profile');
  }
}

export async function verifyReusableBase({ root, profile, layout = 'multi-module', runtime, run = runCommand, verify = verifyReusableArtifact,
  checkLedger = assertProjectionLedgerCoverage } = {}) {
  assertPresetProfile(profile);
  normalizeBackendLayout(layout);
  assertRuntimeScope({ profile, layout, runtime });
  root = resolve(root);
  const token = randomBytes(8).toString('hex');
  const name = `egov-profile-verify-${token}`;
  const label = 'egov.reusable-verification';
  const reportName = layout === 'multi-module' ? profile : `${profile}-${layout}`;
  const output = resolve(root, `build/reusable-base/source/verified-${reportName}-${token}`);
  const database = resolve(root, `build/reusable-base/verified-${profile}-${token}-db`);
  const docker = (args, options = {}) => run('docker', args, { root, capture: true, ...options });
  let container;
  let report;
  try {
    // No ports and no persistent/shared volumes. Password goes through the child environment only.
    container = docker(['run', '--detach', '--name', name, '--label', `${label}=${token}`,
      '--env', 'POSTGRES_USER=verify', '--env', 'POSTGRES_DB=verify', '--env', 'POSTGRES_PASSWORD', COMPOSER_POSTGRES_IMAGE],
    { env: { ...process.env, POSTGRES_PASSWORD: randomBytes(32).toString('hex') } }).trim();
    if (!ownedContainerId(container)) throw new Error('Docker did not return a container identity');
    let ready = false;
    for (let attempt = 0; attempt < 60; attempt += 1) {
      // TCP readiness excludes the temporary Unix-socket-only initialization server.
      try { docker(['exec', container, 'pg_isready', '-h', '127.0.0.1', '-p', '5432', '-U', 'verify', '-d', 'verify']); ready = true; break; }
      catch { await new Promise(resolve => setTimeout(resolve, 500)); }
    }
    if (!ready) throw new Error('isolated PostgreSQL readiness failed');
    const generate = (script, args) => run('node', [`scripts/${script}`, '--profile', profile, ...args,
      '--allow-dirty', '--allow-non-release-ref'], { root });
    // 구성 해시에 출력 레이아웃이 들어가므로 DB 번들도 같은 레이아웃으로 만든다.
    generate('generate-reusable-base-db.mjs', ['--container', name, '--output', database, '--layout', layout]);
    generate('generate-reusable-base-source.mjs', ['--db-bundle', database, '--output', output, '--layout', layout]);
    const lock = JSON.parse(readFileSync(resolve(output, 'reusable-base-lock.json'), 'utf8'));
    if (lock.profile !== profile) throw new Error('producer returned a different profile');
    if (normalizeBackendLayout(lock.layout) !== layout) throw new Error('producer returned a different layout');
    checkLedger(root, output);
    if (process.platform !== 'win32') chmodSync(resolve(output, 'gradlew'), 0o755);
    run('npm', ['ci', '--ignore-scripts'], { root: output });
    run('pnpm', ['-C', 'frontend', 'install', '--frozen-lockfile'], { root: output });
    report = verify({ root: output });
  } finally {
    if (ownedContainerId(container)) {
      const owned = docker(['inspect', '--format', `{{ index .Config.Labels "${label}" }}`, container]).trim();
      if (owned !== token) throw new Error('container ownership changed; refusing cleanup');
      docker(['rm', '--force', '--volumes', container]);
    }
  }
  const reports = resolve(root, 'build/reports/reusable-base');
  mkdirSync(reports, { recursive: true });
  const save = runtimeVerification => writeFileSync(resolve(reports, `${reportName}.json`), `${JSON.stringify({ ...report,
    layout, artifact: output, runtimeVerification, ...(runtimeVerification?.result === 'passed' ? { runtimeScenariosExecuted: true } : {}) }, null, 2)}\n`);
  try {
    save(runtime ? verifyReusableRuntime({ artifact: output, mode: runtime, run }) : undefined);
  } catch (error) {
    if (runtime) save({ scenario: runtime, result: 'failed' });
    throw error;
  }
  return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // 단독 실행 대상(SOP §6.3) — 무엇이든 시작하기 전에 대기열에서 차례를 기다린다.
  ensureQueued('base-verify');
  try {
    await verifyReusableBase({ root: resolve(dirname(fileURLToPath(import.meta.url)), '..'), ...parseBaseVerificationArgs(process.argv.slice(2)) });
  } catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
}
