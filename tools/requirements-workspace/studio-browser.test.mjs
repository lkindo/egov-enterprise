import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import JSZip from 'jszip';
import sharp from 'sharp';
import { createEmptyBacklogPack } from '../../scripts/export-deliverables-workspace.mjs';
import { initialRequirementsMetadata } from './engine.mjs';
import { startRequirementsServer } from './server.mjs';
import { createRequirementsStore } from './store.mjs';
import { createItem, initialStudio } from './studio-model.mjs';
import { context } from './test-fixtures/ai.mjs';
import { pipelineReply } from './test-fixtures/pipeline.mjs';
import { STUDIO_MODEL, classifyReply, extractReply, mergeReply, seedDesign, studioRunner } from './test-fixtures/studio.mjs';

const require = createRequire(new URL('../../frontend/package.json', import.meta.url));
const { chromium } = require('@playwright/test');
const { default: AxeBuilder } = await import(pathToFileURL(require.resolve('@axe-core/playwright')).href);
async function audit(page, label) {
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  assert.deepEqual(result.violations.map(item => ({ id: item.id, targets: item.nodes.map(node => node.target) })), [], label);
  if (process.env.REQUIREMENTS_TEST_SCREENSHOTS) {
    mkdirSync(process.env.REQUIREMENTS_TEST_SCREENSHOTS, { recursive: true });
    await page.screenshot({ path: join(process.env.REQUIREMENTS_TEST_SCREENSHOTS, `${label}.png`), fullPage: true });
  }
}
const first = ['[SFR:시설 예약 신청] 시민은 시설을 검색하고 예약을 신청한다. <function-tree:예약 신청> <screen-def:예약 신청 화면>', '<entity-def:예약> 예약 정보를 관리한다. 속성(예약번호, 이용 일시)', '[SFR:이용료 결제] 승인 후 24시간 안에 결제한다. <process-def:결제 처리>', '[PER:응답 시간] 조회는 3초 안에 응답한다.'].join('\n\n');
const second = ['[SFR:시설 예약 신청] 예약은 이용일 30일 전부터 신청한다.', '[SFR:시설 예약 신청] 하루에 두 번까지 신청한다.', '[SFR:시설 예약 신청] 신청 결과를 문자로 알린다.', '[SFR:예약 현황 통계] (미정) 담당자가 이용 현황을 조회한다.', '<entity-def:예약> 예약 식별 방법을 정한다.', '[SFR:이용료 결제] 승인 후 48시간 안에 결제한다.'].join('\n\n');
// One open point that a requirement, a function and an entity all carry.
const third = ['[SFR:알림 발송] (미결:알림 수단) 예약이 승인되면 알린다. <function-tree:알림 발송>', '<entity-def:알림> (미결:알림 수단) 알림 이력을 관리한다. 속성(알림번호)'].join('\n\n');
// The two documents name the identifier of the same entity differently.
const worded = request => { const reply = extractReply(request); for (const item of reply.items) if (item.name === '예약') item.fields.identifier = request.data.clauses.some(clause => clause.text.includes('식별 방법')) ? '예약ID' : '예약번호'; return reply; };
// The second document contradicts the first on when to pay, and also says something the first does not.
const receipt = '결제하면 영수증을 보낸다.';
const receipted = request => { const reply = classifyReply(request); for (const candidate of reply.candidates) if (candidate.details[0].includes('48시간')) candidate.details.push(receipt); return reply; };
const contradicted = request => { const reply = mergeReply(request); for (const decision of reply.decisions) if (request.data.candidates.find(candidate => candidate.k === decision.k).name === '이용료 결제' && decision.target) Object.assign(decision, { action: 'conflict', field: 'details', existing: '승인 후 24시간 안에 결제한다.', incoming: '승인 후 48시간 안에 결제한다.', note: '결제 기한이 다릅니다.' }); return reply; };
const file = (name, text) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(text) });

test('documents become requirements, deliverables and stories through the studio screen', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'synthetic-studio-browser-'));
  let app, browser;
  try {
    const studio = studioRunner({ overrides: { 'studio-classify': receipted, 'studio-extract': worded, 'studio-merge': contradicted } }), reading = { calls: 0, hold: false, release: null };
    app = await startRequirementsServer({ workspace, port: 0, contextProvider: async () => ({ ...context, screens: [{ route: '/reservations' }] }), aiRunner: async input => {
      if (input.request.phase !== 'reading') return studio(input);
      reading.calls += 1;
      // A held reading stands in for the minutes a real document can take, so the progress shown meanwhile can be checked.
      if (reading.hold) await new Promise(resolve => { reading.release = resolve; });
      return { output: pipelineReply(input.request), model: STUDIO_MODEL, effort: 'xhigh', usage: { inputTokens: 1, outputTokens: 1 } };
    } });
    browser = await chromium.launch({ headless: true });
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await page.goto(app.studioUrl);
    await page.getByRole('button', { name: '프로젝트 정보 입력', exact: true }).click();
    await page.getByLabel('사업 이름', { exact: true }).fill('합성 시설예약 구축');
    await page.getByLabel('사업 코드', { exact: true }).fill('SYNTHETIC-1');
    await page.getByRole('button', { name: '저장', exact: true }).click();
    await page.getByRole('heading', { name: '합성 시설예약 구축', exact: true }).waitFor();
    assert.equal(new URL(page.url()).hash, '#at=sources', 'the launch secret leaves the address bar, which holds the place instead');
    await audit(page, 'studio-empty');

    // One dialog registers the file, reads it and goes on to the analysis.
    // `result` is the stage summary this document must produce. The finished heading alone is not a signal: an earlier run leaves the same heading on screen.
    // `whileReading` runs while the model is still reading the file, with the reading held.
    const add = async (name, text, result, whileReading) => {
      await page.getByRole('button', { name: '문서 추가', exact: true }).click();
      await page.getByLabel('문서 파일', { exact: true }).setInputFiles([file(name, text)]);
      await page.getByRole('button', { name: '등록 시작', exact: true }).click();
      await page.getByText('민감정보 안내와 모델 서비스 전송 동의에 모두 표시해야 시작할 수 있습니다.', { exact: true }).waitFor();
      await page.getByLabel(/문서 원문에 민감정보가 있을 수 있음을/).check();
      await page.getByLabel(/모델 서비스로 보내는 데 동의합니다/).check();
      if (whileReading) { reading.hold = true; await page.getByLabel(/글자 문서\(TXT·Markdown·HTML\)는 AI 판독 없이/).uncheck(); }
      await page.getByRole('button', { name: '등록 시작', exact: true }).click();
      // Released on failure too: a held reading would keep the server from closing and hide why the test failed.
      if (whileReading) try { await whileReading(); } finally { reading.hold = false; reading.release?.(); }
      await page.getByRole('cell', { name: new RegExp(name) }).waitFor();
      await page.getByRole('button', { name: result }).waitFor();
      await page.getByRole('heading', { name: '문서 분석 — 완료', exact: true }).waitFor();
      // What went well is folded, so the documents stand first.
      assert.equal(await page.getByText('AI 호출', { exact: true }).isVisible(), false);
    };
    await add('합성-제안요청서.txt', first, /^2\. 요구사항 확정 0 \/ 3건/);
    // A text document is split on this PC: the model is not asked to read it, and the result is listed per file.
    assert.equal(reading.calls, 0);
    await page.getByRole('heading', { name: '문서 등록 결과', exact: true }).waitFor();
    await page.getByText('완료 1건', { exact: true }).waitFor();
    await page.getByText('조각 4개', { exact: true }).waitFor();
    // How many documents there are is said, and a long list scrolls by itself under its own headings.
    await page.getByRole('heading', { name: '등록한 문서 1건', exact: true }).waitFor();
    const sources = page.getByRole('region', { name: '등록한 문서 목록', exact: true });
    assert.deepEqual(await sources.evaluate(list => { const row = list.querySelector('tbody tr'), head = list.querySelector('th'); for (let at = 0; at < 40; at++) row.after(row.cloneNode(true)); list.scrollTop = 500; const seen = [list.scrollTop, list.getBoundingClientRect().height <= innerHeight, Math.abs(head.getBoundingClientRect().top - list.getBoundingClientRect().top) <= 2]; while (row.nextSibling) row.nextSibling.remove(); list.scrollTop = 0; return seen; }), [500, true, true]);
    await audit(page, 'studio-sources');

    await page.getByRole('button', { name: /^2\. 요구사항/ }).click();
    await page.getByRole('button', { name: /^시설 예약 신청 초안/ }).click();
    await page.getByText('확정할 때 분류별 일련번호를 받습니다').waitFor();
    await page.getByRole('button', { name: '확정', exact: true }).click();
    await page.getByText('SFR-001 번호로 확정했습니다.').waitFor();
    await audit(page, 'studio-requirements');

    // The second document proposes a change to the confirmed requirement instead of editing it.
    await page.getByRole('button', { name: /^1\. 자료함/ }).click();
    // With the option off the model reads the file. While that takes its time the screen says which file is being read
    // and for how long, and the other stages show that registration is under way.
    await add('합성-회의록.txt', second, /^2\. 요구사항 확정 1 \/ 4건 · 쟁점 2/, async () => {
      await page.getByRole('heading', { name: '문서 등록 — 0 / 1건 끝남', exact: true }).waitFor();
      await page.getByText(/AI가 문서를 읽는 중/).first().waitFor();
      await page.locator('.st-files').getByText('읽는 중', { exact: true }).waitFor();
      // One file does not overflow the list, so the list is made short. The redraw that follows replaces the element, which the mark shows.
      // The page's CSP refuses an inline style element; a constructed sheet is allowed.
      await page.evaluate(() => { const sheet = new CSSStyleSheet(); sheet.replaceSync('.st-files{max-height:20px!important}'); document.adoptedStyleSheets = [sheet]; });
      // Found and moved in one step: a redraw between the two would leave the move on an element already replaced.
      await page.evaluate(() => { const list = document.querySelector('.st-files'); list.scrollTop = 9; list.dataset.before = ''; });
      await page.waitForFunction(() => { const list = document.querySelector('.st-files'); return list && !('before' in list.dataset); });
      assert.equal(await page.evaluate(() => document.querySelector('.st-files').scrollTop), 9, 'a redraw keeps the place a person scrolled to');
      await page.evaluate(() => { document.adoptedStyleSheets = []; });
      await audit(page, 'studio-registering');
      await page.getByRole('button', { name: /^2\. 요구사항/ }).click();
      await page.locator('#activity').getByText(/문서 등록 중 · 0 \/ 1건 끝남 · 합성-회의록\.txt · 경과 \d\d:\d\d/).waitFor();
      const before = await page.locator('#activity [data-since]').textContent();
      await page.waitForFunction(shown => document.querySelector('#activity [data-since]')?.textContent !== shown, before);
      await page.locator('#activity').getByRole('button', { name: '자료함에서 보기', exact: true }).click();
      await page.getByRole('heading', { name: '문서 등록 — 0 / 1건 끝남', exact: true }).waitFor();
      assert.equal(reading.calls, 1);
    });
    assert.equal(await page.locator('#activity').isHidden(), true);
    await page.getByRole('button', { name: /^2\. 요구사항/ }).click();
    await page.getByRole('button', { name: /^확인할 것 3$/ }).click();
    await page.getByRole('button', { name: /^시설 예약 신청 SFR-001/ }).click();
    await page.getByText('예약은 이용일 30일 전부터 신청한다.').first().waitFor();
    await page.getByRole('button', { name: '반영', exact: true }).first().click();
    await page.getByText('변경 제안을 반영했습니다.').waitFor();
    // What is left is applied together.
    await page.getByText('변경 제안 2건', { exact: true }).waitFor();
    await page.getByRole('button', { name: '제안 모두 반영', exact: true }).click();
    await page.getByText('제안 2건을 모두 반영했습니다.').waitFor();
    assert.deepEqual([await page.getByRole('button', { name: '반영', exact: true }).count(), await page.getByRole('button', { name: '제안 모두 반영', exact: true }).count()], [0, 0]);
    for (const line of ['하루에 두 번까지 신청한다.', '신청 결과를 문자로 알린다.']) await page.locator('.st-spec').getByRole('listitem').getByText(line, { exact: true }).waitFor();
    // Keeping the present statement in a conflict does not lose what else the other document said.
    await page.getByRole('button', { name: /^이용료 결제 초안/ }).click();
    // A conflict is told both on its record and among what the stage waits for.
    assert.equal(await page.getByText('결제 기한이 다릅니다.', { exact: true }).count(), 2);
    await page.locator('[data-record]').getByText('결제 기한이 다릅니다.', { exact: true }).waitFor();
    await page.getByText(/나중에 읽었다고 최신 결정은 아닙니다/).waitFor();
    await audit(page, 'studio-conflict');
    await page.getByRole('button', { name: '지금 내용 유지', exact: true }).click();
    await page.getByText('지금 내용을 유지하기로 기록했습니다. 나머지 내용은 변경 제안으로 남겼습니다.').waitFor();
    await page.locator('.st-warn').getByText(receipt, { exact: true }).waitFor();
    await page.getByRole('button', { name: '반영', exact: true }).click();
    await page.getByText('변경 제안을 반영했습니다.').waitFor();
    for (const line of ['승인 후 24시간 안에 결제한다.', receipt]) await page.locator('.st-spec').getByRole('listitem').getByText(line, { exact: true }).waitFor();
    assert.equal(await page.getByText('승인 후 48시간 안에 결제한다.', { exact: true }).count(), 0, 'the declined statement does not come back');
    await page.getByRole('button', { name: /^예약 현황 통계 초안/ }).click();
    assert.equal(await page.getByRole('button', { name: '확정', exact: true }).isDisabled(), true, 'an open question blocks confirmation');
    await page.getByRole('button', { name: '답변하기', exact: true }).click();
    const answer = page.getByLabel('답변', { exact: true });
    await answer.fill('가'.repeat(401));
    await page.getByRole('button', { name: '저장', exact: true }).click();
    await page.getByText(/답변은 400자까지/).waitFor();
    assert.equal(await answer.inputValue(), '가'.repeat(401));
    assert.deepEqual(errors.splice(0), ['Failed to load resource: the server responded with a status of 400 (Bad Request)']);
    await answer.fill('시설 담당자만 조회한다.');
    await page.getByRole('button', { name: '저장', exact: true }).click();
    await page.getByText('답변을 기록했습니다.').waitFor();
    // Another window rewrites one of the three drafts before this screen is drawn again. The bulk confirmation names
    // what this screen showed, so nothing is confirmed, and the screen shows the records as they are now.
    const session = await (await fetch(`${app.url}/api/session`, { headers: { 'x-requirements-launch': app.launchSecret } })).json();
    const headers = { 'x-workspace-token': session.token, 'content-type': 'application/json' };
    const confirmedCount = async () => (await (await fetch(`${app.url}/api/studio`, { headers })).json()).items.filter(item => item.status === 'confirmed').length;
    const other = await (await fetch(`${app.url}/api/studio`, { headers })).json(), draft = other.items.find(item => item.name === '예약 현황 통계');
    assert.equal((await fetch(`${app.url}/api/action`, { method: 'POST', headers, body: JSON.stringify({ revision: other.revision, action: 'studio.item.save', payload: { id: draft.id, name: draft.name, fields: { ...draft.fields, definition: '다른 창에서 고친 정의' }, rev: draft.rev } }) })).status, 200);
    await page.getByRole('button', { name: /^검토 가능한 초안 3건 모두 확정$/ }).click();
    // Undone one by one only, so what would be confirmed is listed first.
    await page.locator('#dialog').getByRole('listitem').nth(2).waitFor();
    await page.getByRole('button', { name: '3건 확정', exact: true }).click();
    await page.getByText('화면에 보인 뒤에 항목이 바뀌었습니다. 아무것도 바꾸지 않았습니다. 지금 내용을 확인한 뒤 다시 해 주세요.').waitFor();
    // The screen is drawn again at once, not at the next poll (15 seconds away while nothing is running).
    await page.getByText('다른 창에서 고친 정의').first().waitFor({ timeout: 5000 });
    assert.equal(await confirmedCount(), 1, 'a bulk confirmation that meets a changed record confirms none');
    assert.deepEqual(errors.splice(0), ['Failed to load resource: the server responded with a status of 409 (Conflict)']);
    await page.getByRole('button', { name: /^검토 가능한 초안 3건 모두 확정$/ }).click();
    await page.getByRole('button', { name: '3건 확정', exact: true }).click();
    await page.getByText('검토 가능한 초안을 확정했습니다.').waitFor();
    // How a requirement is verified is written in the requirement itself.
    await page.getByRole('button', { name: /^전체 \d+$/ }).click();
    await page.getByRole('button', { name: /^시설 예약 신청 SFR-001/ }).click();
    await page.getByRole('button', { name: '수정', exact: true }).click();
    await page.getByLabel('검증 방법·기준', { exact: true }).fill('신청하면 접수 번호가 보인다. 권한이 없는 사용자는 거부한다.');
    await page.getByRole('button', { name: '저장', exact: true }).click();
    await page.getByText('저장했습니다.', { exact: true }).waitFor();
    await page.getByRole('button', { name: '기준선 만들기', exact: true }).click();
    await page.getByRole('button', { name: '만들기', exact: true }).click();
    await page.getByText(/기준선 BL-1 ‘1차 요구사항 확정’ · 요구사항 4건/).waitFor();
    await page.getByRole('button', { name: '요구사항정의서 Word', exact: true }).click();
    const preview = page.getByRole('region', { name: '문서 내용', exact: true });
    await preview.getByRole('heading', { name: 'SFR-001 시설 예약 신청', exact: true }).waitFor();
    await audit(page, 'studio-document');
    // A document opens in its review edition; the submission edition is one press away and is what gets downloaded then.
    await page.getByRole('heading', { name: '요구사항정의서(검토용).docx', exact: true }).waitFor();
    await page.getByRole('button', { name: '제출용', exact: true }).click();
    await page.getByRole('heading', { name: '요구사항정의서.docx', exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: '제출용', exact: true }).getAttribute('aria-pressed'), 'true');
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Word로 내려받기', exact: true }).click()]);
    assert.equal(download.suggestedFilename(), '요구사항정의서.docx');
    const submitted = join(workspace, 'definition.docx');
    await download.saveAs(submitted);
    assert.match(await (await JSZip.loadAsync(readFileSync(submitted))).file('word/document.xml').async('string'), /SFR-001 시설 예약 신청/);
    await page.getByRole('button', { name: '닫기', exact: true }).click();

    // A word that a decision replaced is looked for in every record. Registering it shows where it is still written.
    await page.getByRole('button', { name: '바뀐 말 등록', exact: true }).click();
    await page.getByRole('button', { name: '저장', exact: true }).click();
    await page.getByText('찾을 말을 두 글자 이상 입력해 주세요.', { exact: true }).waitFor();
    assert.deepEqual(errors.splice(0), ['Failed to load resource: the server responded with a status of 400 (Bad Request)']);
    await page.getByLabel(/^찾을 말/).fill('예약정보');
    await page.getByLabel('바뀐 말', { exact: true }).fill('신청 정보');
    await page.getByLabel('메모', { exact: true }).fill('합성 결정');
    await page.getByRole('button', { name: '저장', exact: true }).click();
    await page.getByText('‘예약정보’이(가) 남은 항목 1건을 찾았습니다.', { exact: true }).waitFor();
    const words = page.locator('details[data-notes="terms"]');
    await words.getByText('예약 정보를 관리한다.').waitFor();
    await audit(page, 'studio-replaced-words');
    await words.getByRole('button', { name: '엔터티정의서 · 예약', exact: true }).click();
    await page.getByText('바뀐 말이 남아 있습니다', { exact: true }).waitFor();
    await audit(page, 'studio-replaced-word-on-record');
    await page.getByRole('button', { name: '그대로 둠', exact: true }).click();
    await page.getByText('그대로 두기로 기록했습니다. 그 문장이 바뀌면 다시 알립니다.', { exact: true }).waitFor();
    assert.equal(await page.getByText('바뀐 말이 남아 있습니다', { exact: true }).count(), 0);
    await page.getByRole('button', { name: /^2\. 요구사항/ }).click();
    await words.getByText('바뀐 말 점검 — 확인할 항목 0건', { exact: true }).waitFor();
    await words.getByText('그대로 둔 항목 1건', { exact: true }).waitFor();
    await words.getByRole('button', { name: '‘예약정보’ 지우기', exact: true }).click();
    await page.locator('#dialog').getByRole('button', { name: '지우기', exact: true }).click();
    await page.getByText('지웠습니다.', { exact: true }).waitFor();
    assert.equal(await words.count(), 0);

    await page.getByRole('button', { name: /^3\. 분석·설계 산출물/ }).click();
    // A long list of one deliverable is searched by anything its records hold, and an excluded record can be found and restored.
    await page.getByRole('button', { name: '기능분해도', exact: true }).click();
    const listed = () => page.locator('#artifact-list .st-name').allTextContents();
    assert.deepEqual(await listed(), ['예약 신청']);
    const search = page.getByLabel('산출물 항목 검색', { exact: true });
    await search.fill('없는 말');
    await page.getByText('조건에 맞는 항목이 없습니다.', { exact: true }).waitFor();
    assert.equal(await search.evaluate(input => input === document.activeElement), true, 'typing keeps the focus');
    await search.fill('예약신청');
    assert.deepEqual(await listed(), ['예약 신청']);
    await page.getByRole('button', { name: /^예약 신청 / }).click();
    await page.getByRole('button', { name: '제외', exact: true }).click();
    await page.getByText('제외했습니다. 내용과 근거는 보존하며 되살릴 수 있습니다.', { exact: true }).waitFor();
    assert.deepEqual(await listed(), []);
    await page.getByRole('button', { name: '제외 1', exact: true }).click();
    assert.deepEqual(await listed(), ['예약 신청']);
    await page.getByRole('button', { name: '되살리기', exact: true }).click();
    await page.getByText('초안으로 되살렸습니다.', { exact: true }).waitFor();
    await page.getByRole('button', { name: '전체 1', exact: true }).click();
    await search.fill('');
    await audit(page, 'studio-artifact-search');
    await page.getByRole('button', { name: '화면설계서', exact: true }).click();
    await page.getByRole('button', { name: /^예약 신청 화면/ }).click();
    await page.getByText(/필수 칸\(버튼·이벤트\)을 채워야 확정할 수 있습니다\./).waitFor();
    // A deliverable switched on later is drafted from clauses that were already tagged.
    await page.getByRole('button', { name: '프로세스정의서', exact: true }).click();
    await page.getByText(/관련된 조각 1개를 표시해 두었습니다/).waitFor();
    await page.getByRole('button', { name: '이 산출물 작성하기', exact: true }).click();
    await page.getByRole('button', { name: 'AI 분석 진행', exact: true }).click();
    await page.getByLabel(/문서 원문에 민감정보가 있을 수 있음을/).check();
    await page.getByLabel(/모델 서비스로 보내는 데 동의합니다/).check();
    await page.getByRole('button', { name: '시작', exact: true }).click();
    await page.getByRole('button', { name: /^3\. 분석·설계 산출물 4종 작성 중 · 평균 [1-9]/ }).click();
    await page.getByRole('button', { name: /^결제 처리/ }).click();
    await audit(page, 'studio-artifacts');
    // Sentences are not drawn as a procedure. Once it is put in order, the picture says who does what and how it ends.
    await page.getByText('처리 절차가 아직 정리되지 않았습니다', { exact: true }).waitFor();
    assert.equal(await page.getByRole('group', { name: '결제 처리 순서도' }).count(), 0);
    await page.getByRole('button', { name: '절차 정리', exact: true }).click();
    await page.getByLabel(/문서 원문에 민감정보가 있을 수 있음을/).check();
    await page.getByLabel(/모델 서비스로 보내는 데 동의합니다/).check();
    await page.getByRole('button', { name: '시작', exact: true }).click();
    const flow = page.getByRole('group', { name: '결제 처리 순서도', exact: true });
    for (const text of ['담당자', '처리되었는가?', '처리 완료']) await flow.getByText(text, { exact: true }).first().waitFor();
    await page.getByRole('button', { name: '다시 정리', exact: true }).click();
    // Putting it in order again replaces all of it, and the person is told so before asking.
    await page.getByText(/처리 절차, 예외 처리, 끝나는 조건이 모두 새것으로 바뀌고 되돌릴 수 없습니다/).waitFor();
    await page.getByRole('button', { name: '취소', exact: true }).click();
    await page.getByRole('cell', { name: '내용이 비어 있다. 담당자가 돌려보낸다.' }).or(page.getByText('담당자가 돌려보낸다.')).first().waitFor();
    await audit(page, 'studio-procedure');

    await page.getByRole('button', { name: '엔터티정의서', exact: true }).click();
    await page.getByRole('button', { name: /^예약 /, exact: false }).first().click();
    // The identifier is worded differently in the second document: a folded note, not counted as an issue, and the record can still be confirmed.
    await page.getByText('문서마다 표기가 다른 값 1건', { exact: true }).click();
    await page.getByText('‘식별자’ 값이 문서마다 다릅니다.', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: '확정', exact: true }).isEnabled(), true, 'a wording note does not block confirmation');
    await audit(page, 'studio-wording-note');
    // The screen is redrawn on every poll and on every selection; the note a person unfolded stays open across it.
    await page.getByRole('button', { name: /^예약 /, exact: false }).first().click();
    assert.equal(await page.locator('[data-record] details[data-notes]').first().getAttribute('open'), '', 'the unfolded note survives a redraw');
    await page.getByRole('button', { name: '다른 문서의 내용으로 바꿈', exact: true }).click();
    await page.getByText('다른 문서의 내용을 반영했습니다.').waitFor();
    await page.getByRole('cell', { name: '예약ID', exact: true }).waitFor();
    // A table is edited cell by cell. A row without its first cell is refused rather than dropped, and what is typed is not lost by one press.
    const attributes = page.getByRole('group', { name: '속성 *', exact: true }), cell = (row, name) => attributes.getByLabel(`속성 ${name}`, { exact: true }).nth(row), rows = await (async () => { await page.getByRole('button', { name: '수정', exact: true }).click(); return attributes.locator('tbody tr').count(); })();
    await page.getByRole('heading', { name: '엔터티 수정 — 예약', exact: true }).waitFor();
    await attributes.getByRole('button', { name: '속성 행 추가', exact: true }).click();
    await cell(rows, '설명').fill('승인|반려');
    await page.getByRole('button', { name: '저장', exact: true }).click();
    await page.locator('#dialog').getByText(`‘속성’ ${rows + 1}번째 행의 ‘속성명’이 비어 있습니다. 채우거나 그 행을 지워 주세요.`, { exact: true }).waitFor();
    await page.getByRole('button', { name: '취소', exact: true }).click();
    await page.locator('#dialog').getByText(/저장하지 않은 내용이 있습니다/).waitFor();
    // Cells copied from a spreadsheet are spread over the rows from where they are pasted.
    await cell(rows, '속성명').evaluate(box => { const clipboardData = new DataTransfer(); clipboardData.setData('text/plain', '처리상태\t승인|반려\tVARCHAR(10)\n처리일\t처리한 날\n'); box.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true })); });
    assert.deepEqual([await attributes.locator('tbody tr').count(), await cell(rows + 1, '속성명').inputValue()], [rows + 2, '처리일']);
    await audit(page, 'studio-edit');
    // Another record is linked by finding it, and nothing chosen before is cleared by it.
    await page.getByRole('searchbox', { name: '직접 연결할 요구사항·항목 찾기', exact: true }).fill('이용료결제');
    await page.keyboard.press('Enter');
    assert.equal(await page.getByRole('checkbox', { name: /^\[요구사항\] SFR-\d+ 이용료 결제$/ }).isChecked(), true);
    await page.getByRole('button', { name: '저장', exact: true }).click();
    await page.getByText('저장했습니다.').waitFor();
    for (const name of ['승인|반려', '처리일']) await page.getByRole('cell', { name, exact: true }).waitFor();
    await page.locator('.st-spec').getByRole('button', { name: /^SFR-\d+ 이용료 결제$/ }).first().waitFor();
    // Reloading the page stays at the record, going back leads to the one before, and the keyboard stays on the row it chose.
    const chosen = () => page.locator('[data-record] h2').textContent(), here = page.url();
    await page.reload();
    await page.locator('[data-record]').waitFor();
    assert.deepEqual([await chosen(), page.url()], ['예약', here]);
    const row = page.locator('#artifact-list .st-item').first(), id = await row.getAttribute('data-v');
    await row.evaluate(button => { button.dataset.before = ''; }); await row.focus(); await page.keyboard.press('Enter');
    assert.deepEqual(await page.evaluate(() => [document.activeElement.dataset.v, 'before' in document.activeElement.dataset]), [id, false], 'the keyboard stays on the row although the row is drawn again');
    await page.getByRole('button', { name: /^2\. 요구사항/ }).click();
    assert.notEqual(await chosen(), '예약');
    await page.goBack();
    await page.waitForFunction(() => document.querySelector('[data-record] h2')?.textContent === '예약');
    // What a record cites is read in the document itself, at that very clause.
    await page.locator('.st-spec').getByRole('button', { name: /원문 보기$/ }).first().click();
    await page.getByRole('region', { name: '문서 원문', exact: true }).locator('[aria-current=true]').getByText('고른 출처', { exact: true }).waitFor();
    await audit(page, 'studio-source');
    await page.getByLabel('이 문서에서 찾기', { exact: true }).fill('없는 말입니다');
    await page.getByText('찾는 말이 있는 조각이 없습니다.', { exact: true }).waitFor();
    await page.getByRole('button', { name: '닫기', exact: true }).click();

    // Nothing is developed before the design of a business is complete. What is missing is filled in from the check itself.
    app.store.transact(app.store.read().revision, draft => {
      const own = draft.metadata.studio, made = seedDesign(own, { answers: [own.items.find(item => item.name === '시설 예약 신청').id], codes: ['SCR-01'] });
      delete made.screens[0].fields.inputs[0].error; delete made.process.fields.absent;
      const [source] = draft.backlog.sources; made.table.evidence = [{ s: source.id, c: source.clauses[0].id, h: '0'.repeat(12) }, { s: source.id, c: 'C-0404', h: '0'.repeat(12) }];
    });
    await page.reload();
    await page.getByRole('button', { name: /^4\. 개발 작업 설계 점검 통과 0 \/ \d건$/ }).click();
    await page.getByRole('searchbox', { name: '업무와 작업 검색', exact: true }).fill('시설 예약 처리');
    await page.getByRole('button', { name: /^시설 예약 처리 14개 중 11개 통과$/ }).click();
    await page.getByRole('heading', { name: '시설 예약 처리', exact: true }).waitFor();
    await audit(page, 'studio-design');
    // The document a record rests on changed, and a part of it is gone. A person compares them and says that the record holds.
    await page.locator('.st-checks').getByRole('button', { name: '시설 예약 대장 열기', exact: true }).click();
    await page.getByRole('button', { name: '바뀐 근거 확인', exact: true }).click();
    await page.locator('#dialog').getByText('이 근거는 출처에서 뺍니다.', { exact: true }).waitFor();
    await page.locator('#dialog').getByRole('listitem').filter({ hasText: / · 조각 C-0404$/ }).waitFor();
    await audit(page, 'studio-renew');
    await page.locator('#dialog').getByRole('button', { name: '지금 문서와 맞음', exact: true }).click();
    await page.getByText('근거를 확인했다고 기록했습니다.', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: '바뀐 근거 확인', exact: true }).count(), 0);
    await page.getByRole('button', { name: /^4\. 개발 작업/ }).click();
    await page.getByRole('button', { name: /^시설 예약 처리 14개 중 12개 통과$/ }).waitFor();
    // Taking a tick away is a change like any other: the dialog does not close on it without a word. The last row of a table is emptied whole.
    const fix = page.getByRole('button', { name: '시설 예약 화면 입력 항목 고치기', exact: true }), dialog = page.locator('#dialog'), leave = dialog.getByRole('button', { name: '취소', exact: true });
    await fix.click();
    await dialog.locator('#picked input').first().uncheck();
    await leave.click();
    await dialog.getByText(/^저장하지 않은 내용이 있습니다\./).waitFor();
    const conditions = dialog.locator('[data-rows="accept"] tbody');
    while (await conditions.locator('tr').count() > 1) await conditions.getByRole('button', { name: '이 행 지우기', exact: true }).first().click();
    await conditions.getByRole('button', { name: '이 행 지우기', exact: true }).click();
    assert.deepEqual(await conditions.locator('[data-cell]').evaluateAll(cells => cells.map(cell => cell.value).filter(Boolean)), []);
    await leave.click(); await leave.click();
    await dialog.waitFor({ state: 'hidden' });
    await fix.click();
    // The dialog opens at the table that lacks something, with the keyboard in it.
    assert.equal(await page.evaluate(() => document.activeElement.closest('[data-rows]').dataset.rows), 'inputs');
    await page.getByRole('textbox', { name: '입력 항목 오류 문구', exact: true }).fill('이용일을 골라 주세요.');
    assert.deepEqual(await page.getByRole('combobox', { name: '완료 조건 구분', exact: true }).first().locator('option').allTextContents(), ['선택', '정상', '거부', '예외']);
    await page.locator('#dialog').getByRole('button', { name: '저장', exact: true }).click();
    await page.getByRole('button', { name: /^시설 예약 처리 14개 중 13개 통과$/ }).waitFor();
    await page.getByRole('button', { name: '이 업무에는 해당 없음', exact: true }).click();
    await page.getByText('설계 완료 점검을 모두 통과했습니다. 이 업무의 개발 작업은 1건입니다.', { exact: true }).waitFor();
    // A code taken out of the business is missed at once, and comes back the way it went.
    await page.getByRole('button', { name: '시설 예약 상태 이 업무에서 빼기', exact: true }).click();
    await page.locator('#dialog').getByText('프로세스정의서 시설 예약 처리', { exact: true }).waitFor();
    await page.locator('#dialog').getByRole('button', { name: '빼기', exact: true }).click();
    await page.getByRole('button', { name: /^시설 예약 처리 14개 중 13개 통과$/ }).waitFor();
    await page.getByText('이 업무에서 뺀 것 1건', { exact: true }).click();
    await page.getByRole('button', { name: '시설 예약 상태 다시 넣기', exact: true }).click();
    await page.getByRole('button', { name: /^시설 예약 처리 점검 통과$/ }).waitFor();
    await page.getByRole('button', { name: '업무 설계서', exact: true }).click();
    await page.getByRole('heading', { name: '업무설계서—시설예약처리(검토용).docx', exact: true }).waitFor();
    await page.getByRole('region', { name: '문서 내용', exact: true }).getByRole('heading', { name: '4.1 SCR-01 시설 예약 화면', exact: true }).waitFor();
    const [designFile] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Word로 내려받기', exact: true }).click()]);
    assert.equal(designFile.suggestedFilename(), '업무설계서—시설예약처리(검토용).docx');
    assert.ok(Object.keys((await JSZip.loadAsync(readFileSync(await designFile.path()))).files).filter(name => name.startsWith('word/media/')).length >= 3, 'the flow, the states and the screen are in the file');
    await page.getByRole('button', { name: '닫기', exact: true }).click();

    // The work is the screen with what it does on the server, and it is finished by the conditions written for it.
    await page.getByRole('button', { name: /^4\. 개발 작업 완료 0 \/ 1건$/ }).waitFor();
    await page.locator('#work-list').getByRole('button', { name: /^SCR-01 시설 예약 화면/ }).click();
    await page.getByRole('heading', { name: '시설 예약 화면', exact: true }).waitFor();
    const refusal = page.locator('[data-record]').getByRole('listitem').filter({ hasText: 'SCR-01-02' });
    assert.deepEqual(await refusal.locator('dd').allTextContents(), ['2026-12-30이 이미 예약됨', '같은 날을 신청한다.', '「이미 예약된 날입니다.」', '바뀌지 않음']);
    await page.getByRole('button', { name: '차수·담당·상태', exact: true }).click();
    await page.getByLabel('차수', { exact: true }).fill('1차');
    await page.getByLabel('담당', { exact: true }).fill('개발 담당');
    await page.locator('#dialog').getByRole('button', { name: '저장', exact: true }).click();
    await page.getByText('차수 1차', { exact: true }).waitFor();
    await audit(page, 'studio-work');
    await page.getByRole('button', { name: '개발 작업 목록', exact: true }).click();
    await page.getByRole('region', { name: '문서 내용', exact: true }).getByRole('cell', { name: '개발 담당', exact: true }).waitFor();
    const [workbook] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Excel로 내려받기', exact: true }).click()]);
    assert.equal(workbook.suggestedFilename(), '개발작업목록(검토용).xlsx');
    await page.getByRole('button', { name: '닫기', exact: true }).click();
    await page.getByRole('button', { name: '개발 패키지 보기', exact: true }).click();
    await page.getByText(/# SCR-01 시설 예약 화면/).waitFor();
    await page.getByRole('region', { name: '문서 내용', exact: true }).filter({ hasText: 'PER-001 응답 시간' }).waitFor();
    await page.getByRole('button', { name: '닫기', exact: true }).click();
    // What is handed over is frozen in a baseline first, the design included.
    await page.getByRole('button', { name: '개발 인계 확인', exact: true }).click();
    await page.locator('#dialog').getByText(/^확정한 내용을 기준선에 담아 주세요\. 4건: /).waitFor();
    await page.getByRole('button', { name: '닫기', exact: true }).click();
    await page.getByRole('button', { name: /^2\. 요구사항/ }).click();
    await page.getByRole('button', { name: '기준선 만들기', exact: true }).click();
    await page.getByRole('button', { name: '만들기', exact: true }).click();
    await page.getByText(/기준선 BL-2 ‘변경 반영’ · 요구사항 4건/).waitFor();
    await page.getByRole('button', { name: /^4\. 개발 작업/ }).click();

    // Handoff uses the authenticated HTTP path, a real workspace commit, and the current repository fixture.
    await page.getByRole('button', { name: '개발 인계 확인', exact: true }).click();
    await page.getByText('개발 인계 대기', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: '개발 인계 시작', exact: true }).count(), 0);
    await page.getByRole('button', { name: '인계 조건 입력', exact: true }).click();
    await page.getByLabel('화면 유형', { exact: true }).selectOption('A1');
    for (const [index, value] of ['기존 예약 목록', '본인 자료만 조회', '기존 예약번호 사용', '예약 입력 계약 유지', '비허용 상태 차단 확인'].entries()) {
      await page.getByLabel(new RegExp('^D-' + (index + 1) + ' ')).fill(value);
    }
    await page.getByLabel('저장소 대상', { exact: true }).fill('screen | /reservations | existing');
    await page.getByText('합성 자료와 후속 확인', { exact: true }).click();
    await page.getByLabel('합성 자료', { exact: true }).fill('합성 예약 표본');
    await page.getByLabel('로컬 검증 범위', { exact: true }).fill('예약 목록과 오류 안내');
    await page.getByLabel('남은 확인', { exact: true }).fill('기관 자료로 대조');
    await page.getByLabel('후속 확인 담당자', { exact: true }).fill('기관 검수 담당');
    await page.setViewportSize({ width: 390, height: 800 });
    await audit(page, 'studio-handoff-mobile');
    assert.equal(await page.locator('#dialog').evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth), true);
    await page.getByRole('button', { name: '저장', exact: true }).focus();
    await page.keyboard.press('Enter');
    await page.getByText('개발 인계 가능', { exact: true }).waitFor();
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.getByRole('button', { name: '개발 인계 시작', exact: true }).click();
    await page.getByRole('button', { name: '승인된 작업 패키지', exact: true }).click();
    await page.getByRole('heading', { name: /^TASK-PACKAGE-SC-\d{4}\.md$/ }).waitFor();
    const handoffPackage = page.getByRole('region', { name: '문서 내용', exact: true }).filter({ hasText: '합성 예약 표본' });
    await handoffPackage.waitFor();
    const ticket = (await handoffPackage.textContent()).match(/- 인계 지문 ([a-f0-9]{64})/u)[1];
    await page.getByRole('button', { name: '닫기', exact: true }).click();
    await page.getByRole('button', { name: '현재 작업 후 정지', exact: true }).click();
    await page.getByText('SCR-01 시설 예약 화면 인계를 마치면 정지합니다.', { exact: true }).waitFor();
    await page.getByRole('button', { name: '개발 인계 확인', exact: true }).click();
    await page.getByRole('button', { name: '개발 결과 기록', exact: true }).click();
    await page.getByLabel('작업 패키지의 인계 지문', { exact: true }).fill(ticket);
    await page.getByLabel('결과 커밋 SHA', { exact: true }).fill('a'.repeat(40));
    await page.getByLabel('검증 근거 참조', { exact: true }).fill('합성 시험 기록');
    await page.getByRole('button', { name: '결과 기록', exact: true }).click();
    await page.getByText('개발 인계가 정지되어 있습니다.', { exact: true }).waitFor();
    await page.getByRole('button', { name: '인계 재개', exact: true }).click();
    await page.getByRole('button', { name: '개발 인계 확인', exact: true }).click();
    await page.getByText('개발 결과 기록됨', { exact: true }).waitFor();
    await page.getByRole('button', { name: '닫기', exact: true }).click();
    // Recording the result finishes the work, so it is not written down twice.
    await page.getByRole('button', { name: /^4\. 개발 작업 완료 1 \/ 1건$/ }).waitFor();

    // Three records ask the same open point. It is one decision on screen: counted once, answered once for all of them.
    await page.getByRole('button', { name: /^1\. 자료함/ }).click();
    await add('합성-메모.txt', third, /^2\. 요구사항 확정 4 \/ 5건 · 쟁점 1$/);
    const result = page.locator('summary', { hasText: '문서 분석 — 완료' });
    await result.click();
    await page.getByText('같은 질문으로 묶음', { exact: true }).waitFor();
    await result.click();
    await page.getByRole('button', { name: /^2\. 요구사항/ }).click();
    await page.getByText('결정이 필요한 질문 1가지', { exact: true }).click();
    await page.getByText('항목 3건', { exact: true }).waitFor();
    await page.getByText('묶인 질문 3건 보기', { exact: true }).click();
    await audit(page, 'studio-questions');
    // What a person unfolded stays open when the screen is redrawn.
    await page.getByRole('button', { name: /^알림 발송 초안/ }).click();
    await page.getByText('같은 것을 묻는 질문이 2건 더 있습니다. 한 번 답하거나 닫으면 함께 처리됩니다.', { exact: true }).waitFor();
    assert.deepEqual(await page.locator('details[data-notes]').evaluateAll(list => list.map(element => element.open)), [true, true], 'the unfolded list survives a redraw');
    let panel = page.locator('details[data-notes="decisions:requirements"]');
    // Closing several at once is confirmed first.
    await panel.getByRole('button', { name: '답 없이 닫기', exact: true }).click();
    await page.getByText(/같은 것을 묻는 질문 3건\(항목 3건\)을 답 없이 함께 닫습니다/).waitFor();
    // The questions that would close with it are listed with their records before the person decides.
    await page.locator('#dialog').getByText('— 기능분해도 · 알림 발송', { exact: true }).waitFor();
    await page.locator('#dialog').getByText('— 엔터티정의서 · 알림', { exact: true }).waitFor();
    await page.getByRole('button', { name: '취소', exact: true }).click();
    // A person takes one question out of the group; the other two stay one decision.
    await panel.getByRole('button', { name: '따로 떼기', exact: true }).first().click();
    await page.getByText('묶음에서 떼었습니다. 이 질문은 따로 답합니다.').waitFor();
    // The question taken out is the requirement's. The other two wait on deliverables, so they are counted and shown at that stage.
    await page.getByRole('button', { name: /^2\. 요구사항 확정 4 \/ 5건 · 쟁점 1$/ }).waitFor();
    assert.equal(await panel.getByText('묶인 질문 2건 보기', { exact: true }).count(), 0);
    await page.getByRole('button', { name: /^3\. 분석·설계 산출물 .* · 쟁점 [1-9]\d*$/ }).click();
    panel = page.locator('details[data-notes="decisions:artifacts"]');
    await panel.locator('summary').first().click();
    const pair = panel.locator('.st-note', { hasText: '묶인 질문 2건 보기' }), waiting = await panel.locator('summary strong').first().textContent();
    await pair.waitFor();
    // The request names the questions the person was shown. A request that names fewer than the group now holds — as when
    // the group changed after the dialog opened — closes nothing: the dialog goes away and the group is shown as it is.
    await page.route('**/api/action', async route => {
      const body = JSON.parse(route.request().postData());
      body.payload.group.pop();
      await route.continue({ postData: JSON.stringify(body) });
    }, { times: 1 });
    await pair.getByRole('button', { name: '답변하기', exact: true }).click();
    await page.getByLabel('답변', { exact: true }).fill('문자로 알린다.');
    await page.getByRole('button', { name: '저장', exact: true }).click();
    await page.getByText(/묶음이 화면에 보인 것과 달라졌습니다\. 아무것도 닫지 않았습니다\./).waitFor();
    assert.equal(await page.locator('#dialog').evaluate(dialog => dialog.open), false);
    assert.equal(await panel.locator('summary strong').first().textContent(), waiting);
    // The refused request is the one error the browser has logged so far.
    assert.deepEqual(errors.splice(0), ['Failed to load resource: the server responded with a status of 400 (Bad Request)']);
    await pair.getByRole('button', { name: '답변하기', exact: true }).click();
    await page.getByText('같은 것을 묻는 질문 2건(항목 2건)에 함께 답합니다.', { exact: true }).waitFor();
    await page.locator('#dialog').getByText('— 엔터티정의서 · 알림', { exact: true }).waitFor();
    await page.getByLabel('답변', { exact: true }).fill('문자와 전자우편으로 알린다.');
    await page.getByRole('button', { name: '저장', exact: true }).click();
    await page.getByText('같은 질문 2건에 답변을 기록했습니다.').waitFor();
    assert.equal(await pair.count(), 0);
    await page.getByRole('button', { name: /^2\. 요구사항/ }).click();
    panel = page.locator('details[data-notes="decisions:requirements"]');
    await page.getByText('결정이 필요한 질문 1가지', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: '확정', exact: true }).isDisabled(), true, 'the question taken out of the group still blocks its record');
    // One question closed cannot be opened again either, so it is confirmed like several.
    await panel.getByRole('button', { name: '답 없이 닫기', exact: true }).click();
    await page.locator('#dialog').getByText(/닫은 질문은 다시 열 수 없습니다/).waitFor();
    await page.getByRole('button', { name: '질문 닫기', exact: true }).click();
    await page.getByText('질문을 닫았습니다. 내용은 바뀌지 않았습니다.').waitFor();
    await page.getByRole('button', { name: /^2\. 요구사항 확정 4 \/ 5건 · 쟁점 0$/ }).waitFor();
    assert.equal(await panel.count(), 0);
    // The one answer reached both records it was asked on.
    await page.getByRole('button', { name: /^3\. 분석·설계 산출물/ }).click();
    await page.getByRole('button', { name: '엔터티정의서', exact: true }).click();
    await page.getByRole('button', { name: /^알림 /, exact: false }).first().click();
    await page.getByRole('cell', { name: '문자와 전자우편으로 알린다.', exact: true }).waitFor();
    await page.getByRole('button', { name: '기능분해도', exact: true }).click();
    await page.getByRole('button', { name: /^알림 발송 /, exact: false }).first().click();
    await page.getByRole('cell', { name: '문자와 전자우편으로 알린다.', exact: true }).waitFor();

    // Beside each other, the list and the record scroll on their own. The panes are made low so that these few records overflow them.
    await page.getByRole('button', { name: /^2\. 요구사항/ }).click();
    await page.getByRole('button', { name: /^전체 / }).click();
    await page.evaluate(() => { const sheet = new CSSStyleSheet(); sheet.replaceSync('.st-split>*{max-height:260px!important}'); document.adoptedStyleSheets = [sheet]; });
    const scrolled = () => page.evaluate(() => ['#requirement-list', '.st-split>:last-child'].map(target => document.querySelector(target).scrollTop));
    const moveTo = (target, top) => page.evaluate(([selector, value]) => { document.querySelector(selector).scrollTop = value; }, [target, top]);
    await moveTo('.st-split>:last-child', 50); await moveTo('#requirement-list', 40);
    assert.deepEqual(await scrolled(), [40, 50], 'each pane has its own scroll');
    await moveTo('#requirement-list', 9999);
    const [listEnd] = await scrolled(), pageTop = await page.evaluate(() => window.scrollY);
    const next = await page.locator('#requirement-list .st-item[aria-current=false]').last().getAttribute('data-v'), choose = () => page.locator(`#requirement-list [data-v="${next}"]`).evaluate(button => button.click());
    await choose();
    assert.equal(await page.locator('#requirement-list [aria-current=true]').getAttribute('data-v'), next);
    assert.deepEqual([await scrolled(), await page.evaluate(() => window.scrollY)], [[listEnd, 0], pageTop], 'a chosen record starts at its top while the list stays');
    await moveTo('.st-split>:last-child', 50); await choose();
    assert.deepEqual(await scrolled(), [listEnd, 50], 'drawing the same record again keeps its place');
    await page.evaluate(() => { document.adoptedStyleSheets = []; });

    // A phone-width screen keeps every stage reachable without sideways scrolling, in one page scroll.
    await page.setViewportSize({ width: 400, height: 800 });
    await page.getByRole('button', { name: /^2\. 요구사항/ }).click();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'no sideways page scroll at phone width');
    assert.equal(await page.locator('.st-split>:last-child').evaluate(pane => getComputedStyle(pane).overflowY), 'visible');
    await audit(page, 'studio-phone');
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close(); await app?.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('a screen is drawn, compared with its requirements and corrected on the studio page', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'synthetic-drawing-browser-'));
  let app, browser;
  try {
    const studio = initialStudio(), lines = ['이용일을 적는다.', '이용 목적을 적는다.', '결제는 24시간 안에 한다.'];
    const requirement = createItem(studio, { kind: 'requirement', name: '시설 예약 신청', fields: { category: 'SFR', definition: '시민은 시설을 예약한다.', details: lines }, origin: 'user' });
    createItem(studio, { kind: 'screen-def', name: '예약 신청 화면', fields: { code: 'SCR-RSV-010', description: '시설을 예약한다.', actions: [{ name: '신청', behavior: '예약을 신청한다.' }] }, origin: 'user' }).links = [requirement.id];
    createItem(studio, { kind: 'screen-def', name: '예약 목록', fields: { code: 'SCR-RSV-002', description: '예약을 찾는다.' }, origin: 'user' });
    createRequirementsStore({ workspace, initialBacklog: createEmptyBacklogPack(context), initialMetadata: { ...initialRequirementsMetadata(context), studio } }).close();
    app = await startRequirementsServer({ workspace, port: 0, contextProvider: async () => context, aiRunner: studioRunner() });
    browser = await chromium.launch({ headless: true });
    const page = await (await browser.newContext({ viewport: { width: 1600, height: 900 }, acceptDownloads: true })).newPage(), errors = [];
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    const button = (name, options = {}) => page.getByRole('button', { name, exact: true, ...options });
    await page.goto(app.studioUrl);
    await page.getByRole('button', { name: /^3\. 분석·설계 산출물/ }).click();
    await button('화면설계서').first().click();
    assert.deepEqual(await page.locator('#artifact-list .st-name').allTextContents(), ['SCR-RSV-002 예약 목록', 'SCR-RSV-010 예약 신청 화면']);
    await page.getByLabel('산출물 항목 검색').fill('rsv-010');
    await page.locator('#artifact-list .st-item').click();
    await button('화면 그리기').click();
    const dialog = page.getByRole('dialog');
    for (const box of await dialog.getByRole('checkbox').all()) await box.check();
    await dialog.getByRole('button', { name: '시작', exact: true }).click();
    const checks = page.getByRole('region', { name: '요건 대조' }), statement = text => checks.locator('.dw-check', { hasText: text });
    await statement('시민은 시설을 예약한다.').waitFor();
    // The statement leads to its place in the picture.
    await statement('시민은 시설을 예약한다.').click();
    assert.equal(await page.locator('.dw-sheet .dw-part.dw-on').count(), 1);
    assert.equal(await page.locator('.dw-sheet .dw-dialog').count(), 0);
    await button('확인 창').click();
    assert.equal(await page.locator('.dw-sheet .dw-dialog').count(), 1, 'the window is drawn in its own state');
    await audit(page, 'studio-drawing');
    // The list goes out of sight while the drawing has the page, and is found again where it was.
    await page.evaluate(() => { const sheet = new CSSStyleSheet(); sheet.replaceSync('.st-pick{max-height:20px!important}'); document.adoptedStyleSheets = [sheet]; });
    // A list taller than its room moves under the wheel of the person's mouse, not only when the program scrolls it.
    await page.locator('.st-pick').hover();
    await page.mouse.wheel(0, 100);
    await page.waitForFunction(() => document.querySelector('.st-pick').scrollTop > 0);
    await page.evaluate(() => { document.querySelector('.st-pick').scrollTop = 11; });
    await button('크게 보기').click();
    await button('목록으로 돌아가기').click();
    assert.equal(await page.evaluate(() => { const top = document.querySelector('.st-pick').scrollTop; document.adoptedStyleSheets = []; return top; }), 11);
    await button('크게 보기').click();
    await audit(page, 'studio-drawing-wide');
    const [picture, asks] = await Promise.all(['.dw-sheet', '.dw-asks'].map(target => page.locator(target).boundingBox()));
    assert.ok(picture.y < 450 && asks.y > picture.y + picture.height, 'the picture comes first and its questions follow it');
    // Taking the part away shows at once what the screen no longer does.
    await button('예약 신청 화면 지우기').click();
    await dialog.getByText('이 요소로 보이던 요건 1건이 ‘빠짐’이 됩니다.', { exact: true }).waitFor();
    await dialog.getByRole('button', { name: '지우기', exact: true }).click();
    await checks.getByRole('button', { name: '빠짐 1', exact: true }).waitFor();
    await checks.locator('li', { hasText: '시민은 시설을 예약한다.' }).getByText('지운 요소: 예약 신청 화면').waitFor();
    // Putting a part in and saying the statement is shown by it settles it again.
    await button('입력에 요소 추가').click();
    await dialog.getByLabel('이름', { exact: true }).fill('이용일 <선택>');
    await dialog.getByRole('button', { name: '저장', exact: true }).click();
    await page.locator('.dw-sheet').getByText('이용일 <선택>').waitFor();
    const edit = button('이 문장의 판정 고치기');
    if (!await edit.isVisible()) await statement('시민은 시설을 예약한다.').click();
    await edit.click();
    await dialog.getByLabel('판정', { exact: true }).selectOption('shown');
    await dialog.getByRole('button', { name: '저장', exact: true }).click();
    await dialog.getByText('화면 요소를 하나 이상 골라 주세요', { exact: false }).waitFor();
    await dialog.getByRole('checkbox', { name: /이용일/ }).check();
    await dialog.getByRole('button', { name: '저장', exact: true }).click();
    await checks.getByRole('button', { name: '빠짐 0', exact: true }).waitFor();
    // The question the comparison raised is answered where it was found.
    await statement('이용일을 적는다.').click();
    await button('질문에 답하기').click();
    await dialog.getByLabel('답변', { exact: true }).fill('달력에서 고른다.');
    await dialog.getByRole('button', { name: '저장', exact: true }).click();
    await checks.getByText('답변: 달력에서 고른다.').waitFor();
    await page.getByText('그림을 그린 뒤 바뀐 것이 있습니다').waitFor();
    await button('확인했고 그림은 그대로 둠').click();
    await page.getByText('그림을 그린 뒤 바뀐 것이 있습니다').waitFor({ state: 'detached' });
    await button('목록으로 돌아가기').click();
    // The document of screens shows the pictures, and the Word file holds each state of the screen as this browser drew it.
    await page.locator('.st-chip[data-a="document"]', { hasText: '화면설계서' }).click();
    const shown = page.getByRole('region', { name: '문서 내용', exact: true });
    await shown.waitFor();
    assert.equal(await shown.locator('.st-picture .dw-sheet').count(), 2);
    await audit(page, 'studio-drawing-document');
    const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Word로 내려받기', exact: true }).click()]);
    assert.equal(download.suggestedFilename(), '화면설계서(검토용).docx');
    const file = join(workspace, 'drawings.docx');
    await download.saveAs(file);
    const parts = await JSZip.loadAsync(readFileSync(file)), images = Object.keys(parts.files).filter(name => /^word\/media\/.+/.test(name));
    assert.equal(images.length, 2);
    const colours = await Promise.all(images.map(async name => { const { data, info } = await sharp(await parts.file(name).async('nodebuffer')).removeAlpha().raw().toBuffer({ resolveWithObject: true }), seen = new Set(); for (let at = 0; at < data.length; at += info.channels * 7) seen.add(data.readUIntBE(at, 3)); return [info.width > 600, seen.size > 20]; }));
    assert.deepEqual(colours, [[true, true], [true, true]], 'the pictures are drawn, not blank');
    await button('닫기').click();
    await page.setViewportSize({ width: 400, height: 800 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'no sideways page scroll at phone width');
    assert.deepEqual(errors, ['Failed to load resource: the server responded with a status of 400 (Bad Request)'], 'only the refused decision above');
  } finally {
    await browser?.close(); await app?.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});
