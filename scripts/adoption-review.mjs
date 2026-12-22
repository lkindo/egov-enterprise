/** Institution-specific evidence is never inherited from a reusable source bundle (ADR-0018). */
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { basename, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { compositionProfiles } from './composition-profiles.mjs';

/*
  온라인 통제 두 가지(`backup-recovery`·`crypto-lifecycle`)는 2026-09-21 에 공용 gap 인덱스에서
  이전한 것이다. 원본 저장소에는 운영 환경이 없어 백업 세트·자격 회전·레거시 암호문
  census 를 증명할 대상 자체가 없다 — 그 의무의 수신자는 원본이 아니라 **채택 기관**이다.
  활성 gap 으로 두면 영원히 닫히지 않고, 지우면 채택자가 확인된 것으로 오인한다. 그래서 여기로 옮겨
  기관 승인이 근거를 요구하게 한다(ADR-0007 이 연구·live census 4축을 기관 채택 시점 재검증 의무로 옮긴 것과 같은 패턴).

  2026-09-23 에 같은 이유로 두 통제를 더 옮겼다: `attachment-operations`(GAP-SEC-003 의 운영 환경
  첨부 provenance census 와 GAP-STORAGE-001 의 정기 첨부 점검 운영 실행·영속 볼륨·경보·파기 전후 결속),
  `operational-assurance`(GAP-OPS-001 의 운영 규모 부하, NVD 전량 의존성 검사의 triage·SLA, 인증된 admin ZAP).
  직접 DB 쓰기·import 경로에 첨부 provenance 강제를 둘지는 여전히 원본의 설계 결정이며 이 통제가 대신하지 않는다.
*/
export const ADOPTION_CONTROLS = Object.freeze({
  online: ['data-classification', 'authorization', 'request-logging', 'accessibility',
    'backup-recovery', 'crypto-lifecycle', 'attachment-operations', 'operational-assurance', 'execution-artifacts'],
  'migration-tool': ['source-target-identity', 'mapping-schema-driver', 'recovery-cutover', 'execution-artifacts'],
});
const SHA256 = /^[a-f0-9]{64}$/;
const nonempty = (value) => typeof value === 'string' && value.trim().length > 0;
export const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const TEXT_EXTENSIONS = new Set(['.java', '.kt', '.kts', '.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.json',
  '.yaml', '.yml', '.xml', '.properties', '.gradle', '.toml', '.sql', '.css', '.scss', '.html', '.md', '.txt',
  '.sh', '.bat', '.ps1', '.conf', '.lock']);

function sourceHash(file, bytes) {
  const text = TEXT_EXTENSIONS.has(extname(file)) || ['Dockerfile', 'gradlew', '.dockerignore', '.gitattributes'].includes(basename(file));
  return sha256(text ? bytes.toString('utf8').replace(/\r\n/g, '\n') : bytes);
}

export function validateProductProfile(product, profile) {
  if (!Object.hasOwn(ADOPTION_CONTROLS, product)) throw new Error(`unsupported product: ${product}`);
  // 온라인 제품의 프로필은 시작 구성 id 와 직접 선택(custom)이다(presets.json, 11단계 C8). 이관 제품에는 시작 구성 선언이 없으므로
  // 온라인일 때만 읽는다.
  if (product === 'online' ? !compositionProfiles().includes(profile) : profile !== null) {
    throw new Error(`invalid profile for ${product}: ${profile}`);
  }
}

/*
  원본 승계 주장(ADR-0066). 생성 프로젝트는 생성 때의 소스 결속으로 원본의 검증을 승계한다고 주장한 채(inherited) 시작한다.
  도입처가 그 주장을 포기하면(relinquished) 기록 시각·책임자·사유와 그 생성물 잠금의 digest 를 남기고, 생성 CI 는 원본 결속
  검사 대신 일반 검증을 돈다. 잠금·투영 해시는 고치지 않는다. 잠금 digest 는 같은 구성 이름(예: custom)의 다른 생성물에서 원장을
  옮겨 와도 해제로 읽히지 않게 한다. 온라인 제품만 둔다 — 이관 제품에는 결속 해제 경로가 없다.
*/
export const UPSTREAM_INHERITED = Object.freeze({ status: 'inherited', relinquishedAt: null, owner: null, reason: null, lockSha256: null, registrationSha256: null });
const SHA256_HEX = /^[a-f0-9]{64}$/u;

function readOptionalLf(repoRoot, file) {
  try {
    return readFileSync(containedFile(repoRoot, file), 'utf8').replace(/\r\n/g, '\n');
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

/** 생성 잠금의 digest(줄 끝을 LF 로 맞춘 원문). 잠금이 없으면 null 이다. */
export function generatedLockSha256(repoRoot) {
  const content = readOptionalLf(repoRoot, 'reusable-base-lock.json');
  return content === null ? null : sha256(content);
}

/** 등록 파일(adopter-project.json)의 digest(줄 끝을 LF 로 맞춘 원문). 등록 파일이 없으면 null 이다. */
export function adopterRegistrationSha256(repoRoot) {
  const content = readOptionalLf(repoRoot, 'adopter-project.json');
  return content === null ? null : sha256(content);
}

export function createPendingAdoptionReview({ product = 'online', profile = 'demo' } = {}) {
  validateProductProfile(product, profile);
  return {
    schemaVersion: 1, authority: 'adopter-environment-review', product, profile,
    status: 'pending', environmentId: null, owner: null, reviewedAt: null,
    validUntil: null, scopeDigest: null, evidence: [],
    ...(product === 'online' ? { upstreamInheritance: { ...UPSTREAM_INHERITED } } : {}),
  };
}

/** 원본 승계 기록의 모양. 해제 기록은 지난 UTC 시각·책임자·사유·잠금 digest 를 모두 가지며, 현재 형식은 해제 시점 등록 digest(registrationSha256, 없으면 null)도 함께 묶는다. */
export function upstreamInheritanceErrors(value, { nowMs = Date.now() } = {}) {
  const keys = value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value).sort().join(',') : '';
  const hasReg = keys === 'lockSha256,owner,reason,registrationSha256,relinquishedAt,status';
  if (!hasReg && keys !== 'lockSha256,owner,reason,relinquishedAt,status') {
    return ['upstreamInheritance requires only status, relinquishedAt, owner, reason, lockSha256 and optional registrationSha256'];
  }
  if (value.status === 'inherited') {
    return value.relinquishedAt === null && value.owner === null && value.reason === null && value.lockSha256 === null
      && (!hasReg || value.registrationSha256 === null)
      ? [] : ['inherited upstreamInheritance cannot carry a relinquishment'];
  }
  if (value.status !== 'relinquished') return ['upstreamInheritance status must be inherited or relinquished'];
  const errors = [];
  const at = instant(value.relinquishedAt);
  if (!Number.isFinite(at) || at > nowMs) errors.push('relinquishedAt must be an actual past UTC instant');
  if (!nonempty(value.owner)) errors.push('relinquishment owner is required');
  if (!nonempty(value.reason)) errors.push('relinquishment reason is required');
  if (!SHA256_HEX.test(value.lockSha256 ?? '')) errors.push('relinquishment must record the generated lock digest');
  if (hasReg && value.registrationSha256 !== null && !SHA256_HEX.test(value.registrationSha256 ?? '')) {
    errors.push('relinquishment registrationSha256 must be null or a SHA-256 hex digest');
  }
  return errors;
}

export const ADOPTION_REVIEW_PATH = 'config/governance/adoption-review.json';

/** 해제 기록이 이 생성물의 온라인 원장인지 — 다른 제품·구성의 원장을 옮겨 와 해제로 읽히지 않게 한다. */
function relinquishmentTargetErrors(repoRoot, review, lock = undefined) {
  const errors = [];
  if (review.schemaVersion !== 1 || review.authority !== 'adopter-environment-review' || review.product !== 'online') {
    errors.push('relinquishment must be recorded in this project\'s online adoption review');
  }
  const resolvedLock = lock !== undefined ? lock
    : (() => {
      const content = readOptionalLf(repoRoot, 'reusable-base-lock.json');
      return content === null ? null : JSON.parse(content);
    })();
  if (!resolvedLock || review.profile !== resolvedLock.profile) errors.push('relinquishment profile differs from the generated project lock');
  return errors;
}

const NOT_RELINQUISHED = Object.freeze({
  relinquished: false, lockText: null, lockSha256: null, registrationText: null, registrationSha256: null,
});

/**
 * 해제 기록과 결속 파일(reusable-base-lock.json·adopter-project.json)을 각각 1회만 읽어 검증한 스냅샷을 돌려준다.
 * 호출자가 검증 뒤 디스크를 다시 읽는 TOCTOU 틈새를 막기 위해 검증에 쓴 동일 문자열을 반환한다.
 */
export function readVerifiedRelinquishment(repoRoot) {
  const reviewText = readOptionalLf(repoRoot, ADOPTION_REVIEW_PATH);
  if (reviewText === null) return NOT_RELINQUISHED;
  const review = JSON.parse(reviewText);
  if (!Object.hasOwn(review, 'upstreamInheritance')) return NOT_RELINQUISHED;
  const errors = upstreamInheritanceErrors(review.upstreamInheritance);
  if (errors.length) throw new Error(`invalid upstream inheritance record: ${errors.join('; ')}`);
  if (review.upstreamInheritance.status !== 'relinquished') return NOT_RELINQUISHED;
  const lockText = readOptionalLf(repoRoot, 'reusable-base-lock.json');
  const lock = lockText === null ? null : JSON.parse(lockText);
  const lockSha256 = lockText === null ? null : sha256(lockText);
  const target = relinquishmentTargetErrors(repoRoot, review, lock);
  if (review.upstreamInheritance.lockSha256 !== lockSha256) {
    target.push('relinquishment was recorded for a different generated project (lock digest differs)');
  }
  const registrationText = readOptionalLf(repoRoot, 'adopter-project.json');
  const registrationSha256 = registrationText === null ? null : sha256(registrationText);
  if (Object.hasOwn(review.upstreamInheritance, 'registrationSha256')) {
    if (review.upstreamInheritance.registrationSha256 !== registrationSha256) {
      target.push('relinquishment registration digest differs from adopter-project.json');
    }
  } else if (registrationSha256 !== null) {
    target.push('relinquishment with adopter-project.json must record registrationSha256');
  }
  if (target.length) throw new Error(`invalid upstream inheritance record: ${target.join('; ')}`);
  return { relinquished: true, lockText, lockSha256, registrationText, registrationSha256 };
}

/**
 * 이 생성 프로젝트가 원본 승계 주장을 포기했는가. 승인 원장이 없거나(원본 저장소·이관 제품) 승계 칸이 없는 구형 원장은 승계 그대로다.
 * 해제 기록은 모양·대상(이 생성물의 온라인 원장)이 모두 맞아야 한다 — 틀린 기록으로 검증 범위를 조용히 고르지 않고 실패한다.
 */
export function upstreamRelinquished(repoRoot) {
  return readVerifiedRelinquishment(repoRoot).relinquished;
}

/** 해제 명령이 쓸 원장의 대상 검사(생성물·온라인·구성 일치). 구형 원장도 여기서 받는다. */
export const assertRelinquishmentTarget = (repoRoot, review) => {
  const errors = relinquishmentTargetErrors(repoRoot, review);
  if (errors.length) throw new Error(errors.join('; '));
};

function assertRepositoryRelative(file) {
  if (!nonempty(file) || isAbsolute(file) || /^[A-Za-z]:/.test(file) || file.includes('\\')
    || file.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw new Error(`expected a repository-relative file: ${file}`);
  }
}

// 포함 판정 하나 — 루트와 파일을 같은 realpath 구현으로 풀고, 파일의 실경로가 루트 안의 일반 파일이어야 한다.
function containedUnder(root, file, realpath) {
  const path = realpath(resolve(root, file));
  const back = relative(root, path);
  if (!back || back === '..' || back.startsWith(`..${sep}`) || isAbsolute(back) || !lstatSync(path).isFile()) {
    throw new Error(`file escapes repository or is not a file: ${file}`);
  }
  return path;
}

export function containedFile(repoRoot, file) {
  assertRepositoryRelative(file);
  return containedUnder(realpathSync(repoRoot), file, realpathSync);
}

/*
 * 한 저장소의 파일 여럿을 containedFile 과 같은 판정으로 가둔다(생성물 무결성 검사가 소스 범위 수천 파일을 해시하는 자리). 판정 함수는
 * containedUnder 하나다. 다른 점은 비용뿐이다: 루트 실경로는 resolver 를 만들 때 한 번 풀고, 실경로는 OS 구현(realpathSync.native)으로
 * 푼다 — JS 구현은 경로 조각마다 lstat 해서 Windows 에서 파일 하나에 수 ms 가 들었다(2026-10-19 실측: survey 투영 시험 단독 178초 중
 * 56초가 이 lstat). 루트와 파일을 같은 구현으로 풀므로 포함 판정은 같다. 돌려주는 경로는 읽기에만 쓴다 — 대소문자 표기는 디스크의 것이다.
 */
export function containedFileResolver(repoRoot) {
  const root = realpathSync.native(repoRoot);
  return (file) => {
    assertRepositoryRelative(file);
    return containedUnder(root, file, realpathSync.native);
  };
}

// Conservative content binding. Evidence documents and the approval itself are excluded
// to avoid circular hashes. UI files are deliberately absent from migration-tool scope.
export function adoptionScope(repoRoot, { product, profile }) {
  validateProductProfile(product, profile);
  const common = ['build.gradle', 'settings.gradle', 'gradle.properties', 'gradle', 'buildSrc', 'gradlew', 'gradlew.bat', '.gitattributes',
    'scripts/adoption-review.mjs', 'scripts/governance-review.mjs', 'scripts/adoption-execute.mjs', 'scripts/release-images.mjs',
    'scripts/verify.mjs', 'scripts/verify-reusable-artifact.mjs',
    'reusable-base-lock.json', 'scripts/reusable-layout.mjs',
    'scripts/reusable-layout-runtime.mjs', 'scripts/reusable-single-module.mjs',
    // 승인 실행 사슬(이 파일·adoption-execute·verify-reusable-artifact·reusable-layout-runtime)이 import 시점에 돌리는 구성 이름 판정이다
    // (11단계 C8). 이관 제품도 복사한다. 범위에 없으면 승인 뒤 바뀌어도 digest 가 그대로다.
    'scripts/composition-profiles.mjs'];
  const lockPath = resolve(repoRoot, 'reusable-base-lock.json');
  const generatedProduct = existsSync(lockPath);
  // The generated-product verifier reads these aliases before launching Gradle. Bind
  // its actual entrypoint and imports, not only the now-inactive upstream runner.
  if (generatedProduct) common.push('package.json');
  const roots = product === 'migration-tool'
    ? [...common, 'migration-tool/src', 'migration-tool/build.gradle', 'migration-tool/Dockerfile', 'migration-tool/.dockerignore',
      'tools/migration-workspace/engine.mjs', 'tools/migration-workspace/store.mjs', 'tools/migration-workspace/inputs.mjs']
    : [...common, ...['foundation', 'business-core', 'business-app', 'api-server'].flatMap((module) =>
      [`${module}/src/main`, `${module}/build.gradle`]),
    'frontend/src', 'frontend/next.config.ts', 'frontend/package.json', 'frontend/pnpm-lock.yaml', 'frontend/patches',
    'frontend/Dockerfile', 'frontend/.dockerignore', 'frontend/scripts/validate-api-build-urls.mjs',
    'api-server/Dockerfile', 'api-server/.dockerignore', '.dockerignore',
    'docker-compose.yml', 'docker-compose.prod.yml', 'docker-compose.managed-db.yml', 'scripts/deploy.sh', 'scripts/managed-db-env-check.mjs',
    '.github/workflows/release.yml', 'config/deployment',
    'config/ui-url-state-census.json', 'config/ui-url-state-approval.json', 'config/ui-url-state-approval.schema.json',
    'config/ui-route-capabilities.json', 'config/ui-quality-scenarios.json',
    'config/frontend-visible-terms.json', 'config/krds-profile-mapping.json',
    'config/governance/permission-catalog.json', 'config/modules',
    'config/governance/reusable-governance-projection.json',
    'scripts/ui-url-state-census.mjs', 'scripts/ui-route-capabilities-contract.mjs',
    'scripts/e2e-shard-plan.mjs'];
  const files = new Map();
  function walk(file) {
    const path = resolve(repoRoot, file);
    if (!existsSync(path)) return;
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) throw new Error(`source scope cannot contain a symlink: ${file}`);
    if (stat.isDirectory()) {
      for (const entry of readdirSync(path).sort()) walk(`${file}/${entry}`);
    } else if (stat.isFile()) {
      files.set(file, sourceHash(file, readFileSync(containedFile(repoRoot, file))));
    }
  }
  for (const file of roots) walk(file);
  // 온라인 제품의 기능 소유·활성 구성 선언(매니페스트 v2, 11단계 C5)은 승인 범위에 반드시 들어간다 — 없으면 건너뛰지 않고 실패한다.
  //   종전 v1 manifest 처럼 '없는 파일은 건너뛴다' 로 두면 기능 소유 선언이 승인 digest 에서 조용히 빠진다.
  const required = product === 'migration-tool'
    ? ['migration-tool/build.gradle', 'tools/migration-workspace/engine.mjs',
      'tools/migration-workspace/store.mjs', 'tools/migration-workspace/inputs.mjs']
    : ['frontend/package.json', 'config/ui-url-state-census.json', 'config/modules/presets.json'];
  if (generatedProduct) required.push('package.json', 'scripts/reusable-layout.mjs',
    'scripts/reusable-layout-runtime.mjs', 'scripts/reusable-single-module.mjs', 'scripts/composition-profiles.mjs');
  for (const file of required) if (!files.has(file)) throw new Error(`missing product scope input: ${file}`);
  const inputs = [...files].sort(([a], [b]) => a.localeCompare(b, 'en'));
  return { product, profile, fileCount: inputs.length,
    digest: sha256(JSON.stringify({ format: 'source-scope-v1-text-lf-binary-raw', product, profile, inputs })) };
}

function instant(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().replace('.000Z', 'Z') === value.replace('.000Z', 'Z') ? time : NaN;
}

export function validateAdoptionReview(review, { repoRoot, product, profile, environmentId, scopeDigest, nowMs = Date.now() }) {
  validateProductProfile(product, profile);
  const errors = [];
  if (!Number.isFinite(nowMs)) throw new Error('invalid review clock');
  if (!review || typeof review !== 'object' || Array.isArray(review)) return ['adoption review must be an object'];
  const template = createPendingAdoptionReview({ product, profile });
  for (const key of Object.keys(review)) if (!Object.hasOwn(template, key)) errors.push(`unknown adoption field: ${key}`);
  // 승계 칸이 생기기 전의 원장(schemaVersion 1 그대로)은 승계 상태로 읽는다 — CI 범위 판정·해제 명령과 같은 해석이다.
  for (const key of Object.keys(template)) {
    if (!Object.hasOwn(review, key) && key !== 'upstreamInheritance') errors.push(`missing adoption field: ${key}`);
  }
  for (const key of ['schemaVersion', 'authority', 'product', 'profile']) {
    if (review[key] !== template[key]) errors.push(`adoption ${key} does not match requested scope`);
  }
  // 승계를 포기한 프로젝트도 환경 승인을 받는다 — 승인은 그때의 소스 범위 digest 에 묶이므로 기록의 모양만 본다.
  if (Object.hasOwn(template, 'upstreamInheritance') && Object.hasOwn(review, 'upstreamInheritance')) {
    errors.push(...upstreamInheritanceErrors(review.upstreamInheritance, { nowMs }));
  }
  if (review.status !== 'approved') errors.push('adopter environment review is pending or not approved');
  if (!nonempty(environmentId) || review.environmentId !== environmentId) errors.push('explicit target environment does not match approval');
  if (!nonempty(review.owner)) errors.push('adoption owner is required');
  if (!SHA256.test(review.scopeDigest ?? '') || review.scopeDigest !== scopeDigest) errors.push('adoption source/policy scope digest mismatch');
  const reviewed = instant(review.reviewedAt);
  const expires = instant(review.validUntil);
  if (!Number.isFinite(reviewed) || reviewed > nowMs) errors.push('reviewedAt must be an actual past UTC instant');
  if (!Number.isFinite(expires) || expires <= reviewed) errors.push('validUntil must follow reviewedAt');
  if (Number.isFinite(expires) && nowMs >= expires) errors.push('adopter environment approval expired');
  const controls = new Set();
  if (!Array.isArray(review.evidence)) errors.push('evidence must be an array');
  for (const entry of Array.isArray(review.evidence) ? review.evidence : []) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)
      || Object.keys(entry).sort().join(',') !== 'control,path,sha256') {
      errors.push('evidence requires only control, path and sha256');
      continue;
    }
    if (!ADOPTION_CONTROLS[product].includes(entry.control) || controls.has(entry.control)) {
      errors.push(`unknown or duplicate evidence control: ${entry.control}`);
    }
    controls.add(entry.control);
    try {
      const content = readFileSync(containedFile(repoRoot, entry.path));
      if (content.toString('utf8').trim().length === 0) errors.push(`empty evidence: ${entry.control}`);
      if (!SHA256.test(entry.sha256 ?? '') || sha256(content) !== entry.sha256) errors.push(`evidence hash mismatch: ${entry.control}`);
    } catch (error) { errors.push(`invalid evidence ${entry.control}: ${error.message}`); }
  }
  for (const control of ADOPTION_CONTROLS[product]) if (!controls.has(control)) errors.push(`missing evidence control: ${control}`);
  return errors;
}
