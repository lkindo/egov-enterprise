import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { BACKEND_LAYOUTS, hasMigrationTool, normalizeBackendLayout } from './reusable-layout.mjs';
import { presetIds } from './composition-profiles.mjs';
import { parseSourceArgs, projectRehearsalOverlay } from './generate-reusable-base-source.mjs';
import { initializeGeneratedRepository } from './reusable-source-tree.mjs';

test('backend layout defaults preserve existing generation and are independent of profile', () => {
  assert.equal(normalizeBackendLayout(), 'multi-module');
  for (const profile of presetIds()) {
    const base = ['--profile', profile, '--db-bundle', 'build/bundle'];
    assert.equal(parseSourceArgs(base).layout, 'multi-module');
    for (const layout of BACKEND_LAYOUTS) {
      const options = parseSourceArgs([...base, '--layout', layout]);
      assert.equal(options.profile, profile);
      assert.equal(options.dbBundle, 'build/bundle');
      assert.equal(options.layout, layout);
    }
  }
});

test('unsupported, missing and ambiguous layout inputs fail before any generation', () => {
  for (const value of [null, '', 'single', '../single-module', 'single-module --allow-dirty', {}]) {
    assert.throws(() => normalizeBackendLayout(value), /Unsupported backend layout/);
  }
  const base = ['--profile', 'core', '--db-bundle', 'build/bundle'];
  for (const args of [
    [...base, '--layout'], [...base, '--layout', '--allow-dirty'],
    [...base, '--layout', 'single'], [...base, '--layout', 'single-module', '--layout', 'multi-module'],
    [...base, '--output'], ['--profile', '--db-bundle', 'build/bundle'],
    [...base, '--database', 'oracle'],
    [...base, '--failure-report'], [...base, '--failure-report', '--allow-dirty'],
    [...base, '--failure-report', 'build/a.json', '--failure-report', 'build/b.json'],
  ]) assert.throws(() => parseSourceArgs(args));
  assert.equal(parseSourceArgs([...base, '--failure-report', 'build/x/failures/source.json']).failureReport, 'build/x/failures/source.json');
});

test('generated Git boundary stops parent build ignores without staging, committing or changing the producer', t => {
  const base = realpathSync(tmpdir());
  const parent = mkdtempSync(join(base, 'egov-layout-git-'));
  t.after(() => {
    const back = relative(base, realpathSync(parent));
    assert.ok(back.startsWith('egov-layout-git-') && !back.includes(sep));
    rmSync(parent, { recursive: true, force: true });
  });
  const git = (cwd, args) => spawnSync('git', args, { cwd, windowsHide: true, encoding: 'utf8' });
  assert.equal(git(parent, ['init', '--quiet']).status, 0);
  writeFileSync(join(parent, '.gitignore'), 'build/\n');
  const producerConfig = readFileSync(join(parent, '.git/config'), 'utf8');
  const output = join(parent, 'build/project');
  mkdirSync(join(output, 'frontend/src'), { recursive: true });
  mkdirSync(join(output, 'frontend/node_modules'), { recursive: true });
  writeFileSync(join(output, 'frontend/.gitignore'), '/node_modules\n/.next/\n');
  writeFileSync(join(output, 'frontend/src/page.tsx'), 'export default function Page() { return null; }\n');
  writeFileSync(join(output, 'frontend/node_modules/ignored.js'), 'ignored\n');
  assert.equal(git(output, ['check-ignore', '--quiet', 'frontend/src/page.tsx']).status, 0,
    'negative control: the producer initially hides generated source');
  initializeGeneratedRepository(output);
  assert.equal(realpathSync(git(output, ['rev-parse', '--show-toplevel']).stdout.trim()), realpathSync(output));
  assert.equal(git(output, ['check-ignore', '--quiet', 'frontend/src/page.tsx']).status, 1);
  assert.equal(git(output, ['check-ignore', '--quiet', 'frontend/node_modules/ignored.js']).status, 0);
  assert.equal(git(output, ['ls-files']).stdout, '', 'initialization must not stage source');
  assert.notEqual(git(output, ['rev-parse', '--verify', 'HEAD']).status, 0, 'initialization must not commit');
  assert.equal(git(output, ['remote']).stdout, '', 'initialization must not add a remote');
  assert.equal(readFileSync(join(parent, '.git/config'), 'utf8'), producerConfig);
  const outputConfig = readFileSync(join(output, '.git/config'), 'utf8');
  assert.throws(() => initializeGeneratedRepository(output), /새 산출물/);
  assert.equal(readFileSync(join(output, '.git/config'), 'utf8'), outputConfig);
  const producer = resolve('.');
  assert.ok(existsSync(join(producer, '.git')));
  assert.throws(() => initializeGeneratedRepository(producer), /새 산출물/);
});

test('hasMigrationTool distinguishes Phase 4 locks, vendor locks and pre-Phase-4 PostgreSQL locks', () => {
  assert.equal(hasMigrationTool({ migrationTool: false }), false);
  assert.equal(hasMigrationTool({ migrationTool: true }), true);
  assert.equal(hasMigrationTool({ profile: 'core', layout: 'multi-module' }), true);
  assert.equal(hasMigrationTool({
    profile: 'core',
    removedGates: { rules: [{ rule: 'offline-migration-tool', reason: 'ADR-0062' }] },
  }), false);
  assert.equal(hasMigrationTool({ migrationTool: true, vendorProjection: { vendor: 'oracle' } }), false);
  assert.equal(hasMigrationTool(null), false);
  assert.equal(hasMigrationTool(undefined), false);
});

test('generated Git boundary accepts an output path whose Windows drive letter case differs from Git', t => {
  // Git 은 실제 표기(D:\…)로 최상위를 돌려준다. 터미널 작업 디렉터리가 d:\… 이면 생성 마지막 단계가 경계 불일치로 실패했다.
  //   Linux 에는 드라이브 문자가 없어 같은 경로로 돌고, Windows 에서는 대소문자를 뒤집은 경로로 그 결함을 재현한다.
  const base = realpathSync(tmpdir());
  const parent = mkdtempSync(join(base, 'egov-layout-drive-'));
  t.after(() => {
    const back = relative(base, realpathSync(parent));
    assert.ok(back.startsWith('egov-layout-drive-') && !back.includes(sep));
    rmSync(parent, { recursive: true, force: true });
  });
  const output = join(parent, 'project');
  mkdirSync(output, { recursive: true });
  const flipped = output.replace(/^[A-Za-z](?=:)/, letter => (letter === letter.toUpperCase() ? letter.toLowerCase() : letter.toUpperCase()));
  if (process.platform === 'win32') assert.notEqual(flipped, output, 'negative control: the drive letter case is flipped');
  initializeGeneratedRepository(flipped);
  assert.ok(existsSync(join(output, '.git')));
});

test('the generated rehearsal overlay drops the cutover opt-in only for a V1_0 baseline bundle, in either migration layout', t => {
  const overlayFile = 'docker-compose.authz-e2e.yml';
  const overlay = readFileSync(join(resolve(import.meta.dirname, '..'), overlayFile), 'utf8').replace(/\r\n/g, '\n');
  const optIn = /^ +NURI_AUTHORIZATION_ISOLATED_CUTOVER: "true"\n +NURI_AUTHORIZATION_DISPOSABLE_DATABASE_ACK: CONFIRMED_DISPOSABLE_AUTHZ_DATABASE\n/m;
  assert.match(overlay, optIn, 'the source overlay keeps the opt-in for the V2 chain');
  const project = (migrations, source = overlay, directory = 'api-server/src/main/resources/db/migration') => {
    const output = mkdtempSync(join(tmpdir(), 'egov-rehearsal-overlay-'));
    t.after(() => rmSync(output, { recursive: true, force: true }));
    mkdirSync(join(output, directory), { recursive: true });
    for (const migration of migrations) writeFileSync(join(output, directory, migration), '');
    if (source !== null) writeFileSync(join(output, overlayFile), source);
    return output;
  };
  const projected = output => readFileSync(join(output, overlayFile), 'utf8');
  const bundle = ['V1_0__baseline.sql', 'V1_1__seed_meta_standard.sql', 'R__zz_seed_base_admin.sql'];

  const note = /^( +)# V1_0 기준선 번들은 [^\n]*target 2\.99[^\n]*\n/m;
  const optOut = /^( +)# V1_0 기준선 번들은 [^\n]*target 2\.99[^\n]*\n\1NURI_E2E_CLEANUP_EXISTING_DATA: "false"\n/m;
  // 정리가 고치는 표의 기능(게시판·설문·홍보)이 하나라도 빠지면 정리를 끄고, 모두 있으면 원본처럼 둔다.
  const full = ['board', 'comment', 'promotion', 'survey'];
  for (const directory of ['api-server/src/main/resources/db/migration', 'src/main/resources/db/migration']) {
    for (const [domains, cleanupOff] of [[[], true], [['board', 'comment'], true], [['board', 'survey'], true], [['promotion', 'survey'], true],
      [['board', 'comment', 'promotion'], true], [full, false]]) {
      const output = project(bundle, overlay, directory);
      assert.equal(projectRehearsalOverlay(output, domains), true, directory);
      const text = projected(output);
      assert.doesNotMatch(text, /NURI_AUTHORIZATION_/, directory);
      assert.equal(text.replace(cleanupOff ? optOut : note, ''), overlay.replace(optIn, ''),
        `${directory} [${domains}]: only the two opt-in lines become the note${cleanupOff ? ' and the e2e cleanup opt-out' : ''}`);
      assert.equal(/NURI_E2E_CLEANUP_EXISTING_DATA/.test(text), cleanupOff, `${directory} [${domains}]`);
    }
  }
  const crlf = project(bundle, overlay.replace(/\n/g, '\r\n'));
  assert.equal(projectRehearsalOverlay(crlf, []), true);
  assert.doesNotMatch(projected(crlf), /NURI_AUTHORIZATION_|[^\r]\n/, 'CRLF checkout keeps CRLF');
  assert.throws(() => projectRehearsalOverlay(project(bundle), undefined), /구성의 기능 목록 없이는/);

  const chain = project(['V2_0__baseline.sql', 'V2_98__expand.sql', 'V2_99__seed_explicit_operation_grants.sql']);
  assert.equal(projectRehearsalOverlay(chain, []), false);
  assert.equal(projected(chain), overlay, 'the V2 chain keeps rehearsing 2.99');
  const vendor = project(bundle, null);
  assert.equal(projectRehearsalOverlay(vendor, []), false);
  assert.equal(existsSync(join(vendor, overlayFile)), false, 'vendor outputs no longer carry the overlay');

  const undecided = project(['V2_98__expand.sql']);
  assert.throws(() => projectRehearsalOverlay(undecided, []), /권한 전환 리허설을 켤지 정하지 못했다/);
  assert.equal(projected(undecided), overlay, 'an undecided chain leaves the overlay untouched');
  const missing = overlay.replace('NURI_AUTHORIZATION_ISOLATED_CUTOVER: "true"', 'NURI_AUTHORIZATION_ISOLATED_CUTOVER: "false"');
  assert.throws(() => projectRehearsalOverlay(project(bundle, missing), []), /opt-in 두 줄을 정확히 한 번 찾지 못했다\(0회\)/);
  const doubled = overlay.replace(optIn, match => `${match}${match}`);
  assert.throws(() => projectRehearsalOverlay(project(bundle, doubled), []), /정확히 한 번 찾지 못했다\(2회\)/);

  // 함수만 시험하면 생성기가 부르지 않아도 초록이다. main 은 DB 번들을 깐 뒤, 거버넌스가 해시를 재기 전에 투영한다.
  const generator = readFileSync(join(resolve(import.meta.dirname, '..'), 'scripts/generate-reusable-base-source.mjs'), 'utf8');
  const main = generator.indexOf('async function main');
  // 줄 머리에 묶는다 — 주석으로 막은 호출(`// projectRehearsalOverlay(output, …);`)은 찾지 못해 붉다.
  const order = [/^  installDatabaseBundle\(output, dbBundle\);\r?$/m, /^  projectRehearsalOverlay\(output, composition\.resolvedDomains\);\r?$/m, /^  const governance = projectReusableGovernance\(\{/m]
    .map(call => { const found = call.exec(generator.slice(main)); return found ? main + found.index : -1; });
  assert.ok(main > 0 && order.every((index, at) => index > main && (at === 0 || order[at - 1] < index)), String(order));
});
