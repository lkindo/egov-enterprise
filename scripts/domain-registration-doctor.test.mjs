import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildRegistrationDrafts,
  evaluateRegistration,
  extractControllerEndpoints,
  extractServiceGuards,
  formatDrafts,
  formatReport,
  KINDS,
  loadRegistrationInputs,
  proposeSchemaRuleId,
} from './domain-registration-doctor.mjs';

// 등록 점검기의 판정 논리. 점검기는 게이트가 아니라 안내 도구다 — 실제 저장소의 등록 상태는 각 원장의 계약이
// 이미 검사하므로, 여기서는 합성 입력으로 '빠진 지점을 빠졌다고 말하는가'만 고정한다(같은 불변식을 두 번 검사하지 않는다).

function inputs(overrides = {}) {
  return {
    featureId: 'probe',
    featurePath: 'config/modules/probe.json',
    feature: {
      id: 'probe',
      owns: { tables: ['tb_probe'], routes: ['/admin/probe'], exactRoutes: [], permissionDomains: ['PROBE'] },
    },
    presets: { presets: [{ id: 'demo', domains: ['probe'] }] },
    migrations: { 'V2_999__create_tb_probe.sql': 'CREATE TABLE IF NOT EXISTS tb_probe (probe_id bigint);' },
    controllers: {
      'ProbeApiController.java': "@PreAuthorize(\"@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.probe.ProbeApiController#getList')\")",
    },
    services: {},
    domainTables: ['tb_probe'],
    dtoFiles: [],
    permissionCatalog: {
      permissions: [{ code: 'PROBE_READ', domain: 'PROBE' }],
      pagePermissions: { '/admin/probe': ['PROBE_READ'] },
    },
    authorizationPolicies: {
      operationBindings: [{ handler: 'nuri.api.controller.business.probe.ProbeApiController#getList' }],
      endpointPolicies: [],
      serviceGuardPolicies: [],
    },
    permissionBundles: { bundles: [{ permissions: ['PROBE_READ'] }], excluded: [] },
    routeLedger: { routes: [{ route: '/admin/probe' }] },
    inputContractCensus: {},
    ciWorkflow: '',
    responseContractSource: '',
    entityLinterSource: 'private static final int EXPECTED_ENTITY_COUNT = 1;\nprivate static final int EXPECTED_PHYSICAL_TABLE_COUNT = 1;',
    entityFileCount: 1,
    entityTableCount: 1,
    catalogError: null,
    projectedHarness: false,
    dispositionContract: true,
    ...overrides,
  };
}

test('물리 테이블 수가 린터 기대와 다르면 엔티티 census 재판정을 빠졌다고 말한다', () => {
  assert.deepEqual(missing(evaluateRegistration(inputs({ entityTableCount: 2 }))), ['entity-census']);
});

test('매핑 애노테이션이 붙은 handler 는 가드 SpEL 이 달라도 바인딩 누락을 센다', () => {
  const controller = [
    'package nuri.api.controller.business.probe;',
    '@PreAuthorize("@permissionPolicy.allowed(authentication, \'nuri.api.controller.business.probe.ProbeApiController#getList\')")',
    '    @GetMapping',
    '    public ApiResponse<Void> getList() {',
    '    @DeleteMapping("/{id}")',
    '    @AdminOrSystem',
    '    public ApiResponse<Void> delete(@PathVariable Long id) {',
  ].join('\n');
  const report = evaluateRegistration(inputs({ controllers: { 'api-server/src/main/java/nuri/api/controller/business/probe/ProbeApiController.java': controller } }));
  const bindings = report.points.find((entry) => entry.id.startsWith('operation-bindings:'));
  assert.equal(bindings.status, 'missing');
  assert.match(bindings.detail, /바인딩이 없는 handler: delete —/);
});

test('카탈로그를 적재하지 못하면 그 실패를 빠진 지점으로, 귀속된 컨트롤러가 없으면 사람 확인으로 알린다', () => {
  const report = evaluateRegistration(inputs({ catalogError: 'unknown area', controllers: {} }));
  assert.deepEqual(missing(report), ['composer-catalog']);
  assert.equal(report.points.find((entry) => entry.id === 'controllers').status, 'review');
  // 생성물에서도 낮추지 않는다 — 생성물도 자기 범위로 카탈로그를 적재하므로(composer-modules.mjs 의 projectionScope) 남는 실패는
  // 소유 중복 같은 선언 오류다. 안내로 두면 그 오류가 생성물에서 묻힌다.
  assert.deepEqual(missing(evaluateRegistration(inputs({ catalogError: 'duplicate table owner: tb_probe (core, probe)', projectedHarness: true }))),
    ['composer-catalog']);
  assert.ok(!evaluateRegistration(inputs({ controllers: {}, feature: { id: 'probe', backend: { frontendOnly: true }, owns: { tables: [], routes: [], permissionDomains: [] } } }))
    .points.some((entry) => entry.id === 'controllers'));
});

const missing = (report) => report.points.filter((entry) => entry.status === 'missing').map((entry) => entry.id);

test('모든 사람 판정 지점이 등록된 기능은 빠진 지점이 없다', () => {
  assert.deepEqual(missing(evaluateRegistration(inputs())), []);
});

test('기능 선언이 없으면 그것만 알리고 멈춘다', () => {
  const report = evaluateRegistration(inputs({ feature: null }));
  assert.deepEqual(missing(report), ['feature-file']);
  assert.equal(report.points.length, 1);
});

test('표를 만드는 마이그레이션이 없으면 빠졌다고 말한다', () => {
  assert.deepEqual(missing(evaluateRegistration(inputs({ migrations: {} }))), ['table:tb_probe']);
});

test('소유 접두 아래 화면이 원장에 없거나 진입 권한이 없으면 빠졌다고 말한다', () => {
  assert.deepEqual(missing(evaluateRegistration(inputs({ routeLedger: { routes: [] } }))), ['route-ledger:/admin/probe']);
  assert.deepEqual(
    missing(evaluateRegistration(inputs({
      routeLedger: { routes: [{ route: '/admin/probe' }, { route: '/admin/probe/detail' }] },
    }))),
    ['page-permission:/admin/probe/detail'],
  );
});

test('IA 처분 행은 판정하지 않고 처분 계약을 가리킨다(승인 전 처분 원장을 실행 코드가 읽지 않는다)', () => {
  const report = evaluateRegistration(inputs());
  const disposition = report.points.filter((entry) => entry.id.startsWith('disposition'));
  assert.deepEqual(disposition.map((entry) => [entry.id, entry.status]), [['disposition', 'review']]);
  assert.equal(disposition[0].path, 'scripts/ui-navigation-disposition-contract.test.mjs');
  assert.match(disposition[0].detail, /owner PR 리뷰/u);
});

test('처분 계약이 없는 프로젝트(재사용 생성물)에서는 없는 시험을 가리키지 않는다', () => {
  const report = evaluateRegistration(inputs({ dispositionContract: false }));
  assert.deepEqual(report.points.filter((entry) => entry.id.startsWith('disposition')), []);
});

test('정확 라우트로 선언한 접두는 그 화면 하나만 덮는다', () => {
  const report = evaluateRegistration(inputs({
    feature: { id: 'probe', owns: { tables: [], routes: ['/admin/probe'], exactRoutes: ['/admin/probe'], permissionDomains: [] } },
    routeLedger: { routes: [{ route: '/admin/probe' }, { route: '/admin/probe/detail' }] },
  }));
  assert.ok(!report.points.some((entry) => entry.id === 'page-permission:/admin/probe/detail'));
});

test('바인딩이 없는 handler 와 묶음·제외 목록 밖의 권한을 빠졌다고 말한다', () => {
  assert.deepEqual(
    missing(evaluateRegistration(inputs({ authorizationPolicies: { operationBindings: [] } }))),
    ['operation-bindings:ProbeApiController.java'],
  );
  assert.deepEqual(
    missing(evaluateRegistration(inputs({ permissionBundles: { bundles: [], excluded: [] } }))),
    ['permission-bundles'],
  );
});

const CREATE_CONTROLLER = {
  'api-server/src/main/java/nuri/api/controller/business/probe/ProbeApiController.java': [
    '    @PostMapping',
    '    @ResponseStatus(HttpStatus.CREATED)',
    '    public ApiResponse<Long> create(@Valid @RequestBody ProbeDto.Request request) {',
    '    @PostMapping("/{id}/archive")',
    '    public ApiResponse<Void> archive(@PathVariable Long id) {',
  ].join('\n'),
};

test('분류되지 않은 생성 POST 를 빠졌다고 말하고, 행위형 POST 는 보지 않는다(ADR-0036)', () => {
  const report = evaluateRegistration(inputs({ controllers: CREATE_CONTROLLER }));
  const census = report.points.find((entry) => entry.id.startsWith('created-post-census:'));
  assert.equal(census.status, 'missing');
  assert.match(census.detail, /분류되지 않은 POST: create —/);
  assert.doesNotMatch(census.detail, /archive/);
  const classified = evaluateRegistration(inputs({ controllers: CREATE_CONTROLLER,
    responseContractSource: 'CONTROLLER_PREFIX + "business/probe/ProbeApiController.java#create",' }));
  assert.equal(classified.points.find((entry) => entry.id.startsWith('created-post-census:')).status, 'ok');
});

test('엔티티 수가 린터 기대와 다르면 census 재판정을 빠졌다고 말하고, 생성물은 사람 확인으로 둔다', () => {
  assert.equal(evaluateRegistration(inputs()).points.find((entry) => entry.id === 'entity-census').status, 'ok');
  assert.deepEqual(missing(evaluateRegistration(inputs({ entityFileCount: 2 }))), ['entity-census']);
  assert.equal(evaluateRegistration(inputs({ entityFileCount: 2, projectedHarness: true }))
    .points.find((entry) => entry.id === 'entity-census').status, 'review');
});

test('생성기 지점과 선택 등재는 판정하지 않고 안내만 한다', () => {
  const report = evaluateRegistration(inputs());
  const generated = report.points.filter((entry) => entry.kind === KINDS.GENERATED);
  assert.ok(generated.length >= 3);
  assert.ok(generated.every((entry) => entry.status === 'info'));
  assert.ok(report.points.some((entry) => entry.kind === KINDS.OPTIONAL && entry.id === 'pit-scope'));
  assert.match(formatReport(report), /빠진 사람 판정 지점이 없다/);
});

test('CLI 입력 읽기는 저장소 파일만 읽고 쓰지 않는다(실제 기능 하나로 형태만 본다)', () => {
  const report = evaluateRegistration(loadRegistrationInputs('scrap'));
  assert.equal(report.featureId, 'scrap');
  assert.ok(report.points.some((entry) => entry.id === 'feature-file' && entry.status === 'ok'));
});

// 새 schema-validation 시험(D4-1 ②): 게이트 원장에 없으면 붙여 넣을 항목을 그대로 보인다. 등록된 시험은 말하지 않는다.
test('등록되지 않은 schema-validation 시험은 게이트 원장·기능 파일에 붙여 넣을 항목과 함께 빠졌다고 말한다', () => {
  const source = 'api-server/src/test/java/nuri/api/schema/ProbeConcurrencyIntegrationTest.java';
  const registered = { id: 'DB-PROBE-EXISTING', source: 'api-server/src/test/java/nuri/api/schema/ProbeExistingIntegrationTest.java' };
  const report = evaluateRegistration(inputs({ schemaValidation: { rules: [registered], tagged: [registered.source, source] } }));
  assert.deepEqual(missing(report), ['schema-gate:ProbeConcurrencyIntegrationTest']);
  const detail = report.points.find((entry) => entry.id === 'schema-gate:ProbeConcurrencyIntegrationTest').detail;
  assert.ok(detail.includes(JSON.stringify({ id: 'DB-PROBE-CONCURRENCY', source })), detail);
  assert.ok(detail.includes(`config/modules/probe.json 의 owns.gates 에 ${JSON.stringify({ file: source, alsoRequires: [] })}`), detail);
  // 기능 파일에 이미 있으면 그 항목은 다시 말하지 않는다.
  const owned = evaluateRegistration(inputs({
    schemaValidation: { rules: [], tagged: [source] },
    feature: { id: 'probe', owns: { tables: ['tb_probe'], routes: ['/admin/probe'], exactRoutes: [], permissionDomains: ['PROBE'], gates: [{ file: source, alsoRequires: [] }] } },
  }));
  assert.doesNotMatch(owned.points.find((entry) => entry.id === 'schema-gate:ProbeConcurrencyIntegrationTest').detail, /owns\.gates/u);
  assert.deepEqual(missing(evaluateRegistration(inputs({ schemaValidation: { rules: [registered], tagged: [registered.source] } }))), []);
});

test('제안 id 는 게이트 원장의 규칙 id 형식이고 기존 id 와 겹치지 않는다', () => {
  assert.equal(proposeSchemaRuleId('ApprovalSavedLineConcurrencyIntegrationTest', new Set()), 'DB-APPROVAL-SAVED-LINE-CONCURRENCY');
  assert.equal(proposeSchemaRuleId('V2Bigint8Test', new Set()), 'DB-V-2-BIGINT-8');
  assert.equal(proposeSchemaRuleId('ProbeIntegrationTest', new Set(['DB-PROBE'])), 'DB-PROBE-2');
  for (const id of ['DB-APPROVAL-SAVED-LINE-CONCURRENCY', 'DB-PROBE-2']) assert.match(id, /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+$/u);
});

// [2026-11-10] 종전에는 여기서 실제 저장소의 태그된 schema-validation 시험이 모두 원장에 있는지도 단언했다. 같은 판정 함수(hasClassAnnotation)로
//   같은 root 를 읽는 거버넌스 계약(governance-gates-contract 의 taggedGateRegistrationErrors)이 그것을 양방향으로, 모든 태그 세트에 대해 이미
//   보고 같은 운영 계약 경로에서 돈다 — 위 머리말의 '같은 불변식을 두 번 검사하지 않는다'에 맞춰 걷었다. 점검기 자신이 태그된 시험을 찾는지만 남긴다.
test('점검기가 실제 저장소의 태그된 schema-validation 시험을 찾는다', () => {
  const { schemaValidation } = loadRegistrationInputs('scrap');
  assert.ok(schemaValidation.tagged.length > 0, 'the doctor finds tagged schema tests');
});

test('페이지 화면에 구체 역량이 없거나 자리표시(route-capability-review / E0 unverified)만 있으면 사람 검토로 알리고, 구체 역량이 있으면 ok 로 판정한다', () => {
  const placeholderCap = evaluateRegistration(inputs({
    routeLedger: { routes: [{ route: '/admin/probe', capabilities: [{ id: 'route-capability-review', evidenceFloor: 'E0', verificationStatus: 'unverified' }] }] },
  })).points.find((entry) => entry.id === 'route-capabilities:/admin/probe');
  assert.equal(placeholderCap.status, 'review');
  assert.match(placeholderCap.detail, /자리표시\(route-capability-review \/ E0 unverified\)/u);
  const withCap = evaluateRegistration(inputs({
    routeLedger: { routes: [{ route: '/admin/probe', capabilities: [{ id: 'probe.list', evidenceFloor: 'E2', verificationStatus: 'verified' }] }] },
  })).points.find((entry) => entry.id === 'route-capabilities:/admin/probe');
  assert.equal(withCap.status, 'ok');
});

test('endpointPolicies 는 쓰기 핸들러만 검사하고 주석·GET 은 제외한다', () => {
  const controllerPath = 'api-server/src/main/java/nuri/api/controller/business/probe/ProbeApiController.java';
  const controller = [
    'package nuri.api.controller.business.probe;',
    '@RequestMapping("/api/v1/probes")',
    'public class ProbeApiController {',
    '    // @PostMapping("/commented")',
    '    // public ApiResponse<Void> fake() {}',
    '    @GetMapping',
    '    public ApiResponse<Void> list() {}',
    '    @PostMapping(produces = "application/json")',
    '    // 매핑과 선언 사이 주석 줄도 건너뛴다(BoardMasterApiController 실사례).',
    '    @ResponseStatus(HttpStatus.CREATED)',
    '    public ApiResponse<Long> create() {}',
    '    @RequestMapping(value = "/{id}", method = RequestMethod.DELETE)',
    '    // 매핑 바로 아래 주석',
    '    public ApiResponse<Void> remove() {}',
    '}',
  ].join('\n');
  const endpoints = extractControllerEndpoints(controller, 'nuri.api.controller.business.probe.ProbeApiController');
  assert.deepEqual(endpoints.map((ep) => [ep.method, ep.path, ep.handler.split('#')[1]]), [
    ['GET', '/api/v1/probes', 'list'],
    ['POST', '/api/v1/probes', 'create'],
    ['DELETE', '/api/v1/probes/{id}', 'remove'],
  ]);
  const missingReport = evaluateRegistration(inputs({ controllers: { [controllerPath]: controller } }));
  const epPoint = missingReport.points.find((entry) => entry.id === `endpoint-policies:${controllerPath}`);
  assert.equal(epPoint.status, 'missing');
  assert.match(epPoint.detail, /POST \/api\/v1\/probes, DELETE \/api\/v1\/probes\/\{id\}/);
  assert.doesNotMatch(epPoint.detail, /GET|fake/);
  const okReport = evaluateRegistration(inputs({
    controllers: { [controllerPath]: controller },
    authorizationPolicies: {
      operationBindings: [],
      endpointPolicies: [
        { method: 'POST', path: '/api/v1/probes', handler: 'nuri.api.controller.business.probe.ProbeApiController#create' },
        { method: 'DELETE', path: '/api/v1/probes/{id}', handler: 'nuri.api.controller.business.probe.ProbeApiController#remove' },
      ],
      serviceGuardPolicies: [],
    },
  }));
  assert.equal(okReport.points.find((entry) => entry.id === `endpoint-policies:${controllerPath}`).status, 'ok');
});

test('serviceGuardPolicies 는 미등록 가드·호출 수 불일치·퇴역 헬퍼를 missing 으로 알리고 일치하면 ok 다', () => {
  const servicePath = 'business-app/src/main/java/nuri/business/service/probe/ProbeService.java';
  const serviceSource = [
    'public class ProbeService {',
    '    public void read(String owner) {',
    '        SecurityUtil.assertOwnerOrPermission(owner, "PROBE_READ_ALL");',
    '    }',
    '    public void remove(String owner) {',
    '        SecurityUtil.assertOwnerByEsntlId(owner);',
    '    }',
    '    public void legacy() {',
    '        SecurityUtil.assertAdmin();',
    '    }',
    '}',
  ].join('\n');
  const extracted = extractServiceGuards(serviceSource, 'ProbeService');
  assert.deepEqual(extracted.map((g) => g.target), ['ProbeService#read', 'ProbeService#remove', 'ProbeService#legacy']);
  const report = evaluateRegistration(inputs({ services: { [servicePath]: serviceSource } }));
  const guardPoint = report.points.find((entry) => entry.id === `service-guard-policies:${servicePath}`);
  assert.equal(guardPoint.status, 'missing');
  assert.match(guardPoint.detail, /퇴역 헬퍼 금지: ProbeService#legacy#assertAdmin/);
  assert.match(guardPoint.detail, /serviceGuardPolicies 에 없는 대상: ProbeService#read, ProbeService#remove/);
  const mismatchReport = evaluateRegistration(inputs({
    services: { [servicePath]: serviceSource.replace('SecurityUtil.assertAdmin();', '') },
    authorizationPolicies: {
      operationBindings: [],
      endpointPolicies: [],
      serviceGuardPolicies: [
        { target: 'ProbeService#read', mechanisms: [{ helper: 'assertOwnerOrPermission', count: 2 }] },
        { target: 'ProbeService#remove', mechanisms: [{ helper: 'assertOwnerByEsntlId', count: 1 }] },
      ],
    },
  }));
  assert.match(mismatchReport.points.find((entry) => entry.id === `service-guard-policies:${servicePath}`).detail,
    /가드 호출 수 불일치: ProbeService#read#assertOwnerOrPermission/);
  const okReport = evaluateRegistration(inputs({
    services: { [servicePath]: serviceSource.replace('SecurityUtil.assertAdmin();', '') },
    authorizationPolicies: {
      operationBindings: [],
      endpointPolicies: [],
      serviceGuardPolicies: [
        { target: 'ProbeService#read', mechanisms: [{ helper: 'assertOwnerOrPermission', count: 1 }] },
        { target: 'ProbeService#remove', mechanisms: [{ helper: 'assertOwnerByEsntlId', count: 1 }] },
      ],
    },
  }));
  assert.equal(okReport.points.find((entry) => entry.id === `service-guard-policies:${servicePath}`).status, 'ok');
  // 같은 helper 가 서로 다른 권한으로 여러 mechanism 에 나뉘어 있으면 호출 수를 합산해 비교한다.
  const splitSource = [
    'public class ProbeService {',
    '    public void check() {',
    '        SecurityUtil.assertPermission("PROBE_READ");',
    '        SecurityUtil.assertPermission("PROBE_UPDATE");',
    '    }',
    '}',
  ].join('\n');
  const splitReport = evaluateRegistration(inputs({
    services: { [servicePath]: splitSource },
    authorizationPolicies: {
      operationBindings: [],
      endpointPolicies: [],
      serviceGuardPolicies: [{
        target: 'ProbeService#check',
        mechanisms: [{ helper: 'assertPermission', count: 1 }, { helper: 'assertPermission', count: 1 }],
      }],
    },
  }));
  assert.equal(splitReport.points.find((entry) => entry.id === `service-guard-policies:${servicePath}`).status, 'ok');
});

test('unassignedPermissions 는 defaultGroups 가 빈 배열인 권한 안내 누락을 missing 으로 잡는다', () => {
  const base = inputs({
    permissionCatalog: {
      permissions: [
        { code: 'PROBE_READ', domain: 'PROBE', defaultGroups: ['ROLE_USER'] },
        { code: 'PROBE_PURGE', domain: 'PROBE', defaultGroups: [] },
      ],
      pagePermissions: { '/admin/probe': ['PROBE_READ'] },
    },
    permissionBundles: { bundles: [{ permissions: ['PROBE_READ'] }], excluded: [{ code: 'PROBE_PURGE' }] },
  });
  assert.deepEqual(missing(evaluateRegistration(base)), ['unassigned-permissions']);
  const ok = evaluateRegistration({
    ...base,
    feature: { ...base.feature, unassignedPermissions: [{ code: 'PROBE_PURGE', bundle: null, protected: false, effect: '영구 삭제한다.' }] },
  });
  assert.equal(ok.points.find((entry) => entry.id === 'unassigned-permissions').status, 'ok');
});

test('buildRegistrationDrafts 는 누락 지점별 검토 초안을 만들고 기본 그룹을 비워 둔다', () => {
  const noFeature = inputs({ feature: null, domainTables: ['tb_probe'] });
  const noFeatureDrafts = buildRegistrationDrafts(noFeature, evaluateRegistration(noFeature));
  assert.equal(noFeatureDrafts.length, 1);
  assert.deepEqual(JSON.parse(noFeatureDrafts[0].snippet).owns.tables, ['tb_probe']);

  const controllerPath = 'api-server/src/main/java/nuri/api/controller/business/probe/ProbeApiController.java';
  const servicePath = 'business-app/src/main/java/nuri/business/service/probe/ProbeService.java';
  const schemaPath = 'api-server/src/test/java/nuri/api/schema/ProbeNewIntegrationTest.java';
  const loaded = inputs({
    feature: { id: 'probe', owns: { tables: ['tb_probe'], routes: [], exactRoutes: [], permissionDomains: ['PROBE'], gates: [] } },
    permissionCatalog: { permissions: [], pagePermissions: {} },
    controllers: {
      [controllerPath]: [
        'package nuri.api.controller.business.probe;',
        '@RequestMapping("/api/v1/probes")',
        'public class ProbeApiController {',
        '    @PostMapping',
        '    @ResponseStatus(HttpStatus.CREATED)',
        '    public ApiResponse<Long> create() {}',
        '}',
      ].join('\n'),
    },
    services: { [servicePath]: 'public class ProbeService { public void save(String owner) { SecurityUtil.assertOwnerOrPermission(owner, "PROBE_UPDATE_ALL"); } }' },
    authorizationPolicies: { operationBindings: [], endpointPolicies: [], serviceGuardPolicies: [] },
    schemaValidation: { rules: [], tagged: [schemaPath] },
    entityFileCount: 2,
    entityTableCount: 2,
  });
  const drafts = buildRegistrationDrafts(loaded, evaluateRegistration(loaded));
  const byId = new Map(drafts.map((d) => [d.pointId, d]));
  const permDraft = JSON.parse(byId.get('permission-domain:PROBE').snippet);
  assert.equal(permDraft.length, 4);
  assert.ok(permDraft.every((row) => Array.isArray(row.defaultGroups) && row.defaultGroups.length === 0));
  assert.equal(JSON.parse(byId.get(`operation-bindings:${controllerPath}`).snippet)[0].path, '/api/v1/probes');
  assert.match(JSON.parse(byId.get(`endpoint-policies:${controllerPath}`).snippet)[0].policy, /판정 필요/);
  assert.equal(JSON.parse(byId.get(`service-guard-policies:${servicePath}`).snippet)[0].target, 'ProbeService#save');
  assert.match(byId.get(`created-post-census:${controllerPath}`).snippet, /business\/probe\/ProbeApiController\.java#create/);
  assert.match(byId.get('entity-census').snippet, /EXPECTED_ENTITY_COUNT = 2;/);
  assert.equal(JSON.parse(byId.get('schema-gate:ProbeNewIntegrationTest').snippet).gatesJsonRule.source, schemaPath);
  assert.match(formatDrafts(drafts), /자동 적용하지 않음/);
  assert.equal(formatDrafts([]), '생성할 누락 등록 초안이 없다.');

  const unassignedLoaded = inputs({
    permissionCatalog: {
      permissions: [
        { code: 'PROBE_PURGE', domain: 'PROBE', defaultGroups: [] },
        { code: 'PROBE_AUDIT', domain: 'PROBE', defaultGroups: [] },
      ],
      pagePermissions: {},
    },
    permissionBundles: { bundles: [{ id: 'ops', protected: true, permissions: ['PROBE_AUDIT'] }], excluded: [] },
  });
  const unassignedDrafts = buildRegistrationDrafts(unassignedLoaded, evaluateRegistration(unassignedLoaded));
  const uById = new Map(unassignedDrafts.map((d) => [d.pointId, d]));
  const bundleDraft = JSON.parse(uById.get('permission-bundles').snippet)[0];
  assert.equal(bundleDraft.code, 'PROBE_PURGE');
  assert.equal(bundleDraft.reason, '');
  const unassignedRows = JSON.parse(uById.get('unassigned-permissions').snippet);
  assert.equal(unassignedRows[0].effect.endsWith('.'), false);
  assert.equal(unassignedRows[1].bundle, 'ops');
  assert.equal(unassignedRows[1].protected, true);
  // schema-gate 초안 여러 개는 rule id 를 공유해 중복시키지 않는다.
  const multiSchema = inputs({
    schemaValidation: {
      rules: [],
      tagged: [
        'api-server/src/test/java/nuri/api/schema/ProbeTest.java',
        'api-server/src/test/java/nuri/api/schema/ProbeIntegrationTest.java',
      ],
    },
  });
  const schemaDraftIds = buildRegistrationDrafts(multiSchema, evaluateRegistration(multiSchema))
    .map((d) => JSON.parse(d.snippet).gatesJsonRule.id);
  assert.deepEqual(schemaDraftIds, ['DB-PROBE', 'DB-PROBE-2']);
});

test('실제 저장소 기존 기능(board)의 새 점검 항목은 주석 포함 매핑까지 누락·오탐 없이 일치한다', () => {
  const report = evaluateRegistration(loadRegistrationInputs('board'));
  const newPoints = report.points.filter((entry) =>
    entry.id.startsWith('endpoint-policies:')
    || entry.id.startsWith('service-guard-policies:')
    || entry.id === 'unassigned-permissions');
  assert.ok(newPoints.length > 0);
  assert.deepEqual(newPoints.filter((entry) => entry.status === 'missing'), []);
  // BoardMasterApiController#deleteBoardMasterPhysically 처럼 매핑과 선언 사이 주석이 있어도 쓰기 endpoint 로 잡힌다.
  const boardMasterPoint = newPoints.find((entry) => entry.id.endsWith('/BoardMasterApiController.java'));
  assert.ok(boardMasterPoint);
  assert.equal(boardMasterPoint.status, 'ok');
  const boardMasterSource = loadRegistrationInputs('board').controllers['api-server/src/main/java/nuri/api/controller/business/admin/content/board/BoardMasterApiController.java'];
  assert.ok(extractControllerEndpoints(boardMasterSource, 'nuri.api.controller.business.admin.content.board.BoardMasterApiController')
    .some((ep) => ep.handler.endsWith('#deleteBoardMasterPhysically')));
});
