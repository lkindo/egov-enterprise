// The design of one piece of business as a document, and what one piece of development is given (ADR-0081). Both are
// gathered from the records of the deliverables each time they are asked for, so nothing in them is kept twice.
import { DEVELOPMENT_CATEGORIES, QUALITY_CATEGORIES, itemById, label, openIssues } from './studio-model.mjs';
import { REQUIREMENT_CATEGORIES, REQUIREMENT_KIND, kindName, numberOf, numbersOf, requirementDetails, valueOf, fieldsOf } from './studio-catalog.mjs';
import { flowPicture } from './public/studio-diagram.mjs';
import { flowGraph, procedureOf, waysOf } from './public/studio-flow.mjs';
import { AREA_TYPES, partNumbers, visibleParts } from './public/studio-drawing.mjs';
import { byNumber, facts, flowBlocks, heading, lines, rowsTable, table, titled } from './studio-blocks.mjs';
import { CHECKS, acceptOf, isNeeded, listed, namesIn, stepUnits } from './studio-design.mjs';
import { holdsNumber, recordFinder } from './studio-relations.mjs';

const SCREEN = 'screen-def';
export const WORK_NAMES = { todo: '대기', doing: '진행', done: '완료' };
const STATE_NAMES = { pass: '통과', lack: '부족', none: '해당 없음' };
const plain = value => label(String(value).replace(/\([^()]*\)\s*$/, ''));
const covering = (rows, numbers) => rows.filter(row => numbers.some(number => number && holdsNumber(row.covers, number))).map(row => row.no);
const ofRequirement = item => [item.number, ...numbersOf(item)];
/** The first and the last of numbers that follow each other, with how many there are. */
const span = rows => rows.length > 2 ? `${rows[0].no} ~ ${rows.at(-1).no.slice(-2)} (${rows.length}건)` : rows.map(row => row.no).join(', ');
const conditions = rows => table(['번호', '구분', '이런 상태에서', '이렇게 하면', '화면에 보이는 것', '저장되는 값', '확인하는 것'], rows.map(row => [row.no, row.kind, row.given, row.act, row.shown, row.saved, row.covers]), [13, 7, 15, 19, 19, 16, 11]);
const shownWay = { C: '넣기', R: '읽기', U: '고치기', D: '지우기' };
const ways = does => [...does].map(letter => shownWay[letter]).join(', ');
/** Numbers the parts of a chapter in the order they stand in. */
const chapter = (number, blocks) => { let part = 0; return blocks.map(block => block.heading === 2 ? { ...block, text: `${number}.${++part} ${block.text}` } : block); };
/** Steps with the names of their screens in place of whatever a person wrote to name them. */
export function withScreens({ studio, holds }, rows) {
  const find = recordFinder(studio.items.filter(item => [SCREEN, 'batch-design'].includes(item.kind) && item.status !== 'retired' && holds(item))), names = text => namesIn(text, name => find.named(name).length > 0).map(part => find(part).map(item => item.name).join('\n') || part).join('\n');
  return rows.map(row => row.screen ? { ...row, screen: names(row.screen) || '없음' } : row);
}

/** What a design holds that this document may name. */
function heldBy(context, design) {
  const { scope, process } = design, { holds } = context, keep = list => list.filter(holds);
  const units = keep(scope.units), findTable = recordFinder(keep(scope.tables));
  const uses = scope.uses.filter(use => units.includes(use.unit)).flatMap(use => use.items.filter(holds).map(item => ({ ...use, item })));
  return { process, units, uses, findTable, tables: keep(scope.tables), codes: keep(scope.codes), interfaces: keep(scope.interfaces), requirements: keep(scope.requirements), accept: [...units, process].flatMap(acceptOf), dropped: scope.units.length - units.length };
}

/* ---------- one unit of development ---------- */
/** What changes with the state a screen is in, told from its picture. */
function stateTable(drawing) {
  if (!drawing || drawing.states.length < 2) return [];
  const shown = new Map(drawing.states.map(state => [state.id, visibleParts(drawing, state.id)])), always = drawing.parts.filter(part => [...shown.values()].every(parts => parts.includes(part)));
  const names = parts => parts.map(part => part.name).join(', ');
  return [heading(3, '상황에 따라 달라지는 것'), table(['상황', '이때 보이는 것', '쓸 수 없는 것'], drawing.states.map(state => [state.name, names(shown.get(state.id).filter(part => !always.includes(part))) || '늘 보이는 것만 보인다', names(drawing.parts.filter(part => part.off.includes(state.id)))]), [30, 48, 22])];
}
/** A screen, a batch job or an interface as it is to be built. The numbers are those of the picture. */
function unitBlocks(context, unit, { pictures = true } = {}) {
  const { fields, drawing } = unit, blocks = [], numbers = drawing ? partNumbers(drawing) : new Map();
  const at = (name, types) => drawing ? drawing.parts.filter(part => types(part) && plain(part.name) === plain(name)).map(part => numbers.get(part.id)).join(', ') : '';
  if (unit.kind === SCREEN) {
    blocks.push(facts(context, [['하는 일', fields.description, true], ['쓰는 사람', fields.roles.join(', '), true], ['위치', drawing?.path], ['유형', fields.screenType], ...(unit.note ? [['결정·메모', unit.note]] : [])]));
    if (pictures && drawing) for (const state of drawing.states.length ? drawing.states : [{ id: null, name: '' }]) blocks.push({ screen: { item: unit.id, state: state.id }, caption: `[그림] ${[unit.name, state.name].filter(Boolean).join(' · ')}`, most: 560 });
    if (!drawing) blocks.push({ text: '화면 그림이 아직 없습니다.', note: true });
    blocks.push(...stateTable(drawing));
    const pressed = part => ['main', 'button', 'danger', 'row'].includes(part.type), typed = part => !pressed(part) && !['show', 'message', 'image', 'link', 'column'].includes(part.type);
    if (fields.inputs.length) blocks.push(heading(3, '입력 항목'), table(['번호', '항목', '형식', '필수', '규칙', '오류 문구'], fields.inputs.map(row => [at(row.name, typed), row.name, row.type, row.required, lines([row.rule, row.note]), row.error]), [8, 17, 14, 9, 30, 22]));
    if (fields.actions.length) blocks.push(heading(3, '버튼'), table(['번호', '버튼', '누를 수 있을 때', '누가', '하는 일', '서버 처리'], fields.actions.map(row => [at(row.name, pressed), row.name, row.when, row.who, row.behavior, row.server]), [8, 16, 18, 14, 30, 14]));
    const other = drawing?.parts.filter(part => !pressed(part) && !typed(part)) ?? [];
    if (other.length) blocks.push(heading(3, '보여 주는 것'), table(['영역', '번호와 요소'], drawing.areas.map(area => [area, other.filter(part => part.area === area.id)]).filter(([, parts]) => parts.length).map(([area, parts]) => [area.name || AREA_TYPES[area.type], parts.map(part => `${numbers.get(part.id)} ${part.name}${part.act ? `: ${part.act}` : ''}`).join(parts.some(part => part.act) ? '\n' : ', ')]), [22, 78]));
    else if (fields.outputs.length) blocks.push(heading(3, '보여 주는 것'), { list: fields.outputs });
  } else {
    const spec = key => fieldsOf(unit.kind).find(entry => entry.key === key), rest = fieldsOf(unit.kind).filter(entry => entry.type !== 'rows' && !['refs', 'description'].includes(entry.key));
    blocks.push(facts(context, [['하는 일', fields.description, true], ...rest.map(entry => { const value = valueOf(entry, fields); return [entry.label, Array.isArray(value) ? value.join('\n') : value]; }), ...(unit.note ? [['결정·메모', unit.note]] : [])]));
    if (fields.fields?.length) blocks.push(heading(3, '주고받는 항목'), rowsTable(spec('fields'), fields.fields));
  }
  if (fields.services?.length) blocks.push(heading(3, '서버 처리'), serviceTable(context, fields.services));
  return blocks;
}
const serviceTable = (context, rows) => table(['처리', '받는 값', '하는 일', '거부하는 때', '쓰는 테이블·연계'], rows.map(row => [row.name, row.takes, row.does, row.refuses, context.designs.uses(row.uses).map(({ name, does }) => does ? `${name}: ${ways(does)}` : name).join('\n') || row.uses]), [14, 16, 32, 20, 18]);
const writesOf = units => units.flatMap(unit => unit.fields.writes ?? []);
/** What is written, table by table in the order of its columns, with what the table says about each column. */
function writeBlocks(held, writes, level = 3) {
  const rows = writes.map(row => ({ ...row, table: held.findTable(row.table)[0] ?? held.findTable(row.table.replace(/\s*\([^()]*\)$/, ''))[0], name: row.table }));
  return [...new Set(rows.map(row => row.table?.id ?? row.name))].flatMap(key => {
    const own = rows.filter(row => (row.table?.id ?? row.name) === key), columns = own[0].table?.fields.columns ?? [], place = row => columns.findIndex(column => [column.name, column.logicalName].some(name => name && label(name) === label(row.column))), found = [];
    // Several services that put the same value in a column share a line.
    for (const row of own) { const known = found.find(entry => label(entry.row.column) === label(row.column) && entry.row.value === row.value); if (known) known.services.push(row.service); else found.push({ row, at: place(row), services: [row.service] }); }
    found.sort((left, right) => left.at - right.at);
    return [heading(level, own[0].table ? titled(own[0].table) : own[0].name), table(['컬럼', '한글 이름', '유형', '필수', '넣는 값', '서버 처리'], found.map(({ row, at, services }) => { const column = columns[at]; return [column?.name ?? row.column, column?.logicalName, column?.type, column ? { true: '필수', false: '선택' }[isNeeded(column)] ?? '' : '', row.value, services.join(', ')]; }), [16, 15, 15, 8, 26, 20])];
  });
}
const codeTable = codes => table(['코드', '값과 뜻', '설명'], codes.map(code => [titled(code), code.fields.codes.map(row => `${row.code} ${row.name}`).join('\n'), code.fields.description]), [28, 40, 32]);
/** Who may press what, as the screens say it: a button that names nobody is for everyone who uses the screen. */
function accessTable(units) {
  const rows = units.filter(unit => unit.kind === SCREEN).flatMap(unit => unit.fields.actions.map(action => ({ unit, action, all: !listed(action.who).length || /^(?:모두|전원)$/.test(action.who.trim()) }))), roles = [...new Set(units.flatMap(unit => unit.fields.roles ?? []))];
  const may = ({ unit, action, all }, role) => unit.fields.roles.some(own => label(own) === label(role)) && (all || listed(action.who).some(name => label(name) === label(role)));
  return rows.length && roles.length ? [table(['화면', '버튼', ...roles], rows.map(row => [row.unit.name, row.action.name, ...roles.map(role => may(row, role) ? '가능' : '')]))] : [];
}
const interfaceBlocks = (context, list, level = 3) => list.flatMap(item => [heading(level, titled(item)), facts(context, [['설명', item.fields.description], ['방식', item.fields.protocol], ['형식', item.fields.format], ['주고받는 때', item.fields.timing, true], ['실패했을 때', item.fields.errorHandling, true]]), ...(item.fields.fields.length ? [rowsTable(fieldsOf(item.kind).find(spec => spec.key === 'fields'), item.fields.fields)] : [])]);
const quality = context => context.studio.items.filter(item => item.kind === REQUIREMENT_KIND && item.status === 'confirmed' && QUALITY_CATEGORIES.includes(item.fields.category)).sort(byNumber);

/** The states a record goes through, drawn from the table of what changes them. */
function statesPicture(rows) {
  const names = [...new Set(rows.flatMap(row => [...listed(row.from), ...listed(row.to)]))], steps = names.map(text => ({ order: '', actor: '상태', text, row: {} }));
  const edges = rows.flatMap(row => listed(row.from).flatMap(from => listed(row.to).map(to => ({ from: names.indexOf(from), to: names.indexOf(to), says: row.does }))));
  return names.length ? flowPicture({ steps, edges, ends: [], notes: [] }, { open: true }) : null;
}

/* ---------- the design of a piece of business ---------- */
const LEFT = 8;
function checkBlocks(context, design) {
  const name = gap => { const item = itemById(context.studio, gap.id); return item && item !== design.process ? `${titled(item)}: ${gap.text}` : gap.text; };
  const left = gate => gate.gaps.length > LEFT ? [...gate.gaps.slice(0, LEFT).map(name), `외 ${gate.gaps.length - LEFT}건`] : gate.gaps.map(name);
  const blocks = [heading(1, '1. 설계 완료 점검', true), { text: design.ok ? `아래 ${CHECKS.length}개 항목을 모두 통과했습니다. 개발 작업은 9장에 있습니다.` : `개발 작업은 아래 ${CHECKS.length}개 항목을 모두 통과한 뒤에 만듭니다. 지금은 ${design.passed}개가 통과했고 ${CHECKS.length - design.passed}개가 부족합니다.` }, heading(2, '점검 결과'),
    table(['번호', '점검할 것', '통과 기준', '결과', ...(context.review ? ['남은 것'] : [])], CHECKS.map((check, index) => [index + 1, check.name, check.rule, STATE_NAMES[design.gates[index].state], ...(context.review ? [left(design.gates[index]).join('\n')] : [])]), context.review ? [6, 13, 27, 9, 45] : [7, 20, 60, 13])];
  const asked = context.review ? design.records.flatMap(item => openIssues(context.studio, item.id).map(issue => [titled(item), issue.text])) : [];
  if (asked.length) blocks.push(heading(2, '정할 것'), { text: '문서끼리 다르게 적혀 있거나 어디에도 적혀 있지 않아 사람이 정해야 하는 것입니다.' }, table(['걸린 항목', '정할 것'], asked, [32, 68]));
  return blocks;
}
function scopeBlocks(context, design, held) {
  const answered = item => held.units.filter(unit => context.related(unit).includes(item)).map(titled).join('\n'), blocks = [heading(1, '2. 범위와 요구사항'), heading(2, '이 업무가 맡는 요구사항')];
  if (held.requirements.length) blocks.push(table(['요구사항', '내용', '설계가 답한 곳', '완료 조건'], held.requirements.map(item => [titled(item), item.fields.definition, answered(item) || (DEVELOPMENT_CATEGORIES.includes(item.fields.category) ? '' : '모든 작업의 기준'), covering(held.accept, ofRequirement(item)).join(', ')]), [22, 38, 20, 20])); else blocks.push({ text: '실을 요구사항이 없습니다.' });
  const { excludes } = design.process.fields;
  if (excludes) blocks.push(heading(2, '이 업무에서 하지 않는 것'), { list: excludes });
  return blocks;
}
function procedureChapter(context, design, held) {
  const { process } = design, { fields } = process, own = procedureOf(process, context.held(process)), blocks = [heading(1, '3. 절차'), facts(context, [['목적', fields.description, true], ['시작', fields.trigger, true], ['끝', fields.ending, true], ...(process.note ? [['결정·메모', process.note]] : [])])];
  blocks.push(...(own ? flowBlocks(withScreens(context, own.rows), process.name, 2) : [{ text: '처리 절차를 아직 정리하지 않았습니다.', note: true }]));
  if (fields.extras) blocks.push(heading(2, '순서와 관계없이 하는 일'), rowsTable(fieldsOf(process.kind).find(spec => spec.key === 'extras'), withScreens(context, fields.extras)));
  if (fields.exceptions) blocks.push(heading(2, '예외 처리'), table(['번호', '단계', '이런 경우', '이렇게 처리한다', '화면에 보이는 것', '완료 조건'], fields.exceptions.map(row => [row.code, row.at, row.when, row.action, row.shown, row.code ? covering(held.accept, [row.code]).join(', ') : '']), [12, 8, 20, 26, 20, 14]));
  if (fields.rules.length) blocks.push(heading(2, '업무 규칙'), { list: fields.rules });
  return blocks;
}
function dataChapter(context, design, held) {
  const { process, scope } = design, { states } = process.fields, touched = item => [...'CRUD'].filter(letter => held.uses.some(use => use.item === item && use.does.includes(letter))).join('');
  const services = held.units.flatMap(unit => (unit.fields.services ?? []).map(row => ({ unit, row }))), done = (service, item) => ways([...'CRUD'].filter(letter => held.uses.some(use => use.unit === service.unit && label(use.service) === label(service.row.name) && use.item === item && use.does.includes(letter))).join(''));
  const blocks = [heading(1, '5. 데이터', true), heading(2, '쓰는 테이블')], wide = held.tables.length > 6;
  if (held.tables.length) blocks.push(table(['테이블', '담는 것', '이 업무에서'], held.tables.map(item => [titled(item), item.fields.description, ways(touched(item))]), [30, 48, 22])); else blocks.push({ text: scope.tables.length ? '확정한 테이블이 없습니다.' : '이 업무가 쓰는 테이블이 적혀 있지 않습니다.' });
  if (services.length && held.tables.length) blocks.push(heading(2, '서버 처리와 테이블'), wide ? table(['서버 처리', '화면·배치', '쓰는 테이블'], services.map(service => [service.row.name, service.unit.name, held.tables.filter(item => done(service, item)).map(item => `${item.name}: ${done(service, item)}`).join('\n')])) : table(['서버 처리', ...held.tables.map(item => item.name)], services.map(service => [service.row.name, ...held.tables.map(item => done(service, item))])));
  const written = writeBlocks(held, writesOf(held.units));
  if (written.length) blocks.push(heading(2, '저장하는 값'), ...written);
  if (states) { const picture = statesPicture(states); blocks.push(heading(2, '상태 변화'), ...(picture ? [{ picture, caption: `[그림] ${process.name}의 상태`, most: 600 }] : []), table(['지금 상태', '하는 일', '다음 상태', '누가', '함께 바뀌는 값'], states.map(row => [row.from, row.does, row.to, row.actor, row.sets]), [16, 24, 16, 18, 26]), { text: '표에 없는 변화는 거부합니다.' }); }
  return blocks;
}
function codeChapter(context, held) {
  const access = accessTable(held.units), blocks = [heading(1, '6. 코드, 권한, 연계', true)], part = (name, own) => { if (own.length) blocks.push(heading(2, name), ...own); };
  part('코드', held.codes.length ? [codeTable(held.codes)] : []); part('권한', access); part('연계', held.interfaces.length ? interfaceBlocks(context, held.interfaces) : []);
  return blocks.length > 1 ? blocks : [...blocks, { text: '이 업무가 쓰는 코드, 권한, 연계가 적혀 있지 않습니다.' }];
}
/** One line for each unit: what it answers to and what answers for it. An empty cell is a hole in the design. */
function traceChapter(context, design, held) {
  const { procedure = [] } = design.process.fields, built = stepUnits(procedure, recordFinder(held.units)), steps = unit => procedure.filter(row => built.get(row).includes(unit)).map(row => row.order).join(', ');
  const changed = unit => [...new Set(held.uses.filter(use => use.unit === unit && /[CUD]/.test(use.does)).map(use => use.item.name))].join('\n');
  return [heading(1, '8. 대조표', true), { text: '화면과 배치마다 맡는 단계, 서버 처리, 테이블, 요구사항, 완료 조건이 이어지는지 봅니다.' }, table(['화면·배치', '맡는 단계', '서버 처리', '바뀌는 테이블', '요구사항', '완료 조건'], held.units.map(unit => [titled(unit), steps(unit), (unit.fields.services ?? []).map(row => row.name).join('\n'), changed(unit) || '없음', context.related(unit).filter(item => item.kind === REQUIREMENT_KIND).map(numberOf).join(', '), span(acceptOf(unit))]), [20, 10, 20, 16, 16, 18])];
}
function workChapter(context, design, held) {
  const { process } = design, blocks = [heading(1, '9. 개발 작업', true)], works = design.ok ? context.designs.works.filter(work => work.designs.includes(design.id)) : [];
  if (!works.length) return [...blocks, { text: '설계 완료 점검을 모두 통과하면 화면마다 개발 작업을 만듭니다.' }];
  blocks.push({ text: '화면 하나와 그 화면이 부르는 서버 처리를 한 작업으로 묶습니다.' });
  if (process.fields.before) blocks.push(heading(2, '먼저 있어야 하는 것'), { list: process.fields.before });
  blocks.push(heading(2, '작업 목록'), table(['번호', '작업', '유형', '서버 처리', '완료 조건'], works.map(work => { const unit = itemById(context.studio, work.id); return [work.number, work.title, work.id === process.id ? '전체 확인' : kindName(unit.kind).replace(/설계서$/, ''), (unit.fields.services ?? []).map(row => row.name).join(', '), `${work.accept.length}건`]; }), [18, 32, 12, 26, 12]));
  const place = work => held.units.findIndex(unit => unit.id === work.id) + 1;
  works.forEach(work => {
    const unit = itemById(context.studio, work.id), whole = work.id === process.id;
    blocks.push(heading(2, `${work.number} ${work.title}`), facts(context, [['만드는 것', whole ? '새로 만드는 것은 없습니다. 처음부터 끝까지 이어서 확인합니다.' : lines([`${kindName(unit.kind).replace(/설계서$/, '')} ${titled(unit)}`, unit.fields.services?.length ? `서버 처리 ${unit.fields.services.map(row => row.name).join(', ')}` : '']), true], ['읽을 설계', whole ? '3장, 7장' : `4.${place(work)}, 5장, 6장, 7.${place(work)}`],
      ['시작 조건', lines([process.fields.before ? '9.1의 것이 모두 있다.' : '', whole ? '다른 작업이 모두 끝났다.' : '이 설계가 기준선에 들어 있다.'])], ['완료 조건', `${span(work.accept)} 모두 통과`], ['함께 낼 것', whole ? '완료 조건마다 확인한 결과' : '완료 조건을 확인하는 시험과 실행 결과, 바뀐 화면의 그림']]));
  });
  const common = quality(context);
  if (common.length) blocks.push(heading(2, '모든 작업에 해당하는 기준'), { text: '내용은 요구사항정의서에 있습니다. 개발 패키지에는 내용까지 함께 싣습니다.' }, { facts: REQUIREMENT_CATEGORIES.map(({ code, name }) => [name, common.filter(item => item.fields.category === code).map(titled).join('\n')]).filter(([, value]) => value) });
  return blocks;
}
/** Everything the development of one piece of business needs, in one document. */
export function designBlocks(context, design) {
  const held = heldBy(context, design), { process } = design;
  if (!context.holds(process)) return [...chapter(1, checkBlocks(context, design)), { text: '이 업무의 프로세스가 확정되지 않아 제출용에는 설계 내용을 싣지 않습니다.', note: true }];
  const units = [heading(1, '4. 화면과 서버 처리', true)], finished = [heading(1, '7. 완료 조건', true), { text: '개발이 끝났는지는 아래 조건으로 정합니다. 화면에 보이는 것은 업무 담당자가, 저장되는 값은 개발자와 검토자가 확인합니다.' }];
  if (held.dropped) units.push({ text: `확정하지 않은 ${held.dropped}개는 싣지 않았습니다.`, note: true });
  if (!held.units.length && !held.dropped) units.push({ text: '만들 화면이나 배치가 정해지지 않았습니다.' });
  held.units.forEach((unit, index) => {
    const rows = acceptOf(unit);
    units.push(heading(2, titled(unit), index > 0 && Boolean(unit.drawing)), ...unitBlocks(context, unit));
    finished.push(heading(2, titled(unit)), rows.length ? conditions(rows) : { text: '완료 조건이 없습니다.', note: true });
  });
  if (process.fields.accept) finished.push(heading(2, '업무 전체'), conditions(acceptOf(process)));
  return [checkBlocks(context, design), scopeBlocks(context, design, held), procedureChapter(context, design, held), units, dataChapter(context, design, held), codeChapter(context, held), finished, traceChapter(context, design, held), workChapter(context, design, held)].flatMap((blocks, index) => chapter(index + 1, blocks));
}

/* ---------- one piece of work ---------- */
const cell = value => String(value ?? '').replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, '<br>');
const row = values => `| ${values.map(cell).join(' | ')} |`;
/** The blocks of a document as Markdown, which a developer or a coding agent reads without Word. */
function markdown(blocks) {
  return blocks.flatMap(block => {
    if (block.heading) return [`${'#'.repeat(block.heading)} ${block.text}`, ''];
    if (block.facts) return [...block.facts.map(([name, value]) => `- ${name}: ${String(value).replace(/\s*\n\s*/g, ' / ')}`), ''];
    if (block.head) return [row(block.head), row(block.head.map(() => '---')), ...block.rows.map(row), ''];
    if (block.list) return [...block.list.map(text => `- ${text}`), ''];
    return block.text ? [block.text, ''] : [];
  }).join('\n');
}
/** Everything one piece of work needs, as the text a developer or a coding agent is given. */
export function packageText(context, work) {
  const { studio, designs } = context, unit = itemById(studio, work.id), own = work.designs.map(designs.of), helds = own.map(design => heldBy(context, design)), whole = own[0].process === unit, held = helds[0], blocks = [heading(1, `${work.number} ${work.title}`)];
  blocks.push(facts(context, [['업무', own.map(design => titled(design.process)).join(', ')], ['관리 번호', work.id], ['출처', context.sources(unit).join('\n')]]));
  if (!work.ok) blocks.push({ text: '> 이 작업의 설계가 다시 열려 있습니다. 설계 완료 점검을 통과한 내용이 아닙니다.' });
  const requirements = work.requirements.map(id => itemById(studio, id)).filter(context.holds);
  blocks.push(heading(2, '요구사항'), ...(requirements.length ? requirements.flatMap(item => [heading(3, titled(item)), facts(context, [['정의', item.fields.definition], ['세부 내용', requirementDetails(item).join('\n')], ['제약·전제', item.fields.constraints.join('\n')], ['검증 방법·기준', item.fields.verification], ['출처', context.sources(item).join('\n')]])]) : [{ text: '연결된 요구사항이 없습니다.' }]));
  for (const design of own) {
    const { procedure = [], extras = [], exceptions = [], rules, before, excludes } = design.process.fields, find = recordFinder([unit]), built = stepUnits(procedure, recordFinder(held.units)), mine = whole ? procedure : procedure.filter(entry => built.get(entry).includes(unit)), orders = mine.map(entry => label(entry.order)), graph = flowGraph(procedure), next = waysOf(graph), steps = graph.steps.map((step, at) => ({ ...step, next: next[at].join('\n') })).filter(step => orders.includes(label(step.order)));
    const aside = extras.filter(entry => whole || listed(entry.screen).some(name => find(name).length)), wrong = exceptions.filter(entry => whole || listed(entry.at).some(at => orders.includes(label(at.replace(/\s*단계$/, '')))));
    blocks.push(heading(2, own.length > 1 ? `맡는 절차 — ${design.process.name}` : '맡는 절차'));
    blocks.push(steps.length ? table(['단계', '누가', '하는 일', '다음 단계'], steps.map(step => [step.order, step.actor, step.text, step.next])) : { text: '절차의 단계에 이 작업이 적혀 있지 않습니다.' });
    if (aside.length) blocks.push(heading(3, '순서와 관계없이 하는 일'), rowsTable(fieldsOf(design.process.kind).find(spec => spec.key === 'extras'), aside));
    if (wrong.length) blocks.push(heading(3, '예외 처리'), table(['번호', '단계', '이런 경우', '이렇게 처리한다', '화면에 보이는 것'], wrong.map(entry => [entry.code, entry.at, entry.when, entry.action, entry.shown])));
    if (rules.length) blocks.push(heading(3, '업무 규칙'), { list: rules });
    if (before) blocks.push(heading(3, '먼저 있어야 하는 것'), { list: before });
    if (excludes) blocks.push(heading(3, '이 업무에서 하지 않는 것'), { list: excludes });
    if (design.process.fields.states) blocks.push(heading(3, '상태 변화'), rowsTable(fieldsOf(design.process.kind).find(spec => spec.key === 'states'), design.process.fields.states));
  }
  if (!whole) blocks.push(heading(2, '만드는 것'), ...unitBlocks(context, unit, { pictures: false }));
  // What it shares with another screen is given whole, so that whoever comes first can build it.
  const shared = whole ? [] : designs.sharedBy(own[0], unit).filter(call => context.holds(call.from));
  if (shared.length) blocks.push(heading(2, '다른 화면과 함께 쓰는 서버 처리'), { text: `한 번만 만들고 함께 씁니다. ${[...new Set(shared.map(call => titled(call.from)))].join(', ')}의 설계에 적혀 있습니다.` }, serviceTable(context, shared.map(call => call.row)));
  const written = writeBlocks(held, whole ? writesOf(held.units) : [...writesOf([unit]), ...shared.flatMap(call => writesOf([call.from]).filter(row => label(row.service) === label(call.row.name)))]), called = new Set(whole ? held.uses.map(use => use.item) : designs.usedBy(own[0], unit).flatMap(use => use.items)), links = held.interfaces.filter(item => called.has(item));
  if (written.length) blocks.push(heading(2, '저장하는 값'), ...written);
  const codes = [...new Set(own.flatMap(design => designs.codesOf(design, unit)))].filter(context.holds);
  if (codes.length) blocks.push(heading(2, '코드'), codeTable(codes));
  if (links.length) blocks.push(heading(2, '연계'), ...interfaceBlocks(context, links));
  blocks.push(heading(2, '완료 조건'), conditions(work.accept), heading(2, '함께 지킬 품질 기준'));
  const common = quality(context);
  blocks.push(common.length ? { list: common.map(item => `${titled(item)}: ${[item.fields.definition, ...requirementDetails(item)].join(' ')}`) } : { text: '확정한 성능·보안·품질·제약 요구사항이 없습니다.' });
  return markdown(blocks);
}

/** The work of development with its conditions, and what still keeps the rest of the business from being built. */
export function workSheets(studio, { designs, holds }) {
  const unit = work => itemById(studio, work.id), name = id => titled(designs.of(id).process), list = designs.list.filter(design => holds(design.process)), works = designs.works.filter(work => holds(unit(work))).map(work => ({ ...work, designs: work.designs.filter(id => holds(designs.of(id).process)) }));
  return [
    { name: '개발 작업 목록', freeze: 3, head: ['업무(에픽)', '작업 번호', '작업(스토리)', '유형', '서버 처리', '요구사항', '완료 조건(인수조건)', '차수(스프린트)', '담당', '상태', '확인한 날짜'], rows: works.map(work => [lines(work.designs.map(name)), work.number, work.title, work.kind === designs.list[0]?.process.kind ? '업무 전체 확인' : kindName(work.kind).replace(/설계서$/, ''), (unit(work).fields.services ?? []).map(entry => entry.name).join('\n'), lines(work.requirements.map(id => itemById(studio, id)).filter(item => item.status === 'confirmed').map(titled)), `${work.accept.length}건`, work.round, work.owner, `${WORK_NAMES[work.state]}${work.ok ? '' : ' (설계가 다시 열림)'}`, work.at]) },
    { name: '완료 조건', freeze: 3, head: ['작업 번호', '작업', '번호', '구분', '이런 상태에서', '이렇게 하면', '화면에 보이는 것', '저장되는 값', '확인하는 것'], rows: works.flatMap(work => work.accept.map(entry => [work.number, work.title, entry.no, entry.kind, entry.given, entry.act, entry.shown, entry.saved, entry.covers])) },
    { name: '설계 완료 점검', freeze: 2, head: ['번호', '업무', '통과', ...CHECKS.map(check => check.name)], rows: list.map(design => [numberOf(design.process), design.process.name, `${design.passed}/${CHECKS.length}`, ...design.gates.map(gate => gate.state === 'lack' ? `부족 ${gate.gaps.length}` : STATE_NAMES[gate.state])]) },
  ];
}
