// Whether the design of a piece of business is complete, and the work of development that follows from it (ADR-0081).
// A piece of business is one process with everything tied to it. All of this is read from the records by rule: no model
// is asked and nothing is stored, so what is left to do is always what the records lack now.
import { ABSENT, REQUIREMENT_KIND, numberOf, numbersOf } from './studio-catalog.mjs';
import { flowGraph, procedureGaps } from './public/studio-flow.mjs';
import { numbered, tally } from './public/studio-drawing.mjs';
import { DEVELOPMENT_CATEGORIES, DRAWN_KIND, PROCEDURE_KIND, drawingState, openIssues, procedureState, proposalsOf } from './studio-model.mjs';
import { holdsNumber, label, recordFinder, unknownNumbers } from './studio-relations.mjs';

/** What has to be true before development starts, in the order a design is made. The rules hold for every project. */
export const CHECKS = [
  ['requirements', '요구사항', '이 업무에 걸린 요구사항이 모두 확정되었고, 설계가 어디서 답하는지 적혀 있다.'],
  ['procedure', '절차', '단계마다 하는 사람과 다음 단계가 있고, 모든 갈래에 끝이 있다.'],
  ['exceptions', '예외', '예외마다 알아채는 단계, 처리 방법, 화면에 보이는 모습이 있다.'],
  ['drawings', '화면 그림', '사람이 하는 단계마다 화면이 있고 그림이 있다.'],
  ['inputs', '입력 항목', '항목마다 형식, 필수 여부, 규칙, 오류 문구가 있다.'],
  ['services', '버튼과 서버 처리', '버튼마다 하는 일, 되었을 때와 안 되었을 때가 있다.'],
  ['tables', '테이블', '쓰는 컬럼마다 이름, 유형, 필수 여부, 넣는 값이 있다.'],
  ['states', '상태 변화', '어떤 상태에서 무엇을 할 수 있고 다음에 무엇이 되는지 정해져 있다.'],
  ['codes', '코드', '쓰는 코드마다 값과 뜻이 있다.'],
  ['interfaces', '연계', '주고받는 항목, 때, 실패했을 때의 처리가 있다.'],
  ['access', '권한', '하는 일마다 누가 할 수 있는지 정해져 있다.'],
  ['accept', '완료 조건', '정상, 거부, 예외마다 입력 예시, 화면에 보이는 것, 저장되는 값이 있다.'],
  ['agree', '서로 맞음', '문서끼리 다르게 적힌 곳이 없다.'],
  ['confirmed', '확정', '위의 산출물이 모두 확정되었다.'],
].map(([id, name, rule]) => ({ id, name, rule }));

const NONE = /^(?:없음|해당\s?없음|-)\.?$/, EVERYONE = /^(?:모두|전원)$/;
/** The names in a cell that lists several. A person writes 없음 where there is nothing to name. */
export const listed = text => String(text ?? '').split(/\s*[,;]\s*|\s+\/\s+/).map(part => part.trim()).filter(part => part && !NONE.test(part));
/** The names a cell lists. A name `known` has stays whole when it holds a comma of its own. */
export function namesIn(text, known) {
  const whole = String(text ?? '').trim(), parts = whole && known(whole) ? [whole] : listed(whole), found = [];
  for (let at = 0, end; at < parts.length; at = end) { for (end = parts.length; end > at + 1 && !known(parts.slice(at, end).join(', ')); end -= 1); found.push(parts.slice(at, end).join(', ')); }
  return found;
}
const unique = values => [...new Set(values)];
/** A word as the subject of a sentence: 규칙이, 오류 문구가. */
const subject = word => { const last = word.replace(/[’)\s]+$/, '').at(-1) ?? '', code = last.charCodeAt(0) - 0xac00; return `${word}${code >= 0 && code < 11172 && code % 28 === 0 ? '가' : '이'}`; };
const some = (names, most = 4) => `${names.slice(0, most).join(', ')}${names.length > most ? ` 외 ${names.length - most}개` : ''}`;
/** Numbers a name holds beside those of the records it was found by. A bare word with a figure is part of a name (B2층), so only what is written like a number counts. */
const strayOf = (name, found, numbers) => unknownNumbers(name, numbers, found.map(item => item.name)).filter(word => /[-_]/.test(word));
/** Finds what a name stands for, also when a second name follows it in parentheses. */
const seek = (find, name) => { const own = find(name); if (own.length) return own; const [, first, second] = name.match(/^(.+?)\s*\(([^()]+)\)$/) ?? []; return first ? [...find(first), ...find(second)] : []; };
/** The records a cell names, and the names and numbers no record has. */
function resolve(find, text) {
  const found = [], unknown = [];
  for (const part of namesIn(text, name => find.named(name).length > 0)) { const own = seek(find, part); found.push(...own); unknown.push(...(own.length ? strayOf(part, own, find.numbers) : [part])); }
  return { found: unique(found), unknown };
}
const DOES = { 추가: 'C', 등록: 'C', 생성: 'C', 읽기: 'R', 조회: 'R', 수정: 'U', 변경: 'U', 삭제: 'D' };
/** "예약 CU", "시설 (R)", "예약 이력 추가": a table and what is done to it. */
export function tableUse(text) {
  const word = Object.keys(DOES).join('|'), [, name, how] = text.match(new RegExp(String.raw`^(.+?)\s*[\s(:]\s*(\(?[CRUD](?:[·+/]?[CRUD]){0,3}|(?:${word})(?:[·+/](?:${word}))*)\)?$`, 'i')) ?? [];
  if (!name) return { name: text, does: '' };
  const letters = /[CRUD]/i.test(how) ? how.toUpperCase() : how.split(/[·+/]/).map(own => DOES[own]).join('');
  return { name: name.trim(), does: [...'CRUD'].filter(letter => letters.includes(letter)).join('') };
}
/** The number of a piece of work. The check of a whole business carries the number of its process, which one of its screens may have too. */
const workNumber = unit => unit.kind === PROCEDURE_KIND ? `${numberOf(unit)}-전체` : numberOf(unit);
/** The conditions one piece of work is finished by, each with a number a report can name. */
export const acceptOf = unit => (unit.fields.accept ?? []).map((row, index) => ({ no: `${workNumber(unit)}-${String(index + 1).padStart(2, '0')}`, ...row }));
/** Whether a step is done by a program, so that no screen belongs to it. */
const byProgram = actor => /(?:시스템|서버|배치|스케줄러|프로그램)(?:\s*\([^()]*\))?$/.test(actor);
const NEEDED = /^(?:n|no|nn|not\s?null|x|×|필수|불가|아니오|아니요)$/i;
/** Whether a column has to hold a value, or undefined when the table does not say. */
export const isNeeded = column => /pk|기본\s?키/i.test(column.key) || NEEDED.test(column.nullable) ? true : column.nullable ? false : undefined;
// A button may stand twice on a screen, told apart in parentheses: 취소, 취소(확인 창).
const plainName = value => label(String(value).replace(/\([^()]*\)\s*$/, ''));
const TYPED = ['text', 'long', 'number', 'date', 'range', 'select', 'radio', 'check', 'file'], PRESSED = ['main', 'button', 'danger', 'row'];

/** Steps no way leads to, and steps after which the work can never end. */
function lostSteps(rows) {
  const { steps, edges, ends, notes } = flowGraph(rows), reached = new Set([0]), closing = new Set();
  steps.forEach((step, at) => { if (ends.some(end => end.from === at) || !edges.some(edge => edge.from === at)) closing.add(at); });
  for (const at of reached) for (const edge of edges) if (edge.from === at) reached.add(edge.to);
  for (const at of closing) for (const edge of edges) if (edge.to === at) closing.add(edge.from);
  return notes.length ? [] : steps.flatMap((step, at) => !reached.has(at) ? [`${step.order}단계로 가는 길이 없습니다.`] : closing.has(at) ? [] : [`${step.order}단계 뒤에 업무가 끝나는 길이 없습니다.`]);
}

/**
 * What each step is built with: the screen or the batch job it names, and for a step a program takes without naming
 * one, whatever the steps before it are built with, because that is where the program was started.
 */
export function stepUnits(rows, find) {
  const { steps, edges } = flowGraph(rows), units = steps.map(step => new Set(resolve(find, step.row.screen).found)), follows = steps.map(step => byProgram(step.actor) && !step.row.screen);
  for (let grown = true; grown;) { grown = false; for (const { from, to } of edges) if (follows[to]) for (const unit of units[from]) if (!units[to].has(unit)) { units[to].add(unit); grown = true; } }
  return new Map(steps.map((step, at) => [step.row, [...units[at]]]));
}

/**
 * The designs of a project, one for each process. `related` is what createRelations returns, `held` what stageTables
 * does, `terms` the report on replaced words and `stale` tells whether the source of a record changed.
 */
export function createDesigns(studio, { related: ties, held, terms = [], stale = () => false }) {
  const live = kind => studio.enabled.includes(kind) ? studio.items.filter(item => item.kind === kind && item.status !== 'retired') : [];
  const memo = new Map(), related = item => { if (!memo.has(item.id)) memo.set(item.id, ties(item)); return memo.get(item.id); };
  const liveById = new Map(studio.items.filter(item => item.status !== 'retired').map(item => [item.id, item]));
  const find = { place: recordFinder([...live(DRAWN_KIND), ...live('batch-design')]), ...Object.fromEntries(['table-def', 'interface-design'].map(kind => [kind, recordFinder(live(kind))])) };
  const replaced = new Map(); for (const term of terms) for (const use of term.uses) replaced.set(use.itemId, [...replaced.get(use.itemId) ?? [], term.old]);
  /** What a service uses, read from the cell that lists it. A name a record has is taken whole before its last word is read as what is done to it: 예약 조회 may be an interface. */
  const uses = text => { const [tables, links] = [find['table-def'], find['interface-design']], named = name => [...tables.named(name), ...links.named(name)];
    return namesIn(text, name => named(name).length > 0 || named(tableUse(name).name).length > 0).map(part => {
      const use = named(part).length ? { name: part, does: '' } : tableUse(part), items = unique([...seek(tables, use.name), ...seek(links, use.name)]);
      return { text: part, ...use, items, stray: strayOf(use.name, items, [...tables.numbers, ...links.numbers]) }; }); };

  /** Everything one piece of business is made of. What a cell names comes first; while nothing is named yet, what is tied to the process stands in. */
  function scopeOf(process) {
    const { procedure = [], extras = [] } = process.fields, apart = item => process.apart?.includes(item.id) || item.apart?.includes(process.id);
    const own = (kind, from) => unique(from.flatMap(related)).filter(item => item.kind === kind && !apart(item));
    const asked = [...procedure, ...extras].map(row => resolve(find.place, row.screen)), named = unique(asked.flatMap(entry => entry.found)), written = named.filter(item => item.kind === DRAWN_KIND), tiedScreens = own(DRAWN_KIND, [process]);
    const screens = written.length ? written : numbered(tiedScreens), batches = unique([...named.filter(item => item.kind !== DRAWN_KIND), ...own('batch-design', [process])]);
    /**
     * What the buttons of a unit call: a service of its own, or one of another unit of the business, which is then named
     * after it: 예약 취소 (SCR-02). The name has to mean one screen of the whole project, so that a screen several
     * businesses use calls the same service in each of them.
     */
    const callsOf = (unit, units) => {
      const service = (from, name) => from.fields.services?.find(row => label(row.name) === label(name));
      return (unit.fields.actions ?? []).flatMap(row => namesIn(row.server, name => Boolean(service(unit, name)))).map(name => {
        const own = service(unit, name), [, called = name, place] = name.match(/^(.+?)\s*\(([^()]+)\)$/) ?? [], meant = own ? [unit] : place ? find.place(place).filter(other => service(other, called)) : [], from = meant.length === 1 && units.includes(meant[0]) ? meant[0] : undefined;
        return { by: unit, name, called, from, row: own ?? (from && service(from, called)) };
      });
    };
    const usesOf = units => units.flatMap(unit => (unit.fields.services ?? []).flatMap(row => uses(row.uses).map(use => ({ unit, service: row.name, ...use }))));
    const first = usesOf([...screens, ...batches]), called = new Set(first.flatMap(use => use.items).filter(item => item.kind === 'interface-design'));
    const links = unique([...called, ...own('interface-design', [process, ...screens, ...batches])]), alone = links.filter(item => !called.has(item) && item.fields.services?.length);
    const units = [...screens, ...batches, ...alone], used = [...first, ...usesOf(alone)], usedTables = unique(used.flatMap(use => use.items).filter(item => item.kind === 'table-def')), tiedTables = own('table-def', [process, ...units]);
    return {
      screens, batches, units, uses: used, called, calls: units.flatMap(unit => callsOf(unit, units)), interfaces: links, unknownScreens: unique(asked.flatMap(entry => entry.unknown)),
      idleScreens: written.length ? tiedScreens.filter(item => !written.includes(item)) : [], tables: usedTables.length ? usedTables : tiedTables, idleTables: usedTables.length ? tiedTables.filter(item => !usedTables.includes(item)) : [],
      codes: own('code-def', [process, ...units]), planned: own('interface-def', [process, ...units]),
      requirements: own(REQUIREMENT_KIND, [process, ...units]).sort((left, right) => numberOf(left).localeCompare(numberOf(right), 'en', { numeric: true })),
    };
  }

  /** What the records hold of the things a person can decide a business does without. While there is any, the check looks at it whatever was decided. */
  const written = {
    exceptions: ({ process }) => (process.fields.exceptions ?? []).map(row => row.code || row.when),
    tables: ({ scope }) => [...scope.tables.map(item => item.name), ...scope.uses.filter(use => !use.items.length).map(use => use.name), ...scope.units.flatMap(unit => (unit.fields.writes ?? []).map(row => row.table || `${row.service}의 저장하는 값`))],
    states: ({ process }) => (process.fields.states ?? []).map(row => [row.from, row.to].filter(Boolean).join(' → ')),
    codes: ({ scope }) => scope.codes.map(item => item.name),
    interfaces: ({ scope }) => [...scope.interfaces, ...scope.planned].map(item => item.name),
  };
  const rules = {
    requirements({ scope, lack }) {
      if (!scope.requirements.length) lack('연결된 요구사항이 없습니다. 수정에서 이 업무나 화면에 요구사항을 연결해 주세요.');
      for (const item of scope.requirements) {
        if (item.status !== 'confirmed') lack('확정되지 않았습니다.', item);
        if (DEVELOPMENT_CATEGORIES.includes(item.fields.category) && !scope.units.some(unit => related(unit).includes(item))) lack('어느 화면에서 다루는지 없습니다. 다루는 화면에 연결해 주세요.', item);
      }
    },
    procedure({ process, lack }) {
      const state = procedureState(process, held(process)), rows = process.fields.procedure;
      if (!rows) { lack(state === 'stages' ? '한 문서의 단계표만 있습니다. 처리 절차를 정리해 주세요.' : '처리 절차를 아직 정리하지 않았습니다.', process, 'procedure'); return; }
      for (const text of [...procedureGaps(rows), ...lostSteps(rows)]) lack(text, process, 'procedure');
      if (state === 'changed') lack('절차를 정리한 뒤에 바뀐 문장이나 답변을 확인하지 않았습니다.');
    },
    exceptions({ process, lack }) {
      const rows = process.fields.exceptions ?? [], orders = new Set((process.fields.procedure ?? []).map(row => label(row.order)));
      if (!rows.length) lack('예외 처리가 없습니다. 예외가 없는 업무이면 해당 없음으로 정해 주세요.', process, 'exceptions');
      for (const row of rows) {
        const missing = [['code', '번호'], ['at', '알아채는 단계'], ['action', '처리 방법'], ['shown', '화면에 보이는 것']].filter(([key]) => !row[key]).map(([, name]) => name), unknown = orders.size ? listed(row.at).filter(at => !orders.has(label(at.replace(/\s*단계$/, '')))) : [];
        if (missing.length) lack(`‘${row.code || row.when}’ 예외에 비어 있는 것: ${missing.join(', ')}`, process, 'exceptions');
        if (unknown.length) lack(`‘${row.code || row.when}’ 예외에 적은 단계가 처리 절차에 없습니다: ${unknown.join(', ')}`, process, 'exceptions');
      }
    },
    drawings({ process, scope, lack }) {
      const { procedure = [], extras = [] } = process.fields, built = stepUnits(procedure, find.place), bare = procedure.filter(row => row.actor && !row.screen && !built.get(row).length).map(row => row.order), loose = extras.filter(row => !row.screen).map(row => row.does);
      if (!procedure.length && !scope.screens.length) lack('어느 화면에서 하는지 정해지지 않았습니다.');
      if (bare.length) lack(`화면이나 배치가 적히지 않은 단계: ${some(bare, 8)}. 어느 것도 쓰지 않으면 ‘없음’이라고 적습니다.`, process, 'procedure');
      if (loose.length) lack(`화면이 적히지 않은 일: ${some(loose)}`, process, 'extras');
      if (scope.unknownScreens.length) lack(`화면설계서와 배치설계서에 없는 이름: ${some(scope.unknownScreens)}`, process, 'procedure');
      for (const screen of scope.screens) if (!screen.drawing?.parts.length) lack('화면 그림이 없습니다.', screen);
    },
    inputs({ scope, lack, unbuilt }) {
      if (unbuilt) return;
      for (const screen of scope.screens) {
        const { inputs } = screen.fields, drawn = screen.drawing?.parts.filter(part => TYPED.includes(part.type)).length ?? 0;
        if (!inputs.length && drawn) lack(`그림에는 입력 칸이 ${drawn}개 있는데 입력 항목이 없습니다.`, screen, 'inputs');
        for (const [key, name] of [['type', '형식'], ['required', '필수 여부'], ['rule', '규칙'], ['error', '오류 문구']]) { const bare = inputs.filter(row => !row[key]).map(row => row.name); if (bare.length) lack(`${subject(name)} 없는 입력 항목: ${some(bare)}`, screen, 'inputs'); }
      }
    },
    services({ scope, lack, unbuilt }) {
      if (unbuilt) return;
      for (const unit of scope.units) {
        const { actions = [], services = [] } = unit.fields, list = (test, says, field = 'actions') => { const found = actions.filter(test).map(row => row.name); if (found.length) lack(`${says}: ${some(found)}`, unit, field); };
        if (unit.kind !== DRAWN_KIND && !services.length) lack('서버 처리가 없습니다.', unit, 'services');
        list(row => !row.behavior, '하는 일이 없는 버튼'); list(row => !row.server, '서버 처리가 적히지 않은 버튼');
        // A service of the same name on another screen does not stand in by itself: two screens may each have a 저장 of their own.
        const open = scope.calls.filter(call => call.by === unit && !call.row), unknown = unique(open.map(call => call.name)), lent = open.flatMap(({ called }) => scope.units.filter(other => other !== unit && other.fields.services?.some(row => label(row.name) === label(called))).map(other => `${called} (${numbersOf(other)[0] ?? other.name})`));
        if (unknown.length) lack(`이 화면에 내용이 적히지 않은 서버 처리: ${some(unknown)}.${lent.length ? ` 다른 화면의 것을 함께 쓰면 버튼의 서버 처리에 ‘${lent[0]}’처럼 적습니다. 이름이 같은 화면이 여럿이면 화면 번호로 적습니다.` : ''}`, unit, lent.length ? 'actions' : 'services');
        for (const [key, name] of [['takes', '받는 값'], ['does', '하는 일'], ['refuses', '거부하는 때']]) { const bare = services.filter(row => !row[key]).map(row => row.name); if (bare.length) lack(`${subject(name)} 없는 서버 처리: ${some(bare)}`, unit, 'services'); }
      }
    },
    tables({ scope, lack, unbuilt }) {
      if (unbuilt) return;
      if (!scope.units.some(unit => unit.fields.services?.length)) { lack('서버 처리가 없어 어떤 테이블을 쓰는지 알 수 없습니다.'); return; }
      const columnOf = (table, name) => table.fields.columns.find(column => [column.name, column.logicalName].some(own => own && label(own) === label(name)));
      const touched = new Map(), touch = (table, column) => { if (!touched.has(table)) touched.set(table, new Set()); touched.get(table).add(column); };
      for (const unit of scope.units) {
        const { services = [], writes = [] } = unit.fields, own = new Set(services.map(row => label(row.name)));
        const bare = services.filter(row => !row.uses).map(row => row.name); if (bare.length) lack(`쓰는 테이블이 없는 서버 처리: ${some(bare)}`, unit, 'services');
        const uses = scope.uses.filter(use => use.unit === unit), lost = unique(uses.flatMap(use => use.items.length ? use.stray : [use.name])), vague = unique(uses.filter(use => !use.does && use.items.some(item => item.kind === 'table-def')).map(use => use.name));
        if (lost.length) lack(`테이블정의서와 인터페이스설계서에 없는 이름: ${some(lost)}`, unit, 'services');
        if (vague.length) lack(`무엇을 하는지(C·R·U·D) 없는 테이블: ${some(vague)}`, unit, 'services');
        const stored = writes.map(row => ({ ...row, tables: seek(find['table-def'], row.table) }));
        for (const [test, says] of [[row => !own.has(label(row.service)), '서버 처리에 없는 이름'], [row => !row.tables.length, '테이블정의서에 없는 테이블']]) { const found = unique(stored.filter(test).map(row => says.startsWith('서버') ? row.service : row.table || '(빈 칸)')); if (found.length) lack(`저장하는 값에 ${says}: ${some(found)}`, unit, 'writes'); }
        // Only what a service names as its own table is confirmed, printed and handed over with the work.
        const unsaid = unique(stored.filter(row => own.has(label(row.service))).flatMap(row => row.tables.filter(table => !uses.some(use => label(use.service) === label(row.service) && /[CU]/.test(use.does) && use.items.includes(table))).map(table => `${row.service} → ${table.name}`)));
        if (unsaid.length) lack(`값을 넣는데 서버 처리의 쓰는 테이블에 C나 U로 적히지 않은 테이블: ${some(unsaid)}`, unit, 'services');
        const empty = stored.filter(row => !row.column || !row.value).length, strange = [];
        if (empty) lack(`저장하는 값에 컬럼이나 넣는 값이 빈 줄: ${empty}개`, unit, 'writes');
        for (const row of stored) for (const table of row.tables) if (row.column) { const column = columnOf(table, row.column); if (column) touch(table, column); else strange.push(`${table.name}.${row.column}`); }
        if (strange.length) lack(`테이블정의서에 없는 컬럼: ${some(unique(strange))}`, unit, 'writes');
        for (const use of uses) for (const table of use.items) {
          if (table.kind !== 'table-def' || !/[CU]/.test(use.does)) continue;
          const kept = stored.filter(row => label(row.service) === label(use.service) && row.tables.includes(table));
          if (!kept.length) { lack(`서버 처리 ‘${use.service}’에서 ‘${table.name}’에 넣는 값이 없습니다.`, unit, 'writes'); continue; }
          const need = use.does.includes('C') ? table.fields.columns.filter(column => isNeeded(column) && !kept.some(row => columnOf(table, row.column) === column)).map(column => column.logicalName || column.name) : [];
          if (need.length) lack(`서버 처리 ‘${use.service}’에서 ‘${table.name}’의 필수 컬럼에 넣는 값이 없습니다: ${some(need)}`, unit, 'writes');
        }
      }
      for (const [table, columns] of touched) for (const [test, name] of [[column => !column.type, '유형'], [column => isNeeded(column) === undefined, '널 허용']]) { const bare = [...columns].filter(test).map(column => column.name); if (bare.length) lack(`${subject(name)} 없는 컬럼: ${some(bare)}`, table, 'columns'); }
    },
    states({ process, lack }) {
      const rows = process.fields.states ?? [], bare = rows.filter(row => !row.does || !row.to).length;
      if (!rows.length) lack('상태 변화가 없습니다. 상태가 바뀌지 않는 업무이면 해당 없음으로 정해 주세요.', process, 'states');
      if (bare) lack(`하는 일이나 다음 상태가 빈 줄: ${bare}개`, process, 'states');
    },
    codes({ scope, lack }) {
      if (!scope.codes.length) lack('쓰는 코드가 연결되어 있지 않습니다. 코드를 쓰지 않는 업무이면 해당 없음으로 정해 주세요.');
      for (const code of scope.codes) { const bare = code.fields.codes.filter(row => !row.name).map(row => row.code); if (!code.fields.codes.length) lack('코드 값이 없습니다.', code, 'codes'); else if (bare.length) lack(`뜻이 없는 값: ${some(bare)}`, code, 'codes'); }
    },
    interfaces({ scope, lack }) {
      const near = item => scope.interfaces.some(design => related(design).includes(item) || label(design.name) === label(item.name));
      if (!scope.interfaces.length && !scope.planned.length) lack('연계가 연결되어 있지 않습니다. 다른 시스템과 주고받지 않는 업무이면 해당 없음으로 정해 주세요.');
      for (const item of scope.planned) if (!near(item)) lack('이 연계의 인터페이스설계서가 없습니다.', item);
      for (const item of scope.interfaces) {
        const missing = [[item.fields.fields.length, '주고받는 항목'], [item.fields.timing, '주고받는 때'], [item.fields.errorHandling, '실패했을 때의 처리']].filter(([value]) => !value).map(([, name]) => name);
        if (missing.length) lack(`비어 있는 것: ${missing.join(', ')}`, item, item.fields.fields.length ? 'timing' : 'fields');
        if (!scope.called.has(item) && !scope.units.includes(item)) lack('어느 서버 처리가 쓰는지 없습니다. 화면 없이 따로 만들면 이 연계에 서버 처리를 적습니다.', item, 'services');
      }
    },
    access({ scope, lack, unbuilt }) {
      if (unbuilt) return;
      for (const screen of scope.screens) {
        const { roles, actions } = screen.fields, known = new Set(roles.map(label));
        if (!roles.length) { lack('사용 역할이 없습니다.', screen, 'roles'); continue; }
        const bare = roles.length > 1 ? actions.filter(row => !row.who).map(row => row.name) : [], strange = unique(actions.flatMap(row => listed(row.who)).filter(name => !EVERYONE.test(name) && !known.has(label(name))));
        if (bare.length) lack(`누가 누르는지 없는 버튼: ${some(bare)}`, screen, 'actions');
        if (strange.length) lack(`사용 역할에 없는 사람: ${some(strange)}`, screen, 'actions');
      }
    },
    accept({ process, scope, lack, unbuilt }) {
      if (unbuilt) return;
      const all = [];
      for (const unit of [...scope.units, process]) {
        const rows = unit.fields.accept ?? [], missing = unit === process ? [] : ['정상', '거부'].filter(kind => !rows.some(row => row.kind === kind));
        all.push(...rows);
        if (missing.length) lack(`완료 조건에 없는 것: ${missing.join(', ')}`, unit, 'accept');
        const bare = rows.flatMap((row, at) => [['given', '상태'], ['act', '하는 일'], ['shown', '화면에 보이는 것'], ['saved', '저장되는 값']].some(([key]) => !row[key]) ? [at + 1] : []);
        if (bare.length) lack(`빈칸이 있는 완료 조건: ${some(bare, 8)}번`, unit, 'accept');
      }
      const covered = number => all.some(row => holdsNumber(row.covers, number));
      const open = (process.fields.exceptions ?? []).map(row => row.code).filter(code => code && !covered(code));
      if (open.length) lack(`확인하는 완료 조건이 없는 예외: ${some(open, 8)}`);
      for (const item of scope.requirements) if (DEVELOPMENT_CATEGORIES.includes(item.fields.category) && ![item.number, ...numbersOf(item)].filter(Boolean).some(covered)) lack('확인하는 완료 조건이 없습니다.', item);
    },
    agree({ process, scope, records, lack }) {
      for (const item of records) {
        const conflicts = openIssues(studio, item.id).filter(issue => issue.kind === 'conflict').length, offers = proposalsOf(studio, item.id).length;
        if (conflicts) lack(`문서끼리 다르게 적힌 내용 ${conflicts}건을 정하지 않았습니다.`, item);
        if (offers) lack(`반영할지 정하지 않은 변경 제안: ${offers}건`, item);
        if (replaced.has(item.id)) lack(`바뀐 말이 남아 있습니다: ${some(replaced.get(item.id))}`, item);
        if (stale(item)) lack('근거로 삼은 문서가 바뀌었습니다. 열어서 출처의 ‘바뀐 근거 확인’을 해 주세요.', item);
      }
      for (const item of scope.idleScreens) lack('이 업무에 연결된 화면인데 어느 단계에도 적혀 있지 않습니다.', item);
      for (const item of scope.idleTables) lack('이 업무에 연결된 테이블인데 어느 서버 처리에도 적혀 있지 않습니다.', item);
      for (const screen of scope.screens) {
        const { drawing, fields } = screen;
        if (!drawing) continue;
        const count = tally(drawing), left = [[count.missing, '빠짐'], [count.open, '판정 안 됨']].filter(([number]) => number).map(([number, name]) => `${name} ${number}건`), state = drawingState(screen, related(screen), liveById);
        if (left.length) lack(`그림과 요구사항의 대조에 남은 것: ${left.join(', ')}`, screen);
        if (state.screen || state.added.length || state.changed.length || state.old.length) lack('그림을 그린 뒤에 화면이나 요구사항이 바뀌었습니다.', screen);
        for (const [types, rows, name, field] of [[TYPED, fields.inputs, '입력 항목', 'inputs'], [PRESSED, fields.actions, '버튼', 'actions']]) {
          if (!rows.length) continue;
          const drawn = drawing.parts.filter(part => types.includes(part.type)), only = (from, other) => unique(from.filter(one => !other.some(two => plainName(two.name) === plainName(one.name))).map(one => one.name)), pictured = only(drawn, rows), told = only(rows, drawn);
          if (pictured.length) lack(`그림에만 있는 ${name}: ${some(pictured)}`, screen, field);
          if (told.length) lack(`그림에 없는 ${name}: ${some(told)}`, screen, field);
        }
      }
      // A screen several businesses use is finished by the conditions of all of them.
      const numbersFor = unit => plans.filter(plan => plan.process === process || plan.scope.units.includes(unit)).flatMap(plan => [...plan.scope.requirements.flatMap(item => [item.number, ...numbersOf(item)]), ...(plan.process.fields.exceptions ?? []).map(row => row.code)]).filter(Boolean);
      const wrong = numbers => text => numbers.some(number => holdsNumber(text, number)) ? unknownNumbers(text, numbers) : [text];
      for (const unit of [...scope.units, process]) { const strange = unique((unit.fields.accept ?? []).flatMap(row => listed(row.covers)).flatMap(wrong(numbersFor(unit)))); if (strange.length) lack(`이 업무에 없는 번호를 확인하는 완료 조건: ${some(strange)}`, unit, 'accept'); }
      for (const [at, unit] of scope.units.entries()) if (scope.units.findIndex(other => numberOf(other) === numberOf(unit)) < at) lack(`이 업무의 다른 화면이나 배치와 번호가 같습니다: ${numberOf(unit)}`, unit, unit.kind === DRAWN_KIND ? 'code' : 'refs');
    },
    confirmed({ records, lack }) {
      for (const item of records) {
        const open = openIssues(studio, item.id), asked = open.filter(issue => issue.kind !== 'conflict').length;
        if (item.status === 'confirmed') { if (asked) lack(`확정한 뒤에 생긴 질문 ${asked}건에 답하지 않았습니다.`, item); }
        else if (item.kind !== REQUIREMENT_KIND) lack(`확정되지 않았습니다${open.length ? `(정할 것 ${open.length}건)` : ''}.`, item);
      }
    },
  };

  const plans = numbered(live(PROCEDURE_KIND)).map(process => ({ process, scope: scopeOf(process) }));
  const list = plans.map(({ process, scope }) => {
    const absent = new Set(process.fields.absent ?? []), records = unique([process, ...scope.units, ...scope.tables, ...scope.interfaces, ...scope.codes, ...scope.requirements]), unbuilt = !scope.units.length;
    const gates = CHECKS.map(({ id }) => {
      const there = unique(written[id]?.({ process, scope }) ?? []), held = there.length ? { held: true } : {};
      if (absent.has(ABSENT[id])) return there.length ? { id, state: 'lack', ...held, gaps: [{ text: `해당 없음으로 정했는데 적혀 있거나 연결된 것이 있습니다: ${some(there)}. 이것을 지우거나 빼고, 쓰는 것이면 ‘다시 점검하기’를 눌러 주세요.`, id: process.id }] } : { id, state: 'none', gaps: [] };
      const gaps = [], lack = (text, item = process, field) => { gaps.push({ text, id: item.id, ...(field ? { field } : {}) }); };
      rules[id]({ process, scope, records, unbuilt, lack });
      if (unbuilt && ['inputs', 'services', 'tables', 'access', 'accept'].includes(id)) lack('만들 화면이나 배치가 정해지지 않아 확인할 수 없습니다.');
      return { id, state: gaps.length ? 'lack' : 'pass', ...held, gaps };
    });
    return { id: process.id, process, scope, records, gates, passed: gates.filter(gate => gate.state !== 'lack').length, ok: gates.every(gate => gate.state !== 'lack') };
  });

  /**
   * The work of development: a screen with what it does on the server, a batch job, an interface nothing else calls, and
   * the check of the whole business where one is written. Work exists once a design it belongs to passes every check, and
   * is made from the designs that pass: one that only begins to use the screen has no say in it yet. Work somebody took
   * up stays when its design is opened again (`ok`) and when no design names it any more (`designs` is then empty).
   */
  const kept = new Map((studio.work ?? []).map(entry => [entry.id, entry])), owners = new Map();
  for (const design of list) for (const unit of [...design.scope.units, ...(design.process.fields.accept?.length ? [design.process] : [])]) owners.set(unit, [...owners.get(unit) ?? [], design]);
  for (const item of studio.items) if (!owners.has(item) && (kept.get(item.id)?.state ?? 'todo') !== 'todo') owners.set(item, []);
  const works = [...owners].map(([unit, all]) => {
    const { round = '', owner = '', state = 'todo', at = '' } = kept.get(unit.id) ?? {}, passed = all.filter(design => design.ok), own = passed.length ? passed : all, whole = unit.kind === PROCEDURE_KIND;
    return { id: unit.id, kind: unit.kind, number: workNumber(unit), title: whole ? `${unit.name} 전체 확인` : unit.name, designs: own.map(design => design.id), ok: passed.length > 0,
      requirements: (whole && own.length ? own[0].scope.requirements : related(unit).filter(item => item.kind === REQUIREMENT_KIND)).map(item => item.id), accept: acceptOf(unit), round, owner, state, at };
  }).filter(work => work.ok || work.state !== 'todo');
  /** The services of other units the buttons of this one call. They are built once and belong to the work of both. */
  const sharedBy = ({ scope }, unit) => { const own = scope.calls.filter(call => call.by === unit && call.row && call.from !== unit); return own.filter((call, at) => own.findIndex(other => other.row === call.row) === at); };
  /** What a unit uses, the services it shares with another unit included. */
  const usedBy = (design, unit) => { const shared = sharedBy(design, unit); return design.scope.uses.filter(use => use.unit === unit || shared.some(call => call.from === use.unit && call.row.name === use.service)); };
  /** The codes one unit of a business is built with: its own, those of the units whose services it calls, and those of the business as a whole. What only another unit uses is none of its concern. */
  const codesOf = (design, unit) => { const from = [design.process, unit, ...sharedBy(design, unit).map(call => call.from)]; return design.scope.codes.filter(code => unit === design.process || from.some(item => related(item).includes(code))); };
  return { list, works, uses, codesOf, sharedBy, usedBy, of: id => list.find(design => design.id === id), work: id => works.find(work => work.id === id) };
}

/** What a design is made of beside its process, for the screen that shows it. */
export const scopeIds = ({ scope }) => unique([...scope.units, ...scope.tables, ...scope.interfaces, ...scope.codes, ...scope.requirements, ...scope.idleScreens, ...scope.idleTables, ...scope.planned]).map(item => item.id);
