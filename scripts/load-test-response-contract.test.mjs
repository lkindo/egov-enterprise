import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { hasDashboardResponse, hasPageResponse, verifySettledDashboard } from '../test/load-tests/response-contracts.mjs';

const runner = fs.readFileSync('scripts/run-load-test.ps1', 'utf8');
const installer = fs.readFileSync('scripts/install-k6.ps1', 'utf8');
const scenario = fs.readFileSync('test/load-tests/scenarios/load-levels.js', 'utf8');
const workflow = fs.readFileSync('.github/workflows/load-test.yml', 'utf8').replaceAll('\r\n', '\n');
const scenarioSources = fs.readdirSync('test/load-tests/scenarios')
  .filter((name) => name.endsWith('.js'))
  .map((name) => fs.readFileSync(`test/load-tests/scenarios/${name}`, 'utf8'))
  .join('\n');

const page = { success: true, data: { list: [], total: 0, page: 1, size: 10, totalPage: 0 } };

test('dashboard load checks compare both widgets with the known board pages', () => {
  const references = {
    task: { boardId: 'task', total: 0, ids: [] },
    notice: { boardId: 'notice', total: 1, ids: [10] },
  };
  const data = {
    taskList: [], taskListTotal: 0, taskListUnavailable: false,
    notiList: [{ bbsId: 'notice', pstSn: 10 }], notiListTotal: 1, notiListUnavailable: false,
  };
  const matches = (overrides, growing = false) =>
    hasDashboardResponse(JSON.stringify({ success: true, data: { ...data, ...overrides } }), references, growing);
  assert.equal(matches({}), true);
  for (const invalid of [
    { taskListTotal: null }, { taskListUnavailable: true }, { taskListUnavailable: undefined },
    { notiList: [], notiListTotal: 0 }, { notiList: [] }, { notiListTotal: 2 },
    { notiList: [{ bbsId: 'task', pstSn: 10 }] }, { notiList: [{ bbsId: 'notice', pstSn: 12 }] },
  ]) assert.equal(matches(invalid), false);
  assert.equal(hasDashboardResponse('{"success":false}', references), false);
  assert.equal(hasDashboardResponse('invalid JSON', references), false);
  // More than five visible notices can displace the setup post; the task board stays constant.
  const shifted = { notiListTotal: 6, notiList: [15, 14, 13, 12, 11].map(pstSn => ({ bbsId: 'notice', pstSn })) };
  assert.equal(matches(shifted, true), true);
  assert.equal(matches(shifted), false);
  assert.equal(matches({ ...shifted, taskListTotal: 1 }, true), false);
  assert.equal(matches({ ...shifted, notiList: [shifted.notiList[0], shifted.notiList[0]] }, true), false);
  const full = { ...references, notice: { boardId: 'notice', total: 12, ids: [15, 14, 13, 12, 11] } };
  const withNewNotice = (ids) => hasDashboardResponse(JSON.stringify({ success: true, data: {
    ...data, notiListTotal: 13, notiList: ids.map(pstSn => ({ bbsId: 'notice', pstSn })),
  } }), full, true);
  assert.equal(withNewNotice([16, 15, 14, 13, 12]), true);
  assert.equal(withNewNotice([16, 15]), false);
  assert.equal(withNewNotice([20, 19, 18, 17, 16]), false);
  // An unseeded external board can receive its first post between the page and count queries.
  const emptyNotice = { ...references, notice: { boardId: 'notice', total: 0, ids: [] } };
  const firstInsert = JSON.stringify({ success: true, data: { ...data, notiList: [], notiListTotal: 1 } });
  assert.equal(hasDashboardResponse(firstInsert, emptyNotice, true), true);
  assert.equal(hasDashboardResponse(firstInsert, emptyNotice), false);
  const staleAfterGrowth = JSON.stringify({ success: true, data: { ...data, notiListTotal: 6 } });
  assert.equal(hasDashboardResponse(staleAfterGrowth, references, true), true);
  assert.equal(hasDashboardResponse(staleAfterGrowth, references, true, 6), false);
  assert.equal(hasDashboardResponse(JSON.stringify({ success: true, data: { ...data, ...shifted } }), references, true, 6), true);
  assert.equal(withNewNotice([15, 14, 13, 12, 11]), true); // all five are pinned
});

test('teardown retries only when reference pages moved, and limits the attempts', () => {
  const ids = (n) => Array.from({ length: Math.min(5, n) }, (_, i) => n - i);
  const refs = (n) => ({ task: { boardId: 'task', total: 0, ids: [] }, notice: { boardId: 'notice', total: n, ids: ids(n) } });
  const dashboard = (n) => JSON.stringify({ success: true, data: {
    taskList: [], taskListTotal: 0, taskListUnavailable: false,
    notiList: ids(n).map(pstSn => ({ bbsId: 'notice', pstSn })), notiListTotal: n, notiListUnavailable: false,
  } });
  const verify = (pages, responses) => verifySettledDashboard(() => pages.shift(), () => responses.shift());
  verify([refs(1), refs(2)], [dashboard(2), dashboard(2)]);
  const fixed = [dashboard(3), dashboard(1)];
  assert.throws(() => verify([refs(1), refs(1)], fixed), /reference boards/);
  assert.equal(fixed.length, 1);
  const moving = [dashboard(8), dashboard(8), dashboard(8), dashboard(4)];
  assert.throws(() => verify([1, 2, 3, 4].map(refs), moving), /reference boards/);
  assert.equal(moving.length, 1);
});

test('current PageResponse accepts empty and populated result pages', () => {
  assert.equal(hasPageResponse(JSON.stringify(page)), true);
  assert.equal(hasPageResponse(JSON.stringify({ ...page, data: { ...page.data, list: [{ userId: 'synthetic' }], total: 1, totalPage: 1 } })), true);
});

test('HTTP 200 alone cannot make malformed, legacy or unsuccessful payloads pass', () => {
  for (const invalid of ['', '<html>error</html>', 'null', '{}',
    JSON.stringify({ ...page, success: false }),
    JSON.stringify({ result: { content: [], page: 1, size: 10, totalElements: 0 } }),
    JSON.stringify({ ...page, data: { ...page.data, page: 0 } }),
    JSON.stringify({ ...page, data: { ...page.data, total: '0' } }),
    JSON.stringify({ ...page, data: { ...page.data, list: null } }),
  ]) assert.equal(hasPageResponse(invalid), false);
});

// [2026-09-14] checks rate==1 은 정확성 실패를 1건도 허용하지 않는 판정이다. 여기에 요청별 지연을 섞으면
// 공유 러너의 느린 요청 몇 건이 실행 전체를 실패로 만든다(오류율 0%·p95 236ms 실행이 실제로 실패했다).
// 지연은 태그별 http_req_duration 분포 임계로만 판정하고, 태그를 단 요청마다 임계가 있어야 한다.
test('scenarios that require every check keep latency out of check() and gate it by tagged p95 thresholds', () => {
  const dir = 'test/load-tests/scenarios';
  const strict = fs.readdirSync(dir).filter((file) => file.endsWith('.js'))
    .map((file) => ({ file, source: fs.readFileSync(`${dir}/${file}`, 'utf8') }))
    .filter(({ source }) => /checks:\s*\['rate==1'\]/.test(source));
  assert.ok(strict.length >= 3, `rate==1 scenarios disappeared: ${strict.map(({ file }) => file)}`);
  for (const { file, source } of strict) {
    assert.doesNotMatch(source, /timings\.duration/, `${file} puts per-request latency inside a rate==1 check`);
    const tagged = [...source.matchAll(/tags:\s*\{\s*endpoint:\s*'([^']+)'\s*\}/g)].map((match) => match[1]);
    for (const endpoint of tagged) {
      assert.match(source, new RegExp(`'http_req_duration\\{endpoint:${endpoint}\\}':\\s*\\['p\\(95\\)<\\d+'\\]`),
        `${file} tags ${endpoint} requests without a p95 threshold`);
    }
  }
  const levels = strict.find(({ file }) => file === 'load-levels.js');
  assert.ok(levels, 'the weekly load-levels scenario must stay a rate==1 scenario');
  assert.match(levels.source, /check\(response,\s*\{[^}]*hasDashboardResponse\(r\.body, references, true, observedNoticeTotal\)/);
  assert.deepEqual(
    [...levels.source.matchAll(/tags:\s*\{\s*endpoint:\s*'([^']+)'\s*\}/g)].map((match) => match[1]).sort(),
    ['create-post', 'dashboard', 'login', 'users-list'],
  );
});

test('both load entry points make check failures fail the run and consume the actual response contract', () => {
  for (const file of ['users-list-test.js', 'load-levels.js', 'mixed-workload.js']) {
    const source = fs.readFileSync(`test/load-tests/scenarios/${file}`, 'utf8');
    assert.match(source, /checks:\s*\['rate==1'\]/);
    assert.match(source, /hasPageResponse\(r\.body\)/);
    assert.doesNotMatch(source, /body\.result/);
  }
});

// [2026-10-07] 주간 부하 워크플로는 시크릿을 환경변수로 실은 채 k6 를 실행하고, k6 는 시스템 환경변수를 __ENV 로
// 넘긴다. 그래서 원격 모듈은 내용이 바뀔 수 없는 주소로만 가져온다 — jslib 은 버전 경로, GitHub raw 는 40자리 커밋.
// 종전에는 k6-reporter 를 `main` 브랜치에서 가져와, 그 저장소의 다음 커밋이 검토 없이 시크릿 옆에서 실행됐다.
test('load-test sources import remote modules only from immutable, version-pinned URLs', () => {
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) { if (entry.name !== 'results' && entry.name !== 'node_modules') walk(path); }
      else if (/\.(m?js)$/.test(entry.name)) files.push(path);
    }
  };
  walk('test/load-tests');
  const remote = files.flatMap((file) => [...fs.readFileSync(file, 'utf8').matchAll(/\bfrom\s+['"](https?:\/\/[^'"]+)['"]/g)]
    .map((match) => ({ file, url: match[1] })));
  assert.ok(remote.length >= 2, 'remote imports disappeared — re-check this contract');
  const pinned = (url) => /^https:\/\/jslib\.k6\.io\/[\w-]+\/\d+\.\d+\.\d+\//.test(url)
    || /^https:\/\/raw\.githubusercontent\.com\/[\w.-]+\/[\w.-]+\/[0-9a-f]{40}\//.test(url);
  for (const { file, url } of remote) assert.ok(pinned(url), `${file} imports a mutable remote module: ${url}`);
});

test('PowerShell load-test entry points select scenarios through the script environment contract', () => {
  assert.match(runner, /-e\s+"K6_SCENARIO=\$scenario"/);
  assert.match(installer, /k6 run -e K6_SCENARIO=users-100/);
  assert.doesNotMatch(`${runner}\n${installer}\n${scenarioSources}`, /--scenario\b/);
});

test('the k6 scenario script rejects an unknown selection instead of widening it', () => {
  assert.match(scenario, /const name = __ENV\.K6_SCENARIO/);
  assert.match(scenario, /if \(!picked\)[\s\S]*?throw new Error/);
  assert.match(scenario, /return \{ \[name\]: picked \}/);
});

test('weekly load uploads the generated summary on threshold failure and keeps setup data out of all reports', () => {
  const upload = workflow.split(/\n\s*- name: /).find(step => step.startsWith('Upload Test Results\n'));
  assert.ok(upload?.includes('if: always()'));
  assert.match(upload, /^\s*test\/load-tests\/results\/summary-\*\.json\s*$/m);

  const start = scenario.indexOf('export function handleSummary(');
  assert.notEqual(start, -1);
  const handler = scenario.slice(start + 'export '.length);
  const measurements = { root_group: {}, options: {}, state: {}, metrics: { checks: { values: { rate: 0.9 } } } };
  const reports = runInNewContext(handler + '\nhandleSummary(input)', {
    __ENV: { K6_SCENARIO: 'users-100' },
    input: { ...measurements, setup_data: { token: 'synthetic-test-marker' } },
    createHtmlReport: data => JSON.stringify(data),
    textSummary: data => JSON.stringify(data),
  }, { timeout: 1000 });
  const files = Object.keys(reports);
  const json = files.find(name => name.endsWith('.json'));
  const html = files.find(name => name.endsWith('.html'));
  assert.ok(json && html);
  assert.ok(upload.split('\n').some(line => path.posix.matchesGlob(json, line.trim())));
  for (const name of [json, html, 'stdout']) assert.deepEqual(JSON.parse(reports[name]), measurements);
});

test('only an explicitly selected local fixture seeds empty reference boards', () => {
  assert.ok(scenario.includes("const seedEmpty = loopback && __ENV.LOAD_TEST_SEED_EMPTY_BOARDS === 'true'"));
  assert.ok(scenario.includes('const references = readDashboardReferences(token, seedEmpty)'));
  assert.ok(workflow.includes("LOAD_TEST_SEED_EMPTY_BOARDS: ${{ secrets.LOAD_TEST_BASE_URL && 'false' || 'true' }}"));
});

test('board writes forward the CSRF cookie from the setup session as a request header', () => {
  const start = scenario.indexOf('function createLoadPost(');
  const end = scenario.indexOf('function runPostCreateTest(', start);
  assert.ok(start >= 0 && end > start);
  const url = 'http://localhost/api/v1/boards/posts';
  for (const csrf of [undefined, 'synthetic-csrf']) {
    const response = runInNewContext(scenario.slice(start, end) + "\ncreateLoadPost('session', 'notice')", {
      Config: { BASE_URL: 'http://localhost', API_PREFIX: '/api/v1', getAuthHeaders: () => ({ Authorization: 'synthetic' }) },
      http: {
        cookieJar: () => ({ cookiesForURL: target => {
          assert.equal(target, url);
          return csrf ? { 'XSRF-TOKEN': [csrf] } : {};
        } }),
        post: (_url, _body, params) => params,
      },
    }, { timeout: 1000 });
    assert.equal(response.headers['X-XSRF-TOKEN'], csrf);
    assert.equal(response.headers.Authorization, 'synthetic');
  }
});

test('multi-account pool, edge-bff and realistic rate-limit scenarios satisfy workflow contracts', () => {
  const configSrc = fs.readFileSync('test/load-tests/config.js', 'utf8');
  assert.match(configSrc, /export function parseTestAccounts\(/);
  assert.match(configSrc, /export function getTestAccount\(/);
  const start = configSrc.indexOf('export function parseTestAccounts(');
  const end = configSrc.indexOf('const DEFAULT_USERNAME', start);
  const pool = JSON.parse(runInNewContext(configSrc.slice(start + 'export '.length, end) + '\nJSON.stringify(parseTestAccounts("a:1, b:2:x, broken", "fallback", "pw"))'));
  assert.deepEqual(pool, [{ username: 'a', password: '1' }, { username: 'b', password: '2:x' }]);

  const edgeSrc = fs.readFileSync('test/load-tests/scenarios/edge-bff-load.js', 'utf8');
  const realisticSrc = fs.readFileSync('test/load-tests/scenarios/rate-limit-realistic.js', 'utf8');
  for (const src of [edgeSrc, realisticSrc]) {
    assert.match(src, /checks:\s*\['rate==1'\]/);
    assert.match(src, /export function handleSummary\(\{ root_group, options, state, metrics \}\)/);
  }
  assert.match(edgeSrc, /\/api\/auth\/login/);
  assert.match(realisticSrc, /rate_limit_429_hits/);
  assert.match(workflow, /rate_limit_mode:/);
  assert.match(workflow, /target_path:/);
  assert.doesNotMatch(workflow, /K6_CLOUD_TOKEN/);
});

test('login load accounts are always separated from the setup session account', () => {
  const configSrc = fs.readFileSync('test/load-tests/config.js', 'utf8');
  assert.match(configSrc, /export function resolveLoginAccounts\(/);
  assert.match(configSrc, /export function getLoginTestAccount\(/);
  const start = configSrc.indexOf('export function resolveLoginAccounts(');
  const end = configSrc.indexOf('export const TEST_ACCOUNTS', start);
  const slice = configSrc.slice(start, end).replace('export function ', 'function ');
  const run = (expr) => JSON.parse(runInNewContext(`${slice}\nJSON.stringify(${expr})`, {}, { timeout: 1000 }));
  assert.deepEqual(
    run('resolveLoginAccounts("webmaster:1,k6_1:pw1,k6_1:dup,k6_2:pw2", "", "webmaster", "TEST1", "1")'),
    [{ username: 'k6_1', password: 'pw1' }, { username: 'k6_2', password: 'pw2' }],
  );
  assert.deepEqual(
    run('resolveLoginAccounts("", "webmaster:1,pool_1:pw", "webmaster", "TEST1", "1")'),
    [{ username: 'pool_1', password: 'pw' }],
  );
  assert.deepEqual(
    run('resolveLoginAccounts("", "", "webmaster", "TEST1", "1")'),
    [{ username: 'TEST1', password: '1' }],
  );
  assert.deepEqual(
    run('resolveLoginAccounts("", "", "webmaster", "", "")'),
    [],
  );
  assert.deepEqual(
    run('resolveLoginAccounts("webmaster:1", "webmaster:1", "webmaster", "webmaster", "1")'),
    [],
  );
  assert.match(configSrc, /LOOPBACK_TARGET\s*=\s*\/\^https\?:\\\/\\\//);
  assert.match(configSrc, /LOOPBACK_TARGET \? 'TEST1' : ''/);
  assert.match(scenario, /getLoginTestAccount\(__VU\)/);
  assert.doesNotMatch(scenario, /function runLoginTest\(\)[\s\S]*?getTestAccount\(__VU\)/);
  assert.match(scenario, /function runLoginTest\(\)[\s\S]*?jar:\s*new http\.CookieJar\(\)/);
  assert.match(scenario, /LOGIN_TEST_ACCOUNTS\.length === 0 \|\| LOGIN_TEST_ACCOUNTS\.some/);
});

test('weekly load workflow records and checks JFR pinning events and provisions distinct login accounts', () => {
  assert.match(workflow, /LOAD_TEST_LOGIN_ACCOUNTS:\s*\$\{\{\s*secrets\.LOAD_TEST_LOGIN_ACCOUNTS\s*\}\}/);
  assert.match(workflow, /-XX:FlightRecorderOptions=repository=\/tmp\/pinning,preserve-repository=true -XX:StartFlightRecording=settings=none,\+jdk\.VirtualThreadPinned#enabled=true,\+jdk\.VirtualThreadPinned#threshold=0ms,/);
  assert.match(workflow, /docker compose exec -T api sh -c.*StartFlightRecording[\s\S]*?docker compose stop .* api\s+docker cp "\$api:\/tmp\/pinning"[\s\S]*?jfr assemble [^\n]*\n[\s\S]*?jfr summary .*jdk\.VirtualThreadPinned[\s\S]*?exit 1/);
  assert.match(workflow, /k6login/);
  assert.match(workflow, /FROM tb_user_info WHERE esntl_id = 'USRCNFRM_00000000002'/);
  assert.match(workflow, /ON CONFLICT \(esntl_id\) DO NOTHING RETURNING esntl_id/);
  assert.match(workflow, /virtual thread pinning was not observed/);
  assert.doesNotMatch(workflow, /\{bcrypt\}/);

  // YAML 블록에서 꺼낸 run 스크립트를 bash -n 으로 파싱해 heredoc 들여쓰기 등 구문 오류를 막는다.
  const extractRun = (stepName) => {
    const start = workflow.indexOf(`- name: ${stepName}\n`);
    assert.notEqual(start, -1, `missing step: ${stepName}`);
    const runStart = workflow.indexOf('        run: |\n', start);
    assert.notEqual(runStart, -1, `missing run block: ${stepName}`);
    const after = workflow.slice(runStart + '        run: |\n'.length);
    const lines = [];
    for (const line of after.split('\n')) {
      if (line === '' || line.startsWith('          ')) lines.push(line.slice(10));
      else break;
    }
    return lines.join('\n');
  };
  const bashBinary = process.platform === 'win32'
    ? ['C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Program Files\\Git\\usr\\bin\\bash.exe'].find((p) => fs.existsSync(p))
    : 'bash';
  for (const stepName of ['Start Backend (docker compose)', 'Run k6 Load Test', 'Report Virtual Thread Pinning', 'Summarize API pressure']) {
    const script = extractRun(stepName).replace(/\$\{\{[^}]*\}\}/g, 'stub');
    // Indented heredoc delimiters silently swallow the rest of the step in bash.
    for (const heredoc of script.matchAll(/<<-?['"]?([A-Za-z_][A-Za-z0-9_]*)['"]?/g)) {
      const marker = heredoc[1];
      assert.match(script, new RegExp(`^${marker}$`, 'm'), `${stepName} heredoc terminator '${marker}' must start at column 0`);
    }
    if (bashBinary) {
      const check = spawnSync(bashBinary, ['-n'], { input: script, encoding: 'utf8' });
      assert.equal(check.error, undefined, `bash failed to run for ${stepName}: ${check.error?.message}`);
      assert.equal(check.status, 0, `${stepName} bash syntax error:\n${check.stderr}`);
    }
  }
  // 외부 호스트(localhost.example.invalid 등)가 로컬 자동 계정 시드·로컬 로그 분석으로 오인되지 않는지 실제 조건으로 검증한다.
  const localGuardMatch = extractRun('Report Virtual Thread Pinning').match(/if \[ "\$\{LOAD_TEST_SEED_EMPTY_BOARDS:-false\}" != "true" \] \|\| ! (printf[^\n]+); then/);
  assert.ok(localGuardMatch, 'missing strict local-target guard in Report Virtual Thread Pinning');
  assert.equal((workflow.match(/\$\{LOAD_TEST_SEED_EMPTY_BOARDS:-false\}/g) ?? []).length, 3,
    'account seeding, pinning report and API pressure summary must share the same local-target guard');
  if (bashBinary) {
    const cases = [
      ['true', 'http://localhost:8080', true],
      ['true', 'http://127.0.0.1:8080', true],
      ['true', 'http://[::1]:8080', true],
      ['false', 'http://localhost:8080', false],
      ['true', 'http://localhost.example.invalid:8080', false],
      ['true', 'http://127.0.0.1.example.invalid', false],
      ['true', 'https://example.invalid', false],
    ];
    for (const [seedFlag, baseUrl, expectedLocal] of cases) {
      const probe = `if [ "\${LOAD_TEST_SEED_EMPTY_BOARDS:-false}" = "true" ] && ${localGuardMatch[1]}; then echo LOCAL; else echo EXTERNAL; fi`;
      const result = spawnSync(bashBinary, ['-c', probe], {
        env: { ...process.env, LOAD_TEST_SEED_EMPTY_BOARDS: seedFlag, BASE_URL: baseUrl },
        encoding: 'utf8',
      });
      assert.equal(result.status, 0, `${seedFlag}/${baseUrl}: ${result.stderr}`);
      assert.equal(result.stdout.trim(), expectedLocal ? 'LOCAL' : 'EXTERNAL', `target classification mismatch for ${seedFlag} ${baseUrl}`);
    }
  }
});
