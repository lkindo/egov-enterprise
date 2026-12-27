// Shape of a stored screen drawing (ADR-0080). A drawing is data: areas, the
// parts in them, the states a screen can be in, and what became of each
// requirement statement. Everything stored is what this normaliser returns, so
// a model reply or an edit can never put markup or an unknown part on a screen.
import { AREA_TYPES, PART_TYPES, RESULTS } from './public/studio-drawing.mjs';

export const DRAWING_LIMITS = { states: 10, areas: 24, parts: 80, samples: 6, checks: 300, name: 80, sample: 160, act: 400, why: 300, note: 400, path: 160, text: 2100, cited: 3, asks: 80 };
const HASH = /^[a-f0-9]{16}$/, ITEM = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/, CITED = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}(?:\/[A-Za-z0-9][A-Za-z0-9_.:-]{0,99})?$/;
const clean = (value, limit) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, limit).trim() : '';
const list = value => Array.isArray(value) ? value : [];
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
/** Keeps the ids entries already have and gives the next free number to the rest. */
function identified(entries, prefix) {
  const form = new RegExp(`^${prefix}[1-9]\\d{0,3}$`), taken = new Set();
  const given = entries.map(entry => { const id = form.test(entry.id ?? '') && !taken.has(entry.id) ? entry.id : null; if (id) taken.add(id); return id; });
  let next = Math.max(0, ...[...taken].map(id => Number(id.slice(prefix.length))));
  return entries.map((entry, index) => ({ entry, id: given[index] ?? `${prefix}${++next}` }));
}
/** States an entry names, in the order of the drawing. Naming every state says the same as naming none. */
function statesOf(values, states, whole) {
  const named = states.filter(state => list(values).includes(state.id)).map(state => state.id);
  return whole && named.length === states.length ? [] : named;
}
/** The layout of a screen: what is drawn, without what was compared. */
export function normalizeLayout(input) {
  const source = plain(input) ? input : {};
  const states = identified(list(source.states).filter(entry => plain(entry) && clean(entry.name, DRAWING_LIMITS.name)).slice(0, DRAWING_LIMITS.states), 's').map(({ entry, id }) => ({ id, name: clean(entry.name, DRAWING_LIMITS.name) }));
  const areas = identified(list(source.areas).filter(entry => plain(entry) && Object.hasOwn(AREA_TYPES, entry.type)).slice(0, DRAWING_LIMITS.areas), 'a').map(({ entry, id }) => ({ id, name: clean(entry.name, DRAWING_LIMITS.name), type: entry.type, side: entry.side ? 1 : 0, in: statesOf(entry.in, states, true) }));
  const order = new Map(areas.map((area, index) => [area.id, index]));
  const parts = identified(list(source.parts).filter(entry => plain(entry) && order.has(entry.area) && Object.hasOwn(PART_TYPES, entry.type) && clean(entry.name, DRAWING_LIMITS.name)).slice(0, DRAWING_LIMITS.parts), 'p').map(({ entry, id }) => ({
    id, area: entry.area, name: clean(entry.name, DRAWING_LIMITS.name), type: entry.type, need: entry.need ? 1 : 0,
    // The place of a sample is its row in a table, so an empty one in the middle stays.
    samples: list(entry.samples).slice(0, DRAWING_LIMITS.samples).map(value => clean(value, DRAWING_LIMITS.sample)).reduceRight((kept, value) => value || kept.length ? [value, ...kept] : kept, []),
    act: clean(entry.act, DRAWING_LIMITS.act), basis: entry.basis === 'doc' ? 'doc' : 'guess', why: clean(entry.why, DRAWING_LIMITS.why),
    at: [...new Set(list(entry.at).filter(value => CITED.test(value)))].slice(0, DRAWING_LIMITS.cited), in: statesOf(entry.in, states, true), off: statesOf(entry.off, states, false),
  }));
  return { path: clean(source.path, DRAWING_LIMITS.path), states, areas, parts: parts.map((part, index) => [part, index]).sort((left, right) => order.get(left[0].area) - order.get(right[0].area) || left[1] - right[1]).map(([part]) => part) };
}
/** What became of each requirement statement. References to parts or states that are gone are dropped. */
export function normalizeChecks(input, layout) {
  const parts = new Set(layout.parts.map(part => part.id)), states = new Set(layout.states.map(state => state.id)), seen = new Set();
  const usable = list(input).filter(entry => {
    const text = plain(entry) && ITEM.test(entry.r ?? '') && Object.hasOwn(RESULTS, entry.result) ? clean(entry.text, DRAWING_LIMITS.text) : '', key = `${entry?.r}\n${text}`;
    return text && !seen.has(key) && seen.add(key);
  }).slice(0, DRAWING_LIMITS.checks);
  return identified(usable, 'c').map(({ entry, id }) => {
    const lost = [...new Set(list(entry.lost).map(value => clean(value, DRAWING_LIMITS.name)).filter(Boolean))].slice(0, 6), note = clean(entry.note, DRAWING_LIMITS.note);
    return { id, r: entry.r, text: clean(entry.text, DRAWING_LIMITS.text), result: entry.result, parts: [...new Set(list(entry.parts))].filter(part => parts.has(part)),
      ...(states.has(entry.state) ? { state: entry.state } : {}), ...(note ? { note } : {}), ...(ITEM.test(entry.q ?? '') ? { q: entry.q } : {}), ...(lost.length ? { lost } : {}), ...(entry.by === 1 ? { by: 1 } : {}) };
  });
}
/** `far` names the requirements left out of the comparison as only distantly related, `cut` those whose findings the drawing had no more room for. */
export function normalizeDrawing(input) {
  const source = plain(input) ? input : {}, layout = normalizeLayout(source), known = new Set();
  const seen = list(source.seen).filter(entry => plain(entry) && ITEM.test(entry.i ?? '') && HASH.test(entry.h ?? '') && !known.has(entry.i) && known.add(entry.i)).map(entry => ({ i: entry.i, h: entry.h }));
  const asks = [...new Set(list(source.asks).filter(id => ITEM.test(id)))].slice(0, DRAWING_LIMITS.asks);
  const cut = [...new Set(list(source.cut).filter(id => ITEM.test(id) && !known.has(id)))], far = [...new Set(list(source.far).filter(id => ITEM.test(id) && !known.has(id) && !cut.includes(id)))];
  return { ...layout, checks: normalizeChecks(source.checks, layout), seen, ...(far.length ? { far } : {}), ...(cut.length ? { cut } : {}), ...(asks.length ? { asks } : {}), base: HASH.test(source.base ?? '') ? source.base : '', at: typeof source.at === 'string' ? source.at.slice(0, 40) : '', ...(source.edited === 1 ? { edited: 1 } : {}) };
}
/** Whether an edited layout was kept whole. What a person entered is saved as entered or not at all. */
export function keptWhole(input, layout) {
  const cells = [['name', DRAWING_LIMITS.name], ['act', DRAWING_LIMITS.act], ['why', DRAWING_LIMITS.why]];
  const long = (entry, keys) => keys.some(([key, limit]) => typeof entry[key] === 'string' && entry[key].replace(/\s+/g, ' ').trim().length > limit);
  return ['states', 'areas', 'parts'].every(key => Array.isArray(input?.[key]) && input[key].length === layout[key].length && !input[key].some(entry => long(entry, cells)))
    && !long(input, [['path', DRAWING_LIMITS.path]])
    && !input.parts.some(part => list(part.samples).length > DRAWING_LIMITS.samples || list(part.samples).some(value => String(value).trim().length > DRAWING_LIMITS.sample));
}
