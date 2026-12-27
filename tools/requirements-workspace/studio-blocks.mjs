// The pieces a document is put together from (ADR-0055): headings, tables, facts and pictures as plain data. What a
// document holds is decided by whoever uses them; how the Word or Excel file looks is decided in studio-office.mjs.
import { columnsOf, numberOf } from './studio-catalog.mjs';
import { flowPicture } from './public/studio-diagram.mjs';
import { flowGraph, waysOf } from './public/studio-flow.mjs';

export const titled = item => `${numberOf(item)} ${item.name}`;
export const byNumber = (left, right) => numberOf(left).localeCompare(numberOf(right), 'en', { numeric: true });
export const lines = list => list.filter(Boolean).join('\n');
export const heading = (level, text, page = false) => ({ heading: level, text, ...(page ? { page } : {}) });
/** Name and value in two columns. A submission leaves out what a record does not hold, unless the reader has to see that it is empty. */
export const facts = (context, rows) => ({ facts: rows.filter(([, value, always]) => value || always || context.review).map(([name, value]) => [name, value || '-']) });
export const pairs = rows => ({ facts: rows.map(([name, value]) => [name, value || '-']), pairs: 2 });
export const table = (head, rows, widths) => ({ head, rows: rows.map(row => row.map(value => String(value ?? ''))), ...(widths ? { widths } : {}) });
/** The rows of a table field under its own column names. */
export const rowsTable = (spec, rows) => { const columns = columnsOf(spec, rows); return table(columns.map(([, name]) => name), rows.map(row => columns.map(([key]) => row[key]))); };

// Pixels a page leaves for a flow under the facts of its process, and on a page of its own.
const FLOW_ROOM = { beside: 600, alone: 850, wide: 642 };
/** The picture of a flow, then the same steps as a table that says who does what. */
export function flowBlocks(rows, name, level = 3) {
  const graph = flowGraph(rows), ways = waysOf(graph);
  if (!graph.steps.length) return [];
  const picture = flowPicture(graph), alone = picture.height * Math.min(1, FLOW_ROOM.wide / picture.width) > FLOW_ROOM.beside;
  // A column nobody filled is left out.
  const extra = [['screen', '화면'], ['inputs', '받는 것'], ['outputs', '내는 것'], ['note', '규칙·예외']].filter(([key]) => rows.some(row => row[key])), [does, then] = [[52, 28], [38, 25], [32, 22], [26, 16], [20, 14]][extra.length];
  return [heading(level, '순서도', alone), { picture, caption: `[그림] ${name}`, most: alone ? FLOW_ROOM.alone : FLOW_ROOM.beside }, heading(level, '처리 절차'),
    table(['단계', '누가', '하는 일', '다음 단계', ...extra.map(([, title]) => title)], graph.steps.map((step, at) => [step.order, step.actor || '확인 필요', /[?？]$/.test(step.text) ? `[판단] ${step.text}` : step.text, ways[at].join('\n'), ...extra.map(([key]) => step.row[key])]), [6, 14, does, then, ...extra.map(() => extra.length > 3 ? 12 : 13)])];
}
