import assert from 'node:assert/strict';
import test from 'node:test';
import { deployment, draft } from './migration-release-draft.mjs';

const sha = 'a'.repeat(40);
const job = { name: 'deploy', conclusion: 'success', head_sha: sha, completed_at: '2026-12-31T18:05:42Z',
  html_url: 'https://github.com/example/project/actions/runs/100/job/21' };
const run = { path: '.github/workflows/release.yml', event: 'workflow_run', head_branch: 'main' };
const marker = '배포 완료(deploy): revision ' + sha;
const after = deployment(job, run, marker);
const before = { ...after, sha: 'b'.repeat(40), time: '2026-12-30T01:00:00Z' };
const scripts = ['V2_202__fence.sql', 'V2_203__validate.sql'];

test('배포 성공과 수신기의 동일 커밋 완료가 모두 있어야 한다', () => {
  for (const [j, r, log] of [
    [{ ...job, conclusion: 'failure' }, run, marker], [job, { ...run, event: 'push' }, marker],
    [job, run, '건너뜀'], [job, run, marker.replace(sha, before.sha)], [job, run, marker + '\n' + marker],
    [{ ...job, completed_at: null }, run, marker],
  ]) assert.throws(() => deployment(j, r, log));
});

test('태그가 없거나 여러 개면 확정 가능한 표 행을 내지 않는다', () => {
  for (const tags of [[], ['v1.0.0', 'v1.0.1'], ['v1.0.0-rc']]) {
    const text = draft(before, after, scripts, tags);
    assert.doesNotMatch(text, /\| v/);
    assert.match(text, /태그/);
    assert.match(text, /V2_203__validate/);
  }
});

test('UTC 날짜와 근거 링크가 있는 검토용 초안만 만들고 순서 역전과 잘못된 파일은 거부한다', () => {
  const text = draft(before, after, scripts, ['v1.0.0']);
  assert.ok(text.includes('| v1.0.0 | 2026-12-31 | production | V2_202__fence.sql, V2_203__validate.sql |'));
  assert.ok(text.includes(job.html_url));
  assert.match(text, /초안.*연속 여부는 검사하지 않습니다/);
  assert.throws(() => draft(after, before, scripts, []));
  assert.throws(() => draft(after, after, scripts, []));
  assert.throws(() => draft(before, after, ['V1__bad|column.sql'], []));
  assert.throws(() => draft(before, after, [], []));
});

test('같은 리비전의 번들 DB 실측 한 건만 표시하고 과거 로그와 조회 실패는 미확인으로 둔다', () => {
  const facts = 'latest=2.203 installed_on=2027-01-01T00:00:00 failed=0 unvalidated_checks=0';
  const line = 'Flyway (public) ' + sha + ' ' + facts;
  const read = text => deployment(job, run, text + '\n' + marker).database;
  assert.equal(read('deploy\tstep\t2027-01-01T00:00:00Z ' + line + '\r'), facts);
  assert.equal(read(line.replace('failed=0', 'failed=1')), facts.replace('failed=0', 'failed=1'));
  for (const invalid of ['', 'unavailable', line.replace(sha, before.sha), line + '\n' + line,
    line + ' extra', line.replace('2027-01-01', 'x'), line.replace('2.203', 'bad'), line.replace('failed=0', 'failed=-1')]) {
    assert.equal(read(invalid), undefined);
  }
  assert.equal(deployment(job, run, marker + '\n' + line).database, undefined);
});
