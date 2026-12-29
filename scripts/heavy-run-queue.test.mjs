// [DEC-OPS-413] 무거운 검증 대기열의 판정(순수)과 실제 프로세스 동작(Windows). 비Windows 에서는 대기열이 direct 로 그대로 도는지 본다.
import { test } from 'node:test';
import net from 'node:net';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENV_LOCK, ENV_SWITCH, ENV_TEST_ACTIVE, OWNER_LABELS, busyDaemons, cmdLine, dockerOutcome, entryRoute, exitCodeFor, liveRestoreState,
  orderedWaiters, parseLockEnv, recheckTree, runTreeAlive, shouldAttempt, startDecision } from './heavy-run-queue.mjs';
import {
  heavyProcessKinds, listProcesses, lockPipeName, parseWaiterPipe, pipePath, repositoryHash, waiterPipeName, waitingExclusions,
  waitingSupervisorPids,
} from './heavy-run-pipes.mjs';
import * as heavyRunPipes from './heavy-run-pipes.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const QUEUE = path.join(HERE, 'heavy-run-queue.mjs');
const WINDOWS = process.platform === 'win32';
const HASH = 'a'.repeat(16);
const TOKEN = 'b'.repeat(32);

// ---------------------------------------------------------------------------------------------------------------------
// 순수 판정

test('lock tokens parse only as <16 hex>:<32 hex>', () => {
  assert.deepEqual(parseLockEnv(`${HASH}:${TOKEN}`), { hash: HASH, token: TOKEN });
  for (const value of [undefined, '', `${HASH}`, `${HASH}:short`, `${HASH.toUpperCase()}:${TOKEN}`, ` ${HASH}:${TOKEN}`]) assert.equal(parseLockEnv(value), null, value);
});

test('entry route: direct off Windows, in tests, when switched off or outside Git; queue without a same-repository token', () => {
  const env = (extra = {}) => ({ ...extra });
  assert.deepEqual(entryRoute({ platform: 'linux', env: env(), hash: HASH }), { route: 'direct', reason: 'platform' });
  assert.deepEqual(entryRoute({ platform: 'win32', env: env({ NODE_TEST_CONTEXT: 'child' }), hash: HASH }), { route: 'direct', reason: 'test' });
  assert.equal(entryRoute({ platform: 'win32', env: env({ NODE_TEST_CONTEXT: 'child', [ENV_TEST_ACTIVE]: '1' }), hash: HASH }).route, 'queue');
  assert.deepEqual(entryRoute({ platform: 'win32', env: env({ [ENV_SWITCH]: 'off' }), hash: HASH }), { route: 'direct', reason: 'off' });
  assert.deepEqual(entryRoute({ platform: 'win32', env: env(), hash: null }), { route: 'direct', reason: 'no-git' });
  assert.deepEqual(entryRoute({ platform: 'win32', env: env(), hash: HASH }), { route: 'queue', reason: 'no-token' });
  assert.deepEqual(entryRoute({ platform: 'win32', env: env({ [ENV_LOCK]: `${'c'.repeat(16)}:${TOKEN}` }), hash: HASH }), { route: 'queue', reason: 'other-repository' });
  // 같은 저장소 토큰은 보유자의 확인을 거친다 — 확인 실패는 classify 가 fail 로 돌려주고 다시 줄을 서지 않는다.
  assert.deepEqual(entryRoute({ platform: 'win32', env: env({ [ENV_LOCK]: `${HASH}:${TOKEN}` }), hash: HASH }), { route: 'check', token: TOKEN });
  assert.equal(entryRoute({ platform: 'win32', env: env({ [ENV_LOCK]: 'garbage' }), hash: HASH }).route, 'queue');
});

test('waiter pipes order by start time then PID; first in line tries only while the lock is free', () => {
  const names = [waiterPipeName(HASH, 2000, 7), waiterPipeName(HASH, 1000, 9), waiterPipeName(HASH, 1000, 3), waiterPipeName('c'.repeat(16), 1, 1), 'unrelated'];
  assert.deepEqual(orderedWaiters(names, HASH).map((waiter) => [waiter.startedMs, waiter.pid]), [[1000, 3], [1000, 9], [2000, 7]]);
  assert.deepEqual(parseWaiterPipe(waiterPipeName(HASH, 42, 5)), { hash: HASH, startedMs: 42, pid: 5, name: waiterPipeName(HASH, 42, 5) });
  assert.equal(parseWaiterPipe(`${lockPipeName(HASH)}-w-1-1`), null);
  assert.deepEqual([...waitingSupervisorPids(names)].sort((a, b) => a - b), [1, 3, 7, 9]);
  const first = waiterPipeName(HASH, 1000, 3);
  const second = waiterPipeName(HASH, 1000, 9);
  assert.equal(shouldAttempt({ names, hash: HASH, selfName: first, freeSinceMs: 0, nowMs: 1 }), true);
  assert.equal(shouldAttempt({ names: [...names, lockPipeName(HASH)], hash: HASH, selfName: first, freeSinceMs: null, nowMs: 1 }), false, 'a held lock is never tried');
  assert.equal(shouldAttempt({ names, hash: HASH, selfName: second, freeSinceMs: 0, nowMs: 29_999 }), false, 'later waiters wait for the first');
  assert.equal(shouldAttempt({ names, hash: HASH, selfName: second, freeSinceMs: 0, nowMs: 30_000 }), true, 'a first waiter that never takes a free lock is passed');
});

test('exit codes: the status, 128 + signal number, 1 otherwise', () => {
  assert.equal(exitCodeFor({ status: 7 }), 7);
  assert.equal(exitCodeFor({ status: 0 }), 0);
  assert.equal(exitCodeFor({ status: null, signal: 'SIGINT' }), 130);
  assert.equal(exitCodeFor({ status: null, signal: 'SIGTERM' }), 143);
  assert.equal(exitCodeFor({ status: null, signal: 'SIGBREAK' }), 149);
  assert.equal(exitCodeFor({ status: null, signal: null, error: new Error('x') }), 1);
});

test('start decision: anything visible waits, anything unknown never starts unless that reason was explicitly confirmed', () => {
  const none = { visible: [], running: [], unknown: [] };
  assert.equal(startDecision(none), 'start');
  assert.equal(startDecision({ ...none, visible: ['vitest'] }), 'busy');
  assert.equal(startDecision({ ...none, running: ['egov.heavy-run=x'] }), 'busy');
  assert.equal(startDecision({ ...none, visible: ['vitest'], unknown: [{ code: 'process-list-failed' }] }, new Set(['process-list-failed'])), 'busy', 'confirmation never overrides a visible run');
  for (const code of ['process-list-failed', 'process-list-blind', 'previous-run-unverified', 'marker-unreadable', 'docker-unavailable']) {
    assert.equal(startDecision({ ...none, unknown: [{ code }] }), 'unknown', code);
    assert.equal(startDecision({ ...none, unknown: [{ code }] }, new Set([code])), 'start', code);
  }
});

test('docker answers: running ids wait, a missing CLI or a stopped engine runs nothing, any other failure is unknown', () => {
  assert.deepEqual(dockerOutcome({ stdout: 'abc\ndef\n' }), { running: ['abc', 'def'] });
  assert.deepEqual(dockerOutcome({ stdout: '\n' }), { none: true });
  assert.deepEqual(dockerOutcome({ error: Object.assign(new Error('x'), { code: 'ENOENT' }) }), { none: true, reason: 'docker-missing' });
  for (const stderr of ['Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?',
    'error during connect: Get "http://%2F%2F.%2Fpipe%2Fdocker_engine/v1.47/containers/json": open //./pipe/docker_engine: The system cannot find the file specified.']) {
    assert.deepEqual(dockerOutcome({ error: Object.assign(new Error('x'), { code: 1 }), stderr }), { none: true, reason: 'engine-down' }, stderr);
  }
  assert.deepEqual(dockerOutcome({ error: Object.assign(new Error('timeout'), { killed: true, signal: 'SIGTERM' }), stderr: '' }), { unknown: true });
  assert.deepEqual(dockerOutcome({ error: Object.assign(new Error('x'), { code: 1 }), stderr: 'permission denied while trying to connect' }), { unknown: true });
  // 2026-11-10 Codex 43차: 엔진이 도는데 연결만 거부된 모양을 '엔진 꺼짐'으로 읽으면 실행 중인 컨테이너를 놓친다.
  for (const stderr of ['error during connect: Get "http://%2F%2F.%2Fpipe%2Fdocker_engine/v1.47/containers/json": open //./pipe/docker_engine: Access is denied.',
    'error during connect: Get "http://%2F%2F.%2Fpipe%2Fdocker_engine/_ping": context deadline exceeded (Client.Timeout exceeded while awaiting headers) timed out',
    'error during connect: This error may indicate that the docker daemon is not running.', 'Cannot connect to the Docker daemon at tcp://10.0.0.1:2375. Is the docker daemon running?']) {
    assert.deepEqual(dockerOutcome({ error: Object.assign(new Error('x'), { code: 1 }), stderr }), { unknown: true }, stderr);
  }
  assert.deepEqual(dockerOutcome({ error: Object.assign(new Error('x'), { code: 1 }),
    stderr: 'error during connect: open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified.' }), { none: true, reason: 'engine-down' });
  // 소유 라벨은 단독 실행 대상이 컨테이너에 이미 붙이는 표식이다 — 생성 코드(벤더 증거 입력)를 바꾸지 않고 남은 컨테이너를 찾는다.
  assert.deepEqual([...OWNER_LABELS], ['egov.task', 'egov.project-composer', 'egov.reusable-verification', 'egov.composer.vendor']);
  for (const [file, label] of [['run-isolated-e2e.mjs', "'egov.task=isolated-e2e'"], ['project-composer-postgres.mjs', "'egov.project-composer'"],
    ['verify-reusable-base.mjs', "'egov.reusable-verification'"], ['project-composer-vendor-engine.mjs', "'egov.composer.vendor'"]]) {
    assert.ok(fs.readFileSync(path.join(HERE, file), 'utf8').includes(label), `${file} still labels its containers with ${label}`);
  }
});

test('run tree: a process the child started is alive until it ends; older PIDs and daemons are not the run; no start times is unknown', () => {
  const at = 1_000_000;
  const child = 100;
  const grandchild = { pid: 101, ppid: child, name: 'java.exe', command: 'java org.gradle.wrapper.GradleWrapperMain test', started: at + 500 };
  const great = { pid: 105, ppid: 101, name: 'cmd.exe', command: 'cmd /c x', started: at + 900 };
  const reused = { pid: 102, ppid: child, name: 'svchost.exe', command: 'svchost', started: at - 60_000 };
  const daemon = { pid: 103, ppid: child, name: 'java.exe', command: 'java -cp x org.gradle.launcher.daemon.bootstrap.GradleDaemon 8.14', started: at + 700 };
  const worker = { pid: 104, ppid: 103, name: 'java.exe', command: 'java GradleWorkerMain', started: at + 800 };
  const shell = { pid: 1, ppid: 0, name: 'explorer.exe', command: 'explorer', started: at - 3_600_000 };
  const other = { pid: 200, ppid: 1, name: 'node.exe', command: 'node x', started: at + 100 };
  assert.deepEqual(runTreeAlive([shell, grandchild, great, reused, daemon, worker, other], child, at).alive.map((entry) => entry.pid), [101, 105]);
  assert.deepEqual(runTreeAlive([shell, reused, daemon, worker, other], child, at), { gone: true });
  assert.deepEqual(runTreeAlive([{ ...grandchild, started: undefined }, other], child, at), { unknown: true });
  assert.deepEqual(runTreeAlive([], child, at), { unknown: true });
  // 2026-11-10 Codex 44차: 중간 부모가 먼저 끝나 사슬이 끊긴 JVM(부모 PID 101 이 목록에 없다)도, 부모 PID 가 그보다 늦게 시작한
  // 프로세스로 재사용된 경우도 '이 실행의 것일 수 있음'이다. 도구 이름이 아니거나 실행 전에 시작한 고아, 데몬은 아니다.
  const cutOff = { pid: 106, ppid: 101, name: 'java.exe', command: 'java GradleWrapperMain', started: at + 1_200 };
  const reusedParent = { pid: 107, ppid: 300, name: 'node.exe', command: 'node y', started: at + 1_300 };
  const youngParent = { pid: 300, ppid: 1, name: 'svchost.exe', command: 'svchost', started: at + 5_000 };
  const oldOrphan = { pid: 108, ppid: 999, name: 'node.exe', command: 'node z', started: at - 60_000 };
  const nonTool = { pid: 109, ppid: 999, name: 'chrome.exe', command: 'chrome', started: at + 1_400 };
  const orphanDaemon = { pid: 110, ppid: 999, name: 'java.exe', command: 'java org.gradle.launcher.daemon.bootstrap.GradleDaemon', started: at + 1_500 };
  const found = runTreeAlive([shell, cutOff, reusedParent, youngParent, oldOrphan, nonTool, orphanDaemon, other], child, at);
  assert.deepEqual(found.alive.map((entry) => [entry.pid, entry.orphan]), [[106, true], [107, true]]);
  const pending = { pid: 99, pendingTree: { childPid: child, spawnedAt: at, endedAt: at + 2000, orphans: [cutOff] } };
  const later = { ...cutOff, pid: 333, started: at + 4000 };
  assert.equal(recheckTree(pending, [shell, later]).uncertain?.[0]?.pid, later.pid);
  assert.deepEqual(recheckTree(pending, [shell]), { gone: true });
  assert.deepEqual(recheckTree(pending, [shell, { ...cutOff, ppid: 1 }]).uncertain, [{ ...cutOff, ppid: 1 }]);
  assert.deepEqual(recheckTree(pending, [shell, { ...cutOff, ppid: 1, started: at + 5000 }]), { gone: true });
  assert.equal(recheckTree(pending, [shell, great]).uncertain[0].pid, great.pid);
  assert.deepEqual(recheckTree(pending, [shell, { ...other, pid: 99 }]), { unknown: true });
  assert.deepEqual(recheckTree(pending, []), { unknown: true });
  assert.deepEqual(recheckTree({ pid: 99 }, [shell]), { unknown: true });
});

test('live-restore: on or unreadable makes a stopped engine unknown; off (or unmentioned) lets it mean nothing runs', () => {
  const down = { error: Object.assign(new Error('x'), { code: 1 }), stderr: 'error during connect: open //./pipe/docker_engine: The system cannot find the file specified.' };
  assert.deepEqual(dockerOutcome(down, { liveRestore: 'off' }), { none: true, reason: 'engine-down' });
  assert.deepEqual(dockerOutcome(down, { liveRestore: 'on' }), { unknown: true, reason: 'live-restore-on' });
  assert.deepEqual(dockerOutcome(down, { liveRestore: 'unknown' }), { unknown: true, reason: 'live-restore-unknown' });
  assert.equal(liveRestoreState([{ text: '{"builder":{}}' }, { missing: true }, { missing: true }]), 'off');
  assert.equal(liveRestoreState([{ text: '{"live-restore": true}' }, { missing: true }]), 'on');
  // 관리 설정은 엔진 옵션을 JSON 문자열로 담는다.
  assert.equal(liveRestoreState([{ missing: true }, { missing: true }, { text: '{"linuxVM":{"dockerDaemonOptions":{"value":"{\\"live-restore\\": true}"}}}' }]), 'on');
  assert.equal(liveRestoreState([{ text: '{"live-restore": false}' }]), 'off');
  assert.equal(liveRestoreState([{ text: '{}' }, { error: 'EACCES' }]), 'unknown');
  // 2026-11-10 Codex 46차: JSON 문자열 안의 이스케이프된 줄바꿈(`\n`)은 정규식으로는 놓친다 — 실제로 파싱한다.
  assert.equal(liveRestoreState([{ text: '{"linuxVM":{"dockerDaemonOptions":{"value":"{\\"live-restore\\":\\ntrue}"}}}' }]), 'on');
  assert.equal(liveRestoreState([{ text: '\uFEFF{"live-restore":true}' }]), 'on', 'a byte order mark is not a parse error');
  assert.equal(liveRestoreState([{ text: '{"live-restore": tru' }]), 'unknown', 'an unreadable settings file is unknown');
  assert.equal(liveRestoreState([{ text: '{"linuxVM":{"dockerDaemonOptions":{"value":"{\\"live-restore\\": oops}"}}}' }]), 'unknown');
  assert.equal(liveRestoreState([{ text: '{"note":"live-restore: true is described here"}' }]), 'off', 'prose is not a setting');
  // 2026-11-10 Codex 47차: 엔진 옵션 문자열 안의 Unicode 이스케이프(`l` = l)로 쓴 키도 해석한 키로 판정한다.
  assert.equal(liveRestoreState([{ text: '{"linuxVM":{"dockerDaemonOptions":{"locked":true,"value":"{\\"\\\\u006cive-restore\\":true}"}}}' }]), 'on');
  assert.equal(liveRestoreState([{ text: '{"linuxVM":{"dockerDaemonOptions":"{\\"live-restore\\":true}"}}' }]), 'on', 'the options may be the string itself');
  assert.equal(liveRestoreState([{ text: '{"linuxVM":{"dockerDaemonOptions":{"value":"not json"}}}' }]), 'unknown', 'options that do not parse are unknown');
  assert.equal(liveRestoreState([{ text: '{"linuxVM":{"dockerDaemonOptions":{"value":""}}}' }]), 'off', 'empty options are no options');
  assert.equal(liveRestoreState([{ text: '{"template":"{not json} is fine"}' }]), 'off', 'other brace text is not a setting');
});

test('busy daemons: CPU that grew between two samples by the threshold; unmeasured CPU is unknown', () => {
  const daemon = (pid, cpu) => ({ pid, name: 'java.exe', command: 'java org.gradle.launcher.daemon.bootstrap.GradleDaemon 8.14', cpu });
  const other = { pid: 9, name: 'node.exe', command: 'node x', cpu: 1 };
  // 기본 임계값은 0 이다 — 조금이라도 는 데몬은 일하는 중이다(유휴 데몬은 3초에 0.0ms, Codex 46 지적 1: 100ms 증가를 놓쳤다).
  assert.deepEqual(busyDaemons([daemon(1, 0), daemon(2, 0), daemon(3, 5), other], [daemon(1, 6_000_000), daemon(2, 1_000_000), daemon(3, 5), { ...other, cpu: 9e9 }]), [1, 2]);
  assert.deepEqual(busyDaemons([daemon(2, 0)], [daemon(2, 1_000_000)], 500), [], 'an explicit threshold still applies');
  assert.deepEqual(busyDaemons([other], [other]), []);
  assert.deepEqual(busyDaemons([daemon(1, 0)], []), [], 'a daemon that exited is not busy');
  assert.equal(busyDaemons([daemon(1, undefined)], [daemon(1, 5)]), null);
});

test('cmd.exe lines quote what cmd splits and refuse what it would expand', () => {
  assert.equal(cmdLine('C:\\p q\\gradlew.bat', [':api-server:test', '--tests', '*Foo*', 'a&b']), '""C:\\p q\\gradlew.bat" :api-server:test --tests *Foo* "a&b""');
  for (const bad of ['%PATH%', '!x!', 'say "hi"']) assert.throws(() => cmdLine('x.bat', [bad]), /cmd\.exe/);
});

// 실행 기록의 대기자 제외: 대기 감독 하나와 그 직속 진입점 부모만 빠진다.
const processes = ({ waiting = [] } = {}) => ({ waiting: new Set(waiting) });
test('recorder leaves out a waiting supervisor and its direct entry parent, nothing above or beside them', () => {
  const recorder = { pid: 11, ppid: 1, name: 'node.exe', command: 'node scripts/verify.mjs post-push' };
  const outer = { pid: 20, ppid: 1, name: 'node.exe', command: '"C:\\node.exe" C:\\r\\scripts\\verify.mjs push' };
  const waiter = { pid: 21, ppid: 20, name: 'node.exe', command: '"C:\\node.exe" C:\\r\\scripts\\heavy-run-queue.mjs run --kind verify -- "C:\\node.exe" C:\\r\\scripts\\verify.mjs push' };
  const list = [recorder, outer, waiter];
  assert.deepEqual(heavyProcessKinds(list, 11), ['verify'], 'without the waiter pipe both look like a verify run');
  assert.deepEqual(heavyProcessKinds(list, 11, processes({ waiting: [21] }).waiting), []);
  assert.deepEqual([...waitingExclusions(list, new Set([21]))].sort(), [20, 21]);
  // PID 재사용: 대기 파이프의 PID 라도 감독 모양이 아니면 빼지 않는다.
  const reused = { ...waiter, command: 'node C:\\r\\node_modules\\vitest\\vitest.mjs run' };
  assert.deepEqual(heavyProcessKinds([recorder, outer, reused], 11, new Set([21])), ['verify', 'vitest']);
  // 대기자를 띄운 node --test 는 진입점 모양이 아니라 그대로 보인다.
  const runner = { pid: 30, ppid: 1, name: 'node.exe', command: 'node --test scripts/x.test.mjs' };
  const spawned = { ...outer, pid: 31, ppid: 30 };
  const nested = { ...waiter, pid: 32, ppid: 31 };
  assert.deepEqual(heavyProcessKinds([recorder, runner, spawned, nested], 11, new Set([32])), ['node-test']);
  // 다른 저장소 토큰으로 줄을 선 안쪽 진입점: 그 위의 실행 중인 바깥 실행은 조부모 이상이라 빠지지 않는다.
  const holder = { pid: 50, ppid: 1, name: 'node.exe', command: 'node C:\\a\\scripts\\heavy-run-queue.mjs run --kind verify -- node C:\\a\\scripts\\verify.mjs push' };
  const inner = { pid: 51, ppid: 50, name: 'node.exe', command: 'node C:\\a\\scripts\\verify.mjs push' };
  const otherEntry = { pid: 52, ppid: 51, name: 'node.exe', command: 'node C:\\b\\scripts\\verify.mjs docs' };
  const otherWaiter = { pid: 53, ppid: 52, name: 'node.exe', command: 'node C:\\b\\scripts\\heavy-run-queue.mjs run --kind verify -- node C:\\b\\scripts\\verify.mjs docs' };
  assert.deepEqual([...waitingExclusions([recorder, holder, inner, otherEntry, otherWaiter], new Set([53]))].sort(), [52, 53]);
  assert.deepEqual(heavyProcessKinds([recorder, holder, inner, otherEntry, otherWaiter], 11, new Set([53])), ['verify']);
  // 대기 중인 pre-push: 훅을 실행한 sh 가 감독의 직속 부모다(실측: exec 한 sh 가 그대로 남는다).
  const hook = { pid: 60, ppid: 1, name: 'sh.exe', command: 'sh .githooks/pre-push origin https://example.invalid/r.git' };
  const hookWaiter = { pid: 61, ppid: 60, name: 'node.exe', command: '"C:\\node.exe" scripts/heavy-run-queue.mjs run --kind pre-push -- sh .githooks/pre-push origin https://example.invalid/r.git' };
  assert.deepEqual(heavyProcessKinds([recorder, hook, hookWaiter], 11), ['pre-push']);
  assert.deepEqual(heavyProcessKinds([recorder, hook, hookWaiter], 11, new Set([61])), []);
  assert.deepEqual([...waitingExclusions([recorder, hook, hookWaiter], new Set())], []);
});

test('repository hashes ignore case, separators and a trailing slash', () => {
  assert.equal(repositoryHash('D:\\Project\\Repo\\.git'), repositoryHash('d:/project/repo/.git/'));
  assert.match(repositoryHash('x'), /^[0-9a-f]{16}$/);
  assert.notEqual(repositoryHash('d:/a/.git'), repositoryHash('d:/b/.git'));
});

// ---------------------------------------------------------------------------------------------------------------------
// 실제 프로세스(Windows) — 시험용 임시 저장소마다 잠금이 따로라 이 checkout 의 잠금과 섞이지 않는다.

const FAST = JSON.stringify({ pollMs: 100, jitterMs: 50, recheckMs: 300, reportMs: 600_000, parentPollMs: 100, staleFirstMs: 5000, rpcClientMs: 3000,
  treeRecheckMs: 300 });

// 비Windows에서도 감독 없이 실행되는 경로에서 토큰을 넘기지 않고 종료 코드를 보존하는지 확인한다.
const windowsTest = (name, run) => test(name, WINDOWS ? run : () => assertDirectOffWindows());
function assertDirectOffWindows(testActive = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'heavy-run-queue-direct-'));
  try {
    const env = { ...process.env };
    delete env[ENV_LOCK];
    if (testActive) {
      env[ENV_TEST_ACTIVE] = '1';
      execFileSync('git', ['init', '-q', dir], { env, stdio: 'ignore' });
    } else delete env[ENV_TEST_ACTIVE];
    const classified = spawnSync(process.execPath, [QUEUE, 'classify'], { cwd: dir, env, encoding: 'utf8' });
    assert.equal(classified.status, 0, classified.stderr);
    assert.equal(classified.stdout.trim(), 'direct');
    const code = testActive ? 4 : 5;
    const ran = spawnSync(process.execPath, [QUEUE, 'run', '--kind', 'probe', '--', process.execPath, '-e', `process.exit(process.env.${ENV_LOCK} ? 9 : ${code})`], { cwd: dir, env });
    assert.equal(ran.status, code, 'a direct run passes no token and keeps the exit code');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'heavy-run-queue-'));
  const env = { ...process.env, [ENV_TEST_ACTIVE]: '1', EGOV_HEAVY_RUN_QUEUE_TIMING: FAST };
  for (const key of [ENV_LOCK, ENV_SWITCH, 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY']) delete env[key];
  execFileSync('git', ['init', '-q', dir], { env, stdio: 'ignore' });
  const processesFile = path.join(dir, 'observed-processes.json');
  const dockerFile = path.join(dir, 'observed-docker.json');
  const daemonFile = path.join(dir, 'observed-daemon.txt');
  const treeFile = path.join(dir, 'tree.txt');
  env.EGOV_HEAVY_RUN_QUEUE_TEST_TREE = treeFile;
  fs.writeFileSync(treeFile, '');
  fs.writeFileSync(processesFile, '[]');
  fs.writeFileSync(dockerFile, '{}');
  fs.writeFileSync(daemonFile, 'idle');
  env.EGOV_HEAVY_RUN_QUEUE_TEST_PROCESSES = processesFile;
  env.EGOV_HEAVY_RUN_QUEUE_TEST_DOCKER = dockerFile;
  env.EGOV_HEAVY_RUN_QUEUE_TEST_DAEMON = daemonFile;
  // 끝난 트리 확인은 실제 프로세스 목록을 읽되 이 픽스처의 프로세스(명령줄에 경로가 있다)와 그 부모만 본다.
  env.EGOV_HEAVY_RUN_QUEUE_TEST_TREE_SCOPE = dir;
  const commonDir = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: dir, env, encoding: 'utf8' }).trim();
  const state = path.join(commonDir, 'egov-heavy-run');
  const work = path.join(dir, 'work.mjs');
  fs.writeFileSync(work, `import fs from 'node:fs';
import { spawn } from 'node:child_process';
const [log, id, ms, code, mode] = process.argv.slice(2);
// orphan: 부모가 죽어도 남는 손자를 띄운다(Gradle 실행기 JVM 이 cmd.exe 보다 오래 사는 경우의 대역).
if (mode === 'orphan') {
  const grandchild = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)', log], { detached: true, stdio: 'ignore' });
  fs.writeFileSync(log + '.' + id + '.pids', process.pid + ' ' + grandchild.pid);
}
// cut: 중간 프로세스가 손자를 띄우고 먼저 끝난다 — 손자의 부모 PID 는 이미 죽은 프로세스를 가리킨다.
if (mode === 'cut') {
  const middle = spawn(process.execPath, ['-e', "const c = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)', process.argv[1]], { detached: true, stdio: 'ignore' }); require('node:fs').writeFileSync(process.argv[1], String(c.pid)); c.unref();", log + '.' + id + '.pids'], { detached: true, stdio: 'ignore' });
  await new Promise((resolve) => middle.once('exit', resolve));
}
fs.appendFileSync(log, \`start \${id} \${Date.now()}\\n\`);
await new Promise((resolve) => setTimeout(resolve, Number(ms)));
fs.appendFileSync(log, \`end \${id} \${Date.now()}\\n\`);
process.exit(Number(code));
`);
  const children = new Set();
  // 정리 실패(남은 프로세스의 cwd 로 EBUSY)가 시험의 원래 실패를 가리지 않게 한다.
  const cleanup = () => {
    for (const child of children) { try { execFileSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' }); } catch { /* 이미 끝났다 */ } }
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (error) { process.stderr.write(`cleanup: ${error.code} ${dir}\n`); }
  };
  return { dir, env, state, work, log: path.join(dir, 'work.log'), processesFile, dockerFile, daemonFile, treeFile, children, cleanup,
    hash: repositoryHash(commonDir) };
}

function startRun(fx, args, { kind = 'probe' } = {}) {
  const child = spawn(process.execPath, [QUEUE, 'run', '--kind', kind, '--', process.execPath, ...args], { cwd: fx.dir, env: fx.env, stdio: ['ignore', 'pipe', 'pipe'] });
  fx.children.add(child);
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const exited = new Promise((resolve) => child.once('exit', (status, signal) => resolve({ status, signal, output })));
  return { child, exited, output: () => output };
}

function queueCli(fx, args, env = fx.env) {
  return spawnSync(process.execPath, [QUEUE, ...args], { cwd: fx.dir, env, encoding: 'utf8' });
}

async function until(predicate, label, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await sleep(100);
  }
}

const phaseOf = (fx) => /보유자: \S+ · (\S+) · (\S+)/.exec(queueCli(fx, ['status']).stdout);

test('runs off Windows (and outside the test switch) go straight through without a queue', () => assertDirectOffWindows(false));

const queueTest = (name, run) => windowsTest(name, async () => {
  const fx = fixture();
  try { await run(fx); } finally { fx.cleanup(); }
});

windowsTest('Windows: status writes nothing to a legacy waiter pipe', async () => {
  const fx = fixture();
  let client, closed = false;
  const legacy = net.createServer(socket => { client = socket; });
  try {
    await new Promise(resolve => legacy.listen(pipePath(waiterPipeName(fx.hash, Date.now(), process.pid)), resolve));
    const status = spawn(process.execPath, [QUEUE, 'status'], { cwd: fx.dir, env: fx.env });
    assert.equal(await new Promise(resolve => status.once('exit', resolve)), 0);
    assert.ok(client);
    legacy.close(() => { closed = true; });
    await until(() => closed, 'legacy pipe must close after status', 2000);
  } finally { client?.destroy(); legacy.close(); fx.cleanup(); }
});

queueTest('Windows: concurrent runs are serialized, keep their exit codes and leave no marker', async fx => {
  const runs = [1, 2, 3].map((id) => startRun(fx, [fx.work, fx.log, String(id), '1500', String(id + 10)]));
  // 배타성은 잠금 파이프 하나가 맡는다 — 실행 중에는 보유자 하나와 대기 파이프 둘이 보인다(앞 실행의 표식이 겹침을 막는 것과 따로 본다).
  await until(() => { const s = queueCli(fx, ['status']).stdout;
    return /보유자: probe · running/.test(s) && /대기: 2/.test(s) && s.match(/probe · waiting/g)?.length === 2; },
    'one running holder with two waiters');
  const results = await Promise.all(runs.map((run) => run.exited));
  assert.deepEqual(results.map((result) => result.status), [11, 12, 13], results.map((result) => result.output).join('\n'));
  const events = fs.readFileSync(fx.log, 'utf8').trim().split('\n').map((line) => line.split(' '));
  const spans = new Map();
  for (const [kind, id, at] of events) spans.set(id, { ...spans.get(id), [kind]: Number(at) });
  const ordered = [...spans.values()].sort((a, b) => a.start - b.start);
  for (let index = 1; index < ordered.length; index++) assert.ok(ordered[index].start >= ordered[index - 1].end, `run ${index} started before the previous one ended`);
  assert.equal(fs.existsSync(path.join(fx.state, 'active.json')), false, 'a verified end removes the marker');
});

windowsTest('Windows: a nested entry is inside; a same-repository token the holder does not confirm fails without queueing', async () => {
  const fx = fixture();
  try {
    const nested = await startRun(fx, [QUEUE, 'classify']).exited;
    assert.equal(nested.status, 0, nested.output);
    assert.match(nested.output, /^inside$/m);
    const forged = queueCli(fx, ['classify'], { ...fx.env, [ENV_LOCK]: `${fx.hash}:${'0'.repeat(32)}` });
    assert.equal(forged.status, 1, 'no holder answers for this token');
    assert.equal(forged.stdout, '', 'classify prints nothing on stdout when it fails');
    const elsewhere = queueCli(fx, ['classify'], { ...fx.env, [ENV_LOCK]: `${'f'.repeat(16)}:${'0'.repeat(32)}` });
    assert.equal(elsewhere.stdout.trim(), 'queue', 'another repository\'s token does not make this one inside');
  } finally { fx.cleanup(); }
});

windowsTest('Windows: after a holder is killed the next run never starts on its own; confirm-idle by the holder releases it', async () => {
  const fx = fixture();
  try {
    const first = startRun(fx, [fx.work, fx.log, 'a', '60000', '0']);
    await until(() => fs.existsSync(fx.log) && fs.readFileSync(fx.log, 'utf8').includes('start a'), 'the first run');
    execFileSync('taskkill', ['/F', '/PID', String(first.child.pid)], { stdio: 'ignore' });
    await first.exited;
    assert.ok(fs.existsSync(path.join(fx.state, 'active.json')), 'an unverified end keeps the marker');

    const second = startRun(fx, [fx.work, fx.log, 'b', '10', '0']);
    const waiting = await until(() => { const match = phaseOf(fx); return match?.[1] === 'unknown-wait' && match; }, 'unknown-wait');
    await sleep(800);
    assert.equal(fs.readFileSync(fx.log, 'utf8').includes('start b'), false, 'unknown state never starts automatically');
    assert.equal(queueCli(fx, ['confirm-idle', '--run', 'not-this-run']).status, 1, 'another run id is refused');
    const confirmed = queueCli(fx, ['confirm-idle', '--run', waiting[2]]);
    assert.equal(confirmed.status, 0, confirmed.stderr);
    const result = await second.exited;
    assert.equal(result.status, 0, result.output);
    const log = fs.readFileSync(path.join(fx.state, 'log.jsonl'), 'utf8');
    assert.match(log, /"event":"confirm-idle"/);
    assert.match(log, /"previous-run-unverified"/);
    assert.match(log, /"event":"confirm-idle-marker"/, 'the killed run\'s marker is kept in the log');
    assert.equal(fs.existsSync(path.join(fx.state, 'active.json')), false);
  } finally { fx.cleanup(); }
});

queueTest('Windows: pre-start deadlines release the queue without starting or clearing a previous marker', async fx => {
  const marker = path.join(fx.state, 'active.json');
  const previous = JSON.stringify({ runId: 'old', pid: 987654, kind: 'gradle' });
  fx.env.EGOV_HEAVY_RUN_QUEUE_TIMING = JSON.stringify({ ...JSON.parse(FAST), preStartMs: 3000, recheckMs: 60000 });
  fs.mkdirSync(fx.state);
  fs.writeFileSync(marker, previous);
  for (const busy of [false, true]) {
    fs.writeFileSync(fx.dockerFile, JSON.stringify(busy ? { 'egov.task': 1 } : {}));
    const run = startRun(fx, [fx.work, fx.log, 'blocked', '0', '0']);
    const phase = busy ? 'busy-wait' : 'unknown-wait';
    const status = await until(() => { const s = queueCli(fx, ['status']).stdout; return s.includes(phase) && s; }, phase);
    await until(() => run.child.exitCode !== null, 'bounded wait', 8000);
    assert.match(status, busy ? /egov\.task/ : /previous-run-unverified.*987654/);
    assert.match(status, /대기: 0/, 'the holder is not waiting behind itself');
    const { status: code, output } = await run.exited;
    assert.equal(code, 1, output);
    assert.match(output, /시작 전 대기 시간 초과/);
    assert.equal(fs.readFileSync(marker, 'utf8'), previous);
    assert.equal(fs.existsSync(fx.log), false);
    assert.match(queueCli(fx, ['status']).stdout, /보유자: 없음/);
    assert.match(queueCli(fx, ['status', '--stats']).stdout, /previous-run-unverified.*시간 초과 1/);
  }
});

queueTest('Windows: a blocked holder outlives a timed-out waiter and retains its lock', async fx => {
  fs.writeFileSync(fx.daemonFile, 'busy');
  const holder = startRun(fx, [fx.work, fx.log, 'h', '10', '0']);
  const id = await until(() => phaseOf(fx)?.[2], 'holder id');
  fx.env.EGOV_HEAVY_RUN_QUEUE_TIMING = JSON.stringify({ ...JSON.parse(FAST), preStartMs: 1500, reportMs: 300 });
  const waiter = startRun(fx, [fx.work, fx.log, 'never', '10', '0']);
  await until(() => waiter.child.exitCode !== null, 'blocked waiter deadline', 10000);
  assert.equal((await waiter.exited).status, 1);
  assert.equal(phaseOf(fx)?.[2], id);
  assert.equal(fs.existsSync(fx.log), false);
  fs.writeFileSync(fx.daemonFile, 'idle');
  assert.equal((await holder.exited).status, 0);
});

// 실제 실행이 보이면 확인으로 넘길 수 없고, 관측 실패는 명시적으로 확인해야 한다.
for (const [reason, source, value, idle] of [
  ['vitest', 'processesFile', JSON.stringify([{ pid: 999_001, ppid: 1, name: 'node.exe', command: 'node C:\\x\\node_modules\\vitest\\vitest.mjs run' }]), '[]'],
  ['egov.task', 'dockerFile', JSON.stringify({ 'egov.task': 1 }), '{}'],
  ['gradle-daemon-busy', 'daemonFile', 'busy', 'idle'],
  ['docker-unavailable', 'dockerFile', JSON.stringify({ unknown: true })],
  ['process-list-blind', 'processesFile', 'blind'],
  ['daemon-cpu-unknown', 'daemonFile', 'fail'],
  ['docker-unavailable (live-restore)', 'dockerFile', JSON.stringify({ engineDown: true, liveRestore: 'on' })],
]) queueTest('Windows: queue observation ' + reason, async fx => {
  fs.writeFileSync(fx[source], value);
  const run = startRun(fx, [fx.work, fx.log, 'v', '10', '0']);
  const phase = idle ? 'busy-wait' : 'unknown-wait';
  const id = await until(() => { const m = phaseOf(fx); return m?.[1] === phase && m[2]; }, phase);
  await until(() => run.output().includes(reason.split(' ')[0]), reason + ' diagnostic', 5000);
  assert.equal(queueCli(fx, ['confirm-idle', '--run', id]).status, idle ? 1 : 0);
  if (idle) fs.writeFileSync(fx[source], idle);
  assert.equal((await run.exited).status, 0);
});

queueTest('Windows: confirm-idle re-checks — a run that became visible while the holder waited on an unknown state is not confirmable', async fx => {
  // 다시 보는 주기를 길게 둬 보유자가 'unknown-wait' 에 머무는 동안 확인 요청이 스스로 다시 판정하는지 본다.
  fx.env.EGOV_HEAVY_RUN_QUEUE_TIMING = JSON.stringify({ ...JSON.parse(FAST), recheckMs: 600_000 });
  fs.writeFileSync(fx.processesFile, 'fail');
  const run = startRun(fx, [fx.work, fx.log, 'r', '10', '0']);
  const waiting = await until(() => { const match = phaseOf(fx); return match?.[1] === 'unknown-wait' && match; }, 'unknown-wait');
  fs.writeFileSync(fx.processesFile, JSON.stringify([{ pid: 999_002, ppid: 1, name: 'java.exe', command: 'java GradleWorkerMain \'Gradle Test Executor 1\'' }]));
  const refused = queueCli(fx, ['confirm-idle', '--run', waiting[2]]);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /visible: gradle-test-worker|gradle-test-worker/);
  assert.equal(fs.existsSync(fx.log) && fs.readFileSync(fx.log, 'utf8').includes('start r'), false);
  fs.writeFileSync(fx.processesFile, 'fail');
  assert.equal(queueCli(fx, ['confirm-idle', '--run', waiting[2]]).status, 0, 'only the unknown reason is confirmable');
  assert.equal((await run.exited).status, 0);
});

queueTest('Windows: a waiting supervisor ends with its caller', async fx => {
  const holder = startRun(fx, [fx.work, fx.log, 'h', '60000', '0']);
  await until(() => phaseOf(fx)?.[1] === 'running', 'the holder running');
  const caller = spawn(process.execPath, ['-e', `require('node:child_process').spawnSync(process.execPath, [${JSON.stringify(QUEUE)}, 'run', '--kind', 'probe', '--', process.execPath, '-e', '0'], { stdio: 'ignore' })`],
    { cwd: fx.dir, env: fx.env, stdio: 'ignore' });
  fx.children.add(caller);
  await until(() => /대기: 1/.test(queueCli(fx, ['status']).stdout), 'one waiter');
  execFileSync('taskkill', ['/F', '/PID', String(caller.pid)], { stdio: 'ignore' });
  await until(() => /대기: 0/.test(queueCli(fx, ['status']).stdout), 'the waiter gone with its caller', 10_000);
  execFileSync('taskkill', ['/T', '/F', '/PID', String(holder.child.pid)], { stdio: 'ignore' });
});

windowsTest('Windows: a direct child killed from outside while the supervisor lives is not a verified end when its tree survives', async () => {
  const fx = fixture();
  let grandchild = null;
  try {
    const run = startRun(fx, [fx.work, fx.log, 'o', '60000', '0', 'orphan']);
    await until(() => fs.existsSync(`${fx.log}.o.pids`) && fs.existsSync(fx.log) && fs.readFileSync(fx.log, 'utf8').includes('start o'), 'the child with an orphan');
    const [childPid, orphanPid] = fs.readFileSync(`${fx.log}.o.pids`, 'utf8').split(' ').map(Number);
    grandchild = orphanPid;
    // 감독이 아니라 직접 자식만 끝낸다 — 감독은 살아 있고, 자식이 띄운 손자는 남는다.
    execFileSync('taskkill', ['/F', '/PID', String(childPid)], { stdio: 'ignore' });
    const result = await run.exited;
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /그 아래 프로세스 1개가 남아 있다/);
    assert.ok(fs.existsSync(path.join(fx.state, 'active.json')), 'a surviving tree keeps the marker');
    assert.match(fs.readFileSync(path.join(fx.state, 'log.jsonl'), 'utf8'), /"event":"tree-unverified"/);
    // 트리를 볼 수 없어도 끝나지 않은 것으로 본다.
    execFileSync('taskkill', ['/F', '/PID', String(orphanPid)], { stdio: 'ignore' });
    grandchild = null;
    fs.rmSync(path.join(fx.state, 'active.json'));
    const clean = startRun(fx, [fx.work, fx.log, 'b', '10', '0']);
    await clean.exited;
    assert.equal(fs.existsSync(path.join(fx.state, 'active.json')), false, 'a run whose tree is seen gone removes the marker');
    fs.writeFileSync(fx.treeFile, 'fail');
    await startRun(fx, [fx.work, fx.log, 'n', '10', '0']).exited;
    assert.ok(fs.existsSync(path.join(fx.state, 'active.json')), 'an unseen tree keeps the marker');
  } finally {
    if (grandchild) { try { execFileSync('taskkill', ['/F', '/PID', String(grandchild)], { stdio: 'ignore' }); } catch { /* 이미 끝났다 */ } }
    fx.cleanup();
  }
});

queueTest('Windows: a stopped engine without live-restore permits startup', async fx => {
  fs.writeFileSync(fx.dockerFile, JSON.stringify({ engineDown: true }));
  assert.equal((await startRun(fx, [fx.work, fx.log, 'i', '10', '0']).exited).status, 0);
});

for (const outcome of ['alive', 'confirmed', 'gone', 'unseen']) windowsTest(`Windows: orphan recheck when the middle parent ended first (${outcome})`, async () => {
  const fx = fixture();
  const marker = path.join(fx.state, 'active.json');
  fx.env.EGOV_HEAVY_RUN_QUEUE_TIMING = JSON.stringify({ ...JSON.parse(FAST), recheckMs: 3000 });
  let orphan = null;
  try {
    const run = startRun(fx, [fx.work, fx.log, 'k', '300', '0', 'cut']);
    await until(() => run.output().includes('소속 미확인') || run.child.exitCode !== null, 'orphan recheck');
    orphan = Number(fs.readFileSync(`${fx.log}.k.pids`, 'utf8'));
    assert.ok(fs.existsSync(marker), 'keep the marker during the recheck');
    assert.ok(Number.isInteger(orphan) && orphan > 0);
    if (outcome === 'gone' || outcome === 'unseen') {
      process.kill(orphan);
      orphan = null;
    }
    if (outcome === 'unseen') fs.writeFileSync(fx.treeFile, 'fail');
    const result = await run.exited;
    assert.equal(result.status, 0, result.output);
    assert.equal(fs.existsSync(marker), outcome !== 'gone', result.output);
    assert.match(result.output, /소속 미확인/);
    assert.doesNotMatch(result.output, /그 아래 프로세스/);
    const log = path.join(fx.state, 'log.jsonl');
    const events = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split(/\r?\n/).map(JSON.parse) : [];
    const end = events.find((entry) => entry.event === 'tree-unverified');
    assert.deepEqual(end?.orphanPids, outcome === 'gone' ? undefined : orphan ? [orphan] : []);
    if (orphan) {
      const next = startRun(fx, [fx.work, fx.log, 'next', '10', '0']);
      const id = await until(() => { const m = phaseOf(fx); return m?.[1] === 'unknown-wait' && m[2]; }, 'unattributed process', 12000);
      assert.match(queueCli(fx, ['status']).stdout, new RegExp('orphan.*' + orphan));
      assert.doesNotMatch(fs.readFileSync(fx.log, 'utf8'), /start next/);
      if (outcome === 'confirmed') assert.equal(queueCli(fx, ['confirm-idle', '--run', id]).status, 0);
      else { process.kill(orphan); orphan = null; }
      await until(() => next.child.exitCode !== null, 'orphan and tree gone', 20000);
      assert.equal((await next.exited).status, 0);
      assert.equal(fs.existsSync(marker), false);
    }
  } finally {
    if (orphan > 0) { try { process.kill(orphan); } catch { /* 이미 끝났다 */ } }
    fx.cleanup();
  }
});

test('a repository that cannot be read fails instead of running without the queue', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'heavy-run-queue-git-'));
  try {
    const env = { ...process.env, [ENV_TEST_ACTIVE]: '1' };
    delete env[ENV_LOCK];
    execFileSync('git', ['init', '-q', dir], { env, stdio: 'ignore' });
    // 잘못된 설정은 git 을 128 로 실패시키지만 '저장소 밖'은 아니다.
    const broken = { ...env, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.bare', GIT_CONFIG_VALUE_0: 'not-a-boolean' };
    // 정상 저장소 안에서 GIT_DIR 이 없는 경로를 가리키면 git 은 'not a git repository' 로 실패하지만 이것도 설정 오류다(Codex 44 지적 3).
    const misdirected = { ...env, GIT_DIR: path.join(dir, 'missing-git-dir') };
    for (const [label, badEnv] of [['bad config', broken], ['missing GIT_DIR', misdirected]]) {
      const classified = spawnSync(process.execPath, [QUEUE, 'classify'], { cwd: dir, env: badEnv, encoding: 'utf8' });
      if (WINDOWS) {
        assert.equal(classified.status, 1, `${label}: ${classified.stdout}`);
        assert.match(classified.stderr, /저장소를 확인하지 못했다/, label);
      } else {
        assert.equal(classified.stdout.trim(), 'direct', 'off Windows the queue never reads the repository');
      }
    }
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'heavy-run-queue-nogit-'));
    try {
      const plain = spawnSync(process.execPath, [QUEUE, 'classify'], { cwd: outside, env: { ...env, GIT_CEILING_DIRECTORIES: path.dirname(outside) }, encoding: 'utf8' });
      assert.equal(plain.stdout.trim(), 'direct', 'outside a repository the queue is not used');
    } finally { fs.rmSync(outside, { recursive: true, force: true }); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

function gitShell() {
  const located = spawnSync('git', ['--exec-path'], { encoding: 'utf8' }).stdout.trim();
  const gitRoot = path.resolve(located, '..', '..', '..');
  // Git 은 훅을 usr/bin/sh.exe 로 띄운다(실측). bin/sh.exe 는 그것을 띄우는 래퍼라 부모 관계가 한 단계 다르다.
  return [path.join(gitRoot, 'usr', 'bin', 'sh.exe'), path.join(gitRoot, 'bin', 'sh.exe')].find((candidate) => fs.existsSync(candidate));
}
const posix = (value) => value.replaceAll('\\', '/');

windowsTest('Windows: a running supervisor whose shell caller vanished ends the child tree and keeps the marker (unverified end)', async () => {
  const fx = fixture();
  try {
    const node = posix(process.execPath);
    const caller = spawn(gitShell(), ['-c', `exec "${node}" "${posix(QUEUE)}" run --kind probe -- "${node}" "${posix(fx.work)}" "${posix(fx.log)}" s 60000 0`],
      { cwd: fx.dir, env: fx.env, stdio: 'ignore' });
    fx.children.add(caller);
    await until(() => fs.existsSync(fx.log) && fs.readFileSync(fx.log, 'utf8').includes('start s'), 'the child running');
    execFileSync('taskkill', ['/F', '/PID', String(caller.pid)], { stdio: 'ignore' });
    await until(() => /보유자: 없음/.test(queueCli(fx, ['status']).stdout), 'the lock released', 15_000);
    assert.equal(fs.readFileSync(fx.log, 'utf8').includes('end s'), false, 'the child tree was ended, not waited for');
    assert.ok(fs.existsSync(path.join(fx.state, 'active.json')), 'an end the supervisor forced is not a verified end');
    assert.match(fs.readFileSync(path.join(fx.state, 'log.jsonl'), 'utf8'), /"event":"unverified-end"/);
  } finally { fx.cleanup(); }
});

windowsTest('Windows: the pre-push header re-runs the hook under a supervisor with the same stdin, argv and exit code', async () => {
  const fx = fixture();
  try {
    const hook = fs.readFileSync(path.join(ROOT, '.githooks', 'pre-push'), 'utf8').replace(/\r\n/g, '\n');
    const start = hook.indexOf('# [DEC-OPS-413]');
    const end = hook.indexOf('esac\n', start) + 'esac\n'.length;
    assert.ok(start > 0 && end > start, 'the queue header is in the hook');
    const header = hook.slice(start, end);
    fs.mkdirSync(path.join(fx.dir, 'scripts'));
    for (const file of ['heavy-run-queue.mjs', 'heavy-run-pipes.mjs']) fs.copyFileSync(path.join(HERE, file), path.join(fx.dir, 'scripts', file));
    fs.mkdirSync(path.join(fx.dir, '.githooks'));
    const out = path.join(fx.dir, 'hook.out');
    // 본문은 셸 내장 명령만 쓴다 — PowerShell 에서 띄운 시험(post-push)의 PATH 에는 Git 의 usr/bin(cat 등)이 없다. 실제 훅은 git 이 PATH 를 맞춘다.
    fs.writeFileSync(path.join(fx.dir, '.githooks', 'pre-push'), `#!/bin/sh\n${header}printf '%s|%s|%s|' "$EGOV_QUEUE_STATE" "$1" "\${${ENV_LOCK}:+token}" > hook.out\nwhile IFS= read -r line; do printf '%s\\n' "$line" >> hook.out; done\nexit 7\n`);
    const shell = gitShell();
    const refs = 'refs/heads/a 1111111111111111111111111111111111111111 refs/heads/a 2222222222222222222222222222222222222222\nrefs/heads/b 3333333333333333333333333333333333333333 refs/heads/b 0000000000000000000000000000000000000000\n';
    // PowerShell 에서 띄운 post-push 처럼 Git 의 usr/bin·bin 이 PATH 에 없어도 감독이 셸을 찾아야 한다(2026-11-10 post-push 에서 ENOENT).
    const pathKey = Object.keys(fx.env).find((key) => key.toLowerCase() === 'path');
    fx.env[pathKey] = fx.env[pathKey].split(path.delimiter).filter((entry) => !/[\\/]Git[\\/](?:usr[\\/])?bin[\\/]?$/i.test(entry)).join(path.delimiter);
    const result = spawnSync(shell, ['.githooks/pre-push', 'origin', 'https://example.invalid/space path.git'], { cwd: fx.dir, env: fx.env, input: refs, encoding: 'utf8' });
    assert.equal(result.status, 7, result.stderr);
    assert.equal(fs.readFileSync(out, 'utf8').replace(/\r\n/g, '\n'), `inside|origin|token|${refs}`);
    // 시험 밖 판정(direct)이면 감독 없이 그대로 본문으로 간다.
    const direct = spawnSync(shell, ['.githooks/pre-push', 'origin', 'x'], { cwd: fx.dir, env: { ...fx.env, [ENV_SWITCH]: 'off' }, input: refs, encoding: 'utf8' });
    assert.equal(direct.status, 7, direct.stderr);
    assert.equal(fs.readFileSync(out, 'utf8').replace(/\r\n/g, '\n'), `direct|origin||${refs}`);
    // 같은 저장소의 확인되지 않는 토큰이면 본문에 가지 않고 멈춘다.
    fs.rmSync(out);
    const forged = spawnSync(shell, ['.githooks/pre-push', 'origin', 'x'], { cwd: fx.dir, env: { ...fx.env, [ENV_LOCK]: `${fx.hash}:${'0'.repeat(32)}` }, input: refs, encoding: 'utf8' });
    assert.equal(forged.status, 1);
    assert.equal(fs.existsSync(out), false);
  } finally { fx.cleanup(); }
});

test('the heavy-run scan skips the caller ancestry, survives pid cycles and keeps only kind names', () => {
  const processes = [
    { pid: 1, ppid: 0, name: 'init', command: 'init' },
    { pid: 10, ppid: 1, name: 'node.exe', command: '"C:\\nodejs\\node.exe" scripts/verify.mjs --scope fast' },
    { pid: 11, ppid: 10, name: 'node.exe', command: 'node scripts/heavy-run-queue.mjs run --kind verify -- node scripts/verify.mjs --scope fast' },
    { pid: 20, ppid: 1, name: 'node.exe', command: 'node private-root/node_modules/vitest/vitest.mjs run' },
    { pid: 21, ppid: 1, name: 'java.exe', command: "java -cp private.jar worker.org.gradle.process.internal.worker.GradleWorkerMain 'Gradle Test Executor 3'" },
    { pid: 22, ppid: 1, name: 'node', command: 'node --test scripts/private.test.mjs' },
    { pid: 23, ppid: 1, name: 'node.exe', command: 'node scripts/regenerate.mjs --check' },
    { pid: 24, ppid: 1, name: 'node.exe', command: null },
  ];
  assert.deepEqual(heavyProcessKinds(processes, 11), ['gradle-test-worker', 'node-test', 'vitest']);
  const foreign = [
    { pid: 30, ppid: 1, name: 'node.exe', command: 'node D:\\wt-other\\scripts\\verify.mjs --scope full' },
    { pid: 31, ppid: 1, name: 'sh.exe', command: 'sh .githooks/pre-push origin private-remote' },
    { pid: 32, ppid: 1, name: 'node.exe', command: '"C:\\nodejs\\node.exe" "D:\\wt-x\\node_modules\\@playwright\\test\\cli.js" test --project=full-suite' },
    { pid: 33, ppid: 1, name: 'node', command: 'node scripts/verify-reusable-base.mjs --profile core' },
  ];
  assert.deepEqual(heavyProcessKinds([...processes, ...foreign], 11),
    ['gradle-test-worker', 'node-test', 'playwright', 'pre-push', 'reusable-base', 'verify', 'vitest']);
  const lookalikes = [
    { pid: 11, ppid: 1, name: 'node.exe', command: 'node scripts/verify.mjs --scope fast' },
    { pid: 50, ppid: 1, name: 'powershell.exe', command: "powershell -Command while (Get-CimInstance Win32_Process | ? { $_.CommandLine -match 'node --test .scripts|vitest|GradleWorkerMain|playwright test ' }) { sleep 5 }" },
    { pid: 51, ppid: 1, name: 'rg.exe', command: 'rg -n vitest frontend/src' },
    { pid: 52, ppid: 1, name: 'node.exe', command: 'node D:\\x\\node_modules\\@playwright\\test\\cli.js show-report' },
    { pid: 53, ppid: 1, name: 'node.exe', command: 'node D:\\x\\node_modules\\@playwright\\test\\cli.js install chromium' },
    { pid: 54, ppid: 1, name: 'java.exe', command: "java worker.org.gradle.process.internal.worker.GradleWorkerMain 'Gradle Worker Daemon 2'" },
    { pid: 55, ppid: 1, name: 'bash.exe', command: 'bash -c "until ! pgrep -f .githooks/pre-push; do sleep 5; done"' },
    { pid: 56, ppid: 1, name: 'node.exe', command: 'node scripts/x.mjs --test-reporter=tap' },
    { pid: 57, ppid: 1, command: 'node --test scripts/unnamed.test.mjs' },
  ];
  assert.deepEqual(heavyProcessKinds(lookalikes, 11), []);
  assert.equal(heavyProcessKinds(lookalikes.slice(1), 11), null, 'the caller must find its own entry');
  assert.equal(heavyProcessKinds([{ ...lookalikes[0], command: null }, ...lookalikes.slice(1)], 11), null);
  const elevated = { pid: 60, ppid: 1, name: 'java.exe', command: null };
  assert.equal(heavyProcessKinds([...lookalikes, elevated], 11), null);
  assert.deepEqual(heavyProcessKinds([...processes, elevated], 11), ['gradle-test-worker', 'node-test', 'vitest']);
  assert.deepEqual(heavyProcessKinds([...lookalikes, { pid: 61, ppid: 1, name: 'svchost.exe', command: null }], 11), []);
  const cycle = [{ pid: 40, ppid: 41, name: 'node', command: 'node verify-helper' },
    { pid: 41, ppid: 40, name: 'node', command: 'node node_modules/vitest/vitest.mjs run' }];
  assert.deepEqual(heavyProcessKinds(cycle, 40), []);
});

test('the real process listing shows this process with its executable and command line', () => {
  const self = listProcesses({ timeout: 120_000 }).find(entry => entry.pid === process.pid);
  assert.ok(self, 'the listing must contain the caller');
  assert.match(String(self.name), /^node(?:\.exe)?$/i);
  assert.equal(typeof self.command, 'string');
  assert.ok(Number.isInteger(self.ppid));
});

function pollingRetirementViolations({ hookSource, verifySource, pipesSource, verificationRecordExists }) {
  const violations = [];
  if (verificationRecordExists) violations.push('scripts/verification-record.mjs must remain removed');
  if (/verification-record\.mjs|build\/verification-runs/u.test(hookSource)) {
    violations.push('pre-push must not call verification-record.mjs or reference build/verification-runs');
  }
  if (/verification-record\.mjs|EGOV_VERIFICATION_RUN_ID|build\/verification-runs/u.test(verifySource)) {
    violations.push('verify.mjs must not import verification-record.mjs or emit EGOV_VERIFICATION_RUN_ID');
  }
  if (/createRun|noteTimeoutRerun|summarizeRuns|verification-runs|\.jsonl/u.test(pipesSource)) {
    violations.push('heavy-run-pipes.mjs must not retain JSONL recording functions or paths');
  }
  return violations;
}

test('DEC-OPS-436/437 retires verification-record.mjs and JSONL/CIM polling while preserving queue helpers (including H5 red proofs)', () => {
  for (const name of ['heavyProcessKinds', 'listProcesses', 'listProcessesAsync', 'waitingExclusions', 'waitingQueuePids']) {
    assert.equal(typeof heavyRunPipes[name], 'function', `${name} must remain exported in heavy-run-pipes`);
  }
  const current = {
    hookSource: fs.readFileSync(path.join(ROOT, '.githooks', 'pre-push'), 'utf8'),
    verifySource: fs.readFileSync(path.join(ROOT, 'scripts', 'verify.mjs'), 'utf8'),
    pipesSource: fs.readFileSync(path.join(HERE, 'heavy-run-pipes.mjs'), 'utf8'),
    verificationRecordExists: fs.existsSync(path.join(HERE, 'verification-record.mjs')),
  };
  assert.deepEqual(pollingRetirementViolations(current), []);
  assert.equal(pollingRetirementViolations({ ...current, verificationRecordExists: true }).length, 1);
  assert.equal(pollingRetirementViolations({ ...current, hookSource: `${current.hookSource}\nnode scripts/verification-record.mjs begin\n` }).length, 1);
  assert.equal(pollingRetirementViolations({ ...current, verifySource: `${current.verifySource}\nimport { createRun } from './verification-record.mjs';\n` }).length, 1);
  assert.equal(pollingRetirementViolations({ ...current, pipesSource: `${current.pipesSource}\nbuild/verification-runs\n` }).length, 1);
});
