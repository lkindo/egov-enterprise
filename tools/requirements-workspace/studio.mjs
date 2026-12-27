// Item store engine (ADR-0055): incremental analysis of registered documents
// into requirements, deliverable items, and stories. State lives in the
// workspace; the model is a stateless worker called with bounded requests, and
// every finished request is committed at once, so stopping loses one request.
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { assertExternalWorkspace } from './store.mjs';
import { aiEffortForPhase, createCliRunner, findAiExecutable, resolveAiConfig } from './ai-cli.mjs';
import { collectSensitivityWarnings } from './privacy-warnings.mjs';
import { ABSENT, ARTIFACT_IDS, ARTIFACT_TYPES, DERIVED_DOCUMENTS, REQUIREMENT_CATEGORIES, REQUIREMENT_FIELDS, REQUIREMENT_KIND, fieldConflicts, fieldLabels, isFilled, isKind, mergeFieldsAdditive, normalizeFields, requirementLines } from './studio-catalog.mjs';
import { createIndex, similarity } from './studio-index.mjs';
import { DEVELOPMENT_CATEGORIES, QUALITY_CATEGORIES, DRAWN_KIND, STUDIO_LIMITS, acceptDrawing, acceptProposals, addCandidate, applyChecks, applyTag, baselineContent, clauseKey, clauseMap, confirmShown, contentHash, crossChecks, decideProposal, demoteProgramConflicts, drawingState, failTag, groupQuestion, initialStudio, itemById, itemReady, itemScore, keepProcedure, keepTermUses, label, layoutOf, leftOut, markExtracted, meaningHash, missingFields, neighborIndex, partItems, renewSources, pendingWork, PROCEDURE_KIND, procedureState, raiseQuestions, recordBaseline, removeCheck, removeDrawing, removeTerm, resolveIssue, saveCheck, saveItem, saveLayout, saveCover, saveTerm, saveWork, searchParts, setDrawing, setItemStatus, setProcedure, settleCandidate, splitQuestion, stageTables, standsAlone, startJob, termReport, ungroupedQuestions, variantCurrent } from './studio-model.mjs';
import { createRelations, holdsNumber } from './studio-relations.mjs';
import { buildDocument, clauseDates, describeEvidence, designsOf, documentFile, documentList, placeOf } from './studio-render.mjs';
import { CHECKS, scopeIds } from './studio-design.mjs';
import { studioHandoffSummary } from './studio-handoff.mjs';
import { CLAUSE_BATCH, GROUP_BATCH, GROUP_NEAR, MERGE_BATCH, REQUEST_LIMIT, STUDIO_PROMPT_VERSION, batchClauses, batchLines, classifyRequest, compareRequest, drawRequest, enrichRequest, extractRequest, fitted, groupRequest, mergeRequest, procedureRequest, readClassify, readCompare, readDrawing, readEnrich, readExtract, readGroup, readMerge, readProcedure, studioPrompts } from './studio-tasks.mjs';

const fail = code => { throw Object.assign(new Error(code), { code }); };
const exact = (value, keys) => { if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) fail('INVALID_REQUEST'); };
const CONSENT = ['consent', 'model', 'sensitivityAcknowledged'];
// Failures of the CLI itself stop a run; a reply that cannot be used only costs that one request.
// A state the store refuses to save is a defect in this tool, so it stops the run as well instead of being counted away.
const FATAL = /^(AI_CLI_UNAVAILABLE|AI_PROVIDER_UNSUPPORTED|AI_CLI_FAILED|AI_MODEL_MISMATCH|AI_TIMEOUT|AI_CONFIGURATION_INVALID|STUDIO_CAPACITY|STUDIO_ISSUE_CAPACITY|STUDIO_CALL_CAPACITY|STUDIO_STATE_INVALID|STUDIO_DRAWING_CHANGED|INVALID_METADATA|INVALID_REQUEST|BACKLOG_INVALID|REQUIREMENTS_[A-Z_]+|WORKSPACE_REVISION_CONFLICT)$/;
const STAGES = { classify: '조각 분류와 요구사항 후보 추출', extract: '켜 둔 산출물의 항목 추출', settle: '기존 요구사항·항목과 대조', gather: '같은 질문 묶기', draw: '화면 그리기', compare: '요구사항과 대조', procedure: '처리 절차 정리' };
/** How many requirements a screen is compared with. Ones a person linked to it are compared even beyond that. */
const COMPARED_REQUIREMENTS = 16;
const errorCode = error => /^[A-Z][A-Z0-9_]{2,80}$/.test(error?.code ?? '') ? error.code : 'STUDIO_RUN_FAILED';

async function pool(tasks, width, run) {
  let next = 0;
  const worker = async () => { while (next < tasks.length) await run(tasks[next++]); };
  await Promise.all(Array.from({ length: Math.min(width, tasks.length) }, worker));
}

/** An untouched workspace holds a sentence that asks for the name and the institution. It is no value, so it is shown and printed as empty. */
const projectOf = ({ backlog: { project } }) => ({ ...project, ...Object.fromEntries(['name', 'institution'].filter(key => /입력하십시오$/.test(project[key] ?? '')).map(key => [key, ''])) });

export function createStudio({ store, commit, runner = createCliRunner(), now = () => new Date().toISOString(), blocked = () => null, concurrency = 2, maxCalls = 600 }) {
  let active, closed = false, available = false, advisories = { revision: null, list: [] }, replaced = { revision: null, list: [] };
  const snapshotStudio = snapshot => snapshot.metadata.studio ?? initialStudio();
  /** Every change is one checked commit against the latest revision; a throwing mutation commits nothing. */
  function update(mutate) {
    let result;
    commit(store.read().revision, next => { next.metadata.studio ??= initialStudio(); result = mutate(next.metadata.studio, next); });
    return result;
  }
  function updateAt(expectedRevision, mutate) {
    let result;
    commit(expectedRevision, next => { next.metadata.studio ??= initialStudio(); result = mutate(next.metadata.studio, next); });
    return result;
  }
  const current = () => { const snapshot = store.read(); return { studio: snapshotStudio(snapshot), backlog: snapshot.backlog }; };

  const activeModel = () => resolveAiConfig().model;
  function requireConsent(payload) {
    if (payload.consent !== true || payload.model !== activeModel()) fail('AI_CONSENT_REQUIRED');
    if (payload.sensitivityAcknowledged !== true) fail('FILE_REDACTION_REQUIRED');
  }
  function begin(kind, body, target) {
    if (closed) fail('STUDIO_CLOSED');
    if (active) fail('AI_BUSY');
    const reason = blocked();
    if (reason) fail(reason);
    const job = update(studio => structuredClone(startJob(studio, { kind, now: now(), target, promptVersion: STUDIO_PROMPT_VERSION })));
    const controller = new AbortController(), operation = { id: job.id, controller };
    active = operation;
    const context = { id: job.id, signal: controller.signal, calls: 0, pending: { calls: 0, requestBytes: 0, maxRequestBytes: 0, outputBytes: 0, inputTokens: 0, outputTokens: 0 } };
    // Records progress of the running job together with the data it produced, in one commit.
    context.step = mutate => update((studio, next) => {
      const record = studio.jobs.find(entry => entry.id === job.id);
      if (!record || record.status !== 'running') fail('AI_CANCELLED');
      for (const [key, value] of Object.entries(context.pending)) { record[key] = key === 'maxRequestBytes' ? Math.max(record[key], value) : record[key] + value; context.pending[key] = 0; }
      return mutate(studio, record, next);
    });
    const finish = (status, errorCode) => {
      try { update(studio => { const record = studio.jobs.find(entry => entry.id === job.id); if (record?.status === 'running') Object.assign(record, { status, completedAt: now(), ...(errorCode ? { errorCode } : {}) }); }); }
      catch { /* The workspace changed hands or became read-only; its own guard already reports that. */ }
    };
    operation.promise = Promise.resolve().then(async () => {
      const scratch = assertExternalWorkspace(join(store.directory, '.scratch'));
      mkdirSync(scratch, { recursive: true, mode: 0o700 });
      context.cwd = mkdtempSync(join(scratch, 'studio-'));
      try { await body(context); context.step(() => {}); finish('done'); }
      catch (error) {
        const cancelled = controller.signal.aborted || error.code === 'AI_CANCELLED';
        finish(cancelled ? 'cancelled' : 'failed', cancelled ? undefined : errorCode(error));
        // Requests still in flight belong to a run that has ended; their replies could no longer be saved.
        controller.abort();
      } finally {
        // A request that is still winding down can hold the folder. An empty folder left behind is harmless,
        // and a cleanup error must never replace the reason the run ended.
        try { assertExternalWorkspace(context.cwd); await rm(context.cwd, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 }); } catch { /* left behind */ }
      }
    }).catch(error => finish('failed', errorCode(error))).finally(() => { if (active === operation) active = undefined; });
  }
  async function call(context, built) {
    if (context.signal.aborted) fail('AI_CANCELLED');
    if (++context.calls > maxCalls) fail('STUDIO_CALL_CAPACITY');
    const response = await runner({ request: built.request, schema: built.schema, cwd: context.cwd, signal: context.signal, attachments: [] });
    if (response?.model !== activeModel() || response.effort !== aiEffortForPhase(built.request.phase)) fail('AI_MODEL_MISMATCH');
    const pending = context.pending;
    pending.calls += 1; pending.requestBytes += built.bytes; pending.maxRequestBytes = Math.max(pending.maxRequestBytes, built.bytes);
    pending.outputBytes += Buffer.byteLength(JSON.stringify(response.output ?? null));
    pending.inputTokens += Number.isSafeInteger(response.usage?.inputTokens) ? response.usage.inputTokens : 0;
    pending.outputTokens += Number.isSafeInteger(response.usage?.outputTokens) ? response.usage.outputTokens : 0;
    return response.output;
  }
  /** Runs one request-and-commit unit. A unit that fails for a non-fatal reason is counted and skipped; its input stays pending for the next run. */
  async function unit(context, run, onFailure = () => {}) {
    try { await run(); context.streak = 0; }
    catch (error) {
      if (stops(context, error)) throw error;
      context.step((studio, job) => { onFailure(studio); job.failures += 1; job.done += 1; });
    }
  }
  /** Whether an error ends the run. Three unusable replies in a row end it too: the cause is then not one odd document. */
  function stops(context, error) {
    if (context.signal.aborted || error.code === 'AI_CANCELLED' || FATAL.test(error.code ?? '')) return true;
    context.streak = (context.streak ?? 0) + 1;
    if (context.streak < 3) return false;
    error.code = 'STUDIO_REPEATED_FAILURE';
    return true;
  }
  const stage = (context, name, total, done = 0) => context.step((studio, job) => { job.stage = name; job.done = done; job.total = total; });
  const tally = (job, key, amount = 1) => { job.summary[key] = (job.summary[key] ?? 0) + amount; };
  /**
   * Runs the request units of one stage a few at a time and compares the
   * candidates they produced before going on. Items therefore appear while
   * the documents are still being read, and the candidates that wait never
   * come near the store's limit however many documents there are.
   */
  async function sliced(context, name, tasks, run) {
    const width = concurrency * 2;
    stage(context, name, tasks.length);
    for (let start = 0; start < tasks.length; start += width) {
      await pool(tasks.slice(start, start + width), concurrency, run);
      const { studio } = current();
      if (!studio.candidates.length) continue;
      const done = studio.jobs.find(job => job.id === context.id)?.done ?? 0;
      await settle(context);
      if (start + width < tasks.length) stage(context, name, tasks.length, done);
    }
  }

  async function analyze(context) {
    // "New" and "added to" describe the latest analysis. They are cleared when a new one starts, unless it continues a run that did not finish.
    const earlier = current().studio.jobs.filter(job => job.kind === 'analyze' && job.id !== context.id).at(-1), work = pendingWork(current().studio, current().backlog);
    // A run that only groups questions reads and compares nothing, so the marks of the analysis before it stay.
    const reads = work.classify.length || work.merge || Object.values(work.extract).some(list => list.length);
    if (reads && (!earlier || earlier.status === 'done')) context.step(studio => { for (const item of studio.items) item.flags = {}; });
    // Differences the program raised were once stored as conflicts; they stop blocking confirmation here.
    context.step((studio, job) => { const demoted = demoteProgramConflicts(studio); if (demoted) tally(job, 'demoted', demoted); });
    // Candidates an earlier run left behind are finished reading that only waits to be compared; they come first.
    if (current().studio.candidates.length) await settle(context);
    const first = pendingWork(current().studio, current().backlog), grouped = batchClauses(first.classify);
    if (grouped.oversize.length) context.step((studio, job) => { for (const clause of grouped.oversize) { failTag(studio, clause); failTag(studio, clause); } job.failures += grouped.oversize.length; tally(job, 'oversize', grouped.oversize.length); });
    await sliced(context, STAGES.classify, grouped.batches, batch => unit(context, async () => {
      const result = readClassify(await call(context, classifyRequest(batch)), batch);
      context.step((studio, job) => {
        for (const tag of result.tags) applyTag(studio, tag.clause, tag);
        for (const clause of result.missing) failTag(studio, clause);
        for (const candidate of result.candidates) addCandidate(studio, candidate);
        job.failures += result.missing.length + result.dropped; job.done += 1; tally(job, 'clauses', result.tags.length);
      });
    }, studio => { for (const clause of batch) failTag(studio, clause); }));
    const second = pendingWork(current().studio, current().backlog), tasks = [];
    for (const type of current().studio.enabled) {
      const batches = batchClauses(second.extract[type] ?? []);
      for (const batch of batches.batches) tasks.push({ type, batch });
      if (batches.oversize.length) context.step(studio => markExtracted(studio, batches.oversize, type));
    }
    await sliced(context, STAGES.extract, tasks, task => unit(context, async () => {
      const request = extractRequest(task.type, task.batch);
      let result = readExtract(await call(context, request), task.type, task.batch);
      // A reply with unusable items is asked for once more. What is still unusable is counted; a reply with no item list
      // leaves the clauses pending for the next run instead of marking them done.
      if (result.invalid || result.dropped) result = readExtract(await call(context, request), task.type, task.batch);
      if (result.invalid) fail('STUDIO_REPLY_UNUSABLE');
      context.step((studio, job) => { markExtracted(studio, task.batch, task.type); for (const item of result.items) addCandidate(studio, item); job.failures += result.dropped; job.done += 1; });
    }));
    await settle(context);
    await gather(context);
  }
  /**
   * Compares open questions with the earlier open ones, so that what several
   * records ask in common is answered once. A question that resembles no
   * earlier one leads a group of its own without a model call. A question
   * about one record's own content is compared with nothing and nothing is
   * compared with it. Questions that
   * resemble one already taken in the same round wait, so the earlier one
   * leads a group by then. A judgement is recorded only if the question it
   * names still leads an open group; otherwise the question is compared again.
   */
  async function gather(context) {
    const total = ungroupedQuestions(current().studio).length;
    if (total) stage(context, STAGES.gather, total);
    for (;;) {
      const { studio } = current(), waiting = ungroupedQuestions(studio);
      if (!waiting.length) return;
      if (context.signal.aborted) fail('AI_CANCELLED');
      const open = new Map(studio.issues.filter(issue => issue.open && issue.kind === 'question').map(issue => [issue.id, issue]));
      const index = createIndex([...open.values()].map(issue => ({ id: issue.id, parts: [[issue.text, 1]] })));
      const entry = question => ({ question, item: itemById(studio, question.itemId) });
      // A question that resembles the other questions of a group is compared with the one that leads the group.
      const leadOf = other => other.topic === undefined ? undefined : open.get(other.topic);
      const direct = [], groups = [[]], taken = new Set();
      for (const question of waiting.slice(0, 200)) {
        const hits = index.search([[question.text, 1]], 24, 0.18).filter(hit => hit.id !== question.id).map(hit => open.get(hit.id));
        if (hits.some(other => taken.has(other.id))) continue;
        const near = standsAlone(question) ? [] : [...new Set(hits.map(leadOf))].filter(lead => lead && !standsAlone(lead)).slice(0, GROUP_NEAR).map(entry);
        if (!near.length) direct.push({ id: question.id });
        else {
          if (groups.at(-1).length >= GROUP_BATCH) { if (groups.length >= concurrency) continue; groups.push([]); }
          groups.at(-1).push({ ...entry(question), near });
        }
        taken.add(question.id);
      }
      const decided = [...direct];
      let failures = 0;
      await Promise.all(groups.filter(group => group.length).map(async compare => {
        try {
          const built = fitted(groupRequest, compare), entries = compare.slice(0, built.used);
          const leads = readGroup(await call(context, built), entries);
          decided.push(...entries.map((item, at) => ({ id: item.question.id, lead: leads[at] })));
          context.streak = 0;
        } catch (error) {
          if (stops(context, error)) throw error;
          // The comparison could not be made; the question stays on its own rather than being grouped on a guess.
          decided.push({ id: compare[0].question.id });
          failures += 1;
        }
      }));
      context.step((draft, job) => {
        job.failures += failures;
        for (const { id, lead } of decided) if (groupQuestion(draft, id, lead)) { job.done += 1; if (lead) tally(job, 'grouped'); }
      });
    }
  }
  /**
   * Compares candidates with existing items a few at a time. A candidate with no
   * similar item is added without a model call. A deliverable item named like an
   * existing one is taken as the same item without asking only when it adds and
   * contradicts nothing; otherwise the model compares them. Candidates that
   * resemble another candidate of the same round wait, so the earlier one is an
   * item by then. A judgement is applied only if its target is still the record
   * that was compared; if a person changed it meanwhile, or another candidate
   * of the same round was merged into it first, the candidate is compared again.
   * A round sends as many comparison requests at once as the run may have open.
   */
  async function settle(context) {
    stage(context, STAGES.settle, current().studio.candidates.length);
    for (;;) {
      const { studio } = current();
      if (!studio.candidates.length) return;
      if (context.signal.aborted) fail('AI_CANCELLED');
      const kind = studio.candidates[0].kind, search = neighborIndex(studio, kind), direct = [], groups = [[]], taken = [];
      for (const candidate of studio.candidates.filter(entry => entry.kind === kind).slice(0, 80)) {
        // Names carry identity; similar names in one round would be judged without seeing each other.
        if (taken.some(name => similarity([[name, 1]], [[candidate.name, 1]]) >= 0.5)) continue;
        const near = search(candidate.name, candidate.fields);
        const twin = kind === REQUIREMENT_KIND ? null : near.find(hit => label(hit.item.name) === label(candidate.name));
        const silent = twin && !mergeFieldsAdditive(kind, twin.item.fields, candidate.fields).changed.length && !fieldConflicts(kind, twin.item.fields, candidate.fields).length;
        if (!near.length) direct.push({ candidate, decision: { action: 'new' } });
        else if (silent) direct.push({ candidate, decision: { action: 'same', target: twin.item.id }, rev: twin.item.rev });
        else {
          if (groups.at(-1).length >= MERGE_BATCH) { if (groups.length >= concurrency) continue; groups.push([]); }
          groups.at(-1).push({ candidate, near });
        }
        taken.push(candidate.name);
      }
      const decided = [...direct];
      let failures = 0;
      await Promise.all(groups.filter(group => group.length).map(async compare => {
        try {
          const built = fitted(entries => mergeRequest(kind, entries), compare), entries = compare.slice(0, built.used);
          const decisions = readMerge(await call(context, built), entries, built.partial);
          decided.push(...entries.map((entry, index) => ({ candidate: entry.candidate, decision: decisions[index], rev: entry.near.find(hit => hit.item.id === decisions[index].target)?.item.rev })));
          context.streak = 0;
        } catch (error) {
          if (stops(context, error)) throw error;
          // The comparison could not be made; the candidate becomes a visible draft rather than being merged on a guess.
          decided.push({ candidate: compare[0].candidate, decision: { action: 'new' } });
          failures += 1;
        }
      }));
      context.step((draft, job) => {
        job.failures += failures;
        for (const { candidate, decision, rev } of decided) {
          if (!draft.candidates.some(entry => entry.id === candidate.id)) continue;
          // The target is no longer the record that was compared (a person edited it, or an earlier candidate of this
          // commit was merged into it): the judgement is stale, so the candidate stays and is compared again.
          if (decision.target && itemById(draft, decision.target)?.rev !== rev) continue;
          const result = settleCandidate(draft, candidate.id, decision, now());
          tally(job, result.outcome); if (result.conflicts) tally(job, 'conflict', result.conflicts); if (result.variants) tally(job, 'variant', result.variants); job.done += 1;
        }
      });
    }
  }
  /** Clauses to read for one item: its own evidence first, then clauses tagged for its kind that resemble it. */
  function enrichClauses(studio, backlog, item) {
    const clauses = clauseMap(backlog), own = item.evidence.map(entry => clauses.get(clauseKey(entry.s, entry.c))).filter(Boolean);
    const taken = new Set(own.map(clause => clause.key));
    const tagged = [...clauses.values()].filter(clause => { const tag = studio.tags[clause.key]; return !taken.has(clause.key) && tag && tag.h === clause.hash && (item.kind === REQUIREMENT_KIND ? tag.r === 1 : tag.a.includes(item.kind)); });
    const ranked = createIndex(tagged.map(clause => ({ id: clause.key, parts: [[clause.text, 1]] }))).search(searchParts(item.kind, item.name, item.fields), 16, 0.05).map(hit => clauses.get(hit.id));
    const batch = []; let size = 0;
    for (const clause of [...own, ...ranked]) {
      const weight = Buffer.byteLength(clause.text) + Buffer.byteLength(clause.locator) + 24;
      if (batch.length >= CLAUSE_BATCH.count || size + weight > CLAUSE_BATCH.bytes - 4096) break;
      batch.push(clause); size += weight;
    }
    return batch;
  }
  async function enrich(context, itemId) {
    const { studio, backlog } = current(), item = itemById(studio, itemId);
    const batch = enrichClauses(studio, backlog, item);
    stage(context, '빈칸 보강', 1);
    if (!batch.length) { context.step((draft, job) => { job.done = 1; tally(job, 'nothing'); }); return; }
    const result = readEnrich(await call(context, enrichRequest(item, batch)), item, batch);
    context.step((draft, job) => {
      const target = itemById(draft, itemId);
      if (!target || target.status !== 'draft' || target.rev !== item.rev) fail('STUDIO_ITEM_CONFLICT');
      const before = JSON.stringify(target.fields);
      // The reply only offers empty fields, so this fills gaps and replaces nothing.
      target.fields = normalizeFields(target.kind, { ...result.fields, ...Object.fromEntries(Object.entries(target.fields).filter(([, value]) => isFilled(value))) });
      if (JSON.stringify(target.fields) !== before) {
        const seen = new Set(target.evidence.map(entry => clauseKey(entry.s, entry.c)));
        for (const entry of result.evidence) if (!seen.has(clauseKey(entry.s, entry.c)) && target.evidence.length < 40) target.evidence.push(entry);
        target.flags.enriched = 1; target.rev += 1; tally(job, 'enriched');
      } else tally(job, 'nothing');
      // Both ask about this record's own fields, so they are not compared with the questions of other records.
      if (result.question && missingFields(target).length && raiseQuestions(draft, target, [result.question], [], now(), true)) tally(job, 'questions');
      if (result.overflow.length) raiseQuestions(draft, target, [`보강한 ‘${fieldLabels(target.kind, result.overflow)}’의 내용이 길이 한도를 넘어 일부만 담겼습니다. 근거 조각과 대조해 주세요.`], result.evidence, now(), true);
      job.done = 1;
    });
  }
  /** What a screen is drawn from and compared with, most relevant first. */
  function screenInputs(studio, backlog, item) {
    const clauses = clauseMap(backlog), related = createRelations(studio, clauses)(item), linked = new Set((item.links ?? []).filter(id => related.some(other => other.id === id))), about = searchParts(item.kind, item.name, item.fields);
    const ranked = (list, limit) => {
      const index = createIndex(list.map(other => ({ id: other.id, parts: searchParts(other.kind, other.name, other.fields) }))), scores = new Map(index.search(about, list.length || 1, 0).map(hit => [hit.id, hit.score]));
      // What a person linked by hand comes first, then what reads most like the screen.
      return [...list].sort((left, right) => Number(linked.has(right.id)) - Number(linked.has(left.id)) || (scores.get(right.id) ?? 0) - (scores.get(left.id) ?? 0)).slice(0, limit);
    };
    // Citing the same clause relates a screen to many requirements that have little to do with it, and leaves out some that do. The
    // comparison takes what a person linked and the closest of the rest, and names the related ones it left out.
    const requirement = studio.items.filter(other => other.kind === REQUIREMENT_KIND && other.status !== 'retired'), citing = new Set(related.map(other => other.id));
    const similar = new Set(createIndex(requirement.map(other => ({ id: other.id, parts: searchParts(other.kind, other.name, other.fields) }))).search(about, 6, 0.15).map(hit => hit.id));
    const near = ranked(requirement.filter(other => citing.has(other.id) || similar.has(other.id))), requirements = near.filter((other, index) => linked.has(other.id) || index < COMPARED_REQUIREMENTS), taking = new Set(requirements.map(other => other.id));
    const far = near.filter(other => citing.has(other.id) && !taking.has(other.id)).map(other => other.id), rest = ranked(related.filter(other => ![REQUIREMENT_KIND, DRAWN_KIND, 'as-is'].includes(other.kind)), 24);
    const screens = studio.items.filter(other => other.id !== item.id && other.status !== 'retired' && (other.kind === DRAWN_KIND || (other.kind === 'program-list' && /화면/.test(other.fields.programType))));
    const taken = new Set(), order = [];
    const add = entries => { for (const entry of entries) { const clause = clauses.get(clauseKey(entry.s, entry.c)); if (clause && !taken.has(clause.key)) { taken.add(clause.key); order.push(clause); } } };
    add(item.evidence);
    for (const other of [...requirements, ...rest]) if (linked.has(other.id)) add(other.evidence);
    const tagged = [...clauses.values()].filter(clause => { const tag = studio.tags[clause.key]; return !taken.has(clause.key) && tag?.h === clause.hash && (tag.r === 1 || tag.a.includes(item.kind)); });
    order.push(...createIndex(tagged.map(clause => ({ id: clause.key, parts: [[clause.text, 1]] }))).search(about, 24, 0.05).map(hit => clauses.get(hit.id)));
    return { item, requirements, far, related: rest, clauses: order, screens: ranked(screens, 30).map(other => ({ name: other.name, ...(other.fields.code || other.fields.screen ? { code: other.fields.code || other.fields.screen } : {}), does: other.fields.description.slice(0, 80) })) };
  }
  /** Draws one screen, then compares it. The picture is saved as soon as it is drawn, so stopping during the comparison keeps it. */
  async function draw(context, itemId, { redraw, wish }) {
    if (redraw) {
      stage(context, STAGES.draw, 1);
      const { studio, backlog } = current(), inputs = screenInputs(studio, backlog, itemById(studio, itemId)), built = drawRequest({ ...inputs, wish }, inputs.clauses);
      const { layout, dropped, questions } = readDrawing(await call(context, built), built);
      context.step((draft, job) => {
        const target = itemById(draft, itemId);
        if (target?.status !== 'draft' || target.rev !== inputs.item.rev) fail('STUDIO_DRAWING_CHANGED');
        setDrawing(draft, target, layout, questions, now());
        job.done = 1; job.failures += dropped; tally(job, 'parts', layout.parts.length);
      });
    }
    await compare(context, itemId);
  }
  /**
   * Compares a drawn screen with every statement of its requirements, a few
   * statements at a time. What a person edits meanwhile wins: a finding about a
   * layout that is no longer there is not recorded, and the run stops.
   */
  async function compare(context, itemId) {
    const { studio, backlog } = current(), inputs = { ...screenInputs(studio, backlog, itemById(studio, itemId)), asked: studio.issues.filter(issue => issue.open && issue.kind === 'question' && issue.itemId === itemId).map(issue => issue.text).slice(0, 20) }, { drawing } = inputs.item, layout = JSON.stringify([drawing.states, drawing.areas, drawing.parts]);
    const lines = inputs.requirements.flatMap(requirement => requirementLines(requirement).map(text => ({ r: requirement.id, title: `${requirement.number ?? requirement.id} ${requirement.name}`, text })));
    const left = new Map(inputs.requirements.map(requirement => [requirement.id, lines.filter(line => line.r === requirement.id).length])), hashes = new Map(inputs.requirements.map(requirement => [requirement.id, meaningHash(requirement)]));
    const batches = batchLines(lines), short = new Set();
    stage(context, STAGES.compare, batches.length);
    await pool(batches, concurrency, batch => unit(context, async () => {
      const found = readCompare(await call(context, compareRequest(inputs, batch, inputs.clauses)), batch, drawing);
      context.step((draft, job) => {
        const target = itemById(draft, itemId), live = target?.drawing;
        if (!live || target.status !== 'draft' || JSON.stringify([live.states, live.areas, live.parts]) !== layout) fail('STUDIO_DRAWING_CHANGED');
        // A requirement edited while it was being read is left for the next comparison.
        const lines = batch.filter(line => { const requirement = itemById(draft, line.r); return requirement && meaningHash(requirement) === hashes.get(line.r); }), usable = new Set(lines.map(line => line.r));
        for (const line of lines) left.set(line.r, left.get(line.r) - 1);
        for (const id of applyChecks(draft, target, { lines, found: found.filter(check => usable.has(check.r)), compared: [...usable].filter(id => left.get(id) === 0 && !short.has(id)).map(id => ({ i: id, h: hashes.get(id) })), far: inputs.far, cut: [...short] }, now())) short.add(id);
        job.done += 1; tally(job, 'compared', lines.length);
      });
    }));
  }

  /** Clauses a procedure is put in order from: the sections of the documents under its own number first, then its evidence and clauses tagged for processes, the most alike first. */
  function procedureClauses(studio, backlog, item) {
    const clauses = clauseMap(backlog), numbers = item.fields.refs ?? [], about = searchParts(item.kind, item.name, item.fields), taken = new Set();
    const own = new Set(item.evidence.map(entry => clauseKey(entry.s, entry.c))), pick = list => list.filter(clause => !taken.has(clause.key)).map(clause => { taken.add(clause.key); return clause; });
    const ranked = list => { const index = createIndex(list.map(clause => ({ id: clause.key, parts: [[clause.text, 1]] }))); return index.search(about, list.length || 1, 0).map(hit => clauses.get(hit.id)); };
    const all = [...clauses.values()], tagged = clause => { const tag = studio.tags[clause.key]; return tag?.h === clause.hash && (tag.a.includes(PROCEDURE_KIND) || tag.a.includes('business-flow')); };
    return [...pick(all.filter(clause => numbers.some(number => holdsNumber(clause.section, number)))), ...pick(ranked(all.filter(clause => own.has(clause.key)))), ...pick(ranked(all.filter(tagged)).slice(0, 8))];
  }
  /**
   * Puts the procedures of the named processes in order, one after another. Each is saved as soon as it is read. What a
   * person changed since asking for the run wins, whether its turn had come or not: it is left as it is and counted.
   */
  async function putInOrder(context, shown, wish) {
    stage(context, STAGES.procedure, shown.length);
    for (const { id, rev } of shown) await unit(context, async () => {
      if (context.signal.aborted) fail('AI_CANCELLED');
      const { studio, backlog } = current(), item = itemById(studio, id), asSeen = entry => entry?.status === 'draft' && entry.rev === rev;
      if (!asSeen(item)) { context.step((draft, job) => { job.done += 1; tally(job, 'skipped'); }); return; }
      const numbers = new Set(item.fields.refs ?? []), flows = studio.items.filter(other => other.kind === 'business-flow' && other.status !== 'retired' && (other.fields.refs ?? []).some(number => numbers.has(number)));
      const screens = createRelations(studio, clauseMap(backlog))(item).filter(other => other.kind === DRAWN_KIND);
      const built = procedureRequest({ item, flows, screens, wish }, procedureClauses(studio, backlog, item)), result = readProcedure(await call(context, built), built, item);
      context.step((draft, job) => {
        const target = itemById(draft, id);
        job.done += 1;
        if (!asSeen(target)) { tally(job, 'skipped'); return; }
        setProcedure(draft, target, result, now());
        tally(job, 'procedures'); if (result.dropped) job.failures += result.dropped;
      });
    });
  }

  /** Records a request names as the screen showed them, each once and with its revision. */
  function shownItems(shown) {
    if (!Array.isArray(shown) || !shown.length || shown.length > STUDIO_LIMITS.items) fail('INVALID_REQUEST');
    for (const entry of shown) { exact(entry, ['id', 'rev']); if (typeof entry.id !== 'string' || !Number.isInteger(entry.rev)) fail('INVALID_REQUEST'); }
    if (new Set(shown.map(entry => entry.id)).size !== shown.length) fail('INVALID_REQUEST');
    return shown;
  }
  function action(revision, name, payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) fail('INVALID_REQUEST');
    switch (name) {
      case 'studio.run': {
        exact(payload, CONSENT); requireConsent(payload);
        const { studio, backlog } = current(), work = pendingWork(studio, backlog);
        if (!work.classify.length && !work.merge && !work.questions && !Object.values(work.extract).some(list => list.length)) fail('STUDIO_NOTHING_TO_DO');
        begin('analyze', analyze); break;
      }
      case 'studio.enrich': {
        exact(payload, ['itemId', ...CONSENT]); requireConsent(payload);
        const item = itemById(current().studio, payload.itemId);
        if (!item) fail('STUDIO_ITEM_NOT_FOUND');
        if (item.status !== 'draft') fail('STUDIO_ITEM_CONFIRMED');
        begin('enrich', context => enrich(context, item.id), item.id); break;
      }
      case 'studio.draw': {
        exact(payload, ['itemId', 'rev', 'redraw', 'wish', ...CONSENT]); requireConsent(payload);
        const item = itemById(current().studio, payload.itemId), wish = typeof payload.wish === 'string' ? payload.wish.trim() : '';
        if (!item || item.kind !== DRAWN_KIND) fail('STUDIO_ITEM_NOT_FOUND');
        if (item.status !== 'draft') fail('STUDIO_ITEM_CONFIRMED');
        if (typeof payload.redraw !== 'boolean' || wish.length > 1000) fail('INVALID_REQUEST');
        if (!payload.redraw && !item.drawing) fail('STUDIO_DRAWING_NOT_FOUND');
        // Drawing again takes the place of the picture the person was looking at, not of one changed since.
        if (payload.rev !== item.rev) fail('STUDIO_ITEM_CONFLICT');
        begin('draw', context => draw(context, item.id, { redraw: payload.redraw, wish }), item.id); break;
      }
      case 'studio.procedure': {
        exact(payload, ['items', 'wish', ...CONSENT]); requireConsent(payload);
        const shown = shownItems(payload.items), wish = typeof payload.wish === 'string' ? payload.wish.trim() : '', { studio } = current();
        if (wish.length > 1000) fail('INVALID_REQUEST');
        for (const { id, rev } of shown) {
          const item = itemById(studio, id);
          if (item?.kind !== PROCEDURE_KIND) fail('STUDIO_ITEM_NOT_FOUND');
          if (item.status !== 'draft') fail('STUDIO_ITEM_CONFIRMED');
          if (item.rev !== rev) fail('STUDIO_ITEM_CONFLICT');
        }
        begin('procedure', context => putInOrder(context, shown, wish), shown.length === 1 ? shown[0].id : undefined); break;
      }
      case 'studio.procedure.keep': {
        exact(payload, ['itemId', 'rev']);
        update(studio => { keepProcedure(studio, payload); }); break;
      }
      case 'studio.drawing.save': {
        exact(payload, ['itemId', 'rev', 'layout']);
        update(studio => { saveLayout(studio, payload); }); break;
      }
      case 'studio.drawing.check': {
        exact(payload, ['itemId', 'rev', 'id', 'r', 'text', 'result', 'parts', 'note']);
        update(studio => { saveCheck(studio, payload, now()); }); break;
      }
      case 'studio.drawing.uncheck': {
        exact(payload, ['itemId', 'rev', 'id']);
        update(studio => { removeCheck(studio, payload); }); break;
      }
      case 'studio.drawing.accept': {
        exact(payload, ['itemId', 'rev']);
        update(studio => { acceptDrawing(studio, payload, createRelations(studio, clauseMap(current().backlog))); }); break;
      }
      case 'studio.drawing.remove': {
        exact(payload, ['itemId', 'rev']);
        update(studio => { removeDrawing(studio, payload); }); break;
      }
      case 'studio.work.save': {
        exact(payload, ['id', 'round', 'owner', 'state', 'before']);
        if (['id', 'round', 'owner', 'state'].some(key => typeof payload[key] !== 'string')) fail('INVALID_REQUEST');
        exact(payload.before, ['round', 'owner', 'state', 'at']);
        const { studio, backlog } = current(), clauses = clauseMap(backlog), known = designsOf(studio, { related: createRelations(studio, clauses), held: stageTables(clauses), clauses }).works.map(work => work.id);
        update(draft => { saveWork(draft, payload, now(), known); }); break;
      }
      case 'studio.cancel': {
        exact(payload, ['jobId']);
        if (!active || active.id !== payload.jobId) fail('AI_NOT_RUNNING');
        active.controller.abort();
        update(studio => { const job = studio.jobs.find(entry => entry.id === payload.jobId); if (job?.status === 'running') Object.assign(job, { status: 'cancelled', completedAt: now() }); });
        break;
      }
      case 'studio.enable': {
        exact(payload, ['type', 'enabled']);
        if (!ARTIFACT_IDS.includes(payload.type) || typeof payload.enabled !== 'boolean') fail('STUDIO_KIND_INVALID');
        // Turning a deliverable off hides it; its items and tags stay and return when it is turned on again.
        updateAt(revision, studio => { studio.enabled = ARTIFACT_IDS.filter(id => id === payload.type ? payload.enabled : studio.enabled.includes(id)); });
        break;
      }
      case 'studio.item.save': {
        exact(payload, ['id', 'kind', 'name', 'fields', 'links', 'rev']);
        if (payload.id === undefined && !isKind(payload.kind)) fail('STUDIO_KIND_INVALID');
        update(studio => { saveItem(studio, payload); }); break;
      }
      case 'studio.item.part': {
        exact(payload, ['id', 'from', 'rev', 'apart']);
        if (typeof payload.id !== 'string' || typeof payload.apart !== 'boolean') fail('INVALID_REQUEST');
        update((studio, next) => { partItems(studio, payload, clauseMap(next.backlog)); }); break;
      }
      case 'studio.item.sources': {
        exact(payload, ['id', 'rev']);
        // The person compared the record with the documents as this revision holds them.
        updateAt(revision, (studio, next) => { renewSources(studio, payload, clauseMap(next.backlog)); }); break;
      }
      case 'studio.item.status': {
        exact(payload, ['id', 'status', 'rev']);
        if (!Number.isInteger(payload.rev)) fail('INVALID_REQUEST');
        update(studio => { setItemStatus(studio, payload.id, payload.status, payload.rev); }); break;
      }
      case 'studio.items.confirm': {
        exact(payload, ['kind', 'items']);
        if (!isKind(payload.kind)) fail('STUDIO_KIND_INVALID');
        // The request names the drafts the screen showed as ready, each with its revision.
        const shown = shownItems(payload.items);
        update(studio => { confirmShown(studio, payload.kind, shown); });
        break;
      }
      case 'studio.proposals.accept': {
        exact(payload, ['itemId', 'ids']);
        const { itemId, ids } = payload;
        if (typeof itemId !== 'string' || !Array.isArray(ids) || !ids.length || ids.length > STUDIO_LIMITS.proposals || new Set(ids).size !== ids.length || ids.some(id => typeof id !== 'string')) fail('INVALID_REQUEST');
        updateAt(revision, studio => { acceptProposals(studio, itemId, ids); }); break;
      }
      case 'studio.proposal': {
        exact(payload, ['id', 'accept']);
        if (typeof payload.accept !== 'boolean') fail('INVALID_REQUEST');
        updateAt(revision, studio => { decideProposal(studio, payload.id, payload.accept); }); break;
      }
      case 'studio.issue': {
        exact(payload, ['id', 'choice', 'note', 'group']);
        updateAt(revision, studio => { resolveIssue(studio, payload.id, payload); }); break;
      }
      case 'studio.issue.split': {
        exact(payload, ['id']);
        updateAt(revision, studio => { splitQuestion(studio, payload.id); }); break;
      }
      case 'studio.cover.save': {
        exact(payload, ['writer', 'approver']);
        updateAt(revision, studio => { saveCover(studio, payload); }); break;
      }
      case 'studio.term.save': {
        exact(payload, ['id', 'old', 'now', 'note']);
        updateAt(revision, studio => { saveTerm(studio, payload, now()); }); break;
      }
      case 'studio.term.remove': {
        exact(payload, ['id']);
        updateAt(revision, studio => { removeTerm(studio, payload.id); }); break;
      }
      case 'studio.term.keep': {
        exact(payload, ['id', 'items']);
        const shown = shownItems(payload.items);
        updateAt(revision, studio => { keepTermUses(studio, payload.id, shown); }); break;
      }
      case 'studio.baseline': {
        exact(payload, ['name']);
        const snapshot = store.read();
        if (snapshot.revision !== revision) fail('WORKSPACE_REVISION_CONFLICT');
        const content = baselineContent(snapshotStudio(snapshot));
        if (!content.some(item => item.kind === REQUIREMENT_KIND)) fail('STUDIO_BASELINE_EMPTY');
        const ref = store.writeArchive('baseline', JSON.stringify({ version: 1, createdAt: now(), items: content }));
        updateAt(revision, studio => {
          recordBaseline(studio, { name: payload.name, ref, now: now() });
        });
        break;
      }
      default: fail('ACTION_UNSUPPORTED');
    }
    return view(store.read());
  }

  /** Both sides of an open conflict with the dates their clauses mention, so a person can tell which was decided later. */
  function conflictSources(studio, issue, clauses) {
    const dated = evidence => describeEvidence(evidence, clauses).map((source, index) => ({ ...source, dates: clauseDates(clauses.get(clauseKey(evidence[index].s, evidence[index].c))?.text ?? '') }));
    const incoming = new Set(issue.evidence.map(entry => clauseKey(entry.s, entry.c)));
    return { sources: dated(issue.evidence), existingSources: dated(itemById(studio, issue.itemId).evidence.filter(entry => !incoming.has(clauseKey(entry.s, entry.c)))) };
  }
  /** Where the parts of a drawing were found: the names of the requirements and the places in documents they cite. */
  function citedNames(studio, drawing, clauses) {
    return Object.fromEntries([...new Set(drawing.parts.flatMap(part => part.at))].map(at => {
      const clause = clauses.get(at), requirement = clause ? null : itemById(studio, at);
      return [at, clause ? clause.locator.startsWith(clause.title) ? clause.locator : `${clause.title} ${clause.locator}`.trim() : requirement ? `${requirement.number ?? requirement.id} ${requirement.name}` : '찾을 수 없는 근거'];
    }));
  }
  function view(snapshot) {
    const studio = snapshotStudio(snapshot), clauses = clauseMap(snapshot.backlog), work = pendingWork(studio, snapshot.backlog), related = createRelations(studio, clauses), held = stageTables(clauses), checks = crossChecks(studio, related, held);
    const sources = (snapshot.backlog.sources ?? []).map(source => {
      const own = [...clauses.values()].filter(clause => clause.sourceId === source.id), tagged = own.filter(clause => studio.tags[clause.key]?.h === clause.hash), artifacts = {};
      for (const clause of tagged) for (const type of studio.tags[clause.key].a) artifacts[type] = (artifacts[type] ?? 0) + 1;
      return { id: source.id, title: source.title, sourceType: source.sourceType, summary: source.summary ?? '', clauses: own.length, tagged: tagged.length, requirementClauses: tagged.filter(clause => studio.tags[clause.key].r === 1).length, failed: tagged.filter(clause => studio.tags[clause.key].f).length, artifacts };
    });
    const waiting = Object.fromEntries(ARTIFACT_IDS.map(type => [type, 0]));
    for (const clause of clauses.values()) { const tag = studio.tags[clause.key]; if (tag?.h === clause.hash) for (const type of tag.a) if (!tag.x.includes(type)) waiting[type] += 1; }
    const live = new Map(studio.items.filter(item => item.status !== 'retired').map(item => [item.id, item]));
    const items = studio.items.map(item => {
      const others = related(item);
      return { ...item, score: itemScore(studio, item), missing: missingFields(item), ready: itemReady(studio, item), sources: describeEvidence(item.evidence, clauses), related: others.map(other => other.id), near: related.near(item).filter(other => item.kind !== REQUIREMENT_KIND && other.kind === REQUIREMENT_KIND).map(other => other.id),
        ...(item.kind === PROCEDURE_KIND ? { procedure: procedureState(item, held(item)), left: leftOut(item) } : {}),
        ...(item.drawing ? { drawn: { ...drawingState(item, others, live), cited: citedNames(studio, item.drawing, clauses) } } : {}) };
    });
    // Scanning every record for sensitive patterns is skipped while a run is committing every few seconds.
    if (!active && advisories.revision !== snapshot.revision) advisories = { revision: snapshot.revision, list: collectSensitivityWarnings({ items: studio.items.map(item => ({ name: item.name, fields: item.fields, ...(item.drawing ? { data: item.drawing.parts.map(part => [part.name, part.act, ...part.samples].join(' ')) } : {}) })), stories: studio.plan?.stories ?? [] }, 'workspace') };
    if (replaced.revision !== snapshot.revision) replaced = { revision: snapshot.revision, list: termReport(studio) };
    if (!available) { try { findAiExecutable(); available = true; } catch { /* Shown as unavailable; probed again on the next view. */ } }
    const designs = designsOf(studio, { related, held, clauses, terms: replaced.list });
    return {
      revision: snapshot.revision, project: projectOf(snapshot), model: activeModel(), available, readOnly: Boolean(store.readOnly), promptVersion: STUDIO_PROMPT_VERSION, requestLimit: REQUEST_LIMIT,
      catalog: { categories: REQUIREMENT_CATEGORIES, requirementFields: REQUIREMENT_FIELDS, types: ARTIFACT_TYPES, derived: DERIVED_DOCUMENTS, development: DEVELOPMENT_CATEGORIES, quality: QUALITY_CATEGORIES, checks: CHECKS, absent: ABSENT },
      sources, imports: (snapshot.metadata.imports ?? []).slice(-30).map(job => ({ requestId: job.requestId, filename: job.filename, status: job.status, errorCode: job.errorCode, sourceId: job.sourceId, readingProgress: job.readingProgress })),
      enabled: studio.enabled, items, proposals: studio.proposals.map(proposal => ({ ...proposal, sources: describeEvidence(proposal.evidence, clauses) })),
      issues: studio.issues.map(issue => ({ ...issue, ...(issue.open && issue.kind === 'variant' ? { current: variantCurrent(studio, issue) } : {}), sources: describeEvidence(issue.evidence, clauses), ...(issue.open && issue.kind === 'conflict' ? conflictSources(studio, issue, clauses) : {}) })), baselines: studio.baselines.map(({ ref, ...baseline }) => baseline),
      designs: designs.list.map(design => ({ id: design.id, passed: design.passed, ok: design.ok, gates: design.gates, scope: scopeIds(design), units: design.scope.units.map(unit => unit.id) })), work: designs.works, oldStories: studio.plan?.stories.length ?? 0,
      pending: { classify: work.classify.length, extract: Object.fromEntries(Object.entries(work.extract).map(([type, list]) => [type, list.length])), merge: work.merge, questions: work.questions, waiting },
      checks, terms: replaced.list, cover: studio.cover ?? {}, documents: documentList(studio), jobs: studio.jobs, active: active?.id ?? null, prompts: studioPrompts(),
      sensitivityWarnings: advisories.list, handoff: studioHandoffSummary(snapshot),
    };
  }
  /** What each baseline holds of one kind of record and how that differs from the baseline before it. */
  function historyOf(studio) {
    let archives = null;
    return kind => {
      archives ??= studio.baselines.map(baseline => new Map(JSON.parse(store.readArchive(baseline.ref)).items.map(item => [item.id, [item.kind, contentHash(item)]])));
      return studio.baselines.map(({ id, name, createdAt }, index) => {
        const held = at => new Map([...archives[at] ?? []].filter(([, [own]]) => own === kind)), now = held(index), before = held(index - 1);
        return { id, name, createdAt, total: now.size, added: [...now.keys()].filter(key => !before.has(key)).length, changed: [...now].filter(([key, [, hash]]) => before.has(key) && before.get(key)[1] !== hash).length, removed: [...before.keys()].filter(key => !now.has(key)).length };
      });
    };
  }
  /** A document as headings, tables and pictures, for reading it on the screen. `digest` names what it holds, the pictures of its screens included. */
  function document(id, { review = false } = {}) {
    const snapshot = store.read(), studio = snapshotStudio(snapshot), built = buildDocument(studio, id, { project: projectOf(snapshot), clauses: clauseMap(snapshot.backlog), now: now(), review, history: historyOf(studio) });
    const drawings = [...new Set((built.blocks ?? []).filter(block => block.screen).map(block => block.screen.item))].map(own => layoutOf(itemById(studio, own).drawing));
    return { ...built, digest: createHash('sha256').update(JSON.stringify([built, drawings])).digest('hex').slice(0, 16), revision: snapshot.revision };
  }
  /** A registered document as the clauses it was split into, for reading what a record was drawn from. */
  function source(id) {
    const own = [...clauseMap(store.read().backlog).values()].filter(clause => clause.sourceId === id);
    if (!own.length) fail('STUDIO_SOURCE_NOT_FOUND');
    return { id, title: own[0].title, clauses: own.map(clause => ({ id: clause.clauseId, section: clause.section, at: placeOf(clause), text: clause.text })) };
  }
  /** The same document as the file that is handed over: the one the person was shown, or none. Pictures of screens are drawn by the page and come with the request. */
  async function file(id, { review = false, digest, pictures = {} }) {
    const made = document(id, { review });
    if (made.digest !== digest) fail('STUDIO_DOCUMENT_CHANGED');
    return documentFile(made, pictures);
  }

  const initial = store.read();
  if (initial.metadata.studio?.jobs.some(job => job.status === 'running')) {
    // A run that was in flight when the launcher stopped is never resumed on its own.
    commit(initial.revision, next => { for (const job of next.metadata.studio.jobs) if (job.status === 'running') Object.assign(job, { status: 'interrupted', completedAt: now() }); });
  }
  return { action, view, document, source, file, get active() { return Boolean(active); }, async waitForIdle() { while (active) await active.promise; }, async close() { closed = true; active?.controller.abort(); while (active) await active.promise; } };
}
