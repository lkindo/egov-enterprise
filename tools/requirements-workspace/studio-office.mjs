// Word and Excel files of the deliverables (ADR-0055). A document arrives as blocks — headings, texts, tables and
// pictures — or as sheets, and everything about how it looks is decided here, so every deliverable looks the same.
import JSZip from 'jszip';
import { xml as esc } from './public/studio-diagram.mjs';

const FONT = '맑은 고딕', INK = '1F2937', SHADE = 'E2E8F0', EDGE = 'A0AEC0', MUTED = '475569';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const RELATIONS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const relations = list => `${HEAD}<Relationships xmlns="${PACKAGE}/relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${RELATIONS}/${type}" Target="${target}"/>`).join('')}</Relationships>`;
const contentTypes = list => `${HEAD}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>${list.map(([part, type]) => `<Override PartName="${part}" ContentType="application/vnd.openxmlformats-officedocument.${type}+xml"/>`).join('')}</Types>`;
const pack = zip => zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });

const across = text => [...text].reduce((sum, character) => sum + (character > '\u1100' ? 2 : 1), 0);
/** Column widths in characters from what the columns hold: short codes stay narrow, sentences share the rest, and one long cell in ten does not widen its column. */
export function columnWidths(head, rows, least = 8, most = 52) {
  return head.map((name, column) => {
    const lines = rows.slice(0, 400).flatMap(row => String(row[column] ?? '').split('\n')).map(across).sort((left, right) => left - right), usual = lines[Math.floor(lines.length * 0.9)] ?? 0, mean = lines.length ? lines.reduce((sum, size) => sum + size, 0) / lines.length : 0;
    return Math.min(most, Math.max(least, across(String(name)) + 3, Math.min(24, usual + 2), Math.round(mean * 1.15)));
  });
}

/* ---------- Word ---------- */
const WORD = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${RELATIONS}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"`;
// Room for text on an A4 page, in twentieths of a point and in pixels for the height.
const ROOM = { portrait: 9638, landscape: 14570 }, TALL = { portrait: 800, landscape: 520 };
const spacing = (before, after, line = 276) => `<w:spacing w:before="${before}" w:after="${after}" w:line="${line}" w:lineRule="auto"/>`, size = points => `<w:sz w:val="${points * 2}"/><w:szCs w:val="${points * 2}"/>`;
const BOLD = '<w:b/><w:bCs/>', CENTER = '<w:jc w:val="center"/>', tint = value => `<w:color w:val="${value}"/>`;
const STYLES = [
  ['Heading1', 'heading 1', `<w:keepNext/>${spacing(360, 160)}<w:outlineLvl w:val="0"/>`, BOLD + size(16)], ['Heading2', 'heading 2', `<w:keepNext/>${spacing(300, 120)}<w:outlineLvl w:val="1"/>`, BOLD + size(13)], ['Heading3', 'heading 3', `<w:keepNext/>${spacing(200, 80)}<w:outlineLvl w:val="2"/>`, BOLD + size(10.5)],
  ['Title', 'Title', spacing(0, 480) + CENTER, BOLD + size(28)], ['CoverProject', 'Cover Project', spacing(3600, 240) + CENTER, size(14) + tint(MUTED)], ['CoverLine', 'Cover Line', spacing(0, 60) + CENTER, size(11)], ['ContentsTitle', 'Contents Title', `<w:pageBreakBefore/>${spacing(0, 160)}`, BOLD + size(14)],
  ['TOC1', 'toc 1', spacing(80, 40), BOLD], ['TOC2', 'toc 2', `${spacing(0, 20)}<w:ind w:left="284"/>`, ''], ['Cell', 'Cell', spacing(0, 0, 252), size(9)], ['CellHead', 'Cell Head', spacing(0, 0, 252), BOLD + size(9)], ['Gap', 'Gap', spacing(0, 0, 200), size(6)],
  ['Picture', 'Picture', spacing(60, 60, 240) + CENTER, ''], ['Caption', 'caption', spacing(0, 160) + CENTER, size(8.5) + tint(MUTED)], ['Note', 'Note', spacing(0, 100), size(8.5) + tint(MUTED)], ['ListItem', 'List Item', spacing(0, 40), ''], ['Header', 'header', spacing(0, 0), size(8) + tint('64748B')],
];
const run = text => String(text ?? '').split('\n').map((line, index) => `${index ? '<w:r><w:br/></w:r>' : ''}<w:r><w:t xml:space="preserve">${esc(line)}</w:t></w:r>`).join('');
const paragraph = (text, style, extra = '') => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${extra}</w:pPr>${run(text)}</w:p>`;
/** Shares a page between columns. Narrow columns hold numbers and codes, which read badly when broken, so they keep their width and the others give way. */
function shared(room, characters) {
  const narrow = 14, unit = 96, kept = characters.map(width => width <= narrow ? width * unit + 180 : 0), rest = characters.map(width => width > narrow ? width : 0), left = room - kept.reduce((sum, width) => sum + width, 0), total = rest.reduce((sum, width) => sum + width, 0);
  return total && left > room / 3 ? kept.map((width, column) => width || Math.round(rest[column] / total * left)) : spread(room, characters);
}
const spread = (room, weights) => { const total = weights.reduce((sum, weight) => sum + weight, 0); return weights.map(weight => Math.round(weight / total * room)); };
/** The head of a table stays with its first row, and a short table that describes one thing stays on one page. */
function wordTable(widths, head, rows, shaded) {
  const whole = !head && rows.length <= 10 && rows.flat().join('').length < 1200;
  const cell = (value, column, strong, keep) => `<w:tc><w:tcPr><w:tcW w:w="${widths[column]}" w:type="dxa"/>${strong ? `<w:shd w:val="clear" w:color="auto" w:fill="${SHADE}"/>` : ''}</w:tcPr>${String(value ?? '').split('\n').map(line => paragraph(line, strong ? 'CellHead' : 'Cell', keep ? '<w:keepNext/>' : '')).join('')}</w:tc>`;
  // A row of a page or more has to be allowed to break.
  const line = (row, first, keep = first) => `<w:tr><w:trPr>${first || row.join('').length < 900 ? '<w:cantSplit/>' : ''}${first ? '<w:tblHeader/>' : ''}</w:trPr>${row.map((value, column) => cell(value, column, first || shaded(column), keep)).join('')}</w:tr>`;
  return `<w:tbl><w:tblPr><w:tblW w:w="${widths.reduce((sum, width) => sum + width, 0)}" w:type="dxa"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(side => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="${EDGE}"/>`).join('')}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="50" w:type="dxa"/><w:left w:w="90" w:type="dxa"/><w:bottom w:w="50" w:type="dxa"/><w:right w:w="90" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${widths.map(width => `<w:gridCol w:w="${width}"/>`).join('')}</w:tblGrid>${head ? line(head, true) : ''}${rows.map((row, index) => line(row, false, whole && index < rows.length - 1)).join('')}</w:tbl>${paragraph('', 'Gap')}`;
}
/**
 * `document`: `{ title, project, version, date, facts, history, wide, blocks }`; without `history` its part is left out. A block is `{ heading, text, page }`,
 * `{ text, note }`, `{ list }`, `{ facts, pairs }`, `{ head, rows }` or `{ image: { png, width, height }, caption }`.
 */
export async function wordFile({ title, project, version, date, facts, history, wide = false, blocks }) {
  const zip = new JSZip(), images = [], room = ROOM[wide ? 'landscape' : 'portrait'], tall = TALL[wide ? 'landscape' : 'portrait']; let id = 0;
  const image = ({ image: { png, width, height }, caption = '', most = tall }) => {
    const scale = Math.min(1, room / 15 / width, most / height), across_ = Math.round(width * scale * 9525), down = Math.round(height * scale * 9525), number = images.push(png), own = ++id;
    return `<w:p><w:pPr><w:pStyle w:val="Picture"/>${caption ? '<w:keepNext/>' : ''}</w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${across_}" cy="${down}"/><wp:docPr id="${own}" name="그림 ${own}" descr="${esc(caption || title)}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${own}" name="image${number}.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="image${number}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${across_}" cy="${down}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:ln w="6350"><a:solidFill><a:srgbClr val="${EDGE}"/></a:solidFill></a:ln></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>${caption ? paragraph(caption, 'Caption') : ''}`;
  };
  // The contents are written out as links, without page numbers, so they are right without Word having to update them.
  const contents = blocks.filter(block => block.heading && block.heading <= 2).map((block, index) => ({ ...block, mark: `part${index + 1}` })); let next = 0;
  const written = block => {
    if (block.heading) {
      const mark = block.heading <= 2 ? contents[next++].mark : null, own = ++id;
      return `<w:p><w:pPr><w:pStyle w:val="Heading${block.heading}"/>${block.page ? '<w:pageBreakBefore/>' : ''}</w:pPr>${mark ? `<w:bookmarkStart w:id="${own}" w:name="${mark}"/>` : ''}${run(block.text)}${mark ? `<w:bookmarkEnd w:id="${own}"/>` : ''}</w:p>`;
    }
    if (block.facts) { const pairs = block.pairs ?? 1; return wordTable(spread(room, Array.from({ length: pairs }, () => pairs > 1 ? [15, 35] : [17, 83]).flat()), null, Array.from({ length: Math.ceil(block.facts.length / pairs) }, (_, row) => Array.from({ length: pairs }, (unused, column) => block.facts[row * pairs + column] ?? ['', '']).flat()), column => column % 2 === 0); }
    if (block.head) return wordTable(block.widths ? spread(room, block.widths) : shared(room, columnWidths(block.head, block.rows)), block.head, block.rows, () => false);
    if (block.image) return image(block);
    if (block.list) return block.list.map(text => paragraph(text, 'ListItem', '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>')).join('');
    return paragraph(block.text, block.note ? 'Note' : '');
  };
  const own = blocks.map(written).join('');
  const front = [paragraph(project, 'CoverProject'), paragraph(title, 'Title'), paragraph(version, 'CoverLine'), paragraph(date, 'CoverLine'), paragraph('문서 정보', 'Heading1', '<w:pageBreakBefore/>'), wordTable(spread(room, [15, 35, 15, 35]), null, Array.from({ length: Math.ceil(facts.length / 2) }, (_, row) => [...facts[row * 2], ...facts[row * 2 + 1] ?? ['', '']]), column => column % 2 === 0),
    ...(history ? [paragraph('변경 이력', 'Heading1'), history.rows.length ? wordTable(shared(room, columnWidths(history.head, history.rows)), history.head, history.rows, () => false) : paragraph('아직 만든 기준선이 없습니다.')] : []),
    paragraph('차례', 'ContentsTitle'), ...contents.map(entry => `<w:p><w:pPr><w:pStyle w:val="TOC${entry.heading}"/></w:pPr><w:hyperlink w:anchor="${entry.mark}" w:history="1">${run(entry.text)}</w:hyperlink></w:p>`)].join('');
  const page = `<w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/><w:pgSz ${wide ? 'w:w="16838" w:h="11906" w:orient="landscape"' : 'w:w="11906" w:h="16838"'}/><w:pgMar w:top="1247" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="510" w:gutter="0"/><w:titlePg/></w:sectPr>`;
  zip.file('[Content_Types].xml', contentTypes([['/word/document.xml', 'wordprocessingml.document.main'], ...['styles', 'numbering'].map(name => [`/word/${name}.xml`, `wordprocessingml.${name}`]), ['/word/header.xml', 'wordprocessingml.header'], ['/word/footer.xml', 'wordprocessingml.footer']]));
  zip.file('_rels/.rels', relations([['document', 'officeDocument', 'word/document.xml']]));
  zip.file('word/_rels/document.xml.rels', relations([...['styles', 'numbering', 'header', 'footer'].map(name => [name, name, `${name}.xml`]), ...images.map((unused, index) => [`image${index + 1}`, 'image', `media/image${index + 1}.png`])]));
  images.forEach((png, index) => zip.file(`word/media/image${index + 1}.png`, png));
  zip.file('word/document.xml', `${HEAD}<w:document ${WORD}><w:body>${front}${own}${page}</w:body></w:document>`);
  zip.file('word/styles.xml', `${HEAD}<w:styles ${WORD}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${FONT}" w:eastAsia="${FONT}" w:hAnsi="${FONT}" w:cs="${FONT}"/>${tint(INK)}${size(10)}<w:lang w:val="ko-KR" w:eastAsia="ko-KR"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr>${spacing(0, 100)}</w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>${STYLES.map(([key, name, look, font]) => `<w:style w:type="paragraph" w:styleId="${key}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr>${look}</w:pPr><w:rPr>${font}</w:rPr></w:style>`).join('')}</w:styles>`);
  zip.file('word/numbering.xml', `${HEAD}<w:numbering ${WORD}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="360" w:hanging="240"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`);
  zip.file('word/header.xml', `${HEAD}<w:hdr ${WORD}>${paragraph([project, title, version].filter(Boolean).join('  |  '), 'Header', `<w:pBdr><w:bottom w:val="single" w:sz="4" w:space="4" w:color="${EDGE}"/></w:pBdr>`)}</w:hdr>`);
  zip.file('word/footer.xml', `${HEAD}<w:ftr ${WORD}><w:p><w:pPr><w:pStyle w:val="Header"/>${CENTER}</w:pPr><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:ftr>`);
  return pack(zip);
}

/* ---------- Excel ---------- */
const letters = column => { let name = ''; for (let rest = column + 1; rest; rest = Math.floor((rest - 1) / 26)) name = String.fromCharCode(65 + (rest - 1) % 26) + name; return name; };
const CELL_LIMIT = 32000;
/** `sheets`: `{ name, title, note, head, rows, freeze }`. Every text is written as text, so nothing in it runs as a formula. */
export async function excelFile({ sheets }) {
  const zip = new JSZip(), taken = new Set(), names = sheets.map(sheet => { const base = sheet.name.replace(/[\\/?*[\]:']/g, ' ').trim().slice(0, 28) || '목록'; let name = base; for (let count = 2; taken.has(name); count++) name = `${base} ${count}`; taken.add(name); return name; });
  const cell = (row, column, value, look) => {
    const at = `${letters(column)}${row}`;
    if (typeof value === 'number' && Number.isFinite(value)) return `<c r="${at}" s="${look}"><v>${value}</v></c>`;
    return value ? `<c r="${at}" s="${look}" t="inlineStr"><is><t xml:space="preserve">${esc(String(value).slice(0, CELL_LIMIT))}</t></is></c>` : `<c r="${at}" s="${look}"/>`;
  };
  sheets.forEach(({ title, note, head, rows, freeze = 2 }, index) => {
    const top = 4, last = letters(head.length - 1), from = letters(freeze);
    const lines = [`<row r="1" ht="26" customHeight="1">${cell(1, 0, title, 3)}</row>`, `<row r="2">${cell(2, 0, note, 4)}</row>`, `<row r="${top}" ht="33" customHeight="1">${head.map((name, column) => cell(top, column, name, 1)).join('')}</row>`, ...rows.map((row, line) => `<row r="${top + 1 + line}">${row.map((value, column) => cell(top + 1 + line, column, value, 2)).join('')}</row>`)];
    zip.file(`xl/worksheets/sheet${index + 1}.xml`, `${HEAD}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView workbookViewId="0" showGridLines="0"${index ? '' : ' tabSelected="1"'}><pane xSplit="${freeze}" ySplit="${top}" topLeftCell="${from}${top + 1}" activePane="bottomRight" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="16.5"/><cols>${columnWidths(head, rows).map((width, column) => `<col min="${column + 1}" max="${column + 1}" width="${width}" customWidth="1"/>`).join('')}</cols><sheetData>${lines.join('')}</sheetData>${rows.length ? `<autoFilter ref="A${top}:${last}${top + rows.length}"/>` : ''}<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/><headerFooter><oddFooter>&amp;C&amp;P / &amp;N</oddFooter></headerFooter></worksheet>`);
  });
  const font = (points, look = '') => `<font>${look.includes('b') ? '<b/>' : ''}<sz val="${points}"/>${look.includes('m') ? `<color rgb="FF${MUTED}"/>` : ''}<name val="${FONT}"/></font>`, fill = body => `<fill><patternFill ${body}</fill>`;
  zip.file('xl/styles.xml', `${HEAD}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="4">${font(10)}${font(10, 'b')}${font(14, 'b')}${font(9, 'm')}</fonts><fills count="3">${fill('patternType="none"/>')}${fill('patternType="gray125"/>')}${fill(`patternType="solid"><fgColor rgb="FF${SHADE}"/></patternFill>`)}</fills><borders count="2"><border/><border>${['left', 'right', 'top', 'bottom'].map(side => `<${side} style="thin"><color rgb="FF${EDGE}"/></${side}>`).join('')}</border></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="5"><xf/><xf fontId="1" fillId="2" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf><xf borderId="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf fontId="2" applyFont="1"/><xf fontId="3" applyFont="1"/></cellXfs></styleSheet>`);
  zip.file('xl/workbook.xml', `${HEAD}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${RELATIONS}"><sheets>${names.map((name, index) => `<sheet name="${esc(name)}" sheetId="${index + 1}" r:id="sheet${index + 1}"/>`).join('')}</sheets><definedNames>${names.map((name, index) => `<definedName name="_xlnm.Print_Titles" localSheetId="${index}">'${esc(name)}'!$4:$4</definedName>`).join('')}</definedNames></workbook>`);
  zip.file('xl/_rels/workbook.xml.rels', relations([...names.map((unused, index) => [`sheet${index + 1}`, 'worksheet', `worksheets/sheet${index + 1}.xml`]), ['styles', 'styles', 'styles.xml']]));
  zip.file('_rels/.rels', relations([['workbook', 'officeDocument', 'xl/workbook.xml']]));
  zip.file('[Content_Types].xml', contentTypes([['/xl/workbook.xml', 'spreadsheetml.sheet.main'], ['/xl/styles.xml', 'spreadsheetml.styles'], ...names.map((unused, index) => [`/xl/worksheets/sheet${index + 1}.xml`, 'spreadsheetml.worksheet'])]));
  return pack(zip);
}
