/**
 * 지속 배포 수신기(scripts/deploy-receiver.sh)의 결정 시험. 2026-12-06 #1290 배포 사고(→ #1294)처럼 수신기의 판정이 틀리면
 * 서버에 바로 나가지만, 그 판정을 실행해 본 시험이 없었다.
 *
 * 수신기 사본의 서버 경로(/opt/egov-service, /etc/egov-service)와 GitHub 소유자 판정만 임시 경로로 바꾸고, 로컬 git 원격과
 * 가짜 docker·가짜 deploy.sh 로 실제 판정 — main 조상 검사, 첫 배포는 main 끝만, 과거 커밋 건너뜀, 멈춤 파일, 잠금,
 * 실패 시 기록 보존·직전 가동본 자동 되돌리기, --restore — 을 돌린다. bash·git·jq·flock 이 있는 Linux 에서 돈다(CI 는 ubuntu).
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const RECEIVER = readFileSync(new URL('./deploy-receiver.sh', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const OWNER = 'test-owner';
const missingTools = ['bash', 'git', 'jq', 'flock', 'timeout'].filter(tool => spawnSync('bash', ['-c', `command -v ${tool}`]).status !== 0);
// 수신기는 Linux 서버·러너에서만 돈다. 건너뛰기는 플랫폼으로만 정한다 — Linux 에서 도구가 빠졌다고 건너뛰면 판정 시험이
//   0건인 채 초록이 되므로, 도구 부재는 fixture 가 붉힌다.
const skip = process.platform !== 'linux' ? 'needs Linux bash with git, jq, flock, timeout' : false;

/** 서버 경로·소유자 판정·잠금 대기만 바꾼다. 앵커가 없으면 수신기가 바뀐 것이니 시험도 함께 고친다. */
function receiverCopy(root) {
  const replace = (text, from, to) => {
    assert.ok(text.includes(from), `receiver anchor missing: ${from}`);
    return text.replace(from, to);
  };
  let text = RECEIVER;
  text = replace(text, 'SERVICE_ROOT=/opt/egov-service', `SERVICE_ROOT=${root}/service`);
  text = replace(text, 'ENV_FILE=/etc/egov-service/deploy.env', `ENV_FILE=${root}/deploy.env`);
  text = replace(text, 'OWNER=$(git -C "$SOURCE_DIR" remote get-url origin', `OWNER=${OWNER} #$(git -C "$SOURCE_DIR" remote get-url origin`);
  text = replace(text, 'flock -w 1800 9', 'flock -w 2 9');
  const path = join(root, 'receiver.sh');
  writeFileSync(path, text);
  chmodSync(path, 0o755);
  return path;
}

const FAKE_DOCKER = `#!/bin/bash
echo "$*" >> "$FAKE_ROOT/docker.log"
case "$*" in
  login*) cat > /dev/null ;;
  *" ps -a -q db") printf '%s' "\${FAKE_DB_CONTAINER:-}" ;;
  *"config --format json") echo '{"volumes":{"postgres_data":{"name":"egov_postgres_data"}}}' ;;
  "volume ls -q") printf '%s' "\${FAKE_VOLUMES:-}" ;;
  *" ps -a -q edge") echo edge-id ;;
  "inspect edge-id "*) [ "$FAKE_EDGE_HEALTH" != error ] || exit 1; echo "\${FAKE_EDGE_HEALTH:-running healthy}" ;;
  inspect*) echo true ;;
  *"exec -T db"*) echo DUMP ;;
  *"--force-recreate --wait edge")
    rev=$(git -C "$FAKE_ROOT/service/src" rev-parse HEAD)
    echo "edge template $rev" >> "$FAKE_ROOT/docker.log"
    case " \${FAKE_EDGE_FAIL:-} " in *" $rev "*) echo "edge unhealthy at $rev" >&2; exit 1 ;; esac ;;
  *"--force-recreate edge")
    echo "edge template $(git -C "$FAKE_ROOT/service/src" rev-parse HEAD)" >> "$FAKE_ROOT/docker.log" ;;
esac
exit 0
`;

// 각 커밋에 실리는 가짜 deploy.sh — 받은 매니페스트의 커밋을 남기고 FAKE_DEPLOY_FAIL 에 그 커밋이 들어 있으면 실패한다.
// docker 기록에도 한 줄 남겨 edge 다시 만들기와의 앞뒤를 볼 수 있게 한다. 가짜 docker 는 edge 를 다시 만들 때 그 순간 체크아웃된
// 커밋(edge 가 읽을 템플릿)을 함께 남긴다.
const FAKE_DEPLOY = `#!/bin/bash
rev=$(jq -r .revision "$1")
echo "$rev" >> "$FAKE_ROOT/deploys.log"
echo "deploy.sh $rev" >> "$FAKE_ROOT/docker.log"
case " \${FAKE_DEPLOY_FAIL:-} " in *" $rev "*) echo "health check failed for $rev" >&2; exit 1 ;; esac
exit 0
`;

function git(cwd, ...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}

function fixture(t) {
  assert.deepEqual(missingTools, [], `수신기 판정 시험에 필요한 도구가 없다: ${missingTools.join(', ')}`);
  const root = mkdtempSync(join(tmpdir(), 'egov-deploy-receiver-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'bin'));
  writeFileSync(join(root, 'bin/docker'), FAKE_DOCKER);
  chmodSync(join(root, 'bin/docker'), 0o755);
  writeFileSync(join(root, 'deploy.env'), 'MAIL_HOST=mail.example.invalid\n# comment\n');
  git(root, 'init', '-q', '--bare', '-b', 'main', 'origin.git');
  const work = join(root, 'work');
  git(root, 'clone', '-q', join(root, 'origin.git'), work);
  mkdirSync(join(work, 'scripts'), { recursive: true });
  mkdirSync(join(work, 'config/edge'), { recursive: true });
  writeFileSync(join(work, 'scripts/deploy.sh'), FAKE_DEPLOY);
  chmodSync(join(work, 'scripts/deploy.sh'), 0o755);
  const commit = (message, migration) => {
    writeFileSync(join(work, 'config/edge/default.conf.template'), `# ${message}\n`);
    if (migration) {
      mkdirSync(join(work, 'api-server/src/main/resources/db/migration'), { recursive: true });
      writeFileSync(join(work, 'api-server/src/main/resources/db/migration', migration), 'SELECT 1;\n');
    }
    git(work, 'add', '-A');
    git(work, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', message);
    return git(work, 'rev-parse', 'HEAD');
  };
  const pushMain = () => git(work, 'push', '-q', 'origin', 'HEAD:main');
  const c1 = commit('c1'); const c2 = commit('c2'); const c3 = commit('c3'); pushMain();
  git(work, 'checkout', '-q', '-b', 'side', c2);
  const side = commit('side');
  git(work, 'push', '-q', 'origin', 'side');
  git(work, 'checkout', '-q', 'main');
  mkdirSync(join(root, 'service'));
  git(root, 'clone', '-q', join(root, 'origin.git'), join(root, 'service/src'));
  const receiver = receiverCopy(root);
  const env = (extra = {}) => ({ ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, FAKE_ROOT: root, ...extra });
  const manifest = (revision, owner = OWNER) => JSON.stringify({ schemaVersion: 1, revision,
    apiImage: `ghcr.io/${owner}/egov-api@sha256:${'a'.repeat(64)}`, frontendImage: `ghcr.io/${owner}/egov-frontend@sha256:${'b'.repeat(64)}` });
  const deploy = (revision, extra = {}, owner) => spawnSync('bash', [receiver], { input: `token\n${manifest(revision, owner)}`, encoding: 'utf8', env: env(extra) });
  const restore = (target, extra = {}) => spawnSync('bash', [receiver, '--restore', target], { encoding: 'utf8', env: env(extra) });
  const state = () => existsSync(join(root, 'service/deploy-state.json')) ? JSON.parse(readFileSync(join(root, 'service/deploy-state.json'), 'utf8')) : null;
  const deploys = () => existsSync(join(root, 'deploys.log')) ? readFileSync(join(root, 'deploys.log'), 'utf8').trim().split('\n') : [];
  /** 앱 전환(deploy.sh)과 edge 다시 만들기(그때 체크아웃된 템플릿의 커밋)를 일어난 순서대로. */
  const steps = () => readFileSync(join(root, 'docker.log'), 'utf8').trim().split('\n').flatMap(line => {
    if (line.startsWith('deploy.sh ') || line.startsWith('edge template ')) return [line];
    if (line.endsWith('--force-recreate --wait edge')) return ['edge recreate --wait'];
    return line.endsWith('--force-recreate edge') ? ['edge recreate'] : [];
  });
  const addMain = (message, migration) => { const sha = commit(message, migration); pushMain(); return sha; };
  return { root, c1, c2, c3, side, deploy, restore, state, deploys, steps, addMain };
}

test('첫 배포는 main 끝 커밋만 받고, main 에 없는 커밋과 다른 소유자의 이미지는 거부한다', { skip }, (t) => {
  const f = fixture(t);
  const older = f.deploy(f.c2);
  assert.notEqual(older.status, 0);
  assert.match(older.stderr, /첫 배포는 main 끝 커밋만/);
  const side = f.deploy(f.side);
  assert.notEqual(side.status, 0);
  assert.match(side.stderr, /main 에 없는 커밋/);
  const foreign = f.deploy(f.c3, {}, 'someone-else');
  assert.notEqual(foreign.status, 0);
  assert.match(foreign.stderr, /이 저장소의 이미지가 아닙니다/);
  assert.equal(f.state(), null, '거부한 배포는 기록을 만들지 않는다');
  assert.deepEqual(f.deploys(), [], '거부한 배포는 deploy.sh 에 닿지 않는다');

  const first = f.deploy(f.c3);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(f.state().current.revision, f.c3);
  assert.equal(f.state().highWater, f.c3);
});

test('이미 배포한 커밋보다 과거 커밋은 건너뛰고, 더 새 커밋은 받아 직전 가동본을 기록한다', { skip }, (t) => {
  const f = fixture(t);
  assert.equal(f.deploy(f.c3).status, 0);
  const past = f.deploy(f.c2);
  assert.equal(past.status, 0, past.stderr);
  assert.match(past.stdout, /건너뜀/);
  assert.deepEqual(f.deploys(), [f.c3], '과거 커밋은 deploy.sh 에 닿지 않는다');

  const c4 = f.addMain('c4');
  assert.equal(f.deploy(c4).status, 0);
  assert.equal(f.state().current.revision, c4);
  assert.equal(f.state().previous.revision, f.c3);
  assert.equal(f.state().highWater, c4);

  const back = f.restore('previous');
  assert.equal(back.status, 0, back.stderr);
  assert.deepEqual(f.deploys(), [f.c3, c4, f.c3]);
  assert.deepEqual(f.steps().slice(-3), [`deploy.sh ${f.c3}`, 'edge recreate --wait', `edge template ${f.c3}`],
    '되돌리기도 앱을 먼저 되돌리고 그 커밋의 템플릿으로 edge 를 다시 만든다');
  assert.equal(f.state().current.revision, f.c3);
  assert.equal(f.state().previous.revision, c4);
  assert.equal(f.state().highWater, c4, '되돌려도 가장 새 배포 커밋은 그대로다 — 다음 자동 배포가 과거로 가지 않는다');

  // 되돌리기의 앱 전환(이미지 받기·사전 검증 포함)이 실패하면 가동 중인 edge 를 건드리지 않는다.
  const before = f.steps().length;
  const blocked = f.restore('previous', { FAKE_DEPLOY_FAIL: c4 });
  assert.notEqual(blocked.status, 0);
  assert.deepEqual(f.steps().slice(before), [`deploy.sh ${c4}`]);
  assert.equal(f.state().current.revision, f.c3, '실패한 되돌리기는 기록을 바꾸지 않는다');
});

test('멈춤 파일·앞선 배포의 잠금이 있으면 배포하지 않는다', { skip }, async (t) => {
  const f = fixture(t);
  writeFileSync(join(f.root, 'service/deploy.hold'), '');
  const held = f.deploy(f.c3);
  assert.notEqual(held.status, 0);
  assert.match(held.stderr, /자동 배포를 멈춰/);
  rmSync(join(f.root, 'service/deploy.hold'));

  const holder = spawn('flock', [join(f.root, 'service/deploy.lock'), 'sleep', '6']);
  t.after(() => holder.kill());
  await new Promise(resolve => setTimeout(resolve, 500));
  const locked = f.deploy(f.c3);
  assert.notEqual(locked.status, 0);
  assert.match(locked.stderr, /앞선 배포가/);
  assert.equal(f.state(), null);
});

test('배포가 실패하면 기록을 그대로 두고 직전 가동본으로 자동으로 되돌린다', { skip }, (t) => {
  const f = fixture(t);
  assert.equal(f.deploy(f.c3).status, 0);
  const c4 = f.addMain('c4');
  const failed = f.deploy(c4, { FAKE_DEPLOY_FAIL: c4 });
  assert.notEqual(failed.status, 0, '실패한 배포는 실패로 끝난다');
  assert.match(failed.stderr, /직전 가동본/);
  assert.deepEqual(f.deploys(), [f.c3, c4, f.c3], '실패한 커밋 다음에 가동본을 다시 올린다');
  assert.deepEqual(f.steps().slice(-2), [`deploy.sh ${c4}`, `deploy.sh ${f.c3}`], '앱 전환에서 실패하면 edge 는 건드리지 않는다');
  assert.equal(f.state().current.revision, f.c3);
  assert.equal(f.state().highWater, f.c3, '실패한 커밋은 가장 새 배포로 기록하지 않는다');

  // 마이그레이션이 든 전환은 DB 가 이미 앞으로 갔을 수 있어 앱만 되돌리지 않는다(DB 먼저 — continuous-deploy.md 4.1).
  const c5 = f.addMain('c5', 'V9_1__probe.sql');
  const migrated = f.deploy(c5, { FAKE_DEPLOY_FAIL: c5 });
  assert.notEqual(migrated.status, 0);
  assert.match(migrated.stderr, /마이그레이션이 있어/);
  assert.deepEqual(f.deploys(), [f.c3, c4, f.c3, c5], '가동본을 다시 올리지 않는다');
  assert.equal(f.state().current.revision, f.c3);

  // 첫 배포는 되돌릴 가동본이 없다 — 실패로 끝나고 기록을 만들지 않는다.
  const fresh = fixture(t);
  const firstFailed = fresh.deploy(fresh.c3, { FAKE_DEPLOY_FAIL: fresh.c3 });
  assert.notEqual(firstFailed.status, 0);
  assert.deepEqual(fresh.deploys(), [fresh.c3]);
  assert.equal(fresh.state(), null);
});

test('앱은 떴는데 edge 를 다시 만들지 못해도 배포 실패로 보고, 직전 템플릿의 edge 부터 세운 뒤 가동본으로 되돌린다', { skip }, (t) => {
  const f = fixture(t);
  assert.equal(f.deploy(f.c3).status, 0);
  const c4 = f.addMain('c4');
  const failed = f.deploy(c4, { FAKE_EDGE_FAIL: c4 });
  assert.notEqual(failed.status, 0, 'edge 가 뜨지 않은 배포는 실패로 끝난다');
  assert.deepEqual(f.steps().slice(-6),
    [`deploy.sh ${c4}`, 'edge recreate --wait', `edge template ${c4}`, 'edge recreate', `edge template ${f.c3}`, `deploy.sh ${f.c3}`],
    '깨진 edge 를 직전 템플릿으로 먼저 다시 만들고 앱을 되돌린다');
  assert.equal(f.state().current.revision, f.c3, '기록은 실제로 도는 가동본을 가리킨다');
  assert.equal(f.state().highWater, f.c3);
  assert.match(failed.stderr, /edge 를 다시 만들지 못했습니다/);
  assert.match(failed.stderr, /직전 가동본\([0-9a-f]{12}\)으로 되돌렸습니다/);

  // 마이그레이션이 든 전환은 edge 만 실패해도 앱을 자동으로 되돌리지 않는다 — DB 가 이미 앞으로 갔다.
  const c5 = f.addMain('c5', 'V9_1__probe.sql');
  const migrated = f.deploy(c5, { FAKE_EDGE_FAIL: c5 });
  assert.notEqual(migrated.status, 0);
  assert.match(migrated.stderr, /마이그레이션이 있어/);
  assert.deepEqual(f.steps().slice(-3), [`deploy.sh ${c5}`, 'edge recreate --wait', `edge template ${c5}`], '가동본을 다시 올리지 않는다');
  assert.equal(f.state().current.revision, f.c3);
  const before = f.steps().length;
  for (const health of ['error', 'created -', 'dead -']) {
    assert.notEqual(f.restore('deployed', { FAKE_EDGE_HEALTH: health }).status, 0);
    assert.deepEqual(f.steps().slice(before), [], health);
  }
  for (const health of ['running unhealthy', 'restarting starting', 'exited -']) {
    const offset = f.steps().length;
    const recovered = f.restore('deployed', { FAKE_EDGE_HEALTH: health });
    assert.equal(recovered.status, 0, recovered.stderr);
    assert.deepEqual(f.steps().slice(offset), ['edge recreate', `edge template ${f.c3}`, `deploy.sh ${f.c3}`], health);
  }
});

test('DEPLOY_DB_MODE=managed 는 번들 DB 덤프를 건너뛰고 managed 오버레이를 overlay 앞에 결합하며, 잘못된 모드는 거부한다', { skip }, (t) => {
  const f = fixture(t);
  writeFileSync(join(f.root, 'deploy.env'), 'MAIL_HOST=mail.example.invalid\nDEPLOY_DB_MODE=managed\nDEPLOY_COMPOSE_OVERLAY=docker-compose.extra.yml\n');
  const managed = f.deploy(f.c3);
  assert.equal(managed.status, 0, managed.stderr);
  const dockerLog = readFileSync(join(f.root, 'docker.log'), 'utf8');
  assert.doesNotMatch(dockerLog, /ps -a -q db|exec -T db|volume ls -q/);
  assert.match(dockerLog, /-f docker-compose\.prod\.yml -f docker-compose\.managed-db\.yml -f docker-compose\.extra\.yml/);
  assert.equal(f.state().current.revision, f.c3);

  const fBad = fixture(t);
  writeFileSync(join(fBad.root, 'deploy.env'), 'MAIL_HOST=mail.example.invalid\nDEPLOY_DB_MODE=sqlite\n');
  const bad = fBad.deploy(fBad.c3);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /DEPLOY_DB_MODE 는 bundled 또는 managed/);
  assert.equal(existsSync(join(fBad.root, 'docker.log')), false, '잘못된 모드는 docker 에 닿지 않는다');
  assert.deepEqual(fBad.deploys(), []);
});

test('deploy.sh 는 마이그레이션이 바뀌었거나 가동본을 믿을 수 없을 때만 API 시작 유예를 늘린다', { skip }, (t) => {
  const f = fixture(t);
  const read = name => readFileSync(new URL(name, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const source = read('./deploy.sh');
  const start = source.indexOf('if [ -z "${API_HEALTH_START_PERIOD:-}" ]; then'), end = source.indexOf('\nfi\n', start) + 4;
  assert.ok(start > 0 && end > start && end < source.indexOf('up --no-build -d --wait'), '기동 전에 유예를 정한다');
  // 가짜 조회는 형식 문자열의 자리를 채워 돌려준다(형식이 틀리면 자리가 남는다). 고른 값은 compose 처럼 자식 프로세스에서 읽는다.
  const grace = (running, revision, preset) => {
    const [health = '', label = '', period = '45s'] = running.split(' ');
    const env = { ...process.env, HEALTH: health, LABEL: label, PERIOD: period, MANIFEST_REVISION: revision };
    delete env.API_HEALTH_START_PERIOD;
    if (preset) env.API_HEALTH_START_PERIOD = preset;
    const result = spawnSync('bash', ['-c', `set -euo pipefail
docker() {
  [ "$1 $2 $3" = "inspect egov-api --format" ] && [ -n "$HEALTH" ] || return 1
  printf '%s\\n' "$4" | sed -e "s/{{[.]State[.]Health[.]Status}}/$HEALTH/" -e "s/{{[.]Config[.]Healthcheck[.]StartPeriod}}/$PERIOD/" \\
    -e "s/{{index [.]Config[.]Labels \\"org[.]opencontainers[.]image[.]revision\\"}}/$LABEL/"
}
${source.slice(start, end)}
printf '\\n'; bash -c 'printf %s "\${API_HEALTH_START_PERIOD-default}"'`], { cwd: join(f.root, 'work'), encoding: 'utf8', env });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.split('\n').at(-1);
  };
  const c4 = f.addMain('c4', 'V2_1__slow.sql'), c5 = f.addMain('c5');
  assert.equal(grace(`healthy ${f.c2}`, f.c3), 'default', '마이그레이션이 그대로면 응답 없는 앱을 일찍 판정한다');
  assert.equal(grace(`healthy ${f.c3}`, c4), '35m');
  assert.equal(grace(`healthy ${c4}`, c5), 'default');
  // 유예가 바뀌면 compose 가 컨테이너를 다시 만든다. 같은 릴리스를 다시 올려도 정상인 API 는 그대로 둔다.
  assert.equal(grace(`healthy ${c4} 35m0s`, c4), '35m0s');
  assert.equal(grace(`healthy ${c4} 2100000000000`, c4), '2100000000000ns');
  mkdirSync(join(f.root, 'work/api-server/src/main/resources/db/migration-tool'));
  const tool = f.addMain('tool', '../migration-tool/V1__state.sql');
  assert.equal(grace(`healthy ${c5}`, tool), 'default', '운영 Flyway 가 읽지 않는 폴더는 세지 않는다');
  // 앞선 시도가 마이그레이션을 마치지 못했으면 커밋이 같아도 다시 돈다.
  for (const running of [`starting ${c4}`, `unhealthy ${c4}`, `unhealthy ${c5}`, '', 'healthy ', `healthy ${'0'.repeat(40)}`]) assert.equal(grace(running, c5), '35m', running);
  assert.equal(grace(`healthy ${f.c3}`, c4, '50m'), '50m', '운영자가 정한 값을 따른다');
  for (const file of ['../docker-compose.prod.yml', '../docker-compose.observability.yml']) {
    assert.match(read(file), /\/actuator\/health [^\n]*\n(?: {6}[^\n]*\n)*? {6}start_period: \$\{API_HEALTH_START_PERIOD:-45s\}\n/u, file);
  }
});
