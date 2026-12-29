import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { classifyChangedFiles, GENERATOR_TOOL_PATHS, generatorToolEntry, PR_REUSABLE_LAYOUT } from './ci-change-scope.mjs';
import { presetIds } from './composition-profiles.mjs';
import { vendorEvidenceInputs } from './vendor-evidence-inputs.mjs';
import { asPreviewVendors, openedVendorCiPlan } from './project-composer-vendor-evidence.test-helpers.mjs';
import { parseModuleReferences, tokenizeDependencies } from './frontend-module-graph.mjs';
import { trackedAndUntrackedFiles } from './reusable-source-tree.mjs';
import { partitionOperationalContracts } from './run-operational-contracts.mjs';

/*
 * 생성기·도구 전용 경로 표(GENERATOR_TOOL_PATHS, 11단계 C11 — CI 2차-b)의 축이 사실인지 소스에서 다시 계산한다.
 *
 * 표의 경로를 바꾼 변경은 표의 축만 켠다. 그래서 그 경로를 읽거나 실행하는 시험이 도는 축이 표에 빠지면, 그 시험은 그 변경에서
 * 돌지 않는다(거짓 녹색). 반대로 아무 시험도 읽지 않는 축이 표에 남으면 CI 를 헛돈다. 그래서 항목마다 축이 정확히 같아야 한다.
 *
 * 읽는 쪽(reader)과 그 축:
 *  - Java 시험(test·testFixtures): 업무 모듈은 backend·mutation(PIT 가 nuri.business.*·nuri.foundation.* 시험을 돈다),
 *    api-server 는 backend, schema-validation 태그는 schema, migration-tool 은 migration·mutationMigrationTool.
 *  - Java 제품 소스: 그 파일이 바뀌면 분류기가 고르는 축(제품 코드가 생성기 파일을 읽으면 그 축이 그 코드를 돌린다).
 *  - 프런트 vitest(*.test.ts·tsx): cross-stack 은 backend(secret-scan 이 backend 일 때 돈다), 그 밖은 frontend.
 *    프런트 제품 소스는 frontend·e2e, frontend/e2e 의 Playwright 소스는 e2e.
 *  - 조건부 CI 잡·단계가 node 로 실행하는 저장소 파일(npm·pnpm run 은 package.json 의 명령을 한 단계 펼친다): 그 조건의 축.
 *    늘 도는 잡의 무조건 단계(운영 계약 등)는 축이 필요 없다.
 *
 * 읽기의 판정(정적 근사 — 놓치는 쪽이 아니라 넓히는 쪽으로 둔다):
 *  - 주석을 뺀 문자열 리터럴이 저장소 루트에서 시작하는 경로(scripts/…·config/…·tools/…)를 가리키면 그 경로와 그 아래·그 접두의
 *    파일을 읽는다. 쉼표·+·resolve( 로 이어진 리터럴은 / 로 잇는다(path.join(root, 'config', 'modules')). '*'·'${' 뒤는 접두다.
 *  - 다른 리터럴과 이어지지 않은 디렉터리 이름(scripts·config/modules·tools·tools/project-composer)은 그 디렉터리 전체를 읽는다.
 *    'config' 홀로는 패키지 이름·git config 인자로 흔해 디렉터리 읽기로 보지 않는다(설정 디렉터리 전체를 읽는 시험은 지금 없다).
 *  - 실행: JS 의 상대 import·require, node 를 띄우는 JS(execPath·'node …')와 Java(ProcessBuilder + "node")가 가리키는 JS 파일,
 *    계산된 동적 import 가 있는 JS 가 가리키는 JS 파일, CI 가 node 로 실행하는 파일. 실행한 표 안 모듈이 다시 실행·읽는 표 안
 *    파일도 그 시험이 읽는 것으로 본다(표 안 사슬). 표 밖 모듈(verify.mjs 같은 허브)의 사슬은 따라가지 않는다 — 그 모듈이 바뀌면
 *    미분류 경로라 전수이고, 표 안 모듈 자체의 동작은 운영 계약(:core 항상, 관련 변경·main 은 전체)이 본다.
 */

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VENDOR_AXIS = 'reusableVendor';
const AXES = ['backend', 'e2e', 'frontend', 'migration', 'mutation', 'mutationMigrationTool', VENDOR_AXIS, 'schema'];
const PIT_AXES = ['mutation', 'mutationMigrationTool'];
/** 표가 항목마다 선언하는 축. 벤더 축은 파일 단위 입력 목록이 고르므로 아래 벤더 계약이 따로 본다. */
const TABLE_AXES = AXES.filter(axis => axis !== VENDOR_AXIS);
const OUTPUT_AXIS = {
  backend: 'backend', e2e: 'e2e', frontend: 'frontend', migration: 'migration', mutation: 'mutation',
  'mutation-migration-tool': 'mutationMigrationTool', 'reusable-vendor': VENDOR_AXIS, schema: 'schema',
};
const JS_SOURCE = /\.(?:mjs|cjs|js|ts|tsx|mts|cts)$/;
const DEPENDENCY_CACHE = new Map();
// 에이전트 하네스의 훅 어댑터(`.claude/`·`.codex/`·`.agents/`)도 표 경로다 — 그 문자열을 가리키는 시험도 읽기로 센다.
const ROOT_PATH = /(?:scripts|config|tools|\.(?:claude|codex|agents))\/[\w.\-*$/]*/g;
const DIRECTORIES = new Set(['scripts', 'config/modules', 'tools', 'tools/project-composer']);

/** Java 소스를 리터럴(문자열·텍스트 블록)과 그 사이 코드 조각으로 나눈다. 주석과 문자 리터럴은 버린다. */
function javaLiteralSpans(source) {
  const spans = [];
  let code = '';
  for (let index = 0; index < source.length;) {
    if (source.startsWith('"""', index)) {
      const close = source.indexOf('"""', index + 3);
      const end = close < 0 ? source.length : close + 3;
      spans.push({ value: source.slice(index + 3, Math.max(index + 3, end - 3)), before: code });
      code = '';
      index = end;
    } else if (source[index] === '"' || source[index] === "'") {
      const quote = source[index];
      let end = index + 1;
      while (end < source.length && source[end] !== quote && source[end] !== '\n') end += source[end] === '\\' ? 2 : 1;
      if (quote === '"') {
        spans.push({ value: source.slice(index + 1, end), before: code });
        code = '';
      } else {
        code += ' ';
      }
      index = end + 1;
    } else if (source.startsWith('//', index)) {
      const newline = source.indexOf('\n', index);
      index = newline < 0 ? source.length : newline;
    } else if (source.startsWith('/*', index)) {
      const close = source.indexOf('*/', index + 2);
      index = close < 0 ? source.length : close + 2;
      code += ' ';
    } else {
      code += source[index];
      index += 1;
    }
  }
  return { spans, code: spans.map(span => span.before).join(' ') + code };
}

/** 리터럴마다, 이어지는 리터럴을 / 로 이은 값들. `continues` 는 그 값 뒤에 리터럴이 더 이어지는가(디렉터리 읽기 판정에 쓴다). */
function chainedValues(spans, glued) {
  const values = [];
  for (let start = 0; start < spans.length; start += 1) {
    let value = spans[start].value;
    let end = start;
    values.push({ value, continues: end + 1 < spans.length && glued(end) });
    while (end + 1 < spans.length && glued(end)) {
      end += 1;
      value = `${value}/${spans[end].value}`.replace(/\/{2,}/g, '/');
      values.push({ value, continues: end + 1 < spans.length && glued(end) });
    }
  }
  return values;
}

/** 리터럴 안에서 저장소 루트로 시작하는 경로. 다른 디렉터리 안(frontend/scripts/…)은 빼고 ../·${…}/ 뒤는 받는다. */
function pathTokens(text) {
  const tokens = [];
  for (const match of text.matchAll(ROOT_PATH)) {
    const before = text.slice(0, match.index);
    if (/[\w.-]$/.test(before)) continue;
    if (before.endsWith('/') && !/(?:^|[^\w.-])\.{1,2}\/$|[})]\/$/.test(before)) continue;
    tokens.push(match[0].replace(/[*$].*$/s, ''));
  }
  return tokens;
}

function sourceDependencies(file, source, fileSet) {
  const result = { paths: new Set(), directories: new Set(), executes: new Set() };
  const directory = path.posix.dirname(file);
  const resolveRelative = value => path.posix.normalize(path.posix.join(directory, value.replace(/[?#].*$/s, '')));
  const record = ({ value, continues }) => {
    const relative = /^\.\.?\//.test(value.trim());
    const target = relative ? resolveRelative(value.trim()) : value.trim();
    const bare = target.replace(/\/+$/, '');
    if (!continues && DIRECTORIES.has(bare)) result.directories.add(bare);
    for (const token of pathTokens(value)) result.paths.add(token);
    // 저장소 루트 자체(`'../..'` 가 '.' 로 풀린 것)는 경로 읽기가 아니다 — 접두 비교에서 '.' 은 점으로 시작하는 경로만 덮어
    // 훅 어댑터에 읽지도 않는 축을 붙였다(2026-10-27 독립 검토). 디렉터리째 읽기는 DIRECTORIES 가 따로 센다.
    if (relative && target !== '.' && !target.startsWith('..')) result.paths.add(target);
  };
  let spawnsNode = false;
  if (file.endsWith('.java')) {
    const { spans, code } = javaLiteralSpans(source);
    chainedValues(spans, index => /^\s*(?:,|\+|\)\s*\.resolve\(\s*)\s*$/.test(spans[index + 1].before)).forEach(record);
    spawnsNode = /\bProcessBuilder\b/.test(code) && spans.some(span => span.value === 'node');
  } else if (JS_SOURCE.test(file)) {
    const { tokens } = tokenizeDependencies(source, file);
    const literals = tokens.map((token, index) => ({ ...token, index }))
      .filter(token => token.type === 'string' || token.type === 'template')
      // A traversal rejection compares a prefix; it does not read the containing tools/ directory.
      // Keep actual readdir('../') and join('../', ...) reads in the conservative census.
      .filter(token => !(/^\.{1,2}\/$/.test(token.value)
        && tokens[token.index - 3]?.value === '.' && tokens[token.index - 2]?.value === 'startsWith'
        && tokens[token.index - 1]?.value === '('));
    chainedValues(literals, index => literals[index + 1].index === literals[index].index + 2
      && [',', '+'].includes(tokens[literals[index].index + 1]?.value)).forEach(record);
    const { references, issues } = parseModuleReferences(source, file);
    for (const reference of references) {
      if (!/^\.\.?\//.test(reference.specifier)) continue;
      const resolved = resolveRelative(reference.specifier);
      const target = ['', '.ts', '.tsx', '.mjs', '.js'].map(extension => `${resolved}${extension}`).find(candidate => fileSet.has(candidate));
      if (target) result.executes.add(target);
    }
    spawnsNode = issues.some(issue => issue.code === 'UNPARSEABLE_DYNAMIC_IMPORT')
      || tokens.some(token => (token.type === 'identifier' && token.value === 'execPath')
        || ((token.type === 'string' || token.type === 'template') && /^node(?:\s|$)/.test(token.value)));
  }
  if (spawnsNode) for (const candidate of result.paths) if (fileSet.has(candidate) && JS_SOURCE.test(candidate)) result.executes.add(candidate);
  return result;
}

/** ci.yml 의 조건부 잡·단계가 node 로 실행하는 파일과 그 축. */
function workflowEntrypoints(workflow, packages) {
  const entrypoints = [];
  for (const job of workflow.replace(/\r\n/g, '\n').split(/\n(?= {2}[a-z0-9-]+:\n)/)) {
    const name = job.match(/^ {2}([a-z0-9-]+):/)?.[1];
    if (!name) continue;
    const jobCondition = job.match(/\n {4}if: (.*)/)?.[1] ?? '';
    for (const step of job.split(/\n(?= {6}- )/).slice(1)) {
      const run = step.match(/\n {8}run: ([^\n]*(?:\n {10,}[^\n]*)*)/)?.[1];
      if (!run) continue;
      const condition = `${jobCondition} ${step.match(/\n {8}if: (.*)/)?.[1] ?? ''}`;
      const axes = [...new Set([...condition.matchAll(/outputs(?:\.|\[')([\w-]+)/g)].map(match => OUTPUT_AXIS[match[1]]).filter(Boolean))];
      if (/needs\.e2e-tests\.result/.test(condition)) axes.push('e2e');
      const workingDirectory = step.match(/\n {8}working-directory: (\S+)/)?.[1] ?? '';
      let text = run;
      for (const call of run.matchAll(/\b(?:npm run|pnpm run|pnpm)\s+([\w:.-]+)/g)) {
        const script = packages[workingDirectory === 'frontend' ? 'frontend' : '']?.scripts?.[call[1]];
        if (script) text += `\n${workingDirectory === 'frontend' ? script.replace(/(^|[\s"'])(scripts\/)/g, '$1frontend/$2') : script}`;
      }
      const paths = [...text.matchAll(/(?:\.\.?\/)*(?:frontend\/)?(?:scripts|tools\/(?:project-composer|migration-workspace))\/[\w.\-/*]+/g)]
        .map(match => path.posix.normalize(match[0].startsWith('.') && workingDirectory ? `${workingDirectory}/${match[0]}` : match[0]));
      entrypoints.push({ job: name, axes, paths: [...new Set(paths)] });
    }
  }
  return entrypoints;
}

/**
 * 표의 항목마다 그 경로를 읽거나 실행하는 소스와 축. `files`·`read` 를 바꿔 끼워 합성 저장소로도 판정한다.
 * 결과: { entries: Map<항목 경로, Map<축, Set<읽는 소스>>>, reached: Map<축, Set<표 안 파일>>, readers, entrypoints }.
 */
function toolPathEvidence({ files, read, table = GENERATOR_TOOL_PATHS }) {
  const fileSet = new Set(files);
  const entryOf = file => table.find(entry => entry.exact ? file === entry.path : file.startsWith(entry.path)) ?? null;
  // 같은 이름의 파일은 같은 원문이다(합성 시험은 새 이름만 더한다). 시험마다 저장소 전체를 다시 읽지 않는다.
  const dependencies = file => {
    if (!DEPENDENCY_CACHE.has(file)) DEPENDENCY_CACHE.set(file, sourceDependencies(file, read(file), fileSet));
    return DEPENDENCY_CACHE.get(file);
  };
  const axesOfChange = file => {
    const result = classifyChangedFiles([file]);
    return TABLE_AXES.filter(axis => result[axis] === true);
  };

  const readers = new Map();
  const addReader = (file, axes, executed = false) => {
    const reader = readers.get(file) ?? { axes: new Set(), executed: false };
    axes.forEach(axis => reader.axes.add(axis));
    reader.executed ||= executed;
    readers.set(file, reader);
  };
  for (const file of files) {
    if (/^(?:foundation|business-core|business-app)\/src\/(?:test|testFixtures)\/.*\.java$/.test(file)) addReader(file, ['backend', 'mutation']);
    else if (/^api-server\/src\/(?:test|testFixtures)\/.*\.java$/.test(file)) {
      addReader(file, read(file).includes('@Tag("schema-validation")') ? ['schema'] : ['backend']);
    } else if (/^migration-tool\/src\/(?:test|testFixtures)\/.*\.java$/.test(file)) addReader(file, ['migration', 'mutationMigrationTool']);
    else if (/^(?:foundation|business-core|business-app|api-server|migration-tool)\/src\/main\/.*\.java$/.test(file)) addReader(file, axesOfChange(file));
    else if (/^frontend\/.*\.test\.tsx?$/.test(file)) addReader(file, file.startsWith('frontend/src/__tests__/cross-stack/') ? ['backend'] : ['frontend']);
    else if (/^frontend\/src\/.*\.(?:ts|tsx|mts|mjs|js)$/.test(file)) addReader(file, ['frontend', 'e2e']);
    else if (/^frontend\/e2e\/.*\.(?:ts|tsx|mts|mjs|js)$/.test(file)) addReader(file, ['e2e']);
  }
  const entrypoints = workflowEntrypoints(read('.github/workflows/ci.yml'), {
    '': JSON.parse(read('package.json')), frontend: JSON.parse(read('frontend/package.json')),
  });
  // 'scripts/*.test.mjs' 같은 glob 은 그 모양의 파일만 실행한다(같은 디렉터리의 다른 파일은 실행하지 않는다).
  const runs = (pattern, file) => file === pattern || (pattern.includes('*')
    && new RegExp(`^${pattern.split('*').map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}$`).test(file));
  for (const { axes, paths } of entrypoints) {
    if (axes.length === 0) continue;
    for (const pattern of paths) for (const file of files) if (runs(pattern, file)) addReader(file, axes, true);
  }

  const entries = new Map(table.map(entry => [entry.path, new Map()]));
  const reachedFiles = new Map();
  const covering = token => files.filter(file => file === token || file.startsWith(token));
  for (const [reader, { axes, executed }] of readers) {
    if (axes.size === 0) continue;
    const reached = new Set();
    const chain = [];
    if (entryOf(reader)) {
      reached.add(reader);
      if (executed) chain.push(reader);
    }
    const own = dependencies(reader);
    for (const token of own.paths) covering(token).forEach(file => reached.add(file));
    for (const directory of own.directories) covering(`${directory}/`).forEach(file => reached.add(file));
    for (const module of own.executes) {
      reached.add(module);
      if (entryOf(module)) chain.push(module);
    }
    // 실행한 표 안 모듈이 다시 실행·읽는 표 안 파일(표 안 사슬).
    const visited = new Set(chain);
    while (chain.length > 0) {
      const module = dependencies(chain.shift());
      const inTable = [...module.executes, ...[...module.paths].flatMap(covering),
        ...[...module.directories].flatMap(directory => covering(`${directory}/`))].filter(file => entryOf(file));
      for (const file of inTable) {
        reached.add(file);
        if (module.executes.has(file) && !visited.has(file)) {
          visited.add(file);
          chain.push(file);
        }
      }
    }
    for (const file of reached) {
      const entry = entryOf(file);
      if (!entry) continue;
      const evidence = entries.get(entry.path);
      for (const axis of axes) {
        if (!reachedFiles.has(axis)) reachedFiles.set(axis, new Set());
        reachedFiles.get(axis).add(file);
        if (!evidence.has(axis)) evidence.set(axis, new Set());
        evidence.get(axis).add(reader);
      }
    }
  }
  return { entries, reached: reachedFiles, readers, entrypoints };
}

/** 표와 계산이 다른 항목, 맞는 파일이 없는 항목. */
function toolPathMismatches({ files, read, table = GENERATOR_TOOL_PATHS }) {
  const { entries } = toolPathEvidence({ files, read, table });
  const problems = [];
  for (const entry of table) {
    if (!files.some(file => entry.exact ? file === entry.path : file.startsWith(entry.path))) problems.push(`${entry.path}: 맞는 파일이 없는 항목이다(낡은 항목).`);
    const evidence = entries.get(entry.path);
    const required = [...evidence.keys()].filter(axis => axis !== VENDOR_AXIS).sort();
    if (entry.axes.includes(VENDOR_AXIS)) {
      problems.push(`${entry.path}: ${VENDOR_AXIS} 축은 표가 아니라 인증 입력이 고른다(config/db-vendors.json)`);
      continue;
    }
    const declared = [...entry.axes].sort();
    if (JSON.stringify(required) === JSON.stringify(declared)) continue;
    const missing = required.filter(axis => !declared.includes(axis))
      .map(axis => `${axis} 를 켜야 한다(읽는 소스: ${[...evidence.get(axis)].sort().slice(0, 5).join(', ')})`);
    const extra = declared.filter(axis => !required.includes(axis)).map(axis => `${axis} 를 읽는 소스가 없다`);
    problems.push(`${entry.path}: ${[...missing, ...extra].join('; ')}`);
  }
  return problems;
}

const repositoryFiles = trackedAndUntrackedFiles(repoRoot).map(file => file.replaceAll('\\', '/'));
const readRepository = file => readFileSync(path.join(repoRoot, file), 'utf8');

test('every generator-tool table entry selects exactly the axes of the sources that read or run it', () => {
  assert.deepEqual(toolPathMismatches({ files: repositoryFiles, read: readRepository }), []);
});

test('a parent traversal prefix check is not a directory read while an actual parent read still is', () => {
  const file = 'tools/migration-workspace/synthetic-path-reader.mjs';
  const guard = sourceDependencies(file, "if (candidate.startsWith('../')) throw new Error('outside');", new Set());
  assert.deepEqual([...guard.directories], []);
  assert.deepEqual([...guard.paths], []);
  const read = sourceDependencies(file, "const entries = readdirSync('../');", new Set());
  assert.deepEqual([...read.directories], ['tools']);
  assert.ok([...read.paths].some(value => value.replace(/\/+$/, '') === 'tools'));
  const joinedRead = sourceDependencies(file, "readFileSync(join('../', 'project-composer/public/app.js'));", new Set());
  assert.ok(joinedRead.paths.has('tools/project-composer/public/app.js'));
});

test('the reader census is not vacuous: tests, workflow entrypoints and the composer browser test are all read', () => {
  const { readers, entrypoints, entries } = toolPathEvidence({ files: repositoryFiles, read: readRepository });
  const count = pattern => [...readers.keys()].filter(file => pattern.test(file)).length;
  // 2026-10-13 실측: Java 시험 712·프런트 vitest 488 — 열거가 깨져 모집단이 사라지면 표가 모두 녹색이 된다.
  assert.ok(count(/^[a-z-]+\/src\/(?:test|testFixtures)\/.*\.java$/) >= 600, 'Java test sources are no longer enumerated');
  assert.ok(count(/^frontend\/.*\.test\.tsx?$/) >= 400, 'frontend vitest sources are no longer enumerated');
  const composer = entrypoints.find(entry => entry.job === 'e2e-tests' && entry.paths.includes('tools/project-composer/ui.test.mjs'));
  assert.deepEqual(composer?.axes, ['e2e'], 'the composer browser test must be read as an e2e entrypoint of ci.yml');
  assert.ok(entries.get('tools/project-composer/').get('e2e')?.has('tools/project-composer/ui.test.mjs'));
  assert.ok(entries.get('config/modules/').get('schema')
    ?.has('api-server/src/test/java/nuri/api/schema/BaseAdminBootstrapSeedIntegrationTest.java'));
});

// red 증명을 계약으로 남긴다: 표의 경로 문자열을 하네스 시험 소스에 넣으면 그 항목에 backend 가 빠졌다고 실패한다.
test('a harness test that starts reading a table path makes the table red until the entry turns that axis on', () => {
  const harness = 'api-server/src/test/java/nuri/api/harness/SyntheticToolReaderTest.java';
  const files = [...repositoryFiles, harness];
  const read = file => file === harness
    ? 'class SyntheticToolReaderTest { String ui = HarnessSourceIndex.read(root.resolve("tools/project-composer/public/app.js")); }'
    : readRepository(file);
  const problems = toolPathMismatches({ files, read });
  assert.equal(problems.length, 1, problems.join('\n'));
  assert.match(problems[0], /^tools\/project-composer\/: backend 를 켜야 한다\(읽는 소스: .*SyntheticToolReaderTest\.java\)$/);
  // 축을 켜면 다시 녹색이다 — 계약은 축이 사실과 같기를 요구하지 표를 막지 않는다.
  const table = GENERATOR_TOOL_PATHS.map(entry => (entry.path === 'tools/project-composer/' ? { ...entry, axes: ['backend', 'e2e'] } : entry));
  assert.deepEqual(toolPathMismatches({ files, read, table }), []);
});

test('a test that starts reading an agent hook adapter makes the table red, while a bare repository-root reference does not', () => {
  // 의존성은 파일 이름으로 캐시되므로 두 사례는 서로 다른 합성 파일을 쓴다.
  const withReader = (reader, body) => ({
    files: [...repositoryFiles, reader],
    read: file => (file === reader ? body : readRepository(file)),
  });
  const problems = toolPathMismatches(withReader('frontend/src/__tests__/synthetic-hook-reader.test.ts',
    "const hooks = readFileSync(join(root, '.codex/hooks.json'), 'utf8');"));
  assert.equal(problems.length, 1, problems.join('\n'));
  assert.match(problems[0], /^\.codex\/hooks\.json: frontend 를 켜야 한다\(읽는 소스: .*synthetic-hook-reader\.test\.ts\)$/);
  // 루트만 가리키는 상대 경로는 점으로 시작하는 표 경로를 읽은 것으로 세지 않는다.
  assert.deepEqual(toolPathMismatches(withReader('frontend/src/__tests__/synthetic-root-reference.test.ts',
    "const root = resolve(__dirname, '../../..');")), []);
});

test('directory reads, joined literals and execution chains inside the table count as reads', () => {
  const vitest = 'frontend/src/__tests__/synthetic-tool-directory.test.ts';
  const spawner = 'api-server/src/test/java/nuri/api/schema/SyntheticToolRunnerIntegrationTest.java';
  const sources = {
    [vitest]: "import { join } from 'node:path';\nconst menus = join(REPO_ROOT, 'config', 'project-composer-menus.json');\n"
      + "const directory = join(REPO_ROOT, 'tools', 'project-composer');\n",
    [spawner]: '@Tag("schema-validation") class SyntheticToolRunnerIntegrationTest { Process p = new ProcessBuilder("node", "tools/project-composer/ui.test.mjs").start(); }',
  };
  const files = [...repositoryFiles, ...Object.keys(sources)];
  const { entries } = toolPathEvidence({ files, read: file => sources[file] ?? readRepository(file) });
  // 'config' 와 'project-composer-menus.json' 은 따로는 아무것도 가리키지 않는다 — 이어야 파일 하나를 가리킨다.
  assert.ok(entries.get('config/project-composer-menus.json').get('frontend')?.has(vitest), 'joined literals name one file');
  assert.ok(entries.get('tools/project-composer/').get('frontend')?.has(vitest), 'a joined directory literal reads the directory');
  // ui.test.mjs 를 실행하면 그것이 import 하는 표 안 모듈(scripts/project-composer-*.mjs)도 실행한다.
  assert.ok(entries.get('tools/project-composer/').get('schema')?.has(spawner));
  assert.ok(entries.get('scripts/project-composer').get('schema')?.has(spawner), 'the table-internal execution chain is followed');
  // 주석 속 경로는 읽기가 아니다.
  const commented = 'frontend/src/__tests__/synthetic-tool-comment.test.ts';
  const quiet = toolPathEvidence({
    files: [...repositoryFiles, commented],
    read: file => (file === commented ? "// tools/project-composer/public/app.js 를 언급만 한다\nexport {};\n" : readRepository(file)),
  });
  assert.equal(quiet.entries.get('tools/project-composer/').get('frontend'), undefined);
});

const VENDOR_ENTRY = 'scripts/verify-project-composer.mjs';
// 벤더 구성에서만 도는 분기의 이름들. 공통 경로는 PostgreSQL 잡이 봐도 이 분기는 Oracle 에서만 돈다. 이름을 보는 어림이라 전부를 보장하지 않는다(설계서 §10).
const VENDOR_BRANCH = /\bdatabase\??\.vendor\b|\bverificationVendor\b|\bVENDOR_ASSET_RULE\b|\bvendor-postgresql-assets\b|\bVENDOR_ENGINES\b|\bprojectVendorSources\b|\bvendorProjectionErrors\b|\bvendorIntegrationTest\b/;
// 표 계약의 도달 집합은 경로를 적기만 한 파일도 세므로, 표지가 있어도 잡이 부르지 않는 파일이 든다.
const OFF_VENDOR_JOB_PATH = {
  'scripts/project-composer-server.mjs': '생성기 화면 서버다. 잡은 엔진을 직접 부른다.',
  'scripts/project-composer-server-job.mjs': '화면 서버의 작업 문구다. 서버만 가져오고 잡은 부르지 않는다.',
  'scripts/project-composer-vendor-evidence.mjs': '증거 기록 명령이다. 잡은 부르지 않는다.',
};
/**
 * ci 를 연 모든 벤더의 입력. 벤더 하나의 입력만 보면 다른 벤더가 선언한 포트·어댑터가 잡을 켜는지 보지 못한다.
 * 인증을 멈춘 동안 원장에는 ci 벤더가 없어 실제 원장으로는 입력이 비고 대조가 초록이 된다. 그래서 벤더를 승격 전 모양(ci 열림)으로 연다.
 */
const VENDOR_PLAN = openedVendorCiPlan(repoRoot);
const vendorInputs = () => {
  const ledger = asPreviewVendors(JSON.parse(readRepository('config/db-vendors.json')));
  return [...new Set(ledger.vendors.filter(vendor => vendor.ci === true).flatMap(vendor => vendorEvidenceInputs(repoRoot, ledger, vendor.id)))];
};

/**
 * 벤더 축은 표의 경로 접두가 아니라 인증 입력이 고른다(다른 벤더 어댑터까지 켜지 않으려는 것이다). 그래서 항목마다 대조하는 대신, 잡이 그 축의 출력에 묶여 진입점을 돌리고,
 * 그 진입점이 입력의 실행 코드에 닿고, 입력마다 분류기가 잡을 고르는지 본다.
 */
function vendorAxisMismatches({ files, read, inputs, selects }) {
  const { entrypoints, reached } = toolPathEvidence({ files, read });
  const problems = [];
  if (!entrypoints.some(entry => entry.job === 'reusable-vendor' && entry.axes.includes(VENDOR_AXIS) && entry.paths.includes(VENDOR_ENTRY))) {
    problems.push(`reusable-vendor 잡이 ${VENDOR_AXIS} 축의 출력으로 ${VENDOR_ENTRY} 를 돌리지 않는다`);
  }
  const running = reached.get(VENDOR_AXIS) ?? new Set();
  for (const file of ['scripts/project-composer-vendor-integration.mjs', 'scripts/project-composer-vendor-differential.mjs', 'scripts/project-composer-vendor-oracle.mjs', 'scripts/project-composer-vendor-mysql.mjs']) {
    if (!running.has(file)) problems.push(`벤더 잡의 실행 경로가 ${file} 에 닿지 않는다`);
  }
  for (const input of inputs) if (!selects(input)) problems.push(`인증 입력이 벤더 잡을 켜지 않는다: ${input}`);
  for (const file of running) {
    if (/\.mjs$/.test(file) && !/\.test(?:-helpers)?\.mjs$/.test(file) && !Object.hasOwn(OFF_VENDOR_JOB_PATH, file) && VENDOR_BRANCH.test(read(file)) && !selects(file)) problems.push(`벤더 분기를 담은 생성기 코드가 벤더 잡을 켜지 않는다: ${file}`);
  }
  return problems;
}

test('the vendor job is bound to its output, reaches the vendor code it verifies and is selected by every input', () => {
  const inputs = vendorInputs();
  assert.ok(inputs.length >= 300, `벤더 입력이 무너지면 아래 대조가 비어 초록이 된다: ${inputs.length}`);
  const selects = file => classifyChangedFiles([file], { vendorPlan: VENDOR_PLAN }).reusableVendor;
  const check = (read = readRepository) => vendorAxisMismatches({ files: repositoryFiles, read, inputs, selects });
  assert.deepEqual(check(), []);
  const editedCi = (from, to) => {
    const ci = readRepository('.github/workflows/ci.yml');
    assert.ok(ci.includes(from), from);
    return file => (file === '.github/workflows/ci.yml' ? ci.replace(from, to) : readRepository(file));
  };
  // 잡을 다른 출력에 묶으면 입력이 바뀌어도 돌지 않는다. 이 계약이 그 출력을 몰랐던 것이 빈틈이었다.
  assert.match(check(editedCi("outputs['reusable-vendor'] == 'true'", "outputs.backend == 'true'")).join('\n'), /reusable-vendor 잡이 reusableVendor 축의 출력으로/);
  assert.match(check(editedCi('run: node scripts/verify-project-composer.mjs --layout ${{ matrix.layout }} --vendor', 'run: echo --layout ${{ matrix.layout }} --vendor')).join('\n'), /reusable-vendor 잡이 reusableVendor 축의 출력으로/);
  const missing = 'scripts/project-composer-vendor-oracle.mjs';
  assert.deepEqual(vendorAxisMismatches({ files: repositoryFiles, read: readRepository, inputs: [missing], selects: file => file !== missing && selects(file) }), [`인증 입력이 벤더 잡을 켜지 않는다: ${missing}`]);
  // 표지를 든 생성기 코드가 잡을 켜지 않으면 붉다.
  const branch = 'scripts/project-composer-generate.mjs';
  assert.deepEqual(vendorAxisMismatches({ files: repositoryFiles, read: readRepository, inputs: [], selects: file => file !== branch && selects(file) }), [`벤더 분기를 담은 생성기 코드가 벤더 잡을 켜지 않는다: ${branch}`]);
  // 생성기 화면 코드를 고친 변경은 입력이 아니면 잡을 켜지 않는다. 어댑터는 ci 를 연 벤더의 입력이다 — MySQL 어댑터는 MariaDB·MySQL, CUBRID 어댑터는 CUBRID(단계 5-1).
  assert.equal(selects('scripts/project-composer-server.mjs'), false);
  for (const file of ['scripts/project-composer-vendor-mysql.mjs', 'scripts/project-composer-vendor-cubrid.mjs']) assert.equal(selects(file), true, file);
});

test('the table cannot declare the vendor axis: certification inputs select that job, not path prefixes', () => {
  const table = GENERATOR_TOOL_PATHS.map(entry => (entry.path === 'scripts/project-composer' ? { ...entry, axes: [...entry.axes, VENDOR_AXIS] } : entry));
  const problems = toolPathMismatches({ files: repositoryFiles, read: readRepository, table });
  assert.equal(problems.length, 1, problems.join('\n'));
  assert.match(problems[0], /^scripts\/project-composer: reusableVendor 축은 표가 아니라 인증 입력이 고른다/);
});

const PRESET_IDS = presetIds();
const HEAVY_UNRELATED = ['migration', 'mutation', 'mutationMigrationTool', 'frontend'];
// PR 은 `ci.pr` 이 null 인 시작 구성(13b 의 인증 시작 구성)을 빼고 나머지를 한 레이아웃씩 돈다. 뺀 시작 구성은 main·T2 몫이다.
const PR_VERIFIED_PRESETS = PRESET_IDS.filter(id => PR_REUSABLE_LAYOUT[id] !== null);

test('a synthetic PR touching only generator-tool paths skips backend, migration and PIT where no test reads them', () => {
  const result = classifyChangedFiles(['tools/project-composer/public/app.js', 'tools/project-composer/ui.test.mjs'], { event: 'pull_request' });
  assert.deepEqual(result.unknownFiles, []);
  for (const field of ['backend', 'schema', ...HEAVY_UNRELATED, 'docsOnly']) assert.equal(result[field], false, field);
  for (const field of ['e2e', 'reusable', 'reusableCustom', 'sast', 'governance', 'secretScan']) assert.equal(result[field], true, field);
  assert.deepEqual(result.reusableProfiles, PRESET_IDS);
  assert.deepEqual(result.reusableMatrix.include.map(entry => entry.profile), PR_VERIFIED_PRESETS,
    'a pull request still verifies every preset it does not leave to main once');
});

// The packaged workspace test reads only the three engine inputs. UI/server/AI retain their independent contracts.
test('workspace UI and server changes keep contracts, SAST and reuse checks without migration or product lanes', () => {
  for (const files of [['tools/migration-workspace/server.mjs', 'tools/migration-workspace/public/styles.css'],
    ['tools/migration-workspace/ai.mjs']]) {
    const result = classifyChangedFiles(files, { event: 'pull_request' });
    assert.deepEqual(result.unknownFiles, [], files.join(','));
    assert.equal(result.e2e, true, `${files}: e2e`);
    for (const field of ['backend', 'schema', ...HEAVY_UNRELATED, 'docsOnly']) assert.equal(result[field], false, `${files}: ${field}`);
    for (const field of ['reusable', 'sast', 'secretScan']) assert.equal(result[field], true, `${files}: ${field}`);
    assert.deepEqual(result.reusableProfiles, PRESET_IDS);
  }
  const paired = classifyChangedFiles(['tools/migration-workspace/engine.mjs', 'migration-tool/src/main/java/nuri/migration/WorkflowCliOptions.java']);
  assert.equal(paired.migration, true);
  assert.equal(paired.mutationMigrationTool, true);
  for (const near of ['tools/migration-workspacex/a.js', 'tools/migration-workspace.mjs']) {
    assert.equal(generatorToolEntry(near), null, near);
    assert.deepEqual(classifyChangedFiles([near]).unknownFiles, [near], near);
  }
});

test('requirements workspace selects its Node contracts and SAST without unrelated application lanes', () => {
  for (const file of ['tools/requirements-workspace/server.mjs', 'tools/requirements-workspace/store.mjs',
    'tools/requirements-workspace/engine.mjs', 'tools/requirements-workspace/public/app.js',
    'tools/requirements-workspace/store.test.mjs']) {
    const result = classifyChangedFiles([file], { event: 'pull_request' });
    assert.deepEqual(result.unknownFiles, [], file);
    assert.deepEqual(generatorToolEntry(file), { path: 'tools/requirements-workspace/', axes: [] });
    for (const axis of ['backend', 'schema', 'e2e', ...HEAVY_UNRELATED, 'docsOnly']) assert.equal(result[axis], false, `${file}: ${axis}`);
    for (const axis of ['governance', 'secretScan', 'sast', 'reusable', 'reusableCustom']) assert.equal(result[axis], true, `${file}: ${axis}`);
  }
  // A prefix lookalike remains unknown and therefore cannot use this narrow selection.
  const unknown = 'tools/requirements-workspacex/server.mjs';
  assert.equal(generatorToolEntry(unknown), null);
  assert.deepEqual(classifyChangedFiles([unknown]).unknownFiles, [unknown]);
  // Dependabot/dependency manifest and lockfile updates remain unclassified (fail-closed) so
  // dependency snapshot checks and dependency-review-action run just like root package-lock.json PRs.
  for (const manifestFile of ['tools/requirements-workspace/package.json', 'tools/requirements-workspace/package-lock.json']) {
    assert.equal(generatorToolEntry(manifestFile), null, manifestFile);
    const result = classifyChangedFiles([manifestFile], { event: 'pull_request' });
    assert.deepEqual(result.unknownFiles, [manifestFile], manifestFile);
    for (const axis of ['secretScan', 'backend', 'migration', 'frontend']) {
      assert.equal(result[axis], true, `${manifestFile}: ${axis}`);
    }
  }
});

test('actual workspace engine inputs select packaged-test and conservative template-reader axes without prefix lookalikes', () => {
  const expectedAxes = ['backend', 'e2e', 'migration', 'mutationMigrationTool'];
  for (const input of ['engine.mjs', 'store.mjs', 'inputs.mjs']) {
    const file = `tools/migration-workspace/${input}`;
    assert.deepEqual(generatorToolEntry(file), { path: file, exact: true, axes: expectedAxes });
    const result = classifyChangedFiles([file]);
    assert.deepEqual(result.unknownFiles, []);
    for (const axis of TABLE_AXES) assert.equal(result[axis], expectedAxes.includes(axis), `${file}: ${axis}`);
    for (const field of ['reusable', 'sast', 'secretScan']) assert.equal(result[field], true, `${file}: ${field}`);
    for (const suffix of ['.bak', '/nested.mjs', '.test.mjs']) {
      assert.equal(generatorToolEntry(file + suffix).path, 'tools/migration-workspace/');
      for (const axis of expectedAxes) assert.equal(classifyChangedFiles([file + suffix])[axis], axis === 'e2e');
    }
  }
  // Removing a direct or conservative reader axis must fail the existing census; no new exception list.
  for (const axis of expectedAxes) {
    const table = GENERATOR_TOOL_PATHS.map(entry => entry.path === 'tools/migration-workspace/engine.mjs'
      ? { ...entry, axes: entry.axes.filter(value => value !== axis) } : entry);
    const problems = toolPathMismatches({ files: repositoryFiles, read: readRepository, table });
    assert.ok(problems.some(problem => problem.startsWith('tools/migration-workspace/engine.mjs:')
      && problem.includes(`${axis} 를 켜야 한다`)), problems.join('\n'));
  }
});

test('generator scripts and feature declarations keep only the axes their readers run in and still skip migration, PIT and, except for the menu snapshot, frontend', () => {
  for (const file of ['scripts/project-composer-diff.mjs', 'scripts/reusable-source-java.mjs', 'config/modules/board.json',
    'scripts/generate-reusable-base-db.mjs', 'scripts/verify-reusable-base.mjs', 'config/project-composer-menus.json']) {
    const entry = generatorToolEntry(file);
    assert.ok(entry, `${file} must be a generator-tool path`);
    const result = classifyChangedFiles([file]);
    assert.deepEqual(result.unknownFiles, [], file);
    for (const axis of TABLE_AXES) assert.equal(result[axis], entry.axes.includes(axis), `${file}: ${axis}`);
    // 메뉴 자료는 왼쪽 메뉴 묶음의 화면 시험도 읽는다.
    const expected = file === 'config/project-composer-menus.json' ? ['frontend'] : [];
    assert.deepEqual(HEAVY_UNRELATED.filter(field => result[field]), expected, file);
    assert.deepEqual(result.reusableProfiles, PRESET_IDS, file);
    assert.equal(result.reusableCustom, true, file);
  }
});

test('generator-tool paths do not open a fast path around unknown, policy or classifier inputs', () => {
  for (const extra of ['scripts/ci-change-scope.mjs', 'scripts/composition-profiles.mjs', 'scripts/verify.mjs', '.github/workflows/ci.yml', 'unheard-of/x.bin']) {
    const result = classifyChangedFiles(['scripts/project-composer-diff.mjs', extra]);
    assert.deepEqual(result.unknownFiles, [extra]);
    for (const field of ['backend', 'migration', 'frontend', 'schema', 'e2e']) {
      assert.equal(result[field], true, `${extra}: ${field}`);
    }
    // [ADR-0061 결정 1] PIT 는 PIT 가 읽는 미지 경로만 고른다. 기준을 읽지 못한 워크플로는 PIT 부분이 바뀌었다고 본다.
    // 분류기와 그 입력은 PIT 를 고르는 코드 자체라 PIT 를 고른다.
    const pit = ['.github/workflows/ci.yml', 'scripts/ci-change-scope.mjs', 'scripts/composition-profiles.mjs'].includes(extra);
    assert.deepEqual([result.mutation, result.mutationMigrationTool], [pit, pit], extra);
  }
  // 표의 경로와 접두만 같은 다른 이름은 표에 맞지 않는다.
  for (const near of ['config/modulesx.json', 'tools/project-composerx/a.js', 'scripts/reusable.mjs', 'frontend/scripts/project-composer.mjs']) {
    assert.equal(generatorToolEntry(near), null, near);
  }
  // 표는 닫힌 축 어휘만 쓰고, 축은 이름 순이다(표와 계약의 대조가 순서로 흔들리지 않게).
  for (const entry of GENERATOR_TOOL_PATHS) {
    assert.ok(entry.axes.every(axis => TABLE_AXES.includes(axis)), entry.path);
    assert.deepEqual([...entry.axes], [...entry.axes].sort(), entry.path);
  }
});

test('operation-census tooling retains its audited consumers without unrelated product lanes', () => {
  for (const file of ['config/governance/operation-consumer-census.json']) {
    const result = classifyChangedFiles([file]);
    const entry = generatorToolEntry(file);
    assert.ok(entry, file);
    assert.deepEqual(result.unknownFiles, [], file);
    assert.equal(result.docsOnly, false, file);
    for (const axis of ['backend', 'schema', 'e2e', ...HEAVY_UNRELATED]) {
      assert.equal(result[axis], entry.axes.includes(axis), `${file}: ${axis}`);
    }
    assert.equal(result.governance, true, file);
    assert.equal(result.sast, true, file);
    assert.equal(result.reusableCustom, true, file);
    const unknown = classifyChangedFiles([file, 'scripts/new-unmapped-tool.mjs'], { vendorPlan: VENDOR_PLAN });
    for (const axis of AXES.filter(axis => !PIT_AXES.includes(axis))) assert.equal(unknown[axis], true, `${file}: unknown input restores ${axis}`);
    // [ADR-0061 결정 1] PIT 는 PIT 가 읽는 미지 경로만 고른다 — 아래 PIT 입력 census 가 그 경계를 지킨다.
    assert.deepEqual(PIT_AXES.map(axis => unknown[axis]), [false, false], `${file}: an unknown script PIT does not read`);
  }
});

/*
 * [ADR-0061 결정 1] PIT 입력 census. 미분류 경로는 PIT 가 읽을 수 없으면 PIT 를 고르지 않는다(ci-change-scope.mjs selectsPitFromOutside).
 * 그래서 PIT 가 읽을 수 있는 미분류 경로는 분류기가 PIT 를 고르게 해야 한다 — 빠지면 그 파일만 바꾼 변경에서 PIT 가 돌지 않는다(거짓 녹색).
 *
 * 읽는 쪽과 그 축:
 *  - Gradle 스크립트(*.gradle·*.gradle.kts)와 buildSrc 소스: 모든 PIT 잡이 모든 프로젝트를 구성한다 — 두 PIT.
 *  - PIT 가 시험을 돌리는 세 온라인 모듈(foundation·business-core·business-app)의 Java(main·test·testFixtures): 제품 PIT.
 *    api-server 는 PIT 가 시험을 돌리지 않고, foundation 시험이 읽는 api-server 소스는 이미 분류된 경로다(ADR-0044 결정 5).
 *  - migration-tool 의 Java: 이관 PIT.
 *  - ci.yml 의 두 PIT 잡과 집계 잡이 실행하는 명령(run)과 액션(uses: ./…): 두 PIT.
 * 판정은 정적 근사다(넓히는 쪽): 주석을 뺀 리터럴이 저장소 최상위 이름으로 시작하거나 '../' 로 모듈 밖을 가리키면 그 경로(디렉터리면
 * 그 아래 파일)를 읽는 것으로 본다. 리터럴은 ','·').resolve('·').dir('·').file(' 로 이어지면 '/' 로, '+' 로 이어지면 그대로 잇고, 뒤에
 * 더 이어지는 중간 값은 세지 않는다. 홀로 쓴 최상위 디렉터리 이름은 Java 에서는 시험 데이터의 흔한 낱말("test")과 구분할 수 없어
 * 세지 않고, Gradle 에서는 경로를 받는 호출(.dir·file·files·fileTree·from·dir:)의 인자일 때 디렉터리 읽기로 센다. 변수로 만든 경로는 보지 못한다(ADR-0061 「결과」의 남는 위험).
 */
const PIT_READERS = [
  { pattern: /(?:^|\/)[^/]+\.gradle(?:\.kts)?$/, axes: PIT_AXES, gradle: true },
  { pattern: /^buildSrc\/.+\.(?:groovy|java|kt|kts)$/, axes: PIT_AXES, gradle: true },
  { pattern: /^(?:foundation|business-core|business-app)\/src\/(?:main|test|testFixtures)\/.+\.java$/, axes: ['mutation'] },
  { pattern: /^migration-tool\/src\/(?:main|test|testFixtures)\/.+\.java$/, axes: ['mutationMigrationTool'] },
];
const PIT_JOBS = ['mutation-scope', 'mutation-scope-migration', 'mutation-test'];
// Gradle 에서 경로 없는 파일 이름은 변수 디렉터리 기준일 수 있다(new File(frontendProjectDir, 'package.json')). 루트 기준이 확실한 호출만 센다.
const GRADLE_ROOT_CALL = /rootProject\.files?\(\s*(?:(?:'[^']*'|"[^"]*")\s*,\s*)*$/;
// 경로 없는 디렉터리 이름은 경로를 받는 호출의 인자일 때만 센다 — tasks.named('test')·git 설정 값('.githooks') 같은 이름은 읽기가 아니다.
const GRADLE_DIRECTORY_CALL = /(?:\.dir|\bfiles?|\bfileTree|\bfrom)\(\s*$|\bdir:\s*$/;

/** Groovy·Kotlin 문자열 리터럴(작은·큰따옴표, 삼중 포함)과 앞 리터럴 뒤의 코드(before)·앞 코드 200자(context). 주석은 버린다. */
function gradleLiterals(source) {
  const literals = [];
  let code = '';
  let since = '';
  for (let index = 0; index < source.length;) {
    if (source.startsWith('//', index)) {
      const newline = source.indexOf('\n', index);
      index = newline < 0 ? source.length : newline;
    } else if (source.startsWith('/*', index)) {
      const close = source.indexOf('*/', index + 2);
      index = close < 0 ? source.length : close + 2;
    } else if (source[index] === '"' || source[index] === "'") {
      const quote = source.startsWith(source[index].repeat(3), index) ? source[index].repeat(3) : source[index];
      let end = index + quote.length;
      while (end < source.length && !source.startsWith(quote, end) && (quote.length === 3 || source[end] !== '\n')) end += source[end] === '\\' ? 2 : 1;
      const value = source.slice(index + quote.length, end);
      literals.push({ value, before: since, context: code.slice(-200) });
      code += `${quote}${value}${quote}`;
      since = '';
      index = end + quote.length;
    } else {
      code += source[index];
      since += source[index];
      index += 1;
    }
  }
  return literals;
}

/** 이어진 리터럴의 값들. 경로 이음(','·').resolve('·').dir('·').file(')은 '/', 문자열 덧셈('+')은 그대로 잇는다. */
function joinedLiterals(spans) {
  const separatorAfter = index => {
    const between = spans[index + 1]?.before;
    if (between === undefined) return null;
    if (/^\s*\+\s*$/.test(between)) return '';
    return /^\s*(?:,|\)\s*\.(?:resolve|dir|file)\()\s*$/.test(between) ? '/' : null;
  };
  const values = [];
  for (let start = 0; start < spans.length; start += 1) {
    let value = spans[start].value;
    let end = start;
    let separator = separatorAfter(end);
    values.push({ value, continues: separator !== null, start });
    while (separator !== null) {
      end += 1;
      value = `${value}${separator}${spans[end].value}`.replace(/\/{2,}/g, '/');
      separator = separatorAfter(end);
      values.push({ value, continues: separator !== null, start });
    }
  }
  return values;
}

/**
 * 리터럴 하나가 가리키는 저장소 경로(없으면 null). `directory` 는 상대 경로의 기준이다 — 시험은 모듈 디렉터리(Gradle Test 의 작업
 * 디렉터리), Gradle 은 그 스크립트의 디렉터리. Spring 속성 기본값(${이름:기본값})은 기본값을 본다. '/' 없는 이름은 `bareFiles` 면 최상위
 * 파일, `bareDirectories` 면 최상위 디렉터리를 가리키는 것으로 센다.
 */
function rootPathOf(value, directory, topLevel, { bareFiles = true, bareDirectories = false } = {}) {
  const fallback = /^\$\{[^:}]+:([^}]+)\}$/.exec(value.trim())?.[1];
  const text = (fallback ?? value).trim().replaceAll('\\', '/').replace(/[*$].*$/s, '').replace(/^\.\//, '').replace(/\/+$/, '');
  if (!text || /[\s"'`<>|?:]/.test(text)) return null;
  if (text.startsWith('../')) {
    const resolved = path.posix.normalize(path.posix.join(directory, text));
    return resolved === '.' || resolved.startsWith('..') ? null : resolved;
  }
  const [first] = text.split('/');
  if (text.includes('/')) return topLevel.directories.has(first) ? text : null;
  if (bareFiles && topLevel.files.has(text)) return text;
  return bareDirectories && topLevel.directories.has(text) ? text : null;
}

/** 워크플로 잡 하나에서 실행하는 명령 줄(run 의 한 줄·여러 줄 블록)과 쓰는 액션(uses). 주석은 버린다. */
function workflowCommands(workflow, job) {
  const lines = workflow.replace(/\r\n/g, '\n').split('\n');
  const start = lines.indexOf(`  ${job}:`);
  assert.ok(start >= 0, `PIT job ${job} is missing from ci.yml`);
  const commands = [];
  for (let index = start + 1; index < lines.length && !/^ {2}\S/.test(lines[index]); index += 1) {
    const step = /^(\s+)(?:- )?(run|uses):\s?(.*)$/.exec(lines[index]);
    if (!step) continue;
    commands.push(step[3]);
    if (step[2] !== 'run' || !/^[|>][-+]?\s*$/.test(step[3])) continue;
    for (let body = index + 1; body < lines.length && (lines[body].trim() === '' || /^\s*/.exec(lines[body])[0].length > step[1].length); body += 1) {
      commands.push(lines[body]);
    }
  }
  return commands.map(command => command.replace(/(^|\s)#.*$/, ''));
}

/** PIT 가 읽을 수 있는 저장소 경로와 그 축. `files`·`read` 를 바꿔 끼워 합성 저장소로도 판정한다. */
function pitInputEvidence({ files, read }) {
  const topLevel = { directories: new Set(), files: new Set() };
  for (const file of files) {
    const [first, ...rest] = file.split('/');
    (rest.length ? topLevel.directories : topLevel.files).add(first);
  }
  const fileSet = new Set(files);
  const sorted = [...fileSet].sort();
  const coveredCache = new Map();
  const covered = target => {
    if (!coveredCache.has(target)) {
      const found = fileSet.has(target) ? [target] : [];
      const prefix = `${target}/`;
      let low = 0;
      let high = sorted.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (sorted[middle] < prefix) low = middle + 1; else high = middle;
      }
      for (let index = low; index < sorted.length && sorted[index].startsWith(prefix); index += 1) found.push(sorted[index]);
      coveredCache.set(target, found);
    }
    return coveredCache.get(target);
  };
  const reads = new Map();
  const note = (target, axes, reader) => {
    if (!target) return;
    for (const file of covered(target)) {
      if (!reads.has(file)) reads.set(file, new Map());
      for (const axis of axes) {
        if (!reads.get(file).has(axis)) reads.get(file).set(axis, new Set());
        reads.get(file).get(axis).add(reader);
      }
    }
  };
  for (const file of files) {
    const reader = PIT_READERS.find(entry => entry.pattern.test(file));
    if (!reader) continue;
    const source = read(file);
    if (reader.gradle) {
      const directory = path.posix.dirname(file) === '.' ? '' : path.posix.dirname(file);
      const literals = gradleLiterals(source);
      for (const { value, continues, start } of joinedLiterals(literals)) {
        if (continues) continue;
        const single = !value.includes('/') && value === literals[start].value;
        const { context } = literals[start];
        note(rootPathOf(value, directory, topLevel, { bareFiles: !single || GRADLE_ROOT_CALL.test(context), bareDirectories: !single || GRADLE_DIRECTORY_CALL.test(context) }),
          reader.axes, file);
      }
    } else {
      const moduleDirectory = file.split('/')[0];
      const { spans } = javaLiteralSpans(source);
      for (const { value, continues } of joinedLiterals(spans)) {
        if (!continues) note(rootPathOf(value, moduleDirectory, topLevel), reader.axes, file);
      }
    }
  }
  const workflow = read('.github/workflows/ci.yml');
  for (const job of PIT_JOBS) {
    for (const command of workflowCommands(workflow, job)) {
      for (const word of command.split(/[\s;&|()]+/)) note(rootPathOf(word, '', topLevel), PIT_AXES, `.github/workflows/ci.yml#${job}`);
    }
  }
  return reads;
}

/** PIT 가 읽는데 분류기가 그 PIT 를 고르지 않는 미분류 경로. */
function pitInputMismatches({ files, read }) {
  const problems = [];
  for (const [file, axes] of pitInputEvidence({ files, read })) {
    const result = classifyChangedFiles([file], { readSource: () => null });
    if (result.unknownFiles.length === 0) continue;
    for (const [axis, readers] of axes) {
      if (!result[axis]) problems.push(`${file}: ${axis} 를 골라야 한다(읽는 소스: ${[...readers].sort().slice(0, 3).join(', ')})`);
    }
  }
  return problems.sort();
}

test('every unclassified path PIT can read selects that PIT run', () => {
  assert.deepEqual(pitInputMismatches({ files: repositoryFiles, read: readRepository }), []);
});

test('the PIT input census is not vacuous: it sees the Gradle ledger read, the migration catalog, the wrapper and the aggregator', () => {
  const reads = pitInputEvidence({ files: repositoryFiles, read: readRepository });
  const axesOf = file => [...(reads.get(file)?.keys() ?? [])].sort();
  assert.deepEqual(axesOf('config/governance/vendor-test-ledger.json'), ['mutation', 'mutationMigrationTool'], 'api-server/build.gradle');
  assert.ok(axesOf('db_columns.json').includes('mutationMigrationTool'), 'MappingValidator default catalog');
  assert.deepEqual(axesOf('gradlew'), ['mutation', 'mutationMigrationTool'], 'the PIT jobs run ./gradlew');
  assert.deepEqual(axesOf('scripts/aggregate-required-check.mjs'), ['mutation', 'mutationMigrationTool'], 'the PIT aggregator runs it');
  const readers = repositoryFiles.filter(file => PIT_READERS.some(entry => entry.pattern.test(file)));
  // 2026-11-19 실측: Gradle 스크립트 6·세 온라인 모듈 Java 1,600 이상·migration-tool Java 500 이상.
  assert.ok(readers.filter(file => file.endsWith('.gradle')).length >= 6, 'Gradle scripts are no longer enumerated');
  assert.ok(readers.filter(file => file.startsWith('migration-tool/')).length >= 300, 'migration-tool sources are no longer enumerated');
  assert.ok(readers.filter(file => /^(?:foundation|business-core|business-app)\//.test(file)).length >= 1000, 'online module sources are no longer enumerated');
});

test('the classifier and every module it imports select PIT, so a change to the selection itself runs PIT', () => {
  // 분류기는 자기 입력의 변경을 좁게 분류하지 않는다 — PIT 를 고르는 코드가 바뀌면 그 PR 에서 PIT 가 실제로 돌아야 한다.
  const seen = new Set();
  const queue = ['scripts/ci-change-scope.mjs'];
  while (queue.length > 0) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const { specifier } of parseModuleReferences(readRepository(file), file).references) {
      if (/^\.\.?\//.test(specifier)) queue.push(path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier)));
    }
  }
  assert.ok(seen.size >= 3, [...seen].join(', '));
  for (const file of seen) {
    const result = classifyChangedFiles([file], { readSource: () => null });
    assert.deepEqual([result.mutation, result.mutationMigrationTool], [true, true], file);
  }
});

test('a PIT module test or Gradle script that starts reading an unclassified path makes the census red', () => {
  const appBuild = readRepository('business-app/build.gradle');
  const sources = {
    'business-app/src/test/java/nuri/business/service/board/SyntheticPitRootReaderTest.java':
      'class SyntheticPitRootReaderTest { String fixture = Files.readString(Path.of("..", "docs", "pit-synthetic-fixture.json")); }',
    'docs/pit-synthetic-fixture.json': '{}',
    'migration-tool/src/test/java/nuri/migration/SyntheticRootLedgerTest.java':
      'class SyntheticRootLedgerTest { Path ledger = Path.of("../config/governance/pit-synthetic-ledger.json"); }',
    'config/governance/pit-synthetic-ledger.json': '{}',
    'build.gradle': `${readRepository('build.gradle')}\ndef syntheticPitInput = rootProject.file('config/pit-synthetic-build-input.json')\n`,
    'config/pit-synthetic-build-input.json': '{}',
    // 독립 검토(2026-11-19)의 두 꼴: 루트 디렉터리를 시험 리소스로 복사하는 Gradle 연쇄와, 문자열 덧셈으로 나눈 파일 이름.
    'business-app/build.gradle': `${appBuild}\nprocessTestResources { from(rootProject.layout.projectDirectory.dir('config').dir('pit-synthetic-fixtures')) }\n`,
    'config/pit-synthetic-fixtures/board.json': '{}',
    'business-app/src/test/java/nuri/business/service/board/SyntheticPitSplitNameTest.java':
      'class SyntheticPitSplitNameTest { Path fixture = Path.of("..", "config", "pit-synthetic-split", "bo" + "ard.json"); }',
    'config/pit-synthetic-split/board.json': '{}',
  };
  const files = [...new Set([...repositoryFiles, ...Object.keys(sources)])];
  const problems = pitInputMismatches({ files, read: file => sources[file] ?? readRepository(file) });
  assert.deepEqual(problems.map(problem => problem.replace(/\(읽는 소스: .*\)$/, '')), [
    'config/governance/pit-synthetic-ledger.json: mutationMigrationTool 를 골라야 한다',
    'config/pit-synthetic-build-input.json: mutationMigrationTool 를 골라야 한다',
    'config/pit-synthetic-build-input.json: mutation 를 골라야 한다',
    'config/pit-synthetic-fixtures/board.json: mutationMigrationTool 를 골라야 한다',
    'config/pit-synthetic-fixtures/board.json: mutation 를 골라야 한다',
    'config/pit-synthetic-split/board.json: mutation 를 골라야 한다',
    'docs/pit-synthetic-fixture.json: mutation 를 골라야 한다',
  ].sort());
  // 주석 속 경로와 Java 에서 홀로 쓴 최상위 디렉터리 이름은 읽기가 아니다.
  const quiet = {
    'business-app/src/test/java/nuri/business/service/board/SyntheticPitQuietTest.java':
      'class SyntheticPitQuietTest { /* docs/pit-synthetic-fixture.json 을 언급만 한다 */ String word = "test"; String user = "docs"; }',
    'docs/pit-synthetic-fixture.json': '{}',
  };
  assert.deepEqual(pitInputMismatches({ files: [...new Set([...repositoryFiles, ...Object.keys(quiet)])], read: file => quiet[file] ?? readRepository(file) }), []);
});

function composerTriggerMisses(paths, classify = (file) => classifyChangedFiles([file], { event: 'pull_request' })) {
  return paths.filter((file) => !classify(file).composerContracts);
}

test('every composer-group operational contract and its transitive local imports select composerContracts on pull_request', () => {
  const isFile = (relPath) => {
    try { return statSync(path.join(repoRoot, relPath)).isFile(); } catch { return false; }
  };
  const { composer } = partitionOperationalContracts(repoRoot);
  const visited = new Set();
  const queue = [...composer];
  while (queue.length > 0) {
    const file = queue.shift();
    if (visited.has(file) || !isFile(file)) continue;
    visited.add(file);
    const source = readRepository(file);
    for (const ref of parseModuleReferences(source, file).references) {
      if (!ref.specifier.startsWith('.')) continue;
      const resolved = path.relative(repoRoot, path.resolve(repoRoot, path.dirname(file), ref.specifier)).replaceAll('\\', '/');
      if (isFile(resolved)) queue.push(resolved);
    }
  }

  assert.ok(visited.size >= 150, `composer transitive closure is unexpectedly small: ${visited.size}`);
  assert.deepEqual(composerTriggerMisses([...visited].sort()), []);

  const composerToolFiles = repositoryFiles.filter((file) => [
    'config/modules/',
    'config/project-composer-menus.json',
    'scripts/composer-modules',
    'scripts/project-composer',
    'scripts/reusable-',
    'scripts/verify-project-composer',
    'scripts/verify-reusable-',
    'tools/project-composer/',
  ].some((prefix) => (prefix.endsWith('/') || prefix.endsWith('-') ? file.startsWith(prefix) : file === prefix)));
  assert.ok(composerToolFiles.length >= 20, `composer tool file set is unexpectedly small: ${composerToolFiles.length}`);
  assert.deepEqual(composerTriggerMisses(composerToolFiles), []);

  // H5 Red 증명: 일반 문서·스캐폴더는 :core 에 있어야 하며 composer 트리거로 덮이지 않는 경로를 넣으면 누락이 즉시 드러난다.
  assert.deepEqual(
    composerTriggerMisses(['docs/03-guides/e2e-test-guide.md', 'scripts/generate-domain.ps1']),
    ['docs/03-guides/e2e-test-guide.md', 'scripts/generate-domain.ps1'],
  );
  // 또한 기존 composer test 가 읽는 파일에서 트리거를 뺀 가상 분류기도 즉시 붉다.
  const narrowed = composerTriggerMisses(
    ['scripts/reusable-source-gates.mjs', 'frontend/scripts/ui-quality-baseline-core.mjs'],
    () => ({ composerContracts: false }),
  );
  assert.deepEqual(narrowed, ['scripts/reusable-source-gates.mjs', 'frontend/scripts/ui-quality-baseline-core.mjs']);
});

function requirementsTriggerMisses(paths, classify = (file) => classifyChangedFiles([file], { event: 'pull_request' })) {
  return paths.filter((file) => !classify(file).requirementsContracts);
}

test('every requirements-group operational contract, its transitive local imports, and snapshot/token inputs select requirementsContracts on pull_request', () => {
  const isFile = (relPath) => {
    try { return statSync(path.join(repoRoot, relPath)).isFile(); } catch { return false; }
  };
  const { requirements } = partitionOperationalContracts(repoRoot);
  const visited = new Set();
  const queue = [...requirements];
  while (queue.length > 0) {
    const file = queue.shift();
    if (visited.has(file) || !isFile(file)) continue;
    visited.add(file);
    const source = readRepository(file);
    for (const ref of parseModuleReferences(source, file).references) {
      if (!ref.specifier.startsWith('.')) continue;
      const resolved = path.relative(repoRoot, path.resolve(repoRoot, path.dirname(file), ref.specifier)).replaceAll('\\', '/');
      if (isFile(resolved)) queue.push(resolved);
    }
  }

  assert.ok(visited.size >= 50, `requirements transitive closure is unexpectedly small: ${visited.size}`);
  assert.deepEqual(requirementsTriggerMisses([...visited].sort()), []);

  const requirementsRuntimeInputs = [
    ...repositoryFiles.filter((file) => file.startsWith('tools/requirements-workspace/') || file.startsWith('scripts/export-deliverables')),
    'frontend/scripts/prototype-token-kit.mjs',
    'frontend/src/styles/themes/premium.css',
    'frontend/src/styles/themes/krds-aligned.css',
    'frontend/src/app/globals.css',
    'frontend/src/types/generated-screen-registry.ts',
    'frontend/package.json',
    'frontend/pnpm-lock.yaml',
    'api-docs.json',
    'db_columns.json',
    'config/modules/core.json',
    'config/governance/permission-catalog.json',
    'config/governance/authorization-policies.json',
    'config/governance/gates.json',
    'config/ui-route-capabilities.json',
  ];
  assert.deepEqual(requirementsTriggerMisses(requirementsRuntimeInputs), []);

  // H5 Red 증명: 무관한 문서는 requirements 트리거로 덮이지 않으며, 가상 분류기가 의존 입력을 누락하면 즉시 드러난다.
  assert.deepEqual(
    requirementsTriggerMisses(['docs/03-guides/e2e-test-guide.md', 'tools/migration-workspace/server.mjs']),
    ['docs/03-guides/e2e-test-guide.md', 'tools/migration-workspace/server.mjs'],
  );
  const narrowed = requirementsTriggerMisses(
    ['scripts/export-deliverables-workspace.mjs', 'frontend/scripts/prototype-token-kit.mjs'],
    () => ({ requirementsContracts: false }),
  );
  assert.deepEqual(narrowed, ['scripts/export-deliverables-workspace.mjs', 'frontend/scripts/prototype-token-kit.mjs']);
});
