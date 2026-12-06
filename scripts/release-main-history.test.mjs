import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  blockingCommits, commitRunVerdict, deployScope, lastDeployedSha, ruleChain, RULE_SOURCE, verifyReleaseHistory,
} from './release-main-history.mjs';

// 릴리스는 직전 발행 릴리스(또는 이 규칙이 들어온 커밋) 이후 main 커밋마다 빨간 채 남은 실행이 없어야 한다.

const run = overrides => ({ head_sha: 'x', event: 'push', head_branch: 'main', status: 'completed', conclusion: 'success', ...overrides });

test('a commit is verified by a successful main run; red, running and unjudged runs are told apart from a missing one', () => {
  assert.equal(commitRunVerdict([run({})]), 'verified');
  assert.equal(commitRunVerdict([run({ conclusion: 'failure' }), run({})]), 'verified', 'a later green run resolves the red one');
  assert.equal(commitRunVerdict([run({ conclusion: 'failure' })]), 'red');
  assert.equal(commitRunVerdict([run({ conclusion: 'timed_out' })]), 'red');
  assert.equal(commitRunVerdict([run({ conclusion: null, status: 'in_progress' })]), 'running');
  assert.equal(commitRunVerdict([run({ conclusion: 'cancelled' })]), 'unjudged');
  assert.equal(commitRunVerdict([run({ conclusion: 'startup_failure' })]), 'unjudged');
  assert.equal(commitRunVerdict([]), 'missing', 'no run (dropped push event)');
});

test('only a missing middle run is covered by the next full push; red, unjudged, running and unreadable commits block', () => {
  const verdicts = new Map([['a', 'verified'], ['b', 'missing'], ['c', 'red'], ['d', 'running'], ['e', null], ['f', 'unjudged'], ['g', 'verified']]);
  assert.deepEqual(blockingCommits(['a', 'b', 'c', 'd', 'e', 'f', 'g'], verdicts).map(item => item.sha), ['c', 'd', 'e', 'f']);
  assert.deepEqual(blockingCommits(['a', 'b'], new Map([['a', 'verified'], ['b', 'missing']])).map(item => item.sha), ['b'],
    'the tagged commit has no next push to cover it');
});

test('a successful manual full run covers every commit up to it — the way out of a red that a rerun cannot fix', () => {
  const verdicts = new Map([['red', 'red'], ['fix', 'verified'], ['later', 'unjudged'], ['tag', 'verified']]);
  const commits = ['red', 'fix', 'later', 'tag'];
  assert.deepEqual(blockingCommits(commits, verdicts).map(item => item.sha), ['red', 'later']);
  assert.deepEqual(blockingCommits(commits, verdicts, new Set(['fix'])).map(item => item.sha), ['later'],
    'a full run covers commits up to it, not after it');
  assert.deepEqual(blockingCommits(commits, verdicts, new Set(['later'])), []);
  assert.match(blockingCommits(['red', 'tag'], verdicts)[0].reason, /수동 실행\(전수\)/);
});

function repository(t) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'release-history-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = args => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 'release@example.test']);
  git(['config', 'user.name', 'release']);
  git(['config', 'commit.gpgsign', 'false']);
  const commit = (name, file = `${name}.txt`) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), name);
    git(['add', '--', file]);
    git(['commit', '-q', '-m', name]);
    return git(['rev-parse', 'HEAD']);
  };
  return { git, commit };
}

test('the chain starts at the commit that introduced the rule', (t) => {
  const { git, commit } = repository(t);
  commit('one');
  git(['tag', 'v1.0.0']);
  const rule = commit('rule', RULE_SOURCE);
  const tag = commit('tag');
  assert.deepEqual(ruleChain(tag, git), [rule, tag], 'history before the rule is not judged under it');
  assert.throws(() => ruleChain(git(['rev-parse', 'HEAD~2']), git), /release-main-history\.mjs/, 'a missing rule is an error');
});

/** Actions·Releases API 대역 — 호출을 센다. */
function api({ pushRuns = [], manualRuns = [], published = [] }) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    const parsed = new URL(url);
    if (parsed.pathname.includes('/releases/tags/')) {
      const tag = decodeURIComponent(parsed.pathname.split('/').at(-1));
      return published.includes(tag)
        ? { ok: true, json: async () => ({ tag_name: tag, draft: false }) }
        : { ok: false, status: 404, json: async () => ({}) };
    }
    const event = parsed.searchParams.get('event');
    const head = parsed.searchParams.get('head_sha');
    let runs = event === 'workflow_dispatch' ? manualRuns : pushRuns;
    if (head) runs = runs.filter(item => item.head_sha === head);
    return { ok: true, json: async () => ({ total_count: runs.length, workflow_runs: runs }) };
  };
  return { fetchImpl, calls };
}

const check = (git, tagSha, fetchImpl) => verifyReleaseHistory({ tagSha, repository: 'o/r', token: 't', fetchImpl, git });

test('only a published release on the first-parent chain shortens the range', async (t) => {
  const { git, commit } = repository(t);
  const rule = commit('rule', RULE_SOURCE);
  const red = commit('red');
  const failedTag = commit('failed-tag');
  git(['tag', 'v0.2.0']);
  const fix = commit('fix');
  const runs = [rule, failedTag, fix].map(sha => run({ head_sha: sha })).concat(run({ head_sha: red, conclusion: 'failure' }));

  // v0.2.0 의 verify 가 막혀 발행되지 않았다 — 그 뒤의 태그도 빨간 커밋을 넘겨서는 안 된다.
  let result = await check(git, fix, api({ pushRuns: runs }).fetchImpl);
  assert.deepEqual(result.commits, [rule, red, failedTag, fix]);
  assert.deepEqual(result.blocking.map(item => item.sha), [red]);

  // 발행된 릴리스라면 그 릴리스가 이미 앞을 검증했다.
  result = await check(git, fix, api({ pushRuns: runs, published: ['v0.2.0'] }).fetchImpl);
  assert.deepEqual(result.commits, [fix]);
  assert.deepEqual(result.blocking, []);
});

test('a tag outside the first-parent chain is not a previous release', async (t) => {
  const { git, commit } = repository(t);
  const rule = commit('rule', RULE_SOURCE);
  const red = commit('red');
  git(['switch', '-q', '-c', 'feature']);
  commit('feature-work');
  git(['tag', 'v0.3.0-rc1']);
  git(['switch', '-q', 'main']);
  git(['merge', '-q', '--no-ff', '-m', 'merge feature', 'feature']);
  const merged = git(['rev-parse', 'HEAD']);
  const tag = commit('tag');
  const runs = [rule, merged, tag].map(sha => run({ head_sha: sha })).concat(run({ head_sha: red, conclusion: 'failure' }));
  const result = await check(git, tag, api({ pushRuns: runs, published: ['v0.3.0-rc1'] }).fetchImpl);
  assert.deepEqual(result.commits, [rule, red, merged, tag]);
  assert.deepEqual(result.blocking.map(item => item.sha), [red]);
});

test('the check fixes a real defect with a later manual full run and reads runs in bulk', async (t) => {
  const { git, commit } = repository(t);
  const rule = commit('rule', RULE_SOURCE);
  const red = commit('red');
  const cancelled = commit('cancelled');
  const fix = commit('fix');
  const tag = commit('tag');
  const pushRuns = [
    run({ head_sha: rule }), run({ head_sha: red, conclusion: 'failure' }), run({ head_sha: cancelled, conclusion: 'cancelled' }),
    run({ head_sha: fix }), run({ head_sha: tag }),
  ];
  let traffic = api({ pushRuns });
  let result = await check(git, tag, traffic.fetchImpl);
  assert.deepEqual(result.blocking.map(item => item.sha), [red, cancelled]);
  assert.equal(traffic.calls.filter(url => url.includes('/actions/')).length, 2, 'one bulk read per event, not one per commit');

  traffic = api({ pushRuns, manualRuns: [run({ head_sha: fix, event: 'workflow_dispatch' })] });
  result = await check(git, tag, traffic.fetchImpl);
  assert.deepEqual(result.blocking, [], 'the manual full run at the fix covers the red and cancelled commits');
});

test('missing runs are asked one by one only when the bulk list is incomplete, and unreadable lookups block', async (t) => {
  const { git, commit } = repository(t);
  const rule = commit('rule', RULE_SOURCE);
  const middle = commit('middle');
  const tag = commit('tag');
  const all = [run({ head_sha: rule }), run({ head_sha: middle }), run({ head_sha: tag })];
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    const parsed = new URL(url);
    if (parsed.pathname.includes('/releases/')) return { ok: false, status: 404, json: async () => ({}) };
    const head = parsed.searchParams.get('head_sha');
    if (head) return { ok: true, json: async () => ({ total_count: 1, workflow_runs: all.filter(item => item.head_sha === head) }) };
    // 목록이 1,001건이라고 말하며 일부만 준다.
    const page = parsed.searchParams.get('event') === 'push' ? [all[0], all[2]] : [];
    return { ok: true, json: async () => ({ total_count: parsed.searchParams.get('event') === 'push' ? 1001 : 0, workflow_runs: page }) };
  };
  const result = await check(git, tag, fetchImpl);
  assert.deepEqual(result.blocking, []);
  assert.deepEqual(calls.filter(url => url.includes('head_sha=')).map(url => new URL(url).searchParams.get('head_sha')), [middle]);

  const unreadable = await verifyReleaseHistory({ tagSha: tag, repository: 'o/r', token: '', fetchImpl, git });
  assert.equal(unreadable.blocking.length, 3, 'without a token nothing can be confirmed');
});

// 지속 배포는 마지막으로 성공한 배포 이후 문서만 바뀌었으면 이미지를 만들지도 배포하지도 않는다.

/** Deployments API 대역. records 는 최신부터이고 states 도 최신부터다. */
function deploymentsApi(records, { listOk = true, statusOk = true } = {}) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    const parsed = new URL(url);
    const status = parsed.pathname.match(/\/deployments\/(\d+)\/statuses$/);
    if (status) {
      const states = records[Number(status[1]) - 1].states.slice(0, Number(parsed.searchParams.get('per_page')));
      return { ok: statusOk, json: async () => states.map(state => ({ state })) };
    }
    const environment = parsed.searchParams.get('environment');
    const listed = records.map((record, index) => ({ id: index + 1, sha: record.sha, environment }));
    return { ok: listOk, json: async () => listed.slice(0, Number(parsed.searchParams.get('per_page')) || listed.length) };
  };
  return { fetchImpl, calls };
}

const scope = (git, sha, fetchImpl, token = 't') => deployScope({ sha, repository: 'o/r', token, fetchImpl, git });

test('the last deployed commit is the newest deployment record, and only while its latest status is success', async () => {
  const [newest, older] = ['a', 'b'].map(letter => letter.repeat(40));
  const traffic = deploymentsApi([{ sha: newest, states: ['success', 'in_progress'] }, { sha: older, states: ['inactive', 'success'] }]);
  assert.equal(await lastDeployedSha({ repository: 'o/r', token: 't', fetchImpl: traffic.fetchImpl }), newest);
  assert.equal(new URL(traffic.calls[0]).searchParams.get('environment'), 'production');

  // 가장 최근 배포가 실패했거나 아직 돌면 서버가 어느 커밋에 있는지 알 수 없다 — 그 앞의 성공 기록으로 물러나지 않는다.
  for (const state of ['failure', 'error', 'in_progress', 'queued', 'inactive']) {
    const unsettled = deploymentsApi([{ sha: newest, states: [state] }, { sha: older, states: ['success'] }]);
    assert.equal(await lastDeployedSha({ repository: 'o/r', token: 't', fetchImpl: unsettled.fetchImpl }), null, state);
  }
});

test('a deploy is skipped only when nothing but documentation changed since the last deployment', async (t) => {
  const { git, commit } = repository(t);
  const deployed = commit('page', 'frontend/src/app/page.tsx');
  commit('guide', 'docs/03-guides/guide.md');
  const memory = commit('gap', '.agent/memory/known-gaps.md');
  const { fetchImpl } = deploymentsApi([{ sha: deployed, states: ['success'] }]);

  const skipped = await scope(git, memory, fetchImpl);
  assert.equal(skipped.skip, true);
  assert.equal(skipped.base, deployed);

  // 끝 커밋이 문서여도, 마지막 배포 뒤에 아직 배포되지 않은 운영 변경이 있으면 배포한다.
  commit('service', 'api-server/src/main/java/App.java');
  const tip = commit('note', 'docs/04-operations/note.md');
  const carried = await scope(git, tip, fetchImpl);
  assert.equal(carried.skip, false, 'the base is the last deployment, not the parent commit');
  assert.equal(carried.base, deployed);
});

test('an operational change deploys even when a later commit puts it back', async (t) => {
  const { git, commit } = repository(t);
  const deployed = commit('compose as deployed', 'docker-compose.prod.yml');
  commit('compose changed', 'docker-compose.prod.yml');
  commit('compose as deployed', 'docker-compose.prod.yml');
  const tip = commit('incident note', 'docs/04-operations/incident.md');
  assert.equal(git(['diff', '--name-only', deployed, tip]), 'docs/04-operations/incident.md', 'the end states differ by a document only');

  // 그 사이의 배포가 아직 돌거나 실패했으면 서버에는 바뀐 설정이 남아 있을 수 있다 — 되돌린 커밋이 서버에 닿아야 한다.
  const scoped = await scope(git, tip, deploymentsApi([{ sha: deployed, states: ['success'] }]).fetchImpl);
  assert.equal(scoped.skip, false);
  assert.equal(scoped.base, deployed);
});

test('policy documents, files the server reads, and unclassified paths always deploy', async (t) => {
  const { git, commit } = repository(t);
  const deployed = commit('start', 'docs/README.md');
  const { fetchImpl } = deploymentsApi([{ sha: deployed, states: ['success'] }]);
  for (const file of ['AGENTS.md', 'docker-compose.prod.yml', 'config/edge/default.conf.template', 'scripts/deploy.sh',
    'frontend/public/logo.svg', 'unclassified/data.bin']) {
    const sha = commit(`change ${file}`, file);
    assert.equal((await scope(git, sha, fetchImpl)).skip, false, file);
    git(['reset', '-q', '--hard', deployed]);
  }
});

test('the deploy runs whenever the last deployment cannot be established', async (t) => {
  const { git, commit } = repository(t);
  const deployed = commit('page', 'frontend/src/app/page.tsx');
  const docs = commit('guide', 'docs/03-guides/guide.md');
  const record = [{ sha: deployed, states: ['success'] }];
  assert.equal((await scope(git, docs, deploymentsApi(record).fetchImpl)).skip, true, 'the fixture skips when everything is readable');

  assert.equal((await scope(git, docs, deploymentsApi([]).fetchImpl)).skip, false, 'no deployment yet');
  assert.equal((await scope(git, docs, deploymentsApi(record, { listOk: false }).fetchImpl)).skip, false, 'unreadable list');
  assert.equal((await scope(git, docs, deploymentsApi(record, { statusOk: false }).fetchImpl)).skip, false, 'unreadable status');
  assert.equal((await scope(git, docs, async () => { throw new Error('offline'); })).skip, false, 'network failure');
  assert.equal((await scope(git, docs, deploymentsApi(record).fetchImpl, '')).skip, false, 'no token');
  assert.equal((await scope(git, 'not-a-sha', deploymentsApi(record).fetchImpl)).skip, false, 'unreadable head');

  // 같은 커밋을 다시 배포하는 실행은 건너뛰지 않는다.
  assert.equal((await scope(git, deployed, deploymentsApi(record).fetchImpl)).skip, false, 'redeploying the deployed commit');

  // 수동 전수 실행은 이미 배포한 커밋을 다시 올리지 않는다. 아직 배포하지 않은 변경이 있으면 push 실행과 똑같이 판정한다.
  const manual = sha => deployScope({ sha, repository: 'o/r', token: 't', ciEvent: 'workflow_dispatch', fetchImpl: deploymentsApi(record).fetchImpl, git });
  assert.equal((await manual(deployed)).skip, true, 'a manual full run leaves the deployed commit alone');
  const service = commit('service', 'api-server/src/main/java/App.java');
  assert.equal((await manual(service)).skip, false, 'a manual full run still deploys an undeployed change');
  assert.equal((await deployScope({ sha: deployed, repository: 'o/r', token: 't', ciEvent: 'workflow_dispatch', runAttempt: '2',
    fetchImpl: deploymentsApi(record).fetchImpl, git })).skip, false, 'a re-run deploys whatever started it');

  // 사람이 실행을 다시 돌리면 판정하지 않는다 — 배포 기록이 서버와 어긋났을 때(새 서버, 서버에서 되돌린 뒤) main 끝을 올리는 길이다.
  const attempt = runAttempt => deployScope({ sha: docs, repository: 'o/r', token: 't', runAttempt, fetchImpl: deploymentsApi(record).fetchImpl, git });
  assert.equal((await attempt('1')).skip, true, 'the first attempt is judged');
  assert.equal((await attempt('2')).skip, false, 'a re-run deploys');
  assert.equal((await attempt('unreadable')).skip, false, 'an unreadable attempt number deploys');

  // 기록의 커밋이 이 커밋의 조상이 아니거나 저장소에 없으면 차이를 믿을 수 없다.
  git(['switch', '-q', '-c', 'side', deployed]);
  const side = commit('side-doc', 'docs/side.md');
  git(['switch', '-q', 'main']);
  assert.equal((await scope(git, docs, deploymentsApi([{ sha: side, states: ['success'] }]).fetchImpl)).skip, false, 'not an ancestor');
  assert.equal((await scope(git, docs, deploymentsApi([{ sha: 'f'.repeat(40), states: ['success'] }]).fetchImpl)).skip, false, 'unknown commit');
});
