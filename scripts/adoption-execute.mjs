#!/usr/bin/env node
/** Institution entry point. --execute is explicit; source CI never invokes deployment or load. */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, normalize, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { adoptionScope, containedFile, sha256, validateAdoptionReview } from './adoption-review.mjs';
import { compositionProfiles } from './composition-profiles.mjs';
import { hasMigrationTool } from './reusable-layout.mjs';
import { runCommand } from './verify-reusable-artifact.mjs';
import { validateReleaseManifest } from './release-images.mjs';

const read = (root, file) => JSON.parse(readFileSync(containedFile(root, file), 'utf8'));
const exactKeys = (value, keys) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !keys.includes(key))) throw new Error('unknown execution fields');
};
const image = value => typeof value === 'string' && /^[a-z0-9][a-z0-9._:/-]*@sha256:[a-f0-9]{64}$/.test(value);

export function executionPlan(root, path, environmentId) {
  const value = read(root, path);
  exactKeys(value, ['schemaVersion', 'product', 'profile', 'environmentId', 'images', 'releaseManifest', 'dbMode', 'migration']);
  if (value.schemaVersion !== 1 || typeof environmentId !== 'string' || !environmentId.trim()
    || value.environmentId !== environmentId) throw new Error('execution environment must match explicitly');
  const { product, profile } = value;
  let lock = null;
  if (product === 'online') {
    const lockPath = resolve(root, 'reusable-base-lock.json');
    if (!existsSync(lockPath)) {
      throw new Error('online execution requires the matching generated product profile');
    }
    lock = JSON.parse(readFileSync(lockPath, 'utf8'));
    if (lock.profile !== profile) {
      throw new Error('online execution requires the matching generated product profile');
    }
  }
  const approvalPath = product === 'online' ? 'config/governance/adoption-review.json' : 'config/governance/migration-adoption-review.json';
  const approval = read(root, approvalPath);
  const scope = adoptionScope(root, { product, profile });
  const errors = validateAdoptionReview(approval, { repoRoot: root, product, profile, environmentId, scopeDigest: scope.digest });
  const binding = approval.evidence?.find(entry => entry.control === 'execution-artifacts');
  if (binding?.path !== path || binding?.sha256 !== sha256(readFileSync(containedFile(root, path)))) errors.push('execution artifacts must be explicitly reviewed and hash-bound');
  if (errors.length) throw new Error(errors.join('\n'));
  if (product === 'online') {
    exactKeys(value.images, ['api', 'frontend']);
    if (value.migration !== undefined || !image(value.images.api) || !image(value.images.frontend)) throw new Error('exact registry image digests are required');
    const dbMode = value.dbMode === undefined ? 'bundled' : value.dbMode;
    if (dbMode !== 'bundled' && dbMode !== 'managed') throw new Error('online execution dbMode must be bundled or managed');
    const recipeVendor = lock?.composition?.recipe?.database?.vendor ?? 'postgresql';
    const projectedVendor = lock?.vendorProjection?.vendor ?? recipeVendor;
    if (dbMode === 'managed' && (recipeVendor !== 'postgresql' || projectedVendor !== 'postgresql' || lock?.vendorProjection)) {
      throw new Error(`online execution dbMode=managed requires postgresql database vendor, got ${projectedVendor}`);
    }
    exactKeys(value.releaseManifest, ['path', 'sha256']);
    const manifestPath = containedFile(root, value.releaseManifest.path);
    const manifestBytes = readFileSync(manifestPath);
    if (sha256(manifestBytes) !== value.releaseManifest.sha256) throw new Error('release manifest hash mismatch');
    const manifest = validateReleaseManifest(JSON.parse(manifestBytes.toString('utf8')));
    if (manifest.apiImage !== value.images.api || manifest.frontendImage !== value.images.frontend) {
      throw new Error('release manifest must match the reviewed image pair');
    }
    return { product, profile, environmentId, dbMode, images: value.images,
      releaseManifest: value.releaseManifest,
      command: 'bash', args: ['scripts/deploy.sh', manifestPath],
      env: { API_IMAGE_REF: value.images.api, FRONTEND_IMAGE_REF: value.images.frontend, DEPLOY_DB_MODE: dbMode } };
  }
  if (value.dbMode !== undefined) throw new Error('migration execution cannot declare dbMode');
  exactKeys(value.migration, ['jar', 'mapping', 'inventory', 'plan', 'mode', 'sourceAdapter', 'schemas', 'ackSourceFreeze',
    'ackControlSchemaUpgrade', 'archiveDir']);
  const migration = value.migration;
  // [ADR-0029 L3c] 이미 있는 제어 스키마를 올리는 확인은 선택 boolean 이고 commit 에서만 쓴다. 승인 범위 밖 값은 거부한다.
  if (migration.ackControlSchemaUpgrade !== undefined
    && (typeof migration.ackControlSchemaUpgrade !== 'boolean'
      || (migration.ackControlSchemaUpgrade && migration.mode !== 'commit'))) {
    throw new Error('ackControlSchemaUpgrade must be a boolean and true only for a reviewed commit load');
  }
  if (value.images !== undefined || value.releaseManifest !== undefined || !['dry-run', 'commit'].includes(migration.mode)
    || migration.sourceAdapter !== 'postgresql-pg-catalog' || migration.ackSourceFreeze !== true
    || !Array.isArray(migration.schemas) || migration.schemas.length === 0
    || migration.schemas.some(schema => typeof schema !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(schema))) {
    throw new Error('execution wrapper currently requires the reviewed PostgreSQL adapter, schemas, mode and freeze acknowledgement');
  }
  // [ADR-0029 L3e] 보관 덤프·격리 키 반출 디렉터리는 commit 에서만, 검토한 절대 경로로, 이 저장소 밖에만 둔다. 링크·승인
  // 산출물·Git 작업 트리 검사는 load 가 다시 한다(ArchiveLocationGuard). 원시 값 덤프가 검토 범위에 섞이지 않게 한다.
  const archiveDir = migration.archiveDir;
  if (archiveDir !== undefined) {
    const outside = typeof archiveDir === 'string' && isAbsolute(archiveDir)
      && (rel => rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel))(relative(root, archiveDir));
    if (migration.mode !== 'commit' || !outside || normalize(archiveDir) !== archiveDir) {
      throw new Error('archiveDir must be a normalized absolute path outside the repository and is allowed only for commit');
    }
  }
  const files = {};
  for (const role of ['jar', 'mapping', 'inventory', 'plan']) {
    const entry = migration[role];
    exactKeys(entry, ['path', 'sha256']);
    const file = containedFile(root, entry.path);
    if (sha256(readFileSync(file)) !== entry.sha256) throw new Error(`execution ${role} hash mismatch`);
    if (role === 'jar' && !file.endsWith('.jar')) throw new Error('migration artifact must be a JAR');
    files[role] = file;
  }
  // The existing ADR-0008 load surface still validates plan approval, inventory,
  // endpoint/driver/target fingerprints and live source scope. This wrapper cannot bypass it.
  return { product, profile, environmentId, command: 'java', args: ['-jar', files.jar,
    '--command=load', `--mapping=${files.mapping}`, `--inventory=${files.inventory}`, `--plan=${files.plan}`,
    `--mode=${migration.mode}`, `--source-adapter=${migration.sourceAdapter}`, `--schemas=${migration.schemas.join(',')}`,
    `--ack-adapter=${migration.sourceAdapter}`, '--ack-source-freeze',
    ...(migration.ackControlSchemaUpgrade === true ? ['--ack-control-schema-upgrade'] : []),
    ...(archiveDir === undefined ? [] : [`--archive-dir=${archiveDir}`])], env: {} };
}

export function executeAdoption({ root, path, environmentId, execute = false, run = runCommand } = {}) {
  root = resolve(root);
  const before = executionPlan(root, path, environmentId);
  const technical = before.product === 'migration-tool'
    ? migrationVerification(root) : ['scripts/verify-reusable-artifact.mjs'];
  run('node', technical, { root });
  // Compilation, tests or time passage cannot leave an earlier approval silently valid.
  const after = executionPlan(root, path, environmentId);
  if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error('execution scope changed during verification');
  if (execute) {
    if (after.product === 'online') {
      const shellDbMode = process.env.DEPLOY_DB_MODE?.trim().toLowerCase();
      if (shellDbMode && shellDbMode !== after.dbMode) {
        throw new Error(`shell DEPLOY_DB_MODE (${shellDbMode}) does not match reviewed execution dbMode (${after.dbMode})`);
      }
    }
    run(after.command, after.args, { root, env: { ...process.env, ...after.env } });
  }
  return { product: after.product, profile: after.profile, environmentId,
    technicalValidation: 'passed', executionEnvelopeValid: true, executed: execute,
    liveEnvironmentCertified: false };
}

function migrationVerification(root) {
  if (!existsSync(resolve(root, 'reusable-base-lock.json'))) return ['scripts/verify.mjs', 'migration'];
  const lock = read(root, 'reusable-base-lock.json');
  const layout = lock.layout ?? 'multi-module';
  if (!compositionProfiles().includes(lock.profile)
      || !['multi-module', 'single-module'].includes(layout)) throw new Error('invalid generated migration verification layout');
  if (!hasMigrationTool(lock)) throw new Error('generated application project excludes migration-tool (ADR-0062); run npm run migration:export in upstream repository');
  containedFile(root, 'scripts/reusable-layout-runtime.mjs');
  return ['scripts/reusable-layout-runtime.mjs', '--verify-migration'];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = { root: resolve(dirname(fileURLToPath(import.meta.url)), '..') };
    const names = { '--root': 'root', '--execution': 'path', '--environment': 'environmentId' };
    const seen = new Set();
    for (let index = 2; index < process.argv.length; index += 1) {
      const key = process.argv[index];
      if (seen.has(key)) throw new Error('duplicate argument');
      seen.add(key);
      if (key === '--execute') options.execute = true;
      else if (names[key] && process.argv[index + 1] && !process.argv[index + 1].startsWith('--')) options[names[key]] = process.argv[++index];
      else throw new Error('usage: --execution PATH --environment ID [--execute]');
    }
    process.stdout.write(`${JSON.stringify(executeAdoption(options), null, 2)}\n`);
  } catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
}
