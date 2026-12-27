// Pictures the deliverables carry (ADR-0055): the flow of a process with a lane for each actor, and the tree of
// functions or menus. Both are drawn from the stored records each time a document is made, so a picture never says
// something else than the table under it. A picture is SVG, drawn the same way on the studio page and in the Word file.

const FONT = "'Malgun Gothic','Apple SD Gothic Neo','Noto Sans KR',sans-serif";
const INK = '#1f2937', LINE = '#64748b', MAIN = '#1d4ed8', SOFT = '#eff6ff', FRAME = '#cbd5e1';
const SIZE = 13, SIDE = 11.5, LEAD = 1.38;
/** Text as XML text. A control character or half of a surrogate pair would make the whole file or picture unreadable. */
export const xml = value => String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '\ufffd').replace(/[&<>"]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[character]));
const esc = xml;

/** Width of a text in ems. No font is measured, so it is an estimate that leans to the wide side. */
const ems = text => [...text].reduce((sum, character) => sum + (/[ᄀ-ᇿ　-鿿가-힣＀-￯]/.test(character) ? 1 : /[A-Z@#%&]/.test(character) ? 0.72 : /[il.,:;'|! ]/.test(character) ? 0.32 : 0.56), 0);
/** Lines of a text in a box: broken between words, after a middle dot, slash or comma and before a bracket, and inside a word only when it is wider than the box. */
export function wrap(text, width, size, most = 6) {
  const lines = []; let line = '';
  const parts = String(text ?? '').split(/\s+/).filter(Boolean).flatMap(word => word.split(/(?<=[·/,)])(?!$)|(?<=.)(?=\()/).map((part, index) => ({ part, glued: index > 0 })));
  for (const { part, glued } of parts) {
    const next = line ? `${line}${glued ? '' : ' '}${part}` : part;
    if (ems(next) * size <= width) { line = next; continue; }
    if (line) lines.push(line);
    let rest = part;
    while (ems(rest) * size > width && rest.length > 1) { let cut = rest.length; while (cut > 1 && ems(rest.slice(0, cut)) * size > width) cut -= 1; lines.push(rest.slice(0, cut)); rest = rest.slice(cut); }
    line = rest;
  }
  if (line) lines.push(line);
  if (lines.length > most) { lines.length = most; lines[most - 1] = `${lines[most - 1].slice(0, -1)}…`; }
  return lines;
}
const box = (x, y, width, height, look) => `<rect x="${x}" y="${y}" width="${width}" height="${height}" ${look}/>`;
const words = (lines, x, y, size, look = '') => lines.map((line, index) => `<text x="${x}" y="${y + index * size * LEAD}" font-size="${size}" ${look}>${esc(line)}</text>`).join('');
const stroke = (d, look = '') => `<path d="${d}" fill="none" stroke="${LINE}" stroke-width="1.4" ${look}/>`;
const drawing = (width, height, parts) => ({ width, height, svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" font-family="${FONT}" fill="${INK}">${box(0, 0, width, height, 'fill="#fff"')}${parts.join('')}</svg>` });

/**
 * A flow as lanes: one column for each actor in the order they first act, one step on each row. A step that asks a
 * question is a diamond with the question in it; another step with several ways on has a small diamond under it. Ways that end the flow or name no destination stand in a column at the right; ways
 * to a step other than the next run along the left edge. `open` leaves the last step without an end under it.
 */
export function flowPicture({ steps, edges: ways, ends, notes }, { unnamed = '담당 미정', open = false } = {}) {
  // Several conditions that lead to the same step share one arrow and are named on it one under another.
  const edges = [];
  for (const { from, to, says } of ways) { const known = edges.find(edge => edge.from === from && edge.to === to), own = says ? [says] : []; if (known) known.says.push(...own); else edges.push({ from, to, says: own }); }
  const named = (says, room) => says.flatMap(text => wrap(says.length > 1 ? `· ${text}` : text, room, SIDE, 4));
  // A last step that simply ends is closed under itself, not at the side.
  const last = steps.length - 1, plainEnd = ends.length && !edges.some(edge => edge.from === last) && ends.filter(end => end.from === last).length === 1 ? ends.find(end => end.from === last && !end.says) : undefined;
  const side = [...ends.filter(end => end !== plainEnd).map(end => ({ ...end, end: true })), ...notes], loops = edges.filter(edge => edge.to !== edge.from + 1);
  const out = from => edges.filter(edge => edge.from === from).length + ends.filter(end => end !== plainEnd && end.from === from).length;
  const lanes = [...new Set(steps.map(step => step.actor))], left = loops.length ? 30 + loops.length * 14 + (loops.some(edge => edge.says.length) ? 78 : 0) : 14, right = side.length ? 214 : 0;
  const lane = Math.max(150, Math.min(lanes.length === 1 ? 420 : 236, Math.floor((1000 - left - right) / lanes.length))), wide = Math.min(lane - 22, 300);
  const heads = lanes.map(name => wrap(name || unnamed, lane - 14, SIZE, 3)), top = 16 + Math.max(1, ...heads.map(lines => lines.length)) * SIZE * LEAD;
  const middle = step => left + lanes.indexOf(step.actor) * lane + lane / 2, edgeX = left + lanes.length * lane, sideX = edgeX + 14, track = edge => 12 + loops.indexOf(edge) * 14;
  // In the last lane a label ends before the column at the right, or before the edge of the picture.
  const beside = x => x + lane > edgeX ? Math.min(150, edgeX + (right ? 0 : 10) - x - 8) : 150;
  let y = top + 70;
  const placed = steps.map((step, at) => {
    const x = middle(step), asks = /[?？]$/.test(step.text), lines = wrap(step.text, asks ? Math.min(wide, 210) * 0.62 : wide - 44, SIZE, asks ? 3 : 6), height = asks ? 34 + lines.length * SIZE * LEAD * 1.45 : Math.max(38, 18 + lines.length * SIZE * LEAD), branches = !asks && out(at) > 1, back = loops.filter(edge => edge.from === at);
    // The first way back is labelled above its line, so a label of two lines pushes the diamond down.
    const tall = edge => Math.max(1, named(edge.says, Math.max(70, x - 26 - track(edge))).length), drop = branches && back.length ? (tall(back[0]) - 1) * 17 : 0, knot = y + height + 24 + drop;
    // Each further way back stands below the one before it, with room for its own label.
    const turns = back.map(() => 0); for (let turn = 1; turn < back.length; turn++) turns[turn] = turns[turn - 1] + Math.max(36, tall(back[turn]) * 16 + 4);
    let next = branches ? knot : y + height / 2;
    const items = side.filter(entry => entry.from === at).map(entry => {
      const said = wrap([entry.says, entry.end ? '' : entry.text].filter(Boolean).join(' '), right - 34, SIDE, 4), room = entry.end ? (said.length ? said.length * SIDE * LEAD + 6 : 0) + 26 : said.length * SIDE * LEAD + 12, item = { ...entry, said, y: next - 13, height: room };
      next += room + 8; return item;
    });
    const result = { ...step, asks, reach: asks ? Math.min(wide, 210) / 2 : wide / 2, at, x, y, lines, height, branches, knot, items, turns, exit: branches ? knot + 14 : y + height };
    const ahead = edges.find(edge => edge.from === at && edge.to === at + 1);
    // The arrow to a lane at the right turns below the last line of its label.
    const told = ahead ? named(ahead.says, beside(x)).length : 0, turnsRight = ahead && middle(steps[at + 1]) > x;
    y = Math.max(38, told && (turnsRight ? 19 + told * 16 : 6 + told * 16)) + Math.max(result.exit, items.length ? items.at(-1).y + items.at(-1).height : 0, back.length > 1 ? (branches ? knot : y + height / 2) + turns.at(-1) + 8 : 0);
    return result;
  });
  // A last step whose note says something about what follows is not closed: where it goes is not known.
  const closes = steps.length > 0 && !open && !out(last) && !notes.some(note => note.from === last), width = edgeX + right + 14, height = y + (closes ? 34 : -14);
  const parts = ['<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="#64748b"/></marker></defs>'];
  const arrow = d => parts.push(stroke(d, 'marker-end="url(#arrow)"')), said = (says, x, at, room, anchor = 'start') => { const lines = named(says, room); parts.push(words(lines, x, at - (anchor === 'end' ? (lines.length - 1) * SIDE * LEAD : 0), SIDE, `text-anchor="${anchor}" fill="#334155" paint-order="stroke" stroke="#fff" stroke-width="4"`)); };
  const pill = (x, at, text) => { const size = Math.max(74, Math.ceil(ems(text) * 12 + 26)); parts.push(box(x - size / 2, at, size, 24, `rx="12" fill="#fff" stroke="${INK}" stroke-width="1.4"`), `<text x="${x}" y="${at + 16.5}" font-size="12" font-weight="700" text-anchor="middle">${esc(text)}</text>`); };
  lanes.forEach((name, index) => { const x = left + index * lane; parts.push(box(x, 0, lane, height, `fill="${index % 2 ? '#fff' : '#f8fafc'}" stroke="${FRAME}"`), box(x, 0, lane, top, `fill="${name ? '#e2e8f0' : '#fef3c7'}" stroke="${FRAME}"`), words(heads[index], x + lane / 2, 8 + SIZE, SIZE, 'font-weight="700" text-anchor="middle"')); });
  if (right) parts.push(words(['종료·예외'], sideX, 8 + SIZE, SIZE, 'font-weight="700"'));
  if (placed.length) { pill(placed[0].x, top + 14, '시작'); arrow(`M${placed[0].x} ${top + 38}V${placed[0].y - 1}`); }
  for (const edge of loops) {
    const from = placed[edge.from], to = placed[edge.to], turn = loops.filter(other => other.from === edge.from).indexOf(edge), start = from.branches ? from.knot : from.y + from.height / 2 + (from.asks ? 0 : 6), at = start + from.turns[turn], x = from.branches ? from.x - 14 : from.x - from.reach, lead = x - (turn ? 9 : 0);
    arrow(`${turn ? `M${x} ${start}H${lead}V${at}` : `M${x} ${at}`}H${track(edge)}V${to.y + to.height / 2 - 5}H${to.x - to.reach - 1}`);
    if (edge.says.length) said(edge.says, lead - 6, at - 5, Math.max(70, lead - track(edge) - 12), 'end');
  }
  for (const edge of edges) if (edge.to === edge.from + 1) {
    const from = placed[edge.from], to = placed[edge.to];
    arrow(from.x === to.x ? `M${from.x} ${from.exit}V${to.y - 1}` : `M${from.x} ${from.exit}V${to.y - 17}H${to.x}V${to.y - 1}`);
    if (edge.says.length) said(edge.says, from.x + 8, from.exit + 13, beside(from.x));
  }
  for (const step of placed) {
    if (step.branches) parts.push(stroke(`M${step.x} ${step.y + step.height}V${step.knot - 14}`), `<path d="M${step.x} ${step.knot - 14}L${step.x + 14} ${step.knot}L${step.x} ${step.knot + 14}L${step.x - 14} ${step.knot}z" fill="#fff" stroke="${MAIN}" stroke-width="1.6"/>`);
    parts.push(step.asks ? `<path d="M${step.x} ${step.y}L${step.x + step.reach} ${step.y + step.height / 2}L${step.x} ${step.y + step.height}L${step.x - step.reach} ${step.y + step.height / 2}z" fill="#fffbeb" stroke="#b45309" stroke-width="1.5"/>` : box(step.x - wide / 2, step.y, wide, step.height, `rx="6" fill="${SOFT}" stroke="${MAIN}" stroke-width="1.4"`), `<text x="${step.asks ? step.x - step.reach * 0.62 : step.x - wide / 2 + 9}" y="${step.asks ? step.y + step.height * 0.24 : step.y + step.height / 2 + 4.5}" font-size="12" font-weight="700" fill="${step.asks ? '#b45309' : MAIN}">${esc(step.order)}</text>`,
      words(step.lines, step.x + (step.asks ? 0 : 12), step.y + step.height / 2 - (step.lines.length - 1) * SIZE * LEAD / 2 + 4.6, SIZE, 'text-anchor="middle"'));
    for (const item of step.items) {
      const x = step.branches ? step.x + 14 : step.x + step.reach, start = step.branches ? step.knot : step.y + step.height / 2, to = item.end ? item.y + item.height - 13 : item.y + 13, line = Math.abs(to - start) > 1 ? `M${x} ${start}H${sideX - 10}V${to}H${sideX}` : `M${x} ${start}H${sideX}`;
      if (item.end) { arrow(line); parts.push(words(item.said, sideX + 4, item.y + SIDE - 1, SIDE, 'fill="#334155"')); pill(sideX + Math.max(74, Math.ceil(ems(item.text) * 12 + 26)) / 2, item.y + item.height - 25, item.text); }
      else parts.push(stroke(line, 'stroke-dasharray="4 3"'), box(sideX, item.y, right - 26, item.height, 'rx="4" fill="#fff" stroke="#94a3b8" stroke-dasharray="4 3"'), words(item.said, sideX + 7, item.y + 6 + SIDE * 0.95, SIDE, 'fill="#334155"'));
    }
  }
  if (closes) { arrow(`M${placed[last].x} ${placed[last].exit}V${y - 1}`); pill(placed[last].x, y, plainEnd?.text ?? '종료'); }
  return drawing(Math.ceil(width), Math.ceil(height), parts);
}

/** A tree from left to right: `{ name, children }`. */
export function treePicture(root) {
  const text = 12.5, wide = 196, gap = 34, nodes = []; let y = 8, depths = 0;
  const place = (node, depth) => {
    depths = Math.max(depths, depth);
    const lines = wrap(node.name, wide - 18, text, 3), height = 12 + lines.length * text * LEAD, at = { x: 8 + depth * (wide + gap), lines, height, depth, children: [] };
    if (node.children.length) {
      const start = y; at.children = node.children.map(child => place(child, depth + 1));
      at.middle = Math.max(start + height / 2, (at.children[0].middle + at.children.at(-1).middle) / 2); y = Math.max(y, at.middle + height / 2 + 8);
    } else { at.middle = y + height / 2; y += height + 8; }
    nodes.push(at); return at;
  };
  place(root, 0);
  const fills = [MAIN, '#dbeafe', SOFT, '#fff'], parts = [];
  for (const node of nodes) if (node.children.length) { const x = node.x + wide + gap / 2, at = node.children.map(child => child.middle); parts.push(stroke(`M${node.x + wide} ${node.middle}H${x}M${x} ${Math.min(node.middle, at[0])}V${Math.max(node.middle, at.at(-1))}${at.map(middle => `M${x} ${middle}H${x + gap / 2}`).join('')}`)); }
  for (const node of nodes) parts.push(box(node.x, node.middle - node.height / 2, wide, node.height, `rx="5" fill="${fills[Math.min(node.depth, 3)]}" stroke="${node.depth ? '#93b4f5' : MAIN}" stroke-width="1.2"`), words(node.lines, node.x + wide / 2, node.middle - node.height / 2 + 6 + text * 0.98, text, `text-anchor="middle"${node.depth ? '' : ' font-weight="700" fill="#fff"'}`));
  return drawing(16 + (depths + 1) * wide + depths * gap, Math.ceil(y + 4), parts);
}
