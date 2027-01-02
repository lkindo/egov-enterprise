import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  BACKUP_SET_FILES, CHECKSUM_FILE, CORE_TABLES, DEFAULT_MIGRATIONS, DRILL_CHECKS, LEDGER_FUNCTION, RESTORE_FLAGS, RUNBOOK,
  SCHEMA_VERSION_SQL, TABLE_COUNT_SQL, compareAttachments, compareTableCounts, extractReleaseMigrations, flywayOrder, judgeAuditLedger,
  migrateSyntheticSchema, upgradeSyntheticRestore, recordUpgrade, parseChecksums, parseFileListing, parseLedgerTriggers, parseManifest, parseTableCounts, postgresImage,
  readMigrations, resolveLatestBackupDir, resultPath, runbookDrillChecks,
} from './restore-drill.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runbook = readFileSync(path.join(ROOT, RUNBOOK), 'utf8').replace(/\r\n/gu, '\n');
const normalize = sql => sql.replace(/\s+/gu, ' ').replace(/\s*;\s*$/u, '').trim();
const heredocs = (text, delimiter) => [...text.matchAll(new RegExp(`<<'${delimiter}'\\n([\\s\\S]*?)\\n${delimiter}\\n`, 'gu'))].map(match => match[1]);

function checkListDrift(runbookIds, toolIds) {
  return { onlyRunbook: runbookIds.filter(id => !toolIds.includes(id)), onlyTool: toolIds.filter(id => !runbookIds.includes(id)),
    order: runbookIds.join(',') === toolIds.join(',') };
}

test('런북 §5.1 의 확인 항목 표가 훈련 도구가 실제로 실행하는 확인 목록과 같다', () => {
  const ids = runbookDrillChecks(runbook);
  const drift = checkListDrift(ids, DRILL_CHECKS);
  assert.deepEqual(drift.onlyRunbook, [], `런북에만 있는 확인: ${drift.onlyRunbook.join(', ')} — 도구가 수행하지 않는다`);
  assert.deepEqual(drift.onlyTool, [], `도구에만 있는 확인: ${drift.onlyTool.join(', ')} — 런북 §5.1 표에 적는다`);
  assert.ok(drift.order, `확인 순서가 다르다: 런북 ${ids.join(',')} / 도구 ${DRILL_CHECKS.join(',')}`);
  // 대조군: 표에서 한 줄을 지우면 이 판정이 드리프트를 보고한다.
  const withoutRow = runbook.replace(/^\| `audit-ledger` \|.*\n/mu, '');
  assert.deepEqual(checkListDrift(runbookDrillChecks(withoutRow), DRILL_CHECKS).onlyTool, ['audit-ledger']);
  assert.deepEqual(runbookDrillChecks('# 표 없음\n'), []);
});

test('합성 백업 스키마는 V2 체인에서만 target 2.99 와 인가 Contract 를 거치고, V1_0 기준선 번들은 바로 끝까지 올린다', () => {
  const runtime = (legacy, version) => {
    const calls = [];
    return { calls, flyway: (_migrations, args) => calls.push(['flyway', ...args]),
      psql: sql => { calls.push(['psql', sql.includes('authorization-contract') || sql.includes('app.authorization_catalog_version') ? 'contract' : 'query']);
        return sql.includes('information_schema.tables') ? legacy : version; } };
  };
  const bundle = runtime('0', '');
  migrateSyntheticSchema(bundle, 'migrations', false);
  assert.deepEqual(bundle.calls, [['flyway', 'migrate']], 'V1_0 번들에는 target 2.99 가 없다');
  const chain = runtime('6', 'a'.repeat(64));
  migrateSyntheticSchema(chain, 'migrations', true);
  assert.deepEqual(chain.calls, [['flyway', '-target=2.99', 'migrate'], ['psql', 'query'], ['psql', 'query'], ['psql', 'contract'], ['flyway', 'migrate']]);
  for (const rehearsal of [undefined, 'false']) assert.throws(() => migrateSyntheticSchema(runtime('0', ''), 'migrations', rehearsal), /정해지지 않았다/u);
});

test('런북 §2·§3 의 행 수·스키마 버전 질의가 훈련 도구의 질의와 같다', () => {
  const counts = heredocs(runbook, 'TABLE_COUNTS_SQL');
  assert.equal(counts.length, 2, '백업(§2)과 복원(§3-1)의 행 수 질의가 각각 하나여야 한다');
  for (const sql of counts) assert.equal(normalize(sql), normalize(TABLE_COUNT_SQL), '런북의 행 수 질의가 도구와 다르다');
  const flattened = runbook.replace(/\s+/gu, ' ');
  assert.ok(flattened.includes(normalize(SCHEMA_VERSION_SQL)), '런북 §2 에 도구와 같은 스키마 버전 질의가 없다');
  for (const match of flattened.matchAll(/FROM flyway_schema_history WHERE success(?! AND version IS NOT NULL)/gu)) {
    assert.fail(`버전 없는 반복 마이그레이션 행을 빼지 않는 질의가 남았다: ${flattened.slice(match.index, match.index + 80)}`);
  }
  assert.notEqual(normalize(TABLE_COUNT_SQL.replace("table_type = 'BASE TABLE'", "table_type = 'VIEW'")), normalize(counts[0]));
});

test('런북의 백업 세트 파일 목록과 복원 선택지가 훈련 도구와 같다', () => {
  const sealed = /sha256sum ((?:[\w.-]+ )+)> sha256\.txt/u.exec(runbook);
  assert.ok(sealed, '런북 §2 의 sha256sum 봉인 줄을 찾지 못했다');
  assert.deepEqual(sealed[1].trim().split(' ').sort(), [...BACKUP_SET_FILES].sort(), '§2 가 봉인하는 파일과 도구가 요구하는 파일이 다르다');
  const verified = /for file in ((?:[\w.-]+ )*[\w.-]+); do/u.exec(runbook);
  assert.ok(verified, '런북 §3 의 백업 세트 존재 검사를 찾지 못했다');
  assert.deepEqual(verified[1].split(' ').sort(), [...BACKUP_SET_FILES, CHECKSUM_FILE].sort(), '§3 이 확인하는 파일 목록이 다르다');
  const restores = runbook.split('\n').filter(line => /\bpg_restore\b/u.test(line) && /\s-d\s/u.test(line) && !line.includes('--list'));
  assert.ok(restores.length >= 1, '런북 §3 의 pg_restore 복원 명령을 찾지 못했다');
  for (const line of restores) {
    for (const flag of RESTORE_FLAGS) assert.ok(line.includes(flag), `런북의 복원 명령에 ${flag} 가 없다: ${line.trim()}`);
  }
});

test('감사 원장 트리거의 기대 집합을 원본 V2 사슬과 pg_dump baseline 형식 모두에서 읽는다', () => {
  const triggers = parseLedgerTriggers(readMigrations(path.join(ROOT, DEFAULT_MIGRATIONS)));
  assert.deepEqual(triggers.map(entry => entry.table), ['tb_authrt_chg_hstry', 'tb_plcy_rvsn', 'tb_privacy_log', 'tb_sys_adt_log']);
  for (const { table, trigger } of triggers) assert.equal(trigger, `tr_${table}_chg_prhb`);
  const dumped = `CREATE TRIGGER tr_tb_sys_adt_log_chg_prhb BEFORE DELETE OR UPDATE ON public.tb_sys_adt_log FOR EACH ROW EXECUTE FUNCTION public.${LEDGER_FUNCTION}();`;
  assert.deepEqual(parseLedgerTriggers([{ text: dumped }]), [{ table: 'tb_sys_adt_log', trigger: 'tr_tb_sys_adt_log_chg_prhb' }]);
  assert.deepEqual(parseLedgerTriggers([{ text: dumped }, { text: 'DROP TRIGGER IF EXISTS tr_tb_sys_adt_log_chg_prhb ON tb_sys_adt_log;' }]), []);
  assert.deepEqual(parseLedgerTriggers([{ text: `-- ${dumped}\n/* ${dumped} */` }]), [], '주석 속 정의를 기대 집합에 넣지 않는다');
  assert.deepEqual(flywayOrder(['R__seed.sql', 'V2_10__b.sql', 'V2_9__a.sql', 'V1_0__baseline.sql', 'README.md']),
    ['V1_0__baseline.sql', 'V2_9__a.sql', 'V2_10__b.sql', 'R__seed.sql']);
});

test('감사 원장 판정은 없음·비활성·종류 다름·통과한 수정을 실패로 본다', () => {
  const expected = [{ table: 'tb_privacy_log', trigger: 'tr_tb_privacy_log_chg_prhb' }];
  const healthy = [{ table: 'tb_privacy_log', trigger: 'tr_tb_privacy_log_chg_prhb', enabled: 'O', type: 27 }];
  const rejected = [{ table: 'tb_privacy_log', operation: 'UPDATE', result: 'rejected' }, { table: 'tb_privacy_log', operation: 'DELETE', result: 'empty' }];
  assert.equal(judgeAuditLedger(expected, healthy, rejected).passed, true);
  assert.match(judgeAuditLedger(expected, [], rejected).problems.join(), /복원본에 없음/u);
  assert.match(judgeAuditLedger(expected, [{ ...healthy[0], enabled: 'D' }], rejected).problems.join(), /활성 상태가 D/u);
  assert.match(judgeAuditLedger(expected, [{ ...healthy[0], type: 19 }], rejected).problems.join(), /BEFORE UPDATE OR DELETE ROW/u);
  assert.match(judgeAuditLedger(expected, healthy, [{ table: 'tb_privacy_log', operation: 'DELETE', result: 'accepted' }]).problems.join(), /거부되지 않음/u);
  assert.match(judgeAuditLedger([], [], []).problems.join(), /찾지 못함/u);
});

test('행 수 대조는 없는 표·늘어난 표·다른 수를 모두 잡는다', () => {
  const expected = parseTableCounts('tb_a\t2\ntb_b\t0\n');
  assert.equal(compareTableCounts(expected, parseTableCounts('tb_a\t2\ntb_b\t0\n')).passed, true);
  const drift = compareTableCounts(expected, parseTableCounts('tb_a\t1\ntb_c\t5\n'));
  assert.deepEqual([drift.missing, drift.extra, drift.different], [['tb_b'], ['tb_c'], [{ table: 'tb_a', expected: 2, actual: 1 }]]);
  assert.equal(drift.passed, false);
  assert.throws(() => parseTableCounts('tb_a 2\n'), /표<TAB>행 수/u);
  assert.throws(() => parseTableCounts('tb_a\t2\ntb_a\t3\n'), /두 번/u);
  assert.throws(() => parseTableCounts(''), /비어/u);
  assert.ok(CORE_TABLES.every(table => /^[a-z_][a-z0-9_]*$/u.test(table)));
});

test('첨부 대조는 실물 부재·크기 차이를 실패로, 메타 없는 실물을 고아 후보로 본다', () => {
  const files = parseFileListing('5\tuploads/general/1/a.txt\u00003\tuploads/general/2/b.txt\u00009\tuploads/general/9/orphan.txt\u00001\tuploads/.deletions/x.object\u0000');
  const meta = [['general/1', 'a.txt', 5], ['general/2', 'b.txt', 3]];
  const healthy = compareAttachments(meta, files);
  assert.deepEqual([healthy.passed, healthy.missing, healthy.sizeMismatch, healthy.orphanCandidates], [true, 0, 0, 1]);
  assert.deepEqual(healthy.samples.orphanCandidates, ['uploads/general/9/orphan.txt'], '.deletions 는 고아 후보로 세지 않는다');
  const broken = compareAttachments([...meta, ['general/3', 'c.txt', 1], ['general/2', 'b.txt', 4], ['general/4', ' ', 1],
    ['../../etc', 'passwd', null]], files);
  assert.deepEqual([broken.passed, broken.missing, broken.sizeMismatch], [false, 3, 1]);
  assert.throws(() => parseFileListing('x\tpath\u0000'), /첨부 목록/u);
});

test('백업 세트의 manifest·checksum 형식이 런북 §2 의 출력과 같아야 한다', () => {
  const manifest = ['stamp=20261019T170000Z', 'algorithm_key_id=kms-key-v3', `api_image_ref=registry.example/egov/api@sha256:${'a'.repeat(64)}`,
    `frontend_image_ref=registry.example/egov/frontend@sha256:${'b'.repeat(64)}`, `release_revision=${'c'.repeat(40)}`,
    `compose_base_sha256=${'d'.repeat(64)}`, `compose_prod_sha256=${'e'.repeat(64)}`].join('\n');
  assert.equal(parseManifest(manifest).stamp, '20261019T170000Z');
  assert.throws(() => parseManifest(manifest.replace('@sha256:', ':latest@x')), /digest 고정/u);
  assert.throws(() => parseManifest(`${manifest}\nstamp=20261019T170000Z`), /두 번/u);
  assert.throws(() => parseManifest(manifest.replace(/^release_revision=.*$/mu, '')), /release_revision 가 없다/u);
  // 서버 전용 overlay 를 겹친 스택의 백업에만 있는 줄 — 없어도 받고, 있으면 SHA-256 이어야 한다.
  assert.equal(parseManifest(`${manifest}\ncompose_overlay_sha256=${'f'.repeat(64)}`).compose_overlay_sha256, 'f'.repeat(64));
  assert.throws(() => parseManifest(`${manifest}\ncompose_overlay_sha256=not-a-hash`), /compose_overlay_sha256 이 SHA-256 이 아니다/u);
  const checksums = BACKUP_SET_FILES.map((file, index) => `${String(index).repeat(64)}  ${file}`).join('\n');
  assert.equal(parseChecksums(checksums).size, BACKUP_SET_FILES.length);
  assert.throws(() => parseChecksums(checksums.split('\n').filter(line => !line.endsWith('table-counts.tsv')).join('\n')),
    /이전 절차의 백업은 행 수 기준이 없어/u);
  assert.throws(() => parseChecksums(`${checksums}\n${'f'.repeat(64)}  extra.bin`), /파일 목록/u);
});

test('훈련 DB 는 compose db 서비스와 같은 PostgreSQL digest 를 쓴다', () => {
  const compose = readFileSync(path.join(ROOT, 'docker-compose.yml'), 'utf8');
  assert.match(postgresImage(compose), /^postgres:17@sha256:[0-9a-f]{64}$/u);
  assert.throws(() => postgresImage(compose.replace(/(image: postgres:17)@sha256:[0-9a-f]{64}/u, '$1')), /digest/u);
});

test('정합 백업 스크립트와 스케줄 템플릿은 비밀 기본값 없이 §2 계약과 격리 훈련을 따른다', () => {
  const scriptPath = path.join(ROOT, 'scripts/backup-consistent.sh');
  const script = readFileSync(scriptPath, 'utf8');
  assert.doesNotMatch(script, /\r\n/u, 'backup-consistent.sh 는 LF 개행이어야 한다');
  for (const needle of ['umask 077', 'flock -n 9', ...BACKUP_SET_FILES, CHECKSUM_FILE,
    'algorithm_key_id', 'rrno_active_key_id', 'mfa_active_key_id', 'jwt_signing_active_kid', 'BACKUP_POST_HOOK',
    // 온라인 백업의 정합 근거(런북 §2.2): 한 스냅숏 결속과 앱이 읽는 첨부 삭제 보류 표시.
    'pg_export_snapshot()', '--snapshot="$BACKUP_SNAPSHOT"', 'SET TRANSACTION SNAPSHOT', 'DELETION_HOLD_FILE=.backup-deletion-hold']) {
    assert.ok(script.includes(needle), `backup-consistent.sh 에 ${needle} 가 없다`);
  }
  assert.doesNotMatch(script, /\$\{?(?:ALGORITHM_KEY|DB_PASSWORD|POSTGRES_PASSWORD|RRNO_KEYS_JSON|MFA_KEYS_JSON|JWT_SIGNING_KEYS_JSON):-/u);
  let syntax = spawnSync('bash', ['-n', scriptPath], { encoding: 'utf8' });
  if (syntax.status !== 0 && process.platform === 'win32' && /execvpe\(\/bin\/bash\) failed/u.test(syntax.stderr ?? '')) {
    syntax = spawnSync('C:\\Program Files\\Git\\bin\\bash.exe', ['-n', scriptPath], { encoding: 'utf8' });
  }
  if (!syntax.error) assert.equal(syntax.status, 0, syntax.stderr);

  for (const rel of ['egov-backup.cron', 'egov-backup.service', 'egov-backup.timer', 'egov-restore-drill.service', 'egov-restore-drill.timer']) {
    const content = readFileSync(path.join(ROOT, 'config/backup/templates', rel), 'utf8');
    assert.doesNotMatch(content, /(?:PASSWORD|SECRET|KEYS_JSON)=/u, `${rel} 에 비밀 리터럴이 있으면 안 된다`);
    if (rel.endsWith('.service')) assert.match(content, /UMask=0077[\s\S]*NoNewPrivileges=yes/u);
    if (rel.endsWith('.timer')) assert.match(content, /OnCalendar=.*Asia\/Seoul/u);
    // 저장소의 파일 모드나 Windows 에서 만든 생성물의 실행 권한에 기대지 않게 bash 로 부른다.
    if (rel.startsWith('egov-backup.') && !rel.endsWith('.timer')) {
      assert.match(content, /\/bin\/bash \/\S+\/scripts\/backup-consistent\.sh/u, `${rel} 이 스크립트를 직접 실행한다`);
    }
  }
});

// 필수값 검사까지만 돌리므로 도커 없이 끝난다. Windows 에서는 WSL 대신 Git Bash 로 부른다.
test('MFA 활성 키 ID 가 비면 키링 없는 배포의 방법을 말하고 멈추며, 명시값 none 은 받는다', () => {
  const gitBash = 'C:\\Program Files\\Git\\bin\\bash.exe';
  const bash = process.platform === 'win32' && existsSync(gitBash) ? gitBash : 'bash';
  const env = { ...process.env, DB_URL: 'jdbc:postgresql://db:5432/egovdb',
    API_IMAGE_REF: `registry.example/egov/api@sha256:${'a'.repeat(64)}`,
    FRONTEND_IMAGE_REF: `registry.example/egov/frontend@sha256:${'a'.repeat(64)}`,
    ALGORITHM_KEY_ID: 'kms-key-v3', RRNO_ACTIVE_KEY_ID: 'rrno-v1' };
  for (const name of ['MFA_ACTIVE_KEY_ID', 'JWT_SIGNING_ACTIVE_KID', 'BACKUP_DEPLOY_ENV_FILE', 'BACKUP_DEPLOY_STATE', 'DEPLOY_COMPOSE_OVERLAY']) {
    delete env[name];
  }
  const run = extra => spawnSync(bash, [path.join(ROOT, 'scripts/backup-consistent.sh'), '--dry-run'],
    { encoding: 'utf8', env: { ...env, ...extra } });

  const missing = run({});
  assert.equal(missing.error, undefined, `bash 를 실행할 수 없다: ${missing.error?.message}`);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /MFA_ACTIVE_KEY_ID: .*backup\.env 에 MFA_ACTIVE_KEY_ID=none[^\n]*deploy\.env 에는 넣지 않습니다/u);
  // 빈 값도 미설정과 같다 — 키링 없는 배포는 빈 값이 아니라 none 으로 밝힌다.
  const empty = run({ MFA_ACTIVE_KEY_ID: '' });
  assert.notEqual(empty.status, 0);
  assert.match(empty.stderr, /MFA_ACTIVE_KEY_ID: /u);

  // none 은 MFA 검사를 지나 다음 필수값(JWT 활성 kid)에서 멈춘다.
  const keyringless = run({ MFA_ACTIVE_KEY_ID: 'none' });
  assert.notEqual(keyringless.status, 0);
  assert.doesNotMatch(keyringless.stderr, /MFA_ACTIVE_KEY_ID/u);
  assert.match(keyringless.stderr, /JWT_SIGNING_ACTIVE_KID: /u);
});

test('복원 훈련 결과는 --output-dir 아래 실행마다 새 경로이고, --output 과 함께 주면 시작하지 않는다', () => {
  const dir = path.resolve('drill-results');
  assert.equal(resultPath({ 'output-dir': dir }, 'run-a'), path.join(dir, 'restore-drill-run-a', 'result.json'));
  assert.notEqual(resultPath({ 'output-dir': dir }, 'run-a'), resultPath({ 'output-dir': dir }, 'run-b'));
  assert.equal(resultPath({}, 'run-a'), path.join(ROOT, '.agent', 'temp', 'restore-drill-run-a', 'result.json'));
  assert.equal(resultPath({ output: 'fixed/result.json' }, 'run-a'), path.resolve('fixed/result.json'));

  // 검사가 빠지면 훈련이 시작돼 상대 경로에 결과를 쓰므로, 저장소가 아닌 빈 임시 폴더에서 부른다.
  const scratch = mkdtempSync(path.join(tmpdir(), 'restore-drill-args-'));
  try {
    const both = spawnSync(process.execPath, [path.join(ROOT, 'scripts/restore-drill.mjs'),
      '--backup-dir', 'backup', '--output', 'result.json', '--output-dir', 'results'], { encoding: 'utf8', cwd: scratch });
    assert.equal(both.status, 2, both.stderr);
    assert.match(both.stderr, /--output 과 --output-dir 중 하나만/u);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }

  // 결과 파일은 덮어쓰지 않으므로(wx) 정기 실행 템플릿이 고정 파일을 주면 두 번째 실행부터 실패한다.
  const service = readFileSync(path.join(ROOT, 'config/backup/templates/egov-restore-drill.service'), 'utf8');
  assert.match(service, /--output-dir "\$\{DRILL_RESULT_DIR\}"/u);
  assert.match(service, /--latest-in "\$\{DRILL_BACKUPS_ROOT\}"/u);
  assert.doesNotMatch(service, /--output "/u);
  assert.doesNotMatch(service, /--backup-dir "/u);
  const cron = readFileSync(path.join(ROOT, 'config/backup/templates/egov-backup.cron'), 'utf8');
  assert.match(cron, /^# 0 4 \* \* 0 .*timeout 5m git fetch --quiet; .*restore-drill\.mjs --latest-in "\$\{DRILL_BACKUPS_ROOT\}" --release-migrations --output-dir "\$\{DRILL_RESULT_DIR\}"/mu);
  // 최신 백업을 자동으로 고르면서 마이그레이션 폴더를 사람이 맞추게 두면 릴리스 뒤 첫 훈련이 flyway-validate 에서 실패한다.
  assert.match(service, /^ExecStartPre=-\S+ timeout 5m git fetch --quiet$/mu);
  assert.match(service, /^ExecStart=.* --release-migrations /mu);
});

test('--release-migrations 는 작업 트리가 아니라 백업이 기록한 커밋의 마이그레이션을 꺼내고 저장소의 색인을 바꾸지 않는다', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'restore-drill-release-'));
  const repository = path.join(root, 'repository');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const git = (...args) => {
    const result = spawnSync('git', ['-C', repository, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid',
      '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { encoding: 'utf8', env });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const folder = path.join(repository, DEFAULT_MIGRATIONS);
  const scratch = name => { mkdirSync(path.join(root, name)); return path.join(root, name); };
  try {
    mkdirSync(folder, { recursive: true });
    git('init', '--quiet');
    writeFileSync(path.join(repository, '.gitattributes'), '* text=auto\n');
    writeFileSync(path.join(folder, 'V1_0__base.sql'), 'SELECT 1;\nSELECT 2;\n');
    git('add', '--all');
    git('commit', '--quiet', '-m', 'release');
    const release = git('rev-parse', 'HEAD');
    writeFileSync(path.join(folder, 'V1_0__base.sql'), 'SELECT 9;\n');
    writeFileSync(path.join(folder, 'V1_1__next.sql'), 'SELECT 3;\n');
    git('add', '--all');
    git('commit', '--quiet', '-m', 'next');
    // 체크아웃이 줄 끝을 바꾸는 설정이어도 커밋에 든 내용 그대로 꺼낸다.
    git('config', 'core.autocrlf', 'true');

    const extracted = extractReleaseMigrations(release, scratch('first'), { repository });
    assert.deepEqual(readMigrations(extracted), [{ name: 'V1_0__base.sql', text: 'SELECT 1;\nSELECT 2;\n' }]);
    assert.equal(git('ls-files', '--', DEFAULT_MIGRATIONS).split('\n').length, 2);
    assert.equal(git('status', '--porcelain'), '');
    assert.throws(() => extractReleaseMigrations('0'.repeat(40), scratch('missing'), { repository }), /git fetch/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }

  for (const [name, value] of [['--migrations', 'sql'], ['--rehearse-upgrade', 'next']]) {
    const both = spawnSync(process.execPath, [path.join(ROOT, 'scripts/restore-drill.mjs'),
      '--backup-dir', 'missing', '--release-migrations', name, value], { encoding: 'utf8', cwd: tmpdir() });
    assert.equal(both.status, 2, both.stderr);
    assert.match(both.stderr, /--release-migrations 는 .* 함께 줄 수 없다/u);
  }
});

test('--latest-in 은 sha256.txt 가 일반 파일인 최신 backup-YYYYMMDDThhmmssZ 만 고르고 심볼릭 링크·잘못된 날짜·중복 인자를 거부한다', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'restore-drill-latest-'));
  try {
    const oldDir = path.join(root, 'backup-20261201T020000Z');
    const newDir = path.join(root, 'backup-20261215T020000Z');
    const incomplete = path.join(root, 'backup-20261230T020000Z');
    const badName = path.join(root, 'backup-20261231-manual');
    const invalidDate = path.join(root, 'backup-20261399T999999Z');
    const symlinkChecksumDir = path.join(root, 'backup-20261229T020000Z');
    for (const dir of [oldDir, newDir, incomplete, badName, invalidDate, symlinkChecksumDir]) mkdirSync(dir);
    writeFileSync(path.join(oldDir, CHECKSUM_FILE), 'old\n');
    writeFileSync(path.join(newDir, CHECKSUM_FILE), 'new\n');
    writeFileSync(path.join(badName, CHECKSUM_FILE), 'bad\n');
    writeFileSync(path.join(invalidDate, CHECKSUM_FILE), 'invalid-date\n');
    try {
      symlinkSync(path.join(newDir, CHECKSUM_FILE), path.join(symlinkChecksumDir, CHECKSUM_FILE), 'file');
    } catch (error) {
      if (error.code !== 'EPERM' && error.code !== 'EACCES') throw error;
    }
    try {
      symlinkSync(newDir, path.join(root, 'backup-20261231T020000Z'), process.platform === 'win32' ? 'junction' : 'dir');
    } catch (error) {
      if (error.code !== 'EPERM' && error.code !== 'EACCES') throw error;
    }
    assert.equal(resolveLatestBackupDir(root), newDir);

    const empty = mkdtempSync(path.join(tmpdir(), 'restore-drill-empty-'));
    try {
      assert.throws(() => resolveLatestBackupDir(empty), /백업 디렉터리가 없다/u);
      assert.throws(() => resolveLatestBackupDir(path.join(empty, 'missing')), /디렉터리가 아니다/u);
      const conflict = spawnSync(process.execPath, [path.join(ROOT, 'scripts/restore-drill.mjs'),
        '--backup-dir', newDir, '--latest-in', root], { encoding: 'utf8', cwd: empty });
      assert.equal(conflict.status, 2, conflict.stderr);
      assert.match(conflict.stderr, /--backup-dir, --latest-in, --synthetic-backup 중 하나만/u);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


/*
 * 정합 백업 스크립트 실행 시험. 가짜 docker 로 backup-consistent.sh 를 끝까지 돌린다 — 이미지 reference 의 출처·배포 잠금·
 * overlay 는 --dry-run 이 닿지 않는 경로다(이미지 대조 전에 끝난다). 스크립트는 Linux 서버에서만 돌므로 건너뛰기는
 * 플랫폼으로만 정하고, Linux 에서 도구가 빠지면 fixture 가 붉힌다.
 */
const BACKUP_SCRIPT = path.join(ROOT, 'scripts/backup-consistent.sh');
const skip = process.platform !== 'linux' ? 'needs Linux bash with git, jq, flock' : false;
const digestRef = (name, fill) => `registry.example/egov/${name}@sha256:${fill.repeat(64)}`;

// images.tsv(reference·이미지 ID·revision 라벨)와 running.tsv(컨테이너·이미지 ID·가동 여부)가 서버의 상태다. images.tsv 에 없는
// reference 는 받아지지 않는다(자격 없는 비공개 레지스트리). 덤프·첨부 묶음·앱 중지와 재기동 때는 그 순간 배포 잠금을 쥘 수
// 있는지 남겨, 백업이 잠금을 쥔 구간을 시각에 기대지 않고 본다. 스크립트가 쓰지 않는 호출은 실패시킨다.
const FAKE_BACKUP_DOCKER = `#!/bin/bash
echo "$*" >> "$FAKE_ROOT/docker.log"
probe_lock() {
  if flock -n "$FAKE_ROOT/service/deploy.lock" true; then echo "$1 free"; else echo "$1 held"; fi >> "$FAKE_ROOT/lock.log"
}
field() { awk -F '\\t' -v key="$1" -v col="$2" '$1 == key { print $col; found = 1 } END { exit !found }' "$FAKE_ROOT/$3"; }
case "$*" in
  "compose "*" config --quiet") ;;
  "compose "*" config")
    printf '%s' "\${SAMPLE_KEYS_JSON:-}" > "$FAKE_ROOT/env-seen"
    printf '%s' "\${SHARED_NAME:-}" > "$FAKE_ROOT/env-seen-shared"
    printf 'name: fake\\nvolumes:\\n  attachment_storage:\\n    name: fake_attachment_storage\\n' ;;
  "compose "*" ps -aq api") echo api-container ;;
  "compose "*" ps -aq frontend") echo frontend-container ;;
  "compose "*" stop frontend api") probe_lock stop ;;
  "compose "*" start api frontend") probe_lock start ;;
  "compose "*" exec -T db sh -c exec psql"*)
    while IFS= read -r line; do
      case "$line" in
        *pg_export_snapshot*) echo 00000003-0000001B-1 ;;
        *"FROM tb_sys_job"*) echo 0 ;;
        *"FROM flyway_schema_history"*) echo 2.169 ;;
        *"SELECT table_name ||"*) printf 'tb_user_info\\t3\\n' ;;
      esac
    done ;;
  "compose "*" db sh -c exec pg_dump"*) probe_lock dump; printf DUMP ;;
  "pull "*)
    echo "$2" >> "$FAKE_ROOT/pulls.log"
    field "$2" 2 images.tsv > /dev/null || { echo "Error response from daemon: pull access denied" >&2; exit 1; } ;;
  "inspect "*" --format {{.State.Running}}") field "$2" 3 running.tsv ;;
  "inspect "*" --format {{.Image}}") field "$2" 2 running.tsv ;;
  "inspect "*" --format {{range .Mounts}}"*) echo fake_attachment_storage ;;
  "image inspect "*" --format {{.Id}}") field "$3" 2 images.tsv ;;
  "image inspect "*" --format {{index .Config.Labels"*) field "$3" 3 images.tsv ;;
  "image inspect "*) field "$3" 2 images.tsv > /dev/null ;;
  "run "*"tar czf"*) probe_lock tar; printf TAR ;;
  "run "*) ;;
  *) echo "fake docker: unexpected call: $*" >&2; exit 64 ;;
esac
`;

function backupFixture(t) {
  const missing = ['bash', 'git', 'jq', 'flock', 'sha256sum'].filter(tool => spawnSync('bash', ['-c', `command -v ${tool}`]).status !== 0);
  assert.deepEqual(missing, [], `백업 실행 시험에 필요한 도구가 없다: ${missing.join(', ')}`);
  const root = mkdtempSync(path.join(tmpdir(), 'egov-backup-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, 'bin'));
  writeFileSync(path.join(root, 'bin/docker'), FAKE_BACKUP_DOCKER, { mode: 0o755 });
  // 수신기의 배치와 같다: <서비스 루트>/src 가 체크아웃이고 배포 기록과 잠금이 그 옆에 있다.
  const source = path.join(root, 'service/src');
  mkdirSync(source, { recursive: true });
  const lock = path.join(root, 'service/deploy.lock');
  writeFileSync(lock, '');
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: source, encoding: 'utf8' });
    assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
  };
  git('init', '-q', '-b', 'main');
  const release = (message, fill) => {
    writeFileSync(path.join(source, 'docker-compose.yml'), `# ${message}\n`);
    writeFileSync(path.join(source, 'docker-compose.prod.yml'), `# ${message} prod\n`);
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', message);
    return { revision: git('rev-parse', 'HEAD'), apiImage: digestRef('api', fill), frontendImage: digestRef('frontend', fill) };
  };
  const older = release('older', 'a');
  const newer = release('newer', 'b');
  const baseEnv = { PATH: `${path.join(root, 'bin')}:${process.env.PATH}`, FAKE_ROOT: root, DB_URL: 'jdbc:postgresql://db:5432/egovdb',
    ALGORITHM_KEY_ID: 'kms-key-v3', RRNO_ACTIVE_KEY_ID: 'rrno-v1', MFA_ACTIVE_KEY_ID: 'mfa-v1', JWT_SIGNING_ACTIVE_KID: 'jwt-v1',
    BACKUP_LOCK_FILE: path.join(root, 'backup.lock'), BACKUP_DEPLOY_LOCK_WAIT_SECONDS: '1' };
  const backups = path.join(root, 'backups');
  const sets = () => (existsSync(backups) ? readdirSync(backups) : []);
  const lines = name => (existsSync(path.join(root, name)) ? readFileSync(path.join(root, name), 'utf8').trim().split('\n') : []);
  return {
    root, lock, older, newer,
    /** 지속 배포 서버의 백업 환경: 수신기의 배포 기록을 가리킨다. */
    deployState: { BACKUP_DEPLOY_STATE: path.join(root, 'service/deploy-state.json') },
    images: (...releases) => writeFileSync(path.join(root, 'images.tsv'), releases.flatMap(({ revision, apiImage, frontendImage }) =>
      [`${apiImage}\tid:${apiImage}\t${revision}\n`, `${frontendImage}\tid:${frontendImage}\t${revision}\n`]).join('')),
    running: ({ apiImage, frontendImage }, up = {}) => writeFileSync(path.join(root, 'running.tsv'),
      `api-container\tid:${apiImage}\t${up.api ?? true}\nfrontend-container\tid:${frontendImage}\t${up.frontend ?? true}\n`),
    checkout: ({ revision }) => git('checkout', '-q', '--detach', revision),
    state: value => writeFileSync(path.join(root, 'service/deploy-state.json'), JSON.stringify(value)),
    backup: (env = {}, args = []) => spawnSync('bash', [BACKUP_SCRIPT, '--backup-root', backups, ...args],
      { cwd: source, encoding: 'utf8', env: { ...baseEnv, ...env } }),
    /** 백업 루트에 남은 것 — 실패한 백업은 백업 세트도 임시 디렉터리도 남기지 않아야 한다. */
    sets,
    manifest: () => {
      const [only, ...rest] = sets();
      assert.ok(only?.startsWith('backup-') && rest.length === 0, `백업 세트가 하나가 아니다: ${sets().join(', ')}`);
      assert.equal(parseChecksums(readFileSync(path.join(backups, only, CHECKSUM_FILE), 'utf8')).size, BACKUP_SET_FILES.length);
      return parseManifest(readFileSync(path.join(backups, only, 'manifest.txt'), 'utf8'));
    },
    lines,
    lockFree: () => spawnSync('flock', ['-n', lock, 'true']).status === 0,
    reset: () => { for (const name of ['backups', 'docker.log', 'lock.log', 'pulls.log', 'env-seen', 'env-seen-shared', 'hook-env']) rmSync(path.join(root, name), { recursive: true, force: true }); },
  };
}

test('수동 배포 서버의 백업은 환경의 고정 reference 로 받고, 수신기가 이미지를 바꾼 뒤의 옛 reference 로는 받지 않는다', { skip }, (t) => {
  const f = backupFixture(t);
  const fixed = { API_IMAGE_REF: f.older.apiImage, FRONTEND_IMAGE_REF: f.older.frontendImage };
  f.images(f.older); f.running(f.older); f.checkout(f.older);
  const manual = f.backup(fixed);
  assert.equal(manual.status, 0, manual.stderr);
  assert.match(manual.stdout, /BACKUP OK/u);
  const manifest = f.manifest();
  assert.deepEqual([manifest.api_image_ref, manifest.frontend_image_ref, manifest.release_revision],
    [f.older.apiImage, f.older.frontendImage, f.older.revision]);
  assert.equal(manifest.compose_overlay_sha256, undefined, 'overlay 없이 받은 백업에는 overlay 해시 줄이 없다');
  assert.deepEqual(f.lines('pulls.log'), [f.older.apiImage, f.older.frontendImage], '수동 서버는 reference 가 레지스트리에서 받아지는지 매번 본다');
  assert.deepEqual(f.lines('lock.log'), ['dump free', 'tar free'], '수동 서버의 백업은 배포 잠금을 쥐지 않는다');

  // 지속 배포가 newer 를 올린 뒤에도 백업 환경 파일에는 older 가 남는다. 배포 기록을 가리키지 않은 백업은 여기서 멈춘다.
  f.reset(); f.images(f.older, f.newer); f.running(f.newer); f.checkout(f.newer);
  const stale = f.backup(fixed);
  assert.notEqual(stale.status, 0);
  assert.match(stale.stderr, /실행 중인 api 컨테이너의 이미지가 환경 변수의 reference 와 다릅니다[\s\S]*BACKUP_DEPLOY_STATE 로 배포 기록을 가리키십시오/u);
  assert.deepEqual(f.sets(), [], '실패한 백업은 백업 세트도 임시 디렉터리도 남기지 않는다');
});

test('지속 배포 서버의 백업은 환경에 옛 reference 가 남아도 배포 기록의 가동본으로 받고, DB 를 받는 동안 배포 잠금을 쥔다', { skip }, (t) => {
  const f = backupFixture(t);
  const stale = { API_IMAGE_REF: f.older.apiImage, FRONTEND_IMAGE_REF: f.older.frontendImage };
  f.images(f.older, f.newer); f.running(f.newer); f.checkout(f.newer);
  f.state({ current: f.newer, previous: f.older, highWater: f.newer.revision });
  const deployed = f.backup({ ...f.deployState, ...stale });
  assert.equal(deployed.status, 0, deployed.stderr);
  let manifest = f.manifest();
  assert.deepEqual([manifest.api_image_ref, manifest.frontend_image_ref, manifest.release_revision],
    [f.newer.apiImage, f.newer.frontendImage, f.newer.revision]);
  assert.deepEqual(f.lines('pulls.log'), [], '수신기가 받아 둔 이미지를 쓰고 레지스트리에 다시 가지 않는다(백업 계정에 레지스트리 자격이 없다)');
  assert.deepEqual(f.lines('lock.log'), ['dump held', 'tar free'], '온라인 백업은 DB 를 다 받으면 배포를 더 막지 않는다');
  assert.ok(f.lockFree());

  // --restore previous 뒤: 가동본은 older 로 돌아가고 가장 새 배포 커밋(highWater)은 newer 로 남는다.
  f.reset(); f.running(f.older); f.checkout(f.older);
  f.state({ current: f.older, previous: f.newer, highWater: f.newer.revision });
  const restored = f.backup(f.deployState);
  assert.equal(restored.status, 0, restored.stderr);
  manifest = f.manifest();
  assert.deepEqual([manifest.api_image_ref, manifest.release_revision], [f.older.apiImage, f.older.revision]);

  // 정지형은 앱을 멈춘 동안 배포가 앱을 띄우지 못하게 다시 띄울 때까지 잠금을 쥔다.
  f.reset();
  const stopped = f.backup(f.deployState, ['--stop-app']);
  assert.equal(stopped.status, 0, stopped.stderr);
  assert.equal(f.manifest().backup_mode, 'stop');
  assert.deepEqual(f.lines('lock.log'), ['stop held', 'dump held', 'tar held', 'start held']);
  assert.ok(f.lockFree(), '끝난 뒤에는 배포가 잠금을 쥘 수 있다');
});

test('지속 배포 서버의 백업은 가동본과 실행 중인 형상이 어긋나거나 배포가 진행 중이면 받지 않는다', { skip }, async (t) => {
  const f = backupFixture(t);
  const refused = (result, pattern) => {
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, pattern);
    assert.deepEqual(f.sets(), [], '실패한 백업은 백업 세트도 임시 디렉터리도 남기지 않는다');
    assert.ok(f.lockFree(), '실패한 백업이 배포 잠금을 쥔 채 남지 않는다');
    f.reset();
  };
  // 배포가 반쯤 끝남: 기록은 older 인데 컨테이너는 newer 다.
  f.images(f.older, f.newer); f.running(f.newer); f.checkout(f.older);
  f.state({ current: f.older, previous: null, highWater: f.older.revision });
  const half = f.backup(f.deployState);
  assert.doesNotMatch(half.stderr, /BACKUP_DEPLOY_STATE 로 배포 기록을 가리키십시오/u);
  refused(half, /실행 중인 api 컨테이너의 이미지가 배포 기록\(.*\)의 reference 와 다릅니다/u);

  // 마이그레이션이 든 배포가 실패해 자동으로 되돌리지 않음: 기록·컨테이너는 older, 체크아웃만 newer 다.
  f.running(f.older); f.checkout(f.newer);
  refused(f.backup(f.deployState), /체크아웃\([0-9a-f]{40}\)이 가동 중인 릴리스\([0-9a-f]{40}\)와 다릅니다/u);

  // 기록의 커밋과 그 이미지의 revision 라벨이 다르면 기록을 믿지 않는다.
  f.checkout(f.older);
  f.state({ current: { ...f.older, revision: f.newer.revision }, previous: null, highWater: f.newer.revision });
  refused(f.backup(f.deployState), /배포 기록의 커밋\([0-9a-f]{40}\)과 이미지의 revision 라벨\([0-9a-f]{40}\)이 다릅니다/u);

  // 운영자가 앱을 멈추고 DB 를 되돌리는 중: 기록·체크아웃·컨테이너 이미지는 그대로인데 컨테이너가 떠 있지 않다. 그때의 DB 는
  // 기록의 릴리스 것이 아니므로 받지 않고, 정지형이어도 멈춘 앱을 다시 띄우지 않는다.
  f.running(f.older, { frontend: false });
  f.state({ current: f.older, previous: null, highWater: f.older.revision });
  refused(f.backup(f.deployState), /api·frontend 컨테이너가 떠 있지 않습니다/u);
  const stoppedApp = f.backup(f.deployState, ['--stop-app']);
  assert.deepEqual(f.lines('lock.log'), [], '멈춘 앱을 백업이 멈추거나 다시 띄우지 않는다');
  refused(stoppedApp, /api·frontend 컨테이너가 떠 있지 않습니다/u);
  f.running(f.older, { api: false });
  refused(f.backup(f.deployState), /api·frontend 컨테이너가 떠 있지 않습니다/u);

  // 가동본의 이미지가 서버에 없으면 받으려 한다. 백업 계정에 레지스트리 자격이 없어 받지 못하면 거기서 멈춘다.
  f.images(f.older); f.running(f.newer); f.checkout(f.newer);
  f.state({ current: f.newer, previous: f.older, highWater: f.newer.revision });
  const absent = f.backup(f.deployState);
  assert.deepEqual(f.lines('pulls.log'), [f.newer.apiImage]);
  refused(absent, /pull access denied/u);

  // 기록에 가동본이 없거나 digest 로 고정되지 않았다.
  f.state({ highWater: f.older.revision });
  refused(f.backup(f.deployState), /가동본\(current\)을 읽지 못했습니다/u);
  f.state({ current: { ...f.older, apiImage: 'registry.example/egov/api:latest' }, highWater: f.older.revision });
  refused(f.backup(f.deployState), /가동본\(current\)을 읽지 못했습니다/u);
  rmSync(f.deployState.BACKUP_DEPLOY_STATE);
  refused(f.backup(f.deployState), /배포 기록\(.*\)이나 그 옆의 deploy\.lock 을 읽을 수 없습니다/u);

  // 배포가 잠금을 쥐고 있으면 기다리다(시험은 1초) 그만둔다. 잠금을 얻기 전에는 컨테이너도 이미지도 보지 않는다.
  f.images(f.older); f.running(f.older); f.checkout(f.older);
  f.state({ current: f.older, previous: null, highWater: f.older.revision });
  const holder = spawn('flock', [f.lock, 'sleep', '6']);
  t.after(() => holder.kill());
  await new Promise(resolve => setTimeout(resolve, 500));
  const blocked = f.backup(f.deployState);
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stderr, /진행 중인 배포가 1초 안에 끝나지 않았습니다/u);
  assert.deepEqual(f.lines('docker.log'), []);
  assert.deepEqual(f.sets(), []);
});

test('백업은 서버 overlay 를 compose 에 겹쳐 그 해시를 manifest 에 남기고, 수신기의 환경 파일을 글자 그대로 읽는다', { skip }, (t) => {
  const f = backupFixture(t);
  f.images(f.newer); f.running(f.newer); f.checkout(f.newer);
  f.state({ current: f.newer, previous: null, highWater: f.newer.revision });
  const overlay = path.join(f.root, 'server-overlay.yml');
  writeFileSync(overlay, 'services:\n  db:\n    container_name: egov-service-postgres\n');
  // 셸이나 systemd 로 읽으면 따옴표가 벗겨지고 $·# 가 해석되는 값이다(키가 아닌 시험 문자열). OLDPWD 는 bash 가 값 없이 export 해
  // 두는 이름이다 — 파일이 그 이름을 덮어도 백업이 원래 값을 읽다 멈추지 않아야 한다(아래의 종료 코드 단언이 본다).
  const literal = '{"k1":"a$b \'c\' #d"}';
  const envFile = path.join(f.root, 'deploy.env');
  writeFileSync(envFile, `# 수신기의 환경 파일\nDB_URL=jdbc:postgresql://db:5432/egovdb\n\nDEPLOY_COMPOSE_OVERLAY=${overlay}\nSAMPLE_KEYS_JSON=${literal}\n`
    + 'SHARED_NAME=from-deploy-env\nBACKUP_MODE=stop\nOLDPWD=/from-deploy-env\n');
  const hook = path.join(f.root, 'post-hook.sh');
  writeFileSync(hook, '#!/bin/bash\nenv > "$FAKE_ROOT/hook-env"\n', { mode: 0o700 });
  const ok = f.backup({ ...f.deployState, DB_URL: '', BACKUP_DEPLOY_ENV_FILE: envFile, BACKUP_POST_HOOK: hook,
    SHARED_NAME: 'from-backup-env', TRANSFER_TARGET: 'offsite' });
  assert.equal(ok.status, 0, ok.stderr);
  const sealed = f.manifest();
  assert.equal(sealed.compose_overlay_sha256, createHash('sha256').update(readFileSync(overlay)).digest('hex'));
  assert.equal(sealed.backup_mode, 'online', '백업 설정(BACKUP_*)은 수신기의 환경 파일에서 받지 않는다');
  assert.equal(readFileSync(path.join(f.root, 'env-seen-shared'), 'utf8'), 'from-deploy-env', '형상은 수신기의 환경 파일 값으로 해석한다');
  // 전송 훅은 백업 환경 그대로 받는다 — 수신기의 환경 파일이 더한 값(DB 비밀번호·키링 자리)은 없고, 바꾼 값은 그 전으로 돌아와 있다.
  const hookEnv = f.lines('hook-env');
  assert.ok(hookEnv.includes('TRANSFER_TARGET=offsite') && hookEnv.includes('SHARED_NAME=from-backup-env') && hookEnv.includes('DB_URL='),
    `전송 훅의 환경: ${hookEnv.filter(line => /^(TRANSFER_TARGET|SHARED_NAME|DB_URL)=/u.test(line)).join(', ')}`);
  assert.deepEqual(hookEnv.filter(line => /^(SAMPLE_KEYS_JSON|DEPLOY_COMPOSE_OVERLAY)=/u.test(line)), []);
  const composeCalls = f.lines('docker.log').filter(line => line.startsWith('compose '));
  assert.ok(composeCalls.length > 0);
  for (const call of composeCalls) {
    assert.ok(call.startsWith(`compose -f docker-compose.yml -f docker-compose.prod.yml -f ${overlay} `), `overlay 없이 부른 compose: ${call}`);
  }
  assert.equal(readFileSync(path.join(f.root, 'env-seen'), 'utf8'), literal, '환경 파일의 값이 compose 에 글자 그대로 넘어가야 한다');

  f.reset();
  const absent = f.backup({ ...f.deployState, DEPLOY_COMPOSE_OVERLAY: path.join(f.root, 'absent.yml') });
  assert.notEqual(absent.status, 0);
  assert.match(absent.stderr, /DEPLOY_COMPOSE_OVERLAY 파일이 없습니다/u);
  assert.deepEqual(f.lines('docker.log'), [], 'overlay 가 없으면 형상을 해석하기 전에 멈춘다');

  writeFileSync(envFile, 'DB_URL=jdbc:postgresql://db:5432/egovdb\nexport NOT_A_PAIR secret-looking-value\n');
  const malformed = f.backup({ ...f.deployState, DB_URL: '', BACKUP_DEPLOY_ENV_FILE: envFile });
  assert.notEqual(malformed.status, 0);
  assert.match(malformed.stderr, /2번째 줄이 KEY=값 형식이 아닙니다/u);
  assert.doesNotMatch(malformed.stderr, /secret-looking-value/u, '형식 오류는 값이 아니라 줄 번호만 알린다');
});

test('배포 복구 리허설은 합성 복원본에만 새 릴리스를 적용하고 실제 목표 버전 도달을 확인한다', (t) => {
  const next = mkdtempSync(path.join(tmpdir(), 'restore-upgrade-'));
  t.after(() => rmSync(next, { recursive: true, force: true }));
  for (const name of ['V2_9__old.sql', 'V2_170__next.sql', 'R__views.sql']) writeFileSync(path.join(next, name), 'SELECT 1;');
  const calls = [];
  const runtime = { flyway: (dir, args) => calls.push([dir, ...args]), psql: () => '2.170\n' };
  const backup = { schemaVersion: '2.169', synthetic: true };
  assert.throws(() => upgradeSyntheticRestore(runtime, { ...backup, synthetic: false }, next), /합성/u);
  const empty = path.join(next, 'empty');
  mkdirSync(empty);
  assert.throws(() => upgradeSyntheticRestore(runtime, backup, empty), /버전/u);
  assert.deepEqual(calls, []);
  assert.deepEqual(upgradeSyntheticRestore(runtime, backup, next), { from: '2.169', to: '2.170' });
  assert.deepEqual(calls, [[next, 'migrate'], [next, 'validate']]);
  for (const version of ['2.169', '2.9', '', '2.171', '2.169.1']) {
    assert.throws(() => upgradeSyntheticRestore({ ...runtime, psql: () => version }, backup, next), /버전/u);
  }
});

test('배포 실패와 복원 성공을 분리해 기록하고 두 단계 모두 통과해야 성공한다', () => {
  const backup = { synthetic: true, schemaVersion: '2.169', sha256: { 'db.dump': 'same' } };
  for (const restore of ['PASS', 'FAIL']) {
    for (const status of ['PASS', 'FAIL']) {
      const summary = { backup, status: restore };
      const upgrade = { from: '2.169', dumpSha256: 'same', millis: 20, status };
      recordUpgrade(summary, upgrade);
      assert.equal(summary.upgrade.restoreStatus, restore);
      assert.equal(summary.status, restore === 'PASS' && status === 'PASS' ? 'PASS' : 'FAIL');
      assert.throws(() => recordUpgrade(summary, { ...upgrade, dumpSha256: 'other' }), /백업/);
    }
  }
});
