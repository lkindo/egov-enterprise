#!/usr/bin/env node
/** Explicit local registration; never modifies the original lock, projection or approval records. */
import { createHash } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, readdirSync, openSync, readFileSync, renameSync, rmdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ADOPTION_REVIEW_PATH, UPSTREAM_INHERITED, adopterRegistrationSha256, assertRelinquishmentTarget, containedFile, generatedLockSha256,
  readVerifiedRelinquishment, upstreamInheritanceErrors, upstreamRelinquished } from './adoption-review.mjs';
import { createAdopterBaseline, deriveAdopterRevision, adopterHarnessProfile, readAdopterProject, independentJavaAdditions,
  ADOPTER_PROJECT_PATH, HARNESS_PROFILE_PATH, validateAdopterHarnessManifest, adopterContractChanged } from './reusable-adopter-project.mjs';
import { buildAdopterContractArtifacts, isAdopterContractArtifact } from './adopter-api-contract.mjs';
import { verifyReusableGovernance } from './verify-reusable-governance.mjs';
import { buildPermissionArtifacts } from './generate-permissions.mjs';
import { computeHarnessBaselineEntries, diffHarnessBaseline, MANIFEST_PATH, parseManifest, stripJavaComments,
  manifestHeader, renderHarnessBaselineManifest } from './harness-baseline-manifest.mjs';
import { verifyReusableArtifact } from './verify-reusable-artifact.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const normalized = value => value.replace(/\r\n?/gu, '\n');
const text = (root, path) => normalized(readFileSync(containedFile(root, path), 'utf8'));
const read = (root, path) => JSON.parse(text(root, path));
const sha256 = value => createHash('sha256').update(value).digest('hex');
const render = value => `${JSON.stringify(value, null, 2)}\n`;
const check = (condition, message) => { if (!condition) throw new Error(message); };

// 승계를 포기한 프로젝트는 원본 결속 위의 추가분 등록을 쓰지 않는다 — 검증은 등록과 무관하게 일반 검증이다.
const assertStillInherited = root => check(!upstreamRelinquished(root), 'Upstream inheritance is relinquished; additive registration no longer applies');

export function initializeAdopterProject(root) {
  assertStillInherited(root);
  check(!existsSync(resolve(root, ADOPTER_PROJECT_PATH)), 'Adopter registration already exists; the original baseline cannot be replaced');
  const report = verifyReusableGovernance(root);
  check(report.errors.length === 0, `Initialize an unchanged generated project first: ${report.errors.join('; ')}`);
  const currentManifest = text(root, MANIFEST_PATH);
  check(Object.values(diffHarnessBaseline(parseManifest(currentManifest), computeHarnessBaselineEntries(root))).every(rows => rows.length === 0),
    'Original harness baseline must pass before initialization');
  const project = { schemaVersion: 1, authority: 'adopter-project-registration', baseline: createAdopterBaseline(root), revision: null };
  writeFileSync(resolve(root, ADOPTER_PROJECT_PATH), render(project), { flag: 'wx' });
  return project;
}

export function registerAdopterProject(root, reason, source, moduleSources, trees) {
  assertStillInherited(root);
  const project = read(root, ADOPTER_PROJECT_PATH);
  check(project.schemaVersion === 1 && project.authority === 'adopter-project-registration', 'Initialize the adopter project first');
  const register = () => registerAdditions(root, reason, project);
  return source || moduleSources || trees ? importDomain(root, register, source, moduleSources, trees) : register();
}

function registerAdditions(root, reason, project) {
  const revision = deriveAdopterRevision(root, project.baseline, { reason });
  // Census is derived from the current Java tree below, never accepted from a hand-edited profile.
  // Previously registered Java may change, so compare the stored profile hash, not a recomputation over new inputs.
  const expectedProfileHash = project.harnessProfileSha256 ?? sha256(project.baseline.profileText);
  check(sha256(text(root, HARNESS_PROFILE_PATH)) === expectedProfileHash, 'Existing harness profile changed outside registration');
  const oldManifest = text(root, MANIFEST_PATH);
  check(sha256(oldManifest) === (project.harnessManifestSha256 ?? sha256(project.baseline.harnessManifestText)), 'Existing harness baseline changed outside registration');
  const priorCodes = JSON.parse(project.baseline.catalogText).permissions.map(row => row.code);
  check(revision.addedSources.length > 0 || revision.permissionCodes.length > priorCodes.length, 'Registration requires an additive Java source or permission');
  const harnessProfile = adopterHarnessProfile(root, project.baseline, revision);
  const artifacts = buildPermissionArtifacts(root, { adopterDraft: { revision, harnessProfile } });
  if (adopterContractChanged(project.baseline, revision)) {
    const generated = buildAdopterContractArtifacts(root);
    for (const [path] of revision.contract.artifacts) if (!generated.has(path)) artifacts[path] = null;
    for (const [path, content] of generated) {
      check(isAdopterContractArtifact(path), 'Unexpected API contract generator output');
      artifacts[path] = content;
    }
  }
  const outputs = [...Object.keys(artifacts), HARNESS_PROFILE_PATH, MANIFEST_PATH, ADOPTER_PROJECT_PATH];
  const before = new Map(outputs.map(path => [path, existsSync(resolve(root, path)) ? readFileSync(containedFile(root, path)) : null]));
  try {
    for (const [path, content] of Object.entries(artifacts)) {
      if (content === null) unlinkSync(containedFile(root, path));
      else { const target = resolve(root, path); mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, content); }
    }
    writeFileSync(resolve(root, HARNESS_PROFILE_PATH), render(harnessProfile));
    const actual = computeHarnessBaselineEntries(root);
    const harnessManifest = renderHarnessBaselineManifest(actual, manifestHeader(project.baseline.harnessManifestText));
    validateAdopterHarnessManifest(project.baseline, harnessManifest);
    writeFileSync(resolve(root, MANIFEST_PATH), harnessManifest);
    const sealed = { ...project, revision: deriveAdopterRevision(root, project.baseline, { reason }),
      harnessProfileSha256: sha256(render(harnessProfile)), harnessManifestSha256: sha256(harnessManifest) };
    writeFileSync(resolve(root, ADOPTER_PROJECT_PATH), render(sealed));
    readAdopterProject(root);
    const report = verifyReusableGovernance(root, { adopter: true });
    check(report.errors.length === 0, `Adopter governance failed: ${report.errors.join('; ')}`);
    return sealed;
  } catch (error) {
    // Restore only the exact generated files owned by this invocation; leave the user's input edits intact.
    for (const [path, bytes] of before) {
      if (bytes === null) { if (existsSync(resolve(root, path))) unlinkSync(containedFile(root, path)); }
      else writeFileSync(resolve(root, path), bytes);
    }
    throw error;
  }
}

/**
 * 원본 승계 주장을 포기한다(ADR-0066). 기관 승인 원장에 기록 시각·책임자·사유·잠금 digest 만 남기고 잠금·투영·하네스 기준선·
 * 등록 파일은 고치지 않는다. 해제를 되돌리는 명령은 없다 — 기록을 지우면 원본 결속 검사가 다시 돌아, 생성 당시 기준선(유효한
 * 등록이 있으면 그 등록 기준선)과 같을 때만 통과한다.
 */
export function detachFromUpstream(root, { owner, reason, now = new Date() } = {}) {
  check(existsSync(resolve(root, 'reusable-base-lock.json')), 'Detach runs only inside a generated project');
  check(typeof owner === 'string' && owner.trim(), 'Detach requires --owner (the person accountable for this project)');
  check(typeof reason === 'string' && reason.trim(), 'Detach requires --reason');
  const target = resolve(root, ADOPTION_REVIEW_PATH);
  // 두 해제가 겹치면 나중 것이 앞 기록을 덮지 않게 잠그고, 잠금 안에서 상태를 다시 읽은 뒤 임시 파일을 바꿔 끼운다.
  const lockPath = `${target}.detach-lock`;
  let fd;
  try { fd = openSync(lockPath, 'wx'); } catch (error) {
    if (error.code === 'EEXIST') {
      throw new Error(`Another detach is in progress, or an interrupted one left ${ADOPTION_REVIEW_PATH}.detach-lock — remove it after checking no detach is running`);
    }
    throw error;
  }
  let temporary;
  try {
    const review = read(root, ADOPTION_REVIEW_PATH);
    assertRelinquishmentTarget(root, review);
    // 승계 칸이 생기기 전의 원장은 승계 상태로 읽고, 해제할 때 온전한 기록을 쓴다.
    const inheritance = Object.hasOwn(review, 'upstreamInheritance') ? review.upstreamInheritance : { ...UPSTREAM_INHERITED };
    const current = upstreamInheritanceErrors(inheritance);
    check(current.length === 0, `Invalid upstream inheritance record: ${current.join('; ')}`);
    check(inheritance.status === 'inherited', 'Upstream inheritance is already relinquished');
    const relinquished = { status: 'relinquished', relinquishedAt: now.toISOString().replace(/\.\d{3}Z$/u, 'Z'),
      owner: owner.trim(), reason: reason.trim(), lockSha256: generatedLockSha256(root),
      registrationSha256: adopterRegistrationSha256(root) };
    const errors = upstreamInheritanceErrors(relinquished, { nowMs: now.getTime() });
    check(errors.length === 0, errors.join('; '));
    const updated = { ...review, upstreamInheritance: relinquished };
    const candidate = `${target}.detach-${process.pid}`;
    // 이 호출이 배타적으로 만든 임시 파일만 정리 대상으로 삼는다 — 같은 이름의 남은 파일이 있으면 여기서 실패하고 지우지 않는다.
    writeFileSync(candidate, render(updated), { flag: 'wx' });
    temporary = candidate;
    renameSync(temporary, target);
    temporary = undefined;
    return updated;
  } finally {
    // 임시 파일 정리가 실패해도 잠금은 푼다 — 잠금이 남으면 다음 해제가 영영 막힌다.
    try { if (temporary && existsSync(temporary)) unlinkSync(temporary); } finally {
      closeSync(fd);
      unlinkSync(lockPath);
    }
  }
}

/** 리브랜딩·스캐폴드 도구가 쓰는 상태 조회. 판정은 CI 와 같은 upstreamRelinquished 하나다. */
export function adopterStatus(root) {
  const generated = existsSync(resolve(root, 'reusable-base-lock.json'));
  return { generated, upstreamInheritance: generated && upstreamRelinquished(root) ? 'relinquished' : 'inherited' };
}

function readDomainPackage(source) {
  check(source && lstatSync(source).isDirectory(), 'Specify --from with a Java package directory');
  return parseDomainPackage(source, readdirSync(source, { withFileTypes: true }));
}

function parseDomainPackage(source, inputs) {
  check(inputs.length && inputs.every(file => file.isFile() && /^[A-Za-z_]\w*\.java$/u.test(file.name)),
    'Expected a single package of Java source files');
  const sources = inputs.map(({ name }) => {
    const content = readFileSync(containedFile(source, name), 'utf8');
    const pkg = stripJavaComments(content).match(/^\s*package\s+([a-z]\w*(?:\.[a-z]\w*)*)\s*;/mu)?.[1];
    check(pkg, 'Each domain source must declare its package');
    return { name, content, pkg };
  });
  const pkg = sources[0].pkg;
  check(sources.every(file => file.pkg === pkg), 'Domain sources must share one package');
  return { pkg, sources };
}

// 명시한 소스 루트 아래의 디렉터리만 내려간다. 복사 전에 하위 패키지까지 선언과 경로가 일치해야 한다.
function readDomainTree(directory, module, parts = []) {
  check(lstatSync(directory).isDirectory(), 'Expected a Java source directory without links');
  const entries = readdirSync(directory, { withFileTypes: true });
  const files = entries.filter(entry => !entry.isDirectory());
  const packages = [];
  if (files.length) {
    const parsed = parseDomainPackage(directory, files);
    check(parsed.pkg === parts.join('.'), 'Java package must match its path under --from-tree');
    packages.push({ module, ...parsed });
  }
  for (const entry of entries.filter(entry => entry.isDirectory())) {
    check(/^[a-z]\w*$/u.test(entry.name), 'Invalid Java package directory');
    packages.push(...readDomainTree(resolve(directory, entry.name), module, [...parts, entry.name]));
  }
  check(packages.length, 'Empty Java package directory');
  return packages;
}

// 사전 확인과 복사 직전에 같은 경로 검사를 한다. created를 넘긴 복사 단계에서만 폴더를 만든다.
function domainDestination(root, { module, pkg, sourceSet = 'main' }, created) {
  const base = `${module}/src/${sourceSet}/java`;
  let directory = root;
  for (const segment of [...base.split('/'), ...pkg.split('.')]) {
    directory = resolve(directory, segment);
    if (!existsSync(directory)) {
      check(directory.startsWith(resolve(root, base) + sep), `Missing ${module} Java source directory`);
      if (!created) return;
      mkdirSync(directory);
      created.push(directory);
    }
    check(lstatSync(directory).isDirectory(), `Domain destination must not traverse symbolic links (${module}: ${pkg})`);
  }
  check(!readdirSync(directory).length, `Domain package already exists (${module}: ${pkg})`);
  return directory;
}

function scaffoldDomain(name) {
  check(typeof name === 'string' && /^[A-Z][A-Za-z0-9]{0,49}$/u.test(name), 'Expected a PascalCase domain name (1–50 ASCII letters or digits)');
  // 접미사를 붙여 Java 예약어와 Windows 장치명이 패키지 경로가 되지 않게 한다.
  const pkg = `local.${name.toLowerCase()}domain`;
  const java = (suffix, body) => ({ name: `${name}${suffix}.java`, content: `package ${pkg};\n\n${body}\n` });
  const main = { module: 'business-app', pkg, sources: [
    java('Draft', `public record ${name}Draft(String title) {
    public ${name}Draft {
        if (title == null || title.isBlank()) {
            throw new IllegalArgumentException("Title is required");
        }
        title = title.strip();
    }
}`),
    java('Repository', `public interface ${name}Repository {
    ${name}Draft save(${name}Draft draft);
}`),
    java('Service', `import java.util.Objects;

public final class ${name}Service {
    private final ${name}Repository repository;

    public ${name}Service(${name}Repository repository) {
        this.repository = Objects.requireNonNull(repository);
    }

    public ${name}Draft create(String title) {
        return repository.save(new ${name}Draft(title));
    }
}`),
  ] };
  const tests = { module: main.module, pkg, sourceSet: 'test', sources: [
    java('ServiceTest', `import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class ${name}ServiceTest {
    private final List<${name}Draft> saved = new ArrayList<>();
    private final ${name}Service service = new ${name}Service(draft -> {
        saved.add(draft);
        return draft;
    });

    @Test
    void savesOneDraftWithTrimmedTitle() {
        var result = service.create("  Example  ");
        assertEquals("Example", result.title());
        assertEquals(List.of(result), saved);
    }

    @Test
    void rejectsMissingTitleBeforeSaving() {
        assertThrows(IllegalArgumentException.class, () -> service.create(null));
        assertThrows(IllegalArgumentException.class, () -> service.create("  "));
        assertTrue(saved.isEmpty());
    }
}`),
  ] };
  return [main, tests];
}

/** 여러 패키지를 한 번에 등록한다. 일부만 남으면 패키지 사이 참조가 끊어진다. */
export function addIndependentDomain(root, source, reason, moduleSources = [], trees = [], scaffold) {
  check(upstreamRelinquished(root), 'Independent domains require upstream relinquishment');
  const register = copied => extendIndependentJava(root, reason, undefined, undefined, new Set(copied));
  if (scaffold !== undefined) {
    check(!source && !moduleSources.length && !trees.length, 'Cannot combine --scaffold with imports');
    return installDomain(root, register, scaffoldDomain(scaffold));
  }
  return importDomain(root, register, source, moduleSources, trees);
}

function importDomain(root, register, source, moduleSources = [], trees = []) {
  const packages = [source ?? []].flat().map(dir => ({ module: 'business-app', ...readDomainPackage(dir) }));
  for (const spec of moduleSources) {
    const match = /^(business-app|business-core|api-server)=(.+)$/u.exec(spec);
    check(match, 'Expected --from-module business-app|business-core|api-server=DIR');
    packages.push({ module: match[1], ...readDomainPackage(match[2]) });
  }
  for (const spec of trees) {
    const match = /^(business-app|business-core|api-server)(?::([a-z]\w*(?:\.[a-z]\w*)*))?=(.+)$/u.exec(spec);
    check(match, 'Expected --from-tree MODULE[:PACKAGE]=DIR');
    const [, module, scope, rootDir] = match;
    const parts = scope?.split('.') ?? [];
    let directory = rootDir;
    for (const part of parts) {
      check(lstatSync(directory).isDirectory(), 'Expected a Java source directory without links');
      directory = resolve(directory, part);
    }
    packages.push(...readDomainTree(directory, module, parts));
  }
  check(packages.length, 'Specify --from, --from-module or --from-tree with Java sources');
  return installDomain(root, register, packages);
}

function installDomain(root, register, packages) {
  check(new Set(packages.map(entry => `${entry.sourceSet ?? 'main'}:${entry.pkg}`)).size === packages.length,
    'Specify distinct Java packages');
  for (const entry of packages) domainDestination(root, entry);
  const created = [];
  const copied = [];
  const addedTests = [];
  try {
    // 부모를 먼저 복사해야 새 하위 패키지를 기존 파일로 오인하지 않는다.
    for (const entry of packages.sort((a, b) => a.pkg.length - b.pkg.length)) {
      const directory = domainDestination(root, entry, created);
      for (const { name, content } of entry.sources) {
        const target = resolve(directory, name);
        writeFileSync(target, content, { flag: 'wx' });
        copied.push(target);
        if (entry.sourceSet === 'test') addedTests.push(target);
      }
    }
    // 시험도 실패 시 함께 철회한다. 운영 소스 등록에는 넣지 않는다.
    if (!addedTests.length) return register(copied);
    const paths = addedTests.map(file => relative(root, file).split(sep).join('/'));
    return { ...register(copied.filter(file => !addedTests.includes(file))), addedTests: paths };
  } catch (error) {
    for (const file of copied) unlinkSync(file);
    for (const dir of created.reverse()) {
      if (!readdirSync(dir).length) rmdirSync(dir);
    }
    throw error;
  }
}

/** 해제 뒤 기관이 추가한 Java의 등록·이동·삭제를 반영한다. 재동결된 다른 매니페스트 항목은 유지하고, 미동결 drift·원본 프로필 변조는 거부한다. */
export function extendIndependentJava(root, reason, moveFrom, remove, imported) {
  const verified = readVerifiedRelinquishment(root);
  check(verified.relinquished, 'Independent Java additions require upstream relinquishment');
  check(reason?.trim().length >= 10 && reason.length <= 1000, 'Specify --reason (10–1000 characters)');
  const lock = JSON.parse(verified.lockText);
  const lockBaseline = lock.adopterBaseline;
  check(lockBaseline?.harnessProfileSha256, 'Missing original harness profile baseline');
  const registration = verified.registrationText !== null ? JSON.parse(verified.registrationText) : null;
  const profile = read(root, HARNESS_PROFILE_PATH);
  const retained = profile.retained.filter(row => !Object.hasOwn(row, 'independentReason'));
  const original = { ...profile, retained, census: { ...profile.census, productionSources: retained.length } };
  if (registration?.revision) {
    // 등록 이력이 있어도 등록 파일의 해시만 신뢰하지 않고, 불변 생성 잠금에 묶인 원본 baseline 에서 보호 대상을 재구성한다.
    check(registration.schemaVersion === 1 && registration.authority === 'adopter-project-registration',
      'Invalid adopter project registration');
    check(typeof registration.baseline?.profileText === 'string'
      && sha256(normalized(registration.baseline.profileText)) === lockBaseline.harnessProfileSha256
      && verified.lockSha256 === registration.baseline.lockSha256,
    'Existing harness profile differs from its baseline');
    const baseProfile = JSON.parse(normalized(registration.baseline.profileText));
    const added = registration.revision.addedSources;
    const basePaths = new Set(baseProfile.retained.map(row => row.path));
    check(Array.isArray(added) && added.every(row => row && typeof row.path === 'string'
      && typeof row.type === 'string' && !basePaths.has(row.path)),
    'Existing harness profile differs from its baseline');
    const expectedRetained = [...baseProfile.retained, ...added.map(({ path, type }) => ({ path, type }))]
      .sort((a, b) => a.path.localeCompare(b.path));
    const sortedOriginalRetained = [...original.retained].sort((a, b) => a.path.localeCompare(b.path));
    check(profile.census.productionSources === profile.retained.length
      && JSON.stringify(sortedOriginalRetained) === JSON.stringify(expectedRetained)
      && JSON.stringify(original.removed) === JSON.stringify(baseProfile.removed)
      && sha256(render(original)) === registration.harnessProfileSha256,
    'Existing harness profile differs from its baseline');
  } else {
    check(profile.census.productionSources === profile.retained.length
      && sha256(render(original)) === lockBaseline.harnessProfileSha256,
    'Existing harness profile differs from its baseline');
  }
  const before = text(root, MANIFEST_PATH);
  const header = manifestHeader(before);
  const entries = computeHarnessBaselineEntries(root);
  check(renderHarnessBaselineManifest(entries, header) === before, 'Existing harness baseline drift');
  const key = `__registry.${HARNESS_PROFILE_PATH}`;
  check(entries.has(key), 'Existing harness baseline missing profile entry');
  const addedSources = independentJavaAdditions(root, original, profile.retained, moveFrom, remove);
  if (imported) check(addedSources.length === imported.size && addedSources.every(row => imported.has(resolve(root, row.path))),
    'Cannot import a domain with unrelated or missing Java additions');
  check(remove || addedSources.length, 'No new Java sources');
  if (moveFrom || remove) {
    const missing = new Set([moveFrom || remove].flat());
    profile.retained = profile.retained.filter(row => !missing.has(row.path));
  }
  profile.retained.push(...addedSources.map(({ path, type }) => ({ path, type, independentReason: reason.trim() })));
  profile.census.productionSources = profile.retained.length;
  const next = render(profile);
  entries.set(key, sha256(next).slice(0, 12));
  const files = [HARNESS_PROFILE_PATH, MANIFEST_PATH].map(path => containedFile(root, path));
  const saved = files.map(path => readFileSync(path));
  try {
    writeFileSync(files[0], next);
    writeFileSync(files[1], renderHarnessBaselineManifest(entries, header));
  } catch (error) {
    files.forEach((path, i) => writeFileSync(path, saved[i]));
    throw error;
  }
  const removed = [remove || []].flat();
  return { addedSources, ...(removed.length === 1 && { removedSource: removed[0] }),
    ...(removed.length > 1 && { removedSources: removed }), certificationEligible: false, environmentApproved: false };
}

/**
 * CI/pre-push 가 현재 프로젝트를 검사한다. 승계를 포기했으면 일반 검증(independent), 등록이 있으면 도입자 범위(adopter),
 * 아니면 생성 당시 결속 그대로(full)다. 명시적 `npm run verify`·`verify:full` 은 계속 생성 당시 결속을 검사한다.
 */
export function verifyCurrentProject(root, options = {}) {
  if (upstreamRelinquished(root)) return verifyReusableArtifact({ root, ...options, scope: 'independent' });
  const adopter = readAdopterProject(root);
  return verifyReusableArtifact({ root, ...options, scope: adopter ? 'adopter' : 'full' });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [command, ...args] = process.argv.slice(2);
    const options = { root: ROOT };
    const usage = 'Usage: init|register|verify|detach|extend-java|add-domain|status [add-domain: --scaffold NAME] [register or add-domain: (--from DIR | --from-module MODULE=DIR | --from-tree MODULE[:PACKAGE]=DIR)...] [--root PATH] [--reason TEXT] [--owner NAME] [extend-java: (--move-from OLD_PATH)... | (--remove OLD_PATH)...]';
    for (let i = 0; i < args.length; i += 2) {
      const change = command === 'extend-java' && ['--move-from', '--remove'].includes(args[i]);
      const source = ['register', 'add-domain'].includes(command) && ['--from', '--from-module', '--from-tree'].includes(args[i]);
      const scaffold = command === 'add-domain' && args[i] === '--scaffold' && options.scaffold === undefined;
      check((change || source || scaffold || ['--root', '--reason', '--owner'].includes(args[i])) && args[i + 1], usage);
      if (source || change) (options[args[i].slice(2)] ??= []).push(args[i + 1]);
      else options[args[i].slice(2)] = args[i + 1];
    }
    check(['init', 'register', 'verify', 'detach', 'extend-java', 'add-domain', 'status'].includes(command), usage);
    if (command === 'status') {
      console.log(JSON.stringify(adopterStatus(resolve(options.root))));
    } else if (command === 'add-domain') {
      console.log(JSON.stringify(addIndependentDomain(resolve(options.root), options.from, options.reason, options['from-module'], options['from-tree'], options.scaffold)));
    } else if (command === 'extend-java') {
      console.log(JSON.stringify(extendIndependentJava(resolve(options.root), options.reason, options['move-from'], options.remove)));
    } else if (command === 'verify') {
      const report = verifyCurrentProject(resolve(options.root));
      console.log(JSON.stringify(report));
      process.exitCode = report.result === 'passed' ? 0 : 1;
    } else if (command === 'detach') {
      const review = detachFromUpstream(resolve(options.root), { owner: options.owner, reason: options.reason });
      console.log(JSON.stringify({ upstreamInheritance: review.upstreamInheritance, certificationEligible: false,
        next: 'CI and pre-push now run `node scripts/adopter-project.mjs verify` as independent verification' }));
    } else {
      const root = resolve(options.root);
      const result = command === 'init' ? initializeAdopterProject(root)
        : registerAdopterProject(root, options.reason, options.from, options['from-module'], options['from-tree']);
      console.log(JSON.stringify({ initialized: true, registered: Boolean(result.revision),
        addedSources: result.revision?.addedSources.length ?? 0, certificationEligible: false, environmentApproved: false }));
    }
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
