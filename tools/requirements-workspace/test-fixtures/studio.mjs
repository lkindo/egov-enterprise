// Rule-based stand-in for the model in item store tests. Synthetic clauses carry
// their own markers, so the replies are a pure function of the request:
//   [SFR:시설 예약 신청] …   a requirement candidate of that class and name
//   <entity-def:예약> …      relates the clause to a deliverable and names its item
//   속성(예약번호, 이용 일시)  attributes of an entity item
//   (미정) …                 raises a question on the candidate
//   (미결:결제 수단) …        raises the same open point on whatever the clause yields
//   (질문:무엇으로 합니까?) …  raises that question, word for word
import { acceptDrawing, createItem, itemById, setDrawing, setItemStatus } from '../studio-model.mjs';
import { createRelations } from '../studio-relations.mjs';

export const STUDIO_MODEL = 'claude-opus-5-5';
const requirementMark = /\[([A-Z]{3}):([^\]]+)\]/, artifactMark = /<([a-z-]+):([^>]+)>/g, openMark = /\(미결:([^)]+)\)/, askMark = /\(질문:([^)]+)\)/;
const strip = text => text.replace(requirementMark, '').replace(artifactMark, '').replace(openMark, '').replace(askMark, '').replace(/속성\([^)]*\)/, '').trim();
const label = value => String(value).replace(/\s+/g, '').toLowerCase();
const openPoint = text => { const mark = text.match(openMark), ask = text.match(askMark); return [...(mark ? [`${mark[1]}이 정해지지 않았습니다. 어떻게 정합니까?`] : []), ...(ask ? [ask[1]] : [])]; };

export function classifyReply(request) {
  const clauses = [], candidates = [];
  for (const clause of request.data.clauses) {
    const requirement = clause.text.match(requirementMark), artifacts = [...clause.text.matchAll(artifactMark)].map(match => match[1]);
    clauses.push({ n: clause.n, requirement: Boolean(requirement), artifacts });
    if (requirement) candidates.push({ category: requirement[1], name: requirement[2], definition: strip(clause.text), details: [strip(clause.text)], outputs: [], verification: '', clauses: [clause.n], questions: [...(clause.text.includes('(미정)') ? [`${requirement[2]}의 미정 사항을 결정해 주세요.`] : []), ...openPoint(clause.text)] });
  }
  return { clauses, candidates };
}
export function extractReply(request) {
  const items = [];
  for (const clause of request.data.clauses) for (const match of clause.text.matchAll(artifactMark)) {
    if (match[1] !== request.data.artifact.id) continue;
    const attributes = clause.text.match(/속성\(([^)]*)\)/)?.[1].split(',').map(name => ({ name: name.trim(), description: '', type: '', required: '' })) ?? [];
    items.push({ name: match[2], fields: { description: strip(clause.text), ...(match[1] === 'entity-def' && attributes.length ? { attributes } : {}) }, clauses: [clause.n], questions: openPoint(clause.text) });
  }
  return { items };
}
/** A question repeats an earlier one when the two read the same. Tests that need another judgement pass their own `studio-group`. */
export function groupReply(request) {
  const texts = new Map(request.data.existing.map(question => [question.id, label(question.text)]));
  return { decisions: request.data.questions.map(question => ({ k: question.k, same: question.near.find(id => texts.get(id) === label(question.text)) ?? '' })) };
}
/** Same name means the same thing; anything else is new. Tests that need a conflict pass their own `merge`. */
export function mergeReply(request) {
  const names = new Map(request.data.existing.map(item => [label(item.name), item.id]));
  return { decisions: request.data.candidates.map(candidate => { const target = candidate.near.find(id => names.get(label(candidate.name)) === id); return { k: candidate.k, action: target ? 'same' : 'new', target: target ?? '', field: '', existing: '', incoming: '', note: '' }; }) };
}
export function enrichReply(request, schema) {
  const fields = {}, properties = schema.properties.fields.properties, source = request.data.clauses[0]?.text ?? '';
  for (const key of request.data.missing) {
    const shape = properties[key];
    if (!source.includes('보강 근거')) continue;
    if (shape.type === 'string') fields[key] = shape.enum ? shape.enum[1] : `보강한 ${key}`;
    else if (shape.items.type === 'string') fields[key] = [`보강한 ${key}`];
    else fields[key] = [{ [shape.items.required[0]]: `보강한 ${key}` }];
  }
  return { fields, clauses: Object.keys(fields).length ? [1] : [], question: Object.keys(fields).length ? '' : '등록한 문서에서 찾지 못했습니다. 직접 알려 주세요.' };
}

/** A field and a button, both found in the first clause, with a window in the second state. */
export function drawReply(request) {
  const part = { required: false, samples: [], action: '', basis: 'document', why: '첫 조각', clauses: request.data.clauses.length ? [1] : [], requirements: [], states: [], locked: [] };
  return { code: 'SCR-001', path: '예약', states: ['입력', '확인 창'], areas: [{ name: '입력', type: 'form', side: false, states: [] }, { name: '확인', type: 'dialog', side: false, states: [2] }],
    parts: [{ ...part, area: 1, name: request.data.screen.name, type: 'text', required: true, samples: ['예시 값'] }, { ...part, area: 1, name: '저장', type: 'main', action: '저장한다.' }, { ...part, area: 2, name: '돌아가기', type: 'button', basis: 'assumed', why: '문서에 없다.' }] };
}
/** A clerk does what the sentences say one after another; a question at the end finishes the work or sends it back. */
export function procedureReply(request) {
  const { process, sentences } = request.data, step = { kind: 'do', ways: [], inputs: '', outputs: '', clauses: request.data.clauses.length ? [1] : [], question: '' };
  return { ending: '처리 결과를 알린다.', left: [], exceptions: [{ code: '', step: 1, when: '내용이 비어 있다.', action: '담당자가 돌려보낸다.', clauses: [1] }],
    steps: [...(sentences.length ? sentences.map(sentence => sentence.text) : [process.description]).map(text => ({ ...step, actor: '담당자', text })), { ...step, actor: '시스템', kind: 'ask', text: '처리되었는가', ways: [{ when: '예', step: 0, end: '처리 완료' }, { when: '아니요', step: 1, end: '' }] }] };
}
/** The first statement is shown by the first part, the second needs an answer, and the rest have nothing to do with the screen. */
export function compareReply(request) {
  const lines = request.data.requirements.flatMap(requirement => requirement.lines);
  return { checks: lines.slice(0, 2).map((line, index) => ({ n: line.n, result: index ? 'ask' : 'shown', parts: [1], state: 0, note: '', question: index ? `‘${line.text}’을 어떻게 보입니까?` : '' })), unrelated: lines.slice(2).map(line => line.n) };
}

/**
 * Builds a runner. `overrides` replaces the reply of a phase; `seen` receives
 * every request with its size so tests can assert what was sent.
 */
export function studioRunner({ overrides = {}, seen = [] } = {}) {
  const replies = { 'studio-classify': classifyReply, 'studio-extract': extractReply, 'studio-merge': mergeReply, 'studio-group': groupReply, 'studio-enrich': enrichReply, 'studio-draw': drawReply, 'studio-procedure': procedureReply, 'studio-compare': compareReply, ...overrides };
  return async ({ request, schema, signal }) => {
    if (signal?.aborted) throw Object.assign(new Error('AI_CANCELLED'), { code: 'AI_CANCELLED' });
    seen.push({ phase: request.phase, bytes: Buffer.byteLength(JSON.stringify(request)), request });
    if (!replies[request.phase]) throw Object.assign(new Error('AI_CLI_FAILED'), { code: 'AI_CLI_FAILED' });
    const output = await replies[request.phase](request, schema, signal);
    return { output, model: STUDIO_MODEL, effort: 'high', usage: { inputTokens: 10, outputTokens: 5 } };
  };
}
/**
 * A small piece of business whose design passes every check, put straight into a store: a process, a table, a code and
 * a screen for each name in `screens`, numbered as `codes` says. Every screen answers the requirements in `answers`, which are ids.
 */
export function seedDesign(studio, { name = '시설 예약', screens = [`${name} 화면`], codes = [], answers = [], confirm = true, now = '2026-12-27T00:00:00.000Z' } = {}) {
  for (const kind of ['process-def', 'screen-def', 'table-def', 'code-def']) if (!studio.enabled.includes(kind)) studio.enabled.push(kind);
  const add = (kind, own, fields, links = []) => Object.assign(createItem(studio, { kind, name: own, fields, origin: 'user' }), links.length ? { links } : {});
  const covers = answers.map(id => itemById(studio, id).number).join(', '), table = `${name} 대장`;
  const made = { table: add('table-def', table, { description: '예약 한 건', columns: [{ name: 'RSVT_NO', logicalName: '예약번호', type: 'VARCHAR(20)', nullable: 'N', key: 'PK' }, { name: 'USE_DT', logicalName: '이용일', type: 'DATE', nullable: 'N' }, { name: 'RMK', logicalName: '비고', type: 'VARCHAR(200)', nullable: 'Y' }] }), code: add('code-def', `${name} 상태`, { description: '예약의 상태', codes: [{ code: 'REQ', name: '신청' }, { code: 'CXL', name: '취소' }] }) };
  made.screens = screens.map((screen, index) => {
    const service = `${screen} 저장`, item = add('screen-def', screen, { code: codes[index], description: '이용일을 골라 예약한다.', screenType: '입력', roles: ['시민'],
      inputs: [{ name: '이용일', type: '날짜', required: '필수', rule: '오늘부터 30일 안', error: '이용일을 골라 주세요.' }], actions: [{ name: '신청', behavior: '예약을 저장한다.', when: '이용일을 골랐을 때', server: service }, { name: '목록', behavior: '목록으로 간다.', server: '없음' }],
      services: [{ name: service, takes: '이용일', does: '예약 한 건을 신청 상태로 저장하고 예약번호를 돌려준다.', refuses: '이미 예약된 날이다.', uses: `${table} C` }], writes: [{ service, table, column: '예약번호', value: '새 번호' }, { service, table, column: 'USE_DT', value: '고른 날짜' }],
      accept: [{ kind: '정상', given: '로그인한 시민', act: '2026-12-30을 고르고 [신청]을 누른다.', shown: '예약번호가 보인다.', saved: '대장 1건, 이용일 2026-12-30', covers }, { kind: '거부', given: '2026-12-30이 이미 예약됨', act: '같은 날을 신청한다.', shown: '「이미 예약된 날입니다.」', saved: '바뀌지 않음', covers: 'EX-01' }] }, answers);
    const part = { area: 'a1', samples: [], basis: 'doc', why: '합성 자료' };
    setDrawing(studio, item, { path: '예약', states: [], areas: [{ id: 'a1', name: '신청', type: 'form' }], parts: [{ ...part, name: '이용일', type: 'date', need: true }, { ...part, name: '신청', type: 'main' }, { ...part, name: '목록', type: 'button' }] }, [], now);
    return item;
  });
  made.process = add('process-def', `${name} 처리`, { description: '시민이 시설을 예약한다.', actor: '시민', trigger: '시민이 신청한다.', ending: '예약번호를 받는다.', rules: ['하루에 한 번만 예약한다.'], absent: ['연계'],
    procedure: [{ order: '1', actor: '시민', activity: '이용일을 골라 신청한다.', screen: screens.join(', ') }, { order: '2', actor: '시스템', activity: '빈 날인가?', next: '예 → 3 / 아니오 → 종료(예약 안 함)' }, { order: '3', actor: '시스템', activity: '예약을 저장한다.', next: '종료(예약됨)' }],
    exceptions: [{ when: '이미 예약된 날이다.', at: '2', action: '저장하지 않고 알린다.', shown: '「이미 예약된 날입니다.」', code: 'EX-01' }], states: [{ from: '없음', does: '신청', to: '신청', actor: '시민', sets: '이용일' }, { from: '신청', does: '취소', to: '취소', actor: '시민' }] }, [made.code.id, ...answers]);
  for (const item of made.screens) acceptDrawing(studio, { itemId: item.id, rev: item.rev }, createRelations(studio));
  if (confirm) for (const item of [made.table, made.code, ...made.screens, made.process]) setItemStatus(studio, item.id, 'confirmed');
  return made;
}
export const clause = (id, text, locator = `${id} 위치`) => ({ id, text, locator, disposition: 'question', requirementIds: [], rationale: '합성 자료' });
export const sourceOf = (id, title, clauses) => ({ id, title, sourceType: 'rfp', classification: 'internal', locator: title, clauses });
export const CONSENT = { consent: true, model: STUDIO_MODEL, sensitivityAcknowledged: true };
