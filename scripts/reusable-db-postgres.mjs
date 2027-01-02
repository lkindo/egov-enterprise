/**
 * DB 번들 생성의 바탕 — 명령 실행, 소유한 PostgreSQL 컨테이너 조작, pg_dump 정리.
 * 임시 DB 이름은 test_reusable_base_ 로 시작하는 것만 지운다.
 */
import { spawnSync } from 'node:child_process';
import { COMPOSER_POSTGRES_IMAGE } from './project-composer-postgres.mjs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const TEMP_DB_PREFIX = 'test_reusable_base_';
const MAX_BUFFER = 128 * 1024 * 1024;

function fail(message) {
  throw new Error(message);
}

function run(command, args, { input, capture = false, quiet = false } = {}) {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    input,
    encoding: null,
    maxBuffer: MAX_BUFFER,
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const stderr = result.stderr?.toString('utf8').trim();
    fail(`${command} 실행 실패(exit ${result.status})${stderr ? `: ${stderr}` : ''}`);
  }
  if (!quiet && !capture && result.stderr?.length) process.stderr.write(result.stderr);
  return result.stdout ?? Buffer.alloc(0);
}

export function git(args) {
  return run('git', args, { capture: true }).toString('utf8').trim();
}

export function assertIdentifier(value, label) {
  if (!value || !/^[a-zA-Z0-9_]+$/.test(value)) fail(`${label} 식별자가 안전하지 않다: ${value}`);
  return value;
}

export function assertContainerName(value) {
  if (!value || !/^[a-zA-Z0-9_.-]+$/.test(value)) fail(`container 이름이 안전하지 않다: ${value}`);
  return value;
}

function docker(args, options = {}) {
  return run('docker', args, options);
}

function dockerExec(container, args, options = {}) {
  return docker(['exec', '-i', container, ...args], options);
}

export function psql(container, user, database, sql) {
  return dockerExec(
    container,
    ['psql', '--username', user, '--dbname', database, '--no-psqlrc', '--tuples-only', '--no-align', '--set', 'ON_ERROR_STOP=1', '--command', sql],
    { capture: true },
  ).toString('utf8').trim();
}

export function listObjects(container, user, database, kind) {
  const query = kind === 'table'
    ? "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename"
    : "SELECT sequencename FROM pg_sequences WHERE schemaname='public' ORDER BY sequencename";
  const output = psql(container, user, database, query);
  return output ? output.split(/\r?\n/).map((value) => value.trim()).filter(Boolean) : [];
}

export function listSequenceDetails(container, user, database) {
  const sql = `
    SELECT seq.relname || E'\\t' || COALESCE((
      SELECT owner.relname
      FROM pg_depend dependency
      JOIN pg_class owner ON owner.oid = dependency.refobjid
      WHERE dependency.objid = seq.oid
        AND dependency.refobjsubid > 0
        AND dependency.deptype IN ('a', 'i')
        AND owner.relkind IN ('r', 'p')
      LIMIT 1
    ), '')
    FROM pg_class seq
    JOIN pg_namespace namespace ON namespace.oid = seq.relnamespace
    WHERE namespace.nspname = 'public' AND seq.relkind = 'S'
    ORDER BY seq.relname`;
  const output = psql(container, user, database, sql);
  return output
    ? output.split(/\r?\n/).filter(Boolean).map((line) => {
        const [name, ownerTable] = line.split('\t');
        return { name, ownerTable: ownerTable || null };
      })
    : [];
}

export function quoteSqlIdentifier(value) {
  return `"${value.replaceAll('"', '""')}"`;
}

export function sanitizePgDump(buffer, title) {
  const body = buffer
    .toString('utf8')
    .split(/\r?\n/)
    .filter((line) => !/^\\(?:restrict|unrestrict)\b/.test(line)
      // Flyway reuses its connection for later unqualified repeatable seeds.
      // pg_dump's own objects are qualified; keep the caller's configured schema.
      && line !== "SELECT pg_catalog.set_config('search_path', '', false);")
    .join('\n')
    .trimEnd();
  return `-- ${title}\n-- 재사용 생성기가 구성(config/modules)으로 생성함. 수동 편집 금지.\n\n${body}\n`;
}

export function inspectContainer(container) {
  const raw = docker(['inspect', container], { capture: true }).toString('utf8');
  const [inspection] = JSON.parse(raw);
  if (!inspection?.State?.Running) fail(`PostgreSQL container가 실행 중이 아니다: ${container}`);
  const env = Object.fromEntries(
    (inspection.Config?.Env ?? []).map((entry) => {
      const index = entry.indexOf('=');
      return index < 0 ? [entry, ''] : [entry.slice(0, index), entry.slice(index + 1)];
    }),
  );
  return {
    image: inspection.Config?.Image,
    user: assertIdentifier(env.POSTGRES_USER, 'POSTGRES_USER'),
    database: assertIdentifier(env.POSTGRES_DB, 'POSTGRES_DB'),
  };
}

export function createDatabase(container, user, database) {
  dockerExec(container, ['createdb', '--username', user, database]);
}

export function dropTemporaryDatabase(container, user, database) {
  if (!database.startsWith(TEMP_DB_PREFIX) || !/^[a-z0-9_]+$/.test(database)) {
    fail(`임시 DB 삭제 안전조건 위반: ${database}`);
  }
  dockerExec(container, ['dropdb', '--username', user, '--if-exists', database], { quiet: true });
}

export function dump(container, user, database, args) {
  return dockerExec(
    container,
    ['pg_dump', '--username', user, '--dbname', database, '--no-owner', '--no-privileges', ...args],
    { capture: true },
  );
}

/**
 * 표를 기본 키 순서로 다시 쓰는 SQL(GAP-REPRO-001). pg_dump 의 데이터 덤프는 행을 물리 순서로 내보내므로, 같은 구성을
 * 다시 만들어도 행 순서가 달라져 seed 파일과 lock 해시가 흔들렸다. CLUSTER 로 기본 키 순서로 다시 쓴 뒤 클러스터 표시는
 * 지운다. 기본 키가 없는 표는 순서를 정할 수 없으므로 실패한다.
 */
export function orderByPrimaryKeySql(tables) {
  if (!Array.isArray(tables) || tables.length === 0) fail('행 순서를 정할 표가 없다');
  const names = tables.map((table) => `'${assertIdentifier(table, 'seed table')}'`).join(', ');
  return [
    'DO $$',
    'DECLARE target text; pk text;',
    'BEGIN',
    `  FOREACH target IN ARRAY ARRAY[${names}]::text[] LOOP`,
    '    SELECT i.relname INTO pk FROM pg_index x',
    '      JOIN pg_class t ON t.oid = x.indrelid JOIN pg_class i ON i.oid = x.indexrelid',
    '      JOIN pg_namespace n ON n.oid = t.relnamespace',
    "      WHERE n.nspname = 'public' AND t.relname = target AND x.indisprimary;",
    "    IF pk IS NULL THEN RAISE EXCEPTION 'seed table % has no primary key to order rows', target; END IF;",
    "    EXECUTE format('CLUSTER public.%I USING %I', target, pk);",
    "    EXECUTE format('ALTER TABLE public.%I SET WITHOUT CLUSTER', target);",
    '  END LOOP;',
    'END $$;',
  ].join('\n');
}

/** 표 데이터를 기본 키 순서로 덤프한다. 번들의 데이터 seed 는 이 함수로만 만든다(GAP-REPRO-001). */
export function dumpTableData(container, user, database, tables, args = []) {
  restore(container, user, database, orderByPrimaryKeySql(tables));
  return dump(container, user, database, [
    '--data-only', ...args, ...tables.map((table) => `--table=public.${assertIdentifier(table, 'seed table')}`),
  ]);
}

const restoreCommand = (user, database) => ['psql', '--username', user, '--dbname', database, '--no-psqlrc', '--set', 'ON_ERROR_STOP=1'];

export function restore(container, user, database, sql) {
  dockerExec(container, restoreCommand(user, database), { input: Buffer.isBuffer(sql) ? sql : Buffer.from(sql, 'utf8'), quiet: true });
}

/** Contract 앞뒤를 따로 전송하고, 파일마다 새 psql 세션과 트랜잭션을 쓴다. */
export function restoreVersioned(container, { user, image }, database, migrations) {
  const blocks = migrations.map(({ sql }) => Buffer.from(`BEGIN;\n${sql.toString('utf8')}\nCOMMIT;`));
  if (image !== COMPOSER_POSTGRES_IMAGE) {
    for (const block of blocks) restore(container, user, database, block);
    return;
  }
  // 파이프의 짧은 읽기는 fullblock 으로 모으고, 다음 파일은 읽지 않는다. COMMIT; 으로 끝나 명령 치환이 줄바꿈을 잃지 않는다.
  // 실패 시 입력을 끝까지 받아야 Docker 의 쓰기 오류가 psql 오류를 덮지 않는다.
  const script = `set -o pipefail
    sizes=$1
    shift
    fail() { echo "$2 migration #$index (batch from $0)" >&2; cat >/dev/null; exit "$1"; }
    index=0
    for size in $sizes; do
      index=$((index + 1))
      block=$(dd bs="$size" count=1 iflag=fullblock status=none) || fail "$?" Read
      [ "$(printf %s "$block" | wc -c)" -eq "$size" ] || fail 1 Incomplete
      printf %s "$block" | "$@" || fail "$?" Failed
    done`;
  const firstVersion = migrations[0].name.split('__')[0];
  dockerExec(container, ['sh', '-ec', script, firstVersion, blocks.map(block => block.length).join(' '), ...restoreCommand(user, database)],
    { input: Buffer.concat(blocks), quiet: true });
}

