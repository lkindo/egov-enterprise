// Item store model (ADR-0055). Requirements and deliverable items are small
// independent records; documents are rendered from them. Every function here is
// synchronous and takes the state it changes, so the rules can be tested without
// a model, a server or a workspace.
import { createHash } from 'node:crypto';
import { ARTIFACT_IDS, FIELD_LIMITS, REQUIREMENT_KIND, UNIT_KINDS, drawnFields, fieldConflicts, fieldLabels, fieldText, fieldsOf, isFilled, isKind, isMissing, kindPrefix, mergeFieldsAdditive, normalizeField, normalizeFields, overflowingFields, requirementLines, rowKey, valueOf } from './studio-catalog.mjs';
import { DRAWING_LIMITS, keptWhole, normalizeDrawing, normalizeLayout } from './studio-drawing.mjs';
import { procedureGaps, procedureOf } from './public/studio-flow.mjs';
import { createIndex } from './studio-index.mjs';
import { clauseKey, createRelations, label } from './studio-relations.mjs';

export { clauseKey, label };

export const STUDIO_VERSION = 1;
// `variants` is how many open notes of differing wording one field of one item keeps.
export const STUDIO_LIMITS = { items: 4000, candidates: 2000, issues: 4000, variants: 3, proposals: 1000, evidence: 40, links: 60, apart: 400, jobs: 12, stories: 3000, epics: 200, baselines: 100, questions: 8, tags: 20000, terms: 200 };
/** Issue kinds. A question or a conflict blocks confirmation; a variant only shows that documents word a value differently. */
export const ISSUE_KINDS = ['conflict', 'question', 'variant'];
/** Requirement classes that become work for development; the rest are quality criteria or project management. */
export const DEVELOPMENT_CATEGORIES = ['SFR', 'SIR', 'DAR'];
export const QUALITY_CATEGORIES = ['ECR', 'PER', 'TER', 'SER', 'QUR', 'COR'];
// Runs that wrote stories are no longer started; workspaces still hold the record of earlier ones.
export const JOB_KINDS = ['analyze', 'enrich', 'plan', 'draw', 'procedure'];
export const WORK_STATES = ['todo', 'doing', 'done'];
const WORK_TEXT = 60;
export const JOB_STATUSES = ['running', 'done', 'failed', 'cancelled', 'interrupted'];
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/;
const HASH = /^[a-f0-9]{12}$/;
const fail = code => { throw Object.assign(new Error(code), { code }); };
const sha = value => createHash('sha256').update(value).digest('hex');
const clean = (value, limit) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, limit).trim() : '';
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value, keys) => { if (!plain(value) || Object.keys(value).some(key => !keys.includes(key))) fail('STUDIO_STATE_INVALID'); };
const count = value => Number.isSafeInteger(value) && value >= 0;
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

export const clauseHash = text => sha(text).slice(0, 12);
export const meaningHash = item => sha(JSON.stringify(item.note ? [item.name, item.fields, item.note] : [item.name, item.fields])).slice(0, 16);
/** Everything a document shows of a record. A screen's picture counts here, while a comparison with its requirements only asks what they mean. */
export const contentHash = item => item.drawing ? sha(JSON.stringify([meaningHash(item), layoutOf(item.drawing)])).slice(0, 16) : meaningHash(item);
/** What is drawn on a screen, without what was found about it. */
export const layoutOf = ({ path, states, areas, parts }) => ({ path, states, areas, parts });
/** The content a screen was drawn from. What is added for its development afterwards does not make the picture old. */
const drawnHash = item => meaningHash({ ...item, fields: drawnFields(item.kind, item.fields) });

export function initialStudio() {
  return { version: STUDIO_VERSION, enabled: ['function-tree', 'entity-def', 'screen-def'], seq: {}, numbers: {}, tags: {}, items: [], candidates: [], proposals: [], issues: [], baselines: [], plan: null, jobs: [] };
}

/** Clauses the store can address. A clause is the unit of evidence and of every model request. */
export function clauseMap(backlog) {
  const map = new Map();
  for (const source of backlog?.sources ?? []) {
    if (!ID.test(source?.id ?? '')) continue;
    let section = '';
    for (const clause of source.clauses ?? []) {
      if (!ID.test(clause?.id ?? '') || typeof clause.text !== 'string' || !clause.text.trim()) continue;
      // The heading a clause stands under is how a reader finds it in the document; the first level is the document's own title.
      const headings = [...clause.text.matchAll(/^#{2,6}[^\S\n]+(.+)$/gm)], own = headings.length && !clause.text.slice(0, headings[0].index).replace(/^#[^\S\n].*$/gm, '').trim() ? headings[0][1].trim() : section;
      if (headings.length) section = headings.at(-1)[1].trim();
      map.set(clauseKey(source.id, clause.id), { key: clauseKey(source.id, clause.id), sourceId: source.id, clauseId: clause.id, title: source.title ?? source.id, sourceType: source.sourceType ?? 'other', summary: source.summary ?? '', locator: clause.locator ?? '', section: own.slice(0, 120), text: clause.text, hash: clauseHash(clause.text) });
    }
  }
  return map;
}

function evidenceList(entries) {
  const seen = new Set(), result = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!plain(entry) || !ID.test(entry.s ?? '') || !ID.test(entry.c ?? '') || !HASH.test(entry.h ?? '') || seen.has(clauseKey(entry.s, entry.c))) continue;
    seen.add(clauseKey(entry.s, entry.c)); result.push({ s: entry.s, c: entry.c, h: entry.h });
    if (result.length >= STUDIO_LIMITS.evidence) break;
  }
  return result;
}
const questionList = values => [...new Set((Array.isArray(values) ? values : []).map(value => clean(value, 500)).filter(Boolean))].slice(0, STUDIO_LIMITS.questions);

function validateEvidence(list) {
  if (!Array.isArray(list) || list.length > STUDIO_LIMITS.evidence || !same(list, evidenceList(list))) fail('STUDIO_STATE_INVALID');
}
function validateFields(kind, fields) {
  if (!isKind(kind) || !same(fields, normalizeFields(kind, fields))) fail('STUDIO_STATE_INVALID');
}
/** Stored state is canonical: anything that normalisation would change is rejected, not repaired. */
export function validateStudio(studio) {
  if (studio === undefined) return true;
  exact(studio, ['version', 'enabled', 'seq', 'numbers', 'tags', 'items', 'candidates', 'proposals', 'issues', 'baselines', 'plan', 'jobs', 'terms', 'cover', 'work']);
  if (studio.version !== STUDIO_VERSION || !Array.isArray(studio.enabled) || new Set(studio.enabled).size !== studio.enabled.length || studio.enabled.some(id => !ARTIFACT_IDS.includes(id))) fail('STUDIO_STATE_INVALID');
  for (const counters of [studio.seq, studio.numbers]) if (!plain(counters) || Object.entries(counters).some(([key, value]) => !/^[A-Z]{2,4}$/.test(key) || !count(value))) fail('STUDIO_STATE_INVALID');
  if (!plain(studio.tags) || Object.keys(studio.tags).length > STUDIO_LIMITS.tags) fail('STUDIO_STATE_INVALID');
  for (const [key, tag] of Object.entries(studio.tags)) {
    exact(tag, ['h', 'r', 'a', 'x', 'f']);
    if (key.length > 210 || !(tag.h === '' || HASH.test(tag.h)) || ![0, 1].includes(tag.r) || (tag.f !== undefined && !count(tag.f))) fail('STUDIO_STATE_INVALID');
    for (const list of [tag.a, tag.x]) if (!Array.isArray(list) || new Set(list).size !== list.length || list.some(id => !ARTIFACT_IDS.includes(id))) fail('STUDIO_STATE_INVALID');
  }
  const lists = [['items', STUDIO_LIMITS.items], ['candidates', STUDIO_LIMITS.candidates], ['proposals', STUDIO_LIMITS.proposals], ['issues', STUDIO_LIMITS.issues], ['baselines', STUDIO_LIMITS.baselines], ['jobs', STUDIO_LIMITS.jobs]];
  for (const [key, limit] of lists) if (!Array.isArray(studio[key]) || studio[key].length > limit) fail('STUDIO_STATE_INVALID');
  const ids = new Set();
  const unique = id => { if (!ID.test(id ?? '') || ids.has(id)) fail('STUDIO_STATE_INVALID'); ids.add(id); };
  for (const item of studio.items) {
    exact(item, ['id', 'kind', 'name', 'fields', 'evidence', 'links', 'apart', 'status', 'number', 'origin', 'rev', 'flags', 'baseline', 'changed', 'note', 'drawing', 'settled']);
    unique(item.id); validateFields(item.kind, item.fields); validateEvidence(item.evidence);
    if (!item.name || item.name !== clean(item.name, FIELD_LIMITS.name) || !['draft', 'confirmed', 'retired'].includes(item.status) || !['ai', 'user'].includes(item.origin) || !count(item.rev)) fail('STUDIO_STATE_INVALID');
    // A number carries its class; the two may not come apart by any path.
    if (item.number !== undefined && (item.kind !== REQUIREMENT_KIND || !/^[A-Z]{3}-\d{3,5}$/.test(item.number) || item.number.slice(0, 3) !== item.fields.category)) fail('STUDIO_STATE_INVALID');
    if (item.links !== undefined && (!Array.isArray(item.links) || item.links.length > STUDIO_LIMITS.links || item.links.some(id => !ID.test(id)))) fail('STUDIO_STATE_INVALID');
    if (item.apart !== undefined && (!Array.isArray(item.apart) || !item.apart.length || item.apart.length > STUDIO_LIMITS.apart || new Set(item.apart).size !== item.apart.length || item.apart.some(id => typeof id !== 'string' || !ID.test(id) || id === item.id))) fail('STUDIO_STATE_INVALID');
    exact(item.flags, ['fresh', 'enriched']);
    if (item.baseline !== undefined && !/^BL-\d{1,4}$/.test(item.baseline)) fail('STUDIO_STATE_INVALID');
    if (item.changed !== undefined && item.changed !== 1) fail('STUDIO_STATE_INVALID');
    if (item.note !== undefined && item.note !== clean(item.note, FIELD_LIMITS.text)) fail('STUDIO_STATE_INVALID');
    if (item.drawing !== undefined && (item.kind !== DRAWN_KIND || !same(item.drawing, normalizeDrawing(item.drawing)))) fail('STUDIO_STATE_INVALID');
    if (item.settled !== undefined) validateSettled(item);
  }
  for (const candidate of studio.candidates) {
    exact(candidate, ['id', 'kind', 'name', 'fields', 'evidence', 'questions']);
    unique(candidate.id); validateFields(candidate.kind, candidate.fields); validateEvidence(candidate.evidence);
    if (!candidate.name || !same(candidate.questions, questionList(candidate.questions))) fail('STUDIO_STATE_INVALID');
  }
  for (const proposal of studio.proposals) {
    exact(proposal, ['id', 'itemId', 'fields', 'evidence', 'createdAt', 'unsure']);
    if (proposal.unsure !== undefined && proposal.unsure !== 1) fail('STUDIO_STATE_INVALID');
    unique(proposal.id); validateEvidence(proposal.evidence);
    const item = studio.items.find(entry => entry.id === proposal.itemId);
    if (!item || typeof proposal.createdAt !== 'string') fail('STUDIO_STATE_INVALID');
    validateFields(item.kind, proposal.fields);
  }
  for (const issue of studio.issues) {
    exact(issue, ['id', 'kind', 'itemId', 'text', 'field', 'existing', 'incoming', 'fields', 'evidence', 'open', 'resolution', 'createdAt', 'topic', 'alone', 'from']);
    if (issue.from !== undefined && (issue.kind !== 'question' || !Object.hasOwn(ASKERS, issue.from))) fail('STUDIO_STATE_INVALID');
    unique(issue.id); validateEvidence(issue.evidence);
    const item = studio.items.find(entry => entry.id === issue.itemId);
    if (!item || !ISSUE_KINDS.includes(issue.kind) || !issue.text || issue.text !== clean(issue.text, 1000) || ![0, 1].includes(issue.open) || typeof issue.createdAt !== 'string') fail('STUDIO_STATE_INVALID');
    if (issue.fields !== undefined) validateFields(item.kind, issue.fields);
    for (const key of ['field', 'existing', 'incoming', 'resolution']) if (issue[key] !== undefined && (typeof issue[key] !== 'string' || issue[key].length > FIELD_LIMITS.text)) fail('STUDIO_STATE_INVALID');
  }
  // Only a question has a topic, and it names a question that leads a group: one whose topic is itself. An open question
  // is never left in the group of a closed one, and a question that stands alone leads only itself.
  const questions = new Map(studio.issues.filter(issue => issue.kind === 'question').map(issue => [issue.id, issue]));
  for (const issue of studio.issues) {
    const lead = questions.get(issue.topic);
    if (issue.topic !== undefined && (issue.kind !== 'question' || lead?.topic !== issue.topic || (issue.open && !lead.open) || (lead !== issue && lead.alone))) fail('STUDIO_STATE_INVALID');
    if (issue.alone !== undefined && (issue.alone !== 1 || issue.topic !== issue.id)) fail('STUDIO_STATE_INVALID');
  }
  for (const baseline of studio.baselines) {
    exact(baseline, ['id', 'name', 'createdAt', 'ref', 'counts']);
    if (!/^BL-\d{1,4}$/.test(baseline.id ?? '') || !baseline.name || baseline.name !== clean(baseline.name, 120) || typeof baseline.createdAt !== 'string' || !plain(baseline.ref) || !plain(baseline.counts) || Object.values(baseline.counts).some(value => !count(value))) fail('STUDIO_STATE_INVALID');
  }
  if (studio.terms !== undefined) validateTerms(studio.terms, unique);
  if (studio.cover !== undefined) { exact(studio.cover, COVER_FIELDS); if (!Object.keys(studio.cover).length || Object.values(studio.cover).some(value => !value || value !== clean(value, FIELD_LIMITS.name))) fail('STUDIO_STATE_INVALID'); }
  if (studio.work !== undefined) {
    if (!Array.isArray(studio.work) || !studio.work.length) fail('STUDIO_STATE_INVALID');
    const seen = new Set();
    for (const entry of studio.work) {
      exact(entry, ['id', 'round', 'owner', 'state', 'at']);
      if (seen.has(entry.id) || ![...UNIT_KINDS, PROCEDURE_KIND].includes(itemById(studio, entry.id)?.kind) || !WORK_STATES.includes(entry.state) || ['round', 'owner'].some(key => entry[key] !== clean(entry[key], WORK_TEXT)) || (entry.state === 'done' ? !/^\d{4}-\d{2}-\d{2}$/.test(entry.at) : entry.at !== '')) fail('STUDIO_STATE_INVALID');
      seen.add(entry.id);
    }
  }
  // Stories written by earlier versions are kept as they are. Nothing reads or changes them any more.
  if (studio.plan !== null) {
    exact(studio.plan, ['epics', 'stories', 'updatedAt']);
    if (!Array.isArray(studio.plan.epics) || studio.plan.epics.length > STUDIO_LIMITS.epics || !Array.isArray(studio.plan.stories) || studio.plan.stories.length > STUDIO_LIMITS.stories || typeof studio.plan.updatedAt !== 'string') fail('STUDIO_STATE_INVALID');
    for (const epic of studio.plan.epics) { exact(epic, ['id', 'name']); unique(epic.id); if (!epic.name || epic.name !== clean(epic.name, FIELD_LIMITS.name)) fail('STUDIO_STATE_INVALID'); }
    for (const story of studio.plan.stories) {
      exact(story, ['id', 'epicId', 'reqId', 'title', 'role', 'want', 'green', 'red', 'hash']);
      unique(story.id);
      if (!studio.plan.epics.some(epic => epic.id === story.epicId) || !ID.test(story.reqId ?? '') || !story.title || !/^[a-f0-9]{16}$/.test(story.hash ?? '')) fail('STUDIO_STATE_INVALID');
      for (const key of ['title', 'role', 'want']) if (story[key] !== clean(story[key], key === 'want' ? FIELD_LIMITS.text : FIELD_LIMITS.name)) fail('STUDIO_STATE_INVALID');
      for (const key of ['green', 'red']) if (!Array.isArray(story[key]) || story[key].length > 12 || story[key].some(line => !line || line !== clean(line, FIELD_LIMITS.listItem))) fail('STUDIO_STATE_INVALID');
    }
  }
  for (const job of studio.jobs) {
    exact(job, ['id', 'kind', 'status', 'startedAt', 'completedAt', 'stage', 'done', 'total', 'calls', 'requestBytes', 'maxRequestBytes', 'outputBytes', 'inputTokens', 'outputTokens', 'failures', 'errorCode', 'summary', 'target', 'promptVersion']);
    unique(job.id);
    if (!JOB_KINDS.includes(job.kind) || !JOB_STATUSES.includes(job.status) || typeof job.startedAt !== 'string' || typeof job.stage !== 'string' || job.stage.length > 80 || !plain(job.summary) || Object.values(job.summary).some(value => !count(value))) fail('STUDIO_STATE_INVALID');
    for (const key of ['done', 'total', 'calls', 'requestBytes', 'maxRequestBytes', 'outputBytes', 'inputTokens', 'outputTokens', 'failures']) if (!count(job[key])) fail('STUDIO_STATE_INVALID');
    if (job.errorCode !== undefined && !/^[A-Z][A-Z0-9_]{2,80}$/.test(job.errorCode)) fail('STUDIO_STATE_INVALID');
    if (job.target !== undefined && !ID.test(job.target)) fail('STUDIO_STATE_INVALID');
  }
  return true;
}

/** Who wrote and approved the documents. Kept apart from the records: it is printed, not analysed. */
const COVER_FIELDS = ['writer', 'approver'];
export function saveCover(studio, values) {
  if (COVER_FIELDS.some(key => typeof values[key] !== 'string' || values[key].replace(/\s+/g, ' ').trim().length > FIELD_LIMITS.name)) fail('INVALID_REQUEST');
  const cover = Object.fromEntries(COVER_FIELDS.map(key => [key, clean(values[key], FIELD_LIMITS.name)]).filter(([, value]) => value));
  if (Object.keys(cover).length) studio.cover = cover; else delete studio.cover;
}

function nextId(studio, prefix, width = 4) {
  studio.seq[prefix] = (studio.seq[prefix] ?? 0) + 1;
  return `${prefix}-${String(studio.seq[prefix]).padStart(width, '0')}`;
}
export const itemById = (studio, id) => studio.items.find(item => item.id === id);
/** Open questions and conflicts of an item: what a person has to decide before it can be confirmed. */
export const openIssues = (studio, id) => studio.issues.filter(issue => issue.open && issue.kind !== 'variant' && issue.itemId === id);
export const openVariants = (studio, id) => studio.issues.filter(issue => issue.open && issue.kind === 'variant' && issue.itemId === id);
export const proposalsOf = (studio, id) => studio.proposals.filter(proposal => proposal.itemId === id);
/** Open questions that have not been compared with the earlier ones yet. `topic` is set once a question has been: to the question it repeats, or to itself. */
export const ungroupedQuestions = studio => studio.issues.filter(issue => issue.open && issue.kind === 'question' && issue.topic === undefined);
/** The open questions that ask what this one asks, itself included. A person answers them once. */
export const questionGroup = (studio, issue) => issue.topic === undefined ? [issue] : studio.issues.filter(entry => entry.open && entry.kind === 'question' && entry.topic === issue.topic);
/**
 * A question about one record's own content is never compared with the
 * questions of other records, in either direction: it joins no group and no
 * question joins it. These are the questions raised as `alone` and the notice
 * the program attaches when content was cut.
 */
const CUT_NOTICE = '길이 한도를 넘어 일부만 담겼습니다';
export const standsAlone = issue => issue.alone === 1 || issue.text.includes(CUT_NOTICE);

/** What still has to be sent to the model, derived from state. Nothing is queued separately, so an interrupted run resumes by running again. */
export function pendingWork(studio, backlog) {
  const classify = [], extract = Object.fromEntries(studio.enabled.map(type => [type, []]));
  for (const clause of clauseMap(backlog).values()) {
    const tag = studio.tags[clause.key];
    if (!tag || tag.h !== clause.hash) { classify.push(clause); continue; }
    for (const type of studio.enabled) if (tag.a.includes(type) && !tag.x.includes(type)) extract[type].push(clause);
  }
  return { classify, extract, merge: studio.candidates.length, questions: ungroupedQuestions(studio).length };
}
export function applyTag(studio, clause, { requirement, artifacts }) {
  studio.tags[clause.key] = { h: clause.hash, r: requirement ? 1 : 0, a: [...new Set(artifacts)].filter(id => ARTIFACT_IDS.includes(id)), x: [] };
}
/** A clause the model twice failed to classify is closed as unrelated and counted, never retried forever. */
export function failTag(studio, clause) {
  const failures = (studio.tags[clause.key]?.f ?? 0) + 1;
  studio.tags[clause.key] = { h: failures >= 2 ? clause.hash : '', r: 0, a: [], x: [], f: failures };
}
export function markExtracted(studio, clauses, type) {
  for (const clause of clauses) { const tag = studio.tags[clause.key]; if (tag && tag.h === clause.hash && !tag.x.includes(type)) tag.x.push(type); }
}

export function addCandidate(studio, { kind, name, fields, evidence, questions }) {
  if (!isKind(kind)) return null;
  // Content beyond a field's limit is not kept; the candidate then carries a question that says so, which blocks confirmation until a person has looked.
  const over = overflowingFields(kind, fields);
  const notice = over.length ? [`‘${fieldLabels(kind, over)}’의 내용이 ${CUT_NOTICE}. 근거 조각과 대조해 나누어 적어 주세요.`] : [];
  const candidate = { id: nextId(studio, 'CND', 5), kind, name: clean(name, FIELD_LIMITS.name), fields: normalizeFields(kind, fields), evidence: evidenceList(evidence), questions: questionList([...notice, ...(Array.isArray(questions) ? questions : [])]) };
  if (!candidate.name || !candidate.evidence.length) return null;
  if (studio.candidates.length >= STUDIO_LIMITS.candidates) fail('STUDIO_CAPACITY');
  studio.candidates.push(candidate);
  return candidate;
}

/** Text of an item for search and for the compact form sent to the model. */
export function itemText(kind, fields, limit = 1200) {
  return fieldsOf(kind).filter(spec => spec.key !== 'category').map(spec => fieldText(spec, fields[spec.key])).filter(Boolean).join(' · ').slice(0, limit);
}
export const searchParts = (kind, name, fields) => [[name, 3], [itemText(kind, fields), 1]];
/**
 * Finds the few existing items of one kind that resemble a candidate. The
 * returned function is reused for a whole round so the index is built once.
 */
export function neighborIndex(studio, kind) {
  const pool = new Map(studio.items.filter(item => item.kind === kind && item.status !== 'retired').map(item => [item.id, item]));
  const index = createIndex([...pool.values()].map(item => ({ id: item.id, parts: searchParts(kind, item.name, item.fields) })));
  return (name, fields, limit = 6) => index.search(searchParts(kind, name, fields), limit, 0.18).map(hit => ({ item: pool.get(hit.id), score: hit.score }));
}

export function createItem(studio, { kind, name, fields, evidence = [], origin = 'ai' }) {
  if (!isKind(kind)) fail('STUDIO_KIND_INVALID');
  if (studio.items.length >= STUDIO_LIMITS.items) fail('STUDIO_CAPACITY');
  const item = { id: nextId(studio, kindPrefix(kind)), kind, name: clean(name, FIELD_LIMITS.name), fields: normalizeFields(kind, fields), evidence: evidenceList(evidence), status: 'draft', origin, rev: 1, flags: { fresh: 1 } };
  if (!item.name) fail('STUDIO_NAME_REQUIRED');
  settledByHand(item);
  studio.items.push(item);
  return item;
}
/** A clause cited again after its text changed takes the place of the citation of its old text. */
function addEvidence(item, evidence) { const now = new Map(evidence.map(entry => [clauseKey(entry.s, entry.c), entry])); item.evidence = evidenceList([...item.evidence.map(entry => now.get(clauseKey(entry.s, entry.c)) ?? entry), ...evidence]); }
function touch(item) { item.rev += 1; if (item.baseline) item.changed = 1; }
/**
 * Attaches questions a person has to answer to an item. Returns how many were
 * new. A full store is an error: an open question blocks confirmation, so one
 * may not be left out without a trace. `alone` marks questions about this one
 * record only (what would fill its own empty field), which are never compared
 * with the questions of other records. A question a drawing or a procedure
 * raised before is the documents' own from now on: it stays when that drawing
 * goes, and it is open again if it went already.
 */
export function raiseQuestions(studio, item, questions, evidence, now, alone = false) {
  let added = 0;
  for (const text of questionList(questions)) {
    const known = studio.issues.find(issue => issue.kind === 'question' && issue.itemId === item.id && issue.text === text);
    if (known) {
      if (known.from) { delete known.from; known.evidence = evidenceList([...known.evidence, ...evidence]); }
      if (withdrawn(known)) { reopen(studio, known); added += 1; }
      continue;
    }
    if (studio.issues.length >= STUDIO_LIMITS.issues) fail('STUDIO_ISSUE_CAPACITY');
    const id = nextId(studio, 'ISS');
    studio.issues.push({ id, kind: 'question', itemId: item.id, text, evidence: evidenceList(evidence), open: 1, createdAt: now, ...(alone ? { topic: id, alone: 1 } : {}) });
    added += 1;
  }
  return added;
}
/** Whether a question was closed by what asked it, not by a person. */
const withdrawn = (issue, by = Object.values(ASKERS)) => !issue.open && by.includes(issue.resolution);
/** Opens a question again. It leaves a group whose first question is closed, and is compared anew. */
function reopen(studio, issue) {
  issue.open = 1; delete issue.resolution;
  if (issue.topic !== undefined && issue.topic !== issue.id && !studio.issues.find(entry => entry.id === issue.topic)?.open) delete issue.topic;
}
/**
 * Records what the comparison found for one open question: it repeats an
 * earlier open question and joins that one's group, or (no `leadId`) it leads a
 * group of its own. Returns false when nothing was recorded — the question was
 * closed or grouped meanwhile, or the one it was compared with no longer leads
 * an open group or stands alone — so the caller compares it again.
 */
export function groupQuestion(studio, id, leadId) {
  const issue = ungroupedQuestions(studio).find(entry => entry.id === id);
  if (!issue) return false;
  if (leadId === undefined) { issue.topic = issue.id; return true; }
  const lead = studio.issues.find(entry => entry.id === leadId && entry.open && entry.kind === 'question' && entry.topic === entry.id && !standsAlone(entry));
  if (!lead) return false;
  issue.topic = lead.id;
  return true;
}
/** Takes one question out of its group, for a person who finds that it asks something else. The rest stay together under the earliest of them. */
export function splitQuestion(studio, id) {
  const issue = studio.issues.find(entry => entry.id === id && entry.open && entry.kind === 'question');
  if (!issue) fail('STUDIO_ISSUE_NOT_FOUND');
  const rest = questionGroup(studio, issue).filter(entry => entry !== issue);
  if (!rest.length) fail('STUDIO_ISSUE_NOT_GROUPED');
  if (issue.topic === issue.id) for (const entry of rest) entry.topic = rest[0].id;
  issue.topic = issue.id;
  return issue;
}
/** Records two statements that cannot both hold, for a person to decide. Returns false when the same open issue is already there. */
function raiseConflict(studio, target, { text, field, existing, incoming, fields, evidence }, now) {
  if (studio.issues.some(issue => issue.open && issue.kind === 'conflict' && issue.itemId === target.id && issue.text === text && issue.incoming === incoming)) return false;
  if (studio.issues.length >= STUDIO_LIMITS.issues) fail('STUDIO_ISSUE_CAPACITY');
  studio.issues.push({ id: nextId(studio, 'ISS'), kind: 'conflict', itemId: target.id, text, ...(field ? { field } : {}), ...(existing ? { existing } : {}), ...(incoming ? { incoming } : {}),
    ...(fields ? { fields: normalizeFields(target.kind, fields) } : {}), evidence: evidenceList(evidence), open: 1, createdAt: now });
  return true;
}
const variantText = (kind, field) => `‘${fieldLabels(kind, [field])}’ 값이 문서마다 다릅니다.`;
/**
 * Notes that another document words a short value or a table row differently.
 * The program cannot tell wording from contradiction, so this never blocks
 * confirmation and never stops a run: a field keeps a few notes, and a full
 * store takes no more. The candidate's source is still cited on the record.
 */
function raiseVariant(studio, target, { field, existing, incoming, fields, evidence }, now) {
  const open = studio.issues.filter(issue => issue.open && issue.kind === 'variant' && issue.itemId === target.id && issue.field === field);
  if (open.some(issue => issue.incoming === incoming) || open.length >= STUDIO_LIMITS.variants || studio.issues.length >= STUDIO_LIMITS.issues) return false;
  studio.issues.push({ id: nextId(studio, 'ISS'), kind: 'variant', itemId: target.id, text: variantText(target.kind, field), field, existing, incoming,
    ...(fields ? { fields: normalizeFields(target.kind, fields) } : {}), evidence: evidenceList(evidence), open: 1, createdAt: now });
  return true;
}
/**
 * Differences the program itself raised were once stored as conflicts and
 * blocked confirmation. They become notes; what the model judged a conflict
 * stays one, even when its note uses the same words. The two are told apart by
 * what was stored: the program kept nothing else for a text value and only the
 * one differing row for a table, while a model conflict always carries the
 * candidate's whole content and never quotes a table row as the existing
 * statement. Records changed here are all kept, however many a field has.
 * Returns how many were changed.
 */
export function demoteProgramConflicts(studio) {
  let changed = 0;
  for (const issue of studio.issues) {
    if (issue.kind !== 'conflict' || !issue.field || !issue.existing || !issue.incoming) continue;
    const item = itemById(studio, issue.itemId), spec = item && fieldsOf(item.kind).find(entry => entry.key === issue.field);
    if (!spec || issue.text !== variantText(item.kind, spec.key)) continue;
    const own = spec.type === 'text' ? issue.fields === undefined
      : spec.type === 'rows' && issue.fields !== undefined && valueOf(spec, issue.fields).length === 1 && fieldsOf(item.kind).every(entry => entry.key === spec.key || !isFilled(issue.fields[entry.key]));
    if (own) { issue.kind = 'variant'; changed += 1; }
  }
  return changed;
}
/** What the field a note is about holds now. The note's own `existing` is what it held when the note was written. */
export function variantCurrent(studio, issue) {
  const item = itemById(studio, issue.itemId), spec = item && fieldsOf(item.kind).find(entry => entry.key === issue.field);
  if (!spec) return '';
  if (spec.type === 'text') return valueOf(spec, item.fields);
  const row = valueOf(spec, issue.fields)[0], match = row && spec.type === 'rows' ? valueOf(spec, item.fields).find(entry => rowKey(spec, entry) === rowKey(spec, row)) : null;
  return match ? fieldText(spec, [match]) : '';
}

/** Leaves content as a change proposal for a person to take or decline. The same offer is not made twice. An `unsure` one may hold a statement the person already turned down, so it is only taken on its own. */
function propose(studio, target, fields, evidence, now, unsure = false) {
  if (studio.proposals.some(proposal => proposal.itemId === target.id && same(proposal.fields, fields) && same(proposal.evidence, evidence))) return;
  if (studio.proposals.length >= STUDIO_LIMITS.proposals) fail('STUDIO_CAPACITY');
  studio.proposals.push({ id: nextId(studio, 'PRP'), itemId: target.id, fields, evidence, createdAt: now, ...(unsure ? { unsure: 1 } : {}) });
}
const bare = value => value.replace(/[\s.,;:!?'"‘’“”·。]+/g, '').toLowerCase();
/**
 * How a field says a quotation: `says` when it does at all, and `entries` when it is certain which of them it is — the
 * one worded like it, or the several it joins in the order of the document. An entry it merely contains is a statement
 * of its own, and a quotation that is a part of an entry, or could be either of two, names none.
 */
function quotedIn(entries, quotation) {
  const quoted = bare(quotation), exact = entries.filter(entry => entry === quotation), holding = entries.filter(entry => bare(entry).includes(quoted));
  if (exact.length || holding.length) return { says: true, entries: exact.length ? exact : holding.length === 1 && bare(holding[0]) === quoted ? holding : [] };
  const parts = entries.filter(entry => bare(entry) && quoted.includes(bare(entry))), joined = parts.map(bare).join('') === quoted;
  return { says: joined, entries: joined ? parts : [] };
}
/**
 * What a conflicting document says beyond the statement in dispute and the record does not hold yet, or null. The
 * statement is left out only when it is certain which one it is: in the disputed field, or, when no field is known, the
 * one entry in the only field offered that says it. The same words in another field stand on their own. Otherwise
 * nothing is dropped on a guess: all of it is kept and `unsure` says that the statement turned down may be among it.
 * Nothing is cut to the room the record has: a proposal that does not fit waits until there is room.
 */
function beyondDispute(item, issue) {
  const specs = fieldsOf(item.kind), rest = {};
  for (const spec of specs) {
    const held = valueOf(spec, item.fields), offered = valueOf(spec, issue.fields);
    if (spec.type === 'text') { if (!held && offered) rest[spec.key] = offered; continue; }
    const identity = entry => spec.type === 'list' ? entry.toLowerCase() : rowKey(spec, entry), known = new Set(held.map(identity));
    rest[spec.key] = offered.filter(entry => !known.has(identity(entry)));
  }
  const quoted = spec => quotedIn(spec.type === 'rows' ? [] : [valueOf(spec, issue.fields)].flat().filter(Boolean), issue.incoming);
  const saying = specs.filter(spec => issue.field ? spec.key === issue.field : isFilled(rest[spec.key]) && quoted(spec).says);
  const at = saying.length === 1 ? saying[0] : null, { says, entries: found } = at ? quoted(at) : { says: false, entries: [] };
  const entries = issue.field || found.length === 1 ? found : [];
  // A disputed field that offers nothing cannot bring the statement back, however it is worded.
  const certain = entries.length > 0 || (says && !isFilled(rest[at.key]));
  if (entries.length) rest[at.key] = at.type === 'text' ? '' : rest[at.key].filter(entry => !entries.includes(entry));
  if (!Object.values(rest).some(isFilled)) return null;
  return { fields: normalizeFields(item.kind, rest), unsure: !certain };
}

/**
 * Applies one merge decision. The model only judges identity and names a
 * conflict; what is merged is always the candidate's own extracted content.
 *
 * A confirmed record is never changed here, not even its sources: what the
 * candidate would add waits as a proposal. The same holds for a draft when
 * `decision.review` says the comparison did not see both texts in full.
 * Additions that do not fit are raised as issues, and structured values that
 * differ are kept as notes, so the candidate's content leaves a trace.
 */
export function settleCandidate(studio, candidateId, decision, now) {
  const index = studio.candidates.findIndex(candidate => candidate.id === candidateId);
  if (index < 0) fail('STUDIO_CANDIDATE_NOT_FOUND');
  const [candidate] = studio.candidates.splice(index, 1);
  const target = ['same', 'conflict'].includes(decision?.action) ? studio.items.find(item => item.id === decision.target && item.kind === candidate.kind && item.status !== 'retired') : null;
  if (!target) {
    const item = createItem(studio, candidate);
    raiseQuestions(studio, item, candidate.questions, candidate.evidence, now);
    return { outcome: 'added', item, conflicts: 0 };
  }
  if (decision.action === 'conflict') {
    // The requirement class is never a statement to replace: a numbered requirement keeps its class.
    const spec = fieldsOf(target.kind).find(entry => entry.key === decision.field && entry.key !== 'category');
    const existing = clean(decision.existing, FIELD_LIMITS.text), known = spec && (spec.type === 'text' ? target.fields[spec.key] === existing : spec.type === 'list' && valueOf(spec, target.fields).includes(existing));
    raiseConflict(studio, target, { text: clean(decision.note, 1000) || `‘${candidate.name}’의 내용이 기존 내용과 다릅니다.`, field: known ? spec.key : undefined, existing: known ? existing : undefined,
      incoming: clean(decision.incoming, FIELD_LIMITS.text), fields: candidate.fields, evidence: candidate.evidence }, now);
    raiseQuestions(studio, target, candidate.questions, candidate.evidence, now);
    return { outcome: 'conflict', item: target, conflicts: 0 };
  }
  const merged = mergeFieldsAdditive(target.kind, target.fields, candidate.fields);
  raiseQuestions(studio, target, candidate.questions, candidate.evidence, now);
  let conflicts = 0, variants = 0;
  for (const conflict of fieldConflicts(target.kind, target.fields, candidate.fields)) {
    if (raiseVariant(studio, target, { field: conflict.field, existing: conflict.existing, incoming: conflict.incoming, fields: conflict.rows ? { [conflict.field]: conflict.rows } : undefined, evidence: candidate.evidence }, now)) variants += 1;
  }
  if (merged.overflow.length && raiseConflict(studio, target, { text: `‘${fieldLabels(target.kind, merged.overflow)}’에 더할 내용이 한도를 넘어 다 담지 못했습니다. 항목을 나누거나 정리한 뒤 아래 내용을 반영해 주세요.`, fields: candidate.fields, evidence: candidate.evidence }, now)) conflicts += 1;
  const cited = new Set(target.evidence.map(entry => `${clauseKey(entry.s, entry.c)}#${entry.h}`)), fresh = candidate.evidence.filter(entry => !cited.has(`${clauseKey(entry.s, entry.c)}#${entry.h}`));
  if (!merged.changed.length && (!fresh.length || target.status !== 'confirmed')) { addEvidence(target, fresh); return { outcome: 'duplicate', item: target, conflicts, variants }; }
  if (target.status === 'confirmed' || decision.review === true) {
    propose(studio, target, normalizeFields(target.kind, merged.added), candidate.evidence, now);
    return { outcome: 'proposed', item: target, conflicts, variants };
  }
  target.fields = merged.fields; addEvidence(target, candidate.evidence); target.flags.enriched = 1; touch(target);
  return { outcome: 'enriched', item: target, conflicts, variants };
}

export const missingFields = item => fieldsOf(item.kind).filter(spec => isMissing(spec, item.fields)).map(spec => spec.key);
export const itemReady = (studio, item) => item.status !== 'retired' && !missingFields(item).length && (item.evidence.length > 0 || item.origin === 'user') && !openIssues(studio, item.id).length;
export function itemScore(studio, item) {
  // A field most records rightly leave out says nothing about how complete this one is.
  const specs = fieldsOf(item.kind), required = specs.filter(spec => spec.required), optional = specs.filter(spec => !spec.required && !spec.sparse);
  const ratio = list => list.length ? list.filter(spec => spec.required ? !isMissing(spec, item.fields) : isFilled(item.fields[spec.key])).length / list.length : 1;
  const grounded = item.evidence.length > 0 || item.origin === 'user';
  return Math.round(ratio(required) * 70 + ratio(optional) * 10 + (grounded ? 10 : 0) + (openIssues(studio, item.id).length ? 0 : 10));
}

/**
 * Changes the status of a record. `rev` is the revision the person was looking at: a record that an
 * analysis or another window changed since then is not the one they decided on, so nothing is changed.
 */
export function setItemStatus(studio, id, status, rev) {
  const item = itemById(studio, id);
  if (!item) fail('STUDIO_ITEM_NOT_FOUND');
  if (!['draft', 'confirmed', 'retired'].includes(status)) fail('STUDIO_STATUS_INVALID');
  if (rev !== undefined && item.rev !== rev) fail('STUDIO_ITEM_CONFLICT');
  if (status === 'confirmed') {
    if (!itemReady(studio, item)) fail('STUDIO_NOT_READY');
    if (item.kind === REQUIREMENT_KIND && !item.number) {
      // Numbers are issued once per class and never reused or renumbered.
      const category = item.fields.category;
      studio.numbers[category] = (studio.numbers[category] ?? 0) + 1;
      item.number = `${category}-${String(studio.numbers[category]).padStart(3, '0')}`;
    }
    item.flags = {};
  }
  if (item.status !== status) { item.status = status; touch(item); }
  return item;
}
/**
 * Confirms the drafts a person saw as ready, all or none. A record that changed, left the drafts or stopped being
 * ready since the screen was drawn is a conflict, and a draft that became ready later is not named: only what the
 * person saw is confirmed.
 */
export function confirmShown(studio, kind, shown) {
  const items = shown.map(({ id, rev }) => {
    const item = itemById(studio, id);
    if (!item || item.kind !== kind || item.rev !== rev || item.status !== 'draft' || !itemReady(studio, item)) fail('STUDIO_ITEM_CONFLICT');
    return item;
  });
  for (const item of items) setItemStatus(studio, item.id, 'confirmed');
  return items;
}
/** Human edit or manual creation. A numbered requirement keeps its class. */
export function saveItem(studio, { id, kind, name, fields, links, rev }) {
  // What a person typed is saved whole or not at all; nothing is cut to fit.
  if (overflowingFields(id === undefined ? kind : itemById(studio, id)?.kind, fields).length || String(name ?? '').replace(/\s+/g, ' ').trim().length > FIELD_LIMITS.name) fail('STUDIO_FIELD_TOO_LONG');
  if (id === undefined) {
    const item = createItem(studio, { kind, name, fields, origin: 'user' });
    if (links !== undefined) item.links = linkList(studio, item, links);
    return item;
  }
  const item = itemById(studio, id);
  if (!item) fail('STUDIO_ITEM_NOT_FOUND');
  if (item.rev !== rev) fail('STUDIO_ITEM_CONFLICT');
  const next = normalizeFields(item.kind, fields), title = clean(name, FIELD_LIMITS.name);
  if (!title) fail('STUDIO_NAME_REQUIRED');
  if (item.number && next.category !== item.fields.category) fail('STUDIO_CATEGORY_LOCKED');
  // A confirmed record stays complete: emptying a required field needs the confirmation withdrawn first.
  if (item.status === 'confirmed' && fieldsOf(item.kind).some(spec => isMissing(spec, next))) fail('STUDIO_NOT_READY');
  const last = structuredClone({ fields: item.fields, settled: item.settled });
  item.name = title; item.fields = next; settledByHand(item, last);
  // A procedure a person removed has nothing left to ask.
  if (last.settled && !item.settled) closeSuperseded(studio, last.settled, null, 'procedure');
  if (links !== undefined) item.links = linkList(studio, item, links);
  touch(item);
  return item;
}
function linkList(studio, item, links) {
  if (!Array.isArray(links)) fail('STUDIO_LINK_INVALID');
  const result = [...new Set(links)].filter(id => id !== item.id && studio.items.some(other => other.id === id));
  if (result.length !== new Set(links).size || result.length > STUDIO_LIMITS.links) fail('STUDIO_LINK_INVALID');
  // A link two records had before they were parted is not shown where links are edited, so it waits there for them to be brought together again.
  const waiting = (item.links ?? []).filter(id => !result.includes(id) && isApart(studio, item.id, id));
  if (result.length + waiting.length > STUDIO_LIMITS.links) fail('STUDIO_LINK_INVALID');
  // Linking two records takes back that they have nothing to do with each other.
  for (const id of result) keepApart(studio, item.id, id, false);
  return [...result, ...waiting];
}
const isApart = (studio, left, right) => [[left, right], [right, left]].some(([id, other]) => itemById(studio, id)?.apart?.includes(other));
/** Records or takes back that two records have nothing to do with each other, whatever the documents or a link seem to say. */
function keepApart(studio, left, right, apart) {
  for (const [id, other] of [[left, right], [right, left]]) {
    const item = itemById(studio, id), rest = (item.apart ?? []).filter(entry => entry !== other);
    if (rest.length) item.apart = rest; else delete item.apart;
  }
  if (!apart) return;
  const item = itemById(studio, left);
  if ((item.apart?.length ?? 0) >= STUDIO_LIMITS.apart) fail('STUDIO_CAPACITY');
  (item.apart ??= []).push(right);
}
/**
 * Parts a record from every record in `from`, or takes that back: what tied them before ties them again. When nothing
 * does, because the documents changed meanwhile, it is linked to the first. `rev` is what the person was looking at. The
 * records say what they said, so nothing is marked as changed, but whoever has one of them open for editing has to look
 * again: the links shown there are old.
 */
export function partItems(studio, { id, from, rev, apart }, clauses) {
  const item = itemById(studio, id);
  if (!item || !Array.isArray(from) || !from.length || from.some(other => other === id || !itemById(studio, other))) fail('STUDIO_ITEM_NOT_FOUND');
  if (item.rev !== rev) fail('STUDIO_ITEM_CONFLICT');
  for (const other of new Set(from)) keepApart(studio, other, id, apart);
  const first = itemById(studio, from[0]);
  if (!apart && !createRelations(studio, clauses)(item).some(other => from.includes(other.id))) {
    if ((first.links?.length ?? 0) >= STUDIO_LIMITS.links) fail('STUDIO_LINK_INVALID');
    first.links = [...first.links ?? [], id];
  }
  for (const own of new Set([id, ...from])) itemById(studio, own).rev += 1;
}
/**
 * A person compared a record with its sources as they are now: a clause that changed is cited as it stands, one that is
 * no longer in the documents is let go. A record with none left rests on the word of that person.
 */
export function renewSources(studio, { id, rev }, clauses) {
  const item = itemById(studio, id);
  if (!item) fail('STUDIO_ITEM_NOT_FOUND');
  if (item.rev !== rev) fail('STUDIO_ITEM_CONFLICT');
  const now = item.evidence.flatMap(entry => { const clause = clauses.get(clauseKey(entry.s, entry.c)); return clause ? [{ ...entry, h: clause.hash }] : []; });
  if (JSON.stringify(now) === JSON.stringify(item.evidence)) return item;
  item.evidence = evidenceList(now);
  if (!item.evidence.length) item.origin = 'user';
  touch(item);
  return item;
}

// A row of the same name keeps a proposed row when it says the same in every cell the proposal fills; a cell the
// proposal leaves empty may hold more, which loses nothing the proposal offers.
const rowKept = (spec, list, row) => list.some(entry => rowKey(spec, entry) === rowKey(spec, row) && spec.columns.slice(1).every(([key]) => !row[key] || entry[key] === row[key]));
/**
 * The record's fields with every entry of `fields` added, or null when one of them would not be there afterwards: the
 * field is full, a text it would fill has been written since, or no row of the same name says what the proposed row
 * says in every cell it fills. The test is what the result holds, not whether the merge ran out of room: a proposed
 * row that another row of the same name already covers needs no room of its own.
 */
function mergedWhole(kind, current, fields) {
  const merged = mergeFieldsAdditive(kind, current, fields), proposed = normalizeFields(kind, fields);
  const kept = fieldsOf(kind).every(spec => {
    const value = proposed[spec.key], result = valueOf(spec, merged.fields);
    if (!isFilled(value)) return true;
    if (spec.type === 'text') return result === value;
    if (spec.type === 'list') { const held = new Set(result.map(entry => entry.toLowerCase())); return value.every(entry => held.has(entry.toLowerCase())); }
    return value.every(row => rowKept(spec, result, row));
  });
  return kept ? merged.fields : null;
}
/**
 * Applies or closes a change proposal. It is checked before anything changes: a proposal that can no longer be
 * applied whole stays where it is, so the person can tidy the record and apply it, or close it unapplied.
 */
export function decideProposal(studio, id, accept) {
  const index = studio.proposals.findIndex(proposal => proposal.id === id);
  if (index < 0) fail('STUDIO_PROPOSAL_NOT_FOUND');
  const proposal = studio.proposals[index], item = itemById(studio, proposal.itemId);
  const fields = accept && item ? mergedWhole(item.kind, item.fields, proposal.fields) : null;
  if (accept && item && !fields) fail('STUDIO_FIELD_NO_ROOM');
  studio.proposals.splice(index, 1);
  if (!fields) return item;
  item.fields = fields;
  addEvidence(item, proposal.evidence); touch(item);
  return item;
}
/**
 * Applies the proposals a person saw on one record, one after another. One that cannot be applied whole stays for a
 * decision of its own; when none can, nothing changes. A proposal no longer there means the screen was out of date.
 * One that may hold what the person turned down is never among them.
 */
export function acceptProposals(studio, itemId, ids) {
  if (ids.some(id => !studio.proposals.some(proposal => proposal.id === id && proposal.itemId === itemId && !proposal.unsure))) fail('STUDIO_ITEM_CONFLICT');
  let applied = 0;
  for (const id of ids) {
    try { decideProposal(studio, id, true); applied += 1; }
    catch (error) { if (error.code !== 'STUDIO_FIELD_NO_ROOM') throw error; }
  }
  if (!applied) fail('STUDIO_FIELD_NO_ROOM');
  return applied;
}
/**
 * Where a person's answer goes on a record: its list of details or rules, or
 * its note when the record has no such list or the list is full. Returns what
 * to change, or null when neither can hold the answer whole.
 */
function withAnswer(item, answer) {
  const spec = fieldsOf(item.kind).find(entry => entry.key === 'details' || entry.key === 'rules');
  const list = spec ? normalizeField(spec, [...item.fields[spec.key], answer]) : [];
  if (list.includes(answer)) return { fields: { ...item.fields, [spec.key]: list } };
  const note = [item.note, answer].filter(Boolean).join(' / ');
  return note.length <= FIELD_LIMITS.text ? { note } : null;
}
/**
 * Closes an issue with a person's decision. `adopt` takes the new document's
 * statement: a note on a text field replaces it whatever it holds by now, the
 * statement an issue quoted is replaced while it is still there, and a table
 * row replaces the row of the same name. Otherwise it only adds and
 * replaces nothing, so a text the person rewrote since stays as written; an
 * addition that does not fit whole closes nothing. A conflict is about one
 * statement: whichever side is chosen, what else the document said is left as a
 * proposal, since a document that is wrong on one point may be right on others.
 * A question is closed with the person's answer, or dismissed;
 * the questions grouped with it ask the same thing and close with it, and the
 * answer is added once to every record they are attached to. Several questions
 * close only when `group` names exactly them: a person decides about the
 * questions that were on screen, not about one that joined the group since.
 */
export function resolveIssue(studio, id, { choice, note, group }) {
  const issue = studio.issues.find(entry => entry.id === id && entry.open);
  if (!issue) fail('STUDIO_ISSUE_NOT_FOUND');
  const item = itemById(studio, issue.itemId);
  const answer = clean(note);
  if (choice !== 'dismiss' && answer.length > FIELD_LIMITS.listItem) fail('STUDIO_ANSWER_TOO_LONG');
  if (issue.kind === 'question') {
    const members = questionGroup(studio, issue);
    if ((members.length > 1 || group !== undefined) && !(Array.isArray(group) && same([...group].sort(), members.map(entry => entry.id).sort()))) fail('STUDIO_GROUP_CHANGED');
    // A question is the model's; a person may close it without an answer and the record stays as it is.
    if (choice !== 'dismiss' && !answer) fail('STUDIO_ANSWER_REQUIRED');
    // Every record is checked before any is changed: an answer that one of them cannot hold whole closes nothing.
    const written = choice === 'dismiss' ? [] : [...new Set(members.map(entry => entry.itemId))].map(itemId => {
      const target = itemById(studio, itemId), next = withAnswer(target, answer);
      if (!next) fail('STUDIO_ANSWER_NO_ROOM');
      return [target, next];
    });
    for (const [target, next] of written) { Object.assign(target, next); touch(target); }
    for (const entry of members) { entry.resolution = choice === 'dismiss' ? '답하지 않고 닫음' : answer; entry.open = 0; }
  } else {
    if (!['keep', 'adopt'].includes(choice)) fail('STUDIO_CHOICE_INVALID');
    if (choice === 'adopt') {
      const spec = fieldsOf(item.kind).find(entry => entry.key === issue.field && entry.key !== 'category'), rows = spec?.type === 'rows' ? issue.fields?.[spec.key] ?? [] : [];
      // A note offers another wording for the field: the person takes it whatever the field holds by now. A conflict replaces only the statement it quoted.
      if (spec && issue.incoming && spec.type === 'text' && (issue.kind === 'variant' || item.fields[spec.key] === issue.existing)) item.fields = normalizeFields(item.kind, { ...item.fields, [spec.key]: issue.incoming });
      else if (spec && issue.incoming && spec.type === 'list' && valueOf(spec, item.fields).includes(issue.existing)) {
        const next = item.fields[spec.key].map(entry => entry === issue.existing ? issue.incoming : entry);
        if (overflowingFields(item.kind, { [spec.key]: next }).length) fail('STUDIO_FIELD_NO_ROOM');
        item.fields[spec.key] = normalizeField(spec, next);
      }
      // A table row is replaced by the row of the same key from the new document; rows it does not name stay.
      // A table that cannot hold every new row closes nothing, like an addition below that does not fit.
      else if (rows.length) {
        // What a person added to a row for its development is no statement of a document, so it stays with the row.
        const own = row => Object.fromEntries(spec.columns.filter(([key, , extra]) => extra?.settled && row[key]).map(([key]) => [key, row[key]]));
        const held = valueOf(spec, item.fields), next = normalizeField(spec, [...held.map(row => { const now = rows.find(entry => rowKey(spec, entry) === rowKey(spec, row)); return now ? { ...now, ...own(row) } : row; }), ...rows.filter(entry => !held.some(row => rowKey(spec, row) === rowKey(spec, entry)))]);
        if (!normalizeField(spec, rows).every(row => rowKept(spec, next, row))) fail('STUDIO_FIELD_NO_ROOM');
        item.fields = normalizeFields(item.kind, { ...item.fields, [spec.key]: next });
      } else {
        // Nothing the record holds is replaced here: a conflict carries the candidate's whole content. The only refusal
        // is a field too full for what the issue adds (`merged.overflow`). A text or a same-named row the person changed
        // after the issue was raised is kept as the person wrote it, and the issue still closes: telling that apart
        // needs what the issue meant to add, which it does not record.
        const merged = mergeFieldsAdditive(item.kind, item.fields, issue.fields ?? {});
        if (merged.overflow.length) fail('STUDIO_FIELD_NO_ROOM');
        item.fields = merged.fields;
      }
      addEvidence(item, issue.evidence); touch(item);
    }
    // Without a quoted statement the whole content was on screen, and the choice was about all of it.
    const rest = issue.kind === 'conflict' && issue.incoming && issue.fields ? beyondDispute(item, issue) : null;
    if (rest) propose(studio, item, rest.fields, issue.evidence, issue.createdAt, rest.unsure);
    issue.resolution = clean([choice === 'adopt' ? '다른 문서의 내용을 반영' : '기존 내용 유지', answer].filter(Boolean).join(' — '), FIELD_LIMITS.text);
  }
  issue.open = 0;
  return item;
}

/* ---------- replaced words (ADR-0079) ---------- */
const TERM_TEXT = { old: 60, now: 120, note: 400 };
function validateTerms(terms, unique) {
  // An empty list is not stored: a workspace that watches nothing has no such key.
  if (!Array.isArray(terms) || !terms.length || terms.length > STUDIO_LIMITS.terms || new Set(terms.map(term => label(term?.old))).size !== terms.length) fail('STUDIO_STATE_INVALID');
  for (const term of terms) {
    exact(term, ['id', 'old', 'now', 'note', 'kept', 'createdAt']); unique(term.id);
    for (const [key, limit] of Object.entries(TERM_TEXT)) if (typeof term[key] !== 'string' || term[key] !== clean(term[key], limit)) fail('STUDIO_STATE_INVALID');
    if (label(term.old).length < 2 || typeof term.createdAt !== 'string' || !Array.isArray(term.kept) || term.kept.length > STUDIO_LIMITS.items || new Set(term.kept.map(entry => entry?.i)).size !== term.kept.length) fail('STUDIO_STATE_INVALID');
    for (const entry of term.kept) { exact(entry, ['i', 'h']); if (!ID.test(entry.i ?? '') || !HASH.test(entry.h ?? '')) fail('STUDIO_STATE_INVALID'); }
  }
}
/** Every text a record holds, each entry of a list or a table on its own, with the name of the field it is in. */
function* writtenIn(item) {
  yield ['이름', item.name];
  for (const spec of fieldsOf(item.kind)) {
    if (spec.key === 'category') continue;
    const value = valueOf(spec, item.fields);
    if (spec.type === 'text') { if (value) yield [spec.label, value]; }
    else for (const entry of value) yield [spec.label, spec.type === 'list' ? entry : fieldText(spec, [entry])];
  }
  if (item.note) yield ['메모', item.note];
}
const LATIN = /[a-z0-9]/i;
/**
 * Where a text uses the old word: ignoring spacing, case and width, as a whole word (`SIS` is not in `BASIS`), and
 * not where the word is only a part of its replacement. Returns the words around the first use, or null.
 */
function useIn(text, old, now) {
  // Read letter by letter, so that what is shown is the text as it is written.
  const source = text.normalize('NFC'), at = [];
  let squeezed = '';
  for (let index = 0; index < source.length; index++) for (const character of label(source[index])) { squeezed += character; at.push(index); }
  for (let from = squeezed.indexOf(old); from >= 0; from = squeezed.indexOf(old, from + 1)) {
    const start = at[from], end = at[from + old.length - 1] + 1;
    if ((LATIN.test(old[0]) && LATIN.test(source[start - 1] ?? '')) || (LATIN.test(old.at(-1)) && LATIN.test(source[end] ?? ''))) continue;
    let replaced = false;
    for (let offset = now.indexOf(old); offset >= 0 && !replaced; offset = now.indexOf(old, offset + 1)) replaced = from >= offset && squeezed.startsWith(now, from - offset);
    if (replaced) continue;
    return source.length <= 160 ? source : `${start > 60 ? '…' : ''}${source.slice(Math.max(0, start - 60), end + 80)}${end + 80 < source.length ? '…' : ''}`;
  }
  return null;
}
/** What a record still says with the old word, and the fingerprint of those entries that a decision to keep them is bound to. */
function termUse(item, old, now) {
  const found = [...writtenIn(item)].flatMap(([field, text]) => { const excerpt = useIn(text, old, now); return excerpt === null ? [] : [{ field, text, excerpt }]; });
  return found.length ? { fields: [...new Set(found.map(entry => entry.field))], excerpt: found[0].excerpt, hash: clauseHash(JSON.stringify(found.map(entry => [entry.field, entry.text]))) } : null;
}
const watched = studio => studio.items.filter(item => item.status !== 'retired' && (item.kind === REQUIREMENT_KIND || studio.enabled.includes(item.kind)));
/** For each replaced word, the live records that still use it and how many a person decided to leave as they are. */
export function termReport(studio) {
  if (!studio.terms) return [];
  const items = watched(studio), texts = items.map(item => label([...writtenIn(item)].map(([, text]) => text).join('\n')));
  return studio.terms.map(term => {
    const old = label(term.old), now = label(term.now), kept = new Map(term.kept.map(entry => [entry.i, entry.h])), uses = [];
    let left = 0;
    items.forEach((item, index) => {
      const use = texts[index].includes(old) ? termUse(item, old, now) : null;
      if (!use) return;
      if (kept.get(item.id) === use.hash) left += 1; else uses.push({ itemId: item.id, rev: item.rev, fields: use.fields, excerpt: use.excerpt });
    });
    return { id: term.id, old: term.old, now: term.now, note: term.note, kept: left, uses };
  });
}
const termById = (studio, id) => studio.terms?.find(term => term.id === id) ?? fail('STUDIO_TERM_NOT_FOUND');
/** Registers or edits a word a decision replaced. Watching another word starts over; rewording what replaced it does not. */
export function saveTerm(studio, { id, old, now, note }, createdAt) {
  const term = id === undefined ? null : termById(studio, id), next = {};
  for (const [key, value] of Object.entries({ old, now, note })) {
    const text = clean(value);
    if (text.length > TERM_TEXT[key]) fail('STUDIO_TERM_TOO_LONG');
    next[key] = text;
  }
  const key = label(next.old);
  if (key.length < 2) fail('STUDIO_TERM_TOO_SHORT');
  if (key === label(next.now)) fail('STUDIO_TERM_SAME');
  if (studio.terms?.some(other => other !== term && label(other.old) === key)) fail('STUDIO_TERM_EXISTS');
  if (term) return Object.assign(term, next, key === label(term.old) ? {} : { kept: [] });
  if ((studio.terms?.length ?? 0) >= STUDIO_LIMITS.terms) fail('STUDIO_TERM_CAPACITY');
  const added = { id: nextId(studio, 'TRM'), ...next, kept: [], createdAt };
  (studio.terms ??= []).push(added);
  return added;
}
export function removeTerm(studio, id) {
  const term = termById(studio, id);
  if (studio.terms.length === 1) delete studio.terms; else studio.terms.splice(studio.terms.indexOf(term), 1);
}
/**
 * Records that the records a person saw may go on using the word, all or none. The decision is about the wording
 * that was on screen, so it lapses when those entries change.
 */
export function keepTermUses(studio, id, shown) {
  const term = termById(studio, id), live = new Map(watched(studio).map(item => [item.id, item]));
  const decided = shown.map(({ id: itemId, rev }) => {
    const item = live.get(itemId), use = item?.rev === rev ? termUse(item, label(term.old), label(term.now)) : null;
    if (!use) fail('STUDIO_ITEM_CONFLICT');
    return { i: itemId, h: use.hash };
  });
  const names = new Set(decided.map(entry => entry.i));
  term.kept = [...term.kept.filter(entry => !names.has(entry.i)), ...decided];
}

/* ---------- screen drawings (ADR-0080) ---------- */
export const DRAWN_KIND = 'screen-def';
const sameLine = (left, right) => left.r === right.r && left.text === right.text;
/** What changed since a screen was drawn and compared: the program tells it from the records, no model is asked. */
export function drawingState(item, related, liveById) {
  const { drawing } = item, seen = new Set(drawing.seen.map(entry => entry.i)), far = new Set([...drawing.far ?? [], ...drawing.cut ?? []]), lines = new Map();
  const linesOf = id => { if (!lines.has(id)) lines.set(id, new Set(liveById.has(id) ? requirementLines(liveById.get(id)) : [])); return lines.get(id); };
  return {
    screen: drawing.base !== drawnHash(item),
    added: related.filter(other => other.kind === REQUIREMENT_KIND && !seen.has(other.id) && !far.has(other.id)).map(other => other.id),
    changed: drawing.seen.filter(entry => liveById.has(entry.i) && meaningHash(liveById.get(entry.i)) !== entry.h).map(entry => entry.i),
    // The statement was reworded or removed, or its requirement was excluded.
    old: drawing.checks.filter(check => !linesOf(check.r).has(check.text)).map(check => check.id),
  };
}
/** What asks questions of its own accord, and why it closes the ones it no longer asks. */
const ASKERS = { drawing: '화면 그림이나 요건 대조가 바뀌어 닫음', procedure: '처리 절차가 바뀌어 닫음' };
/**
 * The question a drawing, a comparison or a procedure needs answered. One a person has answered is not asked again; one
 * its asker closed is. A question the documents raised before is pointed at, not taken over.
 */
function askAbout(studio, item, text, now, from = 'drawing') {
  const question = clean(text, 500), known = () => studio.issues.find(issue => issue.kind === 'question' && issue.itemId === item.id && issue.text === question);
  if (!question) return undefined;
  const found = known();
  // An earlier version kept no mark of who asked: only a question without a source can have been the asker's own.
  if (found && withdrawn(found, [ASKERS[from]])) { reopen(studio, found); if (!found.evidence.length) found.from = from; }
  // About this screen's own content, so it is not compared with the questions of other records.
  if (!found) { raiseQuestions(studio, item, [question], [], now, true); known().from = from; }
  return known().id;
}
/** Closes the open questions an earlier drawing or procedure raised itself and the present one no longer asks. */
function closeSuperseded(studio, before, after, from = 'drawing') {
  const askedBy = source => source ? [...source.asks ?? [], ...(source.checks ?? []).map(check => check.q)].filter(Boolean) : [], asked = new Set(askedBy(after));
  for (const q of askedBy(before)) if (!asked.has(q)) { const issue = studio.issues.find(entry => entry.id === q && entry.open && entry.from === from); if (issue) { issue.open = 0; issue.resolution = ASKERS[from]; } }
}
function drawnItem(studio, id, rev) {
  const item = itemById(studio, id);
  if (!item) fail('STUDIO_ITEM_NOT_FOUND');
  if (!item.drawing) fail('STUDIO_DRAWING_NOT_FOUND');
  if (item.rev !== rev) fail('STUDIO_ITEM_CONFLICT');
  return item;
}
/** Takes a new layout for a screen in place of the one it had, with what a person has to decide about it. Nothing has been compared with it yet. */
export function setDrawing(studio, item, layout, questions, now) {
  const before = item.drawing;
  item.drawing = normalizeDrawing({ ...layout, checks: [], seen: [], far: [], asks: questions.map(text => askAbout(studio, item, text, now)), base: drawnHash(item), at: now });
  closeSuperseded(studio, before, item.drawing);
  touch(item);
}
/**
 * Records what the comparison of some statements found. It replaces what was found for the same statements before,
 * except what a person decided, and drops statements the requirements no longer hold. `compared` names the
 * requirements whose statements have all been read by now, `far` those left out as only distantly related, `cut` those
 * that lost a statement before because the drawing holds no more. Returns the ones that lost one now. What is not kept
 * asks nothing.
 */
export function applyChecks(studio, item, { lines, found, compared, far, cut = [] }, now) {
  const last = item.drawing, before = last.checks, held = new Map([...new Set([...lines.map(line => line.r), ...compared.map(entry => entry.i)])].map(id => [id, new Set(requirementLines(itemById(studio, id)))]));
  const kept = before.filter(check => !held.has(check.r) || (held.get(check.r).has(check.text) && (check.by === 1 || !lines.some(line => sameLine(line, check)))));
  const fresh = found.filter(check => !kept.some(other => sameLine(other, check)));
  const done = new Set(compared.map(entry => entry.i)), order = new Map(studio.items.map((entry, index) => [entry.id, index])), places = new Map();
  // Answers arrive a few statements at a time and in any order; they are kept in the order the requirements have.
  const place = check => { if (!places.has(check.r)) places.set(check.r, requirementLines(itemById(studio, check.r))); return places.get(check.r).indexOf(check.text); };
  const checks = [...kept, ...fresh].sort((left, right) => order.get(left.r) - order.get(right.r) || place(left) - place(right));
  // What does not fit is taken from the end of what the model found, never from what a person decided. A requirement that lost a statement counts as not compared.
  const over = new Set(checks.filter(check => check.by !== 1).slice(Math.max(0, DRAWING_LIMITS.checks - checks.filter(check => check.by === 1).length))), short = new Set([...over].map(check => check.r));
  const asked = checks.filter(check => !over.has(check)).map(check => { const { question, ...rest } = check; return fresh.includes(check) && check.result === 'ask' ? { ...rest, q: askAbout(studio, item, question || check.note, now) } : rest; });
  item.drawing = normalizeDrawing({ ...item.drawing, checks: asked, seen: [...item.drawing.seen.filter(entry => !done.has(entry.i)), ...compared].filter(entry => !short.has(entry.i)), far, cut: [...cut, ...short] });
  closeSuperseded(studio, last, item.drawing);
  touch(item);
  return [...short];
}
/** A person's change to the layout. A statement whose part was removed keeps the part's name and no longer counts as shown. */
export function saveLayout(studio, { itemId, rev, layout }) {
  const item = drawnItem(studio, itemId, rev), old = item.drawing;
  // A new entry never takes the id of one removed in the same edit: a statement would then point at the wrong part.
  const fresh = (key, prefix) => { const list = Array.isArray(layout?.[key]) ? layout[key] : []; let next = Math.max(0, ...[...old[key], ...list].map(entry => Number(String(entry?.id ?? '').slice(prefix.length)) || 0)); return list.map(entry => plain(entry) && !entry.id ? { ...entry, id: `${prefix}${++next}` } : entry); };
  const input = { ...(plain(layout) ? layout : {}), states: fresh('states', 's'), areas: fresh('areas', 'a'), parts: fresh('parts', 'p') }, next = normalizeLayout(input);
  if (!keptWhole(input, next)) fail('STUDIO_DRAWING_INVALID');
  const left = new Set(next.parts.map(part => part.id)), names = new Map(old.parts.map(part => [part.id, part.name]));
  const checks = old.checks.map(check => { const lost = check.parts.filter(id => !left.has(id)).map(id => names.get(id)); return lost.length ? { ...check, lost: [...(check.lost ?? []), ...lost] } : check; });
  item.drawing = normalizeDrawing({ ...old, ...next, checks, edited: 1 });
  touch(item);
  return item;
}
/** A person's own decision about one statement; without `id` it adds a statement the comparison left out. */
export function saveCheck(studio, { itemId, rev, id, r, text, result, parts, note }, now) {
  const item = drawnItem(studio, itemId, rev), last = item.drawing, before = last.checks, known = before.find(check => check.id === id);
  const requirement = studio.items.find(other => other.id === r && other.kind === REQUIREMENT_KIND && other.status !== 'retired');
  if (id === undefined ? !requirement || !requirementLines(requirement).includes(text) || before.some(check => sameLine(check, { r, text })) : !known) fail('STUDIO_ITEM_CONFLICT');
  const live = new Set(item.drawing.parts.map(part => part.id));
  if (!Array.isArray(parts) || parts.some(part => !live.has(part)) || (result === 'shown' && !parts.length)) fail('STUDIO_CHECK_PARTS');
  if (typeof note !== 'string' || note.trim().length > DRAWING_LIMITS.note) fail('STUDIO_FIELD_TOO_LONG');
  const next = { ...(known ?? { r, text }), result, parts, note, by: 1 };
  delete next.lost;
  // What has to be settled first is a question on the screen, whoever found it: it keeps the screen from being confirmed.
  if (result === 'ask') next.q = askAbout(studio, item, note.trim() || studio.issues.find(issue => issue.id === known?.q)?.text || `‘${clean(known?.text ?? text, 300)}’을 이 화면에서 어떻게 보입니까?`, now); else delete next.q;
  const checks = normalizeDrawing({ ...item.drawing, checks: known ? before.map(check => check === known ? next : check) : [...before, next] });
  if (checks.checks.length !== before.length + (known ? 0 : 1)) fail('STUDIO_DRAWING_INVALID');
  // A confirmed screen goes into the documents that are handed over, so nothing on it may still be open.
  if (item.status === 'confirmed' && next.q && studio.issues.find(issue => issue.id === next.q).open) fail('STUDIO_CHECK_CONFIRMED');
  item.drawing = checks;
  closeSuperseded(studio, last, checks);
  touch(item);
}
export function removeCheck(studio, { itemId, rev, id }) {
  const item = drawnItem(studio, itemId, rev), last = item.drawing, before = last.checks;
  if (!before.some(check => check.id === id)) fail('STUDIO_ITEM_CONFLICT');
  item.drawing = normalizeDrawing({ ...item.drawing, checks: before.filter(check => check.id !== id) });
  closeSuperseded(studio, last, item.drawing);
  touch(item);
}
/** A person looked at what changed since the drawing and leaves it as it is. */
export function acceptDrawing(studio, { itemId, rev }, related) {
  const item = drawnItem(studio, itemId, rev);
  const { drawing } = item, seen = drawing.seen.map(entry => ({ i: entry.i, live: itemById(studio, entry.i) })).filter(entry => entry.live).map(({ i, live }) => ({ i, h: meaningHash(live) }));
  // Requirements that were not compared are set aside: the person saw them and does not want them compared.
  item.drawing = normalizeDrawing({ ...drawing, base: drawnHash(item), seen, far: [...(drawing.far ?? []), ...related(item).filter(other => other.kind === REQUIREMENT_KIND).map(other => other.id)] });
  touch(item);
}
export function removeDrawing(studio, { itemId, rev }) {
  const item = drawnItem(studio, itemId, rev);
  closeSuperseded(studio, item.drawing, null);
  delete item.drawing;
  touch(item);
}

/* ---------- the procedure of a process (ADR-0081) ---------- */
export const PROCEDURE_KIND = 'process-def';
/** What the documents and a person's answers say about the procedure. It tells whether something was said since it was put in order. An answer goes to the rules, or to the note when they are full. */
const saidHash = item => sha(JSON.stringify([item.fields.steps, item.fields.stages ?? [], item.fields.rules, item.note ?? ''])).slice(0, 12);
const lineHash = line => sha(line).slice(0, 12);
/** The sentences of the documents a settled procedure does not hold, those found since included. */
export const leftOut = item => { const used = new Set(item.settled?.used ?? []); return item.settled ? item.fields.steps.filter(line => !used.has(lineHash(line))) : []; };
/**
 * Tells whether the stages of a process stand together in one document. Stages of the same process found in several
 * documents are kept in one table, and the order that table then shows is one no document states. What a person wrote
 * without a source is that person's own table.
 */
export function stageTables(clauses) {
  const bare = text => label(text).replace(/[^\p{L}\p{N}]+/gu, ''), sources = new Map();
  const textsOf = id => { if (!sources.has(id)) sources.set(id, [...clauses.values()].filter(clause => clause.sourceId === id).map(clause => bare(clause.text))); return sources.get(id); };
  return item => {
    const stages = item.fields.stages ?? [], wanted = stages.map(stage => bare(stage.activity));
    if (!stages.length || !item.evidence.length) return stages.length > 0 && item.origin === 'user';
    // A long table is divided into neighbouring clauses.
    return [...new Set(item.evidence.map(entry => entry.s))].some(source => textsOf(source).some((text, at, texts) => { const near = texts.slice(at, at + 3).join('\n'); return wanted.every(activity => near.includes(activity)); }));
  };
}
function validateSettled(item) {
  const { settled } = item;
  exact(settled, ['h', 'used', 'asks']);
  if (item.kind !== PROCEDURE_KIND || !item.fields.procedure || !HASH.test(settled.h ?? '')) fail('STUDIO_STATE_INVALID');
  if (settled.used !== undefined && (!Array.isArray(settled.used) || !settled.used.length || settled.used.length > FIELD_LIMITS.listItems || new Set(settled.used).size !== settled.used.length || settled.used.some(hash => typeof hash !== 'string' || !HASH.test(hash)))) fail('STUDIO_STATE_INVALID');
  if (settled.asks !== undefined && (!Array.isArray(settled.asks) || !settled.asks.length || settled.asks.some(id => typeof id !== 'string' || !ID.test(id)))) fail('STUDIO_STATE_INVALID');
}
/** Whether a process still has to be put in order: it has no settled procedure, or one that does not say who does what, or the documents said something since. `held` is what stageTables tells of it. */
export const procedureState = (item, held) => item.fields.procedure ? procedureGaps(item.fields.procedure).length ? 'gaps' : item.settled?.h === saidHash(item) ? 'settled' : 'changed' : procedureOf(item, held) ? 'stages' : 'none';
/** Keeps the mark of a procedure a person wrote or changed. What the documents said since stays marked unless the person changed the procedure itself. */
function settledByHand(item, last) {
  if (!item.fields.procedure) { delete item.settled; return; }
  const changed = !same(item.fields.procedure, last?.fields.procedure), current = last?.settled?.h === (last && saidHash(last));
  // Whoever writes a procedure has read the sentences that were there.
  const used = item.fields.steps.map(lineHash);
  item.settled = { ...(item.settled ?? (used.length ? { used } : {})), h: changed || current || !item.settled ? saidHash(item) : item.settled.h };
}
/** A person looked at what the documents said since and leaves the procedure as it is. The new sentences stay on the list of those it does not hold. */
export function keepProcedure(studio, { itemId, rev }) {
  const item = itemById(studio, itemId);
  if (!item?.fields.procedure) fail('STUDIO_ITEM_NOT_FOUND');
  if (item.rev !== rev) fail('STUDIO_ITEM_CONFLICT');
  item.settled = { ...item.settled, h: saidHash(item) }; touch(item);
}
/**
 * Takes a procedure put in order from the documents in place of the one a process had. The procedure, its exceptions and
 * how it ends belong together: all three are replaced, by nothing where the documents say nothing. `left` holds the
 * sentences it did not use, so that a person can see nothing was lost.
 */
export function setProcedure(studio, item, { fields, left, questions, evidence }, now) {
  const before = item.settled, actors = [...new Set(fields.procedure.map(row => row.actor).filter(Boolean))].join(', '), next = normalizeFields(item.kind, { ...item.fields, actor: item.fields.actor || actors, procedure: fields.procedure, exceptions: fields.exceptions, ending: fields.ending });
  if (!next.procedure || overflowingFields(item.kind, fields).length) fail('STUDIO_REPLY_UNUSABLE');
  item.fields = next;
  const asks = [...new Set(questions.map(text => askAbout(studio, item, text, now, 'procedure')).filter(Boolean))], used = item.fields.steps.filter(line => !left.includes(line)).map(lineHash);
  item.settled = { h: saidHash(item), ...(used.length ? { used } : {}), ...(asks.length ? { asks } : {}) };
  closeSuperseded(studio, before, item.settled, 'procedure');
  addEvidence(item, evidence); touch(item);
}

/** Cross-deliverable checks. These are rules over the stored items; no model call is involved. */
export function crossChecks(studio, related = createRelations(studio), held = stageTables(new Map())) {
  const result = {}, add = (type, text) => { (result[type] ??= []).push(text); };
  const live = type => studio.items.filter(item => item.kind === type && item.status !== 'retired');
  const enabled = type => studio.enabled.includes(type);
  const names = type => new Set(live(type).map(item => label(item.name)));
  const functional = studio.items.filter(item => item.kind === REQUIREMENT_KIND && item.status === 'confirmed' && item.fields.category === 'SFR');
  for (const type of ['function-tree', 'screen-def']) {
    if (!enabled(type)) continue;
    for (const requirement of functional) if (!related(requirement).some(item => item.kind === type)) add(type, `확정된 기능 요구사항 ${requirement.number} ‘${requirement.name}’에 연결된 ${type === 'screen-def' ? '화면' : '기능'}이 없습니다.`);
  }
  for (const type of ['function-tree', 'menu-tree']) if (enabled(type)) {
    const known = names(type);
    for (const item of live(type)) if (item.fields.parent && !known.has(label(item.fields.parent))) add(type, `‘${item.name}’의 상위 ‘${item.fields.parent}’이 목록에 없습니다.`);
  }
  if (enabled('process-def') && enabled('entity-def')) {
    const entities = names('entity-def'), usage = live('process-def').flatMap(item => item.fields.entityUsage.map(row => ({ process: item.name, entity: label(row.entity), raw: row.entity, usage: row.usage.toUpperCase() })));
    for (const row of usage) if (!entities.has(row.entity)) add('process-def', `프로세스 ‘${row.process}’이 쓰는 엔터티 ‘${row.raw}’가 엔터티정의서에 없습니다.`);
    if (live('process-def').length) for (const entity of live('entity-def')) if (!usage.some(row => row.entity === label(entity.name) && row.usage.includes('C'))) add('entity-def', `엔터티 ‘${entity.name}’을 생성(C)하는 프로세스가 없습니다.`);
  }
  if (enabled('process-def')) { const loose = live('process-def').filter(item => !procedureOf(item, held(item))).length; if (loose) add('process-def', `순서도 없이 문서에 나가는 프로세스가 ${loose}건 있습니다. 처리 절차를 정리해 주세요.`); }
  if (enabled('menu-tree') && enabled('screen-def')) { const screens = names('screen-def'); for (const menu of live('menu-tree')) if (menu.fields.screen && !screens.has(label(menu.fields.screen))) add('menu-tree', `메뉴 ‘${menu.name}’이 여는 화면 ‘${menu.fields.screen}’이 화면설계서에 없습니다.`); }
  if (enabled('table-def') && enabled('entity-def')) { const entities = names('entity-def'); for (const table of live('table-def')) if (table.fields.entity && !entities.has(label(table.fields.entity))) add('table-def', `테이블 ‘${table.name}’의 대응 엔터티 ‘${table.fields.entity}’가 엔터티정의서에 없습니다.`); }
  return result;
}

/** The confirmed records a baseline freezes. The caller archives this and records the reference. */
export function baselineItem({ id, kind, number, name, fields, evidence, note, drawing }) {
  return { id, kind, number, name, fields, evidence, ...(note ? { note } : {}), ...(drawing ? { drawing } : {}) };
}
export function baselineContent(studio) {
  return studio.items.filter(item => item.status === 'confirmed').map(baselineItem);
}
export function recordBaseline(studio, { name, ref, now }) {
  const title = clean(name, 120);
  if (!title) fail('STUDIO_NAME_REQUIRED');
  if (studio.baselines.length >= STUDIO_LIMITS.baselines) fail('STUDIO_CAPACITY');
  const included = studio.items.filter(item => item.status === 'confirmed');
  if (!included.some(item => item.kind === REQUIREMENT_KIND)) fail('STUDIO_BASELINE_EMPTY');
  const id = `BL-${studio.baselines.length + 1}`, counts = {};
  for (const item of included) { item.baseline = id; delete item.changed; counts[item.kind] = (counts[item.kind] ?? 0) + 1; }
  studio.baselines.push({ id, name: title, createdAt: now, ref, counts });
  return id;
}

/** A moment as the calendar day it was in Korea. */
export const day = moment => { const time = Date.parse(moment); return Number.isNaN(time) ? String(moment ?? '') : new Date(time + 9 * 3600000).toISOString().slice(0, 10); };
/** The business area of a requirement: the top of the function tree that most of its functions stand under, or '' when it has none. `holds` limits it to the records a document may name. */
export function businessAreas(studio, related, holds = item => item.status !== 'retired') {
  const functions = new Map(studio.items.filter(item => item.kind === 'function-tree' && holds(item)).map(item => [label(item.name), item]));
  const top = item => { const seen = new Set(); let at = item; while (functions.has(label(at.fields.parent)) && !seen.has(at.id)) { seen.add(at.id); at = functions.get(label(at.fields.parent)); } return at.name; };
  return item => { const found = new Map(); for (const other of related(item)) if (other.kind === 'function-tree' && holds(other)) { const name = top(other); found.set(name, (found.get(name) ?? 0) + 1); } return [...found].sort(([, left], [, right]) => right - left)[0]?.[0] ?? ''; };
}
/** Records how far one piece of work is; `known` holds the ids of the work there is. `before` is what the person was looking at: something recorded since then is not written over. The day follows the state: it is set when the work is finished and dropped when it is taken up again. */
export function saveWork(studio, { id, round, owner, state, before: shown }, now, known) {
  if (!known.includes(id)) fail('STUDIO_WORK_NOT_FOUND');
  const work = studio.work ?? [], before = work.find(entry => entry.id === id) ?? { id, round: '', owner: '', state: 'todo', at: '' };
  if (shown !== undefined && ['round', 'owner', 'state', 'at'].some(key => shown?.[key] !== before[key])) fail('STUDIO_WORK_CHANGED');
  const next = { id, round: round === undefined ? before.round : clean(round, WORK_TEXT), owner: owner === undefined ? before.owner : clean(owner, WORK_TEXT), state: state ?? before.state, at: '' };
  if (!WORK_STATES.includes(next.state)) fail('INVALID_REQUEST');
  if (next.state === 'done') next.at = before.state === 'done' ? before.at : day(now);
  const rest = work.filter(entry => entry.id !== id), blank = !next.round && !next.owner && next.state === 'todo';
  if (blank && !rest.length) delete studio.work; else studio.work = blank ? rest : [...rest, next];
  return next;
}

export function startJob(studio, { kind, now, target, promptVersion }) {
  const job = { id: nextId(studio, 'JOB'), kind, status: 'running', startedAt: now, stage: '준비', done: 0, total: 0, calls: 0, requestBytes: 0, maxRequestBytes: 0, outputBytes: 0, inputTokens: 0, outputTokens: 0, failures: 0, summary: {}, promptVersion, ...(target ? { target } : {}) };
  studio.jobs.push(job);
  while (studio.jobs.length > STUDIO_LIMITS.jobs) studio.jobs.shift();
  return job;
}
