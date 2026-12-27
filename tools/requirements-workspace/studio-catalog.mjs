// Catalog for the item store (ADR-0055): the requirement record format used in
// Korean public-sector RFPs and the information-engineering deliverable types.
// Everything here is data. Screens, prompts, validation and rendering read it, so
// adding a deliverable type means adding one entry.

export const REQUIREMENT_KIND = 'requirement';
// The studio page compares the same statements with a screen, so it reads them from the same place.
export { requirementDetails, requirementLines } from './public/studio-drawing.mjs';
import { procedureGaps } from './public/studio-flow.mjs';

/** Requirement classes used by public-sector RFP requirement statements. */
export const REQUIREMENT_CATEGORIES = [
  { code: 'SFR', name: '기능 요구사항', hint: '목표 시스템이 수행해야 하거나 사용자가 할 수 있어야 하는 기능' },
  { code: 'ECR', name: '시스템 장비구성 요구사항', hint: '도입할 하드웨어·소프트웨어·네트워크의 규격과 구성' },
  { code: 'PER', name: '성능 요구사항', hint: '처리 속도·시간, 처리량, 용량, 가용성' },
  { code: 'SIR', name: '인터페이스 요구사항', hint: '다른 시스템·장비와의 연계, 사용자 인터페이스 조건' },
  { code: 'DAR', name: '데이터 요구사항', hint: '데이터 구축·전환·표준화·품질·보존' },
  { code: 'TER', name: '테스트 요구사항', hint: '시험 유형, 환경, 절차, 합격 기준' },
  { code: 'SER', name: '보안 요구사항', hint: '접근 통제, 암호화, 개인정보 보호, 감사 기록' },
  { code: 'QUR', name: '품질 요구사항', hint: '신뢰성, 사용성, 유지보수성, 이식성 등 품질 목표' },
  { code: 'COR', name: '제약사항', hint: '기술·표준·법령·일정 등 설계와 구현의 제약' },
  { code: 'PMR', name: '프로젝트 관리 요구사항', hint: '일정·위험·품질·형상 관리와 보고 체계' },
  { code: 'PSR', name: '프로젝트 지원 요구사항', hint: '교육, 기술 지원, 하자 보수, 유지 관리' },
];
export const CATEGORY_CODES = REQUIREMENT_CATEGORIES.map(category => category.code);

// `sparse` marks a field left out of a record while it is empty, so that records stored before the field existed
// keep the content, and the hashes over it, that they had. `orElse` names fields any of which makes a required one
// optional. `settled` marks what is put in order once from everything the documents say: no reading of a document adds to it.
// `whole` tells whether what a field holds can stand as it is: until then the field counts as one still to be filled.
// A column can be `settled` too: it is left out of a row while it is empty, and no reading of a document fills it.
const text = (key, label, extra = {}) => ({ key, label, type: 'text', ...extra });
const list = (key, label, extra = {}) => ({ key, label, type: 'list', ...extra });
const rows = (key, label, columns, extra = {}) => ({ key, label, type: 'rows', columns, ...extra });

// The numbers the registered documents give a record. They tie records to each other and let a reader find the same
// thing in the customer's own document.
const refs = list('refs', '문서 번호', { sparse: true, hint: '문서가 이 항목에 매긴 번호만(예: REQ-F-001). 본문에 참조로 나온 다른 항목의 번호는 적지 않음' });

/** What a design has to say before it is built (ADR-0081). People write these; no document is read for them. */
const DESIGN = { sparse: true, settled: true }, CELL = { settled: true };
const accept = (key, label, help) => rows(key, label, [['kind', '구분', { options: ['정상', '거부', '예외'] }], ['given', '이런 상태에서'], ['act', '이렇게 하면'], ['shown', '화면에 보이는 것'], ['saved', '저장되는 값'], ['covers', '확인하는 것']], { ...DESIGN, help });
/** What a screen, a batch job or an interface does on the server, what it stores and what has to be seen before it is finished. */
const build = [
  rows('services', '서버 처리', [['name', '처리'], ['takes', '받는 값'], ['does', '하는 일'], ['refuses', '거부하는 때'], ['uses', '쓰는 테이블·연계']], { ...DESIGN, help: '쓰는 테이블은 ‘예약 CU, 시설 R’처럼 이름 뒤에 하는 일(C 넣기, R 읽기, U 고치기, D 지우기)을 적습니다. 거부할 일이나 쓰는 테이블이 없으면 ‘없음’이라고 적습니다.' }),
  rows('writes', '저장하는 값', [['service', '서버 처리'], ['table', '테이블'], ['column', '컬럼'], ['value', '넣는 값']], { ...DESIGN, help: '서버 처리가 넣거나 고치는 컬럼마다 한 줄씩 적습니다.' }),
  accept('accept', '완료 조건', '개발이 끝났는지 확인하는 조건입니다. 넣는 값과 결과를 실제 값으로 적습니다. 확인하는 것에는 요구사항 번호와 예외 번호를 적습니다. 바뀌는 값이 없으면 ‘바뀌지 않음’이라고 적습니다.'),
];
/** What a person can decide a piece of business does without. */
export const ABSENT = { exceptions: '예외', tables: '테이블', states: '상태 변화', codes: '코드', interfaces: '연계' };

/** Field limits shared by validation, prompts and the editor. */
export const FIELD_LIMITS = { name: 120, text: 2000, listItems: 60, listItem: 400, rows: 60, cell: 300 };

export const REQUIREMENT_FIELDS = [
  text('category', '요구사항 분류', { required: true, options: CATEGORY_CODES }), refs,
  text('definition', '정의', { required: true }),
  list('details', '세부 내용', { required: true }),
  list('outputs', '산출 정보'),
  list('constraints', '제약·전제'),
  text('verification', '검증 방법·기준'),
  text('priority', '중요도', { options: ['상', '중', '하'] }),
];

/**
 * Deliverable types. `look` tells the model what kind of statement belongs to
 * the type; it is the only type-specific prompt text. A deliverable is a Word
 * document unless `format` says it is a list, which is an Excel file.
 */
export const ARTIFACT_TYPES = [
  { id: 'function-tree', name: '기능분해도', phase: '분석', prefix: 'FN', noun: '기능', defaultEnabled: true,
    look: '업무 기능의 이름과 상·하위 관계, 기능이 하는 일',
    fields: [text('parent', '상위 기능'), text('description', '기능 설명', { required: true })] },
  { id: 'process-def', name: '프로세스정의서', phase: '분석', prefix: 'PR', noun: '프로세스',
    look: '업무 처리 절차: 누가 무엇을 받아 어떤 규칙으로 처리해 무엇을 내는지. 용어의 뜻풀이나 규칙 한 줄만 있는 것은 프로세스가 아님',
    fields: [text('description', '프로세스 설명', { required: true }), text('actor', '수행 주체', { required: true }), text('trigger', '시작 조건'), text('ending', '끝나는 조건', { sparse: true, settled: true }),
      rows('procedure', '처리 절차', [['order', '단계'], ['actor', '누가'], ['activity', '하는 일'], ['next', '다음 단계'], ['screen', '화면', CELL], ['inputs', '받는 것'], ['outputs', '내는 것']], { ...DESIGN, whole: value => !procedureGaps(value).length, help: '판단하는 단계는 하는 일을 물음표로 끝냅니다. 다음 단계는 ‘있음 → 3 / 없음 → 종료(접수 안 함)’처럼 적고, 바로 다음 단계로 가면 비워 둡니다. 화면에는 그 일을 하는 화면이나 배치의 이름을 적고, 어느 것도 쓰지 않으면 ‘없음’이라고 적습니다. 화면에서 누른 뒤 시스템이 이어서 하는 단계는 비워 둡니다.' }),
      rows('extras', '순서와 관계없이 하는 일', [['does', '하는 일'], ['actor', '누가'], ['when', '언제'], ['screen', '화면']], DESIGN),
      rows('exceptions', '예외 처리', [['when', '이런 경우'], ['at', '단계'], ['action', '이렇게 처리한다'], ['shown', '화면에 보이는 것', CELL], ['code', '번호']], DESIGN),
      rows('states', '상태 변화', [['from', '지금 상태'], ['does', '하는 일'], ['to', '다음 상태'], ['actor', '누가'], ['sets', '함께 바뀌는 값']], DESIGN),
      list('absent', '이 업무에 없는 것', { ...DESIGN, options: Object.values(ABSENT), help: '설계 완료 점검에서 해당 없음으로 봅니다.' }), list('excludes', '이 업무에서 하지 않는 것', DESIGN), list('before', '먼저 있어야 하는 것', { ...DESIGN, help: '여러 업무가 함께 쓰는 기능처럼 개발을 시작하기 전에 있어야 하는 것입니다.' }),
      accept('accept', '업무 전체의 완료 조건', '화면을 모두 만든 뒤 처음부터 끝까지 이어서 확인하는 조건입니다. 적으면 업무 전체를 확인하는 작업이 하나 더 생깁니다.'),
      list('inputs', '입력'), list('outputs', '출력'),
      rows('stages', '단계 정의', [['order', '단계'], ['activity', '활동'], ['actor', '담당'], ['inputs', '입력'], ['outputs', '출력'], ['note', '규칙·예외']], { sparse: true, hint: '문서가 단계마다 담당·입력·출력을 적은 경우. 이때 steps에는 같은 단계를 되풀이하지 않음' }),
      list('steps', '문서에서 찾은 절차 문장', { required: true, orElse: ['procedure', 'stages'] }), list('rules', '업무 규칙'),
      rows('entityUsage', '엔터티 사용', [['entity', '엔터티'], ['usage', 'C/R/U/D']])] },
  { id: 'business-flow', name: '업무흐름도', phase: '분석', prefix: 'BF', noun: '업무 흐름',
    look: '여러 담당자·부서·시스템 사이에서 업무가 넘어가는 순서와 분기',
    fields: [text('description', '흐름 설명', { required: true }), list('participants', '참여자', { required: true }),
      rows('steps', '단계', [['order', '순서'], ['actor', '수행 주체'], ['activity', '활동'], ['next', '다음 단계·분기']], { required: true })] },
  { id: 'entity-def', name: '엔터티정의서', phase: '분석', prefix: 'EN', noun: '엔터티', defaultEnabled: true,
    look: '관리해야 하는 정보의 단위(대상·문서·거래)와 그 항목, 식별 방법, 다른 정보와의 관계',
    fields: [text('description', '엔터티 설명', { required: true }), text('identifier', '식별자'),
      rows('attributes', '속성', [['name', '속성명'], ['description', '설명'], ['type', '유형·길이'], ['required', '필수']], { required: true }),
      rows('relations', '관계', [['target', '대상 엔터티'], ['cardinality', '관계 수'], ['description', '설명']])] },
  { id: 'interface-def', name: '인터페이스정의서', phase: '분석', prefix: 'IF', noun: '인터페이스',
    look: '다른 시스템·기관과 주고받는 정보: 상대, 방향, 방식, 주기, 항목',
    fields: [text('description', '연계 설명', { required: true }), text('sender', '송신', { required: true }), text('receiver', '수신', { required: true }),
      text('method', '연계 방식'), text('cycle', '주기'), list('data', '연계 항목')] },
  { id: 'as-is', name: '현행시스템분석서', phase: '분석', prefix: 'AS', noun: '현행 분석 항목',
    look: '지금 쓰는 시스템·업무 방식의 현황과 문제점, 개선 방향',
    fields: [text('description', '현황', { required: true }), list('problems', '문제점'), list('improvements', '개선 방향')] },
  { id: 'menu-tree', name: '메뉴구조도', phase: '설계', prefix: 'MN', noun: '메뉴',
    look: '사용자에게 보이는 메뉴의 이름과 계층, 메뉴가 여는 화면, 사용할 수 있는 역할',
    fields: [text('parent', '상위 메뉴'), text('description', '메뉴 설명', { required: true }), text('screen', '연결 화면'), list('roles', '사용 역할')] },
  { id: 'screen-def', name: '화면설계서', phase: '설계', prefix: 'SC', noun: '화면', defaultEnabled: true,
    look: '화면의 번호와 목적, 입력·조회 항목, 버튼과 동작, 사용할 수 있는 역할',
    fields: [text('code', '화면 번호', { sparse: true }), text('description', '화면 설명', { required: true }), text('screenType', '화면 유형'),
      rows('inputs', '입력 항목', [['name', '항목'], ['type', '유형'], ['required', '필수'], ['note', '비고'], ['rule', '규칙', CELL], ['error', '오류 문구', CELL]], { help: '규칙이나 오류 문구가 없는 항목에는 ‘없음’이라고 적습니다.' }),
      list('outputs', '조회·출력 항목'), rows('actions', '버튼·이벤트', [['name', '이름'], ['behavior', '동작'], ['when', '누를 수 있을 때', CELL], ['who', '누가', CELL], ['server', '서버 처리', CELL]], { required: true, help: '서버 처리에는 아래 ‘서버 처리’에 적은 이름을 적고, 화면만 바뀌면 ‘없음’이라고 적습니다. 다른 화면의 서버 처리를 함께 쓰면 ‘예약 취소 (SCR-02)’처럼 그 화면을 괄호에 적습니다. 사용 역할이 여럿이면 누가 누르는지 적습니다(모두 누를 수 있으면 ‘모두’).' }),
      text('process', '관련 프로세스'), list('roles', '사용 역할'), ...build] },
  { id: 'program-list', name: '프로그램목록', phase: '설계', prefix: 'PG', noun: '프로그램', format: 'excel',
    look: '구현 단위(화면 프로그램·배치·API)의 이름과 유형, 다루는 화면과 테이블',
    fields: [text('description', '프로그램 설명', { required: true }), text('programType', '유형', { required: true }), text('screen', '관련 화면'), list('tables', '사용 테이블')] },
  { id: 'table-def', name: '테이블정의서', phase: '설계', prefix: 'TB', noun: '테이블', format: 'excel',
    look: '물리 테이블과 컬럼의 이름, 유형, 키, 널 허용',
    fields: [text('description', '테이블 설명', { required: true }), text('entity', '대응 엔터티'),
      rows('columns', '컬럼', [['name', '컬럼명'], ['logicalName', '한글명'], ['type', '유형·길이'], ['nullable', '널 허용'], ['key', '키'], ['note', '비고']], { required: true })] },
  { id: 'code-def', name: '코드정의서', phase: '설계', prefix: 'CD', noun: '코드 그룹', format: 'excel',
    look: '정해진 값 목록(구분·상태·유형 코드)과 각 값의 뜻',
    fields: [text('description', '코드 그룹 설명', { required: true }), rows('codes', '코드', [['code', '코드'], ['name', '코드명'], ['note', '비고']], { required: true })] },
  { id: 'interface-design', name: '인터페이스설계서', phase: '설계', prefix: 'ID', noun: '인터페이스 설계',
    look: '연계의 기술 명세: 프로토콜, 전문·메시지 형식, 필드, 오류 처리',
    fields: [text('description', '설계 설명', { required: true }), text('protocol', '프로토콜·방식', { required: true }), text('format', '전문·메시지 형식'),
      rows('fields', '필드', [['name', '필드'], ['type', '유형'], ['note', '비고']]), text('errorHandling', '오류 처리'), text('timing', '주고받는 때', DESIGN), ...build] },
  { id: 'batch-design', name: '배치설계서', phase: '설계', prefix: 'BT', noun: '배치 작업', format: 'excel',
    look: '정해진 시각·주기로 사람 없이 도는 작업: 주기, 입력, 출력, 실패 처리',
    fields: [text('description', '작업 설명', { required: true }), text('schedule', '실행 주기', { required: true }), list('inputs', '입력'), list('outputs', '출력'), text('errorHandling', '실패 처리'), ...build] },
// A screen has one number, its own field; every other record can carry the numbers several documents gave it.
].map(type => type.id === 'screen-def' ? type : { ...type, fields: [refs, ...type.fields] });
export const ARTIFACT_IDS = ARTIFACT_TYPES.map(type => type.id);
const TYPES = new Map(ARTIFACT_TYPES.map(type => [type.id, type]));

/** Documents rendered from other items; they hold no items of their own. */
export const DERIVED_DOCUMENTS = [
  { id: 'requirements', name: '요구사항정의서', from: [REQUIREMENT_KIND], format: 'word' },
  { id: 'requirements-sheet', name: '요구사항 목록', from: [REQUIREMENT_KIND], format: 'excel' },
  { id: 'rtm', name: '요구사항추적표', from: [REQUIREMENT_KIND], format: 'excel' },
  { id: 'work', name: '개발 작업 목록', from: [REQUIREMENT_KIND], format: 'excel' },
  { id: 'attribute-def', name: '속성정의서', from: ['entity-def'], format: 'excel' },
  { id: 'erd', name: '논리 ERD', from: ['entity-def'], format: 'text' },
  { id: 'crud-matrix', name: 'CRUD 매트릭스', from: ['process-def', 'entity-def'], format: 'excel' },
];

/** The kinds one piece of development is made for. */
export const UNIT_KINDS = ['screen-def', 'batch-design', 'interface-design'];

export const isKind = kind => kind === REQUIREMENT_KIND || TYPES.has(kind);
export const artifactType = id => TYPES.get(id) ?? null;
export const kindName = kind => kind === REQUIREMENT_KIND ? '요구사항' : TYPES.get(kind)?.name ?? kind;
export const kindPrefix = kind => kind === REQUIREMENT_KIND ? 'REQ' : TYPES.get(kind)?.prefix;
export const fieldsOf = kind => kind === REQUIREMENT_KIND ? REQUIREMENT_FIELDS : TYPES.get(kind)?.fields ?? [];

// Trimmed again after the cut so that normalising twice gives the same value.
const clean = (value, limit) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, limit).trim() : '';
/** A list entry longer than the limit is split at sentence ends, so a long statement is kept whole across entries instead of being cut. */
function pieces(value, limit) {
  let rest = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  const result = [];
  while (rest.length > limit) {
    const window = rest.slice(0, limit), cut = Math.max(window.lastIndexOf('. '), window.lastIndexOf('; '), window.lastIndexOf(', '));
    const size = cut > limit / 3 ? cut + 1 : limit;
    result.push(rest.slice(0, size).trim()); rest = rest.slice(size).trim();
  }
  if (rest) result.push(rest);
  return result;
}

/**
 * Normalises one field value to its declared shape. Unknown keys, wrong types
 * and empty entries are dropped rather than stored, so a model reply can never
 * widen an item beyond the catalog.
 */
export function normalizeField(spec, value) {
  if (spec.type === 'text') {
    const result = clean(value, FIELD_LIMITS.text);
    return spec.options && result && !spec.options.includes(result) ? '' : result;
  }
  if (!Array.isArray(value)) return [];
  if (spec.type === 'list') { const entries = [...new Set(value.flatMap(entry => pieces(entry, FIELD_LIMITS.listItem)))]; return spec.options ? spec.options.filter(option => entries.includes(option)) : entries.slice(0, FIELD_LIMITS.listItems); }
  const first = spec.columns[0][0], seen = new Set(), result = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const row = Object.fromEntries(spec.columns.map(([key, , { settled, options } = {}]) => { const cell = clean(entry[key], FIELD_LIMITS.cell); return [key, options && !options.includes(cell) ? '' : cell, settled]; }).filter(([, cell, settled]) => cell || !settled));
    const identity = JSON.stringify(row);
    if (!row[first] || seen.has(identity)) continue;
    seen.add(identity); result.push(row);
    if (result.length >= FIELD_LIMITS.rows) break;
  }
  return result;
}
export function normalizeFields(kind, fields) {
  const source = fields && typeof fields === 'object' && !Array.isArray(fields) ? fields : {};
  return Object.fromEntries(fieldsOf(kind).map(spec => [spec, normalizeField(spec, source[spec.key])]).filter(([spec, value]) => isFilled(value) || !spec.sparse).map(([spec, value]) => [spec.key, value]));
}
export const isFilled = value => Array.isArray(value) ? value.length > 0 : Boolean(value);
/** The columns worth showing for these rows: one no document fills is shown once somebody filled it. */
export const columnsOf = (spec, rows) => spec.columns.filter(([key, , extra]) => !extra?.settled || rows.some(row => row[key]));
/** What a record holds in a field; a sparse field that was left out reads as empty. */
export const valueOf = (spec, fields) => fields?.[spec.key] ?? (spec.type === 'text' ? '' : []);
/** Whether a record still has to fill this field: a required one, unless the field that stands in for it is filled, or one filled only in part. */
export const isMissing = (spec, fields) => isFilled(fields[spec.key]) ? Boolean(spec.whole) && !spec.whole(fields[spec.key]) : Boolean(spec.required) && !spec.orElse?.some(key => isFilled(fields[key]));
/** The numbers the documents gave a record. */
export const numbersOf = item => [...new Set([item.fields.code, ...(item.fields.refs ?? [])].filter(Boolean))];
export const requirementNumber = item => item.number ?? `${item.id}(초안)`;
/** The number a document prints for a record: the one the customer's documents gave it, or its own, which never changes. */
export const numberOf = item => item.kind === REQUIREMENT_KIND ? requirementNumber(item) : numbersOf(item)[0] ?? item.id;
/** The fields of a record without what is added to them for its development, which a picture of it does not show. */
export const drawnFields = (kind, fields) => Object.fromEntries(fieldsOf(kind).filter(spec => !spec.settled && spec.key in fields).map(spec => [spec.key, spec.type === 'rows' ? fields[spec.key].map(row => Object.fromEntries(spec.columns.filter(([key, , extra]) => !extra?.settled && key in row).map(([key]) => [key, row[key]]))) : fields[spec.key]]));

/** Row identity for additive merges: the first column names the row. */
export const rowKey = (spec, row) => String(row[spec.columns[0][0]] ?? '').toLowerCase();

/**
 * Additive merge used for AI contributions: text is set only where empty,
 * lists and rows gain entries. Nothing a person wrote is replaced or removed.
 */
export function mergeFieldsAdditive(kind, current, incoming) {
  const next = normalizeFields(kind, current), extra = normalizeFields(kind, incoming), changed = [], added = {}, overflow = [];
  for (const spec of fieldsOf(kind)) {
    const before = valueOf(spec, next), addition = extra[spec.key];
    if (!isFilled(addition)) continue;
    if (spec.type === 'text') { if (!before) { next[spec.key] = addition; added[spec.key] = addition; changed.push(spec.key); } continue; }
    const identity = entry => spec.type === 'list' ? entry.toLowerCase() : rowKey(spec, entry);
    const known = new Set(before.map(identity));
    const fresh = addition.filter(entry => !known.has(identity(entry)));
    if (!fresh.length) continue;
    const merged = normalizeField(spec, [...before, ...fresh]);
    // The field is full: what did not fit is reported in `overflow`, never dropped without a trace.
    if (merged.length < before.length + fresh.length) overflow.push(spec.key);
    if (merged.length === before.length) continue;
    next[spec.key] = merged; added[spec.key] = merged.slice(before.length); changed.push(spec.key);
  }
  // `added` holds only what the merge contributes, for showing a change proposal.
  return { fields: normalizeFields(kind, next), changed, added, overflow };
}

const whole = value => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
/** Field keys whose value is larger than the catalog allows, so that normalising it would lose part of it. */
export function overflowingFields(kind, fields) {
  const source = fields && typeof fields === 'object' && !Array.isArray(fields) ? fields : {}, result = [];
  for (const spec of fieldsOf(kind)) {
    const value = source[spec.key];
    if (spec.type === 'text') { if (whole(value).length > FIELD_LIMITS.text) result.push(spec.key); continue; }
    if (!Array.isArray(value)) continue;
    if (spec.type === 'list') { if (new Set(value.flatMap(entry => pieces(entry, FIELD_LIMITS.listItem))).size > FIELD_LIMITS.listItems) result.push(spec.key); continue; }
    const named = value.filter(entry => entry && typeof entry === 'object' && !Array.isArray(entry) && whole(entry[spec.columns[0][0]]));
    if (named.length > FIELD_LIMITS.rows || named.some(entry => spec.columns.some(([key]) => whole(entry[key]).length > FIELD_LIMITS.cell))) result.push(spec.key);
  }
  return result;
}
export const fieldLabels = (kind, keys) => fieldsOf(kind).filter(spec => keys.includes(spec.key)).map(spec => spec.label).join(', ');

const alike = (left, right) => whole(left).normalize('NFKC').replace(/\s+/g, '').toLowerCase() === whole(right).normalize('NFKC').replace(/\s+/g, '').toLowerCase();
const rowText = (spec, row) => spec.columns.map(([key]) => row[key]).filter(Boolean).join(' / ');
/**
 * Structured values on which two sources disagree: a short text value filled
 * differently, or a table row of the same key with a different cell. Narrative
 * text and the requirement class are left out: two documents never word a
 * description alike, and a class is a judgement, not a statement of the source.
 */
export function fieldConflicts(kind, current, incoming) {
  const now = normalizeFields(kind, current), next = normalizeFields(kind, incoming), result = [];
  for (const spec of fieldsOf(kind)) {
    if (spec.type === 'text') {
      const existing = now[spec.key] ?? '', offered = next[spec.key] ?? '', short = existing.length <= 40 && offered.length <= 40 && !['description', 'definition', 'category'].includes(spec.key);
      if (short && existing && offered && !alike(existing, offered)) result.push({ field: spec.key, existing, incoming: offered });
    } else if (spec.type === 'rows') {
      for (const row of valueOf(spec, next)) {
        const match = valueOf(spec, now).find(entry => rowKey(spec, entry) === rowKey(spec, row));
        if (match && spec.columns.some(([key]) => match[key] && row[key] && !alike(match[key], row[key]))) result.push({ field: spec.key, existing: rowText(spec, match), incoming: rowText(spec, row), rows: [row] });
      }
    }
  }
  return result;
}

/** One-line text of a field value, for prompts, search and documents. */
export function fieldText(spec, value) {
  if (!isFilled(value)) return '';
  if (spec.type === 'text') return value;
  if (spec.type === 'list') return value.join('; ');
  return value.map(row => spec.columns.map(([key]) => row[key]).filter(Boolean).join(' / ')).join('; ');
}

/** The fields a reading of a document may fill. */
export const readFields = kind => fieldsOf(kind).filter(spec => !spec.settled).map(spec => spec.type === 'rows' ? { ...spec, columns: spec.columns.filter(([, , extra]) => !extra?.settled) } : spec);
/** JSON schema of one kind's fields, for the model's structured output. */
export function fieldsSchema(kind) {
  const properties = {};
  for (const spec of readFields(kind)) {
    properties[spec.key] = spec.type === 'text' ? (spec.options ? { type: 'string', enum: ['', ...spec.options] } : { type: 'string' })
      : spec.type === 'list' ? { type: 'array', items: { type: 'string' } }
      : { type: 'array', items: { type: 'object', additionalProperties: false, properties: Object.fromEntries(spec.columns.map(([key]) => [key, { type: 'string' }])), required: [spec.columns[0][0]] } };
  }
  return { type: 'object', additionalProperties: false, properties };
}

/** Compact field guide sent to the model instead of prose instructions per type. */
export const fieldGuide = kind => readFields(kind).map(spec => `${spec.key}(${spec.label}${spec.required ? ', 필수' : ''}${spec.hint ? `, ${spec.hint}` : ''}${spec.type === 'rows' ? `: ${spec.columns.map(([key, label]) => `${key}=${label}`).join(', ')}` : spec.type === 'list' ? ': 목록' : ''}${spec.options ? `: ${spec.options.join('|')}` : ''})`).join('; ');
