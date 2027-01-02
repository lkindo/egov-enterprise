import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { startRequirementsServer } from './server.mjs';
import { verifyRequirementsWorkspace } from '../../scripts/export-deliverables-workspace.mjs';

const context = { snapshotDigest: 'server-test-context', capabilities: [], screens: [], interfaces: [], tables: [], gates: [], modules: [], presets: [] };
async function fixture(t) {
  const workspace = mkdtempSync(join(tmpdir(), 'requirements-server-test-'));
  const app = await startRequirementsServer({ workspace, port: 0, contextProvider: async () => context, staticAssets: { '/': { type: 'text/html', bytes: '<!doctype html><title>synthetic transport fixture</title>' } } });
  t.after(async () => { await app.close(); rmSync(workspace, { recursive: true, force: true }); });
  app.testWorkspace = workspace;
  return app;
}
async function session(app) {
  const response = await fetch(`${app.url}/api/session`, { headers: { 'x-requirements-launch': app.launchSecret } });
  assert.equal(response.status, 200);
  return { token: (await response.json()).token, cookie: response.headers.get('set-cookie').split(';')[0] };
}
test('authenticated private input persists patterns with safe notices; unauthenticated state remains denied', async t => {
  const app = await fixture(t), auth = await session(app);
  const response = await fetch(`${app.url}/api/action`, { method: 'POST', headers: { 'x-workspace-token': auth.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ revision: app.store.read().revision, action: 'project.save', payload: { code: 'SYNTHETIC', name: '연락처 person@example.invalid', institution: '합성 기관', baselineProfile: '' } }) });
  assert.equal(response.status, 200);
  const state = await response.json();
  assert.match(state.backlog.project.name, /person@example.invalid/);
  assert.ok(state.sensitivityWarnings.some(warning => warning.kind === 'email-address'));
  assert.doesNotMatch(JSON.stringify(state.sensitivityWarnings), /person@/);
  assert.equal((await fetch(`${app.url}/api/state`)).status, 403);
});
test('session requires launch proof and supports reload with HttpOnly Strict session cookie', async t => {
  const app = await fixture(t);
  assert.equal((await fetch(`${app.url}/api/session`)).status, 403);
  const auth = await session(app);
  const response = await fetch(`${app.url}/api/session`, { headers: { cookie: auth.cookie } });
  assert.ok((await response.json()).token === auth.token, 'reload must resolve the same API credential');
  const unauth = await fetch(`${app.url}/api/state`);
  assert.equal(unauth.status, 403);
  const state = await fetch(`${app.url}/api/state`, { headers: { 'x-workspace-token': auth.token } });
  assert.equal(state.status, 200);
  assert.equal((await state.json()).backlog.businessRequirements.length, 0);
});
test('reload cookies are independent opaque session handles and reject forged or foreign handles', async t => {
  const app = await fixture(t), other = await fixture(t);
  const first = await session(app), second = await session(app);
  assert.ok(first.cookie !== second.cookie, 'each bootstrap must issue a separate opaque handle');
  for (const auth of [first, second]) {
    const value = auth.cookie.slice(auth.cookie.indexOf('=') + 1);
    assert.ok(/^[A-Za-z0-9_-]{43}$/.test(value), 'handle must use the 32-byte base64url format');
    assert.ok(value !== auth.token, 'cookie must not contain the API credential');
    assert.ok(value !== app.launchSecret, 'cookie must not contain the launch proof');
    const response = await fetch(`${app.url}/api/session`, { headers: { cookie: auth.cookie } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('set-cookie'), null, 'resuming must retain the existing handle');
    assert.ok((await response.json()).token === auth.token, 'both independent handles must resolve their API credential');
  }
  const name = first.cookie.split('=')[0];
  const forged = `${name}=${'x'.repeat(43)}`;
  assert.equal((await fetch(`${app.url}/api/session`, { headers: { cookie: forged } })).status, 403);
  const renewed = await fetch(`${app.url}/api/session`, { headers: { 'x-requirements-launch': app.launchSecret, cookie: forged } });
  assert.equal(renewed.status, 200);
  assert.ok(renewed.headers.get('set-cookie')?.split(';')[0] !== forged, 'launch proof must issue a fresh handle instead of adopting caller input');
  assert.ok(/; HttpOnly; SameSite=Strict; Path=\/$/.test(renewed.headers.get('set-cookie') ?? ''), 'the handle must remain in an HttpOnly Strict cookie');
  assert.ok(/; Secure(?:;|$)/.test(renewed.headers.get('set-cookie') ?? ''), 'the session handle must use the default Secure cookie policy');
  assert.equal((await fetch(`${app.url}/api/session`, { headers: { cookie: forged } })).status, 403, 'forged handle must remain invalid after bootstrap');
  assert.equal((await fetch(`${other.url}/api/session`, { headers: { cookie: first.cookie } })).status, 403);
  assert.equal((await fetch(`${app.url}/api/state`, { headers: { cookie: first.cookie } })).status, 403, 'a reload cookie cannot replace the API header token');
});
test('cross-origin writes, host rebinding, forwarded headers, content type and oversized body rejected', async t => {
  const app = await fixture(t), auth = await session(app);
  const endpoint = `${app.url}/api/action`, base = { 'x-workspace-token': auth.token, 'Content-Type': 'application/json' };
  for (const headers of [{ ...base, Origin: 'https://evil.invalid' }, { ...base, 'X-Forwarded-For': '127.0.0.1' }, { ...base, 'Sec-Fetch-Site': 'cross-site' }]) {
    assert.equal((await fetch(endpoint, { method: 'POST', headers, body: '{}' })).status, 403, Object.keys(headers).join(','));
  }
  const rebound = await new Promise((resolve, reject) => { const call = request(endpoint, { method: 'POST', headers: { ...base, Host: 'evil.invalid' } }, response => { response.resume(); response.on('end', () => resolve(response.statusCode)); }); call.on('error', reject); call.end('{}'); });
  assert.equal(rebound, 403);
  assert.equal((await fetch(endpoint, { method: 'POST', headers: { 'x-workspace-token': auth.token }, body: '{}' })).status, 415);
  assert.equal((await fetch(endpoint, { method: 'POST', headers: base, body: JSON.stringify({ value: 'x'.repeat(4 * 1024 ** 2 + 1) }) })).status, 413);
});
test('a link on another site may open the two entry pages, and nothing else', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'requirements-server-test-'));
  const page = { type: 'text/html', bytes: '<!doctype html><title>synthetic transport fixture</title>' };
  const app = await startRequirementsServer({ workspace, port: 0, contextProvider: async () => context, staticAssets: { '/': page, '/index.html': page, '/studio.html': page, '/studio.js': { type: 'text/javascript', bytes: '' } } });
  t.after(async () => { await app.close(); rmSync(workspace, { recursive: true, force: true }); });
  // The launch links are opened from wherever the CLI output is shown; a web terminal makes that a cross-site navigation.
  const navigate = path => new Promise((resolve, reject) => { const call = request(`${app.url}${path}`, { headers: { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' } }, response => { response.resume(); response.on('end', () => resolve(response.statusCode)); }); call.on('error', reject); call.end(); });
  assert.deepEqual([await navigate('/'), await navigate('/index.html'), await navigate('/studio.html')], [200, 200, 200]);
  assert.deepEqual([await navigate('/studio.js'), await navigate('/api/session')], [403, 403]);
});
test('revision CAS protects actual disk and arbitrary paths/actions are unavailable', async t => {
  const app = await fixture(t), auth = await session(app);
  const headers = { 'x-workspace-token': auth.token, 'Content-Type': 'application/json' };
  const state = await (await fetch(`${app.url}/api/state`, { headers })).json();
  const input = { revision: state.revision, action: 'project.save', payload: { code: 'PRJ-1', name: '합성 검증', institution: '검증기관', baselineProfile: 'core' } };
  assert.equal((await fetch(`${app.url}/api/action`, { method: 'POST', headers, body: JSON.stringify(input) })).status, 200);
  assert.equal((await fetch(`${app.url}/api/action`, { method: 'POST', headers, body: JSON.stringify(input) })).status, 409);
  assert.equal((await fetch(`${app.url}/api/artifacts/no-such-file`, { headers })).status, 404);
  assert.equal((await fetch(`${app.url}/.env`, { headers })).status, 404);
  assert.equal((await fetch(`${app.url}/?path=backlog.json`, { headers })).status, 404);
});

test('validation and CSV diagnostics reach the UI as safe 400 errors without discarding persisted data', async t => {
  const app = await fixture(t), auth = await session(app), headers = { 'x-workspace-token': auth.token, 'Content-Type': 'application/json' };
  const state = await (await fetch(`${app.url}/api/state`, { headers })).json();
  const post = (action, payload) => fetch(`${app.url}/api/action`, { method: 'POST', headers, body: JSON.stringify({ revision: state.revision, action, payload }) });
  const invalid = await post('source.save', { id: 'SRC-1', title: '검증 자료', sourceType: 'not-valid', clauses: [] });
  assert.equal(invalid.status, 400);
  assert.ok((await invalid.json()).errors.length > 0);
  const csv = await post('sheets.import', { requirements: 'wrong\nheader', workItems: 'wrong\nheader' });
  assert.equal(csv.status, 400);
  const diagnostic = await csv.json();
  assert.equal(diagnostic.code, 'CSV_IMPORT_INVALID');
  assert.ok(diagnostic.errors.length > 0);
  assert.equal((await app.engine.state()).revision, state.revision);
  const sensitive = await post('source.save', { id: 'SRC-1', title: '비식별 전 자료', sourceType: 'interview', clauses: [{ id: 'C-1', text: 'person@example.invalid' }] });
  const hints = await sensitive.json();
  assert.equal(hints.code, 'BACKLOG_INVALID', 'sensitive content cannot bypass missing source metadata');
  assert.ok(hints.errors.length);
  assert.doesNotMatch(JSON.stringify(hints), /person@example/);
});

test('external edits show only the trusted read-only snapshot and cannot be overwritten', async t => {
  const app = await fixture(t), auth = await session(app), headers = { 'x-workspace-token': auth.token, 'Content-Type': 'application/json' };
  const trusted = await app.engine.state(), file = join(app.testWorkspace, 'backlog.json');
  const foreign = JSON.parse(readFileSync(file, 'utf8')); foreign.project.name = '외부 수정본';
  writeFileSync(file, JSON.stringify(foreign));
  const response = await fetch(`${app.url}/api/state`, { headers });
  assert.equal(response.status, 200);
  const state = await response.json();
  assert.equal(state.readOnly, true);
  assert.equal(state.backlog.project.name, trusted.backlog.project.name);
  const rejected = await fetch(`${app.url}/api/action`, { method: 'POST', headers, body: JSON.stringify({ revision: trusted.revision, action: 'project.save', payload: { code: 'PRJ-1', name: '덮어쓰기 시도' } }) });
  assert.equal(rejected.status, 409);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).project.name, '외부 수정본');
});

test('UI to CLI to UI preserves context and explicitly reconciles a newer CLI snapshot', async t => {
  const app = await fixture(t), workspace = app.testWorkspace;
  assert.equal(JSON.parse(readFileSync(join(workspace, 'context.snapshot.json'), 'utf8')).snapshotDigest, context.snapshotDigest);
  await app.close();
  const newer = { ...context, snapshotDigest: 'newer-cli-context' };
  await verifyRequirementsWorkspace(process.cwd(), workspace, { contextSnapshot: newer, refreshContext: true });
  const reopened = await startRequirementsServer({ workspace, port: 0, contextProvider: async () => newer, staticAssets: {} });
  try {
    const before = await reopened.engine.state();
    assert.equal(before.contextChanged, true);
    assert.equal(before.contextConflict, true);
    const after = await reopened.engine.action(before.revision, 'context.refresh', {});
    assert.equal(after.contextChanged, false);
    assert.equal(after.context.snapshotDigest, newer.snapshotDigest);
    assert.equal(JSON.parse(readFileSync(join(workspace, 'context.snapshot.json'), 'utf8')).snapshotDigest, newer.snapshotDigest);
  } finally { await reopened.close(); }
});

test('resume sessions evict oldest entries beyond 32 and CONTEXT_CHANGED/WORKSPACE_BUSY return Korean messages', async t => {
  const app = await fixture(t);
  const openSession = async () => {
    const response = await fetch(`${app.url}/api/session`, { headers: { 'x-requirements-launch': app.launchSecret } });
    assert.equal(response.status, 200);
    return { token: (await response.json()).token, cookie: response.headers.get('set-cookie').split(';')[0] };
  };
  const sessions = [];
  for (let i = 0; i < 33; i++) sessions.push(await openSession());
  assert.equal((await fetch(`${app.url}/api/session`, { headers: { Cookie: sessions[0].cookie } })).status, 403);
  assert.equal((await fetch(`${app.url}/api/session`, { headers: { Cookie: sessions[1].cookie } })).status, 200);
  assert.equal((await fetch(`${app.url}/api/session`, { headers: { Cookie: sessions[32].cookie } })).status, 200);

  const originalAction = app.engine.action;
  app.engine.action = async () => { throw Object.assign(new Error('CONTEXT_CHANGED'), { code: 'CONTEXT_CHANGED' }); };
  try {
    const headers = { 'x-workspace-token': sessions[32].token, 'Content-Type': 'application/json' };
    const ctxResp = await fetch(`${app.url}/api/action`, { method: 'POST', headers, body: JSON.stringify({ revision: 'r1', action: 'project.save', payload: {} }) });
    assert.equal(ctxResp.status, 400);
    assert.match((await ctxResp.json()).message, /저장소 기준 정보가 변경되었습니다/u);

    let release;
    let markEntered;
    const entered = new Promise(resolve => { markEntered = resolve; });
    app.engine.action = () => new Promise(resolve => { release = resolve; markEntered(); });
    const first = fetch(`${app.url}/api/action`, { method: 'POST', headers, body: JSON.stringify({ revision: 'r1', action: 'project.save', payload: {} }) });
    await entered;
    const busyResp = await fetch(`${app.url}/api/action`, { method: 'POST', headers, body: JSON.stringify({ revision: 'r1', action: 'project.save', payload: {} }) });
    assert.equal(busyResp.status, 409);
    assert.match((await busyResp.json()).message, /다른 작업이 진행 중입니다/u);
    release({ ok: true });
    assert.equal((await first).status, 200);
  } finally {
    app.engine.action = originalAction;
  }
});
