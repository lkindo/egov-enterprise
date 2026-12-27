import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createEmptyBacklogPack } from '../../scripts/export-deliverables-workspace.mjs';
import { createRequirementsEngine, initialRequirementsMetadata, validateRequirementsMetadata } from './engine.mjs';
import { validatePrivateBacklog } from './private-validation.mjs';
import * as drawings from './public/studio-drawing.mjs';
import * as flows from './public/studio-flow.mjs';
import { startRequirementsServer } from './server.mjs';
import { createRequirementsStore } from './store.mjs';
import { REQUEST_LIMIT } from './studio-tasks.mjs';
import { context } from './test-fixtures/ai.mjs';
import { CONSENT, classifyReply, clause, extractReply, groupReply, mergeReply, seedDesign, sourceOf, studioRunner } from './test-fixtures/studio.mjs';

const rfp = sourceOf('SRC-RFP', '합성 제안요청서', [
  clause('C-1', '[SFR:시설 예약 신청] 시민은 시설을 검색하고 예약을 신청한다. <function-tree:예약 신청>'),
  clause('C-2', '<entity-def:예약> 예약 정보를 관리한다. 속성(예약번호, 이용 일시)'),
  clause('C-3', '목차와 인사말'),
  clause('C-4', '[SFR:이용료 결제] 승인 후 24시간 안에 결제한다. <process-def:결제 처리>'),
  clause('C-5', '[PER:응답 시간] 조회는 3초 안에 응답한다.'),
]);
const minutes = sourceOf('SRC-MIN', '합성 회의록', [
  clause('C-1', '[SFR:시설 예약 신청] 예약은 이용일 30일 전부터 신청한다.'),
  clause('C-2', '[SFR:이용료 결제] 결제 기한은 승인 후 48시간으로 한다.'),
  clause('C-3', '[SFR:예약 현황 통계] (미정) 담당자가 이용 현황을 조회한다.'),
  clause('C-4', '<entity-def:예약> 예약 정보에 이용 목적을 더한다. 속성(이용 목적)'),
]);

async function fixture(t, options = {}) {
  const workspace = mkdtempSync(join(tmpdir(), 'synthetic-studio-'));
  const store = createRequirementsStore({ workspace, initialBacklog: createEmptyBacklogPack(context), initialMetadata: initialRequirementsMetadata(context), validateBacklog: pack => { if (!validatePrivateBacklog(pack).valid) throw new Error('INVALID'); }, validateMetadata: validateRequirementsMetadata });
  const seen = [], engine = createRequirementsEngine({ store, root: process.cwd(), contextProvider: options.contextProvider ?? (async () => context), aiRunner: studioRunner({ seen, overrides: options.overrides }) });
  t.after(async () => { await engine.close(); store.close(); rmSync(workspace, { recursive: true, force: true }); });
  const act = (action, payload) => engine.action(store.read().revision, action, payload);
  await act('project.save', { code: 'SYNTHETIC', name: '합성 시설예약', institution: '합성 기관', baselineProfile: '' });
  const run = async (action = 'studio.run', payload = {}) => { await act(action, { ...payload, ...CONSENT }); await engine.studio.waitForIdle(); return engine.studio.view(); };
  return { engine, store, act, run, seen, workspace };
}
// Distinct three-syllable names, so candidates differ by name while their descriptions overlap.
const word = index => String.fromCharCode(0xAC00 + (index * 37) % 11000, 0xAC00 + (index * 101 + 13) % 11000, 0xAC00 + (index * 211 + 7) % 11000);
const named = (view, name, kind = 'requirement') => view.items.find(item => item.kind === kind && item.name === name);
const phases = seen => seen.map(entry => entry.phase);
/** Puts a finished design into the workspace that answers the requirements of these names, and gives the ids of its records. */
const design = (store, { answers, ...options }) => {
  let ids;
  store.transact(store.read().revision, draft => {
    const { studio } = draft.metadata, made = seedDesign(studio, { ...options, answers: answers.map(name => studio.items.find(item => item.kind === 'requirement' && item.name === name).id) });
    ids = { ...Object.fromEntries(['table', 'code', 'process'].map(key => [key, made[key].id])), screens: made.screens.map(item => item.id) };
  });
  return ids;
};
// What the screen sends with a status change and with a bulk confirmation: the revision it shows, and the drafts it shows as ready.
const shownRev = (view, id) => view.items.find(item => item.id === id).rev;
const readyShown = (view, kind) => view.items.filter(item => item.kind === kind && item.status === 'draft' && item.ready).map(item => ({ id: item.id, rev: item.rev }));

test('a first document becomes drafts without any comparison call, and every request stays under the limit', async t => {
  const { act, run, seen } = await fixture(t);
  await act('source.save', rfp);
  const view = await run();
  assert.equal(view.jobs.at(-1).status, 'done', view.jobs.at(-1).errorCode);
  assert.deepEqual(view.items.filter(item => item.kind === 'requirement').map(item => [item.name, item.fields.category, item.status]), [['시설 예약 신청', 'SFR', 'draft'], ['이용료 결제', 'SFR', 'draft'], ['응답 시간', 'PER', 'draft']]);
  assert.deepEqual(named(view, '예약', 'entity-def').fields.attributes.map(row => row.name), ['예약번호', '이용 일시']);
  assert.equal(named(view, '예약 신청', 'function-tree').sources[0].title, '합성 제안요청서');
  // Nothing existed to compare with, so the model was never asked to merge.
  assert.ok(!phases(seen).includes('studio-merge'));
  assert.ok(seen.every(entry => entry.bytes <= REQUEST_LIMIT));
  assert.equal(view.jobs.at(-1).maxRequestBytes, Math.max(...seen.map(entry => entry.bytes)));
  // process-def is off: the clause is remembered, no item is made, and nothing was sent for it.
  assert.equal(view.pending.waiting['process-def'], 1);
  assert.ok(!view.items.some(item => item.kind === 'process-def'));
  assert.ok(!seen.some(entry => entry.phase === 'studio-extract' && entry.request.data.artifact.id === 'process-def'));
  assert.deepEqual(view.sources[0], { id: 'SRC-RFP', title: '합성 제안요청서', sourceType: 'rfp', summary: '', clauses: 5, tagged: 5, requirementClauses: 3, failed: 0, artifacts: { 'function-tree': 1, 'entity-def': 1, 'process-def': 1 } });
  // The trace needs no model: the requirement and the function cite the same clause.
  assert.deepEqual(named(view, '시설 예약 신청').related, [named(view, '예약 신청', 'function-tree').id]);
});

test('a later document adds to drafts, proposes changes to confirmed records and raises conflicts for a person', async t => {
  const conflict = request => { const reply = mergeReply(request); for (const decision of reply.decisions) { const candidate = request.data.candidates.find(entry => entry.k === decision.k); if (candidate.name === '이용료 결제') Object.assign(decision, { action: 'conflict', target: candidate.near[0], field: 'details', existing: '승인 후 24시간 안에 결제한다.', incoming: '결제 기한은 승인 후 48시간으로 한다.', note: '결제 기한이 24시간과 48시간으로 다릅니다.' }); } return reply; };
  const { act, run, seen, engine, store } = await fixture(t, { overrides: { 'studio-merge': conflict } });
  await act('source.save', rfp);
  let view = await run();
  const booking = named(view, '시설 예약 신청'), payment = named(view, '이용료 결제');
  view = await act('studio.item.status', { id: booking.id, status: 'confirmed', rev: booking.rev });
  assert.equal(named(view, '시설 예약 신청').number, 'SFR-001');
  await act('source.save', minutes);
  seen.length = 0;
  view = await run();
  // Only the new document's clauses were sent; the first document was not read again.
  assert.deepEqual(seen.filter(entry => entry.phase === 'studio-classify').map(entry => entry.request.data.document.title), ['합성 회의록']);
  assert.deepEqual(view.jobs.at(-1).summary, { clauses: 4, proposed: 1, conflict: 1, added: 1, enriched: 1 });
  // The marks describe this run only: a draft the run did not touch is no longer "new".
  assert.deepEqual(view.items.filter(item => item.flags.fresh || item.flags.enriched).map(item => [item.name, item.flags]), [['예약', { enriched: 1 }], ['예약 현황 통계', { fresh: 1 }]]);
  // The confirmed requirement is untouched; the addition waits as a proposal.
  assert.deepEqual(named(view, '시설 예약 신청').fields.details, ['시민은 시설을 검색하고 예약을 신청한다.']);
  assert.deepEqual(view.proposals.map(proposal => [proposal.itemId, proposal.fields.details]), [[booking.id, ['예약은 이용일 30일 전부터 신청한다.']]]);
  // The contradiction is not merged. Both statements wait for a person.
  assert.deepEqual(named(view, '이용료 결제').fields.details, ['승인 후 24시간 안에 결제한다.']);
  assert.deepEqual(view.issues.filter(issue => issue.open).map(issue => [issue.kind, issue.itemId]).sort(), [['conflict', payment.id], ['question', named(view, '예약 현황 통계').id]].sort());
  assert.equal(named(view, '이용료 결제').ready, false);
  // The entity of the same name gained an attribute without a model decision.
  assert.deepEqual(named(view, '예약', 'entity-def').fields.attributes.map(row => row.name), ['예약번호', '이용 일시', '이용 목적']);

  const [offer] = view.proposals;
  for (const ids of [undefined, [], [offer.id, offer.id], [1]]) await assert.rejects(async () => act('studio.proposals.accept', { itemId: booking.id, ids }), { code: 'INVALID_REQUEST' });
  await assert.rejects(async () => act('studio.proposals.accept', { itemId: payment.id, ids: [offer.id] }), { code: 'STUDIO_ITEM_CONFLICT' });
  view = await act('studio.proposals.accept', { itemId: booking.id, ids: [offer.id] });
  assert.deepEqual(view.proposals, []);
  assert.deepEqual(named(view, '시설 예약 신청').fields.details, ['시민은 시설을 검색하고 예약을 신청한다.', '예약은 이용일 30일 전부터 신청한다.']);
  await assert.rejects(async () => act('studio.item.status', { id: payment.id, status: 'confirmed', rev: shownRev(view, payment.id) }), { code: 'STUDIO_NOT_READY' });
  view = await act('studio.issue', { id: view.issues.find(issue => issue.kind === 'conflict').id, choice: 'adopt' });
  assert.deepEqual(named(view, '이용료 결제').fields.details, ['결제 기한은 승인 후 48시간으로 한다.']);
  assert.equal(named(view, '이용료 결제').sources.length, 2);
  view = await act('studio.item.status', { id: payment.id, status: 'confirmed', rev: shownRev(view, payment.id) });
  assert.equal(named(view, '이용료 결제').number, 'SFR-002');
  await assert.rejects(async () => act('studio.issue', { id: view.issues.find(issue => issue.kind === 'question').id }), { code: 'STUDIO_ANSWER_REQUIRED' });

  view = await act('studio.baseline', { name: '1차 확정' });
  assert.deepEqual(view.baselines.map(baseline => [baseline.id, baseline.counts]), [['BL-1', { requirement: 2 }]]);
  assert.equal(named(view, '시설 예약 신청').baseline, 'BL-1');
  const edited = named(view, '시설 예약 신청');
  view = await act('studio.item.save', { id: edited.id, name: edited.name, fields: { ...edited.fields, outputs: ['예약 신청서'] }, rev: edited.rev });
  assert.equal(named(view, '시설 예약 신청').changed, 1);
  await assert.rejects(async () => act('studio.item.save', { id: edited.id, name: edited.name, fields: { ...edited.fields, category: 'SIR' }, rev: named(view, '시설 예약 신청').rev }), { code: 'STUDIO_CATEGORY_LOCKED' });
  await assert.rejects(async () => act('studio.item.save', { id: edited.id, name: edited.name, fields: edited.fields, rev: edited.rev }), { code: 'STUDIO_ITEM_CONFLICT' });

  // A deliverable switched on later is drafted from the clauses already tagged for it.
  seen.length = 0;
  await act('studio.enable', { type: 'process-def', enabled: true });
  view = await run();
  assert.deepEqual(phases(seen), ['studio-extract']);
  assert.equal(named(view, '결제 처리', 'process-def').missing.includes('actor'), true);
  assert.deepEqual(view.checks['screen-def'].length, 2);

  // Confirming requirements makes no work of development: a design has to answer them first. No request to the model is made for either.
  seen.length = 0;
  assert.deepEqual([view.work, view.designs.map(design => [design.ok, design.gates.length])], [[], [[false, 14]]]);
  const seeded = design(store, { answers: ['시설 예약 신청'], codes: ['SCR-01'] }); view = engine.studio.view();
  const [screen] = seeded.screens, record = () => engine.studio.view().items.find(item => item.id === screen);
  assert.deepEqual([view.work.map(work => [work.id, work.number, work.title, work.state]), view.designs.find(own => own.id === seeded.process).ok], [[[screen, 'SCR-01', '시설 예약 화면', 'todo']], true]);
  const blank = { round: '', owner: '', state: 'todo', at: '' }, progress = { id: screen, round: '1차', owner: '개발 담당', state: 'done', before: blank }, before = record();
  view = await act('studio.work.save', progress);
  assert.deepEqual([view.work[0].round, view.work[0].owner, view.work[0].state, /^\d{4}-\d{2}-\d{2}$/.test(view.work[0].at)], ['1차', '개발 담당', 'done', true]);
  assert.deepEqual([record().rev, record().changed], [before.rev, before.changed], 'how far the work is changes nothing in the record');
  // Another window that still shows the work as it was does not take it back.
  await assert.rejects(async () => act('studio.work.save', { ...progress, owner: '다른 사람', state: 'todo' }), { code: 'STUDIO_WORK_CHANGED' });
  await assert.rejects(async () => act('studio.work.save', { ...progress, state: undefined }), { code: 'INVALID_REQUEST' });
  await assert.rejects(async () => act('studio.work.save', { ...progress, before: undefined }), { code: 'INVALID_REQUEST' });
  await assert.rejects(async () => act('studio.work.save', { ...progress, note: '' }), { code: 'INVALID_REQUEST' });
  await assert.rejects(async () => act('studio.work.save', { ...progress, id: seeded.process }), { code: 'STUDIO_WORK_NOT_FOUND' });
  // What has nothing to do with a business is taken out of it by naming what was shown.
  const code = view.items.find(item => item.id === seeded.code), part = { id: code.id, from: [seeded.process], rev: code.rev, apart: true };
  for (const wrong of [{ ...part, apart: 'yes' }, { ...part, id: 1 }, { ...part, note: '' }]) await assert.rejects(async () => act('studio.item.part', wrong), { code: 'INVALID_REQUEST' });
  await assert.rejects(async () => act('studio.item.part', { ...part, rev: code.rev + 1 }), { code: 'STUDIO_ITEM_CONFLICT' });
  view = await act('studio.item.part', part);
  assert.deepEqual(view.designs.find(own => own.id === seeded.process).gates.filter(gate => gate.state === 'lack').map(gate => gate.id), ['codes']);
  // Work somebody finished stays on the list while its design is open again, and says so.
  assert.deepEqual(view.work.map(work => [work.id, work.ok, work.state]), [[screen, false, 'done']]);
  await assert.rejects(async () => act('studio.item.part', { ...part, apart: false }), { code: 'STUDIO_ITEM_CONFLICT' }, 'what was shown before it was taken out is old');
  view = await act('studio.item.part', { ...part, rev: view.items.find(item => item.id === code.id).rev, apart: false });
  assert.equal(view.work[0].ok, true);
  // A record is compared with its sources as they are at this very revision of the workspace.
  store.transact(store.read().revision, draft => { draft.metadata.studio.items.find(item => item.id === seeded.table).evidence = [{ s: 'SRC-RFP', c: 'C-2', h: '0'.repeat(12) }]; });
  const cited = () => engine.studio.view().items.find(item => item.id === seeded.table), sources = { id: seeded.table, rev: cited().rev };
  assert.deepEqual([cited().sources[0].stale, engine.studio.view().work[0].ok], [true, false]);
  for (const wrong of [{ ...sources, note: '' }, { ...sources, id: 'TB-0404' }]) await assert.rejects(async () => act('studio.item.sources', wrong));
  view = await act('studio.item.sources', sources);
  assert.deepEqual([cited().sources[0].stale, cited().changed, view.work[0].ok], [false, undefined, true]);
  await assert.rejects(async () => act('studio.plan', CONSENT), { code: 'ACTION_UNSUPPORTED' });
  assert.deepEqual(seen, []);

  const definition = engine.studio.document('requirements'), written = JSON.stringify(definition.blocks);
  assert.deepEqual([definition.filename, definition.front.version, definition.front.history.rows.map(row => [row[0], ...row.slice(2)])], ['요구사항정의서.docx', 'BL-1 + 바뀐 항목 1건', [['BL-1', '1차 확정', '2', '2', '0', '0']]]);
  assert.ok(written.includes('SFR-001 시설 예약 신청') && !written.includes('예약 현황 통계'), 'drafts are not in the definition document');
  // The trace table of a review names drafts; a submission names only what is confirmed.
  const traced = review => { const { head, rows } = engine.studio.document('rtm', { review }).sheets[0]; return Object.fromEntries(head.map((name, column) => [name, rows[0][column]])); };
  assert.deepEqual([traced(true).고유번호, traced(true)['출처 문서'], traced(true).기능분해도, traced(false).기능분해도], ['SFR-001', '합성 제안요청서\n합성 회의록', 'FN-0001 예약 신청', '']);
  assert.deepEqual(engine.studio.document('work').sheets[0].rows.map(row => [row[1], row[7], row[9]]), [['SCR-01', '1차', '완료']]);
  assert.match(engine.studio.document(`package-${screen}`).content, /### SFR-001 시설 예약 신청\n\n- 정의: [^]*- 세부 내용: [^\n]*예약은 이용일 30일 전부터 신청한다\./);
  assert.equal(engine.studio.document(`design-${seeded.process}`, { review: true }).filename, '업무설계서—시설예약처리(검토용).docx');
  assert.throws(() => engine.studio.document('batch-design'), { code: 'STUDIO_DOCUMENT_NOT_FOUND' });
});

test('model requests do not grow with the amount of stored work', async t => {
  const { act, run, seen } = await fixture(t);
  const sizes = [];
  for (let round = 0; round < 4; round++) {
    // Each document restates the earlier requirements and adds new ones, so every round has to compare with a larger store.
    const clauses = Array.from({ length: 60 }, (unused, index) => clause(`C-${index + 1}`, `[SFR:${word(round * 60 + index)} 관리] 담당자는 예약 승인 결제 통계 업무 가운데 ${word(round * 60 + index)} 건을 처리한다. ${'세부 조건과 처리 규칙을 정한다. '.repeat(20)}`));
    clauses.push(...Array.from({ length: 20 }, (unused, index) => clause(`D-${index + 1}`, `[SFR:${word(index)} 관리] ${round}차 문서의 ${word(index)} 보충 설명.`)));
    await act('source.save', sourceOf(`SRC-${round}`, `합성 문서 ${round}`, clauses));
    seen.length = 0;
    const view = await run();
    assert.equal(view.jobs.at(-1).status, 'done', view.jobs.at(-1).errorCode);
    sizes.push({ items: view.items.length, max: Math.max(...seen.map(entry => entry.bytes)), merge: Math.max(0, ...seen.filter(entry => entry.phase === 'studio-merge').map(entry => entry.bytes)) });
  }
  assert.ok(sizes.at(-1).items > sizes[0].items * 3, JSON.stringify(sizes));
  assert.ok(sizes.every(size => size.max <= REQUEST_LIMIT), JSON.stringify(sizes));
  // The store quadrupled; the largest comparison request did not follow it.
  assert.ok(sizes.at(-1).merge <= sizes[1].merge * 1.5, JSON.stringify(sizes));
});

test('a value two documents word differently is a note that does not block confirmation, and conflicts stored for such values are released when analysis runs', async t => {
  // The two documents name the identifier of the same entity differently.
  const worded = request => { const reply = extractReply(request); for (const item of reply.items) if (item.name === '예약') item.fields.identifier = request.data.clauses.some(entry => entry.text.includes('이용 목적')) ? '예약ID' : '예약번호'; return reply; };
  const { act, run, store, engine } = await fixture(t, { overrides: { 'studio-extract': worded } });
  await act('source.save', rfp); await run();
  await act('source.save', minutes);
  let view = await run();
  const entity = () => named(engine.studio.view(), '예약', 'entity-def'), notes = () => engine.studio.view().issues.filter(issue => issue.itemId === entity().id).map(issue => [issue.kind, issue.field, issue.existing, issue.incoming, issue.open]);
  assert.deepEqual(notes(), [['variant', 'identifier', '예약번호', '예약ID', 1]]);
  assert.equal(view.issues.find(issue => issue.kind === 'variant').current, '예약번호');
  assert.deepEqual([view.jobs.at(-1).summary.variant, view.jobs.at(-1).summary.conflict, entity().fields.identifier, entity().ready], [1, undefined, '예약번호', true]);
  // A workspace written before the two were told apart holds the same difference as a conflict, which blocks confirmation.
  store.transact(store.read().revision, draft => { draft.metadata.studio.issues.find(issue => issue.kind === 'variant').kind = 'conflict'; });
  assert.equal(entity().ready, false);
  await act('source.save', sourceOf('SRC-MEMO', '합성 메모', [clause('C-1', '목차와 인사말')]));
  view = await run();
  assert.deepEqual([view.jobs.at(-1).status, view.jobs.at(-1).summary.demoted, entity().ready], ['done', 1, true]);
  assert.deepEqual(notes(), [['variant', 'identifier', '예약번호', '예약ID', 1]]);
  assert.equal((await act('studio.item.status', { id: entity().id, status: 'confirmed', rev: entity().rev })).items.find(item => item.id === entity().id).status, 'confirmed');
});

test('runs need consent, never start on their own after a restart, and unusable replies are counted instead of stored', async t => {
  const broken = { 'studio-classify': request => ({ clauses: [{ n: 1, requirement: true, artifacts: ['not-a-type'] }], candidates: [{ category: 'SFR', name: '근거 없는 후보', definition: '없다.', details: [], outputs: [], verification: '', clauses: [99], questions: [] }] }) };
  const { act, run, store, engine } = await fixture(t, { overrides: broken });
  await assert.rejects(async () => act('studio.run', CONSENT), { code: 'STUDIO_NOTHING_TO_DO' });
  await act('source.save', rfp);
  await assert.rejects(async () => act('studio.run', { ...CONSENT, consent: false }), { code: 'AI_CONSENT_REQUIRED' });
  await assert.rejects(async () => act('studio.run', { ...CONSENT, sensitivityAcknowledged: false }), { code: 'FILE_REDACTION_REQUIRED' });
  await assert.rejects(async () => act('studio.run', { ...CONSENT, extra: 1 }), { code: 'INVALID_REQUEST' });
  let view = await run();
  // The candidate cited a clause that was not sent, so it is dropped and counted. The clause it was meant for was called a
  // requirement but grounds nothing usable, so it is not answered either: all five clauses stay pending.
  assert.equal(view.items.length, 0);
  assert.equal(view.jobs.at(-1).failures, 6);
  assert.equal(view.pending.classify, 5);
  view = await run();
  // After the second unusable answer the clauses are closed and reported per document, not retried forever.
  assert.equal(view.pending.classify, 0);
  assert.equal(view.sources[0].failed, 5);
  // A job left running by a stopped launcher is shown as interrupted.
  const before = store.read();
  store.transact(before.revision, draft => { draft.metadata.studio.jobs.at(-1).status = 'running'; delete draft.metadata.studio.jobs.at(-1).completedAt; });
  await engine.close();
  const restarted = createRequirementsEngine({ store, root: process.cwd(), contextProvider: async () => context, aiRunner: studioRunner() });
  t.after(() => restarted.close());
  assert.equal(restarted.studio.view().jobs.at(-1).status, 'interrupted');
  assert.equal(restarted.studio.view().active, null);
});

test('a failing CLI stops the run and keeps finished work; cancel stops between requests', async t => {
  let calls = 0, release, child, heldSignal, spawned;
  const gate = new Promise(resolve => { release = resolve; }), holding = new Promise(resolve => { spawned = resolve; });
  const { act, run, engine, workspace } = await fixture(t, { overrides: { 'studio-extract': async (request, schema, signal) => {
    calls += 1;
    if (calls === 1) {
      // Like the real CLI, this request runs a process inside the run's working folder (Windows cannot remove a folder
      // a process is working in) and ends that process when it is told to stop.
      heldSignal = signal;
      child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { cwd: join(workspace, '.scratch', readdirSync(join(workspace, '.scratch')).find(name => name.startsWith('studio-'))), stdio: 'ignore' });
      signal.addEventListener('abort', () => child.kill());
      child.once('spawn', spawned);
      await gate;
    } else await holding;
    throw Object.assign(new Error('AI_CLI_FAILED'), { code: 'AI_CLI_FAILED' });
  } } });
  t.after(() => child?.kill());
  await act('source.save', rfp);
  let view = await act('studio.run', CONSENT);
  assert.ok(view.active);
  await assert.rejects(async () => act('studio.run', CONSENT), { code: 'AI_BUSY' });
  await engine.studio.waitForIdle();
  view = engine.studio.view();
  // The reason is the CLI failure, not the folder that could not be removed, and the request still open was told to stop.
  assert.deepEqual([view.jobs.at(-1).status, view.jobs.at(-1).errorCode], ['failed', 'AI_CLI_FAILED']);
  assert.equal(heldSignal.aborted, true);
  release();
  // Classification had been committed before the failure, so the next run does not repeat it,
  // and its requirement candidates had already become drafts.
  assert.equal(view.pending.classify, 0);
  assert.equal(view.pending.merge, 0);
  assert.equal(view.items.filter(item => item.kind === 'requirement').length, 3);
  const { engine: second, act: act2 } = await fixture(t, { overrides: { 'studio-classify': (request, schema, signal) => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('AI_CANCELLED'), { code: 'AI_CANCELLED' })))) } });
  await act2('source.save', rfp);
  const started = await act2('studio.run', CONSENT);
  await assert.rejects(async () => act2('studio.cancel', { jobId: 'JOB-9999' }), { code: 'AI_NOT_RUNNING' });
  assert.equal((await act2('studio.cancel', { jobId: started.active })).jobs.at(-1).status, 'cancelled');
  assert.equal(second.studio.view().items.length, 0);
});

test('candidates become items while documents are still being read, so the waiting list stays short however much is read', async t => {
  const probe = { samples: [] };
  const { act, run, engine } = await fixture(t, { overrides: { 'studio-classify': request => { const view = probe.engine.studio.view(); probe.samples.push({ items: view.items.length, waiting: view.pending.merge }); return classifyReply(request); } } });
  probe.engine = engine;
  await act('source.save', sourceOf('SRC-BIG', '합성 대량 문서', Array.from({ length: 240 }, (unused, index) => clause(`C-${index + 1}`, `[SFR:${word(index)}${word(index + 500)}] ${word(index + 1000)} ${word(index + 2000)} ${word(index + 3000)}`))));
  const view = await run();
  assert.equal(view.jobs.at(-1).status, 'done', view.jobs.at(-1).errorCode);
  assert.equal(probe.samples.length, 10);
  // Ten bundles of 24 clauses. By the time the last bundles were sent, the first ones had already become drafts,
  // and what waited to be compared never exceeded the bundles read since the last comparison.
  assert.ok(probe.samples.at(-1).items >= 96, JSON.stringify(probe.samples));
  assert.ok(probe.samples.every(sample => sample.waiting <= 96), JSON.stringify(probe.samples));
  assert.deepEqual([view.items.length, view.pending.merge], [240, 0]);
  assert.deepEqual([view.jobs.at(-1).stage, view.jobs.at(-1).summary.added], ['기존 요구사항·항목과 대조', 240]);
});

test('candidates an unfinished run left behind are compared before anything new is read, several requests at a time', async t => {
  let fail = true, open = 0, widest = 0;
  const merge = async request => {
    if (fail) throw Object.assign(new Error('AI_CLI_FAILED'), { code: 'AI_CLI_FAILED' });
    open += 1; widest = Math.max(widest, open);
    await new Promise(resolve => setImmediate(resolve));
    open -= 1;
    return mergeReply(request);
  };
  const { act, run, seen } = await fixture(t, { overrides: { 'studio-merge': merge } });
  const names = Array.from({ length: 14 }, (unused, index) => `${word(index)}${word(index + 500)}`);
  await act('source.save', sourceOf('SRC-A', '합성 문서 A', names.map((name, index) => clause(`C-${index + 1}`, `[SFR:${name}] ${word(index + 1000)} 업무를 처리한다.`))));
  let view = await run();
  assert.equal(view.items.length, 14);
  await act('source.save', sourceOf('SRC-B', '합성 문서 B', names.map((name, index) => clause(`C-${index + 1}`, `[SFR:${name}] ${word(index + 2000)} 조건을 더한다.`))));
  view = await run();
  assert.deepEqual([view.jobs.at(-1).status, view.jobs.at(-1).errorCode, view.pending.merge], ['failed', 'AI_CLI_FAILED', 14]);
  fail = false; seen.length = 0;
  await act('source.save', sourceOf('SRC-C', '합성 문서 C', [clause('C-1', `[SFR:${word(900)}${word(901)}] 새 업무를 처리한다.`)]));
  view = await run();
  assert.equal(view.jobs.at(-1).status, 'done', view.jobs.at(-1).errorCode);
  // The fourteen waiting candidates were compared first (two requests open at once), then the new document was read.
  assert.deepEqual(phases(seen), ['studio-merge', 'studio-merge', 'studio-merge', 'studio-classify']);
  assert.equal(widest, 2);
  assert.deepEqual([view.items.length, view.pending.merge], [15, 0]);
  assert.ok(view.items.filter(item => names.includes(item.name)).every(item => item.fields.details.length === 2 && item.sources.length === 2));
});

test('a judgement about a record a person changed meanwhile is not applied; the candidate is compared again', async t => {
  let calls = 0, edit;
  const { act, run, engine } = await fixture(t, { overrides: { 'studio-merge': async request => { calls += 1; if (calls === 1) await edit(); return mergeReply(request); } } });
  await act('source.save', sourceOf('SRC-A', '합성 문서 A', [clause('C-1', '[SFR:시설 예약 신청] 시민은 시설을 예약한다.')]));
  let view = await run();
  const booking = named(view, '시설 예약 신청');
  edit = () => act('studio.item.save', { id: booking.id, name: booking.name, fields: { ...booking.fields, outputs: ['예약 신청서'] }, rev: booking.rev });
  await act('source.save', sourceOf('SRC-B', '합성 문서 B', [clause('C-1', '[SFR:시설 예약 신청] 예약은 30일 전부터 받는다.')]));
  view = await run();
  // The first answer was about the record before the edit. It was set aside and the comparison was made once more.
  assert.equal(calls, 2);
  assert.deepEqual([named(view, '시설 예약 신청').fields.outputs, named(view, '시설 예약 신청').fields.details], [['예약 신청서'], ['시민은 시설을 예약한다.', '예약은 30일 전부터 받는다.']]);
  assert.equal(view.pending.merge, 0);
  assert.equal(engine.studio.view().items.filter(item => item.kind === 'requirement').length, 1);
});

test('questions that ask the same thing are grouped by comparison and answered once; an unusable or outdated judgement groups nothing', async t => {
  let broken = true, meanwhile = null;
  const group = async request => { if (broken) return {}; if (meanwhile) { const during = meanwhile; meanwhile = null; await during(); } return groupReply(request); };
  const { act, run, seen, store, engine } = await fixture(t, { overrides: { 'studio-group': group } });
  await act('source.save', sourceOf('SRC-A', '합성 요구 문서', [
    clause('C-1', '[SFR:이용료 결제] (미결:결제 수단) 승인 후 결제한다.'),
    clause('C-2', '[SFR:환불 처리] (미결:환불 기한) 취소하면 환불한다.'),
    clause('C-3', '<entity-def:결제> (미결:결제 수단) 결제 정보를 관리한다. 속성(결제번호)'),
  ]));
  let view = await run();
  const [means, refund, entityMeans] = view.issues.map(issue => issue.id), topics = () => engine.studio.view().issues.map(issue => issue.topic);
  assert.deepEqual(view.issues.map(issue => [issue.kind, issue.text]), [['question', '결제 수단이 정해지지 않았습니다. 어떻게 정합니까?'], ['question', '환불 기한이 정해지지 않았습니다. 어떻게 정합니까?'], ['question', '결제 수단이 정해지지 않았습니다. 어떻게 정합니까?']]);
  // The reply held no decisions: nothing is grouped on a guess, each question stays on its own, and the loss is counted.
  assert.deepEqual([view.jobs.at(-1).status, view.jobs.at(-1).failures, view.jobs.at(-1).summary.grouped, view.pending.questions, topics()], ['done', 2, undefined, 0, [means, refund, entityMeans]]);

  // A workspace written before questions were compared: running the analysis compares them and reads nothing else.
  store.transact(store.read().revision, draft => { for (const issue of draft.metadata.studio.issues) delete issue.topic; });
  assert.equal(engine.studio.view().pending.questions, 3);
  broken = false; seen.length = 0;
  view = await run();
  assert.deepEqual([view.jobs.at(-1).status, phases(seen), view.jobs.at(-1).summary, view.pending.questions], ['done', ['studio-group', 'studio-group'], { grouped: 1 }, 0]);
  assert.deepEqual(topics(), [means, refund, means]);
  // The first question was never sent: nothing earlier resembled it. A question is sent with the record it is attached to and only the few earlier questions that resemble it.
  assert.deepEqual(seen.map(entry => entry.request.data.questions.map(question => [question.item, question.near])), [[['요구사항 · 환불 처리', [means]]], [['엔터티정의서 · 결제', [means, refund]]]]);
  assert.deepEqual(seen.at(-1).request.data.existing.map(question => [question.id, question.item]), [[means, '요구사항 · 이용료 결제'], [refund, '요구사항 · 환불 처리']]);
  assert.ok(seen.every(entry => entry.bytes <= REQUEST_LIMIT));
  // The marks of the analysis before stay: this run read no document.
  assert.ok(view.items.every(item => item.flags.fresh === 1));
  // Grouping does not open the way to confirmation.
  await assert.rejects(async () => act('studio.item.status', { id: named(view, '이용료 결제').id, status: 'confirmed', rev: named(view, '이용료 결제').rev }), { code: 'STUDIO_NOT_READY' });
  await assert.rejects(async () => act('studio.run', CONSENT), { code: 'STUDIO_NOTHING_TO_DO' });
  // A group is closed only by a request that names its questions: the person decides about what was on screen.
  await assert.rejects(async () => act('studio.issue', { id: entityMeans, note: '카드로 한다.' }), { code: 'STUDIO_GROUP_CHANGED' });
  await assert.rejects(async () => act('studio.issue', { id: means, choice: 'dismiss', group: [means] }), { code: 'STUDIO_GROUP_CHANGED' });
  assert.deepEqual(engine.studio.view().issues.map(issue => issue.open), [1, 1, 1]);

  // A person answers the group while a later question is being compared with it: the judgement names a question that no longer leads an open group, so it is set aside and the comparison is made again.
  await act('source.save', sourceOf('SRC-B', '합성 회의록', [clause('C-1', '[SFR:간편 결제] (미결:결제 수단) 간편 결제를 지원한다.')]));
  meanwhile = () => act('studio.issue', { id: entityMeans, note: '카드와 계좌이체로 한다.', group: [means, entityMeans] });
  seen.length = 0;
  view = await run();
  const later = view.issues.at(-1);
  assert.deepEqual(seen.filter(entry => entry.phase === 'studio-group').map(entry => entry.request.data.questions[0].near), [[means, refund], [refund]]);
  assert.deepEqual([later.open, later.topic === later.id, view.jobs.at(-1).summary.grouped], [1, true, undefined]);
  // One answer closed both questions of the group and was written to both records.
  assert.deepEqual(view.issues.slice(0, 3).map(issue => [issue.open, issue.resolution]), [[0, '카드와 계좌이체로 한다.'], [1, undefined], [0, '카드와 계좌이체로 한다.']]);
  assert.deepEqual([named(view, '이용료 결제').fields.details, named(view, '결제', 'entity-def').note, named(view, '이용료 결제').ready], [['승인 후 결제한다.', '카드와 계좌이체로 한다.'], '카드와 계좌이체로 한다.', true]);

  // The next document repeats the open point on a new record, and two of its records are too long to keep whole.
  const lengthy = '이력을 빠짐없이 적는다 '.repeat(180);
  await act('source.save', sourceOf('SRC-C', '합성 설계 메모', [clause('C-1', '<entity-def:간편 결제 수단> (미결:결제 수단) 간편 결제 수단을 관리한다. 속성(수단 코드)'),
    clause('C-2', `<entity-def:결제 이력> ${lengthy}`), clause('C-3', `<entity-def:환불 이력> ${lengthy}`),
    // An ordinary question in nearly the words of the program's notice: the notice is not compared with it either.
    clause('C-4', '[SFR:설명 점검] (질문:엔터티 설명의 내용이 길이 한도를 넘는지 근거 조각과 대조해 나누어 적어 주세요.) 설명을 점검한다.')]));
  seen.length = 0;
  view = await run();
  const issueOf = id => engine.studio.view().issues.find(issue => issue.id === id), joined = view.issues.find(issue => issue.itemId === named(view, '간편 결제 수단', 'entity-def').id);
  assert.deepEqual([joined.topic, view.jobs.at(-1).status, view.jobs.at(-1).summary.grouped], [later.id, 'done', 1]);
  // The program's notice that content was cut reads the same on both records, but each is about its own record: it is never sent for comparison and never grouped.
  const notices = view.issues.filter(issue => issue.text.includes('길이 한도를 넘어 일부만 담겼습니다'));
  assert.deepEqual(notices.map(issue => [issue.open, issue.topic === issue.id, issue.text === notices[0].text]), [[1, true, true], [1, true, true]]);
  assert.ok(seen.filter(entry => entry.phase === 'studio-group').length > 0 && !seen.some(entry => entry.phase === 'studio-group' && JSON.stringify(entry.request.data).includes('길이 한도')));
  // A person takes a question out of its group; it is then answered on its own.
  await act('studio.issue.split', { id: joined.id });
  assert.equal(issueOf(joined.id).topic, joined.id);
  await assert.rejects(async () => act('studio.issue.split', { id: joined.id }), { code: 'STUDIO_ISSUE_NOT_GROUPED' });
  await act('studio.issue', { id: later.id, choice: 'dismiss' });
  assert.deepEqual([issueOf(later.id).open, issueOf(joined.id).open], [0, 1]);
});

test('a question is compared with the question that leads a group even when only the group\'s other questions resemble it, and never with a question that stands alone', async t => {
  const firstNear = request => ({ decisions: request.data.questions.map(question => ({ k: question.k, same: question.near[0] ?? '' })) });
  const { act, run, seen, store } = await fixture(t, { overrides: { 'studio-group': firstNear } });
  await act('source.save', sourceOf('SRC-A', '합성 요구 문서', [clause('C-1', '[SFR:이용료 결제] (미결:결제 수단) 승인 후 결제한다.'), clause('C-2', '<entity-def:회원> 회원 정보를 관리한다.')]));
  let view = await run();
  const lead = view.issues[0], payment = named(view, '이용료 결제');
  // Enrichment leaves a question about the record's own empty field.
  view = await run('studio.enrich', { itemId: named(view, '회원', 'entity-def').id });
  const own = view.issues.at(-1);
  assert.deepEqual([own.alone, own.topic, own.text], [1, own.id, '등록한 문서에서 찾지 못했습니다. 직접 알려 주세요.']);
  // The group grew: a dozen questions that word the open point in other words than the one that leads it.
  const worded = index => `간편 지불 방식의 허용 범위를 아직 확정하지 못했다. ${index}차 회의에서 다시 논의한다.`;
  store.transact(store.read().revision, draft => { const studio = draft.metadata.studio; for (let index = 1; index <= 12; index++) { studio.seq.ISS += 1; studio.issues.push({ id: `ISS-${String(studio.seq.ISS).padStart(4, '0')}`, kind: 'question', itemId: payment.id, text: worded(index), evidence: [], open: 1, createdAt: 'synthetic', topic: lead.id }); } });
  await act('source.save', sourceOf('SRC-B', '합성 회의록', [clause('C-1', `[SFR:간편 결제] (질문:${worded(13)}) 간편 결제를 지원한다.`), clause('C-2', '[SFR:시설 관리] (질문:등록한 문서에서 찾지 못했습니다. 직접 알려 주세요.) 시설을 등록한다.')]));
  seen.length = 0;
  view = await run();
  const late = view.issues.find(issue => issue.itemId === named(view, '간편 결제').id), apart = view.issues.find(issue => issue.itemId === named(view, '시설 관리').id);
  assert.deepEqual([view.jobs.at(-1).status, late.text, apart.text], ['done', worded(13), own.text]);
  // The new question reads like the twelve, not like the one that leads them. It is still compared with that one, and only with it.
  assert.deepEqual(seen.filter(entry => entry.phase === 'studio-group').map(entry => entry.request.data.questions.map(question => question.near)), [[[lead.id]]]);
  assert.deepEqual([late.topic, view.jobs.at(-1).summary.grouped, view.pending.questions], [lead.id, 1, 0]);
  // The question that reads exactly like the one enrichment left was not compared with it and leads itself.
  assert.deepEqual([apart.topic, seen.some(entry => entry.phase === 'studio-group' && JSON.stringify(entry.request.data).includes(own.id))], [apart.id, false]);
});

test('a workspace with stories of an earlier version opens, counts them and leaves them as they are', async t => {
  const { act, run, store, engine } = await fixture(t);
  await act('source.save', sourceOf('SRC-A', '합성 문서 A', [clause('C-1', '[SFR:시설 예약 신청] 시민은 시설을 예약한다.')]));
  let view = await run();
  view = await act('studio.items.confirm', { kind: 'requirement', items: readyShown(view, 'requirement') });
  const reqId = view.items[0].id, plan = { epics: [{ id: 'EP-01', name: '예약 업무' }], stories: [{ id: 'ST-0001', epicId: 'EP-01', reqId, title: '시설 예약', role: '시민', want: '예약한다', green: ['예약된다'], red: ['막힌다'], hash: '0123456789abcdef' }], updatedAt: 'synthetic' };
  store.transact(store.read().revision, draft => { draft.metadata.studio.plan = structuredClone(plan); });
  const { screens: [screen] } = design(store, { answers: ['시설 예약 신청'] });
  await act('studio.work.save', { id: screen, round: '1차', owner: '', state: 'doing', before: { round: '', owner: '', state: 'todo', at: '' } });
  view = engine.studio.view();
  assert.deepEqual([view.oldStories, view.work.map(work => [work.id, work.round])], [1, [[screen, '1차']]]);
  assert.deepEqual(store.read().metadata.studio.plan, plan);
});

test('enrichment fills only empty fields of a draft and asks when the documents do not say', async t => {
  const { act, run, engine } = await fixture(t);
  await act('source.save', sourceOf('SRC-A', '합성 설계 메모', [clause('C-1', '<entity-def:회원> 회원 정보를 관리한다.'), clause('C-2', '<entity-def:시설> 시설 정보를 관리한다. 보강 근거: 시설ID로 식별한다.'), clause('C-3', '<screen-def:시설 등록 화면> 보강 근거: 화면 목록에 번호 ‘보강한 code’가 있다.'), clause('C-4', '<screen-def:번호 없는 화면> 보강 근거: 설명만 있다.')]));
  let view = await run();
  const member = named(view, '회원', 'entity-def'), facility = named(view, '시설', 'entity-def');
  view = await run('studio.enrich', { itemId: facility.id });
  assert.equal(named(view, '시설', 'entity-def').fields.identifier, '보강한 identifier');
  assert.equal(named(view, '시설', 'entity-def').fields.description, '시설 정보를 관리한다. 보강 근거: 시설ID로 식별한다.', 'a filled field is never rewritten');
  assert.deepEqual(named(view, '시설', 'entity-def').missing, []);
  // The official number is taken only from a clause that holds it.
  view = await run('studio.enrich', { itemId: named(view, '번호 없는 화면', 'screen-def').id });
  assert.deepEqual([view.jobs.at(-1).status, 'code' in named(view, '번호 없는 화면', 'screen-def').fields], ['done', false]);
  // A number a screen did not have goes to its own place among the fields; stored anywhere else the state would be refused.
  view = await run('studio.enrich', { itemId: named(view, '시설 등록 화면', 'screen-def').id });
  assert.deepEqual([view.jobs.at(-1).status, Object.keys(named(view, '시설 등록 화면', 'screen-def').fields)[0], named(view, '시설 등록 화면', 'screen-def').fields.code], ['done', 'code', '보강한 code']);
  view = await run('studio.enrich', { itemId: member.id });
  assert.deepEqual(view.issues.map(issue => [issue.kind, issue.itemId, issue.open]), [['question', member.id, 1]]);
  // It asks about this record's own field, so it is not left waiting to be compared with the questions of other records.
  assert.deepEqual([view.issues[0].topic, view.pending.questions], [view.issues[0].id, 0]);
  // Enrichment rewrote the record, so the button drawn before it no longer names what is there.
  await assert.rejects(async () => act('studio.item.status', { id: facility.id, status: 'confirmed', rev: facility.rev }), { code: 'STUDIO_ITEM_CONFLICT' });
  view = await act('studio.item.status', { id: facility.id, status: 'confirmed', rev: shownRev(view, facility.id) });
  await assert.rejects(async () => act('studio.enrich', { itemId: facility.id, ...CONSENT }), { code: 'STUDIO_ITEM_CONFIRMED' });
  // An item with an open question is not shown as ready, and a bulk confirmation that names it anyway confirms nothing.
  assert.deepEqual(readyShown(view, 'entity-def'), []);
  await assert.rejects(async () => act('studio.items.confirm', { kind: 'entity-def', items: [{ id: member.id, rev: shownRev(view, member.id) }] }), { code: 'STUDIO_ITEM_CONFLICT' });
  view = engine.studio.view();
  assert.equal(named(view, '회원', 'entity-def').status, 'draft', 'an item with an open question is not confirmed in bulk');
  // The question is the model's. A person can close it without answering, and nothing in the record changes.
  const before = JSON.stringify(named(view, '회원', 'entity-def').fields);
  view = await act('studio.issue', { id: view.issues[0].id, choice: 'dismiss' });
  assert.deepEqual([view.issues[0].open, view.issues[0].resolution, JSON.stringify(named(view, '회원', 'entity-def').fields)], [0, '답하지 않고 닫음', before]);
});

test('a status change and a bulk confirmation name what the screen showed, so a record changed since is not confirmed unseen', async t => {
  const { act, run, engine } = await fixture(t);
  await act('source.save', rfp);
  const shown = await run(), booking = named(shown, '시설 예약 신청'), speed = named(shown, '응답 시간'), ready = readyShown(shown, 'requirement');
  assert.deepEqual(ready.map(entry => entry.id), shown.items.filter(item => item.kind === 'requirement').map(item => item.id), 'the screen shows all three drafts as ready');
  // A running analysis adds to a draft while the screen still shows it as it was.
  await act('source.save', minutes);
  let view = await run();
  assert.deepEqual([named(view, '시설 예약 신청').rev > booking.rev, named(view, '응답 시간').rev], [true, speed.rev]);
  await assert.rejects(async () => act('studio.item.status', { id: booking.id, status: 'confirmed', rev: booking.rev }), { code: 'STUDIO_ITEM_CONFLICT' });
  // One changed record stops the whole bulk confirmation: the unchanged one is not confirmed either.
  await assert.rejects(async () => act('studio.items.confirm', { kind: 'requirement', items: ready }), { code: 'STUDIO_ITEM_CONFLICT' });
  view = engine.studio.view();
  assert.ok(view.items.filter(item => item.kind === 'requirement').every(item => item.status === 'draft' && !item.number));
  // Another window rewrites a record after this one was drawn: no status change goes through on the old text.
  await act('studio.item.save', { id: speed.id, name: speed.name, fields: { ...speed.fields, definition: '다른 창에서 고친 정의' }, rev: speed.rev });
  for (const status of ['confirmed', 'retired']) await assert.rejects(async () => act('studio.item.status', { id: speed.id, status, rev: speed.rev }), { code: 'STUDIO_ITEM_CONFLICT' });
  assert.equal(named(engine.studio.view(), '응답 시간').status, 'draft');
  // A request that does not say what the screen showed is refused before anything is read.
  for (const payload of [{ id: speed.id, status: 'confirmed' }, { id: speed.id, status: 'confirmed', rev: '2' }]) await assert.rejects(async () => act('studio.item.status', payload), { code: 'INVALID_REQUEST' });
  const entry = { id: speed.id, rev: shownRev(engine.studio.view(), speed.id) };
  for (const items of [undefined, [], [entry, entry], [{ id: speed.id }], [{ ...entry, status: 'draft' }]]) await assert.rejects(async () => act('studio.items.confirm', { kind: 'requirement', items }), { code: 'INVALID_REQUEST' });
  // A record of another kind, or one that is no longer a draft, is not what a bulk confirmation of this kind showed.
  await assert.rejects(async () => act('studio.items.confirm', { kind: 'entity-def', items: [entry] }), { code: 'STUDIO_ITEM_CONFLICT' });
  // Once the screen shows the records as they are now, the same requests go through — and only for what the request names.
  view = await act('studio.items.confirm', { kind: 'requirement', items: [entry] });
  assert.deepEqual(view.items.filter(item => item.kind === 'requirement' && item.status === 'confirmed').map(item => [item.name, item.number]), [['응답 시간', 'PER-001']]);
  assert.ok(readyShown(view, 'requirement').length > 0, 'a ready draft the request did not name stays a draft');
  await assert.rejects(async () => act('studio.items.confirm', { kind: 'requirement', items: [{ id: speed.id, rev: shownRev(view, speed.id) }] }), { code: 'STUDIO_ITEM_CONFLICT' });
  view = await act('studio.item.status', { id: booking.id, status: 'confirmed', rev: shownRev(view, booking.id) });
  assert.equal(named(view, '시설 예약 신청').number, 'SFR-001');
});

test('the server serves the studio view and documents only to the workspace session', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'synthetic-studio-server-'));
  const app = await startRequirementsServer({ workspace, port: 0, contextProvider: async () => context, aiRunner: studioRunner() });
  t.after(async () => { await app.close(); rmSync(workspace, { recursive: true, force: true }); });
  assert.equal(new URL(app.studioUrl).pathname, '/studio.html');
  const page = await fetch(`${app.url}/studio.html`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /script-src 'self'; style-src 'self'/);
  assert.equal((await fetch(`${app.url}/api/studio`)).status, 403);
  const session = await (await fetch(`${app.url}/api/session`, { headers: { 'x-requirements-launch': app.launchSecret } })).json();
  const headers = { 'x-workspace-token': session.token, 'content-type': 'application/json' };
  const view = await (await fetch(`${app.url}/api/studio`, { headers })).json();
  assert.deepEqual([view.items, view.enabled, view.model], [[], ['function-tree', 'entity-def', 'screen-def'], 'claude-opus-5-5']);
  const post = async (action, payload) => fetch(`${app.url}/api/action`, { method: 'POST', headers, body: JSON.stringify({ revision: view.revision, action, payload }) });
  const created = await (await post('studio.item.save', { kind: 'requirement', name: '직접 쓴 요구사항', fields: { category: 'SER', definition: '접속 기록을 보관해야 한다.', details: ['1년 이상 보관한다.'] } })).json();
  assert.deepEqual(created.items.map(item => [item.id, item.origin, item.ready]), [['REQ-0001', 'user', true]]);
  // Studio actions are checked per record, so a stale workspace revision does not block them.
  assert.equal((await post('studio.item.status', { id: 'REQ-0001', status: 'confirmed', rev: created.items[0].rev })).status, 200);
  const failed = await post('studio.item.status', { id: 'REQ-0404', status: 'confirmed', rev: 1 });
  assert.deepEqual([failed.status, (await failed.json()).code], [400, 'STUDIO_ITEM_NOT_FOUND']);
  // The text of a registered document is read clause by clause, by the session of the workspace only.
  assert.equal((await fetch(`${app.url}/api/studio/sources/SRC-A`)).status, 403);
  const absent = await fetch(`${app.url}/api/studio/sources/SRC-A`, { headers });
  assert.deepEqual([absent.status, (await absent.json()).code], [400, 'STUDIO_SOURCE_NOT_FOUND']);
  const latest = await (await fetch(`${app.url}/api/studio`, { headers })).json();
  assert.equal((await fetch(`${app.url}/api/action`, { method: 'POST', headers, body: JSON.stringify({ revision: latest.revision, action: 'source.save', payload: sourceOf('SRC-A', '합성 문서', [clause('C-1', '## 1. 접수\n\n신청을 받는다.', '합성 문서 / 본문 / 문단 1'), clause('C-2', '기록한다.')]) }) })).status, 200);
  assert.deepEqual(await (await fetch(`${app.url}/api/studio/sources/SRC-A`, { headers })).json(), { id: 'SRC-A', title: '합성 문서', clauses: [{ id: 'C-1', section: '1. 접수', at: '본문 / 문단 1', text: '## 1. 접수\n\n신청을 받는다.' }, { id: 'C-2', section: '1. 접수', at: 'C-2 위치', text: '기록한다.' }] });
  // Until a person names the project, the sentence that asks for the name is not printed as one.
  assert.deepEqual([view.project.name, view.project.institution], ['', '']);
  const document = await (await fetch(`${app.url}/api/studio/documents/requirements-sheet`, { headers })).json();
  assert.match(document.sheets[0].note, /^사업명 없음 · 버전 기준선 전/);
  assert.deepEqual([document.filename, document.sheets[0].rows[0].slice(0, 2)], ['요구사항목록.xlsx', ['SER-001', '직접 쓴 요구사항']]);
  assert.equal((await fetch(`${app.url}/api/studio/documents/..%2Fsecret`, { headers })).status, 404);
  // The file of a document needs the same session, and nothing but the document, its edition and its pictures is taken.
  const file = (body, given = headers) => fetch(`${app.url}/api/studio/files`, { method: 'POST', headers: given, body: JSON.stringify(body) }), digestOf = async id => (await (await fetch(`${app.url}/api/studio/documents/${id}`, { headers })).json()).digest, asked = { id: 'requirements-sheet', review: false, digest: document.digest, pictures: {} };
  assert.equal((await file(asked, { 'content-type': 'application/json' })).status, 403);
  const book = await file(asked);
  assert.deepEqual([book.status, book.headers.get('content-type'), Buffer.from(await book.arrayBuffer()).subarray(0, 2).toString()], [200, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'PK']);
  assert.equal((await file({ ...asked, id: 'requirements', digest: await digestOf('requirements') })).headers.get('content-type'), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  // The file is what the person was shown. After a change the page has to show the document again first.
  assert.equal((await post('studio.item.save', { kind: 'requirement', name: '뒤에 더한 요구사항', fields: { category: 'SER', definition: '접속 기록을 지키게 한다.', details: ['위조를 막는다.'] } })).status, 200);
  const added = (await (await fetch(`${app.url}/api/studio`, { headers })).json()).items.at(-1);
  assert.equal((await post('studio.item.status', { id: added.id, status: 'confirmed', rev: added.rev })).status, 200);
  const old = await file(asked);
  assert.deepEqual([old.status, (await old.json()).code], [400, 'STUDIO_DOCUMENT_CHANGED']);
  assert.equal((await file({ ...asked, digest: await digestOf(asked.id) })).status, 200);
  for (const wrong of [{}, [], { ...asked, review: 'yes' }, { ...asked, pictures: [] }, { ...asked, path: '/etc' }, { ...asked, id: 1 }, { ...asked, digest: undefined }]) assert.deepEqual([(await file(wrong)).status, JSON.stringify(wrong)], [400, JSON.stringify(wrong)]);
  for (const id of ['screen-drawings', 'constructor', '../secret', 'package-SC-0404', 'design-PR-0404']) { const refused = await file({ ...asked, id }); assert.deepEqual([refused.status, (await refused.json()).code], [400, 'STUDIO_DOCUMENT_NOT_FOUND'], id); }
});

const confirmNow = (engine, act, id) => act('studio.item.status', { id, status: 'confirmed', rev: shownRev(engine.studio.view(), id) });
test('a selected story needs current human decisions, a baseline and repository targets before handoff', async t => {
  let currentContext = { ...context, screens: [{ route: '/reservations/[id]', title: '예약' }] };
  const { engine, act, run, store } = await fixture(t, { contextProvider: async () => currentContext });
  await act('source.save', rfp);
  await run();
  await confirmNow(engine, act, named(engine.studio.view(), '시설 예약 신청').id);
  const made = design(store, { answers: ['시설 예약 신청'], screens: ['시설 예약 화면', '예약 확인 화면'], codes: ['SCR-01'] }), [storyId] = made.screens;
  const inspect = () => act('studio.handoff.inspect', { storyId });
  const setup = {
    storyId, archetype: 'A1',
    decisions: ['기존 예약 목록 유지', '기존 본인 조회 정책 유지', '기존 스키마와 예약 식별자 유지', '기존 입력 계약 유지', '실패 안내와 비허용 조건 검증'],
    targets: [{ kind: 'screen', id: '/reservations/[id]', intent: 'existing' }],
    dependencies: [],
  };

  // The screen, its process, the requirement it answers, the table it writes and the codes of the business have to be in a baseline; the other screen of the business does not.
  let checked = await inspect();
  assert.deepEqual([checked.blockers.map(entry => entry.code), checked.blockers.map(entry => entry.itemId).filter(Boolean).sort()], [['baseline', 'baseline', 'baseline', 'baseline', 'baseline', 'setup'], [made.code, made.process, named(engine.studio.view(), '시설 예약 신청').id, storyId, made.table].sort()]);
  await assert.rejects(act('studio.handoff.start', { storyId, digest: checked.digest }), { code: 'STUDIO_HANDOFF_BLOCKED' });
  await act('studio.baseline', { name: '시설 예약 범위' });
  await act('studio.handoff.configure', { ...setup, targets: [{ ...setup.targets[0], id: '/missing' }] });
  checked = await inspect();
  assert.deepEqual(checked.blockers.map(entry => entry.code), ['repository-target']);
  await act('studio.handoff.configure', setup);
  checked = await inspect();
  assert.equal(checked.status, 'ready');
  assert.deepEqual(checked.blockers, []);
  currentContext = { ...currentContext, snapshotDigest: 'unrelated', tables: [{ id: 'tb_irrelevant' }] };
  assert.equal((await inspect()).digest, checked.digest, 'unrelated repository changes preserve readiness');
  currentContext = { ...currentContext, screens: [{ route: '/reservations/[id]', title: '예약 관리' }] };
  await assert.rejects(act('studio.handoff.start', { storyId, digest: checked.digest }), { code: 'STUDIO_HANDOFF_STALE' });
  checked = await inspect();
  await act('studio.handoff.start', { storyId, digest: checked.digest });
  assert.equal((await inspect()).status, 'active');
  await assert.rejects(act('studio.handoff.start', { storyId, digest: checked.digest }), { code: 'STUDIO_HANDOFF_ACTIVE' });
  const pack = await engine.studio.document('handoff-' + storyId);
  assert.match(pack.content, /합성 제안요청서/);
  assert.match(pack.content, /D-2.*기존 본인 조회 정책/);
  assert.match(pack.content, /\/reservations\/\[id\]/);
  assert.match(pack.content, new RegExp(checked.digest));
  assert.match(pack.content, /\| SCR-01-01 \| 정상 \| 로그인한 시민 \|[^\n]*\n\| SCR-01-02 \| 거부 \|/);
  // Who does the work and in which round is no part of what was handed over.
  assert.equal(engine.studio.view().work[0].state, 'doing');
  await act('studio.work.save', { id: storyId, round: '2차', owner: '개발 담당', state: 'doing', before: { round: '', owner: '', state: 'doing', at: '' } });
  assert.equal((await inspect()).digest, checked.digest);
  // A design that is opened again while it is being built has to pass its check before the result is recorded.
  await act('studio.item.status', { id: made.table, status: 'draft', rev: shownRev(engine.studio.view(), made.table) });
  const opened = await inspect();
  assert.deepEqual([opened.status, opened.blockers.filter(entry => entry.code === 'design').map(entry => entry.itemId)], ['stale', [made.process]]);
  await assert.rejects(act('studio.handoff.finish', { storyId, ticket: opened.active.run.ticket, digest: opened.digest, commit: 'a'.repeat(40), evidence: '합성 시험' }), { code: 'STUDIO_HANDOFF_STALE' });
});

test('a hand-over follows the picture of a screen, and settings of work that is not listed now stay', async t => {
  const { engine, act, run, store } = await fixture(t, { contextProvider: async () => ({ ...context, screens: [{ route: '/reservations' }] }) });
  await act('source.save', sourceOf('SRC-A', '합성 문서', [clause('C-1', '[SFR:시설 예약] 시민은 시설을 예약한다.')]));
  await run();
  await confirmNow(engine, act, named(engine.studio.view(), '시설 예약').id);
  const setup = { archetype: 'A1', decisions: ['기존 목록', '본인만', '기존 식별자', '계약 검증', '거부 시험'], targets: [{ kind: 'screen', id: '/reservations', intent: 'existing' }], dependencies: [] };
  const [first, second] = design(store, { answers: ['시설 예약'], screens: ['시설 예약 화면', '예약 확인 화면'] }).screens, inspect = storyId => act('studio.handoff.inspect', { storyId }), find = id => engine.studio.view().items.find(item => item.id === id);
  await act('studio.baseline', { name: '1차' });
  // Settings and a result an earlier version kept for a story, whose number is on no list any more.
  store.transact(store.read().revision, draft => { draft.metadata.studioHandoff = { entries: [{ storyId: 'ST-0001', setup }], active: null, paused: false, stopAfterCurrent: false, history: [] }; });
  await act('studio.handoff.configure', { storyId: first, ...setup });
  await act('studio.handoff.configure', { storyId: second, ...setup, dependencies: [first] });
  assert.deepEqual(store.read().metadata.studioHandoff.entries.map(entry => entry.storyId), ['ST-0001', first, second]);
  await assert.rejects(act('studio.handoff.configure', { storyId: 'SFR-001', ...setup }), { code: 'INVALID_REQUEST' });
  await act('studio.handoff.start', { storyId: first, digest: (await inspect(first)).digest });
  const run1 = await inspect(first);
  await act('studio.handoff.finish', { storyId: first, ticket: run1.active.run.ticket, digest: run1.digest, commit: 'a'.repeat(40), evidence: '합성 시험' });
  assert.deepEqual([(await inspect(first)).status, (await inspect(second)).status], ['reported', 'ready']);
  // Only what a button does changes, and a new baseline takes it in: the result was for the screen as it was. The other screen was not touched, so nothing but what comes before it is in its way.
  await act('studio.item.status', { id: first, status: 'draft', rev: find(first).rev });
  const { path, states, areas, parts } = structuredClone(find(first).drawing); parts[1].act = '저장하고 목록으로 간다.';
  await act('studio.drawing.save', { itemId: first, rev: find(first).rev, layout: { path, states, areas, parts } });
  await confirmNow(engine, act, first); await act('studio.baseline', { name: '2차' });
  assert.deepEqual([(await inspect(first)).status, (await inspect(second)).blockers.map(entry => entry.code)], ['ready', ['dependency']]);
  assert.deepEqual(engine.studio.document('screen-def').front.history.rows.map(row => [row[0], row[5]]), [['BL-2', '1'], ['BL-1', '0']]);
});

test('a procedure is put in order from the documents, for one process or several, and never over a person’s change', async t => {
  const seenActors = [], { engine, act, run, seen } = await fixture(t, { overrides: { 'studio-procedure': request => {
    seenActors.push(request.data.process.name); hold?.();
    return { ending: '결제가 끝난다.', left: [], exceptions: [], steps: request.data.sentences.map(sentence => ({ actor: '시민', kind: 'do', text: sentence.text, ways: [], inputs: '', outputs: '', clauses: request.data.clauses.length ? [1] : [], question: '' })) };
  } } });
  let hold = null;
  await act('source.save', sourceOf('SRC-A', '합성 문서', [clause('C-1', '<process-def:결제 처리> 24시간 안에 결제한다.'), clause('C-2', '<process-def:환불 처리> 신청하면 돌려준다.')]));
  await act('studio.enable', { type: 'process-def', enabled: true });
  let view = await run();
  const find = name => named(engine.studio.view(), name, 'process-def'), fill = async name => act('studio.item.save', { id: find(name).id, name, fields: { ...find(name).fields, actor: '시민', steps: ['결제한다', '영수증을 받는다'] }, rev: find(name).rev });
  for (const name of ['결제 처리', '환불 처리']) await fill(name);
  const ask = names => names.map(name => ({ id: find(name).id, rev: find(name).rev }));
  assert.equal(find('결제 처리').procedure, 'none');
  await assert.rejects(async () => act('studio.procedure', { items: ask(['결제 처리']) }), { code: 'AI_CONSENT_REQUIRED' });
  await assert.rejects(async () => act('studio.procedure', { items: [{ id: find('결제 처리').id, rev: 1 }], ...CONSENT }), { code: 'STUDIO_ITEM_CONFLICT' });
  await assert.rejects(async () => act('studio.procedure', { items: [], ...CONSENT }), { code: 'INVALID_REQUEST' });
  view = await run('studio.procedure', { items: ask(['결제 처리', '환불 처리']), wish: '짧게' });
  assert.deepEqual([view.jobs.at(-1).status, view.jobs.at(-1).summary, seenActors], ['done', { procedures: 2 }, ['결제 처리', '환불 처리']]);
  assert.ok(seen.filter(entry => entry.phase === 'studio-procedure').every(entry => entry.bytes <= REQUEST_LIMIT && entry.request.data.wish === '짧게'));
  assert.deepEqual([find('결제 처리').procedure, find('결제 처리').fields.procedure.map(row => [row.order, row.actor, row.activity]), find('결제 처리').fields.steps], ['settled', [['1', '시민', '결제한다.'], ['2', '시민', '영수증을 받는다.']], ['결제한다', '영수증을 받는다']]);
  // Its own words said by the document later are something the procedure does not hold yet.
  await act('source.save', sourceOf('SRC-B', '나중 문서', [clause('C-1', '<process-def:결제 처리> 결제를 취소할 수 있다.')]));
  await run();
  // A person who edits the process while it is being read keeps the edit; the run counts it as not done.
  const steps = find('결제 처리').fields.steps;
  await act('studio.item.save', { id: find('결제 처리').id, name: '결제 처리', fields: { ...find('결제 처리').fields, steps: [...steps, '취소한다'] }, rev: find('결제 처리').rev });
  assert.equal(find('결제 처리').procedure, 'settled', 'what a person writes is no news to that person');
  hold = () => { hold = null; void act('studio.item.save', { id: find('결제 처리').id, name: '결제 처리(고침)', fields: find('결제 처리').fields, rev: find('결제 처리').rev }); };
  view = await run('studio.procedure', { items: ask(['결제 처리']) });
  assert.deepEqual([view.jobs.at(-1).summary, view.jobs.at(-1).failures, find('결제 처리(고침)').fields.procedure.length], [{ skipped: 1 }, 0, 2]);
  // The one still waiting for its turn is what the person asked about, not what it has become since, and nothing is sent for it.
  seenActors.length = 0;
  hold = () => { hold = null; void act('studio.item.save', { id: find('환불 처리').id, name: '환불 처리(고침)', fields: { ...find('환불 처리').fields, ending: '돈을 돌려받는다.' }, rev: find('환불 처리').rev }); };
  view = await run('studio.procedure', { items: ask(['결제 처리(고침)', '환불 처리']) });
  assert.deepEqual([view.jobs.at(-1).summary, seenActors, find('환불 처리(고침)').fields.ending], [{ procedures: 1, skipped: 1 }, ['결제 처리(고침)'], '돈을 돌려받는다.']);
  await act('studio.item.save', { id: find('환불 처리(고침)').id, name: '환불 처리', fields: find('환불 처리(고침)').fields, rev: find('환불 처리(고침)').rev });
  await act('studio.item.status', { id: find('환불 처리').id, status: 'confirmed', rev: find('환불 처리').rev });
  await assert.rejects(async () => act('studio.procedure', { items: ask(['환불 처리']), ...CONSENT }), { code: 'STUDIO_ITEM_CONFIRMED' });
});

test('a procedure is read from the sections of its own document number, however the number is written', async t => {
  const { act, engine, run, seen } = await fixture(t);
  await act('source.save', sourceOf('SRC-A', '합성 정의서', ['PROC-RSV-01 접수', 'PROC-RSV-010 심사', 'PR_0001 정산', 'PR_0001-A 예외'].map((section, index) => clause(`C-${index + 1}`, `## ${section}\n\n정해진 일을 한다.`))));
  await act('studio.enable', { type: 'process-def', enabled: true });
  const sent = async number => {
    await act('studio.item.save', { kind: 'process-def', name: `업무 ${number}`, fields: { description: '업무를 한다', actor: '창구', steps: ['받는다'], refs: [number] } });
    const { id, rev } = named(engine.studio.view(), `업무 ${number}`, 'process-def'), view = await run('studio.procedure', { items: [{ id, rev }] });
    assert.deepEqual([view.jobs.at(-1).status, view.jobs.at(-1).failures], ['done', 0]);
    return seen.at(-1).request.data.clauses.map(entry => entry.text.split('\n')[0]);
  };
  assert.deepEqual([await sent('PROC-RSV-01'), await sent('PR_0001')], [['## PROC-RSV-01 접수'], ['## PR_0001 정산']]);
});

test('a synthetic handoff pilot releases only current dependencies and stops between stories', async t => {
  const live = { ...context, screens: [{ route: '/reservations' }] };
  const { engine, act, run, store } = await fixture(t, { contextProvider: async () => live });
  await act('source.save', rfp);
  await act('source.save', minutes);
  await run();
  for (const item of engine.studio.view().items.filter(item => item.kind === 'requirement' && item.fields.category === 'SFR')) {
    for (const issue of engine.studio.view().issues.filter(issue => issue.itemId === item.id && issue.open && issue.kind !== 'variant')) {
      await act('studio.issue', { id: issue.id, choice: 'dismiss' });
    }
    await confirmNow(engine, act, item.id);
  }
  // Two screens of one business and a screen of another, each answering a requirement of its own.
  design(store, { answers: ['시설 예약 신청'], screens: ['시설 예약 화면'] }); design(store, { name: '이용료 결제', answers: ['이용료 결제'] }); design(store, { name: '예약 현황', answers: ['예약 현황 통계'] });
  await act('studio.baseline', { name: '합성 시설예약 확정' });
  const stories = engine.studio.view().work, stateOf = story => engine.studio.view().work.find(work => work.id === story.id).state;
  assert.equal(stories.length, 3);
  const [first, second, other] = stories;
  const inspect = story => act('studio.handoff.inspect', { storyId: story.id });
  const configure = (story, dependencies = [], followUp) => act('studio.handoff.configure', {
    storyId: story.id, archetype: 'A1',
    decisions: ['기존 목록 이용', '인가 원장에 따른 본인 확인', '기존 식별자 유지', '계약 입력 검증', '거부 시험 검증'],
    targets: [{ kind: 'screen', id: '/reservations', intent: 'existing' }], dependencies,
    ...(followUp ? { followUp } : {}),
  });
  const start = async story => act('studio.handoff.start', { storyId: story.id, digest: (await inspect(story)).digest });
  const followUp = { fixture: '합성 예약 데이터', localScope: '목록과 오류 흐름', remaining: '기관 코드표 연계', owner: '기관 담당자' };
  await configure(first, [], followUp);
  await configure(second, [first.id]);
  await configure(other);
  await assert.rejects(configure(first, [second.id]), { code: 'STUDIO_HANDOFF_DEPENDENCY_CYCLE' });
  assert.equal((await inspect(other)).status, 'ready');
  assert.deepEqual((await inspect(second)).blockers.map(entry => entry.code), ['dependency']);
  await start(first);
  const pack = await engine.studio.document('handoff-' + first.id);
  assert.match(pack.content, /합성 예약 데이터/);
  assert.match(pack.content, /기관 코드표 연계/);
  const firstCheck = await inspect(first), firstDigest = firstCheck.digest;
  await act('studio.handoff.pause', {});
  assert.equal(engine.studio.view().handoff.stopAfterCurrent, true);
  await act('studio.handoff.finish', { storyId: first.id, ticket: firstCheck.active.run.ticket, digest: firstDigest, commit: 'a'.repeat(40), evidence: '격리 테스트 결과 4건' });
  assert.equal((await inspect(first)).status, 'reported');
  assert.deepEqual([stateOf(first), stateOf(second)], ['done', 'todo']);
  assert.equal((await inspect(second)).status, 'ready');
  await assert.rejects(start(other), { code: 'STUDIO_HANDOFF_PAUSED' });
  await act('studio.handoff.resume', {});
  await start(second);
  assert.match((await engine.studio.document('handoff-' + second.id)).content, /격리 테스트 결과 4건/);
  const prior = await inspect(second), beforeEdit = prior.digest;
  const req = engine.studio.view().items.find(item => item.id === second.requirements[0]);
  await act('studio.item.save', { id: req.id, rev: req.rev, kind: req.kind, name: req.name, fields: { ...req.fields, definition: '요구사항 변경' } });
  assert.equal((await inspect(second)).status, 'stale');
  await assert.rejects(engine.studio.document('handoff-' + second.id), { code: 'STUDIO_HANDOFF_STALE' });
  await assert.rejects(act('studio.handoff.finish', { storyId: second.id, ticket: prior.active.run.ticket, digest: beforeEdit, commit: 'b'.repeat(40), evidence: '이전 시험' }), { code: 'STUDIO_HANDOFF_STALE' });
  // Taken out of its business meanwhile, the work stays on the list with whoever holds it. Letting go of it clears how far it was, so nothing of it comes back with the screen.
  const named = screen => store.transact(store.read().revision, draft => { draft.metadata.studio.items.find(item => item.id === second.designs[0]).fields.procedure[0].screen = screen; });
  named('없음');
  assert.deepEqual(engine.studio.view().work.filter(work => work.id === second.id).map(work => [work.state, work.ok, work.designs]), [['doing', false, []]]);
  assert.deepEqual((await inspect(second)).blockers.find(entry => entry.code === 'design'), { code: 'design', itemId: second.id });
  await act('studio.handoff.release', { storyId: second.id, ticket: prior.active.run.ticket });
  assert.equal(engine.studio.view().work.some(work => work.id === second.id), false);
  named(second.title);
  assert.equal(stateOf(second), 'todo');
  assert.equal(engine.studio.view().handoff.paused, true);
  assert.equal((await inspect(other)).status, 'ready');
  const prerequisite = engine.studio.view().items.find(item => item.id === first.requirements[0]);
  await act('studio.item.save', { id: prerequisite.id, rev: prerequisite.rev, kind: prerequisite.kind, name: prerequisite.name, fields: { ...prerequisite.fields, definition: '선행 요구사항 변경' } });
  assert.ok((await inspect(second)).blockers.some(entry => entry.code === 'dependency' && entry.storyId === first.id));
  assert.equal((await inspect(other)).status, 'ready');
  await configure(other);
  assert.match((await engine.studio.document('handoff-history')).content, /격리 테스트 결과 4건/);
  assert.equal(store.read().backlog.acceptanceCriteria.length, 0, 'handoff is separate from institution acceptance');
});

test('a changed repository target is confirmed as output without replacing the original handoff', async t => {
  let current = { ...context, screens: [{ route: '/reservations', label: '예약' }] };
  const { engine, act, run, store } = await fixture(t, { contextProvider: async () => current });
  await act('source.save', rfp);
  await run();
  await confirmNow(engine, act, named(engine.studio.view(), '시설 예약 신청').id);
  const { screens: [storyId] } = design(store, { answers: ['시설 예약 신청'] });
  await act('studio.baseline', { name: '인계 기준' });
  const inspect = () => act('studio.handoff.inspect', { storyId });
  await act('studio.handoff.configure', {
    storyId, archetype: 'A1', decisions: ['목록과 상세 대상', '현행 인가 확인', '현행 스키마 확인', '입력 계약 검증', '거부 검증'],
    targets: [{ kind: 'screen', id: '/reservations', intent: 'existing' }, { kind: 'screen', id: '/reservation-new', intent: 'planned' }],
    dependencies: [],
  });
  await act('studio.handoff.start', { storyId, digest: (await inspect()).digest });
  const input = await inspect();
  const payload = { storyId, ticket: input.active.run.ticket, digest: input.digest, commit: 'a'.repeat(40), evidence: '합성 검증 결과' };
  await assert.rejects(act('studio.handoff.finish', payload), { code: 'STUDIO_HANDOFF_OUTPUT_PENDING' });
  current = { ...current, commit: 'b'.repeat(40), screens: [{ route: '/reservations', label: '예약 관리' }, { route: '/reservation-new', label: '신규 예약' }] };
  const after = await inspect();
  assert.equal(after.status, 'result-review');
  await assert.rejects(engine.studio.document('handoff-' + storyId), { code: 'STUDIO_HANDOFF_STALE' });
  await assert.rejects(act('studio.handoff.finish', { ...payload, digest: after.digest, ticket: 'c'.repeat(64) }), { code: 'STUDIO_HANDOFF_STALE' });
  await assert.rejects(act('studio.handoff.finish', payload), { code: 'STUDIO_HANDOFF_STALE' });
  await act('studio.handoff.finish', { ...payload, digest: after.digest });
  assert.equal((await inspect()).status, 'reported');
  const history = await engine.studio.document('handoff-history');
  assert.match(history.content, /합성 검증 결과/);
  assert.match(history.content, /synthetic/, 'the start revision survives output changes');
  assert.match(history.content, new RegExp('b'.repeat(40)), 'the output observation has its own revision');
});

test('decision and baseline studio actions reject stale workspace revisions without mutating state or archives', async t => {
  const { engine, act, run, store, workspace } = await fixture(t, {
    overrides: {
      'studio-merge': request => {
        const reply = mergeReply(request);
        for (const decision of reply.decisions) {
          const candidate = request.data.candidates.find(entry => entry.k === decision.k);
          if (candidate.name === '이용료 결제') {
            Object.assign(decision, { action: 'conflict', target: candidate.near[0], field: 'details', existing: '승인 후 24시간 안에 결제한다.', incoming: '결제 기한은 승인 후 48시간으로 한다.', note: '결제 기한 충돌' });
          }
        }
        return reply;
      },
    },
  });
  await act('source.save', rfp);
  let view = await run();
  const booking = named(view, '시설 예약 신청');
  view = await act('studio.item.status', { id: booking.id, status: 'confirmed', rev: booking.rev });
  await act('source.save', minutes);
  view = await run();

  const stale = 'stale-revision';
  const before = store.read();
  const proposalId = view.proposals[0].id;
  const conflictId = view.issues.find(issue => issue.kind === 'conflict').id;
  const recordsDir = join(workspace, 'records');
  const recordsBefore = existsSync(recordsDir) ? readdirSync(recordsDir) : [];

  await assert.rejects(() => engine.action(stale, 'studio.enable', { type: 'process-def', enabled: true }), { code: 'WORKSPACE_REVISION_CONFLICT' });
  await assert.rejects(() => engine.action(stale, 'studio.proposal', { id: proposalId, accept: true }), { code: 'WORKSPACE_REVISION_CONFLICT' });
  await assert.rejects(() => engine.action(stale, 'studio.proposals.accept', { itemId: view.proposals[0].itemId, ids: [proposalId] }), { code: 'WORKSPACE_REVISION_CONFLICT' });
  await assert.rejects(() => engine.action(stale, 'studio.issue', { id: conflictId, choice: 'adopt' }), { code: 'WORKSPACE_REVISION_CONFLICT' });
  await assert.rejects(() => engine.action(stale, 'studio.issue.split', { id: conflictId }), { code: 'WORKSPACE_REVISION_CONFLICT' });
  await assert.rejects(() => engine.action(stale, 'studio.baseline', { name: '낡은 기준선' }), { code: 'WORKSPACE_REVISION_CONFLICT' });

  assert.equal(store.read().revision, before.revision);
  assert.deepEqual(existsSync(recordsDir) ? readdirSync(recordsDir) : [], recordsBefore, 'stale baseline must not write an archive');
});

/** The studio page without a browser: its own functions over a stand-in for the page, and what it sent. */
function studioPage(shown, answer = async () => shown) {
  const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'public/studio.js'), 'utf8').replace(/^import .*\r?\n/gm, '')
    .replace(/\r?\nawait connect\(\);\s*$/u, '\n');
  const sent = [];
  let submitHandler = null;
  const noop = () => {};
  const makeEl = () => ({
    open: false,
    hidden: false,
    disabled: false,
    innerHTML: '',
    textContent: '',
    dataset: {},
    classList: { toggle: () => false, add: noop, remove: noop },
    addEventListener: noop,
    setAttribute: noop,
    showModal() { this.open = true; },
    close() { this.open = false; },
    querySelector: () => makeEl(),
    querySelectorAll: () => [],
  });
  const dialog = makeEl();
  const form = makeEl();
  form.addEventListener = (type, handler) => { if (type === 'submit') submitHandler = handler; };
  dialog.querySelector = selector => selector === 'form' ? form : makeEl();
  const sandbox = {
    console,
    URLSearchParams,
    setTimeout: () => 0,
    clearTimeout: noop,
    setInterval: () => 0,
    clearInterval: noop,
    location: { hash: '', pathname: '/' },
    history: { replaceState: noop },
    window: { addEventListener: noop },
    FormData: class { constructor() {} has() { return false; } get(k) { return k === 'note' ? '답변' : '기준선1'; } },
    document: {
      documentElement: { classList: { toggle: () => false } },
      addEventListener: noop,
      querySelector: selector => selector === '#dialog' ? dialog : selector === '#dialog-form' ? form : makeEl(),
    },
    fetch: async (url, options = {}) => {
      if (url === '/api/action') {
        const body = JSON.parse(options.body);
        sent.push(body);
        return { ok: true, json: async () => ({ ...sandbox.__view, revision: body.revision + '-done' }) };
      }
      return { ok: true, json: async () => answer(url) };
    },
    structuredClone, ...drawings, ...flows,
    __view: shown,
  };
  vm.createContext(sandbox);
  vm.runInContext(`${source}\nview = __view; render = () => {}; schedule = () => {};`, sandbox);
  return { sandbox, sent, dialog, submitting: { get: () => submitHandler, clear: () => { submitHandler = null; } } };
}

test('studio baseline, question and replaced-word dialogs capture revision when opened so polling cannot bypass conflict protection', async () => {
  const { sandbox, sent, submitting } = studioPage({
      revision: 'r1',
      active: false,
      imports: [],
      jobs: [],
      baselines: [],
      pending: { classify: 0, merge: 0, questions: 0, extract: {}, waiting: {} },
      catalog: { types: [], categories: [], requirementFields: [] },
      items: [{ id: 'REQ-1', kind: 'requirement', status: 'confirmed', sources: [], flags: {} }],
      proposals: [],
      terms: [{ id: 'TRM-1', old: '옛말', now: '새말', note: '', kept: 0, uses: [] }],
      issues: [
        { id: 'Q1', topic: 'Q1', kind: 'question', open: true, itemId: 'REQ-1', text: '질문?' },
        { id: 'Q2', topic: 'Q1', kind: 'question', open: true, itemId: 'REQ-2', text: '질문?' },
      ],
  });
  const several = { items: JSON.stringify([{ id: 'REQ-1', rev: 1 }, { id: 'REQ-2', rev: 1 }]) };
  for (const [actionName, arg, shown] of [['baseline', undefined], ['issue-answer', 'Q1'], ['issue-dismiss', 'Q1'], ['term-add', undefined], ['term-edit', 'TRM-1'], ['term-remove', 'TRM-1'], ['term-keep', 'TRM-1', several]]) {
    vm.runInContext("view.revision = 'r1';", sandbox);
    submitting.clear();
    await sandbox.handle(actionName, arg, shown);
    assert.equal(typeof submitting.get(), 'function', `${actionName} must open a dialog`);
    // Simulate live poll updating view.revision while the confirmation dialog is open.
    vm.runInContext("view.revision = 'r2';", sandbox);
    await submitting.get()({ preventDefault() {} });
  }

  assert.deepEqual(sent.map(entry => [entry.action, entry.revision]), [
    ['studio.baseline', 'r1'],
    ['studio.issue', 'r1'],
    ['studio.issue', 'r1'],
    ['studio.term.save', 'r1'],
    ['studio.term.save', 'r1'],
    ['studio.term.remove', 'r1'],
    ['studio.term.keep', 'r1'],
  ]);
});

test('a stage counts what waits for a person there, and a record is called ready only when it can be confirmed', () => {
  const record = (id, kind, extra = {}) => ({ id, kind, name: id, status: 'draft', fields: {}, sources: [], flags: {}, missing: [], related: [], near: [], score: 90, ready: false, ...extra }), ask = (id, itemId, extra = {}) => ({ id, itemId, kind: 'question', open: 1, text: id, ...extra });
  const type = (id, name, fields = []) => ({ id, name, noun: '항목', phase: '분석', fields });
  const { sandbox } = studioPage({ enabled: ['menu-tree'], proposals: [], terms: [], documents: [], sources: [{ id: 'SRC-1', artifacts: { 'as-is': 3 } }], checks: {}, pending: { questions: 0, waiting: {}, extract: {} },
    catalog: { types: [type('menu-tree', '메뉴구조도', [{ key: 'parent', label: '상위', type: 'text' }]), type('as-is', '현행시스템분석서'), type('entity-def', '엔터티정의서')], requirementFields: [], derived: [] },
    items: [record('REQ-1', 'requirement'), record('MN-2', 'menu-tree', { fields: { parent: 'MN-1' } }), record('MN-1', 'menu-tree', { ready: true }), record('MN-3', 'menu-tree', { status: 'retired' }), record('AS-1', 'as-is')],
    issues: [ask('Q1', 'REQ-1'), ask('Q2', 'MN-2', { topic: 'Q1' }), ask('Q3', 'MN-2'), ask('Q4', 'AS-1'), ask('Q5', 'MN-3'), ask('C1', 'MN-2', { kind: 'conflict' }), ask('V1', 'MN-1', { kind: 'variant' }), ask('Q6', 'MN-1', { open: 0 })] });
  // The question both ask stands at both stages; those of a deliverable that is off and of a record left out ask nothing.
  const count = stage => { const { conflicts, groups, aside } = sandbox.decisions(stage); return [conflicts.map(issue => issue.id), groups.map(group => group.lead.id), aside]; };
  assert.deepEqual([JSON.parse(JSON.stringify(count('requirements'))), JSON.parse(JSON.stringify(count('artifacts')))], [[[], ['Q1'], 0], [['C1'], ['Q1', 'Q3'], 1]]);
  const [panel, menu] = [sandbox.decisionPanel('artifacts'), vm.runInContext("artifactList(typeOf('menu-tree'))", sandbox)];
  assert.ok(panel.includes('문서 사이의 충돌 1건 · 결정이 필요한 질문 2가지') && panel.includes('꺼 둔 산출물의 1건은 세지 않았습니다.'));
  // A child stands under its parent although it was stored first, and only the record that can be confirmed is called ready.
  assert.deepEqual([[...menu.matchAll(/data-v="(MN-\d)"[^>]*><span class="st-name st-deep-(\d)"/g)].map(([, id, depth]) => `${id}/${depth}`), menu.match(/검토 가능/g).length, menu.includes('보완 중'), menu.includes('조건에 맞습니다')], [['MN-1/0', 'MN-2/1'], 1, true, false]);
  // What a deliverable that is off still holds is said, and a record of it that something leads to is shown.
  vm.runInContext("selected.type = 'as-is'; selected.item = 'AS-1';", sandbox);
  assert.ok(vm.runInContext("typeDetail(typeOf('as-is'))", sandbox).includes('<strong>1건</strong>은 보관하고 있습니다'));
  assert.ok(vm.runInContext("typeDetail(typeOf('as-is'))", sandbox).includes('data-record'));
  assert.ok(vm.runInContext("typeDetail(typeOf('entity-def'))", sandbox).includes('관련된 내용이 아직 없습니다'));
});

test('an offer that may hold what was turned down is not among those taken together', () => {
  const offer = (id, unsure) => ({ id, itemId: 'REQ-1', fields: { details: [id] }, sources: [], ...(unsure ? { unsure } : {}) }), item = { id: 'REQ-1', kind: 'requirement', status: 'draft' };
  const { sandbox } = studioPage({ catalog: { types: [], requirementFields: [{ key: 'details', label: '세부내용', type: 'list' }] }, items: [item], proposals: [offer('PRP-1'), offer('PRP-2', 1), offer('PRP-3')] });
  const html = sandbox.proposalNotes(item);
  assert.deepEqual([html.includes('확인할 것을 뺀 2건 반영'), html.includes('data-ids="[&quot;PRP-1&quot;,&quot;PRP-3&quot;]"'), html.split('앞서 고르지 않은 내용이 섞여 있을 수 있습니다').length - 1], [true, true, 1]);
});

test('a document opens only with the screens as they are in the state it was written from', async () => {
  const state = (revision, name) => ({ revision, items: [{ id: 'ART-1', name }] }), asked = [], replies = [], file = revision => ({ revision, blocks: [{ screen: { item: 'ART-1' } }] });
  const { sandbox } = studioPage(state('r1', '옛 화면'), url => { asked.push(url); const next = replies.shift(); if (next instanceof Error) throw next; return next; });
  // Written after the page was last brought up to date: the page catches up and reads the document again.
  replies.push(file('r2'), state('r2', '새 화면'), file('r2'));
  const opened = await sandbox.openedDocument('/doc');
  assert.deepEqual([opened.file.revision, opened.screens.get('ART-1').name, asked], ['r2', '새 화면', ['/doc', '/api/studio', '/doc']]);
  vm.runInContext("view.items[0].name = '그 뒤 고친 화면';", sandbox);
  assert.equal(opened.screens.get('ART-1').name, '새 화면', 'what is on show does not change under the person reading it');
  // Neither a page that cannot be brought up to date nor a workspace that keeps moving opens with other screens than its own.
  replies.push(file('r3'), new Error('STOPPED'));
  await assert.rejects(sandbox.openedDocument('/doc'), /서버 응답을 읽지 못했습니다/);
  replies.length = 0; for (const at of [4, 5, 6, 7]) replies.push(file(`r${at}`), state(`r${at}-moved`, '화면'));
  await assert.rejects(sandbox.openedDocument('/doc'), /작업공간이 계속 바뀌고 있어/);
  replies.length = 0; replies.push({ revision: 'r9', blocks: [{ text: '글' }] });
  assert.equal((await sandbox.openedDocument('/doc')).screens.size, 0, 'a document without screens needs no more than itself');
});

test('a replaced word is watched across the workspace, and what a person decided to keep stays decided', async t => {
  const { act, run, engine, store } = await fixture(t);
  await act('source.save', rfp);
  let view = await run();
  assert.deepEqual(view.terms, []);
  view = await act('studio.term.save', { old: '예약 정보', now: '신청 정보', note: '' });
  const [term] = view.terms, entity = named(view, '예약', 'entity-def');
  assert.deepEqual([term.old, term.now, term.kept, term.uses.map(use => use.itemId)], ['예약 정보', '신청 정보', 0, [entity.id]]);
  for (const items of [undefined, [], [{ id: entity.id }], [{ id: entity.id, rev: entity.rev }, { id: entity.id, rev: entity.rev }]]) await assert.rejects(async () => act('studio.term.keep', { id: term.id, items }), { code: 'INVALID_REQUEST' });
  await assert.rejects(async () => act('studio.term.keep', { id: term.id, items: [{ id: entity.id, rev: entity.rev + 1 }] }), { code: 'STUDIO_ITEM_CONFLICT' });
  await assert.rejects(async () => engine.action(store.read().revision - 1, 'studio.term.remove', { id: term.id }), { code: 'WORKSPACE_REVISION_CONFLICT' });
  view = await act('studio.term.keep', { id: term.id, items: [{ id: entity.id, rev: entity.rev }] });
  assert.deepEqual([view.terms[0].kept, view.terms[0].uses], [1, []]);
  // A document read later that still uses the word is found without anyone searching again.
  await act('source.save', sourceOf('SRC-LATE', '합성 추가 문서', [clause('C-1', '[SFR:신청 이력 조회] 예약 정보를 1년 동안 조회한다.')]));
  view = await run();
  assert.deepEqual(view.terms[0].uses.map(use => use.itemId), [named(view, '신청 이력 조회').id]);
  view = await act('studio.term.remove', { id: term.id });
  assert.deepEqual([view.terms, 'terms' in store.read().metadata.studio], [[], false]);
});

test('an open conflict shows the dates written in the clauses of both sides', async t => {
  const [before, after] = ['2026-09-04 협의: 24시간 안에 결제한다.', '2026.10.26 결정: 48시간 안에 결제한다.'];
  const conflict = request => ({ decisions: request.data.candidates.map(entry => ({ ...mergeReply(request).decisions.find(decision => decision.k === entry.k), action: 'conflict', target: entry.near[0], field: 'details', existing: before, incoming: after, note: '기한이 다르다' })) });
  const { act, run } = await fixture(t, { overrides: { 'studio-merge': conflict } });
  // The document read first holds the later decision, which is why the order of reading decides nothing.
  await act('source.save', sourceOf('SRC-A', '합성 회의록', [clause('C-1', `[SFR:결제 기한] ${before}`)])); await run();
  await act('source.save', sourceOf('SRC-B', '합성 변경 대장', [clause('C-1', `[SFR:결제 기한] ${after}`)]));
  let view = await run();
  const issue = view.issues.find(entry => entry.kind === 'conflict');
  assert.deepEqual([issue.sources, issue.existingSources].map(list => list.map(source => [source.title, source.dates])), [[['합성 변경 대장', ['2026-10-26']]], [['합성 회의록', ['2026-09-04']]]]);
  view = await act('studio.issue', { id: issue.id, choice: 'keep' });
  assert.equal('existingSources' in view.issues.find(entry => entry.id === issue.id), false, 'a closed conflict carries no more than its record');
});
