import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { documentationLinks, maskExamples, ownedMarkdown, validateDocumentationLinks } from './docs-link-integrity.mjs';
import { VENDOR_SCHEMA_ALIAS, vendorReadme } from './project-composer-vendor-project.mjs';
import { VENDOR_ADAPTERS, loadVendorLedger } from './project-composer-vendors.mjs';
import { loadComposerModules } from './composer-modules.mjs';
import {
  UPSTREAM_ONLY_END, UPSTREAM_ONLY_START, dropDanglingIndexRows, dropUpstreamOnlyBlocks, expectedGeneratedAliases, generatedReadmeIntro,
  SHARED_DB_APPLY_LOG, insertGeneratedReadmeIntro, nonInlineLinks, ownedDocFiles, projectGeneratedDocs, projectReadmeLayout, projectSharedDbApplyLog,
  pruneUnselectedModuleManuals, readmeMentionErrors, rewriteDanglingLinks, simulateGeneratedReadme, upstreamOnlySubjects,
} from './reusable-source-docs.mjs';
import { readProducerAssetLedger } from './reusable-product-assets.mjs';
import { isCopyableSourceFile, trackedAndUntrackedFiles } from './reusable-source-tree.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** 생성물 모양의 임시 트리. 헌법 metadata 는 검사기가 요구하는 최소 모양만 둔다. */
function artifact(files) {
  const root = mkdtempSync(join(tmpdir(), 'reusable-docs-'));
  const all = {
    '.agent/knowledge/backend-api-constitution/metadata.json': '{"references":["README.md"]}',
    '.agent/knowledge/frontend-ux-constitution/metadata.json': '{"references":["README.md"]}',
    '.agent/knowledge/db-standard-constitution/metadata.json': '{"references":["README.md"]}',
    'README.md': '# Product\n',
    ...files,
  };
  for (const [rel, text] of Object.entries(all)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}
const read = (root, rel) => readFileSync(join(root, rel), 'utf8');
/** 목적지에 gone 이 들어 있으면 없는 파일, #없는 으로 끝나면 절만 없는 것으로 보는 판정(순수 함수 시험용). */
const fakeJudge = raw => (raw.includes('gone') ? 'missing-file' : raw.includes('#없는') ? 'missing-anchor' : 'keep');

test('a link to a removed file keeps its words, and a link to a kept file is left alone', () => {
  const root = artifact({
    'docs/03-guides/guide.md': [
      '# Guide',
      '',
      '도구는 [생성기 가이드](project-composer-guide.md)와 [검사기](../../scripts/removed-tool.mjs)에 있다.',
      '남는 문서는 [시작 안내](getting-started.md)다. 바깥은 [사이트](https://example.org/a)다.',
      '그림: ![구성도](images/removed.png)',
      '',
    ].join('\n'),
    'docs/03-guides/getting-started.md': '# 시작 안내\n',
  });
  try {
    const summary = projectGeneratedDocs(root);
    assert.equal(read(root, 'docs/03-guides/guide.md'), [
      '# Guide',
      '',
      '도구는 생성기 가이드와 검사기에 있다.',
      '남는 문서는 [시작 안내](getting-started.md)다. 바깥은 [사이트](https://example.org/a)다.',
      '그림: 구성도',
      '',
    ].join('\n'));
    assert.deepEqual({ changedFiles: summary.changedFiles, unlinked: summary.unlinked, defragmented: summary.defragmented }, {
      changedFiles: 1, unlinked: 3, defragmented: 0,
    });
    // 다시 돌리면 바꿀 것이 없다.
    assert.equal(projectGeneratedDocs(root).changedFiles, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a link whose file stays but whose section is gone keeps the file link', () => {
  const root = artifact({
    'docs/a.md': '# A\n\n[지운 절](b.md#없는-절) · [남은 절](b.md#남은-절) · [이 문서의 없는 절](#없는-절)\n',
    'docs/b.md': '# B\n\n## 남은 절\n',
  });
  try {
    const summary = projectGeneratedDocs(root);
    assert.equal(read(root, 'docs/a.md'), '# A\n\n[지운 절](b.md) · [남은 절](b.md#남은-절) · 이 문서의 없는 절\n');
    assert.equal(summary.defragmented, 1);
    assert.equal(summary.unlinked, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('code examples, comments and line endings are left as they are', () => {
  const source = [
    '# 예시',
    '',
    '`[인라인](gone.md)` 은 예시다.',
    '',
    '```md',
    '[펜스 안](gone.md)',
    '```',
    '',
    '> ~~~md',
    '> [인용문 안의 펜스](gone.md)',
    '> ~~~',
    '',
    '<!-- [주석](gone.md)',
    '[여러 줄 주석](gone.md) -->',
    '실제 링크는 [여기](gone.md)다.',
    '',
  ].join('\r\n');
  const masked = maskExamples(source);
  assert.equal(masked.length, source.length, '가린 글의 길이는 원문과 같다');
  assert.equal(masked.split('\r\n').length, source.split('\r\n').length);
  const rewritten = rewriteDanglingLinks(source, fakeJudge);
  assert.equal(rewritten.unlinked, 1);
  assert.equal(rewritten.text, source.replace('[여기](gone.md)', '여기'));
  // 검사기도 같은 범위를 예시로 본다 — 예시 안의 링크는 링크가 아니다.
  assert.deepEqual(documentationLinks(source), ['gone.md']);
});

test('titles, brackets in words, several links on one line and section names with parentheses keep their surroundings', () => {
  const cases = [
    ['[a](gone.md "round ) bracket") 뒤', 'a 뒤'],
    ["[a](gone.md 'single') 뒤", 'a 뒤'],
    ['[a](<gone file.md> "t") 뒤', 'a 뒤'],
    ['[a\\]b](gone.md) 뒤', 'a\\]b 뒤'],
    ['[`x[0]`](gone.md) 뒤', '`x[0]` 뒤'],
    ['[하나](gone.md), [둘](kept.md), [셋](gone/x.md)', '하나, [둘](kept.md), 셋'],
    ['[절](kept.md#없는(절)) 뒤', '[절](kept.md) 뒤'],
    ['[절](kept.md#없는-절 "제목") 뒤', '[절](kept.md "제목") 뒤'],
    ['[남음](kept.md "gone 은 제목일 뿐") 뒤', '[남음](kept.md "gone 은 제목일 뿐") 뒤'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(rewriteDanglingLinks(input, fakeJudge).text, expected, input);
  }
});

test('a badge keeps the part that still has a target', () => {
  // 안쪽 그림만 없어지면 글자 링크로, 바깥 대상만 없어지면 그림으로, 둘 다 없어지면 글자로 남는다.
  assert.equal(rewriteDanglingLinks('[![badge](gone.svg)](README.md)', fakeJudge).text, '[badge](README.md)');
  assert.equal(rewriteDanglingLinks('[![badge](kept.svg)](gone.md)', fakeJudge).text, '![badge](kept.svg)');
  assert.deepEqual(rewriteDanglingLinks('[![badge](gone.svg)](gone.md) 끝', fakeJudge), { text: 'badge 끝', unlinked: 2, defragmented: 0 });
  // 검사기도 바깥 대상과 안쪽 그림을 둘 다 본다(전에는 바깥 대상을 놓쳤다).
  assert.deepEqual(documentationLinks('[![badge](kept.svg)](gone.md)'), ['gone.md', 'kept.svg']);
  assert.deepEqual(documentationLinks('![t](guide(part).png)'), ['guide(part).png']);
});

test('the docs index drops only the rows that introduce a removed document', () => {
  const index = [
    '# 문서',
    '',
    '[kept.md](03-guides/kept.md) — 남는 문서.',
    '',
    '[gone.md](03-guides/gone.md) — 없어진 문서.',
    '',
    '| 문서 | 내용 |',
    '|---|---|',
    '| [kept.md](<03-guides/kept.md>) | 남는다 |',
    '| [gone.md](03-guides/gone.md) | 없어졌다 — [남는 문서](03-guides/kept.md)도 말한다 |',
    '| 설명 지도 | [없어진 가이드](03-guides/gone.md) — `npm run x` |',
    '| 두 링크 | [gone.md](03-guides/gone.md) 과 [kept.md](03-guides/kept.md) |',
    '| [kept.md](03-guides/kept.md#없는-절) | 절만 없다 |',
    '',
    '```md',
    '| [gone.md](03-guides/gone.md) | 예시 행 |',
    '```',
    '',
  ].join('\n');
  const root = artifact({
    'docs/README.md': index,
    'docs/03-guides/kept.md': '# Kept\n\n| 문서 | 내용 |\n|---|---|\n| [gone.md](gone.md) | 인덱스가 아닌 문서의 표는 행을 남긴다 |\n',
  });
  try {
    const summary = projectGeneratedDocs(root);
    assert.equal(read(root, 'docs/README.md'), [
      '# 문서',
      '',
      '[kept.md](03-guides/kept.md) — 남는 문서.',
      '',
      '| 문서 | 내용 |',
      '|---|---|',
      '| [kept.md](<03-guides/kept.md>) | 남는다 |',
      '| 두 링크 | gone.md 과 [kept.md](03-guides/kept.md) |',
      '| [kept.md](03-guides/kept.md) | 절만 없다 |',
      '',
      '```md',
      '| [gone.md](03-guides/gone.md) | 예시 행 |',
      '```',
      '',
    ].join('\n'));
    assert.equal(read(root, 'docs/03-guides/kept.md'),
      '# Kept\n\n| 문서 | 내용 |\n|---|---|\n| gone.md | 인덱스가 아닌 문서의 표는 행을 남긴다 |\n');
    assert.equal(summary.droppedIndexRows, 3);
    assert.deepEqual(dropDanglingIndexRows('[a](a.md) — 설명\n', () => 'keep'), { text: '[a](a.md) — 설명\n', dropped: 0 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ADR 색인은 생성물에서 빠진 ADR 을 소개하는 행째 지운다. 남는 ADR 의 행이 빠진 ADR 을 언급하면 그 링크만 글자로 바꾼다.
test('the ADR index drops the rows of ADRs removed from the generated product', () => {
  const index = [
    '# ADR',
    '',
    '| ADR | 결정 | 상태 |',
    '|---|---|---|',
    '| [ADR-0001](ADR-0001-kept.md) | 남는다 | Accepted — 일부 [ADR-0002](ADR-0002-gone.md)로 대체 |',
    '| [ADR-0002](ADR-0002-gone.md) | 원본 전용 도구 | Accepted |',
    '',
  ].join('\n');
  const root = artifact({
    'docs/02-architecture/decisions/README.md': index,
    'docs/02-architecture/decisions/ADR-0001-kept.md': '# ADR-0001\n',
  });
  try {
    const summary = projectGeneratedDocs(root);
    assert.equal(read(root, 'docs/02-architecture/decisions/README.md'), [
      '# ADR',
      '',
      '| ADR | 결정 | 상태 |',
      '|---|---|---|',
      '| [ADR-0001](ADR-0001-kept.md) | 남는다 | Accepted — 일부 ADR-0002로 대체 |',
      '',
    ].join('\n'));
    assert.equal(summary.droppedIndexRows, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('generation stops when a kept document still has a broken link it cannot rewrite', () => {
  // 생성기가 다시 쓰는 공용 메모리는 고치지 않는다 — 끊긴 링크가 있으면 투영을 고쳐야 하므로 멈추고 고칠 곳을 알린다.
  const memory = artifact({
    '.agent/memory/decisions.md': '# 결정\n\n[없는 문서](../../docs/gone.md)\n',
    'docs/a.md': '# A\n',
  });
  // 참조형 링크는 풀지 않는다 — 원본 문서 계약(아래 시험)이 막고, 그래도 들어오면 여기서 멈춘다.
  const reference = artifact({ 'docs/a.md': '# A\n\n[도구][tool]\n\n[tool]: ../scripts/gone.mjs\n' });
  try {
    assert.throws(() => projectGeneratedDocs(memory), (error) => {
      assert.match(error.message, /생성물 문서에 끊긴 링크가 남았다\(1건\)/);
      assert.match(error.message, /buildGeneratedMemory/);
      assert.match(error.message, /\.agent\/memory\/decisions\.md -> \.\.\/\.\.\/docs\/gone\.md: missing target/);
      return true;
    });
    assert.equal(read(memory, '.agent/memory/decisions.md'), '# 결정\n\n[없는 문서](../../docs/gone.md)\n', '파생 문서는 그대로다');
    assert.throws(() => projectGeneratedDocs(reference), /그 밖의 문서 1건[\s\S]*docs\/a\.md -> \.\.\/scripts\/gone\.mjs: missing target/);
  } finally {
    rmSync(memory, { recursive: true, force: true });
    rmSync(reference, { recursive: true, force: true });
  }
});

test('생성물의 에이전트와 훅 안내는 실제 검증 진입점을 가리킨다', t => {
  const paths = ['AGENTS.md', '.githooks/README.md'];
  const root = artifact({ ...Object.fromEntries(paths.map(file => [file, read(ROOT, file)])),
    'REUSABLE_VERIFICATION.md': '# Generated product verification\n' });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  projectGeneratedDocs(root);
  for (const file of paths) {
    assert.doesNotMatch(read(root, file), /verify:ops|SKIP_HARNESS|pre-push fast-pass/);
    assert.match(read(root, file), /node scripts\/adopter-project\.mjs verify/);
    assert.match(read(root, file), /REUSABLE_VERIFICATION\.md/);
  }
  assert.equal(projectGeneratedDocs(root).changedFiles, 0);
});

test('the rewrite leaves nothing for the origin link checker to report in the documents', () => {
  const root = artifact({
    'AGENTS.md': '# Agents\n\n[적용 로그](docs/04-operations/apply-log.md)에 남긴다. [색인](docs/README.md#없는-절).\n',
    'README.md': '# Product\n\n구조는 [구조 안내](docs/03-guides/structure.md)에서 본다.\n\n## 시작\n',
    'docs/README.md': '# Docs\n\n| 문서 | 내용 |\n|---|---|\n| [apply-log.md](04-operations/apply-log.md) | 원본 환경 기록 |\n',
    '.githooks/README.md': '# Hooks\n\n[스크립트](../scripts/verify.mjs)\n',
    '.agent/knowledge/db-standard-constitution/artifacts/constitution.md': '# 헌법\n\n[런북](../../../../docs/archived/runbook.md)\n',
  });
  try {
    const files = ownedDocFiles(root);
    assert.deepEqual(files, ['.agent/knowledge/db-standard-constitution/artifacts/constitution.md', '.githooks/README.md',
      'AGENTS.md', 'README.md', 'docs/README.md']);
    assert.equal(validateDocumentationLinks({ repoRoot: root, files }).errors.length, 6, '고치기 전에는 검사기가 여섯 건을 본다');
    const summary = projectGeneratedDocs(root);
    assert.deepEqual(validateDocumentationLinks({ repoRoot: root, files }).errors, []);
    assert.equal(summary.metadataReferenceErrors, 0);
    assert.equal(read(root, 'AGENTS.md'), '# Agents\n\n적용 로그에 남긴다. [색인](docs/README.md).\n');
    assert.equal(read(root, 'README.md'), '# Product\n\n구조는 구조 안내에서 본다.\n\n## 시작\n', '루트 README 의 끊긴 링크도 글자로 남긴다');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('origin documents use inline links only, so every broken link in a generated project can be rewritten', () => {
  // 생성물의 링크 정리는 인라인 링크만 푼다. 참조형·<a href> 링크가 생성 프로젝트에 없는 대상을 가리키면 문서만 고친 PR 은
  // 통과하고(재사용 생성 잡이 돌지 않는다) 그 뒤 모든 시작 구성의 생성이 멈춘다 — 문서 변경 시점에 여기서 막는다.
  const offenders = ownedMarkdown(ROOT).flatMap(file => nonInlineLinks(readFileSync(join(ROOT, file), 'utf8'))
    .map(found => `${file}:${found.line} ${found.kind}`));
  assert.deepEqual(offenders, [], '문서 링크는 인라인 [글자](경로) 로 쓴다(reusable-source-docs.mjs)');
  // red 증명: 두 형식 모두 찾고, 코드 예시 안의 것은 세지 않는다.
  assert.deepEqual(nonInlineLinks('[a][tool]\n\n[tool]: ../scripts/x.mjs\n<a href="x.md">x</a>\n\n```\n[t]: y.md\n```\n'), [
    { line: 3, kind: 'reference-definition' }, { line: 4, kind: 'html-anchor' },
  ]);
});

test('upstream-only blocks leave the README whole, and a malformed marker stops the projection', () => {
  const source = ['# 제목', '', '남는 문단', '', UPSTREAM_ONLY_START, '원본 전용 문단', '', '```bash', 'npm run base:verify', '```',
    UPSTREAM_ONLY_END, '', '다음 문단', ''].join('\r\n');
  assert.deepEqual(dropUpstreamOnlyBlocks(source), { text: ['# 제목', '', '남는 문단', '', '다음 문단', ''].join('\r\n'), blocks: 1 });
  // 목록 가운데의 구간은 앞뒤 항목을 붙여 둔다. 표는 통째로 감쌀 수 있다. 표지 뒤의 공백은 받고, 공백만 든 줄도 빈 줄로 줄인다.
  assert.equal(dropUpstreamOnlyBlocks(`- 가\n${UPSTREAM_ONLY_START}\n- 나\n${UPSTREAM_ONLY_END}\n- 다\n`).text, '- 가\n- 다\n');
  assert.equal(dropUpstreamOnlyBlocks(`글\n\n${UPSTREAM_ONLY_START}\n| 가 |\n|---|\n| 나 |\n${UPSTREAM_ONLY_END}\n\n끝\n`).text, '글\n\n끝\n');
  assert.equal(dropUpstreamOnlyBlocks(`글\n \n${UPSTREAM_ONLY_START}  \n가\n${UPSTREAM_ONLY_END}\t\n \n끝\n`).text, '글\n \n끝\n');
  assert.equal(dropUpstreamOnlyBlocks(`글\n${UPSTREAM_ONLY_START}\n가\n${UPSTREAM_ONLY_END}`).text, '글\n', '마지막 줄바꿈 없이 닫혀도 된다');
  assert.deepEqual(dropUpstreamOnlyBlocks('표지 없는 글\n'), { text: '표지 없는 글\n', blocks: 0 });
  for (const [broken, message] of [
    [`${UPSTREAM_ONLY_START}\n가\n`, /1행: 원본 전용 구간이 닫히지 않았다/],
    [`가\n${UPSTREAM_ONLY_END}\n`, /2행: 여는 표지 없는 닫는 표지/],
    [`${UPSTREAM_ONLY_START}\n${UPSTREAM_ONLY_START}\n가\n${UPSTREAM_ONLY_END}\n`, /2행: 원본 전용 구간이 겹쳤다\(1행에서 열림\)/],
    [`가 ${UPSTREAM_ONLY_START}\n나\n${UPSTREAM_ONLY_END}\n`, /1행: 원본 전용 표지는 들여쓰지 않고 한 줄을 통째로 쓴다/],
    // 들여쓴 표지는 네 칸 들여쓴 코드 예시일 수 있다 — 받으면 예시가 조용히 사라진다.
    [`    ${UPSTREAM_ONLY_START}\n    예시\n    ${UPSTREAM_ONLY_END}\n`, /1행: 원본 전용 표지는 들여쓰지 않고 한 줄을 통째로 쓴다/],
    [`\`\`\`\n${UPSTREAM_ONLY_START}\n\`\`\`\n`, /2행: 원본 전용 표지를 코드 예시 안에 둘 수 없다/],
    [`~~~\n${UPSTREAM_ONLY_START}\n~~~\n`, /2행: 원본 전용 표지를 코드 예시 안에 둘 수 없다/],
    [`${UPSTREAM_ONLY_START}\n\`\`\`\n가\n${UPSTREAM_ONLY_END}\n\`\`\`\n`, /4행: 원본 전용 표지를 코드 예시 안에 둘 수 없다/],
    [`| 가 |\n|---|\n${UPSTREAM_ONLY_START}\n| 나 |\n${UPSTREAM_ONLY_END}\n`, /3행: 원본 전용 표지를 표의 행 사이에 둘 수 없다/],
    [`${UPSTREAM_ONLY_START}\n| 가 |\n|---|\n${UPSTREAM_ONLY_END}\n| 나 |\n`, /4행: 원본 전용 표지를 표의 행 사이에 둘 수 없다/],
  ]) assert.throws(() => dropUpstreamOnlyBlocks(broken), message);
});

test('the generated README states its own composition before the first section', () => {
  const intro = generatedReadmeIntro({ source: 'v1.2.3', features: ['board', 'survey'], layout: 'single-module', vendor: 'oracle' });
  const out = insertGeneratedReadmeIntro('# 제목\r\n\r\n```md\r\n## 예시 안의 제목\r\n```\r\n\r\n## 첫 절\r\n본문\r\n', intro);
  assert.ok(out.startsWith('# 제목\r\n\r\n```md\r\n## 예시 안의 제목\r\n```\r\n\r\n## 이 프로젝트\r\n'));
  assert.ok(out.endsWith('---\r\n\r\n## 첫 절\r\n본문\r\n'));
  assert.ok(!/(?<!\r)\n/.test(out), '머리의 줄 끝은 본문을 따른다');
  for (const expected of ['`v1.2.3`', '- 기능: board, survey — ', 'single-module — Gradle 프로젝트는 루트 하나다', '- 데이터베이스: oracle',
    '[REUSABLE_BASE.md](./REUSABLE_BASE.md)', '[REUSABLE_VERIFICATION.md](./REUSABLE_VERIFICATION.md)',
    '[도입자 가이드](./docs/03-guides/generated-project-additions.md)',
    '원본 `v1.2.3` 의 `docs/archived/` 아래 운영 결정 보관 기록에서 찾는다']) assert.ok(out.includes(expected), expected);
  const plain = generatedReadmeIntro({ source: 'abc', features: [], layout: 'multi-module' }).join('\n');
  for (const expected of ['- 기능: (공통 기반만) — ', '- backend layout: multi-module\n', '- 데이터베이스: PostgreSQL\n']) assert.ok(plain.includes(expected), expected);
  assert.equal(insertGeneratedReadmeIntro('제목 없는 글\n', ['## 이 프로젝트', '']), '제목 없는 글\n\n## 이 프로젝트\n\n');
  // 머리 자체가 걷은 도구의 별칭·경로나 그 배치에 없는 Gradle 경로를 말하면 모든 생성이 멈춘다.
  const subjects = upstreamOnlySubjects(ROOT, JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts, { vendor: true });
  for (const lines of [intro, generatedReadmeIntro({ source: 'abc', features: [], layout: 'multi-module' })]) {
    assert.deepEqual(readmeMentionErrors(lines.join('\n'),
      { removedAliases: subjects.aliases, removedAssets: subjects.assets, scripts: {}, layout: 'single-module' }), []);
  }
});

test('a README line that advertises a removed command, asset or Gradle project is reported with its line', () => {
  const options = { removedAliases: ['verify:migration', 'base:verify'], removedAssets: ['migration-tool', 'tools/requirements-workspace'],
    scripts: { dev: 'x', verify: 'y' } };
  assert.deepEqual(readmeMentionErrors(['# 제목', '`npm run dev` 와 `npm run verify` 는 있다.',
    '[설계](docs/legacy-migration-tool-design.md) 는 다른 이름이다.', 'verify:migration-extra 와 pre-base:verify 도 다른 이름이다.',
    // 다른 package.json 의 명령과 바깥 주소 안의 경로는 이 프로젝트의 루트 안내가 아니다.
    'cd frontend && pnpm run type-check', '[원본](https://example.com/egov/migration-tool/README.md)',
    // 실제로 남는 보관 이력의 파일 이름과 다른 깊이의 같은 이름은 걷은 디렉터리가 아니다.
    '`config/governance/upstream-verification/.github/workflows/migration-tool.yml`', '`docs/tools/requirements-workspace/x`',
    '`npm run dev`.', 'npm run dev, npm run verify.', 'npm run-script anything',
    '`./gradlew :api-server:bootRun`', './gradlew api-server:test'].join('\n'), options), []);
  assert.deepEqual(readmeMentionErrors(['`npm run verify:migration`', '`review:x` / `base:verify`', '```', 'cd migration-tool/', '```',
    '`tools/requirements-workspace/package-lock.json`', 'npm run unknown', 'npm run --silent dev', 'npm run --loglevel warn dev',
    'tools\\requirements-workspace\\package.json', 'cd MIGRATION-TOOL/', 'npm run --prefix . made-up', 'npm run dev.missing',
    '[이관](./migration-tool/README.md)'].join('\r\n'), options), [
    'README.md:1 생성 프로젝트에 없는 명령 `verify:migration`',
    'README.md:2 생성 프로젝트에 없는 명령 `base:verify`',
    'README.md:4 생성 프로젝트에 없는 자산 `migration-tool`',
    'README.md:6 생성 프로젝트에 없는 자산 `tools/requirements-workspace`',
    'README.md:7 package.json 에 없는 명령 `npm run unknown`',
    // 옵션이 이름보다 앞서면 값을 받는 옵션인지 가릴 수 없다(`--loglevel warn dev` 의 warn 은 이름이 아니다) — 그 꼴을 붉게 한다.
    'README.md:8 옵션이 앞선 `npm run` 은 판정하지 못한다 — 스크립트 이름을 먼저 쓴다',
    'README.md:9 옵션이 앞선 `npm run` 은 판정하지 못한다 — 스크립트 이름을 먼저 쓴다',
    'README.md:10 생성 프로젝트에 없는 자산 `tools/requirements-workspace`',
    'README.md:11 생성 프로젝트에 없는 자산 `migration-tool`',
    'README.md:12 옵션이 앞선 `npm run` 은 판정하지 못한다 — 스크립트 이름을 먼저 쓴다',
    'README.md:13 package.json 에 없는 명령 `npm run dev.missing`',
    'README.md:14 생성 프로젝트에 없는 자산 `migration-tool`',
  ]);
  // scripts 를 주지 않으면 package.json 대조는 하지 않는다. 단일모듈에는 Gradle 하위 프로젝트가 없다.
  assert.deepEqual(readmeMentionErrors('npm run unknown\n', { removedAliases: ['base:verify'] }), []);
  assert.deepEqual(readmeMentionErrors(['`./gradlew :api-server:bootRun` · `classpath:db/seed-dev` · http://localhost:8080/api · jdbc:oracle:thin:@db',
    './gradlew api-server:test --tests nuri.FooTest', 'gradlew.bat clean :business-app:domain:Build', './gradlew bootRun -Pprofile=dev:local'].join('\n'),
  { layout: 'single-module' }), [
    'README.md:1 단일모듈 배치에 없는 Gradle 프로젝트 경로 `:api-server:bootRun`',
    'README.md:2 단일모듈 배치에 없는 Gradle 프로젝트 경로 `api-server:test`',
    'README.md:3 단일모듈 배치에 없는 Gradle 프로젝트 경로 `:business-app:domain:Build`',
  ]);
  assert.equal(projectReadmeLayout('`./gradlew :api-server:bootRun` · `./gradlew api-server:bootRun`\n', 'single-module'),
    '`./gradlew bootRun` · `./gradlew bootRun`\n');
  assert.equal(projectReadmeLayout(':api-server:bootRunner · my-api-server:bootRun · ?task=:api-server:bootRun\n', 'single-module'),
    ':api-server:bootRunner · my-api-server:bootRun · ?task=:api-server:bootRun\n', '태스크 토큰 전체가 아니면 그대로 둔다');
  assert.equal(projectReadmeLayout('`./gradlew :api-server:bootRun`\n', 'multi-module'), '`./gradlew :api-server:bootRun`\n');
});

test('the origin README, projected as a generated project sees it, advertises nothing the project lacks', () => {
  // README 만 고친 PR 에는 재사용 생성 잡이 돌지 않는다. 표지 밖에 원본 전용 문장을 더하면 그 PR 은 통과하고 그 뒤 모든 시작 구성의
  // 생성이 멈춘다 — 문서 변경 시점에 여기서 막는다. 벤더 생성은 PR 에서 거의 돌지 않으므로 벤더의 모집단·별칭·덧붙는 절도 여기서 본다.
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
  const scripts = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts;
  const subjects = upstreamOnlySubjects(ROOT, scripts);
  const vendorSubjects = upstreamOnlySubjects(ROOT, scripts, { vendor: true });
  // 모집단: 상시 제거 원장 셋의 별칭·자산·시험, 원장 없이 규칙으로 걷는 별칭(verify:e2e 는 규칙에만 있다). 벤더는 원장 하나가 더 있다.
  for (const alias of ['base:verify', 'project:ui', 'migration:export', 'verify:migration', 'verify:e2e', 'verify:ops', 'review:migration',
    'requirements:ui']) assert.ok(subjects.aliases.includes(alias), alias);
  assert.ok(subjects.aliases.every(alias => !alias.startsWith('//')));
  for (const asset of ['migration-tool', 'tools/requirements-workspace',
    'docs/02-architecture/legacy-migration-tool-design.md']) assert.ok(subjects.assets.includes(asset), asset);
  for (const alias of ['ui-quality:baseline:build', ...subjects.aliases]) assert.ok(vendorSubjects.aliases.includes(alias), alias);
  assert.ok(vendorSubjects.assets.includes('scripts/restore-drill.mjs') && !subjects.assets.includes('scripts/restore-drill.mjs'));
  // 생성 프로젝트의 별칭은 계산으로 본다(생성기가 실제 package.json 과 대조한다): 걷은 것은 없고 생성물 진입점은 있다.
  const aliasesOf = vendorAlias => expectedGeneratedAliases(ROOT, scripts, { vendorAlias });
  assert.ok(aliasesOf(null).includes('verify:adopter') && aliasesOf(null).includes('dev') && !aliasesOf(null).includes(VENDOR_SCHEMA_ALIAS));
  assert.ok(aliasesOf(VENDOR_SCHEMA_ALIAS).includes(VENDOR_SCHEMA_ALIAS) && !aliasesOf(VENDOR_SCHEMA_ALIAS).includes('ui-quality:baseline:build'));
  assert.ok(aliasesOf(null).every(alias => !subjects.aliases.includes(alias)));
  const vendorLedger = loadVendorLedger(ROOT);
  const vendorIds = Object.keys(VENDOR_ADAPTERS);
  assert.ok(vendorIds.length >= 5, String(vendorIds));
  /** 원본 README 글(text)을 그 구성의 생성 프로젝트처럼 줄여 검사한다. vendorId 가 있으면 벤더가 덧붙이는 절까지 본다. */
  const errorsOf = (text, { layout = 'multi-module', vendorId = null } = {}) => {
    const population = vendorId ? vendorSubjects : subjects;
    const projected = simulateGeneratedReadme(ROOT, text, population.assets, { layout });
    const whole = vendorId ? `${projected}${projectReadmeLayout(vendorReadme(vendorId, vendorLedger), layout)}` : projected;
    return readmeMentionErrors(whole, { removedAliases: population.aliases, removedAssets: population.assets, layout,
      scripts: Object.fromEntries(aliasesOf(vendorId ? VENDOR_SCHEMA_ALIAS : null).map(alias => [alias, 'x'])) });
  };
  for (const layout of ['multi-module', 'single-module']) {
    assert.deepEqual(errorsOf(readme, { layout }), [],
      `${layout}: 생성 프로젝트에 없는 도구·명령은 원본 전용 구간 표지 안에서만 말한다(README.md 의 upstream-only 표지, reusable-source-docs.mjs)`);
    for (const vendorId of vendorIds) assert.deepEqual(errorsOf(readme, { layout, vendorId }), [], `${vendorId} ${layout}`);
  }
  const projected = simulateGeneratedReadme(ROOT, readme, subjects.assets);
  // 구간째 걷어도 글의 뼈대가 남는다: 구분선이 겹치지 않고, 내용 없는 절이 생기지 않는다.
  assert.ok(!/^---\r?\n(?:\r?\n)*---\r?$/m.test(projected), '겹친 구분선');
  assert.ok(!/^#{2,4} [^\r\n]*\r?\n(?:\r?\n)*(?:---\r?$|## )/m.test(projected), '내용 없는 절');
  // 실행 안내는 남고, 원본 저장소만의 절·버전 체인 설명과 걷힌 문서를 소개하는 표의 행은 빠진다.
  for (const kept of ['make bootstrap', 'npm run dev', './gradlew :api-server:bootRun', '## 📚 문서 (Documentation)', '## 📄 라이선스 (License)',
    'R__seed_framework', 'dev / e2e 프로필']) assert.ok(projected.includes(kept), kept);
  for (const gone of ['검증 진입점', '기여 가이드', '레거시 이관 도구 설계', '재사용 Base 생성 가이드', 'V2_0', 'V2_2']) {
    assert.ok(readme.includes(gone) && !projected.includes(gone), gone);
  }
  // 단일모듈에는 Gradle 하위 프로젝트가 없다: 복사해 쓰는 실행 명령이 그 배치의 것이어야 한다.
  const single = simulateGeneratedReadme(ROOT, readme, subjects.assets, { layout: 'single-module' });
  assert.ok(single.includes('./gradlew bootRun') && !single.includes(':api-server:'));
  // red 증명: 표지 밖에 원본 전용 명령·자산을 적으면 그 줄이 붉고, 표지를 닫지 않으면 투영이 멈춘다.
  const anchor = '## 📚 문서 (Documentation)';
  const withLine = line => readme.replace(anchor, `${line}\n\n${anchor}`);
  assert.ok(errorsOf(withLine('`npm run base:verify` 로 검증한다.')).some(error => error.endsWith('생성 프로젝트에 없는 명령 `base:verify`')));
  assert.ok(errorsOf(withLine('이관은 `migration-tool/` 에서 한다.')).some(error => error.endsWith('생성 프로젝트에 없는 자산 `migration-tool`')));
  assert.ok(errorsOf(withLine('`./gradlew :api-server:test` 로 시험한다.'), { layout: 'single-module' })
    .some(error => error.endsWith('단일모듈 배치에 없는 Gradle 프로젝트 경로 `:api-server:test`')));
  assert.ok(errorsOf(withLine('`./gradlew api-server:test` 로 시험한다.'), { layout: 'single-module' })
    .some(error => error.endsWith('단일모듈 배치에 없는 Gradle 프로젝트 경로 `api-server:test`')));
  assert.deepEqual(errorsOf(withLine('`./gradlew api-server:test` 로 시험한다.')), [], '멀티모듈에서는 맞는 명령이다');
  assert.throws(() => errorsOf(readme.replace(UPSTREAM_ONLY_END, '')), /원본 전용 구간이 겹쳤다|닫히지 않았다/);
  // 별칭 계산의 양방향: 벤더에만 있는 명령은 PostgreSQL 에서 붉고 벤더에서는 통과하며, 모든 생성 프로젝트에 있는 진입점은 어디서도 통과한다.
  const vendorOnly = withLine(`\`npm run ${VENDOR_SCHEMA_ALIAS}\` 로 스키마를 본다.`);
  assert.ok(errorsOf(vendorOnly).some(error => error.endsWith(`package.json 에 없는 명령 \`npm run ${VENDOR_SCHEMA_ALIAS}\``)));
  assert.deepEqual(errorsOf(vendorOnly, { vendorId: vendorIds[0] }), []);
  for (const options of [{}, { vendorId: vendorIds[0] }]) assert.deepEqual(errorsOf(withLine('`npm run verify:adopter` 로 검사한다.'), options), []);
  // 함수만 시험하면 생성기가 부르지 않아도 초록이다. 생성기의 README 처리 순서를 본다: 구간 걷기 → 링크 정리 → 마지막 검사.
  const generator = readFileSync(join(ROOT, 'scripts/generate-reusable-base-source.mjs'), 'utf8');
  const main = generator.indexOf('async function main');
  const order = ['dropUpstreamOnlyBlocks(', 'projectGeneratedDocs(output)', 'expectedGeneratedAliases(', 'readmeMentionErrors(']
    .map(call => generator.indexOf(call, main));
  assert.ok(main > 0 && order.every(index => index > main) && order.every((index, at) => at === 0 || order[at - 1] < index), String(order));
});

test('the root README drops only the table rows whose first cell introduces a removed document', () => {
  const root = artifact({
    'README.md': ['# Product', '', '| 문서 | 설명 |', '|---|---|', '| [남는 문서](docs/kept.md) | 설명 |', '| [없는 문서](docs/gone.md) | 설명 |', '',
      '| 실행 | 설명 |', '|---|---|', '| `make bootstrap` | [없는 문서](docs/gone.md)도 본다 |',
      '| `make verify` [없는 문서](docs/gone.md) | 첫 칸에 명령이 함께 있다 |', '',
      '[없는 문서](docs/gone.md) — 표 밖의 문단은 문서 소개 꼴이어도 남긴다.', '',
      '본문의 [없는 문서](docs/gone.md) 언급은 글자로 남는다.', ''].join('\n'),
    'docs/kept.md': '# Kept\n',
  });
  try {
    const summary = projectGeneratedDocs(root);
    assert.equal(read(root, 'README.md'), ['# Product', '', '| 문서 | 설명 |', '|---|---|', '| [남는 문서](docs/kept.md) | 설명 |', '',
      '| 실행 | 설명 |', '|---|---|', '| `make bootstrap` | 없는 문서도 본다 |',
      '| `make verify` 없는 문서 | 첫 칸에 명령이 함께 있다 |', '',
      '없는 문서 — 표 밖의 문단은 문서 소개 꼴이어도 남긴다.', '',
      '본문의 없는 문서 언급은 글자로 남는다.', ''].join('\n'));
    assert.equal(summary.droppedIndexRows, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const APPLY_LOG_SAMPLE = ['# 공유 DB 적용 로그', '', '적용할 때마다 이 표에 한 행을 남긴다. 최근 적용은 V2_137 이다.', '', '## 기록 규칙', '',
  '- 적용 전에 승인을 받는다.', '',
  '## 적용 기록', '', '| 적용일 | 마이그레이션 |', '|---|---|', '| 2026-10-20 | V2_135 |', '| 2026-10-22 | V2_137 |', '',
  '## 이전 기록', '', '- V2_112: [옛 결정](../archived/gone.md#x)', ''];
const APPLY_LOG_NOTE = '생성 시점에는 적용 기록이 없다. 원본 저장소가 자기 공유 DB 에 적용한 기록은 이 프로젝트의 사실이 아니라 싣지 않았다.';

test('the shared DB apply log carries only its title, procedure and table header from the origin', () => {
  const projected = projectSharedDbApplyLog(APPLY_LOG_SAMPLE.join('\n'));
  assert.equal(projected.droppedRows, 2);
  const lines = projected.text.split('\n');
  assert.equal(lines[0], '# 공유 DB 적용 로그');
  // 원본에서 온 것은 제목·기록 규칙·표 머리뿐이다. 머리말의 적용 요약, 적용 행, 뒤의 절은 넘어가지 않는다.
  assert.deepEqual(lines.slice(lines.indexOf('## 기록 규칙')), ['## 기록 규칙', '', '- 적용 전에 승인을 받는다.', '',
    '## 적용 기록', '', '| 적용일 | 마이그레이션 |', '|---|---|', '', APPLY_LOG_NOTE, '']);
  for (const origin of ['최근 적용은 V2_137', 'V2_135', '이전 기록', 'V2_112']) assert.ok(!projected.text.includes(origin), origin);
  const intro = lines.slice(1, lines.indexOf('## 기록 규칙')).join('\n');
  assert.match(intro, /이 프로젝트의 공유 개발 DB/u);
  // 기록 PR 이 아직 병합되지 않았으면 마지막 행은 지금 적용된 버전이 아니다 — 머리말이 그렇게 말하지 않는다.
  assert.match(intro, /마지막으로 기록한 적용이다 — 지금 적용된 버전은 `flyway_schema_history`/u);
  // 줄 끝은 본문을 따른다.
  const crlf = projectSharedDbApplyLog(APPLY_LOG_SAMPLE.join('\r\n')).text;
  assert.ok(crlf.includes('\r\n') && !/[^\r]\n/.test(crlf));
  assert.equal(crlf.replaceAll('\r\n', '\n'), projected.text);
  // 자리를 못 찾으면 원본 기록을 싣지 않고 멈춘다.
  const without = dropped => APPLY_LOG_SAMPLE.filter(line => !dropped.includes(line)).join('\n');
  const sample = APPLY_LOG_SAMPLE.join('\n');
  assert.throws(() => projectSharedDbApplyLog(without(['## 적용 기록'])), /「## 적용 기록」 제목이 정확히 하나여야 한다\(0개\)/u);
  assert.throws(() => projectSharedDbApplyLog([...APPLY_LOG_SAMPLE, '## 적용 기록', ''].join('\n')), /「## 적용 기록」 제목이 정확히 하나여야 한다\(2개\)/u);
  assert.throws(() => projectSharedDbApplyLog(without(['## 기록 규칙'])), /「## 기록 규칙」 제목이 정확히 하나여야 한다\(0개\)/u);
  assert.throws(() => projectSharedDbApplyLog(without(['|---|---|'])), /표 머리\(머리 행과 구분 행\)가 아니다/u);
  assert.throws(() => projectSharedDbApplyLog(sample.replace('| 적용일 | 마이그레이션 |', '표 앞의 문단.\n\n| 적용일 | 마이그레이션 |')),
    /표 머리\(머리 행과 구분 행\)가 아니다/u);
  assert.throws(() => projectSharedDbApplyLog(sample.replace('## 적용 기록', '## 요약\n\n- 최근 적용 V2_137\n\n## 적용 기록')),
    /사이에 다른 절이 있다/u);
  assert.throws(() => projectSharedDbApplyLog(sample.replace('## 기록 규칙', '## 자리 바꿈').replace('## 이전 기록', '## 기록 규칙')),
    /보다 앞에 있어야 한다/u);
  assert.throws(() => projectSharedDbApplyLog(`머리말\n${sample}`), /첫 줄이 문서 제목/u);
  // 「기록 규칙」은 그대로 실린다 — 운영자가 그 절에 적용 사실(버전·PR 번호·날짜)을 예로 적으면 멈춘다.
  for (const fact of ['- 직전 적용 확인 예시: V2_136', '- 기록은 PR #943 처럼 싣는다.', '- 2026-10-20 적용분부터 적는다.']) {
    assert.throws(() => projectSharedDbApplyLog(sample.replace('- 적용 전에 승인을 받는다.', `- 적용 전에 승인을 받는다.\n${fact}`)),
      /「## 기록 규칙」 에 적용 사실\(버전·PR 번호·날짜\)이 있다/u, fact);
  }
});

test('the origin apply log projects to a log without origin records, and the generator projects it before the link check', () => {
  const origin = readFileSync(join(ROOT, SHARED_DB_APPLY_LOG), 'utf8').replaceAll('\r\n', '\n');
  // 작업 사본의 줄 끝(LF·CRLF)과 상관없이 같은 판정이어야 한다 — 두 줄 끝 모두에서 본다.
  for (const eol of ['\n', '\r\n']) {
    const source = origin.replaceAll('\n', eol);
    const { text, droppedRows } = projectSharedDbApplyLog(source);
    assert.ok(droppedRows > 0, '원본 로그에 적용 기록이 있어야 이 시험이 무엇을 걷는지 본다');
    assert.doesNotMatch(text, /^\| ?\d{4}-\d{2}-\d{2}/mu, '원본의 적용 행이 남았다');
    assert.doesNotMatch(text, /## 이전 기록|docs\/archived|\.\.\/archived/u, '원본의 이전 기록 색인이 남았다');
    // 절차(기록 규칙)는 원본 그대로다.
    const rules = body => body.slice(body.indexOf('## 기록 규칙'), body.indexOf('## 적용 기록')).trimEnd();
    assert.ok(rules(source).length > 100);
    assert.equal(rules(text), rules(source));
    // 운영자가 원본 로그의 머리말에 최근 적용을 요약해도 생성 프로젝트로 넘어가지 않는다.
    const summarized = source.replace('## 기록 규칙', `최근 적용: V2_136 / PR #943${eol}${eol}## 기록 규칙`);
    assert.notEqual(summarized, source);
    assert.equal(projectSharedDbApplyLog(summarized).text, text);
  }
  // 남는 개발 스크립트와 실행 전 가드가 이 문서를 절차로 가리킨다 — 그래서 제거 원장이 아니라 투영으로 다룬다.
  for (const pointer of ['scripts/dev.mjs', 'scripts/agent-guard.mjs']) {
    assert.ok(readFileSync(join(ROOT, pointer), 'utf8').includes(SHARED_DB_APPLY_LOG), `${pointer} 가 적용 로그를 가리킨다`);
  }
  const generator = readFileSync(join(ROOT, 'scripts/generate-reusable-base-source.mjs'), 'utf8');
  const main = generator.indexOf('async function main');
  const projected = generator.indexOf('projectSharedDbApplyLog(', main);
  assert.ok(main > 0 && projected > main && projected < generator.indexOf('projectGeneratedDocs(output)', main));
});

/** 보관 폴더의 파일 가운데 상시 제거 원장 어디에도 없는 것. 보관 폴더는 원본 저장소의 기록이라 생성 프로젝트에 싣지 않는다. */
function archivedFilesOutsideLedgers(files, removedAssets) {
  const removed = file => removedAssets.some(asset => file === asset || file.startsWith(`${asset}/`));
  return files.filter(file => file.startsWith('docs/archived/') && !removed(file));
}

test('every file the generator would copy from the archive folder is removed from generated projects', () => {
  const removedAssets = upstreamOnlySubjects(ROOT).assets;
  // 모집단은 생성기가 복사하는 파일 그대로다(추적 파일 + 무시되지 않은 새 파일, 같은 복사 판정) — 형식을 가리지 않는다.
  const copied = trackedAndUntrackedFiles(ROOT).map(file => file.replaceAll('\\', '/')).filter(file => isCopyableSourceFile(file, ROOT));
  assert.ok(copied.includes('docs/README.md'), '복사 대상 모집단이 비정상이다');
  assert.deepEqual(archivedFilesOutsideLedgers(copied, removedAssets), []);
  // 원장에서 빠진 보관 파일은 형식과 상관없이 잡힌다.
  assert.deepEqual(archivedFilesOutsideLedgers(['docs/archived/kept.md', 'docs/archived/new-history.md', 'docs/archived/plan.html',
    'docs/archived/sub/data.json', 'docs/03-guides/guide.md'], ['docs/archived/kept.md', 'docs/archived/sub']),
  ['docs/archived/new-history.md', 'docs/archived/plan.html']);
  const producer = readProducerAssetLedger(ROOT).assets;
  assert.ok(!producer.includes(SHARED_DB_APPLY_LOG), '적용 로그를 걷으면 남는 스크립트·가드의 절차 안내가 끊긴다');
});

test('unselected module user manuals and their index rows are removed while core manuals survive', () => {
  const root = artifact({
    'docs/01-product/user-manual/README.md': [
      '# 사용자·관리자 매뉴얼',
      '',
      '| 문서 | 설명 |',
      '|---|---|',
      '| [시작하기](core/getting-started.md) | 공통 안내 |',
      '| [설문 참여](survey/user-survey-participation.md) | 설문 안내 |',
      '',
    ].join('\n'),
    'docs/01-product/user-manual/core/getting-started.md': '# 시작하기\n\n공통 안내.\n',
    'docs/01-product/user-manual/survey/user-survey-participation.md': '# 설문 참여\n\n설문 안내.\n',
  });
  try {
    const pruned = pruneUnselectedModuleManuals(root, {
      knownOptionalDomains: new Set(['survey']),
      selectedDomains: new Set(['core']),
    });
    assert.deepEqual(pruned, {
      removedDirectories: ['docs/01-product/user-manual/survey'],
      removedFiles: ['docs/01-product/user-manual/survey/user-survey-participation.md'],
    });
    const summary = projectGeneratedDocs(root);
    assert.equal(summary.droppedIndexRows, 1);
    assert.equal(read(root, 'docs/01-product/user-manual/README.md'), [
      '# 사용자·관리자 매뉴얼',
      '',
      '| 문서 | 설명 |',
      '|---|---|',
      '| [시작하기](core/getting-started.md) | 공통 안내 |',
      '',
    ].join('\n'));
    assert.equal(read(root, 'docs/01-product/user-manual/core/getting-started.md'), '# 시작하기\n\n공통 안내.\n');
    const generator = readFileSync(join(ROOT, 'scripts/generate-reusable-base-source.mjs'), 'utf8');
    const main = generator.indexOf('async function main');
    const prunedAt = generator.indexOf('pruneUnselectedModuleManuals(', main);
    const ledgerAt = generator.indexOf('buildProjectionLedger(', main);
    assert.ok(main > 0 && prunedAt > main && prunedAt < ledgerAt, '매뉴얼 제거는 투영 원장 계산 전에 끝나야 한다');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('non-inline reference links to a pruned module manual fail projectGeneratedDocs (H5 red proof)', () => {
  const root = artifact({
    'docs/01-product/user-manual/README.md': [
      '# 사용자·관리자 매뉴얼',
      '',
      '자세한 내용은 [설문 참여][survey-doc]를 본다.',
      '',
      '[survey-doc]: survey/user-survey-participation.md',
      '',
    ].join('\n'),
    'docs/01-product/user-manual/survey/user-survey-participation.md': '# 설문 참여\n',
  });
  try {
    pruneUnselectedModuleManuals(root, {
      knownOptionalDomains: new Set(['survey']),
      selectedDomains: new Set([]),
    });
    assert.throws(() => projectGeneratedDocs(root), /끊긴 링크가 남았다/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('real loadComposerModules features prune survey manuals for core preset and reject unknown dirs', () => {
  const modules = loadComposerModules(ROOT);
  const knownOptionalDomains = new Set(Object.keys(modules.declarations.features).filter((id) => id !== 'core'));
  assert.ok(knownOptionalDomains.has('survey'), 'features 키에 survey 가 있어야 한다');

  const surveyDir = join(ROOT, 'docs/01-product/user-manual/survey');
  const files = {
    'docs/01-product/user-manual/README.md': read(ROOT, 'docs/01-product/user-manual/README.md'),
  };
  for (const name of readdirSync(surveyDir).filter((n) => n.endsWith('.md'))) {
    files[`docs/01-product/user-manual/survey/${name}`] = read(ROOT, `docs/01-product/user-manual/survey/${name}`);
  }
  const root = artifact(files);
  try {
    const pruned = pruneUnselectedModuleManuals(root, {
      knownOptionalDomains,
      selectedDomains: new Set(['core']),
    });
    assert.deepEqual(pruned.removedDirectories, ['docs/01-product/user-manual/survey']);
    assert.equal(pruned.removedFiles.length, 6);
    projectGeneratedDocs(root);
    assert.doesNotMatch(read(root, 'docs/01-product/user-manual/README.md'), /survey\//u);

    // H5 red proof: 미등록 디렉터리는 조용히 건너뛰지 않고 실패해야 한다.
    const badRoot = artifact({
      'docs/01-product/user-manual/unregistered/guide.md': '# 미등록\n',
    });
    try {
      assert.throws(
        () => pruneUnselectedModuleManuals(badRoot, { knownOptionalDomains, selectedDomains: new Set(['core']) }),
        /미등록 모듈 매뉴얼 디렉터리/u,
      );
    } finally {
      rmSync(badRoot, { recursive: true, force: true });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
