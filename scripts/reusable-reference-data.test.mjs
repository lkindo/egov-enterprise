import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProjectComposerCatalog } from './project-composer-catalog.mjs';
import { requiresClosure, sourceOwner, stripComments } from './project-composer-integrations.mjs';
import { loadComposerModules } from './composer-modules.mjs';
import {
  BOARD_MASTER_SEED, BOARD_MASTER_TABLE, CODE_GROUP_TABLE, boardMasterIds, omitCodeGroupsSql, referenceDataPlan,
} from './reusable-reference-data.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
// 공통코드 그룹 소유는 기능 파일의 owns.commonCodeGroups 다(11단계 C7 — 생성기 상수를 걷었다).
const modules = loadComposerModules(root);
const CODE_GROUP_OWNERS = modules.extras.codeGroupOwners;
// 필수 기반이 읽는 그룹(core.json owns.commonCodeGroups, 2026-10-20). 참조 데이터 계획에는 들어가지 않는다(core 는 늘 싣는다).
const CORE_CODE_GROUPS = modules.extras.coreCodeGroups;
/** 공통코드 사용처 포트를 구현한 파일(그룹을 읽는 곳이 아니라 읽는 곳을 말하는 곳이다). */
const USAGE_CONTRIBUTOR = /\bimplements\s+[^{]*\bCommonCodeUsageContributor\b/u;
const JAVA_ROOTS = ['foundation/src/main/java', 'business-core/src/main/java', 'business-app/src/main/java', 'api-server/src/main/java'];

function javaFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? javaFiles(path) : entry.name.endsWith('.java') ? [path] : [];
  });
}

test('code group owners match the capability that owns every production file reading that group', () => {
  // 카탈로그와 같은 소유 판정(지원 파일 선언 → 업무 앱 디렉터리 → foundation·business-core 는 core → 참조 패키지)을 쓴다.
  const catalog = loadProjectComposerCatalog(root);
  const supportOwners = new Map([...modules.declarations.supportFiles()].flatMap(([domain, files]) => files.map(file => [file, domain])));
  const ownerOf = sourceOwner(supportOwners, catalog.capabilities.map(capability => capability.id), requiresClosure(catalog.capabilities));
  // [2026-10-20] 읽는 곳과 사용처 기여(CommonCodeUsageContributor 구현)를 나눠 센다 — 기여 파일도 그룹 리터럴을 담지만
  //   그것은 읽는 것이 아니라 읽는다고 말하는 것이다. 둘을 섞으면 기여만 남고 읽는 곳이 사라져도 녹색이 된다.
  const readers = new Map();
  const contributions = new Map();
  for (const javaRoot of JAVA_ROOTS) for (const absolute of javaFiles(join(root, javaRoot))) {
    const source = readFileSync(absolute, 'utf8');
    const groups = [...new Set([...stripComments(source).matchAll(/"(COM\d{3})"/g)].map(match => match[1]))];
    if (!groups.length) continue;
    const path = relative(root, absolute).split(sep).join('/');
    const owner = ownerOf(path, stripComments(source, { strings: false }));
    const target = USAGE_CONTRIBUTOR.test(stripComments(source, { strings: false })) ? contributions : readers;
    for (const group of groups) target.set(group, [...(target.get(group) ?? []), { path, owner }]);
  }
  // 그룹의 선언 소유 — 기능 파일(owns.commonCodeGroups) 또는 core.json(owns.commonCodeGroups). 선언 없는 그룹은 소유가 없다.
  //   종전에는 선언 없는 그룹을 core 로 보아 core 가 읽는 COM033 이 어디에도 선언되지 않았다(2026-10-20 core 선언 추가).
  const declaredOwner = group => CODE_GROUP_OWNERS[group] ?? (CORE_CODE_GROUPS.includes(group) ? 'core' : '선언 없음');
  const mismatches = [...readers, ...contributions].flatMap(([group, files]) => files
    .filter(file => file.owner !== declaredOwner(group))
    .map(file => `${group}: ${file.path} 는 ${file.owner} 소유인데 선언은 ${declaredOwner(group)}`));
  assert.deepEqual(mismatches, []);
  // 선언 = 생산 코드가 읽는 그룹 = 사용처 기여(공통코드 관리 화면이 '이 제품이 읽음'이라고 말하는 그룹). 셋 중 하나라도 어긋나면
  //   화면이 사실과 다르게 말한다 — 읽는데 기여가 없으면 '읽지 않음', 기여만 남으면 '읽음'이라고 한다.
  const declared = [...Object.keys(CODE_GROUP_OWNERS), ...CORE_CODE_GROUPS].sort();
  assert.deepEqual([...readers.keys()].sort(), declared, '생산 코드가 읽는 그룹과 기능 선언(owns.commonCodeGroups)이 다르다');
  assert.deepEqual([...contributions.keys()].sort(), declared, '사용처 기여(CommonCodeUsageContributor)와 기능 선언이 다르다');
  // 빈 스캔은 통과가 아니다 — 두 그룹(COM009·COM075)을 읽는다. COM004(게시판 유형)와 COM033(시스템 로그 처리 구분)은
  //   미사용 조인을 걷어 생산 코드가 읽지 않는다.
  assert.ok(readers.size >= 2 && readers.has('COM009') && readers.has('COM075'), `읽힌 코드 그룹: ${[...readers.keys()].join(', ')}`);
  assert.ok(contributions.size >= 2 && contributions.has('COM009') && contributions.has('COM075'), `사용처를 기여한 코드 그룹: ${[...contributions.keys()].join(', ')}`);
  // 게시판 유형 이름은 공통코드에서 읽지 않는다 — 다시 읽으면 화면 상수와 정본이 둘이 된다(GAP-BOARD-002).
  assert.equal(readers.has('COM004'), false, `COM004 를 읽는 생산 Java: ${(readers.get('COM004') ?? []).map(file => file.path).join(', ')}`);
  // 시스템 로그 처리 구분도 코드 값을 그대로 보이며 COM033 을 읽지 않는다.
  assert.equal(readers.has('COM033'), false, `COM033 을 읽는 생산 Java: ${(readers.get('COM033') ?? []).map(file => file.path).join(', ')}`);
  assert.equal(contributions.has('COM033'), false, `COM033 을 기여하는 생산 Java: ${(contributions.get('COM033') ?? []).map(file => file.path).join(', ')}`);
  // 표의 소유자는 실제 기능이다.
  for (const owner of Object.values(CODE_GROUP_OWNERS)) assert.ok(catalog.capabilities.some(capability => capability.id === owner), owner);
});

// [ADR-0029 L4 D7] 이관 도구의 공통코드 바인딩 카탈로그 — 생산 Java 가 읽는 그룹과 양방향으로 맞춘다.
const BINDINGS = 'migration-tool/src/main/java/nuri/migration/validate/ProductCodeBindings.java';
const BINDING_ROW = /new Binding\("([a-z0-9_]+)", "([a-z0-9_]+)", "(COM\d{3})", Use\.(VALIDATE|DISPLAY), (true|false)\)/g;

/** 생산 Java(migration-tool 제외)가 읽는 공통코드 그룹 리터럴. 주석 속 리터럴은 세지 않는다. */
function productionCodeGroups() {
  const groups = new Set();
  for (const javaRoot of JAVA_ROOTS) for (const absolute of javaFiles(join(root, javaRoot))) {
    for (const match of stripComments(readFileSync(absolute, 'utf8')).matchAll(/"(COM\d{3})"/g)) groups.add(match[1]);
  }
  return groups;
}

/** 카탈로그의 바인딩 행. 주석을 지운 소스에서 한 줄 모양으로만 읽고, 모양이 다른 행이 있으면 멈춘다. */
function codeBindingRows(source) {
  const code = stripComments(source);
  const rows = [...code.matchAll(BINDING_ROW)].map(match => ({ table: match[1], column: match[2], group: match[3], use: match[4], trim: match[5] === 'true' }));
  const declared = (code.match(/new Binding\(/g) ?? []).length;
  if (!rows.length || rows.length !== declared) throw new Error(`바인딩 행 ${declared}개 중 ${rows.length}개만 읽었다 — 한 줄 모양을 지킨다`);
  return rows;
}

test('the migration tool code bindings cover every production code group and only bind real columns of the same owner', () => {
  const rows = codeBindingRows(readFileSync(join(root, BINDINGS), 'utf8'));
  const groups = productionCodeGroups();
  // 정방향: 앱이 읽는 그룹은 모두 카탈로그에 있다 — 새 그룹 리터럴은 바인딩 행이 없으면 여기서 멈춘다. 다만 이 검사는 그룹이 있는지만
  //   본다. 이미 표시(DISPLAY)로 묶인 그룹을 앱이 새로 쓰기 검증하게 되어도 녹색이므로, 그때는 사람이 바인딩 표에서 VALIDATE 로 바꾸고
  //   아래 동결 목록을 함께 고친다(결재 검증은 그룹을 상수로 읽어 리터럴로 쓰기 검증 경로를 가를 수 없다).
  assert.deepEqual([...groups].filter(group => !rows.some(row => row.group === group)).sort(), []);
  // 쓰기 검증 바인딩은 결재 본표의 업무 구분 하나다(InformalSanctionService 의 상신 검증). 손으로 동결한 목록이다.
  assert.deepEqual(rows.filter(row => row.use === 'VALIDATE').map(row => `${row.table}.${row.column}`), ['tb_ifml_atrz_info.task_se_cd']);
  // 역방향: 이 구성에 있는 표의 바인딩은 실제 컬럼을 가리키고, 그 그룹을 앱이 읽으며, 표와 그룹의 소유 기능이 같다
  //   (같이 남고 같이 빠져야 생성물에서 표만 남고 그룹 헤더가 빠지는 일이 없다).
  const columns = JSON.parse(readFileSync(join(root, 'db_columns.json'), 'utf8'));
  const catalog = loadProjectComposerCatalog(root);
  const tableOwner = table => catalog.capabilities.find(capability => capability.database.tables.includes(table))?.id
    ?? (catalog.core.tables.includes(table) ? 'core' : null);
  let checked = 0;
  for (const row of rows) {
    if (!columns.some(column => column.table_name === row.table)) continue;
    checked += 1;
    assert.ok(columns.some(column => column.table_name === row.table && column.column_name === row.column), `${row.table}.${row.column} 컬럼이 없다`);
    assert.ok(groups.has(row.group), `${row.group} 를 읽는 생산 Java 가 없다`);
    assert.equal(tableOwner(row.table), CODE_GROUP_OWNERS[row.group] ?? 'core', `${row.table} 과 ${row.group} 의 소유 기능이 다르다`);
  }
  // 빈 대조는 통과가 아니다 — 결재·게시판 바인딩 네 건이 모두 대조된다.
  assert.ok(checked >= 4 && rows.some(row => row.table === 'tb_ifml_atrz_info'), `대조한 바인딩 ${checked}개`);
});

test('the code binding reader refuses rows it cannot read and ignores commented rows', () => {
  const row = 'new Binding("tb_a", "a_cd", "COM001", Use.DISPLAY, false)';
  assert.deepEqual(codeBindingRows(`${row},\n// new Binding("tb_b", "b_cd", "COM002", Use.VALIDATE, true)`),
    [{ table: 'tb_a', column: 'a_cd', group: 'COM001', use: 'DISPLAY', trim: false }]);
  assert.throws(() => codeBindingRows(`${row},\nnew Binding("tb_b", "b_cd", GROUP, Use.DISPLAY, false)`), /2개 중 1개/);
  assert.throws(() => codeBindingRows('List.of()'), /0개 중 0개/);
});

test('the board master seed only inserts board masters and its IDs are read back exactly', () => {
  const seed = readFileSync(join(root, BOARD_MASTER_SEED), 'utf8');
  const code = stripComments(seed, { kind: 'sql' });
  const targets = [...new Set([...code.matchAll(/\bINSERT\s+INTO\s+(?:public\.)?([a-z_][a-z0-9_]*)/gi)].map(match => match[1].toLowerCase()))];
  // 참조 데이터 덤프는 공통코드 그룹과 게시판 마스터 표만 담는다. 이 시드가 다른 표에 쓰면 그 행이 번들에서 조용히 빠진다.
  assert.deepEqual(targets, [BOARD_MASTER_TABLE]);
  assert.deepEqual(boardMasterIds(seed), ['BBSMSTR_AAAAAAAAAAAA', 'BBSMSTR_CCCCCCCCCCCC', 'BBSMSTR_DDDDDDDDDDDD', 'BBSMSTR_EEEEEEEEEEEE']);
  assert.throws(() => boardMasterIds('SELECT 1;'), /BBSMSTR_/);
});

test('the reference data plan keeps core groups and only the selected capabilities’ groups and board masters', () => {
  const full = referenceDataPlan(['board', 'informalsanction', 'note'], [CODE_GROUP_TABLE, BOARD_MASTER_TABLE, 'tb_note'], CODE_GROUP_OWNERS);
  assert.deepEqual(full, { omittedCodeGroups: [], includeBoardMasters: true, tables: [CODE_GROUP_TABLE, BOARD_MASTER_TABLE] });
  assert.equal(omitCodeGroupsSql(full), '');

  const core = referenceDataPlan([], [CODE_GROUP_TABLE], CODE_GROUP_OWNERS);
  assert.deepEqual(core, { omittedCodeGroups: ['COM009', 'COM075'], includeBoardMasters: false, tables: [CODE_GROUP_TABLE] });
  assert.equal(omitCodeGroupsSql(core), "DELETE FROM public.tb_com_cd WHERE cd_id IN ('COM009', 'COM075');");

  const approvalOnly = referenceDataPlan(['informalsanction'], [CODE_GROUP_TABLE], CODE_GROUP_OWNERS);
  assert.deepEqual(approvalOnly.omittedCodeGroups, ['COM009']);

  // 게시판 기능과 게시판 마스터 표는 함께 있거나 함께 없다.
  assert.throws(() => referenceDataPlan(['board'], [CODE_GROUP_TABLE], CODE_GROUP_OWNERS), /어긋난다/);
  assert.throws(() => referenceDataPlan([], [CODE_GROUP_TABLE, BOARD_MASTER_TABLE], CODE_GROUP_OWNERS), /어긋난다/);
  // 공통코드 그룹 표는 core 라 늘 있다.
  assert.throws(() => referenceDataPlan([], [], CODE_GROUP_OWNERS), /core 테이블/);
  // 소유 표는 기능 파일에서 받는다 — 빠뜨리면 모든 그룹을 싣지 않고 멈춘다.
  assert.throws(() => referenceDataPlan([], [CODE_GROUP_TABLE]), /공통코드 그룹 소유\(codeGroupOwners\)가 필요하다/);
  assert.throws(() => omitCodeGroupsSql({ omittedCodeGroups: ["X'); DROP TABLE t; --"] }), /올바르지 않다/);
});
