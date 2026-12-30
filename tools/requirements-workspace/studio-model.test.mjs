import assert from 'node:assert/strict';
import { test } from 'node:test';
import JSZip from 'jszip';
import { ARTIFACT_TYPES, FIELD_LIMITS, fieldConflicts, fieldGuide, fieldsOf, mergeFieldsAdditive, normalizeFields, overflowingFields } from './studio-catalog.mjs';
import { createIndex, similarity, tokens } from './studio-index.mjs';
import { flowPicture, treePicture, wrap } from './public/studio-diagram.mjs';
import { flowGraph, procedureGaps, procedureOf, waysOf } from './public/studio-flow.mjs';
import { columnWidths, excelFile, wordFile } from './studio-office.mjs';
import { cellNumbers, createRelations, holdsNumber, recordFinder, relatedItems } from './studio-relations.mjs';
import { STUDIO_LIMITS, acceptDrawing, baselineItem, addCandidate, applyTag, businessAreas, clauseMap, acceptProposals, confirmShown, contentHash, createItem, crossChecks, decideProposal, demoteProgramConflicts, failTag, groupQuestion, initialStudio, itemReady, keepProcedure, keepTermUses, leftOut, missingFields, recordBaseline, removeTerm, saveCover, saveTerm, termReport, openIssues, openVariants, partItems, renewSources, procedureState, raiseQuestions, pendingWork, questionGroup, resolveIssue, saveItem, saveWork, setItemStatus, setProcedure, settleCandidate, splitQuestion, stageTables, standsAlone, validateStudio, variantCurrent } from './studio-model.mjs';
import { buildDocument, clauseDates, day, describeEvidence, designsOf, documentFile, documentList } from './studio-render.mjs';
import { CHECKS, isNeeded, stepUnits, tableUse } from './studio-design.mjs';
import { CLAUSE_BATCH, REQUEST_LIMIT, batchClauses, classifyRequest, enrichRequest, extractRequest, fitted, groupRequest, mergeRequest, procedureRequest, readClassify, readEnrich, readExtract, readGroup, readMerge, readProcedure } from './studio-tasks.mjs';
import { numbered, outline } from './public/studio-drawing.mjs';
import { clause, seedDesign, sourceOf } from './test-fixtures/studio.mjs';

const NOW = '2026-11-13T00:00:00.000Z';
const backlog = { sources: [sourceOf('SRC-1', '합성 제안요청서', [clause('C-1', '시민은 시설을 예약한다.'), clause('C-2', '예약 정보를 관리한다.'), clause('C-3', '결제는 24시간 안에 한다.')])] };
const clauses = clauseMap(backlog);
const cite = (...ids) => ids.map(id => { const entry = clauses.get(`SRC-1/${id}`); return { s: entry.sourceId, c: entry.clauseId, h: entry.hash }; });
const requirement = (studio, name, details, evidence = cite('C-1'), category = 'SFR') => createItem(studio, { kind: 'requirement', name, fields: { category, definition: `${name}을 제공해야 한다.`, details }, evidence });
const candidate = (studio, name, details, evidence = cite('C-3')) => addCandidate(studio, { kind: 'requirement', name, fields: { category: 'SFR', definition: `${name}을 제공해야 한다.`, details }, evidence, questions: [] });

test('field values are normalised to the catalog and normalising twice changes nothing', () => {
  const long = `${'가나다라마 바사아자차. '.repeat(60)}끝`;
  const fields = normalizeFields('requirement', { category: 'XYZ', definition: `  정의   문장  `, details: [long, long, '', 7], outputs: '문자열', unknown: 'x', priority: '상' });
  assert.deepEqual([fields.category, fields.definition, fields.outputs, fields.priority, 'unknown' in fields], ['', '정의 문장', [], '상', false]);
  // A long entry is kept whole across entries; none of its text is cut away.
  assert.ok(fields.details.length > 1 && fields.details.every(entry => entry.length <= FIELD_LIMITS.listItem));
  assert.equal(fields.details.join(' ').replace(/\s+/g, ''), long.replace(/\s+/g, ''));
  assert.deepEqual(normalizeFields('requirement', fields), fields);
  const rows = normalizeFields('entity-def', { attributes: [{ name: '예약번호', type: '문자', extra: 1 }, { description: '이름 없는 행' }, { name: '예약번호', type: '문자' }, 'x'] });
  assert.deepEqual(rows.attributes, [{ name: '예약번호', description: '', type: '문자', required: '' }]);
  for (const type of ARTIFACT_TYPES) assert.deepEqual(normalizeFields(type.id, normalizeFields(type.id, {})), normalizeFields(type.id, {}));
});

test('a screen carries its official number, and a screen stored before the number existed stays as it was', () => {
  const old = { description: '예약을 받는다.', screenType: '', inputs: [], outputs: [], actions: [], process: '', roles: [] };
  assert.deepEqual([normalizeFields('screen-def', old), normalizeFields('screen-def', { ...old, code: ' ' })], [old, old]);
  // What a design adds for development is no part of what a document is read for, and an old row does not grow by it.
  assert.doesNotMatch(fieldGuide('screen-def'), /오류 문구|서버 처리|완료 조건/);
  assert.deepEqual(normalizeFields('screen-def', { ...old, inputs: [{ name: '이용일', type: '', required: '', note: '' }] }).inputs, [{ name: '이용일', type: '', required: '', note: '' }]);
  // The number goes to its own place whichever way it arrives, so the record stays in the shape it is stored in.
  const merged = mergeFieldsAdditive('screen-def', old, { code: 'SCR-RSV-001', description: '다른 설명' });
  assert.deepEqual([JSON.stringify(merged.fields), merged.changed], [JSON.stringify({ code: 'SCR-RSV-001', ...old }), ['code']]);
  assert.deepEqual([fieldConflicts('screen-def', old, merged.fields), fieldConflicts('screen-def', merged.fields, { code: 'SCR-RSV-002' })], [[], [{ field: 'code', existing: 'SCR-RSV-001', incoming: 'SCR-RSV-002' }]]);
  const studio = initialStudio(), item = createItem(studio, { kind: 'screen-def', name: '예약 신청', fields: { code: 'SCR-RSV-001', description: '예약을 받는다.' }, evidence: cite('C-1') });
  addCandidate(studio, { kind: 'screen-def', name: '예약 신청', fields: { code: 'SCR-RSV-002', description: '예약을 받는다.' }, evidence: cite('C-2'), questions: [] });
  settleCandidate(studio, studio.candidates[0].id, { action: 'same', target: item.id }, NOW);
  saveItem(studio, { id: item.id, name: item.name, fields: { ...item.fields, code: '' }, rev: item.rev });
  assert.ok(!('code' in item.fields));
  resolveIssue(studio, openVariants(studio, item.id)[0].id, { choice: 'adopt' });
  assert.deepEqual([item.fields.code, validateStudio(studio)], ['SCR-RSV-002', true]);
});

test('an additive merge fills empty text and adds entries, and never replaces what is there', () => {
  const current = normalizeFields('entity-def', { description: '사람이 쓴 설명', attributes: [{ name: '예약번호', type: '문자' }] });
  const merged = mergeFieldsAdditive('entity-def', current, { description: 'AI가 쓴 다른 설명', identifier: '예약번호', attributes: [{ name: '예약번호', type: '숫자' }, { name: '이용 일시' }] });
  assert.equal(merged.fields.description, '사람이 쓴 설명');
  assert.equal(merged.fields.identifier, '예약번호');
  assert.deepEqual(merged.fields.attributes.map(row => [row.name, row.type]), [['예약번호', '문자'], ['이용 일시', '']]);
  assert.deepEqual(merged.changed, ['identifier', 'attributes']);
  assert.deepEqual(merged.added, { identifier: '예약번호', attributes: [{ name: '이용 일시', description: '', type: '', required: '' }] });
  assert.deepEqual(mergeFieldsAdditive('entity-def', merged.fields, { attributes: [{ name: '이용 일시' }] }).changed, []);
});

test('lexical search matches Korean words through their particles and keeps unrelated text out', () => {
  assert.deepEqual(tokens('회원을 관리'), ['회원', '원을', '관리']);
  const index = createIndex([{ id: 'A', parts: [['회원 정보 관리', 3], ['회원의 이름과 연락처를 관리한다', 1]] }, { id: 'B', parts: [['결제 대사 배치', 3], ['전날 결제 내역을 비교한다', 1]] }]);
  assert.deepEqual(index.search([['회원을 관리한다', 1]]).map(hit => hit.id), ['A']);
  assert.deepEqual(index.search([['통계 화면', 1]]), []);
  assert.ok(similarity([['시설 예약', 1]], [['공공시설 예약 신청', 1]]) >= 0.5);
  assert.ok(similarity([['시설 예약', 1]], [['결제 대사', 1]]) < 0.1);
});

test('stored state must be canonical; a value normalisation would change is refused', () => {
  const studio = initialStudio();
  requirement(studio, '시설 예약', ['시설을 검색한다.']);
  assert.equal(validateStudio(structuredClone(studio)), true);
  assert.equal(validateStudio(undefined), true);
  const broken = [
    draft => { draft.extra = 1; },
    draft => { draft.enabled.push('not-a-type'); },
    draft => { draft.items[0].fields.definition += ' '; },
    draft => { draft.items[0].fields.details.push(''); },
    draft => { draft.items[0].evidence.push({ s: 'SRC-1', c: 'C-1' }); },
    draft => { draft.items.push(structuredClone(draft.items[0])); },
    draft => { draft.items[0].number = 'SFR-1'; },
    draft => { draft.items[0].status = 'approved'; },
    draft => { draft.tags['SRC-1/C-1'] = { h: 'short', r: 1, a: [], x: [] }; },
    draft => { draft.proposals.push({ id: 'PRP-0001', itemId: 'REQ-9999', fields: {}, evidence: [], createdAt: NOW }); },
  ];
  for (const mutate of broken) { const draft = structuredClone(studio); mutate(draft); assert.throws(() => validateStudio(draft), { code: 'STUDIO_STATE_INVALID' }, mutate.toString()); }
});

test('candidates never change a confirmed record, and a requirement number is issued once', () => {
  const studio = initialStudio();
  const booking = requirement(studio, '시설 예약', ['시설을 검색한다.']);
  assert.equal(setItemStatus(studio, booking.id, 'confirmed').number, 'SFR-001');
  // Same content from another clause: even the new source is not added to a confirmed record without a person.
  const confirmedRev = booking.rev;
  assert.equal(settleCandidate(studio, candidate(studio, '시설 예약', ['시설을 검색한다.']).id, { action: 'same', target: booking.id }, NOW).outcome, 'proposed');
  assert.deepEqual([booking.evidence.length, booking.rev, studio.proposals[0].fields.details, studio.proposals[0].evidence.length], [1, confirmedRev, [], 1]);
  // The same proposal is not filed twice, and a clause already cited proposes nothing.
  settleCandidate(studio, candidate(studio, '시설 예약', ['시설을 검색한다.']).id, { action: 'same', target: booking.id }, NOW);
  assert.equal(settleCandidate(studio, candidate(studio, '시설 예약', ['시설을 검색한다.'], cite('C-1')).id, { action: 'same', target: booking.id }, NOW).outcome, 'duplicate');
  assert.equal(studio.proposals.length, 1);
  decideProposal(studio, studio.proposals[0].id, true);
  assert.deepEqual([booking.evidence.length, booking.rev], [2, confirmedRev + 1]);
  // New content for a confirmed record waits as a proposal that holds only the additions.
  assert.equal(settleCandidate(studio, candidate(studio, '시설 예약', ['시설을 검색한다.', '30일 전부터 신청한다.']).id, { action: 'same', target: booking.id }, NOW).outcome, 'proposed');
  assert.deepEqual(booking.fields.details, ['시설을 검색한다.']);
  assert.deepEqual(studio.proposals[0].fields.details, ['30일 전부터 신청한다.']);
  // A draft is added to directly, unless the comparison saw only part of the text: then a person decides there too.
  const draft = requirement(studio, '초안 요구', ['처음 내용'], cite('C-2'));
  assert.equal(settleCandidate(studio, candidate(studio, '초안 요구', ['처음 내용', '부분 대조로 온 내용']).id, { action: 'same', target: draft.id, review: true }, NOW).outcome, 'proposed');
  assert.deepEqual(draft.fields.details, ['처음 내용']);
  decideProposal(studio, studio.proposals.at(-1).id, false);
  assert.equal(settleCandidate(studio, candidate(studio, '초안 요구', ['처음 내용', '온전히 대조한 내용']).id, { action: 'same', target: draft.id }, NOW).outcome, 'enriched');
  assert.deepEqual(draft.fields.details, ['처음 내용', '온전히 대조한 내용']);
  setItemStatus(studio, draft.id, 'retired');
  decideProposal(studio, studio.proposals[0].id, true);
  assert.deepEqual(booking.fields.details, ['시설을 검색한다.', '30일 전부터 신청한다.']);
  // A target that does not exist, is retired, or is of another kind is not merged into.
  setItemStatus(studio, booking.id, 'retired');
  const again = settleCandidate(studio, candidate(studio, '시설 예약', ['다시 들어온 내용']).id, { action: 'same', target: booking.id }, NOW);
  assert.deepEqual([again.outcome, again.item.id], ['added', 'REQ-0003']);
  // The retired number is not handed out again, and going back to draft keeps a number.
  assert.equal(setItemStatus(studio, again.item.id, 'confirmed').number, 'SFR-002');
  assert.equal(setItemStatus(studio, again.item.id, 'draft').number, 'SFR-002');
  assert.throws(() => saveItem(studio, { id: again.item.id, name: again.item.name, fields: { ...again.item.fields, category: 'PER' }, rev: again.item.rev }), { code: 'STUDIO_CATEGORY_LOCKED' });
  assert.throws(() => settleCandidate(studio, 'CND-99999', { action: 'new' }, NOW), { code: 'STUDIO_CANDIDATE_NOT_FOUND' });
  assert.equal(validateStudio(studio), true);
});

test('a status change checks the revision it is given, and a bulk confirmation confirms what was shown or nothing', () => {
  const studio = initialStudio();
  const booking = requirement(studio, '시설 예약', ['시설을 검색한다.']), payment = requirement(studio, '이용료 결제', ['승인 후 24시간 안에 결제한다.']), speed = requirement(studio, '응답 시간', ['3초 안에 응답한다.'], cite('C-1'), 'PER');
  const shown = [booking, payment].map(item => ({ id: item.id, rev: item.rev }));
  saveItem(studio, { id: payment.id, name: payment.name, fields: { ...payment.fields, details: ['승인 후 48시간 안에 결제한다.'] }, rev: payment.rev });
  assert.throws(() => setItemStatus(studio, payment.id, 'retired', shown[1].rev), { code: 'STUDIO_ITEM_CONFLICT' });
  const before = JSON.stringify(studio);
  // The first record is unchanged and ready, the second changed: neither is confirmed and no number is spent.
  assert.throws(() => confirmShown(studio, 'requirement', shown), { code: 'STUDIO_ITEM_CONFLICT' });
  for (const entry of [{ id: 'REQ-9999', rev: 1 }, { id: booking.id, rev: booking.rev + 1 }]) assert.throws(() => confirmShown(studio, 'requirement', [entry]), { code: 'STUDIO_ITEM_CONFLICT' });
  assert.throws(() => confirmShown(studio, 'entity-def', [shown[0]]), { code: 'STUDIO_ITEM_CONFLICT' });
  assert.equal(JSON.stringify(studio), before);
  assert.deepEqual(confirmShown(studio, 'requirement', [shown[0], { id: payment.id, rev: payment.rev }]).map(item => item.number), ['SFR-001', 'SFR-002']);
  // The ready draft that was not named is left as it is, and a confirmed record is not a draft to confirm again.
  assert.deepEqual([speed.status, speed.number], ['draft', undefined]);
  assert.throws(() => confirmShown(studio, 'requirement', [{ id: booking.id, rev: booking.rev }]), { code: 'STUDIO_ITEM_CONFLICT' });
  // Without a revision the change is the caller's own, as when the engine confirms what it has just checked.
  assert.equal(setItemStatus(studio, speed.id, 'confirmed').number, 'PER-001');
});

test('a conflict keeps both statements until a person decides, and blocks confirmation meanwhile', () => {
  const studio = initialStudio();
  const payment = requirement(studio, '이용료 결제', ['승인 후 24시간 안에 결제한다.'], cite('C-3'));
  const settle = decision => settleCandidate(studio, candidate(studio, '이용료 결제', ['승인 후 48시간 안에 결제한다.'], cite('C-2')).id, { action: 'conflict', target: payment.id, note: '기한이 다르다', incoming: '승인 후 48시간 안에 결제한다.', ...decision }, NOW);
  settle({ field: 'details', existing: '승인 후 24시간 안에 결제한다.' });
  // The same contradiction reported again is one issue, not two.
  settle({ field: 'details', existing: '승인 후 24시간 안에 결제한다.' });
  assert.equal(studio.issues.length, 1);
  // A quoted statement that is not in the record is not trusted as the thing to replace.
  settle({ field: 'details', existing: '기록에 없는 문장', note: '기한 표현이 다르다' });
  assert.deepEqual(studio.issues.map(issue => issue.existing), ['승인 후 24시간 안에 결제한다.', undefined]);
  assert.deepEqual(payment.fields.details, ['승인 후 24시간 안에 결제한다.']);
  assert.equal(itemReady(studio, payment), false);
  assert.throws(() => setItemStatus(studio, payment.id, 'confirmed'), { code: 'STUDIO_NOT_READY' });
  assert.throws(() => resolveIssue(studio, studio.issues[0].id, { choice: 'maybe' }), { code: 'STUDIO_CHOICE_INVALID' });
  resolveIssue(studio, studio.issues[0].id, { choice: 'adopt' });
  assert.deepEqual(payment.fields.details, ['승인 후 48시간 안에 결제한다.']);
  resolveIssue(studio, studio.issues[1].id, { choice: 'keep', note: '회의 결정' });
  assert.deepEqual([payment.fields.details, studio.issues[1].resolution], [['승인 후 48시간 안에 결제한다.'], '기존 내용 유지 — 회의 결정']);
  assert.equal(setItemStatus(studio, payment.id, 'confirmed').number, 'SFR-001');
  // A conflict can never move a numbered requirement to another class, and the store refuses a number that does not match its class.
  settle({ field: 'category', existing: 'SFR', incoming: 'PER' });
  assert.equal(studio.issues.at(-1).field, undefined);
  resolveIssue(studio, studio.issues.at(-1).id, { choice: 'adopt' });
  assert.deepEqual([payment.number, payment.fields.category], ['SFR-001', 'SFR']);
  assert.equal(validateStudio(studio), true);
  const forged = structuredClone(studio); forged.items[0].fields.category = 'PER';
  assert.throws(() => validateStudio(forged), { code: 'STUDIO_STATE_INVALID' });
});

test('values that differ are kept as notes that do not block confirmation; additions that do not fit and oversize input are surfaced, never dropped', () => {
  const studio = initialStudio();
  const entity = createItem(studio, { kind: 'entity-def', name: '예약', fields: { description: '예약 건', identifier: '예약번호', attributes: [{ name: '예약번호', type: '문자' }, { name: '이용 일시', type: '일시' }] }, evidence: cite('C-2') });
  const incoming = { description: '다르게 쓴 예약 설명', identifier: '예약ID', attributes: [{ name: '예약번호', type: '숫자' }, { name: '이용 일시', type: '일시' }, { name: '이용 목적' }] };
  // Narrative text never counts as a disagreement; a short value and a table cell do.
  assert.deepEqual(fieldConflicts('entity-def', entity.fields, incoming).map(conflict => [conflict.field, conflict.existing, conflict.incoming]), [['identifier', '예약번호', '예약ID'], ['attributes', '예약번호 / 문자', '예약번호 / 숫자']]);
  const added = addCandidate(studio, { kind: 'entity-def', name: '예약', fields: incoming, evidence: cite('C-3'), questions: [] });
  const result = settleCandidate(studio, added.id, { action: 'same', target: entity.id }, NOW);
  assert.deepEqual([result.outcome, result.conflicts, result.variants, entity.fields.identifier, entity.fields.attributes.map(row => [row.name, row.type])], ['enriched', 0, 2, '예약번호', [['예약번호', '문자'], ['이용 일시', '일시'], ['이용 목적', '']]]);
  // The program cannot tell another wording from a contradiction, so what it found is a note: the record can still be confirmed.
  assert.deepEqual(studio.issues.map(issue => [issue.kind, issue.field, issue.open]), [['variant', 'identifier', 1], ['variant', 'attributes', 1]]);
  assert.deepEqual([itemReady(studio, entity), openVariants(studio, entity.id).length], [true, 2]);
  // Adopting a row note replaces that row only.
  resolveIssue(studio, studio.issues.find(issue => issue.field === 'attributes').id, { choice: 'adopt' });
  resolveIssue(studio, studio.issues.find(issue => issue.field === 'identifier').id, { choice: 'adopt' });
  assert.deepEqual([entity.fields.identifier, entity.fields.attributes.map(row => [row.name, row.type])], ['예약ID', [['예약번호', '숫자'], ['이용 일시', '일시'], ['이용 목적', '']]]);
  // A list that is full cannot take more: the rest is kept in an issue with the candidate's content.
  const full = requirement(studio, '가득 찬 요구', Array.from({ length: FIELD_LIMITS.listItems }, (unused, index) => `조건 ${index}`));
  const overflow = settleCandidate(studio, candidate(studio, '가득 찬 요구', ['넘치는 새 조건']).id, { action: 'same', target: full.id }, NOW);
  assert.deepEqual([overflow.outcome, overflow.conflicts, full.fields.details.length], ['duplicate', 1, FIELD_LIMITS.listItems]);
  assert.deepEqual(studio.issues.at(-1).fields.details, ['넘치는 새 조건']);
  assert.equal(itemReady(studio, full), false);
  // What the model judged a contradiction still blocks, and a field keeps only a few notes however many documents word it differently.
  const worded = createItem(studio, { kind: 'entity-def', name: '시설', fields: { description: '시설 정보', identifier: '시설번호', attributes: [{ name: '시설번호' }] }, evidence: cite('C-2') });
  const reword = identifier => settleCandidate(studio, addCandidate(studio, { kind: 'entity-def', name: '시설', fields: { identifier }, evidence: cite('C-3'), questions: [] }).id, { action: 'same', target: worded.id }, NOW).variants;
  assert.deepEqual(['시설 번호 값', '시설ID', '시설ID', '시설코드', '시설 키', '시설 식별번호'].map(reword), [1, 1, 0, 1, 0, 0]);
  assert.equal(openVariants(studio, worded.id).length, STUDIO_LIMITS.variants);
  // Closing one makes room for the next difference.
  resolveIssue(studio, openVariants(studio, worded.id)[0].id, { choice: 'keep' });
  assert.deepEqual([reword('시설 키'), worded.fields.identifier, itemReady(studio, worded)], [1, '시설번호', true]);
  // Taking one wording and then another changes the value both times: a note is about the field, not about the text it held when the note was written.
  const [one, two] = openVariants(studio, worded.id);
  resolveIssue(studio, one.id, { choice: 'adopt' });
  assert.deepEqual([worded.fields.identifier, two.existing, variantCurrent(studio, two)], ['시설ID', '시설번호', '시설ID']);
  resolveIssue(studio, two.id, { choice: 'adopt' });
  assert.deepEqual([worded.fields.identifier, two.resolution], ['시설코드', '다른 문서의 내용을 반영']);
  // What a person types is saved whole or refused.
  const tooLong = { category: 'SFR', definition: '가'.repeat(FIELD_LIMITS.text + 1), details: ['x'] };
  assert.deepEqual(overflowingFields('requirement', tooLong), ['definition']);
  assert.deepEqual(overflowingFields('requirement', { details: Array.from({ length: FIELD_LIMITS.listItems + 1 }, (unused, index) => `줄 ${index}`) }), ['details']);
  assert.deepEqual(overflowingFields('entity-def', { attributes: [{ name: '속성', description: '나'.repeat(FIELD_LIMITS.cell + 1) }] }), ['attributes']);
  assert.throws(() => saveItem(studio, { kind: 'requirement', name: '긴 요구', fields: tooLong }), { code: 'STUDIO_FIELD_TOO_LONG' });
  assert.throws(() => saveItem(studio, { id: full.id, name: '나'.repeat(121), fields: full.fields, rev: full.rev }), { code: 'STUDIO_FIELD_TOO_LONG' });
  // A model candidate that is too large is kept in part with a question that says so, so it cannot be confirmed unseen.
  const cut = addCandidate(studio, { kind: 'requirement', name: '큰 후보', fields: tooLong, evidence: cite('C-1'), questions: ['문서의 질문'] });
  assert.deepEqual([cut.questions.length, /길이 한도를 넘어/.test(cut.questions[0]), cut.questions[1]], [2, true, '문서의 질문']);
  assert.equal(validateStudio(studio), true);
});

test('a proposal or a new-document choice that can no longer be applied whole changes nothing and stays open', () => {
  const studio = initialStudio();
  const refuses = (decide, why, code = 'STUDIO_FIELD_NO_ROOM') => {
    const before = JSON.stringify(studio);
    assert.throws(decide, { code }, why);
    assert.equal(JSON.stringify(studio), before, `${why}: records, proposals, issues, sources and revisions stay as they were`);
  };
  // Two proposals for the last free line of a list: the first takes it, the second waits for a person.
  const booking = requirement(studio, '시설 예약', Array.from({ length: FIELD_LIMITS.listItems - 1 }, (unused, index) => `조건 ${index}`));
  setItemStatus(studio, booking.id, 'confirmed');
  for (const line of ['첫째 새 조건', '둘째 새 조건']) assert.equal(settleCandidate(studio, candidate(studio, '시설 예약', [line]).id, { action: 'same', target: booking.id }, NOW).outcome, 'proposed');
  const [first, second] = studio.proposals.map(proposal => proposal.id);
  decideProposal(studio, first, true);
  assert.equal(booking.fields.details.length, FIELD_LIMITS.listItems);
  refuses(() => decideProposal(studio, second, true), 'the list is full');
  assert.deepEqual(studio.proposals.map(proposal => proposal.id), [second]);
  saveItem(studio, { id: booking.id, name: booking.name, fields: { ...booking.fields, details: booking.fields.details.slice(1) }, rev: booking.rev });
  decideProposal(studio, second, true);
  assert.deepEqual([booking.fields.details.at(-1), studio.proposals.length], ['둘째 새 조건', 0]);

  // Together, the ones that fit are applied and the one that does not stays; when none fits, nothing changes.
  const several = requirement(studio, '묶음 반영', Array.from({ length: FIELD_LIMITS.listItems - 2 }, (unused, index) => `조건 ${index}`));
  setItemStatus(studio, several.id, 'confirmed');
  for (const lines of [['가'], ['나', '다'], ['라']]) settleCandidate(studio, candidate(studio, '묶음 반영', lines).id, { action: 'same', target: several.id }, NOW);
  const offers = studio.proposals.filter(proposal => proposal.itemId === several.id).map(proposal => proposal.id);
  refuses(() => acceptProposals(studio, booking.id, offers), 'proposals of another record', 'STUDIO_ITEM_CONFLICT');
  assert.equal(acceptProposals(studio, several.id, offers), 2);
  assert.deepEqual([several.fields.details.slice(-2), studio.proposals.map(proposal => proposal.id)], [['가', '라'], [offers[1]]]);
  refuses(() => acceptProposals(studio, several.id, [offers[1]]), 'none of them fits');
  refuses(() => acceptProposals(studio, several.id, offers), 'one of them is gone', 'STUDIO_ITEM_CONFLICT');
  decideProposal(studio, offers[1], false);

  // A text the proposal would fill was written by a person since.
  const blank = createItem(studio, { kind: 'requirement', name: '정의 없는 요구', fields: { category: 'SFR', details: ['처음 내용'] }, evidence: cite('C-2') });
  settleCandidate(studio, candidate(studio, '정의 없는 요구', ['처음 내용']).id, { action: 'same', target: blank.id, review: true }, NOW);
  assert.equal(studio.proposals.at(-1).fields.definition, '정의 없는 요구을 제공해야 한다.');
  saveItem(studio, { id: blank.id, name: blank.name, fields: { ...blank.fields, definition: '사람이 쓴 정의' }, rev: blank.rev });
  refuses(() => decideProposal(studio, studio.proposals.at(-1).id, true), 'the text was filled since');
  decideProposal(studio, studio.proposals.at(-1).id, false);
  assert.deepEqual([blank.fields.definition, studio.proposals.length], ['사람이 쓴 정의', 0]);

  // What the proposal adds is already there word for word: nothing is lost, so it applies.
  settleCandidate(studio, candidate(studio, '정의 없는 요구', ['처음 내용', '같은 문장']).id, { action: 'same', target: blank.id, review: true }, NOW);
  saveItem(studio, { id: blank.id, name: blank.name, fields: { ...blank.fields, details: [...blank.fields.details, '같은 문장'] }, rev: blank.rev });
  decideProposal(studio, studio.proposals.at(-1).id, true);
  assert.deepEqual([blank.fields.details, studio.proposals.length], [['처음 내용', '같은 문장'], 0]);

  // A row of the same name that now says something else.
  const entity = createItem(studio, { kind: 'entity-def', name: '예약', fields: { description: '예약 건', identifier: '예약번호', attributes: [{ name: '예약번호', type: '문자' }] }, evidence: cite('C-2') });
  settleCandidate(studio, addCandidate(studio, { kind: 'entity-def', name: '예약', fields: { attributes: [{ name: '이용 목적', type: '문자' }] }, evidence: cite('C-3'), questions: [] }).id, { action: 'same', target: entity.id, review: true }, NOW);
  saveItem(studio, { id: entity.id, name: entity.name, fields: { ...entity.fields, attributes: [...entity.fields.attributes, { name: '이용 목적', type: '숫자' }] }, rev: entity.rev });
  refuses(() => decideProposal(studio, studio.proposals.at(-1).id, true), 'the row of that name differs');

  // A row of the same name that says more, in a cell the proposal leaves empty: nothing the proposal offers is lost, so it applies.
  const hall = createItem(studio, { kind: 'entity-def', name: '대관', fields: { description: '대관 건', identifier: '대관번호', attributes: [{ name: '대관번호', type: '문자' }] }, evidence: cite('C-2') });
  settleCandidate(studio, addCandidate(studio, { kind: 'entity-def', name: '대관', fields: { attributes: [{ name: '이용 목적', type: '문자' }, { name: '이용 인원', type: '숫자' }] }, evidence: cite('C-3'), questions: [] }).id, { action: 'same', target: hall.id, review: true }, NOW);
  const offered = studio.proposals.at(-1).id;
  saveItem(studio, { id: hall.id, name: hall.name, fields: { ...hall.fields, attributes: [...hall.fields.attributes, { name: '이용 목적', type: '문자', description: '신청 사유' }] }, rev: hall.rev });
  decideProposal(studio, offered, true);
  assert.deepEqual(hall.fields.attributes.map(row => [row.name, row.description, row.type]), [['대관번호', '', '문자'], ['이용 목적', '신청 사유', '문자'], ['이용 인원', '', '숫자']]);
  assert.deepEqual([hall.evidence.map(entry => entry.c), studio.proposals.some(proposal => proposal.id === offered)], [['C-2', 'C-3'], false]);

  // Two proposed rows of one name with room left for one: the row that fits says more and covers the other, so nothing
  // is lost and it applies. In the other order the row that fits says less and the description would be lost.
  const roomForOne = (name, attributes) => {
    const record = createItem(studio, { kind: 'entity-def', name, fields: { description: `${name} 건`, identifier: '번호', attributes: Array.from({ length: FIELD_LIMITS.rows - 2 }, (unused, index) => ({ name: `속성 ${index}` })) }, evidence: cite('C-2') });
    settleCandidate(studio, addCandidate(studio, { kind: 'entity-def', name, fields: { attributes }, evidence: cite('C-3'), questions: [] }).id, { action: 'same', target: record.id, review: true }, NOW);
    saveItem(studio, { id: record.id, name, fields: { ...record.fields, attributes: [...record.fields.attributes, { name: '사람이 더한 속성' }] }, rev: record.rev });
    return [record, studio.proposals.at(-1).id];
  };
  const [covered, coveredProposal] = roomForOne('강당', [{ name: '이용 목적', type: '문자', description: '신청 사유' }, { name: '이용 목적', type: '문자' }]);
  decideProposal(studio, coveredProposal, true);
  assert.deepEqual([covered.fields.attributes.length, covered.fields.attributes.at(-1)], [FIELD_LIMITS.rows, { name: '이용 목적', description: '신청 사유', type: '문자', required: '' }]);
  const [, lostProposal] = roomForOne('회의실', [{ name: '이용 목적', type: '문자' }, { name: '이용 목적', type: '문자', description: '신청 사유' }]);
  refuses(() => decideProposal(studio, lostProposal, true), 'the row that fits leaves the description out');

  // Two rows of the name each hold part of what the proposed row says, and neither holds all of it.
  const gym = createItem(studio, { kind: 'entity-def', name: '체육관', fields: { description: '체육관 건', identifier: '번호', attributes: [{ name: '번호', type: '문자' }] }, evidence: cite('C-2') });
  settleCandidate(studio, addCandidate(studio, { kind: 'entity-def', name: '체육관', fields: { attributes: [{ name: '이용 목적', type: '문자', description: '신청 사유' }] }, evidence: cite('C-3'), questions: [] }).id, { action: 'same', target: gym.id, review: true }, NOW);
  saveItem(studio, { id: gym.id, name: gym.name, fields: { ...gym.fields, attributes: [...gym.fields.attributes, { name: '이용 목적', type: '문자' }, { name: '이용 목적', description: '신청 사유' }] }, rev: gym.rev });
  refuses(() => decideProposal(studio, studio.proposals.at(-1).id, true), 'no row of that name holds the whole proposed row');

  // Taking a table row from a new document into a full table.
  const table = createItem(studio, { kind: 'entity-def', name: '시설', fields: { description: '시설 정보', identifier: '시설번호', attributes: Array.from({ length: FIELD_LIMITS.rows }, (unused, index) => ({ name: `속성 ${index}` })) }, evidence: cite('C-2') });
  studio.issues.push({ id: 'ISS-9001', kind: 'variant', itemId: table.id, text: '‘속성’ 값이 문서마다 다릅니다.', field: 'attributes', existing: '속성 0', incoming: '새 속성', fields: normalizeFields('entity-def', { attributes: [{ name: '새 속성', type: '문자' }] }), evidence: cite('C-3'), open: 1, createdAt: NOW });
  refuses(() => resolveIssue(studio, 'ISS-9001', { choice: 'adopt' }), 'the table is full');

  // Adding what did not fit, while the list is still full.
  const full = requirement(studio, '가득 찬 요구', Array.from({ length: FIELD_LIMITS.listItems }, (unused, index) => `조건 ${index}`));
  settleCandidate(studio, candidate(studio, '가득 찬 요구', ['넘치는 새 조건']).id, { action: 'same', target: full.id }, NOW);
  const overflow = studio.issues.at(-1);
  refuses(() => resolveIssue(studio, overflow.id, { choice: 'adopt' }), 'the list is still full');
  saveItem(studio, { id: full.id, name: full.name, fields: { ...full.fields, details: full.fields.details.slice(1) }, rev: full.rev });
  resolveIssue(studio, overflow.id, { choice: 'adopt' });
  assert.deepEqual([full.fields.details.at(-1), overflow.open], ['넘치는 새 조건', 0]);
  assert.equal(validateStudio(studio), true);
});

test('conflicts an earlier version raised by itself become notes, a model conflict stays even in the same words, and a full store stops questions but not notes', () => {
  const studio = initialStudio();
  const entity = createItem(studio, { kind: 'entity-def', name: '예약', fields: { description: '예약 건', identifier: '예약번호', attributes: [{ name: '예약번호', type: '문자' }] }, evidence: cite('C-2') });
  const issue = (id, text, extra = {}) => ({ id, kind: 'conflict', itemId: entity.id, text, ...extra, evidence: cite('C-3'), open: 1, createdAt: NOW });
  const words = '‘식별자’ 값이 문서마다 다릅니다.', rowWords = '‘속성’ 값이 문서마다 다릅니다.', row = { existing: '예약번호 / 문자', incoming: '예약번호 / 숫자' };
  studio.issues.push(
    // What the earlier version stored for a short value, and for a table row: nothing else, or that one row.
    issue('ISS-0001', words, { field: 'identifier', existing: '예약번호', incoming: '예약ID' }),
    issue('ISS-0002', rowWords, { field: 'attributes', ...row, fields: normalizeFields('entity-def', { attributes: [{ name: '예약번호', type: '숫자' }] }) }),
    // What the model judged: it carries the candidate's content, whatever words its note uses.
    issue('ISS-0003', words, { field: 'identifier', existing: '예약번호', incoming: '접수번호', fields: normalizeFields('entity-def', { identifier: '접수번호' }) }),
    issue('ISS-0004', rowWords, { field: 'attributes', ...row, fields: normalizeFields('entity-def', { description: '다른 설명', attributes: [{ name: '예약번호', type: '숫자' }] }) }),
    issue('ISS-0005', '식별 방법이 서로 다르다.', { field: 'identifier', existing: '예약번호', incoming: '접수번호' }), issue('ISS-0006', words));
  studio.seq.ISS = 6;
  assert.equal(demoteProgramConflicts(studio), 2);
  assert.deepEqual(studio.issues.map(entry => entry.kind), ['variant', 'variant', 'conflict', 'conflict', 'conflict', 'conflict']);
  assert.equal(demoteProgramConflicts(studio), 0);
  assert.equal(variantCurrent(studio, studio.issues[1]), '예약번호 / 문자');
  // A question in the words of a note is still a question: the note does not stand in for it.
  assert.equal(raiseQuestions(studio, entity, [words], [], NOW), 1);
  assert.equal(raiseQuestions(studio, entity, [words], [], NOW), 0);
  // The model's conflicts and the question still have to be decided before the record can be confirmed.
  assert.equal(itemReady(studio, entity), false);
  for (const entry of studio.issues.slice(2, 6)) resolveIssue(studio, entry.id, { choice: 'keep' });
  assert.equal(itemReady(studio, entity), false);
  resolveIssue(studio, studio.issues[6].id, { choice: 'dismiss' });
  assert.equal(itemReady(studio, entity), true);
  // A full store: a note is not taken and nothing stops; a question has to be kept, so the run stops and names the limit.
  studio.issues.push(...Array.from({ length: STUDIO_LIMITS.issues - studio.issues.length }, (unused, index) => ({ id: `ISS-${index + 1000}`, kind: 'question', itemId: entity.id, text: `닫힌 질문 ${index}`, evidence: [], open: 0, createdAt: NOW })));
  const settled = settleCandidate(studio, addCandidate(studio, { kind: 'entity-def', name: '예약', fields: { identifier: '예약 키' }, evidence: cite('C-1'), questions: [] }).id, { action: 'same', target: entity.id }, NOW);
  assert.deepEqual([settled.outcome, settled.variants, studio.issues.length], ['duplicate', 0, STUDIO_LIMITS.issues]);
  assert.throws(() => raiseQuestions(studio, entity, ['새 질문'], [], NOW), { code: 'STUDIO_ISSUE_CAPACITY' });
  assert.equal(validateStudio(studio), true);
});

test('questions that ask the same thing are one decision: grouped only under a question that leads, answered once for every record, and split by a person', () => {
  const studio = initialStudio();
  const booking = requirement(studio, '시설 예약 신청', ['시민은 시설을 예약한다.']), payment = requirement(studio, '이용료 결제', ['결제는 24시간 안에 한다.'], cite('C-3'));
  const entity = createItem(studio, { kind: 'entity-def', name: '결제', fields: { description: '결제 정보' }, evidence: cite('C-2') });
  const asked = '결제 수단이 정해지지 않았습니다. 어떻게 정합니까?';
  raiseQuestions(studio, booking, [asked, '예약 가능 기간은 얼마입니까?', '결제 수단은 언제 확정합니까?'], cite('C-1'), NOW);
  raiseQuestions(studio, payment, ['결제 수단은 무엇으로 합니까?'], cite('C-3'), NOW);
  raiseQuestions(studio, entity, [asked], cite('C-2'), NOW);
  const [first, period, when, second, third] = studio.issues, topics = () => studio.issues.map(issue => issue.topic);
  // Nothing has been compared yet: every question waits and stands for itself.
  assert.deepEqual([pendingWork(studio, backlog).questions, questionGroup(studio, first).length], [5, 1]);
  assert.equal(groupQuestion(studio, second.id, first.id), false, 'the earlier question has not been compared itself, so it leads nothing yet');
  assert.equal(groupQuestion(studio, first.id), true);
  assert.equal(groupQuestion(studio, period.id), true);
  assert.equal(groupQuestion(studio, second.id, first.id), true);
  assert.equal(groupQuestion(studio, third.id, second.id), false, 'a question that repeats another leads nothing');
  assert.equal(groupQuestion(studio, third.id, first.id), true);
  assert.equal(groupQuestion(studio, third.id, period.id), false, 'a question is grouped once');
  assert.equal(groupQuestion(studio, when.id, first.id), true);
  assert.deepEqual(topics(), [first.id, period.id, first.id, first.id, first.id]);
  assert.deepEqual([pendingWork(studio, backlog).questions, questionGroup(studio, third).length, validateStudio(studio)], [0, 4, true]);
  // Grouping changes nothing about what blocks confirmation.
  assert.deepEqual([booking, payment, entity].map(item => openIssues(studio, item.id).length), [3, 1, 1]);

  // A person finds that the one that leads asks something else: it leaves and the earliest of the rest leads.
  splitQuestion(studio, first.id);
  assert.deepEqual(topics(), [first.id, period.id, when.id, when.id, when.id]);
  assert.throws(() => splitQuestion(studio, first.id), { code: 'STUDIO_ISSUE_NOT_GROUPED' });
  splitQuestion(studio, when.id);
  assert.deepEqual([topics(), validateStudio(studio)], [[first.id, period.id, when.id, second.id, second.id], true]);

  // Several questions close only for a person who was shown exactly them: no list, a list that misses one or names another closes nothing.
  const pair = [second.id, third.id];
  for (const group of [undefined, [third.id], [third.id, second.id, first.id], 'all']) assert.throws(() => resolveIssue(studio, third.id, { note: '카드로 한다.', group }), { code: 'STUDIO_GROUP_CHANGED' });
  assert.throws(() => resolveIssue(studio, first.id, { note: '카드로 한다.', group: [first.id, second.id] }), { code: 'STUDIO_GROUP_CHANGED' }, 'a question on its own is not closed with a list that names more');
  // An answer without words closes nothing; an answer closes the whole group and is written to each record it is attached to.
  assert.throws(() => resolveIssue(studio, third.id, { note: '  ', group: pair }), { code: 'STUDIO_ANSWER_REQUIRED' });
  assert.deepEqual([studio.issues.every(issue => issue.open === 1), payment.fields.details], [true, ['결제는 24시간 안에 한다.']]);
  resolveIssue(studio, third.id, { note: '카드와 계좌이체로 한다.', group: [third.id, second.id] });
  assert.deepEqual(studio.issues.map(issue => [issue.open, issue.resolution]), [[1, undefined], [1, undefined], [1, undefined], [0, '카드와 계좌이체로 한다.'], [0, '카드와 계좌이체로 한다.']]);
  assert.deepEqual([payment.fields.details, entity.note, booking.fields.details], [['결제는 24시간 안에 한다.', '카드와 계좌이체로 한다.'], '카드와 계좌이체로 한다.', ['시민은 시설을 예약한다.']]);
  assert.equal(openIssues(studio, payment.id).length, 0);
  // Two questions of one group on the same record: the answer is written to it once.
  assert.equal(groupQuestion(studio, raiseQuestions(studio, booking, ['결제 수단 확정 시점은 언제입니까?'], cite('C-1'), NOW) && studio.issues.at(-1).id, when.id), true);
  const revision = booking.rev;
  resolveIssue(studio, when.id, { note: '착수 보고 때 확정한다.', group: [when.id, studio.issues.at(-1).id] });
  assert.deepEqual([booking.fields.details, booking.rev], [['시민은 시설을 예약한다.', '착수 보고 때 확정한다.'], revision + 1]);
  // Closing without an answer closes the group and leaves the records as they are.
  assert.equal(groupQuestion(studio, raiseQuestions(studio, payment, ['예약 가능 기간은 며칠입니까?'], cite('C-3'), NOW) && studio.issues.at(-1).id, period.id), true);
  const before = JSON.stringify([booking.fields, payment.fields]);
  resolveIssue(studio, period.id, { choice: 'dismiss', group: [period.id, studio.issues.at(-1).id] });
  assert.deepEqual([studio.issues.filter(issue => issue.open).map(issue => issue.id), JSON.stringify([booking.fields, payment.fields]) === before], [[first.id], true]);
  assert.equal(studio.issues.at(-1).resolution, '답하지 않고 닫음');

  // A question about one record's own content is never compared: it is born leading itself, and a notice of cut content stands alone.
  raiseQuestions(studio, entity, ['식별자를 알려 주세요.'], [], NOW, true);
  assert.deepEqual([studio.issues.at(-1).topic === studio.issues.at(-1).id, pendingWork(studio, backlog).questions], [true, 0]);
  const cut = addCandidate(studio, { kind: 'requirement', name: '긴 요구', fields: { category: 'SFR', definition: '가'.repeat(FIELD_LIMITS.text + 10), details: ['세부'] }, evidence: cite('C-1'), questions: [asked] });
  assert.deepEqual(cut.questions.map(text => standsAlone({ text })), [true, false]);
  // Nothing joins a question that stands alone either, whether it was raised as such or is the program's notice.
  const own = studio.issues.at(-1);
  raiseQuestions(studio, payment, ['식별자를 알려 주세요.', cut.questions[0]], cite('C-3'), NOW);
  const [similar, notice] = studio.issues.slice(-2);
  assert.deepEqual([own.alone, groupQuestion(studio, similar.id, own.id), groupQuestion(studio, notice.id), groupQuestion(studio, similar.id, notice.id), groupQuestion(studio, similar.id)], [1, false, true, false, true]);

  // An answer goes to the record's list of details, or to its note when that list is full. When a record of the group can hold it
  // in neither, nothing closes and no record is changed, not even the ones that had room.
  const roomy = requirement(studio, '여유 있는 요구', ['조건']), full = requirement(studio, '가득 찬 요구', Array.from({ length: FIELD_LIMITS.listItems }, (unused, index) => `조건 ${index + 1}`));
  raiseQuestions(studio, roomy, ['보관 기간은 얼마입니까?'], cite('C-1'), NOW); raiseQuestions(studio, full, ['보관 기간을 정해 주세요.'], cite('C-1'), NOW);
  const [kept, joined] = studio.issues.slice(-2), both = [kept.id, joined.id];
  assert.deepEqual([groupQuestion(studio, kept.id), groupQuestion(studio, joined.id, kept.id)], [true, true]);
  full.note = '가'.repeat(FIELD_LIMITS.text - 3);
  assert.throws(() => resolveIssue(studio, kept.id, { note: '5년 보관한다.', group: both }), { code: 'STUDIO_ANSWER_NO_ROOM' });
  assert.deepEqual([kept.open, joined.open, roomy.fields.details, full.fields.details.length], [1, 1, ['조건'], FIELD_LIMITS.listItems]);
  full.note = '기존 메모';
  resolveIssue(studio, kept.id, { note: '5년 보관한다.', group: both });
  assert.deepEqual([kept.open, joined.open, roomy.fields.details, full.fields.details.length, full.note], [0, 0, ['조건', '5년 보관한다.'], FIELD_LIMITS.listItems, '기존 메모 / 5년 보관한다.']);

  // A topic belongs to questions only and names a question that leads; an open question is not left in the group of a closed one;
  // a question that stands alone leads only itself.
  assert.equal(validateStudio(studio), true);
  const stored = (id, open, extra) => ({ id, kind: 'question', itemId: booking.id, text: `저장된 질문 ${id}`, evidence: [], open, createdAt: NOW, ...extra });
  const closedPair = structuredClone(studio); closedPair.issues.push(stored('ISS-7001', 0, { topic: 'ISS-7001' }), stored('ISS-7002', 0, { topic: 'ISS-7001' }));
  assert.equal(validateStudio(closedPair), true, 'a closed group keeps its record');
  for (const broken of [draft => { draft.issues[4].topic = draft.issues[3].id; draft.issues[3].topic = draft.issues[2].id; }, draft => { draft.issues[0].topic = 'ISS-9999'; }, draft => { draft.issues.push({ id: 'ISS-7000', kind: 'conflict', itemId: booking.id, text: '충돌', evidence: [], open: 1, createdAt: NOW, topic: 'ISS-7000' }); },
    draft => { draft.issues.push(stored('ISS-7001', 0, { topic: 'ISS-7001' }), stored('ISS-7002', 1, { topic: 'ISS-7001' })); },
    draft => { draft.issues.push(stored('ISS-7001', 1, { topic: 'ISS-7001', alone: 1 }), stored('ISS-7002', 1, { topic: 'ISS-7001' })); },
    draft => { draft.issues.push(stored('ISS-7001', 1, { alone: 1 })); }, draft => { draft.issues.push(stored('ISS-7001', 1, { topic: 'ISS-7001', alone: true })); }]) {
    const draft = structuredClone(studio); broken(draft);
    assert.throws(() => validateStudio(draft), { code: 'STUDIO_STATE_INVALID' });
  }
});

test('clauses are sent once: a tagged clause is not pending, a changed clause is, and two failures close it', () => {
  const studio = initialStudio(), [first, second, third] = [...clauses.values()];
  assert.equal(pendingWork(studio, backlog).classify.length, 3);
  applyTag(studio, first, { requirement: true, artifacts: ['entity-def', 'process-def', 'bogus'] });
  failTag(studio, second);
  assert.deepEqual(pendingWork(studio, backlog).classify.map(entry => entry.clauseId), ['C-2', 'C-3']);
  failTag(studio, second);
  assert.deepEqual(pendingWork(studio, backlog).classify.map(entry => entry.clauseId), ['C-3']);
  // entity-def is on by default; process-def is off, so its clause only waits.
  assert.deepEqual(Object.fromEntries(Object.entries(pendingWork(studio, backlog).extract).map(([type, list]) => [type, list.length])), { 'function-tree': 0, 'entity-def': 1, 'screen-def': 0 });
  const item = requirement(studio, '시설 예약', ['검색한다.'], cite('C-1'));
  const edited = { sources: [sourceOf('SRC-1', '합성 제안요청서', [clause('C-1', '시민은 시설을 예약하고 결제한다.'), clause('C-2', '예약 정보를 관리한다.')])] };
  assert.deepEqual(pendingWork(studio, edited).classify.map(entry => entry.clauseId), ['C-1']);
  // Evidence that points at changed or removed text is flagged, not silently kept as valid.
  assert.deepEqual(describeEvidence([...item.evidence, ...cite('C-3')], clauseMap(edited)).map(entry => entry.stale), [true, true]);
  assert.equal(third.clauseId, 'C-3');
});

test('trace and cross-deliverable checks are computed from the records', () => {
  const studio = initialStudio();
  studio.enabled = ['function-tree', 'process-def', 'entity-def', 'screen-def', 'menu-tree'];
  const booking = requirement(studio, '시설 예약', ['검색한다.'], cite('C-1'));
  setItemStatus(studio, booking.id, 'confirmed');
  const screen = createItem(studio, { kind: 'screen-def', name: '예약 화면', fields: { description: '예약한다.' }, evidence: cite('C-1') });
  const entity = createItem(studio, { kind: 'entity-def', name: '예약', fields: { description: '예약 건' }, evidence: cite('C-2') });
  createItem(studio, { kind: 'process-def', name: '예약 처리', fields: { description: '처리', entityUsage: [{ entity: '예 약', usage: 'r' }, { entity: '회원', usage: 'C' }] }, evidence: cite('C-2') });
  createItem(studio, { kind: 'menu-tree', name: '예약 메뉴', fields: { description: '메뉴', parent: '없는 상위', screen: '없는 화면' }, evidence: cite('C-3') });
  // The screen cites the requirement's clause; the entity does not until a person links it.
  assert.deepEqual(relatedItems(studio, booking).map(item => item.id), [screen.id]);
  saveItem(studio, { id: entity.id, name: entity.name, fields: entity.fields, links: [booking.id], rev: entity.rev });
  assert.deepEqual(relatedItems(studio, booking).map(item => item.id).sort(), [entity.id, screen.id].sort());
  assert.throws(() => saveItem(studio, { id: entity.id, name: entity.name, fields: entity.fields, links: ['REQ-9999'], rev: entity.rev }), { code: 'STUDIO_LINK_INVALID' });
  const checks = crossChecks(studio);
  assert.deepEqual(checks['function-tree'], ['확정된 기능 요구사항 SFR-001 ‘시설 예약’에 연결된 기능이 없습니다.']);
  assert.equal(checks['screen-def'], undefined);
  assert.deepEqual(checks['process-def'], ['프로세스 ‘예약 처리’이 쓰는 엔터티 ‘회원’가 엔터티정의서에 없습니다.', '순서도 없이 문서에 나가는 프로세스가 1건 있습니다. 처리 절차를 정리해 주세요.']);
  assert.deepEqual(checks['entity-def'], ['엔터티 ‘예약’을 생성(C)하는 프로세스가 없습니다.']);
  assert.deepEqual(checks['menu-tree'], ['‘예약 메뉴’의 상위 ‘없는 상위’이 목록에 없습니다.', '메뉴 ‘예약 메뉴’이 여는 화면 ‘없는 화면’이 화면설계서에 없습니다.']);
  // A deliverable that is switched off is not checked and drops out of the trace; its items stay stored.
  studio.enabled = ['entity-def'];
  assert.deepEqual(crossChecks(studio), {});
  assert.deepEqual(relatedItems(studio, booking).map(item => item.id), [entity.id]);
  assert.equal(studio.items.some(item => item.id === screen.id), true);
});

/** A store with one confirmed requirement and a design that answers it and passes every check. */
const designed = (options = {}) => { const studio = initialStudio(), booking = requirement(studio, '시설 예약', ['검색한다.']); setItemStatus(studio, booking.id, 'confirmed'); return { studio, booking, ...seedDesign(studio, { answers: [booking.id], ...options }) }; };
const checked = (studio, more = {}) => designsOf(studio, { related: createRelations(studio, clauses), held: stageTables(clauses), clauses, ...more });
const lacking = design => design.gates.filter(gate => gate.state === 'lack').map(gate => gate.id);

test('a design passes only when every check does, and what it lacks is named where it is put right', () => {
  const whole = designed(), [design] = checked(whole.studio).list;
  assert.deepEqual([validateStudio(whole.studio), design.ok, design.passed, design.gates.map(gate => gate.state)], [true, true, CHECKS.length, CHECKS.map(check => check.id === 'interfaces' ? 'none' : 'pass')]);
  // Each change breaks the design in one way. The checks named have to notice it, and no other may.
  const link = studio => createItem(studio, { kind: 'interface-design', name: '문자 발송', fields: { description: '문자를 보낸다.', protocol: 'HTTP' }, origin: 'user' });
  const cases = [
    [['requirements'], /확정되지 않았습니다/, ({ booking }) => { booking.status = 'draft'; }],
    [['requirements'], /어느 화면에서 다루는지 없습니다/, ({ screens: [screen] }) => { screen.links = []; }],
    [['requirements'], /연결된 요구사항이 없습니다/, ({ process, code, screens: [screen] }) => { screen.links = []; process.links = [code.id]; screen.fields.accept[0].covers = ''; }],
    [['procedure', 'confirmed'], /처리 절차를 아직 정리하지 않았습니다/, ({ process, screens }) => { delete process.fields.procedure; delete process.settled; process.status = 'draft'; process.links.push(screens[0].id); process.fields.exceptions[0].at = '2'; }],
    [['procedure', 'drawings'], /3단계로 가는 길이 없습니다/, ({ process }) => { process.fields.procedure[1].next = '종료(끝)'; }],
    [['procedure'], /3단계 뒤에 업무가 끝나는 길이 없습니다/, ({ process }) => { process.fields.procedure[2].next = '3'; }],
    [['procedure'], /바뀐 문장이나 답변을 확인하지 않았습니다/, ({ process }) => { process.fields.rules.push('나중에 더한 규칙'); }],
    [['exceptions'], /예외 처리가 없습니다/, ({ process, screens: [screen] }) => { delete process.fields.exceptions; screen.fields.accept[1].covers = ''; }],
    [['exceptions'], /‘EX-01’ 예외에 비어 있는 것: 화면에 보이는 것/, ({ process }) => { delete process.fields.exceptions[0].shown; }],
    [['exceptions'], /처리 절차에 없습니다: 7/, ({ process }) => { process.fields.exceptions[0].at = '2, 7'; }],
    [['drawings'], /화면이나 배치가 적히지 않은 단계: 1, 2, 3/, ({ process, screens }) => { delete process.fields.procedure[0].screen; process.links.push(screens[0].id); }],
    [['drawings'], /없는 이름: 없는 화면/, ({ process }) => { process.fields.procedure[0].screen += ', 없는 화면'; }],
    [['drawings'], /없는 이름: SCR-99$/, ({ process }) => { process.fields.procedure[0].screen = 'SCR-01, SCR-99'; }],
    [['drawings'], /없는 이름: SCR-99$/, ({ process }) => { process.fields.procedure[0].screen = '시설 예약 화면 (SCR-99)'; }],
    [['drawings'], /화면 그림이 없습니다/, ({ screens: [screen] }) => { delete screen.drawing; }],
    [['inputs'], /오류 문구가 없는 입력 항목: 이용일/, ({ screens: [screen] }) => { delete screen.fields.inputs[0].error; }],
    [['inputs', 'agree'], /입력 칸이 1개 있는데 입력 항목이 없습니다/, ({ screens: [screen] }) => { screen.fields.inputs = []; }],
    [['services'], /서버 처리가 적히지 않은 버튼: 목록/, ({ screens: [screen] }) => { delete screen.fields.actions[1].server; }],
    [['services'], /내용이 적히지 않은 서버 처리: 예약 취소/, ({ screens: [screen] }) => { screen.fields.actions[1].server = '예약 취소'; }],
    [['services'], /거부하는 때가 없는 서버 처리/, ({ screens: [screen] }) => { screen.fields.services[0].refuses = ''; }],
    [['services', 'tables'], /이 화면에 내용이 적히지 않은 서버 처리: 시설 예약 화면 저장/, ({ studio, screens: [screen], process }) => { const other = seedDesign(studio, { name: '시설 확인', answers: [] }); process.fields.procedure[0].screen += ', 시설 확인 화면'; other.process.status = 'retired'; other.screens[0].fields.services = structuredClone(screen.fields.services); other.screens[0].fields.writes = structuredClone(screen.fields.writes); screen.fields.services = []; }],
    [['tables'], /C나 U로 적히지 않은 테이블: 시설 예약 화면 저장 → 예약 이력/, ({ studio, screens: [screen] }) => { createItem(studio, { kind: 'table-def', name: '예약 이력', fields: { description: '이력', columns: [{ name: 'HSTRY_NO', type: 'NUMBER', nullable: 'N' }] }, origin: 'user' }); screen.fields.writes.push({ service: '시설 예약 화면 저장', table: '예약 이력', column: 'HSTRY_NO', value: '새 번호' }); }],
    [['exceptions'], /해당 없음으로 정했는데 적혀 있거나 연결된 것이 있습니다: EX-01/, ({ process }) => { process.fields.absent.push('예외'); }],
    [['tables'], /해당 없음으로 정했는데 적혀 있거나 연결된 것이 있습니다: 시설 예약 대장/, ({ process, screens: [screen] }) => { process.fields.absent.push('테이블'); screen.fields.writes = []; }],
    [['states'], /해당 없음으로 정했는데 적혀 있거나 연결된 것이 있습니다: 없음 → 신청, 신청 → 취소/, ({ process }) => { process.fields.absent.push('상태 변화'); }],
    [['codes'], /해당 없음으로 정했는데 적혀 있거나 연결된 것이 있습니다: 시설 예약 상태/, ({ process }) => { process.fields.absent.push('코드'); }],
    [['interfaces', 'confirmed'], /해당 없음으로 정했는데 적혀 있거나 연결된 것이 있습니다: 문자 발송/, ({ studio, process }) => { studio.enabled.push('interface-design'); process.links.push(link(studio).id); }],
    [['tables'], /해당 없음으로 정했는데 적혀 있거나 연결된 것이 있습니다: 시설 예약 화면 저장의 저장하는 값/, ({ process, screens: [screen] }) => { process.fields.absent.push('테이블'); screen.fields.services[0].uses = '없음'; screen.fields.writes = [{ service: '시설 예약 화면 저장', table: '', column: 'USE_DT', value: '고른 날짜' }]; }],
    [['tables'], /쓰는 테이블이 없는 서버 처리/, ({ screens: [screen] }) => { screen.fields.services[0].uses = ''; screen.fields.writes = []; }],
    [['tables'], /없는 이름: 결제 대장/, ({ screens: [screen] }) => { screen.fields.services[0].uses += ', 결제 대장 R'; }],
    [['tables'], /무엇을 하는지\(C·R·U·D\) 없는 테이블: 시설 예약 대장/, ({ screens: [screen] }) => { screen.fields.services[0].uses = '시설 예약 대장'; }],
    [['tables'], /필수 컬럼에 넣는 값이 없습니다: 이용일/, ({ screens: [screen] }) => { screen.fields.writes.pop(); }],
    [['tables'], /‘시설 예약 대장’에 넣는 값이 없습니다/, ({ screens: [screen] }) => { screen.fields.writes = []; }],
    [['tables'], /테이블정의서에 없는 컬럼: 시설 예약 대장\.시설/, ({ screens: [screen] }) => { screen.fields.writes.push({ service: '시설 예약 화면 저장', table: '시설 예약 대장', column: '시설', value: '고른 시설' }); }],
    [['tables'], /컬럼이나 넣는 값이 빈 줄: 1개/, ({ screens: [screen] }) => { screen.fields.writes.push({ service: '시설 예약 화면 저장', table: '시설 예약 대장', column: '비고', value: '' }); }],
    [['tables'], /유형이 없는 컬럼: USE_DT/, ({ table }) => { table.fields.columns[1].type = ''; }],
    [['states'], /상태 변화가 없습니다/, ({ process }) => { delete process.fields.states; }],
    [['states'], /빈 줄: 1개/, ({ process }) => { process.fields.states[1].to = ''; }],
    [['codes'], /뜻이 없는 값: CXL/, ({ code }) => { code.fields.codes[1].name = ''; }],
    [['codes'], /쓰는 코드가 연결되어 있지 않습니다/, ({ process, booking }) => { process.links = [booking.id]; }],
    [['interfaces'], /연계가 연결되어 있지 않습니다/, ({ process }) => { delete process.fields.absent; }],
    [['interfaces', 'confirmed'], /비어 있는 것: 주고받는 항목, 주고받는 때, 실패했을 때의 처리/, ({ studio, process, screens: [screen] }) => { studio.enabled.push('interface-design'); process.links.push(link(studio).id); screen.fields.services[0].uses += ', 문자 발송'; delete process.fields.absent; }],
    [['access', 'agree'], /사용 역할이 없습니다/, ({ screens: [screen] }) => { screen.fields.roles = []; }],
    [['access', 'agree'], /누가 누르는지 없는 버튼: 신청, 목록/, ({ screens: [screen] }) => { screen.fields.roles.push('담당자'); }],
    [['access'], /사용 역할에 없는 사람: 담당자/, ({ screens: [screen] }) => { screen.fields.actions[0].who = '담당자'; }],
    [['accept'], /완료 조건에 없는 것: 정상/, ({ screens: [screen] }) => { screen.fields.accept[0].kind = '예외'; }],
    [['accept'], /빈칸이 있는 완료 조건: 2번/, ({ screens: [screen] }) => { screen.fields.accept[1].saved = ''; }],
    [['accept'], /완료 조건이 없는 예외: EX-01/, ({ screens: [screen] }) => { screen.fields.accept[1].covers = ''; }],
    [['accept'], /확인하는 완료 조건이 없습니다/, ({ screens: [screen] }) => { screen.fields.accept[0].covers = ''; }],
    [['agree'], /없는 번호를 확인하는 완료 조건: SFR-0010/, ({ screens: [screen] }) => { screen.fields.accept[0].covers += ', SFR-0010'; }],
    [['agree'], /없는 번호를 확인하는 완료 조건: SIR-999$/, ({ screens: [screen] }) => { screen.fields.accept[0].covers += ' SIR-999'; }],
    [['agree'], /없는 번호를 확인하는 완료 조건: E9$/, ({ screens: [screen] }) => { screen.fields.accept[0].covers += '/E9'; }],
    [['agree'], /없는 번호를 확인하는 완료 조건: SFR-999$/, ({ screens: [screen] }) => { screen.fields.accept[0].covers += ' SFR-999'; }],
    [['agree'], /번호가 같습니다: SCR-01/, ({ studio, process }) => { const other = seedDesign(studio, { name: '시설 확인', codes: ['SCR-01'] }); other.process.status = 'retired'; process.fields.procedure[0].screen = '시설 예약 화면, 시설 확인 화면'; }],
    [['agree'], /그림에만 있는 버튼: 목록/, ({ screens: [screen] }) => { screen.fields.actions.pop(); screen.drawing.base = 'f'.repeat(16); }],
    [['agree'], /대조에 남은 것: 빠짐 1건/, ({ booking, screens: [screen] }) => { screen.drawing.checks.push({ id: 'c1', r: booking.id, text: booking.fields.definition, result: 'missing', parts: [] }); }],
    [['agree'], /변경 제안: 1건/, ({ studio, table }) => { studio.proposals.push({ id: 'PRP-0001', itemId: table.id, fields: {}, evidence: [], createdAt: NOW }); }],
    [['agree'], /다르게 적힌 내용 1건/, ({ studio, code }) => { studio.issues.push({ id: 'ISS-0001', kind: 'conflict', itemId: code.id, text: '다름', evidence: [], open: 1, createdAt: NOW }); }],
    [['agree'], /바뀐 말이 남아 있습니다: 이용일/, ({ studio }) => { saveTerm(studio, { old: '이용일', now: '사용일', note: '' }, NOW); }],
    [['agree'], /근거로 삼은 문서가 바뀌었습니다/, ({ table }) => { table.evidence = [{ s: 'SRC-1', c: 'C-1', h: '0'.repeat(12) }]; }],
    [['confirmed'], /확정한 뒤에 생긴 질문 1건에 답하지 않았습니다/, ({ studio, booking }) => { raiseQuestions(studio, booking, ['며칠 전까지 예약합니까?'], [], NOW); }],
    [['confirmed'], /확정되지 않았습니다\(정할 것 1건\)/, ({ studio, table }) => { table.status = 'draft'; raiseQuestions(studio, table, ['언제 지웁니까?'], [], NOW); }],
  ];
  // Numbers and names are read as the records have them, with a point, a series two kinds share, a figure or a comma in them.
  const passes = [
    ({ studio, process, screens: [screen] }) => { screen.name = '지하 B2층 예약'; process.fields.procedure[0].screen = 'SCR-01.1 지하 B2층 예약'; assert.ok(studio); },
    ({ studio, process, table, screens: [screen] }) => { studio.enabled.push('interface-design'); table.fields.refs = ['SYS-01']; Object.assign(link(studio).fields, { refs: ['SYS-02'] }); screen.fields.services[0].uses = 'SYS-01 C'; process.fields.procedure[0].screen = 'SCR-01.1'; },
    ({ process, table, screens: [screen] }) => { table.name = '예약, 변경 이력'; screen.fields.services[0].uses = '없음, 예약, 변경 이력 C'; for (const row of screen.fields.writes) row.table = table.name; process.fields.procedure[0].screen = '시설 예약 화면'; },
  ];
  assert.deepEqual(passes.map(change => { const own = designed({ codes: ['SCR-01.1'] }); change(own); const [screen] = own.screens; screen.status = 'draft'; acceptDrawing(own.studio, { itemId: screen.id, rev: screen.rev }, createRelations(own.studio)); setItemStatus(own.studio, screen.id, 'confirmed'); return checked(own.studio).list[0].gates.flatMap(gate => gate.gaps.map(gap => gap.text)); }), [[], [], []]);
  const wrong = cases.flatMap(([gates, says, change]) => {
    const own = designed({ codes: ['SCR-01'] }); change(own);
    const { list: [broken], works } = checked(own.studio), said = broken.gates.flatMap(gate => gate.gaps.map(gap => gap.text));
    return lacking(broken).join() === gates.join() && said.some(text => says.test(text)) && !broken.ok && !works.length ? [] : [`${says} ${lacking(broken)} ${JSON.stringify(said)}`];
  });
  assert.deepEqual(wrong, []);
  // A process nothing was designed for passes nothing by default: what cannot be looked at is not complete.
  const bare = initialStudio(); bare.enabled.push('process-def'); createItem(bare, { kind: 'process-def', name: '빈 업무', fields: { description: '업무' }, origin: 'user' });
  assert.deepEqual(lacking(checked(bare).list[0]), CHECKS.map(check => check.id).filter(id => id !== 'agree'));
  bare.enabled = ['screen-def'];
  assert.deepEqual(checked(bare).list, []);
});

test('what a person left out of a business and what they decided it does without are not asked for', () => {
  const { studio, process, screens: [screen], booking, table } = designed(), other = requirement(studio, '이용 통계', ['조회한다.']);
  setItemStatus(studio, other.id, 'confirmed'); screen.links.push(other.id);
  assert.deepEqual(lacking(checked(studio).list[0]), ['accept', 'agree']);
  // The requirement came in through the screen, so it leaves only when both ties are cut.
  assert.throws(() => partItems(studio, { id: other.id, from: [process.id, screen.id], rev: other.rev + 1, apart: true }), { code: 'STUDIO_ITEM_CONFLICT' });
  assert.throws(() => partItems(studio, { id: other.id, from: ['PR-0404'], rev: other.rev, apart: true }), { code: 'STUDIO_ITEM_NOT_FOUND' });
  const before = [contentHash(screen), screen.changed, other.changed], rev = screen.rev, ties = () => relatedItems(studio, other).map(item => item.id);
  partItems(studio, { id: other.id, from: [process.id, screen.id], rev: other.rev, apart: true });
  assert.deepEqual([checked(studio).list[0].ok, process.apart, screen.apart, ties(), validateStudio(studio)], [true, [other.id], [other.id], [], true]);
  assert.deepEqual([contentHash(screen), screen.changed, other.changed], before, 'what a record says did not change');
  // Whoever had the screen open for editing still sees the old link. Saving that does not bring it back.
  assert.throws(() => saveItem(studio, { id: screen.id, name: screen.name, fields: screen.fields, links: [booking.id, other.id], rev }), { code: 'STUDIO_ITEM_CONFLICT' });
  // Putting it back in brings back every tie there was, also after the screen was saved with the links it showed meanwhile.
  saveItem(studio, { id: screen.id, name: screen.name, fields: screen.fields, links: [booking.id], rev: screen.rev });
  partItems(studio, { id: other.id, from: [process.id, screen.id], rev: other.rev, apart: false });
  assert.deepEqual([ties(), 'apart' in process, 'apart' in screen], [[screen.id], false, false], 'and none there was not');
  partItems(studio, { id: other.id, from: [process.id, screen.id], rev: other.rev, apart: true });
  // A person who links them again means it.
  saveItem(studio, { id: other.id, name: other.name, fields: other.fields, links: [screen.id], rev: other.rev });
  assert.deepEqual([screen.apart, process.apart, ties()], [undefined, [other.id], [screen.id]]);
  process.links = process.links.filter(id => id !== other.id);
  partItems(studio, { id: other.id, from: [process.id], rev: other.rev, apart: false });
  assert.deepEqual(['apart' in process, process.links.includes(other.id)], [false, true]);
  for (const apart of [[], ['x y'], [table.id, table.id], [process.id]]) assert.throws(() => validateStudio({ ...studio, items: studio.items.map(item => item === process ? { ...item, apart } : item) }), { code: 'STUDIO_STATE_INVALID' }, JSON.stringify(apart));
  // A screen of the same process that no step names is pointed out, not dropped without a word.
  const idle = createItem(studio, { kind: 'screen-def', name: '예약 통계 화면', fields: { description: '통계', process: process.name }, origin: 'user' });
  assert.ok(checked(studio).list[0].gates.at(-2).gaps.some(gap => gap.id === idle.id && /어느 단계에도 적혀 있지 않습니다/.test(gap.text)));
  // The screen still names the process in words. A person's word that the two have nothing to do with each other goes before that.
  partItems(studio, { id: idle.id, from: [process.id], rev: idle.rev, apart: true });
  assert.deepEqual([relatedItems(studio, idle), checked(studio).list[0].gates.at(-2).gaps.filter(gap => gap.id === idle.id)], [[], []]);
});

test('work is a screen with what it does on the server, once a design it belongs to passes, and stores only how far it is', () => {
  const { studio, booking, process, screens, table } = designed({ screens: ['시설 예약 화면', '예약 확인 화면'], codes: ['SCR-01'] }), list = () => checked(studio).works, known = list().map(work => work.id);
  assert.deepEqual(list().map(work => [work.id, work.number, work.title, work.designs, work.requirements, work.accept.map(row => row.no), work.state, work.ok]), [[screens[0].id, 'SCR-01', '시설 예약 화면', [process.id], [booking.id], ['SCR-01-01', 'SCR-01-02'], 'todo', true], [screens[1].id, screens[1].id, '예약 확인 화면', [process.id], [booking.id], [`${screens[1].id}-01`, `${screens[1].id}-02`], 'todo', true]]);
  saveWork(studio, { id: screens[0].id, round: ' 1차 ', owner: '개발 담당', state: 'done' }, '2026-12-26T15:30:00.000Z', known);
  assert.deepEqual(studio.work, [{ id: screens[0].id, round: '1차', owner: '개발 담당', state: 'done', at: '2026-12-27' }]);
  // Saving a finished work again keeps the day it was finished; taking it up again drops it.
  saveWork(studio, { id: screens[0].id, round: '2차', owner: '개발 담당', state: 'done' }, '2026-12-30T00:00:00.000Z', known);
  assert.deepEqual([studio.work[0].round, studio.work[0].at, validateStudio(studio)], ['2차', '2026-12-27', true]);
  saveWork(studio, { id: screens[0].id, state: 'doing' }, NOW, known);
  assert.deepEqual([list()[0].round, list()[0].state, list()[0].at], ['2차', 'doing', '']);
  for (const id of [booking.id, process.id, table.id, 'SC-0404']) assert.throws(() => saveWork(studio, { id, state: 'doing' }, NOW, known), { code: 'STUDIO_WORK_NOT_FOUND' }, id);
  assert.throws(() => saveWork(studio, { id: screens[0].id, state: 'blocked' }, NOW, known), { code: 'INVALID_REQUEST' });
  // A design that is opened again takes back the work nobody began. What was begun stays in sight and says so.
  setItemStatus(studio, table.id, 'draft');
  assert.deepEqual(list().map(work => [work.id, work.ok]), [[screens[0].id, false]]);
  setItemStatus(studio, table.id, 'confirmed');
  assert.deepEqual(list().map(work => work.ok), [true, true]);
  saveWork(studio, { id: screens[0].id, round: '', owner: '', state: 'todo' }, NOW, known);
  assert.ok(!('work' in studio), 'a workspace that records nothing has no list');
  const entry = { id: screens[0].id, round: '', owner: '', state: 'done', at: '2026-12-27' };
  assert.equal(validateStudio({ ...studio, work: [entry] }), true);
  for (const work of [[], {}, [{ ...entry, state: 'later' }], [{ ...entry, at: '' }], [{ ...entry, state: 'doing' }], [entry, entry], [{ ...entry, id: 'SC-0404' }], [{ ...entry, id: table.id }], [{ ...entry, owner: ' 이름 ' }], [{ ...entry, note: '' }]]) assert.throws(() => validateStudio({ ...studio, work }), { code: 'STUDIO_STATE_INVALID' }, JSON.stringify(work));
  // A button may call a service another screen of the business describes, when it says whose it is. The work then holds that service too, with what it stores.
  const [first, last] = screens, kept = structuredClone(last.fields); last.fields.actions[0].server = '시설 예약 화면 저장'; last.fields.services = []; last.fields.writes = [];
  const lent = checked(studio).of(process.id).gates.find(gate => gate.id === 'services').gaps;
  assert.deepEqual(lent.map(gap => [gap.id, gap.field, /‘시설 예약 화면 저장 \(SCR-01\)’처럼 적습니다/.test(gap.text)]), [[last.id, 'actions', true]]);
  last.fields.actions[0].server = '시설 예약 화면 저장 (SCR-01)';
  const lending = checked(studio), whose = lending.of(process.id);
  assert.deepEqual([lacking(whose), lending.sharedBy(whose, last).map(call => [call.from.id, call.row.name]), lending.usedBy(whose, last).map(use => use.name), lending.sharedBy(whose, first)], [[], [[first.id, '시설 예약 화면 저장']], ['시설 예약 대장'], []]);
  const given = buildDocument(studio, `package-${last.id}`, { project: null, clauses, now: NOW }).content;
  assert.match(given, /## 다른 화면과 함께 쓰는 서버 처리\n\n한 번만 만들고 함께 씁니다\. SCR-01 시설 예약 화면의[^]*\| 시설 예약 화면 저장 \|[^]*\| RSVT_NO \|/);
  // A code only the lending screen is tied to comes with the service.
  const reason = createItem(studio, { kind: 'code-def', name: '저장 구분', fields: { description: '구분', codes: [{ code: 'N', name: '새로' }] }, origin: 'user' });
  setItemStatus(studio, reason.id, 'confirmed'); first.links = [...first.links, reason.id];
  const lender = checked(studio);
  assert.deepEqual([first, last].map(unit => lender.codesOf(lender.of(process.id), unit).map(code => code.name)), [['시설 예약 상태', '저장 구분'], ['시설 예약 상태', '저장 구분']]);
  assert.ok(buildDocument(studio, `package-${last.id}`, { project: null, clauses, now: NOW }).content.includes('저장 구분'));
  // A name two screens of the project have does not say which of them is meant. The number does.
  const twin = createItem(studio, { kind: 'screen-def', name: first.name, fields: { ...structuredClone(first.fields), code: 'SCR-09' }, origin: 'user' });
  process.fields.procedure[0].screen = 'SCR-01, 예약 확인 화면'; last.fields.actions[0].server = `시설 예약 화면 저장 (${first.name})`;
  assert.match(checked(studio).of(process.id).gates.find(gate => gate.id === 'services').gaps.map(gap => gap.text).join(), /‘시설 예약 화면 저장 \(SCR-01\)’처럼 적습니다\. 이름이 같은 화면이 여럿이면 화면 번호로 적습니다\./);
  last.fields.actions[0].server = '시설 예약 화면 저장 (SCR-01)';
  assert.deepEqual(lacking(checked(studio).of(process.id)), []);
  twin.status = 'retired'; reason.status = 'retired'; process.fields.procedure[0].screen = screens.map(screen => screen.name).join(', ');
  last.fields = kept;
  // Conditions for the whole business make one more piece of work: going through it from beginning to end.
  process.fields = normalizeFields('process-def', { ...process.fields, accept: [{ kind: '정상', given: '로그인한 시민', act: '예약하고 확인 화면을 연다.', shown: '방금 한 예약이 보인다.', saved: '대장 1건', covers: 'SFR-001' }] });
  assert.deepEqual(list().at(-1).title, '시설 예약 처리 전체 확인');
  // A screen two businesses use is one piece of work, and belongs to both.
  const second = createItem(studio, { kind: 'process-def', name: '예약 조회', fields: { ...structuredClone(process.fields), accept: [], procedure: [{ order: '1', actor: '시민', activity: '예약을 확인한다.', next: '종료(확인함)', screen: '예약 확인 화면' }], exceptions: [], states: [], absent: ['예외', '상태 변화', '코드', '연계'] }, origin: 'user' });
  second.links = [booking.id]; setItemStatus(studio, second.id, 'confirmed');
  const sharing = () => checked(studio).works.find(work => work.id === screens[1].id);
  assert.deepEqual([lacking(checked(studio).of(second.id)), sharing().designs], [[], [process.id, second.id]], 'the conditions of a shared screen may name what the other business asks for');
  // While one of them is still being designed, the work is made from the other alone.
  setItemStatus(studio, second.id, 'draft');
  assert.deepEqual([sharing().ok, sharing().designs], [true, [process.id]]);
  const packed = buildDocument(studio, `package-${screens[1].id}`, { project: null, clauses, now: NOW }).content;
  assert.deepEqual([packed.includes('시설 예약 처리'), packed.includes('예약 조회')], [true, false]);
  // What only the first screen is tied to is not part of the second.
  const color = createItem(studio, { kind: 'code-def', name: '화면 색', fields: { description: '색', codes: [{ code: 'R', name: '빨강' }] }, origin: 'user' });
  setItemStatus(studio, color.id, 'confirmed'); screens[0].links = [...screens[0].links, color.id];
  const both = checked(studio), codes = unit => both.codesOf(both.of(process.id), unit).map(code => code.name);
  assert.deepEqual([codes(screens[0]), codes(screens[1]), codes(process)], [['시설 예약 상태', '화면 색'], ['시설 예약 상태'], ['시설 예약 상태', '화면 색']]);
  // Work that was begun stays in sight when the business no longer names its screen, until the person puts it back.
  saveWork(studio, { id: screens[1].id, state: 'doing' }, NOW, list().map(work => work.id));
  process.fields.procedure[0].screen = '시설 예약 화면'; second.status = 'retired';
  assert.deepEqual([sharing().state, sharing().ok, sharing().designs, sharing().accept.length], ['doing', false, [], 2]);
  assert.throws(() => buildDocument(studio, `package-${screens[1].id}`, { project: null, clauses, now: NOW }), { code: 'STUDIO_DOCUMENT_NOT_FOUND' });
  assert.equal(buildDocument(studio, 'work', { project: null, clauses, now: NOW }).sheets[0].rows.find(row => row[2] === '예약 확인 화면')[9], '진행 (설계가 다시 열림)');
  saveWork(studio, { id: screens[1].id, state: 'todo' }, NOW, list().map(work => work.id));
  assert.equal(sharing(), undefined);
  // Stories an earlier version wrote stay in the workspace as they are.
  studio.seq.EP = 1; studio.seq.ST = 1;
  studio.plan = { epics: [{ id: 'EP-01', name: '예약 업무' }], stories: [{ id: 'ST-0001', epicId: 'EP-01', reqId: booking.id, title: '시설 예약', role: '시민', want: '예약한다', green: ['검색된다'], red: ['막힌다'], hash: '0123456789abcdef' }], updatedAt: NOW };
  assert.equal(validateStudio(studio), true);
});

test('a record whose source changed cites the new text once that is read again', () => {
  const { studio, table } = designed(), changed = [clause('C-1', '시민은 시설을 이틀 전까지 예약한다.')], later = clauseMap({ sources: [sourceOf('SRC-1', '합성 제안요청서', changed)] }), [now] = later.values(), again = { s: now.sourceId, c: now.clauseId, h: now.hash };
  table.evidence = cite('C-1');
  const says = () => checked(studio, { clauses: later }).list[0].gates.find(gate => gate.id === 'agree').gaps.filter(gap => gap.id === table.id).map(gap => gap.text), read = () => { addCandidate(studio, { kind: 'table-def', name: table.name, fields: {}, evidence: [again], questions: [] }); return settleCandidate(studio, studio.candidates.at(-1).id, { action: 'same', target: table.id }, NOW).outcome; };
  assert.match(says().join(), /^근거로 삼은 문서가 바뀌었습니다\./);
  // The table is confirmed, so a person decides whether what it says still holds.
  assert.equal(read(), 'proposed');
  acceptProposals(studio, table.id, studio.proposals.map(proposal => proposal.id));
  assert.deepEqual([table.evidence, says(), read(), validateStudio(studio)], [[again], [], 'duplicate', true]);
  // Without reading the documents again a person compares the record with them. What is no longer there is let go.
  const gone = { s: 'SRC-1', c: 'C-9', h: 'a'.repeat(12) }, renew = (item, rev = item.rev) => renewSources(studio, { id: item.id, rev }, later);
  table.evidence = [...cite('C-1'), gone]; table.baseline = 'BL-1';
  assert.equal(says().length, 1);
  assert.throws(() => renew(table, table.rev + 1), { code: 'STUDIO_ITEM_CONFLICT' });
  renew(table);
  assert.deepEqual([table.evidence, says(), table.changed, table.origin], [[again], [], 1, 'user']);
  // A record the documents no longer hold anywhere rests on the word of that person.
  const read2 = requirement(studio, '예약 취소', ['취소한다.'], [gone]);
  renew(read2);
  assert.deepEqual([read2.evidence, read2.origin, itemReady(studio, read2)], [[], 'user', true]);
});

test('a document that reads a row differently leaves what a person added to it for development', () => {
  const { studio, screens: [screen] } = designed(); screen.status = 'draft';
  addCandidate(studio, { kind: 'screen-def', name: screen.name, fields: { inputs: [{ name: '이용일', type: '달력', required: '선택' }] }, evidence: cite('C-3'), questions: [] });
  assert.equal(settleCandidate(studio, studio.candidates.at(-1).id, { action: 'same', target: screen.id }, NOW).variants, 1);
  resolveIssue(studio, openVariants(studio, screen.id)[0].id, { choice: 'adopt' });
  assert.deepEqual(screen.fields.inputs.map(({ name, type, required, rule, error }) => [name, type, required, rule, error]), [['이용일', '달력', '선택', '오늘부터 30일 안', '이용일을 골라 주세요.']]);
});

test('a batch job and an interface nothing else calls are work of their own, and a step a program takes belongs to what started it', () => {
  const { studio, booking, process, screens: [screen], table } = designed(); studio.enabled.push('batch-design', 'interface-design');
  const built = { services: [{ name: '밤마다 정리', takes: '없음', does: '지난 신청을 지운다.', refuses: '없음', uses: '시설 예약 대장 (D)' }], accept: structuredClone(screen.fields.accept) };
  const batch = createItem(studio, { kind: 'batch-design', name: '지난 예약 정리', fields: { description: '정리', schedule: '매일 01시', ...built }, origin: 'user' }), sms = createItem(studio, { kind: 'interface-design', name: '문자 수신', fields: { description: '받는다.', protocol: 'HTTP', fields: [{ name: '번호' }], errorHandling: '다시 받는다.', timing: '문자가 올 때', ...built, services: [{ ...built.services[0], name: '문자 저장' }] }, origin: 'user' });
  process.links.push(sms.id); process.fields.procedure.push({ order: '4', actor: '배치', activity: '지난 신청을 지운다.', screen: '지난 예약 정리', next: '종료(정리함)' }, { order: '5', actor: '시스템', activity: '결과를 남긴다.', next: '종료(남김)' });
  process.fields.procedure[2].next = '4'; process.fields.procedure[3].next = '5'; delete process.fields.absent;
  for (const item of [batch, sms]) setItemStatus(studio, item.id, 'confirmed');
  const { list: [design], works } = checked(studio);
  assert.deepEqual([lacking(design), works.map(work => work.id)], [[], [screen.id, batch.id, sms.id]], JSON.stringify(design.gates.flatMap(gate => gate.gaps)));
  const units = stepUnits(process.fields.procedure, recordFinder([screen, batch]));
  assert.deepEqual(process.fields.procedure.map(row => units.get(row).map(unit => unit.id)), [[screen.id], [screen.id], [screen.id], [batch.id], [batch.id]]);
  // Once a service names the interface, it is built with that screen.
  screen.fields.services[0].uses += ', 문자 수신';
  assert.deepEqual(checked(studio).works.map(work => work.id), [screen.id, batch.id]);
  // Its name may end in a word for what is done to a table, or hold a comma.
  for (const name of ['시설 예약 대장 조회', '문자 수신, 재전송']) { sms.name = name; screen.fields.services[0].uses = name; screen.fields.writes = []; assert.deepEqual(checked(studio).list[0].scope.uses.filter(use => use.unit === screen).map(use => [use.name, use.does, use.items]), [[name, '', [sms]]], name); }
  assert.deepEqual(['시설 예약 대장 (cu)', '예약 추가·수정', '예약 대장', 'RsvtMaster R', '예약 C/U', '예약: 조회', 'CRUD', '예약(C·R)'].map(tableUse).map(use => [use.name, use.does]), [['시설 예약 대장', 'CU'], ['예약', 'CU'], ['예약 대장', ''], ['RsvtMaster', 'R'], ['예약', 'CU'], ['예약', 'R'], ['CRUD', ''], ['예약', 'CR']]);
  assert.deepEqual([{ nullable: 'NOT NULL' }, { nullable: 'Y' }, { nullable: '' }, { nullable: 'Y', key: 'PK' }, { nullable: 'X' }, { nullable: 'O' }].map(column => isNeeded({ key: '', ...column })), [true, false, undefined, true, true, false]);
  assert.ok(booking && table);
});

test('the area of a requirement is the top of the functions it stands under', () => {
  const studio = initialStudio(); studio.enabled = ['function-tree'];
  const booking = requirement(studio, '시설 예약', ['검색한다.']), speed = requirement(studio, '응답 시간', ['3초'], cite('C-2'), 'PER'), add = (name, parent) => createItem(studio, { kind: 'function-tree', name, fields: { description: name, parent }, origin: 'user' });
  add('예약 업무', ''); add('이용 업무', ''); booking.links = [add('예약 접수', '예약 업무'), add('예약 취소', '예약 업무'), add('이용 확인', '이용 업무')].map(item => item.id);
  const area = businessAreas(studio, createRelations(studio, clauses));
  assert.deepEqual([area(booking), area(speed)], ['예약 업무', '']);
  // Functions that name each other as parents still end somewhere.
  const loop = initialStudio(), first = createItem(loop, { kind: 'function-tree', name: '갑', fields: { description: '갑', parent: '을' }, origin: 'user' }); createItem(loop, { kind: 'function-tree', name: '을', fields: { description: '을', parent: '갑' }, origin: 'user' });
  assert.equal(businessAreas(loop, () => [first])(first), '갑');
});

test('every request is built under the size limit and oversize input is reported, not trimmed', () => {
  const heavy = text => clause(`C-${text}`, `${text} ${'가'.repeat(1700)}`);
  const sources = { sources: [sourceOf('SRC-A', '합성 문서 A', Array.from({ length: 40 }, (unused, index) => heavy(index))), sourceOf('SRC-B', '합성 문서 B', [clause('C-1', '짧은 조각'), clause('C-BIG', '나'.repeat(12000))])] };
  const { batches, oversize } = batchClauses([...clauseMap(sources).values()]);
  assert.deepEqual(oversize.map(entry => entry.clauseId), ['C-BIG']);
  assert.ok(batches.every(batch => new Set(batch.map(entry => entry.sourceId)).size === 1 && batch.length <= CLAUSE_BATCH.count));
  assert.equal(batches.flat().length, 41);
  for (const batch of batches) {
    assert.ok(classifyRequest(batch).bytes <= REQUEST_LIMIT);
    for (const type of ARTIFACT_TYPES) assert.ok(extractRequest(type.id, batch).bytes <= REQUEST_LIMIT, type.id);
  }
  const studio = initialStudio(), big = { category: 'SFR', definition: '정'.repeat(2000), details: Array.from({ length: 30 }, (unused, index) => `${index} ${'세'.repeat(390)}`) };
  const items = Array.from({ length: 8 }, (unused, index) => createItem(studio, { kind: 'requirement', name: `큰 요구사항 ${index}`, fields: big, evidence: cite('C-1') }));
  const entries = items.slice(0, 6).map(item => ({ candidate: item, near: items.slice(0, 6).map(other => ({ item: other })) }));
  const merge = fitted(group => mergeRequest('requirement', group), entries);
  assert.ok(merge.bytes <= REQUEST_LIMIT && merge.used >= 1 && merge.used <= 6);
  // An entry that cannot fit even alone is an error to report, and small ones go together.
  const huge = { candidate: { ...items[0], evidence: [] }, near: Array.from({ length: 40 }, (unused, index) => ({ item: { ...items[index % 8], id: `REQ-9${index}`, name: '넘'.repeat(4000) } })) };
  assert.throws(() => fitted(group => mergeRequest('requirement', group), [huge, entries[0]]), { code: 'STUDIO_REQUEST_TOO_LARGE' });
  assert.equal(fitted(group => mergeRequest('requirement', group), items.map(item => ({ candidate: { ...item, fields: { ...item.fields, definition: '짧다', details: ['짧다'] } }, near: [] }))).used, 8);
  assert.ok(enrichRequest(createItem(studio, { kind: 'screen-def', name: '화면', fields: {}, evidence: cite('C-1') }), batches[0]).bytes <= REQUEST_LIMIT);
});

test('model replies are read defensively: only what refers to the request is kept', () => {
  const batch = [...clauses.values()];
  const result = readClassify({ clauses: [{ n: 1, requirement: false, artifacts: ['entity-def', 'bogus'] }, { n: 1, requirement: true, artifacts: [] }, { n: 9, requirement: true, artifacts: [] }, null],
    candidates: [{ category: 'ZZZ', name: '시설 예약', definition: '예약해야 한다.', details: ['검색'], clauses: [1, 1, 7] }, { category: 'SFR', name: '근거 없음', definition: '없다.', clauses: [9] }, { category: 'SFR', name: '', definition: '이름 없음', clauses: [2] }] }, batch);
  assert.deepEqual(result.tags.map(tag => [tag.clause.clauseId, tag.requirement, tag.artifacts]), [['C-1', true, ['entity-def']]]);
  assert.deepEqual(result.missing.map(entry => entry.clauseId), ['C-2', 'C-3']);
  assert.deepEqual(result.candidates.map(entry => [entry.name, entry.fields.category, entry.evidence.length]), [['시설 예약', 'SFR', 1]]);
  assert.equal(result.dropped, 2);
  // A clause called a requirement that grounds no usable candidate is not answered: it is sent again, not closed.
  assert.deepEqual(readClassify({ clauses: [{ n: 1, requirement: true, artifacts: [] }, { n: 2, requirement: false, artifacts: [] }], candidates: [] }, batch).missing.map(entry => entry.clauseId), ['C-1', 'C-3']);
  // Questions beyond what a record holds are counted, so the loss shows in the run.
  const many = readClassify({ clauses: [{ n: 1, requirement: true, artifacts: [] }], candidates: [{ category: 'SFR', name: '질문 많은 후보', definition: '있다.', clauses: [1], questions: Array.from({ length: 11 }, (unused, index) => `질문 ${index}`) }] }, batch);
  assert.deepEqual([many.candidates[0].questions.length, many.dropped], [11, 3]);
  // An extraction reply without an item list is invalid; unusable items are counted.
  assert.deepEqual([readExtract({}, 'entity-def', batch).invalid, readExtract({ items: [] }, 'entity-def', batch).invalid], [true, false]);
  // A reading that answers more than it was asked does not fill what is for a person to design.
  assert.deepEqual(readExtract({ items: [{ name: '화면', fields: { inputs: [{ name: '이용일', type: '날짜', rule: '지어낸 규칙', error: '지어낸 문구' }], services: [{ name: '지어낸 처리' }] }, clauses: [1] }] }, 'screen-def', batch).items[0].fields, { inputs: [{ name: '이용일', type: '날짜' }] });
  assert.deepEqual(readExtract({ items: [{ name: '예약', fields: {}, clauses: [2] }, { name: '', clauses: [1] }, { name: '근거 없음', clauses: [9] }] }, 'entity-def', batch), { items: [{ kind: 'entity-def', name: '예약', fields: {}, evidence: cite('C-2'), questions: [] }], dropped: 2, invalid: false });
  assert.deepEqual(readClassify(null, batch).missing.length, 3);
  const studio = initialStudio(), item = requirement(studio, '시설 예약', ['검색']), other = requirement(studio, '결제', ['결제']);
  const entries = [{ candidate: item, near: [{ item }] }, { candidate: other, near: [{ item }] }, { candidate: other, near: [{ item }] }];
  assert.deepEqual(readMerge({ decisions: [{ k: 1, action: 'same', target: item.id }, { k: 2, action: 'same', target: other.id }, { k: 3, action: 'delete', target: item.id }] }, entries).map(decision => decision.action), ['same', 'new', 'new']);
  // A record too long to show in full is shown in part, and a judgement on it is marked for a person.
  const long = requirement(studio, '긴 요구', Array.from({ length: 12 }, (unused, index) => `${index}번 ${'조건을 길게 적는다 '.repeat(20)}`));
  const built = mergeRequest('requirement', [{ candidate: item, near: [{ item: long }, { item }] }, { candidate: long, near: [{ item }] }]);
  assert.deepEqual([[...built.partial.items], built.partial.candidates], [[long.id], [false, true]]);
  const marked = readMerge({ decisions: [{ k: 1, action: 'same', target: long.id }, { k: 2, action: 'same', target: item.id }] }, [{ candidate: item, near: [{ item: long }, { item }] }, { candidate: long, near: [{ item }] }], built.partial);
  assert.deepEqual(marked.map(decision => decision.review), [true, true]);
  assert.equal(readMerge({ decisions: [{ k: 1, action: 'same', target: item.id }] }, [{ candidate: item, near: [{ item: long }, { item }] }], built.partial)[0].review, false);
  const screen = createItem(studio, { kind: 'screen-def', name: '화면', fields: { description: '사람이 쓴 설명' }, evidence: cite('C-1') });
  const enriched = readEnrich({ fields: { description: '덮어쓰려는 설명', roles: ['시민'], bogus: 1 }, clauses: [2, 99], question: '  질문  ' }, screen, batch);
  assert.deepEqual([enriched.fields.description, enriched.fields.roles, enriched.evidence.map(entry => entry.c), enriched.question], ['', ['시민'], ['C-2'], '질문']);
  // A question is sent with the record it is attached to and is compared only with its own few earlier questions.
  const asked = (id, text, record) => ({ question: { id, text }, item: record }), earlier = [asked('ISS-0001', '결제 수단은 무엇입니까?', item), asked('ISS-0002', '환불 기한은 얼마입니까?', long)];
  const compared = [{ ...asked('ISS-0003', '결제 수단을 정해 주세요.', screen), near: [earlier[0]] }, { ...asked('ISS-0004', '환불은 며칠 안에 합니까?', item), near: [earlier[1], earlier[0]] }];
  const grouping = groupRequest(compared);
  assert.deepEqual(grouping.request.data, { questions: [{ k: 1, item: '화면설계서 · 화면', text: '결제 수단을 정해 주세요.', near: ['ISS-0001'] }, { k: 2, item: '요구사항 · 시설 예약', text: '환불은 며칠 안에 합니까?', near: ['ISS-0002', 'ISS-0001'] }],
    existing: [{ id: 'ISS-0001', item: '요구사항 · 시설 예약', text: '결제 수단은 무엇입니까?' }, { id: 'ISS-0002', item: '요구사항 · 긴 요구', text: '환불 기한은 얼마입니까?' }] });
  assert.ok(grouping.bytes <= REQUEST_LIMIT);
  // An answer naming a question the entry was not compared with, an unknown number or no answer groups nothing.
  assert.deepEqual(readGroup({ decisions: [{ k: 1, same: 'ISS-0002' }, { k: 2, same: 'ISS-0001' }, { k: 7, same: 'ISS-0001' }] }, compared), [undefined, 'ISS-0001']);
  assert.deepEqual(readGroup({ decisions: [{ k: 2, same: 'ISS-0404' }, 'x', { same: 'ISS-0001' }] }, compared), [undefined, undefined]);
  // A reply with no decision list is not read as "nothing is the same": the questions are compared again.
  for (const reply of [{}, null, { decisions: 'none' }]) assert.throws(() => readGroup(reply, compared), { code: 'STUDIO_REPLY_UNUSABLE' });
});

/** What a Word document says under one heading, name by name. */
const factsUnder = (document, title) => { const { blocks } = document, from = blocks.findIndex(block => block.heading && block.text === title), rest = blocks.slice(from + 1), to = rest.findIndex(block => block.heading && block.heading <= blocks[from].heading); assert.ok(from >= 0, title); return Object.fromEntries((to < 0 ? rest : rest.slice(0, to)).flatMap(block => block.facts ?? [])); };
const texts = document => JSON.stringify(document.blocks ?? document.sheets ?? document.content);
/** The parts of a file, each checked to be well formed: every tag closed in order and no stray markup. */
async function partsOf(bytes) {
  const zip = await JSZip.loadAsync(bytes), parts = {};
  for (const [name, file] of Object.entries(zip.files)) {
    if (file.dir) continue;
    if (!/\.(?:xml|rels)$/.test(name)) { parts[name] = await file.async('nodebuffer'); continue; }
    const xml = parts[name] = await file.async('string'), open = [];
    assert.doesNotMatch(xml, /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/, name);
    for (const [, close, tag, own] of xml.replace(/^<\?xml[^>]*\?>/, '').matchAll(/<(\/?)([\w:]+)(?:\s[\w:]+="[^"<]*")*\s*(\/?)>/g)) if (close) assert.equal(open.pop(), tag, name); else if (!own) open.push(tag);
    assert.deepEqual([open, xml.split(/<[^<>]*>/).filter(text => /[<>]|&(?!(?:amp|lt|gt|quot);)/.test(text))], [[], []], name);
  }
  return parts;
}

test('documents are built from the records, and a file holds what people wrote as text', async () => {
  const studio = initialStudio();
  const risky = createItem(studio, { kind: 'requirement', name: '=HYPERLINK("x") | 표', fields: { category: 'SFR', definition: '줄\n바꿈과 <세로> & 줄', details: ['@합계'] }, evidence: cite('C-1') });
  requirement(studio, '초안으로 남는 것', ['x']);
  setItemStatus(studio, risky.id, 'confirmed');
  createItem(studio, { kind: 'entity-def', name: '예약 "건"', fields: { description: '예약', attributes: [{ name: '번호' }], relations: [{ target: '예약 "건"', cardinality: '1:N' }] }, evidence: cite('C-1') });
  const context = { project: { name: '합성 사업' }, clauses, now: NOW };
  assert.deepEqual(documentList(studio).map(entry => [entry.id, entry.format]), [['requirements', 'word'], ['requirements-sheet', 'excel'], ['rtm', 'excel'], ['function-tree', 'word'], ['entity-def', 'word'], ['attribute-def', 'excel'], ['erd', 'text'], ['screen-def', 'word'], ['work', 'excel']]);
  const list = buildDocument(studio, 'requirements-sheet', context);
  assert.deepEqual([list.filename, list.sheets.length, list.sheets[0].rows], ['요구사항목록.xlsx', 1, [['SFR-001', '=HYPERLINK("x") | 표', '', '', 'SFR', '줄 바꿈과 <세로> & 줄', '@합계', '', '', '', '', '', '합성 제안요청서 · C-1 위치']]]);
  const sheet = (await partsOf((await documentFile(list)).bytes))['xl/worksheets/sheet1.xml'];
  assert.ok(sheet.includes('t="inlineStr"><is><t xml:space="preserve">=HYPERLINK(&quot;x&quot;) | 표</t></is></c>') && !/<f[ >]/.test(sheet), 'a text that begins like a formula stays a text');
  const definition = buildDocument(studio, 'requirements', context);
  assert.deepEqual([definition.filename, factsUnder(definition, 'SFR-001 =HYPERLINK("x") | 표').정의], ['요구사항정의서.docx', '줄 바꿈과 <세로> & 줄']);
  assert.doesNotMatch(texts(definition), /초안으로 남는 것/);
  assert.ok(definition.front.facts.some(([name, value]) => name === '수록' && value === '요구사항 1건 · 초안 1건은 싣지 않음'));
  const parts = await partsOf((await documentFile(definition)).bytes);
  assert.ok(parts['word/document.xml'].includes('줄 바꿈과 &lt;세로&gt; &amp; 줄') && parts['word/header.xml'].includes('합성 사업  |  요구사항정의서  |  기준선 전'));
  const erd = buildDocument(studio, 'erd', { ...context, review: true });
  assert.match(erd.content, /E1\["예약 건"\] \{\n {4}string A1 "번호"\n {2}\}\n {2}E1 \|\|--o\{ E1 : "1:N"/);
  assert.deepEqual([erd.filename, (await documentFile(erd)).bytes.toString('utf8')], ['논리ERD(검토용).md', erd.content]);
  assert.deepEqual(buildDocument(studio, 'rtm', context).sheets[0].head, ['고유번호', '요구사항', '문서 번호', '업무 영역', '출처 문서', '기능분해도', '엔터티정의서', '화면설계서', '개발 작업', '검증 방법·기준']);
  // A deliverable without a confirmed record is still a document that opens.
  assert.match((await partsOf((await documentFile(buildDocument(studio, 'screen-def', context))).bytes))['word/document.xml'], /실을 항목이 없습니다\./);
  // A branch is drawn as stored, listed under the picture, and a person's answer is in the document.
  studio.enabled.push('business-flow');
  const flow = createItem(studio, { kind: 'business-flow', name: '예약 검토', fields: { description: '검토 흐름', participants: ['담당자'], steps: [{ order: '1', actor: '담당자', activity: '검토', next: '승인하면 2, 아니면 3' }, { order: '2', activity: '승인', next: '종료' }, { order: '3', activity: '반려' }, { order: '4', activity: '통지' }] }, evidence: cite('C-1') });
  flow.note = '반려 통지는 문자로 한다';
  const drawn = buildDocument(studio, 'business-flow', { ...context, review: true }), title = `${flow.id} 예약 검토`;
  assert.equal(factsUnder(drawn, title)['결정·메모'], '반려 통지는 문자로 한다');
  // Who does a step is never left out: where no document says it, the table asks.
  assert.deepEqual(drawn.blocks.find(block => block.head?.[0] === '단계').rows, [['1', '담당자', '검토', '승인하면 → 2단계\n아니면 → 3단계'], ['2', '확인 필요', '승인', '종료'], ['3', '확인 필요', '반려', '4단계'], ['4', '확인 필요', '통지', '종료']]);
  const { picture, caption } = drawn.blocks.find(block => block.picture);
  assert.equal(caption, '[그림] 예약 검토');
  const files = await partsOf((await documentFile(drawn)).bytes);
  assert.deepEqual([Object.keys(files).filter(name => name.startsWith('word/media/')), files['word/media/image1.png'].subarray(1, 4).toString()], [['word/media/image1.png'], 'PNG']);
  // The picture keeps its shape and stays inside the 17 cm an A4 page leaves for text.
  const [across, down] = files['word/document.xml'].match(/<wp:extent cx="(\d+)" cy="(\d+)"/).slice(1).map(Number);
  assert.ok(across <= 17 * 360000 + 2000 && Math.abs(across / down - picture.width / picture.height) < 0.001, `${across} ${down}`);
  for (const id of ['crud-matrix', 'stories', 'screen-drawings', 'package-ST-0001', 'package-SC-0404', 'design-PR-0404', 'nope', undefined]) assert.throws(() => buildDocument(studio, id, context), { code: 'STUDIO_DOCUMENT_NOT_FOUND' });
  assert.ok(fieldsOf('requirement').length > 0);
});

test('Word and Excel files stay readable whatever the records hold', async () => {
  const odd = '가\u0000나\u001f\ud800 "인용" <b> & 끝', long = '긴 글 '.repeat(12000);
  const book = await partsOf(await excelFile({ sheets: [{ name: '목록: 하나/둘', title: odd, note: '', head: Array.from({ length: 30 }, (unused, index) => `열 ${index + 1}`), rows: [[odd, 3, '', long], ['+1', '-2', '@x']] }, { name: '목록: 하나/둘', title: '둘째', note: '', head: ['번호'], rows: [], freeze: 1 }] }));
  const first = book['xl/worksheets/sheet1.xml'];
  assert.ok(first.includes('가나\ufffd &quot;인용&quot; &lt;b&gt; &amp; 끝') && first.includes('<c r="B5" s="2"><v>3</v></c>') && first.includes('<c r="C5" s="2"/>') && first.includes('<c r="AD4" s="1"') && first.includes('<autoFilter ref="A4:AD6"/>'));
  assert.ok(first.match(/<t xml:space="preserve">긴 글[^<]*/)[0].length < 32100, 'a cell holds no more than Excel reads');
  assert.deepEqual([...book['xl/workbook.xml'].matchAll(/<sheet name="([^"]+)"/g)].map(match => match[1]), ['목록  하나 둘', '목록  하나 둘 2']);
  assert.ok(!book['xl/worksheets/sheet2.xml'].includes('autoFilter'));
  const file = blocks => wordFile({ title: '문서', project: odd, version: 'BL-1', date: '2026-12-27', facts: [['작성자', '-'], ['승인자', '-'], ['작성일', '2026-12-27']], history: { head: ['버전'], rows: [] }, blocks });
  const page = (await partsOf(await file([{ heading: 1, text: '1. 첫 장', page: true }, { heading: 2, text: odd }, { heading: 3, text: '작은 제목' }, { facts: [['이름', '한 줄\n두 줄']] }, { head: ['번호', '내용'], rows: [['1', long]] }, { list: ['하나', '둘'] }, { text: '끝', note: true }])))['word/document.xml'];
  // The contents link to the two upper levels of headings, each to a place that exists.
  const links = [...page.matchAll(/w:anchor="([^"]+)"/g)].map(match => match[1]), places = [...page.matchAll(/w:bookmarkStart w:id="\d+" w:name="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual([links, places], [['part1', 'part2'], ['part1', 'part2']]);
  assert.ok(page.includes('한 줄</w:t>') && page.includes('두 줄</w:t>') && page.includes('아직 만든 기준선이 없습니다.'));
  // Only a row short enough for a page is kept in one piece.
  assert.deepEqual([...page.matchAll(/<w:tr><w:trPr>(.*?)<\/w:trPr>/g)].map(match => match[1]).slice(-2), ['<w:cantSplit/><w:tblHeader/>', '']);
  // The head of a table never stands alone at the foot of a page, and a short table of facts is not divided.
  const kept = blocks => [...blocks.matchAll(/<w:tr>.*?<\/w:tr>/g)].slice(-3).map(([row]) => row.includes('<w:keepNext/>')), own = async block => kept((await partsOf(await file([block])))['word/document.xml']);
  assert.deepEqual([await own({ head: ['번호'], rows: [['1'], ['2']] }), await own({ facts: [['이름', '값'], ['종류', '값'], ['끝', '값']] }), await own({ facts: [['이름', long], ['종류', '값'], ['끝', '값']] })], [[true, false, false], [true, true, false], [false, false, false]]);
  assert.deepEqual(columnWidths(['번호', '설명', '아주 긴 머리글'], [['SFR-001', '문장 '.repeat(40), ''], ['SFR-002', '', '']]), [9, 52, 17]);
  assert.deepEqual(columnWidths(['번호'], Array.from({ length: 20 }, (unused, index) => [index ? 'SFR-001' : 'SFR-001, SFR-002, SFR-003'])), [9], 'one long cell does not widen a column of codes');
});

test('a flow is drawn with a lane for each actor and every way out of a step, and a tree with every record', () => {
  const step = (order, actor, activity, next = '') => ({ order, actor, activity, next });
  const flow = flowGraph([step('1', '민원인', '신청 <접수>'), step('2', '담당자', '검토', '서류가 맞으면 3 / 아니면 반려 후 1 / 접수를 되돌리면 통지 후 취소 종료 / 급한 건은 먼저 본다'), step('3', '', '통지', '종료')]), { svg, width, height } = flowPicture(flow);
  for (const text of ['민원인', '담당자', '담당 미정', '신청 &lt;접수&gt;', '서류가 맞으면', '아니면 반려', '접수를 되돌리면 통지', '취소 종료', '급한 건은 먼저', '시작', '종료', '종료·예외']) assert.ok(svg.includes(`>${text}`), text);
  // One arrow in, one for each way between steps, one for the end.
  assert.equal(svg.match(/marker-end/g).length, 1 + flow.edges.length + flow.ends.length);
  assert.ok(width > 400 && width < 1100 && height > 300 && svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + width));
  // A flow whose only actor is known has one lane, and one that just goes on needs no column for exceptions.
  const plain = flowPicture(flowGraph([step('1', '담당자', '접수'), step('2', '담당자', '처리')])).svg;
  assert.deepEqual([plain.match(/>담당자</g).length, plain.includes('종료·예외'), plain.match(/marker-end/g).length], [1, false, 3]);
  assert.deepEqual(wrap('신청 접수 및 담당자 배정', 60, 12), ['신청 접수', '및 담당자', '배정']);
  assert.deepEqual([wrap('가나다라마바사', 36, 12, 2), wrap('', 60, 12)], [['가나다', '라마…'], []]);
  // Conditions that lead to the same step share an arrow and are read one under another, never one over the other.
  const shared = flowPicture(flowGraph([step('1', '창구', '받는다', '신청 → 2 / 변경 → 2 / 취소 → 종료(취소함)'), step('2', '창구', '본다', '서류가 빠짐 → 1 / 신청인이 다름 → 1 / 맞음 → 3'), step('3', '창구', '끝낸다')])).svg;
  assert.deepEqual([...['신청', '변경', '서류가 빠짐', '신청인이 다름'].map(says => shared.includes(`>· ${says}</text>`)), shared.match(/marker-end/g).length], [true, true, true, true, 6]);
  const places = [...shared.matchAll(/<text x="([^"]+)" y="([^"]+)"/g)].map(([, x, y]) => `${x}/${y}`);
  assert.equal(new Set(places).size, places.length, 'no two texts stand in the same place');
  // A long condition is written out: the arrow to the next lane turns below its last line, and in the last lane it stays inside the picture.
  const long = '접수한 서류를 모두 확인했고 빠진 것이 없으며 신청인 본인이 맞음', { svg: wide, width: room } = flowPicture(flowGraph([step('1', '창구', '본다', `${long} → 2`), step('2', '팀장', '정한다', `${long} → 3`), step('3', '창구', '알린다')]));
  const labels = [...wide.matchAll(/<text x="([^"]+)" y="([^"]+)" font-size="11(?:\.\d+)?" text-anchor="start"[^>]*>([^<]+)</g)].map(([, x, y, text]) => [Number(x), Number(y), text]), [near, far] = [...new Set(labels.map(([x]) => x))].map(x => labels.filter(([at]) => at === x));
  assert.deepEqual([near, far].map(lines => lines.map(([, , text]) => text).join(' ')), [long, long]);
  const turn = Number(wide.match(new RegExp(`M${near[0][0] - 8} [\\d.]+V([\\d.]+)H`))[1]);
  assert.ok(near.length > 2 && near.at(-1)[1] < turn, 'the line does not cross the words');
  assert.ok(far.every(([x, , text]) => x + text.length * 11 <= room), 'nothing is cut off at the edge');
  // What follows the last step is written but names no step: the picture does not say that it ends there, and neither does the table.
  const open = flowGraph([step('1', '창구', '받는다'), step('2', '창구', '본다', '보완 여부 확인')]);
  assert.deepEqual([flowPicture(open).svg.includes('>종료</text>'), waysOf(open)], [false, [['2단계'], ['보완 여부 확인']]]);
  const tree = treePicture({ name: '전체', children: [{ name: '예약 & 이용', children: [{ name: '접수', children: [] }, { name: '취소', children: [] }] }, { name: '정산', children: [] }] });
  for (const name of ['전체', '예약 &amp; 이용', '접수', '취소', '정산']) assert.ok(tree.svg.includes(`>${name}</text>`), name);
  assert.equal(tree.svg.match(/<rect /g).length, 6, 'a box for each record on a white ground');
});

test('answers must fit whole before any grouped question closes', () => {
  const studio = initialStudio();
  for (const name of ['예약', '결제']) raiseQuestions(studio, requirement(studio, name, ['조건']), [name + ' 기한은?'], cite('C-1'), NOW);
  const [first, second] = studio.issues, group = [first.id, second.id];
  groupQuestion(studio, first.id); groupQuestion(studio, second.id, first.id);
  const before = structuredClone(studio), answer = '가'.repeat(FIELD_LIMITS.listItem);
  assert.throws(() => resolveIssue(studio, first.id, { note: answer + '나', group }), { code: 'STUDIO_ANSWER_TOO_LONG' });
  assert.deepEqual(studio, before);
  resolveIssue(studio, first.id, { note: ' ' + answer + ' ', group });
  for (const issue of studio.issues) assert.deepEqual([issue.open, issue.resolution], [0, answer]);
  validateStudio(studio);
});

test('deciding a conflict leaves the rest of the document as a proposal, whichever statement is chosen', () => {
  for (const choice of ['keep', 'adopt']) {
    const studio = initialStudio(), target = requirement(studio, '이용료 결제', ['승인 후 24시간 안에 결제한다.', '카드로 결제한다.'], cite('C-1'));
    const added = addCandidate(studio, { kind: 'requirement', name: target.name, evidence: cite('C-2'), questions: ['환불 기한은 언제입니까?'],
      fields: { category: 'PER', definition: '다르게 쓴 정의', verification: '결제 내역을 확인한다.', details: ['승인 후 48시간 안에 결제한다.', '카드로 결제한다.', '결제에 실패하면 예약을 취소한다.'], outputs: ['영수증'] } });
    settleCandidate(studio, added.id, { action: 'conflict', target: target.id, field: 'details', existing: '승인 후 24시간 안에 결제한다.', incoming: '승인 후 48시간 안에 결제한다.', note: '기한이 다르다' }, NOW);
    // What the document left open is asked, as it is when a document agrees.
    assert.deepEqual(studio.issues.map(issue => [issue.kind, issue.text]), [['conflict', '기한이 다르다'], ['question', '환불 기한은 언제입니까?']]);
    assert.equal(studio.proposals.length, 0, 'nothing is offered while the conflict is open');
    resolveIssue(studio, studio.issues[0].id, { choice });
    assert.deepEqual(target.fields.details, [choice === 'keep' ? '승인 후 24시간 안에 결제한다.' : '승인 후 48시간 안에 결제한다.', '카드로 결제한다.']);
    // Neither statement in dispute is offered again, nor what the record already says or words in its own way.
    assert.deepEqual(studio.proposals.map(entry => [entry.itemId, entry.fields.category, entry.fields.definition, entry.fields.verification, entry.fields.details, entry.fields.outputs, entry.evidence]),
      [[target.id, '', '', '결제 내역을 확인한다.', ['결제에 실패하면 예약을 취소한다.'], ['영수증'], cite('C-2')]]);
    assert.equal(validateStudio(studio), true);
  }
});

test('what a decided conflict leaves is offered whole even when the record has no room, and nothing is offered when nothing is left', () => {
  const studio = initialStudio(), full = requirement(studio, '가득 찬 요구', Array.from({ length: FIELD_LIMITS.listItems }, (unused, index) => `조건 ${index}`));
  const conflict = (target, details, decision) => { settleCandidate(studio, candidate(studio, target.name, details).id, { action: 'conflict', target: target.id, field: 'details', note: '다르다', ...decision }, NOW); return studio.issues.at(-1); };
  resolveIssue(studio, conflict(full, ['다른 조건', '새 조건 하나', '새 조건 둘'], { existing: '조건 0', incoming: '다른 조건' }).id, { choice: 'keep' });
  assert.deepEqual(studio.proposals.map(entry => entry.fields.details), [['새 조건 하나', '새 조건 둘']]);
  // A quotation that drops a full stop still names the entry that was turned down.
  const due = requirement(studio, '마침표', ['승인 후 24시간 안에 결제한다.']);
  resolveIssue(studio, conflict(due, ['승인 후 48시간 안에 결제한다.', '카드 전표를 보관한다.'], { existing: '승인 후 24시간 안에 결제한다.', incoming: '승인 후 48시간 안에 결제한다' }).id, { choice: 'keep' });
  assert.deepEqual([studio.proposals.at(-1).fields.details, studio.proposals.pop().unsure], [['카드 전표를 보관한다.'], undefined]);
  // The quoted statement may join several entries of the document; none of them comes back.
  const joined = requirement(studio, '묶인 요구', ['사진은 옮기지 않는다.']);
  resolveIssue(studio, conflict(joined, ['사진은 모두 옮긴다.', '첨부는 옮기지 않는다.'], { existing: '사진은 옮기지 않는다.', incoming: '사진은 모두 옮긴다.; 첨부는 옮기지 않는다.' }).id, { choice: 'keep' });
  assert.equal(studio.proposals.length, 1);
  // The program's own notice of a full field shows everything it could not add, so keeping the record as it is declines all of it.
  settleCandidate(studio, candidate(studio, full.name, ['넘치는 조건']).id, { action: 'same', target: full.id }, NOW);
  resolveIssue(studio, studio.issues.at(-1).id, { choice: 'keep' });
  assert.equal(studio.proposals.length, 1);
  assert.equal(validateStudio(studio), true);
});

test('an entry the quotation only contains is not what was turned down, and is offered', () => {
  const left = (kind, held, fields, decision, choice) => {
    const studio = initialStudio(), target = createItem(studio, { kind, name: '접수 처리', fields: held, evidence: cite('C-1') });
    settleCandidate(studio, addCandidate(studio, { kind, name: target.name, fields, evidence: cite('C-3'), questions: [] }).id, { action: 'conflict', target: target.id, note: '다르다', ...decision }, NOW);
    resolveIssue(studio, studio.issues[0].id, { choice });
    assert.equal(validateStudio(studio), true);
    return studio.proposals.map(entry => [entry.fields, entry.unsure]);
  };
  const details = (entries, incoming, choice = 'keep') => left('requirement', { category: 'SFR', definition: '정의', details: ['시스템 담당자'] }, { category: 'SFR', definition: '정의', details: entries }, { field: 'details', existing: '시스템 담당자', incoming }, choice).map(([fields, unsure]) => [fields.details, unsure]);
  for (const choice of ['keep', 'adopt']) assert.deepEqual(details(['부서 관리자', '관리자'], '부서 관리자', choice), [[['관리자'], undefined]], choice);
  // Several entries quoted as one are all turned down, but one that merely sits inside them is not.
  assert.deepEqual(details(['사진은 모두 옮긴다.', '첨부는 옮기지 않는다.', '표를 만든다.'], '사진은 모두 옮긴다.; 첨부는 옮기지 않는다.'), [[['표를 만든다.'], undefined]]);
  assert.deepEqual(details(['사진은 모두 옮긴다.', '사진', '첨부는 옮기지 않는다.'], '사진은 모두 옮긴다.; 첨부는 옮기지 않는다.'), [[['사진은 모두 옮긴다.', '사진', '첨부는 옮기지 않는다.'], 1]]);
  assert.deepEqual(details(['관리자', '영수증을 보낸다.'], '관리자만 승인한다.'), [[['관리자', '영수증을 보낸다.'], 1]]);
  assert.deepEqual(details(['연 1.5%', '연 15%'], '연 1.5%'), [[['연 15%'], undefined]]);
  // It could be the two short entries or a part of the long one, so all of them are kept.
  assert.deepEqual(details(['부서', '관리자', '부서 관리자만 접근'], '부서 관리자'), [[['부서', '관리자', '부서 관리자만 접근'], 1]]);
  // The dispute is about one field; the same words in another field stand on their own.
  const process = (fields, decision, held = { actor: '시스템 관리자' }) => left('process-def', { description: '접수한다', ...held }, fields, decision, 'keep').map(([rest, unsure]) => [rest.actor, rest.inputs, rest.outputs, unsure]);
  const actor = { field: 'actor', existing: '시스템 관리자', incoming: '부서 관리자' };
  assert.deepEqual(process({ actor: '부서 관리자', inputs: ['부서', '부서 관리자'] }, actor), [['', ['부서', '부서 관리자'], [], undefined]]);
  assert.deepEqual(process({ actor: '부서 관리자 또는 담당자', inputs: ['접수증'] }, actor), [['', ['접수증'], [], undefined]]);
  // Where the disputed field does not say it, or no field is known and two do, a person has to look.
  assert.deepEqual(process({ actor: '담당자', inputs: ['부서 관리자'] }, actor), [['', ['부서 관리자'], [], 1]]);
  assert.deepEqual(process({ inputs: ['부서 관리자만 접근'], outputs: ['부서', '관리자'] }, { field: 'inputs', existing: '담당자', incoming: '부서 관리자' }, { inputs: ['담당자'] }), [['', ['부서 관리자만 접근'], ['부서', '관리자'], 1]]);
  const unknown = { existing: '시스템관리자', incoming: '부서 관리자' };
  assert.deepEqual(process({ inputs: ['부서 관리자'], outputs: ['부서 관리자'] }, unknown), [['', ['부서 관리자'], ['부서 관리자'], 1]]);
  assert.deepEqual(process({ inputs: ['부서 관리자만 접근'], outputs: ['부서', '관리자'] }, unknown), [['', ['부서 관리자만 접근'], ['부서', '관리자'], 1]]);
  assert.deepEqual(process({ outputs: ['부서', '관리자'] }, unknown), [['', [], ['부서', '관리자'], 1]]);
  assert.deepEqual(process({ actor: '부서 관리자', inputs: ['부서 관리자', '접수증'] }, unknown), [['', ['접수증'], [], undefined]]);
});

test('when a quotation is worded like no entry, nothing is dropped on a guess and the offer is not taken with the others', () => {
  const studio = initialStudio(), due = requirement(studio, '이용료 결제', ['승인 후 24시간 안에 결제한다.']), offered = ['승인일로부터 이틀 이내에 대금을 납부한다.', '승인 후 48시간 내 결제 안내문을 발송한다.'];
  settleCandidate(studio, candidate(studio, due.name, offered).id, { action: 'conflict', target: due.id, field: 'details', existing: due.fields.details[0], incoming: '승인 후 48시간 내 결제', note: '기한이 다르다' }, NOW);
  resolveIssue(studio, studio.issues[0].id, { choice: 'keep' });
  // The notice reads most like the quotation, but it is not what was turned down.
  assert.deepEqual([studio.proposals.map(entry => [entry.fields.details, entry.unsure]), validateStudio(studio)], [[[offered, 1]], true]);
  settleCandidate(studio, candidate(studio, due.name, ['영수증을 보낸다.'], cite('C-2')).id, { action: 'same', target: due.id, review: true }, NOW);
  assert.throws(() => acceptProposals(studio, due.id, studio.proposals.map(entry => entry.id)), { code: 'STUDIO_ITEM_CONFLICT' });
  acceptProposals(studio, due.id, [studio.proposals[1].id]);
  assert.deepEqual([due.fields.details, studio.proposals.length], [['승인 후 24시간 안에 결제한다.', '영수증을 보낸다.'], 1]);
  decideProposal(studio, studio.proposals[0].id, true);
  assert.equal(due.fields.details.length, 4, 'a person can still take it');
  assert.throws(() => validateStudio({ ...studio, proposals: [{ id: 'PRP-0009', itemId: due.id, fields: normalizeFields('requirement', {}), evidence: [], createdAt: NOW, unsure: 0 }] }), { code: 'STUDIO_STATE_INVALID' });
});

test('replacing one detail with several cannot drop the last detail', () => {
  const studio = initialStudio(), details = Array.from({ length: FIELD_LIMITS.listItems }, (_, i) => '조건 ' + i);
  const target = requirement(studio, '예약', details), incoming = '가'.repeat(FIELD_LIMITS.listItem + 1);
  const next = candidate(studio, target.name, [incoming]);
  settleCandidate(studio, next.id, { action: 'conflict', target: target.id, field: 'details', existing: details[0], incoming, note: '다른 조건' }, NOW);
  const before = structuredClone(studio);
  assert.throws(() => resolveIssue(studio, studio.issues[0].id, { choice: 'adopt' }), { code: 'STUDIO_FIELD_NO_ROOM' });
  assert.deepEqual(studio, before);
  validateStudio(studio);
});

test('a decision in a full requirement’s note reaches the exports and the package a developer gets', () => {
  const studio = initialStudio(), answer = '사용 기한은 일주일이다.';
  const item = requirement(studio, '예약', Array.from({ length: FIELD_LIMITS.listItems }, (_, i) => '조건 ' + i));
  setItemStatus(studio, item.id, 'confirmed');
  raiseQuestions(studio, item, ['기한은?'], cite('C-1'), NOW);
  resolveIssue(studio, studio.issues[0].id, { note: answer });
  assert.equal(item.note, answer);
  assert.equal(baselineItem(item).note, answer);
  const { screens: [screen] } = seedDesign(studio, { answers: [item.id] });
  for (const id of ['requirements', 'requirements-sheet', `package-${screen.id}`]) assert.ok(texts(buildDocument(studio, id, { project: { name: '시설' }, clauses, now: NOW })).includes(answer), id);
  validateStudio(studio);
});

const usesOf = studio => termReport(studio).map(term => [term.old, term.uses.map(use => [use.itemId, use.fields]), term.kept]);

test('a replaced word is found in every live record however it is spaced or cased, and only as a whole word', () => {
  const studio = initialStudio();
  studio.enabled = ['function-tree', 'process-def'];
  const linked = requirement(studio, '연계 송신', ['장비 변경분을 basis로 보낸다.']);
  const spaced = createItem(studio, { kind: 'function-tree', name: 'DBLink 조회', fields: { description: '다른 스키마를 조회한다.' }, evidence: cite('C-2') });
  const row = createItem(studio, { kind: 'process-def', name: '배치', fields: { steps: ['BASIS 송신: 결과를 남긴다.'], rules: ['BASISX와 XBASIS는 다른 이름이다.'] }, evidence: cite('C-2') });
  const retired = requirement(studio, '제외한 BASIS 요구', ['BASIS']), off = createItem(studio, { kind: 'entity-def', name: 'BASIS 연계', fields: {}, evidence: cite('C-2') });
  setItemStatus(studio, retired.id, 'retired');
  assert.equal(studio.terms, undefined, 'a workspace that never used this keeps its shape');
  const basis = saveTerm(studio, { old: '  BASIS ', now: 'SAP(EAI)', note: '10월 결정' }, NOW);
  saveTerm(studio, { old: 'db  link', now: '' }, NOW);
  assert.deepEqual([basis.old, basis.now, basis.note], ['BASIS', 'SAP(EAI)', '10월 결정']);
  assert.deepEqual(usesOf(studio), [['BASIS', [[linked.id, ['세부 내용']], [row.id, ['문서에서 찾은 절차 문장']]], 0], ['db link', [[spaced.id, ['이름']]], 0]]);
  assert.ok(termReport(studio)[0].uses[0].excerpt.includes('장비 변경분을 basis로 보낸다.'));
  // What is shown is the text as it is written, though the search reads ③ as 3 and full-width letters as plain ones.
  linked.fields.details[0] = '③ 장비 변경분을 ＢＡＳＩＳ로 보낸다.';
  assert.equal(termReport(studio)[0].uses[0].excerpt, '③ 장비 변경분을 ＢＡＳＩＳ로 보낸다.');
  assert.equal(validateStudio(studio), true);
  // Turning the deliverable on brings its records into the check; the note a person wrote is read as well.
  studio.enabled.push('entity-def'); spaced.note = 'BASIS 종료와 무관';
  assert.deepEqual(usesOf(studio)[0][1], [[linked.id, ['세부 내용']], [spaced.id, ['메모']], [row.id, ['문서에서 찾은 절차 문장']], [off.id, ['이름']]]);
});

test('a word that is part of its own replacement is not reported where the replacement is written', () => {
  const studio = initialStudio(), item = requirement(studio, '월계획', ['스케줄 월계획을 조회한다.', '스케줄은 사람이 정한다.']);
  saveTerm(studio, { old: '스케줄', now: '스케줄 월계획' }, NOW);
  assert.deepEqual(termReport(studio)[0].uses.map(use => [use.itemId, use.excerpt]), [[item.id, '스케줄은 사람이 정한다.']]);
  item.fields.details.pop();
  assert.deepEqual(termReport(studio)[0].uses, []);
});

test('a use a person decided to keep is not asked again until the wording around it changes', () => {
  const studio = initialStudio(), kept = requirement(studio, '이력 조회', ['BASIS에서 옮긴 이력을 조회한다.', '최근 1년을 본다.']), other = requirement(studio, '송신', ['BASIS로 보낸다.']);
  const term = saveTerm(studio, { old: 'BASIS', now: 'SAP' }, NOW);
  // The request names what was on screen: a record changed since, or one that no longer uses the word, changes nothing.
  for (const shown of [[{ id: kept.id, rev: 9 }], [{ id: kept.id, rev: 1 }, { id: 'REQ-9999', rev: 1 }]]) assert.throws(() => keepTermUses(studio, term.id, shown), { code: 'STUDIO_ITEM_CONFLICT' });
  assert.deepEqual(studio.terms[0].kept, []);
  keepTermUses(studio, term.id, [{ id: kept.id, rev: 1 }]);
  assert.deepEqual(usesOf(studio), [['BASIS', [[other.id, ['세부 내용']]], 1]]);
  assert.equal(validateStudio(studio), true);
  kept.fields.details[1] = '최근 3년을 본다.';
  assert.equal(termReport(studio)[0].uses.length, 1, 'an edit elsewhere on the record keeps the decision');
  kept.fields.details[0] = 'BASIS에서 이력을 받는다.';
  assert.deepEqual(usesOf(studio), [['BASIS', [[kept.id, ['세부 내용']], [other.id, ['세부 내용']]], 0]]);
  keepTermUses(studio, term.id, [{ id: kept.id, rev: 1 }]);
  assert.equal(studio.terms[0].kept.length, 1, 'the later decision takes the place of the earlier one');
  // Rewording the replacement keeps what was decided; watching another word starts over.
  saveTerm(studio, { id: term.id, old: 'basis', now: 'SAP(EAI)' }, NOW);
  assert.equal(studio.terms[0].kept.length, 1);
  saveTerm(studio, { id: term.id, old: '이력', now: '' }, NOW);
  assert.deepEqual([studio.terms[0].id, studio.terms[0].kept], [term.id, []]);
  removeTerm(studio, term.id);
  assert.equal(studio.terms, undefined);
  assert.throws(() => removeTerm(studio, term.id), { code: 'STUDIO_TERM_NOT_FOUND' });
});

test('a word that cannot be watched is refused whole, and a malformed list is not accepted', () => {
  const studio = initialStudio();
  for (const old of ['', ' 가 ', undefined, 7]) assert.throws(() => saveTerm(studio, { old, now: '' }, NOW), { code: 'STUDIO_TERM_TOO_SHORT' });
  assert.throws(() => saveTerm(studio, { old: '가'.repeat(61), now: '' }, NOW), { code: 'STUDIO_TERM_TOO_LONG' });
  assert.throws(() => saveTerm(studio, { old: '출고 정보', now: '나'.repeat(121) }, NOW), { code: 'STUDIO_TERM_TOO_LONG' });
  assert.throws(() => saveTerm(studio, { old: '출고 정보', now: '', note: '다'.repeat(401) }, NOW), { code: 'STUDIO_TERM_TOO_LONG' });
  assert.throws(() => saveTerm(studio, { old: '출고 정보', now: '출고정보' }, NOW), { code: 'STUDIO_TERM_SAME' });
  assert.throws(() => saveTerm(studio, { id: 'TRM-0001', old: '출고 정보', now: '' }, NOW), { code: 'STUDIO_TERM_NOT_FOUND' });
  assert.equal(studio.terms, undefined);
  const term = saveTerm(studio, { old: '출고 정보', now: '' }, NOW);
  assert.throws(() => saveTerm(studio, { old: '출고정보', now: '입출고 목록' }, NOW), { code: 'STUDIO_TERM_EXISTS' });
  assert.equal(validateStudio(studio), true);
  const broken = [{ ...term, extra: 1 }, { ...term, old: ' 출고 정보' }, { ...term, old: '가' }, { ...term, now: 3 }, { ...term, note: null }, { ...term, id: '' }, { ...term, kept: [{ i: 'REQ-0001', h: 'x' }] },
    { ...term, kept: [{ i: 'REQ-0001', h: '0123456789ab' }, { i: 'REQ-0001', h: '0123456789ab' }] }, { ...term, createdAt: 1 }];
  for (const entry of broken) assert.throws(() => validateStudio({ ...studio, terms: [entry] }), { code: 'STUDIO_STATE_INVALID' }, JSON.stringify(entry));
  for (const terms of [null, {}, [], [term, { ...term, id: 'TRM-0002' }]]) assert.throws(() => validateStudio({ ...studio, terms }), { code: 'STUDIO_STATE_INVALID' });
});

test('dates written in a clause are read in one form, latest first, and impossible dates are left out', () => {
  assert.deepEqual(clauseDates('2026.9.4 착수, 2026-10-26 결정(2026년 10월 26일 회의), 2026-30-03, 2026-02-31, 문서번호 1202610-26, 2026/11/06 변경, 2025-01-02'), ['2026-11-06', '2026-10-26', '2026-09-04']);
  assert.deepEqual(clauseDates('날짜가 없는 조각'), []);
});

/* ---------- ties between records, flows and the two editions of a document ---------- */
// Half past one in the morning in Korea, still the day before by the clock of the stored moment.
const LATE = '2026-12-26T16:30:00.000Z';
/** A store over one document made of the given clauses. */
const written = (...texts) => {
  const clauses = clauseMap({ sources: [sourceOf('SRC-1', '합성 정의서.md', texts.map((text, index) => clause(`C-${index + 1}`, text)))] }), studio = initialStudio();
  studio.enabled = ['function-tree', 'process-def', 'entity-def', 'screen-def', 'program-list', 'menu-tree', 'table-def'];
  const cite = numbers => numbers.map(number => { const entry = clauses.get(`SRC-1/C-${number}`); return { s: entry.sourceId, c: entry.clauseId, h: entry.hash }; });
  const add = (kind, name, fields, at = []) => createItem(studio, { kind, name, fields: { description: name, ...fields }, evidence: cite(at), origin: 'user' });
  const requirement = (name, fields, at) => add('requirement', name, { category: 'SFR', definition: name, details: [name], ...fields }, at);
  const names = item => createRelations(studio, clauses)(item).map(other => other.name);
  return { studio, clauses, add, requirement, names, near: item => createRelations(studio, clauses).near(item).map(other => other.name) };
};

test('a cell holds numbers only when nothing else is written in it', () => {
  assert.deepEqual(cellNumbers(' REQ-F-020, `REQ-F-068` '), ['REQ-F-020', 'REQ-F-068']);
  assert.deepEqual(cellNumbers('REQ-F-062·065, FN-01'), ['REQ-F-062', 'REQ-F-065', 'FN-01']);
  assert.deepEqual(cellNumbers('FN-004~006, FN-296'), [{ prefix: 'FN-', from: 4, to: 6 }, 'FN-296']);
  for (const text of ['', '—', '3', 'REQ-F-020 참고', '예약', 'FN-004~REQ-006', 'FN-1~2~3']) assert.equal(cellNumbers(text), null, text);
});

test('a table row that puts numbers side by side ties the records, and a clause they merely share does not', () => {
  // The second row is cut in two by the clause boundary; the change note names every number in one sentence.
  const app = written('| 번호 | 화면 | 요구사항 |\n|---|---|---|\n| SCR-01 | 신청서 작성 | REQ-01 |\n| SCR-02 | 결과 조회 | REQ-', '02~03 |', '변경 이력: SCR-01 → REQ-01 · SCR-02 → REQ-02, REQ-03, REQ-04 를 고쳤다.');
  const [apply, view, cancel, other] = ['시설 예약', '승인 알림', '취소 처리', '통계 산출'].map((name, index) => app.requirement(name, { refs: [`REQ-0${index + 1}`] }, [1, 3]));
  const write = app.add('screen-def', '신청서 작성', { code: 'SCR-01' }, [1, 3]), result = app.add('screen-def', '결과 조회', { code: 'SCR-02' }, [1, 3]);
  assert.deepEqual([app.names(write), app.names(result), app.names(other)], [[apply.name], [view.name, cancel.name], []]);
  assert.deepEqual(app.near(write), [view.name, cancel.name, other.name]);
  // Without the documents only what a person linked is left.
  saveItem(app.studio, { id: other.id, name: other.name, fields: other.fields, links: [write.id], rev: other.rev });
  assert.deepEqual(createRelations(app.studio)(write).map(item => item.name), [other.name]);
  assert.deepEqual(app.names(write), [apply.name, other.name]);
  assert.deepEqual(crossChecks(app.studio, createRelations(app.studio, app.clauses))['screen-def'], undefined);
  setItemStatus(app.studio, view.id, 'confirmed');
  assert.deepEqual(crossChecks(app.studio)['screen-def'], ['확정된 기능 요구사항 SFR-001 ‘승인 알림’에 연결된 화면이 없습니다.']);
});

test('a step that lists numbers of several series ties them, and records with the same number are the same thing', () => {
  const app = written('| 단계 | 활동 | 관련 |\n| 1 | 예약 접수 | REQ-07, ENT-03 |');
  const booking = app.requirement('시설 예약', { refs: ['REQ-07'] }), entity = app.add('entity-def', '예약 건', { refs: ['ENT-03'] }), table = app.add('table-def', 'TB_RSV', { refs: ['ENT-03'] });
  assert.deepEqual([app.names(booking), app.names(table)], [[entity.name, table.name], [booking.name, entity.name]]);
  const listed = written('| 규칙 | 모든 절차에 적용 | PROC-RSV-01, PROC-PAY-01, REQ-01 |'), reserve = listed.add('process-def', '예약 접수', { refs: ['PROC-RSV-01'] }), pay = listed.add('process-def', '이용료 결제', { refs: ['PROC-PAY-01'] }), rule = listed.requirement('공통 규칙', { refs: ['REQ-01'] });
  assert.deepEqual([listed.names(reserve), listed.names(rule)], [[rule.name], [reserve.name, pay.name]], 'a list of one series ties nothing within it');
});

test('a field that names another record ties them, and a program serves the requirements of its screen', () => {
  const app = written('본문');
  const booking = app.requirement('시설 예약'), screen = app.add('screen-def', '예약 신청 화면', { code: 'SCR-07' });
  const program = app.add('program-list', 'ReservationPage', { screen: 'SCR-07 (예약 › 신청)', tables: ['TB_RSV'] }), menu = app.add('menu-tree', '예약', { screen: '예약신청 화면' }), table = app.add('table-def', 'TB_RSV');
  saveItem(app.studio, { id: screen.id, name: screen.name, fields: screen.fields, links: [booking.id], rev: screen.rev });
  assert.deepEqual([app.names(program), app.names(menu)], [[booking.name, screen.name, table.name], [booking.name, screen.name]]);
  assert.deepEqual(app.names(table), [program.name], 'a table is not tied to what its program serves');
  // While the screen is a draft, a document that names confirmed records only does not show the tie that runs through it.
  for (const item of [booking, program]) item.status = 'confirmed';
  const related = createRelations(app.studio), confirmed = item => related(item, other => other.status === 'confirmed').map(other => other.name), served = () => buildDocument(app.studio, 'program-list', { clauses: app.clauses, now: LATE }).sheets[0].rows[0].join();
  assert.deepEqual([confirmed(program), confirmed(booking), served().includes(booking.name)], [[], [], false]);
  screen.status = 'confirmed';
  assert.deepEqual([confirmed(program), served().includes(booking.name)], [[booking.name, screen.name], true]);
  // A longer number is another screen's.
  const twin = app.add('program-list', 'ReservationPopup', { screen: 'SCR-07-A (예약 팝업)' });
  assert.deepEqual(app.names(twin), []);
});

test('without numbers, a shared sentence or a name that reads alike ties records only where nothing firmer does', () => {
  const app = written('시설 예약 신청은 예약 신청 화면에서 받는다.\n이용료 결제는 따로 정한다.\n통계도 낸다.', '환불은 3일 안에 한다.');
  const booking = app.requirement('시설 예약 신청', {}, [1]), pay = app.requirement('이용료 결제', {}, [1]), refund = app.requirement('환불 처리', {}, [2]);
  const screen = app.add('screen-def', '예약 신청 화면', {}, [1]), payment = app.add('screen-def', '이용료 결제 내역', {}, [1]), money = app.add('screen-def', '돌려받기', {}, [2]);
  assert.deepEqual([app.names(screen), app.near(screen)], [[booking.name], [pay.name]]);
  assert.deepEqual(app.names(payment), [pay.name], 'the names read alike');
  assert.deepEqual(app.names(money), [refund.name], 'no other record cites that clause');
  // Once the two have firmer ties of that kind the resemblance no longer counts.
  saveItem(app.studio, { id: payment.id, name: payment.name, fields: payment.fields, links: [refund.id], rev: payment.rev });
  assert.deepEqual(app.names(payment), [pay.name, refund.name], 'the requirement still has nothing firmer');
  saveItem(app.studio, { id: pay.id, name: pay.name, fields: pay.fields, links: [screen.id], rev: pay.rev });
  assert.deepEqual([app.names(payment), app.near(payment)], [[refund.name], [booking.name, pay.name]]);
  // An everyday word names a record only where it has a cell to itself.
  const short = written('| 접수 | 신청을 받아 접수한다 |\n| 심사 | 접수 순서대로 본다 |'), step = short.requirement('접수', {}, [1]), judge = short.requirement('심사', {}, [1]), take = short.add('function-tree', '접수', {}, [1]), look = short.add('function-tree', '심사', {}, [1]);
  assert.deepEqual([short.names(take), short.names(look)], [[step.name], [judge.name]]);
});

test('a number the model gives is kept only when the clauses it cites hold it', () => {
  const app = written('REQ-01 시설을 예약한다. (REQ-02 참고)', 'FN-07 예약 접수'), batch = [...app.clauses.values()], refs = ['REQ-01', ' ', 'REQ-99', 'FN-07', 3];
  assert.ok(classifyRequest(batch).schema.properties.candidates.items.properties.refs);
  assert.deepEqual(readClassify({ clauses: [], candidates: [{ category: 'SFR', name: '시설 예약', definition: '예약해야 한다.', refs, clauses: [1] }, { category: 'SFR', name: '번호 없음', definition: '해야 한다.', clauses: [2] }] }, batch).candidates.map(entry => entry.fields.refs), [['REQ-01'], []]);
  assert.deepEqual(readExtract({ items: [{ name: '예약 접수', fields: { refs, description: '설명' }, clauses: [2] }, { name: '빈 응답', clauses: [2] }] }, 'function-tree', batch).items.map(entry => entry.fields), [{ refs: ['FN-07'], description: '설명' }, undefined]);
  assert.deepEqual(readEnrich({ fields: { refs }, clauses: [1, 2] }, app.add('function-tree', '예약 접수'), batch).fields.refs, ['REQ-01', 'FN-07']);
  // Part of a longer number is not that number, and the official number of a screen is held to the same rule.
  const near = written('REQ-010 예약, XREQ-02, REQ-03-A 와 (REQ-04)·REQ-05을 본다. SCR-RSV-0011', 'SCR-RSV-002 예약 목록'), clausesOf = [...near.clauses.values()];
  const read = (kind, fields, cited) => readExtract({ items: [{ name: '항목', fields, clauses: cited }] }, kind, clausesOf).items[0].fields;
  assert.deepEqual(read('function-tree', { refs: ['REQ-01', 'REQ-02', 'REQ-03', 'REQ-04', 'REQ-05', 'REQ-010'] }, [1]).refs, ['REQ-04', 'REQ-05', 'REQ-010']);
  assert.deepEqual([read('screen-def', { code: 'SCR-RSV-001', description: '목록' }, [1]).code, read('screen-def', { code: 'SCR-RSV-002' }, [2]).code], ['', 'SCR-RSV-002']);
  assert.deepEqual(['PR-01 접수', '(PR-01)', 'PR-01.', 'PR-01-A', 'PR-01_A', 'PR-01.1', 'PR-010', 'XPR-01', ''].map(line => holdsNumber(line, 'PR-01')), [true, true, true, false, false, false, false, false, false]);
  // A reading cannot fill what is put in order once, even when a reply holds it.
  assert.deepEqual(['procedure', 'exceptions', 'ending'].filter(key => key in read('process-def', { description: '접수', procedure: [{ order: '1', activity: '받는다' }], exceptions: [{ when: '없음' }], ending: '끝' }, [1])), []);
});

test('a procedure is read into one order with who acts, and what the documents do not say becomes a question', () => {
  const app = written('접수·이전 절차', '예외 EX-05 거절'), item = app.add('process-def', '작업 이전', { actor: '기사', steps: ['요청한다', '이전을 요청한다', '규칙 번호 BR-06'], rules: ['상대가 받아야 옮긴다'] }), batch = [...app.clauses.values()];
  const screens = [app.add('screen-def', '이전 요청 화면', { code: 'SCR-31', description: '이전을 요청한다.' }), app.add('screen-def', '이전 응답 화면', { description: '응답한다.' })], built = procedureRequest({ item, flows: [], screens }, batch);
  assert.deepEqual(built.request.data.screens, [{ n: 1, code: 'SCR-31', name: '이전 요청 화면', does: '이전을 요청한다.' }, { n: 2, name: '이전 응답 화면', does: '응답한다.' }]);
  assert.deepEqual([built.request.phase, built.request.data.sentences.length, built.clauses.length, built.bytes <= REQUEST_LIMIT, JSON.stringify([extractRequest('process-def', batch), enrichRequest(item, batch)]).includes('procedure')], ['studio-procedure', 3, 2, true, false], 'reading a document never fills a settled field');
  const step = (actor, text, more = {}) => ({ actor, kind: 'do', text, ways: [], inputs: '', outputs: '', clauses: [1], question: '', ...more });
  const reply = { ending: '옮겨지거나 그대로 남는다.', left: [3], exceptions: [{ code: 'EX-05', step: 3, when: '상대가 거절한다.', action: '시스템이 그대로 둔다.', shown: '「거절했습니다.」', clauses: [2] }, { code: '', step: 9, when: '이유 없음', action: '', clauses: [] }], steps: [
    step('기사', '작업을 넘기겠다고 요청한다', { screen: 1 }), step('상대 기사', '응답한다.', { ways: [{ when: '', step: 3, end: '' }], screen: 2 }), step('시스템', '받겠다고 했는가', { kind: 'ask', ways: [{ when: '예/승낙', step: 4, end: '' }, { when: '아니요 → 거절;', step: 0, end: '이전 (안) 함' }] }), step('시스템', '작업을 옮긴다', { outputs: '옮긴 작업' })] };
  const read = readProcedure(reply, built, item);
  assert.deepEqual(read.fields.procedure.map(row => [row.order, row.actor, row.activity, row.next]), [['1', '기사', '작업을 넘기겠다고 요청한다.', ''], ['2', '상대 기사', '응답한다.', ''], ['3', '시스템', '받겠다고 했는가?', '예 승낙 → 4 / 아니요 거절 → 종료(이전 안 함)'], ['4', '시스템', '작업을 옮긴다.', '']]);
  // A screen is one of those the request named, by its place in the list; any other number names none.
  assert.deepEqual([read.fields.procedure.map(row => row.screen), readProcedure({ steps: [step('기사', '한다', { screen: 7 })] }, built, item).fields.procedure[0].screen], [['SCR-31 이전 요청 화면', '이전 응답 화면', '', ''], '']);
  // The words of a way never change where it goes: the picture has the branches the reply gave.
  const graph = flowGraph(read.fields.procedure);
  assert.deepEqual([graph.edges.map(edge => [edge.from, edge.to, edge.says]), graph.ends.map(end => [end.from, end.text, end.says]), graph.notes], [[[0, 1, ''], [1, 2, ''], [2, 3, '예 승낙']], [[2, '이전 안 함', '아니요 거절']], []]);
  assert.deepEqual([read.left, read.questions, read.fields.exceptions, read.evidence.map(entry => entry.c)], [['규칙 번호 BR-06'], [], [{ when: '상대가 거절한다.', at: '3', action: '시스템이 그대로 둔다.', shown: '「거절했습니다.」', code: 'EX-05' }], ['C-1', 'C-2']]);
  // Nobody named, no clause given, a question with one answer, a way to a step that is not there, a step nothing leads to.
  const gaps = readProcedure({ steps: [step('', '받는다'), step('담당자', '본다', { clauses: [9] }), step('담당자', '맞는가?', { ways: [{ when: '예', step: 5, end: '' }, { when: '아니요', step: 8, end: '' }] }), step('담당자', '알린다', { question: '누구에게 알립니까?' }), step('담당자', '저장한다')] }, built, item);
  assert.deepEqual(gaps.questions, ['‘받는다’ 단계는 누가 합니까?', '‘본다’ 단계는 문서에서 근거를 찾지 못했습니다. 실제로 하는 일입니까?', '‘맞는가’ 뒤에 어떤 답이면 어디로 갑니까?', '누구에게 알립니까?', '‘알린다’ 단계는 언제 합니까? 그 단계로 가는 길이 문서에 없습니다.']);
  // Steps that only lead back to themselves never end the work, and a sum in a condition stays a condition.
  assert.deepEqual(readProcedure({ steps: [step('가', '한다', { ways: [{ when: '', step: 1, end: '' }] })] }, built, item).questions, ['이 업무는 어떻게 되면 끝납니까? 끝나는 길이 문서에 없습니다.']);
  assert.deepEqual(flowGraph(readProcedure({ steps: [step('가', '얼마인가', { kind: 'ask', ways: [{ when: '1,000만 원 이상', step: 3, end: '' }, { when: '2, 3회 초과', step: 2, end: '' }] }), step('가', '본다'), step('가', '보낸다')] }, built, item).fields.procedure).edges.map(edge => [edge.from, edge.to, edge.says]), [[0, 2, '1,000만 원 이상'], [0, 1, '2, 3회 초과'], [1, 2, '']]);
  // A step without words is dropped and the ways of the others still go where they went.
  assert.deepEqual(readProcedure({ steps: [step('가', ' '), step('가', '한다', { ways: [{ when: '급하면', step: 4, end: '' }, { when: '', step: 3, end: '' }] }), step('가', '본다'), step('가', '보낸다')] }, built, item).fields.procedure.map(row => row.next), ['급하면 → 3 / 2', '', '']);
  for (const wrong of [{}, { steps: [] }, { steps: [{ text: '' }] }, null]) assert.throws(() => readProcedure(wrong, built, item), { code: 'STUDIO_REPLY_UNUSABLE' });
  // Sentences that did not fit in the request are listed as not used, so none disappears.
  const long = app.add('process-def', '긴 절차', { actor: '기사', steps: Array.from({ length: 40 }, (unused, index) => `${index} ${'가'.repeat(380)}`) }), big = procedureRequest({ item: long, flows: [] }, batch);
  assert.ok(big.bytes <= REQUEST_LIMIT && big.sentences.length < 40);
  assert.equal(readProcedure({ steps: [step('기사', '한다')] }, big, long).left.length, 40 - big.sentences.length);
});

const step = (order, next, activity = `활동 ${order}`) => ({ order, actor: '', activity, next });
/** The ways of a flow in the words of a reader: where each one starts, where it goes and what decides it. */
const arrows = steps => { const { edges, ends, notes } = flowGraph(steps), says = text => text ? `: ${text}` : ''; return [...edges.map(edge => [edge.from, `${edge.from + 1} → ${edge.to + 1}${says(edge.says)}`]), ...ends.map(end => [end.from, `${end.from + 1} → ${end.text}${says(end.says)}`]), ...notes.map(note => [note.from, `${note.from + 1} ‥ ${note.text}`])].sort(([left], [right]) => left - right).map(([, line]) => line); };
test('the branches of a flow go to the steps the text names, with what decides them on the arrow', () => {
  assert.deepEqual(arrows([step('1', '등록 권한이 없으면 등록 거부(EX-1, 기록 남김) 후 미등록 종료, 있으면 2'), step('2', '값 정상 → 3 / 오류 → 저장 거부(EX-2) 후 1'), step('3', '삭제에 쓰이면 거부(EX-3) 후 2단계로 돌아간다. 아니면 4단계로 간다.'), step('4', '종료')]),
    ['1 → 2: 있으면', '1 → 미등록 종료: 등록 권한이 없으면 등록 거부(EX-1, 기록 남김)', '2 → 3: 값 정상', '2 → 1: 오류 → 저장 거부(EX-2)', '3 → 2: 삭제에 쓰이면 거부(EX-3)', '3 → 4: 아니면', '4 → 종료']);
  assert.deepEqual(arrows([step('1', '값 정상(숫자 / 날짜)이면 2 / 아니면 1'), step('2', '')]), ['1 → 2: 값 정상(숫자 / 날짜)이면', '1 → 1: 아니면']);
  // Steps are drawn by number whatever order they were stored in, and going to a step written in parts goes to its first part.
  assert.deepEqual(arrows([step('10', ''), step('2-1', ''), step('2-2', ''), step('1', '2')]), ['1 → 2', '2 → 3', '3 → 4']);
  // A branch that names no step is a note; the numbering then says what follows. A number inside a code is not a step.
  assert.deepEqual(arrows([step('1', '완료 전에는 취소 가능'), step('2', '3 / 오류 코드 EX-1'), step('3', '')]), ['1 → 2', '1 ‥ 완료 전에는 취소 가능', '2 → 3', '2 ‥ 오류 코드 EX-1']);
  assert.deepEqual(arrows([step('1', '활동 3'), step('2', ''), step('3', '1, 2')]), ['1 → 3', '2 → 3', '3 → 1', '3 → 2']);
  // A slash without spaces parts two branches that both say where they go, and is part of a word everywhere else.
  assert.deepEqual(arrows([step('1', '승인 시 2단계/반려 시 3단계'), step('2', 'S/T 대상이면 3'), step('3', '재고/상태 확인 후 1')]), ['1 → 2: 승인 시', '1 → 3: 반려 시', '2 → 3: S/T 대상이면', '3 → 1: 재고/상태 확인']);
  // The comma of a sum parts nothing, in the form a settled procedure is written in and in a sentence.
  assert.deepEqual(arrows([step('1', '1,000만 원 이상 → 3 / 미만 → 2'), step('2', '1,000만 원 이상이면 3, 아니면 1'), step('3', '')]), ['1 → 3: 1,000만 원 이상', '1 → 2: 미만', '2 → 3: 1,000만 원 이상이면', '2 → 1: 아니면']);
  // Going to a step that is not there is a mistake to be seen, not a reason to go on to the next one.
  assert.deepEqual(arrows([step('1', '확인 → 9'), step('2', '')]), ['1 ‥ 확인 → 9']);
  // An end written with its name is that end.
  assert.deepEqual(arrows([step('1', '있음 → 2 / 없음 → 종료(접수 안 함)'), step('2', '종료(접수 완료)')]), ['1 → 2: 있음', '1 → 접수 안 함: 없음', '2 → 접수 완료']);
  assert.deepEqual(waysOf(flowGraph([step('1', '있음 → 2 / 없음 → 종료(접수 안 함)'), step('2', '미등록 종료')])), [['있음 → 2단계', '없음 → 종료(접수 안 함)'], ['미등록 종료']]);
  assert.deepEqual(arrows([step('1', '오류 → 반려 종료 / 급한 건이면 종료'), step('2', '')]), ['1 → 반려 종료: 오류', '1 → 종료: 급한 건이면']);
});

test('a process is drawn only from one procedure whose steps say who acts, and never from gathered sentences', async () => {
  const { studio, clauses, add } = written('본문'), at = (item, review = false) => { const { blocks } = buildDocument(studio, 'process-def', { clauses, now: LATE, review }), from = blocks.findIndex(block => block.heading === 2 && block.text.endsWith(item.name)), rest = blocks.slice(from + 1), to = rest.findIndex(block => block.heading === 2); return to < 0 ? rest : rest.slice(0, to); };
  const under = (item, title, review) => { const blocks = at(item, review); return blocks[blocks.findIndex(block => block.text === title) + 1]; }, save = (item, fields) => saveItem(studio, { id: item.id, name: item.name, fields: { ...item.fields, ...fields }, rev: item.rev });
  // Sentences from several documents repeat each other, and nobody knows their order: the document says so.
  const loose = add('process-def', '작업 이전', { actor: '받는 기사', steps: ['넘기도록 요청한다', '상대가 응답한다', '작업 이전을 요청한다'], rules: ['상대가 받아야 옮긴다'] });
  assert.deepEqual([missingFields(loose), missingFields(add('process-def', '빈 절차', { actor: '담당자' })), procedureOf(loose, true), procedureState(loose, true)], [[], ['steps'], null, 'none']);
  setItemStatus(studio, loose.id, 'confirmed');
  assert.match(under(loose, '처리 절차').text, /^처리 절차를 아직 정리하지 않았습니다\./);
  assert.ok(!at(loose).some(block => block.picture) && !texts({ blocks: at(loose) }).includes('넘기도록 요청한다'));
  assert.deepEqual(under(loose, '문서에서 찾은 절차 문장(정리 전)', true).list, loose.fields.steps);
  // One document's own table of stages is a procedure when every stage names who does it.
  const staged = add('process-def', '접수', { actor: '', stages: [{ order: '1', activity: '접수', actor: '민원인', inputs: '신청서', outputs: '접수 건' }, { order: '2', activity: '확인' }] });
  assert.equal(procedureOf(staged, true), null);
  save(staged, { actor: '민원인', stages: staged.fields.stages.map(stage => ({ ...stage, actor: stage.actor || '담당자' })) });
  setItemStatus(studio, staged.id, 'confirmed');
  assert.deepEqual([procedureState(staged, true), procedureState(staged, false)], ['stages', 'none']);
  assert.deepEqual([under(staged, '처리 절차').head, under(staged, '처리 절차').rows], [['단계', '누가', '하는 일', '다음 단계', '받는 것', '내는 것'], [['1', '민원인', '접수', '2단계', '신청서', '접수 건'], ['2', '담당자', '확인', '종료', '', '']]]);
  // What a person settles takes the place of both, with its branches, its exceptions and how it ends.
  setItemStatus(studio, loose.id, 'draft');
  save(loose, { ending: '작업이 옮겨지거나 그대로 남는다', exceptions: [{ code: 'EX-05', at: '3', when: '상대가 거절한다.', action: '시스템이 그대로 둔다.' }],
    procedure: [{ order: '1', actor: '기사', activity: '작업을 넘기겠다고 요청한다.' }, { order: '2', actor: '상대 기사', activity: '요청에 응답한다.' }, { order: '3', actor: '시스템', activity: '받겠다고 했는가?', next: '예 → 4 / 아니요 → 종료(이전 안 함)' }, { order: '4', actor: '시스템', activity: '작업을 옮긴다.' }] });
  setItemStatus(studio, loose.id, 'confirmed');
  assert.equal(validateStudio(studio), true);
  const facts = Object.fromEntries(at(loose)[0].facts), table = under(loose, '처리 절차');
  assert.deepEqual([facts.끝, facts['하는 사람'], facts.시작], ['작업이 옮겨지거나 그대로 남는다', '기사, 상대 기사, 시스템', '-']);
  assert.deepEqual([table.head, table.rows.map(row => row.slice(1))], [['단계', '누가', '하는 일', '다음 단계'], [['기사', '작업을 넘기겠다고 요청한다.', '2단계'], ['상대 기사', '요청에 응답한다.', '3단계'], ['시스템', '[판단] 받겠다고 했는가?', '예 → 4단계\n아니요 → 종료(이전 안 함)'], ['시스템', '작업을 옮긴다.', '종료']]]);
  assert.deepEqual(under(loose, '예외 처리').rows, [['EX-05', '3', '상대가 거절한다.', '시스템이 그대로 둔다.']]);
  const { svg } = under(loose, '순서도').picture;
  assert.deepEqual([(svg.match(/fill="#fffbeb"/g) ?? []).length, svg.includes('>이전 안 함</text>'), svg.includes('>상대 기사</text>')], [1, true, true], 'the question is a diamond, the end has its name, each actor a lane');
  // A business flow of the same number is another record: nothing of it gets into this one.
  add('business-flow', '창구 흐름', { refs: ['PR-01'], steps: [{ order: '1', actor: '창구', activity: '받는다' }] }); save(staged, { refs: ['PR-01'] });
  assert.ok(!texts({ blocks: at(staged, true) }).includes('창구'));
});

test('stages found in two documents are no procedure, however well their numbers go together', () => {
  const clauses = clauseMap({ sources: [sourceOf('SRC-A', '접수 규정', [clause('C-1', '| 1 | **접수**한다 | 창구 |'), clause('C-2', '| 2 | 기록 한다. | 창구 |')]), sourceOf('SRC-B', '심사 규정', [clause('C-1', '| 2 | 심사한다 | 팀장 |')])] }), studio = initialStudio(); studio.enabled = ['process-def'];
  const from = (...keys) => keys.map(key => { const { sourceId, clauseId, hash } = clauses.get(key); return { s: sourceId, c: clauseId, h: hash }; }), stage = (order, activity, actor) => ({ order, activity, actor }), held = stageTables(clauses);
  const item = createItem(studio, { kind: 'process-def', name: '신청 처리', fields: { description: '신청을 처리한다', stages: [stage('1', '접수한다', '창구')] }, evidence: from('SRC-A/C-1') });
  assert.equal(procedureState(item, held(item)), 'stages');
  const other = addCandidate(studio, { kind: 'process-def', name: '신청 처리', fields: { stages: [stage('2', '심사한다', '팀장')] }, evidence: from('SRC-B/C-1'), questions: [] });
  settleCandidate(studio, other.id, { action: 'same', target: item.id }, NOW);
  item.fields.actor = '창구';
  assert.deepEqual([item.fields.stages.length, procedureState(item, held(item)), crossChecks(studio, undefined, held)['process-def']], [2, 'none', ['순서도 없이 문서에 나가는 프로세스가 1건 있습니다. 처리 절차를 정리해 주세요.']]);
  setItemStatus(studio, item.id, 'draft'); item.fields.steps = ['접수한다'];
  const pages = review => buildDocument(studio, 'process-def', { clauses, now: NOW, review }).blocks;
  assert.ok(!pages(true).some(block => block.picture) && texts({ blocks: pages(true) }).includes('심사한다'), 'a review still shows what was found');
  setItemStatus(studio, item.id, 'confirmed');
  assert.ok(!pages(false).some(block => block.picture) && !texts({ blocks: pages(false) }).includes('심사한다'));
  // A table that a document divides into neighbouring clauses is one table, and one a person wrote needs no document.
  const long = createItem(studio, { kind: 'process-def', name: '긴 표', fields: { stages: [stage('1', '접수한다', '창구'), stage('2', '기록한다', '창구')] }, evidence: from('SRC-A/C-2') }), own = createItem(studio, { kind: 'process-def', name: '직접', fields: { stages: [stage('1', '아무 데도 없는 일', '창구')] }, origin: 'user' });
  assert.deepEqual([held(long), held(own), held(createItem(studio, { kind: 'process-def', name: '단계 없음', fields: {}, origin: 'user' }))], [true, true, false]);
});

test('a procedure that does not say who does what is not finished, whoever wrote it', () => {
  const row = (order, actor, activity, next = '') => ({ order, actor, activity, next });
  assert.deepEqual(procedureGaps([row('1', '창구', '받는다'), row('2', '팀장', '맞는가?', '예 → 3 / 아니요 → 종료(반려)'), row('3', '팀장', '승인한다')]), []);
  assert.deepEqual([[row('1', '', '')], [row('1', '', '받는다')], [row('1', '창구', '받는다'), row('1', '창구', '본다')], [row('1', '창구', '받는다', '확인 → 9'), row('2', '창구', '본다')], [row('1', '창구', '받는다', '1')]].map(rows => procedureGaps(rows)), [
    ['1단계에 하는 일이 없습니다.'], ['1단계를 누가 하는지 없습니다.'], ['1단계가 두 번 있습니다.'], ['‘확인 → 9’에서 어느 단계로 가는지 알 수 없습니다.'], ['업무가 끝나는 길이 없습니다.']]);
  const { studio, add, clauses } = written('본문'), item = add('process-def', '접수', { actor: '창구', procedure: [row('1', '', '')] }), save = procedure => saveItem(studio, { id: item.id, name: item.name, fields: { ...item.fields, procedure }, rev: item.rev });
  assert.deepEqual([procedureState(item), missingFields(item), itemReady(studio, item), validateStudio(studio)], ['gaps', ['procedure'], false, true]);
  assert.throws(() => setItemStatus(studio, item.id, 'confirmed'), { code: 'STUDIO_NOT_READY' });
  assert.ok(texts(buildDocument(studio, 'process-def', { clauses, now: NOW, review: true })).includes('처리 절차에 빠진 것: 1단계에 하는 일이 없습니다.'));
  save([row('1', '창구', '받는다')]); setItemStatus(studio, item.id, 'confirmed');
  assert.throws(() => save([row('1', '', '받는다')]), { code: 'STUDIO_NOT_READY' });
  assert.equal(procedureState(item), 'settled');
});

test('no question of a procedure is lost, and none outlives the procedure that asked it', () => {
  const { studio, add } = written('본문'), item = add('process-def', '긴 업무', { actor: '창구', steps: ['받는다'] }), open = () => openIssues(studio, item.id).map(issue => issue.text);
  const procedure = Array.from({ length: 13 }, (unused, index) => ({ order: String(index + 1), actor: '', activity: `${index + 1}번 일을 한다.` })), asks = procedure.map(row => `‘${row.activity}’ 단계는 누가 합니까?`);
  const settle = questions => setProcedure(studio, item, { fields: { procedure, exceptions: [], ending: '' }, left: [], questions, evidence: [] }, NOW);
  settle([asks[12]]); settle(asks);
  assert.deepEqual([open().length, item.settled.asks.length, open().includes(asks[12]), validateStudio(studio)], [13, 13, true, true]);
  // Removing the procedure by hand leaves nothing for its questions to be about; what the documents asked stays.
  raiseQuestions(studio, item, ['언제까지 합니까?'], [], NOW);
  saveItem(studio, { id: item.id, name: item.name, fields: { ...item.fields, procedure: [] }, rev: item.rev });
  assert.deepEqual([open(), validateStudio(studio)], [['언제까지 합니까?'], true]);
});

test('a question both a document and a drawing or a procedure ask belongs to the document, whichever asked first', () => {
  const { studio, add } = written('본문'), item = add('process-def', '접수', { actor: '창구', steps: ['받는다'] }), open = () => openIssues(studio, item.id).map(issue => issue.text), evidence = [{ s: 'SRC-1', c: 'C-1', h: '0123456789ab' }];
  const settle = questions => setProcedure(studio, item, { fields: { procedure: [{ order: '1', actor: '창구', activity: '받는다.' }], exceptions: [], ending: '' }, left: [], questions, evidence: [] }, NOW);
  settle(['언제까지 받습니까?']); raiseQuestions(studio, item, ['언제까지 받습니까?'], evidence, NOW); settle([]);
  assert.deepEqual([open(), studio.issues[0].evidence], [['언제까지 받습니까?'], evidence]);
  // It is asked again although its first asker had closed it, but not when a person did.
  settle(['누가 봅니까?']); settle([]); raiseQuestions(studio, item, ['누가 봅니까?'], evidence, NOW);
  assert.deepEqual(open(), ['언제까지 받습니까?', '누가 봅니까?']);
  for (const issue of openIssues(studio, item.id)) resolveIssue(studio, issue.id, { choice: 'dismiss' });
  raiseQuestions(studio, item, ['누가 봅니까?'], evidence, NOW); settle(['누가 봅니까?']);
  assert.deepEqual([open(), validateStudio(studio)], [[], true]);
  // A question an earlier version closed without noting who had asked it is asked again as well.
  settle(['무엇을 받습니까?']); settle([]); delete studio.issues.at(-1).from; settle(['무엇을 받습니까?']);
  assert.deepEqual([open(), studio.issues.at(-1).from], [['무엇을 받습니까?'], 'procedure']); settle([]);
  assert.deepEqual(open(), []);
});

test('a settled procedure keeps what it left out, tells when the documents say more, and closes only its own questions', () => {
  const { studio, add } = written('본문'), item = add('process-def', '작업 이전', { actor: '기사', steps: ['요청한다', '요청한다고 적는다', '규칙 번호 BR-06'] });
  raiseQuestions(studio, item, ['누가 승인합니까?'], [], NOW);
  const settle = (questions, left = []) => setProcedure(studio, item, { fields: { procedure: [{ order: '1', actor: '기사', activity: '요청한다.' }], exceptions: [], ending: '' }, left, questions, evidence: [] }, NOW), open = () => studio.issues.filter(issue => issue.open).map(issue => issue.text);
  settle(['누가 승인합니까?', '언제 끝납니까?'], ['규칙 번호 BR-06']);
  assert.deepEqual([procedureState(item), leftOut(item), open(), itemReady(studio, item), validateStudio(studio)], ['settled', ['규칙 번호 BR-06'], ['누가 승인합니까?', '언제 끝납니까?'], false, true]);
  const bare = add('process-def', '담당 없는 절차', { steps: ['본다'] });
  setProcedure(studio, bare, { fields: { procedure: ['창구', '심사자', '창구'].map((actor, index) => ({ order: String(index + 1), actor, activity: `${index}을 한다.` })) }, left: [], questions: [], evidence: [] }, NOW);
  assert.deepEqual([bare.fields.actor, missingFields(bare)], ['창구, 심사자', []], 'who acts is known once the steps are');
  // Put in order again without those questions: its own is closed, the one that was there before stays for a person.
  settle([]);
  assert.deepEqual([open(), leftOut(item)], [['누가 승인합니까?'], []]);
  settle(['언제 끝납니까?']);
  assert.deepEqual(open(), ['누가 승인합니까?', '언제 끝납니까?']);
  // An answer and a new sentence both count as something the procedure does not hold yet. Another change of the record does not hide that.
  resolveIssue(studio, studio.issues.at(-1).id, { note: '응답하면 끝난다' });
  assert.equal(procedureState(item), 'changed');
  saveItem(studio, { id: item.id, name: '작업 이전 요청', fields: item.fields, rev: item.rev });
  assert.equal(procedureState(item), 'changed');
  assert.throws(() => keepProcedure(studio, { itemId: item.id, rev: item.rev - 1 }), { code: 'STUDIO_ITEM_CONFLICT' });
  keepProcedure(studio, { itemId: item.id, rev: item.rev });
  assert.equal(procedureState(item), 'settled');
  // A sentence found since is on the list of what the procedure does not hold, before and after a person leaves it at that.
  item.fields.steps.push('나중에 찾은 문장'); item.rev += 1;
  assert.deepEqual([procedureState(item), leftOut(item)], ['changed', ['나중에 찾은 문장']]);
  keepProcedure(studio, { itemId: item.id, rev: item.rev });
  assert.deepEqual([procedureState(item), leftOut(item), validateStudio(studio)], ['settled', ['나중에 찾은 문장'], true]);
  // An answer that found the rules full went to the note, and is news all the same.
  item.note = '토요일에도 받는다';
  assert.equal(procedureState(item), 'changed');
  // Put in order again, the exceptions and the end go with the procedure they belonged to.
  Object.assign(item.fields, normalizeFields('process-def', { ...item.fields, exceptions: [{ when: '거절한다' }], ending: '옮겨진다' })); settle([]);
  assert.deepEqual(['exceptions' in item.fields, 'ending' in item.fields, validateStudio(studio)], [false, false, true]);
  saveItem(studio, { id: item.id, name: item.name, fields: { ...item.fields, procedure: [] }, rev: item.rev });
  assert.deepEqual([procedureState(item), 'settled' in item, 'procedure' in item.fields, validateStudio(studio)], ['none', false, false, true]);
  assert.throws(() => setProcedure(studio, item, { fields: { procedure: [] }, left: [], questions: [], evidence: [] }, NOW), { code: 'STUDIO_REPLY_UNUSABLE' });
  const good = { ...item, fields: normalizeFields('process-def', { ...item.fields, procedure: [{ order: '1', activity: '한다' }] }), settled: { h: '0123456789ab' } }, holding = one => ({ ...studio, items: [one] });
  assert.equal(validateStudio(holding(good)), true);
  for (const settled of [{}, { h: 'x' }, { h: '0123456789ab', left: ['문장'] }, { h: '0123456789ab', used: [] }, { h: '0123456789ab', used: ['x'] }, { h: '0123456789ab', used: ['0123456789ab', '0123456789ab'] }, { h: '0123456789ab', asks: [1] }, { h: '0123456789ab', at: NOW }]) assert.throws(() => validateStudio(holding({ ...good, settled })), { code: 'STUDIO_STATE_INVALID' }, JSON.stringify(settled));
  assert.throws(() => validateStudio(holding({ ...good, fields: item.fields })), { code: 'STUDIO_STATE_INVALID' }, 'nothing is settled without a procedure');
});

test('a submission holds confirmed records only and a review shows what is still open', () => {
  const { studio, clauses, add, requirement } = written('# 정의서\n\n## 2. 예약 기능\n\n시설 예약을 받는다.', '예약을 취소한다.');
  const booking = requirement('시설 예약', { refs: ['REQ-01'] }, [1, 2]), draft = requirement('초안 요구', {}, [2]);
  const done = add('function-tree', '예약 접수', { refs: ['FN-01'] }, [1, 2]), later = add('function-tree', '예약 취소', { parent: '예약 접수' }, [2]);
  for (const item of [booking, done]) setItemStatus(studio, item.id, 'confirmed');
  studio.issues.push({ id: 'ISS-0001', kind: 'question', itemId: later.id, text: '기한은?', evidence: [], open: 1, createdAt: LATE });
  assert.equal(recordBaseline(studio, { name: '1차', ref: {}, now: '2026-12-25T16:00:00.000Z' }), 'BL-1');
  saveCover(studio, { writer: ' 홍길동 ', approver: '' });
  assert.deepEqual([studio.cover, validateStudio(studio)], [{ writer: '홍길동' }, true]);
  const input = { project: { name: '합성 사업', institution: '합성 기관' }, clauses, now: LATE, history: kind => [{ id: 'BL-1', createdAt: '2026-12-25T16:00:00.000Z', name: kind, total: 1, added: 1, changed: 0, removed: 0 }] };
  const submission = buildDocument(studio, 'function-tree', input), review = buildDocument(studio, 'function-tree', { ...input, review: true }), list = document => document.blocks.find(block => block.head?.[0] === '위치');
  assert.deepEqual([submission.filename, review.filename], ['기능분해도.docx', '기능분해도(검토용).docx']);
  assert.deepEqual([submission.front.project, submission.front.version, submission.front.date, submission.front.history.rows], ['합성 사업', 'BL-1', '2026-12-27', [['BL-1', '2026-12-26', 'function-tree', '1', '1', '0', '0']]]);
  assert.deepEqual(submission.front.facts, [['발주기관', '합성 기관'], ['버전', 'BL-1 (1차, 2026-12-26)'], ['작성자', '홍길동'], ['승인자', '-'], ['작성일', '2026-12-27'], ['구분', '제출용 — 확정한 항목만 싣습니다'], ['수록', '기능 1건 · 초안 1건은 싣지 않음']]);
  assert.deepEqual(list(submission).rows.map(row => row.slice(0, 3)), [['1', 'FN-01', '예약 접수']]);
  assert.equal(list(submission).rows[0][list(submission).head.indexOf('요구사항')], 'SFR-001');
  assert.doesNotMatch(texts(submission), /예약 취소|기한은|상태/);
  assert.deepEqual(list(review).rows.map(row => [row[0], row[1], row[2], row.at(-1)]), [['1', 'FN-01', '예약 접수', '확정 · BL-1'], ['1.1', later.id, '예약 취소', '초안']]);
  assert.ok(texts(review).includes('예약 취소 — 남은 질문: 기한은?') && review.front.facts.some(([name, value]) => name === '수록' && value === '기능 2건(초안 1건 포함)'));
  // The review names what may be related where nothing is; a record of a submission never points at one that is not in it.
  saveItem(studio, { id: booking.id, name: booking.name, fields: booking.fields, links: [draft.id, later.id], rev: booking.rev });
  const requirements = edition => buildDocument(studio, 'requirements', { ...input, review: edition }), own = edition => factsUnder(requirements(edition), 'SFR-001 시설 예약');
  assert.deepEqual([own(true)['관련 요구사항'], own(true).상태, '관련 요구사항' in own(false), '중요도' in own(false), own(false)['검증 방법·기준'], own(false)['업무 영역'], own(false)['문서 번호']], ['REQ-0002(초안) 초안 요구', '확정 · BL-1 이후 변경', false, false, '-', '예약 접수', 'REQ-01']);
  assert.equal(requirements(false).front.version, 'BL-1 + 바뀐 항목 1건');
  const traced = edition => buildDocument(studio, 'rtm', { ...input, review: edition }).sheets[0].rows[0].slice(0, 6);
  assert.deepEqual([traced(true), traced(false)], [['SFR-001', '시설 예약', 'REQ-01', '예약 접수', '합성 정의서', 'FN-01 예약 접수\nFN-0002 예약 취소'], ['SFR-001', '시설 예약', 'REQ-01', '예약 접수', '합성 정의서', 'FN-01 예약 접수']]);

  assert.deepEqual(buildDocument(studio, 'program-list', input).sheets[0].rows, []);
  assert.deepEqual([day('2026-12-26T14:59:59.000Z'), day('2026-12-26T15:00:00.000Z'), day('날짜 아님')], ['2026-12-26', '2026-12-27', '날짜 아님']);
  assert.throws(() => saveCover(studio, { writer: '가'.repeat(121), approver: '' }), { code: 'INVALID_REQUEST' });
  saveCover(studio, { writer: '', approver: ' ' });
  assert.ok(!('cover' in studio));
});

const chapterOf = (document, title) => { const { blocks } = document, from = blocks.findIndex(block => block.heading && block.text === title), rest = blocks.slice(from + 1), to = rest.findIndex(block => block.heading && block.heading <= blocks[from].heading); assert.ok(from >= 0, `${title}: ${blocks.filter(block => block.heading).map(block => block.text).join(' / ')}`); return to < 0 ? rest : rest.slice(0, to); };
const rowsUnder = (document, title) => chapterOf(document, title).find(block => block.head).rows;
test('the design of a business is gathered from its records, numbered so that work, conditions and requirements name each other', async () => {
  const { studio, booking, process, screens: [screen], table } = designed({ codes: ['SCR-01'] }), speed = requirement(studio, '응답 시간', ['3초'], cite('C-2'), 'PER');
  setItemStatus(studio, speed.id, 'confirmed'); process.fields = normalizeFields('process-def', { ...process.fields, excludes: ['결제'], before: ['로그인'], accept: [{ kind: '정상', given: '로그인한 시민', act: '예약한다.', shown: '예약이 보인다.', saved: '대장 1건', covers: 'SFR-001' }] });
  const input = { project: { name: '합성 사업' }, clauses, now: NOW }, built = review => buildDocument(studio, `design-${process.id}`, { ...input, review }), document = built(true);
  assert.deepEqual([document.filename, built(false).filename, document.blocks.filter(block => block.heading === 1).map(block => block.text)], ['업무설계서—시설예약처리(검토용).docx', '업무설계서—시설예약처리.docx',
    ['1. 설계 완료 점검', '2. 범위와 요구사항', '3. 절차', '4. 화면과 서버 처리', '5. 데이터', '6. 코드, 권한, 연계', '7. 완료 조건', '8. 대조표', '9. 개발 작업']]);
  assert.deepEqual([document.front.version, Object.fromEntries(document.front.facts)['설계 완료 점검'], Object.fromEntries(document.front.facts)['개발 작업'], 'history' in document.front], ['시설 예약 처리 · 기준선 전', '14개 중 14개 통과', '2개', false]);
  assert.deepEqual(rowsUnder(document, '1.1 점검 결과').map(row => row[3]), CHECKS.map(check => check.id === 'interfaces' ? '해당 없음' : '통과'));
  assert.deepEqual(rowsUnder(document, '2.1 이 업무가 맡는 요구사항'), [['SFR-001 시설 예약', '시설 예약을 제공해야 한다.', 'SCR-01 시설 예약 화면', `SCR-01-01, ${process.id}-전체-01`]]);
  assert.deepEqual(rowsUnder(document, '3.2 처리 절차').map(row => [row[0], row[4]]), [['1', '시설 예약 화면'], ['2', ''], ['3', '']]);
  assert.deepEqual(rowsUnder(document, '3.3 예외 처리'), [['EX-01', '2', '이미 예약된 날이다.', '저장하지 않고 알린다.', '「이미 예약된 날입니다.」', 'SCR-01-02']]);
  assert.deepEqual(chapterOf(document, '4.1 SCR-01 시설 예약 화면').filter(block => block.head).map(block => block.rows), [[['1', '이용일', '날짜', '필수', '오늘부터 30일 안', '이용일을 골라 주세요.']], [['2', '신청', '이용일을 골랐을 때', '', '예약을 저장한다.', '시설 예약 화면 저장'], ['3', '목록', '', '', '목록으로 간다.', '없음']], [['시설 예약 화면 저장', '이용일', '예약 한 건을 신청 상태로 저장하고 예약번호를 돌려준다.', '이미 예약된 날이다.', '시설 예약 대장: 넣기']]]);
  assert.deepEqual([rowsUnder(document, '5.1 쓰는 테이블')[0][2], rowsUnder(document, '5.2 서버 처리와 테이블'), rowsUnder(document, '5.3 저장하는 값')], ['넣기', [['시설 예약 화면 저장', '넣기']], [['RSVT_NO', '예약번호', 'VARCHAR(20)', '필수', '새 번호', '시설 예약 화면 저장'], ['USE_DT', '이용일', 'DATE', '필수', '고른 날짜', '시설 예약 화면 저장']]]);
  assert.match(chapterOf(document, '5.4 상태 변화').find(block => block.picture).picture.svg, />신청<[^]*>취소</);
  assert.deepEqual(rowsUnder(document, '6.2 권한'), [['시설 예약 화면', '신청', '가능'], ['시설 예약 화면', '목록', '가능']]);
  assert.deepEqual(rowsUnder(document, '7.1 SCR-01 시설 예약 화면').map(row => [row[0], row[1], row[6]]), [['SCR-01-01', '정상', 'SFR-001'], ['SCR-01-02', '거부', 'EX-01']]);
  assert.deepEqual(rowsUnder(document, '8. 대조표'), [['SCR-01 시설 예약 화면', '1, 2, 3', '시설 예약 화면 저장', '시설 예약 대장', 'SFR-001', 'SCR-01-01, SCR-01-02']]);
  assert.deepEqual([rowsUnder(document, '9.2 작업 목록').map(row => row.slice(0, 3)), factsUnder(document, '9.3 SCR-01 시설 예약 화면')['읽을 설계']], [[['SCR-01', '시설 예약 화면', '화면'], [`${process.id}-전체`, '시설 예약 처리 전체 확인', '전체 확인']], '4.1, 5장, 6장, 7.1']);
  assert.ok((await partsOf((await documentFile(document)).bytes))['word/document.xml'].includes('시설 예약 처리 · 기준선 전'));

  // The same content is what a developer is given for one piece of work, with the quality every work has to keep.
  const packed = buildDocument(studio, `package-${screen.id}`, input);
  assert.equal(packed.filename, '개발패키지-SCR-01.md');
  for (const line of ['# SCR-01 시설 예약 화면', '### SFR-001 시설 예약', '| 3 | 시스템 | 예약을 저장한다. | 종료(예약됨) |', '| RSVT_NO | 예약번호 | VARCHAR(20) | 필수 | 새 번호 | 시설 예약 화면 저장 |', '| SCR-01-02 | 거부 | 2026-12-30이 이미 예약됨 | 같은 날을 신청한다. | 「이미 예약된 날입니다.」 | 바뀌지 않음 | EX-01 |', '- PER-001 응답 시간: 응답 시간을 제공해야 한다. 3초']) assert.ok(packed.content.split('\n').includes(line), `${line}\n${packed.content}`);
  // Sentences the documents were read into are not given beside the procedure they were put in order from.
  process.fields.steps = ['예약하고 나서 저장한다는 옛 문장']; keepProcedure(studio, { itemId: process.id, rev: process.rev });
  assert.ok(!buildDocument(studio, `package-${screen.id}`, input).content.includes('옛 문장'));
  const [works, conditions, checks] = buildDocument(studio, 'work', input).sheets;
  assert.deepEqual(works.rows.map(row => [row[0], row[1], row[5], row[6], row[9]]), [[`${process.id} 시설 예약 처리`, 'SCR-01', 'SFR-001 시설 예약', '2건', '대기'], [`${process.id} 시설 예약 처리`, `${process.id}-전체`, 'SFR-001 시설 예약', '1건', '대기']]);
  assert.deepEqual([conditions.rows.map(row => row[2]), checks.rows], [['SCR-01-01', 'SCR-01-02', `${process.id}-전체-01`], [[process.id, '시설 예약 처리', '14/14', ...CHECKS.map(check => check.id === 'interfaces' ? '해당 없음' : '통과')]]]);
  const traced = () => { const { head, rows } = buildDocument(studio, 'rtm', input).sheets[0]; return rows.find(row => row[0] === 'SFR-001')[head.indexOf('개발 작업')]; };
  assert.equal(traced(), `SCR-01 시설 예약 화면\n${process.id}-전체 시설 예약 처리 전체 확인`);

  // A design that lacks something has no work yet and says so. A submission holds confirmed records only, without the open questions.
  setItemStatus(studio, table.id, 'draft'); raiseQuestions(studio, table, ['언제 지웁니까?'], [], NOW);
  const open = built(true), handed = built(false);
  assert.deepEqual([rowsUnder(open, '1.1 점검 결과').at(-1).slice(3), rowsUnder(open, '1.2 정할 것'), chapterOf(open, '9. 개발 작업')], [['부족', `${table.id} 시설 예약 대장: 확정되지 않았습니다(정할 것 1건).`], [[`${table.id} 시설 예약 대장`, '언제 지웁니까?']], [{ text: '설계 완료 점검을 모두 통과하면 화면마다 개발 작업을 만듭니다.' }]]);
  assert.deepEqual([traced(), /언제 지웁니까|남은 것|예약 한 건"|RSVT_NO|VARCHAR/.test(texts(handed)), chapterOf(handed, '5.1 쓰는 테이블')], ['', false, [{ text: '확정한 테이블이 없습니다.' }]]);
  assert.throws(() => buildDocument(studio, `package-${screen.id}`, input), { code: 'STUDIO_DOCUMENT_NOT_FOUND' });
  setItemStatus(studio, process.id, 'draft');
  assert.deepEqual(built(false).blocks.filter(block => block.heading).map(block => block.text), ['1. 설계 완료 점검', '1.1 점검 결과']);
  assert.deepEqual([built(false).filename, JSON.stringify(built(false)).includes('시설 예약 처리'), built(true).front.version], ['업무설계서.docx', false, '시설 예약 처리 · 기준선 전'], 'the name of a business still being drafted is a draft too');
  assert.deepEqual([false, true].map(review => buildDocument(studio, 'work', { ...input, review }).sheets[2].rows.length), [0, 1], 'a business still being drafted is not named in what is handed over');
  assert.ok(booking);
});

test('a submission names the area of a requirement only after functions it holds', () => {
  const { studio, clauses, add, requirement } = written('본문'), top = add('function-tree', '예약 업무', {}), child = add('function-tree', '예약 접수', { parent: '예약 업무' }), booking = requirement('시설 예약', {}, []);
  saveItem(studio, { id: booking.id, name: booking.name, fields: booking.fields, links: [child.id], rev: booking.rev });
  for (const item of [booking, child]) setItemStatus(studio, item.id, 'confirmed');
  const area = (id, review) => buildDocument(studio, id, { clauses, now: LATE, review }).sheets[0].rows[0];
  assert.deepEqual(['rtm', 'requirements-sheet'].map(id => [area(id, false)[3], area(id, true)[3]]), [['예약 접수', '예약 업무'], ['예약 접수', '예약 업무']]);
  setItemStatus(studio, top.id, 'confirmed');
  assert.equal(area('rtm', false)[3], '예약 업무');
});

test('records are listed by the numbers the documents gave them, and a tree by its own places', () => {
  const item = (id, name, fields = {}) => ({ id, name, fields });
  assert.deepEqual(numbered([item('a', '가'), item('b', '나', { refs: ['FN-10'] }), item('c', '다', { refs: ['FN-2'] })]).map(entry => entry.id), ['c', 'b', 'a']);
  const places = list => outline(list).map(entry => [entry.at, entry.item.id, entry.depth]);
  assert.deepEqual(places([item('a', '하위', { parent: '상 위' }), item('b', '상위'), item('c', '홀로', { parent: '없는 상위' }), item('d', '둘째', { parent: '상위' })]), [['1', 'b', 0], ['1.1', 'a', 1], ['1.2', 'd', 1], ['2', 'c', 0]]);
  // Records that name each other as parents still appear once each.
  assert.deepEqual(outline([item('a', '갑', { parent: '을' }), item('b', '을', { parent: '갑' })]).map(entry => entry.item.id).sort(), ['a', 'b']);
  // A record stored before the field existed keeps its content, and the model is told whose number goes there.
  assert.ok(!('refs' in normalizeFields('function-tree', { description: '설명' })) && !('stages' in normalizeFields('process-def', {})));
  assert.match(fieldGuide('function-tree'), /refs\(문서 번호, 문서가 이 항목에 매긴 번호만/);
});
