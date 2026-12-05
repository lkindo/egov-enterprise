import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';

const bashExe = process.platform === 'win32' && existsSync('C:\\Program Files\\Git\\bin\\bash.exe')
  ? 'C:\\Program Files\\Git\\bin\\bash.exe'
  : 'bash';
const MIB = 1024 * 1024;
const tmp = size => `/tmp:rw,noexec,nosuid,nodev${size ? `,size=${size}` : ''},mode=1777`;
const edgeConfig = (memLimit, tmpfs = [tmp('128m'), '/var/cache/nginx:rw,noexec,size=64m,mode=0755']) =>
  JSON.stringify({ services: { edge: { ...(memLimit === undefined ? {} : { mem_limit: memLimit }), tmpfs } } });

test('deploy.sh edge 메모리 사전 검사: 상한이 /tmp + 32MiB 보다 작거나 구성을 읽지 못하면 pull 전에 exit 1 한다', (t) => {
  const source = readFileSync(new URL('./deploy.sh', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const start = source.indexOf('if ! EDGE_MEMORY_SHORTFALL=$(');
  const end = source.indexOf('\n\n# 운영 배포와 백업/복원은');
  assert.ok(start >= 0 && end > start, 'edge 메모리 사전 검사 블록을 추출할 수 있어야 한다');
  assert.ok(end < source.indexOf('docker pull "$ref"'), '사전 검사는 이미지 pull 보다 앞에 있어야 한다');
  const block = source.slice(start, end);

  // 검사는 배포 서버의 jq 로 돈다. jq 가 없는 Windows 개발 PC 에서는 블록을 실행할 수 없어 Linux(CI)가 실행 판정 자리다.
  const probe = spawnSync(bashExe, ['-c', 'command -v jq >/dev/null 2>&1; echo "jq=$?"'], { encoding: 'utf8' });
  assert.equal(probe.status, 0, `bash 를 시작하지 못했다: ${probe.error?.message ?? probe.stderr}`);
  const hasJq = /^jq=0$/m.test(probe.stdout);
  if (!hasJq && process.platform === 'win32') {
    t.diagnostic('jq 가 없어 사전 검사 블록을 실행하지 않았다 — 실행 판정은 Linux 에서 한다');
    return;
  }
  assert.ok(hasJq, '이 시험은 jq 가 있어야 한다');

  const work = mkdtempSync(join(tmpdir(), 'deploy-edge-memory-'));
  try {
    const fakeDocker = join(work, 'docker');
    writeFileSync(fakeDocker, `#!/bin/sh
case "$*" in
  *"config --format json")
    if [ "$FAKE_CONFIG_FAIL" = "1" ]; then
      echo "FAKE_COMPOSE_DIAGNOSTIC secret-value" >&2
      exit 1
    fi
    printf '%s' "$FAKE_CONFIG_JSON"
    exit 0
    ;;
esac
echo "UNEXPECTED_DOCKER:$*" >&2
exit 98
`);
    chmodSync(fakeDocker, 0o755);
    const run = (json, extraEnv = {}) => spawnSync(bashExe, ['-c', [
      'set -euo pipefail',
      'COMPOSE_FILES=(-f docker-compose.yml -f docker-compose.prod.yml)',
      block,
      'echo PREFLIGHT_PASSED',
    ].join('\n')], {
      env: { ...process.env, PATH: `${work}${delimiter}${process.env.PATH}`, FAKE_CONFIG_FAIL: '0', FAKE_CONFIG_JSON: json, ...extraEnv },
      encoding: 'utf8',
    });

    const passes = [
      ['저장소 기본값(192MiB · /tmp 128m)', edgeConfig(String(192 * MIB))],
      ['경계값(160MiB = /tmp 128m + 32MiB)', edgeConfig(String(160 * MIB))],
      ['단위가 붙은 상한', edgeConfig('192m')],
      ['상한이 없는 edge', edgeConfig(undefined)],
      ['상한 0(무제한)', edgeConfig('0')],
      ['크기를 선언하지 않은 /tmp', edgeConfig(String(64 * MIB), [tmp('')])],
      ['다른 경로의 tmpfs 만 큰 구성', edgeConfig(String(96 * MIB), [tmp('64m'), '/var/cache/nginx:rw,size=512m'])],
      ['같은 경로를 뒤에서 줄인 구성(뒤 선언이 걸린다)', edgeConfig(String(96 * MIB), [tmp('128m'), tmp('64m')])],
      ['edge 서비스가 없는 구성', JSON.stringify({ services: { api: { mem_limit: '1' } } })],
    ];
    for (const [label, json] of passes) {
      const result = run(json);
      assert.equal(result.status, 0, `${label}: ${result.stdout}\n${result.stderr}`);
      assert.match(result.stdout, /PREFLIGHT_PASSED/, label);
    }

    const shortfalls = [
      ['경계 바로 아래(159MiB)', edgeConfig(String(159 * MIB)), /상한\(159MiB\)이 edge \/tmp\(128MiB\)/],
      ['작은 서버용으로 낮춘 상한(64MiB)', edgeConfig(String(64 * MIB)), /상한\(64MiB\)이 edge \/tmp\(128MiB\)/],
      ['같은 경로를 뒤에서 키운 구성', edgeConfig(String(192 * MIB), [tmp('128m'), tmp('256m')]), /상한\(192MiB\)이 edge \/tmp\(256MiB\)/],
      ['GiB 단위 /tmp', edgeConfig(String(512 * MIB), [tmp('1g')]), /상한\(512MiB\)이 edge \/tmp\(1024MiB\)/],
    ];
    for (const [label, json, message] of shortfalls) {
      const result = run(json);
      assert.equal(result.status, 1, `${label}: ${result.stdout}\n${result.stderr}`);
      assert.match(result.stderr, message, label);
      assert.match(result.stderr, /EDGE_MEM_LIMIT 를 올리십시오/, label);
      assert.doesNotMatch(result.stdout, /PREFLIGHT_PASSED/, label);
    }

    // 해석된 구성과 그 진단에는 시크릿이 섞일 수 있다 — 읽지 못한 경우에도 고정 문구만 내보낸다.
    const unreadable = [
      ['compose 구성 해석 실패', edgeConfig(String(192 * MIB)), { FAKE_CONFIG_FAIL: '1' }],
      ['JSON 이 아닌 출력', 'services:\n  edge: secret-value\n', {}],
      ['읽을 수 없는 상한 표기', edgeConfig('1.5g'), {}],
      ['객체가 아닌 edge', JSON.stringify({ services: { edge: 'secret-value' } }), {}],
    ];
    for (const [label, json, extraEnv] of unreadable) {
      const result = run(json, extraEnv);
      assert.equal(result.status, 1, `${label}: ${result.stdout}\n${result.stderr}`);
      assert.match(result.stderr, /edge 의 메모리 상한과 \/tmp 크기를 읽지 못했습니다/, label);
      assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /secret-value|FAKE_COMPOSE_DIAGNOSTIC|jq: error|parse error|PREFLIGHT_PASSED/, label);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
