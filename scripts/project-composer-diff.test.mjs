import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { compositionDigest, loadProjectComposerCatalog } from './project-composer-catalog.mjs';
import { compositionDiff } from './project-composer-diff.mjs';
import { projectCompositionMenus } from './project-composer-db.mjs';
import { loadProjectComposerMenus } from './project-composer-menu-preview.mjs';
import { resolveProjectRecipe } from './project-composer-recipe.mjs';
import { createComposerEngine, diffSummary } from './project-composer.mjs';

const root = resolve(import.meta.dirname, '..');
const catalog = loadProjectComposerCatalog(root);
const menus = loadProjectComposerMenus(root).menus;
const recipe = selection => ({ schemaVersion: 1, project: { name: 'agency-project' }, sourceRef: 'HEAD', selection,
  database: { vendor: 'postgresql' }, backendLayout: 'multi-module' });
const diffOf = (selection, domain, source = catalog) => compositionDiff({ catalog: source, menus, recipe: recipe(selection), domain });
const menuCount = composition => projectCompositionMenus({ menus, menuRoutes: composition.menuRoutes, excludedMenuTabs: composition.excludedMenuTabs }).menus.length;

/*
 * 계획 차이(설계서 10장 POST /api/plan/diff, E3). 카드를 누르기 전에 무엇이 늘고 주는지 보인다.
 * 화면처럼 누르면 직접 선택이 되므로, 차이는 '지금 구성'과 '하나를 더하거나 뺀 직접 선택'의 해석 결과다.
 */
test('adding or removing one feature reports exactly the resolver difference for every single selection', () => {
  const empty = resolveProjectRecipe(recipe({ domains: [] }), catalog);
  for (const { id } of catalog.capabilities) {
    const alone = resolveProjectRecipe(recipe({ domains: [id] }), catalog);
    const added = diffOf({ domains: [] }, id);
    assert.equal(added.action, 'add', id);
    assert.deepEqual(added.added, alone.resolvedDomains, id);
    assert.deepEqual(added.removed, [], id);
    assert.deepEqual(added.counts.tables, [empty.tables.length, alone.tables.length], id);
    assert.deepEqual(added.counts.permissions, [empty.permissionCodes.length, alone.permissionCodes.length], id);
    assert.deepEqual(added.counts.menus, [menuCount(empty), menuCount(alone)], id);
    const removed = diffOf({ domains: [id] }, id);
    assert.equal(removed.action, 'remove', id);
    assert.deepEqual(removed.removed, alone.resolvedDomains, id);
    assert.deepEqual(removed.retainedBy, [], id);
    assert.deepEqual(removed.counts.tables, [alone.tables.length, empty.tables.length], id);
  }
});

test('a feature that another selection still requires stays, and the diff names what holds it', () => {
  const kept = diffOf({ domains: ['board', 'comment'] }, 'comment');
  assert.deepEqual(kept.retainedBy, ['board']);
  assert.deepEqual([kept.added, kept.removed], [[], []]);
  assert.equal(diffSummary(kept, catalog), '빼도 게시판·지식이 요구해 계속 포함됩니다.');
  // 시작 구성에서 카드를 누르면 직접 선택으로 바뀐다. 협업 기본에서 게시판을 빼도 다른 선택이 게시판을 붙잡는다.
  const preset = diffOf({ preset: 'collaboration' }, 'board');
  assert.equal(preset.action, 'remove');
  // 쪽지는 협업 허브 탭 기여라 게시판을 붙잡지 않는다(허브 분해 H1). 실시간 대시보드는 게시판을 포트로 읽는다(Phase 2 9단계).
  assert.deepEqual(preset.retainedBy, ['comment', 'scrap']);
  // 지식 허브가 게시판 셸이 된 뒤(허브 분해 H2) 직접 선택으로 바뀌어도 들어오는 기능이 없다.
  assert.deepEqual([preset.added, preset.removed], [[], []]);
  assert.equal(diffSummary(preset, catalog), '빼도 댓글, 스크랩이 요구해 계속 포함됩니다.');
  // 시작 구성은 같은 목록의 직접 선택과 결과가 같다(해석기 단일화, 11단계 C2). 카드를 눌러 직접 선택으로 바뀌어도 차이는 누른 기능의
  //   것뿐이다 — 시작 구성에서 출발한 차이와 같은 목록의 직접 선택에서 출발한 차이가 모든 기능에서 같다.
  for (const { id: presetId, domains } of catalog.presets) for (const { id } of catalog.capabilities) {
    assert.deepEqual(diffOf({ preset: presetId }, id), diffOf({ domains }, id), `${presetId}/${id}`);
  }
});

test('degradations appear when a partner is missing and resolve only when the partner arrives', () => {
  const key = edge => `${edge.from}>${edge.to}`;
  const keys = edges => edges.map(key).sort();
  assert.deepEqual(keys(diffOf({ domains: [] }, 'mail').degraded.added), ['mail>addressbook', 'mail>notification']);
  assert.deepEqual(keys(diffOf({ domains: ['mail'] }, 'notification').degraded.resolved), ['core>notification', 'mail>notification']);
  assert.deepEqual(keys(diffOf({ domains: ['mail', 'notification'] }, 'notification').degraded.added), ['core>notification', 'mail>notification']);
  // 출발 기능을 빼서 함께 사라진 저하는 해소가 아니다.
  assert.deepEqual(diffOf({ domains: ['mail'] }, 'mail').degraded.resolved, []);
});

test('a selection that would break a required foreign key is reported as a blocker', () => {
  const { catalogHash, ...body } = structuredClone(catalog);
  body.capabilities.find(capability => capability.id === 'comment').requires = [];
  const loose = { ...body, catalogHash: compositionDigest(body) };
  const diff = diffOf({ domains: [] }, 'comment', loose);
  assert.deepEqual(diff.blockers, ['fk_tb_bbs_comment_tb_bbs_item', 'fk_tb_bbs_comment_tb_bbs_master']);
  assert.match(diffSummary(diff, loose), / · 필수 외래 키 때문에 생성할 수 없습니다$/);
  assert.throws(() => diffOf({ domains: [] }, 'retired'), /Unknown domain: retired/);
});

test('the diff sentence uses signed counts, puts the toggled feature first and shortens long lists', () => {
  assert.match(diffSummary(diffOf({ domains: [] }, 'mail'), catalog), /^고르면 기능 \+1 · 테이블 \+1 · 메뉴 \+\d+ · 권한 \+\d+ · 줄어드는 동작 2건 생김$/);
  assert.match(diffSummary(diffOf({ domains: ['mail'] }, 'mail'), catalog), /^빼면 기능 −1 · 테이블 −1 · 메뉴 −\d+ · 권한 −\d+$/);
  assert.match(diffSummary(diffOf({ domains: ['mail'] }, 'notification'), catalog), / · 줄어들던 동작 2건 해소$/);
  // 쪽지는 혼자 들어온다(허브 분해 H1 — 협업 허브가 core 셸이 되어 스크랩·게시판을 끌어오지 않는다).
  assert.match(diffSummary(diffOf({ domains: [] }, 'note'), catalog), /^고르면 기능 \+1 · 테이블 \+\d+ · /);
  // 도움말은 게시판·댓글을 끌어온다. 실시간 대시보드는 혼자 들어오고 게시판이 없으면 오늘 등록된 글 카드만 줄어든다(Phase 2 9단계 —
  //   게시판은 포트로 읽는다. 2026-10-20 실시간 구역이 내 알림을 따로 구독하지 않아 알림도 끌어오지 않는다).
  const help = diffSummary(diffOf({ domains: [] }, 'help'), catalog);
  assert.match(help, /^고르면 기능 \+3\(들어옴: 도움말·온라인 매뉴얼, 게시판·지식, 댓글\) · /);
  assert.doesNotMatch(help, /[A-Za-z]/);
  assert.match(diffSummary(diffOf({ domains: ['help'] }, 'help'), catalog), /^빼면 기능 −3\(빠짐: 도움말·온라인 매뉴얼, 게시판·지식, 댓글\) · /);
  assert.match(diffSummary(diffOf({ domains: [] }, 'dashboard'), catalog), /^고르면 기능 \+1 · 테이블 0 · 메뉴 0 · 권한 0 · 줄어드는 동작 1건 생김$/);
  // 하나를 빼는데 다른 기능이 들어오면 양쪽을 모두 밝힌다(순 증감만 보이면 무엇이 빠지는지 알 수 없다). 시작 구성이 같은 목록의
  //   직접 선택과 같아진 뒤(11단계 C2) 해석기는 그런 차이를 만들지 않으므로 문장 규칙만 차이 값으로 본다.
  const both = { domain: 'dashboard', action: 'remove', added: ['help'], removed: ['dashboard'], retainedBy: [],
    counts: { tables: [10, 10], permissions: [5, 5], menus: [3, 3] }, degraded: { added: [], resolved: [] }, blockers: [] };
  assert.equal(diffSummary(both, catalog), '빼면 기능 0(들어옴: 도움말·온라인 매뉴얼; 빠짐: 실시간 대시보드) · 테이블 0 · 메뉴 0 · 권한 0');
  // 넷 이상이면 셋만 이름을 대고 나머지는 수로 줄인다(합성 — 게시판이 화면을 함께 쓰는 기능 둘을 요구해 게시판까지 네 기능이 들어온다).
  const { catalogHash, ...body } = structuredClone(catalog);
  body.capabilities.find(capability => capability.id === 'board').requires.push(
    { domain: 'help', kind: 'shared-ui', customOnly: true, reason: 'x', evidence: 'x', userReason: '도움말을 함께 씁니다.' },
    { domain: 'community', kind: 'shared-ui', customOnly: true, reason: 'x', evidence: 'x', userReason: '커뮤니티를 함께 씁니다.' });
  const shared = { ...body, catalogHash: compositionDigest(body) };
  assert.match(diffSummary(diffOf({ domains: [] }, 'board', shared), shared), /^고르면 기능 \+4\(들어옴: 게시판·지식, [^)]+ 외 1개\) · /);
});

test('the engine reuses the last loaded catalog for diffs and never reloads it per preview', () => {
  // 두 번째 적재부터는 게시판 이름이 바뀐 카탈로그를 돌려준다. 계획 뒤 미리보기가 새 카탈로그를 쓰는지 이름으로 확인한다.
  const { catalogHash, ...body } = structuredClone(catalog);
  body.capabilities.find(capability => capability.id === 'board').label = '새 게시판';
  const renamed = { ...body, catalogHash: compositionDigest(body) };
  const latest = structuredClone(body);
  latest.capabilities.find(capability => capability.id === 'board').label = '최신 게시판';
  const versions = [catalog, renamed, { ...latest, catalogHash: compositionDigest(latest) }];
  let loads = 0;
  const engine = createComposerEngine({ root, loadCatalog: () => { loads += 1; return versions[Math.min(loads, versions.length) - 1]; } });
  const kept = () => engine.diff(recipe({ domains: ['board', 'comment'] }), 'comment').summary;
  assert.equal(kept(), '빼도 게시판·지식이 요구해 계속 포함됩니다.');
  assert.equal(loads, 1);
  for (let index = 0; index < 5; index += 1) engine.diff(recipe({ domains: ['mail'] }), 'survey');
  assert.equal(loads, 1, 'previews reuse the loaded catalog');
  // 계획은 카탈로그를 새로 적재하고, 이후 미리보기는 그 카탈로그를 쓴다.
  engine.plan(recipe({ domains: ['mail'] }));
  assert.equal(loads, 2);
  assert.equal(kept(), '빼도 새 게시판이 요구해 계속 포함됩니다.');
  assert.equal(loads, 2);
  // 화면이 카탈로그를 다시 받으면(재연결) 미리보기도 그 카탈로그를 쓴다.
  engine.catalog();
  assert.equal(loads, 3);
  assert.equal(kept(), '빼도 최신 게시판이 요구해 계속 포함됩니다.');
  assert.equal(loads, 3);
});

test('one generation loads the catalog exactly once and composes with that load', async t => {
  // 생성도 계획처럼 카탈로그를 새로 적재하고, 계획이 적재한 그 카탈로그로 구성을 푼다. 미리보기가 둔 카탈로그를 다시 쓰거나
  // 한 생성에서 두 번 적재하면 붉다. 적재마다 게시판 이름이 다른 카탈로그를 돌려줘 구성이 어느 적재로 풀렸는지 해시로 본다.
  const outputRoot = realpathSync(mkdtempSync(join(tmpdir(), 'composer-diff-generate-')));
  t.after(() => rmSync(outputRoot, { recursive: true, force: true }));
  const relabel = label => {
    const { catalogHash, ...body } = structuredClone(catalog);
    body.capabilities.find(capability => capability.id === 'board').label = label;
    return { ...body, catalogHash: compositionDigest(body) };
  };
  const versions = ['첫 적재', '둘째 적재', '셋째 적재'].map(relabel);
  let loads = 0;
  const engine = createComposerEngine({ root, outputRoot, fingerprint: () => 'a'.repeat(64),
    run: async command => assert.fail(`no command runs before the database stage: ${command}`),
    loadCatalog: () => { loads += 1; return versions[Math.min(loads, versions.length) - 1]; } });
  engine.diff(recipe({ domains: ['mail'] }), 'survey');
  assert.equal(loads, 1);
  // 구성을 쓴 뒤 DB 단계에 들어가기 전에 취소로 멈춘다(명령·Docker 를 돌리지 않는다).
  const controller = new AbortController();
  await assert.rejects(() => engine.generate(recipe({ domains: ['mail'] }), { signal: controller.signal,
    onProgress: ({ stage }) => { if (stage === 'resolve') controller.abort(); } }), error => error.code === 'CANCELLED');
  assert.equal(loads, 2, 'one generation loads the catalog exactly once');
  const [job] = readdirSync(join(outputRoot, 'build/project-composer/jobs'));
  const composition = JSON.parse(readFileSync(join(outputRoot, 'build/project-composer/jobs', job, 'composition.json'), 'utf8'));
  assert.equal(composition.catalogHash, versions[1].catalogHash, 'the composition is resolved from the catalog this generation loaded');
});
