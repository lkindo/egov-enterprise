import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  assertNoProseBannedClaims,
  buildManualSite,
  buildMenuTreeHtml,
  extractShotPlaceholders,
  loadManualLedgers,
  parseManualDocument,
  splitSevenColumnTablesForPrint,
} from './manual-build.mjs';
import { publishShots } from './manual-shots.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function makeTempDir(t, prefix = 'manual-build-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('frontmatter and shot directives ignore fenced code examples', () => {
  const source = [
    '---',
    'audience: user',
    'workflow: sample-flow',
    'title: 샘플 업무',
    'order: 1',
    'routes:',
    '  - /survey',
    '---',
    '',
    '```markdown',
    '<!-- shot: inside-fence -->',
    '```',
    '',
    '<!-- shot: real-shot -->',
    '',
    '**그림 S-01. 실제 화면**',
    '',
  ].join('\n');

  const doc = parseManualDocument({
    source,
    moduleId: 'survey',
    filePath: 'x.md',
    relPath: 'docs/01-product/user-manual/survey/sample.md',
  });
  assert.equal(doc.audience, 'user');
  assert.equal(doc.workflow, 'sample-flow');
  assert.deepEqual(doc.routes, ['/survey']);
  assert.deepEqual(doc.shotIds, ['real-shot']);
  assert.ok(doc.bodyWithTokens.includes('<!-- shot: inside-fence -->'));
  assert.ok(doc.bodyWithTokens.includes('@@MANUAL_SHOT:real-shot@@'));
});

test('extractShotPlaceholders handles tilde fences and rejects malformed shot directives', () => {
  const { shotIds } = extractShotPlaceholders([
    '~~~md',
    '<!-- shot: hidden-tilde -->',
    '~~~',
    '<!-- shot: ok-shot-1 -->',
  ].join('\n'));
  assert.deepEqual(shotIds, ['ok-shot-1']);
  assert.throws(
    () => extractShotPlaceholders('<!-- shot: INVALID_UPPER -->'),
    /유효하지 않은 캡처 지시자 형식/u,
  );
});

test('BANNED_CLAIMS blocks prose exaggeration but ignores code examples and CSS', () => {
  assert.throws(
    () => assertNoProseBannedClaims('모든 라벨이 100% 일치합니다.', 'sample.md'),
    /금지된 과장 표현/u,
  );
  assert.doesNotThrow(() => {
    assertNoProseBannedClaims([
      '인라인 `width: 100%` 예시는 허용됩니다.',
      '',
      '```css',
      '.bar { width: 100%; }',
      '```',
    ].join('\n'), 'sample.md');
  });
});

test('seven-column input tables split into two four-column tables for A4 print', () => {
  const table7 = [
    '<table>',
    '<thead><tr><th>항목명</th><th>필수</th><th>형식·길이</th><th>기본값</th><th>수정 가능 조건</th><th>오류 메시지</th><th>해결 방법</th></tr></thead>',
    '<tbody><tr><td>설문명</td><td>필수</td><td>100자</td><td>빈 값</td><td>등록 시</td><td>설문명을 입력해 주세요.</td><td>입력</td></tr></tbody>',
    '</table>',
  ].join('');
  const split = splitSevenColumnTablesForPrint(table7);
  assert.equal((split.match(/<table>/g) ?? []).length, 2);
  assert.ok(split.includes('기본 입력 제약 (1/2)'));
  assert.ok(split.includes('수정 조건 및 오류 대응 (2/2)'));

  const table4 = '<table><thead><tr><th>A</th><th>B</th><th>C</th><th>D</th></tr></thead><tbody><tr><td>1</td><td>2</td><td>3</td><td>4</td></tr></tbody></table>';
  assert.equal(splitSevenColumnTablesForPrint(table4), table4);
});

test('loadManualLedgers preserves active ?tab= menus via projectCompositionMenus', () => {
  const ledgers = loadManualLedgers(ROOT);
  const routes = new Set(ledgers.projectedMenus.map((m) => m.modern_route).filter(Boolean));
  assert.ok(routes.has('/admin/survey/hub?tab=stats'), '활성 ?tab=stats 메뉴가 남아야 합니다.');
  assert.ok(routes.has('/admin/survey/hub?tab=templates'), '활성 ?tab=templates 메뉴가 남아야 합니다.');
  assert.ok(routes.has('/admin/survey/hub?tab=questions'), '활성 ?tab=questions 메뉴가 남아야 합니다.');
  assert.ok(!routes.has('/admin/system/layout'), '비활성 화면 구성 예제 메뉴는 제외돼야 합니다.');
});

test('buildManualSite escapes raw HTML/XSS, blocks direct markdown images, and enforces routes/shots', async (t) => {
  const fakeRoot = makeTempDir(t);
  const write = (rel, content) => {
    const abs = join(fakeRoot, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  };
  write('config/project-composer-menus.json', JSON.stringify({
    menus: [{ menu_sn: 1, up_menu_sn: null, menu_ordr: 1, menu_nm: '참여', modern_route: null, use_yn: 'Y', del_yn: 'N' },
      { menu_sn: 2, up_menu_sn: 1, menu_ordr: 1, menu_nm: '설문', modern_route: '/survey', use_yn: 'Y', del_yn: 'N' }],
    navigation: [{ authrt_cd: 'ROLE_USER', menu_sn: 1 }, { authrt_cd: 'ROLE_USER', menu_sn: 2 }],
  }));
  write('config/ui-route-capabilities.json', JSON.stringify({
    routes: [{ route: '/survey', visibleLabel: '설문 목록' }, { route: '/admin/survey/polls', visibleLabel: '투표 관리' }],
  }));
  write('config/governance/permission-catalog.json', JSON.stringify({
    permissions: [{ code: 'POLL_READ_ALL', name: '투표 · 조회 대행', defaultGroups: ['ROLE_ADMIN'] }],
    pagePermissions: { '/survey': [], '/admin/survey/polls': ['POLL_READ_ALL'] },
    pagePermissionModes: { '/admin/survey/polls': 'ALL' },
  }));
  write('frontend/public/fonts/OFL.txt', 'SIL OFL 1.1\n');
  write('docs/01-product/user-manual/survey/user-xss.md', [
    '---',
    'audience: user',
    'workflow: user-xss',
    'title: XSS 검사',
    'order: 1',
    'routes:',
    '  - /survey',
    '---',
    '',
    '<script>alert(1)</script>',
    '',
    '[악성](javascript:alert(2))',
    '',
    '[탭우회](<java\tscript:alert(3)>)',
    '',
    '[제어문자우회](<\u0001javascript:alert(4)>)',
    '',
    '리터럴 &lt;script&gt; 예시',
    '[관리자 설명](admin-secret.md)',
    '[다른 경로의 설명](../survey/admin-secret.md)',
    '[같은 문서](./user-xss.md#details)',
    '[외부 문서](https://example.org/admin-secret.md)',
    '[제외된 문서](unavailable.md)',
    '',
    '<!-- shot: user-only-shot -->',
    '',
  ].join('\n'));
  write('docs/01-product/user-manual/survey/admin-secret.md', [
    '---',
    'audience: admin',
    'workflow: admin-secret',
    'title: 관리자 전용 기능',
    'order: 1',
    'routes:',
    '  - /admin/survey/polls',
    '---',
    '',
    'ADMIN_ONLY_SENTINEL',
    '',
    '<!-- shot: admin-only-shot -->',
    '',
  ].join('\n'));
  write('shots/manifest.json', JSON.stringify({
    commit: 'abc123456789',
    shots: [
      { id: 'user-only-shot', file: 'user-only.png', caption: '사용자 화면' },
      { id: 'admin-only-shot', file: 'admin-only.png', caption: '관리자 화면' },
    ],
  }));
  write('shots/user-only.png', 'USER_PNG');
  write('shots/admin-only.png', 'ADMIN_PNG');

  const outDir = join(fakeRoot, 'out');
  await buildManualSite({
    root: fakeRoot,
    format: 'html',
    shotsDir: join(fakeRoot, 'shots'),
    outDir,
  });

  const userHtml = readFileSync(join(outDir, 'html/user/survey-user-xss.html'), 'utf8');
  assert.ok(userHtml.includes('href="../admin/survey-admin-secret.html"'));
  assert.ok(userHtml.includes('href="../admin/survey-admin-secret.html">다른 경로의 설명</a>'));
  assert.ok(userHtml.includes('href="survey-user-xss.html#details"'));
  assert.ok(userHtml.includes('href="https://example.org/admin-secret.md"'));
  assert.ok(userHtml.includes('제외된 문서') && !userHtml.includes('href="unavailable.md"'));
  assert.ok(!userHtml.includes('<script>alert(1)</script>'));
  assert.ok(userHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(!userHtml.includes('javascript:alert(2)'));
  assert.ok(!userHtml.includes('href="java'));
  assert.ok(!userHtml.includes('alert(3)'));
  assert.ok(!userHtml.includes('alert(4)'));
  assert.ok(!userHtml.match(/<a\b[^>]*href="[^"]*(?:javascript|%09|%01)/i), '우회 링크가 href 로 남아서는 안 됩니다.');
  assert.ok(!userHtml.includes('ADMIN_ONLY_SENTINEL'));
  const userSearch = readFileSync(join(outDir, 'html/user/assets/search-data.js'), 'utf8');
  assert.ok(!userSearch.includes('ADMIN_ONLY_SENTINEL'));
  assert.ok(userSearch.includes('&lt;script&gt;'), '리터럴 &lt;script&gt; 가 이중 언이스케이프로 <script> 가 되면 안 됩니다.');
  assert.ok(!userSearch.includes('<script>'));
  assert.equal(readFileSync(join(outDir, 'html/user/assets/images/user-only.png'), 'utf8'), 'USER_PNG');
  assert.throws(() => readFileSync(join(outDir, 'html/user/assets/images/admin-only.png')));
  assert.ok(readFileSync(join(outDir, 'html/user/licenses/OFL.txt'), 'utf8').includes('SIL OFL'));

  // H5 red proof: 사용자 문서가 관리자 캡처를 참조하면 거부
  write('shots/manifest.json', JSON.stringify({
    commit: 'abc123456789',
    shots: [
      { id: 'user-only-shot', file: 'user-only.png', caption: '사용자 화면', audience: 'user' },
      { id: 'admin-only-shot', file: 'admin-only.png', caption: '관리자 화면', audience: 'admin' },
    ],
  }));
  write('docs/01-product/user-manual/survey/user-cross-shot.md', [
    '---', 'audience: user', 'workflow: cross-shot', 'title: 교차 참조', 'routes:', '  - /survey', '---', '',
    '<!-- shot: admin-only-shot -->', '',
  ].join('\n'));
  await assert.rejects(
    () => buildManualSite({ root: fakeRoot, format: 'html', shotsDir: join(fakeRoot, 'shots'), outDir }),
    /user 문서가 admin 캡처/u,
  );
  rmSync(join(fakeRoot, 'docs/01-product/user-manual/survey/user-cross-shot.md'));

  // H5 red proof: 직접 ![]() 이미지 링크 거부
  write('docs/01-product/user-manual/survey/user-bad-img.md', [
    '---', 'audience: user', 'workflow: bad-img', 'title: 나쁜 이미지', 'routes:', '  - /survey', '---', '',
    '![금지](./nope.png)', '',
  ].join('\n'));
  await assert.rejects(
    () => buildManualSite({ root: fakeRoot, format: 'html', shotsDir: join(fakeRoot, 'shots'), outDir }),
    /직접 이미지 링크/u,
  );
  rmSync(join(fakeRoot, 'docs/01-product/user-manual/survey/user-bad-img.md'));

  // H5 red proof: 미등록 route 거부
  write('docs/01-product/user-manual/survey/user-bad-route.md', [
    '---', 'audience: user', 'workflow: bad-route', 'title: 없는 경로', 'routes:', '  - /no-such-route', '---', '', '내용',
  ].join('\n'));
  await assert.rejects(
    () => buildManualSite({ root: fakeRoot, format: 'html', shotsDir: join(fakeRoot, 'shots'), outDir }),
    /등록되지 않은 route/u,
  );
  rmSync(join(fakeRoot, 'docs/01-product/user-manual/survey/user-bad-route.md'));

  // H5 red proof: 누락된 shotId 거부
  write('docs/01-product/user-manual/survey/user-missing-shot.md', [
    '---', 'audience: user', 'workflow: missing-shot', 'title: 없는 샷', 'routes:', '  - /survey', '---', '',
    '<!-- shot: never-captured -->',
  ].join('\n'));
  await assert.rejects(
    () => buildManualSite({ root: fakeRoot, format: 'html', shotsDir: join(fakeRoot, 'shots'), outDir }),
    /manifest에 없는 shotId/u,
  );
});

test('real survey manuals build cleanly in preview html mode', async (t) => {
  const outDir = makeTempDir(t, 'manual-preview-');
  const result = await buildManualSite({
    root: ROOT,
    moduleFilter: 'survey',
    format: 'html',
    shotsDir: join(outDir, 'no-shots'),
    outDir,
    allowMissingShots: true,
  });
  assert.equal(result.html.user.documentCount, 2);
  assert.equal(result.html.admin.documentCount, 4);

  const adminIndex = readFileSync(join(outDir, 'html/admin/index.html'), 'utf8');
  assert.ok(adminIndex.includes('href="survey-questionnaire-manage.html">관리 센터 → 설문·투표 관리 → 설문템플릿관리</a>'));
  assert.ok(adminIndex.includes('href="survey-questionnaire-manage.html">관리 센터 → 설문·투표 관리 → 질문관리</a>'));
  assert.ok(adminIndex.includes('href="survey-opinion-manage.html">관리 센터 → 설문·투표 관리 → 설문 통계 및 결과 분석</a>'));

  const opinionHtml = readFileSync(join(outDir, 'html/admin/survey-opinion-manage.html'), 'utf8');
  const opinionLedger = opinionHtml.match(/<section class="ledger-card"[^>]*>[\s\S]*?<\/section>/)?.[0] ?? '';
  assert.ok(opinionLedger.includes('?tab=manage'));
  assert.ok(opinionLedger.includes('?tab=stats'));
  assert.ok(!opinionLedger.includes('?tab=templates'));
  assert.ok(!opinionLedger.includes('?tab=questions'));
  const questionnaireHtml = readFileSync(join(outDir, 'html/admin/survey-questionnaire-manage.html'), 'utf8');
  const questionnaireLedger = questionnaireHtml.match(/<section class="ledger-card"[^>]*>[\s\S]*?<\/section>/)?.[0] ?? '';
  assert.ok(questionnaireLedger.includes('?tab=templates'));
  assert.ok(questionnaireLedger.includes('?tab=questions'));
  assert.ok(!questionnaireLedger.includes('?tab=manage'));
  assert.ok(!questionnaireLedger.includes('?tab=stats'));
});

test('buildMenuTreeHtml supports anchorMode for PDF internal chapter links', () => {
  const ledgers = loadManualLedgers(ROOT);
  const opinionDoc = parseManualDocument({
    source: '---\naudience: admin\nworkflow: opinion-manage\ntitle: 여론조사 관리\nroutes:\n  - /admin/survey/hub\ntabs:\n  - manage\n  - stats\n---\n본문\n',
    moduleId: 'survey',
    filePath: 'a.md',
    relPath: 'docs/01-product/user-manual/survey/a.md',
  });
  const questionnaireDoc = parseManualDocument({
    source: '---\naudience: admin\nworkflow: questionnaire-manage\ntitle: 질문 관리\nroutes:\n  - /admin/survey/hub\ntabs:\n  - templates\n  - questions\n---\n본문\n',
    moduleId: 'survey',
    filePath: 'b.md',
    relPath: 'docs/01-product/user-manual/survey/b.md',
  });
  const html = buildMenuTreeHtml([opinionDoc, questionnaireDoc], ledgers, 'admin', { anchorMode: true });
  assert.ok(html.includes('href="#chapter-survey-opinion-manage"'));
  assert.ok(html.includes('href="#chapter-survey-questionnaire-manage"'));
  assert.ok(!html.includes('.html"'));
});

test('buildManualSite emits empty-state output when no module manuals exist', async (t) => {
  const fakeRoot = makeTempDir(t, 'manual-empty-');
  mkdirSync(join(fakeRoot, 'docs/01-product/user-manual'), { recursive: true });
  const outDir = join(fakeRoot, 'out');
  const result = await buildManualSite({
    root: fakeRoot,
    format: 'both',
    shotsDir: join(fakeRoot, 'no-shots'),
    outDir,
  });
  assert.equal(result.documentCount, 0);
  const launcher = readFileSync(join(outDir, 'html/index.html'), 'utf8');
  assert.ok(launcher.includes('수록 업무 0개'));
  const manifest = JSON.parse(readFileSync(join(outDir, 'html/manifest.json'), 'utf8'));
  assert.equal(manifest.documentCount, 0);
  assert.deepEqual(manifest.documents, []);
  assert.deepEqual(manifest.images, []);
});

test('buildManualSite supports per-module shot manifests, multi-module filter, and module-grouped sidebar', async (t) => {
  const fakeRoot = makeTempDir(t, 'manual-multi-');
  const write = (rel, content) => {
    const abs = join(fakeRoot, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  };
  write('config/modules/survey.json', JSON.stringify({ id: 'survey', label: '설문·투표' }));
  write('config/project-composer-menus.json', JSON.stringify({
    menus: [{ menu_sn: 1, up_menu_sn: null, menu_ordr: 1, menu_nm: '참여', modern_route: '/survey', use_yn: 'Y', del_yn: 'N' }],
    navigation: [{ authrt_cd: 'ROLE_USER', menu_sn: 1 }],
  }));
  write('config/ui-route-capabilities.json', JSON.stringify({
    routes: [
      { route: '/login', visibleLabel: '로그인' },
      { route: '/survey', visibleLabel: '설문 목록' },
    ],
  }));
  write('config/governance/permission-catalog.json', JSON.stringify({
    permissions: [],
    pagePermissions: { '/login': [], '/survey': [] },
    pagePermissionModes: {},
  }));
  write('docs/01-product/user-manual/core/user-login.md', [
    '---', 'audience: user', 'workflow: user-login', 'title: 로그인 안내', 'order: 1', 'routes:', '  - /login', '---', '',
    '<!-- shot: core-login-shot -->', '',
  ].join('\n'));
  write('docs/01-product/user-manual/survey/user-survey.md', [
    '---', 'audience: user', 'workflow: user-survey', 'title: 설문 안내', 'order: 1', 'routes:', '  - /survey', '---', '',
    '<!-- shot: survey-list-shot -->', '',
  ].join('\n'));
  write('shots/core/manifest.json', JSON.stringify({
    moduleId: 'core',
    commit: '111111111111',
    capturedAt: '2026-12-19T00:00:00Z',
    shots: [{ id: 'core-login-shot', file: 'core-login.png', caption: '로그인', audience: 'user' }],
  }));
  write('shots/core/core-login.png', 'CORE_PNG');
  write('shots/survey/manifest.json', JSON.stringify({
    moduleId: 'survey',
    commit: '222222222222',
    capturedAt: '2026-12-19T01:00:00Z',
    shots: [{ id: 'survey-list-shot', file: 'survey-list.png', caption: '설문 목록', audience: 'user' }],
  }));
  write('shots/survey/survey-list.png', 'SURVEY_PNG');

  const outDir = join(fakeRoot, 'out');
  const result = await buildManualSite({
    root: fakeRoot,
    moduleFilter: ['core', 'survey'],
    format: 'html',
    shotsDir: join(fakeRoot, 'shots'),
    outDir,
  });
  assert.equal(result.html.user.documentCount, 2);
  assert.equal(readFileSync(join(outDir, 'html/user/assets/images/core-login.png'), 'utf8'), 'CORE_PNG');
  assert.equal(readFileSync(join(outDir, 'html/user/assets/images/survey-list.png'), 'utf8'), 'SURVEY_PNG');

  const indexHtml = readFileSync(join(outDir, 'html/user/index.html'), 'utf8');
  assert.ok(indexHtml.includes('<div class="nav-section">공통 기반</div>'));
  assert.ok(indexHtml.includes('<div class="nav-section">설문·투표</div>'));
  assert.ok(indexHtml.indexOf('공통 기반') < indexHtml.indexOf('설문·투표'));
  assert.ok(readFileSync(join(outDir, 'html/user/core-user-login.html'), 'utf8').includes('111111111111'));
  assert.ok(readFileSync(join(outDir, 'html/user/survey-user-survey.html'), 'utf8').includes('222222222222'));
});

test('loadShotsManifest rejects duplicate shotId across module manifests', async (t) => {
  const fakeRoot = makeTempDir(t, 'manual-dup-shot-');
  const write = (rel, content) => {
    const abs = join(fakeRoot, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  };
  write('config/project-composer-menus.json', JSON.stringify({
    menus: [{ menu_sn: 1, up_menu_sn: null, menu_ordr: 1, menu_nm: '로그인', modern_route: '/login', use_yn: 'Y', del_yn: 'N' }],
    navigation: [{ authrt_cd: 'ROLE_USER', menu_sn: 1 }],
  }));
  write('config/ui-route-capabilities.json', JSON.stringify({ routes: [{ route: '/login', visibleLabel: '로그인' }] }));
  write('config/governance/permission-catalog.json', JSON.stringify({ permissions: [], pagePermissions: { '/login': [] }, pagePermissionModes: {} }));
  write('docs/01-product/user-manual/core/user-login.md', '---\naudience: user\nworkflow: user-login\ntitle: 로그인\nroutes:\n  - /login\n---\n본문\n');
  write('shots/core/manifest.json', JSON.stringify({ moduleId: 'core', shots: [{ id: 'dup-shot', file: 'a.png', caption: 'A' }] }));
  write('shots/survey/manifest.json', JSON.stringify({ moduleId: 'survey', shots: [{ id: 'dup-shot', file: 'b.png', caption: 'B' }] }));

  await assert.rejects(
    () => buildManualSite({ root: fakeRoot, format: 'html', shotsDir: join(fakeRoot, 'shots'), outDir: join(fakeRoot, 'out') }),
    /중복된 shotId/u,
  );
});

test('loadShotsManifest rejects colliding image file basenames across module manifests', async (t) => {
  const fakeRoot = makeTempDir(t, 'manual-dup-file-');
  const write = (rel, content) => {
    const abs = join(fakeRoot, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  };
  write('config/project-composer-menus.json', JSON.stringify({
    menus: [{ menu_sn: 1, up_menu_sn: null, menu_ordr: 1, menu_nm: '로그인', modern_route: '/login', use_yn: 'Y', del_yn: 'N' }],
    navigation: [{ authrt_cd: 'ROLE_USER', menu_sn: 1 }],
  }));
  write('config/ui-route-capabilities.json', JSON.stringify({ routes: [{ route: '/login', visibleLabel: '로그인' }] }));
  write('config/governance/permission-catalog.json', JSON.stringify({ permissions: [], pagePermissions: { '/login': [] }, pagePermissionModes: {} }));
  write('docs/01-product/user-manual/core/user-login.md', '---\naudience: user\nworkflow: user-login\ntitle: 로그인\nroutes:\n  - /login\n---\n본문\n');
  write('shots/core/manifest.json', JSON.stringify({ moduleId: 'core', shots: [{ id: 'shot-a', file: 'shared.png', caption: 'A' }] }));
  write('shots/survey/manifest.json', JSON.stringify({ moduleId: 'survey', shots: [{ id: 'shot-b', file: 'shared.png', caption: 'B' }] }));

  await assert.rejects(
    () => buildManualSite({ root: fakeRoot, format: 'html', shotsDir: join(fakeRoot, 'shots'), outDir: join(fakeRoot, 'out') }),
    /캡처 파일명 충돌/u,
  );
});

test('publishShots ships only the pictures the manuals call and changes nothing when manual and pictures disagree', async (t) => {
  const root = makeTempDir(t);
  const manual = join(root, 'docs/01-product/user-manual/note');
  const captures = join(root, 'build/manual/captures/note');
  mkdirSync(join(manual, 'shots'), { recursive: true });
  mkdirSync(captures, { recursive: true });
  const take = (...shots) => writeFileSync(join(captures, 'manifest.json'), JSON.stringify({ shots: shots.map(([id, audience = 'user']) => ({ id, audience })) }));
  writeFileSync(join(manual, 'user-note.md'), '---\r\naudience: user\r\n---\r\n# 쪽지\r\n<!-- shot: note-list -->\r\n\r\n**그림 1**\n<!-- shot: note-form -->\n');
  for (const id of ['note-list', 'note-form', 'note-unused']) writeFileSync(join(captures, `${id}.png`), id);
  for (const file of ['note-old.png', 'memo.txt']) writeFileSync(join(manual, 'shots', file), '옛 파일');
  const publish = () => publishShots({ root, encode: async (bytes) => Buffer.concat([Buffer.from('작게:'), bytes]) });

  take(['note-list'], ['note-form', 'admin']);
  await assert.rejects(publish, /대상이 다른 사진 note\/note-form\(user 원고\)/);
  take(['note-list']);
  await assert.rejects(publish, /찍지 않은 사진 note\/note-form/);
  take(['note-list'], ['note-form'], ['note-gone']);
  writeFileSync(join(manual, 'admin-note.md'), '---\naudience: admin\n---\n <!-- shot: note-list -->\n');
  await assert.rejects(publish, /대상이 다른 사진 note\/note-list\(admin 원고\)/);
  writeFileSync(join(manual, 'admin-note.md'), '---\naudience: admin\n---\n<!-- shot: Note_List -->\n');
  await assert.rejects(publish, /유효하지 않은 캡처 지시자/);
  writeFileSync(join(manual, 'admin-note.md'), '---\naudience: user\n---\n<!-- shot: note-gone -->\n');
  await assert.rejects(publish, /ENOENT/, '촬영 기록에만 있고 파일이 없는 사진');
  rmSync(join(manual, 'admin-note.md'));
  assert.deepEqual(readdirSync(join(manual, 'shots')).sort(), ['memo.txt', 'note-old.png'], '맞지 않으면 아무것도 바꾸지 않는다');

  take(['note-list'], ['note-form'], ['note-unused']);
  assert.deepEqual(await publish(), { written: ['note/shots/note-list.png', 'note/shots/note-form.png'], unchanged: [], removed: ['note/shots/note-old.png'] });
  assert.equal(readFileSync(join(manual, 'shots/note-list.png'), 'utf8'), '작게:note-list');
  assert.deepEqual(readdirSync(join(manual, 'shots')).sort(), ['memo.txt', 'note-form.png', 'note-list.png']);

  take(['note-form']);
  assert.deepEqual(await publish(), { written: [], unchanged: ['note/shots/note-form.png'], removed: [] }, '다시 찍지 않은 사진은 그대로 둔다');
});
