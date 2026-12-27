// Requirements studio screen (ADR-0055). One view of the item store drives four
// stages. Every change goes through /api/action as a named studio action; the
// page keeps no state of its own beyond what is selected and filtered.
import { AREA_TYPES, PART_TYPES, RESULTS, numbered, outline, partNumbers, requirementLines, sheetHtml, stateShowing, tally, verdict } from './studio-drawing.mjs';
import { flowPicture } from './studio-diagram.mjs';
import { flowGraph, procedureGaps, procedureOf } from './studio-flow.mjs';
const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
const SOURCE_TYPES = [['other', '기타 — AI가 문서 종류를 판단'], ['rfp', '제안요청서·과업지시서'], ['interview', '회의록·인터뷰'], ['as-is-artifact', '현행 시스템 자료'], ['regulation', '법령·규정'], ['policy-memo', '정책·방침 문서']];
const CLASSIFICATIONS = [['internal', '내부'], ['public', '공개'], ['confidential', '대외비'], ['restricted', '제한']];
const JOB_NAMES = { analyze: '문서 분석', enrich: '빈칸 보강', plan: '스토리 작성(예전 기능)', draw: '화면 그리기', procedure: '처리 절차 정리' };
const JOB_STATUS = { running: '진행 중', done: '완료', failed: '실패', cancelled: '취소함', interrupted: '중단됨' };
const SUMMARY_NAMES = { procedures: '절차를 정리한 프로세스', skipped: '그 사이 고쳐서 건너뛴 프로세스', removed: '지운 스토리', added: '새 초안', enriched: '기존 초안 보강', proposed: '확정 건 변경 제안', conflict: '충돌', variant: '다른 표기(참고)', demoted: '참고로 내린 표기 차이', grouped: '같은 질문으로 묶음', duplicate: '중복(근거만 연결)', stories: '스토리를 쓴 요구사항', questions: '질문', nothing: '찾지 못함', clauses: '분류한 조각', parts: '그린 요소', compared: '대조한 요건 문장', oversize: '너무 큰 조각' };
const ERROR_HINTS = { AI_CLI_UNAVAILABLE: 'Claude CLI를 찾지 못했습니다. 이 PC에 설치하고 로그인해 주세요.', AI_CLI_FAILED: 'CLI 실행이 끝나지 않았습니다. 로그인과 사용 한도를 확인해 주세요.', AI_TIMEOUT: 'AI 응답 시간이 초과되었습니다.', STUDIO_DRAWING_CHANGED: '그리거나 대조하는 동안 화면의 내용이 바뀌어 멈췄습니다. 바뀐 내용은 그대로 있습니다. 확인한 뒤 다시 실행해 주세요.', AI_MODEL_MISMATCH: '지정한 모델과 실제 실행 모델이 달랐습니다.', STUDIO_REPEATED_FAILURE: '쓸 수 없는 응답이 연달아 왔습니다. 잠시 뒤 다시 실행해 주세요.', STUDIO_CALL_CAPACITY: '한 번의 실행에서 쓸 수 있는 호출 수에 닿았습니다. 다시 실행하면 이어서 진행합니다.', STUDIO_CAPACITY: '작업공간 하나에 담을 수 있는 항목 수를 넘었습니다.', STUDIO_ISSUE_CAPACITY: '질문·쟁점·참고의 수(닫은 것 포함)가 작업공간 하나에 담을 수 있는 한도에 닿았습니다.', REQUIREMENTS_TOO_LARGE: '작업공간 파일이 크기 한도(8MiB)에 닿았습니다.' };
// A run that stopped at a workspace limit stops at the same place when it is run again.
const LIMIT_ERRORS = ['STUDIO_CAPACITY', 'STUDIO_ISSUE_CAPACITY', 'REQUIREMENTS_TOO_LARGE'];

// Text documents are split into clauses on this PC; anything that has to be looked at (scans, images, office files) is read by the model.
const LOCAL_TEXT = /\.(?:txt|md|html?)$/i;
const IMPORT_ERRORS = { FILE_NO_TEXT: '읽을 수 있는 본문이 없습니다', FILE_ENCODING_INVALID: '글자 인코딩을 읽지 못했습니다(UTF-8로 저장해 주세요)', FILE_TEXT_TOO_LARGE: '본문이 한도를 넘습니다(파일을 나누어 주세요)', FILE_TIMEOUT: '읽는 시간이 초과되었습니다', FILE_EXTRACTION_FAILED: '문서를 읽지 못했습니다', FILE_TYPE_UNSUPPORTED: '지원하지 않는 형식입니다', FILE_ENCRYPTED: '암호가 걸린 문서입니다', AI_DOCUMENT_UNREADABLE: 'AI가 본문을 읽지 못했습니다', AI_DOCUMENT_OUTPUT_INVALID: 'AI 판독 결과를 검증하지 못했습니다', AI_CLI_FAILED: 'Claude CLI 실행이 끝나지 않았습니다', AI_CLI_UNAVAILABLE: 'Claude CLI를 찾지 못했습니다', AI_TIMEOUT: 'AI 응답 시간이 초과되었습니다', interrupted: '실행기가 멈춰 중단되었습니다', stale: '읽는 동안 등록 정보가 바뀌어 결과를 쓰지 않았습니다(다시 넣어 주세요)', cancelled: '취소되었습니다' };
const ANALYZE_STAGES = ['조각 분류와 요구사항 후보 추출', '켜 둔 산출물의 항목 추출', '기존 요구사항·항목과 대조', '같은 질문 묶기'];
const PROMPT_NAMES = { 'studio-classify': '조각 분류와 요구사항 후보 추출', 'studio-extract': '산출물 항목 추출', 'studio-merge': '기존 내용과 대조', 'studio-group': '같은 질문 묶기', 'studio-enrich': '빈칸 보강', 'studio-draw': '화면 그리기', 'studio-compare': '요건 대조', 'studio-procedure': '처리 절차 정리' };
const QUESTION_PAGE = 30, FOUND = 20;
// What the bar beside a record adds up, as itemScore counts it.
const SCORE = '완성도: 필수 칸 70, 선택 칸 10, 출처 10, 남은 쟁점·질문 없음 10을 더한 값입니다.';

let token, workspaceId, view, pollTimer, uploading = null, lastUpload = null, busy = false;
let tab = 'sources';
const selected = { requirement: null, type: null, item: null, work: null };
const filter = { status: 'all', category: '', query: '' }, artifactFilter = { status: 'all', query: '' }, workFilter = { status: 'all', query: '' };
// What a person unfolded: an item's wording notes, the question list, a group's questions. The screen is redrawn on every poll, so it is kept here.
const unfolded = new Set();
let questionLimit = QUESTION_PAGE;
const scrolled = new Map();
// What a person is looking at in a screen drawing: its state, the parts or the statement picked, one kind of finding, and whether the drawing has the page to itself.
const sketch = { item: null, state: null, parts: [], check: null, result: '', wide: false };

// The place a person is at is kept in the address, so reloading the page stays there and going back leads to the one before.
const PLACES = ['sources', 'requirements', 'artifacts', 'work'];
const place = () => `#${new URLSearchParams(Object.entries({ at: tab, type: tab === 'artifacts' ? selected.type : '', id: { requirements: selected.requirement, artifacts: selected.item, work: selected.work }[tab], wide: tab === 'artifacts' && drawnWide() ? '1' : '' }).filter(([, value]) => value))}`;
function goTo(hash) {
  const asked = new URLSearchParams(hash.slice(1)), at = asked.get('at'), id = asked.get('id');
  if (!PLACES.includes(at)) return;
  tab = at; sketch.wide = asked.has('wide');
  if (at === 'requirements') selected.requirement = id;
  else if (at === 'work') selected.work = id;
  else if (at === 'artifacts') Object.assign(selected, { type: asked.get('type'), item: id });
}
/** Where the keyboard is, as a way to find the same control after the page is drawn again. */
function focusKeeper() {
  const element = document.activeElement;
  if (!element?.closest?.('#main,#stages')) return null;
  const { a, v } = element.dataset, notes = element.matches('summary') ? element.parentElement.dataset.notes : undefined;
  if (element.id) return () => document.getElementById(element.id);
  if (notes) return () => [...document.querySelectorAll('details[data-notes]')].find(other => other.dataset.notes === notes)?.firstElementChild;
  const alike = () => a ? [...document.querySelectorAll('[data-a]')].filter(other => other.dataset.a === a && other.dataset.v === v) : [], at = alike().indexOf(element);
  return () => alike()[at] ?? alike()[0];
}
/** Puts the keyboard back where it was, or at the start of the stage when that control is gone. */
function keepFocus(find) {
  if (!find || $('#dialog').open || document.activeElement?.closest?.('#main,#stages')) return;
  (find() ?? $('#main')).focus({ preventScroll: true });
}

async function request(url, options = {}) {
  let response;
  try { response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', ...options, headers: { ...(token ? { 'x-workspace-token': token } : {}), ...options.headers } }); }
  catch { throw Object.assign(new Error('실행기와 연결이 끊겼습니다. 실행기를 다시 시작한 뒤 터미널의 전체 주소로 다시 열어 주세요.'), { code: 'CONNECTION_LOST' }); }
  let result;
  try { result = await response.json(); } catch { throw new Error('서버 응답을 읽지 못했습니다. 연결 상태를 확인해 주세요.'); }
  if (!response.ok) throw Object.assign(new Error(result.message ?? `요청을 처리하지 못했습니다 (${result.code ?? response.status}).`), { code: result.code, status: response.status });
  return result;
}
const post = (url, body) => request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
async function act(action, payload, message) {
  if (busy) return false;
  busy = true;
  try { view = await post('/api/action', { revision: view.revision, action, payload }); render(); if (message) toast(message); return true; }
  catch (error) {
    // A record changed since the screen was drawn. The server words this conflict for a save, so say what happened here.
    const stale = error.code === 'STUDIO_ITEM_CONFLICT';
    toast(stale ? '화면에 보인 뒤에 항목이 바뀌었습니다. 아무것도 바꾸지 않았습니다. 지금 내용을 확인한 뒤 다시 해 주세요.' : error.message);
    // Likewise when the group a question belongs to changed: show it as it is now.
    if (stale || error.code === 'STUDIO_GROUP_CHANGED') try { view = await request('/api/studio'); render(); } catch { /* The next poll shows it. */ }
    return false;
  }
  finally { busy = false; schedule(); }
}
async function reload() { view = await request('/api/studio'); render(); schedule(); }
function schedule() {
  clearTimeout(pollTimer);
  const live = view && (view.active || uploading || view.imports.some(job => job.status === 'extracting'));
  pollTimer = setTimeout(async () => {
    if (busy || $('#dialog').open && !live) { schedule(); return; }
    try { const next = await request('/api/studio'); const changed = next.revision !== view.revision || next.active !== view.active; view = next; if (changed || live) render(); }
    catch { /* The next action reports a lost connection. */ }
    schedule();
  }, live ? 2000 : 15000);
}
/** A long message stays long enough to be read. */
function toast(message) { const element = $('#toast'); element.textContent = message; clearTimeout(toast.timer); toast.timer = setTimeout(() => { element.textContent = ''; }, Math.min(15000, 3000 + message.length * 90)); }

/* ---------- lookups ---------- */
const types = () => view.catalog.types;
const typeOf = id => types().find(type => type.id === id);
const fieldsOf = kind => kind === 'requirement' ? view.catalog.requirementFields : typeOf(kind)?.fields ?? [];
const kindName = kind => kind === 'requirement' ? '요구사항' : typeOf(kind)?.name ?? kind;
const categoryName = code => view.catalog.categories.find(category => category.code === code)?.name ?? '분류 없음';
const itemOf = id => view.items.find(item => item.id === id);
const itemsOf = kind => view.items.filter(item => item.kind === kind && item.status !== 'retired');
const requirements = () => view.items.filter(item => item.kind === 'requirement');
/** Whether a record is part of what is being worked on: neither left out nor of a deliverable that is switched off. */
const inWork = item => Boolean(item) && item.status !== 'retired' && (item.kind === 'requirement' || view.enabled.includes(item.kind));
// Questions and conflicts block confirmation; a variant only notes that documents word a value differently.
const openIssues = id => view.issues.filter(issue => issue.open && issue.kind !== 'variant' && issue.itemId === id);
const openVariants = id => view.issues.filter(issue => issue.open && issue.kind === 'variant' && issue.itemId === id);
const proposalsOf = id => view.proposals.filter(proposal => proposal.itemId === id);
/** Where a record still uses a word that a decision replaced (ADR-0079). */
const termUses = id => view.terms.flatMap(term => term.uses.filter(use => use.itemId === id).map(use => ({ term, use })));
// Questions that ask the same thing share a topic, the id of the first of them, and are answered together.
const topicOf = issue => issue.topic ?? issue.id;
const sameQuestions = issue => view.issues.filter(entry => entry.open && entry.kind === 'question' && topicOf(entry) === topicOf(issue));
/**
 * What a person has to decide at one stage: the open questions, one entry per group with the ones most records wait
 * for first, and the conflicts between documents. Records that are not worked on now ask nothing; `aside` counts theirs.
 */
function decisions(stage) {
  const here = item => (item.kind === 'requirement') === (stage === 'requirements'), groups = new Map(), conflicts = []; let aside = 0;
  for (const issue of view.issues) {
    if (!issue.open || issue.kind === 'variant') continue;
    const item = itemOf(issue.itemId);
    if (!inWork(item)) { if (item && item.status !== 'retired' && here(item)) aside += 1; continue; }
    if (issue.kind === 'conflict') { if (here(item)) conflicts.push(issue); continue; }
    const key = topicOf(issue); if (!groups.has(key)) groups.set(key, []); groups.get(key).push(issue);
  }
  return { conflicts, aside, groups: [...groups.values()].filter(members => members.some(issue => here(itemOf(issue.itemId)))).map(members => ({ lead: members.find(issue => issue.id === topicOf(issue)) ?? members[0], members, items: [...new Set(members.map(issue => issue.itemId))] })).sort((left, right) => right.items.length - left.items.length) };
}
const undecided = stage => { const { conflicts, groups } = decisions(stage); return conflicts.length + groups.length; };
const label = item => item.kind === 'requirement' ? item.number ?? '초안' : item.id;
/** The number the documents gave a record, the first when there are several. */
const official = item => item.fields.code || (item.fields.refs?.length ? `${item.fields.refs[0]}${item.fields.refs.length > 1 ? ` 외 ${item.fields.refs.length - 1}` : ''}` : '');
const filled = value => Array.isArray(value) ? value.length > 0 : Boolean(value);
const needsAttention = item => item.status !== 'retired' && (item.flags.fresh || item.flags.enriched || proposalsOf(item.id).length || openIssues(item.id).length || termUses(item.id).length || item.sources.some(source => source.stale) || drawingNotes(item).length);
// A search looks at everything a record holds and ignores spacing, case and width, as people write the same name in more than one way.
const squeeze = value => String(value ?? '').normalize('NFKC').replace(/\s+/g, '').toLowerCase(), searchable = new WeakMap();
const textOf = value => value && typeof value === 'object' ? Object.values(value).map(textOf).join('\n') : String(value ?? '');
function holds(item, query) {
  if (!searchable.has(item)) searchable.set(item, squeeze([label(item), item.name, textOf(item.fields), item.note].join('\n')));
  return searchable.get(item).includes(squeeze(query));
}
const inStatus = (item, status) => status === 'all' ? item.status !== 'retired' : status === 'attention' ? needsAttention(item) : status === 'blocked' ? item.status !== 'retired' && openIssues(item.id).length > 0 : item.status === status;
const statusChips = (list, current, action) => [['all', '전체'], ['attention', '확인할 것'], ['blocked', '쟁점·질문'], ['draft', '초안'], ['confirmed', '확정'], ['retired', '제외']]
  .map(([id, name]) => [id, name, list.filter(item => inStatus(item, id)).length]).filter(([id, , count]) => id !== 'blocked' || count || current === id)
  .map(([id, name, count]) => `<button type="button" class="st-chip" data-a="${action}" data-v="${id}" aria-pressed="${current === id}">${name} ${count}</button>`).join('');
/** Said in place of a list that a filter or a search has emptied. */
const nothingFound = (what, stage, filtered) => `<div class="empty"><span>${filtered ? '조건에 맞는' : '아직'} ${what} 없습니다.</span>${filtered ? `<div class="row-actions"><button type="button" class="button small secondary" data-a="filter-clear" data-v="${stage}">조건 지우기</button></div>` : ''}</div>`;
const typeScore = id => { const list = itemsOf(id); return list.length ? Math.round(list.reduce((sum, item) => sum + item.score, 0) / list.length) : 0; };
const pendingTotal = () => view.pending.classify + view.pending.merge + view.pending.questions + Object.values(view.pending.extract).reduce((sum, count) => sum + count, 0);
const lastJob = () => view.jobs.at(-1);

/* ---------- small pieces ---------- */
const badge = (text, tone = '') => `<span class="badge ${tone}">${esc(text)}</span>`;
const meter = score => `<span class="st-meter${score >= 100 ? ' st-full' : score < 60 ? ' st-low' : ''}" role="img" aria-label="완성도 ${score}%" title="${SCORE}"><i data-w="${score}"></i></span><span class="st-num" title="${SCORE}">${score}%</span>`;
function statusBadge(item) {
  if (item.status === 'retired') return badge('제외');
  if (item.status === 'confirmed') return badge(`확정${item.baseline ? ` · ${item.baseline}${item.changed ? ' 이후 변경' : ''}` : ''}`, 'green');
  return item.ready ? badge('초안 · 검토 가능', 'blue') : badge('초안 · 보완 중', 'amber');
}
function flagBadges(item) {
  const out = [];
  if (item.flags.fresh) out.push(badge('새로 추가됨', 'blue')); else if (item.flags.enriched) out.push(badge('보강됨', 'blue'));
  if (proposalsOf(item.id).length) out.push(badge(`변경 제안 ${proposalsOf(item.id).length}`, 'amber'));
  if (openIssues(item.id).length) out.push(badge(`쟁점·질문 ${openIssues(item.id).length}`, 'red'));
  if (termUses(item.id).length) out.push(badge('바뀐 말이 남음', 'amber'));
  if (item.sources.some(source => source.stale)) out.push(badge('근거 문서가 바뀜', 'amber'));
  if (item.drawing) out.push(badge('그림', 'outline'), ...drawingNotes(item).map(([text, tone]) => badge(text, tone)));
  return out.join('');
}
/** What a person should look at in a screen drawing. Everything here is told from the records; no model is asked. */
const changedSince = item => item.drawn.screen || item.drawn.added.length || item.drawn.changed.length || item.drawn.old.length;
function drawingNotes(item) {
  if (!item.drawing) return [];
  const count = tally(item.drawing), notes = [];
  if (count.missing) notes.push([`요건 빠짐 ${count.missing}`, 'red']);
  if (count.open) notes.push([`판정 안 됨 ${count.open}`, 'amber']);
  if (changedSince(item)) notes.push(['그림 다시 확인', 'amber']);
  return notes;
}
function fieldValue(spec, value) {
  if (!filled(value)) return spec.required ? '<em class="st-missing">비어 있음</em>' : '<span class="muted">비어 있음</span>';
  if (spec.type === 'text') return esc(spec.key === 'category' ? `${categoryName(value)} (${value})` : value);
  if (spec.type === 'list') return `<ul class="st-list">${value.map(entry => `<li>${esc(entry)}</li>`).join('')}</ul>`;
  const columns = spec.columns.filter(([key, , extra]) => !extra?.settled || value.some(row => row[key]));
  return `<div class="table-wrap"><table><thead><tr>${columns.map(([, name]) => `<th>${esc(name)}</th>`).join('')}</tr></thead><tbody>${value.map(row => `<tr>${columns.map(([key]) => `<td>${esc(row[key])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
const sourceLines = sources => sources.length ? sources.map(source => `<div class="st-source"><strong>${esc(source.title)}</strong> · ${esc([source.section, source.at].filter(Boolean).join(' · '))}${source.stale ? ` ${badge('바뀜', 'amber')}` : ''}${source.dates?.length ? ` <span class="muted">· 이 조각에 적힌 날짜 ${esc(source.dates.join(', '))}</span>` : ''} <button type="button" class="text-button" data-a="source" data-v="${esc(source.s)}" data-clause="${esc(source.c)}" aria-label="${esc(`${source.title} ${source.section || source.at} 원문 보기`)}">원문 보기</button>${source.excerpt ? `<blockquote>${esc(source.excerpt)}${source.excerpt.length >= 240 ? '…' : ''}</blockquote>` : ''}</div>`).join('') : '<span class="muted">직접 작성</span>';
/** Lets a person say that a record still holds against its sources as they are now. */
function renewDialog(item) {
  const old = item.sources.filter(source => source.stale), gone = old.filter(source => !source.excerpt), { revision } = view;
  openDialog('바뀐 근거 확인', `<p>‘${esc(item.name)}’의 근거로 삼은 문서가 바뀌었습니다. 지금 내용과 견주어 이 항목이 맞으면 기록해 주세요. 맞지 않으면 닫고 항목을 먼저 고칩니다.</p>
    ${old.length > gone.length ? `<h3>내용이 바뀐 곳</h3>${sourceLines(old.filter(source => source.excerpt))}` : ''}
    ${gone.length ? `<h3>지금 문서에 없는 곳</h3><ul class="st-list">${gone.map(source => { const document = view.sources.find(entry => entry.id === source.s); return `<li>${esc(document ? `${document.title} · 조각 ${source.c}` : '작업공간에서 지운 문서')}</li>`; }).join('')}</ul><p class="muted">${gone.length === item.sources.length ? '남는 근거가 없어 사람이 직접 작성한 항목으로 바뀝니다. 새 근거가 있으면 문서를 먼저 분석해 주세요.' : '이 근거는 출처에서 뺍니다.'}</p>` : ''}`,
  { submit: '지금 문서와 맞음', onSubmit: async () => { await submitAction('studio.item.sources', { id: item.id, rev: item.rev }, '근거를 확인했다고 기록했습니다.', revision); } });
}
const itemButton = (item, action = 'go-item') => `<button type="button" class="st-chip" data-a="${action}" data-v="${esc(item.id)}">${esc(item.kind === 'requirement' ? `${label(item)} ${item.name}` : `${kindName(item.kind)} · ${item.name}`)}</button>`;

/* ---------- stage: documents ---------- */
const clock = seconds => `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
const elapsedSince = since => clock(Math.max(0, (Date.now() - Date.parse(since)) / 1000));
// A running clock shows that work is going on even while one long step reports no new count. It is hidden from
// assistive technology, which would otherwise announce it every second.
const ticking = since => `<span class="st-num" data-since="${esc(since)}" aria-hidden="true">${elapsedSince(since)}</span>`;
const FILE_STATUS = { waiting: ['대기', 'outline'], reading: ['읽는 중', 'blue'], done: ['완료', 'green'], failed: ['실패', 'red'] };
const fileRows = files => `<ul class="st-files" data-keep-scroll="files">${files.map(file => `<li><span class="st-name">${esc(file.name)}</span>${badge(FILE_STATUS[file.status][0], FILE_STATUS[file.status][1])}<span class="muted st-small">${esc(file.note)}</span></li>`).join('')}</ul>`;
/** What is being registered right now, file by file, and what the last registration ended with. */
function uploadPanel() {
  if (uploading) {
    const finished = uploading.files.filter(file => ['done', 'failed'].includes(file.status)).length, current = uploading.files[uploading.index];
    return `<section class="panel panel-body st-stack"><div class="st-spread"><h2>문서 등록 — ${finished} / ${uploading.files.length}건 끝남</h2>${badge('진행 중', 'blue')}</div>
      <div class="st-row">${meter(Math.round(finished / uploading.files.length * 100))}<span class="muted st-small">전체 경과 ${ticking(uploading.startedAt)}</span></div>
      <p><strong>지금 읽는 문서:</strong> ${esc(current.name)} — ${esc(current.note)} <span class="muted st-small">(이 문서 ${ticking(uploading.fileStartedAt)})</span></p>
      ${fileRows(uploading.files)}
      <p class="muted st-small">이 창을 닫거나 새로 고치면 남은 문서는 등록되지 않습니다. 다른 단계를 둘러보는 것은 괜찮습니다.</p></section>`;
  }
  if (!lastUpload) return '';
  const failed = lastUpload.files.filter(file => file.status === 'failed');
  return `<section class="panel panel-body st-stack"><div class="st-spread"><h2>문서 등록 결과</h2>${badge(failed.length ? `완료 ${lastUpload.files.length - failed.length}건 · 실패 ${failed.length}건` : `완료 ${lastUpload.files.length}건`, failed.length ? 'amber' : 'green')}</div>
    <p class="muted st-small">걸린 시간 ${clock(lastUpload.seconds)}${failed.length ? ' · 실패한 문서는 원인을 고친 뒤 다시 넣을 수 있습니다.' : ''}</p>${fileRows(lastUpload.files)}</section>`;
}
function jobPanel() {
  const job = lastJob();
  if (!job) return '';
  const running = job.status === 'running', percent = job.total ? Math.round(job.done / job.total * 100) : running ? 0 : 100;
  const summary = Object.entries(job.summary).filter(([, count]) => count).map(([key, count]) => `<div><b>${count}</b><span>${esc(SUMMARY_NAMES[key] ?? key)}</span></div>`).join('');
  const at = ANALYZE_STAGES.indexOf(job.stage);
  // Reading and comparing alternate: a few bundles are read, then their candidates are compared and become items.
  // A stage is finished when nothing is left for it, not when the run has moved past it once.
  const left = [view.pending.classify, Object.values(view.pending.extract).reduce((sum, count) => sum + count, 0), view.pending.merge, view.pending.questions];
  const leftText = [count => `남은 조각 ${count}개`, count => `남은 추출 ${count}건`, count => `남은 후보 ${count}건`, count => `견줄 질문 ${count}건`];
  const finished = index => index < 2 && !left[0] && !left[index];
  const steps = job.kind === 'analyze' && running ? `<ol class="st-steps">${ANALYZE_STAGES.map((name, index) => `<li ${index === at ? 'aria-current="step"' : ''}>${index === at ? badge('진행 중', 'blue') : finished(index) ? badge('끝남', 'green') : badge('대기', 'outline')} ${esc(name)}${index === at ? ` <span class="muted">${job.done} / ${job.total}</span>` : left[index] ? ` <span class="muted">${leftText[index](left[index])}</span>` : ''}</li>`).join('')}</ol>` : '';
  const duration = job.completedAt ? clock(Math.max(0, (Date.parse(job.completedAt) - Date.parse(job.startedAt)) / 1000)) : null;
  const head = `<h2>${esc(JOB_NAMES[job.kind])} — ${esc(running ? job.stage : JOB_STATUS[job.status])}</h2><div class="row-actions">${running ? `<span class="muted st-small">경과 ${ticking(job.startedAt)}</span>` : duration ? `<span class="muted st-small">걸린 시간 ${duration}</span>` : ''}${badge(JOB_STATUS[job.status], running ? 'blue' : job.status === 'done' ? 'green' : 'amber')}${running ? `<button type="button" class="button small secondary" data-a="cancel" data-v="${esc(job.id)}">중지</button>` : ''}</div>`;
  const body = `${running ? `<div class="st-row">${meter(percent)}<span class="muted">${job.done} / ${job.total}</span></div>${steps}<p class="muted st-small">묶음 몇 개를 읽을 때마다 바로 대조해 요구사항·항목으로 올리므로, 읽기와 대조를 오가며 진행하고 결과는 처음부터 차례로 쌓입니다. AI 호출 한 번에 수십 초가 걸립니다. 숫자가 잠시 멈춰 있어도 경과 시간이 흐르면 진행 중입니다. 창을 닫아도 분석은 계속되고, 다시 열면 이어서 보입니다.</p>` : ''}
    ${job.errorCode ? `<p class="field-error">${esc(ERROR_HINTS[job.errorCode] ?? `실행을 마치지 못했습니다 (${job.errorCode}).`)} ${LIMIT_ERRORS.includes(job.errorCode) ? '끝난 부분은 저장되어 있습니다. 다시 실행해도 같은 자리에서 멈추므로, 켜 둔 산출물을 줄이거나 업무 범위를 나누어 별도 작업공간에서 진행해 주세요.' : '끝난 부분은 저장되어 있어, 다시 실행하면 남은 부분만 진행합니다.'}</p>${job.kind === 'analyze' && pendingTotal() ? `<div class="row-actions"><button type="button" class="button small" data-a="run" ${view.active || uploading ? 'disabled' : ''}>남은 분석 다시 실행</button></div>` : ''}` : ''}
    <div class="st-kv"><div><b>${job.calls}</b><span>AI 호출</span></div><div><b>${(job.maxRequestBytes / 1024).toFixed(1)}KB</b><span>호출당 최대 입력 (상한 ${Math.round(view.requestLimit / 1024)}KB)</span></div><div><b>${view.items.filter(item => item.status !== 'retired').length}</b><span>쌓인 요구사항·항목</span></div>${job.failures ? `<div><b>${job.failures}</b><span>쓰지 못한 응답·조각</span></div>` : ''}${summary}</div>
    <p class="muted st-small">호출마다 조각 묶음 하나와 비슷한 기존 항목 몇 건만 보냅니다. 쌓인 항목이 늘어도 한 번에 보내는 양은 상한을 넘지 않습니다.</p>`;
  // What went well is folded, so the documents come first; what still needs a look stays open.
  return job.status === 'done' && !job.failures && !job.errorCode
    ? `<section class="panel panel-body"><details class="st-result" data-notes="job" ${unfolded.has('job') ? 'open' : ''}><summary>${head}</summary><div class="st-stack">${body}</div></details></section>`
    : `<section class="panel panel-body st-stack"><div class="st-spread">${head}</div>${body}</section>`;
}
// The summary a document gets when this PC split it, which says nothing about the document.
const READ_HERE = '로컬 문서 추출';
/** The text of a registered document, clause by clause, opened at the clause a record cites. */
async function sourceDialog(id, clauseId) {
  let source;
  try { source = await request(`/api/studio/sources/${encodeURIComponent(id)}`); } catch (error) { toast(error.message); return; }
  const cited = new Map();
  for (const item of view.items) if (inWork(item)) for (const entry of item.sources) if (entry.s === id) { if (!cited.has(entry.c)) cited.set(entry.c, new Set()); cited.get(entry.c).add(item.id); }
  sourceDialog.list = query => {
    const found = source.clauses.filter(clause => squeeze(`${clause.section}\n${clause.text}`).includes(squeeze(query)));
    $('#source-count').textContent = query ? `조각 ${source.clauses.length}개 가운데 ${found.length}개` : `조각 ${source.clauses.length}개`;
    $('#source-text').innerHTML = found.map(clause => `<article class="st-clause" data-clause="${esc(clause.id)}" ${clause.id === clauseId ? 'aria-current="true"' : ''}><h3>${esc(clause.section || clause.at)}${clause.section ? ` <small>${esc(clause.at)}</small>` : ''}${clause.id === clauseId ? ` ${badge('고른 출처', 'blue')}` : ''}</h3><p>${esc(clause.text)}</p>
      ${cited.has(clause.id) ? `<div class="st-chips"><span class="muted st-small">이 조각을 근거로 쓴 항목</span>${itemChips([...cited.get(clause.id)], 6)}</div>` : ''}</article>`).join('') || '<div class="empty">찾는 말이 있는 조각이 없습니다.</div>';
  };
  openDialog(source.title, `<div class="st-row"><input type="search" class="search-input" id="source-query" placeholder="이 문서에서 찾기" aria-label="이 문서에서 찾기"><span class="st-small" id="source-count" role="status"></span></div><div class="st-preview st-paper" id="source-text" tabindex="0" role="region" aria-label="문서 원문"></div>`, { full: true });
  sourceDialog.list('');
  $('#source-text [aria-current]')?.scrollIntoView({ block: 'start' });
}
function viewSources() {
  const failedImports = view.imports.filter(job => ['failed', 'interrupted', 'stale'].includes(job.status) && !view.imports.some(other => other.filename === job.filename && other.status === 'ready'));
  const pending = pendingTotal(), enabledWaiting = Object.entries(view.pending.extract).filter(([, count]) => count);
  const rows = view.sources.map(source => `<tr><td><button type="button" class="text-button" data-a="source" data-v="${esc(source.id)}" aria-label="${esc(source.title)} 원문 보기">${esc(source.title)}</button>${source.summary && source.summary !== READ_HERE ? `<small>${esc(source.summary.slice(0, 160))}</small>` : ''}</td><td class="st-num" data-label="조각">${source.clauses}</td><td class="st-num" data-label="분류">${source.tagged < source.clauses ? `${source.tagged} / ${source.clauses}` : '완료'}${source.failed ? `<small>분류 실패 ${source.failed}</small>` : ''}</td><td class="st-num" data-label="요구사항 관련">${source.requirementClauses}</td>
    <td data-label="산출물별 관련 조각"><div class="st-chips">${Object.entries(source.artifacts).map(([type, count]) => badge(`${typeOf(type)?.name ?? type} ${count}`, view.enabled.includes(type) ? 'blue' : 'outline')).join('') || '<span class="muted">없음</span>'}</div></td></tr>`).join('');
  return `${view.project && !view.project.name ? `<div class="callout"><span class="callout-icon">i</span><div><strong>프로젝트 정보를 먼저 입력해 주세요</strong><p>산출물 문서의 머리말에 사업 이름이 들어갑니다.</p></div><div class="row-actions"><button type="button" class="button small" data-a="project">프로젝트 정보 입력</button></div></div>` : ''}
  ${view.available ? '' : '<div class="callout"><span class="callout-icon">!</span><div><strong>Claude CLI를 찾지 못했습니다</strong><p>문서 판독과 분석에는 이 PC에 설치·로그인된 Claude CLI가 필요합니다. 직접 작성과 문서 내려받기는 그대로 쓸 수 있습니다.</p></div></div>'}
  ${uploadPanel()}${uploading ? '' : jobPanel()}
  <section class="panel"><div class="panel-head"><div><h2>등록한 문서${view.sources.length ? ` <span class="st-num">${view.sources.length}건</span>` : ''}</h2><small>문서는 언제든 더 넣을 수 있습니다. 넣은 문서만 새로 읽고, 앞서 만든 요구사항과 산출물에 이어 붙입니다. 이름을 누르면 원문을 조각(문서를 나눈 단위)별로 봅니다.</small></div>
      <div class="row-actions">${pending ? `<button type="button" class="button secondary" data-a="run" ${view.active || uploading ? 'disabled' : ''}>AI 분석 진행 (대기 ${pending})</button>` : ''}<button type="button" class="button" data-a="upload" ${view.active || uploading ? 'disabled' : ''}>문서 추가</button></div></div>
    ${view.sources.length ? `<div class="table-wrap st-sources" data-keep-scroll="sources" tabindex="0" role="region" aria-label="등록한 문서 목록"><table><thead><tr><th>문서</th><th>조각</th><th>분류</th><th>요구사항 관련</th><th>산출물 종류별 관련 조각 (파란색은 작성 중인 산출물)</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<div class="empty">아직 문서가 없습니다. 제안요청서, 회의록, 화면 캡처, 메모 등 어떤 문서든 넣을 수 있습니다.</div>'}
    <div class="panel-body st-stack">${pending ? `<p class="st-small">분석 대기 — 분류할 조각 ${view.pending.classify}개${enabledWaiting.length ? ` · 산출물 항목 추출 ${enabledWaiting.map(([type, count]) => `${typeOf(type).name} ${count}`).join(', ')}` : ''}${view.pending.merge ? ` · 대조할 후보 ${view.pending.merge}건` : ''}${view.pending.questions ? ` · 앞선 질문과 견줄 질문 ${view.pending.questions}건` : ''}</p>` : ''}
      ${failedImports.length ? `<div class="st-note st-warn"><strong>판독하지 못한 문서</strong><ul class="st-list">${failedImports.map(job => `<li>${esc(job.filename)} — ${esc(IMPORT_ERRORS[job.errorCode] ?? IMPORT_ERRORS[job.status] ?? job.errorCode ?? job.status)}</li>`).join('')}</ul><span class="st-small">원본은 보존되어 있습니다. 읽을 수 있는 PDF·이미지 사본으로 다시 넣어 주세요.</span></div>` : ''}
      ${view.sensitivityWarnings.length ? `<p class="st-small muted">민감정보 패턴 안내 — 요구사항·산출물 내용에서 ${view.sensitivityWarnings.reduce((sum, warning) => sum + warning.count, 0)}곳이 감지되었습니다. 문서를 밖으로 보내기 전에 내용을 확인해 주세요. 감지 여부가 완전한 검사는 아닙니다.</p>` : ''}
      <p class="muted st-small">조각마다 요구사항 분류와 관련 산출물 종류를 표시해 둡니다. 꺼 둔 산출물의 표시도 남으므로, 나중에 켜면 문서를 다시 읽지 않고 초안을 만듭니다.</p></div></section>`;
}

/* ---------- stage: requirements ---------- */
function requirementList() {
  const list = requirements().filter(item => inStatus(item, filter.status) && (!filter.category || item.fields.category === filter.category) && holds(item, filter.query));
  const filtered = filter.status !== 'all' || filter.category || filter.query;
  if (!list.length) return nothingFound('요구사항이', 'requirements', filtered);
  return `${filtered ? `<p class="muted st-small">요구사항 ${list.length}건이 조건에 맞습니다.</p>` : ''}<div class="st-items">${list.map(item => `<button type="button" class="st-item" data-a="select-requirement" data-v="${esc(item.id)}" aria-current="${selected.requirement === item.id}">
    <span class="st-name">${esc(item.name)}</span><span class="st-code">${esc(label(item))}</span>
    <span class="st-meta">${badge(item.fields.category || '분류 없음', 'outline')}${statusBadge(item)}${flagBadges(item)}<span class="st-row st-grow">${meter(item.score)}</span></span></button>`).join('')}</div>`;
}
function variantNotes(item) {
  const variants = openVariants(item.id);
  if (!variants.length) return '';
  return `<details class="st-note" data-notes="${esc(item.id)}" ${unfolded.has(item.id) ? 'open' : ''}><summary><strong>문서마다 표기가 다른 값 ${variants.length}건</strong> <span class="st-small">확정을 막지 않습니다. 표현만 다르면 그대로 두고, 내용이 다르면 골라 주세요.</span></summary>
    ${variants.map(issue => `<div class="st-note"><span>${esc(issue.text)}</span><div><span class="st-small">지금 내용</span><blockquote>${esc(issue.current || '비어 있음')}</blockquote></div><div><span class="st-small">다른 문서의 내용</span><blockquote>${esc(issue.incoming)}</blockquote></div><div>${sourceLines(issue.sources)}</div>
      <div class="row-actions"><button type="button" class="button small secondary" data-a="issue-keep" data-v="${esc(issue.id)}">지금 내용 유지</button><button type="button" class="button small secondary" data-a="issue-adopt" data-v="${esc(issue.id)}">다른 문서의 내용으로 바꿈</button></div></div>`).join('')}</details>`;
}
/** The sources the record already had, the ones that mention a date first: they are what the date of the other document is compared with. */
function existingSources(issue) {
  const list = [...issue.existingSources ?? []].sort((left, right) => (right.dates[0] ?? '').localeCompare(left.dates[0] ?? '')), shown = list.slice(0, 3);
  return shown.length ? `<details data-notes="s:${esc(issue.id)}" ${unfolded.has(`s:${issue.id}`) ? 'open' : ''}><summary class="st-small">지금 내용의 출처 ${list.length}곳${shown[0].dates.length ? ` · 가장 늦게 적힌 날짜 ${esc(shown[0].dates[0])}` : ' · 적힌 날짜 없음'}</summary>${sourceLines(shown)}${list.length > shown.length ? `<span class="muted st-small">외 ${list.length - shown.length}곳</span>` : ''}</details>` : '';
}
function issueNotes(item) {
  return openIssues(item.id).map(issue => issue.kind === 'conflict'
    ? `<div class="st-note st-bad"><strong>문서 사이의 충돌</strong><span>${esc(issue.text)}</span>${issue.existing ? `<div><span class="st-small">지금 내용</span><blockquote>${esc(issue.existing)}</blockquote></div>` : ''}${existingSources(issue)}${issue.incoming ? `<div><span class="st-small">나중에 읽은 문서의 내용</span><blockquote>${esc(issue.incoming)}</blockquote></div><span class="st-small">나중에 읽었다고 최신 결정은 아닙니다. 출처에서 언제 정한 내용인지 확인하고 고르세요. 조각에 적힌 날짜가 결정한 날이 아닐 수도 있습니다. 이 문서에 다른 내용이 더 있으면 변경 제안으로 남습니다.</span>` : ''}
        ${!issue.incoming && issue.fields ? `<div><span class="st-small">나중에 읽은 문서에서 나온 내용</span><table class="st-spec">${fieldsOf(item.kind).filter(spec => spec.key !== 'category' && filled(issue.fields[spec.key])).map(spec => `<tr><th>${esc(spec.label)}</th><td>${fieldValue(spec, issue.fields[spec.key])}</td></tr>`).join('')}</table></div>` : ''}<div>${sourceLines(issue.sources)}</div>
        <div class="row-actions"><button type="button" class="button small secondary" data-a="issue-keep" data-v="${esc(issue.id)}">지금 내용 유지</button><button type="button" class="button small" data-a="issue-adopt" data-v="${esc(issue.id)}">나중에 읽은 문서의 내용으로 ${issue.existing ? '바꿈' : '추가'}</button><button type="button" class="button small ghost" data-a="term-add">바뀐 말 등록</button></div></div>`
    : questionNote(issue, item)).join('');
}
const itemChips = (ids, limit) => `${ids.slice(0, limit).map(itemOf).filter(Boolean).map(other => itemButton(other, other.kind === 'requirement' ? 'go-requirement' : 'go-item')).join('')}${ids.length > limit ? `<span class="muted st-small">외 ${ids.length - limit}건</span>` : ''}`;
function questionNote(issue, item) {
  const others = sameQuestions(issue).filter(entry => entry.id !== issue.id), elsewhere = [...new Set(others.map(entry => entry.itemId))].filter(id => id !== item.id);
  return `<div class="st-note st-bad"><strong>결정이 필요한 질문</strong><span>${esc(issue.text)}</span>
    ${others.length ? `<span class="st-small">같은 것을 묻는 질문이 ${others.length}건 더 있습니다. 한 번 답하거나 닫으면 함께 처리됩니다.</span>${elsewhere.length ? `<div class="st-chips">${itemChips(elsewhere, 8)}</div>` : ''}` : ''}
    <div class="row-actions"><button type="button" class="button small" data-a="issue-answer" data-v="${esc(issue.id)}">답변하기</button><button type="button" class="button small secondary" data-a="issue-dismiss" data-v="${esc(issue.id)}">답 없이 닫기</button>${others.length ? `<button type="button" class="button small ghost" data-a="issue-split" data-v="${esc(issue.id)}">이 질문만 따로 떼기</button>` : ''}</div></div>`;
}
// The other questions an answer or a close takes along, each with the record it is attached to, so a person sees them before deciding.
const takenAlong = (group, issue) => `<ul class="st-list">${group.filter(entry => entry.id !== issue.id).map(entry => { const other = itemOf(entry.itemId); return `<li>${esc(entry.text)} <span class="muted st-small">— ${esc(other ? `${kindName(other.kind)} · ${other.name}` : '')}</span></li>`; }).join('')}</ul>`;
/** Everything a stage waits for a person to decide: every conflict, and every open question once however many records ask it. */
function decisionPanel(stage) {
  const { groups, conflicts, aside } = decisions(stage), notes = `decisions:${stage}`;
  if (!groups.length && !conflicts.length) return '';
  const total = groups.reduce((sum, group) => sum + group.members.length, 0), waiting = new Set([...groups.flatMap(group => group.items), ...conflicts.map(issue => issue.itemId)]).size, shown = groups.slice(0, questionLimit);
  const title = [conflicts.length ? `문서 사이의 충돌 ${conflicts.length}건` : '', groups.length ? `결정이 필요한 질문 ${groups.length}가지` : ''].filter(Boolean).join(' · ');
  return `<section class="panel panel-body"><details data-notes="${notes}" ${unfolded.has(notes) ? 'open' : ''}><summary><strong>${title}</strong> <span class="st-small">항목 ${waiting}건이 답을 기다립니다.${total > groups.length ? ` 같은 것을 묻는 질문 ${total}건을 묶은 수입니다.` : ''}${view.pending.questions ? ` 아직 견주지 않은 질문 ${view.pending.questions}건은 ‘AI 분석 진행’ 때 묶습니다.` : ''}${aside ? ` 꺼 둔 산출물의 ${aside}건은 세지 않았습니다.` : ''}</span></summary>
    <div class="st-stack st-scroll" data-keep-scroll="${notes}" tabindex="0" role="region" aria-label="${title}">
    ${conflicts.map(issue => `<div class="st-note st-bad"><strong>문서 사이의 충돌</strong><span>${esc(issue.text)}</span><div class="st-chips">${itemButton(itemOf(issue.itemId), itemOf(issue.itemId).kind === 'requirement' ? 'go-requirement' : 'go-item')}<span class="muted st-small">항목을 열어 어느 문서의 내용을 쓸지 고릅니다.</span></div></div>`).join('')}
    ${shown.map(group => { const key = `q:${topicOf(group.lead)}`; return `<div class="st-note"><span>${esc(group.lead.text)}</span><div class="st-chips">${badge(`항목 ${group.items.length}건`, 'outline')}${itemChips(group.items, 6)}</div>
      ${group.members.length > 1 ? `<details data-notes="${esc(key)}" ${unfolded.has(key) ? 'open' : ''}><summary class="st-small">묶인 질문 ${group.members.length}건 보기</summary><ul class="st-list">${group.members.map(issue => `<li>${esc(issue.text)} <span class="muted st-small">— ${esc(itemOf(issue.itemId)?.name ?? '')}</span> <button type="button" class="text-button" data-a="issue-split" data-v="${esc(issue.id)}">따로 떼기</button></li>`).join('')}</ul></details>` : ''}
      <div class="row-actions"><button type="button" class="button small" data-a="issue-answer" data-v="${esc(group.lead.id)}">답변하기</button><button type="button" class="button small secondary" data-a="issue-dismiss" data-v="${esc(group.lead.id)}">답 없이 닫기</button></div></div>`; }).join('')}
    ${groups.length > shown.length ? `<div class="row-actions"><button type="button" class="button small secondary" data-a="more-questions">${Math.min(QUESTION_PAGE, groups.length - shown.length)}가지 더 보기</button></div>` : ''}</div></details></section>`;
}
function proposalNotes(item) {
  const proposals = proposalsOf(item.id);
  // The request names the proposals on screen, so one that arrives meanwhile is not applied unseen.
  // One that may hold what the person turned down is read and taken on its own.
  const sure = proposals.filter(proposal => !proposal.unsure), all = sure.length > 1 ? `<div class="st-spread"><strong>변경 제안 ${proposals.length}건</strong><button type="button" class="button small" data-a="proposals-accept" data-v="${esc(item.id)}" data-ids="${esc(JSON.stringify(sure.map(proposal => proposal.id)))}">${sure.length === proposals.length ? '제안 모두 반영' : `확인할 것을 뺀 ${sure.length}건 반영`}</button></div>` : '';
  return all + proposals.map(proposal => { const rows = fieldsOf(item.kind).filter(spec => filled(proposal.fields[spec.key])); return `<div class="st-note st-warn"><strong>변경 제안</strong>${proposal.unsure ? '<span>앞서 고르지 않은 내용이 섞여 있을 수 있습니다. 읽어 보고 반영할지 정해 주세요.</span>' : ''}
    <span class="st-small">${item.status === 'confirmed' ? '새 문서에서 나온 내용입니다. 확정된 기록이라 바로 더하지 않았습니다.' : '새 문서에서 나온 내용입니다. 비교할 때 내용 전체를 보지 못했거나 충돌을 정리하고 남은 내용이라 바로 더하지 않았습니다.'} ${rows.length ? '반영하면 아래 내용과 출처가 더해집니다.' : '내용은 그대로 두고 아래 출처만 더합니다.'}</span>
    ${rows.length ? `<table class="st-spec">${rows.map(spec => `<tr><th>${esc(spec.label)}</th><td>${fieldValue(spec, proposal.fields[spec.key])}</td></tr>`).join('')}</table>` : ''}<div>${sourceLines(proposal.sources)}</div>
    <div class="row-actions"><button type="button" class="button small" data-a="proposal-accept" data-v="${esc(proposal.id)}">반영</button><button type="button" class="button small secondary" data-a="proposal-reject" data-v="${esc(proposal.id)}">반영하지 않음</button></div></div>`; }).join('');
}
const termName = term => `‘${esc(term.old)}’ → ${term.now ? `‘${esc(term.now)}’` : '더는 쓰지 않음'}`;
const termNotes = item => termUses(item.id).map(({ term, use }) => `<div class="st-note st-warn"><strong>바뀐 말이 남아 있습니다</strong><span>${termName(term)}${term.note ? ` <span class="muted st-small">${esc(term.note)}</span>` : ''}</span>
    <div><span class="st-small">${esc(use.fields.join(', '))}</span><blockquote>${esc(use.excerpt)}</blockquote></div>
    <div class="row-actions"><button type="button" class="button small" data-a="edit" data-v="${esc(item.id)}">수정</button><button type="button" class="button small secondary" data-a="term-keep" data-v="${esc(term.id)}" data-items="${esc(JSON.stringify([{ id: item.id, rev: use.rev }]))}">그대로 둠</button></div></div>`).join('');
/** Words that decisions replaced, each with the records that still use it. The program searches; no model is involved. */
function termPanel() {
  if (!view.terms.length) return '';
  const waiting = new Set(view.terms.flatMap(term => term.uses.map(use => use.itemId))).size;
  return `<section class="panel panel-body"><details class="st-stack" data-notes="terms" ${unfolded.has('terms') ? 'open' : ''}><summary><strong>바뀐 말 점검 — 확인할 항목 ${waiting}건</strong> <span class="st-small">등록한 말 ${view.terms.length}개를 요구사항과 켜 둔 산출물에서 찾습니다. 새 문서에서 나온 항목도 봅니다. AI 호출이 없습니다.</span></summary>
    ${view.terms.map(term => { const key = `t:${term.id}`; return `<div class="st-note${term.uses.length ? ' st-warn' : ''}"><div class="st-spread"><div class="st-row"><strong>${termName(term)}</strong>${badge(`남은 항목 ${term.uses.length}건`, term.uses.length ? 'amber' : 'green')}${term.kept ? badge(`그대로 둔 항목 ${term.kept}건`, 'outline') : ''}</div>
        <div class="row-actions">${term.uses.length > 1 ? `<button type="button" class="button small secondary" data-a="term-keep" data-v="${esc(term.id)}" data-items="${esc(JSON.stringify(term.uses.map(use => ({ id: use.itemId, rev: use.rev }))))}">${term.uses.length}건 모두 그대로 둠</button>` : ''}<button type="button" class="button small secondary" data-a="term-edit" data-v="${esc(term.id)}" aria-label="‘${esc(term.old)}’ 고치기">고치기</button><button type="button" class="button small ghost" data-a="term-remove" data-v="${esc(term.id)}" aria-label="‘${esc(term.old)}’ 지우기">지우기</button></div></div>
      ${term.note ? `<span class="st-small">${esc(term.note)}</span>` : ''}
      ${term.uses.length ? `<details data-notes="${esc(key)}" ${unfolded.has(key) ? 'open' : ''}><summary class="st-small">남은 항목 보기</summary><ul class="st-files" data-keep-scroll="${esc(key)}">${term.uses.map(use => { const item = itemOf(use.itemId); return `<li>${itemButton(item, item.kind === 'requirement' ? 'go-requirement' : 'go-item')}<span class="muted st-small">${esc(use.fields.join(', '))}</span><span class="st-small st-excerpt">${esc(use.excerpt)}</span></li>`; }).join('')}</ul></details>` : ''}</div>`; }).join('')}
    <div class="row-actions"><button type="button" class="button small secondary" data-a="term-add">바뀐 말 등록</button></div></details></section>`;
}
function itemActions(item) {
  // A status button carries the revision it was drawn with, so the request names what the person was looking at.
  const active = Boolean(view.active), shown = `data-v="${esc(item.id)}" data-rev="${item.rev}"`;
  return `<div class="row-actions">${item.status === 'draft' ? `<button type="button" class="button small" data-a="confirm" ${shown} ${item.ready ? '' : 'disabled'}>확정</button>` : item.status === 'confirmed' ? `<button type="button" class="button small secondary" data-a="unconfirm" ${shown}>확정 취소</button>` : ''}
    ${item.status === 'draft' && item.missing.some(key => !fieldsOf(item.kind).find(spec => spec.key === key)?.settled) ? `<button type="button" class="button small secondary" data-a="enrich" data-v="${esc(item.id)}" ${active ? 'disabled' : ''}>빈칸을 AI로 보강</button>` : ''}
    <button type="button" class="button small secondary" data-a="edit" data-v="${esc(item.id)}">수정</button>
    ${item.status === 'retired' ? `<button type="button" class="button small secondary" data-a="restore" ${shown}>되살리기</button>` : `<button type="button" class="button small ghost" data-a="retire" ${shown}>제외</button>`}</div>`;
}
/** The drafts shown as ready, as the bulk confirmation names them: only these are confirmed, and only unchanged. */
const readyShown = list => esc(JSON.stringify(list.filter(item => item.status === 'draft' && item.ready).map(item => ({ id: item.id, rev: item.rev }))));
function itemDetail(item) {
  // What is only needed before development starts is named in one line while it is empty.
  const later = spec => spec.settled && spec.sparse && !filled(item.fields[spec.key]);
  const related = item.related.map(itemOf).filter(Boolean), near = item.near.map(itemOf).filter(Boolean), blocker = item.status === 'draft' && !item.ready
    ? openIssues(item.id).length ? '쟁점·질문을 먼저 정리해야 확정할 수 있습니다.' : item.missing.length ? `필수 칸(${item.missing.map(key => fieldsOf(item.kind).find(spec => spec.key === key)?.label).join(', ')})을 채워야 확정할 수 있습니다.` : '출처가 있어야 확정할 수 있습니다.' : '';
  return `<section class="panel panel-body st-stack" data-record><div class="st-spread"><div class="st-row"><span class="st-code">${esc(official(item) && item.kind !== 'requirement' ? official(item) : label(item))}</span><h2>${esc(item.name)}</h2>${statusBadge(item)}${flagBadges(item)}</div>${itemActions(item)}</div>
    ${blocker ? `<p class="st-small st-missing">${esc(blocker)}</p>` : ''}${drawingPanel(item)}${procedurePanel(item)}${issueNotes(item)}${termNotes(item)}${proposalNotes(item)}${variantNotes(item)}
    ${item.drawing ? '<h3>문서에서 뽑은 내용</h3>' : ''}<div class="table-wrap"><table class="st-spec">
      ${item.kind === 'requirement' ? `<tr><th>요구사항 고유번호</th><td>${item.number ? `<span class="st-code">${esc(item.number)}</span>` : '<span class="muted">확정할 때 분류별 일련번호를 받습니다</span>'}</td></tr><tr><th>요구사항 명칭</th><td><strong>${esc(item.name)}</strong></td></tr>` : ''}
      ${fieldsOf(item.kind).filter(spec => !later(spec)).map(spec => `<tr><th>${esc(spec.label)}${spec.required ? ' <span class="st-missing" title="확정하려면 채워야 하는 칸">*</span>' : ''}</th><td>${fieldValue(spec, item.fields[spec.key])}</td></tr>`).join('')}
      ${fieldsOf(item.kind).some(later) ? `<tr><th>아직 비어 있는 설계 칸</th><td><span class="muted">${esc(fieldsOf(item.kind).filter(later).map(spec => spec.label).join(', '))}</span></td></tr>` : ''}
      ${official(item) && item.kind !== 'requirement' ? `<tr><th>관리 번호</th><td><span class="st-code">${esc(item.id)}</span> <span class="muted st-small">스튜디오가 매긴 번호입니다. 문서에는 문서 번호가 나갑니다.</span></td></tr>` : ''}
      <tr><th>${item.kind === 'requirement' ? '요구사항 출처' : '출처'}</th><td>${sourceLines(item.sources)}${!view.readOnly && item.sources.some(source => source.stale) ? `<div class="row-actions"><button type="button" class="button small secondary" data-a="sources-renew" data-v="${esc(item.id)}">바뀐 근거 확인</button></div>` : ''}</td></tr>
      <tr><th>${item.kind === 'requirement' ? '연결된 산출물·요구사항' : '관련 요구사항·항목'}</th><td><div class="st-chips">${related.map(other => itemButton(other, other.kind === 'requirement' ? 'go-requirement' : 'go-item')).join('') || '<span class="muted">없음</span>'}</div>${near.length ? `<details class="st-small" data-notes="near:${esc(item.id)}" ${unfolded.has(`near:${item.id}`) ? 'open' : ''}><summary>같은 문서 조각을 근거로 쓴 요구사항 ${near.length}건</summary><p class="muted">근거가 같다는 것만으로는 관련이 있다고 보지 않아 문서와 추적표에 싣지 않습니다. 맞는 것은 수정에서 직접 연결해 주세요.</p><div class="st-chips">${near.map(other => itemButton(other, 'go-requirement')).join('')}</div></details>` : ''}</td></tr>
      ${item.note ? `<tr><th>메모</th><td>${esc(item.note)}</td></tr>` : ''}</table></div>
    <p class="muted st-small">${item.status === 'confirmed' ? '확정된 내용은 AI가 직접 고치지 않습니다. 새 문서에서 나온 내용은 변경 제안으로 올라옵니다.' : '초안은 새 문서가 들어올 때마다 AI가 내용을 덧붙입니다. 지우거나 줄이지는 않습니다.'}</p></section>`;
}
function viewRequirements() {
  const all = requirements(), count = status => all.filter(item => item.status === status).length, ready = all.filter(item => item.status === 'draft' && item.ready).length, baseline = view.baselines.at(-1);
  const outside = all.filter(item => item.status === 'confirmed' && (!item.baseline || item.changed)).length;
  if (!itemOf(selected.requirement)) selected.requirement = all.find(item => item.status !== 'retired')?.id ?? null;
  const current = itemOf(selected.requirement);
  return `<section class="panel"><div class="panel-head"><div><h2>요구사항</h2><small>${baseline ? `기준선 ${esc(baseline.id)} ‘${esc(baseline.name)}’ · 요구사항 ${baseline.counts.requirement ?? 0}건${outside ? ` · 그 뒤 바뀌거나 새로 확정된 것 ${outside}건` : ''}` : '아직 기준선이 없습니다. 확정한 요구사항을 묶어 기준선을 만듭니다.'}</small></div>
      <div class="row-actions">${ready ? `<button type="button" class="button small" data-a="confirm-all" data-v="requirement" data-items="${readyShown(all)}">검토 가능한 초안 ${ready}건 모두 확정</button>` : ''}<button type="button" class="button small secondary" data-a="baseline" ${count('confirmed') ? '' : 'disabled'}>기준선 만들기</button>
        <button type="button" class="button small secondary" data-a="new-item" data-v="requirement">요구사항 직접 추가</button><button type="button" class="button small secondary" data-a="term-add">바뀐 말 등록</button></div></div>
      <div class="st-documents"><span class="st-small">문서 보기</span>${documentChips(['requirements', 'requirements-sheet', 'rtm'])}</div></section>
  ${decisionPanel('requirements')}${termPanel()}<div class="st-split"><section class="panel panel-body st-stack st-list-pane">
      <div class="st-chips" role="group" aria-label="상태">${statusChips(all, filter.status, 'filter-status')}</div>
      <div class="st-row"><select id="filter-category" aria-label="분류"><option value="">모든 분류</option>${view.catalog.categories.map(category => `<option value="${category.code}" ${filter.category === category.code ? 'selected' : ''}>${esc(category.name)}</option>`).join('')}</select>
        <input type="search" id="filter-query" class="search-input" placeholder="이름·내용 검색" aria-label="검색" value="${esc(filter.query)}"></div>
      <div id="requirement-list" data-keep-scroll="requirements">${requirementList()}</div></section>
    <div class="st-stack" data-keep-scroll="record-${esc(current?.id ?? '')}">${current ? itemDetail(current) : '<section class="panel"><div class="empty">문서를 넣고 분석하면 요구사항 초안이 여기에 쌓입니다. 직접 추가할 수도 있습니다.</div></section>'}</div></div>`;
}

/* ---------- stage: deliverables ---------- */
const documentChips = ids => view.documents.filter(document => !ids || ids.includes(document.id)).map(document => `<button type="button" class="st-chip" data-a="document" data-v="${esc(document.id)}"><strong>${esc(document.name)}</strong> <span class="muted">${FORMATS[document.format]}</span></button>`).join('');
function artifactList(type) {
  const all = numbered(view.items.filter(item => item.kind === type.id)), list = all.filter(item => inStatus(item, artifactFilter.status) && holds(item, artifactFilter.query)), filtered = artifactFilter.status !== 'all' || Boolean(artifactFilter.query);
  if (!list.length) return nothingFound('항목이', 'artifacts', filtered);
  // Records that name their parent stand under it, in the order of the document. A list cut down by a filter has no such order, so the parent is named instead.
  const places = !filtered && type.fields.some(spec => spec.key === 'parent') ? outline(list) : list.map(item => ({ item, depth: 0 }));
  return `${filtered ? `<p class="muted st-small">${esc(type.noun)} ${list.length}건이 조건에 맞습니다.</p>` : ''}<div class="st-items st-pick" data-keep-scroll="items-${type.id}">${places.map(({ item, depth }) => `<button type="button" class="st-item" data-a="select-item" data-v="${esc(item.id)}" aria-current="${selected.item === item.id}"><span class="st-name st-deep-${Math.min(depth, 4)}">${official(item) ? `<span class="st-code">${esc(official(item))}</span> ` : ''}${esc(item.name)}${filtered && item.fields.parent ? ` <span class="muted st-small">${esc(item.fields.parent)}</span>` : ''}</span>
        <span>${item.status === 'retired' ? badge('제외') : item.status === 'confirmed' ? badge('확정', 'green') : item.ready ? badge('검토 가능', 'blue') : badge(item.missing.length ? `빈칸 ${item.missing.length}` : '보완 중', 'amber')}</span><span class="st-meta">${flagBadges(item)}<span class="st-row st-grow">${meter(item.score)}</span></span></button>`).join('')}</div>`;
}
/** How much there is for a deliverable that is switched off: records kept from before, or clauses waiting to be read. */
const keptOf = type => ({ kept: itemsOf(type.id).length, waiting: view.pending.waiting[type.id] ?? 0, related: view.sources.reduce((sum, source) => sum + (source.artifacts[type.id] ?? 0), 0) });
function typeDetail(type) {
  const on = view.enabled.includes(type.id), { kept, waiting, related } = keptOf(type), current = itemOf(selected.item)?.kind === type.id ? itemOf(selected.item) : null;
  if (!on) return `<section class="panel panel-body st-stack"><h2>${esc(type.name)}</h2><p>이 산출물은 지금 작성하지 않습니다.</p>
    <div class="st-note${waiting ? ' st-accent' : ''}">${kept ? `<span>전에 만든 ${esc(type.noun)} <strong>${kept}건</strong>은 보관하고 있습니다. 켜면 목록에 다시 보이고 문서로도 내려받을 수 있습니다.</span>` : ''}${waiting ? `<span>등록한 문서에서 이 산출물과 관련된 조각 <strong>${waiting}개</strong>를 표시해 두었습니다. 켜고 분석을 진행하면 그 조각만으로 초안을 만듭니다.</span>` : ''}${!kept && !waiting ? `<span>${related ? `등록한 문서의 관련 조각 ${related}개는 이미 읽었지만 만든 항목이 없습니다. 켜 두고 직접 작성할 수 있습니다.` : '등록한 문서에 이 산출물과 관련된 내용이 아직 없습니다. 켜 두고 직접 작성하거나, 관련 문서를 넣으면 초안이 생깁니다.'}</span>` : ''}
      <div class="row-actions"><button type="button" class="button small" data-a="enable" data-v="${type.id}">이 산출물 작성하기</button></div></div></section>${current ? itemDetail(current) : ''}`;
  const every = view.items.filter(item => item.kind === type.id), list = itemsOf(type.id), warnings = view.checks[type.id] ?? [], pending = view.pending.extract[type.id] ?? 0, ready = list.filter(item => item.status === 'draft' && item.ready).length;
  const derived = view.documents.filter(document => view.catalog.derived.some(entry => entry.id === document.id && entry.from[0] === type.id));
  const found = `<strong>산출물 사이 점검 ${warnings.length}건</strong>`, warned = `<ul class="st-list">${warnings.map(warning => `<li>${esc(warning)}</li>`).join('')}</ul><span class="st-small">이 점검은 프로그램이 규칙으로 합니다. AI 호출이 없습니다.</span>`;
  return `<section class="panel panel-body st-stack"><div class="st-spread"><div><h2>${esc(type.name)}</h2><small>${esc(type.phase)} 단계 · ${esc(type.noun)} ${list.length}건 · 확정 ${list.filter(item => item.status === 'confirmed').length}건</small></div>
      <div class="row-actions"><span class="st-row">${meter(typeScore(type.id))}</span><button type="button" class="button small secondary" data-a="document" data-v="${type.id}">문서 보기</button>${derived.map(document => `<button type="button" class="button small secondary" data-a="document" data-v="${document.id}">${esc(document.name)}</button>`).join('')}
        ${ready ? `<button type="button" class="button small" data-a="confirm-all" data-v="${type.id}" data-items="${readyShown(list)}">검토 가능한 ${ready}건 확정</button>` : ''}<button type="button" class="button small secondary" data-a="new-item" data-v="${type.id}">${esc(type.noun)} 직접 추가</button></div></div>
    ${pending ? `<div class="st-note st-accent"><span>이 산출물과 관련된 조각 <strong>${pending}개</strong>에서 아직 항목을 만들지 않았습니다.</span><div class="row-actions"><button type="button" class="button small" data-a="run" ${view.active ? 'disabled' : ''}>AI 분석 진행</button></div></div>` : ''}
    ${type.id === 'process-def' ? looseProcedures(list) : ''}
    ${warnings.length > 3 ? `<details class="st-note st-warn" data-notes="checks:${type.id}" ${unfolded.has(`checks:${type.id}`) ? 'open' : ''}><summary>${found}</summary>${warned}</details>` : warnings.length ? `<div class="st-note st-warn">${found}${warned}</div>` : list.length ? '<div class="st-note st-ok"><span>산출물 사이 점검에서 걸린 것이 없습니다.</span></div>' : ''}
    ${every.length ? `<div class="st-row"><div class="st-chips" role="group" aria-label="상태">${statusChips(every, artifactFilter.status, 'artifact-status')}</div><input type="search" id="artifact-query" class="search-input" placeholder="이름·내용 검색" aria-label="산출물 항목 검색" value="${esc(artifactFilter.query)}"></div><div id="artifact-list">${artifactList(type)}</div>` : '<div class="empty">아직 항목이 없습니다. 직접 추가하거나 관련 문서를 넣어 주세요.</div>'}</section>
  ${current ? itemDetail(current) : ''}`;
}
function viewArtifacts() {
  if (!typeOf(selected.type)) selected.type = view.enabled[0] ?? types()[0].id;
  if (drawnWide()) return `<section class="panel panel-body st-stack">${drawingPanel(itemOf(selected.item))}</section>`;
  const group = phase => types().filter(type => type.phase === phase).map(type => {
    const on = view.enabled.includes(type.id), { kept, waiting, related } = keptOf(type);
    return `<div class="st-item st-static" aria-current="${selected.type === type.id}"><button type="button" class="text-button st-name" data-a="select-type" data-v="${type.id}">${esc(type.name)}</button>
      <label class="st-switch"><input type="checkbox" data-a="toggle" data-v="${type.id}" ${on ? 'checked' : ''} aria-label="${esc(type.name)} 작성"></label>
      <span class="st-meta">${on ? `<span class="muted st-small">${kept}건</span><span class="st-row st-grow">${meter(typeScore(type.id))}</span>` : `<span class="muted st-small">${[kept ? `꺼 둠 · ${kept}건 보관` : '', waiting ? `관련 조각 ${waiting}개 대기` : ''].filter(Boolean).join(' · ') || (related ? `관련 조각 ${related}개` : '관련 내용 없음')}</span>`}</span></div>`;
  }).join('');
  return `<section class="panel"><div class="st-documents"><h2>산출물 문서</h2><span class="muted st-small">누르면 지금 내용으로 만든 문서를 보고 내려받습니다.</span><div class="st-chips">${documentChips()}</div></div></section>
  ${decisionPanel('artifacts')}
  <div class="st-split st-narrow"><section class="panel panel-body st-stack" data-keep-scroll="types"><div><h2>산출물 선택</h2><small>작성할 산출물만 켭니다. 꺼 둔 산출물은 건너뛰고, 나중에 켜도 됩니다.</small></div>
      <h3>분석 단계</h3><div class="st-items">${group('분석')}</div><h3>설계 단계</h3><div class="st-items">${group('설계')}</div>
      <p class="muted st-small">끄면 화면과 문서에서 빠질 뿐, 만든 항목은 보관되어 다시 켜면 돌아옵니다. 속성정의서·논리 ERD·CRUD 매트릭스는 엔터티와 프로세스에서 자동으로 만듭니다.</p></section>
    <div class="st-stack" data-keep-scroll="type-${esc(selected.type)}">${typeDetail(typeOf(selected.type))}</div></div>`;
}

/* ---------- the procedure of a process (ADR-0081) ---------- */
const flowSvg = (rows, name) => { const graph = flowGraph(rows); return graph.steps.length ? `<figure class="st-picture st-flow" tabindex="0" role="group" aria-label="${esc(name)} 순서도">${flowPicture(graph).svg}</figure>` : ''; };
/** A process as the document shows it: the picture of who does what, and what is still to be done about it. */
function procedurePanel(item) {
  if (item.kind === 'business-flow') return item.status === 'retired' ? '' : flowSvg(item.fields.steps, item.name);
  if (item.kind !== 'process-def' || item.status === 'retired') return '';
  const job = lastJob(), running = job?.status === 'running' && job.kind === 'procedure' && (!job.target || job.target === item.id), draft = item.status === 'draft', own = procedureOf(item, item.procedure === 'stages'), state = item.procedure, { left } = item, gaps = own?.settled ? procedureGaps(own.rows) : [];
  const button = (name, look = '') => `<button type="button" class="button small${look}" data-a="procedure" data-v="${esc(item.id)}" ${view.active || !draft || view.readOnly ? 'disabled' : ''}>${name}</button>`, locked = draft ? '' : ' 확정을 취소해 초안으로 되돌리면 정리할 수 있습니다.';
  const progress = running ? `<div class="st-note st-accent" role="status"><span><strong>처리 절차 정리 중</strong> · ${job.done} / ${job.total} · 경과 ${ticking(job.startedAt)}</span><div class="row-actions"><button type="button" class="button small secondary" data-a="cancel" data-v="${esc(job.id)}">중지</button></div></div>` : '';
  if (!own) return progress || `<div class="st-note st-accent"><strong>처리 절차가 아직 정리되지 않았습니다</strong><span>${item.fields.steps.length ? `문서에서 찾은 문장 ${item.fields.steps.length}개는 여러 문서에서 모은 것이라 순서와 담당이 확인되지 않았습니다. ` : ''}정리하면 근거 문서를 읽어 누가 무엇을 하는지 한 벌로 묶고 순서도를 그립니다.${locked}</span><div class="row-actions">${button('절차 정리')}</div></div>`;
  return `<section class="st-stack" aria-label="처리 절차"><div class="st-spread"><h3>처리 절차</h3><div class="row-actions">${button(own.settled ? '다시 정리' : '절차 정리', own.settled ? ' secondary' : '')}</div></div>${progress}
    ${!own.settled ? `<p class="st-small muted">한 문서의 단계표로 그렸습니다. 갈래와 예외는 들어 있지 않습니다. 정리하면 다른 문서의 내용까지 합칩니다.${locked}</p>` : ''}
    ${gaps.length ? `<div class="st-note st-warn"><strong>처리 절차에 빠진 것이 있습니다</strong><ul class="st-list">${gaps.map(gap => `<li>${esc(gap)}</li>`).join('')}</ul><span>‘수정’에서 채워야 확정할 수 있습니다.</span></div>` : ''}
    ${state === 'changed' && !running ? `<div class="st-note st-warn"><strong>절차를 정리한 뒤 바뀐 것이 있습니다</strong><span>문서에서 새로 찾은 문장이나 답변이 절차에 들어 있지 않습니다. 다시 정리하거나, 확인한 뒤 그대로 둡니다.</span><div class="row-actions"><button type="button" class="button small secondary" data-a="procedure-keep" data-v="${esc(item.id)}">확인했고 절차는 그대로 둠</button></div></div>` : ''}
    ${flowSvg(own.rows, item.name)}
    ${left.length ? `<details data-notes="left:${esc(item.id)}" ${unfolded.has(`left:${item.id}`) ? 'open' : ''}><summary class="st-small">절차에 넣지 않은 문장 ${left.length}개</summary><ul class="st-list">${left.map(line => `<li>${esc(line)}</li>`).join('')}</ul></details>` : ''}</section>`;
}
/** Processes that still have no settled procedure, to be put in order together. */
const toSettle = list => list.filter(item => item.status === 'draft' && item.procedure !== 'settled');
function looseProcedures(list) {
  const open = list.filter(item => item.procedure !== 'settled'), ready = toSettle(list), none = open.filter(item => item.procedure === 'none').length, stages = open.filter(item => item.procedure === 'stages').length;
  return open.length ? `<div class="st-note st-accent"><span>절차를 정리하지 않은 프로세스 <strong>${open.length}건</strong>${[stages ? `한 문서의 단계표로 그린 것 ${stages}건` : '', none ? `순서도가 없는 것 ${none}건` : ''].filter(Boolean).map((part, at) => `${at ? ', ' : ' — '}${part}`).join('')}${open.length > ready.length ? `. 확정한 ${open.length - ready.length}건은 확정을 취소해야 정리할 수 있습니다` : ''}</span>${ready.length ? `<div class="row-actions"><button type="button" class="button small" data-a="procedure-all" ${view.active || view.readOnly ? 'disabled' : ''}>초안 ${ready.length}건 절차 정리</button></div>` : ''}</div>` : '';
}
function procedureDialog(items) {
  const redo = items.filter(item => ['procedure', 'exceptions', 'ending'].some(key => item.fields[key]?.length)).length;
  openDialog('처리 절차 정리', `${items.length === 1 ? `<p><strong>${esc(items[0].name)}</strong></p>` : `<p>프로세스 <strong>${items.length}건</strong>을 한 건씩 차례로 정리합니다.</p>`}<ul class="st-list"><li>근거 문서와 문서에서 찾은 절차 문장, 같은 번호의 업무흐름을 읽습니다.</li><li>되풀이된 문장을 합쳐 누가 무엇을 하는지, 갈래와 예외는 무엇인지 한 벌로 적습니다.</li><li>담당이나 근거를 찾지 못한 단계는 질문으로 올립니다. 절차에 넣지 않은 문장도 따로 보여 줍니다.</li></ul>
    ${redo ? `<p class="st-missing">${items.length === 1 ? '지금' : `${redo}건은 지금`} 적혀 있는 처리 절차, 예외 처리, 끝나는 조건이 모두 새것으로 바뀌고 되돌릴 수 없습니다. 직접 적거나 고친 내용도 없어지며, 문서에 없는 것은 비게 됩니다.</p>` : ''}
    ${field('wish', '정리할 때 지킬 점(선택)', '<textarea name="wish" rows="2" maxlength="1000"></textarea>', '예: 담당자 이름은 조직도의 부서명으로 적는다.')}${consentFields()}`, { submit: '시작', onSubmit: async data => submitAction('studio.procedure', { items: items.map(({ id, rev }) => ({ id, rev })), wish: String(data.get('wish') ?? ''), ...consentOf(data) }) });
}

/* ---------- screen drawings (ADR-0080) ---------- */
const drawnWide = () => { const item = itemOf(selected.item); return sketch.wide && item?.kind === selected.type && Boolean(item.drawing); };
/** The state a person looks at. It starts over with another screen and when the state is gone. */
function sketchOf(item) {
  if (sketch.item !== item.id) Object.assign(sketch, { item: item.id, state: null, parts: [], check: null, result: '' });
  if (!item.drawing.states.some(state => state.id === sketch.state)) sketch.state = item.drawing.states[0]?.id ?? null;
  const live = new Set(item.drawing.parts.map(part => part.id));
  sketch.parts = sketch.parts.filter(id => live.has(id));
  if (!item.drawing.checks.some(check => check.id === sketch.check)) sketch.check = null;
  return sketch;
}
const small = (action, value, text, name, extra = '') => `<button type="button" class="button small ghost" data-a="${action}" data-v="${esc(value)}" aria-label="${esc(name)}" ${extra}>${text}</button>`;
function drawingPanel(item) {
  if (item.kind !== 'screen-def') return '';
  const job = lastJob(), running = job?.status === 'running' && job.kind === 'draw' && job.target === item.id, busy = Boolean(view.active), draft = item.status === 'draft', drawing = item.drawing;
  const progress = running ? `<div class="st-note st-accent" role="status"><span><strong>${esc(job.stage)} 중</strong> · ${job.done} / ${job.total} · 경과 ${ticking(job.startedAt)}</span><div class="row-actions"><button type="button" class="button small secondary" data-a="cancel" data-v="${esc(job.id)}">중지</button></div></div>` : '';
  if (!drawing) return item.status === 'retired' ? '' : progress || `<div class="st-note st-accent"><strong>아직 화면 그림이 없습니다</strong><span>근거 문서를 읽어 화면을 그리고, 이 화면과 가까운 요구사항의 문장이 그림에 반영됐는지 하나씩 대조합니다.${draft ? '' : ' 확정을 취소해 초안으로 되돌리면 그릴 수 있습니다.'}</span><div class="row-actions"><button type="button" class="button small" data-a="draw" data-v="${esc(item.id)}" ${busy || !draft ? 'disabled' : ''}>화면 그리기</button></div></div>`;
  const looking = sketchOf(item), shown = `data-v="${esc(item.id)}"`, editable = item.status !== 'retired';
  const state = drawing.states.find(entry => entry.id === looking.state);
  return `<section class="st-stack" aria-label="화면 그림"><div class="st-spread"><div class="st-row"><h3>${looking.wide ? esc(item.name) : '화면 그림'}</h3>${looking.wide && item.fields.code ? `<span class="st-code">${esc(item.fields.code)}</span>` : ''}${looking.wide ? `${statusBadge(item)}${flagBadges(item)}` : ''}</div>
      <div class="row-actions"><button type="button" class="button small secondary" data-a="sketch-wide">${looking.wide ? '목록으로 돌아가기' : '크게 보기'}</button>${editable ? `<button type="button" class="button small secondary" data-a="compare" ${shown} ${busy || !draft ? 'disabled' : ''}>요건 다시 대조</button><button type="button" class="button small secondary" data-a="draw" ${shown} ${busy || !draft ? 'disabled' : ''}>다시 그리기</button><button type="button" class="button small ghost" data-a="sketch-remove" ${shown}>그림 지우기</button>` : ''}</div></div>
    ${progress}${running ? '' : changeNote(item)}
    <div class="dw-columns${looking.wide ? ' dw-side-by-side' : ''}"><div class="st-stack">
      ${drawing.states.length ? `<div class="st-chips" role="group" aria-label="상황"><span class="st-small">상황</span>${drawing.states.map(entry => `<button type="button" class="st-chip" data-a="sketch-state" data-v="${entry.id}" aria-pressed="${entry.id === looking.state}">${esc(entry.name)}</button>`).join('')}</div>` : ''}
      <div role="group" aria-label="${esc(item.name)} 그림${state ? `, ${esc(state.name)}` : ''}">${sheetHtml(drawing, { name: item.name, state: looking.state, picked: looking.parts, live: true })}</div>
      <div class="dw-legend"><span><span class="dw-no">1</span>문서나 요구사항에 있는 요소</span><span><span class="dw-no dw-guess">2</span>문서에 없어 정해 둔 요소</span><span class="muted">그림 속 이름·번호·날짜는 지어낸 예시입니다.</span></div>
      ${looking.wide ? askList(item) : ''}${partTable(item, editable)}</div>
    ${checkList(item, editable)}</div></section>`;
}
/** The open questions of a screen in one line each, below the picture they are about. */
function askList(item) {
  const asked = openIssues(item.id).filter(issue => issue.kind === 'question');
  return asked.length ? `<section aria-label="담당자에게 물을 것"><h3>담당자에게 물을 것 ${asked.length}건</h3><ul class="dw-asks">${asked.map(issue => `<li><span>${esc(issue.text)}</span>${small('issue-answer', issue.id, '답변하기', `‘${issue.text}’에 답변하기`)}</li>`).join('')}</ul></section>` : '';
}
function changeNote(item) {
  const { screen, added, changed, old } = item.drawn, names = ids => ids.map(id => itemButton(itemOf(id), 'go-requirement')).join('');
  if (!changedSince(item)) return '';
  return `<div class="st-note st-warn"><strong>그림을 그린 뒤 바뀐 것이 있습니다</strong>
    ${screen ? '<span>이 화면의 글 내용이나 결정·메모가 바뀌었습니다.</span>' : ''}${changed.length ? `<div class="st-chips"><span>내용이 바뀐 요구사항</span>${names(changed)}</div>` : ''}${added.length ? `<div class="st-chips"><span>아직 대조하지 않은 요구사항</span>${names(added)}</div>` : ''}${old.length ? `<span>요건 대조 ${old.length}건은 지금 요구사항에 없는 문장입니다.</span>` : ''}
    <div class="row-actions">${screen || added.length || changed.length ? `<button type="button" class="button small secondary" data-a="sketch-accept" data-v="${esc(item.id)}">확인했고 그림은 그대로 둠</button>` : ''}</div></div>`;
}
function partTable(item, editable) {
  const { drawing, drawn } = item, numbers = partNumbers(drawing), names = new Map(drawing.states.map(state => [state.id, state.name]));
  const listed = ids => ids.map(id => `‘${names.get(id)}’`).join(', ');
  // Whichever names fewer states: where it is shown, or where it is not.
  const shownIn = ids => ids.length * 2 > drawing.states.length ? `${listed(drawing.states.map(state => state.id).filter(id => !ids.includes(id)))}에서는 보이지 않습니다.` : `${listed(ids)}에서만 보입니다.`;
  const rows = drawing.areas.map((area, index) => {
    const parts = drawing.parts.filter(part => part.area === area.id), title = area.name || AREA_TYPES[area.type];
    return `<tr class="dw-area-row"><th scope="rowgroup" colspan="4"><span class="st-spread"><span>${esc(title)} <span class="muted st-small">${title === AREA_TYPES[area.type] ? '' : esc(AREA_TYPES[area.type])}${area.side ? ' · 앞 영역의 오른쪽' : ''}${area.in.length ? ` · ${esc(shownIn(area.in))}` : ''}</span></span>
        ${editable ? `<span class="row-actions">${small('part-add', area.id, '요소 추가', `${title}에 요소 추가`)}${small('area-edit', area.id, '고치기', `${title} 영역 고치기`)}${small('area-up', area.id, '↑', `${title} 영역 위로`, index ? '' : 'disabled')}${small('area-down', area.id, '↓', `${title} 영역 아래로`, index < drawing.areas.length - 1 ? '' : 'disabled')}${small('area-remove', area.id, '지우기', `${title} 영역 지우기`)}</span>` : ''}</span></th></tr>${parts.map((part, at) => `<tr${sketch.parts.includes(part.id) ? ' aria-current="true"' : ''}><td><button type="button" class="dw-no${part.basis === 'guess' ? ' dw-guess' : ''}" data-a="part-pick" data-v="${part.id}" aria-label="${numbers.get(part.id)}번 ${esc(part.name)} 그림에서 보기">${numbers.get(part.id)}</button></td>
        <td><strong>${esc(part.name)}</strong><span class="muted st-small dw-line">${esc(PART_TYPES[part.type])}${part.need ? ' · 필수' : ''}</span></td>
        <td>${esc(part.act) || '<span class="muted">-</span>'}${part.in.length && part.in.join() !== area.in.join() ? `<span class="muted st-small dw-line">${esc(shownIn(part.in))}</span>` : ''}${part.off.length ? `<span class="muted st-small dw-line">${esc(listed(part.off))}에서는 고치거나 누를 수 없습니다.</span>` : ''}
          <span class="muted st-small dw-line">${part.basis === 'guess' ? '문서에 없음: ' : '근거: '}${esc(part.why || (part.basis === 'guess' ? '정해 둔 요소입니다.' : ''))}${part.at.length ? ` (${esc(part.at.map(at => drawn.cited[at]).join(' · '))})` : ''}</span></td>
        <td>${editable ? `<span class="row-actions">${small('part-edit', part.id, '고치기', `${part.name} 고치기`)}${small('part-up', part.id, '↑', `${part.name} 위로`, at ? '' : 'disabled')}${small('part-down', part.id, '↓', `${part.name} 아래로`, at < parts.length - 1 ? '' : 'disabled')}${small('part-remove', part.id, '지우기', `${part.name} 지우기`)}</span>` : ''}</td></tr>`).join('')}`;
  }).join('');
  return `<details data-notes="parts" ${unfolded.has('parts') ? 'open' : ''}><summary><strong>화면 요소 ${drawing.parts.length}개</strong> <span class="st-small">고치면 그림과 요건 대조가 바로 바뀝니다.</span></summary>
    <div class="table-wrap"><table class="dw-parts"><thead><tr><th scope="col">번호</th><th scope="col">요소</th><th scope="col">동작과 근거</th><th scope="col">고치기</th></tr></thead><tbody>${rows}</tbody></table></div>
    ${editable ? `<div class="row-actions">${small('area-add', item.id, '영역 추가', '영역 추가')}${small('states-edit', item.id, '상황 고치기', '상황 고치기')}${small('place-edit', item.id, '메뉴 경로 고치기', '메뉴 경로 고치기')}</div>` : ''}</details>`;
}
/** Every statement of the related requirements: what was found, and the ones the comparison said have nothing to do with this screen. */
function checkList(item, editable) {
  const { drawing, drawn } = item, count = tally(drawing), numbers = partNumbers(drawing), byId = new Map(drawing.parts.map(part => [part.id, part])), names = new Map(drawing.states.map(state => [state.id, state.name])), old = new Set(drawn.old);
  // What another screen or the server has to do is counted and one press away; what a person has to look at comes first.
  const order = Object.keys(RESULTS), aside = ['other', 'outside'], shown = drawing.checks.filter(check => sketch.result ? verdict(check) === sketch.result : !aside.includes(verdict(check))).sort((left, right) => order.indexOf(verdict(left)) - order.indexOf(verdict(right))), groups = new Map();
  for (const check of shown) { if (!groups.has(check.r)) groups.set(check.r, []); groups.get(check.r).push(check); }
  const compared = drawing.seen.map(entry => itemOf(entry.i)).filter(entry => entry && entry.status !== 'retired'), listed = new Set(drawing.checks.map(check => `${check.r}\n${check.text}`));
  const rest = compared.map(requirement => [requirement, requirementLines(requirement).filter(text => !listed.has(`${requirement.id}\n${text}`))]).filter(([, lines]) => lines.length), restCount = rest.reduce((sum, [, lines]) => sum + lines.length, 0);
  const line = check => {
    const kind = verdict(check), issue = check.q ? view.issues.find(entry => entry.id === check.q) : null, picked = sketch.check === check.id;
    return `<li${picked ? ' aria-current="true"' : ''}><button type="button" class="dw-check" data-a="check-pick" data-v="${check.id}" aria-pressed="${picked}"><span class="dw-verdict dw-${kind}">${RESULTS[kind]}</span><span>${esc(check.text)}
        ${check.parts.length ? `<span class="dw-marks">${check.parts.map(id => `<span class="dw-no${byId.get(id).basis === 'guess' ? ' dw-guess' : ''}">${numbers.get(id)}</span>`).join('')}</span>` : ''}</span></button>
      ${check.lost ? `<span class="st-small st-missing">지운 요소: ${esc(check.lost.join(', '))}</span>` : ''}${check.note ? `<span class="st-small muted">${esc(check.note)}</span>` : ''}${check.state ? `<span class="st-small muted">‘${esc(names.get(check.state))}’ 상황에서 보입니다.</span>` : ''}${check.by ? '<span class="st-small muted">사람이 판정했습니다.</span>' : ''}${old.has(check.id) ? '<span class="st-small st-missing">지금 요구사항에는 없는 문장입니다.</span>' : ''}
      ${issue && !issue.open ? `<span class="st-small">답변: ${esc(issue.resolution)}</span>` : ''}
      ${picked && editable ? `<span class="row-actions">${issue?.open ? `<button type="button" class="button small secondary" data-a="issue-answer" data-v="${esc(issue.id)}">질문에 답하기</button>` : ''}${small('check-edit', check.id, '판정 고치기', '이 문장의 판정 고치기')}${small('check-remove', check.id, '대조에서 빼기', '이 문장을 대조에서 빼기')}</span>` : ''}</li>`;
  };
  return `<section class="dw-checks" aria-label="요건 대조"><div><h3>요건 대조 ${drawing.checks.length}건</h3><span class="muted st-small">문장을 누르면 그림에서 해당하는 곳이 표시됩니다.${!sketch.result && aside.some(key => count[key]) ? ` ${aside.filter(key => count[key]).map(key => `‘${RESULTS[key]}’`).join('과 ')}은 아래 단추를 눌러 봅니다.` : ''}</span></div>
    <div class="st-chips" role="group" aria-label="판정">${Object.entries(RESULTS).filter(([key]) => key === 'missing' || count[key]).map(([key, name]) => `<button type="button" class="st-chip" data-a="check-result" data-v="${key}" aria-pressed="${sketch.result === key}">${name} ${count[key]}</button>`).join('')}</div>
    <div class="dw-found" data-keep-scroll="checks-${esc(item.id)}">${[...groups].map(([id, checks]) => { const requirement = itemOf(id); return `<h4>${requirement ? `<button type="button" class="text-button" data-a="go-requirement" data-v="${esc(id)}">${esc(`${label(requirement)} ${requirement.name}`)}</button>` : esc(id)}</h4><ul>${checks.map(line).join('')}</ul>`; }).join('') || `<div class="empty">${drawing.checks.length ? '조건에 맞는 문장이 없습니다.' : '아직 대조한 문장이 없습니다. ‘요건 다시 대조’를 눌러 주세요.'}</div>`}
      ${drawing.cut?.length ? `<div class="st-note st-warn"><strong>판정을 다 담지 못한 요구사항 ${drawing.cut.length}건</strong><span>화면 하나에 담을 수 있는 판정 300건이 차서 일부 문장이 빠졌습니다. 관계없는 요구사항의 연결을 풀거나 화면을 나눈 뒤 다시 대조해 주세요.</span><div class="st-chips">${drawing.cut.map(itemOf).filter(Boolean).map(entry => itemButton(entry, 'go-requirement')).join('')}</div></div>` : ''}
      ${drawing.far?.length ? `<details data-notes="far" ${unfolded.has('far') ? 'open' : ''}><summary class="st-small">대조하지 않은 요구사항 ${drawing.far.length}건</summary><p class="st-small muted">같은 문서 조각에서 나왔지만 이 화면과 내용이 멀어 대조하지 않았습니다. 화면의 ‘수정’에서 직접 연결하면 다음 대조에 들어갑니다.</p><div class="st-chips">${drawing.far.map(itemOf).filter(Boolean).map(entry => itemButton(entry, 'go-requirement')).join('')}</div></details>` : ''}
      ${restCount ? `<details data-notes="rest" ${unfolded.has('rest') ? 'open' : ''}><summary class="st-small">이 화면과 관계없다고 본 문장 ${restCount}개</summary>${rest.map(([requirement, lines]) => `<h4>${esc(`${label(requirement)} ${requirement.name}`)}</h4><ul>${lines.map(text => `<li><span class="st-small">${esc(text)}</span>${editable ? `<span class="row-actions"><button type="button" class="button small ghost" data-a="check-add" data-v="${esc(requirement.id)}" data-text="${esc(text)}">대조에 넣기</button></span>` : ''}</li>`).join('')}</ul>`).join('')}</details>` : ''}</div></section>`;
}
/** Sends a changed copy of the layout. The server decides what it does to the comparison. */
async function saveLayout(item, change, message, send = act) {
  const { code, path, states, areas, parts } = structuredClone(item.drawing), layout = { code, path, states, areas, parts };
  change(layout);
  return send('studio.drawing.save', { itemId: item.id, rev: item.rev, layout }, message);
}
const options = (entries, current) => Object.entries(entries).map(([value, name]) => `<option value="${esc(value)}" ${value === current ? 'selected' : ''}>${esc(name)}</option>`).join('');
/** A group of checkboxes: which of some named entries apply. */
const choices = (name, title, entries, chosen, help) => entries.length ? `<fieldset class="field"><legend class="field-label">${esc(title)}</legend>${entries.map(([id, text]) => `<label class="checkbox-field"><input type="checkbox" name="${name}" value="${esc(id)}" ${chosen.includes(id) ? 'checked' : ''}><span>${esc(text)}</span></label>`).join('')}<small>${esc(help)}</small></fieldset>` : '';
const stateChoices = (drawing, name, title, chosen, help) => choices(name, title, drawing.states.map(state => [state.id, state.name]), chosen, help);
function partDialog(item, part, areaId) {
  const { drawing } = item, value = part ?? { area: areaId, name: '', type: 'text', need: 0, samples: [], act: '', basis: 'guess', why: '', at: [], in: [], off: [] };
  openDialog(part ? '화면 요소 고치기' : '화면 요소 추가', `${field('name', '이름', `<input type="text" name="name" maxlength="80" value="${esc(value.name)}" required>`)}
    <div class="fields-row">${field('type', '유형', `<select name="type">${options(PART_TYPES, value.type)}</select>`)}${field('area', '영역', `<select name="area">${options(Object.fromEntries(drawing.areas.map((area, index) => [area.id, `${index + 1}. ${area.name || AREA_TYPES[area.type]}`])), value.area)}</select>`)}</div>
    ${checkbox('need', '반드시 입력해야 하는 칸입니다.', Boolean(value.need))}
    ${field('samples', '그림에 보일 예시 값', `<textarea name="samples" rows="3">${esc(value.samples.join('\n'))}</textarea>`, '한 줄에 하나씩 6줄까지 적습니다. 표의 열은 줄마다 한 행이며, 빈 줄은 그 행에 값이 없다는 뜻입니다. 실제 사람·회사 이름은 쓰지 마세요.')}
    ${field('act', '동작', `<textarea name="act" rows="2" maxlength="400">${esc(value.act)}</textarea>`, '누르거나 고르면 일어나는 일입니다.')}
    ${field('basis', '근거', `<select name="basis">${options({ doc: '문서나 요구사항에 있음', guess: '문서에 없어 정해 둠' }, value.basis)}</select>`)}${field('why', '근거 설명', `<input type="text" name="why" maxlength="300" value="${esc(value.why)}">`)}
    ${stateChoices(drawing, 'in', '보이는 상황', value.in, '하나도 고르지 않으면 늘 보입니다.')}${stateChoices(drawing, 'off', '고치거나 누를 수 없는 상황', value.off, '보이지만 막아 두는 상황입니다.')}`, { onSubmit: async data => {
      const samples = String(data.get('samples') ?? '').replace(/\r/g, '').split('\n').map(line => line.trim());
      while (samples.length && !samples.at(-1)) samples.pop();
      const next = { ...value, name: String(data.get('name')).trim(), type: data.get('type'), area: data.get('area'), need: data.has('need') ? 1 : 0, samples, act: String(data.get('act')), basis: data.get('basis'), why: String(data.get('why')), in: data.getAll('in'), off: data.getAll('off') };
      if (!next.name) throw new Error('이름을 입력해 주세요.');
      await saveLayout(item, layout => {
        const at = part ? layout.parts.findIndex(entry => entry.id === part.id) : -1;
        // A part that is new or moved to another area goes to the end of that area.
        if (at >= 0 && next.area === part.area) layout.parts[at] = next; else { if (at >= 0) layout.parts.splice(at, 1); layout.parts.push(next); }
      }, '저장했습니다.', submitAction);
    } });
}
function areaDialog(item, area) {
  const value = area ?? { name: '', type: 'form', side: 0, in: [] };
  openDialog(area ? '영역 고치기' : '영역 추가', `${field('name', '제목', `<input type="text" name="name" maxlength="80" value="${esc(value.name)}">`, '화면에 제목을 두지 않으려면 비워 둡니다.')}${field('type', '유형', `<select name="type">${options(AREA_TYPES, value.type)}</select>`)}
    ${checkbox('side', '바로 앞 영역의 오른쪽에 둡니다.', Boolean(value.side))}${stateChoices(item.drawing, 'in', '보이는 상황', value.in, '하나도 고르지 않으면 늘 보입니다.')}`, { onSubmit: async data => {
      const next = { ...value, name: String(data.get('name')).trim(), type: data.get('type'), side: data.has('side') ? 1 : 0, in: data.getAll('in') };
      await saveLayout(item, layout => { if (area) layout.areas[layout.areas.findIndex(entry => entry.id === area.id)] = next; else layout.areas.push(next); }, '저장했습니다.', submitAction);
    } });
}
function statesDialog(item) {
  const { states } = item.drawing;
  openDialog('상황 고치기', `<p class="st-small">같은 화면이 다르게 보이는 상황입니다. 이름을 비우면 그 상황을 지웁니다. 지운 상황에서만 보이던 요소는 늘 보이게 되니 함께 확인해 주세요.</p>${[...states, ...Array.from({ length: Math.min(2, 10 - states.length) }, () => ({ id: '', name: '' }))].map((state, index) => field(`state${index}`, state.id ? `상황 ${index + 1}` : '새 상황', `<input type="text" name="state${index}" maxlength="80" value="${esc(state.name)}">`)).join('')}`, { onSubmit: async data => {
    const named = [...states, {}, {}].map((state, index) => ({ ...state, name: String(data.get(`state${index}`) ?? '').trim() })).filter(state => state.name);
    await saveLayout(item, layout => { layout.states = named; }, '저장했습니다.', submitAction);
  } });
}
function checkDialog(item, check) {
  const { drawing } = item, numbers = partNumbers(drawing);
  openDialog(check.id ? '판정 고치기' : '대조에 넣기', `<p>${esc(check.text)}</p>${field('result', '판정', `<select name="result">${options(Object.fromEntries(Object.entries(RESULTS).filter(([key]) => key !== 'open')), check.id ? verdict(check) : 'missing')}</select>`)}
    ${choices('parts', '이 내용이 보이는 요소', drawing.parts.map(part => [part.id, `${numbers.get(part.id)}. ${part.name}`]), check.parts, '‘반영’이면 하나 이상 고릅니다.')}${field('note', '비고', `<input type="text" name="note" maxlength="400" value="${esc(check.note ?? '')}">`, '‘확인 필요’로 두면 여기 적은 말이 질문으로 올라가고, 답할 때까지 화면을 확정할 수 없습니다.')}`, { onSubmit: async data => {
      await submitAction('studio.drawing.check', { itemId: item.id, rev: item.rev, ...(check.id ? { id: check.id } : { r: check.r, text: check.text }), result: data.get('result'), parts: data.getAll('parts'), note: String(data.get('note')) }, '판정을 기록했습니다. 다시 대조해도 이 판정은 바뀌지 않습니다.');
    } });
}
function drawDialog(item, redraw) {
  const { drawing } = item, mine = drawing?.checks.filter(check => check.by).length ?? 0;
  const lines = redraw ? ['근거 문서와 이어진 요구사항·산출물을 읽고 화면 그림을 만듭니다.', '그다음 직접 연결한 요구사항과 내용이 가까운 요구사항(보통 모두 합쳐 16건)의 문장이 그림에 반영됐는지 하나씩 대조합니다. 문서만으로 정할 수 없는 것은 질문으로 올립니다.', '문서에 없는 요소는 점선 번호로 구분합니다.'] : ['직접 연결한 요구사항과 내용이 가까운 요구사항(보통 모두 합쳐 16건)의 문장을 지금 그림과 다시 대조합니다. 그림은 바뀌지 않습니다.', `사람이 고친 판정${mine ? ` ${mine}건` : ''}은 그대로 둡니다.`];
  openDialog(!redraw ? '요건 다시 대조' : drawing ? '화면 다시 그리기' : '화면 그리기', `<p><strong>${esc(item.name)}</strong></p><ul class="st-list">${lines.map(line => `<li>${esc(line)}</li>`).join('')}</ul>
    ${redraw && drawing ? `<p class="st-missing">지금 그림과 요건 대조는 새로 그린 것으로 바뀌고 되돌릴 수 없습니다.${drawing.edited || mine ? ' 직접 고친 내용도 없어집니다.' : ''}</p>` : ''}
    ${redraw ? field('wish', '그릴 때 지킬 점(선택)', '<textarea name="wish" rows="2" maxlength="1000"></textarea>', '예: 목록을 먼저 보이고 상세는 오른쪽에 둔다.') : ''}${consentFields()}`, { submit: '시작', onSubmit: async data => submitAction('studio.draw', { itemId: item.id, rev: item.rev, redraw, wish: String(data.get('wish') ?? ''), ...consentOf(data) }) });
}
/** Swaps an entry with its neighbour in a list. */
const swap = (list, at, to) => { [list[at], list[to]] = [list[to], list[at]]; };
async function handleSketch(action, value, shown) {
  const item = itemOf(selected.item), drawing = item?.drawing;
  if (!drawing) return;
  const part = drawing.parts.find(entry => entry.id === value), area = drawing.areas.find(entry => entry.id === value), check = drawing.checks.find(entry => entry.id === value);
  switch (action) {
    case 'sketch-wide': sketch.wide = !sketch.wide; if (sketch.wide) unfolded.add('parts'); render(); if (sketch.wide) scrollTo(0, 0); break;
    case 'sketch-state': sketch.state = value; render(); break;
    case 'sketch-accept': await act('studio.drawing.accept', { itemId: item.id, rev: item.rev }, '확인했다고 기록했습니다.'); break;
    case 'sketch-remove': openDialog('그림 지우기', `<p>‘${esc(item.name)}’의 그림과 요건 대조를 지웁니다. 되돌릴 수 없습니다. 문서에서 뽑은 글 내용은 그대로 있습니다.</p>`, { submit: '지우기', onSubmit: async () => { await submitAction('studio.drawing.remove', { itemId: item.id, rev: item.rev }, '그림을 지웠습니다.'); } }); break;
    case 'part-pick': { const same = sketch.check === null && sketch.parts.length === 1 && sketch.parts[0] === value; Object.assign(sketch, { check: null, parts: same ? [] : [value] }); sketch.state = stateShowing(drawing, sketch.parts, sketch.state); render(); break; }
    case 'check-pick': { const same = sketch.check === value; Object.assign(sketch, same ? { check: null, parts: [] } : { check: value, parts: check.parts }); if (!same) sketch.state = check.state ?? stateShowing(drawing, check.parts, sketch.state); render(); break; }
    case 'check-result': sketch.result = sketch.result === value ? '' : value; render(); break;
    case 'check-edit': checkDialog(item, check); break;
    case 'check-add': checkDialog(item, { r: value, text: shown.text, parts: [] }); break;
    case 'check-remove': await act('studio.drawing.uncheck', { itemId: item.id, rev: item.rev, id: value }, '대조에서 뺐습니다. ‘관계없다고 본 문장’에서 다시 넣을 수 있습니다.'); break;
    case 'part-add': partDialog(item, null, value); break;
    case 'part-edit': partDialog(item, part); break;
    case 'part-remove': { const count = drawing.checks.filter(entry => entry.parts.includes(value) && verdict(entry) === 'shown').length;
      openDialog('요소 지우기', `<p>‘${esc(part.name)}’을(를) 그림에서 지웁니다. 되돌릴 수 없습니다.</p>${count ? `<p class="st-missing">이 요소로 보이던 요건 ${count}건이 ‘빠짐’이 됩니다.</p>` : ''}`, { submit: '지우기', onSubmit: async () => { await saveLayout(item, layout => { layout.parts = layout.parts.filter(entry => entry.id !== value); }, `‘${part.name}’을(를) 지웠습니다.`, submitAction); } }); break; }
    case 'part-up': case 'part-down': { const at = drawing.parts.indexOf(part); await saveLayout(item, layout => swap(layout.parts, at, at + (action === 'part-up' ? -1 : 1))); break; }
    case 'area-add': areaDialog(item, null); break;
    case 'area-edit': areaDialog(item, area); break;
    case 'area-up': case 'area-down': { const at = drawing.areas.indexOf(area); await saveLayout(item, layout => swap(layout.areas, at, at + (action === 'area-up' ? -1 : 1))); break; }
    case 'area-remove': { const inside = drawing.parts.filter(entry => entry.area === value);
      const remove = send => saveLayout(item, layout => { layout.areas = layout.areas.filter(entry => entry.id !== value); layout.parts = layout.parts.filter(entry => entry.area !== value); }, '영역을 지웠습니다.', send);
      if (!inside.length) await remove(); else openDialog('영역 지우기', `<p>‘${esc(area.name || AREA_TYPES[area.type])}’ 영역과 그 안의 요소 ${inside.length}개를 지웁니다.</p><ul class="st-list">${inside.map(entry => `<li>${esc(entry.name)}</li>`).join('')}</ul>`, { submit: '지우기', onSubmit: async () => { await remove(submitAction); } }); break; }
    case 'states-edit': statesDialog(item); break;
    case 'place-edit': openDialog('메뉴 경로 고치기', `${field('path', '메뉴 경로', `<input type="text" name="path" maxlength="160" value="${esc(drawing.path)}">`)}`, { onSubmit: async data => { await saveLayout(item, layout => { layout.path = String(data.get('path')); }, '저장했습니다.', submitAction); } }); break;
    default: break;
  }
}

/* ---------- stage: work ---------- */
const WORK_STATES = [['todo', '대기'], ['doing', '진행'], ['done', '완료']];
const workState = work => badge(WORK_STATES.find(([id]) => id === work.state)[1], { todo: 'outline', doing: 'blue', done: 'green' }[work.state]);
const GATE_STATES = { pass: ['통과', 'green'], lack: ['부족', 'amber'], none: ['해당 없음', 'outline'] };
const designOf = id => view.designs.find(design => design.id === id), workOf = id => view.work.find(work => work.id === id);
const workName = id => { const work = workOf(id); return work ? `${work.number} ${work.title}` : id; };
// The check of a whole business is made for its process, so a piece of work is told apart from a design by a mark before its id.
const WORK = 'w:', chosenWork = () => selected.work?.startsWith(WORK) ? workOf(selected.work.slice(WORK.length)) : null;
const checkBadge = design => design.ok ? badge('점검 통과', 'green') : badge(`${view.catalog.checks.length}개 중 ${design.passed}개 통과`, 'amber');
const processName = item => [official(item), item.name].filter(Boolean).join(' ');
/** Each piece of business with its check, and under it the work it became. Work several share stands under the first of them, and work begun for a design it is no longer part of at the end. */
function workGroups() {
  const { status } = workFilter, asked = squeeze(workFilter.query), has = values => squeeze(values.join('\n')).includes(asked), states = WORK_STATES.map(([id]) => id);
  const found = (own, named) => own.filter(work => (!states.includes(status) || work.state === status) && (named || has([work.id, work.number, work.title, work.round, work.owner, ...work.accept.flatMap(row => [row.no, row.given, row.act, row.shown, row.covers])])));
  const groups = view.designs.flatMap(design => {
    const item = itemOf(design.id), named = has([design.id, processName(item)]), works = found(view.work.filter(work => work.designs[0] === design.id), named);
    const fits = status === 'ok' ? design.ok : status === 'lack' ? !design.ok : status === 'all';
    return (fits && (named || works.length)) || (states.includes(status) && works.length) ? [{ design, item, works }] : [];
  });
  return { groups, left: ['ok', 'lack'].includes(status) ? [] : found(view.work.filter(work => !work.designs.length), false) };
}
/** Whether each business is designed well enough to be built, and the work that follows. Only the round, the person and the state of a piece of work are entered here. */
function viewWork() {
  const { designs, work: works, catalog } = view, ok = designs.filter(design => design.ok).length, confirmed = requirements().filter(item => item.status === 'confirmed'), missing = ['process-def', 'screen-def'].filter(id => !view.enabled.includes(id));
  const quality = confirmed.filter(item => catalog.quality.includes(item.fields.category)), outside = confirmed.filter(item => !catalog.quality.includes(item.fields.category) && !catalog.development.includes(item.fields.category));
  const kept = (key, name, list) => list.length ? `<details class="st-small" data-notes="work:${key}" ${unfolded.has(`work:${key}`) ? 'open' : ''}><summary>${name} ${list.length}건</summary><div class="st-chips">${list.map(item => itemButton(item, 'go-requirement')).join('')}</div></details>` : '';
  const head = `<section class="panel panel-body st-stack"><div class="st-spread"><div><h2>설계 완료 점검과 개발 작업</h2><small>업무(프로세스)마다 설계가 다 되었는지 ${catalog.checks.length}개 항목으로 점검합니다. 모두 통과하면 화면마다 개발 작업이 생기고, 하나라도 부족하면 만들지 않습니다. 내용은 요구사항과 산출물에서만 고칩니다.</small></div>${designs.length ? '<button type="button" class="button small secondary" data-a="document" data-v="work">개발 작업 목록</button>' : ''}</div>
    ${missing.length ? `<div class="st-note st-accent"><span>${missing.map(id => typeOf(id).name).join('와 ')}를 작성해야 점검할 수 있습니다.</span><div class="row-actions">${missing.map(id => `<button type="button" class="button small secondary" data-a="enable" data-v="${id}">${esc(typeOf(id).name)} 켜기</button>`).join('')}</div></div>` : ''}
    <p class="st-small muted">에픽·스토리로 관리하는 사업이라면 업무가 에픽, 작업이 스토리, 완료 조건이 인수조건입니다.</p><div class="st-folds">${kept('quality', '모든 작업에 적용하는 품질 기준', quality)}${kept('outside', '개발 범위 밖(사업 관리·지원) 요구사항', outside)}</div>${handoffQueue()}
    ${view.oldStories ? `<p class="st-small muted">예전에 AI로 쓴 스토리 ${view.oldStories}건은 작업공간에 그대로 보관되어 있습니다. 이 화면에서는 쓰지 않습니다.</p>` : ''}</section>`;
  if (!designs.length && !works.length) return `${head}${missing.length ? '' : '<section class="panel panel-body"><div class="empty"><span>점검할 업무가 없습니다. 프로세스정의서에 업무를 하나씩 적으면 여기에서 점검합니다.</span><div class="row-actions"><button type="button" class="button small secondary" data-a="select-type" data-v="process-def">프로세스정의서로 가기</button></div></div></section>'}`;
  const { groups, left } = workGroups(), chosen = chosenWork();
  if (!chosen && !designOf(selected.work)) selected.work = groups[0]?.design.id ?? null;
  const counts = { all: designs.length, ok, lack: designs.length - ok, ...Object.fromEntries(WORK_STATES.map(([id]) => [id, works.filter(work => work.state === id).length])) };
  const chip = ([id, name]) => `<button type="button" class="st-chip" data-a="work-status" data-v="${id}" aria-pressed="${workFilter.status === id}">${name} ${counts[id]}</button>`;
  const workRow = work => `<button type="button" class="st-item" data-a="select-work" data-v="${WORK}${esc(work.id)}" aria-current="${chosen === work}"><span class="st-name st-deep-1"><span class="st-code">${esc(work.number)}</span> ${esc(work.title)}</span><span>${workState(work)}</span>
      <span class="st-meta st-deep-1">${work.ok ? '' : badge(work.designs.length ? '설계가 다시 열림' : '설계에서 빠짐', 'red')}<span class="muted st-small">완료 조건 ${work.accept.length}개</span>${[work.round, work.owner].filter(Boolean).map(text => `<span class="muted st-small">${esc(text)}</span>`).join('')}</span></button>`;
  const rows = groups.map(({ design, item, works: own }) => `<button type="button" class="st-item" data-a="select-work" data-v="${esc(design.id)}" aria-current="${selected.work === design.id}"><span class="st-name">${official(item) ? `<span class="st-code">${esc(official(item))}</span> ` : ''}${esc(item.name)}</span><span>${checkBadge(design)}</span></button>${own.map(workRow).join('')}`).concat(left.map(workRow)).join('');
  return `${head}<div class="st-split"><section class="panel panel-body st-stack st-list-pane"><div class="st-chips" role="group" aria-label="업무">${[['all', '모든 업무'], ['ok', '점검 통과'], ['lack', '부족']].map(chip).join('')}</div>${works.length ? `<div class="st-chips" role="group" aria-label="작업 상태"><span class="st-small muted">작업</span>${WORK_STATES.map(chip).join('')}</div>` : ''}
      <input type="search" id="work-query" class="search-input" placeholder="업무·작업 이름, 번호, 담당 검색" aria-label="업무와 작업 검색" value="${esc(workFilter.query)}">
      <div id="work-list" data-keep-scroll="work">${rows ? `<div class="st-items">${rows}</div>` : nothingFound('업무나 작업이', 'work', true)}</div></section>
    ${chosen ? workDetail(chosen) : designOf(selected.work) ? designDetail(designOf(selected.work)) : ''}</div>`;
}
const GAPS = 6;
/** What one check still lacks, each with a way to the place where it is put right. */
function gapList(design, check, gate) {
  // The name opens the record; what can be filled in on the spot has a button of its own.
  const line = gap => { const item = itemOf(gap.id), own = gap.id === design.id, open = text => `<button type="button" class="text-button" data-a="${item.kind === 'requirement' ? 'go-requirement' : 'go-item'}" data-v="${esc(gap.id)}" aria-label="${esc(item.name)} 열기">${esc(text)}</button>`, fix = gap.field && !view.readOnly;
    return `<li>${own ? '' : `${open([official(item) || (item.kind === 'requirement' ? label(item) : ''), item.name].filter(Boolean).join(' '))} — `}${esc(gap.text)}${fix ? ` <button type="button" class="text-button" data-a="gap" data-v="${esc(gap.id)}" data-field="${gap.field}" aria-label="${esc(`${item.name} ${fieldsOf(item.kind).find(spec => spec.key === gap.field)?.label ?? ''} 고치기`)}">고치기</button>` : own ? ` ${open('열기')}` : ''}</li>`; };
  const key = `gaps:${design.id}:${check.id}`, rest = gate.gaps.slice(GAPS);
  return `<ul class="st-list">${gate.gaps.slice(0, GAPS).map(line).join('')}</ul>${rest.length ? `<details data-notes="${esc(key)}" ${unfolded.has(key) ? 'open' : ''}><summary>나머지 ${rest.length}건</summary><ul class="st-list">${rest.map(line).join('')}</ul></details>` : ''}`;
}
function designDetail(design) {
  const item = itemOf(design.id), { checks, absent } = view.catalog, lacking = checks.length - design.passed, works = view.work.filter(work => work.designs.includes(design.id)), parted = [...(item.apart ?? [])].map(itemOf).filter(inWork), free = !view.readOnly;
  const row = (check, index) => { const gate = design.gates[index], [name, tone] = GATE_STATES[gate.state], none = absent[check.id], without = none && item.fields.absent?.includes(none);
    return `<li class="st-check"><span class="st-num">${index + 1}</span><div class="st-stack"><div class="st-row"><strong>${esc(check.name)}</strong>${badge(name, tone)}${none && free && (without || (gate.state === 'lack' && !gate.held)) ? `<button type="button" class="text-button" data-a="absent" data-v="${esc(design.id)}" data-none="${esc(none)}">${without ? '다시 점검하기' : '이 업무에는 해당 없음'}</button>` : ''}</div><span class="muted st-small">${esc(check.rule)}</span>${gate.gaps.length ? gapList(design, check, gate) : ''}</div></li>`; };
  const kinds = ['screen-def', 'batch-design', 'interface-def', 'interface-design', 'table-def', 'code-def', 'requirement'], scope = design.scope.map(itemOf);
  const chips = kinds.map(kind => { const own = scope.filter(other => other.kind === kind); return own.length ? `<div class="st-small"><span class="muted">${esc(kindName(kind))}</span> <span class="st-chips">${own.map(other => `<span class="st-tie"><button type="button" class="st-chip" data-a="${kind === 'requirement' ? 'go-requirement' : 'go-item'}" data-v="${esc(other.id)}">${esc([kind === 'requirement' ? label(other) : official(other), other.name].filter(Boolean).join(' '))}</button>${free ? `<button type="button" class="text-button" data-a="leave-out" data-v="${esc(other.id)}" data-design="${esc(design.id)}" aria-label="${esc(other.name)} 이 업무에서 빼기">빼기</button>` : ''}</span>`).join('')}</span></div>` : ''; }).join('');
  return `<section class="panel panel-body st-stack" data-record data-keep-scroll="work-${esc(design.id)}"><div class="st-spread"><div class="st-row"><span class="st-code">${esc(official(item) || item.id)}</span><h2>${esc(item.name)}</h2>${checkBadge(design)}</div><div class="row-actions"><button type="button" class="button small" data-a="document" data-v="design-${esc(design.id)}">업무 설계서</button><button type="button" class="button small secondary" data-a="go-item" data-v="${esc(design.id)}">프로세스 열기</button></div></div>
    <p>${design.ok ? `설계 완료 점검을 모두 통과했습니다. 이 업무의 개발 작업은 ${works.length}건입니다.` : `${lacking}개 항목이 부족합니다. 모두 채우면 이 업무의 개발 작업이 생깁니다.`}</p>
    ${works.length ? `<div><h3>개발 작업</h3><div class="st-chips">${works.map(work => `<button type="button" class="st-chip" data-a="select-work" data-v="${WORK}${esc(work.id)}">${esc(`${work.number} ${work.title}`)}</button>`).join('')}</div></div>` : ''}
    <h3>점검 결과</h3><ol class="st-checks">${checks.map(row).join('')}</ol>
    <h3>이 업무에 걸린 요구사항과 산출물</h3>${chips || '<p class="muted st-small">아직 연결된 것이 없습니다. 프로세스의 수정 창에서 연결하거나, 처리 절차의 단계마다 화면을 적어 주세요.</p>'}
    ${parted.length ? `<details class="st-small" data-notes="parted:${esc(design.id)}" ${unfolded.has(`parted:${design.id}`) ? 'open' : ''}><summary>이 업무에서 뺀 것 ${parted.length}건</summary><div class="st-chips">${parted.map(other => `<span class="st-tie">${itemButton(other, other.kind === 'requirement' ? 'go-requirement' : 'go-item')}${free ? `<button type="button" class="text-button" data-a="join" data-v="${esc(other.id)}" data-design="${esc(design.id)}" aria-label="${esc(other.name)} 다시 넣기">다시 넣기</button>` : ''}</span>`).join('')}</div></details>` : ''}</section>`;
}
function workDetail(work) {
  const unit = itemOf(work.id), needs = work.requirements.map(itemOf).filter(Boolean), services = unit.fields.services ?? [];
  return `<section class="panel panel-body st-stack" data-record data-keep-scroll="work-${WORK}${esc(work.id)}"><div class="st-spread"><div class="st-row"><span class="st-code">${esc(work.number)}</span><h2>${esc(work.title)}</h2></div><div class="row-actions">${view.readOnly ? '' : `<button type="button" class="button small secondary" data-a="work-edit" data-v="${esc(work.id)}">차수·담당·상태</button>`}${handoffButton('handoff', work.id, '개발 인계 확인')}${work.designs.length ? `<button type="button" class="button small" data-a="document" data-v="package-${esc(work.id)}">개발 패키지 보기</button>` : ''}</div></div>
    <p class="st-row">${workState(work)}${work.at ? `<span class="st-small muted">${esc(work.at)} 확인</span>` : ''}<span class="st-small">차수 ${esc(work.round || '미정')}</span><span class="st-small">담당 ${esc(work.owner || '미정')}</span></p>
    ${work.ok ? '' : work.designs.length ? '<div class="st-note st-bad"><strong>설계가 다시 열렸습니다</strong><span>작업을 시작한 뒤에 설계가 바뀌어 점검을 통과하지 못합니다. 업무의 점검 결과를 먼저 정리해 주세요.</span></div>' : '<div class="st-note st-bad"><strong>설계에서 빠졌습니다</strong><span>작업을 시작한 뒤에 이 작업이 업무의 설계에서 빠졌습니다. 필요한 작업이면 처리 절차에 다시 적고, 아니면 상태를 ‘대기’로 바꾸면 목록에서 없어집니다.</span></div>'}
    ${work.designs.length ? `<div><h3>업무</h3><div class="st-chips">${work.designs.map(id => `<button type="button" class="st-chip" data-a="select-work" data-v="${esc(id)}">${esc(processName(itemOf(id)))}</button>`).join('')}</div></div>` : ''}
    <div><h3>만드는 것</h3>${work.kind === 'process-def' ? '<p>새로 만드는 것은 없습니다. 화면을 모두 만든 뒤 처음부터 끝까지 이어서 확인합니다.</p>' : `<div class="st-chips">${itemButton(unit)}</div>${services.length ? `<p class="st-small">서버 처리 ${services.map(row => esc(row.name)).join(', ')}</p>` : ''}`}</div>
    <div><h3>완료 조건</h3><ol class="st-checks">${work.accept.map(row => `<li class="st-accept"><div class="st-row"><span class="st-code">${esc(row.no)}</span>${badge(row.kind, { 정상: 'green', 거부: 'red', 예외: 'amber' }[row.kind])}${row.covers ? `<span class="muted st-small">확인하는 것 ${esc(row.covers)}</span>` : ''}</div>
      <dl>${[['이런 상태에서', row.given], ['이렇게 하면', row.act], ['화면에 보이는 것', row.shown], ['저장되는 값', row.saved]].map(([name, text]) => `<dt>${name}</dt><dd>${esc(text)}</dd>`).join('')}</dl></li>`).join('')}</ol></div>
    <div><h3>요구사항</h3><div class="st-chips">${needs.map(item => itemButton(item, 'go-requirement')).join('') || '<span class="muted st-small">없음</span>'}</div></div></section>`;
}
function workDialog(id) {
  const work = workOf(id);
  if (!work) return;
  openDialog(`${work.number} ${work.title}`, `${field('round', '차수', `<input type="text" name="round" maxlength="60" value="${esc(work.round)}">`, '예: 1차, 스프린트 3')}${field('owner', '담당', `<input type="text" name="owner" maxlength="60" value="${esc(work.owner)}">`)}
    ${field('state', '상태', `<select name="state">${WORK_STATES.map(([value, name]) => `<option value="${value}" ${work.state === value ? 'selected' : ''}>${name}</option>`).join('')}</select>`, '완료로 바꾸면 오늘 날짜를 확인한 날짜로 적습니다. 개발 인계를 시작하거나 결과를 기록하면 상태가 함께 바뀝니다.')}`, { submit: '저장', onSubmit: async data => { await submitAction('studio.work.save', { id, ...Object.fromEntries(['round', 'owner', 'state'].map(name => [name, String(data.get(name) ?? '')])), before: { round: work.round, owner: work.owner, state: work.state, at: work.at } }, '저장했습니다.'); } });
}
/** Takes a record out of a business. Everything of that business it is tied to is parted from it, so the person is told what goes. */
function leaveOutDialog(id, designId) {
  const item = itemOf(id), design = designOf(designId), from = [designId, ...design.units].filter(other => other !== id && (other === designId || item.related.includes(other))), ties = from.map(itemOf).filter(other => item.related.includes(other.id));
  openDialog('이 업무에서 빼기', `<p>‘${esc(itemOf(designId).name)}’ 업무와 관계없는 것으로 기록합니다.</p><p><strong>${esc([official(item) || label(item), item.name].join(' '))}</strong></p>${ties.length ? `<p>아래와 이어진 연결도 함께 끊깁니다. 추적표와 다른 문서에서도 빠집니다.</p><ul class="st-list">${ties.map(other => `<li>${esc(`${kindName(other.kind)} ${[official(other), other.name].filter(Boolean).join(' ')}`)}</li>`).join('')}</ul>` : ''}<p class="muted">절차의 단계나 서버 처리에 이름이 적혀 있으면 거기에서 지워야 빠집니다. 나중에 다시 넣을 수 있습니다.</p>`, { submit: '빼기', onSubmit: async () => submitAction('studio.item.part', { id, from, rev: item.rev, apart: true }, '이 업무에서 뺐습니다.') });
}

/* ---------- render ---------- */
function render() {
  if (!view) return;
  const all = requirements().filter(item => item.status !== 'retired'), on = view.enabled, average = on.length ? Math.round(on.reduce((sum, id) => sum + typeScore(id), 0) / on.length) : 0;
  const stages = [['sources', '1. 자료함', `문서 ${view.sources.length}건 · 조각 ${view.sources.reduce((sum, source) => sum + source.clauses, 0)}개`],
    ['requirements', '2. 요구사항', `확정 ${all.filter(item => item.status === 'confirmed').length} / ${all.length}건 · 쟁점 ${undecided('requirements')}`],
    ['artifacts', '3. 분석·설계 산출물', `${on.length}종 작성 중 · 평균 ${average}%${undecided('artifacts') ? ` · 쟁점 ${undecided('artifacts')}` : ''}`], ['work', '4. 개발 작업', view.work.length ? `완료 ${view.work.filter(work => work.state === 'done').length} / ${view.work.length}건` : view.designs.length ? `설계 점검 통과 ${view.designs.filter(design => design.ok).length} / ${view.designs.length}건` : '점검할 업무가 없음']];
  const back = focusKeeper(), caret = document.activeElement?.type === 'search' ? document.activeElement.selectionStart : null;
  $('#project-name').textContent = view.project?.name || '프로젝트 이름 없음';
  $('#stages').innerHTML = stages.map(([id, name, sub]) => `<button type="button" class="st-stage" data-a="tab" data-v="${id}" aria-current="${tab === id}"><strong>${esc(name)}</strong><span>${esc(sub)}</span></button>`).join('');
  // The screen is redrawn on every choice, and every poll while work goes on. What a person scrolled stays where it was; a record chosen anew starts at its top.
  // A list out of sight for a while, as when a drawing has the page to itself, is found again where it was.
  for (const element of $('#main').querySelectorAll('[data-keep-scroll]')) scrolled.set(element.dataset.keepScroll, [element.scrollLeft, element.scrollTop]);
  $('.st-wrap').classList.toggle('st-page-wide', tab === 'artifacts' && drawnWide());
  $('#main').innerHTML = tab === 'sources' ? viewSources() : tab === 'requirements' ? viewRequirements() : tab === 'artifacts' ? viewArtifacts() : viewWork();
  // What is running is shown on every stage, not only where it was started.
  const job = lastJob()?.status === 'running' ? lastJob() : null, activity = $('#activity');
  activity.hidden = !uploading && !job;
  activity.innerHTML = uploading ? `<span class="dot"></span><span><strong>문서 등록 중</strong> · ${uploading.files.filter(file => ['done', 'failed'].includes(file.status)).length} / ${uploading.files.length}건 끝남 · ${esc(uploading.files[uploading.index].name)} · 경과 ${ticking(uploading.startedAt)}</span>${tab === 'sources' ? '' : '<button type="button" data-a="tab" data-v="sources">자료함에서 보기</button>'}`
    : job ? `<span class="dot"></span><span><strong>${esc(JOB_NAMES[job.kind])} 중</strong> · ${esc(job.stage)} ${job.done} / ${job.total} · 경과 ${ticking(job.startedAt)}</span>${tab === 'sources' ? '' : '<button type="button" data-a="tab" data-v="sources">자료함에서 보기</button>'}` : '';
  // Progress is announced from one lasting element and only when it changes, so a re-render does not repeat it.
  const spoken = uploading ? `문서 등록 ${uploading.files.filter(file => ['done', 'failed'].includes(file.status)).length} / ${uploading.files.length}건 끝남. ${uploading.files[uploading.index].name} ${uploading.files[uploading.index].note}`
    : job ? `${JOB_NAMES[job.kind]} ${job.stage} ${job.done} / ${job.total}` : lastJob() ? `${JOB_NAMES[lastJob().kind]} ${JOB_STATUS[lastJob().status]}` : '';
  if ($('#announce').textContent !== spoken) $('#announce').textContent = spoken;
  paint($('#main'));
  const kept = [...$('#main').querySelectorAll('[data-keep-scroll]')];
  for (const element of kept) element.scrollTo(...scrolled.get(element.dataset.keepScroll) ?? [0, 0]);
  for (const key of scrolled.keys()) if (/^(?:record|work|checks)-/.test(key) && !kept.some(element => element.dataset.keepScroll === key)) scrolled.delete(key);
  keepFocus(back);
  if (caret !== null && document.activeElement?.type === 'search') document.activeElement.setSelectionRange(caret, caret);
  const now = place();
  if (location.hash !== now) history[location.hash.startsWith('#at=') ? 'pushState' : 'replaceState'](null, '', now);
}
/** A record reached from elsewhere is brought into sight in its list, and then itself. */
function showInList(id) { [...document.querySelectorAll('.st-item[data-v]')].find(row => row.dataset.v === id)?.scrollIntoView({ block: 'nearest' }); document.querySelector('.st-split')?.scrollIntoView({ block: 'nearest' }); showRecord(); }
/** Where the list and the record stand one under the other, a record chosen in the list is brought into sight. */
function showRecord() { if (matchMedia('(max-width:900px),(max-height:559px)').matches) document.querySelector('[data-record]')?.scrollIntoView({ block: 'start' }); }
// The page's CSP has no inline styles, so widths are set through the CSSOM after each render.
function paint(root) { for (const bar of root.querySelectorAll('[data-w]')) bar.style.width = `${Math.max(0, Math.min(100, Number(bar.dataset.w)))}%`; }

/* ---------- dialogs ---------- */
function openDialog(title, body, { submit = '저장', onSubmit, wide = false, full = false } = {}) {
  const dialog = $('#dialog');
  if (!dialog.open) openDialog.back = focusKeeper();
  dialog.classList.toggle('st-wide', wide); dialog.classList.toggle('st-full', full);
  $('#dialog-content').innerHTML = `<form id="dialog-form" novalidate><div class="dialog-head"><h2 id="dialog-title">${esc(title)}</h2></div><div class="dialog-body"><div class="form-errors" role="alert" hidden></div>${body}</div>
    <div class="dialog-footer"><button type="button" class="button secondary" data-a="close">${onSubmit ? '취소' : '닫기'}</button>${onSubmit ? `<button type="submit" class="button">${esc(submit)}</button>` : ''}</div></form>`;
  const form = $('#dialog-form');
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!onSubmit) return;
    const button = form.querySelector('[type="submit"]'), errors = form.querySelector('.form-errors');
    button.disabled = true; errors.hidden = true;
    try { if (await onSubmit(new FormData(form), form) !== false) dialog.close(); }
    catch (error) { warn(form, error.message); }
    finally { button.disabled = false; }
  });
  paint(form);
  openDialog.written = onSubmit ? written(form) : null;
  if (!dialog.open) dialog.showModal();
}
/** Says in the dialog what is wrong, and brings it into sight: a long form is saved from its lower end. */
function warn(form, message) { const errors = form.querySelector('.form-errors'); errors.textContent = message; errors.hidden = false; errors.scrollIntoView?.({ block: 'nearest' }); }
/** What a person has typed or chosen in a form, to tell whether closing it would lose something. */
const written = form => JSON.stringify([...form.querySelectorAll('input:not([type="checkbox"],[type="file"],[type="search"]),textarea,select')].map(control => control.value).concat([...form.querySelectorAll('fieldset input[type="checkbox"]:checked')].map(box => `${box.name}=${box.value}`)));
/** Closes the dialog. With something typed and not saved, the first press says so and the second closes. */
function leaveDialog() {
  const form = $('#dialog-form'), now = openDialog.written === null || !form ? null : written(form);
  if (now === null || now === openDialog.written) { $('#dialog').close(); return; }
  openDialog.written = now;
  warn(form, '저장하지 않은 내용이 있습니다. 버리고 닫으려면 ‘취소’를 한 번 더 눌러 주세요.');
}
// The label names the control; help text is attached as a description so it is not read as part of the name.
const field = (name, title, control, help = '') => `<div class="field"><label class="field-label" for="fd-${name}">${esc(title)}</label>${control.replace(`name="${name}"`, `name="${name}" id="fd-${name}"${help ? ` aria-describedby="fh-${name}"` : ''}`)}${help ? `<small id="fh-${name}">${esc(help)}</small>` : ''}</div>`;
const checkbox = (name, text, checked = false) => `<label class="checkbox-field"><input type="checkbox" name="${name}" ${checked ? 'checked' : ''}><span>${esc(text)}</span></label>`;
const consentFields = () => `${checkbox('sensitivityAcknowledged', '문서 원문에 민감정보가 있을 수 있음을 알고 있으며, 이 비공개 작업공간에서 분석·보관합니다.')}${checkbox('consent', `분석에 필요한 문서 내용을 이 PC의 Claude CLI(${view.model})를 통해 모델 서비스로 보내는 데 동의합니다. 기관 자료의 반출 허용 여부는 제가 확인했습니다.`)}`;
function consentOf(data) {
  if (!data.has('sensitivityAcknowledged') || !data.has('consent')) throw new Error('민감정보 안내와 모델 서비스 전송 동의에 모두 표시해야 시작할 수 있습니다.');
  return { consent: true, model: view.model, sensitivityAcknowledged: true };
}
/** Post an action from a dialog; a failure is shown in the dialog and the input stays. */
async function submitAction(action, payload, message, revision = view.revision) {
  view = await post('/api/action', { revision, action, payload });
  render(); schedule(); if (message) toast(message);
}
/**
 * Answers or closes a question together with the questions shown with it. The request names them, so if the group
 * changed since the dialog opened nothing is closed; the screen then shows the group as it is now.
 */
async function decideQuestion(group, payload, message, revision = view.revision) {
  try { await submitAction('studio.issue', { ...payload, group: group.map(entry => entry.id) }, message, revision); }
  catch (error) {
    if (error.code !== 'STUDIO_GROUP_CHANGED') throw error;
    $('#dialog').close(); await reload(); toast(error.message);
    return false;
  }
}
function runDialog(action, title, lines, payload = {}) {
  openDialog(title, `<ul class="st-list">${lines.map(line => `<li>${esc(line)}</li>`).join('')}</ul>${consentFields()}<p class="muted">Claude CLI 연결은 오프라인 AI가 아닙니다. 진행 중에도 화면을 닫을 수 있으며, 중지하면 끝난 부분은 남습니다.</p>`,
    { submit: '시작', onSubmit: async data => { await submitAction(action, { ...payload, ...consentOf(data) }); if (action === 'studio.run') tab = 'sources'; render(); } });
}
function analyzeLines() {
  const lines = [];
  if (view.pending.classify) lines.push(`아직 분류하지 않은 조각 ${view.pending.classify}개를 묶음으로 나눠 분류하고 요구사항 후보를 뽑습니다.`);
  for (const [type, count] of Object.entries(view.pending.extract)) if (count) lines.push(`${typeOf(type).name}: 관련 조각 ${count}개에서 항목을 만듭니다.`);
  if (view.pending.merge) lines.push(`대조를 기다리는 후보 ${view.pending.merge}건을 기존 내용과 비교합니다.`);
  if (view.pending.questions) lines.push(`질문 ${view.pending.questions}건을 앞서 나온 질문과 견주어, 같은 것을 묻는 질문은 한 번만 답하도록 묶습니다.`);
  lines.push('이미 분석한 문서는 다시 읽지 않습니다. 확정된 내용은 바꾸지 않고 변경 제안으로 올립니다.');
  return lines;
}
/** A row of a table being edited: a box for each cell, or a choice where only certain values are meant. */
const editorCell = (spec, [key, name, extra], value) => extra?.options ? `<select data-cell="${key}" aria-label="${esc(`${spec.label} ${name}`)}"><option value="">선택</option>${extra.options.map(option => `<option ${option === value ? 'selected' : ''}>${esc(option)}</option>`).join('')}</select>` : `<textarea rows="1" data-cell="${key}" aria-label="${esc(`${spec.label} ${name}`)}">${esc(value)}</textarea>`;
const editorRow = (spec, row = {}) => `<tr>${spec.columns.map(column => `<td>${editorCell(spec, column, row[column[0]] ?? '')}</td>`).join('')}<td><span class="row-actions">${small('row-up', '', '↑', '이 행을 위로')}${small('row-remove', '', '지우기', '이 행 지우기')}</span></td></tr>`;
const rowEditor = (spec, value) => `<div class="field" role="group" aria-labelledby="fl-${spec.key}"><span class="field-label" id="fl-${spec.key}">${esc(spec.label)}${spec.required ? ' *' : ''}</span><div class="table-wrap"><table class="st-rows" data-rows="${spec.key}"><thead><tr>${spec.columns.map(([, name], at) => `<th scope="col">${esc(name)}${at ? '' : ' *'}</th>`).join('')}<th scope="col"><span class="sr-only">행 고치기</span></th></tr></thead><tbody>${(value.length ? value : [{}]).map(row => editorRow(spec, row)).join('')}</tbody></table></div>
    <div class="row-actions"><button type="button" class="button small secondary" data-a="row-add" data-v="${spec.key}" aria-label="${esc(spec.label)} 행 추가">행 추가</button></div><small>표 계산 프로그램에서 복사한 칸을 붙여 넣으면 여러 행에 나뉘어 들어갑니다.${spec.help ? ` ${esc(spec.help)}` : ''}</small></div>`;
/** The rows of a table as they stand in the form. A row that lacks its first cell would be dropped without a word, so it is refused. */
function rowsOf(form, spec) {
  const rows = [...form.querySelectorAll(`[data-rows="${spec.key}"] tbody tr`)].map(line => Object.fromEntries([...line.querySelectorAll('[data-cell]')].map(cell => [cell.dataset.cell, cell.value.trim()]))), [first, name] = spec.columns[0];
  const bare = rows.findIndex(row => !row[first] && Object.values(row).some(Boolean));
  if (bare >= 0) throw new Error(`‘${spec.label}’ ${bare + 1}번째 행의 ‘${name}’이 비어 있습니다. 채우거나 그 행을 지워 주세요.`);
  return rows.filter(row => row[first]);
}
/** Cells copied from a spreadsheet, spread from the cell they are pasted into. */
function pasteCells(cell, text) {
  const spec = editDialog.specs.find(entry => entry.key === cell.closest('[data-rows]').dataset.rows), body = cell.closest('tbody'), across = [...cell.closest('tr').querySelectorAll('[data-cell]')].indexOf(cell);
  let line = cell.closest('tr');
  for (const [at, values] of text.replace(/\r/g, '').replace(/\n$/, '').split('\n').map(row => row.split('\t')).entries()) {
    if (at) { if (!line.nextElementSibling) body.insertAdjacentHTML('beforeend', editorRow(spec)); line = line.nextElementSibling; }
    const cells = line.querySelectorAll('[data-cell]');
    values.forEach((value, index) => { if (cells[across + index]) cells[across + index].value = value.trim(); });
  }
}
/**
 * Picks some of many named entries: the chosen ones stand as ticked boxes and a search brings the others, so nothing
 * chosen is lost by a slip of the hand as in a list where every plain click clears the rest.
 */
function picker(name, title, entries, chosen, help) {
  picker.entries = entries;
  const box = ({ id, name: text }) => `<label class="checkbox-field"><input type="checkbox" name="${name}" value="${esc(id)}" checked><span>${esc(text)}</span></label>`;
  picker.box = box;
  return `<fieldset class="field"><legend class="field-label">${esc(title)}</legend><div id="picked">${entries.filter(entry => chosen.includes(entry.id)).map(box).join('')}</div>
    <input type="search" id="pick-query" placeholder="이름이나 번호로 찾아 더하기" aria-label="${esc(title)} 찾기"><ul class="st-files" id="pick-found" hidden></ul><small>${esc(help)}</small></fieldset>`;
}
function pickFrom(query) {
  const taken = new Set([...document.querySelectorAll('#picked input')].map(input => input.value)), asked = squeeze(query), found = asked ? picker.entries.filter(entry => !taken.has(entry.id) && squeeze(entry.name).includes(asked)) : [], list = $('#pick-found');
  list.hidden = !asked;
  list.innerHTML = found.slice(0, FOUND).map(entry => `<li><button type="button" class="text-button" data-a="pick" data-v="${esc(entry.id)}">${esc(entry.name)}</button></li>`).join('') + (found.length > FOUND ? `<li class="muted st-small">외 ${found.length - FOUND}건 — 더 적어 좁혀 주세요.</li>` : found.length ? '' : '<li class="muted st-small">찾는 말이 있는 항목이 없습니다.</li>');
}
/** Opens a record for editing. `at` names the field a person came to fill in, which is brought into sight. */
function editDialog(item, kind, at) {
  const specs = fieldsOf(kind), values = item?.fields ?? {}, noun = kind === 'requirement' ? '요구사항' : typeOf(kind).noun;
  editDialog.specs = specs;
  const control = spec => {
    const value = values[spec.key];
    if (spec.type === 'text' && spec.options) return `<select name="f-${spec.key}" ${spec.key === 'category' && item?.number ? 'disabled' : ''}><option value="">선택</option>${spec.options.map(option => `<option value="${esc(option)}" ${value === option ? 'selected' : ''}>${esc(spec.key === 'category' ? `${categoryName(option)} (${option})` : option)}</option>`).join('')}</select>`;
    return spec.type === 'text' ? `<textarea name="f-${spec.key}" rows="1">${esc(value ?? '')}</textarea>` : `<textarea name="f-${spec.key}" rows="2">${esc((value ?? []).join('\n'))}</textarea>`;
  };
  const help = spec => spec.help && spec.type !== 'rows' ? `${spec.type === 'list' ? '한 줄에 하나씩 적습니다. ' : ''}${spec.help}` : spec.key === 'refs' ? '고객 문서가 이 항목에 매긴 번호를 한 줄에 하나씩 적습니다. 예: REQ-F-001' : spec.type === 'list' ? '한 줄에 하나씩' : spec.key === 'category' && item?.number ? '고유번호를 받은 뒤에는 분류를 바꿀 수 없습니다.' : '';
  const others = view.items.filter(other => (inWork(other) || item?.links?.includes(other.id)) && other.id !== item?.id).map(other => ({ id: other.id, name: `[${kindName(other.kind)}] ${[other.kind === 'requirement' ? label(other) : official(other), other.name].filter(Boolean).join(' ')}` }));
  openDialog(item ? `${noun} 수정 — ${item.name}` : `${noun} 직접 추가`, `<p class="st-small">* 표시는 확정하려면 채워야 하는 칸입니다. 초안은 비워 두고 저장할 수 있습니다.</p>${field('name', kind === 'requirement' ? '요구사항 명칭' : `${noun} 이름`, `<input type="text" name="name" value="${esc(item?.name ?? '')}" required>`)}
    ${specs.map(spec => spec.type === 'rows' ? rowEditor(spec, values[spec.key] ?? []) : spec.type === 'list' && spec.options ? choices(`f-${spec.key}`, spec.label, spec.options.map(option => [option, option]), values[spec.key] ?? [], spec.help ?? '') : field(`f-${spec.key}`, `${spec.label}${spec.required ? ' *' : ''}`, control(spec), help(spec))).join('')}
    ${others.length ? picker('links', '직접 연결할 요구사항·항목', others, (item?.links ?? []).filter(id => !item.apart?.includes(id) && !itemOf(id)?.apart?.includes(item.id)), '문서가 표에서 번호로 이은 항목, 한 문장에 함께 나온 항목은 자동으로 연결됩니다. 그 밖의 연결만 고릅니다. 표시를 지우면 연결이 풀립니다.') : ''}`, { wide: true, onSubmit: async (data, form) => {
      const fields = {};
      for (const spec of specs) {
        if (spec.type === 'rows') { fields[spec.key] = rowsOf(form, spec); continue; }
        if (spec.type === 'list' && spec.options) { fields[spec.key] = data.getAll(`f-${spec.key}`); continue; }
        const raw = String(data.get(`f-${spec.key}`) ?? (spec.key === 'category' ? values.category ?? '' : ''));
        fields[spec.key] = spec.type === 'text' ? raw.trim() : raw.split('\n').map(line => line.trim()).filter(Boolean);
      }
      const payload = { name: String(data.get('name') ?? ''), fields, links: data.getAll('links') };
      await submitAction('studio.item.save', item ? { ...payload, id: item.id, rev: item.rev } : { ...payload, kind }, '저장했습니다.');
      if (!item) { const created = view.items.at(-1); if (kind === 'requirement') selected.requirement = created.id; else selected.item = created.id; render(); }
    } });
  const place = at && ($(`#dialog [data-rows="${at}"]`)?.closest('.field') ?? $(`#dialog [name="f-${at}"]`)?.closest('.field'));
  if (place) { place.scrollIntoView({ block: 'start' }); place.querySelector('textarea,input,select')?.focus({ preventScroll: true }); }
}
/** Registers a word a decision replaced, or edits one. What it finds is shown at once. */
function termDialog(term) {
  const capturedRevision = view.revision;
  openDialog(term ? '바뀐 말 고치기' : '바뀐 말 등록', `<p class="st-small">결정이 바뀌어 더는 맞지 않는 말을 적으면, 그 말이 남은 요구사항과 산출물 항목을 찾아 줍니다. 내용을 바꾸지는 않습니다. 띄어쓰기와 대소문자는 구분하지 않습니다.</p>
    ${field('old', '찾을 말(옛 이름·폐기한 화면 등)', `<input type="text" name="old" maxlength="60" value="${esc(term?.old ?? '')}" required>`, '흔한 낱말보다 그 결정에만 쓰인 말이 좋습니다. 예: 옛 시스템 이름, 폐기한 화면 이름')}
    ${field('now', '바뀐 말', `<input type="text" name="now" maxlength="120" value="${esc(term?.now ?? '')}">`, '폐기해서 더는 쓰지 않으면 비워 둡니다.')}
    ${field('note', '메모', `<input type="text" name="note" maxlength="400" value="${esc(term?.note ?? '')}">`, '결정한 날과 근거를 적어 두면 나중에 확인하기 쉽습니다.')}`, { onSubmit: async data => {
      const payload = Object.fromEntries(['old', 'now', 'note'].map(name => [name, String(data.get(name) ?? '')]));
      await submitAction('studio.term.save', term ? { ...payload, id: term.id } : payload, '', capturedRevision);
      const saved = term ? view.terms.find(entry => entry.id === term.id) : view.terms.at(-1);
      tab = 'requirements'; unfolded.add('terms').add(`t:${saved.id}`); render();
      toast(saved.uses.length ? `‘${saved.old}’이(가) 남은 항목 ${saved.uses.length}건을 찾았습니다.` : `‘${saved.old}’이(가) 남은 항목이 없습니다. 새 문서에서 나오면 알립니다.`);
    } });
}
const FORMATS = { word: 'Word', excel: 'Excel', text: 'Markdown' }, SAVES = { word: 'Word로 내려받기', excel: 'Excel로 내려받기', text: 'Markdown으로 내려받기' };
const PREVIEW_ROWS = 100;
const grid = (head, rows) => `<div class="table-wrap"><table>${head ? `<thead><tr>${head.map(name => `<th scope="col">${esc(name)}</th>`).join('')}</tr></thead>` : ''}<tbody>${rows.map(row => `<tr>${row.map(value => `<td>${esc(value).replace(/\n/g, '<br>')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
/** What a document will hold, close to how the file shows it. A long table shows its first rows until a person asks for `all` of it. */
function documentPreview(file, screens, all = false) {
  if (file.format === 'text') return `<pre class="data-preview st-document" id="document-text" tabindex="0" role="region" aria-label="문서 내용">${esc(file.content)}</pre>`;
  const more = sheet => !all && sheet.rows.length > PREVIEW_ROWS;
  const body = file.format === 'excel' ? file.sheets.map((sheet, at) => `<h3 data-part="${at}">${esc(sheet.name)} <small>${sheet.rows.length}행</small></h3>${grid(sheet.head, more(sheet) ? sheet.rows.slice(0, PREVIEW_ROWS) : sheet.rows)}${more(sheet) ? `<p><button type="button" class="button small secondary" data-a="document-rows">나머지 ${sheet.rows.length - PREVIEW_ROWS}행도 보기</button></p>` : ''}`).join('')
    : grid(null, file.front.facts) + file.blocks.map((block, at) => {
      if (block.heading) return `<h${block.heading + 2} data-part="${at}">${esc(block.text)}</h${block.heading + 2}>`;
      if (block.facts) return grid(null, block.pairs === 2 ? block.facts.flatMap((unused, index) => index % 2 ? [] : [[...block.facts[index], ...block.facts[index + 1] ?? ['', '']]]) : block.facts);
      if (block.head) return grid(block.head, block.rows);
      if (block.picture) return `<figure class="st-picture">${block.picture.svg}<figcaption>${esc(block.caption)}</figcaption></figure>`;
      if (block.screen) { const item = screens.get(block.screen.item); return item?.drawing ? `<figure class="st-picture">${sheetHtml(item.drawing, { name: item.name, state: block.screen.state })}<figcaption>${esc(block.caption)}</figcaption></figure>` : ''; }
      if (block.list) return `<ul class="st-list">${block.list.map(line => `<li>${esc(line)}</li>`).join('')}</ul>`;
      return `<p${block.note ? ' class="muted st-small"' : ''}>${esc(block.text)}</p>`;
    }).join('');
  return `<div class="st-preview ${file.format === 'excel' ? 'st-sheet' : 'st-paper'}" tabindex="0" role="region" aria-label="문서 내용">${body}</div>`;
}
/** The headings of a document to go to, when there are enough of them to get lost in. */
function documentParts(file) {
  const parts = file.format === 'excel' ? file.sheets.map((sheet, at) => [at, sheet.name]) : (file.blocks ?? []).flatMap((block, at) => block.heading <= 2 ? [[at, `${block.heading > 1 ? '　' : ''}${block.text}`]] : []);
  return parts.length > 2 ? `<select id="document-part" aria-label="차례에서 찾아가기"><option value="">차례에서 찾아가기</option>${parts.map(([at, name]) => `<option value="${at}">${esc(name)}</option>`).join('')}</select>` : '';
}
/**
 * A document and the screens it shows, both as they are in one and the same state of the workspace. The pictures of the
 * screens are drawn from what this page holds, so a page that could not be brought up to date shows no document.
 */
async function openedDocument(path) {
  for (let tries = 0; tries < 4; tries++) {
    const file = await request(path), shown = [...new Set((file.blocks ?? []).filter(block => block.screen).map(block => block.screen.item))];
    if (!shown.length) return { file, screens: new Map() };
    if (file.revision === view.revision) return { file, screens: new Map(shown.map(id => [id, structuredClone(itemOf(id))])) };
    await reload();
  }
  throw new Error('작업공간이 계속 바뀌고 있어 문서를 열지 못했습니다. 진행 중인 작업이 끝난 뒤 다시 열어 주세요.');
}
/** A development package and the history have one form; every other document, the design of a business included, has a review and a submission edition. */
async function documentDialog(id, submission = false) {
  let file, screens; const single = /^(?:package|handoff)-/.test(id);
  try { ({ file, screens } = await openedDocument(`/api/studio/documents/${encodeURIComponent(id)}${single || submission ? '' : '/review'}`)); } catch (error) { toast(error.message); return; }
  const editions = single ? '' : `<div class="st-chips" role="group" aria-label="문서 구분">${[['document-review', '검토용', !submission], ['document-submission', '제출용', submission]].map(([action, name, on]) => `<button type="button" class="st-chip" data-a="${action}" data-v="${esc(id)}" aria-pressed="${on}">${name}</button>`).join('')}</div>`;
  openDialog(file.filename, `<div class="st-row">${editions}${documentParts(file)}<div class="row-actions"><button type="button" class="button small" data-a="download">${SAVES[file.format]}</button>${file.format === 'text' ? '<button type="button" class="button small secondary" data-a="copy">복사</button>' : ''}</div></div>
    <p class="muted st-small">${single ? '' : submission ? '확정한 항목만 싣고 상태와 남은 질문은 뺍니다. ' : '초안을 함께 싣고 빈칸과 남은 질문을 보여 줍니다. '}지금 저장된 내용으로 만든 문서입니다. 문서 원문이 들어 있을 수 있으니 밖으로 보내기 전에 확인해 주세요.</p>${documentPreview(file, screens)}`, { full: true });
  documentDialog.open = { ...file, screens, id, review: !submission };
}
let sheetStyle;
/** A screen in one of its states as an image. The browser that shows the screen draws it, so the file holds the same picture. */
async function screenPicture(item, state) {
  sheetStyle ??= (await Promise.all(['/tokens.css', '/studio-drawing.css'].map(async path => (await fetch(path)).text()))).join('\n');
  const holder = document.createElement('div'); holder.className = 'st-offscreen'; holder.innerHTML = sheetHtml(item.drawing, { name: item.name, state }); document.body.append(holder);
  const sheet = holder.firstElementChild, { width, height } = sheet.getBoundingClientRect(), size = [Math.ceil(width), Math.ceil(height)], markup = new XMLSerializer().serializeToString(sheet); holder.remove();
  const image = new Image(), scale = 1.5, canvas = document.createElement('canvas');
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" data-brand-theme="premium" width="${size[0]}" height="${size[1]}"><style><![CDATA[${sheetStyle}\n.st-offscreen{font:14px/1.6 'Malgun Gothic','Apple SD Gothic Neo','Noto Sans KR',sans-serif;color:var(--color-foreground)}]]></style><foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml" class="st-offscreen">${markup}</div></foreignObject></svg>`)}`;
  await image.decode();
  [canvas.width, canvas.height] = size.map(length => Math.round(length * scale));
  const context = canvas.getContext('2d'); context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height); context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return { png: canvas.toDataURL('image/png').split(',')[1], width: size[0], height: size[1] };
}
async function downloadDocument(button) {
  const { filename, format, content, blocks = [], screens, id, review, digest } = documentDialog.open; let blob;
  if (format === 'text') blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  else {
    // A long document with many pictures takes several seconds.
    const name = button.textContent; button.disabled = true; button.textContent = '파일을 만드는 중';
    try {
      const pictures = {};
      for (const { screen } of blocks) if (screen && screens.get(screen.item)?.drawing) pictures[`${screen.item}/${screen.state ?? ''}`] = await screenPicture(screens.get(screen.item), screen.state);
      const response = await fetch('/api/studio/files', { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json', 'x-workspace-token': token }, body: JSON.stringify({ id, review, digest, pictures }) });
      if (!response.ok) { const { code, message } = await response.json(); if (code === 'STUDIO_DOCUMENT_CHANGED') { await reload(); await documentDialog(id, !review); } throw new Error(message); }
      blob = await response.blob();
    } catch (error) { toast(error.message || '파일을 만들지 못했습니다. 실행기와 연결된 상태인지 확인해 주세요.'); return; } finally { button.disabled = false; button.textContent = name; }
  }
  const url = URL.createObjectURL(blob), link = document.createElement('a'); link.href = url; link.download = filename; document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const handoffNames = {
  blocked: '개발 인계 대기', ready: '개발 인계 가능', active: '개발 인계 중',
  'result-review': '결과 확인 필요',
  stale: '변경됨 · 인계 재확인 필요', reported: '개발 결과 기록됨',
};
function handoffProblem(problem) {
  const item = itemOf(problem.itemId);
  const name = item?.name ?? problem.itemId ?? '';
  switch (problem.code) {

    case 'evidence': return '현재 원문 근거를 확인해 주세요. ' + name;
    case 'setup': return '설계 결정과 저장소 대상을 입력해 주세요.';
    case 'design': return '설계 완료 점검을 다시 통과해야 합니다. ' + name;
    case 'decision': return '열린 결정에 답해 주세요. ' + name + ' · ' + problem.issueId;
    case 'proposal': return '변경 제안을 검토해 주세요. ' + name;
    case 'repository-target': return '저장소 원장과 대상 구분을 확인해 주세요. ' + problem.target.kind + ' · ' + problem.target.id;
    case 'output-pending': return '신규 대상이 원장에 등록되면 결과를 기록할 수 있습니다. ' + problem.target.id;
    case 'dependency': return '선행 작업의 현재 개발 결과를 확인해 주세요. ' + workName(problem.storyId);
    case 'contract': if (problem.problem === 'both Green and Red acceptance criteria are required') return '완료 조건에 정상과 거부가 각각 한 건 이상 있어야 합니다.';
    // falls through
    default: return '화면 유형과 결정 다섯 가지를 확인해 주세요.';
  }
}
function handoffQueue() {
  const { active, paused, stopAfterCurrent, historyCount } = view.handoff;
  const listed = active && Boolean(workOf(active.storyId));
  const history = historyCount ? handoffButton('document', 'handoff-history', '인계 이력') : '';
  if (!active && !paused) return history;
  const text = paused ? '개발 인계가 정지되어 있습니다.' : stopAfterCurrent
    ? workName(active.storyId) + ' 인계를 마치면 정지합니다.' : workName(active.storyId) + ' 개발 인계 중';
  return `<div class="st-row"><span role="status">${esc(text)}</span>${paused || stopAfterCurrent
    ? '<button type="button" class="button small secondary" data-a="handoff-resume">인계 재개</button>'
    : '<button type="button" class="button small secondary" data-a="handoff-pause">현재 작업 후 정지</button>'}
    ${active && !listed ? '<button type="button" class="button small secondary" data-a="handoff-release">목록에 없는 작업의 인계 보류</button>' : ''} ${history}</div>`;
}
async function inspectHandoff(storyId) {
  return post('/api/action', { revision: view.revision, action: 'studio.handoff.inspect', payload: { storyId } });
}
function handoffButton(action, storyId, name) {
  return `<button type="button" class="button small secondary" data-a="${action}" data-v="${esc(storyId)}">${esc(name)}</button>`;
}
async function handoffDialog(storyId) {
  const checked = await inspectHandoff(storyId);
  const active = checked.active?.storyId === storyId;
  const canStart = checked.status === 'ready' && !checked.active && !checked.paused && !view.readOnly;
  const setup = checked.setup, unframed = checked.blockers.filter(problem => problem.code === 'baseline').map(problem => itemOf(problem.itemId)?.name ?? problem.itemId);
  const canFinish = active && ['active', 'result-review'].includes(checked.status) && !checked.blockers.length && !view.readOnly;
  const common = `<p><strong>${handoffNames[checked.status]}</strong> · ${esc(workName(storyId))}</p>
    ${active ? `<p class="st-small">패키지 인계 지문 <code class="wide-text">${esc(checked.active.run.ticket)}</code></p>` : ''}
    ${checked.status === 'result-review' ? '<p>착수 이후 저장소 원장이 바뀌었습니다. 승인한 대상에 반영된 결과를 확인한 뒤 기록해 주세요.</p>' : ''}
    ${checked.blockers.length ? `<ul class="st-list">${unframed.length ? `<li>확정한 내용을 기준선에 담아 주세요. ${unframed.length}건: ${esc(unframed.join(', '))}</li>` : ''}${checked.blockers.filter(problem => problem.code !== 'baseline').map(problem => `<li>${esc(handoffProblem(problem))}</li>`).join('')}</ul>` : ''}
    ${checked.result ? `<p class="st-small">마지막 결과 · ${esc(checked.result.commit.slice(0, 12))} · ${esc(checked.result.evidence)}</p>` : ''}
    ${setup ? `<details><summary>저장한 설계 결정과 저장소 대상</summary><ul class="st-list">
      ${setup.decisions.map((decision, index) => `<li>${esc(checked.axes[index].id)} · ${esc(decision)}</li>`).join('')}
      ${setup.targets.map(target => `<li>${esc(target.kind)} · ${esc(target.id)} · ${target.intent === 'existing' ? '기존' : '신규 계획'}</li>`).join('')}
      </ul></details>` : ''}
    ${setup?.followUp ? `<p>합성 자료 ${esc(setup.followUp.fixture)} · 로컬 범위 ${esc(setup.followUp.localScope)}<br>후속 확인 ${esc(setup.followUp.remaining)} · ${esc(setup.followUp.owner)}</p>` : ''}
    ${checked.paused ? '<p class="muted">다음 인계를 시작하려면 인계를 재개해 주세요.</p>' : ''}
    ${checked.active && !active ? '<p class="muted">' + esc(workName(checked.active.storyId)) + ' 인계를 먼저 마치거나 보류해 주세요.</p>' : ''}
    <div class="row-actions">
      ${active ? `${checked.status === 'active' ? handoffButton('document', 'handoff-' + storyId, '승인된 작업 패키지') : ''}
        ${canFinish ? handoffButton('handoff-finish', storyId, '개발 결과 기록') : ''}
        ${view.readOnly ? '' : handoffButton('handoff-release', storyId, '인계 보류')}` : view.readOnly ? '' : handoffButton('handoff-configure', storyId, '인계 조건 입력')}
    </div>`;
  openDialog('개발 인계 확인', common, {
    wide: true, submit: '개발 인계 시작',
    onSubmit: canStart ? async () => {
      await submitHandoff(checked.revision, 'start', { storyId, digest: checked.digest });
      await handoffDialog(storyId);
      return false;
    } : null,
  });
}
const handoffValue = (data, name) => String(data.get(name) ?? '').trim();
async function submitHandoff(revision, action, payload, message) {
  view = await post('/api/action', { revision, action: 'studio.handoff.' + action, payload });
  render();
  schedule();
  if (message) toast(message);
}
async function configureHandoff(storyId) {
  const checked = await inspectHandoff(storyId), setup = checked.setup;
  const options = (values, selected) => values.map(entry => `<option value="${esc(entry.id)}" ${selected(entry.id) ? 'selected' : ''}>${esc(entry.name)}</option>`).join('');
  const input = (name, title, value = '', max = 500) => field(name, title, `<input type="text" name="${name}" maxlength="${max}" value="${esc(value)}">`);
  const text = setup?.targets.map(target => [target.kind, target.id, target.intent].join(' | ')).join('\n') ?? '';
  const chosen = setup?.dependencies ?? [], stories = checked.stories.filter(story => story.id !== storyId).map(({ id, name }) => ({ id, name }));
  const live = new Set(stories.map(story => story.id));
  for (const id of chosen) {
    if (!live.has(id)) stories.push({ id, name: id + ' · 지금 목록에 없음, 연결 확인 필요' });
  }
  const followUp = setup?.followUp;
  openDialog('인계 조건 입력', `${field('archetype', '화면 유형', '<select name="archetype"><option value="">선택</option>' + options(checked.archetypes, id => id === setup?.archetype) + '</select>')}
    ${checked.axes.map((axis, index) => input('decision-' + index, axis.id + ' ' + axis.axis, setup?.decisions[index])).join('')}
    ${field('targets', '저장소 대상', '<textarea name="targets" rows="3" maxlength="3000">' + esc(text) + '</textarea>', '한 줄에 한 대상. 예: screen | /reservations | existing. 신규 대상은 planned. 종류: ' + checked.targetKinds.join(', '))}
    ${stories.length ? picker('dependencies', '선행 작업', stories, chosen, '이 작업보다 먼저 끝나야 하는 작업입니다. 여러 개를 고를 수 있습니다.') : ''}
    <details ${followUp ? 'open' : ''}><summary>합성 자료와 후속 확인</summary>
      ${input('fixture', '합성 자료', followUp?.fixture)}${input('localScope', '로컬 검증 범위', followUp?.localScope)}
      ${input('remaining', '남은 확인', followUp?.remaining)}${input('owner', '후속 확인 담당자', followUp?.owner, 120)}
    </details>`, {
    wide: true, onSubmit: async data => {
      const archetype = handoffValue(data, 'archetype');
      const decisions = checked.axes.map((_, index) => handoffValue(data, 'decision-' + index));
      const targets = handoffValue(data, 'targets').split('\n').filter(line => line.trim()).map(line => {
        const parts = line.split('|').map(part => part.trim());
        if (parts.length !== 3 || !checked.targetKinds.includes(parts[0]) || !parts[1] || !['existing', 'planned'].includes(parts[2])) throw new Error('저장소 대상은 종류, 식별자, 기존·신규 구분을 모두 입력해 주세요.');
        const [kind, id, intent] = parts;
        return { kind, id, intent };
      });
      if (!archetype || decisions.some(decision => !decision) || !targets.length) throw new Error('화면 유형과 결정 다섯 가지, 저장소 대상을 입력해 주세요.');
      const followUp = Object.fromEntries(['fixture', 'localScope', 'remaining', 'owner'].map(name => [name, handoffValue(data, name)]));
      const hasFollowUp = Object.values(followUp).some(Boolean);
      if (hasFollowUp && !Object.values(followUp).every(Boolean)) throw new Error('합성 자료와 후속 확인의 네 항목을 모두 입력해 주세요.');
      await submitHandoff(checked.revision, 'configure', { storyId, archetype, decisions, targets, dependencies: data.getAll('dependencies'), ...(hasFollowUp ? { followUp } : {}) });
      await handoffDialog(storyId);
      return false;
    },
  });
}
async function finishHandoff(storyId) {
  const checked = await inspectHandoff(storyId);
  if (!['active', 'result-review'].includes(checked.status) || checked.blockers.length) { await handoffDialog(storyId); return; }
  openDialog('개발 결과 기록', `<p>개발 결과와 검증 근거의 위치를 기록합니다. 기관 인수 판정은 검수에서 기록합니다.</p>
    ${checked.status === 'result-review' ? '<p>현재 저장소 원장에서 승인한 대상의 결과를 확인해 주세요.</p>' : ''}
    ${field('ticket', '작업 패키지의 인계 지문', '<input type="text" name="ticket" maxlength="64" spellcheck="false">', '작업에 사용한 패키지 상단의 64자리 인계 지문을 붙여 넣으세요.')}
    ${field('commit', '결과 커밋 SHA', '<input type="text" name="commit" maxlength="40" spellcheck="false">')}
    ${field('evidence', '검증 근거 참조', '<input type="text" name="evidence" maxlength="500">', '시험 기록, PR 또는 CI 결과를 확인할 수 있는 참조를 입력해 주세요.')}`, {
    submit: '결과 기록', onSubmit: async data => {
      const ticket = handoffValue(data, 'ticket').toLowerCase();
      const commit = handoffValue(data, 'commit').toLowerCase(), evidence = handoffValue(data, 'evidence');
      if (!/^[a-f0-9]{64}$/.test(ticket)) throw new Error('작업 패키지의 인계 지문 64자리를 입력해 주세요.');
      if (!/^[a-f0-9]{40}$/.test(commit) || !evidence) throw new Error('40자리 커밋 SHA와 검증 근거를 입력해 주세요.');
      await submitHandoff(checked.revision, 'finish', { storyId, ticket, digest: checked.digest, commit, evidence }, '개발 결과를 기록했습니다.');
    },
  });
}
async function releaseHandoff(storyId) {
  const checked = storyId ? await inspectHandoff(storyId) : { active: view.handoff.active, revision: view.revision };
  const { active, revision } = checked;
  if (!active || (storyId && active.storyId !== storyId)) return;
  openDialog('개발 인계 보류', '<p>' + esc(workName(active.storyId)) + '의 인계를 보류하고 다음 착수를 정지합니다. 개발 브랜치의 변경은 담당자가 확인합니다.</p>', {
    submit: '보류', onSubmit: async () => submitHandoff(revision, 'release', { storyId: active.storyId, ticket: active.run.ticket }, '개발 인계를 보류했습니다.'),
  });
}


function uploadDialog() {
  openDialog('문서 추가', `${field('files', '문서 파일', '<input type="file" name="files" multiple required>', '여러 개를 한 번에 고를 수 있습니다. 형식과 종류는 가리지 않으며 파일 하나는 20MB까지입니다.')}
    <div class="fields-row">${field('sourceType', '문서 종류', `<select name="sourceType">${SOURCE_TYPES.map(([value, name]) => `<option value="${value}">${esc(name)}</option>`).join('')}</select>`)}${field('classification', '보안 분류', `<select name="classification">${CLASSIFICATIONS.map(([value, name]) => `<option value="${value}">${esc(name)}</option>`).join('')}</select>`)}</div>
    ${consentFields()}${checkbox('localText', '글자 문서(TXT·Markdown·HTML)는 AI 판독 없이 이 PC에서 바로 조각으로 나눕니다. 몇 초면 끝납니다. 스캔·이미지·PDF·HWP·Office 문서는 AI가 읽으며 문서마다 몇 분이 걸릴 수 있습니다.', true)}
    ${checkbox('analyze', '등록이 끝나면 이어서 분석해 요구사항과 산출물에 반영합니다.', true)}`, { submit: '등록 시작', onSubmit: async (data, form) => {
      const files = [...form.querySelector('[name="files"]').files];
      if (!files.length) throw new Error('문서를 골라 주세요.');
      const consent = consentOf(data);
      for (const file of files) if (file.size > 20 * 1024 ** 2) throw new Error(`${file.name}: 파일 하나는 20MB까지 등록할 수 있습니다.`);
      void upload(files, { sourceType: data.get('sourceType'), classification: data.get('classification'), analyze: data.has('analyze'), localText: data.has('localText'), consent });
    } });
}
const fileBase64 = file => new Promise((resolve, reject) => { const reader = new FileReader(); reader.onerror = () => reject(new Error(`${file.name}: 파일을 읽지 못했습니다.`)); reader.onload = () => resolve(String(reader.result).slice(String(reader.result).indexOf(',') + 1)); reader.readAsDataURL(file); });
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
/**
 * Registers files one at a time, then starts the analysis if asked. Every file
 * has its own line on screen from the start, so what is waiting, being read,
 * done or failed is visible throughout, with the reason for a failure.
 */
async function upload(files, options) {
  tab = 'sources'; lastUpload = null;
  uploading = { files: files.map(file => ({ name: file.name, status: 'waiting', note: '' })), index: 0, startedAt: new Date().toISOString(), fileStartedAt: new Date().toISOString() };
  try {
    for (const [index, file] of files.entries()) {
      const entry = uploading.files[index], local = options.localText && LOCAL_TEXT.test(file.name);
      uploading.index = index; uploading.fileStartedAt = new Date().toISOString();
      entry.status = 'reading'; entry.note = local ? '글자 문서를 조각으로 나누는 중' : 'AI가 문서를 읽는 중'; render();
      try {
        const requestId = crypto.randomUUID(), base64 = await fileBase64(file);
        view = await request('/api/studio');
        await post('/api/ingest', { revision: view.revision, action: 'source.ingest', payload: { requestId, filename: file.name, base64, classification: options.classification, sourceType: options.sourceType, sensitivityAcknowledged: true, ...(local ? {} : { readWithAI: true, consent: true, model: view.model }) } });
        for (;;) {
          view = await request('/api/studio');
          const job = view.imports.find(item => item.requestId === requestId);
          if (job?.status === 'ready') { entry.status = 'done'; entry.note = `조각 ${view.sources.find(source => source.id === job.sourceId)?.clauses ?? 0}개`; break; }
          if (job?.status !== 'extracting') { entry.status = 'failed'; entry.note = IMPORT_ERRORS[job?.errorCode] ?? IMPORT_ERRORS[job?.status] ?? job?.errorCode ?? '등록 상태를 확인하지 못했습니다'; break; }
          entry.note = local ? '글자 문서를 조각으로 나누는 중' : job.readingProgress?.stage === 'reading' ? `AI가 문서를 읽는 중 · ${job.readingProgress.completed} / ${job.readingProgress.total}구간` : 'AI가 읽을 준비를 하는 중'; render();
          await pause(1500);
        }
      } catch (error) { entry.status = 'failed'; entry.note = error.message; }
      render();
    }
  } finally { lastUpload = { files: uploading.files, seconds: (Date.now() - Date.parse(uploading.startedAt)) / 1000 }; uploading = null; }
  try { view = await request('/api/studio'); } catch { /* The page keeps the last view. */ }
  render();
  const failed = lastUpload.files.filter(file => file.status === 'failed').length;
  toast(failed ? `문서 ${lastUpload.files.length - failed}건을 등록했고 ${failed}건은 실패했습니다. 자료함에서 원인을 확인해 주세요.` : `문서 ${lastUpload.files.length}건을 등록했습니다.`);
  if (options.analyze && pendingTotal() && !view.active) await act('studio.run', options.consent, '분석을 시작했습니다.');
  schedule();
}
// Registration is driven by this page, so leaving it would drop the files that are still waiting.
window.addEventListener('beforeunload', event => { if (uploading) { event.preventDefault(); event.returnValue = ''; } });
setInterval(() => { for (const element of document.querySelectorAll('[data-since]')) element.textContent = elapsedSince(element.dataset.since); }, 1000);

/* ---------- events ---------- */
async function handle(action, value, shown = {}, element) {
  const item = itemOf(value);
  switch (action) {
    case 'tab': tab = value; render(); break;
    case 'upload': uploadDialog(); break;
    case 'run': runDialog('studio.run', 'AI 분석 진행', analyzeLines()); break;
    case 'enrich': runDialog('studio.enrich', '빈칸을 AI로 보강', [`‘${item.name}’의 비어 있는 칸을 근거 조각과 관련 조각에서 찾아 채웁니다.`, '채워진 칸은 바꾸지 않습니다. 문서에 없으면 질문으로 남깁니다.'], { itemId: value }); break;
    case 'draw': drawDialog(item, true); break;
    case 'procedure': procedureDialog([item]); break;
    case 'procedure-all': procedureDialog(toSettle(itemsOf('process-def'))); break;
    case 'procedure-keep': await act('studio.procedure.keep', { itemId: item.id, rev: item.rev }, '확인했다고 기록했습니다.'); break;
    case 'compare': drawDialog(item, false); break;
    case 'cancel': await act('studio.cancel', { jobId: value }, '중지했습니다. 끝난 부분은 남아 있습니다.'); break;
    case 'select-requirement': selected.requirement = value; render(); showRecord(); break;
    case 'go-requirement': selected.requirement = value; Object.assign(filter, { status: 'all', category: '', query: '' }); tab = 'requirements'; if ($('#dialog').open) $('#dialog').close(); render(); showInList(value); break;
    case 'go-item': if (item) { selected.type = item.kind; selected.item = value; Object.assign(artifactFilter, { status: item.status === 'retired' ? 'retired' : 'all', query: '' }); tab = 'artifacts'; if ($('#dialog').open) $('#dialog').close(); render(); showInList(value); } break;
    case 'select-type': tab = 'artifacts'; selected.type = value; selected.item = null; Object.assign(artifactFilter, { status: 'all', query: '' }); render(); break;
    case 'select-item': selected.item = value; render(); showRecord(); break;
    case 'select-work': selected.work = value; render(); showRecord(); break;
    case 'source': await sourceDialog(value, shown.clause); break;
    case 'sources-renew': renewDialog(item); break;
    case 'filter-clear': Object.assign({ requirements: filter, artifacts: artifactFilter, work: workFilter }[value], { status: 'all', query: '', ...(value === 'requirements' ? { category: '' } : {}) }); render(); break;
    case 'row-add': { const spec = editDialog.specs.find(entry => entry.key === value), body = $(`#dialog [data-rows="${value}"] tbody`); body.insertAdjacentHTML('beforeend', editorRow(spec)); body.lastElementChild.querySelector('textarea').focus(); break; }
    case 'row-remove': { const line = element.closest('tr'), next = line.nextElementSibling ?? line.previousElementSibling; if (next) { line.remove(); next.querySelector('textarea').focus(); } else for (const cell of line.querySelectorAll('[data-cell]')) cell.value = ''; break; }
    case 'row-up': { const line = element.closest('tr'); line.previousElementSibling?.before(line); element.focus(); break; }
    case 'pick': $('#picked').insertAdjacentHTML('beforeend', picker.box(picker.entries.find(entry => entry.id === value))); pickFrom($('#pick-query').value); $('#pick-query').focus(); break;
    case 'document-rows': { const shownFile = documentDialog.open, top = $('#dialog .st-preview').scrollTop; $('#dialog .st-preview').outerHTML = documentPreview(shownFile, shownFile.screens, true); $('#dialog .st-preview').scrollTop = top; $('#dialog .st-preview').focus(); break; }
    case 'work-status': workFilter.status = value; render(); break;
    case 'work-edit': workDialog(value); break;
    case 'gap': editDialog(item, item.kind, shown.field); break;
    case 'leave-out': leaveOutDialog(value, shown.design); break;
    case 'join': await act('studio.item.part', { id: value, from: [shown.design, ...designOf(shown.design).units.filter(id => item.apart?.includes(id) || itemOf(id).apart?.includes(value))], rev: item.rev, apart: false }, '다시 넣었습니다.'); break;
    case 'absent': { const without = item.fields.absent ?? [], none = without.includes(shown.none);
      await act('studio.item.save', { id: value, name: item.name, fields: { ...item.fields, absent: none ? without.filter(entry => entry !== shown.none) : [...without, shown.none] }, rev: item.rev }, none ? '다시 점검합니다.' : `‘${shown.none}’ 항목을 해당 없음으로 적었습니다.`); break; }
    case 'filter-status': filter.status = value; render(); break;
    case 'artifact-status': artifactFilter.status = value; render(); break;
    case 'confirm': if (await act('studio.item.status', { id: value, status: 'confirmed', rev: Number(shown.rev) })) toast(itemOf(value)?.number ? `${itemOf(value).number} 번호로 확정했습니다.` : '확정했습니다.'); break;
    case 'unconfirm': await act('studio.item.status', { id: value, status: 'draft', rev: Number(shown.rev) }, '초안으로 되돌렸습니다. 받은 번호는 그대로 둡니다.'); break;
    case 'retire': await act('studio.item.status', { id: value, status: 'retired', rev: Number(shown.rev) }, '제외했습니다. 내용과 근거는 보존하며 되살릴 수 있습니다.'); break;
    case 'restore': await act('studio.item.status', { id: value, status: 'draft', rev: Number(shown.rev) }, '초안으로 되살렸습니다.'); break;
    case 'confirm-all': { const items = JSON.parse(shown.items);
      openDialog(`초안 ${items.length}건 확정`, `<p>아래 ${value === 'requirement' ? '요구사항을 확정하고 분류별 고유번호를 매깁니다' : `${esc(typeOf(value).noun)} 항목을 확정합니다`}. 확정한 뒤에는 AI가 내용을 고치지 않으며, 되돌리려면 한 건씩 확정을 취소해야 합니다.</p><ul class="st-list st-scroll" tabindex="0" aria-label="확정할 항목">${items.map(({ id }) => `<li>${esc([official(itemOf(id)), itemOf(id).name].filter(Boolean).join(' '))}</li>`).join('')}</ul>`,
        { submit: `${items.length}건 확정`, onSubmit: async () => { await act('studio.items.confirm', { kind: value, items }, '검토 가능한 초안을 확정했습니다.'); } });
      break; }
    case 'edit': editDialog(item, item.kind); break;
    case 'new-item': editDialog(null, value); break;
    case 'proposals-accept': { const ids = JSON.parse(shown.ids); if (await act('studio.proposals.accept', { itemId: value, ids })) { const left = proposalsOf(value).filter(proposal => ids.includes(proposal.id)).length; toast(left ? `제안 ${ids.length - left}건을 반영했습니다. 칸이 찼거나 다른 내용이 적힌 ${left}건은 남겨 두었습니다.` : `제안 ${ids.length}건을 모두 반영했습니다.`); } break; }
    case 'proposal-accept': await act('studio.proposal', { id: value, accept: true }, '변경 제안을 반영했습니다.'); break;
    case 'proposal-reject': await act('studio.proposal', { id: value, accept: false }, '반영하지 않았습니다.'); break;
    case 'issue-keep': case 'issue-adopt': { const target = view.issues.find(entry => entry.id === value)?.itemId, offered = proposalsOf(target).length;
      if (await act('studio.issue', { id: value, choice: action.slice('issue-'.length) })) toast(`${action === 'issue-keep' ? '지금 내용을 유지하기로 기록했습니다.' : '다른 문서의 내용을 반영했습니다.'}${proposalsOf(target).length > offered ? ' 나머지 내용은 변경 제안으로 남겼습니다.' : ''}`);
      break; }
    case 'issue-dismiss': { const issue = view.issues.find(entry => entry.id === value);
      if (!issue) break;
      const capturedRevision = view.revision;
      const group = sameQuestions(issue);
      // A question that was closed is not asked again, so closing one is confirmed as well as closing several.
      const several = group.length > 1;
      openDialog('답 없이 닫기', `<p>${esc(issue.text)}</p><p>${several ? `같은 것을 묻는 질문 <strong>${group.length}건</strong>(항목 ${new Set(group.map(entry => entry.itemId)).size}건)을 답 없이 함께 닫습니다.` : '이 질문을 답 없이 닫습니다.'} 항목의 내용은 바뀌지 않으며, 닫은 질문은 다시 열 수 없습니다.</p>${several ? takenAlong(group, issue) : ''}`, { submit: several ? `질문 ${group.length}건 닫기` : '질문 닫기', onSubmit: async () => decideQuestion(group, { id: value, choice: 'dismiss' }, several ? `같은 질문 ${group.length}건을 닫았습니다.` : '질문을 닫았습니다. 내용은 바뀌지 않았습니다.', capturedRevision) });
      break; }
    case 'issue-answer': { const issue = view.issues.find(entry => entry.id === value);
      if (!issue) break;
      const capturedRevision = view.revision;
      const group = sameQuestions(issue);
      openDialog('질문에 답변', `<p>${esc(issue.text)}</p>${group.length > 1 ? `<p class="st-small">같은 것을 묻는 질문 ${group.length}건(항목 ${new Set(group.map(entry => entry.itemId)).size}건)에 함께 답합니다.</p>${takenAlong(group, issue)}` : ''}${field('note', '답변', '<textarea name="note" rows="3" required></textarea>', group.length > 1 ? '400자까지 입력할 수 있습니다. 답변은 질문이 붙은 각 항목에 기록됩니다.' : '400자까지 입력할 수 있습니다. 답변은 이 항목에 기록됩니다.')}`, { onSubmit: async data => decideQuestion(group, { id: value, note: String(data.get('note') ?? '') }, group.length > 1 ? `같은 질문 ${group.length}건에 답변을 기록했습니다.` : '답변을 기록했습니다.', capturedRevision) }); break; }
    case 'issue-split': await act('studio.issue.split', { id: value }, '묶음에서 떼었습니다. 이 질문은 따로 답합니다.'); break;
    case 'more-questions': questionLimit += QUESTION_PAGE; render(); break;
    case 'term-add': termDialog(); break;
    case 'term-edit': termDialog(view.terms.find(term => term.id === value)); break;
    case 'term-remove': { const term = view.terms.find(entry => entry.id === value), capturedRevision = view.revision;
      openDialog('바뀐 말 지우기', `<p>${termName(term)}</p><p>더는 찾지 않습니다. 그대로 두기로 한 기록 ${term.kept}건도 함께 지웁니다. 항목의 내용은 바뀌지 않습니다.</p>`, { submit: '지우기', onSubmit: async () => submitAction('studio.term.remove', { id: value }, '지웠습니다.', capturedRevision) }); break; }
    case 'term-keep': { const items = JSON.parse(shown.items), term = view.terms.find(entry => entry.id === value), capturedRevision = view.revision, done = '그대로 두기로 기록했습니다. 그 문장이 바뀌면 다시 알립니다.';
      if (items.length < 2) await act('studio.term.keep', { id: value, items }, done);
      else openDialog('모두 그대로 둠', `<p>${termName(term)}</p><p>이 말이 남은 항목 <strong>${items.length}건</strong>을 그대로 두기로 기록합니다. 목록을 확인한 뒤 눌러 주세요. 그 문장이 바뀌면 다시 알립니다.</p>`, { submit: '모두 그대로 둠', onSubmit: async () => submitAction('studio.term.keep', { id: value, items }, done, capturedRevision) });
      break; }
    case 'baseline': { const capturedRevision = view.revision;
      const confirmed = requirements().filter(entry => entry.status === 'confirmed').length, drafts = requirements().filter(entry => entry.status === 'draft').length, replacedIn = view.items.filter(entry => entry.status === 'confirmed' && termUses(entry.id).length).length;
      openDialog('기준선 만들기', `<p>지금 확정된 요구사항 <strong>${confirmed}건</strong>과 확정된 산출물 항목을 기준선으로 묶어 보관합니다. 초안 ${drafts}건은 들어가지 않고 계속 고도화할 수 있습니다.</p>${replacedIn ? `<p class="st-missing">바뀐 말이 남은 확정 항목이 ${replacedIn}건 있습니다. ‘바뀐 말 점검’에서 확인한 뒤 만드는 것이 좋습니다.</p>` : ''}${field('name', '기준선 이름', `<input type="text" name="name" value="${view.baselines.length ? '변경 반영' : '1차 요구사항 확정'}" required>`)}<p class="muted">기준선 뒤에도 문서를 넣을 수 있습니다. 기준선에 든 내용이 바뀌면 ‘이후 변경’으로 표시하고 다음 기준선에서 묶습니다.</p>`, { submit: '만들기', onSubmit: async data => submitAction('studio.baseline', { name: String(data.get('name') ?? '') }, '기준선을 만들었습니다.', capturedRevision) }); break; }
    case 'enable': await act('studio.enable', { type: value, enabled: true }, (view.pending.waiting[value] ?? 0) ? '켰습니다. ‘AI 분석 진행’을 누르면 표시해 둔 조각으로 초안을 만듭니다.' : '켰습니다. 관련 문서를 넣거나 직접 작성해 주세요.'); selected.type = value; render(); break;
    case 'handoff': case 'handoff-configure': case 'handoff-finish':
      try { await ({ handoff: handoffDialog, 'handoff-configure': configureHandoff, 'handoff-finish': finishHandoff })[action](value); }
      catch (error) { toast(error.message); }
      break;
    case 'handoff-pause': await act('studio.handoff.pause', {}, '지금 작업을 마치면 인계를 정지합니다.'); break;
    case 'handoff-resume': await act('studio.handoff.resume', {}, '인계를 재개했습니다.'); break;
    case 'handoff-release':
      try { await releaseHandoff(value); } catch (error) { toast(error.message); }
      break;
    case 'document': case 'document-review': await documentDialog(value); break;
    case 'document-submission': await documentDialog(value, true); break;
    case 'download': await downloadDocument($('#dialog [data-a="download"]')); break;
    case 'copy': try { await navigator.clipboard.writeText(documentDialog.open.content); toast('복사했습니다.'); } catch { const range = document.createRange(); range.selectNodeContents($('#document-text')); getSelection().removeAllRanges(); getSelection().addRange(range); toast('본문을 선택했습니다. 복사 단축키를 눌러 주세요.'); } break;
    case 'project': openDialog('프로젝트 정보', `${field('name', '사업 이름', `<input type="text" name="name" value="${esc(view.project?.name ?? '')}" required>`)}${field('code', '사업 코드', `<input type="text" name="code" value="${esc(view.project?.code ?? '')}" required>`)}${field('institution', '발주기관', `<input type="text" name="institution" value="${esc(view.project?.institution ?? '')}">`)}${field('writer', '작성자', `<input type="text" name="writer" maxlength="120" value="${esc(view.cover.writer ?? '')}">`, '산출물의 문서 정보에 적습니다.')}${field('approver', '승인자', `<input type="text" name="approver" maxlength="120" value="${esc(view.cover.approver ?? '')}">`)}`, { onSubmit: async data => {
      await post('/api/action', { revision: view.revision, action: 'project.save', payload: { code: String(data.get('code')).trim(), name: String(data.get('name')).trim(), institution: String(data.get('institution') ?? '').trim(), baselineProfile: view.project?.baselineProfile ?? '' } });
      await reload();
      const cover = { writer: String(data.get('writer') ?? '').trim(), approver: String(data.get('approver') ?? '').trim() };
      if (cover.writer !== (view.cover.writer ?? '') || cover.approver !== (view.cover.approver ?? '')) await submitAction('studio.cover.save', cover);
      toast('프로젝트 정보를 저장했습니다.'); } }); break;
    case 'prompts': openDialog('AI 작업 지시', `<p class="muted">단계마다 AI에 보내는 지시문입니다. 지시 버전 ${esc(view.promptVersion)}. 문서 내용은 지시가 아니라 분석 대상으로만 전달합니다. 여기서는 읽기만 합니다.</p>${view.prompts.map(prompt => `<details><summary>${esc(PROMPT_NAMES[prompt.stage] ?? prompt.stage)}</summary><pre class="data-preview" tabindex="0" role="region" aria-label="${esc(prompt.stage)} 지시문">${esc(prompt.instructions)}</pre></details>`).join('')}`, { wide: true }); break;
    case 'close': leaveDialog(); break;
    default: await handleSketch(action, value, shown); break;
  }
}
document.addEventListener('click', event => {
  const element = event.target.closest('[data-a]');
  if (!element || element.disabled || element.matches('input[type="checkbox"]')) return;
  void handle(element.dataset.a, element.dataset.v, element.dataset, element);
});
// Escape asks the same question as the close button.
$('#dialog').addEventListener('cancel', event => { event.preventDefault(); leaveDialog(); });
$('#dialog').addEventListener('close', () => { keepFocus(openDialog.back); openDialog.back = null; });
// Enter in a search box of a dialog looks for the word; it does not send the form.
document.addEventListener('keydown', event => { if (event.key === 'Enter' && event.target.matches?.('#dialog input[type="search"]')) { event.preventDefault(); $('#pick-found button')?.click(); } });
document.addEventListener('paste', event => {
  const text = event.clipboardData?.getData('text/plain') ?? '';
  if (event.target.matches?.('[data-cell]') && /[\t\n]/.test(text.trim())) { event.preventDefault(); pasteCells(event.target, text); }
});
// `toggle` does not bubble, so it is caught on the way down.
document.addEventListener('toggle', event => { const id = event.target.dataset?.notes; if (id) unfolded[event.target.open ? 'add' : 'delete'](id); }, true);
document.addEventListener('change', async event => {
  const element = event.target;
  if (element.dataset?.a === 'toggle') {
    selected.type = element.dataset.v; selected.item = null;
    if (element.checked) await handle('enable', element.dataset.v);
    else await act('studio.enable', { type: element.dataset.v, enabled: false }, '껐습니다. 만든 항목은 보관하며 다시 켜면 돌아옵니다.');
  } else if (element.id === 'document-part') {
    if (element.value !== '') $(`#dialog [data-part="${element.value}"]`)?.scrollIntoView({ block: 'start' });
  } else if (element.id === 'filter-category') { filter.category = element.value; $('#requirement-list').innerHTML = requirementList(); paint($('#requirement-list')); }
});
document.addEventListener('input', event => {
  const { id, value } = event.target;
  if (id === 'filter-query') { filter.query = value; $('#requirement-list').innerHTML = requirementList(); paint($('#requirement-list')); }
  else if (id === 'work-query') { workFilter.query = value; render(); }
  else if (id === 'source-query') { sourceDialog.list(value); $('#source-text').scrollTop = 0; }
  else if (id === 'pick-query') pickFrom(value);
  else if (id === 'artifact-query') { artifactFilter.query = value; $('#artifact-list').innerHTML = artifactList(typeOf(selected.type)); paint($('#artifact-list')); }
});
/** Light or dark, as the person last chose it in this browser. */
const THEME = 'requirements-studio-theme';
function setTheme(dark) { document.documentElement.classList.toggle('dark', dark); $('#theme').setAttribute('aria-label', dark ? '라이트 모드로 전환' : '다크 모드로 전환'); }
$('#theme').addEventListener('click', () => { const dark = !document.documentElement.classList.contains('dark'); setTheme(dark); try { localStorage.setItem(THEME, dark ? 'dark' : 'light'); } catch { /* The choice then lasts as long as the page. */ } });

async function connect() {
  const launch = new URLSearchParams(location.hash.slice(1)).get('launch');
  if (launch) history.replaceState(null, '', location.pathname); else goTo(location.hash);
  try {
    const session = await request('/api/session', { headers: launch ? { 'x-requirements-launch': launch } : {} });
    if (workspaceId && session.workspaceId !== workspaceId) throw new Error('다른 작업공간의 실행기입니다. 그 작업공간은 새 창에서 열어 주세요.');
    token = session.token; workspaceId = session.workspaceId;
    await reload();
  } catch (error) {
    $('#main').innerHTML = `<section class="panel panel-body st-stack" role="alert"><h2>작업공간에 연결하지 못했습니다</h2><p>${esc(error.message)}</p><p class="muted">실행기 터미널에 표시된 주소를 #launch= 부분까지 그대로 다시 열어 주세요.</p></section>`;
  }
}
window.addEventListener('hashchange', () => { if (new URLSearchParams(location.hash.slice(1)).has('launch')) void connect(); });
window.addEventListener('popstate', () => {
  if (!view || !location.hash.startsWith('#at=')) return;
  // Going back from a dialog leaves the dialog, with the same question about what is not saved, and stays at the place.
  if ($('#dialog').open) { history.pushState(null, '', place()); leaveDialog(); return; }
  goTo(location.hash); render();
});
try { if (localStorage.getItem(THEME) === 'dark') setTheme(true); } catch { /* No choice is kept in this browser. */ }
await connect();
