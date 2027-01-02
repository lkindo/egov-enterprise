#!/usr/bin/env node
/** Representative custom selections use the public engine and its complete verification path. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureQueued } from './heavy-run-queue.mjs';
import { createComposerEngine } from './project-composer.mjs';
import { normalizeBackendLayout } from './reusable-layout.mjs';
import { reusableRuntimePlan, verifyReusableRuntime } from './reusable-runtime-scenarios.mjs';
import { runCommand } from './verify-reusable-artifact.mjs';

const USAGE = 'Usage: verify-project-composer.mjs --layout multi-module|single-module [--vendor <id> | --runtime approval-survey]';

export function parseComposerVerificationArgs(args) {
  if (![2, 4].includes(args.length) || args[0] !== '--layout' || (args.length === 4 && !['--vendor', '--runtime'].includes(args[2]))) throw new Error(USAGE);
  const layout = normalizeBackendLayout(args[1]);
  if (args[2] === '--runtime') {
    if (layout !== 'single-module' || args[3] !== 'approval-survey') throw new Error(USAGE);
    return { layout, runtime: args[3] };
  }
  return { layout, vendor: args[3] };
}

/** 벤더 실행은 시험 원장의 대표 E2E 시작 구성을 쓴다(인증 입력은 모든 기능의 엔티티·마이그레이션이다). */
export function composerVerificationRecipe({ layout, vendor, runtime, sourceRef, preset }) {
  const selection = vendor ? { preset } : { domains: runtime ? reusableRuntimePlan(runtime).domains
    : layout === 'multi-module' ? ['mail', 'schedule'] : ['board', 'survey'] };
  const name = `composer-${vendor || runtime ? `${vendor ?? runtime}-` : ''}${layout}`;
  return { schemaVersion: 1, project: { name }, sourceRef,
    selection, database: { vendor: vendor ?? 'postgresql' }, backendLayout: layout };
}

async function main(args) {
  ensureQueued('composer-verify');
  const options = parseComposerVerificationArgs(args);
  const { layout, vendor, runtime } = options;
  const { preset } = JSON.parse(readFileSync(resolve(import.meta.dirname, '../config/governance/vendor-test-ledger.json'), 'utf8')).representativeE2e;
  const engine = createComposerEngine();
  const recipe = composerVerificationRecipe({ ...options, sourceRef: engine.catalog().sourceRef, preset });
  const result = await engine.generate(recipe, { onProgress: ({ stage, progress }) => process.stdout.write(`[composer-verification] ${stage} ${progress}%\n`) });
  const reports = resolve(import.meta.dirname, '../build/reports/project-composer');
  mkdirSync(reports, { recursive: true });
  const runtimeVerification = runtime ? verifyReusableRuntime({ artifact: result.projectDirectory, mode: runtime, run: runCommand }) : undefined;
  writeFileSync(resolve(reports, `${vendor || runtime ? `${vendor ?? runtime}-` : ''}${layout}.json`), `${JSON.stringify({ ...result, layout, recipe, runtimeVerification }, null, 2)}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
