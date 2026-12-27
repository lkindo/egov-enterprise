import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { documentReadingProfile } from './artifact-imports.mjs';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequirementsStore } from './store.mjs';
import { createRequirementsEngine, initialRequirementsMetadata, validateRequirementsMetadata } from './engine.mjs';
import { createEmptyBacklogPack, validateBacklogPack } from '../../scripts/export-deliverables-workspace.mjs';
import { AI_MODEL } from './ai-cli.mjs';
import { readDocument } from './document-reader.mjs';
import { context } from './test-fixtures/ai.mjs';
import { validatePrivateBacklog } from './private-validation.mjs';

function setup(t, documentReader) {
  const directory = mkdtempSync(join(tmpdir(), 'synthetic-ai-reading-import-'));
  const store = createRequirementsStore({ workspace: directory, initialBacklog: createEmptyBacklogPack(context), initialMetadata: initialRequirementsMetadata(context), validateBacklog: pack => { assert.equal(validatePrivateBacklog(pack).valid, true); }, validateMetadata: validateRequirementsMetadata });
  const engine = createRequirementsEngine({ store, contextProvider: async () => context, root: process.cwd(), documentReader });
  t.after(async () => { await engine.close(); store.close(); rmSync(directory, { recursive: true, force: true }); });
  return { engine, store, act: (name, payload) => engine.action(store.read().revision, name, payload) };
}
const upload = () => ({ requestId: randomUUID(), filename: 'source.custom', base64: Buffer.from('담당자는 본인 접수 목록을 조회한다.').toString('base64'), classification: 'internal', sourceType: 'interview', redacted: true, readWithAI: true, consent: true, model: AI_MODEL });
const successfulReader = (input, options) => readDocument(input, { ...options, prepare: async () => ({ format: 'txt', units: [{ id: 'U-1', locator: '본문', text: Buffer.from(input.bytes).toString(), attachment: null }], warningCodes: [] }), execute: async () => ({ output: { documentTypes: ['interview'], summary: '담당자의 접수 열람 업무와 본인 범위 정책을 설명한다.', blocks: [{ inputId: 'U-1', heading: '담당 범위', kind: 'paragraph', text: null, certainty: 'clear', note: '조회 책임과 범위가 명시되어 있다.' }], unreadable: [] } }) });

test('a cached original cannot bypass the active document-reading guard', async t => {
  let calls = 0, release;
  const app = setup(t, async (...args) => { if (++calls === 2) await new Promise(resolve => { release = resolve; }); return successfulReader(...args); });
  const first = upload(); await app.act('source.ingest', first); await app.engine.waitForImports();
  const sourceId = app.store.read().backlog.sources[0].id;
  await app.act('source.ingest', { ...upload(), filename: 'second.txt', base64: Buffer.from('빈 접수 목록은 빈 결과로 표시한다.').toString('base64') });
  try {
    await assert.rejects(app.act('source.reingest', { sourceId, requestId: randomUUID(), consent: true, sensitivityAcknowledged: true, model: AI_MODEL }), { code: 'FILE_BUSY' });
    assert.equal((await app.engine.state()).imports.reused, undefined);
  } finally {
    while (!release) await new Promise(resolve => setTimeout(resolve, 10)); release(); await app.engine.waitForImports();
  }
});

test('re-reading retains the last completed original notices until a newer reading succeeds', async t => {
  let calls = 0, release;
  const app = setup(t, async (...args) => { if (++calls === 2) await new Promise(resolve => { release = resolve; }); return successfulReader(...args); });
  await app.act('source.ingest', upload()); await app.engine.waitForImports();
  app.store.transact(app.store.read().revision, next => { next.metadata.imports[0].sensitivityWarnings = [{ kind: 'email-address', stage: 'input', count: 1, paths: ['project.metadata'] }]; });
  const source = app.store.read().backlog.sources[0]; await app.act('source.save', { ...source, classification: 'confidential' });
  await app.act('source.reingest', { sourceId: source.id, requestId: randomUUID(), consent: true, sensitivityAcknowledged: true, model: AI_MODEL });
  try {
    while (!release) await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok((await app.engine.state()).sensitivityWarnings.some(warning => warning.kind === 'email-address' && warning.stage === 'input'));
  } finally { release?.(); await app.engine.waitForImports(); }
  assert.equal((await app.engine.state()).sensitivityWarnings.some(warning => warning.kind === 'email-address' && warning.stage === 'input'), false);
});

test('a malformed cached reading cannot be reused through the duplicate upload shortcut', async t => {
  for (const route of ['source.reingest', 'source.ingest']) {
  let calls = 0;
  const app = setup(t, async (...args) => { calls++; return successfulReader(...args); });
  const input = upload(); await app.act('source.ingest', input); await app.engine.waitForImports();
  const saved = app.store.read().backlog.sources[0];
  const ref = app.store.writeArchive('ai', JSON.stringify({ invalid: true }));
  app.store.transact(app.store.read().revision, next => { next.metadata.imports[0].readingRef = ref; });
  await app.act(route, route === 'source.ingest' ? { ...input, requestId: randomUUID() } : { sourceId: saved.id, requestId: randomUUID(), consent: true, sensitivityAcknowledged: true, model: AI_MODEL });
  await app.engine.waitForImports();
  assert.equal(calls, 2);
  assert.equal((await app.engine.state()).imports.jobs.at(-1).status, 'ready');
  }
});

test('previous privacy prompts reuse literal native evidence but re-read visual transcriptions', async t => {
  for (const kind of ['native-text', 'ai-transcription']) {
    let calls = 0;
    const reader = kind === 'native-text' ? successfulReader : (input, options) => readDocument(input, { ...options, execute: async ({ request }) => ({ output: { documentTypes: ['other'], summary: '합성 시각 자료 판독', blocks: request.data.units.map(unit => ({ inputId: unit.id, heading: '합성 시각 자료', kind: 'paragraph', text: '담당자는 본인 접수 목록을 조회한다.', certainty: 'clear', note: '합성 판독' })), unreadable: [] } }) });
    const app = setup(t, (...args) => { calls++; return reader(...args); });
    const input = kind === 'native-text' ? upload() : { ...upload(), filename: 'receipt.png', base64: readFileSync(new URL('./test-fixtures/receipt.png', import.meta.url)).toString('base64') };
    await app.act('source.ingest', input); await app.engine.waitForImports();
    const before = app.store.read(), job = before.metadata.imports[0], record = JSON.parse(app.store.readArchive(job.readingRef));
    record.promptVersion = '2026-11-07.1';
    for (const prompt of record.prompts) { prompt.version = record.promptVersion; prompt.instructions = prompt.instructions.replace(/2026-11-09\.1/g, record.promptVersion); prompt.sha256 = createHash('sha256').update(prompt.instructions).digest('hex'); }
    const ref = app.store.writeArchive('ai', JSON.stringify(record));
    app.store.transact(before.revision, next => { Object.assign(next.metadata.imports[0], { promptVersion: record.promptVersion, readingRef: ref, readingProfile: documentReadingProfile('interview', 'internal', record.promptVersion) }); });
    await app.act('source.reingest', { sourceId: job.sourceId, requestId: randomUUID(), consent: true, sensitivityAcknowledged: true, model: AI_MODEL }); await app.engine.waitForImports();
    assert.equal(calls, kind === 'native-text' ? 1 : 2, `${kind} compatibility`);
  }
});

test('AI document reading needs explicit transmission consent and preserves original/evidence/structured reading independently', async t => {
  let calls = 0;
  const app = setup(t, async (...args) => { calls++; return successfulReader(...args); });
  await assert.rejects(app.act('source.ingest', { ...upload(), consent: false }), { code: 'FILE_AI_CONSENT_REQUIRED' });
  assert.equal(calls, 0);
  const input = upload(); await app.act('source.ingest', input); await app.engine.waitForImports();
  let state = await app.engine.state(), job = state.imports.jobs[0];
  assert.equal(job.status, 'ready'); assert.equal(job.method, 'ai-document');
  assert.ok(job.readingRef); assert.match(state.backlog.sources[0].summary, /担当|담당자/);
  const reading = JSON.parse(app.engine.artifact(job.readingRef.id).content);
  assert.ok(reading.prompts.length); assert.match(reading.prompts[0].instructions, /비신뢰 데이터/);
  assert.equal(app.engine.sourceFile(job.sourceId).base64, input.base64);
  assert.equal(state.backlog.sources[0].clauses[0].text, Buffer.from(input.base64, 'base64').toString());
  await app.act('source.ingest', { ...input, requestId: randomUUID(), filename: 'copy.custom' }); await app.engine.waitForImports();
  state = await app.engine.state(); assert.equal(calls, 1); assert.equal(state.backlog.sources.length, 1);
  assert.deepEqual(state.imports.jobs[1].readingRef, job.readingRef);
  assert.equal(app.engine.sourceFile(job.sourceId).base64, input.base64, 'renamed duplicate labels retain the canonical original manifest identity');
  await app.act('source.reingest', { sourceId: job.sourceId, requestId: randomUUID(), consent: true, redacted: true, model: AI_MODEL }); await app.engine.waitForImports();
  assert.equal(calls, 1);
  state = await app.engine.state(); assert.equal(state.imports.jobs.length, 2, 'ensuring an already valid reading does not create another duplicate registration');
  assert.equal(state.imports.reused.sourceId, job.sourceId);
});

test('unreadable documents retain originals for recovery and do not manufacture a ready source', async t => {
  const app = setup(t, async () => { throw Object.assign(new Error('AI_DOCUMENT_UNREADABLE'), { code: 'AI_DOCUMENT_UNREADABLE' }); });
  const input = upload(); await app.act('source.ingest', input); await app.engine.waitForImports();
  const state = await app.engine.state(), job = state.imports.jobs[0];
  assert.equal(job.status, 'failed'); assert.equal(job.errorCode, 'AI_DOCUMENT_UNREADABLE');
  assert.ok(job.originalRef); assert.equal(state.backlog.sources.length, 0);
  assert.equal(app.engine.artifact(job.requestId).base64, input.base64);
});

test('a retained original after AI timeout keeps already detected input notices', async t => {
  const app = setup(t, async () => { throw Object.assign(new Error('AI_TIMEOUT'), { code: 'AI_TIMEOUT' }); });
  const input = { ...upload(), filename: 'sensitive.txt', base64: Buffer.from('연락처 010-1234-5678로 회신한다.').toString('base64') };
  await app.act('source.ingest', input); await app.engine.waitForImports();
  const state = await app.engine.state(), job = state.imports.jobs.at(-1);
  assert.equal(job.status, 'failed'); assert.ok(job.originalRef);
  assert.ok(job.sensitivityWarnings.some(warning => warning.kind === 'mobile-phone'));
  assert.ok(state.sensitivityWarnings.some(warning => warning.kind === 'mobile-phone'));
  assert.doesNotMatch(JSON.stringify(state.sensitivityWarnings), /010-1234/);
});

test('sensitive original text is analyzed and archived privately with separate safe notices', async t => {
  const app = setup(t, successfulReader);
  const input = { ...upload(), redacted: undefined, sensitivityAcknowledged: true, filename: 'sensitive.txt', base64: Buffer.from('연락처 010-1234-5678로 회신한다.').toString('base64') };
  await assert.rejects(app.act('source.ingest', { ...input, sensitivityAcknowledged: false }), { code: 'FILE_REDACTION_REQUIRED' });
  await app.act('source.ingest', input); await app.engine.waitForImports();
  const state = await app.engine.state(), job = state.imports.jobs[0];
  assert.equal(job.status, 'ready');
  assert.equal(app.engine.sourceFile(job.sourceId).base64, input.base64);
  assert.match(state.backlog.sources[0].clauses[0].text, /010-1234-5678/);
  assert.ok(job.sensitivityWarnings.length); assert.ok(state.sensitivityWarnings.length);
  assert.doesNotMatch(JSON.stringify(job.sensitivityWarnings), /010-1234/);
});

test('manually changed evidence invalidates a reading cache and re-reading preserves its previous version for comparison', async t => {
  let calls = 0;
  const app = setup(t, async (...args) => { calls++; return successfulReader(...args); });
  const input = upload(); await app.act('source.ingest', input); await app.engine.waitForImports();
  let state = await app.engine.state(); const saved = state.backlog.sources[0];
  await app.act('source.save', { ...saved, clauses: [{ ...saved.clauses[0], text: '담당자는 사람이 수정한 접수 업무 근거를 확인한다.' }] });
  await app.act('source.ingest', { ...input, requestId: randomUUID() }); await app.engine.waitForImports();
  state = await app.engine.state();
  assert.equal(calls, 2); assert.equal(state.backlog.sources.length, 1);
  const job = state.imports.jobs.at(-1); assert.ok(job.previousSourceRef);
  assert.match(app.engine.artifact(job.previousSourceRef.id).content, /사람이 수정한/);
  assert.equal(state.backlog.sources[0].clauses[0].text, '담당자는 사람이 수정한 접수 업무 근거를 확인한다.');
  assert.equal(job.keptExistingClauses, true);
  assert.equal(JSON.parse(app.engine.artifact(job.readingRef.id).content).clauseInputs, undefined);
});

test('human exclusion and rationale on an unlinked local source survive AI re-reading', async t => {
  const app = setup(t, successfulReader), input = { ...upload(), filename: 'background.txt', readWithAI: false };
  await app.act('source.ingest', input); await app.engine.waitForImports();
  const saved = (await app.engine.state()).backlog.sources[0];
  const clauses = saved.clauses.map(clause => ({ ...clause, disposition: 'excluded', rationale: '사용자가 배경 자료로 제외했다.' }));
  await app.act('source.save', { ...saved, clauses });
  await app.act('source.reingest', { sourceId: saved.id, requestId: randomUUID(), consent: true, redacted: true, model: AI_MODEL }); await app.engine.waitForImports();
  const state = await app.engine.state(); assert.deepEqual(state.backlog.sources[0].clauses, clauses); assert.equal(state.imports.jobs.at(-1).keptExistingClauses, true);
});

test('legacy evidence without an edit fingerprint is retained while new AI clauses remain available', async t => {
  const app = setup(t, successfulReader), input = { ...upload(), filename: 'legacy.txt', readWithAI: false };
  await app.act('source.ingest', input); await app.engine.waitForImports();
  app.store.transact(app.store.read().revision, next => { delete next.metadata.imports.at(-1).sourceStateDigest; next.backlog.sources[0].clauses[0].text = '구형 자동 판독이 남긴 미검토 접수 업무 문장이다.'; });
  const saved = (await app.engine.state()).backlog.sources[0];
  await app.act('source.reingest', { sourceId: saved.id, requestId: randomUUID(), consent: true, redacted: true, model: AI_MODEL }); await app.engine.waitForImports();
  const state = await app.engine.state(), current = state.backlog.sources[0];
  assert.deepEqual(current.clauses.slice(0, saved.clauses.length), saved.clauses);
  assert.ok(current.clauses.some(clause => clause.id.startsWith('C-AI-')));
});

test('an identical ordered legacy transcription does not add another canonical copy', async t => {
  const app = setup(t, successfulReader), input = { ...upload(), filename: 'same-legacy.txt', readWithAI: false };
  await app.act('source.ingest', input); await app.engine.waitForImports();
  const saved = (await app.engine.state()).backlog.sources[0];
  app.store.transact(app.store.read().revision, next => { delete next.metadata.imports.at(-1).sourceStateDigest; });
  await app.act('source.reingest', { sourceId: saved.id, requestId: randomUUID(), consent: true, redacted: true, model: AI_MODEL }); await app.engine.waitForImports();
  assert.deepEqual((await app.engine.state()).backlog.sources[0].clauses, saved.clauses);
});

test('duplicate history cannot hide a human summary correction from evidence retention', async t => {
  const app = setup(t, successfulReader), input = upload();
  await app.act('source.ingest', input); await app.engine.waitForImports();
  await app.act('source.ingest', { ...input, requestId: randomUUID() }); await app.engine.waitForImports();
  const saved = (await app.engine.state()).backlog.sources[0];
  await app.act('source.save', { ...saved, sourceType: 'regulation', summary: '사람이 원본을 대조하여 보정한 업무 설명이다.' });
  await app.act('source.reingest', { sourceId: saved.id, requestId: randomUUID(), consent: true, redacted: true, model: AI_MODEL }); await app.engine.waitForImports();
  assert.equal((await app.engine.state()).backlog.sources[0].summary, '사람이 원본을 대조하여 보정한 업무 설명이다.');
});

test('unknown reader errors do not opt an original into recoverable archival', async t => {
  const app = setup(t, async () => { throw Object.assign(new Error('AI_READER_REFUSED'), { code: 'AI_READER_REFUSED' }); });
  await app.act('source.ingest', upload()); await app.engine.waitForImports();
  assert.equal((await app.engine.state()).imports.jobs[0].originalRef, undefined);
});

test('an untouched unlinked AI draft can be replaced after a reader-profile upgrade', async t => {
  let calls = 0;
  const app = setup(t, (input, options) => readDocument(input, { ...options,
    prepare: async () => ({ format: 'png', warningCodes: [], units: [{ id: 'U-1', locator: '1쪽', text: null, attachment: null }] }),
    execute: async () => ({ output: { documentTypes: ['other'], summary: '접수 처리기간에 관한 합성 판독이다.', blocks: [{ inputId: 'U-1', heading: '처리기간', kind: 'paragraph', text: ++calls === 1 ? '접수 처리기간은 3일이다.' : '접수 처리기간은 8일이다.', certainty: 'clear', note: '미검토 AI 초안' }], unreadable: [] } }),
  }));
  const input = { ...upload(), filename: 'receipt.png', base64: readFileSync(new URL('./test-fixtures/receipt.png', import.meta.url)).toString('base64') };
  await app.act('source.ingest', input); await app.engine.waitForImports(); const saved = (await app.engine.state()).backlog.sources[0];
  app.store.transact(app.store.read().revision, next => { next.metadata.imports[0].readingProfile = '0'.repeat(64); });
  await app.act('source.reingest', { sourceId: saved.id, requestId: randomUUID(), consent: true, redacted: true, model: AI_MODEL }); await app.engine.waitForImports();
  const state = await app.engine.state(); assert.equal(calls, 2); assert.equal(state.backlog.sources[0].clauses.length, 1); assert.match(state.backlog.sources[0].clauses[0].text, /8일/);
  assert.equal(state.imports.jobs.at(-1).keptExistingClauses, false);
});

test('sensitive AI reading output finishes without losing the original or blocking the source', async t => {
  const app = setup(t, (input, options) => readDocument(input, { ...options, execute: async ({ request }) => ({ output: { documentTypes: ['other'], summary: '연락처 010-1234-5678로 회신한다.', blocks: request.data.units.map(unit => ({ inputId: unit.id, heading: '합성 이미지', kind: 'paragraph', text: '담당자는 본인 접수 목록을 조회한다.', certainty: 'clear', note: '합성 판독' })), unreadable: [] } }) }));
  await app.act('source.ingest', { ...upload(), filename: 'receipt.png', base64: readFileSync(new URL('./test-fixtures/receipt.png', import.meta.url)).toString('base64') }); await app.engine.waitForImports();
  const state = await app.engine.state(); assert.equal(state.imports.jobs[0].status, 'ready'); assert.ok(state.imports.jobs[0].originalRef); assert.equal(state.backlog.sources.length, 1);
  assert.equal(state.imports.jobs[0].needsReview, false);
  assert.ok(state.imports.jobs[0].sensitivityWarnings.some(warning => warning.stage === 'reading'));
});

test('changing the document scenario invalidates an otherwise identical original reading cache', async t => {
  let calls = 0;
  const app = setup(t, async (...args) => { calls++; return successfulReader(...args); });
  await app.act('source.ingest', upload()); await app.engine.waitForImports();
  const saved = (await app.engine.state()).backlog.sources[0];
  await app.act('source.save', { ...saved, sourceType: 'regulation' });
  await app.act('source.reingest', { sourceId: saved.id, requestId: randomUUID(), consent: true, redacted: true, model: AI_MODEL }); await app.engine.waitForImports();
  assert.equal(calls, 2);
});

test('a human edit during AI re-reading makes that result stale instead of replacing the edited source', async t => {
  let entered, release, calls = 0;
  const started = new Promise(resolve => { entered = resolve; });
  const app = setup(t, async (...args) => { calls++; if (calls === 2) { entered(); await new Promise(resolve => { release = resolve; }); } const result = await successfulReader(...args); if (calls === 2) result.summary = '새로 생성한 AI 요약'; return result; });
  t.after(() => release?.());
  await app.act('source.ingest', upload()); await app.engine.waitForImports();
  const saved = (await app.engine.state()).backlog.sources[0];
  await app.act('source.save', { ...saved, sourceType: 'regulation' });
  await app.act('source.reingest', { sourceId: saved.id, requestId: randomUUID(), consent: true, redacted: true, model: AI_MODEL }); await started;
  await app.act('source.save', { ...(await app.engine.state()).backlog.sources[0], title: '사람이 변경한 제목' });
  release(); await app.engine.waitForImports();
  const state = await app.engine.state(); assert.equal(state.imports.jobs.at(-1).status, 'stale');
  assert.equal(state.backlog.sources[0].title, '사람이 변경한 제목'); assert.equal(state.backlog.sources[0].summary, saved.summary);
});

test('saving the project details while a document is being read keeps the reading', async t => {
  let entered, release;
  const started = new Promise(resolve => { entered = resolve; });
  const app = setup(t, async (...args) => { entered(); await new Promise(resolve => { release = resolve; }); return successfulReader(...args); });
  t.after(() => release?.());
  await app.act('source.ingest', upload()); await started;
  const project = { code: 'SYNTHETIC', name: '읽는 동안 입력한 사업 이름', institution: '', baselineProfile: '' };
  await app.act('project.save', project);
  release(); await app.engine.waitForImports();
  const state = await app.engine.state();
  assert.equal(state.imports.jobs.at(-1).status, 'ready');
  assert.equal(state.backlog.sources.length, 1);
  assert.deepEqual(state.backlog.project, project);
});

test('changing coverage disposition alone preserves the reusable original-reading evidence', async t => {
  let calls = 0;
  const app = setup(t, async (...args) => { calls++; return successfulReader(...args); });
  await app.act('source.ingest', upload()); await app.engine.waitForImports();
  const saved = (await app.engine.state()).backlog.sources[0];
  await app.act('source.save', { ...saved, clauses: saved.clauses.map(clause => ({ ...clause, disposition: 'excluded', rationale: '업무 배경으로 검토했다.' })) });
  await app.act('source.reingest', { sourceId: saved.id, requestId: randomUUID(), consent: true, redacted: true, model: AI_MODEL }); await app.engine.waitForImports();
  assert.equal(calls, 1);
});
