import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startRequirementsServer } from './server.mjs';
import { context } from './test-fixtures/ai.mjs';
import { pipelineReply } from './test-fixtures/pipeline.mjs';
import { STUDIO_MODEL, classifyReply, extractReply, mergeReply, studioRunner } from './test-fixtures/studio.mjs';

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
const second = ['[SFR:시설 예약 신청] 예약은 이용일 30일 전부터 신청한다.', '[SFR:예약 현황 통계] (미정) 담당자가 이용 현황을 조회한다.', '<entity-def:예약> 예약 식별 방법을 정한다.', '[SFR:이용료 결제] 승인 후 48시간 안에 결제한다.'].join('\n\n');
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
    assert.equal(new URL(page.url()).hash, '', 'the launch secret leaves the address bar');
    await audit(page, 'studio-empty');

    // One dialog registers the file, reads it and goes on to the analysis.
    // `result` is the stage summary this document must produce. The finished heading alone is not a signal: an earlier run leaves the same heading on screen.
    // `whileReading` runs while the model is still reading the file, with the reading held.
    const add = async (name, text, result, whileReading) => {
      await page.getByRole('button', { name: '문서 추가', exact: true }).click();
      await page.getByLabel('문서 파일', { exact: true }).setInputFiles([file(name, text)]);
      await page.getByRole('button', { name: '등록 시작', exact: true }).click();
      await page.getByText('두 항목을 모두 확인해 주세요.', { exact: true }).waitFor();
      await page.getByLabel(/문서 원문에 민감정보가 있을 수 있음을/).check();
      await page.getByLabel(/모델 서비스로 보내는 데 동의합니다/).check();
      if (whileReading) { reading.hold = true; await page.getByLabel(/글자 문서\(TXT·Markdown·HTML\)는 AI 판독 없이/).uncheck(); }
      await page.getByRole('button', { name: '등록 시작', exact: true }).click();
      // Released on failure too: a held reading would keep the server from closing and hide why the test failed.
      if (whileReading) try { await whileReading(); } finally { reading.hold = false; reading.release?.(); }
      await page.getByRole('cell', { name: new RegExp(name) }).waitFor();
      await page.getByRole('button', { name: result }).waitFor();
      await page.getByRole('heading', { name: '문서 분석 — 완료', exact: true }).waitFor();
    };
    await add('합성-제안요청서.txt', first, /^2\. 요구사항 확정 0 \/ 3건/);
    // A text document is split on this PC: the model is not asked to read it, and the result is listed per file.
    assert.equal(reading.calls, 0);
    await page.getByRole('heading', { name: '문서 등록 결과', exact: true }).waitFor();
    await page.getByText('완료 1건', { exact: true }).waitFor();
    await page.getByText('조각 4개', { exact: true }).waitFor();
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
      await page.locator('.st-files').evaluate(list => { list.scrollTop = 9; list.dataset.before = ''; });
      await page.waitForFunction(() => { const list = document.querySelector('.st-files'); return list && !('before' in list.dataset); });
      assert.equal(await page.locator('.st-files').evaluate(list => list.scrollTop), 9, 'a redraw keeps the place a person scrolled to');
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
    await page.getByRole('button', { name: '반영', exact: true }).click();
    await page.getByText('변경 제안을 반영했습니다.').waitFor();
    // Keeping the present statement in a conflict does not lose what else the other document said.
    await page.getByRole('button', { name: /^이용료 결제 초안/ }).click();
    await page.getByText('결제 기한이 다릅니다.', { exact: true }).waitFor();
    await page.getByText(/나중에 읽었다고 최신 결정은 아닙니다/).waitFor();
    await audit(page, 'studio-conflict');
    await page.getByRole('button', { name: '지금 내용 유지', exact: true }).click();
    await page.getByText('지금 내용을 유지하기로 기록했습니다. 나머지 내용은 변경 제안으로 남겼습니다. 고르지 않은 내용이 섞여 있지 않은지 보고 반영해 주세요.').waitFor();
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
    await page.getByText('화면에 보인 뒤에 항목이 바뀌었습니다. 아무것도 바꾸지 않았습니다. 지금 내용을 확인한 뒤 다시 해 주세요.').waitFor();
    // The screen is drawn again at once, not at the next poll (15 seconds away while nothing is running).
    await page.getByText('다른 창에서 고친 정의').first().waitFor({ timeout: 5000 });
    assert.equal(await confirmedCount(), 1, 'a bulk confirmation that meets a changed record confirms none');
    assert.deepEqual(errors.splice(0), ['Failed to load resource: the server responded with a status of 409 (Conflict)']);
    await page.getByRole('button', { name: /^검토 가능한 초안 3건 모두 확정$/ }).click();
    await page.getByText('검토 가능한 초안을 확정했습니다.').waitFor();
    await page.getByRole('button', { name: '기준선 만들기', exact: true }).click();
    await page.getByRole('button', { name: '만들기', exact: true }).click();
    await page.getByText(/기준선 BL-1 ‘1차 요구사항 확정’ · 요구사항 4건/).waitFor();
    await page.getByRole('button', { name: '요구사항정의서', exact: true }).click();
    await page.getByText(/### SFR-001 시설 예약 신청/).waitFor();
    await audit(page, 'studio-document');
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '내려받기', exact: true }).click()]);
    assert.equal(download.suggestedFilename(), '요구사항정의서.md');
    await page.getByRole('button', { name: '닫기', exact: true }).click();

    await page.getByRole('button', { name: /^3\. 분석·설계 산출물/ }).click();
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
    // A bar inside a table cell survives an edit: it is shown escaped and read back into the same cell.
    await page.getByRole('button', { name: '엔터티정의서', exact: true }).click();
    await page.getByRole('button', { name: /^예약 /, exact: false }).first().click();
    // The identifier is worded differently in the second document: a folded note, not counted as an issue, and the record can still be confirmed.
    await page.getByText('문서마다 표기가 다른 값 1건', { exact: true }).click();
    await page.getByText('‘식별자’ 값이 문서마다 다릅니다.', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: '확정', exact: true }).isEnabled(), true, 'a wording note does not block confirmation');
    await audit(page, 'studio-wording-note');
    // The screen is redrawn on every poll and on every selection; the note a person unfolded stays open across it.
    await page.getByRole('button', { name: /^예약 /, exact: false }).first().click();
    assert.equal(await page.locator('details[data-notes]').getAttribute('open'), '', 'the unfolded note survives a redraw');
    await page.getByRole('button', { name: '다른 문서의 내용으로 바꿈', exact: true }).click();
    await page.getByText('다른 문서의 내용을 반영했습니다.').waitFor();
    await page.getByRole('cell', { name: '예약ID', exact: true }).waitFor();
    await page.getByRole('button', { name: '수정', exact: true }).click();
    await page.getByLabel('속성 *', { exact: true }).fill('예약번호 | 승인\\|반려 | VARCHAR(10) | 예');
    await page.getByRole('button', { name: '저장', exact: true }).click();
    await page.getByText('저장했습니다.').waitFor();
    await page.getByRole('cell', { name: '승인|반려', exact: true }).waitFor();
    await page.getByRole('button', { name: '수정', exact: true }).click();
    assert.equal(await page.getByLabel('속성 *', { exact: true }).inputValue(), '예약번호 | 승인\\|반려 | VARCHAR(10) | 예');
    await page.getByRole('button', { name: '닫기', exact: true }).click();

    await page.getByRole('button', { name: /^4\. 에픽·스토리/ }).click();
    await page.getByRole('button', { name: '에픽·스토리 만들기', exact: true }).click();
    await page.getByLabel(/문서 원문에 민감정보가 있을 수 있음을/).check();
    await page.getByLabel(/모델 서비스로 보내는 데 동의합니다/).check();
    await page.getByRole('button', { name: '시작', exact: true }).click();
    await page.getByRole('button', { name: /^시설 예약 신청 ST-0001/ }).waitFor();
    await audit(page, 'studio-plan');
    await page.getByRole('button', { name: '개발 패키지 보기', exact: true }).click();
    await page.getByText(/# ST-0001 시설 예약 신청/).waitFor();
    await page.getByText(/PER-001 응답 시간/).first().waitFor();

    await page.getByRole('button', { name: '닫기', exact: true }).click();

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
    await page.getByRole('heading', { name: 'TASK-PACKAGE-ST-0001.md', exact: true }).waitFor();
    const handoffPackage = page.getByRole('region', { name: '문서 내용', exact: true }).filter({ hasText: '합성 예약 표본' });
    await handoffPackage.waitFor();
    const ticket = (await handoffPackage.textContent()).match(/- 인계 지문 ([a-f0-9]{64})/u)[1];
    await page.getByRole('button', { name: '닫기', exact: true }).click();
    await page.getByRole('button', { name: '현재 스토리 후 정지', exact: true }).click();
    await page.getByText('ST-0001 인계를 마치면 정지합니다.', { exact: true }).waitFor();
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

    // Three records ask the same open point. It is one decision on screen: counted once, answered once for all of them.
    await page.getByRole('button', { name: /^1\. 자료함/ }).click();
    await add('합성-메모.txt', third, /^2\. 요구사항 확정 4 \/ 5건 · 쟁점 1$/);
    await page.getByText('같은 질문으로 묶음', { exact: true }).waitFor();
    await page.getByRole('button', { name: /^2\. 요구사항/ }).click();
    await page.getByText('결정이 필요한 질문 1가지', { exact: true }).click();
    await page.getByText('항목 3건', { exact: true }).waitFor();
    await page.getByText('묶인 질문 3건 보기', { exact: true }).click();
    await audit(page, 'studio-questions');
    // What a person unfolded stays open when the screen is redrawn.
    await page.getByRole('button', { name: /^알림 발송 초안/ }).click();
    await page.getByText('같은 것을 묻는 질문이 2건 더 있습니다. 한 번 답하거나 닫으면 함께 처리됩니다.', { exact: true }).waitFor();
    assert.deepEqual(await page.locator('details[data-notes]').evaluateAll(list => list.map(element => element.open)), [true, true], 'the unfolded list survives a redraw');
    const panel = page.locator('details[data-notes="questions"]');
    // Closing several at once is confirmed first.
    await panel.getByRole('button', { name: '답 없이 닫기', exact: true }).click();
    await page.getByText(/같은 것을 묻는 질문 3건\(항목 3건\)을 답 없이 함께 닫습니다/).waitFor();
    // The questions that would close with it are listed with their records before the person decides.
    await page.locator('#dialog').getByText('— 기능분해도 · 알림 발송', { exact: true }).waitFor();
    await page.locator('#dialog').getByText('— 엔터티정의서 · 알림', { exact: true }).waitFor();
    await page.getByRole('button', { name: '닫기', exact: true }).click();
    // A person takes one question out of the group; the other two stay one decision.
    await panel.getByRole('button', { name: '따로 떼기', exact: true }).first().click();
    await page.getByText('묶음에서 떼었습니다. 이 질문은 따로 답합니다.').waitFor();
    await page.getByText('결정이 필요한 질문 2가지', { exact: true }).waitFor();
    await page.getByRole('button', { name: /^2\. 요구사항 확정 4 \/ 5건 · 쟁점 2$/ }).waitFor();
    // The request names the questions the person was shown. A request that names fewer than the group now holds — as when
    // the group changed after the dialog opened — closes nothing: the dialog goes away and the group is shown as it is.
    await page.route('**/api/action', async route => {
      const body = JSON.parse(route.request().postData());
      body.payload.group.pop();
      await route.continue({ postData: JSON.stringify(body) });
    }, { times: 1 });
    await panel.getByRole('button', { name: '답변하기', exact: true }).first().click();
    await page.getByLabel('답변', { exact: true }).fill('문자로 알린다.');
    await page.getByRole('button', { name: '저장', exact: true }).click();
    await page.getByText(/묶음이 화면에 보인 것과 달라졌습니다\. 아무것도 닫지 않았습니다\./).waitFor();
    assert.equal(await page.locator('#dialog').evaluate(dialog => dialog.open), false);
    await page.getByText('결정이 필요한 질문 2가지', { exact: true }).waitFor();
    // The refused request is the one error the browser has logged so far.
    assert.deepEqual(errors.splice(0), ['Failed to load resource: the server responded with a status of 400 (Bad Request)']);
    await panel.getByRole('button', { name: '답변하기', exact: true }).first().click();
    await page.getByText('같은 것을 묻는 질문 2건(항목 2건)에 함께 답합니다.', { exact: true }).waitFor();
    await page.locator('#dialog').getByText('— 엔터티정의서 · 알림', { exact: true }).waitFor();
    await page.getByLabel('답변', { exact: true }).fill('문자와 전자우편으로 알린다.');
    await page.getByRole('button', { name: '저장', exact: true }).click();
    await page.getByText('같은 질문 2건에 답변을 기록했습니다.').waitFor();
    await page.getByText('결정이 필요한 질문 1가지', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: '확정', exact: true }).isDisabled(), true, 'the question taken out of the group still blocks its record');
    await panel.getByRole('button', { name: '답 없이 닫기', exact: true }).click();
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

    // A phone-width screen keeps every stage reachable without sideways scrolling.
    await page.setViewportSize({ width: 400, height: 800 });
    await page.getByRole('button', { name: /^2\. 요구사항/ }).click();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'no sideways page scroll at phone width');
    await audit(page, 'studio-phone');
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close(); await app?.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});
