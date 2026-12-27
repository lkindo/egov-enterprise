// How the records of the item store are tied to each other (ADR-0055). A traceability table is read as a statement of
// fact, so a tie has to be something a person set or a document says. Two records that merely cite the same clause are
// kept apart from that: one clause often holds a whole table, and every row of it would be tied to every other.
import { REQUIREMENT_KIND, numbersOf } from './studio-catalog.mjs';
import { tokens } from './studio-index.mjs';

export const clauseKey = (sourceId, clauseId) => `${sourceId}/${clauseId}`;
/** Name comparison that ignores spacing, case and width. */
export const label = value => String(value ?? '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();

/** Whether a text names this very number: REQ-01 is not named where only REQ-010, XREQ-01, REQ-01-A or REQ-01.1 is. */
export const holdsNumber = (text, number) => numberAt(text, number) >= 0;
function numberAt(text, number) {
  for (let at = text.indexOf(number); number && at >= 0; at = text.indexOf(number, at + 1)) if (!/[A-Za-z0-9_-]/.test(text[at - 1] ?? '') && !/^(?:[A-Za-z0-9_]|-[A-Za-z0-9]|\.\d)/.test(text.slice(at + number.length))) return at;
  return -1;
}
/** The words with a figure in them that are left of a text once these names and numbers are taken out of it: REQ-99 of `REQ-01 REQ-99` where only REQ-01 is known. */
export function unknownNumbers(text, numbers, names = []) {
  let left = String(text ?? '');
  for (const name of names) left = left.replaceAll(name, ' ');
  // The longest first: SCR-01 is no part of SCR-01-A.
  for (const number of [...new Set(numbers)].sort((a, b) => b.length - a.length)) for (let at = numberAt(left, number); at >= 0; at = numberAt(left, number)) left = `${left.slice(0, at)} ${left.slice(at + number.length)}`;
  return [...new Set(left.match(/[\p{L}\p{N}][\p{L}\p{N}._-]*/gu) ?? [])].filter(word => /\d/.test(word));
}
const NUMBER = /^[A-Z][A-Z0-9]*(?:-[A-Z][A-Z0-9]*)*-\d+$/;
/** Two names read alike when most of the shorter one is in the other. */
const alike = (left, right) => { const [few, many] = left.size <= right.size ? [left, right] : [right, left]; return few.size > 1 && [...few].filter(token => many.has(token)).length >= few.size * ALIKE; };
const ALIKE = 0.6;
const SHORT_NAME = 4;
const bare = value => value.replace(/[`*]/g, '').trim();
const series = number => number.slice(0, number.indexOf('-'));
const split = number => { const at = number.lastIndexOf('-') + 1; return [number.slice(0, at), number.slice(at)]; };
/**
 * The numbers of a table cell that holds nothing but numbers, or null. `REQ-01·02` and `REQ-01~04` are read the way
 * they are written; a range becomes a test because it may name numbers no record has.
 */
export function cellNumbers(cell) {
  const words = bare(cell).split(/\s*[,、·/;]\s*|\s+/).filter(Boolean), found = []; let prefix = '';
  if (!words.length) return null;
  for (const word of words) {
    const [first, last, more] = word.split(/[~～]/);
    if (more !== undefined) return null;
    const from = NUMBER.test(first) ? first : prefix && /^\d+$/.test(first) ? prefix + first : null;
    if (!from) return null;
    prefix = split(from)[0];
    if (last === undefined) { found.push(from); continue; }
    const to = NUMBER.test(last) ? split(last) : /^\d+$/.test(last) ? [prefix, last] : null;
    if (!to || to[0] !== prefix) return null;
    found.push({ prefix, from: Number(split(from)[1]), to: Number(to[1]) });
  }
  return found;
}
/** Lines of each document in order. A table row cut in two by a clause boundary is put back together. */
function documentLines(clauses) {
  const documents = new Map();
  for (const clause of clauses.values()) {
    if (!documents.has(clause.sourceId)) documents.set(clause.sourceId, []);
    const lines = documents.get(clause.sourceId), [first, ...rest] = clause.text.split('\n'), last = lines.at(-1);
    if (last?.startsWith('|') && !last.trimEnd().endsWith('|') && !first.startsWith('|')) lines[lines.length - 1] += first; else lines.push(first);
    for (const line of rest) lines.push(line);
  }
  return [...documents.values()].flat();
}
/**
 * Pairs of numbers a document ties: a table row whose first number cell holds one number is about that record, and
 * the numbers alone in its other cells are the records it goes with. A cell that lists numbers of several series, as
 * a step of a process does, puts those side by side; numbers of one series (PROC-A-01, PROC-B-01) are only a list. Numbers inside a sentence tie nothing.
 */
function numberTies(clauses, known) {
  const ties = new Map(), tie = (left, right) => { if (left === right) return; for (const [a, b] of [[left, right], [right, left]]) { if (!ties.has(a)) ties.set(a, new Set()); ties.get(a).add(b); } };
  if (!known.size) return ties;
  const ranges = [...known].map(number => [number, ...split(number)]);
  const named = entry => typeof entry === 'string' ? known.has(entry) ? [entry] : [] : ranges.filter(([, prefix, digits]) => prefix === entry.prefix && Number(digits) >= entry.from && Number(digits) <= entry.to).map(([number]) => number);
  for (const line of documentLines(clauses)) {
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').slice(1).map(cellNumbers).filter(Boolean);
    for (const cell of cells) { const listed = cell.flatMap(named); for (const left of listed) for (const right of listed) if (series(left) !== series(right)) tie(left, right); }
    if (cells.length < 2 || cells[0].length !== 1 || !known.has(cells[0][0])) continue;
    for (const other of cells.slice(1).flat().flatMap(named)) tie(cells[0][0], other);
  }
  return ties;
}

/** Fields that name another record: kind, field, the column when the field is a table, and the kind it names. */
const REFERENCES = [
  ['menu-tree', 'screen', null, 'screen-def'], ['program-list', 'screen', null, 'screen-def'], ['program-list', 'tables', null, 'table-def'],
  ['screen-def', 'process', null, 'process-def'], ['process-def', 'entityUsage', 'entity', 'entity-def'], ['table-def', 'entity', null, 'entity-def'],
];


/**
 * Finds the records of a kind a text names: those whose number stands in it, or else those it is the name of. `named`
 * takes the text for one whole name only, and `numbers` are all there are.
 */
export function recordFinder(items) {
  const numbered = items.flatMap(item => numbersOf(item).map(number => [number, item])), byName = new Map();
  for (const item of items) { const name = label(item.name); if (!byName.has(name)) byName.set(name, []); byName.get(name).push(item); }
  const named = text => byName.get(label(text)) ?? [];
  return Object.assign(text => { const written = String(text ?? ''), found = numbered.filter(([number]) => holdsNumber(written, number)).map(([, item]) => item); return [...new Set([...named(written), ...found])]; }, { named, numbers: numbered.map(([number]) => number) });
}

/**
 * Trace between records. The returned function gives what a record is tied to:
 *  - a link a person set, in either direction
 *  - a row of a document that puts the numbers of both records side by side
 *  - a field of one that names the other
 *  - the requirements of the screen a program or a menu opens
 *  - the same sentence or table row, when both records are named in it
 *  - where nothing firmer ties one of the two to such a record: names that read alike over the same clause, or a clause
 *    no other record of either kind cites
 * `near` gives the records of another kind that only cite the same clause: something to look at, not a tie. Records of
 * a deliverable that is switched off and retired records are left out of both, and so are two records a person said
 * have nothing to do with each other (`apart`). `holds` limits an answer to records a document may name: what is tied
 * through a screen is then tied only through one of those.
 */
export function createRelations(studio, clauses = new Map()) {
  const visible = item => item.status !== 'retired' && (item.kind === REQUIREMENT_KIND || studio.enabled.includes(item.kind));
  const items = studio.items.filter(visible), byId = new Map(items.map(item => [item.id, item])), order = new Map(items.map((item, index) => [item.id, index]));
  const tied = new Map(items.map(item => [item.id, new Set()])), through = new Map(items.map(item => [item.id, new Map()]));
  const apart = (left, right) => byId.get(left).apart?.includes(right) || byId.get(right).apart?.includes(left);
  const tie = (left, right) => { if (left === right || !byId.has(left) || !byId.has(right) || apart(left, right)) return; tied.get(left).add(right); tied.get(right).add(left); };
  for (const item of items) for (const id of item.links ?? []) tie(item.id, id);

  const byNumber = new Map();
  for (const item of items) for (const number of numbersOf(item)) { if (!byNumber.has(number)) byNumber.set(number, []); byNumber.get(number).push(item); }
  const ties = numberTies(clauses, new Set(byNumber.keys()));
  for (const [number, others] of ties) for (const left of byNumber.get(number)) for (const other of others) for (const right of byNumber.get(other)) tie(left.id, right.id);
  for (const same of byNumber.values()) for (const left of same) for (const right of same) if (left.kind !== right.kind) tie(left.id, right.id);

  const opens = [];
  for (const [kind, field, column, target] of REFERENCES) {
    if (!studio.enabled.includes(target)) continue;
    const find = recordFinder(items.filter(item => item.kind === target));
    for (const item of items) {
      if (item.kind !== kind) continue;
      const value = item.fields[field], names = column ? value.map(row => row[column]) : Array.isArray(value) ? value : [value];
      for (const other of names.filter(Boolean).flatMap(find)) { tie(item.id, other.id); if (target === 'screen-def' && tied.get(item.id).has(other.id)) opens.push([item.id, other.id]); }
    }
  }
  // A program or a menu serves the requirements of the screen it opens. The screen stays noted with such a tie, so that a document that may not name the screen does not show the tie either.
  for (const [id, screen] of opens) for (const other of [...tied.get(screen)]) if (byId.get(other).kind === REQUIREMENT_KIND && !tied.get(id).has(other) && !apart(id, other)) for (const [from, to] of [[id, other], [other, id]]) { if (!through.get(from).has(to)) through.get(from).set(to, new Set()); through.get(from).get(to).add(screen); }

  const byClause = new Map(), places = new Map();
  for (const item of items) for (const entry of item.evidence) { const key = clauseKey(entry.s, entry.c); if (!byClause.has(key)) byClause.set(key, []); byClause.get(key).push(item); }
  const linesOf = key => {
    if (!places.has(key)) places.set(key, (clauses.get(key)?.text ?? '').split(/\n+|(?<=[가-힣][.!?])\s+/).filter(line => line.trim()).map(line => ({ text: label(line), cells: new Set(line.split('|').map(cell => label(bare(cell)))) })));
    return places.get(key);
  };
  // A short name is an everyday word (접수, 부품), so it names the record only where it has a table cell to itself.
  const named = (item, line) => { const name = label(item.name); return name.length > SHORT_NAME ? line.text.includes(name) : line.cells.has(name); };
  const near = new Map(items.map(item => [item.id, new Set()])), guesses = [];
  for (const [key, citing] of byClause) {
    if (citing.length < 2) continue;
    const kinds = {}; for (const item of citing) kinds[item.kind] = (kinds[item.kind] ?? 0) + 1;
    const lines = linesOf(key), words = citing.map(item => new Set(tokens(item.name))), at = citing.map(item => lines.map((line, index) => named(item, line) ? index : -1).filter(index => index >= 0));
    for (let left = 0; left < citing.length; left++) for (let right = left + 1; right < citing.length; right++) {
      const a = citing[left], b = citing[right];
      if (a.kind === b.kind) continue;
      if (at[left].some(index => at[right].includes(index))) tie(a.id, b.id);
      else { near.get(a.id).add(b.id); near.get(b.id).add(a.id); if ((kinds[a.kind] === 1 && kinds[b.kind] === 1) || alike(words[left], words[right])) guesses.push([a, b]); }
    }
  }
  // What only looks tied stands in where one of the two has nothing firmer of that kind.
  const has = (item, kind) => [...tied.get(item.id), ...through.get(item.id).keys()].some(id => byId.get(id).kind === kind);
  for (const [a, b] of guesses.filter(([a, b]) => !has(a, b.kind) || !has(b, a.kind))) tie(a.id, b.id);
  const listed = ids => [...ids].sort((left, right) => order.get(left) - order.get(right)).map(id => byId.get(id));
  const related = (item, holds = () => true) => listed(new Set([...tied.get(item.id) ?? [], ...[...through.get(item.id) ?? []].filter(([, screens]) => [...screens].some(id => holds(byId.get(id)))).map(([id]) => id)])).filter(holds);
  related.near = item => listed([...near.get(item.id) ?? []].filter(id => !tied.get(item.id).has(id) && !through.get(item.id).has(id) && !apart(item.id, id)));
  return related;
}
export const relatedItems = (studio, item, clauses) => createRelations(studio, clauses)(item);
