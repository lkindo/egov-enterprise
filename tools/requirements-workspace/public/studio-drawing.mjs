// Vocabulary and picture of a screen drawing (ADR-0080). A drawing is stored as
// areas, parts and states, never as markup, so the studio screen and the exported
// document draw it with the same code and a change to a part changes the picture.
// This file runs in the browser and in Node; it reads nothing but its arguments.

export const AREA_TYPES = { search: '조회 조건', form: '입력', facts: '정보 표시', table: '표', notice: '안내', actions: '버튼 모음', dialog: '확인 창', picture: '그림·차트' };
export const PART_TYPES = {
  text: '글 입력', long: '여러 줄 입력', number: '숫자 입력', date: '날짜', range: '기간', select: '선택', radio: '하나 고르기', check: '체크', file: '파일 첨부',
  show: '표시', link: '링크', column: '표의 열', message: '안내 문구', image: '그림·차트', main: '주 버튼', button: '버튼', danger: '위험 버튼', row: '표 안 버튼',
};
/** What was found for one statement of a requirement. `open` is a statement the comparison gave no usable answer for. */
export const RESULTS = { missing: '빠짐', ask: '확인 필요', open: '판정 안 됨', shown: '반영', other: '다른 화면', outside: '그림 밖' };
const official = item => item.fields.code || item.fields.refs?.[0] || '';
/** Records in the order of the numbers the documents gave them; those without one stay behind them in the order they have. */
export const numbered = items => [...items].sort((left, right) => official(left) && official(right) ? official(left).localeCompare(official(right), 'en', { numeric: true }) : Number(!official(left)) - Number(!official(right)));
export const same = value => String(value ?? '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
/** Records that name their parent, in the order of the tree and with their place in it (1, 1.1, 1.1.2 …). A record whose parent is not in the list is a root. */
export function outline(items) {
  const names = new Set(items.map(item => same(item.name))), children = new Map(), seen = new Set(), result = [];
  for (const item of items) { const parent = names.has(same(item.fields.parent)) ? same(item.fields.parent) : ''; if (!children.has(parent)) children.set(parent, []); children.get(parent).push(item); }
  const walk = (list, prefix, depth) => {
    let at = 0;
    for (const item of list) {
      if (seen.has(item.id)) continue;
      seen.add(item.id); const place = `${prefix}${++at}`; result.push({ item, at: place, depth });
      if (depth < 8) walk(children.get(same(item.name)) ?? [], `${place}.`, depth + 1);
    }
  };
  walk(children.get('') ?? [], '', 0);
  // Records that only name each other as parents have no root of their own.
  walk(items.filter(item => !seen.has(item.id)), `${(children.get('') ?? []).length ? `${result.filter(entry => !entry.depth).length + 1}.` : ''}`, 0);
  return result;
}
/** Details of a requirement with what a person decided about it, which is stored in its note when the list is full. */
export const requirementDetails = item => item.note ? [...item.fields.details, `결정·메모: ${item.note}`] : item.fields.details;
/** The statements of a requirement, each compared with a screen on its own. */
export const requirementLines = item => [...new Set([item.fields.definition, ...requirementDetails(item), ...item.fields.constraints].filter(Boolean))];
const BUTTONS = ['main', 'button', 'danger'];
const esc = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));

/** A statement counts as shown only while every part it was found in is still on the screen. */
export const verdict = check => check.result === 'shown' && (check.lost?.length || !check.parts.length) ? 'missing' : check.result;
export const tally = drawing => { const count = Object.fromEntries(Object.keys(RESULTS).map(key => [key, 0])); for (const check of drawing.checks) count[verdict(check)] += 1; return count; };
/** Number of each part, in the order the parts are stored: area by area, top to bottom. */
export const partNumbers = drawing => new Map(drawing.parts.map((part, index) => [part.id, index + 1]));
const seenIn = (entry, state) => !entry.in.length || entry.in.includes(state);
/** Whether a part is on the screen in a state. An area that is hidden hides its parts. */
export function visibleParts(drawing, state) {
  const areas = new Map(drawing.areas.map(area => [area.id, area]));
  return drawing.parts.filter(part => seenIn(part, state) && seenIn(areas.get(part.area), state));
}
/** The states a part is on the screen in: its own, as far as the area it stands in is there too. None of them means it is never seen. */
export function statesShowing(drawing, part) {
  const area = drawing.areas.find(entry => entry.id === part.area);
  return drawing.states.map(state => state.id).filter(state => seenIn(part, state) && seenIn(area, state));
}
/** The first state in which one of these parts is on the screen, keeping the current one when it already shows one. */
export function stateShowing(drawing, ids, state) {
  const shows = candidate => visibleParts(drawing, candidate).some(part => ids.includes(part.id));
  return !ids.length || shows(state) ? state : drawing.states.map(entry => entry.id).find(shows) ?? state;
}

/**
 * The picture of a screen in one state. With `live` the numbers are buttons
 * that select a part; without it they are plain marks, as in a document. The
 * controls in the picture are drawn, not real: nothing in it can be typed in.
 */
export function sheetHtml(drawing, { name, state = drawing.states[0]?.id ?? null, picked = [], live = false }) {
  const numbers = partNumbers(drawing), shown = new Set(visibleParts(drawing, state).map(part => part.id)), lit = new Set(picked);
  const mark = part => {
    const number = numbers.get(part.id), style = `dw-no${part.basis === 'guess' ? ' dw-guess' : ''}`;
    return live ? `<button type="button" class="${style}" data-a="part-pick" data-v="${esc(part.id)}" aria-pressed="${lit.has(part.id)}" aria-label="${number}번 ${esc(part.name)}">${number}</button>` : `<span class="${style}">${number}</span>`;
  };
  const off = part => part.off.includes(state), sample = part => part.samples.find(Boolean) ?? '';
  const wrap = (part, html, style = '') => `<div class="dw-part ${style}${lit.has(part.id) ? ' dw-on' : ''}">${mark(part)}<div class="dw-body">${html}</div></div>`;
  const button = part => `<span class="dw-btn${part.type === 'main' ? ' dw-main' : part.type === 'danger' ? ' dw-danger' : ''}${off(part) ? ' dw-off' : ''}">${esc(sample(part) || part.name)}</span>`;
  const label = part => `<span class="dw-label">${esc(part.name)}${part.need ? ' <b>필수</b>' : ''}</span>`;
  function control(part) {
    const value = esc(sample(part)), locked = off(part) ? ' dw-off' : '';
    if (part.type === 'show') return `${label(part)}<span class="dw-value">${value || '-'}</span>`;
    if (part.type === 'link') return `${label(part)}<span class="dw-link">${value || esc(part.name)}</span>`;
    if (part.type === 'message') return `<span class="dw-message">${value || esc(part.name)}</span>`;
    if (part.type === 'image') return `<div class="dw-image"><strong>${esc(part.name)}</strong>${value ? `<span>${value}</span>` : ''}</div>`;
    if (part.type === 'check') return `<span class="dw-choice${locked}"><i></i>${esc(part.name)}</span>`;
    if (part.type === 'radio') return `${label(part)}<span class="dw-choices">${(part.samples.length ? part.samples : ['-']).map((entry, index) => `<span class="dw-choice dw-round${index ? '' : ' dw-set'}${locked}"><i></i>${esc(entry)}</span>`).join('')}</span>`;
    if (part.type === 'file') return `${label(part)}<span class="dw-row"><span class="dw-btn${locked}">파일 고르기</span><span>${value}</span></span>`;
    return `${label(part)}<span class="dw-box${part.type === 'select' ? ' dw-select' : part.type === 'long' ? ' dw-long' : ''}${locked}">${value || '&nbsp;'}</span>`;
  }
  const isButton = part => BUTTONS.includes(part.type) || part.type === 'row';
  const wide = part => ['long', 'message', 'image'].includes(part.type) ? 'dw-wide' : '';
  const buttons = parts => parts.length ? `<div class="dw-actions">${parts.map(part => wrap(part, button(part), 'dw-inline')).join('')}</div>` : '';
  function tableHtml(area, parts) {
    const columns = parts.filter(part => !BUTTONS.includes(part.type) && part.type !== 'message'), rows = Math.max(1, ...columns.map(part => part.samples.length));
    const cell = (part, row) => {
      const value = part.samples[row] ?? '';
      if (!value) return '-';
      return part.type === 'row' ? `<span class="dw-btn dw-small${off(part) ? ' dw-off' : ''}">${esc(value)}</span>` : part.type === 'link' ? `<span class="dw-link">${esc(value)}</span>` : part.type === 'check' ? '<span class="dw-choice"><i></i></span>' : esc(value);
    };
    return `${buttons(parts.filter(part => BUTTONS.includes(part.type)))}${parts.filter(part => part.type === 'message').map(part => wrap(part, control(part))).join('')}
      ${columns.length ? `<div class="dw-table"><table aria-label="${esc(area.name || '표')} 예시"><thead><tr>${columns.map(part => `<th scope="col"${lit.has(part.id) ? ' class="dw-on"' : ''}><span class="dw-head">${mark(part)}${esc(part.name)}</span></th>`).join('')}</tr></thead>
        <tbody>${Array.from({ length: rows }, (_, row) => `<tr>${columns.map(part => `<td${lit.has(part.id) ? ' class="dw-on"' : ''}>${cell(part, row)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : ''}`;
  }
  function areaHtml(area) {
    const parts = drawing.parts.filter(part => part.area === area.id && shown.has(part.id)), heading = area.name ? `<h4>${esc(area.name)}</h4>` : '';
    const body = !parts.length ? '<p class="dw-empty">이 영역에는 아직 요소가 없습니다.</p>'
      : area.type === 'table' ? tableHtml(area, parts)
      : area.type === 'actions' ? `${parts.filter(part => !isButton(part)).map(part => wrap(part, control(part))).join('')}${buttons(parts.filter(isButton))}`
      : `<div class="dw-grid">${parts.filter(part => !isButton(part)).map(part => wrap(part, control(part), wide(part))).join('')}</div>${buttons(parts.filter(isButton))}`;
    return `<section class="dw-area dw-${area.type}">${heading}${body}</section>`;
  }
  const areas = drawing.areas.filter(area => seenIn(area, state) && !(area.in.length === 0 && drawing.parts.some(part => part.area === area.id) && !drawing.parts.some(part => part.area === area.id && shown.has(part.id))));
  const page = [], windows = areas.filter(area => area.type === 'dialog');
  // An area placed at the side stands to the right of the area before it.
  for (const area of areas) if (area.type !== 'dialog') { if (area.side && page.length) page.at(-1).side.push(area); else page.push({ area, side: [] }); }
  return `<div class="dw-sheet">${drawing.path ? `<div class="dw-path">${esc(drawing.path)}</div>` : ''}<div class="dw-title">${esc(name)}</div>
    ${page.map(({ area, side }) => side.length ? `<div class="dw-pair"><div>${areaHtml(area)}</div><div>${side.map(areaHtml).join('')}</div></div>` : areaHtml(area)).join('')}
    ${windows.length ? `<div class="dw-window">${windows.map(areaHtml).join('')}</div>` : ''}</div>`;
}
