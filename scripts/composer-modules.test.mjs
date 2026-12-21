/*
 * 매니페스트 v2(config/modules) 계약(11단계 C1·C2·C7).
 *
 * 1. config/modules 는 기능 소유의 유일한 원천이다(C7 전환). 실제 파일이 스키마(_schema.json, ajv)와 맞고, 걷은 v1 소유 선언
 *    (RETIRED_OWNERSHIP_DECLARATION)이 되살아나면 모든 읽는 자리가 '옛 소유 선언이 남아 있다' 로 멈춘다. 스키마 검사는 로더 밖
 *    (composer-modules-schema.mjs)에 있다 — 로더는 생성기 import 폐포에 들어가 Node 내장 모듈만 쓴다.
 * 2. 파일 사이 대조·소스 대조가 선언 오류를 이유와 함께 거부한다.
 * 3. 출처 해시(modulesHash)는 화면 문구·미배정 권한 안내를 빼고 계산한다 — 문구만 고치면 카탈로그 해시가 그대로다.
 * 4. 시작 구성은 필수 의존 폐포에 닫힌 이름 붙은 기능 목록이고, 게이트 기대치는 기능 파일의 게이트 소유에서 계산한 목록과 같다.
 * 5. 생성물 표지(presets.json 의 active)는 생성기 투영 구조와 함께만 인정한다.
 * 6. 생성물에서는 lock 이 적은 뺀 기능만 가리키는 행을 덜고 적재하며, 원본 마이그레이션 근거는 생성물 마이그레이션에서 찾는다.
 */
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after } from 'node:test';
import { buildProjectComposerCatalog, loadProjectComposerCatalog } from './project-composer-catalog.mjs';
import { GENERATED_LOCK, MODULES_DIRECTORY, RETIRED_OWNERSHIP_DECLARATION, derivedRemovedGates, detectGeneratedComposition,
  loadComposerModules, projectComposerModuleFiles, readComposerModuleFiles } from './composer-modules.mjs';
import { validateComposerModuleSchema } from './composer-modules-schema.mjs';
import { VENDOR_LEDGER_PATH } from './project-composer-vendors.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const loadedCatalog = loadProjectComposerCatalog(ROOT);
const modules = loadComposerModules(ROOT);

/**
 * 카탈로그가 읽는 저장소 사실과 config/modules 만 담은 트리. 시험끼리 한 트리를 쓰고 기능 파일을 고친 시험은 원본으로 되돌린다
 * (복사 비용이 커서다).
 */
let shared;
function modulesFixture() {
  if (shared) return shared;
  const base = resolve(tmpdir());
  const root = mkdtempSync(join(base, 'egov-composer-modules-'));
  const copy = path => { mkdirSync(dirname(join(root, path)), { recursive: true }); cpSync(join(ROOT, path), join(root, path), { recursive: true }); };
  for (const path of [MODULES_DIRECTORY, 'config/governance/permission-catalog.json', 'config/project-composer-menus.json', VENDOR_LEDGER_PATH]) copy(path);
  for (const module of ['foundation', 'business-core', 'business-app', 'api-server']) copy(`${module}/src/main/java`);
  const { declarations } = modules;
  for (const path of loadedCatalog.frontendRules.map(rule => rule.path)) copy(`frontend/${path}`);
  copy('frontend/src/extensions');
  for (const file of new Set([...declarations.integrates.flatMap(edge => edge.anchors ?? []).map(anchor => anchor.path),
    ...declarations.uiDependencies.map(edge => edge.evidence), ...[...declarations.requiredForeignKeys, ...declarations.optionalForeignKeys].map(fk => fk.evidence),
    ...[...declarations.supportFiles().values()].flat()])) copy(file);
  shared = root;
  return root;
}
after(() => {
  if (!shared) return;
  const child = relative(resolve(tmpdir()), shared);
  assert.ok(child.startsWith('egov-composer-modules-') && !child.includes(sep));
  rmSync(shared, { recursive: true, force: true });
});
const restoreModule = (root, name) => writeFileSync(join(root, MODULES_DIRECTORY, name), readFileSync(join(ROOT, MODULES_DIRECTORY, name), 'utf8'));

const editModule = (root, name, edit) => {
  const path = join(root, MODULES_DIRECTORY, name);
  const value = JSON.parse(readFileSync(path, 'utf8'));
  edit(value);
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
};

test('config/modules matches its schema and the catalog reads it alone', () => {
  // 로더는 스키마를 보지 않으므로 실제 파일의 스키마 검사는 여기서 한다.
  assert.equal(validateComposerModuleSchema(ROOT), Object.keys(readComposerModuleFiles(ROOT)).length);
  assert.equal(Object.keys(modules.files).length, loadedCatalog.capabilities.length + 2, 'one file per feature plus core.json and presets.json');
  assert.deepEqual(Object.keys(modules.declarations.features).sort(), loadedCatalog.capabilities.map(row => row.id));
  // 카탈로그의 출처는 기능 파일과 권한 원장·소스뿐이다(v1 manifest 출처를 C7 에서 걷었다).
  assert.deepEqual(Object.keys(loadedCatalog.provenance).sort(), ['modules', 'modulesHash', 'permissions', 'permissionsHash', 'sourceInventoryHash']);
  // 시작 구성의 프런트 제거 경로는 카탈로그에 없다 — 해석기가 직접 선택과 같은 규칙으로 계산한다(11단계 C2). 카탈로그에 pack 어휘가
  // 돌아오지 않는지는 retired-pack-vocabulary.test.mjs 의 표가 본다.
  assert.ok(loadedCatalog.presets.every(row => !Object.hasOwn(row, 'frontendRemovePaths')));
  // 같은 기능 파일만 있는 트리에서도 같은 카탈로그가 나온다 — 저장소의 다른 선언 파일에 기대지 않는다.
  const root = modulesFixture();
  assert.equal(buildProjectComposerCatalog(root, loadComposerModules(root).declarations).catalogHash, loadedCatalog.catalogHash);
});

/*
 * [11단계 C7] 걷은 v1 소유 선언이 되살아나면 아무 소비자도 읽지 않는 두 번째 소유 선언이 조용히 낡아 간다. 로더·카탈로그·생성물 표지
 * 판정이 모두 읽기 전에 멈춘다(생산 코드의 다른 참조는 project-composer-source.test.mjs 의 grep 계약이 막는다).
 */
test('a restored old ownership declaration stops the loader, the catalog and the generated-product marker', () => {
  const root = modulesFixture();
  const retired = join(root, RETIRED_OWNERSHIP_DECLARATION);
  mkdirSync(dirname(retired), { recursive: true });
  writeFileSync(retired, '{}\n');
  try {
    for (const read of [() => readComposerModuleFiles(root), () => loadComposerModules(root), () => loadProjectComposerCatalog(root),
      () => detectGeneratedComposition(root)]) {
      assert.throws(read, /old ownership declaration remains: config\/reusable-base-profiles\.json/);
    }
  } finally {
    rmSync(retired, { force: true });
  }
  assert.doesNotThrow(() => loadComposerModules(root));
});

test('a preset that is not closed under requires is a catalog defect, not something the resolver widens', () => {
  const root = modulesFixture();
  // 시작 구성도 직접 선택과 같은 간선을 따른다(해석기 단일화). 닫히지 않은 목록은 적재 때 거부한다.
  editModule(root, 'presets.json', value => {
    const core = value.presets.find(row => row.id === 'core');
    core.domains = ['scrap'];
    core.expected.gates = core.expected.gates.filter(gate => !gate.file.endsWith('/ScrapUpdateUniqueIntegrityIntegrationTest.java'));
  });
  try {
    assert.throws(() => buildProjectComposerCatalog(root, loadComposerModules(root).declarations),
      /preset is not closed under requires: core \(scrap -> board, comment\)/);
  } finally {
    restoreModule(root, 'presets.json');
  }
});

test('preset gate expectations equal the gates derived from feature gate ownership', () => {
  // 시작 구성의 게이트 기대치는 기능 파일의 게이트 소유에서 계산한 목록과 정확히 같다(직접 선택 승인과 같은 규칙).
  for (const preset of modules.declarations.presets) {
    assert.deepEqual(modules.extras.presetExpectations[preset.id].gates.map(row => row.file).sort(), derivedRemovedGates(modules.extras, preset.domains), preset.id);
  }
});

test('the original refuses a gate that the preset expectation would count twice', () => {
  // RBAC 행렬 시험은 rbacMatrix 규칙으로 따로 계산된다. 일반 게이트 소유에도 적으면 계산한 목록에 두 번 들어가는데, 원본은 기대치와 배열 전체를 대조해 거부한다.
  const root = modulesFixture();
  editModule(root, 'survey.json', value => { value.owns.gates.push({ file: modules.extras.rbac.file, alsoRequires: [] }); });
  try {
    assert.throws(() => loadComposerModules(root), new RegExp(`expected gates differ from gate ownership \\(missing: -; stale: -; derived twice: ${modules.extras.rbac.file.replaceAll('.', '\\.')}\\)`));
  } finally {
    restoreModule(root, 'survey.json');
  }
});

test('a preset kept out of pull requests must state that main verifies both layouts', () => {
  // ci.pr 이 null 이면 PR 에서 빼고 main·T2 에서만 돈다. 그때 main 을 적지 않거나 한 레이아웃으로 줄이면 스키마가 거부한다 —
  // 'PR 에서 뺀다' 가 'CI 에서 뺀다' 로 바뀌지 않게 한다. 분류기도 같은 규칙을 따로 검사한다(ci-change-scope.test.mjs).
  const root = modulesFixture();
  const surveyCi = ci => editModule(root, 'presets.json', value => { value.presets.find(row => row.id === 'survey').ci = ci; });
  const index = modules.declarations.presets.findIndex(row => row.id === 'survey');
  try {
    assert.deepEqual(modules.files['presets.json'].presets[index].ci, { pr: null, main: ['multi-module', 'single-module'] });
    surveyCi({ pr: null });
    assert.throws(() => validateComposerModuleSchema(root),
      new RegExp(`presets\\.json does not match _schema\\.json: .*/presets/${index}/ci must have required property 'main'`));
    surveyCi({ pr: null, main: ['single-module'] });
    assert.throws(() => validateComposerModuleSchema(root), new RegExp(`/presets/${index}/ci/main must NOT have fewer than 2 items`));
    surveyCi({ pr: null, main: ['single-module', 'single-module'] });
    assert.throws(() => validateComposerModuleSchema(root), new RegExp(`/presets/${index}/ci/main must NOT have duplicate items`));
    // 대조군: PR 레이아웃을 하나 고른 구성은 main 을 적지 않아도 된다(main 은 늘 두 레이아웃이다).
    surveyCi({ pr: 'single-module' });
    assert.equal(validateComposerModuleSchema(root), Object.keys(modules.files).length);
  } finally {
    restoreModule(root, 'presets.json');
  }
});

test('copy in config/modules stays outside the catalog hash, while a user sentence is inside it', () => {
  // 화면 문구·미배정 권한 안내는 v1 에서도 해시 밖이었다. 출처 해시가 기능 파일 전체를 덮으면 문구만 고쳐도
  // 카탈로그 해시·모든 구성 해시와 로컬 DB 번들 lock 이 바뀐다. 카탈로그 본문에 문구 문자열이 없다는 것만으로는 이를 보지 못한다.
  const root = modulesFixture();
  const hashOf = () => buildProjectComposerCatalog(root, loadComposerModules(root).declarations).catalogHash;
  const before = hashOf();
  const edited = ['mail.json', 'core.json', 'presets.json', 'board.json', 'help.json'];
  try {
    editModule(root, 'mail.json', value => { value.presentation.summary = '메일 보내기'; });
    editModule(root, 'core.json', value => { value.presentation.areas[0].label = '소통'; });
    editModule(root, 'presets.json', value => {
      const preset = value.presets.find(row => row.id === 'collaboration');
      preset.label = '협업';
      preset.description = '바꾼 설명';
      // CI 범위(PR 레이아웃, ADR-0027)도 생성 결과를 바꾸지 않는다(11단계 C5).
      preset.ci = { pr: 'single-module' };
    });
    editModule(root, 'board.json', value => { value.unassignedPermissions[0].effect = '바꾼 안내입니다.'; });
    assert.equal(hashOf(), before, 'copy edits changed the catalog hash');
    // 대조군: 사용자 문장은 카탈로그 본문(requires.userReason)이라 해시가 바뀐다.
    editModule(root, 'help.json', value => { value.requires.find(row => row.to === 'board').userReason = '바꾼 사유입니다.'; });
    assert.notEqual(hashOf(), before, 'a user sentence edit must change the catalog hash');
  } finally {
    for (const name of edited) restoreModule(root, name);
  }
});

test('promoting a vendor in the ledger leaves the catalog hash alone', () => {
  // 원장이 해시에 들어가면 벤더 승격이 PostgreSQL 구성의 식별값과 로컬 DB 번들 lock 까지 바꾼다.
  const root = modulesFixture();
  const hashOf = () => buildProjectComposerCatalog(root, loadComposerModules(root).declarations).catalogHash;
  const before = hashOf();
  const ledgerFile = join(root, VENDOR_LEDGER_PATH);
  const original = readFileSync(ledgerFile, 'utf8');
  try {
    const ledger = JSON.parse(original);
    // 전부 올린다. Oracle 만 올리면 Oracle 승격 뒤에 이 시험은 아무것도 바꾸지 않는다.
    for (const vendor of ledger.vendors) { vendor.status = 'certified'; delete vendor.reason; }
    writeFileSync(ledgerFile, JSON.stringify(ledger));
    assert.equal(hashOf(), before, 'the vendor ledger changed the catalog hash');
  } finally {
    writeFileSync(ledgerFile, original);
  }
});

test('the schema, cross-file checks and source checks refuse a broken feature file with its reason', () => {
  const root = modulesFixture();
  const restore = name => restoreModule(root, name);
  // 스키마: 모르는 키.
  editModule(root, 'board.json', value => { value.owns.bogus = []; });
  assert.throws(() => validateComposerModuleSchema(root), /board\.json does not match _schema\.json: \/owns must NOT have additional properties \(bogus\)/);
  restore('board.json');
  assert.equal(validateComposerModuleSchema(root), Object.keys(modules.files).length);
  // 파일 사이: 같은 테이블을 두 기능이 소유.
  editModule(root, 'comment.json', value => { value.owns.tables.push('tb_bbs_item'); });
  assert.throws(() => loadComposerModules(root), /duplicate table owner: tb_bbs_item \(board, comment\)/);
  restore('comment.json');
  // 소스 대조: 엔티티가 매핑하는 테이블을 선언에서 빼면 거부한다.
  editModule(root, 'board.json', value => { value.owns.tables = value.owns.tables.filter(table => table !== 'tb_bbs_item'); });
  assert.throws(() => buildProjectComposerCatalog(root, loadComposerModules(root).declarations), /entity table absent from module: board\/tb_bbs_item/);
  restore('board.json');
  // 소스 대조: 계산된 간선(도움말 → 게시판 화면 의존)에 사용자 문장이 없으면 거부한다.
  editModule(root, 'help.json', value => { value.requires = value.requires.filter(row => row.to !== 'board'); });
  assert.throws(() => buildProjectComposerCatalog(root, loadComposerModules(root).declarations), /requires edge lacks a user reason: help>board/);
  restore('help.json');
  // 파일 안: 같은 대상의 행이 둘이면 뒤 행이 앞 행을 조용히 덮으므로 거부한다.
  editModule(root, 'help.json', value => { value.requires.push({ ...value.requires.find(row => row.to === 'board'), userReason: '다른 사유입니다.' }); });
  assert.throws(() => loadComposerModules(root), /help\.json requires names a feature twice: board/);
  restore('help.json');
  editModule(root, 'help.json', value => { value.dependsOn.push({ ...value.dependsOn.find(edge => edge.to === 'board') }); });
  assert.throws(() => loadComposerModules(root), /help\.json dependsOn names a feature twice: board \(ui-import\)/);
  restore('help.json');
  // 소스 대조: 한 화면 경로를 두 기능이 소유하면 한쪽만 고른 구성이 그 경로를 남기면서 지운다.
  editModule(root, 'mail.json', value => { value.owns.frontend.push('src/app/note'); });
  assert.throws(() => buildProjectComposerCatalog(root, loadComposerModules(root).declarations), /duplicate frontend path owner: src\/app\/note \(mail, note\)/);
  restore('mail.json');
  // 시작 구성 기대치: 게이트 소유가 바뀌었는데 기대치가 그대로면 거부한다.
  editModule(root, 'presets.json', value => { value.presets.find(row => row.id === 'core').expected.gates.pop(); });
  assert.throws(() => loadComposerModules(root), /preset core expected gates differ from gate ownership \(missing: [^;]+; stale: -\)/);
  restore('presets.json');
  // 파일 이름은 기능 id 다.
  editModule(root, 'showcase.json', value => { value.id = 'guide'; });
  assert.throws(() => loadComposerModules(root), /file name differs from its feature id: showcase\.json \(guide\)/);
  // 깨진 JSON 도 선언 오류다(런타임 결함 SyntaxError 로 새지 않는다).
  writeFileSync(join(root, MODULES_DIRECTORY, 'showcase.json'), '{');
  assert.throws(() => loadComposerModules(root), error => error.constructor === Error && /showcase\.json is not valid JSON/.test(error.message));
  restore('showcase.json');
  assert.equal(buildProjectComposerCatalog(root, loadComposerModules(root).declarations).capabilities.length, loadedCatalog.capabilities.length);
});

// 11단계 C5: 생성물 표지는 presets.json 의 active 다. 하네스·원장 계약·권한 생성기가 이 판정을 쓴다.
test('the generated-product marker needs the generator structure and cannot be spoofed by one field', (t) => {
  const base = mkdtempSync(join(resolve(tmpdir()), 'egov-composer-marker-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const tree = (name, files, { lock = false } = {}) => {
    const root = join(base, name);
    mkdirSync(join(root, MODULES_DIRECTORY), { recursive: true });
    for (const [file, value] of Object.entries(files)) writeFileSync(join(root, MODULES_DIRECTORY, file), JSON.stringify(value));
    if (lock) writeFileSync(join(root, GENERATED_LOCK), '{}');
    return root;
  };
  const presets = JSON.parse(readFileSync(join(ROOT, MODULES_DIRECTORY, 'presets.json'), 'utf8'));
  const survey = JSON.parse(readFileSync(join(ROOT, MODULES_DIRECTORY, 'survey.json'), 'utf8'));
  const collaboration = presets.presets.find(preset => preset.id === 'collaboration');
  // 원본: 표지가 없다.
  assert.deepEqual(detectGeneratedComposition(ROOT), { projection: false });
  // 생성물: 활성 구성 하나와 그 구성의 기능 파일만 있다.
  const generated = tree('generated', { 'presets.json': { schemaVersion: 2, active: 'custom', presets: [{ id: 'custom', domains: ['survey'] }] },
    'survey.json': survey }, { lock: true });
  assert.deepEqual(detectGeneratedComposition(generated), { projection: true, profile: 'custom', domains: ['survey'] });
  // 원본 presets.json 에 표지만 넣으면 구조가 아니다(시작 구성이 셋이다).
  assert.throws(() => detectGeneratedComposition(tree('spoofed', { 'presets.json': { ...presets, active: 'core' } })),
    /active='core' 인데 생성기 투영 구조가 아니다/);
  // 구성 밖 기능 파일이 남거나 구성의 기능 파일이 없어도 구조가 아니다.
  assert.throws(() => detectGeneratedComposition(tree('extra', { 'presets.json': { schemaVersion: 2, active: 'core',
    presets: [presets.presets.find(preset => preset.id === 'core')] }, 'survey.json': survey })), /생성기 투영 구조가 아니다/);
  assert.throws(() => detectGeneratedComposition(tree('missing', { 'presets.json': { schemaVersion: 2, active: 'collaboration',
    presets: [collaboration] } })), /생성기 투영 구조가 아니다/);
  // lock 이 있는 생성물에 표지가 없으면 원본으로 보지 않는다. presets.json 이 없으면 판정하지 못한다.
  assert.throws(() => detectGeneratedComposition(tree('unmarked', { 'presets.json': presets }, { lock: true })),
    /reusable-base-lock\.json 이 있는 생성물인데 config\/modules\/presets\.json 에 활성 구성 표지\(active\)가 없다/);
  assert.throws(() => detectGeneratedComposition(tree('absent', {}, { lock: true })), /ENOENT/);
});

/*
 * 생성물 범위. 생성물의 config/modules 는 구성의 기능 파일만 원본 그대로 싣고(projectComposerModuleFiles) 생성기 lock 이 뺀 기능을 적는다.
 * 뺀 기능만 가리키는 행(연동·등록 전용 연결·게이트 함께 요구·선택 외래 키·공유 테이블 소비자·화면 공동 소유)은 정규형에서 덜고, 모르는
 * 이름·소유 중복·계산한 게이트가 기대치에 없는 시작 구성은 원본과 같이 거부한다. 판정에 lock 이 필요하므로 lock 없이 표지만 있으면 멈춘다.
 */
test('a generated tree loads its projected declarations and still refuses declaration errors', (t) => {
  const base = mkdtempSync(join(resolve(tmpdir()), 'egov-composer-projection-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const features = Object.keys(modules.declarations.features);
  const presets = modules.files['presets.json'].presets;
  const excludedFrom = preset => features.filter(feature => !preset.domains.includes(feature)).sort();
  const project = (preset, lock = { java: { excludedDomains: excludedFrom(preset) } }) => {
    const root = join(base, preset.id);
    rmSync(root, { recursive: true, force: true });
    mkdirSync(join(root, MODULES_DIRECTORY), { recursive: true });
    cpSync(join(ROOT, MODULES_DIRECTORY, '_schema.json'), join(root, MODULES_DIRECTORY, '_schema.json'));
    for (const [name, value] of Object.entries(projectComposerModuleFiles(modules.files, { resolvedDomains: preset.domains }, preset))) {
      writeFileSync(join(root, MODULES_DIRECTORY, name), JSON.stringify(value));
    }
    if (lock) writeFileSync(join(root, GENERATED_LOCK), JSON.stringify(lock));
    return root;
  };
  for (const preset of presets) {
    const { declarations } = loadComposerModules(project(preset));
    assert.deepEqual(declarations.projection, { profile: preset.id, excluded: excludedFrom(preset), orphanedContributions: [] }, preset.id);
    const present = new Set(preset.domains);
    for (const row of [...declarations.integrates, ...declarations.registrationOnlyEvents, ...declarations.registrationOnlyPorts]) {
      assert.ok(present.has(row.to), `${preset.id}: ${row.from} -> ${row.to}`);
    }
    for (const fk of [...declarations.requiredForeignKeys, ...declarations.optionalForeignKeys]) assert.ok(present.has(fk.targetDomain), `${preset.id}: ${fk.name}`);
    for (const row of [...declarations.sharedTables.map(shared => shared.consumers), ...declarations.jointFrontend.map(rule => rule.domains)]) {
      assert.ok(row.every(domain => present.has(domain)), `${preset.id}: ${row.join(', ')}`);
    }
  }
  // 원본은 생성물 범위가 아니다.
  assert.equal(modules.declarations.projection, null);

  // 결재 시작 구성: 결재 기능 파일의 게이트 하나가 뺀 알림 기능을 함께 요구하고, 연동 셋이 뺀 기능을 가리킨다.
  const approval = presets.find(preset => preset.id === 'approval');
  const root = project(approval);
  const edit = (name, change) => {
    const path = join(root, MODULES_DIRECTORY, name);
    const value = JSON.parse(readFileSync(path, 'utf8'));
    change(value);
    writeFileSync(path, JSON.stringify(value));
  };
  assert.deepEqual(loadComposerModules(root).declarations.integrates.filter(row => row.from === 'informalsanction'), []);
  // 덮던 연동이 모두 빠진 슬롯 기여는 생성기가 lock 의 frontend.orphanedContributions 에 적은 것을 읽는다(경로가 아닌 값은 버려 분류를 덜 면제하는 쪽으로 간다).
  const orphanedContributions = ['frontend/src/extensions/b/x.ts', 'frontend/src/extensions/a/x.ts', 7, 'frontend/src/extensions/a/x.ts'];
  assert.deepEqual(loadComposerModules(project(approval, { java: { excludedDomains: excludedFrom(approval) }, frontend: { orphanedContributions } })).declarations.projection
    .orphanedContributions, ['frontend/src/extensions/a/x.ts', 'frontend/src/extensions/b/x.ts']);
  project(approval);
  // lock 에 없는 이름은 뺀 기능이 아니라 모르는 기능이다.
  edit('informalsanction.json', value => { value.owns.gates.find(gate => gate.alsoRequires.includes('notification')).alsoRequires = ['notifcation']; });
  assert.throws(() => loadComposerModules(root), /informalsanction\.json gates names an unknown or own feature: notifcation/);
  project(approval);
  // 소유 중복은 생성물에서도 선언 오류다.
  edit('informalsanction.json', value => { value.owns.tables.push(modules.files['core.json'].owns.tables[0]); });
  assert.throws(() => loadComposerModules(root), /duplicate table owner/);
  project(approval);
  // 이 트리의 기능 파일로 계산한 게이트가 기대치에 없으면 거부한다(뺀 기능의 게이트가 기대치에 더 있는 것은 받는다).
  edit('presets.json', value => {
    value.presets[0].expected.gates = value.presets[0].expected.gates.filter(row => !row.file.endsWith('/ApprovalReferenceNotificationIntegrationTest.java'));
  });
  assert.throws(() => loadComposerModules(root), /preset approval expected gates differ from gate ownership \(missing: [^;]*ApprovalReferenceNotificationIntegrationTest\.java; stale: -\)/);
  // 뺀 기능을 알 수 없으면 판정하지 않고 멈춘다.
  assert.throws(() => loadComposerModules(project(approval, null)), /생성물 표지\(active\)가 있는데 reusable-base-lock\.json 을 읽지 못해/);
  assert.throws(() => loadComposerModules(project(approval, { java: {} })), /java\.excludedDomains\)이 없다/);
  assert.throws(() => loadComposerModules(project(approval, { java: { excludedDomains: [...excludedFrom(approval), 'informalsanction'] } })),
    /구성의 기능을 뺀 기능으로도 적었다: informalsanction/);
});

/*
 * 생성물 카탈로그. 외래 키 근거와 연동 근거 앵커 일부는 원본 마이그레이션 경로인데, 생성물은 마이그레이션을 기준선 번들로 바꿔 싣는다.
 * demo 는 모든 기능을 담으므로 원본 소스 위에 demo 투영(표지·lock)과 기준선만 씌워 생성물의 모양을 만든다.
 */
test('a generated catalog finds original migration evidence in its own baseline', () => {
  const root = modulesFixture();
  const { declarations } = modules;
  const migrationDirectory = join(root, 'api-server/src/main/resources/db/migration');
  const evidence = [...new Set([...[...declarations.requiredForeignKeys, ...declarations.optionalForeignKeys].map(fk => fk.evidence),
    ...declarations.integrates.flatMap(edge => edge.anchors ?? []).map(anchor => anchor.path).filter(path => path.endsWith('.sql'))])];
  const sources = new Map(evidence.map(path => [path, readFileSync(join(root, path), 'utf8')]));
  const baseline = join(migrationDirectory, 'V1_0__baseline.sql');
  const demo = modules.files['presets.json'].presets.find(preset => preset.id === 'demo');
  const anchorOwner = Object.entries(modules.files).find(([, value]) => value.integrates?.some(edge => edge.anchors?.some(row => row.path.endsWith('.sql'))))[0];
  try {
    editModule(root, 'presets.json', value => { value.active = 'demo'; value.presets = [demo]; });
    writeFileSync(join(root, GENERATED_LOCK), JSON.stringify({ java: { excludedDomains: [] } }));
    for (const path of evidence) rmSync(join(root, path));
    writeFileSync(baseline, [...sources.values()].join('\n'));
    const catalog = buildProjectComposerCatalog(root, loadComposerModules(root).declarations);
    assert.deepEqual(catalog.capabilities, loadedCatalog.capabilities);
    const baselinePath = 'api-server/src/main/resources/db/migration/V1_0__baseline.sql';
    const sqlEvidence = value => [...value.integrates.flatMap(row => row.evidence).map(row => row.path),
      ...[...value.requiredForeignKeys, ...value.optionalForeignKeys].map(fk => fk.evidence)].filter(path => path.endsWith('.sql'));
    // 근거는 모두 이 트리에 있는 기준선을 가리킨다(외래 키 근거도 원본 경로로 남기지 않는다).
    assert.ok(sqlEvidence(catalog).length > declarations.optionalForeignKeys.length && sqlEvidence(catalog).every(path => path === baselinePath));
    // 원본에서 registrationOnly 로 분류된 기여는 생성물에서도 그 선언을 요구한다(덮던 연동이 빠진 기여 목록에 들지 않는다).
    editModule(root, 'notification.json', value => {
      value.registrationOnly.contributions = value.registrationOnly.contributions.filter(row => !row.path.endsWith('/header-widgets.ts'));
    });
    assert.throws(() => buildProjectComposerCatalog(root, loadComposerModules(root).declarations),
      /unclassified slot contribution: frontend\/src\/extensions\/notification\/header-widgets\.ts/);
    restoreModule(root, 'notification.json');
    const [first] = declarations.optionalForeignKeys;
    const constraint = `ADD CONSTRAINT ${first.name}`;
    // 주석 속 문장과 더 긴 이름의 제약은 근거가 아니다. 같은 제약을 뒤 판에서 다시 만들어도(판 번호는 숫자로 비교한다) 처음 만든 기준선이 근거다.
    const notes = join(migrationDirectory, 'V9_1__notes.sql');
    const archived = join(migrationDirectory, 'V9_2__archive.sql');
    const recreated = join(migrationDirectory, 'V10_0__recreate.sql');
    writeFileSync(notes, `-- ${constraint} 는 기준선에 있다\n/* ${constraint} */\n`);
    writeFileSync(archived, `ALTER TABLE tb_x ${constraint}_archive FOREIGN KEY (a) REFERENCES tb_y (a);\n`);
    writeFileSync(recreated, `ALTER TABLE tb_x DROP CONSTRAINT ${first.name};\nALTER TABLE tb_x ${constraint} FOREIGN KEY (a) REFERENCES tb_y (a);\n`);
    assert.deepEqual(sqlEvidence(buildProjectComposerCatalog(root, loadComposerModules(root).declarations)), sqlEvidence(catalog));
    rmSync(recreated);
    // 기준선에 제약이 없으면 원본에서와 같이 거부한다 — 주석과 더 긴 이름만 남은 경우도 같다.
    writeFileSync(baseline, [...sources.values()].join('\n').replaceAll(constraint, 'ADD CONSTRAINT renamed_constraint'));
    assert.throws(() => buildProjectComposerCatalog(root, loadComposerModules(root).declarations), new RegExp(`declared foreign key drifted: ${first.name}`));
    // 원본 마이그레이션을 가리키는 연동 근거 앵커의 문장이 생성물 마이그레이션에 없으면 그 문장을 들어 거부한다.
    writeFileSync(baseline, [...sources.values()].join('\n'));
    editModule(root, anchorOwner, value => { value.integrates.flatMap(edge => edge.anchors ?? []).find(row => row.path.endsWith('.sql')).anchor = 'ADD CONSTRAINT fk_absent_anchor'; });
    assert.throws(() => buildProjectComposerCatalog(root, loadComposerModules(root).declarations),
      /declared integration drifted: no generated migration has ADD CONSTRAINT fk_absent_anchor \(declared in api-server\/src\/main\/resources\/db\/migration\/V2_/);
  } finally {
    restoreModule(root, anchorOwner);
    restoreModule(root, 'notification.json');
    for (const name of ['V1_0__baseline.sql', 'V9_1__notes.sql', 'V9_2__archive.sql', 'V10_0__recreate.sql']) rmSync(join(migrationDirectory, name), { force: true });
    rmSync(join(root, GENERATED_LOCK), { force: true });
    for (const [path, text] of sources) writeFileSync(join(root, path), text);
    restoreModule(root, 'presets.json');
  }
  assert.equal(buildProjectComposerCatalog(root, loadComposerModules(root).declarations).catalogHash, loadedCatalog.catalogHash);
});
