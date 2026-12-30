/**
 * CUBRID 어댑터(설계서 §6, 제한 지원). 11.4 ko_KR.utf8 기준이다.
 * CHECK 를 엔진이 집행하지 않아 BEFORE 트리거로 옮기고, 트리거 조건은 NULL 이면 결과가 흔들리므로 위반식으로 쓴다.
 * 참조 무결성은 트리거로 판정하지 않는다. 경합에서 고아가 남기 때문이다(ADR-0047 결정 9).
 */
import { columnsIn, containsOp, gap } from './project-composer-vendor-model.mjs';
import { assertCoverage, createEmission, emitRows, escapeString, nextValues, renderExpression, violationExpression } from './project-composer-vendor-sql.mjs';

/** 따옴표로 감싸 만드는 예약어 컬럼. Hibernate 방언(NuriCubridDialect.RESERVED_IDENTIFIERS)이 같은 이름만 따옴표로 낸다 — 벤더 시험이 대조한다. */
export const CUBRID_RESERVED = Object.freeze(new Set(['role', 'data_type']));
const RESERVED = CUBRID_RESERVED;
const identifier = name => (RESERVED.has(name) ? `"${name}"` : name);
const string = value => `'${escapeString(value)}'`;

function physicalType(column) {
  const { type } = column;
  switch (type.kind) {
    case 'varchar': return `VARCHAR(${type.length})`;
    case 'text': case 'json': return 'STRING';
    case 'uuid': return 'CHAR(36)';
    // BLOB 은 행 밖 파일(lob-base-path)에 담기는 LOB 이라 DB 백업과 따로 놀고, Hibernate 는 byte[] 에 VARBINARY 를 기대한다(2026-11-06 실측).
    case 'binary': return 'BIT VARYING';
    case 'timestamp': return 'DATETIME';
    case 'date': return 'DATE';
    case 'bigint': return 'BIGINT';
    case 'integer': return 'INT';
    case 'numeric': return type.precision === null ? 'DECIMAL(38,10)' : `DECIMAL(${type.precision},${type.scale ?? 0})`;
    default: return gap(`CUBRID 타입 없음: ${type.kind}`);
  }
}

function defaultClause(column, emission, table) {
  const value = column.default;
  if (!value) return '';
  switch (value.kind) {
    case 'now': return ' DEFAULT SYS_DATETIME';
    // 서버 시계는 한국 시간이다(엔진 TZ, 앱 기동 점검이 UTC 차이 540분을 요구). DEFAULT 에 TO_CHAR 식을 받는다(2026-11-06 실측).
    case 'kst-date': return " DEFAULT TO_CHAR(SYS_DATE, 'YYYYMMDD')";
    case 'number': return ` DEFAULT ${value.value}`;
    case 'string': return ` DEFAULT ${string(value.value)}`;
    default:
      // DEFAULT 에 시퀀스·UUID·표현식을 쓸 수 없다. 값은 앱이 채운다.
      emission.degrade(`${table.name}.${column.name}:default`, 'DB 기본값이 없어 앱이 값을 채운다');
      return '';
  }
}

const dialectFor = prefix => ({
  column: name => `${prefix}${identifier(name)}`,
  string,
  charLength: inner => `CHAR_LENGTH(${inner})`,
  regex: (node, render) => `${render(node.arg)} REGEXP BINARY ${string(node.pattern)}`,
  addSeconds(inner, seconds) {
    if (seconds % 60) gap(`분 단위가 아닌 간격: ${seconds}`);
    return `DATE_ADD(${inner}, INTERVAL ${seconds / 60} MINUTE)`;
  },
  // JSON 타입과 UPDATE 트리거를 함께 쓰면 클라이언트가 종료된다. 첫 글자와 길이만 본다. 깨진 JSON 은 앱이 막는다.
  jsonViolation: (column, maxBytes) => `${column} IS NOT NULL AND (LEFT(LTRIM(${column}), 1) <> '{' OR LENGTH(${column}) > ${maxBytes})`,
});

/** 트리거 조건이 NULL 이면 결과가 흔들리므로 언제나 참·거짓인 "다름" 식을 쓴다. */
const differs = (left, right) => `((${left} IS NULL AND ${right} IS NOT NULL) OR (${left} IS NOT NULL AND ${right} IS NULL) OR (${left} IS NOT NULL AND ${right} IS NOT NULL AND ${left} <> ${right}))`;

const appendOnly = (emission, table, trigger) => {
  emission.sql(`CREATE TRIGGER ${trigger.name}_u BEFORE UPDATE ON ${table.name} EXECUTE REJECT`);
  emission.sql(`CREATE TRIGGER ${trigger.name}_d BEFORE DELETE ON ${table.name} IF ((SELECT COUNT(*) FROM tb_sys_ledger_permit WHERE permit_key = ${string(trigger.permit)}) = 0) EXECUTE REJECT`);
  emission.expect('triggers', table.name, `${trigger.name}_u`);
  emission.expect('triggers', table.name, `${trigger.name}_d`);
};

const syncPair = (emission, table, trigger) => {
  const [key] = table.primaryKey.columns;
  const { legacy, current } = trigger;
  emission.sql(`CREATE TRIGGER ${trigger.name}_c BEFORE INSERT ON ${table.name} IF (new.${legacy} IS NOT NULL AND new.${current} IS NOT NULL AND new.${legacy} <> new.${current}) EXECUTE REJECT`);
  emission.sql(`CREATE TRIGGER ${trigger.name}_a AFTER INSERT ON ${table.name} IF (obj.${current} IS NULL AND obj.${legacy} IS NOT NULL) EXECUTE UPDATE ${table.name} SET ${current} = obj.${legacy} WHERE ${key} = obj.${key}`);
  emission.sql(`CREATE TRIGGER ${trigger.name}_b AFTER INSERT ON ${table.name} IF (obj.${legacy} IS NULL AND obj.${current} IS NOT NULL) EXECUTE UPDATE ${table.name} SET ${legacy} = obj.${current} WHERE ${key} = obj.${key}`);
  // AFTER 트리거는 REJECT 를 쓸 수 없다. 두 값을 함께 다르게 고치면 조건이 풀리지 않아 트리거 깊이 초과로 문장이 되돌려진다.
  const legacyChanged = differs(`obj.${legacy}`, `old.${legacy}`), currentChanged = differs(`obj.${current}`, `old.${current}`);
  emission.sql(`CREATE TRIGGER ${trigger.name}_u AFTER UPDATE ON ${table.name} IF (${differs(`obj.${legacy}`, `obj.${current}`)}) EXECUTE UPDATE ${table.name} SET ${legacy} = CASE WHEN ${currentChanged} AND NOT ${legacyChanged} THEN obj.${current} ELSE ${legacy} END, ${current} = CASE WHEN ${legacyChanged} AND NOT ${currentChanged} THEN obj.${legacy} ELSE ${current} END WHERE ${key} = obj.${key}`);
  for (const suffix of ['c', 'a', 'b', 'u']) emission.expect('triggers', table.name, `${trigger.name}_${suffix}`);
};

/** 그림자 키가 컬럼 하나의 값과 이은 키 전체에 두는 글자 수. */
const SHADOW_PART = 1100;
const SHADOW_KEY = 2500;

/** 그림자 키에 넣는 컬럼 값의 최대 글자 수. 문자열이 아닌 타입은 문자열로 바꾼 값의 넉넉한 상한이고, 길이를 모르는 타입은 null 이다. */
function shadowTextLength({ type }) {
  switch (type.kind) {
    case 'varchar': return type.length;
    case 'uuid': return 36;
    case 'bigint': return 20;
    case 'integer': return 11;
    // 부호·앞의 0·소수점: numeric(1,1) 의 -0.9 는 정밀도보다 3자 길다.
    case 'numeric': return (type.precision ?? 38) + 3;
    case 'date': case 'timestamp': return 64;
    default: return null;
  }
}

/** 복합 UNIQUE 의 일부 NULL 중복을 엔진이 거부한다. 모든 키가 찼을 때만(부분 유일이면 조건까지 만족할 때만) 값을 갖는 그림자 키에 UNIQUE 를 건다. */
function shadowUnique(emission, table, unique, order, condition = null) {
  // 값을 VARCHAR(1100) 으로 바꿔 VARCHAR(2500) 키에 잇는다. 더 길 수 있으면 잘리거나 거부돼, PostgreSQL 이 구분하는 두 값을 같게 보거나 정상 행을 막는다.
  const lengths = unique.columns.map(name => shadowTextLength(table.columns.find(column => column.name === name)));
  if (lengths.some(length => length === null || length > SHADOW_PART)) gap(`${unique.name}: 그림자 키에 ${SHADOW_PART}자를 넘을 수 있는 컬럼이 있어 유일성을 지켜 옮길 수 없다`);
  const keyLength = lengths.reduce((sum, length) => sum + String(length).length + 1 + length, lengths.length - 1);
  if (keyLength > SHADOW_KEY) gap(`${unique.name}: 그림자 키가 ${SHADOW_KEY}자를 넘을 수 있어 유일성을 지켜 옮길 수 없다`);
  const key = `uq_key_${order}`;
  const whole = unique.columns.map(name => `obj.${name} IS NOT NULL`).join(' AND ');
  const guard = condition ? `(${condition}) AND ${whole}` : whole;
  // 길이를 앞에 붙여 구분자가 값에 들어 있어도 서로 다른 키가 같아지지 않게 한다.
  const value = unique.columns.map(name => `CAST(CHAR_LENGTH(CAST(obj.${name} AS VARCHAR(${SHADOW_PART}))) AS VARCHAR(10)) || ':' || CAST(obj.${name} AS VARCHAR(${SHADOW_PART}))`).join(" || ':' || ");
  const where = table.primaryKey.columns.map(name => `${name} = obj.${name}`).join(' AND ');
  emission.sql(`ALTER TABLE ${table.name} ADD COLUMN ${key} VARCHAR(${SHADOW_KEY})`);
  emission.sql(`CREATE UNIQUE INDEX ${unique.name} ON ${table.name} (${key})`);
  emission.sql(`CREATE TRIGGER ${unique.name}_ki AFTER INSERT ON ${table.name} IF (${guard}) EXECUTE UPDATE ${table.name} SET ${key} = ${value} WHERE ${where}`);
  emission.sql(`CREATE TRIGGER ${unique.name}_ku AFTER UPDATE ON ${table.name} IF (NVL(obj.${key}, CHR(30)) <> NVL(CASE WHEN ${guard} THEN ${value} END, CHR(30))) EXECUTE UPDATE ${table.name} SET ${key} = CASE WHEN ${guard} THEN ${value} END WHERE ${where}`);
  emission.expect('columns', table.name, key);
  emission.expect('indexes', table.name, unique.name);
  emission.expectUnique(table.name, unique.name, [key]);
  emission.expect('triggers', table.name, `${unique.name}_ki`);
  emission.expect('triggers', table.name, `${unique.name}_ku`);
  emission.cover(unique.name, 'shadow-unique');
}

/**
 * CUBRID 의 FK 는 부모 PK 만 참조한다. 부모의 PK 를 다른 FK 가 쓰지 않으면 UNIQUE 와 맞바꾸고,
 * 쓰고 있으면 키 전용 표를 두어 진짜 FK 가 그 PK 를 보게 한다.
 */
function planForeignKeyTargets(model) {
  const byName = new Map(model.tables.map(table => [table.name, table]));
  const swaps = new Map(), keyTables = new Map();
  const same = (left, right) => left.length === right.length && left.every((item, index) => item === right[index]);
  for (const table of model.tables) {
    for (const key of table.foreignKeys) {
      const parent = byName.get(key.parentTable);
      if (same(parent.primaryKey.columns, key.parentColumns)) continue;
      const unique = parent.uniques.find(item => same(item.columns, key.parentColumns));
      if (!unique) gap(`${key.name}: 부모 키가 UNIQUE 도 PK 도 아니다`);
      const primaryUsed = model.tables.some(other => other.foreignKeys.some(item => item.parentTable === parent.name && same(item.parentColumns, parent.primaryKey.columns)));
      if (!primaryUsed) swaps.set(parent.name, unique);
      else {
        if (key.parentColumns.length !== 1) gap(`${key.name}: 복합 키 전용 표는 문법 밖이다`);
        keyTables.set(parent.name, { table: parent, column: key.parentColumns[0], name: `${parent.name}_key` });
      }
    }
  }
  return { swaps, keyTables };
}

function emitSchema(model) {
  const emission = createEmission('cubrid');
  const { swaps, keyTables } = planForeignKeyTargets(model);
  for (const sequence of model.sequences) {
    emission.sql(`CREATE SERIAL ${sequence.name} START WITH 1 INCREMENT BY ${sequence.increment}`);
    emission.expect('sequences', '', sequence.name);
  }
  for (const table of model.tables) {
    const swapped = swaps.get(table.name);
    const primary = swapped ?? table.primaryKey;
    const lines = table.columns.map(column => {
      emission.expect('columns', table.name, column.name);
      const required = !column.nullable || (swapped && swapped.columns.includes(column.name));
      if (required && column.nullable) emission.degrade(`${table.name}.${column.name}:not-null`, 'FK 대상이라 PK 로 올리면서 NOT NULL 이 된다');
      return `  ${identifier(column.name)} ${physicalType(column)}${column.identity ? ' AUTO_INCREMENT' : ''}${defaultClause(column, emission, table)}${required ? ' NOT NULL' : ''}`;
    });
    if (primary) {
      lines.push(`  CONSTRAINT ${primary.name} PRIMARY KEY (${primary.columns.map(identifier).join(', ')})`);
      emission.cover(table.primaryKey.name, 'primary-key');
      emission.cover(primary.name, 'primary-key');
    }
    emission.sql(`CREATE TABLE ${table.name} (\n${lines.join(',\n')}\n)`);
    if (primary) emission.expectUnique(table.name, primary.name, primary.columns);
    if (swapped) {
      const name = `uk_${table.primaryKey.name}`;
      emission.sql(`ALTER TABLE ${table.name} ADD CONSTRAINT ${name} UNIQUE (${table.primaryKey.columns.map(identifier).join(', ')})`);
      emission.expect('indexes', table.name, name);
      emission.expectUnique(table.name, name, table.primaryKey.columns);
    }
    emission.expect('indexes', table.name, primary.name);
  }
  for (const { table, column, name } of keyTables.values()) {
    const { type } = table.columns.find(item => item.name === column);
    emission.sql(`CREATE TABLE ${name} (${column} VARCHAR(${type.length}) PRIMARY KEY)`);
    emission.expect('columns', name, column);
    emission.expect('indexes', name, `pk_${name}_${column}`);
    emission.expectUnique(name, `pk_${name}_${column}`, [column]);
    emission.sql(`CREATE TRIGGER ${name}_i AFTER INSERT ON ${table.name} EXECUTE INSERT INTO ${name} VALUES (obj.${column})`);
    emission.sql(`CREATE TRIGGER ${name}_d BEFORE DELETE ON ${table.name} EXECUTE DELETE FROM ${name} WHERE ${column} = obj.${column}`);
    emission.sql(`CREATE TRIGGER ${name}_u BEFORE UPDATE ON ${table.name} IF (new.${column} <> obj.${column}) EXECUTE UPDATE ${name} SET ${column} = new.${column} WHERE ${column} = obj.${column}`);
    for (const suffix of ['i', 'd', 'u']) emission.expect('triggers', table.name, `${name}_${suffix}`);
  }
  let shadow = 0;
  for (const table of model.tables) {
    for (const unique of table.uniques) {
      if (swaps.get(table.name) === unique) continue;
      const nullable = unique.columns.some(name => table.columns.find(column => column.name === name).nullable);
      if (unique.columns.length > 1 && nullable) {
        shadow += 1;
        shadowUnique(emission, table, unique, shadow);
        continue;
      }
      emission.sql(`ALTER TABLE ${table.name} ADD CONSTRAINT ${unique.name} UNIQUE (${unique.columns.map(identifier).join(', ')})`);
      emission.expect('indexes', table.name, unique.name);
      emission.expectUnique(table.name, unique.name, unique.columns);
      emission.cover(unique.name, 'unique');
    }
  }
  const newRow = dialectFor('new.');
  for (const table of model.tables) {
    for (const key of table.foreignKeys) {
      if (key.deferrable) emission.degrade(`${key.name}:deferrable`, 'FK 를 지연 검사할 수 없다. 쓰는 순서를 원본에서 맞춘다');
      const target = keyTables.get(key.parentTable);
      const usesKeyTable = target && key.parentColumns[0] === target.column;
      emission.sql(`ALTER TABLE ${table.name} ADD CONSTRAINT ${key.name} FOREIGN KEY (${key.columns.map(identifier).join(', ')}) REFERENCES ${usesKeyTable ? target.name : key.parentTable} (${key.parentColumns.map(identifier).join(', ')})${key.onDeleteCascade ? ' ON DELETE CASCADE' : ''}`);
      emission.expect('indexes', table.name, key.name);
      emission.cover(key.name, usesKeyTable ? 'key-table-foreign-key' : 'foreign-key');
    }
    for (const check of table.checks) {
      if (columnsIn(check.expression).size === 0) gap(`${check.name}: 컬럼을 읽지 않는 CHECK`);
      const violation = violationExpression(check.expression, newRow, table);
      emission.sql(`CREATE TRIGGER ${check.name}_i BEFORE INSERT ON ${table.name} IF (${violation}) EXECUTE REJECT`);
      emission.sql(`CREATE TRIGGER ${check.name}_u BEFORE UPDATE ON ${table.name} IF (${violation}) EXECUTE REJECT`);
      emission.expect('triggers', table.name, `${check.name}_i`);
      emission.expect('triggers', table.name, `${check.name}_u`);
      emission.cover(check.name, 'trigger-check');
    }
    for (const index of table.indexes) {
      if (index.method === 'trigram') {
        emission.degrade(index.name, '부분 문자열 검색 인덱스가 없어 URL 부분 검색이 느려진다. 결과는 같다');
        continue;
      }
      if (index.where && index.unique) {
        if (index.columns.some(column => column.expression)) gap(`${index.name}: 식이 든 조건부 유일 인덱스는 유일성을 지켜 옮길 수 없다`);
        if (['jsonType', 'octetLength', 'regex', 'addSeconds'].some(op => containsOp(index.where, op))) {
          gap(`${index.name}: 지원하지 않는 조건식의 조건부 유일 인덱스는 옮길 수 없다`);
        }
        shadow += 1;
        const condition = renderExpression(index.where, dialectFor('obj.'), table);
        shadowUnique(emission, table, { name: index.name, columns: index.columns.map(column => column.name) }, shadow, condition);
        continue;
      }
      if (index.where) emission.degrade(`${index.name}:partial`, '부분 인덱스 문법을 쓰지 않고 일반 인덱스로 둔다');
      if (index.unique && index.columns.length > 1 && index.columns.some(column => table.columns.find(item => item.name === column.name).nullable)) {
        // 독립 유일 인덱스도 제약과 같이 일부 NULL 행을 중복으로 본다. 그림자 키는 컬럼 값을 이으므로 식 키는 옮기지 못해 멈춘다.
        if (index.columns.some(column => column.expression)) gap(`${index.name}: 식이 든 복합 유일 인덱스는 NULL 의미를 지켜 옮길 수 없다`);
        shadow += 1;
        shadowUnique(emission, table, { name: index.name, columns: index.columns.map(column => column.name) }, shadow);
        continue;
      }
      // 함수 키 유일 인덱스는 만들 수 없다(CREATE UNIQUE INDEX ... (TRIM(v)) 가 invalid create index, 2026-11-06 실측).
      if (index.unique && index.columns.some(column => column.expression)) gap(`${index.name}: 식이 든 유일 인덱스는 CUBRID 에서 만들 수 없다`);
      const columns = index.columns.map(column => (column.expression === 'trim' ? `TRIM(${column.name})` : `${identifier(column.name)}${column.descending ? ' DESC' : ''}`));
      if (index.unique) emission.expectUnique(table.name, index.name, index.columns.map(column => column.name));
      emission.sql(`CREATE ${index.unique ? 'UNIQUE ' : ''}INDEX ${index.name} ON ${table.name} (${columns.join(', ')})`);
      emission.expect('indexes', table.name, index.name);
      emission.cover(index.name, 'index');
    }
  }
  // 행마다 고유 토큰을 키로 둔다. 바깥 트랜잭션이 중단된 채 안쪽이 같은 허가를 내도 서로의 미커밋 키를 기다리지 않는다(Oracle 과 같다).
  //   DEFAULT 에 UUID·시퀀스를 쓸 수 없어 토큰은 AUTO_INCREMENT 다. 트리거는 보이는 행(자기 미커밋 행)만 센다(2026-11-06 실측).
  emission.sql('CREATE TABLE tb_sys_ledger_permit (permit_token BIGINT AUTO_INCREMENT PRIMARY KEY, permit_key VARCHAR(50) NOT NULL)');
  emission.expect('columns', 'tb_sys_ledger_permit', 'permit_token');
  emission.expect('columns', 'tb_sys_ledger_permit', 'permit_key');
  emission.expect('indexes', 'tb_sys_ledger_permit', 'pk_tb_sys_ledger_permit_permit_token');
  emission.expectUnique('tb_sys_ledger_permit', 'pk_tb_sys_ledger_permit_permit_token', ['permit_token']);
  // 응용 잠금은 슬롯 표의 행 잠금이다(Oracle·MySQL 계열과 같은 수). 재귀 CTE 는 2,000회에서 멈춰 256행을 서로 곱해 채운다(2026-11-06 실측).
  emission.sql('CREATE TABLE tb_sys_lock_slot (lock_slot_no INT NOT NULL PRIMARY KEY)');
  emission.expect('columns', 'tb_sys_lock_slot', 'lock_slot_no');
  emission.expect('indexes', 'tb_sys_lock_slot', 'pk_tb_sys_lock_slot_lock_slot_no');
  emission.expectUnique('tb_sys_lock_slot', 'pk_tb_sys_lock_slot_lock_slot_no', ['lock_slot_no']);
  emission.sql('INSERT INTO tb_sys_lock_slot (lock_slot_no) WITH RECURSIVE d (n) AS (SELECT 0 FROM db_root UNION ALL SELECT n + 1 FROM d WHERE n < 255) SELECT a.n * 256 + b.n FROM d a, d b');
  for (const table of model.tables) {
    for (const trigger of table.triggers) {
      if (trigger.kind === 'append-only') appendOnly(emission, table, trigger);
      else syncPair(emission, table, trigger);
      emission.cover(trigger.name, trigger.kind);
    }
  }
  emission.degradations.push({ name: 'check-cost', reason: 'CHECK 를 트리거로 집행해 쓰기마다 평가한다' });
  emission.degradations.push({ name: 'json-validity', reason: 'JSON 형식을 DB 가 보장하지 못한다. 첫 글자와 길이만 본다' });
  emission.degradations.push({ name: 'timestamp-precision', reason: '시각이 밀리초까지다' });
  emission.degradations.push({ name: 'skip-locked', reason: 'SKIP LOCKED 가 없어 작업 선점은 상태 비교로 처리량이 줄어든다' });
  // 오름차순에서 NULL 이 맨 앞이다(2026-11-06 실측). MySQL·SQL Server 와 같은 고정 저하다.
  emission.degradations.push({ name: 'null-order', reason: 'NULL 을 가장 작은 값으로 정렬해 NULL 이 들 수 있는 정렬 키의 순서가 PostgreSQL 과 반대다' });
  // 부모 행을 FOR UPDATE 로 잠근 동안 자식 행 갱신이 FK 컬럼을 바꾸지 않아도 기다린다(2026-11-06 실측). 첨부를 덧붙이는 동안 같은 게시글 수정이 기다린다.
  emission.degradations.push({ name: 'parent-lock-wait', reason: '부모 행이 잠긴 동안 자식 행 갱신이 기다려 동시 수정이 대기 상한 뒤 거절될 수 있다' });
  return assertCoverage(model, emission);
}

function literal(column, value) {
  if (value === null) return 'NULL';
  const { kind } = column.type;
  if (kind === 'bigint' || kind === 'integer' || kind === 'numeric') return String(value);
  if (kind === 'timestamp') return `DATETIME'${String(value).replace('T', ' ').slice(0, 23)}'`;
  if (kind === 'date') return `DATE'${String(value).slice(0, 10)}'`;
  if (kind === 'binary') return `X'${String(value).replace(/^\\x/, '')}'`;
  return string(typeof value === 'object' ? JSON.stringify(value) : String(value));
}

/**
 * 시드는 같은 표의 연속 INSERT 를 여러 행 INSERT 하나로 묶는다. 드라이버는 문장마다 브로커를 세 번 오가고(prepare·execute·close) 서버도 문장마다
 * 해석한다 — 한 행씩 넣으면 시드 18,000여 행이 앱 첫 기동의 Flyway 를 2~5분 붙잡았다(2026-11-07 대표 E2E 의 브로커 SQL 로그: 행당 약 10ms,
 * meta_standard_terms 13,246행에 서버만 77초). 넣는 행과 순서는 같고 행 단위 트리거도 행마다 돈다. 자기 참조 FK 가 있는 표는 부모를 먼저 넣는
 * 순서가 뜻을 가지므로 묶지 않는다. 문장은 100행, 그리고 문장 본문(머리·구분자 포함, 기준선 파일이 붙이는 끝 쌍반점 제외)의 UTF-8 128 KiB 를 넘기기
 * 전에 끊는다 — 한 행이 그보다 크면
 * 그 행만 한 문장이다(묶지 않을 때와 같다).
 */
export const CUBRID_SEED_ROWS_PER_INSERT = 100;
export const CUBRID_SEED_BYTES_PER_INSERT = 128 * 1024;
const SINGLE_ROW_INSERT = /^(INSERT INTO (\S+) \([^)]*\) VALUES )(\(.*\))$/s;
const SEPARATOR = ', ';
const utf8 = text => Buffer.byteLength(text, 'utf8');

export function batchSeedInserts(model, statements, rowsPerInsert = CUBRID_SEED_ROWS_PER_INSERT, bytesPerInsert = CUBRID_SEED_BYTES_PER_INSERT) {
  const selfReferencing = new Set(model.tables.filter(table => table.foreignKeys.some(key => key.parentTable === table.name)).map(table => table.name));
  const batched = [];
  let head = null, values = [], size = 0;
  const flush = () => {
    if (head) batched.push(`${head}${values.join(SEPARATOR)}`);
    head = null; values = []; size = 0;
  };
  for (const statement of statements) {
    const match = typeof statement === 'string' ? SINGLE_ROW_INSERT.exec(statement) : null;
    if (!match || selfReferencing.has(match[2])) {
      flush();
      batched.push(statement);
      continue;
    }
    const [, prefix, , row] = match;
    const rowBytes = utf8(row);
    if (head !== prefix || values.length >= rowsPerInsert || size + utf8(SEPARATOR) + rowBytes > bytesPerInsert) flush();
    if (head === null) {
      head = prefix;
      size = utf8(prefix);
    } else {
      size += utf8(SEPARATOR);
    }
    values.push(row);
    size += rowBytes;
  }
  flush();
  return batched;
}

export const cubridAdapter = {
  id: 'cubrid', label: 'CUBRID',
  identifier, literal, emitSchema,
  emitSeed: (model, rows) => batchSeedInserts(model, emitRows(model, rows, cubridAdapter)),
  emitSequenceSync(model, rows) {
    const { identities, sequences } = nextValues(model, rows);
    return [
      ...identities.map(item => `ALTER TABLE ${item.table} AUTO_INCREMENT = ${item.next}`),
      ...sequences.map(item => `ALTER SERIAL ${item.name} START WITH ${item.next}`),
    ];
  },
};
