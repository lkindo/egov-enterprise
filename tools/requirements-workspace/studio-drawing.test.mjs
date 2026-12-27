import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import JSZip from 'jszip';
import sharp from 'sharp';
import { createEmptyBacklogPack } from '../../scripts/export-deliverables-workspace.mjs';
import { createRequirementsEngine, initialRequirementsMetadata, validateRequirementsMetadata } from './engine.mjs';
import { stateShowing, sheetHtml, statesShowing, tally, verdict } from './public/studio-drawing.mjs';
import { createRequirementsStore } from './store.mjs';
import { DRAWING_LIMITS, normalizeDrawing } from './studio-drawing.mjs';
import { applyChecks, baselineItem, createItem, initialStudio, itemReady, openIssues, raiseQuestions, resolveIssue, saveCheck, saveItem, saveLayout, setDrawing, setItemStatus, validateStudio } from './studio-model.mjs';
import { buildDocument, documentFile } from './studio-render.mjs';
import { REQUEST_LIMIT, batchLines, compareRequest, drawRequest, readCompare, readDrawing } from './studio-tasks.mjs';
import { context } from './test-fixtures/ai.mjs';
import { CONSENT, clause, compareReply, drawReply, sourceOf, studioRunner } from './test-fixtures/studio.mjs';

const NOW = '2026-12-27T00:00:00.000Z';
const layout = {
  path: '예약 › 신청', states: [{ id: 's1', name: '신청 전' }, { id: 's2', name: '신청 뒤' }],
  areas: [{ id: 'a1', name: '신청 내용', type: 'form' }, { id: 'a2', name: '', type: 'actions' }, { id: 'a3', name: '신청할까요?', type: 'dialog', in: ['s2'] }],
  parts: [
    { id: 'p1', area: 'a1', name: '이용일', type: 'date', need: true, samples: ['2026-12-30'], basis: 'doc', why: '제안요청서', at: ['SRC-1/C-1'] },
    { id: 'p2', area: 'a1', name: '이용 목적', type: 'long', basis: 'guess', why: '이름만 있습니다.' },
    { id: 'p3', area: 'a2', name: '신청', type: 'main', off: ['s2'], basis: 'doc' },
    { id: 'p4', area: 'a3', name: '확인', type: 'button', basis: 'guess' },
  ],
};
function screen() {
  const studio = initialStudio();
  const requirement = createItem(studio, { kind: 'requirement', name: '예약 신청', fields: { category: 'SFR', definition: '시민은 예약을 신청한다.', details: ['이용일을 적는다.', '이용 목적을 적는다.'] }, origin: 'user' });
  const item = createItem(studio, { kind: 'screen-def', name: '예약 신청 화면', fields: { code: 'SCR-RSV-010', description: '예약을 신청한다.', actions: [{ name: '신청' }] }, origin: 'user' });
  item.links = [requirement.id];
  setDrawing(studio, item, layout, [], NOW);
  const line = text => ({ r: requirement.id, text });
  const compare = found => applyChecks(studio, item, { lines: [line('시민은 예약을 신청한다.'), line('이용일을 적는다.'), line('이용 목적을 적는다.')], found, compared: [{ i: requirement.id, h: 'a'.repeat(16) }], far: [] }, NOW);
  return { studio, item, requirement, line, compare };
}
const layoutOf = item => { const { path, states, areas, parts } = structuredClone(item.drawing); return { path, states, areas, parts }; };

test('a stored drawing holds only known areas, parts and states, and storing it twice changes nothing', () => {
  const drawing = normalizeDrawing({ ...layout, html: '<b>x</b>', parts: [...layout.parts, { area: 'a9', name: '없는 영역', type: 'text' }, { area: 'a1', name: '모르는 유형', type: 'iframe' }, { area: 'a1', name: '새 칸', type: 'text', in: ['s1', 's2', 's7'], samples: ['', '둘째', ''] }], checks: [{ r: 'REQ-0001', text: '문장', result: 'shown', parts: ['p1', 'p99'], state: 's9' }], seen: [{ i: 'REQ-0001', h: 'xyz' }] });
  assert.deepEqual(normalizeDrawing(drawing), drawing);
  assert.equal('html' in drawing, false);
  assert.deepEqual(drawing.parts.map(part => [part.id, part.area]), [['p1', 'a1'], ['p2', 'a1'], ['p5', 'a1'], ['p3', 'a2'], ['p4', 'a3']], 'parts follow their areas, and a new part takes the next free number');
  const added = drawing.parts.find(part => part.id === 'p5');
  assert.deepEqual([added.in, added.samples], [[], ['', '둘째']], 'naming every state says the same as naming none; an empty sample keeps the row of the next one');
  assert.deepEqual([drawing.checks[0].parts, 'state' in drawing.checks[0], drawing.seen], [['p1'], false, []]);
  const { studio, item } = screen();
  assert.equal(validateStudio(studio), true);
  item.drawing.parts[0].type = 'script';
  assert.throws(() => validateStudio(studio), { code: 'STUDIO_STATE_INVALID' });
});

test('the picture shows the parts of one state, escapes every text and marks what is not in a document', () => {
  const drawing = normalizeDrawing({ ...layout, parts: [...layout.parts, { area: 'a1', name: '<img src=x>', type: 'text', samples: ['"><script>'] }] });
  const before = sheetHtml(drawing, { name: '예약 <신청>', state: 's1' }), after = sheetHtml(drawing, { name: '예약', state: 's2', live: true });
  assert.ok(!before.includes('신청할까요?') && after.includes('신청할까요?'), 'a window belongs to its state');
  assert.ok(!before.includes('<img') && !before.includes('<script') && before.includes('예약 &lt;신청&gt;'));
  assert.ok(!before.includes('<button') && after.includes('data-a="part-pick" data-v="p1"'), 'only the live picture has controls');
  assert.match(before, /dw-no dw-guess">2</);
  assert.ok(!before.includes('dw-main dw-off') && after.includes('dw-main dw-off'), 'a part can be locked in a state');
  assert.doesNotMatch(before + after, /\sstyle="|\son[a-z]+="/u);
  assert.deepEqual([stateShowing(drawing, ['p4'], 's1'), stateShowing(drawing, ['p1'], 's2'), stateShowing(drawing, [], 's2')], ['s2', 's2', 's2']);
});

test('removing a part turns the statements it showed into missing ones, and a new part never takes their place', () => {
  const { studio, item, line, compare } = screen();
  compare([{ ...line('이용일을 적는다.'), result: 'shown', parts: ['p1'] }, { ...line('시민은 예약을 신청한다.'), result: 'shown', parts: ['p3', 'p4'] }]);
  assert.deepEqual([tally(item.drawing).shown, tally(item.drawing).missing], [2, 0]);
  const next = layoutOf(item);
  next.parts = [...next.parts.filter(part => !['p1', 'p4'].includes(part.id)), { area: 'a1', name: '새 요소', type: 'text' }];
  saveLayout(studio, { itemId: item.id, rev: item.rev, layout: next });
  assert.equal(item.drawing.parts.find(part => part.name === '새 요소').id, 'p5', 'the id of a part removed in the same edit is not reused');
  assert.deepEqual(item.drawing.checks.map(check => [check.lost, verdict(check)]), [[['확인'], 'missing'], [['이용일'], 'missing']], 'losing one of several parts is enough');
  assert.equal(validateStudio(studio), true);
});

test('an edit is saved whole or not at all, and only on the drawing the person saw', () => {
  const { studio, item } = screen(), before = structuredClone(item);
  const save = change => { const next = layoutOf(item); change(next); return () => saveLayout(studio, { itemId: item.id, rev: item.rev, layout: next }); };
  assert.throws(save(next => { next.parts[0].name = ' '; }), { code: 'STUDIO_DRAWING_INVALID' });
  assert.throws(save(next => { next.parts[0].act = '가'.repeat(DRAWING_LIMITS.act + 1); }), { code: 'STUDIO_DRAWING_INVALID' });
  assert.throws(save(next => { next.parts[0].samples = Array(DRAWING_LIMITS.samples + 1).fill('값'); }), { code: 'STUDIO_DRAWING_INVALID' });
  assert.throws(save(next => { next.areas = next.areas.slice(1); }), { code: 'STUDIO_DRAWING_INVALID' }, 'a part may not lose its area without a trace');
  assert.throws(() => saveLayout(studio, { itemId: item.id, rev: item.rev - 1, layout: layoutOf(item) }), { code: 'STUDIO_ITEM_CONFLICT' });
  assert.deepEqual(item, before);
});

test('a question the comparison raises blocks confirmation, is not asked again once answered, and closes when it no longer applies', () => {
  const { studio, item, line, compare } = screen(), ask = question => [{ ...line('이용 목적을 적는다.'), result: 'ask', parts: ['p2'], note: '', question }];
  compare(ask('이용 목적은 코드에서 고릅니까?'));
  const [issue] = openIssues(studio, item.id);
  assert.deepEqual([issue.text, issue.alone, item.drawing.checks[0].q, itemReady(studio, item)], ['이용 목적은 코드에서 고릅니까?', 1, issue.id, false]);
  compare(ask('이용 목적의 길이 한도는 얼마입니까?'));
  assert.deepEqual(openIssues(studio, item.id).map(entry => entry.text), ['이용 목적의 길이 한도는 얼마입니까?'], 'the question of the earlier comparison is closed');
  compare(ask('이용 목적은 코드에서 고릅니까?'));
  assert.deepEqual(openIssues(studio, item.id).map(entry => entry.id), [issue.id], 'the same question comes back under its own id');
  resolveIssue(studio, issue.id, { note: '글로 적는다.', group: [issue.id] });
  compare(ask('이용 목적은 코드에서 고릅니까?'));
  assert.deepEqual([openIssues(studio, item.id).length, item.drawing.checks[0].q, item.note], [0, issue.id, '글로 적는다.']);
  assert.equal(validateStudio(studio), true);
});

test('a drawing asks what a person has to decide, and a new drawing keeps only what it asks itself', () => {
  const { studio, item, line, compare } = screen(), open = () => openIssues(studio, item.id).map(issue => issue.text);
  setDrawing(studio, item, layout, ['이용 목적은 코드에서 고릅니까?', '신청 뒤에도 고칠 수 있습니까?'], NOW);
  assert.deepEqual([open(), item.drawing.asks.length, itemReady(studio, item)], [['이용 목적은 코드에서 고릅니까?', '신청 뒤에도 고칠 수 있습니까?'], 2, false]);
  compare([{ ...line('이용 목적을 적는다.'), result: 'ask', parts: ['p2'], note: '', question: '이용 목적은 코드에서 고릅니까?' }]);
  assert.deepEqual([open().length, item.drawing.checks[0].q], [2, item.drawing.asks[0]], 'the comparison points at the question already asked');
  compare([{ ...line('이용 목적을 적는다.'), result: 'shown', parts: ['p2'] }]);
  assert.equal(open().length, 2, 'a comparison does not close what the drawing asks');
  setDrawing(studio, item, layout, ['신청 뒤에도 고칠 수 있습니까?'], NOW);
  assert.deepEqual(open(), ['신청 뒤에도 고칠 수 있습니까?']);
  assert.equal(validateStudio(studio), true);
});

test('a question the documents raised outlives the drawing that repeats it, and a person’s doubt is a question too', () => {
  const { studio, item, line, compare } = screen(), open = () => openIssues(studio, item.id).map(issue => issue.text);
  raiseQuestions(studio, item, ['이용 목적은 코드에서 고릅니까?'], [], NOW);
  setDrawing(studio, item, layout, ['이용 목적은 코드에서 고릅니까?', '신청 뒤에도 고칠 수 있습니까?'], NOW);
  compare([{ ...line('이용 목적을 적는다.'), result: 'ask', parts: ['p2'], question: '이용 목적은 코드에서 고릅니까?' }]);
  assert.equal(open().length, 2);
  setDrawing(studio, item, layout, [], NOW);
  assert.deepEqual(open(), ['이용 목적은 코드에서 고릅니까?'], 'only the question of the drawing itself is closed');
  compare([{ ...line('이용일을 적는다.'), result: 'missing', parts: [] }]);
  resolveIssue(studio, openIssues(studio, item.id)[0].id, { note: '글로 적는다.' });
  const decide = (result, note) => saveCheck(studio, { itemId: item.id, rev: item.rev, id: item.drawing.checks[0].id, result, parts: [], note }, NOW);
  assert.equal(itemReady(studio, item), true);
  decide('ask', '오늘보다 앞선 날도 됩니까?');
  assert.deepEqual([open(), itemReady(studio, item)], [['오늘보다 앞선 날도 됩니까?'], false]);
  decide('ask', '');
  assert.deepEqual(open(), ['오늘보다 앞선 날도 됩니까?'], 'without new words the question stays the same');
  decide('missing', '');
  assert.deepEqual([open(), itemReady(studio, item), validateStudio(studio)], [[], true, true]);
});

test('when there are more findings than a drawing holds, what a person decided stays and the rest is not called unrelated', () => {
  const studio = initialStudio(), item = createItem(studio, { kind: 'screen-def', name: '큰 화면', fields: { description: '큰 화면' }, origin: 'user' });
  const requirements = Array.from({ length: 8 }, (unused, at) => createItem(studio, { kind: 'requirement', name: `요구 ${at}`, fields: { category: 'SFR', definition: `정의 ${at}`, details: Array.from({ length: 49 }, (inner, index) => `${at}-${index} 문장`) }, origin: 'user' }));
  setDrawing(studio, item, layout, [], NOW);
  const short = [], compare = requirement => { const lines = [requirement.fields.definition, ...requirement.fields.details].map(text => ({ r: requirement.id, text })); applyChecks(studio, item, { lines, found: lines.map(line => ({ ...line, result: 'missing', parts: [] })), compared: [{ i: requirement.id, h: 'a'.repeat(16) }], far: [], cut: [...short] }, NOW).forEach(id => short.push(id)); };
  compare(requirements[7]);
  const own = item.drawing.checks.at(-1);
  saveCheck(studio, { itemId: item.id, rev: item.rev, id: own.id, result: 'other', parts: [], note: '사람이 정함' }, NOW);
  for (const requirement of requirements.slice(0, 7)) compare(requirement);
  const kept = item.drawing.checks.filter(check => check.r === requirements[7].id);
  assert.deepEqual([item.drawing.checks.length, kept.map(check => [check.text, check.by])], [DRAWING_LIMITS.checks, [['7-48 문장', 1]]]);
  assert.deepEqual([item.drawing.seen.some(entry => entry.i === requirements[7].id), item.drawing.cut.includes(requirements[7].id), validateStudio(studio)], [false, true, true]);
});

test('a finding there is no room for asks nothing, and its requirement is told apart from one never compared', () => {
  const studio = initialStudio(), item = createItem(studio, { kind: 'screen-def', name: '큰 화면', fields: { description: '큰 화면' }, origin: 'user' });
  const make = (name, count) => createItem(studio, { kind: 'requirement', name, fields: { category: 'SFR', definition: `${name} 정의`, details: Array.from({ length: count }, (unused, index) => `${name}-${index} 문장`) }, origin: 'user' });
  const full = Array.from({ length: 6 }, (unused, at) => make(`요구 ${at}`, 49)), late = make('늦은 요구', 1), linesOf = one => [one.fields.definition, ...one.fields.details].map(text => ({ r: one.id, text }));
  setDrawing(studio, item, layout, [], NOW);
  const compare = (one, result, cut = []) => applyChecks(studio, item, { lines: linesOf(one), found: linesOf(one).map(line => ({ ...line, result, parts: [], question: `${line.text}은 무엇입니까?` })), compared: [{ i: one.id, h: 'a'.repeat(16) }], far: ['REQ-0999'], cut }, NOW);
  for (const one of full) compare(one, 'missing');
  assert.equal(item.drawing.checks.length, DRAWING_LIMITS.checks);
  assert.deepEqual([compare(late, 'ask'), openIssues(studio, item.id), item.drawing.cut, item.drawing.far, validateStudio(studio)], [[late.id], [], [late.id], ['REQ-0999'], true]);
});

test('a confirmed screen takes no open question, and more questions than a dozen are all kept', () => {
  const { studio, item, line, compare } = screen(), many = Array.from({ length: 20 }, (unused, index) => `${index}번 질문입니까?`);
  setDrawing(studio, item, layout, many, NOW);
  assert.deepEqual([openIssues(studio, item.id).length, item.drawing.asks.length, validateStudio(studio)], [20, 20, true]);
  setDrawing(studio, item, layout, [], NOW); compare([{ ...line('이용일을 적는다.'), result: 'shown', parts: ['p1'] }]);
  setItemStatus(studio, item.id, 'confirmed');
  const before = structuredClone(studio), decide = (target, result, note) => saveCheck(target, { itemId: item.id, rev: item.rev, id: item.drawing.checks[0].id, result, parts: ['p1'], note }, NOW);
  assert.throws(() => decide(structuredClone(studio), 'ask', '지난 날짜도 됩니까?'), { code: 'STUDIO_CHECK_CONFIRMED' });
  assert.deepEqual(studio, before);
  decide(studio, 'missing', ''); assert.equal(item.status, 'confirmed');
});

test('a part no situation shows is not said to be there always', () => {
  const { studio, item } = screen(), parts = structuredClone(layout.parts); parts[3].in = ['s1'];
  const drawn = normalizeDrawing({ ...layout, parts, checks: [], seen: [] });
  assert.deepEqual(drawn.parts.map(part => statesShowing(drawn, part)), [['s1', 's2'], ['s1', 's2'], ['s1', 's2'], []]);
  setDrawing(studio, item, { ...layout, parts }, [], NOW);
  const rows = buildDocument(studio, 'screen-def', { clauses: new Map(), now: NOW, review: true }).blocks.find(block => block.head?.[1] === '요소').rows;
  assert.deepEqual(rows.map(row => row[4]), ['항상', '항상', '항상', '나타나는 상황이 없음']);
});

test('what a person decided survives the next comparison until the statement itself is gone', () => {
  const { studio, item, requirement, line, compare } = screen();
  compare([{ ...line('이용일을 적는다.'), result: 'missing', parts: [], note: '없음' }]);
  const save = (check, extra) => () => saveCheck(studio, { itemId: item.id, rev: item.rev, id: check?.id, note: '', ...extra }, NOW);
  assert.throws(save(item.drawing.checks[0], { result: 'shown', parts: [] }), { code: 'STUDIO_CHECK_PARTS' });
  save(item.drawing.checks[0], { result: 'shown', parts: ['p1'] })();
  assert.throws(save(undefined, { r: requirement.id, text: '요구사항에 없는 문장', result: 'missing', parts: [] }), { code: 'STUDIO_ITEM_CONFLICT' });
  save(undefined, { r: requirement.id, text: '이용 목적을 적는다.', result: 'other', parts: [], note: '다른 화면' })();
  compare([{ ...line('이용일을 적는다.'), result: 'missing', parts: [] }, { ...line('이용 목적을 적는다.'), result: 'missing', parts: [] }, { ...line('시민은 예약을 신청한다.'), result: 'open', parts: [] }]);
  assert.deepEqual(item.drawing.checks.map(check => [check.text, check.result, check.by]), [['시민은 예약을 신청한다.', 'open', undefined], ['이용일을 적는다.', 'shown', 1], ['이용 목적을 적는다.', 'other', 1]], 'statements are kept in the order of the requirement');
  saveItem(studio, { id: requirement.id, name: requirement.name, fields: { ...requirement.fields, details: ['이용 목적을 적는다.'] }, rev: requirement.rev });
  applyChecks(studio, item, { lines: [], found: [], compared: [{ i: requirement.id, h: 'b'.repeat(16) }], far: [] }, NOW);
  assert.deepEqual(item.drawing.checks.map(check => check.text), ['시민은 예약을 신청한다.', '이용 목적을 적는다.']);
});

test('a reply is read as data: unfounded claims, unknown places and unanswered statements stay visible as such', () => {
  const clauses = [{ key: 'SRC-1/C-1' }], reply = drawReply({ data: { screen: { name: '예약' }, clauses: [{ n: 1 }] } });
  const { layout: read, dropped } = readDrawing({ ...reply, states: Array.from({ length: 12 }, (_, index) => `상황 ${index + 1}`), parts: [
    { area: 1, name: '근거 있음', type: 'text', required: true, samples: [], action: '', basis: 'document', why: '1조', clauses: [1, 9], requirements: [], states: [], locked: [] },
    { area: 1, name: '근거 없음', type: 'text', required: false, samples: [], action: '', basis: 'document', why: '어딘가', clauses: [9], requirements: [], states: [], locked: [] },
    { area: 1, name: '담지 못한 상황의 요소', type: 'message', required: false, samples: [], action: '', basis: 'assumed', why: '', clauses: [], requirements: [], states: [12], locked: [] },
    { area: 7, name: '없는 영역', type: 'text', required: false, samples: [], action: '', basis: 'assumed', why: '', clauses: [], requirements: [], states: [], locked: [] }] }, { clauses, requirements: [] });
  assert.deepEqual(read.parts.map(part => [part.name, part.basis, part.at]), [['근거 있음', 'doc', ['SRC-1/C-1']], ['근거 없음', 'guess', []]]);
  assert.deepEqual([dropped, read.states.length], [2, DRAWING_LIMITS.states], 'a part of a state that was cut is left out, not shown in every state');
  assert.throws(() => readDrawing({ parts: [] }, { clauses, requirements: [] }), { code: 'STUDIO_REPLY_UNUSABLE' });
  const { item, line } = screen(), lines = ['시민은 예약을 신청한다.', '이용일을 적는다.', '이용 목적을 적는다.', '넷째', '다섯째'].map(line);
  const found = readCompare({ checks: [{ n: 1, result: 'shown', parts: [3], state: 2, note: '', question: '' }, { n: 2, result: 'shown', parts: [99], state: 0, note: '', question: '' }, { n: 3, result: 'ask', parts: [], state: 0, note: '', question: '' }], unrelated: [4] }, lines, item.drawing);
  assert.deepEqual(found.map(entry => [entry.text, entry.result, entry.parts, entry.state]), [['시민은 예약을 신청한다.', 'shown', ['p3'], 's2'], ['이용일을 적는다.', 'open', [], undefined], ['이용 목적을 적는다.', 'open', [], undefined], ['다섯째', 'open', [], undefined]]);
  assert.throws(() => readCompare({}, lines, item.drawing), { code: 'STUDIO_REPLY_UNUSABLE' });
});

test('requests stay under the limit whatever a screen is related to', () => {
  const { item, requirement } = screen(), long = '가나다라마바사 '.repeat(40), many = Array.from({ length: 60 }, (_, index) => ({ ...requirement, id: `REQ-${index}`, name: `${index} ${requirement.name}`, fields: { ...requirement.fields, details: Array(20).fill(0).map((_, at) => `${index}-${at} ${long}`) } }));
  const clauses = Array.from({ length: 80 }, (_, index) => ({ key: `SRC-1/C-${index}`, title: '합성 제안요청서', locator: `${index}쪽`, text: long.repeat(4) })), screens = Array.from({ length: 200 }, (_, index) => ({ name: `화면 ${index}`, does: long.slice(0, 80) }));
  const inputs = { item, requirements: many, related: many, screens }, drawn = drawRequest({ ...inputs, wish: long }, clauses), lines = many.flatMap(entry => entry.fields.details.map(text => ({ r: entry.id, title: entry.name, text })));
  assert.ok(drawn.bytes <= REQUEST_LIMIT && drawn.clauses.length > 0 && drawn.request.data.requirements.length > 0);
  const batches = batchLines(lines);
  assert.equal(batches.flat().length, lines.length, 'every statement is sent');
  for (const batch of batches) { const built = compareRequest(inputs, batch, clauses); assert.ok(built.bytes <= REQUEST_LIMIT); assert.equal(built.request.data.requirements.flatMap(entry => entry.lines).length, batch.length); }
});

test('documents carry the picture, the parts and the comparison, and a baseline freezes the drawing', async () => {
  const { studio, item, line, compare } = screen();
  compare([{ ...line('이용일을 적는다.'), result: 'shown', parts: ['p1'] }, { ...line('이용 목적을 적는다.'), result: 'missing', parts: [], note: '<없음>' }]);
  // Screens follow their official numbers, and one without a number comes after them.
  for (const [name, code] of [['번호 없는 화면'], ['예약 목록', 'SCR-RSV-002']]) setDrawing(studio, createItem(studio, { kind: 'screen-def', name, fields: { code, description: name }, origin: 'user' }), layout, [], NOW);
  const input = { project: { name: '합성 <사업>' }, clauses: new Map(), now: NOW, review: true }, document = buildDocument(studio, 'screen-def', input), { filename, front, blocks } = document;
  assert.deepEqual([filename, front.wide], ['화면설계서(검토용).docx', true]);
  assert.deepEqual(blocks.filter(block => block.heading === 2).map(block => block.text), ['SCR-RSV-002 예약 목록', 'SCR-RSV-010 예약 신청 화면', 'SC-0002 번호 없는 화면']);
  const states = blocks.filter(block => block.screen).map(({ screen }) => `${screen.item}/${screen.state}`), tables = head => blocks.filter(block => block.head?.[0] === head).map(block => block.rows);
  assert.equal(new Set(states).size, 6, 'one picture for each state');
  assert.ok(tables('번호')[0].some(row => row.slice(0, 3).join() === '1,이용일,날짜(필수)'));
  assert.deepEqual(tables('요구사항').flat().filter(row => row[2] === '빠짐').map(row => [row[1], row[4]]), [['이용 목적을 적는다.', '<없음>']]);
  // The page draws the pictures and sends them. What is no picture, has no size or did not come is left out, and the document says so.
  const png = (await sharp({ create: { width: 40, height: 20, channels: 3, background: '#ffffff' } }).png().toBuffer()).toString('base64'), pictures = Object.fromEntries(states.map(state => [state, { png, width: 400, height: 200 }]));
  pictures[states[1]].png = Buffer.from('<svg onload="x"/>').toString('base64'); pictures[states[2]].width = '400'; delete pictures[states[3]]; pictures['../../sheet/'] = pictures[states[0]];
  const parts = await JSZip.loadAsync((await documentFile(document, pictures)).bytes), page = await parts.file('word/document.xml').async('string');
  assert.deepEqual(Object.keys(parts.files).filter(name => /media\/.+/.test(name)), [1, 2, 3].map(number => `word/media/image${number}.png`));
  assert.equal(page.match(/그림을 넣지 못했습니다/g).length, 3);
  assert.ok(page.includes('합성 &lt;사업&gt;') && page.includes('&lt;없음&gt;') && page.includes('w:orient="landscape"'));
  // The words that were confirmed stay beside the picture, and a part tells the states its area is hidden in.
  assert.deepEqual(blocks.filter(block => block.head?.[0] === '버튼' || block.head?.[0] === '이름').flatMap(block => block.rows).some(row => row[0] === '신청'), true);
  assert.equal(tables('번호').flat().find(row => row[1] === '확인')[4], '신청 뒤');
  assert.deepEqual(baselineItem(item).drawing, item.drawing);
});

async function fixture(t, overrides) {
  const workspace = mkdtempSync(join(tmpdir(), 'synthetic-drawing-')), seen = [];
  const store = createRequirementsStore({ workspace, initialBacklog: createEmptyBacklogPack(context), initialMetadata: initialRequirementsMetadata(context), validateBacklog: () => {}, validateMetadata: validateRequirementsMetadata });
  const engine = createRequirementsEngine({ store, root: process.cwd(), contextProvider: async () => context, aiRunner: studioRunner({ seen, overrides }) });
  t.after(async () => { await engine.close(); store.close(); rmSync(workspace, { recursive: true, force: true }); });
  const act = (action, payload) => engine.action(store.read().revision, action, payload), view = () => engine.studio.view(store.read());
  await act('source.save', sourceOf('SRC-RFP', '합성 제안요청서', [clause('C-1', '[SFR:시설 예약 신청] 시민은 시설을 예약한다. <screen-def:예약 신청 화면>'), clause('C-2', '[SFR:이용료 결제] 승인 뒤 24시간 안에 결제한다.')]));
  await act('studio.run', CONSENT); await engine.studio.waitForIdle();
  const id = view().items.find(item => item.kind === 'screen-def').id, draw = async (redraw = true) => { await act('studio.draw', { itemId: id, rev: view().items.find(item => item.id === id).rev, redraw, ...CONSENT }); await engine.studio.waitForIdle(); return view(); };
  return { act, view, draw, seen, store, id, item: () => view().items.find(item => item.id === id) };
}

test('drawing a screen saves the picture, compares it with its requirements and tells what changed afterwards', async t => {
  const { act, view, draw, seen, id, item } = await fixture(t);
  await assert.rejects(act('studio.draw', { itemId: id, redraw: false, ...CONSENT }), { code: 'STUDIO_DRAWING_NOT_FOUND' });
  await assert.rejects(act('studio.draw', { itemId: id, redraw: true }), { code: 'AI_CONSENT_REQUIRED' });
  // Another window changed the screen after this one asked to draw it: the request is about what is no longer there.
  await assert.rejects(act('studio.draw', { itemId: id, rev: item().rev - 1, redraw: true, ...CONSENT }), { code: 'STUDIO_ITEM_CONFLICT' });
  const drawn = await draw(), requirement = drawn.items.find(entry => entry.name === '시설 예약 신청');
  assert.deepEqual([drawn.jobs.at(-1).status, drawn.jobs.at(-1).kind, drawn.jobs.at(-1).errorCode], ['done', 'draw', undefined]);
  assert.deepEqual(seen.map(entry => entry.phase).slice(-2), ['studio-draw', 'studio-compare']);
  assert.ok(item().drawing.checks.some(check => check.r === requirement.id && check.result === 'shown'));
  assert.deepEqual([item().drawn.screen, item().drawn.added, item().drawn.changed, item().drawn.old], [false, [], [], []]);
  await act('studio.item.save', { id: requirement.id, name: requirement.name, fields: { ...requirement.fields, definition: '시민은 시설을 두 곳까지 예약한다.', details: ['시민은 시설을 두 곳까지 예약한다.'] }, rev: requirement.rev });
  assert.deepEqual([item().drawn.changed, item().drawn.old.length > 0], [[requirement.id], true]);
  await draw(false);
  assert.deepEqual([item().drawn.changed, item().drawn.old], [[], []]);
  assert.equal(seen.filter(entry => entry.phase === 'studio-draw').length, 1, 'comparing again draws nothing');
  await act('studio.item.save', { id, name: item().name, fields: { ...item().fields, description: '바뀐 설명', actions: [{ name: '저장', behavior: '' }] }, rev: item().rev });
  assert.equal(item().drawn.screen, true);
  await act('studio.drawing.accept', { itemId: id, rev: item().rev });
  assert.equal(item().drawn.screen, false);
  for (const issue of view().issues.filter(entry => entry.open && entry.itemId === id)) await act('studio.issue', { id: issue.id, choice: 'dismiss', group: [issue.id] });
  await act('studio.item.status', { id, status: 'confirmed', rev: item().rev });
  await assert.rejects(act('studio.draw', { itemId: id, redraw: true, ...CONSENT }), { code: 'STUDIO_ITEM_CONFIRMED' }, 'the model never changes a confirmed record');
  await act('studio.drawing.remove', { itemId: id, rev: item().rev });
  assert.equal(item().drawing, undefined);
});

test('a requirement a person linked to a screen and then took out of the business is not read first for its picture', async t => {
  const { act, draw, id, item, view, store, seen } = await fixture(t), find = () => view().items.find(entry => entry.name === '예약 신청 화면의 요금');
  store.transact(store.read().revision, draft => { const { items } = draft.metadata.studio, fee = items.find(entry => entry.name === '이용료 결제'); fee.name = '예약 신청 화면의 요금'; items.find(entry => entry.id === id).links = [fee.id]; });
  const cited = async () => { await draw(); return seen.filter(entry => entry.phase === 'studio-draw').at(-1).request.data.clauses.some(entry => entry.text.includes('24시간 안에 결제한다')); };
  assert.equal(await cited(), true);
  await act('studio.item.part', { id: find().id, from: [id], rev: find().rev, apart: true });
  assert.deepEqual([item().links, await cited()], [[find().id], false]);
});

test('a change made while the model reads wins: the finding about the old picture is not recorded', async t => {
  let edit = null;
  const { act, draw, id, item, view } = await fixture(t, { 'studio-compare': async (request, schema) => { await edit?.(); return compareReply(request, schema); } });
  await draw();
  edit = async () => { edit = null; const { path, states, areas, parts } = item().drawing; await act('studio.drawing.save', { itemId: id, rev: item().rev, layout: { path, states, areas, parts: parts.slice(1) } }); };
  await draw(false);
  assert.deepEqual([view().jobs.at(-1).status, view().jobs.at(-1).errorCode], ['failed', 'STUDIO_DRAWING_CHANGED']);
  assert.ok(item().drawing.checks.some(check => check.lost), 'the person’s edit and what it did to the comparison stay');
});

test('a comparison that fails leaves the picture and names the requirements it did not read', async t => {
  const { draw, item, view } = await fixture(t, { 'studio-compare': () => ({}) });
  await draw();
  assert.deepEqual([view().jobs.at(-1).status, view().jobs.at(-1).failures > 0], ['done', true]);
  assert.ok(item().drawing.parts.length > 0 && item().drawn.added.length > 0 && !item().drawing.checks.length);
});
