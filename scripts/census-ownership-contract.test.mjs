// 세 원장은 같은 Java 모집단과 생성기 제거 계획을 대조한다. 한 시험 파일 안에서
// repositoryContext()의 실행 중 캐시를 공유하고 각 원장의 판정과 부정 증명은 따로 보고한다.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import {
  evaluateExpectedSurvival,
  ledgerEntries,
  ledgerViolations,
  normalize,
  readRepoJson,
  repositoryContext,
} from './pack-tagged-registry.mjs';

async function assertSurvival(path, toEntries, emptyMessage) {
  const context = await repositoryContext();
  const raw = toEntries(readRepoJson(context.root, path));
  const { entries, violations } = ledgerEntries(context, raw);
  assert.ok(entries.length === raw.length && entries.length > 0, emptyMessage);
  assert.deepEqual([...violations, ...ledgerViolations(context, entries)], []);
}

function assertWrongOwners(context, cases) {
  for (const redCase of cases) {
    const violations = evaluateExpectedSurvival({ entries: redCase.entries, compositions: context.compositions });
    assert.ok(violations.some((line) => redCase.expect.test(line)), `${redCase.name}: ${JSON.stringify(violations)}`);
  }
}

// CrossDomainCouplingLinterTest는 소유 파일과 참조 타입 소스가 모두 남은 edge만 기대한다.
const EDGE_PATH = 'config/governance/cross-domain-coupling-census.json';
const APP_SERVICE_BASE = 'business-app/src/main/java/nuri/business/service';

export function edgeLabel(edge) {
  return `${edge.file}: ${edge.owner} -> ${edge.target} [${edge.module}]`;
}

/** edge 를 판정 입력으로 편다 — 소스는 소유 파일 + 참조 타입의 main 소스. */
export function registryEdgeEntries(registry) {
  return registry.edges.map((edge) => ({ label: edgeLabel(edge), paths: [`${APP_SERVICE_BASE}/${edge.file}`], types: edge.types }));
}

test('[교차 도메인 결합] 원장 edge 가 소유대로 생성기의 실제 제거 계획에서 남고 빠진다', () =>
  assertSurvival(EDGE_PATH, registryEdgeEntries, '판정할 edge 가 비었다'));

test('[교차 도메인 결합] app→app·app→core edge 수는 원장에서 파생되고 원장은 비지 않는다', async () => {
  const { root } = await repositoryContext();
  const registry = readRepoJson(root, EDGE_PATH);
  const count = (module) => registry.edges.filter((edge) => edge.module === module).length;
  assert.equal(count('business-app') + count('business-core'), registry.edges.length, '모듈 어휘 밖 edge 가 있다');
  // app→app은 0일 수 있다. 누락·유령 edge는 Java 게이트가 정확한 집합으로 대조한다.
  assert.ok(registry.edges.length > 0, '원장이 비면 공용 메모리가 링크하는 edge 수가 vacuous 하다');
  assert.ok(count('business-core') > 0, 'app→core 축이 비면 원장이 모집단을 잃은 것이다');
});

test('[교차 도메인 결합] 부정 증명: 소유를 잘못 정하거나 참조 타입을 빠뜨리면 생성기 계획과의 대조에서 red 다', async (t) => {
  const context = await repositoryContext();
  if (context.projection) {
    t.diagnostic('투영본에는 제거 계획이 없어 합성 소유 대조를 저장소에서만 수행한다');
    return;
  }
  const registry = readRepoJson(context.root, EDGE_PATH);
  const survival = (candidate) => {
    const { entries, violations } = ledgerEntries(context, registryEdgeEntries(candidate));
    return [...violations, ...evaluateExpectedSurvival({ entries, compositions: context.compositions })];
  };
  const { entries } = ledgerEntries(context, registryEdgeEntries(registry));
  const reown = (labelStart, owner) => entries.map((entry) => (entry.label.startsWith(labelStart)
    ? { ...entry, owners: entry.sources.map(() => owner) } : entry));
  const cases = [
    {
      name: '협업 게시판 첨부 기여자 edge 를 core 소유로 본다',
      entries: reown('board/attachment/BoardAttachmentSourceContributor.java: board -> file', 'core'),
      expect: /^expected to survive in preset core: board\/attachment\/BoardAttachmentSourceContributor\.java: board -> file \[business-core\] — 생성기가 지운다/,
    },
    {
      name: '주소록 정리 리스너 edge 를 협업 쪽(게시판) 소유로 본다',
      entries: reown('addressbook/listener/AddressBookUserDeletionCleanupListener.java', 'board'),
      expect: /^expected to survive in preset collaboration: addressbook\/listener\/AddressBookUserDeletionCleanupListener\.java: addressbook -> user \[business-core\] — 생성기가 지운다/,
    },
  ];
  assertWrongOwners(context, cases);

  // 대상 타입이 소유 파일보다 먼저 빠지는 edge(문자열 속 FQN 처럼 생성기가 의존으로 보지 않는 참조). 참조 타입 소스까지 소유를 보므로
  // 협업 구성에서 대상 타입과 함께 빠진다고 기대한다 — 소유 파일만 보면 남는다고 기대해, 모든 소스가 남을 때만 edge 를 기대하는
  // Java 게이트와 갈린다.
  const stringOnly = { edges: [{ file: 'board/BoardService.java', owner: 'board', target: 'survey', module: 'business-app',
    types: ['nuri.business.service.survey.dto.SurveyInfoDto'] }] };
  const [synthetic] = ledgerEntries(context, registryEdgeEntries(stringOnly)).entries;
  assert.deepEqual(synthetic.owners, ['board', 'survey'], '소유 파일과 참조 타입 소스의 소유를 함께 본다');
  assert.deepEqual(survival(stringOnly), [], '참조 타입까지 보면 소유대로 남고 빠진다');
  const collaboration = context.compositions.find((composition) => composition.preset === 'collaboration');
  assert.ok(!collaboration.plan.removed.has(synthetic.sources[0]) && collaboration.plan.removed.has(synthetic.sources[1]),
    '협업 구성은 소유 파일을 남기고 대상 타입만 지운다 — 소유 파일만으로는 이 edge 의 부재를 말할 수 없다');

  const ghost = { edges: [{ file: 'board/NoSuchService.java', owner: 'board', target: 'user', module: 'business-core',
    types: ['nuri.business.service.user.NoSuchType'] }] };
  const ghostViolations = survival(ghost);
  assert.ok(ghostViolations.some((line) => line.includes('NoSuchService.java 가 Java 모집단에 없다')), ghostViolations.join('\n'));
  assert.ok(ghostViolations.some((line) => line.includes('NoSuchType 의 main 소스 파일이 정확히 하나가 아니다')), ghostViolations.join('\n'));
});

// InputContractMirrorLinterTest는 엔티티·DTO·중첩 항목·검증 그룹을 포함해 참조 타입이 모두 남은 표적을 검사한다.
const INPUT_PATH = 'config/governance/input-contract-mirror-census.json';
const SECTIONS = [
  'lengthBindings', 'enumBindings', 'nestedValidationBindings', 'requiredBindings',
  'requiredResponseFields', 'readOnlyBindings', 'calendarDateBindings',
];

/** 표적 항목이 참조하는 타입 이진 이름. Java 게이트의 Spec.types() 와 같은 규칙이다. */
export function specTypes(section, spec) {
  switch (section) {
    case 'lengthBindings': return [spec.entity, spec.dto];
    case 'nestedValidationBindings': return [spec.parent, spec.item];
    case 'requiredBindings': return [spec.dto, ...spec.fields.flatMap((field) => field.groups)];
    default: return [spec.dto];
  }
}

export function specLabel(section, spec) {
  const owner = spec.dto ?? spec.parent;
  return `${section} ${owner}${spec.field ? `.${spec.field}` : ''}`;
}

export function registrySpecEntries(registry) {
  return SECTIONS.flatMap((section) => registry[section].map((spec) => ({ label: specLabel(section, spec), types: specTypes(section, spec),
    section, dto: spec.dto ?? spec.parent })));
}

test('[입력 계약] 원장 표적이 소유대로 생성기의 실제 제거 계획에서 남고 빠진다', () =>
  assertSurvival(INPUT_PATH, registrySpecEntries, '판정할 표적이 비었다'));

/*
 * Java 게이트는 남은 길이·필수 표적의 DTO 집합이 같아야 하고, 응답 전용 필수 필드는 필수 표적 안에서만 검사된다. 그래서 같은 DTO 의 길이·필수·
 * 응답 전용 표적은 **어느 구성에서나 함께** 남고 빠져야 한다 — 소유 기능 집합이 같으면 그렇다.
 */
test('[입력 계약] 같은 DTO 의 길이·필수·응답 전용 표적은 소유 기능 집합이 같다(Java 게이트의 DTO 집합 대조 전제)', async (t) => {
  const context = await repositoryContext();
  if (context.projection) {
    t.diagnostic('투영본에는 소유를 계산할 카탈로그가 없다 — 같은 성질은 Java 게이트의 DTO 집합 대조가 투영본에서 직접 본다');
    return;
  }
  const registry = readRepoJson(context.root, INPUT_PATH);
  const raw = registrySpecEntries(registry);
  const { entries } = ledgerEntries(context, raw);
  const ownersBy = (section) => new Map(raw.map((row, index) => [row, entries[index]]).filter(([row]) => row.section === section)
    .map(([row, entry]) => [row.dto, JSON.stringify([...new Set(entry.owners.filter((owner) => owner !== 'core'))].sort())]));
  const length = ownersBy('lengthBindings');
  const required = ownersBy('requiredBindings');
  assert.deepEqual([...required.keys()].sort(), [...length.keys()].sort(), '필수·길이 표적의 DTO 집합이 다르다');
  const differing = [...required].filter(([dto, owners]) => length.get(dto) !== owners).map(([dto, owners]) => `${dto}: 필수 ${owners} · 길이 ${length.get(dto)}`);
  assert.deepEqual(differing, []);
  const response = [...ownersBy('requiredResponseFields')].filter(([dto, owners]) => required.get(dto) !== owners).map(([dto]) => dto);
  assert.deepEqual(response, [], '응답 전용 필수 필드의 소유가 필수 표적과 다르다');
});

test('[입력 계약] 부정 증명: 소유를 잘못 정하면 생성기 계획과의 대조에서 red 다 — 설문 오인은 설문 시작 구성이 잡는다', async (t) => {
  const context = await repositoryContext();
  if (context.projection) {
    t.diagnostic('투영본에는 제거 계획이 없어 합성 소유 대조를 저장소에서만 수행한다');
    return;
  }
  const registry = readRepoJson(context.root, INPUT_PATH);
  const { entries } = ledgerEntries(context, registrySpecEntries(registry));
  const reown = (predicate, owner) => entries.map((entry) => (predicate(entry) ? { ...entry, owners: entry.sources.map(() => owner) } : entry));
  const surveyDate = (entry) => entry.label === 'calendarDateBindings nuri.business.service.survey.dto.SurveyInfoDto';
  assert.ok(entries.some(surveyDate), '설문 날짜 표적이 원장에 있어야 이 부정 증명이 vacuous 하지 않다');
  const cases = [
    {
      name: '설문 날짜 표적을 홍보(다른 demo 기능) 소유로 본다',
      entries: reown(surveyDate, 'promotion'),
      expect: /^expected to be removed in preset survey: calendarDateBindings nuri\.business\.service\.survey\.dto\.SurveyInfoDto — 구성 밖 소유 기능 \[promotion\] 인데 생성기가 남긴다/,
    },
    {
      name: '게시판 길이 표적을 core 소유로 본다',
      entries: reown((entry) => entry.label === 'lengthBindings nuri.business.service.board.dto.BoardMasterDto', 'core'),
      expect: /^expected to survive in preset core: lengthBindings nuri\.business\.service\.board\.dto\.BoardMasterDto — 생성기가 지운다/,
    },
  ];
  assertWrongOwners(context, cases);
  // 대조군: 설문 시작 구성을 빼면 설문 오인은 보이지 않는다 — 그 구성이 이 신호를 받친다.
  assert.deepEqual(evaluateExpectedSurvival({ entries: reown(surveyDate, 'promotion'),
    compositions: context.presets.filter((row) => row.preset !== 'survey') }), [],
  '설문 시작 구성 없이도 설문 오인이 잡힌다면 그 구성이 받친다는 근거를 다시 본다');

  // 엔티티만 빠지는 표적 — 주소록 엔티티를 core DTO 와 묶으면 core 에서 빠진다고 기대하고 계획도 그렇다(참조 타입을 모두 본다).
  const mixed = { ...registry, lengthBindings: [{ entity: 'nuri.business.domain.addressbook.AddressBook', dto: 'nuri.business.service.user.dto.UserDto',
    fields: ['userId'] }], enumBindings: [], nestedValidationBindings: [], requiredBindings: [], requiredResponseFields: [], readOnlyBindings: [],
  calendarDateBindings: [] };
  const [synthetic] = ledgerEntries(context, registrySpecEntries(mixed)).entries;
  assert.deepEqual(synthetic.owners, ['addressbook', 'core']);
  assert.deepEqual(evaluateExpectedSurvival({ entries: [synthetic], compositions: context.compositions }), []);
  const ghost = { ...mixed, lengthBindings: [], readOnlyBindings: [{ dto: 'nuri.business.service.user.dto.UserDto$NoSuchNested', fields: ['x'] }] };
  assert.deepEqual(ledgerEntries(context, registrySpecEntries(ghost)).violations, [],
    '중첩 이진 이름은 바깥 클래스 소스로 해석한다 — 존재 여부는 Java 게이트의 클래스 로드가 판정한다');
});

// PrivacyAccessCensusLinterTest는 남은 타입의 항목을 검사하고 구성별 컨트롤러 하한도 확인한다.
const PRIVACY_PATH = 'config/governance/privacy-access-census.json';
const GATE_FILE = 'api-server/src/test/java/nuri/api/harness/PrivacyAccessCensusLinterTest.java';

/** 원장 항목을 (소스 파일로 확인할) 타입 단위로 편다. */
export function registryTypeEntries(registry) {
  return [
    ...registry.declaredHandlers.map((entry) => ({ types: [entry.controller], label: `${entry.controller}#${entry.method}` })),
    ...registry.sensitiveGetExemptions.map((entry) => ({ types: [entry.controller], label: `${entry.controller}#${entry.method}` })),
    ...registry.knownSensitiveResponseTypes.map((entry) => ({ types: [entry.type], label: entry.type })),
  ];
}

/** Java 게이트의 컨트롤러 하한 판정과 같은 모집단: 클래스 선언 앞에 @RequestMapping 이 붙은 main 소스. */
export function isRequestMappedController(source) {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, '');
  const classAt = code.search(/\b(?:class|interface|record|enum)\s+[A-Z]/);
  if (classAt < 0) return false;
  return /@RequestMapping\b/.test(code.slice(0, classAt));
}

test('[개인정보 접근] 원장 항목이 소유대로 생성기의 실제 제거 계획에서 남고 빠진다', () =>
  assertSurvival(PRIVACY_PATH, registryTypeEntries, '판정할 항목이 비었다'));

test('[개인정보 접근] 남는 요청 매핑 컨트롤러가 구성마다 CONTROLLER_FLOOR 이상이다', async () => {
  const { root, projection, compositions, javaFiles, readSource = (path) => readFileSync(path, 'utf8') } = await repositoryContext();
  const gateSource = readFileSync(join(root, GATE_FILE), 'utf8');
  const floor = Number(gateSource.match(/\bCONTROLLER_FLOOR\s*=\s*(\d+)\s*;/)?.[1]);
  assert.ok(Number.isInteger(floor) && floor > 0, 'CONTROLLER_FLOOR 를 게이트 소스에서 읽지 못했다');
  // 저장소 문맥은 계획이 이미 읽은 원문을 함께 쓴다(contextSourceReader). 투영본 문맥에는 그 읽기가 없어 디스크에서 읽는다.
  const controllers = javaFiles.filter((path) => normalize(path).includes('/src/main/java/')
    && isRequestMappedController(readSource(path)));
  if (projection) {
    assert.ok(controllers.length >= floor, `투영본 컨트롤러 ${controllers.length} < ${floor}`);
    return;
  }
  for (const { name, plan } of compositions) {
    const surviving = controllers.filter((path) => !plan.removed.has(path)).length;
    assert.ok(surviving >= floor, `${name} 남는 컨트롤러 ${surviving} < CONTROLLER_FLOOR ${floor}`);
  }
});

test('[개인정보 접근] 부정 증명: 소유를 잘못 정하면 생성기 계획과의 대조에서 red 다', async (t) => {
  const context = await repositoryContext();
  if (context.projection) {
    t.diagnostic('투영본에는 제거 계획이 없어 합성 소유 대조를 저장소에서만 수행한다');
    return;
  }
  const registry = readRepoJson(context.root, PRIVACY_PATH);
  const { entries } = ledgerEntries(context, registryTypeEntries(registry));
  const reown = (labelEnd, owner) => entries.map((entry) => (entry.label.endsWith(labelEnd)
    ? { ...entry, owners: entry.sources.map(() => owner) } : entry));
  const cases = [
    {
      name: '협업 SMS 수신자 조회를 core 소유로 본다',
      entries: reown('#getSmsRecipients', 'core'),
      expect: /^expected to survive in preset core: .*SmsApiController#getSmsRecipients — 생성기가 지운다/,
    },
    {
      name: 'core 사용자 조회를 주소록 소유로 본다',
      entries: reown('UserApiController#getUsers', 'addressbook'),
      expect: /^expected to be removed in preset core: .*UserApiController#getUsers — 구성 밖 소유 기능 \[addressbook\] 인데 생성기가 남긴다/,
    },
  ];
  assertWrongOwners(context, cases);
  const ghost = { ...registry, knownSensitiveResponseTypes: [...registry.knownSensitiveResponseTypes, { type: 'nuri.example.NoSuchDto' }] };
  assert.ok(ledgerEntries(context, registryTypeEntries(ghost)).violations
    .some((line) => line.startsWith('nuri.example.NoSuchDto: nuri.example.NoSuchDto 의 main 소스 파일이 정확히 하나가 아니다')));
});

test('[개인정보 접근] 컨트롤러 판정은 클래스 선언 앞의 @RequestMapping 만 센다', () => {
  assert.equal(isRequestMappedController('@RestController\n@RequestMapping("/a")\npublic class A {}'), true);
  assert.equal(isRequestMappedController('@Service\npublic class A {\n  @RequestMapping("/a") void x() {}\n}'), false);
  assert.equal(isRequestMappedController('/** @RequestMapping 설명 */\npublic class A {}'), false);
});
