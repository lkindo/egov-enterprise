/** Browser task test for tools/migration-workspace. Run after installing frontend Playwright Chromium. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium, expect } from '../../../frontend/node_modules/@playwright/test/index.mjs';
import { startWorkspaceServer } from '../server.mjs';

test('migration workspace launches safely, persists profile, validates DDL/ledger XSS, toggles chat, and avoids mobile overflow', { timeout: 60_000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'mw-browser-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fakeJar = join(dir, 'fake-migration.jar');
  writeFileSync(fakeJar, 'placeholder');
  const workspaceDir = join(dir, 'workspace');

  const app = await startWorkspaceServer({
    directory: workspaceDir,
    port: 0,
    jarPath: fakeJar,
    javaPath: process.execPath,
    gitPath: 'git',
    aiFactory: async () => ({
      status: async () => ({
        available: false,
        provider: 'codex',
        inferenceAvailable: false,
        testAvailable: false,
        login: { state: 'idle' },
        approval: { valid: false },
        reason: 'browser test stub',
      }),
      close: async () => {},
    }),
  });
  t.after(() => app.close());

  const origin = new URL(app.launchUrl).origin;
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  const pageErrors = [];
  const externalRequests = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('request', request => {
    const url = request.url();
    if (!url.startsWith(origin) && !url.startsWith('data:') && !url.startsWith('blob:')) externalRequests.push(url);
  });

  // 1. #launch= exchange strips secret fragment and connects to workspace server.
  await page.goto(app.launchUrl);
  await expect(page.locator('#connection-state')).toContainText(/연결/);
  await expect(page.locator('#workspace-name')).not.toHaveText('작업공간 확인 중');
  await expect.poll(() => page.evaluate(() => location.hash)).not.toContain('launch=');

  // 2. Navigate all 7 routes and verify heading visibility.
  const routes = [
    ['start', '이관 작업공간'],
    ['connect', '원천과 대상 DB'],
    ['source', '소스와 스키마 자료'],
    ['review', '용어·변환 원장'],
    ['pipeline', '분석·리허설 실행'],
    ['results', '결과와 산출물'],
    ['ai', 'AI 도우미'],
  ];
  for (const [route, heading] of routes) {
    await page.locator(`[data-route="${route}"]`).click();
    await expect(page.locator(`#page-${route}`)).toBeVisible();
    await expect(page.locator(`#title-${route}`)).toHaveText(heading);
  }

  // 3. Save source PostgreSQL profile, verify password clears, and verify real page reload persistence.
  await page.locator('[data-route="connect"]').click();
  await page.locator('#source-host').fill('pg-source.example.internal');
  await page.locator('#source-port').fill('5432');
  await page.locator('#source-database').fill('legacy_db');
  await page.locator('#source-schema').fill('legacy_schema');
  await page.locator('#source-username').fill('readonly_user');
  await page.locator('#source-password').fill('synthetic-pass-not-persisted');
  await page.locator('[data-profile-save="source"]').click();
  await expect(page.locator('#source-profile-feedback')).toContainText('연결 설정을 저장했습니다.');
  await expect(page.locator('#source-password')).toHaveValue('');
  await expect(page.locator('#source-profile-status')).toContainText('설정 저장됨');
  await page.reload();
  await page.locator('[data-route="connect"]').click();
  await expect(page.locator('#source-host')).toHaveValue('pg-source.example.internal');
  await expect(page.locator('#source-database')).toHaveValue('legacy_db');
  await expect(page.locator('#source-password')).toHaveValue('');

  // 4. DDL upload completes with exact success feedback and appears in server artifacts.
  await page.locator('[data-route="source"]').click();
  await page.locator('#source-upload-kind').selectOption('ddl');
  const ddlPath = join(dir, 'sample.sql');
  writeFileSync(ddlPath, 'CREATE TABLE tb_sample (id bigint PRIMARY KEY, note text);\n');
  await page.locator('#source-upload-file').setInputFiles(ddlPath);
  await page.locator('#source-upload-form button[type="submit"]').click();
  await expect(page.locator('#source-upload-feedback')).toContainText('DDL 초안 자료를 가져왔습니다.');
  await page.locator('[data-route="results"]').click();
  await expect(page.locator('#artifacts-list')).toContainText('가져온 스키마 초안');

  // 5. Ledger JSON upload renders XSS payload as literal text, saves edit, and reloads persisted draft.
  await page.locator('[data-route="review"]').click();
  const xssTable = 'legacy_schema.<img src=x onerror=window.__xss=1>';
  const ledgerPath = join(dir, 'ledger.json');
  writeFileSync(ledgerPath, JSON.stringify({
    schemaVersion: 2,
    entries: [{
      id: 'entry-1',
      source: { table: xssTable, column: 'note' },
      grade: 'B',
      status: 'PROPOSED',
      term: 'NOTE_CN',
      note: 'initial',
    }],
  }));
  await page.locator('#artifact-kind').selectOption('ledger');
  await page.locator('#artifact-file').setInputFiles(ledgerPath);
  await page.locator('#artifact-upload-form button[type="submit"]').click();
  await expect(page.locator('#artifact-upload-feedback')).toContainText(/가져왔|완료/);
  await page.locator('#load-ledger').click();
  await expect(page.locator('#ledger-editor')).toHaveValue(/entry-1/);
  await expect(page.locator('#term-review-table')).toContainText(xssTable);
  assert.equal(await page.evaluate(() => window.__xss ?? null), null);
  assert.equal(await page.locator('#term-review-table img').count(), 0);
  await page.locator('#ledger-advanced summary').click();
  const edited = (await page.locator('#ledger-editor').inputValue()).replace('initial', 'browser-edited');
  await page.locator('#ledger-editor').fill(edited);
  await page.locator('#parse-ledger').click();
  await page.locator('#ledger-form button[type="submit"]').click();
  await expect(page.locator('#ledger-feedback')).toContainText('제출한 초안을 저장했습니다');
  await page.reload();
  await expect(page.locator('#workspace-name')).not.toHaveText('작업공간 확인 중');
  await page.locator('[data-route="review"]').click();
  await page.locator('#load-ledger').click();
  await expect(page.locator('#ledger-editor')).toHaveValue(/browser-edited/);

  // 6. AI chat drawer toggles, populates starter into composer, submits, renders user + assistant messages, and closes cleanly.
  await page.locator('#chat-toggle').click();
  await expect(page.locator('#chat-panel')).toBeVisible();
  const assistantBefore = await page.locator('#chat-messages .from-assistant').count();
  await page.locator('[data-chat-starter="원천 DB 설정을 시작하고 싶어"]').click();
  await expect(page.locator('#chat-input')).toHaveValue('원천 DB 설정을 시작하고 싶어');
  await page.locator('#chat-send').click();
  await expect(page.locator('#chat-messages .from-user')).toContainText('로컬 설정 도움 요청');
  await expect.poll(() => page.locator('#chat-messages .from-assistant').count()).toBeGreaterThan(assistantBefore);
  await page.locator('#chat-close').click();
  await expect(page.locator('#chat-panel')).toBeHidden();

  // 7. Mobile viewport (360px) opens drawer and has zero horizontal overflow across all 7 routes.
  await page.setViewportSize({ width: 360, height: 800 });
  for (const [route] of routes) {
    await page.locator('#nav-toggle').click();
    await expect(page.locator('#nav-toggle')).toHaveAttribute('aria-expanded', 'true');
    await page.locator(`[data-route="${route}"]`).click();
    await expect(page.locator('#nav-toggle')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator(`#page-${route}`)).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 0, `expected zero horizontal overflow on #${route} at 360px, got ${overflow}px`);
  }

  // 8. Zero runtime page errors and zero external network requests.
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(externalRequests, []);
});
