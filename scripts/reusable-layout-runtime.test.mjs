import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { applySingleModuleLayout } from './reusable-single-module.mjs';
import { installMultiModuleMigrationRuntime, installSingleModuleRuntime, validateGeneratedMigrationRuntime,
  validateSingleModuleRuntime, verifyGeneratedMigration, verifySingleModuleMigration } from './reusable-layout-runtime.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sourceMigrationCommand = 'run(`${gradlew} :migration-tool:compileJava :migration-tool:compileTestJava :migration-tool:test :migration-tool:bootJar jacocoMigrationCoverageVerification --no-daemon --warning-mode fail --console=plain -Dfile.encoding=UTF-8`);';
const devCommand = '`"' + '\\'.repeat(2) + '"${gradlew}' + '\\'.repeat(2) + '" :api-server:bootRun -Dfile.encoding=UTF-8" ` +';
const read = (root, file) => readFileSync(join(root, file), 'utf8');
const write = (root, file, value) => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), value); };
const json = (root, file) => JSON.parse(read(root, file));
const requiredFiles = ['package.json', 'scripts/dev.mjs', 'api-server/Dockerfile', 'scripts/verify.mjs', 'scripts/migration-verification-contract.test.mjs'];

function fixture(t, eol = '\n') {
  const base = resolve(tmpdir());
  const root = mkdtempSync(join(base, 'egov-layout-runtime-'));
  t.after(() => {
    const back = relative(base, root);
    assert.ok(back.startsWith('egov-layout-runtime-') && !back.includes(sep));
    rmSync(root, { recursive: true, force: true });
  });
  write(root, 'package.json', JSON.stringify({ scripts: {
    backend: 'node scripts/run-gradle.mjs :api-server:bootRun',
    dev: 'node --env-file-if-exists=.env scripts/dev.mjs',
    'verify:migration': 'node scripts/verify.mjs migration',
    test: 'node scripts/run-gradle.mjs --tz=Asia/Seoul test -Dfile.encoding=UTF-8',
    'test:ci': 'node scripts/run-gradle.mjs --tz=Asia/Seoul test --continue -Dfile.encoding=UTF-8',
    'test:coverage': 'node scripts/run-gradle.mjs --tz=Asia/Seoul test jacocoRootCoverageVerification --continue -Dfile.encoding=UTF-8',
  } }, null, 2));
  write(root, 'scripts/dev.mjs', [
    '// Historical example: gradlew.bat :api-server:bootRun',
    'const command =', '  ' + devCommand, '  \'"pnpm -C frontend dev"\';', '',
  ].join(eol));
  write(root, 'api-server/Dockerfile', [
    '# Historical build path: /app/api-server/build/libs/*.jar',
    'RUN ./gradlew :api-server:classes --no-daemon || true',
    'RUN set -- ./gradlew :api-server:bootJar -x test --no-daemon; \\',
    'COPY --from=builder --chown=spring:spring /app/api-server/build/libs/*.jar app.jar', '',
  ].join(eol));
  write(root, 'scripts/verify.mjs', sourceMigrationCommand + eol);
  write(root, 'scripts/migration-verification-contract.test.mjs', '// Preserved upstream contract\n');
  write(root, 'reusable-base-lock.json', JSON.stringify({ profile: 'core', layout: 'single-module', migrationTool: true }));
  return root;
}

test('adapts only active backend/Docker commands and the migration alias for LF and CRLF', t => {
  for (const eol of ['\n', '\r\n']) {
    const root = fixture(t, eol);
    const originalRunner = read(root, 'scripts/verify.mjs');
    const originalContract = read(root, 'scripts/migration-verification-contract.test.mjs');
    const result = installSingleModuleRuntime(root);
    assert.deepEqual(result.files, ['package.json', 'scripts/dev.mjs', 'api-server/Dockerfile']);
    assert.deepEqual(validateSingleModuleRuntime(root), []);
    assert.equal(json(root, 'package.json').scripts.backend, 'node scripts/run-gradle.mjs bootRun');
    assert.equal(json(root, 'package.json').scripts['verify:migration'], 'node scripts/reusable-layout-runtime.mjs --verify-migration');
    assert.equal(json(root, 'package.json').scripts.test, 'node scripts/run-gradle.mjs --tz=Asia/Seoul allTests -Dfile.encoding=UTF-8');
    assert.equal(json(root, 'package.json').scripts['test:ci'], 'node scripts/run-gradle.mjs --tz=Asia/Seoul allTests --continue -Dfile.encoding=UTF-8');
    assert.equal(json(root, 'package.json').scripts['test:coverage'], 'node scripts/run-gradle.mjs --tz=Asia/Seoul allTests jacocoRootCoverageVerification --continue -Dfile.encoding=UTF-8');
    assert.match(read(root, 'scripts/dev.mjs'), /Historical example: gradlew\.bat :api-server:bootRun/);
    assert.match(read(root, 'api-server/Dockerfile'), /# Historical build path: \/app\/api-server\/build\/libs\/\*\.jar/);
    assert.equal(read(root, 'scripts/verify.mjs'), originalRunner);
    assert.equal(read(root, 'scripts/migration-verification-contract.test.mjs'), originalContract);
    if (eol === '\r\n') assert.match(read(root, 'scripts/dev.mjs'), /\r\n/);
  }
});

test('the actual producer runtime sources satisfy the same exact projection contract', t => {
  const root = fixture(t);
  for (const file of requiredFiles) copyFileSync(join(ROOT, file), join(root, file));
  installSingleModuleRuntime(root);
  assert.deepEqual(validateSingleModuleRuntime(root), []);

  // ADR-0062: 기본 생성물(migration: false)은 verify:migration·이관 도구 없이 동작하며 Docker COPY migration-tool/ 을 제거해야 통과한다.
  const phase4 = fixture(t);
  for (const file of ['package.json', 'scripts/dev.mjs', 'api-server/Dockerfile']) copyFileSync(join(ROOT, file), join(phase4, file));
  rmSync(join(phase4, 'scripts/verify.mjs'));
  rmSync(join(phase4, 'scripts/migration-verification-contract.test.mjs'));
  const phase4Pkg = json(phase4, 'package.json');
  delete phase4Pkg.scripts['verify:migration'];
  write(phase4, 'package.json', `${JSON.stringify(phase4Pkg, null, 2)}\n`);
  write(phase4, 'reusable-base-lock.json', JSON.stringify({ profile: 'core', layout: 'single-module', migrationTool: false }));
  installSingleModuleRuntime(phase4, { migration: false });
  assert.ok(validateSingleModuleRuntime(phase4).some(error => error.includes('Docker still copies migration-tool')));
  write(phase4, 'api-server/Dockerfile', read(phase4, 'api-server/Dockerfile').replace(/^COPY migration-tool\/build\.gradle [^\n]*\r?\n/m, ''));
  assert.deepEqual(validateSingleModuleRuntime(phase4), []);
  write(phase4, 'package.json', JSON.stringify({ ...json(phase4, 'package.json'), scripts: { ...json(phase4, 'package.json').scripts, 'verify:migration': 'echo leaked' } }));
  assert.ok(validateSingleModuleRuntime(phase4).some(error => error.includes('verify:migration')));
});

test('missing files and unknown or duplicate executable targets fail before any file is changed', t => {
  const mutations = [
    ...requiredFiles.map(file => ({ label: `missing ${file}`, mutate: root => rmSync(join(root, file)) })),
    { label: 'backend drift', mutate: root => write(root, 'package.json', read(root, 'package.json').replace(':api-server:bootRun', ':other:bootRun')) },
    { label: 'migration alias drift', mutate: root => write(root, 'package.json', read(root, 'package.json').replace('scripts/verify.mjs migration', 'scripts/verify.mjs full')) },
    ...['test', 'test:ci', 'test:coverage'].map(alias => ({ label: `${alias} drift`, mutate: root => {
      const pkg = json(root, 'package.json');
      pkg.scripts[alias] = 'node scripts/run-gradle.mjs test';
      write(root, 'package.json', JSON.stringify(pkg));
    } })),
    { label: 'duplicate dev command', mutate: root => write(root, 'scripts/dev.mjs', read(root, 'scripts/dev.mjs') + devCommand + '\n') },
    { label: 'existing root dev command', mutate: root => write(root, 'scripts/dev.mjs', read(root, 'scripts/dev.mjs') + devCommand.replace(':api-server:bootRun', 'bootRun') + '\n') },
    { label: 'dev command only in comment', mutate: root => write(root, 'scripts/dev.mjs', `/*\n${devCommand}\n*/\n`) },
    { label: 'changed dev argument', mutate: root => write(root, 'scripts/dev.mjs', read(root, 'scripts/dev.mjs').replace('-Dfile.encoding=UTF-8', '-Dfile.encoding=ASCII')) },
    ...[':api-server:bootJar', 'bootJar'].flatMap(task => [
      'RUN set -- ./gradlew ' + task + ' -x test --no-daemon; \\',
      'RUN ./gradlew ' + task + ' -x test --no-daemon',
    ].map(line => ({ label: line, mutate: root => write(root, 'api-server/Dockerfile', read(root, 'api-server/Dockerfile') + line + '\n') }))),
    { label: 'unknown Docker task', mutate: root => write(root, 'api-server/Dockerfile', read(root, 'api-server/Dockerfile') + 'RUN ./gradlew :foundation:test\n') },
    { label: 'jar path drift', mutate: root => write(root, 'api-server/Dockerfile', read(root, 'api-server/Dockerfile').replace(' app.jar', ' other.jar')) },
    { label: 'migration source drift', mutate: root => write(root, 'scripts/verify.mjs', sourceMigrationCommand.replace(':migration-tool:test', ':migration-tool:bootRun')) },
  ];
  for (const { label, mutate } of mutations) {
    const root = fixture(t);
    mutate(root);
    const before = new Map(requiredFiles.flatMap(file => {
      try { return [[file, read(root, file)]]; } catch { return []; }
    }));
    assert.throws(() => installSingleModuleRuntime(root), undefined, label);
    for (const [file, source] of before) assert.equal(read(root, file), source, `${label}: ${file}`);
  }
});

test('runtime validator rejects wrong layout, alias drift, missing commands and module task reintroduction', t => {
  const changes = [
    ['reusable-base-lock.json', source => source.replace('single-module', 'multi-module')],
    ['package.json', source => source.replace('run-gradle.mjs bootRun', 'run-gradle.mjs :api-server:bootRun')],
    ['package.json', source => source.replace('scripts/reusable-layout-runtime.mjs --verify-migration', 'scripts/verify.mjs migration')],
    ['package.json', source => source.replace('allTests -D', 'test -D')],
    ['package.json', source => source.replace('allTests --continue', 'test --continue')],
    ['package.json', source => source.replace('allTests jacocoRootCoverageVerification', 'test jacocoRootCoverageVerification')],
    ['scripts/dev.mjs', source => source.replace('" bootRun -D', '" :api-server:bootRun -D')],
    ['api-server/Dockerfile', source => source.replace('/app/build/libs/app.jar', '/app/api-server/build/libs/*.jar')],
    ['api-server/Dockerfile', source => source + 'RUN ./gradlew :migration-tool:bootRun\n'],
    ['api-server/Dockerfile', source => source + 'RUN ./gradlew bootJar -x test --no-daemon\n'],
  ];
  for (const [file, mutate] of changes) {
    const root = fixture(t);
    installSingleModuleRuntime(root);
    const original = read(root, file);
    const changed = mutate(original);
    assert.notEqual(changed, original);
    write(root, file, changed);
    assert.ok(validateSingleModuleRuntime(root).length, file);
  }
});

test('migration verification runs only fixed isolated root tasks for legacy locks and refuses Phase 4 products', t => {
  const root = fixture(t);
  for (const file of ['build.gradle', 'settings.gradle', ...['foundation', 'business-core', 'business-app', 'api-server', 'migration-tool'].map(module => `${module}/build.gradle`)]) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    copyFileSync(join(ROOT, file), join(root, file));
  }
  applySingleModuleLayout(root);
  installSingleModuleRuntime(root);
  const observed = [];
  verifySingleModuleMigration({ root, run: (args, cwd) => observed.push({ args, cwd }) });
  assert.deepEqual(observed, [{ cwd: root, args: [
    'compileMigrationJava', 'compileMigrationTestJava', 'migrationTest', 'migrationBootJar',
    '--no-daemon', '--warning-mode', 'fail', '--console=plain', '-Dfile.encoding=UTF-8',
  ] }]);
  assert.deepEqual(validateGeneratedMigrationRuntime(root), []);
  const generic = [];
  verifyGeneratedMigration({ root, run: (args, cwd) => generic.push({ args, cwd }) });
  assert.deepEqual(generic, observed);
  assert.throws(() => verifySingleModuleMigration({ root, run: () => { throw new Error('deliberate Gradle failure'); } }), /deliberate Gradle failure/);
  write(root, 'settings.gradle', read(root, 'settings.gradle') + "include 'migration-tool'\n");
  assert.throws(() => verifySingleModuleMigration({ root, run: () => assert.fail('invalid layout must not launch Gradle') }), /one project/);
  write(root, 'reusable-base-lock.json', JSON.stringify({ profile: 'core', layout: 'multi-module', migrationTool: true }));
  assert.throws(() => verifySingleModuleMigration({ root, run: () => assert.fail('invalid lock must not launch Gradle') }), /single-module product lock/);
});

test('multi-module migration validation enforces ADR-0062 absence by default and preserves explicit legacy locks', t => {
  const cleanMulti = fixture(t);
  write(cleanMulti, 'reusable-base-lock.json', JSON.stringify({ profile: 'core', layout: 'multi-module', migrationTool: false }));
  write(cleanMulti, 'settings.gradle', "rootProject.name = 'fixture'\ninclude 'foundation'\n");
  const cleanPkg = json(cleanMulti, 'package.json');
  delete cleanPkg.scripts['verify:migration'];
  write(cleanMulti, 'package.json', JSON.stringify(cleanPkg));
  assert.deepEqual(validateGeneratedMigrationRuntime(cleanMulti), []);
  assert.throws(() => verifyGeneratedMigration({ root: cleanMulti, run: () => assert.fail('ADR-0062 artifact must not launch Gradle') }), /ADR-0062/);

  write(cleanMulti, 'settings.gradle', "rootProject.name = 'fixture'\ninclude 'migration-tool'\n");
  assert.ok(validateGeneratedMigrationRuntime(cleanMulti).some(err => err.includes('includes the migration tool')));
  write(cleanMulti, 'settings.gradle', "rootProject.name = 'fixture'\ninclude 'foundation'\n");
  write(cleanMulti, 'api-server/Dockerfile', read(cleanMulti, 'api-server/Dockerfile') + 'COPY migration-tool/build.gradle /app/migration-tool/\n');
  assert.ok(validateGeneratedMigrationRuntime(cleanMulti).some(err => err.includes('Dockerfile still copies migration-tool')));

  const root = fixture(t);
  write(root, 'reusable-base-lock.json', JSON.stringify({ profile: 'collaboration', layout: 'multi-module' }));
  write(root, 'settings.gradle', "rootProject.name = 'fixture'\ninclude 'migration-tool'\n");
  write(root, 'migration-tool/build.gradle', 'dependencies { implementation libs.postgresql }\n');
  const before = json(root, 'package.json');
  const result = installMultiModuleMigrationRuntime(root);
  assert.deepEqual(result.files, ['package.json']);
  const after = json(root, 'package.json');
  assert.deepEqual(after, { ...before, scripts: { ...before.scripts,
    'verify:migration': 'node scripts/reusable-layout-runtime.mjs --verify-migration' } });
  assert.deepEqual(validateGeneratedMigrationRuntime(root), []);
  const calls = [];
  verifyGeneratedMigration({ root, run: (args, cwd) => calls.push({ args, cwd }) });
  assert.deepEqual(calls, [{ cwd: root, args: [
    ':migration-tool:compileJava', ':migration-tool:compileTestJava', ':migration-tool:test', ':migration-tool:bootJar',
    '--no-daemon', '--warning-mode', 'fail', '--console=plain', '-Dfile.encoding=UTF-8',
  ] }]);
  write(root, 'reusable-base-lock.json', JSON.stringify({ profile: 'collaboration', migrationTool: true }));
  assert.deepEqual(validateGeneratedMigrationRuntime(root), []);
  assert.throws(() => verifyGeneratedMigration({ root, run: () => { throw new Error('deliberate module test failure'); } }), /module test failure/);
  assert.throws(() => installMultiModuleMigrationRuntime(root), /unexpected package verify:migration/);
});

test('generated migration dispatch rejects unknown locks, inactive module includes and online dependencies', t => {
  const mutations = [
    ['reusable-base-lock.json', JSON.stringify({ profile: 'core', layout: 'unknown', migrationTool: true })],
    ['reusable-base-lock.json', JSON.stringify({ profile: 'unknown', layout: 'multi-module', migrationTool: true })],
    ['settings.gradle', "// include 'migration-tool'\n"],
    ['settings.gradle', "include 'migration-tool'\ninclude 'migration-tool'\n"],
    ['migration-tool/build.gradle', "dependencies { implementation project(':foundation') }\n"],
    ['package.json', JSON.stringify({ scripts: { 'verify:migration': 'node scripts/verify.mjs migration' } })],
  ];
  for (const [file, value] of mutations) {
    const root = fixture(t);
    write(root, 'reusable-base-lock.json', JSON.stringify({ profile: 'core', layout: 'multi-module', migrationTool: true }));
    write(root, 'settings.gradle', "include 'migration-tool'\n");
    write(root, 'migration-tool/build.gradle', 'dependencies {}\n');
    installMultiModuleMigrationRuntime(root);
    write(root, file, value);
    assert.ok(validateGeneratedMigrationRuntime(root).length, file);
    assert.throws(() => verifyGeneratedMigration({ root, run: () => assert.fail('invalid migration scope must not execute') }));
  }
});

test('installer refuses the producer tree; importing is silent and unknown CLI options fail', () => {
  assert.throws(() => installSingleModuleRuntime(ROOT), /source repository/);
  const helper = join(ROOT, 'scripts/reusable-layout-runtime.mjs');
  const imported = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(helper).href)});`], { encoding: 'utf8' });
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(imported.stdout, '');
  assert.equal(imported.stderr, '');
  const rejected = spawnSync(process.execPath, [helper, '--load'], { encoding: 'utf8' });
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /usage: --verify-migration/);
});

test('installer refuses its own source tree even when the Windows drive letter case differs', async t => {
  // realpathSync 는 드라이브 문자를 받은 그대로 둬, 대소문자만 다른 원본 경로를 다른 경로로 보고 덮어썼다.
  //   실제 원본을 건드리지 않도록 임시 원본(모듈 사본 + package.json)에서 시험한다.
  const base = realpathSync(tmpdir());
  const source = mkdtempSync(join(base, 'egov-runtime-drive-'));
  t.after(() => {
    const back = relative(base, realpathSync(source));
    assert.ok(back.startsWith('egov-runtime-drive-') && !back.includes(sep));
    rmSync(source, { recursive: true, force: true });
  });
  mkdirSync(join(source, 'scripts'));
  for (const file of ['reusable-layout.mjs', 'reusable-layout-runtime.mjs', 'reusable-single-module.mjs', 'composition-profiles.mjs']) {
    copyFileSync(join(ROOT, 'scripts', file), join(source, 'scripts', file));
  }
  const pkg = `${JSON.stringify({ scripts: { 'verify:migration': 'node scripts/verify.mjs migration', backend: 'node scripts/run-gradle.mjs :api-server:bootRun' } }, null, 2)}\n`;
  writeFileSync(join(source, 'package.json'), pkg);
  const copy = await import(pathToFileURL(join(source, 'scripts', 'reusable-layout-runtime.mjs')).href);
  const flipped = source.replace(/^[A-Za-z](?=:)/, letter => (letter === letter.toUpperCase() ? letter.toLowerCase() : letter.toUpperCase()));
  if (process.platform === 'win32') assert.notEqual(flipped, source, 'negative control: the drive letter case is flipped');
  assert.throws(() => copy.installMultiModuleMigrationRuntime(flipped), /source repository/);
  assert.throws(() => copy.installSingleModuleRuntime(flipped), /source repository/);
  assert.equal(readFileSync(join(source, 'package.json'), 'utf8'), pkg, 'the source package must stay untouched');
});
