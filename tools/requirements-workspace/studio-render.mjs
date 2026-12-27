// Documents of the item store (ADR-0055). A document is assembled from the
// stored items every time it is asked for; the model never writes a whole
// document, so a document's length never becomes a model request. This file says
// what a document holds, as headings, tables and pictures; how the Word or Excel
// file looks is decided in studio-office.mjs.
import { ARTIFACT_TYPES, DERIVED_DOCUMENTS, REQUIREMENT_CATEGORIES, REQUIREMENT_KIND, columnsOf, requirementDetails, requirementNumber, artifactType, fieldText, fieldsOf, isFilled, kindName, numberOf, numbersOf, valueOf } from './studio-catalog.mjs';
import { treePicture } from './public/studio-diagram.mjs';
import { procedureGaps, procedureOf } from './public/studio-flow.mjs';
import { byNumber, facts, flowBlocks, heading, lines, pairs, rowsTable, table, titled } from './studio-blocks.mjs';
import { createDesigns } from './studio-design.mjs';
import { designBlocks, packageText, withScreens, workSheets } from './studio-design-document.mjs';
import { businessAreas, clauseKey, day, itemById, itemScore, label, leftOut, missingFields, openIssues, stageTables, termReport } from './studio-model.mjs';
import { excelFile, wordFile } from './studio-office.mjs';
import { createRelations } from './studio-relations.mjs';
import { PART_TYPES, RESULTS, numbered, outline, partNumbers, statesShowing, verdict } from './public/studio-drawing.mjs';

export { day };
const fail = code => { throw Object.assign(new Error(code), { code }); };
const statusName = item => item.status === 'confirmed' ? '확정' : item.status === 'retired' ? '제외' : '초안';
const live = (studio, kind) => studio.items.filter(item => item.kind === kind && item.status !== 'retired');
/**
 * The records of one document. A submission holds what a person confirmed and nothing about the work still going on;
 * a review holds the drafts as well, with what each of them is still waiting for.
 */
const shown = (studio, context, kind) => live(studio, kind).filter(item => context.review || item.status === 'confirmed');

/** Where a clause stands in its document, without the name of the document. */
export const placeOf = clause => clause.locator.startsWith(clause.title) ? clause.locator.slice(clause.title.length).replace(/^\s*\/\s*/, '') : clause.locator;
/** Where an item's evidence points: document title and clause position, flagged when the clause text changed or is gone. */
export function describeEvidence(evidence, clauses) {
  return evidence.map(entry => {
    const clause = clauses.get(clauseKey(entry.s, entry.c));
    if (!clause) return { s: entry.s, c: entry.c, title: entry.s, at: entry.c, excerpt: '', stale: true };
    return { s: entry.s, c: entry.c, title: clause.title, at: placeOf(clause), ...(clause.section ? { section: clause.section } : {}), excerpt: clause.text.slice(0, 240), stale: clause.hash !== entry.h };
  });
}
const DATE = /(?<!\d)(20\d\d)[-./년]\s?(\d{1,2})[-./월]\s?(\d{1,2})(?!\d)/g;
/** The latest dates a clause mentions. They help a person tell which statement was decided later; the program draws no conclusion from them. */
export function clauseDates(text) {
  const found = [...text.matchAll(DATE)].map(([, year, month, date]) => `${year}-${month.padStart(2, '0')}-${date.padStart(2, '0')}`);
  // Date.parse takes 2026-02-31 as March 3, so the day has to come back unchanged.
  return [...new Set(found)].filter(date => { const time = Date.parse(date); return !Number.isNaN(time) && new Date(time).toISOString().startsWith(date); }).sort().reverse().slice(0, 3);
}
const documentName = title => title.replace(/\.[A-Za-z0-9]{2,5}$/, '');
/** Each place once: the document and the heading over it, or its position where the document has no headings. */
const sourceLines = (item, clauses) => item.evidence.length ? [...new Set(describeEvidence(item.evidence, clauses).map(entry => [documentName(entry.title), entry.section ?? entry.at].filter(Boolean).join(' · ')))] : ['직접 작성'];

/* ---------- blocks ---------- */
const openNotes = (studio, context, item) => context.review ? openIssues(studio, item.id).map(issue => ({ text: `남은 질문: ${issue.text}`, note: true })) : [];
const stateOf = (item, context) => context.review ? [`${statusName(item)}${item.status === 'confirmed' ? item.baseline ? ` · ${item.baseline}${item.changed ? ' 이후 변경' : ''}` : ' · 기준선 밖' : missingFields(item).length ? ` · 빈칸 ${missingFields(item).length}` : ''}`] : [];
const tied = (context, item, kind) => context.related(item).filter(other => other.kind === kind).sort(byNumber);
const named = (context, item, ...kinds) => lines(kinds.flatMap(kind => tied(context, item, kind)).map(titled));

function requirementsBlocks(studio, context) {
  const rank = item => REQUIREMENT_CATEGORIES.findIndex(category => category.code === item.fields.category), items = shown(studio, context, REQUIREMENT_KIND).sort((left, right) => rank(left) - rank(right) || byNumber(left, right));
  const blocks = [heading(1, '1. 요구사항 목록', true), table(['고유번호', '문서 번호', '업무 영역', '명칭', ...(context.review ? ['상태'] : [])], items.map(item => [requirementNumber(item), numbersOf(item).join(', '), context.areaOf(item), item.name, ...stateOf(item, context)]))];
  let part = 2;
  // A draft can still lack its class.
  for (const category of [...REQUIREMENT_CATEGORIES, { code: '', name: '분류하지 않은 요구사항' }]) {
    const group = items.filter(item => item.fields.category === category.code);
    if (!group.length) continue;
    blocks.push(heading(1, `${part++}. ${category.name}${category.code ? ` (${category.code})` : ''}`, true));
    for (const item of group) blocks.push(heading(2, titled(item)), pairs([['문서 번호', numbersOf(item).join(', ')], ['업무 영역', context.areaOf(item)]]), facts(context, [
      ['정의', item.fields.definition], ['세부 내용', requirementDetails(item).map(detail => `- ${detail}`).join('\n')], ['산출 정보', item.fields.outputs.join(', ')], ['제약·전제', item.fields.constraints.join('\n')],
      ['검증 방법·기준', item.fields.verification, true], ['중요도', item.fields.priority], ['관련 요구사항', named(context, item, REQUIREMENT_KIND)], ['출처', sourceLines(item, context.clauses).join('\n')], ...(context.review ? [['상태', stateOf(item, context)[0]]] : []),
    ]), ...openNotes(studio, context, item));
  }
  return blocks;
}

const rowTables = (type, item, context, skip = []) => fieldsOf(type.id).filter(spec => spec.type === 'rows' && !skip.includes(spec.key)).flatMap(spec => {
  const value = valueOf(spec, item.fields);
  return isFilled(value) ? [heading(3, spec.label), rowsTable(spec, value)] : context.review && !spec.sparse ? [heading(3, spec.label), { text: '비어 있습니다.', note: true }] : [];
});
/** The fields of a record that are a text or a list, and what a person decided about it. */
const plainFacts = (type, item, skip = []) => [...fieldsOf(type.id).filter(spec => spec.type !== 'rows' && !skip.includes(spec.key) && (!spec.sparse || isFilled(valueOf(spec, item.fields)))).map(spec => { const value = valueOf(spec, item.fields); return [spec.label, spec.type === 'list' ? value.join(value.every(entry => entry.length <= 40) ? ', ' : '\n') : value]; }), ['결정·메모', item.note ?? '']].filter(([name, value]) => value || name !== '결정·메모');
/** What a record is tied to and where it comes from. In a review a record without a requirement shows where to look for one. */
function tieFacts(context, item, kinds) {
  const own = tied(context, item, REQUIREMENT_KIND), near = context.review && !own.length ? context.related.near(item).filter(other => other.kind === REQUIREMENT_KIND) : [];
  return facts(context, [['요구사항', own.map(titled).join('\n')], ...(near.length ? [['연결을 확인할 요구사항', `같은 문서 조각을 근거로 쓴 ${near.length}건: ${near.map(requirementNumber).join(', ')}`]] : []), ...kinds.map(kind => [kindName(kind), named(context, item, kind)]).filter(([, value]) => value), ['출처', sourceLines(item, context.clauses).join('\n')], ...(context.review ? [['상태', stateOf(item, context)[0]]] : [])]);
}
/**
 * A process: what it is for, its procedure as a picture and a table, what goes wrong, its rules. Only one procedure is
 * printed. Where none was put in order the document says so instead of drawing sentences whose order nobody knows; a
 * review lists those sentences.
 */
function processBlocks(context, type, item) {
  const { fields } = item, held = context.held(item), own = procedureOf(item, held), actors = own ? [...new Set(own.rows.map(row => row.actor).filter(Boolean))].join(', ') : fields.actor, exceptions = fields.exceptions ?? [];
  const loose = !context.review ? [] : own?.settled ? leftOut(item) : fields.steps, gathered = context.review && !own ? fields.stages ?? [] : [];
  return [facts(context, [['문서 번호', numbersOf(item).join(', ')], ['목적', fields.description, true], ['시작', fields.trigger, true], ['끝', fields.ending, true], ['하는 사람', actors, true], ['받는 것', fields.inputs.join(', ')], ['내는 것', fields.outputs.join(', ')], ...(item.note ? [['결정·메모', item.note]] : [])]),
    ...(context.review && own?.settled ? procedureGaps(own.rows).map(text => ({ text: `처리 절차에 빠진 것: ${text}`, note: true })) : []), ...(own ? flowBlocks(withScreens(context, own.rows), item.name) : [heading(3, '처리 절차'), { text: '처리 절차를 아직 정리하지 않았습니다. 누가 어떤 순서로 하는지 확인되지 않아 순서도를 싣지 않습니다.', note: true }]),
    ...(exceptions.length ? [heading(3, '예외 처리'), exceptions.some(row => row.shown) ? table(['번호', '단계', '이런 경우', '이렇게 처리한다', '화면에 보이는 것'], exceptions.map(row => [row.code, row.at, row.when, row.action, row.shown]), [13, 8, 23, 32, 24]) : table(['번호', '단계', '이런 경우', '이렇게 처리한다'], exceptions.map(row => [row.code, row.at, row.when, row.action]), [13, 8, 29, 50])] : []),
    ...(loose.length ? [heading(3, own?.settled ? '절차에 넣지 않은 문장' : '문서에서 찾은 절차 문장(정리 전)'), { list: loose }] : []), ...(gathered.length ? [heading(3, '문서에서 찾은 단계(정리 전)'), table(['단계', '활동', '담당'], gathered.map(row => [row.order, row.activity, row.actor]))] : []), ...(fields.rules.length ? [heading(3, '업무 규칙'), { list: fields.rules }] : []),
    ...rowTables(type, item, context, ['stages', 'procedure', 'exceptions']), heading(3, '연결'), tieFacts(context, item, ['screen-def', 'program-list'])];
}
/** One record on pages of its own, after the list of all of them. */
function recordBlocks(studio, context, type, items) {
  const blocks = [heading(1, `1. ${type.noun} 목록`, true), table(['번호', type.noun, '설명', '요구사항', ...(context.review ? ['상태'] : [])], items.map(item => [numberOf(item), item.name, item.fields.description, tied(context, item, REQUIREMENT_KIND).map(requirementNumber).join(', '), ...stateOf(item, context)])), heading(1, `2. ${type.noun}별 정의`, true)];
  items.forEach((item, index) => {
    blocks.push(heading(2, titled(item), index > 0 && ['process-def', 'business-flow'].includes(type.id)));
    if (type.id === 'process-def') blocks.push(...processBlocks(context, type, item));
    else if (type.id === 'business-flow') blocks.push(facts(context, plainFacts(type, item)), ...flowBlocks(item.fields.steps, item.name), heading(3, '연결'), tieFacts(context, item, []));
    else blocks.push(facts(context, plainFacts(type, item)), ...rowTables(type, item, context), heading(3, '연결'), tieFacts(context, item, []));
    blocks.push(...openNotes(studio, context, item));
  });
  return blocks;
}
const LEAVES = 26;
/** Functions or menus as a tree: a picture of each branch, divided where it would not fit on a page, and the list with every record. */
function treeBlocks(studio, context, type, items) {
  const placed = outline(items), under = entry => placed.filter(other => other.depth === entry.depth + 1 && other.at.startsWith(`${entry.at}.`)), node = entry => ({ name: entry.item.name, children: under(entry).map(node) }), leaves = entry => { const own = under(entry); return own.length ? own.reduce((sum, child) => sum + leaves(child), 0) : 1; };
  const roots = placed.filter(entry => !entry.depth), blocks = [heading(1, '1. 전체 구조', true), { picture: treePicture({ name: `전체 ${type.noun}`, children: roots.map(root => ({ name: `${root.item.name}${under(root).length ? ` (${placed.filter(entry => entry.at.startsWith(`${root.at}.`)).length})` : ''}`, children: [] })) }), caption: `[그림] 맨 위 ${type.noun}` }, heading(1, `2. ${type.noun}별 구조`, true)];
  let big = false;
  roots.filter(root => under(root).length).forEach((root, index) => {
    const parts = []; let part = [], size = 0;
    for (const child of under(root)) { const own = leaves(child); if (part.length && size + own > LEAVES) { parts.push(part); part = []; size = 0; } part.push(child); size += own; }
    parts.push(part);
    // Small trees share a page; a tree that fills one starts on its own.
    const large = leaves(root) > 10; blocks.push(heading(2, `${root.at} ${root.item.name}`, index > 0 && (large || big))); big = large;
    parts.forEach((children, at) => blocks.push({ picture: treePicture({ name: root.item.name, children: children.map(node) }), caption: `[그림] ${root.item.name}${parts.length > 1 ? ` (${at + 1}/${parts.length})` : ''}` }));
  });
  const extra = fieldsOf(type.id).filter(spec => !['refs', 'parent', 'description'].includes(spec.key)), top = item => placed.find(entry => entry.item === item);
  return [...blocks, heading(1, `3. ${type.noun} 목록`, true), table(['위치', '번호', type.noun, '설명', ...extra.map(spec => spec.label), '요구사항', ...(context.review ? ['상태'] : [])], placed.map(({ item }) => [top(item).at, numberOf(item), item.name, lines([item.fields.description, item.note ? `결정·메모: ${item.note}` : '']), ...extra.map(spec => fieldText(spec, valueOf(spec, item.fields))), tied(context, item, REQUIREMENT_KIND).map(requirementNumber).join(', '), ...stateOf(item, context)])), ...items.flatMap(item => openNotes(studio, context, item).map(note => ({ ...note, text: `${titled(item)} — ${note.text}` })))];
}
const whenShown = (drawing, part, names) => { const shown = statesShowing(drawing, part); return shown.length === drawing.states.length ? '항상' : shown.map(id => names.get(id)).join(', ') || '나타나는 상황이 없음'; };
const partType = part => `${PART_TYPES[part.type]}${part.need ? '(필수)' : ''}`;
/** A screen: its picture first, then what it is tied to, its parts and the other states it can be in. */
function screenBlocks(studio, context, type, items) {
  const blocks = [heading(1, '1. 화면 목록', true), table(['화면 번호', '화면', '유형', '쓰는 사람', '요구사항', '그림', ...(context.review ? ['상태'] : [])], items.map(item => [numberOf(item), item.name, item.fields.screenType, item.fields.roles.join(', '), tied(context, item, REQUIREMENT_KIND).map(requirementNumber).join(', '), item.drawing ? `${Math.max(1, item.drawing.states.length)}가지` : '없음', ...stateOf(item, context)])), heading(1, '2. 화면별 설계', true)];
  items.forEach((item, index) => {
    const { drawing } = item, states = drawing?.states.length ? drawing.states : [{ id: null, name: '' }], picture = state => ({ screen: { item: item.id, state: state.id }, caption: `[그림] ${[item.name, state.name].filter(Boolean).join(' · ')}`, ...(index || state !== states[0] ? {} : { most: 380 }) });
    // A screen with a picture has a page to itself; the ones still without share pages.
    blocks.push(heading(2, titled(item), index > 0 && Boolean(drawing || items[index - 1].drawing)), pairs([['위치', drawing?.path], ['쓰는 사람', item.fields.roles.join(', ')]]), drawing ? picture(states[0]) : { text: '화면 그림이 아직 없습니다.', note: true }, heading(3, '설명과 연결'),
      facts(context, [...plainFacts(type, item, ['code', 'roles', 'outputs']), ['요구사항', named(context, item, REQUIREMENT_KIND)], ['프로그램', named(context, item, 'program-list')], ['출처', sourceLines(item, context.clauses).join('\n')], ...(context.review ? [['상태', stateOf(item, context)[0]]] : [])]));
    if (drawing) {
      const numbers = partNumbers(drawing), names = new Map(drawing.states.map(state => [state.id, state.name]));
      blocks.push(heading(3, '화면 요소'), table(['번호', '요소', '유형', '동작·규칙', '나타나는 상황', '근거'], drawing.parts.map(part => [numbers.get(part.id), part.name, partType(part), part.act, whenShown(drawing, part, names), part.basis === 'guess' ? `문서에 없음. ${part.why}` : part.why]), [5, 17, 11, 33, 15, 19]));
      if (context.review && drawing.checks.length) blocks.push(heading(3, '요건 대조'), table(['요구사항', '내용', '판정', '화면 요소', '비고'], drawing.checks.map(check => { const requirement = itemById(studio, check.r); return [requirement ? requirementNumber(requirement) : check.r, check.text, RESULTS[verdict(check)], check.parts.map(id => numbers.get(id)).join(', '), [check.lost ? `지운 요소: ${check.lost.join(', ')}` : '', check.note ?? ''].filter(Boolean).join(' ')]; }), [11, 45, 10, 12, 22]));
      for (const state of states.slice(1)) blocks.push(heading(3, `상황 — ${state.name}`), picture(state));
    }
    // What was confirmed in words stays in the document: a picture may show less than that.
    blocks.push(...(item.fields.outputs.length ? [heading(3, '조회·출력 항목'), { list: item.fields.outputs }] : []), ...rowTables(type, item, context));
    blocks.push(...openNotes(studio, context, item));
  });
  return blocks;
}
/** A deliverable that is a list: one row for each record, and a second sheet for a table the records hold, such as columns or code values. */
function listSheets(studio, context, type, items) {
  const plainFields = fieldsOf(type.id).filter(spec => spec.type !== 'rows' && spec.key !== 'refs'), open = item => openIssues(studio, item.id).map(issue => issue.text).join('\n');
  return [{ name: `${type.noun} 목록`, head: ['번호', type.noun, ...plainFields.map(spec => spec.label), ...(items.some(item => item.note) ? ['결정·메모'] : []), '요구사항', '출처', ...(context.review ? ['상태', '남은 질문'] : [])],
    rows: items.map(item => [numberOf(item), item.name, ...plainFields.map(spec => { const value = valueOf(spec, item.fields); return spec.type === 'list' ? value.join('\n') : value; }), ...(items.some(other => other.note) ? [item.note ?? ''] : []), named(context, item, REQUIREMENT_KIND), sourceLines(item, context.clauses).join('\n'), ...(context.review ? [...stateOf(item, context), open(item)] : [])]) },
  ...fieldsOf(type.id).filter(spec => spec.type === 'rows' && (!spec.sparse || items.some(item => isFilled(item.fields[spec.key])))).map(spec => { const columns = columnsOf(spec, items.flatMap(item => valueOf(spec, item.fields))); return { name: `${spec.label} 정의`, freeze: 3, head: ['번호', type.noun, '순번', ...columns.map(([, name]) => name)], rows: items.flatMap(item => valueOf(spec, item.fields).map((row, index) => [numberOf(item), item.name, index + 1, ...columns.map(([key]) => row[key])])) }; })];
}
function requirementsSheets(studio, context) {
  return [{ name: '요구사항 목록', head: ['고유번호', '명칭', '문서 번호', '업무 영역', '분류', '정의', '세부 내용', '산출 정보', '제약·전제', '검증 방법·기준', '중요도', '관련 요구사항', '출처', ...(context.review ? ['상태'] : [])], rows: shown(studio, context, REQUIREMENT_KIND).sort(byNumber).map(item => [
    item.number ?? item.id, item.name, numbersOf(item).join(', '), context.areaOf(item), item.fields.category, item.fields.definition, requirementDetails(item).join('\n'), item.fields.outputs.join('\n'), item.fields.constraints.join('\n'), item.fields.verification, item.fields.priority, tied(context, item, REQUIREMENT_KIND).map(requirementNumber).join(', '), sourceLines(item, context.clauses).join('\n'), ...stateOf(item, context)]) }];
}
/** Requirement to source and deliverables, one tie on each line of a cell. An empty cell is a tie that does not exist yet. */
function traceSheets(studio, context) {
  const types = ARTIFACT_TYPES.filter(type => studio.enabled.includes(type.id));
  const work = item => lines(context.designs.works.filter(entry => entry.ok && entry.requirements.includes(item.id)).map(entry => `${entry.number} ${entry.title}`));
  return [{ name: '요구사항추적표', head: ['고유번호', '요구사항', '문서 번호', '업무 영역', '출처 문서', ...types.map(type => type.name), '개발 작업', '검증 방법·기준'], rows: live(studio, REQUIREMENT_KIND).filter(item => item.status === 'confirmed').sort(byNumber).map(item => [item.number, item.name, numbersOf(item).join('\n'), context.areaOf(item),
    [...new Set(describeEvidence(item.evidence, context.clauses).map(entry => documentName(entry.title)))].join('\n') || '직접 작성', ...types.map(type => named(context, item, type.id)), work(item), item.fields.verification]) }];
}
function attributeSheets(studio, context) {
  return [{ name: '속성 정의', head: ['엔터티', '속성명', '설명', '유형·길이', '필수', '식별자'], rows: shown(studio, context, 'entity-def').flatMap(entity => entity.fields.attributes.length
    ? entity.fields.attributes.map(attribute => [entity.name, attribute.name, attribute.description, attribute.type, attribute.required, label(attribute.name) === label(entity.fields.identifier) ? '예' : '']) : [[entity.name, '(속성 없음)', '', '', '', '']]) }];
}
function crudSheets(studio, context) {
  const entities = shown(studio, context, 'entity-def'), processes = numbered(shown(studio, context, 'process-def'));
  const usage = (process, entity) => [...new Set(process.fields.entityUsage.filter(row => label(row.entity) === label(entity.name)).flatMap(row => row.usage.toUpperCase().match(/[CRUD]/g) ?? []))].join('');
  return [{ name: 'CRUD 매트릭스', freeze: 1, head: ['프로세스', ...entities.map(entity => entity.name)], rows: processes.map(process => [titled(process), ...entities.map(entity => usage(process, entity))]) }];
}
const quoted = value => `"${String(value ?? '').replace(/["\r\n]/g, ' ').replace(/\s+/g, ' ').trim()}"`;
/** Entities and their relations as Mermaid text; the picture of it is drawn by the program that opens it. */
function erdText(studio, context) {
  const entities = shown(studio, context, 'entity-def'), ids = new Map(entities.map((entity, index) => [label(entity.name), `E${index + 1}`]));
  const marks = cardinality => /n\s*:\s*m|m\s*:\s*n|다\s*:\s*다/i.test(cardinality) ? '}o--o{' : /1\s*:\s*1/.test(cardinality) ? '||--||' : /n\s*:\s*1|다\s*:\s*1/i.test(cardinality) ? '}o--||' : '||--o{';
  const text = ['# 논리 ERD', '', '```mermaid', 'erDiagram'];
  for (const entity of entities) text.push(`  ${ids.get(label(entity.name))}[${quoted(entity.name)}] {`, ...entity.fields.attributes.slice(0, 20).map((attribute, index) => `    string A${index + 1} ${quoted(attribute.name)}`), '  }');
  for (const entity of entities) for (const relation of entity.fields.relations) { const target = ids.get(label(relation.target)); if (target) text.push(`  ${ids.get(label(entity.name))} ${marks(relation.cardinality)} ${target} : ${quoted(relation.description || relation.cardinality || '관계')}`); }
  return [...text, '```', ''].join('\n');
}
/* ---------- the documents ---------- */
const EXTENSIONS = { word: 'docx', excel: 'xlsx', text: 'md' };
const MIME = { word: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', excel: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', text: 'text/markdown;charset=utf-8' };
/** Documents that can be produced now, in the order the screens list them. */
export function documentList(studio) {
  const derived = id => { const { name, format } = DERIVED_DOCUMENTS.find(entry => entry.id === id); return { id, name, format }; }, list = ['requirements', 'requirements-sheet', 'rtm'].map(derived);
  for (const type of ARTIFACT_TYPES) {
    if (!studio.enabled.includes(type.id)) continue;
    list.push({ id: type.id, name: type.name, format: type.format ?? 'word' });
    for (const entry of DERIVED_DOCUMENTS) if (entry.from[0] === type.id && entry.from.every(id => studio.enabled.includes(id))) list.push(derived(entry.id));
  }
  return [...list, derived('work')];
}
const SHEETS = { 'requirements-sheet': requirementsSheets, rtm: traceSheets, work: workSheets, 'attribute-def': attributeSheets, 'crud-matrix': crudSheets };
const TREES = ['function-tree', 'menu-tree'];
/** The kind of record a document is made of. */
const sourceKind = id => artifactType(id) ? id : DERIVED_DOCUMENTS.find(derived => derived.id === id)?.from[0] ?? REQUIREMENT_KIND;
/**
 * `input` is `{ project, clauses, now, review, history }`: `review` asks for the edition that shows the drafts and the
 * open questions, and `history(kind)` gives what each baseline changed. Returns `{ filename, format }` with `front` and
 * `blocks` for Word, `sheets` for Excel or `content` for text.
 */
export function buildDocument(studio, id, input) {
  const every = createRelations(studio, input.clauses), held = stageTables(input.clauses ?? new Map()), { project, review = false, now } = input, cover = studio.cover ?? {}, [, part, own] = /^(package|design)-(.+)$/.exec(String(id)) ?? [];
  // A submission names only records it holds; what a record is tied to is worked out over all of them first. A package is for building what was confirmed.
  const holds = item => (review && part !== 'package') || item.status === 'confirmed', related = Object.assign(item => every(item, holds), { near: every.near }); let designs;
  const context = { ...input, studio, review, holds, related, held, get designs() { return designs ??= designsOf(studio, { related: every, held, clauses: input.clauses }); }, sources: item => sourceLines(item, input.clauses), areaOf: businessAreas(studio, every, item => item.status !== 'retired' && holds(item)) }, baseline = studio.baselines.at(-1);
  if (part === 'package') {
    const work = context.designs.work(own);
    if (!work?.designs.length) fail('STUDIO_DOCUMENT_NOT_FOUND');
    return { filename: `개발패키지-${work.number.replace(/[\\/:*?"<>|]/g, '-')}.md`, format: 'text', content: packageText(context, work) };
  }
  // The name of a business nobody confirmed is a draft like the rest of it.
  const design = part === 'design' ? context.designs.of(own) : null, open = design && holds(design.process), entry = design ? { id, name: open ? `업무 설계서 — ${design.process.name}` : '업무 설계서', format: 'word' } : documentList(studio).find(document => document.id === id);
  if (!entry) fail('STUDIO_DOCUMENT_NOT_FOUND');
  const type = artifactType(id), kind = design ? design.process.kind : sourceKind(id), all = design ? design.records : live(studio, kind), drafts = all.filter(item => item.status !== 'confirmed').length;
  // A document may hold confirmed records that no baseline froze yet, and says so.
  const since = all.filter(item => item.status === 'confirmed' && (!item.baseline || item.changed)).length, version = baseline ? `${baseline.id}${since ? ` + 바뀐 항목 ${since}건` : ''}` : '기준선 전', items = type ? numbered(shown(studio, context, type.id)) : [];
  const filename = `${entry.name.replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, '')}${review ? '(검토용)' : ''}.${EXTENSIONS[entry.format]}`;
  if (entry.format === 'text') return { filename, format: 'text', content: erdText(studio, context) };
  if (entry.format === 'excel') {
    const note = [project?.name || '사업명 없음', `버전 ${version}`, `작성일 ${day(now)}`, ...(cover.writer ? [`작성자 ${cover.writer}`] : []), ...(cover.approver ? [`승인자 ${cover.approver}`] : []), review ? '검토용 — 초안과 남은 질문을 함께 싣습니다' : '제출용 — 확정한 항목만 싣습니다'].join(' · ');
    return { filename, format: 'excel', sheets: (SHEETS[id] ? SHEETS[id](studio, context) : listSheets(studio, context, type, items)).map(sheet => ({ freeze: 2, title: sheet.name === entry.name ? entry.name : `${entry.name} — ${sheet.name}`, note, ...sheet })) };
  }
  if (design) return { filename, format: 'word', blocks: designBlocks(context, design), front: { title: '업무 설계서', project: project?.name || '사업명 없음', version: open ? `${design.process.name} · ${version}` : version, date: day(now), facts: [
    ['업무', open ? titled(design.process) : '확정하지 않은 업무'], ['설계 완료 점검', `${design.gates.length}개 중 ${design.passed}개 통과`], ['버전', version], ['작성일', day(now)], ['작성자', cover.writer], ['승인자', cover.approver],
    ['화면·배치', `${design.scope.units.length}개`], ['개발 작업', design.ok ? `${context.designs.works.filter(work => work.designs.includes(design.id)).length}개` : '점검을 모두 통과하면 만듭니다'], ['발주기관', project?.institution], ['구분', review ? '검토용 — 초안과 남은 질문을 함께 싣습니다' : `제출용 — 확정한 항목만 싣습니다${drafts ? ` (초안 ${drafts}건은 싣지 않음)` : ''}`]].map(([name, value]) => [name, value || '-']) } };
  const blocks = id === 'requirements' ? requirementsBlocks(studio, context) : !items.length ? [heading(1, `1. ${type.noun} 목록`, true), { text: '실을 항목이 없습니다.' }] : TREES.includes(id) ? treeBlocks(studio, context, type, items) : id === 'screen-def' ? screenBlocks(studio, context, type, items) : recordBlocks(studio, context, type, items);
  const history = (input.history?.(kind) ?? []).map(row => [row.id, day(row.createdAt), row.name, row.total, row.added, row.changed, row.removed].map(String)).reverse();
  const counted = type ? items : shown(studio, context, REQUIREMENT_KIND), scores = counted.map(item => itemScore(studio, item));
  return { filename, format: 'word', blocks, front: { title: entry.name, project: project?.name || '사업명 없음', version, date: day(now), wide: id === 'screen-def', history: { head: HISTORY, rows: history }, facts: [
    ['발주기관', project?.institution], ['버전', baseline ? `${version} (${baseline.name}, ${day(baseline.createdAt)})` : version], ['작성자', cover.writer], ['승인자', cover.approver], ['작성일', day(now)], ['구분', review ? '검토용 — 초안과 남은 질문을 함께 싣습니다' : '제출용 — 확정한 항목만 싣습니다'],
    ['수록', `${type?.noun ?? '요구사항'} ${counted.length}건${drafts ? review ? `(초안 ${drafts}건 포함)` : ` · 초안 ${drafts}건은 싣지 않음` : ''}`], ...(review ? [['칸을 채운 정도', `평균 ${counted.length ? Math.round(scores.reduce((sum, score) => sum + score, 0) / counted.length) : 0}%`]] : []),
  ].map(([name, value]) => [name, value || '-']) } };
}
const HISTORY = ['버전', '날짜', '변경 내용', '항목', '추가', '변경', '제외'];
/** The designs of a project with everything their checks read. */
export function designsOf(studio, { related, held, clauses, terms = termReport(studio) }) {
  return createDesigns(studio, { related, held, terms, stale: item => Boolean(clauses) && item.evidence.some(entry => clauses.get(clauseKey(entry.s, entry.c))?.hash !== entry.h) });
}
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** The file of a document. `pictures` holds the screens the page drew, `{ png, width, height }` under `item/state`. */
export async function documentFile(document, pictures = {}) {
  const { filename, format } = document, type = MIME[format];
  if (format === 'text') return { filename, type, bytes: Buffer.from(document.content, 'utf8') };
  if (format === 'excel') return { filename, type, bytes: await excelFile(document) };
  const { default: sharp } = document.blocks.some(block => block.picture) ? await import('sharp') : {}, blocks = [];
  for (const block of document.blocks) {
    if (block.picture) { const { svg, width, height } = block.picture; blocks.push({ ...block, image: { png: await sharp(Buffer.from(svg), { density: 168, limitInputPixels: false }).png({ compressionLevel: 9 }).toBuffer(), width, height } }); }
    else if (block.screen) {
      const drawn = pictures[`${block.screen.item}/${block.screen.state ?? ''}`], png = typeof drawn?.png === 'string' ? Buffer.from(drawn.png, 'base64') : null, sized = [drawn?.width, drawn?.height].every(size => Number.isFinite(size) && size > 0 && size < 20000);
      blocks.push(png?.subarray(0, 8).equals(PNG) && sized ? { ...block, image: { png, width: drawn.width, height: drawn.height } } : { text: `${block.caption} — 그림을 넣지 못했습니다. 스튜디오 화면에서 다시 내려받아 주세요.`, note: true });
    } else blocks.push(block);
  }
  return { filename, type, bytes: await wordFile({ ...document.front, blocks }) };
}
