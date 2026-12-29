import { readRegularFile } from './read-regular-file.mjs';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, test } from 'node:test';

import {
  BASELINE_BUILD_ARG_NAMES,
  BASELINE_BUILD_ATTESTATION_KIND,
  BASELINE_IMAGE_LABEL_NAMES,
  assertArchiveAttributeSafety,
  assertNoGitlinks,
  buildCleanBaselineImages,
  createBaselineBuildAttestation,
  createDockerBuildInvocations,
  createDockerImageInspectInvocation,
  dockerfileMetadataErrors,
  dockerIgnorePolicyErrors,
  prepareCleanBuildContexts,
  readDockerImageId,
  validateBaselineBuildAttestationBytes,
  validateBuildMetadata,
  validateBuiltImageInspection,
  writeBaselineBuildAttestation,
} from './ui-quality-baseline-build.mjs';
import {
  PRODUCTION_BUILD_INPUT_PATHS, REQUIRED_PRODUCTION_BUILD_INPUT_FILES, createProductionBuildInputTreeHash, selectProductionBuildInputPaths,
} from '../frontend/scripts/ui-quality-baseline-core.mjs';
import { captureReleaseSmokeSource, validateSmokeImages } from './run-isolated-release-smoke.mjs';

const BUILD_SHA = '0123456789abcdef0123456789abcdef01234567';
const TREE_HASH = 'a'.repeat(64);
const API_IMAGE_ID = `sha256:${'b'.repeat(64)}`;
const FRONTEND_IMAGE_ID = `sha256:${'c'.repeat(64)}`;
const temporaryDirectories = [];

const ROOT_DOCKERIGNORE = `
.git
.env*
**/.env*
**/application-local.yml
**/application-local.yaml
**/application-local.properties
**/application-dev.yml
**/application-dev.yaml
**/application-dev.properties
**/application-prod.yml
**/application-prod.yaml
**/application-prod.properties
!api-server/src/main/resources/application-dev.yml
!api-server/src/main/resources/application-prod.yml
**/generated-sources
**/apt-generated
**/src/main/generated
**/build/generated
**/target/generated-sources
frontend
`;

const FRONTEND_DOCKERIGNORE = `
.git
.env*
**/.env*
**/application-local.yml
**/application-local.yaml
**/application-local.properties
**/application-dev.yml
**/application-dev.yaml
**/application-dev.properties
**/application-prod.yml
**/application-prod.yaml
**/application-prod.properties
**/generated-sources
**/apt-generated
**/src/main/generated
**/build/generated
**/target/generated-sources
node_modules
.next
`;

function temporaryDirectory(prefix) {
  const directory = mkdtempSync(path.join(tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
}

function writeFixtureFile(root, relativePath, contents) {
  const absolutePath = path.join(root, ...relativePath.split('/'));
  mkdirSync(path.dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, contents, 'utf8');
}

function git(root, args, options = {}) {
  return execFileSync('git', ['-C', root, ...args], {
    encoding: options.encoding ?? 'utf8',
    input: options.input,
    stdio: options.stdio,
  });
}

function createGitFixture() {
  const root = temporaryDirectory('egov-r13-build-fixture-');
  git(root, ['init', '--quiet']);
  git(root, ['config', 'user.email', 'fixture@example.invalid']);
  git(root, ['config', 'user.name', 'Fixture']);
  git(root, ['config', 'core.autocrlf', 'false']);

  writeFixtureFile(root, '.gitignore', `
**/application-local.yml
**/application-local.yaml
**/application-local.properties
**/application-dev.yml
**/application-dev.yaml
**/application-dev.properties
**/application-prod.yml
**/application-prod.yaml
**/application-prod.properties
**/generated-sources/
**/apt-generated/
**/src/main/generated/
**/build/
**/target/
frontend/next-env.d.ts
`);
  writeFixtureFile(root, '.dockerignore', ROOT_DOCKERIGNORE);
  writeFixtureFile(root, 'build.gradle', '// fixture\n');
  writeFixtureFile(root, 'settings.gradle', '// fixture\n');
  writeFixtureFile(root, 'gradle.properties', 'fixture=true\n');
  writeFixtureFile(root, 'gradlew', '#!/bin/sh\n');
  writeFixtureFile(root, 'gradle/libs.versions.toml', '[versions]\n');
  writeFixtureFile(root, 'lombok.config', 'config.stopBubbling = true\n');
  writeFixtureFile(root, 'api-server/Dockerfile', 'FROM scratch\n');
  writeFixtureFile(root, 'api-server/build.gradle', '// fixture\n');
  writeFixtureFile(root, 'api-server/src/main/java/example/App.java', 'class App {}\n');
  writeFixtureFile(root, 'api-server/src/main/resources/application-dev.yml', 'tracked: dev\n');
  writeFixtureFile(root, 'api-server/src/main/resources/application-prod.yml', 'tracked: prod\n');
  writeFixtureFile(root, 'business-app/src/main/java/example/App.java', 'class App {}\n');
  writeFixtureFile(root, 'business-app/build.gradle', '// fixture\n');
  writeFixtureFile(root, 'business-core/src/main/java/example/Core.java', 'class Core {}\n');
  writeFixtureFile(root, 'business-core/build.gradle', '// fixture\n');
  writeFixtureFile(root, 'foundation/src/main/java/example/Foundation.java', 'class Foundation {}\n');
  writeFixtureFile(root, 'foundation/build.gradle', '// fixture\n');
  writeFixtureFile(root, 'migration-tool/src/main/java/example/Migration.java', 'class Migration {}\n');
  writeFixtureFile(root, 'migration-tool/build.gradle', '// fixture\n');
  writeFixtureFile(root, 'docs/01-product/user-manual/help/user-help-center.md', '---\naudience: user\n---\n## 개요\n안내\n');
  writeFixtureFile(root, 'frontend/.dockerignore', FRONTEND_DOCKERIGNORE);
  writeFixtureFile(root, 'frontend/Dockerfile', 'FROM scratch\n');
  writeFixtureFile(root, 'frontend/package.json', '{"scripts":{"build":"true"}}\n');
  writeFixtureFile(root, 'frontend/pnpm-lock.yaml', 'lockfileVersion: 9\n');
  writeFixtureFile(root, 'frontend/patches/fixture@1.0.0.patch', 'diff --git a/index.js b/index.js\n');
  writeFixtureFile(root, 'frontend/messages/ko.json', '{"common":{}}\n');
  writeFixtureFile(root, 'frontend/next.config.ts', 'export default {};\n');
  writeFixtureFile(root, 'frontend/postcss.config.mjs', 'export default {};\n');
  writeFixtureFile(root, 'frontend/tsconfig.json', '{}\n');
  writeFixtureFile(root, 'frontend/public/fixture.txt', 'public\n');
  writeFixtureFile(root, 'frontend/src/page.ts', 'export const page = true;\n');
  writeFixtureFile(root, 'frontend/scripts/validate-api-build-urls.mjs', 'export const preflight = true;\n');
  writeFixtureFile(root, 'frontend/e2e/not-production.spec.ts', 'throw new Error();\n');
  writeFixtureFile(root, 'frontend/src/__tests__/root-script-contract.test.ts', "import '../../../scripts/x.mjs';\n");
  writeFixtureFile(root, 'frontend/src/__tests__/helper.ts', 'export const helper = true;\n');
  writeFixtureFile(root, 'frontend/src/widget.test.tsx', 'export {};\n');
  writeFixtureFile(root, 'scripts/ui-quality-baseline-build.mjs', 'export {};\n');
  for (const required of REQUIRED_PRODUCTION_BUILD_INPUT_FILES) {
    if (!existsSync(path.join(root, required))) writeFixtureFile(root, required, `fixture ${required}\n`);
  }

  git(root, ['add', '.']);
  git(root, [
    'add', '-f',
    'api-server/src/main/resources/application-dev.yml',
    'api-server/src/main/resources/application-prod.yml',
  ]);
  git(root, ['commit', '--quiet', '-m', 'fixture']);
  const buildSha = git(root, ['rev-parse', 'HEAD']).trim();

  const ignoredPaths = [
    'business-app/src/main/resources/application-prod.yml',
    'business-app/src/main/resources/application-dev.yml',
    'business-app/src/main/resources/application-local.yml',
    'business-app/src/main/generated/Generated.java',
    'business-app/generated-sources/Generated.java',
    'business-app/build/generated/Generated.java',
    'frontend/src/main/generated/generated.ts',
    // [2026-11-09] next-env.d.ts 는 추적하지 않는 Next 생성 파일이다(frontend/.gitignore) — 있어도 묶음에 들어가지 않는다.
    'frontend/next-env.d.ts',
  ];
  for (const relativePath of ignoredPaths) {
    writeFixtureFile(root, relativePath, `ignored fixture: ${relativePath}\n`);
  }

  return { root, buildSha, ignoredPaths };
}

function tarEntryNames(archivePath) {
  const archive = readFileSync(archivePath);
  const names = [];
  let offset = 0;
  while (offset + 512 <= archive.length) {
    const header = archive.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const readString = (start, length) => header
      .subarray(start, start + length)
      .toString('utf8')
      .replace(/\0.*$/u, '');
    const name = readString(0, 100);
    const prefix = readString(345, 155);
    names.push(prefix ? `${prefix}/${name}` : name);
    const sizeText = readString(124, 12).trim();
    const size = sizeText ? Number.parseInt(sizeText, 8) : 0;
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return names;
}

afterEach(() => {
  while (temporaryDirectories.length > 0) {
    rmSync(temporaryDirectories.pop(), { recursive: true, force: true });
  }
});

test('build metadata is exact, bounded, and immutable', () => {
  assert.deepEqual(validateBuildMetadata({
    buildSha: BUILD_SHA,
    buildInputTreeHash: TREE_HASH,
  }), {
    buildSha: BUILD_SHA,
    buildInputTreeHash: TREE_HASH,
  });

  for (const invalid of [
    { buildSha: BUILD_SHA.toUpperCase(), buildInputTreeHash: TREE_HASH },
    { buildSha: BUILD_SHA.slice(1), buildInputTreeHash: TREE_HASH },
    { buildSha: BUILD_SHA, buildInputTreeHash: null },
    { buildSha: BUILD_SHA, buildInputTreeHash: 'b'.repeat(63) },
  ]) {
    assert.throws(() => validateBuildMetadata(invalid), /invalid baseline build metadata/u);
  }
});

test('Docker invocations use tar stdin, never the current working directory, and bind exact args and labels', () => {
  const invocations = createDockerBuildInvocations({
    buildSha: BUILD_SHA,
    buildInputTreeHash: TREE_HASH,
    apiImage: 'egov-uiux-r13-api:fixture',
    frontendImage: 'egov-uiux-r13-frontend:0123456789ab',
    backendApiUrl: 'http://egov-uiux-r13-api:8080/api/v1',
    publicApiUrl: 'http://egov-uiux-r13-api:8080/api/v1',
    rootArchivePath: 'C:/safe/root-context.tar',
    frontendArchivePath: 'C:/safe/frontend-context.tar',
    apiImageIdPath: 'C:/safe/api-image-id.txt',
    frontendImageIdPath: 'C:/safe/frontend-image-id.txt',
  });

  assert.equal(invocations.length, 2);
  for (const invocation of invocations) {
    assert.equal(invocation.command, 'docker');
    assert.equal(invocation.args.at(-1), '-');
    assert.ok(!invocation.args.includes('.'));
    assert.ok(!invocation.args.includes(process.cwd()));
    assert.ok(invocation.stdinArchivePath.endsWith('-context.tar'));
    assert.equal(invocation.args[invocation.args.indexOf('--iidfile') + 1], invocation.imageIdPath);
    assert.ok(invocation.args.includes(
      `${BASELINE_BUILD_ARG_NAMES.buildSha}=${BUILD_SHA}`,
    ));
    assert.ok(invocation.args.includes(
      `${BASELINE_BUILD_ARG_NAMES.buildInputTreeHash}=${TREE_HASH}`,
    ));
    assert.ok(invocation.args.includes(
      `${BASELINE_IMAGE_LABEL_NAMES.buildSha}=${BUILD_SHA}`,
    ));
    assert.ok(invocation.args.includes(
      `${BASELINE_IMAGE_LABEL_NAMES.buildInputTreeHash}=${TREE_HASH}`,
    ));
  }
  assert.equal(invocations[0].stdinArchivePath, 'C:/safe/root-context.tar');
  assert.equal(invocations[1].stdinArchivePath, 'C:/safe/frontend-context.tar');
  assert.ok(invocations[0].args.includes('api-server/Dockerfile'));
  assert.ok(invocations[1].args.includes('Dockerfile'));
});

test('Docker invocation rejects unsafe URLs and image identifiers before executing Docker', () => {
  const base = {
    buildSha: BUILD_SHA,
    buildInputTreeHash: TREE_HASH,
    apiImage: 'egov-uiux-r13-api:fixture',
    frontendImage: 'egov-uiux-r13-frontend:0123456789ab',
    backendApiUrl: 'http://api:8080/api/v1',
    publicApiUrl: 'http://api:8080/api/v1',
    rootArchivePath: 'C:/safe/root-context.tar',
    frontendArchivePath: 'C:/safe/frontend-context.tar',
    apiImageIdPath: 'C:/safe/api-image-id.txt',
    frontendImageIdPath: 'C:/safe/frontend-image-id.txt',
  };
  for (const mutation of [
    { backendApiUrl: 'http://user:secret@api:8080/api/v1' },
    { publicApiUrl: 'http://api:8080/api/v1?token=secret' },
    { apiImage: 'bad image' },
    { frontendImage: '--build-context=.' },
  ]) {
    assert.throws(
      () => createDockerBuildInvocations({ ...base, ...mutation }),
      /invalid baseline Docker build request/u,
    );
  }
});

test('root and frontend Docker ignore policies exclude ignored config and generated sources exactly', () => {
  const rootSource = readFileSync(new URL('../.dockerignore', import.meta.url), 'utf8');
  const frontendSource = readFileSync(new URL('../frontend/.dockerignore', import.meta.url), 'utf8');
  assert.deepEqual(dockerIgnorePolicyErrors(rootSource, { context: 'root' }), []);
  assert.deepEqual(dockerIgnorePolicyErrors(frontendSource, { context: 'frontend' }), []);
});

test('Docker ignore policy catches removed exclusions and unsafe re-inclusions', () => {
  assert.deepEqual(
    dockerIgnorePolicyErrors(
      ROOT_DOCKERIGNORE.replace(/^\*\*\/application-prod\.yml\r?\n/mu, ''),
      { context: 'root' },
    ),
    ['missing Docker context exclusion: **/application-prod.yml'],
  );
  assert.deepEqual(
    dockerIgnorePolicyErrors(
      `${ROOT_DOCKERIGNORE}!business-app/src/main/resources/application-prod.yml\n`,
      { context: 'root' },
    ),
    ['unsafe Docker context re-inclusion: !business-app/src/main/resources/application-prod.yml'],
  );
  assert.deepEqual(
    dockerIgnorePolicyErrors(
      FRONTEND_DOCKERIGNORE.replace(/^\*\*\/src\/main\/generated\r?\n/mu, ''),
      { context: 'frontend' },
    ),
    ['missing Docker context exclusion: **/src/main/generated'],
  );
});

test('Dockerfiles persist exact provenance args as OCI labels', () => {
  const apiDockerfile = readFileSync(new URL('../api-server/Dockerfile', import.meta.url), 'utf8');
  const frontendDockerfile = readFileSync(new URL('../frontend/Dockerfile', import.meta.url), 'utf8');
  assert.deepEqual(dockerfileMetadataErrors(apiDockerfile), []);
  assert.deepEqual(dockerfileMetadataErrors(frontendDockerfile), []);
});

test('Dockerfile metadata contract turns red when an arg or label is removed', () => {
  const safeFixture = `
FROM scratch
ARG BASELINE_BUILD_SHA
ARG BASELINE_BUILD_INPUT_TREE_SHA256
LABEL org.opencontainers.image.revision=\${BASELINE_BUILD_SHA} \\
  io.egov.ui-quality.build-input-tree-sha256=\${BASELINE_BUILD_INPUT_TREE_SHA256}
`;
  assert.deepEqual(dockerfileMetadataErrors(safeFixture), []);
  assert.deepEqual(
    dockerfileMetadataErrors(safeFixture.replace(/^ARG BASELINE_BUILD_SHA\r?\n/mu, '')),
    ['missing Dockerfile build arg: BASELINE_BUILD_SHA'],
  );
  assert.deepEqual(
    dockerfileMetadataErrors(
      safeFixture.replace(/org\.opencontainers\.image\.revision=\$\{BASELINE_BUILD_SHA\}/u, ''),
    ),
    ['missing Dockerfile OCI label: org.opencontainers.image.revision=${BASELINE_BUILD_SHA}'],
  );
});

test('archive safety rejects gitlinks and archive-transforming attributes', () => {
  assert.doesNotThrow(() => assertNoGitlinks([
    { mode: '100644', type: 'blob', path: 'safe.txt' },
  ]));
  assert.throws(() => assertNoGitlinks([
    { mode: '160000', type: 'commit', path: 'vendor/module' },
  ]), /gitlink is not supported by the clean baseline build archive/u);

  assert.doesNotThrow(() => assertArchiveAttributeSafety([
    { path: '.gitattributes', source: '*.sh text eol=lf\n' },
  ]));
  for (const source of [
    'private.txt export-ignore\n',
    'version.txt export-subst\n',
  ]) {
    assert.throws(
      () => assertArchiveAttributeSafety([{ path: '.gitattributes', source }]),
      /archive-transforming Git attribute is not allowed/u,
    );
  }
});

test('a pnpm dependency patch is a production build input: git lookups, selection and the tree hash all see it', () => {
  // frontend Dockerfile 이 설치 전에 복사하는 patches/ 는 설치되는 코드를 바꾼다. git 조회 경로(작업 트리 변경 감지·추적 목록)와
  // 파일 선택이 이 경로를 빼면, 패치만 고친 작업 트리가 깨끗하다고 판정되고 같은 빌드 입력 해시를 받는다.
  const patch = 'frontend/patches/sockjs-client@1.6.1.patch';
  assert.ok(PRODUCTION_BUILD_INPUT_PATHS.includes('frontend/patches'));
  assert.ok(selectProductionBuildInputPaths([...REQUIRED_PRODUCTION_BUILD_INPUT_FILES, patch]).includes(patch));
  const hashWith = patchBytes => createProductionBuildInputTreeHash({
    trackedPaths: [...REQUIRED_PRODUCTION_BUILD_INPUT_FILES, patch],
    readCommittedFile: file => Buffer.from(file === patch ? patchBytes : `fixture ${file}\n`),
  });
  assert.notEqual(hashWith('diff --git a/lib/utils/event.js\n+pagehide\n'), hashWith('diff --git a/lib/utils/event.js\n+unload\n'));
});

test('i18n message catalogs are a production build input: git lookups, selection and the tree hash all see them', () => {
  // src/i18n/messages.ts 가 import 하는 번역 파일은 운영 번들에 들어간다. 빌드 입력 목록이 이 경로를 빼면 번역만 고친 작업 트리가
  // 깨끗하다고 판정되고 같은 빌드 입력 해시를 받으며, 기준선 빌드 문맥에는 파일이 없어 next build 가 모듈을 찾지 못한다.
  const catalog = 'frontend/messages/ko.json';
  assert.ok(PRODUCTION_BUILD_INPUT_PATHS.includes('frontend/messages'));
  assert.ok(selectProductionBuildInputPaths([...REQUIRED_PRODUCTION_BUILD_INPUT_FILES, catalog]).includes(catalog));
  const hashWith = catalogBytes => createProductionBuildInputTreeHash({
    trackedPaths: [...REQUIRED_PRODUCTION_BUILD_INPUT_FILES, catalog],
    readCommittedFile: file => Buffer.from(file === catalog ? catalogBytes : `fixture ${file}\n`),
  });
  assert.notEqual(hashWith('{"common":{"save":"저장"}}\n'), hashWith('{"common":{"save":"저장하기"}}\n'));
});

test('bundled user manuals are a production build input: selection and tree hash see them', () => {
  const manual = 'docs/01-product/user-manual/help/user-help-center.md';
  assert.ok(PRODUCTION_BUILD_INPUT_PATHS.includes('docs/01-product/user-manual'));
  assert.ok(selectProductionBuildInputPaths([...REQUIRED_PRODUCTION_BUILD_INPUT_FILES, manual]).includes(manual));
  const hashWith = manualBytes => createProductionBuildInputTreeHash({
    trackedPaths: [...REQUIRED_PRODUCTION_BUILD_INPUT_FILES, manual],
    readCommittedFile: file => Buffer.from(file === manual ? manualBytes : `fixture ${file}\n`),
  });
  assert.notEqual(hashWith('## 개요\n이전 안내\n'), hashWith('## 개요\n변경 안내\n'));
});

test('clean committed archives exclude ignored host config and generated sources without reading them', () => {
  const { root, buildSha, ignoredPaths } = createGitFixture();
  const outputDirectory = temporaryDirectory('egov-r13-context-output-');
  const contexts = prepareCleanBuildContexts({
    repositoryRoot: root,
    buildSha,
    expectedBuildInputTreeHash: TREE_HASH,
    outputDirectory,
  }, {
    calculateBuildInputTreeHash: () => TREE_HASH,
  });

  const rootEntries = tarEntryNames(contexts.rootArchivePath);
  const frontendEntries = tarEntryNames(contexts.frontendArchivePath);
  assert.ok(rootEntries.includes('api-server/src/main/resources/application-dev.yml'));
  assert.ok(rootEntries.includes('api-server/src/main/resources/application-prod.yml'));
  assert.ok(rootEntries.includes('docs/01-product/user-manual/help/user-help-center.md'));
  assert.ok(rootEntries.includes('lombok.config'));
  assert.ok(!rootEntries.includes('migration-tool/src/main/java/example/Migration.java'));
  assert.ok(!rootEntries.includes('frontend/src/page.ts'));
  assert.ok(!rootEntries.includes('scripts/ui-quality-baseline-build.mjs'));
  assert.ok(frontendEntries.includes('src/page.ts'));
  assert.ok(frontendEntries.includes('scripts/validate-api-build-urls.mjs'));
  assert.ok(frontendEntries.includes('patches/fixture@1.0.0.patch'), 'Dockerfile 이 설치 전에 복사하는 패치가 이미지 문맥에 있어야 한다');
  assert.ok(frontendEntries.includes('messages/ko.json'), '운영 번들이 import 하는 번역 파일이 이미지 문맥에 있어야 한다');
  assert.ok(!frontendEntries.includes('e2e/not-production.spec.ts'));
  const isTestEntry = entry => entry.split('/').includes('__tests__') || /\.test\.tsx?$/u.test(entry);
  assert.deepEqual(frontendEntries.filter(isTestEntry), [],
    '시험은 운영 이미지 밖이다 — tar 문맥에는 .dockerignore 가 적용되지 않아 아카이브에서 직접 빼야 next build 타입 검사가 깨지지 않는다');
  for (const ignoredPath of ignoredPaths) {
    assert.ok(!rootEntries.includes(ignoredPath), `${ignoredPath} entered root context`);
    const frontendRelative = ignoredPath.startsWith('frontend/')
      ? ignoredPath.slice('frontend/'.length)
      : ignoredPath;
    assert.ok(!frontendEntries.includes(frontendRelative), `${ignoredPath} entered frontend context`);
  }
  assert.equal(contexts.buildSha, buildSha);
  assert.equal(contexts.buildInputTreeHash, TREE_HASH);
  assert.match(contexts.commitTreeId, /^[a-f0-9]{40}$/u);
});

test('business-app sources are optional only in a generated project commit and enter when committed', () => {
  const { root } = createGitFixture();
  const rootEntriesAt = (label) => tarEntryNames(prepareCleanBuildContexts({ repositoryRoot: root,
    buildSha: git(root, ['rev-parse', 'HEAD']).trim(), outputDirectory: temporaryDirectory(label) }).rootArchivePath);
  git(root, ['rm', '-r', '--quiet', 'business-app/src/main']);
  git(root, ['commit', '--quiet', '-m', 'upstream without business sources']);
  assert.throws(() => rootEntriesAt('egov-upstream-no-app-'), /Git operation failed/);
  writeFixtureFile(root, 'reusable-base-lock.json', '{}\n');
  git(root, ['add', '.']);
  git(root, ['commit', '--quiet', '-m', 'composition without business features']);
  assert.ok(!rootEntriesAt('egov-no-app-').some((entry) => entry.startsWith('business-app/src/')));
  writeFixtureFile(root, 'business-app/src/main/java/example/Added.java', 'class Added {}\n');
  git(root, ['add', '.']);
  git(root, ['commit', '--quiet', '-m', 'adopter adds a business service']);
  assert.ok(rootEntriesAt('egov-added-app-').includes('business-app/src/main/java/example/Added.java'));
});

test('committed baseline archives and clean autocrlf smoke use one production input identity', () => {
  const { root } = createGitFixture();
  git(root, ['config', 'core.autocrlf', 'true']);
  const preflight = 'frontend/scripts/validate-api-build-urls.mjs';
  writeFixtureFile(root, '.gitattributes', `${preflight} text eol=crlf\n`);
  writeFixtureFile(root, preflight, 'export const preflight = true;\r\n');
  git(root, ['add', '.gitattributes', preflight]);
  git(root, ['commit', '--quiet', '-m', 'explicit CRLF checkout']);
  const buildSha = git(root, ['rev-parse', 'HEAD']).trim();
  assert.equal(git(root, ['status', '--porcelain']).trim(), '');
  assert.notDeepEqual(readFileSync(path.join(root, preflight)), git(root, ['cat-file', 'blob', `${buildSha}:${preflight}`], { encoding: 'buffer' }));

  const contexts = prepareCleanBuildContexts({ repositoryRoot: root, buildSha,
    outputDirectory: temporaryDirectory('egov-shared-build-identity-') });
  const captured = captureReleaseSmokeSource(root);
  assert.equal(captured.dirty, false);
  assert.equal(captured.sourceTreeSha256, contexts.buildInputTreeHash);
  assert.ok(tarEntryNames(contexts.frontendArchivePath).includes('scripts/validate-api-build-urls.mjs'));
  // Next 가 dev·build 때 다시 쓰는 무시된 next-env.d.ts 는 운영 입력 식별을 바꾸지 않는다(2026-11-09).
  writeFixtureFile(root, 'frontend/next-env.d.ts', 'import "./.next/dev/types/routes.d.ts";\n');
  assert.equal(git(root, ['status', '--porcelain']).trim(), '');
  assert.equal(captureReleaseSmokeSource(root).sourceTreeSha256, contexts.buildInputTreeHash);
});

test('a copied preflight change invalidates both old attestation and release image labels', () => {
  const { root, buildSha } = createGitFixture();
  const contexts = prepareCleanBuildContexts({ repositoryRoot: root, buildSha,
    outputDirectory: temporaryDirectory('egov-original-build-identity-') });
  const before = captureReleaseSmokeSource(root);
  const images = Object.fromEntries(['api', 'frontend', 'db', 'edge'].map((role, index) => [role, {
    Id: `sha256:${String(index + 1).repeat(64)}`, Config: { Labels: {
      'org.opencontainers.image.revision': buildSha,
      'io.egov.ui-quality.build-input-tree-sha256': contexts.buildInputTreeHash,
    }, Env: [] },
  }]));
  images.api.Config.User = 'spring:spring';
  images.api.Config.Entrypoint = ['sh', '-c', 'exec java $JAVA_OPTS -jar app.jar'];
  images.api.Config.Cmd = null;
  images.frontend.Config.User = 'nextjs';
  images.frontend.Config.Cmd = ['node', 'server.js'];
  images.frontend.Config.Env = ['NODE_ENV=production', 'HOSTNAME=0.0.0.0', 'NEXT_TELEMETRY_DISABLED=1'];
  validateSmokeImages(images, before);

  writeFixtureFile(root, 'frontend/scripts/validate-api-build-urls.mjs', 'export const preflight = false;\n');
  const dirty = captureReleaseSmokeSource(root);
  assert.equal(dirty.dirty, true);
  assert.notEqual(dirty.sourceTreeSha256, before.sourceTreeSha256);
  assert.throws(() => validateSmokeImages(images, dirty), /image source identity mismatch/u);

  git(root, ['add', 'frontend/scripts/validate-api-build-urls.mjs']);
  git(root, ['commit', '--quiet', '-m', 'changed preflight']);
  const changed = captureReleaseSmokeSource(root);
  assert.equal(changed.dirty, false);
  assert.notEqual(changed.sourceTreeSha256, contexts.buildInputTreeHash);
  assert.throws(() => prepareCleanBuildContexts({ repositoryRoot: root, buildSha: changed.revision,
    expectedBuildInputTreeHash: contexts.buildInputTreeHash,
    outputDirectory: temporaryDirectory('egov-stale-build-identity-') }), /committed build-input tree hash mismatch/u);
});

test('clean snapshot wrapper derives the committed build-input tree hash when the CLI supplies none', () => {
  const { root, buildSha } = createGitFixture();
  const outputDirectory = temporaryDirectory('egov-r13-derived-hash-output-');
  const contexts = prepareCleanBuildContexts({
    repositoryRoot: root,
    buildSha,
    outputDirectory,
  }, {
    calculateBuildInputTreeHash: () => TREE_HASH,
  });
  assert.equal(contexts.buildInputTreeHash, TREE_HASH);
});

test('clean snapshot wrapper rejects tracked and untracked dirty repositories', () => {
  for (const dirtyKind of ['tracked', 'untracked']) {
    const { root, buildSha } = createGitFixture();
    if (dirtyKind === 'tracked') {
      writeFixtureFile(root, 'api-server/src/main/java/example/App.java', 'class Dirty {}\n');
    } else {
      writeFixtureFile(root, 'not-ignored.txt', 'dirty\n');
    }
    const outputDirectory = temporaryDirectory(`egov-r13-${dirtyKind}-output-`);
    assert.throws(() => prepareCleanBuildContexts({
      repositoryRoot: root,
      buildSha,
      expectedBuildInputTreeHash: TREE_HASH,
      outputDirectory,
    }, {
      calculateBuildInputTreeHash: () => TREE_HASH,
    }), /baseline image build requires a clean repository/u);
  }
});

test('clean snapshot wrapper rejects HEAD and committed build-input tree mismatches', () => {
  const { root, buildSha } = createGitFixture();
  writeFixtureFile(root, 'second.txt', 'second\n');
  git(root, ['add', 'second.txt']);
  git(root, ['commit', '--quiet', '-m', 'second']);
  const outputDirectory = temporaryDirectory('egov-r13-mismatch-output-');
  assert.throws(() => prepareCleanBuildContexts({
    repositoryRoot: root,
    buildSha,
    expectedBuildInputTreeHash: TREE_HASH,
    outputDirectory,
  }, {
    calculateBuildInputTreeHash: () => TREE_HASH,
  }), /baseline build SHA must equal repository HEAD/u);

  const currentSha = git(root, ['rev-parse', 'HEAD']).trim();
  assert.throws(() => prepareCleanBuildContexts({
    repositoryRoot: root,
    buildSha: currentSha,
    expectedBuildInputTreeHash: TREE_HASH,
    outputDirectory,
  }, {
    calculateBuildInputTreeHash: () => 'b'.repeat(64),
  }), /committed build-input tree hash mismatch/u);
});

test('clean snapshot wrapper refuses an archive output directory inside the repository', () => {
  const { root, buildSha } = createGitFixture();
  const outputDirectory = path.join(root, 'context-output');
  mkdirSync(outputDirectory);
  assert.throws(() => prepareCleanBuildContexts({
    repositoryRoot: root,
    buildSha,
    expectedBuildInputTreeHash: TREE_HASH,
    outputDirectory,
  }, {
    calculateBuildInputTreeHash: () => TREE_HASH,
  }), /baseline build archives must be outside the repository/u);
});

function imageInspectionBytes({
  id,
  buildSha = BUILD_SHA,
  buildInputTreeHash = TREE_HASH,
  extra,
} = {}) {
  const projection = {
    Id: id,
    Labels: {
      BuildSha: buildSha,
      BuildInputTreeHash: buildInputTreeHash,
    },
    ...(extra === undefined ? {} : { Extra: extra }),
  };
  return Buffer.from(`${JSON.stringify(projection)}\n`, 'utf8');
}

test('image inspect is bounded, tag-bound, and returns only immutable identity labels', () => {
  const invocation = createDockerImageInspectInvocation({
    imageReference: 'egov-uiux-r13-api:fixture',
  });
  assert.equal(invocation.command, 'docker');
  assert.deepEqual(invocation.args.slice(0, 3), ['image', 'inspect', '--format']);
  assert.equal(invocation.args.at(-1), 'egov-uiux-r13-api:fixture');
  assert.equal(invocation.timeoutMs, 5_000);
  assert.equal(invocation.maxOutputBytes, 4_096);
  assert.match(invocation.args.at(-2), /\.Id/);
  assert.match(invocation.args.at(-2), /org\.opencontainers\.image\.revision/);
  assert.match(invocation.args.at(-2), /io\.egov\.ui-quality\.build-input-tree-sha256/);
  assert.doesNotMatch(invocation.args.at(-2), /\.Config\.Env|\.RepoTags|{{\s*json\s+\.\s*}}/);
  // The actual Go-template output must enclose both Labels and the root JSON object.
  // Synthetic inspect fixtures alone cannot detect a missing literal closing brace.
  const projected = invocation.args.at(-2)
    .replace('{{json .Id}}', JSON.stringify(API_IMAGE_ID))
    .replace('{{json (index .Config.Labels "org.opencontainers.image.revision")}}', JSON.stringify(BUILD_SHA))
    .replace('{{json (index .Config.Labels "io.egov.ui-quality.build-input-tree-sha256")}}', JSON.stringify(TREE_HASH));
  assert.deepEqual(JSON.parse(projected), JSON.parse(imageInspectionBytes({ id: API_IMAGE_ID }).toString('utf8')));
  assert.throws(
    () => createDockerImageInspectInvocation({ imageReference: '--format={{json .}}' }),
    /invalid baseline Docker image inspect request/u,
  );
});

test('image ID and inspect projection require exact tag identity and image-level labels', () => {
  const iidRoot = temporaryDirectory('egov-r13-iid-');
  const iidPath = path.join(iidRoot, 'api-image-id.txt');
  writeFileSync(iidPath, `${API_IMAGE_ID}\n`, 'utf8');
  assert.equal(readDockerImageId(iidPath), API_IMAGE_ID);
  assert.deepEqual(validateBuiltImageInspection(
    imageInspectionBytes({ id: API_IMAGE_ID }),
    {
      expectedImageId: API_IMAGE_ID,
      buildSha: BUILD_SHA,
      buildInputTreeHash: TREE_HASH,
    },
  ), { id: API_IMAGE_ID });

  for (const [label, raw, expected] of [
    ['wrong tag ID', imageInspectionBytes({ id: FRONTEND_IMAGE_ID }), /image identity mismatch/u],
    ['wrong revision', imageInspectionBytes({ id: API_IMAGE_ID, buildSha: 'd'.repeat(40) }), /image provenance mismatch/u],
    ['wrong tree', imageInspectionBytes({ id: API_IMAGE_ID, buildInputTreeHash: 'e'.repeat(64) }), /image provenance mismatch/u],
    ['extra projection', imageInspectionBytes({ id: API_IMAGE_ID, extra: 'decoy' }), /projection shape/u],
    ['malformed', Buffer.from('{not-json', 'utf8'), /inspection is malformed/u],
    ['oversize', Buffer.alloc(4_097, 0x61), /inspection is malformed/u],
  ]) {
    assert.throws(() => validateBuiltImageInspection(raw, {
      expectedImageId: API_IMAGE_ID,
      buildSha: BUILD_SHA,
      buildInputTreeHash: TREE_HASH,
    }), expected, label);
  }

  writeFileSync(iidPath, `${API_IMAGE_ID}\ntrailing`, 'utf8');
  assert.throws(() => readDockerImageId(iidPath), /image ID file is malformed/u);
});

test('closed canonical build attestation detects payload and full-file substitution', () => {
  const attestation = createBaselineBuildAttestation({
    buildSha: BUILD_SHA,
    buildInputTreeHash: TREE_HASH,
    commitTreeId: 'd'.repeat(40),
    apiImageId: API_IMAGE_ID,
    frontendImageId: FRONTEND_IMAGE_ID,
  });
  assert.deepEqual(Object.keys(attestation).sort(), ['payload', 'payloadSha256']);
  assert.deepEqual(Object.keys(attestation.payload).sort(), [
    'baselineRunId',
    'buildInputTreeHash',
    'buildSha',
    'commitTreeId',
    'images',
    'kind',
    'schemaVersion',
  ]);
  assert.equal(attestation.payload.kind, BASELINE_BUILD_ATTESTATION_KIND);
  assert.equal(attestation.payload.baselineRunId, 'r13');
  assert.deepEqual(attestation.payload.images, {
    api: { id: API_IMAGE_ID },
    frontend: { id: FRONTEND_IMAGE_ID },
  });
  assert.match(attestation.payloadSha256, /^[a-f0-9]{64}$/u);

  const raw = Buffer.from(`${JSON.stringify(attestation)}\n`, 'utf8');
  assert.throws(
    () => validateBaselineBuildAttestationBytes(raw),
    /canonical bytes/u,
    'plain JSON key order must not masquerade as canonical bytes',
  );
});

test('build wrapper orders build then bounded inspect for each image and atomically publishes canonical attestation', () => {
  const { root, buildSha } = createGitFixture();
  const outputRoot = temporaryDirectory('egov-r13-attestation-output-');
  const attestationOutputPath = path.join(outputRoot, 'build-attestation.json');
  const events = [];
  const ids = { api: API_IMAGE_ID, frontend: FRONTEND_IMAGE_ID };

  const result = buildCleanBaselineImages({
    repositoryRoot: root,
    buildSha,
    buildInputTreeHash: TREE_HASH,
    apiImage: 'egov-uiux-r13-api:fixture',
    frontendImage: 'egov-uiux-r13-frontend:fixture',
    backendApiUrl: 'http://egov-uiux-r13-api:8080/api/v1',
    publicApiUrl: 'http://egov-uiux-r13-api:8080/api/v1',
    attestationOutputPath,
  }, {
    calculateBuildInputTreeHash: () => TREE_HASH,
    runDockerBuild: (invocation) => {
      events.push(`build:${invocation.component}`);
      writeFileSync(invocation.imageIdPath, `${ids[invocation.component]}\n`, 'utf8');
    },
    inspectDockerImage: (invocation) => {
      events.push(`inspect:${invocation.component}:${invocation.imageReference}`);
      return imageInspectionBytes({ id: ids[invocation.component], buildSha });
    },
  });

  assert.deepEqual(events, [
    'build:api',
    'inspect:api:egov-uiux-r13-api:fixture',
    'build:frontend',
    'inspect:frontend:egov-uiux-r13-frontend:fixture',
  ]);
  assert.equal(result.attestationPath, attestationOutputPath);
  assert.match(result.attestationSha256, /^[a-f0-9]{64}$/u);
  assert.equal(statSync(attestationOutputPath).isFile(), true);
  const raw = readRegularFile(attestationOutputPath);
  assert.equal(raw.at(-1), 0x0a);
  assert.deepEqual(validateBaselineBuildAttestationBytes(raw, {
    expectedAttestationSha256: result.attestationSha256,
  }), result.attestation.payload);

  const substituted = Buffer.from(raw);
  const needle = Buffer.from(API_IMAGE_ID, 'utf8');
  const replacement = Buffer.from(FRONTEND_IMAGE_ID, 'utf8');
  replacement.copy(substituted, substituted.indexOf(needle));
  assert.throws(
    () => validateBaselineBuildAttestationBytes(substituted),
    /payload digest mismatch/u,
  );
  assert.throws(
    () => validateBaselineBuildAttestationBytes(raw, {
      expectedAttestationSha256: 'f'.repeat(64),
    }),
    /file digest mismatch/u,
  );
});

test('dirty repositories and inspect CLI failures fail closed without downstream Docker or publication', () => {
  const { root, buildSha } = createGitFixture();
  writeFixtureFile(root, 'dirty-untracked.txt', 'dirty\n');
  const outputRoot = temporaryDirectory('egov-r13-dirty-attestation-output-');
  const attestationOutputPath = path.join(outputRoot, 'build-attestation.json');
  let dockerBuilds = 0;
  let imageInspections = 0;
  assert.throws(() => buildCleanBaselineImages({
    repositoryRoot: root,
    buildSha,
    buildInputTreeHash: TREE_HASH,
    apiImage: 'egov-uiux-r13-api:fixture',
    frontendImage: 'egov-uiux-r13-frontend:fixture',
    backendApiUrl: 'http://egov-uiux-r13-api:8080/api/v1',
    publicApiUrl: 'http://egov-uiux-r13-api:8080/api/v1',
    attestationOutputPath,
  }, {
    calculateBuildInputTreeHash: () => TREE_HASH,
    runDockerBuild: () => { dockerBuilds += 1; },
    inspectDockerImage: () => { imageInspections += 1; },
  }), /requires a clean repository/u);
  assert.equal(dockerBuilds, 0);
  assert.equal(imageInspections, 0);

  const clean = createGitFixture();
  assert.throws(() => buildCleanBaselineImages({
    repositoryRoot: clean.root,
    buildSha: clean.buildSha,
    buildInputTreeHash: TREE_HASH,
    apiImage: 'egov-uiux-r13-api:fixture',
    frontendImage: 'egov-uiux-r13-frontend:fixture',
    backendApiUrl: 'http://egov-uiux-r13-api:8080/api/v1',
    publicApiUrl: 'http://egov-uiux-r13-api:8080/api/v1',
    attestationOutputPath,
  }, {
    calculateBuildInputTreeHash: () => TREE_HASH,
    runDockerBuild: (invocation) => {
      writeFileSync(invocation.imageIdPath, `${idsForComponent(invocation.component)}\n`, 'utf8');
    },
    inspectDockerImage: () => { throw new Error('raw docker CLI failure'); },
  }), /baseline api image inspection failed/u);
  assert.equal(statSync(outputRoot).isDirectory(), true);
  assert.throws(() => statSync(attestationOutputPath));
});

function idsForComponent(component) {
  return component === 'api' ? API_IMAGE_ID : FRONTEND_IMAGE_ID;
}

test('attestation output rejects repository paths and existing targets', () => {
  const { root } = createGitFixture();
  const attestation = createBaselineBuildAttestation({
    buildSha: BUILD_SHA,
    buildInputTreeHash: TREE_HASH,
    commitTreeId: 'd'.repeat(40),
    apiImageId: API_IMAGE_ID,
    frontendImageId: FRONTEND_IMAGE_ID,
  });
  assert.throws(() => writeBaselineBuildAttestation({
    repositoryRoot: root,
    outputPath: path.join(root, 'attestation.json'),
    attestation,
  }), /outside the repository/u);

  const outputRoot = temporaryDirectory('egov-r13-existing-attestation-');
  const outputPath = path.join(outputRoot, 'attestation.json');
  writeFileSync(outputPath, 'existing\n', 'utf8');
  assert.throws(() => writeBaselineBuildAttestation({
    repositoryRoot: root,
    outputPath,
    attestation,
  }), /must not already exist/u);

  const canonicalRoot = temporaryDirectory('egov-r13-canonical-attestation-');
  const nested = path.join(canonicalRoot, 'nested');
  mkdirSync(nested);
  const nonCanonicalPath = `${nested}${path.sep}..${path.sep}attestation.json`;
  assert.throws(() => writeBaselineBuildAttestation({
    repositoryRoot: root,
    outputPath: nonCanonicalPath,
    attestation,
  }), /absolute canonical path/u);
});

test('supported package and protocol paths bind contract-first build and runner attestation consumption', () => {
  const rootPackage = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const protocol = readFileSync(
    new URL('../docs/04-operations/ui-ux-baseline-protocol.md', import.meta.url),
    'utf8',
  );
  assert.equal(
    rootPackage.scripts['ui-quality:baseline:build'],
    'node --test scripts/ui-quality-baseline-build-contract.test.mjs && node scripts/ui-quality-baseline-build.mjs',
  );
  assert.match(protocol, /npm run ui-quality:baseline:build --/u);
  assert.match(protocol, /--attestation-output/u);
  assert.match(protocol, /UI_BASELINE_BUILD_ATTESTATION_PATH/u);
  assert.match(protocol, /UI_BASELINE_BUILD_ATTESTATION_SHA256/u);
  assert.match(protocol, /docker image inspect/u);
});
