/**
 * 매니페스트 v2 로더(11단계). `config/modules/` 의 기능 파일(<기능 id>.json)·필수 기반(core.json)·인증 시작 구성(presets.json)을
 * 읽어, 카탈로그 빌더(buildProjectComposerCatalog)가 받는 기능 단위 정규형과 해시 밖 선언(표시 문구·미배정 권한 안내·게이트·RBAC
 * 매트릭스·마커 블록·참조 데이터·시작 구성 기대치)을 만든다. 마커 블록 선언은 프런트 투영도 읽는다(composerMarkerDeclarations).
 *
 * 스키마(_schema.json) 검사는 여기서 하지 않는다(composer-modules-schema.mjs). 이 로더는 카탈로그를 거쳐 생성기·정밀 점검의 import
 * 폐포에 들어가는데, 그 폐포는 의존성 설치 전에 돌아 Node 내장 모듈만 쓴다(frontend-reachability-census.test.mjs). 스키마 검사는
 * 운영 계약(composer-modules.test.mjs)과 `npm run modules:check` 가 한다. 로더는 필수 파일·JSON 형식·파일 이름과
 * 파일 사이 대조를 하고, 소스와의 대조는 빌더가 한다.
 *
 * 이 디렉터리가 기능 소유의 유일한 원천이다(11단계 C7 전환). v1 manifest 와 그것을 v2 로 옮겨 쓰던 생성 스크립트·생성기 상수는 걷었다.
 * 옛 선언 파일이 되살아나면 두 번째 소유 선언이 생기므로 읽기 전에 멈춘다(assertNoRetiredOwnershipDeclaration).
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { RBAC, supportFileOwners } from './project-composer-source.mjs';
import { CUSTOM_COMPOSITION } from './composition-profiles.mjs';

export const MODULES_DIRECTORY = 'config/modules';
export const MODULES_SCHEMA = '_schema.json';
export const CORE_FILE = 'core.json';
export const PRESETS_FILE = 'presets.json';
/** 생성물 루트의 소스 lock. 이 파일이 있으면 생성물이다 — 생성물 표지(아래 detectGeneratedComposition)가 함께 있어야 한다. */
export const GENERATED_LOCK = 'reusable-base-lock.json';
const sorted = values => [...new Set(values)].sort();
const byCodeUnits = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
// 카탈로그와 같은 정규 JSON 해시(project-composer-catalog.mjs 의 compositionDigest). 카탈로그가 이 로더를 부르므로 import 하지 않는다.
const canonicalJson = value => Array.isArray(value) ? `[${value.map(canonicalJson).join(',')}]`
  : value !== null && typeof value === 'object' ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
    : JSON.stringify(value);
const compositionDigest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');

function fail(message) { throw new Error(`composer modules: ${message}`); }

/**
 * 11단계 C7 에서 걷은 v1 선언 파일(pack·시작 구성·묶음을 적던 manifest). 기능 소유는 config/modules 하나에만 둔다 — 이 파일이
 * 되살아나면 아무 소비자도 읽지 않는 두 번째 소유 선언이 조용히 낡아 간다. 생산 코드에서 이 이름을 적는 곳은 이 상수 하나다
 * (운영 계약 project-composer-source.test.mjs 가 다른 참조를 막는다).
 */
export const RETIRED_OWNERSHIP_DECLARATION = 'config/reusable-base-profiles.json';

/** 옛 소유 선언 파일이 있으면 멈춘다. 원본 저장소와 생성물이 모두 받는다(로더·생성물 표지 판정이 부른다). */
export function assertNoRetiredOwnershipDeclaration(root) {
  if (existsSync(join(resolve(root), RETIRED_OWNERSHIP_DECLARATION))) {
    fail(`old ownership declaration remains: ${RETIRED_OWNERSHIP_DECLARATION} — 기능 소유는 ${MODULES_DIRECTORY} 가 원천이다. 옛 파일을 지우고 바꿀 내용은 기능 파일·core.json·presets.json 에 적는다`);
  }
}

/**
 * 디렉터리의 선언 파일을 읽는다(파일 이름 → 값). 파일 이름은 기능 id 와 같아야 한다. 스키마 검사는 하지 않는다 — 운영 계약과
 * modules:check 가 composer-modules-schema.mjs 로 한다(위 설명).
 */
export function readComposerModuleFiles(root) {
  assertNoRetiredOwnershipDeclaration(root);
  const directory = join(root, MODULES_DIRECTORY);
  const names = readdirSync(directory).filter(name => name.endsWith('.json')).sort(byCodeUnits);
  for (const required of [MODULES_SCHEMA, CORE_FILE, PRESETS_FILE]) if (!names.includes(required)) fail(`missing ${MODULES_DIRECTORY}/${required}`);
  const files = {};
  for (const name of names.filter(name => name !== MODULES_SCHEMA)) {
    let value;
    // 깨진 JSON 은 런타임 결함이 아니라 선언 오류다(생성기 화면은 CATALOG_DRIFT 로 말한다).
    try { value = JSON.parse(readFileSync(join(directory, name), 'utf8')); } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      fail(`${name} is not valid JSON: ${error.message}`);
    }
    if (![CORE_FILE, PRESETS_FILE].includes(name) && `${value?.id}.json` !== name) fail(`file name differs from its feature id: ${name} (${value?.id})`);
    files[name] = value;
  }
  return files;
}

/**
 * 출처 해시(provenance.modulesHash)가 덮는 선언. 화면 문구(기능·core 의 presentation, 시작 구성의 label·description)와 미배정 권한
 * 안내(unassignedPermissions)는 v1 에서도 카탈로그 해시 밖이었다 — 문구만 고쳐도 카탈로그 해시·모든 구성 해시와
 * 로컬 DB 번들 lock 이 바뀌지 않게 뺀다. 시작 구성의 CI 범위(ci — PR 레이아웃, ADR-0027)도 생성 결과를 바꾸지 않아 뺀다(11단계 C5).
 * 소유·간선·사용자 문장·연동·시작 구성 기대치는 생성 결과를 바꾸므로 해시에 남는다.
 */
export function hashedModuleDeclarations(files) {
  return Object.fromEntries(Object.entries(files).map(([name, value]) => {
    if (name === PRESETS_FILE) return [name, { ...value, presets: value.presets.map(({ label, description, ci, ...preset }) => preset) }];
    const { presentation, unassignedPermissions, ...rest } = value;
    return [name, rest];
  }));
}

/** 시작 구성에서 지워지는 게이트를 기능 파일의 owns.gates·RBAC 매트릭스에서 계산한다(직접 선택 승인 목록과 같은 규칙). */
export function derivedRemovedGates(extras, domains) {
  const selected = new Set(domains);
  const removed = Object.entries(extras.gateOwners).filter(([, owners]) => owners.some(domain => !selected.has(domain))).map(([file]) => file);
  if (!extras.rbac.domains.some(domain => selected.has(domain))) removed.push(extras.rbac.file);
  return removed.sort(byCodeUnits);
}

/**
 * 생성물 범위. 생성물의 config/modules 에는 구성의 기능 파일만 있고 내용은 원본 선언 그대로라(projectComposerModuleFiles), 구성에서 뺀
 * 기능을 가리키는 행이 남는다. 그 이름을 생성기 lock 이 적은 '뺀 기능'(java.excludedDomains — 원본 기능 전체에서 구성을 뺀 목록)과 대조해
 * 뺀 기능만 가리키는 행을 정규형에서 덜어 낸다. lock 에 없는 이름은 원본과 같이 모르는 기능으로 거부한다. 원본이면 null 이다.
 * 표지 판정(detectGeneratedComposition)이 생성기 구조까지 요구하므로 원본 presets.json 에 표지만 넣어서는 이 범위가 되지 않는다.
 * `contributions` 는 생성 때 실은 슬롯 기여(lock 의 frontend.slots, 슬롯·소유 기능)다. 그 기여를 덮던 연동이 뺀 기능의 파일에 있었으면
 * 생성물에는 그 선언이 없으므로 카탈로그가 읽는 기능이 남지 않은 그 기여만 분류 없이 둔다. lock 에 없거나 형태가 다르면 빈 목록이라 원본과 같이 분류를 요구한다.
 */
function projectionScope(root) {
  const marker = detectGeneratedComposition(root);
  if (!marker.projection) return null;
  let lock;
  try { lock = JSON.parse(readFileSync(join(root, GENERATED_LOCK), 'utf8')); } catch (error) {
    fail(`생성물 표지(active)가 있는데 ${GENERATED_LOCK} 을 읽지 못해 구성에서 뺀 기능을 알 수 없다: ${error.message}`);
  }
  const excluded = lock?.java?.excludedDomains;
  if (!Array.isArray(excluded) || excluded.some(domain => typeof domain !== 'string')) fail(`${GENERATED_LOCK} 에 구성에서 뺀 기능 목록(java.excludedDomains)이 없다`);
  const overlap = excluded.filter(domain => marker.domains.includes(domain));
  if (overlap.length) fail(`${GENERATED_LOCK} 이 구성의 기능을 뺀 기능으로도 적었다: ${overlap.join(', ')}`);
  const slots = Array.isArray(lock.frontend?.slots) ? lock.frontend.slots : [];
  const contributions = slots.filter(row => typeof row?.slot === 'string' && Array.isArray(row.owners))
    .flatMap(row => row.owners.filter(owner => typeof owner === 'string').map(owner => ({ slot: row.slot, owner })))
    .sort((left, right) => byCodeUnits(`${left.slot}\u0000${left.owner}`, `${right.slot}\u0000${right.owner}`));
  return { profile: marker.profile, excluded: new Set(excluded), contributions };
}

/**
 * 정규형 선언을 만든다. `declarations` 는 카탈로그 빌더 입력, `extras` 는 카탈로그 해시 밖 선언이다.
 * 파일 사이 대조(같은 테이블을 두 기능이 소유, 모르는 기능 참조, 시작 구성 게이트 기대치)는 여기서 하고,
 * 소스와의 대조(엔티티 테이블·화면 경로·간선·연동 근거)는 빌더가 한다.
 * 생성물(projectionScope)에서는 구성에서 뺀 기능을 가리키는 행 가운데 생성기가 그 기능과 함께 지운 것(선택 외래 키·연동·등록 전용 연결·
 * 화면 공동 소유·공유 테이블 소비자)만 덜고, 늘 구성에 함께 드는 간선(requires·dependsOn)은 원본과 같이 대조한다 — 시작 구성과 직접
 * 선택은 그 간선의 폐포에 닫혀 있어 대상이 빠진 생성물은 만들어지지 않는다.
 */
export function loadComposerModules(root) {
  root = resolve(root);
  const files = readComposerModuleFiles(root);
  const scope = projectionScope(root);
  const core = files[CORE_FILE];
  const presetsFile = files[PRESETS_FILE];
  const modules = Object.entries(files).filter(([name]) => ![CORE_FILE, PRESETS_FILE].includes(name)).map(([, value]) => value)
    .sort((left, right) => byCodeUnits(left.id, right.id));
  const ids = modules.map(module => module.id);
  const known = new Set(ids);
  const knownTarget = (from, to, what) => { if (!known.has(to) || to === from) fail(`${from}.json ${what} names an unknown or own feature: ${to}`); };
  const excluded = domain => scope?.excluded.has(domain) === true;
  const tableOwner = new Map(core.owns.tables.map(table => [table, 'core']));
  for (const module of modules) for (const table of module.owns.tables) {
    if (tableOwner.has(table)) fail(`duplicate table owner: ${table} (${tableOwner.get(table)}, ${module.id})`);
    tableOwner.set(table, module.id);
  }
  const sharedTables = [];
  for (const module of modules) for (const shared of module.owns.sharedTables) {
    if (tableOwner.get(shared.table) !== module.id || !shared.consumers.includes(module.id)) {
      fail(`${module.id}.json declares a shared table it does not own: ${shared.table}`);
    }
    const consumers = shared.consumers.filter(consumer => !excluded(consumer));
    for (const consumer of consumers) if (!known.has(consumer)) fail(`${module.id}.json shared table names an unknown feature: ${consumer}`);
    sharedTables.push({ table: shared.table, consumers, reason: shared.reason });
  }
  const userReasons = {};
  const bundleEdges = [];
  const uiDependencies = [];
  const jointFrontend = [];
  const requiredForeignKeys = [];
  const optionalForeignKeys = [];
  for (const module of modules) {
    // 같은 대상의 행이 둘이면 뒤 행이 앞 행을 조용히 덮는다(사용자 문장·근거). 한 파일 안에서 거부한다.
    const requiredTargets = new Set();
    for (const row of module.requires) {
      knownTarget(module.id, row.to, 'requires');
      if (requiredTargets.has(row.to)) fail(`${module.id}.json requires names a feature twice: ${row.to}`);
      requiredTargets.add(row.to);
      userReasons[`${module.id}>${row.to}`] = row.userReason;
    }
    const dependedTargets = new Set();
    for (const edge of module.dependsOn) {
      knownTarget(module.id, edge.to, 'dependsOn');
      if (dependedTargets.has(`${edge.to}\u0000${edge.kind}`)) fail(`${module.id}.json dependsOn names a feature twice: ${edge.to} (${edge.kind})`);
      dependedTargets.add(`${edge.to}\u0000${edge.kind}`);
      if (edge.kind === 'bundle') bundleEdges.push({ from: module.id, to: edge.to, reason: edge.reason, evidence: edge.evidence });
      else uiDependencies.push({ from: module.id, domain: edge.to, reason: edge.reason, evidence: edge.evidence, symbol: edge.symbol });
    }
    for (const rule of module.owns.frontendAny) {
      const others = rule.with.filter(other => !excluded(other));
      for (const other of others) knownTarget(module.id, other, 'frontendAny');
      jointFrontend.push({ path: rule.path, domains: [module.id, ...others], mode: 'any' });
    }
    for (const fk of module.foreignKeys) {
      // 부모 기능이 빠진 선택 외래 키는 생성기가 지웠다. 필수 외래 키는 부모 없이 생성되지 않으므로(FK_CLOSURE) 그대로 대조한다.
      if (!fk.required && excluded(fk.to)) continue;
      knownTarget(module.id, fk.to, 'foreignKeys');
      (fk.required ? requiredForeignKeys : optionalForeignKeys).push({ name: fk.name, childTable: fk.childTable, parentTable: fk.parentTable,
        sourceDomain: module.id, targetDomain: fk.to, reason: fk.reason, evidence: fk.evidence });
    }
  }
  // 연동·등록 전용 연결의 from 은 그 행을 적은 기능(생성물에 있다)이나 core 다. 상대(to)가 빠진 행은 생성물에서 저하로 끝난 연결이다.
  const reaches = row => !excluded(row.to);
  const integrationsOf = (from, value) => value.integrates.map(edge => ({ from, ...edge })).filter(reaches);
  const registrationEventsOf = (from, value) => value.registrationOnly.events.map(row => ({ from, ...row })).filter(reaches);
  const registrationPortsOf = (from, value) => value.registrationOnly.ports.map(row => ({ from, ...row })).filter(reaches);
  const presetIds = new Set();
  const presets = presetsFile.presets.map(preset => {
    if (presetIds.has(preset.id)) fail(`duplicate preset: ${preset.id}`);
    // 직접 선택 구성의 이름은 원본 시작 구성 id 가 될 수 없다 — 생성기·정밀 점검이 그 구성을 직접 선택으로 보아 기대치(게이트·Java 연쇄)
    // 대조를 건너뛴다. 생성물(active 표지)만 직접 선택 구성 하나를 그 이름으로 둔다.
    if (preset.id === CUSTOM_COMPOSITION && presetsFile.active === undefined) fail(`reserved preset id: ${preset.id} (the direct-selection composition)`);
    presetIds.add(preset.id);
    for (const domain of preset.domains) if (!known.has(domain)) fail(`preset ${preset.id} names an unknown feature: ${domain}`);
    return { id: preset.id, domains: [...preset.domains] };
  });

  const declarations = {
    source: { label: 'module', ownerNoun: 'module', domainsLabel: 'module ids',
      provenance: { modules: MODULES_DIRECTORY, modulesHash: compositionDigest(hashedModuleDeclarations(files)) } },
    // 생성물이면 활성 구성·뺀 기능·생성 때 실은 슬롯 기여. 카탈로그 빌더가 원본에만 있는 근거(원본 마이그레이션 경로)를 생성물의 것으로 바꿔 읽고,
    //   뺀 기능의 선언이 덮던 기여를 가려낸다.
    projection: scope && { profile: scope.profile, excluded: sorted(scope.excluded), contributions: scope.contributions },
    features: Object.fromEntries(modules.map(module => [module.id, { label: module.label, permissions: [...module.owns.permissionDomains],
      paths: [...module.owns.frontend], routes: [...module.owns.routes], exactRoutes: [...module.owns.exactRoutes], menuTabs: [...module.owns.menuTabs],
      requirements: [...module.requirements] }])),
    groups: [{ id: 'core', domains: [], tables: [...core.owns.tables], sequences: [...core.owns.sequences] },
      ...modules.map(module => ({ id: module.id, domains: [module.id], tables: [...module.owns.tables], sequences: [...module.owns.sequences] }))],
    frontendOnly: modules.filter(module => module.backend.frontendOnly).map(module => ({ domain: module.id, owner: module.id })),
    supportFiles: () => supportFileOwners(root, modules.filter(module => module.backend.supportFiles.length)
      .map(module => ({ owner: module.id, owned: [module.id], domain: module.id, files: [...module.backend.supportFiles] })), ids),
    // 공동 화면(여러 기능이 한 화면 파일을 함께 소유해 직접 선택에서만 서로를 요구하는 간선)은 허브 분해 H1~H6 뒤 하나도 없다.
    //   다시 필요해지면 기능 파일 스키마에 선언 자리를 두고 그 행으로 간선과 화면 생존 시험을 함께 둔다.
    sharedTables, bundleEdges, sharedUi: [], uiDependencies, jointFrontend, requiredForeignKeys, optionalForeignKeys, userReasons, presets,
    integrates: [...integrationsOf('core', core), ...modules.flatMap(module => integrationsOf(module.id, module))],
    registrationOnlyEvents: [...registrationEventsOf('core', core), ...modules.flatMap(module => registrationEventsOf(module.id, module))],
    registrationOnlyContributions: [...core.registrationOnly.contributions, ...modules.flatMap(module => module.registrationOnly.contributions)]
      .map(row => ({ path: row.path, reason: row.reason })),
    registrationOnlyPorts: [...registrationPortsOf('core', core), ...modules.flatMap(module => registrationPortsOf(module.id, module))],
  };

  const areaIds = new Set(core.presentation.areas.map(area => area.id));
  for (const module of modules) if (!areaIds.has(module.presentation.area)) fail(`${module.id}.json names an unknown area: ${module.presentation.area}`);
  const gateOwners = {};
  const rbacSurfaces = {};
  const codeGroupOwners = {};
  const guidance = {};
  for (const [owner, value] of [['core', core], ...modules.map(module => [module.id, module])]) {
    for (const row of value.unassignedPermissions) {
      if (Object.hasOwn(guidance, row.code)) fail(`unassigned permission guidance is declared twice: ${row.code}`);
      guidance[row.code] = { owner, bundle: row.bundle, protected: row.protected, effect: row.effect };
    }
  }
  for (const module of modules) {
    for (const gate of module.owns.gates) {
      if (Object.hasOwn(gateOwners, gate.file)) fail(`gate is owned twice: ${gate.file}`);
      // 빠진 기능을 함께 요구하는 게이트는 생성기가 지웠다. 소유에 그대로 두어 아래 기대치 대조가 지워진 게이트로 센다.
      for (const other of gate.alsoRequires) if (!excluded(other)) knownTarget(module.id, other, 'gates');
      gateOwners[gate.file] = [module.id, ...gate.alsoRequires];
    }
    for (const surface of module.owns.rbacMatrix?.surfaces ?? []) {
      if (Object.hasOwn(rbacSurfaces, surface)) fail(`RBAC surface is owned twice: ${surface}`);
      rbacSurfaces[surface] = module.id;
    }
    for (const group of module.owns.commonCodeGroups) {
      if (Object.hasOwn(codeGroupOwners, group)) fail(`common code group is owned twice: ${group}`);
      codeGroupOwners[group] = module.id;
    }
  }
  // 필수 기반이 읽는 그룹(2026-10-20). 참조 데이터는 기능 소유(codeGroupOwners)만 보고 나머지를 core 로 싣으므로 따로 둔다 —
  //   소유 표에 core 를 넣으면 참조 데이터 계획이 core 를 '선택하지 않은 기능'으로 보고 그 그룹을 지운다.
  const coreCodeGroups = [...core.owns.commonCodeGroups];
  for (const group of coreCodeGroups) if (Object.hasOwn(codeGroupOwners, group)) fail(`common code group is owned twice: ${group}`);
  const extras = {
    presentation: {
      areas: core.presentation.areas.map(area => ({ id: area.id, label: area.label,
        domains: modules.filter(module => module.presentation.area === area.id).sort((left, right) => left.presentation.order - right.presentation.order)
          .map(module => module.id) })),
      summaries: Object.fromEntries(modules.map(module => [module.id, module.presentation.summary])),
      presetLabels: Object.fromEntries(presetsFile.presets.map(preset => [preset.id, preset.label])),
    },
    unassigned: guidance,
    gateOwners,
    rbac: { file: RBAC,
      domains: modules.filter(module => module.owns.rbacMatrix).map(module => module.id), surfaces: rbacSurfaces },
    markerBlocks: composerMarkerDeclarations(files).rows,
    codeGroupOwners,
    coreCodeGroups,
    presetExpectations: Object.fromEntries(presetsFile.presets.map(preset => [preset.id, { description: preset.description,
      gates: preset.expected.gates.map(row => ({ ...row })), gateRemovalRules: preset.expected.gateRemovalRules.map(row => ({ ...row })),
      javaCascade: [...preset.expected.javaCascade] }])),
  };
  for (const preset of presetsFile.presets) {
    const expected = sorted(preset.expected.gates.map(row => row.file));
    const derived = derivedRemovedGates(extras, preset.domains);
    // 생성물의 기대치는 원본 기준이라 뺀 기능이 소유한 게이트(그 기능 파일은 이 트리에 없다)까지 담는다. 이 트리로 계산한 게이트가
    //   한 번씩 모두 기대치에 있는지만 본다. 원본은 정렬한 배열 전체가 같아야 한다(같은 게이트가 두 번 계산되는 선언도 거부한다).
    const differs = scope ? derived.some(file => !expected.includes(file)) || new Set(derived).size !== derived.length
      : JSON.stringify(expected) !== JSON.stringify(derived);
    if (differs) {
      const missing = derived.filter(file => !expected.includes(file));
      const stale = scope ? [] : expected.filter(file => !derived.includes(file));
      const twice = [...new Set(derived.filter((file, index) => derived.indexOf(file) !== index))];
      fail(`preset ${preset.id} expected gates differ from gate ownership (missing: ${missing.join(', ') || '-'}; stale: ${stale.join(', ') || '-'}${twice.length ? `; derived twice: ${twice.join(', ')}` : ''})`);
    }
  }
  return { files, declarations, extras };
}

/**
 * 프런트 마커 블록 선언(11단계 C6). 마커 토큰은 블록을 소유한 기능 id 다 — 블록은 그 기능이 구성에 있을 때만 남고, 소유를 따로 적지
 * 않는다(종전 pack 토큰은 소유 표가 기능으로 옮겼다). 기능 파일의 owns.markerBlocks 가 파일별 블록 수·이행 단계·사유를 적는다. 필수
 * 기반은 늘 있으므로 core.json 에는 마커가 없다. `files` 는 readComposerModuleFiles 결과(파일 이름 → 값)다. 프런트 투영은 생성물에서도
 * 이것을 읽는다 — 생성물의 config/modules 에는 구성의 기능 파일만 있고, 남은 마커도 그 기능의 것뿐이다. 돌려주는 값:
 * - features: 마커 토큰으로 쓸 수 있는 기능 id 집합
 * - declared: `파일\u0000기능` 집합(투영이 선언 없는 블록을 거부한다)
 * - rows: { file, feature, blocks, step, reason } — 파일·기능 순(마커 래칫이 실측과 대조한다)
 * 한 기능이 같은 파일을 두 번 적으면 실패한다.
 */
export function composerMarkerDeclarations(files) {
  const features = new Set();
  const declared = new Set();
  const rows = [];
  for (const [name, value] of Object.entries(files)) {
    if ([MODULES_SCHEMA, CORE_FILE, PRESETS_FILE].includes(name)) continue;
    features.add(value.id);
    for (const block of value.owns.markerBlocks) {
      const key = `${block.file}\u0000${value.id}`;
      if (declared.has(key)) fail(`marker blocks are declared twice: ${block.file}/${value.id}`);
      declared.add(key);
      rows.push({ file: block.file, feature: value.id, blocks: block.blocks, step: block.step, reason: block.reason });
    }
  }
  rows.sort((left, right) => byCodeUnits(left.file, right.file) || byCodeUnits(left.feature, right.feature));
  return { features, declared, rows };
}

/**
 * 마커 래칫: 기능 파일의 마커 선언(composerMarkerDeclarations 의 rows)과 실측(파일 → 기능 → 블록 수)의 정확한 대조. 블록 하나가 늘거나
 * 줄어도, 선언 없는 블록이나 마커 없는 선언이 남아도, 단계·사유가 비거나 블록 수가 양의 정수가 아니어도 위반이다. 위반 문장 목록을 돌려준다.
 */
export function markerDeclarationViolations(rows, measured) {
  const violations = [];
  const declared = new Map();
  for (const row of rows) {
    const key = `${row.file}/${row.feature}`;
    if (declared.has(key)) violations.push(`같은 파일·기능의 선언이 두 번 있다: ${key}`);
    declared.set(key, row);
    if (!row.step?.trim() || !row.reason?.trim()) violations.push(`단계나 사유가 빈 선언: ${key}`);
    if (!Number.isInteger(row.blocks) || row.blocks < 1) violations.push(`블록 수가 양의 정수가 아니다: ${key}`);
  }
  for (const [file, counts] of measured) {
    for (const [feature, count] of Object.entries(counts)) {
      const row = declared.get(`${file}/${feature}`);
      if (!row) violations.push(`기능 파일에 선언이 없는 마커 블록: ${file}/${feature} 실측 ${count}`);
      else if (row.blocks !== count) violations.push(`블록 수가 기능 파일 선언과 다르다: ${file}/${feature} 실측 ${count} · 선언 ${row.blocks}`);
    }
  }
  for (const row of rows) if (!Object.hasOwn(measured.get(row.file) ?? {}, row.feature)) violations.push(`마커가 없는 선언: ${row.file}/${row.feature}`);
  return violations;
}

/**
 * 생성기 투영이 읽는 기능 소유(11단계 C3). Java 투영의 제외 기능과 지원 파일을 기능 파일에서 얻는다 — 시작 구성과 직접 선택이 같은
 * 소유로 투영된다. `modules` 는 loadComposerModules 결과다. 지원 파일은 선언을 검사하며 푼다(supportFileOwners) — 잘못된 선언은
 * 여기서 실패하고, 생성기와 정밀 점검이 같은 자리에서 실패한다. `rbac` 은 선택 기능 RBAC 매트릭스의 표면 소유(기능 파일의
 * owns.rbacMatrix)다 — Java 투영이 그 매트릭스에서 남길 단언을 고른다(projectComposerJava, 11단계 C7 에서 생성기 상수를 대신한다).
 */
export function composerOwnership(modules) {
  return { domains: Object.keys(modules.declarations.features).sort(byCodeUnits), supportFiles: modules.declarations.supportFiles(),
    rbac: modules.extras.rbac };
}

/**
 * 원본 마이그레이션이 만드는 테이블·독립 시퀀스의 소유 목록(core·기능 파일의 owns). DB 생성기가 원본 스키마 실측과 대조한다(11단계 C3) —
 * manifest pack 을 읽지 않는다. `files` 는 readComposerModuleFiles 결과(파일 이름 → 값)다.
 */
export function moduleDatabaseInventory(files) {
  const owned = Object.entries(files).filter(([name]) => ![MODULES_SCHEMA, PRESETS_FILE].includes(name)).map(([, value]) => value.owns);
  return { tables: sorted(owned.flatMap(owns => owns.tables)), sequences: sorted(owned.flatMap(owns => owns.sequences)) };
}

/**
 * 원본 마이그레이션 전체를 빈 DB 에 적용한 물리 실측(core.json 의 databaseSnapshot — 11단계 C7 에서 v1 manifest 에서 옮겼다).
 * DB 생성기가 시퀀스 수·표준 사전 행 수를, 재사용 census 가 테이블·독립 시퀀스 소유 수를 대조한다. `files` 는
 * readComposerModuleFiles 결과다. 없으면 대조할 기준이 없으므로 실패한다.
 */
export function sourceDatabaseSnapshot(files) {
  const snapshot = files[CORE_FILE]?.databaseSnapshot;
  if (!snapshot || typeof snapshot !== 'object' || !snapshot.metaRows || typeof snapshot.metaRows !== 'object') {
    fail(`${MODULES_DIRECTORY}/${CORE_FILE} 에 원본 스키마 실측(databaseSnapshot)이 없다`);
  }
  return snapshot;
}

/**
 * 소유 기능이 구성에 없는 공유 테이블을 넘겨받을 기능(테이블 → 기능). 순위가 아니라 선언 순서로 정한다 — 소유 기능 파일의
 * owns.sharedTables 에 적은 consumers 가운데 구성에 있는 첫 기능이다. 넘기지 않으면 생성물의 어느 기능도 그 테이블을 소유하지
 * 않는다(템플릿만 고른 구성의 tb_tmplt_info). 소비자가 모두 빠지면 테이블도 구성에 없어 넘기지 않는다.
 */
export function sharedTableTransfers(files, resolvedDomains) {
  const selected = new Set(resolvedDomains);
  const transfers = new Map();
  for (const [name, value] of Object.entries(files)) {
    if ([MODULES_SCHEMA, CORE_FILE, PRESETS_FILE].includes(name) || selected.has(value.id)) continue;
    for (const shared of value.owns.sharedTables) {
      const receiver = shared.consumers.find(consumer => consumer !== value.id && selected.has(consumer));
      if (receiver) transfers.set(shared.table, receiver);
    }
  }
  return transfers;
}

/**
 * 생성물의 config/modules 를 구성으로 투영한다(11단계 C3). 구성의 기능 파일·core.json 만 남기고 presets.json 에는 활성 구성 하나
 * (`active`)만 둔다. presets.json 의 `active` 필드(그 구성의 id)가 생성물 표지다(11단계 C5, detectGeneratedComposition) — 생성물의
 * 하네스·원장 계약·권한 생성기가 v1 manifest 대신 이 표지로 생성물임을 안다. 기능 파일 내용은 원본 선언 그대로다 — 빠진 기능을
 * 가리키는 연동·게이트 행도 남아, 그 기능이 이 생성물에 없다는 사실을 말한다. 소유 기능이 빠진 공유 테이블은 넘겨받는 기능의
 * owns.tables 에 더한다(sharedTableTransfers).
 * 결과는 파일 이름 → 값이고 `_schema.json` 은 넣지 않는다(원본 그대로 둔다).
 */
export function projectComposerModuleFiles(files, composition, active) {
  const selected = new Set(composition.resolvedDomains);
  const transfers = sharedTableTransfers(files, composition.resolvedDomains);
  const projected = { [CORE_FILE]: files[CORE_FILE], [PRESETS_FILE]: { ...files[PRESETS_FILE], active: active.id, presets: [active] } };
  for (const [name, value] of Object.entries(files)) {
    if ([MODULES_SCHEMA, CORE_FILE, PRESETS_FILE].includes(name) || !selected.has(value.id)) continue;
    const received = [...transfers].filter(([, receiver]) => receiver === value.id).map(([table]) => table);
    projected[name] = received.length ? { ...value, owns: { ...value.owns, tables: [...value.owns.tables, ...received] } } : value;
  }
  const missing = composition.resolvedDomains.filter(domain => !Object.hasOwn(projected, `${domain}.json`));
  if (missing.length) fail(`projected modules lack selected features: ${missing.join(', ')}`);
  return projected;
}

/**
 * 생성물 config/modules 의 기능 파일 집합·활성 구성(표지 active 포함)·테이블·독립 시퀀스 소유가 구성과 같은지 본다(생성물 무결성 검사). 위반 문장 목록을 돌려준다.
 * `names` 는 그 디렉터리의 .json 파일 이름, `read(name)` 는 그 파일의 값이다. 파일 집합이 다르면 그 한 문장만 돌려준다.
 */
export function projectedModuleViolations({ names, read, composition }) {
  const expected = [MODULES_SCHEMA, CORE_FILE, PRESETS_FILE, ...composition.resolvedDomains.map(domain => `${domain}.json`)].sort(byCodeUnits);
  const actual = [...names].sort(byCodeUnits);
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    const extra = actual.filter(name => !expected.includes(name));
    const missing = expected.filter(name => !actual.includes(name));
    return [`projected module set differs from composition (extra: ${extra.join(', ') || '-'}; missing: ${missing.join(', ') || '-'})`];
  }
  const violations = [];
  for (const domain of composition.resolvedDomains) {
    if (read(`${domain}.json`).id !== domain) violations.push(`projected module file differs from its feature id: ${domain}.json`);
  }
  const { active, presets } = read(PRESETS_FILE);
  if (active !== composition.profile || presets.length !== 1 || presets[0].id !== composition.profile
    || JSON.stringify(sorted(presets[0].domains)) !== JSON.stringify(sorted(composition.resolvedDomains))) {
    violations.push(`projected active composition differs from composition: ${composition.profile}`);
  }
  const tables = sorted([...read(CORE_FILE).owns.tables, ...composition.resolvedDomains.flatMap(domain => read(`${domain}.json`).owns.tables)]);
  if (JSON.stringify(tables) !== JSON.stringify(sorted(composition.tables))) violations.push('projected module table ownership differs from composition');
  // 독립 시퀀스도 같다(종전 생성물 manifest 의 시퀀스 inventory 검사를 옮겼다, 11단계 C5).
  const sequences = sorted([...read(CORE_FILE).owns.sequences, ...composition.resolvedDomains.flatMap(domain => read(`${domain}.json`).owns.sequences)]);
  if (JSON.stringify(sequences) !== JSON.stringify(sorted(composition.explicitSequences))) violations.push('projected module sequence ownership differs from composition');
  return violations;
}

/**
 * 생성물 표지(11단계 C5). 생성물의 presets.json 은 활성 구성 하나와 그 id 를 담은 `active` 를 둔다(projectComposerModuleFiles). 원본 저장소의
 * presets.json 에는 `active` 가 없다. 표지 하나로 투영 모드로 바꾸지 않는다 — 원본 presets.json 에 `active` 만 넣어 계획 대조를 끄는 경로를
 * 막기 위해 생성기가 쓰는 구조(시작 구성이 그 하나이고, 기능 파일이 정확히 그 구성의 기능)까지 요구한다. 생성물 lock 이 있는데 표지가 없거나,
 * 표지가 있는데 구조가 다르면 실패한다(조용히 원본으로 보지 않는다). presets.json 을 읽지 못해도 실패다.
 * 돌려주는 값: 원본이면 `{ projection: false }`, 생성물이면 `{ projection: true, profile, domains }`.
 */
export function detectGeneratedComposition(root) {
  assertNoRetiredOwnershipDeclaration(root);
  const directory = join(resolve(root), MODULES_DIRECTORY);
  const presetsFile = JSON.parse(readFileSync(join(directory, PRESETS_FILE), 'utf8'));
  if (presetsFile?.active === undefined) {
    if (existsSync(join(resolve(root), GENERATED_LOCK))) {
      fail(`${GENERATED_LOCK} 이 있는 생성물인데 ${MODULES_DIRECTORY}/${PRESETS_FILE} 에 활성 구성 표지(active)가 없다`);
    }
    return { projection: false };
  }
  const entries = Array.isArray(presetsFile.presets) ? presetsFile.presets : [];
  const features = readdirSync(directory)
    .filter(name => name.endsWith('.json') && ![MODULES_SCHEMA, CORE_FILE, PRESETS_FILE].includes(name)).sort(byCodeUnits);
  const domains = Array.isArray(entries[0]?.domains) ? entries[0].domains : [];
  if (typeof presetsFile.active !== 'string' || entries.length !== 1 || entries[0].id !== presetsFile.active
    || JSON.stringify(features) !== JSON.stringify(sorted(domains).map(domain => `${domain}.json`).sort(byCodeUnits))) {
    fail(`${PRESETS_FILE} 의 active='${presetsFile.active}' 인데 생성기 투영 구조가 아니다 `
      + `(presets=${JSON.stringify(entries.map(entry => entry?.id))}, features=${JSON.stringify(features)}) — 투영 모드로 전환하지 않는다.`);
  }
  return { projection: true, profile: presetsFile.active, domains: sorted(domains) };
}
