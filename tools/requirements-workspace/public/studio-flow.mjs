// The order of a process or a business flow (ADR-0055, ADR-0081). What follows a step is written by people in sentences —
// "승인하면 3, 아니면 반려 후 종료" — so the branches and the step each one goes to are read out of that text by rule.
// Nothing is guessed: a branch that names no step stays a note beside its step. This file runs in the browser and in Node.
import { same as label } from './studio-drawing.mjs';

const natural = (left, right) => String(left).localeCompare(String(right), 'en', { numeric: true });
const ORDER = String.raw`\d+(?:-\d+)*[a-z]?`;
// "2", "2단계로 간다", "2로 복귀", "3단계로 돌아가고", "5(할당)", "→ 2"
const GOES = new RegExp(String.raw`(?:^|[\s,→(])(?:단계\s*)?(${ORDER})\s*(?:단계|번)?\s*(?:\([^()]*\))?\s*(?:으로|로)?\s*(?:돌아(?:간다|가고|가며|감)|복귀(?:한다|하고)?|(?:넘어)?간다|가고|가며|진행(?:한다|하고)?|이동(?:한다)?)?\s*\)?$`);
const STARTS = new RegExp(String.raw`^(${ORDER})\s*(?:단계|번)?\s*(?=\()`);
// "종료(접수 안 함)": an end with its name, the way a settled procedure writes it.
const CLOSES = /(?:^|[\s→])종료\s*\(([^()]{1,40})\)$/;
const ENDS = /(?:종료(?:한다|하고|함)?|끝(?:난다|낸다|남)?)\)?$/;
const trimmed = text => text.trim().replace(/[.。]$/, '').trim();

/**
 * The one procedure of a process: what was put in order from all documents, or the table of stages one document gives
 * when it names who does each of them. Sentences gathered from several documents are no procedure, because neither
 * their order nor who acts is known; null then says there is nothing to draw. `held` tells whether the stages stand
 * together in one document: stages gathered from two tables give an order no document states.
 */
export function procedureOf(item, held) {
  if (item.fields.procedure?.length) return { settled: true, rows: item.fields.procedure };
  const stages = item.fields.stages ?? [];
  return held && stages.length && stages.every(stage => stage.actor && stage.activity) ? { settled: false, rows: stages.map(stage => ({ ...stage, next: '' })) } : null;
}
const place = order => /^\d/.test(order) ? `${order}단계` : order;
/** What follows each step as a reader is told it, from the same graph the picture is drawn from. */
export function waysOf({ steps, edges, ends, notes }) {
  const way = (says, to) => says ? `${says} → ${to}` : to;
  return steps.map((step, at) => {
    const lines = [...edges.filter(edge => edge.from === at).map(edge => way(edge.says, place(steps[edge.to].order))), ...ends.filter(end => end.from === at).map(end => way(end.says, /종료$/.test(end.text) ? end.text : `종료(${end.text})`)), ...notes.filter(note => note.from === at).map(note => note.text)];
    return lines.length ? lines : ['종료'];
  });
}

/** Where a branch goes: a step, an end by its name, or null when it names neither. `known` holds the orders of the steps. */
function destination(text, known) {
  const closes = text.match(CLOSES);
  if (closes) return { end: closes[1].trim(), says: text.slice(0, closes.index) };
  for (const pattern of [GOES, STARTS]) {
    const found = text.match(pattern), order = found && known.get(label(found[1]));
    if (order !== undefined && order !== null) { const at = found.index + found[0].indexOf(found[1]); return { step: order, says: pattern === STARTS ? text.slice(found[1].length) : text.slice(0, at) }; }
  }
  if (ENDS.test(text)) {
    // "변경 거부 후 미처리 종료": what happens on the way is the branch, the word before 종료 is how it ends.
    const [, says, how] = text.match(/^(.*?)(?:(?<=[\s)])후\s+([^()]{1,16}?)\s*)?\(?(?:종료(?:한다|하고|함)?|끝(?:난다|낸다|남)?)\)?$/);
    // "오류 → 미등록 종료", "미등록 종료": a short word that is no condition is the name of the end.
    const cut = says.lastIndexOf('→'), name = says.slice(cut + 1).trim();
    if (!how && name && name.length <= 16 && !/(?:면|때|시|경우|후|뒤|고|며)$/.test(name)) return { end: `${name} 종료`, says: cut < 0 ? '' : says.slice(0, cut) };
    return { end: `${how ? `${how} ` : ''}종료`, says };
  }
  return null;
}
/** Splits at the places where one branch ends and the next begins, never inside parentheses. A comma does so only after a branch that already says where it goes, a slash without spaces only between two such branches. */
function branchesOf(text, known) {
  const parts = []; let depth = 0, from = 0;
  const cut = (to, next) => { const part = trimmed(text.slice(from, to)); if (part) parts.push(part); from = next; };
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    if ('([「'.includes(character)) depth += 1; else if (')]」'.includes(character)) depth = Math.max(0, depth - 1);
    if (depth) continue;
    if (character === ';' || (character === '/' && /\s/.test(text[index - 1] ?? '') && /\s/.test(text[index + 1] ?? ''))) cut(index, index + 1);
    else if (character === '.' && /[가-힣)\d]/.test(text[index - 1] ?? '') && /\s/.test(text[index + 1] ?? '')) cut(index, index + 1);
    // The comma of 1,000 stands inside a number.
    else if (character === ',' && /\d/.test(text[index - 1] ?? '') && /^\d{3}(?!\d)/.test(text.slice(index + 1))) continue;
    else if (character === ',' && destination(trimmed(text.slice(from, index)), known)) cut(index, index + 1);
    else if (character === '/' && destination(trimmed(text.slice(from, index)), known) && destination(trimmed(text.slice(index + 1).split(/[;/]/)[0]), known)) cut(index, index + 1);
  }
  cut(text.length, text.length);
  return parts;
}
/** Ways written the way a settled procedure writes them, "조건 → 3 / 조건 → 종료(이름)". They are read by their form alone, so nothing in a condition is taken for a step. */
function writtenWays(text, known) {
  const ways = text.split(' / ').map(part => {
    const cut = part.lastIndexOf('→'), to = part.slice(cut + 1).trim(), says = cut < 0 ? '' : part.slice(0, cut), step = known.get(label(to.replace(/\s*(?:단계|번)$/, ''))), end = to.match(/^종료(?:\s*\(([^()]+)\))?$/);
    // A condition with an arrow or a semicolon of its own holds more than one way.
    return /[→;]/.test(says) ? null : step !== undefined ? { step, says } : end ? { end: end[1]?.trim() ?? '종료', says } : null;
  });
  return ways.every(Boolean) ? ways : null;
}
// Text that names a step by its number, whether or not there is such a step.
const NAMES_STEP = /→\s*\d|\d\s*단계/;
const said = text => text.replace(/^[\s,→]+|[\s,→(]+$/g, '').replace(/\s*(?:후|뒤|뒤에|후에)$/, '').trim();

/**
 * The points and lines of a flow: its steps, the arrows between them, the ends branches lead to and the branches that
 * name no destination. Steps come in the order of their numbers. A step without a continuation goes on to the next
 * one; so does a step none of whose branches says where it goes, with those branches kept as notes beside it, because
 * the numbering is then the only statement about what follows. A branch that names a step there is none of says
 * where it goes, only wrongly: it stays a note and nothing is drawn in its stead.
 */
export function flowGraph(rows) {
  const steps = rows.every(step => step.order) ? rows.map((step, index) => [step, index]).sort(([left, a], [right, b]) => natural(left.order, right.order) || a - b).map(([step]) => step) : rows;
  const known = new Map(), names = new Map(), edges = [], ends = [], notes = [];
  steps.forEach((step, index) => {
    if (step.order && !known.has(label(step.order))) known.set(label(step.order), index);
    if (step.activity && !names.has(label(step.activity))) names.set(label(step.activity), index);
  });
  // Where step 2 is written as 2-1, 2-2 …, going to 2 means going to the first of them.
  steps.forEach((step, index) => { const parent = /^(\d+)-\d/.exec(label(step.order))?.[1]; if (parent && !known.has(parent)) known.set(parent, index); });
  steps.forEach((step, from) => {
    const goOn = () => { if (from + 1 < steps.length) edges.push({ from, to: from + 1, says: '' }); };
    if (!step.next) { goOn(); return; }
    const place = (to, says) => { if (to.step !== undefined) edges.push({ from, to: to.step, says }); else ends.push({ from, text: to.end, says }); };
    const written = writtenWays(step.next, known);
    if (written) { for (const way of written) place(way, said(way.says)); return; }
    let goes = false, claims = false;
    // Several orders or names alone in a list ("2, 3") are several branches.
    const listed = step.next.split(/[,/]|또는|및/).map(part => part.trim()).filter(Boolean), plain = listed.map(part => known.get(label(part.replace(/\s*(?:단계|번)$/, ''))) ?? names.get(label(part)));
    if (plain.every(target => target !== undefined)) { for (const to of plain) edges.push({ from, to, says: '' }); return; }
    for (const part of branchesOf(step.next, known)) {
      const to = destination(part, known) ?? (names.has(label(part)) ? { step: names.get(label(part)), says: '' } : null);
      if (to) { place(to, said(to.says)); goes = true; }
      else { notes.push({ from, text: part }); claims ||= NAMES_STEP.test(part); }
    }
    if (!goes && !claims) goOn();
  });
  return { steps: steps.map((step, index) => ({ order: step.order || String(index + 1), actor: step.actor ?? '', text: step.activity || step.order || '', row: step })), edges, ends, notes };
}
/** What a settled procedure still lacks to say who does what and what follows, in words for the person who fills it in. */
export function procedureGaps(rows) {
  const { edges, ends, notes } = flowGraph(rows), gaps = [], orders = new Set();
  for (const { order, actor, activity } of rows) {
    if (orders.has(label(order))) gaps.push(`${order}단계가 두 번 있습니다.`);
    orders.add(label(order));
    if (!activity) gaps.push(`${order}단계에 하는 일이 없습니다.`); else if (!actor) gaps.push(`${order}단계를 누가 하는지 없습니다.`);
  }
  for (const note of notes) gaps.push(`‘${note.text}’에서 어느 단계로 가는지 알 수 없습니다.`);
  // From the first step there has to be a way that ends.
  const reached = new Set([0]); for (const at of reached) for (const edge of edges) if (edge.from === at) reached.add(edge.to);
  if (![...reached].some(at => ends.some(end => end.from === at) || !edges.some(edge => edge.from === at))) gaps.push('업무가 끝나는 길이 없습니다.');
  return gaps;
}
