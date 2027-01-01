#!/usr/bin/env node
/**
 * 새 업무 기능의 등록 지점을 점검한다 — 읽기 전용.
 *
 * 새 기능 하나는 소스 밖에서도 여러 원장·생성물에 등록돼야 한다(cms 기능 f370d969c 는 127파일 가운데 수십 개가 등록·원장·
 * 생성물이었다). 빠진 등록은 push 뒤 게이트에서야 드러난다. 이 도구는 빠진 지점을 원장 경로와 함께 보이고, 지점마다
 * 누가 채우는지를 나눠 말한다.
 *
 *   사람 판정 — 검토 원장이다. 도구가 채우지 않는다(자동으로 채우면 검토 지점이 사라진다, H2·H3).
 *   생성기    — 원장에서 다시 만드는 생성물이다. 명령을 안내한다.
 *   선택 등재 — 의무가 아닌 원장이다(입력 계약 원장, PIT 범위). 등재 여부만 알린다.
 *
 * 파일을 쓰지 않는다. 판정은 evaluateRegistration(입력) 순수 함수이고, CLI 는 디스크에서 입력만 읽는다.
 *
 * 사용: node scripts/domain-registration-doctor.mjs <기능 id> [--draft] [--json]
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadComposerModules } from './composer-modules.mjs';
import { hasClassAnnotation } from './governance-gates-contract.mjs';
import { loadProjectComposerCatalog } from './project-composer-catalog.mjs';
import { apiSourceOwner, requiresClosure, sourceOwner, stripComments } from './project-composer-integrations.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATION_DIR = 'api-server/src/main/resources/db/migration';
const CONTROLLER_PREFIX = 'api-server/src/main/java/nuri/api/controller/';
/** 매핑 애노테이션(그 뒤 애노테이션·빈/주석 줄 포함) 다음 줄의 public 메서드 이름. 선언은 한 줄 안에서만 찾는다. */
const MAPPED_HANDLER = /@(?:Get|Post|Put|Patch|Delete|Request)Mapping\b[^\n]*\n((?:[ \t\r]*(?:@[^\n]*)?\n)*)[ \t]*public\s+[^(\n]*?\s(\w+)\s*\(/gu;
const ENDPOINT_MAPPING = /@(Get|Post|Put|Patch|Delete|Request)Mapping\b(?:\s*\(([^)]*)\))?[^\n]*\n(?:[ \t\r]*(?:@[^\n]*)?\n)*[ \t]*public\s+[^(\n]*?\s(\w+)\s*\(/gu;
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const HARNESS_DIR = 'api-server/src/test/java/nuri/api/harness';
/** ResponseContractLinterTest 의 생성형 이름 판정과 같은 동사들(ADR-0036). */
const CREATION_NAME = /^(?:create|insert|register|upload|send|signup|copy|submit)/u;
const SCHEMA_VALIDATION_GATESET = 'GATESET-SCHEMA-VALIDATION';
/** SecurityAuthAnnotationLinterTest 의 GUARD_CALL·findEnclosingMethod 와 같은 규칙. */
const GUARD_CALL = /\bSecurityUtil\s*\.\s*(assertOwnerByEsntlId|assertOwnerOrAdminByEsntlId|assertOwnerOrAdmin|assertAdmin|assertPermission|assertOwnerOrPermissionByEsntlId|assertOwnerOrPermission)\s*\(/gu;
const ENCLOSING_METHOD = /(?:public|protected|private|static|final|synchronized|\s)+\s+[\w.$<>\[\],?]+\s+([a-zA-Z0-9_]+)\s*\([^)]*\)\s*(?:throws\s+[\w\s,]+)?\s*\{/gu;
const GUARD_HELPER_META = Object.freeze({
  assertOwnerByEsntlId: { policy: 'STRICT_OWNER', identityAxis: 'ESNTL_ID', needsPermission: false, retired: false },
  assertOwnerOrPermissionByEsntlId: { policy: 'OWNER_OR_ADMIN', identityAxis: 'ESNTL_ID', needsPermission: true, retired: false },
  assertOwnerOrPermission: { policy: 'OWNER_OR_ADMIN', identityAxis: 'LOGIN_ID', needsPermission: true, retired: false },
  assertPermission: { policy: 'ADMIN_OR_SYSTEM', identityAxis: 'PERMISSION', needsPermission: true, retired: false },
  assertAdmin: { retired: true },
  assertOwnerOrAdmin: { retired: true },
  assertOwnerOrAdminByEsntlId: { retired: true },
});

function extractMappingPaths(rawArgs = '') {
  const args = rawArgs.trim();
  if (!args) return [''];
  const collectStrings = (text) => [...text.matchAll(/"([^"]*)"/gu)].map((match) => match[1]);
  const named = args.match(/\b(?:value|path)\s*=\s*(\{[^}]*\}|"[^"]*")/u);
  if (named) return collectStrings(named[1]);
  const leading = args.match(/^(\{[^}]*\}|"[^"]*")/u);
  if (leading) return collectStrings(leading[1]);
  return [''];
}

function joinEndpointPaths(prefix, sub) {
  const raw = `/${prefix}/${sub}`.replace(/\/+/gu, '/');
  return raw.length > 1 && raw.endsWith('/') ? raw.slice(0, -1) : raw;
}

/** 주석을 제거한 컨트롤러 소스에서 클래스 기본 경로와 메서드 매핑의 { method, path, handler } 목록을 추출한다. */
export function extractControllerEndpoints(source, declaredClass) {
  // 문자열 리터럴(매핑 경로)은 유지하고 주석만 제거한다.
  const code = stripComments(source);
  const classIdx = code.search(/\bclass\s+\w+/u);
  const header = classIdx >= 0 ? code.slice(0, classIdx) : '';
  const classMapping = [...header.matchAll(/@RequestMapping\b(?:\s*\(([^)]*)\))?/gu)].at(-1);
  const classPrefixes = classMapping ? extractMappingPaths(classMapping[1] ?? '') : [''];
  const body = classIdx >= 0 ? code.slice(classIdx) : code;
  const endpoints = [];
  const seen = new Set();
  for (const match of body.matchAll(ENDPOINT_MAPPING)) {
    const [, kind, rawArgs = '', methodName] = match;
    let methods;
    if (kind === 'Request') {
      methods = [...rawArgs.matchAll(/RequestMethod\.(GET|POST|PUT|PATCH|DELETE)\b/gu)].map((m) => m[1]);
      if (methods.length === 0) continue;
    } else {
      methods = [kind.toUpperCase()];
    }
    const subPaths = extractMappingPaths(rawArgs);
    const handler = `${declaredClass}#${methodName}`;
    for (const method of methods) {
      for (const prefix of classPrefixes) {
        for (const sub of subPaths) {
          const path = joinEndpointPaths(prefix, sub);
          const key = `${method} ${path} ${handler}`;
          if (seen.has(key)) continue;
          seen.add(key);
          endpoints.push({ method, path, handler });
        }
      }
    }
  }
  return endpoints;
}

/** 주석을 제거한 서비스 소스에서 SecurityUtil 가드 호출을 메서드별로 집계한다. */
export function extractServiceGuards(source, simpleClassName) {
  const code = stripComments(source, { strings: false });
  const byTarget = new Map();
  for (const match of code.matchAll(GUARD_CALL)) {
    const helper = match[1];
    const prefix = code.slice(0, match.index);
    let methodName = 'unknown';
    for (const methodMatch of prefix.matchAll(ENCLOSING_METHOD)) {
      methodName = methodMatch[1];
    }
    const target = `${simpleClassName}#${methodName}`;
    const entry = byTarget.get(target) ?? new Map();
    entry.set(helper, (entry.get(helper) ?? 0) + 1);
    byTarget.set(target, entry);
  }
  return [...byTarget.entries()].map(([target, counts]) => ({
    target,
    mechanisms: [...counts.entries()].map(([helper, count]) => ({ helper, count, ...GUARD_HELPER_META[helper] })),
  }));
}

function controllerDeclaredClass(path, source) {
  const pkg = source.match(/^\s*package\s+([\w.]+)\s*;/mu)?.[1] ?? '';
  const name = path.split('/').pop().replace(/\.java$/u, '');
  return pkg ? `${pkg}.${name}` : name;
}

/** 새 schema-validation 시험의 규칙 id 제안 — 클래스 이름의 낱말을 대문자 kebab 으로 잇는다. 기존 id 와 겹치면 번호를 붙인다. */
export function proposeSchemaRuleId(className, existingIds) {
  const words = className.replace(/(?:Integration)?Test$/u, '').match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/gu) ?? ['SCHEMA'];
  const base = `DB-${words.join('-').toUpperCase()}`;
  let candidate = base;
  for (let suffix = 2; existingIds.has(candidate); suffix += 1) candidate = `${base}-${suffix}`;
  return candidate;
}

export const KINDS = Object.freeze({ HUMAN: '사람 판정', GENERATED: '생성기', OPTIONAL: '선택 등재' });

/** 생성기가 다시 만드는 지점 — 판정하지 않고 명령만 안내한다. */
export const GENERATED_POINTS = Object.freeze([
  { id: 'regen', path: 'npm run regen', detail: '권한 생성물·화면 목록·URL census·슬롯·경계 census·생성 계약을 다시 만든다(검사만: npm run regen -- --check).' },
  { id: 'api-docs', path: 'api-docs.json', detail: '컨트롤러·DTO 를 바꿨으면 OpenApiDocumentationTest 정적 추출로 다시 만든다(무거운 실행, SOP §6.4).' },
  { id: 'operation-count', path: 'config/governance/operation-consumer-census.json', detail: 'node scripts/operation-consumer-census.mjs --json 의 operationCount 로 expected.operationCount 를 맞춘다.' },
]);

function readJson(root, path) {
  return JSON.parse(readFileSync(join(root, path), 'utf8'));
}

function listFiles(root, directory, predicate) {
  const absolute = join(root, directory);
  if (!existsSync(absolute)) return [];
  return readdirSync(absolute, { withFileTypes: true }).flatMap((entry) => {
    const relative = `${directory}/${entry.name}`;
    if (entry.isDirectory()) return listFiles(root, relative, predicate);
    return predicate(entry.name) ? [relative] : [];
  });
}

/** 디스크에서 판정 입력을 읽는다. 없는 파일은 null 로 둔다. */
export function loadRegistrationInputs(featureId, root = ROOT) {
  const featurePath = `config/modules/${featureId}.json`;
  // 있는지 따로 확인하지 않고 바로 읽는다(확인과 읽기 사이 경합을 두지 않는다). 없으면 null 이다.
  let feature = null;
  try {
    feature = readJson(root, featurePath);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const migrations = Object.fromEntries(listFiles(root, MIGRATION_DIR, (name) => name.endsWith('.sql'))
    .map((path) => [path, readFileSync(join(root, path), 'utf8')]));
  // 기능의 컨트롤러는 생성기와 같은 소유 판정으로 고른다(sourceOwner — 지원 파일 선언 → 디렉터리 → 참조 패키지). 그 판정은 생성기
  // 카탈로그가 있어야 하므로, 카탈로그 적재가 실패하면 그 실패를 등록 지점으로 알리고 디렉터리 규칙(apiSourceOwner)으로만 고른다.
  let ownerOf;
  let catalogError = null;
  try {
    const catalog = loadProjectComposerCatalog(root);
    const supportOwners = new Map([...loadComposerModules(root).declarations.supportFiles()].flatMap(([domain, files]) => files.map((file) => [file, domain])));
    const owner = sourceOwner(supportOwners, catalog.capabilities.map((capability) => capability.id), requiresClosure(catalog.capabilities));
    ownerOf = (path, source) => owner(path, stripComments(source, { strings: false }));
  } catch (error) {
    catalogError = error.message;
    const featureIds = listFiles(root, 'config/modules', (name) => name.endsWith('.json') && !['_schema.json', 'presets.json'].includes(name))
      .map((path) => path.split('/').pop().replace(/\.json$/u, ''));
    ownerOf = (path) => apiSourceOwner(path, featureIds);
  }
  const controllers = Object.fromEntries(listFiles(root, CONTROLLER_PREFIX.slice(0, -1), (name) => name.endsWith('.java'))
    .map((path) => [path, readFileSync(join(root, path), 'utf8')])
    .filter(([path, source]) => ownerOf(path, source) === featureId));
  const serviceDirs = [`business-app/src/main/java/nuri/business/service/${featureId}`, `business-core/src/main/java/nuri/business/service/${featureId}`];
  const services = Object.fromEntries(serviceDirs
    .flatMap((dir) => listFiles(root, dir, (name) => name.endsWith('.java')))
    .filter((path) => !path.includes('/dto/') && !path.endsWith('/SecurityUtil.java'))
    .map((path) => [path, readFileSync(join(root, path), 'utf8')]));
  const dtoFiles = listFiles(root, `business-app/src/main/java/nuri/business/service/${featureId}/dto`, (name) => name.endsWith('.java'));
  const domainTables = [...new Set(listFiles(root, `business-app/src/main/java/nuri/business/domain/${featureId}`, (name) => name.endsWith('.java'))
    .map((path) => readFileSync(join(root, path), 'utf8'))
    .filter((source) => /^\s*@Entity\b/mu.test(source))
    .map((source) => source.match(/@Table\s*\(\s*name\s*=\s*"([^"]+)"/u)?.[1]?.toLowerCase())
    .filter(Boolean))];
  // 엔티티 모집단 census 는 린터 소스의 기대 개수와 소스의 @Entity 파일 수·고유 @Table 이름 수를 견준다(같은 네 모듈의 생산 Java).
  const entitySources = ['foundation', 'business-core', 'business-app', 'api-server']
    .flatMap((module) => listFiles(root, `${module}/src/main/java`, (name) => name.endsWith('.java')))
    .map((path) => readFileSync(join(root, path), 'utf8'))
    .filter((source) => /^\s*@Entity\b/mu.test(source));
  const entityFileCount = entitySources.length;
  const entityTableCount = new Set(entitySources
    .map((source) => source.match(/@Table\s*\(\s*name\s*=\s*"([^"]+)"/u)?.[1]?.toLowerCase()).filter(Boolean)).size;
  // schema-validation 태그 시험은 게이트 원장에 손으로 등록한다. 태그 판정은 거버넌스 계약과 같은 함수를 쓴다.
  const schemaGate = readJson(root, 'config/governance/gates.json').gateSets?.find((set) => set.id === SCHEMA_VALIDATION_GATESET);
  const selector = schemaGate?.selector ?? {};
  const schemaValidation = {
    rules: (schemaGate?.rules ?? []).map(({ id, source }) => ({ id, source })),
    tagged: (selector.roots ?? []).flatMap((directory) => listFiles(root, directory, (name) => name.endsWith('.java')))
      .filter((path) => hasClassAnnotation(readFileSync(join(root, path), 'utf8'), selector.annotation, selector.value,
        path.split('/').pop().replace(/\.java$/u, ''))),
  };
  return {
    featureId,
    featurePath,
    feature,
    presets: readJson(root, 'config/modules/presets.json'),
    migrations,
    controllers,
    services,
    domainTables,
    dtoFiles,
    permissionCatalog: readJson(root, 'config/governance/permission-catalog.json'),
    authorizationPolicies: readJson(root, 'config/governance/authorization-policies.json'),
    permissionBundles: readJson(root, 'config/governance/permission-bundles.json'),
    routeLedger: readJson(root, 'config/ui-route-capabilities.json'),
    inputContractCensus: readJson(root, 'config/governance/input-contract-mirror-census.json'),
    ciWorkflow: readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8'),
    responseContractSource: readFileSync(join(root, `${HARNESS_DIR}/ResponseContractLinterTest.java`), 'utf8'),
    entityLinterSource: readFileSync(join(root, `${HARNESS_DIR}/EntityTableOwnershipLinterTest.java`), 'utf8'),
    entityFileCount,
    entityTableCount,
    schemaValidation,
    catalogError,
    // 재사용 생성물은 기대 개수를 하네스 프로필로 투영하므로 소스 상수와 견주지 않는다.
    projectedHarness: existsSync(join(root, 'config/governance/reusable-harness-profile.json')),
    // 재사용 생성물에는 IA 처분 원장과 그 계약이 없다 — 없는 시험을 가리키지 않는다.
    dispositionContract: existsSync(join(root, DISPOSITION_CONTRACT_TEST)),
  };
}

const DISPOSITION_CONTRACT_TEST = 'scripts/ui-navigation-disposition-contract.test.mjs';
const point = (kind, id, path, status, detail) => ({ kind, id, path, status, detail });

/** 등록 지점을 판정한다. status 는 ok·missing·review(사람이 볼 것)·info 다. */
export function evaluateRegistration(inputs) {
  const { featureId, featurePath, feature } = inputs;
  const points = [];
  if (!feature) {
    points.push(point(KINDS.HUMAN, 'feature-file', featurePath, 'missing', '기능 선언이 없다. 스캐폴더가 출력한 초안을 검토해 둔다(형식: config/modules/_schema.json).'));
    return { featureId, points };
  }
  points.push(point(KINDS.HUMAN, 'feature-file', featurePath, feature.id === featureId ? 'ok' : 'missing',
    feature.id === featureId ? '기능 선언이 있다.' : `기능 선언의 id(${feature.id})가 파일 이름과 다르다.`));

  const presetIds = (inputs.presets.presets ?? []).filter((preset) => (preset.domains ?? []).includes(featureId)).map((preset) => preset.id);
  points.push(point(KINDS.HUMAN, 'presets', 'config/modules/presets.json', presetIds.length > 0 ? 'ok' : 'review',
    presetIds.length > 0 ? `시작 구성 ${presetIds.join(', ')} 에 들어 있다.` : '어느 시작 구성에도 없다 — 직접 선택으로만 생성된다. 의도인지 확인한다.'));

  const tables = feature.owns?.tables ?? [];
  const migrationText = Object.values(inputs.migrations).join('\n').toLowerCase();
  for (const table of tables) {
    const created = new RegExp(`create\\s+table\\s+(?:if\\s+not\\s+exists\\s+)?(?:public\\.)?${table.toLowerCase()}\\b`).test(migrationText);
    points.push(point(KINDS.HUMAN, `table:${table}`, MIGRATION_DIR, created ? 'ok' : 'missing',
      created ? `${table} 를 만드는 마이그레이션이 있다.` : `${table} 를 만드는 마이그레이션이 없다. 컬럼은 표준 용어를 조회해 확정한다(DB 헌법 제2·9조).`));
  }

  const permissions = inputs.permissionCatalog.permissions ?? [];
  const featureCodes = permissions.filter((permission) => (feature.owns?.permissionDomains ?? []).includes(permission.domain)).map((permission) => permission.code);
  for (const domain of feature.owns?.permissionDomains ?? []) {
    const count = permissions.filter((permission) => permission.domain === domain).length;
    points.push(point(KINDS.HUMAN, `permission-domain:${domain}`, 'config/governance/permission-catalog.json', count > 0 ? 'ok' : 'missing',
      count > 0 ? `권한 도메인 ${domain} 에 권한 ${count}개가 있다.` : `권한 도메인 ${domain} 에 권한이 없다. 권한 의미(owner-only 등)를 먼저 판정한다(H3).`));
  }
  const bundled = new Set([
    ...(inputs.permissionBundles.bundles ?? []).flatMap((bundle) => bundle.permissions ?? []),
    ...(inputs.permissionBundles.excluded ?? []).map((entry) => entry.code),
  ]);
  const unbundled = featureCodes.filter((code) => !bundled.has(code));
  if (featureCodes.length > 0) {
    points.push(point(KINDS.HUMAN, 'permission-bundles', 'config/governance/permission-bundles.json', unbundled.length === 0 ? 'ok' : 'missing',
      unbundled.length === 0 ? '기능 권한이 모두 묶음이나 제외 목록에 있다.' : `묶음·제외 목록에 없는 권한: ${unbundled.join(', ')}`));
  }
  const unassignedCodes = permissions
    .filter((permission) => (feature.owns?.permissionDomains ?? []).includes(permission.domain)
      && Array.isArray(permission.defaultGroups) && permission.defaultGroups.length === 0)
    .map((permission) => permission.code);
  if (unassignedCodes.length > 0) {
    const documented = new Set((feature.unassignedPermissions ?? []).map((entry) => entry.code));
    const undocumented = unassignedCodes.filter((code) => !documented.has(code));
    points.push(point(KINDS.HUMAN, 'unassigned-permissions', featurePath, undocumented.length === 0 ? 'ok' : 'missing',
      undocumented.length === 0 ? '기본 그룹 없는 권한 안내가 모두 등재돼 있다.'
        : `unassignedPermissions 안내 누락: ${undocumented.join(', ')} — 안내를 피하려고 기본 그룹을 붙이지 않는다(H3).`));
  }

  // 소유 라우트는 경로 접두다(exactRoutes 에 든 것만 그 화면 하나) — 생성기 카탈로그와 같은 의미다.
  const exactRoutes = new Set(feature.owns?.exactRoutes ?? []);
  const covers = (prefix, route) => (exactRoutes.has(prefix) ? route === prefix : route === prefix || route.startsWith(`${prefix}/`));
  const pagePermissions = inputs.permissionCatalog.pagePermissions ?? {};
  const ledgerByRoute = new Map((inputs.routeLedger.routes ?? []).map((route) => [route.route, route]));
  const ledgerRoutes = [...ledgerByRoute.keys()];
  for (const prefix of feature.owns?.routes ?? []) {
    const screens = ledgerRoutes.filter((route) => covers(prefix, route));
    points.push(point(KINDS.HUMAN, `route-ledger:${prefix}`, 'config/ui-route-capabilities.json', screens.length > 0 ? 'ok' : 'missing',
      screens.length > 0 ? `${prefix} 아래 화면 ${screens.length}개가 라우트 원장에 있다.` : `${prefix} 아래 라우트 원장 행이 없다 — 화면(page.tsx)이 생기면 원장 행을 둔다.`));
    for (const route of screens) {
      const present = Object.hasOwn(pagePermissions, route);
      points.push(point(KINDS.HUMAN, `page-permission:${route}`, 'config/governance/permission-catalog.json', present ? 'ok' : 'missing',
        present ? `${route} 가 등재돼 있다.` : `${route}: 화면 진입 권한(pagePermissions)이 없다.`));
      const routeEntry = ledgerByRoute.get(route);
      if ((routeEntry?.routing?.kind ?? 'page') === 'page') {
        const capabilities = routeEntry?.capabilities ?? [];
        const verifiedCaps = capabilities.filter(
          (cap) => cap?.id && cap.id !== 'route-capability-review' && !(cap.evidenceFloor === 'E0' && cap.verificationStatus === 'unverified'),
        );
        points.push(point(KINDS.HUMAN, `route-capabilities:${route}`, 'config/ui-route-capabilities.json', verifiedCaps.length > 0 ? 'ok' : 'review',
          verifiedCaps.length > 0 ? `${route} 에 구체 화면 역량 ${verifiedCaps.length}개가 등재돼 있다(하류 추적·--rtm 연결 대상).`
            : `${route}: 구체 화면 역량이 없거나 자리표시(route-capability-review / E0 unverified)만 있다 — 하류 추적(trace)과 요구사항 조인(--rtm)이 역량 단위로 이어지게 역량·증거 수준(E0~E5)을 검토한다.`));
      }
    }
  }
  // IA 처분 행은 판정하지 않고 처분 원장도 읽지 않는다 — 승인 전 처분 원장을 등록되지 않은 실행 코드가 읽는 일을 처분 계약이 막고,
  // 화면마다 행이 있는지는 그 계약이 이미 센다(같은 불변식을 두 번 보지 않는다).
  if (inputs.dispositionContract && (feature.owns?.routes ?? []).length > 0) {
    points.push(point(KINDS.HUMAN, 'disposition', DISPOSITION_CONTRACT_TEST, 'review',
      '새 화면은 IA 처분 원장에 행이 있어야 한다 — 빠지면 이 계약 시험이 붉다. 행은 owner PR 리뷰로 승인한다(ADR-0007).'));
  }

  const boundHandlers = new Set((inputs.authorizationPolicies.operationBindings ?? []).map((binding) => binding.handler));
  if (inputs.catalogError) {
    points.push(point(KINDS.HUMAN, 'composer-catalog', 'config/modules/', 'missing',
      `생성기 카탈로그를 적재하지 못했다 — ${inputs.catalogError.slice(0, 300)}. 컨트롤러 귀속은 디렉터리 규칙으로만 봤다.`));
  }
  if (Object.keys(inputs.controllers).length === 0 && !feature.backend?.frontendOnly) {
    points.push(point(KINDS.HUMAN, 'controllers', CONTROLLER_PREFIX, 'review',
      `이 기능에 귀속되는 컨트롤러가 없다 — 컨트롤러는 api-server 의 ${featureId} 디렉터리 아래에 둔다(생성기 소유 규칙). 의도한 구성인지 확인한다.`));
  }
  for (const [path, source] of Object.entries(inputs.controllers)) {
    // 바인딩 대상 handler 는 가드 SpEL 이 가리키는 것과 매핑 애노테이션이 붙은 메서드를 함께 센다 — 가드 표기가 달라도 놓치지 않는다.
    const declaredClass = `${source.match(/^\s*package\s+([\w.]+)\s*;/mu)?.[1]}.${path.split('/').pop().replace(/\.java$/u, '')}`;
    const handlers = [...new Set([
      ...[...source.matchAll(/@permissionPolicy\.allowed\(authentication, '([^']+)'\)/g)].map((match) => match[1]),
      ...[...source.matchAll(MAPPED_HANDLER)].map((match) => `${declaredClass}#${match[2]}`),
    ])];
    const unbound = handlers.filter((handler) => !boundHandlers.has(handler));
    points.push(point(KINDS.HUMAN, `operation-bindings:${path}`, 'config/governance/authorization-policies.json', unbound.length === 0 ? 'ok' : 'missing',
      unbound.length === 0 ? `${handlers.length}개 handler 가 모두 바인딩돼 있다.` : `바인딩이 없는 handler: ${unbound.map((handler) => handler.split('#')[1]).join(', ')} — 미등록은 요청 거부·린터 red 다.`));
  }

  // 쓰기 엔드포인트는 method+path 단위로 endpointPolicies 에 등재돼야 한다(SecurityAuthAnnotationLinterTest).
  const endpointKey = (method, path) => `${method} ${path}`;
  const registeredEndpoints = new Set((inputs.authorizationPolicies.endpointPolicies ?? [])
    .map((entry) => endpointKey(entry.method, entry.path)));
  for (const [path, source] of Object.entries(inputs.controllers)) {
    const writeEndpoints = extractControllerEndpoints(source, controllerDeclaredClass(path, source))
      .filter((endpoint) => WRITE_METHODS.has(endpoint.method));
    if (writeEndpoints.length === 0) continue;
    const unregistered = writeEndpoints.filter((endpoint) => !registeredEndpoints.has(endpointKey(endpoint.method, endpoint.path)));
    points.push(point(KINDS.HUMAN, `endpoint-policies:${path}`, 'config/governance/authorization-policies.json',
      unregistered.length === 0 ? 'ok' : 'missing',
      unregistered.length === 0 ? `쓰기 endpoint ${writeEndpoints.length}개가 모두 endpointPolicies 에 있다.`
        : `endpointPolicies 에 없는 쓰기 endpoint: ${unregistered.map((ep) => `${ep.method} ${ep.path}`).join(', ')}`));
  }

  // 서비스의 SecurityUtil 가드 호출은 target 과 헬퍼별 호출 수까지 serviceGuardPolicies 와 맞아야 한다(퇴역 헬퍼는 즉시 금지).
  const registeredGuardsByTarget = new Map();
  for (const entry of inputs.authorizationPolicies.serviceGuardPolicies ?? []) {
    const counts = registeredGuardsByTarget.get(entry.target) ?? new Map();
    for (const mech of entry.mechanisms ?? []) {
      counts.set(mech.helper, (counts.get(mech.helper) ?? 0) + (mech.count ?? 0));
    }
    registeredGuardsByTarget.set(entry.target, counts);
  }
  for (const [path, source] of Object.entries(inputs.services ?? {})) {
    const simpleName = path.split('/').pop().replace(/\.java$/u, '');
    const guards = extractServiceGuards(source, simpleName);
    if (guards.length === 0) continue;
    const retired = guards.flatMap((g) => g.mechanisms.filter((m) => m.retired).map((m) => `${g.target}#${m.helper}`));
    const missingTargets = [];
    const countMismatches = [];
    for (const guard of guards) {
      const active = guard.mechanisms.filter((m) => !m.retired);
      if (active.length === 0) continue;
      const expectedCounts = registeredGuardsByTarget.get(guard.target);
      if (!expectedCounts) {
        missingTargets.push(guard.target);
      } else {
        for (const mech of active) {
          const expected = expectedCounts.get(mech.helper);
          if (expected !== mech.count) {
            countMismatches.push(`${guard.target}#${mech.helper}(소스 ${mech.count} != 원장 ${expected ?? 0})`);
          }
        }
      }
    }
    const issues = [];
    if (retired.length > 0) issues.push(`퇴역 헬퍼 금지: ${retired.join(', ')}`);
    if (missingTargets.length > 0) issues.push(`serviceGuardPolicies 에 없는 대상: ${missingTargets.join(', ')}`);
    if (countMismatches.length > 0) issues.push(`가드 호출 수 불일치: ${countMismatches.join(', ')}`);
    points.push(point(KINDS.HUMAN, `service-guard-policies:${path}`, 'config/governance/authorization-policies.json',
      issues.length === 0 ? 'ok' : 'missing',
      issues.length === 0 ? `가드 대상 ${guards.length}개가 모두 serviceGuardPolicies 와 일치한다.` : issues.join(' / ')));
  }

  // 생성 POST census(ADR-0036): 201 을 쓰거나 생성형 이름인 POST 는 CREATED_HANDLERS 나 200 유지 목록 어느 한쪽에 있어야 한다.
  for (const [path, source] of Object.entries(inputs.controllers)) {
    const posts = [...source.matchAll(/@PostMapping\b[^\n]*\n((?:[ \t]*@[^\n]*\n)*)[ \t]*public\s+[^(\n]*?\s(\w+)\s*\(/gu)]
      .filter((match) => CREATION_NAME.test(match[2]) || /HttpStatus\.CREATED/u.test(match[1])).map((match) => match[2]);
    if (posts.length === 0) continue;
    const key = path.startsWith(CONTROLLER_PREFIX) ? path.slice(CONTROLLER_PREFIX.length) : path;
    const unclassified = posts.filter((name) => !inputs.responseContractSource.includes(`"${key}#${name}"`));
    points.push(point(KINDS.HUMAN, `created-post-census:${path}`, `${HARNESS_DIR}/ResponseContractLinterTest.java`, unclassified.length === 0 ? 'ok' : 'missing',
      unclassified.length === 0 ? '생성 POST 가 모두 분류돼 있다.'
        : `분류되지 않은 POST: ${unclassified.join(', ')} — 새 식별자를 갖는 자원을 만들면 CREATED_HANDLERS, 행위형이면 CREATION_NAMED_KEEP_200 에 사유와 함께 둔다(ADR-0036).`));
  }
  if (tables.length > 0) {
    const constant = (name) => Number(inputs.entityLinterSource.match(new RegExp(`${name}\\s*=\\s*(\\d+)`, 'u'))?.[1]);
    const expected = { entities: constant('EXPECTED_ENTITY_COUNT'), tables: constant('EXPECTED_PHYSICAL_TABLE_COUNT') };
    const status = inputs.projectedHarness || !Number.isInteger(expected.entities) || !Number.isInteger(expected.tables) ? 'review'
      : expected.entities === inputs.entityFileCount && expected.tables === inputs.entityTableCount ? 'ok' : 'missing';
    points.push(point(KINDS.HUMAN, 'entity-census', `${HARNESS_DIR}/EntityTableOwnershipLinterTest.java`, status,
      status === 'ok' ? `엔티티 ${expected.entities}개·물리 테이블 ${expected.tables}개가 소스와 같다.`
        : status === 'missing' ? `소스는 엔티티 ${inputs.entityFileCount}개·물리 테이블 ${inputs.entityTableCount}개, 린터 기대는 ${expected.entities}개·${expected.tables}개다 — 물리 테이블 소유권을 재판정하고 엔티티·테이블·감사 형태 census 를 고친다.`
          : '엔티티 모집단·물리 테이블·감사 형태 census 를 재판정한다(재사용 생성물은 하네스 프로필의 수가 정본).'));
  }

  // 새 schema-validation 시험은 게이트 원장 등록이 빠지면 운영 계약(수 분)이나 하네스 단계에서야 붉다. 붙여 넣을 항목을 그대로 보인다.
  // 어느 기능 소유인지는 사람이 정한다 — 이 기능이 그 시험의 대상일 때만 이 기능 파일의 owns.gates 에 둔다.
  const schema = inputs.schemaValidation ?? { rules: [], tagged: [] };
  const registeredSchema = new Set(schema.rules.map(({ source }) => source));
  const ruleIds = new Set(schema.rules.map(({ id }) => id));
  const ownedGates = new Set((feature.owns?.gates ?? []).map((gate) => gate.file));
  for (const path of schema.tagged.filter((source) => !registeredSchema.has(source))) {
    const className = path.split('/').pop().replace(/\.java$/u, '');
    const id = proposeSchemaRuleId(className, ruleIds);
    ruleIds.add(id);
    const moduleEntry = ownedGates.has(path) ? '' : ` 이 기능(${featureId})의 시험이면 ${featurePath} 의 owns.gates 에 ${JSON.stringify({ file: path, alsoRequires: [] })} 를 둔다(다른 기능의 시험이면 그 기능 파일에).`;
    points.push(point(KINDS.HUMAN, `schema-gate:${className}`, 'config/governance/gates.json', 'missing',
      `@Tag("schema-validation") 시험이 게이트 원장에 없다 — ${SCHEMA_VALIDATION_GATESET} 의 rules 에 ${JSON.stringify({ id, source: path })} 를 둔다(id 는 제안이다).${moduleEntry} 그다음 npm run regen 으로 생성물·해시 결속을 다시 만든다.`));
  }

  const censusText = JSON.stringify(inputs.inputContractCensus);
  const dtoNames = inputs.dtoFiles.map((path) => path.split('/').pop().replace(/\.java$/, ''));
  const registeredDtos = dtoNames.filter((name) => censusText.includes(name));
  if (dtoNames.length > 0) {
    points.push(point(KINDS.OPTIONAL, 'input-contract', 'config/governance/input-contract-mirror-census.json', 'info',
      `요청 DTO ${dtoNames.length}개 가운데 ${registeredDtos.length}개가 입력 계약 원장에 있다. 새 쓰기 DTO 는 저장 경로를 확인한 뒤 등재한다(GAP-CONTRACT-001).`));
  }
  const pit = inputs.ciWorkflow.includes(`nuri.business.service.${featureId}.`);
  points.push(point(KINDS.OPTIONAL, 'pit-scope', '.github/workflows/ci.yml', 'info',
    pit ? 'PIT 범위에 들어 있다.' : 'PIT 범위에 없다. 핵심 서비스면 범위 추가를 검토한다(백엔드 헌법 제16조).'));

  for (const generated of GENERATED_POINTS) {
    points.push(point(KINDS.GENERATED, generated.id, generated.path, 'info', generated.detail));
  }
  points.push(point(KINDS.HUMAN, 'form-census', 'config/governance/frontend-form-validation-census.json', 'review',
    '화면에 폼이 있으면 pnpm -C frontend run check:form-validation 이 알려 주는 항목을 사람이 분류해 등재한다.'));
  return { featureId, points };
}

/**
 * 빠진 사람 판정 지점에 붙여 넣을 검토 초안을 만든다 — 읽기 전용이며 파일을 쓰지 않는다.
 * 권한 기본 그룹은 항상 빈 배열(`[]`)이고 정책·사유·효과 문장은 사람이 확정하도록 자리표시로 남긴다(H2·H3).
 */
export function buildRegistrationDrafts(inputs, report) {
  const { featureId, featurePath, feature } = inputs;
  const drafts = [];
  const missingPoints = report.points.filter((entry) => entry.status === 'missing');
  const permissions = inputs.permissionCatalog?.permissions ?? [];
  const bundled = new Set([
    ...(inputs.permissionBundles?.bundles ?? []).flatMap((bundle) => bundle.permissions ?? []),
    ...(inputs.permissionBundles?.excluded ?? []).map((entry) => entry.code),
  ]);
  const boundHandlers = new Set((inputs.authorizationPolicies?.operationBindings ?? []).map((binding) => binding.handler));
  const registeredEndpoints = new Set((inputs.authorizationPolicies?.endpointPolicies ?? [])
    .map((entry) => `${entry.method} ${entry.path}`));
  const registeredGuards = new Set((inputs.authorizationPolicies?.serviceGuardPolicies ?? []).map((entry) => entry.target));
  const draftRuleIds = new Set((inputs.schemaValidation?.rules ?? []).map((r) => r.id));

  for (const entry of missingPoints) {
    if (entry.id === 'feature-file') {
      if (feature) {
        drafts.push({
          pointId: entry.id, path: featurePath, title: '기능 선언 id 수정',
          note: `파일 이름과 일치하도록 id 를 "${featureId}" 로 고친다(현재: "${feature.id}").`,
          snippet: `"id": "${featureId}"`,
        });
        continue;
      }
      const domainDraft = {
        schemaVersion: 2,
        id: featureId,
        label: `<표시 이름: ${featureId}>`,
        presentation: { area: '<업무 영역>', order: 99, summary: '<한 줄 설명>' },
        backend: { frontendOnly: false, supportFiles: [] },
        owns: {
          tables: inputs.domainTables?.length ? inputs.domainTables : [`tb_${featureId}`],
          sequences: [], sharedTables: [], frontend: [], frontendAny: [],
          routes: [], exactRoutes: [], menuTabs: [], permissionDomains: [], gates: [],
          rbacMatrix: null, markerBlocks: [], commonCodeGroups: [],
        },
        dependsOn: [], foreignKeys: [], requires: [], integrates: [],
        registrationOnly: { events: [], contributions: [], ports: [] },
        requirements: [], unassignedPermissions: [],
      };
      drafts.push({
        pointId: entry.id, path: featurePath, title: '기능 선언 초안',
        note: '형식 정본은 config/modules/_schema.json 이다. 영역·의존·화면·권한 도메인은 사람이 확정한다.',
        snippet: JSON.stringify(domainDraft, null, 2),
      });
    } else if (entry.id.startsWith('permission-domain:')) {
      const domain = entry.id.slice('permission-domain:'.length);
      const rows = ['READ', 'CREATE', 'UPDATE', 'DELETE'].map((action) => ({
        code: `${domain}_${action}`, domain, action,
        name: `<${domain} · ${action}>`, defaultGroups: [],
      }));
      drafts.push({
        pointId: entry.id, path: entry.path, title: `권한 카탈로그 초안 (${domain})`,
        note: 'defaultGroups 는 자동 부여하지 않는다([] 유지). 필요한 행만 골라 한글명·소유 의미를 확정한다(H3).',
        snippet: JSON.stringify(rows, null, 2),
      });
    } else if (entry.id === 'permission-bundles') {
      const unbundled = permissions
        .filter((p) => (feature?.owns?.permissionDomains ?? []).includes(p.domain) && !bundled.has(p.code))
        .map((p) => ({ code: p.code, reason: '' }));
      drafts.push({
        pointId: entry.id, path: entry.path, title: '권한 묶음 제외 초안 (excluded)',
        note: 'reason 은 빈 문자열이라 그대로는 검증이 거부한다. 기존 묶음(bundles) 포함 또는 제외 사유를 사람이 확정한다(H2).',
        snippet: JSON.stringify(unbundled, null, 2),
      });
    } else if (entry.id === 'unassigned-permissions') {
      const documented = new Set((feature?.unassignedPermissions ?? []).map((row) => row.code));
      const allBundles = inputs.permissionBundles?.bundles ?? [];
      const rows = permissions
        .filter((p) => (feature?.owns?.permissionDomains ?? []).includes(p.domain)
          && Array.isArray(p.defaultGroups) && p.defaultGroups.length === 0 && !documented.has(p.code))
        .map((p) => {
          const foundBundle = allBundles.find((bundle) => (bundle.permissions ?? []).includes(p.code));
          return {
            code: p.code,
            bundle: foundBundle?.id ?? null,
            protected: Boolean(foundBundle?.protected),
            effect: '<이 권한이 허용하는 업무 효과 한 문장 — 확정 뒤 마침표를 붙임>',
          };
        });
      drafts.push({
        pointId: entry.id, path: featurePath, title: 'unassignedPermissions 초안',
        note: 'effect 는 마침표(.)가 없어 그대로는 검증이 거부한다. 사람이 문장을 확정하고 bundle/protected 를 확인한다(H2).',
        snippet: JSON.stringify(rows, null, 2),
      });
    } else if (entry.id.startsWith('operation-bindings:')) {
      const path = entry.id.slice('operation-bindings:'.length);
      const source = inputs.controllers?.[path] ?? '';
      const endpoints = extractControllerEndpoints(source, controllerDeclaredClass(path, source));
      const rows = endpoints
        .filter((ep) => !boundHandlers.has(ep.handler))
        .map((ep) => ({ method: ep.method, path: ep.path, handler: ep.handler, access: 'PERMISSION', permission: '<검토할 권한 코드>' }));
      drafts.push({
        pointId: entry.id, path: entry.path, title: `operationBindings 초안 (${path.split('/').pop()})`,
        note: 'permission 코드를 permission-catalog.json 항목과 일치시킨다.',
        snippet: JSON.stringify(rows, null, 2),
      });
    } else if (entry.id.startsWith('endpoint-policies:')) {
      const path = entry.id.slice('endpoint-policies:'.length);
      const source = inputs.controllers?.[path] ?? '';
      const rows = extractControllerEndpoints(source, controllerDeclaredClass(path, source))
        .filter((ep) => WRITE_METHODS.has(ep.method) && !registeredEndpoints.has(`${ep.method} ${ep.path}`))
        .map((ep) => ({
          method: ep.method, path: ep.path, handler: ep.handler,
          policy: '<판정 필요: AUTHENTICATED|STRICT_OWNER|OWNER_OR_ADMIN|ADMIN_OR_SYSTEM>',
          methodSecurity: `@permissionPolicy.allowed(authentication, '${ep.handler}')`,
          routeGate: 'OPERATION_PERMISSION',
        }));
      drafts.push({
        pointId: entry.id, path: entry.path, title: `endpointPolicies 초안 (${path.split('/').pop()})`,
        note: 'owner/participant/admin 의미를 먼저 판정하고 필요 시 guardRef 를 연결한다(H3).',
        snippet: JSON.stringify(rows, null, 2),
      });
    } else if (entry.id.startsWith('service-guard-policies:')) {
      const path = entry.id.slice('service-guard-policies:'.length);
      const simpleName = path.split('/').pop().replace(/\.java$/u, '');
      const guards = extractServiceGuards(inputs.services?.[path] ?? '', simpleName)
        .filter((g) => g.mechanisms.some((m) => !m.retired) && !registeredGuards.has(g.target));
      if (guards.length === 0) continue;
      const rows = guards.map((g) => {
        const active = g.mechanisms.filter((m) => !m.retired);
        return {
          target: g.target,
          policy: active[0].policy,
          mechanisms: active.map((m) => ({
            helper: m.helper, count: m.count, identityAxis: m.identityAxis,
            ...(m.needsPermission ? { permission: '<대행/필수 권한 코드>' } : {}),
          })),
        };
      });
      drafts.push({
        pointId: entry.id, path: entry.path, title: `serviceGuardPolicies 초안 (${simpleName})`,
        note: '퇴역 헬퍼는 초안에서 제외했다. 식별자 축(ESNTL_ID/LOGIN_ID)을 실제 컬럼과 대조한다.',
        snippet: JSON.stringify(rows, null, 2),
      });
    } else if (entry.id.startsWith('created-post-census:')) {
      const path = entry.id.slice('created-post-census:'.length);
      const source = inputs.controllers?.[path] ?? '';
      const key = path.startsWith(CONTROLLER_PREFIX) ? path.slice(CONTROLLER_PREFIX.length) : path;
      const posts = [...source.matchAll(/@PostMapping\b[^\n]*\n((?:[ \t]*@[^\n]*\n)*)[ \t]*public\s+[^(\n]*?\s(\w+)\s*\(/gu)]
        .filter((match) => CREATION_NAME.test(match[2]) || /HttpStatus\.CREATED/u.test(match[1]))
        .map((match) => match[2])
        .filter((name) => !inputs.responseContractSource.includes(`"${key}#${name}"`));
      drafts.push({
        pointId: entry.id, path: entry.path, title: `CREATED_HANDLERS 초안 (${path.split('/').pop()})`,
        note: '새 식별자를 갖는 자원을 만들면 CREATED_HANDLERS, 행위형이면 CREATION_NAMED_KEEP_200 에 사유와 함께 둔다(ADR-0036).',
        snippet: posts.map((name) => `CONTROLLER_PREFIX + "${key}#${name}",`).join('\n'),
      });
    } else if (entry.id === 'entity-census') {
      drafts.push({
        pointId: entry.id, path: entry.path, title: 'EntityTableOwnershipLinterTest 상수 초안',
        note: '공유 @Table 매핑·감사 컬럼(BaseEntity 또는 INSERT_ONLY_AUDIT_ENTITIES) 재판정 뒤 갱신한다(H1·H2).',
        snippet: [
          `private static final int EXPECTED_ENTITY_COUNT = ${inputs.entityFileCount};`,
          `private static final int EXPECTED_PHYSICAL_TABLE_COUNT = ${inputs.entityTableCount};`,
        ].join('\n'),
      });
    } else if (entry.id.startsWith('schema-gate:')) {
      const className = entry.id.slice('schema-gate:'.length);
      const source = (inputs.schemaValidation?.tagged ?? []).find((p) => p.endsWith(`/${className}.java`));
      if (source) {
        const id = proposeSchemaRuleId(className, draftRuleIds);
        draftRuleIds.add(id);
        const owned = new Set((feature?.owns?.gates ?? []).map((g) => g.file)).has(source);
        const body = { gatesJsonRule: { id, source }, ...(owned ? {} : { moduleOwnsGates: { file: source, alsoRequires: [] } }) };
        drafts.push({
          pointId: entry.id, path: entry.path, title: `schema-validation 게이트 초안 (${className})`,
          note: 'id 는 제안이다. 등록 뒤 npm run regen 으로 생성물·해시 결속을 맞춘다.',
          snippet: JSON.stringify(body, null, 2),
        });
      }
    }
  }
  return drafts;
}

export function formatDrafts(drafts) {
  if (drafts.length === 0) return '생성할 누락 등록 초안이 없다.';
  const lines = ['[검토 초안 — 자동 적용하지 않음. 사람이 검토 후 해당 원장에 반영]'];
  for (const draft of drafts) {
    lines.push('', `## ${draft.title} (${draft.path})`, `   ${draft.note}`, ...draft.snippet.split('\n').map((line) => `   ${line}`));
  }
  return lines.join('\n');
}

export function formatReport({ featureId, points }) {
  const lines = [`등록 점검: ${featureId}`];
  for (const kind of Object.values(KINDS)) {
    const group = points.filter((entry) => entry.kind === kind);
    if (group.length === 0) continue;
    lines.push('', `[${kind}]`);
    for (const entry of group) lines.push(`  ${entry.status.padEnd(7)} ${entry.id} — ${entry.detail} (${entry.path})`);
  }
  const missing = points.filter((entry) => entry.status === 'missing').length;
  lines.push('', missing === 0 ? '빠진 사람 판정 지점이 없다.' : `빠진 지점 ${missing}개.`);
  return lines.join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [featureId, ...flags] = process.argv.slice(2);
  if (!featureId || !/^[a-z][a-z0-9-]*$/.test(featureId)) {
    console.error('사용: node scripts/domain-registration-doctor.mjs <기능 id> [--draft] [--json]');
    process.exit(2);
  }
  const loaded = loadRegistrationInputs(featureId);
  const report = evaluateRegistration(loaded);
  const wantDraft = flags.includes('--draft');
  const drafts = wantDraft ? buildRegistrationDrafts(loaded, report) : undefined;
  if (flags.includes('--json')) {
    console.log(JSON.stringify(wantDraft ? { ...report, drafts } : report, null, 2));
  } else {
    console.log(wantDraft ? `${formatReport(report)}\n\n${formatDrafts(drafts)}` : formatReport(report));
  }
  process.exitCode = report.points.some((entry) => entry.status === 'missing') ? 1 : 0;
}
